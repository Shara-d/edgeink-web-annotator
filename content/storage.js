/* EdgeInk Storage & Robust DOM Text Anchoring */
(function (global) {
  'use strict';

  if (global.__EDGEINK_STORAGE_LOADED__) return;
  global.__EDGEINK_STORAGE_LOADED__ = true;

  const PREFS_KEY = 'edgeink_prefs';
  const INDEX_KEY = 'edgeink_index';
  const PAGE_PREFIX = 'edgeink_page:';

  const DEFAULT_PREFS = {
    theme: 'light',
    highlightColor: '#ffeb3b',
    underlineColor: '#2563eb',
    strikeColor: '#ef4444',
    markerColor: '#ffeb3b',
    markerSize: 18,
    penColor: '#ef4444',
    penSize: 3,
    shapeColor: '#2563eb',
    shapeSize: 3,
    shapeFill: 'none',
    shapeKind: 'arrow',
    textColor: '#0f172a',
    textSize: 15,
    textBold: false,
    textBg: 'card',
    noteColor: '#fef08a',
    expandNotesOnCapture: false
  };

  function normalizeUrl(rawUrl) {
    try {
      const u = new URL(rawUrl || location.href);
      u.hash = '';
      // Strip common tracking query params without breaking real page routes
      const dropPrefixes = ['utm_', 'mc_'];
      const dropExact = new Set(['fbclid', 'gclid', 'igshid', 'ref_src']);
      for (const key of Array.from(u.searchParams.keys())) {
        if (dropExact.has(key) || dropPrefixes.some((p) => key.startsWith(p))) {
          u.searchParams.delete(key);
        }
      }
      u.searchParams.sort();
      return u.toString();
    } catch (_) {
      return String(rawUrl || location.href).split('#')[0];
    }
  }

  function storageGet(keys) {
    return new Promise((resolve) => {
      chrome.storage.local.get(keys, (res) => resolve(res || {}));
    });
  }

  function storageSet(obj) {
    return new Promise((resolve) => {
      chrome.storage.local.set(obj, () => resolve());
    });
  }

  function storageRemove(keys) {
    return new Promise((resolve) => {
      chrome.storage.local.remove(keys, () => resolve());
    });
  }

  async function loadPrefs() {
    const res = await storageGet(PREFS_KEY);
    return { ...DEFAULT_PREFS, ...(res[PREFS_KEY] || {}) };
  }

  async function savePrefs(prefs) {
    await storageSet({ [PREFS_KEY]: prefs });
  }

  function sendBgMessage(msg) {
    return new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage(msg, (res) => {
          if (chrome.runtime.lastError) {
            resolve(null);
          } else {
            resolve(res || null);
          }
        });
      } catch (_) {
        resolve(null);
      }
    });
  }

  async function loadPageData(rawUrl) {
    const norm = normalizeUrl(rawUrl);
    const key = PAGE_PREFIX + norm;

    // 1. Primary persistent local database (IndexedDB in background service worker)
    const dbRes = await sendBgMessage({ type: 'EDGEINK_DB_LOAD_PAGE', url: norm });
    if (dbRes && dbRes.ok && dbRes.record && Array.isArray(dbRes.record.items) && dbRes.record.items.length > 0) {
      return dbRes.record;
    }

    // 2. Fallback / auto-migration from chrome.storage.local (keeps all v1.0 / v1.1 data)
    const res = await storageGet(key);
    const legacy = res[key];
    if (legacy && Array.isArray(legacy.items) && legacy.items.length > 0) {
      // Auto-migrate into IndexedDB silently
      sendBgMessage({
        type: 'EDGEINK_DB_SAVE_PAGE',
        url: norm,
        title: legacy.title || document.title || norm,
        items: legacy.items
      });
      return legacy;
    }

    return { url: norm, title: document.title || '', updatedAt: 0, items: [] };
  }

  async function savePageData(rawUrl, items) {
    const norm = normalizeUrl(rawUrl);
    const key = PAGE_PREFIX + norm;
    const title = document.title || norm;
    const idxRes = await storageGet(INDEX_KEY);
    const index = idxRes[INDEX_KEY] || {};

    if (!items || items.length === 0) {
      await Promise.all([
        sendBgMessage({ type: 'EDGEINK_DB_DELETE_PAGE', url: norm }),
        storageRemove(key)
      ]);
      delete index[norm];
      await storageSet({ [INDEX_KEY]: index });
      return;
    }

    const now = Date.now();
    const record = {
      url: norm,
      title,
      updatedAt: now,
      items
    };
    index[norm] = {
      title,
      count: items.length,
      updatedAt: now
    };

    // Dual-write: primary persistent IndexedDB + chrome.storage.local safety mirror
    await Promise.all([
      sendBgMessage({
        type: 'EDGEINK_DB_SAVE_PAGE',
        url: norm,
        title,
        items
      }),
      storageSet({ [key]: record, [INDEX_KEY]: index })
    ]);
  }

  async function loadAllAnnotatedIndex() {
    const dbRes = await sendBgMessage({ type: 'EDGEINK_DB_LIST_PAGES', includeItems: false });
    if (dbRes && dbRes.ok && Array.isArray(dbRes.pages)) {
      const map = {};
      for (const p of dbRes.pages) {
        map[p.url] = { title: p.title, count: p.count, updatedAt: p.updatedAt };
      }
      return map;
    }
    const res = await storageGet(INDEX_KEY);
    return res[INDEX_KEY] || {};
  }

  // ---- DOM Text Anchoring Helpers ----
  const SKIP_TAGS = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEXTAREA', 'INPUT', 'SELECT', 'OPTION']);

  function isEdgeInkNode(node) {
    if (!node) return false;
    const el = node.nodeType === 1 ? node : node.parentElement;
    if (!el || !el.closest) return false;
    return !!el.closest('#edgeink-ui-host, #edgeink-canvas-host');
  }

  function isSkippableTextNode(node) {
    if (!node || node.nodeType !== 3) return true;
    const p = node.parentElement;
    if (!p) return true;
    if (SKIP_TAGS.has(p.tagName)) return true;
    if (isEdgeInkNode(p)) return true;
    return false;
  }

  // Build XPath ignoring EdgeInk <mark> wrappers so offsets survive unwrap/rewrap cleanly
  function getXPath(node) {
    if (!node) return '';
    if (node.nodeType === 3) {
      // Find index among logical sibling text positions
      const parent = node.parentElement;
      if (!parent) return '';
      const parentPath = getXPath(parent);
      let idx = 1;
      for (let c = parent.firstChild; c; c = c.nextSibling) {
        if (c === node) break;
        if (c.nodeType === 3) idx++;
      }
      return `${parentPath}/text()[${idx}]`;
    }
    if (node.nodeType !== 1) return '';
    if (node === document.documentElement) return '/html[1]';
    if (node === document.body) return '/html[1]/body[1]';
    let idx = 1;
    for (let s = node.previousSibling; s; s = s.previousSibling) {
      if (s.nodeType === 1 && s.tagName === node.tagName) idx++;
    }
    return `${getXPath(node.parentNode)}/${node.tagName.toLowerCase()}[${idx}]`;
  }

  function resolveXPath(xpath) {
    if (!xpath) return null;
    try {
      const res = document.evaluate(
        xpath,
        document,
        null,
        XPathResult.FIRST_ORDERED_NODE_TYPE,
        null
      );
      return res.singleNodeValue || null;
    } catch (_) {
      return null;
    }
  }

  function getContextAroundRange(range) {
    const exact = range.toString();
    let prefix = '';
    let suffix = '';
    try {
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, {
        acceptNode: (n) => (isSkippableTextNode(n) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT)
      });
      let text = '';
      let startIdx = -1;
      let endIdx = -1;
      let n;
      while ((n = walker.nextNode())) {
        if (n === range.startContainer) {
          startIdx = text.length + range.startOffset;
        }
        if (n === range.endContainer) {
          endIdx = text.length + range.endOffset;
        }
        text += n.nodeValue;
      }
      if (startIdx >= 0 && endIdx >= startIdx) {
        prefix = text.slice(Math.max(0, startIdx - 32), startIdx);
        suffix = text.slice(endIdx, endIdx + 32);
        // Count occurrence index of exact
        let occ = 0;
        let pos = 0;
        while ((pos = text.indexOf(exact, pos)) !== -1) {
          if (pos === startIdx) break;
          occ++;
          pos += Math.max(1, exact.length);
        }
        return { exact, prefix, suffix, fallbackOccurrence: occ };
      }
    } catch (_) {}
    return { exact, prefix, suffix, fallbackOccurrence: 0 };
  }

  function buildRangeFromSelection(range) {
    if (!range || range.collapsed) return null;
    const ctx = getContextAroundRange(range);
    if (!ctx.exact || !ctx.exact.trim()) return null;
    return {
      exact: ctx.exact,
      prefix: ctx.prefix,
      suffix: ctx.suffix,
      fallbackOccurrence: ctx.fallbackOccurrence,
      startXPath: getXPath(range.startContainer),
      startOffset: range.startOffset,
      endXPath: getXPath(range.endContainer),
      endOffset: range.endOffset
    };
  }

  function normWS(s) {
    return String(s || '').replace(/\s+/g, ' ').trim();
  }

  function buildVirtualTextMap() {
    const nodes = [];
    let full = '';
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, {
      acceptNode: (n) => (isSkippableTextNode(n) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT)
    });
    let n;
    while ((n = walker.nextNode())) {
      const len = n.nodeValue.length;
      if (len === 0) continue;
      nodes.push({ node: n, start: full.length, end: full.length + len });
      full += n.nodeValue;
    }
    return { nodes, full };
  }

  function indexToDomPos(nodes, idx, isEnd) {
    for (let i = 0; i < nodes.length; i++) {
      const entry = nodes[i];
      if (isEnd) {
        if (idx >= entry.start && idx <= entry.end) {
          return { node: entry.node, offset: idx - entry.start };
        }
      } else {
        if (idx >= entry.start && idx < entry.end) {
          return { node: entry.node, offset: idx - entry.start };
        }
      }
    }
    return null;
  }

  function findRangeFromAnchor(anchor) {
    if (!anchor || !anchor.exact) return null;

    // 1. Fast XPath attempt
    try {
      const sc = resolveXPath(anchor.startXPath);
      const ec = resolveXPath(anchor.endXPath);
      if (sc && ec && !isEdgeInkNode(sc) && !isEdgeInkNode(ec)) {
        const r = document.createRange();
        const sOff = Math.min(anchor.startOffset, (sc.nodeValue || '').length);
        const eOff = Math.min(anchor.endOffset, (ec.nodeValue || '').length);
        r.setStart(sc, sOff);
        r.setEnd(ec, eOff);
        if (normWS(r.toString()) === normWS(anchor.exact)) {
          return r;
        }
      }
    } catch (_) {}

    // 2. Virtual text search using prefix + exact + suffix
    try {
      const { nodes, full } = buildVirtualTextMap();
      const exact = anchor.exact;
      const prefix = anchor.prefix || '';
      const suffix = anchor.suffix || '';
      let matchStart = -1;

      if (prefix || suffix) {
        const needle = prefix + exact + suffix;
        const pos = full.indexOf(needle);
        if (pos !== -1) {
          matchStart = pos + prefix.length;
        }
      }
      if (matchStart === -1 && prefix) {
        const needle = prefix + exact;
        const pos = full.indexOf(needle);
        if (pos !== -1) matchStart = pos + prefix.length;
      }
      if (matchStart === -1 && suffix) {
        const needle = exact + suffix;
        const pos = full.indexOf(needle);
        if (pos !== -1) matchStart = pos;
      }
      if (matchStart === -1) {
        // Occurrence fallback
        let pos = 0;
        let count = 0;
        const targetOcc = anchor.fallbackOccurrence || 0;
        while ((pos = full.indexOf(exact, pos)) !== -1) {
          matchStart = pos;
          if (count === targetOcc) break;
          count++;
          pos += Math.max(1, exact.length);
        }
      }
      if (matchStart === -1) {
        // Case-insensitive whitespace-relaxed fallback (short exact match)
        const trimmed = exact.trim();
        if (trimmed.length >= 3) {
          const pos = full.indexOf(trimmed);
          if (pos !== -1) {
            const startPos = indexToDomPos(nodes, pos, false);
            const endPos = indexToDomPos(nodes, pos + trimmed.length, true);
            if (startPos && endPos) {
              const r = document.createRange();
              r.setStart(startPos.node, startPos.offset);
              r.setEnd(endPos.node, endPos.offset);
              return r;
            }
          }
        }
        return null;
      }

      const startPos = indexToDomPos(nodes, matchStart, false);
      const endPos = indexToDomPos(nodes, matchStart + exact.length, true);
      if (startPos && endPos) {
        const r = document.createRange();
        r.setStart(startPos.node, startPos.offset);
        r.setEnd(endPos.node, endPos.offset);
        return r;
      }
    } catch (_) {}

    return null;
  }

  function hexToRgba(hex, alpha) {
    const clean = String(hex || '#ffeb3b').replace('#', '');
    const full = clean.length === 3
      ? clean.split('').map((c) => c + c).join('')
      : clean.padEnd(6, '0').slice(0, 6);
    const num = parseInt(full, 16);
    const r = (num >> 16) & 255;
    const g = (num >> 8) & 255;
    const b = num & 255;
    return `rgba(${r}, ${g}, ${b}, ${alpha})`;
  }

  function detectDarkPage() {
    try {
      const candidates = [document.body, document.documentElement];
      for (const el of candidates) {
        if (!el) continue;
        const bg = getComputedStyle(el).backgroundColor;
        const m = bg && bg.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\)/);
        if (m) {
          const a = m[4] === undefined ? 1 : parseFloat(m[4]);
          if (a < 0.2) continue;
          const r = +m[1], g = +m[2], b = +m[3];
          const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
          return lum < 0.45;
        }
      }
    } catch (_) {}
    return false;
  }
  // ---- Time-Capsule Offline Reader Snapshot Helpers ----
  const SNAPSHOT_MAX_BYTES = 250 * 1024;
  const SNAPSHOT_DROP_SELECTORS = [
    'script', 'style', 'noscript', 'iframe', 'object', 'embed',
    'canvas', 'video', 'audio', 'svg', 'img', 'picture',
    'input', 'textarea', 'select', 'button', 'form',
    '#edgeink-ui-host', '#edgeink-canvas-host'
  ].join(',');

  function escapeSnapshotHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function captureReaderSnapshot() {
    try {
      const root =
        document.querySelector('article') ||
        document.querySelector('main') ||
        document.querySelector('[role="main"]') ||
        document.body;
      if (!root) return null;

      const clone = root.cloneNode(true);
      clone.querySelectorAll(SNAPSHOT_DROP_SELECTORS).forEach((el) => el.remove());

      // Unwrap EdgeInk markup tags so snapshot stores clean original text
      clone.querySelectorAll('mark.edgeink-markup').forEach((m) => {
        const frag = document.createDocumentFragment();
        while (m.firstChild) frag.appendChild(m.firstChild);
        m.replaceWith(frag);
      });

      const lines = [];
      const blockEls = clone.querySelectorAll('h1, h2, h3, h4, h5, h6, p, li, blockquote, pre');
      const seen = new Set();
      if (blockEls.length > 0) {
        blockEls.forEach((el) => {
          if (el.closest('li, blockquote, pre') && el.tagName === 'P') return;
          const t = String(el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim();
          if (!t || seen.has(t)) return;
          seen.add(t);
          const tag = el.tagName.toLowerCase();
          if (/^h[1-6]$/.test(tag)) {
            lines.push(`<${tag}>${escapeSnapshotHtml(t)}</${tag}>`);
          } else if (tag === 'blockquote') {
            lines.push(`<blockquote>${escapeSnapshotHtml(t)}</blockquote>`);
          } else if (tag === 'pre') {
            lines.push(`<pre>${escapeSnapshotHtml(t)}</pre>`);
          } else if (tag === 'li') {
            lines.push(`<p class="snap-li">&bull; ${escapeSnapshotHtml(t)}</p>`);
          } else {
            lines.push(`<p>${escapeSnapshotHtml(t)}</p>`);
          }
        });
      }

      const rawText = String(clone.innerText || clone.textContent || '').replace(/\n{3,}/g, '\n\n').trim();
      const text = rawText.slice(0, SNAPSHOT_MAX_BYTES);
      let html = lines.length > 0
        ? lines.join('\n')
        : rawText.split(/\n+/).filter(Boolean).map((l) => `<p>${escapeSnapshotHtml(l.trim())}</p>`).join('\n');
      if (html.length > SNAPSHOT_MAX_BYTES) {
        html = html.slice(0, SNAPSHOT_MAX_BYTES);
      }

      const wordCount = text ? text.split(/\s+/).filter(Boolean).length : 0;
      return {
        url: normalizeUrl(location.href),
        title: document.title || location.href,
        text,
        html,
        wordCount,
        byteSize: text.length + html.length,
        capturedAt: Date.now()
      };
    } catch (_) {
      return null;
    }
  }

  async function saveSnapshot(rawUrl, snap) {
    const norm = normalizeUrl(rawUrl);
    const payload = snap || captureReaderSnapshot();
    if (!payload) return { ok: false, error: 'Could not capture page snapshot.' };
    return sendBgMessage({
      type: 'EDGEINK_DB_SAVE_SNAPSHOT',
      snapshot: { ...payload, url: norm }
    });
  }

  async function loadSnapshot(rawUrl) {
    const norm = normalizeUrl(rawUrl);
    const res = await sendBgMessage({ type: 'EDGEINK_DB_GET_SNAPSHOT', url: norm });
    return res && res.ok ? res.snapshot : null;
  }

  async function saveAnchorHealth(rawUrl, health) {
    const norm = normalizeUrl(rawUrl);
    return sendBgMessage({
      type: 'EDGEINK_DB_UPDATE_META',
      url: norm,
      patch: { anchorHealth: health }
    });
  }
  global.EdgeInkStorage = {
    DEFAULT_PREFS,
    normalizeUrl,
    loadPrefs,
    savePrefs,
    loadPageData,
    savePageData,
    loadAllAnnotatedIndex,
    isEdgeInkNode,
    isSkippableTextNode,
    buildRangeFromSelection,
    findRangeFromAnchor,
    hexToRgba,
    detectDarkPage,
    captureReaderSnapshot,
    saveSnapshot,
    loadSnapshot,
    saveAnchorHealth
  };
})(window);
