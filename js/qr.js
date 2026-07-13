// Live - rendu du QR code (phase 2)
// Utilise qrcode-generator (embarque en local). Rend le QR en <img> data-URI
// pour rester net a n'importe quelle taille et fonctionner hors-ligne.

const LiveQR = (() => {
  function render(container, text) {
    container.innerHTML = "";
    // typeNumber 0 = auto (choisit la taille selon le contenu), correction 'M'
    const qr = qrcode(0, "M");
    qr.addData(text);
    qr.make();
    // cellSize=5px, marge=4 cellules (quiet zone standard)
    const img = document.createElement("img");
    img.src = qr.createDataURL(5, 16);
    img.alt = "QR code d'invitation Live";
    img.className = "qr-img";
    container.appendChild(img);
  }
  return { render };
})();
