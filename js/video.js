// Lecteur vidéo intégré à la visionneuse, et coupe du début et de la fin (demande du 2026-11-29).
// Lecture : directement depuis OneDrive (adresse de téléchargement temporaire, lue par plages : la vidéo démarre
// sans être téléchargée en entier). Coupe : voir mp4.js ; le résultat est une NOUVELLE vidéo, enregistrée à côté de
// l'originale dans OneDrive (« … (extrait 0.12-0.45).mp4 »), qui n'est jamais modifiée. Elle apparaît ensuite dans
// la grille avec la synchronisation.
import { adresseFichier, envoyerParSession } from "./graph.js";
import * as mini from "./miniatures.js";
import { lecteur, preparerCoupe } from "./mp4.js";
import { $, nf } from "./outils.js";

let message = () => {}, messageErreur = (e) => String(e), confirmer = async () => false, synchroniser = () => {};
export function installer(o) { ({ message, messageErreur, confirmer, synchroniser } = o); }

const v = $("#vis-video");
let courante = null, info = null, enCours = false;

export async function lire(p, img) {
  courante = p; info = null;
  const poster = mini.connue(p.id);
  try {
    const it = await adresseFichier(p.id);
    if (courante !== p) return;
    info = it;
    if (poster) v.poster = poster; else v.removeAttribute("poster");
    v.src = it["@microsoft.graph.downloadUrl"];
    v.hidden = false;
    img.hidden = true;
  } catch (e) {
    if (courante === p) message("Lecture impossible : " + messageErreur(e) + ". Essayez « Lire dans OneDrive ».");
  }
}
export function arreter() {
  courante = null;
  if (!v.hidden || v.getAttribute("src")) { v.pause(); v.removeAttribute("src"); v.load(); }
  v.hidden = true;
}

// ------------------------------------------------------------------ coupe
const deb = $("#coupe-debut"), fin = $("#coupe-fin");
const fmt = (s) => { const m = Math.floor(s / 60), r = s - 60 * m; return `${m}:${r.toFixed(1).padStart(4, "0")}`; };
const duree = () => (Number.isFinite(v.duration) ? v.duration : 0);
const tDeb = () => (deb.value / 1000) * duree(), tFin = () => (fin.value / 1000) * duree();
function majTextes() {
  $("#coupe-t-debut").textContent = fmt(tDeb());
  $("#coupe-t-fin").textContent = fmt(tFin());
  $("#coupe-duree").textContent = ` — extrait de ${fmt(Math.max(0, tFin() - tDeb()))} sur ${fmt(duree())}`;
}
export function ouvrirCoupe(p) {
  if (courante?.id !== p.id || v.hidden) { message("La vidéo n'est pas encore chargée : réessayez dans un instant."); return; }
  const go = () => {
    deb.value = 0; fin.value = 1000;
    $("#coupe").hidden = false;
    $("#coupe-info").textContent = "La vidéo d'origine n'est jamais modifiée : une nouvelle copie est créée à côté d'elle dans OneDrive. "
      + "Le début se cale sur l'image clé la plus proche avant le point choisi (souvent moins d'une seconde avant).";
    majTextes();
  };
  if (duree()) go(); else v.addEventListener("loadedmetadata", go, { once: true });
}
export function fermerCoupe() { $("#coupe").hidden = true; }
deb.addEventListener("input", () => { if (+deb.value > +fin.value - 5) deb.value = +fin.value - 5; v.currentTime = tDeb(); majTextes(); });
fin.addEventListener("input", () => { if (+fin.value < +deb.value + 5) fin.value = +deb.value + 5; v.currentTime = tFin(); majTextes(); });
$("#coupe-ici-debut").addEventListener("click", () => { if (duree()) { deb.value = Math.min(+fin.value - 5, Math.round((v.currentTime / duree()) * 1000)); majTextes(); } });
$("#coupe-ici-fin").addEventListener("click", () => { if (duree()) { fin.value = Math.max(+deb.value + 5, Math.round((v.currentTime / duree()) * 1000)); majTextes(); } });
$("#coupe-annuler").addEventListener("click", fermerCoupe);
$("#coupe-creer").addEventListener("click", creer);

async function creer() {
  if (enCours || !courante || !info) return;
  const p = courante, it = info, a = tDeb(), b = tFin();
  if (b - a < 0.5) { message("Choisissez un passage d'au moins une demi-seconde."); return; }
  if (!(await confirmer({ titre: "Créer la copie coupée ?", bouton: "Créer la copie", danger: false,
    texte: `Extrait de ${fmt(a)} à ${fmt(b)}. Une nouvelle vidéo est enregistrée à côté de « ${p.nom} » dans OneDrive ; l'originale ne change pas.` }))) return;
  enCours = true;
  v.pause();   // la lecture et la coupe se partageraient la connexion
  const bouton = $("#coupe-creer");
  bouton.disabled = true;
  const etat = (t) => { $("#coupe-info").textContent = t; };
  try {
    etat("Lecture de la table de la vidéo…");
    let adresse = it["@microsoft.graph.downloadUrl"];
    const L = lecteur(adresse);
    // l'adresse de téléchargement expire (environ 1 h) : redemandée une fois si OneDrive la refuse
    const lireSur = { lire: async (x, y) => {
      try { return await L.lire(x, y); }
      catch (e) {
        if (![401, 403, 404, 410].includes(e.status)) throw e;
        adresse = (await adresseFichier(p.id))["@microsoft.graph.downloadUrl"]; L.changer(adresse);
        return L.lire(x, y);
      }
    } };
    const c = await preparerCoupe(lireSur, it.size, a, b);
    const ext = (p.nom.match(/\.[^.]+$/) || [".mp4"])[0];
    const mmss = (s) => `${Math.floor(s / 60)}m${String(Math.floor(s % 60)).padStart(2, "0")}`;   // « 0m05 »
    const nom = `${p.nom.replace(/\.[^.]+$/, "")} (extrait ${mmss(c.debutReel)}-${mmss(Math.ceil(c.finReelle))})${ext}`;
    etat(`Création de la copie (${nf.format(Math.round(c.taille / 1e5) / 10)} Mo)…`);
    const r = await envoyerParSession(`/me/drive/items/${it.parentReference.id}:/${encodeURIComponent(nom)}:`, { taille: c.taille, lire: c.lire },
      { comportement: "rename", progres: (n, t) => etat(`Création de la copie : ${Math.round((100 * n) / t)} %…`) });
    etat(`Copie créée : « ${r.name || nom} », à côté de l'originale.`);
    message(`Copie coupée créée dans OneDrive : « ${r.name || nom} ». Elle apparaît dans la grille après la synchronisation.`, null, null, 15000);
    synchroniser();
  } catch (e) {
    console.warn("coupe", e);
    etat("Coupe impossible : " + messageErreur(e) + ".");
  } finally { enCours = false; bouton.disabled = false; }
}
