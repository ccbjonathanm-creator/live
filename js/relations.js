// Live - etablissement d'une relation (phase 2)
//
// Cote SCANNEUR (celui qui scanne l'invitation de l'autre) : il connait deja
// la cle publique du pair (dans l'invitation) et la sienne, donc il peut
// calculer tout de suite le secret partage et la paire de twincodes.
//
// Cote INVITANT : il apprendra la cle publique du scanneur pendant la poignee
// de main reseau (phase 4, quand le scanneur le contacte sur le twincode
// d'invitation), et derivera alors LA MEME paire de twincodes.

const LiveRelations = (() => {
  // Cree/actualise une relation a partir d'une identite locale et d'une
  // invitation deja verifiee (payload issu de Skredcode.parse).
  function fromInvite(myIdentity, invitePayload) {
    if (myIdentity.boxPk === invitePayload.bpk) {
      throw new Error("on ne peut pas s'ajouter soi-meme");
    }
    const shared = LiveCrypto.sharedKey(invitePayload.bpk, myIdentity.boxSk);
    const tw = LiveCrypto.deriveTwincodes(shared, myIdentity.boxPk, invitePayload.bpk);

    const rel = {
      id: LiveCrypto.hex(window.sodium.randombytes_buf(8)),
      identityId: myIdentity.id,
      peerName: invitePayload.n || "",
      peerBoxPk: invitePayload.bpk,
      peerSignPk: invitePayload.spk,
      inviteTwincode: invitePayload.inv, // point de RDV pour la poignee de main
      myTwincode: tw.myTwincode,         // twincode ou J'ECOUTE
      peerTwincode: tw.peerTwincode,     // twincode ou J'ENVOIE
      state: "pending",                  // 'pending' -> 'active' apres 1er contact
      createdAt: Date.now(),
    };
    return LiveModel.upsertRelation(rel);
  }

  return { fromInvite };
})();
