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

  async function fetchRangeChunk(url, start, end) {
    let lastErr = null;
    for (let attempt = 0; attempt < MAX_RETRIES; attempt += 1) {
      try {
        const res = await fetch(url, {
          method: "GET",
          credentials: "omit",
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
    throw lastErr || new Error("Gagal mengambil potongan file dari YouTube.");
  }

  function emitProgress(jobId, status, pct, error = "") {
    chrome.runtime.sendMessage({
      type: "OFFSCREEN_PROGRESS",
      jobId,
      status,
      pct,
      error,
    }).catch(() => {});
  }

  async function runChunkedDownload({ jobId, url, ext, sizeBytes }) {
    const chunks = [];
    let received = 0;
    let total = Number(sizeBytes) > 0 ? Number(sizeBytes) : null;
    let detectedMime = mimeForExt(ext);

    emitProgress(jobId, "downloading", 1);

    while (total === null || received < total) {
      const end = total !== null ? Math.min(received + CHUNK_SIZE - 1, total - 1) : received + CHUNK_SIZE - 1;
      const part = await fetchRangeChunk(url, received, end);

      if (part.contentType && received === 0) {
        detectedMime = part.contentType.split(";")[0].trim() || detectedMime;
      }
      if (total === null && part.total) {
        total = part.total;
      }
      if (!part.buf || part.buf.byteLength === 0) {
        break;
      }

      chunks.push(part.buf);
      received += part.buf.byteLength;

      const pct = total ? Math.min(99, Math.round((received / total) * 100)) : 50;
      emitProgress(jobId, "downloading", pct);

      if (part.status === 200) {
        break;
      }
    }

    if (received === 0) {
      throw new Error("Stream kosong dari server YouTube.");
    }

    const blob = new Blob(chunks, { type: detectedMime });
    const blobUrl = URL.createObjectURL(blob);
    emitProgress(jobId, "saving", 100);
    return { ok: true, blobUrl, size: received };
  }

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg || msg.target !== "offscreen") return;

    if (msg.type === "OFFSCREEN_DOWNLOAD") {
      runChunkedDownload(msg)
        .then((res) => sendResponse(res))
        .catch((err) => {
          const message = err && err.message ? err.message : "Download gagal.";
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
