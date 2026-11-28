// Écran « À confirmer » : visages des nouvelles photos que l'outil n'a pas nommés seul. Un geste par visage :
// l'un des noms proposés, un autre nom, « Inconnu » ou « Pas un visage » (étiquettes de « Qui est-ce »).
import * as J from "./journal.js";
import * as mini from "./miniatures.js";
import { etat } from "./donnees.js";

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

let apres = () => {}, ouvrirPhoto = () => {};
export function installer(options) { ({ apres, ouvrirPhoto } = options); }

export function nombre() { return J.aConfirmer().length; }

function vignette(id, b) {
  const cv = el("canvas", { class: "visage-a-confirmer", width: 120, height: 120 });
  mini.adresse(id, "c800x800").then((u) => {
    if (!u) return;
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => {
      const W = img.naturalWidth, H = img.naturalHeight, [x, y, w, h] = b;
      const s = Math.max(w * W, h * H) * 1.6, cx = (x + w / 2) * W, cy = (y + h / 2) * H;
      cv.getContext("2d").drawImage(img, cx - s / 2, cy - s / 2, s, s, 0, 0, 120, 120);
    };
    img.src = u;
  });
  return cv;
}

function nomsConnus() {
  const n = new Set();
  for (const vs of etat.visages.values()) for (const v of vs) if (v.nom && !v.nom.startsWith("__")) n.add(v.nom);
  return [...n].sort((a, b) => a.localeCompare(b, "fr"));
}

async function decider(item, nom, carte) {
  J.decider(item.id + "#" + item.k, nom);
  carte.remove();
  apres();
  try { await J.enregistrer(); } catch (e) { console.warn("journal", e); }
}

export function afficher() {
  const zone = $("#vue-confirmer");
  const items = J.aConfirmer();
  const liste = el("datalist", { id: "noms-connus" }, ...nomsConnus().map((n) => el("option", { value: n })));
  zone.replaceChildren(liste,
    el("p", { class: "petit marge" }, items.length
      ? `${items.length} visage${items.length > 1 ? "s" : ""} des nouvelles photos à confirmer. Les visages reconnus avec certitude sont déjà nommés ; ceux-ci restent à décider.`
      : "Rien à confirmer pour le moment. Les nouvelles photos sont analysées automatiquement."),
    el("div", { class: "cartes-confirmer" }, ...items.slice(0, 200).map((it) => {
      const carte = el("div", { class: "carte-confirmer" });
      const autre = el("input", { type: "text", list: "noms-connus", placeholder: "Autre nom…", "aria-label": "Autre nom" });
      autre.addEventListener("keydown", (ev) => { if (ev.key === "Enter" && autre.value.trim()) decider(it, autre.value.trim(), carte); });
      const v = it.v;
      carte.append(
        el("button", { class: "carte-photo", title: "Voir la photo", onclick: () => ouvrirPhoto(it.id) }, vignette(it.id, v.b)),
        el("div", { class: "carte-choix" },
          ...(v.top || []).map(([n, s], i) => el("button", { class: i === 0 && v.niveau === "confirmer" ? "principal" : "", onclick: () => decider(it, n, carte) },
            `${n} `, el("small", {}, String(pct(s)).replace(".", ",")))),
          autre,
          el("div", { class: "ligne-outils" },
            el("button", { onclick: () => decider(it, "__inconnu__", carte) }, "Inconnu"),
            el("button", { onclick: () => decider(it, "__ignore__", carte) }, "Pas un visage"))));
      return carte;
    })));
}
