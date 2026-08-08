const enabled = document.getElementById("enabled");
const showFloatingButton = document.getElementById("showFloatingButton");
const autoMaxHeight = document.getElementById("autoMaxHeight");
const msg = document.getElementById("msg");
const queueList = document.getElementById("queueList");
const jobsList = document.getElementById("jobsList");
const engineState = document.getElementById("engineState");

function esc(s) {
  return String(s || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

async function load() {
  const res = await chrome.runtime.sendMessage({ type: "GET_SETTINGS" });
  const s = res?.settings || {};
  enabled.checked = s.enabled !== false;
  showFloatingButton.checked = s.showFloatingButton !== false;
  autoMaxHeight.value = String(s.autoMaxHeight ?? 1080);
  await Promise.all([refreshQueue(), refreshJobs(), refreshEngine()]);
}

async function refreshEngine() {
  const h = await chrome.runtime.sendMessage({ type: "HEALTH" });
  if (h?.ok) {
    const c = h.companion || {};
    engineState.className = "engine-state ok";
    engineState.innerHTML = `Engine online · v${esc(c.version || "?")} · yt-dlp ${esc(
      c.ytDlp || "?"
    )} · ffmpeg ${c.ffmpeg ? "yes" : "NO"}<br>Downloads: ${esc(c.downloadsDir || "")}<br>Cache: ${esc(
      c.cacheDir || ""
    )}`;
  } else {
    engineState.className = "engine-state bad";
    engineState.textContent =
      h?.error || "Engine offline — run browser-extension\\companion\\start.bat and keep it open.";
  }
}

async function refreshJobs() {
  const res = await chrome.runtime.sendMessage({ type: "ACTIVE_JOBS" });
  const jobs = (res?.jobs || []).filter((j) => j.status !== "done");
  if (!jobs.length) {
    jobsList.innerHTML = `<div class="empty">No active or failed downloads.</div>`;
    return;
  }
  jobsList.innerHTML = jobs
    .map((j) => {
      const pct = Math.min(100, Math.round(j.progress || 0));
      const err = j.error || (j.status === "error" ? j.message : "");
      return `<div class="queue-item job-item">
        <div class="queue-item__meta">
          <div class="queue-item__title">${esc(j.title || "Video")}</div>
          <div class="queue-item__sub">${esc(j.message || j.filename || "")}</div>
          ${err ? `<div class="queue-item__err">${esc(err)}</div>` : ""}
          <div class="job-bar"><div class="job-fill" style="width:${pct}%"></div></div>
        </div>
        <span class="badge ${esc(j.status || "queued")}">${esc(j.status)}</span>
      </div>`;
    })
    .join("");
}

async function refreshQueue() {
  const res = await chrome.runtime.sendMessage({ type: "QUEUE_LIST" });
  const queue = (res?.queue || []).filter((q) => q.status !== "done");
  if (!queue.length) {
    queueList.innerHTML = `<div class="empty">Queue empty.</div>`;
    return;
  }
  queueList.innerHTML = queue
    .map((item) => {
      const can = item.status === "queued" || item.status === "error";
      const formats = item.formats || [];
      const fmtStatus = item.formatsStatus || "loading";
      let formatsHtml = "";
      if (fmtStatus === "loading") {
        formatsHtml = `<div class="fmt-status">Fetching formats…</div>`;
      } else if (fmtStatus === "error") {
        formatsHtml = `<div class="fmt-status err">${esc(item.formatsError || "Format fetch failed")}</div>`;
      } else if (!formats.length) {
        formatsHtml = `<div class="fmt-status">No formats yet — use Auto quality.</div>`;
      } else {
        formatsHtml = `<div class="fmt-list">
          ${formats
            .map(
              (f) => `<label class="fmt-row">
              <input type="checkbox" data-format="${esc(f.formatId)}" ${can ? "" : "disabled"} />
              <span>${esc(f.label || f.formatId)}</span>
              <em>${esc(f.filesizeText || "—")}</em>
            </label>`
            )
            .join("")}
        </div>`;
      }
      return `<div class="queue-item queue-item--block" data-id="${item.id}">
        <div class="queue-item__top">
          <div class="queue-item__meta">
            <div class="queue-item__title">${esc(item.title)}</div>
            <div class="queue-item__sub">${esc(item.url)}</div>
            ${item.error ? `<div class="queue-item__err">${esc(item.error)}</div>` : ""}
          </div>
          <span class="badge ${item.status || "queued"}">${esc(item.status)}</span>
        </div>
        ${formatsHtml}
        <div class="queue-item__actions">
          <button type="button" data-act="selected" ${can ? "" : "disabled"}>Download selected</button>
          <button type="button" data-act="auto" ${can ? "" : "disabled"}>Auto</button>
          <button type="button" data-act="remove" class="ghost">Remove</button>
        </div>
      </div>`;
    })
    .join("");
}

document.getElementById("save").onclick = async () => {
  const v = autoMaxHeight.value;
  await chrome.runtime.sendMessage({
    type: "SET_SETTINGS",
    settings: {
      enabled: enabled.checked,
      showFloatingButton: showFloatingButton.checked,
      autoMaxHeight: v === "best" ? "best" : Number(v),
    },
  });
  msg.textContent = "Saved";
  setTimeout(() => (msg.textContent = ""), 1200);
};
document.getElementById("openDownloads").onclick = () =>
  chrome.runtime.sendMessage({ type: "OPEN_DOWNLOADS_FOLDER" });
document.getElementById("refreshQueue").onclick = refreshQueue;
document.getElementById("refreshJobs").onclick = refreshJobs;
document.getElementById("clearDone").onclick = async () => {
  await chrome.runtime.sendMessage({ type: "QUEUE_CLEAR_DONE" });
  // Also drop errored queue rows on clear
  const res = await chrome.runtime.sendMessage({ type: "QUEUE_LIST" });
  for (const item of res?.queue || []) {
    if (item.status === "error" || item.status === "done") {
      await chrome.runtime.sendMessage({ type: "QUEUE_REMOVE", id: item.id });
    }
  }
  await refreshQueue();
};
queueList.onclick = async (e) => {
  const btn = e.target.closest("button[data-act]");
  if (!btn) return;
  const root = btn.closest(".queue-item");
  const id = root?.getAttribute("data-id");
  if (!id) return;
  if (btn.dataset.act === "remove") {
    await chrome.runtime.sendMessage({ type: "QUEUE_REMOVE", id });
  }
  if (btn.dataset.act === "auto") {
    btn.disabled = true;
    const r = await chrome.runtime.sendMessage({ type: "QUEUE_DOWNLOAD", id, mode: "auto", formatId: "auto" });
    if (!r?.ok) alert(r?.error || "Download failed to start");
  }
  if (btn.dataset.act === "selected") {
    const ids = [...root.querySelectorAll("input[data-format]:checked")].map((el) =>
      el.getAttribute("data-format")
    );
    if (!ids.length) {
      alert("Select at least one format, or use Auto.");
      return;
    }
    btn.disabled = true;
    const r = await chrome.runtime.sendMessage({
      type: "QUEUE_DOWNLOAD",
      id,
      mode: "multi",
      formatId: ids[0],
      formatIds: ids,
    });
    if (!r?.ok) alert(r?.error || "Download failed to start");
  }
  await refreshQueue();
  await refreshJobs();
};

load();
setInterval(() => {
  refreshQueue();
  refreshJobs();
  refreshEngine();
}, 2500);
