// Modèle : instance, temps de vol, décodeur (solution -> planning), coût.
//
// Nœuds : 0 = base, 1+r = sommet de la descente r, 1+R+r = fond de la descente r.
// Un seul hélicoptère. Une « rotation » (lift) = l'hélico charge un groupe en o, vole vers d, décharge.
// Le planning d'un groupe : base -> sommet r1 (ski) fond r1 -> sommet r2 ... fond rk -> base.
// Descentes du jour : sous-ensemble des descentes réalisables aujourd'hui (météo, neige, avalanches…) ;
// les indices restent ceux du jeu complet, les algorithmes ne parcourent que inst.dayRuns.
// Exploitation (journée en cours) : nœud supplémentaire 1+2R = position GPS de l'hélico (en vol, hors point connu), et inst.start = état réel
// à l'instant présent (voir js/ops.js) ; le décodeur planifie alors le reste de la journée à partir de cet état.

export const BASE = 0;

/**
 * Temps de vol (min) entre deux points {x, y, alt} : décollage + approche, puis le plus long entre distance et montée.
 * airborne : départ de l'hélico déjà en vol (position GPS) — pas de décollage à compter.
 */
export function flightTime(params, a, b, airborne = false) {
  const h = Math.hypot(a.x - b.x, a.y - b.y), climb = Math.max(0, b.alt - a.alt);
  const t = (airborne ? 0 : params.flightOverhead) + Math.max(h / (params.heliSpeedKmh / 60), climb / params.climbRate);
  return Math.round(t * 10) / 10;
}

// Cache géométrique (WeakMap par dataset) : évite de recalculer la matrice tau (N0×N0) et les tris nearTop
// à chaque appel opsView() ou rebuild() sur 450 itinéraires (390 ms → < 2 ms).
const _geoCache = new WeakMap();

function _paramsGeoKey(p) {
  return `${p.heliSpeedKmh}|${p.climbRate}|${p.flightOverhead}`;
}

function _getBaseGeo(dataset, params) {
  const key = _paramsGeoKey(params);
  let byKey = _geoCache.get(dataset);
  if (!byKey) { byKey = new Map(); _geoCache.set(dataset, byKey); }
  let g = byKey.get(key);
  if (g) return g;
  const runs = dataset.runs;
  const R = runs.length, N0 = 1 + 2 * R;
  const pts0 = [dataset.base, ...runs.map(r => r.top), ...runs.map(r => r.bottom)];
  const tau0 = new Float64Array(N0 * N0);
  const tm = dataset.timeMatrix;
  for (let i = 0; i < N0; i++) {
    const pi = pts0[i], row = i * N0;
    for (let j = 0; j < N0; j++) {
      if (i === j) continue;
      tau0[row + j] = tm ? tm[i][j] : flightTime(params, pi, pts0[j], false);
    }
  }
  const vert = Int32Array.from(runs, r => r.vert);
  const ski = Float64Array.from(runs, r => r.skiMin);
  g = { R, N0, pts0, tau0, vert, ski, nearCache: new Map() };
  if (byKey.size > 6) byKey.clear();
  byKey.set(key, g);
  return g;
}

/** Copie légère d'un jeu de données pour les Web Workers (retire les tracés `path`, 215 Ko → ~50 Ko). */
export function stripDatasetForWorker(dataset) {
  if (!dataset?.runs) return dataset;
  return {
    ...dataset,
    runs: dataset.runs.map(({ path, ...rest }) => rest),
  };
}

/**
 * available : indices des descentes réalisables aujourd'hui (null = toutes).
 * extraPts : points supplémentaires {x, y, alt, airborne?, tauTo?} ajoutés comme nœuds 1+2R+k (position de l'hélico en vol).
 * tauTo : { nœud: minutes } temps de vol imposés depuis ce point (vol en cours : temps restant jusqu'à sa destination) ;
 * extraMin : minutes ajoutées aux autres temps de vol depuis ce point (changement de cap).
 */
export function buildInstance(dataset, params, groups, available = null, extraPts = []) {
  const runs = dataset.runs;
  const baseGeo = _getBaseGeo(dataset, params);
  const { R, N0, pts0, tau0, vert, ski } = baseGeo;
  const nExtra = extraPts.length, N = N0 + nExtra;
  let pts, tau;
  if (nExtra === 0) {
    pts = pts0;
    tau = tau0;
  } else {
    pts = pts0.concat(extraPts);
    tau = new Float64Array(N * N);
    // Copie rapide des N0 lignes de base (O(N0^2) memcpy natif TypedArray.set, < 0.3 ms sur 450 runs)
    for (let i = 0; i < N0; i++) tau.set(tau0.subarray(i * N0, (i + 1) * N0), i * N);
    // Colonnes et lignes supplémentaires (O(N0 * nExtra))
    for (let k = 0; k < nExtra; k++) {
      const idx = N0 + k, ep = extraPts[k], row = idx * N, air = !!ep.airborne, ex = ep.extraMin ?? 0;
      for (let j = 0; j < N; j++) {
        if (j === idx) continue;
        const fixed = ep.tauTo?.[j];
        tau[row + j] = fixed != null ? fixed : flightTime(params, ep, pts[j], air) + ex;
        if (j < N0) {
          const fixedRev = pts[j].tauTo?.[idx];
          tau[j * N + idx] = fixedRev != null ? fixedRev : flightTime(params, pts[j], ep, !!pts[j].airborne) + (pts[j].extraMin ?? 0);
        }
      }
    }
  }
  const targets = groups.map(g => g.target ?? Math.round(g.packageM / g.days));
  const open = new Uint8Array(R).fill(available ? 0 : 1);
  if (available) for (const r of available) if (r >= 0 && r < R) open[r] = 1;
  const dayRuns = Int32Array.from([...runs.keys()].filter(r => open[r]));

  // Cache nearTop sur les nœuds de base (base + fonds) par sélection de descentes du jour.
  const dayKey = dayRuns.length === R ? 'ALL' : dayRuns.join(',');
  let baseNear = baseGeo.nearCache.get(dayKey);
  if (!baseNear) {
    baseNear = new Array(N0);
    const tmp = Array.from(dayRuns);
    baseNear[0] = Int32Array.from(tmp.slice().sort((a, b) => tau0[1 + a] - tau0[1 + b]));
    for (let r = 0; r < R; r++) {
      const i = 1 + R + r, row = i * N0;
      baseNear[i] = Int32Array.from(tmp.slice().sort((a, b) => tau0[row + 1 + a] - tau0[row + 1 + b]));
    }
    if (baseGeo.nearCache.size > 4) baseGeo.nearCache.clear();
    baseGeo.nearCache.set(dayKey, baseNear);
  }
  let nearTop = baseNear;
  if (nExtra > 0) {
    nearTop = baseNear.slice();
    const tmp = Array.from(dayRuns);
    for (let k = 0; k < nExtra; k++) {
      const i = N0 + k, row = i * N;
      nearTop[i] = Int32Array.from(tmp.slice().sort((a, b) => tau[row + 1 + a] - tau[row + 1 + b]));
    }
  }
  return { dataset, params, groups, R, N, pts, tau, vert, ski, targets, nearTop, open, dayRuns };
}

