// Plage de sélection (demande du 2026-11-29) : identifiants des photos de « liste » (les photos VISIBLES, filtres
// appliqués) entre deId et aId, bornes comprises, dans l'ordre de la liste ; null si l'une des deux n'y est pas.
export function idsDePlage(liste, deId, aId) {
  const a = liste.findIndex((p) => p.id === deId), b = liste.findIndex((p) => p.id === aId);
  if (a < 0 || b < 0) return null;
  return liste.slice(Math.min(a, b), Math.max(a, b) + 1).map((p) => p.id);
}
