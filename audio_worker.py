#!/usr/bin/env python3
"""Single-threaded Windows WASAPI audio worker for Hyperion Shield Deck.

Runs isolated in its own process with manual GC strictly on the COM thread so
comtypes/pycaw can NEVER suffer cross-thread Release() access violations.
Reads JSON command lines on stdin; emits JSON state lines on stdout (~25 Hz).
"""
from __future__ import annotations

import ctypes
import gc
import json
import queue
import sys
import threading
import time
import warnings
from typing import Any

import comtypes
from ctypes import POINTER, cast, HRESULT, c_wchar_p, c_int
from comtypes import GUID, IUnknown, COMMETHOD
from pycaw.pycaw import AudioUtilities, IAudioEndpointVolume, IAudioMeterInformation, ISimpleAudioVolume

# Perceptual logarithmic audio taper for per-app WASAPI sliders (ISimpleAudioVolume is linear).
# pos^1.8 makes 50% feel genuinely half as loud and makes small adjustments clearly audible.
PER_APP_TAPER = 1.8


def _pos_to_linear(pos: float) -> float:
    p = max(0.0, min(1.0, float(pos)))
    return p ** PER_APP_TAPER


def _linear_to_pos(lin: float) -> float:
    v = max(0.0, min(1.0, float(lin)))
    return v ** (1.0 / PER_APP_TAPER)


class IPolicyConfig(IUnknown):
    _iid_ = GUID("{f8679f50-850a-41cf-9c72-430f290290c8}")
    _methods_ = [
        COMMETHOD([], HRESULT, "GetMixFormat"),
        COMMETHOD([], HRESULT, "GetDeviceFormat"),
        COMMETHOD([], HRESULT, "ResetDeviceFormat"),
        COMMETHOD([], HRESULT, "SetDeviceFormat"),
        COMMETHOD([], HRESULT, "GetProcessingPeriod"),
        COMMETHOD([], HRESULT, "SetProcessingPeriod"),
        COMMETHOD([], HRESULT, "GetShareMode"),
        COMMETHOD([], HRESULT, "SetShareMode"),
        COMMETHOD([], HRESULT, "GetPropertyValue"),
        COMMETHOD([], HRESULT, "SetPropertyValue"),
        COMMETHOD([], HRESULT, "SetDefaultEndpoint", (["in"], c_wchar_p, "wszDeviceId"), (["in"], c_int, "eRole")),
        COMMETHOD([], HRESULT, "SetEndpointVisibility"),
    ]


CLSID_PolicyConfigClient = GUID("{870af99c-171d-4f9e-af0d-e63df40c2bc9}")


def _cycle_default_playback() -> str | None:
    """Switch Windows default playback device to the next active render endpoint."""
    try:
        render_devs = []
        for d in AudioUtilities.GetAllDevices():
            if not d:
                continue
            st = str(getattr(d, "state", "")).lower()
            df = str(getattr(d, "data_flow", "")).lower()
            if "active" in st and ("render" in df or df == "0" or "output" in df):
                render_devs.append(d)
        if not render_devs:
            # Fallback: filter active devices that look like playback endpoints (exclude mics/inputs)
            for d in AudioUtilities.GetAllDevices():
                if d and "active" in str(getattr(d, "state", "")).lower():
                    fn = (d.FriendlyName or "").lower()
                    if not any(k in fn for k in ("microphone", "mic", "analogue 1", "line in", "input", "broadcast")):
                        render_devs.append(d)
        if len(render_devs) < 2:
            return None
        cur = AudioUtilities.GetSpeakers()
        cur_id = getattr(cur, "id", None)
        ids = [d.id for d in render_devs]
        idx = (ids.index(cur_id) + 1) % len(render_devs) if cur_id in ids else 0
        nxt = render_devs[idx]
        pc = comtypes.CoCreateInstance(CLSID_PolicyConfigClient, interface=IPolicyConfig)
        for role in (0, 1, 2):  # Console, Multimedia, Communications
            pc.SetDefaultEndpoint(nxt.id, role)
        return nxt.FriendlyName or "Switched Output"
    except Exception as exc:
        _log_debug(f"CYCLE_OUTPUT_ERR: {exc}")
        return None

warnings.filterwarnings("ignore", category=UserWarning, module="pycaw")

