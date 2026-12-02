// Worker générique : exécute work(task) du solveur demandé, hors du thread principal.
// Message reçu : { solver, task } ; envoyés : { type: 'progress', info } … puis { type: 'done', result } ou { type: 'error', message }.
import { loadSolver } from './index.js';

self.onmessage = async (ev) => {
  const { solver, task } = ev.data;
  try {
    const m = await loadSolver(solver);
    const result = await m.work(task, (info) => self.postMessage({ type: 'progress', info }));
    self.postMessage({ type: 'done', result });
  } catch (e) {
    self.postMessage({ type: 'error', message: e?.message ?? String(e) });
  }
};
