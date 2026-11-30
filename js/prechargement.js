// Préchargement de la visionneuse (demande du 2026-11-29 : « les photos mettent 1 à 2 secondes pour être nettes ») :
// les photos voisines de celle affichée (5 suivantes dans le sens du défilement et la précédente ; 2 seulement en
// données mobiles) sont demandées à l'avance, à la taille de la visionneuse : adresse de la miniature 1 600 px (gardée
// par miniatures.js) puis l'image elle-même (gardée par le cache du navigateur). Quand on y arrive, elle s'affiche nette
// tout de suite.
//  - 2 téléchargements à la fois au plus, dans l'ordre de priorité ;
//  - les photos qui ne sont plus voisines (saut lointain, fermeture) sont abandonnées : téléchargement interrompu,
//    image libérée (aucune adresse « blob: » n'est créée : rien d'autre à libérer) ;
//  - l'image affichée reste choisie par la visionneuse (identifiant de la photo) : un préchargement ne peut jamais
//    s'afficher à la place d'une autre photo.
import * as mini from "./miniatures.js";

export const TAILLE_VISIONNEUSE = "c1600x1600";
const PARALLELE = 2;
const images = new Map();   // id -> { img, fini }
let voulus = [], actifs = 0;

// ids : photos à précharger, de la plus urgente à la moins urgente ([] = tout abandonner).
export function precharger(ids) {
  voulus = ids.slice();
  const garder = new Set(voulus);
  for (const [id, x] of images) {
    if (garder.has(id)) continue;
    x.abandon = true;
    x.img.removeAttribute("src");   // interrompt le téléchargement en cours et libère l'image
    images.delete(id);
  }
  // adresses de toutes les voisines en une seule demande (2026-11-30), puis les images 2 par 2
  mini.adresses(voulus.filter((id) => !images.has(id)), TAILLE_VISIONNEUSE);
  pomper();
}

function pomper() {
  while (actifs < PARALLELE) {
    const id = voulus.find((x) => !images.has(x));
    if (!id) return;
    const x = { img: new Image(), fini: false, abandon: false };
    x.img.referrerPolicy = "no-referrer";
    x.img.decoding = "async";
    images.set(id, x);
    actifs++;
    (async () => {
      try {
        const u = await mini.adresse(id, TAILLE_VISIONNEUSE);
        if (x.abandon || !u) return;
        await new Promise((ok) => { x.img.onload = x.img.onerror = ok; x.img.src = u; });
      } catch { /* préchargement facultatif : la visionneuse redemandera */ }
      finally { x.fini = true; actifs--; pomper(); }
    })();
  }
}

// Nombre de photos à précharger devant : 5 (2 en données mobiles, pour ne pas épuiser le forfait).
export const nombreDevant = () => (navigator.connection?.type === "cellular" || navigator.connection?.saveData ? 2 : 5);
// Grande image de cette photo déjà téléchargée et décodable : la visionneuse peut l'afficher d'emblée.
export const prete = (id) => { const x = images.get(id); return !!(x && x.fini && x.img.complete && x.img.naturalWidth); };
export const etatPrechargement =() => ({ voulus: voulus.length, enCours: actifs, gardees: images.size });
