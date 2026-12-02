// Représentation directe de la tournée de l'hélicoptère (Π) & évaluateur complet O(M) zéro-allocation.
//
// Une tournée Π est une suite de M étapes encodées en tableaux plats :
//   g[m]        : groupe servi (0..G-1), ou -1 pour un arrêt base imposé (tag === TAG_STOP)
//   r[m]        : indice de descente (0..R-1), ou -1 pour un retour à la base (fin ou gVisit)
//   ref[m]      : 0 | 1 — plein explicite à la base juste avant l'étape m (hélico vide)
//   tag[m]      : 0 = normal, 1 = gVisit (pause base du groupe), 2 = stop (arrêt base imposé hélico), 3 = carry (déjà à bord)
//   shift[m]    : décalage volontaire (min >= 0) appliqué au début de l'étape m (ex: départ matinal, post-plein, Drop-Push)
//   waitKind[m] : optionnel ('standby'|'loiter'|'parked'|'parkedPickup'|'viaBase') imposé par ExactTiming (pont CE-M4)
import {
  BASE, waitPlan, refuelParams, convoyParams, picnicParams, planChanges, decode,
  SHORTFALL_PENALTY, LATE_PENALTY, WAIT_PENALTY, CLOSED_PENALTY, REPEAT_PENALTY,
  FUEL_PENALTY, PICNIC_PENALTY, PICNIC_MISS_PENALTY, LEAD_PENALTY,
} from '../../model.js';

/**
 * Stabilité étendue (exploitation) : intègre les réordonnancements internes et normalise en mode convoi
 * pour éviter l'inertie G× quand la liste commune change d'un itinéraire.
 */
export function planChangesFull(seq, ref, params = null) {
  let n = planChanges(seq, ref);
  let orderDiff = 0;
  for (let g = 0; g < seq.length; g++) {
    const a = seq[g], b = ref[g] ?? [];
    const m = Math.min(a.length, b.length);
    for (let k = 1; k < m; k++) if (a[k] !== b[k] && b.includes(a[k])) orderDiff += 0.25;
  }
  n += orderDiff;
  if (params?.sameRuns && seq.length > 1) {
    const active = seq.filter((q, g) => q.length > 0 || (ref[g]?.length ?? 0) > 0).length;
    if (active > 1) n /= active;
  }
  return n;
}

export const TAG_NORMAL = 0;
export const TAG_VISIT = 1;
export const TAG_STOP = 2;
export const TAG_CARRY = 3;

// Variables de module pour waitCostDirect (zéro allocation en boucle chaude, évaluation synchrone).
let _wLoiter = 0, _wExtra = 0, _wKind = 0; // 0:none, 1:standby, 2:loiter, 3:parked, 4:parkedPickup, 5:viaBase

function waitCostDirect(p, N, tau, restart, loc, started, o, gap, forcedKind = null) {
  _wLoiter = 0; _wExtra = 0; _wKind = 0;
  if (gap <= 1e-9) return 0;
  if (loc === BASE && !started) { _wKind = 3; return 0; }
  const sb = gap < p.maxStandby ? gap : p.maxStandby;
  const lo = gap - sb;
  const runLo = lo > 1e-9 ? lo : 0;
  const runCost = runLo > 0 ? p.standbyRate * sb + p.flyRate * runLo : p.standbyRate * gap;

  if (forcedKind) {
    if (forcedKind === 'loiter' || forcedKind === 'standby') {
      _wLoiter = runLo; _wKind = runLo > 0 ? 2 : 1; return runCost;
    }
    if (forcedKind === 'parked' && ((loc === BASE && (!started || p.allowBaseShutdown)) || p.allowFieldShutdown)) {
      _wKind = 3; return restart;
    }
    if (forcedKind === 'parkedPickup' && (p.allowFieldShutdown || (p.allowBaseShutdown && o === BASE))) {
      _wKind = 4; return restart;
    }
    if (forcedKind === 'viaBase' && p.allowBaseShutdown && o !== BASE) {
      const extra = tau[loc * N] + tau[o] - tau[loc * N + o];
      if (extra < gap - 1e-9) { _wExtra = extra; _wKind = 5; return p.flyRate * extra + restart; }
    }
  }

  if (restart >= runCost) { _wLoiter = runLo; _wKind = runLo > 0 ? 2 : 1; return runCost; }
  if (p.allowBaseShutdown && loc === BASE) { _wKind = 3; return restart; }
  if (p.allowFieldShutdown || (p.allowBaseShutdown && o === BASE)) { _wKind = 4; return restart; }
  if (runLo > 0 && p.allowBaseShutdown && o !== BASE) {
    const extra = tau[loc * N] + tau[o] - tau[loc * N + o];
    const c = p.flyRate * extra + restart;
    if (extra < gap - 1e-9 && c < runCost) { _wExtra = extra; _wKind = 5; return c; }
  }
  _wLoiter = runLo; _wKind = runLo > 0 ? 2 : 1; return runCost;
}

