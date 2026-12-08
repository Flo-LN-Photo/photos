// Adresses des miniatures fournies par OneDrive, demandées par lots de 20 et gardées en mémoire.
// La résolution suit la taille des vignettes à l'écran (réglage petit / moyen / grand).
import { lot } from "./graph.js";
import * as G from "./graph.js";   // derniereSurcharge (lu par l'espace de noms : absent des doublures des tests)
import * as cache from "./stockage.js";

let tailleGrille = "c300x300_crop";
const urls = new Map();          // "taille|id" -> adresse
// Grande image (visionneuse) ou miniature d'une taille donnée : "id|taille" -> adresse, et date de l'adresse
const grandes = new Map(), datesGrandes = new Map();

// Adresses des vignettes de la grille gardées sur l'appareil d'une ouverture à l'autre (2026-11-30 : au démarrage,
// redemander à OneDrive les adresses du premier écran prenait environ 6 s). Avec l'ancienne adresse, l'image vient du
// cache du navigateur (OneDrive la déclare valable 30 jours) : la grille s'affiche presque tout de suite. Une adresse
// périmée est repérée au chargement de l'image (vignetteDe dans app.js, préchargement) et redemandée. Les 4 000 plus
// récentes, 7 jours au plus ; effacées avec le reste à la déconnexion.
// Chaque adresse est datée du moment où OneDrive l'a donnée (audit S3 du 2026-12-02 : la date unique, réécrite à chaque
// sauvegarde, rendait la limite de 7 jours sans effet).
// Depuis le 2026-12-08 (« limiter encore les demandes ») : toutes les tailles sont gardées, pas seulement la grille
// (visages des fiches en 800 et 1 600 px, avatars, carte), ainsi que les grandes images (visionneuse, « À confirmer »),
// qui étaient oubliées au bout d'une heure ; 30 000 et 15 000 adresses au plus (≈ 15 Mo sur l'appareil). Une adresse
// périmée est repérée au chargement de l'image (grille, visionneuse, visages : memoire-visages.js) et redemandée.
const GARDER = 30000, GARDER_GRANDES = 15000, DUREE_GARDE = 7 * 86400e3;
const dates = new Map();         // "taille|id" -> date de l'adresse
let disqueLu = false, aSauver = false;
const disque = cache.lire("vignettes").then((d) => {
  if (!d) return;
  for (const [k, u, t = d.t] of d.urls || []) {
    if (Date.now() - t < DUREE_GARDE && !urls.has(k)) { urls.set(k, u); dates.set(k, t); }
  }
  for (const [k, u, t] of d.grandes || []) {
    if (Date.now() - t < DUREE_GARDE && !grandes.has(k)) { grandes.set(k, u); datesGrandes.set(k, t); }
  }
}).catch(() => {}).finally(() => { disqueLu = true; });
setInterval(() => {
  if (!aSauver) return;
  aSauver = false;
  const l = [...urls].filter(([, u]) => u).slice(-GARDER).map(([k, u]) => [k, u, dates.get(k) || Date.now()]);
  const g = [...grandes].slice(-GARDER_GRANDES).map(([k, u]) => [k, u, datesGrandes.get(k) || Date.now()]);
  cache.ecrire("vignettes", { t: Date.now(), urls: l, grandes: g }).catch(() => {});
}, 20000);
const attente = new Map();       // "taille|id" -> [rappels]
let file = [];                   // clés à demander, les plus prioritaires en dernier
let actifs = 0;
const PARALLELE = 3;

// Choisit la résolution des vignettes d'après leur taille affichée (en pixels CSS).
export function definirTaille(pxCss) {
  const besoin = pxCss * Math.min(3, window.devicePixelRatio || 1);
  const n = [160, 240, 300, 400, 600].find((c) => c >= besoin) || 600;
  if (tailleGrille !== `c${n}x${n}_crop`) fondVus?.clear();   // préchargement à refaire à la nouvelle taille
  tailleGrille = `c${n}x${n}_crop`;
}

const cleDe = (id, taille = tailleGrille) => taille + "|" + id;

export function connue(id) { return urls.get(cleDe(id)); }

