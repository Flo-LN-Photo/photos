// Journaux des appareils (dossier d'application OneDrive, journaux/<appareil>.json) : visages trouvés sur les nouvelles
// photos et décisions de nommage. Chaque appareil n'écrit que son propre journal (aucun conflit d'écriture) ; l'état
// courant est la fusion de tous. Seules les photos absentes du catalogue TriPhotos y figurent : « Qui est-ce » reste
// seul à nommer les photos du catalogue (jusqu'à l'étape 7, où ces décisions seront reprises : voir CONCEPTION.md).
import { graph, ecrireFichierAppli, lireJsonAppli } from "./graph.js";
import { etat } from "./donnees.js";

const APPAREIL = (() => {
  try {
    let id = localStorage.getItem("pf.appareil");
    if (!id) { id = crypto.randomUUID(); localStorage.setItem("pf.appareil", id); }
    return id;
  } catch { return "appareil-" + Math.random().toString(36).slice(2); }
})();
const LIBELLE = /Android/i.test(navigator.userAgent) ? "Téléphone Android" : /Windows/i.test(navigator.userAgent) ? "PC Windows" : "Appareil";

let mien = { version: 2, appareil: APPAREIL, libelle: LIBELLE, photos: {}, decisions: {} }, eTag = null;
let autres = [];          // journaux des autres appareils
let fusion = { photos: {}, decisions: {} };
export const illisibles = [];   // journaux d'autres appareils impossibles à lire (signalés dans le menu)

// Une analyse valide : faite par cette version (v ≥ 2, où un échec n'est jamais écrit) ou ayant trouvé des visages.
// Les anciennes entrées sans visage peuvent venir d'un échec (réseau, miniature pas prête) : elles sont refaites.
const valide = (a) => !!a && (a.v >= 2 || (a.visages && a.visages.length > 0));

async function lireJournal(f) {
  const r = await fetch(f["@microsoft.graph.downloadUrl"], { signal: AbortSignal.timeout(60000) });
  if (!r.ok) throw new Error(`journal ${f.name} : ${r.status}`);
  return r.json();
}

// Tous les journaux (au démarrage), ou seulement ceux des autres appareils (en cours de route : le mien est en mémoire).
export async function charger({ autresSeulement = false } = {}) {
  let liste = [];
  try {
    const r = await graph("/me/drive/special/approot:/journaux:/children?select=name,eTag,@microsoft.graph.downloadUrl&top=200");
    liste = (r.value || []).filter((f) => f.name.endsWith(".json"));
  } catch (e) { if (e.status !== 404) throw e; }
  const lus = [];
  illisibles.length = 0;
  for (const f of liste) {
    const moi = f.name === APPAREIL + ".json";
    if (moi && autresSeulement) continue;
    let j;
    try { j = await lireJournal(f); } catch (e) { console.warn("journal illisible", f.name, e); illisibles.push(f.name); continue; }
    if (moi) { fusionnerDans(mien, j); eTag = f.eTag; } else lus.push(j);
  }
  autres = lus;
  fusionner();
}

// Ajoute à « dest » ce qu'apporte « j » (même appareil, autre onglet ou version déjà enregistrée).
function fusionnerDans(dest, j) {
  for (const [id, p] of Object.entries(j.photos || {})) if (!valide(dest.photos[id]) && valide(p)) dest.photos[id] = p;
  for (const [cle, d] of Object.entries(j.decisions || {})) if (!dest.decisions[cle] || d.date > dest.decisions[cle].date) dest.decisions[cle] = d;
}

// Une photo analysée par deux appareils : la première analyse valide l'emporte. Une décision : la plus récente l'emporte
// (une décision annulée est une décision « nom: null », plus récente).
function fusionner() {
  const photos = {}, decisions = {};
  for (const j of [mien, ...autres]) {
    for (const [id, p] of Object.entries(j.photos || {})) if (valide(p) && (!photos[id] || p.date < photos[id].date)) photos[id] = p;
    for (const [cle, d] of Object.entries(j.decisions || {})) if (!decisions[cle] || d.date > decisions[cle].date) decisions[cle] = d;
  }
  fusion = { photos, decisions };
}

export const dejaAnalysee = (id) => !!fusion.photos[id];

export function ajouterAnalyse(id, visages) {
  mien.photos[id] = { date: new Date().toISOString(), v: 2, visages };
  if (!fusion.photos[id]) fusion.photos[id] = mien.photos[id];
  modifie = true;
}

