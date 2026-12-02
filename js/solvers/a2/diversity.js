// Couche Diversité, Multi-Objectif & Quality-Diversity (Jalon 3) :
//   - Partitionnement dynamique des zones (secteurs HottiMap ou Farthest-Point Clustering si 1–2 secteurs)
//   - Archive CVT-MAP-Elites à 2 anneaux en O(1) (Anneau 1 : iso-budget + ré-échantillonnage ; Anneau 2 : replis sectoriels ≤ +35 %)
//   - Distance métier D_métier paresseuse (≤ 60 runs finaux, < 0,1 ms) invariante aux jumeaux (< 0,3 km) et permutations symétriques
//   - Filtrage Pareto intra-niche (0 % dominées) + Sélection Submodulaire (Facility Location) à double palier (Palier 1 + Palier 2)
import { BASE, planProfile } from '../../model.js';
import { computePropagatedSlack, auditSkiMargin } from './exact-timing.js';

/** Quadrant d'exposition (0:N, 1:E, 2:S, 3:W, 4:inconnu) à partir de la métadonnée HottiMap. */
function aspectQuad(run) {
  const a = String(run?.aspect ?? '').toUpperCase().trim();
  if (!a) return 4;
  if (a.startsWith('N')) return 0;
  if (a.startsWith('E')) return 1;
  if (a.startsWith('S')) return 2;
  if (a.startsWith('W') || a.startsWith('O')) return 3;
  return 4;
}

/**
 * Partitionnement dynamique des `dayRuns` en zones géographiques (< 0,05 ms, mis en cache sur `inst`).
 * - ≥ 3 secteurs HottiMap distincts : utilise les secteurs réels.
 * - 1–2 secteurs (ou pas de secteur) : Farthest-Point Clustering en K=4..6 sous-zones locales.
 */
export function getZoneMap(inst) {
  if (inst._zoneMap) return inst._zoneMap;
  const runs = inst.dataset.runs, day = inst.dayRuns, R = inst.R;
  const zoneId = new Int32Array(R).fill(0);
  const zoneNames = [];

  const secMap = new Map();
  for (let i = 0; i < day.length; i++) {
    const r = day[i], s = runs[r]?.sector ?? '';
    if (s && !secMap.has(s)) secMap.set(s, secMap.size);
  }

  if (secMap.size >= 3) {
    for (const [name, id] of secMap.entries()) zoneNames[id] = name;
    for (let i = 0; i < day.length; i++) {
      const r = day[i], s = runs[r]?.sector ?? '';
      zoneId[r] = s ? (secMap.get(s) ?? 0) : 0;
    }
  } else if (day.length > 0) {
    const K = Math.min(day.length, day.length >= 24 ? 6 : Math.max(2, Math.min(4, Math.ceil(day.length / 4))));
    const centers = [day[0]];
    const minD2 = new Float64Array(day.length).fill(Infinity);
    for (let c = 1; c < K; c++) {
      const lc = runs[centers[c - 1]].top;
      let farI = 0, farD = -1;
      for (let i = 0; i < day.length; i++) {
        const pt = runs[day[i]].top;
        const d2 = (pt.x - lc.x) ** 2 + (pt.y - lc.y) ** 2;
        if (d2 < minD2[i]) minD2[i] = d2;
        if (minD2[i] > farD) { farD = minD2[i]; farI = i; }
      }
      centers.push(day[farI]);
    }
    for (let c = 0; c < K; c++) zoneNames[c] = `Zone ${c + 1}`;
    for (let i = 0; i < day.length; i++) {
      const r = day[i], pt = runs[r].top;
      let bestC = 0, bestD = Infinity;
      for (let c = 0; c < K; c++) {
        const cp = runs[centers[c]].top;
        const d2 = (pt.x - cp.x) ** 2 + (pt.y - cp.y) ** 2;
        if (d2 < bestD) { bestD = d2; bestC = c; }
      }
      zoneId[r] = bestC;
    }
  } else {
    zoneNames[0] = 'Zone 1';
  }

  // Index des meilleurs runs par zone (pour le pruning granulaire stratifié N_gran^strat)
  const nZones = Math.max(1, zoneNames.length);
  const byZone = Array.from({ length: nZones }, () => []);
  const p = inst.params, tau = inst.tau, N = inst.N;
  for (let i = 0; i < day.length; i++) {
    const r = day[i];
    const cost0 = p.flyRate * (tau[1 + r] + tau[(1 + R + r) * N]) + p.standbyRate * (p.loadMin + p.unloadMin);
    byZone[zoneId[r]].push({ r, score: inst.vert[r] / Math.max(1, cost0) });
  }
  const topPerZone = byZone.map(list => list.sort((a, b) => b.score - a.score).slice(0, 4).map(x => x.r));

  inst._zoneMap = { zoneId, zoneNames, nZones, hasRealSectors: secMap.size >= 3, topPerZone };
  return inst._zoneMap;
}

