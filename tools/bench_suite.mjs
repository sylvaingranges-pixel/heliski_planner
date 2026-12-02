// Banc de validation expérimentale (Jalon 0 — 23 instances stratifiées A–E, Desktop 3W & Tablette 1W ×4,
// Monte Carlo U[-2, +6] min, non-domination Pareto, hypervolume 3D, AUC anytime).
// Usage : node tools/bench_suite.mjs [--solver=sa|a2|…] [--seeds=5] [--strata=A,B,C,D,E] [--budget=2000]
// Tout solveur du registre (js/solvers/index.js), avec la même orchestration que l'application (un cœur, comme une tablette).
import { readFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import { DEFAULT_GROUPS, DEFAULT_PARAMS, mulberry32 } from '../js/data.js';
import { buildInstance, decode, buildSchedule, planProfile, BASE } from '../js/model.js';
import { SOLVERS, DEFAULT_SOLVER, solvePlan, solveInline, solveOps, evaluatePlan } from '../js/solvers/index.js';
import { validateSchedule } from '../js/validate.js';
import { newDay, addEvent, opsView, dueTrigger, applyTrigger, dayGeo } from '../js/ops.js';
import { generateDataset } from '../tests/synthetic.mjs';

const LECHABLE = JSON.parse(readFileSync(new URL('../tests/fixtures/lechable-dataset.json', import.meta.url), 'utf8'));
const HOTTI = JSON.parse(readFileSync(new URL('../data/base-dataset.json', import.meta.url), 'utf8'));
const GROUPS4 = DEFAULT_GROUPS.map(g => ({ name: g.name, target: Math.round(g.packageM / g.days) }));
const GROUPS6 = [
  ...GROUPS4,
  { name: 'Groupe E', target: 2200 },
  { name: 'Groupe F', target: 1800 },
];

/** Contre-exemple E4 (@audit) : 3 runs, 2 groupes, pique-nique nécessitant un décalage matinal gratuit. */
export function buildAuditCounterexample() {
  const runs = [
    { id: 0, code: 'R1', name: 'R1', top: { x: 0, y: 3, alt: 2200 }, bottom: { x: 0, y: 1, alt: 1200 }, vert: 1000, skiMin: 20, difficulty: 1, sector: 'S1' },
    { id: 1, code: 'R2', name: 'R2', top: { x: 1, y: 3, alt: 2200 }, bottom: { x: 1, y: 1, alt: 1200 }, vert: 1000, skiMin: 20, difficulty: 1, sector: 'S1' },
    { id: 2, code: 'R3', name: 'R3', top: { x: -1, y: 3, alt: 2200 }, bottom: { x: -1, y: 1, alt: 1200 }, vert: 1000, skiMin: 20, difficulty: 1, sector: 'S1' },
  ];
  const dataset = { name: 'CE-Audit-E4', base: { x: 0, y: 0, alt: 1200 }, runs };
  const params = {
    ...DEFAULT_PARAMS,
    dayStart: 9 * 60, dayEnd: 15 * 60, autonomyMin: 0,
    maxClientWait: 10, exclusiveRuns: false,
    picnic: true, picnicTime: 11 * 60 + 30, picnicTol: 10, picnicMin: 30,
  };
  const groups = [{ name: 'G1', target: 1800 }, { name: 'G2', target: 1800 }];
  return buildInstance(dataset, params, groups);
}

/** Contre-exemple E5 (@math) : 3 runs, 2 groupes, autonomie 28 min, attente max 12 min (attente gratuite post-plein). */
export function buildMathCounterexample() {
  const runs = [
    { id: 0, code: 'M1', name: 'M1', top: { x: 3, y: 0, alt: 2000 }, bottom: { x: 3, y: 0, alt: 1200 }, vert: 800, skiMin: 18, difficulty: 1, sector: 'S1' },
    { id: 1, code: 'M2', name: 'M2', top: { x: 0, y: 3, alt: 2000 }, bottom: { x: 0, y: 3, alt: 1200 }, vert: 800, skiMin: 18, difficulty: 1, sector: 'S1' },
    { id: 2, code: 'M3', name: 'M3', top: { x: -3, y: 0, alt: 2000 }, bottom: { x: -3, y: 0, alt: 1200 }, vert: 800, skiMin: 25, difficulty: 1, sector: 'S1' },
  ];
  const dataset = { name: 'CE-Math-E5', base: { x: 0, y: 0, alt: 1200 }, runs };
  const params = {
    ...DEFAULT_PARAMS,
    autonomyMin: 28, refuelMin: 8, refuelEngineOff: true,
    maxClientWait: 12, allowFieldShutdown: true, allowBaseShutdown: true,
    exclusiveRuns: true,
  };
  const groups = [{ name: 'G1', target: 1500 }, { name: 'G2', target: 1500 }];
  return buildInstance(dataset, params, groups);
}

/** Construit un cas ops mi-journée réaliste à partir d'un plan du matin. */
function buildOpsCase(dataset, params, groups, { until = 10 * 60 + 30, perturb = 'standard', changePenalty = 120 } = {}) {
  const inst0 = buildInstance(dataset, params, groups);
  const res0 = solvePlan(DEFAULT_SOLVER, inst0, { seed: 1, timeMs: 300 }, null);   // plan du matin
  const d0 = decode(inst0, res0.sol, true);
  const day = newDay({ dataset, params: { ...params, changePenalty }, groups, open: [...inst0.dayRuns], sol: res0.sol, cost: d0.cost, mode: 'sim' });
  const geo = dayGeo(day, dataset);
  let now = params.dayStart;
  while (now < until) {
    now += 0.5;
    for (let k = 0; k < 40; k++) {
      const v = opsView(day, dataset, now, { geo });
      const tr = dueTrigger(day, v);
      if (!tr) break;
      applyTrigger(day, v, tr);
      if (perturb === 'carry' && now > 9 * 60 + 30) {
        const st = v.state.heli;
        if (st.onboard >= 0 && st.dest >= 0 && st.leg && now > st.leg.t0 && now < st.leg.t1 - 1) {
          day.open = day.open.filter(r => r !== st.dest);
          const vCarry = opsView(day, dataset, now, { geo });
          return { inst: vCarry.inst, init: vCarry.plan, day, dataset, now };
        }
      }
    }
  }
  const v = opsView(day, dataset, now, { geo });
  if (perturb === 'standard') {
    const firstPlanned = v.plan.seq.flat()[0];
    if (firstPlanned != null) day.open = day.open.filter(r => r !== firstPlanned);
    const skiing = v.state.groups.findIndex(g => g.status === 'skiing' && g.ready > now);
    if (skiing >= 0) addEvent(day, { type: 'adjust', group: skiing, delta: 15, t: now });
    day.stop = { by: now + 40, dur: 10, req: now };
  } else if (perturb === 'heavy') {
    const planned = [...new Set(v.plan.seq.flat())].slice(0, 3);
    day.open = day.open.filter(r => !planned.includes(r));
    const skiing = v.state.groups.findIndex(g => g.status === 'skiing' && g.ready > now);
    if (skiing >= 0) addEvent(day, { type: 'adjust', group: skiing, delta: 25, t: now });
  } else if (perturb === 'visit') {
    const skiing = v.state.groups.findIndex(g => g.status === 'skiing' && g.ready > now);
    if (skiing >= 0) day.visits[skiing] = { by: now + 45, dur: 25, req: now };
  }
  const vAfter = opsView(day, dataset, now, { geo: dayGeo(day, dataset) });
  return { inst: vAfter.inst, init: vAfter.plan, day, dataset, now };
}

/** Suite figée de 23 instances stratifiées (Strates A–E). */
export function buildBenchmarkSuite() {
  const hottiSectors = [...new Set(HOTTI.runs.map(r => r.sector))];
  const twoSec = HOTTI.runs.filter(r => r.sector === hottiSectors[0] || r.sector === hottiSectors[2]).map(r => r.id);
  const avusor = HOTTI.runs.filter(r => /Avusor/i.test(r.sector ?? '')).map(r => r.id);
  const hotti12 = HOTTI.runs
    .map((r, i) => ({ i, d: Math.hypot(r.top.x, r.top.y) }))
    .sort((a, b) => a.d - b.d)
    .slice(0, 12)
    .map(x => x.i);
  const synth42 = generateDataset({ seed: 42 });
  const synth123 = generateDataset({ seed: 123 });
  const CONVOY_ALL = { ...DEFAULT_PARAMS, sameRuns: true, leadFirst: true, leadGroup: 2, maxClientWait: 60, picnic: true, dayEnd: 15 * 60 + 30 };

  return [
    // Strate A — Standard (4)
    { id: 'A1', strate: 'A', name: 'LeChable-50 défaut', make: () => ({ inst: buildInstance(LECHABLE, DEFAULT_PARAMS, GROUPS4) }) },
    { id: 'A2', strate: 'A', name: 'Hotti-450 complet', make: () => ({ inst: buildInstance(HOTTI, DEFAULT_PARAMS, GROUPS4) }) },
    { id: 'A3', strate: 'A', name: 'Hotti-2sec', make: () => ({ inst: buildInstance(HOTTI, DEFAULT_PARAMS, GROUPS4, twoSec) }) },
    { id: 'A4', strate: 'A', name: 'Hotti-Avusor (1 sec)', make: () => ({ inst: buildInstance(HOTTI, DEFAULT_PARAMS, GROUPS4, avusor) }) },

    // Strate B — Couplées dures (4)
    { id: 'B1', strate: 'B', name: 'LeChable Picnic wait20', make: () => ({ inst: buildInstance(LECHABLE, { ...DEFAULT_PARAMS, picnic: true }, GROUPS4) }) },
    { id: 'B2', strate: 'B', name: 'Hotti-450 Picnic wait20', make: () => ({ inst: buildInstance(HOTTI, { ...DEFAULT_PARAMS, picnic: true }, GROUPS4) }) },
    { id: 'B3', strate: 'B', name: 'LeChable ALL (convoi+tête+picnic)', make: () => ({ inst: buildInstance(LECHABLE, CONVOY_ALL, GROUPS4) }) },
    { id: 'B4', strate: 'B', name: 'Hotti-450 ALL (convoi+tête+picnic)', make: () => ({ inst: buildInstance(HOTTI, CONVOY_ALL, GROUPS4) }) },

    // Strate C — Tendues & Variantes (6)
    { id: 'C1', strate: 'C', name: 'LeChable fuel=35 refuel=10', make: () => ({ inst: buildInstance(LECHABLE, { ...DEFAULT_PARAMS, autonomyMin: 35, refuelMin: 10 }, GROUPS4) }) },
    { id: 'C2', strate: 'C', name: 'LeChable dayEnd=13h45', make: () => ({ inst: buildInstance(LECHABLE, { ...DEFAULT_PARAMS, dayEnd: 13 * 60 + 45 }, GROUPS4) }) },
    { id: 'C3', strate: 'C', name: 'Synth123 13h00 noFuel', make: () => ({ inst: buildInstance(synth123, { ...DEFAULT_PARAMS, autonomyMin: 0, dayEnd: 13 * 60 }, GROUPS4) }) },
    { id: 'C4', strate: 'C', name: 'LeChable 6 groupes', make: () => ({ inst: buildInstance(LECHABLE, { ...DEFAULT_PARAMS, maxClientWait: 30 }, GROUPS6) }) },
    { id: 'C5', strate: 'C', name: 'LeChable allowField=false allowBase=true', make: () => ({ inst: buildInstance(LECHABLE, { ...DEFAULT_PARAMS, allowFieldShutdown: false, allowBaseShutdown: true }, GROUPS4) }) },
    { id: 'C6', strate: 'C', name: 'LeChable clientWaitPenalty=5', make: () => ({ inst: buildInstance(LECHABLE, { ...DEFAULT_PARAMS, clientWaitPenalty: 5 }, GROUPS4) }) },

    // Strate D — Exploitation ops.js (4)
    { id: 'D1', strate: 'D', name: 'LeChable ops 10h30 perturbé', ops: true, make: () => buildOpsCase(LECHABLE, DEFAULT_PARAMS, GROUPS4, { perturb: 'standard' }) },
    { id: 'D2', strate: 'D', name: 'Hotti-450 ops 10h30 choc fort', ops: true, make: () => buildOpsCase(HOTTI, DEFAULT_PARAMS, GROUPS4, { perturb: 'heavy' }) },
    { id: 'D3', strate: 'D', name: 'Hotti-450 ops carry en vol', ops: true, make: () => buildOpsCase(HOTTI, DEFAULT_PARAMS, GROUPS4, { perturb: 'carry', until: 11 * 60 }) },
    { id: 'D4', strate: 'D', name: 'LeChable ops visit base', ops: true, make: () => buildOpsCase(LECHABLE, DEFAULT_PARAMS, GROUPS4, { perturb: 'visit' }) },

    // Strate E — Exactitude & Adversariales (5)
    { id: 'E1', strate: 'E', name: 'Synth42-50 noFuel', make: () => ({ inst: buildInstance(synth42, { ...DEFAULT_PARAMS, autonomyMin: 0 }, GROUPS4) }) },
    { id: 'E2', strate: 'E', name: 'Hotti-12 noFuel', make: () => ({ inst: buildInstance(HOTTI, { ...DEFAULT_PARAMS, autonomyMin: 0 }, GROUPS4, hotti12) }) },
    { id: 'E3', strate: 'E', name: 'Adversariale infaisable (ALL+wait=10)', expectInfeasible: true, make: () => ({ inst: buildInstance(LECHABLE, { ...CONVOY_ALL, maxClientWait: 10, dayEnd: 13 * 60 }, GROUPS4) }) },
    { id: 'E4', strate: 'E', name: 'CE-@audit Picnic départ retardé', make: () => ({ inst: buildAuditCounterexample() }) },
    { id: 'E5', strate: 'E', name: 'CE-@math Post-plein fuel=28', make: () => ({ inst: buildMathCounterexample() }) },
  ];
}

/** Audit Monte Carlo déterministe sous aléa de ski U[-2, +6] min (100 tirages par défaut). */
export function monteCarloRobustness(inst, lifts, trials = 100, seed = 4242) {
  if (!lifts?.length) return 0;
  const rnd = mulberry32(seed);
  const p = inst.params, R = inst.R;
  let okCount = 0;
  for (let tr = 0; tr < trials; tr++) {
    const skiPert = Float64Array.from(inst.ski, s => Math.max(2, s + (-2 + 8 * rnd())));
    const instP = { ...inst, ski: skiPert };
    // Re-propagation chronologique en gardant l'ordre exact des rotations (l'hélico attend si un groupe arrive plus tard)
    const gReady = new Float64Array(inst.groups.length).fill(p.dayStart);
    const occEnd = new Float64Array(R).fill(-1e9);
    const L = [...lifts].sort((a, b) => a.start - b.start);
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
      } else if (l.visit) {
        gReady[g] = end + (l.pause ?? 0);
      }
    }
    const sch = buildSchedule(instP, shifted);
    if (validateSchedule(instP, sch).every(c => c.ok)) okCount++;
  }
  return okCount / trials;
}

