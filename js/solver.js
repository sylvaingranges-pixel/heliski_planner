// Métaheuristique : recuit simulé sur les séquences de descentes + paramètres du décodeur,
// suivi d'une descente locale exhaustive (« polish »). Fonction pure, utilisable en Node et en Worker.
import { decode, refuelParams, BASE, planProfile, planDistance, PLAN_DIST_WEIGHTS, convoyParams, picnicParams } from './model.js';
import { mulberry32 } from './data.js';

// Solution : seq[g] = descentes du groupe g, prio / lambda / urgency / fuelGain = poids du décodeur.
// Mêmes itinéraires (params.sameRuns) : common = liste commune des itinéraires ; seq[g] en est déduit (convoySeqs) —
// chaque groupe skie le début de la liste qu'il lui faut pour son objectif, le groupe de tête la liste entière.
// Pique-nique (params.picnic) : pkRun = itinéraire au fond duquel les groupes se rejoignent (présent dans chaque seq[g]) ;
// pkPos = position où le remettre s'il disparaît d'une séquence (par groupe ; mêmes itinéraires : pkPos[0] dans common).
export function cloneSol(s) {
  const c = { seq: s.seq.map(a => a.slice()), prio: s.prio.slice(), lambda: s.lambda, urgency: s.urgency, fuelGain: s.fuelGain ?? 10 };
  if (s.pkGain != null) c.pkGain = s.pkGain;
  if (s.common) c.common = s.common.slice();
  if (s.pkRun != null) { c.pkRun = s.pkRun; c.pkPos = (s.pkPos ?? []).slice(); }
  return c;
}

// Journée en cours (inst.start, voir js/ops.js) : la séquence d'un groupe ne contient que ses descentes à venir.
// Descentes interdites : déjà skiées (ou en cours) et descente suivante imposée par le pilote (placée en tête par le décodeur).
const banned = (inst, g, r) => { const s = inst.start?.groups[g]; return !!s && (s.skied[r] === 1 || s.next === r); };
const inactive = (inst, g) => { const s = inst.start?.groups[g]; return !!s && (s.done || s.noMore); };
// Mêmes itinéraires, journée en cours : itinéraires déjà ouverts (par n'importe quel groupe) — ils ne reviennent pas dans
// la liste commune, chaque groupe en retard les a dans son reste à faire (backlog).
const usedRun = (inst, r) => inst.start?.used?.[r] === 1;
// Pique-nique : groupes qui y participent encore (journée en cours : ni arrivés, ni fini, pique-nique pas encore fait).
const pkActive = (inst) => !!picnicParams(inst.params) && !inst.start?.picnic?.done;
const pkFixed = (inst) => inst.start?.picnic?.run ?? -1;          // itinéraire du pique-nique déjà atteint par un groupe
const pkJoins = (inst, g) => !inactive(inst, g) && inst.start?.picnic?.arrived?.[g] == null;

/** Groupe de référence des mêmes itinéraires : le groupe de tête, sinon le groupe actif à l'objectif le plus élevé. */
function refGroup(inst) {
  const cv = convoyParams(inst.params, inst.groups.length);
  if (cv.lead >= 0 && !inactive(inst, cv.lead)) return cv.lead;
  let best = -1;
  for (let g = 0; g < inst.groups.length; g++) if (!inactive(inst, g) && (best < 0 || inst.targets[g] - startVert(inst, g) > inst.targets[best] - startVert(inst, best))) best = g;
  return best;
}
/** Dénivelé déjà fait (journée en cours : skié, en cours, descente imposée). */
function startVert(inst, g) {
  const sg = inst.start?.groups[g];
  return sg ? sg.vert + (sg.next >= 0 ? inst.vert[sg.next] : 0) : 0;
}

/**
 * Mêmes itinéraires : séquence de chaque groupe déduite de la liste commune (en place, sur sol).
 * Groupe g : son reste à faire (journée en cours : itinéraires déjà ouverts qu'il n'a pas skiés), puis la liste commune —
 * le début qu'il lui faut pour atteindre son objectif et, s'il y a un pique-nique, au moins jusqu'à l'itinéraire du
 * pique-nique. Le groupe de tête skie la liste entière. Les itinéraires que plus aucun groupe ne skie sont retirés.
 */
export function convoySeqs(inst, sol) {
  const G = inst.groups.length, cv = convoyParams(inst.params, G), st = inst.start;
  if (!cv) return sol;
  const lead = cv.lead >= 0 && !inactive(inst, cv.lead) ? cv.lead : -1;
  const pkR = pkActive(inst) ? sol.pkRun ?? -1 : -1;
  const C = sol.common ?? (sol.common = []);
  let usedC = 0;
  for (let g = 0; g < G; g++) {
    if (inactive(inst, g)) { sol.seq[g] = []; continue; }
    const back = st?.groups[g].backlog ?? [];
    const full = [];
    for (const r of back) if (!banned(inst, g, r) && inst.open[r] && !full.includes(r)) full.push(r);
    const nb = full.length;
    for (const r of C) if (!banned(inst, g, r) && !full.includes(r)) full.push(r);
    let n = full.length;
    if (g !== lead) {
      const minN = pkR >= 0 && pkJoins(inst, g) ? full.indexOf(pkR) + 1 : 0;
      let v = startVert(inst, g); n = 0;
      while (n < full.length && (v < inst.targets[g] || n < minN)) v += inst.vert[full[n++]];
    }
    sol.seq[g] = full.slice(0, n);
    if (n > nb) { const last = full[n - 1], i = C.indexOf(last); if (i + 1 > usedC) usedC = i + 1; }
  }
  if (usedC < C.length) C.length = usedC;
  return sol;
}

