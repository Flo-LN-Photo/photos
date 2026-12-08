// Analyse seule (2026-12-04) : page sans grille (analyse.html), ouverte hors écran par la petite appli Android
// « Photos famille - analyse » pour reconnaître les visages des NOUVELLES photos appli fermée, en Wi-Fi et en charge.
// Même travail que l'analyse de fond de l'application (app.js, analyseFondSeul) : données, journaux des appareils,
// photos pas encore analysées, mêmes modèles et mêmes règles (reconnaissance.js), résultats dans le journal de cet
// appareil (journaux/<appareil>.json), lignes au journal d'activité. Rien d'autre : ni nommage, ni suppression.
//  - Conditions (Wi-Fi, charge) : demandées à l'appli Android avant chaque photo (window.PhotosFond.conditions()) ;
//    sans l'appli (essai dans un navigateur), aucune condition.
//  - Heure limite : window.PhotosFond.limite() (ou paramètre « fin », en millisecondes) ; l'analyse s'arrête avant,
//    journal écrit.
//  - Fin : window.PhotosFond.fin(JSON) avec { etat: "ok" | "connexion" | "erreur" | "arret", analysees, restantes, message }.
//  - Connexion : faite une fois dans l'appli Android (application complète) ; ici seulement renouvelée sans rien
//    afficher (prompt=none, voir auth.js) ; si Microsoft demande quelque chose, fin « connexion ».
import * as auth from "./auth.js";
import { etat, charger, synchroniser, apresConstruction } from "./donnees.js";
import * as J from "./journal.js";
import * as R from "./reconnaissance.js";
import * as N from "./noms.js";
import * as cache from "./stockage.js";
import { noter, envoyer as envoyerActivite } from "./activite.js";
import { nomAppareil, nommerAppareil, LIBELLE_DEFAUT, pluriel } from "./outils.js";

const pont = window.PhotosFond || null;   // interface de l'appli Android (absente dans un navigateur)
const q = new URLSearchParams(location.search);
const limite = (() => { try { return Number(pont?.limite()) || Number(q.get("fin")) || Date.now() + 3 * 3600e3; } catch { return Date.now() + 3 * 3600e3; } })();
const MARGE = 60000;   // dernière minute : plus de nouvelle photo, le journal est écrit
let arret = false;
window.pfArreter = () => { arret = true; };   // appelé par l'appli Android (conditions perdues, fin du temps permis)

const ligne = document.getElementById("etat");
function etatTexte(t) {
  if (ligne) ligne.textContent = t;
  try { pont?.etat(String(t)); } catch { /* rien */ }
}
let termine = false;
function fin(r) {
  if (termine) return;
  termine = true;
  etatTexte(r.message || r.etat);
  try { pont ? pont.fin(JSON.stringify(r)) : console.log("fin de l'analyse", r); } catch (e) { console.warn(e); }
}
function conditions() {
  if (arret) return "arrêt demandé";
  if (Date.now() > limite - MARGE) return "temps permis écoulé";
  try { return pont ? String(pont.conditions() || "") : ""; } catch { return ""; }
}
const coupure = (e) => !navigator.onLine || ["TypeError", "TimeoutError", "AbortError"].includes(e?.name) || [0, 429, 503, 504].includes(e?.status);
const texteErreur = (e) => String(e?.message || e || "erreur").slice(0, 200);

const ECHECS_MAX = 3;   // comme app.js : une photo en échec pendant 3 séances est écartée

async function connexion() {
  // retour de Microsoft (app.js renvoie ici avec ?connexion=ok|erreur)
  if (q.get("connexion") === "erreur") return "Reconnexion à Microsoft impossible sans vous : ouvrez l'appli et reconnectez-vous.";
  if (!auth.estConnecte()) return "Pas encore connecté : ouvrez l'appli et connectez-vous à Microsoft.";
  if (await auth.sessionPrete()) return "";
  // session expirée (24 h) : renouvelée sans rien afficher si Microsoft se souvient du compte, une fois par lancement
  if (q.get("connexion") === "ok") return "Reconnexion à Microsoft refusée : ouvrez l'appli et reconnectez-vous.";
  await auth.seConnecter();   // part vers Microsoft (prompt=none), revient par index.html puis ici
  return new Promise(() => {});
}

async function demarrer() {
  try { sessionStorage.setItem("pf.apresConnexion", "analyse"); } catch { /* rien */ }
  if (pont && nomAppareil() === LIBELLE_DEFAUT) nommerAppareil(LIBELLE_DEFAUT + " (analyse de fond)");
  const pasConnecte = await connexion();
  if (pasConnecte) { fin({ etat: "connexion", message: pasConnecte }); return; }
  // Même verrou que l'analyse de l'application (app.js) : l'appli Photos affichée dans l'appli Android partage cet
  // appareil ; le 2026-12-07, les deux analysaient les mêmes 107 photos en même temps (OneDrive « trop de demandes »).
  // Analyse déjà en cours dans l'application : rien ici ; sinon l'application attend la fin de celle-ci.
  if (!navigator.locks?.request) { await travail(); return; }
  const libre = await navigator.locks.request("pf-analyse-visages", { ifAvailable: true }, async (v) => {
    if (!v) return false;
    await travail();
    return true;
  });
  if (!libre) fin({ etat: "arret", analysees: 0, message: "Analyse déjà en cours dans l'application ouverte." });
}

