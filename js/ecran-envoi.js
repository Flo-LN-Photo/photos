// Écran « Envoyer » : aperçu, taille, rotation, recadrage (glisser le cadre ou ses coins), luminosité, retrait du GPS.
import * as E from "./envoi.js";
import { noter } from "./activite.js";

const $ = (s) => document.querySelector(s);
const ESSAI = location.pathname.endsWith("essai.html");   // crochets de vérification : banc d'essai seulement
let src = null, bmp = null, petit = null, etatEnvoi = E.etatInitial(), fichier = null, photo = null, jeton = 0, minuterie = null;
let vue = { k: 1, ox: 0, oy: 0 };   // passage image -> aperçu
const APERCU_MAX = 1600;   // l'aperçu (recadrage au doigt) est dessiné depuis une copie réduite : pas de saccades
// Erreur en français pour l'utilisateur (le détail reste dans la console).
function enClair(e) {
  console.warn("envoi", e);
  if (!navigator.onLine) return "pas de connexion Internet";
  if (e?.name === "NotAllowedError") return "le partage a été refusé par le téléphone ou le navigateur";
  if (e?.name === "InvalidStateError" || e?.name === "EncodingError") return "image illisible (format non pris en charge)";
  if (e?.name === "TypeError" || e?.name === "AbortError") return "pas de réponse de OneDrive (connexion ?)";
  const m = e?.message || "";
  return /[à-ÿ]/i.test(m) ? m : "erreur inattendue";
}

export const ouvert = () => !$("#envoi").hidden;

export async function ouvrirEnvoi(p) {
  photo = p;
  etatEnvoi = E.etatInitial();
  fichier = null;
  if (!ouvert()) history.pushState("panneau", "");
  $("#envoi").hidden = false;
  $("#envoi-titre").textContent = p.nom;
  $("#envoi-video").hidden = p.ty !== "v";
  $("#envoi-outils").hidden = p.ty === "v";
  majControles();
  etatTexte("Préparation de la photo…");
  boutons(false);
  const mon = ++jeton;
  try {
    if (p.ty === "v") {
      src = await E.source(p);
      if (mon !== jeton) return;
      fichier = new File([src.blob], p.nom, { type: src.blob.type || "video/mp4" });
      etatTexte(`Vidéo d'origine, ${(fichier.size / 1e6).toFixed(1)} Mo, sans retouche.`);
      boutons(true);
      return;
    }
    // audit I14 (2026-11-29) : la taille proposée (1 600 px) se fait depuis la miniature OneDrive de 2 048 px ; l'original
    // (plusieurs Mo) n'est téléchargé que si l'on choisit « Taille d'origine »
    await chargerImage(p, true, mon);
    if (mon !== jeton) return;
    await produire();
  } catch (e) {
    console.error(e);
    etatTexte("Impossible de préparer cette photo : " + enClair(e) + ".");
  }
}
// Charge l'image (miniature 2 048 px si « reduite », sinon l'original) ; un recadrage déjà tracé suit le changement d'échelle.
async function chargerImage(p, reduite, mon) {
  const s = await E.source(p, { reduite });
  if (mon !== jeton) return;
  s.complet = !reduite;   // la meilleure version disponible (l'original, ou la grande miniature d'un format illisible)
  const b = await createImageBitmap(s.blob, { imageOrientation: "from-image" });
  if (mon !== jeton) { b.close?.(); return; }
  const k = bmp ? b.width / bmp.width : 1;
  if (etatEnvoi.crop && k !== 1) etatEnvoi.crop = { x: etatEnvoi.crop.x * k, y: etatEnvoi.crop.y * k, w: etatEnvoi.crop.w * k, h: etatEnvoi.crop.h * k };
  if (petit && petit !== bmp) petit.close?.();
  bmp?.close?.();
  src = s; bmp = b;
  const r = Math.min(1, APERCU_MAX / Math.max(bmp.width, bmp.height));
  petit = r < 1 ? await createImageBitmap(bmp, { resizeWidth: Math.round(bmp.width * r), resizeHeight: Math.round(bmp.height * r), resizeQuality: "medium" }) : bmp;
  apercu();
}
// « Taille d'origine » choisie alors que l'image vient de la miniature : on télécharge l'original
async function originalSiBesoin() {
  if (etatEnvoi.taille !== "origine" || !photo || src?.complet || photo.ty === "v") return;
  const mon = ++jeton;
  boutons(false);
  etatTexte("Téléchargement de la photo d'origine…");
  try { await chargerImage(photo, false, mon); } catch (e) { if (mon === jeton) etatTexte("Photo d'origine indisponible : " + enClair(e) + "."); }
}

