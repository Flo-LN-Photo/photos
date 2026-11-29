// Onglet « Musique » (2026-11-29) : les morceaux de OneDrive, sans aucun service de musique en ligne.
//  - Index préparé sur le PC (scripts/musique.py, musique/index.json.gz : étiquettes lues sur le PC), plus les
//    fichiers ajoutés depuis dans le dossier Musique de OneDrive (lus à l'ouverture de l'onglet, titre tiré du nom).
//  - Collections (nommées par l'index du PC, plus « Ma musique »), albums (dossiers), recherche ; lecture aléatoire, répétition d'un
//    titre ou de tout, file d'attente ; la lecture continue en changeant d'onglet et écran verrouillé, avec les
//    commandes de l'écran de verrouillage (Media Session).
//  - Listes de lecture enregistrées dans OneDrive : chaque appareil écrit son fichier (musique/listes/<appareil>.json),
//    la version la plus récente d'une liste l'emporte ; les mêmes listes sur tous les appareils.
//  - Hors ligne : une collection ou une liste « gardée sur cet appareil » (Cache Storage « pf-musique-v1 »), avec la
//    place utilisée et une limite réglable ; effacé à la déconnexion.
import { graph, adresseFichier, ecrireFichierAppli, lireFichierAppli } from "./graph.js";
import * as stock from "./stockage.js";
import { $, el, nf, pluriel, simple, taille, extension, appareil } from "./outils.js";
import { noter } from "./activite.js";

const CACHE = "pf-musique-v1";
const ID = appareil();
const CLE_FILE = "pf.musiqueFile", CLE_GARDES = "pf.musiqueGardes", CLE_LIMITE = "pf.musiqueLimite";
const LIMITE_DEFAUT = 2e9;
const cleLocale = (id) => `https://musique.invalid/${encodeURIComponent(id)}`;   // clé de cache, jamais appelée
const MIME = { mp3: "audio/mpeg", m4a: "audio/mp4", aac: "audio/aac", ogg: "audio/ogg", opus: "audio/ogg", wav: "audio/wav", flac: "audio/flac" };
// WMA : indexé par le PC pour être signalé, mais ni Chrome ni Android ne le lisent (jamais lu, jamais copié hors ligne)
export const lisible = (m) => !!m && Object.hasOwn(MIME, m.ext);
const lireLS = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } };
const ecrireLS = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* rien */ } };
const duree = (s) => (s ? `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}` : "");

let message = () => {}, messageErreur = (e) => String(e), estOuvert = () => false, ouvrirOnglet = () => {};
export function installer(o) {
  ({ message, messageErreur, estOuvert, ouvrirOnglet } = o);
  // copie de l'appareil : le mini-lecteur retrouve la file d'attente dès l'ouverture de l'application
  stock.lire("musique").then((c) => { if (c?.index && !pret) { appliquerIndex(c.index, c.ajouts || []); majMini(); } }).catch(() => {});
}

// ------------------------------------------------------------------ bibliothèque
let morceaux = [], parId = new Map(), pret = false, chargement = null, erreurIndex = null, verifie = 0;

export function appliquerIndex(j, ajouts = []) {
  morceaux = j.morceaux.map(([id, titre, artiste, album, piste, annee, chemin, octets, ext, collection, d]) =>
    ({ id, titre, artiste, album, piste, annee, chemin, octets, ext, collection, duree: d }));
  const connus = new Set(morceaux.map((m) => m.id));
  for (const a of ajouts) if (!connus.has(a.id)) morceaux.push(a);
  parId = new Map(morceaux.map((m) => [m.id, m]));
  pret = true;
}
export const collections = () => {
  const c = new Map();
  for (const m of morceaux) c.set(m.collection, (c.get(m.collection) || 0) + 1);
  return [...c].sort((a, b) => b[1] - a[1]);
};
// albums par nom, « sans album » en dernier ; dans un album : piste, puis artiste, puis titre
const ordreAlbum = (a, b) => (a.album === b.album ? (a.piste - b.piste) || (a.artiste || "").localeCompare(b.artiste || "", "fr") || a.titre.localeCompare(b.titre, "fr")
  : !a.album ? 1 : !b.album ? -1 : a.album.localeCompare(b.album, "fr"));
const deCollection = (c) => morceaux.filter((m) => m.collection === c).sort(ordreAlbum);

