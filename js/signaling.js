// Live - client de signalisation (phase 3/4)
// Connexion WebSocket au Worker Cloudflare. Ne transporte que des twincodes
// et des blobs chiffres/scelles : le serveur ne lit jamais rien.

class LiveSignaling {
  constructor(url) {
    this.url = url;
    this.ws = null;
    this.codes = [];
    this.licence = null;       // { ref, code } presente au serveur
    this.token = null;         // jeton FCM de l'appareil (pour le reveil push)
    this.wpush = null;         // abonnement Web Push (PWA), alternative au FCM
    this._onSignal = null;
    this._onUnauthorized = null;
    this._ready = null;
  }

  setLicence(lic) { this.licence = lic; }

  // Jeton FCM : quand il arrive (asynchrone) apres la connexion, on renvoie un
  // register pour que le serveur l'associe a nos twincodes.
  setToken(t) {
    this.token = t || null;
    if (this.token && this.ws && this.ws.readyState === WebSocket.OPEN && this.codes.length) {
      this._sendRegister();
    }
  }

  // Abonnement Web Push (PWA). Meme logique que le jeton FCM : quand il arrive
  // apres la connexion, on renvoie un register pour l'associer a nos twincodes.
  setWebPush(sub) {
    this.wpush = sub || null;
    if (this.wpush && this.ws && this.ws.readyState === WebSocket.OPEN && this.codes.length) {
      this._sendRegister();
    }
  }

  connect() {
    this._ready = new Promise((resolve, reject) => {
      const ws = new WebSocket(this.url);
      this.ws = ws;
      ws.addEventListener("open", () => {
        if (this.codes.length) this._sendRegister();
        resolve();
      });
      ws.addEventListener("error", (e) => reject(e));
      ws.addEventListener("message", (ev) => this._handle(ev.data));
    });
    return this._ready;
  }

  _handle(raw) {
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }
    if (msg.type === "signal") {
      this._onSignal && this._onSignal(msg);
    } else if (msg.type === "unauthorized") {
      this._onUnauthorized && this._onUnauthorized();
    }
    // 'registered' / 'offline' / 'error' : ignores ici (utile en debug)
  }

  onSignal(cb) { this._onSignal = cb; }
  onUnauthorized(cb) { this._onUnauthorized = cb; }

  register(codes) {
    this.codes = codes.slice();
    if (this.ws && this.ws.readyState === WebSocket.OPEN) this._sendRegister();
  }

  _sendRegister() {
    this.ws.send(JSON.stringify({
      type: "register", codes: this.codes, lic: this.licence, token: this.token,
      wpush: this.wpush,
    }));
  }

  // Envoie un paquet au twincode cible `to`, en s'annoncant depuis `from`.
  send(to, from, payload) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return false;
    this.ws.send(JSON.stringify({ type: "signal", to, from, payload }));
    return true;
  }

  close() { try { this.ws && this.ws.close(); } catch {} }
}