async function travail() {
  etatTexte("Lecture des données…");
  await charger(etatTexte);
  etatTexte("Nouvelles photos de OneDrive…");
  await synchroniser(etatTexte);
  await N.charger().catch((e) => console.warn("noms.json", e));
  etatTexte("Lecture des journaux des appareils…");
  await J.charger();
  apresConstruction.push(() => J.appliquer());
  J.appliquer();

  const echecs = (await cache.lire("echecsAnalyse")) || {};
  const aFaire = etat.photos.filter((p) => !p.cat && p.ty === "i" && !p.q && !J.dejaAnalysee(p.id) && (echecs[p.id] || 0) < ECHECS_MAX);
  // cadres tracés sur des photos supprimées depuis : jamais complétés, ils ne doivent pas faire charger les modèles
  const ajouts = J.ajoutsSansEmpreinte().filter((a) => etat.parId.has(a.photo)).length;
  if (!aFaire.length && !ajouts) { fin({ etat: "ok", analysees: 0, restantes: 0, message: "Aucune nouvelle photo à analyser." }); return; }
  const pause = conditions();
  if (pause) { fin({ etat: "arret", analysees: 0, restantes: aFaire.length, message: "Pas commencé : " + pause }); return; }

  noter("analyse", `Analyse de fond (appli Android) lancée : ${pluriel(aFaire.length, "photo", "photos")} à analyser`);
  let n = 0, coupures = 0, dernier = Date.now(), raison = "";
  const publier = async () => { await J.enregistrer({ maintenant: true }).catch((e) => console.warn("journal", e)); dernier = Date.now(); };
  try {
    if (!R.pret()) await R.preparer((t) => etatTexte(t ? "Préparation de la reconnaissance — " + t : "Préparation de la reconnaissance…"));
    await completerAjouts();
    await R.majReferences().catch((e) => console.warn("références", e));
    for (const p of aFaire) {
      raison = conditions();
      if (raison) break;
      if (J.dejaAnalysee(p.id)) continue;   // faite entre-temps par un autre appareil
      etatTexte(`Analyse des visages : ${n + 1} / ${aFaire.length} photos`);
      try {
        J.ajouterAnalyse(p.id, await R.analyser(p));
        n++; coupures = 0;
        if (echecs[p.id]) { delete echecs[p.id]; await cache.ecrire("echecsAnalyse", echecs); }
      } catch (e) {
        console.warn("analyse", p.nom, e);
        if (coupure(e)) { if (++coupures >= 3) { raison = "coupure du réseau (" + texteErreur(e) + ")"; break; } }
        else { echecs[p.id] = (echecs[p.id] || 0) + 1; await cache.ecrire("echecsAnalyse", echecs); }
        continue;
      }
      if (n % 50 === 0 || Date.now() - dernier > 120000) {
        await publier();
        if (n % 50 === 0) await J.charger({ autresSeulement: true }).catch(() => {});
      }
    }
  } catch (e) {
    console.warn("reconnaissance", e);
    raison = "reconnaissance indisponible : " + texteErreur(e);
  }
  if (J.aEnregistrer()) await publier();
  const restantes = aFaire.filter((p) => !J.dejaAnalysee(p.id)).length;
  const erreur = /indisponible|coupure/.test(raison);
  noter(erreur ? "erreur" : "analyse", `Analyse de fond (appli Android) terminée : ${pluriel(n, "photo analysée", "photos analysées")}`
    + (restantes ? `, ${restantes} restantes` : "") + (raison ? ` ; ${raison}` : ""));
  await Promise.race([envoyerActivite().catch(() => {}), new Promise((ok) => setTimeout(ok, 20000))]);
  fin({ etat: erreur ? "erreur" : raison ? "arret" : "ok", analysees: n, restantes,
    message: `${pluriel(n, "photo analysée", "photos analysées")}` + (restantes ? `, ${restantes} restantes` : "") + (raison ? ` (${raison})` : "") });
}

// Empreinte des visages encadrés à la main (même travail que completerAjouts d'app.js).
async function completerAjouts() {
  if (!R.pret()) return;
  let n = 0;
  for (const a of J.ajoutsSansEmpreinte()) {
    if (conditions()) break;
    const p = etat.parId.get(a.photo);
    if (!p) continue;
    let e;
    try { e = await R.empreinteCadre(p, a.b); }
    catch (err) { if (coupure(err)) break; console.warn("empreinte d'un visage ajouté", err); e = null; }
    if (e === undefined) continue;
    J.completerEmpreinte(a.cle, e ? R.enBase64(e) : null);
    n++;
  }
  if (n) etatTexte(`Apprentissage : ${n} visages encadrés à la main`);
}

demarrer().catch(async (e) => {
  console.warn("analyse seule", e);
  if (J.aEnregistrer()) await J.enregistrer({ maintenant: true }).catch(() => {});
  noter("erreur", "Analyse de fond (appli Android) : " + texteErreur(e));
  await Promise.race([envoyerActivite().catch(() => {}), new Promise((ok) => setTimeout(ok, 15000))]);
  fin({ etat: coupure(e) ? "arret" : "erreur", analysees: 0, message: texteErreur(e) });
});