/**
 * Pique-nique : remet l'itinéraire du pique-nique dans chaque séquence qui l'a perdu (à sa position précédente) et
 * mémorise sa position. Mêmes itinéraires : dans la liste commune. En place, sur sol.
 */
function placePicnic(inst, sol) {
  if (!pkActive(inst)) return sol;
  const G = inst.groups.length, fixed = pkFixed(inst);
  if (fixed >= 0) sol.pkRun = fixed;
  if (!(sol.pkRun >= 0)) return sol;
  const r = sol.pkRun;
  sol.pkPos ??= [];
  if (convoyParams(inst.params, G)) {
    const C = sol.common ?? (sol.common = []);
    let i = C.indexOf(r);
    if (i < 0 && !usedRun(inst, r)) { i = Math.min(sol.pkPos[0] ?? C.length, C.length); C.splice(i, 0, r); }
    sol.pkPos[0] = i;
    return sol;
  }
  for (let g = 0; g < G; g++) {
    if (!pkJoins(inst, g)) continue;
    const q = sol.seq[g];
    let i = q.indexOf(r);
    if (i < 0 && !banned(inst, g, r)) { i = Math.min(sol.pkPos[g] ?? q.length, q.length); q.splice(i, 0, r); }
    sol.pkPos[g] = i;
  }
  return sol;
}

/** Mêmes itinéraires : dénivelé de la liste commune nécessaire au groupe qui en a le plus besoin. */
function convoyNeed(inst) {
  let need = 0;
  for (let g = 0; g < inst.groups.length; g++) {
    if (inactive(inst, g)) continue;
    let v = startVert(inst, g);
    for (const r of inst.start?.groups[g].backlog ?? []) if (!banned(inst, g, r)) v += inst.vert[r];
    need = Math.max(need, inst.targets[g] - v);
  }
  return need;
}

/** Solution conforme aux contraintes entre groupes (mêmes itinéraires, pique-nique) : en place, sur sol. */
export function shapeSol(inst, sol) {
  const G = inst.groups.length;
  if (convoyParams(inst.params, G)) {
    if (!sol.common) {                                     // solution libre (paramètres changés) : liste du groupe de référence
      const ref = refGroup(inst);
      sol.common = ref >= 0 ? sol.seq[ref].filter(r => !usedRun(inst, r)) : [];
    }
  } else delete sol.common;
  if (pkActive(inst)) {
    if (!(sol.pkRun >= 0) && pkFixed(inst) < 0) choosePicnic(inst, sol);
    placePicnic(inst, sol);
  } else if (!picnicParams(inst.params)) { delete sol.pkRun; delete sol.pkPos; }
  convoySeqs(inst, sol);
  return sol;
}

/**
 * Itinéraire du pique-nique au départ : celui que le groupe de référence skie vers l'heure du pique-nique (estimation
 * d'après la part de la journée écoulée) ; les autres groupes le skient à la même place dans leur séquence (à la place de
 * la descente qui s'y trouve).
 */
function choosePicnic(inst, sol) {
  const p = inst.params, pk = picnicParams(p), G = inst.groups.length;
  const t0 = inst.start ? inst.start.now : p.dayStart;
  const frac = Math.max(0, Math.min(1, (pk.T - t0) / Math.max(1, p.dayEnd - t0)));
  const conv = !!convoyParams(p, G);
  const pos = (q) => Math.max(0, Math.min(q.length - 1, Math.round(frac * q.length) - 1));
  let r = -1;
  if (conv) { const C = sol.common ?? []; if (C.length) { const i = pos(C); r = C[i]; sol.pkPos = [i]; } }
  else {
    let ref = -1;
    for (let g = 0; g < G; g++) if (pkJoins(inst, g) && sol.seq[g].length && (ref < 0 || sol.seq[g].length > sol.seq[ref].length)) ref = g;
    if (ref >= 0) {
      r = sol.seq[ref][pos(sol.seq[ref])];
      sol.pkPos = new Array(G).fill(0);
      for (let g = 0; g < G; g++) {
        if (!pkJoins(inst, g)) continue;
        const q = sol.seq[g], j = q.indexOf(r);
        if (j >= 0) { sol.pkPos[g] = j; continue; }
        const i = q.length ? pos(q) : 0;
        if (q.length) q.splice(i, 1);                      // à la place de la descente qui s'y trouvait
        sol.pkPos[g] = i;
      }
    }
  }
  if (r < 0 && inst.dayRuns.length) { r = inst.dayRuns[0]; sol.pkPos = conv ? [0] : new Array(G).fill(0); }
  sol.pkRun = r;
}

/** Nouvel itinéraire de pique-nique (proche de l'actuel), mis à la même place dans chaque séquence (ou la liste commune). */
function movePicnic(inst, s, rnd) {
  if (pkFixed(inst) >= 0 || !(s.pkRun >= 0)) return;
  const old = s.pkRun, list = inst.nearTop[1 + inst.R + old] ?? inst.dayRuns;
  const r = rnd() < 0.75 ? list[Math.floor(rnd() * Math.min(12, list.length))] : inst.dayRuns[Math.floor(rnd() * inst.dayRuns.length)];
  if (r == null || r === old || usedRun(inst, r)) return;
  const swapIn = (q) => {
    const j = q.indexOf(r); if (j >= 0) q.splice(j, 1);
    const i = q.indexOf(old); if (i >= 0) q[i] = r;
  };
  if (s.common) swapIn(s.common);
  else for (let g = 0; g < s.seq.length; g++) if (pkJoins(inst, g) && !banned(inst, g, r)) swapIn(s.seq[g]);
  s.pkRun = r;
}

