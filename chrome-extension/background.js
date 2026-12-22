const MAX_BLOB_BYTES = 450 * 1024 * 1024; // 450 MB safety cap for in-memory Blob / MP4 muxing

let cachedVisitorData = { value: "", expiresAt: 0 };
let dnrReady = false;
let creatingOffscreen = null;

// Map<chromeDownloadId, blobUrl>
const blobUrlsByDownloadId = new Map();
// Map<jobId, { status, pct, error }>
const jobStates = new Map();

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
      justification: "Download chunked YouTube media streams reliably into Blob files",
    })
    .catch((err) => {
      // Ignore if already exists in older Chrome without getContexts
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
  ensureYouTubeOriginRule();
});

chrome.runtime.onStartup.addListener(() => {
  ensureYouTubeOriginRule();
});

chrome.downloads.onChanged.addListener((delta) => {
  if (!delta || typeof delta.id !== "number") return;
  const stateVal = delta.state && delta.state.current;
  if (stateVal === "complete" || stateVal === "interrupted") {
    const blobUrl = blobUrlsByDownloadId.get(delta.id);
    if (blobUrl) {
      blobUrlsByDownloadId.delete(delta.id);
      chrome.runtime.sendMessage({
        target: "offscreen",
        type: "OFFSCREEN_REVOKE",
        blobUrl,
      }).catch(() => {});
    }
  }
});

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

function buildFinalFilename(rawName, ext) {
  const cleanExt = String(ext || "mp4").replace(/[^a-z0-9]/gi, "").toLowerCase() || "mp4";
  const stem = sanitizeFilename(rawName || "video");
  return stem.toLowerCase().endsWith(`.${cleanExt}`) ? stem : `${stem}.${cleanExt}`;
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
  const isDrc =
    Boolean(f && f.isDrc) ||
    trackId.toLowerCase().includes("drc") ||
    xtagsTxt.includes("drc");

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
    source: "innertube",
  };
}

function pickBestDirectStreams(rawList) {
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
  const filteredAudio = hasAnyOriginal
    ? allAudioCandidates.filter((a) => a.isOriginal)
    : allAudioCandidates;

  const audio = filteredAudio.sort((a, b) => {
    const extOrder = (e) => (e === "m4a" ? 0 : 1);
    if (extOrder(a.ext) !== extOrder(b.ext)) return extOrder(a.ext) - extOrder(b.ext);
    return audioTrackRank(b) - audioTrackRank(a);
  });

  const bestM4a = audio.find((a) => a.ext === "m4a") || null;

  // Build full Video + Audio MP4 list always paired with the ORIGINAL audio track
  const combinedByHeight = new Map();
  if (bestM4a) {
    for (const [h, v] of mp4VideoByHeight.entries()) {
      if (h < 360) continue;
      const totalBytes = (v.size_bytes || 0) + (bestM4a.size_bytes || 0);
      if (totalBytes > MAX_BLOB_BYTES) continue;
      const langSuffix = bestM4a.langName ? ` · ${bestM4a.langName}` : " · Video + Audio";
      combinedByHeight.set(h, {
        id: `mux_${h}_${v.itag}`,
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
        source: "mux",
      });
    }
  }

  // Only keep native progressive stream if it is original audio (never override original mux with an auto-dub)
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
        uploader: vd.author || "YouTube",
        duration: Number(vd.lengthSeconds || 0),
        thumbnail: bestThumb,
      },
    };
  } catch (_) {
    return { ok: false };
  }
}

async function inspectDirectlyZeroServer(rawUrl, tabId) {
  let videoId = extractVideoIdFromInput(rawUrl);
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
      error: "Masukkan tautan YouTube yang valid atau buka halaman video YouTube.",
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

async function downloadStreamChunked({ jobId, url, filename, ext, sizeBytes, audioUrl, audioSizeBytes }) {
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
      })
    : await chrome.runtime.sendMessage({
        target: "offscreen",
        type: "OFFSCREEN_DOWNLOAD",
        jobId,
        url,
        ext,
        sizeBytes: knownBytes || null,
      });

  if (!offRes || !offRes.ok || !offRes.blobUrl) {
    const errMsg = (offRes && offRes.error) || "Gagal download potongan media dari YouTube.";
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
        const jobId = msg.jobId || `dl_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
        const res = await downloadStreamChunked({
          jobId,
          url,
          filename: msg.filename || "video",
          ext: msg.ext || "mp4",
          sizeBytes: msg.sizeBytes || null,
          audioUrl: msg.audioUrl || null,
          audioSizeBytes: msg.audioSizeBytes || null,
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
