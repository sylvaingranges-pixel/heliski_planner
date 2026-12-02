// Planning (rotations) -> planning détaillé, vérificateur indépendant et indicateurs, avec le modèle de coût actuel.
import { buildSchedule, BASE } from '../../js/model.js';
import { validateSchedule } from '../../js/validate.js';

export function liftKey(lifts) {
  return [...lifts].sort((a, b) => a.start - b.start).map(l => `${l.group}:${l.from}>${l.to}@${l.start.toFixed(1)}`).join('|');
}

export function evaluateLifts(inst, lifts) {
  const sch = buildSchedule(inst, lifts);
  const checks = validateSchedule(inst, sch);
  const failed = checks.filter(c => !c.ok).map(c => ({ label: c.label, errors: c.errors }));
  let clientWait = 0, baseWait = 0;
  for (const segs of sch.groupSeg) for (const s of segs) if (s.type === 'wait') { if (s.from === BASE) baseWait += s.t1 - s.t0; else clientWait += s.t1 - s.t0; }
  const t = sch.totals;
  const firstStart = sch.heliSeg.find(s => s.type !== 'parked')?.t0 ?? inst.params.dayStart;
  const parkedDay = sch.heliSeg.filter(s => s.type === 'parked' && s.t0 >= firstStart - 1e-9).reduce((a, s) => a + s.t1 - s.t0, 0);
  return {
    valid: failed.length === 0, failed, cost: sch.cost, flyMin: sch.flyMin, flyLoaded: t.flyLoaded, flyEmpty: t.fly, loiter: t.loiter,
    standby: t.standby, parkedDay, heliWait: t.standby + t.loiter + parkedDay, clientWait, baseWait,
    rotations: lifts.filter(l => l.group >= 0).length, refuels: t.refuels, starts: t.starts,
    heliBack: Math.max(...sch.heliSeg.map(s => s.t1)), gVert: sch.gVert,
  };
}
