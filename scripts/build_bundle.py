from __future__ import annotations

import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT_ZIP = ROOT / "docs" / "savefrom-lokal.zip"

INCLUDE_FILES = [
    "app.py",
    "downloader.py",
    "requirements.txt",
    "README.md",
    "start.bat",
    "start.ps1",
    "start.sh",
    "update-ytdlp.bat",
    "update-ytdlp.sh",
    "static/index.html",
    "static/styles.css",
    "static/app.js",
]


def build_bundle() -> Path:
    OUT_ZIP.parent.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(OUT_ZIP, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=9) as zf:
        for rel in INCLUDE_FILES:
            src = ROOT / rel
            if not src.is_file():
                raise FileNotFoundError(f"Missing required bundle file: {rel}")
            arcname = f"savefrom-lokal/{rel}"
            info = zipfile.ZipInfo(arcname)
            info.compress_type = zipfile.ZIP_DEFLATED
            # Preserve executable permission bit for .sh scripts on macOS/Linux
            if rel.endswith(".sh"):
                info.external_attr = 0o755 << 16
            else:
                info.external_attr = 0o644 << 16
            zf.writestr(info, src.read_bytes())
    return OUT_ZIP


if __name__ == "__main__":
    out = build_bundle()
    size_kb = out.stat().st_size / 1024.0
    print(f"Created {out} ({size_kb:.1f} KB)")
