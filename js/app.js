// Interface : grille par mois (défilement virtuel), recherche par nom, filtres, visionneuse, personnes, événements.
import * as auth from "./auth.js";
import { CONFIG } from "./config.js";
import { etat, charger, synchroniser, telechargerBase } from "./donnees.js";
import { deriver, filtrer, criteresVides, comptesPersonnes, nomsDe, invalider } from "./filtres.js";
import * as mini from "./miniatures.js";
import { graph } from "./graph.js";
import * as cache from "./stockage.js";
import { attribution, libelle, nomPays } from "./lieux.js";

const $ = (s) => document.querySelector(s);
const el = (tag, attrs = {}, ...enfants) => {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === "class") e.className = v; else if (k.startsWith("on")) e.addEventListener(k.slice(2), v);
    else if (v !== undefined && v !== null && v !== false) e.setAttribute(k, v === true ? "" : v);
  }
  for (const x of enfants.flat()) if (x != null) e.append(x);
  return e;
};
const MOIS = ["janvier", "février", "mars", "avril", "mai", "juin", "juillet", "août", "septembre", "octobre", "novembre", "décembre"];
const moisDe = (d) => (d && /^\d{4}-\d\d/.test(d) ? `${MOIS[+d.slice(5, 7) - 1]} ${d.slice(0, 4)}` : "Date inconnue");
const nf = new Intl.NumberFormat("fr-FR");
const court = (nom) => nom;   // les noms complets sont gardés (homonymes possibles)

let criteres = criteresVides();
let liste = [];                // photos affichées
let lignes = [];               // mise en page de la grille

function montrer(id) {
  for (const x of ["#accueil", "#chargement", "#appli", "#probleme"]) $(x).hidden = x !== id;
}

// Écran d'erreur une fois connecté : message clair, « Réessayer » et « Se déconnecter » (jamais l'écran de connexion).
function probleme(e) {
  console.error(e);
  let titre = "Un problème empêche d'ouvrir les photos", msg = e.message || String(e);
  if (e.type === "donnees-absentes") {
    titre = "Vous êtes connecté";
    msg = "Les photos ne sont pas encore prêtes : la première copie des données de l'outil dans votre OneDrive n'est pas terminée. Réessayez dans quelques minutes.";
  } else if (e.status === 401 || e.status === 403) {
    msg = "OneDrive refuse l'accès. Déconnectez-vous puis reconnectez-vous avec le compte Microsoft des photos.";
  } else if (e.name === "TypeError" || e.name === "TimeoutError" || e.name === "AbortError") {
    msg = "Pas de réponse de OneDrive : vérifiez la connexion Internet, puis réessayez.";
  }
  $("#titre-probleme").textContent = titre;
  $("#msg-probleme").textContent = msg;
  $("#detail-probleme").textContent = e.type === "donnees-absentes" ? "" : `Détail : ${e.message || e}`.slice(0, 300);
  montrer("#probleme");
}
$("#btn-reessayer").addEventListener("click", () => location.reload());
$("#btn-deconnexion-probleme").addEventListener("click", async () => { auth.seDeconnecter(); await cache.vider(); location.reload(); });
function msgChargement(t) { $("#msg-chargement").textContent = t; }

// ------------------------------------------------------------------ démarrage
async function demarrer() {
  if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {});
  if (history.state === "panneau") history.replaceState(null, "");   // rechargement avec un panneau ouvert
  if (CONFIG.clientId === "A_REMPLIR") { montrer("#accueil"); $("#msg-accueil").textContent = "Application pas encore inscrite auprès de Microsoft."; $("#btn-connexion").disabled = true; return; }
  try {
    await auth.terminerConnexion();
  } catch (e) { montrer("#accueil"); $("#msg-accueil").textContent = e.message; return; }
  if (!auth.estConnecte()) { montrer("#accueil"); return; }
  montrer("#chargement");
  try {
    criteres = { ...criteresVides(), ...((await cache.lire("criteres")) || {}) };
    if (criteres.lieu && !/^[vp]:/.test(criteres.lieu)) criteres.lieu = "";   // ancien format de lieu
    await charger(msgChargement);
  } catch (e) { probleme(e); return; }
  montrer("#appli");
  rafraichir();
  synchroniserDiscret();
}

