// Journal d'activité (demande du propriétaire, 2026-11-29) : tout ce qui est fait dans l'application est noté dans le dossier
// d'application OneDrive, pour qu'on puisse le relire sur le PC (scripts/activite.py) : ouverture, nouvelle version du
// code, synchronisation, analyse des visages, noms donnés, suppressions et restaurations, envois, albums, coupes de
// vidéos, idées, réglages, erreurs notables.
//  - Un fichier par appareil et par mois : activite/<AAAA-MM>/<appareil>.jsonl (une ligne JSON par action). Chaque
//    appareil n'écrit que le sien (pas de conflit) ; deux onglets du même appareil : relecture et fusion (eTag, 412).
//  - Une ligne : { n (numéro unique), date, appareil (nom lisible), type, resume, version (du code), photos? (identifiants
//    OneDrive, 50 au plus) }. Jamais de contenu de photo.
//  - Les lignes attendent sur l'appareil (localStorage) jusqu'à leur écriture : rien n'est perdu hors ligne. Écriture
//    groupée, 20 s après la dernière action, et au passage en arrière-plan.
import { ecrireFichierAppli, lireFichierAppli } from "./graph.js";
import { appareil, nomAppareil } from "./outils.js";

// Version du code, notée sur chaque ligne : à changer en même temps que VERSION dans sw.js.
export const VERSION_APPLI = "2026-11-29d";
const ID = appareil();
const CLE = "pf.activite";
const fichier = (mois) => `activite/${mois}/${ID}.jsonl`;
let attente = (() => { try { return JSON.parse(localStorage.getItem(CLE)) || []; } catch { return []; } })();
let arrete = false, minuterie = null, envoi = null, derniere = null;
const enLigne = {};   // mois -> { lignes: Map(n -> ligne), eTag }

function garder() {
  try {
    // fusion avec ce qu'un autre onglet aurait noté entre-temps
    const vus = new Set(attente.map((l) => l.n));
    for (const l of JSON.parse(localStorage.getItem(CLE) || "[]")) if (!vus.has(l.n) && !envoyees.has(l.n)) attente.push(l);
    localStorage.setItem(CLE, JSON.stringify(attente.slice(-2000)));
  } catch { /* stockage indisponible : les lignes restent en mémoire */ }
}
const envoyees = new Set();

export function noter(type, resume, { photos } = {}) {
  if (arrete) return;
  resume = String(resume || "").slice(0, 400);
  // même action répétée dans les 10 minutes (erreur réseau en boucle…) : notée une fois
  const t = Date.now();
  if (derniere && derniere.type === type && derniere.resume === resume && t - derniere.t < 600000) return;
  derniere = { type, resume, t };
  const l = { n: t.toString(36) + "-" + Math.random().toString(36).slice(2, 7), date: new Date(t).toISOString(), appareil: nomAppareil(), type, resume, version: VERSION_APPLI };
  if (photos?.length) l.photos = photos.slice(0, 50);
  if (photos?.length > 50) l.photosTotal = photos.length;
  attente.push(l);
  garder();
  clearTimeout(minuterie);
  minuterie = setTimeout(() => envoyer().catch(() => {}), 20000);
}

async function lireMois(mois) {
  try {
    const { reponse, eTag } = await lireFichierAppli(fichier(mois));
    const lignes = new Map();
    for (const t of (await reponse.text()).split("\n")) {
      if (!t.trim()) continue;
      try { const l = JSON.parse(t); if (l.n) lignes.set(l.n, l); } catch { /* ligne abîmée : ignorée */ }
    }
    return { lignes, eTag };
  } catch (e) {
    if (e.status === 404) return { lignes: new Map(), eTag: null };
    throw e;
  }
}

// Écrit les lignes en attente (mois par mois). Une seule écriture à la fois ; un échec les garde pour plus tard.
export function envoyer() {
  if (arrete && !attente.length) return Promise.resolve();
  if (envoi) return envoi;
  envoi = (async () => {
    try {
      while (attente.length) {
        const lot = attente.slice();
        const parMois = new Map();
        for (const l of lot) { const m = l.date.slice(0, 7); if (!parMois.has(m)) parMois.set(m, []); parMois.get(m).push(l); }
        for (const [mois, lignes] of parMois) {
          for (let essai = 0; ; essai++) {
            const f = enLigne[mois] ||= await lireMois(mois);
            for (const l of lignes) f.lignes.set(l.n, l);
            const texte = [...f.lignes.values()].sort((a, b) => a.date.localeCompare(b.date)).map((l) => JSON.stringify(l)).join("\n") + "\n";
            try {
              f.eTag = (await ecrireFichierAppli(fichier(mois), texte, f.eTag, { creation: !f.eTag })).eTag || null;
              break;
            } catch (e) {
              if ((e.status !== 412 && e.status !== 409) || essai >= 2) throw e;
              delete enLigne[mois];   // écrit par un autre onglet de cet appareil : relire, fusionner, réécrire
            }
          }
          for (const l of lignes) envoyees.add(l.n);
        }
        attente = attente.filter((l) => !envoyees.has(l.n));
        garder();
      }
    } finally { envoi = null; }
  })();
  return envoi;
}

// État (vérifications sur le banc d'essai, et pour un affichage éventuel).
export const etatActivite = () => ({ attente: attente.length, envoiEnCours: !!envoi, arrete, mois: Object.keys(enLigne) });

// Déconnexion : dernière écriture, puis plus rien.
export async function arreter() {
  clearTimeout(minuterie);
  try { await envoyer(); } catch { /* tant pis : la déconnexion efface l'appareil */ }
  arrete = true;
}

const auRevoir = () => { if (attente.length && !arrete) envoyer().catch(() => {}); };
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") auRevoir(); });
window.addEventListener("pagehide", auRevoir);
window.addEventListener("online", auRevoir);
