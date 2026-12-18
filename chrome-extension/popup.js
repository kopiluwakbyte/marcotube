(() => {
  "use strict";

  const state = {
    mode: "server", // "server" | "browser"
    kindTab: "video", // "video" | "audio"
    apiBase: "http://127.0.0.1:8765",
    clientId: "",
    serverOnline: false,
    canOpenFolder: false,
    activeTabId: null,
    activeTabUrl: "",
    serverVideo: null,
    browserData: null,
    jobs: new Map(),
    pollTimer: null,
  };

  const el = {
    serverToggleBtn: document.getElementById("serverToggleBtn"),
    serverDot: document.getElementById("serverDot"),
    serverBtnText: document.getElementById("serverBtnText"),
    serverCard: document.getElementById("serverCard"),
    serverStateBadge: document.getElementById("serverStateBadge"),
    serverForm: document.getElementById("serverForm"),
    serverInput: document.getElementById("serverInput"),
    serverSaveBtn: document.getElementById("serverSaveBtn"),
    inspectForm: document.getElementById("inspectForm"),
    urlInput: document.getElementById("urlInput"),
    inspectBtn: document.getElementById("inspectBtn"),
    modeServerBtn: document.getElementById("modeServerBtn"),
    modeBrowserBtn: document.getElementById("modeBrowserBtn"),
    errorBox: document.getElementById("errorBox"),
    statusBox: document.getElementById("statusBox"),
    videoCard: document.getElementById("videoCard"),
    videoThumb: document.getElementById("videoThumb"),
    videoTitle: document.getElementById("videoTitle"),
    videoSub: document.getElementById("videoSub"),
    kindTabs: document.getElementById("kindTabs"),
    tabVideoBtn: document.getElementById("tabVideoBtn"),
    tabAudioBtn: document.getElementById("tabAudioBtn"),
    formatList: document.getElementById("formatList"),
    queueSection: document.getElementById("queueSection"),
    queueList: document.getElementById("queueList"),
    openFolderBtn: document.getElementById("openFolderBtn"),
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

  function normalizeApiBase(raw) {
    const val = String(raw || "").trim().replace(/\/+$/, "");
    if (!val) return "http://127.0.0.1:8765";
    if (/^https?:\/\//i.test(val)) return val;
    if (/^(localhost|127\.0\.0\.1)(:\d+)?$/i.test(val)) return `http://${val}`;
    return `https://${val}`;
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

  async function directPopupApiRequest(path, options = {}) {
    const base = normalizeApiBase(options.apiBase || state.apiBase);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), options.timeoutMs || 25000);
    try {
      const headers = {
        ...(state.clientId ? { "X-Marco-Client": state.clientId } : {}),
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
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        return { ok: false, status: res.status, error: (data && data.detail) || `HTTP ${res.status}`, apiBase: base };
      }
      return { ok: true, status: res.status, data, apiBase: base };
    } catch (err) {
      return {
        ok: false,
        status: 0,
        error: "Server Marco Tube tidak aktif atau tidak dapat dijangkau.",
        apiBase: base,
      };
    } finally {
      clearTimeout(timer);
    }
  }

  async function apiRequest(path, options = {}) {
    const res = await sendMsg({
      type: "API_REQUEST",
      path,
      method: options.method || "GET",
      body: options.body,
      apiBase: options.apiBase,
      timeoutMs: options.timeoutMs,
    });
    if (res.ok || (res.status && res.status !== 0)) {
      return res;
    }
    // Fallback to direct popup fetch (triggers Chrome Local Network Access permission if needed)
    return directPopupApiRequest(path, options);
  }

  function showToast(msg) {
    el.toast.textContent = msg;
    el.toast.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      el.toast.hidden = true;
    }, 2600);
  }

  function showError(msg) {
    el.errorBox.textContent = msg;
    el.errorBox.hidden = !msg;
    if (msg) {
      el.statusBox.hidden = true;
    }
  }

  function showStatus(msg) {
    el.statusBox.textContent = msg;
    el.statusBox.hidden = !msg;
    if (msg) {
      el.errorBox.hidden = true;
    }
  }

  function isYouTubeVideoUrl(url) {
    return /^https?:\/\/((www|m|music)\.)?(youtube\.com\/(watch|shorts|live)|youtu\.be\/)/i.test(url || "");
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

  function updateServerHeader() {
    el.serverDot.classList.toggle("is-online", state.serverOnline);
    el.serverStateBadge.classList.toggle("is-online", state.serverOnline);
    el.serverStateBadge.textContent = state.serverOnline
      ? `Aktif · ${state.apiBase.replace(/^https?:\/\//i, "")}`
      : "Offline";
    el.serverInput.value = state.apiBase;
    el.openFolderBtn.hidden = !state.canOpenFolder;
  }

  function updateModeTabs() {
    const isServer = state.mode === "server";
    el.modeServerBtn.classList.toggle("is-active", isServer);
    el.modeServerBtn.setAttribute("aria-selected", String(isServer));
    el.modeBrowserBtn.classList.toggle("is-active", !isServer);
    el.modeBrowserBtn.setAttribute("aria-selected", String(!isServer));
    el.inspectForm.hidden = !isServer;
  }

  function updateKindTabs() {
    const isVideo = state.kindTab === "video";
    el.tabVideoBtn.classList.toggle("is-active", isVideo);
    el.tabAudioBtn.classList.toggle("is-active", !isVideo);
  }

  function renderFormats() {
    el.formatList.innerHTML = "";

    if (state.mode === "server") {
      const video = state.serverVideo;
      if (!video) {
        el.videoCard.hidden = true;
        return;
      }
      el.videoCard.hidden = false;
      el.kindTabs.hidden = false;
      el.videoThumb.src = video.thumbnail || "";
      el.videoTitle.textContent = video.title || "Video YouTube";
      el.videoSub.textContent = [video.uploader, video.duration_text].filter(Boolean).join(" · ");

      const list = state.kindTab === "video" ? video.video_formats || [] : video.audio_formats || [];
      if (!list.length) {
        const empty = document.createElement("p");
        empty.className = "hint-text";
        empty.style.padding = "10px 0";
        empty.textContent = "Tidak ada format pada kategori ini.";
        el.formatList.appendChild(empty);
        return;
      }

      for (const fmt of list) {
        const row = document.createElement("div");
        row.className = "fmt-row";

        const info = document.createElement("div");
        info.className = "fmt-info";
        const label = document.createElement("span");
        label.className = "fmt-label";
        label.textContent = fmt.label;
        const meta = document.createElement("span");
        meta.className = "fmt-meta";
        const parts = [(fmt.ext || "mp4").toUpperCase()];
        if (fmt.fps >= 50) parts.push(`${fmt.fps} fps`);
        if (fmt.size_text) parts.push(fmt.size_text);
        meta.textContent = parts.join(" · ");
        info.append(label, meta);

        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "pill-btn pill-btn--primary pill-btn--sm";
        btn.textContent = "Download";
        btn.addEventListener("click", () => startServerDownload(fmt));

        row.append(info, btn);
        el.formatList.appendChild(row);
      }
      return;
    }

    // Browser direct mode (no server)
    const data = state.browserData;
    if (!data || !data.video) {
      el.videoCard.hidden = true;
      return;
    }
    el.videoCard.hidden = false;
    el.kindTabs.hidden = true;
    el.videoThumb.src = data.video.thumbnail || "";
    el.videoTitle.textContent = data.video.title || "Video YouTube";
    el.videoSub.textContent = [data.video.uploader, formatDuration(data.video.duration)].filter(Boolean).join(" · ");

    const streams = data.streams || [];
    if (!streams.length) {
      const empty = document.createElement("p");
      empty.className = "hint-text";
      empty.style.padding = "10px 0";
      empty.textContent =
        "YouTube mengenkripsi aliran langsung pada video ini. Putar video 2–3 detik lalu klik tab Browser langsung lagi, atau aktifkan Server Marco Tube untuk 4K & MP3.";
      el.formatList.appendChild(empty);
      return;
    }

    for (const s of streams) {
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
      btn.addEventListener("click", async () => {
        const res = await sendMsg({
          type: "DOWNLOAD_URL",
          url: s.url,
          filename: `${data.video.title} [${s.label}]`,
          ext: s.ext,
        });
        if (res.ok) {
          showToast(`Download dimulai: ${s.label}`);
        } else {
          showError(res.error || "Gagal memulai download browser.");
        }
      });

      row.append(info, btn);
      el.formatList.appendChild(row);
    }
  }

  function renderQueue() {
    const items = Array.from(state.jobs.values())
      .sort((a, b) => (b.created_at || 0) - (a.created_at || 0))
      .slice(0, 6);

    el.queueSection.hidden = items.length === 0;
    el.queueList.innerHTML = "";

    for (const job of items) {
      const row = document.createElement("div");
      row.className = "q-row";

      const info = document.createElement("div");
      info.className = "q-info";
      const title = document.createElement("p");
      title.className = "q-title";
      title.textContent = job.title || "Video YouTube";

      const meta = document.createElement("div");
      meta.className = "q-meta";
      const isActive = job.status === "queued" || job.status === "downloading" || job.status === "processing";
      if (job.status === "completed") {
        meta.classList.add("is-done");
        meta.textContent = [job.quality_label, "Selesai", job.file_size_text].filter(Boolean).join(" · ");
      } else if (job.status === "failed") {
        meta.classList.add("is-err");
        meta.textContent = job.error || "Gagal download";
      } else if (job.status === "cancelled") {
        meta.textContent = "Dibatalkan";
      } else {
        const parts = [job.quality_label, job.phase || "Download..."];
        if (job.progress > 0) parts.push(`${Math.round(job.progress)}%`);
        meta.textContent = parts.filter(Boolean).join(" · ");
      }
      info.append(title, meta);

      if (isActive) {
        const bar = document.createElement("div");
        bar.className = "q-bar";
        const fill = document.createElement("i");
        fill.style.width = `${Math.max(6, Math.min(100, Number(job.progress) || 0))}%`;
        bar.appendChild(fill);
        info.appendChild(bar);
      }

      row.appendChild(info);

      if (job.status === "completed" && job.file_exists) {
        const saveBtn = document.createElement("button");
        saveBtn.type = "button";
        saveBtn.className = "pill-btn pill-btn--ghost pill-btn--sm";
        saveBtn.textContent = "Simpan";
        saveBtn.addEventListener("click", async () => {
          const res = await sendMsg({
            type: "DOWNLOAD_BACKEND_FILE",
            jobId: job.job_id,
            filename: job.filename,
          });
          if (res.ok) showToast("Menyimpan ke folder Downloads Chrome.");
          else showError(res.error || "Gagal menyimpan file.");
        });
        row.appendChild(saveBtn);
      }

      el.queueList.appendChild(row);
    }
  }

  async function refreshQueue() {
    if (!state.serverOnline) return;
    const res = await apiRequest("/api/downloads");
    if (!res.ok || !res.data) return;

    let hasActive = false;
    state.jobs.clear();
    for (const item of res.data.items || []) {
      state.jobs.set(item.job_id, item);
      if (item.status === "queued" || item.status === "downloading" || item.status === "processing") {
        hasActive = true;
      }
    }
    renderQueue();

    clearTimeout(state.pollTimer);
    if (hasActive) {
      state.pollTimer = setTimeout(refreshQueue, 1200);
    }
  }

  async function inspectViaServer(url) {
    const clean = (url || "").trim();
    if (!clean) {
      showError("Masukkan tautan video YouTube terlebih dahulu.");
      return;
    }
    if (!state.serverOnline) {
      showError("Server Marco Tube belum aktif. Buka tombol Server atau pindah ke tab Browser langsung.");
      return;
    }

    showError("");
    showStatus("Memeriksa format video lewat Marco Tube...");
    el.inspectBtn.disabled = true;

    const res = await apiRequest("/api/inspect", {
      method: "POST",
      body: { url: clean },
    });

    el.inspectBtn.disabled = false;
    showStatus("");

    if (!res.ok) {
      showError(res.error || "Gagal membaca video dari server.");
      return;
    }

    state.serverVideo = res.data;
    state.kindTab = "video";
    updateKindTabs();
    renderFormats();
  }

  async function inspectViaBrowserTab() {
    showError("");
    if (typeof state.activeTabId !== "number" || !isYouTubeVideoUrl(state.activeTabUrl)) {
      state.browserData = null;
      renderFormats();
      showStatus("Buka halaman video YouTube di tab aktif untuk memakai mode Browser langsung.");
      return;
    }

    showStatus("Membaca aliran video langsung dari tab YouTube...");
    const res = await sendMsg({ type: "INSPECT_TAB_DIRECT", tabId: state.activeTabId });
    showStatus("");

    if (!res.ok) {
      state.browserData = null;
      renderFormats();
      showError(res.error || "Gagal membaca tab YouTube.");
      return;
    }

    state.browserData = res;
    renderFormats();
  }

  async function startServerDownload(fmt) {
    const video = state.serverVideo;
    if (!video || !fmt) return;
    showError("");

    const res = await apiRequest("/api/downloads", {
      method: "POST",
      body: {
        url: video.url,
        title: video.title,
        thumbnail: video.thumbnail,
        kind: fmt.kind,
        quality_label: fmt.short_label || fmt.label,
        ext: fmt.ext,
        yt_format: fmt.yt_format,
        bitrate: fmt.bitrate || null,
      },
    });

    if (!res.ok) {
      showError(res.error || "Gagal memulai download.");
      return;
    }

    state.jobs.set(res.data.job_id, res.data);
    renderQueue();
    showToast(`Memulai download ${fmt.short_label || fmt.label}`);
    clearTimeout(state.pollTimer);
    state.pollTimer = setTimeout(refreshQueue, 1000);
  }

  async function checkBackendHealth(customBase) {
    const res = await apiRequest("/api/health", {
      apiBase: customBase,
      timeoutMs: 4000,
    });
    if (res.ok && res.data && res.data.status === "ok") {
      state.serverOnline = true;
      state.canOpenFolder = Boolean(res.data.can_open_folder);
      state.apiBase = res.apiBase || state.apiBase;
      updateServerHeader();
      return true;
    }
    state.serverOnline = false;
    state.canOpenFolder = false;
    updateServerHeader();
    return false;
  }

  async function init() {
    const cfg = await sendMsg({ type: "GET_CONFIG" });
    if (cfg.ok) {
      if (cfg.apiBase) state.apiBase = cfg.apiBase;
      if (cfg.clientId) state.clientId = cfg.clientId;
    }

    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    const tab = tabs && tabs[0];
    if (tab) {
      state.activeTabId = tab.id;
      state.activeTabUrl = tab.url || "";
      if (isYouTubeVideoUrl(state.activeTabUrl)) {
        el.urlInput.value = state.activeTabUrl;
      }
    }

    const online = await checkBackendHealth();
    if (online) {
      state.mode = "server";
      updateModeTabs();
      refreshQueue();
      if (isYouTubeVideoUrl(state.activeTabUrl)) {
        inspectViaServer(state.activeTabUrl);
      }
    } else if (isYouTubeVideoUrl(state.activeTabUrl)) {
      state.mode = "browser";
      updateModeTabs();
      inspectViaBrowserTab();
    } else {
      state.mode = "server";
      updateModeTabs();
      showStatus("Server lokal belum aktif. Jalankan Marco Tube atau buka video YouTube lalu pilih tab Browser langsung.");
    }
  }

  // Event listeners
  el.serverToggleBtn.addEventListener("click", () => {
    const open = el.serverCard.hidden;
    el.serverCard.hidden = !open;
    el.serverToggleBtn.setAttribute("aria-expanded", String(open));
    if (open) el.serverInput.focus();
  });

  el.serverForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    const raw = el.serverInput.value.trim();
    if (!raw) return;
    el.serverSaveBtn.disabled = true;
    el.serverSaveBtn.textContent = "Mengecek...";
    let res = await sendMsg({ type: "SET_API_BASE", apiBase: raw });
    if (!res.ok && (!res.status || res.status === 0)) {
      res = await directPopupApiRequest("/api/health", { apiBase: raw, timeoutMs: 6000 });
    }
    el.serverSaveBtn.disabled = false;
    el.serverSaveBtn.textContent = "Sambungkan";

    if (res.ok) {
      state.apiBase = res.apiBase;
      state.serverOnline = true;
      state.canOpenFolder = Boolean(res.data && res.data.can_open_folder);
      updateServerHeader();
      el.serverCard.hidden = true;
      showError("");
      showToast("Terhubung ke server Marco Tube.");
      refreshQueue();
      if (state.mode === "server" && el.urlInput.value.trim()) {
        inspectViaServer(el.urlInput.value.trim());
      }
    } else {
      state.serverOnline = false;
      updateServerHeader();
      showError(res.error || "Gagal terhubung ke server.");
    }
  });

  el.inspectForm.addEventListener("submit", (e) => {
    e.preventDefault();
    inspectViaServer(el.urlInput.value);
  });

  el.modeServerBtn.addEventListener("click", () => {
    state.mode = "server";
    updateModeTabs();
    showError("");
    showStatus("");
    if (state.serverVideo) {
      renderFormats();
    } else if (el.urlInput.value.trim() && state.serverOnline) {
      inspectViaServer(el.urlInput.value.trim());
    } else if (!state.serverOnline) {
      el.videoCard.hidden = true;
      showStatus("Server Marco Tube sedang offline. Klik tombol Server untuk menyambungkan.");
    }
  });

  el.modeBrowserBtn.addEventListener("click", () => {
    state.mode = "browser";
    updateModeTabs();
    inspectViaBrowserTab();
  });

  for (const btn of [el.tabVideoBtn, el.tabAudioBtn]) {
    btn.addEventListener("click", () => {
      state.kindTab = btn.dataset.kind;
      updateKindTabs();
      renderFormats();
    });
  }

  el.openFolderBtn.addEventListener("click", async () => {
    const res = await apiRequest("/api/open-folder", { method: "POST", body: {} });
    if (res.ok) showToast("Membuka folder download.");
  });

  init();
})();
