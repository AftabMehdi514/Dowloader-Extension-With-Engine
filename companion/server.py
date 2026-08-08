#!/usr/bin/env python3
"""DownloaderApp companion engine — yt-dlp on 127.0.0.1:17865.

Cache/temp under F:\\Cache\\DownloaderExt (wipeable).
Final files land in the user Downloads folder.
Never uses --cookies-from-browser (Chrome hang). Cookies come from the extension.
"""

from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
import sys
import threading
import time
import traceback
import uuid
import webbrowser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any
from urllib.parse import unquote, urlparse

HOST = "127.0.0.1"
PORT = 17865
ENGINE_VERSION = "4.0.0"
CACHE_ROOT = Path(r"F:\Cache\DownloaderExt")
COOKIES_DIR = CACHE_ROOT / "cookies"
TEMP_DIR = CACHE_ROOT / "temp"
LOGS_DIR = CACHE_ROOT / "logs"
READY_DIR = CACHE_ROOT / "ready"
LOCK_FILE = CACHE_ROOT / "engine.lock"
PID_FILE = CACHE_ROOT / "engine.pid"

DOWNLOADS_DIR = Path(os.environ.get("USERPROFILE", str(Path.home()))) / "Downloads"

_lock = threading.RLock()
_info_jobs: dict[str, dict[str, Any]] = {}
_dl_jobs: dict[str, dict[str, Any]] = {}
_yt_dlp: str | None = None
_ffmpeg: str | None = None


def log(msg: str) -> None:
    line = f"[{time.strftime('%Y-%m-%d %H:%M:%S')}] {msg}"
    print(line, flush=True)
    try:
        LOGS_DIR.mkdir(parents=True, exist_ok=True)
        with open(LOGS_DIR / "engine.log", "a", encoding="utf-8") as f:
            f.write(line + "\n")
    except Exception:
        pass


def ensure_dirs() -> None:
    for d in (CACHE_ROOT, COOKIES_DIR, TEMP_DIR, LOGS_DIR, READY_DIR, DOWNLOADS_DIR):
        d.mkdir(parents=True, exist_ok=True)


def which(cmd: str) -> str | None:
    p = shutil.which(cmd)
    if p:
        return p
    # Common Windows locations
    candidates = []
    if cmd.lower() in ("yt-dlp", "yt-dlp.exe"):
        candidates += [
            Path(sys.executable).parent / "Scripts" / "yt-dlp.exe",
            Path(os.environ.get("LOCALAPPDATA", ""))
            / "Programs"
            / "Python"
            / "Python312"
            / "Scripts"
            / "yt-dlp.exe",
        ]
    if cmd.lower() in ("ffmpeg", "ffmpeg.exe"):
        winget = Path(os.environ.get("LOCALAPPDATA", "")) / "Microsoft" / "WinGet" / "Packages"
        if winget.exists():
            for hit in winget.rglob("ffmpeg.exe"):
                candidates.append(hit)
                break
    for c in candidates:
        try:
            if c and Path(c).is_file():
                return str(c)
        except Exception:
            pass
    return None


def resolve_tools() -> None:
    global _yt_dlp, _ffmpeg
    _yt_dlp = which("yt-dlp") or which("yt-dlp.exe")
    _ffmpeg = which("ffmpeg") or which("ffmpeg.exe")
    if not _yt_dlp:
        # last resort: python -m yt_dlp
        try:
            r = subprocess.run(
                [sys.executable, "-m", "yt_dlp", "--version"],
                capture_output=True,
                text=True,
                timeout=20,
            )
            if r.returncode == 0:
                _yt_dlp = "python-module"
        except Exception:
            pass


def yt_cmd_base() -> list[str]:
    if _yt_dlp == "python-module":
        return [sys.executable, "-m", "yt_dlp"]
    if not _yt_dlp:
        raise RuntimeError("yt-dlp not found. Install: python -m pip install -U yt-dlp")
    return [_yt_dlp]


