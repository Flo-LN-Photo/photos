// Petits outils d'interface communs aux modules ajoutés le 2026-11-29 (boîte à idées, albums, vidéo).
export const $ = (s) => document.querySelector(s);
export const el = (tag, attrs = {}, ...enfants) => {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === "class") e.className = v; else if (k.startsWith("on")) e.addEventListener(k.slice(2), v);
    else if (v !== undefined && v !== null && v !== false) e.setAttribute(k, v === true ? "" : v);
  }
  for (const x of enfants.flat()) if (x != null) e.append(x);
  return e;
};
export const nf = new Intl.NumberFormat("fr-FR");
export const pluriel = (n, un, plusieurs) => `${nf.format(n)} ${n > 1 ? plusieurs : un}`;
export const quand = (iso) => (iso ? new Date(iso).toLocaleString("fr-FR", { dateStyle: "medium", timeStyle: "short" }) : "");

// Identifiant de cet appareil (le même que celui des journaux de reconnaissance) et son nom lisible, choisi par
// l'utilisateur (gardé sur l'appareil seulement ; « Téléphone Android » par défaut ne distingue pas deux téléphones).
export function appareil() {
  try {
    let id = localStorage.getItem("pf.appareil");
    if (!id) { id = crypto.randomUUID(); localStorage.setItem("pf.appareil", id); }
    return id;
  } catch { return "appareil-inconnu"; }
}
export const LIBELLE_DEFAUT = /Android/i.test(navigator.userAgent) ? "Téléphone Android" : /Windows/i.test(navigator.userAgent) ? "PC Windows" : "Appareil";
export function nomAppareil() { try { return localStorage.getItem("pf.nomAppareil") || LIBELLE_DEFAUT; } catch { return LIBELLE_DEFAUT; } }
export function nommerAppareil(n) { try { localStorage.setItem("pf.nomAppareil", n); } catch { /* rien */ } }

// Nom de fichier ou de dossier acceptable par OneDrive (caractères interdits remplacés, longueur bornée).
export const nomFichier = (s) => String(s).replace(/[\\/:*?"<>|#%\u0000-\u001f]/g, "-").replace(/^[\s.]+|[\s.]+$/g, "").slice(0, 120) || "sans nom";
