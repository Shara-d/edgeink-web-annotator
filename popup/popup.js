/* EdgeInk Popup Script */
'use strict';

let activeTabId = null;
let toolbarVisible = false;
let overlayVisible = true;

const $ = (id) => document.getElementById(id);

function showError(msg) {
  const box = $('error-box');
  if (!msg) {
    box.classList.add('hidden');
    box.textContent = '';
    return;
  }
  box.textContent = msg;
  box.classList.remove('hidden');
}

function setProgress(pct, status, visible) {
  const box = $('progress-box');
  if (!visible) {
    box.classList.add('hidden');
    $('shot-full-btn').disabled = false;
    $('shot-vis-btn').disabled = false;
    return;
  }
  box.classList.remove('hidden');
  $('prog-fill').style.width = `${Math.max(0, Math.min(100, pct || 0))}%`;
  $('prog-pct').textContent = `${Math.round(pct || 0)}%`;
  $('prog-text').textContent = status || 'Capturing...';
  $('shot-full-btn').disabled = true;
  $('shot-vis-btn').disabled = true;
}

async function ensureAndSend(msg) {
  if (!activeTabId) return { ok: false, error: 'No active tab.' };
  const inj = await chrome.runtime.sendMessage({ type: 'EDGEINK_ENSURE_INJECTED', tabId: activeTabId });
  if (!inj || !inj.ok) {
    return inj || { ok: false, error: 'Cannot run on this page.' };
  }
  try {
    return await chrome.tabs.sendMessage(activeTabId, msg);
  } catch (err) {
    return { ok: false, error: (err && err.message) || String(err) };
  }
}

function updateStatsUI(stats) {
  if (!stats || !stats.ok) return;
  toolbarVisible = !!stats.visible;
  overlayVisible = stats.overlayVisible !== false;

  const total = (stats.counts && stats.counts.total) || 0;
  const pill = $('count-pill');
  pill.textContent = `${total} edit${total === 1 ? '' : 's'}`;
  pill.classList.toggle('has-items', total > 0);

  const btn = $('toggle-bar-btn');
  btn.classList.toggle('active', toolbarVisible);
  $('toggle-bar-label').textContent = toolbarVisible ? 'Hide Annotation Toolbar' : 'Open Annotation Toolbar';
  $('eye-btn').textContent = overlayVisible ? 'Hide Edits' : 'Show Edits';

  if (stats.counts) {
    const c = stats.counts;
    const mk = (c.highlight || 0) + (c.underline || 0) + (c.strikethrough || 0);
    const dr = (c.pen || 0) + (c.marker || 0) + (c.shape || 0);
    const parts = [];
    if (mk) parts.push(`${mk} markup`);
    if (dr) parts.push(`${dr} ink`);
    if (c.note) parts.push(`${c.note} note${c.note === 1 ? '' : 's'}`);
    if (c.text) parts.push(`${c.text} text`);
    $('stats-line').textContent = parts.length
      ? `${parts.join(' · ')} · Saved in Local DB`
      : 'Local IndexedDB ready · 100% offline';
  }
}

async function init() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab || !tab.id) {
    showError('No active browser tab found.');
    return;
  }
  activeTabId = tab.id;

  // Restore expand-notes preference & show last saved screenshot path
  chrome.storage.local.get(['edgeink_prefs', 'edgeink_last_download'], (res) => {
    const prefs = (res && res.edgeink_prefs) || {};
    $('expand-notes-chk').checked = !!prefs.expandNotesOnCapture;
    updateSavedLocUI(res && res.edgeink_last_download);
  });

  // Check if a capture is currently running
  const capStatus = await chrome.runtime.sendMessage({ type: 'EDGEINK_CAPTURE_STATUS' });
  if (capStatus && capStatus.active) {
    setProgress(10, 'Capture in progress...', true);
  }

  // Ping page
  const stats = await ensureAndSend({ type: 'EDGEINK_GET_STATS' });
  if (!stats || !stats.ok) {
    showError((stats && stats.error) || 'Cannot annotate this page.');
    return;
  }
  updateStatsUI(stats);
  loadQuickLibrary(stats.url);
}