DISCORD_PROCS = {"discord.exe", "discordptb.exe", "discordcanary.exe", "vesktop.exe"}
MEDIA_PROCS = {
    "chrome.exe", "msedge.exe", "firefox.exe", "brave.exe", "opera.exe", "vivaldi.exe",
    "spotify.exe", "vlc.exe", "mpv.exe", "applemusic.exe", "tidal.exe", "foobar2000.exe",
}
IGNORE_GAME_PROCS = {
    "system", "audiodg.exe", "svchost.exe", "shellexperiencehost.exe",
    "searchhost.exe", "explorer.exe", "nvidia broadcast.exe", "nvcontainer.exe",
}
LAUNCHER_PROCS = {
    "steam.exe", "steamwebhelper.exe", "battle.net.exe", "epicgameslauncher.exe",
    "eadesktop.exe", "riotclientservices.exe", "upc.exe", "galaxyclient.exe",
    "xboxpcapp.exe", "playnite.desktopapp.exe",
}
LOG_PATH = __file__.rsplit("\\", 1)[0] + "\\audio_debug.log" if "\\" in __file__ else "audio_debug.log"


def _log_debug(msg: str) -> None:
    try:
        ts = time.strftime("%Y-%m-%d %H:%M:%S")
        with open(LOG_PATH, "a", encoding="utf-8") as fh:
            fh.write(f"[{ts}] {msg}\n")
    except Exception:
        pass

VK_MEDIA_NEXT_TRACK = 0xB0
VK_MEDIA_PREV_TRACK = 0xB1
VK_MEDIA_PLAY_PAUSE = 0xB3
KEYEVENTF_EXTENDEDKEY = 0x0001
KEYEVENTF_KEYUP = 0x0002

user32 = ctypes.windll.user32


def send_media_key(vk_code: int) -> None:
    user32.keybd_event(vk_code, 0, KEYEVENTF_EXTENDEDKEY, 0)
    user32.keybd_event(vk_code, 0, KEYEVENTF_EXTENDEDKEY | KEYEVENTF_KEYUP, 0)


def _clean_proc_label(proc_name: str) -> str:
    stem = proc_name.rsplit(".", 1)[0] if "." in proc_name else proc_name
    mapping = {
        "chrome": "CHROME", "msedge": "EDGE", "firefox": "FIREFOX", "brave": "BRAVE",
        "spotify": "SPOTIFY", "discord": "DISCORD", "discordptb": "DISCORD",
        "discordcanary": "DISCORD", "vesktop": "DISCORD", "steam": "STEAM",
        "steamwebhelper": "STEAM", "vlc": "VLC", "mpv": "MPV",
    }
    return mapping.get(stem.lower(), stem.upper()[:12])


def _clean_output_label(name: str) -> str:
    if not name:
        return "SPEAKERS"
    low = name.lower()
    if "focusrite" in low or "scarlett" in low:
        return "FOCUSRITE USB"
    if "aw3423dw" in low or "dell" in low:
        return "ALIENWARE OLED"
    if "realtek" in low:
        return "REALTEK AUDIO"
    if "broadcast" in low:
        return "NV BROADCAST"
    return name[:14].upper()


def _get_endpoint_handles():
    spk_vol = spk_meter = mic_vol = mic_meter = None
    spk_name = "Speakers"
    mic_name = "Microphone"
    try:
        speakers = AudioUtilities.GetSpeakers()
        if speakers:
            spk_name = getattr(speakers, "FriendlyName", None) or "Speakers"
            try:
                spk_vol = speakers.EndpointVolume
            except Exception:
                raw = speakers._dev if hasattr(speakers, "_dev") else speakers
                spk_vol = cast(raw.Activate(IAudioEndpointVolume._iid_, comtypes.CLSCTX_ALL, None), POINTER(IAudioEndpointVolume))
            try:
                raw = speakers._dev if hasattr(speakers, "_dev") else speakers
                spk_meter = cast(raw.Activate(IAudioMeterInformation._iid_, comtypes.CLSCTX_ALL, None), POINTER(IAudioMeterInformation))
            except Exception:
                pass
    except Exception:
        pass
    try:
        mic = AudioUtilities.GetMicrophone()
        if mic:
            raw_m = mic._dev if hasattr(mic, "_dev") else mic
            try:
                mic_vol = cast(raw_m.Activate(IAudioEndpointVolume._iid_, comtypes.CLSCTX_ALL, None), POINTER(IAudioEndpointVolume))
            except Exception:
                pass
            try:
                mic_meter = cast(raw_m.Activate(IAudioMeterInformation._iid_, comtypes.CLSCTX_ALL, None), POINTER(IAudioMeterInformation))
            except Exception:
                pass
            mic_name = getattr(mic, "FriendlyName", None) or "Microphone"
    except Exception:
        pass
    return spk_vol, spk_meter, spk_name, mic_vol, mic_meter, mic_name


