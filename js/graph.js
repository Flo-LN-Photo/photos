// Accès à Microsoft Graph (OneDrive personnel de l'utilisateur connecté).
import { jeton, oublierAcces } from "./auth.js";

const GRAPH = "https://graph.microsoft.com/v1.0";
const attendre = (ms) => new Promise((r) => setTimeout(r, ms));
const SURCHARGE = new Set([429, 503, 504]);   // à réessayer plus tard (Retry-After)
// Compteurs pour les mesures du journal d'activité (2026-12-02 : attentes de 10 à 25 s sur le PC, cause à confirmer) :
// refus « trop de demandes » de OneDrive et attente imposée la plus longue, coupures (pas de réponse), requêtes simultanées.
// demandes : nombre de demandes faites à OneDrive (une demande groupée de 20 compte pour 20), pour savoir qui en fait trop.
export const statsReseau = { surcharges: 0, attenteMax: 0, coupures: 0, simultanees: 0, simultaneesMax: 0, parGenre: {}, demandes: 0 };
// Pause commune (2026-12-08 : au PC, « trop de demandes » de 12 h 53 à 13 h 05, attentes imposées jusqu'à 60 s, page
// bloquée 41 s). Avant, seule la demande refusée attendait : les autres continuaient de partir, et Microsoft prolongeait
// le blocage. Maintenant, au premier refus, plus rien ne part vers OneDrive avant la fin du délai indiqué
// (Retry-After), comme Microsoft le recommande. derniereSurcharge sert au préchargement de fond, qui attend plus longtemps.
let pauseJusqua = 0, derniere = 0;
export const derniereSurcharge = () => derniere;
const imposerPause = (s) => { derniere = Date.now(); pauseJusqua = Math.max(pauseJusqua, derniere + s * 1000); };
async function respecterPause() { while (Date.now() < pauseJusqua) await attendre(pauseJusqua - Date.now()); }
const noterSurcharge = (s, genre = "autre") => {
  statsReseau.surcharges++; statsReseau.attenteMax = Math.max(statsReseau.attenteMax, s);
  statsReseau.parGenre[genre] = (statsReseau.parGenre[genre] || 0) + 1;
  imposerPause(s);
};
// genre d'une requête refusée, pour les mesures : écriture de fichier, liste, synchronisation, lot (aperçus…)
const genreDe = (methode, url) => (url.includes("/$batch") ? "lot" : url.includes("/delta") ? "synchro"
  : /\/content|createUploadSession/.test(url) ? (methode === "GET" ? "lecture" : "écriture") : url.includes("/children") ? "liste" : methode === "GET" ? "lecture" : "autre");

// options : method, body, headers, delai (ms), brut (réponse fetch), rejouable (nouvel essai après une coupure réseau ;
// par défaut oui sauf pour POST : une restauration faite puis rejouée serait comptée en échec).
export async function graph(chemin, options = {}) {
  const url = chemin.startsWith("https://") ? chemin : GRAPH + chemin;
  // le jeton ne part que vers Microsoft Graph (les adresses absolues viennent des réponses : nextLink, deltaLink)
  if (!url.startsWith(GRAPH + "/")) throw new Error("Adresse inattendue refusée : " + url.slice(0, 60));
  const methode = options.method || "GET";
  const rejouable = options.rejouable ?? methode !== "POST";
  for (let essai = 0; ; essai++) {
    const entetes = { Authorization: "Bearer " + (await jeton()), ...(options.headers || {}) };
    let corps = options.body;
    if (corps && typeof corps === "object" && !(corps instanceof Blob) && !(corps instanceof ArrayBuffer)) {
      corps = JSON.stringify(corps);
      entetes["Content-Type"] = "application/json";
    }
    await respecterPause();
    statsReseau.demandes += Array.isArray(options.body?.requests) ? options.body.requests.length : 1;
    let r;
    statsReseau.simultanees++;
    statsReseau.simultaneesMax = Math.max(statsReseau.simultaneesMax, statsReseau.simultanees);
    try {
      r = await fetch(url, { method: methode, headers: entetes, body: corps, signal: AbortSignal.timeout(options.delai || 60000) });
    } catch (e) {
      statsReseau.coupures++;
      if (rejouable && essai < 4) { await attendre(2000 * (essai + 1)); continue; }
      throw e;
    } finally { statsReseau.simultanees--; }
    if (r.status === 401 && essai === 0) { oublierAcces(); continue; }
    if (SURCHARGE.has(r.status) && essai < 5) {
      const s = Math.min(60, +(r.headers.get("Retry-After") || 3));
      noterSurcharge(s, genreDe(methode, url));   // pause commune : l'essai suivant attend dans respecterPause
      continue;
    }
    if (!r.ok) {
      // erreur lisible (le détail technique reste dans la console)
      const texte = await r.text();
      let code = "", message = "";
      try { const j = JSON.parse(texte); code = j.error?.code || ""; message = j.error?.message || ""; } catch { /* pas du JSON */ }
      console.warn("Microsoft Graph", r.status, texte.slice(0, 500));
      throw Object.assign(new Error(`OneDrive a répondu ${r.status}${message ? " : " + message : ""}`), { status: r.status, code });
    }
    if (options.brut) return r;
    const type = r.headers.get("Content-Type") || "";
    return type.includes("json") ? r.json() : r;
  }
}

