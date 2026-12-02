// Onglet « Papiers » (2026-11-29) : les papiers administratifs du foyer, dans OneDrive (Documents/Papiers administratifs).
//  - Index préparé sur le PC (scripts/papiers.py) et déposé dans le dossier d'application (papiers/index.json.gz) :
//    les dossiers et leur description, les documents, et pour ceux que le PC a lus (texte ou reconnaissance de
//    caractères) leurs MOTS seulement, sans les nombres (sauf les années). Copie sur l'appareil (IndexedDB), relue
//    quand l'index change dans OneDrive.
//  - Lire : PDF dans l'application, par le lecteur du navigateur quand il en a un (PC), sinon (Android) par PDF.js
//    (lib/pdfjs, ajouté le 2026-11-29 sur accord), page par page avec zoom. Repli si PDF.js manque
//    (jamais chargé et pas de réseau) : première page en aperçu, « Ouvrir dans OneDrive » ou le PDF complet par une
//    autre application du téléphone. Word, Excel, PowerPoint… : convertis en PDF par OneDrive à la volée, rien n'est
//    installé. Images et textes : affichés directement.
//  - Épingler : en tête de l'onglet et gardé sur CET appareil (Cache Storage « pf-papiers-v1 ») pour la lecture hors
//    ligne ; effacé à la déconnexion.
//  - Envoyer : feuille de partage du téléphone (le fichier d'origine), sinon téléchargement.
//  Rien n'est masqué (décision du 2026-11-29). Les documents ne sont jamais modifiés ni déplacés.
import { graph, lireFichierAppli, adresseFichier } from "./graph.js";
import * as stock from "./stockage.js";
import { $, el, nf, pluriel, simple, taille, extension, telechargerBlob, partagerFichier } from "./outils.js";
import { noter } from "./activite.js";

const CACHE = "pf-papiers-v1";
const CLE_EPINGLES = "pf.papiersEpingles";
const EPINGLE_MAX = 60e6;          // un document plus gros n'est pas gardé hors ligne
const RECHERCHE_MAX = 150;         // résultats affichés
const RELIRE_INDEX = 10 * 60e3;    // l'index n'est revérifié dans OneDrive qu'au plus toutes les 10 minutes
const cleLocale = (id, sorte) => `https://papiers.invalid/${encodeURIComponent(id)}/${sorte}`;   // clé de cache, jamais appelée

const TYPES = {
  image: ["jpg", "jpeg", "png", "gif", "webp", "bmp", "avif"],
  vignette: ["heic", "heif", "tif", "tiff"],                         // affichées par l'aperçu de OneDrive
  pdf: ["pdf"],
  office: ["doc", "docx", "odt", "rtf", "xls", "xlsx", "ods", "csv", "ppt", "pptx", "pps", "ppsx", "odp"],   // conversion PDF par OneDrive
  texte: ["txt", "md", "ics", "json", "log", "xml", "ini"],
  son: ["mp3", "m4a", "aac", "wav", "ogg", "opus", "flac"],
};
const MIME = { pdf: "application/pdf", jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", gif: "image/gif", webp: "image/webp",
  bmp: "image/bmp", txt: "text/plain", md: "text/plain", ics: "text/plain", json: "text/plain", log: "text/plain", xml: "text/plain",
  mp3: "audio/mpeg", m4a: "audio/mp4", aac: "audio/aac", wav: "audio/wav", ogg: "audio/ogg" };
const LIBELLES = { image: "Image", vignette: "Image", pdf: "PDF", office: "Bureau", texte: "Texte", son: "Son", autre: "Fichier" };
const typeDe = (ext) => Object.keys(TYPES).find((t) => TYPES[t].includes(ext)) || "autre";
const libelleOffice = (ext) => (/^(xls|xlsx|ods|csv)$/.test(ext) ? "Tableur" : /^(ppt|pptx|pps|ppsx|odp)$/.test(ext) ? "Diapos" : "Word");
const pdfAffichable = () => navigator.pdfViewerEnabled === true;

let message = () => {}, messageErreur = (e) => String(e), estOuvert = () => false;
export function installer(o) { ({ message, messageErreur, estOuvert } = o); }

// ------------------------------------------------------------------ index
let dossiers = [], docs = [], enfants = [], parId = new Map(), totaux = [];
let eTagIndex = null, creeIndex = null, verifieLe = 0, chargement = null, erreurIndex = null, pret = false;

