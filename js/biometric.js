// Live - deverrouillage par empreinte (biometrie native)
//
// Complement du code PIN : sur telephone, si l'appareil a une empreinte (ou
// Face) et que l'utilisateur l'a activee, l'ecran de verrouillage propose de
// deverrouiller par empreinte au lieu de taper le code. Le PIN reste le repli.
//
// La biometrie ne fait que VERIFIER l'identite au niveau du systeme (elle ne
// stocke ni ne dechiffre aucun secret de l'appli) : un succes = on saute la
// saisie du code, exactement comme un bon PIN. Le verrou reel reste le PIN.
//
// Plugin natif @capgo/capacitor-native-biometric, inclus dans le .apk par
// `cap sync`, appele via le pont global window.Capacitor.Plugins.NativeBiometric
// (pas de bundler, comme push.js). En navigateur / preview : no-op.

const LiveBio = (() => {
  const profile = (LiveModel && LiveModel.profile) || "";
  const KEY = "live.bio" + (profile ? "." + profile : "");

  function isNative() {
    return !!(window.Capacitor && window.Capacitor.isNativePlatform &&
      window.Capacitor.isNativePlatform());
  }
  function plugin() {
    return window.Capacitor && window.Capacitor.Plugins &&
      window.Capacitor.Plugins.NativeBiometric;
  }

  // L'appareil a-t-il une biometrie utilisable ? (false en navigateur/preview)
  async function available() {
    const P = plugin();
    if (!isNative() || !P) return false;
    try {
      const r = await P.isAvailable();
      return !!(r && r.isAvailable);
    } catch { return false; }
  }

  // Declenche l'invite systeme. Renvoie true si l'empreinte est validee.
  async function verify() {
    const P = plugin();
    if (!isNative() || !P) return false;
    try {
      await P.verifyIdentity({
        reason: "Deverrouiller Live",
        title: "Live",
        subtitle: "Deverrouillage",
        description: "Confirme ton empreinte",
      });
      return true; // resolve = succes
    } catch {
      return false; // reject = echec ou annulation
    }
  }

  function isEnabled() { return localStorage.getItem(KEY) === "1"; }
  function setEnabled(on) {
    if (on) localStorage.setItem(KEY, "1");
    else localStorage.removeItem(KEY);
  }

  return { isNative, available, verify, isEnabled, setEnabled };
})();

window.LiveBio = LiveBio;
