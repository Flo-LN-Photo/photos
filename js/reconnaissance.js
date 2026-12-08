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
import * as J from "./journal.js";
import * as N from "./noms.js";

let ort = null, yunet = null, arcface = null, refs = null, seuils = null;

// ------------------------------------------------------------------ fil de calcul (audit I10, 2026-11-29)
// Décodage + réduction de la miniature et classement des empreintes tournent dans analyse-travail.js (mêmes fonctions) :
// la grille ne saccade plus pendant l'analyse. Si le navigateur refuse ce fil, tout se fait ici, comme avant.
// Le fil annonce qu'il est chargé (« pret ») avant tout envoi : rien n'est transféré à un fil qui n'a pas pu se charger
// (audit I3 de la livraison I). Chaque demande a une limite de temps (60 s) ; un fil muet est arrêté (audit M2).
let travailleur = null, pretFil = null, travailHS = false, nMsg = 0;
const enAttente = new Map();
const horsService = (texte) => Object.assign(new Error(texte || "fil de calcul indisponible"), { name: "FilIndisponible" });
function abandonnerFil(definitif) {
  try { travailleur?.terminate(); } catch { /* rien */ }
  travailleur = null; pretFil = null;
  if (definitif) travailHS = true;
  for (const p of enAttente.values()) p.ko(horsService());
  enAttente.clear();
}
function fil() {
  if (travailleur || travailHS) return travailleur ? pretFil : null;
  try {
    const t = new Worker(new URL("./analyse-travail.js", import.meta.url), { type: "module" });
    travailleur = t;
    pretFil = new Promise((ok, ko) => {
      const limite = setTimeout(() => { ko(horsService("fil de calcul trop lent à démarrer")); abandonnerFil(true); }, 15000);
      t.onmessage = ({ data }) => {
        if (data.type === "pret") { clearTimeout(limite); ok(t); return; }
        const p = enAttente.get(data.id);
        if (!p) return;
        enAttente.delete(data.id);
        clearTimeout(p.limite);
        data.ok ? p.ok(data) : p.ko(Object.assign(new Error(data.message), { name: data.nom || "Error" }));
      };
      t.onerror = (e) => {   // module introuvable ou erreur de chargement : retour au calcul sur ce fil
        console.warn("fil de calcul indisponible", e.message);
        clearTimeout(limite); ko(horsService()); abandonnerFil(true);
      };
      t.onmessageerror = () => abandonnerFil(false);
    });
    pretFil.catch(() => {});
  } catch (e) { console.warn("fil de calcul refusé", e); travailHS = true; travailleur = null; return null; }
  return pretFil;
}
async function travail(message, transfert = []) {
  const attendu = fil();
  if (!attendu) throw horsService();
  const t = await attendu;   // rejette (FilIndisponible) si le fil n'a pas pu se charger : rien n'a été transféré
  const id = ++nMsg;
  return new Promise((ok, ko) => {
    const limite = setTimeout(() => { if (enAttente.has(id)) abandonnerFil(false); }, 60000);
    enAttente.set(id, { ok, ko, limite });
    t.postMessage({ ...message, id }, transfert);
  });
}
const filIndisponible = (e) => e?.name === "FilIndisponible";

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
  await preparerReferences(progres);
  progres("");
}
// Références (visages nommés) : empreintes liées à la version de la base (un nouvel export les fait retélécharger),
// confiées au fil de calcul. Refaites seules si le fil s'arrête en cours de route (les modèles restent chargés).
// Une seule préparation à la fois, et les références en service ne sont remplacées qu'une fois les nouvelles prêtes
// (audit n° 6 du 29/11 : pendant le transfert au fil de calcul, un classement concurrent lisait un tableau vide).
let preparation = null;
function preparerReferences(progres = () => {}) {
  return (preparation ||= (async () => {
    const e = await fichierGarde(`base/${etat.version}/empreintes.f16`, (r, t) => progres(`Visages connus : ${Math.round((100 * r) / t)} %`), etat.cree);
    const sig = signature();
    embBrut = e;   // gardé pour relire l'empreinte d'un visage du catalogue (recalcul des noms proposés)
    await confierReferences(construireReferences(depuisFloat16(e), await exemplesAppris()));
    signatureRefs = sig;
  })().finally(() => { preparation = null; }));
}

