/* EdgeInk Background Service Worker (Manifest V3 — Brave / Chromium) */
'use strict';

importScripts('db.js', 'annotations-db.js');

const CONTENT_CSS = ['content/highlights.css'];
const CONTENT_JS = [
  'content/storage.js',
  'content/capture-bridge.js',
  'content/annotations-pdf.js',
  'content/annotator.js'
];

// Active capture cancellation flag
let activeCapture = null;

function isRestrictedUrl(url) {
  if (!url) return true;
  const blocked = [
    'chrome://',
    'brave://',
    'edge://',
    'about:',
    'devtools://',
    'chrome-extension://',
    'moz-extension://',
    'view-source:',
    'https://chromewebstore.google.com',
    'https://chrome.google.com/webstore'
  ];
  return blocked.some((p) => url.startsWith(p));
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function ensureInjected(tabId) {
  try {
    const res = await chrome.tabs.sendMessage(tabId, { type: 'EDGEINK_PING' });
    if (res && res.ok) return { ok: true };
  } catch (_) {
    // Not yet injected (tab was open before install/reload)
  }

  const tab = await chrome.tabs.get(tabId);
  if (!tab || isRestrictedUrl(tab.url)) {
    return {
      ok: false,
      error: 'Brave restricts extensions on internal pages (brave://, chrome://, Web Store). Open a regular http/https webpage first.'
    };
  }

  try {
    await chrome.scripting.insertCSS({
      target: { tabId, allFrames: false },
      files: CONTENT_CSS
    });
    await chrome.scripting.executeScript({
      target: { tabId, allFrames: false },
      files: CONTENT_JS
    });
    // Tiny pause so initialization runs
    await sleep(60);
    return { ok: true };
  } catch (err) {
    const msg = (err && err.message) || String(err);
    if (tab.url && tab.url.startsWith('file://')) {
      return {
        ok: false,
        error: 'Enable "Allow access to file URLs" for EdgeInk in brave://extensions to annotate local files.'
      };
    }
    return { ok: false, error: msg };
  }
}

async function sendToTab(tabId, message) {
  const inj = await ensureInjected(tabId);
  if (!inj.ok) return inj;
  try {
    return await chrome.tabs.sendMessage(tabId, message);
  } catch (err) {
    return { ok: false, error: (err && err.message) || String(err) };
  }
}

function setBadge(tabId, text, color) {
  try {
    chrome.action.setBadgeText({ tabId, text: text || '' });
    if (color) {
      chrome.action.setBadgeBackgroundColor({ tabId, color });
    }
  } catch (_) {}
}

function broadcastProgress(payload) {
  chrome.runtime.sendMessage({ type: 'EDGEINK_CAPTURE_PROGRESS', ...payload }).catch(() => {});
}

// Chromium caps captureVisibleTab at ~2 calls/second; pace safely and retry on quota errors.
async function captureVisibleTabSafe(windowId) {
  const maxRetries = 6;
  let lastErr = null;
  for (let attempt = 0; attempt < maxRetries; attempt++) {
    try {
      const dataUrl = await new Promise((resolve, reject) => {
        chrome.tabs.captureVisibleTab(windowId, { format: 'png' }, (url) => {
          if (chrome.runtime.lastError) {
            reject(new Error(chrome.runtime.lastError.message));
          } else if (!url) {
            reject(new Error('Empty capture image returned'));
          } else {
            resolve(url);
          }
        });
      });
      return dataUrl;
    } catch (err) {
      lastErr = err;
      const msg = String(err.message || err);
      if (msg.includes('MAX_CAPTURE_VISIBLE_TAB_CALLS_PER_SECOND') || msg.includes('quota')) {
        await sleep(550 + attempt * 250);
        continue;
      }
      if (msg.includes('Tabs cannot be edited right now')) {
        await sleep(250);
        continue;
      }
      throw err;
    }
  }
  throw lastErr || new Error('Screenshot capture failed after retries');
}

async function runCapture({ tabId, mode = 'full', expandNotes = false }) {
  if (activeCapture) {
    return { ok: false, error: 'A screenshot capture is already in progress.' };
  }

  let tab;
  try {
    tab = tabId ? await chrome.tabs.get(tabId) : (await chrome.tabs.query({ active: true, currentWindow: true }))[0];
  } catch (err) {
    return { ok: false, error: 'Could not locate active tab.' };
  }
  if (!tab || !tab.id) {
    return { ok: false, error: 'No active tab found.' };
  }
  if (isRestrictedUrl(tab.url)) {
    return {
      ok: false,
      error: 'Cannot capture Brave internal pages or the Web Store.'
    };
  }

  const targetTabId = tab.id;
  const windowId = tab.windowId;
  const inj = await ensureInjected(targetTabId);
  if (!inj.ok) return inj;

  const jobId = `cap_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const state = { cancelled: false, tabId: targetTabId, jobId };
  activeCapture = state;

  let prepared = false;
  try {
    setBadge(targetTabId, '...', '#2563eb');
    broadcastProgress({ percent: 2, step: 0, total: 1, status: 'Preparing page...' });

    const prep = await chrome.tabs.sendMessage(targetTabId, {
      type: 'EDGEINK_PREPARE_CAPTURE',
      mode,
      expandNotes: !!expandNotes
    });
    if (!prep || !prep.ok) {
      throw new Error((prep && prep.error) || 'Failed to prepare page for screenshot');
    }
    prepared = true;

    const tiles = [];

    if (mode === 'visible') {
      await sleep(140);
      const dataUrl = await captureVisibleTabSafe(windowId);
      const tile = {
        jobId,
        index: 0,
        dataUrl,
        scrollY: prep.origY || 0,
        scrollX: prep.origX || 0,
        innerWidth: prep.innerWidth,
        innerHeight: prep.innerHeight,
        viewportWidth: prep.viewportWidth,
        viewportHeight: prep.viewportHeight,
        containerTop: prep.containerTop || 0,
        containerLeft: prep.containerLeft || 0,
        containerHeight: prep.containerHeight || prep.innerHeight,
        containerWidth: prep.containerWidth || prep.innerWidth,
        isScrollContainer: !!prep.isScrollContainer,
        isFirst: true,
        isLast: true
      };
      await self.EdgeInkDB.saveTile(tile);
      tiles.push(tile);
      broadcastProgress({ percent: 95, step: 1, total: 1, status: 'Opening preview...' });
    } else {
      // Full-page scroll capture (beginning to end)
      const MAX_TILES = 60;
      const MAX_HEIGHT_CSS = 45000;
      let scrollHeight = Math.min(prep.scrollHeight, MAX_HEIGHT_CSS);
      const overlapCss = 24;
      const stepHeight = Math.max(200, prep.viewportHeight - overlapCss);
      let y = 0;
      let index = 0;
      let capped = prep.scrollHeight > MAX_HEIGHT_CSS;
      let lastActualY = -1;

      // Ensure tab is focused/active in its window
      try {
        await chrome.tabs.update(targetTabId, { active: true });
      } catch (_) {}

      const estTotal = Math.max(1, Math.ceil(scrollHeight / stepHeight));
      let lastShotTime = 0;

      while (index < MAX_TILES) {
        if (state.cancelled) {
          throw new Error('CAPTURE_CANCELLED');
        }

        const isFirst = index === 0;
        const maxScroll = Math.max(0, scrollHeight - prep.viewportHeight);
        const targetY = Math.min(y, maxScroll);
        const isLast = targetY >= maxScroll - 1;

        const scrollRes = await chrome.tabs.sendMessage(targetTabId, {
          type: 'EDGEINK_SCROLL_TO',
          y: targetY,
          isFirst,
          isLast
        });
        if (!scrollRes || !scrollRes.ok) {
          throw new Error('Lost connection to page during scroll capture.');
        }

        const actualY = scrollRes.actualY;
        // Guard against stuck scroll (e.g. non-scrolling iframe page or fixed height)
        if (!isFirst && Math.abs(actualY - lastActualY) < 2) {
          break;
        }
        lastActualY = actualY;

        // Re-check dynamic scrollHeight growth, but respect safety cap
        if (scrollRes.scrollHeight > scrollHeight && scrollRes.scrollHeight <= MAX_HEIGHT_CSS) {
          scrollHeight = scrollRes.scrollHeight;
        } else if (scrollRes.scrollHeight > MAX_HEIGHT_CSS) {
          scrollHeight = MAX_HEIGHT_CSS;
          capped = true;
        }

        // Wait for paint + honor captureVisibleTab rate limit (~560ms between shots)
        const now = Date.now();
        const elapsed = now - lastShotTime;
        const minWait = isFirst ? 180 : Math.max(160, 560 - elapsed);
        await sleep(minWait);

        if (state.cancelled) {
          throw new Error('CAPTURE_CANCELLED');
        }

        const dataUrl = await captureVisibleTabSafe(windowId);
        lastShotTime = Date.now();

        const tile = {
          jobId,
          index,
          dataUrl,
          scrollY: actualY,
          scrollX: 0,
          innerWidth: scrollRes.innerWidth || prep.innerWidth,
          innerHeight: scrollRes.innerHeight || prep.innerHeight,
          viewportWidth: scrollRes.viewportWidth || prep.viewportWidth,
          viewportHeight: scrollRes.viewportHeight || prep.viewportHeight,
          containerTop: scrollRes.containerTop ?? prep.containerTop ?? 0,
          containerLeft: scrollRes.containerLeft ?? prep.containerLeft ?? 0,
          containerHeight: scrollRes.containerHeight || prep.containerHeight || prep.innerHeight,
          containerWidth: scrollRes.containerWidth || prep.containerWidth || prep.innerWidth,
          isScrollContainer: !!prep.isScrollContainer,
          isFirst,
          isLast: actualY >= Math.max(0, scrollHeight - (scrollRes.viewportHeight || prep.viewportHeight)) - 1
        };
        await self.EdgeInkDB.saveTile(tile);
        tiles.push(tile);
        index += 1;

        const dynamicTotal = Math.max(index, Math.ceil(scrollHeight / stepHeight));
        const pct = Math.min(94, Math.round((index / dynamicTotal) * 90) + 4);
        setBadge(targetTabId, `${pct}%`, '#2563eb');
        broadcastProgress({
          percent: pct,
          step: index,
          total: dynamicTotal,
          status: `Capturing section ${index} of ~${dynamicTotal}...`
        });

        if (tile.isLast) break;
        if (index >= MAX_TILES) {
          capped = true;
          break;
        }

        y = actualY + stepHeight;
        if (y > maxScroll && actualY >= maxScroll - 1) break;
      }

      // Update final scrollHeight record
      prep.scrollHeight = Math.max(
        scrollHeight,
        tiles.length ? tiles[tiles.length - 1].scrollY + tiles[tiles.length - 1].viewportHeight : prep.viewportHeight
      );
      prep._capped = capped || !!prep.cappedHeight;
    }

    // Save job metadata
    const job = {
      id: jobId,
      title: tab.title || 'Annotated Webpage',
      url: tab.url || '',
      createdAt: Date.now(),
      mode,
      scrollWidth: prep.innerWidth || prep.viewportWidth,
      scrollHeight: mode === 'visible' ? prep.innerHeight : prep.scrollHeight,
      viewportWidth: prep.viewportWidth,
      viewportHeight: prep.viewportHeight,
      dpr: prep.devicePixelRatio || 1,
      tileCount: tiles.length,
      capped: !!prep._capped,
      isScrollContainer: !!prep.isScrollContainer,
      containerTop: prep.containerTop || 0,
      containerLeft: prep.containerLeft || 0,
      containerHeight: prep.containerHeight || prep.innerHeight,
      containerWidth: prep.containerWidth || prep.innerWidth,
      expandNotes: !!expandNotes,
      note: prep._capped
        ? 'This very tall page was capped to keep your browser fast and memory-safe.'
        : ''
    };
    await self.EdgeInkDB.saveJob(job);
    await self.EdgeInkDB.pruneOldJobs(jobId);

    // Restore webpage immediately BEFORE opening preview tab
    await chrome.tabs.sendMessage(targetTabId, { type: 'EDGEINK_FINISH_CAPTURE' }).catch(() => {});
    prepared = false;

    broadcastProgress({ percent: 100, step: tiles.length, total: tiles.length, status: 'Done! Opening preview...' });
    setBadge(targetTabId, '', '#16a34a');

    // Open viewer tab right next to current tab
    await chrome.tabs.create({
      url: chrome.runtime.getURL(`viewer/screenshot.html?id=${encodeURIComponent(jobId)}`),
      index: tab.index + 1,
      active: true
    });

    return { ok: true, jobId, tileCount: tiles.length };
  } catch (err) {
    const isCancelled = err && err.message === 'CAPTURE_CANCELLED';
    if (prepared) {
      await chrome.tabs.sendMessage(targetTabId, { type: 'EDGEINK_FINISH_CAPTURE' }).catch(() => {});
    }
    setBadge(targetTabId, '', '#dc2626');
    if (isCancelled) {
      await self.EdgeInkDB.deleteJob(jobId).catch(() => {});
      broadcastProgress({ percent: 0, step: 0, total: 1, status: 'Cancelled', cancelled: true });
      return { ok: false, cancelled: true, error: 'Capture cancelled.' };
    }
    const message = (err && err.message) || String(err);
    broadcastProgress({ percent: 0, step: 0, total: 1, status: `Error: ${message}`, error: message });
    return { ok: false, error: message };
  } finally {
    // Restore annotation badge count cleanly
    try {
      const stats = await chrome.tabs.sendMessage(targetTabId, { type: 'EDGEINK_GET_STATS' });
      const cnt = stats && stats.counts ? stats.counts.total : 0;
      setBadge(targetTabId, cnt > 0 ? String(cnt) : '', '#2563eb');
    } catch (_) {
      setBadge(targetTabId, '', '#2563eb');
    }
    activeCapture = null;
  }
}

// Context menus (including right-click Brush Color & Brush Thickness selectors)
const BRUSH_COLORS = [
  { id: 'red', name: 'Red', hex: '#ef4444' },
  { id: 'blue', name: 'Blue', hex: '#2563eb' },
  { id: 'black', name: 'Black', hex: '#0f172a' },
  { id: 'green', name: 'Green', hex: '#16a34a' },
  { id: 'purple', name: 'Purple', hex: '#9333ea' },
  { id: 'orange', name: 'Orange', hex: '#f59e0b' },
  { id: 'yellow', name: 'Yellow', hex: '#ffeb3b' },
  { id: 'white', name: 'White', hex: '#ffffff' }
];

const BRUSH_SIZES = [
  { id: '2', label: 'Fine (2 px)', size: 2 },
  { id: '3', label: 'Thin (3 px)', size: 3 },
  { id: '5', label: 'Medium (5 px)', size: 5 },
  { id: '8', label: 'Thick (8 px)', size: 8 },
  { id: '12', label: 'Extra Thick (12 px)', size: 12 },
  { id: '18', label: 'Bold (18 px)', size: 18 }
];

const MENU_CONTEXTS = ['page', 'selection', 'image'];

function getStoredPrefs() {
  return new Promise((resolve) => {
    chrome.storage.local.get('edgeink_prefs', (res) => {
      resolve((res && res.edgeink_prefs) || {});
    });
  });
}

function saveStoredPrefsPatch(patch) {
  return new Promise((resolve) => {
    chrome.storage.local.get('edgeink_prefs', (res) => {
      const next = { ...((res && res.edgeink_prefs) || {}), ...patch };
      chrome.storage.local.set({ edgeink_prefs: next }, () => resolve(next));
    });
  });
}

async function syncContextMenuChecks() {
  const prefs = await getStoredPrefs();
  const curColor = String(prefs.penColor || '#ef4444').toLowerCase();
  const curSize = Number(prefs.penSize || 3);

  for (const c of BRUSH_COLORS) {
    chrome.contextMenus.update(
      `edgeink-color-${c.id}`,
      { checked: curColor === c.hex.toLowerCase() },
      () => { void chrome.runtime.lastError; }
    );
  }
  for (const s of BRUSH_SIZES) {
    chrome.contextMenus.update(
      `edgeink-size-${s.id}`,
      { checked: curSize === s.size },
      () => { void chrome.runtime.lastError; }
    );
  }
}

function setupContextMenus() {
  chrome.contextMenus.removeAll(() => {
    void chrome.runtime.lastError;
    chrome.contextMenus.create({
      id: 'edgeink-toggle',
      title: 'EdgeInk: Toggle Annotation Toolbar',
      contexts: MENU_CONTEXTS
    });
    chrome.contextMenus.create({
      id: 'edgeink-highlight',
      title: 'EdgeInk: Highlight Selected Text',
      contexts: ['selection']
    });
    chrome.contextMenus.create({
      id: 'edgeink-highlight-comment',
      title: 'EdgeInk: Highlight & Add Comment',
      contexts: ['selection']
    });
    chrome.contextMenus.create({
      id: 'edgeink-sep-brush',
      type: 'separator',
      contexts: MENU_CONTEXTS
    });
    chrome.contextMenus.create({
      id: 'edgeink-brush-color',
      title: 'EdgeInk: Brush Color',
      contexts: MENU_CONTEXTS
    });
    for (const c of BRUSH_COLORS) {
      chrome.contextMenus.create({
        id: `edgeink-color-${c.id}`,
        parentId: 'edgeink-brush-color',
        type: 'radio',
        title: c.name,
        checked: c.id === 'red',
        contexts: MENU_CONTEXTS
      });
    }
    chrome.contextMenus.create({
      id: 'edgeink-brush-size',
      title: 'EdgeInk: Brush Thickness',
      contexts: MENU_CONTEXTS
    });
    for (const s of BRUSH_SIZES) {
      chrome.contextMenus.create({
        id: `edgeink-size-${s.id}`,
        parentId: 'edgeink-brush-size',
        type: 'radio',
        title: s.label,
        checked: s.size === 3,
        contexts: MENU_CONTEXTS
      });
    }
    chrome.contextMenus.create({
      id: 'edgeink-sep',
      type: 'separator',
      contexts: MENU_CONTEXTS
    });
    chrome.contextMenus.create({
      id: 'edgeink-shot-full',
      title: 'EdgeInk: Full-Page Screenshot (with edits)',
      contexts: MENU_CONTEXTS
    });
    chrome.contextMenus.create({
      id: 'edgeink-shot-visible',
      title: 'EdgeInk: Visible Area Screenshot',
      contexts: MENU_CONTEXTS
    });

    syncContextMenuChecks();
  });
}

chrome.runtime.onInstalled.addListener(() => {
  setupContextMenus();
});

chrome.runtime.onStartup.addListener(() => {
  setupContextMenus();
});

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName === 'local' && changes.edgeink_prefs) {
    syncContextMenuChecks();
  }
});

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (!tab || !tab.id) return;
  const menuId = String(info.menuItemId || '');

  if (menuId.startsWith('edgeink-color-')) {
    const picked = BRUSH_COLORS.find((c) => `edgeink-color-${c.id}` === menuId);
    if (picked) {
      await saveStoredPrefsPatch({ penColor: picked.hex });
      await syncContextMenuChecks();
      await sendToTab(tab.id, {
        type: 'EDGEINK_SET_BRUSH',
        color: picked.hex,
        colorName: picked.name
      });
    }
    return;
  }

  if (menuId.startsWith('edgeink-size-')) {
    const picked = BRUSH_SIZES.find((s) => `edgeink-size-${s.id}` === menuId);
    if (picked) {
      await saveStoredPrefsPatch({ penSize: picked.size });
      await syncContextMenuChecks();
      await sendToTab(tab.id, {
        type: 'EDGEINK_SET_BRUSH',
        size: picked.size
      });
    }
    return;
  }

  if (menuId === 'edgeink-toggle') {
    await sendToTab(tab.id, { type: 'EDGEINK_TOGGLE_TOOLBAR' });
  } else if (menuId === 'edgeink-highlight') {
    await sendToTab(tab.id, { type: 'EDGEINK_HIGHLIGHT_SELECTION', openComment: false });
  } else if (menuId === 'edgeink-highlight-comment') {
    await sendToTab(tab.id, { type: 'EDGEINK_HIGHLIGHT_SELECTION', openComment: true });
  } else if (menuId === 'edgeink-shot-full') {
    runCapture({ tabId: tab.id, mode: 'full', expandNotes: false });
  } else if (menuId === 'edgeink-shot-visible') {
    runCapture({ tabId: tab.id, mode: 'visible', expandNotes: false });
  }
});

// Keyboard commands
chrome.commands.onCommand.addListener(async (command) => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab || !tab.id) return;
  if (command === 'toggle-toolbar') {
    await sendToTab(tab.id, { type: 'EDGEINK_TOGGLE_TOOLBAR' });
  } else if (command === 'full-screenshot') {
    runCapture({ tabId: tab.id, mode: 'full', expandNotes: false });
  } else if (command === 'visible-screenshot') {
    runCapture({ tabId: tab.id, mode: 'visible', expandNotes: false });
  }
});

// Runtime messages
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || !msg.type) return false;

  if (msg.type === 'EDGEINK_ENSURE_INJECTED') {
    ensureInjected(msg.tabId).then(sendResponse);
    return true;
  }

  if (msg.type === 'EDGEINK_START_CAPTURE') {
    const tabId = msg.tabId || (sender.tab && sender.tab.id);
    runCapture({
      tabId,
      mode: msg.mode || 'full',
      expandNotes: !!msg.expandNotes
    }).then(sendResponse);
    return true;
  }

  if (msg.type === 'EDGEINK_CANCEL_CAPTURE') {
    if (activeCapture) {
      activeCapture.cancelled = true;
      sendResponse({ ok: true });
    } else {
      sendResponse({ ok: false });
    }
    return false;
  }

  if (msg.type === 'EDGEINK_CAPTURE_STATUS') {
    sendResponse({ active: !!activeCapture });
    return false;
  }

  if (msg.type === 'EDGEINK_BADGE_UPDATE') {
    const tabId = msg.tabId || (sender.tab && sender.tab.id);
    if (tabId && !activeCapture) {
      const count = Number(msg.count) || 0;
      setBadge(tabId, count > 0 ? String(count > 99 ? '99+' : count) : '', '#2563eb');
    }
    sendResponse({ ok: true });
    return false;
  }

  // Persistent local IndexedDB annotation database handlers
  if (msg.type === 'EDGEINK_DB_LOAD_PAGE') {
    self.EdgeInkAnnotationsDB.getPage(msg.url)
      .then((record) => sendResponse({ ok: true, record }))
      .catch((err) => sendResponse({ ok: false, error: String(err.message || err) }));
    return true;
  }

  if (msg.type === 'EDGEINK_DB_SAVE_PAGE') {
    self.EdgeInkAnnotationsDB.savePage({
      url: msg.url,
      title: msg.title,
      items: msg.items,
      updatedAt: Date.now()
    })
      .then((res) => sendResponse(res))
      .catch((err) => sendResponse({ ok: false, error: String(err.message || err) }));
    return true;
  }

  if (msg.type === 'EDGEINK_DB_LIST_PAGES') {
    self.EdgeInkAnnotationsDB.getAllPages({ includeItems: !!msg.includeItems })
      .then((pages) => sendResponse({ ok: true, pages }))
      .catch((err) => sendResponse({ ok: false, error: String(err.message || err) }));
    return true;
  }

  if (msg.type === 'EDGEINK_DB_DELETE_PAGE') {
    self.EdgeInkAnnotationsDB.deletePage(msg.url)
      .then(() => sendResponse({ ok: true }))
      .catch((err) => sendResponse({ ok: false, error: String(err.message || err) }));
    return true;
  }

  if (msg.type === 'EDGEINK_DB_STATS') {
    self.EdgeInkAnnotationsDB.getStats()
      .then((stats) => sendResponse({ ok: true, ...stats }))
      .catch((err) => sendResponse({ ok: false, error: String(err.message || err) }));
    return true;
  }

  if (msg.type === 'EDGEINK_DB_EXPORT_ALL') {
    self.EdgeInkAnnotationsDB.exportAll()
      .then((data) => sendResponse({ ok: true, data }))
      .catch((err) => sendResponse({ ok: false, error: String(err.message || err) }));
    return true;
  }

  if (msg.type === 'EDGEINK_DB_IMPORT_ALL') {
    self.EdgeInkAnnotationsDB.importAll(msg.payload || msg.pages)
      .then((res) => sendResponse(res))
      .catch((err) => sendResponse({ ok: false, error: String(err.message || err) }));
    return true;
  }

  if (msg.type === 'EDGEINK_DB_UPDATE_META') {
    self.EdgeInkAnnotationsDB.updatePageMeta(msg.url, msg.patch || {})
      .then((res) => sendResponse(res))
      .catch((err) => sendResponse({ ok: false, error: String(err.message || err) }));
    return true;
  }

  if (msg.type === 'EDGEINK_DB_GET_LIBRARY') {
    self.EdgeInkAnnotationsDB.getLibrary({ includeItems: msg.includeItems !== false })
      .then((data) => sendResponse({ ok: true, ...data }))
      .catch((err) => sendResponse({ ok: false, error: String(err.message || err) }));
    return true;
  }

  if (msg.type === 'EDGEINK_DB_LIST_FOLDERS') {
    self.EdgeInkAnnotationsDB.listFolders()
      .then((folders) => sendResponse({ ok: true, folders }))
      .catch((err) => sendResponse({ ok: false, error: String(err.message || err) }));
    return true;
  }

  if (msg.type === 'EDGEINK_DB_CREATE_FOLDER') {
    self.EdgeInkAnnotationsDB.createFolder({
      name: msg.name,
      parentId: msg.parentId || null,
      color: msg.color || '#2563eb'
    })
      .then((res) => sendResponse(res))
      .catch((err) => sendResponse({ ok: false, error: String(err.message || err) }));
    return true;
  }

  if (msg.type === 'EDGEINK_DB_UPDATE_FOLDER') {
    self.EdgeInkAnnotationsDB.updateFolder(msg.id, msg.patch || {})
      .then((res) => sendResponse(res))
      .catch((err) => sendResponse({ ok: false, error: String(err.message || err) }));
    return true;
  }

  if (msg.type === 'EDGEINK_DB_DELETE_FOLDER') {
    self.EdgeInkAnnotationsDB.deleteFolder(msg.id)
      .then((res) => sendResponse(res))
      .catch((err) => sendResponse({ ok: false, error: String(err.message || err) }));
    return true;
  }

  if (msg.type === 'EDGEINK_DB_SAVE_SNAPSHOT') {
    self.EdgeInkAnnotationsDB.saveSnapshot(msg.snapshot || {
      url: msg.url,
      title: msg.title,
      text: msg.text,
      html: msg.html,
      wordCount: msg.wordCount,
      byteSize: msg.byteSize,
      capturedAt: Date.now()
    })
      .then((res) => sendResponse(res))
      .catch((err) => sendResponse({ ok: false, error: String(err.message || err) }));
    return true;
  }

  if (msg.type === 'EDGEINK_DB_GET_SNAPSHOT') {
    self.EdgeInkAnnotationsDB.getSnapshot(msg.url)
      .then((snapshot) => sendResponse({ ok: true, snapshot }))
      .catch((err) => sendResponse({ ok: false, error: String(err.message || err) }));
    return true;
  }

  if (msg.type === 'EDGEINK_DB_DELETE_SNAPSHOT') {
    self.EdgeInkAnnotationsDB.deleteSnapshot(msg.url)
      .then((res) => sendResponse(res))
      .catch((err) => sendResponse({ ok: false, error: String(err.message || err) }));
    return true;
  }

  if (msg.type === 'EDGEINK_DB_LIST_SNAPSHOTS') {
    self.EdgeInkAnnotationsDB.listSnapshots()
      .then((snapshots) => sendResponse({ ok: true, snapshots }))
      .catch((err) => sendResponse({ ok: false, error: String(err.message || err) }));
    return true;
  }

  if (msg.type === 'EDGEINK_OPEN_LIBRARY') {
    const libUrl = chrome.runtime.getURL('library/library.html');
    chrome.tabs.query({ url: libUrl + '*' }, (tabs) => {
      if (tabs && tabs.length > 0 && tabs[0].id) {
        chrome.tabs.update(tabs[0].id, { active: true });
        if (tabs[0].windowId) {
          chrome.windows.update(tabs[0].windowId, { focused: true }).catch(() => {});
        }
        sendResponse({ ok: true, tabId: tabs[0].id });
      } else {
        chrome.tabs.create({ url: libUrl, active: true }, (tab) => {
          sendResponse({ ok: true, tabId: tab && tab.id });
        });
      }
    });
    return true;
  }

  if (msg.type === 'EDGEINK_DOWNLOAD_DATAURL') {
    chrome.downloads.download(
      {
        url: msg.dataUrl,
        filename: msg.filename || 'edgeink-export.pdf',
        saveAs: !!msg.saveAs,
        conflictAction: 'uniquify'
      },
      (downloadId) => {
        if (chrome.runtime.lastError || typeof downloadId !== 'number') {
          sendResponse({ ok: false, error: (chrome.runtime.lastError && chrome.runtime.lastError.message) || 'Download failed' });
          return;
        }
        // Poll briefly for resolved full path
        const checkDone = (tries = 0) => {
          chrome.downloads.search({ id: downloadId }, (items) => {
            const it = items && items[0];
            if (it && (it.state === 'complete' || it.state === 'interrupted' || tries >= 20)) {
              const fullPath = (it && it.filename) || msg.filename || '';
              if (it && it.state === 'complete' && fullPath) {
                const idx = Math.max(fullPath.lastIndexOf('/'), fullPath.lastIndexOf('\\'));
                chrome.storage.local.set({
                  edgeink_last_download: {
                    downloadId,
                    filename: fullPath,
                    folder: idx > 0 ? fullPath.slice(0, idx) : fullPath,
                    pageTitle: msg.title || 'EdgeInk Export',
                    mode: msg.kind || 'export',
                    savedAt: Date.now()
                  }
                });
              }
              sendResponse({
                ok: !it || it.state !== 'interrupted',
                downloadId,
                filename: fullPath,
                error: it && it.state === 'interrupted' ? it.error : undefined
              });
              return;
            }
            setTimeout(() => checkDone(tries + 1), 150);
          });
        };
        checkDone(0);
      }
    );
    return true;
  }

  return false;
});
