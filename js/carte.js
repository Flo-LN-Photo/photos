// Onglet « Carte » : les photos qui ont une position GPS, regroupées, sur un fond de carte OpenStreetMap.
//  - Fond : tuiles du serveur officiel (choix du 2026-11-28), dans le respect de sa politique d'usage : attribution
//    visible ; seules les tuiles de la zone affichée sont demandées (pas de préchargement de zones, pas de mise en
//    cache par l'application : le service worker ne traite que les fichiers du site) ; en-tête Referer réduit à
//    l'adresse du site, pour les tuiles seulement (le reste de l'application n'en envoie aucun).
//  - Aucune coordonnée de photo n'est envoyée : le serveur de tuiles ne voit que les zones affichées.
//  - Regroupement calculé sur l'appareil, par cases de CASE pixels à l'écran ; toucher un groupe ouvre ses photos.
//  - Leaflet 1.9.4 (BSD-2-Clause, dossier lib/leaflet) n'est chargé qu'à la première ouverture de l'onglet.
import { TUILES } from "./config.js";
import * as mini from "./miniatures.js";

export const CASE = 76;   // côté des cases de regroupement, en pixels d'écran
const nfc = new Intl.NumberFormat("fr-FR", { notation: "compact", maximumFractionDigits: 1 });
const nf = new Intl.NumberFormat("fr-FR");

// Projection de Mercator, comme les tuiles : coordonnées « monde » de 0 à 256 au zoom 0.
export function projeter(lat, lon) {
  const phi = (Math.max(-85.0511, Math.min(85.0511, lat)) * Math.PI) / 180;
  return [((lon + 180) / 360) * 256, ((1 - Math.log(Math.tan(phi) + 1 / Math.cos(phi)) / Math.PI) / 2) * 256];
}
export const aGps = (p) => Number.isFinite(p.lat) && Number.isFinite(p.lon) && !(p.lat === 0 && p.lon === 0);

// Zone = les cases de regroupement d'un groupe, à un zoom donné : exactement les photos du groupe touché.
const cleCase = (cx, cy) => cx * 4194304 + cy;   // 2^22 : sans collision jusqu'au zoom 19
export function dansZone(p, z) {
  if (!aGps(p)) return false;
  const [x, y] = projeter(p.lat, p.lon), k = 2 ** z.zoom;
  z.ensemble ||= new Set(z.cles);
  return z.ensemble.has(cleCase(Math.floor((x * k) / CASE), Math.floor((y * k) / CASE)));
}

let L = null, carte = null, couche = null, info = null, rappels = {}, creation = null;
let pts = { n: 0, xs: new Float64Array(0), ys: new Float64Array(0), photos: [], total: 0 };
let signature = "", cadree = "";

export function installer(r) { rappels = r; }

async function chargerLeaflet() {
  if (window.L) return window.L;
  const base = new URL("../lib/leaflet/", import.meta.url);
  const css = document.createElement("link");
  css.rel = "stylesheet";
  css.href = new URL("leaflet.css", base).href;
  document.head.append(css);
  await new Promise((ok, ko) => {
    const s = document.createElement("script");
    s.src = new URL("leaflet.js", base).href;
    s.onload = ok;
    s.onerror = () => ko(new Error("La carte n'a pas pu être chargée. Vérifiez la connexion, puis rouvrez l'onglet."));
    document.head.append(s);
  });
  return window.L;
}

function majPoints(photos) {
  const sel = photos.filter(aGps);
  const xs = new Float64Array(sel.length), ys = new Float64Array(sel.length);
  sel.forEach((p, i) => { [xs[i], ys[i]] = projeter(p.lat, p.lon); });
  pts = { n: sel.length, xs, ys, photos: sel, total: photos.length };
  signature = `${sel.length}|${sel[0]?.id || ""}|${sel.at(-1)?.id || ""}`;
}

// Affiche (ou met à jour) la carte. ouverture : l'onglet vient d'être ouvert, la vue peut être recadrée sur les photos
// si elles ont changé depuis le dernier cadrage ; sinon (filtre changé, carte ouverte) la vue ne bouge pas.
export async function afficher(conteneur, photos, ouverture = false) {
  majPoints(photos);
  if (!carte) {
    creation ||= creer(conteneur);   // deux appels rapprochés : une seule création
    try { await creation; } catch (e) {
      creation = null;
      conteneur.replaceChildren(Object.assign(document.createElement("p"), { className: "petit marge", textContent: e.message }));
      return;
    }
  } else {
    carte.invalidateSize();
    if (ouverture && signature !== cadree) cadrer();
  }
  majInfo();
  dessiner();
}