def human_size(n: int | float | None) -> str:
    if n is None:
        return "—"
    try:
        n = float(n)
    except Exception:
        return "—"
    if n <= 0:
        return "—"
    units = ["B", "KB", "MB", "GB", "TB"]
    i = 0
    while n >= 1024 and i < len(units) - 1:
        n /= 1024
        i += 1
    if i == 0:
        return f"{int(n)} {units[i]}"
    return f"{n:.1f} {units[i]}"


def estimate_size(fmt: dict, duration: float | None) -> int | None:
    for key in ("filesize", "filesize_approx"):
        v = fmt.get(key)
        if isinstance(v, (int, float)) and v > 0:
            return int(v)
    tbr = fmt.get("tbr") or fmt.get("vbr") or fmt.get("abr")
    if tbr and duration and duration > 0:
        try:
            return int(float(tbr) * 1000 / 8 * float(duration))
        except Exception:
            return None
    return None


def write_cookies(cookies: str | None, job_key: str) -> Path | None:
    if not cookies or not str(cookies).strip():
        return None
    path = COOKIES_DIR / f"{job_key}.txt"
    path.write_text(str(cookies), encoding="utf-8")
    return path


def safe_filename(name: str, ext: str | None = None) -> str:
    name = (name or "video").strip()
    name = re.sub(r'[<>:"/\\|?*\x00-\x1f]', "_", name)
    name = re.sub(r"\s+", " ", name).strip(" .")
    if not name:
        name = "video"
    name = name[:180]
    if ext:
        ext = ext.lstrip(".")
        if not name.lower().endswith("." + ext.lower()):
            name = f"{name}.{ext}"
    return name


def unique_dest(folder: Path, filename: str) -> Path:
    dest = folder / filename
    if not dest.exists():
        return dest
    stem = dest.stem
    suffix = dest.suffix
    for i in range(1, 9999):
        cand = folder / f"{stem} ({i}){suffix}"
        if not cand.exists():
            return cand
    return folder / f"{stem}_{uuid.uuid4().hex[:6]}{suffix}"


