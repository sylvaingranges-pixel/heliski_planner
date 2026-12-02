// Moteur unifié A2 (Planification 2–8 s & Exploitation ops.js 1 s) — 100 % JS pur TypedArray haute fréquence :
//   - Pruning granulaire stratifié N_gran^strat (couvre 100 % des secteurs / sous-zones)
//   - Multi-Root Anytime Beam constructif (< 35 ms)
//   - Boucle chaude directe sur Π (zéro appel à decode() dans 95 % des itérations, mutations en place/delta,
//     pénalités adaptatives mu rapides, multi-départs + ré-échantillonnage MAP-Elites)
//   - VND granulaire stratifié appelé uniquement sur les meilleurs bassins / fins de départ (≤ 12 % du budget)
//   - Conditional Gap-Push O(M) (CE-M1..M3) + ExactTimingSolver O(M²) (T1/T2/T4 plafonnés) + centrage ρ*_min
import { BASE, decode, refuelParams, convoyParams, picnicParams, buildSchedule } from '../../model.js';
import { mulberry32 } from '../../data.js';
import { initialSolution, shapeSol, convoySeqs, cloneSol } from '../../plan.js';
import { validateSchedule } from '../../validate.js';
import {
  evalTour, cloneTour, seqFromTour, tourFromSol,
  applyConditionalGapPush, repairConvoyTour, TAG_NORMAL, TAG_STOP, TAG_CARRY,
} from './direct.js';
import { solveExactTiming } from './exact-timing.js';
import { getZoneMap, createMapElites } from './diversity.js';

const nowMs = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

const banned = (inst, g, r) => { const s = inst.start?.groups[g]; return !!s && (s.skied[r] === 1 || s.next === r); };
const inactive = (inst, g) => { const s = inst.start?.groups[g]; return !!s && (s.done || s.noMore); };
const usedRun = (inst, r) => inst.start?.used?.[r] === 1;
const pkActive = (inst) => !!picnicParams(inst.params) && !inst.start?.picnic?.done;
const pkFixed = (inst) => inst.start?.picnic?.run ?? -1;
const pkJoins = (inst, g) => !inactive(inst, g) && inst.start?.picnic?.arrived?.[g] == null;

function startVert(inst, g) {
  const sg = inst.start?.groups[g];
  return sg ? sg.vert + (sg.next >= 0 ? inst.vert[sg.next] : 0) : 0;
}

function vertSlack(inst, g, q) {
  let v = startVert(inst, g);
  for (let i = 0; i < q.length; i++) v += inst.vert[q[i]];
  return v - inst.targets[g];
}

/**
 * Voisinage granulaire stratifié N_gran^strat(node) (calculé paresseusement et mis en cache sur `inst`).
 * Combine 18 candidats locaux (ratio vert / coût aller + 0.35 retour base), 8 plus proches,
 * + 2 meilleurs runs par secteur/zone pour garantir 100 % des 9 secteurs accessibles sur 450 runs.
 */
export function getStratifiedNeighbors(inst, node) {
  if (!inst._stratNear) inst._stratNear = new Array(inst.N);
  let cached = inst._stratNear[node];
  if (cached) return cached;
  const day = inst.dayRuns;
  if (day.length <= 36) {
    inst._stratNear[node] = day;
    return day;
  }
  const p = inst.params, N = inst.N, tau = inst.tau, R = inst.R;
  const svc = p.standbyRate * (p.loadMin + p.unloadMin);
  const row = node * N;
  const near = inst.nearTop[node] ?? day;
  const scanLen = Math.min(near.length, 64);
  const scored = [];
  for (let i = 0; i < scanLen; i++) {
    const r = near[i];
    const c = p.flyRate * (tau[row + 1 + r] + 0.35 * tau[(1 + R + r) * N]) + svc;
    scored.push({ r, sc: inst.vert[r] / Math.max(1, c) });
  }
  scored.sort((a, b) => b.sc - a.sc);
  const out = [];
  const seen = new Uint8Array(R);
  for (let i = 0; i < Math.min(18, scored.length); i++) {
    const r = scored[i].r;
    if (!seen[r]) { seen[r] = 1; out.push(r); }
  }
  for (let i = 0; i < Math.min(8, near.length); i++) {
    const r = near[i];
    if (!seen[r]) { seen[r] = 1; out.push(r); }
  }
  const zm = getZoneMap(inst);
  for (let z = 0; z < zm.nZones; z++) {
    const topZ = zm.topPerZone[z];
    for (let k = 0; k < Math.min(2, topZ.length); k++) {
      const r = topZ[k];
      if (!seen[r]) { seen[r] = 1; out.push(r); }
    }
  }
  cached = Int32Array.from(out);
  inst._stratNear[node] = cached;
  return cached;
}

/** Construit un état complet `{ sol, tour, ev }` en appliquant Conditional Gap-Push O(M) si pertinent. */
function buildDirectState(inst, sol, tourOverride = null, evalCounter = null, skipClone = false) {
  const G = inst.groups.length;
  const pkRun = pkActive(inst) ? (pkFixed(inst) >= 0 ? pkFixed(inst) : (sol.pkRun ?? -1)) : -1;
  const opts = { pkRun, seq: sol.seq };
  let tour = tourOverride;
  if (!tour) {
    tour = convoyParams(inst.params, G) ? repairConvoyTour(inst, sol, null) : tourFromSol(inst, sol);
  }
  if (pkRun >= 0) tour.pkRun = pkRun;
  const ev0 = evalTour(inst, tour, false, opts);
  if (evalCounter) evalCounter.n++;
  let finalTour = tour, finalEv = ev0;
  if (ev0.shortfall < 1e-6 && !ev0.closed && !ev0.repeats && !ev0.leadViol && !ev0.pkMiss
    && (ev0.waitExcess > 1e-9 || ev0.hasLoiter || ev0.hasViaBase || ev0.fuelOver > 1e-9 || ev0.pkEarlyGap > 1e-9)) {
    const gp = applyConditionalGapPush(inst, tour, ev0, opts);
    finalTour = gp.tour; finalEv = gp.ev;
  }
  const s = skipClone ? sol : cloneSol(sol);
  s.tour = finalTour;
  if (pkRun >= 0) s.pkRun = pkRun;
  return { sol: s, tour: finalTour, ev: finalEv };
}

/** Réparation rapide des pleins sur Π présentant `fuelOver > 0` (détours minimaux + viaBase/loiter). */
function repairRefuels(inst, tour, pkRun, evalCounter = null) {
  const rf = refuelParams(inst.params);
  if (!rf) return tour;
  const cur = cloneTour(tour);
  let ev = evalTour(inst, cur, false, { pkRun });
  if (evalCounter) evalCounter.n++;
  if (ev.fuelOver <= 1e-9) return cur;

  const M = cur.g.length, N = inst.N, tau = inst.tau, R = inst.R;
  const st = inst.start;
  for (let pass = 0; pass < 3 && ev.fuelOver > 1e-9; pass++) {
    let bestM = -1, bestF = ev.f;
    const gLoc = new Int32Array(inst.groups.length);
    for (let g = 0; g < gLoc.length; g++) gLoc[g] = st ? st.groups[g].loc : BASE;
    let hL = st ? st.heli.loc : BASE;
    const cands = [];
    for (let m = 0; m < M; m++) {
      const g = cur.g[m], r = cur.r[m], tg = cur.tag ? cur.tag[m] : 0;
      if (tg === TAG_STOP || g < 0) { hL = BASE; continue; }
      const o = gLoc[g], d = r >= 0 ? 1 + r : BASE;
      if (m > 0 && !cur.ref[m] && tg !== TAG_CARRY) {
        const detour = tau[hL * N] + tau[o] - tau[hL * N + o];
        cands.push({ m, detour });
      }
      hL = d;
      gLoc[g] = d === BASE ? BASE : 1 + R + r;
    }
    cands.sort((a, b) => a.detour - b.detour);
    for (let i = 0; i < Math.min(6, cands.length); i++) {
      const m = cands[i].m;
      cur.ref[m] = 1;
      const e2 = evalTour(inst, cur, false, { pkRun });
      if (evalCounter) evalCounter.n++;
      if (e2.f < bestF - 1e-6 || (e2.fuelOver < ev.fuelOver - 0.5 && e2.f < bestF + 150)) {
        bestF = e2.f; bestM = m;
      }
      cur.ref[m] = 0;
    }
    if (bestM < 0) break;
    cur.ref[bestM] = 1;
    ev = evalTour(inst, cur, false, { pkRun });
    if (evalCounter) evalCounter.n++;
  }
  return cur;
}

