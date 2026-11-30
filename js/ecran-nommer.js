// Nommer ou corriger un visage depuis la visionneuse (étape 7, 2026-11-29) : on touche le cadre d'un visage, on choisit
// un nom (proposé, connu ou nouveau), « Inconnu » ou « Pas un visage ». Vaut pour tous les visages : ceux des photos
// récentes (analysées par un appareil) comme ceux du catalogue. La décision est écrite dans le journal de l'appareil
// (journaux/<appareil>.json, champ « decisions ») : « <photo>#<n> » pour un visage d'une photo récente,
// « cat:<identifiant du visage dans le catalogue> » pour un visage du catalogue. Elle s'applique aussitôt sur tous les
// appareils et sera reprise dans la base au prochain export (scripts/exporter.py). Annuler = décision vide, plus récente.
import * as J from "./journal.js";
import * as mini from "./miniatures.js";
import { etat } from "./donnees.js";
import { $, el } from "./outils.js";
import { noter } from "./activite.js";

let message = () => {}, confirmer = async () => false, apres = () => {}, nomsFrequents = () => [];
export function installer(o) { ({ message, confirmer, apres, nomsFrequents } = o); }
const LIBELLES = { __inconnu__: "Inconnu", __ignore__: "Pas un visage" };
export const cleDe = (v) => (v.nouveau ? v.id : "cat:" + v.id);

function nomsConnus() {
  const n = new Set();
  for (const vs of etat.visages.values()) for (const v of vs) if (v.nom && !etat.speciaux.has(v.nom)) n.add(v.nom);
  return [...n].sort((a, b) => a.localeCompare(b, "fr"));
}

function vignette(p, b) {
  const cv = el("canvas", { class: "visage-a-confirmer", width: 120, height: 120 });
  mini.adresse(p.id, "c800x800").then((u) => {
    if (!u) return;
    const img = new Image();
    img.onload = () => {
      const W = img.naturalWidth, H = img.naturalHeight, [x, y, w, h] = b;
      const s = Math.max(w * W, h * H) * 1.6, cx = (x + w / 2) * W, cy = (y + h / 2) * H;
      cv.getContext("2d").drawImage(img, cx - s / 2, cy - s / 2, s, s, 0, 0, 120, 120);
    };
    img.src = u;
  }).catch(() => {});
  return cv;
}

async function decider(v, nom, texte) {
  const cle = cleDe(v);
  const photo = photoOuverte?.id || (v.nouveau ? String(v.id).split("#")[0] : null);
  const ancienne = J.decisionBrute(cle);   // « Annuler » la rétablit
  J.decider(cle, nom);
  noter("visage", `Visionneuse : ${texte} (avant : ${v.nom || (v.auto ? v.auto + " proposé" : "sans nom")} ; ${v.ajout ? "visage ajouté à la main" : v.nouveau ? "photo récente" : "catalogue, visage " + v.id})`,
    photo ? { photos: [photo] } : {});
  fermer();
  apres({ nom });
  message(texte, "Annuler", () => { J.retablir(cle, ancienne); noter("visage", `Visionneuse : correction annulée (${cle})`); apres({ annulation: true }); J.enregistrer().catch(() => {}); }, 15000);
  try { await J.enregistrer(); }
  catch (e) { console.warn("journal", e); message("Nom gardé sur cet appareil : il partira dans OneDrive au prochain essai (connexion ?).", null, null, 8000); }
}

let photoOuverte = null;
export function ouvrir(p, v) {
  photoOuverte = p;
  const d = $("#nommer");
  const connus = nomsConnus();
  const actuel = v.nom && !etat.speciaux.has(v.nom) ? v.nom : null;
  const propose = !v.nom && v.auto && !etat.speciaux.has(v.auto) ? v.auto : null;
  // suggestions : le nom proposé et les 3 meilleurs candidats de la reconnaissance, puis TOUTES les 10 personnes les
  // plus fréquentes (avant le 2026-11-30 la liste s'arrêtait à 6 noms : les 8e et 9e personnes n'y étaient jamais)
  const sugg = [];
  for (const n of [propose, ...(v.top || []).slice(0, 3).map(([n]) => n), ...nomsFrequents()]) {
    if (n && n !== actuel && !etat.speciaux.has(n) && !sugg.includes(n)) sugg.push(n);
  }
  const champ = el("input", { type: "text", list: "nommer-connus", placeholder: "Autre nom…", "aria-label": "Autre nom", enterkeyhint: "done" });
  const autre = async () => {
    const nom = champ.value.trim().replace(/\s+/g, " ");
    if (!nom) { champ.focus(); return; }
    const existant = connus.find((n) => n.localeCompare(nom, "fr", { sensitivity: "base" }) === 0);
    if (!existant && !(await confirmer({ titre: `Nouvelle personne « ${nom} » ?`, bouton: "Créer", danger: false,
      texte: "Ce nom n'existe pas encore. Vérifiez l'orthographe : une faute créerait une autre personne." }))) return;
    decider(v, existant || nom, `Nommé : ${existant || nom}.`);
  };
  champ.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); autre(); } });
  const deja = J.decisionDe?.(cleDe(v));
  $("#nommer-corps").replaceChildren(
    el("div", { class: "ligne-outils" }, vignette(p, v.b), el("div", {},
      el("p", {}, actuel ? `Nommé : ${actuel}` : v.nom ? LIBELLES[v.nom] || "Sans nom" : propose ? `Proposé : ${propose} ?` : v.ajout ? "Nouveau visage" : "Visage sans nom"),
      el("p", { class: "petit" }, actuel || v.nom ? "Touchez un autre nom pour corriger." : "Qui est-ce ?"))),
    el("datalist", { id: "nommer-connus" }, ...connus.map((n) => el("option", { value: n }))),
    el("div", { class: "choix-noms" }, ...sugg.map((n) => el("button", { class: n === propose ? "principal" : "", onclick: () => decider(v, n, `Nommé : ${n}.`) },
      n === propose ? `✓ ${n}` : n))),
    el("div", { class: "ligne-outils" }, champ, el("button", { onclick: autre }, "OK")),
    el("div", { class: "ligne-outils" },
      el("button", { onclick: () => decider(v, "__inconnu__", "Visage marqué « Inconnu ».") }, "Inconnu"),
      el("button", { onclick: () => decider(v, "__ignore__", "Marqué « Pas un visage ».") }, "Pas un visage"),
      deja ? el("button", { onclick: () => decider(v, null, v.ajout ? "Cadre retiré." : "Correction annulée : nom d'origine rétabli.") },
        v.ajout ? "Retirer ce cadre" : "Annuler ma correction") : null));
  d.showModal();
}
export function fermer() { if ($("#nommer").open) $("#nommer").close(); }
$("#nommer-fermer").addEventListener("click", fermer);