def build_format_list(info: dict) -> list[dict[str, Any]]:
    duration = info.get("duration")
    try:
        duration = float(duration) if duration is not None else None
    except Exception:
        duration = None

    raw = info.get("formats") or []
    videos: list[dict[str, Any]] = []
    audios: list[dict[str, Any]] = []
    seen: set[str] = set()

    for f in raw:
        if not isinstance(f, dict):
            continue
        fid = str(f.get("format_id") or "")
        if not fid or fid in seen:
            continue
        vcodec = (f.get("vcodec") or "none").lower()
        acodec = (f.get("acodec") or "none").lower()
        ext = (f.get("ext") or "mp4").lower()
        height = f.get("height") or 0
        try:
            height = int(height or 0)
        except Exception:
            height = 0
        width = f.get("width") or 0
        try:
            width = int(width or 0)
        except Exception:
            width = 0
        size = estimate_size(f, duration)
        note = (f.get("format_note") or "").strip()
        fps = f.get("fps")

        # Skip storyboards / images
        if ext in ("mhtml", "html", "jpg", "png", "webp") or "storyboard" in note.lower():
            continue

        has_v = vcodec not in ("none", "")
        has_a = acodec not in ("none", "")

        if has_v:
            # Prefer progressive or video-only that can merge; skip tiny preview-like
            if height and height < 144 and (size or 0) and size < 200_000:
                continue
            kind = "video"
            label_bits = [ext.upper()]
            if height:
                label_bits.append(f"{height}p")
            elif note:
                label_bits.append(note)
            if has_a:
                label_bits.append("· video+audio")
            else:
                label_bits.append("· video")
            if fps and float(fps or 0) >= 50:
                label_bits.append(f"{int(float(fps))}fps")
            # For video-only, pair hint with bestaudio in format_id for download
            download_id = fid if has_a else f"{fid}+bestaudio/best"
            item = {
                "formatId": download_id,
                "rawFormatId": fid,
                "label": " ".join(label_bits),
                "filesize": size,
                "filesizeText": human_size(size),
                "kind": kind,
                "hd": height >= 720,
                "height": height,
                "width": width,
                "ext": ext,
                "hasAudio": has_a,
            }
            videos.append(item)
            seen.add(fid)
        elif has_a:
            abr = f.get("abr") or f.get("tbr")
            try:
                abr_i = int(float(abr)) if abr else 0
            except Exception:
                abr_i = 0
            label = f"{ext.upper()} audio"
            if abr_i:
                label += f" · {abr_i} kbps"
            elif note:
                label += f" · {note}"
            item = {
                "formatId": fid,
                "rawFormatId": fid,
                "label": label,
                "filesize": size,
                "filesizeText": human_size(size),
                "kind": "audio",
                "hd": False,
                "height": 0,
                "width": 0,
                "ext": ext,
                "hasAudio": True,
                "abr": abr_i,
            }
            audios.append(item)
            seen.add(fid)

    # Deduplicate video by height+ext preferring larger size / with audio
    def vkey(v: dict) -> tuple:
        return (v.get("height") or 0, v.get("ext"), v.get("hasAudio"))

    best_v: dict[tuple, dict] = {}
    for v in videos:
        k = (v.get("height") or 0, v.get("ext"))
        prev = best_v.get(k)
        if not prev:
            best_v[k] = v
            continue
        # Prefer has audio, then larger size
        score = (1 if v.get("hasAudio") else 0, v.get("filesize") or 0)
        pscore = (1 if prev.get("hasAudio") else 0, prev.get("filesize") or 0)
        if score > pscore:
            best_v[k] = v
    videos = sorted(best_v.values(), key=lambda x: (x.get("height") or 0, x.get("filesize") or 0), reverse=True)

    # Keep top audio by abr/size
    audios.sort(key=lambda x: (x.get("abr") or 0, x.get("filesize") or 0), reverse=True)
    # Cap lists for UI
    videos = videos[:18]
    audios = audios[:10]
    return videos + audios


def pick_auto_format(max_height: Any) -> str:
    if max_height in ("best", "max", None) or str(max_height).lower() in ("best", "max"):
        return "bv*+ba/b"
    try:
        h = int(max_height)
    except Exception:
        h = 1080
    # Equal or less than h; prefer mp4 merge, fall back broadly
    return (
        f"bv*[height<=?{h}][ext=mp4]+ba[ext=m4a]/"
        f"bv*[height<=?{h}]+ba/"
        f"b[height<=?{h}]/"
        f"bv*[height<=?{h}]/"
        f"bv*+ba/b"
    )


def run_ytdlp(args: list[str], timeout: int | None = None) -> subprocess.CompletedProcess:
    cmd = yt_cmd_base() + args
    log("exec: " + " ".join(cmd[:12]) + (" ..." if len(cmd) > 12 else ""))
    return subprocess.run(
        cmd,
        capture_output=True,
        text=True,
        timeout=timeout,
        encoding="utf-8",
        errors="replace",
        creationflags=subprocess.CREATE_NO_WINDOW if sys.platform == "win32" else 0,
    )