/** Nœud d'où repart le groupe pour sa 1re descente libre : base, fond de la descente en cours ou de la descente imposée. */
const startNode = (inst, g) => {
  const s = inst.start?.groups[g];
  return !s ? BASE : s.next >= 0 ? 1 + inst.R + s.next : s.loc;
};

/** Solution initiale : pour chaque groupe, enchaîne les descentes au meilleur ratio dénivelé / coût. */
export function initialSolution(inst, rnd = Math.random) {
  const p = inst.params, N = inst.N, tau = inst.tau, G = inst.groups.length;
  const used = new Uint16Array(inst.R);
  const seq = [];
  for (let g = 0; g < G; g++) {
    const sg = inst.start?.groups[g];
    const s = []; let loc = startNode(inst, g), v = sg ? sg.vert + (sg.next >= 0 ? inst.vert[sg.next] : 0) : 0;
    while (!inactive(inst, g) && v < inst.targets[g]) {
      let best = -1, bScore = -Infinity;
      for (const r of inst.dayRuns) {
        if (s.includes(r) || banned(inst, g, r)) continue;
        const c = p.flyRate * tau[loc * N + 1 + r] + p.standbyRate * (p.loadMin + p.unloadMin);
        const sc = inst.vert[r] / c * (1 - 0.3 * Math.min(used[r], 2)) * (0.9 + 0.2 * rnd());
        if (sc > bScore) { bScore = sc; best = r; }
      }
      if (best < 0) break;
      s.push(best); used[best]++; v += inst.vert[best]; loc = 1 + inst.R + best;
    }
    seq.push(s);
  }
  const sol = { seq, prio: new Array(G).fill(0), lambda: 1, urgency: 1, fuelGain: 10 };
  if (convoyParams(p, G)) {                       // mêmes itinéraires : liste du groupe de référence, mêmes critères
    const ref = refGroup(inst);
    const C = [];
    if (ref >= 0) {
      let loc = startNode(inst, ref), v = 0;
      for (const r of inst.start?.groups[ref].backlog ?? []) loc = 1 + inst.R + r;
      const need = convoyNeed(inst);
      while (v < need) {
        let best = -1, bScore = -Infinity;
        for (const r of inst.dayRuns) {
          if (C.includes(r) || usedRun(inst, r) || banned(inst, ref, r)) continue;
          const sc = inst.vert[r] / tau[loc * N + 1 + r] * (0.9 + 0.2 * rnd());
          if (sc > bScore) { bScore = sc; best = r; }
        }
        if (best < 0) break;
        C.push(best); v += inst.vert[best]; loc = 1 + inst.R + best;
      }
    }
    sol.common = C;
  }
  return shapeSol(inst, sol);
}

/**
 * Descente pour une insertion / un remplacement. 75 % : parmi les 12 descentes du jour les plus proches du point de
 * départ ; 25 % : au hasard. minV : dénivelé minimal (mouvements qui gardent l'objectif du groupe) ; on élargit alors
 * aux 24 plus proches après 10 essais ; -1 si rien ne convient.
 */
function pickRun(inst, rnd, prevNode, exclude, g, minV = -Infinity) {
  const day = inst.dayRuns;
  if (!day.length) return -1;
  const bounded = minV > -Infinity;
  let r;
  for (let tries = 0; tries < (bounded ? 30 : 20); tries++) {
    if (rnd() < 0.75) { const list = inst.nearTop[prevNode]; r = list[Math.floor(rnd() * Math.min(bounded && tries >= 10 ? 24 : 12, list.length))]; }
    else r = day[Math.floor(rnd() * day.length)];
    if ((!bounded || inst.vert[r] >= minV) && !exclude.includes(r) && !banned(inst, g, r)) return r;
  }
  return -1;
}

/** Marge de dénivelé du groupe g avec la séquence q (≥ 0 : objectif atteint), dénivelé déjà fait compris. */
function vertSlack(inst, g, q) {
  const sg = inst.start?.groups[g];
  let v = sg ? sg.vert + (sg.next >= 0 ? inst.vert[sg.next] : 0) : 0;
  for (const r of q) v += inst.vert[r];
  return v - inst.targets[g];
}

const prevNodeOf = (inst, seq, k, g) => (k === 0 ? startNode(inst, g) : 1 + inst.R + seq[k - 1]);

/** Applique un mouvement aléatoire (sur une copie). */
export function mutate(inst, sol, rnd) {
  const G = sol.seq.length;
  if (convoyParams(inst.params, G)) return mutateConvoy(inst, sol, rnd);
  if (pkActive(inst) && rnd() < 0.06) { const s = cloneSol(sol); movePicnic(inst, s, rnd); return placePicnic(inst, s); }
  const s = mutateFree(inst, sol, rnd);
  return pkActive(inst) ? placePicnic(inst, s) : s;
}

/**
 * Mêmes itinéraires : mouvement sur la liste commune (remplacer, insérer, retirer, échanger, inverser, itinéraire du
 * pique-nique) ou sur les poids du décodeur ; les séquences des groupes en sont ensuite déduites.
 */
