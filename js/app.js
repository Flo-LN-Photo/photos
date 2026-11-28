// Interface : grille par mois (défilement virtuel), recherche par nom, filtres, visionneuse, personnes, événements.
import * as auth from "./auth.js";
import { CONFIG } from "./config.js";
import { etat, charger, synchroniser, telechargerBase, retirer, remettre } from "./donnees.js";
import { mettreALaCorbeille, restaurer } from "./suppression.js";
import { deriver, filtrer, criteresVides, categories, comptesPersonnes, nomsDe, invalider } from "./filtres.js";
import * as mini from "./miniatures.js";
import { graph } from "./graph.js";
import * as cache from "./stockage.js";
import { attribution, libelle, nomPays } from "./lieux.js";
import * as envoi from "./ecran-envoi.js";
import * as J from "./journal.js";
import * as R from "./reconnaissance.js";
import * as ecranConfirmer from "./ecran-confirmer.js";
import * as carteVue from "./carte.js";
import { apresConstruction } from "./donnees.js";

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
const de = (nom) => (/^[aeiouyhàâäéèêëîïôöùûü]/i.test(nom) ? "d'" : "de ") + nom;   // élision devant une voyelle ou un h muet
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
    // chaque ouverture repart des filtres par défaut (photos « à part » masquées) ; seule la taille des vignettes est retenue
    criteres = criteresVides();
    await charger(msgChargement);
  } catch (e) { probleme(e); return; }
  montrer("#appli");
  rafraichir();
  synchroniserDiscret();
  // reconnaissance des nouvelles photos : journaux des appareils, puis analyse de ce qui reste
  J.charger().then(() => { J.appliquer(); invalider(); comptes = null; rafraichir(true); majConfirmer(); analyseFond(); })
    .catch((e) => console.warn("journaux de reconnaissance", e));
}

// ------------------------------------------------------------------ reconnaissance des nouvelles photos (étape 5)
apresConstruction.push(() => J.appliquer());
let analyseEnCours = false;
const reglageAnalyse = () => { try { return localStorage.getItem("pf.analyse") || "wifi"; } catch { return "wifi"; } };
function majConfirmer() {
  const n = ecranConfirmer.nombre();
  $("#onglet-confirmer").hidden = !n && !$("#onglet-confirmer").classList.contains("actif");
  $("#nb-confirmer").textContent = n ? String(n) : "";
}
function etatAnalyse(t) { $("#etat-analyse").textContent = t; }
async function analyseFond() {
  if (analyseEnCours) return;
  const r = reglageAnalyse();
  if (r === "jamais") { etatAnalyse("Analyse des nouvelles photos désactivée sur cet appareil."); return; }
  if (r === "wifi" && navigator.connection?.type === "cellular") { etatAnalyse("Analyse en attente du Wi-Fi."); return; }
  const aFaire = etat.photos.filter((p) => !p.cat && p.ty === "i" && !p.q && !J.dejaAnalysee(p.id));
  if (!aFaire.length) { etatAnalyse(""); return; }
  analyseEnCours = true;
  try {
    if (!R.pret()) await R.preparer((t) => etatAnalyse(t ? "Préparation de la reconnaissance — " + t : ""));
    let n = 0;
    for (const p of aFaire) {
      if (reglageAnalyse() === "jamais") break;
      etatAnalyse(`Analyse des nouvelles photos : ${n + 1} / ${aFaire.length}`);
      try { J.ajouterAnalyse(p.id, await R.analyser(p)); } catch (e) { console.warn("analyse", p.nom, e); J.ajouterAnalyse(p.id, []); }
      n++;
      if (n % 5 === 0 || n === aFaire.length) {
        await J.enregistrer().catch((e) => console.warn("journal", e));
        J.appliquer(); invalider(); comptes = null; majConfirmer();
        if (!modeSelection && $("#visionneuse").hidden) rafraichir(true);
      }
    }
    etatAnalyse(`${n} nouvelle${n > 1 ? "s" : ""} photo${n > 1 ? "s" : ""} analysée${n > 1 ? "s" : ""}.`);
  } catch (e) {
    console.warn("reconnaissance", e);
    etatAnalyse("Reconnaissance indisponible : " + (e.message || e));
  } finally { analyseEnCours = false; }
}
ecranConfirmer.installer({
  apres: () => { J.appliquer(); invalider(); comptes = null; majConfirmer(); },
  ouvrirPhoto: (id) => {
    basculerOnglet("photos");
    const i = liste.findIndex((p) => p.id === id);
    if (i >= 0) ouvrir(i); else message("Cette photo est masquée par les filtres actuels.");
  },
});
$("#reglage-analyse").addEventListener("change", (e) => {
  try { localStorage.setItem("pf.analyse", e.target.value); } catch { /* rien */ }
  analyseFond();
});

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
// Taille des vignettes, retenue sur cet appareil : nombre de colonnes sur téléphone (toujours 3 au moins),
// largeur visée ailleurs.
const TAILLES = { petit: { libelle: "Petites", tel: 5, cible: 100 }, moyen: { libelle: "Moyennes", tel: 4, cible: 150 },
  grand: { libelle: "Grandes", tel: 3, cible: 230 } };