def fetch_info(url: str, cookie_path: Path | None) -> dict[str, Any]:
    args = [
        "--no-playlist",
        "--no-warnings",
        "--skip-download",
        "-J",
        "--no-call-home",
        "--socket-timeout",
        "30",
        "--retries",
        "3",
    ]
    if _ffmpeg:
        args += ["--ffmpeg-location", str(Path(_ffmpeg).parent)]
    if cookie_path and cookie_path.is_file():
        args += ["--cookies", str(cookie_path)]
    args.append(url)

    # Attempt 1 with cookies, attempt 2 without if cookie fail
    attempts = [args]
    if cookie_path:
        args2 = [a for a in args if a != str(cookie_path) and a != "--cookies"]
        # rebuild clean without cookies
        args2 = [
            "--no-playlist",
            "--no-warnings",
            "--skip-download",
            "-J",
            "--no-call-home",
            "--socket-timeout",
            "30",
            "--retries",
            "3",
        ]
        if _ffmpeg:
            args2 += ["--ffmpeg-location", str(Path(_ffmpeg).parent)]
        args2.append(url)
        attempts.append(args2)

    last_err = "Unknown error"
    for i, a in enumerate(attempts):
        try:
            r = run_ytdlp(a, timeout=120)
        except subprocess.TimeoutExpired:
            last_err = "Format fetch timed out (120s)"
            continue
        except Exception as e:
            last_err = str(e)
            continue
        if r.returncode != 0:
            err = (r.stderr or r.stdout or "yt-dlp failed").strip()
            last_err = err.splitlines()[-1] if err else "yt-dlp failed"
            # retry without cookies on auth-ish failures
            if i == 0 and cookie_path:
                continue
            raise RuntimeError(last_err[:500])
        text = (r.stdout or "").strip()
        if not text:
            last_err = "Empty info from yt-dlp"
            continue
        try:
            data = json.loads(text)
        except json.JSONDecodeError:
            # Sometimes multiple JSON lines (playlists) — take last object
            lines = [ln for ln in text.splitlines() if ln.strip().startswith("{")]
            if not lines:
                last_err = "Could not parse format JSON"
                continue
            data = json.loads(lines[-1])
        if data.get("_type") == "playlist" and data.get("entries"):
            # First entry
            entry = next((e for e in data["entries"] if e), None)
            if entry:
                data = entry
        formats = build_format_list(data)
        return {
            "title": data.get("title") or data.get("fulltitle") or "Video",
            "webpage_url": data.get("webpage_url") or url,
            "duration": data.get("duration"),
            "thumbnail": data.get("thumbnail"),
            "formats": formats,
            "extractor": data.get("extractor"),
        }
    raise RuntimeError(last_err[:500])


def start_info_job(url: str, cookies: str | None) -> str:
    job_id = uuid.uuid4().hex[:12]
    with _lock:
        _info_jobs[job_id] = {
            "ok": True,
            "status": "loading",
            "message": "Fetching formats…",
            "url": url,
            "formats": [],
            "title": None,
            "error": None,
            "startedAt": time.time(),
        }

    def worker() -> None:
        cookie_path = write_cookies(cookies, f"info_{job_id}")
        try:
            data = fetch_info(url, cookie_path)
            with _lock:
                job = _info_jobs.get(job_id)
                if not job:
                    return
                job.update(
                    {
                        "status": "done",
                        "ok": True,
                        "title": data["title"],
                        "formats": data["formats"],
                        "message": f"{len(data['formats'])} formats",
                        "thumbnail": data.get("thumbnail"),
                        "extractor": data.get("extractor"),
                    }
                )
            log(f"info {job_id} done: {len(data['formats'])} formats — {data['title'][:80]}")
        except Exception as e:
            err = str(e)
            with _lock:
                job = _info_jobs.get(job_id)
                if job:
                    job.update({"status": "error", "ok": False, "error": err, "message": err})
            log(f"info {job_id} error: {err}")

    threading.Thread(target=worker, daemon=True, name=f"info-{job_id}").start()
    return job_id


PROGRESS_RE = re.compile(
    r"\[download\]\s+(?P<pct>\d+(?:\.\d+)?)%.*?ETA\s+(?P<eta>\S+)",
    re.I,
)
DEST_RE = re.compile(r"\[download\]\s+Destination:\s+(?P<path>.+)", re.I)
MERGED_RE = re.compile(r"\[(?:Merger|ExtractAudio|Fixup.*)\]\s+.*?(?P<path>[A-Za-z]:\\.+?\.\w+)", re.I)
ALREADY_RE = re.compile(r"has already been downloaded", re.I)