// taille : celle de la grille par défaut ; une autre pour la carte (vignettes des groupes)
export function demander(id, rappel, taille) {
  if (!disqueLu) { disque.then(() => demander(id, rappel, taille)); return; }
  const cle = cleDe(id, taille);
  if (urls.has(cle)) { rappel(urls.get(cle)); return; }
  if (!attente.has(cle)) { attente.set(cle, []); file.push(cle); }
  attente.get(cle).push(rappel);
  pomper();
}

// Vignettes des groupes de la carte.
export const TAILLE_CARTE = "c120x120_crop";
const GRILLE = /^c(160|240|300|400|600)x\1_crop\|/;   // tailles de la grille (voir definirTaille)

// Ne garder en file que ce qui est encore visible (défilement rapide, changement de taille). Seules les vignettes de la
// grille sont concernées : celles de la carte et des avatars restent demandées.
export function garderSeulement(ids) {
  const garder = new Set(ids.map((id) => cleDe(id)));
  const aRetirer = (c) => GRILLE.test(c) && !garder.has(c);
  const retires = file.filter(aRetirer);
  file = file.filter((c) => !aRetirer(c));
  for (const c of retires) attente.delete(c);   // redemandées si elles redeviennent visibles
}

function pomper() {
  while (actifs < PARALLELE && file.length) {
    const cles = file.splice(Math.max(0, file.length - 20), 20);
    actifs++;
    lot(cles.map((c) => { const [t, id] = c.split("|"); return `/me/drive/items/${id}/thumbnails?select=${t}`; }))
      .then((reps) => reps.forEach((r, k) => { const t = cles[k].split("|")[0]; fournir(cles[k], r ? r.value?.[0]?.[t]?.url || "" : null); }))
      .catch(() => cles.forEach((c) => fournir(c, null)))
      .finally(() => { actifs--; pomper(); });
  }
}

// url : adresse ; "" : pas de miniature pour ce fichier (gardé en mémoire) ; null : échec (réseau, surcharge) — rien
// n'est gardé, la vignette sera redemandée la prochaine fois qu'elle s'affiche.
// "" n'est plus gardé (2026-11-30) : une photo qui vient d'arriver n'a pas encore d'aperçu chez OneDrive ; il faut le
// redemander un peu plus tard (la grille réessaie, voir vignetteDe dans app.js).
function fournir(cle, url) {
  if (url) { urls.set(cle, url); dates.set(cle, Date.now()); aSauver = true; }
  const cb = attente.get(cle);
  attente.delete(cle);
  cb?.forEach((f) => f(url));
}