// nom : un nom, "__inconnu__", "__ignore__", ou null pour annuler une décision.
export function decider(cle, nom) {
  mien.decisions[cle] = { nom, date: new Date().toISOString() };
  fusion.decisions[cle] = mien.decisions[cle];
  modifie = true;
}

// Écriture du journal dans OneDrive. Une seule à la fois ; un changement fait pendant une écriture (deux choix rapides
// dans « À confirmer ») en relance une autre aussitôt après ; un échec garde le changement à écrire (« modifie »).
// Le journal n'étant pas gardé sur l'appareil, il est aussi écrit quand l'application passe en arrière-plan.
let enregistrement = null, modifie = false, arrete = false;
export const aEnregistrer = () => modifie;
export function arreter() { arrete = true; }   // déconnexion : plus aucune écriture
async function ecrireUneFois() {
  mien.maj = new Date().toISOString();
  modifie = false;
  try {
    // première écriture : seulement si le fichier n'existe pas encore (deux onglets ne s'écrasent pas)
    const r = await ecrireFichierAppli(`journaux/${APPAREIL}.json`, JSON.stringify(mien), eTag, { creation: !eTag });
    eTag = r.eTag || null;
  } catch (e) {
    if (e.status !== 412 && e.status !== 409) { modifie = true; throw e; }
    try {
      // le même appareil a écrit entre-temps (autre onglet) : on fusionne avec sa version puis on réécrit
      const { donnees, eTag: t } = await lireJsonAppli(`journaux/${APPAREIL}.json`);
      fusionnerDans(mien, donnees);
      const r = await ecrireFichierAppli(`journaux/${APPAREIL}.json`, JSON.stringify(mien), t);
      eTag = r.eTag || null;
      fusionner();
    } catch (e2) { modifie = true; throw e2; }
  }
}
export function enregistrer() {
  if (arrete) return Promise.resolve();
  if (enregistrement) return enregistrement;
  enregistrement = (async () => {
    try {
      do { await ecrireUneFois(); } while (modifie && !arrete);   // changements arrivés pendant l'écriture
    } catch (e) {
      // échec (réseau, OneDrive) : le changement reste à écrire ; nouvel essai dans une minute
      if (modifie && !arrete) setTimeout(() => enregistrer().catch(() => {}), 60000);
      throw e;
    } finally { enregistrement = null; }
  })();
  return enregistrement;
}
// passage en arrière-plan ou fermeture : écrire ce qui reste (le journal n'est pas gardé sur l'appareil)
const auRevoir = () => { if (modifie && !arrete) enregistrer().catch((e) => console.warn("journal", e)); };
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") auRevoir(); });
window.addEventListener("pagehide", auRevoir);

const decisionDe = (cle) => { const d = fusion.decisions[cle]; return d && d.nom !== null ? d : null; };

// Reporte les visages et décisions des journaux dans l'état affiché (recherche par nom, filtres, visionneuse).
// Une photo entrée depuis dans le catalogue (nouvel export après un passage de TriPhotos) garde les visages du
// catalogue : son entrée de journal est ignorée.
export function appliquer() {
  for (const [id, a] of Object.entries(fusion.photos)) {
    const p = etat.parId.get(id);
    if (!p || p.cat) continue;
    const c = "n:" + id;
    p.c = c;
    etat.visages.set(c, a.visages.map((v, k) => {
      const d = decisionDe(id + "#" + k);
      return { id: id + "#" + k, c, b: v.b, nom: d ? d.nom : null, manuel: d ? 1 : 0,
        auto: v.niveau === "sur" || v.niveau === "confirmer" ? v.auto : null,
        niveau: v.niveau === "sur" ? 2 : v.niveau === "confirmer" ? 1 : 0, proba: v.score, top: v.top, etat: v.niveau, nouveau: true };
    }));
  }
}

// Visages à confirmer ou à nommer, sans décision (ou décision annulée) : du plus probable au moins probable.
export function aConfirmer() {
  const out = [];
  for (const [id, a] of Object.entries(fusion.photos)) {
    const p = etat.parId.get(id);
    if (!p || p.cat || p.q) continue;
    a.visages.forEach((v, k) => {
      if ((v.niveau === "confirmer" || v.niveau === "a_nommer") && !decisionDe(id + "#" + k)) out.push({ id, k, v });
    });
  }
  return out.sort((a, b) => b.v.score - a.v.score);
}

export const stats = () => ({ analysees: Object.keys(fusion.photos).length, appareil: LIBELLE });
