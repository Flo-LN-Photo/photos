// Données de l'outil : base exportée du catalogue (dossier d'application OneDrive), mise à jour par « delta »,
// réglages des filtres. Copie locale dans IndexedDB pour démarrer vite et hors ligne.
import { graph, lireJsonAppli } from "./graph.js";
import * as cache from "./stockage.js";
import { chargerLieux } from "./lieux.js";

const REGLAGES_DEFAUT = {
  telephones: {},            // { "Prénom": ["motif du modèle d'appareil", …] }
  foyer: [],                 // noms des personnes du foyer (règle des photos « à part »)
  dossiers_ac: [],           // dossiers dont les photos sans personne du foyer sont « à part »
  libelle_ac: "Photos à part",
  description_ac: "Photos des dossiers choisis dans les réglages, sans personne du foyer.",
  evenements_niveau2: [],    // dossiers dont les sous-dossiers sont des événements
  whatsapp: "(^|[^0-9A-Za-z])(IMG|VID)-\\d{8}-WA\\d+|^WhatsApp (Image|Video|Vidéo) ",
};

export const etat = {
  version: null, racine: null, delta: null,
  photos: [],                // objets photo, triés du plus récent au plus ancien
  parId: new Map(),
  dossiers: new Map(),       // id dossier -> [nom, id parent]
  visages: new Map(),        // contenu -> [visage]
  noms: [], speciaux: new Set(),
  docs: new Map(),           // id OneDrive -> "document" ou "capture" (filtre « Administratif »)
  reglages: { ...REGLAGES_DEFAUT },
  majLe: null,
};

// ------------------------------------------------------------------ chemins des dossiers
const memoChemin = new Map();
export function cheminDossier(id) {
  if (memoChemin.has(id)) return memoChemin.get(id);
  const d = etat.dossiers.get(id);
  const c = !d ? "?" : (!d[1] || id === etat.racine) ? d[0] : cheminDossier(d[1]) + "/" + d[0];
  memoChemin.set(id, c);
  return c;
}

// Dossier de quarantaine des doublons (tri du PC) : ses photos sont masquées par défaut.
export const enQuarantaine = (chemin) => /^Images\/_Quarantaine doublons(?=\/|$)/i.test(chemin);

// ------------------------------------------------------------------ construction en mémoire
function photoDepuisBase(p, dossierIds, appareils) {
  return { id: p[0], dos: dossierIds[p[1]], nom: p[2], date: p[3] || "", dsrc: p[4], app: p[5] >= 0 ? appareils[p[5]] : null,
    lat: p[6], lon: p[7], w: p[8], h: p[9], ty: p[10], taille: p[11], c: p[12], q: !!p[13],
    // dans le catalogue TriPhotos (visages déjà traités) ; une base sans cette colonne est considérée entièrement traitée
    cat: p[14] === undefined ? true : !!p[14] };
}

function photoDepuisOneDrive(it) {
  const ph = it.photo || {}, loc = it.location || {}, im = it.image || it.video || {};
  let date = (ph.takenDateTime || "").slice(0, 19), dsrc = "o";
  if (!date) {
    const m = it.name.match(/(?<!\d)((?:19|20)\d\d)[-_.]?(0[1-9]|1[0-2])[-_.]?(0[1-9]|[12]\d|3[01])(?:[-_. ]?([01]\d|2[0-3])[-_.h]?([0-5]\d)[-_.m]?([0-5]\d))?(?!\d)/);
    if (m) { date = `${m[1]}-${m[2]}-${m[3]}T${m[4] || "12"}:${m[5] || "00"}:${m[6] || "00"}`; dsrc = "n"; }
    else { date = (it.fileSystemInfo?.lastModifiedDateTime || it.createdDateTime || "").slice(0, 19); dsrc = "f"; }
  }
  const app = [ph.cameraMake, ph.cameraModel].filter(Boolean).join(" ") || null;
  const ty = it.video || (it.file?.mimeType || "").startsWith("video/") ? "v" : "i";
  return { id: it.id, dos: it.parentReference?.id, nom: it.name, date, dsrc, app, lat: loc.latitude ?? null, lon: loc.longitude ?? null,
    w: im.width, h: im.height, ty, taille: it.size, c: -1, q: false, cat: false };
}