function mutateConvoy(inst, sol, rnd) {
  const s = cloneSol(sol), G = s.seq.length, C = s.common ?? (s.common = []);
  const ref = refGroup(inst);
  if (ref < 0) return s;
  const u = rnd(), vert = inst.vert;
  const prev = (k) => (k > 0 ? 1 + inst.R + C[k - 1] : (() => {
    const back = inst.start?.groups[ref].backlog ?? [];
    return back.length ? 1 + inst.R + back[back.length - 1] : startNode(inst, ref);
  })());
  const pick = (k, exclude, minV) => {
    let r = pickRun(inst, rnd, prev(k), exclude, ref, minV);
    for (let t = 0; t < 4 && r >= 0 && usedRun(inst, r); t++) r = pickRun(inst, rnd, prev(k), exclude, ref, minV);
    return r >= 0 && !usedRun(inst, r) ? r : -1;
  };
  let sl = -convoyNeed(inst); for (const r of C) sl += vert[r];
  const pkR = pkActive(inst) ? s.pkRun : -1;
  if (u < 0.30 && C.length) {                            // remplacer (en gardant l'objectif s'il est atteint)
    const k = Math.floor(rnd() * C.length);
    let r = sl >= 0 ? pick(k, C, vert[C[k]] - sl) : -1;
    if (r < 0) r = pick(k, C);
    if (r >= 0) { if (C[k] === pkR) s.pkRun = r; C[k] = r; }
  } else if (u < 0.45) {                                 // insérer
    const k = Math.floor(rnd() * (C.length + 1)), r = pick(k, C);
    if (r >= 0) C.splice(k, 0, r);
  } else if (u < 0.58 && C.length > 1) {                 // retirer (+ remplacer une autre pour garder le dénivelé)
    const i = Math.floor(rnd() * C.length), removed = C[i];
    if (removed !== pkR) {
      C.splice(i, 1);
      const deficit = vert[removed] - sl;
      if (sl >= 0 && deficit > 0) {
        const k = Math.floor(rnd() * C.length), r = pick(k, [...C, removed], vert[C[k]] + deficit);
        if (r >= 0) { if (C[k] === pkR) s.pkRun = r; C[k] = r; }
      }
    }
  } else if (u < 0.70 && C.length > 1) {                 // échanger deux itinéraires (déplace aussi le pique-nique)
    const i = Math.floor(rnd() * C.length), j = Math.floor(rnd() * C.length);
    [C[i], C[j]] = [C[j], C[i]];
  } else if (u < 0.75 && C.length > 2) {                 // inverser un segment
    let i = Math.floor(rnd() * C.length), j = Math.floor(rnd() * C.length);
    if (i > j) [i, j] = [j, i];
    const rev = C.slice(i, j + 1).reverse(); C.splice(i, rev.length, ...rev);
  } else if (u < 0.81 && pkR >= 0) {                     // pique-nique : autre itinéraire, ou au fond d'un autre de la liste
    if (rnd() < 0.5 || C.length < 2) movePicnic(inst, s, rnd);
    else if (pkFixed(inst) < 0) { s.pkRun = C[Math.floor(rnd() * C.length)]; if (rnd() < 0.5) s.prio.fill(0); }
  } else if (u < 0.88) {                                 // priorité d'un groupe (ordre de passage sur chaque itinéraire)
    const g = Math.floor(rnd() * G);
    s.prio[g] = Math.max(-60, Math.min(60, s.prio[g] + (rnd() - 0.5) * 30));
  } else decoderWeights(inst, s, rnd);
  placePicnic(inst, s);
  return convoySeqs(inst, s);
}

/** Poids du décodeur : coût / urgence / plein anticipé. */
function decoderWeights(inst, s, rnd) {
  if (pkActive(inst) && rnd() < 0.3) s.pkGain = Math.max(0, Math.min(60, (s.pkGain ?? 10) + (rnd() - 0.5) * 20));
  else if (refuelParams(inst.params) && rnd() < 0.3) s.fuelGain = Math.max(0, Math.min(90, s.fuelGain + (rnd() - 0.5) * 30));
  else if (inst.params.maxClientWait > 0 && rnd() < 0.5) s.urgency = Math.max(0, Math.min(8, (s.urgency ?? 1) + (rnd() - 0.5) * 2));
  else s.lambda = Math.max(0, Math.min(10, s.lambda + (rnd() - 0.5) * 1.5));
}