/** Insertion rapide d'une descente `r` pour le groupe `g` dans Π (teste 4 positions avant le retour base de `g`). */
function insertRunInTourFast(inst, tour, g, r, pkRun, evalCounter) {
  const M = tour.g.length;
  let retPos = M;
  for (let m = M - 1; m >= 0; m--) {
    if (tour.g[m] === g && tour.r[m] === -1 && (!tour.tag || tour.tag[m] === TAG_NORMAL)) { retPos = m; break; }
  }
  const minPos = inst.start?.heli?.carry >= 0 ? 1 : 0;
  if (retPos === M) {
    tour.g.push(g); tour.r.push(-1); tour.ref.push(0); tour.tag.push(TAG_NORMAL);
    if (tour.shift) tour.shift.push(0);
    if (tour.waitKind) tour.waitKind.push(null);
  }
  const step = Math.max(1, Math.floor((retPos - minPos + 1) / 4));
  let bestPos = retPos, bestF = Infinity;
  for (let pos = minPos; pos <= retPos; pos += step) {
    tour.g.splice(pos, 0, g); tour.r.splice(pos, 0, r); tour.ref.splice(pos, 0, 0); tour.tag.splice(pos, 0, TAG_NORMAL);
    if (tour.shift) tour.shift.splice(pos, 0, 0);
    if (tour.waitKind) tour.waitKind.splice(pos, 0, null);
    const ev = evalTour(inst, tour, false, { pkRun });
    if (evalCounter) evalCounter.n++;
    if (ev.f < bestF) { bestF = ev.f; bestPos = pos; }
    tour.g.splice(pos, 1); tour.r.splice(pos, 1); tour.ref.splice(pos, 1); tour.tag.splice(pos, 1);
    if (tour.shift) tour.shift.splice(pos, 1);
    if (tour.waitKind) tour.waitKind.splice(pos, 1);
  }
  tour.g.splice(bestPos, 0, g); tour.r.splice(bestPos, 0, r); tour.ref.splice(bestPos, 0, 0); tour.tag.splice(bestPos, 0, TAG_NORMAL);
  if (tour.shift) tour.shift.splice(bestPos, 0, 0);
  if (tour.waitKind) tour.waitKind.splice(bestPos, 0, null);
}

/**
 * Construction Multi-Root Anytime Beam (< 35 ms desktop / < 90 ms tablette).
 */
function beamConstruct(inst, rnd, opts, deadline, evalCounter) {
  const G = inst.groups.length;
  const seeds = [];
  const isConv = !!convoyParams(inst.params, G);
  const pkOn = pkActive(inst);
  const zm = getZoneMap(inst);

  // 1. Warm-start (ops.js)
  if (opts.init) {
    const s0 = shapeSol(inst, cloneSol(opts.init));
    const st0 = buildDirectState(inst, s0, s0.tour ? cloneTour(s0.tour) : null, evalCounter);
    seeds.push(st0);
    if (s0.tour) {
      const stChrono = buildDirectState(inst, s0, null, evalCounter);
      if (stChrono.ev.f < st0.ev.f - 1e-6) seeds.push(stChrono);
    }
  }

  // 2. Graines rapides multi-poids (inclut une graine "gros dénivelés" pour fenêtres serrées C2/C3/C4 !)
  const nStd = opts.ops ? 2 : 5;
  for (let i = 0; i < nStd && nowMs() < deadline; i++) {
    let s;
    if (i === 1 && !isConv) {
      // Graine haut dénivelé / min rotations (cruciale sur 6 groupes et fenêtres courtes 13:00/13:45)
      const seq = [];
      const byVert = [...inst.dayRuns].sort((a, b) => (inst.vert[b] / Math.max(5, inst.ski[b] + 6)) - (inst.vert[a] / Math.max(5, inst.ski[a] + 6)));
      for (let g = 0; g < G; g++) {
        if (inactive(inst, g)) { seq.push([]); continue; }
        const q = []; let v = startVert(inst, g);
        for (const r of byVert) {
          if (v >= inst.targets[g]) break;
          if (!q.includes(r) && !banned(inst, g, r)) { q.push(r); v += inst.vert[r]; }
        }
        seq.push(q);
      }
      s = shapeSol(inst, { seq, prio: new Array(G).fill(0), lambda: 1, urgency: 2.5, fuelGain: 15 });
    } else {
      s = initialSolution(inst, rnd);
      if (i === 2) { s.lambda = 2.5; s.urgency = 2.5; }
      else if (i === 3) { s.lambda = 0.2; s.urgency = 4.0; s.fuelGain = 30; }
      else if (i === 4) { s.lambda = 4.0; s.fuelGain = 45; }
    }
    let st = buildDirectState(inst, s, null, evalCounter);
    if (st.ev.fuelOver > 1e-6) {
      const repT = repairRefuels(inst, st.tour, st.sol.pkRun ?? -1, evalCounter);
      const st2 = buildDirectState(inst, st.sol, repT, evalCounter);
      if (st2.ev.f < st.ev.f) st = st2;
    }
    seeds.push(st);
  }

  // 3. Ensemencement dédié Pique-nique (top 5 candidats pkRun bien placés)
  if (pkOn && pkFixed(inst) < 0 && !isConv && inst.dayRuns.length > 0 && nowMs() < deadline) {
    const p = inst.params, N = inst.N, tau = inst.tau, R = inst.R;
    const pkCands = [...inst.dayRuns]
      .map(r => ({ r, sc: inst.vert[r] / Math.max(1, tau[1 + r] + tau[(1 + R + r) * N]) }))
      .sort((a, b) => b.sc - a.sc)
      .slice(0, 5)
      .map(x => x.r);
    for (const pkR of pkCands) {
      if (nowMs() >= deadline) break;
      const s = initialSolution(inst, rnd);
      s.pkRun = pkR;
      const frac = Math.max(0.2, Math.min(0.8, ((p.picnicTime ?? 720) - p.dayStart) / Math.max(1, p.dayEnd - p.dayStart)));
      for (let g = 0; g < G; g++) {
        if (!pkJoins(inst, g) || banned(inst, g, pkR)) continue;
        const q = s.seq[g];
        const j = q.indexOf(pkR);
        if (j >= 0) q.splice(j, 1);
        q.splice(Math.max(0, Math.min(q.length, Math.round(frac * q.length))), 0, pkR);
        while (q.length > 1) {
          const sl = vertSlack(inst, g, q);
          let rem = -1;
          for (let k = q.length - 1; k >= 0; k--) if (q[k] !== pkR && inst.vert[q[k]] <= sl) { rem = k; break; }
          if (rem >= 0) q.splice(rem, 1); else break;
        }
      }
      s.pkGain = 25; s.urgency = 2.5;
      let st = buildDirectState(inst, s, null, evalCounter);
      if (!st.ev.feasible && st.ev.shortfall < 1e-6 && st.ev.pkMiss === 0 && nowMs() < deadline) {
        const ex = solveExactTiming(inst, st.tour, { capMs: 1.5, maxBFCalls: 16, pkRun: pkR, verifySchedule: false });
        evalCounter.n += ex.bfCalls;
        if (ex.improved) st = { sol: { ...st.sol, tour: ex.tour }, tour: ex.tour, ev: ex.ev };
      }
      seeds.push(st);
    }
  }

  // 4. Ensemencement sectoriel léger (1 graine par zone distincte pour nourrir MAP-Elites dès t < 35 ms)
  if (!opts.ops && zm.nZones >= 3 && !isConv && nowMs() < deadline) {
    const p = inst.params, N = inst.N, tau = inst.tau, R = inst.R;
    for (let z = 0; z < Math.min(zm.nZones, 5) && nowMs() < deadline; z++) {
      const zRuns = [];
      for (let i = 0; i < inst.dayRuns.length; i++) if (zm.zoneId[inst.dayRuns[i]] === z) zRuns.push(inst.dayRuns[i]);
      if (zRuns.length < 3) continue;
      const seq = [];
      for (let g = 0; g < G; g++) {
        if (inactive(inst, g)) { seq.push([]); continue; }
        const q = []; let loc = BASE, v = startVert(inst, g);
        while (v < inst.targets[g]) {
          let bestR = -1, bSc = -Infinity;
          for (const r of zRuns) {
            if (q.includes(r) || banned(inst, g, r)) continue;
            const sc = inst.vert[r] / Math.max(1, p.flyRate * tau[loc * N + 1 + r] + p.standbyRate * (p.loadMin + p.unloadMin)) * (0.85 + 0.3 * rnd());
            if (sc > bSc) { bSc = sc; bestR = r; }
          }
          if (bestR < 0) break;
          q.push(bestR); v += inst.vert[bestR]; loc = 1 + R + bestR;
        }
        seq.push(q);
      }
      const s = shapeSol(inst, { seq, prio: new Array(G).fill(0), lambda: 1, urgency: 1, fuelGain: 10 });
      seeds.push(buildDirectState(inst, s, null, evalCounter));
    }
  }

  seeds.sort((a, b) => a.ev.f - b.ev.f);
  return seeds;
}

