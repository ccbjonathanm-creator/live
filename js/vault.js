// Live - coffre de la cle maitresse (chiffrement au repos, couche 2)
//
// Toutes les donnees locales sensibles sont chiffrees au repos avec une CLE
// MAITRESSE aleatoire (libsodium secretbox) :
//   - le modele (js/model.js) : identites + CLES PRIVEES, contacts, messages
//   - les blobs (js/blobs.js) : photos, audio, pieces jointes
//
// La cle maitresse est rangee dans le COFFRE MATERIEL du telephone (Keystore
// Android / Keychain iOS) via le plugin @capgo/capacitor-native-biometric
// (setCredentials/getCredentials), donc NON extractible par cable (couplee a la
// couche 1 : release non-debuggable + allowBackup=false). getCredentials ne
// demande PAS la biometrie (verifyIdentity est separe) : la cle est donc
// recuperable au demarrage sans invite.
//
// Reglages de repli (par ordre de degradation) :
//   - natif mais coffre indisponible (ex : aucun verrou d'ecran) -> localStorage
//     (cle a cote des donnees = protection nulle, mais evite la perte de donnees ;
//     le tuto rappellera de mettre un verrou d'ecran, cf. couche 3 OS).
//   - navigateur / preview -> localStorage (uniquement pour tester le code path).
//
// A appeler UNE fois au demarrage, apres LiveCrypto.ready() (utilise window.sodium).

const LiveVault = (() => {
  const profile = (window.LiveModel && LiveModel.profile) || "";
  const SERVER = "fr.generationapp.live.vault" + (profile ? "." + profile : "");
  const LSKEY = "live.vault.k" + (profile ? "." + profile : ""); // repli
  let key = null; // Uint8Array(32) une fois deverrouille

  function isNative() {
    return !!(window.Capacitor && window.Capacitor.isNativePlatform &&
      window.Capacitor.isNativePlatform());
  }
  function bioPlugin() {
    return window.Capacitor && window.Capacitor.Plugins &&
      window.Capacitor.Plugins.NativeBiometric;
  }

  const S = () => window.sodium;
  // base64 standard (le coffre natif stocke une chaine ; pas besoin d'URL-safe)
  const b64 = (b) => S().to_base64(b, S().base64_variants.ORIGINAL);
  const ub64 = (s) => S().from_base64(s, S().base64_variants.ORIGINAL);
  const generate = () => S().randombytes_buf(S().crypto_secretbox_KEYBYTES); // 32

  async function unlock() {
    if (key) return key;
    const P = bioPlugin();

    if (isNative() && P && P.getCredentials) {
      // 1) deja dans le coffre materiel ?
      try {
        const c = await P.getCredentials({ server: SERVER });
        if (c && c.password) { key = ub64(c.password); return key; }
      } catch { /* pas de cle stockee : on continue */ }

      // 2) repli localStorage present (coffre indispo a un lancement precedent) ?
      const raw = localStorage.getItem(LSKEY);
      if (raw) {
        key = ub64(raw);
        // tente de la remonter dans le coffre materiel pour les prochaines fois
        try {
          await P.setCredentials({ username: "live", password: raw, server: SERVER });
          localStorage.removeItem(LSKEY);
        } catch { /* on garde le repli localStorage */ }
        return key;
      }

      // 3) premiere fois : on cree la cle et on la range dans le coffre
      key = generate();
      try {
        await P.setCredentials({ username: "live", password: b64(key), server: SERVER });
      } catch {
        // coffre indisponible (ex : pas de verrou d'ecran) -> repli localStorage
        localStorage.setItem(LSKEY, b64(key));
      }
      return key;
    }

    // Navigateur / preview : cle dans localStorage (dev seulement).
    const raw = localStorage.getItem(LSKEY);
    if (raw) { key = ub64(raw); return key; }
    key = generate();
    localStorage.setItem(LSKEY, b64(key));
    return key;
  }

  function ready() { return !!key; }

  // --- Chiffrement d'une chaine (modele) -> "nonce.cipher" en base64 ---
  function encStr(str) {
    const s = S();
    const nonce = s.randombytes_buf(s.crypto_secretbox_NONCEBYTES);
    const c = s.crypto_secretbox_easy(s.from_string(str), nonce, key);
    return b64(nonce) + "." + b64(c);
  }
  function decStr(env) {
    const s = S();
    const i = env.indexOf(".");
    const nonce = ub64(env.slice(0, i));
    const c = ub64(env.slice(i + 1));
    return s.to_string(s.crypto_secretbox_open_easy(c, nonce, key));
  }

  // --- Chiffrement d'octets bruts (blobs) -> { n, c } en base64 ---
  function encBytes(bytes) {
    const s = S();
    const nonce = s.randombytes_buf(s.crypto_secretbox_NONCEBYTES);
    const c = s.crypto_secretbox_easy(bytes, nonce, key);
    return { n: b64(nonce), c: b64(c) };
  }
  function decBytes(env) {
    const s = S();
    return s.crypto_secretbox_open_easy(ub64(env.c), ub64(env.n), key);
  }

  return { unlock, ready, encStr, decStr, encBytes, decBytes };
})();

window.LiveVault = LiveVault;
