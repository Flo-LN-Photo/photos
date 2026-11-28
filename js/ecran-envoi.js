// Écran « Envoyer » : aperçu, taille, rotation, recadrage (glisser le cadre ou ses coins), luminosité, retrait du GPS.
import * as E from "./envoi.js";

const $ = (s) => document.querySelector(s);
let src = null, bmp = null, etatEnvoi = E.etatInitial(), fichier = null, photo = null, jeton = 0, minuterie = null;
let vue = { k: 1, ox: 0, oy: 0 };   // passage image -> aperçu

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
    src = await E.source(p);
    if (mon !== jeton) return;
    if (p.ty === "v") {
      fichier = new File([src.blob], p.nom, { type: src.blob.type || "video/mp4" });
      etatTexte(`Vidéo d'origine, ${(fichier.size / 1e6).toFixed(1)} Mo, sans retouche.`);
      boutons(true);
      return;
    }
    bmp = await createImageBitmap(src.blob, { imageOrientation: "from-image" });
    if (mon !== jeton) return;
    apercu();
    await produire();
  } catch (e) {
    console.error(e);
    etatTexte("Impossible de préparer cette photo : " + (e.message || e));
  }
}

export function fermerEnvoi() {
  $("#envoi").hidden = true;
  jeton++;
  bmp?.close?.();
  bmp = null; src = null; fichier = null;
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
  window.__envoi = { fichier: f, etat: { ...etatEnvoi } };   // pour les essais
  let dims = "";
  if (f.type === "image/jpeg") {
    const b = await createImageBitmap(f);
    dims = `${b.width} × ${b.height} px · `;
    b.close();
  }
  const e = etatEnvoi;
  const intact = !e.rot && !e.crop && !e.lum && e.taille === "origine" && !e.sansGps && src.original;
  etatTexte(`Prêt : ${dims}${f.size > 1e6 ? (f.size / 1e6).toFixed(1) + " Mo" : Math.round(f.size / 1e3) + " Ko"} · ${f.type === "image/jpeg" ? "JPEG" : f.type}`
    + (intact ? " · fichier d'origine, avec ses informations (dont la position GPS)" : " · sans position GPS ni autres informations"));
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
  const image = E.dessiner(bmp, { ...etatEnvoi, crop: null }, k * dpr);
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
const MAX_LOT = 50;
let lot = { photos: [], fichiers: [], jeton: 0 };
export const lotOuvert = () => !$("#envoi-lot").hidden;

export function ouvrirEnvoiLot(photos) {
  if (!lotOuvert()) history.pushState("panneau", "");
  $("#envoi-lot").hidden = false;
  lot.photos = photos.slice(0, MAX_LOT);
  $("#envoi-lot-titre").textContent = `Envoyer ${lot.photos.length} ${lot.photos.length > 1 ? "photos" : "photo"}`;
  preparerLot();
}
export function fermerEnvoiLot() { $("#envoi-lot").hidden = true; lot.jeton++; lot.fichiers = []; }

async function preparerLot() {
  const mon = ++lot.jeton;
  const taille = document.querySelector('input[name="envoi-lot-taille"]:checked')?.value || "1600";
  const sansGps = $("#envoi-lot-gps").checked;
  const info = $("#envoi-lot-info");
  $("#btn-envoyer-lot").disabled = $("#btn-telecharger-lot").disabled = true;
  const fichiers = [], echecs = [];
  for (const [k, p] of lot.photos.entries()) {
    info.textContent = `Préparation ${k + 1} / ${lot.photos.length}…`;
    try {
      const s = await E.source(p);
      if (mon !== lot.jeton) return;
      if (p.ty === "v") { fichiers.push(new File([s.blob], p.nom, { type: s.blob.type || "video/mp4" })); continue; }
      const b = await createImageBitmap(s.blob, { imageOrientation: "from-image" });
      fichiers.push(await E.preparer(s, b, { ...E.etatInitial(), taille, sansGps }, p.nom));
      b.close();
    } catch (e) { echecs.push(p.nom); console.warn(e); }
    if (mon !== lot.jeton) return;
  }
  lot.fichiers = fichiers;
  window.__envoiLot = fichiers;   // pour les essais
  const total = fichiers.reduce((s, f) => s + f.size, 0);
  info.textContent = `Prêt : ${fichiers.length} ${fichiers.length > 1 ? "fichiers" : "fichier"}, ${(total / 1e6).toFixed(1)} Mo`
    + (echecs.length ? ` ; impossible de préparer : ${echecs.join(", ")}` : "")
    + (lot.photos.length >= MAX_LOT ? ` (limité à ${MAX_LOT} photos par envoi)` : "")
    + (fichiers.length > 30 ? " · WhatsApp n'accepte que 30 photos à la fois." : "");
  $("#btn-envoyer-lot").disabled = $("#btn-telecharger-lot").disabled = !fichiers.length;
}

// ------------------------------------------------------------------ commandes
export function installer({ retour }) {
  $("#envoi-lot-tailles").replaceChildren(...E.TAILLES_ENVOI.map(([v, lib]) => {
    const l = document.createElement("label");
    const i = Object.assign(document.createElement("input"), { type: "radio", name: "envoi-lot-taille", value: v, checked: v === "1600" });
    i.addEventListener("change", preparerLot);
    l.append(i, " " + lib);
    return l;
  }));
  $("#envoi-lot-gps").addEventListener("change", preparerLot);
  $("#btn-fermer-envoi-lot").addEventListener("click", retour);
  $("#btn-envoyer-lot").addEventListener("click", async () => {
    try {
      const r = await E.partager(lot.fichiers);
      if (r === "telecharge") $("#envoi-lot-info").textContent = "Le partage n'est pas disponible ici : les photos ont été téléchargées.";
    } catch (e) { $("#envoi-lot-info").textContent = "Envoi impossible : " + (e.message || e); }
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
  for (const r of document.querySelectorAll('input[name="envoi-taille"]')) r.addEventListener("change", () => { etatEnvoi.taille = r.value; aProduire(); });
  $("#envoi-gps").addEventListener("change", (ev) => { etatEnvoi.sansGps = ev.target.checked; aProduire(); });
  $("#btn-envoyer").addEventListener("click", async () => {
    if (!fichier) return;
    try {
      const r = await E.partager([fichier]);
      if (r === "telecharge") etatTexte("Le partage n'est pas disponible ici : la photo a été téléchargée.");
    } catch (e) { etatTexte("Envoi impossible : " + (e.message || e)); }
  });
  $("#btn-telecharger").addEventListener("click", () => { if (fichier) E.telecharger(fichier); });
  window.addEventListener("resize", () => { if (ouvert() && bmp) apercu(); });
}
