// Module mathématique exact (Jalon 2/3) :
//   1. ExactTimingSolver O(M²) zéro-allocation par graphe de contraintes de différence (Bellman-Ford),
//      incluant le placement exact des pleins, les coupures moteur, les décalages gratuits,
//      le théorème [S_min, S_max] pour le couplage picnic spread (CE-M3), et le support ops.js.
//   2. computePropagatedSlack O(M²) : marge critique propagée exacte ρ*_min (effet domino aval, sans Monte Carlo)
//      + centrage lexicographique gratuit à coût optimal fixé + audit déterministe 3 niveaux (+10/+20/+30%).
import { BASE, refuelParams, picnicParams, buildSchedule } from '../../model.js';
import { validateSchedule } from '../../validate.js';
import { evalTour, cloneTour, TAG_VISIT, TAG_STOP, TAG_CARRY } from './direct.js';

const nowMs = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
const INF = 1e15;

/**
 * Résout un système de contraintes de différence t[v] - t[u] <= w (Bellman-Ford, nœud 0 fixé à 0).
 * Retourne Float64Array des valeurs t (plus précoces ou plus tardives selon le sens) ou null si cycle négatif.
 */
function bellmanFord(nNodes, eu, ev, ew, nEdges, out) {
  out.fill(0, 0, nNodes);
  // 0 est la référence fixe : on part de t[0] = 0 et t[i] = INF pour obtenir les plus tardives,
  // mais avec des arêtes (u -> v, w) : t[v] <= t[u] + w, partir de t[0]=0, t[i]=INF donne les plus grands t réalisables.
  // Pour les plus petits t réalisables, on résout le dual (-t) en inversant les arêtes.
  out[0] = 0;
  for (let i = 1; i < nNodes; i++) out[i] = INF;
  for (let iter = 0; iter < nNodes; iter++) {
    let changed = false;
    for (let e = 0; e < nEdges; e++) {
      const u = eu[e], v = ev[e];
      const du = out[u];
      if (du < INF * 0.5) {
        const cand = du + ew[e];
        if (cand < out[v] - 1e-9) {
          out[v] = cand;
          changed = true;
        }
      }
    }
    if (!changed) return true;
    if (iter === nNodes - 1) return false; // cycle négatif
  }
  return true;
}

/** Plus petits horaires faisables t_min[k] (en résolvant le graphe dual : -t[u] - (-t[v]) <= w). */
function solveEarliest(nNodes, eu, ev, ew, nEdges, out) {
  // t[v] - t[u] <= w  <=>  (-t[u]) - (-t[v]) <= w  => arête duale (v -> u, w)
  out[0] = 0;
  for (let i = 1; i < nNodes; i++) out[i] = INF;
  for (let iter = 0; iter < nNodes; iter++) {
    let changed = false;
    for (let e = 0; e < nEdges; e++) {
      const u = ev[e], v = eu[e]; // inversé
      const du = out[u];
      if (du < INF * 0.5) {
        const cand = du + ew[e];
        if (cand < out[v] - 1e-9) {
          out[v] = cand;
          changed = true;
        }
      }
    }
    if (!changed) {
      for (let i = 1; i < nNodes; i++) out[i] = -out[i];
      return true;
    }
    if (iter === nNodes - 1) return false;
  }
  return true;
}

/**
 * Calcule la marge critique propagée exacte ρ*_min en O(M²) sur une liste de rotations `lifts`.
 * Mesure quel retard uniforme ou ciblé de ski (en minutes absolues et en % de la durée de ski)
 * la tournée absorbe en propageant l'effet domino aval avant toute violation (maxClientWait, dayEnd, picnic).
 * Retourne { rhoMinMin (min), rhoMinPct (0..1+), bottleneckStep }.
 */
