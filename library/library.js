/* EdgeInk Saved Pages Tree Library — Custom Folders, Ungrouped by Domain, Custom Names, Tags, Badges, Pins, Search, Inline Preview & Folder PDF/JSON Export */
'use strict';

const $ = (id) => document.getElementById(id);

const BADGE_COLORS = ['#ef4444', '#f59e0b', '#eab308', '#16a34a', '#06b6d4', '#2563eb', '#9333ea', '#ec4899'];

let folders = [];
let pages = [];
let searchQuery = '';
let selected = null; // { kind: 'page', url } | { kind: 'folder', id } | { kind: 'domain', domain }
const collapsed = new Set(); // 'fld:<id>' | 'dom:<domain>' | 'sec:ungrouped'
let toastTimer = null;

function showToast(msg, ms = 2600) {
  const el = $('toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), ms);
}

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function safeSlug(str) {
  return (String(str || 'edgeink')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 52)) || 'edgeink';
}

function rgba(hex, alpha) {
  const clean = String(hex || '#ffeb3b').replace('#', '');
  const full = clean.length === 3
    ? clean.split('').map((c) => c + c).join('')
    : clean.padEnd(6, '0').slice(0, 6);
  const num = parseInt(full, 16);
  return `rgba(${(num >> 16) & 255}, ${(num >> 8) & 255}, ${num & 255}, ${alpha})`;
}

function getDomain(url) {
  try {
    const u = new URL(url);
    return u.hostname || 'local-file';
  } catch (_) {
    return 'other';
  }
}

function displayName(page) {
  return (page.customName && page.customName.trim()) || page.title || page.url;
}

function formatDate(ts) {
  if (!ts) return '';
  try {
    return new Date(ts).toLocaleString([], {
      year: 'numeric', month: 'short', day: 'numeric',
      hour: '2-digit', minute: '2-digit'
    });
  } catch (_) {
    return '';
  }
}

function bgMsg(msg) {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage(msg, (res) => {
      if (chrome.runtime.lastError) resolve({ ok: false, error: chrome.runtime.lastError.message });
      else resolve(res || { ok: false });
    });
  });
}

async function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  if (chrome.downloads && chrome.downloads.download) {
    try {
      const id = await new Promise((resolve, reject) => {
        chrome.downloads.download({ url, filename, conflictAction: 'uniquify' }, (dlId) => {
          if (chrome.runtime.lastError || typeof dlId !== 'number') {
            reject(new Error((chrome.runtime.lastError && chrome.runtime.lastError.message) || 'Download failed'));
          } else {
            resolve(dlId);
          }
        });
      });
      setTimeout(() => URL.revokeObjectURL(url), 4000);
      chrome.downloads.search({ id }, (items) => {
        const p = items && items[0] && items[0].filename;
        if (p) showToast(`Saved to ${p}`, 3600);
      });
      return;
    } catch (_) {}
  }
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 3000);
  showToast(`Downloaded ${filename}`);
}

function matchesSearch(page, q) {
  if (!q) return true;
  const parts = [
    page.customName || '',
    page.title || '',
    page.url || '',
    (page.tags || []).join(' ')
  ];
  if (Array.isArray(page.items)) {
    for (const it of page.items) {
      if (it.exact) parts.push(it.exact);
      if (it.comment) parts.push(it.comment);
      if (it.text) parts.push(it.text);
    }
  }
  return parts.join(' ').toLowerCase().includes(q);
}

function collectDescendantFolderIds(rootId) {
  const ids = new Set([rootId]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const f of folders) {
      if (f.parentId && ids.has(f.parentId) && !ids.has(f.id)) {
        ids.add(f.id);
        changed = true;
      }
    }
  }
  return ids;
}

function getPagesInFolderBranch(rootId) {
  const ids = collectDescendantFolderIds(rootId);
  return pages.filter((p) => p.folderId && ids.has(p.folderId));
}

function getFolderPathLabel(folderId) {
  const byId = new Map(folders.map((f) => [f.id, f]));
  const chain = [];
  let cur = folderId;
  while (cur && byId.has(cur)) {
    const f = byId.get(cur);
    chain.unshift(f.name);
    cur = f.parentId;
  }
  return chain.join(' / ');
}

function buildFolderOptionsHTML(selectedId) {
  const lines = [`<option value="" ${!selectedId ? 'selected' : ''}>Ungrouped (by Domain)</option>`];
  const byParent = new Map();
  for (const f of folders) {
    const k = f.parentId || '__root__';
    if (!byParent.has(k)) byParent.set(k, []);
    byParent.get(k).push(f);
  }
  const walk = (parentKey, depth) => {
    const children = byParent.get(parentKey) || [];
    for (const f of children) {
      const indent = '\u00A0\u00A0'.repeat(depth * 2);
      const sel = f.id === selectedId ? 'selected' : '';
      lines.push(`<option value="${escapeHtml(f.id)}" ${sel}>${indent}📁 ${escapeHtml(f.name)}</option>`);
      walk(f.id, depth + 1);
    }
  };
  walk('__root__', 0);
  return lines.join('');
}

