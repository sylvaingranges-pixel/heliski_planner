// Contraintes entre groupes : mêmes itinéraires les uns après les autres, groupe de tête, pique-nique commun.
// node --test tests/
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DEFAULT_GROUPS, DEFAULT_PARAMS } from '../js/data.js';
import { buildInstance, decode, buildSchedule } from '../js/model.js';
import { solveSA, mutate, polish } from '../js/solvers/sa/solver.js';
import { initialSolution, shapeSol } from '../js/plan.js';
import { mulberry32 } from '../js/data.js';
import { validateSchedule } from '../js/validate.js';
import { newDay, opsView, dueTrigger, applyTrigger, deriveState, dayGeo, planAlerts } from '../js/ops.js';

const ds = JSON.parse(readFileSync(new URL('./fixtures/lechable-dataset.json', import.meta.url)));
const groups = DEFAULT_GROUPS.map(g => ({ name: g.name, target: Math.round(g.packageM / g.days) }));
// 4 groupes qui se suivent avec un seul hélico : un tour de 4 rotations (~70 min) contre ~25 min de ski, chaque groupe
// attend ~40 min au fond — l'attente max au fond par défaut (20 min) est intenable. « Une descente = un seul groupe à la
// fois » reste coché (défaut) : sans effet entre groupes qui se suivent ni sur l'itinéraire du pique-nique.
const CONVOY = { ...DEFAULT_PARAMS, sameRuns: true, leadFirst: true, leadGroup: 2, maxClientWait: 60 };
const ALL = { ...CONVOY, picnic: true, dayEnd: 15 * 60 + 30 };

const isPrefix = (a, b) => a.every((r, i) => b[i] === r);
const skiRuns = (sch) => sch.groupSeg.map(s => s.filter(x => x.type === 'ski').map(x => x.run));

function solve(params, seed = 1, iterations = 20000) {
  const inst = buildInstance(ds, params, groups);
  const res = solveSA(inst, { seed, iterations, restarts: 2 });
  const d = decode(inst, res.sol, true), sch = buildSchedule(inst, d.lifts);
  return { inst, res, d, sch, checks: validateSchedule(inst, sch) };
}

test('mêmes itinéraires : séquences = début d’une même liste, conservé par tous les mouvements du recuit', () => {
  for (const params of [{ ...CONVOY, leadFirst: false }, CONVOY, ALL]) {
    const inst = buildInstance(ds, params, groups), rnd = mulberry32(5);
    let s = initialSolution(inst, rnd);
    for (let i = 0; i < 4000; i++) {
      s = mutate(inst, s, rnd);
      const ref = s.seq.reduce((a, b) => (b.length > a.length ? b : a));
      for (const q of s.seq) assert.ok(isPrefix(q, ref) && isPrefix(q, s.common), `séquence ${q} ∉ liste ${s.common}`);
      if (params.leadFirst) assert.deepEqual(s.seq[params.leadGroup], s.common, 'le groupe de tête skie toute la liste');
      if (params.picnic) for (const q of s.seq) assert.ok(q.includes(s.pkRun), 'pique-nique dans chaque séquence');
    }
    const p = polish(inst, s, 1);
    for (const q of p.seq) assert.ok(isPrefix(q, p.common));
  }
});

