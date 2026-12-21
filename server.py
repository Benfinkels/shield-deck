#!/usr/bin/env python3
"""Hyperion Shield Deck — FastAPI + WebSocket + Isolated WASAPI Subprocess + Window Cast Server.

Zero comtypes/COM in the FastAPI process (all WASAPI audio runs inside single-threaded
audio_worker.py with automatic respawn), so server.py runs indefinitely with zero GC crashes.
"""
from __future__ import annotations

import asyncio
import base64
from contextlib import asynccontextmanager
import ctypes
from ctypes import wintypes
import io
import json
import os
import socket
import ssl
import subprocess
import sys
import threading
import time
import urllib.request
import webbrowser
import winsound
from pathlib import Path
from typing import Any

import life_rpg

from fastapi import FastAPI, File, Form, HTTPException, UploadFile, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse, Response, StreamingResponse
from fastapi.staticfiles import StaticFiles
import numpy as np
from PIL import Image
import psutil
import sounddevice as sd
import wave

BASE_DIR = Path(__file__).resolve().parent
STATIC_DIR = BASE_DIR / "static"
SOUNDS_DIR = BASE_DIR / "sounds"
AUDIO_WORKER = BASE_DIR / "audio_worker.py"
DECK_CFG_LOCAL = BASE_DIR / "deck_buttons.json"
DECK_CFG_EXAMPLE = BASE_DIR / "deck_buttons.example.json"

VK_MAP = {
    "ctrl": 0x11, "control": 0x11, "alt": 0x12, "shift": 0x10, "win": 0x5B,
    "esc": 0x1B, "tab": 0x09, "enter": 0x0D, "space": 0x20,
    "f1": 0x70, "f2": 0x71, "f3": 0x72, "f4": 0x73, "f5": 0x74, "f6": 0x75,
    "f7": 0x76, "f8": 0x77, "f9": 0x78, "f10": 0x79, "f11": 0x7A, "f12": 0x7B,
}


def load_deck_config() -> dict[str, Any]:
    path = DECK_CFG_LOCAL if DECK_CFG_LOCAL.exists() else DECK_CFG_EXAMPLE
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except Exception:
        return {"buttons": []}


def save_deck_config(cfg: dict[str, Any]) -> None:
    DECK_CFG_LOCAL.write_text(json.dumps(cfg, indent=2), encoding="utf-8")


def _list_sd_outputs() -> list[dict[str, Any]]:
    out = []
    try:
        for i, d in enumerate(sd.query_devices()):
            if d.get("max_output_channels", 0) > 0 and d.get("hostapi") == 0:
                name = str(d.get("name", ""))
                if name and "microsoft sound mapper" not in name.lower():
                    out.append({"index": i, "name": name})
    except Exception:
        pass
    return out


def _find_sd_index(name: str) -> int | None:
    if not name:
        return None
    low = name.lower()
    for d in _list_sd_outputs():
        if d["name"].lower() == low or low in d["name"].lower():
            return d["index"]
    return None


class DiscordMicBridge:
    """Zero-GUI low-latency Focusrite Mic + Soundboard SFX mixer -> VB-Cable ('CABLE Input').

    - Keeps Focusrite Headphones & Focusrite Mic untouched as Windows defaults (zero game latency,
      Antigravity always hears your real Focusrite mic!).
    - When VB-Cable ('CABLE Input') is present, continuously streams Focusrite mic -> CABLE Input
      and mixes triggered Soundboard SFX clips directly into CABLE Input so Discord friends hear
      both your voice and memes!
    - Toggling `muted` silences ONLY your voice going to Discord while keeping Antigravity live.
    """

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._stop = threading.Event()
        self._muted = False
        self._active = False
        self._cable_name = ""
        self._sfx_queue: list[tuple[np.ndarray, int]] = []  # [(stereo_float32_44k, cursor), ...]
        self._recording = False
        self._rec_chunks: list[np.ndarray] = []
        self._prev_muted_before_rec = False
        self._voice_status = "idle"  # "idle" | "recording" | "transcribing" | "sending"
        self._thread: threading.Thread | None = None

    @property
    def muted(self) -> bool:
        return self._muted

    @property
    def active(self) -> bool:
        return self._active

    @property
    def voice_status(self) -> str:
        return self._voice_status

    def start_voice_capture(self) -> None:
        with self._lock:
            self._prev_muted_before_rec = self._muted
            self._muted = True  # Auto-mute Discord buddies while speaking to Antigravity!
            self._rec_chunks = []
            self._recording = True
            self._voice_status = "recording"

    def stop_voice_capture(self) -> np.ndarray:
        with self._lock:
            self._recording = False
            self._muted = self._prev_muted_before_rec  # Restore Discord mic immediately!
            chunks = self._rec_chunks
            self._rec_chunks = []
            self._voice_status = "transcribing"
        if not chunks:
            return np.zeros(0, dtype=np.float32)
        return np.concatenate(chunks)

    def toggle_mute(self) -> bool:
        self._muted = not self._muted
        return self._muted

    def queue_sfx(self, stereo_44k: np.ndarray) -> bool:
        if not self._active:
            return False
        with self._lock:
            self._sfx_queue.append((stereo_44k, 0))
        return True

    def start(self) -> None:
        self._thread = threading.Thread(target=self._run, name="DiscordMicBridge", daemon=True)
        self._thread.start()

    def stop(self) -> None:
        self._stop.set()

    def _find_devices(self) -> tuple[int | None, int | None, str]:
        in_idx = None
        out_idx = None
        out_name = ""
        try:
            devs = sd.query_devices()
            for i, d in enumerate(devs):
                if d.get("hostapi") != 0:
                    continue
                name = str(d.get("name", ""))
                low = name.lower()
                if d.get("max_input_channels", 0) > 0 and ("focusrite" in low or "analogue 1" in low):
                    in_idx = i
                if d.get("max_output_channels", 0) > 0 and ("cable input" in low or "voicemeeter input" in low):
                    out_idx = i
                    out_name = name
        except Exception:
            pass
        return in_idx, out_idx, out_name

    def _run(self) -> None:
        sr = 44100
        block = 1024  # ~23ms rock-solid zero-dropout buffer on Windows MME/DirectSound
        while not self._stop.is_set():
            in_idx, out_idx, out_name = self._find_devices()
            if in_idx is None or out_idx is None:
                self._active = False
                self._cable_name = ""
                self._stop.wait(4.0)
                continue

            self._cable_name = out_name
            try:
                in_ch = min(2, int(sd.query_devices(in_idx)["max_input_channels"]))

                def callback(indata, outdata, frames, _time_info, _status):
                    # Focusrite Scarlett Solo 4th Gen puts Instrument on ch0 and XLR Mic on ch1!
                    # Summing ch0 + ch1 guarantees full-strength XLR voice regardless of which input is used.
                    if in_ch >= 2:
                        mono = np.clip(indata[:, 0] + indata[:, 1], -1.0, 1.0)
                    elif in_ch == 1:
                        mono = indata[:, 0]
                    else:
                        mono = np.zeros(frames, dtype=np.float32)
                    if self._recording:
                        with self._lock:
                            if self._recording and len(self._rec_chunks) < 2600:  # ~30s max cap
                                self._rec_chunks.append(mono.copy())

                    # 1. Copy Focusrite mic to CABLE Input unless Discord-muted
                    if self._muted:
                        outdata.fill(0.0)
                    else:
                        outdata[:, 0] = mono
                        outdata[:, 1] = mono

                    # 2. Mix any active Soundboard SFX clips right on top!
                    with self._lock:
                        if self._sfx_queue:
                            keep = []
                            for clip, pos in self._sfx_queue:
                                rem = len(clip) - pos
                                take = min(frames, rem)
                                if take > 0:
                                    outdata[:take] += clip[pos : pos + take]
                                if pos + take < len(clip):
                                    keep.append((clip, pos + take))
                            self._sfx_queue = keep
                            np.clip(outdata, -1.0, 1.0, out=outdata)

                with sd.Stream(
                    samplerate=sr,
                    blocksize=block,
                    latency="high",
                    dtype="float32",
                    channels=(in_ch, 2),
                    device=(in_idx, out_idx),
                    callback=callback,
                ):
                    self._active = True
                    while not self._stop.is_set():
                        self._stop.wait(1.0)
            except Exception:
                self._active = False
                self._stop.wait(3.0)