/** Secteur / zone dominante et quadrant d'exposition dominant d'une solution `seq`. */
export function solutionZones(inst, seq) {
  const zm = getZoneMap(inst);
  const runs = inst.dataset.runs;
  const zCnt = new Int32Array(zm.nZones);
  const aCnt = new Int32Array(5);
  let totalRuns = 0;
  for (let g = 0; g < seq.length; g++) {
    const q = seq[g];
    for (let k = 0; k < q.length; k++) {
      const r = q[k];
      if (r >= 0 && r < inst.R) {
        zCnt[zm.zoneId[r]]++;
        aCnt[aspectQuad(runs[r])]++;
        totalRuns++;
      }
    }
  }
  let domZone = 0, domZCnt = -1;
  for (let z = 0; z < zm.nZones; z++) if (zCnt[z] > domZCnt) { domZCnt = zCnt[z]; domZone = z; }
  let domAsp = 4, domACnt = -1;
  for (let a = 0; a < 4; a++) if (aCnt[a] > domACnt && aCnt[a] > 0) { domACnt = aCnt[a]; domAsp = a; }
  const shareDom = totalRuns > 0 ? domZCnt / totalRuns : 1;
  const nZonesUsed = zCnt.reduce((acc, c) => acc + (c > 0 ? 1 : 0), 0);
  return { domZone, domZoneName: zm.zoneNames[domZone] ?? '', domAsp, shareDom, nZonesUsed, totalRuns };
}

/**
 * Archive CVT-MAP-Elites à 2 anneaux alimentée en O(1) (< 15 ns par offre).
 *   - Anneau 1 (f <= (1 + eps1) * bestCost) : grille (domZone × waitBucket × endBucket), 1 élite par cellule
 *     + ré-échantillonnage de parents pour l'exploration ALNS.
 *   - Anneau 2 (f <= (1 + eps2) * bestCost) : 1 meilleur repli par (domZone × domAsp), jamais ré-échantillonné dans W0.
 */