export const top = (inst, r) => 1 + r;
export const bottom = (inst, r) => 1 + inst.R + r;

export function nodeLabel(inst, n) {
  if (n === 0) return 'Base';
  if (n <= inst.R) return 'Sommet ' + inst.dataset.runs[n - 1].code;
  if (n <= 2 * inst.R) return 'Fond ' + inst.dataset.runs[n - 1 - inst.R].code;
  return 'Position hélico';
}

/**
 * Comment l'hélico occupe un temps mort de `gap` minutes avant un chargement en o.
 * started = l'hélico a déjà quitté la base ce jour-là (avant : il attend moteur coupé).
 * Renvoie le coût et le type d'attente : 'parked' (moteur coupé là où il est : base, gratuit avant le 1er départ,
 * sinon un redémarrage), 'parkedPickup' (vol vers o, coupure au point de reprise, redémarrage avant le chargement),
 * 'standby' (≤ maxStandby), 'loiter' (vol d'attente + standby), 'viaBase' (retour base, coupure, redémarrage, retour).
 * Le démarrage du 1er départ du jour est compté à part (startCost).
 */
export function waitPlan(inst, loc, started, o, gap) {
  const p = inst.params, N = inst.N, tau = inst.tau, restart = p.heliStartCost ?? 0;
  if (gap <= 1e-9) return { kind: 'none', cost: 0, standby: 0, loiter: 0, extraFly: 0 };
  if (loc === BASE && !started) return { kind: 'parked', cost: 0, standby: 0, loiter: 0, extraFly: 0 };
  const sb = Math.min(gap, p.maxStandby), lo = gap - sb;
  const run = lo > 1e-9 ? { kind: 'loiter', cost: p.standbyRate * sb + p.flyRate * lo, standby: sb, loiter: lo, extraFly: 0 }
    : { kind: 'standby', cost: p.standbyRate * gap, standby: gap, loiter: 0, extraFly: 0 };
  if (restart >= run.cost) return run;                           // couper le moteur coûte un redémarrage
  if (p.allowBaseShutdown && loc === BASE) return { kind: 'parked', cost: restart, standby: 0, loiter: 0, extraFly: 0 };
  if (p.allowFieldShutdown || (p.allowBaseShutdown && o === BASE)) return { kind: 'parkedPickup', cost: restart, standby: 0, loiter: 0, extraFly: 0 };
  if (lo > 1e-9 && p.allowBaseShutdown && o !== BASE) {
    const extra = tau[loc * N] + tau[o] - tau[loc * N + o], c = p.flyRate * extra + restart;
    if (extra < gap - 1e-9 && c < run.cost) return { kind: 'viaBase', cost: c, standby: 0, loiter: 0, extraFly: extra };
  }
  return run;
}

/** L'hélico peut couper le moteur pendant le temps mort avant un chargement (hors 1er départ du jour). */
export const canShutdown = (p, loc, o = -1) => !!p.allowFieldShutdown || (!!p.allowBaseShutdown && (loc === BASE || o === BASE));

/** Démarrage moteur dû par une rotation : le 1er départ du jour. */
export const startCost = (inst, started) => (started ? 0 : inst.params.heliStartCost ?? 0);

// Pénalités (solutions infaisables) : forfait fixe + proportionnel, pour rester comparables pendant la recherche.
export const SHORTFALL_PENALTY = { fixed: 1500, perUnit: 20 };  // par groupe sous l'objectif, par m manquant
export const LATE_PENALTY = { fixed: 1500, perUnit: 200 };      // par groupe en retard, par min de retard
export const WAIT_PENALTY = { fixed: 1500, perUnit: 100 };        // par attente client > max, par min de dépassement
export const CLOSED_PENALTY = 5000;                                // par passage sur une descente hors du jour
export const REPEAT_PENALTY = 5000;                                // par descente refaite par le même groupe dans la journée
export const FUEL_PENALTY = { fixed: 1500, perUnit: 100 };         // vol sans plein au-delà de l'autonomie, par min de dépassement
export const PICNIC_PENALTY = { fixed: 1500, perUnit: 100 };       // pique-nique après la fenêtre, par min de retard
export const PICNIC_MISS_PENALTY = 20000;                          // par groupe absent du pique-nique
export const LEAD_PENALTY = 5000;                                  // par itinéraire ouvert par un autre groupe que celui de tête
const VISIT_MARGIN = 10;     // min : passage base d'un groupe, marge pour la reprise au fond (l'hélico peut être occupé)
const VISIT_BOOST = 60;      // min : priorité du groupe qui doit rentrer à la base (passage demandé)

/**
 * Exploitation : nombre de modifications d'un plan par rapport au plan de référence (le précédent).
 * Par groupe : descentes ajoutées ou retirées (le plus grand des deux), +1 si la prochaine descente change.
 */
export function planChanges(seq, ref) {
  let n = 0;
  for (let g = 0; g < seq.length; g++) {
    const a = seq[g], b = ref[g] ?? [];
    let add = 0, rem = 0;
    for (const r of a) if (!b.includes(r)) add++;
    for (const r of b) if (!a.includes(r)) rem++;
    n += Math.max(add, rem) + (a[0] !== b[0] ? 1 : 0);
  }
  return n;
}

/**
 * Stabilité étendue (exploitation) : intègre les réordonnancements internes et normalise en mode convoi
 * pour éviter l'inertie G× quand la liste commune change d'un itinéraire.
 */
export function planChangesFull(seq, ref, params = null) {
  let n = planChanges(seq, ref);
  let orderDiff = 0;
  for (let g = 0; g < seq.length; g++) {
    const a = seq[g], b = ref[g] ?? [];
    const m = Math.min(a.length, b.length);
    for (let k = 1; k < m; k++) if (a[k] !== b[k] && b.includes(a[k])) orderDiff += 0.25;
  }
  n += orderDiff;
  if (params?.sameRuns && seq.length > 1) {
    const active = seq.filter((q, g) => q.length > 0 || (ref[g]?.length ?? 0) > 0).length;
    if (active > 1) n /= active;
  }
  return n;
}

/**
 * Ravitaillement (plein à la base) : paramètres normalisés, null si l'autonomie n'est pas limitée (0).
 * max : autonomie, minutes de vol au plus entre deux pleins (retour à la base compris) ;
 * dur : durée du plein ; off : moteur coupé pendant le plein (redémarrage payant), sinon moteur allumé (tarif standby).
 */
