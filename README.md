# Marco Tube

Aplikasi download video YouTube (MP4 hingga 2160p 60 fps) dan audio (MP3 hingga 320 kbps & M4A) berbasis **FastAPI**, **yt-dlp**, dan **FFmpeg** dengan arsitektur hybrid:

- **Frontend di GitHub Pages (`docs/`):** langsung menampilkan UI downloader Marco Tube di `https://kopiluwakbyte.github.io/marcotube/`.
- **Backend API (`app.py`, `downloader.py`, `Dockerfile`):** mendukung CORS penuh, isolasi riwayat per browser pada mode cloud, pembersihan file otomatis, dan bisa dijalankan lewat **Cloud Docker (Render / Hugging Face Spaces / Railway / VPS)**, **Cloudflare Tunnel**, maupun **lokal di `http://127.0.0.1:8765`**.

---

## 1. Aktifkan Frontend di GitHub Pages

1. Buka **Settings → Pages** pada repositori ini.
2. Pada **Build and deployment → Source**, pilih **GitHub Actions** (atau **Deploy from a branch → `main` → `/docs`**).
3. Halaman akan aktif di `https://kopiluwakbyte.github.io/marcotube/`.

## 2. Jalankan Backend agar Bisa Dipakai Langsung dari URL

Pilih salah satu cara berikut:

### Opsi A — Cloud 24 Jam via Docker (Render / Hugging Face Spaces / Railway)
Repositori ini sudah menyertakan `Dockerfile` dan `render.yaml` (`Python 3.12 + FFmpeg + Node.js + yt-dlp`):

- **Render:** buat **New → Blueprint** (atau **Web Service → Docker**), hubungkan repo `kopiluwakbyte/marcotube`, lalu salin URL publiknya (mis. `https://marcotube-api.onrender.com`).
- **Hugging Face Spaces:** buat Space baru dengan SDK **Docker**, hubungkan repo ini (otomatis berjalan di port `7860`), lalu salin URL Space (`https://<user>-<space>.hf.space`).
- *(Opsional jika IP cloud diminta verifikasi bot YouTube)*: set environment variable `MARCOTUBE_COOKIES_B64` berisi file `cookies.txt` YouTube yang di-encode Base64.

### Opsi B — Online Instan dari PC Lokal (Cloudflare Tunnel, Bebas Blokir Bot)
1. Jalankan `start.bat` (Windows) atau `./start.sh` (macOS/Linux) hingga server aktif di `http://127.0.0.1:8765`.
2. Jalankan tunnel publik:
   ```bash
   cloudflared tunnel --url http://127.0.0.1:8765
   ```
3. Salin URL HTTPS yang muncul (mis. `https://xxxx.trycloudflare.com`).

## 3. Sambungkan Frontend GitHub Pages ke Backend

Pilih salah satu cara:

- **Permanen untuk semua pengunjung:** isi URL backend Anda di `docs/config.js`:
  ```js
  window.MARCOTUBE_API_URL = "https://marcotube-api.onrender.com";
  ```
  Lalu commit & push ke `main`.
- **Langsung lewat tautan shareable:** bagikan URL dengan parameter `?api=`:
  ```text
  https://kopiluwakbyte.github.io/marcotube/?api=https://xxxx.trycloudflare.com
  ```
- **Atur di browser:** klik tombol **Server** di pojok kanan atas halaman Marco Tube, tempel URL backend, lalu klik **Sambungkan**.

---

## Menjalankan Lokal Tanpa Cloud

- **Windows:** klik ganda `start.bat` (buka `http://127.0.0.1:8765`).
- **macOS / Linux:** jalankan `chmod +x start.sh && ./start.sh`.
- **Perbarui yt-dlp:** jalankan `update-ytdlp.bat` (atau `pip install -U yt-dlp`).

## Ekstensi Chrome (`chrome-extension/`)

1. Download & ekstrak [marco-tube-chrome-extension.zip](https://github.com/kopiluwakbyte/marcotube/raw/main/docs/marco-tube-chrome-extension.zip).
2. Buka `chrome://extensions` di Chrome / Edge / Brave → aktifkan **Developer mode** → klik **Load unpacked** → pilih folder hasil ekstrak.
3. Berjalan **100% langsung di browser tanpa server** untuk **YouTube** (`360p`–`1080p`/4K Video+Audio dengan trek audio asli), **TikTok** (tanpa watermark + audio asli), dan **Instagram** (Reels & Post Video MP4 dengan audio).
