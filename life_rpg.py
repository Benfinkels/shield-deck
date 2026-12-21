"""Modular Life-Linked RPG Engine for Hyperion Shield Deck.

Maps locally installed games (Steam manifests + shortcuts), live desktop activity
(active game, coding IDE, Discord voice, RTX 4090 load, Sheldon status, local weather,
and late-night clock) into clean, shared RPG buffs, unlocked realms, and persistent
per-game saves under gitignored `saves/`.
"""
from __future__ import annotations

import glob
import json
import os
import re
import threading
import time
from datetime import datetime
from pathlib import Path
from typing import Any

import psutil

BASE_DIR = Path(__file__).resolve().parent
SAVES_DIR = BASE_DIR / "saves"
LEGACY_STARFORGE = BASE_DIR / "starforge_save.json"
PROFILE_FILE = SAVES_DIR / "life_profile.json"

# Data-driven Realm Archetypes unlocked dynamically from installed games.
# Adding a new realm only requires appending one entry here.
REALM_CATALOG: list[dict[str, Any]] = [
    {
        "id": "iron_crusade",
        "name": "THE IRON CRUSADE",
        "subtitle": "GRIMDARK DROP-ZONE",
        "keywords": ["warhammer", "dawn of war", "space marine", "helldivers", "squadrons", "no man's sky", "stellaris", "halo", "destiny"],
        "palette": {"sky": "#12090d", "mid": "#261218", "floor": "#1d1a1f", "accent": "#ff5733", "enemy": "#84cc16"},
        "enemies": ["Ork Boy", "Swarm Stalker", "Iron Raider", "Cult Trooper"],
        "boss": "CHAOS DREADNOUGHT",
        "bonus": "+20% CRIT DMG",
    },
    {
        "id": "spire_relics",
        "name": "SPIRE OF RELICS",
        "subtitle": "ARCANE ASCENSION",
        "keywords": ["slay the spire", "risk of rain", "shape of dreams", "hades", "deadlock", "balatro", "vampire survivors"],
        "palette": {"sky": "#0b091a", "mid": "#1b1436", "floor": "#171426", "accent": "#a855f7", "enemy": "#38bdf8"},
        "enemies": ["Spire Cultist", "Void Construct", "Lesser Wisp", "Rune Sentinel"],
        "boss": "HEART OF THE SPIRE",
        "bonus": "+25% GOLD & RELICS",
    },
    {
        "id": "hellfire_sanctum",
        "name": "HELLFIRE SANCTUM",
        "subtitle": "OBSIDIAN CITADEL",
        "keywords": ["diablo", "path of exile", "elden ring", "dark souls", "baldur", "doom", "last epoch"],
        "palette": {"sky": "#160706", "mid": "#2d0e0a", "floor": "#1c1210", "accent": "#ff7b1c", "enemy": "#f43f5e"},
        "enemies": ["Bone Knight", "Cinder Hound", "Blood Acolyte", "Ash Golem"],
        "boss": "OVERLORD OF ASH",
        "bonus": "+25% LOOT RARITY",
    },
    {
        "id": "frostheim_fjord",
        "name": "FROSTHEIM FJORD",
        "subtitle": "ANCIENT STRONGHOLD",
        "keywords": ["northgard", "manor lords", "enshrouded", "runescape", "warcraft", "skyrim", "valheim", "eldegarde", "civilization", "age of"],
        "palette": {"sky": "#07131e", "mid": "#10283d", "floor": "#142230", "accent": "#38bdf8", "enemy": "#93c5fd"},
        "enemies": ["Frost Draugr", "Shroud Stalker", "Ice Wolf", "Runic Berserker"],
        "boss": "JOTUN WARLORD",
        "bonus": "+20% MAX HP & ARMOR",
    },
    {
        "id": "wild_frontier",
        "name": "THE AMBER FRONTIER",
        "subtitle": "TAVERN & WILDS",
        "keywords": ["palworld", "7 days", "tavern master", "pummel", "minecraft", "terraria", "stardew", "factorio", "rimworld"],
        "palette": {"sky": "#091410", "mid": "#152b20", "floor": "#1a2219", "accent": "#fbbf24", "enemy": "#fb923c"},
        "enemies": ["Feral Alpha", "Night Ghoul", "Bramble Beast", "Outlaw Captain"],
        "boss": "BLOOD MOON WARDEN",
        "bonus": "+25% XP GAIN",
    },
]