export function refuelParams(p) {
  if (!(p.autonomyMin > 0)) return null;
  return { max: p.autonomyMin, dur: Math.max(0, p.refuelMin ?? 0), off: p.refuelEngineOff !== false };
}

/**
 * Mêmes itinéraires pour tous les groupes, les uns après les autres (params.sameRuns) : { lead } — lead = groupe qui
 * ouvre toujours chaque nouvel itinéraire (params.leadFirst), -1 sinon. null si la contrainte est inactive.
 */
export function convoyParams(p, G) {
  if (!p.sameRuns) return null;
  const l = Math.round(+p.leadGroup);
  return { lead: p.leadFirst && l >= 0 && l < G ? l : -1 };
}

/**
 * Pique-nique commun (params.picnic) : tous les groupes se rejoignent au fond d'un même itinéraire (le dernier skié avant
 * le pique-nique, choisi par l'optimisation). T : heure approximative, tol : tolérance ±, dur : durée une fois tous arrivés.
 * null si la contrainte est inactive.
 */
export function picnicParams(p) {
  if (!p.picnic) return null;
  return { T: p.picnicTime ?? 720, tol: Math.max(0, p.picnicTol ?? 30), dur: Math.max(0, p.picnicMin ?? 45) };
}

// Décodeur : la boucle interne (chaque groupe à chaque étape) n'alloue aucun objet — c'est ~85 % du temps du recuit, et
// les petits objets { s, start, w… } et { kind, cost… } occupaient le ramasse-miettes. waitCost / option renvoient leurs
// résultats secondaires dans des variables du module (décodage synchrone, jamais réentrant).
let wLoiter = 0, wExtra = 0;
/** waitPlan(inst, loc, started, o, gap).cost sans allocation ; vol d'attente et détour dans wLoiter / wExtra. */
function waitCost(p, N, tau, restart, loc, started, o, gap) {
  wLoiter = 0; wExtra = 0;
  if (gap <= 1e-9 || (loc === BASE && !started)) return 0;
  const sb = Math.min(gap, p.maxStandby), lo = gap - sb;
  const runLo = lo > 1e-9 ? lo : 0, runCost = lo > 1e-9 ? p.standbyRate * sb + p.flyRate * lo : p.standbyRate * gap;
  if (restart >= runCost) { wLoiter = runLo; return runCost; }
  if ((p.allowBaseShutdown && (loc === BASE || o === BASE)) || p.allowFieldShutdown) return restart;
  if (lo > 1e-9 && p.allowBaseShutdown && o !== BASE) {
    const extra = tau[loc * N] + tau[o] - tau[loc * N + o], c = p.flyRate * extra + restart;
    if (extra < gap - 1e-9 && c < runCost) { wExtra = extra; return c; }
  }
  wLoiter = runLo; return runCost;
}
let oStart = 0, oCost = 0, oFuel = 0, oOver = 0, oGap = 0, oUrg = 0;
/**
 * Rotation du groupe (au nœud o, prêt à `ready`) depuis l'hélico en (hl, ht, hs) : renvoie le score du décodeur ;
 * début du chargement, coût marginal, vol depuis le dernier plein, dépassement d'autonomie, temps mort et bonus d'urgence
 * dans o*.
 */
function option(p, N, tau, restart, rf, o, ready, gr, prioG, lam, urg, visitBase, fl, back, hl, ht, hs, cost0, fuel0) {
  const dh = tau[hl * N + o];
  const a = ht + dh;
  const start = a > ready ? a : ready;
  const wc = waitCost(p, N, tau, restart, hl, hs, o, start - a);
  const c = cost0 + p.flyRate * dh + wc + (hs ? 0 : restart) + p.clientWaitPenalty * (start - gr);
  let s = start + prioG + lam * c / p.flyRate;
  // Échéance d'attente client : on sert en priorité les groupes proches de la limite.
  oUrg = p.maxClientWait > 0 && o !== BASE ? urg * Math.max(0, start - gr - 0.5 * p.maxClientWait) : 0;
  s -= oUrg;
  if (visitBase) s -= VISIT_BOOST;                        // passage base du groupe : le ramener dès qu'il est prêt
  oFuel = fuel0 + dh + wLoiter + wExtra + fl;             // minutes de vol après la rotation (sans le retour)
  oStart = start; oCost = c; oOver = rf ? Math.max(0, oFuel + back - rf.max) : 0; oGap = start - a;
  return s;
}

/**
 * Décodeur glouton événementiel (un seul hélicoptère).
 * sol = { seq: number[][] (descentes par groupe), prio: number[] (min), lambda: number, urgency: number, fuelGain: number }
 * À chaque étape, l'hélico sert le groupe qui minimise
 *   début du chargement + prio[g] + lambda * (coût marginal / tarif vol) − urgence (attente client proche du max),
 * puis on « exécute » la rotation. Renvoie le coût et, si record, la liste des rotations.
 * Ravitaillement : le plein se fait à la base, hélico vide, en allant chercher le groupe suivant (avant qu'il embarque),
 * à n'importe quel moment. Obligatoire avant une rotation qui, retour à la base compris, dépasserait l'autonomie ;
 * sinon retenu s'il est assez intéressant : bonus fuelGain (min, réglé par le recuit) × part de l'autonomie consommée.
 * Groupe de tête (params.sameRuns + leadFirst) : un autre groupe n'est déposé au sommet d'un itinéraire qu'une fois le
 * groupe de tête déposé sur celui-ci (sinon, faute d'autre choix, rotation pénalisée). Les séquences « mêmes itinéraires »
 * sont construites par le solveur (préfixes d'une même liste, voir convoySeqs dans js/solver.js).
 * Pique-nique (params.picnic) : sol.pkRun = itinéraire au fond duquel tous les groupes se rejoignent. Chaque groupe y
 * arrive au plus tôt à T − tol (dépose retardée au besoin) ; arrivé, il attend les autres ; quand tous y sont (P = dernière
 * arrivée), le pique-nique dure dur minutes, puis les groupes repartent. Pénalités : P > T + tol, groupe sans pkRun.
 */
