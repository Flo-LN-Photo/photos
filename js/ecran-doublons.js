// Doublons à valider (demande du 2026-12-02). Paires calculées sur le PC (scripts\doublons.py) d'après l'IMAGE (empreinte
// visuelle), jamais d'après le fichier ni la reconnaissance : doublons/doublons.json.gz du dossier d'application =
// { cree, paires: [{ cle, garder: {id, nom, dossier, l, h, date, octets, visages}, ecarter: {…}, distance }] }.
// Pour chaque paire : « Mettre de côté » déplace la copie écartée dans « Images/_Quarantaine doublons/<même dossier> »
// (rien n'est supprimé ; les photos de la quarantaine sont masquées), après avoir reporté sur la copie gardée les noms
// donnés à la main sur l'autre ; « Inverser » garde l'autre copie ; « Garder les deux » ne la propose plus (décision
// « dup:<clé> » = « garder » des journaux, lue par le PC). « Annuler » remet la photo dans son dossier.
// Règle de sûreté : une copie n'est jamais mise de côté si celle qu'on garde a elle-même été mise de côté (pas de chaîne
// qui ferait disparaître toutes les copies d'une image).
import { graph, lireJsonAppli } from "./graph.js";
import * as mini from "./miniatures.js";
import * as J from "./journal.js";
import { etat, cheminDossier } from "./donnees.js";
import { $, el } from "./outils.js";
import { noter } from "./activite.js";
import { cleDe } from "./ecran-nommer.js";

let message = () => {}, confirmer = async () => false, ouvrirPhotos = () => {}, apres = () => {}, synchroniser = () => {}, messageErreur = (e) => String(e);
let journauxPrets = () => true;
export function installer(o) { ({ message, confirmer, ouvrirPhotos, apres, synchroniser, messageErreur } = o); if (o.journauxPrets) journauxPrets = o.journauxPrets; }

let donnees = null, lu = false, enCours = 0;
const inverses = new Set(), faits = new Set(), mises = new Set();   // clés inversées, traitées ; ids mis de côté (séance)
const nf = new Intl.NumberFormat("fr-FR");
export const occupe = () => enCours > 0;   // déplacements en cours : pas de mise à jour de l'application (audit S1)

export async function afficher() {
  const zone = $("#vue-doublons");
  // décisions des journaux pas encore lues : paires déjà refusées et noms donnés manquants (audit D7)
  if (!journauxPrets()) {
    zone.replaceChildren(el("p", { class: "petit marge" }, "Lecture des décisions déjà prises…"));
    setTimeout(() => { if (!zone.hidden && zone.isConnected) afficher(); }, 1500);
    return;
  }
  if (!lu) {
    zone.replaceChildren(el("p", { class: "petit marge" }, "Lecture de la liste des doublons…"));
    try { donnees = (await lireJsonAppli("doublons/doublons.json.gz", { gz: true })).donnees; lu = true; }
    catch (e) {
      zone.replaceChildren(el("p", { class: "petit marge" }, e.status === 404 ? "Pas encore de liste : elle est calculée sur le PC (demander à l'assistant)."
        : "Liste illisible pour l'instant (connexion ?)."));
      return;
    }
  }
  rendre();
}

// paire encore à décider : les deux photos sont là, hors quarantaine, et celle qu'on garde n'a pas été mise de côté
function aDecider() {
  const decisions = new Set(Object.keys(J.decisionsDe("dup:")).map((k) => k.slice(4)));
  return (donnees?.paires || []).filter((x) => {
    if (faits.has(x.cle) || decisions.has(x.cle)) return false;
    const [g, e] = roles(x);
    const pg = etat.parId.get(g.id), pe = etat.parId.get(e.id);
    return pg && pe && !pg.q && !pe.q && !mises.has(g.id) && !mises.has(e.id);
  });
}
const roles = (x) => (inverses.has(x.cle) ? [x.ecarter, x.garder] : [x.garder, x.ecarter]);