// Fichiers du dossier Musique de OneDrive absents de l'index (ajoutés depuis) : titre d'après le nom du fichier.
async function ajoutsMusique() {
  const dossiers = new Map(), ajouts = [];
  let url = "/me/drive/special/music/delta?select=id,name,size,file,folder,parentReference,deleted";
  try {
    while (url) {
      const r = await graph(url);
      for (const it of r.value || []) {
        if (it.deleted) continue;
        if (it.folder) dossiers.set(it.id, it.name);
        else if (it.file && /\.(mp3|m4a|aac|ogg|opus|wav|flac)$/i.test(it.name)) ajouts.push(it);
      }
      url = r["@odata.nextLink"];
    }
  } catch (e) { if (e.status !== 404) console.warn("dossier Musique illisible", e); return []; }
  return ajouts.map((it) => ({ id: it.id, titre: it.name.replace(/\.[^.]+$/, "").replace(/_/g, " "), artiste: "",
    album: dossiers.get(it.parentReference?.id) || "Musique", piste: 0, annee: 0, chemin: "", octets: it.size || 0,
    ext: extension(it.name), collection: "Ma musique", duree: 0 }));
}

async function chargerTout() {
  if (!pret) {
    const c = await stock.lire("musique");
    if (c?.index) appliquerIndex(c.index, c.ajouts || []);
  }
  if (!Object.keys(fichiersListes).length) {
    const l = await stock.lire("musique-listes");
    if (l) { fichiersListes = l.fichiers || {}; fusionner(); }
  }
  if (pret && Date.now() - verifie < 10 * 60e3) return;
  try {
    const { reponse } = await lireFichierAppli("musique/index.json.gz");
    const j = JSON.parse(await new Response(reponse.body.pipeThrough(new DecompressionStream("gzip"))).text());
    const ajouts = await ajoutsMusique();
    appliquerIndex(j, ajouts);
    verifie = Date.now();
    await stock.ecrire("musique", { index: j, ajouts });
  } catch (e) {
    if (!pret) throw e.status === 404 ? new Error("L'index de la musique n'est pas encore dans OneDrive : il se prépare sur le PC (scripts/musique.py).") : e;
    console.warn("musique : copie de l'appareil gardée", e);
  }
  await chargerListes().catch((e) => console.warn("listes de lecture : copie de l'appareil gardée", e));
  if (aEcrire) planifierEcriture();
}

// ------------------------------------------------------------------ listes de lecture (OneDrive, un fichier par appareil)
let fichiersListes = {};   // nom de fichier -> contenu
let eTagMien = null, listes = new Map(), ecriture = null, aEcrire = false;
const MON_FICHIER = `${ID}.json`;
// Fichiers des appareils -> listes : pour chaque liste, la version la plus récente l'emporte (suppression comprise).
export function fusion(fichiers) {
  const out = new Map();
  for (const f of Object.values(fichiers)) {
    for (const [id, l] of Object.entries(f?.listes || {})) {
      const a = out.get(id);
      if (!a || l.modifie > a.modifie) out.set(id, { id, ...l });
    }
  }
  return out;
}
function fusionner() { listes = fusion(fichiersListes); }
const listesVisibles = () => [...listes.values()].filter((l) => !l.supprime).sort((a, b) => a.nom.localeCompare(b.nom, "fr"));
async function chargerListes() {
  let r;
  try { r = await graph("/me/drive/special/approot:/musique/listes:/children?select=name,eTag,@microsoft.graph.downloadUrl&top=200"); }
  catch (e) { if (e.status !== 404) throw e; r = { value: [] }; }   // dossier pas encore créé : aucune liste en ligne
  const lus = {};
  for (const f of r.value || []) {
    if (!f.name.endsWith(".json") || !f["@microsoft.graph.downloadUrl"]) continue;
    const rep = await fetch(f["@microsoft.graph.downloadUrl"]);
    if (!rep.ok) continue;
    lus[f.name] = await rep.json();
    if (f.name === MON_FICHIER) eTagMien = f.eTag;
  }
  // Fusion liste par liste avec la copie de l'appareil (audit L, moyen) : une liste modifiée hors ligne, plus récente
  // que la version en ligne, est gardée et sera écrite, même après une fermeture de l'application.
  const mien = fichiersListes[MON_FICHIER];
  if (mien) {
    const enLigne = (lus[MON_FICHIER] ||= { version: 1, appareil: ID, listes: {} });
    enLigne.listes ||= {};
    for (const [id, l] of Object.entries(mien.listes || {})) {
      const o = enLigne.listes[id];
      if (!o || l.modifie > o.modifie) { enLigne.listes[id] = l; aEcrire = true; }
    }
  }
  fichiersListes = lus;
  fusionner();
  await stock.ecrire("musique-listes", { fichiers: fichiersListes });
}
function modifierListe(id, changement) {
  const mien = (fichiersListes[MON_FICHIER] ||= { version: 1, appareil: ID, listes: {} });
  const base = listes.get(id) || { nom: "Liste", morceaux: [] };
  const l = { nom: base.nom, morceaux: base.morceaux.slice(), ...changement, modifie: new Date().toISOString() };
  delete l.id;
  mien.listes[id] = l;
  fusionner();
  stock.ecrire("musique-listes", { fichiers: fichiersListes });
  aEcrire = true;
  planifierEcriture();
  rafraichir();
}
function planifierEcriture() {
  if (ecriture) return;
  ecriture = setTimeout(async () => {
    ecriture = null;
    const mien = fichiersListes[MON_FICHIER];
    if (!mien) return;
    try {
      for (let essai = 0; essai < 3; essai++) {
        try {
          mien.maj = new Date().toISOString();
          const it = await ecrireFichierAppli(`musique/listes/${MON_FICHIER}`, JSON.stringify(mien), eTagMien, { creation: !eTagMien });
          eTagMien = it?.eTag || null;
          aEcrire = false;
          return;
        } catch (e) {
          if (e.status !== 412 && e.status !== 409) throw e;
          await chargerListes();   // écrit entre-temps (autre onglet de cet appareil) : fusion puis nouvel essai
        }
      }
    } catch (e) {
      console.warn("listes de lecture non enregistrées dans OneDrive", e);
      setTimeout(planifierEcriture, 60e3);   // nouvel essai dans une minute ; la copie de l'appareil est gardée
    }
  }, 1500);
}
function nouvelleListe(nom, ids = []) {
  const id = "l" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  modifierListe(id, { nom: nom.slice(0, 60), morceaux: ids });
  noter("musique", `Liste de lecture créée : « ${nom.slice(0, 60)} »`);
  return id;
}

