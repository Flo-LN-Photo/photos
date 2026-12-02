// Journal d'activitÃ© (demande du propriÃ©taire, 2026-11-29) : tout ce qui est fait dans l'application est notÃ© dans le dossier
// d'application OneDrive, pour qu'on puisse le relire sur le PC (scripts/activite.py) : ouverture, nouvelle version du
// code, synchronisation, analyse des visages, noms donnÃ©s, suppressions et restaurations, envois, albums, coupes de
// vidÃ©os, idÃ©es, rÃ©glages, erreurs notables.
//  - Un fichier par appareil et par jour : activite/<AAAA-MM>/<appareil>-<AAAA-MM-JJ>.jsonl (une ligne JSON par action). Chaque
//    appareil n'Ã©crit que le sien (pas de conflit) ; deux onglets du mÃªme appareil : relecture et fusion (eTag, 412).
//  - Une ligne : { n (numÃ©ro unique), date, appareil (nom lisible), type, resume, version (du code), photos? (identifiants
//    OneDrive, 50 au plus) }. Jamais de contenu de photo.
//  - Les lignes attendent sur l'appareil (localStorage) jusqu'Ã  leur Ã©criture : rien n'est perdu hors ligne. Ã‰criture
//    groupÃ©e, 20 s aprÃ¨s la derniÃ¨re action, et au passage en arriÃ¨re-plan.
import { ecrireFichierAppli, lireFichierAppli } from "./graph.js";
import { sessionPrete } from "./auth.js";
import { appareil, nomAppareil } from "./outils.js";

// Version du code, notÃ©e sur chaque ligne : Ã  changer en mÃªme temps que VERSION dans sw.js.
export const VERSION_APPLI = "2026-12-02f";
const ID = appareil();
const CLE = "pf.activite";
// un fichier par appareil et par JOUR, rangÃ© dans le dossier du mois (audit M4 : un fichier du mois entier, rÃ©Ã©crit Ã 
// chaque envoi, grossissait tout le mois) ; Â« jour Â» = AAAA-MM-JJ
const fichier = (jour) => `activite/${jour.slice(0, 7)}/${ID}-${jour}.jsonl`;
let attente = (() => { try { return JSON.parse(localStorage.getItem(CLE)) || []; } catch { return []; } })();
let arrete = false, minuterie = null, envoi = null, derniere = null;
const enLigne = {};   // mois -> { lignes: Map(n -> ligne), eTag }

// Copie sur l'appareil, plafonnÃ©e Ã  â‰ˆ 500 Ko (le stockage local, â‰ˆ 5 Mo, est partagÃ© avec la connexion ; audit M3) :
// au-delÃ , on retire d'abord les listes de photos des lignes les plus anciennes, puis les lignes les plus anciennes.
const PLAFOND = 500 * 1024;
function garder() {
  try {
    // fusion avec ce qu'un autre onglet aurait notÃ© entre-temps
    const vus = new Set(attente.map((l) => l.n));
    for (const l of JSON.parse(localStorage.getItem(CLE) || "[]")) if (!vus.has(l.n) && !envoyees.has(l.n)) attente.push(l);
    attente.sort((a, b) => a.date.localeCompare(b.date));
    let texte = JSON.stringify(attente);
    for (let i = 0; texte.length > PLAFOND && i < attente.length; i++) {
      if (attente[i].photos) { attente[i] = { ...attente[i], photosTotal: attente[i].photosTotal || attente[i].photos.length }; delete attente[i].photos; }
      if (i % 50 === 49) texte = JSON.stringify(attente);
    }
    texte = JSON.stringify(attente);
    while (texte.length > PLAFOND && attente.length > 1) { attente.splice(0, Math.ceil(attente.length / 10)); texte = JSON.stringify(attente); }
    localStorage.setItem(CLE, texte);
  } catch { /* stockage indisponible : les lignes restent en mÃ©moire */ }
}
const envoyees = new Set();

