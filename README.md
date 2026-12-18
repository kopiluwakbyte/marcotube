# Marco Tube

Pengunduh video dan audio YouTube lokal untuk desktop (Windows, macOS, dan Linux), berjalan di `127.0.0.1:8765` memakai `yt-dlp`, `FFmpeg`, dan `FastAPI`.

## Fitur

- Mendukung tautan `youtube.com`, `youtu.be`, YouTube Shorts, YouTube Music, dan ID video 11 karakter.
- Video MP4 dari 144p hingga 2160p 60 fps (4K) dengan penggabungan video dan audio otomatis via `FFmpeg`.
- Ekstraksi audio MP3 (320, 192, dan 128 kbps) serta M4A asli.
- Antrean unduhan real-time (SSE), pembatalan unduhan, riwayat lokal, serta tombol buka folder langsung di File Explorer / Finder.

## Cara Menjalankan

### Windows
1. Pastikan Python 3 dan FFmpeg tersedia (`winget install Python.Python.3.12 Gyan.FFmpeg`).
2. Klik dua kali `start.bat` (atau jalankan `.\start.ps1`).
3. Browser otomatis membuka `http://127.0.0.1:8765`.

### macOS dan Linux
1. Pasang Python 3 dan FFmpeg (`brew install python ffmpeg` di macOS, atau `sudo apt install python3 python3-venv ffmpeg` di Ubuntu/Debian).
2. Jalankan `./start.sh` di Terminal.
3. Browser otomatis membuka `http://127.0.0.1:8765`.

## Pembaruan `yt-dlp`

Jika YouTube mengubah pemutarnya, jalankan `update-ytdlp.bat` (Windows) atau `./update-ytdlp.sh` (macOS/Linux).
