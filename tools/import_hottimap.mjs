// Import des itinéraires de HottiMap (dépôt sylvaingranges-pixel/hottimap, fichier public/data/runs.geojson)
// → jeu de base du planner (data/base-dataset.json).
//
// Usage : node tools/import_hottimap.mjs [runs.geojson] [--lat 40.9530456 --lon 41.0978455 --alt 1201 --name "…"] [--out data/base-dataset.json]
//
// - Base : point fixe (lat, lon) ; son altitude (m) est celle du MNT Terrarium (zoom 12, même source que HottiMap).
// - Chaque itinéraire HottiMap (MultiLineString) → une descente : tracé principal (la ligne la plus longue, comme
//   l'analyse MNT de HottiMap), orienté du haut vers le bas, simplifié (Douglas-Peucker, 15 m), en km locaux
//   (x = est, y = nord, origine = base).
// - Sommet / fond / dénivelé : analyse MNT de HottiMap (elevation_top_m, elevation_bottom_m, départ = extrémité la plus haute).
// - Difficulté (1 facile, 2 moyen, 3 difficile) : pente max. tenue sur ~40 m (≤ 33° / ≤ 40° / au-delà).
// - Durée de ski d'un groupe guidé (arrêts compris) : dénivelé / (44 − 4 × difficulté) m/min, au moins longueur / 250 m/min
//   (longs plats), au moins 3 min.
// - Ordre : par secteur (1. … 9.) puis par nom ; codes D001…
import { readFileSync, writeFileSync } from 'node:fs';
import { toXY } from '../js/terrain.js';

const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf('--' + k); return i >= 0 ? args.splice(i, 2)[1] : d; };
const lat = +opt('lat', 40.9530456), lon = +opt('lon', 41.0978455), alt = Math.round(+opt('alt', 1201));
const name = opt('name', 'Kaçkar – itinéraires HottiMap');
const out = opt('out', new URL('../data/base-dataset.json', import.meta.url).pathname);
const src = args[0] ?? new URL('../../hottimap/public/data/runs.geojson', import.meta.url).pathname;

const gj = JSON.parse(readFileSync(src, 'utf8'));
const origin = { lat, lon, name: 'Base Kaçkar' };
const r3 = (v) => Math.round(v * 1000) / 1000;
const xy = (la, lo) => { const p = toXY(origin, la, lo); return [p.x, p.y]; };

/** Douglas-Peucker sur des points [x, y] (km). */
function simplify(pts, tol) {
  if (pts.length < 3) return pts;
  const keep = new Uint8Array(pts.length); keep[0] = keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    const [ax, ay] = pts[a], [bx, by] = pts[b], L = Math.hypot(bx - ax, by - ay);
    let dmax = 0, imax = -1;
    for (let i = a + 1; i < b; i++) {
      const [px, py] = pts[i];
      const d = L ? Math.abs((bx - ax) * (ay - py) - (ax - px) * (by - ay)) / L : Math.hypot(px - ax, py - ay);
      if (d > dmax) { dmax = d; imax = i; }
    }
    if (dmax > tol) { keep[imax] = 1; stack.push([a, imax], [imax, b]); }
  }
  return pts.filter((_, i) => keep[i]);
}

const sectorNum = (s) => parseInt(s, 10) || 99;
const feats = gj.features.filter(f => f.geometry?.coordinates?.length && f.properties?.elevation_top_m != null)
  .sort((a, b) => sectorNum(a.properties.sector) - sectorNum(b.properties.sector)
    || String(a.properties.sector).localeCompare(String(b.properties.sector))
    || a.properties.name.localeCompare(b.properties.name, 'fr'));

const runs = feats.map((f, id) => {
  const p = f.properties;
  const lines = f.geometry.type === 'LineString' ? [f.geometry.coordinates] : f.geometry.coordinates;
  const main = lines.reduce((a, b) => (b.length > a.length ? b : a));
  let pts = main.map(([lo, la]) => xy(la, lo));
  // Départ = extrémité la plus haute (analyse HottiMap : start_lat / start_lon).
  const s = xy(p.start_lat, p.start_lon);
  if (Math.hypot(pts.at(-1)[0] - s[0], pts.at(-1)[1] - s[1]) < Math.hypot(pts[0][0] - s[0], pts[0][1] - s[1])) pts.reverse();
  pts = simplify(pts, 0.015).map(([x, y]) => [r3(x), r3(y)]);
  const top = { x: pts[0][0], y: pts[0][1], alt: p.elevation_top_m };
  const bottom = { x: pts.at(-1)[0], y: pts.at(-1)[1], alt: p.elevation_bottom_m };
  const vert = top.alt - bottom.alt;
  const ms = p.max_slope_deg ?? p.avg_slope_deg ?? 30;
  const difficulty = ms <= 33 ? 1 : ms <= 40 ? 2 : 3;
  const skiMin = Math.max(3, Math.round(Math.max(vert / (44 - 4 * difficulty), (p.length_m ?? 0) / 250)));
  return {
    id, code: 'D' + String(id + 1).padStart(3, '0'), name: p.name,
    top, bottom, vert, skiMin, difficulty, path: pts,
    sector: p.sector ?? null, aspect: p.aspect ?? null, maxSlope: p.max_slope_deg ?? null, avgSlope: p.avg_slope_deg ?? null,
    lengthM: p.length_m ?? null, hottimapId: p.id,
  };
});

const radiusKm = Math.ceil(Math.max(...runs.flatMap(r => [Math.hypot(r.top.x, r.top.y), Math.hypot(r.bottom.x, r.bottom.y)])));
const ds = {
  id: `hottimap-${(gj.generated_at ?? '').slice(0, 10) || 'import'}-${runs.length}`,
  name, source: 'hottimap', sourceGeneratedAt: gj.generated_at ?? null, radiusKm,
  origin, base: { x: 0, y: 0, alt, name: 'Base' }, runs,
};
// Une descente par ligne : diff lisible quand le jeu est réimporté.
const body = JSON.stringify({ ...ds, runs: undefined }, null, 1).replace(/\n}$/, ',\n "runs": [\n') +
  runs.map(r => '  ' + JSON.stringify(r)).join(',\n') + '\n ]\n}\n';
writeFileSync(out, body);
console.log(`${runs.length} descentes (${gj.features.length} dans HottiMap) → ${out} · rayon ${radiusKm} km · base ${alt} m`);