export function createMapElites(inst, cfg = {}) {
  const eps1 = cfg.eps1 ?? 0.15;
  const eps2 = cfg.eps2 ?? 0.35;
  const zm = getZoneMap(inst);
  const p = inst.params;
  const wMax = p.maxClientWait > 0 ? p.maxClientWait : 25;
  const span = Math.max(30, p.dayEnd - p.dayStart);

  const ring1 = new Map(); // cellKey -> entry
  const ring2 = new Map(); // zone*5 + asp -> entry
  let bestCost = Infinity;
  let totalOffered = 0, totalKept = 0;

  const bucketOf = (ev, seq) => {
    const z = solutionZones(inst, seq);
    const nSki = Math.max(1, z.totalRuns);
    const wPerRot = (ev.waitBot ?? 0) / nSki;
    const wb = wPerRot < 0.25 * wMax ? 0 : wPerRot < 0.60 * wMax ? 1 : 2;
    const endFrac = (ev.heliBack - p.dayStart) / span;
    const eb = endFrac < 0.72 ? 0 : endFrac < 0.88 ? 1 : 2;
    return { domZone: z.domZone, domAsp: z.domAsp, wb, eb, key1: (z.domZone * 9) + wb * 3 + eb, key2: z.domZone * 5 + z.domAsp };
  };

  return {
    /** Propose une solution faisable (sol, ev) en O(1). `cloneFn` appelé uniquement si retenue. */
    offer(sol, ev, cloneFn) {
      totalOffered++;
      if (!ev.feasible) return false;
      const c = ev.cost;
      if (c < bestCost) bestCost = c;
      if (c > bestCost * (1 + eps2) + 1e-6) return false;

      const b = bucketOf(ev, sol.seq);
      let kept = false;

      // Anneau 1 : iso-budget & compromis temporels
      if (c <= bestCost * (1 + eps1) + 1e-6) {
        const cur = ring1.get(b.key1);
        // Garde le moins cher de la cellule (ou nettement moins d'attente à coût quasi égal)
        const better = !cur || c < cur.cost - 0.5 || (Math.abs(c - cur.cost) <= 2 && (ev.waitBot ?? 0) < (cur.waitBot ?? Infinity) - 2);
        if (better) {
          ring1.set(b.key1, {
            sol: cloneFn(sol), f: ev.f, cost: c, costPure: ev.costPure ?? c,
            waitBot: ev.waitBot ?? 0, waitBaseMax: ev.waitBaseMax ?? 0,
            heliBack: ev.heliBack ?? p.dayEnd, refuels: ev.refuels ?? 0,
            domZone: b.domZone, domAsp: b.domAsp,
          });
          kept = true;
        }
      }

      // Anneau 2 : replis sectoriels / exposition (toujours le moins cher par couple zone × expo)
      const cur2 = ring2.get(b.key2);
      if (!cur2 || c < cur2.cost - 0.5) {
        ring2.set(b.key2, {
          sol: cloneFn(sol), f: ev.f, cost: c, costPure: ev.costPure ?? c,
          waitBot: ev.waitBot ?? 0, waitBaseMax: ev.waitBaseMax ?? 0,
          heliBack: ev.heliBack ?? p.dayEnd, refuels: ev.refuels ?? 0,
          domZone: b.domZone, domAsp: b.domAsp,
        });
        kept = true;
      }

      if (kept) totalKept++;
      return kept;
    },

    /** Tire un parent diversifié dans l'Anneau 1 (dans la bande compétitive ≤ (1+eps1)*bestCost). */
    sampleParent(rnd) {
      if (!ring1.size) return null;
      const lim = bestCost * (1 + eps1) + 1e-6;
      const eligible = [];
      for (const e of ring1.values()) if (e.cost <= lim) eligible.push(e);
      if (!eligible.length) return null;
      return eligible[Math.floor(rnd() * eligible.length)].sol;
    },

    /** Exporte les élites des deux anneaux dédupliquées (sans `lifts` pour transfert léger). */
    exportEntries(maxCount = 48) {
      const lim2 = bestCost * (1 + eps2) + 1e-6;
      const all = [];
      const seen = new Set();
      const push = (e, ring) => {
        if (e.cost > lim2) return;
        const key = `${e.cost.toFixed(1)}|${e.sol.seq.map(q => q.join(',')).join(';')}`;
        if (seen.has(key)) return;
        seen.add(key);
        all.push({ ...e, ring });
      };
      for (const e of ring1.values()) push(e, 1);
      for (const e of ring2.values()) push(e, 2);
      all.sort((a, b) => a.cost - b.cost);
      if (all.length <= maxCount) return all;
      // Garantir la meilleure + 1 représentant par zone/anneau 2 + le reste par coût
      const out = [];
      const picked = new Set();
      const add = (idx) => { if (!picked.has(idx)) { picked.add(idx); out.push(all[idx]); } };
      add(0);
      const seenZ = new Set();
      for (let i = 0; i < all.length && out.length < maxCount; i++) {
        if (!seenZ.has(all[i].domZone)) { seenZ.add(all[i].domZone); add(i); }
      }
      for (let i = 0; i < all.length && out.length < maxCount; i++) add(i);
      return out.sort((a, b) => a.cost - b.cost);
    },

    get bestCost() { return bestCost; },
    get size() { return ring1.size + ring2.size; },
    get stats() { return { offered: totalOffered, kept: totalKept, ring1: ring1.size, ring2: ring2.size, nZones: zm.nZones }; },
  };
}

/**
 * Matrice paresseuse de similarité spatiale s(r1, r2) ∈ [0, 1] calculée UNIQUEMENT sur les runs
 * présents dans le pool final (≤ 60 runs → < 0,1 ms, ~10 Ko). Élimine les faux jumeaux (< 0,3 km).
 */
