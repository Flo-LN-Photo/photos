// Paniers d'album (demande du 2026-11-29) : mettre des photos de côté pour un album photo à faire sur un site
// spécialisé, sans toucher aux originaux.
//  - Plusieurs albums nommés, les mêmes sur les 3 appareils : un fichier partagé « albums.json » dans le dossier
//    d'application OneDrive. Chaque changement est une opération (créer, ajouter, retirer, ordonner, renommer,
//    supprimer, préparation) ; si un autre appareil a écrit entre-temps (412), on relit le fichier et on rejoue
//    ses propres opérations dessus : rien n'est perdu. Opérations pas encore écrites gardées sur l'appareil.
//  - Ajout depuis la sélection de la grille ou la visionneuse ; onglet « Albums » pour parcourir, retirer, réordonner.
//  - « Préparer l'album » : copie des photos, dans l'ordre (« 001 - … »), dans un dossier OneDrive « Albums/<nom> »
//    (hors du dossier Images : les copies n'apparaissent pas dans la grille), à la taille d'origine (copie faite par
//    OneDrive, rien ne transite par l'appareil) ou réduite à 2 048 px (JPEG sans les informations GPS). « Supprimer
//    cette copie » met ce dossier à la corbeille OneDrive (seulement un dossier créé ainsi, vérifié avant).
import { graph, ecrireFichierAppli, lireJsonAppli, dossierRacine, envoyerPetit, envoyerParSession, copierDansDossier } from "./graph.js";
import { etat } from "./donnees.js";
import * as mini from "./miniatures.js";
import { $, el, nf, pluriel, quand, nomFichier } from "./outils.js";
import { noter } from "./activite.js";

const FICHIER = "albums.json";
const CLE_ATTENTE = "pf.albumsAttente";
let donnees = { version: 1, albums: {} }, eTag = null, charge = false;
let attente = (() => { try { return JSON.parse(localStorage.getItem(CLE_ATTENTE)) || []; } catch { return []; } })();
let message = () => {}, messageErreur = (e) => String(e), confirmer = async () => false, retour = () => {}, ouvrirDans = () => {}, estOuvert = () => false;
export function installer(o) { ({ message, messageErreur, confirmer, retour, ouvrirDans, estOuvert } = o); }

// ------------------------------------------------------------------ données
function appliquer(d, op) {
  const a = d.albums[op.id];
  const maintenant = op.date;
  switch (op.type) {
    case "creer": if (!a) d.albums[op.id] = { nom: op.nom, cree: maintenant, modifie: maintenant, photos: [] }; return;
    case "supprimer": delete d.albums[op.id]; return;
  }
  if (!a) return;   // album supprimé ailleurs entre-temps : l'opération n'a plus d'objet
  a.modifie = maintenant;
  if (op.type === "ajouter") { const s = new Set(a.photos); for (const id of op.photos) if (!s.has(id)) { a.photos.push(id); s.add(id); } }
  if (op.type === "retirer") { const s = new Set(op.photos); a.photos = a.photos.filter((id) => !s.has(id)); }
  if (op.type === "ordre") {   // ordre voulu ; les photos ajoutées ailleurs entre-temps restent, à la fin
    const s = new Set(a.photos), vues = new Set();
    a.photos = [...op.photos.filter((id) => s.has(id) && !vues.has(id) && vues.add(id)), ...a.photos.filter((id) => !vues.has(id))];
  }
  if (op.type === "renommer") a.nom = op.nom;
  if (op.type === "preparation") a.preparation = op.info;
}
// Opérations pas encore écrites, gardées sur l'appareil. La clé est relue et fusionnée avant chaque écriture : deux
// onglets ne s'effacent pas leurs opérations (audit M3) ; chaque opération a un numéro unique (« n »).
const ecrites = new Set();
function garderAttente() {
  try {
    const vus = new Set(attente.map((o) => o.n));
    for (const o of JSON.parse(localStorage.getItem(CLE_ATTENTE) || "[]")) {
      if (o.n && !vus.has(o.n) && !ecrites.has(o.n)) { attente.push(o); appliquer(donnees, o); vus.add(o.n); }
    }
    localStorage.setItem(CLE_ATTENTE, JSON.stringify(attente));
  } catch { /* rien */ }
}

