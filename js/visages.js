// Détection et empreinte des visages, compatibles avec le catalogue TriPhotos : YuNet (détection) puis
// ArcFace w600k_r50 (empreinte de 512 valeurs) sur un visage aligné de 112 px.
// Le prétraitement d'OpenCV est reproduit à l'identique (référence : scripts/pipeline_pur.py) :
//  - YuNet : image ≤ 640 px collée en haut à gauche d'un fond noir de la taille arrondie au multiple de 32,
//    canaux BGR 0-255 (modèle yunet_taille_libre.onnx : mêmes poids, entrée déclarée libre) ;
//    sorties décodées (pas 8/16/32, score = √(cls × obj)), puis suppression des doublons (NMS) ;
//  - alignement : cv2.estimateAffinePartial2D(LMEDS), avec le même générateur aléatoire qu'OpenCV ;
//  - découpe : interpolation bilinéaire, bord noir ; entrée RGB (x − 127,5) / 127,5.
// Les réseaux eux-mêmes sont exécutés par onnxruntime (navigateur ou Python) : voir reconnaitre().

export const GABARIT = [[38.2946, 51.6963], [73.5318, 51.5014], [56.0252, 71.7366], [41.5493, 92.3655], [70.7299, 92.2041]];
const f32 = Math.fround;

// ------------------------------------------------------------------ image
// Décode une image (Blob) en pixels RGBA, sans gestion de couleur (comme Pillow et OpenCV).
export async function pixels(blob) {
  const bmp = await createImageBitmap(blob, { colorSpaceConversion: "none", premultiplyAlpha: "none", imageOrientation: "from-image" });
  const c = new OffscreenCanvas(bmp.width, bmp.height);
  const ctx = c.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(bmp, 0, 0);
  bmp.close();
  return ctx.getImageData(0, 0, c.width, c.height);
}

// ------------------------------------------------------------------ YuNet
// -> { tenseur (1 × 3 × H × W), hauteur: H, largeur: W }, H et W arrondis au multiple de 32 supérieur.
export function entreeYunet(img) {
  const { data, width: w, height: h } = img;
  if (w > 640 || h > 640) throw new Error("image de plus de 640 px");
  const H = Math.ceil(h / 32) * 32, W = Math.ceil(w / 32) * 32, n = H * W;
  const out = new Float32Array(3 * n);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = (y * w + x) * 4, j = y * W + x;
    out[j] = data[i + 2]; out[n + j] = data[i + 1]; out[2 * n + j] = data[i];
  }
  return { tenseur: out, hauteur: H, largeur: W };
}

// Recouvrement (indice de Jaccard) des cadres arrondis en entiers, comme cv::dnn::NMSBoxes sur des Rect2i.
function recouvrement(a, b) {
  const ix = Math.max(0, Math.min(a.ix + a.iw, b.ix + b.iw) - Math.max(a.ix, b.ix));
  const iy = Math.max(0, Math.min(a.iy + a.ih, b.iy + b.ih) - Math.max(a.iy, b.iy));
  const inter = ix * iy, union = a.iw * a.ih + b.iw * b.ih - inter;
  return union <= 0 ? 1 : f32(1 - (1 - inter / union));
}

// sorties : { cls_8, obj_8, bbox_8, kps_8, cls_16, … } (tableaux plats) ; largeur : celle de l'entrée (multiple de 32).
// Paramètres de visages.py : seuil 0,7, NMS 0,3. Calculs en flottants 32 bits comme cv::FaceDetectorYN::postProcess.
export function decoderYunet(sorties, largeur, seuil = 0.7, nms = 0.3) {
  const cand = [], seuil32 = f32(seuil), nms32 = f32(nms);
  for (const s of [8, 16, 32]) {
    const n = largeur / s, cls = sorties["cls_" + s], obj = sorties["obj_" + s], bb = sorties["bbox_" + s], kp = sorties["kps_" + s];
    for (let i = 0; i < cls.length; i++) {
      const score = f32(Math.sqrt(f32(Math.min(Math.max(cls[i], 0), 1) * Math.min(Math.max(obj[i], 0), 1))));
      if (score < seuil32) continue;
      const r = Math.floor(i / n), c = i % n;
      const cx = f32(f32(c + bb[4 * i]) * s), cy = f32(f32(r + bb[4 * i + 1]) * s);
      const w = f32(f32(Math.exp(bb[4 * i + 2])) * s), h = f32(f32(Math.exp(bb[4 * i + 3])) * s);
      const x = f32(cx - f32(w / 2)), y = f32(cy - f32(h / 2));
      const reperes = [];
      for (let k = 0; k < 5; k++) reperes.push([f32(f32(kp[10 * i + 2 * k] + c) * s), f32(f32(kp[10 * i + 2 * k + 1] + r) * s)]);
      cand.push({ x, y, w, h, score, reperes, ix: Math.trunc(x), iy: Math.trunc(y), iw: Math.trunc(w), ih: Math.trunc(h) });
    }
  }
  if (cand.length <= 1) return cand;
  // tri stable par score décroissant (ordre des ancres en cas d'égalité), seuil strict comme GetMaxScoreIndex
  const tries = cand.filter((b) => b.score > seuil32).sort((a, b) => b.score - a.score);
  const garde = [];
  for (const b of tries) if (garde.every((g) => recouvrement(b, g) <= nms32)) garde.push(b);
  return garde;
}