// Exemples appris dans l'application (journal.js, « apprentissage ») : visages nommés des photos récentes et visages
// encadrés à la main, ajoutés aux références du catalogue.
const deBase64 = (b) => depuisFloat16(Uint8Array.from(atob(b), (c) => c.charCodeAt(0)));
async function exemplesAppris() {
  const { recents, ajouts } = J.exemples(), out = [];
  if (recents.length) {
    let emp = new Map();
    try { emp = await J.empreintes(); } catch (e) { console.warn("empreintes des photos récentes", e); }
    for (const x of recents) {
      const l = emp.get(x.photo), b = x.e || (l && l.length === x.n ? l[x.k] : null);   // même nombre de visages : même analyse
      if (b) out.push({ nom: N.canon(x.nom), e: deBase64(b), dt: etat.parId.get(x.photo)?.dt });
    }
  }
  for (const a of ajouts) if (a.e) out.push({ nom: N.canon(a.nom), e: deBase64(a.e), dt: etat.parId.get(a.photo)?.dt });
  return out;
}
// Les références sont refaites quand des noms ont changé depuis (nommés, corrigés, ajoutés) : au plus une fois par
// analyse, pas à chaque nom donné.
let signatureRefs = "";
function signature() {
  let n = 0, h = 0;
  for (const vs of etat.visages.values()) for (const v of vs) if (v.k !== undefined && v.nom) { n++; for (let i = 0; i < v.nom.length; i++) h = (h * 31 + v.nom.charCodeAt(i)) | 0; }
  const { recents, ajouts } = J.exemples();
  return `${n}:${h}:${recents.map((x) => x.photo + x.k + x.nom).join("|")}:${ajouts.filter((a) => a.e).map((a) => a.cle + a.nom).join("|")}:${N.listeNonReconnus().join("|")}`;
}
export async function majReferences() {
  if (!seuils || !embBrut || signature() === signatureRefs) return false;
  await preparerReferences();
  return true;
}