def start_download_job(payload: dict[str, Any]) -> str:
    job_id = uuid.uuid4().hex[:12]
    url = payload.get("url") or ""
    if not url:
        raise ValueError("Missing url")
    mode = (payload.get("mode") or "auto").lower()
    format_id = payload.get("formatId") or "auto"
    format_ids = payload.get("formatIds") or []
    if isinstance(format_ids, str):
        format_ids = [format_ids]
    max_height = payload.get("maxHeight", 1080)
    title = payload.get("title") or "Video"
    cookies = payload.get("cookies")

    with _lock:
        _dl_jobs[job_id] = {
            "ok": True,
            "status": "queued",
            "progress": 0,
            "message": "Queued…",
            "filename": None,
            "path": None,
            "title": title,
            "url": url,
            "error": None,
            "startedAt": time.time(),
            "filesizeText": None,
        }

    def worker() -> None:
        cookie_path = write_cookies(cookies, f"dl_{job_id}")
        work = TEMP_DIR / job_id
        work.mkdir(parents=True, exist_ok=True)
        out_tmpl = str(work / "%(title).180B [%(id)s].%(ext)s")

        # Build list of format specs to download sequentially
        specs: list[str] = []
        if format_ids:
            specs = [str(x) for x in format_ids if x]
        elif mode == "audio":
            if format_id and format_id not in ("auto", "audio", "best", ""):
                specs = [str(format_id)]
            else:
                specs = ["bestaudio/best"]
        elif format_id in ("bestaudio/best", "audio"):
            specs = ["bestaudio/best"]
        elif mode in ("auto", "best") or format_id in ("auto", "best", None, ""):
            if mode == "best" or max_height in ("best", "max"):
                specs = ["bv*+ba/b"]
            else:
                specs = [pick_auto_format(max_height)]
        else:
            specs = [str(format_id)]

        delivered: list[Path] = []
        try:
            with _lock:
                j = _dl_jobs[job_id]
                j["status"] = "downloading"
                j["message"] = "Starting download…"
                j["progress"] = 1

            for idx, spec in enumerate(specs):
                label = f"({idx + 1}/{len(specs)}) " if len(specs) > 1 else ""
                with _lock:
                    _dl_jobs[job_id]["message"] = f"{label}Downloading…"
                    _dl_jobs[job_id]["progress"] = max(2, int(100 * idx / max(1, len(specs))))

                args = [
                    "--no-playlist",
                    "--no-warnings",
                    "--newline",
                    "--no-call-home",
                    "--socket-timeout",
                    "30",
                    "--retries",
                    "5",
                    "--fragment-retries",
                    "5",
                    "-f",
                    spec,
                    "-o",
                    out_tmpl,
                    "--no-mtime",
                    "--restrict-filenames",
                ]
                # Prefer mp4/m4a containers when merging
                if "+" in spec or "bv" in spec:
                    args += ["--merge-output-format", "mp4"]
                # Only force MP3 extract for generic best-audio; keep original for chosen audio ids
                if mode == "audio" and spec in ("bestaudio/best", "bestaudio", "ba"):
                    args += ["-x", "--audio-format", "mp3", "--audio-quality", "0"]
                elif spec == "bestaudio/best":
                    args += ["-x", "--audio-format", "mp3", "--audio-quality", "0"]
                if _ffmpeg:
                    args += ["--ffmpeg-location", str(Path(_ffmpeg).parent)]
                if cookie_path and cookie_path.is_file():
                    args += ["--cookies", str(cookie_path)]
                args.append(url)

                # Fallback formats if primary fails
                fallbacks = [args]
                if cookie_path:
                    # without cookies
                    a2 = [x for x in args if x != "--cookies" and x != str(cookie_path)]
                    fallbacks.append(a2)
                # looser format
                if spec != "b":
                    a3 = list(args)
                    try:
                        fi = a3.index("-f")
                        a3[fi + 1] = "b"
                    except ValueError:
                        pass
                    fallbacks.append(a3)

                ok = False
                last_err = "Download failed"
                produced: Path | None = None

                for attempt_i, a in enumerate(fallbacks):
                    try:
                        produced = run_download_stream(job_id, a, work, label)
                        if produced and produced.is_file() and produced.stat().st_size > 0:
                            ok = True
                            break
                        last_err = "No output file produced"
                    except Exception as e:
                        last_err = str(e)
                        log(f"dl {job_id} attempt {attempt_i + 1} failed: {last_err}")
                        continue

                if not ok or not produced:
                    raise RuntimeError(last_err[:500])

                # Deliver to Downloads
                dest = unique_dest(DOWNLOADS_DIR, safe_filename(produced.name))
                shutil.move(str(produced), str(dest))
                delivered.append(dest)
                log(f"dl {job_id} delivered: {dest}")

            final = delivered[-1]
            with _lock:
                j = _dl_jobs[job_id]
                j["status"] = "done"
                j["progress"] = 100
                j["filename"] = final.name
                j["path"] = str(final)
                j["filesizeText"] = human_size(final.stat().st_size)
                if len(delivered) > 1:
                    j["message"] = f"Saved {len(delivered)} files to Downloads"
                    j["files"] = [str(p) for p in delivered]
                else:
                    j["message"] = f"Saved to Downloads · {j['filesizeText']}"
            # cleanup work dir
            try:
                shutil.rmtree(work, ignore_errors=True)
            except Exception:
                pass
        except Exception as e:
            err = str(e)
            with _lock:
                j = _dl_jobs.get(job_id)
                if j:
                    j["status"] = "error"
                    j["error"] = err
                    j["message"] = err
                    j["ok"] = False
            log(f"dl {job_id} error: {err}\n{traceback.format_exc()}")

    threading.Thread(target=worker, daemon=True, name=f"dl-{job_id}").start()
    return job_id