// ------------------------------------------------------------------ alignement (LMEDS d'OpenCV)
class RNGcv {   // cv::RNG, graine (uint64)-1 comme dans LMeDSPointSetRegistrator::run
  constructor() { this.s = 0xFFFFFFFFFFFFFFFFn; }
  suivant() { this.s = ((this.s & 0xFFFFFFFFn) * 4164903690n + (this.s >> 32n)) & 0xFFFFFFFFFFFFFFFFn; return Number(this.s & 0xFFFFFFFFn); }
  uniforme(a, b) { return a === b ? a : (this.suivant() % (b - a)) + a; }
}

function noyau2([x1, y1], [x2, y2], [X1, Y1], [X2, Y2]) {
  const d = 1 / ((x1 - x2) ** 2 + (y1 - y2) ** 2);
  const S0 = d * ((X1 - X2) * (x1 - x2) + (Y1 - Y2) * (y1 - y2));
  const S1 = d * ((Y1 - Y2) * (x1 - x2) - (X1 - X2) * (y1 - y2));
  return [S0, -S1, X2 - S0 * x2 + S1 * y2, S1, S0, Y2 - S1 * x2 - S0 * y2];
}

// Moindres carrés pour x' = a x − b y + tx ; y' = b x + a y + ty (équations normales 4 × 4).
function moindresCarres(src, dst) {
  const N = Array.from({ length: 4 }, () => [0, 0, 0, 0]), v = [0, 0, 0, 0];
  const ajouter = (ligne, cible) => { for (let i = 0; i < 4; i++) { v[i] += ligne[i] * cible; for (let j = 0; j < 4; j++) N[i][j] += ligne[i] * ligne[j]; } };
  src.forEach(([x, y], k) => { ajouter([x, -y, 1, 0], dst[k][0]); ajouter([y, x, 0, 1], dst[k][1]); });
  // élimination de Gauss avec pivot partiel
  for (let c = 0; c < 4; c++) {
    let p = c; for (let r = c + 1; r < 4; r++) if (Math.abs(N[r][c]) > Math.abs(N[p][c])) p = r;
    [N[c], N[p]] = [N[p], N[c]]; [v[c], v[p]] = [v[p], v[c]];
    for (let r = c + 1; r < 4; r++) { const f = N[r][c] / N[c][c]; for (let j = c; j < 4; j++) N[r][j] -= f * N[c][j]; v[r] -= f * v[c]; }
  }
  const s = [0, 0, 0, 0];
  for (let r = 3; r >= 0; r--) { let t = v[r]; for (let j = r + 1; j < 4; j++) t -= N[r][j] * s[j]; s[r] = t / N[r][r]; }
  const [a, b, tx, ty] = s;
  return [a, -b, tx, b, a, ty];
}

// Matrice 2 × 3 (à plat) qui envoie les 5 repères du visage sur le gabarit ArcFace.
export function alignement(reperes, gabarit = GABARIT) {
  const src = reperes.map(([x, y]) => [f32(x), f32(y)]), dst = gabarit.map(([x, y]) => [f32(x), f32(y)]);
  const n = src.length, rng = new RNGcv();
  let meilleur = null, medMin = Infinity;
  for (let it = 0; it < 13; it++) {   // RANSACUpdateNumIters(0,99 ; 0,45 ; 2 points ; 2000) = 13
    const idx = [];
    while (idx.length < 2) { const i = rng.uniforme(0, n); if (!idx.includes(i)) idx.push(i); }
    const M = noyau2(src[idx[0]], src[idx[1]], dst[idx[0]], dst[idx[1]]);
    const F = M.map(f32);
    const err = src.map(([x, y], k) => {
      const a = f32(f32(f32(f32(F[0] * x) + f32(F[1] * y)) + F[2]) - dst[k][0]);
      const b = f32(f32(f32(f32(F[3] * x) + f32(F[4] * y)) + F[5]) - dst[k][1]);
      return f32(f32(a * a) + f32(b * b));
    }).sort((p, q) => p - q);
    if (err[n >> 1] < medMin) { medMin = err[n >> 1]; meilleur = M; }
  }
  const sigma = Math.max(2.5 * 1.4826 * (1 + 5 / (n - 2)) * Math.sqrt(medMin), 0.001);
  const ins = src.map(([x, y], k) => {
    const a = meilleur[0] * x + meilleur[1] * y + meilleur[2] - dst[k][0], b = meilleur[3] * x + meilleur[4] * y + meilleur[5] - dst[k][1];
    return Math.sqrt(a * a + b * b) <= sigma;
  });
  const si = src.filter((_, k) => ins[k]), di = dst.filter((_, k) => ins[k]);
  return si.length >= 2 ? moindresCarres(si, di) : meilleur;
}

