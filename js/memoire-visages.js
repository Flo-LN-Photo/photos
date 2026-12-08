// Visages découpés gardés sur l'appareil (demande du 2026-12-08 : « avec une mémoire de 300 ou 400 Mo, limiter encore
// les demandes à OneDrive »). Chaque vignette de visage (fiche Personne, groupes, « À confirmer », « Nommer », avatars)
// demandait à OneDrive l'adresse d'un aperçu de 800 ou 1 600 px, le téléchargeait (≈ 100 à 300 Ko) puis n'en gardait que
// le visage. Ouvrir une fiche de 1 400 visages recommençait tout à chaque fois. Maintenant, le visage découpé (JPEG de
// 240 px, ≈ 10 à 20 Ko) est rangé dans le Cache Storage « pf-visages-v1 » : à la fois suivante, il s'affiche tout de suite,
// sans aucune demande. Au plus MAX visages (≈ 375 Mo) ; au-delà, les moins récemment vus sont retirés. Effacé à la
// déconnexion (auth.js), et visage par visage quand la photo change (rotation, retouche : oublierPhoto).
// Si OneDrive refusait la lecture des pixels (CORS), le visage est quand même dessiné, mais pas gardé.
import * as mini from "./miniatures.js";
import * as cache from "./stockage.js";

export const CACHE = "pf-visages-v1";
const MAX = 25000, COTE = 240;
const adresseCache = (cle) => `${location.origin}/__visage/${encodeURIComponent(cle)}`;

// Dernière utilisation de chaque visage gardé (pour retirer les plus anciens), enregistrée toutes les 30 s au plus.
let index = null, aSauver = false;
function lireIndex() {
  // visages gardés absents de l'index (page fermée avant son enregistrement) : ajoutés comme les plus anciens
  index ||= cache.lire("visages-index").then(async (l) => {
    const m = new Map(Array.isArray(l) ? l : []);
    try {
      const prefixe = adresseCache("");
      for (const r of await (await ouvrirCache()).keys()) {
        const cle = decodeURIComponent(r.url.slice(prefixe.length));
        if (r.url.startsWith(prefixe) && !m.has(cle)) { m.set(cle, 0); aSauver = true; }
      }
    } catch { /* rien */ }
    return m;
  }).catch(() => new Map());
  return index;
}
async function sauverIndex() {
  if (!aSauver || !index) return;
  aSauver = false;
  const m = await index;
  cache.ecrire("visages-index", [...m]).catch(() => {});
}
setInterval(sauverIndex, 30000);
if (typeof document !== "undefined") document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") sauverIndex(); });

const ouvrirCache = () => (typeof caches !== "undefined" ? caches.open(CACHE) : Promise.reject(new Error("pas de Cache Storage")));

// Le Cache Storage fait foi (l'index, enregistré moins souvent, ne sert qu'à choisir les visages à retirer).
async function lireGarde(cle) {
  const m = await lireIndex();
  try {
    const r = await (await ouvrirCache()).match(adresseCache(cle));
    if (!r) { if (m.delete(cle)) aSauver = true; return null; }
    m.set(cle, Date.now()); aSauver = true;
    return await createImageBitmap(await r.blob());
  } catch { return null; }
}

async function garder(cle, blob) {
  if (!blob) return;
  try {
    const c = await ouvrirCache();
    await c.put(adresseCache(cle), new Response(blob, { headers: { "Content-Type": "image/jpeg" } }));
    const m = await lireIndex();
    m.set(cle, Date.now()); aSauver = true;
    if (m.size > MAX) {
      // les 10 % les moins récemment vus sont retirés
      const vieux = [...m].sort((a, b) => a[1] - b[1]).slice(0, Math.ceil(MAX / 10));
      for (const [k] of vieux) { m.delete(k); c.delete(adresseCache(k)).catch(() => {}); }
    }
  } catch { /* stockage plein ou indisponible : le visage reste seulement affiché */ }
}

// Photo tournée ou retouchée : ses visages gardés ne valent plus.
export async function oublierPhoto(id) {
  const m = await lireIndex();
  const debut = id + "|";
  let c = null;
  for (const k of [...m.keys()]) {
    if (!k.startsWith(debut)) continue;
    m.delete(k); aSauver = true;
    try { c ||= await ouvrirCache(); c.delete(adresseCache(k)).catch(() => {}); } catch { /* rien */ }
  }
}

// Déconnexion : tout est effacé (le Cache Storage par auth.js) ; l'index en mémoire aussi.
export function vider() { index = Promise.resolve(new Map()); aSauver = false; }

function charger(u, cors) {
  return new Promise((ok, ko) => {
    const img = new Image();
    img.referrerPolicy = "no-referrer";
    if (cors) img.crossOrigin = "anonymous";
    img.onload = () => ok(img);
    img.onerror = () => ko(new Error("image"));
    img.src = u;
  });
}

// Dessine dans le canvas (carré, n'importe quelle taille) le visage b ([x, y, l, h], fractions de la photo) de la photo
// id, avec la marge donnée (1,6 = 60 % autour). adresse(id, taille) -> Promise<adresse de l'aperçu> ; par défaut
// mini.adresse. Rend true si le visage est dessiné.
export async function dessiner(cv, { id, b, taille = "c800x800", marge = 1.4, adresse = (i, t) => mini.adresse(i, t) }) {
  const cle = `${id}|${taille}|${marge}|${b.map((x) => (+x).toFixed(4)).join(",")}`;
  const ctx = cv.getContext("2d");
  const bmp = await lireGarde(cle);
  if (bmp) { ctx.drawImage(bmp, 0, 0, cv.width, cv.height); bmp.close?.(); return true; }
  // aperçu de OneDrive : avec lecture des pixels (pour le garder) ; adresse périmée : une nouvelle, une fois ;
  // lecture refusée : dessiné sans être gardé
  let img = null, cors = true;
  for (let essai = 0; essai < 3 && !img; essai++) {
    const u = await adresse(id, taille).catch(() => "");
    if (!u) return false;
    try { img = await charger(u, cors); }
    catch {
      if (essai === 0) mini.oublier(id, taille);   // adresse sans doute périmée
      else cors = false;
    }
  }
  if (!img) return false;
  const W = img.naturalWidth, H = img.naturalHeight, [x, y, w, h] = b;
  const s = Math.max(w * W, h * H) * marge, cx = (x + w / 2) * W, cy = (y + h / 2) * H;
  // le visage est découpé une fois à COTE px (ce qui est gardé), puis copié dans le canvas affiché
  const t = document.createElement("canvas");
  t.width = t.height = COTE;
  t.getContext("2d").drawImage(img, cx - s / 2, cy - s / 2, s, s, 0, 0, COTE, COTE);
  ctx.drawImage(t, 0, 0, cv.width, cv.height);
  if (cors) t.toBlob((blob) => garder(cle, blob), "image/jpeg", 0.85);
  return true;
}
