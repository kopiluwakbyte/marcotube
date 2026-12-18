(() => {
  "use strict";

  const state = {
    currentVideo: null,
    activeTab: "video",
    jobs: new Map(),
    streams: new Map(),
    triggeredBrowserSave: new Set(),
    autoSaveBrowser: localStorage.getItem("mt_auto_save") === "1",
    downloadDir: "",
  };

  const el = {
    siteHeader: document.getElementById("siteHeader"),
    inspectForm: document.getElementById("inspectForm"),
    urlInput: document.getElementById("urlInput"),
    clearBtn: document.getElementById("clearBtn"),
    pasteBtn: document.getElementById("pasteBtn"),
    inspectBtn: document.getElementById("inspectBtn"),
    inspectSpinner: document.getElementById("inspectSpinner"),
    inspectBtnLabel: document.getElementById("inspectBtnLabel"),
    errorBox: document.getElementById("errorBox"),
    errorText: document.getElementById("errorText"),
    loadingPanel: document.getElementById("loadingPanel"),
    resultPanel: document.getElementById("resultPanel"),
    videoThumb: document.getElementById("videoThumb"),
    videoDuration: document.getElementById("videoDuration"),
    videoTitle: document.getElementById("videoTitle"),
    videoChannel: document.getElementById("videoChannel"),
    videoStats: document.getElementById("videoStats"),
    videoOriginalLink: document.getElementById("videoOriginalLink"),
    quickSelect: document.getElementById("quickSelect"),
    quickDownloadBtn: document.getElementById("quickDownloadBtn"),
    tabVideo: document.getElementById("tabVideo"),
    tabAudio: document.getElementById("tabAudio"),
    formatTableBody: document.getElementById("formatTableBody"),
    historyEmpty: document.getElementById("historyEmpty"),
    historyList: document.getElementById("historyList"),
    navHistoryCount: document.getElementById("navHistoryCount"),
    downloadDirCaption: document.getElementById("downloadDirCaption"),
    autoSaveToggle: document.getElementById("autoSaveToggle"),
    openFolderTopBtn: document.getElementById("openFolderTopBtn"),
    engineStatus: document.getElementById("engineStatus"),
    toast: document.getElementById("toast"),
  };

  let toastTimer = null;

  function showToast(message) {
    el.toast.textContent = message;
    el.toast.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      el.toast.hidden = true;
    }, 3200);
  }

  function showError(message) {
    el.errorText.textContent = message;
    el.errorBox.hidden = false;
  }

  function hideError() {
    el.errorBox.hidden = true;
    el.errorText.textContent = "";
  }

  function setInspecting(busy) {
    el.inspectBtn.disabled = busy;
    el.inspectSpinner.hidden = !busy;
    el.inspectBtnLabel.textContent = busy ? "Memeriksa..." : "Periksa tautan";
    el.loadingPanel.hidden = !busy;
    if (busy) {
      el.resultPanel.hidden = true;
    }
  }

  function formatNumberID(num) {
    if (typeof num !== "number" || !Number.isFinite(num)) return "";
    return new Intl.NumberFormat("id-ID").format(num);
  }

  function formatUploadDate(raw) {
    if (!raw || raw.length !== 8) return "";
    const y = Number(raw.slice(0, 4));
    const m = Number(raw.slice(4, 6)) - 1;
    const d = Number(raw.slice(6, 8));
    const date = new Date(y, m, d);
    if (Number.isNaN(date.getTime())) return "";
    return new Intl.DateTimeFormat("id-ID", {
      day: "numeric",
      month: "short",
      year: "numeric",
    }).format(date);
  }

  function looksLikeYouTubeUrl(value) {
    const v = (value || "").trim();
    return /^(https?:\/\/)?((www|m|music)\.)?(youtube\.com|youtu\.be|youtube-nocookie\.com)\//i.test(v);
  }

  function syncClearButton() {
    el.clearBtn.hidden = el.urlInput.value.trim().length === 0;
  }

  function getAllFormats(video) {
    return [...(video.video_formats || []), ...(video.audio_formats || [])];
  }

  function renderVideoResult(video) {
    state.currentVideo = video;
    state.activeTab = "video";

    el.videoThumb.src = video.thumbnail || "";
    el.videoThumb.alt = video.title || "Pratinjau video";
    el.videoDuration.textContent = video.duration_text || "0:00";
    el.videoTitle.textContent = video.title || "Video YouTube";
    el.videoChannel.textContent = video.uploader || "YouTube";

    const parts = [];
    if (video.view_count) {
      parts.push(`${formatNumberID(video.view_count)} tayangan`);
    }
    const uploaded = formatUploadDate(video.upload_date);
    if (uploaded) {
      parts.push(uploaded);
    }
    el.videoStats.textContent = parts.join(" · ");
    el.videoOriginalLink.href = video.url || "#";

    // Populate quick quality selector
    el.quickSelect.innerHTML = "";
    const allOptions = getAllFormats(video);
    for (const fmt of allOptions) {
      const opt = document.createElement("option");
      opt.value = fmt.id;
      const prefix = fmt.kind === "video" ? "MP4" : fmt.ext.toUpperCase();
      const fpsPart = fmt.kind === "video" && fmt.fps >= 50 ? ` ${fmt.fps}fps` : "";
      const sizePart = fmt.size_text && fmt.size_text !== "Ukuran estimasi" ? ` (${fmt.size_text})` : "";
      opt.textContent = `${prefix} ${fmt.label}${fpsPart}${sizePart}`;
      el.quickSelect.appendChild(opt);
    }
    if (video.recommended_id) {
      el.quickSelect.value = video.recommended_id;
    }

    updateTabsUI();
    renderFormatTable();
    el.resultPanel.hidden = false;
  }

  function updateTabsUI() {
    const isVideo = state.activeTab === "video";
    el.tabVideo.classList.toggle("is-active", isVideo);
    el.tabVideo.setAttribute("aria-selected", String(isVideo));
    el.tabAudio.classList.toggle("is-active", !isVideo);
    el.tabAudio.setAttribute("aria-selected", String(!isVideo));
  }

  function renderFormatTable() {
    const video = state.currentVideo;
    if (!video) return;

    const list = state.activeTab === "video" ? video.video_formats : video.audio_formats;
    el.formatTableBody.innerHTML = "";

    if (!list || list.length === 0) {
      const tr = document.createElement("tr");
      const td = document.createElement("td");
      td.colSpan = 4;
      td.className = "cell-muted";
      td.textContent = "Tidak ada format tersedia untuk kategori ini.";
      tr.appendChild(td);
      el.formatTableBody.appendChild(tr);
      return;
    }

    for (const fmt of list) {
      const tr = document.createElement("tr");

      // Kualitas
      const tdQuality = document.createElement("td");
      const mainText = document.createElement("span");
      mainText.className = "quality-main";
      mainText.textContent = fmt.label;
      tdQuality.appendChild(mainText);

      const subParts = [];
      if (fmt.kind === "video") {
        if (fmt.fps >= 50) subParts.push(`${fmt.fps} fps`);
        if (fmt.codec) subParts.push(fmt.codec);
        subParts.push(fmt.needs_merge ? "Video dan audio" : "Langsung");
      } else if (fmt.note) {
        subParts.push(fmt.note);
      }

      if (subParts.length > 0) {
        const subText = document.createElement("span");
        subText.className = "quality-sub";
        subText.textContent = subParts.join(" · ");
        tdQuality.appendChild(subText);
      }

      // Format
      const tdExt = document.createElement("td");
      tdExt.className = "cell-muted";
      tdExt.textContent = (fmt.ext || "mp4").toUpperCase();

      // Ukuran
      const tdSize = document.createElement("td");
      tdSize.className = "cell-muted";
      tdSize.textContent = fmt.size_text || "Estimasi";

      // Aksi
      const tdAction = document.createElement("td");
      tdAction.className = "col-action";
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "row-dl-btn";
      btn.textContent = "Unduh";
      btn.addEventListener("click", () => startDownload(fmt));
      tdAction.appendChild(btn);

      tr.append(tdQuality, tdExt, tdSize, tdAction);
      el.formatTableBody.appendChild(tr);
    }
  }

  async function inspectUrl(rawUrl) {
    const trimmed = (rawUrl || "").trim();
    if (!trimmed) {
      showError("Masukkan tautan video YouTube terlebih dahulu.");
      el.urlInput.focus();
      return;
    }

    hideError();
    setInspecting(true);

    try {
      const res = await fetch("/api/inspect", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url: trimmed }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.detail || "Gagal memeriksa tautan video.");
      }
      renderVideoResult(data);
    } catch (err) {
      showError(err.message || "Terjadi kesalahan saat memeriksa tautan.");
    } finally {
      setInspecting(false);
    }
  }

  async function startDownload(fmt) {
    const video = state.currentVideo;
    if (!video || !fmt) return;

    try {
      const res = await fetch("/api/downloads", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          url: video.url,
          title: video.title,
          thumbnail: video.thumbnail,
          kind: fmt.kind,
          quality_label: fmt.short_label || fmt.label,
          ext: fmt.ext,
          yt_format: fmt.yt_format,
          bitrate: fmt.bitrate || null,
        }),
      });
      const job = await res.json();
      if (!res.ok) {
        throw new Error(job.detail || "Gagal memulai unduhan.");
      }

      upsertJob(job);
      subscribeJob(job.job_id);
      showToast(`Memulai unduhan ${fmt.short_label || fmt.label}`);
      document.getElementById("riwayat").scrollIntoView({ behavior: "smooth", block: "nearest" });
    } catch (err) {
      showError(err.message || "Gagal memulai unduhan.");
    }
  }

  function triggerBrowserSave(jobId) {
    if (state.triggeredBrowserSave.has(jobId)) return;
    state.triggeredBrowserSave.add(jobId);
    const a = document.createElement("a");
    a.href = `/api/downloads/${encodeURIComponent(jobId)}/file`;
    a.download = "";
    document.body.appendChild(a);
    a.click();
    a.remove();
  }

  function subscribeJob(jobId) {
    if (state.streams.has(jobId)) return;

    const es = new EventSource(`/api/downloads/${encodeURIComponent(jobId)}/events`);
    state.streams.set(jobId, es);

    es.onmessage = (event) => {
      try {
        const job = JSON.parse(event.data);
        upsertJob(job);
        if (job.status === "completed") {
          es.close();
          state.streams.delete(jobId);
          showToast(`Selesai diunduh: ${job.filename || job.title}`);
          if (state.autoSaveBrowser) {
            triggerBrowserSave(job.job_id);
          }
        } else if (job.status === "failed" || job.status === "cancelled") {
          es.close();
          state.streams.delete(jobId);
        }
      } catch (_) {
        // ignore malformed heartbeat
      }
    };

    es.onerror = () => {
      es.close();
      state.streams.delete(jobId);
      setTimeout(() => pollJobOnce(jobId), 1500);
    };
  }

  async function pollJobOnce(jobId) {
    try {
      const res = await fetch(`/api/downloads/${encodeURIComponent(jobId)}`);
      if (!res.ok) return;
      const job = await res.json();
      upsertJob(job);
      if (job.status === "queued" || job.status === "downloading" || job.status === "processing") {
        subscribeJob(jobId);
      }
    } catch (_) {
      // ignore transient network errors
    }
  }

  function upsertJob(job) {
    state.jobs.set(job.job_id, job);
    renderHistory();
  }

  async function cancelOrDeleteJob(job, deleteFile) {
    try {
      const url = `/api/downloads/${encodeURIComponent(job.job_id)}?delete_file=${deleteFile ? "true" : "false"}`;
      const res = await fetch(url, { method: "DELETE" });
      if (!res.ok) return;

      const isActive = job.status === "queued" || job.status === "downloading" || job.status === "processing";
      if (isActive) {
        job.status = "cancelled";
        job.phase = "Dibatalkan";
        upsertJob(job);
        showToast("Unduhan dibatalkan.");
      } else {
        state.jobs.delete(job.job_id);
        renderHistory();
        showToast(deleteFile ? "Riwayat dan file dihapus." : "Dihapus dari riwayat.");
      }
    } catch (_) {
      showToast("Gagal memproses permintaan.");
    }
  }

  async function openFolder(jobId = null) {
    try {
      const res = await fetch("/api/open-folder", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ job_id: jobId }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.detail || "Gagal membuka folder.");
      }
      showToast(jobId ? "Membuka lokasi file di File Explorer." : "Membuka folder unduhan.");
    } catch (err) {
      showToast(err.message || "Gagal membuka folder.");
    }
  }

  function renderHistory() {
    const items = Array.from(state.jobs.values()).sort((a, b) => (b.created_at || 0) - (a.created_at || 0));

    el.navHistoryCount.textContent = `(${items.length})`;
    el.navHistoryCount.hidden = items.length === 0;
    el.historyEmpty.hidden = items.length > 0;
    el.historyList.hidden = items.length === 0;

    el.historyList.innerHTML = "";

    for (const job of items) {
      const row = document.createElement("article");
      row.className = "job-row";

      const thumb = document.createElement("img");
      thumb.className = "job-thumb";
      thumb.src = job.thumbnail || "";
      thumb.alt = "";
      thumb.referrerPolicy = "no-referrer";

      const info = document.createElement("div");
      info.className = "job-info";

      const title = document.createElement("h3");
      title.className = "job-title";
      title.textContent = job.title || "Video YouTube";

      const meta = document.createElement("div");
      meta.className = "job-meta";

      const formatSpan = document.createElement("span");
      formatSpan.textContent = job.quality_label || (job.ext || "mp4").toUpperCase();
      meta.appendChild(formatSpan);

      const statusSpan = document.createElement("span");
      statusSpan.className = "job-meta-status";
      if (job.status === "completed") {
        statusSpan.classList.add("is-done");
        statusSpan.textContent = job.file_size_text ? `Selesai · ${job.file_size_text}` : "Selesai";
      } else if (job.status === "failed") {
        statusSpan.classList.add("is-error");
        statusSpan.textContent = job.error ? `Gagal: ${job.error}` : "Gagal mengunduh";
      } else if (job.status === "cancelled") {
        statusSpan.textContent = "Dibatalkan";
      } else {
        const details = [job.phase || "Mengunduh..."];
        if (job.progress > 0) details.push(`${Math.round(job.progress)}%`);
        if (job.speed) details.push(job.speed);
        if (job.eta) details.push(`sisa ${job.eta}`);
        statusSpan.textContent = details.join(" · ");
      }
      meta.appendChild(statusSpan);

      info.append(title, meta);

      const isActive = job.status === "queued" || job.status === "downloading" || job.status === "processing";
      if (isActive) {
        const track = document.createElement("div");
        track.className = "progress-track";
        const fill = document.createElement("div");
        fill.className = "progress-fill";
        fill.style.width = `${Math.max(4, Math.min(100, Number(job.progress) || 0))}%`;
        track.appendChild(fill);
        info.appendChild(track);
      }

      const actions = document.createElement("div");
      actions.className = "job-actions";

      if (isActive) {
        const cancelBtn = document.createElement("button");
        cancelBtn.type = "button";
        cancelBtn.className = "btn btn--danger";
        cancelBtn.textContent = "Batalkan";
        cancelBtn.addEventListener("click", () => cancelOrDeleteJob(job, false));
        actions.appendChild(cancelBtn);
      } else if (job.status === "completed" && job.file_exists) {
        const saveLink = document.createElement("a");
        saveLink.className = "btn btn--primary";
        saveLink.href = `/api/downloads/${encodeURIComponent(job.job_id)}/file`;
        saveLink.download = job.filename || "";
        saveLink.textContent = "Simpan file";

        const folderBtn = document.createElement("button");
        folderBtn.type = "button";
        folderBtn.className = "btn btn--secondary";
        folderBtn.textContent = "Buka folder";
        folderBtn.addEventListener("click", () => openFolder(job.job_id));

        const removeBtn = document.createElement("button");
        removeBtn.type = "button";
        removeBtn.className = "btn btn--secondary";
        removeBtn.textContent = "Hapus";
        removeBtn.title = "Hapus dari daftar riwayat";
        removeBtn.addEventListener("click", () => cancelOrDeleteJob(job, false));

        actions.append(saveLink, folderBtn, removeBtn);
      } else {
        const removeBtn = document.createElement("button");
        removeBtn.type = "button";
        removeBtn.className = "btn btn--secondary";
        removeBtn.textContent = "Hapus";
        removeBtn.addEventListener("click", () => cancelOrDeleteJob(job, false));
        actions.appendChild(removeBtn);
      }

      row.append(thumb, info, actions);
      el.historyList.appendChild(row);
    }
  }

  async function loadInitialState() {
    el.autoSaveToggle.checked = state.autoSaveBrowser;

    try {
      const [healthRes, dlRes] = await Promise.all([
        fetch("/api/health"),
        fetch("/api/downloads"),
      ]);

      if (healthRes.ok) {
        const health = await healthRes.json();
        state.downloadDir = health.download_dir || "";
        if (state.downloadDir) {
          el.downloadDirCaption.textContent = `Tersimpan otomatis di ${state.downloadDir}`;
        }
        const ffStatus = health.ffmpeg_available ? "FFmpeg aktif" : "FFmpeg tidak terdeteksi";
        el.engineStatus.textContent = `yt-dlp ${health.yt_dlp_version} · ${ffStatus}`;
      }

      if (dlRes.ok) {
        const data = await dlRes.json();
        for (const item of data.items || []) {
          state.jobs.set(item.job_id, item);
          if (item.status === "queued" || item.status === "downloading" || item.status === "processing") {
            subscribeJob(item.job_id);
          }
        }
        renderHistory();
      }
    } catch (_) {
      el.engineStatus.textContent = "Server lokal siap";
    }
  }

  // Event bindings
  el.inspectForm.addEventListener("submit", (e) => {
    e.preventDefault();
    inspectUrl(el.urlInput.value);
  });

  el.urlInput.addEventListener("input", syncClearButton);

  el.urlInput.addEventListener("paste", () => {
    setTimeout(() => {
      syncClearButton();
      const val = el.urlInput.value.trim();
      if (looksLikeYouTubeUrl(val)) {
        inspectUrl(val);
      }
    }, 30);
  });

  el.clearBtn.addEventListener("click", () => {
    el.urlInput.value = "";
    syncClearButton();
    hideError();
    el.urlInput.focus();
  });

  el.pasteBtn.addEventListener("click", async () => {
    try {
      const text = (await navigator.clipboard.readText()).trim();
      if (!text) {
        showToast("Clipboard kosong.");
        return;
      }
      el.urlInput.value = text;
      syncClearButton();
      if (looksLikeYouTubeUrl(text)) {
        inspectUrl(text);
      } else {
        el.urlInput.focus();
      }
    } catch (_) {
      showToast("Tekan Ctrl+V di kolom input untuk menempel tautan.");
      el.urlInput.focus();
    }
  });

  el.quickDownloadBtn.addEventListener("click", () => {
    if (!state.currentVideo) return;
    const selectedId = el.quickSelect.value;
    const fmt = getAllFormats(state.currentVideo).find((f) => f.id === selectedId);
    if (fmt) {
      startDownload(fmt);
    }
  });

  for (const tabBtn of [el.tabVideo, el.tabAudio]) {
    tabBtn.addEventListener("click", () => {
      state.activeTab = tabBtn.dataset.tab;
      updateTabsUI();
      renderFormatTable();
    });
  }

  el.autoSaveToggle.addEventListener("change", () => {
    state.autoSaveBrowser = el.autoSaveToggle.checked;
    localStorage.setItem("mt_auto_save", state.autoSaveBrowser ? "1" : "0");
  });

  el.openFolderTopBtn.addEventListener("click", () => openFolder(null));

  window.addEventListener(
    "scroll",
    () => {
      el.siteHeader.classList.toggle("is-scrolled", window.scrollY > 8);
    },
    { passive: true }
  );

  syncClearButton();
  loadInitialState();
})();