const noterGrande = (cle, url) => { grandes.set(cle, url); datesGrandes.set(cle, Date.now()); aSauver = true; };
const grandesEnCours = new Map();   // demandes en cours : une même adresse n'est jamais demandée deux fois à la fois
// Demandes rapprochées regroupées (2026-12-02 : l'onglet « À confirmer », les Groupes ou les doublons demandaient
// jusqu'à 200 adresses séparées en même temps ; OneDrive répondait « trop de demandes » et faisait attendre tout le reste,
// photos de la visionneuse et synchronisation comprises, jusqu'à 25 s). Les demandes arrivées dans les mêmes 20 ms partent
// ensemble, par lots de 20 envoyés l'un après l'autre (lot). La photo affichée dans la visionneuse passe devant (prioritaire).
let groupe = null;
function demanderGroupe(id, taille) {
  if (!groupe) {
    groupe = { demandes: [], attente: new Promise((ok) => setTimeout(ok, 20)) };
    const g = groupe;
    // paquets de 20 l'un après l'autre, chacun servi dès sa réponse (les premiers demandés s'affichent d'abord)
    g.paquets = g.attente.then(() => {
      groupe = null;
      const out = [];
      let precedent = Promise.resolve();
      for (let i = 0; i < g.demandes.length; i += 20) {
        const part = g.demandes.slice(i, i + 20);
        precedent = precedent.catch(() => {}).then(() => lot(part.map(([x, t]) => `/me/drive/items/${x}/thumbnails?select=${t}`)));
        out.push(precedent);
      }
      return out;
    });
  }
  const k = groupe.demandes.push([id, taille]) - 1;
  return groupe.paquets.then((p) => p[Math.floor(k / 20)]).then((reps) => reps[k % 20]);
}
export async function adresse(id, taille = "c1600x1600", { prioritaire = false } = {}) {
  const cle = id + "|" + taille;
  if (!disqueLu) await disque;   // adresses gardées des ouvertures précédentes
  if (grandes.has(cle)) return grandes.get(cle);
  if (grandesEnCours.has(cle)) return grandesEnCours.get(cle);
  const demande = prioritaire ? lot([`/me/drive/items/${id}/thumbnails?select=${taille}`]).then(([r]) => r) : demanderGroupe(id, taille);
  const p = demande.then((r) => {
    const url = r?.value?.[0]?.[taille]?.url || "";
    if (url) noterGrande(cle, url);   // pas de mémoire des échecs ni des miniatures pas encore prêtes : redemandées
    return url;
  }).finally(() => grandesEnCours.delete(cle));
  grandesEnCours.set(cle, p);
  return p;
}
// Plusieurs adresses en une seule demande à OneDrive (photos voisines de la visionneuse, 2026-11-30 : demandées une
// par une, chacune prenait jusqu'à 2 s au téléphone).
// Par paquets de 20 envoyés l'un après l'autre, chaque paquet servi dès sa réponse (2026-12-02 : pour 200 images, rien
// ne s'affichait avant la réponse du dernier paquet, ≈ 20 s) ; les premières de la liste arrivent d'abord.
export function adresses(ids, taille = "c1600x1600") {
  const manquent = ids.filter((id) => !grandes.has(id + "|" + taille) && !grandesEnCours.has(id + "|" + taille));
  if (!manquent.length) return Promise.resolve();
  let precedent = Promise.resolve();
  const paquets = [];
  for (let i = 0; i < manquent.length; i += 20) {
    const part = manquent.slice(i, i + 20);
    const p = precedent.catch(() => {}).then(() => lot(part.map((id) => `/me/drive/items/${id}/thumbnails?select=${taille}`))).then((reps) => {
      reps.forEach((r, k) => { const u = r?.value?.[0]?.[taille]?.url; if (u) noterGrande(part[k] + "|" + taille, u); });
    }).catch(() => {});
    precedent = p;
    paquets.push(p);
    for (const id of part) grandesEnCours.set(id + "|" + taille, p.then(() => grandes.get(id + "|" + taille) || "").finally(() => grandesEnCours.delete(id + "|" + taille)));
  }
  return Promise.all(paquets);
}

// Adresse en échec : oubliée, la prochaine demande en obtient une nouvelle (2026-11-30).
export function oublier(id, taille) {
  urls.delete(cleDe(id, taille));
  dates.delete(cleDe(id, taille));
  if (taille) { grandes.delete(id + "|" + taille); datesGrandes.delete(id + "|" + taille); }
  aSauver = true;
}
// Photo modifiée (tournée sur un autre appareil…) : toutes ses adresses, toutes tailles (audit S3 du 2026-12-02)
export function oublierPhoto(id) {
  for (const k of [...urls.keys()]) if (k.endsWith("|" + id)) { urls.delete(k); dates.delete(k); }
  for (const k of [...grandes.keys()]) if (k.startsWith(id + "|")) { grandes.delete(k); datesGrandes.delete(k); }
  aSauver = true;
}
// Contenu d'un aperçu (analyse des visages) : adresse périmée → une nouvelle adresse, une fois.
export async function telecharger(id, taille = "c1600x1600") {
  for (let essai = 0; essai < 2; essai++) {
    const u = await adresse(id, taille);
    if (!u) return null;
    const r = await fetch(u).catch(() => null);
    if (r?.ok) return r.blob();
    oublier(id, taille);
  }
  return null;
}
// Images de la grille déjà chargées sans erreur (préchargement ou affichage) : affichables d'emblée.
const chargees = new Set();
export const chargee = (u) => chargees.has(u);
export const noterChargee = (u) => { if (chargees.size > 20000) chargees.clear(); chargees.add(u); };

// Adresse de la grande image déjà connue (préchargée), sans rien demander.
export const adresseConnue = (id, taille = "c1600x1600") => grandes.get(id + "|" + taille) || null;

