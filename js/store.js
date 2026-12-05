// store.js -- keeps files in this browser only (IndexedDB): the user's ROMs, the disks with what the programs wrote,
//   the tapes, and what was in the drives last time.  Nothing is sent anywhere.
(function (g) {
  'use strict';
  const DB = 'mzplayer', ST = 'files';
  let dbp = null;
  function open() {
    if (dbp) return dbp;
    dbp = new Promise((res, rej) => {
      if (!g.indexedDB) { rej(new Error('no IndexedDB')); return; }
      const r = g.indexedDB.open(DB, 1);
      r.onupgradeneeded = () => r.result.createObjectStore(ST);
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
    return dbp;
  }
  async function tx(mode, f) {
    const db = await open();
    return new Promise((res, rej) => {
      const t = db.transaction(ST, mode), s = t.objectStore(ST);
      const r = f(s);
      t.oncomplete = () => res(r && r.result);
      t.onerror = () => rej(t.error);
    });
  }
  const Store = {
    get: k => tx('readonly', s => s.get(k)).catch(() => null),
    put: (k, v) => tx('readwrite', s => s.put(v, k)).catch(() => null),
    del: k => tx('readwrite', s => s.delete(k)).catch(() => null),
    // everything kept, as [[key, value], ...] (for the backup file, backup.js)
    async all() {
      const db = await open();
      return new Promise((res, rej) => {
        const t = db.transaction(ST, 'readonly'), s = t.objectStore(ST), k = s.getAllKeys(), v = s.getAll();
        t.oncomplete = () => res(k.result.map((x, i) => [x, v.result[i]]));
        t.onerror = () => rej(t.error);
      });
    },
    // a short name for the contents of a file (FNV-1a, 32 bits x 2)
    hash(bytes) {
      let a = 0x811c9dc5, b = 0x01000193 ^ bytes.length;
      for (let i = 0; i < bytes.length; i++) { a = Math.imul(a ^ bytes[i], 0x01000193); b = Math.imul(b ^ bytes[i], 0x85ebca6b); }
      return (a >>> 0).toString(16).padStart(8, '0') + (b >>> 0).toString(16).padStart(8, '0');
    }
  };
  g.MZStore = Store;
})(typeof globalThis !== 'undefined' ? globalThis : this);