let taille = (() => { try { return TAILLES[localStorage.getItem("pf.taille")] ? localStorage.getItem("pf.taille") : "moyen"; } catch { return "moyen"; } })();
function changerTaille(t) {
  if (!TAILLES[t] || t === taille) return;
  taille = t;
  try { localStorage.setItem("pf.taille", t); } catch { /* rien */ }
  const r = premierVisible(); miseEnPage(); viderRendu(); allerA(r);
}

function miseEnPage() {
  const largeur = conteneur.clientWidth;
  const t = TAILLES[taille];
  colonnes = largeur < 600 ? t.tel : Math.max(3, Math.round(largeur / t.cible));
  cote = largeur / colonnes;
  mini.definirTaille(cote);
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
    const e = L.titre ? el("div", { class: "titre-mois", onclick: () => choisirMois(k) }, L.titre) : ligneElement(L);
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
    const c = el("button", { class: "vignette" + (p.ty === "v" ? " video" : "") + (selection.has(p.id) ? " choisie" : ""),
      style: `width:${cote}px;height:${cote}px`, "aria-label": p.nom, "data-id": p.id });
    const coche = el("span", { class: "coche", "aria-hidden": "true" });
    coche.addEventListener("click", (ev) => { ev.stopPropagation(); basculerChoix(p.id); });   // case à cocher (souris)
    c.append(coche);
    c.addEventListener("click", () => {
      if (appuiLongFait) { appuiLongFait = false; return; }
      if (modeSelection) basculerChoix(p.id); else ouvrir(i);
    });
    // appui long (téléphone) : entre en sélection
    c.addEventListener("pointerdown", (ev) => {
      if (ev.pointerType !== "touch") return;
      const x0 = ev.clientX, y0 = ev.clientY;
      const t = setTimeout(() => { appuiLongFait = true; navigator.vibrate?.(25); basculerChoix(p.id); }, 500);
      const annuler = () => { clearTimeout(t); c.removeEventListener("pointerup", annuler); c.removeEventListener("pointercancel", annuler); c.removeEventListener("pointermove", bouge); };
      const bouge = (m) => { if (Math.hypot(m.clientX - x0, m.clientY - y0) > 10) annuler(); };
      c.addEventListener("pointerup", annuler);
      c.addEventListener("pointercancel", annuler);
      c.addEventListener("pointermove", bouge);
    });
    c.addEventListener("contextmenu", (ev) => { if (modeSelection || appuiLongFait) ev.preventDefault(); });
    const deja = mini.connue(p.id);
    if (deja) c.style.backgroundImage = `url("${deja}")`;
    else if (deja === undefined) mini.demander(p.id, (u) => { if (u) c.style.backgroundImage = `url("${u}")`; else c.classList.add("sans"); });
    else c.classList.add("sans");
    e.append(c);
  }
  return e;
}

// ------------------------------------------------------------------ sélection (cases à cocher, appui long)
const selection = new Set();
let modeSelection = false, appuiLongFait = false;
function basculerChoix(id) {
  if (selection.has(id)) selection.delete(id); else selection.add(id);
  if (selection.size && !modeSelection) entrerSelection();
  majSelection();
}
function entrerSelection() {
  modeSelection = true;
  history.pushState("panneau", "");
  document.body.classList.add("selection");
}
function sortirSelection() {
  modeSelection = false;
  selection.clear();
  document.body.classList.remove("selection");
  majSelection();
}
function majSelection() {
  $("#barre-selection").hidden = !modeSelection;
  $("#barre").hidden = modeSelection;
  $("#nb-selection").textContent = `${nf.format(selection.size)} ${selection.size > 1 ? "photos choisies" : "photo choisie"}`;
  $("#btn-envoyer-sel").disabled = $("#btn-supprimer-sel").disabled = !selection.size;
  for (const v of grille.querySelectorAll(".vignette")) v.classList.toggle("choisie", selection.has(v.dataset.id));
}
// en sélection, toucher le titre d'un mois choisit (ou retire) tout le mois
function choisirMois(k) {
  if (!modeSelection) return;
  const ids = [];
  for (let j = k + 1; j < lignes.length && !lignes[j].titre; j++) for (let i = lignes[j].debut; i < lignes[j].fin; i++) ids.push(liste[i].id);
  const tous = ids.every((id) => selection.has(id));
  for (const id of ids) tous ? selection.delete(id) : selection.add(id);
  majSelection();
}
$("#btn-fin-selection").addEventListener("click", retour);

