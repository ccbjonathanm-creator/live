// Live - mode vendeur (generateur de codes de deverrouillage)
//
// Reserve au vendeur (Jonathan). Accessible par appui long sur le numero de
// version. La cle PRIVEE de licence n'est JAMAIS dans le code : le vendeur la
// cree (ou l'importe) une fois, elle est chiffree par une passphrase (pwhash +
// secretbox) et gardee sur son seul appareil. Il colle une reference client et
// obtient le code (= signature de cette reference).

const LiveVendor = (() => {
  const STORE = "live.vendor.v1";
  let S = null;
  let privKey = null; // en clair uniquement en memoire, apres deverrouillage

  const b64u = (b) => S.to_base64(b, S.base64_variants.URLSAFE_NO_PADDING);
  const ub64 = (s) => S.from_base64(s, S.base64_variants.URLSAFE_NO_PADDING);

  function saved() {
    try { return JSON.parse(localStorage.getItem(STORE) || "null"); }
    catch { return null; }
  }

  // Derive une cle symetrique depuis la passphrase. Ce build de libsodium
  // n'expose pas crypto_pwhash (Argon2), on utilise donc un BLAKE2b ITERE
  // (etirement de cle a cout configurable). Suffisant ici : la cle privee ne
  // sert qu'au vendeur, sur son appareil, la 1re protection reste le telephone.
  const KDF_ROUNDS = 120000;
  function deriveKey(passphrase, saltB64) {
    const salt = ub64(saltB64);
    let h = S.crypto_generichash(32, S.from_string(passphrase), salt);
    for (let i = 0; i < KDF_ROUNDS; i++) h = S.crypto_generichash(32, h, salt);
    return h;
  }

  function createKeypair(passphrase) {
    const kp = S.crypto_sign_keypair();
    const salt = S.randombytes_buf(16);
    const nonce = S.randombytes_buf(S.crypto_secretbox_NONCEBYTES);
    const key = deriveKey(passphrase, b64u(salt));
    const cipher = S.crypto_secretbox_easy(kp.privateKey, nonce, key);
    localStorage.setItem(STORE, JSON.stringify({
      salt: b64u(salt), nonce: b64u(nonce), cipher: b64u(cipher), pub: b64u(kp.publicKey),
    }));
    privKey = kp.privateKey;
    return b64u(kp.publicKey);
  }

  // Importe une cle privee existante (au cas ou la paire est generee ailleurs).
  function importPriv(privB64, passphrase) {
    const priv = ub64(privB64.trim());
    const pub = priv.slice(32); // Ed25519 : la cle privee libsodium (64o) finit par la publique
    const salt = S.randombytes_buf(16);
    const nonce = S.randombytes_buf(S.crypto_secretbox_NONCEBYTES);
    const key = deriveKey(passphrase, b64u(salt));
    const cipher = S.crypto_secretbox_easy(priv, nonce, key);
    localStorage.setItem(STORE, JSON.stringify({
      salt: b64u(salt), nonce: b64u(nonce), cipher: b64u(cipher), pub: b64u(pub),
    }));
    privKey = priv;
    return b64u(pub);
  }

  function unlock(passphrase) {
    const s = saved();
    if (!s) return false;
    try {
      const key = deriveKey(passphrase, s.salt);
      const priv = S.crypto_secretbox_open_easy(ub64(s.cipher), ub64(s.nonce), key);
      privKey = priv;
      return true;
    } catch {
      return false;
    }
  }

  function pub() {
    const s = saved();
    return s ? s.pub : null;
  }

  // Genere le code = signature de la reference client (normalisee).
  function generate(refRaw) {
    if (!privKey) throw new Error("cle verrouillee");
    const ref = String(refRaw || "").replace(/[^0-9A-Fa-f]/g, "").toUpperCase();
    if (!ref) throw new Error("reference vide");
    return b64u(S.crypto_sign_detached(S.from_string(ref), privKey));
  }

  function isLocked() { return !privKey; }
  function exists() { return !!saved(); }

  // Sauvegarde de la cle vendeur = le blob DEJA CHIFFRE par la passphrase
  // (salt+nonce+cipher+pub). Aucune donnee en clair : sans la passphrase, ce
  // backup est inexploitable. A ranger dans secrets/ pour ne jamais perdre la
  // capacite de generer des codes (les codes deja emis restent valides de toute
  // facon, la cle publique etant fixe).
  function exportBackup() {
    const s = saved();
    if (!s) return null;
    return JSON.stringify({ t: "live-vendor-backup", v: 1, ...s });
  }
  function importBackup(json) {
    const o = JSON.parse(json);
    if (!o || !o.salt || !o.nonce || !o.cipher || !o.pub) {
      throw new Error("sauvegarde invalide");
    }
    localStorage.setItem(STORE, JSON.stringify({
      salt: o.salt, nonce: o.nonce, cipher: o.cipher, pub: o.pub,
    }));
    privKey = null; // reste verrouillee : il faudra la passphrase pour l'ouvrir
    return o.pub;
  }

  // ---- Rendu du panneau (injecte dans un conteneur) ----
  async function render(container) {
    S = await LiveCrypto.ready();
    container.innerHTML = "";
    const el = (html) => {
      const d = document.createElement("div");
      d.innerHTML = html;
      return d;
    };
    const msg = (t, ok) => {
      const m = container.querySelector(".vmsg");
      if (m) { m.textContent = t; m.className = "vmsg result " + (ok ? "ok" : "err"); }
    };

    if (!exists()) {
      // Premiere config.
      const box = el(
        `<p class="muted small">Aucune cle sur cet appareil. Cree ta paire de cles de licence (une seule fois).</p>
         <input id="vPass" class="input" type="password" placeholder="Choisis une passphrase">
         <button id="vCreate" class="btn">Creer ma cle</button>
         <details><summary class="muted small">Ou restaurer une sauvegarde vendeur</summary>
           <input id="vRestore" class="input" type="text" placeholder="Colle ta sauvegarde (JSON exporte)">
           <button id="vRestoreBtn" class="btn ghost">Restaurer</button>
         </details>
         <details><summary class="muted small">Ou importer une cle privee existante</summary>
           <input id="vPriv" class="input" type="text" placeholder="Cle privee (base64url)">
           <button id="vImport" class="btn ghost">Importer</button>
         </details>
         <div class="vmsg result"></div>
         <div id="vPub" class="token mono small"></div>`
      );
      container.appendChild(box);
      container.querySelector("#vRestoreBtn").onclick = () => {
        const j = container.querySelector("#vRestore").value.trim();
        try {
          importBackup(j);
          msg("Sauvegarde restauree. Deverrouille avec ta passphrase.", true);
          render(container); // re-rend : passe a l'ecran de deverrouillage
        } catch { msg("Sauvegarde invalide.", false); }
      };
      container.querySelector("#vCreate").onclick = () => {
        const p = container.querySelector("#vPass").value;
        if (p.length < 6) return msg("Passphrase trop courte (min 6).", false);
        const pk = createKeypair(p);
        showPubThenGen(container, pk);
      };
      container.querySelector("#vImport").onclick = () => {
        const p = container.querySelector("#vPass").value;
        const priv = container.querySelector("#vPriv").value;
        if (p.length < 6) return msg("Passphrase trop courte (min 6).", false);
        try { const pk = importPriv(priv, p); showPubThenGen(container, pk); }
        catch { msg("Cle privee invalide.", false); }
      };
      return;
    }

    if (isLocked()) {
      const box = el(
        `<p class="muted small">Deverrouille ta cle pour generer des codes.</p>
         <input id="vPass" class="input" type="password" placeholder="Ta passphrase">
         <button id="vUnlock" class="btn">Deverrouiller</button>
         <div class="vmsg result"></div>`
      );
      container.appendChild(box);
      container.querySelector("#vUnlock").onclick = () => {
        const p = container.querySelector("#vPass").value;
        if (unlock(p)) renderGen(container);
        else msg("Passphrase incorrecte.", false);
      };
      return;
    }

    renderGen(container);
  }

  function showPubThenGen(container, pk) {
    const p = container.querySelector("#vPub");
    if (p) {
      p.textContent = "Cle PUBLIQUE (a mettre dans licence.js et le Worker) : " + pk;
    }
    const m = container.querySelector(".vmsg");
    if (m) { m.textContent = "Cle creee. Note la cle publique ci-dessous."; m.className = "vmsg result ok"; }
    // Bascule vers le generateur au bout d'un instant (laisse lire la cle pub).
    const btn = document.createElement("button");
    btn.className = "btn";
    btn.textContent = "Continuer vers le generateur";
    btn.onclick = () => renderGen(container);
    container.appendChild(btn);
  }

  function renderGen(container) {
    container.innerHTML = "";
    const d = document.createElement("div");
    d.innerHTML =
      `<p class="muted small">Cle publique : <span class="mono">${pub()}</span></p>
       <h3>Generer un code</h3>
       <input id="vRef" class="input" type="text" placeholder="Colle la reference du client">
       <button id="vGen" class="btn">Generer le code</button>
       <div class="vmsg result"></div>
       <div id="vCode" class="token mono small"></div>
       <h3>Sauvegarder ma cle</h3>
       <p class="muted small">Sauvegarde chiffree par ta passphrase. Garde-la en lieu sur : sans elle, une reinstallation te ferait perdre la generation de codes.</p>
       <button id="vExport" class="btn ghost">Exporter ma cle vendeur</button>
       <div id="vBackup" class="token mono small"></div>`;
    container.appendChild(d);
    container.querySelector("#vGen").onclick = () => {
      try {
        const code = generate(container.querySelector("#vRef").value);
        container.querySelector("#vCode").textContent = code;
        const m = container.querySelector(".vmsg");
        m.textContent = "Code genere (envoie-le au client).";
        m.className = "vmsg result ok";
      } catch (e) {
        const m = container.querySelector(".vmsg");
        m.textContent = "Erreur : " + e.message;
        m.className = "vmsg result err";
      }
    };
    container.querySelector("#vExport").onclick = () => {
      const b = exportBackup();
      const box = container.querySelector("#vBackup");
      if (!b) { box.textContent = "Aucune cle a exporter."; return; }
      box.textContent = b;
      try { navigator.clipboard && navigator.clipboard.writeText(b); } catch {}
      const m = container.querySelector(".vmsg");
      m.textContent = "Sauvegarde copiee. Colle-la dans un endroit sur (secrets).";
      m.className = "vmsg result ok";
    };
  }

  return { render, generate, unlock, isLocked, exists, pub, exportBackup, importBackup };
})();