export function decode(inst, sol, record = false) {
  const p = inst.params, N = inst.N, tau = inst.tau, R = inst.R, st = inst.start;
  const G = sol.seq.length;
  let hT = p.dayStart, hL = BASE, hStarted = false;      // hélico : libre à hT, au nœud hL, moteur déjà démarré ?
  // Tableaux de travail réutilisés d'un décodage à l'autre (gardés sur l'instance).
  let B = inst._decodeBuf;
  if (!B || B.G !== G) B = inst._decodeBuf = { G, gK: new Int32Array(G), gReady: new Float64Array(G), gLoc: new Int32Array(G),
    gDone: new Uint8Array(G), gVert: new Float64Array(G), gEnd: new Float64Array(G), occEnd: new Float64Array(R),
    opened: new Uint8Array(R), pkState: new Int8Array(G), pkK: new Int32Array(G), pkArr: new Float64Array(G), pkAllow: new Float64Array(G) };
  const gK = B.gK.fill(0), gReady = B.gReady.fill(p.dayStart), gLoc = B.gLoc.fill(0);
  const gDone = B.gDone.fill(0), gVert = B.gVert.fill(0), gEnd = B.gEnd.fill(p.dayStart);
  const occEnd = B.occEnd.fill(-1e9);
  const restart = p.heliStartCost ?? 0;
  const lam = sol.lambda ?? 1, prio = sol.prio, urg = sol.urgency ?? 1;
  let cost = 0, clientWait = 0, pending = 0, waitPen = 0, waitExcess = 0, closed = 0, repeats = 0, stopLate = 0, visitLate = 0;
  // Ravitaillement : fuel = minutes de vol depuis le dernier plein ; fuelOver : vol au-delà de l'autonomie.
  const rf = refuelParams(p), fuelGain = rf ? sol.fuelGain ?? 10 : 0;
  let fuel = st?.heli.fuel ?? 0, fuelOver = 0, refuels = 0;
  // Passage à la base demandé pour un groupe (exploitation) : { by (arrivée à la base au plus tard), dur (pause) }.
  const gVisit = new Array(G).fill(null);
  const lifts = record ? [] : null;
  // Journée en cours : état de départ (hélico, groupes, descentes occupées), descente imposée en tête de séquence,
  // passage base demandé (stop.by : arrivée à la base au plus tard, stop.dur : durée moteur coupé).
  // carry : groupe déjà à bord dont la destination est à choisir (itinéraire fermé en vol…) : servi en premier, depuis la
  // position de l'hélico (nœud st.heli.loc), sans chargement.
  let seqs = sol.seq, stop = null, carry = -1;
  if (st) {
    carry = st.heli.carry ?? -1;
    hT = st.heli.t; hL = st.heli.loc; hStarted = !!st.heli.started; stop = st.heli.stop ?? null;
    seqs = new Array(G);
    for (let g = 0; g < G; g++) {
      const sg = st.groups[g];
      gReady[g] = sg.ready; gLoc[g] = sg.loc; gVert[g] = sg.vert; gEnd[g] = sg.end ?? sg.ready; gDone[g] = sg.done ? 1 : 0;
      seqs[g] = sg.noMore ? [] : sg.next >= 0 ? [sg.next, ...sol.seq[g]] : sol.seq[g];
      if (sg.visit && !sg.done) gVisit[g] = sg.visit;
    }
    for (const [r, until] of st.occ) if (until > occEnd[r]) occEnd[r] = until;
  }
  for (let g = 0; g < G; g++) {
    if (gDone[g]) continue;
    if (seqs[g].length === 0 && gLoc[g] === BASE) gDone[g] = 1; else pending++;
  }
  // Groupe de tête : itinéraires qu'il a déjà ouverts (journée en cours : skiés ou en cours). Plus de contrainte s'il a fini.
  const cv = convoyParams(p, G);
  let lead = cv ? cv.lead : -1, leadViol = 0;
  if (lead >= 0 && (gDone[lead] || st?.groups[lead].noMore)) lead = -1;
  const opened = lead >= 0 ? B.opened.fill(0) : null;
  if (opened && st) { const sk = st.groups[lead].skied; for (let r = 0; r < R; r++) if (sk[r]) opened[r] = 1; }
  // Pique-nique : pkState 0 = pas encore arrivé (pique-nique après la rotation d'indice pkK), 1 = arrivé, attend les
  // autres (depuis pkArr), 2 = hors pique-nique (fait, ou groupe qui ne participe pas).
  const pk = picnicParams(p), sp = st?.picnic;
  const pkOn = !!pk && !sp?.done;
  const pkState = B.pkState.fill(2), pkK = B.pkK.fill(-1), pkArr = B.pkArr, pkAllow = B.pkAllow.fill(0);
  const pkRun = pkOn ? (sp && sp.run >= 0 ? sp.run : sol.pkRun ?? -1) : -1;
  const pkNext = record && pkOn ? new Array(G).fill(null) : null;   // pique-nique à noter sur la rotation suivante
  let pkMiss = 0, pkLate = 0, pkWait = 0, picnic = null;
  const pkGain = sol.pkGain ?? 10;
  // Une descente = un seul groupe à la fois : sauf entre groupes qui se suivent (mêmes itinéraires) et sur l'itinéraire
  // du pique-nique, où ils se rejoignent — ils se suivent alors d'au moins une rotation d'hélico (≥ chargement +
  // déchargement), soit quelques minutes.
  const excl = !!p.exclusiveRuns && !p.sameRuns;
  if (pkOn) {
    for (let g = 0; g < G; g++) {
      if (gDone[g] || st?.groups[g].noMore) continue;
      const a = sp?.arrived?.[g];
      if (a != null) { pkState[g] = 1; pkArr[g] = a; pkWait++; continue; }
      const i = pkRun >= 0 ? seqs[g].indexOf(pkRun) : -1;
      if (i < 0) { pkMiss++; continue; }
      pkState[g] = 0; pkK[g] = i;
    }
  }
  /** Tous les groupes attendus sont arrivés (force : on n'attend plus personne) : le pique-nique commence. */
  const pkRelease = (force = false) => {
    if (!pkWait) return;
    let P = -Infinity, first = Infinity;
    for (let g = 0; g < G; g++) {
      if (pkState[g] === 0 && !gDone[g] && !force) return;
      if (pkState[g] === 1) { if (pkArr[g] > P) P = pkArr[g]; if (pkArr[g] < first) first = pkArr[g]; }
    }
    // Après le pique-nique, l'hélico reprend les groupes un par un : l'attente au fond tolérée est allongée de l'écart
    // entre la première et la dernière arrivée (ils sont repartis comme ils sont arrivés).
    const end = P + pk.dur, spread = P - first;
    pkLate += Math.max(0, P - pk.T - pk.tol);
    picnic = { run: pkRun, start: P, end, node: 1 + R + pkRun, first };
    for (let g = 0; g < G; g++) if (pkState[g] === 1) {
      pkState[g] = 2; if (gReady[g] < end) gReady[g] = end;
      pkAllow[g] = spread;
      if (pkNext) pkNext[g] = { t0: pkArr[g], t1: end, spread };
    }
    pkWait = 0;
  };
  if (pkOn) pkRelease();
  /** Passage base demandé fait à l'instant `at` (hélico à la base) : arrêt moteur coupé, puis redémarrage. */
  const doStop = (at) => {
    if (record) lifts.push({ group: -1, from: BASE, to: BASE, start: at, end: at + stop.dur, run: -1, stop: true });
    stopLate += Math.max(0, at - stop.by);
    if (rf && fuel + tau[hL * N] > rf.max + 1e-9) fuelOver += fuel + tau[hL * N] - rf.max;
    hL = BASE; hT = at + stop.dur; hStarted = false; stop = null; fuel = 0;   // passage base : le plein est fait
  };

  while (pending > 0) {
    let bS = Infinity, bg = -1, bStart = 0, bC = 0, bStop = -1, bD = BASE, bVisit = false, bRef = -1, bFuel = 0;
    let bHl = BASE, bHs = false, bGap = 0, bViol = false;  // d'où part l'hélico pour la rotation retenue (attente : record)
    // 2e passage (aucun groupe disponible) : itinéraire pas encore ouvert par le groupe de tête accepté, pénalisé ;
    // 3e : pique-nique commencé sans attendre les absents (garde-fou).
    for (let pass = 0; pass < 3 && bg < 0; pass++) {
    if (pass === 2) { if (pkOn) pkRelease(true); else break; }
    for (let g = 0; g < G; g++) {
      if (gDone[g] || (carry >= 0 && g !== carry) || pkState[g] === 1) continue;
      const o = gLoc[g], seq = seqs[g], k = gK[g], lm = g === carry ? 0 : p.loadMin;
      let d = k < seq.length ? 1 + seq[k] : BASE;
      let fl = tau[o * N + d];
      let ready = gReady[g], visit = false;
      if (d !== BASE && excl && d - 1 !== pkRun) ready = Math.max(ready, occEnd[d - 1] - lm - fl);
      if (gVisit[g] && d !== BASE) {
        // Passage base du groupe : fait maintenant si, après la descente suivante, le groupe arriverait trop tard à la base.
        const r = d - 1, a0 = Math.max(ready, hT + tau[hL * N + o]);
        const atBase = a0 + lm + fl + p.unloadMin + inst.ski[r] + VISIT_MARGIN + p.loadMin + tau[(1 + R + r) * N];
        if (atBase > gVisit[g].by + 1e-9) { d = BASE; fl = tau[o * N]; ready = gReady[g]; visit = true; }
      }
      // Groupe de tête : itinéraire pas encore ouvert par lui (sauf descente imposée par le pilote, groupe à bord).
      const viol = !!opened && g !== lead && g !== carry && d !== BASE && !opened[d - 1] && !(st && k === 0 && st.groups[g].next === d - 1);
      if (viol && pass === 0) continue;
      // Rotation vers l'itinéraire du pique-nique : arrivée au fond au plus tôt à T − tol. Retardée par là, elle n'est pas
      // urgente (le bonus d'urgence, qui croît avec l'attente, ferait sinon attendre l'hélico au lieu de servir les autres).
      let urgG = urg;
      if (pkState[g] === 0 && k === pkK[g] && d !== BASE) {
        const rel = pk.T - pk.tol - (lm + fl + p.unloadMin + inst.ski[d - 1]);
        if (rel > ready) { ready = rel; if (rel > hT + tau[hL * N + o]) urgG = 0; }
      }
      let hl = hL, ht = hT, hs = hStarted, pre = 0, stopAt = -1;
      if (stop && g !== carry) {
        // Passage base demandé : repoussé tant que la rotation et le retour à la base tiennent avant l'échéance,
        // sinon fait d'abord (vol vers la base, arrêt moteur coupé, redémarrage).
        const a0 = ht + tau[hl * N + o], end0 = (a0 > ready ? a0 : ready) + p.loadMin + fl + p.unloadMin;
        if (end0 + tau[d * N] > stop.by + 1e-9) {
          stopAt = ht + tau[hl * N]; pre = p.flyRate * tau[hl * N];
          ht = stopAt + stop.dur; hl = BASE; hs = false;
        }
      }
      const back = tau[d * N], f0 = stopAt >= 0 ? 0 : fuel;   // vol depuis le dernier plein (passage base = plein)
      // Pique-nique : priorité aux groupes qui ont encore le plus de descentes à faire avant (arrivées resserrées).
      const gr = gReady[g], visitBase = !!gVisit[g] && d === BASE;
      const prioG = (prio ? prio[g] : 0) - (pkState[g] === 0 ? pkGain * (pkK[g] - k) : 0);
      let s1 = option(p, N, tau, restart, rf, o, ready, gr, prioG, lam, urgG, visitBase, fl, back, hl, ht, hs, pre, f0);
      let st1 = oStart, c1 = oCost, fu1 = oFuel, ov1 = oOver, gap1 = oGap, hl1 = hl, hs1 = hs, ref1 = -1;
      const u1 = oUrg;
      // Pas de plein d'abord tant que le vol depuis le dernier plein ne dépasse pas le retour à la base (l'hélico vient
      // d'en partir : il n'y regagnerait presque rien) — sinon, à peine reparti, il ferait demi-tour pour un autre plein.
      if (rf && g !== carry && stopAt < 0 && (ov1 > 1e-9 ? f0 > 1e-9 : f0 > tau[hl * N] + 1e-9)) {
        // Plein d'abord : vol vers la base (s'il n'y est pas), plein, puis vers le groupe. Obligatoire si la rotation ne
        // tient pas dans l'autonomie ; sinon retenu s'il est assez intéressant (bonus d'autant plus fort que le réservoir
        // est entamé).
        const dB = tau[hl * N], at = ht + dB;
        // Le plein retarde la reprise : il ne doit pas rendre le groupe plus urgent (avec urgency > 1, le bonus d'urgence
        // croît plus vite que l'heure de reprise, et un plein inutile serait préféré, puis refait juste après — boucle).
        let s2 = option(p, N, tau, restart, rf, o, ready, gr, prioG, lam, urgG, visitBase, fl, back,
          BASE, at + rf.dur, !rf.off, pre + p.flyRate * dB + (rf.off ? 0 : p.standbyRate * rf.dur), 0);
        s2 += oUrg - u1;
        if (ov1 > 1e-9 ? oOver < ov1 - 1e-9 : s2 - fuelGain * f0 / rf.max < s1) {
          s1 = s2; st1 = oStart; c1 = oCost; fu1 = oFuel; ov1 = oOver; gap1 = oGap; hl1 = BASE; hs1 = !rf.off; ref1 = at;
        }
      }
      if (s1 < bS) { bS = s1; bg = g; bStart = st1; bC = c1; bStop = stopAt; bD = d; bVisit = visit; bRef = ref1; bFuel = fu1; bHl = hl1; bHs = hs1; bGap = gap1; bViol = viol; }
    }
    }
    if (bg < 0) break;                                       // garde-fou : plus aucun groupe à servir
    if (bViol) leadViol++;
    const g = bg, o = gLoc[g], seq = seqs[g], k = gK[g], d = bD, carried = g === carry, lm = carried ? 0 : p.loadMin;
    carry = -1;
    const fl = tau[o * N + d];
    const end = bStart + lm + fl + p.unloadMin;
    if (bStop >= 0) doStop(bStop);
    if (bRef >= 0) {                                         // plein à la base avant d'aller chercher le groupe
      const fb = fuel + tau[hL * N];
      if (fb > rf.max + 1e-9) fuelOver += fb - rf.max;
      refuels++;
      if (record) lifts.push({ group: -1, from: BASE, to: BASE, start: bRef, end: bRef + rf.dur, run: -1, refuel: true, engineOff: rf.off, flown: fb });
    }
    fuel = bFuel;
    cost += bC - p.clientWaitPenalty * (bStart - gReady[g])
      + p.standbyRate * (lm + p.unloadMin) + p.flyRate * fl;
    clientWait += bStart - gReady[g];
    const maxW = p.maxClientWait + pkAllow[g];             // après le pique-nique : départs échelonnés
    pkAllow[g] = 0;
    if (p.maxClientWait > 0 && o !== BASE && bStart - gReady[g] > maxW + 1e-9) {   // départs du matin échelonnés
      const ex = bStart - gReady[g] - maxW;
      waitExcess += ex; waitPen += WAIT_PENALTY.fixed + WAIT_PENALTY.perUnit * ex;
    }
    const pause = bVisit ? gVisit[g].dur : 0;
    if (record) {
      lifts.push({ group: g, from: o, to: d, start: bStart, end, run: d === BASE ? -1 : d - 1, wait: waitPlan(inst, bHl, bHs, o, bGap), readyAt: gReady[g], ...(bVisit ? { visit: true, pause } : {}), ...(carried ? { carry: true } : {}),
        ...(pkNext?.[g] ? { picnic: pkNext[g] } : {}) });
      if (pkNext) pkNext[g] = null;
    }
    hT = end; hL = d; hStarted = true;
    if (d === BASE && stop) doStop(end);                     // l'hélico est à la base : l'arrêt demandé se fait maintenant
    if (d === BASE && gVisit[g]) { visitLate += Math.max(0, end - p.unloadMin - gVisit[g].by); gVisit[g] = null; }
    if (bVisit && k < seq.length) { gLoc[g] = BASE; gReady[g] = end + pause; gEnd[g] = end; }   // pause, puis il repart
    else if (d === BASE) { gDone[g] = 1; gEnd[g] = end; pending--; }
    else {
      const r = d - 1;
      if (!inst.open[r]) closed++;
      // Un groupe ne refait pas la même descente, sauf la descente suivante imposée par le pilote (sur demande).
      if ((k > 0 && seq.lastIndexOf(r, k - 1) >= 0) || (st && st.groups[g].skied[r] && !(k === 0 && st.groups[g].next === r))) repeats++;
      gVert[g] += inst.vert[r];
      gReady[g] = end + inst.ski[r];
      gLoc[g] = 1 + R + r;
      occEnd[r] = end + inst.ski[r];
      gK[g] = k + 1;
      if (opened && g === lead) opened[r] = 1;
      if (pkState[g] === 0 && k === pkK[g]) { pkState[g] = 1; pkArr[g] = gReady[g]; pkWait++; }
    }
    if (pkWait) pkRelease();
  }
  // Passage base encore dû (plus de rotation) : au retour à la base.
  if (stop) { cost += p.flyRate * tau[hL * N]; doStop(hT + tau[hL * N]); }
  // Retour de l'hélico à la base (dans l'autonomie depuis le dernier plein).
  if (rf && fuel + tau[hL * N] > rf.max + 1e-9) fuelOver += fuel + tau[hL * N] - rf.max;
  cost += p.flyRate * tau[hL * N];
  cost += p.clientWaitPenalty * clientWait;

  let shortfall = 0, late = 0, penalty = waitPen + CLOSED_PENALTY * closed + REPEAT_PENALTY * repeats;
  for (let g = 0; g < G; g++) {
    const sf = inst.targets[g] - gVert[g], lt = gEnd[g] - p.dayEnd;
    if (sf > 1e-9) { shortfall += sf; penalty += SHORTFALL_PENALTY.fixed + SHORTFALL_PENALTY.perUnit * sf; }
    if (lt > 1e-9) { late += lt; penalty += LATE_PENALTY.fixed + LATE_PENALTY.perUnit * lt; }
  }
  if (stopLate > 1e-9) penalty += LATE_PENALTY.fixed + LATE_PENALTY.perUnit * stopLate;
  if (visitLate > 1e-9) penalty += LATE_PENALTY.fixed + LATE_PENALTY.perUnit * visitLate;
  if (fuelOver > 1e-9) penalty += FUEL_PENALTY.fixed + FUEL_PENALTY.perUnit * fuelOver;
  if (pkLate > 1e-9) penalty += PICNIC_PENALTY.fixed + PICNIC_PENALTY.perUnit * pkLate;
  penalty += PICNIC_MISS_PENALTY * pkMiss + LEAD_PENALTY * leadViol;
  // Stabilité (exploitation) : chaque modification du plan précédent coûte changePenalty ; un nouveau plan n'est retenu
  // que s'il fait gagner davantage.
  const change = inst.ref && p.changePenalty > 0 ? p.changePenalty * planChanges(sol.seq, inst.ref) : 0;
  return { cost, penalty, change, f: cost + penalty + change, shortfall, late, stopLate, visitLate, feasible: shortfall < 1e-6 && late < 1e-6 && waitExcess < 1e-6 && !closed && !repeats && stopLate < 1e-6 && visitLate < 1e-6 && fuelOver < 1e-6 && pkLate < 1e-6 && !pkMiss && !leadViol, lifts, clientWait, waitExcess, closed, repeats, fuelOver, refuels,
    picnic, pkLate, pkMiss, leadViol };
}

