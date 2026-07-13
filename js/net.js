// Live - reseau P2P (phases 3 et 4)
//
// LiveConn  : UNE connexion WebRTC vers un contact (data channel + crypto).
// LiveNet   : gere la signalisation, cree/route les connexions.
//
// Modele (repris de Skred) :
//  - Le serveur de signalisation ne sert qu'a echanger, CHIFFRES, les "cartes
//    reseau" WebRTC (offre/reponse SDP + candidats ICE).
//  - Les MESSAGES eux passent en direct d'appareil a appareil par le data
//    channel WebRTC, et sont chiffres de bout en bout par-dessus (double
//    protection : DTLS de WebRTC + notre chiffrement applicatif).
//
// Poignee de main premiere prise de contact :
//  1. Le scanneur (initiateur) connait deja la cle publique du pair (via le
//     Skredcode) : il fabrique une offre WebRTC et l'envoie SCELLEE au twincode
//     d'invitation du pair (chiffrement anonyme, le serveur ne voit rien).
//  2. Le pair ouvre le scelle, decouvre la cle publique de l'initiateur, derive
//     le meme secret partage et la meme paire de twincodes, repond (SDP answer)
//     chiffre avec le secret partage.
//  3. Les candidats ICE s'echangent chiffres. Le tunnel direct s'etablit.

// Repli par defaut : STUN public gratuit. Suffit pour une connexion directe sur
// un reseau sain. Le vrai jeu de serveurs (STUN + TURN relais) est demande au
// Worker au moment de se connecter (identifiants courts, reserves aux licencies).
const ICE_SERVERS = [{ urls: "stun:stun.l.google.com:19302" }];

class LiveConn {
  constructor(net, relation, isInitiator) {
    this.net = net;
    this.rel = relation;
    this.isInitiator = !!isInitiator;
    this.pc = null;
    this.dc = null;
    this.shared = LiveCrypto.sharedKey(relation.peerBoxPk, net.identity.boxSk);
    this.answered = false;
    this.iceQueue = [];
    this.onOpen = null;
    this.onMessage = null;
    this._rx = {}; // fichiers entrants en cours de reassemblage (par id)
  }

  _mkPc(iceServers) {
    const pc = new RTCPeerConnection({
      iceServers: (iceServers && iceServers.length) ? iceServers : ICE_SERVERS,
    });
    this.pc = pc;
    pc.onicecandidate = (e) => {
      if (!e.candidate) return;
      const msg = { k: "ice", c: e.candidate.toJSON() };
      // L'initiateur ne peut pas encore router ses ICE tant que le pair n'a pas
      // repondu (il n'ecoute pas encore) : on les met en file d'attente.
      if (this.isInitiator && !this.answered) this.iceQueue.push(msg);
      else this._sendEnc(msg);
    };
    pc.ondatachannel = (e) => this._setupDc(e.channel);
    pc.onconnectionstatechange = () =>
      this.net._connState && this.net._connState(this, pc.connectionState);
  }

  _setupDc(dc) {
    this.dc = dc;
    dc.onopen = () => {
      this.rel.state = "active";
      LiveModel.save();
      this.onOpen && this.onOpen();
    };
    dc.onmessage = (ev) => {
      let m;
      try { m = LiveCrypto.decShared(this.shared, JSON.parse(ev.data)); } catch { return; }
      if (m && (m.k === "file-begin" || m.k === "file-chunk" || m.k === "file-end")) {
        this._onFileFrame(m);
        return;
      }
      this.onMessage && this.onMessage(m);
    };
  }

  // Reassemble un fichier recu en morceaux ; emet un seul message {k:'file'}.
  _onFileFrame(m) {
    if (m.k === "file-begin") {
      this._rx[m.id] = { name: m.name, mime: m.mime, size: m.size,
                         chunks: m.chunks, parts: new Array(m.chunks) };
    } else if (m.k === "file-chunk") {
      const f = this._rx[m.id];
      if (f) f.parts[m.i] = m.data;
    } else if (m.k === "file-end") {
      const f = this._rx[m.id];
      if (!f) return;
      delete this._rx[m.id];
      try {
        const V = window.sodium.base64_variants.ORIGINAL;
        const bytes = f.parts.map((b64) => window.sodium.from_base64(b64, V));
        const blob = new Blob(bytes, { type: f.mime || "application/octet-stream" });
        this.onMessage && this.onMessage({
          k: "file", id: m.id, name: f.name, mime: f.mime, size: f.size,
          blob, ts: Date.now(),
        });
      } catch {}
    }
  }