async function loadData() {
  const res = await bgMsg({ type: 'EDGEINK_DB_GET_LIBRARY', includeItems: true });
  if (!res || !res.ok) {
    $('lib-stats').textContent = 'Could not load local database.';
    return;
  }
  folders = Array.isArray(res.folders) ? res.folders : [];
  pages = Array.isArray(res.pages) ? res.pages : [];
  updateStats();
  renderTree();
  renderDetail();
}

function updateStats() {
  const totalEdits = pages.reduce((s, p) => s + (p.count || 0), 0);
  $('lib-stats').textContent =
    `${pages.length} saved page${pages.length === 1 ? '' : 's'} · ${totalEdits} annotation${totalEdits === 1 ? '' : 's'} · ${folders.length} folder${folders.length === 1 ? '' : 's'}`;
}

function renderHealthBadges(p) {
  const badges = [];
  const h = p && p.anchorHealth;
  if (h && h.total > 0) {
    if (h.missing === 0) {
      badges.push(`<span class="health-pill ok" title="All ${h.total} text highlights anchored on last visit">Anchored</span>`);
    } else {
      badges.push(`<span class="health-pill warn" title="${h.matched} of ${h.total} highlights anchored (${h.missing} missing)">Partial ${h.matched}/${h.total}</span>`);
    }
  }
  if (p && p.hasSnapshot) {
    badges.push(`<span class="health-pill snap" title="Offline Time-Capsule snapshot saved">Snapshot</span>`);
  }
  return badges.join('');
}

function applyHighlightsToSnapshotHtml(html, items) {
  if (!html || !Array.isArray(items) || items.length === 0) return html || '';
  const markups = items.filter((it) => it && ['highlight', 'underline', 'strikethrough'].includes(it.type) && it.exact);
  let out = html;
  for (const it of markups) {
    const exactEsc = escapeHtml(String(it.exact).trim());
    if (exactEsc.length < 3) continue;
    const idx = out.indexOf(exactEsc);
    if (idx === -1) continue;
    const color = escapeHtml(it.color || '#ffeb3b');
    let style = '';
    if (it.type === 'highlight') {
      style = `background:${color}66;padding:1px 2px;border-radius:3px;`;
    } else if (it.type === 'underline') {
      style = `text-decoration:underline;text-decoration-color:${color};text-decoration-thickness:2px;`;
    } else if (it.type === 'strikethrough') {
      style = `text-decoration:line-through;text-decoration-color:${color};text-decoration-thickness:2px;`;
    }
    const titleAttr = it.comment ? ` title="${escapeHtml(it.comment)}"` : '';
    const wrapped = `<mark class="snap-mark" style="${style}"${titleAttr}>${exactEsc}</mark>`;
    out = out.slice(0, idx) + wrapped + out.slice(idx + exactEsc.length);
  }
  return out;
}

function renderPageRow(p, depth) {
  const isSel = selected && selected.kind === 'page' && selected.url === p.url;
  const pad = 10 + depth * 16;
  const dotColor = p.badgeColor || '#94a3b8';
  return `
    <div class="tree-row ${isSel ? 'selected' : ''}" data-sel-page="${escapeHtml(p.url)}" style="padding-left:${pad}px;" title="${escapeHtml(p.url)}">
      <span class="tree-dot" style="background:${escapeHtml(dotColor)};"></span>
      <span class="tree-name">${escapeHtml(displayName(p))}</span>
      ${p.hasSnapshot ? '<span class="tree-snap" title="Offline Snapshot saved">📦</span>' : ''}
      ${p.pinned ? '<span class="tree-pin" title="Pinned">📌</span>' : ''}
      <span class="tree-count">${p.count}</span>
    </div>`;
}

