// Adresses des miniatures fournies par OneDrive, demandées par lots de 20 et gardées en mémoire.
// La résolution suit la taille des vignettes à l'écran (réglage petit / moyen / grand).
import { lot } from "./graph.js";

let tailleGrille = "c300x300_crop";
const urls = new Map();          // "taille|id" -> adresse (ou "" si pas de miniature)
const attente = new Map();       // "taille|id" -> [rappels]
let file = [];                   // clés à demander, les plus prioritaires en dernier
let actifs = 0;
const PARALLELE = 3;

// Choisit la résolution des vignettes d'après leur taille affichée (en pixels CSS).
export function definirTaille(pxCss) {
  const besoin = pxCss * Math.min(3, window.devicePixelRatio || 1);
  const n = [160, 240, 300, 400, 600].find((c) => c >= besoin) || 600;
  tailleGrille = `c${n}x${n}_crop`;
}

const cleDe = (id, taille = tailleGrille) => taille + "|" + id;

export function connue(id) { return urls.get(cleDe(id)); }

// taille : celle de la grille par défaut ; une autre pour la carte (vignettes des groupes)
export function demander(id, rappel, taille) {
  const cle = cleDe(id, taille);
  if (urls.has(cle)) { rappel(urls.get(cle)); return; }
  if (!attente.has(cle)) { attente.set(cle, []); file.push(cle); }
  attente.get(cle).push(rappel);
  pomper();
}

// Vignettes des groupes de la carte.
export const TAILLE_CARTE = "c120x120_crop";
const GRILLE = /^c(160|240|300|400|600)x\1_crop\|/;   // tailles de la grille (voir definirTaille)

// Ne garder en file que ce qui est encore visible (défilement rapide, changement de taille). Seules les vignettes de la
// grille sont concernées : celles de la carte et des avatars restent demandées.
export function garderSeulement(ids) {
  const garder = new Set(ids.map((id) => cleDe(id)));
  const aRetirer = (c) => GRILLE.test(c) && !garder.has(c);
  const retires = file.filter(aRetirer);
  file = file.filter((c) => !aRetirer(c));
  for (const c of retires) attente.delete(c);   // redemandées si elles redeviennent visibles
}

function pomper() {
  while (actifs < PARALLELE && file.length) {
    const cles = file.splice(Math.max(0, file.length - 20), 20);
    actifs++;
    lot(cles.map((c) => { const [t, id] = c.split("|"); return `/me/drive/items/${id}/thumbnails?select=${t}`; }))
      .then((reps) => reps.forEach((r, k) => { const t = cles[k].split("|")[0]; fournir(cles[k], r ? r.value?.[0]?.[t]?.url || "" : null); }))
      .catch(() => cles.forEach((c) => fournir(c, null)))
      .finally(() => { actifs--; pomper(); });
  }
}

// url : adresse ; "" : pas de miniature pour ce fichier (gardé en mémoire) ; null : échec (réseau, surcharge) — rien
// n'est gardé, la vignette sera redemandée la prochaine fois qu'elle s'affiche.
function fournir(cle, url) {
  if (url !== null) urls.set(cle, url);
  const cb = attente.get(cle);
  attente.delete(cle);
  cb?.forEach((f) => f(url));
}

// Grande image (visionneuse) ou miniature d'une taille donnée.
const grandes = new Map();
export async function adresse(id, taille = "c1600x1600") {
  const cle = id + "|" + taille;
  if (grandes.has(cle)) return grandes.get(cle);
  const [r] = await lot([`/me/drive/items/${id}/thumbnails?select=${taille}`]);
  const url = r?.value?.[0]?.[taille]?.url || "";
  if (url) grandes.set(cle, url);   // pas de mémoire des échecs ni des miniatures pas encore prêtes : redemandées
  return url;
}

// Les adresses OneDrive expirent : on les oublie au bout d'une heure.
setInterval(() => { urls.clear(); grandes.clear(); }, 60 * 60 * 1000);