test('mêmes itinéraires + groupe de tête : planning valide, vérifié indépendamment', () => {
  const { d, sch, checks, inst } = solve(CONVOY);
  for (const c of checks) assert.ok(c.ok, `${c.label} : ${c.errors.join(', ')}`);
  assert.ok(!checks.some(c => /un groupe à la fois/.test(c.label)), 'exclusivité sans effet quand les groupes se suivent');
  assert.ok(d.feasible && !d.leadViol);
  assert.ok(Math.abs(d.cost - sch.cost) < 1e-6);
  const runs = skiRuns(sch), longest = runs.reduce((a, b) => (b.length > a.length ? b : a));
  for (const q of runs) assert.ok(isPrefix(q, longest));
  // Le groupe de tête est déposé le premier au sommet de chaque itinéraire.
  for (const r of longest) {
    const firsts = sch.groupSeg.map((s, g) => ({ g, t: s.find(x => x.type === 'ski' && x.run === r)?.t0 ?? Infinity }));
    assert.equal(firsts.reduce((a, b) => (b.t < a.t ? b : a)).g, CONVOY.leadGroup, inst.dataset.runs[r].code);
  }
  // Le vérificateur détecte une séquence qui sort de la liste commune.
  const bad = structuredClone(d.lifts.filter(l => l.group >= 0));
  const l = bad.find(x => x.group !== CONVOY.leadGroup && x.to !== 0);
  const other = inst.dayRuns.find(r => !longest.includes(r));
  l.to = 1 + other; l.run = other;
  assert.ok(validateSchedule(inst, buildSchedule(inst, bad)).some(c => !c.ok && /mêmes itinéraires/.test(c.label)));
});

test('groupe de tête : décodeur — un autre groupe n’est jamais déposé avant lui sur un itinéraire', () => {
  const inst = buildInstance(ds, CONVOY, groups);
  // Liste commune quelconque, priorité forte aux autres groupes : le groupe de tête passe quand même en premier.
  const sol = shapeSol(inst, { seq: groups.map(() => []), common: [...inst.dayRuns.slice(0, 4)], prio: [-60, -60, 60, -60], lambda: 1, urgency: 1, fuelGain: 10 });
  const d = decode(inst, sol, true);
  assert.equal(d.leadViol, 0);
  const first = new Map();
  for (const l of [...d.lifts].sort((a, b) => a.start - b.start)) if (l.run >= 0 && !first.has(l.run)) first.set(l.run, l.group);
  for (const g of first.values()) assert.equal(g, CONVOY.leadGroup);
});

test('pique-nique : tous au fond du même itinéraire, dans la fenêtre, durée tenue, puis départs échelonnés', () => {
  const params = { ...DEFAULT_PARAMS, picnic: true };                 // exclusivité des descentes cochée (défaut)
  let best = null;
  for (const seed of [1, 2, 3]) {
    const r = solve(params, seed);
    if (!best || r.d.f < best.d.f) best = r;
    if (r.d.feasible) break;
  }
  const { d, sch, checks } = best;
  for (const c of checks) assert.ok(c.ok, `${c.label} : ${c.errors.join(', ')}`);
  assert.ok(d.feasible);
  const pk = d.picnic, P = params;
  // Les groupes se suivent sur l'itinéraire du pique-nique, à quelques minutes (une rotation d'hélico) d'écart.
  const lands = sch.groupSeg.map(s => s.find(x => x.type === 'ski' && x.run === pk.run)).map(x => x.t0).sort((a, b) => a - b);
  assert.ok(lands.some((t, i) => i > 0 && t < lands[i - 1] + best.inst.ski[pk.run]), 'groupes qui se suivent sur la descente');
  for (let i = 1; i < lands.length; i++) assert.ok(lands[i] - lands[i - 1] >= P.loadMin + P.unloadMin - 1e-6);
  assert.ok(pk && pk.start <= P.picnicTime + P.picnicTol + 1e-6 && pk.first >= P.picnicTime - P.picnicTol - 1e-6);
  assert.ok(Math.abs(pk.end - pk.start - P.picnicMin) < 1e-6);
  sch.groupSeg.forEach((segs, g) => {
    const p = segs.filter(x => x.type === 'picnic');
    assert.equal(p.length, 1, `groupe ${g}`);
    assert.equal(p[0].from, pk.node);
    assert.ok(Math.abs(p[0].t1 - pk.end) < 1e-6);
    // Personne n'est repris avant la fin du pique-nique.
    const next = segs[segs.indexOf(p[0]) + 1];
    assert.ok(next.t0 >= pk.end - 1e-6);
  });
  // Pique-nique trop tard : pénalisé, signalé par le vérificateur.
  const late = { ...params, picnicTime: 9 * 60 + 30, picnicTol: 0 };
  const inst2 = buildInstance(ds, late, groups);
  const d2 = decode(inst2, best.res.sol, true);
  assert.ok(!d2.feasible && d2.pkLate > 0);
});

