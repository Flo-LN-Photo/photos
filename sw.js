// Service worker : met en cache le code de l'application (jamais les photos ni les données) pour démarrer hors ligne.
const VERSION = "pf-2026-11-28g";
const FICHIERS = ["./", "index.html", "styles.css", "manifest.webmanifest", "icones/icone.svg", "icones/icone-192.png", "icones/icone-512.png",
  "js/app.js", "js/auth.js", "js/config.js", "js/graph.js", "js/donnees.js", "js/filtres.js", "js/miniatures.js", "js/stockage.js",
  "js/lieux.js", "js/envoi.js", "js/ecran-envoi.js", "js/suppression.js", "js/journal.js", "js/reconnaissance.js",
  "js/ecran-confirmer.js", "js/reduction.js", "js/visages.js", "js/carte.js", "lieux/villes.json.gz",
  "lib/leaflet/leaflet.js", "lib/leaflet/leaflet.css"];
// Les tuiles de la carte (autre site) ne passent jamais par ce service worker : rien n'est mis en cache par l'application.
// onnxruntime-web (15 Mo) n'est pas préchargé : il est mis en cache à sa première utilisation (reconnaissance).

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(FICHIERS)).then(() => self.skipWaiting()));
});
// Seules les anciennes versions du code sont effacées (« pf-AAAA-… ») : le cache des modèles de reconnaissance
// (« pf-donnees-v1 », 210 Mo téléchargés une fois par appareil) doit survivre aux mises à jour.
self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys().then((cles) => Promise.all(cles.filter((k) => k !== VERSION && /^pf-\d{4}-/.test(k)).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});
// Réseau d'abord pour le code de l'application (mises à jour immédiates), cache si hors ligne.
self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== location.origin) return;
  e.respondWith(
    fetch(e.request).then((r) => {
      if (r.ok && !url.search) { const copie = r.clone(); caches.open(VERSION).then((c) => c.put(e.request, copie)); }
      return r;
    }).catch(() => caches.match(e.request, { ignoreSearch: true }).then((r) => r || caches.match("index.html")))
  );
});