async function synchroniserDiscret() {
  $("#resume").classList.add("synchro");
  try {
    const n = await synchroniser();
    invalider();
    if (n) rafraichir(true);
  } catch (e) { console.warn("synchronisation", e); }
  $("#resume").classList.remove("synchro");
  majInfosMenu();
}

$("#btn-connexion").addEventListener("click", () => auth.seConnecter());

// ------------------------------------------------------------------ grille virtuelle
const conteneur = $("#grille-conteneur"), grille = $("#grille");
let colonnes = 4, cote = 100;
const TITRE = 40;

function miseEnPage() {
  const largeur = conteneur.clientWidth;
  colonnes = Math.max(3, Math.round(largeur / 130));
  cote = largeur / colonnes;
  lignes = [];
  let y = 0, mois = null, ligne = null;
  for (let i = 0; i < liste.length; i++) {
    const m = moisDe(liste[i].dt);
    if (m !== mois) {
      mois = m; lignes.push({ titre: m, y, h: TITRE }); y += TITRE; ligne = null;
    }
    if (!ligne || ligne.debut + colonnes <= i) {
      ligne = { debut: i, fin: i, y, h: cote }; lignes.push(ligne); y += cote;
    }
    ligne.fin = i + 1;
  }
  grille.style.height = y + "px";
}

let rendues = new Map();   // indice de ligne -> élément
function dessiner() {
  const haut = conteneur.scrollTop, bas = haut + conteneur.clientHeight;
  const marge = conteneur.clientHeight;
  // recherche binaire de la première ligne visible
  let a = 0, b = lignes.length;
  while (a < b) { const m = (a + b) >> 1; if (lignes[m].y + lignes[m].h < haut - marge) a = m + 1; else b = m; }
  const visibles = new Set(), idsVisibles = [];
  for (let k = a; k < lignes.length && lignes[k].y < bas + marge; k++) {
    visibles.add(k);
    const L = lignes[k];
    if (!L.titre) for (let i = L.debut; i < L.fin; i++) idsVisibles.push(liste[i].id);
    if (rendues.has(k)) continue;
    const e = L.titre ? el("div", { class: "titre-mois" }, L.titre) : ligneElement(L);
    e.style.transform = `translateY(${L.y}px)`;
    e.style.height = L.h + "px";
    grille.append(e);
    rendues.set(k, e);
  }
  for (const [k, e] of rendues) if (!visibles.has(k)) { e.remove(); rendues.delete(k); }
  mini.garderSeulement(idsVisibles);
}

function ligneElement(L) {
  const e = el("div", { class: "ligne" });
  for (let i = L.debut; i < L.fin; i++) {
    const p = liste[i];
    const c = el("button", { class: "vignette" + (p.ty === "v" ? " video" : ""), style: `width:${cote}px;height:${cote}px`, "aria-label": p.nom });
    c.addEventListener("click", () => ouvrir(i));
    const deja = mini.connue(p.id);
    if (deja) c.style.backgroundImage = `url("${deja}")`;
    else if (deja === undefined) mini.demander(p.id, (u) => { if (u) c.style.backgroundImage = `url("${u}")`; else c.classList.add("sans"); });
    else c.classList.add("sans");
    e.append(c);
  }
  return e;
}

let attenteDessin = false;
conteneur.addEventListener("scroll", () => {
  if (attenteDessin) return;
  attenteDessin = true;
  requestAnimationFrame(() => { attenteDessin = false; dessiner(); });
}, { passive: true });
window.addEventListener("resize", () => { const r = premierVisible(); miseEnPage(); viderRendu(); allerA(r); });