def run_download_stream(job_id: str, args: list[str], work: Path, label: str) -> Path | None:
    cmd = yt_cmd_base() + args
    log("dl exec: " + " ".join(cmd[:14]) + (" ..." if len(cmd) > 14 else ""))
    creation = subprocess.CREATE_NO_WINDOW if sys.platform == "win32" else 0
    proc = subprocess.Popen(
        cmd,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
        encoding="utf-8",
        errors="replace",
        creationflags=creation,
        bufsize=1,
    )
    last_path: Path | None = None
    err_lines: list[str] = []
    assert proc.stdout is not None
    for line in proc.stdout:
        line = line.rstrip()
        if not line:
            continue
        m = PROGRESS_RE.search(line)
        if m:
            pct = float(m.group("pct"))
            eta = m.group("eta")
            with _lock:
                j = _dl_jobs.get(job_id)
                if j and j["status"] == "downloading":
                    # scale within current file
                    j["progress"] = min(99, max(j.get("progress") or 0, pct))
                    j["message"] = f"{label}{pct:.1f}% · ETA {eta}"
            continue
        dm = DEST_RE.search(line)
        if dm:
            last_path = Path(dm.group("path").strip())
            continue
        mm = MERGED_RE.search(line)
        if mm:
            last_path = Path(mm.group("path").strip())
            continue
        if "ERROR:" in line or "error" in line.lower():
            err_lines.append(line)
        # keep recent log
        if len(err_lines) > 40:
            err_lines = err_lines[-40:]

    code = proc.wait(timeout=10)
    # Find newest file in work dir as fallback
    candidates = [p for p in work.rglob("*") if p.is_file() and p.suffix.lower() not in (".part", ".ytdl", ".tmp")]
    candidates.sort(key=lambda p: p.stat().st_mtime, reverse=True)
    if last_path and last_path.is_file():
        out = last_path
    elif candidates:
        out = candidates[0]
    else:
        out = None

    if code != 0 and not (out and out.is_file()):
        msg = err_lines[-1] if err_lines else f"yt-dlp exit {code}"
        raise RuntimeError(msg[:500])
    if not out or not out.is_file():
        raise RuntimeError("Download finished but no file found")
    if out.stat().st_size < 1024 and out.suffix.lower() == ".mp4":
        # suspicious tiny file — still return but warn via message
        with _lock:
            j = _dl_jobs.get(job_id)
            if j:
                j["message"] = f"Warning: tiny file ({human_size(out.stat().st_size)})"
    return out


