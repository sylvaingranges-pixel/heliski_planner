// Exécution d'un solveur : dans le navigateur (workers, un par tâche) ou dans Node (même processus, tests et bancs).
// Les deux fournissent au solveur le même contexte ctx (voir js/solvers/README.md).
import { loadSolver } from './index.js';

const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

/**
 * Navigateur. Lance run(problem, ctx) du solveur id ; renvoie { promise, stop }.
 * promise : résultat du solveur ({ plans, best, info, partial }) ; rejetée si un worker échoue.
 * stop() : termine tous les workers ; le solveur reçoit null pour les tâches en cours et rend ce qu'il a déjà trouvé.
 */
export function startSolver(id, problem, { seconds, effort, archive, seed = 1, onProgress } = {}) {
  let stopped = false;
  const pending = new Set();                        // fin des tâches en cours : (valeur) => void
  const ctx = {
    seconds, effort, archive, seed, now,
    cores: Math.max(1, Math.min(4, (navigator.hardwareConcurrency || 2) - 1)),
    stopped: () => stopped,
    progress: (p) => onProgress?.(p),
    spawn(task, onTaskProgress) {
      return new Promise((resolve, reject) => {
        if (stopped) { resolve(null); return; }
        const w = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
        const end = (fn) => (v) => { w.terminate(); pending.delete(fin); fn(v); };
        const fin = end(resolve), fail = end(reject);
        pending.add(fin);
        w.onmessage = (ev) => {
          const m = ev.data;
          if (m.type === 'progress') { if (!stopped) onTaskProgress?.(m.info); }
          else if (m.type === 'done') fin(m.result);
          else fail(new Error(m.message));
        };
        w.onerror = (e) => { e.preventDefault?.(); fail(new Error(e.message || 'erreur du worker')); };
        w.postMessage({ solver: id, task });
      });
    },
  };
  const promise = loadSolver(id).then(m => m.run(problem, ctx));
  return { promise, stop() { stopped = true; for (const fin of [...pending]) fin(null); } };
}

/**
 * Node (tests, bancs) : même contrat, tâches exécutées l'une après l'autre dans le processus (cores = 1).
 * Résultat identique en forme à startSolver().promise.
 */
export async function runSolver(id, problem, { seconds = 1, effort = 'fast', archive = {}, seed = 1, onProgress } = {}) {
  const m = await loadSolver(id);
  const ctx = {
    seconds, effort, archive, seed, now, cores: 1,
    stopped: () => false,
    progress: (p) => onProgress?.(p),
    spawn: async (task, onTaskProgress) => structuredClone(await m.work(structuredClone(task), (info) => onTaskProgress?.(info))),
  };
  return m.run(structuredClone(problem), ctx);
}