export async function charger() {
  try {
    const r = await lireJsonAppli(FICHIER);
    donnees = r.donnees?.albums ? r.donnees : { version: 1, albums: {} };
    eTag = r.eTag;
  } catch (e) { if (e.status !== 404) throw e; donnees = { version: 1, albums: {} }; eTag = null; }
  attente = attente.filter((o) => o.n);   // opérations d'une version antérieure, sans numéro : abandonnées
  for (const op of attente) appliquer(donnees, op);
  charge = true;
  if (attente.length) ecrire().catch(() => {});
  if (estOuvert()) afficher();
}
// Retour au premier plan ou du réseau (audit M2) : albums relus (changements des autres appareils), opérations en
// attente rejouées et réécrites. Rien pendant une écriture ou une préparation.
export function rafraichir() { if (!ecriture && !prepaEnCours) charger().catch((e) => console.warn("albums", e)); }

let ecriture = null, relance = false;
function ecrire() {
  if (ecriture) { relance = true; return ecriture; }
  ecriture = (async () => {
    try {
      do {
        relance = false;
        const ops = [...attente];
        if (!ops.length) break;
        try {
          eTag = (await ecrireFichierAppli(FICHIER, JSON.stringify(donnees), eTag, { creation: !eTag })).eTag || null;
        } catch (e) {
          if (e.status !== 412 && e.status !== 409) throw e;
          // écrit par un autre appareil entre-temps : relire, rejouer mes opérations, réécrire
          const r = await lireJsonAppli(FICHIER);
          donnees = r.donnees?.albums ? r.donnees : { version: 1, albums: {} };
          for (const op of attente) appliquer(donnees, op);
          eTag = (await ecrireFichierAppli(FICHIER, JSON.stringify(donnees), r.eTag)).eTag || null;
        }
        for (const o of ops) ecrites.add(o.n);
        attente = attente.filter((o) => !ecrites.has(o.n));
        garderAttente();
      } while (relance || attente.length);
    } finally { ecriture = null; }
  })();
  return ecriture;
}
function operation(op) {
  if (op.type !== "creer" && !donnees.albums[op.id]) {   // supprimé sur un autre appareil (audit M2)
    message("Cet album n'existe plus : il a été supprimé sur un autre appareil.");
    if (estOuvert()) afficher();
    return false;
  }
  op.date = new Date().toISOString();
  op.n = nouvelId();
  // journal d'activité : nom de l'album (avant l'opération, pour « supprimer ») et ce qui est fait
  const nomAlbum = (op.type === "creer" ? op.nom : donnees.albums[op.id]?.nom) || "?";
  const quoi = { creer: "créé", supprimer: "supprimé (la liste seulement)", ajouter: `${pluriel(op.photos?.length || 0, "photo ajoutée", "photos ajoutées")}`,
    retirer: `${pluriel(op.photos?.length || 0, "photo retirée", "photos retirées")}`, ordre: "réordonné", renommer: `renommé en « ${op.nom} »`,
    preparation: op.info ? `préparé dans « Albums/${op.info.nom} » (${op.info.n} copies, ${op.info.taille === "2048" ? "réduites" : "taille d'origine"}${op.info.echecs ? `, ${op.info.echecs} en échec` : ""})` : "copie préparée effacée" }[op.type];
  noter("album", `Album « ${nomAlbum} » : ${quoi}`, ["ajouter", "retirer"].includes(op.type) ? { photos: op.photos } : {});
  appliquer(donnees, op);
  attente.push(op);
  garderAttente();
  ecrire().catch((e) => { console.warn("albums", e); message(`Albums : changement gardé sur cet appareil, pas encore dans OneDrive (${messageErreur(e)}).`); });
  if (estOuvert()) afficher();
  return true;
}
const nouvelId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const liste = () => Object.entries(donnees.albums).map(([id, a]) => ({ id, ...a })).sort((a, b) => (b.modifie || "").localeCompare(a.modifie || ""));
const presentes = (a) => a.photos.map((id) => etat.parId.get(id)).filter(Boolean);
export const contient = (id) => Object.values(donnees.albums).some((a) => a.photos.includes(id));
let dernierAlbum = (() => { try { return localStorage.getItem("pf.dernierAlbum") || ""; } catch { return ""; } })();
function retenir(id) { dernierAlbum = id; try { localStorage.setItem("pf.dernierAlbum", id); } catch { /* rien */ } }

