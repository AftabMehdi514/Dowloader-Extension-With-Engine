const enabledEl = document.getElementById("enabled");
const dot = document.getElementById("dot");
const statusLabel = document.getElementById("statusLabel");
const statusSub = document.getElementById("statusSub");
const jobsList = document.getElementById("jobsList");

function esc(s) {
  return String(s || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

async function loadJobs() {
  const res = await chrome.runtime.sendMessage({ type: "ACTIVE_JOBS" });
  // Show in-progress + failed; hide successful (crystal-clear active state)
  const jobs = (res?.jobs || []).filter((j) => j.status !== "done");
  if (!jobs.length) {
    jobsList.innerHTML = `<div class="sub">None active</div>`;
    return;
  }
  jobsList.innerHTML = jobs
    .slice(0, 10)
    .map((j) => {
      const pct = Math.min(100, Math.round(j.progress || 0));
      const meta = j.error || j.message || j.filename || "";
      return `<div class="job">
        <div class="job__title">${esc(j.title || "Video")}</div>
        <div class="job__meta">${esc(j.status)} · ${esc(meta)}</div>
        <div class="job__bar"><div class="job__fill" style="width:${pct}%"></div></div>
      </div>`;
    })
    .join("");
}

async function refresh() {
  const s = await chrome.runtime.sendMessage({ type: "GET_SETTINGS" });
  if (s?.settings) enabledEl.checked = !!s.settings.enabled;
  const h = await chrome.runtime.sendMessage({ type: "HEALTH" });
  if (h?.ok) {
    dot.className = "dot ok";
    statusLabel.textContent = "Engine online";
    statusSub.textContent = h.companion?.downloadsDir || "Downloads folder";
  } else {
    dot.className = "dot bad";
    statusLabel.textContent = "Engine offline";
    statusSub.textContent = "Run companion\\start.bat";
  }
  await loadJobs();
}

enabledEl.onchange = () =>
  chrome.runtime.sendMessage({ type: "SET_SETTINGS", settings: { enabled: enabledEl.checked } });
document.getElementById("btnRefresh").onclick = refresh;
document.getElementById("btnFolder").onclick = () =>
  chrome.runtime.sendMessage({ type: "OPEN_DOWNLOADS_FOLDER" });
document.getElementById("btnOptions").onclick = () =>
  chrome.runtime.sendMessage({ type: "OPEN_OPTIONS" });
refresh();
setInterval(() => {
  loadJobs();
  refresh();
}, 2000);
