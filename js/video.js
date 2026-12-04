// Lecteur vidéo intégré à la visionneuse, et coupe du début et de la fin (demande du 2026-11-29).
// Lecture : directement depuis OneDrive (adresse de téléchargement temporaire, lue par plages : la vidéo démarre
// sans être téléchargée en entier). Coupe : voir mp4.js ; le résultat est une NOUVELLE vidéo, enregistrée à côté de
// l'originale dans OneDrive (« … (extrait 0.12-0.45).mp4 »), qui n'est jamais modifiée. Elle apparaît ensuite dans
// la grille avec la synchronisation.
import { adresseFichier, envoyerParSession } from "./graph.js";
import * as mini from "./miniatures.js";
import { lecteur, preparerCoupe } from "./mp4.js";
import { $, nf } from "./outils.js";
import { noter } from "./activite.js";

let message = () => {}, messageErreur = (e) => String(e), confirmer = async () => false, synchroniser = () => {}, sessionPrete = async () => true;
export function installer(o) { ({ message, messageErreur, confirmer, synchroniser, sessionPrete } = o); }

const v = $("#vis-video");
let courante = null, info = null, enCours = false;

// Vidéo en train de jouer : le travail de fond (aperçus d'avance, analyse des visages, synchronisation) attend
// (2026-12-04 : « c'est très saccadé, l'image se fige sans cesse »).
export const enLecture = () => !v.hidden && !v.paused && !v.ended;

// Chargement d'avance (2026-12-04). Les vidéos 4K des téléphones dépassent souvent ce que le réseau donne (mesuré :
// 91 Mo pour 12 s, ≈ 60 Mbit/s) ; le navigateur repart dès qu'il a quelques images, puis se fige de nouveau, sans fin.
// Ici, à chaque arrêt faute de données : pause, mesure de la vitesse de chargement (secondes de vidéo reçues par seconde),
// et reprise seulement quand ce qui est chargé d'avance suffit pour aller jusqu'au bout sans nouvel arrêt (ou 8 s
// d'avance si le réseau suit). L'avancement s'affiche sur la vidéo.
const attenteZone = document.createElement("div");
attenteZone.id = "vis-video-attente";
attenteZone.hidden = true;
v.after(attenteZone);
let attente = null;   // { minuterie, debut, reprendre }
const finChargee = () => {
  for (let i = 0; i < v.buffered.length; i++) if (v.buffered.start(i) <= v.currentTime + 0.3 && v.buffered.end(i) >= v.currentTime) return v.buffered.end(i);
  return v.currentTime;
};
function finAttente() {
  if (!attente) return;
  clearInterval(attente.minuterie);
  attente = null;
  attenteZone.hidden = true;
}
function attendreTampon() {
  if (attente || v.hidden || !Number.isFinite(v.duration)) return;
  const reprendre = !v.paused;
  v.pause();
  const mesures = [[performance.now(), finChargee()]];
  attente = { reprendre, minuterie: setInterval(() => {
    const maintenant = performance.now(), fin = finChargee(), reste = v.duration - v.currentTime, avance = fin - v.currentTime;
    mesures.push([maintenant, fin]);
    while (mesures.length > 2 && maintenant - mesures[0][0] > 6000) mesures.shift();
    const [t0, f0] = mesures[0];
    const vitesse = maintenant - t0 > 1500 ? (fin - f0) / ((maintenant - t0) / 1000) : 0;   // s de vidéo par s
    // d'avance nécessaire pour finir sans arrêt : ce qui manque en jouant à la vitesse 1 pendant que ça charge
    const besoin = vitesse >= 1.05 ? Math.min(reste, 8) : Math.min(reste, reste * (1 - vitesse) + 2);
    const pct = Math.min(99, Math.round((100 * avance) / Math.max(besoin, 0.1)));
    attenteZone.textContent = `Chargement de la vidéo… ${pct} %`;
    attenteZone.hidden = false;
    if (avance >= besoin - 0.05 || fin >= v.duration - 0.1) {
      const r = attente.reprendre;
      finAttente();
      if (r) v.play().catch(() => {});
    }
  }, 500) };
}
v.addEventListener("waiting", () => { if (!v.seeking) attendreTampon(); });
v.addEventListener("seeking", finAttente);
v.addEventListener("play", () => { if (attente) { attente.reprendre = true; v.pause(); } });

// Formats que les navigateurs ne lisent pas (anciennes caméras : 55 .avi, 13 .mts, 1 .wmv dans la base du 28/11) : on
// ne tente même pas, l'aperçu reste et le message propose OneDrive, qui sait les convertir (2026-11-29).
const ILLISIBLES = /\.(avi|mts|m2ts|wmv|mpg|mpeg|vob|flv)$/i;
export const lisible = (p) => !ILLISIBLES.test(p.nom || "");