export function noter(type, resume, { photos } = {}) {
  if (arrete) return;
  resume = String(resume || "").slice(0, 400);
  // seule une mÃªme erreur rÃ©pÃ©tÃ©e dans les 10 minutes (rÃ©seau en boucleâ€¦) est notÃ©e une fois ; les actions, mÃªme
  // identiques (vingt visages confirmÃ©s du mÃªme nom), sont toutes notÃ©es (audit I1, livraison I)
  const t = Date.now();
  if (type === "erreur") {
    if (derniere && derniere.resume === resume && t - derniere.t < 600000) return;
    derniere = { resume, t };
  }
  const l = { n: t.toString(36) + "-" + Math.random().toString(36).slice(2, 7), date: new Date(t).toISOString(), appareil: nomAppareil(), type, resume, version: VERSION_APPLI };
  if (photos?.length) l.photos = photos.slice(0, 50);
  if (photos?.length > 50) l.photosTotal = photos.length;
  attente.push(l);
  garder();
  clearTimeout(minuterie);
  // en donnÃ©es mobiles, Ã©critures plus espacÃ©es (2 min) ; sinon 20 s aprÃ¨s la derniÃ¨re action
  minuterie = setTimeout(() => envoyer().catch(() => {}), navigator.connection?.type === "cellular" ? 120000 : 20000);
}

async function lireJour(jour) {
  try {
    const { reponse, eTag } = await lireFichierAppli(fichier(jour));
    const lignes = new Map();
    for (const t of (await reponse.text()).split("\n")) {
      if (!t.trim()) continue;
      try { const l = JSON.parse(t); if (l.n) lignes.set(l.n, l); } catch { /* ligne abÃ®mÃ©e : ignorÃ©e */ }
    }
    return { lignes, eTag };
  } catch (e) {
    if (e.status === 404) return { lignes: new Map(), eTag: null };
    throw e;
  }
}

// Ã‰crit les lignes en attente (jour par jour). Une seule Ã©criture Ã  la fois ; un Ã©chec les garde pour plus tard.
export function envoyer() {
  if (arrete && !attente.length) return Promise.resolve();
  if (envoi) return envoi;
  envoi = (async () => {
    try {
      while (attente.length) {
        const lot = attente.slice();
        const parJour = new Map();
        for (const l of lot) { const j = l.date.slice(0, 10); if (!parJour.has(j)) parJour.set(j, []); parJour.get(j).push(l); }
        for (const [jour, lignes] of parJour) {
          for (let essai = 0; ; essai++) {
            const f = enLigne[jour] ||= await lireJour(jour);
            for (const l of lignes) f.lignes.set(l.n, l);
            const texte = [...f.lignes.values()].sort((a, b) => a.date.localeCompare(b.date)).map((l) => JSON.stringify(l)).join("\n") + "\n";
            try {
              f.eTag = (await ecrireFichierAppli(fichier(jour), texte, f.eTag, { creation: !f.eTag })).eTag || null;
              break;
            } catch (e) {
              if ((e.status !== 412 && e.status !== 409) || essai >= 2) throw e;
              delete enLigne[jour];   // Ã©crit par un autre onglet de cet appareil : relire, fusionner, rÃ©Ã©crire
            }
          }
          for (const k of Object.keys(enLigne)) if (k < jour) delete enLigne[k];   // jours passÃ©s : plus gardÃ©s en mÃ©moire
          for (const l of lignes) envoyees.add(l.n);
        }
        attente = attente.filter((l) => !envoyees.has(l.n));
        garder();
      }
    } finally { envoi = null; }
  })();
  return envoi;
}

// Ã‰tat (vÃ©rifications sur le banc d'essai, et pour un affichage Ã©ventuel).
export const etatActivite = () => ({ attente: attente.length, envoiEnCours: !!envoi, arrete, jours: Object.keys(enLigne) });

// DÃ©connexion : derniÃ¨re Ã©criture si la session est valable, 4 s au plus (audit I2 : hors ligne ou session expirÃ©e,
// la dÃ©connexion ne doit ni traÃ®ner ni repartir vers la page de connexion) ; puis plus rien.
export async function arreter() {
  clearTimeout(minuterie);
  try {
    const delai = new Promise((ok) => setTimeout(ok, 4000));
    const derniere = (async () => { if (navigator.onLine && await sessionPrete()) await envoyer(); })();
    await Promise.race([derniere.catch(() => {}), delai]);
  } catch { /* tant pis : la dÃ©connexion efface l'appareil */ }
  arrete = true;
}

const auRevoir = () => { if (attente.length && !arrete) envoyer().catch(() => {}); };
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") auRevoir(); });
window.addEventListener("pagehide", auRevoir);
window.addEventListener("online", auRevoir);
