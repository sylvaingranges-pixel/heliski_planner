// Présélection d'itinéraires par chaînes (règle des guides formalisée, voir docs/SELECTION.md) — prototype, non branché sur l'app.
// Chaînes par groupe : B -> T_r1 ~ F_r1 -> T_r2 ... F_rk -> B, dénivelé >= Q, coût estimé minimal (recherche en faisceau).
// coût = Σ_i [crot + cv·τ(prev, T_ri) + cv·e·τ(T_ri, F_ri)] + crot + cv·τ(F_rk, B)
export function topChains(inst, Q, { M = 15, succ = 15, kmax = 6, empty = 1, width = 4000 } = {}) {
  const p = inst.params, N = inst.N, R = inst.R, tau = inst.tau, cv = p.flyRate;
  const crot = p.standbyRate * (p.loadMin + p.unloadMin);
  const T = r => 1 + r, F = r => 1 + R + r;
  const step = (node, r) => crot + cv * (tau[node * N + T(r)] + empty * tau[T(r) * N + F(r)]);
  let beam = [...inst.dayRuns].map(r => ({ seq: [r], v: inst.vert[r], c: step(0, r) }));
  const done = new Map();          // clé = ensemble trié -> meilleure chaîne
  const finish = (x) => {
    const cost = x.c + crot + cv * tau[F(x.seq[x.seq.length - 1]) * N];
    const k = x.seq.slice().sort((a, b) => a - b).join(',');
    const o = done.get(k); if (!o || cost < o.cost) done.set(k, { cost, seq: x.seq, vert: x.v });
  };
  for (let len = 1; len <= kmax && beam.length; len++) {
    const next = [];
    for (const x of beam) {
      if (x.v >= Q) { finish(x); continue; }
      if (len === kmax) continue;
      const last = F(x.seq[x.seq.length - 1]); let n = 0;
      for (const r of inst.nearTop[last]) {
        if (n >= succ) break;
        if (x.seq.includes(r)) continue; n++;
        next.push({ seq: [...x.seq, r], v: x.v + inst.vert[r], c: x.c + step(last, r) });
      }
    }
    // priorité : coût par mètre (complété au-delà de Q) — favorise les chaînes « longues et serrées »
    next.sort((a, b) => a.c / Math.min(a.v, Q) - b.c / Math.min(b.v, Q));
    beam = next.slice(0, width);
  }
  return [...done.values()].sort((a, b) => a.cost - b.cost).slice(0, M);
}

/** Réservoir : union des M meilleures chaînes de chaque objectif de dénivelé (widen : + les n sommets les plus proches de chaque fond). */
export function preselect(inst, { M = 15, widen = 0 } = {}) {
  const pool = new Set();
  for (const Q of new Set(inst.targets)) for (const c of topChains(inst, Q, { M })) for (const r of c.seq) pool.add(r);
  if (widen > 0) for (const r of [...pool]) { let n = 0; for (const x of inst.nearTop[1 + inst.R + r]) { if (n++ >= widen) break; pool.add(x); } }
  return [...pool].sort((a, b) => a - b);
}