function renderTree() {
  const q = searchQuery.trim().toLowerCase();
  const filteredPages = pages.filter((p) => matchesSearch(p, q));
  const folderIds = new Set(folders.map((f) => f.id));

  const chunks = [];

  // 1. Pinned / Favorites section
  const pinned = filteredPages.filter((p) => p.pinned);
  if (pinned.length > 0) {
    chunks.push(`<div class="tree-section-label"><span>📌 Pinned Favorites</span><span>${pinned.length}</span></div>`);
    for (const p of pinned) {
      chunks.push(renderPageRow(p, 0));
    }
  }

  // 2. Custom Folders & Subfolders
  chunks.push(`<div class="tree-section-label"><span>📁 Custom Folders</span><span>${folders.length}</span></div>`);
  if (folders.length === 0) {
    chunks.push(`<div class="tree-empty">No folders yet. Click <b>+ New Folder</b> to organize saved pages.</div>`);
  } else {
    const byParent = new Map();
    for (const f of folders) {
      const k = f.parentId && folderIds.has(f.parentId) ? f.parentId : '__root__';
      if (!byParent.has(k)) byParent.set(k, []);
      byParent.get(k).push(f);
    }

    const renderFolderNode = (f, depth) => {
      const key = `fld:${f.id}`;
      const isCol = !q && collapsed.has(key);
      const isSel = selected && selected.kind === 'folder' && selected.id === f.id;
      const directPages = filteredPages.filter((p) => p.folderId === f.id);
      const branchCount = filteredPages.filter((p) => p.folderId && collectDescendantFolderIds(f.id).has(p.folderId)).length;
      if (q && branchCount === 0) return;

      const pad = 8 + depth * 16;
      chunks.push(`
        <div class="tree-row ${isSel ? 'selected' : ''}" data-sel-folder="${escapeHtml(f.id)}" style="padding-left:${pad}px;">
          <span class="tree-chevron" data-toggle="${escapeHtml(key)}">${isCol ? '▸' : '▾'}</span>
          <span class="tree-dot" style="background:${escapeHtml(f.color || '#2563eb')};border-radius:3px;"></span>
          <span class="tree-name">${escapeHtml(f.name)}</span>
          <span class="tree-count">${branchCount}</span>
        </div>`);

      if (!isCol) {
        const subFolders = byParent.get(f.id) || [];
        for (const sf of subFolders) renderFolderNode(sf, depth + 1);
        for (const p of directPages) chunks.push(renderPageRow(p, depth + 1));
      }
    };

    for (const f of byParent.get('__root__') || []) {
      renderFolderNode(f, 0);
    }
  }

  // 3. Ungrouped by Domain (automatic tree)
  const ungrouped = filteredPages.filter((p) => !p.folderId || !folderIds.has(p.folderId));
  const byDomain = new Map();
  for (const p of ungrouped) {
    const d = getDomain(p.url);
    if (!byDomain.has(d)) byDomain.set(d, []);
    byDomain.get(d).push(p);
  }
  const domains = Array.from(byDomain.keys()).sort();

  chunks.push(`<div class="tree-section-label"><span>🌐 Ungrouped by Domain</span><span>${ungrouped.length}</span></div>`);
  if (domains.length === 0) {
    chunks.push(`<div class="tree-empty">${q ? 'No matching ungrouped pages.' : 'All saved pages are organized in folders.'}</div>`);
  } else {
    for (const d of domains) {
      const key = `dom:${d}`;
      const isCol = !q && collapsed.has(key);
      const isSel = selected && selected.kind === 'domain' && selected.domain === d;
      const list = byDomain.get(d);

      chunks.push(`
        <div class="tree-row ${isSel ? 'selected' : ''}" data-sel-domain="${escapeHtml(d)}" style="padding-left:8px;">
          <span class="tree-chevron" data-toggle="${escapeHtml(key)}">${isCol ? '▸' : '▾'}</span>
          <span class="tree-name">${escapeHtml(d)}</span>
          <span class="tree-count">${list.length}</span>
        </div>`);

      if (!isCol) {
        for (const p of list) chunks.push(renderPageRow(p, 1));
      }
    }
  }

  $('tree-root').innerHTML = chunks.join('');
}

