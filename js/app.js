// Interface : grille par mois (défilement virtuel), recherche par nom, filtres, visionneuse, personnes, événements.
import * as auth from "./auth.js";
import { CONFIG } from "./config.js";
import { etat, charger, synchroniser, derniereSynchroInfo, telechargerBase, retirer, remettre, verification, lieuxPrets, chargerInfos } from "./donnees.js";
import { mettreALaCorbeille, restaurer } from "./suppression.js";
import { deriver, filtrer, criteresVides, categories, comptesPersonnes, comptesFiltres, nomsDe, invalider } from "./filtres.js";
import * as mini from "./miniatures.js";
import * as memoire from "./memoire-visages.js";
import * as rot from "./rotation.js";
import { graph, statsReseau as graphStats } from "./graph.js";
import * as cache from "./stockage.js";
import { attribution, libelle, nomPays } from "./lieux.js";
import * as envoi from "./ecran-envoi.js";
import * as J from "./journal.js";
import * as R from "./reconnaissance.js";
import * as ecranConfirmer from "./ecran-confirmer.js";
import * as carteVue from "./carte.js";
import { apresConstruction } from "./donnees.js";
import * as idees from "./idees.js";
import * as albums from "./ecran-albums.js";
import * as doublons from "./ecran-doublons.js";
import * as video from "./video.js";
import * as nommer from "./ecran-nommer.js";
import * as zoom from "./zoom.js";
import { noter, VERSION_APPLI, arreter as arreterActivite } from "./activite.js";
import { precharger, nombreDevant, prete, TAILLE_VISIONNEUSE } from "./prechargement.js";
import { idsDePlage } from "./plage.js";
import * as papiers from "./papiers.js";
import * as musique from "./musique.js";
import * as N from "./noms.js";
import * as fiche from "./ecran-personne.js";
import * as P from "./propositions.js";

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
// date tirée d'un nom (« 2006 », « 2006-08 », « 2006-08-21 ») en toutes lettres, à sa précision
const MOIS_FR = ["janvier", "février", "mars", "avril", "mai", "juin", "juillet", "août", "septembre", "octobre", "novembre", "décembre"];
const dateNom = (d) => (d.length === 4 ? d : d.length === 7 ? `${MOIS_FR[+d.slice(5, 7) - 1]} ${d.slice(0, 4)}` : `le ${+d.slice(8, 10)} ${MOIS_FR[+d.slice(5, 7) - 1]} ${d.slice(0, 4)}`);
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
  noter("erreur", `${titre} : ${msg}`);
}
$("#btn-reessayer").addEventListener("click", () => location.reload());
$("#btn-deconnexion-probleme").addEventListener("click", () => seDeconnecterTout());
function msgChargement(t) { $("#msg-chargement").textContent = t; }

// Nouvelle version du code : installée en arrière-plan par le service worker, puis proposée (message et menu) ;
// « Mettre à jour » l'active et recharge la page. Jamais de changement de version au milieu d'un chargement.
let regSW = null;
function surveillerMisesAJour() {
  if (!("serviceWorker" in navigator)) return;
  const avaitControleur = !!navigator.serviceWorker.controller;   // premier passage : rien à recharger
  // Mise à jour toute seule (question du 2026-11-30 : avant, il fallait toucher « Mettre à jour », et une
  // application restée ouverte ne cherchait jamais de nouvelle version) :
  //  - nouvelle version déjà prête à l'ouverture : appliquée tout de suite (rechargement dans la première seconde) ;
  //  - recherche d'une nouvelle version au retour dans l'application (toutes les 10 min au plus) et toutes les 30 min ;
  //  - version arrivée pendant l'usage : appliquée dès que l'application passe en arrière-plan, si rien n'est en
  //    cours (nommer, sélection, envoi, coupe) ; le bouton « Mettre à jour » reste proposé.
  const debut = Date.now();
  let derniereRecherche = Date.now();
  const rechercher = () => { if (Date.now() - derniereRecherche > 10 * 60000) { derniereRecherche = Date.now(); regSW?.update().catch(() => {}); } };
  navigator.serviceWorker.register("sw.js").then((reg) => {
    regSW = reg;
    const proposer = () => {
      if (!reg.waiting || !navigator.serviceWorker.controller) return;
      if (Date.now() - debut < 4000) { activerMiseAJour(); return; }   // à l'ouverture : sans rien demander
      message("Une nouvelle version de l'application est prête.", "Mettre à jour", activerMiseAJour, 600000);
    };
    proposer();
    reg.addEventListener("updatefound", () => {
      const w = reg.installing;
      w?.addEventListener("statechange", () => { if (w.state === "installed") proposer(); });
    });
  }).catch(() => {});
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") { rechercher(); return; }
    validerTour();   // rotation affichée mais pas encore enregistrée : enregistrée avant de partir (audit S1)
    if (regSW?.waiting && navigator.serviceWorker.controller && !occupeMaj()) activerMiseAJour();
    else if (rechargeAttendue && !occupeMaj()) recharger();
  });
  setInterval(() => {
    if (document.visibilityState === "visible") rechercher();
  }, 30 * 60000);
  // nouvelle version activée par un autre onglet : rechargée seulement quand rien n'est en cours (audit S1)
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (!avaitControleur) return;
    if (occupeMaj()) { rechargeAttendue = true; attendreLibre(); } else recharger();
  });
}
let recharge = false, rechargeAttendue = false, attenteLibre = null;
function recharger() { if (!recharge) { recharge = true; location.reload(); } }
function attendreLibre() {
  if (attenteLibre) return;
  attenteLibre = setInterval(() => {
    if (!occupeMaj() && document.visibilityState === "hidden") { clearInterval(attenteLibre); attenteLibre = null; recharger(); }
  }, 5000);
}
// Écritures ou saisies en cours : la page n'est jamais rechargée pour une mise à jour pendant ce temps (audit S1 du
// 2026-12-02 : une rotation, une mise de côté de doublons ou l'écriture du journal auraient été coupées).
function occupeMaj() {
  return $("#nommer").open || modeSelection || envoi.ouvert() || envoi.lotOuvert() || !$("#coupe").hidden
    || !!tourEnAttente || rotationsEnCours.size > 0 || J.aEnregistrer() || J.enCours() || doublons.occupe() || operationEnCours;
}
function activerMiseAJour(essai = 0) {
  // journal à écrire : écrit d'abord, la mise à jour suit (la page rechargée l'aurait coupé) ; s'il ne peut pas être
  // écrit (hors ligne), la mise à jour attend une prochaine fois
  if (J.aEnregistrer() || J.enCours()) {
    if (essai < 3) J.enregistrer({ maintenant: true }).catch(() => {}).finally(() => setTimeout(() => activerMiseAJour(essai + 1), 500));
    return;
  }
  regSW?.waiting?.postMessage({ type: "activer" });
}
// Hors ligne : on le dit (l'application continue avec sa copie locale) ; au retour du réseau, synchronisation.
window.addEventListener("offline", () => { if (!$("#appli").hidden) message("Hors ligne : les photos déjà chargées restent visibles, les nouvelles attendront le réseau."); });
// retour du réseau : synchronisation, idées et changements d'albums restés sur l'appareil (audit I7, M2)
window.addEventListener("online", () => { if (!$("#appli").hidden) { synchroniserDiscret(); idees.reprendre(); albums.rafraichir(); } });

// ------------------------------------------------------------------ démarrage
async function demarrer() {
  if (window.top !== window.self) { document.body.replaceChildren(); return; }   // jamais affichée dans le cadre d'un autre site
  // retour de Microsoft pour la page d'analyse seule (appli Android, 2026-12-04) : connexion terminée ici (adresse de
  // retour inscrite), puis retour à cette page, sans rien afficher
  let apresConnexion = null;
  try { apresConnexion = sessionStorage.getItem("pf.apresConnexion"); } catch { /* rien */ }
  const retour = new URLSearchParams(location.search);
  if (apresConnexion === "analyse" && (retour.has("code") || retour.has("error"))) {
    let r = "ok";
    try { await auth.terminerConnexion(); } catch (e) { console.warn("connexion", e); r = "erreur"; }
    location.replace("analyse.html?connexion=" + r);
    return;
  }
  surveillerMisesAJour();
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
    var nomsPrets = N.charger().then(() => true, (e) => { console.warn("noms.json", e); return false; });   // renommages, en même temps
    await charger(msgChargement);
  } catch (e) { probleme(e); return; }
  montrer("#appli");
  rafraichir();
  // page rechargée : retour à l'onglet où l'on était (« À confirmer » une fois les journaux lus)
  let ongletAvant = null;
  try { ongletAvant = sessionStorage.getItem("pf.onglet"); } catch { /* rien */ }
  if (ongletAvant && ongletAvant !== "photos" && ongletAvant !== "confirmer") ouvrirOnglet(ongletAvant);
  mesureAffichage = performance.now();
  mesurerGrille();
  nomsPrets.then((ok) => { if (ok && N.appliquer()) { comptes = null; donneesChangees(); rafraichirFond(); } });
  // après le premier écran (2026-12-01) : préchargement des vignettes, noms proposés recalculés (gros fichier),
  // journaux de reconnaissance et analyse ; avant, tout partait en même temps que l'affichage de la grille
  premierEcran.then(() => mini.autoriserFond());
  // noms proposés recalculés (propositions.js), partagés entre appareils
  premierEcran.then(() => P.charger()).then(() => { if (P.nombre()) { J.appliquer(); donneesChangees(); rafraichirFond(); } }).catch((e) => console.warn("propositions", e));
  // journal d'activité : ouverture, et nouvelle version du code si elle a changé depuis la dernière ouverture
  let versionVue = null;
  try { versionVue = localStorage.getItem("pf.versionVue"); localStorage.setItem("pf.versionVue", VERSION_APPLI); } catch { /* rien */ }
  if (versionVue && versionVue !== VERSION_APPLI) noter("version", `Nouvelle version du code : ${VERSION_APPLI} (avant : ${versionVue})`);
  // notée après 6 s : une page aussitôt rechargée par la mise à jour automatique n'est plus comptée deux fois
  setTimeout(() => noter("ouverture", `Application ouverte : ${nf.format(etat.photos.length)} fichiers, données ${etat.version}, analyse « ${reglageAnalyse()} »`), 6000);
  // démarrage sur la copie locale (2026-11-30) : nouvelle base, classement et réglages vérifiés ensuite, puis la
  // synchronisation (elle attend toujours la fin de cette vérification, voir uneSynchro)
  verification.then((change) => { if (change) { donneesChangees(); rafraichirFond(); majInfosMenu(); } });
  lieuxPrets.then(() => { donneesChangees(); rafraichirFond(); });
  // date et lieu tirés des noms des dossiers et des fichiers (2026-12-02) : après le premier écran
  premierEcran.then(() => chargerInfos()).then((ok) => { if (ok) { donneesChangees(); rafraichirFond(); } }).catch((e) => console.warn("infos des noms", e));
  synchroniserDiscret();
  albums.charger().catch((e) => console.warn("albums", e));   // paniers d'album (fichier partagé dans OneDrive)
  idees.reprendre();   // idée notée hors ligne lors d'une session précédente
  // reconnaissance des nouvelles photos : journaux des appareils, puis analyse de ce qui reste (jamais avant : des
  // photos déjà analysées par un autre appareil seraient refaites)
  // (avec les seuils de « nommé d'office » par personne, seuils/auto.json, 2026-12-08 ; sans eux : seuil commun)
  premierEcran.then(() => Promise.all([J.charger(), J.chargerSeuils()])).then(async () => {
    journauxLus = true;
    J.appliquer(); donneesChangees(); rafraichirFond(); majConfirmer();
    if (ongletAvant === "confirmer" && ongletCourant === "photos" && $("#visionneuse").hidden) ouvrirOnglet("confirmer");
    echecsParPhoto = (await cache.lire("echecsAnalyse")) || {};
    analyseFond();
  }).catch((e) => console.warn("journaux de reconnaissance", e));
}

