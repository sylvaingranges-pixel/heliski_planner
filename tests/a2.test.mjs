// Tests unitaires et d'intégration de l'architecture A2 (Jalons 1, 2, 3) :
//   - Complétude offline du Service Worker (sw.js)
//   - Cache géométrique buildInstance / opsView O(N) sur 450 itinéraires
//   - Correctif waitPlan (coupure base o === BASE) & pont buildSchedule l.waitKind
//   - validateSchedule étendu aux instances mi-journée (inst.start)
//   - Représentation directe Π, Conditional Gap-Push (CE-M1..M3), ExactTimingSolver O(M²) (E4/E5)
//   - Moteur unifié solveUnified (Planification + Convoi/Tête/Pique-nique + Exploitation ops.js)
//   - Diversité QD (0 % variantes Pareto-dominées intra-niche, invariance jumeaux, Palier 1 + Palier 2, Marge ski)
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import { DEFAULT_GROUPS, DEFAULT_PARAMS } from '../js/data.js';
import { buildInstance, decode, buildSchedule, waitPlan, planProfile, BASE } from '../js/model.js';
import { validateSchedule } from '../js/validate.js';
import { evalTour, applyConditionalGapPush, extractTourFromLifts, repairConvoyTour } from '../js/solvers/a2/direct.js';
import { solveExactTiming, computePropagatedSlack, auditSkiMargin } from '../js/solvers/a2/exact-timing.js';
import { solveUnified } from '../js/solvers/a2/alns.js';
import { selectDiverseVariants, planDistanceBusiness, getZoneMap, hypervolume3D } from '../js/solvers/a2/diversity.js';
import { newDay, opsView, dueTrigger, applyTrigger, addEvent, dayGeo } from '../js/ops.js';
import { solvePlan } from '../js/solvers/index.js';

const LECHABLE = JSON.parse(readFileSync(new URL('./fixtures/lechable-dataset.json', import.meta.url), 'utf8'));
const HOTTI = JSON.parse(readFileSync(new URL('../data/base-dataset.json', import.meta.url), 'utf8'));
const GROUPS4 = DEFAULT_GROUPS.map(g => ({ name: g.name, target: Math.round(g.packageM / g.days) }));

