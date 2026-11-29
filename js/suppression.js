// Mise à la corbeille de OneDrive et restauration (« Annuler », « Restaurer la dernière suppression »).
// OneDrive personnel garde l'élément dans sa corbeille (en principe 30 jours) ; « restore » le remet à sa place avec le
// même identifiant. Traitement par lots de 20 : une coupure en cours de route ne fait pas oublier ce qui a déjà réussi.
// Résultat : { ok, echecs (refusés par OneDrive), nonTentes (pas envoyés ou sans réponse, après une coupure), erreur }.
import { lotRequetes } from "./graph.js";

async function parLots(ids, requete, reussi, progres) {
  const reps = await lotRequetes(ids.map(requete), progres);
  const ok = [], echecs = [], nonTentes = [];
  reps.forEach((r, k) => (!r || r.status === 0 ? nonTentes : reussi(r.status) ? ok : echecs).push(ids[k]));
  return { ok, echecs, nonTentes, erreur: reps.erreur };
}

// 404 : déjà supprimé (par un autre appareil, ou par un essai précédent interrompu) : compté comme réussi.
export const mettreALaCorbeille = (ids, progres) =>
  parLots(ids, (id) => ({ method: "DELETE", url: `/me/drive/items/${id}` }), (s) => s === 204 || s === 404, progres);

export const restaurer = (ids, progres) =>
  parLots(ids, (id) => ({ method: "POST", url: `/me/drive/items/${id}/restore`, body: {} }), (s) => s < 300, progres);