def _collect_sessions() -> list[dict[str, Any]]:
    grouped: dict[str, dict[str, Any]] = {}
    try:
        raw_sessions = AudioUtilities.GetAllSessions()
    except Exception:
        raw_sessions = []
    for sess in raw_sessions:
        try:
            if not sess.Process:
                continue
            pname = sess.Process.name()
            if not pname:
                continue
            low = pname.lower()
            if low in IGNORE_GAME_PROCS:
                continue
            sv = sess._ctl.QueryInterface(ISimpleAudioVolume)
            try:
                meter = sess._ctl.QueryInterface(IAudioMeterInformation)
            except Exception:
                meter = None
            vol = float(sv.GetMasterVolume())
            muted = bool(sv.GetMute())
            entry = grouped.get(low)
            if entry is None:
                grouped[low] = {
                    "proc": low, "volumes": [sv], "meters": [meter] if meter else [],
                    "volume": vol, "muted": muted, "peak": 0.0,
                }
            else:
                entry["volumes"].append(sv)
                if meter:
                    entry["meters"].append(meter)
                entry["volume"] = max(entry["volume"], vol)
                entry["muted"] = entry["muted"] and muted
        except Exception:
            continue
    return list(grouped.values())


def _sample_peaks(sessions: list[dict[str, Any]]) -> None:
    for s in sessions:
        pmax = 0.0
        for m in s["meters"]:
            try:
                p = float(m.GetPeakValue())
                if p > pmax:
                    pmax = p
            except Exception:
                pass
        s["peak"] = pmax


def _split_buckets(sessions: list[dict[str, Any]]):
    discord = [s for s in sessions if s["proc"] in DISCORD_PROCS]
    media = [s for s in sessions if s["proc"] in MEDIA_PROCS]
    others = [s for s in sessions if s["proc"] not in DISCORD_PROCS and s["proc"] not in MEDIA_PROCS]
    return discord, media, others


def _set_group_volume(group: list[dict[str, Any]], pos: float) -> None:
    p = max(0.0, min(1.0, float(pos)))
    lin = _pos_to_linear(p)
    for s in group:
        s["volume"] = lin
        for sv in s["volumes"]:
            try:
                sv.SetMasterVolume(lin, None)
            except Exception:
                pass


def _set_group_mute(group: list[dict[str, Any]], muted: bool) -> None:
    m = 1 if muted else 0
    for s in group:
        s["muted"] = bool(muted)
        for sv in s["volumes"]:
            try:
                sv.SetMute(m, None)
            except Exception:
                pass


