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

// Lieu tiré d'un nom ([nom, pays, lat, lon]) : même clé que la ville GPS du même nom (une seule entrée « Aix-en-Provence »
// dans le filtre des lieux), sinon une clé à lui (une région, un pays).
const memoLieux = new Map();
function lieuDuNom(l) {
  const k = l.join("|") + (lieuxCharges() ? "|villes" : "");   // refait une fois la liste des villes chargée
  if (!memoLieux.has(k)) {
    const g = lieuDe(l[2], l[3]);
    const pareil = g && g.km < 15 && g.nom.localeCompare(l[0], "fr", { sensitivity: "base" }) === 0;
    memoLieux.set(k, pareil ? { ...g, km: 0, approx: true } : { cle: `${l[1]}|nom|${l[0]}`, nom: l[0], pays: l[1], km: 0, approx: true });
  }
  return memoLieux.get(k);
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
    // sans GPS : lieu d'après le nom du dossier ou du fichier (2026-12-02), signalé « approx »
    const L = lieuDe(p.lat, p.lon) || (p.lieuNom ? lieuDuNom(p.lieuNom) : null);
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
  telephoneDesVideos(props);
  derive = { photos: etat.photos, lieuxCharges: lieuxCharges(), props, evenements, lieux, pays };
  return derive;
}

// Vidéos des téléphones (demande du 2026-11-29) : OneDrive ne donne pas le modèle d'appareil d'une vidéo, qui tombait
// donc dans « Autres ». Une vidéo sans téléphone reçoit celui de la photo la plus proche dans le temps (60 jours au
// plus), prise dans le même dossier par le même genre d'appareil, reconnu au nom du fichier (VID_… avec IMG_…,
// PXL_… avec PXL_…, 20231012_123456 avec la même forme).
const FAMILLES = [[/^(IMG|VID)_\d{8}_\d{6}/i, "img"], [/^PXL_\d{8}_\d{6}/i, "pxl"], [/^\d{8}_\d{6}/, "date"]];
const familleDe = (nom) => (FAMILLES.find(([re]) => re.test(nom)) || [])[1] || null;
const ECART_MAX = 60 * 86400e3;
export function telephoneDesVideos(props) {
  const reperes = new Map();   // dossier|famille -> [[temps, téléphone]] des photos dont le téléphone est connu
  const cle = (p) => { const f = familleDe(p.nom); return f && p.dt ? p.dos + "|" + f : null; };
  for (const p of etat.photos) {
    const pr = props.get(p.id), k = p.ty === "i" && pr?.tel && cle(p);
    if (!k) continue;
    if (!reperes.has(k)) reperes.set(k, []);
    reperes.get(k).push([Date.parse(p.dt), pr.tel]);
  }
  for (const l of reperes.values()) l.sort((a, b) => a[0] - b[0]);
  for (const p of etat.photos) {
    if (p.ty !== "v") continue;
    const pr = props.get(p.id), k = cle(p), l = k && reperes.get(k);
    if (!pr || pr.tel || pr.wa || !l) continue;
    const t = Date.parse(p.dt);
    let bas = 0, haut = l.length;   // premier repère à t ou après
    while (bas < haut) { const m = (bas + haut) >> 1; if (l[m][0] < t) bas = m + 1; else haut = m; }
    const voisins = [l[bas - 1], l[bas]].filter((x) => x && Math.abs(x[0] - t) <= ECART_MAX);
    if (!voisins.length) continue;
    const proche = voisins.sort((a, b) => Math.abs(a[0] - t) - Math.abs(b[0] - t))[0];
    pr.tel = proche[1];
    pr.cats = ["tel:" + proche[1], ...pr.cats.filter((c) => c !== "autres")];
  }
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

// Nombre de photos concernées par chaque filtre (demande du 2026-12-02), avec les AUTRES filtres actifs, comme pour les
// années : pour chaque filtre, on compte les photos qui passent tous les autres critères et qui relèvent de ce choix.
// Un seul passage sur les photos. Rend { cats: {k: n}, type: {photo, video}, visages: {avec, sans}, ac, quarantaine,
// auto: {sur, tous, aucun}, modeNoms: {et, ou} }.
export function comptesFiltres(c) {
  const d = deriver();
  const exclus = new Set(c.exclus);
  const r = { cats: {}, type: { photo: 0, video: 0 }, visages: { avec: 0, sans: 0 }, ac: 0, quarantaine: 0,
    auto: { sur: 0, tous: 0, aucun: 0 }, modeNoms: { et: 0, ou: 0 } };
  const nomsOk = (pr, auto, mode) => {
    if (!c.noms.length) return true;
    const n = nomsDe(pr, auto);
    return mode === "ou" ? c.noms.some((x) => n.has(x)) : c.noms.every((x) => n.has(x));
  };
  const acOk = (pr, auto) => c.ac || !(auto === "aucun" ? pr.acManuel : pr.ac);
  for (const p of etat.photos) {
    const pr = d.props.get(p.id);
    // critères qui ne sont comptés pour aucun filtre ci-dessous : toujours appliqués
    if (c.debut && (!p.dt || p.dt.slice(0, 7) < c.debut)) continue;
    if (c.fin && (!p.dt || p.dt.slice(0, 7) > c.fin)) continue;
    if (c.evenement && pr.ev !== c.evenement) continue;
    if (c.lieu && (c.lieu.startsWith("p:") ? pr.pays !== c.lieu.slice(2) : pr.lieu !== c.lieu)) continue;
    if (c.zone && !dansZone(p, c.zone)) continue;
    // sans allocation par photo (1re version : 0,75 s sur 98 000 photos, refait après chaque changement)
    const okQ = !p.q || c.quarantaine;
    const okT = c.type === "tout" || (c.type === "photo" ? p.ty === "i" : p.ty === "v");
    const okA = acOk(pr, c.auto);
    let okC = true;
    if (exclus.size) for (const k of pr.cats) if (exclus.has(k)) { okC = false; break; }
    const okV = c.visages === "tout" || (c.visages === "avec" ? !!pr.nVis : !pr.nVis);
    const okN = nomsOk(pr, c.auto, c.modeNoms);
    const echecs = !okQ + !okT + !okA + !okC + !okV + !okN;
    if (echecs > 1) continue;
    // « sauf x » : tous les autres critères passent (aucun échec, ou le seul échec est x)
    if (echecs === 0 || !okC) for (const k of pr.cats) r.cats[k] = (r.cats[k] || 0) + 1;
    if (echecs === 0 || !okT) r.type[p.ty === "v" ? "video" : "photo"]++;
    if (echecs === 0 || !okV) r.visages[pr.nVis ? "avec" : "sans"]++;
    if ((echecs === 0 || !okA) && (c.auto === "aucun" ? pr.acManuel : pr.ac)) r.ac++;
    if ((echecs === 0 || !okQ) && p.q) r.quarantaine++;
    if (okQ && okT && okC && okV) {
      if (!c.noms.length && c.ac) { r.auto.sur++; r.auto.tous++; r.auto.aucun++; }
      else for (const a of ["sur", "tous", "aucun"]) if (acOk(pr, a) && nomsOk(pr, a, c.modeNoms)) r.auto[a]++;
      if (okA) {
        if (!c.noms.length) { r.modeNoms.et++; r.modeNoms.ou++; }
        else for (const m of ["et", "ou"]) if (nomsOk(pr, c.auto, m)) r.modeNoms[m]++;
      }
    }
  }
  return r;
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
