// Zoom dans la visionneuse (audit A3, 2026-11-29) : pincer à deux doigts, double-toucher (×2,5 / retour), molette sur PC ;
// une photo agrandie se déplace au doigt. Les cadres des visages suivent l'image. Tant que la photo est agrandie, le
// balayage ne change pas de photo. Sans zoom, rien ne change.
const img = document.querySelector("#vis-img"), cadres = document.querySelector("#vis-visages");
const MAX = 6;
let s = 1, tx = 0, ty = 0;
const pointeurs = new Map();
let pince = null, glisse = null, dernierToucher = 0;

export const actif = () => s > 1.01;
export function remettre() { s = 1; tx = 0; ty = 0; pointeurs.clear(); pince = glisse = null; appliquer(); }
// Appelé une fois par agrandissement au-delà de ×1,3 (2026-12-08) : l'application charge alors la photo en haute
// définition, l'aperçu de 1 600 px devenant flou quand on zoome.
let quandAgrandie = () => {}, signale = false;
export function siAgrandie(f) { quandAgrandie = f; }

function borner() {
  if (s <= 1) { s = 1; tx = 0; ty = 0; return; }
  const w = img.offsetWidth, h = img.offsetHeight;
  const mx = (w * (s - 1)) / 2, my = (h * (s - 1)) / 2;
  tx = Math.max(-mx, Math.min(mx, tx));
  ty = Math.max(-my, Math.min(my, ty));
}
function appliquer() {
  borner();
  const t = s === 1 ? "" : `translate(${tx}px, ${ty}px) scale(${s})`;
  img.style.transform = t;
  cadres.style.transform = t;
  img.style.touchAction = "none";
  if (s > 1.3 && !signale) { signale = true; quandAgrandie(); }
  if (s <= 1.01) signale = false;
}
// zoom autour d'un point de l'écran (x, y) : ce point reste sous le doigt
function zoomer(nouveau, x, y) {
  const r = img.getBoundingClientRect();
  const cx = r.left + r.width / 2, cy = r.top + r.height / 2;   // centre actuel (transformé)
  const k = Math.min(MAX, Math.max(1, nouveau)) / s;
  tx += (x - cx) * (1 - k);
  ty += (y - cy) * (1 - k);
  s = Math.min(MAX, Math.max(1, nouveau));
  appliquer();
}

img.addEventListener("pointerdown", (e) => {
  pointeurs.set(e.pointerId, [e.clientX, e.clientY]);
  try { img.setPointerCapture(e.pointerId); } catch { /* rien */ }
  if (pointeurs.size === 2) {
    const [a, b] = [...pointeurs.values()];
    pince = { d: Math.hypot(a[0] - b[0], a[1] - b[1]), s };
    glisse = null;
  } else if (pointeurs.size === 1 && actif()) glisse = { x: e.clientX, y: e.clientY, tx, ty };
  if (e.pointerType === "touch" && pointeurs.size === 1) {
    const t = Date.now();
    if (t - dernierToucher < 300) { if (actif()) remettre(); else zoomer(2.5, e.clientX, e.clientY); dernierToucher = 0; }
    else dernierToucher = t;
  }
});
img.addEventListener("pointermove", (e) => {
  if (!pointeurs.has(e.pointerId)) return;
  pointeurs.set(e.pointerId, [e.clientX, e.clientY]);
  if (pince && pointeurs.size >= 2) {
    const [a, b] = [...pointeurs.values()];
    zoomer(pince.s * (Math.hypot(a[0] - b[0], a[1] - b[1]) / Math.max(1, pince.d)), (a[0] + b[0]) / 2, (a[1] + b[1]) / 2);
  } else if (glisse) {
    tx = glisse.tx + (e.clientX - glisse.x);
    ty = glisse.ty + (e.clientY - glisse.y);
    appliquer();
  }
});
const lever = (e) => {
  pointeurs.delete(e.pointerId);
  if (pointeurs.size < 2) pince = null;
  if (!pointeurs.size) glisse = null;
  else if (pointeurs.size === 1 && actif()) { const [p] = pointeurs.values(); glisse = { x: p[0], y: p[1], tx, ty }; }
};
img.addEventListener("pointerup", lever);
img.addEventListener("pointercancel", lever);
img.addEventListener("dblclick", (e) => { if (actif()) remettre(); else zoomer(2.5, e.clientX, e.clientY); });
img.addEventListener("wheel", (e) => { e.preventDefault(); zoomer(s * (e.deltaY < 0 ? 1.2 : 1 / 1.2), e.clientX, e.clientY); }, { passive: false });
// la même photo est rechargée en plus grande résolution : l'agrandissement reste ; une autre photo : remise à 1