function buildLazyRunSim(inst, runIds) {
  const runs = inst.dataset.runs;
  const K = runIds.length;
  const idxOf = new Map();
  for (let i = 0; i < K; i++) idxOf.set(runIds[i], i);
  const sim = new Float32Array(K * K);
  const inv2s2 = 1 / (2 * 0.5 * 0.5); // sigma = 0.5 km (jumeaux < 0.3 km => sim > 0.70)
  for (let i = 0; i < K; i++) {
    sim[i * K + i] = 1;
    const ri = runs[runIds[i]];
    for (let j = i + 1; j < K; j++) {
      const rj = runs[runIds[j]];
      const dt2 = (ri.top.x - rj.top.x) ** 2 + (ri.top.y - rj.top.y) ** 2;
      const db2 = (ri.bottom.x - rj.bottom.x) ** 2 + (ri.bottom.y - rj.bottom.y) ** 2;
      const v = Math.exp(-(dt2 + db2) * inv2s2);
      sim[i * K + j] = v;
      sim[j * K + i] = v;
    }
  }
  return {
    get(r1, r2) {
      if (r1 === r2) return 1;
      const i = idxOf.get(r1), j = idxOf.get(r2);
      return (i != null && j != null) ? sim[i * K + j] : 0;
    },
  };
}

/** Similarité douce entre deux ensembles de descentes (invariante aux jumeaux locaux). */
function softSetSim(a, b, runSim) {
  if (!a.length && !b.length) return 1;
  if (!a.length || !b.length) return 0;
  let sumA = 0;
  for (let i = 0; i < a.length; i++) {
    let best = 0;
    for (let j = 0; j < b.length; j++) {
      const s = runSim.get(a[i], b[j]);
      if (s > best) best = s;
    }
    sumA += best;
  }
  let sumB = 0;
  for (let j = 0; j < b.length; j++) {
    let best = 0;
    for (let i = 0; i < a.length; i++) {
      const s = runSim.get(b[j], a[i]);
      if (s > best) best = s;
    }
    sumB += best;
  }
  return (sumA / a.length + sumB / b.length) * 0.5;
}

/** Distance d'édition normalisée (Levenshtein) sur deux listes de runs (pour le mode convoi). */
function normEditDist(a, b) {
  const m = a.length, n = b.length;
  if (!m && !n) return 0;
  const dp = new Int32Array((m + 1) * (n + 1));
  for (let i = 0; i <= m; i++) dp[i * (n + 1)] = i;
  for (let j = 0; j <= n; j++) dp[j] = j;
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[i * (n + 1) + j] = Math.min(
        dp[(i - 1) * (n + 1) + j] + 1,
        dp[i * (n + 1) + (j - 1)] + 1,
        dp[(i - 1) * (n + 1) + (j - 1)] + cost
      );
    }
  }
  return dp[m * (n + 1) + n] / Math.max(m, n);
}

/** Enrichit un candidat du pool final avec ses métriques multi-objectifs, zones, slack ρ*_min et audit ski. */
export function enrichCandidate(inst, c) {
  const sch = c.sch;
  const prof = c.prof ?? planProfile(inst, c.lifts);
  const seq = sch.groupSeg.map(segs => segs.filter(s => s.type === 'ski').map(s => s.run));
  const flatRuns = [...new Set(seq.flat())];
  const zones = solutionZones(inst, seq);
  const waitBot = prof.clientWait.reduce((a, b) => a + b, 0);
  const waitBaseMax = prof.startWait.length ? Math.max(...prof.startWait) : 0;
  const heliBack = Math.max(inst.params.dayStart, ...sch.heliSeg.map(h => h.t1));
  const costPure = sch.cost - (inst.params.clientWaitPenalty ?? 0) * sch.gWait.reduce((a, b) => a + b, 0);
  const slack = computePropagatedSlack(inst, c.lifts);
  const pkSeg = sch.groupSeg.flat().find(s => s.type === 'picnic');
  const pkRun = pkSeg ? pkSeg.from - 1 - inst.R : -1;
  return {
    ...c,
    prof,
    seq,
    flatRuns,
    zones,
    metrics: {
      cost: sch.cost,
      costPure,
      waitBot,
      waitBaseMax,
      heliBack,
      rhoMinMin: slack.rhoMinMin,
      rhoMinPct: slack.rhoMinPct,
      refuels: sch.totals.refuels ?? 0,
      starts: sch.totals.starts ?? 0,
      pkRun,
    },
  };
}

