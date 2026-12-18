const DEFAULT_API_BASE = "http://127.0.0.1:8765";

// Known YouTube itag metadata for observed googlevideo.com streams
const ITAG_INFO = {
  18: { label: "360p", kind: "progressive", ext: "mp4", note: "Video + Audio" },
  22: { label: "720p (HD)", kind: "progressive", ext: "mp4", note: "Video + Audio" },
  134: { label: "360p", kind: "video-only", ext: "mp4", note: "Video saja" },
  135: { label: "480p", kind: "video-only", ext: "mp4", note: "Video saja" },
  136: { label: "720p (HD)", kind: "video-only", ext: "mp4", note: "Video saja" },
  137: { label: "1080p (Full HD)", kind: "video-only", ext: "mp4", note: "Video saja" },
  140: { label: "M4A 128 kbps", kind: "audio", ext: "m4a", note: "Audio saja" },
  141: { label: "M4A 256 kbps", kind: "audio", ext: "m4a", note: "Audio saja" },
  243: { label: "360p", kind: "video-only", ext: "webm", note: "Video saja (VP9)" },
  244: { label: "480p", kind: "video-only", ext: "webm", note: "Video saja (VP9)" },
  247: { label: "720p (HD)", kind: "video-only", ext: "webm", note: "Video saja (VP9)" },
  248: { label: "1080p (Full HD)", kind: "video-only", ext: "webm", note: "Video saja (VP9)" },
  249: { label: "WebM 50 kbps", kind: "audio", ext: "webm", note: "Audio saja (Opus)" },
  250: { label: "WebM 70 kbps", kind: "audio", ext: "webm", note: "Audio saja (Opus)" },
  251: { label: "WebM 160 kbps", kind: "audio", ext: "webm", note: "Audio saja (Opus)" },
  271: { label: "1440p (2K)", kind: "video-only", ext: "webm", note: "Video saja (VP9)" },
  298: { label: "720p 60fps", kind: "video-only", ext: "mp4", note: "Video saja" },
  299: { label: "1080p 60fps", kind: "video-only", ext: "mp4", note: "Video saja" },
  302: { label: "720p 60fps", kind: "video-only", ext: "webm", note: "Video saja (VP9)" },
  303: { label: "1080p 60fps", kind: "video-only", ext: "webm", note: "Video saja (VP9)" },
  308: { label: "1440p 60fps", kind: "video-only", ext: "webm", note: "Video saja (VP9)" },
  313: { label: "2160p (4K)", kind: "video-only", ext: "webm", note: "Video saja (VP9)" },
  315: { label: "2160p 60fps (4K)", kind: "video-only", ext: "webm", note: "Video saja (VP9)" },
  397: { label: "480p", kind: "video-only", ext: "mp4", note: "Video saja (AV1)" },
  398: { label: "720p (HD)", kind: "video-only", ext: "mp4", note: "Video saja (AV1)" },
  399: { label: "1080p (Full HD)", kind: "video-only", ext: "mp4", note: "Video saja (AV1)" },
  400: { label: "1440p (2K)", kind: "video-only", ext: "mp4", note: "Video saja (AV1)" },
  401: { label: "2160p (4K)", kind: "video-only", ext: "mp4", note: "Video saja (AV1)" },
};

// Map<tabId, { videoId: string, streams: Map<number, object> }>
const capturedByTab = new Map();