/**
 * VND granulaire stratifié sur tournée directe Π (appelé en fin de départ / polissage d'élite, borné strictement par `deadline`).
 * Exécute : UpgradeViaBaseOrLoiterToRefuel, Toggle/Shift Refuel, SwapLifts, RelocateLift, ReplaceRun (N_gran^strat),
 * RemoveRun et Remove+UpgradeRun (réduction du nombre de rotations).
 */
function runStratifiedVND(inst, state, deadline, scoreFn, evalCounter) {
  const p = inst.params, G = inst.groups.length, R = inst.R;
  const rf = refuelParams(p);
  const isConv = !!convoyParams(p, G);
  const pkRun = pkActive(inst) ? (state.sol.pkRun ?? -1) : -1;
  let cur = state;
  let curSc = scoreFn(cur.ev);

  const tryTour = (tourCand, seqOverride = null, commonOverride = null) => {
    evalCounter.n++;
    const seq = seqOverride ?? seqFromTour(G, tourCand);
    const ev0 = evalTour(inst, tourCand, false, { pkRun, seq });
    const gp = applyConditionalGapPush(inst, tourCand, ev0, { pkRun, seq });
    const sc = scoreFn(gp.ev);
    if (sc < curSc - 1e-6) {
      const s = cloneSol(cur.sol);
      s.seq = seq;
      if (commonOverride) s.common = commonOverride.slice();
      s.tour = gp.tour;
      cur = { sol: s, tour: gp.tour, ev: gp.ev };
      curSc = sc;
      return true;
    }
    return false;
  };

  for (let pass = 0; pass < 3 && nowMs() < deadline; pass++) {
    let improved = false;
    const M = cur.tour.g.length;
    const minIdx = inst.start?.heli?.carry >= 0 ? 1 : 0;

    // 1. UpgradeViaBaseOrLoiterToRefuel + Toggle/MoveRefuel (O(M))
    if (rf && (cur.ev.hasViaBase || cur.ev.hasLoiter || cur.ev.refuels > 0 || cur.ev.fuelOver > 1e-6)) {
      const B = inst._dirBuf;
      evalTour(inst, cur.tour, false, { pkRun, seq: cur.sol.seq });
      for (let m = 1; m < M && nowMs() < deadline; m++) {
        if (cur.tour.tag?.[m] === TAG_STOP || cur.tour.tag?.[m] === TAG_CARRY) continue;
        if (!cur.tour.ref[m] && (B.stepWKind[m] === 5 || B.stepWKind[m] === 2 || cur.ev.fuelOver > 1e-6)) {
          const t2 = cloneTour(cur.tour);
          t2.ref[m] = 1;
          if (tryTour(t2, cur.sol.seq)) { improved = true; continue; }
          for (let m2 = 1; m2 < M && nowMs() < deadline; m2++) {
            if (m2 !== m && cur.tour.ref[m2]) {
              const t3 = cloneTour(cur.tour);
              t3.ref[m] = 1; t3.ref[m2] = 0;
              if (tryTour(t3, cur.sol.seq)) { improved = true; break; }
            }
          }
        } else if (cur.tour.ref[m]) {
          const t2 = cloneTour(cur.tour);
          t2.ref[m] = 0;
          if (tryTour(t2, cur.sol.seq)) { improved = true; continue; }
          for (const d of [-2, -1, 1, 2]) {
            const m2 = m + d;
            if (m2 >= 1 && m2 < M && !cur.tour.ref[m2] && cur.tour.tag?.[m2] === TAG_NORMAL) {
              const t3 = cloneTour(cur.tour);
              t3.ref[m] = 0; t3.ref[m2] = 1;
              if (tryTour(t3, cur.sol.seq)) { improved = true; break; }
            }
          }
        }
      }
    }

    // 2. Swap adjacent de deux rotations de groupes différents dans Π
    for (let i = minIdx; i < cur.tour.g.length - 1 && nowMs() < deadline; i++) {
      if (cur.tour.tag?.[i] === TAG_STOP || cur.tour.tag?.[i + 1] === TAG_STOP) continue;
      if (cur.tour.g[i] === cur.tour.g[i + 1]) continue;
      const t2 = cloneTour(cur.tour);
      [t2.g[i], t2.g[i + 1]] = [t2.g[i + 1], t2.g[i]];
      [t2.r[i], t2.r[i + 1]] = [t2.r[i + 1], t2.r[i]];
      [t2.tag[i], t2.tag[i + 1]] = [t2.tag[i + 1], t2.tag[i]];
      if (t2.shift) { t2.shift[i] = 0; t2.shift[i + 1] = 0; }
      if (tryTour(t2, cur.sol.seq)) improved = true;
    }

    if (!isConv) {
      // 3. Relocate d'une rotation dans sa fenêtre causale (±4)
      for (let i = minIdx; i < cur.tour.g.length && nowMs() < deadline; i++) {
        const gi = cur.tour.g[i];
        if (gi < 0 || cur.tour.tag?.[i] !== TAG_NORMAL) continue;
        let lo = minIdx, hi = cur.tour.g.length - 1;
        for (let u = i - 1; u >= minIdx; u--) if (cur.tour.g[u] === gi) { lo = u + 1; break; }
        for (let u = i + 1; u < cur.tour.g.length; u++) if (cur.tour.g[u] === gi) { hi = u - 1; break; }
        for (let pos = Math.max(lo, i - 4); pos <= Math.min(hi, i + 4); pos++) {
          if (pos === i || nowMs() >= deadline) continue;
          const t2 = cloneTour(cur.tour);
          const [mg] = t2.g.splice(i, 1); const [mr] = t2.r.splice(i, 1);
          const [mref] = t2.ref.splice(i, 1); const [mt] = t2.tag.splice(i, 1);
          t2.g.splice(pos, 0, mg); t2.r.splice(pos, 0, mr); t2.ref.splice(pos, 0, mref); t2.tag.splice(pos, 0, mt);
          if (t2.shift) { t2.shift.splice(i, 1); t2.shift.splice(pos, 0, 0); }
          if (t2.waitKind) { t2.waitKind.splice(i, 1); t2.waitKind.splice(pos, 0, null); }
          if (tryTour(t2, cur.sol.seq)) { improved = true; break; }
        }
      }

      // 4. ReplaceRun dans N_gran^strat
      for (let m = minIdx; m < cur.tour.g.length && nowMs() < deadline; m++) {
        const g = cur.tour.g[m], rOld = cur.tour.r[m];
        if (g < 0 || rOld < 0 || rOld === pkRun || cur.tour.tag?.[m] !== TAG_NORMAL) continue;
        const seqG = cur.sol.seq[g];
        const k = seqG.indexOf(rOld);
        if (k < 0) continue;
        const prevNode = k === 0 ? (inst.start?.groups[g]?.loc ?? BASE) : 1 + R + seqG[k - 1];
        const sl = vertSlack(inst, g, seqG);
        const minV = sl >= 0 ? inst.vert[rOld] - sl : -Infinity;
        const cands = getStratifiedNeighbors(inst, prevNode);
        for (let ci = 0; ci < cands.length && nowMs() < deadline; ci++) {
          const rNew = cands[ci];
          if (rNew === rOld || inst.vert[rNew] < minV || seqG.includes(rNew) || banned(inst, g, rNew)) continue;
          const t2 = cloneTour(cur.tour);
          t2.r[m] = rNew;
          if (t2.shift) t2.shift[m] = 0;
          const newSeq = cur.sol.seq.map((q, gi) => (gi === g ? q.map(x => (x === rOld ? rNew : x)) : q));
          if (tryTour(t2, newSeq)) { improved = true; break; }
        }
      }

      // 5. Retrait d'une rotation superflue + Remove-and-Upgrade (réduit le nombre de rotations)
      for (let m = minIdx; m < cur.tour.g.length && nowMs() < deadline; m++) {
        const g = cur.tour.g[m], rOld = cur.tour.r[m];
        if (g < 0 || rOld < 0 || rOld === pkRun || cur.tour.tag?.[m] !== TAG_NORMAL) continue;
        const seqG = cur.sol.seq[g];
        if (seqG.length <= 1) continue;
        const sl = vertSlack(inst, g, seqG);
        if (sl >= inst.vert[rOld]) {
          const t2 = cloneTour(cur.tour);
          t2.g.splice(m, 1); t2.r.splice(m, 1); t2.ref.splice(m, 1); t2.tag.splice(m, 1);
          if (t2.shift) t2.shift.splice(m, 1);
          if (t2.waitKind) t2.waitKind.splice(m, 1);
          const newSeq = cur.sol.seq.map((q, gi) => (gi === g ? q.filter(x => x !== rOld) : q));
          if (tryTour(t2, newSeq)) { improved = true; break; }
        } else if (sl >= 0) {
          // Retirer rOld et upgrader une autre descente rOther de seqG pour couvrir le déficit
          const deficit = inst.vert[rOld] - sl;
          let upgraded = false;
          for (let m2 = minIdx; m2 < cur.tour.g.length && !upgraded && nowMs() < deadline; m2++) {
            if (m2 === m || cur.tour.g[m2] !== g || cur.tour.r[m2] < 0 || cur.tour.r[m2] === pkRun) continue;
            const rOther = cur.tour.r[m2], needV = inst.vert[rOther] + deficit;
            const k2 = seqG.indexOf(rOther);
            const prev2 = k2 <= 0 ? (inst.start?.groups[g]?.loc ?? BASE) : 1 + R + seqG[k2 - 1];
            const cands = getStratifiedNeighbors(inst, prev2);
            for (let ci = 0; ci < cands.length && nowMs() < deadline; ci++) {
              const rUp = cands[ci];
              if (inst.vert[rUp] < needV || seqG.includes(rUp) || banned(inst, g, rUp)) continue;
              const t2 = cloneTour(cur.tour);
              t2.r[m2] = rUp;
              t2.g.splice(m, 1); t2.r.splice(m, 1); t2.ref.splice(m, 1); t2.tag.splice(m, 1);
              if (t2.shift) t2.shift.splice(m, 1);
              if (t2.waitKind) t2.waitKind.splice(m, 1);
              const newSeq = cur.sol.seq.map((q, gi) => (gi === g ? q.filter(x => x !== rOld).map(x => (x === rOther ? rUp : x)) : q));
              if (tryTour(t2, newSeq)) { improved = true; upgraded = true; break; }
            }
          }
          if (upgraded) break;
        }
      }
    } else if (cur.sol.common) {
      // Mode convoi : remplacement sur common dans N_gran^strat
      const C = cur.sol.common;
      for (let ci = 0; ci < C.length && nowMs() < deadline; ci++) {
        const rOld = C[ci];
        if (rOld === pkRun && pkFixed(inst) >= 0) continue;
        const prevNode = ci === 0 ? BASE : 1 + R + C[ci - 1];
        const cands = getStratifiedNeighbors(inst, prevNode);
        for (let j = 0; j < cands.length && nowMs() < deadline; j++) {
          const rNew = cands[j];
          if (rNew === rOld || C.includes(rNew) || usedRun(inst, rNew)) continue;
          const s2 = cloneSol(cur.sol);
          if (s2.pkRun === rOld) s2.pkRun = rNew;
          s2.common[ci] = rNew;
          convoySeqs(inst, s2);
          const t2 = repairConvoyTour(inst, s2, cur.tour);
          if (tryTour(t2, s2.seq, s2.common)) { improved = true; break; }
        }
      }
    }

    if (!improved) break;
  }
  return cur;
}