// ------------------------------------------------------------------ reconnaissance des nouvelles photos (étape 5)
apresConstruction.push(() => J.appliquer());
let analyseEnCours = false, journauxLus = false, arretAnalyse = false;
// Échecs d'analyse : rien n'est écrit au journal. Une photo en échec n'est plus retentée de la session ; après des
// échecs pendant ECHECS_MAX sessions (fichier abîmé, format illisible), elle est écartée et comptée « impossible ».
// Seules les coupures (réseau, surcharge de OneDrive) arrêtent toute l'analyse.
const ECHECS_MAX = 3;
const echouees = new Set();
let echecsParPhoto = {};   // id -> nombre de sessions en échec (IndexedDB « echecsAnalyse »)
const impossibles = () => Object.values(echecsParPhoto).filter((n) => n >= ECHECS_MAX).length;
const coupure = (e) => !navigator.onLine || ["TypeError", "TimeoutError", "AbortError"].includes(e?.name) || [0, 429, 503, 504].includes(e?.status);
const TELEPHONE = /Android|iPhone|iPad|Mobile/i.test(navigator.userAgent);
// Par défaut (depuis le 2026-11-29) : le PC analyse en Wi-Fi ; le téléphone seulement en Wi-Fi ET en charge (la nuit, en
// général), car le PC est souvent éteint et, avec « jamais », aucune photo récente n'était nommée. Le réglage choisi
// dans le menu est gardé sur l'appareil. Les résultats passent d'un appareil à l'autre par les journaux.
const ANALYSE_DEFAUT = TELEPHONE ? "wifi-charge" : "wifi";
const reglageAnalyse = () => { try { return localStorage.getItem("pf.analyse") || ANALYSE_DEFAUT; } catch { return ANALYSE_DEFAUT; } };
let batterie = null;
navigator.getBattery?.().then((b) => { batterie = b; b.addEventListener("chargingchange", () => analyseFond()); }).catch(() => {});
navigator.connection?.addEventListener?.("change", () => analyseFond());
// Conditions, revérifiées avant chaque photo : "" si l'analyse peut continuer, sinon la raison de la pause.
function conditionsAnalyse() {
  const r = reglageAnalyse();
  if (r === "jamais") return "Analyse des nouvelles photos désactivée sur cet appareil.";
  if (!navigator.onLine) return "Analyse en pause : pas de connexion.";
  // sur téléphone, une information inconnue (navigateur sans ces interfaces) vaut « pas de Wi-Fi » / « pas en
  // charge » : jamais 175 Mo de modèles en données mobiles par erreur (audit M12)
  const type = navigator.connection?.type;
  if ((r === "wifi" || r === "wifi-charge") && (type === "cellular" || (TELEPHONE && (!type || type === "unknown")))) return "Analyse en pause : en attente du Wi-Fi.";
  if (r === "wifi-charge" && (batterie ? !batterie.charging : TELEPHONE)) return "Analyse en pause : en attente de la mise en charge.";
  return "";
}
function majConfirmer() {
  const n = ecranConfirmer.nombre();
  $("#onglet-confirmer").hidden = !n && !$("#onglet-confirmer").classList.contains("actif");
  $("#nb-confirmer").textContent = n ? String(n) : "";
  majEtatReco();
}
function etatAnalyse(t) { $("#etat-analyse").textContent = t; texteAnalyse = t; majEtatReco(); }
// État de la reconnaissance, visible sous le résumé (et plus seulement dans le menu) : photos récentes pas encore
// analysées, analyse en cours, visages à confirmer (retour du 2026-11-29 : « aucune reconnaissance vue »).
let texteAnalyse = "", recoMasque = false, texteRecalcul = "";
function etatRecalcul(t) { texteRecalcul = t; majEtatReco(); }
function nonAnalysees() {
  return journauxLus ? etat.photos.filter((p) => !p.cat && p.ty === "i" && !p.q && !J.dejaAnalysee(p.id) && (echecsParPhoto[p.id] || 0) < ECHECS_MAX).length : 0;
}
// Au plus une mise à jour par seconde ; pendant l'analyse, seul le texte d'avancement change (pas de parcours des
// 100 000 photos à chaque étape, audit M13).
let minuterieReco = null, dernierReco = 0, confirmerEnCache = 0;
function majEtatReco() {
  const attente = 1000 - (Date.now() - dernierReco);
  if (attente > 0) { if (!minuterieReco) minuterieReco = setTimeout(() => { minuterieReco = null; majEtatReco(); }, attente); return; }
  dernierReco = Date.now();
  const zone = $("#etat-reco");
  if (!zone || recoMasque || !journauxLus) { if (zone) zone.hidden = true; return; }
  if (!analyseEnCours) confirmerEnCache = ecranConfirmer.nombre();
  const n = analyseEnCours ? 0 : nonAnalysees(), c = confirmerEnCache;
  const parts = [];
  // recalcul de la reconnaissance (toutes les photos, soirée) : avancement en photos, visible ici (2026-12-02)
  if (texteRecalcul) parts.push(texteRecalcul);
  if (analyseEnCours && texteAnalyse) parts.push(texteAnalyse.replace(/^Analyse des nouvelles photos/, "Analyse des visages"));
  else if (n) {
    const pause = conditionsAnalyse();
    parts.push(`Visages de ${pluriel(n, "photo récente", "photos récentes")} pas encore analysés`
      + (reglageAnalyse() === "jamais" ? " (faite par le PC ; possible ici : menu ⋮)" : pause ? ` (${pause.replace(/^Analyse en pause : /, "").replace(/\.$/, "")})` : ""));
  }
  if (c) parts.push(pluriel(c, "visage à confirmer", "visages à confirmer"));
  zone.hidden = !parts.length;
  if (!parts.length) return;
  zone.replaceChildren(parts.join(" · "),
    ...(c ? [el("button", { onclick: () => ouvrirOnglet("confirmer") }, "Voir")] : []),
    el("button", { "aria-label": "Masquer", title: "Masquer jusqu'à la prochaine ouverture", onclick: () => { recoMasque = true; zone.hidden = true; majFrise(); } }, "✕"));
}
function bilanEchecs() {
  const a = impossibles(), r = [...echouees].filter((id) => (echecsParPhoto[id] || 0) < ECHECS_MAX).length;
  return (r ? ` ; ${pluriel(r, "photo à réessayer plus tard", "photos à réessayer plus tard")}` : "")
    + (a ? ` ; ${pluriel(a, "photo impossible à analyser", "photos impossibles à analyser")} (fichier illisible)` : "");
}
async function noterEchec(p) {   // une fois par session et par photo
  if (echouees.has(p.id)) return;
  echouees.add(p.id);
  echecsParPhoto[p.id] = (echecsParPhoto[p.id] || 0) + 1;
  await cache.ecrire("echecsAnalyse", echecsParPhoto);
}
// Deux onglets du même appareil n'analysent jamais en même temps (journal d'activité du 2026-11-29 : deux onglets
// rechargés ensemble par une mise à jour analysaient les mêmes 23 photos). Verrou du navigateur : le second onglet
// attend, relit les journaux quand le premier a fini, et ne fait que ce qui reste.
const VERROU_ANALYSE = "pf-analyse-visages";
let attenteVerrou = false;
async function analyseFond() {
  if (analyseEnCours || attenteVerrou || !journauxLus || arretAnalyse) return;
  // jamais avant que le premier écran de la grille soit affiché (2026-12-01 : en Wi-Fi et en charge, l'analyse lancée
  // au démarrage ralentissait tout le téléphone)
  if (!premierEcranFait) { premierEcran.then(() => setTimeout(analyseFond, 5000)); return; }
  if (!navigator.locks?.request) return analyseFondSeul();
  attenteVerrou = true;
  try {
    const libre = await navigator.locks.request(VERROU_ANALYSE, { ifAvailable: true }, async (v) => {
      if (!v) return false;
      attenteVerrou = false;
      await analyseFondSeul();
      return true;
    });
    if (libre) return;
    etatAnalyse("Analyse des visages en cours dans un autre onglet de cet appareil.");
    await navigator.locks.request(VERROU_ANALYSE, async () => {
      attenteVerrou = false;
      if (arretAnalyse) return;
      await J.charger().catch((e) => console.warn("journaux de reconnaissance", e));
      J.appliquer(); donneesChangees(); majConfirmer();
      await analyseFondSeul();
    });
  } finally { attenteVerrou = false; }
}
async function analyseFondSeul() {
  if (analyseEnCours || !journauxLus || arretAnalyse) return;
  const pause = conditionsAnalyse();
  if (pause) { etatAnalyse(pause); return; }
  const aFaire = etat.photos.filter((p) => !p.cat && p.ty === "i" && !p.q && !J.dejaAnalysee(p.id) && !echouees.has(p.id)
    && (echecsParPhoto[p.id] || 0) < ECHECS_MAX);
  // visages encadrés à la main dont l'empreinte reste à calculer (apprentissage) : ils lancent aussi le travail
  const ajoutsEnAttente = J.ajoutsSansEmpreinte().length;
  if (!aFaire.length && !ajoutsEnAttente) { etatAnalyse(bilanEchecs().replace(/^ ; /, "")); return; }
  analyseEnCours = true;
  if (aFaire.length) noter("analyse", `Analyse des visages lancée : ${pluriel(aFaire.length, "photo", "photos")} à analyser (réglage « ${reglageAnalyse()} »)`);
  let n = 0, coupuresSuite = 0, dernier = Date.now(), fin = "";
  const publier = async () => {   // journal dans OneDrive, puis affichage (différé si une photo est ouverte)
    await J.enregistrer().catch((e) => console.warn("journal", e));
    dernier = Date.now();
    J.appliquer(); donneesChangees(); majConfirmer(); rafraichirFond();
  };
  try {
    if (!R.pret()) await R.preparer((t) => etatAnalyse(t ? "Préparation de la reconnaissance — " + t : ""));
    // apprentissage : empreintes des visages ajoutés, puis références refaites si des noms ont changé depuis
    await completerAjouts((i, t) => etatAnalyse(`Analyse des nouvelles photos : apprentissage des visages encadrés à la main, ${i} / ${t}`));
    etatAnalyse("Analyse des nouvelles photos : prise en compte des derniers noms donnés…");
    if (await R.majReferences().catch((e) => { console.warn("références", e); return false; })) noter("analyse", "Reconnaissance mise à jour avec les derniers noms donnés");
    for (const p of aFaire) {
      if (arretAnalyse) break;
      fin = conditionsAnalyse();
      if (fin) break;
      if (J.dejaAnalysee(p.id)) continue;   // faite entre-temps par un autre appareil (journaux relus en cours de route)
      // vidéo en lecture : l'analyse attend (processeur et réseau pour la vidéo, 2026-12-04)
      while (video.enLecture() && !arretAnalyse) await new Promise((r) => setTimeout(r, 1000));
      etatAnalyse(`Analyse des nouvelles photos : ${nf.format(n + 1)} / ${nf.format(aFaire.length)} photos`);
      try {
        J.ajouterAnalyse(p.id, await R.analyser(p));   // aucun visage trouvé = analyse valide, enregistrée
        n++; coupuresSuite = 0;
        if (echecsParPhoto[p.id]) { delete echecsParPhoto[p.id]; await cache.ecrire("echecsAnalyse", echecsParPhoto); }
      } catch (e) {
        // échec : rien n'est écrit au journal ; coupure : arrêt après 3 de suite ; autre erreur : on passe à la suivante
        console.warn("analyse", p.nom, e);
        if (coupure(e)) {   // pas comptée contre la photo : elle sera retentée au retour du réseau
          if (++coupuresSuite >= 3) { fin = `Analyse interrompue (${messageErreur(e)}).`; break; }
        } else await noterEchec(p);
        continue;
      }
      // journal enregistré toutes les 50 photos ou toutes les 2 minutes ; journaux des autres appareils relus aussi
      if (n % 50 === 0 || Date.now() - dernier > 120000) {
        await publier();
        if (n % 50 === 0) await J.charger({ autresSeulement: true }).catch(() => {});
      }
    }
  } catch (e) {
    console.warn("reconnaissance", e);
    fin = "Reconnaissance indisponible : " + messageErreur(e) + ".";
  } finally {
    try { if (J.aEnregistrer() && !arretAnalyse) await publier(); }
    catch (e) { console.warn("journal", e); }
    finally { analyseEnCours = false; }
  }
  etatAnalyse(fin ? fin + bilanEchecs() : `${pluriel(n, "nouvelle photo analysée", "nouvelles photos analysées")}${bilanEchecs()}.`);
  if (aFaire.length || fin) noter(fin && /indisponible|interrompue/.test(fin) ? "erreur" : "analyse",
    `Analyse des visages terminée : ${pluriel(n, "photo analysée", "photos analysées")}${fin ? " ; " + fin : ""}${bilanEchecs()}`);
}
// Empreinte des visages encadrés à la main (apprentissage) : calculée dès que les modèles sont chargés ; null si aucun
// visage n'a pu être lu dans le cadre (il garde son nom, mais n'aide pas la reconnaissance).
let completionEnCours = false;
async function completerAjouts(progres = () => {}) {
  if (!R.pret() || completionEnCours) return;
  completionEnCours = true;
  let n = 0;
  try {
    const liste = J.ajoutsSansEmpreinte();
    for (const [i, a] of liste.entries()) {
      progres(i + 1, liste.length);
      const p = etat.parId.get(a.photo);
      if (!p) continue;
      let e;
      try { e = await R.empreinteCadre(p, a.b); }
      catch (err) { if (coupure(err)) break; console.warn("empreinte d'un visage ajouté", err); e = null; }
      if (e === undefined) continue;
      J.completerEmpreinte(a.cle, e ? R.enBase64(e) : null);
      n++;
    }
    if (n) J.enregistrer().catch((err) => console.warn("journal", err));   // écriture regroupée : on n'attend pas
  } finally { completionEnCours = false; }
}
ecranConfirmer.installer({
  apres: () => { J.appliquer(); donneesChangees(); majConfirmer(); },
  // photo entière ouverte depuis « À confirmer » : la visionneuse s'ouvre par-dessus l'onglet, qui reste celui des
  // confirmations à la fermeture (retour du 2026-11-30 : on revenait à l'accueil) ; ‹ › passent aux autres
  // photos à confirmer
  ouvrirPhoto: (id) => {
    const ids = [...new Set(J.aConfirmer().map((it) => it.id))];
    const photos = ids.map((i) => etat.parId.get(i)).filter(Boolean);
    const k = photos.findIndex((p) => p.id === id);
    if (k < 0) { message("Cette photo n'est plus dans OneDrive."); return; }
    vliste = photos; visSource = "confirmer"; hautAvantPhoto = $("#vue-confirmer").scrollTop;
    ouvrir(k, 0, true);
  },
  // après chaque choix : « Annuler » (la décision annulée est elle-même enregistrée, plus récente)
  annoncer: (texte, annuler) => message(texte, "Annuler", annuler, 15000),
  confirmer,
});
// Avant une action longue (lot de suppression ou de restauration, préparation d'album, coupe vidéo, envoi groupé) : la
// session Microsoft doit être valable, sinon la redirection vers Microsoft couperait l'action (audit M5). Session
// expirée : on propose de se reconnecter, et rien n'est commencé.
async function sessionAvantAction() {
  try { if (await auth.sessionPrete()) return true; }
  catch (e) { message("Connexion à Microsoft impossible : " + messageErreur(e) + "."); return false; }
  if (await confirmer({ titre: "Reconnexion nécessaire", bouton: "Se reconnecter", danger: false,
    texte: "La session Microsoft a expiré (elle dure 24 heures). Reconnectez-vous, puis relancez l'opération : rien n'a été commencé." })) auth.seConnecter();
  return false;
}
// Boîte à idées, albums, lecteur vidéo, nommage : modules à part, qui reçoivent les outils de l'interface.
idees.installer({ message, messageErreur, retour });
albums.installer({ message, messageErreur, confirmer, retour, ouvrirDans, estOuvert: () => ongletCourant === "albums" });
albums.avantActionLongue(sessionAvantAction);
// Papiers et Musique (2026-11-29). estOuvert peut être appelé avant la déclaration de ongletCourant (plus bas) : protégé.
doublons.installer({ message, messageErreur, confirmer, journauxPrets: () => journauxLus,
  ouvrirPhotos: (photos, i) => { vliste = photos; visSource = "doublons"; ouvrir(i, 0, true); },
  apres: () => { J.appliquer(); donneesChangees(); rafraichirFond(); },
  synchroniser: () => synchroniserDiscret() });
const ongletEst = (o) => { try { return ongletCourant === o; } catch { return false; } };
papiers.installer({ message, messageErreur, estOuvert: () => ongletEst("papiers") });
musique.installer({ message, messageErreur, estOuvert: () => ongletEst("musique"), ouvrirOnglet: (o) => ouvrirOnglet(o) });
video.installer({ message, messageErreur, confirmer, synchroniser: () => synchroniserDiscret(), sessionPrete: sessionAvantAction });
nommer.installer({ message, confirmer, nomsFrequents: () => (comptes ||= comptesPersonnes(criteres.auto)).slice(0, 10).map(([n]) => n),
  apres: (info = {}) => { J.appliquer(); donneesChangees(); majConfirmer(); rafraichirFond();
    // soirée proposée seulement après un vrai nom (pas « Inconnu », « Pas un visage », un cadre retiré ni une annulation)
    // seulement en parcourant les photos (grille) : depuis « À confirmer », Personnes ou Doublons, on enchaîne des
    // validations, pas une soirée (retour du 2026-12-02 : la proposition revenait toutes les quelques photos)
    if (courantId && !$("#visionneuse").hidden && visSource === "grille" && info.nom && !info.nom.startsWith("__") && !info.annulation) photoModifiee = courantId; if (courantId) { const i = vliste.findIndex((p) => p.id === courantId); if (i >= 0) ouvrir(i, 0, true); } if (fiche.ouverte()) { comptes = null; fiche.rafraichir(); } completerAjouts().catch((e) => console.warn("apprentissage", e)); } });
$("#reglage-analyse").addEventListener("change", (e) => {
  try { localStorage.setItem("pf.analyse", e.target.value); } catch { /* rien */ }
  noter("reglage", `Analyse des nouvelles photos sur cet appareil : « ${e.target.value} »`);
  analyseFond();
});
// Nouvelles photos de OneDrive au plus vite (demande du 2026-11-30 : « je dois attendre assez longtemps pour voir les
// photos que je viens de prendre », comme Google Photos ou OneDrive) : avant, seulement à l'ouverture et au retour après
// 5 minutes. Maintenant :
//  - toutes les minutes tant que l'application est à l'écran (2 minutes en données mobiles) ; une demande sans
//    changement coûte une seule requête à OneDrive ;
//  - dès le retour au premier plan (après 20 s d'absence) ;
//  - en tirant la grille vers le bas quand elle est tout en haut (téléphone), ou par le menu ⋮.
// Les décisions des autres appareils (journaux) suivent au retour après 5 minutes, comme avant.
const SYNCHRO_WIFI = 60000, SYNCHRO_MOBILE = 120000, SYNCHRO_RETOUR = 20000;
let dernierRetour = Date.now(), derniereSynchro = 0;
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState !== "visible" || $("#appli").hidden) return;
  if (Date.now() - derniereSynchro > SYNCHRO_RETOUR) synchroniserDiscret();
  autresAppareils();
});
// Noms donnés sur les autres appareils, albums, idées : toutes les 5 minutes (au retour, ou pendant qu'on reste
// dans l'application : depuis le 2026-11-30, un nom donné sur un autre téléphone arrive sans fermer l'appli).
function autresAppareils() {
  if (Date.now() - dernierRetour < 5 * 60000) return;
  dernierRetour = Date.now();
  idees.reprendre();
  albums.rafraichir();
  J.charger({ autresSeulement: true }).then(() => { J.appliquer(); donneesChangees(); majConfirmer(); rafraichirFond(); }).catch(() => {});
}
mini.definirPause(() => video.enLecture());   // préchargement des vignettes en pause pendant une vidéo
setInterval(() => {
  if (document.visibilityState !== "visible" || $("#appli").hidden || !navigator.onLine || video.enLecture()) return;
  const pas = navigator.connection?.type === "cellular" || navigator.connection?.saveData ? SYNCHRO_MOBILE : SYNCHRO_WIFI;
  if (Date.now() - derniereSynchro >= pas - 1000) synchroniserDiscret();
  autresAppareils();
}, 15000);

// Une seule synchronisation à la fois ; une demande pendant qu'une autre tourne la relance juste après.
let synchroEnCours = null, synchroEncore = false, synchroSignaler = false, erreurSynchroNotee = 0;
function synchroniserDiscret(signaler = false) {
  synchroSignaler ||= signaler;
  if (synchroEnCours) { synchroEncore = true; return synchroEnCours; }
  synchroEnCours = (async () => {
    do { synchroEncore = false; const s = synchroSignaler; synchroSignaler = false; await uneSynchro(s); } while (synchroEncore);
  })().finally(() => { synchroEnCours = null; });
  return synchroEnCours;
}
async function uneSynchro(signaler) {
  derniereSynchro = Date.now();
  $("#resume").classList.add("synchro");
  await verification;   // jamais pendant le remplacement de la base (la synchronisation travaille sur la copie en cours)
  try {
    const n = await synchroniser();
    const { nouvelles, modifiees = [] } = derniereSynchroInfo();
    for (const id of modifiees) { mini.oublierPhoto(id); memoire.oublierPhoto(id).catch(() => {}); }   // photo tournée ou retouchée ailleurs : nouveaux aperçus (audit S3)
    if (n) {
      donneesChangees(); rafraichirFond(); analyseFond();
      noter("synchronisation", `${nf.format(n)} changement${n > 1 ? "s" : ""} reçu${n > 1 ? "s" : ""} de OneDrive` + (nouvelles ? ` (${nf.format(nouvelles)} nouvelle${nouvelles > 1 ? "s" : ""} photo${nouvelles > 1 ? "s" : ""} ou vidéo${nouvelles > 1 ? "s" : ""})` : ""));
    }
    if (nouvelles && !signaler) {
      message(`${nf.format(nouvelles)} nouvelle${nouvelles > 1 ? "s" : ""} photo${nouvelles > 1 ? "s" : ""} ou vidéo${nouvelles > 1 ? "s" : ""} reçue${nouvelles > 1 ? "s" : ""} de OneDrive.`,
        "Voir", () => { if (!$("#visionneuse").hidden) return; versPhotos(() => { conteneur.scrollTop = 0; dessiner(); }); });
    }
    if (signaler) message(nouvelles ? `${nf.format(nouvelles)} nouvelle${nouvelles > 1 ? "s" : ""} photo${nouvelles > 1 ? "s" : ""} ou vidéo${nouvelles > 1 ? "s" : ""}.`
      : n ? `${nf.format(n)} changement${n > 1 ? "s" : ""} reçu${n > 1 ? "s" : ""} de OneDrive.` : "Tout est à jour.");
  } catch (e) {
    console.warn("synchronisation", e);
    if (signaler) message("Synchronisation impossible : " + messageErreur(e) + ". Nouvel essai dans une minute.");
    // noté au plus une fois par demi-heure (la synchronisation est retentée chaque minute)
    if (navigator.onLine && Date.now() - erreurSynchroNotee > 30 * 60000) { erreurSynchroNotee = Date.now(); noter("erreur", "Synchronisation impossible : " + messageErreur(e)); }
  }
  $("#resume").classList.remove("synchro");
  majInfosMenu();
}

// Les données ont changé (synchronisation, journaux, suppression…) : propriétés calculées et comptes à refaire.
function donneesChangees() { invalider(); comptes = null; faceRef.clear(); }

// Rafraîchissement venu de l'arrière-plan (synchronisation, journaux, analyse) : différé tant que la visionneuse,
// la sélection ou un écran d'envoi sont ouverts, pour que la photo affichée ou choisie ne change jamais sous le doigt.
let rafraichirEnAttente = false;
const occupe = () => !$("#visionneuse").hidden || modeSelection || envoi.ouvert() || envoi.lotOuvert();
// Regroupé (2026-12-01) : au démarrage, noms, propositions, journaux, lieux et vérification arrivaient l'un après
// l'autre et faisaient chacun tout recalculer (100 000 photos) ; mesuré au téléphone : premier écran en 25 à 45 s.
// Les demandes rapprochées n'en font plus qu'une (0,4 s après la dernière).
let minuterieFond = null;
function rafraichirFond() {
  clearTimeout(minuterieFond);
  minuterieFond = setTimeout(() => {
    if (occupe()) { rafraichirEnAttente = true; return; }
    rafraichir(true);
  }, 400);
}
function reprendre() {
  if (rafraichirEnAttente && !occupe()) { rafraichirEnAttente = false; rafraichir(true); }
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
  const r = premierVisible(); miseEnPage(); viderRendu(); allerA(r); majFrise();
}

// Tirer la grille vers le bas, quand elle est tout en haut, pour aller chercher les nouvelles photos (téléphone,
// comme Google Photos ; 2026-11-30). Une pastille suit le doigt ; au-delà de 70 px, le relâcher synchronise.
{
  const pastille = el("div", { id: "tirer", "aria-hidden": "true" }, "↓");
  conteneur.append(pastille);
  let y0 = null, dy = 0;
  conteneur.addEventListener("touchstart", (e) => {
    y0 = conteneur.scrollTop <= 0 && e.touches.length === 1 && !modeSelection ? e.touches[0].clientY : null; dy = 0;
  }, { passive: true });
  conteneur.addEventListener("touchmove", (e) => {
    if (y0 === null) return;
    dy = e.touches[0].clientY - y0;
    if (dy <= 0 || conteneur.scrollTop > 0) { pastille.classList.remove("visible"); return; }
    pastille.classList.add("visible");
    pastille.classList.toggle("pret", dy > 70);
    pastille.textContent = dy > 70 ? "↻" : "↓";
    pastille.style.transform = `translate(-50%, ${Math.min(dy, 110) * 0.6}px)`;
  }, { passive: true });
  const fin = () => {
    if (y0 !== null && dy > 70 && conteneur.scrollTop <= 0) {
      pastille.classList.add("tourne");
      synchroniserDiscret(true).finally(() => { pastille.classList.remove("visible", "pret", "tourne"); pastille.style.transform = ""; });
    } else { pastille.classList.remove("visible", "pret"); pastille.style.transform = ""; }
    y0 = null; dy = 0;
  };
  conteneur.addEventListener("touchend", fin, { passive: true });
  conteneur.addEventListener("touchcancel", fin, { passive: true });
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
  hauteurGrille = y;
}