// ------------------------------------------------------------------ choix d'un album (depuis la grille ou la visionneuse)
let choixIds = [], choixApres = () => {};
export function choisir(ids, apres = () => {}) {
  if (!ids.length) return;
  choixIds = ids; choixApres = apres;
  dessinerChoix();
  $("#choix-album").showModal();
}
function dessinerChoix() {
  const n = choixIds.length;
  const albums = liste().sort((a, b) => (a.id === dernierAlbum ? -1 : b.id === dernierAlbum ? 1 : 0));
  $("#choix-album-texte").textContent = (n > 1 ? `${nf.format(n)} photos choisies. ` : "")
    + (albums.length ? "Touchez un album pour y ajouter " + (n > 1 ? "ces photos" : "cette photo") + (n === 1 ? " (ou l'en retirer si elle y est déjà)." : ".") : "Aucun album : créez-en un.")
    + (charge ? "" : " (Albums des autres appareils en cours de lecture…)");
  $("#choix-album-liste").replaceChildren(...albums.map((a) => {
    const dedans = n === 1 && a.photos.includes(choixIds[0]);
    return el("button", { class: dedans ? "dedans" : "", onclick: () => {
      if (dedans) { if (operation({ type: "retirer", id: a.id, photos: choixIds })) message(`Retirée de « ${a.nom} ».`, null, null, 3000); }
      else if (operation({ type: "ajouter", id: a.id, photos: choixIds })) message(`${n > 1 ? nf.format(n) + " photos ajoutées" : "Ajoutée"} à « ${a.nom} ».`, null, null, 3000);
      retenir(a.id);
      fermerChoix(true);
    } }, el("span", {}, (dedans ? "✓ " : "") + a.nom), el("small", {}, pluriel(a.photos.length, "photo", "photos")));
  }));
  $("#choix-album-nom").value = "";
}
function fermerChoix(fait) { $("#choix-album").close(); if (fait) choixApres(); }
$("#choix-album-fermer").addEventListener("click", () => fermerChoix(false));
$("#choix-album-creer").addEventListener("click", () => {
  const nom = $("#choix-album-nom").value.trim().replace(/\s+/g, " ").slice(0, 60);
  if (!nom) { $("#choix-album-nom").focus(); return; }
  const id = nouvelId();
  operation({ type: "creer", id, nom });
  operation({ type: "ajouter", id, photos: choixIds });
  retenir(id);
  message(`Album « ${nom} » créé, ${pluriel(choixIds.length, "photo ajoutée", "photos ajoutées")}.`, null, null, 3000);
  fermerChoix(true);
});
$("#choix-album-nom").addEventListener("keydown", (e) => { if (e.key === "Enter") $("#choix-album-creer").click(); });

// ------------------------------------------------------------------ onglet Albums
// Historique (audit I3) : ouvrir un album n'ajoute pas d'entrée. Le « retour » d'Android, quand l'onglet Albums montre
// un album, le referme (fermerHaut rend « album » ; app.js remet alors l'entrée de l'onglet). Un album ouvert dans un
// onglet quitté ne retient donc aucun retour.
let ouvertId = null, reordonner = false, prepaOuverte = false;
export function fermerHaut() {
  if ($("#choix-album").open) { fermerChoix(false); return "choix"; }
  if (ouvertId && estOuvert()) { fermerAlbum(); return "album"; }
  return false;
}
function fermerAlbum() { ouvertId = null; reordonner = false; prepaOuverte = false; if (estOuvert()) afficher(); }
export function apresVisionneuse() { if (estOuvert()) afficher(); }
function ouvrirAlbum(id) { if (!prepaEnCours) prepaTexte = ""; ouvertId = id; reordonner = false; prepaOuverte = false; afficher(); }
// Visionneuse ouverte depuis un album : « Retirer de l'album » (audit I8 ; l'original reste dans OneDrive).
export function retirerDeLAlbumOuvert(id) {
  const a = ouvertId && donnees.albums[ouvertId];
  if (!a || !a.photos.includes(id)) return false;
  const avant = a.photos.slice(), albumId = ouvertId;
  if (!operation({ type: "retirer", id: ouvertId, photos: [id] })) return false;
  message(`Retirée de « ${a.nom} » (la photo reste dans OneDrive).`, "Annuler", () => {
    if (operation({ type: "ajouter", id: albumId, photos: [id] })) operation({ type: "ordre", id: albumId, photos: avant });   // à sa place
  }, 8000);
  return true;
}
export const albumOuvert = () => (ouvertId && donnees.albums[ouvertId] ? donnees.albums[ouvertId].nom : null);

// vignettes des albums : taille distincte de celles de la grille (que la grille retire de la file en défilant, audit M1)
const TAILLE_VIGNETTE = "c320x320_crop";
function vignette(p, cls, contenu = []) {
  const b = el("button", { class: cls + (p.ty === "v" ? " video" : ""), "aria-label": p.nom }, ...contenu);
  mini.demander(p.id, (u) => { if (u) b.style.backgroundImage = `url("${u}")`; }, TAILLE_VIGNETTE);
  return b;
}

