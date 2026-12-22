const MAX_BLOB_BYTES = 450 * 1024 * 1024; // 450 MB safety cap for in-memory Blob / MP4 muxing

let cachedVisitorData = { value: "", expiresAt: 0 };
let dnrReady = false;
let creatingOffscreen = null;

// Map<chromeDownloadId, blobUrl>
const blobUrlsByDownloadId = new Map();
// Map<jobId, { status, pct, error }>
const jobStates = new Map();

async function ensureDynamicHeaderRules() {
  if (dnrReady || !chrome.declarativeNetRequest || !chrome.declarativeNetRequest.updateDynamicRules) {
    return;
  }
  try {
    await chrome.declarativeNetRequest.updateDynamicRules({
      removeRuleIds: [1001, 1002, 1003],
      addRules: [
        {
          id: 1001,
          priority: 2,
          action: {
            type: "modifyHeaders",
            requestHeaders: [{ header: "Origin", operation: "set", value: "https://www.youtube.com" }],
          },
          condition: {
            initiatorDomains: [chrome.runtime.id],
            urlFilter: "||youtube.com/youtubei/v1/player",
            resourceTypes: ["xmlhttprequest", "other"],
          },
        },
        {
          id: 1002,
          priority: 2,
          action: {
            type: "modifyHeaders",
            requestHeaders: [
              { header: "Referer", operation: "set", value: "https://www.tiktok.com/" },
              { header: "Origin", operation: "set", value: "https://www.tiktok.com" },
            ],
          },
          condition: {
            initiatorDomains: [chrome.runtime.id],
            requestDomains: [
              "tiktok.com",
              "tiktokcdn.com",
              "tiktokcdn-us.com",
              "tiktokcdn-eu.com",
              "tiktokv.com",
              "byteoversea.com",
              "ibytedtos.com",
            ],
            resourceTypes: ["xmlhttprequest", "other", "media"],
          },
        },
        {
          id: 1003,
          priority: 2,
          action: {
            type: "modifyHeaders",
            requestHeaders: [{ header: "Referer", operation: "set", value: "https://www.instagram.com/" }],
          },
          condition: {
            initiatorDomains: [chrome.runtime.id],
            requestDomains: ["cdninstagram.com", "fbcdn.net"],
            resourceTypes: ["xmlhttprequest", "other", "media"],
          },
        },
      ],
    });
    dnrReady = true;
  } catch (_) {
    // static rules.json covers it
  }
}

async function ensureOffscreenDocument() {
  if (chrome.runtime.getContexts) {
    const existing = await chrome.runtime.getContexts({
      contextTypes: ["OFFSCREEN_DOCUMENT"],
    });
    if (existing.length > 0) return;
  }
  if (creatingOffscreen) {
    await creatingOffscreen;
    return;
  }
  creatingOffscreen = chrome.offscreen
    .createDocument({
      url: "offscreen.html",
      reasons: ["BLOBS"],
      justification: "Download and mux media streams reliably into local Blob files",
    })
    .catch((err) => {
      if (!String(err && err.message).includes("Only a single offscreen")) {
        throw err;
      }
    })
    .finally(() => {
      creatingOffscreen = null;
    });
  await creatingOffscreen;
}

chrome.runtime.onInstalled.addListener(() => {
  ensureDynamicHeaderRules();
});

chrome.runtime.onStartup.addListener(() => {
  ensureDynamicHeaderRules();
});

chrome.downloads.onChanged.addListener((delta) => {
  if (!delta || typeof delta.id !== "number") return;
  const stateVal = delta.state && delta.state.current;
  if (stateVal === "complete" || stateVal === "interrupted") {
    const blobUrl = blobUrlsByDownloadId.get(delta.id);
    if (blobUrl) {
      blobUrlsByDownloadId.delete(delta.id);
      chrome.runtime
        .sendMessage({
          target: "offscreen",
          type: "OFFSCREEN_REVOKE",
          blobUrl,
        })
        .catch(() => {});
    }
  }
});

/* ---------------- Shared Helpers ---------------- */

function sanitizeFilename(name, maxLen = 115) {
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

function buildFinalFilename(rawName, ext) {
  const cleanExt = String(ext || "mp4").replace(/[^a-z0-9]/gi, "").toLowerCase() || "mp4";
  const stem = sanitizeFilename(rawName || "video");
  return stem.toLowerCase().endsWith(`.${cleanExt}`) ? stem : `${stem}.${cleanExt}`;
}

function buildSocialFilenameStem(username, caption, fallbackLabel) {
  const user = String(username || "")
    .replace(/^@+/, "")
    .replace(/[^A-Za-z0-9._-]+/g, "")
    .trim();
  const handle = user ? `@${user}` : "";

  let shortCap = String(caption || "")
    .replace(/[\r\n\t]+/g, " ")
    .replace(/[<>:"/\\|?*\x00-\x1f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  if (shortCap.length > 56) {
    const cut = shortCap.slice(0, 56);
    const lastSpace = cut.lastIndexOf(" ");
    shortCap = (lastSpace > 24 ? cut.slice(0, lastSpace) : cut).trim();
  }

  if (handle && shortCap) return `${handle} - ${shortCap}`;
  if (handle) return `${handle} - ${fallbackLabel}`;
  if (shortCap) return shortCap;
  return fallbackLabel;
}

function formatBytes(bytes) {
  const n = Number(bytes);
  if (!n || !Number.isFinite(n) || n <= 0) return "";
  const units = ["B", "KB", "MB", "GB"];
  let val = n;
  let idx = 0;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx += 1;
  }
  return idx >= 2 ? `${val.toFixed(1)} ${units[idx]}` : `${Math.round(val)} ${units[idx]}`;
}

function detectCodecTag(mimeType) {
  const m = String(mimeType || "").toLowerCase();
  if (m.includes("avc1") || m.includes("h264")) return "H.264";
  if (m.includes("bytevc1") || m.includes("hvc1") || m.includes("hev1") || m.includes("h265") || m.includes("hevc")) {
    return "HEVC";
  }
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

function detectPlatform(raw) {
  const trimmed = String(raw || "").trim();
  if (!trimmed) return "unknown";
  if (/^[A-Za-z0-9_-]{11}$/.test(trimmed)) return "youtube";
  try {
    const u = new URL(/^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`);
    const h = u.hostname.toLowerCase();
    if (/(^|\.)(youtube\.com|youtu\.be|youtube-nocookie\.com)$/.test(h)) return "youtube";
    if (/(^|\.)tiktok\.com$/.test(h)) return "tiktok";
    if (/(^|\.)instagram\.com$/.test(h)) return "instagram";
  } catch (_) {
    // ignore
  }
  return "unknown";
}

function decodeXmlEntities(str) {
  return String(str || "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

/* ---------------- YouTube Extractor (Zero-Server, Original Audio Priority) ---------------- */

function extractYouTubeVideoId(raw) {
  const trimmed = String(raw || "").trim();
  if (/^[A-Za-z0-9_-]{11}$/.test(trimmed)) return trimmed;
  try {
    const u = new URL(/^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`);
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
  await ensureDynamicHeaderRules();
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
  if (!res.ok) return null;
  return res.json();
}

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
        hl: "id",
        gl: "ID",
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
        hl: "id",
        gl: "ID",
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
      if (r.ok) out.push(await r.json());
    } catch (_) {
      // continue
    }
  }
  return out;
}