export function appliquerIndex(j) {
  dossiers = j.dossiers.map(([id, parent, nom, description], k) => ({ id, parent, nom, description: description || "", k }));
  docs = j.docs.map(([id, k, nom, octets, date, mots]) => ({ id, k, nom, octets, date: date || "", mots: mots ? " " + mots : "", ext: extension(nom) }));
  enfants = dossiers.map(() => ({ sous: [], docs: [] }));
  for (const d of dossiers) if (d.parent >= 0 && enfants[d.parent]) enfants[d.parent].sous.push(d.k);
  for (const x of docs) enfants[x.k]?.docs.push(x);
  parId = new Map(docs.map((x) => [x.id, x]));
  totaux = new Array(dossiers.length).fill(-1);
  creeIndex = j.cree;
  pret = true;
}
function total(k) {   // documents du dossier et de ses sous-dossiers
  if (totaux[k] < 0) totaux[k] = enfants[k].docs.length + enfants[k].sous.reduce((s, i) => s + total(i), 0);
  return totaux[k];
}
const memoChemin = new Map();
export function cheminDe(k) {
  if (!memoChemin.has(k)) {
    const d = dossiers[k];
    memoChemin.set(k, !d || d.parent < 0 ? "" : [cheminDe(d.parent), d.nom].filter(Boolean).join(" › "));
  }
  return memoChemin.get(k);
}

async function chargerIndex() {
  if (!pret) {
    const c = await stock.lire("papiers");
    if (c?.index) { appliquerIndex(c.index); eTagIndex = c.eTag; memoChemin.clear(); }
  }
  if (pret && Date.now() - verifieLe < RELIRE_INDEX) return;
  try {
    const it = await graph("/me/drive/special/approot:/papiers/index.json.gz?select=id,eTag");
    verifieLe = Date.now();
    if (it.eTag === eTagIndex && pret) return;
    const { reponse, eTag } = await lireFichierAppli("papiers/index.json.gz");
    const j = JSON.parse(await new Response(reponse.body.pipeThrough(new DecompressionStream("gzip"))).text());
    appliquerIndex(j);
    memoChemin.clear();
    eTagIndex = eTag;
    await stock.ecrire("papiers", { index: j, eTag });
  } catch (e) {
    if (pret) { console.warn("index des papiers : copie de l'appareil gardée", e); return; }
    throw e.status === 404 ? new Error("L'index des papiers n'est pas encore dans OneDrive : il se prépare sur le PC (scripts/papiers.py).") : e;
  }
}

// ------------------------------------------------------------------ recherche
// Chaque mot cherché doit commencer un mot du nom, du chemin ou du texte du document (« assur habit » trouve
// « Assurance habitation »). Classement : nom (3), dossier (2), texte (1), puis du plus récent au plus ancien.
export function chercher(q) {
  const mots = simple(q).split(" ").filter((m) => m.length >= 2);
  if (!mots.length) return { docs: [], dossiers: [] };
  const trouves = [];
  for (const x of docs) {
    x.hn ??= " " + simple(x.nom) + " ";
    x.hc ??= " " + simple(cheminDe(x.k)) + " ";
    let score = 0;
    for (const m of mots) {
      const s = " " + m;
      if (x.hn.includes(s)) score += 3; else if (x.hc.includes(s)) score += 2; else if (x.mots.includes(s)) score += 1;
      else { score = -1; break; }
    }
    if (score > 0) trouves.push([score, x]);
  }
  trouves.sort((a, b) => b[0] - a[0] || (a[1].date === b[1].date ? 0 : a[1].date < b[1].date ? 1 : -1));
  const ds = dossiers.filter((d) => d.parent >= 0 && mots.every((m) => (" " + simple(d.nom + " " + d.description) + " ").includes(" " + m)));
  return { docs: trouves.map((t) => t[1]), dossiers: ds };
}

// ------------------------------------------------------------------ épinglés (hors ligne sur cet appareil)
function epingles() { try { return JSON.parse(localStorage.getItem(CLE_EPINGLES)) || []; } catch { return []; } }
function ecrireEpingles(l) { try { localStorage.setItem(CLE_EPINGLES, JSON.stringify(l)); } catch { /* rien */ } }
const estEpingle = (id) => epingles().some((e) => e.id === id);
// ce qu'il faut garder pour lire le document hors ligne (et l'envoyer : le fichier d'origine)
function sortesUtiles(x) {
  const t = typeDe(x.ext);
  if (t === "office") return ["fichier", "pdf"];   // sans lecteur PDF (Android), PDF.js est gardé à l'épinglage
  if (t === "pdf") return ["fichier"];
  if (t === "vignette") return ["fichier", "vignette"];
  return ["fichier"];
}