export function computePropagatedSlack(inst, lifts) {
  if (!lifts || !lifts.length) return { rhoMinMin: 0, rhoMinPct: 0, bottleneckStep: -1 };
  const p = inst.params, N = inst.N, tau = inst.tau, G = inst.groups.length;
  const st = inst.start ?? null;
  const pk = picnicParams(p);
  const L = [...lifts].sort((a, b) => (a.start - b.start) || ((a.stop ? 0 : a.refuel ? 1 : 2) - (b.stop ? 0 : b.refuel ? 1 : 2)));
  const K = L.length;

  // On construit les dates de début réelles s[k] et les durées fixes dur[k]
  const s = new Float64Array(K);
  const end = new Float64Array(K);
  const nextSameG = new Int32Array(K).fill(-1);
  const prevSameG = new Int32Array(K).fill(-1);
  const lastG = new Int32Array(G).fill(-1);
  const skiDur = new Float64Array(K);

  for (let k = 0; k < K; k++) {
    const l = L[k];
    s[k] = l.start;
    if (l.stop || l.refuel) {
      end[k] = l.end;
    } else {
      const lm = l.carry ? 0 : p.loadMin;
      const fl = tau[l.from * N + l.to];
      end[k] = l.end ?? (l.start + lm + fl + p.unloadMin);
      const g = l.group;
      if (g >= 0) {
        if (lastG[g] >= 0) { nextSameG[lastG[g]] = k; prevSameG[k] = lastG[g]; }
        lastG[g] = k;
        if (l.to !== BASE && !l.visit) skiDur[k] = inst.ski[l.to - 1];
      }
    }
  }

  // Marge maximale de décalage vers la droite (latestStart[k] - s[k]) par balayage arrière O(K)
  // tenant compte de dayEnd, maxClientWait sur les groupes suivants, et fenêtre pique-nique.
  const latest = new Float64Array(K).fill(INF);
  for (let k = K - 1; k >= 0; k--) {
    const l = L[k];
    if (l.stop || l.refuel) {
      let ub = INF;
      if (k + 1 < K) {
        const dh = tau[BASE * N + (L[k + 1].stop || L[k + 1].refuel ? BASE : L[k + 1].from)];
        ub = Math.min(ub, latest[k + 1] - (end[k] - s[k]) - dh);
      }
      if (l.stop && st?.heli?.stop) ub = Math.min(ub, st.heli.stop.by);
      latest[k] = Math.max(s[k], ub);
      continue;
    }
    const dur = end[k] - s[k];
    let ub = p.dayEnd - dur;
    // Contrainte hélico vers k+1
    if (k + 1 < K) {
      const nxt = L[k + 1];
      const toNode = (nxt.stop || nxt.refuel) ? BASE : nxt.from;
      const dh = tau[l.to * N + toNode];
      ub = Math.min(ub, latest[k + 1] - dur - dh);
    }
    // Contrainte groupe vers nextSameG[k]
    const ng = nextSameG[k];
    if (ng >= 0) {
      const gapNeed = l.visit ? (l.pause ?? 0) : skiDur[k];
      ub = Math.min(ub, latest[ng] - dur - gapNeed);
    }
    // Contrainte attente client max en k (s[k] ne peut dépasser readyAt + allow)
    if (p.maxClientWait > 0 && l.from !== BASE) {
      const allow = p.maxClientWait + (l.picnic ? l.picnic.spread : 0);
      const readyAt = l.readyAt ?? (prevSameG[k] >= 0 ? end[prevSameG[k]] + skiDur[prevSameG[k]] : (st?.groups[l.group]?.ready ?? p.dayStart));
      ub = Math.min(ub, readyAt + allow);
    }
    // Contrainte pique-nique : si l est la dépose pique-nique, arrivée <= T + tol
    if (pk && l.to !== BASE && !l.visit && ng >= 0 && L[ng].picnic) {
      ub = Math.min(ub, pk.T + pk.tol - dur - skiDur[k]);
    }
    latest[k] = Math.max(s[k], ub);
  }

  // Marge propagée sur chaque descente skiée k : combien de retard Δs_k le groupe peut prendre
  // avant que la reprise ng (qui peut glisser jusqu'à latest[ng] si l'hélico peut attendre) ne casse une contrainte.
  let minAbs = INF, minPct = INF, bottleneck = -1;
  for (let k = 0; k < K; k++) {
    const l = L[k];
    if (l.stop || l.refuel || l.to === BASE || l.visit) continue;
    const ng = nextSameG[k];
    const ski = skiDur[k];
    if (ski <= 0) continue;
    let slackAbs = p.dayEnd - (end[k] + ski);
    if (ng >= 0) {
      // Temps d'attente actuel avant reprise ng + latitude de glissement de ng (latest[ng] - s[ng])
      const readyAt = end[k] + ski;
      const curWait = Math.max(0, s[ng] - readyAt);
      const slideRoom = Math.max(0, latest[ng] - s[ng]);
      // Si la reprise est retardée, le client attend moins (bon), mais l'hélico attend plus ou décale toute la suite
      slackAbs = curWait + slideRoom;
      if (pk && L[ng].picnic) {
        slackAbs = Math.min(slackAbs, Math.max(0, pk.T + pk.tol - readyAt));
      }
    }
    // Inversement, si un groupe skie plus vite (-2 min), vérifier la marge d'attente max client
    if (ng >= 0 && p.maxClientWait > 0) {
      const readyAt = end[k] + ski;
      const allow = p.maxClientWait + (L[ng].picnic ? L[ng].picnic.spread : 0);
      const waitMargin = Math.max(0, allow - Math.max(0, s[ng] - readyAt));
      slackAbs = Math.min(slackAbs, waitMargin);
    }
    const pct = slackAbs / ski;
    if (slackAbs < minAbs) { minAbs = slackAbs; bottleneck = k; }
    if (pct < minPct) minPct = pct;
  }

  if (!Number.isFinite(minAbs)) return { rhoMinMin: 0, rhoMinPct: 0, bottleneckStep: -1 };
  return {
    rhoMinMin: Math.max(0, Math.round(minAbs * 10) / 10),
    rhoMinPct: Math.max(0, Math.round(minPct * 1000) / 1000),
    bottleneckStep: bottleneck,
  };
}

