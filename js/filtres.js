// Propriétés calculées des photos (noms, sources, événement, lieu) et filtrage.
import { etat, cheminDossier } from "./donnees.js";
import { lieuDe, lieuxCharges } from "./lieux.js";
import { dansZone } from "./carte.js";

// Catégories du bandeau (décision du 2026-11-28) : chaque puce allumée montre ses photos, éteinte les
// retire ; tout est allumé par défaut. Une photo est retirée dès qu'une de ses catégories est éteinte (une capture
// reçue par WhatsApp disparaît si « WhatsApp » ou « Administratif » est éteint). « Autres » = aucune autre catégorie.
// Les photos « à part » (libellé et dossiers dans les réglages) sont dans les filtres avancés : exclues par défaut.
// zone : groupe touché sur la carte ({ zoom, cles, nom }), null sinon.
// modeNoms : "et" = photos où toutes les personnes choisies sont ; "ou" = au moins l'une d'elles (2026-11-29).
export const criteresVides = () => ({
  noms: [], modeNoms: "et", debut: "", fin: "", exclus: [], ac: false, evenement: "", lieu: "", zone: null,
  visages: "tout", type: "tout", auto: "sur", quarantaine: false,
});
// « admin » = documents et papiers photographiés ; « captures » = captures d'écran (filtre séparé, demande du
// 2026-11-29) : classement du PC (documents.json.gz), ou nom de fichier de capture pour les photos récentes.
export const categories = (R) => [...Object.keys(R.telephones || {}).map((qui) => "tel:" + qui), "wa", "admin", "captures", "autres"];

// Photos « administratives » (documents, papiers, captures d'écran) : classement calculé sur le PC pour les photos
// du catalogue (fichier documents.json.gz) ; pour les nouvelles photos, seulement les captures d'écran nommées comme telles.
const RE_CAPTURE = /screenshot|capture d|capture_|captur/i;

let derive = null;   // cache des propriétés calculées (invalidé à chaque reconstruction)

export function invalider() { derive = null; }

function eventDe(chemin, niveau2) {
  const seg = chemin.split("/");           // Images/A/B/...
  if (seg.length < 2) return "(racine)";
  const n1 = seg.slice(0, 2).join("/");
  if (niveau2.has(n1) && seg.length >= 3) return seg[1] + " › " + seg[2];
  return seg[1];
}

