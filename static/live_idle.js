/* Hyperion Shield Deck — 4-Scene Living Desk Console
   Scenes:
     0: STARFORGE (Interactive Mini-4X / RTS Space Empire with persistent save)
     1: FLIGHT DECK (Real-time Hyperion RTX 4090 / CPU / Net sparklines + CRT Audio Oscilloscope)
     2: EARTH + ISS (Live Solar Day/Night Terminator + City Lights + Real-Time ISS Orbit)
     3: CALM COMMAND (Boston Weather + Live 25nm Overhead Flight Radar + Rig/Sheldon/Discord Status)
   Tuned for Tegra K1 @ 30fps (zero per-frame radial gradients, zero shadowBlur). */
(function () {
  "use strict";

  var SCENE_META = [
    { id: "starforge", label: "STARFORGE", short: "01 STARFORGE" },
    { id: "telemetry", label: "FLIGHT DECK", short: "02 FLIGHT DECK" },
    { id: "earth", label: "EARTH + ISS", short: "03 EARTH + ISS" },
    { id: "command", label: "CALM COMMAND", short: "04 COMMAND" }
  ];

  var active = false;
  var sceneIdx = 0;
  var pinned = false;
  var rotateTimer = null;
  var pollTimer = null;
  var onExitCb = null;

  var canvas = null;
  var ctx = null;
  var cw = 960;
  var ch = 540;

  // Live data injected by deck.js (WS) and polled from /api/live_desk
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

  // Rolling history for Flight Deck sparklines & oscilloscope
  var histGpuT = [], histGpuU = [], histCpu = [], histRam = [];
  var oscMaster = [], oscDiscord = [], specBars = [];
  for (var hi = 0; hi < 64; hi++) {
    histGpuT.push(35); histGpuU.push(0); histCpu.push(0); histRam.push(30);
    oscMaster.push(0); oscDiscord.push(0);
  }
  for (var sb = 0; sb < 32; sb++) specBars.push(0.05);
  var lastHistPush = 0;

  // ==================== THEME PALETTE HELPER ====================
  function pal() {
    if (sys.theme === "ghibli") {
      return { a1: "#f8d275", a2: "#6ee7b7", dim: "rgba(248,210,117,0.22)", bg: "#071119", txt: "#fbf8ec", mut: "#9bc2b8" };
    }
    if (sys.theme === "cyberpunk") {
      return { a1: "#00f0ff", a2: "#ff2a85", dim: "rgba(0,240,255,0.20)", bg: "#050912", txt: "#e8fcff", mut: "#7aa8bd" };
    }
    return { a1: "#ff8c2e", a2: "#ffd085", dim: "rgba(255,140,46,0.22)", bg: "#080706", txt: "#fff1dc", mut: "#bba283" };
  }

  // ==================== SCENE 0: STARFORGE MINI-4X / RTS SPACE EMPIRE ====================
  var ERAS = [
    { name: "ERA I · ORBITAL DAWN", reqSci: 120, reqAlloy: 150, mult: 1.0 },
    { name: "ERA II · ASTEROID GUILD", reqSci: 420, reqAlloy: 500, mult: 1.55 },
    { name: "ERA III · STARSHIP FOUNDRY", reqSci: 1100, reqAlloy: 1400, mult: 2.35 },
    { name: "ERA IV · DYSON MATRIX", reqSci: 2800, reqAlloy: 3600, mult: 3.6 },
    { name: "ERA V · GALACTIC CORE", reqSci: 999999, reqAlloy: 999999, mult: 5.5 }
  ];

  var sf = {
    alloy: 90,
    credits: 120,
    science: 15,
    era: 0,
    miners: 2,
    fighters: 2,
    modules: 1,
    wave: 1,
    kills: 0,
    lastSaveTs: Date.now()
  };

  var sfStars = [];
  for (var si = 0; si < 95; si++) {
    sfStars.push({ x: Math.random(), y: Math.random(), r: 0.7 + Math.random() * 1.4, tw: Math.random() * 6.28 });
  }
  var sfAsteroids = [];
  var sfUnits = []; // miners & fighters
  var sfRaiders = [];
  var sfLasers = [];
  var sfPops = []; // explosions & floating +text
  var sfRally = null; // { x, y, ttl }
  var sfStrikeCd = 0;
  var sfNextWave = 14;
  var sfLastSim = 0;
  var sfSaveAccum = 0;
  var sfLoaded = false;

  function sfCosts() {
    return {
      miner: Math.round(45 * Math.pow(1.42, sf.miners - 1)),
      fighter: Math.round(60 * Math.pow(1.42, sf.fighters - 1)),
      module: Math.round(110 * Math.pow(1.58, sf.modules)),
      eraSci: ERAS[sf.era].reqSci,
      eraAlloy: ERAS[sf.era].reqAlloy
    };
  }

  function sfInitField() {
    sfAsteroids = [];
    for (var i = 0; i < 7; i++) {
      var ang = (i / 7) * Math.PI * 2 + 0.3;
      var dist = 165 + (i % 2) * 58;
      var verts = [];
      for (var v = 0; v < 7; v++) {
        var va = (v / 7) * Math.PI * 2;
        var vr = 10 + (v % 3) * 3.5 + (i % 2) * 2;
        verts.push([Math.cos(va) * vr, Math.sin(va) * vr]);
      }
      sfAsteroids.push({ ang: ang, dist: dist, spd: 0.04 + (i % 3) * 0.015, rot: Math.random() * 6, verts: verts, rich: i % 2 === 0 });
    }
    sfSyncUnitCounts();
  }

  function sfSyncUnitCounts() {
    var mCount = 0, fCount = 0;
    for (var i = 0; i < sfUnits.length; i++) {
      if (sfUnits[i].kind === "miner") mCount++;
      else fCount++;
    }
    while (mCount < Math.min(10, sf.miners)) {
      sfUnits.push({ kind: "miner", x: cw * 0.5, y: ch * 0.5, vx: 0, vy: 0, astIdx: mCount % 7, state: "out", cargo: 0, mineT: 0 });
      mCount++;
    }
    while (fCount < Math.min(12, sf.fighters)) {
      sfUnits.push({ kind: "fighter", x: cw * 0.5 + 80, y: ch * 0.5, ang: fCount * 1.1, orbitR: 78 + (fCount % 3) * 18, fireCd: 0 });
      fCount++;
    }
  }

  function sfLoadSave() {
    if (sfLoaded) return;
    sfLoaded = true;
    try {
      var local = localStorage.getItem("shield_starforge_v1");
      if (local) sfApplyLoaded(JSON.parse(local));
    } catch (e) {}
    fetch("/api/starforge")
      .then(function (r) { return r.json(); })
      .then(function (d) {
        if (d && typeof d.alloy === "number") sfApplyLoaded(d);
      })
      .catch(function () {});
  }

  function sfApplyLoaded(d) {
    if (!d || typeof d.alloy !== "number") return;
    var elapsed = Math.min(14400, Math.max(0, (Date.now() - (d.lastSaveTs || Date.now())) / 1000));
    sf.era = Math.max(0, Math.min(ERAS.length - 1, d.era || 0));
    sf.miners = Math.max(1, d.miners || 2);
    sf.fighters = Math.max(1, d.fighters || 2);
    sf.modules = Math.max(1, d.modules || 1);
    sf.wave = Math.max(1, d.wave || 1);
    sf.kills = Math.max(0, d.kills || 0);
    var mult = ERAS[sf.era].mult;
    // Gentle offline accrual capped at 4h so returning feels rewarding
    var offAlloy = elapsed * sf.miners * 0.45 * mult;
    var offCred = elapsed * (sf.miners * 0.55 + sf.modules * 0.8) * mult;
    var offSci = elapsed * (0.22 + sf.modules * 0.25) * mult;
    sf.alloy = (d.alloy || 0) + offAlloy;
    sf.credits = (d.credits || 0) + offCred;
    sf.science = (d.science || 0) + offSci;
    sf.lastSaveTs = Date.now();
    sfSyncUnitCounts();
    sfUpdateHudDom();
  }

  function sfPersist() {
    sf.lastSaveTs = Date.now();
    var payload = {
      alloy: Math.round(sf.alloy),
      credits: Math.round(sf.credits),
      science: Math.round(sf.science),
      era: sf.era,
      miners: sf.miners,
      fighters: sf.fighters,
      modules: sf.modules,
      wave: sf.wave,
      kills: sf.kills,
      lastSaveTs: sf.lastSaveTs
    };
    try { localStorage.setItem("shield_starforge_v1", JSON.stringify(payload)); } catch (e) {}
    fetch("/api/starforge", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    }).catch(function () {});
  }

  function sfAction(kind) {
    var c = sfCosts();
    if (kind === "miner" && sf.credits >= c.miner) {
      sf.credits -= c.miner;
      sf.miners++;
      sfSyncUnitCounts();
      sfPops.push({ x: cw * 0.5, y: ch * 0.5 - 38, txt: "+MINER LAUNCHED", col: "#6ee7b7", ttl: 1.5 });
      sfPersist();
    } else if (kind === "fighter" && sf.alloy >= c.fighter) {
      sf.alloy -= c.fighter;
      sf.fighters++;
      sfSyncUnitCounts();
      sfPops.push({ x: cw * 0.5, y: ch * 0.5 - 38, txt: "+CORVETTE DEPLOYED", col: "#00f0ff", ttl: 1.5 });
      sfPersist();
    } else if (kind === "module" && sf.alloy >= c.module && sf.credits >= c.module) {
      sf.alloy -= c.module;
      sf.credits -= c.module;
      sf.modules++;
      sfPops.push({ x: cw * 0.5, y: ch * 0.5 - 42, txt: "+ORBITAL MODULE", col: "#ffd085", ttl: 1.7 });
      sfPersist();
    } else if (kind === "era" && sf.era < ERAS.length - 1 && sf.science >= c.eraSci && sf.alloy >= c.eraAlloy) {
      sf.science -= c.eraSci;
      sf.alloy -= c.eraAlloy;
      sf.era++;
      sfPops.push({ x: cw * 0.5, y: ch * 0.5 - 50, txt: ERAS[sf.era].name, col: "#fff0b8", ttl: 2.6, big: true });
      sfPersist();
    }
    sfUpdateHudDom();
  }

  function sfTapSpace(px, py) {
    sfRally = { x: px, y: py, ttl: 5.0 };
    if (sfStrikeCd <= 0 && sfRaiders.length > 0) {
      // Orbital plasma lance hits nearest raider to tap!
      var best = null, bestD = 180;
      for (var i = 0; i < sfRaiders.length; i++) {
        var r = sfRaiders[i];
        var d = Math.hypot(r.x - px, r.y - py);
        if (d < bestD) { bestD = d; best = r; }
      }
      if (best) {
        sfStrikeCd = 6.0;
        var dmg = 45 * ERAS[sf.era].mult;
        best.hp -= dmg;
        sfLasers.push({ x1: cw * 0.5, y1: ch * 0.5, x2: best.x, y2: best.y, col: "#ff2a85", w: 3.4, ttl: 0.35 });
        sfPops.push({ x: best.x, y: best.y - 12, txt: "ORBITAL STRIKE!", col: "#ff7ab8", ttl: 1.2 });
      }
    }
  }

  function sfStep(dt) {
    var cx = cw * 0.5, cy = ch * 0.48;
    var mult = ERAS[sf.era].mult;

    // Passive Civ income from planet & research modules
    sf.science += (0.55 + sf.modules * 0.52) * mult * dt;
    sf.credits += (0.85 + sf.modules * 0.75) * mult * dt;
    if (sfStrikeCd > 0) sfStrikeCd = Math.max(0, sfStrikeCd - dt);
    if (sfRally) { sfRally.ttl -= dt; if (sfRally.ttl <= 0) sfRally = null; }

    // Rotate asteroids
    for (var a = 0; a < sfAsteroids.length; a++) {
      var ast = sfAsteroids[a];
      ast.ang += ast.spd * dt;
      ast.rot += 0.25 * dt;
      ast.x = cx + Math.cos(ast.ang) * ast.dist * 1.38;
      ast.y = cy + Math.sin(ast.ang) * ast.dist * 0.78;
    }

    // Spawn periodic raider waves
    sfNextWave -= dt;
    if (sfNextWave <= 0 && sfRaiders.length < 6) {
      sfNextWave = Math.max(15, 26 - sf.era * 2);
      var count = Math.min(4, 1 + Math.floor((sf.wave + 1) / 2));
      for (var rc = 0; rc < count; rc++) {
        var edge = Math.floor(Math.random() * 4);
        var rx = edge === 0 ? -16 : (edge === 1 ? cw + 16 : Math.random() * cw);
        var ry = edge === 2 ? -16 : (edge === 3 ? ch + 16 : Math.random() * ch);
        var maxHp = (28 + sf.wave * 9) * (1 + sf.era * 0.35);
        sfRaiders.push({ x: rx, y: ry, hp: maxHp, maxHp: maxHp, spd: 32 + Math.random() * 14, ang: 0 });
      }
    }

    // Update raiders & orbital turret defense
    var turretFire = (Math.random() < dt * (0.65 + sf.modules * 0.38));
    for (var ri = sfRaiders.length - 1; ri >= 0; ri--) {
      var rd = sfRaiders[ri];
      var dx = cx - rd.x, dy = cy - rd.y;
      var dist = Math.hypot(dx, dy) || 1;
      rd.ang = Math.atan2(dy, dx);
      if (dist > 95) {
        rd.x += (dx / dist) * rd.spd * dt;
        rd.y += (dy / dist) * rd.spd * dt;
      } else {
        // Orbit & harass outer shield
        rd.x += (-dy / dist) * rd.spd * 0.85 * dt;
        rd.y += (dx / dist) * rd.spd * 0.85 * dt;
      }
      if (turretFire && dist < 245) {
        turretFire = false;
        rd.hp -= (11 + sf.modules * 4) * mult;
        sfLasers.push({ x1: cx + Math.cos(rd.ang + Math.PI) * 52, y1: cy + Math.sin(rd.ang + Math.PI) * 52, x2: rd.x, y2: rd.y, col: "#ffd085", w: 1.8, ttl: 0.22 });
      }
      if (rd.hp <= 0) {
        var bCred = Math.round((18 + sf.wave * 4) * mult);
        var bSci = Math.round((8 + sf.wave * 2) * mult);
        sf.credits += bCred;
        sf.science += bSci;
        sf.kills++;
        if (sf.kills % 5 === 0) sf.wave++;
        sfPops.push({ x: rd.x, y: rd.y, txt: "+" + bCred + " CR +" + bSci + " SCI", col: "#ffd085", ttl: 1.2, boom: true });
        sfRaiders.splice(ri, 1);
      }
    }

    // Update Miners & Fighters
    for (var ui = 0; ui < sfUnits.length; ui++) {
      var u = sfUnits[ui];
      if (u.kind === "miner") {
        var targetAst = sfAsteroids[u.astIdx % sfAsteroids.length];
        var tx = u.state === "out" ? targetAst.x : cx;
        var ty = u.state === "out" ? targetAst.y : cy;
        var mdx = tx - u.x, mdy = ty - u.y;
        var md = Math.hypot(mdx, mdy) || 1;
        u.ang = Math.atan2(mdy, mdx);
        if (u.state === "mining") {
          u.x = targetAst.x - Math.cos(u.ang) * 20;
          u.y = targetAst.y - Math.sin(u.ang) * 20;
          u.mineT -= dt;
          if (Math.random() < 0.35) {
            sfLasers.push({ x1: u.x, y1: u.y, x2: targetAst.x, y2: targetAst.y, col: "#6ee7b7", w: 1.4, ttl: 0.14 });
          }
          if (u.mineT <= 0) { u.state = "back"; u.cargo = Math.round((12 + sf.era * 8) * mult); }
        } else {
          var mspd = 58 + sf.era * 8;
          u.x += (mdx / md) * mspd * dt;
          u.y += (mdy / md) * mspd * dt;
          if (md < 22 && u.state === "out") { u.state = "mining"; u.mineT = 2.0; }
          else if (md < 42 && u.state === "back") {
            sf.alloy += u.cargo;
            sf.credits += Math.round(u.cargo * 0.7);
            sfPops.push({ x: cx + (Math.random() - 0.5) * 34, y: cy - 26, txt: "+" + u.cargo + " ALLOY", col: "#6ee7b7", ttl: 0.9 });
            u.state = "out";
            u.astIdx = (u.astIdx + 1) % sfAsteroids.length;
          }
        }
      } else {
        // Fighter: intercept nearest raider, or fly to tap rally, or patrol orbit
        u.fireCd = Math.max(0, u.fireCd - dt);
        var fTarget = null;
        if (sfRaiders.length > 0) {
          var nearD = 9999;
          for (var j = 0; j < sfRaiders.length; j++) {
            var d2 = Math.hypot(sfRaiders[j].x - u.x, sfRaiders[j].y - u.y);
            if (d2 < nearD) { nearD = d2; fTarget = sfRaiders[j]; }
          }
        }
        var ftx, fty;
        if (fTarget) { ftx = fTarget.x; fty = fTarget.y; }
        else if (sfRally) { ftx = sfRally.x + Math.cos(u.ang) * 28; fty = sfRally.y + Math.sin(u.ang) * 28; u.ang += 2.2 * dt; }
        else { u.ang += 0.95 * dt; ftx = cx + Math.cos(u.ang) * u.orbitR * 1.25; fty = cy + Math.sin(u.ang) * u.orbitR * 0.85; }
        var fdx = ftx - u.x, fdy = fty - u.y;
        var fd = Math.hypot(fdx, fdy) || 1;
        u.heading = Math.atan2(fdy, fdx);
        var fspd = fTarget ? 115 : 88;
        if (fd > (fTarget ? 46 : 8)) {
          u.x += (fdx / fd) * fspd * dt;
          u.y += (fdy / fd) * fspd * dt;
        }
        if (fTarget && fd < 130 && u.fireCd <= 0) {
          u.fireCd = 0.72;
          fTarget.hp -= (10 + sf.era * 5) * mult;
          sfLasers.push({ x1: u.x, y1: u.y, x2: fTarget.x, y2: fTarget.y, col: "#00f0ff", w: 1.6, ttl: 0.16 });
        }
      }
    }

    for (var li = sfLasers.length - 1; li >= 0; li--) {
      sfLasers[li].ttl -= dt;
      if (sfLasers[li].ttl <= 0) sfLasers.splice(li, 1);
    }
    for (var pi = sfPops.length - 1; pi >= 0; pi--) {
      sfPops[pi].ttl -= dt;
      sfPops[pi].y -= 14 * dt;
      if (sfPops[pi].ttl <= 0) sfPops.splice(pi, 1);
    }

    sfSaveAccum += dt;
    if (sfSaveAccum > 20) { sfSaveAccum = 0; sfPersist(); }
  }

  function sfUpdateHudDom() {
    var c = sfCosts();
    var set = function (id, val) { var el = document.getElementById(id); if (el) el.textContent = val; };
    set("sfEraLbl", ERAS[sf.era].name);
    set("sfAlloy", Math.floor(sf.alloy));
    set("sfCredits", Math.floor(sf.credits));
    set("sfScience", Math.floor(sf.science));
    set("sfFleet", sf.miners + "M · " + sf.fighters + "F · W" + sf.wave);

    var bM = document.getElementById("sfBtnMiner");
    var bF = document.getElementById("sfBtnFighter");
    var bMod = document.getElementById("sfBtnModule");
    var bEra = document.getElementById("sfBtnEra");
    if (bM) {
      bM.querySelector("small").textContent = c.miner + " CR";
      bM.classList.toggle("can-afford", sf.credits >= c.miner);
    }
    if (bF) {
      bF.querySelector("small").textContent = c.fighter + " ALLOY";
      bF.classList.toggle("can-afford", sf.alloy >= c.fighter);
    }
    if (bMod) {
      bMod.querySelector("small").textContent = c.module + " ALY/CR";
      bMod.classList.toggle("can-afford", sf.alloy >= c.module && sf.credits >= c.module);
    }
    if (bEra) {
      if (sf.era >= ERAS.length - 1) {
        bEra.querySelector("b").textContent = "MAX ERA";
        bEra.querySelector("small").textContent = "GALACTIC CORE";
        bEra.classList.remove("can-afford");
      } else {
        bEra.querySelector("b").textContent = "TECH ERA " + (sf.era + 2);
        bEra.querySelector("small").textContent = c.eraSci + " SCI · " + c.eraAlloy + " ALY";
        bEra.classList.toggle("can-afford", sf.science >= c.eraSci && sf.alloy >= c.eraAlloy);
      }
    }
  }

  function drawStarforge(t, energy) {
    var now = t * 0.001;
    var dt = sfLastSim ? Math.min(0.1, now - sfLastSim) : 0.033;
    sfLastSim = now;
    sfStep(dt);

    var p = pal();
    var cx = cw * 0.5, cy = ch * 0.48;

    // Deep space background + faint sector rings
    ctx.fillStyle = "#04060c";
    ctx.fillRect(0, 0, cw, ch);

    ctx.strokeStyle = "rgba(120, 170, 220, 0.08)";
    ctx.lineWidth = 1;
    for (var ring = 1; ring <= 3; ring++) {
      ctx.beginPath();
      ctx.ellipse(cx, cy, ring * 128, ring * 74, 0, 0, Math.PI * 2);
      ctx.stroke();
    }

    // Starfield
    for (var i = 0; i < sfStars.length; i++) {
      var st = sfStars[i];
      var al = 0.3 + 0.55 * (0.5 + 0.5 * Math.sin(now * 1.4 + st.tw));
      ctx.fillStyle = "rgba(220,235,255," + al.toFixed(2) + ")";
      ctx.fillRect(st.x * cw, st.y * ch, st.r, st.r);
    }

    // Homeworld atmosphere halo (simple concentric translucent circles — zero radial gradient cost!)
    var pRad = 40 + sf.era * 3;
    ctx.fillStyle = p.dim;
    ctx.beginPath(); ctx.arc(cx, cy, pRad + 15 + energy * 6, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = sf.era >= 3 ? "#13294b" : "#0e223d";
    ctx.beginPath(); ctx.arc(cx, cy, pRad, 0, Math.PI * 2); ctx.fill();
    // Continents / bands on homeworld
    ctx.strokeStyle = sf.era >= 2 ? "rgba(110, 231, 183, 0.38)" : "rgba(90, 175, 225, 0.34)";
    ctx.lineWidth = 5;
    for (var b = -1; b <= 1; b++) {
      var bx = Math.sin(now * 0.25 + b * 1.7) * 14;
      ctx.beginPath();
      ctx.arc(cx + bx, cy + b * 14, pRad * 0.42, 0.2, 1.8);
      ctx.stroke();
    }
    // Glowing Civ city lights on planet surface (grows with Era + modules!)
    var cityDots = Math.min(22, 4 + sf.era * 4 + sf.modules);
    ctx.fillStyle = p.a2;
    for (var cd = 0; cd < cityDots; cd++) {
      var ca = now * 0.18 + cd * 1.37;
      var cdist = (0.28 + (cd % 5) * 0.14) * pRad;
      var clx = cx + Math.cos(ca) * cdist;
      var cly = cy + Math.sin(ca * 0.7) * cdist * 0.75;
      ctx.fillRect(clx, cly, 2.2, 2.2);
    }
    ctx.strokeStyle = p.a1;
    ctx.lineWidth = 1.6;
    ctx.beginPath(); ctx.arc(cx, cy, pRad, 0, Math.PI * 2); ctx.stroke();

    // Orbital Shipyard Rings & Dyson Arcs (visual Civ progression!)
    var modRings = Math.min(3, 1 + Math.floor(sf.era / 1.5));
    for (var mr = 0; mr < modRings; mr++) {
      ctx.strokeStyle = mr === 0 ? p.a1 : p.a2;
      ctx.lineWidth = mr === 0 ? 1.5 : 2.1;
      ctx.beginPath();
      ctx.ellipse(cx, cy, pRad + 18 + mr * 16, (pRad + 18 + mr * 16) * 0.42, -0.22 + mr * 0.18, 0, Math.PI * 2);
      ctx.stroke();
    }
    // Orbiting Station Modules / Turrets
    var shownMods = Math.min(12, sf.modules);
    for (var sm = 0; sm < shownMods; sm++) {
      var ma = now * 0.42 + (sm / shownMods) * Math.PI * 2;
      var mx = cx + Math.cos(ma) * (pRad + 24);
      var my = cy + Math.sin(ma) * (pRad + 24) * 0.55;
      ctx.fillStyle = sm % 2 === 0 ? p.a1 : "#fff";
      ctx.fillRect(mx - 3, my - 3, 6, 6);
    }

    // Asteroids
    for (var ai = 0; ai < sfAsteroids.length; ai++) {
      var ast = sfAsteroids[ai];
      ctx.save();
      ctx.translate(ast.x, ast.y);
      ctx.rotate(ast.rot);
      ctx.fillStyle = ast.rich ? "#2a3548" : "#222834";
      ctx.strokeStyle = ast.rich ? "#6ee7b7" : "rgba(180,195,215,0.45)";
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      for (var v = 0; v < ast.verts.length; v++) {
        if (v === 0) ctx.moveTo(ast.verts[v][0], ast.verts[v][1]);
        else ctx.lineTo(ast.verts[v][0], ast.verts[v][1]);
      }
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    }

    // Tap Rally Ping
    if (sfRally) {
      var rrad = 14 + ((now * 36) % 28);
      ctx.strokeStyle = p.a1;
      ctx.lineWidth = 1.6;
      ctx.beginPath(); ctx.arc(sfRally.x, sfRally.y, rrad, 0, Math.PI * 2); ctx.stroke();
    }

    // Lasers
    for (var l = 0; l < sfLasers.length; l++) {
      var ls = sfLasers[l];
      ctx.strokeStyle = ls.col;
      ctx.lineWidth = ls.w;
      ctx.beginPath(); ctx.moveTo(ls.x1, ls.y1); ctx.lineTo(ls.x2, ls.y2); ctx.stroke();
    }

    // Units (Miners & Fighters)
    for (var u = 0; u < sfUnits.length; u++) {
      var un = sfUnits[u];
      ctx.save();
      ctx.translate(un.x, un.y);
      ctx.rotate(un.kind === "miner" ? (un.ang || 0) : (un.heading || 0));
      if (un.kind === "miner") {
        ctx.fillStyle = un.state === "back" ? "#ffd085" : "#6ee7b7";
        ctx.fillRect(-5, -3.5, 9, 7);
        ctx.fillStyle = "#fff";
        ctx.fillRect(3, -1.5, 3, 3);
      } else {
        ctx.fillStyle = "#00f0ff";
        ctx.beginPath();
        ctx.moveTo(8, 0); ctx.lineTo(-5, -4.5); ctx.lineTo(-2.5, 0); ctx.lineTo(-5, 4.5);
        ctx.closePath();
        ctx.fill();
      }
      ctx.restore();
    }

    // Raiders
    for (var r = 0; r < sfRaiders.length; r++) {
      var rd = sfRaiders[r];
      ctx.save();
      ctx.translate(rd.x, rd.y);
      ctx.rotate(rd.ang);
      ctx.fillStyle = "#ff3b5c";
      ctx.beginPath();
      ctx.moveTo(9, 0); ctx.lineTo(-6, -6); ctx.lineTo(-3, 0); ctx.lineTo(-6, 6);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
      // Tiny HP bar
      var hpFrac = Math.max(0, rd.hp / rd.maxHp);
      ctx.fillStyle = "rgba(0,0,0,0.65)";
      ctx.fillRect(rd.x - 10, rd.y - 12, 20, 3);
      ctx.fillStyle = "#ff4560";
      ctx.fillRect(rd.x - 10, rd.y - 12, 20 * hpFrac, 3);
    }

    // Floating Pops / Explosions
    ctx.textAlign = "center";
    for (var fp = 0; fp < sfPops.length; fp++) {
      var pop = sfPops[fp];
      if (pop.boom) {
        ctx.strokeStyle = "rgba(255, 160, 60, 0.7)";
        ctx.lineWidth = 2;
        ctx.beginPath(); ctx.arc(pop.x, pop.y, (1.4 - pop.ttl) * 24, 0, Math.PI * 2); ctx.stroke();
      }
      ctx.font = pop.big ? "800 15px Segoe UI, sans-serif" : "700 10.5px Consolas, monospace";
      ctx.fillStyle = pop.col;
      ctx.fillText(pop.txt, pop.x, pop.y);
    }

    // Periodic HUD refresh (~5 Hz)
    if ((Math.floor(t / 200)) !== (Math.floor((t - 33) / 200))) sfUpdateHudDom();
  }

  // ==================== SCENE 1: HYPERION FLIGHT DECK + CRT AUDIO OSCILLOSCOPE ====================
  function drawSparkline(x, y, w, h, arr, maxVal, col, fillCol) {
    ctx.fillStyle = "rgba(0,0,0,0.42)";
    ctx.fillRect(x, y, w, h);
    ctx.strokeStyle = "rgba(255,255,255,0.08)";
    ctx.lineWidth = 1;
    ctx.strokeRect(x, y, w, h);
    ctx.beginPath();
    for (var i = 0; i < arr.length; i++) {
      var px = x + (i / (arr.length - 1)) * w;
      var py = y + h - Math.min(1, Math.max(0, arr[i] / maxVal)) * (h - 6) - 3;
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.strokeStyle = col;
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.lineTo(x + w, y + h);
    ctx.lineTo(x, y + h);
    ctx.closePath();
    ctx.fillStyle = fillCol;
    ctx.fill();
  }

  function drawTelemetry(t, energy) {
    var p = pal();
    var tele = sys.telemetry || {};

    // Push rolling audio & hardware buffers
    oscMaster.push(sys.peaks.master || 0); if (oscMaster.length > 64) oscMaster.shift();
    oscDiscord.push(sys.peaks.discord || 0); if (oscDiscord.length > 64) oscDiscord.shift();
    for (var b = 0; b < 32; b++) {
      var shape = 0.3 + 0.7 * Math.abs(Math.sin(t * 0.0042 + b * 0.47));
      var target = Math.min(1, (energy * 1.35 * shape) + 0.05);
      specBars[b] = specBars[b] * 0.65 + target * 0.35;
    }

    ctx.fillStyle = "#05070c";
    ctx.fillRect(0, 0, cw, ch);

    var pad = 22;
    var gap = 14;
    var cardW = (cw - pad * 2 - gap * 2) / 3;
    var topY = 14;
    var cardH = 195;

    // 3 Top Instrument Cards: RTX 4090, CPU/RAM, NET & RIG
    var cards = [
      {
        title: "RTX 4090 · GPU",
        big: (tele.gpu_temp != null ? tele.gpu_temp + "°C" : "--°C"),
        sub: (tele.gpu_util != null ? tele.gpu_util + "% LOAD" : "--%") +
             "  ·  " + (tele.gpu_power != null ? tele.gpu_power + "W" : "--W") +
             "  ·  " + (tele.gpu_vram_used != null ? tele.gpu_vram_used + "/" + tele.gpu_vram_total + " GB" : "VRAM --"),
        arr: histGpuT, max: 90, col: p.a1, fill: p.dim
      },
      {
        title: "HYPERION · CPU & RAM",
        big: (tele.cpu != null ? tele.cpu + "%" : "--%"),
        sub: "RAM " + (tele.ram != null ? tele.ram + "%" : "--%") + "  ·  GAME: " + (sys.activeGame || "STANDBY"),
        arr: histCpu, max: 100, col: p.a2, fill: "rgba(110,231,183,0.16)"
      },
      {
        title: "LINK & INFRASTRUCTURE",
        big: (tele.net_down_mbps != null ? tele.net_down_mbps + " Mbps" : "0.0 Mbps"),
        sub: "UP " + (tele.net_up_mbps != null ? tele.net_up_mbps : "0.0") + " Mbps  ·  SHELDON: " +
             (tele.sheldon_online === true ? "ONLINE" : (tele.sheldon_online === false ? "ASLEEP" : "--")) +
             "  ·  DISC: " + (tele.discord_mic_muted ? "MUTED" : "LIVE"),
        arr: histRam, max: 100, col: "#38bdf8", fill: "rgba(56,189,248,0.15)"
      }
    ];

    for (var c = 0; c < 3; c++) {
      var cx = pad + c * (cardW + gap);
      ctx.fillStyle = "rgba(14, 19, 30, 0.85)";
      ctx.fillRect(cx, topY, cardW, cardH);
      ctx.strokeStyle = "rgba(255,255,255,0.11)";
      ctx.lineWidth = 1;
      ctx.strokeRect(cx, topY, cardW, cardH);

      ctx.textAlign = "left";
      ctx.fillStyle = p.mut;
      ctx.font = "800 10.5px Segoe UI, sans-serif";
      ctx.fillText(cards[c].title, cx + 14, topY + 22);

      ctx.fillStyle = cards[c].col;
      ctx.font = "700 34px Consolas, monospace";
      ctx.fillText(cards[c].big, cx + 14, topY + 62);

      ctx.fillStyle = p.txt;
      ctx.font = "700 10px Consolas, monospace";
      ctx.fillText(cards[c].sub.slice(0, 40), cx + 14, topY + 84);

      drawSparkline(cx + 12, topY + 98, cardW - 24, 84, cards[c].arr, cards[c].max, cards[c].col, cards[c].fill);
    }

    // Bottom Large CRT Phosphor Audio Oscilloscope + 32-Band Spectrum
    var scY = topY + cardH + 14;
    var scH = ch - scY - 18;
    var scW = cw - pad * 2;
    ctx.fillStyle = "rgba(6, 10, 16, 0.92)";
    ctx.fillRect(pad, scY, scW, scH);
    ctx.strokeStyle = p.a1;
    ctx.lineWidth = 1.2;
    ctx.strokeRect(pad, scY, scW, scH);

    // Subtle CRT reticle grid
    ctx.strokeStyle = "rgba(255,255,255,0.06)";
    ctx.lineWidth = 1;
    for (var gx = pad + 60; gx < pad + scW; gx += 60) {
      ctx.beginPath(); ctx.moveTo(gx, scY); ctx.lineTo(gx, scY + scH); ctx.stroke();
    }
    for (var gy = scY + 45; gy < scY + scH; gy += 45) {
      ctx.beginPath(); ctx.moveTo(pad, gy); ctx.lineTo(pad + scW, gy); ctx.stroke();
    }

    ctx.textAlign = "left";
    ctx.fillStyle = p.mut;
    ctx.font = "800 10.5px Consolas, monospace";
    ctx.fillText("WASAPI LIVE OSCILLOSCOPE  ·  OUT: " + (sys.outputName || "SPEAKERS").slice(0, 34), pad + 14, scY + 20);

    // 32-band reactive spectrum along bottom half
    var barW = (scW - 28) / 32;
    for (var sbIdx = 0; sbIdx < 32; sbIdx++) {
      var bh = specBars[sbIdx] * (scH * 0.48);
      ctx.fillStyle = sbIdx % 2 === 0 ? p.dim : "rgba(110,231,183,0.16)";
      ctx.fillRect(pad + 14 + sbIdx * barW + 2, scY + scH - 10 - bh, barW - 4, bh);
    }

    // Dual glowing waveform traces (Master + Discord)
    var midY = scY + scH * 0.52;
    ctx.beginPath();
    for (var m = 0; m < oscMaster.length; m++) {
      var mx = pad + 14 + (m / (oscMaster.length - 1)) * (scW - 28);
      var my = midY + Math.sin(m * 0.45 + t * 0.008) * (10 + oscMaster[m] * scH * 0.36);
      if (m === 0) ctx.moveTo(mx, my); else ctx.lineTo(mx, my);
    }
    ctx.strokeStyle = p.a1;
    ctx.lineWidth = 2.6;
    ctx.stroke();

    ctx.beginPath();
    for (var d = 0; d < oscDiscord.length; d++) {
      var dx = pad + 14 + (d / (oscDiscord.length - 1)) * (scW - 28);
      var dy = midY + Math.cos(d * 0.52 - t * 0.006) * (6 + oscDiscord[d] * scH * 0.32);
      if (d === 0) ctx.moveTo(dx, dy); else ctx.lineTo(dx, dy);
    }
    ctx.strokeStyle = p.a2;
    ctx.lineWidth = 1.8;
    ctx.stroke();
  }

  // ==================== SCENE 2: LIVE EARTH DAY/NIGHT TERMINATOR + ISS ORBIT ====================
  // Compact stylized world continent polygons ([lon, lat] pairs) for razor-sharp offline vector map
  var CONTINENTS = [
    [[-168,65],[-140,70],[-95,69],[-78,62],[-55,52],[-66,44],[-75,35],[-81,25],[-97,25],[-105,20],[-85,10],[-79,9],[-90,15],[-110,24],[-118,33],[-124,48],[-135,58],[-160,60]], // N America
    [[-80,9],[-62,10],[-50,1],[-35,-6],[-38,-15],[-48,-26],[-58,-38],[-67,-55],[-74,-48],[-72,-30],[-71,-18],[-81,-5]], // S America
    [[-10,36],[0,43],[-4,48],[5,52],[10,56],[22,60],[30,70],[55,70],[60,55],[40,46],[28,41],[16,40],[10,44]], // Europe
    [[-17,15],[-6,36],[11,37],[32,31],[43,12],[51,11],[41,-5],[35,-25],[20,-35],[12,-18],[9,4],[-8,5]], // Africa
    [[32,31],[48,30],[58,22],[68,24],[77,8],[88,22],[100,14],[108,21],[121,31],[129,40],[142,52],[165,64],[140,72],[100,74],[60,70],[55,52],[40,42]], // Asia
    [[114,-22],[130,-12],[143,-11],[153,-26],[147,-38],[135,-35],[115,-34]], // Australia
    [[-52,60],[-42,60],[-20,72],[-25,82],[-55,81],[-68,76]] // Greenland
  ];
  var WORLD_CITIES = [
    ["BOS", -71.06, 42.36], ["NYC", -74.0, 40.7], ["LA", -118.2, 34.0], ["LON", -0.1, 51.5],
    ["PAR", 2.35, 48.85], ["BER", 13.4, 52.5], ["CAI", 31.2, 30.0], ["DXB", 55.3, 25.2],
    ["DEL", 77.2, 28.6], ["SIN", 103.8, 1.35], ["TYO", 139.7, 35.7], ["SYD", 151.2, -33.8],
    ["SAO", -46.6, -23.5], ["MEX", -99.1, 19.4]
  ];

  function sunSubsolar() {
    var now = new Date();
    var start = new Date(Date.UTC(now.getUTCFullYear(), 0, 0));
    var doy = Math.floor((now - start) / 86400000);
    var decl = -23.44 * Math.cos((2 * Math.PI / 365) * (doy + 10)); // degrees
    var utcHrs = now.getUTCHours() + now.getUTCMinutes() / 60 + now.getUTCSeconds() / 3600;
    var subLon = (12 - utcHrs) * 15;
    if (subLon > 180) subLon -= 360;
    if (subLon < -180) subLon += 360;
    return { lat: decl, lon: subLon };
  }

  function drawEarthIss(t) {
    var p = pal();
    ctx.fillStyle = "#040812";
    ctx.fillRect(0, 0, cw, ch);

    var mapX = 24, mapY = 14, mapW = cw - 48, mapH = ch - 94;
    function projX(lon) { return mapX + ((lon + 180) / 360) * mapW; }
    function projY(lat) { return mapY + ((90 - lat) / 180) * mapH; }

    // Ocean backdrop + lat/lon grid
    ctx.fillStyle = "#081426";
    ctx.fillRect(mapX, mapY, mapW, mapH);
    ctx.strokeStyle = "rgba(120, 175, 230, 0.09)";
    ctx.lineWidth = 1;
    for (var lon = -150; lon <= 150; lon += 30) {
      var lx = projX(lon);
      ctx.beginPath(); ctx.moveTo(lx, mapY); ctx.lineTo(lx, mapY + mapH); ctx.stroke();
    }
    for (var lat = -60; lat <= 60; lat += 30) {
      var ly = projY(lat);
      ctx.beginPath(); ctx.moveTo(mapX, ly); ctx.lineTo(mapX + mapW, ly); ctx.stroke();
    }

    // Continents
    ctx.fillStyle = "#162d47";
    ctx.strokeStyle = "rgba(110, 195, 240, 0.35)";
    ctx.lineWidth = 1.2;
    for (var c = 0; c < CONTINENTS.length; c++) {
      var poly = CONTINENTS[c];
      ctx.beginPath();
      for (var k = 0; k < poly.length; k++) {
        var px = projX(poly[k][0]), py = projY(poly[k][1]);
        if (k === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
      }
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    }

    // Real-time Solar Day/Night Terminator!
    var sun = sunSubsolar();
    var declRad = sun.lat * Math.PI / 180;
    var termPts = [];
    for (var tLon = -180; tLon <= 180; tLon += 4) {
      var ha = (tLon - sun.lon) * Math.PI / 180;
      var tLat = Math.atan(-Math.cos(ha) / (Math.tan(declRad) || 0.001)) * 180 / Math.PI;
      termPts.push([projX(tLon), projY(tLat)]);
    }
    // Shade night hemisphere
    ctx.fillStyle = "rgba(2, 5, 14, 0.62)";
    ctx.beginPath();
    ctx.moveTo(termPts[0][0], termPts[0][1]);
    for (var tp = 1; tp < termPts.length; tp++) ctx.lineTo(termPts[tp][0], termPts[tp][1]);
    var nightBottom = sun.lat >= 0;
    ctx.lineTo(mapX + mapW, nightBottom ? mapY + mapH : mapY);
    ctx.lineTo(mapX, nightBottom ? mapY + mapH : mapY);
    ctx.closePath();
    ctx.fill();

    // Golden twilight terminator line
    ctx.strokeStyle = "rgba(255, 185, 90, 0.72)";
    ctx.lineWidth = 2;
    ctx.beginPath();
    for (var tl = 0; tl < termPts.length; tl++) {
      if (tl === 0) ctx.moveTo(termPts[tl][0], termPts[tl][1]);
      else ctx.lineTo(termPts[tl][0], termPts[tl][1]);
    }
    ctx.stroke();

    // Sun position marker
    var sx = projX(sun.lon), sy = projY(sun.lat);
    ctx.fillStyle = "rgba(255, 215, 90, 0.25)";
    ctx.beginPath(); ctx.arc(sx, sy, 14, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = "#ffe066";
    ctx.beginPath(); ctx.arc(sx, sy, 5, 0, Math.PI * 2); ctx.fill();

    // Major world city lights (brighter at night!)
    for (var ci = 0; ci < WORLD_CITIES.length; ci++) {
      var ct = WORLD_CITIES[ci];
      var cx2 = projX(ct[1]), cy2 = projY(ct[2]);
      var isHome = ct[0] === "BOS";
      ctx.fillStyle = isHome ? p.a1 : "#ffd085";
      ctx.beginPath(); ctx.arc(cx2, cy2, isHome ? 4 : 2.3, 0, Math.PI * 2); ctx.fill();
      if (isHome) {
        var pr = 7 + ((t * 0.015) % 14);
        ctx.strokeStyle = p.a1;
        ctx.lineWidth = 1.4;
        ctx.beginPath(); ctx.arc(cx2, cy2, pr, 0, Math.PI * 2); ctx.stroke();
      }
    }

    // ISS Projected Ground Track (51.6° inclination sinusoid anchored to live ISS!) + Live Trail
    var iss = world.iss;
    if (iss) {
      // Draw sinusoidal 51.6 deg orbital reference track through current ISS
      var inc = 51.6;
      var phase0 = Math.asin(Math.max(-0.99, Math.min(0.99, iss.lat / inc)));
      ctx.strokeStyle = "rgba(0, 240, 255, 0.32)";
      ctx.lineWidth = 1.4;
      ctx.setLineDash([5, 5]);
      ctx.beginPath();
      var prevLon = null;
      for (var step = -40; step <= 80; step += 2) {
        var plon = iss.lon + step * 3;
        while (plon > 180) plon -= 360;
        while (plon < -180) plon += 360;
        var plat = inc * Math.sin(phase0 + step * 0.052);
        var px2 = projX(plon), py2 = projY(plat);
        if (prevLon === null || Math.abs(plon - prevLon) > 40) ctx.moveTo(px2, py2);
        else ctx.lineTo(px2, py2);
        prevLon = plon;
      }
      ctx.stroke();
      ctx.setLineDash([]);

      // Actual live trail from server
      var tr = world.iss_trail || [];
      if (tr.length > 1) {
        ctx.strokeStyle = "#00f0ff";
        ctx.lineWidth = 2.2;
        ctx.beginPath();
        for (var ti = 0; ti < tr.length; ti++) {
          var tx = projX(tr[ti][1]), ty = projY(tr[ti][0]);
          if (ti === 0 || Math.abs(tr[ti][1] - tr[ti - 1][1]) > 40) ctx.moveTo(tx, ty);
          else ctx.lineTo(tx, ty);
        }
        ctx.stroke();
      }

      // Live ISS Pulsing Reticle + Label
      var ix = projX(iss.lon), iy = projY(iss.lat);
      var ir = 9 + ((t * 0.022) % 16);
      ctx.strokeStyle = "#00f0ff";
      ctx.lineWidth = 1.8;
      ctx.beginPath(); ctx.arc(ix, iy, ir, 0, Math.PI * 2); ctx.stroke();
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(ix - 5, iy - 1.5, 10, 3);
      ctx.fillStyle = "#00f0ff";
      ctx.fillRect(ix - 1.5, iy - 5, 3, 10);

      ctx.fillStyle = "#00f0ff";
      ctx.font = "800 11px Consolas, monospace";
      ctx.textAlign = "left";
      ctx.fillText("ISS LIVE", ix + 13, iy + 4);
    }

    // Frame border
    ctx.strokeStyle = p.a1;
    ctx.lineWidth = 1.2;
    ctx.strokeRect(mapX, mapY, mapW, mapH);

    // Bottom Orbital Telemetry Bar
    var barY = mapY + mapH + 12;
    var barH = 56;
    ctx.fillStyle = "rgba(12, 18, 30, 0.88)";
    ctx.fillRect(mapX, barY, mapW, barH);
    ctx.strokeStyle = "rgba(255,255,255,0.12)";
    ctx.strokeRect(mapX, barY, mapW, barH);

    var stats = iss ? [
      ["ISS POSITION", iss.lat.toFixed(2) + "°, " + iss.lon.toFixed(2) + "°"],
      ["ALTITUDE", iss.alt_km + " KM"],
      ["VELOCITY", iss.vel_kmh.toLocaleString() + " KM/H"],
      ["ILLUMINATION", iss.vis],
      ["DIST FROM " + (world.home.city || "BOSTON"), iss.dist_nm.toLocaleString() + " NM"]
    ] : [["ISS TELEMETRY", "ACQUIRING ORBITAL LINK..."]];

    var colW = mapW / stats.length;
    ctx.textAlign = "left";
    for (var s = 0; s < stats.length; s++) {
      var sx2 = mapX + 16 + s * colW;
      ctx.fillStyle = p.mut;
      ctx.font = "800 9.5px Segoe UI, sans-serif";
      ctx.fillText(stats[s][0], sx2, barY + 20);
      ctx.fillStyle = s === 0 ? "#00f0ff" : p.txt;
      ctx.font = "700 16px Consolas, monospace";
      ctx.fillText(stats[s][1], sx2, barY + 42);
    }
  }

  // ==================== SCENE 3: CALM COMMAND (WEATHER + LIVE OVERHEAD FLIGHTS + RIG) ====================
  function drawCommand(t) {
    var p = pal();
    ctx.fillStyle = "#05070c";
    ctx.fillRect(0, 0, cw, ch);

    var pad = 22, gap = 14, topY = 14, cardH = ch - 32;
    var w1 = 290, w2 = 344, w3 = cw - pad * 2 - gap * 2 - w1 - w2;
    var x1 = pad, x2 = x1 + w1 + gap, x3 = x2 + w2 + gap;

    // Helper for card box
    function box(x, y, w, h, title) {
      ctx.fillStyle = "rgba(13, 18, 29, 0.88)";
      ctx.fillRect(x, y, w, h);
      ctx.strokeStyle = "rgba(255,255,255,0.11)";
      ctx.lineWidth = 1;
      ctx.strokeRect(x, y, w, h);
      ctx.textAlign = "left";
      ctx.fillStyle = p.mut;
      ctx.font = "800 10.5px Segoe UI, sans-serif";
      ctx.fillText(title, x + 16, y + 24);
    }

    // CARD 1: BOSTON LIVE WEATHER
    var w = world.weather;
    box(x1, topY, w1, cardH, (w ? w.city : "BOSTON") + " · LIVE WEATHER");
    if (w) {
      ctx.fillStyle = p.a1;
      ctx.font = "300 76px Segoe UI, sans-serif";
      ctx.fillText(w.temp_f + "°", x1 + 16, topY + 112);

      ctx.fillStyle = p.txt;
      ctx.font = "800 15px Segoe UI, sans-serif";
      ctx.fillText(w.cond, x1 + 16, topY + 144);

      ctx.fillStyle = p.mut;
      ctx.font = "700 12px Consolas, monospace";
      ctx.fillText("FEELS LIKE " + w.feels_f + "°F", x1 + 16, topY + 168);

      // Subtle animated sky icon (top-right of card 1)
      var icx = x1 + w1 - 54, icy = topY + 82;
      if (w.code <= 1) {
        ctx.fillStyle = w.is_day ? "rgba(255,205,70,0.22)" : "rgba(180,210,255,0.18)";
        ctx.beginPath(); ctx.arc(icx, icy, 28 + Math.sin(t * 0.003) * 3, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = w.is_day ? "#ffd25a" : "#dbeafe";
        ctx.beginPath(); ctx.arc(icx, icy, 15, 0, Math.PI * 2); ctx.fill();
      } else {
        ctx.fillStyle = "rgba(185, 210, 235, 0.25)";
        ctx.beginPath();
        ctx.arc(icx - 10, icy + 4, 14, 0, Math.PI * 2);
        ctx.arc(icx + 8, icy, 17, 0, Math.PI * 2);
        ctx.arc(icx + 22, icy + 6, 11, 0, Math.PI * 2);
        ctx.fill();
        if (w.code >= 51) {
          ctx.strokeStyle = w.code >= 71 ? "#e0f2fe" : "#38bdf8";
          ctx.lineWidth = 1.6;
          for (var dp = 0; dp < 4; dp++) {
            var dy2 = ((t * 0.03 + dp * 9) % 24);
            ctx.beginPath(); ctx.moveTo(icx - 10 + dp * 10, icy + 18 + dy2); ctx.lineTo(icx - 12 + dp * 10, icy + 24 + dy2); ctx.stroke();
          }
        }
      }

      var rows = [
        ["HIGH / LOW", w.high_f + "° / " + w.low_f + "°"],
        ["WIND", w.wind_mph + " MPH"],
        ["HUMIDITY", w.humidity + "%"],
        ["PRECIP CHANCE", w.precip_pct + "%"],
        ["SUNRISE", w.sunrise || "--:--"],
        ["SUNSET", w.sunset || "--:--"]
      ];
      for (var wr = 0; wr < rows.length; wr++) {
        var ry = topY + 216 + wr * 44;
        ctx.strokeStyle = "rgba(255,255,255,0.07)";
        ctx.beginPath(); ctx.moveTo(x1 + 16, ry - 18); ctx.lineTo(x1 + w1 - 16, ry - 18); ctx.stroke();
        ctx.fillStyle = p.mut;
        ctx.font = "700 11px Segoe UI, sans-serif";
        ctx.textAlign = "left";
        ctx.fillText(rows[wr][0], x1 + 16, ry + 4);
        ctx.fillStyle = p.txt;
        ctx.font = "700 14px Consolas, monospace";
        ctx.textAlign = "right";
        ctx.fillText(rows[wr][1], x1 + w1 - 16, ry + 4);
      }
      ctx.textAlign = "left";
    } else {
      ctx.fillStyle = p.mut;
      ctx.font = "700 13px Consolas, monospace";
      ctx.fillText("FETCHING WEATHER...", x1 + 16, topY + 70);
    }

    // CARD 2: OVERHEAD LIVE FLIGHT RADAR (25 NM SCOPE + CLOSEST AIRCRAFT)
    var fl = world.flights;
    box(x2, topY, w2, cardH, "OVERHEAD AIRSPACE · 25 NM RADAR");
    var rcx = x2 + w2 * 0.5, rcy = topY + 154, rRad = 108;

    // Radar scope circles + crosshairs + rotating sweep
    ctx.fillStyle = "#040d0a";
    ctx.beginPath(); ctx.arc(rcx, rcy, rRad, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = "rgba(52, 211, 153, 0.25)";
    ctx.lineWidth = 1;
    ctx.beginPath(); ctx.arc(rcx, rcy, rRad, 0, Math.PI * 2); ctx.stroke();
    ctx.beginPath(); ctx.arc(rcx, rcy, rRad * 0.6, 0, Math.PI * 2); ctx.stroke();
    ctx.beginPath(); ctx.arc(rcx, rcy, rRad * 0.25, 0, Math.PI * 2); ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(rcx - rRad, rcy); ctx.lineTo(rcx + rRad, rcy);
    ctx.moveTo(rcx, rcy - rRad); ctx.lineTo(rcx, rcy + rRad);
    ctx.stroke();

    // Sweeping radar wedge
    var sweep = (t * 0.0014) % (Math.PI * 2);
    ctx.fillStyle = "rgba(52, 211, 153, 0.14)";
    ctx.beginPath();
    ctx.moveTo(rcx, rcy);
    ctx.arc(rcx, rcy, rRad, sweep - 0.45, sweep);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = "#34d399";
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.moveTo(rcx, rcy);
    ctx.lineTo(rcx + Math.cos(sweep) * rRad, rcy + Math.sin(sweep) * rRad);
    ctx.stroke();

    // Plot real aircraft blips!
    if (fl && fl.aircraft) {
      var hLat = fl.home[0], hLon = fl.home[1];
      var cosLat = Math.cos(hLat * Math.PI / 180);
      for (var fi = 0; fi < fl.aircraft.length; fi++) {
        var ac = fl.aircraft[fi];
        var dNmX = (ac.lon - hLon) * 60 * cosLat;
        var dNmY = -(ac.lat - hLat) * 60;
        var bx = rcx + (dNmX / 25) * rRad;
        var by = rcy + (dNmY / 25) * rRad;
        if (Math.hypot(bx - rcx, by - rcy) > rRad - 4) continue;
        ctx.fillStyle = ac.ground ? "#fbbf24" : "#6ee7b7";
        ctx.fillRect(bx - 2.5, by - 2.5, 5, 5);
        // Heading vector
        var trk = (ac.track - 90) * Math.PI / 180;
        ctx.strokeStyle = ac.ground ? "rgba(251,191,36,0.6)" : "rgba(110,231,183,0.75)";
        ctx.lineWidth = 1.2;
        ctx.beginPath(); ctx.moveTo(bx, by); ctx.lineTo(bx + Math.cos(trk) * 10, by + Math.sin(trk) * 10); ctx.stroke();
        if (fi < 4) {
          ctx.fillStyle = "#d1fae5";
          ctx.font = "700 9px Consolas, monospace";
          ctx.fillText(ac.callsign, bx + 6, by + 3);
        }
      }

      // Count header & closest 5 aircraft list
      ctx.fillStyle = "#34d399";
      ctx.font = "800 13px Consolas, monospace";
      ctx.fillText(fl.airborne + " AIRBORNE  ·  " + fl.count + " IN RANGE", x2 + 16, topY + 286);

      var shown = Math.min(5, fl.aircraft.length);
      for (var ai = 0; ai < shown; ai++) {
        var a2 = fl.aircraft[ai];
        var ay = topY + 318 + ai * 36;
        ctx.fillStyle = "rgba(0,0,0,0.34)";
        ctx.fillRect(x2 + 14, ay - 16, w2 - 28, 28);
        ctx.fillStyle = a2.ground ? "#fbbf24" : p.txt;
        ctx.font = "800 12px Consolas, monospace";
        ctx.fillText(a2.callsign.padEnd(9, " ") + a2.type, x2 + 22, ay + 2);
        ctx.textAlign = "right";
        ctx.fillStyle = "#6ee7b7";
        var altTxt = a2.ground ? "GND" : (Math.round(a2.alt / 100) * 100).toLocaleString() + "ft";
        ctx.fillText(altTxt + " · " + a2.dist_nm + "nm", x2 + w2 - 22, ay + 2);
        ctx.textAlign = "left";
      }
    } else {
      ctx.fillStyle = p.mut;
      ctx.font = "700 12px Consolas, monospace";
      ctx.fillText("SCANNING ADS-B...", x2 + 16, topY + 292);
    }

    // CARD 3: HYPERION + SHELDON + DISCORD LIVE STATUS
    var tele = sys.telemetry || {};
    box(x3, topY, w3, cardH, "DESK & HOME STATUS");
    var items = [
      { lbl: "HYPERION GPU", val: (tele.gpu_temp != null ? tele.gpu_temp + "°C · " + tele.gpu_util + "%" : "--"), sub: (tele.gpu_power != null ? tele.gpu_power + "W · CPU " + tele.cpu + "%" : "READY"), col: p.a1 },
      { lbl: "ACTIVE APP / GAME", val: (sys.activeGame || "STANDBY").slice(0, 16), sub: "OUT: " + (sys.outputName || "SPEAKERS").slice(0, 18), col: p.txt },
      { lbl: "SHELDON SERVER", val: tele.sheldon_online === true ? "ONLINE" : (tele.sheldon_online === false ? "ASLEEP (2.5W)" : "CHECKING"), sub: "LOCAL AI & HA NODE", col: tele.sheldon_online ? "#22c55e" : "#f59e0b" },
      { lbl: "DISCORD MIC", val: tele.discord_mic_muted ? "MUTED" : "BRIDGE LIVE", sub: "VB-CABLE + FOCUSRITE", col: tele.discord_mic_muted ? "#ff453a" : "#22c55e" },
      { lbl: "STARFORGE EMPIRE", val: "ERA " + (sf.era + 1) + " · W" + sf.wave, sub: Math.floor(sf.alloy) + " ALY · " + Math.floor(sf.credits) + " CR", col: p.a2 }
    ];
    for (var st = 0; st < items.length; st++) {
      var sy = topY + 46 + st * 88;
      ctx.fillStyle = "rgba(0,0,0,0.38)";
      ctx.fillRect(x3 + 14, sy, w3 - 28, 76);
      ctx.strokeStyle = "rgba(255,255,255,0.08)";
      ctx.strokeRect(x3 + 14, sy, w3 - 28, 76);
      ctx.fillStyle = p.mut;
      ctx.font = "800 9.5px Segoe UI, sans-serif";
      ctx.fillText(items[st].lbl, x3 + 24, sy + 20);
      ctx.fillStyle = items[st].col;
      ctx.font = "800 19px Consolas, monospace";
      ctx.fillText(items[st].val, x3 + 24, sy + 46);
      ctx.fillStyle = p.mut;
      ctx.font = "700 10px Consolas, monospace";
      ctx.fillText(items[st].sub, x3 + 24, sy + 64);
    }
  }

  // ==================== LIFECYCLE, POLLING & GESTURES ====================
  function pollWorld() {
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
  }

  function resize() {
    if (!canvas) return;
    var r = canvas.getBoundingClientRect();
    cw = Math.max(320, Math.floor(r.width || window.innerWidth));
    ch = Math.max(240, Math.floor(r.height || (window.innerHeight - 44)));
    canvas.width = cw;
    canvas.height = ch;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
  }

  function setScene(idx) {
    sceneIdx = (idx + SCENE_META.length) % SCENE_META.length;
    var tabs = document.querySelectorAll(".live-tab");
    for (var i = 0; i < tabs.length; i++) {
      tabs[i].classList.toggle("active", i === sceneIdx);
    }
    var sfBar = document.getElementById("starforgeHud");
    if (sfBar) sfBar.classList.toggle("hidden", sceneIdx !== 0);
    if (sceneIdx === 0) sfUpdateHudDom();
  }

  function setPinned(val) {
    pinned = !!val;
    var btn = document.getElementById("btnIdlePin");
    if (btn) {
      btn.classList.toggle("active", pinned);
      btn.textContent = pinned ? "PINNED" : "PIN";
    }
  }

  function enter(manual) {
    if (active) return;
    active = true;
    var el = document.getElementById("idleShowcase");
    if (el) el.classList.remove("hidden");
    resize();
    if (!sfAsteroids.length) sfInitField();
    sfLoadSave();
    sfLastSim = 0;
    setScene(manual ? 0 : sceneIdx);
    pollWorld();
    clearInterval(pollTimer);
    pollTimer = setInterval(pollWorld, 12000);
    clearInterval(rotateTimer);
    rotateTimer = setInterval(function () {
      if (active && !pinned) setScene(sceneIdx + 1);
    }, 60000);
  }

  function exit() {
    if (!active) return;
    active = false;
    sfPersist();
    clearInterval(rotateTimer);
    clearInterval(pollTimer);
    var el = document.getElementById("idleShowcase");
    if (el) el.classList.add("hidden");
    if (onExitCb) onExitCb();
  }

  function bindUi() {
    canvas = document.getElementById("idleCanvas");
    ctx = canvas ? canvas.getContext("2d") : null;

    var tabs = document.querySelectorAll(".live-tab");
    for (var i = 0; i < tabs.length; i++) {
      (function (tab) {
        tab.addEventListener("click", function (e) {
          e.stopPropagation();
          setScene(parseInt(tab.getAttribute("data-scene"), 10) || 0);
        });
      })(tabs[i]);
    }

    var pinBtn = document.getElementById("btnIdlePin");
    if (pinBtn) pinBtn.addEventListener("click", function (e) { e.stopPropagation(); setPinned(!pinned); });

    var exitBtn = document.getElementById("btnIdleExit");
    if (exitBtn) exitBtn.addEventListener("click", function (e) { e.stopPropagation(); exit(); });

    // Starforge RTS upgrade buttons
    var binds = [["sfBtnMiner", "miner"], ["sfBtnFighter", "fighter"], ["sfBtnModule", "module"], ["sfBtnEra", "era"]];
    for (var b = 0; b < binds.length; b++) {
      (function (id, act) {
        var el = document.getElementById(id);
        if (el) el.addEventListener("click", function (e) { e.stopPropagation(); sfAction(act); });
      })(binds[b][0], binds[b][1]);
    }

    // Swipe left/right on stage to browse scenes; tap on Starforge rallies fleet/orbital strike!
    var stage = document.getElementById("idleStage");
    if (stage) {
      var sx = 0, sy = 0, moved = false;
      stage.addEventListener("touchstart", function (e) {
        if (!e.touches.length) return;
        sx = e.touches[0].clientX; sy = e.touches[0].clientY; moved = false;
      }, { passive: true });
      stage.addEventListener("touchmove", function (e) {
        if (!e.touches.length) return;
        if (Math.abs(e.touches[0].clientX - sx) > 28) moved = true;
      }, { passive: true });
      stage.addEventListener("touchend", function (e) {
        if (!e.changedTouches.length) return;
        var dx = e.changedTouches[0].clientX - sx;
        if (moved && Math.abs(dx) > 55) {
          setScene(sceneIdx + (dx < 0 ? 1 : -1));
        } else if (!moved && sceneIdx === 0 && e.target === canvas) {
          var r = canvas.getBoundingClientRect();
          sfTapSpace(e.changedTouches[0].clientX - r.left, e.changedTouches[0].clientY - r.top);
        }
      }, { passive: true });
      stage.addEventListener("click", function (e) {
        if (moved) return;
        if (sceneIdx === 0 && e.target === canvas) {
          var r = canvas.getBoundingClientRect();
          sfTapSpace(e.clientX - r.left, e.clientY - r.top);
        }
      });
    }

    window.addEventListener("resize", function () { if (active) resize(); });
  }

  window.LiveIdle = {
    init: function (exitCallback) {
      onExitCb = exitCallback;
      bindUi();
    },
    isActive: function () { return active; },
    enter: enter,
    exit: exit,
    updateClock: function (timeStr, dateStr) {
      var c = document.getElementById("liveClock");
      if (c) c.textContent = timeStr + "  ·  " + dateStr;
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
          histGpuU.push(d.telemetry.gpu_util || 0); if (histGpuU.length > 64) histGpuU.shift();
          histCpu.push(d.telemetry.cpu || 0); if (histCpu.length > 64) histCpu.shift();
          histRam.push(d.telemetry.ram || 0); if (histRam.length > 64) histRam.shift();
        }
      }
    },
    tick: function (t, energy) {
      if (!active || !ctx) return;
      if (sceneIdx === 0) drawStarforge(t, energy);
      else if (sceneIdx === 1) drawTelemetry(t, energy);
      else if (sceneIdx === 2) drawEarthIss(t);
      else drawCommand(t);
    }
  };
})();