// ------------------------------------------------------------------ frise chronologique (demande du 2026-11-29)
// Sur le bord droit de la grille : les années, à la hauteur de leur premier mois ; un curseur suit le défilement ;
// le faire glisser (ou toucher la frise) amène à la date, avec une bulle « mois année ». Au téléphone, elle ne capte
// les touchers que pendant le défilement et un peu après (sinon elle gênerait les vignettes de droite).
let hauteurGrille = 0;
const frise = $("#frise"), friseCurseur = $("#frise-curseur"), friseBulle = $("#frise-bulle");
const MARGE_FRISE = 14;
const friseUtile = () => ongletCourant === "photos" && liste.length > 0 && hauteurGrille > conteneur.clientHeight * 3;
function majFrise() {
  const actif = friseUtile();
  frise.hidden = !actif;
  conteneur.classList.toggle("avec-frise", actif);
  if (!actif) return;
  const r = conteneur.getBoundingClientRect(), ra = $("#appli").getBoundingClientRect();
  frise.style.top = r.top - ra.top + "px";
  frise.style.height = r.height + "px";
  const h = r.height - 2 * MARGE_FRISE, course = Math.max(1, hauteurGrille - conteneur.clientHeight);
  const etiquettes = [];
  let derniere = null, yPrec = -99;
  for (const L of lignes) {
    if (!L.titre) continue;
    const an = /\d{4}$/.test(L.titre) ? L.titre.slice(-4) : "?";
    if (an === derniere) continue;
    derniere = an;
    const y = MARGE_FRISE + Math.min(1, L.y / course) * h;
    if (y - yPrec < 15) continue;   // années trop serrées : on n'écrit que celles qui tiennent
    yPrec = y;
    const e = el("span", {}, an === "?" ? "?" : an);
    e.style.top = y + "px";
    etiquettes.push(e);
  }
  $("#frise-annees").replaceChildren(...etiquettes);
  majCurseurFrise();
}
function majCurseurFrise() {
  if (frise.hidden) return;
  const h = conteneur.clientHeight - 2 * MARGE_FRISE, course = Math.max(1, hauteurGrille - conteneur.clientHeight);
  const y = MARGE_FRISE + Math.min(1, conteneur.scrollTop / course) * h;
  friseCurseur.style.top = y + "px";
  friseBulle.style.top = y + "px";
}
// mois de la première ligne visible (titre de mois le plus proche au-dessus)
function moisVisible() {
  const haut = conteneur.scrollTop;
  let a = 0, b = lignes.length;
  while (a < b) { const m = (a + b) >> 1; if (lignes[m].y + lignes[m].h <= haut) a = m + 1; else b = m; }
  for (let k = Math.min(a, lignes.length - 1); k >= 0; k--) if (lignes[k].titre) return lignes[k].titre;
  return "";
}
let minuterieFrise = null;
function montrerFrise() {
  frise.classList.add("visible");
  clearTimeout(minuterieFrise);
  minuterieFrise = setTimeout(() => { if (!frise.classList.contains("glisse")) frise.classList.remove("visible"); }, 1500);
}
function allerFrise(clientY) {
  const r = frise.getBoundingClientRect();
  const f = Math.min(1, Math.max(0, (clientY - r.top - MARGE_FRISE) / (r.height - 2 * MARGE_FRISE)));
  conteneur.scrollTop = f * Math.max(0, hauteurGrille - conteneur.clientHeight);
  dessiner();
  majCurseurFrise();
  friseBulle.textContent = moisVisible();
  friseBulle.hidden = false;
}
frise.addEventListener("pointerdown", (e) => {
  e.preventDefault();
  frise.setPointerCapture(e.pointerId);
  frise.classList.add("glisse", "visible");
  allerFrise(e.clientY);
});
frise.addEventListener("pointermove", (e) => { if (frise.classList.contains("glisse")) allerFrise(e.clientY); });
const finGlisse = () => { frise.classList.remove("glisse"); setTimeout(() => { friseBulle.hidden = true; }, 700); montrerFrise(); };
frise.addEventListener("pointerup", finGlisse);
frise.addEventListener("pointercancel", finGlisse);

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
  // préchargement (demande du 2026-11-29) : sous l'endroit regardé, puis depuis le haut (plus récentes d'abord)
  let premiere = a;
  while (premiere < lignes.length && lignes[premiere].titre) premiere++;
  mini.prechargerGrille(liste, premiere < lignes.length ? lignes[premiere].debut : 0);
}

// Vignette de la grille. Échec de la demande (réseau du téléphone, OneDrive surchargé) : nouvel essai après 3, 6 puis
// 9 s tant que la vignette est affichée ; avant le 2026-11-29 elle restait vide, comme une photo sans aperçu.
// Pas encore d'aperçu chez OneDrive (photo qui vient d'arriver, 2026-11-30) : nouvel essai après 10, 30 puis 90 s.
// L'image elle-même peut aussi échouer chez OneDrive (mesuré le 2026-11-30 : 2 à 14 sur 40 lors de certains essais,
// 0 sur 30 à d'autres) ; une image de fond ne signale rien : on la charge d'abord, et en cas d'échec on redemande une
// nouvelle adresse.
function vignetteDe(c, id, essai = 0) {
  mini.demander(id, (u) => {
    if (u) {
      const i = new Image();
      i.referrerPolicy = "no-referrer";
      i.onload = () => { mini.noterChargee(u); c.style.backgroundImage = `url("${u}")`; c.classList.remove("sans"); };
      i.onerror = () => {
        mini.oublier(id);
        // 1er échec : sans attendre (souvent une adresse gardée d'une ouverture précédente et périmée)
        if (essai >= 3) c.classList.add("sans");
        else setTimeout(() => { if (c.isConnected) vignetteDe(c, id, essai + 1); }, essai ? 2000 * essai : 0);
      };
      i.src = u;
      return;
    }
    if (essai >= 3) { c.classList.add("sans"); return; }
    if (u === "") c.classList.add("sans");
    setTimeout(() => { if (c.isConnected) vignetteDe(c, id, essai + 1); }, u === "" ? 10000 * 3 ** essai : 3000 * (essai + 1));
  });
}

function ligneElement(L) {
  const e = el("div", { class: "ligne" });
  for (let i = L.debut; i < L.fin; i++) {
    const p = liste[i];
    const c = el("button", { class: "vignette" + (p.ty === "v" ? " video" : "") + (selection.has(p.id) ? " choisie" : ""),
      style: `width:${cote}px;height:${cote}px`, "aria-label": p.nom, "data-id": p.id });
    const coche = el("span", { class: "coche", "aria-hidden": "true" });
    // case à cocher (souris) ; Maj + clic : toute la plage depuis la dernière photo choisie (demande du 2026-11-29)
    coche.addEventListener("click", (ev) => { ev.stopPropagation(); if (ev.shiftKey) choisirPlage(p.id); else basculerChoix(p.id); });
    c.append(coche);
    c.addEventListener("click", (ev) => {
      if (appuiLongFait) { appuiLongFait = false; return; }
      if (ev.shiftKey && (modeSelection || dernierChoix)) { ev.preventDefault(); choisirPlage(p.id); return; }
      if (modeSelection) basculerChoix(p.id); else ouvrir(i);
    });
    // appui long (téléphone) : entre en sélection, puis le doigt qui glisse choisit les photos survolées ; en
    // sélection, un appui long sur une autre photo choisit toute la plage depuis la dernière photo touchée
    c.addEventListener("pointerdown", (ev) => {
      if (ev.pointerType !== "touch") return;
      const x0 = ev.clientX, y0 = ev.clientY;
      const t = setTimeout(() => {
        appuiLongFait = true; navigator.vibrate?.(25);
        if (modeSelection && dernierChoix && dernierChoix !== p.id) choisirPlage(p.id);
        else { basculerChoix(p.id); if (selection.has(p.id)) commencerGlisse(p.id, x0, y0); }
      }, 500);
      const annuler = () => { clearTimeout(t); c.removeEventListener("pointerup", annuler); c.removeEventListener("pointercancel", annuler); c.removeEventListener("pointermove", bouge); };
      const bouge = (m) => { if (Math.hypot(m.clientX - x0, m.clientY - y0) > 10) annuler(); };
      c.addEventListener("pointerup", annuler);
      c.addEventListener("pointercancel", annuler);
      c.addEventListener("pointermove", bouge);
    });
    c.addEventListener("contextmenu", (ev) => { if (modeSelection || appuiLongFait) ev.preventDefault(); });
    const deja = mini.connue(p.id);
    if (deja && mini.chargee(deja)) c.style.backgroundImage = `url("${deja}")`;
    else vignetteDe(c, p.id);
    e.append(c);
  }
  return e;
}

// ------------------------------------------------------------------ sélection (cases à cocher, appui long)
const selection = new Set();
let modeSelection = false, appuiLongFait = false, dernierChoix = null;   // dernierChoix : départ d'une plage
function basculerChoix(id) {
  if (selection.has(id)) selection.delete(id); else selection.add(id);
  dernierChoix = id;
  if (selection.size && !modeSelection) entrerSelection();
  majSelection();
}
// Plage (demande du 2026-11-29) : toutes les photos VISIBLES (filtres actifs) entre la dernière photo choisie et
// celle-ci, ajoutées à la sélection.
function choisirPlage(id) {
  const ids = idsDePlage(liste, dernierChoix, id);
  if (!ids) { basculerChoix(id); return; }
  const avant = selection.size;
  for (const x of ids) selection.add(x);
  dernierChoix = id;
  if (!modeSelection) entrerSelection();
  majSelection();
  message(`${pluriel(selection.size - avant, "photo ajoutée", "photos ajoutées")} (plage de ${nf.format(ids.length)}).`, null, null, 2500);
}

// Glisser après l'appui long (téléphone) : les photos entre la première et celle sous le doigt sont choisies ; près du
// haut ou du bas de la grille, elle défile toute seule. Le défilement normal est bloqué pendant ce geste.
let glisse = null;
function commencerGlisse(id, x, y) {
  glisse = { debut: liste.findIndex((p) => p.id === id), base: new Set(selection), x, y, vitesse: 0, boucle: null };
  if (glisse.debut < 0) { glisse = null; return; }
}
function majGlisse() {
  if (!glisse) return;
  const cible = document.elementFromPoint(glisse.x, glisse.y)?.closest(".vignette");
  const i = cible ? liste.findIndex((p) => p.id === cible.dataset.id) : -1;
  if (i < 0) return;
  selection.clear();
  for (const id of glisse.base) selection.add(id);
  for (let k = Math.min(glisse.debut, i); k <= Math.max(glisse.debut, i); k++) selection.add(liste[k].id);
  dernierChoix = liste[i].id;
  majSelection();
}
function defilerGlisse() {
  if (!glisse) return;
  if (glisse.vitesse) { conteneur.scrollTop += glisse.vitesse; dessiner(); majGlisse(); }
  glisse.boucle = setTimeout(defilerGlisse, 16);   // ≈ 60 fois par seconde
}
conteneur.addEventListener("touchmove", (e) => {
  if (!glisse) return;
  e.preventDefault();   // la grille ne défile pas sous le doigt : c'est une sélection
  const t = e.touches[0], r = conteneur.getBoundingClientRect(), bord = 70;
  glisse.x = t.clientX; glisse.y = t.clientY;
  glisse.vitesse = t.clientY < r.top + bord ? -Math.ceil((r.top + bord - t.clientY) / 4)
    : t.clientY > r.bottom - bord ? Math.ceil((t.clientY - (r.bottom - bord)) / 4) : 0;
  if (!glisse.boucle) glisse.boucle = setTimeout(defilerGlisse, 16);
  majGlisse();
}, { passive: false });
// fin du geste : si le doigt a glissé, aucun « click » ne suit, l'indicateur d'appui long est donc remis à zéro ici
// (sinon le toucher suivant serait ignoré)
const finGlisseSelection = () => {
  if (!glisse) return;
  clearTimeout(glisse.boucle); glisse = null;
  setTimeout(() => { appuiLongFait = false; }, 400);
};
conteneur.addEventListener("touchend", finGlisseSelection);
conteneur.addEventListener("touchcancel", finGlisseSelection);
function entrerSelection() {
  modeSelection = true;
  history.pushState("panneau", "");
  document.body.classList.add("selection");
}
function sortirSelection() {
  modeSelection = false;
  selection.clear();
  dernierChoix = null;
  finGlisseSelection();
  document.body.classList.remove("selection");
  majSelection();
}
function majSelection() {
  $("#barre-selection").hidden = !modeSelection;
  $("#barre").hidden = modeSelection;
  $("#nb-selection").textContent = `${nf.format(selection.size)} ${selection.size > 1 ? "photos choisies" : "photo choisie"}`;
  $("#btn-envoyer-sel").disabled = $("#btn-supprimer-sel").disabled = $("#btn-album-sel").disabled = !selection.size;
  for (const v of grille.querySelectorAll(".vignette")) v.classList.toggle("choisie", selection.has(v.dataset.id));
}
// en sélection, toucher le titre d'un mois choisit (ou retire) tout le mois ; pas pour « Date inconnue » (des milliers
// de photos sans rapport entre elles)
function choisirMois(k) {
  if (!modeSelection) return;
  if (lignes[k].titre === moisDe("")) { message("« Date inconnue » ne se choisit pas d'un coup : touchez les photos une à une."); return; }
  const ids = [];
  for (let j = k + 1; j < lignes.length && !lignes[j].titre; j++) for (let i = lignes[j].debut; i < lignes[j].fin; i++) ids.push(liste[i].id);
  const tous = ids.every((id) => selection.has(id));
  for (const id of ids) tous ? selection.delete(id) : selection.add(id);
  majSelection();
}
$("#btn-fin-selection").addEventListener("click", retour);

// ------------------------------------------------------------------ confirmation et message
// image : vignette à montrer ; saisie : texte à taper pour pouvoir confirmer (gros lots) ; danger : bouton rouge.
function confirmer({ titre, texte, bouton, image = null, saisie = null, danger = true, toucheSuppr = false }) {
  const d = $("#confirmation"), img = $("#conf-image"), champ = $("#conf-saisie"), oui = $("#conf-oui");
  $("#conf-titre").textContent = titre;
  $("#conf-texte").textContent = texte;
  oui.textContent = bouton;
  oui.className = danger ? "danger" : "principal";
  img.hidden = !image;
  if (image) img.src = image; else img.removeAttribute("src");
  champ.hidden = !saisie;
  champ.value = "";
  champ.placeholder = saisie ? `Tapez ${saisie}` : "";
  const normal = (s) => s.replace(/[\s  .]/g, "");
  oui.disabled = !!saisie;
  champ.oninput = () => { oui.disabled = normal(champ.value) !== normal(saisie || ""); };
  d.showModal();
  if (saisie) champ.focus();
  return new Promise((ok) => {
    const fin = (v) => { d.close(); oui.onclick = $("#conf-non").onclick = champ.oninput = d.onkeydown = null; ok(v); };
    oui.onclick = () => fin(true);
    // suppression au clavier : Suppr une seconde fois vaut « Mettre à la corbeille » (sauf si un nombre est à taper)
    // seulement pour une mise à la corbeille (audit n° 3 : Suppr validait aussi « Réunir », « Nouvelle personne »…)
    d.onkeydown = (e) => { if (toucheSuppr && e.key === "Delete" && !saisie && !e.repeat && !oui.disabled) { e.preventDefault(); e.stopPropagation(); fin(true); } };   // stop : sinon la visionneuse reçoit aussi la touche et redemande pour la photo suivante
    $("#conf-non").onclick = () => fin(false);
    d.oncancel = () => fin(false);
  });
}
// Message d'erreur en français (le détail technique reste dans la console).
function messageErreur(e) {
  if (!navigator.onLine) return "pas de connexion Internet";
  if (e?.name === "TypeError" || e?.name === "TimeoutError" || e?.name === "AbortError") return "pas de réponse de OneDrive (connexion ?)";
  if (e?.name === "InvalidStateError" || e?.name === "EncodingError") return "image illisible (format non pris en charge ou fichier incomplet)";
  if (e?.status === 401 || e?.status === 403) return "OneDrive refuse l'accès (déconnectez-vous puis reconnectez-vous)";
  if (e?.status === 404) return "élément introuvable dans OneDrive";
  if (e?.status === 429 || e?.status === 503 || e?.status === 504) return "OneDrive est surchargé, réessayez dans quelques minutes";
  if (e?.status) return `OneDrive a répondu ${e.status}`;
  const m = e?.message || String(e || "");
  return /[à-ÿ]/i.test(m) ? m : "erreur inattendue";   // message déjà en français, sinon générique
}
let minuterieToast = null;
// autre : second bouton facultatif { bouton, action } (par exemple « Refuser », 2026-11-30)
function message(texte, bouton, action, duree = 12000, autre = null) {
  $("#toast-texte").textContent = texte;
  const b = $("#toast-bouton");
  b.hidden = !bouton;
  b.textContent = bouton || "";
  b.onclick = bouton ? () => { $("#toast").hidden = true; action(); } : null;
  const b2 = $("#toast-bouton2");
  b2.hidden = !autre;
  b2.textContent = autre?.bouton || "";
  b2.onclick = autre ? () => { $("#toast").hidden = true; autre.action?.(); } : null;
  $("#toast").hidden = false;
  clearTimeout(minuterieToast);
  minuterieToast = setTimeout(() => { $("#toast").hidden = true; }, duree);
}

// ------------------------------------------------------------------ mise à la corbeille de OneDrive
// Seules les photos visibles sont concernées ; au-delà de SEUIL_LOT, il faut taper le nombre pour confirmer.
// Chaque suppression est notée sur l'appareil (30 jours) : « Annuler » (30 s) puis menu « Restaurer la dernière suppression ».
const SEUIL_LOT = 50;
let operationEnCours = false;
function bloquer(oui) {
  operationEnCours = oui;
  for (const s of ["#btn-supprimer-sel", "#btn-envoyer-sel", "#btn-supprimer-vis", "#btn-envoyer-vis"]) $(s).disabled = oui || (s.endsWith("-sel") && !selection.size);
}
const pluriel = (n, un, plusieurs) => `${nf.format(n)} ${n > 1 ? plusieurs : un}`;

// rend la date de l'opération, qui sert ensuite à la retrouver (« Annuler », menu)
async function noterSuppression(ids) {
  const limite = Date.now() - 30 * 86400e3;
  const date = new Date().toISOString();
  const liste0 = ((await cache.lire("suppressions")) || []).filter((x) => Date.parse(x.date) > limite);
  await cache.ecrire("suppressions", [{ date, ids }, ...liste0].slice(0, 20));
  return date;
}
// photos restaurées : retirées de leur opération (même si d'autres ont échoué) ; opération vide oubliée
async function oublierRestaurees(date, restaurees) {
  if (!date || !restaurees.length) return;
  const r = new Set(restaurees);
  const liste0 = ((await cache.lire("suppressions")) || [])
    .map((x) => (x.date === date ? { ...x, ids: x.ids.filter((id) => !r.has(id)) } : x)).filter((x) => x.ids.length);
  await cache.ecrire("suppressions", liste0);
}