/** Mouvement libre (chaque groupe a ses propres descentes). */
function mutateFree(inst, sol, rnd) {
  const s = cloneSol(sol), G = s.seq.length, act = inst.active;   // act : groupes encore à planifier (journée en cours)
  if (act && !act.length) return s;
  const g = act ? act[Math.floor(rnd() * act.length)] : Math.floor(rnd() * G), q = s.seq[g];
  const u = rnd();
  // Les bons plannings sont serrés sur l'objectif de dénivelé : remplacement, retrait et échange le gardent quand il
  // est atteint (sinon, ou faute de descente qui convienne, mouvement libre).
  if (u < 0.30 && q.length > 0) {                       // remplacer une descente
    const k = Math.floor(rnd() * q.length), prev = prevNodeOf(inst, q, k, g), sl = vertSlack(inst, g, q);
    let r = sl >= 0 ? pickRun(inst, rnd, prev, q, g, inst.vert[q[k]] - sl) : -1;
    if (r < 0) r = pickRun(inst, rnd, prev, q, g);
    if (r >= 0) q[k] = r;
  } else if (u < 0.45) {                                // insérer
    const k = Math.floor(rnd() * (q.length + 1));
    const r = pickRun(inst, rnd, prevNodeOf(inst, q, k, g), q, g);
    if (r >= 0) q.splice(k, 0, r);
  } else if (u < 0.58 && q.length > 1) {                // retirer (+ remplacer une autre pour garder le dénivelé)
    const sl = vertSlack(inst, g, q), i = Math.floor(rnd() * q.length), removed = q[i];
    q.splice(i, 1);
    if (sl >= 0) {
      const deficit = inst.vert[removed] - sl;           // dénivelé à compenser après le retrait
      if (deficit > 0) {
        const k = Math.floor(rnd() * q.length);
        const r = pickRun(inst, rnd, prevNodeOf(inst, q, k, g), [...q, removed], g, inst.vert[q[k]] + deficit);
        if (r >= 0) q[k] = r;
      }
    } else if (rnd() < 0.5) {
      const k = Math.floor(rnd() * q.length);
      const r = pickRun(inst, rnd, prevNodeOf(inst, q, k, g), q, g);
      if (r >= 0) q[k] = r;
    }
  } else if (u < 0.68 && q.length > 1) {                // échanger 2 positions
    const i = Math.floor(rnd() * q.length), j = Math.floor(rnd() * q.length);
    [q[i], q[j]] = [q[j], q[i]];
  } else if (u < 0.73 && q.length > 2) {                // inverser un segment
    let i = Math.floor(rnd() * q.length), j = Math.floor(rnd() * q.length);
    if (i > j) [i, j] = [j, i];
    const rev = q.slice(i, j + 1).reverse(); q.splice(i, rev.length, ...rev);
  } else if (u < 0.83 && G > 1) {                       // échanger entre groupes
    const g2 = (g + 1 + Math.floor(rnd() * (G - 1))) % G, q2 = s.seq[g2];
    if (q.length && q2.length && !inactive(inst, g2)) {
      let i = Math.floor(rnd() * q.length), j = Math.floor(rnd() * q2.length);
      const s1 = vertSlack(inst, g, q), s2 = vertSlack(inst, g2, q2);
      for (let t = 0; t < 12; t++) {                    // un couple qui garde l'objectif des deux groupes
        const a = Math.floor(rnd() * q.length), b = Math.floor(rnd() * q2.length), dv = inst.vert[q2[b]] - inst.vert[q[a]];
        if (s1 + dv >= 0 && s2 - dv >= 0 && !q.includes(q2[b]) && !q2.includes(q[a])) { i = a; j = b; break; }
      }
      if (!q.includes(q2[j]) && !q2.includes(q[i]) && !banned(inst, g, q2[j]) && !banned(inst, g2, q[i])) [q[i], q2[j]] = [q2[j], q[i]];
    }
  } else if (u < 0.88) {                                // priorité d'un groupe
    s.prio[g] = Math.max(-60, Math.min(60, s.prio[g] + (rnd() - 0.5) * 30));
  } else if (u < 0.94) {                                // poids du décodeur (coût / urgence / plein anticipé)
    decoderWeights(inst, s, rnd);
  } else if (q.length > 0) {                            // déplacer une descente vers un autre groupe
    const g2 = (g + 1 + Math.floor(rnd() * Math.max(1, G - 1))) % G, q2 = s.seq[g2];
    const i = Math.floor(rnd() * q.length);
    if (g2 !== g && !q2.includes(q[i]) && !inactive(inst, g2) && !banned(inst, g2, q[i])) { q2.splice(Math.floor(rnd() * (q2.length + 1)), 0, q[i]); q.splice(i, 1); }
  }
  return s;
}

/**
 * Descente locale exhaustive : remplacement / retrait / insertion / échange, première amélioration.
 * deadline (horloge now()) : arrêt entre deux groupes une fois l'échéance passée (appareil lent : la durée reste tenue).
 */
export function polish(inst, sol, maxPasses = 6, deadline = Infinity) {
  if (convoyParams(inst.params, sol.seq.length)) return polishConvoy(inst, sol, maxPasses, deadline);
  let best = cloneSol(sol), bf = decode(inst, best).f;
  for (let pass = 0; pass < maxPasses; pass++) {
    let improved = false;
    for (let g = 0; g < best.seq.length; g++) {
      if (inactive(inst, g)) continue;
      if (now() > deadline) return best;
      for (let k = 0; k <= best.seq[g].length; k++) {
        // retrait
        if (k < best.seq[g].length) {
          const c = cloneSol(best); c.seq[g].splice(k, 1);
          const f = decode(inst, c).f; if (f < bf - 1e-6) { best = c; bf = f; improved = true; continue; }
        }
        for (const r of inst.dayRuns) {
          if (now() > deadline) return best;
          if (best.seq[g].includes(r) || banned(inst, g, r)) continue;
          if (k < best.seq[g].length) {           // remplacement
            const c = cloneSol(best); c.seq[g][k] = r;
            const f = decode(inst, c).f; if (f < bf - 1e-6) { best = c; bf = f; improved = true; continue; }
          }
          const c = cloneSol(best); c.seq[g].splice(k, 0, r); // insertion
          const f = decode(inst, c).f; if (f < bf - 1e-6) { best = c; bf = f; improved = true; }
        }
      }
      for (let i = 0; i < best.seq[g].length; i++) for (let j = i + 1; j < best.seq[g].length; j++) {
        const c = cloneSol(best); const q = c.seq[g]; [q[i], q[j]] = [q[j], q[i]];
        const f = decode(inst, c).f; if (f < bf - 1e-6) { best = c; bf = f; improved = true; }
      }
      // retrait d'une descente + remplacement d'une autre (moins de rotations, même dénivelé)
      for (let i = 0; i < best.seq[g].length; i++) for (let j = 0; j < best.seq[g].length; j++) {
        if (i === j) continue;
        if (now() > deadline) return best;
        for (const r of inst.dayRuns) {
          if (now() > deadline) return best;
          if (best.seq[g].includes(r) || banned(inst, g, r)) continue;
          const c = cloneSol(best); c.seq[g][j] = r; c.seq[g].splice(i, 1);
          const f = decode(inst, c).f; if (f < bf - 1e-6) { best = c; bf = f; improved = true; break; }
        }
        if (i >= best.seq[g].length) break;
      }
    }
    // paramètres du décodeur : poids coût / urgence / plein anticipé
    ({ best, bf, improved } = polishWeights(inst, best, bf, improved));
    if (!improved) break;
  }
  return pkActive(inst) ? placePicnic(inst, best) : best;
}

