/* Hyperion Shield Deck — Animated 3-Theme Multi-Touch Mixer & Window Cast Engine
   ES6-safe for Chrome 119 and legacy WebView compatibility. */
(function () {
  "use strict";

  var THEMES = ["nixie", "ghibli", "cyberpunk"];
  var currentTheme = localStorage.getItem("shield_deck_theme") || "nixie";
  if (THEMES.indexOf(currentTheme) === -1) currentTheme = "nixie";

  var CHANNELS = [
    { id: "master", name: "MASTER", sub: "SPEAKERS", volume: 0.8, muted: false, peak: 0, active: true },
    { id: "discord", name: "DISCORD", sub: "STANDBY", volume: 1.0, muted: false, peak: 0, active: false },
    { id: "game", name: "GAME", sub: "STANDBY", volume: 1.0, muted: false, peak: 0, active: false },
    { id: "media", name: "MEDIA", sub: "WEB / MUSIC", volume: 1.0, muted: false, peak: 0, active: false },
    { id: "mic", name: "MIC", sub: "LIVE INPUT", volume: 1.0, muted: false, peak: 0, active: true }
  ];

  var channelMap = {};
  var peakHolds = {};
  var draggingChannels = {}; // id -> { lastSent, vol }
  var ws = null;
  var wsConnected = false;
  var castHwnd = null;
  var castFull = false;
  var castActive = false;
  var currentMode = "mixer"; // "mixer" | "deck" | "video"
  var deckButtons = [];
  var lastOutputLabel = "SPEAKERS";
  var sheldonOnline = null;
  var activeSnapBtn = null;
  var snapTimer = null;
  var toastTimer = null;
  var castMode = "window"; // "window" or "youtube"
  var castCrop = "yt"; // "yt" | "theater" | "chromeless" | "none"
  var castFill = true;
  var castOverlayTimer = null;
  var castLoopActive = false;
  var castFramePending = false;

  var ICON_PATHS = {
    gamepad: "M6 9h4v2H8v2H6v-2H4V9h2zm11 1a1.5 1.5 0 1 1 0 3 1.5 1.5 0 0 1 0-3zm-2.5-2a1.5 1.5 0 1 1 0 3 1.5 1.5 0 0 1 0-3zM5.5 6h13A4.5 4.5 0 0 1 23 10.5l-1 5.5a3 3 0 0 1-5.2 1.5L15 15.5H9l-1.8 2A3 3 0 0 1 2 16l-1-5.5A4.5 4.5 0 0 1 5.5 6z",
    speaker: "M3 9v6h4l5 5V4L7 9H3zm13.5 3a4.5 4.5 0 0 0-2.5-4.03v8.05A4.47 4.47 0 0 0 16.5 12zM14 3.23v2.06a7 7 0 0 1 0 13.42v2.06a9 9 0 0 0 0-17.54z",
    film: "M18 4l2 4h-3l-2-4h-2l2 4h-3l-2-4H8l2 4H7L5 4H4a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V4h-4z",
    headset: "M12 3a9 9 0 0 0-9 9v7a2 2 0 0 0 2 2h3v-8H5v-1a7 7 0 0 1 14 0v1h-3v8h3a2 2 0 0 0 2-2v-7a9 9 0 0 0-9-9z",
    mic: "M12 14a3 3 0 0 0 3-3V6a3 3 0 0 0-6 0v5a3 3 0 0 0 3 3zm5-3a5 5 0 0 1-10 0H5a7 7 0 0 0 6 6.92V21h2v-3.08A7 7 0 0 0 19 11h-2z",
    sparkles: "M12 2l2.2 6.2L20.5 10l-6.3 1.8L12 18l-2.2-6.2L3.5 10l6.3-1.8L12 2zm7 13l1.1 2.9L23 19l-2.9 1.1L19 23l-1.1-2.9L15 19l2.9-1.1L19 15z",
    globe: "M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20zm6.9 6h-3a15.6 15.6 0 0 0-1.4-3.6A8 8 0 0 1 18.9 8zM12 4c.8 1.2 1.5 2.5 1.9 4h-3.8c.4-1.5 1.1-2.8 1.9-4zM4.3 14a8 8 0 0 1 0-4h3.4a16.5 16.5 0 0 0 0 4H4.3zm.8 2h3a15.6 15.6 0 0 0 1.4 3.6A8 8 0 0 1 5.1 16zm3-8h-3a8 8 0 0 1 4.4-3.6A15.6 15.6 0 0 0 8.1 8zm3.9 12c-.8-1.2-1.5-2.5-1.9-4h3.8c-.4 1.5-1.1 2.8-1.9 4zm2.3-6H9.7a14.7 14.7 0 0 1 0-4h4.6a14.7 14.7 0 0 1 0 4zm.3 5.6A15.6 15.6 0 0 0 16 16h3a8 8 0 0 1-4.4 3.6zM16.3 14a16.5 16.5 0 0 0 0-4h3.4a8 8 0 0 1 0 4h-3.4z",
    terminal: "M4 5a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2H4zm2.5 4.2l3.8 2.8-3.8 2.8V13l1.6-1-1.6-1V9.2zM12 14h5v1.6h-5V14z",
    cpu: "M9 2v2H7a3 3 0 0 0-3 3v2H2v2h2v2H2v2h2v2a3 3 0 0 0 3 3h2v2h2v-2h2v2h2v-2h2a3 3 0 0 0 3-3v-2h2v-2h-2v-2h2V9h-2V7a3 3 0 0 0-3-3h-2V2h-2v2h-2V2H9zm-1 6h8v8H8V8z",
    power: "M11 3h2v10h-2V3zm4.8 2.4l-1.4 1.4A6 6 0 1 1 9.6 6.8L8.2 5.4A8 8 0 1 0 15.8 5.4z",
    camera: "M9 4L7.2 6H4a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-3.2L15 4H9zm3 5a4.5 4.5 0 1 1 0 9 4.5 4.5 0 0 1 0-9z",
    home: "M12 3l9 8h-3v9h-5v-6h-2v6H6v-9H3l9-8z",
    layers: "M12 2L2 7l10 5 10-5-10-5zm0 8.5L4.5 6.8 2 8l10 5 10-5-2.5-1.2L12 10.5zm0 4.5L4.5 11.3 2 12.5l10 5 10-5-2.5-1.2L12 15z",
    play: "M6 5l9 7-9 7V5zm10 0h2.5v14H16V5z",
    next: "M16 6h2v12h-2zm-10 0l8.5 6L6 18V6z",
    mute: "M16.5 12a4.5 4.5 0 0 0-2.5-4.03v2.21l2.45 2.45c.03-.2.05-.41.05-.63zm2.5 0c0 .94-.2 1.82-.54 2.64l1.51 1.51A8.8 8.8 0 0 0 21 12c0-4.28-2.99-7.86-7-8.77v2.06c2.89.86 5 3.54 5 6.71zM4.27 3L3 4.27 7.73 9H3v6h4l5 5v-6.73l4.25 4.25c-.67.52-1.42.93-2.25 1.18v2.06a9 9 0 0 0 3.69-1.81L19.73 21 21 19.73 4.27 3z",
    lock: "M18 10h-1V7a5 5 0 0 0-10 0v3H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8a2 2 0 0 0-2-2zm-9-3a3 3 0 0 1 6 0v3H9V7z"
  };

  // Animation state
  var masterPeak = 0;
  var micPeak = 0;
  var discordPeak = 0;
  var gamePeak = 0;
  var waveHistory = [];
  for (var wi = 0; wi < 96; wi++) waveHistory.push(0);

  // Ghibli fireflies & drifting clouds
  var fireflies = [];
  for (var fi = 0; fi < 38; fi++) {
    fireflies.push({
      x: Math.random(),
      y: 0.12 + Math.random() * 0.78,
      vx: (Math.random() - 0.5) * 0.00028,
      vy: (Math.random() - 0.5) * 0.00022 - 0.00008,
      r: 1.6 + Math.random() * 2.8,
      phase: Math.random() * Math.PI * 2,
      speed: 1.2 + Math.random() * 2.2,
      warm: Math.random() > 0.25
    });
  }
  var clouds = [];
  for (var ci = 0; ci < 7; ci++) {
    clouds.push({
      x: Math.random() * 1.4 - 0.2,
      y: 0.08 + Math.random() * 0.34,
      w: 0.16 + Math.random() * 0.18,
      h: 0.04 + Math.random() * 0.03,
      speed: 0.00005 + Math.random() * 0.00008,
      alpha: 0.05 + Math.random() * 0.07
    });
  }

  // Nixie warm floating motes
  var motes = [];
  for (var mi = 0; mi < 26; mi++) {
    motes.push({
      x: Math.random(),
      y: Math.random(),
      vy: -(0.00012 + Math.random() * 0.00024),
      r: 1.0 + Math.random() * 2.0,
      phase: Math.random() * Math.PI * 2
    });
  }

  // Cyberpunk circuit pulse packets
  var packets = [];
  for (var pi = 0; pi < 18; pi++) {
    packets.push({
      t: Math.random(),
      speed: 0.0018 + Math.random() * 0.0028,
      edge: pi % 4,
      magenta: pi % 3 === 0
    });
  }

  // ==================== DOM BUILDERS ====================
  function buildFaders() {
    var bank = document.getElementById("faderBank");
    var mini = document.getElementById("miniFaders");
    bank.innerHTML = "";
    mini.innerHTML = "";

    for (var i = 0; i < CHANNELS.length; i++) {
      var ch = CHANNELS[i];
      channelMap[ch.id] = ch;
      peakHolds[ch.id] = { val: 0, ts: 0 };

      // Full vertical fader strip
      var strip = document.createElement("div");
      strip.className = "channel-strip" + (ch.active ? "" : " standby");
      strip.id = "strip-" + ch.id;
      strip.setAttribute("data-ch", ch.id);

      strip.innerHTML =
        '<div class="ch-name">' + ch.name + "</div>" +
        '<div class="ch-sub" id="sub-' + ch.id + '">' + ch.sub + "</div>" +
        '<div class="ch-pct" id="pct-' + ch.id + '">' + Math.round(ch.volume * 100) + "%</div>" +
        '<div class="fader-stage" id="stage-' + ch.id + '" data-ch="' + ch.id + '">' +
          '<div class="fader-ticks">' +
            '<i class="major"></i><i></i><i></i><i class="major"></i><i></i><i></i><i class="major"></i><i></i><i></i><i class="major"></i>' +
          "</div>" +
          '<div class="fader-rail" id="rail-' + ch.id + '">' +
            '<div class="fader-fill" id="fill-' + ch.id + '"></div>' +
            '<div class="fader-knob" id="knob-' + ch.id + '"></div>' +
          "</div>" +
          '<div class="vu-column">' +
            '<div class="vu-bar" id="vu-' + ch.id + '"></div>' +
            '<div class="vu-peak-cap" id="vup-' + ch.id + '"></div>' +
          "</div>" +
        "</div>" +
        '<button class="mute-btn" id="mute-' + ch.id + '" data-mute="' + ch.id + '">MUTE</button>';

      bank.appendChild(strip);

      // Compact horizontal fader row for Split Video Cast mode (with mute toggle!)
      var mrow = document.createElement("div");
      mrow.className = "mini-row";
      mrow.innerHTML =
        '<div class="mini-row-top">' +
          "<span>" + ch.name + "</span>" +
          '<div><span id="mpct-' + ch.id + '">' + Math.round(ch.volume * 100) + "%</span>" +
          '<button class="mini-mute-chip" id="mmute-' + ch.id + '" data-mute="' + ch.id + '">MUTE</button></div>' +
        "</div>" +
        '<div class="mini-slider-track" id="mtrack-' + ch.id + '" data-mch="' + ch.id + '">' +
          '<div class="mini-slider-fill" id="mfill-' + ch.id + '"></div>' +
        "</div>";
      mini.appendChild(mrow);
    }

    bindFaderTouch();
    bindButtons();
    renderAllChannels();
  }

  // ==================== MULTI-TOUCH FADER ENGINE ====================
  function calcVerticalVolume(railEl, clientY) {
    var rect = railEl.getBoundingClientRect();
    if (rect.height <= 0) return 0.5;
    var pct = 1.0 - (clientY - rect.top) / rect.height;
    return Math.max(0, Math.min(1, pct));
  }

  function calcHorizontalVolume(trackEl, clientX) {
    var rect = trackEl.getBoundingClientRect();
    if (rect.width <= 0) return 0.5;
    var pct = (clientX - rect.left) / rect.width;
    return Math.max(0, Math.min(1, pct));
  }

  function applyLocalVolume(id, vol, forceSend) {
    var ch = channelMap[id];
    if (!ch) return;
    ch.volume = vol;
    if (ch.muted && vol > 0.02) {
      ch.muted = false;
    }
    updateChannelVisual(ch);

    var now = Date.now();
    var drag = draggingChannels[id] || { lastSent: 0 };
    if (forceSend || now - drag.lastSent >= 35) {
      drag.lastSent = now;
      sendCommand({ action: "set_volume", id: id, volume: Number(vol.toFixed(3)) });
    }
    drag.vol = vol;
    draggingChannels[id] = drag;
  }

  function bindFaderTouch() {
    var activeTouches = {}; // touchId -> { chId, mode, el }

    // Vertical Fader Stages
    var stages = document.querySelectorAll(".fader-stage");
    for (var i = 0; i < stages.length; i++) {
      (function (stage) {
        var chId = stage.getAttribute("data-ch");
        var rail = document.getElementById("rail-" + chId);
        var strip = document.getElementById("strip-" + chId);

        stage.addEventListener("touchstart", function (e) {
          e.preventDefault();
          e.stopPropagation();
          strip.classList.add("dragging");
          for (var j = 0; j < e.changedTouches.length; j++) {
            var t = e.changedTouches[j];
            activeTouches[t.identifier] = { chId: chId, mode: "v", el: rail, strip: strip };
            applyLocalVolume(chId, calcVerticalVolume(rail, t.clientY), true);
          }
        }, { passive: false });

        // Mouse fallback for desktop preview/testing
        var mouseDown = false;
        stage.addEventListener("mousedown", function (e) {
          mouseDown = true;
          strip.classList.add("dragging");
          applyLocalVolume(chId, calcVerticalVolume(rail, e.clientY), true);
        });
        window.addEventListener("mousemove", function (e) {
          if (!mouseDown) return;
          applyLocalVolume(chId, calcVerticalVolume(rail, e.clientY), false);
        });
        window.addEventListener("mouseup", function () {
          if (!mouseDown) return;
          mouseDown = false;
          strip.classList.remove("dragging");
          var d = draggingChannels[chId];
          if (d) applyLocalVolume(chId, d.vol, true);
          delete draggingChannels[chId];
        });
      })(stages[i]);
    }

    // Horizontal Mini Sliders (Cast Split Mode)
    var mtracks = document.querySelectorAll(".mini-slider-track");
    for (var k = 0; k < mtracks.length; k++) {
      (function (track) {
        var chId = track.getAttribute("data-mch");
        track.addEventListener("touchstart", function (e) {
          e.preventDefault();
          e.stopPropagation();
          for (var j = 0; j < e.changedTouches.length; j++) {
            var t = e.changedTouches[j];
            activeTouches[t.identifier] = { chId: chId, mode: "h", el: track, strip: null };
            applyLocalVolume(chId, calcHorizontalVolume(track, t.clientX), true);
          }
        }, { passive: false });

        var md = false;
        track.addEventListener("mousedown", function (e) {
          md = true;
          applyLocalVolume(chId, calcHorizontalVolume(track, e.clientX), true);
        });
        window.addEventListener("mousemove", function (e) {
          if (!md) return;
          applyLocalVolume(chId, calcHorizontalVolume(track, e.clientX), false);
        });
        window.addEventListener("mouseup", function () {
          if (!md) return;
          md = false;
          var d = draggingChannels[chId];
          if (d) applyLocalVolume(chId, d.vol, true);
          delete draggingChannels[chId];
        });
      })(mtracks[k]);
    }

    window.addEventListener("touchmove", function (e) {
      var handled = false;
      for (var j = 0; j < e.changedTouches.length; j++) {
        var t = e.changedTouches[j];
        var info = activeTouches[t.identifier];
        if (!info) continue;
        handled = true;
        var v = info.mode === "v"
          ? calcVerticalVolume(info.el, t.clientY)
          : calcHorizontalVolume(info.el, t.clientX);
        applyLocalVolume(info.chId, v, false);
      }
      if (handled) e.preventDefault();
    }, { passive: false });

    function endTouch(e) {
      for (var j = 0; j < e.changedTouches.length; j++) {
        var t = e.changedTouches[j];
        var info = activeTouches[t.identifier];
        if (!info) continue;
        if (info.strip) info.strip.classList.remove("dragging");
        var d = draggingChannels[info.chId];
        if (d) applyLocalVolume(info.chId, d.vol, true);
        delete draggingChannels[info.chId];
        delete activeTouches[t.identifier];
      }
    }

    window.addEventListener("touchend", endTouch, { passive: true });
    window.addEventListener("touchcancel", endTouch, { passive: true });
  }

  // ==================== BUTTONS & SWIPE THEME SWITCHING ====================
  function setTheme(themeName) {
    if (THEMES.indexOf(themeName) === -1) return;
    currentTheme = themeName;
    localStorage.setItem("shield_deck_theme", themeName);
    document.body.className = "theme-" + themeName;

    var bgs = document.querySelectorAll(".bg-img");
    for (var i = 0; i < bgs.length; i++) {
      bgs[i].classList.toggle("active", bgs[i].classList.contains("bg-" + themeName));
    }
    var pills = document.querySelectorAll(".theme-pill");
    for (var j = 0; j < pills.length; j++) {
      pills[j].classList.toggle("active", pills[j].getAttribute("data-theme") === themeName);
    }
    var dots = document.querySelectorAll(".t-dot");
    for (var k = 0; k < dots.length; k++) {
      dots[k].classList.toggle("active", dots[k].getAttribute("data-theme") === themeName);
    }
    var gTitle = document.getElementById("gaugeTitle");
    if (themeName === "nixie") gTitle.textContent = "ANALOG VU MONITOR";
    else if (themeName === "ghibli") gTitle.textContent = "SPIRIT RESONANCE";
    else gTitle.textContent = "LIVE SPECTRUM BUS";
  }

  function stepTheme(dir) {
    var idx = THEMES.indexOf(currentTheme);
    var next = (idx + dir + THEMES.length) % THEMES.length;
    setTheme(THEMES[next]);
  }

  function bindButtons() {
    // Theme pills & dots
    var clickables = document.querySelectorAll(".theme-pill, .t-dot");
    for (var i = 0; i < clickables.length; i++) {
      clickables[i].addEventListener("click", function () {
        setTheme(this.getAttribute("data-theme"));
      });
    }

    // Channel mute buttons (both full mixer & split-mode mini rows)
    var mutes = document.querySelectorAll("[data-mute]");
    for (var m = 0; m < mutes.length; m++) {
      mutes[m].addEventListener("click", function (e) {
        e.stopPropagation();
        sendCommand({ action: "toggle_mute", id: this.getAttribute("data-mute") });
      });
    }

    // Tap GAME sub chip to cycle active games/apps
    var gameSub = document.getElementById("sub-game");
    if (gameSub) {
      gameSub.addEventListener("click", function () {
        sendCommand({ action: "cycle_game" });
      });
    }

    // Media transport
    var mBtns = document.querySelectorAll("[data-media]");
    for (var b = 0; b < mBtns.length; b++) {
      mBtns[b].addEventListener("click", function () {
        sendCommand({ action: "media_key", key: this.getAttribute("data-media") });
      });
    }

    // Quick Action Pads
    document.getElementById("padMicMute").addEventListener("click", function () {
      sendCommand({ action: "toggle_mute", id: "mic" });
    });
    document.getElementById("padDiscordMute").addEventListener("click", function () {
      sendCommand({ action: "toggle_mute", id: "discord" });
    });
    document.getElementById("padMasterMute").addEventListener("click", function () {
      sendCommand({ action: "toggle_mute", id: "master" });
    });
    document.getElementById("padThrowVideo").addEventListener("click", openWindowPicker);

    // 3-way Mode Switcher (MIX / DECK / VID)
    var mPills = document.querySelectorAll(".mode-pill");
    for (var mp = 0; mp < mPills.length; mp++) {
      mPills[mp].addEventListener("click", function () {
        var mode = this.getAttribute("data-mode");
        if (mode === "video") {
          if (castActive) setMode("video");
          else openWindowPicker();
        } else {
          setMode(mode);
        }
      });
    }

    // Live Snapshot Camera Modal controls
    document.getElementById("btnSnapClose").addEventListener("click", closeSnapshot);
    document.getElementById("btnSnapRefresh").addEventListener("click", refreshSnapshot);

    // Window Picker & Video Deck Controls
    document.getElementById("btnCloseModal").addEventListener("click", function () {
      document.getElementById("winModal").classList.add("hidden");
    });
    document.getElementById("btnRefreshWins").addEventListener("click", fetchWindows);
    document.getElementById("btnPlayClipboardYt").addEventListener("click", playClipboardYouTube);
    document.getElementById("btnCastPick").addEventListener("click", openWindowPicker);
    document.getElementById("btnCastClose").addEventListener("click", stopCast);
    document.getElementById("btnCropMode").addEventListener("click", function () {
      var order = ["yt", "theater", "chromeless", "none"];
      var labels = { yt: "CROP: YT", theater: "CROP: WIDE", chromeless: "CROP: CLEAN", none: "CROP: FULL" };
      castCrop = order[(order.indexOf(castCrop) + 1) % order.length];
      this.textContent = labels[castCrop];
    });
    document.getElementById("btnFitMode").addEventListener("click", function () {
      castFill = !castFill;
      document.getElementById("castStreamImg").classList.toggle("fill-mode", castFill);
      this.textContent = castFill ? "FILL" : "FIT";
    });
    document.getElementById("btnCastFull").addEventListener("click", function () {
      castFull = !castFull;
      document.getElementById("castView").classList.toggle("fullscreen", castFull);
      this.textContent = castFull ? "SPLIT" : "FULL";
    });
    document.getElementById("castVideoPane").addEventListener("click", function () {
      var bar = document.getElementById("castOverlayBar");
      bar.classList.remove("fade");
      clearTimeout(castOverlayTimer);
      if (castFull) {
        castOverlayTimer = setTimeout(function () { bar.classList.add("fade"); }, 3600);
      }
    });

    // Global Horizontal Swipe to switch Themes (only when not dragging a fader!)
    var swipeStartX = 0;
    var swipeStartY = 0;
    var swipeActive = false;
    document.getElementById("app").addEventListener("touchstart", function (e) {
      if (e.touches.length !== 1) return;
      if (Object.keys(draggingChannels).length > 0) return;
      var target = e.target;
      if (target && target.closest && (target.closest(".fader-stage") || target.closest(".mini-slider-track") || target.closest(".modal"))) {
        return;
      }
      swipeActive = true;
      swipeStartX = e.touches[0].clientX;
      swipeStartY = e.touches[0].clientY;
    }, { passive: true });

    document.getElementById("app").addEventListener("touchend", function (e) {
      if (!swipeActive || !e.changedTouches.length) return;
      swipeActive = false;
      var dx = e.changedTouches[0].clientX - swipeStartX;
      var dy = e.changedTouches[0].clientY - swipeStartY;
      if (Math.abs(dx) > 65 && Math.abs(dx) > Math.abs(dy) * 1.4) {
        stepTheme(dx < 0 ? 1 : -1);
      }
    }, { passive: true });

    // Keyboard shortcuts (great for testing)
    window.addEventListener("keydown", function (e) {
      if (e.key === "ArrowRight") stepTheme(1);
      else if (e.key === "ArrowLeft") stepTheme(-1);
    });
  }

  // ==================== WINDOW CAST MODE ====================
  function openWindowPicker() {
    document.getElementById("winModal").classList.remove("hidden");
    fetchWindows();
  }

  function fetchWindows() {
    var listEl = document.getElementById("winList");
    listEl.innerHTML = '<div class="win-item"><span class="win-item-title">Scanning Hyperion windows...</span></div>';
    fetch("/api/windows")
      .then(function (r) { return r.json(); })
      .then(function (data) {
        var wins = data.windows || [];
        listEl.innerHTML = "";
        if (!wins.length) {
          listEl.innerHTML = '<div class="win-item"><span class="win-item-title">No visible windows found</span></div>';
          return;
        }
        for (var i = 0; i < wins.length; i++) {
          (function (w) {
            var item = document.createElement("div");
            item.className = "win-item";
            item.innerHTML =
              '<span class="win-item-title">' + escapeHtml(w.title) + "</span>" +
              '<span class="win-item-proc">' + escapeHtml(w.proc || "") + " • " + w.width + "×" + w.height + "</span>";
            item.addEventListener("click", function () {
              startCast(w.hwnd, w.title);
            });
            listEl.appendChild(item);
          })(wins[i]);
        }
      })
      .catch(function () {
        listEl.innerHTML = '<div class="win-item"><span class="win-item-title">Could not reach Hyperion server</span></div>';
      });
  }

  function playClipboardYouTube() {
    var btn = document.getElementById("btnPlayClipboardYt");
    btn.textContent = "CHECKING HYPERION CLIPBOARD...";
    fetch("/api/clipboard_yt")
      .then(function (r) { return r.json(); })
      .then(function (data) {
        if (data && data.video_id) {
          btn.textContent = "▶ PLAY YOUTUBE FROM CLIPBOARD (PURE 60FPS)";
          startDirectYouTube(data.video_id);
        } else {
          btn.textContent = "COPY A YOUTUBE LINK ON PC FIRST — THEN TAP HERE";
          setTimeout(function () {
            btn.textContent = "▶ PLAY YOUTUBE FROM CLIPBOARD (PURE 60FPS)";
          }, 2600);
        }
      })
      .catch(function () {
        btn.textContent = "COULD NOT READ CLIPBOARD";
      });
  }

  function startDirectYouTube(videoId) {
    castLoopActive = false;
    castFramePending = false;
    castHwnd = null;
    castMode = "youtube";
    castFull = false;
    document.getElementById("winModal").classList.add("hidden");
    document.getElementById("castWinTitle").textContent = "YouTube Direct (" + videoId + ")";
    document.getElementById("castView").classList.remove("fullscreen");
    document.getElementById("btnCastFull").textContent = "FULL";
    document.getElementById("btnCropMode").style.display = "none";
    document.getElementById("btnFitMode").style.display = "none";
    document.getElementById("castStreamImg").classList.add("hidden");
    var iframe = document.getElementById("ytIframe");
    iframe.classList.remove("hidden");
    iframe.src = "https://www.youtube-nocookie.com/embed/" + encodeURIComponent(videoId) + "?autoplay=1&rel=0&modestbranding=1";
    document.getElementById("castOverlayBar").classList.remove("fade");
    toggleCastView(true);
  }

  function pumpCastFrame() {
    if (!castLoopActive || !castHwnd || castFramePending) return;
    castFramePending = true;
    var img = document.getElementById("castStreamImg");
    var loader = new Image();
    var targetHwnd = castHwnd;
    loader.onload = function () {
      if (castLoopActive && castHwnd === targetHwnd) {
        img.src = loader.src;
      }
      castFramePending = false;
      if (castLoopActive) setTimeout(pumpCastFrame, 50); // ~18-20 fps silky smooth
    };
    loader.onerror = function () {
      castFramePending = false;
      if (castLoopActive) setTimeout(pumpCastFrame, 350);
    };
    loader.src = "/api/window_frame/" + targetHwnd + "?max_w=1280&crop=" + castCrop + "&t=" + Date.now();
  }

  function startCast(hwnd, title) {
    castHwnd = hwnd;
    castMode = "window";
    castFull = false;
    castLoopActive = true;
    castFramePending = false;
    // Auto-select smart crop: pure PiP needs no crop; YouTube Chrome defaults to YT Video Crop (zero tabs/comments/bars!)
    var low = String(title || "").toLowerCase();
    if (low.indexOf("picture-in-picture") !== -1 || low.indexOf("picture in picture") !== -1) {
      castCrop = "none";
      document.getElementById("btnCropMode").textContent = "CROP: FULL";
    } else if (low.indexOf("youtube") !== -1) {
      castCrop = "yt";
      document.getElementById("btnCropMode").textContent = "CROP: YT";
    } else {
      castCrop = "chromeless";
      document.getElementById("btnCropMode").textContent = "CROP: CLEAN";
    }
    castFill = true;
    var img = document.getElementById("castStreamImg");
    img.classList.remove("hidden");
    img.classList.toggle("fill-mode", castFill);
    document.getElementById("btnFitMode").textContent = "FILL";
    document.getElementById("btnCropMode").style.display = "inline-block";
    document.getElementById("btnFitMode").style.display = "inline-block";
    var iframe = document.getElementById("ytIframe");
    iframe.classList.add("hidden");
    iframe.src = "";

    document.getElementById("winModal").classList.add("hidden");
    document.getElementById("castWinTitle").textContent = title;
    document.getElementById("castView").classList.remove("fullscreen");
    document.getElementById("btnCastFull").textContent = "FULL";
    document.getElementById("castOverlayBar").classList.remove("fade");
    toggleCastView(true);
    pumpCastFrame();
  }

  function stopCast() {
    castLoopActive = false;
    castFramePending = false;
    castHwnd = null;
    document.getElementById("castStreamImg").removeAttribute("src");
    document.getElementById("ytIframe").src = "";
    toggleCastView(false);
  }

  function setMode(mode) {
    currentMode = mode;
    if (mode !== "video") {
      castLoopActive = false;
      castFramePending = false;
    } else if (castHwnd && castMode === "window") {
      castLoopActive = true;
      pumpCastFrame();
    }
    document.getElementById("mixerView").style.display = mode === "mixer" ? "flex" : "none";
    document.getElementById("deckView").classList.toggle("hidden", mode !== "deck");
    document.getElementById("castView").classList.toggle("hidden", mode !== "video");
    var pills = document.querySelectorAll(".mode-pill");
    for (var i = 0; i < pills.length; i++) {
      pills[i].classList.toggle("active", pills[i].getAttribute("data-mode") === mode);
    }
  }

  function showToast(msg) {
    var el = document.getElementById("deckToast");
    el.textContent = msg;
    el.classList.remove("hidden");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.classList.add("hidden"); }, 2200);
  }

  function loadDeckButtons() {
    fetch("/api/deck/buttons")
      .then(function (r) { return r.json(); })
      .then(function (data) {
        deckButtons = data.buttons || [];
        renderDeckGrid();
      })
      .catch(function () {});
  }

  function renderDeckGrid() {
    var grid = document.getElementById("deckGrid");
    if (!grid) return;
    grid.innerHTML = "";
    for (var i = 0; i < deckButtons.length; i++) {
      (function (btn) {
        var el = document.createElement("button");
        el.className = "deck-key";
        el.id = "dkey-" + btn.id;
        var path = ICON_PATHS[btn.icon] || ICON_PATHS.sparkles;
        el.innerHTML =
          '<span class="deck-key-dot"></span>' +
          '<svg class="deck-key-svg" viewBox="0 0 24 24"><path d="' + path + '"/></svg>' +
          '<span class="deck-key-lbl">' + escapeHtml(btn.label || btn.id) + "</span>" +
          '<span class="deck-key-sub" id="dsub-' + btn.id + '">' + escapeHtml(btn.sub || "") + "</span>";
        el.addEventListener("click", function () {
          triggerDeckButton(btn, el);
        });
        grid.appendChild(el);
      })(deckButtons[i]);
    }
    syncDeckButtonBadges();
  }

  function syncDeckButtonBadges() {
    for (var i = 0; i < deckButtons.length; i++) {
      var b = deckButtons[i];
      var el = document.getElementById("dkey-" + b.id);
      var sub = document.getElementById("dsub-" + b.id);
      if (!el || !sub) continue;

      el.classList.remove("state-alert", "state-online", "state-sleep");
      if (b.id === "discord_mute" && channelMap.discord) {
        el.classList.toggle("state-alert", !!channelMap.discord.muted);
        sub.textContent = channelMap.discord.muted ? "MUTED" : (channelMap.discord.active ? "VOICE LIVE" : "STANDBY");
      } else if (b.id === "mic_mute" && channelMap.mic) {
        el.classList.toggle("state-alert", !!channelMap.mic.muted);
        sub.textContent = channelMap.mic.muted ? "MUTED" : "LIVE INPUT";
      } else if (b.id === "master_mute" && channelMap.master) {
        el.classList.toggle("state-alert", !!channelMap.master.muted);
        sub.textContent = channelMap.master.muted ? "SILENCED" : lastOutputLabel;
      } else if (b.id === "output_switch") {
        sub.textContent = lastOutputLabel;
      } else if (b.id === "wake_sheldon" && sheldonOnline !== null) {
        el.classList.add(sheldonOnline ? "state-online" : "state-sleep");
        sub.textContent = sheldonOnline ? "SHELDON ONLINE" : "ASLEEP · TAP WAKE";
      }
    }
  }

  function triggerDeckButton(btn, el) {
    el.classList.add("firing");
    setTimeout(function () { el.classList.remove("firing"); }, 220);

    if (btn.type === "snapshot") {
      openSnapshot(btn);
      return;
    }

    fetch("/api/deck/trigger", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: btn.id })
    })
      .then(function (r) { return r.json(); })
      .then(function (res) {
        showToast((btn.label || "ACTION") + " — " + (res.message || "DONE"));
      })
      .catch(function () {
        showToast("FAILED TO TRIGGER " + (btn.label || btn.id));
      });
  }

  function openSnapshot(btn) {
    activeSnapBtn = btn;
    document.getElementById("snapTitle").textContent = btn.label || "CAMERA PEEK";
    document.getElementById("snapModal").classList.remove("hidden");
    refreshSnapshot();
    clearInterval(snapTimer);
    snapTimer = setInterval(refreshSnapshot, 3500);
  }

  function refreshSnapshot() {
    if (!activeSnapBtn) return;
    document.getElementById("snapImg").src = "/api/deck/snapshot/" + encodeURIComponent(activeSnapBtn.id) + "?t=" + Date.now();
  }

  function closeSnapshot() {
    activeSnapBtn = null;
    clearInterval(snapTimer);
    document.getElementById("snapModal").classList.add("hidden");
    document.getElementById("snapImg").removeAttribute("src");
  }

  function toggleCastView(show) {
    castActive = !!show;
    setMode(show ? "video" : "mixer");
  }

  function escapeHtml(str) {
    return String(str).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }

  // ==================== WEBSOCKET + STATE SYNC ====================
  function sendCommand(payload) {
    if (ws && wsConnected && ws.readyState === 1) {
      ws.send(JSON.stringify(payload));
    } else {
      fetch("/api/command", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload)
      }).catch(function () {});
    }
  }

  function updateChannelVisual(ch) {
    var pct = Math.round(ch.volume * 100);
    var strip = document.getElementById("strip-" + ch.id);
    if (!strip) return;

    strip.classList.toggle("is-muted", !!ch.muted);
    strip.classList.toggle("standby", !ch.active);

    var subEl = document.getElementById("sub-" + ch.id);
    if (subEl) subEl.textContent = ch.sub || "";

    var pctEl = document.getElementById("pct-" + ch.id);
    if (pctEl) pctEl.textContent = ch.muted ? "MUTE" : pct + "%";

    var fillEl = document.getElementById("fill-" + ch.id);
    if (fillEl) fillEl.style.height = pct + "%";

    var knobEl = document.getElementById("knob-" + ch.id);
    if (knobEl) knobEl.style.bottom = pct + "%";

    var muteBtn = document.getElementById("mute-" + ch.id);
    if (muteBtn) muteBtn.textContent = ch.muted ? "MUTED" : "MUTE";

    // Live VU column + peak hold
    var pk = Math.min(1, Math.max(0, ch.peak || 0));
    var now = Date.now();
    var hold = peakHolds[ch.id] || { val: 0, ts: 0 };
    if (pk >= hold.val) {
      hold.val = pk;
      hold.ts = now;
    } else if (now - hold.ts > 450) {
      hold.val = Math.max(pk, hold.val - 0.03);
    }
    peakHolds[ch.id] = hold;

    var vuEl = document.getElementById("vu-" + ch.id);
    if (vuEl) vuEl.style.height = Math.round(pk * 100) + "%";
    var vupEl = document.getElementById("vup-" + ch.id);
    if (vupEl) vupEl.style.bottom = Math.round(hold.val * 96) + "%";

    // Mini slider & mini mute sync
    var mpct = document.getElementById("mpct-" + ch.id);
    if (mpct) mpct.textContent = ch.muted ? "MUTE" : pct + "%";
    var mfill = document.getElementById("mfill-" + ch.id);
    if (mfill) mfill.style.width = pct + "%";
    var mmute = document.getElementById("mmute-" + ch.id);
    if (mmute) {
      mmute.classList.toggle("muted", !!ch.muted);
      mmute.textContent = ch.muted ? "MUTED" : "MUTE";
    }
  }

  function renderAllChannels() {
    for (var i = 0; i < CHANNELS.length; i++) {
      updateChannelVisual(CHANNELS[i]);
    }
  }

  function applyServerState(state) {
    if (!state) return;
    var chs = state.channels || [];
    for (var i = 0; i < chs.length; i++) {
      var incoming = chs[i];
      var local = channelMap[incoming.id];
      if (!local) continue;
      local.sub = incoming.sub;
      local.active = incoming.active;
      local.peak = incoming.peak || 0;
      if (!draggingChannels[incoming.id]) {
        local.volume = incoming.volume;
        local.muted = incoming.muted;
      }
      updateChannelVisual(local);
    }

    masterPeak = channelMap.master ? channelMap.master.peak : 0;
    micPeak = channelMap.mic ? channelMap.mic.peak : 0;
    discordPeak = channelMap.discord ? channelMap.discord.peak : 0;
    gamePeak = channelMap.game ? channelMap.game.peak : 0;

    // Quick Action Pad states
    var micMuted = channelMap.mic && channelMap.mic.muted;
    document.getElementById("padMicMute").classList.toggle("alert", !!micMuted);
    document.getElementById("padMicLbl").textContent = micMuted ? "MIC MUTED" : "MIC LIVE";

    var discMuted = channelMap.discord && channelMap.discord.muted;
    document.getElementById("padDiscordMute").classList.toggle("alert", !!discMuted);
    document.getElementById("padDiscordLbl").textContent = discMuted ? "DISC MUTED" : "DISCORD";

    var mMuted = channelMap.master && channelMap.master.muted;
    document.getElementById("padMasterMute").classList.toggle("alert", !!mMuted);
    document.getElementById("padMasterLbl").textContent = mMuted ? "SILENCED" : "ALL AUDIO";

    if (state.output_name) {
      document.getElementById("outputName").textContent = state.output_name.toUpperCase();
      lastOutputLabel = (channelMap.master && channelMap.master.sub) ? channelMap.master.sub : state.output_name.slice(0, 14).toUpperCase();
    }

    var tele = state.telemetry || {};
    document.getElementById("teleCpu").textContent = (tele.cpu != null ? tele.cpu : "--") + "%";
    document.getElementById("teleGpu").textContent = tele.gpu_temp != null ? tele.gpu_temp + "°C" : "--°";
    if (tele.sheldon_online !== undefined) {
      sheldonOnline = tele.sheldon_online;
    }
    syncDeckButtonBadges();

    var sess = state.sessions || [];
    var rail = document.getElementById("sessionRail");
    if (sess.length) {
      var labels = [];
      for (var s = 0; s < Math.min(4, sess.length); s++) {
        labels.push(sess[s].label + " " + Math.round(sess[s].volume * 100) + "%");
      }
      rail.textContent = labels.join("  •  ");
    } else {
      rail.textContent = "HYPERION WASAPI READY";
    }
  }

  function connectWS() {
    var proto = location.protocol === "https:" ? "wss://" : "ws://";
    ws = new WebSocket(proto + location.host + "/ws");
    var dot = document.getElementById("wsDot");
    ws.onopen = function () {
      wsConnected = true;
      dot.classList.add("online");
    };
    ws.onmessage = function (ev) {
      try {
        applyServerState(JSON.parse(ev.data));
      } catch (e) {}
    };
    ws.onclose = function () {
      wsConnected = false;
      dot.classList.remove("online");
      setTimeout(connectWS, 1500);
    };
    ws.onerror = function () {
      try { ws.close(); } catch (e) {}
    };
  }

  // ==================== CLOCK UPDATER ====================
  function updateClock() {
    var now = new Date();
    var h = now.getHours();
    var h12 = h % 12;
    if (h12 === 0) h12 = 12;
    var hs = (h12 < 10 ? "0" : "") + h12;
    var ms = (now.getMinutes() < 10 ? "0" : "") + now.getMinutes();
    var ss = (now.getSeconds() < 10 ? "0" : "") + now.getSeconds();

    document.getElementById("nx0").textContent = hs[0];
    document.getElementById("nx1").textContent = hs[1];
    document.getElementById("nx2").textContent = ms[0];
    document.getElementById("nx3").textContent = ms[1];
    document.getElementById("nx4").textContent = ss[0];
    document.getElementById("nx5").textContent = ss[1];

    document.getElementById("clockTime").textContent = hs + ":" + ms;
    document.getElementById("clockSec").textContent = ":" + ss;

    var days = ["SUN", "MON", "TUE", "WED", "THU", "FRI", "SAT"];
    var months = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];
    document.getElementById("clockDate").textContent =
      days[now.getDay()] + " • " + months[now.getMonth()] + " " + now.getDate();
  }

  // ==================== 60FPS ANIMATED CANVAS ENGINE ====================
  var fxCanvas = document.getElementById("fxCanvas");
  var fxCtx = fxCanvas.getContext("2d");
  var gCanvas = document.getElementById("gaugeCanvas");
  var gCtx = gCanvas.getContext("2d");

  function resizeCanvases() {
    var dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    fxCanvas.width = Math.floor(window.innerWidth * dpr);
    fxCanvas.height = Math.floor(window.innerHeight * dpr);
    fxCtx.setTransform(dpr, 0, 0, dpr, 0, 0);

    var gr = gCanvas.getBoundingClientRect();
    if (gr.width > 0 && gr.height > 0) {
      gCanvas.width = Math.floor(gr.width * dpr);
      gCanvas.height = Math.floor(gr.height * dpr);
      gCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
  }

  function drawFx(t) {
    var w = window.innerWidth;
    var h = window.innerHeight;
    fxCtx.clearRect(0, 0, w, h);

    // Push live energy into wave history (idle gentle breathing + live audio peak)
    var breath = 0.08 + 0.05 * Math.sin(t * 0.0022) + 0.03 * Math.sin(t * 0.0053);
    var energy = Math.max(breath, masterPeak * 0.95 + discordPeak * 0.3 + gamePeak * 0.35);
    waveHistory.push(energy);
    if (waveHistory.length > 96) waveHistory.shift();

    if (currentTheme === "nixie") {
      // Warm vacuum-tube underglow breathing along top & bottom vents
      var glow = 0.22 + energy * 0.35 + 0.05 * Math.sin(t * 0.004);
      var topGrad = fxCtx.createLinearGradient(0, 0, 0, 140);
      topGrad.addColorStop(0, "rgba(255, 110, 20, " + glow.toFixed(3) + ")");
      topGrad.addColorStop(1, "rgba(255, 110, 20, 0)");
      fxCtx.fillStyle = topGrad;
      fxCtx.fillRect(0, 0, w, 140);

      var botGrad = fxCtx.createLinearGradient(0, h - 130, 0, h);
      botGrad.addColorStop(0, "rgba(255, 100, 15, 0)");
      botGrad.addColorStop(1, "rgba(255, 100, 15, " + (glow * 0.85).toFixed(3) + ")");
      fxCtx.fillStyle = botGrad;
      fxCtx.fillRect(0, h - 130, w, 130);

      // Rising incandescent ember dust motes
      for (var i = 0; i < motes.length; i++) {
        var m = motes[i];
        m.y += m.vy * (1 + energy * 2.2);
        if (m.y < -0.02) { m.y = 1.02; m.x = Math.random(); }
        var mx = m.x * w + Math.sin(t * 0.001 + m.phase) * 14;
        var my = m.y * h;
        var a = 0.18 + 0.28 * (0.5 + 0.5 * Math.sin(t * 0.003 + m.phase));
        fxCtx.beginPath();
        fxCtx.arc(mx, my, m.r, 0, Math.PI * 2);
        fxCtx.fillStyle = "rgba(255, 185, 100, " + a.toFixed(3) + ")";
        fxCtx.fill();
      }
    } else if (currentTheme === "ghibli") {
      // Soft drifting twilight clouds
      for (var c = 0; c < clouds.length; c++) {
        var cl = clouds[c];
        cl.x += cl.speed;
        if (cl.x > 1.2) cl.x = -0.25;
        var cx = cl.x * w;
        var cy = cl.y * h;
        var cg = fxCtx.createRadialGradient(cx, cy, 4, cx, cy, cl.w * w * 0.5);
        cg.addColorStop(0, "rgba(195, 228, 238, " + cl.alpha.toFixed(3) + ")");
        cg.addColorStop(1, "rgba(195, 228, 238, 0)");
        fxCtx.fillStyle = cg;
        fxCtx.beginPath();
        fxCtx.ellipse(cx, cy, cl.w * w * 0.5, cl.h * h, 0, 0, Math.PI * 2);
        fxCtx.fill();
      }

      // Warm flickering lantern halos at bottom-left & bottom-right corners
      var lFlicker = 0.24 + 0.08 * Math.sin(t * 0.007) + 0.05 * Math.sin(t * 0.019) + energy * 0.18;
      var corners = [[w * 0.06, h * 0.87], [w * 0.94, h * 0.87]];
      for (var lc = 0; lc < corners.length; lc++) {
        var lg = fxCtx.createRadialGradient(corners[lc][0], corners[lc][1], 5, corners[lc][0], corners[lc][1], 145);
        lg.addColorStop(0, "rgba(255, 215, 110, " + lFlicker.toFixed(3) + ")");
        lg.addColorStop(1, "rgba(255, 170, 50, 0)");
        fxCtx.fillStyle = lg;
        fxCtx.beginPath();
        fxCtx.arc(corners[lc][0], corners[lc][1], 145, 0, Math.PI * 2);
        fxCtx.fill();
      }

      // Audio-reactive glowing golden & mint fireflies
      for (var f = 0; f < fireflies.length; f++) {
        var ff = fireflies[f];
        ff.x += ff.vx + Math.sin(t * 0.0008 + ff.phase) * 0.00018;
        ff.y += ff.vy * (1 + energy * 2.5);
        if (ff.x < -0.02) ff.x = 1.02;
        if (ff.x > 1.02) ff.x = -0.02;
        if (ff.y < 0.05) { ff.y = 0.94; ff.x = Math.random(); }
        if (ff.y > 0.96) ff.y = 0.08;

        var pulse = 0.35 + 0.65 * (0.5 + 0.5 * Math.sin(t * 0.0028 * ff.speed + ff.phase));
        var rad = ff.r * (1 + energy * 0.9);
        var fx = ff.x * w;
        var fy = ff.y * h;
        var fg = fxCtx.createRadialGradient(fx, fy, 0.5, fx, fy, rad * 4.2);
        if (ff.warm) {
          fg.addColorStop(0, "rgba(255, 245, 185, " + (pulse * 0.95).toFixed(3) + ")");
          fg.addColorStop(0.4, "rgba(246, 200, 95, " + (pulse * 0.45).toFixed(3) + ")");
          fg.addColorStop(1, "rgba(246, 200, 95, 0)");
        } else {
          fg.addColorStop(0, "rgba(210, 255, 235, " + (pulse * 0.9).toFixed(3) + ")");
          fg.addColorStop(0.4, "rgba(110, 231, 183, " + (pulse * 0.4).toFixed(3) + ")");
          fg.addColorStop(1, "rgba(110, 231, 183, 0)");
        }
        fxCtx.fillStyle = fg;
        fxCtx.beginPath();
        fxCtx.arc(fx, fy, rad * 4.2, 0, Math.PI * 2);
        fxCtx.fill();
      }
    } else if (currentTheme === "cyberpunk") {
      // Subtle scanning cyber line
      var scanY = ((t * 0.045) % (h + 120)) - 60;
      var sg = fxCtx.createLinearGradient(0, scanY - 40, 0, scanY + 40);
      sg.addColorStop(0, "rgba(0, 240, 255, 0)");
      sg.addColorStop(0.5, "rgba(0, 240, 255, " + (0.06 + energy * 0.08).toFixed(3) + ")");
      sg.addColorStop(1, "rgba(0, 240, 255, 0)");
      fxCtx.fillStyle = sg;
      fxCtx.fillRect(0, scanY - 40, w, 80);

      // Sleek perimeter fiber-optic tracer streaks (aligned to inner armor bevel)
      var pad = 16;
      for (var p = 0; p < packets.length; p++) {
        var pk = packets[p];
        pk.t = (pk.t + pk.speed * (1 + energy * 1.6)) % 1;
        var px = 0, py = 0, tx = 0, ty = 0;
        var tail = 28;
        if (pk.edge === 0) { px = pad + pk.t * (w - pad * 2); py = pad; tx = px - tail; ty = py; }
        else if (pk.edge === 1) { px = w - pad; py = pad + pk.t * (h - pad * 2); tx = px; ty = py - tail; }
        else if (pk.edge === 2) { px = w - pad - pk.t * (w - pad * 2); py = h - pad; tx = px + tail; ty = py; }
        else { px = pad; py = h - pad - pk.t * (h - pad * 2); tx = px; ty = py + tail; }

        var col = pk.magenta ? "255, 42, 133" : "0, 240, 255";
        var lg2 = fxCtx.createLinearGradient(tx, ty, px, py);
        lg2.addColorStop(0, "rgba(" + col + ", 0)");
        lg2.addColorStop(1, "rgba(" + col + ", 0.85)");
        fxCtx.strokeStyle = lg2;
        fxCtx.lineWidth = 2.2;
        fxCtx.beginPath();
        fxCtx.moveTo(tx, ty);
        fxCtx.lineTo(px, py);
        fxCtx.stroke();

        fxCtx.fillStyle = "rgba(255, 255, 255, 0.9)";
        fxCtx.beginPath();
        fxCtx.arc(px, py, 2.0, 0, Math.PI * 2);
        fxCtx.fill();
      }
    }

    drawGauge(t, energy);
    requestAnimationFrame(drawFx);
  }

  // ==================== SIDEBAR LIVE ANIMATED GAUGE ====================
  function drawGauge(t, energy) {
    var gr = gCanvas.getBoundingClientRect();
    var gw = gr.width;
    var gh = gr.height;
    if (gw <= 0 || gh <= 0) return;

    gCtx.clearRect(0, 0, gw, gh);

    if (currentTheme === "nixie") {
      // Dual Analog Needle VU Meter (Warm Amber Backlit Studio Dial)
      var bg = gCtx.createRadialGradient(gw * 0.5, gh * 1.1, 10, gw * 0.5, gh * 0.8, gw * 0.7);
      bg.addColorStop(0, "rgba(255, 145, 45, 0.34)");
      bg.addColorStop(1, "rgba(24, 14, 7, 0.92)");
      gCtx.fillStyle = bg;
      gCtx.fillRect(0, 0, gw, gh);

      // Curved scale arc
      var cx = gw * 0.5;
      var cy = gh * 1.08;
      var rad = Math.min(gw * 0.44, gh * 0.88);
      gCtx.lineWidth = 2;
      for (var i = 0; i <= 14; i++) {
        var frac = i / 14;
        var ang = Math.PI + 0.35 + frac * (Math.PI - 0.7);
        var r1 = rad - (i % 2 === 0 ? 11 : 6);
        gCtx.strokeStyle = frac > 0.75 ? "#ff453a" : "rgba(255, 212, 148, 0.75)";
        gCtx.beginPath();
        gCtx.moveTo(cx + Math.cos(ang) * r1, cy + Math.sin(ang) * r1);
        gCtx.lineTo(cx + Math.cos(ang) * rad, cy + Math.sin(ang) * rad);
        gCtx.stroke();
      }

      // Animated Master Needle
      var needleVal = Math.min(1, Math.max(0.05, masterPeak * 1.15 + 0.04 * Math.sin(t * 0.005)));
      var nAng = Math.PI + 0.35 + needleVal * (Math.PI - 0.7);
      gCtx.strokeStyle = "#ffd694";
      gCtx.shadowColor = "#ff7b1c";
      gCtx.shadowBlur = 8;
      gCtx.lineWidth = 2.5;
      gCtx.beginPath();
      gCtx.moveTo(cx, cy);
      gCtx.lineTo(cx + Math.cos(nAng) * (rad - 6), cy + Math.sin(nAng) * (rad - 6));
      gCtx.stroke();
      gCtx.shadowBlur = 0;

      // Secondary Mic Ghost Needle
      var mVal = Math.min(1, Math.max(0.03, micPeak * 1.1));
      var mAng = Math.PI + 0.35 + mVal * (Math.PI - 0.7);
      gCtx.strokeStyle = "rgba(255, 130, 50, 0.45)";
      gCtx.lineWidth = 1.5;
      gCtx.beginPath();
      gCtx.moveTo(cx, cy);
      gCtx.lineTo(cx + Math.cos(mAng) * (rad - 14), cy + Math.sin(mAng) * (rad - 14));
      gCtx.stroke();

      // Label
      gCtx.fillStyle = "rgba(255, 210, 150, 0.72)";
      gCtx.font = "bold 10px Consolas, monospace";
      gCtx.textAlign = "center";
      gCtx.fillText("VU  dB", cx, gh * 0.56);
    } else if (currentTheme === "ghibli") {
      // Painterly Spirit Resonance Wave + Floating Orbs
      var grad = gCtx.createLinearGradient(0, 0, gw, gh);
      grad.addColorStop(0, "rgba(18, 44, 58, 0.75)");
      grad.addColorStop(1, "rgba(12, 26, 38, 0.85)");
      gCtx.fillStyle = grad;
      gCtx.fillRect(0, 0, gw, gh);

      // Gentle glowing wave ribbons
      for (var layer = 0; layer < 2; layer++) {
        gCtx.beginPath();
        for (var x = 0; x <= gw; x += 4) {
          var idx = Math.floor((x / gw) * (waveHistory.length - 1));
          var amp = (8 + waveHistory[idx] * 30) * (layer === 0 ? 1 : 0.65);
          var y = gh * 0.55 + Math.sin(x * 0.045 + t * 0.003 * (layer + 1)) * amp;
          if (x === 0) gCtx.moveTo(x, y);
          else gCtx.lineTo(x, y);
        }
        gCtx.strokeStyle = layer === 0 ? "rgba(246, 201, 103, 0.85)" : "rgba(142, 240, 194, 0.65)";
        gCtx.lineWidth = layer === 0 ? 2.4 : 1.6;
        gCtx.stroke();
      }

      // Cute bouncing Soot-Sprites (Susuwatari) + glowing spirit orbs reacting to audio!
      for (var o = 0; o < 5; o++) {
        var ox = gw * (0.14 + o * 0.18);
        var oy = gh * 0.52 + Math.sin(t * 0.0035 + o * 1.4) * (9 + energy * 18);
        var orad = 5 + energy * 4.5;
        var og = gCtx.createRadialGradient(ox, oy, 1, ox, oy, orad * 2.8);
        og.addColorStop(0, "rgba(255, 248, 200, 0.7)");
        og.addColorStop(0.5, "rgba(246, 201, 103, 0.28)");
        og.addColorStop(1, "rgba(246, 201, 103, 0)");
        gCtx.fillStyle = og;
        gCtx.beginPath();
        gCtx.arc(ox, oy, orad * 2.8, 0, Math.PI * 2);
        gCtx.fill();

        // Fuzzy dark soot-sprite body + two blinking white eyes
        gCtx.fillStyle = "#161a24";
        gCtx.beginPath();
        gCtx.arc(ox, oy, orad * 0.95, 0, Math.PI * 2);
        gCtx.fill();
        var blink = Math.sin(t * 0.0018 + o * 2.7) > -0.92;
        if (blink) {
          gCtx.fillStyle = "#fffdf5";
          gCtx.beginPath();
          gCtx.arc(ox - orad * 0.32, oy - 1, 1.7, 0, Math.PI * 2);
          gCtx.arc(ox + orad * 0.32, oy - 1, 1.7, 0, Math.PI * 2);
          gCtx.fill();
          gCtx.fillStyle = "#111";
          gCtx.beginPath();
          gCtx.arc(ox - orad * 0.3, oy - 1, 0.7, 0, Math.PI * 2);
          gCtx.arc(ox + orad * 0.34, oy - 1, 0.7, 0, Math.PI * 2);
          gCtx.fill();
        }
      }
    } else {
      // Cyberpunk Neon Spectrum Bars + Oscilloscope
      gCtx.fillStyle = "rgba(6, 10, 18, 0.88)";
      gCtx.fillRect(0, 0, gw, gh);

      // Faint grid
      gCtx.strokeStyle = "rgba(0, 240, 255, 0.09)";
      gCtx.lineWidth = 1;
      for (var gy = 18; gy < gh; gy += 18) {
        gCtx.beginPath();
        gCtx.moveTo(0, gy);
        gCtx.lineTo(gw, gy);
        gCtx.stroke();
      }

      // 20 reactive spectrum bars
      var bars = 20;
      var bw = (gw - 16) / bars;
      for (var b = 0; b < bars; b++) {
        var hIdx = Math.floor((b / bars) * (waveHistory.length - 1));
        var wave = 0.25 + 0.75 * Math.abs(Math.sin(t * 0.005 + b * 0.55));
        var bh = Math.max(5, Math.min(gh - 12, (waveHistory[hIdx] * wave * 1.35 + 0.08) * (gh - 14)));
        var bx = 8 + b * bw;
        var barGrad = gCtx.createLinearGradient(0, gh - 6, 0, gh - 6 - bh);
        barGrad.addColorStop(0, "#00f0ff");
        barGrad.addColorStop(0.65, "#a855f7");
        barGrad.addColorStop(1, "#ff2a85");
        gCtx.fillStyle = barGrad;
        gCtx.fillRect(bx + 1, gh - 6 - bh, bw - 3, bh);
      }

      // Glowing cyan trace line
      gCtx.beginPath();
      for (var sx = 0; sx <= gw; sx += 4) {
        var si = Math.floor((sx / gw) * (waveHistory.length - 1));
        var sy = gh * 0.38 + Math.sin(sx * 0.07 - t * 0.008) * (4 + waveHistory[si] * 22);
        if (sx === 0) gCtx.moveTo(sx, sy);
        else gCtx.lineTo(sx, sy);
      }
      gCtx.strokeStyle = "#00f0ff";
      gCtx.lineWidth = 1.8;
      gCtx.stroke();
    }
  }

  // ==================== INIT ====================
  buildFaders();
  loadDeckButtons();
  setTheme(currentTheme);
  setMode("mixer");
  updateClock();
  setInterval(updateClock, 500);
  resizeCanvases();
  window.addEventListener("resize", resizeCanvases);
  connectWS();
  requestAnimationFrame(drawFx);
})();
