// Service worker : met en cache le code de l'application (jamais les photos ni les données) pour démarrer hors ligne.
const VERSION = "pf-2026-11-28h";
const FICHIERS = ["./", "index.html", "styles.css", "manifest.webmanifest", "icones/icone.svg", "icones/icone-192.png", "icones/icone-512.png",
  "js/app.js", "js/auth.js", "js/config.js", "js/graph.js", "js/donnees.js", "js/filtres.js", "js/miniatures.js", "js/stockage.js",
  "js/lieux.js", "js/envoi.js", "js/ecran-envoi.js", "js/suppression.js", "js/journal.js", "js/reconnaissance.js",
  "js/ecran-confirmer.js", "js/reduction.js", "js/visages.js", "js/carte.js", "lieux/villes.json.gz",
  "lib/leaflet/leaflet.js", "lib/leaflet/leaflet.css"];
// onnxruntime-web (15 Mo) n'est pas préchargé : il est mis en cache à sa première utilisation (reconnaissance).
// Les tuiles de la carte (autre site) ne passent jamais par ce service worker : rien n'est mis en cache par l'application.
const DELAI_RESEAU = 3000;   // au-delà, la copie en cache sert (réseau faible) ; le réseau la remplace quand il répond

self.addEventListener("install", (e) => {
  // « reload » : jamais une copie périmée du cache HTTP (10 min sur GitHub Pages) sous le nouveau numéro de version
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(FICHIERS.map((u) => new Request(u, { cache: "reload" })))).then(() => self.skipWaiting()));
});
// Seules les anciennes versions du code sont effacées (« pf-AAAA-… ») : le cache des modèles de reconnaissance
// (« pf-donnees-v1 », 210 Mo téléchargés une fois par appareil) doit survivre aux mises à jour.
self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys().then((cles) => Promise.all(cles.filter((k) => k !== VERSION && /^pf-\d{4}-/.test(k)).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

// Réseau d'abord, revalidé auprès du serveur (« no-cache » : un fichier inchangé coûte un aller-retour, sans mélange de
// versions après une publication) ; la copie en cache sert hors ligne ou si le réseau tarde plus de 3 s.
async function repondre(req) {
  const url = new URL(req.url);
  const cache = await caches.open(VERSION);
  const enCache = await cache.match(req, { ignoreSearch: true });
  const reseau = fetch(req, { cache: "no-cache" }).then(async (r) => {
    if (r.ok && !url.search) {
      // réponse inchangée (même ETag) : pas de réécriture (le wasm fait 15 Mo)
      const memeVersion = enCache && r.headers.get("ETag") && enCache.headers.get("ETag") === r.headers.get("ETag");
      if (!memeVersion) await cache.put(req, r.clone());
    }
    return r;
  });
  if (!enCache) return reseau.catch(async () => (await caches.match("index.html")) || Response.error());
  const delai = new Promise((ok) => setTimeout(() => ok(enCache), DELAI_RESEAU));
  return Promise.race([reseau.catch(() => enCache), delai]);
}
self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== location.origin) return;
  e.respondWith(repondre(e.request));
});