/** Descente locale sur les poids du décodeur (coût / urgence / plein anticipé). */
function polishWeights(inst, best, bf, improved) {
  const tryC = (c) => { const f = decode(inst, c).f; if (f < bf - 1e-6) { best = c; bf = f; improved = true; } };
  for (const lam of [0, 0.5, 1, 2, 3, 5, 8, 10]) { const c = cloneSol(best); c.lambda = lam; tryC(c); }
  if (inst.params.maxClientWait > 0) for (const urg of [0, 0.5, 1, 2, 3, 5, 8]) { const c = cloneSol(best); c.urgency = urg; tryC(c); }
  if (refuelParams(inst.params)) for (const fg of [0, 5, 10, 20, 40, 80]) { const c = cloneSol(best); c.fuelGain = fg; tryC(c); }
  if (pkActive(inst)) for (const pg of [0, 5, 10, 20, 40]) { const c = cloneSol(best); c.pkGain = pg; tryC(c); }
  return { best, bf, improved };
}

/** Descente locale, mêmes itinéraires : sur la liste commune (retrait, remplacement, insertion, échange, pique-nique). */
function polishConvoy(inst, sol, maxPasses, deadline) {
  let best = shapeSol(inst, cloneSol(sol)), bf = decode(inst, best).f;
  const pkR = () => (pkActive(inst) ? best.pkRun : -1);
  const tryC = (edit) => {
    const c = cloneSol(best);
    if (edit(c) === false) return false;
    placePicnic(inst, c); convoySeqs(inst, c);
    const f = decode(inst, c).f;
    if (f < bf - 1e-6) { best = c; bf = f; return true; }
    return false;
  };
  for (let pass = 0; pass < maxPasses; pass++) {
    let improved = false;
    for (let k = 0; k <= best.common.length; k++) {
      if (now() > deadline) return best;
      if (k < best.common.length && best.common[k] !== pkR() && tryC(c => { c.common.splice(k, 1); })) { improved = true; continue; }
      for (const r of inst.dayRuns) {
        if (now() > deadline) return best;
        if (best.common.includes(r) || usedRun(inst, r)) continue;
        if (k < best.common.length && tryC(c => { if (c.common[k] === c.pkRun) c.pkRun = r; c.common[k] = r; })) { improved = true; continue; }
        if (tryC(c => { c.common.splice(k, 0, r); })) improved = true;
      }
    }
    const C = () => best.common;
    for (let i = 0; i < C().length; i++) for (let j = i + 1; j < C().length; j++) {
      if (tryC(c => { [c.common[i], c.common[j]] = [c.common[j], c.common[i]]; })) improved = true;
    }
    if (pkR() >= 0 && pkFixed(inst) < 0) for (let i = 0; i < C().length; i++) {
      if (C()[i] === best.pkRun) continue;
      // Le pique-nique déplacé change l'ordre de service qui convient : aussi essayé avec les priorités remises à zéro.
      if (tryC(c => { c.pkRun = c.common[i]; }) || tryC(c => { c.pkRun = c.common[i]; c.prio.fill(0); })) improved = true;
    }
    for (let g = 0; g < best.seq.length; g++) for (const d of [-20, 20]) {
      if (tryC(c => { c.prio[g] = Math.max(-60, Math.min(60, c.prio[g] + d)); })) improved = true;
    }
    ({ best, bf, improved } = polishWeights(inst, best, bf, improved));
    if (!improved) break;
  }
  return best;
}

/**
 * Pénalités adaptatives. La recherche compare coût + mu × pénalités : le forfait de 1 500.– d'une solution infaisable
 * est un mur que le recuit (température ≤ 400) ne franchit presque jamais, alors que de bons plannings ne s'atteignent
 * qu'en traversant des solutions infaisables (journée courte, attente client serrée…).
 * Tous les 200 essais : solution courante souvent infaisable (> 30 %) → mu monte ; presque toujours faisable (< 10 %)
 * → mu baisse (plancher 0,05). Sur les 20 % finaux du départ, mu = 1. La meilleure solution est jugée sur le vrai objectif.
 */
function penaltyWeight() {
  let mu = 1, n = 0, infeas = 0;
  return {
    val: (d) => d.f - (1 - mu) * d.penalty,          // coût (+ stabilité en exploitation) + mu × pénalités
    update(feasible, frac) {
      if (frac >= 0.8) { mu = 1; return; }
      n++; if (!feasible) infeas++;
      if (n < 200) return;
      const ratio = infeas / n; n = infeas = 0;
      if (ratio > 0.3) mu = Math.min(1, mu * 1.25);
      else if (ratio < 0.1) mu = Math.max(0.05, mu / 1.25);
    },
  };
}

