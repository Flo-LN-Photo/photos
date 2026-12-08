// Fiche d'une personne (demande du 2026-11-29, pour remplacer « Qui est-ce ») : tous ses visages en mosaïque, les noms
// proposés automatiquement d'abord (les moins sûrs en tête), puis ceux donnés à la main.
//  - toucher un visage le marque « intrus » ; « Retirer le nom » les passe en « Inconnu » ;
//  - « Confirmer » valide les noms proposés affichés et non marqués (ils deviennent des exemples pour la reconnaissance) ;
//  - ✎ sur un visage : la fenêtre « Qui est-ce ? » habituelle (autre nom) ;
//  - renommer la personne, ou la réunir avec un autre nom (noms.js, fichier partagé noms.json).
// Les décisions vont dans le journal de l'appareil, comme celles de la visionneuse (« cat:<id> », « <photo>#<n> », « aj: »).
import * as J from "./journal.js";
import * as N from "./noms.js";
import * as mini from "./miniatures.js";
import * as memoire from "./memoire-visages.js";
import { lireJsonAppli } from "./graph.js";
import * as nommer from "./ecran-nommer.js";
import { etat } from "./donnees.js";
import { $, el } from "./outils.js";
import { noter } from "./activite.js";

let message = () => {}, confirmer = async () => false, apres = () => {}, voirPhotos = () => {}, retourListe = () => {}, ouvrirPhotos = () => {};
export function installer(o) { ({ message, confirmer, apres, voirPhotos, retourListe, ouvrirPhotos = () => {} } = o); }
const PAGE = 120;
const nf = new Intl.NumberFormat("fr-FR");

// Visages d'une personne : [{ v, p, auto }] ; auto = nom proposé (pas encore donné à la main).
function visagesDe(nom) {
  const photoDe = new Map();
  for (const p of etat.photos) {
    if (!(typeof p.c === "string" || p.c >= 0) || p.ty !== "i") continue;
    const deja = photoDe.get(p.c);
    if (!deja || (deja.q && !p.q)) photoDe.set(p.c, p);   // de préférence une copie hors quarantaine
  }
  const out = [];
  for (const [c, vs] of etat.visages) {
    const p = photoDe.get(c);
    if (!p) continue;
    for (const v of vs) {
      if (v.doublon && !v.nom) continue;
      if (v.nom === nom) out.push({ v, p, auto: false });
      else if (!v.nom && v.auto === nom && v.niveau >= 1) out.push({ v, p, auto: true });
    }
  }
  // proposés d'abord, les moins sûrs en tête ; puis donnés à la main, les plus récents en tête
  return out.sort((a, b) => (a.auto !== b.auto ? (a.auto ? -1 : 1) : a.auto ? (a.v.proba ?? 0) - (b.v.proba ?? 0) : (b.p.dt || "").localeCompare(a.p.dt || "")));
}

function vignette(x) {
  const cv = el("canvas", { width: 240, height: 240 });
  const taille = Math.max(x.v.b[2], x.v.b[3]) < 0.12 ? "c1600x1600" : "c800x800";   // petit visage : image plus grande
  // visage gardé sur l'appareil (memoire-visages.js) ; sinon adresse demandée avec les vignettes (lots de 20)
  cv._dessiner = () => memoire.dessiner(cv, { id: x.p.id, b: x.v.b, taille, marge: 1.35,
    adresse: (i, t) => new Promise((ok) => mini.demander(i, (u) => ok(u || ""), t)) }).catch(() => {});
  return cv;
}
// Loupe en haut à gauche d'un visage (2026-12-02, groupes et fiche Personne) : la photo entière en grand, pour vérifier ;
// ‹ › parcourent les photos de la mosaïque. Toucher le visage garde son rôle (marquer intrus).
function loupe(photos, p) {
  return el("button", { class: "fiche-loupe", "aria-label": "Voir la photo entière", title: "Voir la photo entière",
    onclick: (e) => { e.stopPropagation(); ouvrirPhotos(photos, Math.max(0, photos.findIndex((q) => q.id === p.id))); } }, "⤢");
}
const observateur = new IntersectionObserver((entrees) => {
  for (const e of entrees) if (e.isIntersecting) { observateur.unobserve(e.target); e.target._dessiner?.(); }
}, { rootMargin: "300px" });