function renderSvgPreview(item) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  if (item.type === 'pen' || item.type === 'marker') {
    for (const [x, y] of item.points || []) {
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
    }
  } else {
    minX = Math.min(item.x1, item.x2);
    maxX = Math.max(item.x1, item.x2);
    minY = Math.min(item.y1, item.y2);
    maxY = Math.max(item.y1, item.y2);
  }
  if (!isFinite(minX)) { minX = 0; minY = 0; maxX = 100; maxY = 40; }
  const pad = Math.max(12, (item.width || 3) * 3 + 6);
  const vb = `${(minX - pad).toFixed(1)} ${(minY - pad).toFixed(1)} ${(maxX - minX + pad * 2).toFixed(1)} ${(maxY - minY + pad * 2).toFixed(1)}`;
  let inner = '';
  if (item.type === 'pen' || item.type === 'marker') {
    const pts = item.points || [];
    if (pts.length) {
      let d = `M ${pts[0][0]} ${pts[0][1]}`;
      for (let i = 1; i < pts.length; i++) d += ` L ${pts[i][0]} ${pts[i][1]}`;
      inner = `<path d="${d}" fill="none" stroke="${escapeHtml(item.color)}" stroke-width="${item.width || 3}" stroke-linecap="${item.type === 'marker' ? 'square' : 'round'}" stroke-linejoin="round" opacity="${item.type === 'marker' ? (item.opacity ?? 0.45) : 1}"/>`;
    }
  } else if (item.type === 'shape') {
    const fill = item.fill && item.fill !== 'none' ? escapeHtml(item.fill) : 'none';
    const sw = item.width || 3;
    const stroke = escapeHtml(item.color || '#2563eb');
    if (item.shape === 'line') {
      inner = `<line x1="${item.x1}" y1="${item.y1}" x2="${item.x2}" y2="${item.y2}" stroke="${stroke}" stroke-width="${sw}" stroke-linecap="round"/>`;
    } else if (item.shape === 'arrow') {
      const ang = Math.atan2(item.y2 - item.y1, item.x2 - item.x1);
      const hl = Math.max(12, sw * 4.2);
      const hx1 = (item.x2 - hl * Math.cos(ang - Math.PI / 6)).toFixed(1);
      const hy1 = (item.y2 - hl * Math.sin(ang - Math.PI / 6)).toFixed(1);
      const hx2 = (item.x2 - hl * Math.cos(ang + Math.PI / 6)).toFixed(1);
      const hy2 = (item.y2 - hl * Math.sin(ang + Math.PI / 6)).toFixed(1);
      inner = `<line x1="${item.x1}" y1="${item.y1}" x2="${item.x2}" y2="${item.y2}" stroke="${stroke}" stroke-width="${sw}" stroke-linecap="round"/>` +
              `<path d="M ${hx1} ${hy1} L ${item.x2} ${item.y2} L ${hx2} ${hy2}" fill="none" stroke="${stroke}" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round"/>`;
    } else if (item.shape === 'rect') {
      inner = `<rect x="${Math.min(item.x1, item.x2)}" y="${Math.min(item.y1, item.y2)}" width="${Math.abs(item.x2 - item.x1)}" height="${Math.abs(item.y2 - item.y1)}" rx="4" stroke="${stroke}" stroke-width="${sw}" fill="${fill}"/>`;
    } else if (item.shape === 'ellipse') {
      inner = `<ellipse cx="${(item.x1 + item.x2) / 2}" cy="${(item.y1 + item.y2) / 2}" rx="${Math.abs(item.x2 - item.x1) / 2}" ry="${Math.abs(item.y2 - item.y1) / 2}" stroke="${stroke}" stroke-width="${sw}" fill="${fill}"/>`;
    }
  }
  return `<svg viewBox="${vb}" style="max-width:100%;max-height:140px;display:block;margin:0 auto;">${inner}</svg>`;
}

function renderAnnotationCards(items) {
  let noteNum = 0;
  return items.map((item) => {
    if (item.type === 'highlight' || item.type === 'underline' || item.type === 'strikethrough') {
      const col = escapeHtml(item.color || '#ffeb3b');
      const label = item.type === 'highlight' ? 'Highlight' : item.type === 'underline' ? 'Underline' : 'Strikethrough';
      const spanStyle = item.type === 'highlight'
        ? `background:${rgba(item.color || '#ffeb3b', 0.52)};padding:1px 4px;border-radius:3px;color:#0f172a;`
        : item.type === 'underline'
        ? `text-decoration:underline;text-decoration-color:${col};text-decoration-thickness:2.5px;text-underline-offset:2px;`
        : `text-decoration:line-through;text-decoration-color:${col};text-decoration-thickness:2.2px;`;
      return `
        <div class="ann-card" style="border-left:5px solid ${col};">
          <div class="ann-meta"><span class="ann-pill" style="background:${rgba(item.color || '#ffeb3b', 0.35)};">${label}</span><span>${col.toUpperCase()}</span></div>
          <div class="ann-quote"><span style="${spanStyle}">${escapeHtml(item.exact)}</span></div>
          ${item.comment && item.comment.trim() ? `<div class="ann-comment">${escapeHtml(item.comment)}</div>` : ''}
        </div>`;
    }
    if (item.type === 'note') {
      noteNum++;
      const col = escapeHtml(item.color || '#fef08a');
      return `
        <div class="ann-card" style="background:${col};color:#0f172a;border-color:rgba(15,23,42,0.18);">
          <div class="ann-meta" style="color:#334155;">Sticky Note #${noteNum} · ${col.toUpperCase()}</div>
          <div class="ann-quote">${escapeHtml(item.text || '(empty note)').replace(/\n/g, '<br/>')}</div>
        </div>`;
    }
    if (item.type === 'text') {
      const col = escapeHtml(item.color || '#0f172a');
      const bg = item.bg === 'card' ? '#ffffff' : 'var(--surface-alt)';
      return `
        <div class="ann-card" style="background:${bg};">
          <div class="ann-meta">Text Box · ${item.fontSize || 15}px${item.bold ? ' Bold' : ''}</div>
          <div class="ann-quote" style="color:${col};font-size:${item.fontSize || 15}px;font-weight:${item.bold ? 700 : 400};">${escapeHtml(item.text || '(empty)').replace(/\n/g, '<br/>')}</div>
        </div>`;
    }
    if (item.type === 'pen' || item.type === 'marker' || item.type === 'shape') {
      const lbl = item.type === 'shape' ? `Shape (${escapeHtml(item.shape)})` : item.type === 'marker' ? 'Marker Stroke' : 'Ink Stroke';
      return `
        <div class="ann-card">
          <div class="ann-meta">${lbl} · ${escapeHtml(item.color || '').toUpperCase()} · ${item.width || 3}px</div>
          <div class="ann-svg">${renderSvgPreview(item)}</div>
        </div>`;
    }
    return '';
  }).join('');
}