function viderRendu() { for (const e of rendues.values()) e.remove(); rendues.clear(); }
function premierVisible() { const l = lignes.find((L) => L.y + L.h > conteneur.scrollTop && !L.titre); return l ? l.debut : 0; }
function allerA(i) { const l = lignes.find((L) => !L.titre && L.debut <= i && i < L.fin); conteneur.scrollTop = l ? Math.max(0, l.y - TITRE) : 0; dessiner(); }

function rafraichir(garderPosition = false) {
  const pos = garderPosition ? conteneur.scrollTop : 0;
  liste = filtrer(criteres);
  miseEnPage();
  viderRendu();
  conteneur.scrollTop = pos;
  dessiner();
  majResume();
  majPuces();
  cache.ecrire("criteres", criteres);
}

// ------------------------------------------------------------------ résumé et puces de noms
function nbFiltres() {
  const c = criteres, v = criteresVides();
  return ["debut", "fin", "ac", "evenement", "lieu", "visages", "type"].filter((k) => c[k] !== v[k]).length
    + (c.sources.length ? 1 : 0) + (c.quarantaine ? 1 : 0) + (c.auto !== v.auto ? 1 : 0);
}

function majResume() {
  const d = deriver();
  const parts = [`${nf.format(liste.length)} ${liste.length > 1 ? "photos" : "photo"}`];
  const c = criteres;
  if (c.debut || c.fin) parts.push(`${c.debut || "…"} → ${c.fin || "…"}`);
  if (c.evenement) parts.push(c.evenement);
  if (c.lieu) parts.push(c.lieu.startsWith("p:") ? nomPays(c.lieu.slice(2)) : (d.lieux.get(c.lieu)?.nom || "lieu"));
  if (c.ac !== "tout") parts.push(c.ac === "masquer" ? "sans « " + etat.reglages.libelle_ac + " »" : etat.reglages.libelle_ac + " seulement");
  if (c.sources.length) parts.push(c.sources.map(libelleSource).join(" ou "));
  if (c.type !== "tout") parts.push(c.type === "video" ? "vidéos" : "photos seules");
  if (c.visages !== "tout") parts.push(c.visages === "avec" ? "avec visages" : "sans visage");
  $("#resume").textContent = parts.join(" · ");
  const n = nbFiltres();
  $("#nb-filtres").hidden = !n;
  $("#nb-filtres").textContent = n;
}

function libelleSource(s) {
  return s === "wa" ? "WhatsApp" : s === "autres" ? "autres appareils" : s.startsWith("tel:") ? "téléphone de " + s.slice(4) : s;
}

function majPuces() {
  const zone = $("#puces");
  zone.replaceChildren(...criteres.noms.map((n) => el("span", { class: "puce" }, court(n),
    el("button", { "aria-label": "Retirer " + n, onclick: () => { criteres.noms = criteres.noms.filter((x) => x !== n); rafraichir(); } }, "✕"))));
  $("#champ-nom").placeholder = criteres.noms.length ? "et…" : "Rechercher un nom…";
}

// ------------------------------------------------------------------ recherche par nom
const champ = $("#champ-nom"), sugg = $("#suggestions");
let comptes = null;
function normal(s) { return s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase(); }
champ.addEventListener("input", proposer);
champ.addEventListener("focus", proposer);
champ.addEventListener("blur", () => setTimeout(() => { sugg.hidden = true; }, 200));
champ.addEventListener("keydown", (e) => {
  if (e.key === "Enter") { const premier = sugg.querySelector("button"); if (premier) premier.click(); }
  if (e.key === "Backspace" && !champ.value && criteres.noms.length) { criteres.noms.pop(); rafraichir(); }
});
function proposer() {
  comptes ||= comptesPersonnes(criteres.auto);
  const q = normal(champ.value.trim());
  const res = comptes.filter(([n]) => !criteres.noms.includes(n) && (!q || normal(n).split(/[\s-]+/).some((m) => m.startsWith(q)) || normal(n).includes(q))).slice(0, 12);
  sugg.replaceChildren(...res.map(([n, k]) => el("button", { onmousedown: (e) => e.preventDefault(), onclick: () => choisirNom(n) }, el("span", {}, n), el("small", {}, nf.format(k)))));
  sugg.hidden = !res.length;
}
function choisirNom(n) {
  criteres.noms.push(n);
  champ.value = "";
  sugg.hidden = true;
  rafraichir();
  champ.blur();
  basculerOnglet("photos");
}