  // Attend que le tampon d'envoi du data channel se vide (controle de flux).
  _drain() {
    const dc = this.dc;
    if (!dc || dc.bufferedAmount < 256 * 1024) return Promise.resolve();
    return new Promise((res) => {
      const check = () => {
        if (!this.dc || this.dc.bufferedAmount < 128 * 1024) res();
        else setTimeout(check, 30);
      };
      setTimeout(check, 30);
    });
  }

  // Envoi d'un fichier binaire, decoupe en morceaux chiffres (base64).
  async sendFile(file, onProgress) {
    if (!this.dc || this.dc.readyState !== "open") return false;
    const id = LiveCrypto.hex(window.sodium.randombytes_buf(8));
    const bytes = new Uint8Array(await file.arrayBuffer());
    const V = window.sodium.base64_variants.ORIGINAL;
    const CHUNK = 12 * 1024; // octets bruts -> ~16 Ko une fois en base64
    const chunks = Math.max(1, Math.ceil(bytes.length / CHUNK));
    const mime = file.type || "application/octet-stream";
    this.sendCtrl({ k: "file-begin", id, name: file.name, mime, size: bytes.length, chunks });
    for (let i = 0; i < chunks; i++) {
      await this._drain();
      const slice = bytes.subarray(i * CHUNK, (i + 1) * CHUNK);
      this.sendCtrl({ k: "file-chunk", id, i, data: window.sodium.to_base64(slice, V) });
      if (onProgress) onProgress((i + 1) / chunks);
    }
    this.sendCtrl({ k: "file-end", id });
    return { id, name: file.name, mime, size: bytes.length };
  }

  // Cote INITIATEUR (scanneur) : offre scellee vers le twincode d'invitation.
  async startOutgoing() {
    this._mkPc(await this.net.iceConfig());
    this._setupDc(this.pc.createDataChannel("live"));
    const offer = await this.pc.createOffer();
    await this.pc.setLocalDescription(offer);

    const hello = {
      boxPk: this.net.identity.boxPk,
      signPk: this.net.identity.signPk,
      name: this.net.identity.name || "",
      // Notre propre twincode d'invitation : permet au receveur d'apprendre OU
      // nous joindre s'il veut initier la connexion plus tard (sinon il ne
      // connaitrait pas notre point de RDV et enverrait sa demande dans le vide).
      inv: this.net.identity.inviteTwincode,
      sdp: this.pc.localDescription,
    };
    // Signature liant la cle de chiffrement a l'identite (anti-usurpation).
    hello.sig = LiveCrypto.sign(LiveCrypto.utf8(hello.boxPk), this.net.identity.signSk);

    const seal = LiveCrypto.sealTo(this.rel.peerBoxPk, hello);
    this.net.signaling.send(this.rel.inviteTwincode, this.rel.myTwincode, { seal });
  }

  // Cote RECEVEUR : traite l'offre recue (scellee), repond.
  async acceptHello(hello) {
    this._mkPc(await this.net.iceConfig());
    await this.pc.setRemoteDescription(hello.sdp);
    const answer = await this.pc.createAnswer();
    await this.pc.setLocalDescription(answer);
    this._sendEnc({ k: "answer", sdp: this.pc.localDescription });
  }

  // Traite un paquet chiffre (reponse SDP ou candidat ICE).
  async handleEnc(m) {
    if (m.k === "answer") {
      await this.pc.setRemoteDescription(m.sdp);
      this.answered = true;
      // On vide la file des candidats ICE en attente.
      for (const ice of this.iceQueue) this._sendEnc(ice);
      this.iceQueue = [];
    } else if (m.k === "ice") {
      try { await this.pc.addIceCandidate(m.c); } catch {}
    }
  }

  _sendEnc(obj) {
    const enc = LiveCrypto.encShared(this.shared, obj);
    this.net.signaling.send(this.rel.peerTwincode, this.rel.myTwincode, { enc });
  }

  // Envoi generique d'une trame chiffree par le data channel (texte ou controle).
  sendCtrl(obj) {
    if (!this.dc || this.dc.readyState !== "open") return false;
    const env = LiveCrypto.encShared(this.shared, obj);
    this.dc.send(JSON.stringify(env));
    return true;
  }

  // Envoi d'un message texte, chiffre, en direct par le data channel.
  send(text) {
    return this.sendCtrl({ k: "text", text, ts: Date.now() });
  }

  close() {
    try { this.dc && this.dc.close(); } catch {}
    try { this.pc && this.pc.close(); } catch {}
  }
}