let etatFiche = null;   // { nom, liste, montres, intrus: Set(index) }
export function ouvrir(nom) {
  etatGroupes = null; etatVerif = null;
  etatFiche ={ nom, liste: visagesDe(nom), montres: PAGE, intrus: new Set() };
  afficher();
  $("#vue-personnes").scrollTop = 0;
}
export const ouverte = () => !!etatFiche || !!etatGroupes || !!etatVerif;
export function fermer() { etatFiche = null; etatGroupes = null; etatVerif = null; }

function afficher() {
  observateur.disconnect();   // vignettes de l'affichage précédent plus observées (audit P1 du 2026-12-02)
  const f = etatFiche, zone = $("#vue-personnes");
  const nAuto = f.liste.filter((x) => x.auto).length, nMain = f.liste.length - nAuto;
  const montres = f.liste.slice(0, f.montres);
  const autosMontres = () => montres.filter((x, i) => x.auto && !f.intrus.has(i));
  const bRetirer = el("button", { class: "danger", onclick: retirerIntrus });
  const bConfirmer = el("button", { class: "principal", onclick: () => confirmerProposes(autosMontres()) });
  const majBoutons = () => {
    bRetirer.disabled = !f.intrus.size; bRetirer.textContent = `Retirer le nom (${f.intrus.size})`;
    const n = autosMontres().length;
    bConfirmer.disabled = !n; bConfirmer.textContent = `Confirmer les ${nf.format(n)} proposés affichés`;
  };
  majBoutons();
  const photosFiche = [...new Map(montres.map((x) => [x.p.id, x.p])).values()];
  const grille = el("div", { class: "fiche-grille" }, ...montres.map((x, i) => {
    const cv = vignette(x);
    observateur.observe(cv);
    const t = el("div", { class: "fiche-visage" + (x.auto ? " auto" : "") + (f.intrus.has(i) ? " intrus" : ""), role: "button", tabindex: "0",
      "aria-label": `${x.auto ? "Proposé" : "Nommé"} : ${f.nom}${f.intrus.has(i) ? " (marqué intrus)" : ""}`, title: "Toucher : marquer comme intrus" },
    cv, x.auto ? el("span", { class: "fiche-badge" }, x.v.niveau >= 2 ? "?" : "??") : null, loupe(photosFiche, x.p),
    el("button", { class: "fiche-crayon", "aria-label": "Autre nom…", title: "Autre nom…", onclick: (e) => { e.stopPropagation(); nommer.ouvrir(x.p, x.v); } }, "✎"));
    // seule la vignette touchée et les boutons changent (pas de nouveau dessin de la mosaïque)
    const basculer = () => { f.intrus.has(i) ? f.intrus.delete(i) : f.intrus.add(i); t.classList.toggle("intrus", f.intrus.has(i)); majBoutons(); };
    t.addEventListener("click", basculer);
    t.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); basculer(); } });
    return t;
  }));
  const champ = el("input", { type: "text", list: "fiche-noms", placeholder: "Nouveau nom, ou nom existant pour réunir", "aria-label": "Nouveau nom" });
  const noms = [...new Set([...etat.visages.values()].flatMap((vs) => vs.map((v) => v.nom)).filter((n) => n && !n.startsWith("__")))].sort((a, b) => a.localeCompare(b, "fr"));
  zone.replaceChildren(
    el("div", { class: "fiche-tete marge" },
      el("button", { class: "icone", "aria-label": "Retour aux personnes", onclick: () => { fermer(); retourListe(); } }, "‹"),
      el("h2", {}, f.nom),
      el("button", { onclick: () => voirPhotos(f.nom) }, "Voir ses photos")),
    el("p", { class: "petit marge" }, `${nf.format(f.liste.length)} visages : ${nf.format(nAuto)} proposés automatiquement (« ? », en premier, les moins sûrs d'abord), ${nf.format(nMain)} nommés à la main. `
      + "Touchez les visages qui ne sont pas cette personne, puis « Retirer le nom ». ✎ : donner un autre nom."),
    el("div", { class: "fiche-actions marge" }, bRetirer, bConfirmer),
    grille,
    f.liste.length > f.montres ? el("p", { class: "marge" }, el("button", { onclick: () => { f.montres += PAGE; afficher(); } }, `Voir ${nf.format(Math.min(PAGE, f.liste.length - f.montres))} de plus`)) : null,
    el("details", { class: "marge fiche-renommer" }, el("summary", {}, "Renommer, ou réunir avec un autre nom…"),
      el("datalist", { id: "fiche-noms" }, ...noms.filter((n) => n !== f.nom).map((n) => el("option", { value: n }))),
      el("div", { class: "ligne-outils" }, champ, el("button", { onclick: () => renommer(champ.value) }, "Valider")),
      el("p", { class: "petit" }, "Un nom qui existe déjà réunit les deux personnes : toutes les photos passent à ce nom, sur tous les appareils.")),
    el("p", { class: "marge" }, el("button", { onclick: () => basculerRecherche(f.nom) },
      N.estNonReconnu(f.nom) ? "Chercher de nouveau cette personne" : "Ne plus chercher cette personne"),
    el("span", { class: "petit" }, N.estNonReconnu(f.nom) ? " L'appli ne propose plus ce nom automatiquement." : ""))
  );
}