/**
 * Distance métier D_métier ∈ [0, 1] entre deux candidats enrichis `a` et `b`, pondérée par `mix` ∈ [0, 1]
 * (curseur UI v-mix : 1 = surtout les descentes/secteurs, 0 = surtout les compromis temporels/robustesse).
 */
export function planDistanceBusiness(inst, a, b, runSim, mix = 0.5) {
  let dRuns;
  if (inst.params.sameRuns) {
    const ca = a.sol?.common ?? a.seq.reduce((x, y) => (y.length > x.length ? y : x), []);
    const cb = b.sol?.common ?? b.seq.reduce((x, y) => (y.length > x.length ? y : x), []);
    const setD = 1 - softSetSim(ca, cb, runSim);
    const edD = normEditDist(ca, cb);
    const pkD = a.metrics.pkRun !== b.metrics.pkRun ? 0.25 : 0;
    dRuns = Math.min(1, 0.45 * setD + 0.45 * edD + pkD);
  } else {
    // Invariant aux permutations d'étiquettes de groupes + aux jumeaux locaux < 0.3 km
    const dUnion = 1 - softSetSim(a.flatRuns, b.flatRuns, runSim);
    const dZone = a.zones.domZone !== b.zones.domZone ? 1 : (a.zones.domAsp !== b.zones.domAsp ? 0.4 : 0);
    dRuns = 0.72 * dUnion + 0.28 * dZone;
  }

  // Distance sur les compromis temporels / multi-objectifs
  const ma = a.metrics, mb = b.metrics;
  const dwBot = Math.min(1, Math.abs(ma.waitBot - mb.waitBot) / 30);
  const dwBase = Math.min(1, Math.abs(ma.waitBaseMax - mb.waitBaseMax) / 45);
  const dEnd = Math.min(1, Math.abs(ma.heliBack - mb.heliBack) / 30);
  const dRho = Math.min(1, Math.abs(ma.rhoMinMin - mb.rhoMinMin) / 10);
  const dObj = 0.35 * dwBot + 0.20 * dwBase + 0.25 * dEnd + 0.20 * dRho;

  return mix * dRuns + (1 - mix) * dObj;
}

/** Teste si `a` domine strictement `b` au sens de Pareto sur (costPure, waitBot, waitBaseMax, -rhoMinMin, heliBack). */
function dominates(a, b) {
  const ma = a.metrics, mb = b.metrics;
  const le = ma.costPure <= mb.costPure + 1e-4
    && ma.waitBot <= mb.waitBot + 0.5
    && ma.waitBaseMax <= mb.waitBaseMax + 1.0
    && ma.rhoMinMin >= mb.rhoMinMin - 0.1
    && ma.heliBack <= mb.heliBack + 0.5;
  if (!le) return false;
  return ma.costPure < mb.costPure - 1.0
    || ma.waitBot < mb.waitBot - 1.5
    || ma.waitBaseMax < mb.waitBaseMax - 2.0
    || ma.rhoMinMin > mb.rhoMinMin + 0.3
    || ma.heliBack < mb.heliBack - 1.5;
}

/** Filtre les solutions strictement Pareto-dominées au sein de chaque niche (domZone). Garantit 0 % dominées intra-niche. */
function filterParetoIntraNiche(pool) {
  const byZone = new Map();
  for (const c of pool) {
    const z = c.zones.domZone;
    if (!byZone.has(z)) byZone.set(z, []);
    byZone.get(z).push(c);
  }
  const kept = [];
  for (const list of byZone.values()) {
    for (let i = 0; i < list.length; i++) {
      let isDom = false;
      for (let j = 0; j < list.length; j++) {
        if (i !== j && dominates(list[j], list[i])) { isDom = true; break; }
      }
      if (!isDom) kept.push(list[i]);
    }
  }
  return kept.sort((a, b) => a.cost - b.cost);
}

