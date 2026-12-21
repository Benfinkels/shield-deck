"""Quick self-check for Hyperion Shield Deck server."""
import json
import urllib.request

BASE = "http://127.0.0.1:8765"


def _get(path: str):
    with urllib.request.urlopen(BASE + path, timeout=5) as resp:
        assert resp.status == 200, f"{path} returned {resp.status}"
        return resp.read()


def main():
    html = _get("/").decode("utf-8")
    assert "Hyperion Shield Deck" in html
    assert "live_idle.js" in html and "starforge.js" in html and "desk_dungeon.js" in html
    for js in ("live_idle.js", "games/starforge.js", "games/desk_dungeon.js"):
        assert len(_get(f"/static/{js}")) > 8_000, f"{js} unexpectedly small"
    for asset in ("nixie_bg.jpg", "ghibli_bg.jpg", "cyberpunk_bg.jpg"):
        data = _get(f"/static/assets/{asset}")
        assert len(data) > 50_000, f"{asset} unexpectedly small"
    state = json.loads(_get("/api/state").decode("utf-8"))
    ids = [c["id"] for c in state["channels"]]
    assert ids == ["master", "discord", "game", "media", "mic"], f"Bad channels: {ids}"
    live = json.loads(_get("/api/live_desk").decode("utf-8"))
    assert "iss" in live and "weather" in live and "flights" in live, f"Bad live_desk: {live.keys()}"
    life = json.loads(_get("/api/life_rpg").decode("utf-8"))
    assert "realms" in life and len(life["realms"]) >= 1, f"Bad life_rpg: {life.keys()}"
    assert isinstance(json.loads(_get("/api/game/starforge").decode("utf-8")), dict)
    assert isinstance(json.loads(_get("/api/game/desk_dungeon").decode("utf-8")), dict)
    wins = json.loads(_get("/api/windows").decode("utf-8"))["windows"]
    assert isinstance(wins, list)
    frame_info = "none"
    if wins:
        jpg = _get(f"/api/window_frame/{wins[0]['hwnd']}")
        assert jpg[:2] == b"\xff\xd8" and len(jpg) > 5_000, "Invalid JPEG frame"
        frame_info = f"{wins[0]['title'][:24]!r} ({len(jpg)//1024} KB JPEG)"
    w_temp = live["weather"]["temp_f"] if live.get("weather") else "?"
    fl_cnt = live["flights"]["count"] if live.get("flights") else "?"
    print(f"OK: {len(ids)} channels, output={state['output_name']!r}, {len(wins)} windows, sample={frame_info}, weather={w_temp}F, flights={fl_cnt}, realms={len(life['realms'])}, buffs={len(life['buffs'])}")


if __name__ == "__main__":
    main()