async function basculerRecherche(nom) {
  const arreter = !N.estNonReconnu(nom);
  if (arreter && !(await confirmer({ titre: `Ne plus chercher ${nom} ?`, bouton: "Ne plus chercher", danger: false,
    texte: "L'appli ne proposera plus ce nom automatiquement, sur aucun appareil (les noms proposés jusqu'ici sont retirés). Les visages nommés à la main gardent leur nom. On peut revenir en arrière ici." }))) return;
  try { await N.nePlusChercher(nom, arreter); }
  catch (e) { message("Impossible pour l'instant : " + (e.message || e)); return; }
  noter("personne", arreter ? `Ne plus chercher « ${nom} »` : `Chercher de nouveau « ${nom} »`);
  apres();
  rafraichir();
  message(arreter ? `${nom} ne sera plus proposé automatiquement.` : `${nom} sera de nouveau proposé.`, null, null, 4000);
}

// La galerie reste au même endroit quand elle est redessinée (demande du 2026-12-08 : en refermant une photo ouverte
// pour voir le contexte d'un visage, on revenait en haut ; un nom donné ou une synchronisation pendant que la photo
// était ouverte redessinait la galerie et la remettait en haut).
export function rafraichir() {
  const z = $("#vue-personnes"), haut = z.scrollTop;
  if (etatFiche) { const { montres } = etatFiche; ouvrir(etatFiche.nom); etatFiche.montres = montres; afficher(); }
  else if (etatGroupes) afficherGroupes();
  else if (etatVerif) afficherVerif();
  z.scrollTop = haut;
}

async function enregistrer(texte, annulation) {
  message(texte, "Annuler", async () => { annulation(); apres(); rafraichir(); J.enregistrer().catch(() => {}); }, 15000);
  try { await J.enregistrer(); }
  catch (e) { console.warn("journal", e); message("Gardé sur cet appareil : partira dans OneDrive au prochain essai (connexion ?).", null, null, 8000); }
}

async function retirerIntrus() {
  const f = etatFiche, choisis = [...f.intrus].map((i) => f.liste[i]);
  if (!choisis.length) return;
  const cles = choisis.map((x) => nommer.cleDe(x.v));
  const anciennes = new Map(cles.map((c) => [c, J.decisionBrute(c)]));   // « Annuler » les rétablit
  for (const c of cles) J.decider(c, "__inconnu__");
  noter("visage", `Fiche de ${f.nom} : ${choisis.length} visage(s) retiré(s) (marqués « Inconnu »)`, { photos: [...new Set(choisis.map((x) => x.p.id))] });
  apres();
  rafraichir();
  await enregistrer(`${choisis.length} visage(s) retiré(s) de ${f.nom}.`, () => { for (const c of cles) J.retablir(c, anciennes.get(c)); });
}

