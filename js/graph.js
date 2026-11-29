// Accès à Microsoft Graph (OneDrive personnel de l'utilisateur connecté).
import { jeton, oublierAcces } from "./auth.js";

const GRAPH = "https://graph.microsoft.com/v1.0";
const attendre = (ms) => new Promise((r) => setTimeout(r, ms));
const SURCHARGE = new Set([429, 503, 504]);   // à réessayer plus tard (Retry-After)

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
    let r;
    try {
      r = await fetch(url, { method: methode, headers: entetes, body: corps, signal: AbortSignal.timeout(options.delai || 60000) });
    } catch (e) {
      if (rejouable && essai < 4) { await attendre(2000 * (essai + 1)); continue; }
      throw e;
    }
    if (r.status === 401 && essai === 0) { oublierAcces(); continue; }
    if (SURCHARGE.has(r.status) && essai < 5) {
      await attendre(Math.min(60, +(r.headers.get("Retry-After") || 3)) * 1000);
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
      if (indices.length) await attendre(Math.min(30, delai) * 1000);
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
export async function ecrireFichierAppli(chemin, contenu, eTag, { creation = false } = {}) {
  const entetes = { "Content-Type": "application/octet-stream" };
  if (eTag) entetes["If-Match"] = eTag;
  const condition = !eTag && creation ? "?@microsoft.graph.conflictBehavior=fail" : "";
  return graph(`/me/drive/special/approot:/${encodeURI(chemin)}:/content${condition}`, { method: "PUT", body: new Blob([contenu]), headers: entetes });
}
