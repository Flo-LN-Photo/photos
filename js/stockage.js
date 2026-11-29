// Petit magasin clé → valeur dans IndexedDB (cache local de chaque appareil).
const NOM = "photos-famille";
let base = null, bloque = false;

function ouvrir() {
  if (base) return base;
  base = new Promise((ok, ko) => {
    const r = indexedDB.open(NOM, 1);
    r.onupgradeneeded = () => r.result.createObjectStore("kv");
    r.onsuccess = () => ok(r.result);
    r.onerror = () => ko(r.error);
  });
  return base;
}

// Déconnexion en cours : plus aucune écriture (une tâche de fond ne doit rien réécrire après l'effacement).
export function bloquer() { bloque = true; }

export async function lire(cle) {
  try {
    const db = await ouvrir();
    return await new Promise((ok, ko) => {
      const r = db.transaction("kv").objectStore("kv").get(cle);
      r.onsuccess = () => ok(r.result);
      r.onerror = () => ko(r.error);
    });
  } catch { return undefined; }
}

export async function ecrire(cle, valeur) {
  if (bloque) return;
  try {
    const db = await ouvrir();
    await new Promise((ok, ko) => {
      const t = db.transaction("kv", "readwrite");
      t.objectStore("kv").put(valeur, cle);
      t.oncomplete = ok;
      t.onerror = () => ko(t.error);
      t.onabort = () => ko(t.error);
    });
  } catch (e) { console.warn("cache local indisponible", e); }
}

export async function vider() {
  try {
    const db = await ouvrir();
    await new Promise((ok, ko) => {
      const t = db.transaction("kv", "readwrite");
      t.objectStore("kv").clear();
      t.oncomplete = ok;
      t.onerror = () => ko(t.error);
      t.onabort = () => ko(t.error);
    });
  } catch (e) {
    // en dernier recours, la base entière est supprimée (sans attendre : la page part ensuite vers Microsoft)
    console.warn("effacement du cache local", e);
    try { indexedDB.deleteDatabase(NOM); } catch { /* rien */ }
  }
}