async function creer(conteneur) {
  L = await chargerLeaflet();
  const div = Object.assign(document.createElement("div"), { id: "carte" });
  conteneur.replaceChildren(div);
  carte = L.map(div, { worldCopyJump: true, minZoom: 1, maxZoom: TUILES.zoomMax, tapTolerance: 15 });
  carte.attributionControl.setPrefix(false);
  couche = L.layerGroup().addTo(carte);
  const Info = L.Control.extend({ onAdd: () => L.DomUtil.create("div", "info-carte") });
  info = new Info({ position: "topright" }).addTo(carte);
  cadrer();   // vue initiale avant d'ajouter le fond : aucune tuile demandée pour une vue provisoire
  L.tileLayer(TUILES.url, {
    maxZoom: TUILES.zoomMax, attribution: TUILES.attribution,
    referrerPolicy: "strict-origin-when-cross-origin",   // Referer = adresse du site seulement
    keepBuffer: 1, updateWhenIdle: true,
  }).addTo(carte);
  carte.on("moveend", dessiner);
}

function majInfo() {
  if (!info) return;
  const sans = pts.total - pts.n;
  const s = pts.n > 1 ? "s" : "";
  info.getContainer().textContent = pts.n
    ? `${nf.format(pts.n)} photo${s} située${s}${sans ? ` (${nf.format(sans)} sans position)` : ""} · touchez un groupe pour voir ses photos`
    : "Aucune photo avec position GPS parmi les photos filtrées.";
}

function cadrer() {
  cadree = signature;
  if (!pts.n) { carte.setView([30, 0], 2); return; }
  let s = 90, n = -90, w = 180, e = -180;
  for (const p of pts.photos) {
    if (p.lat < s) s = p.lat; if (p.lat > n) n = p.lat;
    if (p.lon < w) w = p.lon; if (p.lon > e) e = p.lon;
  }
  carte.fitBounds([[s, w], [n, e]], { padding: [40, 40], maxZoom: 13 });
}

// Regroupement en deux temps : par cases de la grille de l'écran au zoom courant (toutes les photos), puis, parmi les
// groupes visibles, fusion de ceux qui se chevaucheraient à l'écran (centres à moins d'une vignette). Chaque copie
// visible du monde est traitée (la carte se répète d'ouest en est).
const ECART = 58;   // distance minimale entre deux groupes affichés (pixels)
function dessiner() {
  if (!carte) return;
  couche.clearLayers();
  const z = carte.getZoom(), k = 2 ** z, W = 256 * k, b = carte.getPixelBounds(), marge = CASE;
  const { n, xs, ys, photos } = pts;
  const recent = (i, j) => ((photos[i].dt || "") > (photos[j].dt || "") ? i : j);   // la plus récente représente le groupe
  const cases = new Map();
  for (let i = 0; i < n; i++) {
    const cx = Math.floor((xs[i] * k) / CASE), cy = Math.floor((ys[i] * k) / CASE), cle = cleCase(cx, cy);
    let g = cases.get(cle);
    if (!g) cases.set(cle, (g = { n: 0, sx: 0, sy: 0, rep: i, cles: [cle] }));
    g.n++; g.sx += xs[i]; g.sy += ys[i];
    g.rep = recent(i, g.rep);
  }
  const visibles = [];
  for (const g of cases.values()) {
    const x = (g.sx / g.n) * k, y = (g.sy / g.n) * k;
    if (y < b.min.y - marge || y > b.max.y + marge) continue;
    for (const o of [-W, 0, W]) {
      if (x + o >= b.min.x - marge && x + o <= b.max.x + marge) visibles.push({ ...g, cles: [...g.cles], o, x: x + o, y });
    }
  }
  visibles.sort((a, c) => c.n - a.n);
  const gardes = [];
  for (const g of visibles) {
    const h = gardes.find((h) => h.o === g.o && Math.abs(h.x - g.x) < ECART && Math.abs(h.y - g.y) < ECART);
    if (!h) { gardes.push(g); continue; }
    h.n += g.n; h.sx += g.sx; h.sy += g.sy; h.cles.push(...g.cles); h.rep = recent(g.rep, h.rep);
  }
  for (const g of gardes) ajouter(g, carte.unproject([(g.sx / g.n) * k + g.o, (g.sy / g.n) * k], z), z);
}

function ajouter(g, position, zoom) {
  const p = pts.photos[g.rep];
  const html = `<div class="groupe${g.n === 1 ? " seul" : ""}"><img alt=""><b>${g.n > 1 ? nfc.format(g.n) : ""}</b></div>`;
  const m = L.marker(position, {
    icon: L.divIcon({ className: "groupe-carte", html, iconSize: [56, 56], iconAnchor: [28, 28] }),
    title: g.n > 1 ? `${nf.format(g.n)} photos` : "1 photo", riseOnHover: true,
  });
  m.on("click", () => rappels.ouvrirZone?.({ zoom, cles: g.cles, n: g.n, rep: p.id }));
  m.addTo(couche);
  const img = m.getElement()?.querySelector("img");
  if (img) mini.demander(p.id, (url) => { if (url) img.src = url; }, mini.TAILLE_CARTE);
}

export const ouverte = () => !!carte;