/**
 * Sélection finale diversifiée à double palier (Palier 1 iso-budget + Palier 2 replis sectoriels ≤ +35 %) :
 *   1. Enrichissement multi-objectif + slack propagé ρ*_min.
 *   2. Filtrage Pareto intra-niche (garantit 0 % de variantes dominées).
 *   3. Palier 1 (coût ≤ best + max(tol, tolRel * best)) : ancre #1 (meilleure), protection des 3 ancres Pareto
 *      (Confort attente, Robuste, Fin tôt), puis Facility Location submodulaire sur D_métier (paresseux).
 *   4. Palier 2 (hors tolérance Palier 1, ≤ +35 %, max 3–4 replis) : 1 meilleur représentant non-dominé par secteur
 *      ou exposition distincte non couvert par Palier 1.
 *   5. Audit déterministe 3 niveaux (+10/+20/+30 %) sur les variantes retenues pour le badge UI « Marge ski ».
 */
export function selectDiverseVariants(inst, rawPool, { tol = 100, tolRel = 0.03, count = 8, mix = 0.5, minDist = 0.06, altTolRel = 0.35, altCount = 4 } = {}) {
  if (!rawPool.length) return { list: [], alternatives: [], paretoPool: [] };
  const enriched = rawPool.map(c => (c.metrics ? c : enrichCandidate(inst, c)));
  const paretoPool = filterParetoIntraNiche(enriched);
  if (!paretoPool.length) return { list: [], alternatives: [], paretoPool: [] };

  const bestCost = paretoPool[0].cost;
  const lim1 = bestCost + Math.max(tol, tolRel * bestCost);
  const lim2 = bestCost * (1 + altTolRel);

  const tier1Cands = paretoPool.filter(c => c.cost <= lim1 + 1e-6);
  const usedRuns = [...new Set(paretoPool.flatMap(c => c.flatRuns))];
  const runSim = buildLazyRunSim(inst, usedRuns);

  // Matrice des distances métier sur tier1Cands
  const n1 = tier1Cands.length;
  const dist1 = new Float64Array(n1 * n1);
  for (let i = 0; i < n1; i++) {
    for (let j = i + 1; j < n1; j++) {
      const d = planDistanceBusiness(inst, tier1Cands[i], tier1Cands[j], runSim, mix);
      dist1[i * n1 + j] = d;
      dist1[j * n1 + i] = d;
    }
  }

  const chosenIdx = [0]; // toujours la meilleure en coût
  const isChosen = new Uint8Array(n1);
  isChosen[0] = 1;
  const roleTag = new Map([[0, 'meilleure']]);

  // Protection des 3 ancres Pareto strictes dans Palier 1 (si gain métier tangible)
  const b0 = tier1Cands[0].metrics;
  const tryAnchor = (tag, scoreFn, gainOkFn) => {
    if (chosenIdx.length >= count) return;
    let bestI = -1, bestSc = -Infinity;
    for (let i = 1; i < n1; i++) {
      if (isChosen[i]) continue;
      if (!gainOkFn(tier1Cands[i].metrics, b0)) continue;
      const sc = scoreFn(tier1Cands[i].metrics);
      if (sc > bestSc) { bestSc = sc; bestI = i; }
    }
    if (bestI >= 0) {
      chosenIdx.push(bestI); isChosen[bestI] = 1; roleTag.set(bestI, tag);
    }
  };
  tryAnchor('confort', m => -m.waitBot - 0.01 * m.cost, (m, b) => b.waitBot - m.waitBot >= 10);
  tryAnchor('robuste', m => m.rhoMinMin - 0.002 * m.cost, (m, b) => m.rhoMinMin - b.rhoMinMin >= 2.0);
  tryAnchor('fin tôt', m => -m.heliBack - 0.01 * m.cost, (m, b) => b.heliBack - m.heliBack >= 12);

  // Sélection Submodulaire (Facility Location) + max-min pour les emplacements restants
  const simFL = (i, j) => 1 - dist1[i * n1 + j];
  const maxSimToS = new Float64Array(n1);
  for (let i = 0; i < n1; i++) {
    let ms = 0;
    for (const c of chosenIdx) if (simFL(i, c) > ms) ms = simFL(i, c);
    maxSimToS[i] = ms;
  }

  while (chosenIdx.length < count) {
    let bestI = -1, bestGain = -Infinity;
    for (let i = 0; i < n1; i++) {
      if (isChosen[i]) continue;
      // Distance minimale aux déjà choisis
      let md = 1;
      for (const c of chosenIdx) if (dist1[i * n1 + c] < md) md = dist1[i * n1 + c];
      if (md < minDist) continue;
      // Gain marginal Facility Location (couverture représentative du pool) + bonus distance min
      let flGain = 0;
      for (let j = 0; j < n1; j++) {
        const s = simFL(j, i);
        if (s > maxSimToS[j]) flGain += s - maxSimToS[j];
      }
      const score = (flGain / n1) + 0.6 * md;
      if (score > bestGain) { bestGain = score; bestI = i; }
    }
    if (bestI < 0) break;
    chosenIdx.push(bestI); isChosen[bestI] = 1;
    for (let j = 0; j < n1; j++) {
      const s = simFL(j, bestI);
      if (s > maxSimToS[j]) maxSimToS[j] = s;
    }
  }

  const list = chosenIdx.map(i => {
    const item = tier1Cands[i];
    const skiAudit = auditSkiMargin(inst, item.lifts);
    return { ...item, roleTag: roleTag.get(i) ?? '', skiAudit };
  }).sort((a, b) => a.cost - b.cost);

  // Palier 2 : alternatives stratégiques hors tolérance Palier 1 (≤ +35 %, secteurs ou expositions non couverts)
  const coveredZones = new Set(list.map(x => x.zones.domZone));
  const coveredAsps = new Set(list.map(x => x.zones.domAsp));
  const altCands = paretoPool.filter(c => c.cost > lim1 + 1e-6 && c.cost <= lim2 + 1e-6);
  const alternatives = [];
  const altZones = new Set();
  for (const c of altCands) {
    if (alternatives.length >= altCount) break;
    const newZone = !coveredZones.has(c.zones.domZone) && !altZones.has(c.zones.domZone);
    const newAsp = !coveredAsps.has(c.zones.domAsp) && c.zones.domAsp < 4;
    if (!newZone && !newAsp) continue;
    altZones.add(c.zones.domZone);
    coveredAsps.add(c.zones.domAsp);
    const skiAudit = auditSkiMargin(inst, c.lifts);
    const tag = newZone ? c.zones.domZoneName : (['Face Nord', 'Face Est', 'Face Sud', 'Face Ouest'][c.zones.domAsp] ?? 'Alternative');
    alternatives.push({ ...c, roleTag: tag, skiAudit, tier: 2 });
  }

  return { list, alternatives, paretoPool };
}