// Confirmation (règles de l'audit : vignette et nom pour une photo, nombre à taper au-delà de 50) ; instantanée : la
// vignette affichée est déjà en mémoire.
function confirmerSuppression(ids) {
  const n = ids.length;
  const p0 = n === 1 ? etat.parId.get(ids[0]) : null;
  return confirmer({
    titre: n > 1 ? `Mettre ${nf.format(n)} photos à la corbeille ?` : "Mettre cette photo à la corbeille ?",
    texte: (visSource === "album" && !$("#visionneuse").hidden   // audit I8 : ne pas confondre avec « retirer de l'album »
      ? "Attention : ceci supprime la photo d'origine de OneDrive, pas seulement de l'album (pour la sortir de l'album seulement : « Retirer de l'album », sous la photo). " : "")
      + (p0 ? `« ${p0.nom} »${p0.dt ? ", " + moisDe(p0.dt) : ""}. ` : "")
      + (n > 1 ? "Elles partent" : "Elle part") + " dans la corbeille de OneDrive, où " + (n > 1 ? "elles restent récupérables" : "elle reste récupérable")
      + " en principe 30 jours. Elle" + (n > 1 ? "s disparaîtront" : " disparaîtra") + " aussi des autres appareils."
      + (n > SEUIL_LOT ? ` Pour confirmer, tapez le nombre de photos : ${nf.format(n)}.` : ""),
    bouton: "Mettre à la corbeille",
    toucheSuppr: true,
    image: p0 ? mini.connue(p0.id) || null : null,
    saisie: n > SEUIL_LOT ? String(n) : null,
  });
}
async function supprimer(ids) {
  if (!ids.length || operationEnCours) return false;
  const n = ids.length;
  const ok = await confirmerSuppression(ids);
  if (!ok || !(await sessionAvantAction())) return false;
  bloquer(true);
  try {
    message(`Mise à la corbeille de ${pluriel(n, "photo", "photos")}…`, null, null, 600000);
    const r = await mettreALaCorbeille(ids, (k, t) => $("#toast-texte").textContent = `Mise à la corbeille : ${nf.format(k)} / ${nf.format(t)}…`);
    const date = r.ok.length ? await noterSuppression(r.ok) : null;   // notée avant tout message (« Annuler » la retrouve)
    if (r.ok.length) await retirer(r.ok);
    donneesChangees();
    rafraichir(true);
    const rates = [...r.echecs, ...r.nonTentes];
    noter("suppression", `${pluriel(r.ok.length, "photo mise", "photos mises")} à la corbeille de OneDrive`
      + (rates.length ? ` ; ${rates.length} non faite${rates.length > 1 ? "s" : ""}` : ""), { photos: r.ok });
    const texte = `${pluriel(r.ok.length, "photo mise", "photos mises")} à la corbeille`
      + (r.echecs.length ? ` ; ${pluriel(r.echecs.length, "refusée", "refusées")} par OneDrive` : "")
      + (r.nonTentes.length ? ` ; ${pluriel(r.nonTentes.length, "non tentée", "non tentées")} (${messageErreur(r.erreur)})` : "") + ".";
    if (rates.length) message(texte, "Réessayer", () => supprimerSansDemander(rates), 60000);
    else message(texte, "Annuler", () => restaurerPhotos(r.ok, date), 30000);
    return r.ok.length > 0;
  } finally { bloquer(false); }
}
// nouvel essai des photos restées (déjà confirmées par l'utilisateur)
async function supprimerSansDemander(ids) {
  if (operationEnCours || !(await sessionAvantAction())) return;
  bloquer(true);
  try {
    const r = await mettreALaCorbeille(ids);
    if (r.ok.length) { await noterSuppression(r.ok); await retirer(r.ok); noter("suppression", `Nouvel essai : ${pluriel(r.ok.length, "photo mise", "photos mises")} à la corbeille`, { photos: r.ok }); }
    donneesChangees(); rafraichir(true);
    const reste = r.echecs.length + r.nonTentes.length;
    message(`${pluriel(r.ok.length, "photo mise", "photos mises")} à la corbeille` + (reste ? ` ; ${nf.format(reste)} toujours impossible${reste > 1 ? "s" : ""}.` : "."));
  } finally { bloquer(false); }
}
// date : l'opération notée sur l'appareil, d'où les photos restaurées sont retirées (même en cas d'échec partiel)
async function restaurerPhotos(ids, date) {
  if (operationEnCours) { message("Une opération est déjà en cours : réessayez dans un instant."); return; }
  if (!(await sessionAvantAction())) return;
  bloquer(true);
  try {
    message(`Restauration de ${pluriel(ids.length, "photo", "photos")}…`, null, null, 600000);
    const s = await restaurer(ids, (k, t) => $("#toast-texte").textContent = `Restauration : ${nf.format(k)} / ${nf.format(t)}…`);
    await remettre(s.ok);
    await oublierRestaurees(date, s.ok);
    noter("restauration", `${pluriel(s.ok.length, "photo restaurée", "photos restaurées")} depuis la corbeille`
      + (s.echecs.length + s.nonTentes.length ? ` ; ${s.echecs.length + s.nonTentes.length} non restaurée(s)` : ""), { photos: s.ok });
    donneesChangees(); rafraichir(true);
    const texte = `${pluriel(s.ok.length, "photo restaurée", "photos restaurées")}`
      + (s.echecs.length ? ` ; ${pluriel(s.echecs.length, "refusée", "refusées")} par OneDrive (à restaurer depuis la corbeille du site OneDrive)` : "")
      + (s.nonTentes.length ? ` ; ${pluriel(s.nonTentes.length, "non tentée", "non tentées")} (${messageErreur(s.erreur)})` : "") + ".";
    if (s.nonTentes.length) message(texte, "Réessayer", () => restaurerPhotos(s.nonTentes, date), 60000);
    else message(texte);
  } finally { bloquer(false); }
}
async function restaurerDerniere() {
  if (operationEnCours) { message("Une opération est déjà en cours : réessayez dans un instant."); return; }
  const op = ((await cache.lire("suppressions")) || []).find((x) => Date.parse(x.date) > Date.now() - 30 * 86400e3);
  if (!op) { message("Aucune suppression faite depuis cet appareil ces 30 derniers jours."); return; }
  const quand = new Date(op.date).toLocaleString("fr-FR", { dateStyle: "long", timeStyle: "short" });
  if (await confirmer({ titre: `Restaurer ${pluriel(op.ids.length, "photo", "photos")} ?`, bouton: "Restaurer", danger: false,
    texte: `Photos mises à la corbeille depuis cet appareil le ${quand}. Elles reviennent à leur place dans OneDrive et sur tous les appareils.` })) {
    await restaurerPhotos(op.ids, op.date);
  }
}
const choisiesVisibles = () => liste.filter((p) => selection.has(p.id));
$("#btn-supprimer-sel").addEventListener("click", async () => {
  if (await supprimer(choisiesVisibles().map((p) => p.id))) retour();   // quitte la sélection
});
// Suppression depuis la visionneuse, sans attente (demande du 2026-11-29) : après la confirmation, la photo disparaît
// aussitôt et la suivante s'affiche ; l'appel à OneDrive part dans une file, en arrière-plan, une photo après l'autre.
// Réussite : « Annuler » (restauration) ; échec : la photo revient à sa place, avec un message. La photo visée est
// toujours désignée par son identifiant (audit B1) ; la retirer de la copie locale passe par retirer(), qui s'accorde
// avec une synchronisation en cours (audit N5).
const enSuppression = new Set();   // photos masquées en attendant la réponse de OneDrive
let fileSuppressions = Promise.resolve();
$("#btn-supprimer-vis").addEventListener("click", async () => {
  const p = courantId && etat.parId.get(courantId);
  if (!p) { message("Cette photo n'est plus dans OneDrive."); return; }
  if (!(await confirmerSuppression([p.id])) || !(await sessionAvantAction())) return;
  if (courantId !== p.id && !$("#visionneuse").hidden) return;   // la visionneuse a changé de photo entre-temps : rien
  // 1) tout de suite : la photo sort de la visionneuse et de la grille, la suivante s'affiche
  const i = vliste.findIndex((x) => x.id === p.id);
  const suivante = vliste[i + 1]?.id ?? vliste[i - 1]?.id ?? null;
  enSuppression.add(p.id);
  vliste = vliste.filter((x) => x.id !== p.id);
  if (visSource === "grille") liste = liste.filter((x) => x.id !== p.id);
  rafraichirEnAttente = true;   // la grille se remet à jour à la fermeture de la visionneuse
  const j = suivante ? vliste.findIndex((x) => x.id === suivante) : -1;
  if (j >= 0) ouvrir(j, 0, true); else retour();
  message(`« ${p.nom} » : mise à la corbeille…`, null, null, 4000);
  // 2) en arrière-plan, dans l'ordre : OneDrive, puis la copie locale
  fileSuppressions = fileSuppressions.then(() => supprimerEnFond(p)).catch((e) => console.warn("suppression", e));
});
async function supprimerEnFond(p) {
  let r;
  try { r = await mettreALaCorbeille([p.id]); }
  catch (e) { r = { ok: [], echecs: [], nonTentes: [p.id], erreur: e }; }
  if (r.ok.length) {
    const date = await noterSuppression(r.ok);
    await retirer(r.ok);   // copie locale (s'accorde avec une synchronisation en cours)
    enSuppression.delete(p.id);
    donneesChangees(); rafraichirFond();
    noter("suppression", `« ${p.nom} » mise à la corbeille de OneDrive (visionneuse)`, { photos: r.ok });
    message(`« ${p.nom} » mise à la corbeille.`, "Annuler", () => restaurerPhotos(r.ok, date), 30000);
    return;
  }
  // échec : la photo revient (grille, et visionneuse à la prochaine ouverture)
  enSuppression.delete(p.id);
  donneesChangees(); rafraichirFond();
  noter("erreur", `Suppression de « ${p.nom} » impossible : ${messageErreur(r.erreur || { status: 0 })}`, { photos: [p.id] });
  message(`« ${p.nom} » n'a pas pu être mise à la corbeille (${r.echecs.length ? "refusée par OneDrive" : messageErreur(r.erreur)}) : elle est revenue à sa place.`,
    "Réessayer", () => { enSuppression.add(p.id); rafraichirFond(); fileSuppressions = fileSuppressions.then(() => supprimerEnFond(p)); }, 15000);
}
$("#btn-envoyer-sel").addEventListener("click", () => envoi.ouvrirEnvoiLot(choisiesVisibles()));

let attenteDessin = false;
conteneur.addEventListener("scroll", () => {
  if (attenteDessin) return;
  attenteDessin = true;
  requestAnimationFrame(() => { attenteDessin = false; dessiner(); majCurseurFrise(); if (!frise.hidden) montrerFrise(); });
}, { passive: true });
window.addEventListener("resize", () => { const r = premierVisible(); miseEnPage(); viderRendu(); allerA(r); majFrise(); });

function viderRendu() { for (const e of rendues.values()) e.remove(); rendues.clear(); }
function premierVisible() { const l = lignes.find((L) => L.y + L.h > conteneur.scrollTop && !L.titre); return l ? l.debut : 0; }
function allerA(i) { const l = lignes.find((L) => !L.titre && L.debut <= i && i < L.fin); conteneur.scrollTop = l ? Math.max(0, l.y - TITRE) : 0; dessiner(); }

function rafraichir(garderPosition = false) {
  const pos = garderPosition ? conteneur.scrollTop : 0;
  liste = filtrer(criteres);
  // photos en cours de mise à la corbeille depuis la visionneuse : déjà masquées (suppression sans attente)
  if (enSuppression.size) liste = liste.filter((p) => !enSuppression.has(p.id));
  // la sélection ne garde que des photos visibles (un filtre changé en cours de sélection les retire)
  if (selection.size) {
    const visibles = new Set(liste.map((p) => p.id));
    for (const id of [...selection]) if (!visibles.has(id)) selection.delete(id);
    majSelection();
  }
  // la visionneuse suit sa photo par identifiant
  if (visSource === "grille") vliste = liste;
  if (courantId) courant = vliste.findIndex((p) => p.id === courantId);
  $("#grille-vide").hidden = liste.length > 0;
  miseEnPage();
  viderRendu();
  conteneur.scrollTop = pos;
  dessiner();
  majResume();
  majPuces();
  majBandeau();
  majEtatReco();
  requestAnimationFrame(majFrise);   // après la mise en page du bandeau (sa hauteur change la place de la grille)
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
    versPhotos();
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
// Nombre de photos par année, avec les autres filtres actifs (sinon « 2023 (4 512) » montrerait ensuite 4 100 photos).
let anneesComptees = null;
function annees() {
  const sansDates = { ...criteres, debut: "", fin: "" };
  const cle = JSON.stringify(sansDates);
  if (anneesComptees?.photos === etat.photos && anneesComptees.cle === cle && anneesComptees.derive === deriver()) return anneesComptees.liste;
  const n = new Map();
  for (const p of filtrer(sansDates)) if (/^\d{4}/.test(p.dt)) n.set(p.dt.slice(0, 4), (n.get(p.dt.slice(0, 4)) || 0) + 1);
  anneesComptees = { photos: etat.photos, cle, derive: deriver(), liste: [...n.entries()].sort((a, b) => b[0].localeCompare(a[0])) };
  return anneesComptees.liste;
}
// Nombre de photos de chaque filtre (2026-12-02), recalculé seulement quand les filtres ou les photos changent.
let filtresComptes = null;
function comptesF() {
  const cle = JSON.stringify(criteres);
  if (filtresComptes?.photos === etat.photos && filtresComptes.cle === cle && filtresComptes.derive === deriver()) return filtresComptes.r;
  filtresComptes = { photos: etat.photos, cle, derive: deriver(), r: comptesFiltres(criteres) };
  return filtresComptes.r;
}
const nb = (n) => el("span", { class: "nb" }, ` (${nf.format(n || 0)})`);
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
      // état relu au moment du toucher (jamais celui de l'affichage) : deux touchers rapides ne dédoublent rien
      onclick: () => { const on = !c.exclus.includes(k); c.exclus = on ? [...c.exclus, k] : c.exclus.filter((s) => s !== k); rafraichir(); } },
      // écran étroit : « Admin. » (le bandeau, avec « Captures », doit tenir sur deux lignes)
      k === "admin" ? [el("span", { class: "long" }, libelleCategorie(k)), el("span", { class: "court" }, "Admin."), nb(nc.cats[k])] : [libelleCategorie(k), nb(nc.cats[k])]);
  };
  const nc = comptesF();
  $("#bandeau").replaceChildren(
    selecteur("Année", valAnnee, optAnnees, (v) => {
      if (v === "perso") return;
      c.debut = v ? v + "-01" : ""; c.fin = v ? v + "-12" : ""; rafraichir();
    }),
    // taille des vignettes : réglage d'affichage, pas un filtre ; un bouton compact (le bandeau doit tenir sur deux
    // lignes au téléphone) qui passe de petites à moyennes à grandes ; placé après l'année pour équilibrer les lignes
    el("button", { class: "puce-filtre reglage taille-vignettes", title: `Vignettes ${TAILLES[taille].libelle.toLowerCase()} : toucher pour changer`,
      "aria-label": `Taille des vignettes : ${TAILLES[taille].libelle.toLowerCase()}. Toucher pour changer.`,
      onclick: () => {
        const cles = Object.keys(TAILLES), t = cles[(cles.indexOf(taille) + 1) % cles.length];
        changerTaille(t); majBandeau(); message(`Vignettes ${TAILLES[t].libelle.toLowerCase()}.`, null, null, 2000);
      } }, iconeTaille(taille)),
    ...categories(R).map(bascule),
  );
}
// petite grille de 2, 3 ou 4 cases de côté selon la taille des vignettes
function iconeTaille(t) {
  const n = { grand: 2, moyen: 3, petit: 4 }[t], pas = 18 / n, ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 20 20"); svg.setAttribute("width", "18"); svg.setAttribute("height", "18"); svg.setAttribute("aria-hidden", "true");
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
    const r = document.createElementNS(ns, "rect");
    for (const [k, v] of Object.entries({ x: 1 + i * pas, y: 1 + j * pas, width: pas - 1.5, height: pas - 1.5, rx: 1, fill: "currentColor" })) r.setAttribute(k, v);
    svg.append(r);
  }
  return svg;
}

// Résumé sous le bandeau : nombre de photos, puis une puce par filtre actif, chacune avec sa croix pour le retirer,
// et « Réinitialiser » (retour aux filtres par défaut) dès qu'un filtre diffère du défaut (demandes du 2026-11-29).
// Les noms et la zone de la carte ont leur croix dans la barre de recherche.
const filtresParDefaut = () => JSON.stringify(criteres) === JSON.stringify(criteresVides());
function reinitialiser() {
  criteres = criteresVides(); comptes = null; rafraichir();
  if (!$("#filtres").hidden) ouvrirFiltres(false);
}
function majResume() {
  const d = deriver();
  const c = criteres;
  const actifs = [];   // [libellé, action de la croix, par défaut ?]
  const changer = (f) => () => { f(); rafraichir(); if (!$("#filtres").hidden) ouvrirFiltres(false); };
  if (c.debut || c.fin) actifs.push([anneeEntiere(c) ? c.debut.slice(0, 4) : `${c.debut || "…"} → ${c.fin || "…"}`, changer(() => { c.debut = ""; c.fin = ""; })]);
  if (c.evenement) actifs.push([c.evenement, changer(() => { c.evenement = ""; })]);
  if (c.lieu) actifs.push([c.lieu.startsWith("p:") ? nomPays(c.lieu.slice(2)) : (d.lieux.get(c.lieu)?.nom || "lieu"), changer(() => { c.lieu = ""; })]);
  for (const k of categories(etat.reglages).filter((x) => c.exclus.includes(x))) {
    actifs.push(["sans " + libelleCategorie(k, true), changer(() => { c.exclus = c.exclus.filter((s) => s !== k); })]);
  }
  const libAc = "« " + (etat.reglages.libelle_ac || "Photos à part") + " »";
  actifs.push(c.ac ? ["avec " + libAc, changer(() => { c.ac = false; })] : ["sans " + libAc, changer(() => { c.ac = true; }), true]);
  if (c.type !== "tout") actifs.push([c.type === "video" ? "vidéos seules" : "photos seules", changer(() => { c.type = "tout"; })]);
  if (c.visages !== "tout") actifs.push([c.visages === "avec" ? "avec visages" : "sans visage", changer(() => { c.visages = "tout"; })]);
  if (c.auto !== "sur") actifs.push([c.auto === "tous" ? "noms sûrs et probables" : "sans noms automatiques", changer(() => { c.auto = "sur"; comptes = null; })]);
  if (c.quarantaine) actifs.push(["avec la quarantaine", changer(() => { c.quarantaine = false; })]);
  const compte = el("span", { class: "compte" }, `${nf.format(liste.length)} ${liste.length > 1 ? "photos" : "photo"}`);
  $("#resume").replaceChildren(compte, ...actifs.map(([lib, retirer, defaut]) => el("span", { class: "filtre-actif" + (defaut ? " defaut" : "") },
    lib, el("button", { "aria-label": (defaut ? "Inclure : " : "Retirer le filtre : ") + lib, title: defaut ? "Les inclure" : "Retirer ce filtre", onclick: retirer }, "✕"))),
    ...(filtresParDefaut() ? [] : [el("button", { id: "btn-raz", title: "Revenir aux filtres par défaut", onclick: reinitialiser }, "Réinitialiser")]));
  const n = nbFiltres();
  $("#nb-filtres").hidden = !n;
  $("#nb-filtres").textContent = n;
}

