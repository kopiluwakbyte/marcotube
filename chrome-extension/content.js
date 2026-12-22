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
    titleWrap.append(ring, titleText);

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
      ...g.progressive.slice(0, 5),
      ...g.audio.slice(0, 2),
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
        const jobId = `yt_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
        dlBtn.disabled = true;
        dlBtn.textContent = "0%";

        let polling = true;
        const poll = async () => {
          if (!polling) return;
          const st = await sendMsg({ type: "GET_JOB_STATUS", jobId });
          if (!polling) return;
          if (st.ok && st.state) {
            if (st.state.status === "downloading") dlBtn.textContent = `${st.state.pct || 0}%`;
            else if (st.state.status === "muxing") dlBtn.textContent = "Gabung...";
            else if (st.state.status === "saving") dlBtn.textContent = "Simpan...";
          }
          if (polling) setTimeout(poll, 300);
        };
        setTimeout(poll, 300);

        const res = await sendMsg({
          type: "DOWNLOAD_URL",
          jobId,
          url: s.url,
          filename: `${direct.video.title} [${s.label}]`,
          ext: s.ext,
          sizeBytes: s.needsMux ? s.video_size_bytes || null : s.size_bytes || null,
          audioUrl: s.needsMux ? s.audio_url : null,
          audioSizeBytes: s.needsMux ? s.audio_size_bytes || null : null,
        });
        polling = false;
        dlBtn.disabled = false;
        dlBtn.textContent = res.ok ? "Selesai" : "Gagal";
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
