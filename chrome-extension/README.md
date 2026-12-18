# Marco Tube — Ekstensi Chrome (Manifest V3)

Ekstensi Chrome untuk download video YouTube langsung dari browser dengan dua mode otomatis:

1. **Mode Browser langsung (tanpa server):** melewati CORS menggunakan `host_permissions` dan `chrome.downloads`, membaca stream langsung dari tab YouTube yang sedang dibuka.
2. **Mode Server Marco Tube (4K 60fps & MP3 320 kbps):** otomatis terhubung ke `http://127.0.0.1:8765` (atau URL server Render / Cloudflare Tunnel Anda lewat tombol **Server** di popup) untuk resolusi penuh MP4 hingga 2160p dan ekstraksi MP3 320 kbps.

Ekstensi juga menambahkan tombol **Download** Marco Tube langsung di bawah pemutar video YouTube (`youtube.com/watch?v=...`).

## Cara Pasang di Chrome / Edge / Brave

1. Buka `chrome://extensions` di browser Anda.
2. Aktifkan **Developer mode** di pojok kanan atas.
3. Klik **Load unpacked** dan pilih folder `chrome-extension` ini.
4. Sematkan ikon **Marco Tube** dari menu ekstensi, lalu buka video YouTube apa saja.
