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
function garderAttente() { try { localStorage.setItem(CLE_ATTENTE, JSON.stringify(attente)); } catch { /* rien */ } }

export async function charger() {
  try {
    const r = await lireJsonAppli(FICHIER);
    donnees = r.donnees?.albums ? r.donnees : { version: 1, albums: {} };
    eTag = r.eTag;
  } catch (e) { if (e.status !== 404) throw e; donnees = { version: 1, albums: {} }; eTag = null; }
  for (const op of attente) appliquer(donnees, op);
  charge = true;
  if (attente.length) ecrire().catch(() => {});
  if (estOuvert()) afficher();
}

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
        attente = attente.filter((op) => !ops.includes(op));
        garderAttente();
      } while (relance || attente.length);
    } finally { ecriture = null; }
  })();
  return ecriture;
}
function operation(op) {
  op.date = new Date().toISOString();
  appliquer(donnees, op);
  attente.push(op);
  garderAttente();
  ecrire().catch((e) => { console.warn("albums", e); message(`Albums : changement gardé sur cet appareil, pas encore dans OneDrive (${messageErreur(e)}).`); });
  if (estOuvert()) afficher();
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
      if (dedans) { operation({ type: "retirer", id: a.id, photos: choixIds }); message(`Retirée de « ${a.nom} ».`, null, null, 3000); }
      else { operation({ type: "ajouter", id: a.id, photos: choixIds }); message(`${n > 1 ? nf.format(n) + " photos ajoutées" : "Ajoutée"} à « ${a.nom} ».`, null, null, 3000); }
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
// entreeAlbum : un album ouvert occupe une entrée d'historique (le « retour » d'Android revient à la liste des albums)
let ouvertId = null, reordonner = false, prepaOuverte = false, entreeAlbum = false;
export function fermerHaut() {
  if ($("#choix-album").open) { fermerChoix(false); return true; }
  if (entreeAlbum) { entreeAlbum = false; ouvertId = null; reordonner = false; prepaOuverte = false; if (estOuvert()) afficher(); return true; }
  return false;
}
export function apresVisionneuse() { if (estOuvert()) afficher(); }
function ouvrirAlbum(id) { ouvertId = id; reordonner = false; prepaOuverte = false; entreeAlbum = true; history.pushState("panneau", ""); afficher(); }

function vignette(p, cls, contenu = []) {
  const b = el("button", { class: cls + (p.ty === "v" ? " video" : ""), "aria-label": p.nom }, ...contenu);
  mini.demander(p.id, (u) => { if (u) b.style.backgroundImage = `url("${u}")`; }, "c300x300_crop");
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
        if (ph[0]) mini.demander(ph[0].id, (u) => { if (u) couv.style.backgroundImage = `url("${u}")`; }, "c300x300_crop");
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
  const deplacer = (i, d) => {
    const ids = ph.map((p) => p.id), j = i + d;
    if (j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j], ids[i]];
    operation({ type: "ordre", id: a.id, photos: ids });
  };
  zone.replaceChildren(
    el("div", { class: "album-tete" },
      el("button", { class: "icone", "aria-label": "Retour aux albums", onclick: () => retour() }, "‹"),
      el("h2", {}, a.nom),
      el("button", { onclick: () => {
        const nom = prompt("Nouveau nom de l'album :", a.nom);
        if (nom && nom.trim() && nom.trim() !== a.nom) operation({ type: "renommer", id: a.id, nom: nom.trim().slice(0, 60) });
      } }, "Renommer"),
      el("button", { class: reordonner ? "principal" : "", "aria-pressed": String(reordonner), onclick: () => { reordonner = !reordonner; afficher(); } }, reordonner ? "Terminer" : "Réordonner"),
      el("button", { class: "principal", onclick: () => { prepaOuverte = !prepaOuverte; afficher(); } }, "Préparer l'album…"),
      el("button", { class: "danger", onclick: async () => {
        if (await confirmer({ titre: `Supprimer l'album « ${a.nom} » ?`, bouton: "Supprimer l'album",
          texte: "Seule la liste est supprimée, sur tous les appareils : les photos restent dans OneDrive."
            + (a.preparation ? " La copie déjà préparée dans OneDrive (dossier Albums) n'est pas touchée : supprimez-la d'abord si vous n'en avez plus besoin." : "") })) {
          operation({ type: "supprimer", id: a.id }); retour();   // « retour » ferme l'album (entrée d'historique)
        }
      } }, "Supprimer")),
    el("p", { class: "petit marge" }, pluriel(ph.length, "photo", "photos") + (manquantes ? ` (${pluriel(manquantes, "n'est plus dans OneDrive", "ne sont plus dans OneDrive")})` : "")
      + (reordonner ? " · ◀ ▶ déplacent une photo, ✕ la retire de l'album (l'original reste)." : " · touchez une photo pour la voir.")),
    ...(prepaOuverte ? [panneauPreparation(a, ph)] : []),
    el("div", { class: "album-photos" }, ...ph.map((p, i) => reordonner
      ? vignette(p, "album-photo", [el("span", { class: "rang" }, String(i + 1)), el("span", { class: "outils" },
        el("span", { role: "button", "aria-label": "Plus tôt", onclick: (e) => { e.stopPropagation(); deplacer(i, -1); } }, "◀"),
        el("span", { role: "button", "aria-label": "Retirer de l'album", onclick: (e) => { e.stopPropagation(); operation({ type: "retirer", id: a.id, photos: [p.id] }); } }, "✕"),
        el("span", { role: "button", "aria-label": "Plus tard", onclick: (e) => { e.stopPropagation(); deplacer(i, 1); } }, "▶"))])
      : (() => { const b = vignette(p, "album-photo", [el("span", { class: "rang" }, String(i + 1))]); b.addEventListener("click", () => ouvrirDans(ph, i)); return b; })())),
  );
}