export function fermerEnvoi() {
  $("#envoi").hidden = true;
  jeton++;
  if (petit && petit !== bmp) petit.close?.();
  bmp?.close?.();
  bmp = null; petit = null; src = null; fichier = null;
}

function etatTexte(t) { $("#envoi-info").textContent = t; }
function boutons(actifs) { $("#btn-envoyer").disabled = !actifs; $("#btn-telecharger").disabled = !actifs; }

function majControles() {
  for (const r of document.querySelectorAll('input[name="envoi-taille"]')) r.checked = r.value === etatEnvoi.taille;
  $("#envoi-cadre").value = etatEnvoi.cadre;
  $("#envoi-lum").value = etatEnvoi.lum;
  $("#envoi-gps").checked = etatEnvoi.sansGps;
}

// Fichier final, recalculé peu après chaque changement.
function aProduire() {
  boutons(false);
  etatTexte("Préparation…");
  clearTimeout(minuterie);
  minuterie = setTimeout(produire, 300);
}
async function produire() {
  if (!bmp) return;
  const mon = ++jeton;
  const f = await E.preparer(src, bmp, etatEnvoi, photo.nom);
  if (mon !== jeton) return;
  fichier = f;
  if (ESSAI) window.__envoi = { fichier: f, etat: { ...etatEnvoi } };
  let dims = "";
  if (f.type === "image/jpeg") {
    const b = await createImageBitmap(f);
    dims = `${b.width} × ${b.height} px · `;
    b.close();
  }
  const intact = E.intact(src, etatEnvoi);
  etatTexte(`Prêt : ${dims}${f.size > 1e6 ? (f.size / 1e6).toFixed(1) + " Mo" : Math.round(f.size / 1e3) + " Ko"} · ${f.type === "image/jpeg" ? "JPEG" : f.type}`
    + (intact ? " · fichier d'origine, avec ses informations (dont la position GPS) et son nom"
      : etatEnvoi.sansGps ? " · sans position GPS ni autres informations, nom neutre" : " · réencodée, sans les informations de la photo"));
  boutons(true);
}

// ------------------------------------------------------------------ aperçu et recadrage
function apercu() {
  const cv = $("#envoi-canevas");
  const zone = $("#envoi-apercu");
  const [W, H] = E.dimsTournees(bmp, etatEnvoi.rot);
  const dpr = window.devicePixelRatio || 1;
  const k = Math.min(zone.clientWidth / W, zone.clientHeight / H);
  cv.style.width = Math.round(W * k) + "px";
  cv.style.height = Math.round(H * k) + "px";
  cv.width = Math.round(W * k * dpr);
  cv.height = Math.round(H * k * dpr);
  vue = { k: k * dpr, W, H };
  const ctx = cv.getContext("2d");
  const r = petit.width / bmp.width;   // copie réduite : mêmes proportions, coordonnées multipliées par r
  const image = E.dessiner(petit, { ...etatEnvoi, crop: null }, (k * dpr) / r);
  ctx.drawImage(image, 0, 0);
  const c = etatEnvoi.crop;
  if (c) {
    const s = vue.k;
    ctx.fillStyle = "rgba(0,0,0,.55)";
    ctx.beginPath();
    ctx.rect(0, 0, cv.width, cv.height);
    ctx.rect(c.x * s, c.y * s, c.w * s, c.h * s);
    ctx.fill("evenodd");
    ctx.strokeStyle = "#fff";
    ctx.lineWidth = 2 * dpr;
    ctx.strokeRect(c.x * s, c.y * s, c.w * s, c.h * s);
    ctx.fillStyle = "#fff";
    for (const [x, y] of coins(c)) ctx.fillRect(x * s - 6 * dpr, y * s - 6 * dpr, 12 * dpr, 12 * dpr);
  }
}
const coins = (c) => [[c.x, c.y], [c.x + c.w, c.y], [c.x, c.y + c.h], [c.x + c.w, c.y + c.h]];