// Requêtes groupées par 20 (limite de Graph) : [{ method, url, body? }] -> [{ status, body }] dans le même ordre.
// Les éléments refusés pour surcharge (429, 503, 504) sont redemandés jusqu'à 3 fois, après le délai indiqué.
// Coupure en cours de route : les réponses déjà obtenues sont gardées, les autres valent { status: 0 } (non tentées)
// et l'erreur est notée dans « sorties.erreur » ; rien de plus n'est envoyé.
export async function lotRequetes(requetes, progres) {
  const sorties = new Array(requetes.length);
  for (let i = 0; i < requetes.length; i += 20) {
    let indices = Array.from({ length: Math.min(20, requetes.length - i) }, (_, k) => i + k);
    for (let essai = 0; indices.length; essai++) {
      const part = indices.map((j) => {
        const q = requetes[j];
        return { id: String(j), method: q.method, url: q.url, ...(q.body !== undefined ? { body: q.body, headers: { "Content-Type": "application/json" } } : {}) };
      });
      const rejouable = part.every((q) => q.method !== "POST");
      let r;
      try { r = await graph("/$batch", { method: "POST", body: { requests: part }, rejouable }); }
      catch (e) {
        for (let j = 0; j < requetes.length; j++) if (!sorties[j]) sorties[j] = { status: 0, body: null };
        sorties.erreur = e;
        return sorties;
      }
      const aRefaire = [];
      let delai = 0;
      for (const rep of r.responses) {
        const j = +rep.id;
        if (SURCHARGE.has(rep.status) && essai < 3) {
          aRefaire.push(j);
          delai = Math.max(delai, +(rep.headers?.["Retry-After"] || rep.headers?.["retry-after"] || 3));
        } else sorties[j] = { status: rep.status, body: rep.body };
      }
      indices = aRefaire;
      // délai indiqué respecté en entier (avant : 30 s au plus, on redemandait trop tôt) ; pause commune à toute l'appli
      if (indices.length) noterSurcharge(Math.min(60, delai), "dans un lot");
    }
    progres?.(Math.min(i + 20, requetes.length), requetes.length);
  }
  return sorties;
}

// Lectures groupées : liste d'adresses -> corps des réponses (null si échec).
export async function lot(adresses) {
  const reps = await lotRequetes(adresses.map((url) => ({ method: "GET", url })));
  return reps.map((r) => (r && r.status < 300 ? r.body : null));
}

