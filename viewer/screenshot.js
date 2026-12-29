/* EdgeInk Screenshot Stitcher, Previewer & Exporter (PNG / JPG / PDF / Clipboard) with Saved-Location Tracking */
'use strict';

const $ = (id) => document.getElementById(id);

const MAX_CHUNK_HEIGHT_PX = 16000; // Well below Chromium's canvas height ceiling (~32767px)
const MAX_TOTAL_PIXELS = 120_000_000; // Safe memory budget per chunk

let currentJob = null;
let stitchedCanvases = [];
let zoomMode = 'fit'; // 'fit' | number (e.g. 0.5, 1.0, 1.5)
let toastTimer = null;
let lastSaved = null; // { downloadId, filename, savedAt }

function showToast(msg, ms = 2600) {
  const el = $('toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), ms);
}

function showBanner(msg) {
  const el = $('banner');
  if (!msg) {
    el.classList.add('hidden');
    return;
  }
  el.textContent = msg;
  el.classList.remove('hidden');
}

function updateSaveBar(savedInfo) {
  const bar = $('save-bar');
  const badge = $('save-status-badge');
  const pathText = $('save-path-text');
  const actions = $('save-bar-actions');

  if (!savedInfo || !savedInfo.filename) {
    bar.classList.remove('saved');
    badge.textContent = 'Destination';
    pathText.textContent = "Your browser's default Downloads folder (toggle Save As… above to pick another folder)";
    pathText.title = '';
    actions.classList.add('hidden');
    return;
  }

  lastSaved = savedInfo;
  bar.classList.add('saved');
  badge.textContent = 'Saved to';
  pathText.textContent = savedInfo.filename;
  pathText.title = savedInfo.filename;
  actions.classList.remove('hidden');
}

function extractFolder(fullPath) {
  if (!fullPath) return '';
  const idx = Math.max(fullPath.lastIndexOf('/'), fullPath.lastIndexOf('\\'));
  return idx > 0 ? fullPath.slice(0, idx) : fullPath;
}

function safeSlug(title) {
  return (title || 'edgeink-screenshot')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 56) || 'edgeink-screenshot';
}

function loadImage(dataUrl) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Failed to decode captured tile image.'));
    img.src = dataUrl;
  });
}

function formatBytes(n) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

function applyZoom() {
  if (!stitchedCanvases.length) return;
  const availW = Math.max(320, $('stage').clientWidth - 56);
  stitchedCanvases.forEach((canvas) => {
    if (zoomMode === 'fit') {
      const displayW = Math.min(canvas.width, availW);
      canvas.style.width = `${Math.round(displayW)}px`;
      canvas.style.height = 'auto';
    } else {
      canvas.style.width = `${Math.round(canvas.width * zoomMode)}px`;
      canvas.style.height = 'auto';
    }
  });
  $('zoom-label').textContent = zoomMode === 'fit' ? 'Fit' : `${Math.round(zoomMode * 100)}%`;
}

function waitForDownloadComplete(downloadId, timeoutMs = 15000) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (item) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (chrome.downloads && chrome.downloads.onChanged) {
        chrome.downloads.onChanged.removeListener(onChanged);
      }
      resolve(item || null);
    };

    const query = () => {
      chrome.downloads.search({ id: downloadId }, (items) => {
        if (chrome.runtime.lastError) return;
        const item = items && items[0];
        if (!item) return;
        if (item.state === 'complete' || item.state === 'interrupted') {
          finish(item);
        }
      });
    };

    const onChanged = (delta) => {
      if (!delta || delta.id !== downloadId) return;
      if (delta.state && (delta.state.current === 'complete' || delta.state.current === 'interrupted')) {
        query();
      }
    };

    if (chrome.downloads && chrome.downloads.onChanged) {
      chrome.downloads.onChanged.addListener(onChanged);
    }

    const timer = setTimeout(() => {
      chrome.downloads.search({ id: downloadId }, (items) => finish(items && items[0]));
    }, timeoutMs);

    // Check immediately in case download already finished synchronously
    query();
  });
}