async function enCache(x, sorte) {
  try { const r = await (await caches.open(CACHE)).match(cleLocale(x.id, sorte)); return r ? await r.blob() : null; } catch { return null; }
}
async function telecharger(x, sorte) {
  if (sorte === "vignette") {
    const t = await graph(`/me/drive/items/${x.id}/thumbnails?select=c1600x1600`);
    const u = t.value?.[0]?.c1600x1600?.url;
    if (!u) throw new Error("Pas d'aperçu pour ce document.");
    const r = await fetch(u);
    if (!r.ok) throw new Error(`aperçu : ${r.status}`);
    return r.blob();
  }
  if (sorte === "pdf") {   // conversion par OneDrive (Word, Excel, PowerPoint, OpenDocument, RTF, CSV)
    const r = await graph(`/me/drive/items/${x.id}/content?format=pdf`, { brut: true, delai: 180000 });
    return new Blob([await r.arrayBuffer()], { type: "application/pdf" });
  }
  const it = await adresseFichier(x.id);
  const r = await fetch(it["@microsoft.graph.downloadUrl"]);
  if (!r.ok) throw Object.assign(new Error(`téléchargement : ${r.status}`), { status: r.status });
  const b = await r.blob();
  return new Blob([b], { type: MIME[x.ext] || b.type || "application/octet-stream" });
}
async function contenu(x, sorte) { return (await enCache(x, sorte)) || telecharger(x, sorte); }

async function epingler(x) {
  if (x.octets > EPINGLE_MAX) { message(`Trop gros pour être gardé sur l'appareil (${taille(x.octets)}).`); return; }
  message(`Copie de « ${x.nom} » sur cet appareil…`);
  try {
    const c = await caches.open(CACHE);
    if (!pdfAffichable() && /^(pdf|office)$/.test(typeDe(x.ext))) {   // l'afficheur de PDF, pour lire hors ligne
      try { await chargerPdfjs(); } catch (e) { console.warn("PDF.js non gardé", e); }
    }
    let octets = 0;
    for (const s of sortesUtiles(x)) {
      let b;
      try { b = await telecharger(x, s); } catch (e) { if (s === "vignette") continue; throw e; }   // l'aperçu est facultatif
      await c.put(cleLocale(x.id, s), new Response(b, { headers: { "Content-Type": b.type } }));
      octets += b.size;
    }
    ecrireEpingles([{ id: x.id, nom: x.nom, k: x.k, chemin: cheminDe(x.k), date: x.date, octets: x.octets, garde: octets, le: new Date().toISOString() },
      ...epingles().filter((e) => e.id !== x.id)]);
    noter("papiers", `Document épinglé sur cet appareil (lisible hors ligne) : ${x.nom}`);
    message(`« ${x.nom} » est épinglé et lisible hors ligne sur cet appareil.`, null, null, 3000);
  } catch (e) {
    // épinglage incomplet : rien ne reste dans le cache sans figurer dans la liste (audit L, mineur)
    if (!estEpingle(x.id)) { try { const c = await caches.open(CACHE); for (const s of ["fichier", "pdf", "vignette"]) await c.delete(cleLocale(x.id, s)); } catch { /* rien */ } }
    message("Épinglage impossible : " + messageErreur(e));
  }
  rafraichir();
}
async function desepingler(x) {
  try { const c = await caches.open(CACHE); for (const s of ["fichier", "pdf", "vignette"]) await c.delete(cleLocale(x.id, s)); } catch { /* rien */ }
  ecrireEpingles(epingles().filter((e) => e.id !== x.id));
  noter("papiers", `Document désépinglé de cet appareil : ${x.nom}`);
  message(`« ${x.nom} » n'est plus gardé sur cet appareil.`, null, null, 2500);
  rafraichir();
}

// ------------------------------------------------------------------ affichage
let courant = 0, texteRecherche = "", ouvert = null, numero = 0, urlObjet = null, minuterie = null;
const champ = el("input", { type: "search", id: "papiers-recherche", placeholder: "Chercher : nom, dossier ou mot du texte…", autocomplete: "off",
  enterkeyhint: "search", "aria-label": "Chercher dans les papiers" });
champ.addEventListener("input", () => { clearTimeout(minuterie); minuterie = setTimeout(() => { texteRecherche = champ.value; afficherListe(); }, 200); });
const liberer = () => { if (urlObjet) { URL.revokeObjectURL(urlObjet); urlObjet = null; } };
const objet = (b) => { liberer(); urlObjet = URL.createObjectURL(b); return urlObjet; };
let btnEpingle = null;
function majEpingle() {
  const ep = estEpingle(ouvert.id);
  btnEpingle.textContent = ep ? "Épinglé ✓" : "Épingler";
  btnEpingle.classList.toggle("actif", ep);
  btnEpingle.setAttribute("aria-pressed", String(ep));
}
// document ouvert : seul le bouton « Épingler » change (pas de nouveau téléchargement)
function rafraichir() { if (!estOuvert()) return; if (ouvert && btnEpingle) majEpingle(); else afficher(); }
const dateFr = (d) => (/^\d{4}-\d\d-\d\d/.test(d) ? new Date(d.slice(0, 10) + "T12:00:00").toLocaleDateString("fr-FR", { dateStyle: "medium" }) : "");