async function confirmerProposes(liste) {
  const f = etatFiche;
  if (!liste.length) return;
  if (!(await confirmer({ titre: `Confirmer ${nf.format(liste.length)} visages pour ${f.nom} ?`, bouton: "Confirmer", danger: false,
    texte: "Les visages proposés affichés et non marqués deviennent des noms donnés à la main. Ils servent ensuite d'exemples à la reconnaissance." }))) return;
  const cles = liste.map((x) => nommer.cleDe(x.v));
  const anciennes = new Map(cles.map((c) => [c, J.decisionBrute(c)]));
  for (const c of cles) J.decider(c, f.nom);
  noter("visage", `Fiche de ${f.nom} : ${liste.length} nom(s) proposé(s) confirmé(s)`);
  apres();
  rafraichir();
  await enregistrer(`${liste.length} visage(s) confirmé(s) pour ${f.nom}.`, () => { for (const c of cles) J.retablir(c, anciennes.get(c)); });
}

async function renommer(saisi) {
  const f = etatFiche;
  let nouveau = String(saisi || "").trim().replace(/\s+/g, " ");
  if (!nouveau) return;
  if (nouveau.startsWith("__")) { message("Ce nom n'est pas possible."); return; }
  // nom existant cherché sans tenir compte des majuscules ni des accents, et ramené à son nom actuel (audit n° 15 :
  // « a » pour « A » créait une autre personne ; un ancien nom défaisait un renommage)
  const connus = new Set();
  for (const vs of etat.visages.values()) for (const v of vs) { if (v.nom && !v.nom.startsWith("__")) connus.add(v.nom); if (v.auto) connus.add(v.auto); }
  for (const [a] of N.actifs()) connus.add(a);
  const trouve = [...connus].find((n) => n.localeCompare(nouveau, "fr", { sensitivity: "base" }) === 0);
  if (trouve) nouveau = N.canon(trouve);
  if (nouveau === f.nom) { message(`C'est déjà le nom de cette personne.`, null, null, 3000); return; }
  const existe = !!trouve;
  const ok = await confirmer(existe
    ? { titre: `Réunir « ${f.nom} » avec « ${nouveau} » ?`, bouton: "Réunir", danger: true,
      texte: `Toutes les photos de ${f.nom} passeront au nom de ${nouveau}, sur tous les appareils. On ne pourra pas les séparer ensuite d'un seul geste.` }
    : { titre: `Renommer « ${f.nom} » en « ${nouveau} » ?`, bouton: "Renommer", danger: false,
      texte: "Le nouveau nom s'applique à toutes ses photos, sur tous les appareils. Les noms déjà inscrits dans les fichiers des photos ne changent pas encore." });
  if (!ok) return;
  try { await N.renommer(f.nom, nouveau); }
  catch (e) { message("Renommage impossible pour l'instant : " + (e.message || e)); return; }
  noter("personne", existe ? `« ${f.nom} » réuni avec « ${nouveau} »` : `« ${f.nom} » renommé en « ${nouveau} »`);
  apres();
  ouvrir(nouveau);
  message(existe ? `Réuni avec ${nouveau}.` : `Renommé en ${nouveau}.`, null, null, 4000);
}