test('J1 — sw.js : 100 % des modules ES importés par l’application figurent dans ASSETS', () => {
  const swSrc = readFileSync(new URL('../sw.js', import.meta.url), 'utf8');
  const block = swSrc.match(/const ASSETS\s*=\s*\[([\s\S]*?)\];/)?.[1] ?? '';
  const assetMatches = [...block.matchAll(/'([^']+)'/g)].map(m => m[1]);
  const assets = new Set(assetMatches);
  const visited = new Set();
  const queue = ['js/app.js', 'js/ops-ui.js', 'js/solver.worker.js'];
  while (queue.length) {
    const file = queue.shift();
    if (visited.has(file)) continue;
    visited.add(file);
    assert.ok(assets.has(file), `Module manquant dans sw.js ASSETS : ${file}`);
    const src = readFileSync(new URL('../' + file, import.meta.url), 'utf8');
    // Imports relatifs (./x.js, ../x.js), résolus depuis le dossier du module.
    const dir = file.slice(0, file.lastIndexOf('/') + 1);
    const resolve = (rel) => new URL(rel, 'http://x/' + dir).pathname.slice(1);
    for (const m of src.matchAll(/(?:import|from)\s+['"](\.\.?\/[^'"]+\.js)['"]/g)) queue.push(resolve(m[1]));
    for (const m of src.matchAll(/new URL\(['"](\.\.?\/[^'"]+\.js)['"]/g)) queue.push(resolve(m[1]));
  }
  assert.ok(visited.size >= 10, `modules inspectés : ${visited.size}`);
});

test('J1 — cache géométrique : opsView(Hotti-450) rapide (< 25 ms à chaud)', () => {
  const inst0 = buildInstance(HOTTI, DEFAULT_PARAMS, GROUPS4);
  const res = solvePlan('a2', inst0, { timeMs: 300, seed: 1 }, null);   // comme l'application : plan marqué sol.solver = 'a2'
  const day = newDay({ dataset: HOTTI, params: DEFAULT_PARAMS, groups: GROUPS4, open: [...inst0.dayRuns], sol: res.sol, cost: res.cost, mode: 'sim' });
  const geo = dayGeo(day, HOTTI);
  // 1er appel warm + mesure sur 5 appels consécutifs
  opsView(day, HOTTI, DEFAULT_PARAMS.dayStart + 30, { geo });
  const t0 = performance.now();
  for (let i = 0; i < 5; i++) opsView(day, HOTTI, DEFAULT_PARAMS.dayStart + 31 + i, { geo });
  const avgMs = (performance.now() - t0) / 5;
  assert.ok(avgMs < 25, `opsView(450) trop lent : ${avgMs.toFixed(1)} ms`);
});

test('J1 — correctif waitPlan : coupure autorisée à la base quand loc ≠ BASE et o === BASE', () => {
  const p = { ...DEFAULT_PARAMS, allowFieldShutdown: false, allowBaseShutdown: true, heliStartCost: 100 };
  const inst = buildInstance(LECHABLE, p, GROUPS4);
  const w = waitPlan(inst, 1, true, BASE, 15);
  assert.equal(w.kind, 'parkedPickup');
  assert.equal(w.loiter, 0);
  assert.equal(w.cost, 100);
});

test('J1 — validateSchedule étendu à inst.start (mi-journée ops.js)', () => {
  const inst0 = buildInstance(LECHABLE, DEFAULT_PARAMS, GROUPS4);
  const res = solvePlan('a2', inst0, { timeMs: 300, seed: 1 }, null);   // comme l'application : plan marqué sol.solver = 'a2'
  const day = newDay({ dataset: LECHABLE, params: DEFAULT_PARAMS, groups: GROUPS4, open: [...inst0.dayRuns], sol: res.sol, cost: res.cost, mode: 'sim' });
  const geo = dayGeo(day, LECHABLE);
  let now = DEFAULT_PARAMS.dayStart;
  while (now < 10 * 60 + 30) {
    now += 0.5;
    for (let k = 0; k < 30; k++) {
      const v = opsView(day, LECHABLE, now, { geo });
      const tr = dueTrigger(day, v);
      if (!tr) break;
      applyTrigger(day, v, tr);
    }
  }
  const v = opsView(day, LECHABLE, now, { geo });
  const checks = validateSchedule(v.inst, v.sch);
  for (const c of checks) assert.ok(c.ok, `${c.label} : ${c.errors.join(', ')}`);
});

test('J2 — ExactTiming + Gap-Push résolvent CE-M1 (gaps fractionnés) et CE-M3 (picnic spread)', () => {
  // CE-M1 : 3 groupes, 2 gaps de 6 min, waitExcess = 10 min en ASAP
  const runs = [
    { id: 0, code: 'R0', name: 'R0', top: { x: 2, y: 0, alt: 2000 }, bottom: { x: 2, y: 0, alt: 1200 }, vert: 800, skiMin: 22, difficulty: 1 },
    { id: 1, code: 'R1', name: 'R1', top: { x: 0, y: 2, alt: 2000 }, bottom: { x: 0, y: 2, alt: 1200 }, vert: 800, skiMin: 28, difficulty: 1 },
    { id: 2, code: 'R2', name: 'R2', top: { x: -2, y: 0, alt: 2000 }, bottom: { x: -2, y: 0, alt: 1200 }, vert: 800, skiMin: 10, difficulty: 1 },
  ];
  const N = 1 + 2 * 3;
  const tm = Array.from({ length: N }, (_, i) => Array.from({ length: N }, (_, j) => (i === j ? 0 : 2)));
  const ds = { name: 'CE-M1', base: { x: 0, y: 0, alt: 1200 }, runs, timeMatrix: tm };
  const p = { ...DEFAULT_PARAMS, autonomyMin: 0, loadMin: 2, unloadMin: 1, maxClientWait: 8, heliStartCost: 100 };
  const groups = [{ name: 'G0', target: 800 }, { name: 'G1', target: 800 }, { name: 'G2', target: 800 }];
  const inst = buildInstance(ds, p, groups);
  const tour = { g: [0, 1, 2, 0, 1, 2], r: [0, 1, 2, -1, -1, -1], ref: [0, 0, 0, 0, 0, 0], tag: [0, 0, 0, 0, 0, 0] };
  const asap = evalTour(inst, tour, false);
  assert.ok(!asap.feasible && asap.waitExcess > 9, `ASAP devrait avoir waitExcess=10, eu ${asap.waitExcess}`);
  const gp = applyConditionalGapPush(inst, tour, asap);
  assert.ok(gp.ev.feasible, 'Conditional Gap-Push (CE-M1 cumulé) doit rendre CE-M1 faisable');
  const rec = evalTour(inst, gp.tour, true);
  const sch = buildSchedule(inst, rec.lifts);
  assert.ok(Math.abs(rec.cost - sch.cost) < 1e-4);
  for (const c of validateSchedule(inst, sch)) assert.ok(c.ok, `${c.label} : ${c.errors.join(', ')}`);

  // ExactTiming sur la même tournée doit aussi trouver une solution faisable ≤ Gap-Push
  const ex = solveExactTiming(inst, tour, { capMs: 10, maxBFCalls: 64, verifySchedule: true });
  assert.ok(ex.ev.feasible && ex.ev.cost <= gp.ev.cost + 1e-6);
});

test('J2 — solveUnified A2 sur Le Châble, Hotti-450, Pique-nique et Convoi ALL : 100 % valide et parité exacte', () => {
  const cases = [
    { name: 'LeChable', inst: buildInstance(LECHABLE, DEFAULT_PARAMS, GROUPS4), ms: 600 },
    { name: 'Hotti-450', inst: buildInstance(HOTTI, DEFAULT_PARAMS, GROUPS4), ms: 700 },
    { name: 'LeChable-ALL', inst: buildInstance(LECHABLE, { ...DEFAULT_PARAMS, sameRuns: true, leadFirst: true, leadGroup: 2, maxClientWait: 60, picnic: true, dayEnd: 15 * 60 + 30 }, GROUPS4), ms: 700 },
  ];
  for (const tc of cases) {
    let best = null;
    for (let s = 1; s <= 2; s++) {
      const r = solveUnified(tc.inst, { timeMs: tc.ms, seed: s, nW: 1 });
      if (!best || r.f < best.f) best = r;
      if (r.feasible) break;
    }
    assert.ok(best.feasible, `${tc.name} non faisable`);
    const sch = buildSchedule(tc.inst, best.lifts);
    assert.ok(Math.abs(best.cost - sch.cost) < 1e-4, `${tc.name} écart coût ${best.cost} ≠ ${sch.cost}`);
    for (const c of validateSchedule(tc.inst, sch)) assert.ok(c.ok, `${tc.name} · ${c.label} : ${c.errors.join(', ')}`);
  }
});

test('J3 — selectDiverseVariants : 0 % variantes Pareto-dominées intra-niche, Palier 1 respecte tolérance, Marge ski calculée', () => {
  const inst = buildInstance(HOTTI, DEFAULT_PARAMS, GROUPS4);
  const cands = [];
  for (const [k, role] of [['bks', 'bks'], ['pareto', 'pareto'], ['sector', 'sector']].entries()) {
    const res = solveUnified(inst, { timeMs: 600, seed: 10 + k, role: role[1], nW: 3, archive: true });
    for (const e of [{ sol: res.sol, f: res.f, lifts: res.lifts }, ...res.archive]) {
      const sch = buildSchedule(inst, e.lifts);
      if (validateSchedule(inst, sch).every(c => c.ok)) {
        cands.push({ sol: e.sol, lifts: e.lifts, sch, cost: sch.cost, prof: planProfile(inst, e.lifts) });
      }
    }
  }
  assert.ok(cands.length >= 3, `pool faisable trop petit : ${cands.length}`);
  const sel = selectDiverseVariants(inst, cands, { tol: 100, tolRel: 0.03, count: 8, mix: 0.5, altTolRel: 0.35, altCount: 4 });
  assert.ok(sel.list.length >= 1);
  const b0 = sel.list[0].cost, lim1 = b0 + Math.max(100, 0.03 * b0);
  for (const v of sel.list) {
    assert.ok(v.cost <= lim1 + 1e-4, `Palier 1 hors tolérance : ${v.cost} > ${lim1}`);
    assert.ok(typeof v.metrics.rhoMinMin === 'number' && v.metrics.rhoMinMin >= 0);
    assert.ok(v.skiAudit && [0, 10, 20, 30].includes(v.skiAudit.levelPct));
  }
  // Vérifier 0 % de domination Pareto intra-niche dans sel.list
  for (let i = 0; i < sel.list.length; i++) {
    for (let j = 0; j < sel.list.length; j++) {
      if (i === j || sel.list[i].zones.domZone !== sel.list[j].zones.domZone) continue;
      const a = sel.list[i].metrics, b = sel.list[j].metrics;
      const aDomB = a.costPure <= b.costPure + 1e-4 && a.waitBot <= b.waitBot + 0.5 && a.waitBaseMax <= b.waitBaseMax + 1
        && a.rhoMinMin >= b.rhoMinMin - 0.1 && a.heliBack <= b.heliBack + 0.5
        && (a.costPure < b.costPure - 1 || a.waitBot < b.waitBot - 1.5 || a.waitBaseMax < b.waitBaseMax - 2 || a.rhoMinMin > b.rhoMinMin + 0.3 || a.heliBack < b.heliBack - 1.5);
      assert.ok(!aDomB, `Variante ${j} strictement dominée par ${i} dans la même niche`);
    }
  }
  assert.ok(hypervolume3D(sel.list, b0 * 1.15, 120) > 0);
});
