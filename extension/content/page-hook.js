/**
 * Runs in the PAGE world (not isolated). Reads player configs + media URLs
 * that content scripts cannot see due to page isolation.
 */
(() => {
  if (window.__daPageHook) return;
  window.__daPageHook = true;

  const MEDIA_RE =
    /\.(mp4|m4v|webm|mov|m4a|mp3)(\?|$)/i;
  const CDN_RE =
    /googlevideo\.com|fbcdn\.net|cdninstagram\.com|tiktokcdn|video\.twimg|vimeocdn|redditmedia|akamai|cloudfront/i;

  const seen = new Map();

  function remember(url, meta = {}) {
    if (!url || url.startsWith("blob:") || url.startsWith("data:")) return;
    if (!MEDIA_RE.test(url) && !CDN_RE.test(url) && !/mime=video|video%2F|audio%2F/i.test(url)) {
      return;
    }
    const prev = seen.get(url) || {};
    seen.set(url, { url, ...prev, ...meta, ts: Date.now() });
  }

  function ytPayload() {
    try {
      let pr =
        window.ytInitialPlayerResponse ||
        window.ytplayer?.config?.args?.player_response ||
        null;
      if (!pr && window.ytplayer?.config?.args?.raw_player_response) {
        pr = window.ytplayer.config.args.raw_player_response;
      }
      if (typeof pr === "string") pr = JSON.parse(pr);
      if (!pr && document.getElementById("yt-player-response")) {
        // occasional embed
      }
      // Shorts / SPA updates often live on the player
      if (!pr) {
        const pq = window.ytcfg?.data_?.PLAYER_VARS?.player_response;
        if (pq) pr = typeof pq === "string" ? JSON.parse(pq) : pq;
      }
      return pr && typeof pr === "object" ? pr : null;
    } catch (_) {
      return null;
    }
  }

  function parseYtFormats(pr) {
    if (!pr?.streamingData) return { title: pr?.videoDetails?.title || document.title, formats: [] };
    const title = pr.videoDetails?.title || document.title || "YouTube video";
    const out = [];
    const progressive = pr.streamingData.formats || [];
    const adaptive = pr.streamingData.adaptiveFormats || [];

    for (const f of progressive) {
      if (!f.url && !f.signatureCipher && !f.cipher) continue;
      const url = f.url || null; // ciphered URLs need nsig — skip if no direct url
      if (!url) continue;
      const height = f.height || 0;
      out.push({
        id: `yt-p-${f.itag}`,
        url,
        label: `MP4 ${height || f.qualityLabel || f.itag}`,
        ext: (f.mimeType || "").includes("webm") ? "webm" : "mp4",
        height,
        filesize: f.contentLength ? Number(f.contentLength) : null,
        kind: "video",
        hd: height >= 720,
        muxed: true,
        itag: f.itag,
      });
    }

    // Audio-only adaptive (direct URL)
    for (const f of adaptive) {
      const mime = f.mimeType || "";
      const url = f.url || null;
      if (!url) continue;
      if (mime.includes("audio/")) {
        out.push({
          id: `yt-a-${f.itag}`,
          url,
          label: `Audio ${f.audioQuality || f.itag}`,
          ext: mime.includes("webm") ? "webm" : "m4a",
          height: 0,
          filesize: f.contentLength ? Number(f.contentLength) : null,
          kind: "audio",
          hd: false,
          muxed: false,
          itag: f.itag,
        });
      }
    }

    // Prefer higher progressive first
    out.sort((a, b) => {
      if (a.kind !== b.kind) return a.kind === "video" ? -1 : 1;
      return (b.height || 0) - (a.height || 0);
    });

    return { title, formats: out, videoId: pr.videoDetails?.videoId };
  }

  function collectDomMedia() {
    document.querySelectorAll("video").forEach((v, i) => {
      const src = v.currentSrc || v.src;
      if (src) remember(src, { source: "video-el", index: i });
      v.querySelectorAll("source").forEach((s) => {
        if (s.src) remember(s.src, { source: "source-el" });
      });
    });
    document.querySelectorAll("audio").forEach((a) => {
      const src = a.currentSrc || a.src;
      if (src) remember(src, { source: "audio-el" });
    });
  }

  function sniffPerformance() {
    try {
      performance.getEntriesByType("resource").forEach((e) => {
        remember(e.name, { source: "performance", size: e.transferSize || null });
      });
    } catch (_) {
      /* ignore */
    }
  }

  // Hook network in page
  const _fetch = window.fetch;
  if (_fetch) {
    window.fetch = function (...args) {
      try {
        const u = typeof args[0] === "string" ? args[0] : args[0]?.url;
        if (u) remember(u, { source: "fetch" });
      } catch (_) {
        /* ignore */
      }
      return _fetch.apply(this, args);
    };
  }
  const open = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (method, url, ...rest) {
    try {
      if (typeof url === "string") remember(url, { source: "xhr" });
    } catch (_) {
      /* ignore */
    }
    return open.call(this, method, url, ...rest);
  };

  function buildResponse() {
    collectDomMedia();
    sniffPerformance();
    const yt = ytPayload();
    const ytParsed = yt ? parseYtFormats(yt) : null;

    const networkFormats = [...seen.values()]
      .filter((m) => MEDIA_RE.test(m.url) || /fbcdn\.net|cdninstagram|tiktokcdn|video\.twimg|googlevideo/i.test(m.url))
      .sort((a, b) => (b.size || 0) - (a.size || 0))
      .slice(0, 12)
      .map((m, i) => {
        const heightGuess = /[_/=-](\d{3,4})p[_/=-]/i.exec(m.url)?.[1];
        const h = heightGuess ? Number(heightGuess) : 0;
        const isAudio = /\.m4a(\?|$)|mime=audio|audio%2F/i.test(m.url);
        return {
          id: `net-${i}-${btoa(m.url).slice(0, 12)}`,
          url: m.url,
          label: isAudio
            ? "Audio stream"
            : h
              ? `MP4 ${h}p`
              : `MP4 stream ${i + 1}`,
          ext: isAudio ? "m4a" : "mp4",
          height: h,
          filesize: m.size || null,
          kind: isAudio ? "audio" : "video",
          hd: h >= 720,
          muxed: true,
          source: m.source || "network",
        };
      });

    let formats = [];
    let title = document.title || "Video";
    if (ytParsed?.formats?.length) {
      formats = ytParsed.formats;
      title = ytParsed.title || title;
    }
    // Merge unique network URLs not already present
    const have = new Set(formats.map((f) => f.url));
    for (const n of networkFormats) {
      if (!have.has(n.url)) formats.push(n);
    }

    return {
      ok: formats.length > 0,
      title: title.replace(/\s+/g, " ").trim().slice(0, 180),
      pageUrl: location.href,
      formats,
      note:
        formats.length === 0
          ? "Play the video once, then open download again."
          : ytParsed?.formats?.length
            ? "YouTube player formats"
            : "Captured from page media",
    };
  }

  window.addEventListener("message", (ev) => {
    if (ev.source !== window) return;
    const data = ev.data;
    if (!data || data.source !== "da-ext" || data.type !== "DA_EXTRACT") return;
    const result = buildResponse();
    window.postMessage(
      { source: "da-page", type: "DA_EXTRACT_RESULT", requestId: data.requestId, result },
      "*"
    );
  });
})();