/**
 * Construit le planning détaillé (segments) à partir d'une liste de rotations {group, from, to, start}
 * (ou de passages base {stop: true, start, end}) — utilisé pour l'heuristique ET pour la solution MILP.
 * heliSeg : segments de l'hélico ; groupSeg[g] : segments du groupe g.
 */
export function buildSchedule(inst, lifts) {
  const p = inst.params, N = inst.N, tau = inst.tau, R = inst.R, G = inst.groups.length;
  const heliSeg = [];
  const groupSeg = Array.from({ length: G }, () => []);
  const totals = { fly: 0, flyLoaded: 0, standby: 0, loiter: 0, service: 0, parked: 0, starts: 0, refuels: 0, refuel: 0, refuelHot: 0 };
  const st = inst.start;                               // journée en cours : on part de l'état réel

  let t = st ? st.heli.t : p.dayStart, loc = st ? st.heli.loc : BASE, started = st ? !!st.heli.started : false;
  const started0 = started;
  const push = (type, t0, t1, from, to, extra = {}) => { if (t1 - t0 > 1e-9 || type === 'flight' || type === 'refuel') heliSeg.push({ type, t0, t1, from, to, ...extra }); };
  const evPrio = (l) => (l.stop ? 0 : l.refuel ? 1 : 2);
  for (const l of [...lifts].sort((a, b) => (a.start - b.start) || (evPrio(a) - evPrio(b)))) {
    if (l.stop) {                                     // passage base demandé : vol vers la base, arrêt moteur coupé
      const dh = tau[loc * N];
      if (loc !== BASE) push('flight', t, t + dh, loc, BASE);
      push('parked', l.start, l.end, BASE, BASE, { stop: true });
      totals.fly += dh; totals.parked += l.end - l.start;
      t = l.end; loc = BASE; started = false;
      continue;
    }
    if (l.refuel) {                                   // plein : vol vers la base, plein (moteur coupé ou allumé)
      const dh = tau[loc * N];
      if (loc !== BASE) push('flight', t, t + dh, loc, BASE);
      push('refuel', l.start, l.end, BASE, BASE, { engineOff: !!l.engineOff });
      totals.fly += dh; totals.refuels++; totals.refuel += l.end - l.start;
      if (!l.engineOff) totals.refuelHot += l.end - l.start;
      t = l.end; loc = BASE; started = !l.engineOff;
      continue;
    }
    const dh = tau[loc * N + l.from];
    const gap = Math.max(0, l.start - (t + dh));
    let w;
    if (l.waitKind && gap > 1e-9) {
      const sb = Math.min(gap, p.maxStandby), lo = Math.max(0, gap - sb);
      if (l.waitKind === 'loiter' || l.waitKind === 'standby') w = { kind: lo > 1e-9 ? 'loiter' : 'standby', standby: sb, loiter: lo, extraFly: 0 };
      else if (l.waitKind === 'parked' && ((loc === BASE && (!started || p.allowBaseShutdown)) || p.allowFieldShutdown)) w = { kind: 'parked', standby: 0, loiter: 0, extraFly: 0 };
      else if (l.waitKind === 'parkedPickup' && (p.allowFieldShutdown || (p.allowBaseShutdown && l.from === BASE))) w = { kind: 'parkedPickup', standby: 0, loiter: 0, extraFly: 0 };
      else if (l.waitKind === 'viaBase' && p.allowBaseShutdown && l.from !== BASE && tau[loc * N] + tau[l.from] - dh < gap - 1e-9) w = { kind: 'viaBase', standby: 0, loiter: 0, extraFly: tau[loc * N] + tau[l.from] - dh };
      else w = waitPlan(inst, loc, started, l.from, gap);
    } else {
      w = waitPlan(inst, loc, started, l.from, gap);
    }
    if (w.kind === 'parked') {
      push('parked', t, l.start - dh, loc, loc);
      if (dh > 0) push('flight', l.start - dh, l.start, loc, l.from);
      totals.parked += l.start - dh - t; totals.fly += dh;
    } else if (w.kind === 'parkedPickup') {               // coupure au point de reprise
      if (dh > 0) push('flight', t, t + dh, loc, l.from);
      push('parked', t + dh, l.start, l.from, l.from);
      totals.fly += dh; totals.parked += l.start - t - dh;
    } else if (w.kind === 'viaBase') {
      const t1 = t + tau[loc * N];
      push('flight', t, t1, loc, BASE);
      const t2 = l.start - tau[l.from];
      push('parked', t1, t2, BASE, BASE);
      push('flight', t2, l.start, BASE, l.from);
      totals.fly += tau[loc * N] + tau[l.from]; totals.parked += t2 - t1;
    } else {
      if (dh > 0) push('flight', t, t + dh, loc, l.from);
      let tt = t + dh;
      if (w.loiter > 0) { push('loiter', tt, tt + w.loiter, l.from, l.from); tt += w.loiter; }
      if (w.standby > 0) { push('standby', tt, tt + w.standby, l.from, l.from); tt += w.standby; }
      totals.fly += dh; totals.loiter += w.loiter; totals.standby += w.standby;
    }
    const fl = tau[l.from * N + l.to], lm = l.carry ? 0 : p.loadMin;   // carry : groupe déjà à bord, pas de chargement
    const tl = l.start + lm, tf = tl + fl, te = tf + p.unloadMin;
    push('load', l.start, tl, l.from, l.from, { group: l.group });
    push('flightLoaded', tl, tf, l.from, l.to, { group: l.group });
    push('unload', tf, te, l.to, l.to, { group: l.group });
    totals.flyLoaded += fl; totals.service += lm + p.unloadMin;
    t = te; loc = l.to; started = true;
  }
  if (loc !== BASE) { push('flight', t, t + tau[loc * N], loc, BASE); totals.fly += tau[loc * N]; }
  // Démarrages moteur : 1er segment hors « base, moteur coupé » (sauf moteur déjà en route), puis après chaque coupure.
  const off = (s) => s.type === 'parked' || (s.type === 'refuel' && s.engineOff);
  heliSeg.forEach((s, k) => { if (!off(s) && (k === 0 ? !started0 : off(heliSeg[k - 1]))) totals.starts++; });

  // Planning des groupes.
  const gVert = new Array(G).fill(0), gEnd = new Array(G).fill(p.dayStart), gWait = new Array(G).fill(0);
  const byGroup = Array.from({ length: G }, () => []);
  for (const l of lifts) if (l.group >= 0) byGroup[l.group].push(l);
  for (let g = 0; g < G; g++) {
    const L = byGroup[g].sort((a, b) => a.start - b.start);
    const sg = st?.groups[g];
    let t = sg ? sg.ready : p.dayStart, loc = sg ? sg.loc : BASE;
    if (sg) { gVert[g] = sg.vert; gEnd[g] = sg.end ?? sg.ready; }
    for (const l of L) {
      if (l.picnic && l.picnic.t1 > t + 1e-9) {        // pique-nique commun (attente des autres comprise), puis il repart
        groupSeg[g].push({ type: 'picnic', t0: t, t1: l.picnic.t1, from: loc, to: loc, start: Math.max(t, l.picnic.t1 - (p.picnicMin ?? 0)) });
        t = l.picnic.t1;
      }
      if (l.start > t + 1e-9) { groupSeg[g].push({ type: 'wait', t0: t, t1: l.start, from: loc, to: loc, ...(l.picnic ? { allow: l.picnic.spread } : {}) }); gWait[g] += l.start - t; }
      const te = l.start + (l.carry ? 0 : p.loadMin) + tau[l.from * N + l.to] + p.unloadMin;
      groupSeg[g].push({ type: 'heli', t0: l.start, t1: te, from: l.from, to: l.to });
      t = te; loc = l.to;
      if (l.visit) {                                   // passage base du groupe : pause, puis il repart
        if (l.pause > 0) groupSeg[g].push({ type: 'pause', t0: te, t1: te + l.pause, from: BASE, to: BASE });
        t = te + l.pause; gEnd[g] = te;
      } else if (l.to !== BASE) {
        const r = l.to - 1;
        groupSeg[g].push({ type: 'ski', t0: t, t1: t + inst.ski[r], from: l.to, to: 1 + R + r, run: r });
        t += inst.ski[r]; loc = 1 + R + r; gVert[g] += inst.vert[r];
      } else gEnd[g] = te;
    }
  }

  const flyMin = totals.fly + totals.flyLoaded + totals.loiter;
  const cost = p.flyRate * flyMin + p.standbyRate * (totals.standby + totals.service + totals.refuelHot) + (p.heliStartCost ?? 0) * totals.starts
    + p.clientWaitPenalty * gWait.reduce((a, b) => a + b, 0);
  return { heliSeg, groupSeg, totals, flyMin, cost, gVert, gEnd, gWait, lifts };
}