// ------------------------------------------------------------------ hors ligne
async function enCache(id) {
  try { const r = await (await caches.open(CACHE)).match(cleLocale(id)); return r ? await r.blob() : null; } catch { return null; }
}
const gardes = () => lireLS(CLE_GARDES, []);   // [{ type: "collection" | "liste", cle }]
const limite = () => lireLS(CLE_LIMITE, LIMITE_DEFAUT);
const estGarde = (type, cle) => gardes().some((g) => g.type === type && g.cle === cle);
function idsGardes() {
  const s = new Set();
  for (const g of gardes()) {
    if (g.type === "collection") deCollection(g.cle).forEach((m) => s.add(m.id));
    else (listes.get(g.cle)?.morceaux || []).forEach((id) => s.add(id));
  }
  for (const id of s) if (!lisible(parId.get(id))) s.delete(id);
  return s;
}
let place = { octets: 0, nombre: 0 }, synchro = null, synchroTexte = "";
async function mesurer() {
  try {
    const c = await caches.open(CACHE);
    let octets = 0, nombre = 0;
    for (const k of await c.keys()) {
      const id = decodeURIComponent(new URL(k.url).pathname.slice(1));
      octets += parId.get(id)?.octets || 0;
      nombre++;
    }
    place = { octets, nombre };
  } catch { /* Cache Storage indisponible */ }
}
// Met l'appareil en accord avec les choix « garder » : télécharge ce qui manque (dans la limite), retire le reste.
async function synchroniserHorsLigne() {
  // une copie est en cours : elle sera relancée à la fin avec les nouveaux choix (audit L, moyen)
  if (synchro) { encore = true; return synchro; }
  synchro = (async () => {
    const c = await caches.open(CACHE);
    const voulus = idsGardes();
    for (const k of await c.keys()) {
      const id = decodeURIComponent(new URL(k.url).pathname.slice(1));
      if (!voulus.has(id)) await c.delete(k);
    }
    await mesurer();
    try { await navigator.storage?.persist?.(); } catch { /* rien */ }
    let faits = 0, refus = 0;
    const manque = [];
    for (const id of voulus) if (!(await c.match(cleLocale(id)))) manque.push(id);
    for (const id of manque) {
      const m = parId.get(id);
      if (!m) continue;
      if (place.octets + m.octets > limite()) { refus++; continue; }
      synchroTexte = `Copie sur l'appareil : ${faits + 1} sur ${manque.length}…`;
      rafraichir();
      try {
        const it = await adresseFichier(id);
        const r = await fetch(it["@microsoft.graph.downloadUrl"]);
        if (!r.ok) throw new Error(String(r.status));
        const b = await r.blob();
        await c.put(cleLocale(id), new Response(b, { headers: { "Content-Type": MIME[m.ext] || b.type } }));
        place.octets += m.octets; place.nombre++; faits++;
      } catch (e) { console.warn("copie hors ligne", m.titre, e); if (!navigator.onLine) break; }
    }
    synchroTexte = refus ? `${pluriel(refus, "morceau n'a pas été gardé", "morceaux n'ont pas été gardés")} : limite de ${taille(limite())} atteinte.` : "";
    await mesurer();
  })().finally(() => { synchro = null; rafraichir(); if (encore) { encore = false; synchroniserHorsLigne(); } });
  return synchro;
}
let encore = false;
function basculerGarde(type, cle, nom) {
  const l = gardes();
  const deja = l.some((g) => g.type === type && g.cle === cle);
  ecrireLS(CLE_GARDES, deja ? l.filter((g) => !(g.type === type && g.cle === cle)) : [...l, { type, cle }]);
  noter("musique", `${deja ? "Plus gardé" : "Gardé"} hors ligne sur cet appareil : « ${nom} »`);
  synchroniserHorsLigne();
  rafraichir();
}