function decodeXtagsText(xtags) {
  if (!xtags || typeof xtags !== "string") return "";
  try {
    const norm = xtags.replace(/-/g, "+").replace(/_/g, "/");
    const pad = norm.length % 4 ? "=".repeat(4 - (norm.length % 4)) : "";
    return atob(norm + pad).toLowerCase();
  } catch (_) {
    return String(xtags).toLowerCase();
  }
}

function inspectAudioTrackMeta(f) {
  const at = f && f.audioTrack && typeof f.audioTrack === "object" ? f.audioTrack : null;
  const xtagsTxt = decodeXtagsText(f && f.xtags);
  const trackId = String((at && at.id) || "");
  const displayName = String((at && at.displayName) || "").trim();
  const displayLower = displayName.toLowerCase();
  const isDrc = Boolean(f && f.isDrc) || trackId.toLowerCase().includes("drc") || xtagsTxt.includes("drc");

  if (!at) {
    return {
      hasMultiAudio: false,
      isOriginal: true,
      isAutoDub: false,
      isDefault: true,
      isDrc,
      trackId: "",
      langName: "",
    };
  }

  const isAutoDub =
    Boolean(at.isAutoDubbed) ||
    /\.10($|\.)/.test(trackId) ||
    xtagsTxt.includes("dubbed-auto") ||
    displayLower.includes("auto-dub") ||
    displayLower.includes("sulih suara otomatis");

  const isOriginal =
    !isAutoDub &&
    (xtagsTxt.includes("original") ||
      /\.4($|\.)/.test(trackId) ||
      displayLower.includes("original") ||
      displayLower.includes("asli"));

  return {
    hasMultiAudio: true,
    isOriginal,
    isAutoDub,
    isDefault: Boolean(at.audioIsDefault),
    isDrc,
    trackId,
    langName: displayName,
  };
}

function audioTrackRank(s) {
  return (
    (s.isOriginal ? 100000 : 0) +
    (s.isAutoDub ? 0 : 10000) +
    (s.isDrc ? 0 : 1000) +
    (s.isDefault ? 100 : 0) +
    Math.min(99, Math.round((s.bitrate || 0) / 4))
  );
}

function normalizeYouTubeFormat(f, isProgressive) {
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
  const trackMeta = inspectAudioTrackMeta(f);

  let label = "";
  let note = "";
  if (isProgressive) {
    label = height ? resolutionLabel(height, fps) : f.qualityLabel || `MP4 ${itag}`;
    note = trackMeta.langName ? `Video + Audio · ${trackMeta.langName}` : "Video + Audio · Siap putar";
  } else if (isAudio) {
    label = `${ext.toUpperCase()} ${kbps ? `${kbps} kbps` : "Audio"}`;
    const noteParts = [codec || (ext === "m4a" ? "AAC" : "Opus")];
    if (trackMeta.langName) noteParts.push(trackMeta.langName);
    else noteParts.push("Audio asli");
    if (trackMeta.isDrc) noteParts.push("DRC");
    note = noteParts.join(" · ");
  } else {
    label = height ? resolutionLabel(height, fps) : f.qualityLabel || `Video ${itag}`;
    note = [codec, "Video saja (tanpa audio)"].filter(Boolean).join(" · ");
  }

  return {
    id: `yt_${itag}_${isProgressive ? "p" : isAudio ? "a" : "v"}_${trackMeta.trackId || "0"}`,
    platform: "youtube",
    itag,
    label,
    kind: isProgressive ? "progressive" : isAudio ? "audio" : "video-only",
    ext,
    height,
    fps,
    bitrate: kbps,
    codec,
    isDrc: trackMeta.isDrc,
    hasMultiAudio: trackMeta.hasMultiAudio,
    isOriginal: trackMeta.isOriginal,
    isAutoDub: trackMeta.isAutoDub,
    isDefault: trackMeta.isDefault,
    langName: trackMeta.langName,
    note,
    size_bytes: clen || null,
    size_text: formatBytes(clen),
    url: f.url,
    useRange: true,
    credentialsMode: "omit",
  };
}

