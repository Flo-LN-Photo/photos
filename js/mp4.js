// Coupe d'une vidéo MP4 / MOV sans la réencoder (demande du 2026-11-29) : on garde les images et le son d'origine
// entre le début et la fin choisis, et on écrit un nouveau fichier (la vidéo d'origine n'est jamais modifiée).
// Principe : lire la table des échantillons (boîte « moov »), choisir les échantillons de la plage, réécrire une table
// pour eux seuls, puis recopier leurs octets à la suite. Une vidéo ne peut commencer que sur une image clé : le début
// est avancé à l'image clé précédente (en général moins d'une seconde avant, sur un téléphone).
// Lecture par plages d'octets (Range) : seuls l'en-tête et les octets de la plage gardée sont téléchargés.
// Formats : MP4, MOV, 3GP non fragmentés (ceux des téléphones). Fichier fragmenté (« moof ») : refusé.

const CONTENEURS = new Set(["moov", "trak", "mdia", "minf", "stbl", "edts", "dinf"]);
const TABLES = new Set(["stts", "ctts", "stss", "stsc", "stsz", "stz2", "stco", "co64", "sdtp", "sgpd", "sbgp", "cslg", "stps", "saiz", "saio", "subs", "padb", "stsh"]);

const u32 = (v, o) => v.getUint32(o);
const u64 = (v, o) => v.getUint32(o) * 2 ** 32 + v.getUint32(o + 4);
const type4 = (b, o) => String.fromCharCode(b[o], b[o + 1], b[o + 2], b[o + 3]);

// ------------------------------------------------------------------ lecture par plages
export function lecteur(url, arret = null) {   // arret : AbortSignal (bouton « Arrêter »)
  let adresse = url;
  return {
    async lire(debut, fin) {   // [debut, fin[ ; un serveur peut rendre moins que demandé : on redemande la suite
      const out = new Uint8Array(fin - debut);
      let n = 0;
      let essais = 0;
      while (debut + n < fin) {
        let r;
        const signal = arret ? AbortSignal.any([arret, AbortSignal.timeout(120000)]) : AbortSignal.timeout(120000);
        try { r = await fetch(adresse, { headers: { Range: `bytes=${debut + n}-${fin - 1}` }, signal }); }
        catch (e) {   // coupure passagère : jusqu'à 3 nouveaux essais (jamais après « Arrêter »)
          if (arret?.aborted || ++essais > 3) throw e;
          await new Promise((ok) => setTimeout(ok, 1500 * essais));
          continue;
        }
        // 200 = le serveur ignore la demande de plage : on n'avale pas tout le fichier (audit M9)
        if (r.status !== 206) { r.body?.cancel().catch(() => {}); throw Object.assign(new Error(`lecture de la vidéo par morceaux impossible (${r.status})`), { status: r.status }); }
        const b = new Uint8Array(await r.arrayBuffer());
        if (!b.length) throw new Error("lecture de la vidéo : réponse vide");
        const k = Math.min(b.length, fin - debut - n);
        out.set(b.subarray(0, k), n);
        n += k;
      }
      return out;
    },
    changer(u) { adresse = u; },
  };
}

// Boîtes du premier niveau : [{ type, debut, taille, entete }]
async function boitesRacine(L, tailleFichier) {
  const out = [];
  let o = 0;
  while (o + 8 <= tailleFichier) {
    const h = await L.lire(o, Math.min(tailleFichier, o + 16));
    const v = new DataView(h.buffer, h.byteOffset, h.byteLength);
    let taille = u32(v, 0), entete = 8;
    const type = type4(h, 4);
    if (taille === 1) { taille = u64(v, 8); entete = 16; } else if (taille === 0) taille = tailleFichier - o;
    if (taille < entete) throw new Error("fichier vidéo abîmé");
    out.push({ type, debut: o, taille, entete });
    o += taille;
  }
  return out;
}

