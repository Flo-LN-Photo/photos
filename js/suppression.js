// Mise à la corbeille de OneDrive (récupérable 30 jours) et restauration immédiate (« Annuler »).
// OneDrive personnel garde l'élément dans sa corbeille ; « restore » le remet à sa place avec le même identifiant.
import { lotRequetes } from "./graph.js";

export async function mettreALaCorbeille(ids) {
  const reps = await lotRequetes(ids.map((id) => ({ method: "DELETE", url: `/me/drive/items/${id}` })));
  const ok = [], echecs = [];
  reps.forEach((r, k) => ((r && (r.status === 204 || r.status === 404)) ? ok : echecs).push(ids[k]));   // 404 : déjà supprimé
  return { ok, echecs };
}

export async function restaurer(ids) {
  const reps = await lotRequetes(ids.map((id) => ({ method: "POST", url: `/me/drive/items/${id}/restore`, body: {} })));
  const ok = [], echecs = [];
  reps.forEach((r, k) => ((r && r.status < 300) ? ok : echecs).push(ids[k]));
  return { ok, echecs };
}
