"""Package the Marco Tube Chrome Extension (Manifest V3) into a shareable .zip file."""
from __future__ import annotations

import shutil
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
EXT_DIR = ROOT / "chrome-extension"
OUT_ZIP = ROOT / "docs" / "marco-tube-chrome-extension.zip"

ALLOWED_FILES = [
    "manifest.json",
    "rules.json",
    "background.js",
    "mp4-muxer.js",
    "offscreen.html",
    "offscreen.js",
    "social-observer.js",
    "content.js",
    "content.css",
    "popup.html",
    "popup.css",
    "popup.js",
    "README.md",
    "icons/icon16.png",
    "icons/icon32.png",
    "icons/icon48.png",
    "icons/icon128.png",
]


def main() -> None:
    OUT_ZIP.parent.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(OUT_ZIP, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=9) as zf:
        for rel in ALLOWED_FILES:
            src = EXT_DIR / rel
            if not src.is_file():
                raise FileNotFoundError(f"Missing extension file: {src}")
            # Place manifest.json directly at the zip root so Windows "Extract All..."
            # creates a single folder ready for Chrome "Load unpacked" without double-nesting.
            zf.write(src, rel)

    with zipfile.ZipFile(OUT_ZIP, "r") as zf:
        bad = zf.testzip()
        if bad is not None:
            raise RuntimeError(f"Corrupt zip entry: {bad}")
        count = len(zf.namelist())

    size_kb = OUT_ZIP.stat().st_size / 1024
    print(f"Created {OUT_ZIP} ({size_kb:.1f} KB, {count} files)")

    downloads_dir = Path.home() / "Downloads"
    if downloads_dir.is_dir():
        dst = downloads_dir / OUT_ZIP.name
        shutil.copy2(OUT_ZIP, dst)
        print(f"Copied to {dst}")


if __name__ == "__main__":
    main()
