/* Hyperion Shield Deck — Modular Scene 06: Local AI & GPU Telemetry
   Self-registers via window.LiveIdle.registerScene().
   Zero ctx.shadowBlur, zero per-frame createRadialGradient() — Tegra K1 30fps safe. */
(function () {
  "use strict";

  var host = null;
  var aiData = null;
  var lastPoll = 0;
  var pollPending = false;
  var tapPulse = 0;
  var histGpuUtil = [];
  var histVramPct = [];
  for (var i = 0; i < 48; i++) {
    histGpuUtil.push(0);
    histVramPct.push(0);
  }

  function fetchAiTelemetry(force) {
    var now = Date.now();
    if (pollPending) return;
    if (!force && now - lastPoll < 2800) return;
    pollPending = true;
    lastPoll = now;
    fetch("/api/ai_telemetry")
      .then(function (r) { return r.json(); })
      .then(function (d) {
        aiData = d;
        var g0 = (d && d.gpus && d.gpus.length) ? d.gpus[0] : null;
        if (g0) {
          histGpuUtil.push(g0.util_pct != null ? g0.util_pct : 0);
          if (histGpuUtil.length > 48) histGpuUtil.shift();
          var vPct = (g0.vram_used_gb != null && g0.vram_total_gb > 0)
            ? Math.round((g0.vram_used_gb / g0.vram_total_gb) * 100) : 0;
          histVramPct.push(vPct);
          if (histVramPct.length > 48) histVramPct.shift();
        }
      })
      .catch(function () {})
      .finally(function () { pollPending = false; });
  }

  function drawSpark(c, x, y, w, h, arr, col, fillCol) {
    c.fillStyle = "rgba(0,0,0,0.42)";
    c.fillRect(x, y, w, h);
    c.strokeStyle = "rgba(255,255,255,0.08)";
    c.lineWidth = 1;
    c.strokeRect(x, y, w, h);
    c.beginPath();
    for (var i = 0; i < arr.length; i++) {
      var px = x + (i / (arr.length - 1)) * w;
      var py = y + h - Math.min(1, Math.max(0, arr[i] / 100)) * (h - 6) - 3;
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

  function drawBar(c, x, y, w, h, frac, col) {
    c.fillStyle = "rgba(255,255,255,0.09)";
    c.fillRect(x, y, w, h);
    var fw = Math.max(0, Math.min(w, w * frac));
    c.fillStyle = col;
    c.fillRect(x, y, fw, h);
  }

  function vramColor(pct, fallback) {
    if (pct >= 88) return "#ef4444";
    if (pct >= 70) return "#f59e0b";
    return fallback;
  }

  function tick(c, w, h, t, dt) {
    if (!host) return;
    fetchAiTelemetry(false);
    if (tapPulse > 0) tapPulse = Math.max(0, tapPulse - dt * 2.2);

    var p = host.pal();
    var sysTele = (host.getSys() || {}).telemetry || {};
    var d = aiData || {};
    var g0 = (d.gpus && d.gpus.length) ? d.gpus[0] : null;

    var gpuName = g0 ? g0.name : "LOCAL GPU";
    var gpuTemp = g0 && g0.temp_c != null ? g0.temp_c : sysTele.gpu_temp;
    var gpuUtil = g0 && g0.util_pct != null ? g0.util_pct : sysTele.gpu_util;
    var gpuPow = g0 && g0.power_w != null ? g0.power_w : sysTele.gpu_power;
    var gpuLim = g0 && g0.power_limit_w ? g0.power_limit_w : 450;
    var vUsed = g0 && g0.vram_used_gb != null ? g0.vram_used_gb : sysTele.gpu_vram_used;
    var vTot = g0 && g0.vram_total_gb != null ? g0.vram_total_gb : sysTele.gpu_vram_total;
    var vPct = (vUsed != null && vTot > 0) ? Math.round((vUsed / vTot) * 100) : 0;

    c.fillStyle = "#05070c";
    c.fillRect(0, 0, w, h);

    var pad = 20, gap = 14, topY = 14, topH = 208;
    var cardW = (w - pad * 2 - gap * 2) / 3;

    // ---- CARD 1: GPU CORE & POWER ----
    var x1 = pad;
    c.fillStyle = "rgba(14, 19, 30, 0.88)";
    c.fillRect(x1, topY, cardW, topH);
    c.strokeStyle = tapPulse > 0 ? p.a1 : "rgba(255,255,255,0.12)";
    c.lineWidth = 1;
    c.strokeRect(x1, topY, cardW, topH);

    c.textAlign = "left";
    c.fillStyle = p.mut;
    c.font = "800 10.5px Segoe UI, sans-serif";
    c.fillText(gpuName.toUpperCase(), x1 + 14, topY + 22);

    c.fillStyle = p.a1;
    c.font = "700 32px Consolas, monospace";
    c.fillText((gpuUtil != null ? gpuUtil + "%" : "--%") + "  " + (gpuTemp != null ? gpuTemp + "°C" : "--°"), x1 + 14, topY + 58);

    c.fillStyle = p.txt;
    c.font = "700 10px Consolas, monospace";
    var fanStr = g0 && g0.fan_pct != null ? ("FAN " + g0.fan_pct + "%") : "FAN --";
    var clkStr = g0 && g0.clock_mhz != null ? (g0.clock_mhz + " MHz") : "-- MHz";
    c.fillText((gpuPow != null ? gpuPow + "W / " + gpuLim + "W" : "--W") + "  ·  " + fanStr + "  ·  " + clkStr, x1 + 14, topY + 78);

    drawBar(c, x1 + 14, topY + 88, cardW - 28, 7, gpuPow != null ? (gpuPow / Math.max(1, gpuLim)) : 0, p.a1);
    drawSpark(c, x1 + 14, topY + 106, cardW - 28, 88, histGpuUtil, p.a1, p.dim);

    // ---- CARD 2: VRAM MONITOR ----
    var x2 = pad + cardW + gap;
    c.fillStyle = "rgba(14, 19, 30, 0.88)";
    c.fillRect(x2, topY, cardW, topH);
    c.strokeStyle = "rgba(255,255,255,0.12)";
    c.strokeRect(x2, topY, cardW, topH);

    var vCol = vramColor(vPct, p.a2);
    c.fillStyle = p.mut;
    c.font = "800 10.5px Segoe UI, sans-serif";
    c.fillText("VRAM ALLOCATION", x2 + 14, topY + 22);

    c.fillStyle = vCol;
    c.font = "700 32px Consolas, monospace";
    c.fillText(vUsed != null ? (vUsed.toFixed(1) + " / " + (vTot ? vTot.toFixed(0) : "?") + " GB") : "-- / -- GB", x2 + 14, topY + 58);

    c.fillStyle = p.txt;
    c.font = "700 10px Consolas, monospace";
    var memCtrl = g0 && g0.mem_util_pct != null ? ("MEM BUS " + g0.mem_util_pct + "%") : "MEM BUS --";
    c.fillText(vPct + "% FULL  ·  " + memCtrl, x2 + 14, topY + 78);

    drawBar(c, x2 + 14, topY + 88, cardW - 28, 7, vPct / 100, vCol);
    drawSpark(c, x2 + 14, topY + 106, cardW - 28, 88, histVramPct, vCol, "rgba(110,231,183,0.16)");

    // ---- CARD 3: LOCAL LLM ENGINES ----
    var x3 = pad + (cardW + gap) * 2;
    c.fillStyle = "rgba(14, 19, 30, 0.88)";
    c.fillRect(x3, topY, cardW, topH);
    c.strokeStyle = "rgba(255,255,255,0.12)";
    c.strokeRect(x3, topY, cardW, topH);

    c.fillStyle = p.mut;
    c.font = "800 10.5px Segoe UI, sans-serif";
    c.fillText("LOCAL AI RUNTIME STATUS", x3 + 14, topY + 22);

    var oll = d.ollama || {};
    var lcp = d.llama_cpp || {};
    var sh = d.sheldon || {};
    var rows = [
      {
        name: "OLLAMA (11434)",
        online: !!oll.online,
        meta: oll.online ? ((oll.running ? oll.running.length : 0) + " LOADED · " + (oll.installed_count || 0) + " AVAIL") : "OFFLINE"
      },
      {
        name: lcp.label || "LLAMA.CPP (8080)",
        online: !!lcp.online,
        meta: lcp.online ? ((lcp.models ? lcp.models.length : 0) + " MODEL(S) READY") : "OFFLINE"
      },
      {
        name: "SHELDON NODE",
        online: sh.online === true,
        meta: sh.online === true ? ((sh.models ? sh.models.length : 0) + " RUNNING") : (sh.online === false ? "ASLEEP" : "UNCONFIGURED")
      }
    ];
    for (var ri = 0; ri < rows.length; ri++) {
      var ry = topY + 42 + ri * 52;
      c.fillStyle = "rgba(0,0,0,0.38)";
      c.fillRect(x3 + 12, ry, cardW - 24, 42);
      c.fillStyle = rows[ri].online ? "#4ade80" : "#64748b";
      c.fillRect(x3 + 12, ry, 4, 42);
      c.fillStyle = p.txt;
      c.font = "800 11px Consolas, monospace";
      c.fillText(rows[ri].name, x3 + 24, ry + 17);
      c.fillStyle = rows[ri].online ? "#4ade80" : p.mut;
      c.font = "700 10px Consolas, monospace";
      c.fillText(rows[ri].meta, x3 + 24, ry + 33);
    }

    // ---- BOTTOM SPLIT ROW ----
    var botY = topY + topH + 14;
    var botH = h - botY - 16;
    var halfW = (w - pad * 2 - gap) / 2;

    // LEFT PANEL: LOADED / ACTIVE MODELS
    c.fillStyle = "rgba(10, 14, 24, 0.92)";
    c.fillRect(pad, botY, halfW, botH);
    c.strokeStyle = p.a1;
    c.lineWidth = 1.1;
    c.strokeRect(pad, botY, halfW, botH);

    c.fillStyle = p.a1;
    c.font = "800 11px Segoe UI, sans-serif";
    c.fillText("LOADED & ACTIVE MODELS", pad + 14, botY + 22);

    var inferActive = gpuUtil != null && gpuUtil >= 18;
    var pulseAlpha = inferActive ? (0.45 + 0.55 * (0.5 + 0.5 * Math.sin(t * 0.008))) : 0.35;
    c.textAlign = "right";
    c.fillStyle = inferActive ? ("rgba(74,222,128," + pulseAlpha.toFixed(2) + ")") : p.mut;
    c.font = "800 10px Consolas, monospace";
    c.fillText(inferActive ? "● INFERENCING" : "○ IDLE · TAP REFRESH", pad + halfW - 14, botY + 22);
    c.textAlign = "left";

    var allModels = []
      .concat(oll.running || [])
      .concat(lcp.models || [])
      .concat(sh.models || []);

    if (!allModels.length) {
      c.fillStyle = p.mut;
      c.font = "600 12px Consolas, monospace";
      c.fillText("No local LLM models currently loaded in VRAM.", pad + 14, botY + 58);
      c.font = "600 10.5px Segoe UI, sans-serif";
      c.fillText("Start Ollama (port 11434) or llama-server (port 8080) to monitor live models.", pad + 14, botY + 80);
    } else {
      for (var mi = 0; mi < Math.min(5, allModels.length); mi++) {
        var m = allModels[mi];
        var my = botY + 36 + mi * 38;
        c.fillStyle = "rgba(255,255,255,0.04)";
        c.fillRect(pad + 12, my, halfW - 24, 32);
        c.fillStyle = p.a2;
        c.font = "800 10px Consolas, monospace";
        c.fillText("[" + (m.source || "LLM") + "]", pad + 20, my + 20);
        c.fillStyle = p.txt;
        c.font = "700 12px Consolas, monospace";
        c.fillText(String(m.name || "").slice(0, 24), pad + 96, my + 20);
        c.textAlign = "right";
        c.fillStyle = p.a1;
        var mInfo = (m.vram_gb > 0 ? (m.vram_gb + " GB") : (m.quant || "ACTIVE")) + (m.params ? (" · " + m.params) : "");
        c.fillText(mInfo, pad + halfW - 20, my + 20);
        c.textAlign = "left";
      }
    }

    // RIGHT PANEL: GPU COMPUTE & AI AGENT PROCESSES
    var rx = pad + halfW + gap;
    c.fillStyle = "rgba(10, 14, 24, 0.92)";
    c.fillRect(rx, botY, halfW, botH);
    c.strokeStyle = "rgba(255,255,255,0.14)";
    c.strokeRect(rx, botY, halfW, botH);

    c.fillStyle = p.a2;
    c.font = "800 11px Segoe UI, sans-serif";
    c.fillText("GPU COMPUTE & AI AGENTS", rx + 14, botY + 22);

    var combined = [];
    var gProcs = d.gpu_procs || [];
    for (var gi = 0; gi < gProcs.length; gi++) {
      combined.push({ kind: "GPU", name: gProcs[gi].name, stat: gProcs[gi].vram_mb + " MB VRAM", col: p.a1 });
    }
    var aProcs = d.ai_procs || [];
    for (var ai = 0; ai < aProcs.length; ai++) {
      combined.push({ kind: "APP", name: aProcs[ai].name, stat: aProcs[ai].ram_mb + " MB RAM", col: p.a2 });
    }

    if (!combined.length) {
      c.fillStyle = p.mut;
      c.font = "600 12px Consolas, monospace";
      c.fillText("No active GPU compute or AI coding processes detected.", rx + 14, botY + 58);
    } else {
      for (var ci = 0; ci < Math.min(5, combined.length); ci++) {
        var item = combined[ci];
        var cy = botY + 36 + ci * 38;
        c.fillStyle = "rgba(255,255,255,0.04)";
        c.fillRect(rx + 12, cy, halfW - 24, 32);
        c.fillStyle = item.col;
        c.font = "800 10px Consolas, monospace";
        c.fillText(item.kind, rx + 20, cy + 20);
        c.fillStyle = p.txt;
        c.font = "700 12px Consolas, monospace";
        c.fillText(String(item.name || "").slice(0, 22), rx + 60, cy + 20);
        c.textAlign = "right";
        c.fillStyle = p.mut;
        c.fillText(item.stat, rx + halfW - 20, cy + 20);
        c.textAlign = "left";
      }
    }
  }

  if (window.LiveIdle && window.LiveIdle.registerScene) {
    window.LiveIdle.registerScene({
      id: "ai_telemetry",
      order: 60,
      tab: "06 AI / GPU",
      init: function (h) { host = h; },
      onEnter: function () { fetchAiTelemetry(true); },
      onTap: function () { tapPulse = 1.0; fetchAiTelemetry(true); },
      tick: tick
    });
  }
})();
