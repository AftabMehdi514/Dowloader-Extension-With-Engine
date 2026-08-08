/** DownloaderApp — non-blocking engine bridge (async info + background downloads) */

const ENGINE = "http://127.0.0.1:17865";
const DEFAULTS = {
  enabled: true,
  showFloatingButton: true,
  companionUrl: ENGINE,
  autoMaxHeight: 1080, // 1080 | 720 | 480 | "best"
};

async function settings() {
  return { ...DEFAULTS, ...(await chrome.storage.sync.get(DEFAULTS)) };
}

async function engine(path, options = {}, timeoutMs = 15000) {
  const s = await settings();
  const base = (s.companionUrl || ENGINE).replace(/\/$/, "");
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(base + path, {
      ...options,
      signal: ctrl.signal,
      headers: { "Content-Type": "application/json", ...(options.headers || {}) },
    });
    const data = await res.json().catch(() => ({}));
    // Job payloads include status (loading|done|error|downloading). Never treat those as transport failures.
    if (!res.ok) {
      throw new Error(data.error || data.message || `Engine error ${res.status}`);
    }
    if (data.ok === false && !data.status) {
      throw new Error(data.error || data.message || `Engine error ${res.status}`);
    }
    return data;
  } catch (e) {
    if (e.name === "AbortError") throw new Error("Engine timed out");
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

async function exportCookies(pageUrl) {
  try {
    const u = new URL(pageUrl);
    const root = u.hostname.replace(/^www\./, "").replace(/^m\./, "");
    const domains = [root, u.hostname];
    if (root.includes("facebook") || root.includes("fb.")) {
      domains.push("facebook.com", "www.facebook.com");
    }
    if (root.includes("youtube") || root === "youtu.be") {
      domains.push("youtube.com");
    }
    if (root.includes("instagram")) domains.push("instagram.com");
    const map = new Map();
    for (const d of [...new Set(domains)]) {
      const list = await chrome.cookies.getAll({ domain: d.replace(/^\./, "") }).catch(() => []);
      for (const c of list) map.set(`${c.domain}|${c.path}|${c.name}`, c);
    }
    if (!map.size) return null;
    const lines = ["# Netscape HTTP Cookie File"];
    for (const c of map.values()) {
      const domain = c.domain.startsWith(".") ? c.domain : c.domain;
      lines.push(
        [
          domain,
          domain.startsWith(".") ? "TRUE" : "FALSE",
          c.path || "/",
          c.secure ? "TRUE" : "FALSE",
          c.expirationDate ? Math.floor(c.expirationDate) : 0,
          c.name,
          c.value,
        ].join("\t")
      );
    }
    return lines.join("\n");
  } catch (_) {
    return null;
  }
}

async function notify(title, message) {
  try {
    await chrome.notifications.create(`da-${Date.now()}`, {
      type: "basic",
      iconUrl: "icons/icon128.png",
      title,
      message: String(message || "").slice(0, 220),
    });
  } catch (_) {}
}

async function badge() {
  const { activeJobs = [] } = await chrome.storage.local.get({ activeJobs: [] });
  const n = activeJobs.filter((j) => j.status === "downloading" || j.status === "queued").length;
  try {
    await chrome.action.setBadgeBackgroundColor({ color: "#065fd4" });
    await chrome.action.setBadgeText({ text: n ? String(n) : "" });
  } catch (_) {}
}

async function upsertJob(job) {
  const { activeJobs = [] } = await chrome.storage.local.get({ activeJobs: [] });
  const i = activeJobs.findIndex((j) => j.id === job.id);
  if (i >= 0) activeJobs[i] = { ...activeJobs[i], ...job };
  else activeJobs.unshift(job);
  await chrome.storage.local.set({ activeJobs: activeJobs.slice(0, 30) });
  await badge();
}

async function pollOneJob(jobId, title) {
  try {
    const st = await engine(`/job/${jobId}`, {}, 10000);
    const prev = ((await chrome.storage.local.get({ activeJobs: [] })).activeJobs || []).find(
      (j) => j.id === jobId
    );
    await upsertJob({
      id: jobId,
      title: title || st.title || prev?.title || "Video",
      status: st.status,
      progress: st.progress || 0,
      message: st.message,
      filename: st.filename,
      path: st.path,
      filesizeText: st.filesizeText,
      error: st.status === "error" ? st.message || st.error : null,
      updatedAt: Date.now(),
    });
    if (st.status === "done" && prev?.status !== "done") {
      await notify("Download complete", st.filename || title || "Saved to Downloads");
    } else if (st.status === "error" && prev?.status !== "error") {
      await notify("Download failed", st.message || st.error || "Error");
    }
    return st.status;
  } catch (e) {
    await upsertJob({
      id: jobId,
      title: title || "Video",
      status: "downloading",
      message: `Waiting for engine… (${e.message || e})`,
      error: null,
      updatedAt: Date.now(),
    });
    return null;
  }
}

async function watchDownload(jobId, title) {
  await upsertJob({
    id: jobId,
    title: title || "Video",
    status: "downloading",
    progress: 0,
    message: "Starting…",
  });
  try {
    await chrome.alarms.create("da-poll-jobs", { periodInMinutes: 0.5 });
  } catch (_) {}
  for (let i = 0; i < 900; i++) {
    await new Promise((r) => setTimeout(r, 1000));
    const status = await pollOneJob(jobId, title);
    if (status === "done" || status === "error") return;
  }
}

async function pollActiveJobs() {
  const { activeJobs = [] } = await chrome.storage.local.get({ activeJobs: [] });
  const open = activeJobs.filter((j) => j.status === "downloading" || j.status === "queued");
  for (const j of open) await pollOneJob(j.id, j.title);
  if (!open.length) {
    try {
      await chrome.alarms.clear("da-poll-jobs");
    } catch (_) {}
  }
}

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === "da-poll-jobs") pollActiveJobs();
});