// ------------------------------------------------------------------ recalcul des noms proposés (2026-11-29)
// Sans les modèles : seulement les empreintes déjà connues (catalogue, journaux des appareils) et les références à jour.
let embBrut = null;
export async function preparerClassement(progres = () => {}) {
  if (!seuils) seuils = (await lireJsonAppli(`base/${etat.version}/seuils.json`)).donnees;
  if (!refs || !embBrut) await preparerReferences(progres);
  else await majReferences();
}
// Empreinte d'un visage : catalogue (ligne k de la base), photo récente (journaux), visage encadré à la main.
function empreinteDe(v, emp, ajouts) {
  if (v.k !== undefined && embBrut) return depuisFloat16(embBrut.subarray(v.k * 1024, v.k * 1024 + 1024));
  if (v.ajout) { const a = ajouts.get(v.id); return a?.e ? deBase64(a.e) : null; }
  const m = /^(.+)#(\d+)$/.exec(String(v.id));
  if (!m) return null;
  const b = J.empreinteRecente(m[1], +m[2], emp);
  return b ? deBase64(b) : null;
}
const NIVEAU = { sur: 2, confirmer: 1 };
// visages : [{ cle, v, p }] (sans nom donné à la main) ; soiree : photos dont les visages nommés à la main comptent
// davantage (même soirée, même appareil : mêmes personnes, mêmes vêtements, même lumière).
// -> Map clé -> [nom, niveau, score]. Un nom « sûr » d'avant n'est remplacé que par un autre « sûr ».
export async function reclasser(visages, { soiree = [], progres = () => {}, arret = () => false } = {}) {
  await preparerClassement();
  const emp = await J.empreintes().catch(() => new Map());
  const ajouts = new Map(J.exemples().ajouts.map((a) => [a.cle, a]));
  const reel = (n) => !!n && !etat.speciaux.has(n) && !n.startsWith("__");
  // visages nommés à la main de la soirée (exemples proches)
  const proches = [];
  for (const p of soiree) for (const v of etat.visages.get(p.c) || []) {
    if (!reel(v.nom)) continue;
    const e = empreinteDe(v, emp, ajouts);
    if (e) proches.push([v.nom, e]);
  }
  // une personne n'apparaît qu'une fois par photo : les noms déjà donnés à la main sur la photo sont écartés
  const nommesSur = new Map();
  for (const { p } of visages) if (!nommesSur.has(p.id)) nommesSur.set(p.id, new Set((etat.visages.get(p.c) || []).filter((v) => reel(v.nom)).map((v) => v.nom)));
  const sortie = new Map(), parPhoto = new Map();
  let i = 0;
  for (const x of visages) {
    if (arret()) break;
    progres(++i, visages.length);
    const e = empreinteDe(x.v, emp, ajouts);
    if (!e) continue;
    let classement = await classerQuelquePart(e, enAnnees(x.p.dt));
    if (proches.length) {
      const bonus = new Map();
      for (const [nom, r] of proches) { const s = V.cosinus(e, r) - 0.03; if (s > (bonus.get(nom) ?? -1)) bonus.set(nom, s); }
      classement = classement.map(([n, s]) => [n, Math.max(s, bonus.get(n) ?? -1)]).sort((a, b) => b[1] - a[1]);
    }
    const exclus = nommesSur.get(x.p.id);
    if (exclus.size) classement = classement.filter(([n]) => !exclus.has(n));
    // taille en pixels sur l'image réduite à 640 px (grand côté), comme à l'analyse (audit n° 11)
    const W = x.p.w || 640, H = x.p.h || 640, k640 = 640 / Math.max(W, H, 1);
    const d = decider(classement, Math.min(x.v.b[2] * W * k640, x.v.b[3] * H * k640));
    // « inconnu » (ressemblance trop faible ou visage trop petit) : aucun nom proposé, sinon il serait pris pour un
    // « à nommer » (niveau 0 avec un nom) et rangé dans « À confirmer » (bilan du 2026-12-08 : 8 700 petits visages)
    const res = { cle: x.cle, nom: d.niveau === "inconnu" ? null : d.auto, niveau: NIVEAU[d.niveau] || 0, score: d.score, ancien: x.v.niveau };
    if (!parPhoto.has(x.p.id)) parPhoto.set(x.p.id, []);
    parPhoto.get(x.p.id).push(res);
  }
  for (const liste of parPhoto.values()) {
    const vus = new Set();
    for (const r of liste.filter((y) => y.niveau === 2).sort((a, b) => b.score - a.score)) {
      if (vus.has(r.nom)) r.niveau = 1; else vus.add(r.nom);
    }
    for (const r of liste) {
      if (r.ancien === 2 && r.niveau < 2) continue;   // un « sûr » d'avant reste, sauf nouveau « sûr »
      sortie.set(r.cle, [r.nom, r.niveau, r.score]);
    }
  }
  return sortie;
}

// Empreinte d'un visage encadré à la main : la zone (agrandie autour du cadre) est relue par YuNet, plus finement que
// sur la photo entière, et le visage trouvé dans le cadre tracé donne l'empreinte. null : aucun visage lisible ;
// undefined : modèles pas chargés ou miniature indisponible (on réessaiera).
export async function empreinteCadre(p, b) {
  if (!arcface) return undefined;
  const contenu = await mini.telecharger(p.id, "c1600x1600");   // adresse gardée périmée : une nouvelle (2026-12-08)
  if (!contenu) return undefined;
  const img = await V.pixels(contenu);
  const W = img.width, H = img.height;
  const cx = (b[0] + b[2] / 2) * W, cy = (b[1] + b[3] / 2) * H, cote = Math.max(b[2] * W, b[3] * H) * 2.2;
  const x0 = Math.max(0, Math.round(cx - cote / 2)), y0 = Math.max(0, Math.round(cy - cote / 2));
  const x1 = Math.min(W, Math.round(cx + cote / 2)), y1 = Math.min(H, Math.round(cy + cote / 2));
  if (x1 - x0 < 8 || y1 - y0 < 8) return null;
  const k = Math.min(640 / Math.max(x1 - x0, y1 - y0), 4);   // petits visages agrandis (×4 au plus), jamais plus de 640 px
  const w = Math.max(1, Math.round((x1 - x0) * k)), h = Math.max(1, Math.round((y1 - y0) * k));
  const src = new OffscreenCanvas(W, H);
  src.getContext("2d").putImageData(img, 0, 0);
  const c = new OffscreenCanvas(w, h), ctx = c.getContext("2d", { willReadFrequently: true });
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(src, x0, y0, x1 - x0, y1 - y0, 0, 0, w, h);
  const vis = await V.reconnaitre(ctx.getImageData(0, 0, w, h), executer, { seuil: 0.5, tailleMin: 16 });
  const [bx0, by0, bx1, by1] = [(b[0] * W - x0) * k, (b[1] * H - y0) * k, ((b[0] + b[2]) * W - x0) * k, ((b[1] + b[3]) * H - y0) * k];
  const dedans = vis.filter((v) => { const mx = v.x + v.w / 2, my = v.y + v.h / 2; return mx >= bx0 && mx <= bx1 && my >= by0 && my <= by1; });
  dedans.sort((a, b2) => b2.score - a.score);
  return dedans[0]?.empreinte || null;
}

