// Live - modele de donnees local (phases 2 et 5)
// Stockage 100% local (localStorage pour le prototype ; passera dans le
// stockage securise natif via Capacitor - Keystore/Keychain - plus tard).
//
// Trois collections :
//   - identities : les identites de l'utilisateur (il peut en avoir plusieurs,
//     facon Skred, pour cloisonner ses contacts)
//   - relations  : un lien etabli avec un contact (cle publique du pair +
//     la paire de twincodes qui sert au routage)
//   - messages   : l'historique des conversations, indexe par id de relation
//
// Astuce de test : on peut isoler le stockage par "profil" via ?u=alice dans
// l'URL. Ca permet d'ouvrir deux onglets (deux utilisateurs distincts) dans le
// meme navigateur pour tester une vraie conversation en preview.

const LiveModel = (() => {
  const profile = (() => {
    try {
      return new URLSearchParams(location.search).get("u") || "";
    } catch {
      return "";
    }
  })();
  const KEY = "live.store.v1" + (profile ? "." + profile : "");

  const empty = () => ({
    identities: [],
    currentId: null,
    relations: [],
    messages: {},
  });

  let store = empty();

  // Marqueur des donnees chiffrees au repos (couche 2). Une valeur qui commence
  // par ce prefixe est un blob chiffre (cle maitresse dans le coffre, cf.
  // js/vault.js). Sans prefixe = ancien stockage EN CLAIR, migre au 1er save().
  const ENC_PREFIX = "LES1:";

  function load() {
    let legacy = false;
    try {
      const raw = localStorage.getItem(KEY);
      if (!raw) {
        store = empty();
      } else if (raw.startsWith(ENC_PREFIX)) {
        store = JSON.parse(LiveVault.decStr(raw.slice(ENC_PREFIX.length)));
      } else {
        // Legacy : donnees en clair d'avant la couche 2 -> chargees puis
        // reecrites chiffrees juste apres.
        store = JSON.parse(raw);
        legacy = true;
      }
    } catch {
      store = empty();
    }
    if (!store.messages) store.messages = {};
    if (legacy) save(); // reecrit chiffre
    return store;
  }

  function save() {
    const json = JSON.stringify(store);
    if (window.LiveVault && LiveVault.ready()) {
      localStorage.setItem(KEY, ENC_PREFIX + LiveVault.encStr(json));
    } else {
      // Cle pas encore prete (ne devrait pas arriver apres init) : repli clair.
      localStorage.setItem(KEY, json);
    }
  }

  // --- Identites ---
  function addIdentity(identity) {
    store.identities.push(identity);
    if (!store.currentId) store.currentId = identity.id;
    save();
    return identity;
  }
  function identities() {
    return store.identities.slice();
  }
  function current() {
    return store.identities.find((i) => i.id === store.currentId) || null;
  }
  function setCurrent(id) {
    if (store.identities.some((i) => i.id === id)) {
      store.currentId = id;
      save();
    }
  }
  function renameIdentity(id, name) {
    const it = store.identities.find((i) => i.id === id);
    if (it) {
      it.name = (name || "").trim();
      save();
    }
  }
  // Avatar LOCAL d'une identite (le mien). Forme : { t:'e', v:'🦊' } (emoji) ou
  // { t:'i', v:'data:image/...' } (photo). null = pas d'avatar (monogramme).
  function setIdentityAvatar(id, avatar) {
    const it = store.identities.find((i) => i.id === id);
    if (it) { it.avatar = avatar || null; save(); }
  }

  // --- Relations ---
  // Cle d'unicite : (identityId + peerBoxPk). On ne cree pas deux fois la
  // meme relation avec le meme contact depuis la meme identite.
  function findRelation(identityId, peerBoxPk) {
    return store.relations.find(
      (r) => r.identityId === identityId && r.peerBoxPk === peerBoxPk
    );
  }
  function relationById(id) {
    return store.relations.find((r) => r.id === id) || null;
  }
  function upsertRelation(rel) {
    const existing = findRelation(rel.identityId, rel.peerBoxPk);
    if (existing) {
      // On conserve l'id d'origine (les messages y sont rattaches) et l'etat
      // deja etabli : un re-scan ne doit pas ecraser une relation active.
      const keepId = existing.id;
      const keepState = existing.state === "active" ? "active" : rel.state;
      Object.assign(existing, rel, { id: keepId, state: keepState });
      save();
      return existing;
    }
    store.relations.push(rel);
    save();
    return rel;
  }
  function relations(identityId) {
    return store.relations
      .filter((r) => !identityId || r.identityId === identityId)
      .slice();
  }
  function setRelationState(id, state) {
    const r = relationById(id);
    if (r && r.state !== state) {
      r.state = state;
      save();
    }
  }
  // Supprime une relation ET tout son historique de messages.
  function deleteRelation(id) {
    const before = store.relations.length;
    store.relations = store.relations.filter((r) => r.id !== id);
    if (store.messages[id]) delete store.messages[id];
    if (store.relations.length !== before) save();
  }
  // Efface l'historique d'une conversation SANS supprimer le contact.
  // Renvoie les ids des messages "fichier" retires (a purger d'IndexedDB).
  function clearMessages(id) {
    const arr = store.messages[id] || [];
    const fileIds = arr.filter((m) => m.kind === "file").map((m) => m.id);
    if (store.messages[id]) {
      delete store.messages[id];
      save();
    }
    return fileIds;
  }
  // Minuteur "messages ephemeres" par conversation (ms ; 0 = desactive).
  function setEphemeral(id, ms) {
    const r = relationById(id);
    if (r) {
      r.ephemeralMs = ms > 0 ? ms : 0;
      save();
    }
  }
  function ephemeralMs(id) {
    const r = relationById(id);
    return (r && r.ephemeralMs) || 0;
  }
  // Avatar LOCAL assigne a un contact (jamais envoye). Meme forme que ci-dessus.
  function setContactAvatar(relId, avatar) {
    const r = relationById(relId);
    if (r) { r.avatar = avatar || null; save(); }
  }
  // Effacement "des deux cotes" en attente : si le contact etait hors-ligne au
  // moment ou on a efface la conversation, on marque la relation pour renvoyer
  // l'ordre d'effacement des qu'un tunnel se rouvre.
  function setPendingWipe(id, on) {
    const r = relationById(id);
    if (r && !!r.pendingWipe !== !!on) {
      r.pendingWipe = !!on;
      save();
    }
  }
  function pendingWipe(id) {
    const r = relationById(id);
    return !!(r && r.pendingWipe);
  }

  // --- Messages ---
  // Un message : { id, dir: 'in'|'out', text, ts, exp? }
  // exp : horodatage d'autodestruction (mode ephemere), calcule a la livraison.
  function addMessage(relationId, msg) {
    const rel = relationById(relationId);
    if (rel && rel.ephemeralMs > 0 && !msg.exp) {
      msg.exp = Date.now() + rel.ephemeralMs;
    }
    if (!store.messages[relationId]) store.messages[relationId] = [];
    store.messages[relationId].push(msg);
    save();
    return msg;
  }
  // Purge les messages ephemeres arrives a echeance. Renvoie la liste des
  // conversations touchees (pour rafraichir l'affichage).
  function purgeExpired(now) {
    now = now || Date.now();
    const affected = [];
    const removedFiles = []; // ids des messages "fichier" supprimes (a purger d'IndexedDB)
    for (const relId in store.messages) {
      const arr = store.messages[relId];
      const kept = [];
      for (const m of arr) {
        if (m.exp && m.exp <= now) {
          if (m.kind === "file") removedFiles.push(m.id);
        } else {
          kept.push(m);
        }
      }
      if (kept.length !== arr.length) {
        store.messages[relId] = kept;
        affected.push(relId);
      }
    }
    if (affected.length) save();
    return { affected, removedFiles };
  }
  function messages(relationId) {
    return (store.messages[relationId] || []).slice();
  }
  function lastMessage(relationId) {
    const arr = store.messages[relationId];
    return arr && arr.length ? arr[arr.length - 1] : null;
  }

  function reset() {
    store = empty();
    save();
  }

  return {
    profile,
    load, save, reset,
    addIdentity, identities, current, setCurrent, renameIdentity,
    findRelation, relationById, upsertRelation, relations, setRelationState,
    deleteRelation, clearMessages, setEphemeral, ephemeralMs,
    setPendingWipe, pendingWipe, setIdentityAvatar, setContactAvatar,
    addMessage, messages, lastMessage, purgeExpired,
  };
})();