/**
 * Recuit simulé multi-départs.
 * opts: { iterations, restarts, seed, timeMs, init, onProgress(info) }
 * timeMs : budget de temps total (ms, réparti entre les départs) à la place d'un nombre d'itérations fixe ;
 * la température suit alors le temps écoulé. Durée prévisible quel que soit l'appareil (résultat non reproductible).
 * init : solution de départ (exploitation : le plan en cours) ; le résultat n'est jamais moins bon qu'elle.
 * archive : { size, minDist, tol, tolRel, weights } — archive d'élite (variantes) : plannings faisables de coût
 * ≤ meilleur + max(tol, tolRel × meilleur), deux à deux distants d'au moins minDist (planDistance). Renvoyée dans
 * res.archive : [{ sol, f, cost, lifts }], triée par coût. Sans archive, le recuit est strictement inchangé.
 */
export function solveSA(inst, opts = {}) {
  const timed = opts.timeMs > 0, iterations = opts.iterations ?? 60000;
  let restarts = opts.restarts ?? 4, nextBudget = 0;
  const rnd = mulberry32(opts.seed ?? 1);
  const t0 = now();
  let best = null, bestF = Infinity, bestFeas = false, evals = 0, lastProg = -Infinity;
  const history = [];
  const arch = opts.archive ? eliteArchive(inst, opts.archive) : null;
  for (let rs = 0; rs < restarts; rs++) {
    // Départs suivants : autour de la meilleure solution, sauf si elle est infaisable (on repart de zéro).
    // Avec une solution de départ (plan en cours), on reste autour de la meilleure : l'infaisabilité peut être inévitable.
    let cur = rs === 0 && opts.init ? shapeSol(inst, cloneSol(opts.init))
      : !best || (!opts.init && !decode(inst, best).feasible) ? initialSolution(inst, rnd) : mutateN(inst, best, rnd, 8);
    let cd = decode(inst, cur); evals++;
    // Température initiale ~ écart moyen de quelques mouvements aléatoires, plafonnée à 100 : l'écart moyen est dominé
    // par les pénalités (≥ 1 500.–) des voisins infaisables, alors que deux bons plannings diffèrent de quelques dizaines
    // de francs ; au-dessus de 100 le recuit erre sans progresser. Fin à 6 : en dessous, la descente locale fait mieux.
    let acc = 0; for (let i = 0; i < 30; i++) { acc += Math.abs(decode(inst, mutate(inst, cur, rnd)).f - cd.f); evals++; }
    const T0 = Math.min(100, Math.max(50, acc / 30)), Tend = 6;
    if (cd.f < bestF) { bestF = cd.f; best = cloneSol(cur); bestFeas = cd.feasible; }
    if (arch && cd.feasible) arch.offer(cur, cd.f, bestF);
    // En temps limité, le départ se termine à l'échéance : la descente locale finale est prise sur son budget.
    const tStart = now(), span = timed ? Math.max(1, t0 + (rs + 1) * opts.timeMs / restarts - tStart) : 0;
    const pw = penaltyWeight();
    let T = T0, frac = 0;
    const itMax = nextBudget || iterations; nextBudget = 0;
    for (let it = 0; timed || it < itMax; it++) {
      if ((it & 127) === 0) {
        const t = now();
        frac = timed ? (t - tStart) / span : it / itMax;
        if (timed && frac >= 0.97) break;
        // Départ de secours : au tiers du dernier départ, toujours aucun planning faisable (journée serrée) → nouveau
        // départ de zéro sur le temps (ou les itérations) qui reste, au lieu de finir la chaîne infaisable.
        if (frac >= 0.35 && !bestFeas && rs === restarts - 1 && !opts.init) { restarts = rs + 2; if (!timed) nextBudget = itMax - it; break; }
        T = T0 * Math.pow(Tend / T0, frac);
        if (opts.onProgress && t - lastProg > 50) {
          lastProg = t;
          opts.onProgress({ restart: rs, restarts, frac: (rs + frac) / restarts, bestF, curF: cd.f, bestFeas, bestSol: best, elapsed: t - t0 });
        }
      }
      const cand = mutate(inst, cur, rnd);
      const d = decode(inst, cand); evals++;
      // Archive : seuls les candidats faisables sous le seuil de coût sont re-décodés (rotations) et comparés.
      if (arch && d.feasible && d.f <= arch.limit(Math.min(bestF, d.f))) arch.offer(cand, d.f, Math.min(bestF, d.f));
      const v = pw.val(d), cv = pw.val(cd);
      if (v <= cv || rnd() < Math.exp((cv - v) / T)) {
        cur = cand; cd = d;
        if (d.f < bestF - 1e-9) { bestF = d.f; best = cloneSol(cand); bestFeas = d.feasible; history.push({ t: now() - t0, f: d.f, eval: evals }); }
      }
      pw.update(cd.feasible, frac);
    }
    // Temps limité : la descente locale s'arrête à l'échéance du départ (+ 5 %), même sur un appareil lent.
    const pol = polish(inst, best, 6, timed ? t0 + (rs + 1) * opts.timeMs / restarts + 0.05 * opts.timeMs : Infinity);
    const pf = decode(inst, pol).f;
    if (pf < bestF - 1e-9) { bestF = pf; best = pol; bestFeas = decode(inst, pol).feasible; history.push({ t: now() - t0, f: pf, eval: evals }); }
    if (arch) arch.offer(pol, pf, bestF);              // résultat de la descente locale de chaque départ
  }
  const res = { sol: best, f: bestF, history, elapsedMs: now() - t0, evals };
  if (arch) { res.archive = arch.list(bestF); res.archiveStats = arch.stats; }
  return res;
}