async function saveBlobWithLocation(blob, filename) {
  const saveAs = !!($('save-as-chk') && $('save-as-chk').checked);
  const url = URL.createObjectURL(blob);

  if (!chrome.downloads || typeof chrome.downloads.download !== 'function') {
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
    updateSaveBar({ downloadId: null, filename: `Downloads/${filename}`, savedAt: Date.now() });
    return { ok: true, filename: `Downloads/${filename}`, downloadId: null };
  }

  try {
    const downloadId = await new Promise((resolve, reject) => {
      chrome.downloads.download(
        {
          url,
          filename,
          saveAs,
          conflictAction: 'uniquify'
        },
        (id) => {
          if (chrome.runtime.lastError) {
            reject(new Error(chrome.runtime.lastError.message));
          } else if (typeof id !== 'number') {
            reject(new Error('Download was cancelled or could not start.'));
          } else {
            resolve(id);
          }
        }
      );
    });

    const item = await waitForDownloadComplete(downloadId);
    setTimeout(() => URL.revokeObjectURL(url), 3000);

    if (item && item.state === 'interrupted') {
      const reason = item.error === 'USER_CANCELED' ? 'Save cancelled.' : `Download interrupted (${item.error || 'unknown'}).`;
      return { ok: false, cancelled: item.error === 'USER_CANCELED', error: reason };
    }

    const finalPath = (item && item.filename) || filename;
    const savedRecord = {
      downloadId,
      filename: finalPath,
      folder: extractFolder(finalPath),
      pageTitle: (currentJob && currentJob.title) || 'Screenshot',
      mode: (currentJob && currentJob.mode) || 'full',
      savedAt: Date.now()
    };

    chrome.storage.local.set({ edgeink_last_download: savedRecord });
    updateSaveBar(savedRecord);
    return { ok: true, downloadId, filename: finalPath };
  } catch (err) {
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    const msg = (err && err.message) || String(err);
    return { ok: false, cancelled: /cancel/i.test(msg), error: msg };
  }
}

function canvasToBlob(canvas, mime, quality) {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (blob) resolve(blob);
        else reject(new Error('Browser could not encode canvas image.'));
      },
      mime,
      quality
    );
  });
}