// Date servant au tri, aux mois et aux filtres : vide si elle n'est pas fiable (date du fichier, c'est-à-dire
// souvent celle de la copie sur OneDrive, ou date dans le futur : horloge d'appareil mal réglée).
// La date d'origine reste affichée dans la visionneuse.
function dateDeTri(p, limite) {
  return p.dsrc === "f" || !p.date || p.date > limite ? "" : p.date;
}

// Date et lieu tirés des NOMS des dossiers et des fichiers (2026-12-02, scripts\infos_noms.py → infos/infos.json.gz) :
// seulement là où il manque quelque chose (photo sans date fiable, photo sans GPS) ; toujours dits « d'après le nom ».
// { lieux: [[nom, pays, lat, lon]], dossiers: {chemin: [date, n° lieu]}, fichiers: {id: [date, n° lieu]} } ; un dossier
// absent de la liste (créé depuis) prend l'info de son plus proche parent connu.
let infos = null;
function infoDe(p) {
  const f = infos.fichiers[p.id];
  let ch = cheminDossier(p.dos), d = null;
  while (ch && !(d = infos.dossiers[ch])) { const i = ch.lastIndexOf("/"); ch = i > 0 ? ch.slice(0, i) : ""; }
  // ce que le fichier ne dit pas vient du dossier
  return { date: f?.[0] || d?.[0] || "", lieu: f && f[1] >= 0 ? f[1] : d ? d[1] : -1 };
}
// "2006" -> milieu de l'année ; "2006-08" -> milieu du mois (tri et filtres) ; la précision reste dans p.dNom
const dateComplete = (d) => (d.length === 4 ? `${d}-07-01T12:00:00` : d.length === 7 ? `${d}-15T12:00:00` : `${d}T12:00:00`);
function appliquerInfosPhoto(p) {
  const i = infoDe(p);
  if (i.date && (p.dsrc === "f" || p.dsrc === "r")) { p.dNom = i.date; p.dt = dateComplete(i.date); }
  if ((p.lat == null || (p.lat === 0 && p.lon === 0)) && i.lieu >= 0) p.lieuNom = infos.lieux[i.lieu];
}
export async function chargerInfos() {
  try { infos = (await lireJsonAppli("infos/infos.json.gz", { gz: true })).donnees; }
  catch (e) { if (e.status !== 404) console.warn("infos des noms", e); return false; }
  if (etat._brut) construire(etat._brut);
  return true;
}

function construire(brut) {
  const { base, vis, dos, ajouts, supprimes } = brut;
  const limite = new Date(Date.now() + 2 * 86400e3).toISOString().slice(0, 19);
  etat.version = base.version; etat.cree = base.cree; etat.racine = base.racine; etat.delta = brut.delta || base.delta;
  etat.dossiers = new Map(Object.entries(dos.dossiers));
  for (const [id, d] of Object.entries(brut.dossiersMaj || {})) d ? etat.dossiers.set(id, d) : etat.dossiers.delete(id);
  memoChemin.clear();
  const dossierIds = base.dossiers.map((d) => d[1]);
  const sup = new Set(supprimes || []);
  const parId = new Map();
  for (const p of base.photos) if (!sup.has(p[0])) parId.set(p[0], photoDepuisBase(p, dossierIds, base.appareils));
  for (const it of Object.values(ajouts || {})) {
    if (sup.has(it.id)) continue;
    const ancien = parId.get(it.id);
    const n = photoDepuisOneDrive(it);
    // photo arrivée depuis l'export sans aucune date (ni prise de vue, ni nom) : la date de son fichier sert au tri
    // (« r ») pour qu'elle apparaisse avec les récentes et non tout en bas de la grille (2026-11-30)
    if (!ancien && n.dsrc === "f") n.dsrc = "r";
    if (ancien) { n.c = ancien.c; n.cat = ancien.cat; if (ancien.dsrc === "e") { n.date = ancien.date; n.dsrc = "e"; } n.app ||= ancien.app; n.lat ??= ancien.lat; n.lon ??= ancien.lon; }
    parId.set(it.id, n);
  }
  etat.parId = parId;
  for (const p of parId.values()) {
    p.dt = dateDeTri(p, limite);
    // quarantaine des doublons d'après le dossier actuel (une photo déplacée depuis l'export change d'état)
    const ch = cheminDossier(p.dos);
    if (!ch.startsWith("?")) p.q = enQuarantaine(ch);
    if (infos && !p.q) appliquerInfosPhoto(p);
  }
  // du plus récent au plus ancien ; les dates inconnues à la fin
  etat.photos = [...parId.values()].sort((a, b) => (a.dt === b.dt ? (a.nom < b.nom ? -1 : 1) : !a.dt ? 1 : !b.dt ? -1 : a.dt < b.dt ? 1 : -1));
  etat.noms = vis.noms;
  etat.speciaux = new Set(vis.speciaux);
  etat.naissances = vis.naissances || {};
  const V = new Map();
  for (const [k, v] of vis.visages.entries()) {
    const f = { id: v[0], k, c: v[1], b: [v[2], v[3], v[4], v[5]], nom: v[17] >= 0 ? vis.noms[v[17]] : null, manuel: v[18], valide: v[19],
      auto: v[20] >= 0 ? vis.noms[v[20]] : null, proba: v[21], niveau: v[22], doublon: v[23] };
    if (!V.has(f.c)) V.set(f.c, []);
    V.get(f.c).push(f);
  }
  etat.visages = V;
  etat.docs = new Map();
  for (const classe of ["document", "capture"]) for (const id of brut.docs?.[classe] || []) etat.docs.set(id, classe);
  etat.majLe = brut.majLe || base.cree;
  etat._brut = brut;
  for (const f of apresConstruction) f();
}
// à rappeler après chaque reconstruction (journaux de reconnaissance des nouvelles photos)
export const apresConstruction = [];