const KIND_NAMES = ['none', 'standby', 'loiter', 'parked', 'parkedPickup', 'viaBase'];

/** Clone compact d'une tournée directe (compatible postMessage / JSON). */
export function cloneTour(t) {
  if (!t) return null;
  const out = {
    g: Array.from(t.g),
    r: Array.from(t.r),
    ref: Array.from(t.ref),
    tag: t.tag ? Array.from(t.tag) : new Array(t.g.length).fill(0),
  };
  if (t.shift) out.shift = Array.from(t.shift);
  if (t.waitKind) out.waitKind = t.waitKind.slice();
  return out;
}

/** Déduit les séquences seq[g] (descentes à venir) depuis une tournée directe Π. */
export function seqFromTour(G, tour) {
  const seq = Array.from({ length: G }, () => []);
  const gArr = tour.g, rArr = tour.r, tagArr = tour.tag;
  for (let m = 0; m < gArr.length; m++) {
    const g = gArr[m], r = rArr[m];
    if (g >= 0 && r >= 0 && (!tagArr || tagArr[m] !== TAG_STOP)) seq[g].push(r);
  }
  return seq;
}

/**
 * Extrait une tournée directe Π à partir d'une liste de rotations décodées `lifts` (decode(inst, sol, true).lifts).
 * Préserve l'ordre exact, les pleins (ref), les passages base (visit / stop), carry et les décalages éventuels.
 */
export function extractTourFromLifts(inst, lifts) {
  const L = [...lifts].sort((a, b) => {
    const dt = a.start - b.start;
    if (Math.abs(dt) > 1e-9) return dt;
    const pa = a.stop ? 0 : a.refuel ? 1 : 2;
    const pb = b.stop ? 0 : b.refuel ? 1 : 2;
    return pa - pb;
  });
  const g = [], r = [], ref = [], tag = [];
  let pendingRef = 0;
  for (const l of L) {
    if (l.refuel) { pendingRef = 1; continue; }
    if (l.stop) {
      g.push(-1); r.push(-1); ref.push(0); tag.push(TAG_STOP);
      pendingRef = 0;
      continue;
    }
    g.push(l.group);
    r.push(l.to === BASE ? -1 : l.to - 1);
    ref.push(pendingRef);
    tag.push(l.carry ? TAG_CARRY : l.visit ? TAG_VISIT : TAG_NORMAL);
    pendingRef = 0;
  }
  return { g, r, ref, tag };
}

/** Construit une tournée directe depuis un objet sol (avec seq) via le décodeur chronologique. */
export function tourFromSol(inst, sol) {
  const d = decode(inst, sol, true);
  return extractTourFromLifts(inst, d.lifts);
}

/**
 * Évaluateur complet O(M) zéro-allocation d'une tournée directe Π (100 % des contraintes de production).
 * Utilise un reset clairsemé par génération (`gen`) pour éviter tout O(R) sur 450 itinéraires.
 * Retourne exact cost / penalty / change / f / feasible + 5 métriques multi-objectifs + drapeaux O(1) pour Gap-Push.
 */