// Les adresses OneDrive expirent : celles de plus de 7 jours sont oubliées (avant le 2026-12-08 : toutes les grandes au
// bout d'une heure ; une adresse périmée plus tôt est repérée au chargement et remplacée).
setInterval(() => {
  const limite = Date.now() - DUREE_GARDE;
  for (const [k, t] of datesGrandes) if (t < limite) { grandes.delete(k); datesGrandes.delete(k); aSauver = true; }
  for (const [k, t] of dates) if (t < limite) { urls.delete(k); dates.delete(k); aSauver = true; }
}, 60 * 60 * 1000);

// ------------------------------------------------------------------ préchargement des vignettes de la grille
// Demande du 2026-11-29 (au téléphone « je n'arrive pas à voir certaines photos ») : précharger les vignettes
// en commençant par le haut (les plus récentes), puis de plus en plus vieilles. Quand rien d'autre n'est demandé :
//  1. quelques écrans sous l'endroit où l'on regarde (FENETRE vignettes), pour que le défilement trouve tout prêt ;
//  2. en Wi-Fi seulement, depuis le haut de la grille vers le bas, jusqu'à MAX_FOND vignettes par séance.
// En données mobiles : seulement l'étape 1. Rien quand l'appli est en arrière-plan. Les images téléchargées restent
// dans le cache du navigateur (OneDrive les déclare valables 30 jours) ; leur adresse est gardée ici une heure (au-delà,
// OneDrive donne une nouvelle adresse et l'image est retéléchargée). Aucune copie dans le stockage de l'appli : les
// serveurs d'images de OneDrive ne le permettent pas (pas d'accès « CORS », vérifié le 2026-11-29).
const FENETRE = 150, MAX_FOND = 4000, IMAGES_A_LA_FOIS = 4;
let fondIds = [], fondDebut = 0, fondPos = 0, fondPause = null, fondFaits = 0;
const fondVus = new Set();   // vignettes déjà préchargées pendant cette séance (jamais deux fois)
// batterie faible et pas en charge : préchargement réduit comme en données mobiles (2026-11-30)
let batterieFaible = false;
navigator.getBattery?.().then((b) => {
  const maj = () => { batterieFaible = !b.charging && b.level < 0.2; };
  maj(); b.addEventListener("levelchange", maj); b.addEventListener("chargingchange", maj);
}).catch(() => {});
const mobile = () => navigator.connection?.type === "cellular" || !!navigator.connection?.saveData || batterieFaible;

// photos : toute la grille, de haut en bas (objets avec .id) ; debut : indice de la première vignette visible.
// Appelée à chaque défilement : le préchargement reprend 0,3 s après le dernier mouvement.
export function prechargerGrille(photos, debut = 0) {
  fondIds = photos; fondDebut = Math.max(0, debut); fondPos = 0;
  clearTimeout(fondPause);
  fondPause = setTimeout(etapeFond, 300);
}
export const etatGrille = () => ({ prechargees: fondFaits, total: fondIds.length });

// Ordre : la fenêtre sous l'endroit regardé, puis (Wi-Fi) tout depuis le haut.
// Rend les clés dont l'adresse est à demander ; .connues : [id, adresse] déjà connues (gardées d'une ouverture
// précédente) dont l'image n'a pas encore été chargée pendant cette séance, à charger (et vérifier) directement.
export function suivantes(n) {
  const cles = [], connues = [];
  const nFen = Math.max(0, Math.min(fondIds.length, fondDebut + FENETRE) - fondDebut);
  const total = nFen + (mobile() ? 0 : fondIds.length);
  while (cles.length + connues.length < n && fondPos < total) {
    const dansFenetre = fondPos < nFen;
    if (!dansFenetre && fondFaits >= MAX_FOND) break;   // plafond de la séance (la fenêtre n'y est pas soumise)
    const id = fondIds[dansFenetre ? fondDebut + fondPos : fondPos - nFen]?.id;
    fondPos++;
    if (id === undefined || fondVus.has(id)) continue;
    const c = cleDe(id);
    fondVus.add(id);   // retirée si la demande échoue (retentée plus tard)
    const u = urls.get(c);
    if (u) { if (!chargees.has(u)) connues.push([id, u]); continue; }
    if (attente.has(c)) continue;
    cles.push(c);
  }
  cles.connues = connues;
  return cles;
}

