// Banc : solveur actuel (orchestration de l'app : 2 phases × 3 chaînes) avec ou sans présélection par chaînes (tools/preselect.mjs).
// Usage : node tools/bench_preselect.mjs [durée totale ms, 2000] [répétitions, 6] [élargissement, 0]
import { readFileSync } from 'node:fs';
import { DEFAULT_GROUPS, DEFAULT_PARAMS } from '../js/data.js';
import { buildInstance } from '../js/model.js';
import { solveSA } from '../js/solver.js';
import { preselect as presel } from './preselect.mjs';
const ds = JSON.parse(readFileSync(new URL('../data/base-dataset.json', import.meta.url)));
const groups = DEFAULT_GROUPS.map(g => ({ ...g, target: Math.round(g.packageM / g.days) }));
const ARCH = { size: 10, minDist: 0.05, tol: 100, tolRel: 0.03 };
const totalMs = Number(process.argv[2] ?? 2000), reps = Number(process.argv[3] ?? 6), widen = Number(process.argv[4] ?? 0);

const preselect = (inst) => presel(inst, { M: 15, widen });
// Orchestration de l'app (Rapide/Moyen) : phase 1 (60 %) 3 chaînes, phase 2 (40 %) 3 chaînes sur les descentes des 20 meilleurs.
function appSolve(params, available, seed0) {
  const inst = buildInstance(ds, params, groups, available);
  let elite = [];
  for (let k = 0; k < 3; k++) {
    const r = solveSA(inst, { seed: seed0 + 1000 * k, timeMs: totalMs * 0.6, restarts: 1, archive: ARCH });
    elite.push({ sol: r.sol, f: r.f }, ...(r.archive ?? []));
  }
  elite.sort((a, b) => a.f - b.f);
  const pool = [...new Set(elite.slice(0, 20).flatMap(e => e.sol.seq.flat()))];
  const inst2 = buildInstance(ds, params, groups, pool);
  let best = elite[0].f;
  for (let k = 0; k < 3; k++) {
    const r = solveSA(inst2, { seed: seed0 + 1000 * (k + 3), timeMs: totalMs * 0.4, restarts: 1, init: elite[Math.min(k, elite.length - 1)].sol });
    best = Math.min(best, r.f);
  }
  return best;
}
const stats = a => { const s = [...a].sort((x, y) => x - y); const m = a.reduce((x, y) => x + y, 0) / a.length; return `moy ${Math.round(m)}  [${Math.round(s[0])}–${Math.round(s[s.length - 1])}]`; };
const all = [...ds.runs.keys()];
const sect = (...ids) => all.filter(r => ids.some(i => ds.runs[r].sector.startsWith(i + '.')));
const without = (list, codes) => list.filter(r => !codes.includes(ds.runs[r].code));
const scenarios = [
  ['450 ouverts', all],
  ['450 ouverts sauf D176', without(all, ['D176'])],
  ['secteurs 1, 2, 6 (proches de la base ?)', sect(1, 2, 6)],
  ['secteurs 3, 4, 5', sect(3, 4, 5)],
];
for (const [label, open] of scenarios) {
  const instAll = buildInstance(ds, DEFAULT_PARAMS, groups, open);
  const t = performance.now(); const pool = preselect(instAll); const tp = performance.now() - t;
  const a = [], b = [];
  for (let i = 0; i < reps; i++) { a.push(appSolve(DEFAULT_PARAMS, open, 1 + i)); b.push(appSolve(DEFAULT_PARAMS, pool, 1 + i)); }
  console.log(`${label} (${open.length} ouverts) | actuel : ${stats(a)} | présélection ${pool.length} itin. (${Math.round(tp)} ms) : ${stats(b)}`);
}