// ------------------------------------------------------------------ copie locale (IndexedDB)
// En deux parties (audit I11, 2026-11-29) : « base » (base, visages, dossiers, classement des documents : plusieurs
// dizaines de Mo, écrite une fois par export) et « suivi » (changements reçus depuis, jeton delta, suppressions : petit,
// réécrit à chaque synchronisation ou suppression). Le suivi porte la date de sa base : un suivi d'une autre base est ignoré.
const SUIVI = ["ajouts", "supprimes", "dossiersMaj", "delta", "majLe"];
// Éléments reçus de OneDrive : seulement les champs utilisés (2026-11-30). Avec les noms inscrits dans 15 000 photos,
// le « suivi » d'un téléphone gardait 15 000 éléments complets (plusieurs dizaines de Mo), réécrits à chaque
// synchronisation, donc chaque minute depuis la version 30a : très lent au téléphone.
function compacter(it) {
  const ph = it.photo, loc = it.location, im = it.image || it.video;
  return { id: it.id, name: it.name, size: it.size, file: it.file ? { mimeType: it.file.mimeType } : undefined,
    parentReference: { id: it.parentReference?.id },
    photo: ph ? { takenDateTime: ph.takenDateTime, cameraMake: ph.cameraMake, cameraModel: ph.cameraModel } : undefined,
    location: loc ? { latitude: loc.latitude, longitude: loc.longitude } : undefined,
    [it.video ? "video" : "image"]: im ? { width: im.width, height: im.height } : (it.image ? {} : undefined),
    fileSystemInfo: it.fileSystemInfo ? { lastModifiedDateTime: it.fileSystemInfo.lastModifiedDateTime } : undefined,
    createdDateTime: it.createdDateTime };
}
async function lireCopie() {
  const b = await cache.lire("base");
  if (b) {
    const s = await cache.lire("suivi");
    const suivi = s && s.baseCree === b.base.cree ? s : { ajouts: {}, supprimes: [], dossiersMaj: {}, delta: b.base.delta, majLe: b.base.cree };
    // repère de synchronisation plus récent écrit seul (synchronisation sans changement) : il remplace celui du suivi
    const j = await cache.lire("jeton");
    if (j && j.baseCree === b.base.cree && j.majLe >= suivi.majLe) { suivi.delta = j.delta; suivi.majLe = j.majLe; }
    const brut = { ...b, ...Object.fromEntries(SUIVI.map((k) => [k, suivi[k]])) };
    // copie d'avant la version 30d : éléments complets, allégés une fois
    if (brut.ajouts && !s?.compacte) {
      for (const [id, it] of Object.entries(brut.ajouts)) brut.ajouts[id] = compacter(it);
      ecrireCopie(brut).catch(() => {});
    }
    return brut;
  }
  const ancien = await cache.lire("brut");   // copie d'avant le 2026-11-29, en un seul bloc : séparée une fois
  if (ancien) { await ecrireCopie(ancien, true); await cache.ecrire("brut", null); }
  return ancien || null;
}
async function ecrireCopie(brut, aussiBase = false) {
  if (aussiBase) await cache.ecrire("base", { base: brut.base, vis: brut.vis, dos: brut.dos, docs: brut.docs, docsCree: brut.docsCree });
  await cache.ecrire("suivi", { baseCree: brut.base.cree, compacte: true, ...Object.fromEntries(SUIVI.map((k) => [k, brut[k]])) });
  await ecrireJeton(brut);
}
const ecrireJeton = (brut) => cache.ecrire("jeton", { baseCree: brut.base.cree, delta: brut.delta, majLe: brut.majLe });