function carteCopie(q, garder, toutes) {
  const img = el("img", { alt: "", loading: "lazy", referrerpolicy: "no-referrer" });
  // adresses demandées d'un coup par rendre() (mini.adresses) : ici, seulement reprises
  mini.adresse(q.id, "c800x800").then((u) => { if (u) img.src = u; }).catch(() => {});
  const p = etat.parId.get(q.id);
  return el("div", { class: "doublon-copie" + (garder ? " garder" : " ecarter") },
    el("button", { class: "doublon-image", title: "Voir la photo entière", onclick: () => ouvrirPhotos(toutes, Math.max(0, toutes.findIndex((t) => t.id === q.id))) }, img),
    el("b", {}, garder ? "Garder" : "Mettre de côté"),
    el("small", {}, [q.dossier.replace(/^Images\/?/, "") || "Images", q.l && q.h ? `${q.l} × ${q.h}` : "", q.octets ? `${nf.format(Math.round(q.octets / 1024))} Ko` : "",
      q.date ? q.date.slice(0, 10).split("-").reverse().join("/") : "", q.visages || (p && (etat.visages.get(p.c) || []).length) ? "visages reconnus" : ""].filter(Boolean).join(" · ")),
    el("small", { class: "doublon-nom" }, q.nom));
}

function rendre() {
  const zone = $("#vue-doublons"), liste = aDecider();
  const date = (donnees?.cree || "").slice(0, 10).split("-").reverse().join("/");
  const toutes = [];
  cartes.clear();
  for (const x of liste.slice(0, 100)) for (const q of roles(x)) { const p = etat.parId.get(q.id); if (p && !toutes.includes(p)) toutes.push(p); }
  mini.adresses(toutes.map((p) => p.id), "c800x800");   // une demande groupée (lots de 20) au lieu de 200 (audit D6)
  zone.replaceChildren(
    el("h2", { class: "marge" }, "Doublons à vérifier"),
    el("p", { class: "petit marge", id: "doublons-entete" }, liste.length
      ? `${nf.format(liste.length)} paire${liste.length > 1 ? "s" : ""} de photos identiques (calculé le ${date}, d'après l'image : les noms inscrits ou une rotation ne changent rien). `
        + "La copie écartée va dans « _Quarantaine doublons » : rien n'est supprimé ; les noms donnés sur elle passent sur la copie gardée."
      : `Aucun doublon à vérifier (liste du ${date}).`),
    liste.length > 1 ? el("p", { class: "marge" }, el("button", { id: "doublons-tout", onclick: () => toutMettreDeCote(aDecider()) }, `Tout mettre de côté (${nf.format(liste.length)})`)) : null,
    el("div", { class: "doublons" }, ...liste.slice(0, 100).map((x) => carteDoublon(x, toutes))),
    liste.length > 100 ? el("p", { class: "petit marge" }, `Les ${nf.format(liste.length - 100)} autres apparaîtront ensuite.`) : null);
}
// Une paire. Après une action, seule sa carte disparaît (2026-12-02 : tout l'écran était refait à chaque photo, 200
// images rechargées, et une synchronisation lancée : « ça rame après quelques photos traitées »).
const cartes = new Map();   // clé -> élément
function carteDoublon(x, toutes) {
  const [g, e] = roles(x);
  const c = el("div", { class: "doublon" },
    el("div", { class: "doublon-paire" }, carteCopie(g, true, toutes), carteCopie(e, false, toutes)),
    el("div", { class: "ligne-outils" },
      el("button", { class: "principal", onclick: () => mettreDeCote(x) }, "Mettre de côté"),
      el("button", { onclick: () => { inverses.has(x.cle) ? inverses.delete(x.cle) : inverses.add(x.cle); c.replaceWith(carteDoublon(x, toutes)); } }, "Inverser"),
      el("button", { onclick: () => garderLesDeux(x) }, "Garder les deux")));
  cartes.set(x.cle, c);
  return c;
}
function retirerCarte(cle) {
  cartes.get(cle)?.remove();
  cartes.delete(cle);
  // les autres paires devenues sans objet (même photo dans un groupe de 3 copies ou plus) partent aussi : leur bouton
  // ne ferait plus rien
  const restent = aDecider(), garder = new Set(restent.map((x) => x.cle));
  for (const [k, c] of cartes) if (!garder.has(k)) { c.remove(); cartes.delete(k); }
  const n = restent.length, b = $("#doublons-tout"), t = $("#doublons-entete");
  if (t) t.textContent = n ? `${nf.format(n)} paire${n > 1 ? "s" : ""} de photos identiques à vérifier. La copie écartée va dans « _Quarantaine doublons » : rien n'est supprimé ; les noms donnés sur elle passent sur la copie gardée.`
    : "Plus aucun doublon à vérifier.";
  if (b) { b.textContent = `Tout mettre de côté (${nf.format(n)})`; b.hidden = n < 2; }
}

