(function () {
  "use strict";
  const api = typeof browser !== "undefined" ? browser : chrome;
  const BTN_ID = "shieldDeckPipBtn";
  let busy = false;

  function fmtTime(sec) {
    const s = Math.max(0, Math.floor(sec || 0));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const r = s % 60;
    const rs = (r < 10 ? "0" : "") + r;
    return h > 0 ? `${h}:${m < 10 ? "0" : ""}${m}:${rs}` : `${m}:${rs}`;
  }

  function showToast(text, isError) {
    let el = document.getElementById("shieldDeckToast");
    if (!el) {
      el = document.createElement("div");
      el.id = "shieldDeckToast";
      Object.assign(el.style, {
        position: "fixed",
        right: "24px",
        bottom: "24px",
        zIndex: "2147483647",
        padding: "10px 16px",
        borderRadius: "10px",
        fontFamily: "Segoe UI, system-ui, sans-serif",
        fontSize: "13px",
        fontWeight: "700",
        color: "#fff",
        background: "rgba(10, 14, 22, 0.94)",
        border: "1px solid #ff8c2e",
        boxShadow: "0 8px 28px rgba(0,0,0,0.65)",
        transition: "opacity 0.25s ease",
        pointerEvents: "none",
      });
      document.body.appendChild(el);
    }
    el.style.borderColor = isError ? "#ff453a" : "#ff8c2e";
    el.textContent = text;
    el.style.opacity = "1";
    clearTimeout(el._timer);
    el._timer = setTimeout(() => {
      el.style.opacity = "0";
    }, 2800);
  }

  function sendCurrentVideo() {
    if (busy) return;
    const video = document.querySelector("video.html5-main-video") || document.querySelector("video");
    const url = window.location.href;
    if (!url.includes("youtube.com/watch") && !url.includes("youtube.com/shorts") && !url.includes("youtube.com/live")) {
      showToast("Open a YouTube video first", true);
      return;
    }
    const curTime = video && isFinite(video.currentTime) ? Math.floor(video.currentTime) : 0;
    const wasPlaying = video && !video.paused;
    if (video) video.pause();

    const title = (document.title || "").replace(/\s*-\s*YouTube$/, "").trim();
    busy = true;
    showToast(`Sending to Shield Tablet @ ${fmtTime(curTime)}...`, false);

    api.runtime.sendMessage(
      { type: "SHIELD_HANDOFF", url, t: curTime, title },
      (res) => {
        busy = false;
        const runtimeErr = api.runtime.lastError;
        if (runtimeErr || !res || !res.ok) {
          if (video && wasPlaying) video.play().catch(() => {});
          const msg = (res && res.error) || (runtimeErr && runtimeErr.message) || "Shield Deck server not reachable";
          showToast(`Shield Deck error: ${msg}`, true);
          return;
        }
        showToast(`▶ Playing on Shield Tablet @ ${fmtTime(curTime)}`, false);
      }
    );
  }

  function injectPlayerButton() {
    if (document.getElementById(BTN_ID)) return;
    const controls = document.querySelector(".ytp-right-controls");
    if (!controls) return;

    const btn = document.createElement("button");
    btn.id = BTN_ID;
    btn.className = "ytp-button";
    btn.title = "Send to Shield Tablet (Alt+Shift+S)";
    btn.setAttribute("aria-label", "Send to Shield Tablet");
    btn.style.display = "inline-flex";
    btn.style.alignItems = "center";
    btn.style.justifyContent = "center";
    btn.innerHTML =
      '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
      '<rect x="2" y="4" width="20" height="14" rx="2" stroke="#ff9d47"></rect>' +
      '<path d="M8 21h8" stroke="#ff9d47"></path>' +
      '<path d="M12 8v5m0 0-2.5-2.5M12 13l2.5-2.5" stroke="#ffffff"></path>' +
      "</svg>";
    btn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      sendCurrentVideo();
    });

    const pipBtn = controls.querySelector(".ytp-pip-button") || controls.querySelector(".ytp-miniplayer-button");
    if (pipBtn && pipBtn.parentNode === controls) {
      controls.insertBefore(btn, pipBtn);
    } else {
      controls.insertBefore(btn, controls.firstChild);
    }
  }

  api.runtime.onMessage.addListener((msg) => {
    if (msg && msg.type === "TRIGGER_HANDOFF") {
      sendCurrentVideo();
    }
  });

  injectPlayerButton();
  window.addEventListener("yt-navigate-finish", () => setTimeout(injectPlayerButton, 300));
  const obs = new MutationObserver(() => {
    if (!document.getElementById(BTN_ID) && document.querySelector(".ytp-right-controls")) {
      injectPlayerButton();
    }
  });
  obs.observe(document.documentElement, { childList: true, subtree: true });
})();