function pickBestYouTubeStreams(rawList) {
  const nativeProgressive = [];
  const audioByKey = new Map();
  const videoByHeight = new Map();
  const mp4VideoByHeight = new Map();

  for (const s of rawList) {
    if (!s || !s.url) continue;
    if (s.kind === "progressive") {
      if (!nativeProgressive.some((p) => p.itag === s.itag && p.langName === s.langName)) {
        nativeProgressive.push(s);
      }
      continue;
    }

    if (s.kind === "audio") {
      const bucket = s.bitrate >= 115 ? "high" : s.bitrate >= 65 ? "mid" : "low";
      const key = `${s.ext}_${bucket}`;
      const existing = audioByKey.get(key);
      if (!existing || audioTrackRank(s) > audioTrackRank(existing)) {
        audioByKey.set(key, s);
      }
      continue;
    }

    if (s.kind === "video-only") {
      const h = s.height || 0;
      if (h < 240) continue;

      const scoreAny = (x) => {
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
      const existingAny = videoByHeight.get(h);
      if (!existingAny || scoreAny(s) > scoreAny(existingAny)) {
        videoByHeight.set(h, s);
      }

      if (s.ext === "mp4") {
        const scoreMp4 = (x) => {
          const codecRank =
            h <= 1080
              ? x.codec === "H.264"
                ? 3
                : x.codec === "AV1"
                ? 2
                : 1
              : x.codec === "AV1"
              ? 3
              : x.codec === "H.264"
              ? 2
              : 1;
          return codecRank * 100 + (x.fps || 30);
        };
        const existingMp4 = mp4VideoByHeight.get(h);
        if (!existingMp4 || scoreMp4(s) > scoreMp4(existingMp4)) {
          mp4VideoByHeight.set(h, s);
        }
      }
    }
  }

  const allAudioCandidates = Array.from(audioByKey.values());
  const hasAnyOriginal = allAudioCandidates.some((a) => a.hasMultiAudio && a.isOriginal);
  const filteredAudio = hasAnyOriginal ? allAudioCandidates.filter((a) => a.isOriginal) : allAudioCandidates;

  const audio = filteredAudio.sort((a, b) => {
    const extOrder = (e) => (e === "m4a" ? 0 : 1);
    if (extOrder(a.ext) !== extOrder(b.ext)) return extOrder(a.ext) - extOrder(b.ext);
    return audioTrackRank(b) - audioTrackRank(a);
  });

  const bestM4a = audio.find((a) => a.ext === "m4a") || null;

  const combinedByHeight = new Map();
  if (bestM4a) {
    for (const [h, v] of mp4VideoByHeight.entries()) {
      if (h < 360) continue;
      const totalBytes = (v.size_bytes || 0) + (bestM4a.size_bytes || 0);
      if (totalBytes > MAX_BLOB_BYTES) continue;
      const langSuffix = bestM4a.langName ? ` · ${bestM4a.langName}` : " · Video + Audio";
      combinedByHeight.set(h, {
        id: `mux_${h}_${v.itag}`,
        platform: "youtube",
        itag: v.itag,
        label: v.label,
        kind: "progressive",
        ext: "mp4",
        height: h,
        fps: v.fps,
        codec: v.codec,
        needsMux: true,
        url: v.url,
        size_bytes: totalBytes || null,
        video_size_bytes: v.size_bytes || null,
        audio_url: bestM4a.url,
        audio_size_bytes: bestM4a.size_bytes || null,
        size_text: formatBytes(totalBytes),
        note: `${v.codec || "MP4"} + AAC${langSuffix}`,
        useRange: true,
        credentialsMode: "omit",
      });
    }
  }

  for (const p of nativeProgressive) {
    const h = p.height || 360;
    if (combinedByHeight.has(h) && bestM4a && bestM4a.hasMultiAudio && !p.isOriginal) {
      continue;
    }
    if (!combinedByHeight.has(h) || p.isOriginal) {
      combinedByHeight.set(h, p);
    }
  }

  const progressive = Array.from(combinedByHeight.values()).sort((a, b) => (b.height || 0) - (a.height || 0));
  const videoOnly = Array.from(videoByHeight.values()).sort((a, b) => (b.height || 0) - (a.height || 0));

  return { progressive, audio, videoOnly };
}

function readYouTubeMetaMainWorld() {
  try {
    const player = document.getElementById("movie_player");
    let resp = null;
    if (player && typeof player.getPlayerResponse === "function") {
      resp = player.getPlayerResponse();
    }
    if (!resp && window.ytInitialPlayerResponse) {
      resp = window.ytInitialPlayerResponse;
    }
    if (!resp || !resp.videoDetails) return { ok: false };
    const vd = resp.videoDetails;
    const thumbs = (vd.thumbnail && vd.thumbnail.thumbnails) || [];
    const bestThumb = thumbs.length ? thumbs[thumbs.length - 1].url : "";
    return {
      ok: true,
      video: {
        id: vd.videoId || "",
        url: vd.videoId ? `https://www.youtube.com/watch?v=${vd.videoId}` : window.location.href,
        title: vd.title || document.title.replace(/\s*-\s*YouTube$/i, ""),
        filenameStem: vd.title || document.title.replace(/\s*-\s*YouTube$/i, ""),
        uploader: vd.author || "YouTube",
        duration: Number(vd.lengthSeconds || 0),
        thumbnail: bestThumb,
      },
    };
  } catch (_) {
    return { ok: false };
  }
}

async function inspectYouTube(rawUrl, tabId) {
  let videoId = extractYouTubeVideoId(rawUrl);
  let videoMeta = null;

  if (typeof tabId === "number") {
    try {
      const results = await chrome.scripting.executeScript({
        target: { tabId },
        world: "MAIN",
        func: readYouTubeMetaMainWorld,
      });
      if (results && results[0] && results[0].result && results[0].result.ok) {
        videoMeta = results[0].result.video;
        if (!videoId && videoMeta && videoMeta.id) {
          videoId = videoMeta.id;
        }
      }
    } catch (_) {
      // ignore if tab is not YouTube
    }
  }

  if (!videoId) {
    return {
      ok: false,
      error: "Masukkan tautan YouTube yang valid atau buka tab YouTube, TikTok, atau Instagram.",
    };
  }

  const collected = [];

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
          hl: "id",
          gl: "ID",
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
          hl: "id",
          gl: "ID",
        },
        "101",
        visitor
      ).catch(() => null),
    ]);

    let responses = [androidResp, visionResp].filter(Boolean);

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
          filenameStem: vd.title || "Video YouTube",
          uploader: vd.author || "YouTube",
          duration: Number(vd.lengthSeconds || 0),
          thumbnail: thumbs.length ? thumbs[thumbs.length - 1].url : `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
        };
      }
      const ps = resp.playabilityStatus || {};
      if (ps.status && ps.status !== "OK") continue;
      const sd = resp.streamingData || {};
      for (const f of sd.formats || []) {
        const norm = normalizeYouTubeFormat(f, true);
        if (norm) collected.push(norm);
      }
      for (const f of sd.adaptiveFormats || []) {
        const norm = normalizeYouTubeFormat(f, false);
        if (norm) collected.push(norm);
      }
    }

    if (!collected.length) {
      const reason =
        (visionResp && visionResp.playabilityStatus && visionResp.playabilityStatus.reason) ||
        (androidResp && androidResp.playabilityStatus && androidResp.playabilityStatus.reason) ||
        "";
      if (reason) return { ok: false, error: `YouTube: ${reason}` };
    }
  } catch (err) {
    return {
      ok: false,
      error: err && err.message ? err.message : "Gagal membaca stream langsung dari YouTube.",
    };
  }

  if (!videoMeta) {
    videoMeta = {
      id: videoId,
      url: `https://www.youtube.com/watch?v=${videoId}`,
      title: "Video YouTube",
      filenameStem: "Video YouTube",
      uploader: "YouTube",
      duration: 0,
      thumbnail: `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
    };
  }

  const grouped = pickBestYouTubeStreams(collected);
  return {
    ok: true,
    platform: "youtube",
    video: videoMeta,
    grouped,
    streams: [...grouped.progressive, ...grouped.audio, ...grouped.videoOnly],
  };
}

/* ---------------- TikTok Extractor (Active Tab, No-Watermark + Audio) ---------------- */

function readTikTokActiveTabMainWorld() {
  try {
    const cache = window.__mtMediaCache;
    if (cache && typeof cache.scanDomScripts === "function") {
      cache.scanDomScripts();
    }

    // Also scan SSR scripts directly in case tab was opened before extension reload
    const localItems = new Map();
    if (cache && cache.tiktok) {
      for (const [k, v] of cache.tiktok.entries()) localItems.set(k, v);
    }

    const walk = (root, depth = 0, seen = new WeakSet()) => {
      if (!root || typeof root !== "object" || depth > 12 || seen.has(root)) return;
      seen.add(root);
      if (Array.isArray(root)) {
        for (let i = 0; i < root.length; i += 1) walk(root[i], depth + 1, seen);
        return;
      }
      if (root.id && root.video && (root.video.playAddr || (Array.isArray(root.video.bitrateInfo) && root.video.bitrateInfo.length))) {
        localItems.set(String(root.id), root);
      }
      const keys = Object.keys(root);
      for (let i = 0; i < keys.length; i += 1) {
        const val = root[keys[i]];
        if (val && typeof val === "object") walk(val, depth + 1, seen);
      }
    };

    for (const id of ["__UNIVERSAL_DATA_FOR_REHYDRATION__", "SIGI_STATE", "sigi-persisted-data"]) {
      const el = document.getElementById(id);
      if (el && el.textContent) {
        try {
          walk(JSON.parse(el.textContent));
        } catch (_) {
          // ignore
        }
      }
    }

    // 1. Identify active video ID from URL or currently playing / most visible <video> in viewport
    let activeId = "";
    const urlMatch = window.location.pathname.match(/\/video\/(\d{10,25})/);
    if (urlMatch) activeId = urlMatch[1];

    let bestVideoEl = null;
    let bestScore = -1;
    const vw = window.innerWidth || 1280;
    const vh = window.innerHeight || 800;
    for (const v of document.querySelectorAll("video")) {
      const rect = v.getBoundingClientRect();
      if (rect.width < 80 || rect.height < 80) continue;
      const visW = Math.max(0, Math.min(rect.right, vw) - Math.max(rect.left, 0));
      const visH = Math.max(0, Math.min(rect.bottom, vh) - Math.max(rect.top, 0));
      const area = visW * visH;
      if (area <= 0) continue;
      const playingBonus = !v.paused && !v.ended ? 1e9 : 0;
      const score = playingBonus + area;
      if (score > bestScore) {
        bestScore = score;
        bestVideoEl = v;
      }
    }

    if (!activeId && bestVideoEl) {
      let node = bestVideoEl;
      for (let step = 0; step < 12 && node; step += 1) {
        if (node.id) {
          const idm = String(node.id).match(/(\d{15,22})/);
          if (idm) {
            activeId = idm[1];
            break;
          }
        }
        if (node.querySelector) {
          const link = node.querySelector('a[href*="/video/"]');
          if (link) {
            const lm = link.getAttribute("href").match(/\/video\/(\d{10,25})/);
            if (lm) {
              activeId = lm[1];
              break;
            }
          }
        }
        node = node.parentElement;
      }
    }

    let item = activeId ? localItems.get(activeId) : null;

    // Match by playing <video> src if ID lookup missed
    if (!item && bestVideoEl) {
      const curSrc = bestVideoEl.currentSrc || bestVideoEl.src || "";
      if (curSrc && curSrc.startsWith("http")) {
        for (const cand of localItems.values()) {
          const pa = cand.video && cand.video.playAddr;
          if (typeof pa === "string" && pa && (curSrc.includes(pa.slice(0, 60)) || pa.includes(curSrc.slice(0, 60)))) {
            item = cand;
            break;
          }
        }
      }
    }

    // Last resort: single cached item on detail page
    if (!item && localItems.size === 1) {
      item = Array.from(localItems.values())[0];
    }

    if (item) {
      const author =
        typeof item.author === "string"
          ? item.author
          : (item.author && (item.author.uniqueId || item.author.nickname)) || "";
      const v = item.video || {};
      const m = item.music || {};

      const bitrates = [];
      for (const bi of Array.isArray(v.bitrateInfo) ? v.bitrateInfo : []) {
        const pa = bi.PlayAddr || bi.playAddr || {};
        const urlList = Array.isArray(pa.UrlList) ? pa.UrlList.filter((u) => typeof u === "string" && u.startsWith("http")) : [];
        if (!urlList.length) continue;
        bitrates.push({
          gearName: bi.GearName || "",
          bitrate: Number(bi.Bitrate || 0),
          codecType: String(bi.CodecType || ""),
          height: Number(pa.Height || v.height || 0),
          width: Number(pa.Width || v.width || 0),
          dataSize: Number(pa.DataSize || 0),
          urls: urlList,
        });
      }

      let directPlayUrls = [];
      if (typeof v.playAddr === "string" && v.playAddr.startsWith("http")) {
        directPlayUrls.push(v.playAddr);
      } else if (v.PlayAddrStruct && Array.isArray(v.PlayAddrStruct.UrlList)) {
        directPlayUrls = v.PlayAddrStruct.UrlList.filter((u) => typeof u === "string" && u.startsWith("http"));
      }

      const audioUrl = typeof m.playUrl === "string" && m.playUrl.startsWith("http") ? m.playUrl : "";

      return {
        ok: true,
        item: {
          id: String(item.id || activeId || ""),
          url: author && item.id ? `https://www.tiktok.com/@${author}/video/${item.id}` : window.location.href,
          username: author,
          caption: String(item.desc || ""),
          duration: Number(v.duration || 0),
          width: Number(v.width || 0),
          height: Number(v.height || 0),
          thumbnail: v.cover || v.originCover || v.dynamicCover || "",
          bitrates,
          directPlayUrls,
          audioUrl,
          musicTitle: String(m.title || ""),
          musicAuthor: String(m.authorName || ""),
        },
      };
    }

    // Fallback: direct <video src="https://..."> in DOM (non-blob)
    if (bestVideoEl) {
      const src = bestVideoEl.currentSrc || bestVideoEl.src || "";
      if (src.startsWith("http")) {
        let user = "";
        const um = window.location.pathname.match(/\/@([A-Za-z0-9._]+)/);
        if (um) user = um[1];
        return {
          ok: true,
          item: {
            id: activeId || String(Date.now()),
            url: window.location.href,
            username: user,
            caption: document.title.replace(/\s*\|\s*TikTok$/i, ""),
            duration: Number.isFinite(bestVideoEl.duration) ? Math.round(bestVideoEl.duration) : 0,
            width: bestVideoEl.videoWidth || 0,
            height: bestVideoEl.videoHeight || 0,
            thumbnail: bestVideoEl.poster || "",
            bitrates: [],
            directPlayUrls: [src],
            audioUrl: "",
            musicTitle: "",
            musicAuthor: "",
          },
        };
      }
    }

    return {
      ok: false,
      error: "Video TikTok belum terdeteksi di tab ini. Putar videonya atau refresh halaman TikTok lalu coba lagi.",
    };
  } catch (err) {
    return {
      ok: false,
      error: err && err.message ? err.message : "Gagal membaca data video TikTok.",
    };
  }
}

