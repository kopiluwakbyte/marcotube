@echo off
title Perbarui yt-dlp - Marco Tube
cd /d "%~dp0"

if not exist ".venv\Scripts\python.exe" (
    echo Virtual environment belum ada. Jalankan start.bat terlebih dahulu.
    pause
    exit /b 1
)

echo Memperbarui yt-dlp ke versi terbaru...
".venv\Scripts\python.exe" -m pip install --upgrade "yt-dlp[default]"
echo.
echo Selesai. Jalankan start.bat untuk membuka Marco Tube.
pause