function renderDetail() {
  const empty = $('detail-empty');
  const fView = $('folder-detail');
  const pView = $('page-detail');

  empty.classList.add('hidden');
  fView.classList.add('hidden');
  pView.classList.add('hidden');

  if (!selected) {
    empty.classList.remove('hidden');
    return;
  }

  if (selected.kind === 'folder') {
    const folder = folders.find((f) => f.id === selected.id);
    if (!folder) {
      selected = null;
      empty.classList.remove('hidden');
      return;
    }
    const branchPages = getPagesInFolderBranch(folder.id);
    const totalEdits = branchPages.reduce((s, p) => s + (p.count || 0), 0);
    fView.classList.remove('hidden');
    fView.innerHTML = `
      <div class="meta-card">
        <div class="detail-top">
          <div style="flex:1;min-width:200px;">
            <input type="text" class="name-input" id="fld-name-input" value="${escapeHtml(folder.name)}" title="Edit folder name" />
            <div class="orig-title">${branchPages.length} saved page${branchPages.length === 1 ? '' : 's'} · ${totalEdits} annotation${totalEdits === 1 ? '' : 's'}${folder.parentId ? ` · inside ${escapeHtml(getFolderPathLabel(folder.parentId))}` : ''}</div>
          </div>
          <div class="action-strip">
            <button class="btn primary sm" id="fld-export-pdf-btn">Export Folder PDF</button>
            <button class="btn secondary sm" id="fld-export-json-btn">Export JSON</button>
            <button class="btn secondary sm" id="fld-sub-btn">+ Subfolder</button>
            <button class="btn danger sm" id="fld-del-btn">Delete Folder</button>
          </div>
        </div>
        <div class="badge-dots">
          <span class="field-label" style="margin:0 6px 0 0;">Color</span>
          ${BADGE_COLORS.map((c) => `<button class="bdot ${folder.color === c ? 'active' : ''}" data-fld-col="${c}" style="background:${c};"></button>`).join('')}
        </div>
      </div>
      <div class="preview-heading">Pages in this folder</div>
      <div class="folder-pages-grid">
        ${branchPages.length === 0
          ? `<div class="tree-empty">No pages assigned to this folder yet. Select a page from the tree and move it here.</div>`
          : branchPages.map((p) => `
              <div class="folder-page-tile" data-open-page="${escapeHtml(p.url)}">
                <div class="fp-title">${p.pinned ? '📌 ' : ''}${escapeHtml(displayName(p))}</div>
                <div class="fp-sub">${p.count} edits · ${escapeHtml(getDomain(p.url))}</div>
              </div>`).join('')}
      </div>
    `;

    $('fld-name-input').addEventListener('change', async (e) => {
      const val = e.target.value.trim();
      if (!val) return;
      await bgMsg({ type: 'EDGEINK_DB_UPDATE_FOLDER', id: folder.id, patch: { name: val } });
      showToast('Folder renamed');
      await loadData();
    });
    fView.querySelectorAll('[data-fld-col]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        await bgMsg({ type: 'EDGEINK_DB_UPDATE_FOLDER', id: folder.id, patch: { color: btn.dataset.fldCol } });
        await loadData();
      });
    });
    $('fld-sub-btn').addEventListener('click', () => promptCreateFolder(folder.id));
    $('fld-del-btn').addEventListener('click', async () => {
      if (!confirm(`Delete folder "${folder.name}"? Pages inside will safely move to Ungrouped by Domain.`)) return;
      await bgMsg({ type: 'EDGEINK_DB_DELETE_FOLDER', id: folder.id });
      selected = null;
      showToast('Folder deleted (pages kept safely in Ungrouped)');
      await loadData();
    });
    $('fld-export-pdf-btn').addEventListener('click', async () => {
      if (!branchPages.length) {
        showToast('No annotated pages in this folder to export.');
        return;
      }
      try {
        showToast('Building combined folder PDF...');
        const { blob, pageCount } = window.EdgeInkAnnotationsPDF.buildCombinedFolderPdfBlob({
          folderName: folder.name,
          pages: branchPages
        });
        await downloadBlob(blob, `${safeSlug(folder.name)}-collection.pdf`);
        showToast(`Exported ${pageCount}-page combined PDF!`);
      } catch (err) {
        showToast('PDF export failed: ' + (err.message || err), 3500);
      }
    });
    $('fld-export-json-btn').addEventListener('click', async () => {
      const payload = {
        exportedBy: 'EdgeInk Folder Export',
        folderName: folder.name,
        exportedAt: new Date().toISOString(),
        pages: branchPages
      };
      const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
      await downloadBlob(blob, `${safeSlug(folder.name)}-backup.json`);
    });
    fView.querySelectorAll('[data-open-page]').forEach((tile) => {
      tile.addEventListener('click', () => {
        selected = { kind: 'page', url: tile.dataset.openPage };
        renderTree();
        renderDetail();
      });
    });
    return;
  }

  if (selected.kind === 'domain') {
    const domPages = pages.filter((p) => !p.folderId && getDomain(p.url) === selected.domain);
    const totalEdits = domPages.reduce((s, p) => s + (p.count || 0), 0);
    fView.classList.remove('hidden');
    fView.innerHTML = `
      <div class="meta-card">
        <div class="detail-top">
          <div>
            <div class="title" style="font-size:18px;">🌐 ${escapeHtml(selected.domain)}</div>
            <div class="orig-title">${domPages.length} ungrouped page${domPages.length === 1 ? '' : 's'} · ${totalEdits} annotation${totalEdits === 1 ? '' : 's'}</div>
          </div>
          <div class="action-strip">
            <button class="btn primary sm" id="dom-export-pdf-btn">Export Domain PDF</button>
            <button class="btn secondary sm" id="dom-export-json-btn">Export JSON</button>
          </div>
        </div>
      </div>
      <div class="folder-pages-grid">
        ${domPages.map((p) => `
          <div class="folder-page-tile" data-open-page="${escapeHtml(p.url)}">
            <div class="fp-title">${p.pinned ? '📌 ' : ''}${escapeHtml(displayName(p))}</div>
            <div class="fp-sub">${p.count} edits · ${formatDate(p.updatedAt)}</div>
          </div>`).join('')}
      </div>
    `;
    $('dom-export-pdf-btn').addEventListener('click', async () => {
      if (!domPages.length) return;
      try {
        showToast('Building domain PDF...');
        const { blob, pageCount } = window.EdgeInkAnnotationsPDF.buildCombinedFolderPdfBlob({
          folderName: selected.domain,
          pages: domPages
        });
        await downloadBlob(blob, `${safeSlug(selected.domain)}-collection.pdf`);
        showToast(`Exported ${pageCount}-page combined PDF!`);
      } catch (err) {
        showToast('PDF export failed: ' + (err.message || err), 3500);
      }
    });
    $('dom-export-json-btn').addEventListener('click', async () => {
      const blob = new Blob([JSON.stringify({ domain: selected.domain, pages: domPages }, null, 2)], { type: 'application/json' });
      await downloadBlob(blob, `${safeSlug(selected.domain)}-backup.json`);
    });
    fView.querySelectorAll('[data-open-page]').forEach((tile) => {
      tile.addEventListener('click', () => {
        selected = { kind: 'page', url: tile.dataset.openPage };
        renderTree();
        renderDetail();
      });
    });
    return;
  }

  // Page detail + inline annotation preview
  const page = pages.find((p) => p.url === selected.url);
  if (!page) {
    selected = null;
    empty.classList.remove('hidden');
    return;
  }

  pView.classList.remove('hidden');
  pView.innerHTML = `
    <div class="meta-card">
      <div class="detail-top">
        <div style="flex:1;min-width:220px;">
          <input type="text" class="name-input" id="pg-custom-name" value="${escapeHtml(page.customName || '')}" placeholder="${escapeHtml(page.title || 'Add custom name...')}" title="Type a custom name for this saved page" />
          <div class="orig-title">Original title: ${escapeHtml(page.title || page.url)} · Last edited ${escapeHtml(formatDate(page.updatedAt))}</div>
          <div class="health-row">${renderHealthBadges(page)}</div>
          <a href="${escapeHtml(page.url)}" target="_blank" class="orig-url">${escapeHtml(page.url)}</a>
        </div>
        <div class="action-strip">
          <button class="btn secondary sm" id="pg-pin-btn">${page.pinned ? '📌 Pinned' : 'Pin'}</button>
          <button class="btn primary sm" id="pg-open-btn">Open Page</button>
          ${page.hasSnapshot ? '<button class="btn secondary sm" id="pg-snap-btn">View Snapshot</button>' : ''}
          <button class="btn secondary sm" id="pg-pdf-btn">PDF</button>
          <button class="btn secondary sm" id="pg-html-btn">HTML</button>
          <button class="btn danger sm" id="pg-del-btn">Delete</button>
        </div>
      </div>

      <div class="meta-grid">
        <div>
          <div class="field-label">Folder</div>
          <select class="field-select" id="pg-folder-sel">${buildFolderOptionsHTML(page.folderId)}</select>
        </div>
        <div>
          <div class="field-label">Color Badge</div>
          <div class="badge-dots">
            <button class="bdot none ${!page.badgeColor ? 'active' : ''}" data-pg-col="" title="No badge">×</button>
            ${BADGE_COLORS.map((c) => `<button class="bdot ${page.badgeColor === c ? 'active' : ''}" data-pg-col="${c}" style="background:${c};"></button>`).join('')}
          </div>
        </div>
        <div>
          <div class="field-label">Tags</div>
          <div class="tags-wrap">
            ${(page.tags || []).map((t) => `<span class="tag-pill">${escapeHtml(t)} <button data-rm-tag="${escapeHtml(t)}" title="Remove tag">×</button></span>`).join('')}
          </div>
          <input type="text" class="field-input" id="pg-tag-input" placeholder="Add tag & press Enter" />
        </div>
      </div>
    </div>

    <div id="snap-viewer" class="snap-viewer hidden"></div>
    <div class="preview-heading">Inline Annotations Preview (${page.items.length})</div>
    <div class="ann-list">${renderAnnotationCards(page.items)}</div>
  `;

  $('pg-custom-name').addEventListener('change', async (e) => {
    const val = e.target.value.trim();
    await bgMsg({ type: 'EDGEINK_DB_UPDATE_META', url: page.url, patch: { customName: val } });
    showToast(val ? `Renamed to "${val}"` : 'Reset to original page title');
    await loadData();
  });

  $('pg-pin-btn').addEventListener('click', async () => {
    await bgMsg({ type: 'EDGEINK_DB_UPDATE_META', url: page.url, patch: { pinned: !page.pinned } });
    showToast(!page.pinned ? 'Pinned to top!' : 'Unpinned');
    await loadData();
  });

  $('pg-open-btn').addEventListener('click', () => {
    chrome.tabs.create({ url: page.url, active: true });
  });

  const snapBtn = $('pg-snap-btn');
  if (snapBtn) {
    snapBtn.addEventListener('click', async () => {
      const box = $('snap-viewer');
      if (!box) return;
      if (!box.classList.contains('hidden')) {
        box.classList.add('hidden');
        snapBtn.textContent = 'View Snapshot';
        return;
      }
      const res = await bgMsg({ type: 'EDGEINK_DB_GET_SNAPSHOT', url: page.url });
      if (!res || !res.ok || !res.snapshot) {
        showToast('No offline snapshot found for this page');
        return;
      }
      const snap = res.snapshot;
      const bodyHtml = applyHighlightsToSnapshotHtml(snap.html || '', page.items);
      box.innerHTML = `
        <div class="snap-head">
          <div>
            <strong>Offline Time-Capsule Snapshot</strong>
            <span class="snap-meta">${snap.wordCount || 0} words · Saved ${escapeHtml(formatDate(snap.capturedAt))}</span>
          </div>
          <div class="snap-actions">
            <button class="btn danger sm" id="snap-del-btn">Delete Snapshot</button>
            <button class="btn secondary sm" id="snap-close-btn">Close</button>
          </div>
        </div>
        <div class="snap-body">${bodyHtml}</div>
      `;
      box.classList.remove('hidden');
      snapBtn.textContent = 'Hide Snapshot';

      $('snap-close-btn').addEventListener('click', () => {
        box.classList.add('hidden');
        snapBtn.textContent = 'View Snapshot';
      });
      $('snap-del-btn').addEventListener('click', async () => {
        if (!confirm('Delete the offline Time-Capsule snapshot for this page? Your highlights and notes will stay intact.')) return;
        await bgMsg({ type: 'EDGEINK_DB_DELETE_SNAPSHOT', url: page.url });
        showToast('Offline snapshot deleted');
        await loadData();
      });
    });
  }

  $('pg-folder-sel').addEventListener('change', async (e) => {
    await bgMsg({ type: 'EDGEINK_DB_UPDATE_META', url: page.url, patch: { folderId: e.target.value || null } });
    showToast('Moved saved page');
    await loadData();
  });

  pView.querySelectorAll('[data-pg-col]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      await bgMsg({ type: 'EDGEINK_DB_UPDATE_META', url: page.url, patch: { badgeColor: btn.dataset.pgCol } });
      await loadData();
    });
  });

  const tagInput = $('pg-tag-input');
  tagInput.addEventListener('keydown', async (e) => {
    if (e.key !== 'Enter' && e.key !== ',') return;
    e.preventDefault();
    const raw = tagInput.value.replace(/,/g, '').trim();
    if (!raw) return;
    const nextTags = Array.from(new Set([...(page.tags || []), raw]));
    await bgMsg({ type: 'EDGEINK_DB_UPDATE_META', url: page.url, patch: { tags: nextTags } });
    await loadData();
  });

  pView.querySelectorAll('[data-rm-tag]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const nextTags = (page.tags || []).filter((t) => t !== btn.dataset.rmTag);
      await bgMsg({ type: 'EDGEINK_DB_UPDATE_META', url: page.url, patch: { tags: nextTags } });
      await loadData();
    });
  });

  $('pg-pdf-btn').addEventListener('click', async () => {
    try {
      showToast('Building exact-format PDF...');
      const { blob, pageCount } = window.EdgeInkAnnotationsPDF.buildAnnotatedPdfBlob({
        title: displayName(page),
        url: page.url,
        items: page.items
      });
      await downloadBlob(blob, `${safeSlug(displayName(page))}-annotations.pdf`);
      showToast(`Saved ${pageCount}-page PDF!`);
    } catch (err) {
      showToast('PDF export failed: ' + (err.message || err), 3500);
    }
  });

  $('pg-html-btn').addEventListener('click', async () => {
    const html = window.EdgeInkAnnotationsPDF.buildAnnotatedHtmlReport({
      title: displayName(page),
      url: page.url,
      items: page.items
    });
    const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
    await downloadBlob(blob, `${safeSlug(displayName(page))}-annotations.html`);
  });

  $('pg-del-btn').addEventListener('click', async () => {
    if (!confirm(`Delete all saved annotations for "${displayName(page)}"?`)) return;
    await bgMsg({ type: 'EDGEINK_DB_DELETE_PAGE', url: page.url });
    selected = null;
    showToast('Deleted saved page from local database');
    await loadData();
  });
}

