// Vérification indépendante d'un planning : on relit les segments et on contrôle chaque contrainte.
import { BASE, refuelParams, convoyParams, picnicParams } from './model.js';

const EPS = 1e-6;

export function validateSchedule(inst, sch) {
  const p = inst.params, N = inst.N, tau = inst.tau, R = inst.R, G = inst.groups.length;
  const st = inst.start ?? null;
  const segs = sch.heliSeg, checks = [];             // segments de l'hélico (un seul hélicoptère)
  const add = (label, errors) => checks.push({ label, ok: errors.length === 0, errors: errors.slice(0, 6), nErr: errors.length });

  // 1. Continuité temps / lieu de chaque hélico, départ et retour base.
  {
    const e = [];
    let t = st ? st.heli.t : p.dayStart, loc = st ? st.heli.loc : BASE;
    for (const s of segs) {
      if (Math.abs(s.t0 - t) > EPS) e.push(`trou/chevauchement à ${fmt(s.t0)}`);
      if (s.from !== loc) e.push(`téléportation à ${fmt(s.t0)}`);
      t = s.t1; loc = s.to;
    }
    if (loc !== BASE && (segs.length > 0 || !st)) e.push('l’hélico ne rentre pas à la base');
    add('Continuité de la trajectoire de l’hélico (base → … → base)', e);
  }
  // 2. Durées de vol = matrice des temps de vol.
  {
    const e = [];
    for (const s of segs) {
      if ((s.type === 'flight' || s.type === 'flightLoaded') && Math.abs(s.t1 - s.t0 - tau[s.from * N + s.to]) > EPS)
        e.push(`vol ${fmt(s.t0)} : ${(s.t1 - s.t0).toFixed(1)} ≠ ${tau[s.from * N + s.to]}`);
    }
    add('Durées de vol conformes à la matrice des distances', e);
  }
  // 3. Standby ≤ max (segments de standby consécutifs au même endroit fusionnés).
  {
    const e = [];
    let acc = 0;
    for (const s of segs) {
      if (s.type === 'standby') acc += s.t1 - s.t0; else acc = 0;
      if (acc > p.maxStandby + EPS) { e.push(`standby ${acc.toFixed(1)} min à ${fmt(s.t0)}`); acc = -1e9; }
    }
    add(`Standby moteur allumé ≤ ${p.maxStandby} min`, e);
  }
  // 4. Chargement → vol chargé → déchargement, même groupe, durées respectées.
  {
    const e = [];
    const carryG = st?.heli?.carry ?? -1;
    let carryDone = false;
    segs.forEach((s, i) => {
      if (s.type === 'load') {
        if (Math.abs(s.t1 - s.t0 - p.loadMin) > EPS) e.push(`chargement ${fmt(s.t0)} : durée`);
        const f = segs[i + 1], u = segs[i + 2];
        if (!f || f.type !== 'flightLoaded' || f.group !== s.group || !u || u.type !== 'unload' || u.group !== s.group)
          e.push(`${fmt(s.t0)} : chargement non suivi d'un vol chargé + déchargement`);
        else if (Math.abs(u.t1 - u.t0 - p.unloadMin) > EPS) e.push(`déchargement ${fmt(u.t0)} : durée`);
      } else if (s.type === 'flightLoaded' && s.group === carryG && !carryDone && segs[i - 1]?.type !== 'load') {
        carryDone = true;
        const u = segs[i + 1];
        if (!u || u.type !== 'unload' || u.group !== s.group || Math.abs(u.t1 - u.t0 - p.unloadMin) > EPS)
          e.push(`${fmt(s.t0)} : vol carry non suivi d'un déchargement`);
      }
      const alreadyStarted = (st && !!st.heli.started) || segs.slice(0, i).some(x => x.type === 'load' || x.type === 'flightLoaded');
      if (s.type === 'parked' && alreadyStarted) {      // coupure en cours de journée
        const atStop = segs[i - 1]?.type === 'unload' || segs[i + 1]?.type === 'load';     // à une dépose / reprise
        const afterRefuel = segs[i - 1]?.type === 'refuel' && segs[i - 1].engineOff;       // moteur déjà coupé pour le plein
        if (!(p.allowFieldShutdown && atStop) && !(p.allowBaseShutdown && s.from === BASE) && !afterRefuel && !s.stop)
          e.push(`coupure moteur non autorisée (${s.from === BASE ? 'base' : 'hors base'}) à ${fmt(s.t0)}`);
      }
      if (s.type === 'parked' && s.from !== BASE && !alreadyStarted)
        e.push(`moteur coupé hors base à ${fmt(s.t0)}`);
    });
    add(`Chargement ${p.loadMin} min / déchargement ${p.unloadMin} min, 1 groupe à bord`, e);
  }
  // 4b. Ravitaillement : plein à la base, hélico vide ; jamais plus que l'autonomie en vol sans plein (retour base compris).
  const rf = refuelParams(p);
  if (rf || segs.some(s => s.type === 'refuel')) {
    const e = [];
    let flown = st?.heli?.fuel ?? 0, onboard = (st?.heli?.carry ?? -1) >= 0, n = 0;
    for (const s of segs) {
      if (s.type === 'load') onboard = true; else if (s.type === 'unload') onboard = false;
      if (s.type === 'flight' || s.type === 'flightLoaded' || s.type === 'loiter') {
        flown += s.t1 - s.t0;
        if (rf && flown > rf.max + EPS) { e.push(`${flown.toFixed(0)} min de vol sans plein à ${fmt(s.t1)} (max ${rf.max})`); flown = -1e9; }
      }
      if (s.type === 'parked' && s.stop) flown = 0;                       // passage base demandé : plein
      if (s.type !== 'refuel') continue;
      n++;
      if (!rf) { e.push(`plein à ${fmt(s.t0)} alors que l’autonomie n’est pas limitée`); continue; }
      if (s.from !== BASE || s.to !== BASE) e.push(`plein hors de la base à ${fmt(s.t0)}`);
      if (onboard) e.push(`plein avec un groupe à bord à ${fmt(s.t0)}`);
      if (Math.abs(s.t1 - s.t0 - rf.dur) > EPS) e.push(`plein ${fmt(s.t0)} : durée ${(s.t1 - s.t0).toFixed(1)} ≠ ${rf.dur} min`);
      if (!!s.engineOff !== rf.off) e.push(`plein ${fmt(s.t0)} : moteur ${s.engineOff ? 'coupé' : 'allumé'}`);
      flown = 0;
    }
    add(rf ? `Autonomie ${rf.max} min : plein à la base, hélico vide, jamais plus de ${rf.max} min de vol sans plein (${n} plein${n > 1 ? 's' : ''})` : 'Pas de plein (autonomie non limitée)', e);
  }
  // 5. Cohérence groupes : chaque transport du groupe correspond à un vol chargé d'un hélico.
  const loadedFlights = segs.filter(s => s.type === 'flightLoaded');
  {
    const e = [];
    const carryG = st?.heli?.carry ?? -1;
    sch.groupSeg.forEach((gsegs, g) => {
      const sg = st?.groups[g];
      let t = sg ? sg.ready : p.dayStart, loc = sg ? sg.loc : BASE;
      let firstHeli = true;
      for (const s of gsegs) {
        if (Math.abs(s.t0 - t) > EPS || s.from !== loc) e.push(`${gname(inst, g)} : discontinuité à ${fmt(s.t0)}`);
        if (s.type === 'heli') {
          const lm = firstHeli && g === carryG ? 0 : p.loadMin;
          firstHeli = false;
          const ok = loadedFlights.some(f => f.group === g && f.from === s.from && f.to === s.to && Math.abs(f.t0 - (s.t0 + lm)) < EPS);
          if (!ok) e.push(`${gname(inst, g)} : transport ${fmt(s.t0)} sans vol de l’hélico`);
        }
        if (s.type === 'ski') {
          const r = s.from - 1;
          if (s.from < 1 || s.from > R || s.to !== 1 + R + r) e.push(`${gname(inst, g)} : ski incohérent`);
          if (Math.abs(s.t1 - s.t0 - inst.ski[r]) > EPS) e.push(`${gname(inst, g)} : temps de ski ${inst.dataset.runs[r].code}`);
        }
        t = s.t1; loc = s.to;
      }
      if ((gsegs.length || (sg && !sg.done && loc !== BASE)) && loc !== BASE) e.push(`${gname(inst, g)} ne rentre pas à la base`);
    });
    add('Chaque groupe : base → sommet → ski → fond → … → base, transporté par l’hélico', e);
  }
  // 6. Fenêtre horaire.
  {
    const e = [];
    const tMin = st ? Math.min(p.dayStart, st.heli.t) : p.dayStart;
    sch.groupSeg.forEach((gsegs, g) => {
      const heli = gsegs.filter(s => s.type === 'heli');
      if (heli.length && heli[0].t0 < tMin - EPS) e.push(`${gname(inst, g)} part avant ${fmt(tMin)}`);
      if (heli.length && heli[heli.length - 1].t1 > p.dayEnd + EPS) e.push(`${gname(inst, g)} rentre à ${fmt(heli[heli.length - 1].t1)}`);
    });
    add(`Fenêtre de ski ${fmt(p.dayStart)} – ${fmt(p.dayEnd)} (retour base inclus)`, e);
  }
  // 6b. Attente client maximale.
  if (p.maxClientWait > 0) {
    const e = [];
    sch.groupSeg.forEach((gsegs, g) => gsegs.forEach(s => {
      // Après le pique-nique (allow) : départs échelonnés comme les arrivées, attente tolérée allongée d'autant.
      if (s.type === 'wait' && s.from !== BASE && s.t1 - s.t0 > p.maxClientWait + (s.allow ?? 0) + EPS) e.push(`${gname(inst, g)} attend ${(s.t1 - s.t0).toFixed(0)} min à ${fmt(s.t0)}`);
    }));
    add(`Attente des clients au fond ≤ ${p.maxClientWait} min`, e);
  }
  // 7. Dénivelé du forfait.
  {
    const e = [];
    sch.groupSeg.forEach((gsegs, g) => {
      const sg = st?.groups[g];
      if (sg?.done || sg?.noMore) return;
      const v = (sg ? sg.vert : 0) + gsegs.filter(s => s.type === 'ski').reduce((a, s) => a + inst.vert[s.run], 0);
      if (v < inst.targets[g] - EPS) e.push(`${gname(inst, g)} : ${v} m < ${inst.targets[g]} m`);
    });
    add('Dénivelé skié ≥ objectif du jour pour chaque groupe', e);
  }
  // 7b. Descentes du jour uniquement.
  {
    const e = [];
    sch.groupSeg.forEach((gsegs, g) => gsegs.forEach(s => {
      if (s.type === 'ski' && !inst.open[s.run]) e.push(`${gname(inst, g)} : ${inst.dataset.runs[s.run].code} n’est pas ouverte aujourd’hui`);
    }));
    add(`Uniquement les descentes du jour (${inst.dayRuns.length} / ${R})`, e);
  }
  // 8. Pas deux fois la même descente pour un groupe / exclusivité des descentes.
  {
    const e = [];
    sch.groupSeg.forEach((gsegs, g) => {
      const sg = st?.groups[g];
      const runs = gsegs.filter(s => s.type === 'ski').map(s => s.run);
      if (new Set(runs).size !== runs.length) e.push(`${gname(inst, g)} répète une descente`);
      else if (sg) {
        for (let k = 0; k < runs.length; k++) {
          const r = runs[k];
          if (sg.skied[r] && !(k === 0 && sg.next === r)) e.push(`${gname(inst, g)} répète ${inst.dataset.runs[r].code}`);
        }
      }
    });
    add('Un groupe ne refait pas la même descente dans la journée', e);
  }
  // Sans effet quand les groupes se suivent sur les mêmes itinéraires, ni sur l'itinéraire du pique-nique (ils s'y rejoignent).
  if (p.exclusiveRuns && !p.sameRuns) {
    const e = [];
    const ski = [];
    const pkSeg = picnicParams(p) ? sch.groupSeg.flat().find(s => s.type === 'picnic') : null;
    const pkRun = pkSeg ? pkSeg.from - 1 - R : (st?.picnic?.run ?? -1);
    if (st?.occ) for (const [r, until] of st.occ) if (r !== pkRun) ski.push({ g: -1, r, land: -1e9, t1: until });
    sch.groupSeg.forEach((gsegs, g) => gsegs.forEach(s => { if (s.type === 'ski' && s.run !== pkRun) ski.push({ g, r: s.run, land: s.t0 - p.unloadMin, t1: s.t1 }); }));
    for (let i = 0; i < ski.length; i++) for (let j = i + 1; j < ski.length; j++) {
      const a = ski[i], b = ski[j];
      if (a.r === b.r && a.land < b.t1 - EPS && b.land < a.t1 - EPS && !(a.g < 0 && b.g < 0))
        e.push(`${inst.dataset.runs[a.r].code} : ${a.g >= 0 ? gname(inst, a.g) : 'en cours'} et ${b.g >= 0 ? gname(inst, b.g) : 'en cours'} en même temps`);
    }
    add('Une descente n’est occupée que par un groupe à la fois', e);
  }
  // 8b. Mêmes itinéraires, les uns après les autres : les descentes de chaque groupe sont le début d'une même liste.
  const conv = convoyParams(p, G);
  if (conv && !st) {
    const e = [], lists = sch.groupSeg.map(gsegs => gsegs.filter(s => s.type === 'ski').map(s => s.run));
    const ref = lists.reduce((a, b) => (b.length > a.length ? b : a), []);
    lists.forEach((l, g) => {
      const k = l.findIndex((r, i) => r !== ref[i]);
      if (k >= 0) e.push(`${gname(inst, g)} : ${inst.dataset.runs[l[k]].code} au lieu de ${inst.dataset.runs[ref[k]].code} (${k + 1}e itinéraire)`);
    });
    add('Tous les groupes skient les mêmes itinéraires, dans le même ordre', e);
    // Groupe de tête : premier déposé au sommet de chaque itinéraire qu'il skie, les autres ne skient que ceux-là.
    if (conv.lead >= 0) {
      const e2 = [], first = new Map();
      sch.groupSeg.forEach((gsegs, g) => gsegs.forEach(s => {
        if (s.type !== 'ski') return;
        const f = first.get(s.run);
        if (!f || s.t0 < f.t0 - EPS) first.set(s.run, { g, t0: s.t0 });
      }));
      for (const [r, f] of first) if (f.g !== conv.lead) e2.push(`${inst.dataset.runs[r].code} ouvert par ${gname(inst, f.g)}`);
      add(`${gname(inst, conv.lead)} ouvre toujours chaque nouvel itinéraire`, e2);
    }
  }
  // 8c. Pique-nique commun : tous les groupes au fond du même itinéraire, dernier arrivé dans la fenêtre, durée tenue.
  const pk = picnicParams(p);
  if (pk && !st?.picnic?.done) {
    const e = [], segsP = [];
    sch.groupSeg.forEach((gsegs, g) => {
      const sg = st?.groups[g];
      if (sg?.done || sg?.noMore) return;
      const ps = gsegs.map((s, i) => ({ s, i })).filter(x => x.s.type === 'picnic');
      if (!gsegs.length) return;
      if (ps.length !== 1) { e.push(`${gname(inst, g)} : ${ps.length ? ps.length + ' pique-niques' : 'pas de pique-nique'}`); return; }
      const { s, i } = ps[0], prev = gsegs[i - 1];
      const alreadyArrived = st?.picnic?.arrived?.[g] != null;
      if (!alreadyArrived && (!prev || prev.type !== 'ski' || Math.abs(prev.t1 - s.t0) > EPS || prev.to !== s.from))
        e.push(`${gname(inst, g)} : pique-nique ailleurs qu’au fond de sa descente`);
      segsP.push({ g, s });
    });
    if (segsP.length) {
      const node = segsP[0].s.from, last = Math.max(...segsP.map(x => x.s.t0)), end = segsP[0].s.t1;
      for (const { g, s } of segsP) {
        if (s.from !== node) e.push(`${gname(inst, g)} : pas au même endroit`);
        if (Math.abs(s.t1 - end) > EPS) e.push(`${gname(inst, g)} : repart à ${fmt(s.t1)} au lieu de ${fmt(end)}`);
        if (s.t0 < pk.T - pk.tol - EPS) e.push(`${gname(inst, g)} arrive à ${fmt(s.t0)}, avant ${fmt(pk.T - pk.tol)}`);
      }
      if (last > pk.T + pk.tol + EPS) e.push(`tous arrivés à ${fmt(last)}, après ${fmt(pk.T + pk.tol)}`);
      if (end - last < pk.dur - EPS) e.push(`pique-nique de ${(end - last).toFixed(0)} min < ${pk.dur} min`);
      const where = node > R ? inst.dataset.runs[node - 1 - R].code : '?';
      add(`Pique-nique commun vers ${fmt(pk.T)} ± ${pk.tol} min, ${pk.dur} min : ${segsP.length ? `fond ${where}, ${fmt(last)}–${fmt(end)}` : ''}`, e);
    } else add(`Pique-nique commun vers ${fmt(pk.T)}`, e.length ? e : ['aucun pique-nique']);
  }
  // 9. Coût recalculé depuis les segments.
  {
    let c = 0, starts = 0, engineOn = st ? !!st.heli.started : false; // moteur coupé au départ de la base
    for (const s of segs) {
      const d = s.t1 - s.t0;
      if (s.type === 'flight' || s.type === 'flightLoaded' || s.type === 'loiter') c += p.flyRate * d;
      else if (s.type === 'standby' || s.type === 'load' || s.type === 'unload' || (s.type === 'refuel' && !s.engineOff)) c += p.standbyRate * d;
      if (s.type === 'parked' || (s.type === 'refuel' && s.engineOff)) engineOn = false; else if (!engineOn) { engineOn = true; starts++; }
    }
    c += (p.heliStartCost ?? 0) * starts;
    c += p.clientWaitPenalty * sch.gWait.reduce((a, b) => a + b, 0);
    const e = Math.abs(c - sch.cost) > 0.01 ? [`recalcul ${c.toFixed(2)} ≠ ${sch.cost.toFixed(2)}`] : [];
    add(`Coût recalculé segment par segment : CHF ${c.toFixed(0)} (dont ${starts} démarrage${starts > 1 ? 's' : ''} moteur)`, e);
  }
  return checks;
}

const gname = (inst, g) => inst.groups[g].name;
export function fmt(t) {
  const m = Math.round(t);
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
}