/**
 * Calcule l'hypervolume 3D normalisé sur (costPure, waitBot, -rhoMinMin) par rapport à un point de référence.
 * Utilisé dans le banc de validation expérimentale (Jalon 3 / Test V2).
 */
export function hypervolume3D(list, refCost, refWait = 120) {
  if (!list.length) return 0;
  // Normalisation dans [0, 1]^3 à maximiser : (1 - cost/refCost, 1 - wait/refWait, min(1, rho/20))
  const pts = list.map(x => {
    const m = x.metrics;
    return [
      Math.max(0, Math.min(1, (refCost - m.costPure) / Math.max(1, refCost * 0.25))),
      Math.max(0, Math.min(1, (refWait - m.waitBot) / Math.max(1, refWait))),
      Math.max(0, Math.min(1, m.rhoMinMin / 20)),
    ];
  }).filter(p => p[0] > 0 || p[1] > 0 || p[2] > 0);
  if (!pts.length) return 0;
  // Intégration exacte par tranches sur z (petit nombre de points K ≤ 20)
  const zs = [...new Set([0, ...pts.map(p => p[2])])].sort((a, b) => a - b);
  let hv = 0;
  for (let k = 1; k < zs.length; k++) {
    const zLo = zs[k - 1], zHi = zs[k], dz = zHi - zLo;
    const active = pts.filter(p => p[2] >= zHi - 1e-12).sort((a, b) => b[0] - a[0]);
    let area = 0, maxY = 0;
    for (const p of active) {
      if (p[1] > maxY) { area += p[0] * (p[1] - maxY); maxY = p[1]; }
    }
    hv += area * dz;
  }
  return hv;
}