async function stitchTiles(job, tiles) {
  if (!tiles.length) {
    throw new Error('No screenshot tiles were found for this capture.');
  }

  $('loading-text').textContent = `Decoding ${tiles.length} captured section${tiles.length === 1 ? '' : 's'}...`;

  const firstImg = await loadImage(tiles[0].dataUrl);
  const baseViewportW = tiles[0].innerWidth || tiles[0].viewportWidth || job.viewportWidth || firstImg.naturalWidth;
  const nativeScale = firstImg.naturalWidth / baseViewportW;

  // Visible mode uses exact first tile height
  if (job.mode === 'visible') {
    const c = document.createElement('canvas');
    c.width = firstImg.naturalWidth;
    c.height = firstImg.naturalHeight;
    const ctx = c.getContext('2d');
    ctx.drawImage(firstImg, 0, 0);
    return [c];
  }

  const isInnerScroller = !!job.isScrollContainer;
  const containerTopCss = isInnerScroller ? (job.containerTop || tiles[0].containerTop || 0) : 0;
  const containerHeightCss = isInnerScroller
    ? (job.containerHeight || tiles[0].viewportHeight || job.viewportHeight)
    : (tiles[0].innerHeight || tiles[0].viewportHeight || job.viewportHeight);
  const containerTopPx = Math.round(containerTopCss * nativeScale);

  // Determine total logical height covered by tiles
  let totalCssH = 0;
  for (const t of tiles) {
    const tHeight = isInnerScroller
      ? (t.containerHeight || t.viewportHeight || containerHeightCss)
      : (t.innerHeight || t.viewportHeight || job.viewportHeight);
    const tEnd = (isInnerScroller ? containerTopCss : 0) + (t.scrollY || 0) + tHeight;
    if (tEnd > totalCssH) totalCssH = tEnd;
  }

  // Compute safe pixel output width & scale
  const outWidth = firstImg.naturalWidth;
  const fullHeightPx = Math.max(firstImg.naturalHeight, Math.round(totalCssH * nativeScale));

  // Auto-chunk if taller than Chromium's safe canvas limit
  const maxChunkByArea = Math.floor(MAX_TOTAL_PIXELS / Math.max(1, outWidth));
  const chunkMaxH = Math.max(2000, Math.min(MAX_CHUNK_HEIGHT_PX, maxChunkByArea));

  const chunks = [];
  for (let startY = 0; startY < fullHeightPx; startY += chunkMaxH) {
    const h = Math.min(chunkMaxH, fullHeightPx - startY);
    const c = document.createElement('canvas');
    c.width = outWidth;
    c.height = h;
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, outWidth, h);
    chunks.push({ canvas: c, ctx, startY, endY: startY + h });
  }

  // Paint tiles sequentially from top to bottom, cropping overlaps cleanly so no seam/double-edge appears
  let paintedBottomPx = 0;
  for (let i = 0; i < tiles.length; i++) {
    $('loading-text').textContent = `Stitching section ${i + 1} of ${tiles.length}...`;
    const tile = tiles[i];
    const img = i === 0 ? firstImg : await loadImage(tile.dataUrl);
    const tileScale = img.naturalWidth / (tile.innerWidth || tile.viewportWidth || baseViewportW);

    let tileTopPx;
    let srcStartPx = 0;
    let drawHeightPx;

    if (isInnerScroller && i > 0) {
      // Crop out any fixed header above the scrolling container on subsequent tiles
      const cTopCss = tile.containerTop ?? containerTopCss;
      const cHeightCss = tile.containerHeight || tile.viewportHeight || containerHeightCss;
      srcStartPx = Math.round(cTopCss * tileScale);
      tileTopPx = Math.round((cTopCss + (tile.scrollY || 0)) * nativeScale);
      drawHeightPx = Math.round(cHeightCss * nativeScale);
    } else if (isInnerScroller && i === 0) {
      tileTopPx = 0;
      const cHeightCss = (tile.containerTop ?? containerTopCss) + (tile.containerHeight || tile.viewportHeight || containerHeightCss);
      drawHeightPx = Math.min(img.naturalHeight, Math.round(cHeightCss * nativeScale));
    } else {
      tileTopPx = Math.round((tile.scrollY || 0) * nativeScale);
      drawHeightPx = Math.round((img.naturalHeight / tileScale) * nativeScale);
    }

    const tileBottomPx = Math.min(fullHeightPx, tileTopPx + drawHeightPx);

    // Only draw pixels below already-painted region (prevents overlap tearing)
    const effectiveTopPx = i === 0 ? 0 : Math.max(tileTopPx, paintedBottomPx);
    if (effectiveTopPx >= tileBottomPx) continue;

    const srcY = srcStartPx + Math.round(((effectiveTopPx - tileTopPx) / nativeScale) * tileScale);
    const srcH = Math.max(1, Math.min(img.naturalHeight - srcY, Math.round(((tileBottomPx - effectiveTopPx) / nativeScale) * tileScale)));

    // Distribute slice across any chunk canvases it intersects
    for (const ch of chunks) {
      const ovTop = Math.max(effectiveTopPx, ch.startY);
      const ovBot = Math.min(tileBottomPx, ch.endY);
      if (ovBot <= ovTop) continue;

      const fracStart = (ovTop - effectiveTopPx) / (tileBottomPx - effectiveTopPx);
      const fracEnd = (ovBot - effectiveTopPx) / (tileBottomPx - effectiveTopPx);
      const sy = srcY + fracStart * srcH;
      const sh = Math.max(1, (fracEnd - fracStart) * srcH);

      ch.ctx.drawImage(
        img,
        0,
        sy,
        img.naturalWidth,
        sh,
        0,
        ovTop - ch.startY,
        outWidth,
        ovBot - ovTop
      );
    }

    paintedBottomPx = Math.max(paintedBottomPx, tileBottomPx);
  }

  return chunks.map((c) => c.canvas);
}