export function afficher() {
  const zone = $("#vue-albums");
  if (ouvertId && !donnees.albums[ouvertId]) ouvertId = null;
  if (!ouvertId) {
    const albums = liste();
    zone.replaceChildren(
      el("p", { class: "petit marge" }, "Mettez des photos de côté pour un album photo, sans toucher aux originaux : choisissez des photos dans la grille "
        + "(appui long) puis « Album », ou touchez le signet dans la visionneuse. Les albums sont les mêmes sur tous vos appareils."
        + (charge ? "" : " Lecture des albums dans OneDrive…")),
      el("div", { class: "albums" }, ...albums.map((a) => {
        const ph = presentes(a);
        const couv = el("span", { class: "couverture" });
        if (ph[0]) mini.demander(ph[0].id, (u) => { if (u) couv.style.backgroundImage = `url("${u}")`; }, TAILLE_VIGNETTE);
        return el("button", { class: "album-carte", onclick: () => ouvrirAlbum(a.id) }, couv, el("span", {}, a.nom),
          el("small", {}, pluriel(ph.length, "photo", "photos") + (a.preparation ? " · préparé" : "")));
      }), el("button", { class: "album-carte", onclick: () => {
        const nom = prompt("Nom du nouvel album :", "");
        if (!nom || !nom.trim()) return;
        const id = nouvelId();
        operation({ type: "creer", id, nom: nom.trim().slice(0, 60) });
        retenir(id);
      } }, el("span", { class: "couverture", style: "display:grid;place-items:center;font-size:40px" }, "＋"), el("span", {}, "Nouvel album"))));
    return;
  }
  const a = { id: ouvertId, ...donnees.albums[ouvertId] };
  const ph = presentes(a), manquantes = a.photos.length - ph.length;
  // réordonner (audit M7) : ◀ ▶ d'un rang, ou « n° » pour placer directement à un rang ; ✕ avec « Annuler »
  const placer = (i, j) => {
    const ids = ph.map((p) => p.id);
    j = Math.max(0, Math.min(ids.length - 1, j));
    if (j === i) return;
    const [x] = ids.splice(i, 1);
    ids.splice(j, 0, x);
    operation({ type: "ordre", id: a.id, photos: ids });
  };
  const retirer = (p) => {
    const avant = a.photos.slice();
    if (operation({ type: "retirer", id: a.id, photos: [p.id] })) {
      message("Retirée de l'album (la photo reste dans OneDrive).", "Annuler", () => {
        if (operation({ type: "ajouter", id: a.id, photos: [p.id] })) operation({ type: "ordre", id: a.id, photos: avant });
      }, 8000);
    }
  };
  zone.replaceChildren(
    el("div", { class: "album-tete" },
      el("button", { class: "icone", "aria-label": "Retour aux albums", onclick: fermerAlbum }, "‹"),
      el("h2", {}, a.nom),
      el("button", { onclick: () => {
        const nom = prompt("Nouveau nom de l'album :", a.nom);
        if (nom && nom.trim() && nom.trim() !== a.nom) operation({ type: "renommer", id: a.id, nom: nom.trim().slice(0, 60) });
      } }, "Renommer"),
      el("button", { class: reordonner ? "principal" : "", "aria-pressed": String(reordonner), onclick: () => { reordonner = !reordonner; afficher(); } }, reordonner ? "Terminer" : "Réordonner"),
      el("button", { class: "principal", onclick: () => { prepaOuverte = !prepaOuverte; afficher(); } }, "Préparer l'album…"),
      el("button", { disabled: telechEnCours || !ph.length, onclick: () => telecharger(a, ph, false) }, "Tout télécharger"),
      ...(typeof window.showDirectoryPicker === "function"
        ? [el("button", { disabled: telechEnCours || !ph.length, title: "Dans un dossier choisi (reprise possible après une coupure)", onclick: () => telecharger(a, ph, true) }, "… dans un dossier")] : []),
      el("button", { class: "danger", onclick: async () => {
        if (await confirmer({ titre: `Supprimer l'album « ${a.nom} » ?`, bouton: "Supprimer l'album",
          texte: "Seule la liste est supprimée, sur tous les appareils : les photos restent dans OneDrive."
            + (a.preparation ? " La copie déjà préparée dans OneDrive (dossier Albums) n'est pas touchée : supprimez-la d'abord si vous n'en avez plus besoin." : "") })) {
          operation({ type: "supprimer", id: a.id }); fermerAlbum();
        }
      } }, "Supprimer")),
    el("p", { class: "petit marge" }, pluriel(ph.length, "photo", "photos") + (manquantes ? ` (${pluriel(manquantes, "n'est plus dans OneDrive", "ne sont plus dans OneDrive")})` : "")
      + (reordonner ? " · ◀ ▶ déplacent une photo d'un rang, son numéro la place directement à un rang, ✕ la retire de l'album (l'original reste)." : " · touchez une photo pour la voir.")),
    ...(telechTexte ? [infoTelech] : []),
    ...(prepaOuverte ? [panneauPreparation(a, ph)] : []),
    el("div", { class: "album-photos" }, ...ph.map((p, i) => reordonner
      ? vignette(p, "album-photo", [el("span", { class: "rang", role: "button", "aria-label": `Placer à un autre rang (actuellement ${i + 1})`, onclick: (e) => {
        e.stopPropagation();
        const n = parseInt(prompt(`Nouveau rang pour cette photo (1 à ${ph.length}) :`, String(i + 1)) || "", 10);
        if (n >= 1) placer(i, n - 1);
      } }, String(i + 1)), el("span", { class: "outils" },
        el("span", { role: "button", "aria-label": "Plus tôt", onclick: (e) => { e.stopPropagation(); placer(i, i - 1); } }, "◀"),
        el("span", { role: "button", "aria-label": "Retirer de l'album", onclick: (e) => { e.stopPropagation(); retirer(p); } }, "✕"),
        el("span", { role: "button", "aria-label": "Plus tard", onclick: (e) => { e.stopPropagation(); placer(i, i + 1); } }, "▶"))])
      : (() => { const b = vignette(p, "album-photo", [el("span", { class: "rang" }, String(i + 1))]); b.addEventListener("click", () => ouvrirDans(ph, i)); return b; })())),
  );
}