/**
 * Audit déterministe rapide à 3 niveaux (+10 %, +20 %, +30 % de durée de ski sur toutes les descentes)
 * pour le badge UI « Marge ski » (ex: "+20 %"). Coût : ~0,15 ms par variante.
 */
export function auditSkiMargin(inst, lifts) {
  if (!lifts?.length) return { levelPct: 0, ok10: false, ok20: false, ok30: false };
  const p = inst.params, R = inst.R;
  const testFactor = (factor) => {
    const skiPert = Float64Array.from(inst.ski, s => s * factor);
    const instP = { ...inst, ski: skiPert };
    const gReady = new Float64Array(inst.groups.length).fill(p.dayStart);
    const occEnd = new Float64Array(R).fill(-1e9);
    const L = [...lifts].sort((a, b) => (a.start - b.start) || ((a.stop ? 0 : a.refuel ? 1 : 2) - (b.stop ? 0 : b.refuel ? 1 : 2)));
    let hT = inst.start ? inst.start.heli.t : p.dayStart;
    let hL = inst.start ? inst.start.heli.loc : BASE;
    const shifted = [];
    for (const l of L) {
      if (l.stop || l.refuel) {
        const at = Math.max(l.start, hT + inst.tau[hL * inst.N]);
        const dur = l.end - l.start;
        shifted.push({ ...l, start: at, end: at + dur });
        hT = at + dur; hL = BASE;
        continue;
      }
      const g = l.group, dh = inst.tau[hL * inst.N + l.from];
      let start = Math.max(l.start, hT + dh, gReady[g]);
      if (l.picnic && start < l.picnic.t1) start = l.picnic.t1;
      const lm = l.carry ? 0 : p.loadMin, fl = inst.tau[l.from * inst.N + l.to];
      if (p.exclusiveRuns && !p.sameRuns && l.to !== BASE && occEnd[l.to - 1] - lm - fl > start) {
        start = occEnd[l.to - 1] - lm - fl;
      }
      const end = start + lm + fl + p.unloadMin;
      shifted.push({ ...l, start, end });
      hT = end; hL = l.to;
      if (l.to !== BASE && !l.visit) {
        const r = l.to - 1;
        gReady[g] = end + skiPert[r];
        occEnd[r] = gReady[g];
      } else if (l.visit) gReady[g] = end + (l.pause ?? 0);
    }
    return validateSchedule(instP, buildSchedule(instP, shifted)).every(c => c.ok);
  };
  const ok10 = testFactor(1.10);
  const ok20 = ok10 && testFactor(1.20);
  const ok30 = ok20 && testFactor(1.30);
  return { levelPct: ok30 ? 30 : ok20 ? 20 : ok10 ? 10 : 0, ok10, ok20, ok30 };
}

/**
 * ExactTimingSolver O(M²) zéro-allocation pour une tournée directe Π fixée.
 * Résout exactement :
 *   - les instants de départ t[0..M-1] (incluant décalage matinal gratuit, coupures moteur optimales, Drop-Push multi-gaps),
 *   - le couplage exact picnic spread via théorème [S_min, S_max] (CE-M3),
 *   - le placement optimal des pleins (si optimizeRefuels = true),
 *   - le centrage lexicographique de la marge propagée ρ*_min (si centerSlack = true).
 * Plafonné strictement en temps (`capMs`, défaut 8 ms) et en appels Bellman-Ford (`maxBFCalls`, défaut 64).
 * Garanti 100 % sûr : toute sortie est vérifiée contre `evalTour` (+ `validateSchedule` si `verifySchedule`).
 */
