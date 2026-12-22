from __future__ import annotations

import asyncio
import base64
import json
import os
import re
import shutil
import tempfile
import threading
import time
import uuid
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Any
from urllib.parse import urlparse

import yt_dlp

BASE_DIR = Path(__file__).resolve().parent
DOWNLOAD_DIR = BASE_DIR / "downloads"
HISTORY_FILE = BASE_DIR / "history.json"
DOWNLOAD_DIR.mkdir(parents=True, exist_ok=True)

IS_CLOUD_MODE = os.environ.get("MARCOTUBE_CLOUD", "").strip().lower() in ("1", "true", "yes")
FILE_TTL_SECONDS = int(os.environ.get("MARCOTUBE_TTL_MINUTES", "60")) * 60
_COOKIES_PATH_CACHE: str | None = None


def resolve_cookiefile() -> str | None:
    global _COOKIES_PATH_CACHE
    if _COOKIES_PATH_CACHE and Path(_COOKIES_PATH_CACHE).is_file():
        return _COOKIES_PATH_CACHE

    cookie_file = os.environ.get("MARCOTUBE_COOKIEFILE", "").strip()
    if cookie_file and Path(cookie_file).is_file():
        _COOKIES_PATH_CACHE = cookie_file
        return _COOKIES_PATH_CACHE

    cookies_b64 = os.environ.get("MARCOTUBE_COOKIES_B64", "").strip()
    if cookies_b64:
        try:
            decoded = base64.b64decode(cookies_b64)
            target = Path(tempfile.gettempdir()) / "marcotube_cookies.txt"
            target.write_bytes(decoded)
            _COOKIES_PATH_CACHE = str(target)
            return _COOKIES_PATH_CACHE
        except Exception:
            return None
    return None

YOUTUBE_HOSTS = {
    "youtube.com",
    "www.youtube.com",
    "m.youtube.com",
    "music.youtube.com",
    "youtu.be",
    "www.youtu.be",
    "youtube-nocookie.com",
    "www.youtube-nocookie.com",
}

VIDEO_ID_RE = re.compile(r"^[A-Za-z0-9_-]{11}$")
INVALID_FILENAME_CHARS_RE = re.compile(r'[<>:"/\\|?*\x00-\x1f]+')


class DownloadCancelled(Exception):
    """Raised inside yt-dlp hooks when a user cancels an active job."""


def has_ffmpeg() -> bool:
    return bool(shutil.which("ffmpeg"))


def has_node() -> bool:
    return bool(shutil.which("node"))


def normalize_youtube_url(raw: str) -> str:
    value = (raw or "").strip()
    if not value:
        raise ValueError("Masukkan tautan video YouTube terlebih dahulu.")

    if VIDEO_ID_RE.match(value):
        return f"https://www.youtube.com/watch?v={value}"

    if not value.startswith(("http://", "https://")):
        value = "https://" + value

    parsed = urlparse(value)
    host = (parsed.hostname or "").lower()
    if host not in YOUTUBE_HOSTS:
        raise ValueError(
            "Tautan harus berasal dari YouTube (youtube.com, youtu.be, Shorts, atau YouTube Music)."
        )

    if parsed.scheme not in ("http", "https"):
        raise ValueError("Format tautan tidak valid.")

    return value


def sanitize_filename(name: str, max_len: int = 120) -> str:
    cleaned = INVALID_FILENAME_CHARS_RE.sub(" ", name or "video")
    cleaned = re.sub(r"\s+", " ", cleaned).strip().rstrip(".")
    if not cleaned:
        cleaned = "video"
    if len(cleaned) > max_len:
        cleaned = cleaned[:max_len].rstrip(" .")
    return cleaned


def unique_output_stem(directory: Path, stem: str, ext: str) -> Path:
    candidate = directory / f"{stem}.{ext}"
    if not candidate.exists():
        return directory / stem
    idx = 2
    while True:
        alt_stem = f"{stem} ({idx})"
        if not (directory / f"{alt_stem}.{ext}").exists():
            return directory / alt_stem
        idx += 1


def format_duration(seconds: int | float | None) -> str:
    if not seconds or seconds <= 0:
        return "0:00"
    total = int(seconds)
    h, rem = divmod(total, 3600)
    m, s = divmod(rem, 60)
    if h > 0:
        return f"{h}:{m:02d}:{s:02d}"
    return f"{m}:{s:02d}"