// ------------------------------------------------------------------ téléchargement sur l'appareil (2026-12-13)
// « Tout télécharger » (demande : « un bouton pour tout télécharger sur l'appareil, en l'occurrence mon PC ») : fichiers
// d'origine, dans l'ordre de l'album (« 001 - … »). Navigateur qui sait écrire dans un dossier (Chrome, Edge sur PC) : on
// choisit un dossier, un sous-dossier au nom de l'album y est créé, les fichiers déjà présents à la même taille sont
// sautés (relance après une coupure). Sinon : un téléchargement par fichier, dans « Téléchargements ».
let telechEnCours = false, telechTexte = "";
const infoTelech = el("p", { class: "petit marge", "aria-live": "polite" });
// Retour du 2026-12-13 : Chrome refuse de choisir « Téléchargements » lui-même (« fichiers système ») ; le bouton principal
// envoie donc tout droit dans Téléchargements, le choix d'un dossier reste à côté (sous-dossier à créer dans la fenêtre).
async function telecharger(a, ph, dansDossier) {
  if (telechEnCours || !ph.length) return;
  const total = ph.reduce((s, x) => s + (x.taille || 0), 0);
  const parDossier = dansDossier && typeof window.showDirectoryPicker === "function";
  const prefixe = nomFichier(a.nom);
  if (!(await confirmer({ titre: "Tout télécharger sur cet appareil ?", bouton: parDossier ? "Choisir le dossier" : "Télécharger", danger: false,
    texte: `${pluriel(ph.length, "fichier", "fichiers")} à la taille d'origine, environ ${mo(total)}, dans l'ordre de l'album. `
      + (parDossier ? `Choisissez ensuite un dossier HORS de OneDrive. Chrome refuse « Téléchargements » lui-même : créez-y un dossier (« Nouveau dossier ») et choisissez-le. Un dossier « ${prefixe} » y est créé.`
        : `Ils arrivent un par un dans le dossier Téléchargements, nommés « ${prefixe} 001 - … ». Le navigateur demande une fois d'autoriser plusieurs téléchargements : acceptez.`) }))) return;
  let rep = null;
  if (parDossier) {
    try { rep = await window.showDirectoryPicker({ id: "pf-album", mode: "readwrite", startIn: "downloads" }); }
    catch (e) { if (e.name === "AbortError") return; message("Dossier impossible à ouvrir : " + messageErreur(e) + "."); return; }
    rep = await rep.getDirectoryHandle(nomFichier(a.nom), { create: true });
  }
  if (!(await sessionPrete())) return;
  telechEnCours = true;
  const montrer = (t) => { telechTexte = t; infoTelech.textContent = t; if (estOuvert() && ouvertId === a.id && !infoTelech.isConnected) afficher(); };
  let verrou = null;
  try { verrou = await navigator.wakeLock?.request("screen"); } catch { /* refusé : tant pis */ }
  const chiffres = Math.max(3, String(ph.length).length);
  let faits = 0, deja = 0, echecs = 0, k = 0;
  const une = async (p, i) => {
    const nom = `${String(i + 1).padStart(chiffres, "0")} - ${nomFichier(p.nom)}`;
    try {
      if (rep) {
        try {
          const f = await (await rep.getFileHandle(nom)).getFile();
          if (p.taille && f.size === p.taille) { deja++; return; }
        } catch { /* absent : à télécharger */ }
      }
      const it = await graph(`/me/drive/items/${p.id}?select=id,@microsoft.graph.downloadUrl`);
      if (!it["@microsoft.graph.downloadUrl"]) throw new Error("adresse de téléchargement absente");
      const r = await fetch(it["@microsoft.graph.downloadUrl"]);
      if (!r.ok) throw new Error(`téléchargement ${r.status}`);
      if (rep) {
        const w = await (await rep.getFileHandle(nom, { create: true })).createWritable();
        await r.body.pipeTo(w);   // écrit au fil de l'eau (vidéos comprises), fichier fermé à la fin
      } else {
        const u = URL.createObjectURL(await r.blob());
        const lien = el("a", { href: u, download: `${prefixe} ${nom}`, style: "display:none" });
        document.body.append(lien); lien.click(); lien.remove();
        setTimeout(() => URL.revokeObjectURL(u), 60000);
        await new Promise((ok) => setTimeout(ok, 400));
      }
      faits++;
    } catch (e) { echecs++; console.warn("téléchargement album", p.nom, e); }
    finally { montrer(`Téléchargement : ${nf.format(faits + deja + echecs)} / ${nf.format(ph.length)}${echecs ? ` (${echecs} en échec)` : ""}…`); }
  };
  try {
    montrer("Téléchargement…");
    const travail = async () => { while (k < ph.length) { const i = k++; await une(ph[i], i); } };
    await Promise.all(rep ? [travail(), travail(), travail()] : [travail(), travail()]);
    const bilan = `Téléchargé : ${pluriel(faits, "fichier", "fichiers")}${deja ? `, ${deja} déjà là` : ""}${echecs ? `, ${echecs} en échec (relancez : seuls les manquants seront repris)` : ""}`
      + (rep ? ` dans le dossier « ${rep.name} ».` : " dans Téléchargements.");
    montrer(bilan);
    message(bilan, null, null, 10000);
    noter("album", `Album « ${a.nom} » téléchargé sur l'appareil : ${faits} fichiers, ${deja} déjà là, ${echecs} en échec`);
  } finally { telechEnCours = false; verrou?.release?.().catch(() => {}); if (estOuvert()) afficher(); }
}