mic_bridge = DiscordMicBridge()


def _play_wav_dual(wav_path: Path, cfg: dict[str, Any]) -> None:
    """Play WAV simultaneously to primary headphones AND Discord virtual mic bridge (if VB-Cable active)."""
    routing = cfg.get("sfx_routing", {})
    primary = routing.get("primary", "")
    secondary = routing.get("secondary", "")
    gain = max(0.05, min(1.5, float(routing.get("volume", 0.85))))

    with wave.open(str(wav_path), "rb") as wf:
        sr = wf.getframerate()
        ch = wf.getnchannels()
        sw = wf.getsampwidth()
        raw = wf.readframes(wf.getnframes())
    if sw != 2:
        winsound.PlaySound(str(wav_path), winsound.SND_FILENAME | winsound.SND_ASYNC)
        return
    arr = np.frombuffer(raw, dtype=np.int16).astype(np.float32) / 32768.0
    if ch > 1:
        arr = arr.reshape(-1, ch)[:, :2]
    else:
        arr = np.column_stack([arr, arr])
    arr = np.clip(arr * gain, -1.0, 1.0)

    # 1. Inject directly into active DiscordMicBridge (so it mixes cleanly with live Focusrite voice!)
    injected_into_bridge = False
    if mic_bridge.active and sr == 44100:
        injected_into_bridge = mic_bridge.queue_sfx(arr)

    # 2. Always play to primary headphones (Focusrite) + optional manual secondary device
    targets: list[int | None] = [_find_sd_index(primary)]
    if not injected_into_bridge and secondary:
        sec_idx = _find_sd_index(secondary)
        if sec_idx is not None and sec_idx != targets[0]:
            targets.append(sec_idx)

    def _stream_out(dev_idx: int | None):
        try:
            with sd.OutputStream(samplerate=sr, channels=2, dtype="float32", device=dev_idx) as st:
                st.write(arr)
        except Exception:
            pass

    for dev_idx in targets:
        threading.Thread(target=_stream_out, args=(dev_idx,), daemon=True).start()


def send_hotkey_combo(keys: list[str]) -> None:
    vks: list[int] = []
    for k in keys:
        lk = str(k).lower().strip()
        if lk in VK_MAP:
            vks.append(VK_MAP[lk])
        elif len(lk) == 1:
            vks.append(ord(lk.upper()))
    if not vks:
        return
    KEYEVENTF_KEYUP = 0x0002
    for vk in vks:
        scan = user32.MapVirtualKeyW(vk, 0)
        user32.keybd_event(vk, scan, 0, 0)
    time.sleep(0.05)
    for vk in reversed(vks):
        scan = user32.MapVirtualKeyW(vk, 0)
        user32.keybd_event(vk, scan, KEYEVENTF_KEYUP, 0)


_whisper_model = None
_whisper_lock = threading.Lock()


def _transcribe_and_send_agy(audio_44k: np.ndarray) -> None:
    """Transcribe recorded Focusrite speech on CPU (0% GPU!) and continue active Antigravity chat headless."""
    global _whisper_model
    try:
        if len(audio_44k) < 4410:  # <0.1s
            return
        # Resample 44.1kHz -> 16kHz cleanly with numpy
        n_out = int(len(audio_44k) * 16000 / 44100)
        x_old = np.linspace(0.0, 1.0, len(audio_44k), dtype=np.float32)
        x_new = np.linspace(0.0, 1.0, n_out, dtype=np.float32)
        audio_16k = np.interp(x_new, x_old, audio_44k).astype(np.float32)

        with _whisper_lock:
            if _whisper_model is None:
                from faster_whisper import WhisperModel
                local_dir = Path(os.environ.get("USERPROFILE", "")) / "models" / "whisper-small-en"
                model_src = str(local_dir) if local_dir.exists() else "small.en"
                _whisper_model = WhisperModel(model_src, device="cpu", compute_type="int8", cpu_threads=4)
            segs, _ = _whisper_model.transcribe(audio_16k, beam_size=1, vad_filter=True)
            text = " ".join(s.text.strip() for s in segs).strip()

        if not text:
            return
        mic_bridge._voice_status = "sending"
        # Raise Antigravity on left monitor WITHOUT stealing game focus, then send headless via `agy -c -p`
        focus_window_by_proc("Antigravity.exe", no_activate=True)
        agy_exe = Path(os.environ.get("LOCALAPPDATA", "")) / "agy" / "bin" / "agy.exe"
        if agy_exe.exists():
            subprocess.Popen(
                [str(agy_exe), "-c", "-p", text],
                cwd=str(BASE_DIR.parent),
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
            )
    except Exception:
        pass
    finally:
        mic_bridge._voice_status = "idle"


def _restore_hwnd(hwnd: int | None) -> None:
    if not hwnd or not user32.IsWindow(hwnd):
        return
    fg = user32.GetForegroundWindow()
    if fg == hwnd:
        return
    fg_tid = user32.GetWindowThreadProcessId(fg, None) if fg else 0
    cur_tid = ctypes.windll.kernel32.GetCurrentThreadId()
    if fg_tid and fg_tid != cur_tid:
        user32.AttachThreadInput(cur_tid, fg_tid, True)
    try:
        user32.SetForegroundWindow(hwnd)
    finally:
        if fg_tid and fg_tid != cur_tid:
            user32.AttachThreadInput(cur_tid, fg_tid, False)


def _toggle_agy_ctrl_m(auto_send: bool = False) -> str:
    """60ms focus-hop to fire Antigravity's native Ctrl+M voice transcriber + auto-mute Discord."""
    prev_fg = user32.GetForegroundWindow()
    starting = mic_bridge.voice_status != "recording"

    if starting:
        with mic_bridge._lock:
            mic_bridge._prev_muted_before_rec = mic_bridge._muted
            mic_bridge._muted = True
            mic_bridge._voice_status = "recording"
    else:
        with mic_bridge._lock:
            mic_bridge._muted = mic_bridge._prev_muted_before_rec
            mic_bridge._voice_status = "idle"

    focused = focus_window_by_proc("Antigravity.exe", no_activate=False)
    if focused:
        time.sleep(0.055)
        send_hotkey_combo(["ctrl", "m"])
        time.sleep(0.065)
        _restore_hwnd(prev_fg)
        if not starting and auto_send:
            # 2nd quick hop after Antigravity finishes pasting transcription into input box
            def _delayed_send():
                time.sleep(1.35)
                cur_fg = user32.GetForegroundWindow()
                if focus_window_by_proc("Antigravity.exe", no_activate=False):
                    time.sleep(0.055)
                    send_hotkey_combo(["enter"])
                    time.sleep(0.055)
                    _restore_hwnd(cur_fg)
            threading.Thread(target=_delayed_send, daemon=True).start()
        return "AGY Listening (Discord muted!)" if starting else "AGY Stopped — Auto-sending!"

    # Rollback status if Antigravity window wasn't open
    with mic_bridge._lock:
        mic_bridge._muted = mic_bridge._prev_muted_before_rec
        mic_bridge._voice_status = "idle"
    return "Antigravity window not found"


