// Live - verrou par code PIN (ecran de deverrouillage a l'ouverture)
//
// Le code n'est JAMAIS stocke en clair : on garde seulement une empreinte
// derivee (BLAKE2b keye, itere) + un sel aleatoire. Meme build de libsodium
// que le reste de l'appli (pas de crypto_pwhash/Argon2 dispo), donc derivation
// par iterations de crypto_generichash, comme le mode vendeur.
//
// Honnetete : ce verrou protege l'INTERFACE (quelqu'un qui prend ton telephone
// deverrouille). Il ne chiffre pas encore le stockage local lui-meme ; un acces
// technique avance au telephone reste un autre niveau de menace.

const LiveLock = (() => {
  const profile = (LiveModel && LiveModel.profile) || "";
  const KEY = "live.lock" + (profile ? "." + profile : "");
  const ITER = 120000; // ~125 ms, suffisant pour un code local
  let S = null;
  const B64 = () => S.base64_variants.URLSAFE_NO_PADDING;

  async function ready() {
    S = await LiveCrypto.ready();
    return S;
  }

  function isSet() {
    return !!localStorage.getItem(KEY);
  }

  // Derive une empreinte 32 octets a partir du code et d'un sel (Uint8Array).
  function derive(pin, salt) {
    let h = S.crypto_generichash(32, S.from_string(String(pin)), salt);
    for (let i = 0; i < ITER; i++) h = S.crypto_generichash(32, h, salt);
    return h;
  }

  function setPin(pin) {
    const salt = S.randombytes_buf(16);
    const h = derive(pin, salt);
    localStorage.setItem(KEY, JSON.stringify({
      s: S.to_base64(salt, B64()),
      h: S.to_base64(h, B64()),
    }));
  }

  function verify(pin) {
    try {
      const o = JSON.parse(localStorage.getItem(KEY));
      const salt = S.from_base64(o.s, B64());
      const h = derive(pin, salt);
      return S.to_hex(h) === S.to_hex(S.from_base64(o.h, B64()));
    } catch {
      return false;
    }
  }

  function clear() {
    localStorage.removeItem(KEY);
  }

  return { ready, isSet, setPin, verify, clear };
})();
