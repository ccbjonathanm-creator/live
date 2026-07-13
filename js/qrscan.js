// Live - scanner de QR par la camera (jsQR, 100% local)
//
// La camera arriere est affichee en plein ecran ; chaque image est passee a
// jsQR (embarque dans vendor/) pour y detecter un QR code. Rien ne sort de
// l'appareil : le decodage se fait dans le WebView. Des qu'un code est lu, on
// arrete la camera et on remonte le texte a l'appelant (qui tente l'ajout).

const LiveQRScan = (() => {
  let stream = null;
  let raf = 0;
  let onHit = null;
  let active = false;

  function el(id) { return document.getElementById(id); }
  function show(on) { const o = el("scanOverlay"); if (o) o.classList.toggle("hidden", !on); }
  function setHint(t) { const h = el("scanHint"); if (h) h.textContent = t; }

  async function open(cb) {
    if (active) return;
    onHit = cb;
    const video = el("scanVideo");
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || !window.jsQR) {
      show(true); setHint("Camera non disponible sur cet appareil"); return;
    }
    show(true);
    setHint("Vise le QR code...");
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: "environment" } },
        audio: false,
      });
    } catch {
      setHint("Acces a la camera refuse");
      return;
    }
    video.srcObject = stream;
    video.setAttribute("playsinline", "");
    video.muted = true;
    try { await video.play(); } catch {}
    active = true;
    raf = requestAnimationFrame(tick);
  }

  function tick() {
    if (!active) return;
    const video = el("scanVideo");
    const canvas = el("scanCanvas");
    if (video && canvas && video.readyState >= 2 && video.videoWidth) {
      const w = video.videoWidth, h = video.videoHeight;
      canvas.width = w; canvas.height = h;
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      ctx.drawImage(video, 0, 0, w, h);
      let img = null;
      try { img = ctx.getImageData(0, 0, w, h); } catch {}
      if (img) {
        const res = window.jsQR(img.data, w, h, { inversionAttempts: "dontInvert" });
        if (res && res.data) {
          const data = res.data;
          close();
          onHit && onHit(data);
          return;
        }
      }
    }
    raf = requestAnimationFrame(tick);
  }

  function close() {
    active = false;
    if (raf) { cancelAnimationFrame(raf); raf = 0; }
    if (stream) { try { stream.getTracks().forEach((t) => t.stop()); } catch {} stream = null; }
    const video = el("scanVideo");
    if (video) { try { video.pause(); } catch {} video.srcObject = null; }
    show(false);
  }

  return { open, close };
})();
