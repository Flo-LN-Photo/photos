// Journaux des appareils (dossier d'application OneDrive, journaux/<appareil>.json) : visages trouvés sur les nouvelles
// photos et décisions de nommage. Chaque appareil n'écrit que son propre journal (aucun conflit d'écriture) ; l'état
// courant est la fusion de tous. Seules les photos absentes du catalogue TriPhotos y figurent : « Qui est-ce » reste
// seul à nommer les photos du catalogue.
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

let mien = { version: 1, appareil: APPAREIL, libelle: LIBELLE, photos: {}, decisions: {} }, eTag = null;
let autres = [];          // journaux des autres appareils
let fusion = { photos: {}, decisions: {} };

export async function charger() {
  let liste = [];
  try {
    const r = await graph("/me/drive/special/approot:/journaux:/children?select=name,eTag,@microsoft.graph.downloadUrl&top=200");
    liste = (r.value || []).filter((f) => f.name.endsWith(".json"));
  } catch (e) { if (e.status !== 404) throw e; }
  autres = [];
  for (const f of liste) {
    const j = await (await fetch(f["@microsoft.graph.downloadUrl"])).json();
    if (f.name === APPAREIL + ".json") { mien = { ...mien, ...j }; eTag = f.eTag; } else autres.push(j);
  }
  fusionner();
}

// Une photo analysée par deux appareils : la première analyse l'emporte. Une décision : la plus récente l'emporte.
function fusionner() {
  const photos = {}, decisions = {};
  for (const j of [mien, ...autres]) {
    for (const [id, p] of Object.entries(j.photos || {})) if (!photos[id] || p.date < photos[id].date) photos[id] = p;
    for (const [cle, d] of Object.entries(j.decisions || {})) if (!decisions[cle] || d.date > decisions[cle].date) decisions[cle] = d;
  }
  fusion = { photos, decisions };
}

export const dejaAnalysee = (id) => !!fusion.photos[id];

export function ajouterAnalyse(id, visages) {
  mien.photos[id] = { date: new Date().toISOString(), visages };
  fusion.photos[id] ??= mien.photos[id];
}

export function decider(cle, nom) {
  mien.decisions[cle] = { nom, date: new Date().toISOString() };
  fusion.decisions[cle] = mien.decisions[cle];
}

let enregistrement = null;
export async function enregistrer() {
  if (enregistrement) return enregistrement;
  enregistrement = (async () => {
    mien.maj = new Date().toISOString();
    try {
      const r = await ecrireFichierAppli(`journaux/${APPAREIL}.json`, JSON.stringify(mien), eTag);
      eTag = r.eTag || null;
    } catch (e) {
      if (e.status !== 412) throw e;
      // le même appareil a écrit entre-temps (autre onglet) : on fusionne avec sa version puis on réécrit
      const { donnees, eTag: t } = await lireJsonAppli(`journaux/${APPAREIL}.json`);
      for (const [id, p] of Object.entries(donnees.photos || {})) mien.photos[id] ??= p;
      for (const [cle, d] of Object.entries(donnees.decisions || {})) if (!mien.decisions[cle] || d.date > mien.decisions[cle].date) mien.decisions[cle] = d;
      const r = await ecrireFichierAppli(`journaux/${APPAREIL}.json`, JSON.stringify(mien), t);
      eTag = r.eTag || null;
      fusionner();
    }
  })().finally(() => { enregistrement = null; });
  return enregistrement;
}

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
      const d = fusion.decisions[id + "#" + k];
      return { id: id + "#" + k, c, b: v.b, nom: d ? d.nom : null, manuel: d ? 1 : 0,
        auto: v.niveau === "sur" || v.niveau === "confirmer" ? v.auto : null,
        niveau: v.niveau === "sur" ? 2 : v.niveau === "confirmer" ? 1 : 0, proba: v.score, top: v.top, etat: v.niveau, nouveau: true };
    }));
  }
}

// Visages à confirmer ou à nommer, sans décision : du plus probable au moins probable.
export function aConfirmer() {
  const out = [];
  for (const [id, a] of Object.entries(fusion.photos)) {
    const p = etat.parId.get(id);
    if (!p || p.cat) continue;
    a.visages.forEach((v, k) => {
      if ((v.niveau === "confirmer" || v.niveau === "a_nommer") && !fusion.decisions[id + "#" + k]) out.push({ id, k, v });
    });
  }
  return out.sort((a, b) => b.v.score - a.v.score);
}

export const stats = () => ({ analysees: Object.keys(fusion.photos).length, appareil: LIBELLE });
