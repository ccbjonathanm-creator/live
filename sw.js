// Live - service worker (PWA)
//
// Deux roles :
//  1) rendre l'appli installable et lancable hors-ligne (cache du "shell"),
//     strategie RESEAU-D'ABORD avec repli cache (les MAJ arrivent toutes seules,
//     et si le reseau tombe l'appli s'ouvre quand meme).
//  2) recevoir le PUSH WEB (reveil hors-ligne sur iPhone/Android navigateur) :
//     le Worker envoie un push VIDE, on affiche une notification et on previent
//     l'appli ouverte pour qu'elle rouvre le reseau et vide sa boite aux lettres.
//
// Ce SW ne tourne QUE dans le navigateur / la PWA. Dans l'APK Android (Capacitor)
// le reveil passe par FCM natif, pas par ici.

const CACHE = "live-v8";

// Coeur de l'appli a garder pour un lancement hors-ligne. Le reste (au besoin)
// est mis en cache au vol lors du premier chargement reseau reussi.
const SHELL = [
  ".",
  "index.html",
  "garde-style.js",
  "css/style.css",
  "vendor/sodium.js",
  "vendor/qrcode.js",
  "vendor/jsqr.js",
  "js/crypto.js",
  "js/prefs.js",
  "js/model.js",
  "js/vault.js",
  "js/blobs.js",
  "js/licence.js",
  "js/lock.js",
  "js/biometric.js",
  "js/skredcode.js",
  "js/relations.js",
  "js/qr.js",
  "js/qrscan.js",
  "js/signaling.js",
  "js/net.js",
  "js/push.js",
  "js/vendeur.js",
  "js/app.js",
  "manifest.webmanifest",
  "icons/icon-192.png",
  "icons/icon-512.png",
  "icons/live-ui-premium-v1.png",
  "icons/live-emotes-premium-v1.png",
];

self.addEventListener("install", (e) => {
  e.waitUntil(
    caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

// Reseau d'abord (revalidation), repli cache. On ne met en cache que le GET
// same-origin ; on ne touche jamais aux appels reseau de la signalisation
// (WebSocket, /turn, etc. ne passent pas par fetch de toute facon).
self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  e.respondWith(
    fetch(req)
      .then((res) => {
        if (res && res.ok) {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(req, copy)).catch(() => {});
        }
        return res;
      })
      .catch(() => caches.match(req).then((hit) => hit || (req.mode === 'navigate' ? caches.match("index.html") : Response.error())))
  );
});

// Reveil : le Worker envoie un push (vide). iOS EXIGE qu'on affiche une
// notification a chaque push, sinon il revoque l'abonnement. On previent aussi
// l'appli si elle est ouverte pour qu'elle rouvre le reseau tout de suite.
self.addEventListener("push", (e) => {
  e.waitUntil((async () => {
    let title = "Live";
    let body = "Nouveau message";
    try {
      if (e.data) {
        const d = e.data.json();
        if (d && d.title) title = d.title;
        if (d && d.body) body = d.body;
      }
    } catch { /* push vide : on garde le texte par defaut */ }

    await self.registration.showNotification(title, {
      body,
      tag: "live",
      renotify: true,
      icon: "icons/icon-192.png",
      badge: "icons/icon-192.png",
    });

    const cs = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    for (const c of cs) c.postMessage({ type: "live-wake" });
  })());
});

self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  e.waitUntil((async () => {
    const cs = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    for (const c of cs) {
      c.postMessage({ type: "live-wake" });
      if ("focus" in c) return c.focus();
    }
    if (self.clients.openWindow) return self.clients.openWindow(".");
  })());
});