function inferTikTokHeight(bi, fallbackH) {
  const gear = String(bi.gearName || "").toLowerCase();
  const gm = gear.match(/(2160|1440|1080|720|540|480|360)/);
  if (gm) return Number(gm[1]);
  const w = Number(bi.width || 0);
  const h = Number(bi.height || fallbackH || 0);
  if (w > 0 && h > 0) return Math.min(w, h); // Vertical 720x1280 is 720p, 1080x1920 is 1080p
  return h || 720;
}

async function inspectTikTok(rawUrl, tabId) {
  if (typeof tabId !== "number") {
    return {
      ok: false,
      error: "Buka video TikTok di tab Chrome terlebih dahulu lalu klik ikon Marco Tube.",
    };
  }

  let res;
  try {
    const execRes = await chrome.scripting.executeScript({
      target: { tabId },
      world: "MAIN",
      func: readTikTokActiveTabMainWorld,
    });
    res = execRes && execRes[0] && execRes[0].result;
  } catch (err) {
    return {
      ok: false,
      error: "Tidak dapat mengakses tab TikTok. Pastikan Anda berada di halaman tiktok.com lalu coba lagi.",
    };
  }

  if (!res || !res.ok || !res.item) {
    return {
      ok: false,
      error: (res && res.error) || "Video TikTok tidak ditemukan pada tab aktif.",
    };
  }

  const it = res.item;
  const filenameStem = buildSocialFilenameStem(it.username, it.caption, `TikTok ${it.id || "video"}`);

  // Build deduplicated no-watermark Video + Audio list (prefer H.264 over HEVC per resolution)
  const byHeightCodec = new Map();
  for (const bi of it.bitrates || []) {
    if (!bi.urls || !bi.urls.length) continue;
    const h = inferTikTokHeight(bi, it.height);
    const codec = detectCodecTag(bi.codecType || bi.gearName) || "H.264";
    const isHevc = codec === "HEVC";
    const key = `${h}_${isHevc ? "hevc" : "h264"}`;
    const existing = byHeightCodec.get(key);
    if (!existing || (bi.bitrate || 0) > (existing.bitrate || 0)) {
      byHeightCodec.set(key, {
        id: `tt_${h}_${isHevc ? "hevc" : "h264"}`,
        platform: "tiktok",
        label: resolutionLabel(h, 30),
        kind: "progressive",
        ext: "mp4",
        height: h,
        bitrate: bi.bitrate || 0,
        codec,
        isHevc,
        note: `${codec} · Tanpa watermark`,
        size_bytes: bi.dataSize || null,
        size_text: formatBytes(bi.dataSize),
        url: bi.urls[0],
        fallbackUrls: bi.urls.slice(1),
        useRange: false,
        credentialsMode: "include",
      });
    }
  }

  // Keep H.264 for every height, and include HEVC only if it gives a higher resolution than best H.264
  const h264List = Array.from(byHeightCodec.values()).filter((x) => !x.isHevc);
  const hevcList = Array.from(byHeightCodec.values()).filter((x) => x.isHevc);
  const maxH264 = h264List.reduce((acc, x) => Math.max(acc, x.height), 0);
  const progressive = [...h264List, ...hevcList.filter((x) => x.height > maxH264 || h264List.length === 0)];

  if (!progressive.length && it.directPlayUrls && it.directPlayUrls.length) {
    const h = it.width && it.height ? Math.min(it.width, it.height) : it.height || 720;
    progressive.push({
      id: "tt_direct",
      platform: "tiktok",
      label: resolutionLabel(h, 30),
      kind: "progressive",
      ext: "mp4",
      height: h,
      codec: "H.264",
      note: "MP4 · Tanpa watermark",
      size_bytes: null,
      size_text: "",
      url: it.directPlayUrls[0],
      fallbackUrls: it.directPlayUrls.slice(1),
      useRange: false,
      credentialsMode: "include",
    });
  }

  progressive.sort((a, b) => (b.height || 0) - (a.height || 0) || (a.isHevc ? 1 : 0) - (b.isHevc ? 1 : 0));

  const audio = [];
  if (it.audioUrl) {
    const isM4a = /\.m4a(\?|$)/i.test(it.audioUrl);
    const ext = isM4a ? "m4a" : "mp3";
    const musicDesc = [it.musicTitle, it.musicAuthor].filter(Boolean).join(" — ");
    audio.push({
      id: "tt_audio",
      platform: "tiktok",
      label: `${ext.toUpperCase()} Audio asli`,
      kind: "audio",
      ext,
      note: musicDesc ? musicDesc.slice(0, 48) : "Suara asli TikTok",
      size_bytes: null,
      size_text: "",
      url: it.audioUrl,
      fallbackUrls: [],
      useRange: false,
      credentialsMode: "include",
    });
  }

  if (!progressive.length && !audio.length) {
    return {
      ok: false,
      error: "Tidak ada stream video yang dapat diambil dari postingan TikTok ini.",
    };
  }

  return {
    ok: true,
    platform: "tiktok",
    video: {
      id: it.id,
      url: it.url,
      title: it.caption || (it.username ? `Video @${it.username}` : "Video TikTok"),
      filenameStem,
      uploader: it.username ? `@${it.username}` : "TikTok",
      duration: it.duration || 0,
      thumbnail: it.thumbnail || "",
    },
    grouped: {
      progressive,
      audio,
      videoOnly: [],
    },
    streams: [...progressive, ...audio],
  };
}

