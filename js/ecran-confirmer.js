// Écran « À confirmer » : visages des nouvelles photos que l'outil n'a pas nommés seul. Un geste par visage :
// l'un des noms proposés, un autre nom, « Inconnu » ou « Pas un visage » (étiquettes de « Qui est-ce »).
import * as J from "./journal.js";
import * as mini from "./miniatures.js";
import { etat } from "./donnees.js";
import { noter } from "./activite.js";

const $ = (s) => document.querySelector(s);
const el = (tag, attrs = {}, ...enfants) => {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === "class") e.className = v; else if (k.startsWith("on")) e.addEventListener(k.slice(2), v);
    else if (v !== undefined && v !== null && v !== false) e.setAttribute(k, v);
  }
  for (const x of enfants.flat()) if (x != null) e.append(x);
  return e;
};
const pct = (s) => Math.round(s * 100) / 100;

let apres = () => {}, ouvrirPhoto = () => {}, annoncer = () => {}, confirmer = async () => true;
export function installer(options) { ({ apres, ouvrirPhoto, annoncer, confirmer } = options); }
const LIBELLES = { __inconnu__: "Inconnu", __ignore__: "Pas un visage" };

export function nombre() { return J.aConfirmer().length; }

function vignette(id, b) {
  const cv = el("canvas", { class: "visage-a-confirmer", width: 240, height: 240 });
  mini.adresse(id, "c800x800").then((u) => {
    if (!u) return;
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => {
      const W = img.naturalWidth, H = img.naturalHeight, [x, y, w, h] = b;
      const s = Math.max(w * W, h * H) * 1.6, cx = (x + w / 2) * W, cy = (y + h / 2) * H;
      cv.getContext("2d").drawImage(img, cx - s / 2, cy - s / 2, s, s, 0, 0, 240, 240);
    };
    img.src = u;
  }).catch(() => { /* vignette indisponible : la carte reste utilisable */ });
  return cv;
}

function nomsConnus() {
  const n = new Set();
  for (const vs of etat.visages.values()) for (const v of vs) if (v.nom && !v.nom.startsWith("__")) n.add(v.nom);
  return [...n].sort((a, b) => a.localeCompare(b, "fr"));
}

async function decider(item, nom, carte) {
  const cle = item.id + "#" + item.k;
  J.decider(cle, nom);
  noter("visage", `À confirmer : ${LIBELLES[nom] || nom} (proposé : ${item.v.auto || "?"})`, { photos: [item.id] });
  carte.remove();
  apres();
  annoncer(`${LIBELLES[nom] || "Nommé : " + nom}.`, async () => {
    J.decider(cle, null);   // annulation : le visage revient dans la liste, sur tous les appareils
    noter("visage", `À confirmer : décision annulée (${LIBELLES[nom] || nom})`, { photos: [item.id] });
    apres();
    afficher();
    try { await J.enregistrer(); } catch (e) { console.warn("journal", e); }
  });
  try { await J.enregistrer(); } catch (e) { console.warn("journal", e); }
}

// « Autre nom… » : validé par le bouton OK ou la touche Entrée ; un nom inconnu demande confirmation (faute de frappe).
async function autreNom(item, champ, carte, connus) {
  const nom = champ.value.trim().replace(/\s+/g, " ");
  if (!nom) return;
  const existant = connus.find((n) => n.localeCompare(nom, "fr", { sensitivity: "base" }) === 0);
  if (!existant && !(await confirmer({ titre: `Nouvelle personne « ${nom} » ?`, bouton: "Créer", danger: false,
    texte: "Ce nom n'existe pas encore dans le catalogue. Vérifiez l'orthographe : une faute créerait une autre personne." }))) return;
  decider(item, existant || nom, carte);
}

export function afficher() {
  const zone = $("#vue-confirmer");
  const items = J.aConfirmer();
  const connus = nomsConnus();
  const liste = el("datalist", { id: "noms-connus" }, ...connus.map((n) => el("option", { value: n })));
  zone.replaceChildren(liste,
    el("p", { class: "petit marge" }, items.length
      ? `${items.length} visage${items.length > 1 ? "s" : ""} des nouvelles photos à confirmer. Les visages reconnus avec certitude sont déjà nommés ; ceux-ci restent à décider.`
      : "Rien à confirmer pour le moment. Les nouvelles photos sont analysées automatiquement."),
    el("div", { class: "cartes-confirmer" }, ...items.slice(0, 200).map((it) => {
      const carte = el("div", { class: "carte-confirmer" });
      const autre = el("input", { type: "text", list: "noms-connus", placeholder: "Autre nom…", "aria-label": "Autre nom", enterkeyhint: "done" });
      autre.addEventListener("keydown", (ev) => { if (ev.key === "Enter") autreNom(it, autre, carte, connus); });
      const v = it.v;
      carte.append(
        el("button", { class: "carte-photo", title: "Voir la photo", onclick: () => ouvrirPhoto(it.id) }, vignette(it.id, v.b)),
        el("div", { class: "carte-choix" },
          ...(v.top || []).map(([n, s], i) => el("button", { class: i === 0 && v.niveau === "confirmer" ? "principal" : "", onclick: () => decider(it, n, carte) },
            `${n} `, el("small", {}, String(pct(s)).replace(".", ",")))),
          el("div", { class: "ligne-outils" }, autre, el("button", { onclick: () => autreNom(it, autre, carte, connus) }, "OK")),
          el("div", { class: "ligne-outils" },
            el("button", { onclick: () => decider(it, "__inconnu__", carte) }, "Inconnu"),
            el("button", { onclick: () => decider(it, "__ignore__", carte) }, "Pas un visage"))));
      return carte;
    })));
}