// ------------------------------------------------------------------ panneau des filtres
function groupe(titre, ...contenu) { return el("fieldset", {}, el("legend", {}, titre), ...contenu); }
function choix(nom, valeur, options) {
  return el("div", { class: "choix" }, ...options.map(([v, lib]) =>
    el("label", {}, el("input", { type: "radio", name: nom, value: v, checked: valeur === v }), lib)));
}

function ouvrirFiltres() {
  const d = deriver();
  const c = criteres;
  const tel = Object.keys(etat.reglages.telephones || {});
  const evs = [...d.evenements.entries()].sort((a, b) => a[0].localeCompare(b[0], "fr"));
  // lieux regroupés par pays (la France d'abord, puis les pays les plus photographiés), localités par nombre de photos
  const pays = [...d.pays.entries()].sort((a, b) => (a[0] === "FR" ? -1 : b[0] === "FR" ? 1 : b[1] - a[1]));
  const parPays = new Map(pays.map(([cc]) => [cc, []]));
  for (const [k, L] of d.lieux) if (L.n >= 2 || c.lieu === k) parPays.get(L.pays)?.push([k, L]);
  const optionsLieux = pays.map(([cc, n]) => el("optgroup", { label: `${nomPays(cc)} (${nf.format(n)})` },
    el("option", { value: "p:" + cc, selected: c.lieu === "p:" + cc }, `Tout le pays : ${nomPays(cc)} (${nf.format(n)})`),
    ...parPays.get(cc).sort((a, b) => b[1].n - a[1].n).map(([k, L]) => el("option", { value: k, selected: c.lieu === k }, `${L.nom} (${nf.format(L.n)})`))));
  const annees = [...new Set(etat.photos.map((p) => p.dt.slice(0, 4)).filter((a) => /^\d{4}$/.test(a)))].sort();
  const mois = (id, val) => el("input", { type: "month", id, value: val, min: annees[0] + "-01", max: annees.at(-1) + "-12" });
  $("#contenu-filtres").replaceChildren(
    groupe("Période", el("div", { class: "ligne-champs" }, el("label", {}, "du ", mois("f-debut", c.debut)), el("label", {}, "au ", mois("f-fin", c.fin)))),
    groupe(etat.reglages.libelle_ac, choix("f-ac", c.ac, [["tout", "Toutes"], ["masquer", "Masquer"], ["seul", "Seulement"]]),
      el("p", { class: "petit" }, etat.reglages.description_ac)),
    groupe("Provenance", el("div", { class: "choix" },
      ...[["wa", "WhatsApp"], ...tel.map((t) => ["tel:" + t, "Téléphone de " + t]), ["autres", "Autres appareils"]].map(([v, lib]) =>
        el("label", {}, el("input", { type: "checkbox", name: "f-src", value: v, checked: c.sources.includes(v) }), lib)))),
    groupe("Événement", el("select", { id: "f-ev" }, el("option", { value: "" }, "Tous"),
      ...evs.map(([k, E]) => el("option", { value: k, selected: c.evenement === k }, `${k} (${nf.format(E.n)})`)))),
    groupe("Lieu", el("select", { id: "f-lieu" }, el("option", { value: "" }, "Partout"), ...optionsLieux),
      el("p", { class: "petit" }, d.lieuxCharges ? "Localité la plus proche des coordonnées GPS de la photo, calculée sur l'appareil." : "Liste des lieux indisponible pour le moment.")),
    groupe("Visages", choix("f-vis", c.visages, [["tout", "Indifférent"], ["avec", "Avec visages"], ["sans", "Sans visage"]])),
    groupe("Noms proposés automatiquement", choix("f-auto", c.auto, [["sur", "Les sûrs"], ["tous", "Sûrs et probables"], ["aucun", "Aucun"]])),
    groupe("Type", choix("f-type", c.type, [["tout", "Tout"], ["photo", "Photos"], ["video", "Vidéos"]])),
    groupe("Doublons", el("label", {}, el("input", { type: "checkbox", id: "f-quar", checked: c.quarantaine }), "Afficher la quarantaine des doublons")),
  );
  if ($("#filtres").hidden) history.pushState("panneau", "");
  $("#filtres").hidden = false;
}
function lireFiltres() {
  const v = (s) => document.querySelector(s)?.value ?? "";
  const r = (n) => document.querySelector(`input[name="${n}"]:checked`)?.value;
  criteres.debut = v("#f-debut"); criteres.fin = v("#f-fin");
  criteres.ac = r("f-ac"); criteres.visages = r("f-vis"); criteres.type = r("f-type");
  if (criteres.auto !== r("f-auto")) comptes = null;
  criteres.auto = r("f-auto");
  criteres.sources = [...document.querySelectorAll('input[name="f-src"]:checked')].map((x) => x.value);
  criteres.evenement = v("#f-ev"); criteres.lieu = v("#f-lieu");
  criteres.quarantaine = $("#f-quar").checked;
}
$("#btn-filtres").addEventListener("click", ouvrirFiltres);
$("#btn-fermer-filtres").addEventListener("click", retour);
$("#btn-appliquer").addEventListener("click", () => { lireFiltres(); retour(); rafraichir(); basculerOnglet("photos"); });
$("#btn-effacer-filtres").addEventListener("click", () => { const noms = criteres.noms; criteres = { ...criteresVides(), noms }; comptes = null; ouvrirFiltres(); });