async function init() {
  // Restore Save As preference & show previous save folder hint
  chrome.storage.local.get(['edgeink_prefs', 'edgeink_last_download'], (res) => {
    const prefs = (res && res.edgeink_prefs) || {};
    if ($('save-as-chk')) {
      $('save-as-chk').checked = !!prefs.saveAsPrompt;
    }
    const prev = res && res.edgeink_last_download;
    if (prev && prev.folder) {
      $('save-path-text').textContent = `Default: ${prev.folder} (toggle Save As… above to pick another folder)`;
      $('save-path-text').title = prev.folder;
    }
  });

  const params = new URLSearchParams(location.search);
  const jobId = params.get('id');
  if (!jobId) {
    $('loading').textContent = 'Missing capture ID. Take a screenshot from the EdgeInk popup or toolbar.';
    return;
  }

  try {
    const job = await window.EdgeInkDB.getJob(jobId);
    if (!job) {
      $('loading').textContent = 'This screenshot preview has expired or was cleared.';
      return;
    }
    currentJob = job;
    $('page-title').textContent = job.title || 'Annotated Webpage';
    document.title = `EdgeInk — ${job.title || 'Screenshot'}`;

    const tiles = await window.EdgeInkDB.getTiles(jobId);
    stitchedCanvases = await stitchTiles(job, tiles);

    $('loading').classList.add('hidden');
    const stack = $('canvas-stack');
    stack.innerHTML = '';

    const totalH = stitchedCanvases.reduce((acc, c) => acc + c.height, 0);
    const width = stitchedCanvases[0].width;
    const isSplit = stitchedCanvases.length > 1;
    const slug = safeSlug(job.title);

    stitchedCanvases.forEach((canvas, idx) => {
      const wrap = document.createElement('div');
      wrap.className = 'chunk-wrap';
      wrap.appendChild(canvas);

      if (isSplit) {
        const bar = document.createElement('div');
        bar.className = 'chunk-bar';
        bar.innerHTML = `<span>Part ${idx + 1} of ${stitchedCanvases.length} (${canvas.width} × ${canvas.height} px)</span>`;
        const dlBtn = document.createElement('button');
        dlBtn.className = 'chunk-dl';
        dlBtn.textContent = `Download Part ${idx + 1} PNG`;
        dlBtn.addEventListener('click', async () => {
          const blob = await canvasToBlob(canvas, 'image/png');
          const res = await saveBlobWithLocation(blob, `${slug}-part${idx + 1}.png`);
          if (res.ok) showToast(`Saved Part ${idx + 1} PNG (${formatBytes(blob.size)})`);
          else if (!res.cancelled) showToast('PNG export failed: ' + res.error, 3500);
        });
        bar.appendChild(dlBtn);
        wrap.appendChild(bar);
      }
      stack.appendChild(wrap);
    });

    const partsNote = isSplit ? ` · Split into ${stitchedCanvases.length} seamless parts (PDF merges all)` : '';
    $('page-meta').textContent = `${width} × ${totalH} px · ${tiles.length} tile${tiles.length === 1 ? '' : 's'}${partsNote}`;

    if (job.note) {
      showBanner(job.note);
    } else if (isSplit) {
      showBanner('This extra-tall page was automatically split into seamless PNG parts so Brave never blanks out the canvas. Use PDF to download everything in one file.');
    }

    $('copy-btn').disabled = isSplit;
    $('dl-png-btn').disabled = false;
    $('dl-jpg-btn').disabled = false;
    $('dl-pdf-btn').disabled = false;

    if (isSplit) {
      $('dl-png-btn').textContent = `Download All (${stitchedCanvases.length} PNGs)`;
      $('copy-btn').title = 'Copy is available for single-image captures; use PDF or Download PNG parts for ultra-tall pages.';
    }

    applyZoom();
  } catch (err) {
    console.error('EdgeInk stitch error:', err);
    $('loading').innerHTML = `<div style="color:#fca5a5;">Failed to stitch screenshot: ${err.message || err}</div>`;
  }
}

// Save As toggle persistence
$('save-as-chk').addEventListener('change', (e) => {
  chrome.storage.local.get('edgeink_prefs', (res) => {
    const prefs = (res && res.edgeink_prefs) || {};
    prefs.saveAsPrompt = !!e.target.checked;
    chrome.storage.local.set({ edgeink_prefs: prefs });
  });
});

// Saved Location Bar actions
$('show-folder-btn').addEventListener('click', () => {
  if (!lastSaved || typeof lastSaved.downloadId !== 'number') {
    if (chrome.downloads && chrome.downloads.showDefaultFolder) {
      chrome.downloads.showDefaultFolder();
    }
    return;
  }
  chrome.downloads.show(lastSaved.downloadId);
});

$('open-file-btn').addEventListener('click', () => {
  if (!lastSaved || typeof lastSaved.downloadId !== 'number') return;
  if (chrome.downloads && chrome.downloads.open) {
    chrome.downloads.open(lastSaved.downloadId);
  }
});