// ------------------------------------------------------------------ confirmation et message
function confirmer({ titre, texte, bouton }) {
  const d = $("#confirmation");
  $("#conf-titre").textContent = titre;
  $("#conf-texte").textContent = texte;
  $("#conf-oui").textContent = bouton;
  d.showModal();
  return new Promise((ok) => {
    const fin = (v) => { d.close(); $("#conf-oui").onclick = $("#conf-non").onclick = null; ok(v); };
    $("#conf-oui").onclick = () => fin(true);
    $("#conf-non").onclick = () => fin(false);
    d.oncancel = () => fin(false);
  });
}
let minuterieToast = null;
function message(texte, bouton, action, duree = 12000) {
  $("#toast-texte").textContent = texte;
  const b = $("#toast-bouton");
  b.hidden = !bouton;
  b.textContent = bouton || "";
  b.onclick = bouton ? () => { $("#toast").hidden = true; action(); } : null;
  $("#toast").hidden = false;
  clearTimeout(minuterieToast);
  minuterieToast = setTimeout(() => { $("#toast").hidden = true; }, duree);
}

// ------------------------------------------------------------------ mise à la corbeille de OneDrive
async function supprimer(ids) {
  if (!ids.length) return false;
  const n = ids.length;
  const ok = await confirmer({
    titre: n > 1 ? `Mettre ${nf.format(n)} photos à la corbeille ?` : "Mettre cette photo à la corbeille ?",
    texte: (n > 1 ? "Elles partent" : "Elle part") + " dans la corbeille de OneDrive, où " + (n > 1 ? "elles restent récupérables" : "elle reste récupérable")
      + " pendant 30 jours. Elle" + (n > 1 ? "s disparaîtront" : " disparaîtra") + " aussi des autres appareils.",
    bouton: "Mettre à la corbeille",
  });
  if (!ok) return false;
  message(`Mise à la corbeille de ${nf.format(n)} ${n > 1 ? "photos" : "photo"}…`, null, null, 60000);
  let r;
  try { r = await mettreALaCorbeille(ids); } catch (e) { message("Suppression impossible : " + e.message); return false; }
  await retirer(r.ok);
  invalider(); comptes = null;
  rafraichir(true);
  const texte = `${nf.format(r.ok.length)} ${r.ok.length > 1 ? "photos mises" : "photo mise"} à la corbeille de OneDrive`
    + (r.echecs.length ? ` ; ${r.echecs.length} n'ont pas pu l'être` : "") + ".";
  message(texte, "Annuler", async () => {
    message("Restauration…", null, null, 60000);
    const s = await restaurer(r.ok).catch((e) => ({ ok: [], echecs: r.ok, erreur: e }));
    await remettre(s.ok);
    invalider(); comptes = null;
    rafraichir(true);
    message(s.echecs.length ? `${s.ok.length} restaurées, ${s.echecs.length} à restaurer depuis la corbeille de OneDrive.` : "Photos restaurées.");
  });
  return true;
}
$("#btn-supprimer-sel").addEventListener("click", async () => {
  if (await supprimer([...selection])) retour();   // quitte la sélection
});
$("#btn-supprimer-vis").addEventListener("click", async () => {
  if (courant < 0) return;
  const p = liste[courant], i = courant;
  if (!(await supprimer([p.id]))) return;
  // la visionneuse passe à la photo suivante (la liste vient d'être recalculée sans elle)
  if (liste.length) ouvrir(Math.min(i, liste.length - 1)); else retour();
});
$("#btn-envoyer-sel").addEventListener("click", () => {
  const photos = liste.filter((p) => selection.has(p.id));
  envoi.ouvrirEnvoiLot(photos);
});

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
  majBandeau();
  if (!$("#filtres").hidden) $("#compte-filtres").textContent = `${nf.format(liste.length)} ${liste.length > 1 ? "photos" : "photo"}`;
  if (!$("#vue-carte").hidden) afficherCarte(false);
}