// ------------------------------------------------------------------ menu
$("#btn-menu").addEventListener("click", () => { majInfosMenu(); $("#menu").hidden = !$("#menu").hidden; });
document.addEventListener("click", (e) => { if (!$("#menu").hidden && !e.target.closest("#menu, #btn-menu")) $("#menu").hidden = true; });
$("#menu").addEventListener("click", async (e) => {
  const a = e.target.dataset.action;
  if (!a) return;
  $("#menu").hidden = true;
  if (a === "synchroniser") synchroniserDiscret();
  if (a === "recharger-base") {
    montrer("#chargement");
    try { await telechargerBase(etat.version, msgChargement); await charger(msgChargement); } catch (e) { probleme(e); return; }
    invalider(); comptes = null; montrer("#appli"); rafraichir(); synchroniserDiscret();
  }
  if (a === "deconnexion") { auth.seDeconnecter(); await cache.vider(); location.reload(); }
});
function majInfosMenu() {
  $("#infos-menu").textContent = `${nf.format(etat.photos.length)} fichiers · données ${etat.version} · synchronisé le ${(etat.majLe || "").slice(0, 16).replace("T", " à ")} · ${attribution}`;
}

// ------------------------------------------------------------------ onglets
document.querySelectorAll("#onglets button").forEach((b) => b.addEventListener("click", () => basculerOnglet(b.dataset.onglet)));
function basculerOnglet(o) {
  document.querySelectorAll("#onglets button").forEach((b) => b.classList.toggle("actif", b.dataset.onglet === o));
  $("#grille-conteneur").hidden = o !== "photos";
  $("#vue-personnes").hidden = o !== "personnes";
  $("#vue-evenements").hidden = o !== "evenements";
  if (o === "personnes") vuePersonnes();
  if (o === "evenements") vueEvenements();
  if (o === "photos") dessiner();
}

function vuePersonnes() {
  comptes ||= comptesPersonnes(criteres.auto);
  const zone = $("#vue-personnes");
  zone.replaceChildren(el("p", { class: "petit marge" }, `${comptes.length} personnes nommées. Touchez un nom pour voir ses photos.`),
    el("div", { class: "personnes" }, ...comptes.map(([n, k]) => {
      const a = el("canvas", { class: "avatar", width: 96, height: 96 });
      avatar(n, a);
      return el("button", { class: "personne", onclick: () => { criteres.noms = [n]; rafraichir(); basculerOnglet("photos"); } },
        a, el("span", {}, n), el("small", {}, nf.format(k) + " photos"));
    })));
}

