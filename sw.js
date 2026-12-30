// Hält die App selbst am Gerät, damit sie auch ohne Internet startet.
const CACHE = "inventur-2";
const DATEIEN = ["./", "index.html", "style.css", "config.js", "gemeinsam.js", "app.js", "zxing.min.js", "icon.svg", "manifest.webmanifest"];
self.addEventListener("install", e => { self.skipWaiting(); e.waitUntil(caches.open(CACHE).then(c => c.addAll(DATEIEN))); });
self.addEventListener("activate", e => e.waitUntil(caches.keys().then(k => Promise.all(k.filter(n => n.startsWith("inventur-") && n !== CACHE).map(n => caches.delete(n)))).then(() => self.clients.claim())));
self.addEventListener("fetch", e => {
  if (e.request.method !== "GET" || new URL(e.request.url).origin !== location.origin) return;
  e.respondWith((async () => {
    const c = await caches.open(CACHE), alt = await c.match(e.request, { ignoreSearch: true });
    const netz = fetch(e.request).then(r => { if (r.ok) c.put(e.request, r.clone()); return r; });
    if (!alt) return netz;
    netz.catch(() => {});
    return Promise.race([netz.catch(() => alt), new Promise(ok => setTimeout(ok, 2500, alt))]);
  })());
});