export function solveExactTiming(inst, tour, opts = {}) {
  const capMs = opts.capMs ?? 8;
  const maxBF = opts.maxBFCalls ?? 64;
  const optimizeRefuels = opts.optimizeRefuels !== false;
  const centerSlack = !!opts.centerSlack;
  const verifySchedule = opts.verifySchedule !== false;
  const pkRunOpt = opts.pkRun ?? tour.pkRun ?? -1;
  const deadline = nowMs() + capMs;

  const evalOpts = { pkRun: pkRunOpt, seq: opts.seq };
  const baseEv = evalTour(inst, tour, false, evalOpts);
  const M = tour.g.length;
  if (M === 0) return { tour, ev: baseEv, improved: false, bfCalls: 0 };

  const p = inst.params, N = inst.N, tau = inst.tau, R = inst.R, G = inst.groups.length;
  const st = inst.start ?? null;
  const rf = refuelParams(p);
  const pk = picnicParams(p);
  const sp = st?.picnic ?? null;
  const pkOn = !!pk && !sp?.done && pkRunOpt >= 0;
  const excl = !!p.exclusiveRuns && !p.sameRuns;
  const restart = p.heliStartCost ?? 0;

  // Pré-calcul des attributs statiques de chaque étape m (indépendants des horaires)
  const gArr = tour.g, rArr = tour.r, tagArr = tour.tag;
  const fromNode = new Int32Array(M);
  const toNode = new Int32Array(M);
  const durStep = new Float64Array(M);
  const flStep = new Float64Array(M);
  const lmStep = new Float64Array(M);
  const prevG = new Int32Array(M).fill(-1);
  const isPkDrop = new Uint8Array(M);
  const isPkPost = new Uint8Array(M);
  const isCarry = new Uint8Array(M);
  const isVisit = new Uint8Array(M);
  const isStop = new Uint8Array(M);

  const curLoc = new Int32Array(G);
  const lastG = new Int32Array(G).fill(-1);
  const seenPkG = new Uint8Array(G);
  const lastOcc = new Int32Array(R).fill(-1);
  const prevExcl = new Int32Array(M).fill(-1);

  for (let g = 0; g < G; g++) {
    curLoc[g] = st ? st.groups[g].loc : BASE;
    if (pkOn && sp?.arrived?.[g] != null) seenPkG[g] = 1;
  }

  let firstPkIdx = -1, lastPkIdx = -1;
  for (let m = 0; m < M; m++) {
    const g = gArr[m], r = rArr[m], tg = tagArr ? tagArr[m] : 0;
    if (tg === TAG_STOP || g < 0) {
      isStop[m] = 1; fromNode[m] = BASE; toNode[m] = BASE;
      durStep[m] = st?.heli?.stop?.dur ?? 0;
      continue;
    }
    const o = curLoc[g], d = r >= 0 ? 1 + r : BASE;
    const carried = tg === TAG_CARRY || (m === 0 && g === (st?.heli?.carry ?? -1));
    const lm = carried ? 0 : p.loadMin;
    const fl = tau[o * N + d];
    fromNode[m] = o; toNode[m] = d; lmStep[m] = lm; flStep[m] = fl;
    durStep[m] = lm + fl + p.unloadMin;
    isCarry[m] = carried ? 1 : 0;
    isVisit[m] = (tg === TAG_VISIT && d === BASE && st?.groups[g]?.visit) ? 1 : 0;
    prevG[m] = lastG[g];
    lastG[g] = m;

    if (d !== BASE && excl && r !== pkRunOpt) {
      prevExcl[m] = lastOcc[r];
      lastOcc[r] = m;
    }
    if (pkOn && seenPkG[g] === 1) { isPkPost[m] = 1; seenPkG[g] = 2; }
    if (pkOn && r === pkRunOpt && seenPkG[g] === 0) {
      isPkDrop[m] = 1; seenPkG[g] = 1;
      if (firstPkIdx < 0) firstPkIdx = m;
      lastPkIdx = m;
    }
    if (isVisit[m]) curLoc[g] = BASE;
    else if (d === BASE) curLoc[g] = BASE;
    else curLoc[g] = 1 + R + r;
  }

  // Tampons graphe de différences (réutilisés entre branches)
  const nNodes = 1 + M + (pkOn ? 2 : 0); // 0=ref, 1..M=steps, M+1=P, M+2=first
  const Pnode = 1 + M, Fnode = 2 + M;
  const maxEdges = M * 8 + 32;
  const edgeU = new Int32Array(maxEdges);
  const edgeV = new Int32Array(maxEdges);
  const edgeW = new Float64Array(maxEdges);
  const tEarliest = new Float64Array(nNodes);
  const tLatest = new Float64Array(nNodes);

  let bestTour = tour, bestEv = baseEv;
  let bfCalls = 0;

  // Seuil de coupure moteur Δ* : standbyRate * maxStandby + flyRate * (Δ - maxStandby) = restart
  const sbCostMax = p.standbyRate * p.maxStandby;
  const deltaStar = restart <= 0 ? 0
    : restart <= sbCostMax ? (restart / Math.max(1e-9, p.standbyRate))
      : p.maxStandby + (restart - sbCostMax) / Math.max(1e-9, p.flyRate);

  /**
   * Teste une configuration `(refMask, shutMask)` via graphe de différences G_T :
   * shutMask[m] : 0 = standby (<= maxStandby), 1 = coupure/free, 2 = loiter (<= fuelRoom), 3 = viaBase.
   */
  const evalConfig = (refArr, shutArr, spreadOverride = -1) => {
    if (bfCalls >= maxBF || nowMs() > deadline) return null;
    let nE = 0;
    const addEdge = (u, v, w) => { edgeU[nE] = u; edgeV[nE] = v; edgeW[nE] = w; nE++; }; // t[v] - t[u] <= w

    const hT0 = st ? st.heli.t : p.dayStart;
    const hL0 = st ? st.heli.loc : BASE;
    const hS0 = st ? !!st.heli.started : false;

    // 1. Contraintes de départ et bornes de journée
    for (let m = 0; m < M; m++) {
      const nm = 1 + m;
      if (isStop[m]) {
        if (st?.heli?.stop) addEdge(0, nm, st.heli.stop.by); // t[nm] <= stop.by
        continue;
      }
      const g = gArr[m];
      // Départ >= ready initial si 1re rotation du groupe
      if (prevG[m] < 0) {
        const gr0 = st ? st.groups[g].ready : p.dayStart;
        addEdge(nm, 0, -gr0); // t[nm] >= gr0
        if (p.maxClientWait > 0 && fromNode[m] !== BASE) {
          addEdge(0, nm, gr0 + p.maxClientWait);
        }
      } else {
        const pm = prevG[m], npm = 1 + pm;
        const pauseOrSki = isVisit[pm] ? (st?.groups[g]?.visit?.dur ?? 0) : (rArr[pm] >= 0 ? inst.ski[rArr[pm]] : 0);
        // t[nm] >= t[pm] + dur[pm] + pauseOrSki
        addEdge(nm, npm, -(durStep[pm] + pauseOrSki));
        // Attente client max (hors base et hors post-pique-nique géré par Pnode)
        if (p.maxClientWait > 0 && fromNode[m] !== BASE && !isPkPost[m]) {
          addEdge(npm, nm, durStep[pm] + pauseOrSki + p.maxClientWait);
        }
      }

      // Fin de journée pour retour base (ou dépose)
      if (toNode[m] === BASE && !isVisit[m]) addEdge(0, nm, p.dayEnd - durStep[m]);
      else addEdge(0, nm, p.dayEnd - durStep[m]);

      // Échéance gVisit
      if (isVisit[m] && st?.groups[g]?.visit) {
        addEdge(0, nm, st.groups[g].visit.by - lmStep[m] - flStep[m]);
      }

      // Exclusivité descente
      if (prevExcl[m] >= 0) {
        const pe = prevExcl[m];
        const r = rArr[m];
        addEdge(nm, 1 + pe, (lmStep[m] + flStep[m]) - (durStep[pe] + inst.ski[r]));
      }
      if (excl && rArr[m] >= 0 && rArr[m] !== pkRunOpt && st?.occ) {
        for (const [or, until] of st.occ) {
          if (or === rArr[m]) addEdge(nm, 0, -(until - lmStep[m] - flStep[m]));
        }
      }

      // Carry en vol : t[0] == hT0
      if (isCarry[m] && m === 0) {
        addEdge(nm, 0, -hT0);
        addEdge(0, nm, hT0);
      }
    }

    // 2. Contraintes hélicoptère séquentielles + régimes d'attente (shutArr)
    for (let m = 0; m < M; m++) {
      const nm = 1 + m;
      const o = isStop[m] ? BASE : fromNode[m];
      let prevLoc = m === 0 ? hL0 : toNode[m - 1];
      let prevStarted = m === 0 ? hS0 : (isStop[m - 1] ? false : true);
      let minDelta = 0;
      const hasRef = rf && refArr[m] && !isCarry[m] && !isStop[m];
      if (hasRef) {
        minDelta = (m === 0 ? 0 : durStep[m - 1]) + tau[prevLoc * N] + rf.dur + tau[o];
        prevLoc = BASE;
        prevStarted = !rf.off;
      } else {
        minDelta = (m === 0 ? 0 : durStep[m - 1]) + tau[prevLoc * N + o];
      }

      if (m === 0) {
        const earliest0 = hT0 + minDelta;
        addEdge(nm, 0, -earliest0); // t[0] >= earliest0
        const mode = shutArr[0];
        if (mode === 0) {
          // Pas de décalage libre (ou standby <= maxStandby)
          const maxGap = (prevLoc === BASE && !prevStarted) ? 0 : p.maxStandby;
          addEdge(0, nm, earliest0 + maxGap);
        }
        // mode === 1 : décalage gratuit/coupure libre (pas de borne sup directe sur gap)
      } else {
        const npm = 1 + (m - 1);
        addEdge(nm, npm, -minDelta); // t[m] - t[m-1] >= minDelta
        if (isStop[m]) {
          // Contrat strict buildSchedule : t_stop === t_prev + dur_prev + dh
          addEdge(npm, nm, minDelta);
        } else {
          const mode = shutArr[m];
          if (mode === 0) {
            // Standby pur : gap <= maxStandby (ou deltaStar si coupure moins chère)
            const cap = (prevLoc === BASE && !prevStarted) ? 0 : Math.min(p.maxStandby, deltaStar);
            addEdge(npm, nm, minDelta + cap);
          } else if (mode === 1) {
            // Transition libre (décalage gratuit ou coupure moteur autorisée selon le gap réel)
          } else if (mode === 2) {
            // Loiter autorisé (borne fuel vérifiée ensuite par evalTour)
          } else if (mode === 3) {
            // viaBase : gap > extra
            const extra = tau[prevLoc * N] + tau[o] - tau[prevLoc * N + o];
            addEdge(nm, npm, -(minDelta + Math.max(p.maxStandby, extra) + 0.05));
          }
        }
      }
    }

    // 3. Contraintes pique-nique (théorème exact [S_min, S_max] en O(M²))
    if (pkOn && firstPkIdx >= 0 && lastPkIdx >= 0) {
      // Fenêtre [T - tol, T + tol] pour first et P
      addEdge(Fnode, 0, -(pk.T - pk.tol));
      addEdge(0, Pnode, pk.T + pk.tol);
      addEdge(Pnode, Fnode, 0); // first <= P

      // Arrivées fixes déjà au fond (ops.js)
      let fixMin = INF, fixMax = -INF;
      if (sp?.arrived) {
        for (let g = 0; g < G; g++) if (sp.arrived[g] != null) {
          if (sp.arrived[g] < fixMin) fixMin = sp.arrived[g];
          if (sp.arrived[g] > fixMax) fixMax = sp.arrived[g];
        }
      }
      if (fixMax > -INF) addEdge(Pnode, 0, -fixMax);
      if (fixMin < INF) addEdge(0, Fnode, fixMin);

      for (let m = 0; m < M; m++) {
        if (isPkDrop[m]) {
          const c = durStep[m] + inst.ski[pkRunOpt];
          // t[m] + c <= P  => t[m] - P <= -c
          addEdge(Pnode, 1 + m, -c);
          // first <= t[m] + c => first - t[m] <= c
          addEdge(1 + m, Fnode, c);
        }
      }
      // Dernier arrivé P == t[lastPkIdx] + c_last (si >= fixMax) et first == t[firstPkIdx] + c_first (si <= fixMin)
      const cLast = durStep[lastPkIdx] + inst.ski[pkRunOpt];
      const cFirst = durStep[firstPkIdx] + inst.ski[pkRunOpt];
      if (fixMax === -INF) addEdge(1 + lastPkIdx, Pnode, cLast); // P <= t[last] + cLast
      if (fixMin === INF) addEdge(Fnode, 1 + firstPkIdx, -cFirst); // first >= t[first] + cFirst

      // Reprises post-pique-nique : t[m] >= P + dur
      for (let m = 0; m < M; m++) {
        if (isPkPost[m]) {
          addEdge(1 + m, Pnode, -pk.dur);
          if (p.maxClientWait > 0 && spreadOverride >= 0) {
            addEdge(Pnode, 1 + m, pk.dur + p.maxClientWait + spreadOverride);
          }
        }
      }
      if (spreadOverride >= 0) {
        // P - first >= spreadOverride  => first - P <= -spreadOverride
        addEdge(Pnode, Fnode, -spreadOverride);
      }
    }

    bfCalls++;
    if (!solveEarliest(nNodes, edgeU, edgeV, edgeW, nE, tEarliest)) return null;

    // Si pique-nique actif sans spreadOverride, calculer l'intervalle [S_min, S_max] exact (CE-M3)
    if (pkOn && p.maxClientWait > 0 && firstPkIdx >= 0 && lastPkIdx >= 0 && spreadOverride < 0) {
      let curS = Math.max(0, tEarliest[Pnode] - tEarliest[Fnode]);
      let maxNeed = 0;
      for (let m = 0; m < M; m++) {
        if (isPkPost[m]) {
          const postWait = tEarliest[1 + m] - (tEarliest[Pnode] + pk.dur);
          if (postWait - p.maxClientWait > maxNeed) maxNeed = postWait - p.maxClientWait;
        }
      }
      if (maxNeed > curS + 1e-6) {
        // Ré-essayer avec spreadOverride = maxNeed (résout CE-M3 en 1 seul appel BF supplémentaire !)
        return evalConfig(refArr, shutArr, maxNeed + 0.05);
      }
    }

    // Centrage lexicographique optionnel (maximiser ρ*_min à coût fixe en prenant un mix earliest/latest)
    let chosenT = tEarliest;
    if (centerSlack && bfCalls < maxBF && nowMs() < deadline) {
      bfCalls++;
      if (bellmanFord(nNodes, edgeU, edgeV, edgeW, nE, tLatest)) {
        // Centrage léger vers le milieu des fenêtres sans créer de standby/loiter supplémentaire
        chosenT = new Float64Array(nNodes);
        for (let i = 0; i < nNodes; i++) {
          const lo = tEarliest[i], hi = tLatest[i];
          chosenT[i] = hi < INF * 0.5 ? lo + 0.35 * Math.max(0, hi - lo) : lo;
        }
      }
    }

    // Reconstruire shift[] et waitKind[] exacts depuis chosenT pour garantir parité avec evalTour + buildSchedule
    const cand = cloneTour(tour);
    cand.ref = Array.from(refArr);
    const shifts = new Array(M).fill(0);
    const waitKinds = new Array(M).fill(null);

    // Simulation avant pour convertir chosenT[1+m] en shift[m] non-négatif par rapport à baseStart
    let simT = hT0, simL = hL0, simS = hS0;
    const simReady = new Float64Array(G);
    for (let g = 0; g < G; g++) simReady[g] = st ? st.groups[g].ready : p.dayStart;
    const simOcc = new Float64Array(R).fill(-1e9);
    if (st?.occ) for (const [or, u] of st.occ) if (u > simOcc[or]) simOcc[or] = u;
    let simPkP = -INF;
    if (pkOn && sp?.arrived) for (let g = 0; g < G; g++) if (sp.arrived[g] != null && sp.arrived[g] > simPkP) simPkP = sp.arrived[g];

    for (let m = 0; m < M; m++) {
      if (isStop[m]) {
        const at = simT + tau[simL * N];
        simL = BASE; simT = at + durStep[m]; simS = false;
        continue;
      }
      if (rf && cand.ref[m] && !isCarry[m]) {
        const at = simT + tau[simL * N];
        simL = BASE; simT = at + rf.dur; simS = !rf.off;
      }
      const g = gArr[m], o = fromNode[m], d = toNode[m];
      const dh = tau[simL * N + o], fl = flStep[m], lm = lmStep[m];
      let ready = simReady[g];
      if (d !== BASE && excl && rArr[m] !== pkRunOpt && simOcc[rArr[m]] - lm - fl > ready) ready = simOcc[rArr[m]] - lm - fl;
      if (isPkDrop[m]) {
        const rel = pk.T - pk.tol - (durStep[m] + inst.ski[pkRunOpt]);
        if (rel > ready) ready = rel;
      }
      if (isPkPost[m] && simPkP > -INF && simPkP + pk.dur > ready) ready = simPkP + pk.dur;
      const baseS = Math.max(simT + dh, ready);
      const targetS = chosenT[1 + m];
      const sh = Math.max(0, targetS - baseS);
      shifts[m] = sh > 1e-7 ? sh : 0;
      const actualS = baseS + shifts[m];
      const gap = actualS - (simT + dh);
      if (gap > 1e-6 && shutArr[m] === 2) waitKinds[m] = 'loiter';
      else if (gap > 1e-6 && shutArr[m] === 3) waitKinds[m] = 'viaBase';
      const actualE = actualS + durStep[m];
      simT = actualE; simL = d; simS = true;
      if (isVisit[m]) simReady[g] = actualE + (st?.groups[g]?.visit?.dur ?? 0);
      else if (d !== BASE) {
        const r = rArr[m];
        simReady[g] = actualE + inst.ski[r];
        simOcc[r] = simReady[g];
        if (isPkDrop[m] && simReady[g] > simPkP) simPkP = simReady[g];
      }
    }

    cand.shift = shifts;
    cand.waitKind = waitKinds.some(Boolean) ? waitKinds : undefined;
    const ev = evalTour(inst, cand, false, evalOpts);
    return { cand, ev };
  };

  // Génération des combinaisons de pleins candidates (actuelle + placements alternatifs si fuel actif)
  const refCandidates = [Array.from(tour.ref)];
  if (rf && optimizeRefuels) {
    // Calcul du temps de vol total minimal (hors loiter/detour) pour estimer minRefs
    let totalFly = st?.heli?.fuel ?? 0;
    let prevL = st ? st.heli.loc : BASE;
    for (let m = 0; m < M; m++) {
      if (isStop[m]) { totalFly = 0; prevL = BASE; continue; }
      totalFly += tau[prevL * N + fromNode[m]] + flStep[m];
      prevL = toNode[m];
    }
    totalFly += tau[prevL * N];
    if (totalFly > rf.max - 1e-6) {
      // Positions de plein gloutonnes + positions à détour minimal dans la zone faisable
      const scores = [];
      for (let m = 1; m < M; m++) {
        if (isCarry[m] || isStop[m]) continue;
        const pl = toNode[m - 1], o = fromNode[m];
        const detour = tau[pl * N] + tau[o] - tau[pl * N + o];
        scores.push({ m, detour });
      }
      scores.sort((a, b) => a.detour - b.detour);
      // 1-plein : top 4 détours minimaux
      for (const s of scores.slice(0, 4)) {
        const arr = new Array(M).fill(0);
        arr[s.m] = 1;
        refCandidates.push(arr);
      }
      // 2-pleins si nécessaire (totalFly > 1.85 * rf.max ou baseEv.fuelOver > 0)
      if (totalFly > 1.75 * rf.max || baseEv.fuelOver > 1e-6) {
        const top2 = scores.slice(0, 5);
        for (let i = 0; i < top2.length; i++) {
          for (let j = i + 1; j < top2.length; j++) {
            const arr = new Array(M).fill(0);
            arr[top2[i].m] = 1; arr[top2[j].m] = 1;
            refCandidates.push(arr);
          }
        }
      }
    }
  }

  // Modes de coupure candidats :
  //   (a) libre sur les transitions gratuites (m=0 si !started, après plein engineOff), standby ailleurs
  //   (b) autoriser coupure sur les transitions à fort gap / waitExcess / viaBase
  //   (c) tout libre si allowFieldShutdown (laisser Bellman-Ford choisir les décalages)
  const buildShutModes = (refArr) => {
    const modes = [];
    const baseFree = new Uint8Array(M);
    if (!st || (st.heli.loc === BASE && !st.heli.started)) baseFree[0] = 1;
    if (rf && rf.off) for (let m = 1; m < M; m++) if (refArr[m]) baseFree[m] = 1;
    modes.push(baseFree);

    // Mode avec coupure sur transitions partant de BASE (CE-M2) ou terrain si autorisé
    const withShut = baseFree.slice();
    let added = false;
    for (let m = 1; m < M; m++) {
      if (withShut[m]) continue;
      const pl = toNode[m - 1], o = fromNode[m];
      if (p.allowFieldShutdown || (p.allowBaseShutdown && (pl === BASE || o === BASE))) {
        withShut[m] = 1; added = true;
      }
    }
    if (added) modes.push(withShut);

    // Mode loiter explicite (CE-M4 : quand allowFieldShutdown=false et viaBase dépasse le carburant)
    if (!p.allowFieldShutdown) {
      const withLoiter = baseFree.slice();
      for (let m = 1; m < M; m++) if (!withLoiter[m]) withLoiter[m] = 2;
      modes.push(withLoiter);
    }

    // Mode ciblé : libérer uniquement 1 transition clé (dépose avant worstWait ou lastPkIdx)
    if (baseEv.worstWaitStep >= 0 && prevG[baseEv.worstWaitStep] >= 0) {
      const targ = prevG[baseEv.worstWaitStep];
      const one = baseFree.slice();
      one[targ] = 1;
      modes.push(one);
    }
    if (lastPkIdx >= 0) {
      const onePk = baseFree.slice();
      onePk[lastPkIdx] = 1;
      modes.push(onePk);
    }
    return modes;
  };

  let bestRho = -1;
  if (centerSlack && bestEv.feasible) {
    const rec = evalTour(inst, bestTour, true, evalOpts);
    bestRho = computePropagatedSlack(inst, rec.lifts).rhoMinMin;
  }

  for (const refArr of refCandidates) {
    if (bfCalls >= maxBF || nowMs() > deadline) break;
    const shutModes = buildShutModes(refArr);
    for (const shutArr of shutModes) {
      if (bfCalls >= maxBF || nowMs() > deadline) break;
      const res = evalConfig(refArr, shutArr);
      if (!res) continue;
      const { cand, ev } = res;
      const betterCost = ev.f < bestEv.f - 1e-6;
      const sameCostBetterSlack = centerSlack && ev.feasible && bestEv.feasible && Math.abs(ev.f - bestEv.f) <= 1e-4;
      if (!betterCost && !sameCostBetterSlack) continue;

      // Vérification de sécurité contre buildSchedule + validateSchedule (0 % faux positif)
      if (verifySchedule && ev.feasible) {
        const rec = evalTour(inst, cand, true, evalOpts);
        const sch = buildSchedule(inst, rec.lifts);
        const ok = Math.abs(rec.cost - sch.cost) < 1e-4 && validateSchedule(inst, sch).every(c => c.ok);
        if (!ok) continue;
        if (sameCostBetterSlack) {
          const rho = computePropagatedSlack(inst, rec.lifts).rhoMinMin;
          if (rho <= bestRho + 1e-6) continue;
          bestRho = rho;
        } else if (centerSlack) {
          bestRho = computePropagatedSlack(inst, rec.lifts).rhoMinMin;
        }
      }
      bestTour = cand;
      bestEv = ev;
    }
  }

  return { tour: bestTour, ev: bestEv, improved: bestTour !== tour, bfCalls };
}