async function promptCreateFolder(parentId = null) {
  const name = prompt(parentId ? 'New subfolder name:' : 'New folder name:');
  if (!name || !name.trim()) return;
  const color = BADGE_COLORS[folders.length % BADGE_COLORS.length];
  const res = await bgMsg({ type: 'EDGEINK_DB_CREATE_FOLDER', name: name.trim(), parentId, color });
  if (res && res.ok && res.folder) {
    selected = { kind: 'folder', id: res.folder.id };
    showToast(`Created folder "${res.folder.name}"`);
    await loadData();
  }
}

// Event bindings
$('tree-root').addEventListener('click', (e) => {
  const toggle = e.target.closest('[data-toggle]');
  if (toggle) {
    e.stopPropagation();
    const key = toggle.dataset.toggle;
    if (collapsed.has(key)) collapsed.delete(key);
    else collapsed.add(key);
    renderTree();
    return;
  }
  const pgRow = e.target.closest('[data-sel-page]');
  if (pgRow) {
    selected = { kind: 'page', url: pgRow.dataset.selPage };
    renderTree();
    renderDetail();
    return;
  }
  const fldRow = e.target.closest('[data-sel-folder]');
  if (fldRow) {
    selected = { kind: 'folder', id: fldRow.dataset.selFolder };
    renderTree();
    renderDetail();
    return;
  }
  const domRow = e.target.closest('[data-sel-domain]');
  if (domRow) {
    selected = { kind: 'domain', domain: domRow.dataset.selDomain };
    renderTree();
    renderDetail();
  }
});

