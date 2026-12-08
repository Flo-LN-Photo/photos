// Boîte à idées (demande du 2026-11-29) : remarques notées sur un appareil, enregistrées dans le dossier d'application
// OneDrive (idees/<appareil>.json, un fichier par appareil, comme les journaux : aucun conflit d'écriture), puis lues
// par l'assistant sur le PC (scripts/idees.py, qui en fait un fichier Markdown et peut marquer une idée « traitée »).
// Format d'un fichier : { version: 1, appareil, libelle, idees: { id: { texte, date, appareil } },
//                         etats: { id: { etat: "traitee" | "ouverte", date, par, note? } } }
// L'état d'une idée = l'état le plus récent, tous fichiers confondus (une idée peut être marquée traitée ailleurs).
// Copie sur l'appareil (localStorage) : une idée notée hors ligne part au prochain enregistrement réussi.
import { graph, ecrireFichierAppli, lireJsonAppli } from "./graph.js";
import { $, el, quand, appareil, nomAppareil, nommerAppareil, pluriel } from "./outils.js";
import { noter } from "./activite.js";

const ID = appareil();
const FICHIER = `idees/${ID}.json`;
const CLE_LOCALE = "pf.idees";
let mien = lireLocal(), eTag = null, autres = [], charge = false;
let message = () => {}, messageErreur = (e) => String(e), retour = () => {};
export function installer(o) { ({ message, messageErreur, retour } = o); }

function vide() { return { version: 1, appareil: ID, libelle: nomAppareil(), idees: {}, etats: {} }; }
function lireLocal() { try { return JSON.parse(localStorage.getItem(CLE_LOCALE)) || vide(); } catch { return vide(); } }
// copie sur l'appareil : relue et fusionnée avant chaque écriture (deux onglets ne s'effacent pas l'un l'autre, audit M3)
function garderLocal() {
  try {
    const autre = JSON.parse(localStorage.getItem(CLE_LOCALE) || "null");
    if (autre) fusionnerDans(mien, autre);
    localStorage.setItem(CLE_LOCALE, JSON.stringify(mien));
  } catch { /* stockage plein : OneDrive reste la référence */ }
}
// Idée notée hors ligne : renvoyée au démarrage, au retour du réseau et au retour au premier plan (audit I7).
export function reprendre() { if (enAttente()) enregistrer().then(() => { if (ouvert()) afficher(); }).catch(() => {}); }
// changement pas encore écrit dans OneDrive (noté sur l'appareil, effacé après une écriture réussie)
const enAttente = () => { try { return localStorage.getItem(CLE_LOCALE + ".attente") === "1"; } catch { return false; } };
function marquerAttente(oui) { try { oui ? localStorage.setItem(CLE_LOCALE + ".attente", "1") : localStorage.removeItem(CLE_LOCALE + ".attente"); } catch { /* rien */ } }

function fusionnerDans(dest, j) {
  for (const [id, i] of Object.entries(j.idees || {})) if (!dest.idees[id]) dest.idees[id] = i;
  for (const [id, e] of Object.entries(j.etats || {})) if (!dest.etats[id] || e.date > dest.etats[id].date) dest.etats[id] = e;
}

async function charger() {
  let liste = [];
  try {
    const r = await graph("/me/drive/special/approot:/idees:/children?select=name,eTag,@microsoft.graph.downloadUrl&top=200");
    liste = (r.value || []).filter((f) => f.name.endsWith(".json"));
  } catch (e) { if (e.status !== 404) throw e; }
  const lus = [];
  for (const f of liste) {
    try {
      const r = await fetch(f["@microsoft.graph.downloadUrl"], { signal: AbortSignal.timeout(60000) });
      if (!r.ok) throw new Error(String(r.status));
      const j = await r.json();
      if (f.name === ID + ".json") { fusionnerDans(mien, j); eTag = f.eTag; } else lus.push(j);
    } catch (e) { console.warn("idées illisibles", f.name, e); }
  }
  autres = lus;
  charge = true;
  garderLocal();
}

let ecriture = null, aEcrire = false;
async function enregistrer() {
  aEcrire = true;
  marquerAttente(true);
  if (ecriture) return ecriture;
  ecriture = (async () => {
    try {
      while (aEcrire) {
        aEcrire = false;
        mien.libelle = nomAppareil();
        mien.maj = new Date().toISOString();
        try {
          eTag = (await ecrireFichierAppli(FICHIER, JSON.stringify(mien, null, 1), eTag, { creation: !eTag })).eTag || null;
        } catch (e) {
          if (e.status !== 412 && e.status !== 409) throw e;
          // écrit entre-temps depuis cet appareil (autre onglet) : fusion puis nouvel essai
          const { donnees, eTag: t } = await lireJsonAppli(FICHIER);
          fusionnerDans(mien, donnees);
          eTag = (await ecrireFichierAppli(FICHIER, JSON.stringify(mien, null, 1), t)).eTag || null;
        }
        garderLocal();
      }
      marquerAttente(false);
    } catch (e) { aEcrire = true; throw e; } finally { ecriture = null; }
  })();
  return ecriture;
}