// ------------------------------------------------------------------ lecteur
const audio = $("#lecteur-audio");
let file = lireLS(CLE_FILE, { ids: [], base: [], pos: 0, aleatoire: false, repeter: "non" });
let urlObjet = null, numero = 0, essaisErreur = 0, echecsSuite = 0;
const courant = () => parId.get(file.ids[file.pos]) || null;
const sauverFile = () => ecrireLS(CLE_FILE, { ...file, temps: Math.floor(audio.currentTime || 0) });
function melanger(ids, premier) {
  const reste = ids.filter((x) => x !== premier);
  for (let i = reste.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [reste[i], reste[j]] = [reste[j], reste[i]]; }
  return premier ? [premier, ...reste] : reste;
}
export function lire(ids, depart = 0, { aleatoire = file.aleatoire } = {}) {
  const voulu = depart >= 0 ? ids[Math.min(depart, ids.length - 1)] : null;
  ids = ids.filter((id) => lisible(parId.get(id)));   // les WMA sont sautés ; le morceau touché reste le premier lu
  if (!ids.length) { message("Ce morceau est au format WMA, que le téléphone et le navigateur ne lisent pas."); return; }
  const k = Math.max(0, ids.indexOf(voulu)), premier = ids[k];
  // deux tableaux distincts (audit L : « lire ensuite » ajoutait sinon le morceau deux fois à la base)
  file = { ...file, base: ids, aleatoire, ids: aleatoire ? melanger(ids, voulu ? premier : null) : ids.slice(), pos: aleatoire ? 0 : k };
  echecsSuite = 0;
  jouer();
}
function lireEnsuite(id) {
  if (!file.ids.length) { lire([id]); return; }
  file.ids.splice(file.pos + 1, 0, id);
  file.base = [...file.base, id];
  sauverFile();
  message("Sera lu ensuite.", null, null, 2000);
  rafraichir();
}
// Adresse du morceau n (copie de l'appareil ou adresse temporaire de OneDrive, lue sans jeton) ; null si une demande
// plus récente est arrivée entre-temps (audit L : l'adresse du morceau en cours n'est libérée qu'au changement).
async function source(m, n) {
  const b = await enCache(m.id);
  if (n !== numero) return null;
  if (b) return URL.createObjectURL(b);
  const u = (await adresseFichier(m.id))["@microsoft.graph.downloadUrl"];
  return n === numero ? u : null;
}
async function jouer(reprendreA = 0) {
  const m = courant(), n = ++numero;
  sauverFile();
  majMini(); rafraichir();
  if (!m) return;
  try {
    const src = await source(m, n);
    if (n !== numero || !src) return;
    const ancien = urlObjet;
    urlObjet = src.startsWith("blob:") ? src : null;
    audio.src = src;
    if (ancien) URL.revokeObjectURL(ancien);
    if (reprendreA) audio.currentTime = reprendreA;
    await audio.play();
  } catch (e) {
    // NotSupportedError : morceau illisible, traité par l'événement « error » (morceau suivant)
    if (n !== numero || e.name === "AbortError" || e.name === "NotSupportedError") return;
    if (e.name === "NotAllowedError") { majMini(); return; }   // lecture automatique refusée : l'utilisateur appuie sur ▶
    message(!navigator.onLine ? "Pas de connexion : seuls les morceaux gardés hors ligne se lisent." : "Lecture impossible : " + messageErreur(e));
  }
  mediaSession(m);
}
function suivant(auto = false) {
  if (!file.ids.length) return;
  if (auto && file.repeter === "un") { audio.currentTime = 0; audio.play(); return; }
  if (file.pos + 1 < file.ids.length) file.pos++;
  else if (file.repeter === "tout" || !auto) { file.pos = 0; if (file.aleatoire) file.ids = melanger(file.base, null); }
  else {
    // fin de la file : retour au premier morceau, SANS garder le dernier chargé (audit L : ▶ rejouait le dernier, puis
    // sautait le premier) ; ▶ relance alors la lecture depuis le premier
    audio.pause();
    audio.removeAttribute("src");
    audio.load();
    file.pos = 0;
    sauverFile(); majMini(); rafraichir();
    return;
  }
  jouer();
}
function precedent() {
  if (audio.currentTime > 4 || file.pos === 0) { audio.currentTime = 0; return; }
  file.pos--;
  jouer();
}
function basculerLecture() {
  if (!courant()) return;
  if (!audio.getAttribute("src")) { jouer(lireLS(CLE_FILE, {}).temps || 0); return; }
  if (audio.paused) audio.play().catch(() => {}); else audio.pause();
}
function basculerAleatoire() {
  const id = file.ids[file.pos];
  file.aleatoire = !file.aleatoire;
  if (file.aleatoire) { file.ids = melanger(file.base, id); file.pos = 0; }
  else { file.ids = file.base.slice(); file.pos = Math.max(0, file.ids.indexOf(id)); }
  sauverFile(); rafraichir(); majMini();
}
function basculerRepeter() {
  file.repeter = { non: "tout", tout: "un", un: "non" }[file.repeter] || "non";
  sauverFile(); rafraichir();
}
audio.addEventListener("ended", () => suivant(true));
audio.addEventListener("play", () => { majMini(); rafraichir(); });
audio.addEventListener("pause", () => { majMini(); rafraichir(); sauverFile(); });
audio.addEventListener("playing", () => { essaisErreur = 0; echecsSuite = 0; });
audio.addEventListener("error", () => {
  if (!courant() || !audio.getAttribute("src")) return;
  // adresse temporaire expirée (lecture mise en pause longtemps) : une nouvelle adresse, reprise au même endroit
  if (essaisErreur++ < 1 && navigator.onLine) { jouer(audio.currentTime || 0); return; }
  essaisErreur = 0;
  // morceau illisible (format, fichier abîmé) : on passe au suivant, sans boucler si toute la file l'est (audit L)
  if (++echecsSuite > Math.min(file.ids.length, 5)) { message("Lecture impossible : plusieurs morceaux de suite sont illisibles."); return; }
  message(`« ${courant().titre} » est illisible : morceau suivant.`, null, null, 2500);
  suivant(true);
});
let derniereMaj = 0;
audio.addEventListener("timeupdate", () => {
  if (Date.now() - derniereMaj < 900) return;
  derniereMaj = Date.now();
  const p = $("#musique-position");
  if (p && !p.matches(":active")) { p.max = String(audio.duration || courant()?.duree || 1); p.value = String(audio.currentTime); }
  const t = $("#musique-temps");
  if (t) t.textContent = `${duree(audio.currentTime) || "0:00"} / ${duree(audio.duration || courant()?.duree)}`;
  try { if (audio.duration) navigator.mediaSession?.setPositionState?.({ duration: audio.duration, position: Math.min(audio.currentTime, audio.duration), playbackRate: 1 }); } catch { /* rien */ }
  if (Math.floor(audio.currentTime) % 10 === 0) sauverFile();
});
function mediaSession(m) {
  if (!("mediaSession" in navigator) || !m) return;
  navigator.mediaSession.metadata = new MediaMetadata({ title: m.titre, artist: m.artiste || m.collection, album: m.album });
  const h = { play: () => (audio.getAttribute("src") ? audio.play().catch(() => {}) : jouer()), pause: () => audio.pause(), previoustrack: precedent, nexttrack: () => suivant(),
    seekto: (d) => { audio.currentTime = d.seekTime; }, seekbackward: () => { audio.currentTime = Math.max(0, audio.currentTime - 10); },
    seekforward: () => { audio.currentTime += 10; } };
  for (const [k, f] of Object.entries(h)) { try { navigator.mediaSession.setActionHandler(k, f); } catch { /* action non prise en charge */ } }
}

