// Worker : calcul hors du thread principal, pour le solveur choisi (opts.solver, voir js/solvers.js).
// Maintient un cache persistant du jeu de données (sans `path`) pour éviter de le renvoyer à chaque calcul (pool de
// workers, js/worker-pool.js) ; un message peut aussi porter le jeu complet (`dataset`).
import { buildInstance, decode } from './model.js';
import { solveSA } from './solver.js';
import { solveUnified } from './alns.js';
import { buildOpsInstance } from './ops.js';

let cachedDsId = -1;
let cachedDataset = null;

// ---------------------------------------------------------------- planification (journée entière)
const PLAN = {
  /** Recuit simulé (moteur actuel) : une chaîne, archive d'élite pour les variantes. */
  sa(inst, opts, onProgress) {
    const res = solveSA(inst, { ...opts, onProgress });
    const d = decode(inst, res.sol, true);
    return { sol: res.sol, f: res.f, cost: d.cost, feasible: d.feasible, history: res.history, elapsedMs: res.elapsedMs,
      evals: res.evals, lifts: d.lifts, archive: res.archive ?? [] };
  },
  /** Moteur unifié A2 (ALNS/VND direct + ExactTiming + CVT-MAP-Elites). */
  a2(inst, opts, onProgress) {
    const res = solveUnified(inst, { ...opts, onProgress });
    return { sol: res.sol, f: res.f, cost: res.cost, feasible: res.feasible, history: res.history, elapsedMs: res.elapsedMs,
      evals: res.evals, lifts: res.lifts, archive: res.archive ?? [] };
  },
};

// ---------------------------------------------------------------- exploitation (suite de la journée en cours)
const OPS = {
  sa(inst, opts) {
    const res = solveSA(inst, opts);
    const d = decode(inst, res.sol);
    return { sol: res.sol, f: d.f, cost: d.cost, change: d.change, feasible: d.feasible, evals: res.evals };
  },
  a2(inst, opts) {
    const res = solveUnified(inst, { ...opts, ops: true });
    return { sol: res.sol, f: res.f, cost: res.cost, change: res.change, feasible: res.feasible, evals: res.evals };
  },
};

const pick = (table, id) => table[id] ?? table.sa;

self.onmessage = (ev) => {
  const msg = ev.data;
  if (msg.type === 'initDataset') {
    cachedDsId = msg.dsId;
    cachedDataset = msg.dataset;
    return;
  }
  const opts = msg.opts ?? {};
  const jobId = msg.jobId ?? 0;

  // Exploitation (journée en cours) : on ne planifie que la suite, à partir de l'état réel ; départ = plan en cours.
  if (msg.ops) {
    const snap = msg.ops;
    const ds = (snap.dsId != null && snap.dsId === cachedDsId && cachedDataset) ? cachedDataset : snap.dataset;
    const inst = buildOpsInstance({ ...snap, dataset: ds });
    self.postMessage({ type: 'done', jobId, ...pick(OPS, opts.solver)(inst, opts) });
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
  self.postMessage({ type: 'done', jobId, ...pick(PLAN, opts.solver)(inst, opts, onProgress) });
};
