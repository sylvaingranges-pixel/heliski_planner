// Worker : moteur unifié A2 (ALNS/VND direct + ExactTiming + CVT-MAP-Elites) hors du thread principal.
// Maintient un cache persistant du jeu de données (sans `path`) pour éviter de reconstruire `tau` à chaque calcul.
import { buildInstance } from './model.js';
import { solveUnified } from './alns.js';
import { buildOpsInstance } from './ops.js';

let cachedDsId = -1;
let cachedDataset = null;

self.onmessage = (ev) => {
  const msg = ev.data;
  if (msg.type === 'initDataset') {
    cachedDsId = msg.dsId;
    cachedDataset = msg.dataset;
    return;
  }

  // Exploitation (journée en cours) : ré-optimisation en ~1 s avec cache géométrique
  if (msg.ops) {
    const snap = msg.ops;
    const ds = (snap.dsId != null && snap.dsId === cachedDsId && cachedDataset) ? cachedDataset : snap.dataset;
    const inst = buildOpsInstance({ ...snap, dataset: ds });
    const res = solveUnified(inst, { ...msg.opts, ops: true });
    self.postMessage({
      type: 'done',
      jobId: msg.jobId ?? 0,
      sol: res.sol,
      f: res.f,
      cost: res.cost,
      change: res.change,
      feasible: res.feasible,
      evals: res.evals,
    });
    return;
  }

  // Planification : moteur unifié A2 avec streaming Anytime compact (< 4 Ko, sans `lifts`)
  const ds = (msg.dsId != null && msg.dsId === cachedDsId && cachedDataset) ? cachedDataset : msg.dataset;
  const inst = buildInstance(ds, msg.params, msg.groups, msg.available);
  let last = 0;
  const res = solveUnified(inst, {
    ...msg.opts,
    onProgress: (info) => {
      const t = Date.now();
      if (t - last > 110) {
        last = t;
        self.postMessage({ type: 'progress', jobId: msg.jobId ?? 0, info });
      }
    },
  });
  self.postMessage({
    type: 'done',
    jobId: msg.jobId ?? 0,
    sol: res.sol,
    f: res.f,
    cost: res.cost,
    feasible: res.feasible,
    history: res.history,
    elapsedMs: res.elapsedMs,
    evals: res.evals,
    lifts: res.lifts,
    archive: res.archive ?? [],
  });
};