def format_bytes(size: int | float | None) -> str:
    if not size or size <= 0:
        return "Ukuran estimasi"
    units = ["B", "KB", "MB", "GB"]
    val = float(size)
    idx = 0
    while val >= 1024 and idx < len(units) - 1:
        val /= 1024.0
        idx += 1
    if idx >= 2:
        return f"{val:.1f} {units[idx]}"
    return f"{val:.0f} {units[idx]}"


def _base_ydl_opts() -> dict[str, Any]:
    opts: dict[str, Any] = {
        "quiet": True,
        "no_warnings": True,
        "noplaylist": True,
        "socket_timeout": 25,
        "retries": 3,
        "fragment_retries": 5,
    }
    if has_node():
        opts["js_runtimes"] = {"node": {}}
    cookiefile = resolve_cookiefile()
    if cookiefile:
        opts["cookiefile"] = cookiefile
    return opts


def _estimate_size(fmt: dict[str, Any], duration: float | None) -> int | None:
    sz = fmt.get("filesize") or fmt.get("filesize_approx")
    if sz and sz > 0:
        return int(sz)
    tbr = fmt.get("tbr") or fmt.get("vbr") or fmt.get("abr")
    if tbr and duration and duration > 0:
        return int((float(tbr) * 1000.0 / 8.0) * float(duration))
    return None


def _pick_best_m4a_audio(formats: list[dict[str, Any]]) -> dict[str, Any] | None:
    audio_streams = [
        f
        for f in formats
        if f.get("vcodec") == "none"
        and f.get("acodec") not in (None, "none")
        and f.get("format_id")
    ]
    if not audio_streams:
        return None

    def score(f: dict[str, Any]) -> tuple[int, int, int, int, int, float]:
        proto = f.get("protocol") or ""
        is_https = 1 if proto in ("https", "http") else 0
        ext = (f.get("ext") or "").lower()
        is_m4a = 1 if ext == "m4a" else 0
        acodec = (f.get("acodec") or "").lower()
        is_aac = 1 if acodec.startswith("mp4a") else 0
        fid = str(f.get("format_id") or "")
        not_drc = 1 if "-drc" not in fid else 0
        # Strongly prefer original audio over YouTube AI auto-dub / translated tracks
        lang_pref = int(f.get("language_preference") or 0)
        fnote = str(f.get("format_note") or "").lower()
        is_dub = 1 if ("dubbed" in fnote or "auto" in fnote and "dub" in fnote) else 0
        is_original = 1 if (lang_pref >= 10 or "original" in fnote) else (0 if is_dub else 1)
        abr = float(f.get("abr") or f.get("tbr") or 0)
        stereo_pref = 1 if 90 <= abr <= 260 else 0
        return (is_original, 1 - is_dub, is_https, is_m4a + is_aac, not_drc * 2 + stereo_pref, abr)

    return max(audio_streams, key=score)


def _resolution_label(height: int) -> str:
    if height >= 2160:
        return f"{height}p (4K)"
    if height >= 1440:
        return f"{height}p (2K)"
    if height >= 1080:
        return f"{height}p (Full HD)"
    if height >= 720:
        return f"{height}p (HD)"
    return f"{height}p"


def _codec_label(vcodec: str | None) -> str:
    vc = (vcodec or "").lower()
    if vc.startswith("avc1") or "h264" in vc:
        return "H.264"
    if vc.startswith("vp09") or vc.startswith("vp9"):
        return "VP9"
    if vc.startswith("av01"):
        return "AV1"
    return "MP4"


