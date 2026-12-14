/* TalkBridge · Copia local de /frases.html para usarla sin cobertura.
   Solo intercepta /frases.html (primero red, si falla la copia guardada). El resto de la app no se toca. */
const CACHE = "tb-frases-v2";
const PAGE = "/frases.html";

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.add(PAGE)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith("tb-frases-") && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== self.location.origin || url.pathname !== PAGE) return;
  e.respondWith(
    fetch(e.request)
      .then((res) => {
        if (res.ok) {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(PAGE, copy));
        }
        return res;
      })
      .catch(() => caches.match(PAGE).then((r) => r || Response.error())),
  );
});