$('copy-path-btn').addEventListener('click', () => {
  if (!lastSaved || !lastSaved.filename) return;
  navigator.clipboard?.writeText(lastSaved.filename)
    .then(() => showToast('Copied full file path to clipboard!'))
    .catch(() => showToast('Could not copy path.'));
});

// Zoom controls
$('zoom-in').addEventListener('click', () => {
  const base = zoomMode === 'fit' ? 1.0 : zoomMode;
  zoomMode = Math.min(3.0, Number((base + 0.25).toFixed(2)));
  applyZoom();
});
$('zoom-out').addEventListener('click', () => {
  const base = zoomMode === 'fit' ? 1.0 : zoomMode;
  zoomMode = Math.max(0.25, Number((base - 0.25).toFixed(2)));
  applyZoom();
});
$('zoom-fit').addEventListener('click', () => {
  zoomMode = 'fit';
  applyZoom();
});
$('zoom-100').addEventListener('click', () => {
  zoomMode = 1.0;
  applyZoom();
});
window.addEventListener('resize', () => {
  if (zoomMode === 'fit') applyZoom();
});

// Download PNG
$('dl-png-btn').addEventListener('click', async () => {
  if (!stitchedCanvases.length) return;
  const slug = safeSlug(currentJob && currentJob.title);
  try {
    if (stitchedCanvases.length === 1) {
      const blob = await canvasToBlob(stitchedCanvases[0], 'image/png');
      const res = await saveBlobWithLocation(blob, `${slug}-annotated.png`);
      if (res.ok) showToast(`Saved PNG (${formatBytes(blob.size)})`);
      else if (!res.cancelled) showToast('PNG export failed: ' + res.error, 3500);
    } else {
      let savedCount = 0;
      for (let i = 0; i < stitchedCanvases.length; i++) {
        const blob = await canvasToBlob(stitchedCanvases[i], 'image/png');
        const res = await saveBlobWithLocation(blob, `${slug}-part${i + 1}.png`);
        if (res.ok) savedCount++;
        await new Promise((r) => setTimeout(r, 250));
      }
      if (savedCount > 0) showToast(`Saved ${savedCount} PNG part${savedCount === 1 ? '' : 's'}`);
    }
  } catch (err) {
    showToast('PNG export failed: ' + err.message, 3500);
  }
});

// Download JPG
$('dl-jpg-btn').addEventListener('click', async () => {
  if (!stitchedCanvases.length) return;
  const slug = safeSlug(currentJob && currentJob.title);
  try {
    let savedCount = 0;
    for (let i = 0; i < stitchedCanvases.length; i++) {
      const blob = await canvasToBlob(stitchedCanvases[i], 'image/jpeg', 0.92);
      const name = stitchedCanvases.length === 1 ? `${slug}-annotated.jpg` : `${slug}-part${i + 1}.jpg`;
      const res = await saveBlobWithLocation(blob, name);
      if (res.ok) savedCount++;
      if (stitchedCanvases.length > 1) await new Promise((r) => setTimeout(r, 250));
    }
    if (savedCount > 0) showToast('Saved JPG');
  } catch (err) {
    showToast('JPG export failed: ' + err.message, 3500);
  }
});

// Download PDF (all parts merged seamlessly)
$('dl-pdf-btn').addEventListener('click', async () => {
  if (!stitchedCanvases.length) return;
  const slug = safeSlug(currentJob && currentJob.title);
  try {
    showToast('Building PDF...');
    const { blob, pageCount } = window.EdgeInkPDF.buildPdfFromCanvases(stitchedCanvases, {
      mode: 'paged',
      quality: 0.92
    });
    const res = await saveBlobWithLocation(blob, `${slug}-annotated.pdf`);
    if (res.ok) showToast(`Saved ${pageCount}-page PDF (${formatBytes(blob.size)})`);
    else if (!res.cancelled) showToast('PDF export failed: ' + res.error, 3500);
  } catch (err) {
    showToast('PDF export failed: ' + err.message, 3500);
  }
});

// Copy Image to Clipboard
$('copy-btn').addEventListener('click', async () => {
  if (stitchedCanvases.length !== 1) return;
  try {
    const blob = await canvasToBlob(stitchedCanvases[0], 'image/png');
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
    showToast('Copied full image to clipboard!');
  } catch (err) {
    showToast('Clipboard copy failed: ' + (err.message || 'Try Download PNG'), 3500);
  }
});

init();