// ------------------------------------------------------------------ découpe 112 × 112 et entrée ArcFace
// Comme cv2.warpAffine d'OpenCV 5 sur une image 8 bits : interpolation bilinéaire en flottant puis arrondi à
// l'octet (au pair le plus proche) ; 99,99 % des pixels identiques à OpenCV (mesure du 2026-11-27).
const arrondi = (v) => { const f = Math.floor(v), d = v - f; return d > 0.5 ? f + 1 : d < 0.5 ? f : f % 2 === 0 ? f : f + 1; };

export function entreeArcface(img, M, taille = 112) {
  const { data, width: w, height: h } = img;
  // inverse de [a b c; d e f; 0 0 1]
  const [a, b, c, d, e, f] = M, det = a * e - b * d;
  const ia = e / det, ib = -b / det, id = -d / det, ie = a / det;
  const ic = -(ia * c + ib * f), iff = -(id * c + ie * f);
  const n = taille * taille, out = new Float32Array(3 * n);
  const px = (xx, yy, k) => (xx >= 0 && xx < w && yy >= 0 && yy < h ? data[(yy * w + xx) * 4 + k] : 0);
  for (let y = 0; y < taille; y++) for (let x = 0; x < taille; x++) {
    const sx = ia * x + ib * y + ic, sy = id * x + ie * y + iff;
    const x0 = Math.floor(sx), y0 = Math.floor(sy), fx = sx - x0, fy = sy - y0;
    for (let k = 0; k < 3; k++) {   // k : R, G, B (canaux du canevas)
      const v = px(x0, y0, k) * (1 - fx) * (1 - fy) + px(x0 + 1, y0, k) * fx * (1 - fy)
        + px(x0, y0 + 1, k) * (1 - fx) * fy + px(x0 + 1, y0 + 1, k) * fx * fy;
      out[k * n + y * taille + x] = (arrondi(v) - 127.5) / 127.5;
    }
  }
  return out;
}

export function normaliser(v) {
  let s = 0;
  for (const x of v) s += x * x;
  s = Math.sqrt(s) || 1;
  return Float32Array.from(v, (x) => x / s);
}

// Empreintes du catalogue (float16 petit-boutiste) -> Float32Array.
export function depuisFloat16(octets) {
  const u = new Uint16Array(octets.buffer ?? octets, octets.byteOffset ?? 0, (octets.byteLength ?? octets.length) / 2);
  const out = new Float32Array(u.length);
  for (let i = 0; i < u.length; i++) {
    const h = u[i], s = h & 0x8000 ? -1 : 1, e = (h >> 10) & 0x1f, m = h & 0x3ff;
    out[i] = e === 0 ? s * m * 2 ** -24 : e === 31 ? (m ? NaN : s * Infinity) : s * (1 + m / 1024) * 2 ** (e - 15);
  }
  return out;
}

export function cosinus(a, b) {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s;
}

// ------------------------------------------------------------------ chaîne complète
// executer(nom, entree, forme) -> sorties : fourni par l'appelant (onnxruntime-web dans l'application).
export async function reconnaitre(img, executer, { seuil = 0.7, tailleMin = 32 } = {}) {
  const { tenseur, hauteur, largeur } = entreeYunet(img);
  const sorties = await executer("yunet", tenseur, [1, 3, hauteur, largeur]);
  const visages = decoderYunet(sorties, largeur, seuil).filter((v) => Math.min(v.w, v.h) >= tailleMin);
  for (const v of visages) {
    const M = alignement(v.reperes);
    const e = await executer("arcface", entreeArcface(img, M), [1, 3, 112, 112]);
    v.empreinte = normaliser(e);
  }
  return visages;
}