// ------------------------------------------------------------------ groupes de visages sans nom
// Calculés sur le PC (scripts\groupes.py, comme l'onglet Groupes de « Qui est-ce ») et déposés dans le dossier
// d'application : groupes/groupes.json.gz = { cree, groupes: [{ cles: ["cat:<id>" | "<photo>#<n>"], suggestion, score }] }.
// Ici, seuls les visages encore sans nom sont montrés ; on nomme tout un groupe d'un coup, intrus écartés.
let etatGroupes = null;   // { donnees, index (groupe ouvert ou null), intrus: Set }
let groupesLus = null;
const sansNom = (v) => !v.nom && !(v.auto && v.niveau >= 2);
function indexVisages() {
  const photoDe = new Map();
  for (const p of etat.photos) if ((typeof p.c === "string" || p.c >= 0) && p.ty === "i" && (!photoDe.has(p.c) || photoDe.get(p.c).q)) photoDe.set(p.c, p);
  const idx = new Map();
  for (const [c, vs] of etat.visages) {
    const p = photoDe.get(c);
    if (p) for (const v of vs) idx.set(nommer.cleDe(v), { v, p });
  }
  return idx;
}
export async function ouvrirGroupes() {
  etatFiche = null; etatVerif = null;
  etatGroupes = { donnees: null, index: null, intrus: new Set() };
  $("#vue-personnes").replaceChildren(el("p", { class: "petit marge" }, "Lecture des groupes…"));
  try { groupesLus ||= (await lireJsonAppli("groupes/groupes.json.gz", { gz: true })).donnees; }
  catch (e) {
    $("#vue-personnes").replaceChildren(el("p", { class: "petit marge" }, e.status === 404
      ? "Pas encore de groupes : ils sont calculés sur le PC (demander à l'assistant de « refaire les groupes »)."
      : "Groupes illisibles pour l'instant (connexion ?)."), el("button", { class: "marge", onclick: () => { fermer(); retourListe(); } }, "‹ Retour"));
    return;
  }
  if (!etatGroupes) return;   // écran quitté pendant la lecture
  etatGroupes.donnees = groupesLus;
  afficherGroupes();
}
// groupes avec leurs visages encore sans nom (2 au moins)
function groupesActuels() {
  const idx = indexVisages();
  return etatGroupes.donnees.groupes.map((g, i) => ({ i, g, visages: g.cles.map((c) => idx.get(c)).filter((x) => x && sansNom(x.v)) }))
    .filter((x) => x.visages.length >= 2);
}
function afficherGroupes() {
  observateur.disconnect();   // vignettes de l'affichage précédent plus observées (audit P1 du 2026-12-02)
  if (!etatGroupes?.donnees) return;   // pas encore lus : « Lecture des groupes… » reste affiché
  const G = etatGroupes, zone = $("#vue-personnes");
  const liste = groupesActuels();
  if (G.index !== null) {
    const x = liste.find((y) => y.i === G.index);
    if (x) return afficherGroupe(x);
    G.index = null;
  }
  const date = (G.donnees.cree || "").slice(0, 10).split("-").reverse().join("/");
  zone.replaceChildren(
    el("div", { class: "fiche-tete marge" }, el("button", { class: "icone", "aria-label": "Retour aux personnes", onclick: () => { fermer(); retourListe(); } }, "‹"),
      el("h2", {}, "Groupes de visages sans nom")),
    el("p", { class: "petit marge" }, liste.length ? `${liste.length} groupes de visages qui se ressemblent, sans nom (calculés le ${date}). Touchez un groupe pour le nommer d'un coup.`
      : `Aucun groupe à nommer (calculés le ${date}). Les visages nommés depuis ne sont plus montrés.`),
    el("div", { class: "groupes" }, ...liste.map((x) => {
      const apercu = el("div", { class: "groupe-apercu" }, ...x.visages.slice(0, 4).map((y) => { const cv = vignette(y); observateur.observe(cv); return cv; }));
      return el("button", { class: "groupe", onclick: () => { G.index = x.i; G.intrus = new Set(); afficherGroupes(); $("#vue-personnes").scrollTop = 0; } },
        apercu, el("span", {}, `${nf.format(x.visages.length)} visages`), el("small", {}, x.g.suggestion ? `ressemble à ${x.g.suggestion}` : "personne de connu"));
    })));
}
function afficherGroupe(x) {
  observateur.disconnect();   // vignettes de l'affichage précédent plus observées (audit P1 du 2026-12-02)
  const G = etatGroupes, zone = $("#vue-personnes");
  const restants = () => x.visages.filter((y, i) => !G.intrus.has(i));
  const champ = el("input", { type: "text", list: "groupe-noms", placeholder: "Qui est-ce ?", "aria-label": "Nom pour tout le groupe", enterkeyhint: "done" });
  const noms = [...new Set([...etat.visages.values()].flatMap((vs) => vs.map((v) => v.nom)).filter((n) => n && !n.startsWith("__")))].sort((a, b) => a.localeCompare(b, "fr"));
  const bSugg = x.g.suggestion ? el("button", { class: "principal", onclick: () => nommerGroupe(x, x.g.suggestion) }) : null;
  const bNom = el("button", { onclick: () => nommerGroupe(x, champ.value) });
  const maj = () => {
    const n = restants().length;
    if (bSugg) { bSugg.textContent = `C'est ${x.g.suggestion} (${n})`; bSugg.disabled = !n; }
    bNom.textContent = `Nommer les ${n}`; bNom.disabled = !n;
  };
  champ.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); nommerGroupe(x, champ.value); } });
  const photosGroupe = [...new Map(x.visages.map((y) => [y.p.id, y.p])).values()];
  const grille = el("div", { class: "fiche-grille" }, ...x.visages.map((y, i) => {
    const cv = vignette(y);
    observateur.observe(cv);
    const t = el("div", { class: "fiche-visage" + (G.intrus.has(i) ? " intrus" : ""), role: "button", tabindex: "0", title: "Toucher : écarter du groupe" },
      cv, loupe(photosGroupe, y.p),
      el("button", { class: "fiche-crayon", "aria-label": "Autre nom…", title: "Autre nom…", onclick: (e) => { e.stopPropagation(); nommer.ouvrir(y.p, y.v); } }, "✎"));
    const basculer = () => { G.intrus.has(i) ? G.intrus.delete(i) : G.intrus.add(i); t.classList.toggle("intrus", G.intrus.has(i)); maj(); };
    t.addEventListener("click", basculer);
    t.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); basculer(); } });
    return t;
  }));
  maj();
  zone.replaceChildren(
    el("div", { class: "fiche-tete marge" }, el("button", { class: "icone", "aria-label": "Retour aux groupes", onclick: () => { G.index = null; afficherGroupes(); } }, "‹"),
      el("h2", {}, `Groupe de ${nf.format(x.visages.length)} visages`)),
    el("p", { class: "petit marge" }, (x.g.suggestion ? `Ressemble à ${x.g.suggestion}. ` : "")
      + "Touchez les visages qui ne vont pas avec les autres (ils restent sans nom), puis donnez le nom de tout le groupe. ✎ : un autre nom pour un seul visage."),
    el("div", { class: "fiche-actions marge" }, bSugg,
      el("datalist", { id: "groupe-noms" }, ...noms.map((n) => el("option", { value: n }))), champ, bNom,
      el("button", { onclick: () => nommerGroupe(x, "__inconnu__") }, "Inconnus")),
    grille);
}
async function nommerGroupe(x, saisi) {
  const G = etatGroupes, nom = saisi === "__inconnu__" ? saisi : String(saisi || "").trim().replace(/\s+/g, " ");
  if (!nom) return;
  const choisis = x.visages.filter((y, i) => !G.intrus.has(i));
  if (!choisis.length) return;
  if (nom !== "__inconnu__") {
    if (nom.startsWith("__")) { message("Ce nom n'est pas possible."); return; }
    const connu = [...etat.visages.values()].some((vs) => vs.some((v) => v.nom === nom));
    if (!connu && !(await confirmer({ titre: `Nouvelle personne « ${nom} » ?`, bouton: "Créer", danger: false,
      texte: "Ce nom n'existe pas encore. Vérifiez l'orthographe : une faute créerait une autre personne." }))) return;
  }
  const cles = choisis.map((y) => nommer.cleDe(y.v));
  const anciennes = new Map(cles.map((c) => [c, J.decisionBrute(c)]));
  for (const c of cles) J.decider(c, nom);
  const libelle = nom === "__inconnu__" ? "« Inconnu »" : nom;
  noter("visage", `Groupe nommé : ${choisis.length} visage(s) → ${libelle}`, { photos: [...new Set(choisis.map((y) => y.p.id))] });
  apres();
  G.index = null; G.intrus = new Set();
  afficherGroupes();
  await enregistrer(`${choisis.length} visage(s) nommé(s) ${libelle}.`, () => { for (const c of cles) J.retablir(c, anciennes.get(c)); });
}

