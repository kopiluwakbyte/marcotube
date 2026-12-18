from __future__ import annotations

import asyncio
import inspect
import json
import os
import subprocess
import sys
from pathlib import Path
from typing import Any
from urllib.parse import quote

import yt_dlp
from fastapi import FastAPI, Header, HTTPException, Query, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, HTMLResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from downloader import (
    BASE_DIR,
    DOWNLOAD_DIR,
    IS_CLOUD_MODE,
    has_ffmpeg,
    has_node,
    inspect_video,
    manager,
)

STATIC_DIR = BASE_DIR / "static"

app = FastAPI(title="Marco Tube — Download Video YouTube Lokal", version="1.1.0")

raw_origins = os.environ.get("MARCOTUBE_ALLOWED_ORIGINS", "*").strip()
allowed_origins = [o.strip() for o in raw_origins.split(",") if o.strip()] or ["*"]

cors_kwargs: dict[str, Any] = {
    "allow_origins": allowed_origins,
    "allow_credentials": False,
    "allow_methods": ["GET", "POST", "DELETE", "OPTIONS"],
    "allow_headers": ["*"],
    "expose_headers": ["Content-Disposition"],
}
if "allow_private_network" in inspect.signature(CORSMiddleware.__init__).parameters:
    cors_kwargs["allow_private_network"] = True

app.add_middleware(CORSMiddleware, **cors_kwargs)


@app.middleware("http")
async def private_network_access_middleware(request: Request, call_next):
    response = await call_next(request)
    if (
        request.headers.get("access-control-request-private-network") == "true"
        and "access-control-allow-private-network" not in response.headers
    ):
        response.headers["Access-Control-Allow-Private-Network"] = "true"
    return response


app.mount("/static", StaticFiles(directory=str(STATIC_DIR)), name="static")


def can_open_local_folder() -> bool:
    if IS_CLOUD_MODE:
        return False
    if sys.platform.startswith("win") or sys.platform == "darwin":
        return True
    return bool(os.environ.get("DISPLAY") or os.environ.get("WAYLAND_DISPLAY"))


class InspectRequest(BaseModel):
    url: str = Field(..., min_length=3, max_length=2048)


class DownloadRequest(BaseModel):
    url: str = Field(..., min_length=3, max_length=2048)
    title: str = Field(default="Video YouTube", max_length=300)
    thumbnail: str = Field(default="", max_length=1024)
    kind: str = Field(default="video", pattern="^(video|audio)$")
    quality_label: str = Field(default="MP4", max_length=64)
    ext: str = Field(default="mp4", pattern="^(mp4|mp3|m4a)$")
    yt_format: str = Field(default="", max_length=300, pattern=r"^[A-Za-z0-9_+/\[\]<=.,\-]*$")
    bitrate: str | None = Field(default=None, max_length=16)


class OpenFolderRequest(BaseModel):
    job_id: str | None = None


@app.get("/", response_class=HTMLResponse)
async def index() -> HTMLResponse:
    html_path = STATIC_DIR / "index.html"
    return HTMLResponse(content=html_path.read_text(encoding="utf-8"))


@app.get("/styles.css")
async def root_styles() -> FileResponse:
    return FileResponse(str(STATIC_DIR / "styles.css"), media_type="text/css")


@app.get("/app.js")
async def root_app_js() -> FileResponse:
    return FileResponse(str(STATIC_DIR / "app.js"), media_type="application/javascript")


@app.get("/config.js")
async def root_config_js() -> FileResponse:
    return FileResponse(str(STATIC_DIR / "config.js"), media_type="application/javascript")


@app.get("/favicon.svg")
async def root_favicon() -> FileResponse:
    return FileResponse(str(STATIC_DIR / "favicon.svg"), media_type="image/svg+xml")


@app.get("/api/health")
async def health() -> dict[str, Any]:
    return {
        "status": "ok",
        "yt_dlp_version": yt_dlp.version.__version__,
        "ffmpeg_available": has_ffmpeg(),
        "node_available": has_node(),
        "cloud_mode": IS_CLOUD_MODE,
        "can_open_folder": can_open_local_folder(),
        "download_dir": "" if IS_CLOUD_MODE else str(DOWNLOAD_DIR.resolve()),
    }


@app.post("/api/inspect")
async def api_inspect(req: InspectRequest) -> dict[str, Any]:
    try:
        result = await asyncio.to_thread(inspect_video, req.url)
        return result
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(
            status_code=500, detail=f"Terjadi kesalahan saat membaca video: {exc}"
        ) from exc


@app.get("/api/downloads")
async def api_list_downloads(
    x_marco_client: str | None = Header(default=None),
) -> dict[str, Any]:
    return {
        "download_dir": "" if IS_CLOUD_MODE else str(DOWNLOAD_DIR.resolve()),
        "items": manager.list_jobs(client_id=x_marco_client),
    }