def main() -> None:
    # Disable automatic GC so COM pointers are ONLY ever collected on this main COM thread
    gc.disable()
    comtypes.CoInitialize()

    cmd_q: queue.Queue[dict[str, Any]] = queue.Queue()

    def stdin_reader() -> None:
        for line in sys.stdin:
            line = line.strip()
            if not line:
                continue
            try:
                cmd_q.put(json.loads(line))
            except Exception:
                pass
        cmd_q.put({"action": "__quit__"})

    threading.Thread(target=stdin_reader, daemon=True).start()

    spk_vol, spk_meter, spk_name, mic_vol, mic_meter, mic_name = _get_endpoint_handles()
    last_ep = time.monotonic()
    last_sess = 0.0
    sessions: list[dict[str, Any]] = []
    smoothed: dict[str, float] = {}
    selected_game: str | None = None
    ticks = 0

    def smooth(key: str, raw: float) -> float:
        prev = smoothed.get(key, 0.0)
        val = raw if raw >= prev else max(0.0, prev * 0.78 + raw * 0.22)
        if val < 0.004:
            val = 0.0
        smoothed[key] = val
        return round(min(1.0, val), 3)

    def pick_game(others: list[dict[str, Any]]) -> list[dict[str, Any]]:
        nonlocal selected_game
        if not others:
            return []
        # Separate real games/apps from background game launchers (Steam, Battle.net, etc.)
        real_games = [s for s in others if s["proc"] not in LAUNCHER_PROCS]
        pool = real_games if real_games else others

        # Sticky lock: keep current locked game as long as it is still running in the active pool
        if selected_game:
            for s in pool:
                if s["proc"] == selected_game:
                    return [s]

        # Otherwise choose the best candidate (prefer non-launcher, then active audio peak, then name)
        best = max(pool, key=lambda s: (s["proc"] not in LAUNCHER_PROCS, s.get("peak", 0.0) > 0.004, s.get("peak", 0.0)))
        if best["proc"] != selected_game:
            _log_debug(f"GAME_LOCK {selected_game} -> {best['proc']} (vol={best['volume']:.3f}, peak={best.get('peak',0):.3f}, pool={[x['proc'] for x in others]})")
            selected_game = best["proc"]
        return [best]

    last_logged_procs: set[str] = set()
    _log_debug("audio_worker started")

    try:
        while True:
            now = time.monotonic()
            if now - last_ep > 8.0:
                spk_vol, spk_meter, spk_name, mic_vol, mic_meter, mic_name = _get_endpoint_handles()
                last_ep = now

            cmds: list[dict[str, Any]] = []
            while True:
                try:
                    cmds.append(cmd_q.get_nowait())
                except queue.Empty:
                    break

            if any(c.get("action") == "__quit__" for c in cmds):
                break

            # Only refresh full Windows session list every 2.5s (or if empty), NEVER on every drag tick!
            if (now - last_sess) > 2.5 or not sessions:
                sessions = _collect_sessions()
                last_sess = now
                cur_procs = {s["proc"] for s in sessions}
                if cur_procs != last_logged_procs:
                    _log_debug(f"SESSIONS {[(s['proc'], round(s['volume'], 2)) for s in sessions]}")
                    last_logged_procs = cur_procs

            # Sample peaks BEFORE picking the active game so refreshed sessions never appear silent
            _sample_peaks(sessions)
            discord_s, media_s, other_s = _split_buckets(sessions)
            game_s = pick_game(other_s)

            for payload in cmds:
                action = payload.get("action")
                ch = payload.get("id")
                try:
                    if action == "set_volume":
                        v = max(0.0, min(1.0, float(payload.get("volume", 0.5))))
                        _log_debug(f"CMD set_volume ch={ch} target={game_s[0]['proc'] if ch=='game' and game_s else ch} vol={v:.3f}")
                        if ch == "master" and spk_vol:
                            spk_vol.SetMasterVolumeLevelScalar(v, None)
                        elif ch == "discord":
                            _set_group_volume(discord_s, v)
                        elif ch == "game":
                            _set_group_volume(game_s, v)
                        elif ch == "media":
                            _set_group_volume(media_s, v)
                        elif ch == "mic" and mic_vol:
                            mic_vol.SetMasterVolumeLevelScalar(v, None)
                    elif action == "toggle_mute":
                        _log_debug(f"CMD toggle_mute ch={ch}")
                        if ch == "master" and spk_vol:
                            spk_vol.SetMute(0 if bool(spk_vol.GetMute()) else 1, None)
                        elif ch == "discord" and discord_s:
                            _set_group_mute(discord_s, not discord_s[0]["muted"])
                        elif ch == "game" and game_s:
                            _set_group_mute(game_s, not game_s[0]["muted"])
                        elif ch == "media" and media_s:
                            _set_group_mute(media_s, not all(s["muted"] for s in media_s))
                        elif ch == "mic" and mic_vol:
                            mic_vol.SetMute(0 if bool(mic_vol.GetMute()) else 1, None)
                    elif action == "cycle_game" and len(other_s) > 1:
                        procs = [s["proc"] for s in other_s]
                        selected_game = procs[(procs.index(selected_game) + 1) % len(procs)] if selected_game in procs else procs[1]
                        _log_debug(f"CMD cycle_game -> {selected_game}")
                        game_s = pick_game(other_s)
                    elif action == "cycle_output":
                        switched = _cycle_default_playback()
                        _log_debug(f"CMD cycle_output -> {switched}")
                        spk_vol, spk_meter, spk_name, mic_vol, mic_meter, mic_name = _get_endpoint_handles()
                        last_ep = now
                    elif action == "media_key":
                        k = payload.get("key")
                        if k == "play_pause":
                            send_media_key(VK_MEDIA_PLAY_PAUSE)
                        elif k == "next":
                            send_media_key(VK_MEDIA_NEXT_TRACK)
                        elif k == "prev":
                            send_media_key(VK_MEDIA_PREV_TRACK)
                except Exception as exc:
                    _log_debug(f"CMD_ERR {action} {ch}: {exc}")

            m_vol, m_mute, m_peak = 0.8, False, 0.0
            try:
                if spk_vol:
                    m_vol = float(spk_vol.GetMasterVolumeLevelScalar())
                    m_mute = bool(spk_vol.GetMute())
                if spk_meter:
                    m_peak = float(spk_meter.GetPeakValue())
            except Exception:
                pass

            d_act = len(discord_s) > 0
            d_vol = _linear_to_pos(discord_s[0]["volume"]) if d_act else 1.0
            d_mute = discord_s[0]["muted"] if d_act else False
            d_peak = max((s["peak"] for s in discord_s), default=0.0)

            g_act = len(game_s) > 0
            g_vol = _linear_to_pos(game_s[0]["volume"]) if g_act else 1.0
            g_mute = game_s[0]["muted"] if g_act else False
            g_peak = game_s[0]["peak"] if g_act else 0.0
            g_sub = _clean_proc_label(game_s[0]["proc"]) if g_act else "STANDBY"

            med_act = len(media_s) > 0
            med_vol = _linear_to_pos(max((s["volume"] for s in media_s), default=1.0))
            med_mute = all(s["muted"] for s in media_s) if med_act else False
            med_peak = max((s["peak"] for s in media_s), default=0.0)
            med_sub = _clean_proc_label(max(media_s, key=lambda s: s["peak"])["proc"]) if med_act else "WEB / MUSIC"

            mic_v, mic_m, mic_p = 1.0, False, 0.0
            try:
                if mic_vol:
                    mic_v = float(mic_vol.GetMasterVolumeLevelScalar())
                    mic_m = bool(mic_vol.GetMute())
                if mic_meter:
                    mic_p = float(mic_meter.GetPeakValue())
            except Exception:
                pass

            out_state = {
                "ts": time.time(),
                "output_name": spk_name,
                "mic_name": mic_name,
                "channels": [
                    {"id": "master", "name": "MASTER", "sub": _clean_output_label(spk_name), "volume": round(m_vol, 3), "muted": m_mute, "peak": smooth("master", 0.0 if m_mute else m_peak), "active": True},
                    {"id": "discord", "name": "DISCORD", "sub": "VOICE CHAT" if d_act else "STANDBY", "volume": round(d_vol, 3), "muted": d_mute, "peak": smooth("discord", 0.0 if d_mute else d_peak), "active": d_act},
                    {"id": "game", "name": "GAME", "sub": g_sub, "volume": round(g_vol, 3), "muted": g_mute, "peak": smooth("game", 0.0 if g_mute else g_peak), "active": g_act},
                    {"id": "media", "name": "MEDIA", "sub": med_sub, "volume": round(med_vol, 3), "muted": med_mute, "peak": smooth("media", 0.0 if med_mute else med_peak), "active": med_act},
                    {"id": "mic", "name": "MIC", "sub": "MUTED" if mic_m else "LIVE INPUT", "volume": round(mic_v, 3), "muted": mic_m, "peak": smooth("mic", 0.0 if mic_m else mic_p), "active": mic_vol is not None},
                ],
                "sessions": [
                    {"proc": s["proc"], "label": _clean_proc_label(s["proc"]), "volume": round(s["volume"], 3), "muted": bool(s["muted"]), "peak": round(s["peak"], 3)}
                    for s in sessions
                ],
            }
            sys.stdout.write(json.dumps(out_state) + "\n")
            sys.stdout.flush()

            ticks += 1
            if ticks % 150 == 0:
                gc.collect()
            time.sleep(0.04)
    finally:
        sessions.clear()
        gc.collect()
        comtypes.CoUninitialize()


if __name__ == "__main__":
    main()