/* ---------------- Instagram Extractor (Reels & Post Video, Progressive + DASH Mux) ---------------- */

function parseInstagramDashManifest(xmlRaw) {
  if (!xmlRaw || typeof xmlRaw !== "string") return { videos: [], audios: [] };
  const videos = [];
  const audios = [];

  const adaptRegex = /<AdaptationSet\b([^>]*)>([\s\S]*?)<\/AdaptationSet>/gi;
  let am;
  while ((am = adaptRegex.exec(xmlRaw)) !== null) {
    const setAttrs = am[1] || "";
    const setBody = am[2] || "";
    const setMime = (setAttrs.match(/mimeType="([^"]+)"/i) || [])[1] || "";

    const repRegex = /<Representation\b([^>]*)>([\s\S]*?)<\/Representation>/gi;
    let rm;
    while ((rm = repRegex.exec(setBody)) !== null) {
      const attrs = rm[1] || "";
      const body = rm[2] || "";
      const baseMatch = body.match(/<BaseURL[^>]*>([\s\S]*?)<\/BaseURL>/i);
      if (!baseMatch) continue;
      const url = decodeXmlEntities(baseMatch[1].trim());
      if (!url.startsWith("http")) continue;

      const mime = (attrs.match(/mimeType="([^"]+)"/i) || [])[1] || setMime;
      const codecs = (attrs.match(/codecs="([^"]+)"/i) || [])[1] || "";
      const width = Number((attrs.match(/width="(\d+)"/i) || [])[1] || 0);
      const height = Number((attrs.match(/height="(\d+)"/i) || [])[1] || 0);
      const bandwidth = Number((attrs.match(/bandwidth="(\d+)"/i) || [])[1] || 0);
      const isAudio = mime.startsWith("audio/") || codecs.startsWith("mp4a");
      const isMp4 = mime.includes("mp4") || codecs.startsWith("avc") || codecs.startsWith("mp4a");

      if (!isMp4) continue;

      if (isAudio) {
        audios.push({
          url,
          bitrate: Math.round(bandwidth / 1000),
          codec: detectCodecTag(codecs) || "AAC",
        });
      } else {
        const resH = width > 0 && height > 0 ? Math.min(width, height) : height || 720;
        videos.push({
          url,
          width,
          height: resH,
          bitrate: Math.round(bandwidth / 1000),
          codec: detectCodecTag(codecs) || "H.264",
        });
      }
    }
  }

  videos.sort((a, b) => b.height - a.height || b.bitrate - a.bitrate);
  audios.sort((a, b) => b.bitrate - a.bitrate);
  return { videos, audios };
}

