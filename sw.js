// sw.js -- lets the player start without a network once it has been opened (2026-12-04).
//   The network comes first (so a new version always shows up); the saved copy is used only when the network fails.
//   Nothing of the user's (ROMs, disks, saves) goes through here: those live in the browser's own storage.
const CACHE = 'mz2k-shell';
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', e => {
  const q = e.request;
  if (q.method !== 'GET' || new URL(q.url).origin !== location.origin) return;
  e.respondWith((async () => {
    const c = await caches.open(CACHE);
    try {
      const r = await fetch(q);
      if (r.ok) {
        // a script saved under an older ?v= tag is dropped, so that the saved copies do not pile up
        const u = new URL(q.url);
        if (u.search.startsWith('?v=')) for (const k of await c.keys()) { const o = new URL(k.url); if (o.pathname === u.pathname && o.search !== u.search) await c.delete(k); }
        await c.put(q, r.clone());
      }
      return r;
    } catch (err) {
      const hit = await c.match(q, { ignoreSearch: false }) || await c.match(q, { ignoreSearch: true });
      if (hit) return hit;
      throw err;
    }
  })());
});