// Un essai de lecture de l'index au plus toutes les 10 minutes, réussi ou non (audit L, important : pas de boucle de
// requêtes quand l'index manque ou que le réseau est coupé) ; après un échec sans copie, « Réessayer ».
let tenteLe = 0, affiche = null;   // affiche : document dont le contenu est à l'écran
export function afficher() {
  const zone = $("#vue-papiers");
  if (!chargement && Date.now() - tenteLe > RELIRE_INDEX) {
    tenteLe = Date.now();
    chargement = chargerIndex().then(() => { erreurIndex = null; }).catch((e) => { erreurIndex = e; })
      .finally(() => { chargement = null; rafraichir(); });
  }
  if (!pret) {
    zone.replaceChildren(el("p", { class: "petit marge" }, erreurIndex && !chargement ? "Index des papiers illisible : " + messageErreur(erreurIndex) : "Lecture de l'index des papiers…"),
      erreurIndex && !chargement ? el("button", { class: "marge", onclick: () => { tenteLe = 0; erreurIndex = null; afficher(); } }, "Réessayer") : null);
    return;
  }
  // retour sur l'onglet avec un document déjà affiché : rien à refaire (avant le 2026-11-29, il était retéléchargé et
  // noté une seconde fois « Document ouvert » dans le journal d'activité)
  if (ouvert && affiche === ouvert && btnEpingle && zone.contains(btnEpingle)) { majEpingle(); return; }
  affiche = ouvert;
  if (ouvert) afficherDocument(zone); else afficherListe();
}

// Icônes au style de l'Explorateur de Windows 10 (demande du 2026-12-02 : « les icônes que j'ai sur Windows ») :
// dossier jaune, PDF rouge (Acrobat), Word bleu, Excel vert, PowerPoint orange, image, texte (Bloc-notes), son.
// Dessinées ici (les images de Microsoft et d'Adobe ne peuvent pas être copiées dans ce code public) ; le nom du
// type reste lu par les lecteurs d'écran.
const PAGE = '<path d="M7 2.5h12.5L26 9v20.5H7z" fill="#fff" stroke="#9a9a9a"/><path d="M19.5 2.5V9H26" fill="#e9e9e9" stroke="#9a9a9a"/>';
const LETTRE = (couleur, l) => `${PAGE}<g fill="#c8c8c8"><rect x="15" y="13" width="8" height="1.6"/><rect x="15" y="17" width="8" height="1.6"/><rect x="15" y="21" width="8" height="1.6"/><rect x="15" y="25" width="8" height="1.6"/></g>`
  + `<rect x="2.5" y="11.5" width="14" height="14" rx="1.6" fill="${couleur}"/><text x="9.5" y="22.3" text-anchor="middle" font-family="Segoe UI,Arial,sans-serif" font-weight="700" font-size="10" fill="#fff">${l}</text>`;