/** Séquences de descentes par groupe déduites d'une liste de rotations. */
export function seqFromLifts(G, lifts) {
  const seq = Array.from({ length: G }, () => []);
  for (const l of [...lifts].sort((a, b) => a.start - b.start)) if (l.group >= 0 && l.to !== BASE) seq[l.group].push(l.to - 1);
  return seq;
}

// ------------------------------------------------------------------ distance entre deux plannings (variantes)
// Deux composantes : les descentes choisies (distance de Jaccard sur les couples groupe × descente) et la forme du
// planning (attente de chaque groupe au départ du matin, attente au fond, ordre de service du matin, heure de fin).
// Chaque écart de temps est normalisé : |Δ| / PLAN_SHAPE_SCALE_MIN, plafonné à 1. Distance = poids.runs × Jaccard
// + poids.shape × forme, dans [0, 1]. Deux plannings qui ne diffèrent que de quelques minutes ou par l'ordre de deux
// rotations sont quasi identiques (≈ 0,01–0,03) ; une descente changée pour un groupe vaut ≈ 0,05.
export const PLAN_DIST_WEIGHTS = { runs: 0.5, shape: 0.5 };
export const PLAN_SHAPE_WEIGHTS = { startWait: 1, clientWait: 1, order: 1, end: 1 };
export const PLAN_SHAPE_SCALE_MIN = 30;

