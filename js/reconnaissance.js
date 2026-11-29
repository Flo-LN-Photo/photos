// Reconnaissance des visages des nouvelles photos, sur l'appareil, avec les mêmes modèles, le même prétraitement
// et les mêmes règles de décision que « Qui est-ce » (TriPhotos) :
//  - image : miniature OneDrive 1 600 px réduite à 640 px exactement comme Pillow (reduction.js) ;
//  - YuNet + ArcFace w600k_r50 (onnxruntime-web, dans un fil séparé pour ne pas figer l'affichage) ;
//  - score d'une personne = moyenne de ses 3 meilleures ressemblances ; enfants comparés à leurs photos du même âge ;
//  - « sûr » au-dessus du seuil de la personne (calibré sur les validations), « à confirmer » à partir de 0,45.
import { graph, lireFichierAppli, lireJsonAppli } from "./graph.js";
import { etat } from "./donnees.js";
import * as V from "./visages.js";
import { miniature640 } from "./reduction.js";
import * as mini from "./miniatures.js";
import { depuisFloat16 } from "./visages.js";

let ort = null, yunet = null, arcface = null, refs = null, seuils = null;

// ------------------------------------------------------------------ fichiers volumineux, gardés sur l'appareil
// Cache « pf-donnees-v1 », clé = chemin + version (eTag du fichier dans OneDrive, ou date de la base pour les
// empreintes) : un fichier remplacé dans OneDrive est repris. Écrit en flux (pas de double copie en mémoire), taille
// contrôlée, anciennes versions effacées. Effacé à la déconnexion (empreintes des visages).
export const CACHE_DONNEES = "pf-donnees-v1";
let arrete = false;
export function arreter() { arrete = true; }   // déconnexion : plus rien n'est écrit dans le cache
async function fichierGarde(chemin, progres, version = "") {
  if (arrete) throw new Error("déconnexion en cours");
  const cache = await caches.open(CACHE_DONNEES);
  const base = location.origin + "/__pf/" + chemin;
  const versions = (await cache.keys()).filter((r) => r.url === base || r.url.startsWith(base + "?v="));
  if (!version) {
    try { version = (await graph(`/me/drive/special/approot:/${encodeURI(chemin)}?select=eTag,size`)).eTag; }
    catch (e) {   // hors ligne : la dernière version gardée fait l'affaire
      const vieux = versions[0] && (await cache.match(versions[0]));
      if (vieux) return new Uint8Array(await vieux.arrayBuffer());
      throw e;
    }
  }
  const cle = new Request(base + "?v=" + encodeURIComponent(version));
  let deja = await cache.match(cle);
  const ancienne = versions.find((r) => r.url === base);   // version gardée avant le 2026-11-28, sans numéro : reprise telle quelle
  if (!deja && ancienne && !chemin.startsWith("base/")) { await cache.put(cle, await cache.match(ancienne)); deja = await cache.match(cle); }
  if (!deja) {
    const { reponse, taille } = await lireFichierAppli(chemin);
    let recu = 0;
    const compteur = new TransformStream({ transform(m, c) { recu += m.length; progres?.(recu, taille); c.enqueue(m); } });
    await cache.put(cle, new Response(reponse.body.pipeThrough(compteur)));
    if (arrete) { await caches.delete(CACHE_DONNEES); throw new Error("déconnexion en cours"); }
    if (taille && recu !== taille) { await cache.delete(cle); throw new Error(`Téléchargement incomplet (${chemin}) : réessayez plus tard.`); }
    deja = await cache.match(cle);
  }
  for (const r of versions) if (r.url !== cle.url) await cache.delete(r);
  return new Uint8Array(await deja.arrayBuffer());
}

export async function preparer(progres = () => {}) {
  if (arcface) return;
  try { await navigator.storage?.persist?.(); } catch { /* le navigateur décide */ }   // évite l'éviction des 210 Mo
  ort = await import("../ort/ort.wasm.min.mjs");
  ort.env.wasm.wasmPaths = new URL("../ort/", import.meta.url).href;
  ort.env.wasm.numThreads = 1;
  ort.env.wasm.proxy = true;   // calcul dans un fil séparé
  seuils = (await lireJsonAppli(`base/${etat.version}/seuils.json`)).donnees;
  const y = await fichierGarde("modeles/yunet_taille_libre.onnx", (r, t) => progres(`Modèle de détection : ${Math.round((100 * r) / t)} %`));
  yunet = await ort.InferenceSession.create(y, { executionProviders: ["wasm"] });
  const a = await fichierGarde("modeles/w600k_r50.onnx", (r, t) => progres(`Modèle de reconnaissance : ${Math.round((100 * r) / t)} %`));
  arcface = await ort.InferenceSession.create(a, { executionProviders: ["wasm"] });
  // empreintes liées à la version de la base : une nouvelle base (nouvel export) les fait retélécharger
  const e = await fichierGarde(`base/${etat.version}/empreintes.f16`, (r, t) => progres(`Visages connus : ${Math.round((100 * r) / t)} %`), etat.cree);
  construireReferences(depuisFloat16(e));
  progres("");
}

async function executer(nom, tenseur, forme) {
  const s = nom === "yunet" ? yunet : arcface;
  const o = await s.run({ [s.inputNames[0]]: new ort.Tensor("float32", tenseur, forme) });
  if (nom === "yunet") return Object.fromEntries(Object.entries(o).map(([k, v]) => [k, v.data]));
  return o[s.outputNames[0]].data;
}