// ------------------------------------------------------------------ actions
const iou = (a, b) => {
  const x1 = Math.max(a[0], b[0]), y1 = Math.max(a[1], b[1]), x2 = Math.min(a[0] + a[2], b[0] + b[2]), y2 = Math.min(a[1] + a[3], b[1] + b[3]);
  const i = Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
  return i / (a[2] * a[3] + b[2] * b[3] - i || 1);
};
// noms donnés à la main sur la copie écartée → copie gardée (même image : mêmes cadres) ; rend le nombre reporté
function reporterNoms(source, cible) {
  const vs = etat.visages.get(source.c) || [], vc = etat.visages.get(cible.c) || [];
  let n = 0;
  for (const v of vs) {
    // seulement les noms donnés à la main : un nom trouvé par la reconnaissance deviendrait sinon un « nom donné »,
    // donc un exemple pour la reconnaissance (audit D1)
    if (!v.nom || v.nom.startsWith("__") || !v.manuel) continue;
    const t = vc.find((w) => iou(w.b, v.b) > 0.5);
    if (t && t.nom === v.nom) continue;
    if (t && t.nom && !t.nom.startsWith("__")) continue;   // la copie gardée a déjà un autre nom donné : on n'y touche pas
    if (t) J.decider(cleDe(t), v.nom);
    else J.decider(J.preparerAjout(cible.id, v.b), v.nom);   // pas de visage repéré à cet endroit : cadre ajouté
    n++;
  }
  return n;
}
// Dossier « Images/_Quarantaine doublons/<même chemin> », créé au besoin. Audit D3, D4 : descente dossier par dossier
// (noms encodés un par un : « # » ou « ? » dans un nom) ; dossier d'origine inconnu ou hors d'Images : refusé.
// Dossiers déjà trouvés ou créés, gardés pour la séance (2026-12-02 : 2 à 4 demandes à OneDrive par photo déplacée).
const dossiersQuar = new Map();   // chemin d'origine -> id du dossier de quarantaine
async function dossierQuarantaine(chemin) {
  if (!/^Images(\/|$)/.test(chemin || "") || chemin.includes("_Quarantaine doublons")) throw new Error("dossier d'origine inconnu");
  if (dossiersQuar.has(chemin)) return dossiersQuar.get(chemin);
  const parties = ["_Quarantaine doublons", ...chemin.split("/").slice(1).filter(Boolean)];
  let parent = await graph("/me/drive/root:/Images?select=id");
  for (const nom of parties) {
    try {
      const f = await graph(`/me/drive/items/${parent.id}:/${encodeURIComponent(nom)}?select=id,folder`);
      if (!f.folder) throw new Error(`« ${nom} » n'est pas un dossier`);
      parent = f;
    } catch (e) {
      if (e.status !== 404) throw e;
      parent = await graph(`/me/drive/items/${parent.id}/children`, { method: "POST", rejouable: false,
        body: { name: nom, folder: {}, "@microsoft.graph.conflictBehavior": "fail" } });
    }
  }
  dossiersQuar.set(chemin, parent.id);
  return parent.id;
}
async function deplacer(x, silencieux = false) {
  const [g, e] = roles(x);
  const pg = etat.parId.get(g.id), pe = etat.parId.get(e.id);
  if (!pg || !pe || pg.q || mises.has(g.id)) return false;   // jamais toutes les copies d'une image
  if (pe.q || mises.has(pe.id)) return false;                // déjà mise de côté (copie écartée dans deux paires, audit D2)
  const origine = pe.dos, chemin = cheminDossier(pe.dos);
  const dest = await dossierQuarantaine(chemin);
  // nom déjà pris dans la quarantaine : OneDrive renomme (audit D5) ; les noms ne sont reportés qu'après le déplacement
  await graph(`/me/drive/items/${pe.id}?@microsoft.graph.conflictBehavior=rename`, { method: "PATCH", body: { parentReference: { id: dest } } });
  const reportes = reporterNoms(pe, pg);
  J.decider("dup:" + x.cle, "ecarte");
  faits.add(x.cle); mises.add(pe.id);
  pe.q = true;
  noter("doublon", `Doublon mis de côté : ${pe.nom} (${chemin}) ; gardé : ${pg.nom}${reportes ? ` ; ${reportes} nom(s) reporté(s)` : ""}`, { photos: [pe.id, pg.id] });
  if (!silencieux) {
    message(`Mis de côté dans « _Quarantaine doublons »${reportes ? ` (${reportes} nom${reportes > 1 ? "s" : ""} reporté${reportes > 1 ? "s" : ""})` : ""}.`, "Annuler",
      () => remettre(x, pe, origine), 10000);
  }
  return true;
}
async function remettre(x, pe, origine) {
  enCours++;
  try {
    await graph(`/me/drive/items/${pe.id}`, { method: "PATCH", body: { parentReference: { id: origine } } });
    J.decider("dup:" + x.cle, null);
    faits.delete(x.cle); mises.delete(pe.id); pe.q = false;
    noter("doublon", `Doublon remis dans son dossier : ${pe.nom}`, { photos: [pe.id] });
    finir();
    rendre();   // la paire revient : seul cas où tout l'écran est refait
  } catch (err) { message("Impossible de remettre la photo : " + messageErreur(err) + "."); }
  finally { enCours--; }
}
// Après une action : journal (écriture regroupée), données de l'appli. Plus de synchronisation lancée à chaque photo :
// la photo est déjà marquée « mise de côté » ici, OneDrive le confirmera à la synchronisation de chaque minute.
function finir() { J.enregistrer().catch((e) => console.warn("journal", e)); apres(); }
async function mettreDeCote(x) {
  enCours++;
  try { if (await deplacer(x)) retirerCarte(x.cle); }
  catch (e) { message("Doublon non déplacé : " + messageErreur(e) + "."); }
  finally { enCours--; }
  finir();
}
function garderLesDeux(x) {
  J.decider("dup:" + x.cle, "garder");
  faits.add(x.cle);
  noter("doublon", `Doublons gardés tous les deux : ${x.garder.nom} et ${x.ecarter.nom}`);
  retirerCarte(x.cle);
  finir();
}
// « Tout mettre de côté » : l'avancement se voit tout de suite (2026-12-02 : premier message seulement après 10 photos,
// le bouton semblait ne rien faire), chaque paire traitée disparaît, on peut arrêter.
let arretTout = false;
async function toutMettreDeCote(liste) {
  if (enCours) { message("Une mise de côté est déjà en cours."); return; }
  if (!(await confirmer({ titre: `Mettre de côté ${nf.format(liste.length)} doublons ?`, bouton: "Mettre de côté", danger: false,
    texte: "Chaque copie écartée va dans « _Quarantaine doublons » (rien n'est supprimé) ; les noms donnés sur elle passent sur la copie gardée." }))) return;
  let n = 0, echecs = 0, vus = 0;
  arretTout = false;
  enCours++;
  const avancer = () => message(`Mise de côté : ${vus} sur ${nf.format(liste.length)}…`, "Arrêter", () => { arretTout = true; }, 600000);
  avancer();
  try {
    for (const x of liste) {
      if (arretTout) break;
      try { if (await deplacer(x, true)) { n++; retirerCarte(x.cle); } } catch (e) { console.warn("doublon", e); echecs++; }
      vus++;
      if (!arretTout) avancer();
      if (n && n % 20 === 0) J.enregistrer().catch((e) => console.warn("journal", e));
    }
  } finally { enCours--; }
  message(`${nf.format(n)} doublon${n > 1 ? "s" : ""} mis de côté${echecs ? `, ${echecs} en échec (connexion ?)` : ""}${arretTout ? " (arrêté)" : ""}.`, null, null, 8000);
  finir();
}
