// Live - reveil hors-ligne : FCM natif (APK Android) OU Web Push (PWA iPhone/navigateur)
//
// Deux mondes, un seul but : reveiller l'appareil quand un message arrive alors
// que l'appli est fermee.
//
//  - APK Android (Capacitor) : plugin natif @capacitor/push-notifications ->
//    JETON FCM. Le Worker envoie un push FCM vide sur ce jeton.
//  - PWA (iPhone Safari installe sur l'ecran d'accueil, ou Chrome/Edge) :
//    standard Web Push (VAPID). On enregistre le service worker, on s'abonne
//    au PushManager avec la cle VAPID publique, et on remonte l'ABONNEMENT au
//    Worker. Le Worker envoie un push web vide sur l'endpoint de l'abonnement ;
//    le service worker (sw.js) affiche la notif et previent l'appli.
//
// app.js relaie : onToken -> net.setPushToken (FCM), onWebPush -> net.setWebPush
// (abonnement), onWake -> l'appli rouvre le reseau et vide sa boite aux lettres.
//
// Cle VAPID publique (paire dans secrets/live-vapid.json ; la privee est un
// secret du Worker). C'est une donnee PUBLIQUE, sans risque a embarquer.
const LIVE_VAPID_PUBLIC =
  "BHQ4R58eCRmwdnllPN-WO9tr74kAcXAIFu5EqRRC04gBZQtAwM0KzsheMso_boiuuVYeNJmnz-SqgmRksDyzmWo";

const LivePush = (() => {
  let token = null;      // jeton FCM (APK)
  let webSub = null;     // abonnement Web Push (PWA), forme { endpoint, keys }
  let swReg = null;      // enregistrement du service worker
  const tokenCbs = [];
  const webCbs = [];
  const wakeCbs = [];
  let started = false;

  function isNative() {
    return !!(window.Capacitor && window.Capacitor.isNativePlatform &&
      window.Capacitor.isNativePlatform());
  }
  function plugin() {
    return window.Capacitor && window.Capacitor.Plugins &&
      window.Capacitor.Plugins.PushNotifications;
  }
  // Le navigateur sait-il faire du Web Push ? (Safari iOS : seulement en PWA
  // installee sur l'ecran d'accueil, iOS 16.4+.)
  function webCapable() {
    return ("serviceWorker" in navigator) &&
      ("PushManager" in window) &&
      ("Notification" in window);
  }

  function fireToken(t) {
    token = t;
    tokenCbs.forEach((cb) => { try { cb(t); } catch {} });
  }
  function fireWeb(s) {
    webSub = s;
    webCbs.forEach((cb) => { try { cb(s); } catch {} });
  }
  function fireWake() {
    wakeCbs.forEach((cb) => { try { cb(); } catch {} });
  }

  // base64url -> Uint8Array (pour applicationServerKey)
  function b64uToU8(s) {
    const pad = "=".repeat((4 - (s.length % 4)) % 4);
    const b64 = (s + pad).replace(/-/g, "+").replace(/_/g, "/");
    const raw = atob(b64);
    const u8 = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) u8[i] = raw.charCodeAt(i);
    return u8;
  }

  // ---- Chemin APK Android : FCM natif (inchange) --------------------------
  async function initNative() {
    const PN = plugin();
    if (!PN) return;
    try {
      if (PN.createChannel) {
        await PN.createChannel({
          id: "live_messages",
          name: "Messages",
          description: "Reveil a la reception d'un message",
          importance: 5,
          visibility: 1,
        }).catch(() => {});
      }
      PN.addListener("registration", (t) => { if (t && t.value) fireToken(t.value); });
      PN.addListener("registrationError", () => {});
      PN.addListener("pushNotificationReceived", () => fireWake());
      PN.addListener("pushNotificationActionPerformed", () => fireWake());

      let status = (await PN.checkPermissions()).receive;
      if (status !== "granted") status = (await PN.requestPermissions()).receive;
      if (status === "granted") await PN.register();
    } catch { /* pas de push : l'appli marche quand les deux sont en ligne */ }
  }

  // ---- Chemin PWA : service worker + Web Push -----------------------------
  async function initWeb() {
    if (!("serviceWorker" in navigator)) return;
    try {
      swReg = await navigator.serviceWorker.register("sw.js");
      // Le SW nous previent d'un reveil (push recu / notif tapee).
      navigator.serviceWorker.addEventListener("message", (ev) => {
        if (ev.data && ev.data.type === "live-wake") fireWake();
      });
    } catch { /* SW indispo : l'appli reste utilisable, sans install ni push */ }

    if (!webCapable()) return;
    // Si la permission est deja accordee, on (re)synchronise l'abonnement.
    // Sinon on attend un geste utilisateur (enableWebPush), obligatoire sur iOS.
    if (Notification.permission === "granted") {
      await subscribe().catch(() => {});
    }
  }

  // S'abonne au Web Push et remonte l'abonnement. Doit etre appelable depuis un
  // clic (iOS impose un geste utilisateur pour Notification.requestPermission).
  async function subscribe() {
    if (!swReg) swReg = await navigator.serviceWorker.ready;
    let sub = await swReg.pushManager.getSubscription();
    if (!sub) {
      sub = await swReg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: b64uToU8(LIVE_VAPID_PUBLIC),
      });
    }
    const j = sub.toJSON(); // { endpoint, keys: { p256dh, auth } }
    fireWeb({ endpoint: j.endpoint, keys: j.keys });
    return webSub;
  }

  // Demande la permission (geste utilisateur) puis s'abonne. Renvoie l'etat.
  async function enableWebPush() {
    if (isNative() || !webCapable()) return "unsupported";
    try {
      let perm = Notification.permission;
      if (perm === "default") perm = await Notification.requestPermission();
      if (perm !== "granted") return perm; // "denied"
      await subscribe();
      return "granted";
    } catch {
      return "error";
    }
  }

  async function init() {
    if (started) return;
    started = true;
    if (isNative()) await initNative();
    else await initWeb();
  }

  return {
    init,
    enableWebPush,                 // a cabler sur un bouton (Reglages) pour iOS
    token: () => token,
    webSub: () => webSub,
    // Etat pour l'UI : 'unsupported' | 'default' | 'granted' | 'denied'
    webPermission: () =>
      (isNative() || !webCapable()) ? "unsupported" : Notification.permission,
    onToken: (cb) => { tokenCbs.push(cb); if (token) { try { cb(token); } catch {} } },
    onWebPush: (cb) => { webCbs.push(cb); if (webSub) { try { cb(webSub); } catch {} } },
    onWake: (cb) => { wakeCbs.push(cb); },
  };
})();

window.LivePush = LivePush;
