// Accès à Microsoft Graph (OneDrive personnel de l'utilisateur connecté).
import { jeton, oublierAcces } from "./auth.js";

const GRAPH = "https://graph.microsoft.com/v1.0";
const attendre = (ms) => new Promise((r) => setTimeout(r, ms));

export async function graph(chemin, options = {}) {
  const url = chemin.startsWith("https://") ? chemin : GRAPH + chemin;
  for (let essai = 0; ; essai++) {
    const entetes = { Authorization: "Bearer " + (await jeton()), ...(options.headers || {}) };
    let corps = options.body;
    if (corps && typeof corps === "object" && !(corps instanceof Blob) && !(corps instanceof ArrayBuffer)) {
      corps = JSON.stringify(corps);
      entetes["Content-Type"] = "application/json";
    }
    let r;
    try {
      r = await fetch(url, { method: options.method || "GET", headers: entetes, body: corps,
        signal: AbortSignal.timeout(options.delai || 60000) });
    } catch (e) {
      if (essai < 4) { await attendre(2000 * (essai + 1)); continue; }
      throw e;
    }
    if (r.status === 401 && essai === 0) { oublierAcces(); continue; }
    if ((r.status === 429 || r.status === 503 || r.status === 504) && essai < 5) {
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

// Requêtes groupées (20 au plus par lot, imposé par Graph).
export async function lot(requetes) {
  const sorties = new Array(requetes.length);
  for (let i = 0; i < requetes.length; i += 20) {
    const part = requetes.slice(i, i + 20).map((url, k) => ({ id: String(i + k), method: "GET", url }));
    const r = await graph("/$batch", { method: "POST", body: { requests: part } });
    for (const rep of r.responses) sorties[+rep.id] = rep.status < 300 ? rep.body : null;
  }
  return sorties;
}

// Requêtes quelconques groupées par 20 : [{ method, url, body? }] -> [{ status, body }] dans le même ordre.
export async function lotRequetes(requetes) {
  const sorties = new Array(requetes.length);
  for (let i = 0; i < requetes.length; i += 20) {
    const part = requetes.slice(i, i + 20).map((q, k) => ({
      id: String(i + k), method: q.method, url: q.url,
      ...(q.body !== undefined ? { body: q.body, headers: { "Content-Type": "application/json" } } : {}),
    }));
    const r = await graph("/$batch", { method: "POST", body: { requests: part } });
    for (const rep of r.responses) sorties[+rep.id] = { status: rep.status, body: rep.body };
  }
  return sorties;
}

// Contenu d'un fichier du dossier d'application (via son adresse de téléchargement temporaire).
export async function lireFichierAppli(chemin) {
  // « select » sans « $ » : avec « $select », OneDrive personnel omet l'adresse de téléchargement (vérifié le 2026-11-28)
  const it = await graph(`/me/drive/special/approot:/${encodeURI(chemin)}?select=id,size,eTag,@microsoft.graph.downloadUrl`);
  if (!it["@microsoft.graph.downloadUrl"]) throw new Error(`adresse de téléchargement absente pour ${chemin}`);
  const r = await fetch(it["@microsoft.graph.downloadUrl"], { signal: AbortSignal.timeout(300000) });
  if (!r.ok) throw new Error(`téléchargement ${chemin} : ${r.status}`);
  return { reponse: r, eTag: it.eTag, taille: it.size };
}

export async function lireJsonAppli(chemin, { gz = false } = {}) {
  const { reponse, eTag } = await lireFichierAppli(chemin);
  let flux = reponse.body;
  if (gz) flux = flux.pipeThrough(new DecompressionStream("gzip"));
  const texte = await new Response(flux).text();
  return { donnees: JSON.parse(texte), eTag };
}

export async function ecrireFichierAppli(chemin, contenu, eTag) {
  const entetes = { "Content-Type": "application/octet-stream" };
  if (eTag) entetes["If-Match"] = eTag;
  return graph(`/me/drive/special/approot:/${encodeURI(chemin)}:/content`, { method: "PUT", body: new Blob([contenu]), headers: entetes });
}
