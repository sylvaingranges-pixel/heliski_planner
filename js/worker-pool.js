// Pool de Web Workers persistants (sans SharedArrayBuffer : 100 % compatible OpenTopoMap & Safari/iPadOS).
// Garde le jeu de données allégé (sans `path`) et son cache géométrique `tau` en mémoire dans chaque worker.
import { stripDatasetForWorker } from './model.js';

let _pool = [];
let _dsRef = null;
let _dsId = 0;
let _dsStripped = null;

function ensureDatasetCached(dataset) {
  if (dataset !== _dsRef) {
    _dsRef = dataset;
    _dsId++;
    _dsStripped = stripDatasetForWorker(dataset);
  }
  return { dsId: _dsId, dataset: _dsStripped };
}

/** Retourne un pool de `count` workers persistants prêts à recevoir des jobs. */
export function acquireWorkers(count) {
  const n = Math.max(1, Math.min(4, count));
  while (_pool.length < n) {
    const w = new Worker(new URL('./solver.worker.js', import.meta.url), { type: 'module' });
    _pool.push({ worker: w, dsId: -1, busy: false });
  }
  return _pool.slice(0, n);
}

/** Synchronise le dataset en cache dans un slot worker (0 transfert si déjà à jour). */
export function syncWorkerDataset(slot, dataset) {
  const { dsId, dataset: stripped } = ensureDatasetCached(dataset);
  if (slot.dsId !== dsId) {
    slot.worker.postMessage({ type: 'initDataset', dsId, dataset: stripped });
    slot.dsId = dsId;
  }
  return dsId;
}

/** Remplace un worker interrompu (ex: bouton Arrêter pendant un calcul synchrone) par un worker frais. */
export function recycleWorker(slot) {
  try { slot.worker.terminate(); } catch { /* ignore */ }
  slot.worker = new Worker(new URL('./solver.worker.js', import.meta.url), { type: 'module' });
  slot.dsId = -1;
  slot.busy = false;
}