const ICONES = {
  dossier: '<path d="M2.5 7.5a1.5 1.5 0 0 1 1.5-1.5h7l2.5 2.5H28a1.5 1.5 0 0 1 1.5 1.5v2H2.5z" fill="#e0a63a"/>'
    + '<path d="M2.5 11h27v15a1.5 1.5 0 0 1-1.5 1.5H4A1.5 1.5 0 0 1 2.5 26z" fill="#ffcd4d"/><path d="M2.5 11h27v1.4h-27z" fill="#ffe08a"/>',
  pdf: `${PAGE}<rect x="7" y="17" width="19" height="9" fill="#d7261e"/><text x="16.5" y="24.2" text-anchor="middle" font-family="Segoe UI,Arial,sans-serif" font-weight="700" font-size="7" fill="#fff">PDF</text>`
    + '<path d="M11.5 14.2c1.6-4.2 2.6-6.4 3.4-6.4.9 0 .2 3-1.4 5.5-1.3 2.1 3.4 1.2 6.3 1.5" fill="none" stroke="#d7261e" stroke-width="1.2" stroke-linecap="round"/>',
  word: LETTRE("#185abd", "W"),
  excel: LETTRE("#107c41", "X"),
  diapos: LETTRE("#c43e1c", "P"),
  image: `${PAGE}<rect x="9.5" y="12" width="14" height="12" fill="#cfe6fb"/><circle cx="19.5" cy="15.5" r="1.8" fill="#f7c948"/>`
    + '<path d="M9.5 24l4.5-6 3.2 4 2.1-2.5L23.5 24z" fill="#3d8d4b"/>',
  texte: `${PAGE}<g fill="#7f7f7f"><rect x="10" y="12" width="12" height="1.2"/><rect x="10" y="15" width="12" height="1.2"/><rect x="10" y="18" width="12" height="1.2"/><rect x="10" y="21" width="9" height="1.2"/></g>`,
  son: `${PAGE}<path d="M14 23.5V14l8-2v9.5" fill="none" stroke="#e8761e" stroke-width="1.6"/><circle cx="12.6" cy="23.6" r="2" fill="#e8761e"/><circle cx="20.6" cy="21.6" r="2" fill="#e8761e"/>`,
  autre: PAGE,
};
function icone(sorte, libelle) {
  const s = el("span", { class: "papier-badge", role: "img", "aria-label": libelle, title: libelle });
  s.innerHTML = `<svg viewBox="0 0 32 32" width="34" height="34" aria-hidden="true">${ICONES[sorte] || ICONES.autre}</svg>`;
  return s;
}
function badge(x) {
  const t = typeDe(x.ext);
  if (t === "office") {
    const l = libelleOffice(x.ext);
    return icone(l === "Tableur" ? "excel" : l === "Diapos" ? "diapos" : "word", l);
  }
  return icone(t === "vignette" ? "image" : t, LIBELLES[t]);
}
function ligneDoc(x, avecChemin) {
  const ep = estEpingle(x.id);
  return el("button", { class: "papier-ligne", onclick: () => ouvrirDocument(x) }, badge(x),
    el("span", { class: "papier-texte" }, el("span", { class: "papier-nom" }, x.nom),
      el("small", {}, [dateFr(x.date), taille(x.octets), avecChemin ? cheminDe(x.k) || "Papiers administratifs" : "", ep ? "épinglé" : ""].filter(Boolean).join(" · "))));
}
function ligneDossier(k) {
  const d = dossiers[k];
  return el("button", { class: "papier-ligne", onclick: () => { courant = k; texteRecherche = champ.value = ""; afficherListe(); $("#vue-papiers").scrollTop = 0; } },
    icone("dossier", "Dossier"),
    el("span", { class: "papier-texte" }, el("span", { class: "papier-nom" }, d.nom),
      el("small", {}, [pluriel(total(k), "document", "documents"), d.description].filter(Boolean).join(" · "))));
}

function afficherListe() {
  const zone = $("#vue-papiers");
  if (!estOuvert() || ouvert) return;
  const corps = [];
  if (texteRecherche.trim()) {
    const r = chercher(texteRecherche);
    corps.push(el("p", { class: "petit marge" }, r.docs.length ? `${pluriel(r.docs.length, "document trouvé", "documents trouvés")}`
      + (r.docs.length > RECHERCHE_MAX ? ` (les ${RECHERCHE_MAX} premiers)` : "") + "." : "Aucun document ne correspond. Essayez un mot plus court ou sans accent."));
    if (r.dossiers.length) corps.push(el("div", { class: "papiers-liste" }, ...r.dossiers.slice(0, 10).map((d) => ligneDossier(d.k))));
    corps.push(el("div", { class: "papiers-liste" }, ...r.docs.slice(0, RECHERCHE_MAX).map((x) => ligneDoc(x, true))));
  } else {
    if (courant !== 0 && dossiers[courant]) {
      const fil = [];
      for (let k = courant; k >= 0 && dossiers[k]; k = dossiers[k].parent) fil.unshift(k);
      corps.push(el("nav", { class: "papiers-fil marge", "aria-label": "Dossiers" }, ...fil.flatMap((k, i) => [
        i ? el("span", { "aria-hidden": "true" }, " › ") : null,
        k === courant ? el("b", {}, k === 0 ? "Papiers" : dossiers[k].nom) : el("button", { class: "lien", onclick: () => { courant = k; afficherListe(); } }, k === 0 ? "Papiers" : dossiers[k].nom)])));
      if (dossiers[courant].description) corps.push(el("p", { class: "petit marge" }, dossiers[courant].description));
    } else {
      const ep = epingles();
      if (ep.length) {
        const garde = ep.reduce((s, e) => s + (e.garde || 0), 0);
        corps.push(el("h3", { class: "marge" }, "Épinglés sur cet appareil"),
          el("p", { class: "petit marge" }, `Lisibles hors ligne · ${taille(garde)} sur cet appareil`),
          el("div", { class: "papiers-liste" }, ...ep.map((e) => ligneDoc(parId.get(e.id) || { id: e.id, k: e.k, nom: e.nom, octets: e.octets, date: e.date, mots: "", ext: extension(e.nom) }, true))));
      }
      corps.push(el("h3", { class: "marge" }, "Dossiers"),
        el("p", { class: "petit marge" }, `${pluriel(docs.length, "document", "documents")} · index préparé le ${dateFr(creeIndex || "")}. `
          + "Épinglez les papiers importants pour les avoir sous la main, même sans réseau."));
    }
    const e = enfants[courant] || { sous: [], docs: [] };
    corps.push(el("div", { class: "papiers-liste" }, ...e.sous.map(ligneDossier), ...e.docs.map((x) => ligneDoc(x, false))));
    if (!e.sous.length && !e.docs.length) corps.push(el("p", { class: "petit marge" }, "Dossier vide."));
  }
  // tête fixe : le champ de recherche n'est jamais retiré de la page pendant la frappe (le clavier reste ouvert)
  if (tete.parentNode !== zone || liste.parentNode !== zone) zone.replaceChildren(tete, liste);
  liste.replaceChildren(...corps);
}
const tete = el("div", { class: "papiers-tete" }, champ), liste = el("div");

