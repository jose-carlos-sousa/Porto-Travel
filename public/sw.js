// Minimal offline support: cache the app shell and static GTFS data;
// live /api/* calls always go to the network.
const VERSION = "v7";
const SHELL = ["/", "/index.html", "/style.css", "/app.js", "/trip.js", "/js/transit.js", "/js/planner.js", "/js/live.js", "/js/places.js", "/js/calendar.js", "/js/poller.js", "/js/unir.js",
  "/ask.js", "/js/agent.js", "/js/agent-tools.js", "/js/richtext.js", "/js/cards.js", "/js/i18n.js", "/js/board.js",
  "/vendor/leaflet/leaflet.js", "/vendor/leaflet/leaflet.css", "/icon.svg", "/manifest.webmanifest"];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== VERSION).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});
self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== location.origin || url.pathname.startsWith("/api/")) return;
  // network-first so deploys show up immediately; fall back to cache offline
  e.respondWith(
    fetch(e.request).then((r) => {
      if (r.ok) { const copy = r.clone(); caches.open(VERSION).then((c) => c.put(e.request, copy)); }
      return r;
    }).catch(() => caches.match(e.request))
  );
});
