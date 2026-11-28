// Envoyer une photo : partage du téléphone ou de Windows (WhatsApp, Messenger, courriel, SMS… selon les
// applications installées), après réduction et retouches faites sur l'appareil. L'original dans OneDrive n'est
// jamais modifié ; la photo ne passe que par l'appareil et l'application choisie.
import { graph } from "./graph.js";
import * as mini from "./miniatures.js";

const DECODABLES = ["jpg", "jpeg", "png", "webp", "gif", "bmp"];
export const TAILLES_ENVOI = [["1024", "1 024 px"], ["1600", "1 600 px"], ["2048", "2 048 px"], ["origine", "Taille d'origine"]];
export const CADRES = [["libre", "Cadrage libre"], ["1:1", "Carré"], ["4:3", "4:3"], ["3:4", "3:4"], ["16:9", "16:9"], ["9:16", "9:16"]];

// Fichier source : l'original s'il est lisible par le navigateur, sinon la grande miniature JPEG préparée par OneDrive.
// reduite : la taille d'envoi ne dépasse pas 2 048 px (envoi de plusieurs photos) : la miniature OneDrive de 2 048 px
// suffit, sans télécharger l'original (plusieurs Mo par photo).
export async function source(p, { reduite = false } = {}) {
  const ext = (p.nom.split(".").pop() || "").toLowerCase();
  if (p.ty === "v" || (!reduite && DECODABLES.includes(ext) && (p.taille || 0) <= 40e6)) {
    const it = await graph(`/me/drive/items/${p.id}?select=id,file,@microsoft.graph.downloadUrl`);
    const r = await fetch(it["@microsoft.graph.downloadUrl"]);
    if (!r.ok) throw new Error(`téléchargement impossible (${r.status})`);
    return { blob: await r.blob(), original: true };
  }
  const taille = reduite ? "c2048x2048" : "c4096x4096";
  const url = await mini.adresse(p.id, taille);
  if (!url) throw new Error("pas de version JPEG disponible pour ce fichier");
  const r = await fetch(url);
  if (!r.ok) throw new Error(`téléchargement impossible (${r.status})`);
  return { blob: await r.blob(), original: false };
}

export const etatInitial = () => ({ rot: 0, cadre: "libre", crop: null, lum: 0, taille: "1600", sansGps: true });

// Dimensions de l'image après rotation.
export const dimsTournees = (bmp, rot) => (rot % 180 ? [bmp.height, bmp.width] : [bmp.width, bmp.height]);

// Dessine l'image tournée, recadrée, éclaircie, à l'échelle k, dans un canevas.
export function dessiner(bmp, e, k = 1) {
  const [W, H] = dimsTournees(bmp, e.rot);
  const c = e.crop || { x: 0, y: 0, w: W, h: H };
  const cv = new OffscreenCanvas(Math.max(1, Math.round(c.w * k)), Math.max(1, Math.round(c.h * k)));
  const ctx = cv.getContext("2d");
  ctx.imageSmoothingQuality = "high";
  if (e.lum) ctx.filter = `brightness(${(100 + e.lum) / 100})`;
  ctx.scale(k, k);
  ctx.translate(-c.x, -c.y);
  ctx.translate(W / 2, H / 2);
  ctx.rotate((e.rot * Math.PI) / 180);
  ctx.drawImage(bmp, -bmp.width / 2, -bmp.height / 2);
  return cv;
}

// Fichier gardé tel quel : sans retouche, à la taille d'origine, sans retrait du GPS, original disponible.
export const intact = (src, e) => !e.rot && !e.crop && !e.lum && e.taille === "origine" && !e.sansGps && src.original;

// Fichier à envoyer selon les réglages. Intact : l'original avec son nom. Sinon, JPEG réencodé sans métadonnées ;
// avec « retirer le GPS », le nom de fichier aussi devient neutre (il peut contenir une date, un lieu, un nom).
export async function preparer(src, bmp, e, nom, nomNeutre = "photo.jpg") {
  if (intact(src, e)) return new File([src.blob], nom, { type: src.blob.type || "application/octet-stream" });
  const [W, H] = dimsTournees(bmp, e.rot);
  const c = e.crop || { w: W, h: H };
  const max = e.taille === "origine" ? Infinity : +e.taille;
  const k = Math.min(1, max / Math.max(c.w, c.h));
  const cv = dessiner(bmp, e, k);
  const blob = await cv.convertToBlob({ type: "image/jpeg", quality: 0.9 });   // réencodé : sans métadonnées (GPS compris)
  return new File([blob], e.sansGps ? nomNeutre : nom.replace(/\.[^.]+$/, "") + ".jpg", { type: "image/jpeg" });
}

// Cadre centré le plus grand possible au format demandé (rapport largeur / hauteur).
export function cadreCentre(W, H, format) {
  if (format === "libre") return null;
  const [a, b] = format.split(":").map(Number);
  const r = a / b;
  let w = W, h = W / r;
  if (h > H) { h = H; w = H * r; }
  return { x: (W - w) / 2, y: (H - h) / 2, w, h };
}

export async function partager(fichiers) {
  if (navigator.canShare && navigator.canShare({ files: fichiers })) {
    try { await navigator.share({ files: fichiers }); return "partage"; }
    catch (e) { if (e.name === "AbortError") return "annule"; throw e; }
  }
  for (const f of fichiers) telecharger(f);
  return "telecharge";
}

export function telecharger(f) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(f);
  a.download = f.name;
  document.body.append(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 30000);
}