@app.post("/api/downloads")
async def api_start_download(
    req: DownloadRequest,
    x_marco_client: str | None = Header(default=None),
) -> dict[str, Any]:
    try:
        job = manager.start_download(
            raw_url=req.url,
            title=req.title,
            thumbnail=req.thumbnail,
            kind=req.kind,
            quality_label=req.quality_label,
            ext=req.ext,
            yt_format=req.yt_format,
            bitrate=req.bitrate,
            client_id=x_marco_client or "",
        )
        return job
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.get("/api/downloads/{job_id}")
async def api_get_download(
    job_id: str,
    x_marco_client: str | None = Header(default=None),
) -> dict[str, Any]:
    job = manager.get_job(job_id, client_id=x_marco_client)
    if not job:
        raise HTTPException(status_code=404, detail="Download tidak ditemukan.")
    return job.to_public_dict()


@app.get("/api/downloads/{job_id}/events")
async def api_download_events(
    job_id: str,
    client_id: str | None = Query(default=None),
) -> StreamingResponse:
    job = manager.get_job(job_id, client_id=client_id)
    if not job:
        raise HTTPException(status_code=404, detail="Download tidak ditemukan.")

    loop = asyncio.get_running_loop()
    queue = manager.subscribe(job_id, loop)

    async def event_stream():
        try:
            current = job.to_public_dict()
            yield f"data: {json.dumps(current, ensure_ascii=False)}\n\n"
            if current["status"] in ("completed", "failed", "cancelled"):
                return

            while True:
                try:
                    data = await asyncio.wait_for(queue.get(), timeout=15.0)
                    yield f"data: {json.dumps(data, ensure_ascii=False)}\n\n"
                    if data.get("status") in ("completed", "failed", "cancelled"):
                        break
                except asyncio.TimeoutError:
                    yield ": keepalive\n\n"
                    latest = manager.get_job(job_id, client_id=client_id)
                    if not latest or latest.status in ("completed", "failed", "cancelled"):
                        if latest:
                            yield f"data: {json.dumps(latest.to_public_dict(), ensure_ascii=False)}\n\n"
                        break
        finally:
            manager.unsubscribe(job_id, queue)

    return StreamingResponse(
        event_stream(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )


@app.get("/api/downloads/{job_id}/file")
async def api_download_file(
    job_id: str,
    client_id: str | None = Query(default=None),
) -> FileResponse:
    job = manager.get_job(job_id, client_id=client_id)
    if not job or job.status != "completed" or not job.filepath:
        raise HTTPException(status_code=404, detail="File belum tersedia.")

    target = Path(job.filepath).resolve()
    if DOWNLOAD_DIR.resolve() not in target.parents or not target.is_file():
        raise HTTPException(status_code=404, detail="File tidak ditemukan di folder download.")

    media_types = {
        ".mp4": "video/mp4",
        ".mp3": "audio/mpeg",
        ".m4a": "audio/mp4",
    }
    media_type = media_types.get(target.suffix.lower(), "application/octet-stream")
    ascii_fallback = target.name.encode("ascii", "ignore").decode("ascii") or f"download{target.suffix}"
    encoded_name = quote(target.name)

    return FileResponse(
        path=str(target),
        media_type=media_type,
        headers={
            "Content-Disposition": f"attachment; filename=\"{ascii_fallback}\"; filename*=UTF-8''{encoded_name}"
        },
    )


@app.delete("/api/downloads/{job_id}")
async def api_delete_download(
    job_id: str,
    delete_file: bool = Query(default=False),
    x_marco_client: str | None = Header(default=None),
) -> dict[str, Any]:
    ok = manager.cancel_or_delete(job_id, delete_file=delete_file, client_id=x_marco_client)
    if not ok:
        raise HTTPException(status_code=404, detail="Download tidak ditemukan.")
    return {"ok": True}


@app.post("/api/open-folder")
async def api_open_folder(req: OpenFolderRequest) -> dict[str, Any]:
    if not can_open_local_folder():
        raise HTTPException(
            status_code=400,
            detail="Buka folder hanya tersedia saat server berjalan lokal di komputer Anda.",
        )

    target_dir = DOWNLOAD_DIR.resolve()
    target_file: Path | None = None

    if req.job_id:
        job = manager.get_job(req.job_id)
        if job and job.filepath:
            p = Path(job.filepath).resolve()
            if target_dir in p.parents and p.is_file():
                target_file = p

    try:
        if sys.platform.startswith("win"):
            if target_file:
                subprocess.Popen(["explorer", "/select,", str(target_file)])
            else:
                os.startfile(str(target_dir))  # type: ignore[attr-defined]
        elif sys.platform == "darwin":
            if target_file:
                subprocess.Popen(["open", "-R", str(target_file)])
            else:
                subprocess.Popen(["open", str(target_dir)])
        else:
            subprocess.Popen(["xdg-open", str(target_dir)])
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"Gagal membuka folder: {exc}") from exc

    return {"ok": True, "path": str(target_file or target_dir)}


if __name__ == "__main__":
    import uvicorn

    port = int(os.environ.get("PORT", "8765"))
    host = "0.0.0.0" if IS_CLOUD_MODE else os.environ.get("HOST", "127.0.0.1")
    uvicorn.run("app:app", host=host, port=port, reload=False)
