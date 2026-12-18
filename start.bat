@echo off
title Marco Tube - Pengunduh Video YouTube Lokal
cd /d "%~dp0"

where python >nul 2>&1
if errorlevel 1 (
    echo [Error] Python belum terpasang di komputer Anda.
    echo Pasang Python terlebih dahulu melalui:
    echo   winget install Python.Python.3.12 Gyan.FFmpeg
    echo atau unduh dari https://www.python.org/downloads/
    echo.
    pause
    exit /b 1
)

if not exist ".venv\Scripts\python.exe" (
    echo Menyiapkan lingkungan Python Marco Tube untuk pertama kali...
    python -m venv .venv
    if errorlevel 1 (
        echo Gagal membuat virtual environment Python.
        pause
        exit /b 1
    )
    ".venv\Scripts\python.exe" -m pip install --upgrade pip
    ".venv\Scripts\python.exe" -m pip install -r requirements.txt
)

echo.
echo Menjalankan Marco Tube di http://127.0.0.1:8765
echo Tutup jendela ini untuk menghentikan server.
echo.

start "" /b cmd /c "timeout /t 2 /nobreak >nul & start http://127.0.0.1:8765"
".venv\Scripts\python.exe" -m uvicorn app:app --host 127.0.0.1 --port 8765
pause