CODING_PROCS = {
    "code.exe", "antigravity.exe", "cursor.exe", "pycharm64.exe",
    "windowsterminal.exe", "wt.exe", "devenv.exe", "idea64.exe",
}

_lock = threading.Lock()
_installed_cache: list[str] | None = None
_coding_cache: tuple[float, bool] = (0.0, False)
_profile_cache: dict[str, Any] | None = None
_last_tick_ts = time.monotonic()


def _ensure_saves_dir() -> None:
    SAVES_DIR.mkdir(parents=True, exist_ok=True)
    # Seamless one-time migration from legacy starforge_save.json
    new_sf = SAVES_DIR / "starforge.json"
    if LEGACY_STARFORGE.exists() and not new_sf.exists():
        try:
            new_sf.write_text(LEGACY_STARFORGE.read_text(encoding="utf-8"), encoding="utf-8")
        except Exception:
            pass


def scan_installed_games() -> list[str]:
    """Read-only scan of Steam manifests + common game shortcuts (cached once per run)."""
    global _installed_cache
    if _installed_cache is not None:
        return _installed_cache

    found: list[tuple[int, str]] = []
    lib_paths = {r"C:\Program Files (x86)\Steam\steamapps"}
    for vdf in (
        r"C:\Program Files (x86)\Steam\steamapps\libraryfolders.vdf",
        r"C:\Program Files\Steam\steamapps\libraryfolders.vdf",
    ):
        if os.path.exists(vdf):
            try:
                txt = open(vdf, encoding="utf-8", errors="ignore").read()
                for p in re.findall(r'"path"\s+"([^"]+)"', txt):
                    lib_paths.add(os.path.join(p.replace("\\\\", "\\"), "steamapps"))
            except Exception:
                pass

    for lp in sorted(lib_paths):
        if not os.path.isdir(lp):
            continue
        for acf in glob.glob(os.path.join(lp, "appmanifest_*.acf")):
            try:
                txt = open(acf, encoding="utf-8", errors="ignore").read()
                m_name = re.search(r'"name"\s+"([^"]+)"', txt)
                m_last = re.search(r'"LastPlayed"\s+"(\d+)"', txt)
                if m_name:
                    name = m_name.group(1)
                    if any(skip in name for skip in ("Steamworks", "Proton", "Redistributable", "Dedicated Server")):
                        continue
                    found.append((int(m_last.group(1)) if m_last else 0, name))
            except Exception:
                pass

    # Non-Steam shortcuts (Battle.net, Diablo, WoW, etc.)
    for root in (r"C:\ProgramData\Microsoft\Windows\Start Menu\Programs", os.path.expanduser(r"~\Desktop")):
        if not os.path.isdir(root):
            continue
        try:
            for _, _, fns in os.walk(root):
                for fn in fns:
                    if fn.lower().endswith((".lnk", ".url")):
                        found.append((1, Path(fn).stem))
        except Exception:
            pass

    found.sort(reverse=True)
    seen: set[str] = set()
    names: list[str] = []
    for _, name in found:
        key = name.lower()
        if key not in seen:
            seen.add(key)
            names.append(name)
    _installed_cache = names
    return names