/**
 * Profil d'un planning pour la mesure de distance, à partir des rotations décodées (decode(…, true).lifts).
 * pairs : clés g × R + r triées ; startWait[g] : 1re prise en charge − début de journée ; clientWait[g] : attente
 * cumulée au fond (reprise − fin de la descente) ; order : groupes dans l'ordre de leur 1re prise en charge ;
 * end[g] : heure de fin (dernier déchargement) ; first[g] : heure de la 1re prise en charge.
 */
export function planProfile(inst, lifts) {
  const G = inst.groups.length, R = inst.R, p = inst.params, t0 = inst.start ? inst.start.heli.t : p.dayStart;
  const first = new Array(G).fill(Infinity), end = new Array(G).fill(t0), clientWait = new Array(G).fill(0);
  const ready = new Array(G).fill(-1), pairs = [];
  const L = [...lifts].sort((a, b) => a.start - b.start);
  for (const l of L) {
    const g = l.group;
    if (g < 0) continue;
    if (l.start < first[g]) first[g] = l.start;
    if (ready[g] >= 0 && l.from !== BASE) clientWait[g] += Math.max(0, l.start - Math.max(ready[g], l.picnic ? l.picnic.t1 : 0));
    if (l.end > end[g]) end[g] = l.end;
    if (l.to !== BASE && !l.visit) { const r = l.to - 1; pairs.push(g * R + r); ready[g] = l.end + inst.ski[r]; }
    else ready[g] = -1;                              // à la base : pas d'attente « au fond »
  }
  const startWait = first.map(f => (Number.isFinite(f) ? f - t0 : 0));
  const order = [...Array(G).keys()].filter(g => Number.isFinite(first[g])).sort((a, b) => first[a] - first[b] || a - b);
  return { pairs: Int32Array.from(new Set(pairs)).sort(), startWait, clientWait, order, end, first, R, G };
}