async function readInstagramActiveTabMainWorld() {
  try {
    const cache = window.__mtMediaCache;
    if (cache && typeof cache.scanDomScripts === "function") {
      cache.scanDomScripts();
    }

    const localItems = new Map();
    if (cache && cache.instagram) {
      for (const [k, v] of cache.instagram.entries()) localItems.set(k, v);
    }

    const walk = (root, depth = 0, seen = new WeakSet()) => {
      if (!root || typeof root !== "object" || depth > 14 || seen.has(root)) return;
      seen.add(root);
      if (Array.isArray(root)) {
        for (let i = 0; i < root.length; i += 1) walk(root[i], depth + 1, seen);
        return;
      }
      const code = typeof root.code === "string" ? root.code : typeof root.shortcode === "string" ? root.shortcode : "";
      const hasVid =
        (Array.isArray(root.video_versions) && root.video_versions.length > 0) ||
        typeof root.video_url === "string" ||
        typeof root.video_dash_manifest === "string";
      if (code && hasVid) {
        localItems.set(code, root);
        if (root.pk) localItems.set(String(root.pk), root);
      }
      const keys = Object.keys(root);
      for (let i = 0; i < keys.length; i += 1) {
        const val = root[keys[i]];
        if (val && typeof val === "object") walk(val, depth + 1, seen);
      }
    };

    const scripts = document.querySelectorAll('script[type="application/json"]');
    for (let i = 0; i < scripts.length; i += 1) {
      const txt = scripts[i].textContent;
      if (txt && (txt.includes("video_versions") || txt.includes("video_dash_manifest") || txt.includes("video_url"))) {
        try {
          walk(JSON.parse(txt));
        } catch (_) {
          // ignore
        }
      }
    }

    // 1. Detect active shortcode from URL or most visible / playing <video>
    let activeCode = "";
    const pm = window.location.pathname.match(/\/(?:reel|reels|p|tv)\/([A-Za-z0-9_-]{5,20})/);
    if (pm) activeCode = pm[1];

    let bestVideoEl = null;
    let bestScore = -1;
    const vw = window.innerWidth || 1280;
    const vh = window.innerHeight || 800;
    for (const v of document.querySelectorAll("video")) {
      const rect = v.getBoundingClientRect();
      if (rect.width < 80 || rect.height < 80) continue;
      const visW = Math.max(0, Math.min(rect.right, vw) - Math.max(rect.left, 0));
      const visH = Math.max(0, Math.min(rect.bottom, vh) - Math.max(rect.top, 0));
      const area = visW * visH;
      if (area <= 0) continue;
      const playingBonus = !v.paused && !v.ended ? 1e9 : 0;
      const score = playingBonus + area;
      if (score > bestScore) {
        bestScore = score;
        bestVideoEl = v;
      }
    }

    if (!activeCode && bestVideoEl) {
      let node = bestVideoEl;
      for (let step = 0; step < 12 && node; step += 1) {
        if (node.querySelector) {
          const link = node.querySelector('a[href*="/reel/"], a[href*="/p/"]');
          if (link) {
            const lm = link.getAttribute("href").match(/\/(?:reel|p)\/([A-Za-z0-9_-]{5,20})/);
            if (lm) {
              activeCode = lm[1];
              break;
            }
          }
        }
        node = node.parentElement;
      }
    }

    let media = activeCode ? localItems.get(activeCode) : null;

    // 2. If shortcode known but not in cache yet (e.g. tab opened before extension installed), query IG's own authenticated media endpoint
    if (!media && activeCode) {
      try {
        const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
        let mediaId = 0n;
        for (const ch of activeCode) {
          const idx = alphabet.indexOf(ch);
          if (idx < 0) {
            mediaId = 0n;
            break;
          }
          mediaId = mediaId * 64n + BigInt(idx);
        }
        if (mediaId > 0n) {
          const r = await fetch(`https://www.instagram.com/api/v1/media/${mediaId.toString()}/info/`, {
            credentials: "include",
            headers: {
              "X-IG-App-ID": "936619743392459",
              "X-Requested-With": "XMLHttpRequest",
            },
          });
          if (r.ok) {
            const data = await r.json();
            if (data && Array.isArray(data.items) && data.items[0]) {
              media = data.items[0];
            }
          }
        }
      } catch (_) {
        // ignore fallback error
      }
    }

    // 3. Fallback: if only one video cached on current page
    if (!media && localItems.size === 1) {
      media = Array.from(localItems.values())[0];
    }

    if (media) {
      const code = media.code || media.shortcode || activeCode || "";
      const userObj = media.user || media.owner || {};
      const username = userObj.username || "";
      const caption =
        (media.caption && media.caption.text) ||
        (media.edge_media_to_caption &&
          media.edge_media_to_caption.edges &&
          media.edge_media_to_caption.edges[0] &&
          media.edge_media_to_caption.edges[0].node &&
          media.edge_media_to_caption.edges[0].node.text) ||
        "";
      const thumb =
        (media.image_versions2 &&
          Array.isArray(media.image_versions2.candidates) &&
          media.image_versions2.candidates[0] &&
          media.image_versions2.candidates[0].url) ||
        media.display_url ||
        (bestVideoEl && bestVideoEl.poster) ||
        "";

      const versions = [];
      for (const vv of Array.isArray(media.video_versions) ? media.video_versions : []) {
        if (vv && typeof vv.url === "string" && vv.url.startsWith("http")) {
          versions.push({
            url: vv.url,
            width: Number(vv.width || 0),
            height: Number(vv.height || 0),
            type: Number(vv.type || 0),
          });
        }
      }
      if (typeof media.video_url === "string" && media.video_url.startsWith("http")) {
        versions.push({
          url: media.video_url,
          width: Number((media.dimensions && media.dimensions.width) || 0),
          height: Number((media.dimensions && media.dimensions.height) || 0),
          type: 0,
        });
      }

      return {
        ok: true,
        item: {
          code,
          url: code ? `https://www.instagram.com/reel/${code}/` : window.location.href,
          username,
          caption,
          duration: Math.round(Number(media.video_duration || (bestVideoEl && bestVideoEl.duration) || 0)),
          thumbnail: thumb,
          versions,
          dashManifest: typeof media.video_dash_manifest === "string" ? media.video_dash_manifest : "",
        },
      };
    }

    // 4. Last fallback: direct non-blob <video src="https://...">
    if (bestVideoEl) {
      const src = bestVideoEl.currentSrc || bestVideoEl.src || "";
      if (src.startsWith("http")) {
        return {
          ok: true,
          item: {
            code: activeCode || String(Date.now()),
            url: window.location.href,
            username: "",
            caption: document.title.replace(/\s*•\s*Instagram.*$/i, ""),
            duration: Number.isFinite(bestVideoEl.duration) ? Math.round(bestVideoEl.duration) : 0,
            thumbnail: bestVideoEl.poster || "",
            versions: [
              {
                url: src,
                width: bestVideoEl.videoWidth || 0,
                height: bestVideoEl.videoHeight || 0,
                type: 0,
              },
            ],
            dashManifest: "",
          },
        };
      }
    }

    return {
      ok: false,
      error: "Reels atau video Instagram belum terdeteksi. Buka/putar video atau refresh halaman Instagram lalu coba lagi.",
    };
  } catch (err) {
    return {
      ok: false,
      error: err && err.message ? err.message : "Gagal membaca data video Instagram.",
    };
  }
}