const faceRef = new Map();
function meilleurVisage(nom) {
  if (faceRef.has(nom)) return faceRef.get(nom);
  let best = null;
  const parContenu = new Map();
  for (const p of etat.photos) if (p.c >= 0 && !p.q && p.ty === "i" && !parContenu.has(p.c)) parContenu.set(p.c, p);
  for (const [c, vs] of etat.visages) for (const v of vs) {
    if (v.nom !== nom || !parContenu.has(c)) continue;
    if (!best || v.b[2] * v.b[3] > best.v.b[2] * best.v.b[3]) best = { v, p: parContenu.get(c) };
  }
  faceRef.set(nom, best);
  return best;
}
function avatar(nom, canvas) {
  const m = meilleurVisage(nom);
  if (!m) return;
  mini.adresse(m.p.id, "c800x800").then((u) => {
    if (!u) return;
    const img = new Image();
    img.referrerPolicy = "no-referrer";
    img.onload = () => {
      const W = img.naturalWidth, H = img.naturalHeight, [x, y, w, h] = m.v.b;
      const s = Math.max(w * W, h * H) * 1.3, cx = (x + w / 2) * W, cy = (y + h / 2) * H;
      canvas.getContext("2d").drawImage(img, cx - s / 2, cy - s / 2, s, s, 0, 0, 96, 96);
    };
    img.src = u;
  });
}

function vueEvenements() {
  const d = deriver();
  const evs = [...d.evenements.entries()].sort((a, b) => (b[1].fin || "").localeCompare(a[1].fin || ""));
  $("#vue-evenements").replaceChildren(el("div", { class: "evenements" }, ...evs.map(([k, E]) =>
    el("button", { class: "evenement", onclick: () => { criteres.evenement = k; rafraichir(); basculerOnglet("photos"); } },
      el("span", {}, k), el("small", {}, `${nf.format(E.n)} · ${(E.debut || "").slice(0, 4)}${E.fin && E.fin.slice(0, 4) !== (E.debut || "").slice(0, 4) ? "–" + E.fin.slice(0, 4) : ""}`)))));
}

