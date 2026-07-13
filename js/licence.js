// Live - licence (verrou par installation, paiement crypto anonyme)
//
// Principe (aucun e-mail, aucune donnee perso) :
//   - A la 1re ouverture, l'appli tire une REFERENCE d'installation aleatoire
//     et stable (10 octets). L'utilisateur la communique au vendeur apres
//     paiement.
//   - Le vendeur signe cette reference avec sa cle PRIVEE. La signature EST le
//     CODE de deverrouillage. Il ne marche que pour cette reference (donc pour
//     cette installation) : impossible a reutiliser sur une autre install.
//   - L'appli (et le serveur de signalisation) verifient la signature avec la
//     cle PUBLIQUE embarquee. Pas de code valide = pas de mise en ligne.
//
// La cle PUBLIQUE ci-dessous est une cle de TEST. Au deploiement, la remplacer
// par la vraie (generee via le mode vendeur) ICI et dans le Worker.

const LiveLicence = (() => {
  const PUBKEY = "ShEvPY3ou-WAp2o4EesNbptdlMYP3EYKF9RSGrjXphc";

  // Namespacage par profil (?u=) : permet de simuler 2 installations distinctes
  // dans 2 onglets en preview.
  const profile = (LiveModel && LiveModel.profile) || "";
  const REF_KEY = "live.ref" + (profile ? "." + profile : "");
  const CODE_KEY = "live.code" + (profile ? "." + profile : "");

  let S = null;
  const ub64 = (s) => S.from_base64(s, S.base64_variants.URLSAFE_NO_PADDING);

  async function ready() {
    S = await LiveCrypto.ready();
    // Cree la reference si absente (une seule fois par installation).
    if (!localStorage.getItem(REF_KEY)) {
      localStorage.setItem(REF_KEY, S.to_hex(S.randombytes_buf(10)).toUpperCase());
    }
    return S;
  }

  function ref() {
    return localStorage.getItem(REF_KEY) || "";
  }
  function refPretty() {
    const r = ref();
    return r ? r.match(/.{1,4}/g).join("-") : "";
  }

  // Verifie qu'un code est bien la signature de NOTRE reference.
  function verifyCode(code, forRef) {
    try {
      const r = forRef || ref();
      return S.crypto_sign_verify_detached(ub64(code.trim()), S.from_string(r), ub64(PUBKEY));
    } catch {
      return false;
    }
  }

  function storedCode() {
    return localStorage.getItem(CODE_KEY) || "";
  }

  function isLicensed() {
    const c = storedCode();
    return !!c && verifyCode(c);
  }

  // Tente de deverrouiller avec un code saisi.
  function unlock(code) {
    code = (code || "").trim();
    if (verifyCode(code)) {
      localStorage.setItem(CODE_KEY, code);
      return true;
    }
    return false;
  }

  // Jeton presente au serveur a chaque connexion (reference + code signe).
  function token() {
    return isLicensed() ? { ref: ref(), code: storedCode() } : null;
  }

  // Sauvegarde / restauration (change de telephone sans re-payer).
  function exportLicence() {
    return JSON.stringify({ v: 1, ref: ref(), code: storedCode() });
  }
  function importLicence(str) {
    try {
      const o = JSON.parse(str);
      if (o && o.ref && o.code && verifyCode(o.code, o.ref)) {
        localStorage.setItem(REF_KEY, o.ref);
        localStorage.setItem(CODE_KEY, o.code);
        return true;
      }
    } catch {}
    return false;
  }

  function clear() {
    localStorage.removeItem(CODE_KEY);
  }

  return {
    PUBKEY, ready, ref, refPretty, verifyCode, unlock,
    isLicensed, token, exportLicence, importLicence, clear,
  };
})();