function ouvrirDocument(x) {
  ouvert = x;
  noter("papiers", `Document ouvert : ${x.nom}`);
  afficher();
  $("#vue-papiers").scrollTop = 0;
}
function fermerDocument() { numero++; liberer(); fermerPdf(); ouvert = null; btnEpingle = null; afficher(); }

function afficherDocument(zone) {
  const x = ouvert, t = typeDe(x.ext), n = ++numero;
  const ici = el("div", { class: "papier-contenu" }, el("p", { class: "petit marge" }, "Chargement du document…"));
  const lienOneDrive = el("a", { class: "bouton", target: "_blank", rel: "noopener noreferrer", "aria-disabled": "true" }, "Ouvrir dans OneDrive");
  graph(`/me/drive/items/${x.id}?select=id,webUrl`).then((it) => { lienOneDrive.href = it.webUrl; lienOneDrive.removeAttribute("aria-disabled"); })
    .catch((e) => { if (e.status === 404 && n === numero) message("Ce document n'est plus à cet endroit dans OneDrive (déplacé ou supprimé depuis la préparation de l'index)."); });
  btnEpingle = el("button", { onclick: () => (estEpingle(x.id) ? desepingler(x) : epingler(x)) });
  majEpingle();
  zone.replaceChildren(
    el("div", { class: "album-tete" }, el("button", { class: "icone", "aria-label": "Retour", onclick: fermerDocument }, "‹"), el("h2", {}, x.nom)),
    el("p", { class: "petit marge" }, [cheminDe(x.k) || "Papiers administratifs", dateFr(x.date), taille(x.octets)].filter(Boolean).join(" · ")),
    el("div", { class: "papier-actions marge" }, lienOneDrive,
      el("button", { onclick: () => envoyer(x) }, "Envoyer"),
      el("button", { onclick: () => enregistrer(x) }, "Télécharger"), btnEpingle),
    ici);
  montrerContenu(x, t, ici, n).catch((e) => {
    if (n !== numero) return;
    const horsLigne = !navigator.onLine || e.name === "TypeError";
    ici.replaceChildren(el("p", { class: "petit marge" }, e.status === 404 ? "Ce document n'est plus à cet endroit dans OneDrive (déplacé ou supprimé depuis la préparation de l'index)."
      : horsLigne ? "Pas de connexion : seuls les documents épinglés se lisent hors ligne." : "Aperçu impossible : " + messageErreur(e)));
  });
}

// ------------------------------------------------------------------ PDF.js (appareils sans lecteur PDF : Android)
// Chargé à la première ouverture d'un PDF (ou à l'épinglage), puis gardé pour le hors ligne par le service worker
// (cache « pf-ressources-v1 »). Pages dessinées à la demande, quand elles approchent de l'écran, et effacées quand
// elles s'en éloignent (un long document ne remplit pas la mémoire du téléphone).
const PDFJS = new URL("../lib/pdfjs/pdf.min.mjs", import.meta.url).href;
const PDFJS_TRAVAIL = new URL("../lib/pdfjs/pdf.worker.min.mjs", import.meta.url).href;
let pdfjs = null, pdfOuvert = null;
async function chargerPdfjs() {
  if (!pdfjs) {
    try {
      const m = await import(PDFJS);
      const r = await fetch(PDFJS_TRAVAIL);   // le fichier de travail passe aussi par le cache (hors ligne ensuite)
      if (!r.ok) throw new Error(`pdf.worker : ${r.status}`);
      m.GlobalWorkerOptions.workerSrc = PDFJS_TRAVAIL;
      pdfjs = m;
    } catch (e) { throw Object.assign(e instanceof Error ? e : new Error(String(e)), { lecteur: true }); }
  }
  return pdfjs;
}
function fermerPdf() { const d = pdfOuvert; pdfOuvert = null; d?.observateur?.disconnect(); d?.doc?.destroy().catch(() => {}); }