def inspect_video(raw_url: str) -> dict[str, Any]:
    url = normalize_youtube_url(raw_url)
    ffmpeg_ready = has_ffmpeg()

    opts = _base_ydl_opts()
    try:
        with yt_dlp.YoutubeDL(opts) as ydl:
            info = ydl.extract_info(url, download=False)
    except yt_dlp.utils.DownloadError as exc:
        msg = str(exc)
        if "Private video" in msg:
            raise ValueError("Video ini bersifat pribadi dan tidak dapat diakses.") from exc
        if "Video unavailable" in msg:
            raise ValueError("Video tidak tersedia atau telah dihapus.") from exc
        if "Sign in to confirm you're not a bot" in msg or "confirm you’re not a bot" in msg:
            raise ValueError(
                "YouTube meminta verifikasi bot pada IP server cloud ini. "
                "Tambahkan MARCOTUBE_COOKIES_B64 di server atau gunakan Cloudflare Tunnel dari PC lokal."
            ) from exc
        if "Sign in to confirm your age" in msg:
            raise ValueError("Video dibatasi usia dan memerlukan login YouTube.") from exc
        raise ValueError("Gagal mengambil info video. Pastikan tautan YouTube valid dan publik.") from exc

    if not info:
        raise ValueError("Informasi video tidak ditemukan.")

    if info.get("is_live"):
        raise ValueError("Siaran langsung (live stream) yang sedang berjalan belum didukung.")

    duration = info.get("duration") or 0
    formats = info.get("formats") or []
    best_audio = _pick_best_m4a_audio(formats)
    best_audio_id = str(best_audio["format_id"]) if best_audio else None
    best_audio_size = _estimate_size(best_audio, duration) if best_audio else 0

    # Group candidate video streams by height
    by_height: dict[int, list[dict[str, Any]]] = {}
    for f in formats:
        vcodec = f.get("vcodec")
        height = f.get("height")
        fid = f.get("format_id")
        if not fid or not height or not vcodec or vcodec == "none":
            continue
        if height < 144:
            continue
        has_audio = f.get("acodec") not in (None, "none")
        # If ffmpeg is unavailable, we can only offer progressive formats that already include audio
        if not ffmpeg_ready and not has_audio:
            continue
        by_height.setdefault(int(height), []).append(f)

    video_options: list[dict[str, Any]] = []
    for height in sorted(by_height.keys(), reverse=True):
        candidates = by_height[height]

        def rank_video(f: dict[str, Any]) -> tuple[int, int, int, int, float, float]:
            proto = f.get("protocol") or ""
            is_https = 1 if proto in ("https", "http") else 0
            ext = (f.get("ext") or "").lower()
            is_mp4 = 1 if ext == "mp4" else 0
            vc = (f.get("vcodec") or "").lower()
            has_audio = f.get("acodec") not in (None, "none")
            fps = float(f.get("fps") or 30)
            tbr = float(f.get("tbr") or f.get("vbr") or 0)

            # For <=360p, progressive MP4 with audio is fastest and needs no merge
            prog_bonus = 1 if (height <= 360 and has_audio and is_mp4) else 0

            # Codec preference: H.264 for <=1080p (universal compatibility), VP9/AV1 for 1440p+
            if height <= 1080:
                if vc.startswith("avc1"):
                    codec_rank = 3
                elif vc.startswith("vp09") or vc.startswith("vp9"):
                    codec_rank = 2
                elif vc.startswith("av01"):
                    codec_rank = 1
                else:
                    codec_rank = 0
            else:
                if vc.startswith("vp09") or vc.startswith("vp9"):
                    codec_rank = 3
                elif vc.startswith("av01"):
                    codec_rank = 2
                elif vc.startswith("avc1"):
                    codec_rank = 1
                else:
                    codec_rank = 0

            return (is_https, prog_bonus, codec_rank, is_mp4, fps, tbr)

        chosen = max(candidates, key=rank_video)
        fid = str(chosen["format_id"])
        has_audio = chosen.get("acodec") not in (None, "none")
        v_size = _estimate_size(chosen, duration)
        total_size = None
        if v_size:
            total_size = v_size + (0 if has_audio else (best_audio_size or 0))

        fps_val = chosen.get("fps")
        fps_int = int(round(float(fps_val))) if fps_val else 30

        if has_audio:
            yt_format = fid
        elif best_audio_id:
            yt_format = (
                f"{fid}+{best_audio_id}/"
                f"bestvideo[height<={height}][ext=mp4]+bestaudio[ext=m4a]/"
                f"bestvideo[height<={height}]+bestaudio/best[height<={height}]"
            )
        else:
            yt_format = f"bestvideo[height<={height}]+bestaudio/best[height<={height}]"

        video_options.append(
            {
                "id": f"video_{height}",
                "kind": "video",
                "height": height,
                "label": _resolution_label(height),
                "short_label": f"MP4 {height}p",
                "ext": "mp4",
                "fps": fps_int,
                "codec": _codec_label(chosen.get("vcodec")),
                "size_bytes": total_size,
                "size_text": format_bytes(total_size),
                "needs_merge": not has_audio,
                "yt_format": yt_format,
            }
        )

    # Audio options
    audio_options: list[dict[str, Any]] = []
    if ffmpeg_ready:
        for bitrate, desc in [
            ("320", "Kualitas tertinggi"),
            ("192", "Standar musik"),
            ("128", "Ukuran hemat"),
        ]:
            est = int((int(bitrate) * 1000 / 8) * duration) if duration else None
            audio_options.append(
                {
                    "id": f"audio_mp3_{bitrate}",
                    "kind": "audio",
                    "ext": "mp3",
                    "bitrate": bitrate,
                    "label": f"MP3 {bitrate} kbps",
                    "short_label": f"MP3 {bitrate}k",
                    "note": desc,
                    "size_bytes": est,
                    "size_text": f"~{format_bytes(est)}" if est else "Ukuran estimasi",
                    "yt_format": best_audio_id or "bestaudio/best",
                }
            )

    audio_options.append(
        {
            "id": "audio_m4a",
            "kind": "audio",
            "ext": "m4a",
            "bitrate": str(int(round(float(best_audio.get("abr") or 128)))) if best_audio else "128",
            "label": "M4A (Audio asli)",
            "short_label": "M4A Asli",
            "note": "Tanpa konversi ulang",
            "size_bytes": best_audio_size or None,
            "size_text": format_bytes(best_audio_size),
            "yt_format": f"{best_audio_id}/bestaudio[ext=m4a]/bestaudio" if best_audio_id else "bestaudio[ext=m4a]/bestaudio",
        }
    )

    # Pick recommended default (1080p if available, else 720p, else top video)
    recommended_id = None
    for target_h in (1080, 720):
        match = next((v for v in video_options if v["height"] == target_h), None)
        if match:
            recommended_id = match["id"]
            break
    if not recommended_id and video_options:
        recommended_id = video_options[0]["id"]

    # Choose crisp 16:9 thumbnail
    thumbnail = info.get("thumbnail") or ""
    vid_id = info.get("id") or ""
    if vid_id and not thumbnail:
        thumbnail = f"https://i.ytimg.com/vi/{vid_id}/hqdefault.jpg"

    return {
        "id": vid_id,
        "url": info.get("webpage_url") or url,
        "title": info.get("title") or "Video YouTube",
        "uploader": info.get("uploader") or info.get("channel") or "YouTube",
        "channel_url": info.get("channel_url") or info.get("uploader_url") or "",
        "duration": duration,
        "duration_text": format_duration(duration),
        "view_count": info.get("view_count"),
        "upload_date": info.get("upload_date") or "",
        "thumbnail": thumbnail,
        "ffmpeg_available": ffmpeg_ready,
        "recommended_id": recommended_id,
        "video_formats": video_options,
        "audio_formats": audio_options,
    }


