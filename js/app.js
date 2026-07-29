// Live - pilotage de l'interface (phase 5 : conversations)

const Live = (() => {
  const $ = (id) => document.getElementById(id);

  // URL du serveur de signalisation. En local (preview / dev) on parle au
  // Worker wrangler ; en ligne, au Worker Cloudflare deploye.
  // Bascule de test : ?ws=prod force le Worker deploye meme en local.
  const PROD_WS = "wss://live-signaling.contactweb71.workers.dev/ws";
  const SIGNALING_URL = (() => {
    const wsParam = new URLSearchParams(location.search).get("ws");
    if (wsParam === "prod") return PROD_WS;
    if (wsParam === "local") return "ws://127.0.0.1:8787/ws";
    if (wsParam && /^wss?:\/\//.test(wsParam)) return wsParam;
    // Appli empaquetee (Capacitor) : l'hote interne est "localhost", mais on
    // doit toujours viser le Worker EN LIGNE.
    if (window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform()) {
      return PROD_WS;
    }
    const h = location.hostname;
    if (h === "127.0.0.1" || h === "localhost" || h === "") {
      return "ws://127.0.0.1:8787/ws";
    }
    return PROD_WS;
  })();

  let net = null;
  let currentInvite = null;
  let openRelId = null; // id de la relation dont la conversation est ouverte

  const APP_VERSION = "Live v3.6";

  async function init() {
    LivePrefs.load();
    LivePrefs.apply();
    await LiveCrypto.ready();
    await LiveVault.unlock(); // recupere la cle maitresse (coffre) AVANT de lire
    LiveModel.load();
    await LiveLicence.ready();
    await LiveLock.ready();

    if (LiveModel.identities().length === 0) {
      LiveModel.addIdentity(LiveCrypto.newIdentity(defaultName()));
    }
    // Migration : les identites d'avant la phase 3/4 n'ont pas de twincode
    // d'invitation stable. On leur en attribue un.
    let migrated = false;
    LiveModel.identities().forEach((it) => {
      if (!it.inviteTwincode) {
        it.inviteTwincode = LiveCrypto.newTwincode();
        migrated = true;
      }
    });
    if (migrated) LiveModel.save();

    bind();
    bindLicence();
    prefillFromHash();
    renderAll();
    buildThemeSwatches();
    refreshLogoColorInput();
    refreshBgColorInput();
    renderLicence();

    // Reveil par push : on relie les evenements AVANT d'initialiser le plugin
    // pour ne rien rater. Le jeton FCM (asynchrone) est transmis au reseau des
    // qu'il arrive ; un push reveille l'appli et rouvre le reseau.
    LivePush.onToken((t) => { if (net) net.setPushToken(t); });
    LivePush.onWebPush((s) => { if (net) net.setWebPush(s); });
    LivePush.onWake(onWake);
    LivePush.init();

    // Purge reguliere des messages ephemeres arrives a echeance.
    setInterval(sweepEphemeral, 1000);

    await gateByLicence();
  }

  // Un push a reveille l'appli : on rouvre le reseau. Le register vide alors la
  // boite aux lettres cote serveur (offres/reponses en attente), ce qui relance
  // l'etablissement du tunnel P2P avec le correspondant.
  async function onWake() {
    if (!LiveLicence.isLicensed()) return;
    await startNet();
  }

  // Aiguille selon la licence : appli deverrouillee -> accueil + reseau ;
  // sinon -> ecran d'activation.
  async function gateByLicence() {
    if (!LiveLicence.isLicensed()) { showLicence(); return; }
    if (LiveLock.isSet()) { openLock("unlock"); return; } // le deverrouillage enchainera
    await enterApp();
  }

  // Entree effective dans l'appli (licence OK + verrou passe).
  async function enterApp() {
    showHome();
    await startNet();
  }

  function showLicence() {
    $("licenceView").classList.remove("hidden");
    $("homeView").classList.add("hidden");
    $("chatView").classList.add("hidden");
    $("lockView").classList.add("hidden");
  }
  function showHome() {
    $("licenceView").classList.add("hidden");
    $("lockView").classList.add("hidden");
    $("homeView").classList.remove("hidden");
    updateLockToggle();
  }

  function renderLicence() {
    $("refValue").textContent = LiveLicence.refPretty();
    $("versionLock").textContent = APP_VERSION;
    $("versionHome").textContent = APP_VERSION;
  }

  // Petit confort de test : ?u=alice -> l'identite par defaut s'appelle "alice".
  function defaultName() {
    return LiveModel.profile
      ? LiveModel.profile.charAt(0).toUpperCase() + LiveModel.profile.slice(1)
      : "Moi";
  }

  // Si l'app est ouverte via un lien d'invitation (…/i#<code>), on pre-remplit.
  function prefillFromHash() {
    const h = (location.hash || "").replace(/^#/, "");
    if (h && /^[A-Za-z0-9_-]+$/.test(h)) {
      $("inviteInput").value = h;
      openAddSheet();
    }
  }

  // ---------- Reseau ----------
  async function startNet() {
    if (net) { try { net.stop(); } catch {} net = null; }
    const cur = LiveModel.current();
    if (!cur) return;

    net = new LiveNet();
    net.onMessage = onNetMessage;
    net.onOpen = onNetOpen;
    net.onConnState = onNetConnState;
    net.onRelation = onNetRelation;
    net.onUnauthorized = onNetUnauthorized;

    setNet("connecting", "connexion...");
    try {
      await net.start(cur, SIGNALING_URL, LiveLicence.token(), LivePush.token(), LivePush.webSub());
      setNet("on", "en ligne");
    } catch {
      setNet("off", "hors ligne");
    }
  }

  function onNetUnauthorized() {
    setNet("off", "licence requise");
    flash("Licence invalide ou requise");
    if (net) { try { net.stop(); } catch {} net = null; }
    showLicence();
  }

  function onNetMessage(conn, m) {
    if (!m) return;
    const rel = conn.rel;
    // Trame de controle : le contact a change le minuteur ephemere.
    if (m.k === "ttl") {
      LiveModel.setEphemeral(rel.id, m.ms > 0 ? m.ms : 0);
      if (openRelId === rel.id) refreshEphemeral();
      return;
    }
    // Le contact a efface la conversation "des deux cotes" : on efface aussi.
    if (m.k === "wipe") {
      const fileIds = LiveModel.clearMessages(rel.id);
      fileIds.forEach((id) => LiveBlobs.del(id));
      if (openRelId === rel.id) renderMessages(rel.id);
      renderRelations();
      flash("Conversation effacee par " + (rel.peerName || "le contact"));
      return;
    }
    // Fichier recu (deja reassemble par net.js).
    if (m.k === "file") {
      LiveModel.setRelationState(rel.id, "active");
      const mid = rnd();
      LiveBlobs.put(mid, m.blob);
      const added = LiveModel.addMessage(rel.id, {
        id: mid, dir: "in", kind: "file", name: m.name, mime: m.mime,
        size: m.size, ts: m.ts || Date.now(),
      });
      if (openRelId === rel.id) appendFileBubble("in", added);
      else flash("Fichier de " + (rel.peerName || "contact"));
      renderRelations();
      return;
    }
    if (m.k !== "text") return;
    LiveModel.setRelationState(rel.id, "active");
    const added = LiveModel.addMessage(rel.id, {
      id: rnd(), dir: "in", text: m.text, ts: m.ts || Date.now(),
    });
    if (openRelId === rel.id) {
      appendBubble("in", added.text, added.ts, true, added.exp);
    } else {
      flash("Message de " + (rel.peerName || "contact"));
    }
    renderRelations();
  }

  function onNetOpen(conn) {
    LiveModel.setRelationState(conn.rel.id, "active");
    // Effacement "des deux cotes" en attente (contact etait hors-ligne) : on le
    // renvoie maintenant que le tunnel est ouvert.
    if (LiveModel.pendingWipe(conn.rel.id) && conn.sendCtrl({ k: "wipe" })) {
      LiveModel.setPendingWipe(conn.rel.id, false);
    }
    if (openRelId === conn.rel.id) refreshChatState();
    renderRelations();
  }

  function onNetConnState(conn, state) {
    if (openRelId === conn.rel.id) refreshChatState();
    if (state === "failed" || state === "disconnected" || state === "closed") {
      LiveModel.setRelationState(conn.rel.id, "pending");
      renderRelations();
    }
  }

  function onNetRelation(rel) {
    renderRelations();
    if (openRelId !== rel.id) flash("Nouveau contact : " + (rel.peerName || "?"));
  }

  function setNet(cls, label) {
    const el = $("netDot");
    el.className = "netdot " + cls;
    $("netLabel").textContent = label;
  }

  // ---------- Liaisons UI ----------
  function bind() {
    $("newIdentityBtn").addEventListener("click", async () => {
      const name = prompt("Nom de la nouvelle identite ?", "");
      if (name === null) return;
      const id = LiveModel.addIdentity(LiveCrypto.newIdentity(name || "Identite"));
      LiveModel.setCurrent(id.id);
      renderAll();
      await startNet();
    });

    $("identitySelect").addEventListener("change", async (e) => {
      LiveModel.setCurrent(e.target.value);
      renderAll();
      await startNet();
    });

    $("renameBtn").addEventListener("click", () => {
      const cur = LiveModel.current();
      if (!cur) return;
      const name = prompt("Renommer cette identite :", cur.name);
      if (name === null) return;
      LiveModel.renameIdentity(cur.id, name);
      renderAll();
    });

    $("copyBtn").addEventListener("click", async () => {
      if (!currentInvite) return;
      try {
        await navigator.clipboard.writeText(currentInvite.token);
        flash("Skredcode copie");
      } catch {
        flash("Copie impossible (colle-le a la main)");
      }
    });

    $("addBtn").addEventListener("click", addContact);
    $("scanBtn").addEventListener("click", onScan);
    $("scanCloseBtn").addEventListener("click", () => LiveQRScan.close());

    // Onglets du bas (Echanges / Contacts / Panique) + feuille d'ajout.
    document.querySelectorAll(".tabbar .tab").forEach((t) => {
      t.addEventListener("click", () => {
        if (t.dataset.tab === "panic") panicWipe();
        else switchTab(t.dataset.tab);
      });
    });
    $("searchInput").addEventListener("input", () => renderRelations());
    $("fabAdd").addEventListener("click", openAddSheet);
    $("addCancelBtn").addEventListener("click", closeAddSheet);
    $("addSheet").addEventListener("click", (e) => { if (e.target.id === "addSheet") closeAddSheet(); });
    // Reglages (icone ⚙ en haut) : ecran plein.
    $("settingsBtn").addEventListener("click", openSettings);
    $("settingsBackBtn").addEventListener("click", closeSettings);
    // Personnalisation (apparence + avatars).
    $("logoColorInput").addEventListener("input", (e) => LivePrefs.setLogoColor(e.target.value));
    $("logoColorReset").addEventListener("click", () => { LivePrefs.setLogoColor(null); refreshLogoColorInput(); });
    $("bgColorInput").addEventListener("input", (e) => LivePrefs.setBg(e.target.value));
    $("bgColorReset").addEventListener("click", () => { LivePrefs.setBg(null); refreshBgColorInput(); });
    $("changeMyAvatarBtn").addEventListener("click", () => openAvatarPicker("me"));
    $("sheetAvatarBtn").addEventListener("click", () => {
      const relId = openRelId;
      closeConvMenu();
      if (relId) openAvatarPicker("contact", relId);
    });
    $("avatarPhotoBtn").addEventListener("click", () => $("avatarFileInput").click());
    $("avatarFileInput").addEventListener("change", onAvatarPhoto);
    $("avatarRemoveBtn").addEventListener("click", () => applyAvatar(null));
    $("avatarCancelBtn").addEventListener("click", closeAvatarSheet);
    $("avatarSheet").addEventListener("click", (e) => { if (e.target.id === "avatarSheet") closeAvatarSheet(); });

    // Conversation.
    $("backBtn").addEventListener("click", closeConversation);
    $("connectBtn").addEventListener("click", connectOpen);
    $("deleteContactBtn").addEventListener("click", openConvMenu);
    $("sheetClearBtn").addEventListener("click", clearOpenConversation);
    $("sheetDeleteBtn").addEventListener("click", deleteOpenContact);
    $("sheetCancelBtn").addEventListener("click", closeConvMenu);
    $("convMenu").addEventListener("click", (e) => { if (e.target.id === "convMenu") closeConvMenu(); });
    $("ephBtn").addEventListener("click", cycleEphemeral);
    $("lockToggleBtn").addEventListener("click", onLockToggle);
    $("bioToggleBtn").addEventListener("click", onBioToggle);
    $("notifToggleBtn").addEventListener("click", onNotifToggle);
    $("lockBioBtn").addEventListener("click", promptBio);
    // Pave numerique du verrou.
    document.querySelectorAll("#keypad .key").forEach((k) => {
      k.addEventListener("click", () => {
        if (k.dataset.d) pinPress(k.dataset.d);
        else if (k.dataset.back) pinBack();
      });
    });
    $("lockCancelKey").addEventListener("click", onLockCancel);
    $("sendBtn").addEventListener("click", sendCurrent);
    $("msgInput").addEventListener("keydown", (e) => {
      if (e.key === "Enter") { e.preventDefault(); sendCurrent(); }
    });
    $("attachBtn").addEventListener("click", () => $("fileInput").click());
    $("fileInput").addEventListener("change", onPickFile);
    $("micBtn").addEventListener("click", startRecording);
    $("recSend").addEventListener("click", () => stopRecording(true));
    $("recCancel").addEventListener("click", () => stopRecording(false));
    // Visionneuse image : un clic (fond ou image) ferme ; le bouton Enregistrer non.
    $("imgViewer").addEventListener("click", (e) => {
      if (e.target.id !== "imgViewerSave") closeImageViewer();
    });
  }

  function bindLicence() {
    $("copyRefBtn").addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(LiveLicence.refPretty());
        flash("Reference copiee");
      } catch {
        flash("Copie impossible");
      }
    });

    $("unlockBtn").addEventListener("click", async () => {
      const out = $("unlockResult");
      const code = $("codeInput").value;
      if (LiveLicence.unlock(code)) {
        out.className = "result ok";
        out.textContent = "Licence valide. Bienvenue !";
        flash("Appli deverrouillee");
        await gateByLicence();
      } else {
        out.className = "result err";
        out.textContent = "Code invalide pour cette reference.";
      }
    });

    $("importLicBtn").addEventListener("click", async () => {
      const str = prompt("Colle ta sauvegarde de licence :", "");
      if (str === null) return;
      if (LiveLicence.importLicence(str)) {
        flash("Licence restauree");
        renderLicence();
        await gateByLicence();
      } else {
        flash("Sauvegarde invalide");
      }
    });

    // Mode vendeur : appui long (800 ms) sur le numero de version.
    setupLongPress($("versionLock"), openVendor);
    setupLongPress($("versionHome"), openVendor);
    $("vendorCloseBtn").addEventListener("click", () => {
      $("vendorPanel").classList.add("hidden");
    });
  }

  // Appui long fiable sur tactile. La cible (numero de version) est dans une
  // zone qui defile : un simple touchstart/touchcancel annulait le minuteur des
  // que le navigateur soupconnait un scroll. On passe donc par les Pointer
  // Events (unifies souris/tactile dans le WebView) et on n'annule que si le
  // doigt bouge vraiment (> 12 px). CSS : .version a touch-action:none pour que
  // le navigateur ne detourne pas le geste en scroll.
  function setupLongPress(el, cb) {
    if (!el) return;
    let timer = null, sx = 0, sy = 0;
    const clear = () => { if (timer) { clearTimeout(timer); timer = null; } };
    const start = (x, y) => { clear(); sx = x; sy = y; timer = setTimeout(cb, 600); };
    const move = (x, y) => {
      if (timer && (Math.abs(x - sx) > 12 || Math.abs(y - sy) > 12)) clear();
    };
    if (window.PointerEvent) {
      el.addEventListener("pointerdown", (e) => start(e.clientX, e.clientY));
      el.addEventListener("pointermove", (e) => move(e.clientX, e.clientY));
      ["pointerup", "pointercancel", "pointerleave"].forEach((ev) =>
        el.addEventListener(ev, clear)
      );
    } else {
      el.addEventListener("mousedown", (e) => start(e.clientX, e.clientY));
      el.addEventListener("touchstart", (e) => {
        const t = e.touches[0]; start(t.clientX, t.clientY);
      }, { passive: true });
      el.addEventListener("touchmove", (e) => {
        const t = e.touches[0]; move(t.clientX, t.clientY);
      }, { passive: true });
      ["mouseup", "mouseleave", "touchend", "touchcancel"].forEach((ev) =>
        el.addEventListener(ev, clear)
      );
    }
  }

  async function openVendor() {
    $("vendorPanel").classList.remove("hidden");
    await LiveVendor.render($("vendorBody"));
  }

  function toggleCard(bodyId) {
    $(bodyId).classList.toggle("open");
    const head = document.querySelector(`.card-head[data-toggle="${bodyId}"]`);
    if (head) head.classList.toggle("open");
  }
  function openCard(bodyId) {
    $(bodyId).classList.add("open");
    const head = document.querySelector(`.card-head[data-toggle="${bodyId}"]`);
    if (head) head.classList.add("open");
  }

  // Ajoute un contact depuis un Skredcode brut (colle OU scanne). Retourne true
  // si l'ajout a reussi. En cas d'echec, ecrit l'erreur dans `out` si fourni.
  function addContactFromRaw(raw, out) {
    const cur = LiveModel.current();
    if (!cur) return false;
    try {
      const payload = Skredcode.parse(raw);
      const rel = LiveRelations.fromInvite(cur, payload);
      // On ecoute desormais aussi le twincode de cette relation.
      if (net) net.addListen(rel.myTwincode);
      $("inviteInput").value = "";
      renderRelations();
      closeAddSheet();
      flash("Contact ajoute : " + (rel.peerName || "sans nom"));
      return true;
    } catch (e) {
      if (out) { out.className = "result err"; out.textContent = "Echec : " + e.message; }
      else flash("QR invalide : " + e.message);
      return false;
    }
  }

  function addContact() {
    addContactFromRaw($("inviteInput").value, $("addResult"));
  }

  // Ouvre la camera pour scanner le QR d'un contact.
  function onScan() {
    LiveQRScan.open((data) => {
      // Le QR contient un token LIVE1: (ou un lien) : on tente l'ajout direct.
      // Si ce n'est pas une invitation valide, on colle le texte pour diagnostic.
      if (!addContactFromRaw(data, $("addResult"))) {
        $("inviteInput").value = data;
      }
    });
  }

  // ---------- Rendu accueil ----------
  function renderAll() {
    renderIdentity();
    renderRelations();
  }

  function renderIdentity() {
    const cur = LiveModel.current();
    const sel = $("identitySelect");
    sel.innerHTML = "";
    LiveModel.identities().forEach((it) => {
      const opt = document.createElement("option");
      opt.value = it.id;
      opt.textContent = (it.name || "(sans nom)") + " - " + LiveCrypto.fingerprint(it.signPk);
      if (cur && it.id === cur.id) opt.selected = true;
      sel.appendChild(opt);
    });

    if (!cur) return;
    $("myName").textContent = cur.name || "(sans nom)";
    $("myFingerprint").textContent = LiveCrypto.fingerprint(cur.signPk);
    fillAvatar($("myAvatar"), cur.avatar, cur.name || "?");

    currentInvite = Skredcode.build(cur);
    LiveQR.render($("qrBox"), currentInvite.token);
    $("myToken").textContent = currentInvite.token;
  }

  function renderRelations() {
    const cur = LiveModel.current();
    const list = $("relationsList");
    list.innerHTML = "";
    let rels = LiveModel.relations(cur ? cur.id : null);
    // Filtre de recherche (onglet Echanges).
    const q = ($("searchInput").value || "").trim().toLowerCase();
    if (q) rels = rels.filter((r) => (r.peerName || "").toLowerCase().includes(q));
    if (rels.length === 0) {
      list.innerHTML = q
        ? '<li class="muted">Aucune conversation trouvee.</li>'
        : '<li class="muted">Aucune conversation. Appuie sur le bouton + pour ajouter un contact.</li>';
      return;
    }
    rels.forEach((r) => {
      const last = LiveModel.lastMessage(r.id);
      let preview = "Pas encore de message";
      let time = "";
      if (last) {
        const body = last.kind === "file"
          ? "📎 " + truncate(last.name || "fichier", 30)
          : truncate(last.text, 40);
        preview = (last.dir === "out" ? "Toi : " : "") + body;
        time = fmtTime(last.ts);
      }
      const nm = r.peerName || "(sans nom)";
      const li = document.createElement("li");
      li.className = "convrow";
      li.innerHTML =
        `<span class="avatar"></span>` +
        `<div class="convmain">` +
          `<div class="convtop">` +
            `<strong>${escapeHtml(nm)}</strong> ` +
            `<span class="convtime">${escapeHtml(time)}</span>` +
            `<span class="badge ${r.state}">${r.state === "active" ? "connecte" : "hors ligne"}</span>` +
          `</div>` +
          `<div class="convprev muted">${escapeHtml(preview)}</div>` +
        `</div>`;
      fillAvatar(li.querySelector(".avatar"), r.avatar, nm);
      li.addEventListener("click", () => openConversation(r.id));
      list.appendChild(li);
    });
  }

  // Onglet Contacts : la liste des personnes (avatar + nom + empreinte).
  function renderContacts() {
    const cur = LiveModel.current();
    const list = $("contactsList");
    list.innerHTML = "";
    const rels = LiveModel.relations(cur ? cur.id : null);
    if (rels.length === 0) {
      list.innerHTML = '<li class="muted">Aucun contact. Appuie sur le bouton + pour en ajouter un.</li>';
      return;
    }
    rels.forEach((r) => {
      const nm = r.peerName || "(sans nom)";
      const fp = "empreinte " + LiveCrypto.fingerprint(r.peerSignPk);
      const li = document.createElement("li");
      li.className = "convrow";
      li.innerHTML =
        `<span class="avatar"></span>` +
        `<div class="convmain">` +
          `<div class="convtop"><strong>${escapeHtml(nm)}</strong></div>` +
          `<div class="convprev muted mono">${escapeHtml(fp)}</div>` +
        `</div>`;
      fillAvatar(li.querySelector(".avatar"), r.avatar, nm);
      li.addEventListener("click", () => { switchTab("chats"); openConversation(r.id); });
      list.appendChild(li);
    });
  }

  // ---------- Conversation ----------
  function openConversation(relId) {
    const rel = LiveModel.relationById(relId);
    if (!rel) return;
    openRelId = relId;
    const pName = rel.peerName || "(sans nom)";
    $("chatName").textContent = pName;
    fillAvatar($("chatAvatar"), rel.avatar, pName);
    $("chatFingerprint").textContent = "empreinte " + LiveCrypto.fingerprint(rel.peerSignPk);

    LiveModel.purgeExpired();   // ne pas afficher un ephemere deja echu
    renderMessages(relId);
    refreshEphemeral();

    $("homeView").classList.add("hidden");
    $("chatView").classList.remove("hidden");
    refreshChatState();
  }

  // (Re)construit la liste des bulles d'une conversation depuis le modele.
  function renderMessages(relId) {
    const box = $("messages");
    box.innerHTML = "";
    LiveModel.messages(relId).forEach((m) => {
      if (m.kind === "file") appendFileBubble(m.dir, m);
      else appendBubble(m.dir, m.text, m.ts, false, m.exp);
    });
    scrollMessages();
  }

  function closeConversation() {
    openRelId = null;
    $("chatView").classList.add("hidden");
    $("homeView").classList.remove("hidden");
    renderRelations();
  }

  // ---------- Messages ephemeres ----------
  const EPH_OPTS = [
    { ms: 0, label: "off" },
    { ms: 10 * 1000, label: "10 s" },
    { ms: 60 * 1000, label: "1 min" },
    { ms: 60 * 60 * 1000, label: "1 h" },
    { ms: 24 * 60 * 60 * 1000, label: "1 jour" },
  ];
  function ephLabelFor(ms) {
    const o = EPH_OPTS.find((x) => x.ms === ms);
    return o ? o.label : "off";
  }
  // Met a jour le bandeau ephemere selon la conversation ouverte.
  function refreshEphemeral() {
    if (!openRelId) return;
    const ms = LiveModel.ephemeralMs(openRelId);
    $("ephLabel").textContent = "Messages ephemeres : " + ephLabelFor(ms);
    document.querySelector(".chat-eph").classList.toggle("on", ms > 0);
  }
  // Passe au reglage suivant (off -> 10s -> 1min -> 1h -> 1j -> off) et
  // previent le contact pour qu'il applique le meme minuteur.
  function cycleEphemeral() {
    if (!openRelId) return;
    const cur = LiveModel.ephemeralMs(openRelId);
    const idx = Math.max(0, EPH_OPTS.findIndex((x) => x.ms === cur));
    const next = EPH_OPTS[(idx + 1) % EPH_OPTS.length].ms;
    LiveModel.setEphemeral(openRelId, next);
    refreshEphemeral();
    const conn = net && net.connForRelation(openRelId);
    if (conn) conn.sendCtrl({ k: "ttl", ms: next });
    flash(next > 0 ? "Ephemere : " + ephLabelFor(next) : "Ephemere desactive");
  }

  // Balaie les messages arrives a echeance (appele chaque seconde).
  function sweepEphemeral() {
    const { affected, removedFiles } = LiveModel.purgeExpired();
    removedFiles.forEach((id) => LiveBlobs.del(id));
    if (!affected.length) return;
    if (openRelId && affected.includes(openRelId)) renderMessages(openRelId);
    if (!$("homeView").classList.contains("hidden")) renderRelations();
  }

  // Menu de la corbeille : choisir entre effacer la conversation ou supprimer
  // le contact.
  function openConvMenu() {
    if (!openRelId) return;
    const rel = LiveModel.relationById(openRelId);
    $("convMenuName").textContent = (rel && rel.peerName) || "Conversation";
    $("convMenu").classList.remove("hidden");
  }
  function closeConvMenu() {
    $("convMenu").classList.add("hidden");
  }

  // Onglets du bas (Echanges / Contacts).
  let currentTab = "chats";
  function switchTab(name) {
    currentTab = name;
    $("tabChats").classList.toggle("hidden", name !== "chats");
    $("tabContacts").classList.toggle("hidden", name !== "contacts");
    document.querySelectorAll(".tabbar .tab").forEach((t) => {
      t.classList.toggle("active", t.dataset.tab === name);
    });
    if (name === "contacts") renderContacts();
  }

  // Ecran Reglages (ouvert par l'icone ⚙ en haut).
  function openSettings() {
    $("settingsView").classList.remove("hidden");
    refreshNotifToggle();
  }
  function closeSettings() { $("settingsView").classList.add("hidden"); }

  function openAddSheet() {
    $("addResult").textContent = "";
    $("addResult").className = "result";
    $("addSheet").classList.remove("hidden");
    setTimeout(() => $("inviteInput").focus(), 50);
  }
  function closeAddSheet() { $("addSheet").classList.add("hidden"); }

  // ---------- Personnalisation : themes + couleur du logo ----------
  function buildThemeSwatches() {
    const wrap = $("themeSwatches");
    wrap.innerHTML = "";
    const curTheme = LivePrefs.get().theme;
    Object.keys(LivePrefs.THEMES).forEach((key) => {
      const t = LivePrefs.THEMES[key];
      const b = document.createElement("button");
      b.className = "swatch" + (key === curTheme ? " sel" : "");
      b.title = t.nom;
      b.setAttribute("aria-label", "Theme " + t.nom);
      b.style.setProperty("background-color", t.accent); // CSSOM (CSP ok)
      const label = document.createElement("span");
      label.textContent = t.nom;
      b.appendChild(label);
      b.addEventListener("click", () => {
        LivePrefs.setTheme(key);
        buildThemeSwatches();
        refreshLogoColorInput();
      });
      wrap.appendChild(b);
    });
  }
  // Cale le selecteur de couleur du logo sur la couleur effective (perso ou accent).
  function refreshLogoColorInput() {
    const p = LivePrefs.get();
    $("logoColorInput").value = p.logoColor || LivePrefs.accentOf(p.theme);
  }
  // Cale le selecteur de fond sur la couleur choisie (ou le fond par defaut).
  function refreshBgColorInput() {
    $("bgColorInput").value = LivePrefs.get().bg || "#0e1621";
  }

  // ---------- Avatars (local : le mien + un par contact) ----------
  const AVATAR_EMOJIS = [
    "🌙","🦊","🎧","😎",
    "🤖","👽","🐼","🦁",
    "🌵","🔥","⚡","💀",
    "🚀","⭐","👑","🥷",
  ];
  const AVATAR_EMOTE_INDEX = Object.fromEntries(AVATAR_EMOJIS.map((e, i) => [e, i]));
  let avatarTarget = null; // { mode:'me'|'contact', relId? }

  function buildEmojiGrid() {
    const grid = $("emojiGrid");
    grid.innerHTML = "";
    AVATAR_EMOJIS.forEach((e, i) => {
      const b = document.createElement("button");
      b.className = "emoji-cell premium-emote";
      b.type = "button";
      b.textContent = e;
      setPremiumEmotePosition(b, i);
      b.addEventListener("click", () => applyAvatar({ t: "e", v: e }));
      grid.appendChild(b);
    });
  }
  function openAvatarPicker(mode, relId) {
    avatarTarget = { mode, relId: relId || null };
    $("avatarSheetTitle").textContent = mode === "me" ? "Mon avatar" : "Avatar du contact";
    buildEmojiGrid();
    $("avatarSheet").classList.remove("hidden");
  }
  function closeAvatarSheet() {
    $("avatarSheet").classList.add("hidden");
    avatarTarget = null;
  }
  function applyAvatar(avatar) {
    if (!avatarTarget) return;
    if (avatarTarget.mode === "me") {
      const cur = LiveModel.current();
      if (cur) LiveModel.setIdentityAvatar(cur.id, avatar);
    } else if (avatarTarget.relId) {
      LiveModel.setContactAvatar(avatarTarget.relId, avatar);
    }
    closeAvatarSheet();
    renderAll();
    // Rafraichit l'avatar de l'en-tete si la conversation concernee est ouverte.
    if (openRelId) {
      const rel = LiveModel.relationById(openRelId);
      if (rel) fillAvatar($("chatAvatar"), rel.avatar, rel.peerName || "?");
    }
  }
  // Lit une photo, la recadre en carre ~160px et la rend en data: URL (JPEG).
  // Tout passe par des data: URL (autorisees par la CSP, contrairement a blob:).
  function resizeToAvatar(file) {
    return new Promise((resolve, reject) => {
      const fr = new FileReader();
      fr.onload = () => {
        const img = new Image();
        img.onload = () => {
          const S = 160;
          const canvas = document.createElement("canvas");
          canvas.width = S; canvas.height = S;
          const ctx = canvas.getContext("2d");
          const side = Math.min(img.width, img.height);
          const sx = (img.width - side) / 2, sy = (img.height - side) / 2;
          ctx.drawImage(img, sx, sy, side, side, 0, 0, S, S);
          resolve(canvas.toDataURL("image/jpeg", 0.82));
        };
        img.onerror = () => reject(new Error("image illisible"));
        img.src = fr.result;
      };
      fr.onerror = () => reject(new Error("lecture impossible"));
      fr.readAsDataURL(file);
    });
  }
  async function onAvatarPhoto(e) {
    const input = e.target;
    const file = input.files && input.files[0];
    input.value = "";
    if (!file || !avatarTarget) return;
    try {
      const dataUrl = await resizeToAvatar(file);
      applyAvatar({ t: "i", v: dataUrl });
    } catch { flash("Photo illisible"); }
  }

  // Efface seulement la conversation (garde le contact), DES DEUX COTES : on
  // efface en local puis on demande au contact d'effacer sa copie.
  function clearOpenConversation() {
    if (!openRelId) return;
    const relId = openRelId;
    const fileIds = LiveModel.clearMessages(relId);
    fileIds.forEach((id) => LiveBlobs.del(id));
    closeConvMenu();
    renderMessages(relId);
    renderRelations();
    requestRemoteWipe(relId);
    flash("Conversation effacee");
  }

  // Envoie l'ordre d'effacement au contact. S'il est hors-ligne, on le marque
  // en attente : il sera renvoye des qu'un tunnel se rouvre (onNetOpen).
  function requestRemoteWipe(relId) {
    const conn = net && net.connForRelation(relId);
    if (conn && conn.sendCtrl({ k: "wipe" })) {
      LiveModel.setPendingWipe(relId, false);
    } else {
      LiveModel.setPendingWipe(relId, true);
    }
  }

  // Supprime le contact (relation + tout l'historique) et coupe le lien P2P.
  function deleteOpenContact() {
    if (!openRelId) return;
    const rel = LiveModel.relationById(openRelId);
    if (!rel) return;
    if (net) net.dropRelation(rel);
    LiveModel.messages(openRelId).forEach((m) => { if (m.kind === "file") LiveBlobs.del(m.id); });
    LiveModel.deleteRelation(openRelId);
    closeConvMenu();
    flash("Contact supprime");
    closeConversation();
  }

  // ---------- Verrou par code PIN ----------
  const PIN_LEN = 4;
  let pinMode = null;   // 'unlock' | 'setNew1' | 'setNew2' | 'removeVerify'
  let pinBuf = "";
  let pinFirst = "";

  function updateLockToggle() {
    const b = $("lockToggleBtn");
    if (b) b.textContent = LiveLock.isSet() ? "Retirer le code" : "Activer le code";
    refreshBioToggle();
  }

  // Le deverrouillage par empreinte n'a de sens qu'AVEC un code (repli) et sur un
  // appareil qui a la biometrie. Le bouton reste cache sinon (dont navigateur).
  async function refreshBioToggle() {
    const b = $("bioToggleBtn");
    if (!b) return;
    const ok = LiveLock.isSet() && (await LiveBio.available());
    b.classList.toggle("hidden", !ok);
    if (ok) {
      b.textContent = LiveBio.isEnabled()
        ? "Desactiver le deverrouillage par empreinte"
        : "Activer le deverrouillage par empreinte";
    }
  }

  async function onBioToggle() {
    if (LiveBio.isEnabled()) {
      LiveBio.setEnabled(false);
      flash("Empreinte desactivee");
    } else {
      // On confirme d'abord que l'empreinte fonctionne avant de l'activer.
      const ok = await LiveBio.verify();
      if (!ok) { flash("Empreinte non validee"); return; }
      LiveBio.setEnabled(true);
      flash("Empreinte activee");
    }
    refreshBioToggle();
  }

  function onLockToggle() {
    if (LiveLock.isSet()) openLock("removeVerify");
    else openLock("setNew1");
  }

  // Notifications (Web Push, PWA). Sur APK Android le reveil FCM est automatique
  // (section cachee) ; c'est ici que l'iPhone/PWA active le reveil hors-ligne.
  function refreshNotifToggle() {
    const sec = $("notifSection"), b = $("notifToggleBtn"), hint = $("notifHint");
    if (!sec || !b) return;
    const st = LivePush.webPermission(); // unsupported | default | granted | denied
    // 'unsupported' = APK natif (FCM gere le reveil) ou navigateur sans push :
    // on cache la section, elle n'a pas de sens.
    sec.classList.toggle("hidden", st === "unsupported");
    if (st === "granted") {
      b.classList.add("hidden");
      hint.textContent = "Notifications activees.";
    } else if (st === "denied") {
      b.classList.add("hidden");
      hint.textContent = "Notifications bloquees. Autorise-les dans les reglages du navigateur/iPhone pour Live.";
    } else {
      b.classList.remove("hidden");
      hint.textContent = "";
    }
  }

  async function onNotifToggle() {
    const res = await LivePush.enableWebPush();
    if (res === "granted") {
      // L'abonnement est pousse au reseau s'il tourne deja.
      if (net) net.setWebPush(LivePush.webSub());
      flash("Notifications activees");
    } else if (res === "denied") {
      flash("Notifications refusees");
    } else {
      flash("Notifications indisponibles ici");
    }
    refreshNotifToggle();
  }

  // Invite biometrique de l'ecran de verrouillage : succes -> on entre.
  async function promptBio() {
    if (!LiveBio.isEnabled()) return;
    const ok = await LiveBio.verify();
    if (ok) await enterApp();
    // Echec/annulation : on ne bloque pas, le code PIN reste disponible.
  }

  // Affiche l'ecran verrou dans un mode donne (cache les autres ecrans).
  function openLock(mode) {
    pinMode = mode;
    pinBuf = "";
    pinFirst = "";
    const titles = {
      unlock: ["Code", "Entre ton code pour ouvrir Live."],
      setNew1: ["Nouveau code", "Choisis un code a " + PIN_LEN + " chiffres."],
      setNew2: ["Confirme", "Retape le meme code."],
      removeVerify: ["Retirer le code", "Entre ton code actuel pour le retirer."],
    };
    const [t, m] = titles[mode] || titles.unlock;
    closeSettings();
    $("lockTitle").textContent = t;
    $("lockMsg").textContent = m;
    // Le "x" annule seulement quand on regle depuis les reglages (pas au boot).
    $("lockCancelKey").classList.toggle("hidden", mode === "unlock");
    renderPinDots();
    $("homeView").classList.add("hidden");
    $("licenceView").classList.add("hidden");
    $("chatView").classList.add("hidden");
    $("lockView").classList.remove("hidden");
    setupLockBio(mode);
  }

  // En mode "unlock", propose l'empreinte si elle est activee et disponible
  // (bouton visible + invite lancee automatiquement). Cachee dans les autres modes.
  async function setupLockBio(mode) {
    const btn = $("lockBioBtn");
    if (!btn) return;
    if (mode !== "unlock" || !LiveBio.isEnabled() || !(await LiveBio.available())) {
      btn.classList.add("hidden");
      return;
    }
    btn.classList.remove("hidden");
    // On ne lance l'invite que si l'ecran verrou est toujours affiche.
    if (!$("lockView").classList.contains("hidden")) promptBio();
  }

  function renderPinDots(err) {
    const box = $("pinDots");
    box.classList.toggle("err", !!err);
    let html = "";
    for (let i = 0; i < PIN_LEN; i++) {
      html += `<span class="pin-dot${i < pinBuf.length ? " on" : ""}"></span>`;
    }
    box.innerHTML = html;
  }

  function pinPress(d) {
    if (pinBuf.length >= PIN_LEN) return;
    pinBuf += d;
    renderPinDots();
    if (pinBuf.length === PIN_LEN) setTimeout(handlePinComplete, 120);
  }
  function pinBack() {
    pinBuf = pinBuf.slice(0, -1);
    renderPinDots();
  }
  function pinFail(msg) {
    renderPinDots(true);
    $("lockMsg").textContent = msg;
    pinBuf = "";
    setTimeout(() => renderPinDots(false), 500);
  }

  async function handlePinComplete() {
    const entered = pinBuf;
    if (pinMode === "unlock") {
      if (LiveLock.verify(entered)) { await enterApp(); }
      else pinFail("Code incorrect. Reessaie.");
      return;
    }
    if (pinMode === "setNew1") {
      pinFirst = entered;
      pinBuf = "";
      pinMode = "setNew2";
      $("lockTitle").textContent = "Confirme";
      $("lockMsg").textContent = "Retape le meme code.";
      renderPinDots();
      return;
    }
    if (pinMode === "setNew2") {
      if (entered === pinFirst) {
        LiveLock.setPin(entered);
        flash("Code active");
        closeLockToHome();
      } else {
        pinMode = "setNew1";
        pinFirst = "";
        $("lockTitle").textContent = "Nouveau code";
        pinFail("Les codes ne correspondent pas.");
      }
      return;
    }
    if (pinMode === "removeVerify") {
      if (LiveLock.verify(entered)) {
        LiveLock.clear();
        LiveBio.setEnabled(false); // plus de code = plus de repli, on coupe l'empreinte
        flash("Code retire");
        closeLockToHome();
      } else pinFail("Code incorrect.");
    }
  }

  // Annulation depuis les reglages (le "x" du pave).
  function onLockCancel() {
    if (pinMode === "unlock") return; // pas d'annulation au demarrage
    closeLockToHome();
  }
  function closeLockToHome() {
    pinMode = null;
    pinBuf = "";
    pinFirst = "";
    $("lockView").classList.add("hidden");
    showHome();
  }

  // Effacement panique : rase conversations, contacts et identites, GARDE la
  // licence (stockee a part), puis repart sur une identite vierge.
  async function panicWipe() {
    if (!confirm(
      "TOUT EFFACER ?\n\n" +
      "Toutes les conversations, tous les contacts et tes identites seront " +
      "effaces definitivement de cet appareil. La licence est conservee.\n\n" +
      "Cette action est irreversible."
    )) return;
    if (net) { try { net.stop(); } catch {} net = null; }
    closeSettings();
    LiveBlobs.clear();
    LiveModel.reset();
    // Repart sur une identite neuve (comme au tout premier lancement).
    LiveModel.addIdentity(LiveCrypto.newIdentity(defaultName()));
    LiveModel.identities().forEach((it) => {
      if (!it.inviteTwincode) it.inviteTwincode = LiveCrypto.newTwincode();
    });
    LiveModel.save();
    openRelId = null;
    $("chatView").classList.add("hidden");
    showHome();
    renderAll();
    flash("Tout a ete efface");
    await startNet();
  }

  // Met a jour l'entete + l'etat de la zone de saisie selon la connexion.
  function refreshChatState() {
    if (!openRelId) return;
    const conn = net && net.connForRelation(openRelId);
    const open = !!(conn && conn.dc && conn.dc.readyState === "open");
    const st = $("chatStatus");
    const input = $("msgInput");
    const sendBtn = $("sendBtn");
    const connectBtn = $("connectBtn");

    const attachBtn = $("attachBtn");
    const micBtn = $("micBtn");
    if (open) {
      st.textContent = "connecte (chiffre de bout en bout)";
      st.className = "chat-status mono small ok";
      input.disabled = false;
      sendBtn.disabled = false;
      attachBtn.disabled = false;
      micBtn.disabled = false;
      connectBtn.classList.add("hidden");
    } else {
      const pcState = conn && conn.pc && conn.pc.connectionState;
      st.textContent = pcState ? "connexion (" + pcState + ")..." : "hors ligne";
      st.className = "chat-status mono small";
      input.disabled = true;
      sendBtn.disabled = true;
      attachBtn.disabled = true;
      micBtn.disabled = true;
      connectBtn.classList.remove("hidden");
      connectBtn.disabled = false;
      if (rec) stopRecording(false); // coupure : on annule un enregistrement en cours
    }
  }

  function connectOpen() {
    if (!openRelId || !net) return;
    const rel = LiveModel.relationById(openRelId);
    if (!rel) return;
    net.connect(rel);
    $("connectBtn").disabled = true;
    const st = $("chatStatus");
    st.textContent = "connexion...";
    st.className = "chat-status mono small";
  }

  function sendCurrent() {
    if (!openRelId || !net) return;
    const input = $("msgInput");
    const text = input.value.trim();
    if (!text) return;
    const conn = net.connForRelation(openRelId);
    if (!conn || !conn.send(text)) {
      flash("Pas connecte");
      return;
    }
    const added = LiveModel.addMessage(openRelId, { id: rnd(), dir: "out", text, ts: Date.now() });
    appendBubble("out", added.text, added.ts, true, added.exp);
    input.value = "";
    input.focus();
  }

  const MAX_FILE = 10 * 1024 * 1024; // 10 Mo

  // Envoi d'un fichier (photo, piece jointe ou message vocal) en P2P chiffre.
  // Reutilise par le trombone et le micro : le decoupage/chiffrement/IndexedDB
  // sont deja geres par conn.sendFile + LiveBlobs.
  async function sendFileBlob(file) {
    if (!file || !openRelId) return;
    if (file.size > MAX_FILE) { flash("Fichier trop gros (max 10 Mo)"); return; }
    const conn = net && net.connForRelation(openRelId);
    if (!conn) { flash("Pas connecte"); return; }
    flash("Envoi...");
    let res;
    try { res = await conn.sendFile(file); } catch { res = false; }
    if (!res) { flash("Echec de l'envoi"); return; }
    await LiveBlobs.put(res.id, file);
    const added = LiveModel.addMessage(openRelId, {
      id: res.id, dir: "out", kind: "file", name: res.name, mime: res.mime,
      size: res.size, ts: Date.now(),
    });
    appendFileBubble("out", added);
    renderRelations();
  }

  // Envoi d'une photo / d'un fichier choisi.
  async function onPickFile(e) {
    const input = e.target;
    const file = input.files && input.files[0];
    input.value = ""; // autorise le renvoi du meme fichier
    await sendFileBlob(file);
  }

  // ---- Messages vocaux (MediaRecorder -> fichier audio P2P) ----
  let rec = null;              // MediaRecorder en cours
  let recChunks = [];          // morceaux audio captures
  let recStream = null;        // flux micro (a couper a la fin)
  let recTimer = null;         // interval du chrono
  let recT0 = 0;               // debut (ms)
  let recShouldSend = false;   // intention memorisee pour onstop (envoyer/annuler)
  const MAX_REC_MS = 5 * 60 * 1000; // garde-fou : 5 min max

  function pickAudioMime() {
    const cands = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg;codecs=opus"];
    if (window.MediaRecorder && MediaRecorder.isTypeSupported) {
      for (const t of cands) if (MediaRecorder.isTypeSupported(t)) return t;
    }
    return "";
  }

  function stopMicStream() {
    if (recStream) { try { recStream.getTracks().forEach((t) => t.stop()); } catch {} }
    recStream = null;
  }

  function showRecBar(on) {
    $("recBar").classList.toggle("hidden", !on);
    const connected = !!(net && openRelId && net.connForRelation(openRelId));
    $("micBtn").disabled = on || !connected;
  }

  function updateRecTime() {
    const s = Math.floor((Date.now() - recT0) / 1000);
    $("recTime").textContent = Math.floor(s / 60) + ":" + String(s % 60).padStart(2, "0");
  }

  async function startRecording() {
    if (rec) return;
    if (!openRelId || !net || !net.connForRelation(openRelId)) { flash("Pas connecte"); return; }
    if (!navigator.mediaDevices || !window.MediaRecorder) { flash("Micro non disponible"); return; }
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch { flash("Acces au micro refuse"); return; }
    recStream = stream;
    recChunks = [];
    recShouldSend = false;
    const mime = pickAudioMime();
    try {
      rec = mime ? new MediaRecorder(stream, { mimeType: mime }) : new MediaRecorder(stream);
    } catch {
      try { rec = new MediaRecorder(stream); }
      catch { stopMicStream(); flash("Enregistrement impossible"); return; }
    }
    rec.ondataavailable = (e) => { if (e.data && e.data.size) recChunks.push(e.data); };
    rec.onstop = onRecStop;
    rec.start();
    recT0 = Date.now();
    showRecBar(true);
    updateRecTime();
    recTimer = setInterval(() => {
      updateRecTime();
      if (Date.now() - recT0 >= MAX_REC_MS) stopRecording(true);
    }, 250);
  }

  // send=true : envoyer le vocal ; send=false : annuler.
  function stopRecording(send) {
    if (!rec) return;
    recShouldSend = !!send;
    if (recTimer) { clearInterval(recTimer); recTimer = null; }
    try { rec.stop(); } catch {}
  }

  async function onRecStop() {
    const chunks = recChunks; recChunks = [];
    const mime = (rec && rec.mimeType) || "audio/webm";
    const send = recShouldSend;
    rec = null;
    stopMicStream();
    showRecBar(false);
    if (!send) return;
    if (!chunks.length) { flash("Rien enregistre"); return; }
    const blob = new Blob(chunks, { type: mime });
    if (blob.size < 1200) { flash("Trop court"); return; }
    const ext = mime.indexOf("mp4") >= 0 ? "m4a"
              : mime.indexOf("ogg") >= 0 ? "ogg" : "webm";
    const name = "vocal-" + fmtTime(Date.now()).replace(/[^0-9]/g, "") + "." + ext;
    const file = new File([blob], name, { type: mime });
    await sendFileBlob(file);
  }

  function appendBubble(dir, text, ts, scroll = true, exp = 0) {
    const box = $("messages");
    const b = document.createElement("div");
    b.className = "bubble " + (dir === "out" ? "out" : "in") + (exp ? " eph" : "");
    b.innerHTML =
      `<span class="btext">${escapeHtml(text)}</span>` +
      `<span class="btime">${exp ? "⏱ " : ""}${fmtTime(ts)}</span>`;
    box.appendChild(b);
    if (scroll) scrollMessages();
  }

  // Visionneuse d'image plein ecran (tap sur une image du chat).
  function openImageViewer(src, name) {
    $("imgViewerImg").src = src;
    const save = $("imgViewerSave");
    save.href = src;
    save.download = name || "image";
    $("imgViewer").classList.remove("hidden");
  }
  function closeImageViewer() {
    $("imgViewer").classList.add("hidden");
    $("imgViewerImg").src = "";
  }

  function fmtSize(n) {
    n = n || 0;
    if (n < 1024) return n + " o";
    if (n < 1024 * 1024) return (n / 1024).toFixed(0) + " Ko";
    return (n / (1024 * 1024)).toFixed(1) + " Mo";
  }

  // Bulle "fichier" : image en apercu, ou carte telechargeable. Le contenu est
  // charge depuis IndexedDB (async) en data: URL (compatible CSP stricte).
  function appendFileBubble(dir, msg) {
    const box = $("messages");
    const b = document.createElement("div");
    const isImg = (msg.mime || "").indexOf("image/") === 0;
    const isAudio = (msg.mime || "").indexOf("audio/") === 0;
    b.className = "bubble " + (dir === "out" ? "out" : "in") + (msg.exp ? " eph" : "") +
                  (isAudio ? " audiomsg" : " filemsg");
    const time = `<span class="btime">${msg.exp ? "⏱ " : ""}${fmtTime(msg.ts)}</span>`;
    if (isAudio) {
      b.innerHTML = `<audio controls preload="metadata"></audio>` + time;
    } else if (isImg) {
      b.innerHTML = `<div class="fimg-wrap"><img class="fimg" alt="${escapeHtml(msg.name || "image")}"></div>` + time;
      const img = b.querySelector(".fimg");
      img.addEventListener("click", () => { if (img.src) openImageViewer(img.src, msg.name); });
    } else {
      b.innerHTML =
        `<a class="filecard" download="${escapeHtml(msg.name || "fichier")}">` +
          `<span class="fic">📎</span>` +
          `<span class="finfo"><span class="fname">${escapeHtml(msg.name || "fichier")}</span>` +
          `<span class="fsize">${fmtSize(msg.size)}</span></span>` +
        `</a>` + time;
    }
    box.appendChild(b);
    LiveBlobs.get(msg.id).then((blob) => {
      if (!blob) { b.querySelector(".fname") && (b.querySelector(".fname").textContent += " (indisponible)"); return; }
      const reader = new FileReader();
      reader.onload = () => {
        if (isAudio) { const au = b.querySelector("audio"); if (au) au.src = reader.result; }
        else if (isImg) { const img = b.querySelector(".fimg"); if (img) img.src = reader.result; }
        else { const a = b.querySelector(".filecard"); if (a) a.href = reader.result; }
        scrollMessages();
      };
      reader.readAsDataURL(blob);
    });
    scrollMessages();
  }

  function scrollMessages() {
    const box = $("messages");
    box.scrollTop = box.scrollHeight;
  }

  // ---------- Utilitaires ----------
  function rnd() {
    return LiveCrypto.hex(window.sodium.randombytes_buf(8));
  }
  function truncate(s, n) {
    s = String(s);
    return s.length > n ? s.slice(0, n - 1) + "…" : s;
  }
  function fmtTime(ts) {
    try {
      return new Date(ts || Date.now()).toLocaleTimeString("fr-FR", {
        hour: "2-digit", minute: "2-digit",
      });
    } catch { return ""; }
  }
  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])
    );
  }
  // Initiale(s) pour l'avatar (1 ou 2 lettres selon le nom).
  function monogram(name) {
    const parts = String(name || "").trim().split(/\s+/).filter(Boolean);
    if (parts.length === 0) return "?";
    if (parts.length === 1) return parts[0].slice(0, 2);
    return (parts[0][0] + parts[1][0]);
  }
  // Teinte stable derivee du nom (couleur d'avatar propre a chaque contact).
  function avatarHue(name) {
    let h = 0;
    const s = String(name || "");
    for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) % 360;
    return h;
  }
  // Remplit un element .avatar selon l'avatar choisi (photo / emoji), sinon
  // retombe sur le monogramme colore par le nom. Les data: URL d'image passent
  // par l'attribut src (autorise par la CSP img-src 'self' data:).
  function fillAvatar(el, avatar, name) {
    if (!el) return;
    el.classList.remove("has-img", "emoji", "premium-emote");
    el.style.removeProperty("--h");
    el.style.removeProperty("--emote-x");
    el.style.removeProperty("--emote-y");
    el.textContent = "";
    if (avatar && avatar.t === "i" && avatar.v) {
      el.classList.add("has-img");
      const img = document.createElement("img");
      img.alt = ""; img.src = avatar.v;
      el.appendChild(img);
    } else if (avatar && avatar.t === "e" && avatar.v) {
      el.classList.add("emoji");
      el.textContent = avatar.v;
      const idx = AVATAR_EMOTE_INDEX[avatar.v];
      if (Number.isInteger(idx)) {
        el.classList.add("premium-emote");
        setPremiumEmotePosition(el, idx);
      }
    } else {
      el.textContent = monogram(name);
      el.style.setProperty("--h", avatarHue(name));
    }
  }

  function setPremiumEmotePosition(el, index) {
    const col = index % 4;
    const row = Math.floor(index / 4);
    el.style.setProperty("--emote-x", (col * 100 / 3) + "%");
    el.style.setProperty("--emote-y", (row * 100 / 3) + "%");
  }

  let flashTimer = null;
  function flash(msg) {
    const el = $("flash");
    el.textContent = msg;
    el.classList.add("show");
    clearTimeout(flashTimer);
    flashTimer = setTimeout(() => el.classList.remove("show"), 1800);
  }

  // --- Autotest crypto (verification phase 2, lancable depuis la console) ---
  async function selfTest() {
    await LiveCrypto.ready();
    const results = [];
    const check = (name, cond) => results.push({ name, pass: !!cond });

    const A = LiveCrypto.newIdentity("Alice");
    const B = LiveCrypto.newIdentity("Bob");

    const inv = Skredcode.build(A);
    let payload = null;
    try { payload = Skredcode.parse(inv.token); } catch {}
    check("invitation de A analysee et signature valide", payload && payload.bpk === A.boxPk);

    let pFromLink = null;
    try { pFromLink = Skredcode.parse(inv.link); } catch {}
    check("invitation lisible aussi via le lien", pFromLink && pFromLink.spk === A.signPk);

    const tampered = inv.token.replace(/.$/, (c) => (c === "A" ? "B" : "A"));
    let rejected = false;
    try { Skredcode.parse(tampered); } catch { rejected = true; }
    check("invitation falsifiee rejetee", rejected);

    const shB = LiveCrypto.sharedKey(A.boxPk, B.boxSk);
    const twB = LiveCrypto.deriveTwincodes(shB, B.boxPk, A.boxPk);
    const shA = LiveCrypto.sharedKey(B.boxPk, A.boxSk);
    const twA = LiveCrypto.deriveTwincodes(shA, A.boxPk, B.boxPk);
    check("secret partage identique des deux cotes",
      LiveCrypto.hex(shA) === LiveCrypto.hex(shB));
    check("le twincode d'ecoute de A = le twincode d'envoi de B",
      twA.myTwincode === twB.peerTwincode);
    check("le twincode d'ecoute de B = le twincode d'envoi de A",
      twB.myTwincode === twA.peerTwincode);
    check("les deux twincodes de la paire sont differents",
      twA.myTwincode !== twA.peerTwincode);

    const pass = results.every((r) => r.pass);
    console.log("=== Live selfTest ===");
    results.forEach((r) => console.log((r.pass ? "OK  " : "FAIL") + " - " + r.name));
    console.log(pass ? "\nTOUS LES TESTS PASSENT" : "\nAU MOINS UN ECHEC");
    return { pass, results };
  }

  // --- Test d'integration bout-en-bout (phases 3/4), lancable depuis la console ---
  async function netTest(wsUrl) {
    await LiveCrypto.ready();
    const URL = wsUrl || SIGNALING_URL;
    const log = [];

    const A = LiveCrypto.newIdentity("Alice");
    const B = LiveCrypto.newIdentity("Bob");

    const invA = Skredcode.parse(Skredcode.build(A).token);
    const relB = LiveRelations.fromInvite(B, invA);

    const netA = new LiveNet();
    const netB = new LiveNet();
    const got = { A: [], B: [] };
    netA.onMessage = (_c, m) => got.A.push(m.text);
    netB.onMessage = (_c, m) => got.B.push(m.text);

    await netA.start(A, URL);
    await netB.start(B, URL);

    const connB = netB.connect(relB);
    const opened = await new Promise((resolve) => {
      const t = setTimeout(() => resolve(false), 8000);
      connB.onOpen = () => { clearTimeout(t); resolve(true); };
    });
    log.push("tunnel WebRTC ouvert: " + opened);

    const waitOpen = (conn, ms) =>
      new Promise((resolve) => {
        const t0 = Date.now();
        const tick = () => {
          if (conn && conn.dc && conn.dc.readyState === "open") return resolve(true);
          if (Date.now() - t0 > ms) return resolve(false);
          setTimeout(tick, 50);
        };
        tick();
      });

    if (opened) {
      const connA = [...netA.conns.values()][0];
      await waitOpen(connA, 3000);
      connB.send("Bonjour Alice, c'est Bob (chiffre)");
      connA && connA.send("Salut Bob, bien recu (chiffre)");
      await new Promise((r) => setTimeout(r, 800));
    }

    const pass =
      opened &&
      got.A.length === 1 && got.A[0] === "Bonjour Alice, c'est Bob (chiffre)" &&
      got.B.length === 1 && got.B[0] === "Salut Bob, bien recu (chiffre)";

    netA.stop();
    netB.stop();
    const result = { pass, tunnel: opened, recuParAlice: got.A, recuParBob: got.B };
    console.log("=== Live netTest ===", result);
    return result;
  }

  // --- Test du GLARE (phase fix), lancable depuis la console ---
  // Les deux pairs appuient "Se connecter" EN MEME TEMPS. On verifie qu'un seul
  // tunnel s'etablit (pas de blocage) et que les messages passent dans les 2 sens.
  async function glareTest(wsUrl, licence) {
    await LiveCrypto.ready();
    const URL = wsUrl || SIGNALING_URL;
    // Licence de TEST par defaut (cle publique courante) pour passer le verrou.
    const lic = licence || {
      ref: "11112222333344445555",
      code: "wJcFSSHXK7YZjsTxG6LjaKkS3_l5LAg5yR3kfBUy9XiwBMHax4jwZ_nkPIoGOmAJSGEtA8xeNoBOI9Ftv9r_CA",
    };

    const A = LiveCrypto.newIdentity("Alice");
    const B = LiveCrypto.newIdentity("Bob");
    // Chacun ajoute l'autre (les deux ont donc une relation -> glare possible).
    const relA = LiveRelations.fromInvite(A, Skredcode.parse(Skredcode.build(B).token));
    const relB = LiveRelations.fromInvite(B, Skredcode.parse(Skredcode.build(A).token));

    const netA = new LiveNet();
    const netB = new LiveNet();
    const got = { A: [], B: [] };
    netA.onMessage = (_c, m) => got.A.push(m.text);
    netB.onMessage = (_c, m) => got.B.push(m.text);

    await netA.start(A, URL, lic);
    await netB.start(B, URL, lic);

    // Les DEUX initient quasi simultanement.
    netA.connect(relA);
    netB.connect(relB);

    // Attend qu'un data channel s'ouvre d'un cote comme de l'autre.
    const anyOpen = () => {
      for (const c of [...netA.conns.values(), ...netB.conns.values()]) {
        if (c.dc && c.dc.readyState === "open") return true;
      }
      return false;
    };
    const opened = await new Promise((resolve) => {
      const t0 = Date.now();
      const tick = () => {
        if (anyOpen()) return resolve(true);
        if (Date.now() - t0 > 10000) return resolve(false);
        setTimeout(tick, 100);
      };
      tick();
    });

    if (opened) {
      const connA = [...netA.conns.values()][0];
      const connB = [...netB.conns.values()][0];
      // Laisse les 2 data channels s'ouvrir completement.
      await new Promise((r) => setTimeout(r, 600));
      connB && connB.send("Bob -> Alice (glare)");
      connA && connA.send("Alice -> Bob (glare)");
      await new Promise((r) => setTimeout(r, 800));
    }

    const pass =
      opened &&
      got.A.length === 1 && got.A[0] === "Bob -> Alice (glare)" &&
      got.B.length === 1 && got.B[0] === "Alice -> Bob (glare)";

    netA.stop();
    netB.stop();
    const result = { pass, tunnel: opened, recuParAlice: got.A, recuParBob: got.B };
    console.log("=== Live glareTest ===", result);
    return result;
  }

  return { init, selfTest, netTest, glareTest };
})();

window.addEventListener("DOMContentLoaded", Live.init);