export function deriver() {
  if (derive && derive.photos === etat.photos && derive.lieuxCharges === lieuxCharges()) return derive;
  const R = etat.reglages;
  let reWa;   // motif des réglages : s'il est invalide, celui par défaut (sinon la grille resterait vide sans explication)
  try { reWa = new RegExp(R.whatsapp, "i"); } catch { reWa = /(^|[^0-9A-Za-z])(IMG|VID)-\d{8}-WA\d+|^WhatsApp (Image|Video|Vidéo) /i; }
  // téléphone : motif du modèle d'appareil (ou nom exact, « exact »), éventuellement limité à une période
  // (même modèle chez deux personnes) et hors de certains dossiers (« sauf_dossiers »)
  const tels = Object.entries(R.telephones || {}).map(([qui, motifs]) => [qui, motifs.map((m) =>
    typeof m === "string" ? { modele: m.toLowerCase() }
      : { ...m, modele: String(m.modele || "").toLowerCase(), sauf: (m.sauf_dossiers || []).map((d) => d.toLowerCase() + "/") })]);
  const dansPeriode = (m, dt) => (!m.du || (dt && dt.slice(0, 7) >= m.du)) && (!m.au || (dt && dt.slice(0, 7) <= m.au));
  const correspond = (m, app, dt, cl) => m.modele && (m.exact ? app === m.modele : app.includes(m.modele))
    && dansPeriode(m, dt) && !(m.sauf || []).some((d) => cl.startsWith(d));
  const foyer = new Set(R.foyer || []);
  const dossiersAc = (R.dossiers_ac || []).map((d) => d.toLowerCase() + "/");
  const niveau2 = new Set(R.evenements_niveau2 || []);
  const props = new Map();
  const evenements = new Map(), lieux = new Map(), pays = new Map();
  for (const p of etat.photos) {
    const chemin = cheminDossier(p.dos);
    // une photo en quarantaine garde l'événement et la provenance de son dossier d'origine
    const origine = chemin.replace(/^Images\/_Quarantaine doublons(?=\/|$)/i, "Images");
    const cl = origine.toLowerCase() + "/";
    const vis = typeof p.c === "string" || p.c >= 0 ? etat.visages.get(p.c) || [] : [];   // "n:…" : nouvelle photo analysée
    const nomsF = new Set(), nomsSur = new Set(), nomsProb = new Set();
    for (const v of vis) {
      if (v.nom && !etat.speciaux.has(v.nom)) nomsF.add(v.nom);
      else if (!v.nom && v.auto && !etat.speciaux.has(v.auto)) (v.niveau === 2 ? nomsSur : nomsProb).add(v.auto);
    }
    const app = (p.app || "").toLowerCase();
    let tel = null;
    for (const [qui, motifs] of tels) if (app && motifs.some((m) => correspond(m, app, p.dt, cl))) { tel = qui; break; }
    // photo « à part » : dossiers choisis, sans personne du foyer ; avec les noms donnés à la main et les noms sûrs
    // proposés (ac), ou à la main seulement quand « Noms proposés automatiquement : Aucun » est choisi (acManuel)
    const dansDossierAc = dossiersAc.some((d) => cl.startsWith(d));
    const ac = dansDossierAc && ![...nomsF, ...nomsSur].some((n) => foyer.has(n));
    const acManuel = dansDossierAc && ![...nomsF].some((n) => foyer.has(n));
    const ev = eventDe(origine, niveau2);
    const wa = reWa.test(p.nom) || cl.includes("whatsapp");
    // lieu : localité la plus proche des coordonnées GPS (liste GeoNames, hors ligne)
    const L = lieuDe(p.lat, p.lon);
    const lieu = L ? "v:" + L.cle : "";
    if (L && !p.q) {
      const E = lieux.get(lieu) || { nom: L.nom, pays: L.pays, n: 0 };
      E.n++;
      lieux.set(lieu, E);
      pays.set(L.pays, (pays.get(L.pays) || 0) + 1);
    }
    const admin = etat.docs.get(p.id) || (RE_CAPTURE.test(p.nom) ? "capture" : "");
    const cats = [tel && "tel:" + tel, wa && "wa", admin === "document" && "admin", admin === "capture" && "captures"].filter(Boolean);
    if (!cats.length) cats.push("autres");
    props.set(p.id, { chemin, nomsF, nomsSur, nomsProb, tel, ac, acManuel, ev, wa, admin, cats, lieu, pays: L ? L.pays : "", lieuInfo: L, nVis: vis.length });
    if (!p.q) {
      const E = evenements.get(ev) || { n: 0, debut: "", fin: "" };
      E.n++;
      if (p.dt && (!E.debut || p.dt < E.debut)) E.debut = p.dt;
      if (p.dt > E.fin) E.fin = p.dt;
      evenements.set(ev, E);
    }
  }
  derive = { photos: etat.photos, lieuxCharges: lieuxCharges(), props, evenements, lieux, pays };
  return derive;
}

export function nomsDe(pr, auto) {
  const s = new Set(pr.nomsF);
  if (auto !== "aucun") for (const n of pr.nomsSur) s.add(n);
  if (auto === "tous") for (const n of pr.nomsProb) s.add(n);
  return s;
}

export function filtrer(c) {
  const d = deriver();
  const exclus = new Set(c.exclus);
  const sortie = [];
  for (const p of etat.photos) {
    if (p.q && !c.quarantaine) continue;
    const pr = d.props.get(p.id);
    if (c.debut && (!p.dt || p.dt.slice(0, 7) < c.debut)) continue;
    if (c.fin && (!p.dt || p.dt.slice(0, 7) > c.fin)) continue;
    if (c.type === "photo" && p.ty !== "i") continue;
    if (c.type === "video" && p.ty !== "v") continue;
    if (!c.ac && (c.auto === "aucun" ? pr.acManuel : pr.ac)) continue;
    if (exclus.size && pr.cats.some((k) => exclus.has(k))) continue;
    if (c.evenement && pr.ev !== c.evenement) continue;
    if (c.lieu && (c.lieu.startsWith("p:") ? pr.pays !== c.lieu.slice(2) : pr.lieu !== c.lieu)) continue;
    if (c.zone && !dansZone(p, c.zone)) continue;
    if (c.visages === "avec" && !pr.nVis) continue;
    if (c.visages === "sans" && pr.nVis) continue;
    if (c.noms.length) {
      const n = nomsDe(pr, c.auto);
      if (c.modeNoms === "ou" ? !c.noms.some((x) => n.has(x)) : !c.noms.every((x) => n.has(x))) continue;
    }
    sortie.push(p);
  }
  return sortie;
}

export function comptesPersonnes(auto) {
  const d = deriver();
  const n = new Map();
  for (const p of etat.photos) {
    if (p.q) continue;
    for (const x of nomsDe(d.props.get(p.id), auto)) n.set(x, (n.get(x) || 0) + 1);
  }
  return [...n.entries()].sort((a, b) => b[1] - a[1]);
}
