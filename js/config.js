// Identifiant de l'application inscrite auprès de Microsoft (non confidentiel) et fond de carte. Rien d'autre ici.
export const CONFIG = {
  clientId: "9a24cfcd-7b71-47d0-971f-98a16a14002e",
  dossierPhotos: "Images",
};

// Fond de l'onglet « Carte » : tuiles du serveur officiel d'OpenStreetMap (attribution obligatoire, lien vers la licence).
export const TUILES = {
  url: "https://tile.openstreetmap.org/{z}/{x}/{y}.png",
  attribution: '© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">contributeurs OpenStreetMap</a>',
  zoomMax: 19,
};
