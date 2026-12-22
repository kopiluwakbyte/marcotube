(() => {
  "use strict";

  const CHUNK_SIZE = 2 * 1024 * 1024; // 2 MB chunks bypass googlevideo full-GET throttling
  const MAX_RETRIES = 3;

  function sleep(ms) {
    return new Promise((r) => setTimeout(r, ms));
  }

  function mimeForExt(ext) {
    const e = String(ext || "").toLowerCase();
    if (e === "m4a") return "audio/mp4";
    if (e === "webm") return "video/webm";
    if (e === "mp3") return "audio/mpeg";
    return "video/mp4";
  }

  function concatChunks(chunks, totalBytes) {
    const out = new Uint8Array(totalBytes);
    let offset = 0;
    for (const c of chunks) {
      out.set(c instanceof Uint8Array ? c : new Uint8Array(c), offset);
      offset += c.byteLength;
    }
    return out;
  }

  async function fetchRangeChunk(url, start, end, credentialsMode) {
    let lastErr = null;
    for (let attempt = 0; attempt < MAX_RETRIES; attempt += 1) {
      try {
        const res = await fetch(url, {
          method: "GET",
          credentials: credentialsMode || "omit",
          headers: {
            Range: `bytes=${start}-${end}`,
          },
        });
        if (!res.ok && res.status !== 206) {
          throw new Error(`HTTP ${res.status}`);
        }
        const buf = await res.arrayBuffer();
        const contentRange = res.headers.get("Content-Range") || "";
        let total = null;
        const slashIdx = contentRange.lastIndexOf("/");
        if (slashIdx !== -1) {
          const parsed = Number(contentRange.slice(slashIdx + 1));
          if (Number.isFinite(parsed) && parsed > 0) total = parsed;
        }
        if (!total && res.status === 200) {
          total = buf.byteLength;
        }
        return {
          buf,
          total,
          status: res.status,
          contentType: res.headers.get("Content-Type") || "",
        };
      } catch (err) {
        lastErr = err;
        if (attempt < MAX_RETRIES - 1) {
          await sleep(500 * (attempt + 1));
        }
      }
    }
    throw lastErr || new Error("Gagal mengambil potongan file.");
  }

  function emitProgress(jobId, status, pct, error = "") {
    chrome.runtime
      .sendMessage({
        type: "OFFSCREEN_PROGRESS",
        jobId,
        status,
        pct,
        error,
      })
      .catch(() => {});
  }

  async function downloadRangeChunks(url, sizeBytes, credentialsMode, onBytes) {
    const chunks = [];
    let received = 0;
    let total = Number(sizeBytes) > 0 ? Number(sizeBytes) : null;
    let detectedMime = "";

    while (total === null || received < total) {
      const end = total !== null ? Math.min(received + CHUNK_SIZE - 1, total - 1) : received + CHUNK_SIZE - 1;
      const part = await fetchRangeChunk(url, received, end, credentialsMode);

      if (part.contentType && received === 0) {
        detectedMime = part.contentType.split(";")[0].trim();
      }
      if (total === null && part.total) {
        total = part.total;
      }
      if (!part.buf || part.buf.byteLength === 0) {
        break;
      }

      chunks.push(part.buf);
      received += part.buf.byteLength;
      if (onBytes) onBytes(received, total);

      if (part.status === 200) {
        break;
      }
    }

    if (received === 0) {
      throw new Error("Stream kosong dari server media.");
    }

    return { chunks, received, detectedMime };
  }

  async function downloadStreamingSingle(url, sizeBytes, credentialsMode, onBytes) {
    let lastErr = null;
    for (let attempt = 0; attempt < MAX_RETRIES; attempt += 1) {
      try {
        const res = await fetch(url, {
          method: "GET",
          credentials: credentialsMode || "include",
        });
        if (!res.ok) {
          throw new Error(`HTTP ${res.status}`);
        }
        const detectedMime = (res.headers.get("Content-Type") || "").split(";")[0].trim();
        const hdrLen = Number(res.headers.get("Content-Length") || "0");
        const total = hdrLen > 0 ? hdrLen : Number(sizeBytes) > 0 ? Number(sizeBytes) : null;

        if (!res.body || typeof res.body.getReader !== "function") {
          const buf = await res.arrayBuffer();
          if (onBytes) onBytes(buf.byteLength, buf.byteLength);
          return { chunks: [buf], received: buf.byteLength, detectedMime };
        }

        const reader = res.body.getReader();
        const chunks = [];
        let received = 0;
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value && value.byteLength > 0) {
            chunks.push(value);
            received += value.byteLength;
            if (onBytes) onBytes(received, total);
          }
        }
        if (received === 0) {
          throw new Error("File kosong dari server media.");
        }
        return { chunks, received, detectedMime };
      } catch (err) {
        lastErr = err;
        if (attempt < MAX_RETRIES - 1) {
          await sleep(450 * (attempt + 1));
        }
      }
    }
    throw lastErr || new Error("Gagal mengambil file media.");
  }

  async function runSingleDownload({ jobId, url, fallbackUrls, ext, sizeBytes, useRange, credentialsMode }) {
    emitProgress(jobId, "downloading", 1);
    const urls = [url, ...(Array.isArray(fallbackUrls) ? fallbackUrls : [])].filter(Boolean);
    const cred = credentialsMode || "omit";

    let result = null;
    let lastErr = null;
    for (const candidateUrl of urls) {
      try {
        const onBytes = (got, tot) => {
          const pct = tot ? Math.min(99, Math.round((got / tot) * 100)) : 50;
          emitProgress(jobId, "downloading", pct);
        };
        result = useRange
          ? await downloadRangeChunks(candidateUrl, sizeBytes, cred, onBytes)
          : await downloadStreamingSingle(candidateUrl, sizeBytes, cred, onBytes);
        break;
      } catch (err) {
        lastErr = err;
      }
    }

    if (!result) {
      throw lastErr || new Error("Gagal mendownload media dari semua mirror CDN.");
    }

    const blob = new Blob(result.chunks, { type: result.detectedMime || mimeForExt(ext) });
    const blobUrl = URL.createObjectURL(blob);
    emitProgress(jobId, "saving", 100);
    return { ok: true, blobUrl, size: result.received };
  }

  async function runMuxedMp4Download({
    jobId,
    videoUrl,
    videoSizeBytes,
    audioUrl,
    audioSizeBytes,
    credentialsMode,
    useRange,
  }) {
    if (!globalThis.MarcoTubeMp4Muxer || typeof globalThis.MarcoTubeMp4Muxer.muxMp4Parts !== "function") {
      throw new Error("Modul MP4 muxer tidak termuat.");
    }

    emitProgress(jobId, "downloading", 1);

    const cred = credentialsMode || "omit";
    const rangeMode = useRange !== false;
    let vGot = 0;
    let aGot = 0;
    let vTot = Number(videoSizeBytes) > 0 ? Number(videoSizeBytes) : 0;
    let aTot = Number(audioSizeBytes) > 0 ? Number(audioSizeBytes) : 0;

    const reportCombined = () => {
      const denom = (vTot || vGot || 1) + (aTot || aGot || 1);
      const pct = Math.min(96, Math.max(1, Math.round(((vGot + aGot) / denom) * 96)));
      emitProgress(jobId, "downloading", pct);
    };

    const fetcher = rangeMode ? downloadRangeChunks : downloadStreamingSingle;
    const [vRes, aRes] = await Promise.all([
      fetcher(videoUrl, videoSizeBytes, cred, (got, tot) => {
        vGot = got;
        if (tot) vTot = tot;
        reportCombined();
      }),
      fetcher(audioUrl, audioSizeBytes, cred, (got, tot) => {
        aGot = got;
        if (tot) aTot = tot;
        reportCombined();
      }),
    ]);

    emitProgress(jobId, "muxing", 98);

    const videoBytes = concatChunks(vRes.chunks, vRes.received);
    const audioBytes = concatChunks(aRes.chunks, aRes.received);
    const mp4Parts = globalThis.MarcoTubeMp4Muxer.muxMp4Parts(videoBytes, audioBytes);

    const blob = new Blob(mp4Parts, { type: "video/mp4" });
    const blobUrl = URL.createObjectURL(blob);
    emitProgress(jobId, "saving", 100);
    return { ok: true, blobUrl, size: blob.size };
  }

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg || msg.target !== "offscreen") return;

    if (msg.type === "OFFSCREEN_DOWNLOAD") {
      runSingleDownload(msg)
        .then((res) => sendResponse(res))
        .catch((err) => {
          const message = err && err.message ? err.message : "Download gagal.";
          emitProgress(msg.jobId, "failed", 0, message);
          sendResponse({ ok: false, error: message });
        });
      return true;
    }

    if (msg.type === "OFFSCREEN_MUX_DOWNLOAD") {
      runMuxedMp4Download(msg)
        .then((res) => sendResponse(res))
        .catch((err) => {
          const message = err && err.message ? err.message : "Gagal menggabungkan video & audio.";
          emitProgress(msg.jobId, "failed", 0, message);
          sendResponse({ ok: false, error: message });
        });
      return true;
    }

    if (msg.type === "OFFSCREEN_REVOKE") {
      try {
        if (msg.blobUrl) URL.revokeObjectURL(msg.blobUrl);
      } catch (_) {
        // ignore
      }
      sendResponse({ ok: true });
      return false;
    }
  });
})();