// ------------------------------------------------------------------ carte
// La carte montre les photos filtrées (bandeau et filtres avancés), sans tenir compte de la zone déjà choisie sur elle.
function afficherCarte(ouverture) {
  carteVue.afficher($("#vue-carte"), criteres.zone ? filtrer({ ...criteres, zone: null }) : liste, ouverture);
}
carteVue.installer({
  ouvrirZone: (z) => {
    const L = deriver().props.get(z.rep)?.lieuInfo;
    criteres.zone = { zoom: z.zoom, cles: z.cles, nom: L ? "autour " + de(L.nom) : "zone de la carte" };
    rafraichir();
    basculerOnglet("photos");
  },
});
// Plusieurs changements rapprochés (case cochée, liste déroulante…) : un seul recalcul par image affichée.
let rafraichirPrevu = false;
function rafraichirBientot() {
  if (rafraichirPrevu) return;
  rafraichirPrevu = true;
  requestAnimationFrame(() => { rafraichirPrevu = false; rafraichir(); });
}

// ------------------------------------------------------------------ résumé et puces de noms
const anneeEntiere = (c) => c.debut && c.fin && c.debut.slice(0, 4) === c.fin.slice(0, 4) && c.debut.endsWith("-01") && c.fin.endsWith("-12");
// filtres avancés actifs (les filtres principaux sont visibles dans le bandeau)
function nbFiltres() {
  const c = criteres, v = criteresVides();
  return ["evenement", "lieu", "visages", "type"].filter((k) => c[k] !== v[k]).length
    + (c.ac ? 1 : 0) + (c.quarantaine ? 1 : 0) + (c.auto !== v.auto ? 1 : 0)
    + ((c.debut || c.fin) && !anneeEntiere(c) ? 1 : 0);
}

// ------------------------------------------------------------------ bandeau des filtres principaux
// Année, puis une puce par catégorie (téléphones, WhatsApp, administratif, autres) : allumée = ses photos sont
// montrées, éteinte = retirées ; tout allumé par défaut. Taille des vignettes à la fin. Effet immédiat.
let anneesComptees = null;
function annees() {
  if (anneesComptees?.photos === etat.photos) return anneesComptees.liste;
  const n = new Map();
  for (const p of etat.photos) if (!p.q && /^\d{4}/.test(p.dt)) n.set(p.dt.slice(0, 4), (n.get(p.dt.slice(0, 4)) || 0) + 1);
  anneesComptees = { photos: etat.photos, liste: [...n.entries()].sort((a, b) => b[0].localeCompare(a[0])) };
  return anneesComptees.liste;
}
// Une liste déroulante prend la largeur de sa plus longue option : on l'ajuste au texte affiché.
const mesureur = document.createElement("canvas").getContext("2d");
function ajusterLargeur(s) {
  requestAnimationFrame(() => {
    const st = getComputedStyle(s);
    mesureur.font = `${st.fontWeight} ${st.fontSize} ${st.fontFamily}`;
    const texte = s.options[s.selectedIndex]?.text || "";
    s.style.width = Math.ceil(mesureur.measureText(texte).width + 40) + "px";
  });
}
function selecteur(titre, valeur, options, rappel, attrs = {}) {
  const s = el("select", { class: "puce-filtre" + (valeur && valeur !== options[0][0] ? " actif" : ""), "aria-label": titre, ...attrs },
    ...options.map(([v, lib]) => el("option", { value: v, selected: v === valeur }, lib)));
  s.addEventListener("change", () => { ajusterLargeur(s); rappel(s.value); });
  ajusterLargeur(s);
  return s;
}
function majBandeau() {
  const c = criteres, R = etat.reglages;
  const optAnnees = [["", "Année"], ...annees().map(([a, n]) => [a, `${a} (${nf.format(n)})`])];
  let valAnnee = "";
  if (anneeEntiere(c)) valAnnee = c.debut.slice(0, 4);
  else if (c.debut || c.fin) { valAnnee = "perso"; optAnnees.splice(1, 0, ["perso", `${c.debut || "…"} → ${c.fin || "…"}`]); }
  const bascule = (k) => {
    const allumee = !c.exclus.includes(k);
    return el("button", { class: "puce-filtre bascule" + (allumee ? " allumee" : " eteinte"), "aria-pressed": String(allumee),
      title: (allumee ? "Montrées. Toucher pour retirer : " : "Retirées. Toucher pour montrer : ") + descriptionCategorie(k),
      onclick: () => { c.exclus = allumee ? [...c.exclus, k] : c.exclus.filter((s) => s !== k); rafraichir(); } }, libelleCategorie(k));
  };
  $("#bandeau").replaceChildren(
    selecteur("Année", valAnnee, optAnnees, (v) => {
      if (v === "perso") return;
      c.debut = v ? v + "-01" : ""; c.fin = v ? v + "-12" : ""; rafraichir();
    }),
    ...categories(R).map(bascule),
    (() => {   // réglage d'affichage, pas un filtre : jamais en surbrillance
      const s = selecteur("Taille des vignettes", taille, Object.entries(TAILLES).map(([k, t]) => [k, t.libelle + " vignettes"]), changerTaille);
      s.classList.remove("actif");
      s.classList.add("reglage");
      return s;
    })(),
  );
}

