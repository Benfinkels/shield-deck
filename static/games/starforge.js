/* Scene 01: STARFORGE — Life-Linked Mini-4X / RTS Space Empire
   Self-registers into window.LiveIdle. Powered by shared life_rpg buffs & cross-game Warp Relics. */
(function () {
  "use strict";
  if (!window.LiveIdle) return;

  var ERAS = [
    { name: "ERA I · ORBITAL DAWN", reqSci: 120, reqAlloy: 150, mult: 1.0 },
    { name: "ERA II · ASTEROID GUILD", reqSci: 420, reqAlloy: 500, mult: 1.55 },
    { name: "ERA III · STARSHIP FOUNDRY", reqSci: 1100, reqAlloy: 1400, mult: 2.35 },
    { name: "ERA IV · DYSON MATRIX", reqSci: 2800, reqAlloy: 3600, mult: 3.6 },
    { name: "ERA V · GALACTIC CORE", reqSci: 999999, reqAlloy: 999999, mult: 5.5 }
  ];

  var host = null;
  var hudEl = null;
  var loaded = false;
  var saveAccum = 0;
  var hudTick = 0;

  var sf = {
    alloy: 90, credits: 120, science: 15, era: 0,
    miners: 2, fighters: 2, modules: 1, wave: 1, kills: 0,
    lastSaveTs: Date.now()
  };

  var stars = [];
  for (var si = 0; si < 90; si++) {
    stars.push({ x: Math.random(), y: Math.random(), r: 0.7 + Math.random() * 1.4, tw: Math.random() * 6.28 });
  }
  var asteroids = [];
  var units = [];
  var raiders = [];
  var lasers = [];
  var pops = [];
  var rally = null;
  var strikeCd = 0;
  var nextWave = 14;

  function costs() {
    return {
      miner: Math.round(45 * Math.pow(1.42, sf.miners - 1)),
      fighter: Math.round(60 * Math.pow(1.42, sf.fighters - 1)),
      module: Math.round(110 * Math.pow(1.58, sf.modules)),
      eraSci: ERAS[sf.era].reqSci,
      eraAlloy: ERAS[sf.era].reqAlloy
    };
  }

  function initField() {
    var sz = host.getSize();
    asteroids = [];
    for (var i = 0; i < 7; i++) {
      var ang = (i / 7) * Math.PI * 2 + 0.3;
      var dist = 165 + (i % 2) * 58;
      var verts = [];
      for (var v = 0; v < 7; v++) {
        var va = (v / 7) * Math.PI * 2;
        var vr = 10 + (v % 3) * 3.5 + (i % 2) * 2;
        verts.push([Math.cos(va) * vr, Math.sin(va) * vr]);
      }
      asteroids.push({ ang: ang, dist: dist, spd: 0.04 + (i % 3) * 0.015, rot: Math.random() * 6, verts: verts, rich: i % 2 === 0, x: sz.w * 0.5, y: sz.h * 0.5 });
    }
    syncUnits();
  }

  function syncUnits() {
    var sz = host.getSize();
    var flags = host.getLife().flags || {};
    var wantFighters = Math.min(12, sf.fighters) + (flags.discord_party ? 2 : 0);
    var mCount = 0, fCount = 0;
    for (var i = units.length - 1; i >= 0; i--) {
      if (units[i].kind === "miner") mCount++;
      else {
        fCount++;
        if (fCount > wantFighters && units[i].wingman) { units.splice(i, 1); fCount--; }
      }
    }
    while (mCount < Math.min(10, sf.miners)) {
      units.push({ kind: "miner", x: sz.w * 0.5, y: sz.h * 0.5, astIdx: mCount % 7, state: "out", cargo: 0, mineT: 0 });
      mCount++;
    }
    while (fCount < wantFighters) {
      var isWing = fCount >= Math.min(12, sf.fighters);
      units.push({ kind: "fighter", wingman: isWing, x: sz.w * 0.5 + 80, y: sz.h * 0.5, ang: fCount * 1.1, orbitR: 78 + (fCount % 3) * 18, fireCd: 0 });
      fCount++;
    }
  }

  function applyLoaded(d) {
    if (!d || typeof d.alloy !== "number") return;
    var elapsed = Math.min(14400, Math.max(0, (Date.now() - (d.lastSaveTs || Date.now())) / 1000));
    sf.era = Math.max(0, Math.min(ERAS.length - 1, d.era || 0));
    sf.miners = Math.max(1, d.miners || 2);
    sf.fighters = Math.max(1, d.fighters || 2);
    sf.modules = Math.max(1, d.modules || 1);
    sf.wave = Math.max(1, d.wave || 1);
    sf.kills = Math.max(0, d.kills || 0);
    var mult = ERAS[sf.era].mult;
    sf.alloy = (d.alloy || 0) + elapsed * sf.miners * 0.45 * mult;
    sf.credits = (d.credits || 0) + elapsed * (sf.miners * 0.55 + sf.modules * 0.8) * mult;
    sf.science = (d.science || 0) + elapsed * (0.22 + sf.modules * 0.25) * mult;
    sf.lastSaveTs = Date.now();
    syncUnits();
    updateHud();
  }

  function persist() {
    sf.lastSaveTs = Date.now();
    host.saveGame("starforge", {
      alloy: Math.round(sf.alloy), credits: Math.round(sf.credits), science: Math.round(sf.science),
      era: sf.era, miners: sf.miners, fighters: sf.fighters, modules: sf.modules,
      wave: sf.wave, kills: sf.kills, lastSaveTs: sf.lastSaveTs
    });
  }

  function act(kind) {
    var sz = host.getSize();
    var c = costs();
    if (kind === "miner" && sf.credits >= c.miner) {
      sf.credits -= c.miner; sf.miners++; syncUnits();
      pops.push({ x: sz.w * 0.5, y: sz.h * 0.5 - 38, txt: "+MINER LAUNCHED", col: "#6ee7b7", ttl: 1.5 });
      persist();
    } else if (kind === "fighter" && sf.alloy >= c.fighter) {
      sf.alloy -= c.fighter; sf.fighters++; syncUnits();
      pops.push({ x: sz.w * 0.5, y: sz.h * 0.5 - 38, txt: "+CORVETTE DEPLOYED", col: "#00f0ff", ttl: 1.5 });
      persist();
    } else if (kind === "module" && sf.alloy >= c.module && sf.credits >= c.module) {
      sf.alloy -= c.module; sf.credits -= c.module; sf.modules++;
      pops.push({ x: sz.w * 0.5, y: sz.h * 0.5 - 42, txt: "+ORBITAL MODULE", col: "#ffd085", ttl: 1.7 });
      persist();
    } else if (kind === "era" && sf.era < ERAS.length - 1 && sf.science >= c.eraSci && sf.alloy >= c.eraAlloy) {
      sf.science -= c.eraSci; sf.alloy -= c.eraAlloy; sf.era++;
      host.emitEvent("starforge_era", sf.era);
      pops.push({ x: sz.w * 0.5, y: sz.h * 0.5 - 50, txt: ERAS[sf.era].name, col: "#fff0b8", ttl: 2.6, big: true });
      persist();
    }
    updateHud();
  }

  function updateHud() {
    if (!hudEl) return;
    var c = costs();
    var prof = host.getLife().profile || {};
    var relics = prof.warp_relics || 0;
    var q = function (sel) { return hudEl.querySelector(sel); };
    q(".sf-era").textContent = ERAS[sf.era].name;
    q(".sf-ally").textContent = Math.floor(sf.alloy);
    q(".sf-cred").textContent = Math.floor(sf.credits);
    q(".sf-sci").textContent = Math.floor(sf.science);
    q(".sf-fleet").textContent = sf.miners + "M · " + sf.fighters + "F · W" + sf.wave + (relics ? " · +" + (relics * 12) + "% RELIC" : "");

    var bM = q("[data-act='miner']"), bF = q("[data-act='fighter']"), bMod = q("[data-act='module']"), bEra = q("[data-act='era']");
    bM.querySelector("small").textContent = c.miner + " CR";
    bM.classList.toggle("ready", sf.credits >= c.miner);
    bF.querySelector("small").textContent = c.fighter + " ALLOY";
    bF.classList.toggle("ready", sf.alloy >= c.fighter);
    bMod.querySelector("small").textContent = c.module + " ALY/CR";
    bMod.classList.toggle("ready", sf.alloy >= c.module && sf.credits >= c.module);
    if (sf.era >= ERAS.length - 1) {
      bEra.querySelector("b").textContent = "MAX ERA";
      bEra.querySelector("small").textContent = "GALACTIC CORE";
      bEra.classList.remove("ready");
    } else {
      bEra.querySelector("b").textContent = "TECH ERA " + (sf.era + 2);
      bEra.querySelector("small").textContent = c.eraSci + " SCI · " + c.eraAlloy + " ALY";
      bEra.classList.toggle("ready", sf.science >= c.eraSci && sf.alloy >= c.eraAlloy);
    }
    host.renderBuffBar(q(".life-buff-row"));
  }

  function buildDom() {
    hudEl = document.createElement("div");
    hudEl.className = "game-hud hidden";
    hudEl.innerHTML =
      '<div class="game-top-stack">' +
        '<div class="game-res-bar">' +
          '<span class="game-title-pill sf-era">ERA I · ORBITAL DAWN</span>' +
          '<span class="game-stat"><em>ALLOY</em><b class="sf-ally">90</b></span>' +
          '<span class="game-stat"><em>CREDITS</em><b class="sf-cred">120</b></span>' +
          '<span class="game-stat"><em>SCIENCE</em><b class="sf-sci">15</b></span>' +
          '<span class="game-stat"><em>FLEET</em><b class="sf-fleet">2M · 2F · W1</b></span>' +
        '</div>' +
        '<div class="life-buff-row"></div>' +
      '</div>' +
      '<div class="game-cmd-bar">' +
        '<button class="game-btn" data-act="miner"><b>+MINER</b><small>45 CR</small></button>' +
        '<button class="game-btn" data-act="fighter"><b>+FIGHTER</b><small>60 ALLOY</small></button>' +
        '<button class="game-btn" data-act="module"><b>+MODULE</b><small>110 ALY/CR</small></button>' +
        '<button class="game-btn highlight" data-act="era"><b>TECH ERA 2</b><small>120 SCI · 150 ALY</small></button>' +
      '</div>';
    var btns = hudEl.querySelectorAll(".game-btn");
    for (var i = 0; i < btns.length; i++) {
      (function (b) {
        b.addEventListener("click", function (e) { e.stopPropagation(); act(b.getAttribute("data-act")); });
      })(btns[i]);
    }
    host.getStage().appendChild(hudEl);
  }

  window.LiveIdle.registerScene({
    id: "starforge",
    order: 10,
    tab: "01 STARFORGE",
    init: function (h) {
      host = h;
      buildDom();
    },
    onEnter: function () {
      if (!asteroids.length) initField();
      if (!loaded) {
        loaded = true;
        host.loadGame("starforge", applyLoaded);
      }
      syncUnits();
      if (hudEl) hudEl.classList.remove("hidden");
      updateHud();
    },
    onExit: function () {
      if (hudEl) hudEl.classList.add("hidden");
      persist();
    },
    onLifeUpdate: function () {
      syncUnits();
      updateHud();
    },
    onTap: function (px, py) {
      var sz = host.getSize();
      rally = { x: px, y: py, ttl: 5.0 };
      if (strikeCd <= 0 && raiders.length > 0) {
        var best = null, bestD = 190;
        for (var i = 0; i < raiders.length; i++) {
          var d = Math.hypot(raiders[i].x - px, raiders[i].y - py);
          if (d < bestD) { bestD = d; best = raiders[i]; }
        }
        if (best) {
          strikeCd = 5.5;
          best.hp -= 48 * ERAS[sf.era].mult;
          lasers.push({ x1: sz.w * 0.5, y1: sz.h * 0.5, x2: best.x, y2: best.y, col: "#ff2a85", w: 3.4, ttl: 0.35 });
          pops.push({ x: best.x, y: best.y - 12, txt: "ORBITAL STRIKE!", col: "#ff7ab8", ttl: 1.2 });
        }
      }
    },
    tick: function (ctx, cw, ch, t, dt, energy) {
      var now = t * 0.001;
      var cx = cw * 0.5, cy = ch * 0.50;
      var life = host.getLife();
      var flags = life.flags || {};
      var relics = (life.profile && life.profile.warp_relics) || 0;
      var mult = ERAS[sf.era].mult * (1 + relics * 0.12);
      var sciMult = mult * (flags.coding_overclock ? 1.5 : 1.0) * (flags.sheldon_awake ? 1.15 : 1.0);
      var spdMult = flags.gpu_overdrive ? 1.25 : 1.0;
      var lootMult = flags.blood_moon ? 2.0 : 1.0;

      sf.science += (0.55 + sf.modules * 0.52) * sciMult * dt;
      sf.credits += (0.85 + sf.modules * 0.75) * mult * dt;
      if (strikeCd > 0) strikeCd = Math.max(0, strikeCd - dt);
      if (rally) { rally.ttl -= dt; if (rally.ttl <= 0) rally = null; }

      for (var a = 0; a < asteroids.length; a++) {
        var ast = asteroids[a];
        ast.ang += ast.spd * dt; ast.rot += 0.25 * dt;
        ast.x = cx + Math.cos(ast.ang) * ast.dist * 1.38;
        ast.y = cy + Math.sin(ast.ang) * ast.dist * 0.72;
      }

      nextWave -= dt;
      if (nextWave <= 0 && raiders.length < 6) {
        nextWave = Math.max(15, 26 - sf.era * 2);
        var count = Math.min(4, 1 + Math.floor((sf.wave + 1) / 2));
        for (var rc = 0; rc < count; rc++) {
          var edge = Math.floor(Math.random() * 4);
          var rx = edge === 0 ? -16 : (edge === 1 ? cw + 16 : Math.random() * cw);
          var ry = edge === 2 ? -16 : (edge === 3 ? ch + 16 : Math.random() * ch);
          var maxHp = (28 + sf.wave * 9) * (1 + sf.era * 0.35);
          raiders.push({ x: rx, y: ry, hp: maxHp, maxHp: maxHp, spd: 32 + Math.random() * 14, ang: 0 });
        }
      }

      var turretFire = Math.random() < dt * (0.65 + sf.modules * 0.38) * spdMult;
      for (var ri = raiders.length - 1; ri >= 0; ri--) {
        var rd = raiders[ri], dx = cx - rd.x, dy = cy - rd.y, dist = Math.hypot(dx, dy) || 1;
        rd.ang = Math.atan2(dy, dx);
        if (dist > 95) { rd.x += (dx / dist) * rd.spd * dt; rd.y += (dy / dist) * rd.spd * dt; }
        else { rd.x += (-dy / dist) * rd.spd * 0.85 * dt; rd.y += (dx / dist) * rd.spd * 0.85 * dt; }
        if (turretFire && dist < 245) {
          turretFire = false;
          rd.hp -= (11 + sf.modules * 4) * mult;
          lasers.push({ x1: cx + Math.cos(rd.ang + Math.PI) * 52, y1: cy + Math.sin(rd.ang + Math.PI) * 52, x2: rd.x, y2: rd.y, col: "#ffd085", w: 1.8, ttl: 0.22 });
        }
        if (rd.hp <= 0) {
          var bCred = Math.round((18 + sf.wave * 4) * mult * lootMult);
          var bSci = Math.round((8 + sf.wave * 2) * sciMult);
          sf.credits += bCred; sf.science += bSci; sf.kills++;
          if (sf.kills % 5 === 0) sf.wave++;
          pops.push({ x: rd.x, y: rd.y, txt: "+" + bCred + " CR +" + bSci + " SCI", col: "#ffd085", ttl: 1.2, boom: true });
          raiders.splice(ri, 1);
        }
      }

      for (var ui = 0; ui < units.length; ui++) {
        var u = units[ui];
        if (u.kind === "miner") {
          var tAst = asteroids[u.astIdx % asteroids.length];
          var tx = u.state === "out" ? tAst.x : cx, ty = u.state === "out" ? tAst.y : cy;
          var mdx = tx - u.x, mdy = ty - u.y, md = Math.hypot(mdx, mdy) || 1;
          u.ang = Math.atan2(mdy, mdx);
          if (u.state === "mining") {
            u.x = tAst.x - Math.cos(u.ang) * 20; u.y = tAst.y - Math.sin(u.ang) * 20;
            u.mineT -= dt * spdMult;
            if (Math.random() < 0.35) lasers.push({ x1: u.x, y1: u.y, x2: tAst.x, y2: tAst.y, col: "#6ee7b7", w: 1.4, ttl: 0.14 });
            if (u.mineT <= 0) { u.state = "back"; u.cargo = Math.round((12 + sf.era * 8) * mult); }
          } else {
            var mspd = (58 + sf.era * 8) * spdMult;
            u.x += (mdx / md) * mspd * dt; u.y += (mdy / md) * mspd * dt;
            if (md < 22 && u.state === "out") { u.state = "mining"; u.mineT = 2.0; }
            else if (md < 42 && u.state === "back") {
              sf.alloy += u.cargo; sf.credits += Math.round(u.cargo * 0.7);
              pops.push({ x: cx + (Math.random() - 0.5) * 34, y: cy - 26, txt: "+" + u.cargo + " ALLOY", col: "#6ee7b7", ttl: 0.9 });
              u.state = "out"; u.astIdx = (u.astIdx + 1) % asteroids.length;
            }
          }
        } else {
          u.fireCd = Math.max(0, u.fireCd - dt * spdMult);
          var fTarget = null;
          if (raiders.length > 0) {
            var nearD = 9999;
            for (var j = 0; j < raiders.length; j++) {
              var d2 = Math.hypot(raiders[j].x - u.x, raiders[j].y - u.y);
              if (d2 < nearD) { nearD = d2; fTarget = raiders[j]; }
            }
          }
          var ftx, fty;
          if (fTarget) { ftx = fTarget.x; fty = fTarget.y; }
          else if (rally) { ftx = rally.x + Math.cos(u.ang) * 28; fty = rally.y + Math.sin(u.ang) * 28; u.ang += 2.2 * dt; }
          else { u.ang += 0.95 * dt; ftx = cx + Math.cos(u.ang) * u.orbitR * 1.25; fty = cy + Math.sin(u.ang) * u.orbitR * 0.8; }
          var fdx = ftx - u.x, fdy = fty - u.y, fd = Math.hypot(fdx, fdy) || 1;
          u.heading = Math.atan2(fdy, fdx);
          var fspd = (fTarget ? 115 : 88) * spdMult;
          if (fd > (fTarget ? 46 : 8)) { u.x += (fdx / fd) * fspd * dt; u.y += (fdy / fd) * fspd * dt; }
          if (fTarget && fd < 130 && u.fireCd <= 0) {
            u.fireCd = 0.72;
            fTarget.hp -= (10 + sf.era * 5) * mult;
            lasers.push({ x1: u.x, y1: u.y, x2: fTarget.x, y2: fTarget.y, col: u.wingman ? "#818cf8" : "#00f0ff", w: 1.6, ttl: 0.16 });
          }
        }
      }

      for (var li = lasers.length - 1; li >= 0; li--) { lasers[li].ttl -= dt; if (lasers[li].ttl <= 0) lasers.splice(li, 1); }
      for (var pi = pops.length - 1; pi >= 0; pi--) { pops[pi].ttl -= dt; pops[pi].y -= 14 * dt; if (pops[pi].ttl <= 0) pops.splice(pi, 1); }

      // ---- RENDER ----
      var p = host.pal();
      ctx.fillStyle = "#04060c"; ctx.fillRect(0, 0, cw, ch);
      ctx.strokeStyle = "rgba(120, 170, 220, 0.08)"; ctx.lineWidth = 1;
      for (var ring = 1; ring <= 3; ring++) {
        ctx.beginPath(); ctx.ellipse(cx, cy, ring * 128, ring * 70, 0, 0, Math.PI * 2); ctx.stroke();
      }
      for (var s = 0; s < stars.length; s++) {
        var st = stars[s];
        ctx.fillStyle = "rgba(220,235,255," + (0.3 + 0.55 * (0.5 + 0.5 * Math.sin(now * 1.4 + st.tw))).toFixed(2) + ")";
        ctx.fillRect(st.x * cw, st.y * ch, st.r, st.r);
      }

      var pRad = 40 + sf.era * 3;
      ctx.fillStyle = flags.blood_moon ? "rgba(244,63,94,0.22)" : p.dim;
      ctx.beginPath(); ctx.arc(cx, cy, pRad + 15 + energy * 6, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = sf.era >= 3 ? "#13294b" : "#0e223d";
      ctx.beginPath(); ctx.arc(cx, cy, pRad, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = sf.era >= 2 ? "rgba(110, 231, 183, 0.38)" : "rgba(90, 175, 225, 0.34)"; ctx.lineWidth = 5;
      for (var b = -1; b <= 1; b++) {
        ctx.beginPath(); ctx.arc(cx + Math.sin(now * 0.25 + b * 1.7) * 14, cy + b * 14, pRad * 0.42, 0.2, 1.8); ctx.stroke();
      }
      var cityDots = Math.min(22, 4 + sf.era * 4 + sf.modules);
      ctx.fillStyle = p.a2;
      for (var cd = 0; cd < cityDots; cd++) {
        var ca = now * 0.18 + cd * 1.37, cdist = (0.28 + (cd % 5) * 0.14) * pRad;
        ctx.fillRect(cx + Math.cos(ca) * cdist, cy + Math.sin(ca * 0.7) * cdist * 0.75, 2.2, 2.2);
      }
      ctx.strokeStyle = flags.coding_overclock ? "#00f0ff" : p.a1; ctx.lineWidth = 1.6;
      ctx.beginPath(); ctx.arc(cx, cy, pRad, 0, Math.PI * 2); ctx.stroke();

      var modRings = Math.min(3, 1 + Math.floor(sf.era / 1.5));
      for (var mr = 0; mr < modRings; mr++) {
        ctx.strokeStyle = mr === 0 ? p.a1 : p.a2; ctx.lineWidth = mr === 0 ? 1.5 : 2.1;
        ctx.beginPath(); ctx.ellipse(cx, cy, pRad + 18 + mr * 16, (pRad + 18 + mr * 16) * 0.42, -0.22 + mr * 0.18, 0, Math.PI * 2); ctx.stroke();
      }
      var shownMods = Math.min(12, sf.modules);
      for (var sm = 0; sm < shownMods; sm++) {
        var ma = now * 0.42 + (sm / shownMods) * Math.PI * 2;
        ctx.fillStyle = sm % 2 === 0 ? p.a1 : "#fff";
        ctx.fillRect(cx + Math.cos(ma) * (pRad + 24) - 3, cy + Math.sin(ma) * (pRad + 24) * 0.55 - 3, 6, 6);
      }

      for (var ai = 0; ai < asteroids.length; ai++) {
        var ast2 = asteroids[ai];
        ctx.save(); ctx.translate(ast2.x, ast2.y); ctx.rotate(ast2.rot);
        ctx.fillStyle = ast2.rich ? "#2a3548" : "#222834";
        ctx.strokeStyle = ast2.rich ? "#6ee7b7" : "rgba(180,195,215,0.45)"; ctx.lineWidth = 1.2;
        ctx.beginPath();
        for (var v = 0; v < ast2.verts.length; v++) {
          if (v === 0) ctx.moveTo(ast2.verts[v][0], ast2.verts[v][1]); else ctx.lineTo(ast2.verts[v][0], ast2.verts[v][1]);
        }
        ctx.closePath(); ctx.fill(); ctx.stroke(); ctx.restore();
      }

      if (rally) {
        ctx.strokeStyle = p.a1; ctx.lineWidth = 1.6;
        ctx.beginPath(); ctx.arc(rally.x, rally.y, 14 + ((now * 36) % 28), 0, Math.PI * 2); ctx.stroke();
      }
      for (var l = 0; l < lasers.length; l++) {
        ctx.strokeStyle = lasers[l].col; ctx.lineWidth = lasers[l].w;
        ctx.beginPath(); ctx.moveTo(lasers[l].x1, lasers[l].y1); ctx.lineTo(lasers[l].x2, lasers[l].y2); ctx.stroke();
      }
      for (var u2 = 0; u2 < units.length; u2++) {
        var un = units[u2];
        ctx.save(); ctx.translate(un.x, un.y); ctx.rotate(un.kind === "miner" ? (un.ang || 0) : (un.heading || 0));
        if (un.kind === "miner") {
          ctx.fillStyle = un.state === "back" ? "#ffd085" : "#6ee7b7"; ctx.fillRect(-5, -3.5, 9, 7);
          ctx.fillStyle = "#fff"; ctx.fillRect(3, -1.5, 3, 3);
        } else {
          ctx.fillStyle = un.wingman ? "#818cf8" : "#00f0ff";
          ctx.beginPath(); ctx.moveTo(8, 0); ctx.lineTo(-5, -4.5); ctx.lineTo(-2.5, 0); ctx.lineTo(-5, 4.5); ctx.closePath(); ctx.fill();
        }
        ctx.restore();
      }
      for (var r2 = 0; r2 < raiders.length; r2++) {
        var rd2 = raiders[r2];
        ctx.save(); ctx.translate(rd2.x, rd2.y); ctx.rotate(rd2.ang);
        ctx.fillStyle = "#ff3b5c";
        ctx.beginPath(); ctx.moveTo(9, 0); ctx.lineTo(-6, -6); ctx.lineTo(-3, 0); ctx.lineTo(-6, 6); ctx.closePath(); ctx.fill();
        ctx.restore();
        ctx.fillStyle = "rgba(0,0,0,0.65)"; ctx.fillRect(rd2.x - 10, rd2.y - 12, 20, 3);
        ctx.fillStyle = "#ff4560"; ctx.fillRect(rd2.x - 10, rd2.y - 12, 20 * Math.max(0, rd2.hp / rd2.maxHp), 3);
      }
      ctx.textAlign = "center";
      for (var fp = 0; fp < pops.length; fp++) {
        var pop = pops[fp];
        if (pop.boom) {
          ctx.strokeStyle = "rgba(255, 160, 60, 0.7)"; ctx.lineWidth = 2;
          ctx.beginPath(); ctx.arc(pop.x, pop.y, (1.4 - pop.ttl) * 24, 0, Math.PI * 2); ctx.stroke();
        }
        ctx.font = pop.big ? "800 15px Segoe UI, sans-serif" : "700 10.5px Consolas, monospace";
        ctx.fillStyle = pop.col; ctx.fillText(pop.txt, pop.x, pop.y);
      }

      saveAccum += dt;
      if (saveAccum > 20) { saveAccum = 0; persist(); }
      hudTick += dt;
      if (hudTick > 0.25) { hudTick = 0; updateHud(); }
    }
  });
})();
