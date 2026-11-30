// Géoréférencement : coordonnées locales en km (x = est, y = nord, origine = base) <-> lat/lon.
// Le jeu de descentes vient de HottiMap (tools/import_hottimap.mjs) ; plus aucune génération de descentes.

export const DEFAULT_ORIGIN = { lat: 40.9530456, lon: 41.0978455, name: 'Base Kaçkar' };

const KM_PER_DEG_LAT = 110.574;
const kmPerDegLon = (lat) => 111.32 * Math.cos(lat * Math.PI / 180);
export function toLatLon(origin, x, y) {
  return [origin.lat + y / KM_PER_DEG_LAT, origin.lon + x / kmPerDegLon(origin.lat)];
}
export function toXY(origin, lat, lon) {
  return { x: (lon - origin.lon) * kmPerDegLon(origin.lat), y: (lat - origin.lat) * KM_PER_DEG_LAT };
}