function majResume() {
  const d = deriver();
  const parts = [`${nf.format(liste.length)} ${liste.length > 1 ? "photos" : "photo"}`];
  const c = criteres;
  if (c.debut || c.fin) parts.push(`${c.debut || "…"} → ${c.fin || "…"}`);
  if (c.evenement) parts.push(c.evenement);
  if (c.lieu) parts.push(c.lieu.startsWith("p:") ? nomPays(c.lieu.slice(2)) : (d.lieux.get(c.lieu)?.nom || "lieu"));
  const exclues = categories(etat.reglages).filter((k) => c.exclus.includes(k));
  if (exclues.length) parts.push("sans " + exclues.map((k) => libelleCategorie(k, true)).join(", "));
  parts.push((c.ac ? "avec" : "sans") + " « " + (etat.reglages.libelle_ac || "Photos à part") + " »");
  if (c.type !== "tout") parts.push(c.type === "video" ? "vidéos" : "photos seules");
  if (c.visages !== "tout") parts.push(c.visages === "avec" ? "avec visages" : "sans visage");
  $("#resume").textContent = parts.join(" · ");
  const n = nbFiltres();
  $("#nb-filtres").hidden = !n;
  $("#nb-filtres").textContent = n;
}

// libellés des catégories du bandeau (court : sur la puce ; dans le résumé : en toutes lettres)
function libelleCategorie(k, resume = false) {
  if (k.startsWith("tel:")) return resume ? "téléphone " + de(k.slice(4)) : "Tél. " + k.slice(4);
  const L = { wa: "WhatsApp", admin: resume ? "administratif" : "Administratif", autres: resume ? "autres" : "Autres" };
  return L[k] || k;
}
function descriptionCategorie(k) {
  if (k.startsWith("tel:")) return "photos prises avec le téléphone " + de(k.slice(4)) + ".";
  if (k === "wa") return "photos reçues ou envoyées par WhatsApp.";
  if (k === "admin") return etat.docs.size ? "documents, papiers et captures d'écran."
    : "captures d'écran (le classement des documents n'est pas encore disponible).";
  return "photos qui ne relèvent d'aucune autre puce (autres appareils, appareils photo, scans…).";
}