def resolve_unlocked_realms() -> list[dict[str, Any]]:
    """Return Realm definitions annotated with the user's matching installed games."""
    installed = scan_installed_games()
    low_games = [(g, g.lower()) for g in installed]
    unlocked: list[dict[str, Any]] = []
    for realm in REALM_CATALOG:
        matches = [orig for orig, low in low_games if any(k in low for k in realm["keywords"])]
        entry = {
            "id": realm["id"],
            "name": realm["name"],
            "subtitle": realm["subtitle"],
            "palette": realm["palette"],
            "enemies": realm["enemies"],
            "boss": realm["boss"],
            "bonus": realm["bonus"],
            "unlocked": bool(matches) or realm["id"] == "frostheim_fjord",
            "source_games": matches[:3],
        }
        if entry["unlocked"]:
            unlocked.append(entry)
    return unlocked


def _is_coding_active() -> bool:
    global _coding_cache
    now = time.monotonic()
    if now - _coding_cache[0] < 8.0:
        return _coding_cache[1]
    active = False
    try:
        for proc in psutil.process_iter(["name"]):
            nm = (proc.info.get("name") or "").lower()
            if nm in CODING_PROCS:
                active = True
                break
    except Exception:
        pass
    _coding_cache = (now, active)
    return active


def _load_profile() -> dict[str, Any]:
    global _profile_cache
    _ensure_saves_dir()
    if _profile_cache is not None:
        return _profile_cache
    default = {
        "starforge_era": 0,
        "bosses_slain": 0,
        "warp_relics": 0,
        "dungeon_best_floor": 1,
        "coding_mins": 0.0,
        "gaming_mins": 0.0,
        "discord_mins": 0.0,
    }
    if PROFILE_FILE.exists():
        try:
            loaded = json.loads(PROFILE_FILE.read_text(encoding="utf-8"))
            if isinstance(loaded, dict):
                default.update(loaded)
        except Exception:
            pass
    _profile_cache = default
    return default


def _save_profile() -> None:
    if _profile_cache is None:
        return
    _ensure_saves_dir()
    try:
        PROFILE_FILE.write_text(json.dumps(_profile_cache, indent=2), encoding="utf-8")
    except Exception:
        pass


def load_game_save(game_id: str) -> dict[str, Any]:
    safe = re.sub(r"[^a-zA-Z0-9_-]+", "", game_id)[:32]
    if not safe:
        return {}
    _ensure_saves_dir()
    path = SAVES_DIR / f"{safe}.json"
    if path.exists():
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
            if isinstance(data, dict):
                return data
        except Exception:
            pass
    return {}


def write_game_save(game_id: str, payload: dict[str, Any]) -> None:
    safe = re.sub(r"[^a-zA-Z0-9_-]+", "", game_id)[:32]
    if not safe:
        raise ValueError("Invalid game_id")
    raw = json.dumps(payload)
    if len(raw) > 65536:
        raise ValueError("Save payload exceeds 64KB")
    _ensure_saves_dir()
    (SAVES_DIR / f"{safe}.json").write_text(raw, encoding="utf-8")


def record_cross_event(event: str, value: Any = 1) -> dict[str, Any]:
    """Cross-game progression link (e.g., Dungeon Boss -> Starforge Warp Relic)."""
    with _lock:
        prof = _load_profile()
        if event == "boss_slain":
            prof["bosses_slain"] = int(prof.get("bosses_slain", 0)) + 1
            prof["warp_relics"] = int(prof.get("warp_relics", 0)) + 1
        elif event == "starforge_era":
            prof["starforge_era"] = max(int(prof.get("starforge_era", 0)), int(value or 0))
        elif event == "dungeon_floor":
            prof["dungeon_best_floor"] = max(int(prof.get("dungeon_best_floor", 1)), int(value or 1))
        _save_profile()
        return dict(prof)