export async function lire(p, img) {
  courante = p; info = null;
  const poster = mini.adresseConnue(p.id, "c1600x1600") || mini.connue(p.id);   // grand aperçu s'il est déjà connu
  if (!lisible(p)) {
    message("Ce format de vidéo ne se lit pas dans l'application : touchez « Lire dans OneDrive ».", null, null, 10000);
    return;
  }
  try {
    const it = await adresseFichier(p.id);
    if (courante !== p) return;
    info = it;
    if (poster) v.poster = poster; else v.removeAttribute("poster");
    // erreur de lecture (audit M11) : adresse expirée (plus d'une heure de pause) → redemandée une fois, à la même
    // position ; format que ce navigateur ne lit pas → retour à l'image et « Lire dans OneDrive »
    let reessaye = false;
    v.onerror = async () => {
      if (courante !== p) return;
      if (!reessaye) {
        reessaye = true;
        const t = v.currentTime;
        try { const n = await adresseFichier(p.id); if (courante !== p) return; info = n; v.src = n["@microsoft.graph.downloadUrl"]; v.currentTime = t; return; }
        catch { /* message ci-dessous */ }
      }
      v.hidden = true; img.hidden = false;
      message("Cette vidéo ne peut pas être lue ici (format non pris en charge par ce navigateur ?) : touchez « Lire dans OneDrive ».", null, null, 10000);
    };
    // son sans image (vidéo d'iPhone en HEVC sur un téléphone qui ne la décode pas) : même message (2026-11-29)
    v.onloadedmetadata = () => {
      if (courante === p && v.videoWidth === 0 && v.videoHeight === 0)
        message("L'image de cette vidéo ne peut pas être affichée sur cet appareil : touchez « Lire dans OneDrive ».", null, null, 10000);
    };
    v.preload = "auto";   // chargement commencé dès l'ouverture, avant même l'appui sur lecture
    v.src = it["@microsoft.graph.downloadUrl"];
    v.hidden = false;
    img.hidden = true;
  } catch (e) {
    if (courante === p) message("Lecture impossible : " + messageErreur(e) + ". Essayez « Lire dans OneDrive ».");
  }
}
export function arreter() {
  finAttente();
  courante = null;
  v.onerror = null;
  v.onloadedmetadata = null;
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

// Formats coupables (conteneurs MP4 / QuickTime) : le bouton n'est proposé que pour eux (audit M10).
export const coupable = (p) => p.ty === "v" && /\.(mp4|m4v|mov|3gp)$/i.test(p.nom);

// Coupe : la table de la vidéo est lue d'abord, pour annoncer la taille de la copie avant de confirmer (et prévenir en
// données mobiles) ; « Arrêter » interrompt lecture et envoi ; l'écran reste allumé pendant l'opération (audit I6).
let arret = null;
async function creer() {
  if (enCours) {
    const a = arret;   // la coupe peut se terminer pendant la confirmation : on garde la commande de cet envoi-là
    if (a && await confirmer({ titre: "Arrêter la coupe ?", bouton: "Arrêter", texte: "La copie en cours n'est pas créée. L'originale ne change pas." })) a.abort();
    return;
  }
  if (!courante || !info) return;
  const p = courante, it = info, a = tDeb(), b = tFin();
  if (b - a < 0.5) { message("Choisissez un passage d'au moins une demi-seconde."); return; }
  if (!(await sessionPrete())) return;
  enCours = true;
  arret = new AbortController();
  v.pause();   // la lecture et la coupe se partageraient la connexion
  const bouton = $("#coupe-creer");
  bouton.textContent = "Arrêter";
  const etat = (t) => { $("#coupe-info").textContent = t; };
  let verrou = null;
  try { verrou = await navigator.wakeLock?.request("screen"); } catch { /* le navigateur refuse : tant pis */ }
  try {
    etat("Lecture de la table de la vidéo…");
    let adresse = it["@microsoft.graph.downloadUrl"];
    const L = lecteur(adresse, arret.signal);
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
    const mo = nf.format(Math.round(c.taille / 1e5) / 10);
    const mobile = navigator.connection?.type === "cellular";
    etat(`Copie prête à créer : ${mo} Mo.`);
    if (!(await confirmer({ titre: "Créer la copie coupée ?", bouton: "Créer la copie", danger: false,
      texte: `Extrait de ${fmt(c.debutReel)} à ${fmt(c.finReelle)} (${mo} Mo, téléchargés puis renvoyés par cet appareil). `
        + `Une nouvelle vidéo est enregistrée à côté de « ${p.nom} » dans OneDrive ; l'originale ne change pas.`
        + (mobile ? " Attention : connexion mobile, ces données comptent dans votre forfait." : "") }))) { etat("Coupe annulée."); return; }
    const ext = (p.nom.match(/\.[^.]+$/) || [".mp4"])[0];
    const mmss = (s) => `${Math.floor(s / 60)}m${String(Math.floor(s % 60)).padStart(2, "0")}`;   // « 0m05 »
    const nom = `${p.nom.replace(/\.[^.]+$/, "")} (extrait ${mmss(c.debutReel)}-${mmss(Math.ceil(c.finReelle))})${ext}`;
    etat(`Création de la copie (${mo} Mo)…`);
    const r = await envoyerParSession(`/me/drive/items/${it.parentReference.id}:/${encodeURIComponent(nom)}:`, { taille: c.taille, lire: c.lire },
      { comportement: "rename", signal: arret.signal, progres: (n, t) => etat(`Création de la copie : ${Math.round((100 * n) / t)} % — gardez l'application ouverte.`) });
    etat(`Copie créée : « ${r.name || nom} », à côté de l'originale.`);
    noter("video", `Copie coupée créée : « ${r.name || nom} » (${mo} Mo, de ${fmt(c.debutReel)} à ${fmt(c.finReelle)}) ; originale « ${p.nom} » inchangée`, { photos: [p.id] });
    message(`Copie coupée créée dans OneDrive : « ${r.name || nom} ». Elle apparaît dans la grille après la synchronisation.`, null, null, 15000);
    synchroniser();
  } catch (e) {
    console.warn("coupe", e);
    etat(arret.signal.aborted ? "Coupe arrêtée : aucune copie créée." : "Coupe impossible : " + messageErreur(e) + ".");
    noter(arret.signal.aborted ? "video" : "erreur", arret.signal.aborted ? `Coupe de « ${p.nom} » arrêtée` : `Coupe de « ${p.nom} » impossible : ${messageErreur(e)}`, { photos: [p.id] });
  } finally {
    enCours = false; arret = null;
    bouton.textContent = "Créer la copie coupée";
    verrou?.release?.().catch(() => {});
  }
}
