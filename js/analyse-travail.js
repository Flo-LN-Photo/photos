// Fil de calcul de la reconnaissance (audit I10, 2026-11-29) : les calculs lourds qui tournaient sur le fil de l'interface
// (et faisaient saccader la grille sur téléphone) passent ici, avec exactement les mêmes fonctions :
//  - « image » : décodage de la miniature OneDrive et réduction à 640 px comme Pillow (visages.pixels, miniature640) ;
//  - « refs » puis « classer » : ressemblance d'une empreinte avec les ≈ 17 000 visages nommés (moyenne des 3 meilleures
//    par personne, enfants comparés à leurs photos du même âge) ; les références (≈ 35 Mo) vivent ici, transférées une fois.
// Les réseaux (YuNet, ArcFace) tournent déjà dans le fil d'onnxruntime ; l'alignement et la découpe (légers) restent
// sur le fil principal.
import { pixels } from "./visages.js";
import { miniature640 } from "./reduction.js";

let refs = null;

function classer(e, anneePhoto) {
  const { R, noms, proprio, annees, n, nais, top } = refs;
  const sim = new Float32Array(n);
  for (let i = 0; i < n; i++) { let s = 0; const o = i * 512; for (let j = 0; j < 512; j++) s += R[o + j] * e[j]; sim[i] = s; }
  const parNom = noms.map(() => []);
  for (let i = 0; i < n; i++) parNom[proprio[i]].push(i);
  const moyenneTop = (vals) => { vals.sort((a, b) => b - a); const t = Math.min(top, vals.length); let s = 0; for (let k = 0; k < t; k++) s += vals[k]; return t ? s / t : -1; };
  const scores = noms.map((nom, k) => {
    const idx = parNom[k];
    let sc = moyenneTop(idx.map((i) => sim[i]));
    const na = nais[nom];
    if (na && !Number.isNaN(anneePhoto)) {
      const [auPlusTot, naissance] = na;
      const ageQ = anneePhoto - naissance;
      const fenetre = ageQ < 2 ? 0.5 : ageQ < 6 ? 1 : ageQ < 12 ? 2 : 4;
      const proches = idx.filter((i) => Math.abs(ageQ - (annees[i] - naissance)) <= fenetre);
      if (ageQ < 18 && proches.length >= Math.min(top, idx.length)) sc = moyenneTop(proches.map((i) => sim[i]));
      if (anneePhoto < auPlusTot - 1 / 12) sc = -1;
    }
    return sc;
  });
  return noms.map((nom, k) => [nom, scores[k]]).sort((a, b) => b[1] - a[1]);
}

self.postMessage({ type: "pret" });   // module chargé : le fil principal peut envoyer (et transférer) ses données
self.onmessage = async ({ data: m }) => {
  try {
    if (m.type === "image") {
      const img = miniature640(await pixels(m.blob));
      self.postMessage({ id: m.id, ok: true, largeur: img.width, hauteur: img.height, octets: img.data.buffer }, [img.data.buffer]);
    } else if (m.type === "refs") {
      refs = m.refs;
      self.postMessage({ id: m.id, ok: true });
    } else if (m.type === "classer") {
      self.postMessage({ id: m.id, ok: true, classement: classer(m.e, m.annee) });
    }
  } catch (e) {
    self.postMessage({ id: m.id, ok: false, nom: e?.name, message: e?.message || String(e) });
  }
};