let geste = null;
function versImage(ev) {
  const r = $("#envoi-canevas").getBoundingClientRect();
  const s = vue.k / (window.devicePixelRatio || 1);
  return [(ev.clientX - r.left) / s, (ev.clientY - r.top) / s];
}
function borner(c) {
  const { W, H } = vue;
  c.w = Math.max(20, Math.min(c.w, W)); c.h = Math.max(20, Math.min(c.h, H));
  c.x = Math.max(0, Math.min(c.x, W - c.w)); c.y = Math.max(0, Math.min(c.y, H - c.h));
  return c;
}
function rapport() {
  if (etatEnvoi.cadre === "libre") return 0;
  const [a, b] = etatEnvoi.cadre.split(":").map(Number);
  return a / b;
}
function debut(ev) {
  if (!bmp) return;
  const [x, y] = versImage(ev);
  const c = etatEnvoi.crop;
  const tol = 22 / (vue.k / (window.devicePixelRatio || 1));
  if (c) {
    const i = coins(c).findIndex(([cx, cy]) => Math.abs(cx - x) < tol && Math.abs(cy - y) < tol);
    if (i >= 0) { geste = { mode: "coin", i, fixe: coins(c)[3 - i] }; }
    else if (x > c.x && x < c.x + c.w && y > c.y && y < c.y + c.h) geste = { mode: "deplacer", dx: x - c.x, dy: y - c.y };
  }
  if (!geste) geste = { mode: "coin", i: 3, fixe: [x, y] };   // nouveau cadre tiré depuis ce point
  try { $("#envoi-canevas").setPointerCapture(ev.pointerId); } catch { /* pointeur déjà relâché */ }
}
function bouger(ev) {
  if (!geste) return;
  const [x, y] = versImage(ev);
  if (geste.mode === "deplacer") {
    const c = etatEnvoi.crop;
    etatEnvoi.crop = borner({ ...c, x: x - geste.dx, y: y - geste.dy });
  } else {
    const [fx, fy] = geste.fixe;
    let w = Math.abs(x - fx), h = Math.abs(y - fy);
    const r = rapport();
    if (r) { if (w / h > r) w = h * r; else h = w / r; }
    const c = { x: x < fx ? fx - w : fx, y: y < fy ? fy - h : fy, w, h };
    if (w > 5 && h > 5) etatEnvoi.crop = borner(c);
  }
  apercu();
}
function fin() {
  if (!geste) return;
  geste = null;
  aProduire();
}

// ------------------------------------------------------------------ envoi de plusieurs photos (sélection)
// Rien n'est téléchargé à l'ouverture : « Préparer » réduit les photos (depuis la miniature OneDrive de 2 048 px pour
// les tailles réduites), puis « Envoyer » ouvre le partage. Avec « retirer le GPS », les vidéos sont laissées de côté :
// elles partiraient avec leur position.
const MAX_LOT = 50;
let lot = { photos: [], fichiers: [], jeton: 0 };
export const lotOuvert = () => !$("#envoi-lot").hidden;

export function ouvrirEnvoiLot(photos) {
  if (!lotOuvert()) history.pushState("panneau", "");
  $("#envoi-lot").hidden = false;
  lot.photos = photos.slice(0, MAX_LOT);
  $("#envoi-lot-titre").textContent = `Envoyer ${lot.photos.length} ${lot.photos.length > 1 ? "éléments" : "élément"}`;
  aPreparer();
}
export function fermerEnvoiLot() { $("#envoi-lot").hidden = true; lot.jeton++; lot.fichiers = []; }