// Mini-lecteur, au-dessus de la barre d'onglets, sur tous les onglets dès qu'une file existe.
function majMini() {
  const z = $("#mini-lecteur");
  if (!z) return;
  const m = courant();
  z.hidden = !m || (estOuvert() && !!m);
  if (!m) return;
  z.replaceChildren(
    el("button", { class: "mini-titre", onclick: () => ouvrirOnglet("musique") }, el("b", {}, m.titre), el("small", {}, m.artiste || m.album)),
    el("button", { class: "icone", "aria-label": "Précédent", onclick: precedent }, "⏮"),
    el("button", { class: "icone", "aria-label": audio.paused ? "Lire" : "Pause", onclick: basculerLecture }, audio.paused ? "▶" : "⏸"),
    el("button", { class: "icone", "aria-label": "Suivant", onclick: () => suivant() }, "⏭"));
}

// ------------------------------------------------------------------ affichage
let vue = { type: "accueil" }, texteRecherche = "", minuterie = null;
const champ = el("input", { type: "search", placeholder: "Chercher un titre, un artiste, un album…", autocomplete: "off", enterkeyhint: "search", "aria-label": "Chercher dans la musique" });
champ.addEventListener("input", () => { clearTimeout(minuterie); minuterie = setTimeout(() => { texteRecherche = champ.value; afficher(); }, 200); });
function rafraichir() { if (estOuvert()) afficher(); majMini(); }