@dataclass
class DownloadJob:
    job_id: str
    url: str
    title: str
    thumbnail: str
    kind: str  # "video" | "audio"
    quality_label: str
    ext: str
    yt_format: str
    bitrate: str | None = None
    client_id: str = ""
    status: str = "queued"  # queued | downloading | processing | completed | failed | cancelled
    phase: str = "Menyiapkan download..."
    progress: float = 0.0
    speed: str = ""
    eta: str = ""
    downloaded_bytes: int = 0
    total_bytes: int = 0
    filename: str = ""
    filepath: str = ""
    file_size: int = 0
    error: str = ""
    created_at: float = field(default_factory=time.time)
    completed_at: float | None = None

    def to_public_dict(self) -> dict[str, Any]:
        d = asdict(self)
        d.pop("yt_format", None)
        d.pop("filepath", None)
        d.pop("client_id", None)
        d["file_exists"] = bool(self.filepath and Path(self.filepath).is_file())
        d["file_size_text"] = format_bytes(self.file_size) if self.file_size else ""
        return d


class DownloadManager:
    def __init__(self) -> None:
        self._lock = threading.RLock()
        self._jobs: dict[str, DownloadJob] = {}
        self._cancel_events: dict[str, threading.Event] = {}
        self._subscribers: dict[str, list[tuple[asyncio.AbstractEventLoop, asyncio.Queue]]] = {}
        self._load_history()

    def _load_history(self) -> None:
        if IS_CLOUD_MODE or not HISTORY_FILE.is_file():
            return
        try:
            raw = json.loads(HISTORY_FILE.read_text(encoding="utf-8"))
        except Exception:
            return
        if not isinstance(raw, list):
            return
        for item in raw:
            if not isinstance(item, dict) or not item.get("job_id"):
                continue
            try:
                job = DownloadJob(
                    job_id=item["job_id"],
                    url=item.get("url", ""),
                    title=item.get("title", "Video YouTube"),
                    thumbnail=item.get("thumbnail", ""),
                    kind=item.get("kind", "video"),
                    quality_label=item.get("quality_label", "MP4"),
                    ext=item.get("ext", "mp4"),
                    yt_format="",
                    bitrate=item.get("bitrate"),
                    status=item.get("status", "completed"),
                    phase=item.get("phase", "Selesai"),
                    progress=float(item.get("progress", 100.0)),
                    filename=item.get("filename", ""),
                    filepath=item.get("filepath", ""),
                    file_size=int(item.get("file_size", 0)),
                    error=item.get("error", ""),
                    created_at=float(item.get("created_at", time.time())),
                    completed_at=item.get("completed_at"),
                )
                # Keep history entries whose files still exist or were recent
                if job.status in ("queued", "downloading", "processing"):
                    job.status = "failed"
                    job.phase = "Terhenti saat server ditutup"
                self._jobs[job.job_id] = job
            except Exception:
                continue

    def _save_history(self) -> None:
        if IS_CLOUD_MODE:
            return
        with self._lock:
            records = []
            for job in sorted(self._jobs.values(), key=lambda j: j.created_at, reverse=True)[:50]:
                if job.status == "completed":
                    rec = asdict(job)
                    rec.pop("yt_format", None)
                    records.append(rec)
            try:
                HISTORY_FILE.write_text(
                    json.dumps(records, ensure_ascii=False, indent=2), encoding="utf-8"
                )
            except Exception:
                pass

    def subscribe(self, job_id: str, loop: asyncio.AbstractEventLoop) -> asyncio.Queue:
        queue: asyncio.Queue = asyncio.Queue(maxsize=100)
        with self._lock:
            self._subscribers.setdefault(job_id, []).append((loop, queue))
        return queue

    def unsubscribe(self, job_id: str, queue: asyncio.Queue) -> None:
        with self._lock:
            subs = self._subscribers.get(job_id, [])
            self._subscribers[job_id] = [(lp, q) for (lp, q) in subs if q is not queue]
            if not self._subscribers[job_id]:
                self._subscribers.pop(job_id, None)

    def _notify(self, job: DownloadJob) -> None:
        payload = job.to_public_dict()
        with self._lock:
            subs = list(self._subscribers.get(job.job_id, []))
        for loop, queue in subs:
            def _put(q: asyncio.Queue = queue, data: dict[str, Any] = payload) -> None:
                try:
                    if q.full():
                        q.get_nowait()
                    q.put_nowait(data)
                except Exception:
                    pass

            try:
                loop.call_soon_threadsafe(_put)
            except RuntimeError:
                pass

    def _cleanup_expired_cloud_files(self) -> None:
        if not IS_CLOUD_MODE or FILE_TTL_SECONDS <= 0:
            return
        now = time.time()
        with self._lock:
            expired_ids = [
                jid
                for jid, j in self._jobs.items()
                if j.status in ("completed", "failed", "cancelled")
                and (now - (j.completed_at or j.created_at)) > FILE_TTL_SECONDS
            ]
            for jid in expired_ids:
                job = self._jobs.pop(jid, None)
                self._cancel_events.pop(jid, None)
                if job and job.filepath:
                    p = Path(job.filepath).resolve()
                    if DOWNLOAD_DIR.resolve() in p.parents and p.is_file():
                        try:
                            p.unlink()
                        except OSError:
                            pass

    def list_jobs(self, client_id: str | None = None) -> list[dict[str, Any]]:
        self._cleanup_expired_cloud_files()
        with self._lock:
            jobs = sorted(self._jobs.values(), key=lambda j: j.created_at, reverse=True)
            if IS_CLOUD_MODE:
                if not client_id:
                    return []
                jobs = [j for j in jobs if j.client_id == client_id]
            return [j.to_public_dict() for j in jobs]

    def get_job(self, job_id: str, client_id: str | None = None) -> DownloadJob | None:
        with self._lock:
            job = self._jobs.get(job_id)
            if not job:
                return None
            if IS_CLOUD_MODE and client_id is not None and job.client_id and job.client_id != client_id:
                return None
            return job

    def start_download(
        self,
        raw_url: str,
        title: str,
        thumbnail: str,
        kind: str,
        quality_label: str,
        ext: str,
        yt_format: str,
        bitrate: str | None = None,
        client_id: str = "",
    ) -> dict[str, Any]:
        self._cleanup_expired_cloud_files()
        url = normalize_youtube_url(raw_url)
        job_id = uuid.uuid4().hex[:12]

        clean_ext = "mp3" if (kind == "audio" and ext == "mp3") else ("m4a" if kind == "audio" else "mp4")
        job = DownloadJob(
            job_id=job_id,
            url=url,
            title=title or "Video YouTube",
            thumbnail=thumbnail or "",
            kind=kind,
            quality_label=quality_label or clean_ext.upper(),
            ext=clean_ext,
            yt_format=yt_format or ("bestaudio/best" if kind == "audio" else "bestvideo+bestaudio/best"),
            bitrate=bitrate,
            client_id=client_id,
        )
        cancel_event = threading.Event()
        with self._lock:
            self._jobs[job_id] = job
            self._cancel_events[job_id] = cancel_event

        thread = threading.Thread(
            target=self._run_job, args=(job, cancel_event), daemon=True, name=f"dl-{job_id}"
        )
        thread.start()
        return job.to_public_dict()

    def cancel_or_delete(
        self, job_id: str, delete_file: bool = False, client_id: str | None = None
    ) -> bool:
        with self._lock:
            job = self._jobs.get(job_id)
            if not job:
                return False
            if IS_CLOUD_MODE and client_id is not None and job.client_id and job.client_id != client_id:
                return False
            if IS_CLOUD_MODE:
                delete_file = True
            ev = self._cancel_events.get(job_id)
            if job.status in ("queued", "downloading", "processing") and ev:
                ev.set()
                job.status = "cancelled"
                job.phase = "Dibatalkan"
                self._notify(job)
                return True

            if delete_file and job.filepath:
                p = Path(job.filepath).resolve()
                if DOWNLOAD_DIR.resolve() in p.parents and p.is_file():
                    try:
                        p.unlink()
                    except OSError:
                        pass

            self._jobs.pop(job_id, None)
            self._cancel_events.pop(job_id, None)
        self._save_history()
        return True

    def _run_job(self, job: DownloadJob, cancel_event: threading.Event) -> None:
        last_emit = 0.0
        final_paths: list[str] = []
        stream_index = 0
        seen_filenames: set[str] = set()

        safe_title = sanitize_filename(job.title)
        tag = sanitize_filename(job.quality_label, max_len=32)
        base_stem = unique_output_stem(DOWNLOAD_DIR, f"{safe_title} [{tag}]", job.ext)
        outtmpl = f"{base_stem}.%(ext)s"

        def progress_hook(d: dict[str, Any]) -> None:
            nonlocal last_emit, stream_index
            if cancel_event.is_set():
                raise DownloadCancelled("Dibatalkan oleh pengguna")

            status = d.get("status")
            fname = d.get("filename") or ""
            if fname and fname not in seen_filenames:
                seen_filenames.add(fname)
                stream_index = len(seen_filenames)

            if status == "downloading":
                total = d.get("total_bytes") or d.get("total_bytes_estimate") or 0
                downloaded = d.get("downloaded_bytes") or 0
                raw_pct = (downloaded / total * 100.0) if total > 0 else 0.0
                speed_val = d.get("speed")
                eta_val = d.get("eta")

                now = time.monotonic()
                if now - last_emit < 0.15 and raw_pct < 99.5:
                    return
                last_emit = now

                job.status = "downloading"
                is_merge_video = job.kind == "video" and "+" in job.yt_format
                if job.kind == "audio":
                    job.phase = "Download audio..."
                    display_pct = raw_pct * 0.92 if job.ext == "mp3" else raw_pct * 0.98
                elif is_merge_video and stream_index <= 1:
                    job.phase = "Download video..."
                    display_pct = raw_pct * 0.85
                elif is_merge_video:
                    job.phase = "Download trek audio..."
                    display_pct = 85.0 + raw_pct * 0.12
                else:
                    job.phase = "Download video..."
                    display_pct = raw_pct * 0.98

                job.progress = round(min(max(display_pct, job.progress), 99.0), 1)
                job.downloaded_bytes = int(downloaded)
                job.total_bytes = int(total)
                job.speed = f"{format_bytes(speed_val)}/s" if speed_val else ""
                job.eta = f"{int(eta_val)} dtk" if isinstance(eta_val, (int, float)) and eta_val >= 0 else ""
                self._notify(job)

            elif status == "finished":
                if fname:
                    final_paths.append(fname)
                is_merge_video = job.kind == "video" and "+" in job.yt_format
                if is_merge_video and stream_index <= 1:
                    job.status = "downloading"
                    job.progress = max(job.progress, 85.0)
                    job.phase = "Menyiapkan trek audio..."
                else:
                    job.status = "processing"
                    job.progress = max(job.progress, 97.5)
                    job.speed = ""
                    job.eta = ""
                    if job.kind == "audio" and job.ext == "mp3":
                        job.phase = "Mengonversi audio ke MP3..."
                    elif job.kind == "video":
                        job.phase = "Menggabungkan video & audio..."
                    else:
                        job.phase = "Menyelesaikan file..."
                self._notify(job)

        def postprocessor_hook(d: dict[str, Any]) -> None:
            if cancel_event.is_set():
                raise DownloadCancelled("Dibatalkan oleh pengguna")
            if d.get("status") == "finished":
                info_dict = d.get("info_dict") or {}
                fp = info_dict.get("filepath")
                if fp:
                    final_paths.append(fp)

        opts = _base_ydl_opts()
        opts.update(
            {
                "format": job.yt_format,
                "outtmpl": outtmpl,
                "progress_hooks": [progress_hook],
                "postprocessor_hooks": [postprocessor_hook],
                "overwrites": True,
                "windowsfilenames": True,
            }
        )

        if job.kind == "video" and has_ffmpeg():
            opts["merge_output_format"] = "mp4"
        elif job.kind == "audio" and job.ext == "mp3" and has_ffmpeg():
            opts["postprocessors"] = [
                {
                    "key": "FFmpegExtractAudio",
                    "preferredcodec": "mp3",
                    "preferredquality": job.bitrate or "192",
                }
            ]
        elif job.kind == "audio" and job.ext == "m4a" and has_ffmpeg():
            opts["postprocessors"] = [
                {
                    "key": "FFmpegExtractAudio",
                    "preferredcodec": "m4a",
                }
            ]

        try:
            job.status = "downloading"
            job.phase = "Menghubungkan ke YouTube..."
            self._notify(job)

            with yt_dlp.YoutubeDL(opts) as ydl:
                info = ydl.extract_info(job.url, download=True)
                # Resolve final file cleanly
                resolved: Path | None = None
                for candidate in reversed(final_paths):
                    p = Path(candidate)
                    if p.is_file():
                        resolved = p
                        break
                if not resolved:
                    expected = Path(f"{base_stem}.{job.ext}")
                    if expected.is_file():
                        resolved = expected
                if not resolved and info:
                    prep = Path(ydl.prepare_filename(info))
                    alt = prep.with_suffix(f".{job.ext}")
                    if alt.is_file():
                        resolved = alt
                    elif prep.is_file():
                        resolved = prep

            if cancel_event.is_set():
                raise DownloadCancelled("Dibatalkan oleh pengguna")

            if not resolved or not resolved.is_file():
                raise RuntimeError("File hasil download tidak ditemukan setelah proses selesai.")

            job.status = "completed"
            job.phase = "Selesai"
            job.progress = 100.0
            job.speed = ""
            job.eta = ""
            job.filepath = str(resolved.resolve())
            job.filename = resolved.name
            job.file_size = resolved.stat().st_size
            job.completed_at = time.time()
            self._save_history()
            self._notify(job)

        except DownloadCancelled:
            job.status = "cancelled"
            job.phase = "Dibatalkan"
            job.speed = ""
            job.eta = ""
            self._cleanup_partial_files(base_stem)
            self._notify(job)

        except Exception as exc:
            if cancel_event.is_set():
                job.status = "cancelled"
                job.phase = "Dibatalkan"
            else:
                job.status = "failed"
                job.phase = "Gagal download"
                job.error = str(exc).splitlines()[0][:240]
            job.speed = ""
            job.eta = ""
            self._cleanup_partial_files(base_stem)
            self._notify(job)

    @staticmethod
    def _cleanup_partial_files(base_stem: Path) -> None:
        parent = base_stem.parent
        prefix = base_stem.name
        try:
            for p in parent.iterdir():
                if p.name.startswith(prefix) and (
                    p.suffix in (".part", ".ytdl", ".temp") or ".f" in p.name
                ):
                    try:
                        p.unlink()
                    except OSError:
                        pass
        except OSError:
            pass


manager = DownloadManager()