function choixLot() {
  const taille = document.querySelector('input[name="envoi-lot-taille"]:checked')?.value || "1600";
  const sansGps = $("#envoi-lot-gps").checked;
  const videos = lot.photos.filter((p) => p.ty === "v");
  const gardees = sansGps ? lot.photos.filter((p) => p.ty !== "v") : lot.photos;
  return { taille, sansGps, videos, gardees };
}
// Réglages changés : les fichiers sont à refaire.
function aPreparer() {
  lot.jeton++;
  lot.fichiers = [];
  const { taille, sansGps, videos, gardees } = choixLot();
  const mobile = navigator.connection?.type === "cellular";
  // ce qui part réellement, selon les réglages (les originaux dans OneDrive ne changent jamais)
  $("#envoi-lot-explication").textContent = (taille === "origine" && !sansGps
    ? "Les photos partent telles quelles : fichiers d'origine, avec leurs informations (date, appareil, position GPS) et leur nom."
    : `Chaque photo est ${taille === "origine" ? "réencodée en taille d'origine" : "réduite et réencodée"} sur l'appareil, sans ses informations (date, appareil, position GPS)`
      + (sansGps ? ", avec un nom neutre." : ", avec son nom d'origine."))
    + (!sansGps && videos.length ? " Les vidéos partent telles quelles, avec leur position GPS." : "")
    + " Les originaux dans OneDrive ne changent pas.";
  $("#envoi-lot-info").textContent = `${gardees.length} à envoyer`
    + (sansGps && videos.length ? ` ; ${videos.length} vidéo${videos.length > 1 ? "s" : ""} laissée${videos.length > 1 ? "s" : ""} de côté (les vidéos gardent leur position GPS : décochez la case pour les envoyer quand même)` : "")
    + (lot.photos.length >= MAX_LOT ? ` (limité à ${MAX_LOT} par envoi)` : "")
    + `. Touchez « Préparer »${taille === "origine" ? " (originaux téléchargés : plusieurs Mo chacun)" : ""}.`
    + (mobile ? " Attention : connexion mobile, les téléchargements comptent dans votre forfait." : "");
  $("#btn-preparer-lot").disabled = !gardees.length;
  $("#btn-preparer-lot").hidden = false;
  $("#btn-envoyer-lot").disabled = $("#btn-telecharger-lot").disabled = true;
}

let assurerSession = async () => true;   // fournie par app.js (session Microsoft valable avant une action longue)
async function preparerLot() {
  if (!(await assurerSession())) return;
  const mon = ++lot.jeton;
  const { taille, sansGps, gardees } = choixLot();
  const info = $("#envoi-lot-info");
  $("#btn-preparer-lot").disabled = true;
  $("#btn-envoyer-lot").disabled = $("#btn-telecharger-lot").disabled = true;
  const fichiers = [], echecs = [], ids = [];   // ids : photos réellement préparées (journal d'activité)
  for (const [k, p] of gardees.entries()) {
    info.textContent = `Préparation ${k + 1} / ${gardees.length}…`;
    try {
      // taille réduite : l'image est réencodée de toute façon, la miniature OneDrive de 2 048 px suffit
      const s = await E.source(p, { reduite: taille !== "origine" });
      if (mon !== lot.jeton) return;
      if (p.ty === "v") { fichiers.push(new File([s.blob], p.nom, { type: s.blob.type || "video/mp4" })); ids.push(p.id); continue; }
      const b = await createImageBitmap(s.blob, { imageOrientation: "from-image" });
      fichiers.push(await E.preparer(s, b, { ...E.etatInitial(), taille, sansGps }, p.nom, `photo-${String(k + 1).padStart(2, "0")}.jpg`));
      ids.push(p.id);
      b.close();
    } catch (e) { echecs.push(p.nom); console.warn(e); }
    if (mon !== lot.jeton) return;
  }
  lot.fichiers = fichiers;
  lot.ids = ids;
  if (ESSAI) window.__envoiLot = fichiers;
  const total = fichiers.reduce((s, f) => s + f.size, 0);
  info.textContent = `Prêt : ${fichiers.length} ${fichiers.length > 1 ? "fichiers" : "fichier"}, ${(total / 1e6).toFixed(1)} Mo`
    + (echecs.length ? ` ; impossible de préparer : ${echecs.length}` : "")
    + (fichiers.length > 30 ? " · WhatsApp n'accepte que 30 photos à la fois." : "");
  $("#btn-preparer-lot").hidden = true;
  $("#btn-envoyer-lot").disabled = $("#btn-telecharger-lot").disabled = !fichiers.length;
}