def focus_window_by_proc(proc_match: str, no_activate: bool = True) -> bool:
    """Bring an already-running desktop app to the top of its monitor WITHOUT stealing game focus.

    Uses HWND_TOPMOST -> HWND_NOTOPMOST with SWP_NOACTIVATE so a fullscreen game on Monitor 1
    is NEVER alt-tabbed while flipping Antigravity <-> Discord on Monitor 2!
    """
    target_low = proc_match.lower()
    found_hwnd = None
    WNDENUMPROC = ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)

    def cb(hwnd, _lparam):
        nonlocal found_hwnd
        if not user32.IsWindowVisible(hwnd) or user32.GetWindowTextLengthW(hwnd) <= 0:
            return True
        pid = wintypes.DWORD()
        user32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
        try:
            pname = psutil.Process(pid.value).name().lower()
            if pname == target_low or pname.startswith(target_low.replace(".exe", "")):
                found_hwnd = hwnd
                return False
        except Exception:
            pass
        return True

    user32.EnumWindows(WNDENUMPROC(cb), 0)
    if not found_hwnd:
        return False

    SW_SHOWNOACTIVATE = 4
    SW_RESTORE = 9
    HWND_TOPMOST = ctypes.c_void_p(-1)
    HWND_NOTOPMOST = ctypes.c_void_p(-2)
    SWP_NOMOVE = 0x0002
    SWP_NOSIZE = 0x0001
    SWP_NOACTIVATE = 0x0010
    SWP_SHOWWINDOW = 0x0040
    flags = SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_SHOWWINDOW

    if no_activate:
        if user32.IsIconic(found_hwnd):
            user32.ShowWindow(found_hwnd, SW_SHOWNOACTIVATE)
        # Pulse TOPMOST -> NOTOPMOST with SWP_NOACTIVATE: brings window to front on Monitor 2
        # while keeping GetForegroundWindow() locked on the user's fullscreen game on Monitor 1!
        user32.SetWindowPos(found_hwnd, HWND_TOPMOST, 0, 0, 0, 0, flags)
        user32.SetWindowPos(found_hwnd, HWND_NOTOPMOST, 0, 0, 0, 0, flags)
        return True

    if user32.IsIconic(found_hwnd):
        user32.ShowWindow(found_hwnd, SW_RESTORE)
    fg = user32.GetForegroundWindow()
    fg_tid = user32.GetWindowThreadProcessId(fg, None) if fg else 0
    cur_tid = ctypes.windll.kernel32.GetCurrentThreadId()
    if fg_tid and fg_tid != cur_tid:
        user32.AttachThreadInput(cur_tid, fg_tid, True)
    try:
        user32.SetForegroundWindow(found_hwnd)
        user32.BringWindowToTop(found_hwnd)
    finally:
        if fg_tid and fg_tid != cur_tid:
            user32.AttachThreadInput(cur_tid, fg_tid, False)
    return True


