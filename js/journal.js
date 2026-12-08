// Journaux des appareils (dossier d'application OneDrive, journaux/<appareil>.json) : visages trouvés sur les nouvelles
// photos et décisions de nommage. Chaque appareil n'écrit que son propre journal (aucun conflit d'écriture) ; l'état
// courant est la fusion de tous. Seules les photos absentes du catalogue TriPhotos y figurent : « Qui est-ce » reste
// seul à nommer les photos du catalogue (jusqu'à l'étape 7, où ces décisions seront reprises : voir CONCEPTION.md).
import { graph, ecrireFichierAppli, lireJsonAppli } from "./graph.js";
import { etat } from "./donnees.js";
import * as N from "./noms.js";
import * as P from "./propositions.js";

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
// Audit I2 (2026-11-29) : une décision « photo#n » note la date de l'analyse sur laquelle elle a été prise (« a ») ; si
// deux appareils ont analysé la même photo, l'analyse à laquelle se rapportent des décisions est gardée (sinon le
// numéro n pourrait désigner un autre visage dans l'autre analyse).
// 2026-12-08 : une analyse AVEC visages passe devant une analyse sans visage de la même photo (petits visages trouvés
// ensuite sur le PC, scripts\detecter_petits.py --recentes) ; aucune décision ne peut viser une analyse vide.
const vide = (p) => !p.visages?.length;
export function preferee(p, q) { return !q || (vide(q) && !vide(p)) || (vide(q) === vide(p) && p.date < q.date); }
function fusionner() {
  const photos = {}, decisions = {}, toutes = {};
  for (const j of [mien, ...autres]) {
    for (const [id, p] of Object.entries(j.photos || {})) {
      if (!valide(p)) continue;
      (toutes[id] ||= []).push(p);
      if (preferee(p, photos[id])) photos[id] = p;
    }
    for (const [cle, d] of Object.entries(j.decisions || {})) if (!decisions[cle] || d.date > decisions[cle].date) decisions[cle] = d;
  }
  for (const [cle, d] of Object.entries(decisions)) {
    const id = cle.split("#")[0];
    if (!d.a || !toutes[id] || photos[id]?.date === d.a) continue;
    const visee = toutes[id].find((p) => p.date === d.a);
    if (visee) photos[id] = visee;
  }
  fusion = { photos, decisions };
}

export const dejaAnalysee = (id) => !!fusion.photos[id];

// r : quarts de tour en vigueur quand l'aperçu a été analysé (audit R2 du 2026-12-02 : on ne se fie plus aux horloges
// pour savoir si les cadres ont été trouvés avant ou après une rotation)
export function ajouterAnalyse(id, visages) {
  mien.photos[id] = { date: new Date().toISOString(), v: 2, r: rotationDe(id), visages };
  if (!fusion.photos[id]) fusion.photos[id] = mien.photos[id];
  modifie = true;
}

