const api = typeof browser !== "undefined" ? browser : chrome;
const ENDPOINT = "http://127.0.0.1:8765/api/yt/handoff";

async function postHandoff(payload) {
  const resp = await fetch(ENDPOINT, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok || !data.ok) {
    throw new Error(data.detail || `HTTP ${resp.status}`);
  }
  return data;
}

api.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!msg || msg.type !== "SHIELD_HANDOFF") return false;
  postHandoff({
    url: msg.url,
    t: msg.t || 0,
    title: msg.title || "",
  })
    .then((data) => sendResponse({ ok: true, session: data.session, notified: data.notified }))
    .catch((err) => sendResponse({ ok: false, error: String(err.message || err) }));
  return true;
});

api.action.onClicked.addListener((tab) => {
  if (!tab || !tab.id) return;
  const url = tab.url || "";
  if (url.includes("youtube.com/watch") || url.includes("youtube.com/shorts") || url.includes("youtube.com/live")) {
    api.tabs.sendMessage(tab.id, { type: "TRIGGER_HANDOFF" }).catch(() => {
      // Fallback if content script wasn't loaded on an older open tab
      postHandoff({ url, t: 0, title: (tab.title || "").replace(/\s*-\s*YouTube$/, "") }).catch(() => {});
    });
  } else if (url.includes("youtu.be/")) {
    postHandoff({ url, t: 0, title: tab.title || "" }).catch(() => {});
  }
});
