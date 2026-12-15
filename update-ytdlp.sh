#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"

if [ ! -x ".venv/bin/python" ]; then
  echo "Virtual environment belum ada. Jalankan ./start.sh terlebih dahulu."
  exit 1
fi

echo "Memperbarui yt-dlp ke versi terbaru..."
.venv/bin/python -m pip install --upgrade "yt-dlp[default]"
echo "Selesai."