// Un essai de lecture au plus toutes les 10 minutes, réussi ou non (audit L, important : pas de boucle de requêtes) ;
// après un échec sans copie sur l'appareil, « Réessayer ».
let tenteLe = 0;
const zoneLecteur = el("div"), tete = el("div", { class: "papiers-tete" }, champ), zoneContenu = el("div");
export function afficher() {
  const zone = $("#vue-musique");
  majMini();
  if (!chargement && Date.now() - tenteLe > 10 * 60e3) {
    tenteLe = Date.now();
    chargement = chargerTout().then(() => { erreurIndex = null; mesurer(); if (gardes().length) synchroniserHorsLigne(); })
      .catch((e) => { erreurIndex = e; }).finally(() => { chargement = null; rafraichir(); });
  }
  if (!pret) {
    zone.replaceChildren(el("p", { class: "petit marge" }, erreurIndex && !chargement ? "Musique illisible : " + messageErreur(erreurIndex) : "Lecture de la bibliothèque…"),
      erreurIndex && !chargement ? el("button", { class: "marge", onclick: () => { tenteLe = 0; erreurIndex = null; afficher(); } }, "Réessayer") : null);
    return;
  }
  // tête fixe : le champ de recherche reste dans la page (le clavier du téléphone ne se ferme pas)
  if (zoneLecteur.parentNode !== zone || tete.parentNode !== zone || zoneContenu.parentNode !== zone) zone.replaceChildren(zoneLecteur, tete, zoneContenu);
  const haut = zone.scrollTop;
  zoneLecteur.replaceChildren(panneauLecteur());
  zoneContenu.replaceChildren(...contenuVue());
  zone.scrollTop = haut;
}

function panneauLecteur() {
  const m = courant();
  if (!m) return el("p", { class: "petit marge" }, "Choisissez une collection, un album ou une liste pour commencer.");
  const pos = el("input", { id: "musique-position", type: "range", min: "0", step: "1", max: String(audio.duration || m.duree || 1), value: String(audio.currentTime || 0), "aria-label": "Position" });
  pos.addEventListener("change", () => { audio.currentTime = +pos.value; });
  const rep = { non: "Répéter : non", tout: "Répéter : tout", un: "Répéter : ce titre" }[file.repeter];
  return el("div", { class: "lecteur" },
    el("div", { class: "lecteur-titre" }, el("b", {}, m.titre), el("small", {}, [m.artiste, m.album, m.collection].filter(Boolean).join(" · "))),
    pos, el("small", { id: "musique-temps", class: "petit" }, `${duree(audio.currentTime) || "0:00"} / ${duree(audio.duration || m.duree)}`),
    el("div", { class: "lecteur-commandes" },
      el("button", { class: file.aleatoire ? "actif" : "", "aria-pressed": String(file.aleatoire), onclick: basculerAleatoire, title: "Lecture aléatoire" }, "🔀"),
      el("button", { onclick: precedent, "aria-label": "Précédent" }, "⏮"),
      el("button", { class: "principal", onclick: basculerLecture, "aria-label": audio.paused ? "Lire" : "Pause" }, audio.paused ? "▶" : "⏸"),
      el("button", { onclick: () => suivant(), "aria-label": "Suivant" }, "⏭"),
      el("button", { class: file.repeter !== "non" ? "actif" : "", onclick: basculerRepeter, title: rep, "aria-label": rep }, file.repeter === "un" ? "🔂" : "🔁")),
    el("small", { class: "petit" }, `${file.pos + 1} sur ${file.ids.length} dans la file · ${rep.toLowerCase()}`));
}