/** Distance de Jaccard entre deux listes triées de clés (couples groupe × descente). */
function jaccardSorted(a, b) {
  let i = 0, j = 0, inter = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) { inter++; i++; j++; } else if (a[i] < b[j]) i++; else j++;
  }
  const union = a.length + b.length - inter;
  return union ? 1 - inter / union : 0;
}

/** Écart de forme dans [0, 1] : moyenne pondérée des écarts (temps normalisés, ordre : paires de groupes inversées). */
export function planShapeDistance(a, b, sw = PLAN_SHAPE_WEIGHTS, scale = PLAN_SHAPE_SCALE_MIN) {
  const G = Math.max(a.G, b.G);
  if (!G) return 0;
  const n = (x) => Math.min(1, Math.abs(x) / scale);
  let dS = 0, dW = 0, dE = 0;
  for (let g = 0; g < G; g++) {
    dS += n((a.startWait[g] ?? 0) - (b.startWait[g] ?? 0));
    dW += n((a.clientWait[g] ?? 0) - (b.clientWait[g] ?? 0));
    dE += n((a.end[g] ?? 0) - (b.end[g] ?? 0));
  }
  // Ordre du matin : part des paires de groupes servies dans l'ordre inverse (distance de Kendall normalisée).
  let disc = 0, pairsN = 0;
  const posA = new Array(G).fill(G), posB = new Array(G).fill(G);
  a.order.forEach((g, k) => { posA[g] = k; }); b.order.forEach((g, k) => { posB[g] = k; });
  for (let g = 0; g < G; g++) for (let h = g + 1; h < G; h++) {
    pairsN++;
    if (Math.sign(posA[g] - posA[h]) !== Math.sign(posB[g] - posB[h])) disc++;
  }
  const dO = pairsN ? disc / pairsN : 0;
  const wsum = sw.startWait + sw.clientWait + sw.order + sw.end;
  return wsum > 0 ? (sw.startWait * dS / G + sw.clientWait * dW / G + sw.order * dO + sw.end * dE / G) / wsum : 0;
}

/**
 * Distance entre deux plannings (profils de planProfile), dans [0, 1] : 0 = identiques.
 * weights = { runs, shape } (normalisés) : diversité des descentes ↔ diversité de la forme du planning.
 */
export function planDistance(a, b, weights = PLAN_DIST_WEIGHTS) {
  const wr = weights.runs ?? 0, ws = weights.shape ?? 0, tot = wr + ws;
  if (tot <= 0) return 0;
  return (wr * (wr > 0 ? jaccardSorted(a.pairs, b.pairs) : 0) + ws * (ws > 0 ? planShapeDistance(a, b) : 0)) / tot;
}