// Toutes les idées, de tous les appareils, avec leur état le plus récent.
function toutes() {
  const idees = {}, etats = {};
  for (const j of [mien, ...autres]) {
    for (const [id, i] of Object.entries(j.idees || {})) idees[id] ||= { ...i, deMoi: j === mien };
    for (const [id, e] of Object.entries(j.etats || {})) if (!etats[id] || e.date > etats[id].date) etats[id] = e;
  }
  return Object.entries(idees).map(([id, i]) => ({ id, ...i, etat: etats[id]?.etat || "ouverte", etatInfo: etats[id] }))
    .sort((a, b) => (a.etat === b.etat ? b.date.localeCompare(a.date) : a.etat === "ouverte" ? -1 : 1));
}

async function ajouter() {
  const champ = $("#idee-texte");
  const texte = champ.value.trim();
  if (!texte) { champ.focus(); return; }
  const id = new Date().toISOString().replace(/[-:.TZ]/g, "").slice(0, 14) + "-" + Math.random().toString(36).slice(2, 6);
  mien.idees[id] = { texte, date: new Date().toISOString(), appareil: nomAppareil() };
  noter("idee", `Idée ajoutée (${id}) : ${texte.slice(0, 120)}${texte.length > 120 ? "…" : ""}`);
  garderLocal();
  champ.value = "";
  afficher();
  await sauver("Idée enregistrée dans OneDrive.");
}
async function marquer(id, etat) {
  mien.etats[id] = { etat, date: new Date().toISOString(), par: nomAppareil() };
  noter("idee", `Idée ${id} ${etat === "traitee" ? "marquée traitée" : "rouverte"}`);
  garderLocal();
  afficher();
  await sauver(etat === "traitee" ? "Idée marquée traitée." : "Idée rouverte.");
}
async function sauver(ok) {
  $("#idees-etat").textContent = "Enregistrement…";
  try { await enregistrer(); $("#idees-etat").textContent = ""; message(ok, null, null, 3000); }
  catch (e) {
    console.warn("idées", e);
    $("#idees-etat").textContent = `Pas encore dans OneDrive (${messageErreur(e)}) : gardée sur cet appareil, envoyée au prochain essai.`;
  }
}

// Idées traitées : retirées de la liste (2026-12-08, « une fois qu'une idée est appliquée, il faut la supprimer ») ;
// elles restent dans les fichiers (historique lu sur le PC) et un lien permet de les revoir au besoin.
let voirTraitees = false;
function afficher() {
  const tout = toutes(), ouvertes = tout.filter((i) => i.etat !== "traitee").length, traitees = tout.length - ouvertes;
  const l = voirTraitees ? tout : tout.filter((i) => i.etat !== "traitee");
  $("#idees-liste").replaceChildren(
    el("p", { class: "petit" }, tout.length ? pluriel(ouvertes, "idée en attente", "idées en attente") + "." : "Aucune idée pour le moment.",
      traitees ? el("button", { class: "lien", onclick: () => { voirTraitees = !voirTraitees; afficher(); } },
        voirTraitees ? ` Cacher les ${pluriel(traitees, "traitée", "traitées")}` : ` Revoir les ${pluriel(traitees, "traitée", "traitées")}`) : null),
    ...l.map((i) => el("div", { class: "idee" + (i.etat === "traitee" ? " traitee" : "") },
      el("p", {}, i.texte),
      el("div", { class: "ligne-outils" },
        el("span", { class: "petit" }, `${quand(i.date)} · ${i.appareil || "?"}`
          + (i.etat === "traitee" ? ` · traitée${i.etatInfo?.par ? " (" + i.etatInfo.par + ")" : ""}${i.etatInfo?.note ? " : " + i.etatInfo.note : ""}` : "")),
        el("span", { class: "espace" }),
        i.etat === "traitee" ? el("button", { onclick: () => marquer(i.id, "ouverte") }, "Rouvrir")
          : el("button", { onclick: () => marquer(i.id, "traitee") }, "Marquer traitée")))));
}

export const ouvert = () => !$("#idees").hidden;
export function fermer() { $("#idees").hidden = true; }
export async function ouvrir() {
  history.pushState("panneau", "");
  $("#idees").hidden = false;
  $("#idee-appareil").value = nomAppareil();
  afficher();
  $("#idees-etat").textContent = charge ? "" : "Lecture des idées dans OneDrive…";
  try {
    await charger();
    $("#idees-etat").textContent = "";
    // une idée notée hors ligne n'est pas encore partie : nouvel essai
    if (enAttente()) enregistrer().then(() => afficher()).catch(() => {});
  } catch (e) { $("#idees-etat").textContent = `Idées des autres appareils indisponibles (${messageErreur(e)}).`; }
  afficher();
}
$("#btn-ajouter-idee").addEventListener("click", ajouter);
$("#btn-fermer-idees").addEventListener("click", () => retour());
$("#idee-appareil").addEventListener("change", (e) => {
  const n = e.target.value.trim().slice(0, 40);
  if (n) { nommerAppareil(n); mien.libelle = n; garderLocal(); }
});