// ------------------------------------------------------------------ références : visages nommés dans le catalogue
const enAnnees = (d) => { const m = /^(\d{4})-(\d\d)-(\d\d)/.exec(d || ""); return m ? (Date.UTC(+m[1], +m[2] - 1, +m[3]) / 86400000 + 719163) / 365.2425 : NaN; };

function construireReferences(emb) {
  const nonAppris = new Set(seuils.non_appris);
  const dateContenu = new Map();
  for (const p of etat.photos) if (typeof p.c === "number" && p.c >= 0 && !dateContenu.has(p.c)) dateContenu.set(p.c, p.dt);
  const noms = [], index = new Map(), lignes = [], proprio = [], annees = [];
  for (const vs of etat.visages.values()) for (const v of vs) {
    if (v.k === undefined || !v.nom || nonAppris.has(v.nom)) continue;
    if (!index.has(v.nom)) { index.set(v.nom, noms.length); noms.push(v.nom); }
    lignes.push(v.k); proprio.push(index.get(v.nom)); annees.push(enAnnees(dateContenu.get(v.c)));
  }
  const R = new Float32Array(lignes.length * 512);
  lignes.forEach((k, i) => R.set(emb.subarray(k * 512, k * 512 + 512), i * 512));
  const nais = {};
  for (const [n, [tot, prob]] of Object.entries(etat.naissances || {})) nais[n] = [enAnnees(tot), enAnnees(prob)];
  refs = { R, noms, proprio: Int32Array.from(proprio), annees: Float64Array.from(annees), n: lignes.length, nais };
}

// Score de chaque personne pour une empreinte (même règle que serveur.classer, top = 3).
export function classer(e, anneePhoto) {
  const { R, noms, proprio, annees, n, nais } = refs, top = seuils.top || 3;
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

function decider(classement, tailleVisage) {
  const [meilleur, score] = classement[0] || [null, -1];
  const special = new Set(seuils.speciaux).has(meilleur);
  const seuil = meilleur in seuils.personnes ? (seuils.personnes[meilleur] ?? Infinity) : seuils.commun;
  let niveau = "inconnu";
  if (score >= seuil && !special) niveau = "sur";
  else if (score >= seuils.plancher && !special && tailleVisage >= seuils.taille_min) niveau = "confirmer";
  else if (score >= seuils.plancher_travail && tailleVisage >= seuils.taille_min && !special) niveau = "a_nommer";
  return { auto: special ? null : meilleur, score: Math.round(score * 1000) / 1000, niveau,
    top: classement.filter(([n]) => !new Set(seuils.speciaux).has(n)).slice(0, 3).map(([n, s]) => [n, Math.round(s * 1000) / 1000]) };
}

// ------------------------------------------------------------------ une photo
function enBase64(f32) {
  const u = new Uint16Array(f32.length);
  const f = new Float32Array(1), i32 = new Uint32Array(f.buffer);
  for (let k = 0; k < f32.length; k++) {   // float32 -> float16 (arrondi au plus proche)
    f[0] = f32[k];
    const x = i32[0], s = (x >>> 16) & 0x8000, e = ((x >>> 23) & 0xff) - 112, m = x & 0x7fffff;
    if (e < -10) u[k] = s;                                                  // trop petit : zéro
    else if (e <= 0) u[k] = s | (((m | 0x800000) >> (1 - e)) + 0x1000) >> 13;   // sous-normal
    else if (e >= 31) u[k] = s | 0x7c00;                                    // trop grand
    else u[k] = s | ((e << 10) + ((m + 0x1000) >> 13));                     // la retenue peut passer dans l'exposant
  }
  return btoa(String.fromCharCode(...new Uint8Array(u.buffer)));
}

export async function analyser(p) {
  const url = await mini.adresse(p.id, "c1600x1600");
  if (!url) throw new Error("pas de miniature");
  const blob = await (await fetch(url)).blob();
  const img = miniature640(await V.pixels(blob));
  const W = img.width, H = img.height;
  const visages = await V.reconnaitre(img, executer);
  const annee = enAnnees(p.dt);
  const res = visages.map((v) => ({
    b: [v.x / W, v.y / H, v.w / W, v.h / H].map((x) => Math.round(x * 1e4) / 1e4),
    r: v.reperes.flat().map((x, k) => Math.round((x / (k % 2 ? H : W)) * 1e4) / 1e4),
    s: Math.round(v.score * 1000) / 1000,
    e: enBase64(v.empreinte),
    taille: Math.min(v.w, v.h),
    ...decider(classer(v.empreinte, annee), Math.min(v.w, v.h)),
  }));
  // une personne n'apparaît qu'une fois par photo : si deux visages reçoivent le même nom « sûr », seul le plus
  // ressemblant le garde ; l'autre est à confirmer (ou laissé de côté s'il est trop petit pour la file)
  const parNom = new Map();
  for (const v of res.filter((x) => x.niveau === "sur").sort((a, b) => b.score - a.score)) {
    if (!parNom.has(v.auto)) { parNom.set(v.auto, v); continue; }
    v.niveau = v.taille >= seuils.taille_min ? "confirmer" : "inconnu";
  }
  for (const v of res) delete v.taille;
  return res;
}

export const pret = () => !!arcface;
