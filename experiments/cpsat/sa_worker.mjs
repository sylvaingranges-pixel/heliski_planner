// Worker Node équivalent à js/solver.worker.js (branche planification) : buildInstance + solveSA, archive d'élite.
// solveSA est celui de js/solver.js, chargé via une copie dont seuls les chemins d'import changent (sonde decode).
import { parentPort } from 'node:worker_threads';
import { buildInstance, decode } from '../../js/model.js';
const { solveSA } = await import('./.generated/solver_probe.mjs');

parentPort.on('message', (data) => {
  const { dataset, params, groups, available, opts } = data;
  const inst = buildInstance(dataset, params, groups, available);
  const res = solveSA(inst, opts);
  const d = decode(inst, res.sol, true);
  parentPort.postMessage({ type: 'done', sol: res.sol, f: res.f, feasible: d.feasible, elapsedMs: res.elapsedMs, evals: res.evals, lifts: d.lifts,
    archive: res.archive ?? [], firstFeasibleAt: globalThis.__firstFeasibleAt ?? null });
});
