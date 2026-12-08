// Connexion Microsoft (comptes personnels) : OAuth 2.0 « code d'autorisation + PKCE » pour application monopage.
// Aucun secret : l'identifiant d'application n'est pas confidentiel. Les jetons restent sur cet appareil.
import { CONFIG } from "./config.js";

const AUTORITE = "https://login.microsoftonline.com/consumers/oauth2/v2.0";
const PORTEE = "Files.ReadWrite offline_access";
const CLE = "pf.jetons";

// Adresse de retour : le dossier de l'application (la seule inscrite), quelle que soit la page (index.html, ou
// analyse.html depuis le 2026-12-04 : app.js renvoie alors vers la page d'analyse, voir demarrer).
const redirection = () => location.origin + location.pathname.replace(/[^/]*$/, "");
// Page d'analyse seule (appli Android, hors écran) : la connexion est seulement renouvelée, sans rien afficher.
const silencieux = () => { try { return sessionStorage.getItem("pf.apresConnexion") === "analyse"; } catch { return false; } };

function b64url(octets) {
  return btoa(String.fromCharCode(...new Uint8Array(octets))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
function aleatoire(n = 48) {
  return b64url(crypto.getRandomValues(new Uint8Array(n)));
}

function lire() {
  try { return JSON.parse(localStorage.getItem(CLE)) || null; } catch { return null; }
}
function ecrire(j) {
  try { localStorage.setItem(CLE, JSON.stringify(j)); }
  catch { throw new Error("Le navigateur refuse d'enregistrer la connexion (stockage du site désactivé ou navigation privée)."); }
}

// Erreurs de Microsoft les plus courantes, en français (le message d'origine reste dans la console).
function traduire(code, description) {
  console.warn("connexion Microsoft", code, description);
  if (code === "access_denied" || code === "consent_required") return "Connexion annulée ou autorisation refusée : recommencez et acceptez l'accès à OneDrive.";
  if (code === "invalid_grant" || code === "interaction_required") return "La session Microsoft a expiré : reconnectez-vous.";
  if (code === "temporarily_unavailable" || code === "server_error") return "Microsoft ne répond pas pour le moment : réessayez dans quelques minutes.";
  return "Connexion refusée par Microsoft" + (code ? ` (${code})` : "") + ".";
}

async function demanderJeton(params) {
  const corps = new URLSearchParams({ client_id: CONFIG.clientId, scope: PORTEE, ...params });
  const r = await fetch(AUTORITE + "/token", { method: "POST", body: corps });
  const texte = await r.text();
  let j = {};
  try { j = JSON.parse(texte); } catch { /* page d'erreur HTML */ }
  if (!r.ok || !j.access_token) throw Object.assign(new Error(traduire(j.error, j.error_description)), { code: j.error });
  const jetons = { acces: j.access_token, rafraichir: j.refresh_token, expire: Date.now() + (j.expires_in - 120) * 1000 };
  ecrire(jetons);
  return jetons;
}

export async function seConnecter() {
  const verif = aleatoire(48);
  const etat = aleatoire(16);
  const defi = b64url(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verif)));
  try { sessionStorage.setItem("pf.pkce", JSON.stringify({ verif, etat })); }
  catch { throw new Error("Le navigateur refuse d'enregistrer la connexion (stockage du site désactivé ou navigation privée)."); }
  const p = new URLSearchParams({
    client_id: CONFIG.clientId, response_type: "code", redirect_uri: redirection(), response_mode: "query",
    scope: PORTEE, code_challenge: defi, code_challenge_method: "S256", state: etat,
    ...(silencieux() ? { prompt: "none" } : {}),
  });
  // replace : le retour arrière ne ramène pas sur la page de Microsoft
  location.replace(AUTORITE + "/authorize?" + p);
}

// À appeler au démarrage : termine une connexion en cours (retour de Microsoft avec ?code=…).
export async function terminerConnexion() {
  const q = new URLSearchParams(location.search);
  if (!q.has("code") && !q.has("error")) return null;
  history.replaceState(null, "", redirection());
  if (q.has("error")) throw new Error(traduire(q.get("error"), q.get("error_description")));
  const pkce = JSON.parse(sessionStorage.getItem("pf.pkce") || "null");
  sessionStorage.removeItem("pf.pkce");
  if (!pkce || pkce.etat !== q.get("state")) throw new Error("Réponse de connexion inattendue : recommencez.");
  return demanderJeton({ grant_type: "authorization_code", code: q.get("code"), redirect_uri: redirection(), code_verifier: pkce.verif });
}

export function estConnecte() {
  return !!lire()?.rafraichir;
}

let enCours = null;
// Jeton d'accès valide ; renouvelé si besoin. Si la session Microsoft a expiré (24 h pour une application
// monopage), on repasse par la page de connexion, en général sans ressaisir le mot de passe.
export async function jeton() {
  const j = lire();
  if (j && Date.now() < j.expire) return j.acces;
  if (!j?.rafraichir) { await seConnecter(); return new Promise(() => {}); }
  if (!enCours) {
    enCours = demanderJeton({ grant_type: "refresh_token", refresh_token: j.rafraichir })
      .catch(async (e) => {
        if (e.code === "invalid_grant" || e.code === "interaction_required") { await seConnecter(); return new Promise(() => {}); }
        throw e;
      })
      .finally(() => { enCours = null; });
  }
  return (await enCours).acces;
}

// Avant une action longue (suppression ou restauration d'un lot, préparation d'un album, coupe d'une vidéo, envoi
// groupé) : la session doit être valable, sinon la redirection vers Microsoft interromprait l'action en cours (audit
// M5, 2026-11-29). true = prête ; false = session expirée (l'appelant propose de se reconnecter, rien n'est commencé).
export async function sessionPrete() {
  const j = lire();
  if (!j?.rafraichir) return false;
  if (Date.now() < j.expire - 10 * 60000) return true;   // plus de 10 minutes de validité
  try { await demanderJeton({ grant_type: "refresh_token", refresh_token: j.rafraichir }); return true; }
  catch (e) { if (e.code === "invalid_grant" || e.code === "interaction_required") return false; throw e; }
}

// Jeton d'accès refusé par Graph (révoqué, horloge décalée…) : le prochain appel le renouvellera.
export function oublierAcces() {
  const j = lire();
  if (j) { j.expire = 0; ecrire(j); }
}

// Déconnexion complète de cet appareil : jetons et réglages locaux (pf.*), cache des modèles et des empreintes des
// visages (donnée biométrique), puis fermeture de la session Microsoft du navigateur (sinon « Se connecter »
// reconnecterait sans mot de passe). Microsoft renvoie ensuite sur l'accueil de l'application.
export async function seDeconnecter() {
  try { for (const k of Object.keys(localStorage)) if (k.startsWith("pf.")) localStorage.removeItem(k); } catch { /* rien */ }
  try { sessionStorage.clear(); } catch { /* rien */ }
  try { await caches.delete("pf-donnees-v1"); } catch { /* rien */ }
  // papiers épinglés et musique gardée hors ligne (onglets Papiers et Musique), visages découpés (memoire-visages.js)
  for (const c of ["pf-papiers-v1", "pf-musique-v1", "pf-visages-v1"]) { try { await caches.delete(c); } catch { /* rien */ } }
  location.assign(AUTORITE + "/logout?post_logout_redirect_uri=" + encodeURIComponent(redirection()));
}
