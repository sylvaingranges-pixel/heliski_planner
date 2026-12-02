// Planning (solution) commun à tous les solveurs : forme d'une solution, mise en conformité avec les contraintes entre
// groupes (mêmes itinéraires, pique-nique), solution initiale gloutonne. Utilisé par l'application, l'exploitation
// (js/ops.js) et les solveurs (js/solvers/) ; ne dépend d'aucun solveur.
import { BASE, convoyParams, picnicParams } from './model.js';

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
export const banned = (inst, g, r) => { const s = inst.start?.groups[g]; return !!s && (s.skied[r] === 1 || s.next === r); };
export const inactive = (inst, g) => { const s = inst.start?.groups[g]; return !!s && (s.done || s.noMore); };
// Mêmes itinéraires, journée en cours : itinéraires déjà ouverts (par n'importe quel groupe) — ils ne reviennent pas dans
// la liste commune, chaque groupe en retard les a dans son reste à faire (backlog).
export const usedRun = (inst, r) => inst.start?.used?.[r] === 1;
// Pique-nique : groupes qui y participent encore (journée en cours : ni arrivés, ni fini, pique-nique pas encore fait).
export const pkActive = (inst) => !!picnicParams(inst.params) && !inst.start?.picnic?.done;
export const pkFixed = (inst) => inst.start?.picnic?.run ?? -1;          // itinéraire du pique-nique déjà atteint par un groupe
export const pkJoins = (inst, g) => !inactive(inst, g) && inst.start?.picnic?.arrived?.[g] == null;

/** Groupe de référence des mêmes itinéraires : le groupe de tête, sinon le groupe actif à l'objectif le plus élevé. */
export function refGroup(inst) {
  const cv = convoyParams(inst.params, inst.groups.length);
  if (cv.lead >= 0 && !inactive(inst, cv.lead)) return cv.lead;
  let best = -1;
  for (let g = 0; g < inst.groups.length; g++) if (!inactive(inst, g) && (best < 0 || inst.targets[g] - startVert(inst, g) > inst.targets[best] - startVert(inst, best))) best = g;
  return best;
}
/** Dénivelé déjà fait (journée en cours : skié, en cours, descente imposée). */
export function startVert(inst, g) {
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
export function placePicnic(inst, sol) {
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
export function convoyNeed(inst) {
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

/** Nœud d'où repart le groupe pour sa 1re descente libre : base, fond de la descente en cours ou de la descente imposée. */
export const startNode = (inst, g) => {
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

/** Marge de dénivelé du groupe g avec la séquence q (≥ 0 : objectif atteint), dénivelé déjà fait compris. */
export function vertSlack(inst, g, q) {
  const sg = inst.start?.groups[g];
  let v = sg ? sg.vert + (sg.next >= 0 ? inst.vert[sg.next] : 0) : 0;
  for (const r of q) v += inst.vert[r];
  return v - inst.targets[g];
}