function normalizeApiBase(raw) {
  const val = String(raw || "").trim().replace(/\/+$/, "");
  if (!val) return DEFAULT_API_BASE;
  if (/^https?:\/\//i.test(val)) return val;
  if (/^(localhost|127\.0\.0\.1)(:\d+)?$/i.test(val)) return `http://${val}`;
  return `https://${val}`;
}

async function getConfig() {
  const stored = await chrome.storage.local.get(["mt_api_base", "mt_client_id"]);
  let clientId = stored.mt_client_id;
  if (!clientId) {
    clientId = crypto.randomUUID ? crypto.randomUUID() : `mt-ext-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    await chrome.storage.local.set({ mt_client_id: clientId });
  }
  const apiBase = normalizeApiBase(stored.mt_api_base || DEFAULT_API_BASE);
  return { apiBase, clientId };
}

function sanitizeFilename(name, maxLen = 110) {
  let clean = String(name || "video")
    .replace(/[<>:"/\\|?*\x00-\x1f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/\.+$/, "");
  if (!clean) clean = "video";
  if (clean.length > maxLen) {
    clean = clean.slice(0, maxLen).trim().replace(/\.+$/, "");
  }
  return clean;
}

function formatBytes(bytes) {
  const n = Number(bytes);
  if (!n || !Number.isFinite(n) || n <= 0) return "Estimasi";
  const units = ["B", "KB", "MB", "GB"];
  let val = n;
  let idx = 0;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx += 1;
  }
  return idx >= 2 ? `${val.toFixed(1)} ${units[idx]}` : `${Math.round(val)} ${units[idx]}`;
}

function extractVideoIdFromUrl(urlStr) {
  try {
    const u = new URL(urlStr);
    if (!/(^|\.)(youtube\.com|youtu\.be)$/i.test(u.hostname)) return "";
    if (u.hostname.includes("youtu.be")) {
      return u.pathname.replace(/^\/+/, "").split("/")[0] || "";
    }
    if (u.pathname === "/watch") {
      return u.searchParams.get("v") || "";
    }
    const shortMatch = u.pathname.match(/^\/(shorts|embed|live)\/([A-Za-z0-9_-]{11})/);
    if (shortMatch) return shortMatch[2];
  } catch (_) {
    // ignore
  }
  return "";
}

// Observe direct googlevideo.com stream requests per tab (already signed by YouTube player)
chrome.webRequest.onBeforeRequest.addListener(
  (details) => {
    if (details.tabId < 0 || !details.url) return;
    try {
      const u = new URL(details.url);
      // Skip SABR/UMP segmented binary transport packets (not directly saveable as plain MP4/M4A)
      if (u.searchParams.get("ump") === "1" || u.searchParams.get("sabr") === "1") {
        return;
      }
      const itag = Number(u.searchParams.get("itag") || "0");
      if (!itag) return;
      const mimeRaw = u.searchParams.get("mime") || "";
      const clen = Number(u.searchParams.get("clen") || "0");

      // Clean range/buffering params so Chrome downloads the full stream
      const cleanUrl = new URL(details.url);
      for (const key of ["range", "rn", "rbuf", "alr", "cver", "ump", "srfvp"]) {
        cleanUrl.searchParams.delete(key);
      }

      const meta = ITAG_INFO[itag] || null;
      const ext = meta
        ? meta.ext
        : mimeRaw.includes("mp4")
        ? mimeRaw.startsWith("audio/")
          ? "m4a"
          : "mp4"
        : mimeRaw.includes("webm")
        ? "webm"
        : "mp4";
      const kind = meta
        ? meta.kind
        : mimeRaw.startsWith("audio/")
        ? "audio"
        : "video-only";
      const label = meta ? meta.label : `Stream ${itag}`;
      const note = meta ? meta.note : kind === "audio" ? "Audio saja" : "Video saja";

      let bucket = capturedByTab.get(details.tabId);
      if (!bucket) {
        bucket = { videoId: "", streams: new Map() };
        capturedByTab.set(details.tabId, bucket);
      }
      bucket.streams.set(itag, {
        id: `cap_${itag}`,
        itag,
        label,
        kind,
        ext,
        note,
        size_bytes: clen || null,
        size_text: formatBytes(clen),
        url: cleanUrl.toString(),
        source: "captured",
      });
    } catch (_) {
      // ignore malformed URLs
    }
  },
  { urls: ["https://*.googlevideo.com/videoplayback*"] }
);

chrome.tabs.onRemoved.addListener((tabId) => {
  capturedByTab.delete(tabId);
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (changeInfo.url) {
    const vid = extractVideoIdFromUrl(changeInfo.url);
    const prev = capturedByTab.get(tabId);
    if (prev && prev.videoId && vid && prev.videoId !== vid) {
      capturedByTab.set(tabId, { videoId: vid, streams: new Map() });
    } else if (prev && !prev.videoId && vid) {
      prev.videoId = vid;
    }
  }
});

// Runs inside YouTube page MAIN world (no eval, MV3 compliant)
function readYouTubePageMainWorld() {
  try {
    const player = document.getElementById("movie_player");
    let resp = null;
    if (player && typeof player.getPlayerResponse === "function") {
      resp = player.getPlayerResponse();
    }
    if (!resp && window.ytInitialPlayerResponse) {
      resp = window.ytInitialPlayerResponse;
    }
    if (!resp || !resp.videoDetails) {
      return { ok: false, error: "Buka halaman video YouTube terlebih dahulu." };
    }

    const vd = resp.videoDetails;
    const sd = resp.streamingData || {};

    const directStreams = [];
    const pushFmt = (f, isProgressive) => {
      if (!f || !f.url) return;
      const mime = String(f.mimeType || "");
      const isAudio = mime.startsWith("audio/");
      const ext = mime.includes("webm") ? "webm" : isAudio ? "m4a" : "mp4";
      const height = Number(f.height || 0);
      const fps = Number(f.fps || 0);
      const bitrate = Number(f.averageBitrate || f.bitrate || 0);
      const kbps = bitrate ? Math.round(bitrate / 1000) : 0;
      const clen = Number(f.contentLength || 0);

      let label = f.qualityLabel || "";
      if (isAudio) {
        label = `${ext.toUpperCase()} ${kbps ? `${kbps} kbps` : "Audio"}`;
      } else if (!label && height) {
        label = `${height}p`;
      }

      directStreams.push({
        id: `page_${f.itag}`,
        itag: Number(f.itag || 0),
        label: label || `Stream ${f.itag}`,
        kind: isProgressive ? "progressive" : isAudio ? "audio" : "video-only",
        ext,
        height,
        fps,
        bitrate: kbps,
        note: isProgressive ? "Video + Audio" : isAudio ? "Audio saja" : "Video saja (tanpa audio)",
        size_bytes: clen || null,
        url: f.url,
        source: "page",
      });
    };

    for (const f of sd.formats || []) pushFmt(f, true);
    for (const f of sd.adaptiveFormats || []) pushFmt(f, false);

    const thumbs = (vd.thumbnail && vd.thumbnail.thumbnails) || [];
    const bestThumb = thumbs.length ? thumbs[thumbs.length - 1].url : "";

    return {
      ok: true,
      video: {
        id: vd.videoId || "",
        url: vd.videoId ? `https://www.youtube.com/watch?v=${vd.videoId}` : window.location.href,
        title: vd.title || document.title.replace(/\s*-\s*YouTube$/i, ""),
        uploader: vd.author || "YouTube",
        duration: Number(vd.lengthSeconds || 0),
        thumbnail: bestThumb,
      },
      streams: directStreams,
    };
  } catch (err) {
    return { ok: false, error: err && err.message ? err.message : "Gagal membaca data video di tab." };
  }
}

