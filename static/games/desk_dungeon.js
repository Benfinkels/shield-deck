/* Scene 05: DESK DUNGEON — Life-Linked Roguelike Auto-Crawler
   Realms unlock dynamically from locally installed Steam/PC games (Dawn of War IV,
   Slay the Spire 2, Diablo IV, Northgard, Manor Lords, Enshrouded, Palworld, etc.).
   Features: Discord Party Companions, Diablo Loot Beams, Boss every 5 floors,
   Slay-the-Spire 3-Card Relic Draft, and Cross-Game Starforge Orbital Airstrike. */
(function () {
  "use strict";
  if (!window.LiveIdle) return;

  var DEFAULT_REALM = {
    id: "frostheim_fjord", name: "FROSTHEIM FJORD", subtitle: "ANCIENT STRONGHOLD",
    palette: { sky: "#07131e", mid: "#10283d", floor: "#142230", accent: "#38bdf8", enemy: "#93c5fd" },
    enemies: ["Frost Draugr", "Ice Wolf", "Runic Raider"], boss: "JOTUN WARLORD",
    bonus: "+20% MAX HP", source_games: []
  };

  var RELIC_POOL = [
    { id: "vamp", name: "VAMPIRIC EDGE", desc: "Lifesteal 12% of every blade hit as HP." },
    { id: "chain", name: "STORM CHAIN", desc: "25% chance to zap a 2nd enemy with lightning." },
    { id: "twin", name: "TWIN STRIKE", desc: "+28% Hero attack speed & double-hit crits." },
    { id: "greed", name: "GOLDEN SIGIL", desc: "+40% Gold & higher Rare/Legendary drop rate." },
    { id: "aegis", name: "IRON AEGIS", desc: "+35% Max HP & reduces incoming boss damage." },
    { id: "droppod", name: "DROP-POD FURY", desc: "Orbital Strike & Meteor deal +60% bonus damage." },
    { id: "frostbite", name: "SHROUD FROST", desc: "+22% Crit Chance & slows charging enemies." },
    { id: "berserk", name: "WARHOUND CORE", desc: "+32% Base Attack Power across all Realms." }
  ];

  var GEAR_PREFIX = ["Iron", "Runic", "Cinder", "Storm", "Warp-Forged", "Blood Moon", "Hyperion", "Astartes"];
  var GEAR_NOUN = ["Blade", "Chainsword", "Warhammer", "Glaive", "Spireblade", "Frost Axe"];
  var RARITIES = [
    { name: "COMMON", col: "#cbd5e1", mult: 1.0 },
    { name: "RARE", col: "#38bdf8", mult: 1.35 },
    { name: "EPIC", col: "#c084fc", mult: 1.75 },
    { name: "LEGENDARY", col: "#fb923c", mult: 2.35 }
  ];

  var host = null;
  var hudEl = null;
  var draftEl = null;
  var loaded = false;
  var saveAccum = 0;
  var hudTick = 0;

  var dd = {
    floor: 1, stage: 1, gold: 40, xp: 0, lvl: 1,
    trainLvl: 1, realmIdx: 0,
    weaponName: "Starter Blade", weaponPwr: 8, weaponRarity: 0,
    relics: [],
    bosses: 0,
    lastSaveTs: Date.now()
  };

  var hero = { x: 185, y: 0, hp: 120, maxHp: 120, atkCd: 0, swingT: 0, hurtT: 0, scrollX: 0 };
  var enemies = [];
  var beams = [];   // Diablo loot beams
  var fx = [];      // slashes, lightning, meteors, orbital strikes
  var pops = [];    // floating dmg & loot text
  var meteorCd = 0;
  var orbitalCd = 0;
  var smiteCd = 0;
  var draftChoices = null;
  var draftTimer = 0;

  function activeRealm() {
    var realms = (host && host.getLife().realms) || [];
    if (!realms.length) return DEFAULT_REALM;
    return realms[dd.realmIdx % realms.length];
  }

  function relicCount(id) {
    var n = 0;
    for (var i = 0; i < dd.relics.length; i++) if (dd.relics[i] === id) n++;
    return n;
  }

  function heroStats() {
    var flags = host.getLife().flags || {};
    var realm = activeRealm();
    var maxHp = Math.round((110 + dd.lvl * 22 + dd.trainLvl * 18) * (1 + relicCount("aegis") * 0.35) * (realm.id === "frostheim_fjord" ? 1.2 : 1));
    var atk = Math.round((10 + dd.lvl * 3.5 + dd.trainLvl * 5 + dd.weaponPwr) * (1 + relicCount("berserk") * 0.32));
    var crit = Math.min(0.75, 0.14 + dd.trainLvl * 0.01 + relicCount("frostbite") * 0.22 + (flags.coding_overclock ? 0.15 : 0) + (flags.weather_mod === "frost" ? 0.1 : 0));
    var spd = (1.0 + relicCount("twin") * 0.28) * (flags.gpu_overdrive ? 1.25 : 1.0);
    return { maxHp: maxHp, atk: atk, crit: crit, spd: spd };
  }

  function trainCost() {
    return Math.round(35 * Math.pow(1.42, dd.trainLvl - 1));
  }

  function spawnWave(cw) {
    enemies = [];
    var realm = activeRealm();
    var isBoss = (dd.floor % 5 === 0) && (dd.stage === 3);
    var flags = host.getLife().flags || {};
    var hpScale = 1 + (dd.floor - 1) * 0.42 + dd.stage * 0.14;

    if (isBoss) {
      var bHp = Math.round(145 * hpScale * (flags.blood_moon ? 1.25 : 1));
      enemies.push({
        name: realm.boss, boss: true, x: cw + 70, hp: bHp, maxHp: bHp,
        atk: Math.round(12 * (1 + dd.floor * 0.22)), atkCd: 1.2, hurtT: 0, sz: 46
      });
    } else {
      var cnt = Math.min(3, 1 + Math.floor(dd.stage / 2) + (dd.floor > 3 ? 1 : 0));
      for (var i = 0; i < cnt; i++) {
        var eHp = Math.round((34 + i * 10) * hpScale);
        var nm = realm.enemies[(dd.floor + dd.stage + i) % realm.enemies.length];
        enemies.push({
          name: nm, boss: false, x: cw + 50 + i * 88, hp: eHp, maxHp: eHp,
          atk: Math.round(6 * (1 + dd.floor * 0.18)), atkCd: 1.0 + i * 0.35, hurtT: 0, sz: 24 + (i % 2) * 4
        });
      }
    }
  }

  function dropLoot(x, y, isBoss) {
    var flags = host.getLife().flags || {};
    var realm = activeRealm();
    var roll = Math.random() + (isBoss ? 0.35 : 0) + relicCount("greed") * 0.08 + (realm.id === "hellfire_sanctum" ? 0.12 : 0) + (flags.blood_moon ? 0.15 : 0);
    var rIdx = roll > 1.05 ? 3 : (roll > 0.78 ? 2 : (roll > 0.46 ? 1 : 0));
    var rar = RARITIES[rIdx];
    var pwr = Math.round((6 + dd.floor * 4.5) * rar.mult * (0.9 + Math.random() * 0.25));
    var name = GEAR_PREFIX[(dd.floor + rIdx * 2) % GEAR_PREFIX.length] + " " + GEAR_NOUN[Math.floor(Math.random() * GEAR_NOUN.length)];

    beams.push({ x: x, y: y, col: rar.col, label: rar.name + " " + name, ttl: isBoss ? 4.2 : 2.6, tall: rIdx >= 2 });
    if (pwr > dd.weaponPwr) {
      dd.weaponPwr = pwr; dd.weaponName = name; dd.weaponRarity = rIdx;
      pops.push({ x: hero.x + 20, y: y - 55, txt: "EQUIPPED: " + name + " (+" + pwr + ")", col: rar.col, ttl: 2.2, big: true });
    } else {
      var salvage = Math.round(10 * rar.mult * dd.floor);
      dd.gold += salvage;
      pops.push({ x: x, y: y - 34, txt: "SALVAGED +" + salvage + "G", col: "#fbbf24", ttl: 1.3 });
    }
  }

  function openRelicDraft() {
    var picks = [];
    var pool = RELIC_POOL.slice();
    while (picks.length < 3 && pool.length) {
      var idx = Math.floor(Math.random() * pool.length);
      picks.push(pool.splice(idx, 1)[0]);
    }
    draftChoices = picks;
    draftTimer = 20;
    if (!draftEl) return;
    var cards = draftEl.querySelector(".relic-cards");
    cards.innerHTML = "";
    for (var i = 0; i < picks.length; i++) {
      (function (rel) {
        var c = document.createElement("button");
        c.className = "relic-card";
        c.innerHTML = "<b>" + host.escapeHtml(rel.name) + "</b><p>" + host.escapeHtml(rel.desc) + "</p>";
        c.addEventListener("click", function (e) { e.stopPropagation(); chooseRelic(rel); });
        cards.appendChild(c);
      })(picks[i]);
    }
    draftEl.classList.remove("hidden");
  }

  function chooseRelic(rel) {
    dd.relics.push(rel.id);
    if (dd.relics.length > 18) dd.relics.shift();
    draftChoices = null;
    if (draftEl) draftEl.classList.add("hidden");
    pops.push({ x: host.getSize().w * 0.5, y: host.getSize().h * 0.42, txt: "RELIC: " + rel.name, col: "#ffd085", ttl: 2.2, big: true });
    persist();
    updateHud();
  }

  function damageEnemy(en, dmg, isCrit, col, floorY) {
    en.hp -= dmg;
    en.hurtT = 0.16;
    pops.push({ x: en.x + (Math.random() - 0.5) * 18, y: floorY - en.sz * 2 - 6, txt: (isCrit ? "!" : "") + Math.round(dmg), col: col || (isCrit ? "#facc15" : "#fff"), ttl: 0.9, big: isCrit });
  }

  function handleKills(cw, floorY) {
    var flags = host.getLife().flags || {};
    var realm = activeRealm();
    var lootMult = (flags.blood_moon ? 2 : 1) * (1 + relicCount("greed") * 0.4) * (realm.id === "spire_relics" ? 1.25 : 1);
    var xpMult = (flags.sheldon_awake ? 1.15 : 1) * (realm.id === "wild_frontier" ? 1.25 : 1);

    for (var i = enemies.length - 1; i >= 0; i--) {
      if (enemies[i].hp <= 0) {
        var dead = enemies[i];
        var g = Math.round((dead.boss ? 55 : 12) * (1 + dd.floor * 0.45) * lootMult);
        var xp = Math.round((dead.boss ? 65 : 18) * (1 + dd.floor * 0.35) * xpMult);
        dd.gold += g; dd.xp += xp;
        pops.push({ x: dead.x, y: floorY - 30, txt: "+" + g + "G  +" + xp + "XP", col: "#fbbf24", ttl: 1.2 });

        var needXp = Math.round(60 * Math.pow(1.32, dd.lvl - 1));
        while (dd.xp >= needXp) {
          dd.xp -= needXp; dd.lvl++;
          hero.hp = heroStats().maxHp;
          pops.push({ x: hero.x, y: floorY - 76, txt: "LEVEL UP! LV." + dd.lvl, col: "#6ee7b7", ttl: 2.0, big: true });
          needXp = Math.round(60 * Math.pow(1.32, dd.lvl - 1));
        }

        if (dead.boss || Math.random() < 0.28) dropLoot(dead.x, floorY, dead.boss);
        if (dead.boss) {
          dd.bosses++;
          host.emitEvent("boss_slain", 1);
          pops.push({ x: cw * 0.5, y: floorY - 120, txt: "BOSS SLAIN · +1 STARFORGE WARP RELIC!", col: "#00f0ff", ttl: 2.8, big: true });
          openRelicDraft();
        }
        enemies.splice(i, 1);
      }
    }

    if (!enemies.length) {
      dd.stage++;
      if (dd.stage > 3) {
        dd.stage = 1; dd.floor++;
        hero.hp = Math.min(heroStats().maxHp, hero.hp + heroStats().maxHp * 0.35);
        host.emitEvent("dungeon_floor", dd.floor);
        persist();
      }
      spawnWave(cw);
    }
  }

  function castAction(act) {
    var sz = host.getSize();
    var floorY = Math.round(sz.h * 0.72);
    var st = heroStats();
    var dropBonus = 1 + relicCount("droppod") * 0.6;
    if (act === "meteor" && meteorCd <= 0 && enemies.length) {
      meteorCd = host.getLife().flags.coding_overclock ? 8.5 : 12.0;
      for (var i = 0; i < enemies.length; i++) {
        damageEnemy(enemies[i], st.atk * 2.8 * dropBonus, true, "#ff7b1c", floorY);
        fx.push({ kind: "meteor", x: enemies[i].x, y: floorY - 10, ttl: 0.45 });
      }
      handleKills(sz.w, floorY);
    } else if (act === "orbital" && orbitalCd <= 0 && enemies.length) {
      var sfEra = (host.getLife().profile && host.getLife().profile.starforge_era) || 0;
      orbitalCd = 16.0;
      var dmg = st.atk * (3.2 + sfEra * 1.1) * dropBonus;
      for (var j = 0; j < enemies.length; j++) {
        damageEnemy(enemies[j], dmg, true, "#00f0ff", floorY);
        fx.push({ kind: "orbital", x: enemies[j].x, y: floorY, ttl: 0.55 });
      }
      pops.push({ x: sz.w * 0.55, y: floorY - 135, txt: "STARFORGE ERA " + (sfEra + 1) + " ORBITAL STRIKE!", col: "#00f0ff", ttl: 1.6, big: true });
      handleKills(sz.w, floorY);
    } else if (act === "train") {
      var c = trainCost();
      if (dd.gold >= c) {
        dd.gold -= c; dd.trainLvl++;
        hero.hp = heroStats().maxHp;
        pops.push({ x: hero.x, y: floorY - 68, txt: "FORGED LV." + dd.trainLvl + "!", col: "#ffd085", ttl: 1.5 });
        persist();
      }
    } else if (act === "realm") {
      var realms = host.getLife().realms || [];
      if (realms.length > 1) {
        dd.realmIdx = (dd.realmIdx + 1) % realms.length;
        var r = activeRealm();
        spawnWave(sz.w);
        pops.push({ x: sz.w * 0.5, y: floorY - 110, txt: "ENTERED " + r.name, col: r.palette.accent, ttl: 2.0, big: true });
        persist();
      }
    }
    updateHud();
  }

  function applyLoaded(d) {
    if (!d || typeof d.floor !== "number") return;
    dd.floor = Math.max(1, d.floor || 1);
    dd.stage = Math.max(1, Math.min(3, d.stage || 1));
    dd.gold = d.gold || 40;
    dd.xp = d.xp || 0;
    dd.lvl = Math.max(1, d.lvl || 1);
    dd.trainLvl = Math.max(1, d.trainLvl || 1);
    dd.realmIdx = d.realmIdx || 0;
    dd.weaponName = d.weaponName || "Starter Blade";
    dd.weaponPwr = d.weaponPwr || 8;
    dd.weaponRarity = d.weaponRarity || 0;
    dd.relics = Array.isArray(d.relics) ? d.relics : [];
    dd.bosses = d.bosses || 0;
    hero.hp = heroStats().maxHp;
    updateHud();
  }

  function persist() {
    dd.lastSaveTs = Date.now();
    host.saveGame("desk_dungeon", dd);
  }

  function updateHud() {
    if (!hudEl) return;
    var r = activeRealm();
    var st = heroStats();
    var sfEra = (host.getLife().profile && host.getLife().profile.starforge_era) || 0;
    var q = function (sel) { return hudEl.querySelector(sel); };
    q(".dd-realm").textContent = r.name + " · FL " + dd.floor + "-" + dd.stage;
    q(".dd-lvl").textContent = "LV." + dd.lvl + " (" + st.atk + " ATK)";
    q(".dd-gold").textContent = Math.floor(dd.gold);
    q(".dd-gear").textContent = dd.weaponName.slice(0, 16) + " (+" + dd.weaponPwr + ")";
    q(".dd-rel").textContent = dd.relics.length + " · " + dd.bosses + " BOSS";

    var bMet = q("[data-act='meteor']"), bOrb = q("[data-act='orbital']"), bTr = q("[data-act='train']"), bRl = q("[data-act='realm']");
    bMet.querySelector("small").textContent = meteorCd > 0 ? Math.ceil(meteorCd) + "s CD" : "READY · AOE BLAST";
    bMet.classList.toggle("ready", meteorCd <= 0);
    bOrb.querySelector("small").textContent = orbitalCd > 0 ? Math.ceil(orbitalCd) + "s CD" : "STARFORGE ERA " + (sfEra + 1);
    bOrb.classList.toggle("ready", orbitalCd <= 0);
    var tc = trainCost();
    bTr.querySelector("small").textContent = tc + " GOLD";
    bTr.classList.toggle("ready", dd.gold >= tc);
    var src = r.source_games && r.source_games.length ? r.source_games[0].slice(0, 18).toUpperCase() : r.subtitle;
    bRl.querySelector("small").textContent = src;
    bRl.classList.add("ready");

    host.renderBuffBar(q(".life-buff-row"));
  }

  function buildDom() {
    hudEl = document.createElement("div");
    hudEl.className = "game-hud hidden";
    hudEl.innerHTML =
      '<div class="game-top-stack">' +
        '<div class="game-res-bar">' +
          '<span class="game-title-pill dd-realm">FROSTHEIM FJORD · FL 1-1</span>' +
          '<span class="game-stat"><em>HERO</em><b class="dd-lvl">LV.1</b></span>' +
          '<span class="game-stat"><em>GOLD</em><b class="dd-gold">40</b></span>' +
          '<span class="game-stat"><em>WEAPON</em><b class="dd-gear">Starter Blade</b></span>' +
          '<span class="game-stat"><em>RELICS</em><b class="dd-rel">0</b></span>' +
        '</div>' +
        '<div class="life-buff-row"></div>' +
      '</div>' +
      '<div class="game-cmd-bar">' +
        '<button class="game-btn" data-act="meteor"><b>🔥 METEOR</b><small>READY</small></button>' +
        '<button class="game-btn highlight" data-act="orbital"><b>⚡ ORBITAL</b><small>STARFORGE LINK</small></button>' +
        '<button class="game-btn" data-act="train"><b>⬆ FORGE UP</b><small>35 GOLD</small></button>' +
        '<button class="game-btn" data-act="realm"><b>🗺 REALM</b><small>NEXT WORLD</small></button>' +
      '</div>';
    var btns = hudEl.querySelectorAll(".game-btn");
    for (var i = 0; i < btns.length; i++) {
      (function (b) {
        b.addEventListener("click", function (e) { e.stopPropagation(); castAction(b.getAttribute("data-act")); });
      })(btns[i]);
    }

    draftEl = document.createElement("div");
    draftEl.className = "relic-modal hidden";
    draftEl.innerHTML =
      '<div class="relic-head"><span>BOSS DEFEATED — CHOOSE A SPIRE RELIC</span><span class="relic-cd">AUTO-PICK 20s</span></div>' +
      '<div class="relic-cards"></div>';
    hudEl.appendChild(draftEl);
    host.getStage().appendChild(hudEl);
  }

  function drawFighterSprite(ctx, x, y, col, capeCol, swingT, isAlly, sz) {
    var bob = Math.sin(hero.scrollX * 0.08 + (isAlly ? 2 : 0)) * 2.5;
    var fy = y + bob;
    // Cape
    ctx.fillStyle = capeCol;
    ctx.beginPath();
    ctx.moveTo(x - sz * 0.3, fy - sz * 1.2);
    ctx.lineTo(x - sz * 0.95, fy - sz * 0.2);
    ctx.lineTo(x - sz * 0.2, fy - sz * 0.3);
    ctx.closePath(); ctx.fill();
    // Armored body
    ctx.fillStyle = col;
    ctx.fillRect(x - sz * 0.42, fy - sz * 1.25, sz * 0.84, sz * 0.95);
    // Helmet + visor
    ctx.fillStyle = "#e2e8f0";
    ctx.fillRect(x - sz * 0.34, fy - sz * 1.75, sz * 0.68, sz * 0.52);
    ctx.fillStyle = capeCol;
    ctx.fillRect(x - sz * 0.04, fy - sz * 1.56, sz * 0.36, sz * 0.14);
    // Legs
    ctx.fillStyle = "#475569";
    ctx.fillRect(x - sz * 0.3, fy - sz * 0.32, sz * 0.24, sz * 0.32);
    ctx.fillRect(x + sz * 0.08, fy - sz * 0.32, sz * 0.24, sz * 0.32);
    // Sword + slash arc
    ctx.strokeStyle = "#f8fafc"; ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(x + sz * 0.4, fy - sz * 0.85);
    ctx.lineTo(x + sz * (swingT > 0 ? 1.55 : 1.05), fy - sz * (swingT > 0 ? 0.55 : 1.35));
    ctx.stroke();
    if (swingT > 0) {
      ctx.strokeStyle = capeCol; ctx.lineWidth = 4;
      ctx.beginPath(); ctx.arc(x + sz * 0.6, fy - sz * 0.9, sz * 1.15, -1.1, 0.7); ctx.stroke();
    }
  }

  window.LiveIdle.registerScene({
    id: "desk_dungeon",
    order: 50,
    tab: "05 DUNGEON",
    init: function (h) {
      host = h;
      buildDom();
    },
    onEnter: function () {
      if (!loaded) {
        loaded = true;
        host.loadGame("desk_dungeon", applyLoaded);
      }
      if (!enemies.length) spawnWave(host.getSize().w);
      if (hudEl) hudEl.classList.remove("hidden");
      updateHud();
    },
    onExit: function () {
      if (hudEl) hudEl.classList.add("hidden");
      persist();
    },
    onLifeUpdate: function () {
      updateHud();
    },
    onTap: function (px, py) {
      if (smiteCd > 0 || !enemies.length) return;
      smiteCd = 2.0;
      var sz = host.getSize(), floorY = Math.round(sz.h * 0.72);
      var target = enemies[0], bestD = 9999;
      for (var i = 0; i < enemies.length; i++) {
        var d = Math.abs(enemies[i].x - px);
        if (d < bestD) { bestD = d; target = enemies[i]; }
      }
      damageEnemy(target, heroStats().atk * 1.9, true, "#facc15", floorY);
      fx.push({ kind: "bolt", x: target.x, y: floorY - target.sz, ttl: 0.25 });
      handleKills(sz.w, floorY);
    },
    tick: function (ctx, cw, ch, t, dt, energy) {
      var realm = activeRealm();
      var pal = realm.palette;
      var life = host.getLife();
      var flags = life.flags || {};
      var st = heroStats();
      var floorY = Math.round(ch * 0.72);

      // Cooldowns & Boss Relic auto-pick countdown
      meteorCd = Math.max(0, meteorCd - dt);
      orbitalCd = Math.max(0, orbitalCd - dt);
      smiteCd = Math.max(0, smiteCd - dt);
      if (draftChoices) {
        draftTimer -= dt;
        var cdEl = draftEl && draftEl.querySelector(".relic-cd");
        if (cdEl) cdEl.textContent = "AUTO-PICK " + Math.max(0, Math.ceil(draftTimer)) + "s";
        if (draftTimer <= 0) chooseRelic(draftChoices[0]);
      }

      // Combat step
      hero.maxHp = st.maxHp;
      hero.swingT = Math.max(0, hero.swingT - dt);
      hero.hurtT = Math.max(0, hero.hurtT - dt);
      var engaged = enemies.length > 0 && (enemies[0].x - hero.x) < (enemies[0].boss ? 118 : 88);
      if (!engaged) {
        hero.scrollX += 85 * dt;
        for (var m = 0; m < enemies.length; m++) {
          var slow = relicCount("frostbite") ? 0.8 : 1.0;
          enemies[m].x -= (enemies[m].boss ? 58 : 78) * slow * dt;
        }
      } else {
        // Hero attacks front enemy
        hero.atkCd -= dt * st.spd;
        if (hero.atkCd <= 0 && enemies.length) {
          hero.atkCd = 0.72;
          hero.swingT = 0.22;
          var isCrit = Math.random() < st.crit;
          var dmg = st.atk * (isCrit ? (realm.id === "iron_crusade" ? 2.2 : 1.85) : 1.0);
          damageEnemy(enemies[0], dmg, isCrit, isCrit ? "#facc15" : "#fff", floorY);
          if (relicCount("vamp") > 0) hero.hp = Math.min(hero.maxHp, hero.hp + dmg * 0.12 * relicCount("vamp"));
          if (relicCount("chain") > 0 && enemies.length > 1 && Math.random() < 0.35) {
            damageEnemy(enemies[1], dmg * 0.65, false, "#38bdf8", floorY);
            fx.push({ kind: "chain", x1: enemies[0].x, y1: floorY - 30, x2: enemies[1].x, y2: floorY - 30, ttl: 0.22 });
          }
          // Discord Party Companions assist!
          if (flags.discord_party && enemies.length) {
            var pDmg = st.atk * 0.45;
            damageEnemy(enemies[0], pDmg, false, "#818cf8", floorY);
            fx.push({ kind: "allyshot", x1: hero.x - 68, y1: floorY - 32, x2: enemies[0].x, y2: floorY - 26, ttl: 0.16 });
          }
          handleKills(cw, floorY);
        }

        // Front enemy counter-attacks
        if (enemies.length) {
          var front = enemies[0];
          front.atkCd -= dt;
          if (front.atkCd <= 0) {
            front.atkCd = front.boss ? 1.45 : 1.3;
            var dmgIn = front.atk * (relicCount("aegis") ? 0.78 : 1.0);
            hero.hp -= dmgIn;
            hero.hurtT = 0.18;
            pops.push({ x: hero.x - 10, y: floorY - 62, txt: "-" + Math.round(dmgIn), col: "#ff453a", ttl: 0.75 });
            if (hero.hp <= 0) {
              // Respawn cleanly at The Amber Tavern (floor -1, keep all gold/gear/relics!)
              dd.floor = Math.max(1, dd.floor - 1); dd.stage = 1;
              hero.hp = hero.maxHp;
              pops.push({ x: cw * 0.5, y: floorY - 110, txt: "RETREATED TO AMBER TAVERN · HEALED!", col: "#fbbf24", ttl: 2.2, big: true });
              spawnWave(cw);
            }
          }
        }
      }

      for (var ei = 0; ei < enemies.length; ei++) enemies[ei].hurtT = Math.max(0, enemies[ei].hurtT - dt);
      for (var bi = beams.length - 1; bi >= 0; bi--) { beams[bi].ttl -= dt; if (beams[bi].ttl <= 0) beams.splice(bi, 1); }
      for (var fi = fx.length - 1; fi >= 0; fi--) { fx[fi].ttl -= dt; if (fx[fi].ttl <= 0) fx.splice(fi, 1); }
      for (var pi = pops.length - 1; pi >= 0; pi--) { pops[pi].ttl -= dt; pops[pi].y -= 20 * dt; if (pops[pi].ttl <= 0) pops.splice(pi, 1); }

      // ---- RENDER ----
      ctx.fillStyle = pal.sky; ctx.fillRect(0, 0, cw, ch);

      // Moon / Blood Moon in sky
      var moonX = cw * 0.78, moonY = ch * 0.26;
      ctx.fillStyle = flags.blood_moon ? "rgba(244,63,94,0.22)" : "rgba(255,255,255,0.08)";
      ctx.beginPath(); ctx.arc(moonX, moonY, 54 + energy * 10, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = flags.blood_moon ? "#f43f5e" : "#e2e8f0";
      ctx.beginPath(); ctx.arc(moonX, moonY, 26, 0, Math.PI * 2); ctx.fill();

      // Parallax dungeon arches / mountains
      ctx.fillStyle = pal.mid;
      var pOff = -(hero.scrollX * 0.35) % 160;
      for (var gx = pOff - 160; gx < cw + 160; gx += 160) {
        ctx.fillRect(gx, floorY - 155, 26, 155);
        ctx.beginPath(); ctx.arc(gx + 80, floorY - 155, 68, Math.PI, 0); ctx.fill();
      }

      // Dungeon stone floor + scrolling tile seams
      ctx.fillStyle = pal.floor;
      ctx.fillRect(0, floorY, cw, ch - floorY);
      ctx.strokeStyle = pal.accent; ctx.lineWidth = 2;
      ctx.beginPath(); ctx.moveTo(0, floorY); ctx.lineTo(cw, floorY); ctx.stroke();
      ctx.strokeStyle = "rgba(255,255,255,0.08)"; ctx.lineWidth = 1;
      var fOff = -(hero.scrollX % 64);
      for (var tx = fOff; tx < cw; tx += 64) {
        ctx.beginPath(); ctx.moveTo(tx, floorY); ctx.lineTo(tx - 18, ch); ctx.stroke();
      }

      // Weather particles (Boston Frost / Storm Surge)
      if (flags.weather_mod === "frost" || flags.weather_mod === "storm") {
        ctx.fillStyle = flags.weather_mod === "frost" ? "rgba(224,242,254,0.65)" : "rgba(56,189,248,0.55)";
        for (var wp = 0; wp < 28; wp++) {
          var wx = ((wp * 79 - t * 0.06) % cw + cw) % cw;
          var wy = ((wp * 53 + t * (flags.weather_mod === "storm" ? 0.28 : 0.08)) % floorY);
          ctx.fillRect(wx, wy, flags.weather_mod === "storm" ? 1.5 : 3, flags.weather_mod === "storm" ? 11 : 3);
        }
      }

      // Diablo Loot Beams!
      for (var lb = 0; lb < beams.length; lb++) {
        var bm = beams[lb];
        ctx.fillStyle = bm.col;
        ctx.globalAlpha = Math.min(0.65, bm.ttl * 0.35);
        ctx.fillRect(bm.x - (bm.tall ? 5 : 2.5), bm.tall ? 80 : floorY - 140, bm.tall ? 10 : 5, bm.tall ? floorY - 80 : 140);
        ctx.globalAlpha = 1;
        ctx.fillStyle = bm.col;
        ctx.font = "800 10.5px Consolas, monospace"; ctx.textAlign = "center";
        ctx.fillText(bm.label, bm.x, floorY - 148);
      }

      // Discord Party Companions (when Discord voice is active!)
      if (flags.discord_party) {
        drawFighterSprite(ctx, hero.x - 62, floorY, "#4f46e5", "#818cf8", hero.swingT, true, 18);
        drawFighterSprite(ctx, hero.x - 108, floorY, "#0ea5e9", "#38bdf8", hero.swingT, true, 17);
      }

      // Hero Sprite + HP/XP Bars
      drawFighterSprite(ctx, hero.x, floorY, hero.hurtT > 0 ? "#ff453a" : "#334155", pal.accent, hero.swingT, false, 28);
      var hpFrac = Math.max(0, hero.hp / hero.maxHp);
      ctx.fillStyle = "rgba(0,0,0,0.7)"; ctx.fillRect(hero.x - 32, floorY - 62, 64, 7);
      ctx.fillStyle = hpFrac > 0.35 ? "#22c55e" : "#ff453a"; ctx.fillRect(hero.x - 32, floorY - 62, 64 * hpFrac, 7);

      // Enemies & Bosses
      for (var e2 = 0; e2 < enemies.length; e2++) {
        var en = enemies[e2], s2 = en.sz;
        ctx.fillStyle = en.hurtT > 0 ? "#ffffff" : (en.boss ? "#ef4444" : pal.enemy);
        ctx.fillRect(en.x - s2 * 0.55, floorY - s2 * 1.8, s2 * 1.1, s2 * 1.8);
        // Glowing eyes
        ctx.fillStyle = en.boss ? "#facc15" : "#0b0d14";
        ctx.fillRect(en.x - s2 * 0.35, floorY - s2 * 1.4, s2 * 0.22, s2 * 0.22);
        // Enemy HP bar
        var eFrac = Math.max(0, en.hp / en.maxHp);
        ctx.fillStyle = "rgba(0,0,0,0.72)"; ctx.fillRect(en.x - s2, floorY - s2 * 1.8 - 14, s2 * 2, 6);
        ctx.fillStyle = en.boss ? "#f43f5e" : "#fb923c"; ctx.fillRect(en.x - s2, floorY - s2 * 1.8 - 14, s2 * 2 * eFrac, 6);
        ctx.fillStyle = en.boss ? "#ffd085" : "rgba(255,255,255,0.75)";
        ctx.font = en.boss ? "800 12px Consolas, monospace" : "700 9.5px Consolas, monospace";
        ctx.textAlign = "center";
        ctx.fillText(en.name, en.x, floorY - s2 * 1.8 - 20);
      }

      // Spell & Combat FX
      for (var f2 = 0; f2 < fx.length; f2++) {
        var f = fx[f2];
        if (f.kind === "bolt" || f.kind === "orbital") {
          ctx.strokeStyle = f.kind === "orbital" ? "#00f0ff" : "#facc15";
          ctx.lineWidth = f.kind === "orbital" ? 12 : 4;
          ctx.beginPath(); ctx.moveTo(f.x, 0); ctx.lineTo(f.x, f.y); ctx.stroke();
        } else if (f.kind === "meteor") {
          ctx.fillStyle = "rgba(255, 123, 28, 0.45)";
          ctx.beginPath(); ctx.arc(f.x, f.y - 16, (0.5 - f.ttl) * 140, 0, Math.PI * 2); ctx.fill();
        } else if (f.kind === "chain" || f.kind === "allyshot") {
          ctx.strokeStyle = f.kind === "chain" ? "#38bdf8" : "#818cf8"; ctx.lineWidth = 2.4;
          ctx.beginPath(); ctx.moveTo(f.x1, f.y1); ctx.lineTo(f.x2, f.y2); ctx.stroke();
        }
      }

      // Floating numbers & callouts
      ctx.textAlign = "center";
      for (var p2 = 0; p2 < pops.length; p2++) {
        var pop = pops[p2];
        ctx.font = pop.big ? "800 14px Segoe UI, sans-serif" : "700 11px Consolas, monospace";
        ctx.fillStyle = pop.col;
        ctx.fillText(pop.txt, pop.x, pop.y);
      }

      saveAccum += dt;
      if (saveAccum > 20) { saveAccum = 0; persist(); }
      hudTick += dt;
      if (hudTick > 0.25) { hudTick = 0; updateHud(); }
    }
  });
})();
