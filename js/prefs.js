// Live - preferences d'apparence (theme d'accent + couleur du logo)
//
// 100% local, aucun envoi. On surcharge les variables CSS d'accent sur
// :root (documentElement) via CSSOM (setProperty), car l'attribut style inline
// serait bloque par la CSP stricte (style-src 'self').

const LivePrefs = (() => {
  const KEY = "live.prefs";

  // Chaque theme : couleur d'accent, sa version foncee (ombres/relief) et la
  // couleur du texte pose SUR l'accent (lisibilite).
  const THEMES = {
    jaune:  { nom: "Jaune",  accent: "#ffd400", deep: "#d9b300", on: "#101012" },
    bleu:   { nom: "Bleu",   accent: "#3d8bff", deep: "#2f6fd0", on: "#ffffff" },
    vert:   { nom: "Vert",   accent: "#22c55e", deep: "#16a34a", on: "#06210f" },
    violet: { nom: "Violet", accent: "#a06bff", deep: "#8148e6", on: "#ffffff" },
    rose:   { nom: "Rose",   accent: "#ff4d8d", deep: "#e02f70", on: "#ffffff" },
    cyan:   { nom: "Cyan",   accent: "#22d3ee", deep: "#06b6d4", on: "#062a30" },
    orange: { nom: "Orange", accent: "#ff7a1a", deep: "#e5620a", on: "#1a0c02" },
  };
  const DEFAULT = { theme: "jaune", logoColor: null, bg: null };
  // Variables de surface surchargees par la couleur de fond (pour pouvoir les
  // remettre a zero = retour au design beton par defaut).
  const SURFACE_VARS = ["--bg","--bg2","--concrete","--concrete-2","--elev","--bar",
                        "--txt","--muted","--faint","--line","--line-strong","--vignette"];

  let prefs = { ...DEFAULT };

  function load() {
    try {
      const raw = JSON.parse(localStorage.getItem(KEY) || "{}");
      prefs = {
        theme: THEMES[raw.theme] ? raw.theme : DEFAULT.theme,
        logoColor: typeof raw.logoColor === "string" ? raw.logoColor : null,
        bg: typeof raw.bg === "string" && /^#[0-9a-fA-F]{6}$/.test(raw.bg) ? raw.bg : null,
      };
    } catch { prefs = { ...DEFAULT }; }
    return prefs;
  }
  function save() { localStorage.setItem(KEY, JSON.stringify(prefs)); }

  // --- Helpers couleur (hex <-> hsl) ---
  function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }
  function hexToHsl(hex) {
    let r = parseInt(hex.slice(1, 3), 16) / 255;
    let g = parseInt(hex.slice(3, 5), 16) / 255;
    let b = parseInt(hex.slice(5, 7), 16) / 255;
    const max = Math.max(r, g, b), min = Math.min(r, g, b);
    let h = 0, s = 0; const l = (max + min) / 2;
    const d = max - min;
    if (d !== 0) {
      s = d / (1 - Math.abs(2 * l - 1));
      if (max === r) h = ((g - b) / d) % 6;
      else if (max === g) h = (b - r) / d + 2;
      else h = (r - g) / d + 4;
      h *= 60; if (h < 0) h += 360;
    }
    return { h, s: s * 100, l: l * 100 };
  }
  function hslToHex(h, s, l) {
    s = clamp(s, 0, 100) / 100; l = clamp(l, 0, 100) / 100;
    const c = (1 - Math.abs(2 * l - 1)) * s;
    const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
    const m = l - c / 2;
    let r = 0, g = 0, b = 0;
    if (h < 60) [r, g, b] = [c, x, 0];
    else if (h < 120) [r, g, b] = [x, c, 0];
    else if (h < 180) [r, g, b] = [0, c, x];
    else if (h < 240) [r, g, b] = [0, x, c];
    else if (h < 300) [r, g, b] = [x, 0, c];
    else [r, g, b] = [c, 0, x];
    const to = (v) => ("0" + Math.round((v + m) * 255).toString(16)).slice(-2);
    return "#" + to(r) + to(g) + to(b);
  }

  // Derive toutes les surfaces (+ texte) a partir d'une couleur de fond.
  // Sous un seuil de luminosite -> mode SOMBRE (texte clair, cartes plus claires
  // que le fond). Au-dessus -> mode CLAIR (texte sombre, cartes/champs plus clairs
  // ou plus sombres selon le role, pour rester lisible).
  function deriveSurface(baseHex) {
    const { h, s, l } = hexToHsl(baseHex);
    const out = {};
    if (l < 55) {
      // --- Mode sombre ---
      out["--bg"] = baseHex;
      out["--bg2"] = hslToHex(h, s, clamp(l + 3, 0, 100));
      out["--concrete"] = hslToHex(h, clamp(s, 0, 42), clamp(l + 7, 3, 100));
      out["--concrete-2"] = hslToHex(h, clamp(s, 0, 42), clamp(l + 12, 4, 100));
      out["--elev"] = hslToHex(h, s, clamp(l - 3, 0, 100));
      out["--bar"] = hslToHex(h, s, clamp(l - 2, 0, 100));
      out["--txt"] = "#edeae3";
      out["--muted"] = "#9a9a92";
      out["--faint"] = "#63635c";
      out["--line"] = "rgba(255,255,255,.08)";
      out["--line-strong"] = "rgba(255,255,255,.16)";
      out["--vignette"] = "rgba(0,0,0,.45)";
    } else {
      // --- Mode clair ---
      out["--bg"] = baseHex;
      out["--bg2"] = hslToHex(h, clamp(s, 0, 35), clamp(l - 5, 0, 100));
      out["--concrete"] = hslToHex(h, clamp(s, 0, 22), clamp(l + 6, 0, 99));
      out["--concrete-2"] = hslToHex(h, clamp(s, 0, 22), clamp(l - 3, 0, 100));
      out["--elev"] = hslToHex(h, clamp(s, 0, 22), clamp(l - 8, 0, 100));
      out["--bar"] = hslToHex(h, clamp(s, 0, 22), clamp(l - 4, 0, 100));
      out["--txt"] = "#17181c";
      out["--muted"] = "#585c63";
      out["--faint"] = "#8a8f96";
      out["--line"] = "rgba(0,0,0,.12)";
      out["--line-strong"] = "rgba(0,0,0,.22)";
      out["--vignette"] = "rgba(0,0,0,0)"; // pas d'assombrissement en mode clair
    }
    return out;
  }

  // Applique les variables CSS d'accent + logo + fond.
  function apply() {
    const root = document.documentElement;
    const t = THEMES[prefs.theme] || THEMES.jaune;
    root.style.setProperty("--hazard", t.accent);
    root.style.setProperty("--hazard-deep", t.deep);
    root.style.setProperty("--on-hazard", t.on);
    // Logo : couleur libre si choisie, sinon il suit l'accent (via :root).
    if (prefs.logoColor) root.style.setProperty("--logo", prefs.logoColor);
    else root.style.removeProperty("--logo");
    // Fond : surfaces derivees, ou retour au design par defaut (vars du CSS).
    if (prefs.bg) {
      const surf = deriveSurface(prefs.bg);
      for (const k in surf) root.style.setProperty(k, surf[k]);
    } else {
      SURFACE_VARS.forEach((k) => root.style.removeProperty(k));
    }
  }

  function get() { return prefs; }
  function setTheme(name) { if (THEMES[name]) { prefs.theme = name; save(); apply(); } }
  function setLogoColor(color) { prefs.logoColor = color || null; save(); apply(); }
  function setBg(color) {
    prefs.bg = (color && /^#[0-9a-fA-F]{6}$/.test(color)) ? color : null;
    save(); apply();
  }
  function accentOf(name) { return (THEMES[name] || THEMES.jaune).accent; }

  return { THEMES, load, save, apply, get, setTheme, setLogoColor, setBg, accentOf };
})();