// Listen for background capture progress
chrome.runtime.onMessage.addListener((msg) => {
  if (!msg || msg.type !== 'EDGEINK_CAPTURE_PROGRESS') return;
  if (msg.error) {
    setProgress(0, '', false);
    showError(msg.error);
  } else if (msg.cancelled) {
    setProgress(0, '', false);
  } else {
    showError('');
    setProgress(msg.percent, msg.status, msg.percent < 100);
    if (msg.percent >= 100) {
      setTimeout(() => window.close(), 350);
    }
  }
});

// UI Actions
$('toggle-bar-btn').addEventListener('click', async () => {
  showError('');
  const res = await ensureAndSend({ type: 'EDGEINK_TOGGLE_TOOLBAR' });
  if (!res || !res.ok) {
    showError((res && res.error) || 'Could not open toolbar.');
    return;
  }
  const stats = await ensureAndSend({ type: 'EDGEINK_GET_STATS' });
  updateStatsUI(stats);
  if (res.visible) window.close();
});

document.querySelectorAll('.tool-tile').forEach((tile) => {
  tile.addEventListener('click', async () => {
    showError('');
    const tool = tile.dataset.tool;
    const res = await ensureAndSend({ type: 'EDGEINK_SET_TOOL', tool });
    if (!res || !res.ok) {
      showError((res && res.error) || 'Could not activate tool.');
      return;
    }
    window.close();
  });
});

$('expand-notes-chk').addEventListener('change', (e) => {
  chrome.storage.local.get('edgeink_prefs', (res) => {
    const prefs = (res && res.edgeink_prefs) || {};
    prefs.expandNotesOnCapture = e.target.checked;
    chrome.storage.local.set({ edgeink_prefs: prefs });
  });
});

function startCapture(mode) {
  showError('');
  const expandNotes = $('expand-notes-chk').checked;
  setProgress(2, mode === 'full' ? 'Starting full-page scroll capture...' : 'Capturing visible area...', true);
  chrome.runtime.sendMessage(
    { type: 'EDGEINK_START_CAPTURE', mode, expandNotes, tabId: activeTabId },
    (res) => {
      if (chrome.runtime.lastError) {
        setProgress(0, '', false);
        showError(chrome.runtime.lastError.message);
        return;
      }
      if (res && !res.ok && !res.cancelled) {
        setProgress(0, '', false);
        showError(res.error || 'Capture failed.');
      }
    }
  );
}

$('shot-full-btn').addEventListener('click', () => startCapture('full'));
$('shot-vis-btn').addEventListener('click', () => startCapture('visible'));
$('cancel-cap-btn').addEventListener('click', () => {
  chrome.runtime.sendMessage({ type: 'EDGEINK_CANCEL_CAPTURE' });
});

$('sidebar-btn').addEventListener('click', async () => {
  await ensureAndSend({ type: 'EDGEINK_TOGGLE_SIDEBAR' });
  window.close();
});

$('eye-btn').addEventListener('click', async () => {
  const res = await ensureAndSend({ type: 'EDGEINK_TOGGLE_OVERLAY' });
  if (res && res.ok) {
    const stats = await ensureAndSend({ type: 'EDGEINK_GET_STATS' });
    updateStatsUI(stats);
  }
});

$('export-pdf-btn').addEventListener('click', async () => {
  await ensureAndSend({ type: 'EDGEINK_EXPORT_PDF' });
  window.close();
});

$('export-md-btn').addEventListener('click', async () => {
  await ensureAndSend({ type: 'EDGEINK_EXPORT_NOTES', format: 'markdown' });
});


let lastDownloadInfo = null;

function updateSavedLocUI(info) {
  lastDownloadInfo = info || null;
  const label = $('saved-loc-label');
  const pathEl = $('saved-loc-path');
  const btn = $('show-saved-btn');
  if (!label || !pathEl || !btn) return;

  if (info && info.filename) {
    label.textContent = 'Last saved screenshot';
    pathEl.textContent = info.filename;
    pathEl.title = info.filename;
    btn.textContent = 'Show';
  } else {
    label.textContent = 'Screenshot save location';
    pathEl.textContent = "Browser Downloads folder (Save As… in preview)";
    pathEl.title = "Screenshots open in Preview first where you can download to Downloads or pick a folder with Save As.";
    btn.textContent = 'Folder';
  }
}

