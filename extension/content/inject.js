(() => {
  if (window.__daInjected) {
    try {
      window.__daSyncUi?.();
    } catch (_) {}
    return;
  }
  window.__daInjected = true;

  const host = location.hostname;
  const IS_YT = /(^|\.)youtube\.com$|(^|\.)youtu\.be$|(^|\.)youtube-nocookie\.com$/.test(host);
  const IS_FB = /(^|\.)facebook\.com$|(^|\.)fb\.watch$|(^|\.)fb\.com$/.test(host);
  const IS_IG = /(^|\.)instagram\.com$/.test(host);
  const IS_TT = /(^|\.)tiktok\.com$/.test(host);
  const IS_TW = /(^|\.)twitter\.com$|(^|\.)x\.com$/.test(host);

  const ICONS = {
    dl: `<svg viewBox="0 0 24 24" fill="currentColor"><path d="M5 20h14v-2H5v2zm7-18L5.33 9h3.84v6h5.66V9h3.84L12 2z"/></svg>`,
    more: `<svg viewBox="0 0 24 24" fill="currentColor"><path d="M6 10a2 2 0 110 4 2 2 0 010-4zm6 0a2 2 0 110 4 2 2 0 010-4zm6 0a2 2 0 110 4 2 2 0 010-4z"/></svg>`,
    gear: `<svg viewBox="0 0 24 24" fill="currentColor"><path d="M19.14 12.94c.04-.31.06-.63.06-.94s-.02-.63-.06-.94l2.03-1.58a.5.5 0 00.12-.64l-1.92-3.32a.5.5 0 00-.6-.22l-2.39.96a7.03 7.03 0 00-1.62-.94l-.36-2.54A.5.5 0 0013.9 2h-3.8a.5.5 0 00-.49.42l-.36 2.54c-.59.24-1.13.55-1.62.94l-2.39-.96a.5.5 0 00-.6.22L2.72 8.48a.5.5 0 00.12.64l2.03 1.58c-.04.31-.06.63-.06.94s.02.63.06.94L2.84 14.5a.5.5 0 00-.12.64l1.92 3.32c.13.22.39.3.6.22l2.39-.96c.5.39 1.03.7 1.62.94l.36 2.54c.05.24.25.42.49.42h3.8c.24 0 .44-.18.49-.42l.36-2.54c.59-.24 1.13-.55 1.62-.94l2.39.96c.22.08.47 0 .6-.22l1.92-3.32a.5.5 0 00-.12-.64l-2.03-1.58zM12 15.5A3.5 3.5 0 1112 8a3.5 3.5 0 010 7.5z"/></svg>`,
    folder: `<svg viewBox="0 0 24 24" fill="currentColor"><path d="M10 4H4c-1.1 0-2 .9-2 2v12c0 1.1.9 2 2 2h16c1.1 0 2-.9 2-2V8c0-1.1-.9-2-2-2h-8l-2-2z"/></svg>`,
  };

  let settings = { enabled: true, showFloatingButton: true, autoMaxHeight: 1080 };
  let panelOpen = false;
  let pageUrl = null;
  let info = null;
  let pollTimer = null;
  let infoPoll = null;
  // Session-only: hide floating button until page reload
  let floatDismissed = false;

  const send = (type, payload = {}) =>
    new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage({ type, ...payload }, (res) => {
          if (chrome.runtime.lastError) {
            resolve({ ok: false, error: chrome.runtime.lastError.message });
            return;
          }
          resolve(res || { ok: false, error: "No response" });
        });
      } catch (e) {
        resolve({ ok: false, error: String(e) });
      }
    });

  const esc = (s) =>
    String(s ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");

  function detectUrl() {
    const href = location.href.split("#")[0];
    if (IS_YT) {
      try {
        const id = new URL(location.href).searchParams.get("v");
        if (id) return `https://www.youtube.com/watch?v=${id}`;
      } catch (_) {}
      const sh = location.pathname.match(/\/shorts\/([^/?#]+)/);
      if (sh) return `https://www.youtube.com/shorts/${sh[1]}`;
      if (/youtu\.be/i.test(host)) {
        const id = location.pathname.replace(/^\//, "").split("/")[0];
        if (id) return `https://www.youtube.com/watch?v=${id}`;
      }
    }
    if (IS_FB) {
      const reel = href.match(/(\/reel\/[^/?#]+)/i);
      if (reel) return `https://www.facebook.com${reel[1]}`;
      const v = href.match(/[?&]v=(\d+)/);
      if (v) return `https://www.facebook.com/watch/?v=${v[1]}`;
      return href.split("?")[0];
    }
    if (IS_IG || IS_TT || IS_TW) return href;
    if (document.querySelector("video")) return href;
    return null;
  }

  function root() {
    let el = document.getElementById("da-root");
    if (!el) {
      el = document.createElement("div");
      el.id = "da-root";
      document.documentElement.appendChild(el);
    }
    return el;
  }

  function toast(text) {
    document.getElementById("da-bg-toast")?.remove();
    const el = document.createElement("div");
    el.id = "da-bg-toast";
    el.className = "da-bg-toast";
    el.textContent = text;
    root().appendChild(el);
    setTimeout(() => el.remove(), 4200);
  }

  function closePanel() {
    panelOpen = false;
    document.querySelectorAll(".da-panel-wrap").forEach((n) => n.remove());
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
    if (infoPoll) {
      clearInterval(infoPoll);
      infoPoll = null;
    }
  }

  function earlyHtml() {
    const q =
      settings.autoMaxHeight === "best" || settings.autoMaxHeight === "max"
        ? "Best"
        : `${settings.autoMaxHeight || 1080}p`;
    return `<div class="da-early">
      <button type="button" class="da-early__btn da-early__btn--primary" data-da="auto">Auto Download (${esc(q)})</button>
      <button type="button" class="da-early__btn" data-da="queue">Put in Queue</button>
    </div>`;
  }

  function panelHtml(inner) {
    return `<div class="da-panel" role="dialog" aria-label="Download this video">
      <div class="da-panel__header">Download this video</div>
      ${inner}
      <div class="da-divider"></div>
      <div class="da-secondary">
        <button type="button" class="da-link da-link--muted" data-da="folder">${ICONS.folder} Open download folder</button>
      </div>
      <div class="da-footer">
        <button type="button" class="da-footer__btn" data-da="more">${ICONS.more}<span>More</span></button>
        <button type="button" class="da-footer__btn" data-da="folder">${ICONS.folder}<span>Folder</span></button>
        <button type="button" class="da-footer__btn" data-da="options">${ICONS.gear}<span>Options</span></button>
      </div>
    </div>`;
  }

  async function startAutoBackground() {
    const title = info?.title || document.title;
    const qLabel =
      settings.autoMaxHeight === "best" || settings.autoMaxHeight === "max"
        ? "best"
        : `${settings.autoMaxHeight || 1080}p`;
    // Dismiss UI immediately — fetch formats + download continue in the engine/service worker
    closePanel();
    toast(`Auto (${qLabel}): starting in background…`);
    const res = await send("START_DOWNLOAD", {
      url: pageUrl,
      title,
      mode: IS_FB ? "best" : "auto",
      formatId: "auto",
      maxHeight: settings.autoMaxHeight,
    });
    if (!res?.ok) {
      toast(res?.error || "Engine offline — run companion\\start.bat");
      return;
    }
    toast(`Auto download running (${qLabel}). Check Downloads folder when done.`);
  }

  function selectedFormatIds(wrap) {
    return [...wrap.querySelectorAll(".da-row.is-selected")].map((el) => el.getAttribute("data-format")).filter(Boolean);
  }

  function bind(wrap) {
    wrap.onclick = async (e) => {
      const btn = e.target.closest("[data-da]");
      if (!btn) return;
      const a = btn.getAttribute("data-da");
      if (a === "options" || a === "more") return void send("OPEN_OPTIONS");
      if (a === "folder") {
        send("OPEN_DOWNLOADS_FOLDER");
        toast("Opening Downloads folder…");
        return;
      }
      if (a === "queue") {
        const res = await send("QUEUE_ADD", {
          url: pageUrl,
          title: info?.title || document.title,
        });
        closePanel();
        toast(res?.ok ? "Queued — open Options to pick formats" : res?.error || "Queue failed");
        return;
      }
      if (a === "auto") {
        await startAutoBackground();
        return;
      }
      if (a === "dl-selected") {
        const ids = selectedFormatIds(wrap);
        if (!ids.length) {
          toast("Select one or more formats first");
          return;
        }
        await startFormatDownload(wrap, {
          mode: "multi",
          formatId: ids[0],
          formatIds: ids,
        });
        return;
      }
      if (a === "fmt") {
        // Toggle multi-select; single click still can download via Download selected
        btn.classList.toggle("is-selected");
        const bar = wrap.querySelector("[data-da-selected-bar]");
        const n = selectedFormatIds(wrap).length;
        if (bar) {
          bar.hidden = n === 0;
          const lab = bar.querySelector("[data-da-count]");
          if (lab) lab.textContent = String(n);
        }
        // Double-click / Alt = immediate single download
        if (e.detail >= 2 || e.altKey) {
          await startFormatDownload(wrap, {
            mode: btn.getAttribute("data-kind") === "audio" ? "audio" : "video",
            formatId: btn.getAttribute("data-format"),
          });
        }
      }
    };
  }

  async function startFormatDownload(wrap, opts) {
    const title = info?.title || document.title;
    const body = wrap.querySelector(".da-panel__body");
    if (body) {
      body.innerHTML = `<div class="da-status"><div class="da-spinner"></div>Downloading…</div>
        <div class="da-progress"><div class="da-progress__bar"><div class="da-progress__fill" style="width:3%"></div></div>
        <div class="da-progress__text">Starting…</div></div>
        <div style="padding:8px 16px 12px"><button type="button" class="da-early__btn" data-da="folder">Open download folder</button></div>`;
    }
    const res = await send("START_DOWNLOAD", {
      url: pageUrl,
      title,
      mode: opts.mode || "video",
      formatId: opts.formatId,
      formatIds: opts.formatIds || undefined,
    });
    if (!res?.ok || !res.jobId) {
      if (body) {
        body.innerHTML = `<div class="da-status da-status--error">${esc(
          res?.error || "Failed to start — is companion\\start.bat running?"
        )}</div>`;
      }
      toast(res?.error || "Download failed to start");
      return;
    }
    if (pollTimer) clearInterval(pollTimer);
    pollTimer = setInterval(async () => {
      if (!document.body.contains(wrap)) {
        clearInterval(pollTimer);
        pollTimer = null;
        toast("Download continues in background…");
        return;
      }
      const st = await send("JOB_STATUS", { jobId: res.jobId });
      const fill = wrap.querySelector(".da-progress__fill");
      const text = wrap.querySelector(".da-progress__text");
      const status = wrap.querySelector(".da-status");
      if (!st?.ok && st?.error) {
        if (status) {
          status.className = "da-status da-status--error";
          status.textContent = st.error;
        }
        clearInterval(pollTimer);
        pollTimer = null;
        return;
      }
      const pct = Math.min(100, Math.round(st.progress || 0));
      if (fill) fill.style.width = `${Math.max(3, pct)}%`;
      if (text) text.textContent = st.message || st.status || "";
      if (st.status === "done") {
        if (status) {
          status.className = "da-status";
          status.innerHTML = `Saved to Downloads<br><strong>${esc(st.filename || "file")}</strong>
            <div style="margin-top:6px;color:#757575;font-size:12px">${esc(st.filesizeText || "")}</div>
            <div style="margin-top:12px"><button type="button" class="da-early__btn da-early__btn--primary" data-da="folder">Open download folder</button></div>`;
        }
        if (fill) fill.style.width = "100%";
        clearInterval(pollTimer);
        pollTimer = null;
      } else if (st.status === "error") {
        if (status) {
          status.className = "da-status da-status--error";
          status.textContent = st.message || "Failed";
        }
        clearInterval(pollTimer);
        pollTimer = null;
      }
    }, 700);
  }

  function renderFormats(wrap, data) {
    info = data;
    const list = data.formats || [];
    const videos = list.filter((f) => f.kind === "video");
    const audios = list.filter((f) => f.kind === "audio");
    const row = (f) =>
      `<button type="button" class="da-row" data-da="fmt" data-format="${esc(f.formatId)}" data-kind="${esc(
        f.kind || "video"
      )}" title="Click to select · double-click to download now">
        <span class="da-row__label">${esc(f.label || "MP4")}${f.hd ? '<span class="da-hd">HD</span>' : ""}</span>
        <span class="da-row__meta">${esc(f.filesizeText || "—")}</span>
      </button>`;
    const sections = [];
    if (videos.length) {
      sections.push(`<div class="da-section-label">Video</div>${videos.map(row).join("")}`);
    }
    if (audios.length) {
      sections.push(`<div class="da-section-label">Audio</div>${audios.map(row).join("")}`);
    }
    if (!sections.length) {
      sections.push('<div class="da-status">No formats found</div>');
    }
    wrap.innerHTML = panelHtml(`
      <div class="da-panel__title">${esc(data.title || "")}</div>
      ${earlyHtml()}
      <div class="da-panel__body">
        <div class="da-hint-mini">Select one or many formats, then Download selected. Double-click a row to download it now.</div>
        ${sections.join("")}
        <div class="da-selected-bar" data-da-selected-bar hidden>
          <button type="button" class="da-early__btn da-early__btn--primary" data-da="dl-selected">
            Download selected (<span data-da-count>0</span>)
          </button>
        </div>
      </div>`);
    bind(wrap);
  }

  async function openPanel(anchor, asFloat) {
    closePanel();
    panelOpen = true;
    pageUrl = detectUrl();
    info = null;
    if (!pageUrl) {
      toast("No video URL detected");
      return;
    }

    const wrap = document.createElement("div");
    wrap.className = "da-panel-wrap" + (asFloat ? " da-panel-wrap--float" : "");
    // Auto available immediately
    wrap.innerHTML = panelHtml(`
      ${earlyHtml()}
      <div class="da-panel__body">
        <div class="da-status"><div class="da-spinner"></div>Loading formats & sizes… (0s)</div>
      </div>`);

    if (asFloat) root().appendChild(wrap);
    else if (anchor) {
      anchor.style.position = anchor.style.position || "relative";
      anchor.appendChild(wrap);
    } else {
      wrap.classList.add("da-panel-wrap--float");
      root().appendChild(wrap);
    }
    bind(wrap);

    const health = await send("HEALTH");
    if (!health?.ok) {
      const body = wrap.querySelector(".da-panel__body");
      if (body) {
        body.innerHTML = `<div class="da-status da-status--error">Engine offline.<br>Run <b>companion\\start.bat</b> and keep it open.</div>`;
      }
      return;
    }

    // Async info — never blocks the extension channel for minutes
    const start = await send("INFO_START", { url: pageUrl });
    if (!start?.ok || !start.infoJobId) {
      const body = wrap.querySelector(".da-panel__body");
      if (body) {
        body.innerHTML = `<div class="da-status da-status--error">${esc(
          start?.error || "Could not start format fetch"
        )}<div style="margin-top:10px"><button type="button" class="da-early__btn da-early__btn--primary" data-da="auto">Auto Download anyway</button></div></div>`;
      }
      return;
    }

    let secs = 0;
    if (infoPoll) clearInterval(infoPoll);
    infoPoll = setInterval(async () => {
      if (!document.body.contains(wrap)) {
        clearInterval(infoPoll);
        infoPoll = null;
        return;
      }
      secs += 1;
      const st = await send("INFO_STATUS", { infoJobId: start.infoJobId });
      const statusEl = wrap.querySelector(".da-status");

      if (st?.status === "done" && (st.formats?.length || st.ok)) {
        clearInterval(infoPoll);
        infoPoll = null;
        renderFormats(wrap, st);
        return;
      }
      if (st?.status === "error") {
        clearInterval(infoPoll);
        infoPoll = null;
        if (statusEl) {
          statusEl.className = "da-status da-status--error";
          statusEl.innerHTML = `${esc(st.error || st.message || "Failed")}
            <div style="margin-top:10px"><button type="button" class="da-early__btn da-early__btn--primary" data-da="auto">Auto Download anyway</button></div>`;
        }
        return;
      }
      if (statusEl && !wrap.querySelector(".da-row")) {
        statusEl.innerHTML = `<div class="da-spinner"></div>Loading formats & sizes… (${secs}s)`;
      }
      if (secs >= 90) {
        clearInterval(infoPoll);
        infoPoll = null;
        if (statusEl) {
          statusEl.className = "da-status da-status--error";
          statusEl.innerHTML = `Format list timed out.<br>Use <b>Auto Download</b> — it downloads in background with your saved quality.
            <div style="margin-top:10px"><button type="button" class="da-early__btn da-early__btn--primary" data-da="auto">Auto Download</button></div>`;
        }
      }
    }, 800);
  }

  function makeYtButton() {
    const slot = document.createElement("div");
    slot.id = "da-yt-slot";
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "da-btn";
    btn.innerHTML = `${ICONS.dl}<span>Download</span>`;
    btn.onclick = (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (panelOpen && slot.querySelector(".da-panel-wrap")) closePanel();
      else openPanel(slot, false);
    };
    slot.appendChild(btn);
    return slot;
  }

  function injectYt() {
    if (document.getElementById("da-yt-slot")) return true;
    const hostEl =
      document.querySelector("#actions #top-level-buttons-computed") ||
      document.querySelector("#menu-container #top-level-buttons-computed") ||
      document.querySelector("ytd-menu-renderer #top-level-buttons-computed") ||
      document.querySelector("ytd-watch-metadata #actions") ||
      document.querySelector("#actions");
    if (!hostEl) return false;
    hostEl.appendChild(makeYtButton());
    return true;
  }

  function removeFloat() {
    document.getElementById("da-float-wrap")?.remove();
    document.getElementById("da-float-btn")?.remove();
  }

  function injectFloat() {
    if (!settings.showFloatingButton || floatDismissed || document.getElementById("da-float-wrap")) return;
    if (!IS_YT && !IS_FB && !IS_IG && !IS_TT && !IS_TW && !detectUrl() && !document.querySelector("video"))
      return;
    const wrap = document.createElement("div");
    wrap.id = "da-float-wrap";
    wrap.className = "da-float-wrap";

    const btn = document.createElement("button");
    btn.type = "button";
    btn.id = "da-float-btn";
    btn.className = "da-float";
    btn.innerHTML = `${ICONS.dl}<span>Download</span>`;
    btn.onclick = (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (panelOpen) closePanel();
      else openPanel(null, true);
    };

    const close = document.createElement("button");
    close.type = "button";
    close.className = "da-float-close";
    close.setAttribute("aria-label", "Hide download button until reload");
    close.title = "Hide until reload";
    close.innerHTML = "×";
    close.onclick = (e) => {
      e.preventDefault();
      e.stopPropagation();
      floatDismissed = true;
      closePanel();
      removeFloat();
      toast("Floating button hidden until you reload");
    };

    wrap.appendChild(btn);
    wrap.appendChild(close);
    root().appendChild(wrap);
  }

  function sync() {
    if (!settings.enabled) {
      closePanel();
      document.getElementById("da-yt-slot")?.remove();
      removeFloat();
      return;
    }
    if (IS_YT) {
      injectFloat();
      injectYt();
    } else injectFloat();
  }
  window.__daSyncUi = sync;

  // Outside click closes the panel UI only — downloads already started keep running in background.
  document.addEventListener(
    "click",
    (e) => {
      if (!panelOpen) return;
      if (e.target.closest?.("#da-yt-slot, #da-float-wrap, #da-float-btn, .da-panel-wrap, #da-root")) return;
      // Keep panel open while formats are still loading so Auto/Queue stay usable
      if (document.querySelector(".da-panel-wrap .da-spinner") && !document.querySelector(".da-row")) {
        return;
      }
      closePanel();
    },
    true
  );

  let href = location.href;
  new MutationObserver(() => {
    if (location.href !== href) {
      href = location.href;
      closePanel();
      document.getElementById("da-yt-slot")?.remove();
      setTimeout(sync, 200);
      setTimeout(sync, 800);
      setTimeout(sync, 2000);
    } else if (settings.enabled && IS_YT && !document.getElementById("da-yt-slot")) {
      injectYt();
    }
  }).observe(document.documentElement, { childList: true, subtree: true });

  window.addEventListener("yt-navigate-finish", () => {
    setTimeout(sync, 100);
    setTimeout(sync, 600);
  });
  document.addEventListener("yt-navigate-finish", () => {
    setTimeout(sync, 100);
    setTimeout(sync, 600);
  });

  let tries = 0;
  const boot = setInterval(() => {
    tries += 1;
    sync();
    if (tries > 24) clearInterval(boot);
  }, 400);

  chrome.storage.onChanged.addListener((c, area) => {
    if (area !== "sync") return;
    if (c.enabled) settings.enabled = c.enabled.newValue;
    if (c.showFloatingButton) settings.showFloatingButton = c.showFloatingButton.newValue;
    if (c.autoMaxHeight) settings.autoMaxHeight = c.autoMaxHeight.newValue;
    sync();
  });

  sync();
  send("GET_SETTINGS").then((r) => {
    if (r?.settings) settings = { ...settings, ...r.settings };
    sync();
  });
})();