// Contenu d'un fichier du dossier d'application (via son adresse de téléchargement temporaire). Abandon après une
// minute sans aucune donnée reçue (et non après une durée totale : le modèle de 166 Mo peut prendre longtemps).
const SILENCE_MAX = 60000;
export async function lireFichierAppli(chemin) {
  // « select » sans « $ » : avec « $select », OneDrive personnel omet l'adresse de téléchargement (vérifié le 2026-11-28)
  const it = await graph(`/me/drive/special/approot:/${encodeURI(chemin)}?select=id,size,eTag,@microsoft.graph.downloadUrl`);
  if (!it["@microsoft.graph.downloadUrl"]) throw new Error(`adresse de téléchargement absente pour ${chemin}`);
  const ctrl = new AbortController();
  let minuterie = setTimeout(() => ctrl.abort(), SILENCE_MAX);
  const relancer = () => { clearTimeout(minuterie); minuterie = setTimeout(() => ctrl.abort(), SILENCE_MAX); };
  let r;
  try { r = await fetch(it["@microsoft.graph.downloadUrl"], { signal: ctrl.signal }); }
  catch (e) { clearTimeout(minuterie); throw e; }
  if (!r.ok) { clearTimeout(minuterie); throw new Error(`téléchargement ${chemin} : ${r.status}`); }
  relancer();
  const surveille = r.body.pipeThrough(new TransformStream({
    transform(morceau, c) { relancer(); c.enqueue(morceau); },
    flush() { clearTimeout(minuterie); },
  }));
  return { reponse: new Response(surveille, { headers: r.headers }), eTag: it.eTag, taille: it.size };
}

export async function lireJsonAppli(chemin, { gz = false } = {}) {
  const { reponse, eTag } = await lireFichierAppli(chemin);
  let flux = reponse.body;
  if (gz) flux = flux.pipeThrough(new DecompressionStream("gzip"));
  const texte = await new Response(flux).text();
  return { donnees: JSON.parse(texte), eTag };
}

// Écriture d'un fichier du dossier d'application. eTag : remplacement conditionnel (If-Match, 412 si quelqu'un a écrit
// entre-temps) ; creation : n'écrit que si le fichier n'existe pas encore (409 sinon).
// Au-delà de 4 Mo (journal d'un appareil qui a analysé beaucoup de photos), OneDrive exige une session d'envoi : même
// règles (If-Match, ou création seulement si absent).
const SIMPLE_MAX = 4 * 1024 * 1024;
export async function ecrireFichierAppli(chemin, contenu, eTag, { creation = false } = {}) {
  const blob = contenu instanceof Blob ? contenu : new Blob([contenu]);
  const adresse = `/me/drive/special/approot:/${encodeURI(chemin)}:`;
  if (blob.size > SIMPLE_MAX) {
    return envoyerParSession(adresse, blob, { comportement: eTag ? "replace" : creation ? "fail" : "replace", eTag });
  }
  const entetes = { "Content-Type": "application/octet-stream" };
  if (eTag) entetes["If-Match"] = eTag;
  const condition = !eTag && creation ? "?@microsoft.graph.conflictBehavior=fail" : "";
  return graph(`${adresse}/content${condition}`, { method: "PUT", body: blob, headers: entetes });
}

// ------------------------------------------------------------------ fichiers hors du dossier d'application
// (albums préparés, copies de vidéos coupées) : jamais d'écrasement d'un fichier existant (« rename » ou « fail »).

