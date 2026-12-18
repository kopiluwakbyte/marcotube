$ErrorActionPreference = "Stop"
Set-Location $PSScriptRoot

$venvPython = Join-Path $PSScriptRoot ".venv\Scripts\python.exe"
if (-not (Test-Path $venvPython)) {
    Write-Host "Menyiapkan lingkungan Python Marco Tube..."
    python -m venv .venv
    & $venvPython -m pip install --upgrade pip
    & $venvPython -m pip install -r requirements.txt
}

Write-Host "Menjalankan Marco Tube di http://127.0.0.1:8765" -ForegroundColor Magenta
Start-Job -ScriptBlock {
    Start-Sleep -Seconds 2
    Start-Process "http://127.0.0.1:8765"
} | Out-Null

& $venvPython -m uvicorn app:app --host 127.0.0.1 --port 8765