// ------------------------------------------------------------------ préparation (copie dans OneDrive)
// Choix de taille et avancement gardés dans le module : un rafraîchissement de l'écran ne les perd pas (audit M5).
let prepaEnCours = false, prepaTaille = "origine", prepaTexte = "";
const info = el("p", { class: "petit", "aria-live": "polite" });
let sessionPrete = async () => true;   // fournie par app.js : session Microsoft valable avant une action longue
export function avantActionLongue(f) { sessionPrete = f; }
const mo = (o) => `${nf.format(Math.round(o / 1e5) / 10)} Mo`;
function panneauPreparation(a, ph) {
  const p = a.preparation;
  info.textContent = prepaTexte;
  const radio = (v, lib) => {
    const i = el("input", { type: "radio", name: "prepa-taille", value: v, checked: prepaTaille === v });
    i.addEventListener("change", () => { prepaTaille = v; });
    return el("label", {}, i, lib);
  };
  const choixTaille = el("div", { class: "choix" },
    radio("origine", `Taille d'origine (copie faite par OneDrive, ${mo(ph.reduce((s, x) => s + (x.taille || 0), 0))})`),
    radio("2048", "Réduite, 2 048 px (plus léger, sans GPS)"));
  return el("div", { class: "album-prepa" },
    el("b", {}, "Préparer l'album"),
    el("span", { class: "petit" }, `Les photos sont copiées, dans l'ordre de l'album, dans le dossier OneDrive « Albums/${nomFichier(a.nom)} », prêt à envoyer sur le site de l'album. `
      + "Les originaux ne changent pas. Les vidéos sont toujours copiées telles quelles."),
    p ? el("p", { class: "petit" }, `Copie préparée le ${quand(p.date)} : ${pluriel(p.n, "fichier", "fichiers")}${p.echecs ? `, ${p.echecs} en échec` : ""}, ${p.taille === "2048" ? "réduite" : "taille d'origine"}.`) : null,
    p ? el("div", { class: "ligne-outils" },
      el("button", { onclick: () => ouvrirLien(p) }, "Ouvrir le dossier dans OneDrive"),
      el("button", { class: "danger", onclick: () => supprimerCopie(a) }, "Supprimer cette copie")) : null,
    choixTaille,
    el("div", { class: "ligne-outils" }, el("button", { class: "principal", disabled: prepaEnCours || !ph.length, onclick: () => preparer(a, ph) },
      p ? "Préparer à nouveau" : `Préparer (${pluriel(ph.length, "photo", "photos")})`)),
    info);
}
async function ouvrirLien(p) {
  try {
    const it = await graph(`/me/drive/items/${p.dossierId}?select=webUrl`);
    window.open(it.webUrl, "_blank", "noopener");
  } catch (e) { message("Impossible d'ouvrir le dossier : " + messageErreur(e) + "."); }
}
// Ne met à la corbeille qu'un dossier situé directement dans « Albums », à la racine du OneDrive (vérifié avant).
async function supprimerCopie(a) {
  const p = a.preparation;
  if (!p) return;
  let it;
  try { it = await graph(`/me/drive/items/${p.dossierId}?select=id,name,folder,parentReference`); }
  catch (e) { if (e.status === 404) { operation({ type: "preparation", id: a.id, info: null }); message("Cette copie n'existe plus dans OneDrive."); return; } throw e; }
  if (!it.folder || !/^\/drive\/root:\/Albums$/i.test(it.parentReference?.path || "")) { message("Ce dossier n'est pas une copie d'album : rien n'est supprimé."); return; }
  // seulement si le dossier ne contient que les copies faites par l'outil (« 001 - … ») : un fichier ajouté à la main
  // n'est jamais emporté (audit M6)
  let enfants = [];
  try {
    for (let u = `/me/drive/items/${it.id}/children?select=name,folder&top=999`; u;) { const r = await graph(u); enfants.push(...(r.value || [])); u = r["@odata.nextLink"]; }
  } catch (e) { message("Contenu du dossier illisible : " + messageErreur(e) + ". Rien n'est supprimé."); return; }
  const etrangers = enfants.filter((x) => x.folder || !/^\d{3,} - /.test(x.name));
  if (etrangers.length) {
    message(`Ce dossier contient ${pluriel(etrangers.length, "élément qui ne vient", "éléments qui ne viennent")} pas de l'outil (par exemple « ${etrangers[0].name} ») : rien n'est supprimé. Supprimez-le depuis OneDrive si besoin.`, null, null, 15000);
    return;
  }
  if (!(await confirmer({ titre: "Supprimer la copie préparée ?", bouton: "Mettre à la corbeille",
    texte: `Le dossier « Albums/${it.name} » (${pluriel(enfants.length, "copie", "copies")}) part dans la corbeille de OneDrive. Ce ne sont que des copies : les photos d'origine et l'album restent.` }))) return;
  try {
    await graph(`/me/drive/items/${it.id}`, { method: "DELETE" });
    noter("album", `Copie préparée « Albums/${it.name} » mise à la corbeille de OneDrive (${pluriel(enfants.length, "copie", "copies")})`);
    operation({ type: "preparation", id: a.id, info: null });
    message("Copie mise à la corbeille de OneDrive.");
  } catch (e) { message("Suppression impossible : " + messageErreur(e) + "."); }
}