// ------------------------------------------------------------------ chargement
// Démarrage avec une copie locale (2026-11-30, comme Google Photos) : la grille s'affiche tout de suite avec ce que
// l'appareil a déjà ; la nouvelle base éventuelle, le classement et les réglages sont vérifiés ensuite (verification,
// promesse rendue vraie si quelque chose a changé). Avant, l'appli attendait OneDrive (environ 1 s) avant d'afficher.
export let verification = Promise.resolve(false);
export let lieuxPrets = Promise.resolve();
export async function charger(progres = () => {}) {
  // liste des localités (fichier public de l'application, mis en cache) : en parallèle, facultative
  const lieux = chargerLieux().catch((e) => console.warn("noms de lieux indisponibles", e));
  let brut = await lireCopie();
  if (brut) {
    construire(brut);
    etat.reglages = { ...REGLAGES_DEFAUT, ...((await cache.lire("reglages")) || {}) };
    lieuxPrets = lieux;
    verification = verifier(brut).catch((e) => { console.warn("vérification des données", e); return false; });
    return etat;
  }
  let actuelle = null;
  try { actuelle = (await lireJsonAppli("base/actuelle.json")).donnees; } catch (e) {
    // sans copie locale, impossible d'afficher quoi que ce soit ; avec une copie locale, on continue hors ligne
    if (!brut) {
      throw e.status === 404
        ? Object.assign(new Error("Les données de l'outil ne sont pas encore dans OneDrive."), { type: "donnees-absentes" })
        : e;
    }
  }
  if (!brut || (actuelle && actuelle.version !== brut.base.version) || (actuelle && actuelle.cree !== brut.base.cree)) {
    try {
      brut = await telechargerBase(actuelle.version, progres);
    } catch (e) {
      // export en cours d'envoi (fichiers d'exports différents) ou coupure : on garde la copie locale si elle existe
      if (!brut) throw e;
      console.warn("nouvelle base indisponible pour le moment, copie locale gardée", e);
    }
  }
  // classement « administratif » (fichier facultatif, mis à jour indépendamment de la base)
  if (actuelle?.documents && brut.docsCree !== actuelle.documents) {
    try {
      progres("Téléchargement du classement des documents…");
      brut.docs = (await lireJsonAppli(`base/${brut.base.version}/documents.json.gz`, { gz: true })).donnees;
      brut.docsCree = actuelle.documents;
      await ecrireCopie(brut, true);
    } catch (e) { console.warn("classement des documents indisponible", e); }
  }
  construire(brut);
  await chargerReglages();
  await lieux;
  return etat;
}

