// Banc : compare les solveurs du registre (js/solvers/index.js) dans les conditions de l'application (même contexte,
// mêmes niveaux d'effort), tâches exécutées l'une après l'autre dans le processus.
// Usage : node tools/bench_solvers.mjs [ids séparés par des virgules | all] [effort fast|medium|max] [répétitions] [jeu base|lechable]
import { readFileSync } from 'node:fs';
import { DEFAULT_GROUPS, DEFAULT_PARAMS } from '../js/data.js';
import { buildInstance, buildSchedule } from '../js/model.js';
import { validateSchedule } from '../js/validate.js';
import { SOLVERS } from '../js/solvers/index.js';
import { runSolver } from '../js/solvers/runtime.js';

const [ids = 'all', effort = 'fast', reps = '3', set = 'lechable'] = process.argv.slice(2);
const SECONDS = { fast: 2, medium: 4, max: 8 };
const file = set === 'base' ? '../data/base-dataset.json' : '../tests/fixtures/lechable-dataset.json';
const ds = JSON.parse(readFileSync(new URL(file, import.meta.url)));
const groups = DEFAULT_GROUPS.map(g => ({ ...g, target: Math.round(g.packageM / g.days) }));
const inst = buildInstance(ds, DEFAULT_PARAMS, groups);
const list = ids === 'all' ? SOLVERS : ids.split(',').map(id => SOLVERS.find(s => s.id === id) ?? (() => { throw new Error(`solveur inconnu : ${id}`); })());

for (const s of list) {
  const costs = [];
  let infeasible = 0;
  for (let i = 0; i < Number(reps); i++) {
    const res = await runSolver(s.id, { dataset: ds, params: { ...DEFAULT_PARAMS }, groups, available: null }, { seconds: SECONDS[effort], effort, seed: 1 + 7919 * i });
    const sch = buildSchedule(inst, res.best.lifts);
    if (!validateSchedule(inst, sch).every(c => c.ok)) infeasible++;
    costs.push(sch.cost);
  }
  const avg = costs.reduce((a, b) => a + b, 0) / costs.length;
  console.log(`${s.id.padEnd(12)} ${effort} : moy CHF ${Math.round(avg)} [${Math.round(Math.min(...costs))}–${Math.round(Math.max(...costs))}]${infeasible ? ` · ${infeasible} infaisable(s)` : ''}`);
}