async function executer(nom, tenseur, forme) {
  const s = nom === "yunet" ? yunet : arcface;
  const o = await s.run({ [s.inputNames[0]]: new ort.Tensor("float32", tenseur, forme) });
  if (nom === "yunet") return Object.fromEntries(Object.entries(o).map(([k, v]) => [k, v.data]));
  return o[s.outputNames[0]].data;
}

// ------------------------------------------------------------------ références : visages nommés dans le catalogue
const enAnnees = (d) => { const m = /^(\d{4})-(\d\d)-(\d\d)/.exec(d || ""); return m ? (Date.UTC(+m[1], +m[2] - 1, +m[3]) / 86400000 + 719163) / 365.2425 : NaN; };

export function construireReferences(emb, appris = [], s = seuils) {   // exportée pour les tests
  const nonAppris = new Set([...(s.non_appris || []), ...N.listeNonReconnus()]);   // + « ne plus chercher » (noms.js)
  const dateContenu = new Map();
  for (const p of etat.photos) if (typeof p.c === "number" && p.c >= 0 && !dateContenu.has(p.c)) dateContenu.set(p.c, p.dt);
  const noms = [], index = new Map(), lignes = [], proprio = [], annees = [];
  const numero = (nom) => { if (!index.has(nom)) { index.set(nom, noms.length); noms.push(nom); } return index.get(nom); };
  for (const vs of etat.visages.values()) for (const v of vs) {
    if (v.k === undefined || !v.nom || nonAppris.has(v.nom)) continue;
    lignes.push(v.k); proprio.push(numero(v.nom)); annees.push(enAnnees(dateContenu.get(v.c)));
  }
  const ajoutes = appris.filter((x) => !nonAppris.has(x.nom) && x.e.length === 512);
  const R = new Float32Array((lignes.length + ajoutes.length) * 512);
  lignes.forEach((k, i) => R.set(emb.subarray(k * 512, k * 512 + 512), i * 512));
  // position fixée AVANT la boucle (lignes s'allonge dedans : l'ancien calcul sortait du tableau dès le 1er exemple
  // appris, et la préparation de la reconnaissance échouait ; trouvé au premier recalcul sur les vraies données, 29/11)
  const debut = lignes.length;
  ajoutes.forEach((x, i) => { R.set(x.e, (debut + i) * 512); proprio.push(numero(x.nom)); annees.push(enAnnees(x.dt)); lignes.push(-1); });
  const nais = {};
  for (const [n, [tot, prob]] of Object.entries(etat.naissances || {})) nais[n] = [enAnnees(tot), enAnnees(prob)];
  return { R, noms, proprio: Int32Array.from(proprio), annees: Float64Array.from(annees), n: lignes.length, nais, top: s.top || 3 };
}
// Références confiées au fil de calcul (transférées : le fil principal ne garde plus les ≈ 35 Mo) ; sinon gardées ici.
// « refs » ne change qu'à la fin : jusque-là, les anciennes restent en service.
async function confierReferences(r) {
  try {
    await travail({ type: "refs", refs: r }, [r.R.buffer, r.proprio.buffer, r.annees.buffer]);
    refs = { noms: r.noms, dansLeFil: true };
  } catch (e) {
    if (!filIndisponible(e)) throw e;
    // fil absent avant le transfert : les références restent utilisables ici ; fil perdu APRÈS le transfert (tableaux
    // vidés) : elles seront refaites depuis le cache à la photo suivante
    if (r.R.byteLength === 0) {
      refs = null;
      throw Object.assign(new Error("calcul interrompu, reprise à la photo suivante"), { name: "AbortError" });
    }
    refs = r;
  }
}
async function classerQuelquePart(e, annee) {
  if (!refs.dansLeFil) return classer(e, annee);
  try { return (await travail({ type: "classer", e, annee })).classement; }
  catch (err) {
    if (!filIndisponible(err)) throw err;
    // le fil s'est arrêté avec les références : elles seront refaites (depuis le cache de l'appareil) à la photo
    // suivante ; les modèles restent chargés ; rien de compté contre cette photo (traitée comme une coupure)
    refs = null;
    throw Object.assign(new Error("calcul interrompu, reprise à la photo suivante"), { name: "AbortError" });
  }
}
async function imageReduite(blob) {
  if (!travailHS) {
    try {
      const r = await travail({ type: "image", blob });
      return { data: new Uint8ClampedArray(r.octets), width: r.largeur, height: r.hauteur };
    } catch (e) { if (!filIndisponible(e)) throw e; }
  }
  return miniature640(await V.pixels(blob));
}

