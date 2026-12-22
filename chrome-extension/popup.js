(() => {
  "use strict";

  const PLATFORM_LABELS = {
    youtube: "YouTube",
    tiktok: "TikTok",
    instagram: "Instagram",
  };

  const state = {
    browserTab: "progressive", // "progressive" | "audio" | "videoOnly"
    activeTabId: null,
    activeTabUrl: "",
    activeTabPlatform: "unknown",
    browserData: null,
  };

  const el = {
    platformBadge: document.getElementById("platformBadge"),
    inspectForm: document.getElementById("inspectForm"),
    urlInput: document.getElementById("urlInput"),
    inspectBtn: document.getElementById("inspectBtn"),
    errorBox: document.getElementById("errorBox"),
    statusBox: document.getElementById("statusBox"),
    videoCard: document.getElementById("videoCard"),
    videoRow: document.querySelector(".video-row"),
    videoThumb: document.getElementById("videoThumb"),
    videoTitle: document.getElementById("videoTitle"),
    videoSub: document.getElementById("videoSub"),
    browserKindTabs: document.getElementById("browserKindTabs"),
    bTabProgBtn: document.getElementById("bTabProgBtn"),
    bTabAudioBtn: document.getElementById("bTabAudioBtn"),
    bTabVideoBtn: document.getElementById("bTabVideoBtn"),
    formatList: document.getElementById("formatList"),
    toast: document.getElementById("toast"),
  };

  let toastTimer = null;

  function sendMsg(payload) {
    return new Promise((resolve) => {
      chrome.runtime.sendMessage(payload, (resp) => {
        if (chrome.runtime.lastError) {
          resolve({ ok: false, error: chrome.runtime.lastError.message });
          return;
        }
        resolve(resp || { ok: false, error: "Tidak ada respons dari ekstensi." });
      });
    });
  }

  function showToast(msg) {
    el.toast.textContent = msg;
    el.toast.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      el.toast.hidden = true;
    }, 2800);
  }

  function showError(msg) {
    el.errorBox.textContent = msg;
    el.errorBox.hidden = !msg;
    if (msg) el.statusBox.hidden = true;
  }

  function showStatus(msg) {
    el.statusBox.textContent = msg;
    el.statusBox.hidden = !msg;
    if (msg) el.errorBox.hidden = true;
  }

  function detectPlatform(url) {
    const raw = String(url || "").trim();
    if (!raw) return "unknown";
    if (/^[A-Za-z0-9_-]{11}$/.test(raw)) return "youtube";
    try {
      const u = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
      const h = u.hostname.toLowerCase();
      if (/(^|\.)(youtube\.com|youtu\.be|youtube-nocookie\.com)$/.test(h)) return "youtube";
      if (/(^|\.)tiktok\.com$/.test(h)) return "tiktok";
      if (/(^|\.)instagram\.com$/.test(h)) return "instagram";
    } catch (_) {
      // ignore
    }
    return "unknown";
  }

  function isAutoInspectableTab(url) {
    const p = detectPlatform(url);
    if (p === "youtube") {
      return /^https?:\/\/((www|m|music)\.)?(youtube\.com\/(watch|shorts|live)|youtu\.be\/)/i.test(url || "");
    }
    return p === "tiktok" || p === "instagram";
  }

  function formatDuration(sec) {
    const total = Number(sec || 0);
    if (!total) return "";
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = Math.floor(total % 60);
    const pad = (n) => String(n).padStart(2, "0");
    return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
  }

  function setPlatformBadge(platform) {
    const label = PLATFORM_LABELS[platform] || "";
    el.platformBadge.textContent = label;
    el.platformBadge.hidden = !label;
  }

  function updateSubtabs() {
    el.bTabProgBtn.classList.toggle("is-active", state.browserTab === "progressive");
    el.bTabAudioBtn.classList.toggle("is-active", state.browserTab === "audio");
    el.bTabVideoBtn.classList.toggle("is-active", state.browserTab === "videoOnly");
  }

  async function startDownload(btn, video, s) {
    const jobId = `pop_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    btn.disabled = true;
    btn.textContent = "0%";
    showError("");

    let polling = true;
    const poll = async () => {
      if (!polling) return;
      const st = await sendMsg({ type: "GET_JOB_STATUS", jobId });
      if (!polling) return;
      if (st.ok && st.state) {
        if (st.state.status === "downloading") {
          btn.textContent = `${st.state.pct || 0}%`;
        } else if (st.state.status === "muxing") {
          btn.textContent = "Gabung...";
        } else if (st.state.status === "saving") {
          btn.textContent = "Simpan...";
        }
      }
      if (polling) setTimeout(poll, 280);
    };
    setTimeout(poll, 280);

    const stem = video.filenameStem || video.title || "video";
    const res = await sendMsg({
      type: "DOWNLOAD_URL",
      jobId,
      url: s.url,
      fallbackUrls: s.fallbackUrls || [],
      filename: `${stem} [${s.label}]`,
      ext: s.ext,
      sizeBytes: s.needsMux ? s.video_size_bytes || null : s.size_bytes || null,
      audioUrl: s.needsMux ? s.audio_url : null,
      audioSizeBytes: s.needsMux ? s.audio_size_bytes || null : null,
      useRange: s.useRange,
      credentialsMode: s.credentialsMode,
    });

    polling = false;
    btn.disabled = false;

    if (res.ok) {
      btn.textContent = "Selesai";
      showToast(`Tersimpan ke Downloads: ${s.label}`);
      setTimeout(() => {
        if (btn.isConnected && !btn.disabled) btn.textContent = "Download";
      }, 2500);
    } else {
      btn.textContent = "Download";
      showError(res.error || "Gagal memulai download.");
    }
  }

  function renderFormats() {
    el.formatList.innerHTML = "";
    const data = state.browserData;
    if (!data || !data.video) {
      el.videoCard.hidden = true;
      return;
    }

    setPlatformBadge(data.platform || detectPlatform(data.video.url));
    el.videoCard.hidden = false;
    const hasThumb = Boolean(data.video.thumbnail);
    el.videoThumb.hidden = !hasThumb;
    el.videoRow.classList.toggle("is-no-thumb", !hasThumb);
    el.videoThumb.src = hasThumb ? data.video.thumbnail : "";
    el.videoThumb.onerror = () => {
      el.videoThumb.hidden = true;
      el.videoRow.classList.add("is-no-thumb");
    };
    el.videoTitle.textContent = data.video.title || "Video";
    el.videoSub.textContent = [data.video.uploader, formatDuration(data.video.duration)].filter(Boolean).join(" · ");

    const grouped = data.grouped || { progressive: [], audio: [], videoOnly: [] };
    const showVideoOnlyTab = grouped.videoOnly.length > 0;
    el.bTabVideoBtn.hidden = !showVideoOnlyTab;
    el.browserKindTabs.className = showVideoOnlyTab ? "subtabs subtabs--3" : "subtabs subtabs--2";

    if (!showVideoOnlyTab && state.browserTab === "videoOnly") {
      state.browserTab = grouped.progressive.length ? "progressive" : "audio";
      updateSubtabs();
    }

    el.bTabProgBtn.textContent = `Video + Audio (${grouped.progressive.length})`;
    el.bTabAudioBtn.textContent = `Audio (${grouped.audio.length})`;
    el.bTabVideoBtn.textContent = `Video saja (${grouped.videoOnly.length})`;

    const list = grouped[state.browserTab] || [];

    if (!list.length) {
      const empty = document.createElement("p");
      empty.className = "hint-text";
      empty.style.padding = "10px 0";
      empty.textContent =
        state.browserTab === "audio"
          ? "Tidak ada trek audio terpisah pada video ini."
          : "Tidak ada stream tersedia pada kategori ini.";
      el.formatList.appendChild(empty);
      return;
    }

    for (const s of list) {
      const row = document.createElement("div");
      row.className = "fmt-row";

      const info = document.createElement("div");
      info.className = "fmt-info";
      const label = document.createElement("span");
      label.className = "fmt-label";
      label.textContent = `${s.ext.toUpperCase()} ${s.label}`;
      const meta = document.createElement("span");
      meta.className = "fmt-meta";
      meta.textContent = [s.note, s.size_text].filter(Boolean).join(" · ");
      info.append(label, meta);

      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "pill-btn pill-btn--primary pill-btn--sm";
      btn.textContent = "Download";
      btn.addEventListener("click", () => startDownload(btn, data.video, s));

      row.append(info, btn);
      el.formatList.appendChild(row);
    }
  }

  async function inspectUrl(rawUrl) {
    const url = (rawUrl || el.urlInput.value || state.activeTabUrl || "").trim();
    showError("");
    if (!url) {
      state.browserData = null;
      renderFormats();
      showStatus("Buka video YouTube, TikTok, atau Instagram Reels di Chrome, atau tempel tautan YouTube di atas.");
      return;
    }

    const platform = detectPlatform(url);
    if ((platform === "tiktok" || platform === "instagram") && state.activeTabPlatform !== platform) {
      state.browserData = null;
      renderFormats();
      showError(
        `Buka video ${PLATFORM_LABELS[platform]} tersebut langsung di tab Chrome terlebih dahulu, lalu klik ikon Marco Tube.`
      );
      return;
    }

    setPlatformBadge(platform);
    showStatus(`Memeriksa video ${PLATFORM_LABELS[platform] || ""}...`.trim());
    el.inspectBtn.disabled = true;

    const useTabId = platform === state.activeTabPlatform ? state.activeTabId : undefined;
    const res = await sendMsg({
      type: "INSPECT_BROWSER_DIRECT",
      url,
      tabId: useTabId,
    });

    el.inspectBtn.disabled = false;
    showStatus("");

    if (!res.ok) {
      state.browserData = null;
      renderFormats();
      showError(res.error || "Gagal membaca video.");
      return;
    }

    state.browserData = res;
    const g = res.grouped || { progressive: [], audio: [], videoOnly: [] };
    if (g.progressive.length > 0) state.browserTab = "progressive";
    else if (g.audio.length > 0) state.browserTab = "audio";
    else state.browserTab = "videoOnly";

    updateSubtabs();
    renderFormats();
  }

  async function init() {
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    const tab = tabs && tabs[0];
    if (tab) {
      state.activeTabId = tab.id;
      state.activeTabUrl = tab.url || "";
      state.activeTabPlatform = detectPlatform(state.activeTabUrl);
      if (isAutoInspectableTab(state.activeTabUrl)) {
        el.urlInput.value = state.activeTabUrl;
        inspectUrl(state.activeTabUrl);
        return;
      }
    }
    showStatus("Buka video YouTube, TikTok, atau Instagram Reels di Chrome, atau tempel tautan YouTube di atas.");
  }

  el.inspectForm.addEventListener("submit", (e) => {
    e.preventDefault();
    inspectUrl(el.urlInput.value);
  });

  for (const btn of [el.bTabProgBtn, el.bTabAudioBtn, el.bTabVideoBtn]) {
    btn.addEventListener("click", () => {
      state.browserTab = btn.dataset.bkind;
      updateSubtabs();
      renderFormats();
    });
  }

  init();
})();
