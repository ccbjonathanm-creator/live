// Live - magasin de fichiers binaires (photos, pieces jointes)
//
// Les fichiers sont trop gros pour localStorage (~5 Mo de quota total), on les
// range donc dans IndexedDB, indexes par l'id du message. Le modele (localStorage)
// ne garde que les metadonnees (nom, type, taille) ; l'octet vit ici.
//
// Rien ne sort de l'appareil : c'est un stockage local, comme le reste.

const LiveBlobs = (() => {
  const profile = (LiveModel && LiveModel.profile) || "";
  const DB = "live.blobs" + (profile ? "." + profile : "");
  const STORE = "files";
  let dbP = null;

  function open() {
    if (dbP) return dbP;
    dbP = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE);
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    return dbP;
  }

  function tx(mode) {
    return open().then((db) => db.transaction(STORE, mode).objectStore(STORE));
  }

  async function put(id, blob) {
    // Chiffrement au repos (couche 2) : on ne stocke JAMAIS l'octet en clair.
    // On range une enveloppe { __enc, type, n, c } au lieu du Blob brut.
    let toStore = blob;
    if (window.LiveVault && LiveVault.ready()) {
      const bytes = new Uint8Array(await blob.arrayBuffer());
      const env = LiveVault.encBytes(bytes);
      toStore = { __enc: 1, type: blob.type || "", n: env.n, c: env.c };
    }
    const st = await tx("readwrite");
    return new Promise((res, rej) => {
      const r = st.put(toStore, id);
      r.onsuccess = () => res(true);
      r.onerror = () => rej(r.error);
    });
  }
  async function get(id) {
    const st = await tx("readonly");
    const rec = await new Promise((res) => {
      const r = st.get(id);
      r.onsuccess = () => res(r.result || null);
      r.onerror = () => res(null);
    });
    if (!rec) return null;
    // Enveloppe chiffree -> dechiffre en Blob.
    if (rec && rec.__enc === 1) {
      if (!(window.LiveVault && LiveVault.ready())) return null;
      try {
        const bytes = LiveVault.decBytes({ n: rec.n, c: rec.c });
        return new Blob([bytes], { type: rec.type || "application/octet-stream" });
      } catch { return null; }
    }
    // Legacy : ancien Blob brut (avant la couche 2) -> renvoye tel quel.
    return rec;
  }
  async function del(id) {
    const st = await tx("readwrite");
    return new Promise((res) => {
      const r = st.delete(id);
      r.onsuccess = () => res(true);
      r.onerror = () => res(false);
    });
  }
  async function clear() {
    const st = await tx("readwrite");
    return new Promise((res) => {
      const r = st.clear();
      r.onsuccess = () => res(true);
      r.onerror = () => res(false);
    });
  }

  return { put, get, del, clear };
})();
