// Banc d'essai CP-SAT : scénarios reproductibles sur les vrais itinéraires HottiMap (data/base-dataset.json).
// Rien ici ne modifie l'application : on réutilise buildInstance / DEFAULT_PARAMS / DEFAULT_GROUPS tels quels.
import { readFileSync } from 'node:fs';
import { DEFAULT_GROUPS, DEFAULT_PARAMS } from '../../js/data.js';
import { buildInstance } from '../../js/model.js';

export const DATASET = JSON.parse(readFileSync(new URL('../../data/base-dataset.json', import.meta.url)));

// Sélections géographiques reproductibles : les n itinéraires dont le sommet est le plus proche d'un centre fixe
// (égalités départagées par l'indice). Centres : la base, et les centroïdes (sommets) de deux secteurs HottiMap.
export const GEOS = {
  base: { label: 'Autour de la base', x: 0, y: 0 },
  avusor: { label: 'Secteur 3 Avusor / Kavron', sector: '3. Avusor / Kavron' },
  yaylalar: { label: 'Secteur 1 South / Yaylalar', sector: '1. South / Yaylalar' },
};
function geoCenter(geo) {
  const g = GEOS[geo];
  if (g.sector == null) return g;
  const rs = DATASET.runs.filter(r => r.sector === g.sector);
  return { x: rs.reduce((a, r) => a + r.top.x, 0) / rs.length, y: rs.reduce((a, r) => a + r.top.y, 0) / rs.length };
}
export function selectRuns(geo, n) {
  const c = geoCenter(geo);
  return DATASET.runs.map((r, i) => ({ i, d: Math.hypot(r.top.x - c.x, r.top.y - c.y) }))
    .sort((a, b) => a.d - b.d || a.i - b.i).slice(0, n).map(o => o.i).sort((a, b) => a - b);
}

// Niveaux de contraintes, ajoutées progressivement (cumulatives) :
// std = contraintes standard sans ravitaillement ; fuel = + autonomie 60 min ; same = + mêmes itinéraires ;
// picnic = + pique-nique commun (12 h ± 30 min, 45 min).
export const LEVELS = {
  std: { autonomyMin: 0 },
  fuel: { autonomyMin: DEFAULT_PARAMS.autonomyMin },
  same: { autonomyMin: DEFAULT_PARAMS.autonomyMin, sameRuns: true },
  picnic: { autonomyMin: DEFAULT_PARAMS.autonomyMin, sameRuns: true, picnic: true },
};

export function scenarioId({ geo, n, G, level }) { return `${geo}-n${n}-g${G}-${level}`; }
export function parseScenario(id) {
  const m = /^(\w+)-n(\d+)-g(\d+)-(\w+)$/.exec(id);
  if (!m) throw new Error('scénario inconnu : ' + id);
  return { geo: m[1], n: +m[2], G: +m[3], level: m[4] };
}

/** Données du scénario dans le format de l'application (snapshot() de js/app.js). */
export function scenarioSnapshot(id) {
  const s = parseScenario(id);
  if (!GEOS[s.geo] || !LEVELS[s.level]) throw new Error('scénario inconnu : ' + id);
  const params = { ...DEFAULT_PARAMS, ...LEVELS[s.level] };
  const groups = DEFAULT_GROUPS.slice(0, s.G).map(g => ({ ...g, target: Math.round(g.packageM / g.days) }));
  return { id, ...s, dataset: DATASET, params, groups, available: selectRuns(s.geo, s.n) };
}

export function scenarioInstance(id) {
  const snap = scenarioSnapshot(id);
  return { snap, inst: buildInstance(snap.dataset, snap.params, snap.groups, snap.available) };
}

/**
 * Export pour le modèle CP-SAT (Python) : nœuds locaux 0 = base, 1+k = sommet, 1+n+k = fond de la k-ième descente
 * ouverte ; temps de vol en dixièmes de minute (entiers exacts : la matrice est arrondie au dixième).
 */
export function exportForCpsat(id) {
  const { snap, inst } = scenarioInstance(id);
  const open = [...inst.dayRuns], n = open.length, N = inst.N, R = inst.R;
  const glob = [0, ...open.map(r => 1 + r), ...open.map(r => 1 + R + r)];
  const tau10 = glob.map(a => glob.map(b => Math.round(inst.tau[a * N + b] * 10)));
  for (const row of tau10) for (const v of row) if (!Number.isInteger(v)) throw new Error('tau non entier');
  return {
    id, geo: snap.geo, n, G: snap.G, level: snap.level, params: snap.params,
    groups: snap.groups.map(g => ({ name: g.name, target: g.target })),
    runs: open.map(r => ({ idx: r, code: DATASET.runs[r].code, vert: inst.vert[r], ski: inst.ski[r] })),
    R, globalNode: glob, tau10,
  };
}
