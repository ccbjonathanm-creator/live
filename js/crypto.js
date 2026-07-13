// Live - couche cryptographique (phase 2)
// S'appuie sur libsodium (embarque en local, aucun code distant).
//
// Chaque IDENTITE possede :
//   - une paire de cles X25519 (crypto_box) pour chiffrer les echanges
//   - une paire de cles Ed25519 (crypto_sign) pour prouver/signer son identite
// Les cles SECRETES ne quittent jamais l'appareil.
//
// Le "Skredcode" (invitation) ne contient que les cles PUBLIQUES + un point
// de rendez-vous (twincode d'invitation). Il est signe pour garantir qu'il
// n'a pas ete falsifie.

const LiveCrypto = (() => {
  let S = null; // reference vers sodium une fois pret

  async function ready() {
    if (S) return S;
    await window.sodium.ready;
    S = window.sodium;
    return S;
  }

  // --- Encodage base64 URL-safe (compact, sans padding, passe dans une URL) ---
  const b64 = (bytes) => S.to_base64(bytes, S.base64_variants.URLSAFE_NO_PADDING);
  const ub64 = (str) => S.from_base64(str, S.base64_variants.URLSAFE_NO_PADDING);
  const utf8 = (str) => S.from_string(str);
  const fromUtf8 = (bytes) => S.to_string(bytes);
  const hex = (bytes) => S.to_hex(bytes);

  // Genere une nouvelle identite complete (cles + id local).
  function newIdentity(name) {
    const box = S.crypto_box_keypair();   // X25519
    const sign = S.crypto_sign_keypair(); // Ed25519
    return {
      id: hex(S.randombytes_buf(8)),
      name: (name || "").trim(),
      boxPk: b64(box.publicKey),
      boxSk: b64(box.privateKey),
      signPk: b64(sign.publicKey),
      signSk: b64(sign.privateKey),
      // Point de rendez-vous STABLE : c'est le twincode sur lequel on ecoute
      // les nouvelles prises de contact. Doit rester constant (il est dans le
      // Skredcode qu'on a distribue), donc genere une seule fois ici.
      inviteTwincode: newTwincode(),
      createdAt: Date.now(),
    };
  }

  // Un twincode d'invitation = point de rendez-vous aleatoire et opaque.
  function newTwincode() {
    return hex(S.randombytes_buf(16));
  }

  // Signature detachee d'un contenu (pour l'invitation).
  function sign(bytes, signSkB64) {
    return b64(S.crypto_sign_detached(bytes, ub64(signSkB64)));
  }
  function verify(sigB64, bytes, signPkB64) {
    try {
      return S.crypto_sign_verify_detached(ub64(sigB64), bytes, ub64(signPkB64));
    } catch {
      return false;
    }
  }

  // Cle partagee entre deux identites (Diffie-Hellman X25519).
  // beforenm(pkPair, skPair) donne le MEME secret des deux cotes.
  function sharedKey(peerBoxPkB64, myBoxSkB64) {
    return S.crypto_box_beforenm(ub64(peerBoxPkB64), ub64(myBoxSkB64));
  }

  // A partir du secret partage, on derive DE FACON DETERMINISTE la paire de
  // twincodes de la relation : les deux appareils calculent la meme paire,
  // sans jamais l'echanger. Opaques pour le serveur (labels de routage).
  // Convention d'ordre : la cle publique la plus "petite" = partie 0.
  function deriveTwincodes(sharedKeyBytes, myBoxPkB64, peerBoxPkB64) {
    const tc0 = hex(S.crypto_generichash(16, utf8("LIVE-TC-0"), sharedKeyBytes));
    const tc1 = hex(S.crypto_generichash(16, utf8("LIVE-TC-1"), sharedKeyBytes));
    const iAmParty0 = myBoxPkB64 < peerBoxPkB64;
    return iAmParty0
      ? { myTwincode: tc0, peerTwincode: tc1 } // je suis p0 : j'ecoute sur tc0
      : { myTwincode: tc1, peerTwincode: tc0 };
  }

  // Empreinte courte et lisible d'une cle publique (pour verification visuelle
  // facon "safety number", anti man-in-the-middle).
  function fingerprint(signPkB64) {
    const h = hex(S.crypto_generichash(8, ub64(signPkB64)));
    return h.match(/.{1,4}/g).join(" ").toUpperCase();
  }

  // --- Chiffrement des echanges ---

  // Scelle un objet a destination d'une cle publique (chiffrement ANONYME :
  // l'expediteur n'est pas revele). Sert a la toute premiere prise de contact,
  // quand le destinataire ne connait pas encore notre cle. Seul lui peut ouvrir.
  function sealTo(peerBoxPkB64, obj) {
    const c = S.crypto_box_seal(utf8(JSON.stringify(obj)), ub64(peerBoxPkB64));
    return b64(c);
  }
  function openSealed(myBoxPkB64, myBoxSkB64, sealB64) {
    const m = S.crypto_box_seal_open(ub64(sealB64), ub64(myBoxPkB64), ub64(myBoxSkB64));
    return JSON.parse(fromUtf8(m));
  }

  // Chiffrement symetrique avec le secret partage de la relation (une fois le
  // lien etabli). Nonce aleatoire a chaque message.
  function encShared(sharedKeyBytes, obj) {
    const nonce = S.randombytes_buf(S.crypto_secretbox_NONCEBYTES);
    const c = S.crypto_secretbox_easy(utf8(JSON.stringify(obj)), nonce, sharedKeyBytes);
    return { n: b64(nonce), c: b64(c) };
  }
  function decShared(sharedKeyBytes, env) {
    const m = S.crypto_secretbox_open_easy(ub64(env.c), ub64(env.n), sharedKeyBytes);
    return JSON.parse(fromUtf8(m));
  }

  return {
    ready, newIdentity, newTwincode, sign, verify,
    sharedKey, deriveTwincodes, fingerprint,
    sealTo, openSealed, encShared, decShared,
    b64, ub64, utf8, fromUtf8, hex,
  };
})();