def get_life_snapshot(audio_state: dict[str, Any], weather: dict[str, Any] | None) -> dict[str, Any]:
    """Compute live life buffs + passive activity minutes + unlocked realms."""
    global _last_tick_ts
    channels = {c.get("id"): c for c in audio_state.get("channels", [])}
    tele = audio_state.get("telemetry", {}) or {}
    game_ch = channels.get("game", {})
    disc_ch = channels.get("discord", {})

    gaming_active = bool(game_ch.get("active"))
    active_game_name = str(game_ch.get("sub") or "STANDBY") if gaming_active else ""
    discord_party = bool(disc_ch.get("active")) and not bool(tele.get("discord_mic_muted"))
    coding_active = _is_coding_active()
    gpu_temp = tele.get("gpu_temp") or 0
    gpu_util = tele.get("gpu_util") or 0
    gpu_overdrive = (gpu_temp >= 58) or (gpu_util >= 55)
    sheldon_awake = bool(tele.get("sheldon_online"))
    hour = datetime.now().hour
    blood_moon = 0 <= hour < 5

    w_code = int((weather or {}).get("code", 0) or 0)
    if w_code >= 71 and w_code <= 86:
        weather_mod = "frost"
    elif (51 <= w_code <= 69) or (80 <= w_code <= 99):
        weather_mod = "storm"
    else:
        weather_mod = "clear"

    # Accumulate real desk activity minutes softly whenever polled
    with _lock:
        prof = _load_profile()
        now = time.monotonic()
        dt_mins = min(1.0, max(0.0, (now - _last_tick_ts) / 60.0))
        _last_tick_ts = now
        dirty = False
        if gaming_active and dt_mins > 0:
            prof["gaming_mins"] = round(float(prof.get("gaming_mins", 0.0)) + dt_mins, 2)
            dirty = True
        if coding_active and dt_mins > 0:
            prof["coding_mins"] = round(float(prof.get("coding_mins", 0.0)) + dt_mins, 2)
            dirty = True
        if discord_party and dt_mins > 0:
            prof["discord_mins"] = round(float(prof.get("discord_mins", 0.0)) + dt_mins, 2)
            dirty = True
        if dirty and int(now) % 60 < 15:
            _save_profile()
        prof_copy = dict(prof)

    active_buffs: list[dict[str, str]] = []
    if discord_party:
        active_buffs.append({"id": "discord", "label": "DISCORD PARTY", "effect": "+2 ALLIES / WINGMEN", "col": "#818cf8"})
    if coding_active:
        active_buffs.append({"id": "coding", "label": "TECHNOMANCER", "effect": "+50% SCI / +CRIT", "col": "#00f0ff"})
    if gaming_active:
        active_buffs.append({"id": "gaming", "label": active_game_name[:14], "effect": "COMBAT FOCUS", "col": "#f97316"})
    if gpu_overdrive:
        active_buffs.append({"id": "overdrive", "label": "4090 OVERDRIVE", "effect": "+25% SPEED", "col": "#ff453a"})
    if blood_moon:
        active_buffs.append({"id": "blood_moon", "label": "BLOOD MOON", "effect": "2X LOOT & ELITES", "col": "#f43f5e"})
    if weather_mod == "frost":
        active_buffs.append({"id": "frost", "label": "BOSTON FROST", "effect": "+ICE CRIT", "col": "#38bdf8"})
    elif weather_mod == "storm":
        active_buffs.append({"id": "storm", "label": "STORM SURGE", "effect": "+LIGHTNING", "col": "#facc15"})
    if sheldon_awake:
        active_buffs.append({"id": "sheldon", "label": "SHELDON AI", "effect": "+15% XP", "col": "#22c55e"})

    return {
        "buffs": active_buffs,
        "flags": {
            "discord_party": discord_party,
            "coding_overclock": coding_active,
            "gaming_active": gaming_active,
            "active_game": active_game_name,
            "gpu_overdrive": gpu_overdrive,
            "blood_moon": blood_moon,
            "weather_mod": weather_mod,
            "sheldon_awake": sheldon_awake,
        },
        "realms": resolve_unlocked_realms(),
        "profile": prof_copy,
    }