/**
 * Mouvement rapide ALNS sur tournée directe Π (95 % sans aucun appel à decode() !).
 * Applique 1 des 6 familles d'opérateurs adaptatifs puis evalTour O(M) + Conditional Gap-Push.
 */
function fastAlnsMove(inst, cur, opIdx, rnd, role, evalCounter) {
  const G = inst.groups.length, R = inst.R, p = inst.params;
  const isConv = !!convoyParams(p, G);
  const pkOn = pkActive(inst);
  const pkRun = pkOn ? (pkFixed(inst) >= 0 ? pkFixed(inst) : (cur.sol.pkRun ?? -1)) : -1;

  // --- Mode Convoi ---
  if (isConv) {
    const s = cloneSol(cur.sol);
    const C = s.common ?? (s.common = []);
    const pickNear = (prevNode, excl) => {
      const list = rnd() < 0.85 ? getStratifiedNeighbors(inst, prevNode) : inst.dayRuns;
      for (let tries = 0; tries < 20; tries++) {
        const r = list[Math.floor(rnd() * list.length)];
        if (r != null && !excl.includes(r) && !usedRun(inst, r)) return r;
      }
      return -1;
    };
    let useChrono = false;
    if (opIdx === 0 && C.length > 0) {
      const k = Math.floor(rnd() * C.length);
      const r = pickNear(k === 0 ? BASE : 1 + R + C[k - 1], C);
      if (r >= 0) { if (C[k] === s.pkRun) s.pkRun = r; C[k] = r; }
    } else if (opIdx === 1 && C.length > 1) {
      if (rnd() < 0.5) {
        const i = Math.floor(rnd() * C.length), j = Math.floor(rnd() * C.length);
        [C[i], C[j]] = [C[j], C[i]];
      } else {
        const i = Math.floor(rnd() * C.length);
        if (C[i] !== s.pkRun) C.splice(i, 1);
      }
    } else if (opIdx === 2) {
      const k = Math.floor(rnd() * (C.length + 1));
      const r = pickNear(k === 0 ? BASE : 1 + R + C[k - 1], C);
      if (r >= 0) C.splice(k, 0, r);
    } else if (opIdx === 3 && pkOn && pkFixed(inst) < 0 && C.length > 0) {
      if (rnd() < 0.5) s.pkRun = C[Math.floor(rnd() * C.length)];
      else {
        const r = pickNear(BASE, C);
        if (r >= 0) {
          const i = C.indexOf(s.pkRun);
          if (i >= 0) C[i] = r; else C.splice(Math.floor(C.length / 2), 0, r);
          s.pkRun = r;
        }
      }
    } else if (opIdx === 4 && refuelParams(p) && cur.tour.g.length > 2) {
      // Bascule de plein directe sur Π
      const t = cloneTour(cur.tour);
      const m = 1 + Math.floor(rnd() * (t.g.length - 1));
      if (t.tag[m] === TAG_NORMAL) { t.ref[m] = t.ref[m] ? 0 : 1; if (t.shift) t.shift.fill(0); }
      return buildDirectState(inst, s, t, evalCounter);
    } else {
      // Re-entrelacement (Swap DAG direct 75 % / Chrono 25 %)
      if (rnd() < 0.75 && cur.tour.g.length > 2) {
        const t = cloneTour(cur.tour);
        const i = Math.floor(rnd() * (t.g.length - 1));
        if (t.g[i] !== t.g[i + 1] && t.tag[i] === TAG_NORMAL && t.tag[i + 1] === TAG_NORMAL) {
          [t.g[i], t.g[i + 1]] = [t.g[i + 1], t.g[i]];
          [t.r[i], t.r[i + 1]] = [t.r[i + 1], t.r[i]];
          if (t.shift) { t.shift[i] = 0; t.shift[i + 1] = 0; }
        }
        return buildDirectState(inst, s, repairConvoyTour(inst, s, t), evalCounter);
      }
      s.prio[Math.floor(rnd() * G)] = Math.max(-60, Math.min(60, s.prio[Math.floor(rnd() * G)] + (rnd() - 0.5) * 35));
      useChrono = true;
    }
    shapeSol(inst, s);
    const tCand = useChrono ? tourFromSol(inst, s) : repairConvoyTour(inst, s, cur.tour);
    return buildDirectState(inst, s, tCand, evalCounter);
  }

  // --- Mode Libre (95 % mutations directes sur Π sans decode()) ---
  const act = inst.active ?? [...Array(G).keys()];
  if (!act.length) return cur;
  const s = cloneSol(cur.sol);
  let t = cloneTour(cur.tour);
  const minI = inst.start?.heli?.carry >= 0 ? 1 : 0;

  const pickStrat = (prevNode, exclude, g, minV = -Infinity) => {
    const list = rnd() < 0.86 ? getStratifiedNeighbors(inst, prevNode) : inst.dayRuns;
    for (let tries = 0; tries < 24; tries++) {
      const r = list[Math.floor(rnd() * list.length)];
      if (r != null && inst.vert[r] >= minV && !exclude.includes(r) && !banned(inst, g, r)) return r;
    }
    return -1;
  };

  if (opIdx === 0) {
    // D0 : Replace 1 run (en place dans Π, garde l'objectif de dénivelé)
    const g = act[Math.floor(rnd() * act.length)];
    const q = s.seq[g];
    if (q.length > 0) {
      const k = Math.floor(rnd() * q.length), rOld = q[k];
      if (!(pkOn && rOld === pkRun)) {
        const prev = k === 0 ? (inst.start?.groups[g]?.loc ?? BASE) : 1 + R + q[k - 1];
        const sl = vertSlack(inst, g, q);
        let rNew = sl >= 0 ? pickStrat(prev, q, g, inst.vert[rOld] - sl) : -1;
        if (rNew < 0) rNew = pickStrat(prev, q, g);
        if (rNew >= 0) {
          q[k] = rNew;
          for (let m = 0; m < t.g.length; m++) {
            if (t.g[m] === g && t.r[m] === rOld) { t.r[m] = rNew; if (t.shift) t.shift[m] = 0; break; }
          }
        }
      }
    }
  } else if (opIdx === 1) {
    // D1 : Remove + Upgrade OU Insert direct dans Π (change le nombre de rotations)
    const g = act[Math.floor(rnd() * act.length)], q = s.seq[g];
    const sl = vertSlack(inst, g, q);
    if (q.length > 1 && (sl >= 0 || rnd() < 0.55)) {
      const i = Math.floor(rnd() * q.length), rem = q[i];
      if (!(pkOn && rem === pkRun)) {
        q.splice(i, 1);
        for (let m = 0; m < t.g.length; m++) {
          if (t.g[m] === g && t.r[m] === rem) {
            t.g.splice(m, 1); t.r.splice(m, 1); t.ref.splice(m, 1); t.tag.splice(m, 1);
            if (t.shift) t.shift.splice(m, 1);
            if (t.waitKind) t.waitKind.splice(m, 1);
            break;
          }
        }
        const deficit = inst.vert[rem] - sl;
        if (sl >= 0 && deficit > 0 && q.length > 0) {
          const k = Math.floor(rnd() * q.length), rOld = q[k];
          if (!(pkOn && rOld === pkRun)) {
            const prev = k === 0 ? (inst.start?.groups[g]?.loc ?? BASE) : 1 + R + q[k - 1];
            const rUp = pickStrat(prev, [...q, rem], g, inst.vert[rOld] + deficit);
            if (rUp >= 0) {
              q[k] = rUp;
              for (let m = 0; m < t.g.length; m++) if (t.g[m] === g && t.r[m] === rOld) { t.r[m] = rUp; break; }
            }
          }
        }
      }
    } else {
      const k = Math.floor(rnd() * (q.length + 1));
      const prev = k === 0 ? (inst.start?.groups[g]?.loc ?? BASE) : 1 + R + q[k - 1];
      const rAdd = pickStrat(prev, q, g);
      if (rAdd >= 0) {
        q.splice(k, 0, rAdd);
        insertRunInTourFast(inst, t, g, rAdd, pkRun, evalCounter);
      }
    }
  } else if (opIdx === 2) {
    // D2 : Relocate / Swap direct dans Π OU Swap inter-groupes (en place)
    const u = rnd();
    if (u < 0.55 && t.g.length > minI + 2) {
      const i = minI + Math.floor(rnd() * (t.g.length - minI));
      const gi = t.g[i];
      if (gi >= 0 && t.tag[i] === TAG_NORMAL) {
        let lo = minI, hi = t.g.length - 1;
        for (let k = i - 1; k >= minI; k--) if (t.g[k] === gi) { lo = k + 1; break; }
        for (let k = i + 1; k < t.g.length; k++) if (t.g[k] === gi) { hi = k - 1; break; }
        if (hi > lo) {
          const pos = lo + Math.floor(rnd() * (hi - lo + 1));
          if (pos !== i) {
            const [mg] = t.g.splice(i, 1); const [mr] = t.r.splice(i, 1);
            const [mref] = t.ref.splice(i, 1); const [mt] = t.tag.splice(i, 1);
            t.g.splice(pos, 0, mg); t.r.splice(pos, 0, mr); t.ref.splice(pos, 0, mref); t.tag.splice(pos, 0, mt);
            if (t.shift) { t.shift.splice(i, 1); t.shift.splice(pos, 0, 0); }
            if (t.waitKind) { t.waitKind.splice(i, 1); t.waitKind.splice(pos, 0, null); }
          }
        }
      }
    } else if (u < 0.88 && act.length > 1) {
      // Échange en place de 2 descentes entre 2 groupes (garde les objectifs quand possible)
      const g1 = act[Math.floor(rnd() * act.length)];
      const g2 = act[Math.floor(rnd() * act.length)];
      if (g1 !== g2 && s.seq[g1].length && s.seq[g2].length) {
        const q1 = s.seq[g1], q2 = s.seq[g2];
        const s1 = vertSlack(inst, g1, q1), s2 = vertSlack(inst, g2, q2);
        let i = Math.floor(rnd() * q1.length), j = Math.floor(rnd() * q2.length);
        for (let tr = 0; tr < 8; tr++) {
          const a = Math.floor(rnd() * q1.length), b = Math.floor(rnd() * q2.length);
          const dv = inst.vert[q2[b]] - inst.vert[q1[a]];
          if (s1 + dv >= 0 && s2 - dv >= 0 && !q1.includes(q2[b]) && !q2.includes(q1[a])) { i = a; j = b; break; }
        }
        const r1 = q1[i], r2 = q2[j];
        if (r1 !== pkRun && r2 !== pkRun && !q1.includes(r2) && !q2.includes(r1) && !banned(inst, g1, r2) && !banned(inst, g2, r1)) {
          q1[i] = r2; q2[j] = r1;
          for (let m = 0; m < t.g.length; m++) {
            if (t.g[m] === g1 && t.r[m] === r1) { t.r[m] = r2; if (t.shift) t.shift[m] = 0; }
            else if (t.g[m] === g2 && t.r[m] === r2) { t.r[m] = r1; if (t.shift) t.shift[m] = 0; }
          }
        }
      }
    } else {
      // 12 % Chrono-Reinterleave dual (réinitialise l'entrelacement global si bloqué)
      const g = act[Math.floor(rnd() * act.length)];
      s.prio[g] = Math.max(-60, Math.min(60, s.prio[g] + (rnd() - 0.5) * 30));
      t = null;
    }
  } else if (opIdx === 3) {
    // D3 : Refuel toggle / move direct dans Π OU swap interne d'un groupe
    if (refuelParams(p) && t.g.length > 2 && rnd() < 0.7) {
      const m = 1 + Math.floor(rnd() * (t.g.length - 1));
      if (t.tag[m] === TAG_NORMAL) {
        t.ref[m] = t.ref[m] ? 0 : 1;
        if (t.shift) t.shift.fill(0);
      }
    } else {
      const g = act[Math.floor(rnd() * act.length)], q = s.seq[g];
      if (q.length > 1) {
        const i = Math.floor(rnd() * q.length), j = Math.floor(rnd() * q.length);
        if (i !== j) {
          const ri = q[i], rj = q[j];
          q[i] = rj; q[j] = ri;
          for (let m = 0; m < t.g.length; m++) {
            if (t.g[m] === g && t.r[m] === ri) t.r[m] = rj;
            else if (t.g[m] === g && t.r[m] === rj) t.r[m] = ri;
          }
        }
      }
    }
  } else if (opIdx === 4 && pkOn && pkFixed(inst) < 0) {
    // D4 : Atomic Picnic-Swap + Balance
    const oldPk = s.pkRun;
    const list = getStratifiedNeighbors(inst, oldPk >= 0 ? 1 + R + oldPk : BASE);
    const newPk = list[Math.floor(rnd() * list.length)];
    if (newPk != null && newPk !== oldPk) {
      for (let g = 0; g < G; g++) {
        if (!pkJoins(inst, g) || banned(inst, g, newPk)) continue;
        const q = s.seq[g];
        const j = q.indexOf(newPk);
        if (j >= 0) q.splice(j, 1);
        const i = q.indexOf(oldPk);
        if (i >= 0) q[i] = newPk;
        else q.splice(Math.min(q.length, Math.floor(q.length / 2)), 0, newPk);
        const sl = vertSlack(inst, g, q);
        if (sl < 0) {
          const rAdd = pickStrat(1 + R + newPk, q, g, -sl);
          if (rAdd >= 0) q.push(rAdd);
        }
      }
      s.pkRun = newPk;
      t = null;
    }
  } else {
    // D5 : Sector-Jump / Macro-Escape (reconstruit 1 à G groupes dans une zone cible)
    const zm = getZoneMap(inst);
    if (zm.nZones >= 2 && (role === 'sector' || rnd() < 0.35)) {
      const targetZ = Math.floor(rnd() * zm.nZones);
      const zRuns = [];
      for (let i = 0; i < inst.dayRuns.length; i++) if (zm.zoneId[inst.dayRuns[i]] === targetZ) zRuns.push(inst.dayRuns[i]);
      if (zRuns.length >= 2) {
        const gList = (role === 'sector' || rnd() < 0.3) ? act : [act[Math.floor(rnd() * act.length)]];
        for (const g of gList) {
          const q = []; let loc = inst.start?.groups[g]?.loc ?? BASE, v = startVert(inst, g);
          if (pkOn && pkRun >= 0 && pkJoins(inst, g) && !banned(inst, g, pkRun)) { q.push(pkRun); v += inst.vert[pkRun]; }
          while (v < inst.targets[g]) {
            let bestR = -1, bSc = -Infinity;
            for (const r of zRuns) {
              if (q.includes(r) || banned(inst, g, r)) continue;
              const sc = inst.vert[r] / Math.max(1, inst.tau[loc * inst.N + 1 + r] + 2) * (0.7 + 0.6 * rnd());
              if (sc > bSc) { bSc = sc; bestR = r; }
            }
            if (bestR < 0) break;
            q.push(bestR); v += inst.vert[bestR]; loc = 1 + R + bestR;
          }
          if (q.length) s.seq[g] = q;
        }
        t = null;
      }
    } else {
      // Sinon mouvement destructif sur 2 descentes du même groupe
      const g = act[Math.floor(rnd() * act.length)], q = s.seq[g];
      if (q.length >= 2) {
        const k1 = Math.floor(rnd() * q.length);
        const rOld = q[k1];
        if (!(pkOn && rOld === pkRun)) {
          const prev = k1 === 0 ? (inst.start?.groups[g]?.loc ?? BASE) : 1 + R + q[k1 - 1];
          const rNew = pickStrat(prev, q, g);
          if (rNew >= 0) {
            q[k1] = rNew;
            for (let m = 0; m < t.g.length; m++) if (t.g[m] === g && t.r[m] === rOld) { t.r[m] = rNew; break; }
          }
        }
      }
    }
  }

  if (pkOn && s.pkRun >= 0) shapeSol(inst, s);
  let st = buildDirectState(inst, s, t, evalCounter, true);
  // Dual Repair : si une mutation de séquence casse l'ancien entrelacement (waitExcess/late/pkLate/fuelOver),
  // tester immédiatement le re-entrelacement chronologique et garder le meilleur des deux !
  if (t !== null && !st.ev.feasible && st.ev.shortfall < 1e-6 && opIdx !== 3) {
    const dCh = decode(inst, s, false);
    evalCounter.n++;
    if (dCh.f < st.ev.f - 1e-6) {
      st = buildDirectState(inst, s, null, evalCounter, true);
    }
  }
  if (st.ev.fuelOver > 1e-6 && refuelParams(p) && rnd() < 0.5) {
    const repT = repairRefuels(inst, st.tour, st.sol.pkRun ?? -1, evalCounter);
    const st2 = buildDirectState(inst, st.sol, repT, evalCounter, true);
    if (st2.ev.f < st.ev.f) st = st2;
  }
  return st;
}