// Après un démarrage sur la copie locale : nouvelle base, classement des documents, réglages. Vrai si l'affichage
// doit être refait. Hors ligne : rien (la copie locale reste).
async function verifier(brut) {
  let actuelle;
  try { actuelle = (await lireJsonAppli("base/actuelle.json")).donnees; } catch { return false; }
  let change = false;
  if (actuelle.version !== brut.base.version || actuelle.cree !== brut.base.cree) {
    try {
      brut = await telechargerBase(actuelle.version); change = true;
      // photos mises à la corbeille pendant le téléchargement : elles ne reviennent pas (audit S2 du 2026-12-02)
      if (supprimeesSeance.size) { brut.supprimes = [...new Set([...brut.supprimes, ...supprimeesSeance])]; await ecrireCopie(brut); }
    }
    catch (e) { console.warn("nouvelle base indisponible pour le moment, copie locale gardée", e); }
  }
  if (actuelle.documents && brut.docsCree !== actuelle.documents) {
    try {
      brut.docs = (await lireJsonAppli(`base/${brut.base.version}/documents.json.gz`, { gz: true })).donnees;
      brut.docsCree = actuelle.documents;
      await ecrireCopie(brut, true);
      change = true;
    } catch (e) { console.warn("classement des documents indisponible", e); }
  }
  if (change) construire(brut);
  const avant = JSON.stringify(etat.reglages);
  await chargerReglages();
  return change || JSON.stringify(etat.reglages) !== avant;
}

export async function telechargerBase(version, progres = () => {}) {
  progres("Téléchargement de la liste des photos…");
  const base = (await lireJsonAppli(`base/${version}/photos.json.gz`, { gz: true })).donnees;
  progres("Téléchargement des visages…");
  const vis = (await lireJsonAppli(`base/${version}/visages.json.gz`, { gz: true })).donnees;
  const dos = (await lireJsonAppli(`base/${version}/dossiers.json.gz`, { gz: true })).donnees;
  // les trois fichiers doivent venir du même export (sinon des noms s'afficheraient sur de mauvaises photos)
  if (base.version !== version || vis.version !== version || dos.version !== version || vis.cree !== base.cree || (dos.cree && dos.cree !== base.cree)) {
    throw Object.assign(new Error("Les données de l'outil sont en cours de mise à jour dans OneDrive. Réessayez dans quelques minutes."),
      { type: "donnees-en-cours" });
  }
  const brut = { base, vis, dos, ajouts: {}, supprimes: [], dossiersMaj: {}, delta: base.delta, majLe: base.cree };
  progres("Enregistrement sur l'appareil…");
  await ecrireCopie(brut, true);
  return brut;
}

export async function chargerReglages() {
  try {
    const r = await lireJsonAppli("reglages.json");
    etat.reglages = { ...REGLAGES_DEFAUT, ...r.donnees };
    etat.reglagesETag = r.eTag;
    await cache.ecrire("reglages", etat.reglages);
  } catch {
    etat.reglages = { ...REGLAGES_DEFAUT, ...((await cache.lire("reglages")) || {}) };
  }
}

// ------------------------------------------------------------------ photos mises à la corbeille depuis l'outil
// Retirées tout de suite de l'affichage (les autres appareils l'apprendront par le suivi des changements) ;
// « Annuler » les remet après leur restauration dans OneDrive.
const supprimeesSeance = new Set();   // mises à la corbeille depuis l'ouverture (voir verifier)
export async function retirer(ids) {
  const b = etat._brut;
  for (const id of ids) supprimeesSeance.add(id);
  b.supprimes = [...new Set([...b.supprimes, ...ids])];
  await ecrireCopie(b);
  construire(b);
}
export async function remettre(ids) {
  const b = etat._brut;
  const r = new Set(ids);
  for (const id of ids) supprimeesSeance.delete(id);
  b.supprimes = b.supprimes.filter((id) => !r.has(id));
  await ecrireCopie(b);
  construire(b);
}

// ------------------------------------------------------------------ synchronisation (delta)
const CHAMPS = "id,name,size,file,folder,photo,location,image,video,parentReference,deleted,fileSystemInfo,createdDateTime";

let nbDossiersMajEcrits = -1;   // dossiers vus par le suivi écrit (un dossier revu sans changement reste à écrire une fois)
// Bilan de la dernière synchronisation : nouvelles photos ou vidéos (jamais vues sur cet appareil).
let bilan = { nouvelles: 0 };
export const derniereSynchroInfo = () => bilan;