// Envoi en session (fichiers > 4 Mo, ou dont le contenu arrive par morceaux). adresse : « /me/drive/items/<id>:/<nom>: »
// ou « /me/drive/special/approot:/<chemin>: ». source : Blob, ou { taille, lire(debut, fin) -> Promise<Uint8Array|Blob> }.
// Morceaux de 10 Mo (multiple de 320 Kio, exigé par OneDrive). progres(envoyes, total).
const MORCEAU = 320 * 1024 * 32;
export async function envoyerParSession(adresse, source, { comportement = "rename", eTag = null, progres = null, signal = null, fileSystemInfo = null } = {}) {
  const taille = source instanceof Blob ? source.size : source.taille;
  const lire = source instanceof Blob ? (a, b) => Promise.resolve(source.slice(a, b)) : source.lire;
  // fileSystemInfo : date de modification d'origine gardée (photo tournée : elle ne remonte pas en tête, audit R6)
  const s = await graph(`${adresse}/createUploadSession`, { method: "POST", rejouable: false,
    body: { item: { "@microsoft.graph.conflictBehavior": comportement, ...(fileSystemInfo ? { fileSystemInfo } : {}) } }, headers: eTag ? { "If-Match": eTag } : {} });
  const url = s.uploadUrl;
  if (!/^https:\/\/[^/]+\.(onedrive\.com|1drv\.com|microsoftpersonalcontent\.com|sharepoint\.com|live\.com)\//.test(url || "")) throw new Error("Adresse d'envoi inattendue.");
  try {
    for (let debut = 0; debut < taille; debut += MORCEAU) {
      if (signal?.aborted) throw new DOMException("Envoi annulé.", "AbortError");
      const fin = Math.min(taille, debut + MORCEAU);
      const morceau = await lire(debut, fin);
      for (let essai = 0; ; essai++) {
        let r;
        try {
          // adresse d'envoi pré-autorisée : jamais de jeton (comme les adresses de téléchargement)
          const limite = AbortSignal.timeout(120000);
          r = await fetch(url, { method: "PUT", headers: { "Content-Range": `bytes ${debut}-${fin - 1}/${taille}` }, body: morceau,
            signal: signal ? AbortSignal.any([signal, limite]) : limite });
        } catch (e) { if (!signal?.aborted && essai < 3) { await attendre(3000 * (essai + 1)); continue; } throw e; }
        if (SURCHARGE.has(r.status) && essai < 5) { await attendre(Math.min(60, +(r.headers.get("Retry-After") || 5)) * 1000); continue; }
        if (!r.ok) throw Object.assign(new Error(`OneDrive a refusé l'envoi (${r.status})`), { status: r.status });
        progres?.(fin, taille);
        if (fin >= taille) return r.status === 200 || r.status === 201 ? r.json() : {};
        break;
      }
    }
  } catch (e) {
    fetch(url, { method: "DELETE" }).catch(() => {});   // session abandonnée : OneDrive la libère
    throw e;
  }
  return {};
}

// Dossier « chemin » à la racine du OneDrive (« Albums/Été 2026 »), créé au besoin, dossier par dossier.
export async function dossierRacine(chemin) {
  let parent = await graph("/me/drive/root?select=id");
  for (const nom of chemin.split("/").filter(Boolean)) {
    try {
      parent = await graph(`/me/drive/items/${parent.id}:/${encodeURIComponent(nom)}?select=id,name,webUrl,folder`);
      if (!parent.folder) throw Object.assign(new Error(`« ${nom} » existe déjà et n'est pas un dossier.`), { status: 409 });
    } catch (e) {
      if (e.status !== 404) throw e;
      parent = await graph(`/me/drive/items/${parent.id}/children`, { method: "POST", rejouable: false,
        body: { name: nom, folder: {}, "@microsoft.graph.conflictBehavior": "fail" } });
    }
  }
  return parent;
}

// Petit fichier (≤ 4 Mo) dans un dossier, sans écraser : un nom déjà pris est renommé par OneDrive.
export function envoyerPetit(dossierId, nom, blob) {
  return graph(`/me/drive/items/${dossierId}:/${encodeURIComponent(nom)}:/content?@microsoft.graph.conflictBehavior=rename`,
    { method: "PUT", body: blob, headers: { "Content-Type": "application/octet-stream" }, rejouable: false });
}

// Copie côté OneDrive (rien ne transite par l'appareil) ; OneDrive la fait en arrière-plan.
export function copierDansDossier(id, dossierId, nom) {
  return graph(`/me/drive/items/${id}/copy?@microsoft.graph.conflictBehavior=rename`, { method: "POST", brut: true, rejouable: false,
    body: { parentReference: { id: dossierId }, name: nom } });
}

// Adresse de téléchargement temporaire d'un fichier (lecture sans jeton, plages d'octets acceptées).
export async function adresseFichier(id) {
  const it = await graph(`/me/drive/items/${id}?select=id,name,size,parentReference,@microsoft.graph.downloadUrl`);
  if (!it["@microsoft.graph.downloadUrl"]) throw new Error("adresse de téléchargement absente");
  return it;
}