// libellés des catégories du bandeau (court : sur la puce ; dans le résumé : en toutes lettres)
function libelleCategorie(k, resume = false) {
  if (k.startsWith("tel:")) return resume ? "téléphone " + de(k.slice(4)) : "Tél. " + k.slice(4);
  const L = { wa: "WhatsApp", admin: resume ? "administratif" : "Administratif", captures: resume ? "captures d'écran" : "Captures", autres: resume ? "autres" : "Autres" };
  return L[k] || k;
}
function descriptionCategorie(k) {
  if (k.startsWith("tel:")) return "photos prises avec le téléphone " + de(k.slice(4)) + ".";
  if (k === "wa") return "photos reçues ou envoyées par WhatsApp.";
  if (k === "admin") return etat.docs.size ? "documents et papiers photographiés (les captures d'écran ont leur propre puce)."
    : "documents (classement pas encore disponible).";
  if (k === "captures") return "captures d'écran (reconnues par le classement du PC, ou par leur nom de fichier).";
  return "photos qui ne relèvent d'aucune autre puce (autres appareils, appareils photo, scans…).";
}

// Noms recherchés : entre deux noms, « et » (toutes ces personnes sur la photo) ou « ou » (au moins l'une), à toucher
// pour passer de l'un à l'autre (même réglage que dans les filtres avancés).
function basculerModeNoms() { criteres.modeNoms = criteres.modeNoms === "ou" ? "et" : "ou"; rafraichir(); if (!$("#filtres").hidden) ouvrirFiltres(false); }
function majPuces() {
  const zone = $("#puces");
  const z = criteres.zone;
  const mot = criteres.modeNoms === "ou" ? "ou" : "et";
  zone.replaceChildren(...criteres.noms.flatMap((n, i) => [
    ...(i ? [el("button", { class: "joint-noms", title: mot === "et" ? "Toutes ces personnes sur la photo. Toucher pour « ou »." : "Au moins l'une de ces personnes. Toucher pour « et ».",
      "aria-label": `Recherche « ${mot} » : toucher pour changer`, onclick: basculerModeNoms }, mot)] : []),
    el("span", { class: "puce" }, court(n),
      el("button", { "aria-label": "Retirer " + n, onclick: () => { criteres.noms = criteres.noms.filter((x) => x !== n); rafraichir(); } }, "✕"))]),
    ...(z ? [el("span", { class: "puce puce-zone", title: "Photos du groupe touché sur la carte" }, "Carte : " + z.nom,
      el("button", { "aria-label": "Retirer la zone de la carte", onclick: () => { criteres.zone = null; rafraichir(); } }, "✕"))] : []));
  $("#champ-nom").placeholder = criteres.noms.length ? mot + "…" : "Rechercher un nom…";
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
  versPhotos();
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
  const nc = comptesF();   // nombre de photos de chaque choix (2026-12-02)
  // personnes : plusieurs noms, avec « toutes » (ET) ou « au moins une » (OU)
  comptes ||= comptesPersonnes(criteres.auto);
  const ajoutNom = el("input", { id: "f-nom-ajout", type: "text", list: "f-noms-connus", placeholder: "Ajouter une personne…", autocomplete: "off", enterkeyhint: "done" });
  const ajouter = () => {
    const q = normal(ajoutNom.value.trim());
    if (!q) return;
    const trouve = comptes.find(([n]) => normal(n) === q) || comptes.find(([n]) => normal(n).startsWith(q));
    if (!trouve) { message("Aucune personne de ce nom."); return; }
    if (!c.noms.includes(trouve[0])) c.noms.push(trouve[0]);
    rafraichir(); ouvrirFiltres(false);
    $("#f-nom-ajout")?.focus();
  };
  ajoutNom.addEventListener("change", (e) => { e.stopPropagation(); if (comptes.some(([n]) => n === ajoutNom.value)) ajouter(); });
  // suggestion choisie dans la liste (le champ reçoit le nom exact) : ajoutée aussitôt
  ajoutNom.addEventListener("input", (e) => { if (e.inputType === "insertReplacementText" || !e.inputType) { if (comptes.some(([n]) => n === ajoutNom.value)) ajouter(); } });
  ajoutNom.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); ajouter(); } });
  $("#contenu-filtres").replaceChildren(
    el("p", { class: "petit" }, "Chaque choix s'applique tout de suite. L'année, les téléphones, WhatsApp, l'administratif, les captures d'écran, les autres photos "
      + "et la taille des vignettes sont dans le bandeau, sous la recherche : une puce allumée montre ses photos, éteinte les retire."),
    groupe("Personnes",
      el("div", { class: "noms-filtre" }, ...(c.noms.length ? c.noms.map((n) => el("span", { class: "puce" }, n,
        el("button", { type: "button", "aria-label": "Retirer " + n, onclick: () => { c.noms = c.noms.filter((x) => x !== n); rafraichir(); ouvrirFiltres(false); } }, "✕")))
        : [el("span", { class: "petit" }, "Aucune personne choisie.")])),
      el("datalist", { id: "f-noms-connus" }, ...comptes.slice(0, 400).map(([n]) => el("option", { value: n }))),
      el("div", { class: "ligne-outils" }, ajoutNom, el("button", { type: "button", onclick: ajouter }, "Ajouter")),
      choix("f-modenoms", c.modeNoms, [["et", ["Toutes ces personnes sur la photo (ET)", ...(c.noms.length ? [nb(nc.modeNoms.et)] : [])]],
        ["ou", ["Au moins l'une d'elles (OU)", ...(c.noms.length ? [nb(nc.modeNoms.ou)] : [])]]])),
    groupe(libAc, el("label", {}, el("input", { type: "checkbox", id: "f-ac", checked: c.ac }), `Inclure les « ${libAc} »`, nb(nc.ac)),
      el("p", { class: "petit" }, (etat.reglages.description_ac || "") + " Exclues par défaut.")),
    groupe("Période précise", el("div", { class: "ligne-champs" }, el("label", {}, "du ", mois("f-debut", c.debut)), el("label", {}, "au ", mois("f-fin", c.fin)))),
    groupe("Événement", el("select", { id: "f-ev" }, el("option", { value: "" }, "Tous"),
      ...evs.map(([k, E]) => el("option", { value: k, selected: c.evenement === k }, `${k} (${nf.format(E.n)})`)))),
    groupe("Lieu", el("select", { id: "f-lieu" }, el("option", { value: "" }, "Partout"), ...optionsLieux),
      el("p", { class: "petit" }, d.lieuxCharges ? "Localité la plus proche des coordonnées GPS de la photo, calculée sur l'appareil." : "Liste des lieux indisponible pour le moment.")),
    groupe("Visages", choix("f-vis", c.visages, [["tout", ["Indifférent", nb(nc.visages.avec + nc.visages.sans)]],
      ["avec", ["Avec visages", nb(nc.visages.avec)]], ["sans", ["Sans visage", nb(nc.visages.sans)]]])),
    groupe("Noms proposés automatiquement", choix("f-auto", c.auto, [["sur", ["Les sûrs", nb(nc.auto.sur)]],
      ["tous", ["Sûrs et probables", nb(nc.auto.tous)]], ["aucun", ["Aucun", nb(nc.auto.aucun)]]])),
    groupe("Type", choix("f-type", c.type, [["tout", ["Tout", nb(nc.type.photo + nc.type.video)]], ["photo", ["Photos", nb(nc.type.photo)]], ["video", ["Vidéos", nb(nc.type.video)]]])),
    groupe("Doublons", el("label", {}, el("input", { type: "checkbox", id: "f-quar", checked: c.quarantaine }), "Afficher la quarantaine des doublons", nb(nc.quarantaine))),
  );
  if ($("#filtres").hidden) history.pushState("panneau", "");
  $("#filtres").hidden = false;
  $("#voile-filtres").hidden = false;
  $("#compte-filtres").textContent = `${nf.format(liste.length)} ${liste.length > 1 ? "photos" : "photo"}`;
}
function lireFiltres() {
  const v = (s) => document.querySelector(s)?.value ?? "";
  const r = (n) => document.querySelector(`input[name="${n}"]:checked`)?.value;
  criteres.debut = v("#f-debut"); criteres.fin = v("#f-fin");
  criteres.visages = r("f-vis"); criteres.type = r("f-type");
  criteres.modeNoms = r("f-modenoms") || "et";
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
// Toucher en dehors du panneau des filtres (sur PC, où il n'occupe qu'une partie de l'écran) le ferme, comme le menu ⋮
// (demande du 2026-11-29) ; rien n'est déclenché dessous.
$("#voile-filtres").addEventListener("pointerdown", (e) => { e.preventDefault(); e.stopPropagation(); if (!$("#filtres").hidden) retour(); else $("#voile-filtres").hidden = true; });
$("#voile-filtres").addEventListener("click", (e) => { e.preventDefault(); e.stopPropagation(); });
// « Fermer » le panneau : retour arrière (le panneau occupe une entrée d'historique), puis passage à Photos
$("#btn-appliquer").addEventListener("click", () => {
  if (history.state === "panneau") { window.addEventListener("popstate", () => setTimeout(() => versPhotos(), 0), { once: true }); history.back(); }
  else { fermerHaut(); versPhotos(); }
});
$("#btn-effacer-tout").addEventListener("click", reinitialiser);
// « Réinitialiser » du panneau : tous les filtres reviennent au défaut, noms compris (comme le bouton du résumé)
$("#btn-effacer-filtres").textContent = "Réinitialiser";
$("#btn-effacer-filtres").addEventListener("click", reinitialiser);

// ------------------------------------------------------------------ menu
// Ouvert, il occupe une entrée d'historique (« retour » le ferme).
// Un voile transparent couvre le reste de l'écran tant que le menu est ouvert : le moindre toucher en dehors du menu
// le ferme, sans rien déclencher dessous (demande du 2026-11-29 ; un « click » n'arrivait pas toujours au doigt).
function fermerMenu() { $("#menu").hidden = true; $("#voile-menu").hidden = true; }
$("#btn-menu").addEventListener("click", () => {
  if (!$("#menu").hidden) { retour(); return; }
  majInfosMenu();
  $("#reglage-analyse").value = reglageAnalyse();
  $("#btn-mise-a-jour").hidden = !(regSW?.waiting && navigator.serviceWorker?.controller);
  $("#menu").hidden = false;
  $("#voile-menu").hidden = false;
  history.pushState("panneau", "");
});
$("#voile-menu").addEventListener("pointerdown", (e) => { e.preventDefault(); e.stopPropagation(); if (!$("#menu").hidden) retour(); else fermerMenu(); });
$("#voile-menu").addEventListener("click", (e) => { e.preventDefault(); e.stopPropagation(); });
$("#menu").addEventListener("click", async (e) => {
  const a = e.target.dataset.action;
  if (!a) return;
  fermerMenu();
  // la boîte à idées prend sa propre entrée d'historique, une fois celle du menu retirée (retour arrière asynchrone)
  if (history.state === "panneau") {
    retourSilencieux = true;
    if (a === "idees") window.addEventListener("popstate", () => setTimeout(() => idees.ouvrir(), 0), { once: true });
    if (a === "doublons") window.addEventListener("popstate", () => setTimeout(() => ouvrirOnglet("doublons"), 0), { once: true });
    history.back();
  } else if (a === "idees") idees.ouvrir();
  else if (a === "doublons") ouvrirOnglet("doublons");
  if (a === "synchroniser") synchroniserDiscret(true);
  if (a === "mise-a-jour") activerMiseAJour();
  if (a === "restaurer-suppression") restaurerDerniere();
  if (a === "recharger-base") {
    montrer("#chargement");
    try { await telechargerBase(etat.version, msgChargement); await charger(msgChargement); } catch (e) { probleme(e); return; }
    donneesChangees(); montrer("#appli"); rafraichir(); synchroniserDiscret();
  }
  if (a === "deconnexion") seDeconnecterTout();
  if (a === "reco-tout") recoTout();
});

// ------------------------------------------------------------------ recalcul des noms proposés (2026-11-29)
// Les noms donnés enrichissent les exemples : on refait les propositions de tous les visages sans nom (menu ⋮), ou de
// ceux d'une même soirée après avoir nommé des visages sur une photo (proposé en quittant cette photo).
let recalculEnCours = false;
async function recalculer(photos, { soiree = [], titre }) {
  if (recalculEnCours) { message("Une mise à jour de la reconnaissance est déjà en cours."); return; }
  recalculEnCours = true;
  try {
    message(`${titre} : préparation…`, null, null, 600000);
    etatRecalcul(`${titre} : préparation…`);
    await R.preparerClassement((t) => { $("#toast-texte").textContent = `${titre} : ${t}`; etatRecalcul(`${titre} : ${t}`); });
    const ids = new Set(photos.map((p) => p.id));
    const visages = [];
    const vu = new Set();
    for (const p of photos) {
      if (!(typeof p.c === "string" || p.c >= 0) || vu.has(p.c)) continue;   // une seule fois par contenu (copies)
      vu.add(p.c);
      for (const v of etat.visages.get(p.c) || []) if (!v.nom && !v.doublon && !v.ajout) visages.push({ cle: P.cleDe(v), v, p });
    }
    // nom proposé visible avant (niveau 1 « à confirmer » ou 2 « sûr ») ; comparé ensuite aux visages ACTUELS (la liste
    // des visages peut être reconstruite pendant le calcul, par une synchronisation)
    const visible = (v) => (v.auto && v.niveau >= 1 ? `${v.auto}|${v.niveau}` : "");
    const avant = new Map(visages.map((x) => [x.cle, visible(x.v)]));
    // avancement en PHOTOS (demande du 2026-12-02) : rang de la photo de chaque visage (visages d'une photo à la suite)
    const rangPhoto = new Int32Array(visages.length);
    for (let k = 0, r = 0; k < visages.length; k++) { if (k && visages[k].p.id !== visages[k - 1].p.id) r++; rangPhoto[k] = r + 1; }
    const totalPhotos = visages.length ? rangPhoto[visages.length - 1] : 0;
    const avancement = (k) => `${titre} : ${nf.format(k ? rangPhoto[Math.min(k, visages.length) - 1] : 0)} / ${nf.format(totalPhotos)} photos`
      + ` (${nf.format(k)} / ${nf.format(visages.length)} visages)…`;
    etatRecalcul(avancement(0));
    // par paquets d'environ 1 000 visages (photo entière dans un même paquet) : chaque paquet est appliqué et
    // enregistré aussitôt ; une coupure du fil de calcul refait les références puis reprend le paquet (audit n° 7)
    let dernier = 0, faits = 0, enregistre = true;
    for (let debut = 0; debut < visages.length;) {
      let fin = Math.min(visages.length, debut + 1000);
      while (fin < visages.length && visages[fin].p.id === visages[fin - 1].p.id) fin++;
      const paquet = visages.slice(debut, fin);
      const progres = (i) => { if (Date.now() - dernier > 400) { dernier = Date.now(); const t = avancement(faits + i); $("#toast-texte").textContent = t; etatRecalcul(t); } };
      let res;
      for (let essai = 0; ; essai++) {
        try { res = await R.reclasser(paquet, { soiree, progres }); break; }
        catch (e) { if (e?.name !== "AbortError" || essai >= 2) throw e; await R.preparerClassement(); }
      }
      P.ajouter(res);
      J.appliquer(); donneesChangees();
      try { await P.enregistrer(); } catch (e) { console.warn("propositions", e); enregistre = false; }
      faits += paquet.length;
      debut = fin;
    }
    majConfirmer(); rafraichirFond();
    let changes = 0, nouveauxNoms = 0;
    const actuels = new Map();
    for (const vs of etat.visages.values()) for (const v of vs) actuels.set(P.cleDe(v), v);
    for (const [cle, av] of avant) {
      const v = actuels.get(cle);
      if (!v || v.nom) continue;
      const ap = visible(v);
      if (ap !== av) { changes++; if (ap && !av) nouveauxNoms++; }
    }
    if (courantId && ids.has(courantId) && !$("#visionneuse").hidden) { const i = vliste.findIndex((p) => p.id === courantId); if (i >= 0) ouvrir(i, 0, true); }
    const bilan = `${nf.format(visages.length)} visages revus, ${nf.format(nouveauxNoms)} nouveaux noms proposés, ${nf.format(changes)} propositions changées en tout`;
    noter("analyse", `${titre} : ${bilan} (${photos.length} photos)`);
    if (enregistre) message(`${titre} : ${bilan}.`, null, null, 10000);
    else { P.reessayerPlusTard(); message(`${titre} : ${bilan}. Pas encore enregistré dans OneDrive : nouvel essai dans une minute (gardez l'appli ouverte).`, null, null, 10000); }
  } catch (e) {
    console.warn("recalcul", e);
    message(`${titre} impossible pour l'instant : ${messageErreur(e)}`);
  } finally { recalculEnCours = false; etatRecalcul(""); }
}
async function recoTout() {
  if (!(await confirmer({ titre: "Mettre à jour la reconnaissance sur toutes les photos ?", bouton: "Mettre à jour", danger: false,
    texte: "Les visages sans nom sont comparés de nouveau à toutes les personnes connues, avec les noms donnés depuis. Quelques minutes sur PC, plus longtemps sur téléphone (gardez l'appli ouverte). "
      + "Seuls les noms proposés changent : les noms donnés à la main ne sont jamais touchés." }))) return;
  recalculer(etat.photos.filter((p) => p.ty === "i" && !p.q), { titre: "Reconnaissance (toutes les photos)" });
}
// Photos de la même soirée : même dossier, même appareil, prises à moins de 12 heures d'écart.
function photosSoiree(p0) {
  const t0 = Date.parse(p0.dt);
  if (!p0.dt || Number.isNaN(t0)) return [];
  return etat.photos.filter((p) => p.ty === "i" && !p.q && p.dos === p0.dos && (p.app || "") === (p0.app || "")
    && p.dt && Math.abs(Date.parse(p.dt) - t0) <= 12 * 3600e3);
}
// Après avoir nommé des visages sur une photo, en la quittant : proposer la mise à jour de sa soirée (une fois par photo).
let photoModifiee = null;
function proposerSoiree() {
  const p0 = photoModifiee && etat.parId.get(photoModifiee);
  photoModifiee = null;
  if (!p0) return;
  const soiree = photosSoiree(p0);
  if (soiree.length < 2) return;
  // « Refuser » (2026-11-30) : plus proposé pour cette soirée pendant la séance
  const cleSoiree = soiree.map((p) => p.id).sort()[0] + "|" + soiree.length;
  if (soireesRefusees.has(cleSoiree)) return;
  // au téléphone en données mobiles, pas de proposition (elle téléchargerait ≈ 34 Mo d'empreintes ; audit n° 19)
  if (TELEPHONE && navigator.connection?.type === "cellular") return;
  let essais = 0;
  const poser = () => {
    // un message avec « Annuler » (nom qu'on vient de donner) est encore affiché : on attend qu'il se ferme (audit n° 10)
    if (!$("#toast").hidden && !$("#toast-bouton").hidden && $("#toast-bouton").textContent === "Annuler" && ++essais < 20) { setTimeout(poser, 1000); return; }
    message(`Vous avez nommé des visages sur une photo. Mettre à jour la reconnaissance des ${nf.format(soiree.length)} photos de la même soirée ?`, "Mettre à jour",
      () => recalculer(soiree, { soiree, titre: "Reconnaissance de la soirée" }), 15000,
      { bouton: "Refuser", action: () => soireesRefusees.add(cleSoiree) });
  };
  poser();
}
const soireesRefusees = new Set();
// Déconnexion : efface de l'appareil la copie des données (liste, noms, empreintes des visages, modèles, réglages
// locaux) et ferme la session Microsoft du navigateur. Rien n'est supprimé dans OneDrive.
async function seDeconnecterTout(demander = true) {
  if (demander && !(await confirmer({ titre: "Se déconnecter de cet appareil ?", bouton: "Se déconnecter",
    texte: "La copie des données de l'outil (liste des photos, noms, empreintes des visages, modèles de reconnaissance, papiers épinglés, musique gardée hors ligne) est effacée de cet appareil, "
      + "et la session Microsoft est fermée. Rien n'est supprimé dans OneDrive." }))) return;
  montrer("#chargement");
  msgChargement("Déconnexion…");
  // plus aucune écriture des tâches de fond (analyse, journal, copie locale, modèles) après l'effacement
  noter("deconnexion", "Déconnexion de cet appareil (copie locale effacée)");
  await arreterActivite();   // dernière écriture du journal d'activité avant l'effacement
  arretAnalyse = true; J.arreter(); R.arreter(); cache.bloquer();
  await cache.vider();
  await auth.seDeconnecter();   // efface jetons, réglages locaux et cache des données, puis passe par Microsoft
}
function majInfosMenu() {
  $("#infos-menu").textContent = `${nf.format(etat.photos.length)} fichiers · données ${etat.version} · synchronisé le ${(etat.majLe || "").slice(0, 16).replace("T", " à ")}`
    + (J.illisibles.length ? ` · ${pluriel(J.illisibles.length, "journal d'appareil illisible", "journaux d'appareils illisibles")} (reconnaissance incomplète)` : "")
    + ` · ${attribution}`;
}

// ------------------------------------------------------------------ onglets
// Un onglet autre que Photos, choisi dans la barre, occupe une entrée d'historique : « retour » ramène sur Photos.
let ongletCourant = "photos";
document.querySelectorAll("#onglets button").forEach((b) => b.addEventListener("click", () => ouvrirOnglet(b.dataset.onglet)));
function ouvrirOnglet(o) {
  if (o === ongletCourant) return;
  if (o === "photos" && history.state === "onglet") { history.back(); return; }   // popstate ramène sur Photos
  if (o !== "photos" && ongletCourant === "photos") history.pushState("onglet", "");
  basculerOnglet(o);
}
// Passage à Photos décidé par le code (nom choisi, groupe de la carte, personne, événement…) : l'entrée d'historique
// de l'onglet quitté est retirée (sinon le « retour » suivant ne ferait rien), puis « suite » s'exécute.
function versPhotos(suite = () => {}) {
  if (ongletCourant !== "photos" && history.state === "onglet") {
    window.addEventListener("popstate", () => setTimeout(suite, 0), { once: true });
    retourSilencieux = true;
    basculerOnglet("photos");
    history.back();
  } else { basculerOnglet("photos"); suite(); }
}
function basculerOnglet(o) {
  ongletCourant = o;
  // onglet retenu pour cet onglet du navigateur : une page rechargée y revient (retour du 2026-12-02)
  try { sessionStorage.setItem("pf.onglet", o); } catch { /* rien */ }
  document.querySelectorAll("#onglets button").forEach((b) => b.classList.toggle("actif", b.dataset.onglet === o));
  $("#grille-conteneur").hidden = o !== "photos";
  $("#vue-personnes").hidden = o !== "personnes";
  $("#vue-evenements").hidden = o !== "evenements";
  $("#vue-confirmer").hidden = o !== "confirmer";
  $("#vue-carte").hidden = o !== "carte";
  $("#vue-albums").hidden = o !== "albums";
  $("#vue-papiers").hidden = o !== "papiers";
  $("#vue-musique").hidden = o !== "musique";
  $("#vue-doublons").hidden = o !== "doublons";   // ouvert par le menu ⋮ (pas d'onglet dans la barre)
  // Papiers, Musique, Doublons : la recherche, les filtres et le résumé des photos sont masqués (styles.css)
  $("#appli").dataset.espace = o === "papiers" || o === "musique" || o === "doublons" ? o : "photos";
  if (o !== "papiers") papiers.quitter();
  document.querySelector(`#onglets button[data-onglet="${o}"]`)?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  musique.apresChangementOnglet();
  if (o === "papiers") { papiers.afficher(); majFrise(); return; }
  if (o === "musique") { musique.afficher(); majFrise(); return; }
  if (o === "doublons") { doublons.afficher(); majFrise(); return; }
  if (o === "personnes") vuePersonnes();
  if (o === "evenements") vueEvenements();
  if (o === "confirmer") ecranConfirmer.afficher();
  // pas de recalcul complet à chaque changement d'onglet : seulement si les données ont changé (donneesChangees)
  if (o !== "confirmer") { rafraichir(true); majConfirmer(); }
  if (o === "photos") dessiner();
  if (o === "carte") afficherCarte(true);
  if (o === "albums") albums.afficher();
  majFrise();
}

// Avatars : dessinés seulement quand ils deviennent visibles, miniatures demandées par lots (file de miniatures.js).
const observateurAvatars = new IntersectionObserver((entrees) => {
  for (const e of entrees) if (e.isIntersecting) { observateurAvatars.unobserve(e.target); avatar(e.target.dataset.nom, e.target); }
}, { rootMargin: "200px" });
fiche.installer({ message, confirmer,
  apres: () => { J.appliquer(); comptes = null; faceRef.clear(); donneesChangees(); majConfirmer(); rafraichirFond(); },
  voirPhotos: (n) => { criteres.noms = [n]; rafraichir(); versPhotos(); },
  // photo entière ouverte depuis « Noms à vérifier » (2026-12-02, comme « À confirmer ») : par-dessus l'onglet, qui
  // reste affiché à la fermeture ; ‹ › parcourent les photos de la liste
  ouvrirPhotos: (photos, i) => { vliste = photos; visSource = "personnes"; hautAvantPhoto = $("#vue-personnes").scrollTop; ouvrir(i, 0, true); },
  retourListe: () => vuePersonnes() });
function vuePersonnes() {
  if (fiche.ouverte()) { fiche.rafraichir(); return; }
  comptes ||= comptesPersonnes(criteres.auto);
  const zone = $("#vue-personnes");
  zone.replaceChildren(el("p", { class: "petit marge" }, `${comptes.length} personnes nommées. Touchez un nom pour voir ses visages, corriger les erreurs, le renommer, ou voir ses photos.`),
    el("p", { class: "marge" }, el("button", { onclick: () => fiche.ouvrirGroupes() }, "Groupes de visages sans nom…"), " ",
      el("button", { onclick: () => fiche.ouvrirVerif() }, "Noms à vérifier…")),
    el("div", { class: "personnes" }, ...comptes.map(([n, k]) => {
      const a = el("canvas", { class: "avatar", width: 96, height: 96, "data-nom": n });
      observateurAvatars.observe(a);
      return el("button", { class: "personne", onclick: () => fiche.ouvrir(n) },
        a, el("span", {}, n), el("small", {}, nf.format(k) + " photos"));
    })));
}

// Meilleur visage (le plus grand) de chaque personne, calculé en un seul passage pour tous les noms.
const faceRef = new Map();
function meilleurVisage(nom) {
  if (!faceRef.size) {
    const parContenu = new Map();
    for (const p of etat.photos) if ((typeof p.c === "string" || p.c >= 0) && !p.q && p.ty === "i" && !parContenu.has(p.c)) parContenu.set(p.c, p);
    for (const [c, vs] of etat.visages) {
      const p = parContenu.get(c);
      if (!p) continue;
      for (const v of vs) {
        if (!v.nom) continue;
        const best = faceRef.get(v.nom);
        if (!best || v.b[2] * v.b[3] > best.v.b[2] * best.v.b[3]) faceRef.set(v.nom, { v, p });
      }
    }
  }
  return faceRef.get(nom) || null;
}
function avatar(nom, canvas) {
  const m = meilleurVisage(nom);
  if (!m) return;
  // visage gardé sur l'appareil (memoire-visages.js, 2026-12-08) : la liste des personnes ne redemande plus rien
  memoire.dessiner(canvas, { id: m.p.id, b: m.v.b, taille: "c800x800", marge: 1.3,
    adresse: (i, t) => new Promise((ok) => mini.demander(i, (u) => ok(u || ""), t)) }).catch(() => {});
}

function vueEvenements() {
  const d = deriver();
  const evs = [...d.evenements.entries()].sort((a, b) => (b[1].fin || "").localeCompare(a[1].fin || ""));
  $("#vue-evenements").replaceChildren(el("div", { class: "evenements" }, ...evs.map(([k, E]) =>
    el("button", { class: "evenement", onclick: () => { criteres.evenement = k; rafraichir(); versPhotos(); } },
      el("span", {}, k), el("small", {}, `${nf.format(E.n)} · ${(E.debut || "").slice(0, 4)}${E.fin && E.fin.slice(0, 4) !== (E.debut || "").slice(0, 4) ? "–" + E.fin.slice(0, 4) : ""}`)))));
}

// ------------------------------------------------------------------ visionneuse
// courantId : identifiant de la photo affichée, seule référence pour supprimer, envoyer ou ouvrir dans OneDrive ;
// courant : sa position dans la liste, pour ‹ › (la liste ne change pas sous la visionneuse : voir rafraichirFond).
// vliste : photos parcourues par ‹ › (la grille, ou un album ouvert) ; visSource : "grille" ou "album".
// cadres : option « visages à nommer ou à confirmer » (décochée au départ, demande du 2026-11-29) ; les visages nommés
// ne s'encadrent qu'au survol (ou à l'appui) de leur nom sous la photo
let courant = -1, courantId = null, cadres = false, vliste = [], visSource = "grille", zoomPhoto = null;
// position de la galerie de visages (fiche, groupes) ou de « À confirmer » quand une photo y est ouverte : remise à la
// fermeture de la photo (demande du 2026-12-08)
let hautAvantPhoto = null;
const nommerOuvert = () => $("#nommer").open;
// Ouvre la visionneuse sur une liste donnée (album) ; ouvrir(i) seul = la grille.
function ouvrirDans(photos, i) { vliste = photos; visSource = "album"; ouvrir(i, 0, true); }
// sens : -1 ou 1 pour ‹ › ; les photos disparues entre-temps (synchronisation différée) sont alors sautées
async function ouvrir(i, sens = 0, garderListe = false) {
  if (!garderListe && $("#visionneuse").hidden) { vliste = liste; visSource = "grille"; }
  const d = deriver();
  let p = vliste[i], pr = p && d.props.get(p.id);
  while (p && !pr && sens) { i += sens; p = vliste[i]; pr = p && d.props.get(p.id); }
  if (!p) return;
  if (!pr) { message("Cette photo n'est plus dans OneDrive."); return; }
  if (photoModifiee && photoModifiee !== p.id) proposerSoiree();   // on quitte une photo où des visages ont été nommés
  if (tourEnAttente && tourEnAttente.p.id !== p.id) validerTour();   // photo tournée qu'on quitte : rotation enregistrée
  if (!tourEnAttente) montrerTour(0);   // rotation affichée d'une autre photo (voir toursRecents)
  $("#btn-tourner-vis").hidden = p.ty !== "i";
  courant = i;
  courantId = p.id;
  if ($("#visionneuse").hidden) history.pushState("panneau", "");
  $("#visionneuse").hidden = false;
  video.fermerCoupe();
  $("#vis-titre").textContent = p.dt ? new Date(p.dt).toLocaleDateString("fr-FR", { weekday: "short", day: "numeric", month: "long", year: "numeric" }) : "Date inconnue";
  const img = $("#vis-img");
  img.removeAttribute("src");
  img.hidden = false;
  video.arreter();
  // Idée du 2026-11-30 : « le format s'adapte seulement après quelques millisecondes ». La petite vignette de la grille
  // est carrée (recadrée) : affichée en attendant, elle changeait de forme à l'arrivée de la grande image. Maintenant :
  // grande image préchargée → affichée d'emblée ; sinon la vignette est montrée dans le cadre aux proportions de la
  // photo (largeur et hauteur connues), recadrée comme dans la grille, jusqu'à l'arrivée de la grande image.
  const grande = p.ty === "i" && prete(p.id) ? mini.adresseConnue(p.id, TAILLE_VISIONNEUSE) : null;
  // la grande image de la photo affichée est demandée AVANT celles des voisines (2026-11-30 : elle passait après)
  const tOuvrir = performance.now();
  const adressePrincipale = p.ty === "i" && !grande ? mini.adresse(p.id, TAILLE_VISIONNEUSE, { prioritaire: true }).catch(() => "") : null;
  formeAttente(img, null);
  if (grande) { img.src = grande; mesurerVis(0); }
  else {
    const petite = mini.connue(p.id);
    if (petite) { formeAttente(img, p); img.src = petite; }
  }
  $("#btn-album-vis").classList.toggle("actif", albums.contient(p.id));
  $("#vis-visages").replaceChildren();
  nomSurligne = null; clearTimeout(minuterieSurligne); modeAjout(false, true);
  // visages
  const vis = typeof p.c === "string" || p.c >= 0 ? etat.visages.get(p.c) || [] : [];
  // cadres : nom donné (trait plein), proposé (pointillés, « ? » : sûr ; « ?? » : à confirmer) ; toucher un cadre pour
  // nommer ou corriger le visage (étape 7)
  if (zoomPhoto !== p.id) { zoom.remettre(); zoomPhoto = p.id; hd.clear(); }
  $("#vis-visages").replaceChildren(...vis.filter((v) => (!v.doublon || v.nom) && v.nom !== "__ignore__").map((v) => {
    const nom = v.nom && !etat.speciaux.has(v.nom) ? v.nom : (!v.nom && v.auto && v.niveau >= 1 && criteres.auto !== "aucun" && !etat.speciaux.has(v.auto)) ? v.auto : null;
    const auto = !v.nom && nom;
    // incertain : à confirmer, ou sans aucune hypothèse ; montré seulement avec l'option du bouton des visages
    const incertain = !nom || (auto && v.niveau < 2);
    const c = el("button", { class: "cadre" + (auto ? " auto" : "") + (auto && v.niveau < 2 ? " probable" : "") + (nom ? "" : " anonyme") + (incertain ? " incertain" : ""),
      style: `left:${v.b[0] * 100}%;top:${v.b[1] * 100}%;width:${v.b[2] * 100}%;height:${v.b[3] * 100}%`,
      "aria-label": (nom ? nom + (auto ? " (proposé)" : "") : "Visage sans nom") + " : toucher pour nommer ou corriger",
      title: "Nommer ou corriger ce visage" },
    nom ? el("span", {}, nom + (auto ? (v.niveau < 2 ? " ??" : " ?") : "")) : null);
    c.addEventListener("click", (e) => { e.stopPropagation(); nommer.ouvrir(p, v); });
    // à la souris : le cadre encadré depuis le nom reste tant que le pointeur est dessus (pour le toucher et corriger)
    c.addEventListener("pointerenter", (e) => { if (e.pointerType === "mouse" && c.classList.contains("surligne")) clearTimeout(minuterieSurligne); });
    c.addEventListener("pointerleave", (e) => { if (e.pointerType === "mouse" && c.classList.contains("surligne")) effacerSurligneBientot(); });
    if (nom) c.dataset.nom = nom;
    return c;
  }));
  $("#vis-visages").classList.toggle("incertains", cadres);
  $("#vis-visages").hidden = p.ty === "v";
  $("#btn-ajout-visage").hidden = !cadres || p.ty === "v";
  // informations
  const noms = [...nomsDe(pr, criteres.auto)];
  const lieu = pr.lieuInfo;
  // reconnaissance : où en est cette photo (catalogue, analysée sur un appareil, pas encore analysée)
  let reco = null;
  if (p.ty === "i") {
    const nAuto = vis.filter((v) => !v.nom && v.auto && v.niveau === 2).length, nConf = vis.filter((v) => !v.nom && v.niveau === 1).length;
    const nIncertains = $("#vis-visages").querySelectorAll(".cadre.incertain").length;
    if (!p.cat && !vis.length && !J.dejaAnalysee(p.id)) reco = "Visages pas encore analysés (photo récente : l'analyse se fait sur le PC, ou ici en Wi-Fi et en charge).";
    else if (vis.length) reco = `${pluriel(vis.length, "visage trouvé", "visages trouvés")}`
      + (nAuto ? ` · ${pluriel(nAuto, "nommé automatiquement", "nommés automatiquement")} (cadre en pointillés, « ? »)` : "")
      + (nConf ? ` · ${nConf} à confirmer` : "")
      + (nIncertains && !cadres ? ` · ${pluriel(nIncertains, "visage à nommer ou à confirmer", "visages à nommer ou à confirmer")} : bouton des visages, en haut, pour les voir` : "")
      + (noms.length ? (TELEPHONE ? " · touchez un nom pour voir son visage" : " · survolez un nom pour voir son visage") : "");
    else if (!p.cat) reco = "Aucun visage trouvé sur cette photo.";
  }
  $("#vis-infos").replaceChildren(...[
    noms.length ? el("p", { class: "noms" }, ...noms.map(puceNom)) : null,
    reco ? el("p", { class: "petit vis-reco" }, reco) : null,
    video.coupable(p) ? el("p", {}, el("button", { onclick: () => video.ouvrirCoupe(p) }, "Couper la vidéo…")) : null,
    visSource === "album" && albums.albumOuvert() ? el("p", {}, el("button", { onclick: () => {
      if (!albums.retirerDeLAlbumOuvert(p.id)) return;
      vliste = vliste.filter((x) => x.id !== p.id);   // la visionneuse passe à la suivante de l'album
      const j = Math.min(courant, vliste.length - 1);
      if (j >= 0) ouvrir(j, 0, true); else retour();
    } }, `Retirer de l'album « ${albums.albumOuvert()} »`)) : null,
    el("p", {}, el("b", {}, p.nom), " — ", pr.chemin.replace(/^Images\/?/, "") || "Images"),
    el("p", { class: "petit" }, [p.dNom ? `Vers ${dateNom(p.dNom)} (d'après le nom du dossier ou du fichier)` : p.date ? (p.dsrc === "f" || p.dsrc === "r" ? `Fichier modifié le ${p.date.replace("T", " à ")} (date de prise de vue inconnue)`
      : !p.dt ? `Date de l'appareil : ${p.date.replace("T", " à ")} (sans doute fausse)`
      : `Prise le ${p.date.replace("T", " à ")}${p.dsrc === "n" ? " (d'après le nom du fichier)" : ""}`) : "", p.app, pr.wa ? "WhatsApp" : null, pr.tel ? "téléphone " + de(pr.tel) : null, pr.ac ? etat.reglages.libelle_ac : null,
      pr.admin === "document" ? "document" : pr.admin === "capture" ? "capture d'écran" : null].filter(Boolean).join(" · ")),
    lieu ? el("p", { class: "petit" }, lieu.approx ? `Lieu : ${libelle(lieu)} (d'après le nom du dossier ou du fichier)`
      : `Lieu : ${libelle(lieu)} (${p.lat.toFixed(4)}, ${p.lon.toFixed(4)})`) : null,
    el("p", {}, el("button", { onclick: () => ouvrirOneDrive(p.id) }, p.ty === "v" ? "Lire dans OneDrive" : "Ouvrir dans OneDrive")),
  ].filter(Boolean));
  // photos voisines préchargées (5 devant dans le sens du défilement, 1 derrière ; 2 devant en données mobiles)
  const sensVu = sens || 1, voisines = [];
  for (let k = 1; k <= nombreDevant(); k++) voisines.push(vliste[i + sensVu * k]);
  voisines.push(vliste[i - sensVu]);
  // sur une vidéo, seulement la photo suivante : le réseau va d'abord à la vidéo (2026-12-04)
  precharger(voisines.filter((x) => x && x.ty === "i" && x.id !== p.id).map((x) => x.id).slice(0, p.ty === "v" ? 1 : undefined));
  if (p.ty === "v") { video.lire(p, img); if (video.lisible(p)) return; }   // lecteur intégré (la vignette reste en attendant) ; format illisible : grand aperçu
  if (grande) return;
  let u = await (adressePrincipale || mini.adresse(p.id, TAILLE_VISIONNEUSE, { prioritaire: true }).catch(() => ""));   // échec : la vignette déjà affichée reste
  // échec (réseau du téléphone…) : un nouvel essai 2 s plus tard (2026-11-29), puis un message si rien n'est affiché
  if (!u && courantId === p.id) {
    await new Promise((ok) => setTimeout(ok, 2000));
    if (courantId === p.id) u = await mini.adresse(p.id, TAILLE_VISIONNEUSE, { prioritaire: true }).catch(() => "");
  }
  if (courantId === p.id && u) {   // toujours la photo affichée (identifiant), jamais une préchargée voisine
    // la vignette d'attente reste jusqu'à ce que la grande image soit prête, puis le cadre reprend sa taille naturelle
    if (attenteGrande) img.removeEventListener("load", attenteGrande);
    const attente = img.classList.contains("attente");
    const pret = () => {
      if (img.currentSrc !== u && img.src !== u) return;
      img.removeEventListener("load", pret); attenteGrande = null;
      mesurerVis(performance.now() - tOuvrir);
      if (courantId === p.id && attente) { formeAttente(img, null); placerCadres(); }
    };
    attenteGrande = pret;
    img.addEventListener("load", pret);
    img.src = u;
  }
  else if (courantId === p.id && !img.getAttribute("src")) message("Cette photo n'a pas pu être chargée (réseau ?) : revenez-y dans un instant, ou touchez « Ouvrir dans OneDrive ».");
}
// Nom sous la photo (demande du 2026-11-29) : à la souris, le survoler encadre le visage de la personne ; au
// téléphone, un premier appui l'encadre, un second (sur le nom déjà encadré) montre toutes ses photos, comme le clic
// à la souris. Par défaut, aucun cadre n'est affiché : seul le visage désigné apparaît (styles.css), plus les visages
// à nommer ou à confirmer quand l'option du bouton des visages est cochée.
let nomSurligne = null, minuterieSurligne = null;
function surligner(nom) {
  clearTimeout(minuterieSurligne);
  nomSurligne = nom;
  const o = $("#vis-visages");
  let trouve = false;
  for (const c of o.querySelectorAll(".cadre")) {
    const oui = !!nom && c.dataset.nom === nom;
    c.classList.toggle("surligne", oui);
    trouve ||= oui;
  }
  for (const b of $("#vis-infos").querySelectorAll(".noms .puce")) b.classList.toggle("actif", !!nom && b.dataset.nom === nom);
  return trouve;
}
// la souris quitte le nom : l'encadré reste un instant, le temps d'aller dessus pour le toucher (nommer, corriger)
function effacerSurligneBientot() {
  clearTimeout(minuterieSurligne);
  minuterieSurligne = setTimeout(() => surligner(null), 700);
}
function puceNom(n) {
  let pointeur = "mouse";
  const b = el("button", { class: "puce", title: "Survoler : voir son visage · cliquer : toutes ses photos" }, n);
  b.dataset.nom = n;
  b.addEventListener("pointerdown", (e) => { pointeur = e.pointerType; });
  b.addEventListener("pointerenter", (e) => { if (e.pointerType === "mouse") surligner(n); });
  b.addEventListener("pointerleave", (e) => { if (e.pointerType === "mouse" && nomSurligne === n) effacerSurligneBientot(); });
  b.addEventListener("focus", () => { if (b.matches(":focus-visible")) surligner(n); });   // clavier seulement (pas l'appui au doigt)
  b.addEventListener("blur", () => { if (nomSurligne === n) surligner(null); });
  b.addEventListener("click", () => {
    if (pointeur !== "mouse" && nomSurligne !== n) {   // toucher : d'abord l'encadré
      // retour du 2026-11-30 : « un nom rattaché, mais pas de cadre : impossible de modifier ce tag ». Le
      // cadre peut être minuscule, au bord ou hors de l'image : « Corriger » ouvre la même fenêtre que le cadre.
      const v = visageDuNom(n);
      surligner(n);
      message(v ? "Touchez le cadre ou « Corriger » pour changer ce nom ; touchez encore le nom pour voir toutes ses photos."
        : `Le visage de ${n} n'est pas repéré sur cette photo.`, v ? "Corriger" : null, v ? () => corrigerNom(n) : null, 6000);
      return;
    }
    surligner(null);
    retour(); criteres.noms = [n]; rafraichir();
  });
  // à la souris : clic droit sur le nom = corriger (le clic normal montre toutes ses photos)
  b.addEventListener("contextmenu", (e) => { if (visageDuNom(n)) { e.preventDefault(); corrigerNom(n); } });
  b.title = "Survoler : voir son visage · clic : toutes ses photos · clic droit : corriger";
  return b;
}
// Visage de la photo affichée qui porte ce nom (donné à la main, sinon proposé).
function visageDuNom(n) {
  const p = courantId && etat.parId.get(courantId);
  if (!p) return null;
  const vis = typeof p.c === "string" || p.c >= 0 ? etat.visages.get(p.c) || [] : [];
  return vis.find((v) => v.nom === n) || vis.find((v) => !v.nom && v.auto === n) || null;
}
function corrigerNom(n) {
  const p = courantId && etat.parId.get(courantId), v = visageDuNom(n);
  if (p && v) { surligner(null); nommer.ouvrir(p, v); }
}
async function ouvrirOneDrive(id) {
  try {
    const it = await graph(`/me/drive/items/${id}?$select=webUrl`);
    window.open(it.webUrl, "_blank", "noopener");
  } catch (e) { message("Impossible d'ouvrir OneDrive : " + messageErreur(e) + "."); }
}
// Mesures de vitesse (2026-11-30, « l'affichage des photos est encore extrêmement long » au téléphone) : temps entre
// l'ouverture d'une photo et l'affichage de sa grande image, et temps du premier écran de la grille au démarrage.
// Notées dans le journal d'activité (« mesure ») quand l'application passe en arrière-plan.
const mesuresVis = [];
let mesureGrille = null, mesureAffichage = null, premierEcranFait = false, finPremierEcran = () => {};
// premier écran de la grille affiché (ou 20 s au plus) : l'analyse des visages et le préchargement attendent ce moment
const premierEcran = new Promise((ok) => { finPremierEcran = () => { if (!premierEcranFait) { premierEcranFait = true; ok(); } }; });
setTimeout(() => finPremierEcran(), 20000);
function mesurerVis(ms) { if (mesuresVis.length < 500) mesuresVis.push(Math.round(ms)); }
// Blocages de l'application (2026-12-02 : « au bout d'un moment l'application sature et ne répond plus ») : une minuterie
// d'une seconde qui part avec plus de 2 s de retard = page bloquée par un calcul ; nombre et plus long blocage notés.
const blocages = { n: 0, max: 0 };
{
  let attendu = Date.now() + 1000;
  setInterval(() => {
    const retard = Date.now() - attendu;
    if (retard > 2000 && document.visibilityState === "visible") { blocages.n++; blocages.max = Math.max(blocages.max, retard); }
    attendu = Date.now() + 1000;
  }, 1000);
}
function noterMesures() {
  const s = graphStats;
  const reseauDur = s.surcharges || s.coupures || blocages.n;
  if (!mesuresVis.length && mesureGrille === null && !reseauDur) return;
  const t = [...mesuresVis].sort((a, b) => a - b), med = t[Math.floor(t.length / 2)];
  const reseau = navigator.connection?.type || navigator.connection?.effectiveType || "?";
  noter("mesure", [mesureAffichage !== null ? `grille affichée en ${(mesureAffichage / 1000).toFixed(1)} s` : null,
    mesureGrille !== null ? `premier écran de la grille en ${(mesureGrille / 1000).toFixed(1)} s` : null,
    t.length ? `visionneuse : ${t.length} photo${t.length > 1 ? "s" : ""}, ${t.filter((x) => x < 100).length} déjà prête${t.length > 1 ? "s" : ""}, médiane ${(med / 1000).toFixed(1)} s, `
      + `plus lente ${(t[t.length - 1] / 1000).toFixed(1)} s, plus de 2 s : ${t.filter((x) => x > 2000).length}` : null,
    s.surcharges ? `OneDrive « trop de demandes » : ${s.surcharges} fois (${Object.entries(s.parGenre).map(([g, n]) => `${g} ${n}`).join(", ")}), attente imposée jusqu'à ${s.attenteMax} s` : null,
    s.coupures ? `sans réponse de OneDrive : ${s.coupures} fois` : null,
    s.demandes ? `demandes à OneDrive : ${s.demandes}` : null,
    `demandes simultanées jusqu'à ${s.simultaneesMax}`,
    blocages.n ? `page bloquée ${blocages.n} fois, jusqu'à ${(blocages.max / 1000).toFixed(1)} s` : null,
    `réseau ${reseau}`].filter(Boolean).join(" ; "));
  mesuresVis.length = 0; mesureGrille = null; mesureAffichage = null;
  Object.assign(s, { surcharges: 0, attenteMax: 0, coupures: 0, simultaneesMax: s.simultanees, parGenre: {}, demandes: 0 });
  blocages.n = 0; blocages.max = 0;
}
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") noterMesures(); });
window.addEventListener("pagehide", () => noterMesures());   // page rechargée à la main (appli bloquée) : mesures gardées
// premier écran de la grille : toutes les vignettes visibles affichées (depuis le début du chargement de la page)
function mesurerGrille() {
  const t0 = Date.now();
  const regarder = () => {
    const v = [...document.querySelectorAll("#grille .vignette")];
    if (v.length && v.every((x) => x.style.backgroundImage || x.classList.contains("sans"))) { mesureGrille = performance.now(); finPremierEcran(); return; }
    if (Date.now() - t0 < 60000) setTimeout(regarder, 200);
  };
  regarder();
}
// Cadre de la vignette d'attente aux proportions de la photo (p = null : retour à la taille naturelle de l'image).
let attenteGrande = null;   // écouteur « grande image arrivée » de la photo affichée
function formeAttente(img, p) {
  const r = p && p.w > 0 && p.h > 0 ? p.w / p.h : 0;
  const zone = $("#vis-cadre");
  if (!r || !zone.clientWidth || !zone.clientHeight) { Object.assign(img.style, { width: "", height: "", objectFit: "" }); img.classList.remove("attente"); ajusterImage(); return; }
  const W = zone.clientWidth, H = zone.clientHeight;
  const w = Math.min(W, H * r), h = w / r;
  Object.assign(img.style, { width: Math.round(w) + "px", height: Math.round(h) + "px", objectFit: "cover" });
  img.classList.add("attente");
}
// Photo affichée à la plus grande taille possible (2026-12-08, « les photos se mettent-elles toujours à la taille
// maximale ? ») : sans cela, l'image gardait sa taille propre (aperçu de 1 600 px au plus, ou moins pour une petite photo)
// et restait plus petite que la place sur un grand écran ou en plein écran. Les cadres des visages suivent (offset*).
function ajusterImage() {
  const img = $("#vis-img"), zone = $("#vis-cadre");
  if (img.hidden || img.classList.contains("attente")) return;
  const W = img.naturalWidth, H = img.naturalHeight, ZW = zone.clientWidth, ZH = zone.clientHeight;
  if (!W || !H || !ZW || !ZH) return;
  const k = Math.min(ZW / W, ZH / H);
  Object.assign(img.style, { width: Math.floor(W * k) + "px", height: Math.floor(H * k) + "px", objectFit: "" });
}
// Haute définition au zoom (2026-12-08) : aperçu de 4 096 px de la photo affichée, chargé à part puis mis à la place de
// l'aperçu de 1 600 px (même forme : rien ne bouge) ; une fois par photo et par ouverture.
const hd = new Set();
zoom.siAgrandie(async () => {
  const id = courantId, p = id && etat.parId.get(id), img = $("#vis-img");
  if (!p || p.ty !== "i" || hd.has(id)) return;
  hd.add(id);
  try {
    const u = await mini.adresse(id, "c4096x4096", { prioritaire: true });
    if (!u || courantId !== id) return;
    const pre = new Image();
    pre.referrerPolicy = "no-referrer";
    pre.onload = () => { if (courantId === id && !img.hidden) img.src = u; };
    pre.src = u;
  } catch (e) { console.warn("haute définition", e); hd.delete(id); }
});
function placerCadres() {
  ajusterImage();
  const img = $("#vis-img"), o = $("#vis-visages");
  Object.assign(o.style, { left: img.offsetLeft + "px", top: img.offsetTop + "px", width: img.offsetWidth + "px", height: img.offsetHeight + "px" });
}
$("#vis-img").addEventListener("load", () => {
  // photo tournée il y a peu : tant que l'aperçu reçu a encore l'ancienne forme, la rotation reste affichée (audit R5)
  const t = courantId && toursRecents.get(courantId), img = $("#vis-img");
  if (t && !(tourEnAttente && tourEnAttente.p.id === courantId)) {
    const paysage = img.naturalWidth > img.naturalHeight;
    montrerTour(t.k % 2 && paysage === t.paysage ? t.k : 0);
  }
  placerCadres();
});
// grande image en échec chez OneDrive (2026-11-30) : une nouvelle adresse, une fois par photo
let reessaiGrande = null;
$("#vis-img").addEventListener("error", async () => {
  const img = $("#vis-img"), id = courantId, src = img.getAttribute("src");
  if (!id || !src || src !== mini.adresseConnue(id, TAILLE_VISIONNEUSE) || reessaiGrande === id) return;
  reessaiGrande = id;
  mini.oublier(id, TAILLE_VISIONNEUSE);
  const u = await mini.adresse(id, TAILLE_VISIONNEUSE, { prioritaire: true }).catch(() => "");
  if (courantId === id && u) img.src = u;
  else if (courantId === id) message("Cette photo n'a pas pu être chargée (réseau ?) : revenez-y dans un instant, ou touchez « Ouvrir dans OneDrive ».");
});
window.addEventListener("resize", placerCadres);
function fermer() {
  if (photoModifiee) proposerSoiree();
  validerTour();   // photo tournée : rotation enregistrée en fermant
  // comme Google Photos (2026-11-30) : après avoir fait défiler des photos, la grille revient là où est la dernière vue
  if (visSource === "grille" && courantId) {
    const i = liste.findIndex((p) => p.id === courantId);
    const L = i >= 0 && lignes.find((l) => !l.titre && l.debut <= i && i < l.fin);
    if (L && (L.y < conteneur.scrollTop || L.y + L.h > conteneur.scrollTop + conteneur.clientHeight)) {
      conteneur.scrollTop = Math.max(0, L.y - conteneur.clientHeight / 3); dessiner();
    }
  }
  $("#visionneuse").hidden = true; courant = -1; courantId = null;
  if (enPleinEcran()) { if (paysage) { try { screen.orientation.unlock(); } catch { /* rien */ } } sortirPleinEcran(); }   // plein écran et paysage quittés avec la visionneuse
  video.arreter(); video.fermerCoupe(); nommer.fermer();
  zoom.remettre(); zoomPhoto = null;
  precharger([]);   // visionneuse fermée : préchargements abandonnés, images libérées
  if (visSource === "album") albums.apresVisionneuse();
  if ((visSource === "personnes" || visSource === "confirmer") && hautAvantPhoto !== null) {
    const z = $(visSource === "personnes" ? "#vue-personnes" : "#vue-confirmer"), haut = hautAvantPhoto;
    hautAvantPhoto = null;
    z.scrollTop = haut;
    requestAnimationFrame(() => { z.scrollTop = haut; });   // après une éventuelle mise en page (sortie du plein écran)
  }
}
// Visionneuse, filtres, menu, sélection et onglets autres que Photos occupent une entrée d'historique : le bouton
// « retour » d'Android les ferme au lieu de quitter l'application ; les boutons de fermeture reviennent aussi en arrière.
// Ferme le panneau le plus haut (un seul à la fois) : envoi, visionneuse, filtres, menu, puis mode sélection.
function fermerHaut() {
  let ferme = true, fa;
  if (envoi.ouvert()) envoi.fermerEnvoi();
  else if (envoi.lotOuvert()) envoi.fermerEnvoiLot();
  else if (!$("#visionneuse").hidden) fermer();
  else if (!$("#filtres").hidden) { $("#filtres").hidden = true; $("#voile-filtres").hidden = true; }
  else if (!$("#menu").hidden) fermerMenu();
  else if (idees.ouvert()) idees.fermer();
  else if (nommerOuvert()) nommer.fermer();
  else if ((fa = albums.fermerHaut())) {
    // album refermé par « retour » : il n'avait pas d'entrée d'historique, celle de l'onglet est remise (audit I3)
    if (fa === "album" && ongletCourant === "albums") history.pushState("onglet", "");
  }
  // Papiers (document, recherche, dossier) et Musique (choix de liste, recherche, collection) : même principe
  else if ((fa = papiers.fermerHaut())) { if (ongletCourant === "papiers") history.pushState("onglet", ""); }
  else if ((fa = musique.fermerHaut())) { if (ongletCourant === "musique") history.pushState("onglet", ""); }
  else if (modeSelection) sortirSelection();
  else ferme = false;
  if (ferme) reprendre();
  return ferme;
}
function retour() {
  if (history.state === "panneau") history.back();
  else fermerHaut();
}
let retourSilencieux = false;   // retour arrière demandé par le code (menu refermé par une action) : rien d'autre à faire
window.addEventListener("popstate", () => {
  if (retourSilencieux) { retourSilencieux = false; return; }
  if (!fermerHaut() && ongletCourant !== "photos") basculerOnglet("photos", false);
});
$("#btn-fermer-vis").addEventListener("click", retour);
envoi.installer({ retour, sessionAvantAction });
$("#btn-envoyer-vis").addEventListener("click", () => {
  const p = courantId && etat.parId.get(courantId);
  if (!p) { message("Cette photo n'est plus dans OneDrive."); return; }
  if (!operationEnCours) envoi.ouvrirEnvoi(p);
});
// Option « visages à nommer ou à confirmer » (décochée au départ) : montre les cadres des visages sans nom sûr, et le
// bouton « ＋ » pour tracer le cadre d'un visage que la détection a manqué (demande du 2026-11-29).
$("#btn-cadres").addEventListener("click", () => {
  cadres = !cadres;
  $("#vis-visages").classList.toggle("incertains", cadres);
  $("#btn-cadres").classList.toggle("actif", cadres);
  $("#btn-cadres").setAttribute("aria-pressed", String(cadres));
  $("#btn-ajout-visage").hidden = !cadres || $("#vis-img").hidden;
  if (!cadres) modeAjout(false, true);
  const n = $("#vis-visages").querySelectorAll(".cadre.incertain").length;
  message(cadres ? (n ? `${pluriel(n, "visage à nommer ou à confirmer", "visages à nommer ou à confirmer")} : touchez un cadre pour le nommer. « ＋ » pour encadrer un visage oublié.`
    : "Aucun visage à nommer sur cette photo. « ＋ » pour encadrer un visage oublié.") : "Cadres des visages à nommer masqués.", null, null, 3500);
});
// Option « toujours afficher les cadres avec les noms » (demande du 2026-11-29, désactivée au départ, gardée sur
// l'appareil) : tous les visages qui ont un nom (donné ou proposé) restent encadrés pendant le défilement.
function majNomsToujours(oui, avecMessage = false) {
  $("#vis-visages").classList.toggle("tous", oui);
  $("#btn-noms-vis").classList.toggle("actif", oui);
  $("#btn-noms-vis").setAttribute("aria-pressed", String(oui));
  if (avecMessage) message(oui ? "Noms toujours affichés sur les visages." : "Noms affichés seulement au survol (ou à l'appui) du nom.", null, null, 2500);
}
majNomsToujours((() => { try { return localStorage.getItem("pf.nomsToujours") === "1"; } catch { return false; } })());
$("#btn-noms-vis").addEventListener("click", () => {
  const oui = !$("#vis-visages").classList.contains("tous");
  try { localStorage.setItem("pf.nomsToujours", oui ? "1" : "0"); } catch { /* rien */ }
  majNomsToujours(oui, true);
});
// Tracer un cadre : glisser sur la photo (souris ou doigt) ; on choisit ensuite le nom comme pour un autre visage.
const CONSIGNE_TRACE = "Glissez sur la photo pour encadrer le visage.";
function modeAjout(oui, discret = false) {
  const o = $("#vis-visages");
  if (o.classList.contains("dessin") === oui) return;
  // pas de cadre tracé sur une photo tournée à l'écran mais pas encore enregistrée ou refaite par OneDrive (audit R3) :
  // le cadre et l'empreinte du visage seraient pris dans le mauvais sens
  if (oui && (o.style.rotate || (courantId && rotationsEnCours.has(courantId)))) {
    message("Photo tournée : passez à une autre photo puis revenez-y pour encadrer un visage (la rotation s'enregistre d'abord).", null, null, 5000);
    return;
  }
  o.classList.toggle("dessin", oui);
  $("#btn-ajout-visage").classList.toggle("actif", oui);
  if (oui) message(CONSIGNE_TRACE, "Annuler", () => modeAjout(false), 15000);
  else if (!discret) message("Ajout d'un visage annulé.", null, null, 1500);
  else if ($("#toast-texte").textContent === CONSIGNE_TRACE) $("#toast").hidden = true;   // consigne devenue inutile
}
$("#btn-ajout-visage").addEventListener("click", () => modeAjout(!$("#vis-visages").classList.contains("dessin")));
{
  const o = $("#vis-visages");
  let trace = null;
  const point = (e) => [Math.min(1, Math.max(0, (e.clientX - trace.r.left) / trace.r.width)), Math.min(1, Math.max(0, (e.clientY - trace.r.top) / trace.r.height))];
  const cadreDe = (a, b) => [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1])];
  o.addEventListener("pointerdown", (e) => {
    if (!o.classList.contains("dessin")) return;
    e.preventDefault(); e.stopPropagation();
    trace = { r: o.getBoundingClientRect(), id: e.pointerId };
    trace.a = point(e);
    trace.el = el("div", { class: "cadre trace" });
    o.append(trace.el);
    o.setPointerCapture(e.pointerId);
  });
  o.addEventListener("pointermove", (e) => {
    if (!trace || e.pointerId !== trace.id) return;
    const [x, y, w, h] = cadreDe(trace.a, point(e));
    Object.assign(trace.el.style, { left: x * 100 + "%", top: y * 100 + "%", width: w * 100 + "%", height: h * 100 + "%" });
  });
  const fin = (e) => {
    if (!trace || e.pointerId !== trace.id) return;
    const b = cadreDe(trace.a, point(e)), r = trace.r;
    trace.el.remove(); trace = null;
    if (e.type === "pointercancel") return;
    if (b[2] * r.width < 12 || b[3] * r.height < 12) { message("Cadre trop petit : glissez d'un coin du visage au coin opposé.", null, null, 3000); return; }
    const p = courantId && etat.parId.get(courantId);
    if (!p) return;
    modeAjout(false, true);
    nommer.ouvrir(p, { id: J.preparerAjout(p.id, b), nouveau: true, ajout: true, b, nom: null, auto: null, top: [] });
  };
  o.addEventListener("pointerup", fin);
  o.addEventListener("pointercancel", fin);
}
$("#btn-album-vis").addEventListener("click", () => {
  const p = courantId && etat.parId.get(courantId);
  if (p) albums.choisir([p.id], () => $("#btn-album-vis").classList.toggle("actif", albums.contient(p.id)));
});
$("#btn-album-sel").addEventListener("click", () => albums.choisir(choisiesVisibles().map((p) => p.id), () => retour()));
$("#vis-prec").addEventListener("click", () => courant > 0 && ouvrir(courant - 1, -1, true));
$("#vis-suiv").addEventListener("click", () => courant >= 0 && courant < vliste.length - 1 && ouvrir(courant + 1, 1, true));
document.addEventListener("keydown", (e) => {
  // jamais pendant la saisie d'un texte (nom d'un visage…) ni quand une fenêtre (confirmation…) est ouverte
  const saisie = e.target.closest?.("input, textarea, select, [contenteditable]");
  const fenetre = document.querySelector("dialog[open]");
  // touche Suppr (demande du 2026-11-29) : met à la corbeille la photo affichée, ou la sélection dans la grille ;
  // la confirmation habituelle s'ouvre (Suppr une 2e fois ou « Mettre à la corbeille » pour valider, Échap pour annuler)
  if (e.key === "Delete" && !saisie && !fenetre && !e.repeat) {
    if (!$("#visionneuse").hidden) { if (!envoi.ouvert() && !$("#btn-supprimer-vis").disabled) { e.preventDefault(); $("#btn-supprimer-vis").click(); } }
    // sélection : seulement dans la grille des photos, hors écran d'envoi (audit n° 18)
    else if (!$("#appli").hidden && ongletCourant === "photos" && modeSelection && !envoi.lotOuvert() && selection.size && !$("#btn-supprimer-sel").disabled) { e.preventDefault(); $("#btn-supprimer-sel").click(); }
    return;
  }
  if ($("#visionneuse").hidden) return;
  if (envoi.ouvert()) { if (e.key === "Escape") retour(); return; }
  if (saisie || fenetre) return;
  if (e.key === "Escape" && $("#vis-visages").classList.contains("dessin")) { modeAjout(false); return; }
  if (e.key === "Escape") retour();
  if (e.key === "ArrowLeft") $("#vis-prec").click();
  if (e.key === "ArrowRight") $("#vis-suiv").click();
  if ((e.key === "r" || e.key === "R") && !e.ctrlKey && !e.metaKey && !e.altKey && !$("#btn-tourner-vis").hidden) $("#btn-tourner-vis").click();
  if ((e.key === "f" || e.key === "F") && !e.ctrlKey && !e.metaKey && !e.altKey && !$("#btn-plein-ecran").hidden) $("#btn-plein-ecran").click();
});

