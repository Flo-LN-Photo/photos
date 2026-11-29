// Noms proposés recalculés (demande du 2026-11-29 : « mettre à jour la reconnaissance sur toutes les photos », et sur
// les photos d'une même soirée après avoir nommé des visages). Ce ne sont pas des décisions : seulement de nouvelles
// propositions (nom, niveau, ressemblance), qui remplacent celles de la base ou de l'analyse tant que personne n'a donné
// de nom à la main. Un fichier par appareil dans le dossier d'application, reco/<appareil>.json :
//   { version: 1, appareil, maj, propositions: { "<clé du visage>": [nom | null, niveau 0/1/2, score, date] } }
// Clés comme dans les journaux : « cat:<id> » (catalogue), « <photo>#<n> » (photo récente). Pour une clé, la date la
// plus récente l'emporte, tous appareils confondus.
import { graph, ecrireFichierAppli, lireJsonAppli } from "./graph.js";
import { etat } from "./donnees.js";
import { appareil } from "./outils.js";

const ID = appareil();
const fichier = `reco/${ID}.json`;
let miennes = {}, toutes = {}, eTag = null;

const plusRecente = (dest, src) => { for (const [k, p] of Object.entries(src || {})) if (!dest[k] || p[3] > dest[k][3]) dest[k] = p; return dest; };

export async function charger() {
  let liste = [];
  try {
    const r = await graph("/me/drive/special/approot:/reco:/children?select=name,eTag,@microsoft.graph.downloadUrl&top=200");
    liste = (r.value || []).filter((f) => f.name.endsWith(".json"));
  } catch (e) { if (e.status !== 404) throw e; }
  toutes = {};
  for (const f of liste) {
    try {
      const rep = await fetch(f["@microsoft.graph.downloadUrl"], { signal: AbortSignal.timeout(60000) });
      if (!rep.ok) continue;
      const j = await rep.json();
      if (f.name === ID + ".json") { miennes = plusRecente(miennes, j.propositions); eTag = f.eTag; }
      plusRecente(toutes, j.propositions);
    } catch (e) { console.warn("propositions illisibles", f.name, e); }
  }
  plusRecente(toutes, miennes);
}

// nouvelles : Map clé -> [nom, niveau, score]
export function ajouter(nouvelles) {
  const date = new Date().toISOString();
  for (const [k, [nom, niveau, score]] of nouvelles) miennes[k] = toutes[k] = [nom, niveau, Math.round(score * 1000) / 1000, date];
}
let aEcrire = false, minuterie = null;
export async function enregistrer() {
  aEcrire = true;
  for (let essai = 0; essai < 3; essai++) {
    try {
      const r = await ecrireFichierAppli(fichier, JSON.stringify({ version: 1, appareil: ID, maj: new Date().toISOString(), propositions: miennes }), eTag, { creation: !eTag });
      eTag = r.eTag || null;
      aEcrire = false;
      return;
    } catch (e) {
      if (e.status !== 412 && e.status !== 409) throw e;
      const { donnees, eTag: t } = await lireJsonAppli(fichier);   // autre onglet de cet appareil : fusion
      miennes = plusRecente(miennes, donnees.propositions);
      eTag = t;
    }
  }
  throw new Error("reco : trop d'écritures en même temps");   // audit n° 7 : jamais de faux succès
}
// échec d'écriture : nouvel essai dans une minute, et au passage en arrière-plan (comme le journal)
export function reessayerPlusTard() {
  clearTimeout(minuterie);
  minuterie = setTimeout(() => enregistrer().catch(() => reessayerPlusTard()), 60000);
}
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden" && aEcrire) enregistrer().catch(() => {}); });

// Appliqué dans journal.appliquer(), après les journaux et avant les renommages : la proposition d'origine est gardée
// (_base) pour être rétablie si la nouvelle disparaît ; un visage nommé à la main n'est pas touché.
export const cleDe = (v) => (v.nouveau ? v.id : "cat:" + v.id);
export function appliquer() {
  if (!Object.keys(toutes).length) return;
  for (const vs of etat.visages.values()) for (const v of vs) {
    if (v.ajout) continue;
    const p = toutes[cleDe(v)];
    if (!p && !v._base) continue;
    if (!v._base) v._base = [v.auto, v.niveau, v.proba];
    if (p) { v.auto = p[0]; v.niveau = p[1]; v.proba = p[2]; v.recalcule = true; }
    else { [v.auto, v.niveau, v.proba] = v._base; delete v.recalcule; }
  }
}
export const nombre = () => Object.keys(toutes).length;