async function inspectTabDirectly(tabId) {
  const results = await chrome.scripting.executeScript({
    target: { tabId },
    world: "MAIN",
    func: readYouTubePageMainWorld,
  });

  const payload = results && results[0] && results[0].result;
  if (!payload || !payload.ok) {
    return { ok: false, error: (payload && payload.error) || "Tidak dapat membaca halaman YouTube." };
  }

  const byItag = new Map();
  for (const s of payload.streams || []) {
    byItag.set(s.itag, {
      ...s,
      size_text: formatBytes(s.size_bytes),
    });
  }

  const captured = capturedByTab.get(tabId);
  if (captured && captured.streams) {
    for (const [itag, s] of captured.streams.entries()) {
      if (!byItag.has(itag)) {
        byItag.set(itag, s);
      }
    }
  }

  const kindOrder = { progressive: 0, audio: 1, "video-only": 2 };
  const merged = Array.from(byItag.values()).sort((a, b) => {
    const kd = (kindOrder[a.kind] ?? 3) - (kindOrder[b.kind] ?? 3);
    if (kd !== 0) return kd;
    return (b.height || b.bitrate || b.itag || 0) - (a.height || a.bitrate || a.itag || 0);
  });

  return {
    ok: true,
    video: payload.video,
    streams: merged,
  };
}

function detectTargetAddressSpace(baseUrl) {
  try {
    const host = new URL(baseUrl).hostname.toLowerCase();
    if (host === "127.0.0.1" || host === "localhost" || host === "::1" || host === "[::1]") {
      return "loopback";
    }
    if (
      /^10\.\d+\.\d+\.\d+$/.test(host) ||
      /^192\.168\.\d+\.\d+$/.test(host) ||
      /^172\.(1[6-9]|2\d|3[01])\.\d+\.\d+$/.test(host)
    ) {
      return "local";
    }
  } catch (_) {
    // ignore
  }
  return null;
}