// ------------------------------------------------------------------ commandes
export function installer({ retour, sessionAvantAction }) {
  if (sessionAvantAction) assurerSession = sessionAvantAction;
  $("#envoi-lot-tailles").replaceChildren(...E.TAILLES_ENVOI.map(([v, lib]) => {
    const l = document.createElement("label");
    const i = Object.assign(document.createElement("input"), { type: "radio", name: "envoi-lot-taille", value: v, checked: v === "1600" });
    i.addEventListener("change", aPreparer);
    l.append(i, " " + lib);
    return l;
  }));
  $("#envoi-lot-gps").addEventListener("change", aPreparer);
  $("#btn-preparer-lot").addEventListener("click", preparerLot);
  $("#btn-fermer-envoi-lot").addEventListener("click", retour);
  $("#btn-envoyer-lot").addEventListener("click", async () => {
    try {
      const r = await E.partager(lot.fichiers);
      if (r === "telecharge") $("#envoi-lot-info").textContent = "Le partage n'est pas disponible ici : les photos ont été téléchargées.";
      if (r !== "annule") {
        const { taille, sansGps } = choixLot();
        noter("envoi", `${lot.fichiers.length} fichier${lot.fichiers.length > 1 ? "s" : ""} ${r === "partage" ? "partagé(s)" : "téléchargé(s)"} (taille ${taille}, ${sansGps ? "sans GPS" : "avec informations d'origine"})`,
          { photos: lot.ids || [] });
      }
    } catch (e) { $("#envoi-lot-info").textContent = "Envoi impossible : " + enClair(e) + "."; }
  });
  $("#btn-telecharger-lot").addEventListener("click", () => lot.fichiers.forEach((f) => E.telecharger(f)));
  $("#envoi-cadre").replaceChildren(...E.CADRES.map(([v, lib]) => Object.assign(document.createElement("option"), { value: v, textContent: lib })));
  $("#envoi-tailles").replaceChildren(...E.TAILLES_ENVOI.map(([v, lib]) => {
    const l = document.createElement("label");
    const i = Object.assign(document.createElement("input"), { type: "radio", name: "envoi-taille", value: v });
    l.append(i, " " + lib);
    return l;
  }));
  const cv = $("#envoi-canevas");
  cv.addEventListener("pointerdown", debut);
  cv.addEventListener("pointermove", bouger);
  cv.addEventListener("pointerup", fin);
  cv.addEventListener("pointercancel", fin);
  $("#btn-fermer-envoi").addEventListener("click", retour);
  for (const b of document.querySelectorAll("[data-rot]")) b.addEventListener("click", () => {
    if (!bmp) return;
    etatEnvoi.rot = (etatEnvoi.rot + +b.dataset.rot + 360) % 360;
    const [W, H] = E.dimsTournees(bmp, etatEnvoi.rot);
    etatEnvoi.crop = E.cadreCentre(W, H, etatEnvoi.cadre);
    apercu(); aProduire();
  });
  $("#envoi-cadre").addEventListener("change", (ev) => {
    etatEnvoi.cadre = ev.target.value;
    if (!bmp) return;
    const [W, H] = E.dimsTournees(bmp, etatEnvoi.rot);
    etatEnvoi.crop = E.cadreCentre(W, H, etatEnvoi.cadre);
    apercu(); aProduire();
  });
  $("#btn-sans-cadre").addEventListener("click", () => { etatEnvoi.crop = null; etatEnvoi.cadre = "libre"; majControles(); if (bmp) { apercu(); aProduire(); } });
  $("#envoi-lum").addEventListener("input", (ev) => { etatEnvoi.lum = +ev.target.value; if (bmp) { apercu(); aProduire(); } });
  for (const r of document.querySelectorAll('input[name="envoi-taille"]')) r.addEventListener("change", async () => { etatEnvoi.taille = r.value; await originalSiBesoin(); aProduire(); });
  $("#envoi-gps").addEventListener("change", (ev) => { etatEnvoi.sansGps = ev.target.checked; aProduire(); });
  $("#btn-envoyer").addEventListener("click", async () => {
    if (!fichier) return;
    try {
      const r = await E.partager([fichier]);
      if (r === "telecharge") etatTexte("Le partage n'est pas disponible ici : la photo a été téléchargée.");
      if (r !== "annule" && photo) noter("envoi", `« ${photo.nom} » ${r === "partage" ? "partagée" : "téléchargée"} (taille ${etatEnvoi.taille}, ${etatEnvoi.sansGps ? "sans GPS" : "avec informations"}${etatEnvoi.crop || etatEnvoi.rot || etatEnvoi.lum ? ", retouchée" : ""})`, { photos: [photo.id] });
    } catch (e) { etatTexte("Envoi impossible : " + enClair(e) + "."); }
  });
  $("#btn-telecharger").addEventListener("click", () => { if (fichier) E.telecharger(fichier); });
  window.addEventListener("resize", () => { if (ouvert() && bmp) apercu(); });
}
