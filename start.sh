#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"

if ! command -v python3 >/dev/null 2>&1; then
  echo "[Error] python3 belum terpasang. Pasang Python 3 terlebih dahulu."
  exit 1
fi

if [ ! -x ".venv/bin/python" ]; then
  echo "Menyiapkan lingkungan Python Marco Tube untuk pertama kali..."
  python3 -m venv .venv
  .venv/bin/python -m pip install --upgrade pip
  .venv/bin/python -m pip install -r requirements.txt
fi

echo ""
echo "Menjalankan Marco Tube di http://127.0.0.1:8765"
echo "Tekan Ctrl+C untuk menghentikan server."
echo ""

(
  sleep 2
  if command -v open >/dev/null 2>&1; then
    open "http://127.0.0.1:8765"
  elif command -v xdg-open >/dev/null 2>&1; then
    xdg-open "http://127.0.0.1:8765"
  fi
) &

exec .venv/bin/python -m uvicorn app:app --host 127.0.0.1 --port 8765
