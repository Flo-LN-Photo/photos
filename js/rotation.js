// Rotation des photos (demande du 2026-12-02) : le bouton ↻ de la visionneuse tourne la photo d'un quart de tour (à
// l'écran tout de suite) ; en passant à une autre photo (ou en fermant), la nouvelle orientation est enregistrée DANS
// la photo, dans OneDrive, comme le font OneDrive et Google Photos : seule l'étiquette « Orientation » (EXIF) du JPEG
// change, les pixels ne sont pas réencodés (aucune perte de qualité, noms des personnes et autres informations gardés).
// OneDrive garde la version précédente du fichier (historique des versions) ; « Annuler » remet l'orientation d'avant.
// Les cadres des visages connus suivent (décision « rot:<photo> » du journal, appliquée par journal.js, cadreTourne).
import { graph, envoyerParSession } from "./graph.js";

// --------------------------------------------------------------- étiquette Orientation d'un JPEG
// quart de tour dans le sens des aiguilles d'une montre : nouvelle valeur EXIF (1 à 8, miroirs compris)
const UN_QUART = { 1: 6, 6: 3, 3: 8, 8: 1, 2: 7, 7: 4, 4: 5, 5: 2 };
export function orientationTournee(o, k) {
  let v = UN_QUART[o] ? o : 1;
  for (let i = 0; i < ((k % 4) + 4) % 4; i++) v = UN_QUART[v];
  return v;
}
// nombre de quarts de tour pour passer de l'orientation a à l'orientation b (null si impossible : miroir différent)
export function quartsEntre(a, b) {
  for (let k = 0; k < 4; k++) if (orientationTournee(a, k) === b) return k;
  return null;
}
const estExif =(u, i) => u[i] === 0x45 && u[i + 1] === 0x78 && u[i + 2] === 0x69 && u[i + 3] === 0x66 && u[i + 4] === 0 && u[i + 5] === 0;

// Rend { octets, ancienne, nouvelle } ou null (pas un JPEG, ou EXIF sans étiquette Orientation : non géré ici).
export function tournerJpeg(octets, k) {
  const u = new Uint8Array(octets);
  if (u[0] !== 0xff || u[1] !== 0xd8) return null;
  let i = 2, apresApp0 = 2;
  while (i + 4 <= u.length && u[i] === 0xff) {
    const m = u[i + 1], lg = (u[i + 2] << 8) | u[i + 3];
    if (m === 0xda || m === 0xd9 || lg < 2) break;          // début de l'image : plus d'en-têtes
    if (m === 0xe0) apresApp0 = i + 2 + lg;
    if (m === 0xe1 && lg >= 16 && estExif(u, i + 4)) {
      const t = i + 10, le = u[t] === 0x49;
      const g16 = (o) => (le ? u[o] | (u[o + 1] << 8) : (u[o] << 8) | u[o + 1]);
      const g32 = (o) => (le ? (u[o] | (u[o + 1] << 8) | (u[o + 2] << 16)) + u[o + 3] * 16777216 : u[o] * 16777216 + ((u[o + 1] << 16) | (u[o + 2] << 8) | u[o + 3]));
      if (g16(t + 2) !== 42) return null;
      const ifd = t + g32(t + 4);
      if (ifd + 2 > i + 2 + lg) return null;
      const n = g16(ifd);
      for (let e = 0; e < n; e++) {
        const o = ifd + 2 + e * 12;
        if (o + 12 > i + 2 + lg) return null;
        if (g16(o) === 0x0112) {
          const ancienne = g16(o + 8), nouvelle = orientationTournee(ancienne, k);
          const copie = u.slice();
          if (le) { copie[o + 8] = nouvelle & 0xff; copie[o + 9] = nouvelle >> 8; } else { copie[o + 8] = nouvelle >> 8; copie[o + 9] = nouvelle & 0xff; }
          return { octets: copie, ancienne, nouvelle };
        }
      }
      return null;   // EXIF présent sans Orientation : l'ajouter demanderait de réécrire tout le bloc
    }
    i += 2 + lg;
  }
  // aucun EXIF (photos reçues par WhatsApp, scans…) : petit bloc EXIF avec la seule Orientation, après l'en-tête JFIF
  const nouvelle = orientationTournee(1, k);
  const app1 = Uint8Array.from([0xff, 0xe1, 0x00, 0x22, 0x45, 0x78, 0x69, 0x66, 0x00, 0x00,
    0x4d, 0x4d, 0x00, 0x2a, 0x00, 0x00, 0x00, 0x08, 0x00, 0x01,
    0x01, 0x12, 0x00, 0x03, 0x00, 0x00, 0x00, 0x01, 0x00, nouvelle, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]);
  const copie = new Uint8Array(u.length + app1.length);
  copie.set(u.subarray(0, apresApp0), 0);
  copie.set(app1, apresApp0);
  copie.set(u.subarray(apresApp0), apresApp0 + app1.length);
  return { octets: copie, ancienne: 1, nouvelle };
}

// --------------------------------------------------------------- enregistrement dans OneDrive
// Orientation EXIF lue dans le début d'un JPEG (null si illisible ; 1 si le fichier n'a pas d'EXIF).
export function orientationDe(octets) {
  const r = tournerJpeg(octets, 0);
  return r ? r.ancienne : null;
}

// Rend { octets, ancienne, nouvelle } ; lève une erreur lisible si la photo ne peut pas être tournée ici.
export async function enregistrer(id, k) {
  const it = await graph(`/me/drive/items/${id}?select=id,name,eTag,file,fileSystemInfo,@microsoft.graph.downloadUrl`);
  const ext = (it.name.split(".").pop() || "").toLowerCase();
  if (!/^(jpe?g)$/.test(ext) && it.file?.mimeType !== "image/jpeg") {
    throw Object.assign(new Error("Seules les photos JPEG peuvent être tournées depuis l'application pour l'instant."), { type: "format" });
  }
  const r = await fetch(it["@microsoft.graph.downloadUrl"], { signal: AbortSignal.timeout(120000) });
  if (!r.ok) throw new Error(`téléchargement de la photo : ${r.status}`);
  const res = tournerJpeg(await r.arrayBuffer(), k);
  if (!res) throw Object.assign(new Error("Cette photo ne peut pas être tournée depuis l'application (étiquette d'orientation absente)."), { type: "format" });
  // remplacement du contenu, seulement si la photo n'a pas changé entre-temps (eTag) ; date de modification gardée
  const fsi = it.fileSystemInfo?.lastModifiedDateTime ? { lastModifiedDateTime: it.fileSystemInfo.lastModifiedDateTime } : null;
  try {
    await envoyerParSession(`/me/drive/items/${id}`, new Blob([res.octets], { type: "image/jpeg" }), { comportement: "replace", eTag: it.eTag, fileSystemInfo: fsi });
  } catch (e) {
    // réponse perdue en fin d'envoi (4G, audit R4) : si la photo a changé et porte la nouvelle orientation, c'est fait
    if (await dejaTournee(id, it.eTag, res.nouvelle)) return res;
    throw e;
  }
  return res;
}
async function dejaTournee(id, eTagAvant, attendue) {
  try {
    const it = await graph(`/me/drive/items/${id}?select=id,eTag,@microsoft.graph.downloadUrl`);
    if (it.eTag === eTagAvant) return false;
    const r = await fetch(it["@microsoft.graph.downloadUrl"], { headers: { Range: "bytes=0-131071" }, signal: AbortSignal.timeout(60000) });
    if (!r.ok) return false;
    return orientationDe(await r.arrayBuffer()) === attendue;
  } catch { return false; }
}
