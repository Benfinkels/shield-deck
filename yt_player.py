"""Native YouTube PiP Engine with Switchable Tablet / Focusrite PC Audio Sync.

Resolves direct hardware-decodable H.264 (avc1) + AAC (mp4a) YouTube streams via yt-dlp,
proxies them with bounded HTTP 206 byte-range requests (instant scrub, 0% video transcode CPU),
and provides a sample-accurate sounddevice PCM player on Hyperion for zero-cable Focusrite
headphone playback synced to the Shield Tablet's <video> element over the 15Hz WebSocket.
"""
from __future__ import annotations

from collections import deque
import os
import re
import secrets
import shutil
import subprocess
import threading
import time
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any, Callable, Iterator

import numpy as np
import sounddevice as sd

try:
    import yt_dlp
except ImportError:  # pragma: no cover
    yt_dlp = None  # type: ignore[assignment]

_YT_ID_RE = re.compile(
    r"(?:youtube\.com/(?:watch\?[^\s]*v=|shorts/|embed/|live/)|youtu\.be/)([A-Za-z0-9_-]{11})"
)
_RANGE_RE = re.compile(r"^bytes=(\d+)-(\d*)$")

SAMPLE_RATE = 44100
CHANNELS = 2
BLOCKSIZE = 2048
FRAME_BYTES = BLOCKSIZE * CHANNELS * 4


def extract_yt_id(text: str) -> str | None:
    if not text:
        return None
    s = text.strip()
    if re.fullmatch(r"[A-Za-z0-9_-]{11}", s):
        return s
    m = _YT_ID_RE.search(s)
    return m.group(1) if m else None


def _find_ffmpeg() -> str:
    found = shutil.which("ffmpeg")
    if found:
        return found
    # Fallback to common WinGet install path when started from Scheduled Task with minimal PATH
    local = Path(os.environ.get("LOCALAPPDATA", ""))
    winget_root = local / "Microsoft" / "WinGet" / "Packages"
    if winget_root.exists():
        for exe in winget_root.rglob("ffmpeg.exe"):
            return str(exe)
    return "ffmpeg"


