// Noms de lieux hors ligne : localité la plus proche des coordonnées GPS d'une photo, parmi les localités de plus
// de 1 000 habitants du monde (GeoNames, licence CC BY 4.0, fichier lieux/villes.json.gz). Aucune coordonnée
// n'est envoyée à un service : tout est calculé sur l'appareil.

const CELLULE = 0.5;   // degrés
let villes = null, pays = null, grille = null;
const nomsPays = (() => { try { return new Intl.DisplayNames(["fr"], { type: "region" }); } catch { return null; } })();

export const attribution = "Noms de lieux : GeoNames (geonames.org), licence CC BY 4.0";

export function nomPays(cc) {
  try { return (nomsPays && nomsPays.of(cc)) || cc; } catch { return cc; }
}

const cle = (i, j) => i * 4096 + j;

export async function chargerLieux() {
  if (villes) return true;
  const r = await fetch("lieux/villes.json.gz");
  if (!r.ok) throw new Error("liste des lieux introuvable");
  // selon l'hébergeur, le fichier arrive compressé (gzip) ou déjà décompressé par le navigateur
  const octets = new Uint8Array(await r.arrayBuffer());
  const gz = octets[0] === 0x1f && octets[1] === 0x8b;
  const texte = gz ? await new Response(new Blob([octets]).stream().pipeThrough(new DecompressionStream("gzip"))).text()
    : new TextDecoder().decode(octets);
  const d = JSON.parse(texte);
  villes = d.villes; pays = d.pays;
  grille = new Map();
  for (let k = 0; k < villes.length; k++) {
    const v = villes[k], c = cle(Math.floor(v[1] / 1e4 / CELLULE), Math.floor(v[2] / 1e4 / CELLULE));
    if (!grille.has(c)) grille.set(c, []);
    grille.get(c).push(k);
  }
  return true;
}

export const lieuxCharges = () => !!villes;

// -> { id, cle, nom, pays (code), km } ou null (liste pas chargée, ou rien à moins d'environ 150 km).
// cle : même nom dans le même pays et la même région (regroupe les arrondissements d'une ville, sépare les
// communes homonymes de régions différentes).
export function lieuDe(lat, lon) {
  if (!villes || lat == null || lon == null || (lat === 0 && lon === 0)) return null;
  const i0 = Math.floor(lat / CELLULE), j0 = Math.floor(lon / CELLULE), kx = Math.cos((lat * Math.PI) / 180);
  let meilleur = -1, d2 = Infinity;
  for (let rayon = 0; rayon <= 3; rayon++) {
    for (let i = i0 - rayon; i <= i0 + rayon; i++) for (let j = j0 - rayon; j <= j0 + rayon; j++) {
      if (Math.max(Math.abs(i - i0), Math.abs(j - j0)) !== rayon) continue;   // seulement le pourtour de l'anneau
      for (const k of grille.get(cle(i, j)) || []) {
        const v = villes[k], dy = v[1] / 1e4 - lat, dx = (v[2] / 1e4 - lon) * kx, d = dx * dx + dy * dy;
        if (d < d2) { d2 = d; meilleur = k; }
      }
    }
    // une localité trouvée dans l'anneau r est forcément plus proche que tout ce qui est au-delà de l'anneau r+1
    if (meilleur >= 0 && Math.sqrt(d2) <= rayon * CELLULE * Math.min(1, kx)) break;
  }
  if (meilleur < 0) return null;
  const v = villes[meilleur];
  return { id: meilleur, cle: `${pays[v[3]]}|${v[4] || ""}|${v[0]}`, nom: v[0], pays: pays[v[3]], km: Math.sqrt(d2) * 111.2 };
}

export function libelle(l, avecPays = true) {
  if (!l) return "";
  const p = l.pays === "FR" || !avecPays ? "" : ` (${nomPays(l.pays)})`;
  return (l.km > 15 ? `à ${Math.round(l.km)} km de ${l.nom}` : l.nom) + p;
}
