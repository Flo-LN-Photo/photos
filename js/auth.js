// Connexion Microsoft (comptes personnels) : OAuth 2.0 « code d'autorisation + PKCE » pour application monopage.
// Aucun secret : l'identifiant d'application n'est pas confidentiel. Les jetons restent sur cet appareil.
import { CONFIG } from "./config.js";

const AUTORITE = "https://login.microsoftonline.com/consumers/oauth2/v2.0";
const PORTEE = "Files.ReadWrite offline_access";
const CLE = "pf.jetons";

const redirection = () => location.origin + location.pathname.replace(/index\.html$/, "");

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
  try { localStorage.setItem(CLE, JSON.stringify(j)); } catch { /* stockage indisponible */ }
}

async function demanderJeton(params) {
  const corps = new URLSearchParams({ client_id: CONFIG.clientId, scope: PORTEE, ...params });
  const r = await fetch(AUTORITE + "/token", { method: "POST", body: corps });
  const j = await r.json();
  if (!r.ok) throw Object.assign(new Error(j.error_description || j.error || "connexion refusée"), { code: j.error });
  const jetons = { acces: j.access_token, rafraichir: j.refresh_token, expire: Date.now() + (j.expires_in - 120) * 1000 };
  ecrire(jetons);
  return jetons;
}

export async function seConnecter() {
  const verif = aleatoire(48);
  const etat = aleatoire(16);
  const defi = b64url(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verif)));
  sessionStorage.setItem("pf.pkce", JSON.stringify({ verif, etat }));
  const p = new URLSearchParams({
    client_id: CONFIG.clientId, response_type: "code", redirect_uri: redirection(), response_mode: "query",
    scope: PORTEE, code_challenge: defi, code_challenge_method: "S256", state: etat,
  });
  location.assign(AUTORITE + "/authorize?" + p);
}

// À appeler au démarrage : termine une connexion en cours (retour de Microsoft avec ?code=…).
export async function terminerConnexion() {
  const q = new URLSearchParams(location.search);
  if (!q.has("code") && !q.has("error")) return null;
  history.replaceState(null, "", redirection());
  if (q.has("error")) throw new Error(q.get("error_description") || q.get("error"));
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

// Jeton d'accès refusé par Graph (révoqué, horloge décalée…) : le prochain appel le renouvellera.
export function oublierAcces() {
  const j = lire();
  if (j) { j.expire = 0; ecrire(j); }
}

export function seDeconnecter() {
  localStorage.removeItem(CLE);
}