/** Exécution CLI du banc (ablation & comparaisons). */
async function main() {
  const args = Object.fromEntries(process.argv.slice(2).map(a => {
    const [k, v] = a.replace(/^--/, '').split('=');
    return [k, v ?? 'true'];
  }));
  const solverMode = args.solver === 'legacy' ? 'sa' : (args.solver ?? DEFAULT_SOLVER);
  if (!SOLVERS.some(x => x.id === solverMode)) { console.error(`Solveur inconnu : ${solverMode} (${SOLVERS.map(x => x.id).join(', ')})`); process.exit(1); }
  const seeds = +(args.seeds ?? 3);
  const strata = new Set((args.strata ?? 'A,B,C,D,E').split(','));
  const baseBudget = +(args.budget ?? 2000);

  const suite = buildBenchmarkSuite().filter(s => strata.has(s.strate));
  console.log(`\n=== Banc Heliski Planner (${suite.length} instances · solver=${solverMode} · budget=${baseBudget}ms · seeds=${seeds}) ===\n`);
  console.log('ID | Strate | Instance                              | Feas   | Med Cost  | Min Cost  | Spread | Time(ms) | MC%');
  console.log('---|--------|---------------------------------------|--------|-----------|-----------|--------|----------|----');

  for (const sc of suite) {
    const built = sc.make();
    const { inst, init } = built;
    const budget = sc.ops ? Math.round(baseBudget * 0.5) : baseBudget;
    const costs = [];
    let feas = 0, mcSum = 0, mcN = 0, msSum = 0;

    for (let s = 1; s <= seeds; s++) {
      const t0 = performance.now();
      let lifts, d, ok;
      if (sc.ops) {
        const res = solveOps(solverMode, inst, { timeMs: budget, seed: s, nW: 1, ...(init ? { init } : {}) });
        d = evaluatePlan(inst, res.sol, true);
        lifts = d.lifts;
      } else {
        const { best } = await solveInline(solverMode, inst, { seconds: budget / 1000, effort: budget >= 8000 ? 'max' : budget >= 4000 ? 'medium' : 'fast', seedOffset: s - 1 });
        lifts = best.lifts;
        d = { cost: best.cost, f: best.f, feasible: best.feasible };
      }
      msSum += performance.now() - t0;
      const sch = buildSchedule(inst, lifts);
      const checks = validateSchedule(inst, sch);
      ok = d.feasible && checks.every(c => c.ok);
      if (ok) {
        feas++;
        costs.push(sch.cost);
        if (s === 1 && !sc.ops && (sc.id === 'A1' || sc.id === 'A2' || sc.id === 'B1')) {
          mcSum += monteCarloRobustness(inst, lifts, 40, 4242);
          mcN++;
        }
      }
    }
    costs.sort((a, b) => a - b);
    const med = costs.length ? costs[Math.floor(costs.length / 2)].toFixed(0) : 'INF';
    const min = costs.length ? costs[0].toFixed(0) : 'INF';
    const spr = costs.length > 1 ? (costs[costs.length - 1] - costs[0]).toFixed(0) : '-';
    const mc = mcN ? `${Math.round(100 * mcSum / mcN)}%` : '-';
    console.log(`${sc.id.padEnd(2)} | ${sc.strate.padEnd(6)} | ${sc.name.padEnd(37)} | ${`${feas}/${seeds}`.padEnd(6)} | ${String(med).padStart(9)} | ${String(min).padStart(9)} | ${String(spr).padStart(6)} | ${String(Math.round(msSum / seeds)).padStart(8)} | ${mc}`);
  }
}

if (import.meta.url === `file://${process.argv[1]}`) main();
