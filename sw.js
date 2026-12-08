// Service worker : met en cache le code de l'application (jamais les photos ni les données) pour démarrer hors ligne.
// Règle de cohérence (audit du 2026-11-28, N4) : une page est servie entièrement par une seule version du code.
//  - Le cache d'une version n'est rempli qu'à l'installation de cette version (jamais pendant l'usage).
//  - La décision « réseau ou cache » est prise une fois, au chargement de la page : si la page vient du cache (réseau
//    absent ou trop lent, 3 s), tous ses fichiers viennent du même cache ; sinon tous du réseau.
//  - Une nouvelle version s'installe en arrière-plan puis attend : l'application propose « Mettre à jour », qui
//    l'active et recharge la page (jamais de changement de version au milieu d'un chargement).
const VERSION = "pf-2026-12-08f";   // même date-lettre que VERSION_APPLI dans js/activite.js
const RESSOURCES = "pf-ressources-v1";   // onnxruntime (15 Mo) : hors version, gardé d'une mise à jour à l'autre
const FICHIERS = ["./", "index.html", "styles.css", "manifest.webmanifest", "icones/icone.svg", "icones/icone-192.png", "icones/icone-512.png",
  "js/app.js", "js/noms.js", "js/ecran-personne.js", "js/propositions.js", "js/auth.js", "js/config.js", "js/graph.js", "js/donnees.js", "js/filtres.js", "js/miniatures.js", "js/stockage.js",
  "js/lieux.js", "js/envoi.js", "js/ecran-envoi.js", "js/suppression.js", "js/journal.js", "js/reconnaissance.js",
  "js/ecran-confirmer.js", "js/reduction.js", "js/visages.js", "js/carte.js", "lieux/villes.json.gz",
  "js/outils.js", "js/idees.js", "js/ecran-albums.js", "js/video.js", "js/mp4.js", "js/ecran-nommer.js", "js/zoom.js", "js/activite.js", "js/analyse-travail.js", "js/prechargement.js", "js/rotation.js", "js/ecran-doublons.js", "js/plage.js", "js/papiers.js", "js/musique.js", "js/memoire-visages.js",
  "lib/leaflet/leaflet.js", "lib/leaflet/leaflet.css", "analyse.html", "js/analyse-seule.js"];
// Les tuiles de la carte, Graph et les photos (autres sites) ne passent jamais par ce service worker.
const DELAI_RESEAU = 3000;
const VERSIONNES = new Set(FICHIERS.map((f) => new URL(f, self.registration.scope).href));
const PAGE = new URL("index.html", self.registration.scope).href;
const pagesEnCache = new Set();   // pages (clients) chargées depuis le cache : leurs fichiers aussi

self.addEventListener("install", (e) => {
  // « reload » : jamais une copie périmée du cache HTTP (10 min sur GitHub Pages) sous le nouveau numéro de version
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(FICHIERS.map((u) => new Request(u, { cache: "reload" })))));
});
// Seules les anciennes versions du code sont effacées (« pf-AAAA-… ») : modèles de reconnaissance (« pf-donnees-v1 »)
// et onnxruntime (« pf-ressources-v1 ») survivent aux mises à jour.
self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys().then((cles) => Promise.all(cles.filter((k) => k !== VERSION && /^pf-\d{4}-/.test(k)).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});
self.addEventListener("message", (e) => { if (e.data?.type === "activer") self.skipWaiting(); });

const attendre = (ms) => new Promise((ok) => setTimeout(ok, ms));

// page d'analyse seule (appli Android, 2026-12-04) : sa propre copie, jamais index.html à sa place
const ANALYSE = new URL("analyse.html", self.registration.scope).href;
async function navigation(e) {
  const page = new URL(e.request.url).pathname.endsWith("/analyse.html") ? ANALYSE : PAGE;
  const enCache = await (await caches.open(VERSION)).match(page);
  const reseau = fetch(e.request, { cache: "no-cache" }).then((r) => (r.ok ? r : Promise.reject(new Error(String(r.status)))));
  if (!enCache) return reseau.catch(() => Response.error());
  const gagnant = await Promise.race([reseau.then((r) => ({ r, cache: false })).catch(() => ({ r: enCache, cache: true })),
    attendre(DELAI_RESEAU).then(() => ({ r: enCache, cache: true }))]);
  if (gagnant.cache && e.resultingClientId) pagesEnCache.add(e.resultingClientId);
  return gagnant.r;
}

async function fichierVersionne(e) {
  const cache = await caches.open(VERSION);
  if (pagesEnCache.has(e.clientId)) return (await cache.match(e.request, { ignoreSearch: true })) || fetch(e.request);
  try { return await fetch(e.request, { cache: "no-cache" }); }   // réseau, comme la page ; pas d'écriture au cache
  catch { return (await cache.match(e.request, { ignoreSearch: true })) || Response.error(); }
}

async function ressource(e) {   // autres fichiers du site (onnxruntime) : réseau d'abord, copie gardée hors version
  const url = new URL(e.request.url);
  const cache = await caches.open(RESSOURCES);
  const enCache = await cache.match(e.request, { ignoreSearch: true });
  if (enCache && pagesEnCache.has(e.clientId)) return enCache;
  try {
    const r = await fetch(e.request, { cache: "no-cache" });
    const meme = enCache && r.headers.get("ETag") && enCache.headers.get("ETag") === r.headers.get("ETag");
    if (r.ok && !url.search && !meme) await cache.put(e.request, r.clone());
    return r;
  } catch { return enCache || Response.error(); }
}

self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== location.origin) return;
  if (e.request.mode === "navigate") e.respondWith(navigation(e));
  else if (VERSIONNES.has(url.origin + url.pathname)) e.respondWith(fichierVersionne(e));
  else e.respondWith(ressource(e));
});