// ------------------------------------------------------------------ visages à vérifier (2026-12-01)
// Visages nommés qui ressemblent nettement plus à quelqu'un d'autre, calculés sur le PC (scripts\verifier.py) et déposés
// dans verifier/verifier.json.gz = { cree, visages: [{ cle, nom, propose, score_nom, score_propose, date, impossible? }] }.
// Une erreur de nom fausse la reconnaissance de tous les visages qui lui ressemblent (exemple trouvé : des photos de
// Tom bébé nommées Léo). Pour chacun : « C'est <proposé> », « C'est bien <nom> » ou un autre nom. Une décision prise
// ici le retire de la liste (et des calculs suivants du PC).
let etatVerif = null;   // { donnees, faits: Set(clé) }
let verifLu = null;
export async function ouvrirVerif() {
  etatFiche = null; etatGroupes = null;
  etatVerif = { donnees: null, faits: new Set() };
  $("#vue-personnes").replaceChildren(el("p", { class: "petit marge" }, "Lecture de la liste…"));
  try { verifLu ||= (await lireJsonAppli("verifier/verifier.json.gz", { gz: true })).donnees; }
  catch (e) {
    $("#vue-personnes").replaceChildren(el("p", { class: "petit marge" }, e.status === 404
      ? "Pas encore de liste : elle est calculée sur le PC (demander à l'assistant)."
      : "Liste illisible pour l'instant (connexion ?)."), el("button", { class: "marge", onclick: () => { fermer(); retourListe(); } }, "‹ Retour"));
    return;
  }
  if (!etatVerif) return;   // écran quitté pendant la lecture
  etatVerif.donnees = verifLu;
  afficherVerif();
}
// encore à vérifier : le visage porte toujours le nom de la liste et n'a pas reçu de décision ici entre-temps
function aVerifier() {
  const idx = indexVisages();
  return etatVerif.donnees.visages.map((x) => ({ x, y: idx.get(x.cle) }))
    .filter(({ x, y }) => y && y.v.nom === x.nom && !etatVerif.faits.has(x.cle));
}
const prenom = (n) => String(n || "").split(" ")[0];
function afficherVerif() {
  observateur.disconnect();   // vignettes de l'affichage précédent plus observées (audit P1 du 2026-12-02)
  // liste pas encore lue (rafraîchissement venu du fond pendant la lecture) : « Lecture de la liste… » reste affiché
  if (!etatVerif?.donnees) return;
  const zone = $("#vue-personnes"), liste = aVerifier();
  const photos = [...new Map(liste.slice(0, 200).map((z) => [z.y.p.id, z.y.p])).values()];   // parcourues par ‹ ›
  const date = (etatVerif.donnees.cree || "").slice(0, 10).split("-").reverse().join("/");
  zone.replaceChildren(
    el("div", { class: "fiche-tete marge" }, el("button", { class: "icone", "aria-label": "Retour aux personnes", onclick: () => { fermer(); retourListe(); } }, "‹"),
      el("h2", {}, "Noms à vérifier")),
    el("p", { class: "petit marge" }, liste.length
      ? `${liste.length} visage${liste.length > 1 ? "s" : ""} nommé${liste.length > 1 ? "s" : ""} qui ressemble${liste.length > 1 ? "nt" : ""} nettement plus à quelqu'un d'autre (calculé le ${date}). Une erreur de nom trompe la reconnaissance : corriger aide toutes les photos.`
      : `Rien à vérifier (liste du ${date}).`),
    el("div", { class: "cartes-confirmer" }, ...liste.slice(0, 200).map(({ x, y }) => {
      const cv = vignette(y);
      observateur.observe(cv);
      const quand = x.date ? x.date.split("-").reverse().join("/") : "date inconnue";
      // toucher le visage : la photo entière en grand (2026-12-02, comme « À confirmer »)
      return el("div", { class: "carte-confirmer" },
        el("button", { class: "carte-photo", title: "Voir la photo entière", onclick: () => ouvrirPhotos(photos, photos.findIndex((p) => p.id === y.p.id)) }, cv),
        el("div", { class: "carte-choix" },
          el("p", { class: "petit" }, `Nommé ${x.nom}, photo du ${quand}`, x.impossible ? el("b", {}, ` — prise avant sa naissance`) : null),
          el("button", { class: "principal", onclick: () => decider(x, y, x.propose) }, `C'est ${prenom(x.propose)}`),
          el("button", { onclick: () => decider(x, y, x.nom) }, `C'est bien ${prenom(x.nom)}`),
          el("button", { onclick: () => nommer.ouvrir(y.p, y.v) }, "Autre…")));
    })));
}
async function decider(x, y, nom) {
  const cle = x.cle, ancienne = J.decisionBrute(cle);
  J.decider(cle, nom);
  etatVerif.faits.add(cle);
  noter("visage", nom === x.nom ? `À vérifier : ${x.nom} confirmé` : `À vérifier : ${x.nom} → ${nom}`, { photos: [y.p.id] });
  apres();
  afficherVerif();
  await enregistrer(nom === x.nom ? `Confirmé : ${nom}.` : `Corrigé : ${nom}.`, () => { J.retablir(cle, ancienne); etatVerif?.faits.delete(cle); });
}
export const nombreAVerifier = () => (verifLu && etatVerif ? aVerifier().length : null);