async function inspectInstagram(rawUrl, tabId) {
  if (typeof tabId !== "number") {
    return {
      ok: false,
      error: "Buka Reels atau Post video Instagram di tab Chrome terlebih dahulu lalu klik ikon Marco Tube.",
    };
  }

  let res;
  try {
    const execRes = await chrome.scripting.executeScript({
      target: { tabId },
      world: "MAIN",
      func: readInstagramActiveTabMainWorld,
    });
    res = execRes && execRes[0] && execRes[0].result;
  } catch (_) {
    return {
      ok: false,
      error: "Tidak dapat mengakses tab Instagram. Pastikan Anda berada di halaman instagram.com lalu coba lagi.",
    };
  }

  if (!res || !res.ok || !res.item) {
    return {
      ok: false,
      error: (res && res.error) || "Reels atau Post video Instagram tidak ditemukan pada tab aktif.",
    };
  }

  const it = res.item;
  const filenameStem = buildSocialFilenameStem(it.username, it.caption, `Reel ${it.code || "video"}`);

  const dash = parseInstagramDashManifest(it.dashManifest);
  const bestAudio = dash.audios[0] || null;

  const combinedByHeight = new Map();

  // Add DASH HD video + audio mux candidates (e.g. 1080p when progressive only gives 720p)
  if (bestAudio && dash.videos.length) {
    for (const v of dash.videos) {
      const h = v.height || 720;
      if (h < 360 || combinedByHeight.has(h)) continue;
      combinedByHeight.set(h, {
        id: `ig_mux_${h}`,
        platform: "instagram",
        label: resolutionLabel(h, 30),
        kind: "progressive",
        ext: "mp4",
        height: h,
        codec: v.codec,
        needsMux: true,
        url: v.url,
        audio_url: bestAudio.url,
        size_bytes: null,
        video_size_bytes: null,
        audio_size_bytes: null,
        size_text: "",
        note: `${v.codec} + AAC · Video + Audio`,
        useRange: true,
        credentialsMode: "include",
      });
    }
  }

  // Native progressive MP4 versions from Instagram (preferred at same resolution since already muxed!)
  const seenUrls = new Set();
  for (const vv of it.versions || []) {
    if (!vv.url || seenUrls.has(vv.url)) continue;
    seenUrls.add(vv.url);
    const h = vv.width && vv.height ? Math.min(vv.width, vv.height) : vv.height || 720;
    combinedByHeight.set(h, {
      id: `ig_prog_${h}_${vv.type || 0}`,
      platform: "instagram",
      label: resolutionLabel(h, 30),
      kind: "progressive",
      ext: "mp4",
      height: h,
      codec: "H.264",
      needsMux: false,
      url: vv.url,
      fallbackUrls: [],
      size_bytes: null,
      size_text: "",
      note: "MP4 · Video + Audio",
      useRange: false,
      credentialsMode: "include",
    });
  }

  const progressive = Array.from(combinedByHeight.values()).sort((a, b) => (b.height || 0) - (a.height || 0));

  const audio = [];
  if (bestAudio) {
    audio.push({
      id: "ig_audio_m4a",
      platform: "instagram",
      label: `M4A ${bestAudio.bitrate ? `${bestAudio.bitrate} kbps` : "Audio"}`,
      kind: "audio",
      ext: "m4a",
      note: `${bestAudio.codec} · Audio asli Reels`,
      size_bytes: null,
      size_text: "",
      url: bestAudio.url,
      fallbackUrls: [],
      useRange: true,
      credentialsMode: "include",
    });
  }

  const videoOnly = [];
  const seenVidH = new Set();
  for (const v of dash.videos) {
    if (seenVidH.has(v.height)) continue;
    seenVidH.add(v.height);
    videoOnly.push({
      id: `ig_vid_${v.height}`,
      platform: "instagram",
      label: resolutionLabel(v.height, 30),
      kind: "video-only",
      ext: "mp4",
      height: v.height,
      note: `${v.codec} · Video saja (tanpa audio)`,
      size_bytes: null,
      size_text: "",
      url: v.url,
      fallbackUrls: [],
      useRange: true,
      credentialsMode: "include",
    });
  }

  if (!progressive.length && !audio.length && !videoOnly.length) {
    return {
      ok: false,
      error: "Postingan ini tidak memiliki video (hanya foto) atau belum termuat penuh.",
    };
  }

  return {
    ok: true,
    platform: "instagram",
    video: {
      id: it.code,
      url: it.url,
      title: it.caption || (it.username ? `Reel @${it.username}` : "Video Instagram"),
      filenameStem,
      uploader: it.username ? `@${it.username}` : "Instagram",
      duration: it.duration || 0,
      thumbnail: it.thumbnail || "",
    },
    grouped: { progressive, audio, videoOnly },
    streams: [...progressive, ...audio, ...videoOnly],
  };
}