class PCAudioPlayer:
    """Sample-accurate Hyperion PC audio player (ffmpeg -> sounddevice -> Focusrite).

    Uses an O(1) deque of fixed-size float32 numpy blocks, high-latency Focusrite-safe
    buffering, and a lock-free cached gain so the real-time PortAudio callback never
    allocates dicts or contends with AudioBridge locks.
    """

    def __init__(self, gain_provider: Callable[[], float]) -> None:
        self._gain_provider = gain_provider
        self._lock = threading.Lock()
        self._proc: subprocess.Popen | None = None
        self._stream: sd.OutputStream | None = None
        self._reader_thread: threading.Thread | None = None
        self._gain_thread: threading.Thread | None = None
        self._gen = 0
        self._blocks: deque[np.ndarray] = deque()
        self._cached_gain: float = 0.8
        self._audio_url = ""
        self._headers: dict[str, str] = {}
        self._start_pos = 0.0
        self._samples_played = 0
        self._stream_latency = 0.08
        self._playing = False
        self._paused = False
        self._buffering = False
        self._eof = False
        self._ffmpeg = _find_ffmpeg()

    def _refresh_gain_loop(self, gen: int) -> None:
        while True:
            with self._lock:
                if gen != self._gen or not self._playing:
                    return
            try:
                self._cached_gain = float(self._gain_provider())
            except Exception:
                pass
            time.sleep(0.06)

    def _ensure_stream(self) -> None:
        if self._stream is not None and self._stream.active:
            return
        self._close_stream()
        self._stream = sd.OutputStream(
            samplerate=SAMPLE_RATE,
            channels=CHANNELS,
            dtype="float32",
            blocksize=BLOCKSIZE,
            latency="high",
            callback=self._callback,
        )
        self._stream.start()
        try:
            self._stream_latency = float(self._stream.latency or 0.08)
        except Exception:
            self._stream_latency = 0.08

    def _close_stream(self) -> None:
        if self._stream is not None:
            try:
                self._stream.stop()
                self._stream.close()
            except Exception:
                pass
            self._stream = None

    def _kill_proc(self) -> None:
        proc = self._proc
        self._proc = None
        if proc is not None:
            try:
                proc.terminate()
                proc.wait(timeout=0.6)
            except Exception:
                try:
                    proc.kill()
                except Exception:
                    pass

    def _callback(self, outdata: np.ndarray, frames: int, _time_info: Any, _status: Any) -> None:
        block: np.ndarray | None = None
        with self._lock:
            if not self._playing or self._paused or self._buffering:
                outdata.fill(0.0)
                return
            if self._blocks:
                block = self._blocks.popleft()
                self._samples_played += len(block)
            else:
                if self._eof:
                    self._playing = False
                else:
                    # Brief network stall: re-enter micro-prebuffer cleanly instead of clicking every frame
                    self._buffering = True
                outdata.fill(0.0)
                return

        gain = self._cached_gain
        n = len(block)
        if n == frames:
            np.multiply(block, gain, out=outdata)
        elif n < frames:
            np.multiply(block, gain, out=outdata[:n])
            outdata[n:].fill(0.0)
        else:
            np.multiply(block[:frames], gain, out=outdata)

    def _spawn_reader(self, gen: int, url: str, headers: dict[str, str], start_pos: float) -> None:
        hdr_lines = []
        for k, v in (headers or {}).items():
            if k.lower() in ("user-agent", "referer", "origin", "cookie"):
                hdr_lines.append(f"{k}: {v}")
        cmd = [self._ffmpeg, "-hide_banner", "-loglevel", "error"]
        if url.startswith("http"):
            cmd += ["-reconnect", "1", "-reconnect_streamed", "1", "-reconnect_delay_max", "2"]
        if hdr_lines:
            cmd += ["-headers", "\r\n".join(hdr_lines) + "\r\n"]
        if start_pos > 0.05:
            cmd += ["-ss", f"{start_pos:.3f}"]
        cmd += ["-i", url, "-vn", "-f", "f32le", "-ar", str(SAMPLE_RATE), "-ac", str(CHANNELS), "pipe:1"]

        flags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
        try:
            proc = subprocess.Popen(
                cmd,
                stdout=subprocess.PIPE,
                stderr=subprocess.DEVNULL,
                bufsize=FRAME_BYTES * 8,
                creationflags=flags,
            )
        except Exception:
            with self._lock:
                if gen == self._gen:
                    self._playing = False
                    self._buffering = False
            return

        with self._lock:
            if gen != self._gen:
                try:
                    proc.terminate()
                except Exception:
                    pass
                return
            self._proc = proc

        assert proc.stdout is not None
        prebuffer_blocks = 8   # ~371 ms prebuffer before unmuting clock
        max_blocks = 220       # ~10.2 s buffered ahead (~3.5 MB) to absorb YouTube HTTPS bursts
        carry = bytearray()
        try:
            while True:
                with self._lock:
                    if gen != self._gen:
                        break
                    qlen = len(self._blocks)
                if qlen >= max_blocks:
                    time.sleep(0.04)
                    continue
                chunk = proc.stdout.read(FRAME_BYTES * 2)
                if not chunk:
                    with self._lock:
                        if gen == self._gen:
                            if len(carry) >= CHANNELS * 4:
                                usable = (len(carry) // (CHANNELS * 4)) * (CHANNELS * 4)
                                arr = np.frombuffer(bytes(carry[:usable]), dtype=np.float32).reshape(-1, CHANNELS).copy()
                                self._blocks.append(arr)
                            self._eof = True
                            self._buffering = False
                    break
                carry.extend(chunk)
                new_blocks: list[np.ndarray] = []
                offset = 0
                total = len(carry)
                while total - offset >= FRAME_BYTES:
                    raw = bytes(carry[offset : offset + FRAME_BYTES])
                    new_blocks.append(np.frombuffer(raw, dtype=np.float32).reshape(BLOCKSIZE, CHANNELS).copy())
                    offset += FRAME_BYTES
                if offset:
                    del carry[:offset]
                if new_blocks:
                    with self._lock:
                        if gen != self._gen:
                            break
                        self._blocks.extend(new_blocks)
                        if self._buffering and len(self._blocks) >= prebuffer_blocks:
                            self._buffering = False
        finally:
            try:
                proc.stdout.close()
            except Exception:
                pass
            try:
                proc.terminate()
            except Exception:
                pass

    def start(self, audio_url: str, headers: dict[str, str], pos: float = 0.0, paused: bool = False) -> None:
        try:
            self._cached_gain = float(self._gain_provider())
        except Exception:
            pass
        with self._lock:
            self._gen += 1
            gen = self._gen
            self._kill_proc()
            self._blocks.clear()
            self._audio_url = audio_url
            self._headers = dict(headers or {})
            self._start_pos = max(0.0, float(pos))
            self._samples_played = 0
            self._playing = True
            self._paused = bool(paused)
            self._buffering = True
            self._eof = False
        self._ensure_stream()
        self._gain_thread = threading.Thread(
            target=self._refresh_gain_loop,
            args=(gen,),
            name="YTPCAudioGain",
            daemon=True,
        )
        self._gain_thread.start()
        self._reader_thread = threading.Thread(
            target=self._spawn_reader,
            args=(gen, audio_url, dict(headers or {}), max(0.0, float(pos))),
            name="YTPCAudioReader",
            daemon=True,
        )
        self._reader_thread.start()

    def seek(self, pos: float) -> None:
        with self._lock:
            url = self._audio_url
            headers = dict(self._headers)
            paused = self._paused
            active = self._playing
        if active and url:
            self.start(url, headers, pos=pos, paused=paused)

    def set_paused(self, paused: bool) -> None:
        with self._lock:
            if self._playing:
                self._paused = bool(paused)

    def stop(self) -> None:
        with self._lock:
            self._gen += 1
            self._playing = False
            self._paused = False
            self._buffering = False
            self._blocks.clear()
            self._kill_proc()
        self._close_stream()

    def state(self) -> dict[str, Any]:
        with self._lock:
            if not self._playing:
                return {"playing": False, "paused": False, "buffering": False, "pos": round(self._start_pos, 3)}
            pos = self._start_pos + (self._samples_played / float(SAMPLE_RATE))
            if self._samples_played > 0 and not self._paused and not self._buffering:
                pos = max(self._start_pos, pos - self._stream_latency)
            return {
                "playing": True,
                "paused": self._paused,
                "buffering": self._buffering,
                "pos": round(pos, 3),
            }


class YouTubePiPEngine:
    """Manages active YouTube handoff sessions, byte-range proxying, and PC Focusrite audio."""

    def __init__(self, gain_provider: Callable[[], float]) -> None:
        self._lock = threading.Lock()
        self._sessions: dict[str, dict[str, Any]] = {}
        self._active_sid: str | None = None
        self._preferred_audio_mode: str = "pc"
        self._audio_mode: str = "pc"
        self._pc_audio = PCAudioPlayer(gain_provider)

    def stop(self) -> None:
        self._pc_audio.stop()
        with self._lock:
            self._active_sid = None

    def resolve_and_start(
        self,
        url_or_id: str,
        start_s: float = 0.0,
        title_hint: str = "",
        audio_mode: str | None = None,
    ) -> dict[str, Any]:
        if yt_dlp is None:
            raise RuntimeError("yt-dlp is not installed on Hyperion")

        vid = extract_yt_id(url_or_id)
        target_url = f"https://www.youtube.com/watch?v={vid}" if vid else url_or_id.strip()
        if not target_url.startswith(("http://", "https://")):
            raise ValueError("Invalid YouTube URL or video ID")

        opts = {
            "quiet": True,
            "no_warnings": True,
            "noplaylist": True,
            "format": (
                "bestvideo[vcodec^=avc1][height<=1080][protocol=https]"
                "+bestaudio[acodec^=mp4a][protocol=https]"
                "/best[ext=mp4][height<=1080][protocol=https]"
                "/best[ext=mp4]/best"
            ),
        }
        with yt_dlp.YoutubeDL(opts) as ydl:
            info = ydl.extract_info(target_url, download=False)
        if not isinstance(info, dict):
            raise RuntimeError("Could not extract video metadata")

        req_fmts = info.get("requested_formats")
        if isinstance(req_fmts, list) and len(req_fmts) >= 2:
            vfmt, afmt = req_fmts[0], req_fmts[1]
            split = True
        else:
            vfmt = afmt = info
            split = False

        video_url = str(vfmt.get("url") or "")
        audio_url = str(afmt.get("url") or video_url)
        if not video_url:
            raise RuntimeError("No playable stream URL found")

        is_live = bool(info.get("is_live"))
        duration = float(info.get("duration") or 0.0)
        start_pos = 0.0 if is_live else max(0.0, float(start_s or 0.0))
        if duration > 2.0 and start_pos > duration - 2.0:
            start_pos = 0.0

        sid = secrets.token_hex(5)
        video_id = str(info.get("id") or vid or "")
        sess = {
            "sid": sid,
            "video_id": video_id,
            "watch_url": f"https://www.youtube.com/watch?v={video_id}" if video_id else target_url,
            "title": str(info.get("title") or title_hint or "YouTube Video")[:120],
            "channel": str(info.get("uploader") or info.get("channel") or "")[:60],
            "duration": duration,
            "is_live": is_live,
            "split": split,
            "width": int(vfmt.get("width") or 1280),
            "height": int(vfmt.get("height") or 720),
            "fps": int(round(float(vfmt.get("fps") or 30))),
            "start": round(start_pos, 2),
            "video_url": video_url,
            "audio_url": audio_url,
            "video_ct": "video/mp4" if (vfmt.get("ext") or "mp4") == "mp4" else "application/octet-stream",
            "audio_ct": "audio/mp4" if (afmt.get("ext") or "m4a") in ("m4a", "mp4") else "audio/mpeg",
            "video_headers": dict(vfmt.get("http_headers") or info.get("http_headers") or {}),
            "audio_headers": dict(afmt.get("http_headers") or info.get("http_headers") or {}),
            "created_ts": time.time(),
        }

        with self._lock:
            mode = audio_mode if audio_mode in ("tablet", "pc") else self._preferred_audio_mode
            if is_live:
                mode = "tablet"
            self._audio_mode = mode
            self._preferred_audio_mode = mode
            self._sessions[sid] = sess
            if len(self._sessions) > 6:
                oldest = sorted(self._sessions.items(), key=lambda kv: kv[1]["created_ts"])[:-6]
                for old_k, _ in oldest:
                    self._sessions.pop(old_k, None)
            self._active_sid = sid

        if mode == "pc":
            self._pc_audio.start(audio_url, sess["audio_headers"], pos=start_pos, paused=False)
        else:
            self._pc_audio.stop()

        return self._public_session(sess)

    def _public_session(self, sess: dict[str, Any]) -> dict[str, Any]:
        sid = sess["sid"]
        return {
            "sid": sid,
            "video_id": sess["video_id"],
            "watch_url": sess["watch_url"],
            "title": sess["title"],
            "channel": sess["channel"],
            "duration": sess["duration"],
            "is_live": sess["is_live"],
            "split": sess["split"],
            "width": sess["width"],
            "height": sess["height"],
            "fps": sess["fps"],
            "start": sess["start"],
            "audio_mode": self._audio_mode,
            "video_src": f"/api/yt/media/{sid}/video",
            "audio_src": f"/api/yt/media/{sid}/audio",
        }

    def get_session(self, sid: str) -> dict[str, Any] | None:
        with self._lock:
            return self._sessions.get(sid)

    def active_ws_state(self) -> dict[str, Any] | None:
        with self._lock:
            sid = self._active_sid
            if not sid or sid not in self._sessions:
                return None
            mode = self._audio_mode
        if mode == "pc":
            pc = self._pc_audio.state()
            return {
                "sid": sid,
                "mode": "pc",
                "playing": pc["playing"] and not pc["paused"],
                "paused": pc["paused"],
                "buffering": pc["buffering"],
                "pos": pc["pos"],
                "ts": round(time.time(), 3),
            }
        return {"sid": sid, "mode": "tablet"}

    def full_state(self) -> dict[str, Any]:
        with self._lock:
            sid = self._active_sid
            sess = self._sessions.get(sid) if sid else None
            mode = self._audio_mode
        if not sess:
            return {"active": False, "audio_mode": mode}
        return {
            "active": True,
            "session": self._public_session(sess),
            "clock": self.active_ws_state(),
        }

    def control(self, action: str, pos: float | None = None, mode: str | None = None) -> dict[str, Any]:
        with self._lock:
            sid = self._active_sid
            sess = self._sessions.get(sid) if sid else None
            cur_mode = self._audio_mode

        if action == "stop":
            self.stop()
            return {"ok": True, "stopped": True}

        if not sess:
            return {"ok": False, "detail": "No active YouTube session"}

        if action == "audio_mode" and mode in ("tablet", "pc"):
            if sess["is_live"] and mode == "pc":
                return {"ok": False, "detail": "Live streams use tablet audio"}
            with self._lock:
                self._audio_mode = mode
                self._preferred_audio_mode = mode
            cur_pos = float(pos) if pos is not None else self._pc_audio.state()["pos"]
            if mode == "pc":
                self._pc_audio.start(sess["audio_url"], sess["audio_headers"], pos=cur_pos, paused=False)
            else:
                self._pc_audio.stop()
            return {"ok": True, "audio_mode": mode, "pos": round(cur_pos, 2)}

        if action == "pause":
            if cur_mode == "pc":
                self._pc_audio.set_paused(True)
            return {"ok": True, "paused": True}

        if action == "play":
            if cur_mode == "pc":
                st = self._pc_audio.state()
                if not st["playing"]:
                    self._pc_audio.start(sess["audio_url"], sess["audio_headers"], pos=float(pos or 0.0), paused=False)
                else:
                    self._pc_audio.set_paused(False)
            return {"ok": True, "paused": False}

        if action == "seek" and pos is not None:
            target = max(0.0, float(pos))
            if cur_mode == "pc":
                self._pc_audio.seek(target)
            return {"ok": True, "pos": round(target, 2)}

        if action == "send_back":
            pc_st = self._pc_audio.state()
            t_sec = int(max(0.0, float(pos if pos is not None else pc_st["pos"])))
            watch = sess["watch_url"]
            sep = "&" if "?" in watch else "?"
            resume_url = f"{watch}{sep}t={t_sec}s" if (t_sec > 0 and not sess["is_live"]) else watch
            self.stop()
            return {"ok": True, "resume_url": resume_url, "t": t_sec}

        return {"ok": False, "detail": f"Unknown control action: {action}"}


def open_upstream_range(
    sess: dict[str, Any],
    kind: str,
    range_header: str | None,
) -> tuple[int, dict[str, str], Iterator[bytes]]:
    """Open a bounded HTTP 206 byte-range stream from YouTube CDN with proper headers."""
    is_video = kind == "video"
    url = sess["video_url"] if is_video else sess["audio_url"]
    base_hdrs = dict(sess["video_headers"] if is_video else sess["audio_headers"])
    default_ct = sess["video_ct"] if is_video else sess["audio_ct"]

    # Bound open-ended ranges (4 MB video / 1 MB audio) so seeking never stalls behind huge downloads
    chunk_cap = 4 * 1024 * 1024 if is_video else 1 * 1024 * 1024
    upstream_range = None
    if range_header:
        m = _RANGE_RE.match(range_header.strip())
        if m:
            start = int(m.group(1))
            end_str = m.group(2)
            if end_str:
                upstream_range = f"bytes={start}-{end_str}"
            else:
                upstream_range = f"bytes={start}-{start + chunk_cap - 1}"
        else:
            upstream_range = range_header.strip()
    elif not sess.get("is_live"):
        upstream_range = f"bytes=0-{chunk_cap - 1}"

    req_hdrs = {k: v for k, v in base_hdrs.items() if k.lower() != "range"}
    if upstream_range:
        req_hdrs["Range"] = upstream_range

    req = urllib.request.Request(url, headers=req_hdrs)
    resp = urllib.request.urlopen(req, timeout=10.0)
    status = int(resp.status)
    out_hdrs = {
        "Content-Type": resp.headers.get("Content-Type") or default_ct,
        "Accept-Ranges": "bytes",
        "Cache-Control": "no-store",
    }
    if resp.headers.get("Content-Range"):
        out_hdrs["Content-Range"] = resp.headers["Content-Range"]
    if resp.headers.get("Content-Length"):
        out_hdrs["Content-Length"] = resp.headers["Content-Length"]

    def _gen() -> Iterator[bytes]:
        try:
            while True:
                data = resp.read(65536)
                if not data:
                    break
                yield data
        finally:
            try:
                resp.close()
            except Exception:
                pass

    return status, out_hdrs, _gen()