// Arbre d'une boîte (seuls les conteneurs utiles sont détaillés ; le reste est gardé en octets bruts).
function analyser(b, debut = 0, fin = b.length) {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const enfants = [];
  let o = debut;
  while (o + 8 <= fin) {
    let taille = u32(v, o), entete = 8;
    const type = type4(b, o + 4);
    if (taille === 1) { taille = u64(v, o + 8); entete = 16; } else if (taille === 0) taille = fin - o;
    if (taille < entete || o + taille > fin) throw new Error("table de la vidéo illisible");
    const n = { type, brut: b.subarray(o, o + taille), corps: b.subarray(o + entete, o + taille) };
    if (CONTENEURS.has(type)) n.enfants = analyser(b, o + entete, o + taille);
    enfants.push(n);
    o += taille;
  }
  return enfants;
}
const trouver = (n, ...chemin) => chemin.reduce((x, t) => x?.enfants?.find((e) => e.type === t), n);
const dv = (c) => new DataView(c.buffer, c.byteOffset, c.byteLength);

// ------------------------------------------------------------------ table des échantillons d'une piste
function echantillons(trak) {
  const stbl = trouver(trak, "mdia", "minf", "stbl");
  const mdhd = trouver(trak, "mdia", "mdhd").corps, hm = dv(mdhd);
  const echelle = mdhd[0] === 1 ? u32(hm, 20) : u32(hm, 12);
  const hdlr = trouver(trak, "mdia", "hdlr").corps;
  const genre = type4(hdlr, 8);
  const t = (k) => stbl.enfants.find((e) => e.type === k)?.corps;
  // tailles
  let tailles;
  if (t("stsz")) {
    const c = t("stsz"), w = dv(c), fixe = u32(w, 4), n = u32(w, 8);
    tailles = new Float64Array(n);
    for (let i = 0; i < n; i++) tailles[i] = fixe || u32(w, 12 + 4 * i);
  } else if (t("stz2")) {
    const c = t("stz2"), w = dv(c), bits = c[7], n = u32(w, 8);
    tailles = new Float64Array(n);
    for (let i = 0; i < n; i++) tailles[i] = bits === 16 ? w.getUint16(12 + 2 * i) : bits === 8 ? c[12 + i] : (c[12 + (i >> 1)] >> (i & 1 ? 0 : 4)) & 15;
  } else throw new Error("table des tailles absente");
  const n = tailles.length;
  // décalages des blocs
  let blocs;
  if (t("stco")) { const w = dv(t("stco")), k = u32(w, 4); blocs = new Float64Array(k); for (let i = 0; i < k; i++) blocs[i] = u32(w, 8 + 4 * i); }
  else if (t("co64")) { const w = dv(t("co64")), k = u32(w, 4); blocs = new Float64Array(k); for (let i = 0; i < k; i++) blocs[i] = u64(w, 8 + 8 * i); }
  else throw new Error("table des blocs absente");
  // échantillons par bloc -> position de chaque échantillon
  const positions = new Float64Array(n), descr = new Uint32Array(n);
  {
    const w = dv(t("stsc")), k = u32(w, 4);
    let s = 0;
    for (let e = 0; e < k; e++) {
      const premier = u32(w, 8 + 12 * e) - 1, parBloc = u32(w, 12 + 12 * e), d = u32(w, 16 + 12 * e);
      const dernier = e + 1 < k ? u32(w, 8 + 12 * (e + 1)) - 1 : blocs.length;
      for (let b = premier; b < dernier && s < n; b++) {
        let o = blocs[b];
        for (let j = 0; j < parBloc && s < n; j++, s++) { positions[s] = o; descr[s] = d; o += tailles[s]; }
      }
    }
    if (s < n) throw new Error("table des blocs incomplète");
  }
  // instants de décodage et durées
  const dts = new Float64Array(n), durees = new Float64Array(n);
  {
    const w = dv(t("stts")), k = u32(w, 4);
    let s = 0, temps = 0;
    for (let e = 0; e < k; e++) {
      const c = u32(w, 8 + 8 * e), d = u32(w, 12 + 8 * e);
      for (let j = 0; j < c && s < n; j++, s++) { dts[s] = temps; durees[s] = d; temps += d; }
    }
    for (; s < n; s++) { dts[s] = temps; durees[s] = 0; }
  }
  // décalages de composition (images B)
  let cts = null, ctsV1 = false;
  if (t("ctts")) {
    const c = t("ctts"), w = dv(c), k = u32(w, 4);
    ctsV1 = c[0] === 1;
    cts = new Float64Array(n);
    let s = 0;
    for (let e = 0; e < k; e++) {
      const cnt = u32(w, 8 + 8 * e), off = ctsV1 ? w.getInt32(12 + 8 * e) : u32(w, 12 + 8 * e);
      for (let j = 0; j < cnt && s < n; j++, s++) cts[s] = off;
    }
  }
  // images clés (sans table : toutes)
  let cles = null;
  if (t("stss")) { const w = dv(t("stss")), k = u32(w, 4); cles = new Set(); for (let i = 0; i < k; i++) cles.add(u32(w, 8 + 4 * i) - 1); }
  return { genre, echelle, n, tailles, positions, descr, dts, durees, cts, ctsV1, cles };
}

