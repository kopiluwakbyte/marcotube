(() => {
  "use strict";

  const BUTTON_ID = "marco-tube-yt-btn";
  const POPOVER_ID = "marco-tube-yt-popover";

  function sendMsg(payload) {
    return new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage(payload, (resp) => {
          if (chrome.runtime.lastError) {
            resolve({ ok: false, error: chrome.runtime.lastError.message });
            return;
          }
          resolve(resp || { ok: false, error: "Tidak ada respons ekstensi." });
        });
      } catch (err) {
        resolve({ ok: false, error: err && err.message ? err.message : "Ekstensi tidak tersedia." });
      }
    });
  }

  function closePopover() {
    const existing = document.getElementById(POPOVER_ID);
    if (existing) existing.remove();
  }

  function positionPopover(pop, anchor) {
    const rect = anchor.getBoundingClientRect();
    const popW = 348;
    const left = Math.max(12, Math.min(window.innerWidth - popW - 12, rect.left));
    const top = Math.min(window.innerHeight - 140, rect.bottom + 8);
    pop.style.left = `${left}px`;
    pop.style.top = `${Math.max(12, top)}px`;
  }

  async function pollServerJob(jobId, statusBtn) {
    const res = await sendMsg({ type: "API_REQUEST", path: `/api/downloads/${encodeURIComponent(jobId)}` });
    if (!res.ok || !res.data) {
      statusBtn.textContent = "Cek popup";
      statusBtn.disabled = false;
      return;
    }
    const job = res.data;
    if (job.status === "completed") {
      statusBtn.textContent = "Selesai";
      statusBtn.disabled = false;
      await sendMsg({ type: "DOWNLOAD_BACKEND_FILE", jobId: job.job_id, filename: job.filename });
      return;
    }
    if (job.status === "failed" || job.status === "cancelled") {
      statusBtn.textContent = "Gagal";
      statusBtn.disabled = false;
      return;
    }
    const pct = job.progress > 0 ? `${Math.round(job.progress)}%` : "...";
    statusBtn.textContent = pct;
    setTimeout(() => pollServerJob(jobId, statusBtn), 1100);
  }

  async function openPopover(anchor) {
    const existing = document.getElementById(POPOVER_ID);
    if (existing) {
      existing.remove();
      return;
    }

    const pop = document.createElement("div");
    pop.id = POPOVER_ID;
    pop.className = "mt-ext-popover";

    const head = document.createElement("div");
    head.className = "mt-ext-pop-head";

    const titleWrap = document.createElement("div");
    titleWrap.className = "mt-ext-pop-title";
    const ring = document.createElement("span");
    ring.className = "mt-ext-ring";
    const titleText = document.createElement("span");
    titleText.textContent = "Marco Tube";
    const badge = document.createElement("span");
    badge.className = "mt-ext-pop-badge";
    badge.textContent = "Memeriksa...";
    titleWrap.append(ring, titleText, badge);

    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "mt-ext-pop-close";
    closeBtn.setAttribute("aria-label", "Tutup");
    closeBtn.textContent = "×";
    closeBtn.addEventListener("click", closePopover);

    head.append(titleWrap, closeBtn);

    const body = document.createElement("div");
    body.className = "mt-ext-pop-body";
    const loading = document.createElement("p");
    loading.className = "mt-ext-pop-msg";
    loading.textContent = "Membaca pilihan kualitas video...";
    body.appendChild(loading);

    pop.append(head, body);
    document.body.appendChild(pop);
    positionPopover(pop, anchor);

    // Only check optional server if user explicitly configured one before
    const cfg = await sendMsg({ type: "GET_CONFIG" });
    if (cfg.ok && cfg.serverEnabled) {
      const health = await sendMsg({ type: "API_REQUEST", path: "/api/health", timeoutMs: 2000 });
      if (health.ok && health.data && health.data.status === "ok") {
        badge.textContent = "Server 4K & MP3";
        const inspected = await sendMsg({
          type: "API_REQUEST",
          path: "/api/inspect",
          method: "POST",
          body: { url: window.location.href },
        });
        if (inspected.ok && inspected.data) {
          body.innerHTML = "";
          const video = inspected.data;
          const picks = [
            ...(video.video_formats || []).slice(0, 4),
            ...(video.audio_formats || []).slice(0, 2),
          ];
          for (const fmt of picks) {
            const row = document.createElement("div");
            row.className = "mt-ext-pop-row";

            const meta = document.createElement("div");
            meta.className = "mt-ext-pop-fmt";
            const strong = document.createElement("strong");
            strong.textContent = `${(fmt.ext || "mp4").toUpperCase()} ${fmt.label}`;
            const sub = document.createElement("span");
            const parts = [];
            if (fmt.fps >= 50) parts.push(`${fmt.fps} fps`);
            if (fmt.size_text) parts.push(fmt.size_text);
            sub.textContent = parts.join(" · ");
            meta.append(strong, sub);

            const dlBtn = document.createElement("button");
            dlBtn.type = "button";
            dlBtn.className = "mt-ext-pop-dl";
            dlBtn.textContent = "Download";
            dlBtn.addEventListener("click", async () => {
              dlBtn.disabled = true;
              dlBtn.textContent = "Mulai...";
              const started = await sendMsg({
                type: "API_REQUEST",
                path: "/api/downloads",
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
              if (!started.ok || !started.data) {
                dlBtn.disabled = false;
                dlBtn.textContent = "Gagal";
                return;
              }
              pollServerJob(started.data.job_id, dlBtn);
            });

            row.append(meta, dlBtn);
            body.appendChild(row);
          }
          return;
        }
      }
    }

    // Default zero-server Browser langsung mode
    badge.textContent = "Browser langsung";
    const direct = await sendMsg({ type: "INSPECT_BROWSER_DIRECT", url: window.location.href });
    body.innerHTML = "";

    if (!direct.ok || !direct.video) {
      const errP = document.createElement("p");
      errP.className = "mt-ext-pop-msg mt-ext-pop-msg--err";
      errP.textContent = direct.error || "Tidak dapat membaca stream video.";
      body.appendChild(errP);
      return;
    }

    const g = direct.grouped || { progressive: [], audio: [], videoOnly: [] };
    const picks = [
      ...g.progressive.slice(0, 2),
      ...g.audio.slice(0, 2),
      ...g.videoOnly.slice(0, 4),
    ];

    if (!picks.length) {
      const msgP = document.createElement("p");
      msgP.className = "mt-ext-pop-msg";
      msgP.textContent = "Tidak ada stream langsung yang tersedia pada video ini.";
      body.appendChild(msgP);
      return;
    }

    for (const s of picks) {
      const row = document.createElement("div");
      row.className = "mt-ext-pop-row";

      const meta = document.createElement("div");
      meta.className = "mt-ext-pop-fmt";
      const strong = document.createElement("strong");
      strong.textContent = `${s.ext.toUpperCase()} ${s.label}`;
      const sub = document.createElement("span");
      sub.textContent = [s.note, s.size_text].filter(Boolean).join(" · ");
      meta.append(strong, sub);

      const dlBtn = document.createElement("button");
      dlBtn.type = "button";
      dlBtn.className = "mt-ext-pop-dl";
      dlBtn.textContent = "Download";
      dlBtn.addEventListener("click", async () => {
        dlBtn.disabled = true;
        dlBtn.textContent = "Simpan...";
        const res = await sendMsg({
          type: "DOWNLOAD_URL",
          url: s.url,
          filename: `${direct.video.title} [${s.label}]`,
          ext: s.ext,
        });
        dlBtn.disabled = false;
        dlBtn.textContent = res.ok ? "Dimulai" : "Gagal";
      });

      row.append(meta, dlBtn);
      body.appendChild(row);
    }
  }

  function findActionContainer() {
    if (window.location.pathname !== "/watch") return null;
    return (
      document.querySelector("ytd-watch-metadata #top-level-buttons-computed") ||
      document.querySelector("#actions #top-level-buttons-computed") ||
      document.querySelector("ytd-watch-metadata #actions-inner")
    );
  }

  function ensureButton() {
    if (window.location.pathname !== "/watch") {
      closePopover();
      const oldBtn = document.getElementById(BUTTON_ID);
      if (oldBtn) oldBtn.remove();
      return;
    }

    if (document.getElementById(BUTTON_ID)) return;
    const container = findActionContainer();
    if (!container) return;

    const btn = document.createElement("button");
    btn.id = BUTTON_ID;
    btn.type = "button";
    btn.className = "mt-ext-trigger";
    btn.title = "Download video dengan Marco Tube";

    const ring = document.createElement("span");
    ring.className = "mt-ext-ring";
    const text = document.createElement("span");
    text.textContent = "Download";
    btn.append(ring, text);

    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      openPopover(btn);
    });

    container.appendChild(btn);
  }

  document.addEventListener("click", (e) => {
    const pop = document.getElementById(POPOVER_ID);
    const btn = document.getElementById(BUTTON_ID);
    if (!pop) return;
    if (pop.contains(e.target) || (btn && btn.contains(e.target))) return;
    closePopover();
  });

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") closePopover();
  });

  window.addEventListener("yt-navigate-finish", () => {
    closePopover();
    setTimeout(ensureButton, 300);
  });

  let debounceTimer = null;
  const observer = new MutationObserver(() => {
    if (window.location.pathname !== "/watch") return;
    if (document.getElementById(BUTTON_ID)) return;
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(ensureButton, 250);
  });
  observer.observe(document.documentElement, { childList: true, subtree: true });

  ensureButton();
})();
