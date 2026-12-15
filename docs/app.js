(() => {
  "use strict";

  const SAMPLES = {
    "4k": {
      url: "https://www.youtube.com/watch?v=aqz-KE-bpKQ",
      title: "Big Buck Bunny 60fps 4K - Official Blender Foundation Short Film",
      channel: "Blender",
      stats: "23.692.007 tayangan · 10 Nov 2014",
      duration: "10:35",
      thumbAccent: "#009e57",
      thumbBadge: "4K 60fps",
      defaultKind: "video",
      video: [
        { id: "v2160", label: "2160p (4K)", sub: "60 fps · VP9 · Video dan audio", ext: "MP4", size: "1.4 GB" },
        { id: "v1440", label: "1440p (2K)", sub: "60 fps · VP9 · Video dan audio", ext: "MP4", size: "512.5 MB" },
        { id: "v1080", label: "1080p (Full HD)", sub: "60 fps · H.264 · Video dan audio", ext: "MP4", size: "283.9 MB", recommended: true },
        { id: "v720", label: "720p (HD)", sub: "60 fps · H.264 · Video dan audio", ext: "MP4", size: "167.3 MB" },
      ],
      audio: [
        { id: "a320", label: "MP3 320 kbps", sub: "Kualitas tertinggi", ext: "MP3", size: "~24.2 MB" },
        { id: "a192", label: "MP3 192 kbps", sub: "Standar musik", ext: "MP3", size: "~14.5 MB" },
        { id: "a128", label: "MP3 128 kbps", sub: "Ukuran hemat", ext: "MP3", size: "~9.7 MB" },
        { id: "am4a", label: "M4A (Audio asli)", sub: "Tanpa konversi ulang", ext: "M4A", size: "10.3 MB" },
      ],
    },
    shorts: {
      url: "https://www.youtube.com/shorts/k8xL9mQp2Rw",
      title: "Tutorial Kopi V60 1 Menit untuk Pemula di Rumah",
      channel: "Ruang Seduh ID",
      stats: "418.240 tayangan · 4 Des 2026",
      duration: "0:58",
      thumbAccent: "#0c7b4d",
      thumbBadge: "Shorts 1080p",
      defaultKind: "video",
      video: [
        { id: "s1080", label: "1080p (Full HD)", sub: "60 fps · H.264 · Video dan audio", ext: "MP4", size: "18.4 MB", recommended: true },
        { id: "s720", label: "720p (HD)", sub: "30 fps · H.264 · Video dan audio", ext: "MP4", size: "9.8 MB" },
        { id: "s480", label: "480p", sub: "H.264 · Video dan audio", ext: "MP4", size: "5.2 MB" },
        { id: "s360", label: "360p", sub: "H.264 · Langsung", ext: "MP4", size: "3.1 MB" },
      ],
      audio: [
        { id: "sa320", label: "MP3 320 kbps", sub: "Kualitas tertinggi", ext: "MP3", size: "~2.3 MB" },
        { id: "sa192", label: "MP3 192 kbps", sub: "Standar musik", ext: "MP3", size: "~1.4 MB" },
        { id: "sam4a", label: "M4A (Audio asli)", sub: "Tanpa konversi ulang", ext: "M4A", size: "0.9 MB" },
      ],
    },
    music: {
      url: "https://music.youtube.com/watch?v=fJ9rUzIMcZQ",
      title: "Sesi Akustik Malam Minggu (Live Studio Recording)",
      channel: "Studio Nada Nusantara",
      stats: "1.284.510 tayangan · 19 Nov 2026",
      duration: "4:32",
      thumbAccent: "#14634b",
      thumbBadge: "Audio 320 kbps",
      defaultKind: "audio",
      video: [
        { id: "m1080", label: "1080p (Full HD)", sub: "30 fps · H.264 · Video dan audio", ext: "MP4", size: "62.4 MB" },
        { id: "m720", label: "720p (HD)", sub: "30 fps · H.264 · Video dan audio", ext: "MP4", size: "34.1 MB" },
      ],
      audio: [
        { id: "ma320", label: "MP3 320 kbps", sub: "Kualitas tertinggi", ext: "MP3", size: "~10.9 MB", recommended: true },
        { id: "ma192", label: "MP3 192 kbps", sub: "Standar musik", ext: "MP3", size: "~6.5 MB" },
        { id: "ma128", label: "MP3 128 kbps", sub: "Ukuran hemat", ext: "MP3", size: "~4.3 MB" },
        { id: "mam4a", label: "M4A (Audio asli)", sub: "Tanpa konversi ulang", ext: "M4A", size: "4.6 MB" },
      ],
    },
  };

  const OS_GUIDE = {
    windows: {
      prereqDesc: "Jika komputer Windows Anda belum memiliki Python atau FFmpeg, jalankan perintah berikut di PowerShell atau Terminal:",
      prereqCmd: "winget install Python.Python.3.12 Gyan.FFmpeg",
      runHeading: "Klik dua kali start.bat",
      runDesc: "Pada pemakaian pertama, skrip otomatis memasang dependensi Python ke lingkungan terisolasi lalu membuka browser di http://127.0.0.1:8765.",
      showRunCmd: false,
      runCmd: "",
    },
    macos: {
      prereqDesc: "Pasang Python 3 dan FFmpeg lewat Homebrew jika belum tersedia di Mac Anda:",
      prereqCmd: "brew install python ffmpeg",
      runHeading: "Jalankan ./start.sh di Terminal",
      runDesc: "Buka Terminal di dalam folder savefrom-lokal lalu jalankan perintah berikut. Browser Safari atau Chrome akan terbuka otomatis.",
      showRunCmd: true,
      runCmd: "chmod +x start.sh && ./start.sh",
    },
    linux: {
      prereqDesc: "Pasang Python 3, modul venv, dan FFmpeg melalui pengelola paket distro Anda (contoh Ubuntu/Debian):",
      prereqCmd: "sudo apt update && sudo apt install -y python3 python3-venv ffmpeg",
      runHeading: "Jalankan ./start.sh di Terminal",
      runDesc: "Buka Terminal di dalam folder savefrom-lokal lalu jalankan skrip peluncur di bawah ini untuk membuka http://127.0.0.1:8765.",
      showRunCmd: true,
      runCmd: "chmod +x start.sh && ./start.sh",
    },
  };

  let activeSampleKey = "4k";
  let activeKind = "video";
  let simTimer = null;

  const el = {
    siteHeader: document.getElementById("siteHeader"),
    headerRepoLink: document.getElementById("headerRepoLink"),
    footerRepoLink: document.getElementById("footerRepoLink"),
    sampleTabs: Array.from(document.querySelectorAll(".sample-tab")),
    demoUrlText: document.getElementById("demoUrlText"),
    demoThumb: document.getElementById("demoThumb"),
    demoTitle: document.getElementById("demoTitle"),
    demoChannel: document.getElementById("demoChannel"),
    demoStats: document.getElementById("demoStats"),
    demoQuickSelect: document.getElementById("demoQuickSelect"),
    demoQuickBtn: document.getElementById("demoQuickBtn"),
    demoTabVideo: document.getElementById("demoTabVideo"),
    demoTabAudio: document.getElementById("demoTabAudio"),
    demoTableBody: document.getElementById("demoTableBody"),
    demoProgressBox: document.getElementById("demoProgressBox"),
    demoProgressTitle: document.getElementById("demoProgressTitle"),
    demoProgressStatus: document.getElementById("demoProgressStatus"),
    demoProgressFill: document.getElementById("demoProgressFill"),
    demoProgressNote: document.getElementById("demoProgressNote"),
    osTabs: Array.from(document.querySelectorAll(".os-tab")),
    osPrereqDesc: document.getElementById("osPrereqDesc"),
    osPrereqCmd: document.getElementById("osPrereqCmd"),
    osRunHeading: document.getElementById("osRunHeading"),
    osRunDesc: document.getElementById("osRunDesc"),
    osRunCmdWrap: document.getElementById("osRunCmdWrap"),
    osRunCmd: document.getElementById("osRunCmd"),
    copyButtons: Array.from(document.querySelectorAll(".copy-cmd-btn")),
  };

  function buildThumbSvg(sample) {
    return `
      <svg viewBox="0 0 640 360" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="Ilustrasi pratinjau ${sample.thumbBadge}">
        <defs>
          <linearGradient id="bg-${activeSampleKey}" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stop-color="#0f291e"/>
            <stop offset="55%" stop-color="${sample.thumbAccent}"/>
            <stop offset="100%" stop-color="#091a13"/>
          </linearGradient>
        </defs>
        <rect width="640" height="360" fill="url(#bg-${activeSampleKey})"/>
        <circle cx="520" cy="70" r="140" fill="#ffffff" fill-opacity="0.06"/>
        <circle cx="110" cy="310" r="120" fill="#ffffff" fill-opacity="0.05"/>
        <circle cx="320" cy="176" r="44" fill="#ffffff" fill-opacity="0.95"/>
        <path d="M308 156L344 176L308 196Z" fill="#0f291e"/>
        <rect x="24" y="24" width="142" height="32" rx="8" fill="#091a13" fill-opacity="0.65"/>
        <text x="95" y="45" text-anchor="middle" fill="#ffffff" font-family="Plus Jakarta Sans, sans-serif" font-size="15" font-weight="700">${sample.thumbBadge}</text>
        <rect x="546" y="308" width="70" height="30" rx="7" fill="#091a13" fill-opacity="0.82"/>
        <text x="581" y="328" text-anchor="middle" fill="#ffffff" font-family="Plus Jakarta Sans, sans-serif" font-size="15" font-weight="700">${sample.duration}</text>
      </svg>
    `;
  }

  function renderSample() {
    const sample = SAMPLES[activeSampleKey];
    el.demoUrlText.textContent = sample.url;
    el.demoThumb.innerHTML = buildThumbSvg(sample);
    el.demoTitle.textContent = sample.title;
    el.demoChannel.textContent = sample.channel;
    el.demoStats.textContent = sample.stats;

    el.demoQuickSelect.innerHTML = "";
    const combined = [...sample.video, ...sample.audio];
    let defaultId = combined[0]?.id || "";
    for (const fmt of combined) {
      const opt = document.createElement("option");
      opt.value = fmt.id;
      opt.textContent = `${fmt.ext} ${fmt.label} (${fmt.size})`;
      el.demoQuickSelect.appendChild(opt);
      if (fmt.recommended) defaultId = fmt.id;
    }
    el.demoQuickSelect.value = defaultId;

    for (const btn of el.sampleTabs) {
      const active = btn.dataset.sample === activeSampleKey;
      btn.classList.toggle("is-active", active);
      btn.setAttribute("aria-selected", String(active));
    }

    renderFormatRows();
  }

  function renderFormatRows() {
    const sample = SAMPLES[activeSampleKey];
    const rows = activeKind === "video" ? sample.video : sample.audio;

    el.demoTabVideo.classList.toggle("is-active", activeKind === "video");
    el.demoTabVideo.setAttribute("aria-selected", String(activeKind === "video"));
    el.demoTabAudio.classList.toggle("is-active", activeKind === "audio");
    el.demoTabAudio.setAttribute("aria-selected", String(activeKind === "audio"));

    el.demoTableBody.innerHTML = "";
    for (const fmt of rows) {
      const tr = document.createElement("tr");

      const tdQ = document.createElement("td");
      const main = document.createElement("span");
      main.className = "q-main";
      main.textContent = fmt.label;
      const sub = document.createElement("span");
      sub.className = "q-sub";
      sub.textContent = fmt.sub;
      tdQ.append(main, sub);

      const tdExt = document.createElement("td");
      tdExt.className = "cell-muted";
      tdExt.textContent = fmt.ext;

      const tdSize = document.createElement("td");
      tdSize.className = "cell-muted";
      tdSize.textContent = fmt.size;

      const tdAct = document.createElement("td");
      tdAct.className = "col-action";
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "row-dl-btn";
      btn.textContent = "Unduh";
      btn.addEventListener("click", () => simulateDownload(sample, fmt));
      tdAct.appendChild(btn);

      tr.append(tdQ, tdExt, tdSize, tdAct);
      el.demoTableBody.appendChild(tr);
    }
  }

  function simulateDownload(sample, fmt) {
    clearInterval(simTimer);
    el.demoProgressBox.hidden = false;
    el.demoProgressNote.hidden = true;
    el.demoProgressTitle.textContent = `${sample.title} (${fmt.ext} ${fmt.label})`;
    el.demoProgressFill.style.width = "12%";
    el.demoProgressStatus.textContent = "Mengunduh... 12%";

    let pct = 12;
    simTimer = setInterval(() => {
      pct += 22;
      if (pct < 88) {
        el.demoProgressFill.style.width = `${pct}%`;
        el.demoProgressStatus.textContent = `Mengunduh... ${pct}% · 8.4 MB/s`;
      } else if (pct < 100) {
        el.demoProgressFill.style.width = "95%";
        el.demoProgressStatus.textContent =
          fmt.ext === "MP3" ? "Mengonversi ke MP3 via FFmpeg..." : "Menggabungkan video dan audio...";
      } else {
        clearInterval(simTimer);
        el.demoProgressFill.style.width = "100%";
        el.demoProgressStatus.textContent = `Selesai · ${fmt.size}`;
        el.demoProgressNote.hidden = false;
      }
    }, 260);
  }

  function setOS(osKey) {
    const info = OS_GUIDE[osKey] || OS_GUIDE.windows;
    for (const tab of el.osTabs) {
      const active = tab.dataset.os === osKey;
      tab.classList.toggle("is-active", active);
      tab.setAttribute("aria-selected", String(active));
    }
    el.osPrereqDesc.textContent = info.prereqDesc;
    el.osPrereqCmd.textContent = info.prereqCmd;
    el.osRunHeading.textContent = info.runHeading;
    el.osRunDesc.textContent = info.runDesc;
    el.osRunCmdWrap.hidden = !info.showRunCmd;
    el.osRunCmd.textContent = info.runCmd;
  }

  function detectGitHubRepoLinks() {
    const host = window.location.hostname || "";
    if (!host.endsWith(".github.io")) return;
    const owner = host.replace(".github.io", "");
    const parts = (window.location.pathname || "/").split("/").filter(Boolean);
    const repo = parts[0] || `${owner}.github.io`;
    const repoUrl = `https://github.com/${owner}/${repo}`;

    el.headerRepoLink.href = repoUrl;
    el.headerRepoLink.target = "_blank";
    el.headerRepoLink.rel = "noopener noreferrer";
    el.headerRepoLink.textContent = "Lihat di GitHub";

    el.footerRepoLink.href = repoUrl;
    el.footerRepoLink.target = "_blank";
    el.footerRepoLink.rel = "noopener noreferrer";
    el.footerRepoLink.textContent = "Kode sumber di GitHub";
  }

  // Bindings
  for (const btn of el.sampleTabs) {
    btn.addEventListener("click", () => {
      activeSampleKey = btn.dataset.sample;
      activeKind = SAMPLES[activeSampleKey].defaultKind;
      el.demoProgressBox.hidden = true;
      renderSample();
    });
  }

  for (const tab of [el.demoTabVideo, el.demoTabAudio]) {
    tab.addEventListener("click", () => {
      activeKind = tab.dataset.kind;
      renderFormatRows();
    });
  }

  el.demoQuickBtn.addEventListener("click", () => {
    const sample = SAMPLES[activeSampleKey];
    const all = [...sample.video, ...sample.audio];
    const chosen = all.find((f) => f.id === el.demoQuickSelect.value) || all[0];
    if (chosen) simulateDownload(sample, chosen);
  });

  for (const tab of el.osTabs) {
    tab.addEventListener("click", () => setOS(tab.dataset.os));
  }

  for (const btn of el.copyButtons) {
    btn.addEventListener("click", async () => {
      const target = document.getElementById(btn.dataset.copyTarget);
      if (!target) return;
      try {
        await navigator.clipboard.writeText(target.textContent.trim());
        const prev = btn.textContent;
        btn.textContent = "Disalin";
        setTimeout(() => {
          btn.textContent = prev;
        }, 1600);
      } catch (_) {
        btn.textContent = "Salin manual";
      }
    });
  }

  window.addEventListener(
    "scroll",
    () => {
      el.siteHeader.classList.toggle("is-scrolled", window.scrollY > 8);
    },
    { passive: true }
  );

  detectGitHubRepoLinks();
  renderSample();
  setOS("windows");
})();