function ligneMorceau(m, liste, i, options = {}) {
  if (!lisible(m)) {
    return el("div", { class: "morceau non-lisible" },
      el("div", { class: "morceau-lire" }, el("span", { class: "morceau-titre" }, m.titre),
        el("small", {}, [m.artiste, options.album === false ? "" : m.album, `format ${m.ext.toUpperCase()} : non lu par le téléphone ni le navigateur`].filter(Boolean).join(" · "))),
      ...(options.outils || []));
  }
  const enCours = courant()?.id === m.id;
  return el("div", { class: "morceau" + (enCours ? " en-cours" : "") },
    el("button", { class: "morceau-lire", onclick: () => lire(liste.map((x) => x.id), i) },
      el("span", { class: "morceau-titre" }, (enCours ? "♪ " : "") + m.titre),
      el("small", {}, [m.artiste, options.album === false ? "" : m.album, duree(m.duree)].filter(Boolean).join(" · "))),
    ...(options.outils || []),
    el("button", { class: "icone", "aria-label": "Ajouter à une liste ou lire ensuite", onclick: () => choisirListe(m) }, "＋"));
}
function boutonGarde(type, cle, nom) {
  const g = estGarde(type, cle);
  return el("button", { class: g ? "actif" : "", "aria-pressed": String(g), onclick: () => basculerGarde(type, cle, nom) }, g ? "Gardé hors ligne ✓" : "Garder hors ligne");
}

function contenuVue() {
  if (texteRecherche.trim()) {
    const mots = simple(texteRecherche).split(" ").filter(Boolean);
    const r = morceaux.filter((m) => { const h = " " + simple([m.titre, m.artiste, m.album, m.collection].join(" ")); return mots.every((x) => h.includes(" " + x)); });
    return [el("p", { class: "petit marge" }, r.length ? pluriel(r.length, "morceau", "morceaux") : "Aucun morceau ne correspond."),
      el("div", { class: "morceaux" }, ...r.slice(0, 200).map((m, i) => ligneMorceau(m, r, i)))];
  }
  if (vue.type === "collection") {
    const liste = deCollection(vue.cle);
    const albums = new Map();
    liste.forEach((m, i) => { if (!albums.has(m.album)) albums.set(m.album, []); albums.get(m.album).push([m, i]); });
    return [el("div", { class: "album-tete" }, el("button", { class: "icone", "aria-label": "Retour", onclick: () => { vue = { type: "accueil" }; afficher(); } }, "‹"), el("h2", {}, vue.cle)),
      el("div", { class: "papier-actions marge" }, el("button", { class: "principal", onclick: () => lire(liste.map((m) => m.id), 0, { aleatoire: false }) }, "Tout lire"),
        el("button", { onclick: () => lire(liste.map((m) => m.id), -1, { aleatoire: true }) }, "Aléatoire"), boutonGarde("collection", vue.cle, vue.cle)),
      ...[...albums].flatMap(([nom, l]) => [el("h3", { class: "marge" }, nom || "Sans album", " ",
        el("button", { class: "lien", onclick: () => lire(l.map(([m]) => m.id), 0, { aleatoire: false }) }, "lire")),
      el("div", { class: "morceaux" }, ...l.map(([m]) => ligneMorceau(m, l.map(([x]) => x), l.findIndex(([x]) => x === m), { album: false })))])];
  }
  if (vue.type === "liste") {
    const l = listes.get(vue.cle);
    if (!l || l.supprime) { vue = { type: "accueil" }; return contenuVue(); }
    const ms = l.morceaux.map((id) => parId.get(id)).filter(Boolean);
    const deplacer = (i, j) => { const ids = l.morceaux.slice(); const [x] = ids.splice(i, 1); ids.splice(j, 0, x); modifierListe(l.id, { morceaux: ids }); };
    return [el("div", { class: "album-tete" }, el("button", { class: "icone", "aria-label": "Retour", onclick: () => { vue = { type: "accueil" }; afficher(); } }, "‹"), el("h2", {}, l.nom),
      el("button", { onclick: () => { const n = prompt("Nouveau nom de la liste :", l.nom); if (n?.trim()) modifierListe(l.id, { nom: n.trim().slice(0, 60) }); } }, "Renommer")),
    el("div", { class: "papier-actions marge" }, el("button", { class: "principal", onclick: () => lire(ms.map((m) => m.id), 0, { aleatoire: false }) }, "Tout lire"),
      el("button", { onclick: () => lire(ms.map((m) => m.id), -1, { aleatoire: true }) }, "Aléatoire"), boutonGarde("liste", l.id, l.nom),
      el("button", { class: "danger", onclick: () => { if (confirm(`Supprimer la liste « ${l.nom} » ? Les morceaux restent dans OneDrive.`)) { modifierListe(l.id, { supprime: true, morceaux: [] }); noter("musique", `Liste de lecture supprimée : « ${l.nom} »`); vue = { type: "accueil" }; afficher(); } } }, "Supprimer la liste")),
    ms.length ? el("div", { class: "morceaux" }, ...ms.map((m, i) => ligneMorceau(m, ms, i, { outils: [
      el("button", { class: "icone", "aria-label": "Monter", disabled: i === 0, onclick: () => deplacer(i, i - 1) }, "▲"),
      el("button", { class: "icone", "aria-label": "Descendre", disabled: i === ms.length - 1, onclick: () => deplacer(i, i + 1) }, "▼"),
      el("button", { class: "icone", "aria-label": "Retirer de la liste", onclick: () => modifierListe(l.id, { morceaux: l.morceaux.filter((_, k) => k !== l.morceaux.indexOf(m.id)) }) }, "✕")] })))
      : el("p", { class: "petit marge" }, "Liste vide : touchez « ＋ » à côté d'un morceau pour l'ajouter.")];
  }
  // accueil
  const ls = listesVisibles();
  return [
    el("h3", { class: "marge" }, "Collections"),
    el("div", { class: "albums" }, ...collections().map(([c, n]) => el("button", { class: "album-carte musique-carte", onclick: () => { vue = { type: "collection", cle: c }; afficher(); $("#vue-musique").scrollTop = 0; } },
      el("span", { class: "couverture musique-couverture" }, "♪"), el("span", {}, c), el("small", {}, pluriel(n, "morceau", "morceaux") + (estGarde("collection", c) ? " · hors ligne" : ""))))),
    el("h3", { class: "marge" }, "Listes de lecture"),
    el("div", { class: "albums" }, ...ls.map((l) => el("button", { class: "album-carte musique-carte", onclick: () => { vue = { type: "liste", cle: l.id }; afficher(); $("#vue-musique").scrollTop = 0; } },
      el("span", { class: "couverture musique-couverture" }, "≡"), el("span", {}, l.nom), el("small", {}, pluriel(l.morceaux.filter((id) => parId.has(id)).length, "morceau", "morceaux") + (estGarde("liste", l.id) ? " · hors ligne" : "")))),
    el("button", { class: "album-carte musique-carte", onclick: () => { const n = prompt("Nom de la nouvelle liste :", ""); if (n?.trim()) { const id = nouvelleListe(n.trim()); vue = { type: "liste", cle: id }; afficher(); } } },
      el("span", { class: "couverture musique-couverture" }, "＋"), el("span", {}, "Nouvelle liste"))),
    el("h3", { class: "marge" }, "Sur cet appareil"),
    el("p", { class: "petit marge" }, `${pluriel(place.nombre, "morceau gardé", "morceaux gardés")} hors ligne · ${taille(place.octets)} sur ${taille(limite())} autorisés. `
      + (synchroTexte || "Touchez « Garder hors ligne » dans une collection ou une liste.")),
    el("div", { class: "papier-actions marge" }, el("label", { class: "petit" }, "Limite ",
      (() => {
        const s = el("select", { "aria-label": "Limite de place pour la musique hors ligne" }, ...[0.5e9, 1e9, 2e9, 4e9, 8e9].map((v) => el("option", { value: String(v), selected: v === limite() }, taille(v))));
        s.addEventListener("change", () => { ecrireLS(CLE_LIMITE, +s.value); synchroniserHorsLigne(); rafraichir(); });
        return s;
      })())),
  ];
}