async function preparer(a, ph) {
  if (prepaEnCours) return;
  const taille = prepaTaille;
  // volume annoncé avant de commencer (audit M4) : taille d'origine = place prise en plus dans OneDrive ;
  // réduite = miniatures téléchargées puis renvoyées par cet appareil
  const total = ph.reduce((s, x) => s + (x.taille || 0), 0);
  const nbVideos = ph.filter((x) => x.ty === "v").length;
  if (!(await confirmer({ titre: a.preparation ? "Préparer à nouveau ?" : "Préparer l'album ?", bouton: "Préparer", danger: false,
    texte: `${pluriel(ph.length, "photo copiée", "photos copiées")} dans « Albums/${nomFichier(a.nom)} » `
      + (taille === "origine" ? `à la taille d'origine : environ ${mo(total)} de plus dans OneDrive (copie faite par OneDrive, rien ne passe par cet appareil).`
        : `réduites à 2 048 px (environ 0,5 à 1 Mo chacune, envoyées par cet appareil)${nbVideos ? ` ; ${pluriel(nbVideos, "vidéo copiée", "vidéos copiées")} telle${nbVideos > 1 ? "s" : ""} quelle${nbVideos > 1 ? "s" : ""}` : ""}.`)
      + (a.preparation ? " Un nouveau dossier est créé à côté de l'ancien, qui n'est pas supprimé." : "") }))) return;
  if (!(await sessionPrete())) return;
  prepaEnCours = true;
  const montrer = (t) => { prepaTexte = t; info.textContent = t; };
  let verrou = null;
  try { verrou = await navigator.wakeLock?.request("screen"); } catch { /* refusé : tant pis */ }
  try {
    montrer("Création du dossier dans OneDrive…");
    const racine = await dossierRacine("Albums");
    const dossier = await graph(`/me/drive/items/${racine.id}/children`, { method: "POST", rejouable: false,
      body: { name: nomFichier(a.nom), folder: {}, "@microsoft.graph.conflictBehavior": "rename" } });
    const chiffres = String(ph.length).length < 3 ? 3 : String(ph.length).length;
    let faits = 0, echecs = 0, k = 0;
    const une = async (p, i) => {
      const rang = String(i + 1).padStart(chiffres, "0");
      try {
        if (taille === "origine" || p.ty === "v") await copierDansDossier(p.id, dossier.id, `${rang} - ${p.nom}`);
        else {
          const u = await mini.adresse(p.id, "c2048x2048");
          if (!u) throw new Error("pas de miniature");
          const r = await fetch(u);
          if (!r.ok) throw new Error(`miniature ${r.status}`);
          const blob = await r.blob();
          const nom = `${rang} - ${p.nom.replace(/\.[^.]+$/, "")}.jpg`;
          if (blob.size <= 4 * 1024 * 1024) await envoyerPetit(dossier.id, nom, blob);
          else await envoyerParSession(`/me/drive/items/${dossier.id}:/${encodeURIComponent(nom)}:`, blob);
        }
        faits++;
      } catch (e) { echecs++; console.warn("album", p.nom, e); }
      montrer(`Copie : ${nf.format(faits + echecs)} / ${nf.format(ph.length)}${echecs ? ` (${echecs} en échec)` : ""}…`);
    };
    const travail = async () => { while (k < ph.length) { const i = k++; await une(ph[i], i); } };
    await Promise.all([travail(), travail(), travail(), travail()]);
    operation({ type: "preparation", id: a.id, info: { dossierId: dossier.id, nom: dossier.name, date: new Date().toISOString(), taille, n: faits, echecs } });
    // copies « taille d'origine » : OneDrive les termine en arrière-plan ; on recompte le dossier un peu plus tard (audit M4)
    montrer(`Préparé : « Albums/${dossier.name} », ${pluriel(faits, "copie demandée", "copies demandées")}${echecs ? `, ${echecs} en échec` : ""}.`
      + (taille === "origine" ? " OneDrive termine les copies en arrière-plan ; vérification dans une minute…" : ""));
    message(`Album préparé dans OneDrive : « Albums/${dossier.name} »` + (echecs ? `, ${echecs} photo${echecs > 1 ? "s" : ""} en échec.` : "."), null, null, 10000);
    if (taille === "origine") setTimeout(() => verifierCopies(dossier.id, faits), 60000);
  } catch (e) {
    montrer("Préparation impossible : " + messageErreur(e) + ".");
    noter("erreur", `Préparation de l'album « ${a.nom} » impossible : ${messageErreur(e)}`);
  } finally { prepaEnCours = false; verrou?.release?.().catch(() => {}); if (estOuvert()) afficher(); }
}
async function verifierCopies(dossierId, attendues) {
  try {
    const it = await graph(`/me/drive/items/${dossierId}?select=folder`);
    const n = it.folder?.childCount ?? 0;
    prepaTexte = n >= attendues ? `Vérifié : les ${nf.format(n)} copies sont dans OneDrive.`
      : `${nf.format(n)} copies sur ${nf.format(attendues)} pour le moment : OneDrive n'a peut-être pas fini (gros fichiers), ou certaines ont échoué (espace OneDrive plein ?). Ouvrez le dossier pour vérifier.`;
    info.textContent = prepaTexte;
    if (n < attendues) message(prepaTexte, null, null, 15000);
  } catch { /* vérification impossible : sans gravité */ }
}