export function evalTour(inst, tour, record = false, opts = null) {
  const p = inst.params, N = inst.N, tau = inst.tau, R = inst.R, G = inst.groups.length;
  const st = inst.start ?? null;
  const gArr = tour.g, rArr = tour.r, refArr = tour.ref, tagArr = tour.tag, shiftArr = tour.shift, wkArr = tour.waitKind;
  const M = gArr.length;

  // Tampons réutilisables (zéro allocation en boucle chaude, reset clairsemé O(M) sur occEnd/opened/skied)
  let B = inst._dirBuf;
  if (!B || B.G !== G || B.R !== R) {
    B = inst._dirBuf = {
      G, R, gen: 1,
      gLoc: new Int32Array(G), gReady: new Float64Array(G), gVert: new Float64Array(G),
      gEnd: new Float64Array(G), gDone: new Uint8Array(G), gK: new Int32Array(G),
      pkState: new Int8Array(G), pkArr: new Float64Array(G), pkAllow: new Float64Array(G),
      pkRunIdx: new Int32Array(G),
      occGen: new Int32Array(R), occEnd: new Float64Array(R),
      openGen: new Int32Array(R),
      seenGen: new Int32Array(G * R),
      stepStart: new Float64Array(64), stepGap: new Float64Array(64), stepWait: new Float64Array(64),
      stepPrevG: new Int32Array(64), stepWKind: new Uint8Array(64), stepEnd: new Float64Array(64),
      lastStepG: new Int32Array(G),
    };
  }
  if (M > B.stepStart.length) {
    const cap = Math.max(M + 8, B.stepStart.length * 2);
    B.stepStart = new Float64Array(cap); B.stepGap = new Float64Array(cap); B.stepWait = new Float64Array(cap);
    B.stepPrevG = new Int32Array(cap); B.stepWKind = new Uint8Array(cap); B.stepEnd = new Float64Array(cap);
  }
  let gen = ++B.gen;
  if (gen > 1e9) { B.occGen.fill(0); B.openGen.fill(0); B.seenGen.fill(0); gen = B.gen = 1; }

  const { gLoc, gReady, gVert, gEnd, gDone, gK, pkState, pkArr, pkAllow, occGen, occEnd, openGen, seenGen,
    stepStart, stepGap, stepWait, stepPrevG, stepWKind, stepEnd, lastStepG } = B;

  const restart = p.heliStartCost ?? 0;
  const rf = refuelParams(p);
  const cv = convoyParams(p, G);
  const pk = picnicParams(p);
  const sp = st?.picnic ?? null;
  const pkOn = !!pk && !sp?.done;
  const excl = !!p.exclusiveRuns && !p.sameRuns;

  let hT = st ? st.heli.t : p.dayStart;
  let hL = st ? st.heli.loc : BASE;
  let hStarted = st ? !!st.heli.started : false;
  let fuel = st ? (st.heli.fuel ?? 0) : 0;
  let stopReq = st?.heli?.stop ?? null;
  let stopDone = !stopReq;
  const carryG = st?.heli?.carry ?? -1;

  for (let g = 0; g < G; g++) {
    const sg = st?.groups[g];
    gLoc[g] = sg ? sg.loc : BASE;
    gReady[g] = sg ? sg.ready : p.dayStart;
    gVert[g] = sg ? sg.vert : 0;
    gEnd[g] = sg ? (sg.end ?? sg.ready) : p.dayStart;
    gDone[g] = sg?.done ? 1 : 0;
    gK[g] = 0;
    pkState[g] = 2;
    pkAllow[g] = 0;
    lastStepG[g] = -1;
  }

  if (st?.occ) {
    for (let i = 0; i < st.occ.length; i++) {
      const r = st.occ[i][0], until = st.occ[i][1];
      if (occGen[r] !== gen || until > occEnd[r]) { occGen[r] = gen; occEnd[r] = until; }
    }
  }

  let lead = cv ? cv.lead : -1;
  if (lead >= 0 && (gDone[lead] || st?.groups[lead]?.noMore)) lead = -1;
  if (lead >= 0 && st) {
    const sk = st.groups[lead].skied;
    for (let r = 0; r < R; r++) if (sk[r]) openGen[r] = gen;
  }

  // Pique-nique : détection de pkRun et nombre de participants attendus
  let pkRun = -1, pkExpected = 0, pkArrivedCnt = 0, pkP = -Infinity, pkFirst = Infinity, pkReleased = false;
  let pkDropLast = -1;
  if (pkOn) {
    pkRun = (sp && sp.run >= 0) ? sp.run : (opts?.pkRun ?? tour.pkRun ?? -1);
    for (let g = 0; g < G; g++) {
      if (gDone[g] || st?.groups[g]?.noMore) continue;
      const a = sp?.arrived?.[g];
      if (a != null) {
        pkState[g] = 1; pkArr[g] = a; pkArrivedCnt++; pkExpected++;
        if (a > pkP) pkP = a;
        if (a < pkFirst) pkFirst = a;
      } else {
        pkState[g] = 0; pkExpected++;
      }
    }
  }

  // Visites base demandées par groupe (ops.js)
  let gVisit = null;
  if (st) {
    for (let g = 0; g < G; g++) {
      if (st.groups[g].visit && !st.groups[g].done) {
        if (!gVisit) gVisit = new Array(G).fill(null);
        gVisit[g] = st.groups[g].visit;
      }
    }
  }

  const pkNext = record && pkOn ? new Array(G).fill(null) : null;
  const lifts = record ? [] : null;
  let cost = 0, clientWait = 0, waitBot = 0, waitBaseMax = 0;
  let waitPen = 0, waitExcess = 0, closed = 0, repeats = 0, fuelOver = 0, refuels = 0;
  let stopLate = 0, visitLate = 0, pkLate = 0, pkMiss = 0, leadViol = 0;
  let hasLoiter = false, hasViaBase = false, pkEarlyGap = 0, worstWaitStep = -1, worstWaitEx = 0;
  let pkPostWaitEx = 0;
  let picnic = null;

  const releasePicnic = () => {
    if (pkReleased || pkArrivedCnt === 0) return;
    pkReleased = true;
    const end = pkP + pk.dur;
    const spread = pkP - pkFirst;
    if (pkP > pk.T + pk.tol + 1e-9) pkLate += pkP - pk.T - pk.tol;
    picnic = { run: pkRun, start: pkP, end, node: 1 + R + pkRun, first: pkFirst };
    for (let g = 0; g < G; g++) {
      if (pkState[g] === 1) {
        pkState[g] = 2;
        if (gReady[g] < end) gReady[g] = end;
        pkAllow[g] = spread;
        if (pkNext) pkNext[g] = { t0: pkArr[g], t1: end, spread };
      }
    }
  };
  if (pkOn && pkExpected > 0 && pkArrivedCnt === pkExpected) releasePicnic();

  for (let m = 0; m < M; m++) {
    const g = gArr[m], r = rArr[m], tg = tagArr ? tagArr[m] : TAG_NORMAL;

    // Cas spécial : arrêt base imposé (stop)
    if (tg === TAG_STOP || g < 0) {
      if (stopReq && !stopDone) {
        const dB = tau[hL * N];
        const at = hT + dB;
        cost += p.flyRate * dB;
        if (rf && fuel + dB > rf.max + 1e-9) fuelOver += fuel + dB - rf.max;
        if (at > stopReq.by + 1e-9) stopLate += at - stopReq.by;
        if (record) lifts.push({ group: -1, from: BASE, to: BASE, start: at, end: at + stopReq.dur, run: -1, stop: true });
        hL = BASE; hT = at + stopReq.dur; hStarted = false; fuel = 0; stopDone = true;
      }
      stepStart[m] = hT; stepEnd[m] = hT; stepGap[m] = 0; stepWait[m] = 0; stepPrevG[m] = -1; stepWKind[m] = 0;
      continue;
    }

    const o = gLoc[g];
    const d = r >= 0 ? 1 + r : BASE;
    const carried = tg === TAG_CARRY || (m === 0 && g === carryG);
    const lm = carried ? 0 : p.loadMin;
    const isVisit = tg === TAG_VISIT && d === BASE && gVisit && gVisit[g] != null;

    // Plein explicite avant cette rotation (si autonomie limitée et pas carry)
    if (rf && refArr[m] && !carried) {
      const dB = tau[hL * N];
      const at = hT + dB;
      const fb = fuel + dB;
      if (fb > rf.max + 1e-9) fuelOver += fb - rf.max;
      cost += p.flyRate * dB + (rf.off ? 0 : p.standbyRate * rf.dur);
      refuels++;
      if (record) lifts.push({ group: -1, from: BASE, to: BASE, start: at, end: at + rf.dur, run: -1, refuel: true, engineOff: rf.off, flown: fb });
      hL = BASE; hT = at + rf.dur; hStarted = !rf.off; fuel = 0;
    }

    // Garde-fou pique-nique : si un groupe reprend après pkRun alors que tous ne sont pas arrivés, on libère le pique-nique
    if (pkOn && pkState[g] === 1 && !pkReleased) releasePicnic();

    const dh = tau[hL * N + o];
    const fl = tau[o * N + d];
    let ready = gReady[g];

    // Exclusivité de descente (sauf mode convoi et descente pique-nique)
    if (d !== BASE && excl && r !== pkRun && occGen[r] === gen) {
      const minStart = occEnd[r] - lm - fl;
      if (minStart > ready) ready = minStart;
    }

    // Fenêtre d'arrivée au pique-nique (T - tol)
    const isPkDrop = pkOn && r >= 0 && r === pkRun && pkState[g] === 0;
    if (isPkDrop) {
      const rel = pk.T - pk.tol - (lm + fl + p.unloadMin + inst.ski[r]);
      if (rel > ready) {
        const earlyHold = rel - Math.max(ready, hT + dh);
        if (earlyHold > pkEarlyGap) pkEarlyGap = earlyHold;
        ready = rel;
      }
    }

    const a = hT + dh;
    const baseStart = a > ready ? a : ready;
    const sh = (shiftArr && shiftArr[m] > 0 && !carried) ? shiftArr[m] : 0;
    const start = baseStart + sh;
    const gap = start - a;

    const fk = wkArr ? wkArr[m] : null;
    const wc = waitCostDirect(p, N, tau, restart, hL, hStarted, o, gap, fk);
    if (_wKind === 2) hasLoiter = true;
    else if (_wKind === 5) hasViaBase = true;

    const stCost = hStarted ? 0 : restart;
    cost += p.flyRate * (dh + fl) + wc + stCost + p.standbyRate * (lm + p.unloadMin);

    fuel += dh + _wLoiter + _wExtra + fl;

    const gw = start - gReady[g];
    clientWait += gw;
    if (o !== BASE) waitBot += gw;
    else if (gK[g] === 0 && !st && gw > waitBaseMax) waitBaseMax = gw;

    const allowW = p.maxClientWait + pkAllow[g];
    const hadPkAllow = pkAllow[g] > 0;
    pkAllow[g] = 0;
    if (p.maxClientWait > 0 && o !== BASE && gw > allowW + 1e-9) {
      const ex = gw - allowW;
      waitExcess += ex;
      waitPen += WAIT_PENALTY.fixed + WAIT_PENALTY.perUnit * ex;
      if (ex > worstWaitEx) { worstWaitEx = ex; worstWaitStep = m; }
      if (hadPkAllow && ex > pkPostWaitEx) pkPostWaitEx = ex;
    }

    const end = start + lm + fl + p.unloadMin;
    stepStart[m] = start; stepEnd[m] = end; stepGap[m] = gap; stepWait[m] = gw;
    stepPrevG[m] = lastStepG[g]; stepWKind[m] = _wKind;
    lastStepG[g] = m;

    // Vérification groupe de tête
    if (lead >= 0 && g !== lead && !carried && d !== BASE && openGen[r] !== gen && !(st && gK[g] === 0 && st.groups[g].next === r)) {
      leadViol++;
    }

    const pause = isVisit ? gVisit[g].dur : 0;
    if (record) {
      const wObj = fk ? { kind: KIND_NAMES[_wKind], standby: Math.min(gap, p.maxStandby), loiter: _wLoiter, extraFly: _wExtra } : waitPlan(inst, hL, hStarted, o, gap);
      const liftObj = {
        group: g, from: o, to: d, start, end, run: r, wait: wObj, readyAt: gReady[g],
        ...(isVisit ? { visit: true, pause } : {}),
        ...(carried ? { carry: true } : {}),
        ...(pkNext?.[g] ? { picnic: pkNext[g] } : {}),
        ...(fk ? { waitKind: fk } : {}),
      };
      lifts.push(liftObj);
      if (pkNext) pkNext[g] = null;
    }

    hT = end; hL = d; hStarted = true;

    // Coalescence gratuite d'un arrêt base hélico lors d'une dépose à la base
    if (d === BASE && stopReq && !stopDone && (m === M - 1 || !tagArr || tagArr[m + 1] !== TAG_STOP)) {
      // Vérifie si aucun TAG_STOP explicite n'apparaît plus loin
      let hasLaterStop = false;
      if (tagArr) for (let u = m + 1; u < M; u++) if (tagArr[u] === TAG_STOP) { hasLaterStop = true; break; }
      if (!hasLaterStop) {
        if (end > stopReq.by + 1e-9) stopLate += end - stopReq.by;
        if (record) lifts.push({ group: -1, from: BASE, to: BASE, start: end, end: end + stopReq.dur, run: -1, stop: true });
        hT = end + stopReq.dur; hStarted = false; fuel = 0; stopDone = true;
      }
    }

    if (d === BASE && gVisit && gVisit[g]) {
      const vl = end - p.unloadMin - gVisit[g].by;
      if (vl > 1e-9) visitLate += vl;
      gVisit[g] = null;
    }

    if (isVisit) {
      gLoc[g] = BASE; gReady[g] = end + pause; gEnd[g] = end;
    } else if (d === BASE) {
      gDone[g] = 1; gEnd[g] = end;
    } else {
      if (!inst.open[r]) closed++;
      const sKey = g * R + r;
      const alreadySkied = seenGen[sKey] === gen || (st && st.groups[g].skied[r] && !(gK[g] === 0 && st.groups[g].next === r));
      if (alreadySkied) repeats++;
      seenGen[sKey] = gen;
      gVert[g] += inst.vert[r];
      const skiEnd = end + inst.ski[r];
      gReady[g] = skiEnd;
      gLoc[g] = 1 + R + r;
      occGen[r] = gen; occEnd[r] = skiEnd;
      gK[g]++;
      if (lead >= 0 && g === lead) openGen[r] = gen;
      if (isPkDrop) {
        pkState[g] = 1; pkArr[g] = skiEnd; pkArrivedCnt++; pkDropLast = m;
        if (skiEnd > pkP) pkP = skiEnd;
        if (skiEnd < pkFirst) pkFirst = skiEnd;
        if (pkArrivedCnt === pkExpected) releasePicnic();
      }
    }
  }

  // Arrêt base encore dû à la fin
  if (stopReq && !stopDone) {
    const dB = tau[hL * N];
    const at = hT + dB;
    cost += p.flyRate * dB;
    if (rf && fuel + dB > rf.max + 1e-9) fuelOver += fuel + dB - rf.max;
    if (at > stopReq.by + 1e-9) stopLate += at - stopReq.by;
    if (record) lifts.push({ group: -1, from: BASE, to: BASE, start: at, end: at + stopReq.dur, run: -1, stop: true });
    hL = BASE; hT = at + stopReq.dur; hStarted = false; fuel = 0; stopDone = true;
  }

  // Retour hélico à la base
  const retFly = tau[hL * N];
  if (rf && fuel + retFly > rf.max + 1e-9) fuelOver += fuel + retFly - rf.max;
  cost += p.flyRate * retFly;
  const heliBack = hT + retFly;
  const costPure = cost; // coût hélico pur sans clientWaitPenalty
  cost += p.clientWaitPenalty * clientWait;

  // Vérifications fin de journée (groupes rentrés, dénivelé, pique-nique)
  let shortfall = 0, late = 0, unreturned = 0;
  for (let g = 0; g < G; g++) {
    const sg = st?.groups[g];
    if (sg?.done || sg?.noMore) continue;
    if (!gDone[g] && gLoc[g] !== BASE) unreturned++;
    const sf = inst.targets[g] - gVert[g];
    if (sf > 1e-9) shortfall += sf;
    const lt = gEnd[g] - p.dayEnd;
    if (lt > 1e-9) late += lt;
    if (pkOn && pkState[g] !== 2) pkMiss++;
  }
  if (pkOn && pkArrivedCnt > 0 && !pkReleased) releasePicnic();

  let penalty = waitPen + CLOSED_PENALTY * closed + REPEAT_PENALTY * repeats + unreturned * 25000;
  for (let g = 0; g < G; g++) {
    const sg = st?.groups[g];
    if (sg?.done || sg?.noMore) continue;
    const sf = inst.targets[g] - gVert[g];
    const lt = gEnd[g] - p.dayEnd;
    if (sf > 1e-9) penalty += SHORTFALL_PENALTY.fixed + SHORTFALL_PENALTY.perUnit * sf;
    if (lt > 1e-9) penalty += LATE_PENALTY.fixed + LATE_PENALTY.perUnit * lt;
  }
  if (stopLate > 1e-9) penalty += LATE_PENALTY.fixed + LATE_PENALTY.perUnit * stopLate;
  if (visitLate > 1e-9) penalty += LATE_PENALTY.fixed + LATE_PENALTY.perUnit * visitLate;
  if (fuelOver > 1e-9) penalty += FUEL_PENALTY.fixed + FUEL_PENALTY.perUnit * fuelOver;
  if (pkLate > 1e-9) penalty += PICNIC_PENALTY.fixed + PICNIC_PENALTY.perUnit * pkLate;
  penalty += PICNIC_MISS_PENALTY * pkMiss + LEAD_PENALTY * leadViol;

  let change = 0;
  if (inst.ref && p.changePenalty > 0) {
    const seq = opts?.seq ?? seqFromTour(G, tour);
    change = p.changePenalty * (opts?.useFullChanges ? planChangesFull(seq, inst.ref, p) : planChanges(seq, inst.ref));
  }

  const feasible = shortfall < 1e-6 && late < 1e-6 && waitExcess < 1e-6 && !closed && !repeats && !unreturned
    && stopLate < 1e-6 && visitLate < 1e-6 && fuelOver < 1e-6 && pkLate < 1e-6 && !pkMiss && !leadViol;

  return {
    cost, costPure, penalty, change, f: cost + penalty + change, feasible, lifts,
    shortfall, late, stopLate, visitLate, clientWait, waitBot, waitBaseMax, waitExcess,
    closed, repeats, fuelOver, refuels, heliBack, picnic, pkLate, pkMiss, leadViol,
    hasLoiter, hasViaBase, pkEarlyGap, worstWaitStep, pkDropLast, pkPostWaitEx,
  };
}