// « ＋ » : lire ensuite, ou ajouter à une liste (existante ou nouvelle).
function choisirListe(m) {
  const d = $("#choix-liste");
  const fermer = () => d.close();
  $("#choix-liste-titre").textContent = m.titre;
  $("#choix-liste-corps").replaceChildren(
    el("button", { class: "principal", onclick: () => { lireEnsuite(m.id); fermer(); } }, "Lire ensuite"),
    ...listesVisibles().map((l) => el("button", { onclick: () => {
      if (!l.morceaux.includes(m.id)) modifierListe(l.id, { morceaux: [...l.morceaux, m.id] });
      message(`Ajouté à « ${l.nom} ».`, null, null, 2000); fermer();
    } }, l.nom)),
    el("button", { onclick: () => { const n = prompt("Nom de la nouvelle liste :", ""); if (n?.trim()) { nouvelleListe(n.trim(), [m.id]); message(`Liste « ${n.trim()} » créée.`, null, null, 2000); } fermer(); } }, "Nouvelle liste…"));
  d.showModal();
}
$("#choix-liste-fermer")?.addEventListener("click", () => $("#choix-liste").close());

// « Retour » d'Android dans l'onglet : efface la recherche, puis revient à l'accueil de la musique.
export function fermerHaut() {
  if ($("#choix-liste")?.open) { $("#choix-liste").close(); return "choix"; }
  if (!estOuvert()) return false;
  if (texteRecherche) { texteRecherche = champ.value = ""; afficher(); return "recherche"; }
  if (vue.type !== "accueil") { vue = { type: "accueil" }; afficher(); return "vue"; }
  return false;
}
export const apresChangementOnglet = majMini;