export async function synchroniser(progres = () => {}) {
  const brut = etat._brut;
  let url = brut.delta, n = 0, pages = 0, complet = false, nouvelles = 0, dossierChange = false;
  const modifiees = [];
  bilan = { nouvelles: 0, modifiees };
  const vus = new Set();
  // photos retirées : un élément qui revient (restauré depuis la corbeille, remis dans Images) en ressort.
  // Les changements décidés ici sont notés à part et appliqués à la fin sur l'état du moment : une suppression ou une
  // restauration faite depuis l'appareil pendant la synchronisation n'est pas écrasée.
  const sup = new Set(brut.supprimes), ajoutesSup = new Set(), retiresSup = new Set();
  for (;;) {
    let r;
    try { r = await graph(url); }
    catch (e) {
      if (e.status === 410 && !complet) {   // jeton delta expiré : nouvelle énumération complète
        complet = true; url = `/me/drive/items/${etat.racine}/delta?$select=${CHAMPS}`; vus.clear(); continue;
      }
      throw e;
    }
    for (const it of r.value || []) {
      vus.add(it.id);
      if (it.deleted) {
        if (brut.ajouts[it.id]) delete brut.ajouts[it.id];
        if (etat.dossiers.has(it.id)) brut.dossiersMaj[it.id] = null;
        else { sup.add(it.id); ajoutesSup.add(it.id); retiresSup.delete(it.id); }
        n++;
      } else if (it.folder) {
        const d = [it.name, it.parentReference?.id], avant = etat.dossiers.get(it.id);
        if (it.id !== etat.racine) {
          if (!avant || avant[0] !== d[0] || avant[1] !== d[1]) dossierChange = true;
          brut.dossiersMaj[it.id] = d;
        }
      } else if (it.file) {
        const mime = it.file.mimeType || "";
        if (!(it.image || it.video || it.photo || mime.startsWith("image/") || mime.startsWith("video/"))) continue;
        const revenu = sup.delete(it.id);
        if (revenu) { retiresSup.add(it.id); ajoutesSup.delete(it.id); }
        const connu = etat.parId.get(it.id);
        // un élément connu revient dans le delta s'il a changé (déplacé, renommé, modifié) ou s'il a été restauré ;
        // pour une photo récente, aussi quand OneDrive a fini de lire ses informations (date de prise de vue, lieu),
        // souvent quelques minutes après son arrivée (2026-11-30)
        const infosArrivees = connu && !connu.cat && ((it.photo?.takenDateTime && connu.dsrc !== "o") || (it.location && connu.lat == null));
        if (revenu || !connu || infosArrivees || connu.dos !== it.parentReference?.id || connu.nom !== it.name || connu.taille !== it.size) {
          if (!connu && !brut.ajouts[it.id]) nouvelles++;
          if (connu && connu.taille !== it.size) modifiees.push(it.id);   // contenu changé (photo tournée…) : aperçus à redemander
          brut.ajouts[it.id] = compacter(it);
          n++;
        }
      }
    }
    pages++;
    if (pages % 10 === 0) progres(`Synchronisation… ${pages} pages`);
    if (r["@odata.nextLink"]) url = r["@odata.nextLink"];
    else { brut.delta = r["@odata.deltaLink"]; break; }
  }
  if (complet) {  // ce qui n'a pas été revu n'existe plus
    for (const id of etat.parId.keys()) if (!vus.has(id)) ajoutesSup.add(id);
  }
  const final = new Set(brut.supprimes);   // état actuel (l'appareil a pu supprimer ou restaurer pendant ce temps)
  for (const id of ajoutesSup) final.add(id);
  for (const id of retiresSup) final.delete(id);
  const supChange = final.size !== brut.supprimes.length || brut.supprimes.some((id) => !final.has(id));
  brut.supprimes = [...final];
  brut.majLe = new Date().toISOString().slice(0, 19);
  etat.majLe = brut.majLe;
  // rien de nouveau (cas de la synchronisation de chaque minute) : seul le repère est écrit (quelques octets), et
  // pas de reconstruction des 100 000 photos
  const change = n || complet || supChange || dossierChange || Object.keys(brut.dossiersMaj).length !== nbDossiersMajEcrits;
  if (change) { await ecrireCopie(brut); nbDossiersMajEcrits = Object.keys(brut.dossiersMaj).length; }
  else await ecrireJeton(brut);
  if (n || complet || supChange || dossierChange) construire(brut);
  bilan = { nouvelles, modifiees };
  return n;
}
