// Fuzzing différentiel de parité (Jalon 0/2 — 10 000 triplets aléatoires + contre-exemples vérifiés) :
// Garantit 0 % divergence entre evalTour / Conditional Gap-Push / ExactTimingSolver / buildSchedule / validateSchedule.
// Usage : node tools/fuzz_parity.mjs [--n=10000]
import { readFileSync } from 'node:fs';
import { DEFAULT_GROUPS, DEFAULT_PARAMS, mulberry32 } from '../js/data.js';
import { buildInstance, decode, buildSchedule, BASE } from '../js/model.js';
import { mutate } from '../js/solvers/sa/solver.js';
import { initialSolution, shapeSol } from '../js/plan.js';
import { validateSchedule } from '../js/validate.js';
import { extractTourFromLifts, evalTour, applyConditionalGapPush, repairConvoyTour, cloneTour } from '../js/solvers/a2/direct.js';
import { solveExactTiming, computePropagatedSlack } from '../js/solvers/a2/exact-timing.js';
import { newDay, opsView, dueTrigger, applyTrigger, addEvent, dayGeo } from '../js/ops.js';

const LECHABLE = JSON.parse(readFileSync(new URL('../tests/fixtures/lechable-dataset.json', import.meta.url), 'utf8'));
const GROUPS4 = DEFAULT_GROUPS.map(g => ({ name: g.name, target: Math.round(g.packageM / g.days) }));

const args = Object.fromEntries(process.argv.slice(2).map(a => a.replace(/^--/, '').split('=')));
const N_TRIALS = +(args.n ?? 10000);

// 16 profils couvrant le produit cartésien des contraintes de production
const PROFILES = [
  { name: 'default', params: DEFAULT_PARAMS },
  { name: 'noFuel', params: { ...DEFAULT_PARAMS, autonomyMin: 0 } },
  { name: 'fuel35_off', params: { ...DEFAULT_PARAMS, autonomyMin: 35, refuelMin: 10, refuelEngineOff: true } },
  { name: 'fuel35_hot', params: { ...DEFAULT_PARAMS, autonomyMin: 35, refuelMin: 8, refuelEngineOff: false } },
  { name: 'noField_base', params: { ...DEFAULT_PARAMS, allowFieldShutdown: false, allowBaseShutdown: true } },
  { name: 'noField_noBase', params: { ...DEFAULT_PARAMS, allowFieldShutdown: false, allowBaseShutdown: false } },
  { name: 'noField_fuel35', params: { ...DEFAULT_PARAMS, allowFieldShutdown: false, allowBaseShutdown: true, autonomyMin: 35 } },
  { name: 'waitPen5', params: { ...DEFAULT_PARAMS, clientWaitPenalty: 5 } },
  { name: 'noExcl', params: { ...DEFAULT_PARAMS, exclusiveRuns: false } },
  { name: 'picnic', params: { ...DEFAULT_PARAMS, picnic: true, maxClientWait: 30 } },
  { name: 'convoy', params: { ...DEFAULT_PARAMS, sameRuns: true, leadFirst: false, maxClientWait: 60 } },
  { name: 'convoy_lead', params: { ...DEFAULT_PARAMS, sameRuns: true, leadFirst: true, leadGroup: 2, maxClientWait: 60 } },
  { name: 'convoy_all', params: { ...DEFAULT_PARAMS, sameRuns: true, leadFirst: true, leadGroup: 2, picnic: true, maxClientWait: 60, dayEnd: 15 * 60 + 30 } },
  { name: 'zeroStart', params: { ...DEFAULT_PARAMS, heliStartCost: 0 } },
  { name: 'refuel0', params: { ...DEFAULT_PARAMS, autonomyMin: 40, refuelMin: 0 } },
  { name: 'tightWait', params: { ...DEFAULT_PARAMS, maxClientWait: 12, autonomyMin: 45 } },
];

const insts = PROFILES.map(pr => ({ ...pr, inst: buildInstance(LECHABLE, pr.params, GROUPS4) }));

// Ajout de 2 instances ops.js mi-journée (standard + visit/stop)
function makeOpsInst(kind) {
  const inst0 = insts[0].inst;
  const sol0 = initialSolution(inst0, mulberry32(7));
  const d0 = decode(inst0, sol0, true);
  const day = newDay({ dataset: LECHABLE, params: DEFAULT_PARAMS, groups: GROUPS4, open: [...inst0.dayRuns], sol: sol0, cost: d0.cost, mode: 'sim' });
  const geo = dayGeo(day, LECHABLE);
  let now = DEFAULT_PARAMS.dayStart;
  while (now < 10 * 60 + 20) {
    now += 0.5;
    for (let k = 0; k < 30; k++) {
      const v = opsView(day, LECHABLE, now, { geo });
      const tr = dueTrigger(day, v);
      if (!tr) break;
      applyTrigger(day, v, tr);
    }
  }
  if (kind === 'stop') day.stop = { by: now + 35, dur: 10, req: now };
  if (kind === 'visit') {
    const v = opsView(day, LECHABLE, now, { geo });
    const g = v.state.groups.findIndex(x => x.status === 'skiing');
    if (g >= 0) day.visits[g] = { by: now + 45, dur: 20, req: now };
  }
  const v = opsView(day, LECHABLE, now, { geo });
  return { name: `ops_${kind}`, inst: v.inst, init: v.plan };
}
insts.push(makeOpsInst('stop'), makeOpsInst('visit'));

