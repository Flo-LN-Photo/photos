// Réduction d'image identique à Pillow : Image.thumbnail((640, 640)) = rééchantillonnage bicubique (a = -0,5) en
// deux passes (horizontale puis verticale), coefficients en virgule fixe sur 22 bits, octets entre les passes
// (portage de libImaging/Resample.c). Le catalogue TriPhotos a été calculé ainsi : les nouvelles photos doivent l'être aussi.

const PRECISION_BITS = 32 - 8 - 2;

function bicubique(x) {
  const a = -0.5;
  if (x < 0) x = -x;
  if (x < 1) return ((a + 2) * x - (a + 3)) * x * x + 1;
  if (x < 2) return (((x - 5) * x + 8) * x - 4) * a;
  return 0;
}

// Taille finale de thumbnail() (preserve_aspect_ratio de Pillow), ou null si l'image tient déjà dans le carré.
export function tailleMiniature(w, h, cote = 640) {
  let x = cote, y = cote;
  if (x >= w && y >= h) return null;
  const aspect = w / h;
  const arrondi = (n, cle) => Math.max([Math.floor(n), Math.ceil(n)].reduce((m, v) => (cle(v) < cle(m) ? v : m)), 1);
  if (x / y >= aspect) x = arrondi(y * aspect, (n) => Math.abs(aspect - n / y));
  else y = arrondi(x / aspect, (n) => (n === 0 ? 0 : Math.abs(aspect - x / n)));
  return [x, y];
}

function coefficients(inSize, outSize) {
  const scale = inSize / outSize;
  const filterscale = Math.max(1, scale);
  const support = 2 * filterscale;
  const ksize = Math.ceil(support) * 2 + 1;
  const kk = new Int32Array(outSize * ksize), bornes = new Int32Array(outSize * 2);
  const k = new Float64Array(ksize);
  for (let xx = 0; xx < outSize; xx++) {
    const centre = (xx + 0.5) * scale;
    const ss = 1 / filterscale;
    let xmin = Math.trunc(centre - support + 0.5); if (xmin < 0) xmin = 0;
    let xmax = Math.trunc(centre + support + 0.5); if (xmax > inSize) xmax = inSize;
    xmax -= xmin;
    let ww = 0;
    for (let x = 0; x < xmax; x++) { const w = bicubique((x + xmin - centre + 0.5) * ss); k[x] = w; ww += w; }
    for (let x = 0; x < xmax; x++) {
      const v = ww !== 0 ? k[x] / ww : k[x];
      kk[xx * ksize + x] = v < 0 ? Math.trunc(-0.5 + v * (1 << PRECISION_BITS)) : Math.trunc(0.5 + v * (1 << PRECISION_BITS));
    }
    bornes[xx * 2] = xmin; bornes[xx * 2 + 1] = xmax;
  }
  return { kk, bornes, ksize };
}

const clip8 = (ss) => { const v = ss >> PRECISION_BITS; return v < 0 ? 0 : v > 255 ? 255 : v; };

// img : { data (RGBA), width, height } -> { data (RGBA, alpha 255), width: W2, height: H2 }
export function reduire(img, W2, H2) {
  const { data, width: W, height: H } = img;
  const h = coefficients(W, W2), v = coefficients(H, H2);
  // lignes de la source réellement utilisées par la passe verticale
  const yPremier = v.bornes[0], yDernier = v.bornes[(H2 - 1) * 2] + v.bornes[(H2 - 1) * 2 + 1];
  const hTemp = yDernier - yPremier;
  const temp = new Uint8ClampedArray(W2 * hTemp * 4);
  const ARR = 1 << (PRECISION_BITS - 1);
  for (let y = 0; y < hTemp; y++) {
    const ligne = (y + yPremier) * W * 4;
    for (let xx = 0; xx < W2; xx++) {
      const xmin = h.bornes[xx * 2], xmax = h.bornes[xx * 2 + 1], base = xx * h.ksize;
      let s0 = ARR, s1 = ARR, s2 = ARR;
      for (let x = 0; x < xmax; x++) {
        const c = h.kk[base + x], p = ligne + (x + xmin) * 4;
        s0 += data[p] * c; s1 += data[p + 1] * c; s2 += data[p + 2] * c;
      }
      const o = (y * W2 + xx) * 4;
      temp[o] = clip8(s0); temp[o + 1] = clip8(s1); temp[o + 2] = clip8(s2); temp[o + 3] = 255;
    }
  }
  const sortie = new Uint8ClampedArray(W2 * H2 * 4);
  for (let yy = 0; yy < H2; yy++) {
    const ymin = v.bornes[yy * 2] - yPremier, ymax = v.bornes[yy * 2 + 1], base = yy * v.ksize;
    for (let xx = 0; xx < W2; xx++) {
      let s0 = ARR, s1 = ARR, s2 = ARR;
      for (let y = 0; y < ymax; y++) {
        const c = v.kk[base + y], p = ((y + ymin) * W2 + xx) * 4;
        s0 += temp[p] * c; s1 += temp[p + 1] * c; s2 += temp[p + 2] * c;
      }
      const o = (yy * W2 + xx) * 4;
      sortie[o] = clip8(s0); sortie[o + 1] = clip8(s1); sortie[o + 2] = clip8(s2); sortie[o + 3] = 255;
    }
  }
  return { data: sortie, width: W2, height: H2 };
}

// Miniature « comme le catalogue » : côté 640 au plus.
export function miniature640(img) {
  const t = tailleMiniature(img.width, img.height, 640);
  return t ? reduire(img, t[0], t[1]) : img;
}
