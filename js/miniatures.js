// Adresses des miniatures fournies par OneDrive, demandées par lots de 20 et gardées en mémoire.
import { lot } from "./graph.js";

const TAILLE_GRILLE = "c300x300_crop";
const urls = new Map();          // id -> adresse (ou "" si pas de miniature)
const attente = new Map();       // id -> [rappels]
let file = [];                   // ids à demander, les plus prioritaires en dernier
let actifs = 0;
const PARALLELE = 3;

export function connue(id) { return urls.get(id); }

export function demander(id, rappel) {
  if (urls.has(id)) { rappel(urls.get(id)); return; }
  if (!attente.has(id)) { attente.set(id, []); file.push(id); }
  attente.get(id).push(rappel);
  pomper();
}

// Ne garder en file que ce qui est encore visible (défilement rapide).
export function garderSeulement(ids) {
  const garder = new Set(ids);
  const retires = file.filter((id) => !garder.has(id));
  file = file.filter((id) => garder.has(id));
  for (const id of retires) attente.delete(id);   // redemandées si elles redeviennent visibles
}

const enVol = new Set();
function pomper() {
  while (actifs < PARALLELE && file.length) {
    const ids = file.splice(Math.max(0, file.length - 20), 20);
    ids.forEach((id) => enVol.add(id));
    actifs++;
    lot(ids.map((id) => `/me/drive/items/${id}/thumbnails?select=${TAILLE_GRILLE}`))
      .then((reps) => reps.forEach((r, k) => fournir(ids[k], r?.value?.[0]?.[TAILLE_GRILLE]?.url || "")))
      .catch(() => ids.forEach((id) => { enVol.delete(id); const cb = attente.get(id); attente.delete(id); cb?.forEach((f) => f(null)); }))
      .finally(() => { actifs--; pomper(); });
  }
}

function fournir(id, url) {
  enVol.delete(id);
  urls.set(id, url);
  const cb = attente.get(id);
  attente.delete(id);
  cb?.forEach((f) => f(url));
}

// Grande image (visionneuse) ou miniature d'une taille donnée.
const grandes = new Map();
export async function adresse(id, taille = "c1600x1600") {
  const cle = id + "|" + taille;
  if (grandes.has(cle)) return grandes.get(cle);
  const [r] = await lot([`/me/drive/items/${id}/thumbnails?select=${taille}`]);
  const url = r?.value?.[0]?.[taille]?.url || "";
  grandes.set(cle, url);
  return url;
}

// Les adresses OneDrive expirent : on les oublie au bout d'une heure.
setInterval(() => { urls.clear(); grandes.clear(); }, 60 * 60 * 1000);