// ------------------------------------------------------------------ écriture
class Ecrivain {
  constructor() { this.parts = []; this.n = 0; }
  octets(b) { this.parts.push(b); this.n += b.length; }
  u8(x) { this.octets(Uint8Array.of(x)); }
  u32(x) { const b = new Uint8Array(4); new DataView(b.buffer).setUint32(0, x); this.octets(b); }
  i32(x) { const b = new Uint8Array(4); new DataView(b.buffer).setInt32(0, x); this.octets(b); }
  u64(x) { this.u32(Math.floor(x / 2 ** 32)); this.u32(x % 2 ** 32); }
  tout() { const b = new Uint8Array(this.n); let o = 0; for (const p of this.parts) { b.set(p, o); o += p.length; } return b; }
}
function boite(type, contenu) {
  const w = new Ecrivain();
  w.u32(8 + contenu.length);
  w.octets(Uint8Array.from(type, (c) => c.charCodeAt(0)));
  w.octets(contenu);
  return w.tout();
}
function pleine(type, version, drapeaux, remplir) {
  const w = new Ecrivain();
  w.u8(version); w.u8((drapeaux >> 16) & 255); w.u8((drapeaux >> 8) & 255); w.u8(drapeaux & 255);
  remplir(w);
  return boite(type, w.tout());
}
// copie d'une boîte de durée (mvhd, tkhd, mdhd) avec une nouvelle durée, même version
function avecDuree(n, duree) {
  const c = n.corps.slice(), w = dv(c), v1 = c[0] === 1;
  const o = n.type === "mvhd" || n.type === "mdhd" ? (v1 ? 24 : 16) : (v1 ? 28 : 20);
  if (v1) { w.setUint32(o, Math.floor(duree / 2 ** 32)); w.setUint32(o + 4, duree % 2 ** 32); } else w.setUint32(o, Math.min(duree, 2 ** 32 - 1));
  return boite(n.type, c);
}
function serialiser(n, remplacer) {
  const r = remplacer(n);
  if (r !== undefined) return r;   // null : boîte retirée
  if (!n.enfants) return n.brut;
  const parts = n.enfants.map((e) => serialiser(e, remplacer)).filter(Boolean);
  const w = new Ecrivain();
  for (const p of parts) w.octets(p);
  return boite(n.type, w.tout());
}

