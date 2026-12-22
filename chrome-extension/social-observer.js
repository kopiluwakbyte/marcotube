/* Zero-UI passive MAIN-world media indexer for TikTok and Instagram SPA responses.
 * Runs at document_start, never injects DOM/CSS, never makes extra network requests. */
(() => {
  "use strict";

  if (window.__mtSocialObserverInstalled) return;
  window.__mtSocialObserverInstalled = true;

  const MAX_ITEMS = 160;
  const cache = {
    platform: location.hostname.includes("tiktok") ? "tiktok" : "instagram",
    tiktok: new Map(), // videoId -> itemStruct
    instagram: new Map(), // shortcode or pk -> mediaItem
    order: [],
  };
  window.__mtMediaCache = cache;

  function putCache(map, key, value) {
    if (!key || !value) return;
    const k = String(key);
    if (!map.has(k)) {
      cache.order.push({ map, k });
      if (cache.order.length > MAX_ITEMS) {
        const oldest = cache.order.shift();
        if (oldest) oldest.map.delete(oldest.k);
      }
    }
    map.set(k, value);
  }

  function isTikTokItem(obj) {
    if (!obj || typeof obj !== "object") return false;
    if (!obj.id || !obj.video || typeof obj.video !== "object") return false;
    return Boolean(
      obj.video.playAddr ||
        obj.video.PlayAddrStruct ||
        (Array.isArray(obj.video.bitrateInfo) && obj.video.bitrateInfo.length > 0)
    );
  }

  function isInstagramMedia(obj) {
    if (!obj || typeof obj !== "object") return false;
    const hasCode = typeof obj.code === "string" || typeof obj.shortcode === "string";
    const hasVideo =
      (Array.isArray(obj.video_versions) && obj.video_versions.length > 0) ||
      typeof obj.video_url === "string" ||
      typeof obj.video_dash_manifest === "string";
    return hasCode && hasVideo;
  }

  function walkAndIndex(root, depth = 0, seen = new WeakSet()) {
    if (!root || typeof root !== "object" || depth > 14) return;
    if (seen.has(root)) return;
    seen.add(root);

    if (Array.isArray(root)) {
      for (let i = 0; i < root.length; i += 1) {
        walkAndIndex(root[i], depth + 1, seen);
      }
      return;
    }

    if (cache.platform === "tiktok" && isTikTokItem(root)) {
      putCache(cache.tiktok, root.id, root);
    } else if (cache.platform === "instagram" && isInstagramMedia(root)) {
      const code = root.code || root.shortcode;
      if (code) putCache(cache.instagram, code, root);
      if (root.pk) putCache(cache.instagram, String(root.pk), root);
      if (root.id) putCache(cache.instagram, String(root.id).split("_")[0], root);
    }

    const keys = Object.keys(root);
    for (let i = 0; i < keys.length; i += 1) {
      const val = root[keys[i]];
      if (val && typeof val === "object") {
        walkAndIndex(val, depth + 1, seen);
      }
    }
  }

  function tryIndexJsonText(text) {
    if (!text || typeof text !== "string" || text.length < 40) return;
    const trimmed = text.trim();
    const cleaned = trimmed.startsWith("for (;;);") ? trimmed.slice(9) : trimmed;
    if (cleaned[0] !== "{" && cleaned[0] !== "[") return;
    // Fast substring pre-filter before JSON.parse so irrelevant API calls cost near-zero CPU
    if (cache.platform === "tiktok") {
      if (!cleaned.includes("bitrateInfo") && !cleaned.includes("playAddr")) return;
    } else {
      if (
        !cleaned.includes("video_versions") &&
        !cleaned.includes("video_dash_manifest") &&
        !cleaned.includes("video_url")
      ) {
        return;
      }
    }
    try {
      const parsed = JSON.parse(cleaned);
      walkAndIndex(parsed);
    } catch (_) {
      // ignore streaming/non-JSON payloads
    }
  }

  // Expose helper so popup/background can also scan hydrated SSR <script> tags on demand
  cache.scanDomScripts = function scanDomScripts() {
    if (cache.platform === "tiktok") {
      for (const id of ["__UNIVERSAL_DATA_FOR_REHYDRATION__", "SIGI_STATE", "sigi-persisted-data"]) {
        const el = document.getElementById(id);
        if (el && el.textContent) tryIndexJsonText(el.textContent);
      }
      if (window.__$UNIVERSAL_DATA$__) {
        try {
          walkAndIndex(window.__$UNIVERSAL_DATA$__);
        } catch (_) {
          // ignore
        }
      }
    } else {
      const scripts = document.querySelectorAll('script[type="application/json"]');
      for (let i = 0; i < scripts.length; i += 1) {
        const txt = scripts[i].textContent;
        if (
          txt &&
          (txt.includes("video_versions") || txt.includes("video_dash_manifest") || txt.includes("video_url"))
        ) {
          tryIndexJsonText(txt);
        }
      }
    }
  };

  // Passive fetch hook (non-blocking clone)
  const origFetch = window.fetch;
  if (typeof origFetch === "function") {
    window.fetch = function (...args) {
      const promise = origFetch.apply(this, args);
      try {
        const urlStr = typeof args[0] === "string" ? args[0] : (args[0] && args[0].url) || "";
        const interesting =
          cache.platform === "tiktok"
            ? urlStr.includes("/api/") || urlStr.includes("/item/")
            : urlStr.includes("/graphql") || urlStr.includes("/api/v1/");
        if (interesting) {
          promise
            .then((res) => {
              if (!res || !res.ok) return;
              const ct = (res.headers && res.headers.get("content-type")) || "";
              if (!ct.includes("json") && !ct.includes("javascript") && !ct.includes("text")) return;
              return res.clone().text().then(tryIndexJsonText).catch(() => {});
            })
            .catch(() => {});
        }
      } catch (_) {
        // ignore
      }
      return promise;
    };
  }

  // Passive XHR hook
  const origOpen = XMLHttpRequest.prototype.open;
  const origSend = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function (method, url, ...rest) {
    this.__mtUrl = typeof url === "string" ? url : String(url || "");
    return origOpen.call(this, method, url, ...rest);
  };
  XMLHttpRequest.prototype.send = function (...args) {
    try {
      const urlStr = this.__mtUrl || "";
      const interesting =
        cache.platform === "tiktok"
          ? urlStr.includes("/api/") || urlStr.includes("/item/")
          : urlStr.includes("/graphql") || urlStr.includes("/api/v1/");
      if (interesting) {
        this.addEventListener("load", () => {
          try {
            if (!this.responseType || this.responseType === "text") {
              tryIndexJsonText(this.responseText);
            }
          } catch (_) {
            // ignore
          }
        });
      }
    } catch (_) {
      // ignore
    }
    return origSend.apply(this, args);
  };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", () => cache.scanDomScripts(), { once: true });
  } else {
    cache.scanDomScripts();
  }
})();