// Score de chaque personne pour une empreinte (même règle que serveur.classer, top = 3).
export function classer(e, anneePhoto) {
  const { R, noms, proprio, annees, n, nais } = refs, top = seuils.top || 3;
  // tableau vidé (transféré au fil de calcul entre-temps) : jamais de scores faux, c'est une coupure (reprise)
  if (!R || R.length < n * 512) throw Object.assign(new Error("références en cours de préparation"), { name: "AbortError" });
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

// Seuil d'une personne ; un nom renommé ou réuni (noms.js) garde le plus prudent des seuils de ses anciens noms.
function seuilDe(nom) {
  if (nom in seuils.personnes) return seuils.personnes[nom] ?? Infinity;
  const anciens = N.actifs().filter(([a]) => N.canon(a) === nom && a in seuils.personnes).map(([a]) => seuils.personnes[a] ?? Infinity);
  return anciens.length ? Math.max(...anciens) : seuils.commun;
}
function decider(classement, tailleVisage) {
  const [meilleur, score] = classement[0] || [null, -1];
  const special = new Set(seuils.speciaux).has(meilleur);
  const seuil = seuilDe(meilleur);
  let niveau = "inconnu";
  if (score >= seuil && !special) niveau = "sur";
  else if (score >= seuils.plancher && !special && tailleVisage >= seuils.taille_min) niveau = "confirmer";
  else if (score >= seuils.plancher_travail && tailleVisage >= seuils.taille_min && !special) niveau = "a_nommer";
  return { auto: special ? null : meilleur, score: Math.round(score * 1000) / 1000, niveau,
    top: classement.filter(([n]) => !new Set(seuils.speciaux).has(n)).slice(0, 3).map(([n, s]) => [n, Math.round(s * 1000) / 1000]) };
}

// ------------------------------------------------------------------ une photo
export function enBase64(f32) {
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
  const blob = await mini.telecharger(p.id, "c1600x1600");   // adresse gardée périmée : une nouvelle (2026-12-08)
  if (!blob) throw new Error("pas de miniature");
  if (!refs) await preparerReferences();   // fil de calcul perdu à la photo précédente
  const img = await imageReduite(blob);   // décodage et réduction dans le fil de calcul
  const W = img.width, H = img.height;
  const visages = await V.reconnaitre(img, executer);
  const annee = enAnnees(p.dt);
  const res = [];
  for (const v of visages) {
    res.push({
      b: [v.x / W, v.y / H, v.w / W, v.h / H].map((x) => Math.round(x * 1e4) / 1e4),
      r: v.reperes.flat().map((x, k) => Math.round((x / (k % 2 ? H : W)) * 1e4) / 1e4),
      s: Math.round(v.score * 1000) / 1000,
      e: enBase64(v.empreinte),
      taille: Math.min(v.w, v.h),
      ...decider(await classerQuelquePart(v.empreinte, annee), Math.min(v.w, v.h)),
    });
  }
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