// ------------------------------------------------------------------ plein écran et paysage (demande du 2026-12-04)
// Plein écran : toute la page passe en plein écran (les messages et la fenêtre « Nommer » restent visibles), la visionneuse
// n'affiche plus que la photo ou la vidéo ; toucher la photo montre ou cache la barre du haut. Paysage (téléphone) :
// plein écran puis écran verrouillé en paysage, comme le permet Android ; un second appui rend l'orientation au téléphone.
// La sortie du plein écran (bouton, retour d'Android, Échap) remet tout comme avant.
const pleinEcranPossible = !!document.documentElement.requestFullscreen;
const paysagePossible = TELEPHONE && pleinEcranPossible && !!screen.orientation?.lock;
$("#btn-plein-ecran").hidden = !pleinEcranPossible;
$("#btn-paysage").hidden = !paysagePossible;
let paysage = false;
const enPleinEcran = () => !!document.fullscreenElement;
async function entrerPleinEcran() {
  if (!enPleinEcran()) await document.documentElement.requestFullscreen({ navigationUI: "hide" });
}
async function sortirPleinEcran() {
  if (enPleinEcran()) await document.exitFullscreen().catch(() => {});
}
function majPleinEcran() {
  const oui = enPleinEcran() && !$("#visionneuse").hidden;
  $("#visionneuse").classList.toggle("plein", oui);
  if (!oui) $("#visionneuse").classList.remove("barre");
  $("#btn-plein-ecran").classList.toggle("actif", oui);
  $("#btn-plein-ecran").setAttribute("aria-pressed", String(oui));
  if (!enPleinEcran()) paysage = false;
  $("#btn-paysage").classList.toggle("actif", paysage);
  $("#btn-paysage").setAttribute("aria-pressed", String(paysage));
  requestAnimationFrame(placerCadres);   // la photo a changé de taille : cadres des visages replacés
}
document.addEventListener("fullscreenchange", majPleinEcran);
window.addEventListener("resize", () => { if (!$("#visionneuse").hidden) requestAnimationFrame(placerCadres); });
$("#btn-plein-ecran").addEventListener("click", async () => {
  try { if (enPleinEcran()) await sortirPleinEcran(); else await entrerPleinEcran(); }
  catch (e) { console.warn("plein écran", e); message("Plein écran impossible sur cet appareil.", null, null, 3000); }
});
$("#btn-paysage").addEventListener("click", async () => {
  try {
    if (paysage) { screen.orientation.unlock(); paysage = false; majPleinEcran(); return; }
    await entrerPleinEcran();
    await screen.orientation.lock("landscape");
    paysage = true;
    majPleinEcran();
  } catch (e) { console.warn("paysage", e); message("Le mode paysage n'est pas possible ici : tournez le téléphone (rotation automatique).", null, null, 4000); }
});
// en plein écran, toucher la photo (ni un visage, ni un bouton, ni les commandes de la vidéo) montre ou cache la barre
$("#vis-cadre").addEventListener("click", (e) => {
  if (!$("#visionneuse").classList.contains("plein") || e.target.closest("button, .cadre, video, #vis-visages.dessin")) return;
  $("#visionneuse").classList.toggle("barre");
});

