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

// --------------------------------------------------------------- ajoutés pour les onglets Papiers et Musique
// Texte simplifié pour la recherche : minuscules, sans accents, mots séparés par une seule espace.
export const simple = (s) => String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
export const taille = (o) => (o >= 1e9 ? `${(o / 1e9).toLocaleString("fr-FR", { maximumFractionDigits: 1 })} Go`
  : o >= 1e6 ? `${(o / 1e6).toLocaleString("fr-FR", { maximumFractionDigits: 1 })} Mo` : o > 0 ? `${Math.max(1, Math.round(o / 1e3))} Ko` : "0 Ko");
export const extension = (nom) => (/\.([a-z0-9]{1,5})$/i.exec(nom || "")?.[1] || "").toLowerCase();

// Enregistre un fichier sur l'appareil (dossier Téléchargements).
export function telechargerBlob(blob, nom) {
  const u = URL.createObjectURL(blob);
  const a = el("a", { href: u, download: nom });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(u), 60000);
}
// Partage d'un fichier (feuille de partage du téléphone) ; sans partage possible : téléchargement. -> "partage",
// "telechargement" ou "annule".
export async function partagerFichier(blob, nom) {
  const f = new File([blob], nom, { type: blob.type || "application/octet-stream" });
  if (navigator.canShare?.({ files: [f] })) {
    try { await navigator.share({ files: [f], title: nom }); return "partage"; }
    catch (e) { if (e.name === "AbortError") return "annule"; console.warn("partage", e); }
  }
  telechargerBlob(blob, nom);
  return "telechargement";
}