// ------------------------------------------------------------------ préparation (copie dans OneDrive)
let prepaEnCours = false;
function panneauPreparation(a, ph) {
  const p = a.preparation;
  const info = el("p", { class: "petit" });
  const choixTaille = el("div", { class: "choix" },
    el("label", {}, el("input", { type: "radio", name: "prepa-taille", value: "origine", checked: true }), "Taille d'origine (copie faite par OneDrive)"),
    el("label", {}, el("input", { type: "radio", name: "prepa-taille", value: "2048" }), "Réduite, 2 048 px (plus léger, sans GPS)"));
  return el("div", { class: "album-prepa" },
    el("b", {}, "Préparer l'album"),
    el("span", { class: "petit" }, `Les photos sont copiées, dans l'ordre de l'album, dans le dossier OneDrive « Albums/${nomFichier(a.nom)} », prêt à envoyer sur le site de l'album. `
      + "Les originaux ne changent pas. Les vidéos sont toujours copiées telles quelles."),
    p ? el("p", { class: "petit" }, `Copie préparée le ${quand(p.date)} : ${pluriel(p.n, "fichier", "fichiers")}${p.echecs ? `, ${p.echecs} en échec` : ""}, ${p.taille === "2048" ? "réduite" : "taille d'origine"}.`) : null,
    p ? el("div", { class: "ligne-outils" },
      el("button", { onclick: () => ouvrirLien(p) }, "Ouvrir le dossier dans OneDrive"),
      el("button", { class: "danger", onclick: () => supprimerCopie(a) }, "Supprimer cette copie")) : null,
    choixTaille,
    el("div", { class: "ligne-outils" }, el("button", { class: "principal", disabled: prepaEnCours || !ph.length, onclick: () => preparer(a, ph, info) },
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
  if (!(await confirmer({ titre: "Supprimer la copie préparée ?", bouton: "Mettre à la corbeille",
    texte: `Le dossier « Albums/${it.name} » (${pluriel(it.folder.childCount ?? p.n, "fichier", "fichiers")}) part dans la corbeille de OneDrive. Ce ne sont que des copies : les photos d'origine et l'album restent.` }))) return;
  try {
    await graph(`/me/drive/items/${it.id}`, { method: "DELETE" });
    operation({ type: "preparation", id: a.id, info: null });
    message("Copie mise à la corbeille de OneDrive.");
  } catch (e) { message("Suppression impossible : " + messageErreur(e) + "."); }
}

async function preparer(a, ph, info) {
  if (prepaEnCours) return;
  const taille = document.querySelector('input[name="prepa-taille"]:checked')?.value || "origine";
  if (a.preparation && !(await confirmer({ titre: "Préparer à nouveau ?", bouton: "Préparer", danger: false,
    texte: "Un nouveau dossier est créé à côté de l'ancien (l'ancienne copie n'est pas supprimée : utilisez « Supprimer cette copie » si besoin)." }))) return;
  prepaEnCours = true;
  const montrer = (t) => { info.textContent = t; };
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
    message(`Album préparé dans OneDrive : « Albums/${dossier.name} »` + (echecs ? `, ${echecs} photo${echecs > 1 ? "s" : ""} en échec.` : ".")
      + (taille === "origine" ? " OneDrive termine les copies en arrière-plan (quelques minutes pour les vidéos)." : ""), null, null, 15000);
  } catch (e) {
    montrer("Préparation impossible : " + messageErreur(e) + ".");
  } finally { prepaEnCours = false; if (estOuvert()) afficher(); }
}
