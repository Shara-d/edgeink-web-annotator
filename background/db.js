/* EdgeInk IndexedDB helper for temporary full-page screenshot tiles */
(function (global) {
  'use strict';

  const DB_NAME = 'EdgeInkCapturesDB';
  const DB_VERSION = 1;
  const MAX_JOBS = 5;
  const MAX_AGE_MS = 2 * 60 * 60 * 1000; // 2 hours

  let dbPromise = null;

  function openDB() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = (ev) => {
        const db = ev.target.result;
        if (!db.objectStoreNames.contains('jobs')) {
          db.createObjectStore('jobs', { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains('tiles')) {
          const store = db.createObjectStore('tiles', { keyPath: 'key' });
          store.createIndex('by_job', 'jobId', { unique: false });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => {
        dbPromise = null;
        reject(req.error || new Error('Failed to open EdgeInkCapturesDB'));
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

  async function saveJob(job) {
    const db = await openDB();
    const tx = db.transaction('jobs', 'readwrite');
    tx.objectStore('jobs').put(job);
    await txDone(tx);
  }

  async function saveTile(tile) {
    const db = await openDB();
    const tx = db.transaction('tiles', 'readwrite');
    tx.objectStore('tiles').put({
      ...tile,
      key: `${tile.jobId}_${String(tile.index).padStart(4, '0')}`
    });
    await txDone(tx);
  }

  async function getJob(jobId) {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('jobs', 'readonly');
      const req = tx.objectStore('jobs').get(jobId);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => reject(req.error);
    });
  }

  async function getTiles(jobId) {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('tiles', 'readonly');
      const idx = tx.objectStore('tiles').index('by_job');
      const req = idx.getAll(jobId);
      req.onsuccess = () => {
        const list = (req.result || []).sort((a, b) => a.index - b.index);
        resolve(list);
      };
      req.onerror = () => reject(req.error);
    });
  }

  async function deleteJob(jobId) {
    const db = await openDB();
    const tx = db.transaction(['jobs', 'tiles'], 'readwrite');
    tx.objectStore('jobs').delete(jobId);
    const tileStore = tx.objectStore('tiles');
    const idx = tileStore.index('by_job');
    const keysReq = idx.getAllKeys(jobId);
    keysReq.onsuccess = () => {
      for (const k of keysReq.result || []) {
        tileStore.delete(k);
      }
    };
    await txDone(tx);
  }

  async function pruneOldJobs(keepJobId) {
    const db = await openDB();
    const jobs = await new Promise((resolve, reject) => {
      const tx = db.transaction('jobs', 'readonly');
      const req = tx.objectStore('jobs').getAll();
      req.onsuccess = () => resolve(req.result || []);
      req.onerror = () => reject(req.error);
    });
    const now = Date.now();
    jobs.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    const toDelete = [];
    jobs.forEach((job, i) => {
      if (job.id === keepJobId) return;
      if (i >= MAX_JOBS || now - (job.createdAt || 0) > MAX_AGE_MS) {
        toDelete.push(job.id);
      }
    });
    for (const id of toDelete) {
      await deleteJob(id);
    }
  }

  global.EdgeInkDB = {
    openDB,
    saveJob,
    saveTile,
    getJob,
    getTiles,
    deleteJob,
    pruneOldJobs
  };
})(typeof self !== 'undefined' ? self : window);
