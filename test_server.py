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
    for asset in ("nixie_bg.jpg", "ghibli_bg.jpg", "cyberpunk_bg.jpg"):
        data = _get(f"/static/assets/{asset}")
        assert len(data) > 50_000, f"{asset} unexpectedly small"
    state = json.loads(_get("/api/state").decode("utf-8"))
    ids = [c["id"] for c in state["channels"]]
    assert ids == ["master", "discord", "game", "media", "mic"], f"Bad channels: {ids}"
    wins = json.loads(_get("/api/windows").decode("utf-8"))["windows"]
    assert isinstance(wins, list)
    frame_info = "none"
    if wins:
        jpg = _get(f"/api/window_frame/{wins[0]['hwnd']}")
        assert jpg[:2] == b"\xff\xd8" and len(jpg) > 5_000, "Invalid JPEG frame"
        frame_info = f"{wins[0]['title'][:24]!r} ({len(jpg)//1024} KB JPEG)"
    print(f"OK: {len(ids)} channels, output={state['output_name']!r}, {len(wins)} windows, sample={frame_info}")


if __name__ == "__main__":
    main()
