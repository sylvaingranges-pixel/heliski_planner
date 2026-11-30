// Valeurs par défaut (groupes, paramètres de l'hélico) et générateur pseudo-aléatoire reproductible.
// Le jeu de descentes vient de HottiMap : data/base-dataset.json (tools/import_hottimap.mjs).

export function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const DEFAULT_GROUPS = [
  { name: 'Groupe A', packageM: 10000, days: 5 },
  { name: 'Groupe B', packageM: 12000, days: 5 },
  { name: 'Groupe C', packageM: 15000, days: 5 },
  { name: 'Groupe D', packageM: 10000, days: 4 },
];

// Un seul hélicoptère.
export const DEFAULT_PARAMS = {
  flyRate: 20,          // CHF / min en vol
  standbyRate: 8,       // CHF / min au sol moteur allumé
  loadMin: 6,           // chargement (min)
  unloadMin: 6,         // déchargement (min)
  maxStandby: 5,        // attente max moteur allumé (min)
  dayStart: 9 * 60,     // 09:00
  dayEnd: 15 * 60,      // 15:00
  heliSpeedKmh: 180,    // vitesse de croisière
  climbRate: 400,       // m/min en montée
  flightOverhead: 1,    // décollage + approche (min) par vol
  heliStartCost: 100,   // CHF par démarrage moteur (cycle turbine) : 1er départ du jour et chaque redémarrage
  allowBaseShutdown: false, // l'hélico peut couper le moteur à la base (0.-/min, mais redémarrage payant)
  allowFieldShutdown: true, // … et à chaque dépose / reprise (sommets, fonds) : évite vols d'attente et standby longs
  exclusiveRuns: true,  // une descente = un seul groupe à la fois
  clientWaitPenalty: 0, // CHF / min d'attente client (0 = coût pur hélico)
  maxClientWait: 20,    // attente max d'un groupe au fond d'une descente (min), 0 = illimitée
  // Ravitaillement en cours de journée : plein à la base, hélico vide (en allant chercher un groupe, avant qu'il embarque).
  autonomyMin: 60,      // autonomie : au plus 60 min de vol entre deux pleins (retour à la base compris) ; 0 = illimitée
  refuelMin: 8,         // durée du plein (min)
  refuelEngineOff: true, // moteur coupé pendant le plein (redémarrage payant) ; sinon moteur allumé (tarif standby)
  // Contraintes entre groupes.
  sameRuns: false,      // tous les groupes skient les mêmes itinéraires, les uns après les autres (dans le même ordre ;
                        // un groupe à l'objectif plus élevé peut en skier un ou plusieurs de plus, en fin de liste)
  leadFirst: false,     // (avec sameRuns) c'est toujours le même groupe qui ouvre chaque nouvel itinéraire…
  leadGroup: 0,         // … celui-ci (indice du groupe, typiquement celui du lead guide)
  picnic: false,        // pique-nique commun : tous les groupes se rejoignent au fond d'un même itinéraire
  picnicTime: 12 * 60,  // heure approximative du pique-nique (arrivée du dernier groupe)
  picnicTol: 30,        // tolérance ± (min) sur cette heure
  picnicMin: 45,        // durée du pique-nique (min), une fois tous les groupes arrivés
};
