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
import * as nommer from "./ecran-nommer.js";
import { etat } from "./donnees.js";
import { $, el } from "./outils.js";
import { noter } from "./activite.js";

let message = () => {}, confirmer = async () => false, apres = () => {}, voirPhotos = () => {}, retourListe = () => {};
export function installer(o) { ({ message, confirmer, apres, voirPhotos, retourListe } = o); }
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
  const cv = el("canvas", { width: 120, height: 120 });
  const taille = Math.max(x.v.b[2], x.v.b[3]) < 0.12 ? "c1600x1600" : "c800x800";   // petit visage : image plus grande
  cv._dessiner = () => mini.demander(x.p.id, (u) => {
    if (!u) return;
    const img = new Image();
    img.referrerPolicy = "no-referrer";
    img.onload = () => {
      const W = img.naturalWidth, H = img.naturalHeight, [bx, by, bw, bh] = x.v.b;
      const s = Math.max(bw * W, bh * H) * 1.35, cx = (bx + bw / 2) * W, cy = (by + bh / 2) * H;
      cv.getContext("2d").drawImage(img, cx - s / 2, cy - s / 2, s, s, 0, 0, 120, 120);
    };
    img.src = u;
  }, taille);
  return cv;
}
const observateur = new IntersectionObserver((entrees) => {
  for (const e of entrees) if (e.isIntersecting) { observateur.unobserve(e.target); e.target._dessiner?.(); }
}, { rootMargin: "300px" });

let etatFiche = null;   // { nom, liste, montres, intrus: Set(index) }
export function ouvrir(nom) {
  etatFiche = { nom, liste: visagesDe(nom), montres: PAGE, intrus: new Set() };
  afficher();
  $("#vue-personnes").scrollTop = 0;
}
export const ouverte = () => !!etatFiche;
export function fermer() { etatFiche = null; }

function afficher() {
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
  const grille = el("div", { class: "fiche-grille" }, ...montres.map((x, i) => {
    const cv = vignette(x);
    observateur.observe(cv);
    const t = el("div", { class: "fiche-visage" + (x.auto ? " auto" : "") + (f.intrus.has(i) ? " intrus" : ""), role: "button", tabindex: "0",
      "aria-label": `${x.auto ? "Proposé" : "Nommé"} : ${f.nom}${f.intrus.has(i) ? " (marqué intrus)" : ""}`, title: "Toucher : marquer comme intrus" },
    cv, x.auto ? el("span", { class: "fiche-badge" }, x.v.niveau >= 2 ? "?" : "??") : null,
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
      el("p", { class: "petit" }, "Un nom qui existe déjà réunit les deux personnes : toutes les photos passent à ce nom, sur tous les appareils."))
  );
}

export function rafraichir() { if (etatFiche) { const { montres } = etatFiche; ouvrir(etatFiche.nom); etatFiche.montres = montres; afficher(); } }

async function enregistrer(texte, annulation) {
  message(texte, "Annuler", async () => { annulation(); apres(); rafraichir(); J.enregistrer().catch(() => {}); }, 15000);
  try { await J.enregistrer(); }
  catch (e) { console.warn("journal", e); message("Gardé sur cet appareil : partira dans OneDrive au prochain essai (connexion ?).", null, null, 8000); }
}

async function retirerIntrus() {
  const f = etatFiche, choisis = [...f.intrus].map((i) => f.liste[i]);
  if (!choisis.length) return;
  const cles = choisis.map((x) => nommer.cleDe(x.v));
  for (const c of cles) J.decider(c, "__inconnu__");
  noter("visage", `Fiche de ${f.nom} : ${choisis.length} visage(s) retiré(s) (marqués « Inconnu »)`, { photos: [...new Set(choisis.map((x) => x.p.id))] });
  apres();
  rafraichir();
  await enregistrer(`${choisis.length} visage(s) retiré(s) de ${f.nom}.`, () => { for (const c of cles) J.decider(c, null); });
}

async function confirmerProposes(liste) {
  const f = etatFiche;
  if (!liste.length) return;
  if (!(await confirmer({ titre: `Confirmer ${nf.format(liste.length)} visages pour ${f.nom} ?`, bouton: "Confirmer", danger: false,
    texte: "Les visages proposés affichés et non marqués deviennent des noms donnés à la main. Ils servent ensuite d'exemples à la reconnaissance." }))) return;
  const cles = liste.map((x) => nommer.cleDe(x.v));
  for (const c of cles) J.decider(c, f.nom);
  noter("visage", `Fiche de ${f.nom} : ${liste.length} nom(s) proposé(s) confirmé(s)`);
  apres();
  rafraichir();
  await enregistrer(`${liste.length} visage(s) confirmé(s) pour ${f.nom}.`, () => { for (const c of cles) J.decider(c, null); });
}

async function renommer(saisi) {
  const f = etatFiche, nouveau = String(saisi || "").trim().replace(/\s+/g, " ");
  if (!nouveau || nouveau === f.nom) return;
  if (nouveau.startsWith("__")) { message("Ce nom n'est pas possible."); return; }
  const existe = [...etat.visages.values()].some((vs) => vs.some((v) => v.nom === nouveau || v.auto === nouveau));
  const ok = await confirmer(existe
    ? { titre: `Réunir « ${f.nom} » avec « ${nouveau} » ?`, bouton: "Réunir", danger: true,
      texte: `Toutes les photos de ${f.nom} passeront au nom de ${nouveau}, sur tous les appareils. On ne pourra pas les séparer ensuite d'un seul geste.` }
    : { titre: `Renommer « ${f.nom} » en « ${nouveau} » ?`, bouton: "Renommer", danger: false,
      texte: "Le nouveau nom s'applique à toutes ses photos, sur tous les appareils (et dans les noms inscrits dans les photos)." });
  if (!ok) return;
  try { await N.renommer(f.nom, nouveau); }
  catch (e) { message("Renommage impossible pour l'instant : " + (e.message || e)); return; }
  noter("personne", existe ? `« ${f.nom} » réuni avec « ${nouveau} »` : `« ${f.nom} » renommé en « ${nouveau} »`);
  apres();
  ouvrir(nouveau);
  message(existe ? `Réuni avec ${nouveau}.` : `Renommé en ${nouveau}.`, null, null, 4000);
}