def open_downloads_folder() -> None:
    DOWNLOADS_DIR.mkdir(parents=True, exist_ok=True)
    if sys.platform == "win32":
        os.startfile(str(DOWNLOADS_DIR))  # type: ignore[attr-defined]
    else:
        webbrowser.open(DOWNLOADS_DIR.as_uri())


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt: str, *args: Any) -> None:
        # quieter access log; still keep errors
        if args and str(args[1]).startswith("4"):
            log("http " + (fmt % args))

    def _cors(self) -> None:
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")

    def _json(self, code: int, obj: dict[str, Any]) -> None:
        body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self._cors()
        self.end_headers()
        self.wfile.write(body)

    def do_OPTIONS(self) -> None:  # noqa: N802
        self.send_response(204)
        self._cors()
        self.end_headers()

    def _read_json(self) -> dict[str, Any]:
        n = int(self.headers.get("Content-Length") or 0)
        if n <= 0:
            return {}
        raw = self.rfile.read(n)
        try:
            return json.loads(raw.decode("utf-8"))
        except Exception:
            return {}

    def do_GET(self) -> None:  # noqa: N802
        parsed = urlparse(self.path)
        path = unquote(parsed.path)

        if path == "/health":
            ytv = None
            try:
                if _yt_dlp == "python-module":
                    r = subprocess.run(
                        [sys.executable, "-m", "yt_dlp", "--version"],
                        capture_output=True,
                        text=True,
                        timeout=15,
                        creationflags=subprocess.CREATE_NO_WINDOW if sys.platform == "win32" else 0,
                    )
                    ytv = (r.stdout or "").strip()
                elif _yt_dlp:
                    r = subprocess.run(
                        [_yt_dlp, "--version"],
                        capture_output=True,
                        text=True,
                        timeout=15,
                        creationflags=subprocess.CREATE_NO_WINDOW if sys.platform == "win32" else 0,
                    )
                    ytv = (r.stdout or "").strip()
            except Exception as e:
                ytv = f"error: {e}"
            self._json(
                200,
                {
                    "ok": True,
                    "version": ENGINE_VERSION,
                    "ytDlp": ytv,
                    "ytDlpPath": _yt_dlp,
                    "ffmpeg": bool(_ffmpeg),
                    "ffmpegPath": _ffmpeg,
                    "downloadsDir": str(DOWNLOADS_DIR),
                    "cacheDir": str(CACHE_ROOT),
                    "port": PORT,
                    "pid": os.getpid(),
                },
            )
            return

        if path.startswith("/info-job/"):
            job_id = path.split("/info-job/", 1)[1].strip("/")
            with _lock:
                job = _info_jobs.get(job_id)
            if not job:
                self._json(404, {"ok": False, "status": "error", "error": "Info job not found"})
                return
            self._json(200, dict(job))
            return

        if path.startswith("/job/"):
            job_id = path.split("/job/", 1)[1].strip("/")
            with _lock:
                job = _dl_jobs.get(job_id)
            if not job:
                self._json(404, {"ok": False, "status": "error", "error": "Job not found", "message": "Job not found"})
                return
            self._json(200, dict(job))
            return

        if path == "/jobs":
            with _lock:
                jobs = list(_dl_jobs.values())
            self._json(200, {"ok": True, "jobs": jobs})
            return

        self._json(404, {"ok": False, "error": f"Unknown path {path}"})

    def do_POST(self) -> None:  # noqa: N802
        parsed = urlparse(self.path)
        path = unquote(parsed.path)
        body = self._read_json()

        try:
            if path == "/info/start":
                url = (body.get("url") or "").strip()
                if not url:
                    self._json(400, {"ok": False, "error": "Missing url"})
                    return
                job_id = start_info_job(url, body.get("cookies"))
                self._json(200, {"ok": True, "infoJobId": job_id})
                return

            if path == "/download":
                job_id = start_download_job(body)
                with _lock:
                    fmt = body.get("formatId") or "auto"
                self._json(200, {"ok": True, "jobId": job_id, "formatId": fmt})
                return

            if path == "/open-folder":
                open_downloads_folder()
                self._json(200, {"ok": True, "downloadsDir": str(DOWNLOADS_DIR)})
                return

            if path == "/shutdown":
                self._json(200, {"ok": True, "message": "Shutting down"})
                threading.Thread(target=lambda: (time.sleep(0.3), os._exit(0)), daemon=True).start()
                return

            self._json(404, {"ok": False, "error": f"Unknown path {path}"})
        except Exception as e:
            log(f"POST {path} error: {e}")
            self._json(500, {"ok": False, "error": str(e)})