// ------------------------------------------------------------------ rotation (demande du 2026-12-02)
// ↻ tourne la photo d'un quart de tour à l'écran ; la rotation est enregistrée dans la photo (OneDrive) dès qu'on passe
// à une autre photo ou qu'on ferme la visionneuse (rotation.js). Quatre appuis : retour au départ, rien n'est écrit.
let tourEnAttente = null;   // { p, k }
// audit du 2026-12-02 : rotations en cours d'envoi (↻ et ＋ bloqués sur ces photos, mise à jour automatique retenue),
// et rotations récentes (id → { k, paysage : forme de l'aperçu AVANT }) pour garder l'affichage juste tant que OneDrive
// n'a pas refait ses aperçus
const rotationsEnCours = new Set(), toursRecents = new Map();
function montrerTour(k) {
  const img = $("#vis-img"), o = $("#vis-visages"), zone = $("#vis-cadre");
  let s = 1;
  if (k % 2 && img.offsetWidth && img.offsetHeight) s = Math.min(zone.clientWidth / img.offsetHeight, zone.clientHeight / img.offsetWidth);
  for (const e of [img, o]) { e.style.rotate = k ? k * 90 + "deg" : ""; e.style.scale = k % 2 ? String(Math.round(s * 1000) / 1000) : ""; }
}
$("#btn-tourner-vis").addEventListener("click", () => {
  const p = courantId && etat.parId.get(courantId);
  if (!p || p.ty !== "i") return;
  // avant la lecture des journaux, une rotation faite lors d'une séance précédente serait ignorée (audit R1)
  if (!journauxLus) { message("Un instant : l'application lit encore les rotations déjà faites. Réessayez dans quelques secondes.", null, null, 4000); return; }
  if (rotationsEnCours.has(p.id)) { message("La rotation de cette photo est en cours d'enregistrement : un instant.", null, null, 3000); return; }
  if ($("#vis-visages").classList.contains("dessin")) modeAjout(false, true);
  if (!tourEnAttente || tourEnAttente.p.id !== p.id) tourEnAttente = { p, k: 0, paysage: $("#vis-img").naturalWidth > $("#vis-img").naturalHeight };
  tourEnAttente.k = (tourEnAttente.k + 1) % 4;
  montrerTour(tourEnAttente.k);
  if (!tourEnAttente.k) tourEnAttente = null;
});
// en quittant la photo (autre photo, fermeture) : enregistrement, sans faire attendre
function validerTour() {
  const t = tourEnAttente;
  tourEnAttente = null;
  montrerTour(0);
  if (!t || !t.k || !etat.parId.has(t.p.id) || enSuppression.has(t.p.id)) return;
  enregistrerTour(t.p, t.k, false, t.paysage);
}
async function enregistrerTour(p, k, annulation = false, paysageAvant = null) {
  if (rotationsEnCours.has(p.id)) return;
  rotationsEnCours.add(p.id);
  if (paysageAvant !== null && k % 2) toursRecents.set(p.id, { k, paysage: paysageAvant });
  message(annulation ? "Annulation de la rotation…" : "Enregistrement de la rotation dans OneDrive…", null, null, 6000);
  try {
    // décisions des autres appareils relues juste avant (une rotation faite ailleurs depuis l'ouverture, audit R1)
    await J.charger({ autresSeulement: true }).catch((e) => console.warn("journaux", e));
    const r = await rot.enregistrer(p.id, k);
    // quarts de tour comptés depuis l'orientation d'origine DU FICHIER (o0), pas d'après l'état connu de l'appareil
    const o0 = J.orientationOrigine(p.id) || rot.orientationTournee(r.ancienne, -J.rotationDe(p.id));
    const total = rot.quartsEntre(o0, r.nouvelle);
    J.deciderRotation(p.id, total ?? J.rotationDe(p.id) + k, o0);
    if (k % 2) [p.w, p.h] = [p.h, p.w];
    mini.oublierPhoto(p.id); memoire.oublierPhoto(p.id).catch(() => {});   // aperçus refaits par OneDrive, toutes tailles
    J.appliquer(); donneesChangees(); rafraichirFond();
    noter("rotation", `${annulation ? "Rotation annulée" : "Photo tournée"} : ${p.nom} (${k * 90}° ; orientation ${r.ancienne} → ${r.nouvelle})`, { photos: [p.id] });
    message(annulation ? "Rotation annulée." : "Photo tournée, enregistrée dans OneDrive.", annulation ? null : "Annuler",
      annulation ? null : () => enregistrerTour(p, (4 - k) % 4, true), 10000);
    J.enregistrer().catch((e) => console.warn("journal", e));
  } catch (e) {
    console.warn("rotation", e);
    toursRecents.delete(p.id);
    message(e.type === "format" ? e.message : "Rotation non enregistrée : " + messageErreur(e) + ".", null, null, 10000);
  } finally {
    rotationsEnCours.delete(p.id);
    if (annulation) toursRecents.delete(p.id);
    setTimeout(() => { if (!rotationsEnCours.has(p.id)) toursRecents.delete(p.id); }, 10 * 60000);
  }
}
// balayage sur téléphone
let x0 = null, y0 = null, sensGeste = null;
// Sur une vidéo, le balayage marche partout sauf sur la bande des commandes en bas (barre de lecture), audit I5 ;
// pas de balayage à deux doigts ni sur une photo agrandie (zoom).
// Comme Google Photos (2026-11-30) : la photo suit le doigt pendant le balayage ; tirée vers le bas, elle se ferme.
const bougeants = () => [$("#vis-img"), $("#vis-video"), $("#vis-visages")];
function deplacer(dx, dy) {
  for (const e of bougeants()) { e.style.transition = ""; e.style.translate = dx || dy ? `${dx}px ${dy}px` : ""; }
  $("#visionneuse").style.backgroundColor = dy > 0 ? `rgba(0,0,0,${Math.max(0.35, 1 - dy / 400)})` : "";
}
function relacher() {
  for (const e of bougeants()) { e.style.transition = "translate .15s ease-out"; e.style.translate = ""; }
  $("#visionneuse").style.backgroundColor = "";
}
$("#vis-cadre").addEventListener("touchstart", (e) => {
  const v = e.target.closest("video");
  const surCommandes = v && e.touches[0].clientY > v.getBoundingClientRect().bottom - 70;
  const non = surCommandes || e.touches.length > 1 || zoom.actif() || $("#vis-visages").classList.contains("dessin");
  x0 = non ? null : e.touches[0].clientX; y0 = non ? null : e.touches[0].clientY; sensGeste = null;
}, { passive: true });
$("#vis-cadre").addEventListener("touchmove", (e) => {
  if (x0 == null || e.touches.length > 1 || zoom.actif()) { if (sensGeste) relacher(); x0 = null; return; }
  const dx = e.touches[0].clientX - x0, dy = e.touches[0].clientY - y0;
  if (!sensGeste && Math.hypot(dx, dy) > 12) sensGeste = Math.abs(dx) > Math.abs(dy) ? "h" : dy > 0 ? "b" : "aucun";
  if (sensGeste === "h") deplacer(dx, 0);
  else if (sensGeste === "b") deplacer(0, dy);
}, { passive: true });
$("#vis-cadre").addEventListener("touchend", (e) => {
  if (x0 == null || zoom.actif() || e.touches.length) { x0 = null; if (sensGeste) relacher(); sensGeste = null; return; }
  const dx = e.changedTouches[0].clientX - x0, dy = e.changedTouches[0].clientY - y0; x0 = null;
  const sens = sensGeste; sensGeste = null;
  if (sens === "b" && dy > 110) { deplacer(0, 0); retour(); return; }
  if ((sens === "h" || !sens) && Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy)) { deplacer(0, 0); (dx > 0 ? $("#vis-prec") : $("#vis-suiv")).click(); return; }
  relacher();
});
$("#vis-cadre").addEventListener("touchcancel", () => { x0 = null; sensGeste = null; relacher(); }, { passive: true });
demarrer();
