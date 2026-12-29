/* EdgeInk Persistent Local Annotations Database (IndexedDB v2 — Folders, Custom Names, Tags, Pins & Exact Page Data) */
(function (global) {
  'use strict';

  const DB_NAME = 'EdgeInkAnnotationsDB';
  const DB_VERSION = 2;
  const STORE_PAGES = 'pages';
  const STORE_FOLDERS = 'folders';

  let dbPromise = null;

  function uid(prefix = 'fld') {
    return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
  }

  function openDB() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = (ev) => {
        const db = ev.target.result;
        if (!db.objectStoreNames.contains(STORE_PAGES)) {
          const store = db.createObjectStore(STORE_PAGES, { keyPath: 'url' });
          store.createIndex('by_updated', 'updatedAt', { unique: false });
        }
        if (!db.objectStoreNames.contains(STORE_FOLDERS)) {
          const fstore = db.createObjectStore(STORE_FOLDERS, { keyPath: 'id' });
          fstore.createIndex('by_parent', 'parentId', { unique: false });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => {
        dbPromise = null;
        reject(req.error || new Error('Failed to open EdgeInkAnnotationsDB'));
      };
    });
    return dbPromise;
  }

  function txDone(tx) {
    return new Promise((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error || new Error('IndexedDB transaction failed'));
      tx.onabort = () => reject(tx.error || new Error('IndexedDB transaction aborted'));
    });
  }

  function normalizePageRecord(rec) {
    if (!rec) return null;
    const items = Array.isArray(rec.items) ? rec.items : [];
    return {
      url: rec.url,
      title: rec.title || rec.url,
      customName: typeof rec.customName === 'string' ? rec.customName : '',
      folderId: rec.folderId || null,
      pinned: !!rec.pinned,
      tags: Array.isArray(rec.tags) ? rec.tags.filter(Boolean) : [],
      badgeColor: rec.badgeColor || '',
      createdAt: rec.createdAt || rec.updatedAt || Date.now(),
      updatedAt: rec.updatedAt || Date.now(),
      count: items.length,
      items
    };
  }

  async function getPage(url) {
    if (!url) return null;
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_PAGES, 'readonly');
      const req = tx.objectStore(STORE_PAGES).get(url);
      req.onsuccess = () => resolve(req.result ? normalizePageRecord(req.result) : null);
      req.onerror = () => reject(req.error);
    });
  }

  async function savePage(record) {
    if (!record || !record.url) return { ok: false, error: 'Missing page URL' };
    const db = await openDB();
    const items = Array.isArray(record.items) ? record.items : [];

    if (items.length === 0) {
      await deletePage(record.url);
      return { ok: true, deleted: true, count: 0 };
    }

    const now = Date.now();
    const existing = await getPage(record.url).catch(() => null);
    const entry = {
      url: record.url,
      title: record.title || (existing && existing.title) || record.url,
      customName: record.customName !== undefined ? String(record.customName) : (existing ? existing.customName : ''),
      folderId: record.folderId !== undefined ? (record.folderId || null) : (existing ? existing.folderId : null),
      pinned: record.pinned !== undefined ? !!record.pinned : (existing ? !!existing.pinned : false),
      tags: record.tags !== undefined ? (Array.isArray(record.tags) ? record.tags.filter(Boolean) : []) : (existing ? existing.tags : []),
      badgeColor: record.badgeColor !== undefined ? String(record.badgeColor || '') : (existing ? existing.badgeColor : ''),
      createdAt: (existing && existing.createdAt) || now,
      updatedAt: record.updatedAt || now,
      count: items.length,
      items
    };

    const tx = db.transaction(STORE_PAGES, 'readwrite');
    tx.objectStore(STORE_PAGES).put(entry);
    await txDone(tx);
    return { ok: true, count: entry.count, updatedAt: entry.updatedAt };
  }

  async function updatePageMeta(url, patch = {}) {
    if (!url) return { ok: false, error: 'Missing page URL' };
    const existing = await getPage(url);
    if (!existing) return { ok: false, error: 'Saved page not found.' };

    const updated = {
      ...existing,
      customName: patch.customName !== undefined ? String(patch.customName).trim() : existing.customName,
      folderId: patch.folderId !== undefined ? (patch.folderId || null) : existing.folderId,
      pinned: patch.pinned !== undefined ? !!patch.pinned : existing.pinned,
      tags: patch.tags !== undefined
        ? Array.from(new Set((Array.isArray(patch.tags) ? patch.tags : []).map((t) => String(t).trim()).filter(Boolean)))
        : existing.tags,
      badgeColor: patch.badgeColor !== undefined ? String(patch.badgeColor || '') : existing.badgeColor,
      updatedAt: existing.updatedAt // keep annotation updatedAt intact unless changed
    };

    const db = await openDB();
    const tx = db.transaction(STORE_PAGES, 'readwrite');
    tx.objectStore(STORE_PAGES).put(updated);
    await txDone(tx);
    return { ok: true, record: updated };
  }

  async function deletePage(url) {
    if (!url) return { ok: false };
    const db = await openDB();
    const tx = db.transaction(STORE_PAGES, 'readwrite');
    tx.objectStore(STORE_PAGES).delete(url);
    await txDone(tx);
    return { ok: true };
  }

  async function getAllPages({ includeItems = false } = {}) {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_PAGES, 'readonly');
      const req = tx.objectStore(STORE_PAGES).getAll();
      req.onsuccess = () => {
        const list = (req.result || [])
          .map(normalizePageRecord)
          .sort((a, b) => (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0) || (b.updatedAt || 0) - (a.updatedAt || 0));
        if (includeItems) {
          resolve(list);
        } else {
          resolve(
            list.map((p) => ({
              url: p.url,
              title: p.title,
              customName: p.customName,
              folderId: p.folderId,
              pinned: p.pinned,
              tags: p.tags,
              badgeColor: p.badgeColor,
              count: p.count,
              createdAt: p.createdAt,
              updatedAt: p.updatedAt
            }))
          );
        }
      };
      req.onerror = () => reject(req.error);
    });
  }

  // ---- Folders CRUD ----
  async function listFolders() {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_FOLDERS, 'readonly');
      const req = tx.objectStore(STORE_FOLDERS).getAll();
      req.onsuccess = () => {
        const list = (req.result || []).sort((a, b) =>
          String(a.name || '').localeCompare(String(b.name || ''), undefined, { sensitivity: 'base' })
        );
        resolve(list);
      };
      req.onerror = () => reject(req.error);
    });
  }

  async function createFolder({ name, parentId = null, color = '#2563eb' }) {
    const cleanName = String(name || '').trim();
    if (!cleanName) return { ok: false, error: 'Folder name is required.' };
    const now = Date.now();
    const folder = {
      id: uid('fld'),
      name: cleanName,
      parentId: parentId || null,
      color: color || '#2563eb',
      createdAt: now,
      updatedAt: now
    };
    const db = await openDB();
    const tx = db.transaction(STORE_FOLDERS, 'readwrite');
    tx.objectStore(STORE_FOLDERS).put(folder);
    await txDone(tx);
    return { ok: true, folder };
  }

  async function updateFolder(id, patch = {}) {
    if (!id) return { ok: false, error: 'Missing folder ID.' };
    const folders = await listFolders();
    const existing = folders.find((f) => f.id === id);
    if (!existing) return { ok: false, error: 'Folder not found.' };

    // Prevent circular parent assignment
    let nextParent = patch.parentId !== undefined ? (patch.parentId || null) : existing.parentId;
    if (nextParent === id) nextParent = existing.parentId;
    if (nextParent) {
      let cur = nextParent;
      const byId = new Map(folders.map((f) => [f.id, f]));
      while (cur) {
        if (cur === id) {
          nextParent = existing.parentId;
          break;
        }
        const f = byId.get(cur);
        cur = f ? f.parentId : null;
      }
    }

    const updated = {
      ...existing,
      name: patch.name !== undefined ? (String(patch.name).trim() || existing.name) : existing.name,
      parentId: nextParent,
      color: patch.color !== undefined ? String(patch.color || existing.color) : existing.color,
      updatedAt: Date.now()
    };

    const db = await openDB();
    const tx = db.transaction(STORE_FOLDERS, 'readwrite');
    tx.objectStore(STORE_FOLDERS).put(updated);
    await txDone(tx);
    return { ok: true, folder: updated };
  }

  async function deleteFolder(id) {
    if (!id) return { ok: false };
    const folders = await listFolders();
    const target = folders.find((f) => f.id === id);
    if (!target) return { ok: false, error: 'Folder not found.' };

    // Collect this folder and all descendant folder IDs
    const toDelete = new Set([id]);
    let changed = true;
    while (changed) {
      changed = false;
      for (const f of folders) {
        if (f.parentId && toDelete.has(f.parentId) && !toDelete.has(f.id)) {
          toDelete.add(f.id);
          changed = true;
        }
      }
    }

    const pages = await getAllPages({ includeItems: true });
    const db = await openDB();
    const tx = db.transaction([STORE_FOLDERS, STORE_PAGES], 'readwrite');
    const fstore = tx.objectStore(STORE_FOLDERS);
    const pstore = tx.objectStore(STORE_PAGES);

    for (const fid of toDelete) {
      fstore.delete(fid);
    }
    // Move affected pages back to Ungrouped (null) so ZERO annotations are ever lost
    for (const p of pages) {
      if (p.folderId && toDelete.has(p.folderId)) {
        pstore.put({ ...p, folderId: null });
      }
    }

    await txDone(tx);
    return { ok: true, removedFolders: toDelete.size };
  }

  async function getLibrary({ includeItems = true } = {}) {
    const [folders, pages] = await Promise.all([
      listFolders(),
      getAllPages({ includeItems })
    ]);
    return { folders, pages };
  }

  async function getStats() {
    const [folders, pages] = await Promise.all([
      listFolders(),
      getAllPages({ includeItems: false })
    ]);
    const totalEdits = pages.reduce((sum, p) => sum + (p.count || 0), 0);
    return {
      dbName: DB_NAME,
      folderCount: folders.length,
      pageCount: pages.length,
      totalEdits
    };
  }

  async function exportAll() {
    const [folders, pages] = await Promise.all([
      listFolders(),
      getAllPages({ includeItems: true })
    ]);
    return {
      exportedBy: 'EdgeInk Local Database',
      version: 2,
      dbName: DB_NAME,
      exportedAt: new Date().toISOString(),
      folderCount: folders.length,
      pageCount: pages.length,
      folders,
      pages
    };
  }

  async function importAll(payload) {
    // Support both v1 array-of-pages and v2 { folders, pages }
    const pages = Array.isArray(payload) ? payload : (payload && Array.isArray(payload.pages) ? payload.pages : []);
    const folders = !Array.isArray(payload) && payload && Array.isArray(payload.folders) ? payload.folders : [];

    const db = await openDB();
    const tx = db.transaction([STORE_FOLDERS, STORE_PAGES], 'readwrite');
    const fstore = tx.objectStore(STORE_FOLDERS);
    const pstore = tx.objectStore(STORE_PAGES);

    let importedFolders = 0;
    for (const f of folders) {
      if (!f || !f.id || !f.name) continue;
      fstore.put({
        id: f.id,
        name: String(f.name).trim(),
        parentId: f.parentId || null,
        color: f.color || '#2563eb',
        createdAt: f.createdAt || Date.now(),
        updatedAt: f.updatedAt || Date.now()
      });
      importedFolders++;
    }

    let importedPages = 0;
    let importedEdits = 0;
    for (const p of pages) {
      if (!p || !p.url || !Array.isArray(p.items) || p.items.length === 0) continue;
      pstore.put(normalizePageRecord(p));
      importedPages++;
      importedEdits += p.items.length;
    }

    await txDone(tx);
    return { ok: true, importedFolders, importedPages, importedEdits };
  }

  global.EdgeInkAnnotationsDB = {
    DB_NAME,
    openDB,
    savePage,
    getPage,
    updatePageMeta,
    deletePage,
    getAllPages,
    listFolders,
    createFolder,
    updateFolder,
    deleteFolder,
    getLibrary,
    getStats,
    exportAll,
    importAll
  };
})(typeof self !== 'undefined' ? self : window);