async function getQueue() {
  const { queue = [] } = await chrome.storage.local.get({ queue: [] });
  return queue;
}
async function setQueue(q) {
  await chrome.storage.local.set({ queue: q });
}

async function ensureInjected(tabId) {
  try {
    await chrome.scripting.insertCSS({ target: { tabId }, files: ["content/panel.css"] });
  } catch (_) {}
  try {
    await chrome.scripting.executeScript({ target: { tabId }, files: ["content/inject.js"] });
  } catch (_) {}
}

async function injectAllHttpTabs() {
  const tabs = await chrome.tabs.query({ url: ["http://*/*", "https://*/*"] });
  for (const t of tabs) if (t.id != null) await ensureInjected(t.id);
}

chrome.runtime.onInstalled.addListener(() => {
  chrome.storage.sync.get(DEFAULTS).then((c) => chrome.storage.sync.set({ ...DEFAULTS, ...c }));
  injectAllHttpTabs();
});
chrome.runtime.onStartup.addListener(() => injectAllHttpTabs());

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (changeInfo.status === "complete" && tab.url && /^https?:/i.test(tab.url)) {
    ensureInjected(tabId);
  }
  if (changeInfo.url && /^https?:/i.test(changeInfo.url)) ensureInjected(tabId);
});

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  (async () => {
    try {
      if (msg.type === "GET_SETTINGS") {
        sendResponse({ ok: true, settings: await settings() });
        return;
      }
      if (msg.type === "SET_SETTINGS") {
        await chrome.storage.sync.set(msg.settings || {});
        sendResponse({ ok: true, settings: await settings() });
        return;
      }
      if (msg.type === "HEALTH") {
        try {
          const h = await engine("/health", {}, 4000);
          sendResponse({ ok: true, companion: h });
        } catch (_) {
          sendResponse({
            ok: false,
            error: "Engine offline. Run companion\\start.bat and keep it open.",
          });
        }
        return;
      }

      // Non-blocking format fetch
      if (msg.type === "INFO_START") {
        const cookies = await exportCookies(msg.url);
        const start = await engine(
          "/info/start",
          { method: "POST", body: JSON.stringify({ url: msg.url, cookies }) },
          10000
        );
        sendResponse({ ok: true, infoJobId: start.infoJobId });
        return;
      }
      if (msg.type === "INFO_STATUS") {
        const st = await engine(`/info-job/${msg.infoJobId}`, {}, 8000);
        sendResponse(st);
        return;
      }

      if (msg.type === "START_DOWNLOAD") {
        const s = await settings();
        const cookies = await exportCookies(msg.url);
        const maxHeight = msg.maxHeight ?? s.autoMaxHeight ?? 1080;
        const start = await engine(
          "/download",
          {
            method: "POST",
            body: JSON.stringify({
              url: msg.url,
              formatId: msg.formatId,
              formatIds: msg.formatIds || undefined,
              mode: msg.mode || "auto",
              maxHeight,
              title: msg.title,
              cookies,
            }),
          },
          15000
        );
        if (!start?.jobId) {
          sendResponse({ ok: false, error: start?.error || "Engine did not return a job id" });
          return;
        }
        watchDownload(start.jobId, msg.title);
        sendResponse({ ok: true, jobId: start.jobId, formatId: start.formatId });
        return;
      }

      if (msg.type === "JOB_STATUS") {
        const st = await engine(`/job/${msg.jobId}`, {}, 8000);
        sendResponse(st);
        return;
      }
      if (msg.type === "ACTIVE_JOBS") {
        const { activeJobs = [] } = await chrome.storage.local.get({ activeJobs: [] });
        sendResponse({ ok: true, jobs: activeJobs });
        return;
      }

      if (msg.type === "OPEN_DOWNLOADS_FOLDER" || msg.type === "SHOW_DOWNLOAD") {
        try {
          await engine("/open-folder", { method: "POST", body: "{}" }, 5000);
        } catch (_) {
          try {
            await chrome.downloads.showDefaultFolder();
          } catch (_) {
            chrome.tabs.create({ url: "chrome://downloads" });
          }
        }
        sendResponse({ ok: true });
        return;
      }

      if (msg.type === "QUEUE_ADD") {
        const queue = await getQueue();
        const item = {
          id: `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
          url: msg.url,
          title: msg.title || msg.url,
          addedAt: Date.now(),
          status: "queued",
          formats: [],
          formatsStatus: "loading",
          formatsError: null,
        };
        const next = queue.filter((q) => !(q.url === item.url && q.status === "queued"));
        next.unshift(item);
        await setQueue(next);
        // Prefetch formats so Options can show them without hanging UI
        (async () => {
          try {
            const cookies = await exportCookies(item.url);
            const start = await engine(
              "/info/start",
              { method: "POST", body: JSON.stringify({ url: item.url, cookies }) },
              10000
            );
            const infoJobId = start.infoJobId;
            for (let i = 0; i < 120; i++) {
              await new Promise((r) => setTimeout(r, 800));
              const st = await engine(`/info-job/${infoJobId}`, {}, 8000);
              const q = await getQueue();
              const row = q.find((x) => x.id === item.id);
              if (!row) return;
              if (st.status === "done") {
                row.formats = st.formats || [];
                row.formatsStatus = "done";
                row.title = st.title || row.title;
                row.formatsError = null;
                await setQueue(q);
                return;
              }
              if (st.status === "error") {
                row.formatsStatus = "error";
                row.formatsError = st.error || st.message || "Format fetch failed";
                await setQueue(q);
                return;
              }
              row.formatsStatus = "loading";
              await setQueue(q);
            }
            const q = await getQueue();
            const row = q.find((x) => x.id === item.id);
            if (row && row.formatsStatus === "loading") {
              row.formatsStatus = "error";
              row.formatsError = "Format list timed out";
              await setQueue(q);
            }
          } catch (e) {
            const q = await getQueue();
            const row = q.find((x) => x.id === item.id);
            if (row) {
              row.formatsStatus = "error";
              row.formatsError = e.message || String(e);
              await setQueue(q);
            }
          }
        })();
        sendResponse({ ok: true, queue: next });
        return;
      }
      if (msg.type === "QUEUE_LIST") {
        sendResponse({ ok: true, queue: await getQueue() });
        return;
      }
      if (msg.type === "QUEUE_REMOVE") {
        await setQueue((await getQueue()).filter((q) => q.id !== msg.id));
        sendResponse({ ok: true, queue: await getQueue() });
        return;
      }
      if (msg.type === "QUEUE_CLEAR_DONE") {
        await setQueue((await getQueue()).filter((q) => q.status === "queued"));
        sendResponse({ ok: true, queue: await getQueue() });
        return;
      }
      if (msg.type === "QUEUE_DOWNLOAD") {
        const queue = await getQueue();
        const item = queue.find((q) => q.id === msg.id);
        if (!item) {
          sendResponse({ ok: false, error: "Not found" });
          return;
        }
        item.status = "downloading";
        item.error = null;
        await setQueue(queue);
        const s = await settings();
        const cookies = await exportCookies(item.url);
        const formatIds = msg.formatIds || item.selectedFormatIds || undefined;
        const formatId = msg.formatId || (formatIds && formatIds[0]) || "auto";
        const mode = msg.mode || (formatIds?.length ? "multi" : "auto");
        const start = await engine(
          "/download",
          {
            method: "POST",
            body: JSON.stringify({
              url: item.url,
              mode,
              formatId,
              formatIds,
              maxHeight: s.autoMaxHeight,
              title: item.title,
              cookies,
            }),
          },
          15000
        );
        if (!start?.jobId) {
          item.status = "error";
          item.error = start?.error || "Engine did not start download";
          await setQueue(queue);
          sendResponse({ ok: false, error: item.error });
          return;
        }
        watchDownload(start.jobId, item.title).then(async () => {
          const q = await getQueue();
          const row = q.find((x) => x.id === item.id);
          if (!row) return;
          const { activeJobs = [] } = await chrome.storage.local.get({ activeJobs: [] });
          const j = activeJobs.find((x) => x.id === start.jobId);
          if (j?.status === "done") {
            // Remove completed queue items (per requirements)
            await setQueue(q.filter((x) => x.id !== item.id));
            return;
          }
          row.status = j?.status === "error" ? "error" : "error";
          row.filename = j?.filename;
          row.error = j?.error || j?.message || "Download failed";
          await setQueue(q);
        });
        sendResponse({ ok: true, jobId: start.jobId });
        return;
      }
      if (msg.type === "OPEN_OPTIONS") {
        chrome.runtime.openOptionsPage();
        sendResponse({ ok: true });
        return;
      }
      sendResponse({ ok: false, error: "Unknown" });
    } catch (e) {
      sendResponse({ ok: false, error: e.message || String(e) });
    }
  })();
  return true;
});
