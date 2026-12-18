(() => {
  "use strict";

  const state = {
    mode: "browser", // default zero-server mode: "browser" | "server"
    browserTab: "progressive", // "progressive" | "audio" | "videoOnly"
    serverTab: "video", // "video" | "audio"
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
    serverCard: document.getElementById("serverCard"),
    serverStateBadge: document.getElementById("serverStateBadge"),
    serverForm: document.getElementById("serverForm"),
    serverInput: document.getElementById("serverInput"),
    serverSaveBtn: document.getElementById("serverSaveBtn"),
    inspectForm: document.getElementById("inspectForm"),
    urlInput: document.getElementById("urlInput"),
    inspectBtn: document.getElementById("inspectBtn"),
    modeBrowserBtn: document.getElementById("modeBrowserBtn"),
    modeServerBtn: document.getElementById("modeServerBtn"),
    errorBox: document.getElementById("errorBox"),
    statusBox: document.getElementById("statusBox"),
    videoCard: document.getElementById("videoCard"),
    videoThumb: document.getElementById("videoThumb"),
    videoTitle: document.getElementById("videoTitle"),
    videoSub: document.getElementById("videoSub"),
    browserKindTabs: document.getElementById("browserKindTabs"),
    bTabProgBtn: document.getElementById("bTabProgBtn"),
    bTabAudioBtn: document.getElementById("bTabAudioBtn"),
    bTabVideoBtn: document.getElementById("bTabVideoBtn"),
    serverKindTabs: document.getElementById("serverKindTabs"),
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
      if (host === "127.0.0.1" || host === "localhost" || host === "::1" || host === "[::1]") return "loopback";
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
    } catch (_) {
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
    if (res.ok || (res.status && res.status !== 0)) return res;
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
    if (msg) el.statusBox.hidden = true;
  }

  function showStatus(msg) {
    el.statusBox.textContent = msg;
    el.statusBox.hidden = !msg;
    if (msg) el.errorBox.hidden = true;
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
      : "Opsional";
    el.serverInput.value = state.apiBase;
    el.openFolderBtn.hidden = !state.canOpenFolder;
  }

  function updateModeTabs() {
    const isBrowser = state.mode === "browser";
    el.modeBrowserBtn.classList.toggle("is-active", isBrowser);
    el.modeBrowserBtn.setAttribute("aria-selected", String(isBrowser));
    el.modeServerBtn.classList.toggle("is-active", !isBrowser);
    el.modeServerBtn.setAttribute("aria-selected", String(!isBrowser));
    el.queueSection.hidden = isBrowser || state.jobs.size === 0;
  }

  function updateSubtabs() {
    el.bTabProgBtn.classList.toggle("is-active", state.browserTab === "progressive");
    el.bTabAudioBtn.classList.toggle("is-active", state.browserTab === "audio");
    el.bTabVideoBtn.classList.toggle("is-active", state.browserTab === "videoOnly");

    el.tabVideoBtn.classList.toggle("is-active", state.serverTab === "video");
    el.tabAudioBtn.classList.toggle("is-active", state.serverTab === "audio");
  }

  function renderFormats() {
    el.formatList.innerHTML = "";

    if (state.mode === "browser") {
      const data = state.browserData;
      if (!data || !data.video) {
        el.videoCard.hidden = true;
        return;
      }

      el.videoCard.hidden = false;
      el.browserKindTabs.hidden = false;
      el.serverKindTabs.hidden = true;
      el.videoThumb.src = data.video.thumbnail || "";
      el.videoTitle.textContent = data.video.title || "Video YouTube";
      el.videoSub.textContent = [data.video.uploader, formatDuration(data.video.duration)].filter(Boolean).join(" · ");

      const grouped = data.grouped || { progressive: [], audio: [], videoOnly: [] };
      const list = grouped[state.browserTab] || [];

      el.bTabProgBtn.textContent = `Video + Audio (${grouped.progressive.length})`;
      el.bTabAudioBtn.textContent = `Audio (${grouped.audio.length})`;
      el.bTabVideoBtn.textContent = `Video saja (${grouped.videoOnly.length})`;

      if (!list.length) {
        const empty = document.createElement("p");
        empty.className = "hint-text";
        empty.style.padding = "10px 0";
        if (state.browserTab === "progressive") {
          empty.textContent =
            "YouTube tidak menyediakan MP4 gabungan pada video ini. Pilih tab Audio atau Video saja, atau pakai tab Server 4K & MP3.";
        } else {
          empty.textContent = "Tidak ada stream langsung pada kategori ini.";
        }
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
      return;
    }

    // Optional server mode (4K merge & MP3 320 kbps)
    const video = state.serverVideo;
    if (!video) {
      el.videoCard.hidden = true;
      return;
    }
    el.videoCard.hidden = false;
    el.browserKindTabs.hidden = true;
    el.serverKindTabs.hidden = false;
    el.videoThumb.src = video.thumbnail || "";
    el.videoTitle.textContent = video.title || "Video YouTube";
    el.videoSub.textContent = [video.uploader, video.duration_text].filter(Boolean).join(" · ");

    const list = state.serverTab === "video" ? video.video_formats || [] : video.audio_formats || [];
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
  }

  function renderQueue() {
    const items = Array.from(state.jobs.values())
      .sort((a, b) => (b.created_at || 0) - (a.created_at || 0))
      .slice(0, 6);

    el.queueSection.hidden = state.mode !== "server" || items.length === 0;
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

  async function inspectInBrowserMode(rawUrl) {
    const url = (rawUrl || el.urlInput.value || state.activeTabUrl || "").trim();
    showError("");
    if (!url) {
      state.browserData = null;
      renderFormats();
      showStatus("Buka video YouTube atau tempel tautan YouTube di atas lalu klik Periksa.");
      return;
    }

    showStatus("Memeriksa stream video langsung di browser...");
    el.inspectBtn.disabled = true;

    const useTabId = url === state.activeTabUrl ? state.activeTabId : undefined;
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
      showError(res.error || "Gagal membaca video YouTube.");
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

  async function inspectViaServer(rawUrl) {
    const clean = (rawUrl || el.urlInput.value || "").trim();
    if (!clean) {
      showError("Masukkan tautan video YouTube terlebih dahulu.");
      return;
    }
    if (!state.serverOnline) {
      const ok = await checkBackendHealth();
      if (!ok) {
        el.videoCard.hidden = true;
        showError("Server Marco Tube belum tersambung. Klik tombol Server di kanan atas, atau pakai tab Browser langsung.");
        return;
      }
    }

    showError("");
    showStatus("Memeriksa format video lewat server Marco Tube...");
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
    state.serverTab = "video";
    updateSubtabs();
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
      timeoutMs: 3500,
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

    // Default directly to zero-server Browser langsung mode (no Offline warnings!)
    state.mode = "browser";
    updateServerHeader();
    updateModeTabs();
    updateSubtabs();

    if (isYouTubeVideoUrl(state.activeTabUrl)) {
      inspectInBrowserMode(state.activeTabUrl);
    } else {
      showStatus("Buka video YouTube atau tempel tautan YouTube di atas lalu klik Periksa.");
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
      state.mode = "server";
      updateModeTabs();
      refreshQueue();
      if (el.urlInput.value.trim()) {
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
    if (state.mode === "browser") {
      inspectInBrowserMode(el.urlInput.value);
    } else {
      inspectViaServer(el.urlInput.value);
    }
  });

  el.modeBrowserBtn.addEventListener("click", () => {
    state.mode = "browser";
    updateModeTabs();
    showError("");
    showStatus("");
    if (state.browserData) {
      renderFormats();
    } else {
      inspectInBrowserMode(el.urlInput.value || state.activeTabUrl);
    }
  });

  el.modeServerBtn.addEventListener("click", async () => {
    state.mode = "server";
    updateModeTabs();
    showError("");
    showStatus("");
    const online = await checkBackendHealth();
    if (online) {
      refreshQueue();
      if (state.serverVideo) {
        renderFormats();
      } else if (el.urlInput.value.trim()) {
        inspectViaServer(el.urlInput.value.trim());
      }
    } else {
      el.videoCard.hidden = true;
      showStatus("Mode ini opsional untuk merge 4K & MP3 320 kbps. Klik tombol Server di kanan atas untuk memasukkan URL server Marco Tube.");
    }
  });

  for (const btn of [el.bTabProgBtn, el.bTabAudioBtn, el.bTabVideoBtn]) {
    btn.addEventListener("click", () => {
      state.browserTab = btn.dataset.bkind;
      updateSubtabs();
      renderFormats();
    });
  }

  for (const btn of [el.tabVideoBtn, el.tabAudioBtn]) {
    btn.addEventListener("click", () => {
      state.serverTab = btn.dataset.kind;
      updateSubtabs();
      renderFormats();
    });
  }

  el.openFolderBtn.addEventListener("click", async () => {
    const res = await apiRequest("/api/open-folder", { method: "POST", body: {} });
    if (res.ok) showToast("Membuka folder download.");
  });

  init();
})();