const ZOOMS = [1, 1.5, 2, 3];
async function lecteurPdf(b, ici, encore) {
  const lib = await chargerPdfjs();
  if (!encore()) return;
  fermerPdf();
  const doc = await lib.getDocument({ data: new Uint8Array(await b.arrayBuffer()), isEvalSupported: false, useSystemFonts: true }).promise;
  if (!encore()) { doc.destroy().catch(() => {}); return; }
  const etat = { doc, observateur: null };
  pdfOuvert = etat;
  const p1 = (await doc.getPage(1)).getViewport({ scale: 1 });
  let zoom = 0;
  const pages = el("div", { class: "papier-pages" });
  const cadres = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const c = el("div", { class: "papier-page", "data-page": String(i), "aria-label": `Page ${i} sur ${doc.numPages}` });
    c.style.aspectRatio = `${p1.width} / ${p1.height}`;   // corrigé au dessin si la page a un autre format
    cadres.push(c);
  }
  pages.append(...cadres);
  const dessinees = new Map();   // numéro de page → tâche de dessin
  async function dessiner(c) {
    const i = Number(c.dataset.page);
    if (dessinees.has(i) || pdfOuvert !== etat) return;
    const tache = { annulee: false, rendu: null };
    dessinees.set(i, tache);
    try {
      const page = await doc.getPage(i);
      const v1 = page.getViewport({ scale: 1 });
      c.style.aspectRatio = `${v1.width} / ${v1.height}`;
      const largeur = c.clientWidth || pages.clientWidth || 360;
      // netteté de l'écran, mais au plus 5 millions de points par page (mémoire du téléphone)
      const echelle = Math.min((largeur * Math.min(2, devicePixelRatio || 1)) / v1.width, Math.sqrt(5e6 / (v1.width * v1.height)));
      const v = page.getViewport({ scale: echelle });
      const toile = el("canvas", { width: String(Math.floor(v.width)), height: String(Math.floor(v.height)) });
      if (tache.annulee) return;
      tache.rendu = page.render({ canvasContext: toile.getContext("2d"), viewport: v });
      await tache.rendu.promise;
      if (!tache.annulee && pdfOuvert === etat) c.replaceChildren(toile);
    } catch (e) {
      if (e?.name !== "RenderingCancelledException" && pdfOuvert === etat) c.replaceChildren(el("p", { class: "petit marge" }, `Page ${i} illisible.`));
    }
  }
  function effacer(c) {
    const i = Number(c.dataset.page), tache = dessinees.get(i);
    if (!tache) return;
    tache.annulee = true;
    tache.rendu?.cancel();
    dessinees.delete(i);
    const t = c.querySelector("canvas");
    if (t) { t.width = t.height = 0; c.replaceChildren(); }   // libère la mémoire de l'image
  }
  etat.observateur = new IntersectionObserver((entrees) => {
    for (const e of entrees) (e.isIntersecting ? dessiner : effacer)(e.target);
  }, { root: $("#vue-papiers"), rootMargin: "1200px 0px" });   // la vue est la zone qui défile
  const zoomer = (d) => {
    zoom = Math.max(0, Math.min(ZOOMS.length - 1, zoom + d));
    pages.style.setProperty("--zoom", String(ZOOMS[zoom]));
    lblZoom.textContent = `${Math.round(ZOOMS[zoom] * 100)} %`;
    for (const c of cadres) effacer(c);
    etat.observateur.disconnect();
    for (const c of cadres) etat.observateur.observe(c);   // redessine ce qui est à l'écran, à la nouvelle taille
  };
  const lblZoom = el("span", { class: "petit", "aria-live": "polite" }, "100 %");
  const barre = el("div", { class: "papier-pdf-barre marge" },
    el("span", { class: "petit" }, doc.numPages > 1 ? `${doc.numPages} pages` : "1 page"),
    el("button", { class: "icone", "aria-label": "Réduire", onclick: () => zoomer(-1) }, "−"), lblZoom,
    el("button", { class: "icone", "aria-label": "Agrandir", onclick: () => zoomer(1) }, "+"));
  ici.replaceChildren(barre, el("div", { class: "papier-pages-cadre" }, pages));
  for (const c of cadres) etat.observateur.observe(c);
}

