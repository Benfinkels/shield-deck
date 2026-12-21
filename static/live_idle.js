/* Hyperion Shield Deck — Modular Living Desk Console Host & Scene Registry
   Drop any new game or scene module under static/games/*.js and call
   window.LiveIdle.registerScene({ id, order, tab, init, onEnter, onExit, tick, onTap }).
   Built-in scenes (Flight Deck, Earth+ISS, Calm Command) use the exact same contract. */
(function () {
  "use strict";

  var scenes = [];
  var active = false;
  var initialized = false;
  var sceneIdx = 0;
  var pinned = false;
  var rotateTimer = null;
  var pollTimer = null;
  var onExitCb = null;

  var canvas = null;
  var ctx = null;
  var stageEl = null;
  var cw = 960;
  var ch = 540;
  var lastFrameT = 0;

  var sys = {
    theme: "nixie",
    outputName: "SPEAKERS",
    activeGame: "STANDBY",
    telemetry: {},
    peaks: { master: 0, game: 0, discord: 0, mic: 0 }
  };
  var world = {
    home: { lat: 42.3601, lon: -71.0589, city: "BOSTON" },
    iss: null,
    iss_trail: [],
    weather: null,
    flights: null
  };
  var life = {
    buffs: [],
    flags: {
      discord_party: false, coding_overclock: false, gaming_active: false,
      active_game: "", gpu_overdrive: false, blood_moon: false,
      weather_mod: "clear", sheldon_awake: false
    },
    realms: [],
    profile: { starforge_era: 0, bosses_slain: 0, warp_relics: 0, dungeon_best_floor: 1 }
  };

  // Rolling history for Flight Deck sparklines & oscilloscope
  var histGpuT = [], histCpu = [], histRam = [];
  var oscMaster = [], oscDiscord = [], specBars = [];
  for (var hi = 0; hi < 64; hi++) {
    histGpuT.push(35); histCpu.push(0); histRam.push(30);
    oscMaster.push(0); oscDiscord.push(0);
  }
  for (var sb = 0; sb < 32; sb++) specBars.push(0.05);
  var lastHistPush = 0;

  function pal() {
    if (sys.theme === "ghibli") {
      return { a1: "#f8d275", a2: "#6ee7b7", dim: "rgba(248,210,117,0.22)", bg: "#071119", txt: "#fbf8ec", mut: "#9bc2b8" };
    }
    if (sys.theme === "cyberpunk") {
      return { a1: "#00f0ff", a2: "#ff2a85", dim: "rgba(0,240,255,0.20)", bg: "#050912", txt: "#e8fcff", mut: "#7aa8bd" };
    }
    return { a1: "#ff8c2e", a2: "#ffd085", dim: "rgba(255,140,46,0.22)", bg: "#080706", txt: "#fff1dc", mut: "#bba283" };
  }

  function escapeHtml(str) {
    return String(str).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }

  // Shared Host API passed into every registered scene/game module
  var hostApi = {
    pal: pal,
    escapeHtml: escapeHtml,
    getStage: function () { return stageEl; },
    getSize: function () { return { w: cw, h: ch }; },
    getSys: function () { return sys; },
    getWorld: function () { return world; },
    getLife: function () { return life; },
    loadGame: function (gameId, cb) {
      try {
        var local = localStorage.getItem("shield_game_" + gameId);
        if (local) cb(JSON.parse(local));
      } catch (e) {}
      fetch("/api/game/" + encodeURIComponent(gameId))
        .then(function (r) { return r.json(); })
        .then(function (d) { if (d && Object.keys(d).length) cb(d); })
        .catch(function () {});
    },
    saveGame: function (gameId, payload) {
      try { localStorage.setItem("shield_game_" + gameId, JSON.stringify(payload)); } catch (e) {}
      fetch("/api/game/" + encodeURIComponent(gameId), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload)
      }).catch(function () {});
    },
    emitEvent: function (eventName, value) {
      fetch("/api/life_rpg/event", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ event: eventName, value: value === undefined ? 1 : value })
      })
        .then(function (r) { return r.json(); })
        .then(function (d) { if (d && d.profile) life.profile = d.profile; })
        .catch(function () {});
    },
    renderBuffBar: function (el) {
      if (!el) return;
      var buffs = life.buffs || [];
      if (!buffs.length) {
        el.innerHTML = '<span class="life-pill muted">CALM DESK · STANDARD RATES</span>';
        return;
      }
      var html = "";
      for (var i = 0; i < Math.min(5, buffs.length); i++) {
        var b = buffs[i];
        html += '<span class="life-pill" style="border-color:' + b.col + ';color:' + b.col + '">' +
          escapeHtml(b.label) + ' <em>' + escapeHtml(b.effect) + '</em></span>';
      }
      el.innerHTML = html;
    }
  };

  function registerScene(def) {
    if (!def || !def.id) return;
    for (var i = 0; i < scenes.length; i++) {
      if (scenes[i].id === def.id) {
        scenes[i] = def;
        return;
      }
    }
    scenes.push(def);
    scenes.sort(function (a, b) { return (a.order || 99) - (b.order || 99); });
    if (initialized) {
      if (def.init) def.init(hostApi);
      rebuildTabs();
    }
  }

  // ==================== BUILT-IN SCENE 2: HYPERION FLIGHT DECK ====================
  function drawSparkline(c, x, y, w, h, arr, maxVal, col, fillCol) {
    c.fillStyle = "rgba(0,0,0,0.42)";
    c.fillRect(x, y, w, h);
    c.strokeStyle = "rgba(255,255,255,0.08)";
    c.lineWidth = 1;
    c.strokeRect(x, y, w, h);
    c.beginPath();
    for (var i = 0; i < arr.length; i++) {
      var px = x + (i / (arr.length - 1)) * w;
      var py = y + h - Math.min(1, Math.max(0, arr[i] / maxVal)) * (h - 6) - 3;
      if (i === 0) c.moveTo(px, py); else c.lineTo(px, py);
    }
    c.strokeStyle = col;
    c.lineWidth = 2;
    c.stroke();
    c.lineTo(x + w, y + h);
    c.lineTo(x, y + h);
    c.closePath();
    c.fillStyle = fillCol;
    c.fill();
  }

  registerScene({
    id: "telemetry",
    order: 20,
    tab: "02 TELEMETRY",
    tick: function (c, w, h, t, dt, energy) {
      var p = pal();
      var tele = sys.telemetry || {};
      oscMaster.push(sys.peaks.master || 0); if (oscMaster.length > 64) oscMaster.shift();
      oscDiscord.push(sys.peaks.discord || 0); if (oscDiscord.length > 64) oscDiscord.shift();
      for (var b = 0; b < 32; b++) {
        var shape = 0.3 + 0.7 * Math.abs(Math.sin(t * 0.0042 + b * 0.47));
        specBars[b] = specBars[b] * 0.65 + Math.min(1, energy * 1.35 * shape + 0.05) * 0.35;
      }

      c.fillStyle = "#05070c";
      c.fillRect(0, 0, w, h);
      var pad = 22, gap = 14, cardW = (w - pad * 2 - gap * 2) / 3, topY = 14, cardH = 195;
      var cards = [
        {
          title: "RTX 4090 · GPU",
          big: tele.gpu_temp != null ? tele.gpu_temp + "°C" : "--°C",
          sub: (tele.gpu_util != null ? tele.gpu_util + "% LOAD" : "--%") + "  ·  " +
               (tele.gpu_power != null ? tele.gpu_power + "W" : "--W") + "  ·  " +
               (tele.gpu_vram_used != null ? tele.gpu_vram_used + "/" + tele.gpu_vram_total + " GB" : "VRAM --"),
          arr: histGpuT, max: 90, col: p.a1, fill: p.dim
        },
        {
          title: "HYPERION · CPU & RAM",
          big: tele.cpu != null ? tele.cpu + "%" : "--%",
          sub: "RAM " + (tele.ram != null ? tele.ram + "%" : "--%") + "  ·  GAME: " + (sys.activeGame || "STANDBY"),
          arr: histCpu, max: 100, col: p.a2, fill: "rgba(110,231,183,0.16)"
        },
        {
          title: "LINK & INFRASTRUCTURE",
          big: tele.net_down_mbps != null ? tele.net_down_mbps + " Mbps" : "0.0 Mbps",
          sub: "UP " + (tele.net_up_mbps != null ? tele.net_up_mbps : "0.0") + " · SHELDON: " +
               (tele.sheldon_online === true ? "ON" : (tele.sheldon_online === false ? "SLEEP" : "--")) +
               " · DISC: " + (tele.discord_mic_muted ? "MUTED" : "LIVE"),
          arr: histRam, max: 100, col: "#38bdf8", fill: "rgba(56,189,248,0.15)"
        }
      ];

      for (var i = 0; i < 3; i++) {
        var cx = pad + i * (cardW + gap);
        c.fillStyle = "rgba(14, 19, 30, 0.85)";
        c.fillRect(cx, topY, cardW, cardH);
        c.strokeStyle = "rgba(255,255,255,0.11)";
        c.lineWidth = 1;
        c.strokeRect(cx, topY, cardW, cardH);
        c.textAlign = "left";
        c.fillStyle = p.mut;
        c.font = "800 10.5px Segoe UI, sans-serif";
        c.fillText(cards[i].title, cx + 14, topY + 22);
        c.fillStyle = cards[i].col;
        c.font = "700 34px Consolas, monospace";
        c.fillText(cards[i].big, cx + 14, topY + 62);
        c.fillStyle = p.txt;
        c.font = "700 10px Consolas, monospace";
        c.fillText(cards[i].sub.slice(0, 40), cx + 14, topY + 84);
        drawSparkline(c, cx + 12, topY + 98, cardW - 24, 84, cards[i].arr, cards[i].max, cards[i].col, cards[i].fill);
      }

      var scY = topY + cardH + 14, scH = h - scY - 18, scW = w - pad * 2;
      c.fillStyle = "rgba(6, 10, 16, 0.92)";
      c.fillRect(pad, scY, scW, scH);
      c.strokeStyle = p.a1;
      c.lineWidth = 1.2;
      c.strokeRect(pad, scY, scW, scH);
      c.strokeStyle = "rgba(255,255,255,0.06)";
      c.lineWidth = 1;
      for (var gx = pad + 60; gx < pad + scW; gx += 60) { c.beginPath(); c.moveTo(gx, scY); c.lineTo(gx, scY + scH); c.stroke(); }
      for (var gy = scY + 45; gy < scY + scH; gy += 45) { c.beginPath(); c.moveTo(pad, gy); c.lineTo(pad + scW, gy); c.stroke(); }

      c.textAlign = "left";
      c.fillStyle = p.mut;
      c.font = "800 10.5px Consolas, monospace";
      c.fillText("WASAPI LIVE OSCILLOSCOPE  ·  OUT: " + (sys.outputName || "SPEAKERS").slice(0, 34), pad + 14, scY + 20);

      var barW = (scW - 28) / 32;
      for (var sbIdx = 0; sbIdx < 32; sbIdx++) {
        var bh = specBars[sbIdx] * (scH * 0.48);
        c.fillStyle = sbIdx % 2 === 0 ? p.dim : "rgba(110,231,183,0.16)";
        c.fillRect(pad + 14 + sbIdx * barW + 2, scY + scH - 10 - bh, barW - 4, bh);
      }
      var midY = scY + scH * 0.52;
      c.beginPath();
      for (var m = 0; m < oscMaster.length; m++) {
        var mx = pad + 14 + (m / (oscMaster.length - 1)) * (scW - 28);
        var my = midY + Math.sin(m * 0.45 + t * 0.008) * (10 + oscMaster[m] * scH * 0.36);
        if (m === 0) c.moveTo(mx, my); else c.lineTo(mx, my);
      }
      c.strokeStyle = p.a1; c.lineWidth = 2.6; c.stroke();

      c.beginPath();
      for (var d = 0; d < oscDiscord.length; d++) {
        var dx = pad + 14 + (d / (oscDiscord.length - 1)) * (scW - 28);
        var dy = midY + Math.cos(d * 0.52 - t * 0.006) * (6 + oscDiscord[d] * scH * 0.32);
        if (d === 0) c.moveTo(dx, dy); else c.lineTo(dx, dy);
      }
      c.strokeStyle = p.a2; c.lineWidth = 1.8; c.stroke();
    }
  });

  // ==================== BUILT-IN SCENE 3: LIVE EARTH DAY/NIGHT + ISS ====================
  var CONTINENTS = [
    [[-168,65],[-140,70],[-95,69],[-78,62],[-55,52],[-66,44],[-75,35],[-81,25],[-97,25],[-105,20],[-85,10],[-79,9],[-90,15],[-110,24],[-118,33],[-124,48],[-135,58],[-160,60]],
    [[-80,9],[-62,10],[-50,1],[-35,-6],[-38,-15],[-48,-26],[-58,-38],[-67,-55],[-74,-48],[-72,-30],[-71,-18],[-81,-5]],
    [[-10,36],[0,43],[-4,48],[5,52],[10,56],[22,60],[30,70],[55,70],[60,55],[40,46],[28,41],[16,40],[10,44]],
    [[-17,15],[-6,36],[11,37],[32,31],[43,12],[51,11],[41,-5],[35,-25],[20,-35],[12,-18],[9,4],[-8,5]],
    [[32,31],[48,30],[58,22],[68,24],[77,8],[88,22],[100,14],[108,21],[121,31],[129,40],[142,52],[165,64],[140,72],[100,74],[60,70],[55,52],[40,42]],
    [[114,-22],[130,-12],[143,-11],[153,-26],[147,-38],[135,-35],[115,-34]],
    [[-52,60],[-42,60],[-20,72],[-25,82],[-55,81],[-68,76]]
  ];
  var WORLD_CITIES = [
    ["BOS",-71.06,42.36],["NYC",-74,40.7],["LA",-118.2,34],["LON",-0.1,51.5],["PAR",2.35,48.85],
    ["BER",13.4,52.5],["CAI",31.2,30],["DXB",55.3,25.2],["DEL",77.2,28.6],["SIN",103.8,1.35],
    ["TYO",139.7,35.7],["SYD",151.2,-33.8],["SAO",-46.6,-23.5],["MEX",-99.1,19.4]
  ];

  function sunSubsolar() {
    var now = new Date();
    var start = new Date(Date.UTC(now.getUTCFullYear(), 0, 0));
    var doy = Math.floor((now - start) / 86400000);
    var decl = -23.44 * Math.cos((2 * Math.PI / 365) * (doy + 10));
    var utcHrs = now.getUTCHours() + now.getUTCMinutes() / 60 + now.getUTCSeconds() / 3600;
    var subLon = (12 - utcHrs) * 15;
    if (subLon > 180) subLon -= 360;
    if (subLon < -180) subLon += 360;
    return { lat: decl, lon: subLon };
  }

  registerScene({
    id: "earth",
    order: 30,
    tab: "03 EARTH+ISS",
    tick: function (c, w, h, t) {
      var p = pal();
      c.fillStyle = "#040812"; c.fillRect(0, 0, w, h);
      var mapX = 24, mapY = 14, mapW = w - 48, mapH = h - 94;
      function projX(lon) { return mapX + ((lon + 180) / 360) * mapW; }
      function projY(lat) { return mapY + ((90 - lat) / 180) * mapH; }

      c.fillStyle = "#081426"; c.fillRect(mapX, mapY, mapW, mapH);
      c.strokeStyle = "rgba(120, 175, 230, 0.09)"; c.lineWidth = 1;
      for (var lon = -150; lon <= 150; lon += 30) { var lx = projX(lon); c.beginPath(); c.moveTo(lx, mapY); c.lineTo(lx, mapY + mapH); c.stroke(); }
      for (var lat = -60; lat <= 60; lat += 30) { var ly = projY(lat); c.beginPath(); c.moveTo(mapX, ly); c.lineTo(mapX + mapW, ly); c.stroke(); }

      c.fillStyle = "#162d47"; c.strokeStyle = "rgba(110, 195, 240, 0.35)"; c.lineWidth = 1.2;
      for (var i = 0; i < CONTINENTS.length; i++) {
        var poly = CONTINENTS[i];
        c.beginPath();
        for (var k = 0; k < poly.length; k++) {
          var px = projX(poly[k][0]), py = projY(poly[k][1]);
          if (k === 0) c.moveTo(px, py); else c.lineTo(px, py);
        }
        c.closePath(); c.fill(); c.stroke();
      }

      var sun = sunSubsolar();
      var declRad = sun.lat * Math.PI / 180;
      var termPts = [];
      for (var tLon = -180; tLon <= 180; tLon += 4) {
        var ha = (tLon - sun.lon) * Math.PI / 180;
        var tLat = Math.atan(-Math.cos(ha) / (Math.tan(declRad) || 0.001)) * 180 / Math.PI;
        termPts.push([projX(tLon), projY(tLat)]);
      }
      c.fillStyle = "rgba(2, 5, 14, 0.62)";
      c.beginPath(); c.moveTo(termPts[0][0], termPts[0][1]);
      for (var tp = 1; tp < termPts.length; tp++) c.lineTo(termPts[tp][0], termPts[tp][1]);
      var nightBot = sun.lat >= 0;
      c.lineTo(mapX + mapW, nightBot ? mapY + mapH : mapY);
      c.lineTo(mapX, nightBot ? mapY + mapH : mapY);
      c.closePath(); c.fill();

      c.strokeStyle = "rgba(255, 185, 90, 0.72)"; c.lineWidth = 2;
      c.beginPath();
      for (var tl = 0; tl < termPts.length; tl++) { if (tl === 0) c.moveTo(termPts[tl][0], termPts[tl][1]); else c.lineTo(termPts[tl][0], termPts[tl][1]); }
      c.stroke();

      var sx = projX(sun.lon), sy = projY(sun.lat);
      c.fillStyle = "rgba(255, 215, 90, 0.25)"; c.beginPath(); c.arc(sx, sy, 14, 0, Math.PI * 2); c.fill();
      c.fillStyle = "#ffe066"; c.beginPath(); c.arc(sx, sy, 5, 0, Math.PI * 2); c.fill();

      for (var ci = 0; ci < WORLD_CITIES.length; ci++) {
        var ct = WORLD_CITIES[ci], cx2 = projX(ct[1]), cy2 = projY(ct[2]), isHome = ct[0] === "BOS";
        c.fillStyle = isHome ? p.a1 : "#ffd085";
        c.beginPath(); c.arc(cx2, cy2, isHome ? 4 : 2.3, 0, Math.PI * 2); c.fill();
        if (isHome) {
          c.strokeStyle = p.a1; c.lineWidth = 1.4;
          c.beginPath(); c.arc(cx2, cy2, 7 + ((t * 0.015) % 14), 0, Math.PI * 2); c.stroke();
        }
      }

      var iss = world.iss;
      if (iss) {
        var inc = 51.6, phase0 = Math.asin(Math.max(-0.99, Math.min(0.99, iss.lat / inc)));
        c.strokeStyle = "rgba(0, 240, 255, 0.32)"; c.lineWidth = 1.4; c.setLineDash([5, 5]);
        c.beginPath();
        var prevLon = null;
        for (var step = -40; step <= 80; step += 2) {
          var plon = iss.lon + step * 3;
          while (plon > 180) plon -= 360;
          while (plon < -180) plon += 360;
          var plat = inc * Math.sin(phase0 + step * 0.052);
          var px2 = projX(plon), py2 = projY(plat);
          if (prevLon === null || Math.abs(plon - prevLon) > 40) c.moveTo(px2, py2); else c.lineTo(px2, py2);
          prevLon = plon;
        }
        c.stroke(); c.setLineDash([]);

        var tr = world.iss_trail || [];
        if (tr.length > 1) {
          c.strokeStyle = "#00f0ff"; c.lineWidth = 2.2; c.beginPath();
          for (var ti = 0; ti < tr.length; ti++) {
            var tx = projX(tr[ti][1]), ty = projY(tr[ti][0]);
            if (ti === 0 || Math.abs(tr[ti][1] - tr[ti - 1][1]) > 40) c.moveTo(tx, ty); else c.lineTo(tx, ty);
          }
          c.stroke();
        }
        var ix = projX(iss.lon), iy = projY(iss.lat);
        c.strokeStyle = "#00f0ff"; c.lineWidth = 1.8;
        c.beginPath(); c.arc(ix, iy, 9 + ((t * 0.022) % 16), 0, Math.PI * 2); c.stroke();
        c.fillStyle = "#fff"; c.fillRect(ix - 5, iy - 1.5, 10, 3);
        c.fillStyle = "#00f0ff"; c.fillRect(ix - 1.5, iy - 5, 3, 10);
        c.font = "800 11px Consolas, monospace"; c.textAlign = "left";
        c.fillText("ISS LIVE", ix + 13, iy + 4);
      }

      c.strokeStyle = p.a1; c.lineWidth = 1.2; c.strokeRect(mapX, mapY, mapW, mapH);
      var barY = mapY + mapH + 12, barH = 56;
      c.fillStyle = "rgba(12, 18, 30, 0.88)"; c.fillRect(mapX, barY, mapW, barH);
      c.strokeStyle = "rgba(255,255,255,0.12)"; c.strokeRect(mapX, barY, mapW, barH);
      var stats = iss ? [
        ["ISS POSITION", iss.lat.toFixed(2) + "°, " + iss.lon.toFixed(2) + "°"],
        ["ALTITUDE", iss.alt_km + " KM"],
        ["VELOCITY", iss.vel_kmh.toLocaleString() + " KM/H"],
        ["ILLUMINATION", iss.vis],
        ["DIST FROM " + (world.home.city || "BOSTON"), iss.dist_nm.toLocaleString() + " NM"]
      ] : [["ISS TELEMETRY", "ACQUIRING ORBITAL LINK..."]];
      var colW = mapW / stats.length;
      c.textAlign = "left";
      for (var s = 0; s < stats.length; s++) {
        var sx2 = mapX + 16 + s * colW;
        c.fillStyle = p.mut; c.font = "800 9.5px Segoe UI, sans-serif"; c.fillText(stats[s][0], sx2, barY + 20);
        c.fillStyle = s === 0 ? "#00f0ff" : p.txt; c.font = "700 16px Consolas, monospace"; c.fillText(stats[s][1], sx2, barY + 42);
      }
    }
  });

  // ==================== BUILT-IN SCENE 4: CALM COMMAND ====================
  registerScene({
    id: "command",
    order: 40,
    tab: "04 COMMAND",
    tick: function (c, w, h, t) {
      var p = pal();
      c.fillStyle = "#05070c"; c.fillRect(0, 0, w, h);
      var pad = 22, gap = 14, topY = 14, cardH = h - 32;
      var w1 = 290, w2 = 344, w3 = w - pad * 2 - gap * 2 - w1 - w2;
      var x1 = pad, x2 = x1 + w1 + gap, x3 = x2 + w2 + gap;

      function box(x, y, bw, bh, title) {
        c.fillStyle = "rgba(13, 18, 29, 0.88)"; c.fillRect(x, y, bw, bh);
        c.strokeStyle = "rgba(255,255,255,0.11)"; c.lineWidth = 1; c.strokeRect(x, y, bw, bh);
        c.textAlign = "left"; c.fillStyle = p.mut; c.font = "800 10.5px Segoe UI, sans-serif";
        c.fillText(title, x + 16, y + 24);
      }

      var wx = world.weather;
      box(x1, topY, w1, cardH, (wx ? wx.city : "BOSTON") + " · LIVE WEATHER");
      if (wx) {
        c.fillStyle = p.a1; c.font = "300 76px Segoe UI, sans-serif"; c.fillText(wx.temp_f + "°", x1 + 16, topY + 112);
        c.fillStyle = p.txt; c.font = "800 15px Segoe UI, sans-serif"; c.fillText(wx.cond, x1 + 16, topY + 144);
        c.fillStyle = p.mut; c.font = "700 12px Consolas, monospace"; c.fillText("FEELS LIKE " + wx.feels_f + "°F", x1 + 16, topY + 168);
        var rows = [
          ["HIGH / LOW", wx.high_f + "° / " + wx.low_f + "°"],
          ["WIND", wx.wind_mph + " MPH"],
          ["HUMIDITY", wx.humidity + "%"],
          ["PRECIP CHANCE", wx.precip_pct + "%"],
          ["SUNRISE", wx.sunrise || "--:--"],
          ["SUNSET", wx.sunset || "--:--"]
        ];
        for (var wr = 0; wr < rows.length; wr++) {
          var ry = topY + 216 + wr * 44;
          c.strokeStyle = "rgba(255,255,255,0.07)"; c.beginPath(); c.moveTo(x1 + 16, ry - 18); c.lineTo(x1 + w1 - 16, ry - 18); c.stroke();
          c.fillStyle = p.mut; c.font = "700 11px Segoe UI, sans-serif"; c.textAlign = "left"; c.fillText(rows[wr][0], x1 + 16, ry + 4);
          c.fillStyle = p.txt; c.font = "700 14px Consolas, monospace"; c.textAlign = "right"; c.fillText(rows[wr][1], x1 + w1 - 16, ry + 4);
        }
        c.textAlign = "left";
      }

      var fl = world.flights;
      var rangeNm = (fl && fl.range_nm) || 100;
      box(x2, topY, w2, cardH, "OVERHEAD AIRSPACE · " + rangeNm + " NM RADAR");
      var rcx = x2 + w2 * 0.5, rcy = topY + 154, rRad = 108;
      c.fillStyle = "#040d0a"; c.beginPath(); c.arc(rcx, rcy, rRad, 0, Math.PI * 2); c.fill();
      c.strokeStyle = "rgba(52, 211, 153, 0.25)"; c.lineWidth = 1;
      c.beginPath(); c.arc(rcx, rcy, rRad, 0, Math.PI * 2); c.stroke();
      c.beginPath(); c.arc(rcx, rcy, rRad * 0.5, 0, Math.PI * 2); c.stroke();
      c.beginPath(); c.moveTo(rcx - rRad, rcy); c.lineTo(rcx + rRad, rcy); c.moveTo(rcx, rcy - rRad); c.lineTo(rcx, rcy + rRad); c.stroke();
      // Subtle range labels & home center dot
      c.fillStyle = "rgba(110, 231, 183, 0.45)"; c.font = "700 8.5px Consolas, monospace"; c.textAlign = "left";
      c.fillText((rangeNm / 2) + "nm", rcx + 3, rcy - rRad * 0.5 + 10);
      c.fillText(rangeNm + "nm", rcx + 3, rcy - rRad + 11);
      c.fillStyle = p.a1; c.beginPath(); c.arc(rcx, rcy, 2.5, 0, Math.PI * 2); c.fill();

      var sweep = (t * 0.0014) % (Math.PI * 2);
      c.fillStyle = "rgba(52, 211, 153, 0.14)";
      c.beginPath(); c.moveTo(rcx, rcy); c.arc(rcx, rcy, rRad, sweep - 0.45, sweep); c.closePath(); c.fill();
      c.strokeStyle = "#34d399"; c.lineWidth = 1.6;
      c.beginPath(); c.moveTo(rcx, rcy); c.lineTo(rcx + Math.cos(sweep) * rRad, rcy + Math.sin(sweep) * rRad); c.stroke();

      if (fl && fl.aircraft) {
        var hLat = fl.home[0], hLon = fl.home[1], cosLat = Math.cos(hLat * Math.PI / 180);
        var placedLabels = [];
        for (var fi = 0; fi < fl.aircraft.length; fi++) {
          var ac = fl.aircraft[fi];
          var bx = rcx + ((ac.lon - hLon) * 60 * cosLat / rangeNm) * rRad;
          var by = rcy + (-(ac.lat - hLat) * 60 / rangeNm) * rRad;
          if (Math.hypot(bx - rcx, by - rcy) > rRad - 5) continue;
          // Directional aircraft chevron + heading trail
          var trk = (ac.track - 90) * Math.PI / 180;
          c.strokeStyle = "rgba(110,231,183,0.45)"; c.lineWidth = 1.3;
          c.beginPath(); c.moveTo(bx, by); c.lineTo(bx - Math.cos(trk) * 11, by - Math.sin(trk) * 11); c.stroke();
          c.save(); c.translate(bx, by); c.rotate(trk);
          c.fillStyle = "#6ee7b7";
          c.beginPath(); c.moveTo(5.5, 0); c.lineTo(-3.5, -3.5); c.lineTo(-2, 0); c.lineTo(-3.5, 3.5); c.closePath(); c.fill();
          c.restore();
          // Anti-overlap callsign label placement
          if (fi < 7) {
            var lx = bx + 7, ly = by + 3;
            if (lx > rcx + rRad - 46) lx = bx - 48;
            var hit = false;
            for (var pl = 0; pl < placedLabels.length; pl++) {
              if (Math.abs(placedLabels[pl][0] - lx) < 46 && Math.abs(placedLabels[pl][1] - ly) < 12) { hit = true; break; }
            }
            if (!hit) {
              placedLabels.push([lx, ly]);
              c.fillStyle = "#d1fae5"; c.font = "700 9px Consolas, monospace"; c.textAlign = "left";
              c.fillText(ac.callsign, lx, ly);
            }
          }
        }
        if (!fl.aircraft.length) {
          c.fillStyle = "rgba(110, 231, 183, 0.55)"; c.font = "700 10px Consolas, monospace"; c.textAlign = "center";
          c.fillText("QUIET SKIES · " + rangeNm + " NM", rcx, rcy + 26);
          c.textAlign = "left";
        }
        c.fillStyle = "#34d399"; c.font = "800 13px Consolas, monospace";
        c.fillText(fl.airborne + " AIRBORNE  ·  " + (fl.ground || 0) + " AT GATE", x2 + 16, topY + 286);
        var shown = Math.min(5, fl.aircraft.length);
        for (var ai = 0; ai < shown; ai++) {
          var a2 = fl.aircraft[ai], ay = topY + 318 + ai * 36;
          c.fillStyle = "rgba(0,0,0,0.34)"; c.fillRect(x2 + 14, ay - 16, w2 - 28, 28);
          c.fillStyle = p.txt; c.font = "800 12px Consolas, monospace";
          c.fillText(a2.callsign.padEnd(9, " ") + a2.type, x2 + 22, ay + 2);
          c.textAlign = "right"; c.fillStyle = "#6ee7b7";
          var altTxt = (Math.round(a2.alt / 100) * 100).toLocaleString() + "ft";
          c.fillText(altTxt + " · " + a2.dist_nm + "nm", x2 + w2 - 22, ay + 2);
          c.textAlign = "left";
        }
      }

      var tele = sys.telemetry || {};
      var prof = life.profile || {};
      box(x3, topY, w3, cardH, "DESK & LIFE RPG STATUS");
      var items = [
        { lbl: "HYPERION GPU", val: tele.gpu_temp != null ? tele.gpu_temp + "°C · " + tele.gpu_util + "%" : "--", sub: (tele.gpu_power != null ? tele.gpu_power + "W · CPU " + tele.cpu + "%" : "READY"), col: p.a1 },
        { lbl: "SHELDON SERVER", val: tele.sheldon_online === true ? "ONLINE" : (tele.sheldon_online === false ? "ASLEEP (2.5W)" : "CHECKING"), sub: "LOCAL AI & HA NODE", col: tele.sheldon_online ? "#22c55e" : "#f59e0b" },
        { lbl: "DISCORD MIC", val: tele.discord_mic_muted ? "MUTED" : "BRIDGE LIVE", sub: life.flags.discord_party ? "PARTY BUFF ACTIVE!" : "VB-CABLE + FOCUSRITE", col: tele.discord_mic_muted ? "#ff453a" : "#22c55e" },
        { lbl: "LIFE BUFFS LIVE", val: (life.buffs || []).length + " ACTIVE", sub: ((life.buffs || [])[0] ? life.buffs[0].label : "CALM DESK MODE"), col: "#00f0ff" },
        { lbl: "CROSS-GAME META", val: "ERA " + ((prof.starforge_era || 0) + 1) + " · FL " + (prof.dungeon_best_floor || 1), sub: (prof.warp_relics || 0) + " WARP RELICS · " + (life.realms || []).length + " REALMS", col: p.a2 }
      ];
      for (var st = 0; st < items.length; st++) {
        var sy2 = topY + 46 + st * 88;
        c.fillStyle = "rgba(0,0,0,0.38)"; c.fillRect(x3 + 14, sy2, w3 - 28, 76);
        c.strokeStyle = "rgba(255,255,255,0.08)"; c.strokeRect(x3 + 14, sy2, w3 - 28, 76);
        c.fillStyle = p.mut; c.font = "800 9.5px Segoe UI, sans-serif"; c.fillText(items[st].lbl, x3 + 24, sy2 + 20);
        c.fillStyle = items[st].col; c.font = "800 19px Consolas, monospace"; c.fillText(items[st].val, x3 + 24, sy2 + 46);
        c.fillStyle = p.mut; c.font = "700 10px Consolas, monospace"; c.fillText(items[st].sub, x3 + 24, sy2 + 64);
      }
    }
  });

  // ==================== HOST LIFECYCLE & SCENE SWITCHING ====================
  function rebuildTabs() {
    var wrap = document.getElementById("liveTabs");
    if (!wrap) return;
    wrap.innerHTML = "";
    for (var i = 0; i < scenes.length; i++) {
      (function (idx, sc) {
        var btn = document.createElement("button");
        btn.className = "live-tab" + (idx === sceneIdx ? " active" : "");
        btn.textContent = sc.tab || sc.id.toUpperCase();
        btn.addEventListener("click", function (e) { e.stopPropagation(); setScene(idx); });
        wrap.appendChild(btn);
      })(i, scenes[i]);
    }
  }

  function pollFeeds() {
    if (!active) return;
    fetch("/api/live_desk")
      .then(function (r) { return r.json(); })
      .then(function (d) {
        if (!d) return;
        if (d.home) world.home = d.home;
        if (d.iss) world.iss = d.iss;
        if (d.iss_trail) world.iss_trail = d.iss_trail;
        if (d.weather) world.weather = d.weather;
        if (d.flights) world.flights = d.flights;
      })
      .catch(function () {});
    fetch("/api/life_rpg")
      .then(function (r) { return r.json(); })
      .then(function (d) {
        if (d && d.flags) {
          life = d;
          var cur = scenes[sceneIdx];
          if (cur && cur.onLifeUpdate) cur.onLifeUpdate(life);
        }
      })
      .catch(function () {});
  }

  function resize() {
    if (!canvas) return;
    var r = canvas.getBoundingClientRect();
    cw = Math.max(320, Math.floor(r.width || window.innerWidth));
    ch = Math.max(240, Math.floor(r.height || (window.innerHeight - 46)));
    canvas.width = cw;
    canvas.height = ch;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
  }

  function setScene(idx) {
    if (!scenes.length) return;
    var prev = scenes[sceneIdx];
    var nextIdx = (idx + scenes.length) % scenes.length;
    if (prev && prev.onExit && nextIdx !== sceneIdx) prev.onExit();
    sceneIdx = nextIdx;
    var tabs = document.querySelectorAll("#liveTabs .live-tab");
    for (var i = 0; i < tabs.length; i++) tabs[i].classList.toggle("active", i === sceneIdx);
    var cur = scenes[sceneIdx];
    if (cur && cur.onEnter) cur.onEnter();
  }

  function setPinned(val) {
    pinned = !!val;
    var btn = document.getElementById("btnIdlePin");
    if (btn) {
      btn.classList.toggle("active", pinned);
      btn.textContent = pinned ? "PINNED" : "PIN";
    }
  }

  function enter(manual, targetScene) {
    if (active) {
      if (typeof targetScene === "number") setScene(targetScene);
      return;
    }
    active = true;
    var el = document.getElementById("idleShowcase");
    if (el) el.classList.remove("hidden");
    resize();
    lastFrameT = 0;
    var cur = scenes[sceneIdx];
    if (typeof targetScene === "number") setScene(targetScene);
    else if (manual) setScene(0);
    else if (cur && cur.onEnter) cur.onEnter();
    pollFeeds();
    clearInterval(pollTimer);
    pollTimer = setInterval(pollFeeds, 12000);
    clearInterval(rotateTimer);
    rotateTimer = setInterval(function () {
      if (active && !pinned) setScene(sceneIdx + 1);
    }, 60000);
  }

  function exit() {
    if (!active) return;
    active = false;
    var cur = scenes[sceneIdx];
    if (cur && cur.onExit) cur.onExit();
    clearInterval(rotateTimer);
    clearInterval(pollTimer);
    var el = document.getElementById("idleShowcase");
    if (el) el.classList.add("hidden");
    if (onExitCb) onExitCb();
  }

  function initHost(exitCallback) {
    onExitCb = exitCallback;
    canvas = document.getElementById("idleCanvas");
    ctx = canvas ? canvas.getContext("2d") : null;
    stageEl = document.getElementById("idleStage");

    for (var i = 0; i < scenes.length; i++) {
      if (scenes[i].init) scenes[i].init(hostApi);
    }
    initialized = true;
    rebuildTabs();

    var pinBtn = document.getElementById("btnIdlePin");
    if (pinBtn) pinBtn.addEventListener("click", function (e) { e.stopPropagation(); setPinned(!pinned); });
    var exitBtn = document.getElementById("btnIdleExit");
    if (exitBtn) exitBtn.addEventListener("click", function (e) { e.stopPropagation(); exit(); });

    if (stageEl) {
      var sx = 0, moved = false;
      stageEl.addEventListener("touchstart", function (e) {
        if (!e.touches.length) return;
        sx = e.touches[0].clientX; moved = false;
      }, { passive: true });
      stageEl.addEventListener("touchmove", function (e) {
        if (!e.touches.length) return;
        if (Math.abs(e.touches[0].clientX - sx) > 30) moved = true;
      }, { passive: true });
      stageEl.addEventListener("touchend", function (e) {
        if (!e.changedTouches.length) return;
        var dx = e.changedTouches[0].clientX - sx;
        if (moved && Math.abs(dx) > 58) {
          setScene(sceneIdx + (dx < 0 ? 1 : -1));
        } else if (!moved && e.target === canvas) {
          var cur = scenes[sceneIdx];
          if (cur && cur.onTap) {
            var r = canvas.getBoundingClientRect();
            cur.onTap(e.changedTouches[0].clientX - r.left, e.changedTouches[0].clientY - r.top);
          }
        }
      }, { passive: true });
      stageEl.addEventListener("click", function (e) {
        if (moved || e.target !== canvas) return;
        var cur = scenes[sceneIdx];
        if (cur && cur.onTap) {
          var r = canvas.getBoundingClientRect();
          cur.onTap(e.clientX - r.left, e.clientY - r.top);
        }
      });
    }
    window.addEventListener("resize", function () { if (active) resize(); });
  }

  window.LiveIdle = {
    registerScene: registerScene,
    init: initHost,
    isActive: function () { return active; },
    enter: enter,
    exit: exit,
    updateClock: function (timeStr, dateStr) {
      var c = document.getElementById("liveClock");
      if (c) c.textContent = timeStr + " · " + dateStr;
    },
    updateData: function (d) {
      if (d.theme) sys.theme = d.theme;
      if (d.outputName) sys.outputName = d.outputName;
      if (d.activeGame) sys.activeGame = d.activeGame;
      if (d.peaks) sys.peaks = d.peaks;
      if (d.telemetry) {
        sys.telemetry = d.telemetry;
        var now = Date.now();
        if (now - lastHistPush >= 1500) {
          lastHistPush = now;
          histGpuT.push(d.telemetry.gpu_temp || 0); if (histGpuT.length > 64) histGpuT.shift();
          histCpu.push(d.telemetry.cpu || 0); if (histCpu.length > 64) histCpu.shift();
          histRam.push(d.telemetry.ram || 0); if (histRam.length > 64) histRam.shift();
        }
      }
    },
    tick: function (t, energy) {
      if (!active || !ctx || !scenes.length) return;
      var dt = lastFrameT ? Math.min(0.1, (t - lastFrameT) * 0.001) : 0.033;
      lastFrameT = t;
      var cur = scenes[sceneIdx];
      if (cur && cur.tick) cur.tick(ctx, cw, ch, t, dt, energy);
    }
  };
})();