$('show-saved-btn').addEventListener('click', () => {
  if (!chrome.downloads) return;
  if (lastDownloadInfo && typeof lastDownloadInfo.downloadId === 'number') {
    chrome.downloads.show(lastDownloadInfo.downloadId);
  } else if (typeof chrome.downloads.showDefaultFolder === 'function') {
    chrome.downloads.showDefaultFolder();
  }
});


let currentNormUrl = null;

function escHtml(s) {
  return String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function loadQuickLibrary(curUrl) {
  currentNormUrl = curUrl || null;
  chrome.runtime.sendMessage({ type: 'EDGEINK_DB_GET_LIBRARY', includeItems: false }, (res) => {
    const listEl = $('quick-lib-list');
    const nameRow = $('cur-name-row');
    const nameInput = $('cur-page-name-input');
    if (!listEl) return;

    const pages = (res && res.ok && Array.isArray(res.pages)) ? res.pages : [];
    const curRec = currentNormUrl ? pages.find((p) => p.url === currentNormUrl) : null;
    if (curRec && nameRow && nameInput) {
      nameRow.classList.remove('hidden');
      nameInput.value = curRec.customName || '';
    } else if (nameRow) {
      nameRow.classList.add('hidden');
    }

    if (!pages.length) {
      listEl.innerHTML = '<div class="qlib-empty">No saved pages yet — annotate any page to save it here.</div>';
      return;
    }

    const top = pages.slice(0, 5);
    listEl.innerHTML = top.map((p) => {
      const label = (p.customName && p.customName.trim()) || p.title || p.url;
      const dot = p.badgeColor || '#64748b';
      return `<div class="qlib-item" data-open-url="${escHtml(p.url)}" title="${escHtml(p.url)}">
        <span class="qlib-dot" style="background:${escHtml(dot)};"></span>
        <span class="qlib-name">${p.pinned ? '📌 ' : ''}${escHtml(label)}</span>
        <span class="qlib-cnt">${p.count}</span>
      </div>`;
    }).join('');

    listEl.querySelectorAll('[data-open-url]').forEach((row) => {
      row.addEventListener('click', () => {
        chrome.tabs.create({ url: row.dataset.openUrl, active: true });
      });
    });
  });
}

const saveSnapBtn = $('save-snapshot-btn');
if (saveSnapBtn) {
  saveSnapBtn.addEventListener('click', async () => {
    if (!activeTabId) return;
    const labelSpan = saveSnapBtn.querySelector('span');
    if (labelSpan) labelSpan.textContent = 'Saving snapshot...';
    saveSnapBtn.disabled = true;
    try {
      const ok = await ensureAndSend({ type: 'EDGEINK_CAPTURE_SNAPSHOT' });
      if (ok && ok.ok) {
        if (labelSpan) labelSpan.textContent = 'Snapshot Saved ✓';
        if (currentNormUrl) loadQuickLibrary(currentNormUrl);
      } else {
        if (labelSpan) labelSpan.textContent = 'Snapshot failed';
      }
    } catch (_) {
      if (labelSpan) labelSpan.textContent = 'Snapshot failed';
    }
    setTimeout(() => {
      if (labelSpan) labelSpan.textContent = 'Save Offline Snapshot';
      saveSnapBtn.disabled = false;
    }, 1800);
  });
}

$('open-lib-btn').addEventListener('click', () => {
  chrome.runtime.sendMessage({ type: 'EDGEINK_OPEN_LIBRARY' }, () => window.close());
});

$('cur-page-name-input').addEventListener('change', (e) => {
  if (!currentNormUrl) return;
  const val = e.target.value.trim();
  chrome.runtime.sendMessage({
    type: 'EDGEINK_DB_UPDATE_META',
    url: currentNormUrl,
    patch: { customName: val }
  }, () => loadQuickLibrary(currentNormUrl));
});

init();
