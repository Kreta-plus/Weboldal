// Fecnify service worker (a szerver tölti ki a verziót és a fájllistát: zsirkreta/__init__.py, _sw_source).
// A felület fájljai az eszközön tárolódnak, így az app hálózat nélkül, azonnal elindul. Az adatok (/api/) sosem
// kerülnek ide: azok mindig a szerverről jönnek. Új kiadásnál az új fájlok a háttérben töltődnek le egy új tárba,
// és az oldal (amikor a háttérbe kerül) átvált rájuk; a régi tár ezután törlődik.
const VERSION = "__VERSION__";
const ASSETS = __ASSETS__;
const CACHE = "fecnify-" + VERSION;

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(ASSETS.map((u) => new Request(u, { cache: "reload" })))));
});

self.addEventListener("activate", (e) => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (k.startsWith("fecnify-") && k !== CACHE) await caches.delete(k);
    await self.clients.claim();
  })());
});

// az oldal kéri, amikor a háttérbe került: az új verzió átveheti az irányítást
self.addEventListener("message", (e) => { if (e.data === "skip") self.skipWaiting(); });

self.addEventListener("fetch", (e) => {
  const req = e.request, url = new URL(req.url);
  if (req.method !== "GET" || url.origin !== location.origin || url.pathname.startsWith("/api/") || url.pathname === "/sw.js") return;
  // az app oldala (a címsorban bármi lehet a # előtt): mindig a tárolt index.html, azonnal
  if (req.mode === "navigate") {
    if (url.pathname === "/aszf") return; // az ÁSZF mindig a szerverről
    e.respondWith(caches.match("/", { cacheName: CACHE }).then((r) => r || fetch(req)));
    return;
  }
  e.respondWith(caches.match(url.pathname, { cacheName: CACHE }).then((r) => r || fetch(req)));
});