/* ---------------- Unified Download Dispatcher ---------------- */

async function downloadStreamChunked({
  jobId,
  url,
  fallbackUrls,
  filename,
  ext,
  sizeBytes,
  audioUrl,
  audioSizeBytes,
  useRange,
  credentialsMode,
}) {
  await ensureDynamicHeaderRules();
  const finalFilename = buildFinalFilename(filename, ext);
  const knownBytes = Number(sizeBytes || 0);
  const isMux = Boolean(audioUrl);

  if (!isMux && knownBytes > MAX_BLOB_BYTES) {
    const downloadId = await chrome.downloads.download({
      url,
      filename: finalFilename,
      saveAs: false,
    });
    jobStates.set(jobId, { status: "completed", pct: 100, error: "" });
    return { ok: true, downloadId, jobId };
  }

  if (isMux && knownBytes + Number(audioSizeBytes || 0) > MAX_BLOB_BYTES) {
    const msg = "Ukuran video terlalu besar untuk digabung di RAM browser (> 450 MB). Pilih 720p atau 1080p.";
    jobStates.set(jobId, { status: "failed", pct: 0, error: msg });
    return { ok: false, error: msg, jobId };
  }

  jobStates.set(jobId, { status: "downloading", pct: 1, error: "" });
  await ensureOffscreenDocument();

  const offRes = isMux
    ? await chrome.runtime.sendMessage({
        target: "offscreen",
        type: "OFFSCREEN_MUX_DOWNLOAD",
        jobId,
        videoUrl: url,
        videoSizeBytes: knownBytes || null,
        audioUrl,
        audioSizeBytes: Number(audioSizeBytes || 0) || null,
        credentialsMode: credentialsMode || "omit",
        useRange: useRange !== false,
      })
    : await chrome.runtime.sendMessage({
        target: "offscreen",
        type: "OFFSCREEN_DOWNLOAD",
        jobId,
        url,
        fallbackUrls: Array.isArray(fallbackUrls) ? fallbackUrls : [],
        ext,
        sizeBytes: knownBytes || null,
        useRange: Boolean(useRange),
        credentialsMode: credentialsMode || "omit",
      });

  if (!offRes || !offRes.ok || !offRes.blobUrl) {
    // Fallback for single-stream TikTok/IG CDN URLs if offscreen fetch hit strict cookie rules
    if (!isMux && credentialsMode === "include") {
      try {
        const downloadId = await chrome.downloads.download({
          url,
          filename: finalFilename,
          saveAs: false,
        });
        jobStates.set(jobId, { status: "completed", pct: 100, error: "" });
        return { ok: true, downloadId, jobId };
      } catch (_) {
        // fall through to error
      }
    }
    const errMsg = (offRes && offRes.error) || "Gagal download media.";
    jobStates.set(jobId, { status: "failed", pct: 0, error: errMsg });
    return { ok: false, error: errMsg, jobId };
  }

  const downloadId = await chrome.downloads.download({
    url: offRes.blobUrl,
    filename: finalFilename,
    saveAs: false,
  });

  blobUrlsByDownloadId.set(downloadId, offRes.blobUrl);
  jobStates.set(jobId, { status: "completed", pct: 100, error: "" });
  return { ok: true, downloadId, jobId };
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || !msg.type || msg.target === "offscreen") return;

  if (msg.type === "OFFSCREEN_PROGRESS") {
    jobStates.set(msg.jobId, {
      status: msg.status,
      pct: msg.pct || 0,
      error: msg.error || "",
    });
    return false;
  }

  if (msg.type === "GET_JOB_STATUS") {
    const st = jobStates.get(msg.jobId) || null;
    sendResponse({ ok: true, state: st });
    return false;
  }

  (async () => {
    try {
      if (msg.type === "INSPECT_BROWSER_DIRECT" || msg.type === "INSPECT_TAB_DIRECT") {
        const tabId = msg.tabId ?? (sender.tab && sender.tab.id);
        const url = msg.url || (sender.tab && sender.tab.url) || "";
        const platform = detectPlatform(url);

        if (platform === "tiktok") {
          sendResponse(await inspectTikTok(url, tabId));
          return;
        }
        if (platform === "instagram") {
          sendResponse(await inspectInstagram(url, tabId));
          return;
        }
        sendResponse(await inspectYouTube(url, tabId));
        return;
      }

      if (msg.type === "DOWNLOAD_URL") {
        const url = String(msg.url || "").trim();
        if (!url) {
          sendResponse({ ok: false, error: "URL file kosong." });
          return;
        }
        const jobId = msg.jobId || `dl_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
        const res = await downloadStreamChunked({
          jobId,
          url,
          fallbackUrls: msg.fallbackUrls || [],
          filename: msg.filename || "video",
          ext: msg.ext || "mp4",
          sizeBytes: msg.sizeBytes || null,
          audioUrl: msg.audioUrl || null,
          audioSizeBytes: msg.audioSizeBytes || null,
          useRange: msg.useRange,
          credentialsMode: msg.credentialsMode,
        });
        sendResponse(res);
        return;
      }

      sendResponse({ ok: false, error: `Aksi tidak dikenal: ${msg.type}` });
    } catch (err) {
      sendResponse({
        ok: false,
        error: err && err.message ? err.message : "Terjadi kesalahan internal ekstensi.",
      });
    }
  })();
  return true;
});