async function proxyBackendRequest(path, options = {}) {
  const { apiBase, clientId } = await getConfig();
  const base = options.apiBase ? normalizeApiBase(options.apiBase) : apiBase;
  const controller = new AbortController();
  const timeoutMs = options.timeoutMs || 45000;
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const headers = {
      "X-Marco-Client": clientId,
      ...(options.body ? { "Content-Type": "application/json" } : {}),
    };
    const fetchOpts = {
      method: options.method || "GET",
      headers,
      body: options.body ? JSON.stringify(options.body) : undefined,
      signal: controller.signal,
    };
    const addrSpace = detectTargetAddressSpace(base);
    if (addrSpace) {
      fetchOpts.targetAddressSpace = addrSpace;
    }

    let res;
    try {
      res = await fetch(`${base}${path}`, fetchOpts);
    } catch (firstErr) {
      if (addrSpace && firstErr && firstErr.name !== "AbortError") {
        delete fetchOpts.targetAddressSpace;
        res = await fetch(`${base}${path}`, fetchOpts);
      } else {
        throw firstErr;
      }
    }
    const text = await res.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch (_) {
      data = { raw: text };
    }
    if (!res.ok) {
      return {
        ok: false,
        status: res.status,
        error: (data && data.detail) || `Server mengembalikan HTTP ${res.status}`,
      };
    }
    return { ok: true, status: res.status, data, apiBase: base, clientId };
  } catch (err) {
    const isAbort = err && err.name === "AbortError";
    return {
      ok: false,
      status: 0,
      error: isAbort
        ? "Waktu koneksi ke server Marco Tube habis."
        : "Server Marco Tube tidak aktif atau tidak dapat dijangkau.",
      apiBase: base,
      clientId,
    };
  } finally {
    clearTimeout(timer);
  }
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  (async () => {
    try {
      if (!msg || !msg.type) {
        sendResponse({ ok: false, error: "Pesan tidak valid." });
        return;
      }

      if (msg.type === "GET_CONFIG") {
        const cfg = await getConfig();
        sendResponse({ ok: true, ...cfg });
        return;
      }

      if (msg.type === "SET_API_BASE") {
        const apiBase = normalizeApiBase(msg.apiBase);
        await chrome.storage.local.set({ mt_api_base: apiBase });
        const check = await proxyBackendRequest("/api/health", { apiBase, timeoutMs: 6000 });
        sendResponse({ ...check, apiBase });
        return;
      }

      if (msg.type === "API_REQUEST") {
        const res = await proxyBackendRequest(msg.path, {
          method: msg.method || "GET",
          body: msg.body,
          apiBase: msg.apiBase,
          timeoutMs: msg.timeoutMs,
        });
        sendResponse(res);
        return;
      }

      if (msg.type === "INSPECT_TAB_DIRECT") {
        const tabId = msg.tabId ?? (sender.tab && sender.tab.id);
        if (typeof tabId !== "number") {
          sendResponse({ ok: false, error: "Tab YouTube tidak ditemukan." });
          return;
        }
        const res = await inspectTabDirectly(tabId);
        sendResponse(res);
        return;
      }

      if (msg.type === "DOWNLOAD_URL") {
        const url = String(msg.url || "").trim();
        if (!url) {
          sendResponse({ ok: false, error: "URL file kosong." });
          return;
        }
        const opts = { url, saveAs: Boolean(msg.saveAs) };
        if (msg.filename) {
          const ext = String(msg.ext || "mp4").replace(/[^a-z0-9]/gi, "").toLowerCase() || "mp4";
          const stem = sanitizeFilename(msg.filename);
          opts.filename = stem.toLowerCase().endsWith(`.${ext}`) ? stem : `${stem}.${ext}`;
        }
        const downloadId = await chrome.downloads.download(opts);
        sendResponse({ ok: true, downloadId });
        return;
      }

      if (msg.type === "DOWNLOAD_BACKEND_FILE") {
        const { apiBase, clientId } = await getConfig();
        const fileUrl = `${apiBase}/api/downloads/${encodeURIComponent(msg.jobId)}/file?client_id=${encodeURIComponent(clientId)}`;
        const opts = { url: fileUrl, saveAs: false };
        if (msg.filename) {
          opts.filename = sanitizeFilename(msg.filename, 140);
        }
        const downloadId = await chrome.downloads.download(opts);
        sendResponse({ ok: true, downloadId });
        return;
      }

      sendResponse({ ok: false, error: `Aksi tidak dikenal: ${msg.type}` });
    } catch (err) {
      sendResponse({ ok: false, error: err && err.message ? err.message : "Terjadi kesalahan internal ekstensi." });
    }
  })();
  return true;
});
