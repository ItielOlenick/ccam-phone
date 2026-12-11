/**
 * @description Service Worker for caching static assets and handling push notifications.
 * @author Son Nguyen <hoangson091104@gmail.com>
 */

// Bump this any time the SW logic changes - old clients will install the new
// SW, drop their existing caches in `activate`, and `skipWaiting` so the
// freshly-built bundle starts being served on the very next request.
// Kept at v2 on purpose: a new name would drop the cached bundles and make the phone download
// them all again; the navigation change below needs no cache reset.
const CACHE_NAME = "dashboard-v2";
/** Cache key of the app shell (index.html), the same for every route. */
const SHELL_KEY = "/__app-shell";
/** How long opening the app waits for the network before using the saved shell. */
const NAV_TIMEOUT_MS = 2500;

self.addEventListener("install", () => {
  // No pre-cache: network-first below means the cache fills lazily, and
  // there's nothing to "warm" - the v1 SW was pre-caching `/`, which is
  // exactly the file most likely to go stale after a rebuild.
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  // Skip API, WebSocket, and Vite HMR endpoints
  if (
    url.pathname.startsWith("/api/") ||
    url.pathname.startsWith("/ws") ||
    url.pathname.includes("__vite")
  )
    return;

  // Hashed bundles under /assets/ are immutable for a given URL - cache-first
  // is safe and fast. A new build emits new filenames, so stale entries simply
  // don't get re-requested.
  if (url.pathname.startsWith("/assets/")) {
    event.respondWith(
      caches.match(request).then(
        (cached) =>
          cached ||
          fetch(request).then((response) => {
            if (response.ok && response.type === "basic") {
              const clone = response.clone();
              caches.open(CACHE_NAME).then((cache) => cache.put(request, clone));
            }
            return response;
          })
      )
    );
    return;
  }

  // Opening the app (a page navigation): network-first, but on a slow connection the saved
  // shell is used after NAV_TIMEOUT_MS while the network copy still lands in the cache for next
  // time. Every route serves the same shell, so one copy is kept under SHELL_KEY.
  if (request.mode === "navigate") {
    const network = fetch(request).then((response) => {
      if (response.ok && response.type === "basic") {
        const clone = response.clone();
        caches.open(CACHE_NAME).then((cache) => cache.put(SHELL_KEY, clone));
      }
      return response;
    });
    event.waitUntil(network.catch(() => undefined));
    event.respondWith(
      new Promise((resolve) => {
        let settled = false;
        const finish = (response) => {
          if (settled || !response) return false;
          settled = true;
          resolve(response);
          return true;
        };
        const fromCache = () =>
          caches
            .match(SHELL_KEY)
            .then((c) => c || caches.match(request))
            .then((c) => c || caches.match("/"));
        const timer = setTimeout(() => {
          fromCache().then((c) => finish(c));
        }, NAV_TIMEOUT_MS);
        network
          .then((response) => {
            clearTimeout(timer);
            finish(response);
          })
          .catch(() => {
            clearTimeout(timer);
            fromCache().then((c) => {
              if (!finish(c)) finish(Response.error());
            });
          });
      })
    );
    return;
  }

  // Everything else (sw.js, manifest, icons): network-first
  // with cache fallback. The user always gets the freshest UI while online and
  // a sensible fallback when offline.
  event.respondWith(
    fetch(request)
      .then((response) => {
        if (response.ok && response.type === "basic") {
          const clone = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(request, clone));
        }
        return response;
      })
      .catch(() => caches.match(request).then((c) => c || caches.match("/")))
  );
});

// --- Push notifications (existing) ---

self.addEventListener("push", (event) => {
  const data = event.data
    ? event.data.json()
    : { title: "Agent Monitor", body: "New notification" };
  const { title, ...options } = data;
  // Pushes about a chat (they carry data.url) are skipped while the app is open on screen: the
  // Board and the chat already show it. Pushes without a link (the bell's test push) always show.
  const aboutChat = !!(options.data && options.data.url);
  event.waitUntil(
    clients
      .matchAll({ type: "window", includeUncontrolled: true })
      .then((list) => {
        if (aboutChat && list.some((c) => c.visibilityState === "visible")) return;
        return self.registration.showNotification(title, { silent: false, ...options });
      })
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil(
    clients.matchAll({ type: "window" }).then((windowClients) => {
      // Pushes about a session carry its page (data.url): open it there.
      const url = event.notification.data && event.notification.data.url;
      for (const client of windowClients) {
        if (client.focus) {
          if (url && client.navigate)
            return client.navigate(url).then((c) => (c || client).focus());
          return client.focus();
        }
      }
      if (url && clients.openWindow) return clients.openWindow(url);
    })
  );
});
