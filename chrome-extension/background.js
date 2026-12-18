const DEFAULT_API_BASE = "http://127.0.0.1:8765";

const ITAG_INFO = {
  18: { label: "360p", kind: "progressive", ext: "mp4", note: "Video + Audio" },
  22: { label: "720p (HD)", kind: "progressive", ext: "mp4", note: "Video + Audio" },
  134: { label: "360p", kind: "video-only", ext: "mp4", note: "Video saja (tanpa audio)" },
  135: { label: "480p", kind: "video-only", ext: "mp4", note: "Video saja (tanpa audio)" },
  136: { label: "720p (HD)", kind: "video-only", ext: "mp4", note: "Video saja (tanpa audio)" },
  137: { label: "1080p (Full HD)", kind: "video-only", ext: "mp4", note: "Video saja (tanpa audio)" },
  139: { label: "M4A 48 kbps", kind: "audio", ext: "m4a", note: "Audio hemat" },
  140: { label: "M4A 128 kbps", kind: "audio", ext: "m4a", note: "Audio AAC asli" },
  141: { label: "M4A 256 kbps", kind: "audio", ext: "m4a", note: "Audio AAC tinggi" },
  243: { label: "360p", kind: "video-only", ext: "webm", note: "Video saja (VP9)" },
  244: { label: "480p", kind: "video-only", ext: "webm", note: "Video saja (VP9)" },
  247: { label: "720p (HD)", kind: "video-only", ext: "webm", note: "Video saja (VP9)" },
  248: { label: "1080p (Full HD)", kind: "video-only", ext: "webm", note: "Video saja (VP9)" },
  249: { label: "WebM 50 kbps", kind: "audio", ext: "webm", note: "Audio Opus" },
  250: { label: "WebM 70 kbps", kind: "audio", ext: "webm", note: "Audio Opus" },
  251: { label: "WebM 160 kbps", kind: "audio", ext: "webm", note: "Audio Opus terbaik" },
  271: { label: "1440p (2K)", kind: "video-only", ext: "webm", note: "Video saja (VP9)" },
  298: { label: "720p 60fps", kind: "video-only", ext: "mp4", note: "Video saja (tanpa audio)" },
  299: { label: "1080p 60fps", kind: "video-only", ext: "mp4", note: "Video saja (tanpa audio)" },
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

const capturedByTab = new Map();
let cachedVisitorData = { value: "", expiresAt: 0 };
let dnrReady = false;

async function ensureYouTubeOriginRule() {
  if (dnrReady || !chrome.declarativeNetRequest || !chrome.declarativeNetRequest.updateDynamicRules) {
    return;
  }
  try {
    await chrome.declarativeNetRequest.updateDynamicRules({
      removeRuleIds: [1001],
      addRules: [
        {
          id: 1001,
          priority: 2,
          action: {
            type: "modifyHeaders",
            requestHeaders: [
              {
                header: "Origin",
                operation: "set",
                value: "https://www.youtube.com",
              },
            ],
          },
          condition: {
            initiatorDomains: [chrome.runtime.id],
            urlFilter: "||youtube.com/youtubei/v1/player",
            resourceTypes: ["xmlhttprequest", "other"],
          },
        },
      ],
    });
    dnrReady = true;
  } catch (_) {
    // static rules.json still covers it
  }
}

chrome.runtime.onInstalled.addListener(() => {
  ensureYouTubeOriginRule();
});

chrome.runtime.onStartup.addListener(() => {
  ensureYouTubeOriginRule();
});

function normalizeApiBase(raw) {
  const val = String(raw || "").trim().replace(/\/+$/, "");
  if (!val) return DEFAULT_API_BASE;
  if (/^https?:\/\//i.test(val)) return val;
  if (/^(localhost|127\.0\.0\.1)(:\d+)?$/i.test(val)) return `http://${val}`;
  return `https://${val}`;
}

async function getConfig() {
  const stored = await chrome.storage.local.get(["mt_api_base", "mt_client_id", "mt_server_enabled"]);
  let clientId = stored.mt_client_id;
  if (!clientId) {
    clientId = crypto.randomUUID
      ? crypto.randomUUID()
      : `mt-ext-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    await chrome.storage.local.set({ mt_client_id: clientId });
  }
  const apiBase = normalizeApiBase(stored.mt_api_base || DEFAULT_API_BASE);
  const serverEnabled = Boolean(stored.mt_server_enabled);
  return { apiBase, clientId, serverEnabled };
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

function extractVideoIdFromInput(raw) {
  const trimmed = String(raw || "").trim();
  if (/^[A-Za-z0-9_-]{11}$/.test(trimmed)) return trimmed;
  try {
    const withProto = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
    const u = new URL(withProto);
    if (!/(^|\.)(youtube\.com|youtu\.be|youtube-nocookie\.com)$/i.test(u.hostname)) return "";
    if (u.hostname.includes("youtu.be")) {
      const id = u.pathname.replace(/^\/+/, "").split("/")[0] || "";
      return /^[A-Za-z0-9_-]{11}$/.test(id) ? id : "";
    }
    if (u.pathname === "/watch") {
      const id = u.searchParams.get("v") || "";
      return /^[A-Za-z0-9_-]{11}$/.test(id) ? id : "";
    }
    const m = u.pathname.match(/^\/(shorts|embed|live|v)\/([A-Za-z0-9_-]{11})/);
    if (m) return m[2];
  } catch (_) {
    // ignore
  }
  return "";
}

function detectCodecTag(mimeType) {
  const m = String(mimeType || "").toLowerCase();
  if (m.includes("avc1")) return "H.264";
  if (m.includes("vp09") || m.includes("vp9")) return "VP9";
  if (m.includes("av01")) return "AV1";
  if (m.includes("mp4a")) return "AAC";
  if (m.includes("opus")) return "Opus";
  return "";
}

function resolutionLabel(height, fps) {
  let base = `${height}p`;
  if (height >= 2160) base = `${height}p (4K)`;
  else if (height >= 1440) base = `${height}p (2K)`;
  else if (height >= 1080) base = `${height}p (Full HD)`;
  else if (height >= 720) base = `${height}p (HD)`;
  if (fps >= 50) return `${base} ${fps}fps`;
  return base;
}

// Observe non-SABR googlevideo.com streams as extra fallback
chrome.webRequest.onBeforeRequest.addListener(
  (details) => {
    if (details.tabId < 0 || !details.url) return;
    try {
      const u = new URL(details.url);
      if (u.searchParams.get("ump") === "1" || u.searchParams.get("sabr") === "1") return;
      const itag = Number(u.searchParams.get("itag") || "0");
      if (!itag) return;
      const mimeRaw = u.searchParams.get("mime") || "";
      const clen = Number(u.searchParams.get("clen") || "0");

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
      const kind = meta ? meta.kind : mimeRaw.startsWith("audio/") ? "audio" : "video-only";
      const label = meta ? meta.label : `Stream ${itag}`;
      const note = meta ? meta.note : kind === "audio" ? "Audio saja" : "Video saja (tanpa audio)";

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
      // ignore
    }
  },
  { urls: ["https://*.googlevideo.com/videoplayback*"] }
);

chrome.tabs.onRemoved.addListener((tabId) => {
  capturedByTab.delete(tabId);
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (changeInfo.url) {
    const vid = extractVideoIdFromInput(changeInfo.url);
    const prev = capturedByTab.get(tabId);
    if (prev && prev.videoId && vid && prev.videoId !== vid) {
      capturedByTab.set(tabId, { videoId: vid, streams: new Map() });
    } else if (prev && !prev.videoId && vid) {
      prev.videoId = vid;
    }
  }
});

async function getVisitorData() {
  const now = Date.now();
  if (cachedVisitorData.value && now < cachedVisitorData.expiresAt) {
    return cachedVisitorData.value;
  }
  const res = await fetch("https://www.youtube.com/sw.js_data", {
    method: "GET",
    credentials: "omit",
  });
  if (!res.ok) {
    throw new Error("Gagal mengambil sesi publik YouTube.");
  }
  let raw = await res.text();
  if (raw.startsWith(")]}'")) raw = raw.slice(4);
  const parsed = JSON.parse(raw);
  const visitor = parsed?.[0]?.[2]?.[0]?.[0]?.[13];
  if (!visitor || typeof visitor !== "string") {
    throw new Error("Visitor data YouTube tidak ditemukan.");
  }
  cachedVisitorData = { value: visitor, expiresAt: now + 15 * 60 * 1000 };
  return visitor;
}

async function fetchInnertubePlayer(videoId, clientConfig, clientIdHeader, visitorData) {
  await ensureYouTubeOriginRule();
  const ctx = {
    client: {
      ...clientConfig,
      visitorData,
    },
  };
  const res = await fetch("https://www.youtube.com/youtubei/v1/player?prettyPrint=false", {
    method: "POST",
    credentials: "omit",
    headers: {
      "Content-Type": "application/json",
      "X-YouTube-Client-Name": String(clientIdHeader),
      "X-YouTube-Client-Version": clientConfig.clientVersion,
      "X-Goog-Visitor-Id": visitorData,
    },
    body: JSON.stringify({
      videoId,
      context: ctx,
      contentCheckOk: true,
      racyCheckOk: true,
    }),
  });
  if (!res.ok) {
    return null;
  }
  return res.json();
}

// Fallback executed inside an open youtube.com tab (native https://www.youtube.com Origin)
async function fetchInnertubeFromYouTubeTab(videoId, visitorData) {
  const clients = [
    [
      "3",
      {
        clientName: "ANDROID",
        clientVersion: "21.26.364",
        androidSdkVersion: 30,
        osName: "Android",
        osVersion: "11",
        hl: "en",
        visitorData,
      },
    ],
    [
      "101",
      {
        clientName: "VISIONOS",
        clientVersion: "1.02",
        deviceMake: "Apple",
        deviceModel: "RealityDevice17,1",
        osName: "visionOS",
        osVersion: "26.5.23O471",
        hl: "en",
        visitorData,
      },
    ],
  ];

  const out = [];
  for (const [cid, clientObj] of clients) {
    try {
      const r = await fetch("https://www.youtube.com/youtubei/v1/player?prettyPrint=false", {
        method: "POST",
        credentials: "omit",
        headers: {
          "Content-Type": "application/json",
          "X-YouTube-Client-Name": cid,
          "X-YouTube-Client-Version": clientObj.clientVersion,
          "X-Goog-Visitor-Id": visitorData,
        },
        body: JSON.stringify({
          videoId,
          context: { client: clientObj },
          contentCheckOk: true,
          racyCheckOk: true,
        }),
      });
      if (r.ok) {
        out.push(await r.json());
      }
    } catch (_) {
      // continue
    }
  }
  return out;
}

function normalizeStreamFormat(f, isProgressive) {
  if (!f || !f.url) return null;
  const mime = String(f.mimeType || "");
  const isAudio = !isProgressive && mime.startsWith("audio/");
  const isWebm = mime.includes("webm");
  const ext = isWebm ? "webm" : isAudio ? "m4a" : "mp4";
  const height = Number(f.height || 0);
  const fps = Number(f.fps || 0);
  const bitrate = Number(f.averageBitrate || f.bitrate || 0);
  const kbps = bitrate ? Math.round(bitrate / 1000) : 0;
  const clen = Number(f.contentLength || 0);
  const codec = detectCodecTag(mime);
  const itag = Number(f.itag || 0);
  const isDrc = Boolean(f.isDrc) || String(f.audioTrack?.id || "").includes("drc");

  let label = "";
  let note = "";
  if (isProgressive) {
    label = height ? resolutionLabel(height, fps) : f.qualityLabel || `MP4 ${itag}`;
    note = "Video + Audio · Siap putar";
  } else if (isAudio) {
    label = `${ext.toUpperCase()} ${kbps ? `${kbps} kbps` : "Audio"}`;
    const noteParts = [codec || (ext === "m4a" ? "AAC" : "Opus"), "Audio asli"];
    if (isDrc) noteParts.push("DRC");
    note = noteParts.join(" · ");
  } else {
    label = height ? resolutionLabel(height, fps) : f.qualityLabel || `Video ${itag}`;
    note = [codec, "Video saja (tanpa audio)"].filter(Boolean).join(" · ");
  }

  return {
    id: `yt_${itag}_${isProgressive ? "p" : isAudio ? "a" : "v"}`,
    itag,
    label,
    kind: isProgressive ? "progressive" : isAudio ? "audio" : "video-only",
    ext,
    height,
    fps,
    bitrate: kbps,
    codec,
    isDrc,
    note,
    size_bytes: clen || null,
    size_text: formatBytes(clen),
    url: f.url,
    source: "innertube",
  };
}

function pickBestDirectStreams(rawList) {
  const progressive = [];
  const audioByKey = new Map();
  const videoByHeight = new Map();

  for (const s of rawList) {
    if (!s || !s.url) continue;
    if (s.kind === "progressive") {
      if (!progressive.some((p) => p.itag === s.itag)) {
        progressive.push(s);
      }
      continue;
    }

    if (s.kind === "audio") {
      // Skip DRC duplicates if non-DRC exists, group by ext + approximate bitrate bucket
      const bucket = s.bitrate >= 115 ? "high" : s.bitrate >= 65 ? "mid" : "low";
      const key = `${s.ext}_${bucket}`;
      const existing = audioByKey.get(key);
      if (
        !existing ||
        (existing.isDrc && !s.isDrc) ||
        (existing.isDrc === s.isDrc && (s.bitrate || 0) > (existing.bitrate || 0))
      ) {
        audioByKey.set(key, s);
      }
      continue;
    }

    if (s.kind === "video-only") {
      const h = s.height || 0;
      if (h < 240) continue;
      const existing = videoByHeight.get(h);
      const score = (x) => {
        const isMp4 = x.ext === "mp4" ? 1 : 0;
        const codecRank =
          h <= 1080
            ? x.codec === "H.264"
              ? 3
              : x.codec === "VP9"
              ? 2
              : 1
            : x.codec === "VP9"
            ? 3
            : x.codec === "AV1"
            ? 2
            : 1;
        return isMp4 * 1000 + codecRank * 100 + (x.fps || 30);
      };
      if (!existing || score(s) > score(existing)) {
        videoByHeight.set(h, s);
      }
    }
  }

  progressive.sort((a, b) => (b.height || 0) - (a.height || 0));
  const audio = Array.from(audioByKey.values()).sort((a, b) => {
    const extOrder = (e) => (e === "m4a" ? 0 : 1);
    if (extOrder(a.ext) !== extOrder(b.ext)) return extOrder(a.ext) - extOrder(b.ext);
    return (b.bitrate || 0) - (a.bitrate || 0);
  });
  const videoOnly = Array.from(videoByHeight.values()).sort((a, b) => (b.height || 0) - (a.height || 0));

  return { progressive, audio, videoOnly };
}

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
      return { ok: false };
    }
    const vd = resp.videoDetails;
    const sd = resp.streamingData || {};
    const thumbs = (vd.thumbnail && vd.thumbnail.thumbnails) || [];
    const bestThumb = thumbs.length ? thumbs[thumbs.length - 1].url : "";
    const rawStreams = [];
    for (const f of sd.formats || []) {
      if (f && f.url) rawStreams.push({ ...f, _prog: true });
    }
    for (const f of sd.adaptiveFormats || []) {
      if (f && f.url) rawStreams.push({ ...f, _prog: false });
    }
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
      rawStreams,
    };
  } catch (_) {
    return { ok: false };
  }
}

async function inspectDirectlyZeroServer(rawUrl, tabId) {
  let videoId = extractVideoIdFromInput(rawUrl);
  let pageData = null;

  if (typeof tabId === "number") {
    try {
      const results = await chrome.scripting.executeScript({
        target: { tabId },
        world: "MAIN",
        func: readYouTubePageMainWorld,
      });
      if (results && results[0] && results[0].result && results[0].result.ok) {
        pageData = results[0].result;
        if (!videoId && pageData.video && pageData.video.id) {
          videoId = pageData.video.id;
        }
      }
    } catch (_) {
      // Tab might not be a YouTube page; continue via Innertube if videoId exists
    }
  }

  if (!videoId) {
    return {
      ok: false,
      error: "Masukkan tautan YouTube yang valid atau buka halaman video YouTube.",
    };
  }

  let videoMeta = pageData ? pageData.video : null;
  const collected = [];

  if (pageData && pageData.rawStreams) {
    for (const f of pageData.rawStreams) {
      const norm = normalizeStreamFormat(f, Boolean(f._prog));
      if (norm) collected.push(norm);
    }
  }

  // Query ANDROID (progressive Video+Audio MP4 HTTP 200) + VISIONOS (Audio M4A/Opus + 4K/1080p/720p Video HTTP 200)
  try {
    const visitor = await getVisitorData();
    const [androidResp, visionResp] = await Promise.all([
      fetchInnertubePlayer(
        videoId,
        {
          clientName: "ANDROID",
          clientVersion: "21.26.364",
          androidSdkVersion: 30,
          osName: "Android",
          osVersion: "11",
          hl: "en",
        },
        "3",
        visitor
      ).catch(() => null),
      fetchInnertubePlayer(
        videoId,
        {
          clientName: "VISIONOS",
          clientVersion: "1.02",
          deviceMake: "Apple",
          deviceModel: "RealityDevice17,1",
          osName: "visionOS",
          osVersion: "26.5.23O471",
          hl: "en",
        },
        "101",
        visitor
      ).catch(() => null),
    ]);

    let responses = [androidResp, visionResp].filter(Boolean);

    // If background fetch was blocked, retry natively from the open youtube.com tab origin
    if (!responses.length && typeof tabId === "number") {
      try {
        const tabRes = await chrome.scripting.executeScript({
          target: { tabId },
          world: "MAIN",
          func: fetchInnertubeFromYouTubeTab,
          args: [videoId, visitor],
        });
        if (tabRes && tabRes[0] && Array.isArray(tabRes[0].result)) {
          responses = tabRes[0].result.filter(Boolean);
        }
      } catch (_) {
        // ignore
      }
    }

    for (const resp of responses) {
      if (!resp) continue;
      if (!videoMeta && resp.videoDetails) {
        const vd = resp.videoDetails;
        const thumbs = (vd.thumbnail && vd.thumbnail.thumbnails) || [];
        videoMeta = {
          id: vd.videoId || videoId,
          url: `https://www.youtube.com/watch?v=${vd.videoId || videoId}`,
          title: vd.title || "Video YouTube",
          uploader: vd.author || "YouTube",
          duration: Number(vd.lengthSeconds || 0),
          thumbnail: thumbs.length ? thumbs[thumbs.length - 1].url : `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
        };
      }
      const ps = resp.playabilityStatus || {};
      if (ps.status && ps.status !== "OK") continue;
      const sd = resp.streamingData || {};
      for (const f of sd.formats || []) {
        const norm = normalizeStreamFormat(f, true);
        if (norm) collected.push(norm);
      }
      for (const f of sd.adaptiveFormats || []) {
        const norm = normalizeStreamFormat(f, false);
        if (norm) collected.push(norm);
      }
    }

    if (!collected.length) {
      const reason =
        (visionResp && visionResp.playabilityStatus && visionResp.playabilityStatus.reason) ||
        (androidResp && androidResp.playabilityStatus && androidResp.playabilityStatus.reason) ||
        "";
      if (reason) {
        return { ok: false, error: `YouTube: ${reason}` };
      }
    }
  } catch (err) {
    if (!collected.length) {
      return {
        ok: false,
        error: err && err.message ? err.message : "Gagal membaca stream langsung dari YouTube.",
      };
    }
  }

  // Merge any live captured streams from tab
  if (typeof tabId === "number") {
    const captured = capturedByTab.get(tabId);
    if (captured && captured.streams) {
      for (const s of captured.streams.values()) {
        collected.push(s);
      }
    }
  }

  if (!videoMeta) {
    videoMeta = {
      id: videoId,
      url: `https://www.youtube.com/watch?v=${videoId}`,
      title: "Video YouTube",
      uploader: "YouTube",
      duration: 0,
      thumbnail: `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
    };
  }

  const grouped = pickBestDirectStreams(collected);
  const allStreams = [...grouped.progressive, ...grouped.audio, ...grouped.videoOnly];

  return {
    ok: true,
    video: videoMeta,
    grouped,
    streams: allStreams,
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
    if (addrSpace) fetchOpts.targetAddressSpace = addrSpace;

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
        await chrome.storage.local.set({ mt_api_base: apiBase, mt_server_enabled: true });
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

      if (msg.type === "INSPECT_TAB_DIRECT" || msg.type === "INSPECT_BROWSER_DIRECT") {
        const tabId = msg.tabId ?? (sender.tab && sender.tab.id);
        const url = msg.url || (sender.tab && sender.tab.url) || "";
        const res = await inspectDirectlyZeroServer(url, tabId);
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
