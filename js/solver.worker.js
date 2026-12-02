// Worker : calcul hors du thread principal, pour le solveur choisi (opts.solver, voir js/solvers/index.js).
// Maintient un cache persistant du jeu de données (sans `path`) pour éviter de le renvoyer à chaque calcul (pool de
// workers, js/worker-pool.js) ; un message peut aussi porter le jeu complet (`dataset`).
import { buildInstance } from './model.js';
import { buildOpsInstance } from './ops.js';
import { solvePlan, solveOps } from './solvers/index.js';

let cachedDsId = -1;
let cachedDataset = null;

self.onmessage = (ev) => {
  const msg = ev.data;
  if (msg.type === 'initDataset') {
    cachedDsId = msg.dsId;
    cachedDataset = msg.dataset;
    return;
  }
  const { solver, ...opts } = msg.opts ?? {};
  const jobId = msg.jobId ?? 0;

  // Exploitation (journée en cours) : on ne planifie que la suite, à partir de l'état réel ; départ = plan en cours.
  if (msg.ops) {
    const snap = msg.ops;
    const ds = (snap.dsId != null && snap.dsId === cachedDsId && cachedDataset) ? cachedDataset : snap.dataset;
    const inst = buildOpsInstance({ ...snap, dataset: ds });
    self.postMessage({ type: 'done', jobId, ...solveOps(solver, inst, opts) });
    return;
  }

  // Planification : progression envoyée au plus toutes les ~100 ms (meilleur coût, et meilleur planning pour l'arrêt).
  const ds = (msg.dsId != null && msg.dsId === cachedDsId && cachedDataset) ? cachedDataset : msg.dataset;
  const inst = buildInstance(ds, msg.params, msg.groups, msg.available);
  let last = 0;
  const onProgress = (info) => {
    const t = Date.now();
    if (t - last > 100) { last = t; self.postMessage({ type: 'progress', jobId, info }); }
  };
  self.postMessage({ type: 'done', jobId, ...solvePlan(solver, inst, opts, onProgress) });
};
