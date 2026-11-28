// Mise à la corbeille de OneDrive et restauration (« Annuler », « Restaurer la dernière suppression »).
// OneDrive personnel garde l'élément dans sa corbeille (en principe 30 jours) ; « restore » le remet à sa place avec le
// même identifiant. Traitement par lots de 20, chacun indépendant : une coupure en cours de route ne fait pas oublier
// ce qui a déjà réussi. Résultat : { ok, echecs, nonTentes } (nonTentes : lots non envoyés après une coupure).
import { lotRequetes } from "./graph.js";

async function parLots(ids, requete, reussi, progres) {
  const ok = [], echecs = [], nonTentes = [];
  for (let i = 0; i < ids.length; i += 20) {
    const part = ids.slice(i, i + 20);
    let reps;
    try { reps = await lotRequetes(part.map(requete)); }
    catch (e) { nonTentes.push(...ids.slice(i)); return { ok, echecs, nonTentes, erreur: e }; }
    reps.forEach((r, k) => (r && reussi(r.status) ? ok : echecs).push(part[k]));
    progres?.(ok.length + echecs.length, ids.length);
  }
  return { ok, echecs, nonTentes };
}

// 404 : déjà supprimé (par un autre appareil, ou par un essai précédent interrompu) : compté comme réussi.
export const mettreALaCorbeille = (ids, progres) =>
  parLots(ids, (id) => ({ method: "DELETE", url: `/me/drive/items/${id}` }), (s) => s === 204 || s === 404, progres);

export const restaurer = (ids, progres) =>
  parLots(ids, (id) => ({ method: "POST", url: `/me/drive/items/${id}/restore`, body: {} }), (s) => s < 300, progres);