$('search-input').addEventListener('input', (e) => {
  searchQuery = e.target.value;
  renderTree();
});

$('new-folder-btn').addEventListener('click', () => {
  const parentId = selected && selected.kind === 'folder' ? selected.id : null;
  promptCreateFolder(parentId);
});

$('backup-db-btn').addEventListener('click', async () => {
  const res = await bgMsg({ type: 'EDGEINK_DB_EXPORT_ALL' });
  if (!res || !res.ok || !res.data) {
    showToast('Could not export database backup.');
    return;
  }
  const blob = new Blob([JSON.stringify(res.data, null, 2)], { type: 'application/json' });
  await downloadBlob(blob, 'edgeink-library-backup.json');
});

$('restore-db-btn').addEventListener('click', () => {
  $('restore-input').click();
});

$('restore-input').addEventListener('change', (e) => {
  const file = e.target.files && e.target.files[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = async () => {
    try {
      const payload = JSON.parse(String(reader.result));
      const res = await bgMsg({ type: 'EDGEINK_DB_IMPORT_ALL', payload });
      if (res && res.ok) {
        showToast(`Restored ${res.importedPages} page(s) & ${res.importedFolders || 0} folder(s)`);
        await loadData();
      } else {
        showToast('Restore failed: ' + ((res && res.error) || 'invalid file'));
      }
    } catch (_) {
      showToast('Could not read JSON backup file.');
    }
  };
  reader.readAsText(file);
  e.target.value = '';
});

loadData();
