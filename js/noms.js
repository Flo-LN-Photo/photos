// Renommer une personne, ou réunir deux noms (demande du 2026-11-29, pour remplacer l'onglet Personnes de « Qui est-ce ») :
// un seul fichier partagé dans le dossier d'application, noms.json, lu et écrit par tous les appareils (les scripts du
// PC le lisent aussi) :
//   { version: 1, renommages: { "<ancien nom>": { nom: "<nouveau nom>" | null, date, appareil } } }
// nom null = renommage annulé. Pour une même clé, la date la plus récente l'emporte (fusion à l'écriture : If-Match, 412).
// Le nom affiché est le bout de la chaîne (A → B, B → C : A devient C). Appliqué à tous les visages (noms donnés,
// proposés, corrections), aux exemples de la reconnaissance, aux dates de naissance.
import { ecrireFichierAppli, lireJsonAppli } from "./graph.js";
import { etat } from "./donnees.js";
import { nomAppareil } from "./outils.js";

const FICHIER = "noms.json";
let renommages = {}, eTag = null;

export function canon(nom) {
  let n = nom;
  for (let i = 0; i < 20 && n && renommages[n]?.nom; i++) n = renommages[n].nom;   // garde-fou contre une boucle
  return n;
}
export const actifs = () => Object.entries(renommages).filter(([, r]) => r.nom).map(([a, r]) => [a, r.nom, r.date]);

function fusionner(dest, autre) {
  for (const [k, r] of Object.entries(autre || {})) if (!dest[k] || r.date > dest[k].date) dest[k] = r;
  return dest;
}

export async function charger() {
  try {
    const { donnees, eTag: t } = await lireJsonAppli(FICHIER);
    renommages = fusionner({}, donnees.renommages);
    eTag = t;
  } catch (e) { if (e.status !== 404) throw e; renommages = {}; eTag = null; }
}

async function ecrire() {
  for (let essai = 0; essai < 3; essai++) {
    try {
      const r = await ecrireFichierAppli(FICHIER, JSON.stringify({ version: 1, renommages }), eTag, { creation: !eTag });
      eTag = r.eTag || null;
      return;
    } catch (e) {
      if (e.status !== 412 && e.status !== 409) throw e;
      const { donnees, eTag: t } = await lireJsonAppli(FICHIER);   // écrit ailleurs entre-temps : fusion puis nouvel essai
      renommages = fusionner(renommages, donnees.renommages);
      eTag = t;
    }
  }
  throw new Error("noms.json : trop d'écritures en même temps, réessayez");
}

// ancien -> nouveau (nouveau peut être un nom existant : réunion). Une chaîne qui reviendrait sur elle-même est coupée.
// En cas d'échec de l'écriture, rien ne change (ni ici, ni dans OneDrive).
async function changer(modifier) {
  const avant = structuredClone(renommages);
  modifier();
  try { await ecrire(); } catch (e) { renommages = avant; throw e; }
}
export function renommer(ancien, nouveau) {
  return changer(() => {
    const date = new Date().toISOString(), appareil = nomAppareil();
    if (renommages[nouveau]?.nom) renommages[nouveau] = { nom: null, date, appareil };   // le nouveau nom redevient un nom final
    for (const [k, r] of Object.entries(renommages)) if (r.nom === ancien) renommages[k] = { ...r, nom: nouveau, date, appareil };
    renommages[ancien] = { nom: nouveau, date, appareil };
  });
}
export function annuler(ancien) {
  return changer(() => { renommages[ancien] = { nom: null, date: new Date().toISOString(), appareil: nomAppareil() }; });
}

// Appliqué après chaque mise à jour des visages (journal.appliquer) : les noms sont remplacés sur place (l'opération
// est idempotente ; un renommage arrivé plus tard s'applique au passage suivant).
export function appliquer() {
  if (!Object.keys(renommages).length) return false;
  let change = false;
  const c = (n) => { const x = n ? canon(n) : n; if (x !== n) change = true; return x; };
  for (const vs of etat.visages.values()) for (const v of vs) {
    if (v.nom) v.nom = c(v.nom);
    if (v.auto) v.auto = c(v.auto);
    if (v.nomCatalogue) v.nomCatalogue = c(v.nomCatalogue);
    if (v.top) v.top = v.top.map(([n, s]) => [c(n), s]);
  }
  const nais = etat.naissances || {};
  for (const [a] of actifs()) { const b = canon(a); if (nais[a] && !nais[b]) nais[b] = nais[a]; }
  return change;
}