/**
 * Conditional Gap-Push O(M) — déclenché UNIQUEMENT si l'évaluation ASAP présente un défaut temporel ou carburant
 * (`waitExcess > 0 || hasLoiter || hasViaBase || fuelOver > 0 || pkEarlyGap > 0`).
 * Implémente les 3 correctifs vérifiés en Cycle 3 :
 *   1. Wave-Start Shift (décalage gratuit matin / post-plein / coupure base CE-M2)
 *   2. Cumulative Bounded Drop-Push (CE-M1 : absorption cumulée multi-gaps)
 *   3. Picnic-Spread Push (CE-M3 : retard contrôlé de la dernière dépose pique-nique)
 * Retourne `{ tour, ev }` (inchangé si aucune amélioration).
 */
export function applyConditionalGapPush(inst, tour, ev0 = null, opts = null) {
  const evBase = ev0 ?? evalTour(inst, tour, false, opts);
  if (!(evBase.waitExcess > 1e-9 || evBase.hasLoiter || evBase.hasViaBase || evBase.fuelOver > 1e-9 || evBase.pkEarlyGap > 1e-9)) {
    return { tour, ev: evBase };
  }
  const M = tour.g.length;
  if (!M) return { tour, ev: evBase };
  const p = inst.params, st = inst.start;
  const B = inst._dirBuf;
  let bestTour = tour, bestEv = evBase;

  const tryShift = (idx, delta) => {
    if (idx < 0 || idx >= M || delta <= 1e-6) return;
    if (idx === 0 && st?.heli?.carry >= 0) return;
    if (idx === 0 && st && st.heli.started && !p.allowBaseShutdown && !p.allowFieldShutdown) return;
    const cand = cloneTour(bestTour);
    if (!cand.shift) cand.shift = new Array(M).fill(0);
    cand.shift[idx] += delta;
    const ev = evalTour(inst, cand, false, opts);
    if (ev.f < bestEv.f - 1e-6) { bestTour = cand; bestEv = ev; }
  };

  // 1. Wave-Start Shift gratuit (départ matinal !started, ou reprise juste après un plein engineOff)
  const waveStarts = [];
  if (!st || (st.heli.loc === BASE && !st.heli.started)) waveStarts.push(0);
  const rf = refuelParams(p);
  if (rf && rf.off) {
    for (let m = 1; m < M; m++) if (tour.ref[m]) waveStarts.push(m);
  }
  // CE-M2 : si hasViaBase ou hasLoiter avec allowBaseShutdown, tester aussi un shift à la dernière transition partant de BASE
  if ((evBase.hasViaBase || evBase.hasLoiter) && p.allowBaseShutdown) {
    for (let m = 1; m < M; m++) {
      if (B.stepWKind[m] === 5 || B.stepWKind[m] === 2) {
        // Chercher la transition précédente au départ de BASE
        for (let u = m - 1; u >= 0; u--) {
          if (tour.r[u] === -1 || u === 0) {
            const target = u === 0 ? 0 : u + 1;
            if (!waveStarts.includes(target) && target < M) waveStarts.push(target);
            break;
          }
        }
      }
    }
  }

  for (const ws of waveStarts) {
    // Candidats de décalage : pkEarlyGap, ou gap maximal de loiter/viaBase/attente dans la vague
    const deltas = [];
    if (evBase.pkEarlyGap > 1e-6) deltas.push(evBase.pkEarlyGap);
    for (let m = ws + 1; m < M; m++) {
      if (tour.ref[m]) break;
      if (B.stepWKind[m] === 2 || B.stepWKind[m] === 5 || B.stepGap[m] > 1e-6) {
        if (B.stepGap[m] > 1e-6) deltas.push(B.stepGap[m]);
      }
    }
    if (evBase.worstWaitStep > ws && evBase.waitExcess > 1e-6) deltas.push(evBase.waitExcess);
    // Essai des décalages distincts les plus pertinents (≤ 4)
    const uniq = [...new Set(deltas.map(x => Math.round(x * 10) / 10))].filter(x => x > 0.1 && x < 180).slice(0, 4);
    for (const d of uniq) tryShift(ws, d);
  }

  // 2. CE-M1 : Cumulative Bounded Drop-Push sur le pire waitExcess
  if (bestEv.waitExcess > 1e-6 && bestEv.worstWaitStep >= 0) {
    // Re-évalue bestTour pour synchroniser B.step*
    evalTour(inst, bestTour, false, opts);
    const m = bestEv.worstWaitStep;
    const prev = B.stepPrevG[m];
    if (prev >= 0 && prev < m) {
      let sumGap = 0, cap = bestEv.waitExcess;
      const wmax = p.maxClientWait > 0 ? p.maxClientWait : 1e9;
      for (let j = prev + 1; j < m; j++) {
        sumGap += B.stepGap[j];
        const margin = wmax - B.stepWait[j] + sumGap;
        if (margin < cap) cap = margin;
      }
      sumGap += B.stepGap[m];
      if (sumGap < cap) cap = sumGap;
      if (cap > 0.1) tryShift(prev, cap);
      // Aussi tester le push exact égal à waitExcess si une coupure moteur est autorisée avant prev
      if (bestEv.waitExcess > 0.1 && (p.allowFieldShutdown || p.allowBaseShutdown)) {
        tryShift(prev, bestEv.waitExcess);
      }
    }
  }

  // 3. CE-M3 : Picnic-Spread Push (retarder la dernière dépose pique-nique pour élargir pkAllow)
  if (bestEv.pkPostWaitEx > 1e-6 && bestEv.pkDropLast >= 0) {
    const pk = picnicParams(p);
    if (pk && bestEv.picnic) {
      const room = (pk.T + pk.tol) - bestEv.picnic.start;
      const push = Math.min(bestEv.pkPostWaitEx, room);
      if (push > 0.1) tryShift(bestEv.pkDropLast, push);
    }
  }

  return { tour: bestTour, ev: bestEv };
}