function majPuces() {
  const zone = $("#puces");
  const z = criteres.zone;
  zone.replaceChildren(...criteres.noms.map((n) => el("span", { class: "puce" }, court(n),
    el("button", { "aria-label": "Retirer " + n, onclick: () => { criteres.noms = criteres.noms.filter((x) => x !== n); rafraichir(); } }, "✕"))),
    ...(z ? [el("span", { class: "puce puce-zone", title: "Photos du groupe touché sur la carte" }, "Carte : " + z.nom,
      el("button", { "aria-label": "Retirer la zone de la carte", onclick: () => { criteres.zone = null; rafraichir(); } }, "✕"))] : []));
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
  const libAc = etat.reglages.libelle_ac || "Photos à part";
  $("#contenu-filtres").replaceChildren(
    el("p", { class: "petit" }, "Chaque choix s'applique tout de suite. L'année, les téléphones, WhatsApp, l'administratif, les autres photos "
      + "et la taille des vignettes sont dans le bandeau, sous la recherche : une puce allumée montre ses photos, éteinte les retire."),
    groupe(libAc, el("label", {}, el("input", { type: "checkbox", id: "f-ac", checked: c.ac }), `Inclure les « ${libAc} »`),
      el("p", { class: "petit" }, (etat.reglages.description_ac || "") + " Exclues par défaut.")),
    groupe("Période précise", el("div", { class: "ligne-champs" }, el("label", {}, "du ", mois("f-debut", c.debut)), el("label", {}, "au ", mois("f-fin", c.fin)))),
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
  $("#compte-filtres").textContent = `${nf.format(liste.length)} ${liste.length > 1 ? "photos" : "photo"}`;
}
function lireFiltres() {
  const v = (s) => document.querySelector(s)?.value ?? "";
  const r = (n) => document.querySelector(`input[name="${n}"]:checked`)?.value;
  criteres.debut = v("#f-debut"); criteres.fin = v("#f-fin");
  criteres.visages = r("f-vis"); criteres.type = r("f-type");
  if (criteres.auto !== r("f-auto")) comptes = null;
  criteres.auto = r("f-auto");
  criteres.ac = !!$("#f-ac")?.checked;   // les puces du bandeau (catégories) ne sont pas dans le panneau : inchangées
  criteres.evenement = v("#f-ev"); criteres.lieu = v("#f-lieu");
  criteres.quarantaine = $("#f-quar").checked;
}
// effet immédiat : chaque changement dans le panneau filtre la grille, le panneau reste ouvert
$("#contenu-filtres").addEventListener("change", () => { lireFiltres(); rafraichirBientot(); });
$("#btn-filtres").addEventListener("click", ouvrirFiltres);
$("#btn-fermer-filtres").addEventListener("click", retour);
$("#btn-appliquer").addEventListener("click", () => { retour(); basculerOnglet("photos"); });
$("#btn-effacer-filtres").addEventListener("click", () => {
  const noms = criteres.noms;
  criteres = { ...criteresVides(), noms };
  comptes = null;
  rafraichir();
  ouvrirFiltres();
});

// ------------------------------------------------------------------ menu
$("#btn-menu").addEventListener("click", () => { majInfosMenu(); $("#reglage-analyse").value = reglageAnalyse(); $("#menu").hidden = !$("#menu").hidden; });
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
  $("#vue-confirmer").hidden = o !== "confirmer";
  $("#vue-carte").hidden = o !== "carte";
  if (o === "personnes") vuePersonnes();
  if (o === "evenements") vueEvenements();
  if (o === "confirmer") ecranConfirmer.afficher();
  if (o !== "confirmer") { invalider(); rafraichir(true); majConfirmer(); }
  if (o === "photos") dessiner();
  if (o === "carte") afficherCarte(true);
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
  const vis = typeof p.c === "string" || p.c >= 0 ? etat.visages.get(p.c) || [] : [];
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
      : `Prise le ${p.date.replace("T", " à ")}${p.dsrc === "n" ? " (d'après le nom du fichier)" : ""}`) : "", p.app, pr.wa ? "WhatsApp" : null, pr.tel ? "téléphone " + de(pr.tel) : null, pr.ac ? etat.reglages.libelle_ac : null,
      pr.admin === "document" ? "document" : pr.admin === "capture" ? "capture d'écran" : null].filter(Boolean).join(" · ")),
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
// Ferme le panneau le plus haut (un seul à la fois) : envoi, visionneuse, filtres, puis mode sélection.
function fermerHaut() {
  if (envoi.ouvert()) { envoi.fermerEnvoi(); return true; }
  if (envoi.lotOuvert()) { envoi.fermerEnvoiLot(); return true; }
  if (!$("#visionneuse").hidden) { fermer(); return true; }
  if (!$("#filtres").hidden) { $("#filtres").hidden = true; return true; }
  if (modeSelection) { sortirSelection(); return true; }
  return false;
}
function retour() {
  if (history.state === "panneau") history.back();
  else fermerHaut();
}
window.addEventListener("popstate", fermerHaut);
$("#btn-fermer-vis").addEventListener("click", retour);
envoi.installer({ retour });
$("#btn-envoyer-vis").addEventListener("click", () => { if (courant >= 0) envoi.ouvrirEnvoi(liste[courant]); });
$("#btn-cadres").addEventListener("click", () => { cadres = !cadres; $("#vis-visages").hidden = !cadres; });
$("#vis-prec").addEventListener("click", () => courant > 0 && ouvrir(courant - 1));
$("#vis-suiv").addEventListener("click", () => courant < liste.length - 1 && ouvrir(courant + 1));
document.addEventListener("keydown", (e) => {
  if ($("#visionneuse").hidden) return;
  if (envoi.ouvert()) { if (e.key === "Escape") retour(); return; }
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