// ------------------------------------------------------------------ visionneuse
let courant = -1, cadres = true;
async function ouvrir(i) {
  courant = i;
  const p = liste[i];
  const d = deriver();
  const pr = d.props.get(p.id);
  if ($("#visionneuse").hidden) history.pushState("panneau", "");
  $("#visionneuse").hidden = false;
  $("#vis-titre").textContent = p.dt ? new Date(p.dt).toLocaleDateString("fr-FR", { weekday: "short", day: "numeric", month: "long", year: "numeric" }) : "Date inconnue";
  const img = $("#vis-img");
  img.removeAttribute("src");
  const petite = mini.connue(p.id);
  if (petite) img.src = petite;
  $("#vis-visages").replaceChildren();
  // visages
  const vis = p.c >= 0 ? etat.visages.get(p.c) || [] : [];
  $("#vis-visages").replaceChildren(...vis.filter((v) => !v.doublon || v.nom).map((v) => {
    const nom = v.nom && !etat.speciaux.has(v.nom) ? v.nom : (!v.nom && v.auto && v.niveau >= (criteres.auto === "tous" ? 1 : 2) && criteres.auto !== "aucun" && !etat.speciaux.has(v.auto)) ? v.auto : null;
    const auto = !v.nom && nom;
    return el("div", { class: "cadre" + (auto ? " auto" : "") + (nom ? "" : " anonyme"), style: `left:${v.b[0] * 100}%;top:${v.b[1] * 100}%;width:${v.b[2] * 100}%;height:${v.b[3] * 100}%` },
      nom ? el("span", {}, nom + (auto ? " ?" : "")) : null);
  }));
  $("#vis-visages").hidden = !cadres;
  // informations
  const noms = [...nomsDe(pr, criteres.auto)];
  const lieu = pr.lieuInfo;
  $("#vis-infos").replaceChildren(...[
    noms.length ? el("p", { class: "noms" }, ...noms.map((n) => el("button", { class: "puce", onclick: () => { retour(); criteres.noms = [n]; rafraichir(); } }, n))) : null,
    el("p", {}, el("b", {}, p.nom), " — ", pr.chemin.replace(/^Images\/?/, "") || "Images"),
    el("p", { class: "petit" }, [p.date ? (p.dsrc === "f" ? `Fichier modifié le ${p.date.replace("T", " à ")} (date de prise de vue inconnue)`
      : !p.dt ? `Date de l'appareil : ${p.date.replace("T", " à ")} (sans doute fausse)`
      : `Prise le ${p.date.replace("T", " à ")}${p.dsrc === "n" ? " (d'après le nom du fichier)" : ""}`) : "", p.app, pr.wa ? "WhatsApp" : null, pr.tel ? "téléphone de " + pr.tel : null, pr.ac ? etat.reglages.libelle_ac : null].filter(Boolean).join(" · ")),
    lieu ? el("p", { class: "petit" }, `Lieu : ${libelle(lieu)} (${p.lat.toFixed(4)}, ${p.lon.toFixed(4)})`) : null,
    el("p", {}, el("button", { onclick: () => ouvrirOneDrive(p.id) }, p.ty === "v" ? "Lire dans OneDrive" : "Ouvrir dans OneDrive")),
  ].filter(Boolean));
  const u = await mini.adresse(p.id, "c1600x1600");
  if (courant === i && u) img.src = u;
}
async function ouvrirOneDrive(id) {
  const it = await graph(`/me/drive/items/${id}?$select=webUrl`);
  window.open(it.webUrl, "_blank", "noopener");
}
function placerCadres() {
  const img = $("#vis-img"), o = $("#vis-visages");
  Object.assign(o.style, { left: img.offsetLeft + "px", top: img.offsetTop + "px", width: img.offsetWidth + "px", height: img.offsetHeight + "px" });
}
$("#vis-img").addEventListener("load", placerCadres);
window.addEventListener("resize", placerCadres);
function fermer() { $("#visionneuse").hidden = true; courant = -1; }
// Visionneuse et filtres occupent une entrée d'historique : le bouton « retour » d'Android les ferme
// au lieu de quitter l'application ; les boutons de fermeture reviennent aussi en arrière.
function retour() {
  if (history.state === "panneau") history.back();
  else { fermer(); $("#filtres").hidden = true; }
}
window.addEventListener("popstate", () => { fermer(); $("#filtres").hidden = true; });
$("#btn-fermer-vis").addEventListener("click", retour);
$("#btn-cadres").addEventListener("click", () => { cadres = !cadres; $("#vis-visages").hidden = !cadres; });
$("#vis-prec").addEventListener("click", () => courant > 0 && ouvrir(courant - 1));
$("#vis-suiv").addEventListener("click", () => courant < liste.length - 1 && ouvrir(courant + 1));
document.addEventListener("keydown", (e) => {
  if ($("#visionneuse").hidden) return;
  if (e.key === "Escape") retour();
  if (e.key === "ArrowLeft") $("#vis-prec").click();
  if (e.key === "ArrowRight") $("#vis-suiv").click();
});
// balayage sur téléphone
let x0 = null;
$("#vis-cadre").addEventListener("touchstart", (e) => { x0 = e.touches[0].clientX; }, { passive: true });
$("#vis-cadre").addEventListener("touchend", (e) => {
  if (x0 == null) return;
  const dx = e.changedTouches[0].clientX - x0; x0 = null;
  if (Math.abs(dx) > 60) (dx > 0 ? $("#vis-prec") : $("#vis-suiv")).click();
});
demarrer();