class LiveNet {
  constructor() {
    this.identity = null;
    this.signaling = null;
    this.licence = null;      // { ref, code } presentee pour obtenir le TURN
    this.turnUrl = null;      // endpoint HTTP du Worker qui delivre la config ICE
    this._ice = null;         // cache { servers, exp } des identifiants ICE/TURN
    this.conns = new Map(); // peerBoxPk -> LiveConn
    this.listen = new Set();
    this.onMessage = null;    // (conn, message)
    this.onConnState = null;  // (conn, state)
    this.onOpen = null;       // (conn)  data channel ouvert
    this.onRelation = null;   // (relation)  nouveau contact entrant
    this.onUnauthorized = null; // le serveur refuse (licence invalide/absente)
    this._connState = (c, s) => this.onConnState && this.onConnState(c, s);
  }

  // Deduit l'URL HTTP du Worker (endpoint /turn) a partir de l'URL WebSocket.
  //   wss://host/ws  -> https://host/turn      ws://host/ws -> http://host/turn
  static _turnEndpoint(wsUrl) {
    let u = String(wsUrl || "");
    u = u.replace(/^wss:/i, "https:").replace(/^ws:/i, "http:");
    u = u.replace(/\/ws$/i, "");
    return u + "/turn";
  }

  // Renvoie la liste des serveurs ICE (STUN + TURN si active cote serveur).
  // Demande des identifiants courts au Worker (verrouilles par la licence) et
  // les met en cache. Ne jette jamais : en cas d'echec, repli STUN public, pour
  // ne pas casser une connexion (le TURN n'aide que sur les reseaux difficiles).
  async iceConfig() {
    const now = Date.now();
    if (this._ice && this._ice.exp > now) return this._ice.servers;
    const fallback = [{ urls: "stun:stun.l.google.com:19302" }];
    if (!this.turnUrl) return fallback;
    try {
      const res = await fetch(this.turnUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ lic: this.licence || null }),
      });
      if (res.ok) {
        const json = await res.json();
        const servers = Array.isArray(json.iceServers) && json.iceServers.length
          ? json.iceServers : fallback;
        // Identifiants valides 1h cote serveur : on renouvelle un peu avant.
        this._ice = { servers, exp: now + 50 * 60 * 1000 };
        return servers;
      }
    } catch { /* repli ci-dessous */ }
    // Echec (hors-ligne, licence refusee, TURN coupe) : STUN seul, cache court
    // pour retenter bientot d'obtenir le TURN.
    this._ice = { servers: fallback, exp: now + 60 * 1000 };
    return fallback;
  }

  async start(identity, url, licence, pushToken, webPush) {
    this.identity = identity;
    this.licence = licence || null;
    this.turnUrl = LiveNet._turnEndpoint(url);
    this._ice = null;
    this.signaling = new LiveSignaling(url);
    this.signaling.setLicence(licence || null);
    this.signaling.setToken(pushToken || null);
    this.signaling.setWebPush(webPush || null);
    this.signaling.onUnauthorized(() => this.onUnauthorized && this.onUnauthorized());
    await this.signaling.connect();
    this.signaling.onSignal((m) => this._onSignal(m));
    this._registerBase();
  }

  // Le jeton FCM peut arriver apres le demarrage du reseau : on le pousse a la
  // signalisation, qui re-enregistre pour l'associer a nos twincodes.
  setPushToken(t) {
    if (this.signaling) this.signaling.setToken(t);
  }

  // Idem pour l'abonnement Web Push (PWA), qui arrive lui aussi apres coup.
  setWebPush(sub) {
    if (this.signaling) this.signaling.setWebPush(sub);
  }

  _registerBase() {
    this.listen = new Set();
    this.listen.add(this.identity.inviteTwincode);
    LiveModel.relations(this.identity.id).forEach((r) => this.listen.add(r.myTwincode));
    this.signaling.register([...this.listen]);
  }

  addListen(code) {
    this.listen.add(code);
    this.signaling.register([...this.listen]);
  }

  // Demarre une connexion sortante vers un contact (relation existante).
  // Anti-doublon : si une connexion existe deja pour ce pair, on la reutilise.
  connect(relation) {
    const existing = this.conns.get(relation.peerBoxPk);
    if (existing) {
      const st = existing.pc && existing.pc.connectionState;
      if (st !== "failed" && st !== "closed" && st !== "disconnected") {
        return existing;
      }
      existing.close();
      this.conns.delete(relation.peerBoxPk);
    }
    const c = new LiveConn(this, relation, true);
    this._bind(c);
    this.conns.set(relation.peerBoxPk, c);
    c.startOutgoing();
    return c;
  }

  connForRelation(relationId) {
    return [...this.conns.values()].find((c) => c.rel.id === relationId) || null;
  }

  _bind(c) {
    c.onMessage = (m) => this.onMessage && this.onMessage(c, m);
    c.onOpen = () => this.onOpen && this.onOpen(c);
  }

  async _onSignal(m) {
    const { from, payload } = m;

    // Nouvelle prise de contact : une offre scellee arrivee sur notre invite.
    if (payload && payload.seal) {
      let hello;
      try {
        hello = LiveCrypto.openSealed(this.identity.boxPk, this.identity.boxSk, payload.seal);
      } catch { return; }
      // Verifie que la cle de chiffrement est bien signee par l'identite annoncee.
      if (!LiveCrypto.verify(hello.sig, LiveCrypto.utf8(hello.boxPk), hello.signPk)) return;

      // Resolution du "glare" : si les DEUX appuient sur "Se connecter" en meme
      // temps, chacun a deja une offre sortante et recoit celle de l'autre. Sans
      // regle, chacun abandonne la sienne pour devenir receveur -> les deux
      // attendent une reponse qui ne vient jamais (blocage). Regle deterministe
      // facon "perfect negotiation" : le pair a la PLUS PETITE cle publique
      // (l'impoli) GARDE son offre et ignore celle qui arrive ; l'autre (le poli)
      // cede et accepte l'offre entrante juste en dessous.
      const existing = this.conns.get(hello.boxPk);
      if (existing) {
        // Tunnel deja actif avec ce pair : on ignore une offre entrante superflue
        // (evite de casser une conversation en cours).
        if (existing.dc && existing.dc.readyState === "open") return;
        if (existing.isInitiator && !existing.answered &&
            this.identity.boxPk < hello.boxPk) {
          return; // je suis l'impoli : je garde mon offre sortante
        }
      }

      const shared = LiveCrypto.sharedKey(hello.boxPk, this.identity.boxSk);
      const tw = LiveCrypto.deriveTwincodes(shared, this.identity.boxPk, hello.boxPk);
      const rel = LiveModel.upsertRelation({
        id: LiveCrypto.hex(window.sodium.randombytes_buf(8)),
        identityId: this.identity.id,
        peerName: hello.name || "",
        peerBoxPk: hello.boxPk,
        peerSignPk: hello.signPk,
        // Twincode d'invitation DU CORRESPONDANT (recu dans le hello) : c'est la
        // ou envoyer notre demande si c'est NOUS qui initions plus tard. Repli sur
        // le notre uniquement pour les anciens pairs qui ne l'annoncent pas encore.
        inviteTwincode: hello.inv || this.identity.inviteTwincode,
        myTwincode: tw.myTwincode,
        peerTwincode: tw.peerTwincode,
        state: "pending",
        createdAt: Date.now(),
      });
      this.addListen(rel.myTwincode);
      this.onRelation && this.onRelation(rel);

      // Nouvelle poignee de main pour ce pair : on remplace l'ancienne conn.
      const prev = this.conns.get(rel.peerBoxPk);
      if (prev) { prev.close(); this.conns.delete(rel.peerBoxPk); }

      const c = new LiveConn(this, rel, false);
      this._bind(c);
      this.conns.set(rel.peerBoxPk, c);
      await c.acceptHello(hello);
      return;
    }

    // Paquet chiffre d'une relation etablie : on retrouve la connexion par le
    // twincode d'ou il vient (= le twincode ou notre pair ecoute/envoie).
    if (payload && payload.enc) {
      const c = [...this.conns.values()].find((x) => x.rel.peerTwincode === from);
      if (!c) return;
      let dec;
      try { dec = LiveCrypto.decShared(c.shared, payload.enc); } catch { return; }
      await c.handleEnc(dec);
    }
  }

  // Coupe et oublie une relation supprimee : ferme le tunnel P2P et arrete
  // d'ecouter son twincode (le pair ne pourra plus nous joindre par ce lien).
  dropRelation(relation) {
    if (!relation) return;
    const c = this.conns.get(relation.peerBoxPk);
    if (c) { c.close(); this.conns.delete(relation.peerBoxPk); }
    if (relation.myTwincode && this.listen.has(relation.myTwincode)) {
      this.listen.delete(relation.myTwincode);
      if (this.signaling) this.signaling.register([...this.listen]);
    }
  }

  stop() {
    this.conns.forEach((c) => c.close());
    this.conns.clear();
    this.signaling && this.signaling.close();
  }
}
