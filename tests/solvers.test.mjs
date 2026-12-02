// Contrat commun des solveurs (js/solvers/README.md) : chaque solveur du registre est lancé comme dans l'application
// (même contexte, tâches dans le processus) sur l'ancien jeu de Le Châble, et son meilleur planning doit passer le
// vérificateur indépendant. Un nouveau solveur ajouté au registre est testé automatiquement.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DEFAULT_GROUPS, DEFAULT_PARAMS } from '../js/data.js';
import { buildInstance, buildSchedule } from '../js/model.js';
import { validateSchedule } from '../js/validate.js';
import { SOLVERS, DEFAULT_SOLVER, OPS_SOLVER, solverInfo } from '../js/solvers/index.js';
import { runSolver } from '../js/solvers/runtime.js';

const ds = JSON.parse(readFileSync(new URL('./fixtures/lechable-dataset.json', import.meta.url)));
const groups = DEFAULT_GROUPS.map(g => ({ ...g, target: Math.round(g.packageM / g.days) }));

test('registre : identifiants uniques, solveurs par défaut et de l’exploitation présents', () => {
  assert.equal(new Set(SOLVERS.map(s => s.id)).size, SOLVERS.length);
  assert.ok(solverInfo(DEFAULT_SOLVER) && solverInfo(OPS_SOLVER));
  for (const s of SOLVERS) assert.ok(s.label && typeof s.load === 'function', s.id);
});

for (const s of SOLVERS) {
  test(`solveur « ${s.id} » : contrat (meta, run, work) et planning faisable`, async () => {
    const m = await s.load();
    assert.equal(m.meta?.id, s.id);
    assert.equal(typeof m.run, 'function');
    assert.equal(typeof m.work, 'function');
    const problem = { dataset: ds, params: { ...DEFAULT_PARAMS }, groups, available: null };
    let progressed = false;
    const res = await runSolver(s.id, problem, { seconds: 1, effort: 'fast', archive: { tol: 100, tolRel: 0.03 }, onProgress: () => { progressed = true; } });
    assert.ok(res.best?.sol && Array.isArray(res.best.lifts) && res.best.lifts.length, 'meilleur planning');
    assert.equal(res.best.sol.seq.length, groups.length);
    assert.ok(Array.isArray(res.plans));
    assert.ok(progressed, 'progression signalée');
    const inst = buildInstance(ds, DEFAULT_PARAMS, groups);
    const checks = validateSchedule(inst, buildSchedule(inst, res.best.lifts));
    for (const c of checks) assert.ok(c.ok, `${c.label} : ${c.errors.join(', ')}`);
  });
}