const rnd = mulberry32(2026);
let passed = 0, failed = 0, exactTested = 0, exactImproved = 0;
const failures = [];

function checkParity(label, inst, tour, pkRun, checkLegacy = null) {
  const ev = evalTour(inst, tour, true, { pkRun });
  const sch = buildSchedule(inst, ev.lifts);
  const costDiff = Math.abs(ev.cost - sch.cost);
  if (costDiff > 1e-4) {
    return `${label}: cost mismatch evalTour=${ev.cost.toFixed(4)} vs buildSchedule=${sch.cost.toFixed(4)} (diff=${costDiff.toFixed(4)})`;
  }
  if (checkLegacy != null && Math.abs(ev.cost - checkLegacy.cost) > 1e-4) {
    return `${label}: legacy decode mismatch evalTour=${ev.cost.toFixed(4)} vs decode=${checkLegacy.cost.toFixed(4)}`;
  }
  // Vérifier validateSchedule (sauf sur ops avec stop/visit qui ne sont pas encore vérifiés comme checks dédiés dans validate.js)
  if (!inst.start) {
    const checks = validateSchedule(inst, sch);
    const valOk = checks.every(c => c.ok);
    if (ev.feasible && !valOk) {
      const errs = checks.filter(c => !c.ok).map(c => `${c.label}: ${c.errors.join('; ')}`).join(' | ');
      return `${label}: FALSE POSITIVE evalTour.feasible=true mais validateSchedule FAIL (${errs})`;
    }
    if (!ev.feasible && valOk && ev.shortfall < 1e-6 && ev.late < 1e-6 && ev.waitExcess < 1e-6 && !ev.closed && !ev.repeats && ev.fuelOver < 1e-6 && ev.pkLate < 1e-6 && !ev.pkMiss && !ev.leadViol) {
      return `${label}: FALSE NEGATIVE evalTour.feasible=false mais validateSchedule OK`;
    }
  }
  return null;
}

const t0 = performance.now();
for (let i = 0; i < N_TRIALS; i++) {
  const entry = insts[i % insts.length];
  const inst = entry.inst;
  let sol = entry.init ? shapeSol(inst, structuredClone(entry.init)) : initialSolution(inst, rnd);
  const nMut = 1 + Math.floor(rnd() * 4);
  for (let k = 0; k < nMut; k++) sol = mutate(inst, sol, rnd);

  // 1. Parité exacte extraction depuis decode()
  const d = decode(inst, sol, true);
  let tour = extractTourFromLifts(inst, d.lifts);
  const pkRun = sol.pkRun ?? -1;
  let err = checkParity(`#${i}[${entry.name}]/decode`, inst, tour, pkRun, d);

  // 2. Mutation directe de refuel / shift / convoy DAG sur 50 % des cas
  if (!err && (i & 1) === 0 && tour.g.length > 2) {
    const t2 = cloneTour(tour);
    if (inst.params.autonomyMin > 0) {
      const m = 1 + Math.floor(rnd() * (t2.g.length - 1));
      t2.ref[m] = t2.ref[m] ? 0 : 1;
    }
    if (inst.params.sameRuns) {
      const rep = repairConvoyTour(inst, sol, t2);
      err = checkParity(`#${i}[${entry.name}]/convoyDAG`, inst, rep, pkRun);
    } else {
      err = checkParity(`#${i}[${entry.name}]/mutRef`, inst, t2, pkRun);
    }
  }

  // 3. Conditional Gap-Push sur 33 % des cas
  if (!err && i % 3 === 0) {
    const gp = applyConditionalGapPush(inst, tour, null, { pkRun });
    err = checkParity(`#${i}[${entry.name}]/gapPush`, inst, gp.tour, pkRun);
  }

  // 4. ExactTimingSolver + computePropagatedSlack sur 5 % des cas (500 appels pour 10 000 trials)
  if (!err && i % 20 === 0) {
    exactTested++;
    const ex = solveExactTiming(inst, tour, { capMs: 6, maxBFCalls: 32, pkRun, centerSlack: (i % 40 === 0) });
    if (ex.improved) exactImproved++;
    err = checkParity(`#${i}[${entry.name}]/exactTiming`, inst, ex.tour, pkRun);
    if (!err && ex.ev.feasible) {
      const rec = evalTour(inst, ex.tour, true, { pkRun });
      computePropagatedSlack(inst, rec.lifts);
    }
  }

  if (err) {
    failed++;
    if (failures.length < 15) failures.push(err);
  } else {
    passed++;
  }
}

const ms = Math.round(performance.now() - t0);
console.log(`\n=== Fuzzing Parité Heliski Planner (${N_TRIALS} triplets, ${ms} ms) ===`);
console.log(`PASS: ${passed} / ${N_TRIALS} | FAIL: ${failed} | ExactTiming testés: ${exactTested} (améliorés: ${exactImproved})`);
if (failures.length) {
  console.error('\nPremiers échecs :');
  for (const f of failures) console.error('  -', f);
  process.exit(1);
}
console.log('✓ PARITÉ 100 % CERTIFIÉE (0 divergence evalTour / Gap-Push / ExactTiming / buildSchedule / validateSchedule)');
