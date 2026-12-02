// Registre des solveurs (js/solvers/index.js) : séparation du cœur et des solveurs, contrat de chaque solveur enregistré.
// Un nouveau solveur ajouté au registre est vérifié ici sans rien écrire de plus.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DEFAULT_GROUPS, DEFAULT_PARAMS } from '../js/data.js';
import { buildInstance, buildSchedule } from '../js/model.js';
import { validateSchedule } from '../js/validate.js';
import { newDay, opsView, dueTrigger, applyTrigger, dayGeo, planCopy } from '../js/ops.js';
import { SOLVERS, DEFAULT_SOLVER, solvePlan, solveOps, solveInline, evaluatePlan, stripPlan, selectPlanVariants } from '../js/solvers/index.js';
import { planProfile } from '../js/model.js';

const ds = JSON.parse(readFileSync(new URL('./fixtures/lechable-dataset.json', import.meta.url), 'utf8'));
const groups = DEFAULT_GROUPS.map(g => ({ name: g.name, target: Math.round(g.packageM / g.days) }));
const js = new URL('../js/', import.meta.url);
const imports = (src) => [...src.matchAll(/(?:import|from)\s*\(?\s*['"]([^'"]+)['"]/g)].map(m => m[1]);

test('séparation : le cœur ne connaît aucun solveur, un solveur n’importe pas un autre solveur', () => {
  for (const f of readdirSync(js).filter(f => f.endsWith('.js'))) {
    for (const p of imports(readFileSync(new URL(f, js), 'utf8'))) {
      assert.ok(!/\/solvers\/(?!index\.js$)/.test(p), `js/${f} importe ${p} : passer par js/solvers/index.js`);
    }
  }
  const dirs = readdirSync(new URL('solvers/', js), { withFileTypes: true }).filter(d => d.isDirectory()).map(d => d.name);
  for (const d of dirs) {
    for (const f of readdirSync(new URL(`solvers/${d}/`, js)).filter(f => f.endsWith('.js'))) {
      for (const p of imports(readFileSync(new URL(`solvers/${d}/${f}`, js), 'utf8'))) {
        assert.ok(!/^\.\.\/(?!\.\.\/)/.test(p), `js/solvers/${d}/${f} importe ${p} : un solveur n’importe que le cœur (../../) ou ses propres fichiers`);
      }
    }
  }
  assert.ok(SOLVERS.some(s => s.id === DEFAULT_SOLVER), 'solveur par défaut enregistré');
  assert.equal(new Set(SOLVERS.map(s => s.id)).size, SOLVERS.length, 'identifiants uniques');
});

for (const s of SOLVERS) {
  test(`contrat du solveur « ${s.id} » : planification, orchestration, exploitation, plannings`, async () => {
    for (const k of ['id', 'label', 'short', 'tip']) assert.equal(typeof s[k], 'string', k);
    assert.equal(typeof s.plan, 'function', 'plan');
    assert.equal(typeof s.run, 'function', 'run');
    const inst = buildInstance(ds, DEFAULT_PARAMS, groups);

    // Un job (worker) : planning faisable, vérifié, marqué du solveur.
    const r = solvePlan(s.id, inst, { timeMs: 400, seed: 1 }, null);
    assert.equal(r.sol.solver, s.id);
    assert.ok(r.feasible, 'planning faisable');
    const sch = buildSchedule(inst, r.lifts);
    assert.ok(validateSchedule(inst, sch).every(c => c.ok), 'vérificateur indépendant');
    assert.ok(Math.abs(evaluatePlan(inst, r.sol).cost - r.cost) < 1, 'evaluatePlan retrouve le coût');

    // Orchestration complète (comme l'application, un cœur) : durée tenue.
    const { best, elapsedMs } = await solveInline(s.id, inst, { seconds: 1 });
    assert.ok(best.feasible, 'orchestration : faisable');
    assert.ok(elapsedMs < 1600, `durée ${elapsedMs.toFixed(0)} ms`);

    // Variantes : la meilleure en tête, toutes dans la liste fournie.
    const pool = [{ sol: best.sol, lifts: best.lifts }].map(c => {
      const sc = buildSchedule(inst, c.lifts);
      return { ...c, sch: sc, checks: validateSchedule(inst, sc), cost: sc.cost, prof: planProfile(inst, c.lifts) };
    });
    const v = selectPlanVariants(s.id, inst, pool, { tolPct: 3, tolChf: 100, count: 8, mix: 50 });
    assert.equal(v.list.length, 1);

    // Exploitation : journée simulée jusqu'à 10 h 30, puis ré-optimisation de la suite.
    const day = newDay({ dataset: ds, params: DEFAULT_PARAMS, groups, open: [...inst.dayRuns], sol: planCopy(r.sol), cost: r.cost, mode: 'sim' });
    const geo = dayGeo(day, ds);
    let now = DEFAULT_PARAMS.dayStart;
    while (now < 10 * 60 + 30) {
      now += 0.5;
      for (let k = 0; k < 40; k++) { const vw = opsView(day, ds, now, { geo }); const tr = dueTrigger(day, vw); if (!tr) break; applyTrigger(day, vw, tr); }
    }
    const view = opsView(day, ds, now, { geo });
    const o = solveOps(s.id, view.inst, { timeMs: 300, seed: 2, init: view.plan, nW: 1 });
    assert.equal(o.sol.solver, s.id);
    assert.ok(Number.isFinite(o.f) && o.f <= view.d.f + 1e-6, 'ré-optimisation pas pire que le plan en cours');

    // Planning modifié hors du solveur : il retombe sur le décodeur commun.
    const stripped = stripPlan(planCopy(r.sol));
    assert.equal(stripped.solver, undefined);
    assert.ok(Number.isFinite(evaluatePlan(inst, stripped).f));
  });
}