def run_deck_step(step: dict[str, Any], bridge: "AudioBridge") -> str:
    stype = step.get("type", "")
    flags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
    if stype == "audio_cmd":
        act = step.get("action", "")
        payload = {k: v for k, v in step.items() if k not in ("type", "action", "id_target")}
        if "id_target" in step:
            payload["id"] = step["id_target"]
        bridge.enqueue(act, payload)
        return f"Audio: {act}"
    if stype == "hotkey":
        send_hotkey_combo(step.get("keys", []))
        return "Sent " + "+".join(step.get("keys", [])).upper()
    if stype == "uri":
        uri = step.get("uri", "")
        if uri:
            os.startfile(uri)
            return "Triggered"
        return "Missing URI"
    if stype == "launch":
        proc = step.get("process", "")
        if proc and focus_window_by_proc(proc):
            return f"Focused {proc.replace('.exe', '')}"
        target = step.get("path", "")
        if target and Path(target).exists():
            os.startfile(target)
            return f"Opened {Path(target).stem}"
        return "App not found"
    if stype == "script":
        target = step.get("path", "")
        if not target or not Path(target).exists():
            return "Script not found"
        ext = Path(target).suffix.lower()
        if ext == ".ps1":
            subprocess.Popen(
                ["powershell", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", target],
                creationflags=flags, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
            )
        elif ext == ".py":
            subprocess.Popen(
                [sys.executable, target],
                creationflags=flags, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
            )
        else:
            os.startfile(target)
        return f"Ran {Path(target).name}"
    if stype == "url":
        url = step.get("url", "")
        if not url:
            return "Missing URL"
        if step.get("requires_sheldon") and not bridge.snapshot().get("telemetry", {}).get("sheldon_online"):
            wake_script = step.get("wake_script") or load_deck_config().get("sheldon_wake_script", "")
            if wake_script and Path(wake_script).exists():
                subprocess.Popen(
                    [sys.executable, wake_script],
                    creationflags=flags, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                )
            def _open_when_awake(target_url: str, host: str, port: int) -> None:
                deadline = time.monotonic() + 18.0
                while time.monotonic() < deadline:
                    try:
                        with socket.create_connection((host, port), timeout=0.6):
                            webbrowser.open(target_url)
                            return
                    except Exception:
                        time.sleep(0.8)
                webbrowser.open(target_url)
            cfg = load_deck_config()
            sh_host = cfg.get("sheldon_host", "")
            if sh_host:
                threading.Thread(
                    target=_open_when_awake,
                    args=(url, sh_host, int(cfg.get("sheldon_port", 8123) or 8123)),
                    daemon=True,
                ).start()
            return "Waking Sheldon... opening shortly"
        webbrowser.open(url)
        return "Opened in browser"
    if stype == "agy_ctrl_m":
        return _toggle_agy_ctrl_m(auto_send=bool(step.get("auto_send", False)))
    if stype == "voice_agy":
        if not mic_bridge.active:
            return "VB-Cable bridge offline"
        if mic_bridge.voice_status == "recording":
            audio = mic_bridge.stop_voice_capture()
            threading.Thread(target=_transcribe_and_send_agy, args=(audio,), daemon=True).start()
            return "Transcribing & sending to Antigravity..."
        if mic_bridge.voice_status == "idle":
            mic_bridge.start_voice_capture()
            return "Listening... (Discord muted! Tap again to send)"
        return f"Busy ({mic_bridge.voice_status})"
    if stype == "discord_mic_toggle":
        if mic_bridge.active:
            is_muted = mic_bridge.toggle_mute()
            return "Discord Mic MUTED (Antigravity live!)" if is_muted else "Discord Mic LIVE"
        # Fallback to hotkey if VB-Cable isn't installed yet
        keys = step.get("keys", ["ctrl", "shift", "m"])
        send_hotkey_combo(keys)
        return "Sent " + "+".join(keys).upper()
    if stype == "sound":
        fname = step.get("file", "")
        if fname == "__stop__":
            winsound.PlaySound(None, winsound.SND_PURGE)
            with mic_bridge._lock:
                mic_bridge._sfx_queue.clear()
            try:
                sd.stop()
            except Exception:
                pass
            return "Stopped SFX"
        p = Path(fname) if Path(fname).is_absolute() else (SOUNDS_DIR / fname)
        if not p.exists():
            return f"Missing {p.name}"
        _play_wav_dual(p, load_deck_config())
        return f"Playing {p.stem}" + (" -> Discord!" if mic_bridge.active else "")
    if stype == "lock_pc":
        user32.LockWorkStation()
        return "Workstation locked"
    if stype == "macro":
        msgs = [run_deck_step(sub, bridge) for sub in step.get("steps", [])]
        return " · ".join(msgs[:3]) or "Macro complete"
    if stype == "snapshot":
        return "Opening live camera"
    if stype == "idle_show":
        return "Launching showcase"
    return "Unknown action"

DISCORD_PROCS = {"discord.exe", "discordptb.exe", "discordcanary.exe", "vesktop.exe"}

user32 = ctypes.windll.user32
gdi32 = ctypes.windll.gdi32

# Explicit 64-bit Win32 handle types so GDI/User32 never truncate pointers on 64-bit Python
user32.SetWindowPos.argtypes = [wintypes.HWND, ctypes.c_void_p, ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_int, wintypes.UINT]
user32.SetWindowPos.restype = wintypes.BOOL
user32.ShowWindow.argtypes = [wintypes.HWND, ctypes.c_int]
user32.ShowWindow.restype = wintypes.BOOL
user32.GetWindowDC.argtypes = [wintypes.HWND]
user32.GetWindowDC.restype = wintypes.HDC
user32.ReleaseDC.argtypes = [wintypes.HWND, wintypes.HDC]
user32.ReleaseDC.restype = ctypes.c_int
user32.PrintWindow.argtypes = [wintypes.HWND, wintypes.HDC, wintypes.UINT]
user32.PrintWindow.restype = wintypes.BOOL
user32.IsWindow.argtypes = [wintypes.HWND]
user32.IsWindow.restype = wintypes.BOOL
user32.IsWindowVisible.argtypes = [wintypes.HWND]
user32.IsWindowVisible.restype = wintypes.BOOL
user32.IsIconic.argtypes = [wintypes.HWND]
user32.IsIconic.restype = wintypes.BOOL
user32.GetWindowRect.argtypes = [wintypes.HWND, ctypes.c_void_p]
user32.GetWindowRect.restype = wintypes.BOOL

gdi32.CreateCompatibleDC.argtypes = [wintypes.HDC]
gdi32.CreateCompatibleDC.restype = wintypes.HDC
gdi32.CreateCompatibleBitmap.argtypes = [wintypes.HDC, ctypes.c_int, ctypes.c_int]
gdi32.CreateCompatibleBitmap.restype = wintypes.HBITMAP
gdi32.SelectObject.argtypes = [wintypes.HDC, wintypes.HGDIOBJ]
gdi32.SelectObject.restype = wintypes.HGDIOBJ
gdi32.DeleteObject.argtypes = [wintypes.HGDIOBJ]
gdi32.DeleteObject.restype = wintypes.BOOL
gdi32.DeleteDC.argtypes = [wintypes.HDC]
gdi32.DeleteDC.restype = wintypes.BOOL
gdi32.GetDIBits.argtypes = [
    wintypes.HDC, wintypes.HBITMAP, wintypes.UINT, wintypes.UINT,
    ctypes.c_void_p, ctypes.c_void_p, wintypes.UINT,
]
gdi32.GetDIBits.restype = ctypes.c_int

_gdi_lock = threading.Lock()


class AudioBridge:
    """Supervises isolated single-threaded audio_worker.py + system telemetry + ADB reverse tunnel."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._stop = threading.Event()
        self._proc: subprocess.Popen | None = None
        self._proc_lock = threading.Lock()
        self._telemetry: dict[str, Any] = {"cpu": 0, "ram": 0, "gpu_temp": None, "gpu_util": None, "sheldon_online": None}
        self._state: dict[str, Any] = {
            "ts": 0.0,
            "channels": [],
            "sessions": [],
            "output_name": "Default Output",
            "mic_name": "Default Mic",
            "telemetry": dict(self._telemetry),
        }

    def start(self) -> None:
        threading.Thread(target=self._run_worker, name="AudioWorkerSupervisor", daemon=True).start()
        threading.Thread(target=self._run_telemetry, name="TelemetryPoller", daemon=True).start()
        threading.Thread(target=self._run_adb_tunnel, name="AdbReverseKeeper", daemon=True).start()

    def stop(self) -> None:
        self._stop.set()
        with self._proc_lock:
            if self._proc and self._proc.poll() is None:
                try:
                    self._proc.terminate()
                except Exception:
                    pass

    def snapshot(self) -> dict[str, Any]:
        with self._lock:
            st = dict(self._state)
            tele = dict(self._telemetry)
            # Push live DiscordMicBridge & Voice Prompt state on every 15Hz WS tick (instant LED response!)
            tele["discord_mic_bridge"] = mic_bridge.active
            tele["discord_mic_muted"] = mic_bridge.muted
            tele["voice_agy_status"] = mic_bridge.voice_status
            st["telemetry"] = tele
            return st

    def enqueue(self, action: str, payload: dict[str, Any]) -> None:
        msg = dict(payload)
        msg["action"] = action
        line = json.dumps(msg) + "\n"
        with self._proc_lock:
            if self._proc and self._proc.poll() is None and self._proc.stdin:
                try:
                    self._proc.stdin.write(line)
                    self._proc.stdin.flush()
                except Exception:
                    pass

    def _run_worker(self) -> None:
        flags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
        while not self._stop.is_set():
            proc = subprocess.Popen(
                [sys.executable, str(AUDIO_WORKER)],
                stdin=subprocess.PIPE,
                stdout=subprocess.PIPE,
                stderr=subprocess.DEVNULL,
                text=True,
                bufsize=1,
                creationflags=flags,
            )
            with self._proc_lock:
                self._proc = proc
            try:
                assert proc.stdout is not None
                for line in proc.stdout:
                    if self._stop.is_set():
                        break
                    line = line.strip()
                    if not line:
                        continue
                    try:
                        data = json.loads(line)
                        with self._lock:
                            self._state = data
                    except Exception:
                        pass
            finally:
                try:
                    proc.terminate()
                except Exception:
                    pass
            if not self._stop.is_set():
                time.sleep(0.5)

    def _run_telemetry(self) -> None:
        psutil.cpu_percent(interval=None)
        prev_net = psutil.net_io_counters()
        prev_ts = time.monotonic()
        flags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
        while not self._stop.is_set():
            cpu = int(round(psutil.cpu_percent(interval=None)))
            ram = int(round(psutil.virtual_memory().percent))
            now_ts = time.monotonic()
            cur_net = psutil.net_io_counters()
            dt = max(0.5, now_ts - prev_ts)
            net_down_mbps = round(max(0.0, (cur_net.bytes_recv - prev_net.bytes_recv) * 8.0 / dt / 1_000_000.0), 1)
            net_up_mbps = round(max(0.0, (cur_net.bytes_sent - prev_net.bytes_sent) * 8.0 / dt / 1_000_000.0), 1)
            prev_net, prev_ts = cur_net, now_ts
            gpu_temp = None
            gpu_util = None
            gpu_power = None
            gpu_vram_used = None
            gpu_vram_total = None
            try:
                out = subprocess.check_output(
                    ["nvidia-smi", "--query-gpu=temperature.gpu,utilization.gpu,power.draw,memory.used,memory.total", "--format=csv,noheader,nounits"],
                    timeout=1.5,
                    creationflags=flags,
                ).decode("utf-8", errors="ignore").strip()
                if out:
                    first = [x.strip() for x in out.splitlines()[0].split(",")]
                    if len(first) >= 2:
                        gpu_temp = int(float(first[0]))
                        gpu_util = int(float(first[1]))
                    if len(first) >= 5:
                        gpu_power = int(round(float(first[2])))
                        gpu_vram_used = round(float(first[3]) / 1024.0, 1)
                        gpu_vram_total = round(float(first[4]) / 1024.0, 1)
            except Exception:
                pass
            sheldon_online = None
            cfg = load_deck_config()
            sh_host = cfg.get("sheldon_host", "")
            sh_port = int(cfg.get("sheldon_port", 8123) or 8123)
            if sh_host:
                try:
                    with socket.create_connection((sh_host, sh_port), timeout=0.35):
                        sheldon_online = True
                except Exception:
                    sheldon_online = False
            self._telemetry = {
                "cpu": cpu, "ram": ram,
                "gpu_temp": gpu_temp, "gpu_util": gpu_util,
                "gpu_power": gpu_power, "gpu_vram_used": gpu_vram_used, "gpu_vram_total": gpu_vram_total,
                "net_down_mbps": net_down_mbps, "net_up_mbps": net_up_mbps,
                "sheldon_online": sheldon_online,
                "discord_mic_bridge": mic_bridge.active,
                "discord_mic_muted": mic_bridge.muted,
            }
            self._stop.wait(2.5)

    def _run_adb_tunnel(self) -> None:
        adb_exe = Path(os.environ.get("LOCALAPPDATA", "")) / "Android" / "Sdk" / "platform-tools" / "adb.exe"
        port = os.environ.get("SHIELD_DECK_PORT", "8765")
        serial = os.environ.get("SHIELD_SERIAL", "").strip()
        flags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
        while not self._stop.is_set():
            if adb_exe.exists():
                try:
                    target = serial
                    if not target:
                        out = subprocess.check_output(
                            [str(adb_exe), "devices"],
                            stderr=subprocess.DEVNULL,
                            timeout=3,
                            creationflags=flags,
                        ).decode("utf-8", errors="ignore")
                        for line in out.splitlines()[1:]:
                            parts = line.split()
                            if len(parts) >= 2 and parts[1] == "device" and ":" not in parts[0] and "._adb-" not in parts[0]:
                                target = parts[0]
                                break
                    if target:
                        subprocess.run(
                            [str(adb_exe), "-s", target, "reverse", f"tcp:{port}", f"tcp:{port}"],
                            stdout=subprocess.DEVNULL,
                            stderr=subprocess.DEVNULL,
                            timeout=4,
                            creationflags=flags,
                        )
                except Exception:
                    pass
            self._stop.wait(10.0)


# ---------------------------------------------------------------------------
# Window Enumeration & Non-Focus-Stealing Live Capture (YouTube / Any Window)
# ---------------------------------------------------------------------------
class RECT(ctypes.Structure):
    _fields_ = [("left", ctypes.c_long), ("top", ctypes.c_long), ("right", ctypes.c_long), ("bottom", ctypes.c_long)]


class BITMAPINFOHEADER(ctypes.Structure):
    _fields_ = [
        ("biSize", wintypes.DWORD), ("biWidth", wintypes.LONG), ("biHeight", wintypes.LONG),
        ("biPlanes", wintypes.WORD), ("biBitCount", wintypes.WORD), ("biCompression", wintypes.DWORD),
        ("biSizeImage", wintypes.DWORD), ("biXPelsPerMeter", wintypes.LONG),
        ("biYPelsPerMeter", wintypes.LONG), ("biClrUsed", wintypes.DWORD), ("biClrImportant", wintypes.DWORD),
    ]


class BITMAPINFO(ctypes.Structure):
    _fields_ = [("bmiHeader", BITMAPINFOHEADER), ("bmiColors", wintypes.DWORD * 3)]


def list_capturable_windows() -> list[dict[str, Any]]:
    results: list[dict[str, Any]] = []
    WNDENUMPROC = ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)

    def cb(hwnd, _lparam):
        if not user32.IsWindowVisible(hwnd) or user32.IsIconic(hwnd):
            return True
        length = user32.GetWindowTextLengthW(hwnd)
        if length <= 0:
            return True
        buf = ctypes.create_unicode_buffer(length + 1)
        user32.GetWindowTextW(hwnd, buf, length + 1)
        title = buf.value.strip()
        if not title or title in {"Program Manager", "Windows Input Experience"}:
            return True
        rect = RECT()
        user32.GetWindowRect(hwnd, ctypes.byref(rect))
        w = rect.right - rect.left
        h = rect.bottom - rect.top
        if w < 220 or h < 140:
            return True
        pid = wintypes.DWORD()
        user32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
        proc_name = ""
        try:
            proc_name = psutil.Process(pid.value).name()
        except Exception:
            pass
        low_t = title.lower()
        priority = 0
        if "picture-in-picture" in low_t or "picture in picture" in low_t:
            priority = 5
        elif "youtube" in low_t or "twitch" in low_t or "netflix" in low_t or "plex" in low_t:
            priority = 4
        elif proc_name.lower() in {"chrome.exe", "msedge.exe", "firefox.exe", "brave.exe", "vlc.exe", "mpv.exe"}:
            priority = 2
        elif proc_name.lower() in DISCORD_PROCS:
            priority = 1
        results.append({
            "hwnd": int(hwnd), "title": title[:64], "proc": proc_name,
            "width": w, "height": h, "priority": priority,
        })
        return True

    user32.EnumWindows(WNDENUMPROC(cb), 0)
    results.sort(key=lambda r: (-r["priority"], r["title"].lower()))
    return results[:18]


def capture_window_jpeg(hwnd: int, max_w: int = 1280, quality: int = 76, crop: str = "none") -> bytes | None:
    with _gdi_lock:
        if not user32.IsWindow(hwnd) or not user32.IsWindowVisible(hwnd):
            return None
        rect = RECT()
        user32.GetWindowRect(hwnd, ctypes.byref(rect))
        w = rect.right - rect.left
        h = rect.bottom - rect.top
        if w <= 10 or h <= 10:
            return None

        hwnd_dc = user32.GetWindowDC(hwnd)
        if not hwnd_dc:
            return None
        mfc_dc = gdi32.CreateCompatibleDC(hwnd_dc)
        bmp = gdi32.CreateCompatibleBitmap(hwnd_dc, w, h)
        old_obj = gdi32.SelectObject(mfc_dc, bmp)
        img = None
        try:
            ok = user32.PrintWindow(hwnd, mfc_dc, 2)
            if not ok:
                ok = user32.PrintWindow(hwnd, mfc_dc, 0)
            if ok:
                bmi = BITMAPINFO()
                bmi.bmiHeader.biSize = ctypes.sizeof(BITMAPINFOHEADER)
                bmi.bmiHeader.biWidth = w
                bmi.bmiHeader.biHeight = -h
                bmi.bmiHeader.biPlanes = 1
                bmi.bmiHeader.biBitCount = 32
                bmi.bmiHeader.biCompression = 0
                buf = ctypes.create_string_buffer(w * h * 4)
                lines = gdi32.GetDIBits(mfc_dc, bmp, 0, h, buf, ctypes.byref(bmi), 0)
                if lines > 0:
                    img = Image.frombuffer("RGB", (w, h), buf.raw, "raw", "BGRX", 0, 1)
        finally:
            gdi32.SelectObject(mfc_dc, old_obj)
            gdi32.DeleteObject(bmp)
            gdi32.DeleteDC(mfc_dc)
            user32.ReleaseDC(hwnd, hwnd_dc)

    if img is None:
        return None
    iw, ih = img.size
    if crop == "yt":
        # Standard YouTube watch page inside Chrome: isolate the 16:9 video player cleanly
        x0, y0, x1, y1 = int(iw * 0.036), int(ih * 0.144), int(iw * 0.722), int(ih * 0.592)
        if x1 > x0 + 80 and y1 > y0 + 60:
            img = img.crop((x0, y0, x1, y1))
    elif crop == "theater":
        # YouTube Theater mode: strip Chrome tabs + bookmarks + header + comments below
        x0, y0, x1, y1 = int(iw * 0.01), int(ih * 0.142), int(iw * 0.99), int(ih * 0.76)
        if x1 > x0 + 80 and y1 > y0 + 60:
            img = img.crop((x0, y0, x1, y1))
    elif crop == "chromeless":
        # Strip top browser tab/address bar (~11%) cleanly
        y0 = int(ih * 0.105)
        if ih - y0 > 80:
            img = img.crop((0, y0, iw, ih))

    cw, ch = img.size
    if cw > max_w:
        scale = max_w / float(cw)
        img = img.resize((max_w, max(1, int(ch * scale))), Image.BILINEAR)
    out = io.BytesIO()
    img.save(out, format="JPEG", quality=quality)
    return out.getvalue()


def _extract_yt_id(text: str) -> str | None:
    import re
    if not text:
        return None
    patterns = [
        r"(?:youtube\.com/watch\?[^\s]*v=|youtu\.be/|youtube\.com/shorts/|youtube\.com/embed/)([A-Za-z0-9_-]{11})",
    ]
    for pat in patterns:
        m = re.search(pat, text)
        if m:
            return m.group(1)
    return None


def read_windows_clipboard_text() -> str:
    try:
        out = subprocess.check_output(
            ["powershell", "-NoProfile", "-Command", "Get-Clipboard -Raw"],
            timeout=1.5,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        ).decode("utf-8", errors="ignore").strip()
        return out
    except Exception:
        return ""


# ---------------------------------------------------------------------------
# FastAPI App
# ---------------------------------------------------------------------------
engine = AudioBridge()


@asynccontextmanager
async def lifespan(_app: FastAPI):
    engine.start()
    mic_bridge.start()
    try:
        yield
    finally:
        mic_bridge.stop()
        engine.stop()


app = FastAPI(title="Hyperion Shield Deck", lifespan=lifespan)
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.get("/")
async def index():
    return FileResponse(STATIC_DIR / "index.html")


@app.get("/api/state")
async def api_state():
    return JSONResponse(engine.snapshot())


# ---------------------------------------------------------------------------
# Live World Feed Cache (ISS Orbit, Boston Weather, Overhead Flights) + Starforge Save
# ---------------------------------------------------------------------------
STARFORGE_FILE = BASE_DIR / "starforge_save.json"
_live_lock = threading.Lock()
_live_cache: dict[str, Any] = {
    "iss": None, "iss_ts": 0.0, "iss_trail": [],
    "weather": None, "weather_ts": 0.0,
    "flights": None, "flights_ts": 0.0,
}

_WMO_TEXT = {
    0: "CLEAR SKY", 1: "MOSTLY CLEAR", 2: "PARTLY CLOUDY", 3: "OVERCAST",
    45: "FOG", 48: "RIME FOG", 51: "LIGHT DRIZZLE", 53: "DRIZZLE", 55: "HEAVY DRIZZLE",
    61: "LIGHT RAIN", 63: "RAIN", 65: "HEAVY RAIN", 66: "FREEZING RAIN", 67: "FREEZING RAIN",
    71: "LIGHT SNOW", 73: "SNOW", 75: "HEAVY SNOW", 77: "SNOW GRAINS",
    80: "RAIN SHOWERS", 81: "SHOWERS", 82: "HEAVY SHOWERS", 85: "SNOW SHOWERS", 86: "HEAVY SNOW",
    95: "THUNDERSTORM", 96: "T-STORM HAIL", 99: "SEVERE STORM",
}


def _fetch_json_url(url: str, timeout: float = 4.0) -> Any:
    req = urllib.request.Request(url, headers={"User-Agent": "HyperionShieldDeck/1.0"})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return json.loads(resp.read().decode("utf-8"))


def _haversine_nm(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    import math
    r = 3440.065
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp = math.radians(lat2 - lat1)
    dl = math.radians(lon2 - lon1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return r * 2 * math.atan2(math.sqrt(a), math.sqrt(1 - a))


def _refresh_live_desk() -> dict[str, Any]:
    cfg = load_deck_config()
    lat = float(cfg.get("desk_lat", 42.3601))
    lon = float(cfg.get("desk_lon", -71.0589))
    city = str(cfg.get("desk_city", "BOSTON")).upper()
    now = time.time()

    with _live_lock:
        need_iss = (now - _live_cache["iss_ts"]) > 10.0
        need_weather = (now - _live_cache["weather_ts"]) > 600.0
        need_flights = (now - _live_cache["flights_ts"]) > 15.0

    if need_iss:
        try:
            d = _fetch_json_url("https://api.wheretheiss.at/v1/satellites/25544", timeout=3.5)
            ilat, ilon = float(d["latitude"]), float(d["longitude"])
            iss_obj = {
                "lat": round(ilat, 3), "lon": round(ilon, 3),
                "alt_km": round(float(d.get("altitude", 420)), 1),
                "vel_kmh": int(round(float(d.get("velocity", 27600)))),
                "vis": str(d.get("visibility", "daylight")).upper(),
                "dist_nm": int(round(_haversine_nm(lat, lon, ilat, ilon))),
            }
            with _live_lock:
                trail = _live_cache["iss_trail"]
                if not trail or abs(trail[-1][0] - ilat) + abs(trail[-1][1] - ilon) > 0.2:
                    trail.append([round(ilat, 2), round(ilon, 2)])
                    if len(trail) > 50:
                        del trail[:-50]
                _live_cache["iss"] = iss_obj
                _live_cache["iss_ts"] = now
        except Exception:
            with _live_lock:
                _live_cache["iss_ts"] = now - 5.0

    if need_weather:
        try:
            wurl = (
                f"https://api.open-meteo.com/v1/forecast?latitude={lat}&longitude={lon}"
                "&current=temperature_2m,apparent_temperature,weather_code,wind_speed_10m,relative_humidity_2m,is_day"
                "&daily=temperature_2m_max,temperature_2m_min,sunrise,sunset,precipitation_probability_max"
                "&temperature_unit=fahrenheit&wind_speed_unit=mph&timezone=auto&forecast_days=2"
            )
            w = _fetch_json_url(wurl, timeout=4.0)
            cur = w.get("current", {})
            daily = w.get("daily", {})
            code = int(cur.get("weather_code", 0))
            weather_obj = {
                "city": city,
                "temp_f": int(round(float(cur.get("temperature_2m", 0)))),
                "feels_f": int(round(float(cur.get("apparent_temperature", 0)))),
                "wind_mph": int(round(float(cur.get("wind_speed_10m", 0)))),
                "humidity": int(round(float(cur.get("relative_humidity_2m", 0)))),
                "is_day": bool(cur.get("is_day", 1)),
                "code": code,
                "cond": _WMO_TEXT.get(code, "CLOUDY"),
                "high_f": int(round(float(daily.get("temperature_2m_max", [0])[0]))),
                "low_f": int(round(float(daily.get("temperature_2m_min", [0])[0]))),
                "precip_pct": int(round(float(daily.get("precipitation_probability_max", [0])[0] or 0))),
                "sunrise": str(daily.get("sunrise", [""])[0])[-5:],
                "sunset": str(daily.get("sunset", [""])[0])[-5:],
            }
            with _live_lock:
                _live_cache["weather"] = weather_obj
                _live_cache["weather_ts"] = now
        except Exception:
            with _live_lock:
                _live_cache["weather_ts"] = now - 540.0

    if need_flights:
        try:
            fl = _fetch_json_url(f"https://api.adsb.lol/v2/point/{lat:.4f}/{lon:.4f}/100", timeout=4.0)
            ac_list = fl.get("ac", [])
            parsed = []
            ground_cnt = 0
            for a in ac_list:
                alat, alon = a.get("lat"), a.get("lon")
                if alat is None or alon is None:
                    continue
                alt = a.get("alt_baro")
                is_air = isinstance(alt, (int, float)) and alt > 200
                if not is_air:
                    ground_cnt += 1
                    continue
                dist = _haversine_nm(lat, lon, float(alat), float(alon))
                callsign = str(a.get("flight") or a.get("r") or a.get("hex") or "UNKN").strip()
                parsed.append({
                    "callsign": callsign[:10],
                    "type": str(a.get("t") or "---")[:6],
                    "alt": int(alt),
                    "ground": False,
                    "gs": int(round(float(a.get("gs") or 0))),
                    "track": int(round(float(a.get("track") or 0))),
                    "dist_nm": round(dist, 1),
                    "lat": round(float(alat), 4),
                    "lon": round(float(alon), 4),
                })
            parsed.sort(key=lambda x: x["dist_nm"])
            near_air = sum(1 for x in parsed if x["dist_nm"] <= 38.0)
            range_nm = 40 if near_air >= 3 else 100
            in_scope = [x for x in parsed if x["dist_nm"] <= range_nm]
            with _live_lock:
                _live_cache["flights"] = {
                    "count": len(parsed) + ground_cnt,
                    "airborne": len(parsed),
                    "ground": ground_cnt,
                    "range_nm": range_nm,
                    "home": [lat, lon],
                    "aircraft": in_scope[:16],
                }
                _live_cache["flights_ts"] = now
        except Exception:
            with _live_lock:
                _live_cache["flights_ts"] = now - 8.0

    with _live_lock:
        return {
            "home": {"lat": lat, "lon": lon, "city": city},
            "iss": _live_cache["iss"],
            "iss_trail": list(_live_cache["iss_trail"]),
            "weather": _live_cache["weather"],
            "flights": _live_cache["flights"],
            "ts": int(now),
        }


@app.get("/api/live_desk")
async def api_live_desk():
    return JSONResponse(await asyncio.to_thread(_refresh_live_desk))


@app.get("/api/life_rpg")
async def api_life_rpg():
    snap = engine.snapshot()
    with _live_lock:
        weather = _live_cache.get("weather")
    return JSONResponse(await asyncio.to_thread(life_rpg.get_life_snapshot, snap, weather))


@app.post("/api/life_rpg/event")
async def api_life_rpg_event(body: dict[str, Any]):
    ev = str(body.get("event", ""))
    if not ev:
        raise HTTPException(status_code=400, detail="Missing event")
    prof = await asyncio.to_thread(life_rpg.record_cross_event, ev, body.get("value", 1))
    return JSONResponse({"ok": True, "profile": prof})


@app.get("/api/game/{game_id}")
async def api_game_get(game_id: str):
    return JSONResponse(await asyncio.to_thread(life_rpg.load_game_save, game_id))


@app.post("/api/game/{game_id}")
async def api_game_save(game_id: str, body: dict[str, Any]):
    try:
        await asyncio.to_thread(life_rpg.write_game_save, game_id, body)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    return {"ok": True}


@app.get("/api/starforge")
async def api_starforge_get():
    return JSONResponse(await asyncio.to_thread(life_rpg.load_game_save, "starforge"))


@app.post("/api/starforge")
async def api_starforge_save(body: dict[str, Any]):
    try:
        await asyncio.to_thread(life_rpg.write_game_save, "starforge", body)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    return {"ok": True}


@app.post("/api/command")
async def api_command(body: dict[str, Any]):
    action = str(body.get("action", ""))
    if not action:
        raise HTTPException(status_code=400, detail="Missing action")
    engine.enqueue(action, body)
    return {"ok": True}


@app.get("/sounds")
async def sounds_manager_page():
    return FileResponse(STATIC_DIR / "sounds.html")


@app.get("/api/sounds/devices")
async def api_sounds_devices():
    cfg = load_deck_config()
    routing = cfg.get("sfx_routing", {})
    return {
        "devices": _list_sd_outputs(),
        "primary": routing.get("primary", ""),
        "secondary": routing.get("secondary", ""),
        "volume": routing.get("volume", 0.85),
    }


@app.post("/api/sounds/routing")
async def api_sounds_routing(body: dict[str, Any]):
    cfg = load_deck_config()
    cur = cfg.get("sfx_routing", {})
    if body.get("keep_devices"):
        primary = str(cur.get("primary", ""))
        secondary = str(cur.get("secondary", ""))
    else:
        primary = str(body.get("primary", ""))
        secondary = str(body.get("secondary", ""))
    cfg["sfx_routing"] = {
        "primary": primary,
        "secondary": secondary,
        "volume": max(0.05, min(1.5, float(body.get("volume", cur.get("volume", 0.85))))),
    }
    save_deck_config(cfg)
    return {"ok": True}


@app.post("/api/sounds/upload")
async def api_sounds_upload(
    file: UploadFile = File(...),
    slot_id: str = Form(...),
    label: str = Form("CUSTOM SFX"),
    sub: str = Form("CUSTOM"),
):
    SOUNDS_DIR.mkdir(parents=True, exist_ok=True)
    raw = await file.read()
    if not raw or len(raw) > 20 * 1024 * 1024:
        raise HTTPException(status_code=400, detail="File empty or >20MB")

    import re, shutil
    safe_stem = re.sub(r"[^a-zA-Z0-9_-]+", "_", Path(file.filename or "clip").stem).strip("_")[:28] or "clip"
    tmp_path = SOUNDS_DIR / f"_tmp_{int(time.time())}{Path(file.filename or '.mp3').suffix or '.mp3'}"
    wav_name = f"custom_{safe_stem}.wav"
    out_wav = SOUNDS_DIR / wav_name
    tmp_path.write_bytes(raw)

    try:
        ffmpeg = shutil.which("ffmpeg")
        if ffmpeg:
            proc = await asyncio.to_thread(
                subprocess.run,
                [ffmpeg, "-y", "-i", str(tmp_path), "-ac", "2", "-ar", "44100", "-sample_fmt", "s16", str(out_wav)],
                stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=15,
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
            )
            if proc.returncode != 0 or not out_wav.exists():
                raise HTTPException(status_code=400, detail="ffmpeg conversion failed")
        elif tmp_path.suffix.lower() == ".wav":
            tmp_path.replace(out_wav)
        else:
            raise HTTPException(status_code=400, detail="ffmpeg not found for non-WAV upload")
    finally:
        if tmp_path.exists():
            tmp_path.unlink(missing_ok=True)

    cfg = load_deck_config()
    updated = False
    for b in cfg.get("buttons", []):
        if b.get("id") == slot_id:
            b["label"] = label.strip().upper()[:14] or "CUSTOM"
            b["sub"] = sub.strip().upper()[:16] or "MEME SFX"
            b["file"] = wav_name
            updated = True
            break
    if not updated:
        raise HTTPException(status_code=404, detail="SFX slot not found")
    save_deck_config(cfg)
    await api_reload_clients()
    return {"ok": True, "file": wav_name}


@app.get("/api/deck/buttons")
async def api_deck_buttons():
    cfg = load_deck_config()
    return {"buttons": cfg.get("buttons", []), "game_themes": cfg.get("game_themes", {})}


@app.post("/api/deck/trigger")
async def api_deck_trigger(body: dict[str, Any]):
    btn_id = str(body.get("id", ""))
    cfg = load_deck_config()
    btn = next((b for b in cfg.get("buttons", []) if b.get("id") == btn_id), None)
    if not btn:
        raise HTTPException(status_code=404, detail="Button not found")
    msg = await asyncio.to_thread(run_deck_step, btn, engine)
    return {"ok": True, "id": btn_id, "message": msg, "type": btn.get("type")}


@app.get("/api/deck/snapshot/{btn_id}")
async def api_deck_snapshot(btn_id: str):
    cfg = load_deck_config()
    btn = next((b for b in cfg.get("buttons", []) if b.get("id") == btn_id and b.get("type") == "snapshot"), None)
    if not btn or not btn.get("url"):
        raise HTTPException(status_code=404, detail="Snapshot button not found")

    def _fetch() -> bytes:
        req = urllib.request.Request(btn["url"])
        auth = btn.get("auth")
        if auth:
            req.add_header("Authorization", "Basic " + base64.b64encode(str(auth).encode("utf-8")).decode("ascii"))
        ctx = ssl._create_unverified_context()
        with urllib.request.urlopen(req, timeout=3.5, context=ctx) as resp:
            return resp.read()

    try:
        data = await asyncio.to_thread(_fetch)
        return Response(content=data, media_type="image/jpeg", headers={"Cache-Control": "no-store"})
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"Camera unreachable: {exc}")


@app.get("/api/windows")
async def api_windows():
    return {"windows": list_capturable_windows()}


@app.get("/api/clipboard_yt")
async def api_clipboard_yt():
    clip = await asyncio.to_thread(read_windows_clipboard_text)
    vid = _extract_yt_id(clip)
    return {"video_id": vid, "raw": clip[:120] if vid else ""}


@app.get("/api/window_frame/{hwnd}")
async def api_window_frame(hwnd: int, max_w: int = 1280, crop: str = "none"):
    frame = await asyncio.to_thread(capture_window_jpeg, hwnd, max_w, 76, crop)
    if not frame:
        raise HTTPException(status_code=404, detail="Window unavailable")
    return Response(content=frame, media_type="image/jpeg", headers={"Cache-Control": "no-store"})


@app.get("/stream/window/{hwnd}")
async def stream_window(hwnd: int, fps: int = 16, max_w: int = 1120):
    delay = 1.0 / max(4, min(25, fps))

    async def gen():
        while True:
            t0 = time.monotonic()
            frame = await asyncio.to_thread(capture_window_jpeg, hwnd, max_w, 72)
            if not frame:
                await asyncio.sleep(0.4)
                continue
            yield (
                b"--frame\r\n"
                b"Content-Type: image/jpeg\r\n"
                b"Content-Length: " + str(len(frame)).encode("ascii") + b"\r\n\r\n"
                + frame
                + b"\r\n"
            )
            elapsed = time.monotonic() - t0
            if elapsed < delay:
                await asyncio.sleep(delay - elapsed)

    return StreamingResponse(gen(), media_type="multipart/x-mixed-replace; boundary=frame")


_ws_clients: set[WebSocket] = set()


@app.post("/api/reload_clients")
async def api_reload_clients():
    dead = []
    for client in list(_ws_clients):
        try:
            await client.send_text(json.dumps({"event": "reload"}))
        except Exception:
            dead.append(client)
    for d in dead:
        _ws_clients.discard(d)
    return {"ok": True, "notified": len(_ws_clients)}


@app.websocket("/ws")
async def ws_endpoint(ws: WebSocket):
    await ws.accept()
    _ws_clients.add(ws)

    async def sender():
        while True:
            await ws.send_text(json.dumps(engine.snapshot()))
            await asyncio.sleep(0.065)

    async def receiver():
        while True:
            raw = await ws.receive_text()
            try:
                msg = json.loads(raw)
                action = msg.get("action")
                if action:
                    engine.enqueue(action, msg)
            except Exception:
                pass

    send_task = asyncio.create_task(sender())
    recv_task = asyncio.create_task(receiver())
    try:
        done, pending = await asyncio.wait(
            [send_task, recv_task], return_when=asyncio.FIRST_COMPLETED
        )
        for p in pending:
            p.cancel()
        for d in done:
            try:
                d.result()
            except Exception:
                pass
    except WebSocketDisconnect:
        send_task.cancel()
        recv_task.cancel()
    finally:
        _ws_clients.discard(ws)


if STATIC_DIR.exists():
    app.mount("/static", StaticFiles(directory=str(STATIC_DIR)), name="static")


if __name__ == "__main__":
    import uvicorn
    # pythonw.exe (used by Windows Task Scheduler) sets stdout/stderr to None, which crashes uvicorn's tty check
    if sys.stdout is None:
        sys.stdout = open(BASE_DIR / "server.log", "a", encoding="utf-8", buffering=1)
    if sys.stderr is None:
        sys.stderr = open(BASE_DIR / "server.err.log", "a", encoding="utf-8", buffering=1)
    port = int(os.environ.get("SHIELD_DECK_PORT", "8765"))
    uvicorn.run(app, host="0.0.0.0", port=port, log_level="warning", log_config=None)