test('tout ensemble : mêmes itinéraires, groupe de tête, pique-nique — planning valide', () => {
  let best = null;
  for (const seed of [1, 2, 3]) {
    const r = solve(ALL, seed, 30000);
    if (!best || r.d.f < best.d.f) best = r;
    if (r.d.feasible) break;
  }
  const { d, checks } = best;
  for (const c of checks) assert.ok(c.ok, `${c.label} : ${c.errors.join(', ')}`);
  assert.ok(d.feasible);
});

test('exploitation : journée suivie pas à pas avec les trois contraintes, conservées à chaque recalcul', () => {
  const inst = buildInstance(ds, ALL, groups);
  const res = solveSA(inst, { seed: 1, iterations: 30000, restarts: 2 });
  const d0 = decode(inst, res.sol, true);
  const day = newDay({ dataset: ds, params: ALL, groups, open: [...inst.dayRuns], sol: res.sol, cost: d0.cost, mode: 'sim' });
  // Au départ : exactement le plan de la planification.
  const v0 = opsView(day, ds, ALL.dayStart);
  assert.ok(Math.abs(v0.d.cost - d0.cost) < 1e-6 && Math.abs(v0.d.f - d0.f) < 1e-6, `${v0.d.f} ≠ ${d0.f}`);
  let now = ALL.dayStart, n = 0;
  while (now < 17 * 60) {
    now += 0.5;
    for (let k = 0; k < 50; k++) {
      const v = opsView(day, ds, now);
      assert.ok(Math.abs(v.sch.cost - v.d.cost) < 1e-6);
      for (let g = 0; g < groups.length; g++) {
        const sg = v.inst.start.groups[g];
        if (!sg.done && !sg.noMore) assert.ok(isPrefix(v.plan.seq[g], [...(sg.backlog ?? []), ...v.plan.common].filter(r => !sg.skied[r])), `plan ${g}`);
      }
      const tr = dueTrigger(day, v);
      if (!tr) break;
      applyTrigger(day, v, tr); n++;
      const v2 = opsView(day, ds, now);
      if (!v2.inst.active.length) continue;
      const r = solveSA(v2.inst, { seed: n, iterations: 1500, restarts: 1, init: v2.plan });
      if (decode(v2.inst, r.sol).f < v2.d.f - 1e-6) day.plan = r.sol;
    }
  }
  const st = deriveState(day, dayGeo(day, ds), now);
  const skied = st.groups.map(g => g.skied), longest = skied.reduce((a, b) => (b.length > a.length ? b : a));
  st.groups.forEach((g, i) => {
    assert.equal(g.status, 'done');
    assert.ok(g.vert >= groups[i].target, `${groups[i].name} : ${g.vert}`);
    assert.ok(isPrefix(g.skied, longest), `${groups[i].name} : ${g.skied} / ${longest}`);
  });
  // Groupe de tête : première dépose sur chaque itinéraire.
  const first = new Map();
  for (const e of day.events) if (e.type === 'drop' && !first.has(e.run)) first.set(e.run, e.group);
  for (const g of first.values()) assert.equal(g, ALL.leadGroup);
  // Pique-nique : tous les groupes déposés sur le même itinéraire, aucun repris avant que tous soient arrivés + durée.
  const pkRun = day.plan.pkRun, geo = dayGeo(day, ds);
  const arr = [], picks = [];
  st.groups.forEach((g, i) => {
    const drop = day.events.find(e => e.type === 'drop' && e.group === i && e.run === pkRun);
    assert.ok(drop, `${groups[i].name} au pique-nique`);
    arr.push(drop.t + ALL.unloadMin + geo.ski[pkRun]);
    picks.push(day.events.find(e => e.type === 'pickup' && e.group === i && e.t > drop.t).t);
  });
  const last = Math.max(...arr);
  for (const t of picks) assert.ok(t >= last + ALL.picnicMin - 1e-6, `reprise ${t} < ${last + ALL.picnicMin}`);
  assert.ok(planAlerts(day, opsView(day, ds, now)).length === 0);
});