def claim_port_or_exit() -> None:
    """Ensure only one healthy engine owns the port."""
    ensure_dirs()
    # If something already answers /health with our API, tell user
    try:
        import urllib.request

        with urllib.request.urlopen(f"http://{HOST}:{PORT}/health", timeout=1.5) as resp:
            data = json.loads(resp.read().decode("utf-8"))
            if data.get("ok"):
                print(
                    f"Engine already online (pid={data.get('pid')}, v={data.get('version')}) on port {PORT}.",
                    flush=True,
                )
                print("Using the existing instance. Close that window to restart.", flush=True)
                sys.exit(0)
    except Exception:
        pass

    # Stale listener? try to free port on Windows
    if sys.platform == "win32":
        try:
            r = subprocess.run(
                ["netstat", "-ano"],
                capture_output=True,
                text=True,
                timeout=10,
                creationflags=subprocess.CREATE_NO_WINDOW,
            )
            for line in (r.stdout or "").splitlines():
                if f":{PORT}" in line and "LISTENING" in line:
                    parts = line.split()
                    pid = parts[-1]
                    if pid.isdigit() and int(pid) != os.getpid():
                        log(f"Killing stale process on port {PORT}: pid={pid}")
                        subprocess.run(
                            ["taskkill", "/F", "/PID", pid],
                            capture_output=True,
                            creationflags=subprocess.CREATE_NO_WINDOW,
                        )
                        time.sleep(0.5)
        except Exception as e:
            log(f"port cleanup: {e}")


def main() -> None:
    ensure_dirs()
    resolve_tools()
    claim_port_or_exit()

    if not _yt_dlp:
        print("FATAL: yt-dlp not found. Run: python -m pip install -U yt-dlp", flush=True)
        sys.exit(1)

    PID_FILE.write_text(str(os.getpid()), encoding="utf-8")
    LOCK_FILE.write_text(json.dumps({"pid": os.getpid(), "version": ENGINE_VERSION, "port": PORT}), encoding="utf-8")

    log(f"DownloaderApp engine v{ENGINE_VERSION}")
    log(f"yt-dlp: {_yt_dlp}")
    log(f"ffmpeg: {_ffmpeg or 'MISSING — merges may fail for adaptive streams'}")
    log(f"cache: {CACHE_ROOT}")
    log(f"downloads: {DOWNLOADS_DIR}")
    log(f"listening http://{HOST}:{PORT}")

    server = ThreadingHTTPServer((HOST, PORT), Handler)
    server.daemon_threads = True
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        log("shutdown")
    finally:
        try:
            PID_FILE.unlink(missing_ok=True)
            LOCK_FILE.unlink(missing_ok=True)
        except Exception:
            pass


if __name__ == "__main__":
    main()
