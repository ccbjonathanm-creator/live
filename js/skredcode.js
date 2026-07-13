// Live - le "Skredcode" : l'invitation qu'on partage pour etre ajoute (phase 2)
//
// Contenu (cles PUBLIQUES uniquement + point de rendez-vous) :
//   v   : version du format
//   n   : nom affiche (optionnel)
//   bpk : cle publique de chiffrement (X25519)
//   spk : cle publique d'identite (Ed25519)
//   inv : twincode d'invitation (ou le pair repond pour finaliser le lien)
//   sig : signature Ed25519 de tout le reste (anti-falsification)
//
// Formats de sortie :
//   - token  : "LIVE1:<base64url>"  (mis dans le QR code)
//   - link   : "https://.../i#<base64url>"  (invitation par lien)

const Skredcode = (() => {
  const PREFIX = "LIVE1:";
  const LINK_BASE = "https://live.generationapp.fr/i";

  // Serialisation canonique (ordre de cles fixe) pour que la signature soit
  // reproductible a l'identique des deux cotes.
  function canonical(o) {
    return JSON.stringify({ v: o.v, n: o.n, bpk: o.bpk, spk: o.spk, inv: o.inv });
  }

  // Construit une invitation signee a partir d'une identite.
  // Par defaut on reutilise le twincode d'invitation STABLE de l'identite
  // (celui sur lequel elle ecoute les prises de contact).
  function build(identity, inviteTwincode) {
    const inv = inviteTwincode || identity.inviteTwincode || LiveCrypto.newTwincode();
    const payload = {
      v: 1,
      n: identity.name || "",
      bpk: identity.boxPk,
      spk: identity.signPk,
      inv,
    };
    payload.sig = LiveCrypto.sign(LiveCrypto.utf8(canonical(payload)), identity.signSk);

    const encoded = LiveCrypto.b64(LiveCrypto.utf8(JSON.stringify(payload)));
    return {
      inviteTwincode: inv,
      payload,
      token: PREFIX + encoded,
      link: LINK_BASE + "#" + encoded,
    };
  }

  // Extrait la partie encodee depuis un token, un lien, ou du texte colle.
  function extractEncoded(input) {
    const s = (input || "").trim();
    if (s.startsWith(PREFIX)) return s.slice(PREFIX.length);
    const hashAt = s.indexOf("#");
    if (hashAt !== -1 && (s.startsWith("http") || s.startsWith(LINK_BASE))) {
      return s.slice(hashAt + 1);
    }
    // dernier recours : peut-etre deja du base64url brut
    if (/^[A-Za-z0-9_-]+$/.test(s)) return s;
    return null;
  }

  // Analyse et VERIFIE une invitation. Rejette si signature invalide.
  function parse(input) {
    const encoded = extractEncoded(input);
    if (!encoded) throw new Error("format d'invitation non reconnu");

    let payload;
    try {
      payload = JSON.parse(LiveCrypto.fromUtf8(LiveCrypto.ub64(encoded)));
    } catch {
      throw new Error("invitation illisible");
    }

    if (payload.v !== 1 || !payload.bpk || !payload.spk || !payload.inv || !payload.sig) {
      throw new Error("invitation incomplete");
    }

    const ok = LiveCrypto.verify(
      payload.sig,
      LiveCrypto.utf8(canonical(payload)),
      payload.spk
    );
    if (!ok) throw new Error("signature invalide (invitation falsifiee ?)");

    return payload;
  }

  return { build, parse, PREFIX, LINK_BASE };
})();