async function montrerContenu(x, t, ici, n) {
  const encore = () => n === numero;
  if (t === "image" || t === "vignette") {
    const b = await contenu(x, t === "image" ? "fichier" : "vignette");
    if (encore()) ici.replaceChildren(el("img", { class: "papier-image", src: objet(b), alt: x.nom }));
    return;
  }
  if (t === "pdf" || t === "office") {
    const sorte = t === "pdf" ? "fichier" : "pdf";
    if (pdfAffichable()) {
      if (t === "office") ici.replaceChildren(el("p", { class: "petit marge" }, "Conversion en PDF par OneDrive…"));
      const b = await contenu(x, sorte);
      if (encore()) ici.replaceChildren(el("iframe", { class: "papier-pdf", src: objet(b) + "#view=FitH", title: x.nom }));
      return;
    }
    // Android : pas de lecteur PDF dans le navigateur → PDF.js (lib/pdfjs, accord du 2026-11-29), page par page
    if (t === "office") ici.replaceChildren(el("p", { class: "petit marge" }, "Conversion en PDF par OneDrive…"));
    const b = await contenu(x, sorte);
    if (!encore()) return;
    let raison;
    try { await lecteurPdf(b, ici, encore); return; }
    catch (e) {
      if (!encore()) return;
      raison = e?.name === "PasswordException" ? "Ce PDF est protégé par un mot de passe."
        : e?.lecteur ? "L'afficheur de PDF n'est pas encore gardé sur cet appareil (il se charge à la première ouverture avec du réseau)."
        : "L'application n'arrive pas à afficher ce PDF.";
      console.warn("PDF.js : aperçu de la première page à la place", e);
    }
    // repli : aperçu de la première page, document complet par OneDrive ou une autre application du téléphone
    const complet = el("button", { class: "principal", onclick: async () => {
      complet.disabled = true;
      try { await partagerFichier(b, t === "office" ? x.nom.replace(/\.[^.]+$/, "") + ".pdf" : x.nom); }
      catch (e) { message("Ouverture impossible : " + messageErreur(e)); }
      complet.disabled = false;
    } }, "Ouvrir le PDF complet");
    ici.replaceChildren(el("p", { class: "petit marge" }, raison + " Pour tout le document : « Ouvrir dans OneDrive », "
      + "ou « Ouvrir le PDF complet » (avec l'application de lecture PDF du téléphone)."), el("div", { class: "marge" }, complet));
    try {
      const v = await contenu(x, "vignette");
      if (encore()) ici.append(el("img", { class: "papier-image", src: objet(v), alt: "Première page de " + x.nom }));
    } catch { if (encore()) ici.append(el("p", { class: "petit marge" }, "Pas d'aperçu de la première page pour ce document.")); }
    return;
  }
  if (t === "texte") {
    const b = await contenu(x, "fichier");
    const texte = b.size > 2e6 ? (await b.slice(0, 2e6).text()) + "\n…" : await b.text();
    if (encore()) ici.replaceChildren(el("pre", { class: "papier-texte-brut" }, texte));
    return;
  }
  if (t === "son") {
    const b = await contenu(x, "fichier");
    if (encore()) ici.replaceChildren(el("audio", { controls: true, src: objet(b), class: "papier-son" }));
    return;
  }
  ici.replaceChildren(el("p", { class: "petit marge" }, `Pas d'aperçu pour ce type de fichier${x.ext ? ` (.${x.ext})` : ""} : « Ouvrir dans OneDrive » ou « Télécharger ».`));
}

async function envoyer(x) {
  try {
    message(`Préparation de « ${x.nom} »…`);
    const r = await partagerFichier(await contenu(x, "fichier"), x.nom);
    message(r === "partage" ? "Document envoyé." : r === "telechargement" ? "Document téléchargé sur l'appareil." : "Envoi annulé.", null, null, 2500);
    if (r !== "annule") noter("papiers", `Document ${r === "partage" ? "envoyé (partage)" : "téléchargé"} : ${x.nom}`);
  } catch (e) { message("Envoi impossible : " + messageErreur(e)); }
}
async function enregistrer(x) {
  try {
    message(`Téléchargement de « ${x.nom} »…`);
    telechargerBlob(await contenu(x, "fichier"), x.nom);
    message("Document téléchargé sur l'appareil.", null, null, 2500);
    noter("papiers", `Document téléchargé : ${x.nom}`);
  } catch (e) { message("Téléchargement impossible : " + messageErreur(e)); }
}

// « Retour » d'Android dans l'onglet : ferme le document, puis efface la recherche, puis remonte d'un dossier.
export function fermerHaut() {
  if (!estOuvert()) return false;
  if (ouvert) { fermerDocument(); return "document"; }
  if (texteRecherche) { texteRecherche = champ.value = ""; afficherListe(); return "recherche"; }
  if (courant !== 0 && dossiers[courant]) { courant = Math.max(0, dossiers[courant].parent); afficherListe(); return "dossier"; }
  return false;
}
// En quittant l'onglet, le document est libéré : il sera réaffiché au retour (audit n° 1 du 29/11 : sinon il restait
// vide ou sur « Chargement… »). Le journal d'activité ne le note qu'à l'ouverture (ouvrirDocument), pas au retour.
export function quitter() { numero++; liberer(); fermerPdf(); affiche = null; }
