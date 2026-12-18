"""Sync unified Marco Tube frontend files from static/ to docs/ for GitHub Pages."""
from __future__ import annotations

import shutil
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
STATIC_DIR = ROOT / "static"
DOCS_DIR = ROOT / "docs"

SYNC_FILES = ("index.html", "styles.css", "app.js", "favicon.svg")


def main() -> None:
    DOCS_DIR.mkdir(parents=True, exist_ok=True)
    for name in SYNC_FILES:
        src = STATIC_DIR / name
        dst = DOCS_DIR / name
        if src.is_file():
            shutil.copy2(src, dst)

    # Create docs/config.js only if missing, so permanent backend URL edits are preserved
    docs_cfg = DOCS_DIR / "config.js"
    if not docs_cfg.is_file():
        shutil.copy2(STATIC_DIR / "config.js", docs_cfg)

    nojekyll = DOCS_DIR / ".nojekyll"
    if not nojekyll.exists():
        nojekyll.write_text("", encoding="utf-8")

    print(f"Synced {', '.join(SYNC_FILES)} -> {DOCS_DIR}")


if __name__ == "__main__":
    main()
