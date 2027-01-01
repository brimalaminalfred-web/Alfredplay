const CACHE_NAME = "alfredplay-shell-v3";
const SHELL_ASSETS = [
  "/alfredplay.html",
  "/manifest.json"
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(SHELL_ASSETS))
  );
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    )
  );
  self.clients.claim();
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  const url = new URL(req.url);

  // Never cache Netlify Functions, MP4 streams, or range requests
  if (
    req.method !== "GET" ||
    url.pathname.startsWith("/.netlify/functions/") ||
    url.headers.has("range") ||
    url.pathname.endsWith(".mp4")
  ) {
    return;
  }

  // Only handle same-origin static assets
  if (url.origin !== self.location.origin) return;

  // Always fetch catalog.json fresh so posters/series update automatically
  if (url.pathname.endsWith("/catalog.json")) {
    event.respondWith(
      fetch(req, { cache: "no-store" }).catch(() => caches.match(req))
    );
    return;
  }

  event.respondWith(
    fetch(req)
      .then((res) => {
        if (res && res.ok) {
          const copy = res.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(req, copy));
        }
        return res;
      })
      .catch(() => caches.match(req))
  );
});