function chargerImage([id, u]) {
  return new Promise((ok) => {
    const img = new Image();
    img.referrerPolicy = "no-referrer";
    const fin = (bon) => {
      clearTimeout(t); img.onload = img.onerror = null;
      if (bon === true) noterChargee(u);
      else if (bon === false) { oublier(id); fondVus.delete(id); }   // image en échec : nouvelle adresse plus tard
      ok();
    };
    const t = setTimeout(fin, 20000);
    img.onload = () => fin(true);
    img.onerror = () => fin(false);
    img.src = u;
  });
}

// Un paquet à la fois, avec une pause entre deux (2026-12-08). Avant : 3 paquets de 20 à la fois en Wi-Fi, soit jusqu'à
// 4 000 demandes à OneDrive en quelques minutes à chaque ouverture ; ajoutées à la visionneuse et aux noms donnés,
// OneDrive répondait « trop de demandes » et faisait attendre toute l'appli (au PC, de 12 h 53 à 13 h 05). Le
// préchargement passe après tout le reste : il s'arrête 2 minutes après chaque « trop de demandes ».
const FOND_ACTIFS = 1, FOND_ECART = 1500, FOND_REPOS_SURCHARGE = 120000;
const dormir = (ms) => new Promise((ok) => setTimeout(ok, ms));
const surchargeRecente = () => Date.now() - (G.derniereSurcharge?.() || 0) < FOND_REPOS_SURCHARGE;
let fondActifs = 0;
// Pas de préchargement avant que le premier écran soit affiché (2026-12-01) : app.js donne le feu vert.
let feuVert = false;
export function autoriserFond() { feuVert = true; if (fondIds.length) etapeFond(); }
// Pause demandée par l'application (vidéo en lecture, 2026-12-04) : le préchargement attend, la vidéo a tout le réseau.
let enPause = () => false;
export function definirPause(f) { enPause = f; }
function etapeFond() {
  clearTimeout(fondPause);
  if (!feuVert) return;
  while (fondActifs < FOND_ACTIFS) { fondActifs++; ouvrier().finally(() => { fondActifs--; }); }
}
async function ouvrier() {
  for (;;) {
    // les vignettes visibles d'abord ; rien en arrière-plan
    while (file.length || actifs || document.visibilityState !== "visible" || enPause() || surchargeRecente()) {
      if (document.visibilityState !== "visible") return;   // reprise au retour au premier plan
      await dormir(1000);
    }
    const cles = suivantes(20);
    if (!cles.length && !cles.connues.length) return;
    let pause = 0;
    try {
      const reps = cles.length ? await lot(cles.map((c) => { const [t, id] = c.split("|"); return `/me/drive/items/${id}/thumbnails?select=${t}`; })) : [];
      const adresses = [...cles.connues];
      reps.forEach((r, k) => {
        const t = cles[k].split("|")[0], id = cles[k].slice(t.length + 1);
        const u = r ? r.value?.[0]?.[t]?.url || "" : null;
        if (u === null) { fondVus.delete(id); return; }   // échec : retentée plus tard
        if (u && !urls.has(cles[k])) { urls.set(cles[k], u); dates.set(cles[k], Date.now()); aSauver = true; }
        if (u) adresses.push([id, urls.get(cles[k])]);
      });
      for (let i = 0; i < adresses.length; i += IMAGES_A_LA_FOIS) await Promise.all(adresses.slice(i, i + IMAGES_A_LA_FOIS).map(chargerImage));
      fondFaits += adresses.length;
      if (reps.length && reps.every((r) => r === null)) pause = 30000;   // hors ligne ou OneDrive surchargé : on attend
    } catch { pause = 30000; }
    if (pause) { fondPos = 0; await dormir(pause); }   // les échecs sont repris depuis le début de l'ordre
    else if (cles.length) await dormir(FOND_ECART);   // écart entre deux demandes à OneDrive (pas pour les adresses déjà connues)
  }
}
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible" && fondIds.length) etapeFond(); });