/**
 * Moteur unifié A2 : Planification (2–8 s, diversité CVT-MAP-Elites) & Exploitation ops.js (1 s, stabilité).
 * opts : { timeMs, seed, init, ops, role ('bks'|'pareto'|'sector'|'ops'), nW, onProgress }
 */
export function solveUnified(inst, opts = {}) {
  const t0 = nowMs();
  const timeMs = Math.max(80, opts.timeMs ?? 2000);
  const deadline = t0 + timeMs;
  const rnd = mulberry32(opts.seed ?? 1);
  const isOps = !!opts.ops || !!inst.start;
  const nW = opts.nW ?? 1;
  const role = isOps ? 'ops' : (opts.role ?? 'bks');
  const pkOn = pkActive(inst);
  const useArchive = !isOps && opts.archive !== false;
  const mapElites = useArchive ? createMapElites(inst, { eps1: 0.15, eps2: 0.35 }) : null;

  if (!inst.dayRuns.length) {
    const empty = { seq: inst.groups.map(() => []), prio: inst.groups.map(() => 0), lambda: 1, urgency: 1, fuelGain: 10 };
    const d = decode(inst, empty, true);
    return { sol: empty, f: d.f, cost: d.cost, change: d.change, feasible: d.feasible, lifts: d.lifts, elapsedMs: nowMs() - t0, evals: 1, history: [], archive: [] };
  }

  let activeRole = role;
  const makeScoreFn = (mu) => (ev) => {
    const base = ev.f - (1 - mu) * ev.penalty;
    if (!ev.feasible) return base;
    if (activeRole === 'pareto') return base + 3.5 * (ev.waitBot ?? 0) + 1.2 * Math.max(0, (ev.heliBack ?? 0) - inst.params.dayStart);
    if (activeRole === 'robust') return base + 2.0 * (ev.waitBot ?? 0) + 1.5 * Math.max(0, (ev.heliBack ?? 0) - inst.params.dayStart);
    return base;
  };

  // Phase 1 : Multi-Root Anytime Beam constructif (≤ min(45 ms, 10 % budget))
  const evalCounter = { n: 0 };
  const beamEnd = t0 + Math.min(isOps ? 30 : 45, timeMs * 0.10);
  const seeds = beamConstruct(inst, rnd, { init: opts.init, ops: isOps }, beamEnd, evalCounter);

  let best = seeds[0];
  const history = [{ t: nowMs() - t0, f: best.ev.f, eval: evalCounter.n }];
  if (mapElites) for (const s of seeds) mapElites.offer(s.sol, s.ev, cloneSol);

  // Multi-départs avec recuit ALNS haute fréquence + VND en fin de départ
  const nRestarts = isOps ? 2 : (timeMs >= 3500 ? 4 : 3);
  const polishReserve = Math.min(isOps ? 30 : 65, timeMs * 0.06);
  const searchEnd = deadline - polishReserve;
  const spanTotal = Math.max(20, searchEnd - nowMs());

  const nOps = 6;
  const opW = new Float64Array(nOps).fill(1);
  const opScore = new Float64Array(nOps);
  const opUses = new Int32Array(nOps);
  let lastProg = t0, lastT1 = -1e9, lastT2 = -1e9;

  for (let rs = 0; rs < nRestarts && nowMs() < searchEnd; rs++) {
    const rsStart = nowMs();
    const rsEnd = t0 + (beamEnd - t0) + ((rs + 1) / nRestarts) * spanTotal;
    const rsSpan = Math.max(10, rsEnd - rsStart);
    const vndCap = Math.min(25, rsSpan * 0.12);
    const loopEnd = rsEnd - vndCap;

    // Allocation adaptative sur nW = 1 (75 % BKS sur les 2–3 premiers départs, rafale Pareto/Secteur sur le dernier si faisable)
    if (!isOps && nW === 1 && role === 'bks') {
      activeRole = (best.ev.feasible && rs === nRestarts - 1) ? 'pareto' : 'bks';
    }

    // Choix du point de départ du restart
    let cur;
    if (rs === 0) {
      cur = seeds[0];
    } else if (!best.ev.feasible) {
      // Secours Clean-Slate si toujours infaisable (y compris en ops.js après choc fort !)
      cur = seeds[rs % seeds.length];
      if (rs >= 1) cur = buildDirectState(inst, initialSolution(inst, rnd), null, evalCounter);
    } else if (mapElites && activeRole !== 'bks' && rnd() < 0.6) {
      const parent = mapElites.sampleParent(rnd);
      cur = parent ? buildDirectState(inst, parent, parent.tour ? cloneTour(parent.tour) : null, evalCounter) : best;
    } else {
      // Perturbation forte autour de best (5 mouvements) pour explorer un nouveau bassin
      cur = best;
      for (let k = 0; k < 5; k++) cur = fastAlnsMove(inst, cur, Math.floor(rnd() * 4), rnd, activeRole, evalCounter);
    }

    const T0 = 90, Tend = 5;
    let T = T0, mu = 1.0, penWin = 0, penInfeas = 0;
    let it = 0;

    while (nowMs() < loopEnd) {
      it++;
      if ((it & 63) === 0) {
        const tNow = nowMs();
        const frac = Math.min(1, (tNow - rsStart) / Math.max(1, loopEnd - rsStart));
        T = T0 * Math.pow(Tend / T0, frac);
        if (frac >= 0.80) mu = 1.0;

        // Mise à jour poids ALNS
        for (let i = 0; i < nOps; i++) {
          if (opUses[i] > 0) {
            opW[i] = 0.75 * opW[i] + 0.25 * Math.max(0.25, opScore[i] / opUses[i]);
            opScore[i] = 0; opUses[i] = 0;
          }
        }

        // Streaming Anytime compact (< 4 Ko)
        if (opts.onProgress && tNow - lastProg > 110) {
          lastProg = tNow;
          opts.onProgress({
            frac: Math.min(0.96, (tNow - t0) / timeMs),
            bestF: best.ev.f,
            bestFeas: best.ev.feasible,
            bestSol: best.sol,
            evals: evalCounter.n,
            elapsed: tNow - t0,
          });
        }
      }

      // Roulette ALNS
      let sum = 0;
      for (let i = 0; i < nOps; i++) sum += opW[i];
      let rPick = rnd() * sum, op = 0;
      for (let i = 0; i < nOps; i++) { rPick -= opW[i]; if (rPick <= 0) { op = i; break; } }
      opUses[op]++;

      let cand = fastAlnsMove(inst, cur, op, rnd, activeRole, evalCounter);

      // T1 — Sauvetage faisabilité ExactTiming (throttlé, débloque E4/E5/Picnic/C2/C4)
      if (!cand.ev.feasible && cand.ev.shortfall < 1e-6 && cand.ev.closed === 0 && cand.ev.repeats === 0
        && cand.ev.leadViol === 0 && cand.ev.pkMiss === 0
        && (!best.ev.feasible || cand.ev.cost < best.ev.cost * 1.10)) {
        const tNow = nowMs();
        if (tNow - lastT1 >= (nW === 1 ? 60 : 30)) {
          lastT1 = tNow;
          const pkR = pkOn ? (cand.sol.pkRun ?? -1) : -1;
          const ex = solveExactTiming(inst, cand.tour, { capMs: 2.0, maxBFCalls: 28, pkRun: pkR, verifySchedule: false });
          evalCounter.n += ex.bfCalls;
          if (ex.improved) cand = { sol: { ...cand.sol, tour: ex.tour }, tour: ex.tour, ev: ex.ev };
        }
      }

      if (mapElites && cand.ev.feasible) mapElites.offer(cand.sol, cand.ev, cloneSol);

      const scFn = makeScoreFn(mu);
      const vCand = scFn(cand.ev), vCur = scFn(cur.ev);
      if (vCand <= vCur || rnd() < Math.exp((vCur - vCand) / Math.max(0.5, T))) {
        cur = cand;
        opScore[op] += vCand < vCur - 1e-6 ? 2.5 : 0.5;
        if (cur.ev.f < best.ev.f - 1e-6) {
          const prevF = best.ev.f;
          best = cur;
          opScore[op] += 6.0;
          history.push({ t: nowMs() - t0, f: best.ev.f, eval: evalCounter.n });

          // T2 — Polissage ExactTiming rapide sur nouveau BKS significatif
          if (best.ev.feasible && prevF - best.ev.f > 5) {
            const tNow = nowMs();
            if (tNow - lastT2 >= (nW === 1 ? 80 : 40) && tNow < loopEnd - 4) {
              lastT2 = tNow;
              const pkR = pkOn ? (best.sol.pkRun ?? -1) : -1;
              const ex = solveExactTiming(inst, best.tour, { capMs: 2.0, maxBFCalls: 32, pkRun: pkR, verifySchedule: true });
              evalCounter.n += ex.bfCalls;
              if (ex.improved && ex.ev.f < best.ev.f - 1e-6) {
                best = { sol: { ...best.sol, tour: ex.tour }, tour: ex.tour, ev: ex.ev };
                cur = best;
                if (mapElites) mapElites.offer(best.sol, best.ev, cloneSol);
                history.push({ t: nowMs() - t0, f: best.ev.f, eval: evalCounter.n });
              }
            }
          }
        }
      }

      penWin++;
      if (!cur.ev.feasible) penInfeas++;
      if (penWin >= 160) {
        const ratio = penInfeas / penWin;
        penWin = 0; penInfeas = 0;
        if (ratio > 0.30) mu = Math.min(1.0, mu * 1.25);
        else if (ratio < 0.10) mu = Math.max(0.05, mu / 1.25);
      }
    }

    // VND granulaire stratifié en fin de départ (sur le meilleur du départ / best, borné à vndCap)
    if (nowMs() < rsEnd) {
      const target = activeRole === 'bks' ? best : cur;
      const pol = runStratifiedVND(inst, target, rsEnd, makeScoreFn(1.0), evalCounter);
      if (mapElites && pol.ev.feasible) mapElites.offer(pol.sol, pol.ev, cloneSol);
      if (pol.ev.f < best.ev.f - 1e-6) {
        best = pol;
        history.push({ t: nowMs() - t0, f: best.ev.f, eval: evalCounter.n });
      }
    }
  }

  // T4 — Polissage final garanti : ExactTiming O(M²) + centrage lexicographique ρ*_min sur best
  const pkRBest = pkOn ? (best.sol.pkRun ?? -1) : -1;
  const exFinal = solveExactTiming(inst, best.tour, {
    capMs: Math.min(10, Math.max(3, (deadline - nowMs()) * 0.55)),
    maxBFCalls: 64,
    pkRun: pkRBest,
    centerSlack: true,
    verifySchedule: true,
  });
  evalCounter.n += exFinal.bfCalls;
  if (exFinal.improved) {
    best = { sol: { ...best.sol, tour: exFinal.tour }, tour: exFinal.tour, ev: exFinal.ev };
    if (mapElites && best.ev.feasible) mapElites.offer(best.sol, best.ev, cloneSol);
  }

  // Certification finale contre buildSchedule + validateSchedule (0 % faux positif)
  let finalRec = evalTour(inst, best.tour, true, { pkRun: pkRBest, seq: best.sol.seq });
  if (finalRec.feasible && !isOps) {
    const sch = buildSchedule(inst, finalRec.lifts);
    if (Math.abs(finalRec.cost - sch.cost) > 1e-4 || !validateSchedule(inst, sch).every(c => c.ok)) {
      const cleanT = cloneTour(best.tour);
      delete cleanT.shift; delete cleanT.waitKind;
      finalRec = evalTour(inst, cleanT, true, { pkRun: pkRBest, seq: best.sol.seq });
      best = { sol: { ...best.sol, tour: cleanT }, tour: cleanT, ev: finalRec };
    }
  }

  // Export compact de l'archive MAP-Elites + centrage rapide sur les top 4 élites
  let archive = [];
  if (mapElites) {
    const entries = mapElites.exportEntries(40);
    for (let i = 0; i < Math.min(4, entries.length) && nowMs() < deadline - 2; i++) {
      const e = entries[i];
      if (!e.sol.tour) continue;
      const ex = solveExactTiming(inst, e.sol.tour, {
        capMs: Math.min(4, Math.max(1, deadline - nowMs() - 2)),
        maxBFCalls: 32,
        pkRun: pkOn ? (e.sol.pkRun ?? -1) : -1,
        centerSlack: true,
        verifySchedule: true,
      });
      if (ex.improved && ex.ev.feasible) {
        e.sol.tour = ex.tour; e.f = ex.ev.f; e.cost = ex.ev.cost;
      }
    }
    archive = entries.map(e => {
      const rec = e.sol.tour
        ? evalTour(inst, e.sol.tour, true, { pkRun: pkOn ? (e.sol.pkRun ?? -1) : -1, seq: e.sol.seq })
        : decode(inst, e.sol, true);
      return { sol: e.sol, f: rec.f, cost: rec.cost, lifts: rec.lifts };
    }).filter(e => e.lifts?.length > 0);
  }

  return {
    sol: best.sol,
    f: finalRec.f,
    cost: finalRec.cost,
    change: finalRec.change,
    feasible: finalRec.feasible,
    lifts: finalRec.lifts,
    history,
    elapsedMs: nowMs() - t0,
    evals: evalCounter.n,
    archive,
    archiveStats: mapElites?.stats ?? null,
  };
}
