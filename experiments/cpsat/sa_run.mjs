// Méthode A : le recuit simulé actuel, orchestré comme dans l'application (solveHeuristic de js/app.js) :
// recherche en phases, une chaîne par worker (3 workers = min(4, cœurs − 1)), au moins 3 chaînes par phase, archives
// d'élite, phases suivantes restreintes aux descentes des meilleurs plannings, échéance à 95 % de la durée, planning
// retenu = le moins cher des plannings validés par le vérificateur (variantPool).
// Usage : node sa_run.mjs <scénario> <budget s> <graine> [sortie.json]
import { Worker } from 'node:worker_threads';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { scenarioSnapshot } from './scenarios.mjs';
import { buildInstance } from '../../js/model.js';
import { evaluateLifts, liftKey } from './metrics.mjs';

// Copie de js/solver.js dont seuls les imports changent (sonde du premier planning faisable) : vérifiée à chaque lancement.
function prepareProbe() {
  const src = readFileSync(new URL('../../js/solver.js', import.meta.url), 'utf8');
  const out = src.replace("from './model.js'", "from '../sa_probe_model.mjs'").replace("from './data.js'", "from '../../../js/data.js'");
  const back = out.replace("from '../sa_probe_model.mjs'", "from './model.js'").replace("from '../../../js/data.js'", "from './data.js'");
  if (back !== src || out === src) throw new Error('copie instrumentée de solver.js non conforme');
  mkdirSync(new URL('./.generated/', import.meta.url), { recursive: true });
  writeFileSync(new URL('./.generated/solver_probe.mjs', import.meta.url), out);
}

// Constantes de js/app.js.
const TWO_PHASES = [{ frac: 0.6 }, { frac: 0.4, poolTop: 20 }];
const THREE_PHASES = [{ frac: 0.5 }, { frac: 0.3, poolTop: 20 }, { frac: 0.2, poolTop: 8 }];
const MIN_CHAINS = 3;
const ARCHIVE = { size: 10, minDist: 0.05 };
const VARIANT_DEFAULTS = { tolPct: 3, tolChf: 100, count: 8, mix: 50 };

export function runSA(snap, seconds, seed0 = 1) {
  prepareProbe();
  const nW = Math.max(1, Math.min(4, availableParallelism() - 1));
  // Rapide (2 s) / Moyen (4 s) : 2 phases ; Max (8 s) : 3 phases. Au-delà de 8 s, comme Max.
  const PHASES = seconds >= 8 ? THREE_PHASES : TWO_PHASES, nC = Math.max(nW, MIN_CHAINS);
  const vo = VARIANT_DEFAULTS;
  const archive = { ...ARCHIVE, tol: vo.tolChf, tolRel: vo.tolPct / 100, weights: { runs: vo.mix / 100, shape: 1 - vo.mix / 100 } };
  const t0Epoch = performance.timeOrigin + performance.now();
  const t0 = performance.now(), deadline = t0 + 0.95 * 1000 * seconds;
  const done = [];
  let phase = 0, phaseLeft = 0, phaseNext = 0, phaseJobs = [], overhead = 60;
  const { dataset, params, groups, available } = snap;
  return new Promise((resolve, reject) => {
    const launch = (k, { timeMs, init, available: pool }) => {
      const tLaunch = performance.now();
      const w = new Worker(new URL('./sa_worker.mjs', import.meta.url));
      w.on('message', (m) => {
        if (m.type !== 'done') return;
        w.terminate(); done.push(m);
        overhead = Math.min(1500, Math.max(overhead, performance.now() - tLaunch - timeMs));
        if (phaseNext < nC) { const j = phaseNext++; launch(phase * nC + j, phaseJobs[j]); }
        if (--phaseLeft > 0) return;
        if (++phase < PHASES.length) runPhase(); else resolve(finish());
      });
      w.on('error', reject);
      w.postMessage({ dataset, params, groups, available: pool ?? available, opts: { timeMs, restarts: 1, seed: seed0 + 1000 * k, archive, ...(init ? { init } : {}) } });
    };
    const runPhase = () => {
      const P = PHASES[phase], perWorker = Math.ceil(nC / nW);
      const left = PHASES.slice(phase).reduce((a, x) => a + x.frac, 0), phaseMs = Math.max(0, deadline - performance.now()) * P.frac / left;
      const timeMs = Math.max(150, phaseMs / perWorker - overhead);
      const seen = new Set(), elite = done.flatMap(m => [...(m.feasible ? [{ sol: m.sol, f: m.f }] : []), ...(m.archive ?? [])])
        .sort((a, b) => a.f - b.f).filter(e => { const key = JSON.stringify(e.sol.seq); return !seen.has(key) && seen.add(key); });
      const pool = phase > 0 && elite.length ? [...new Set(elite.slice(0, P.poolTop).flatMap(e => e.sol.seq.flat()))] : null;
      phaseJobs = Array.from({ length: nC }, (_, i) => ({ timeMs, init: pool ? elite[Math.min(i, elite.length - 1)].sol : null, available: pool }));
      phaseLeft = nC; phaseNext = 0;
      while (phaseNext < Math.min(nW, nC)) { const j = phaseNext++; launch(phase * nC + j, phaseJobs[j]); }
    };
    const finish = () => {
      // variantPool de js/app.js : doublons retirés, chaque planning reconstruit et vérifié, le moins cher retenu.
      const inst = buildInstance(dataset, params, groups, available);
      const seen = new Set(), pool = [];
      for (const c of done.flatMap(m => [{ sol: m.sol, f: m.f, lifts: m.lifts }, ...(m.archive ?? [])])) {
        if (!c?.lifts?.length) continue;
        const key = liftKey(c.lifts);
        if (seen.has(key)) continue;
        seen.add(key);
        const ev = evaluateLifts(inst, c.lifts);
        if (ev.valid) pool.push({ sol: c.sol, lifts: c.lifts, ev });
      }
      pool.sort((a, b) => a.ev.cost - b.ev.cost);
      const elapsed = (performance.now() - t0) / 1000;
      const firsts = done.map(m => m.firstFeasibleAt).filter(x => x != null);
      const tFirst = firsts.length ? (Math.min(...firsts) - t0Epoch) / 1000 : null;
      const bestAny = done.reduce((a, b) => (b.f < a.f - 1e-9 ? b : a));
      const best = pool[0] ?? { sol: bestAny.sol, lifts: bestAny.lifts, ev: evaluateLifts(inst, bestAny.lifts) };
      return {
        method: 'A', budget: seconds, seed: seed0, elapsed, startup: (t0Epoch - performance.timeOrigin) / 1000, tFirstValid: pool.length ? tFirst : null, nValid: pool.length,
        chains: done.length, evals: done.reduce((a, m) => a + m.evals, 0), workers: nW,
        best: { sol: best.sol, lifts: best.lifts, ...best.ev },
      };
    };
    runPhase();
  });
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [id, sec, seed, out] = process.argv.slice(2);
  const res = await runSA(scenarioSnapshot(id), Number(sec), Number(seed ?? 1));
  res.scenario = id;
  const txt = JSON.stringify(res);
  if (out) writeFileSync(out, txt); else process.stdout.write(txt + '\n');
}