/**
 * Archive d'élite : au plus `size` plannings faisables, de coût ≤ meilleur + seuil, deux à deux à distance ≥ minDist.
 * Un candidat trop proche d'un ou plusieurs plannings gardés ne les remplace que s'il est moins cher que chacun d'eux ;
 * archive pleine : le plus cher sort. Les plannings sortis du seuil (le meilleur a baissé) sont retirés.
 */
export function eliteArchive(inst, cfg = {}) {
  const size = cfg.size ?? 10, minDist = cfg.minDist ?? 0.05, tol = cfg.tol ?? 100, tolRel = cfg.tolRel ?? 0;
  const weights = cfg.weights ?? PLAN_DIST_WEIGHTS;
  let items = [], lastBest = Infinity;
  const stats = { offered: 0, decoded: 0, kept: 0 };   // propositions, décodages avec rotations, entrées
  const limit = (best) => best + Math.max(tol, tolRel * best);
  let wf = -Infinity;                               // coût du plus cher gardé (recalculé quand l'archive change)
  const update = () => { wf = -Infinity; for (const x of items) if (x.f > wf) wf = x.f; };
  const worst = () => wf;
  const prune = (best) => {
    if (best >= lastBest) return;
    lastBest = best;
    const lim = limit(best);
    items = items.filter(x => x.f <= lim + 1e-9);
    update();
  };
  return {
    /** Seuil d'entrée pour un candidat (coût) : meilleur + tolérance, ou le plus cher gardé si l'archive est pleine. */
    limit: (best) => (items.length >= size ? Math.min(limit(best), worst()) : limit(best)),
    /** Propose un planning (sol, valeur f, meilleur coût connu) ; renvoie true s'il entre dans l'archive. */
    offer(sol, f, best) {
      stats.offered++;
      prune(best);
      if (f > limit(best) + 1e-9) return false;
      // Archive pleine : un candidat au moins aussi cher que le plus cher gardé n'y resterait pas (il serait le
      // plus cher, ou trop proche d'un planning moins cher) — rejeté sans décodage.
      if (items.length >= size && f >= worst() - 1e-9) return false;
      // Rejet rapide : même coût et mêmes séquences qu'un planning gardé.
      for (const x of items) if (Math.abs(x.f - f) < 1e-6 && sameSeq(x.sol.seq, sol.seq)) return false;
      stats.decoded++;
      const d = decode(inst, sol, true);
      if (!d.feasible) return false;
      const prof = planProfile(inst, d.lifts);
      const close = [];
      for (const x of items) if (planDistance(prof, x.prof, weights) < minDist) {
        if (x.f <= f + 1e-9) return false;               // un planning proche et au moins aussi bon est déjà gardé
        close.push(x);
      }
      if (close.length) items = items.filter(x => !close.includes(x));
      items.push({ sol: cloneSol(sol), f, cost: d.cost, lifts: d.lifts, prof }); stats.kept++;
      if (items.length > size) {
        let w = 0; for (let k = 1; k < items.length; k++) if (items[k].f > items[w].f) w = k;
        items.splice(w, 1);
      }
      update();
      return true;
    },
    list(best) { prune(best); return items.map(({ sol, f, cost, lifts }) => ({ sol, f, cost, lifts })).sort((a, b) => a.f - b.f); },
    get size() { return items.length; },
    stats,
  };
}

function sameSeq(a, b) {
  for (let g = 0; g < a.length; g++) {
    const x = a[g], y = b[g];
    if (x.length !== y.length) return false;
    for (let k = 0; k < x.length; k++) if (x[k] !== y[k]) return false;
  }
  return true;
}

function mutateN(inst, s, rnd, n) { let c = s; for (let i = 0; i < n; i++) c = mutate(inst, c, rnd); return c; }
const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

/**
 * Variantes : sélection gloutonne max-min parmi des plannings { cost, prof } (prof : planProfile).
 * La moins chère d'abord, puis à chaque étape le candidat dont la distance minimale aux plannings déjà retenus est la
 * plus grande, parmi ceux de coût ≤ meilleur + max(tol, tolRel × meilleur). Arrêt à `count` plannings, ou quand
 * les candidats restants sont tous à moins de minDist (quasi identiques). Résultat trié par coût.
 */
export function selectVariants(cands, { tol = 100, tolRel = 0.03, count = 8, weights = PLAN_DIST_WEIGHTS, minDist = 0 } = {}) {
  if (!cands.length) return [];
  const sorted = [...cands].sort((a, b) => a.cost - b.cost), best = sorted[0].cost;
  const lim = best + Math.max(tol, tolRel * best);
  const cand = sorted.filter(c => c.cost <= lim + 1e-9);
  const chosen = [cand[0]], minD = cand.map(c => planDistance(c.prof, cand[0].prof, weights));
  minD[0] = -1;
  while (chosen.length < count) {
    let k = -1;
    for (let i = 0; i < cand.length; i++) if (minD[i] >= 0 && (k < 0 || minD[i] > minD[k] + 1e-12)) k = i;
    if (k < 0 || minD[k] < minDist || minD[k] <= 1e-9) break;
    chosen.push(cand[k]); minD[k] = -1;
    for (let i = 0; i < cand.length; i++) if (minD[i] >= 0) minD[i] = Math.min(minD[i], planDistance(cand[i].prof, cand[k].prof, weights));
  }
  return chosen.sort((a, b) => a.cost - b.cost);
}
