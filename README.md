# Shield Deck

Turn an old Android tablet (tested on a 2015 **NVIDIA Shield Tablet K1**, Android 7.0) into a **zero-focus-steal, animated 60 fps Windows WASAPI volume mixer, live VU monitor, and video/control deck** over a single USB cable.

## Live Captures

| Nixie Tube & Warm Analog Hi-Fi | Studio Ghibli Twilight Workshop | Cyberpunk OLED Synth Console |
| :---: | :---: | :---: |
| ![Nixie Theme](docs/theme_nixie.png) | ![Ghibli Theme](docs/theme_ghibli.png) | ![Cyberpunk Theme](docs/theme_cyberpunk.png) |

## Features
- **Zero-Focus-Steal Gaming Mixer:** Runs over USB (`adb reverse`) instead of moving your Windows cursor — tapping faders or mute buttons never alt-tabs exclusive-fullscreen games.
- **Per-App Windows WASAPI Control (`pycaw`):** Multi-touch faders + live audio peak VU meters for **Master**, **Discord**, **Active Game** (auto-locks onto running games ahead of launchers like Steam/Battle.net), **Media / Browser**, and **Mic** — isolated in a single-threaded COM worker ([audio_worker.py](audio_worker.py)) so the FastAPI server stays crash-free.
- **3 Swipeable Animated Themes:** Swipe left/right (or tap top pills) between **Nixie** (flickering vacuum-tube clock + dual analog VU needle), **Ghibli** (drifting clouds, flickering lanterns, golden fireflies, blinking soot sprites), and **Cyberpunk** (fiber-optic circuit tracers + live spectrum bus).
- **Video Deck Mode:** Play any copied YouTube URL natively at 60 fps (`PLAY YOUTUBE FROM CLIPBOARD`), mirror Chrome Picture-in-Picture (keeping audio in your PC headphones), or smart-crop a browser window (`CROP: YT` / `FILL`) beside live volume sliders.
- **True Fullscreen Android Kiosk APK:** Minimal zero-dependency native WebView wrapper ([android_kiosk/MainActivity.java](android_kiosk/MainActivity.java)) that hides status/navigation/URL bars and keeps the screen awake.

## Quick Start (Windows 10/11)
1. Install Python dependencies:
   ```powershell
   pip install fastapi uvicorn pycaw comtypes websockets pillow psutil
   ```
2. Enable **USB Debugging** on your Android tablet and connect via USB.
3. Build & install the fullscreen kiosk APK (requires Android SDK `build-tools` + JDK):
   ```powershell
   .\android_kiosk\build_and_install.ps1
   ```
4. Launch the deck:
   ```powershell
   .\start_deck.ps1
   ```
   Or register a Windows logon startup task so it runs silently in the background on every boot.
