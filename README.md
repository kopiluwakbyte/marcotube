# SaveFrom Lokal (Pengunduh Video YouTube)

Aplikasi web lokal untuk mengunduh video dan audio YouTube langsung di komputer Anda, terinspirasi dari alur sederhana SaveFrom tanpa iklan dan tanpa batas kecepatan.

## Fitur Utama

- **Cek tautan otomatis**: Tempel tautan `youtube.com`, `youtu.be`, YouTube Shorts, atau YouTube Music untuk melihat pratinjau dan daftar resolusi secara instan.
- **Video MP4 hingga 4K 60 fps**: Mendukung resolusi 144p hingga 2160p (4K) dengan penggabungan video dan audio otomatis via `FFmpeg`.
- **Ekstraksi Audio MP3 dan M4A**: Unduh audio langsung ke MP3 (320 kbps, 192 kbps, 128 kbps) atau M4A asli.
- **Progres real-time & riwayat**: Pantau kecepatan unduh, persentase progres, sisa waktu, batalkan unduhan yang sedang berjalan, serta buka lokasi file langsung di File Explorer.

## Cara Menjalankan (Pengguna Lokal)

### Windows
1. Pastikan Python 3 dan FFmpeg terpasang (`winget install Python.Python.3.12 Gyan.FFmpeg`).
2. Klik dua kali **`start.bat`** (atau jalankan `.\start.ps1`).
3. Browser otomatis membuka `http://127.0.0.1:8765`.

### macOS / Linux
1. Pastikan Python 3 dan FFmpeg terpasang (`brew install python ffmpeg` di macOS, atau `sudo apt install python3 python3-venv ffmpeg` di Ubuntu/Debian).
2. Jalankan `./start.sh` di Terminal.
3. Browser otomatis membuka `http://127.0.0.1:8765`.

## Cara Publish ke GitHub Pages

Proyek ini sudah dilengkapi halaman publikasi di folder `docs/` beserta workflow otomatis `.github/workflows/deploy-pages.yml` yang membangun paket unduhan `savefrom-lokal.zip` secara otomatis di setiap push ke branch `main`.

1. Buat repositori publik baru di GitHub (misalnya `savefrom-lokal`).
2. Hubungkan dan push proyek ini:
   ```bash
   git remote add origin https://github.com/USERNAME/savefrom-lokal.git
   git push -u origin main
   ```
3. Buka **Settings → Pages** di repositori GitHub Anda, lalu pilih **Source: GitHub Actions** (atau **Deploy from a branch** → `main` / `/docs`).
4. Halaman unduh dan panduan akan langsung aktif di `https://USERNAME.github.io/savefrom-lokal/`.

## Pembaruan Mesin YouTube (`yt-dlp`)

Jika suatu saat YouTube memperbarui sistem pemutarnya dan unduhan mengalami kegagalan, jalankan **`update-ytdlp.bat`** (Windows) atau **`./update-ytdlp.sh`** (macOS/Linux).