// Visages ajoutés à la main (demande du 2026-11-29 : tracer un cadre autour d'un visage que la détection a manqué) :
// décision « aj:<photo>:<repère> » qui porte aussi le cadre « b » ([x, y, l, h], fractions de l'image). Même fusion que
// les autres décisions ; nom null = cadre retiré. Le cadre tracé attend ici (brouillon) que le nom soit choisi : rien
// n'est écrit si on renonce.
const brouillons = new Map();
export function preparerAjout(photo, b) {
  const cle = `aj:${photo}:${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  brouillons.set(cle, { b: b.map((x) => Math.round(x * 10000) / 10000), r: rotationDe(photo) });
  return cle;
}

// nom : un nom, "__inconnu__", "__ignore__", ou null pour annuler une décision.
export function decider(cle, nom) {
  const a = cle.includes("#") ? fusion.photos[cle.split("#")[0]]?.date : undefined;   // analyse visée (voir fusionner)
  const ancien = fusion.decisions[cle], brouillon = brouillons.get(cle);
  const b = ancien?.b || brouillon?.b;                          // cadre d'un visage ajouté : toujours gardé
  const r = ancien?.b ? ancien.r : brouillon?.r;                // avec la rotation en vigueur quand il a été tracé
  const e = ancien?.e;                                          // et son empreinte, si elle est déjà calculée
  brouillons.delete(cle);
  mien.decisions[cle] = { nom, date: new Date().toISOString(), ...(a ? { a } : {}), ...(b ? { b } : {}),
    ...(r !== undefined ? { r } : {}), ...(e !== undefined ? { e } : {}) };
  fusion.decisions[cle] = mien.decisions[cle];
  modifie = true;
}

// « Annuler » rétablit la décision d'AVANT (audit n° 2 du 29/11 : une décision vide effaçait une correction plus
// ancienne, ou faisait disparaître un cadre ajouté à la main). decisionBrute : à lire avant de décider.
export const decisionBrute = (cle) => (fusion.decisions[cle] ? { ...fusion.decisions[cle] } : null);
export function retablir(cle, ancienne) {
  if (!ancienne) { decider(cle, null); return; }
  mien.decisions[cle] = { ...ancienne, date: new Date().toISOString() };
  fusion.decisions[cle] = mien.decisions[cle];
  modifie = true;
}

// Écriture du journal dans OneDrive. Une seule à la fois ; un changement fait pendant une écriture (deux choix rapides
// dans « À confirmer ») en relance une autre aussitôt après ; un échec garde le changement à écrire (« modifie »).
// Le journal n'étant pas gardé sur l'appareil, il est aussi écrit quand l'application passe en arrière-plan.
let enregistrement = null, modifie = false, arrete = false;
export const aEnregistrer = () => modifie && !arrete;
export const enCours = () => !!enregistrement || !!attenteEcriture;
export function arreter() { arrete = true; }   // déconnexion : plus aucune écriture

// Empreintes des visages (audit I10, 2026-11-29) : 512 nombres par visage (≈ 1,4 Ko), qui faisaient l'essentiel du
// journal et étaient réécrites à chaque enregistrement. Elles partent maintenant, une seule fois, dans un fichier à part
// en ajout seul (journaux/empreintes/<appareil>-<horodatage>.json : { photos: { id: [empreinte de chaque visage] } }),
// gardé pour un futur usage (références de la reconnaissance) ; le journal ne garde que cadres, décisions et noms.
// Une entrée n'est allégée qu'APRÈS l'écriture réussie de ses empreintes (audit I4 de la livraison I) : si ce fichier
// ne peut pas être écrit, elles restent dans le journal et un nouvel essai est prévu. Les anciennes entrées qui en
// contiennent encore sont traitées de même. (Un même lot peut exceptionnellement être écrit deux fois, page fermée
// entre les deux écritures : les lecteurs gardent la première empreinte de chaque photo.)
let reessaiEmpreintes = null;
async function sortirEmpreintes() {
  const photos = {};
  for (const [id, a] of Object.entries(mien.photos)) if (a?.visages?.some((v) => v.e)) photos[id] = a.visages.map((v) => v.e || null);
  const ids = Object.keys(photos);
  if (!ids.length) return;
  try {
    await ecrireFichierAppli(`journaux/empreintes/${APPAREIL}-${Date.now().toString(36)}.json`,
      JSON.stringify({ version: 1, appareil: APPAREIL, date: new Date().toISOString(), format: "float16 petit-boutiste en base64, 512 valeurs", photos }), null, { creation: true });
  } catch (e) {
    // journal écrit avec ses empreintes cette fois-ci ; nouvel essai dans 5 minutes (pas en boucle immédiate)
    console.warn("empreintes", e);
    if (!reessaiEmpreintes && !arrete) reessaiEmpreintes = setTimeout(() => { reessaiEmpreintes = null; modifie = true; enregistrer().catch(() => {}); }, 300000);
    return;
  }
  for (const id of ids) {
    const a = mien.photos[id];
    const allege = { ...a, visages: a.visages.map(({ e, ...v }) => v) };
    if (fusion.photos[id] === a) fusion.photos[id] = allege;
    mien.photos[id] = allege;
  }
}

async function ecrireUneFois() {
  mien.maj = new Date().toISOString();
  modifie = false;
  await sortirEmpreintes();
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
      await sortirEmpreintes();   // la version de l'autre onglet peut en contenir encore
      const r = await ecrireFichierAppli(`journaux/${APPAREIL}.json`, JSON.stringify(mien), t);
      eTag = r.eTag || null;
      fusionner();
    } catch (e2) { modifie = true; throw e2; }
  }
}
// Écritures regroupées (2026-12-02) : chaque nom donné réécrivait aussitôt tout le journal (≈ 0,6 Mo) ; en nommant un
// visage toutes les 2 à 4 s, OneDrive finissait par répondre « trop de demandes » (57 fois en quelques minutes, attentes
// imposées jusqu'à 60 s, photo de la visionneuse attendue 58 s). Maintenant : une écriture 5 s après le dernier
// changement (20 s au plus après le premier) ; tout de suite au passage en arrière-plan, à la fermeture et avant une
// mise à jour de l'application (maintenant: true).
export const REGROUPER = 5000, REGROUPER_MAX = 20000;
let attenteEcriture = null;   // { debut, minuterie, promesse, ok, ko }
export function enregistrer({ maintenant = false } = {}) {
  if (arrete) return Promise.resolve();
  if (maintenant) {
    const a = attenteEcriture;
    if (a) { clearTimeout(a.minuterie); attenteEcriture = null; }
    const p = ecrireMaintenant();
    if (a) p.then(a.ok, a.ko);
    return p;
  }
  if (!attenteEcriture) {
    let ok, ko;
    const promesse = new Promise((o, k) => { ok = o; ko = k; });
    promesse.catch(() => {});   // l'échec est traité par l'appelant ; jamais de rejet « non traité »
    attenteEcriture = { debut: Date.now(), promesse, ok, ko };
  }
  const a = attenteEcriture;
  clearTimeout(a.minuterie);
  a.minuterie = setTimeout(() => {
    if (attenteEcriture === a) attenteEcriture = null;
    ecrireMaintenant().then(a.ok, a.ko);
  }, Math.max(0, Math.min(REGROUPER, a.debut + REGROUPER_MAX - Date.now())));
  return a.promesse;
}
function ecrireMaintenant() {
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
const auRevoir = () => { if (modifie && !arrete) enregistrer({ maintenant: true }).catch((e) => console.warn("journal", e)); };
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") auRevoir(); });
window.addEventListener("pagehide", auRevoir);

export const decisionDe = (cle) => { const d = fusion.decisions[cle]; return d && d.nom !== null ? d : null; };

// Reporte les visages et décisions des journaux dans l'état affiché (recherche par nom, filtres, visionneuse).
// Une photo entrée depuis dans le catalogue (nouvel export après un passage de TriPhotos) garde les visages du
// catalogue : son entrée de journal est ignorée.
export function appliquer() {
  annulerPromotions();
  appliquerJournaux();
  appliquerRotations();
  masquerSousAjouts();
  P.appliquer();   // noms proposés recalculés (propositions.js)
  N.appliquer();   // renommages et réunions de noms (noms.js)
  promouvoir();    // nommés d'office au-dessus du seuil de la personne, sur les noms définitifs
}
// Photo dont les visages viennent des journaux : toute photo récente, et depuis le 2026-12-01 les photos du catalogue
// SANS aucun visage dans la base (2e détection faite sur le PC, scripts\detecter_plus.py, journal « pc-scrfd »).
// Une photo du catalogue qui a des visages dans la base les garde : son entrée de journal est ignorée.
const visagesDuCatalogue = (p) => typeof p.c === "number" && p.c >= 0 && (etat.visages.get(p.c) || []).some((v) => !v.nouveau);
const parJournal = (p) => !p.cat || !visagesDuCatalogue(p);
// Visages « en complément » (2026-12-04, scripts\detecter_petits.py --complements, journal « pc-complements ») : petits
// visages oubliés sur des photos du catalogue qui en ont déjà ; ils s'AJOUTENT à ceux du catalogue (entrée marquée
// « complement »). Comme les visages ajoutés à la main, ceux du passage précédent sont retirés avant d'être reposés.
const parJournalOuComplement = (p, a) => parJournal(p) || !!a?.complement;
// Visages en complément des photos RÉCENTES (2026-12-08, detecter_petits.py --complements-recentes) : rangés dans les
// journaux sous la clé « <photo>+c », jamais sous celle de la photo : leurs numéros (« <photo>+c#<n> ») ne peuvent pas se
// confondre avec ceux de l'analyse qu'ils complètent, ni les noms déjà donnés à cette analyse.
export const COMPLEMENT = "+c";
export const photoDe = (id) => (String(id).endsWith(COMPLEMENT) ? String(id).slice(0, -COMPLEMENT.length) : String(id));
let complementsPoses = [];
// Nommé d'office au-dessus d'un seuil (2026-12-08, demande : « la reconnaissance se trompe très peu, mais me demande de
// tout confirmer », puis « un seuil différent selon les personnes »). Les seuils viennent de seuils/auto.json, calculé sur
// le PC par scripts\seuils_auto.py d'après toutes les décisions prises dans l'application (4 795 le 2026-12-08) : pour
// chaque personne, le plus petit score au-dessus duquel ses noms proposés sont justes (au moins 20 visages, environ
// 1 erreur pour 200 au plus) ; sinon le seuil commun, relevé au-dessus de ses erreurs. Sans ce fichier : SEUIL_AUTO.
// Un visage « à confirmer » qui atteint le seuil de son nom devient « sûr », sauf si ce nom est déjà sûr sur la même
// photo (jamais deux fois la même personne d'office).
export const SEUIL_AUTO = 0.65;
let seuilsAuto = null;   // { commun, personnes: { nom: seuil | null } }
export async function chargerSeuils() {
  try { seuilsAuto = (await lireJsonAppli("seuils/auto.json")).donnees; }
  catch (e) { if (e.status !== 404) console.warn("seuils automatiques", e); }
}
export function seuilAuto(nom) {
  const s = seuilsAuto;
  if (!s || typeof s.commun !== "number") return SEUIL_AUTO;
  const pers = s.personnes || {};
  const n = nom in pers ? nom : N.canon(nom);
  if (n in pers) return pers[n] === null ? Infinity : pers[n];
  // nom renommé ou réuni : le plus prudent des seuils de ses anciens noms
  const anciens = Object.keys(pers).filter((a) => N.canon(a) === n).map((a) => (pers[a] === null ? Infinity : pers[a]));
  return anciens.length ? Math.max(...anciens) : s.commun;
}
export const definirSeuils = (s) => { seuilsAuto = s; };   // tests
function niveauxEffectifs(visages) {
  const surs = new Set(visages.filter((v) => v.niveau === "sur" && v.auto).map((v) => N.canon(v.auto)));
  const out = visages.map((v) => v.niveau);
  [...visages.keys()].filter((k) => visages[k].niveau === "confirmer" && visages[k].auto && (visages[k].score ?? 0) >= seuilAuto(visages[k].auto))
    .sort((a, b) => visages[b].score - visages[a].score)
    .forEach((k) => { const n = N.canon(visages[k].auto); if (!surs.has(n)) { surs.add(n); out[k] = "sur"; } });
  return out;
}
// Même règle sur tous les visages affichés (catalogue et noms recalculés compris), après les renommages : un visage
// « à confirmer » (niveau 1) sans nom donné passe « sûr » (niveau 2) ; marqué « promu » pour être remis au passage suivant.
let promus = [];
function annulerPromotions() {
  for (const v of promus) if (v.promu) { v.niveau = 1; delete v.promu; }
  promus = [];
}
function promouvoir() {
  for (const vs of etat.visages.values()) {
    const cands = vs.filter((v) => !v.nom && v.auto && v.niveau === 1 && !v.ajout && (v.proba ?? 0) >= seuilAuto(v.auto));
    if (!cands.length) continue;
    const surs = new Set(vs.filter((v) => (v.niveau === 2 && v.auto && !v.nom)).map((v) => v.auto));
    for (const v of vs) if (v.nom) surs.add(v.nom);
    for (const v of cands.sort((a, b) => (b.proba ?? 0) - (a.proba ?? 0))) {
      if (surs.has(v.auto)) continue;
      surs.add(v.auto);
      v.niveau = 2; v.promu = true; promus.push(v);
    }
  }
}
const visageDuJournal = (id, c, v, k, niveau = v.niveau) => {
  const d = decisionDe(id + "#" + k);
  return { id: id + "#" + k, c, b: v.b, nom: d ? d.nom : null, manuel: d ? 1 : 0,
    auto: niveau === "sur" || niveau === "confirmer" ? v.auto : null,
    niveau: niveau === "sur" ? 2 : niveau === "confirmer" ? 1 : 0, proba: v.score, top: v.top, etat: niveau, nouveau: true };
};
function appliquerJournaux() {
  for (const [liste, v] of complementsPoses) { const i = liste.indexOf(v); if (i >= 0) liste.splice(i, 1); }
  complementsPoses = [];
  // les visages en complément des photos récentes (« <photo>+c ») après les analyses qu'ils complètent
  const entrees = Object.entries(fusion.photos).sort(([a], [b]) => a.endsWith(COMPLEMENT) - b.endsWith(COMPLEMENT));
  for (const [id, a] of entrees) {
    const p = etat.parId.get(photoDe(id));
    if (!p) continue;
    const niveaux = niveauxEffectifs(a.visages);
    if (!parJournal(p) || id !== p.id) {
      if (!a.complement) continue;
      const liste = etat.visages.get(p.c);
      if (!liste) continue;
      a.visages.forEach((v, k) => { const w = { ...visageDuJournal(id, p.c, v, k, niveaux[k]), complement: true }; liste.push(w); complementsPoses.push([liste, w]); });
      continue;
    }
    const c = "n:" + id;
    p.c = c;
    etat.visages.set(c, a.visages.map((v, k) => visageDuJournal(id, c, v, k, niveaux[k])));
  }
  appliquerAjouts();
  // visages du catalogue nommés ou corrigés depuis l'application (étape 7) : « cat:<identifiant du visage> ». Le nom
  // d'origine est gardé (nomCatalogue) pour qu'une correction annulée le rétablisse.
  const cles = Object.keys(fusion.decisions).filter((k) => k.startsWith("cat:"));
  if (!cles.length && !catalogueModifie) return;
  const parId = new Map();
  for (const vs of etat.visages.values()) for (const v of vs) if (!v.nouveau) parId.set(String(v.id), v);
  catalogueModifie = false;
  for (const v of parId.values()) if (v.nomCatalogue !== undefined) { v.nom = v.nomCatalogue; v.manuel = v.manuelCatalogue; }
  for (const k of cles) {
    const v = parId.get(k.slice(4)), d = decisionDe(k);
    if (!v || !d) continue;
    if (v.nomCatalogue === undefined) { v.nomCatalogue = v.nom; v.manuelCatalogue = v.manuel; }
    v.nom = d.nom; v.manuel = 1;
    catalogueModifie = true;
  }
}
let catalogueModifie = false;   // des visages du catalogue portent un nom venu des journaux (à rétablir si annulé)

// Photos tournées dans l'application (rotation.js, 2026-12-02) : décision « rot:<photo> » = { k: quarts de tour dans
// le sens des aiguilles d'une montre depuis l'orientation d'origine, date }. Les cadres des visages repérés AVANT la
// rotation (catalogue, analyses et cadres tracés plus anciens) sont tournés d'autant ; ceux repérés après (analyse
// faite sur l'aperçu déjà tourné) ne bougent pas. Le cadre d'origine est gardé (b0) : appliquer() peut être rappelé.
// o0 : orientation EXIF d'origine du fichier (audit R1 du 2026-12-02) ; k est alors calculé d'après le fichier lui-même
// (orientation d'origine → orientation écrite), pas d'après l'état connu de l'appareil, qui peut être en retard.
export function deciderRotation(id, k, o0) {
  mien.decisions["rot:" + id] = { k: ((k % 4) + 4) % 4, date: new Date().toISOString(), ...(o0 ? { o0 } : {}) };
  fusion.decisions["rot:" + id] = mien.decisions["rot:" + id];
  modifie = true;
}
export const rotationDe = (id) => fusion.decisions["rot:" + id]?.k || 0;
export const orientationOrigine = (id) => fusion.decisions["rot:" + id]?.o0;
// décisions d'un genre (« dup: » pour les doublons…), annulées exclues
export const decisionsDe = (prefixe) => Object.fromEntries(Object.entries(fusion.decisions).filter(([k, d]) => k.startsWith(prefixe) && d.nom != null));
function appliquerRotations() {
  for (const [cle, d] of Object.entries(fusion.decisions)) {
    if (!cle.startsWith("rot:")) continue;
    const id = cle.slice(4), p = etat.parId.get(id);
    if (!p) continue;
    for (const v of etat.visages.get(p.c) || []) {
      if (!v.b0) v.b0 = v.b;
      // r : rotation en vigueur quand le cadre a été repéré (analyses et cadres tracés depuis le 2026-12-02 ; catalogue : 0)
      const source = v.ajout ? fusion.decisions[v.id] : v.nouveau ? fusion.photos[String(v.id).split("#")[0]] : null;
      let tours;
      if (!source) tours = d.k;
      else if (typeof source.r === "number") tours = d.k - source.r;
      else tours = source.date > d.date ? 0 : d.k;   // entrées plus anciennes : d'après les dates
      tours = ((tours % 4) + 4) % 4;
      v.b = tours ? cadreTourne(v.b0, tours) : v.b0;
    }
  }
}
// Cadre d'un visage (x, y, l, h en fraction de l'image) après k quarts de tour dans le sens des aiguilles d'une montre.
export function cadreTourne(b, k) {
  let [x, y, w, h] = b;
  for (let i = 0; i < ((k % 4) + 4) % 4; i++) [x, y, w, h] = [1 - (y + h), x, h, w];
  return [x, y, w, h];
}

// Visages ajoutés à la main : posés dans la liste des visages de leur photo (celle du catalogue, de l'analyse récente,
// ou une liste créée pour l'occasion). appliquer() étant rappelé souvent, ceux du passage précédent sont d'abord retirés.
let ajoutsPoses = [];
function appliquerAjouts() {
  for (const [liste, v] of ajoutsPoses) { const i = liste.indexOf(v); if (i >= 0) liste.splice(i, 1); }
  ajoutsPoses = [];
  for (const [cle, d] of Object.entries(fusion.decisions)) {
    if (!cle.startsWith("aj:") || !Array.isArray(d.b) || d.nom === null) continue;
    const id = cle.slice(3, cle.lastIndexOf(":"));
    const p = etat.parId.get(id);
    if (!p) continue;
    if (!(typeof p.c === "string" || p.c >= 0)) p.c = "a:" + id;
    if (!etat.visages.has(p.c)) etat.visages.set(p.c, []);
    const liste = etat.visages.get(p.c);
    const v = { id: cle, c: p.c, b: d.b, nom: d.nom, manuel: 1, auto: null, niveau: 0, etat: "ajout", nouveau: true, ajout: true };
    liste.push(v);
    ajoutsPoses.push([liste, v]);
  }
}
// Cadre tracé à la main sur un visage déjà repéré (bilan du 2026-12-08 : une quarantaine de visages des passages du PC,
// affichés deux fois) : le visage repéré, s'il n'a pas reçu de nom, est masqué comme un doublon (le cadre tracé porte le
// nom). Même règle que scripts\detecter_petits.py nouveau() : centre dans le cadre tracé agrandi d'un quart. Appelé après
// appliquerRotations (cadres dans le même sens) ; les visages masqués au passage précédent sont d'abord remis.
let masquesSousAjout = [];
export const centreDans = (a, b, m = 0.25) => {
  const cx = a[0] + a[2] / 2, cy = a[1] + a[3] / 2, [x, y, w, h] = b;
  return x - m * w <= cx && cx <= x + w * (1 + m) && y - m * h <= cy && cy <= y + h * (1 + m);
};
function masquerSousAjouts() {
  for (const v of masquesSousAjout) if (v.sousAjout) { v.doublon = v.doublonAvant; delete v.doublonAvant; delete v.sousAjout; }
  masquesSousAjout = [];
  for (const [liste, aj] of ajoutsPoses) {
    for (const v of liste) {
      if (v === aj || v.ajout || v.nom || v.doublon || !Array.isArray(v.b) || !centreDans(v.b, aj.b)) continue;
      v.doublonAvant = v.doublon; v.doublon = 1; v.sousAjout = true;
      masquesSousAjout.push(v);
    }
  }
}

// ------------------------------------------------------------------ apprentissage (demande du 2026-11-29)
// Les noms donnés dans l'application deviennent des exemples pour la reconnaissance, comme ceux du catalogue :
//  - visages des photos récentes nommés (« <photo>#<n> ») : leur empreinte est dans journaux/empreintes/ ;
//  - visages encadrés à la main (« aj: ») : empreinte calculée sur l'appareil (champ « e » de la décision, null si
//    aucun visage n'a pu y être lu) ;
//  - visages du catalogue corrigés (« cat: ») : déjà pris en compte, leur nom change dans la liste des visages.
const nomReel = (n) => !!n && !n.startsWith("__");
export function exemples() {
  const recents = [], ajouts = [];
  for (const [cle, d] of Object.entries(fusion.decisions)) {
    if (!nomReel(d.nom)) continue;
    if (cle.startsWith("aj:")) {
      if (Array.isArray(d.b)) ajouts.push({ cle, photo: cle.slice(3, cle.lastIndexOf(":")), nom: d.nom, b: d.b, e: d.e });
      continue;
    }
    const m = /^(.+)#(\d+)$/.exec(cle);
    if (!m || cle.startsWith("cat:")) continue;
    const a = fusion.photos[m[1]], p = etat.parId.get(photoDe(m[1]));
    if (!a || !p || !parJournalOuComplement(p, a)) continue;
    recents.push({ photo: m[1], k: +m[2], nom: d.nom, n: a.visages.length, e: a.visages[+m[2]]?.e });
  }
  return { recents, ajouts };
}
// empreinte (base64) du visage n d'une photo récente : celle de l'analyse retenue, ou le fichier d'empreintes
export function empreinteRecente(photo, n, emp) {
  const a = fusion.photos[photo];
  if (!a || !a.visages[n]) return null;
  const l = emp?.get(photo);
  return a.visages[n].e || (l && l.length === a.visages.length ? l[n] : null);
}
// cadre remis dans le sens actuel de la photo (aperçu lu pour l'empreinte), s'il a été tracé avant une rotation
export const ajoutsSansEmpreinte = () => exemples().ajouts.filter((x) => x.e === undefined).map((x) => {
  const r = fusion.decisions[x.cle]?.r;
  const tours = typeof r === "number" ? (((rotationDe(x.photo) - r) % 4) + 4) % 4 : 0;
  return tours ? { ...x, b: cadreTourne(x.b, tours) } : x;
});
// empreinte calculée pour un visage ajouté (null : rien de lisible) ; date à peine plus récente pour que les autres
// appareils la reprennent, sans passer devant une vraie décision prise ensuite
export function completerEmpreinte(cle, e) {
  const d = fusion.decisions[cle];
  if (!d) return;
  mien.decisions[cle] = { ...d, e, date: new Date(Date.parse(d.date) + 1).toISOString() };
  fusion.decisions[cle] = mien.decisions[cle];
  modifie = true;
}
// Empreintes des photos récentes (fichiers en ajout seul : gardés en mémoire pour la session) : id -> [base64 | null].
const empreintesLues = new Map();
export async function empreintes() {
  let liste = [];
  try {
    const r = await graph("/me/drive/special/approot:/journaux/empreintes:/children?select=name,@microsoft.graph.downloadUrl&top=999");
    liste = (r.value || []).filter((f) => f.name.endsWith(".json"));
  } catch (e) { if (e.status !== 404) throw e; }
  const out = new Map();
  for (const f of liste) {
    if (!empreintesLues.has(f.name)) {
      try { empreintesLues.set(f.name, (await lireJournal(f)).photos || {}); }
      catch (e) { console.warn("empreintes illisibles", f.name, e); continue; }
    }
    for (const [id, l] of Object.entries(empreintesLues.get(f.name))) if (!out.has(id)) out.set(id, l);   // la première l'emporte
  }
  return out;
}

// Visages à confirmer ou à nommer, sans décision (ou décision annulée) : du plus probable au moins probable.
export function aConfirmer() {
  const out = [];
  for (const [id, a] of Object.entries(fusion.photos)) {
    const p = etat.parId.get(photoDe(id));
    if (!p || !parJournalOuComplement(p, a) || p.q) continue;
    const actuels = etat.visages.get(p.c) || [];
    const niveaux = niveauxEffectifs(a.visages);
    a.visages.forEach((v0, k) => {
      if (decisionDe(id + "#" + k)) return;
      const v = niveaux[k] === v0.niveau ? v0 : { ...v0, niveau: niveaux[k] };   // nommé d'office au-dessus de SEUIL_AUTO
      // nom proposé recalculé (propositions.js, après « Mettre à jour la reconnaissance ») : il remplace celui de
      // l'analyse, en premier choix (audit n° 5 du 29/11 : l'onglet contredisait la visionneuse) ; retrouvé par son
      // identifiant (avec les visages en complément, la liste commence par ceux du catalogue)
      const ev = actuels.find((x) => x.id === id + "#" + k);
      if (ev?.sousAjout) return;   // sous un cadre tracé à la main : doublon masqué
      let w = v;
      if (ev?.recalcule) {
        const niveau = ev.niveau === 2 ? "sur" : ev.niveau === 1 ? "confirmer" : ev.auto ? "a_nommer" : "inconnu";
        w = { ...v, niveau, auto: ev.auto, score: ev.proba ?? v.score,
          top: ev.auto ? [[ev.auto, ev.proba ?? 0], ...(v.top || []).filter(([n]) => n !== ev.auto)] : v.top };
      }
      // id : la photo ; cle : le visage (« <photo>+c#<n> » pour un visage en complément d'une photo récente)
      if (w.niveau === "confirmer" || w.niveau === "a_nommer") out.push({ id: p.id, cle: id + "#" + k, k, v: w });
    });
  }
  return out.sort((a, b) => b.v.score - a.v.score);
}

export const stats = () => ({ analysees: Object.keys(fusion.photos).length, appareil: LIBELLE });