// ------------------------------------------------------------------ préparation d'une coupe
// Rend { taille, lire(debut, fin), debutReel, finReelle } : de quoi écrire le nouveau fichier par morceaux.
export async function preparerCoupe(L, tailleFichier, debutS, finS) {
  const racine = await boitesRacine(L, tailleFichier);
  if (racine.some((b) => b.type === "moof")) throw new Error("vidéo fragmentée : coupe non prise en charge");
  const bm = racine.find((b) => b.type === "moov");
  if (!bm) throw new Error("ce fichier n'est pas une vidéo MP4 ou MOV lisible");
  if (bm.taille > 200e6) throw new Error("table de la vidéo trop grande");
  const moovOctets = await L.lire(bm.debut, bm.debut + bm.taille);
  const moov = { type: "moov", enfants: analyser(moovOctets, bm.entete, bm.taille) };
  if (trouver(moov, "mvex")) throw new Error("vidéo fragmentée : coupe non prise en charge");
  const bf = racine.find((b) => b.type === "ftyp");
  const ftyp = bf ? await L.lire(bf.debut, bf.debut + bf.taille) : boite("ftyp", Uint8Array.from("isom\0\0\x02\0isomiso2mp41", (c) => c.charCodeAt(0)));
  const mvhd = trouver(moov, "mvhd"), echelleFilm = mvhd.corps[0] === 1 ? u32(dv(mvhd.corps), 20) : u32(dv(mvhd.corps), 12);

  // pistes gardées (audit M8) : la piste vidéo principale et les pistes son ; les autres (2e vidéo, métadonnées) sont
  // retirées, ainsi que les références entre pistes (« tref »)
  const toutes = moov.enfants.filter((e) => e.type === "trak").map((trak) => ({ trak, e: echantillons(trak) }));
  const ref = toutes.find((p) => p.e.genre === "vide") || toutes.find((p) => p.e.genre === "soun");
  if (!ref) throw new Error("aucune piste vidéo ou son dans le fichier");
  const pistes = toutes.filter((p) => p === ref || p.e.genre === "soun");
  // liste d'édition (audit I1) : temps de présentation (celui du lecteur, en secondes) d'un échantillon
  //   = éditions vides du début + (instant de décodage + décalage de composition − media_time) / échelle
  for (const p of pistes) {
    const elst = trouver(p.trak, "edts", "elst");
    let vide = 0, media = 0, segments = 0;
    if (elst) {
      const c = elst.corps, w = dv(c), v1 = c[0] === 1, nb = u32(w, 4);
      for (let j = 0; j < nb; j++) {
        const o = 8 + j * (v1 ? 20 : 12);
        const duree = v1 ? u64(w, o) : u32(w, o);
        const mt = v1 ? w.getInt32(o + 8) * 2 ** 32 + w.getUint32(o + 12) : w.getInt32(o + 4);
        if (mt < 0) { if (!segments) vide += duree / echelleFilm; }
        else { if (!segments) media = mt; segments++; }
      }
    }
    if (segments > 1) throw new Error("vidéo déjà montée (plusieurs passages, ralenti…) : coupe non prise en charge");
    const e = p.e;
    p.pres = (i) => vide + (e.dts[i] + (e.cts ? e.cts[i] : 0) - media) / e.echelle;
  }
  // début : image clé dont la présentation précède le point choisi ; fin : dernier échantillon présenté avant la fin
  const R = ref.e;
  let k = -1, premiere = -1;
  for (let i = 0; i < R.n; i++) {
    if (R.cles && !R.cles.has(i)) continue;
    if (premiere < 0) premiere = i;
    if (ref.pres(i) <= debutS) k = i;
  }
  if (k < 0) k = Math.max(0, premiere);
  let j = k;
  for (let i = k; i < R.n; i++) if (ref.pres(i) < finS) j = i;
  ref.garde = [];
  for (let i = k; i <= j; i++) ref.garde.push(i);
  let debutReel = Infinity, finReelle = -Infinity;
  for (const i of ref.garde) { debutReel = Math.min(debutReel, ref.pres(i)); finReelle = Math.max(finReelle, ref.pres(i) + R.durees[i] / R.echelle); }
  if (!(finReelle > debutReel)) throw new Error("passage trop court");

  // autres pistes : les échantillons présentés dans la même fenêtre
  const gardes = [];   // { p: piste, i: indice }
  for (const p of pistes) {
    const e = p.e;
    if (p !== ref) { p.garde = []; for (let i = 0; i < e.n; i++) { const t = p.pres(i); if (t >= debutReel - 1e-6 && t < finReelle) p.garde.push(i); } }
    // nouvelle liste d'édition : édition vide = retard de cette piste sur le début, puis le passage lui-même
    if (p.garde.length) {
      const d0 = e.dts[p.garde[0]];
      let minC = Infinity, debP = Infinity, finP = -Infinity;
      for (const i of p.garde) {
        minC = Math.min(minC, e.dts[i] - d0 + (e.cts ? e.cts[i] : 0));
        debP = Math.min(debP, p.pres(i)); finP = Math.max(finP, p.pres(i) + e.durees[i] / e.echelle);
      }
      p.edition = { vide: Math.max(0, debP - debutReel), media: minC, duree: finP - debP };
    }
    for (const i of p.garde) gardes.push({ p, i, pos: e.positions[i], taille: e.tailles[i] });
  }
  // ordre du fichier d'origine (lecture d'un seul tenant) ; blocs = suites d'échantillons d'une même piste
  gardes.sort((x, y) => x.pos - y.pos);
  let charge = 0;
  for (const g of gardes) { g.dest = charge; charge += g.taille; }
  for (const p of pistes) { p.blocs = []; p.parBloc = []; p.descrBloc = []; }
  let prec = null;
  for (const g of gardes) {
    const p = g.p;
    if (prec !== p || p.descrBloc.at(-1) !== p.e.descr[g.i]) { p.blocs.push(g.dest); p.parBloc.push(0); p.descrBloc.push(p.e.descr[g.i]); }
    p.parBloc[p.parBloc.length - 1]++;
    prec = p;
  }
  const actives = pistes.filter((p) => p.garde.length);
  const co64 = charge + ftyp.length + moovOctets.length + 64 * 1024 > 2 ** 32 - 1;

  const construire = (base) => {
    const dureesPiste = new Map();
    for (const p of actives) {
      const e = p.e;
      let d = 0;
      for (const i of p.garde) d += e.durees[i];
      dureesPiste.set(p, d);
    }
    // durée d'une piste dans le film = son retard (édition vide) + son passage présenté
    const dureeFilm = Math.max(...actives.map((p) => Math.round((p.edition.vide + p.edition.duree) * echelleFilm)));
    return reconstruire(base, dureesPiste, dureeFilm);
  };
  // liste d'édition d'une piste : retard éventuel, puis le passage à partir de son premier instant de composition
  const edts = (p) => {
    const vide = Math.round(p.edition.vide * echelleFilm), duree = Math.max(1, Math.round(p.edition.duree * echelleFilm));
    return boite("edts", pleine("elst", 0, 0, (x) => {
      x.u32(vide > 0 ? 2 : 1);
      if (vide > 0) { x.u32(vide); x.i32(-1); x.u32(0x00010000); }
      x.u32(duree); x.i32(p.edition.media); x.u32(0x00010000);
    }));
  };
  // moov réécrit : durées, liste d'édition, tables des échantillons gardés ; le reste (stsd, udta…) tel quel ;
  // pistes non gardées et références entre pistes (tref) retirées
  const reconstruire = (base, dureesPiste, dureeFilm) => serialiser(moov, (n) => {
    if (n.type === "mvhd") return avecDuree(n, dureeFilm);
    if (n.type === "trak") {
      const p = actives.find((x) => x.trak === n);
      if (!p) return null;   // piste retirée, ou sans échantillon dans la plage
      const e = p.e, dPiste = dureesPiste.get(p);
      const dFilm = Math.round((p.edition.vide + p.edition.duree) * echelleFilm);
      const aEdts = n.enfants.some((m) => m.type === "edts");
      return serialiser(n, (m) => {
        if (m.type === "tkhd") {   // liste d'édition placée juste après tkhd si la piste n'en avait pas
          if (aEdts) return avecDuree(m, dFilm);
          const t = avecDuree(m, dFilm), x = edts(p), o = new Uint8Array(t.length + x.length);
          o.set(t, 0); o.set(x, t.length);
          return o;
        }
        if (m.type === "edts") return edts(p);
        if (m.type === "tref") return null;
        if (m.type === "mdhd") return avecDuree(m, dPiste);
        if (m.type === "stbl") {
          const w = new Ecrivain();
          for (const s of m.enfants) if (!TABLES.has(s.type)) w.octets(s.brut);   // stsd et autres : tels quels
          // stts
          const runs = [];
          for (const i of p.garde) { const d = e.durees[i]; if (runs.length && runs.at(-1)[1] === d) runs.at(-1)[0]++; else runs.push([1, d]); }
          w.octets(pleine("stts", 0, 0, (x) => { x.u32(runs.length); for (const [c, d] of runs) { x.u32(c); x.u32(d); } }));
          if (e.cts) {
            const r2 = [];
            for (const i of p.garde) { const o = e.cts[i]; if (r2.length && r2.at(-1)[1] === o) r2.at(-1)[0]++; else r2.push([1, o]); }
            w.octets(pleine("ctts", e.ctsV1 ? 1 : 0, 0, (x) => { x.u32(r2.length); for (const [c, o] of r2) { x.u32(c); if (e.ctsV1) x.i32(o); else x.u32(o); } }));
          }
          if (e.cles) {
            const ks = p.garde.map((i, j) => (e.cles.has(i) ? j + 1 : 0)).filter(Boolean);
            w.octets(pleine("stss", 0, 0, (x) => { x.u32(ks.length); for (const j of ks) x.u32(j); }));
          }
          const sc = [];
          p.parBloc.forEach((nb, b) => { if (!sc.length || sc.at(-1)[1] !== nb || sc.at(-1)[2] !== p.descrBloc[b]) sc.push([b + 1, nb, p.descrBloc[b]]); });
          w.octets(pleine("stsc", 0, 0, (x) => { x.u32(sc.length); for (const [b, nb, d] of sc) { x.u32(b); x.u32(nb); x.u32(d); } }));
          w.octets(pleine("stsz", 0, 0, (x) => { x.u32(0); x.u32(p.garde.length); for (const i of p.garde) x.u32(e.tailles[i]); }));
          w.octets(co64
            ? pleine("co64", 0, 0, (x) => { x.u32(p.blocs.length); for (const o of p.blocs) x.u64(base + o); })
            : pleine("stco", 0, 0, (x) => { x.u32(p.blocs.length); for (const o of p.blocs) x.u32(base + o); }));
          return boite("stbl", w.tout());
        }
        return undefined;
      });
    }
    return undefined;
  });
  const enteteMdat = (n) => { const w = new Ecrivain(); if (n + 8 > 2 ** 32 - 1) { w.u32(1); w.octets(Uint8Array.from("mdat", (c) => c.charCodeAt(0))); w.u64(n + 16); } else { w.u32(n + 8); w.octets(Uint8Array.from("mdat", (c) => c.charCodeAt(0))); } return w.tout(); };
  const mdatH = enteteMdat(charge);
  const essai = construire(0);
  const base = ftyp.length + essai.length + mdatH.length;
  const nouveauMoov = construire(base);
  if (nouveauMoov.length !== essai.length) throw new Error("erreur interne (taille de la table)");
  const tete = new Uint8Array(base);
  tete.set(ftyp, 0); tete.set(nouveauMoov, ftyp.length); tete.set(mdatH, ftyp.length + nouveauMoov.length);

  // segments contigus du fichier d'origine, dans l'ordre de la charge
  const segs = [];   // { src, dest, n }
  for (const g of gardes) {
    const s = segs.at(-1);
    if (s && s.src + s.n === g.pos) s.n += g.taille; else segs.push({ src: g.pos, dest: g.dest, n: g.taille });
  }
  const taille = base + charge;
  // lire(debut, fin) : octets [debut, fin[ du nouveau fichier
  const lire = async (debut, fin) => {
    const out = new Uint8Array(fin - debut);
    if (debut < base) out.set(tete.subarray(debut, Math.min(base, fin)), 0);
    const a = Math.max(debut, base) - base, b = fin - base;
    if (b <= a) return out;
    // segments touchés
    let lo = 0, hi = segs.length;
    while (lo < hi) { const m = (lo + hi) >> 1; if (segs[m].dest + segs[m].n <= a) lo = m + 1; else hi = m; }
    const touches = [];
    for (let j = lo; j < segs.length && segs[j].dest < b; j++) touches.push(segs[j]);
    // une seule lecture si les octets d'origine sont proches les uns des autres, sinon une par segment
    const s0 = touches[0], sN = touches.at(-1);
    const srcA = s0.src + (a - s0.dest), srcB = sN.src + Math.min(sN.n, b - sN.dest);
    const groupe = srcB - srcA <= (b - a) * 1.5 + 65536 && srcB > srcA ? await L.lire(srcA, srcB) : null;
    for (const s of touches) {
      const x = Math.max(a, s.dest), y = Math.min(b, s.dest + s.n);
      const src = s.src + (x - s.dest);
      const octets = groupe ? groupe.subarray(src - srcA, src - srcA + (y - x)) : await L.lire(src, src + (y - x));
      out.set(octets, (x + base) - debut);
    }
    return out;
  };
  return { taille, lire, debutReel, finReelle, pistes: actives.length };
}