/**
 * Projection DAG O(M) pour le mode convoi (`sameRuns` + `leadFirst` + `picnic`) :
 * Reconstruit une tournée directe Π valide respectant par construction :
 *   1. (g, k) ≺ (g, k + 1)
 *   2. (lead, k_lead(r)) ≺ (g, k_g(r)) pour tout r non encore ouvert
 *   3. Barrière pique-nique : toutes les déposes pkRun avant toute reprise post-pique-nique
 */
export function repairConvoyTour(inst, sol, baseTour = null) {
  const G = inst.groups.length, st = inst.start;
  const cv = convoyParams(inst.params, G);
  if (!cv) return baseTour;
  const lead = cv.lead >= 0 && !(st?.groups[cv.lead]?.done || st?.groups[cv.lead]?.noMore) ? cv.lead : -1;
  const pk = picnicParams(inst.params);
  const sp = st?.picnic;
  const pkOn = !!pk && !sp?.done;
  const pkRun = pkOn ? ((sp && sp.run >= 0) ? sp.run : (sol.pkRun ?? -1)) : -1;

  // Séquences effectives (y compris sg.next)
  const seqs = Array.from({ length: G }, (_, g) => {
    const sg = st?.groups[g];
    if (sg?.done || sg?.noMore) return [];
    const s = sol.seq[g] ?? [];
    return sg?.next >= 0 ? [sg.next, ...s] : s.slice();
  });

  // Rangs pique-nique par groupe
  const pkK = new Int32Array(G).fill(-1);
  if (pkOn && pkRun >= 0) {
    for (let g = 0; g < G; g++) {
      if (st?.groups[g]?.done || st?.groups[g]?.noMore) continue;
      if (sp?.arrived?.[g] != null) pkK[g] = -2; // déjà arrivé
      else pkK[g] = seqs[g].indexOf(pkRun);
    }
  }

  // Priorité relative extraite de baseTour (position moyenne d'apparition de chaque (g, k))
  const posKey = new Map();
  if (baseTour) {
    const cnt = new Int32Array(G);
    for (let m = 0; m < baseTour.g.length; m++) {
      const g = baseTour.g[m];
      if (g < 0) continue;
      const k = cnt[g]++;
      posKey.set(g * 64 + k, m);
    }
  }

  const opened = new Uint8Array(inst.R);
  if (lead >= 0 && st) {
    const sk = st.groups[lead].skied;
    for (let r = 0; r < inst.R; r++) if (sk[r]) opened[r] = 1;
  }

  const nextK = new Int32Array(G).fill(0);
  const totalSteps = new Int32Array(G);
  let remaining = 0;
  for (let g = 0; g < G; g++) {
    const sg = st?.groups[g];
    if (sg?.done || sg?.noMore) { totalSteps[g] = 0; continue; }
    if (seqs[g].length === 0 && (sg ? sg.loc : BASE) === BASE) { totalSteps[g] = 0; continue; }
    totalSteps[g] = seqs[g].length + 1; // + retour base
    remaining += totalSteps[g];
  }

  const gOut = [], rOut = [], refOut = [], tagOut = [];
  const carryG = st?.heli?.carry ?? -1;
  let carryPending = carryG >= 0;

  while (remaining > 0) {
    // Vérifie si tous les groupes ont fini leur dépose pique-nique
    let allPkDropped = true;
    if (pkOn && pkRun >= 0) {
      for (let g = 0; g < G; g++) {
        if (pkK[g] >= 0 && nextK[g] <= pkK[g]) { allPkDropped = false; break; }
      }
    }

    let bestG = -1, bestPrio = Infinity;
    for (let g = 0; g < G; g++) {
      if (nextK[g] >= totalSteps[g]) continue;
      if (carryPending && g !== carryG) continue;
      const k = nextK[g];
      const r = k < seqs[g].length ? seqs[g][k] : -1;
      // Règle leadFirst
      if (lead >= 0 && g !== lead && !carryPending && r >= 0 && !opened[r] && !(st && k === 0 && st.groups[g].next === r)) continue;
      // Règle barrière pique-nique : ne pas partir en post-pique-nique avant que tous soient déposés sur pkRun
      if (pkOn && pkRun >= 0 && !allPkDropped) {
        if (pkK[g] === -2 || (pkK[g] >= 0 && k > pkK[g])) continue;
      }
      const pkBonus = (pkOn && pkK[g] >= 0 && k <= pkK[g]) ? -100 * (pkK[g] - k) : 0;
      const pr = (posKey.get(g * 64 + k) ?? (k * 10 + g)) + pkBonus;
      if (pr < bestPrio) { bestPrio = pr; bestG = g; }
    }

    // Fallback sécurité si un état de bord bloque tout
    if (bestG < 0) {
      for (let g = 0; g < G; g++) if (nextK[g] < totalSteps[g]) { bestG = g; break; }
    }
    if (bestG < 0) break;

    const k = nextK[bestG]++;
    const r = k < seqs[bestG].length ? seqs[bestG][k] : -1;
    gOut.push(bestG);
    rOut.push(r);
    refOut.push(0);
    tagOut.push(carryPending ? TAG_CARRY : TAG_NORMAL);
    carryPending = false;
    if (lead >= 0 && bestG === lead && r >= 0) opened[r] = 1;
    remaining--;
  }

  // Conserver les pleins de baseTour aux indices correspondants si longueur proche
  if (baseTour && baseTour.ref) {
    const mLim = Math.min(refOut.length, baseTour.ref.length);
    for (let m = 0; m < mLim; m++) refOut[m] = baseTour.ref[m];
  }

  return { g: gOut, r: rOut, ref: refOut, tag: tagOut, ...(pkRun >= 0 ? { pkRun } : {}) };
}

/**
 * Évaluation unifiée double contrat `{ seq, tour }` :
 * Si `sol.tour` est présent, évalue directement la tournée ; sinon repli transparent sur `decode()`.
 */
export function evaluateSol(inst, sol, record = false) {
  if (sol?.tour) {
    const pkRun = sol.pkRun ?? sol.tour.pkRun ?? -1;
    return evalTour(inst, sol.tour, record, { pkRun, seq: sol.seq });
  }
  return decode(inst, sol, record);
}
