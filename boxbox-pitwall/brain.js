const __p=new URLSearchParams(location.search);self.window=self;importScripts('../boxbox/tracks.js?v='+__p.get('b'),'../boxbox/sim.js?v='+__p.get('b'));
/* ================= strategy brain (runs in a worker) =================
   Rebuilds the race from what the pit wall can see and plays the rest of it with Box Box's own engine (sim.js), so tyres, stops,
   traffic, overtaking, safety cars, penalties and the two-compound rule are exactly the game's. */
/* eslint-disable no-undef, no-global-assign, no-func-assign */
const nop = () => {};
feed = nop; comm = nop; tv = nop; camReact = nop; radio = nop; recordReplay = nop; flagsDue = nop; commentary = nop; liveTitle = nop; titleDecider = nop; passEvent = (G, car) => { car.passes = (car.passes || 0) + 1; }; debris = nop; grudgeHit = nop;
carPerf = (G, car) => car.__p;                                            // the pace the pit wall measured, already net of everything else
const wear0 = wearRate; wearRate = (G, car, c, mode) => wear0(G, car, c, mode) * car.__w;
let ME = -1, PLANS = {}; const memo = new Map();
const plan0 = planDry;
planDry = (G, car, left, spread = 0, only = 0) => {                       // same answer for the same question: ask once
  if (spread) return plan0(G, car, left, spread, only);
  const k = `${car.id}|${left}|${only}|${car.stops}|${car.minStops}|${car.wetUsed ? 1 : 0}|${car.order === 'attack' ? 1 : 0}|${wetness(G.race.W, Math.max(1, car.lap + 1)) > 0.15 ? 1 : 0}|${[...new Set(car.used)].sort().join('')}`;
  if (!memo.has(k)) memo.set(k, plan0(G, car, left, 0, only)); return memo.get(k);
};
const call0 = ghostCall;
// my car: follow the plan being tested; rain, damage and a safety car can still change it, the way you would
ghostCall = (G, car, L) => {
  const PLAN = PLANS[car.id]; if (!PLAN) return call0(G, car, L);
  const R = G.race, left = R.laps - L + 1, q = car.__plan || (car.__plan = PLAN.map((x) => ({ ...x }))), wet = wetness(R.W, L) > 0.12 || !TYRES[car.tyre].slick;
  car.runTo = q[0] ? Math.max(1, q[0].lap - L + 1) : left;
  if (left <= 1) return null;
  if (PLAN.hold && L <= PLAN.hold) return null;                            // testing "not this lap"
  if (q[0] && q[0].force && L >= q[0].lap) return { box: q.shift().ty, why: 'plan' };
  if (wet || (car.damage || 0) >= 25) { const c = call0(G, car, L); if (c) { if (c.why !== 'sc') q.shift(); return c; } if (wet) return null; }
  const nx = q[0];
  if (nx && L >= nx.lap) { q.shift(); return { box: nx.ty, why: 'plan' }; }
  if (nx && !car.__hold && (scActive(R) || vscActive(R)) && nx.lap - L <= Math.max(5, R.laps * 0.3)) { const c = call0(G, car, L); if (c && c.why === 'sc') { q.shift(); return { box: nx.ty, why: 'sc' }; } }
  if (needsStop(car) && left <= 2 && !nx) return { box: (call0(G, car, L) || { box: car.used.includes('H') ? 'M' : 'H' }).box, why: 'rule' };
  if (car.wear > 0.96 && left > 2) return { box: (dryChoice(G, car, left)), why: 'tyres' };
  return null;
};
const friend = (0, eval)(`(${ghostDecide.toString().replace('car.di === ghostLead(G, t)', 'true')})`);
// how hard to drive: conserve, balanced, push, or push with the "pick up the pace" radio call. Adds up every lap of the stint for each.
const DRIVES = [['save', null], ['normal', null], ['push', null], ['push', 'attack']];
let DRIVE = null; const mine = new Set();
function stintCost(G, car, k, rates, w0, fuel, left) {
  const R = G.race, [m, o] = DRIVES[k], f = MODES[m].wear * (o ? 1.25 : 1); let w = w0, t = 0;
  for (const r of rates) { w += r * f; t += MODES[m].pace - (o ? 0.35 : 0) + wearLoss(Math.min(1.3, w)) * (R.degCost || 1) + (w > 0.8 ? 18 * (0.01 + (Math.min(0.2, w - 0.8) / 0.2) ** 2 * 0.35) : 0); }
  if (w > 0.8 && w < 1.3) t += (w - 0.8) * 6;
  if (fuel != null && left * FUEL[m] > fuel + 0.3 && m !== 'save') t += 0.5 * rates.length;
  return { t, end: w };
}
function stintRates(G, car, L, n) { const out = [], c = { ...car, order: null }; for (let i = 0; i < n; i++) { c.lap = L + i - 1; out.push(wearRate(G, c, car.tyre, 'normal')); } return out; }
function bestDrive(G, car, L, n) {
  const R = G.race, r0 = stintRates(G, car, L, 1)[0], rates = new Array(Math.max(1, n)).fill(r0); let b = 1, bt = Infinity;
  for (let k = 0; k < 4; k++) { const { t } = stintCost(G, car, k, rates, car.wear, car.fuelLeft, R.laps - L + 1); if (t < bt) { bt = t; b = k; } } return b;
}
ghostDecide = (G, car, L) => {
  friend(G, car, L); if (!mine.has(car.id)) return;
  const R = G.race, q = car.__plan || PLANS[car.id] || [], end = car.box ? L : Math.min(R.laps, q[0] ? q[0].lap : R.laps), k = DRIVE && car.id === ME && L < DRIVE.until ? DRIVE.k : bestDrive(G, car, L, end - L + 1);
  car.mode = DRIVES[k][0]; car.order = scActive(R) || vscActive(R) ? null : DRIVES[k][1] || (car.order === 'attack' ? null : car.order);
};
// what each way of driving does to the tyres from here to the next stop (or the flag)
function driveTable(q) {
  ME = q.me; PLANS = {}; const w = q.v.w || 0, S = build({ ...q, v: { ...q.v, forecast: {} } }), { G, R } = S, car = R.cars[ME], c = q.v.cars.find((x) => x.id === ME); R.W = { w0: 0, rain: w > 0.03 ? { s: -20, e: 999, peak: w, ramp: 1 } : null, forecast: {} };
  if (S.prer && q.tyre) car.tyre = q.tyre; const L = S.prer ? 1 : c.lap + 1, w0 = S.prer ? 0 : c.w0 || 0, n = Math.max(1, q.to - L + 1), rates = stintRates(G, car, L, n), rows = DRIVES.map((_, k) => stintCost(G, car, k, rates, w0, null, 0)); let pick = 1; rows.forEach((r, k) => { if (r.t < rows[pick].t) pick = k; });
  return { L, to: q.to, w0, rates, rows, pick };
}

const rint = (a, b) => a + Math.floor(Math.random() * (b - a + 1));
// weather for one run: drawn the way the game draws it, given the forecast everyone can see and how wet it is right now
function drawWeather(v, track, L) {
  const f = v.forecast || {}, laps = v.laps, w = v.w || 0, W = { w0: 0, rain: null, cell: null, seed: rint(1, 1e6), forecast: { pct: f.pct || 0, around: f.around, heavy: !!f.heavy } };
  const peakOf = (kind) => (kind === 'storm' ? rnd(0.8, 1) : kind === 'shower' ? rnd(0.16, 0.34) : rnd(0.4, 0.75)), kinds = () => (f.heavy ? (Math.random() < 0.65 ? 'storm' : 'rain') : Math.random() < 0.5 ? 'shower' : 'rain');
  const mk = (s, kind) => ({ s, kind, e: Math.min(laps + 2, s + (kind === 'shower' ? 3 : 5) + Math.floor(Math.random() * laps * (kind === 'shower' ? 0.15 : 0.35))), peak: f.heavy ? Math.max(0.66, peakOf(kind)) : peakOf(kind), ramp: kind === 'storm' ? rint(2, 3) : rint(3, 6) });
  const pr = track.rain * 0.6, pct = f.pct || 0, chance = pct < 45 ? 0 : pct > 60 ? 1 : pr * 0.0222 / (pr * 0.0222 + (1 - pr) * 0.01), rad = v.radar || [], past = v.__wet || [];
  // draw a few dozen skies and keep one that fits what the wall sees: how wet it is now, how that has changed, and the 5-lap radar
  const sky = [], n = w > 0.03 || rad.some((x) => x > 0.1) ? 48 : pct >= 45 ? 12 : 4; let tot = 0;
  for (let i = 0; i < n; i++) {
    const X = { w0: f.wetStart && L <= 8 && w > 0 ? w / Math.max(0.1, 1 - (Math.max(1, L) - 1) / 8) : f.wetStart && L <= 1 ? rnd(0.35, 0.85) : 0, rain: null };
    const wetNow = w > 0.03 && !X.w0, come = clamp((f.around || laps / 2) + rint(-2, 2), 1, laps);
    if (wetNow) { X.rain = mk(Math.max(1, L - rint(0, 14)), w > 0.76 ? 'storm' : kinds()); if (X.rain.peak < w) X.rain.peak = Math.min(1, w + rnd(0, 0.1)); if (Math.random() < 0.5) X.rain.e = clamp(L + rint(-6, 6), X.rain.s + 1, laps + 2); }
    else if (Math.random() < chance) { if (come > L) X.rain = mk(come, kinds()); else if (L <= (f.around || 0) + 2) X.rain = mk(L + 1, kinds()); }
    let e = 5 * Math.abs(wetness(X, Math.max(1, L)) - w); for (let k = 1; k <= 3 && L - k >= 1; k++) { const p = past[past.length - 1 - k]; if (p != null) e += Math.abs(wetness(X, L - k) - p); }
    if (v.lap) rad.forEach((r, k) => { e += Math.min(0.4, Math.abs(wetness(X, L + 1 + k) - r)); });
    const q = Math.exp(-e / 0.12) + 1e-12; tot += q; sky.push([q, X]);
  }
  let r = Math.random() * tot; for (const [q, X] of sky) { r -= q; if (r <= 0) { W.w0 = X.w0; W.rain = X.rain; break; } }
  return W;
}
function build(q) {
  const v = q.v, track = TRACKS[v.ti], G = { __w: 1, phase: 'race', season: q.season || 1, round: 0, calendar: [v.ti], settings: { regs: q.is26 ? '2026' : 'classic' }, rules: q.rules || {}, players: [], feed: [], feedId: 0, grudges: [], teams: q.teams.map((t) => ({ i: t.i, short: t.short, name: t.name, color: t.color, aero: t.aero, power: t.power, rel: 90, on: {}, staff: {}, owner: t.who ? 'x' : null, owners: t.who ? ['x'] : [], ghost: t.who ? { lead: '' } : null, comp: null, drivers: t.dr.map((code) => ({ code, name: code, pace: 96, brake: 90, craft: 88, cons: 88, tyre: 88, starts: 86, wet: 87, fit: 88, points: 0 })) })) };
  const full = q.full || v.full || v.laps, prer = !v.lap, lead = prer ? 0 : Math.max(0, ...v.cars.filter((c) => c.st !== 'dnf').map((c) => c.lap)), R = {
    track, ti: v.ti, laps: v.laps, W: drawWeather(v, track, Math.max(1, lead + (prer ? 0 : 1))), t: v.t || 0, speed: 1, wearScale: 26 / full, degCost: DEG_COST * 26 / full, paused: false, countdown: -2, sc: null, vsc: null, finishT: Infinity, fastest: { t: Infinity, car: null, lap: 0 }, finishOrder: [], over: false, leaderLap: lead, cars: [], kind: v.kind, night: v.night || null, temp0: v.temp ?? TRACK_TEMP[track.gp] ?? 35, minStops: v.minStops ?? (v.kind === 'sprint' ? 0 : 1), events: [], bsec: [null, null, null], neutral: v.neutral || 0, fx: [] };
  G.race = R; const byId = {};
  for (const c of v.cars) {
    const d = G.teams[c.ti].drivers[c.di], x = c.x || [0, 0, 88, 88, 86, 87, 88, 0.5, 95]; d.code = c.code; [d.craft, d.cons, d.starts, d.wet, d.fit] = x.slice(2, 7); G.teams[c.ti].staff.pitchief = x[7] / 0.1; G.teams[c.ti].rel = x[8];
    const car = { id: c.id, ti: c.ti, di: c.di, tyre: c.tyre || 'M', wear: 0, age: 0, mode: 'normal', auto: true, lap: 0, cross: [0], pure: [0], pitArr: [false], scArr: [false], sec: [], bsec: [null, null, null], df: 'med', box: null, pitAt: null, nextTyre: null, stops: 0, used: [], wetUsed: false, status: 'run', dnf: null, best: null, last: null, pen: 0, grid: c.grid || c.pos, damage: 0, minStops: R.minStops, order: null, pitlane: !!c.pitlane, pos: c.pos, stintLog: [] };
    car.__p = x[0] - dfLoss(track, 'med'); byId[c.id] = car; R.cars[c.id] = car;
  }
  for (const c of v.cars) { const car = byId[c.id], x = c.x; car.__w = 1; if (x && x[1]) { const W = R.W, tl = car.lap; R.W = { w0: 0, rain: null, forecast: {} }; car.__w = clamp(x[1] / 100 / wear0(G, { ...car, tyre: 'M', lap: 0 }, 'M', 'normal'), 0.5, 1.6); R.W = W; car.lap = tl; } }
  return { G, R, byId, lead, prer };
}
// computer teams set a stint length when they fit a set of tyres: work out the one they're on
function firstStint(G, car, age) {
  const R = G.race, k = `st|${car.id}|${car.tyre}`;
  if (!memo.has(k)) { const l = []; for (let i = 0; i < 24; i++) { const p = plan0(G, { ...car, used: [], stops: 0, wetUsed: false }, R.laps, 7); if (p && p.cs[0] === car.tyre) l.push(p.lens[0]); } memo.set(k, l); }
  const all = memo.get(k), l = all.filter((x) => x >= age); return l.length ? pick(l) : all.length ? age + rint(0, 2) : null;
}
function guessStart(G, car) {
  if ((G.race.W || {}).w0 > 0.15) return G.race.W.w0 > 0.7 ? 'W' : 'I';
  const p = plan0(G, { ...car, tyre: 'M', used: [], stops: 0, wetUsed: false }, G.race.laps, 6); return p ? p.cs[0] : pick(['S', 'M', 'M', 'H']);
}
function laterStint(G, car, L, age) {
  const R = G.race, at = L - age, used = car.used.slice(); if (used.length > 1 && used[used.length - 1] === car.tyre) used.pop();
  const k = `lt|${car.id}|${car.tyre}|${at}`; if (!memo.has(k)) { const p = plan0(G, { ...car, lap: at, wear: 0, stops: car.stops - 1, used }, R.laps - at + 1); memo.set(k, p && p.cs[0] === car.tyre ? p.lens[0] : null); }
  const n = memo.get(k); return n == null ? null : Math.max(n, age);
}
function startFrom(S, q) {
  const { G, R, byId, prer } = S, v = q.v;
  if (prer) {
    for (const c of v.cars) {
      const car = byId[c.id]; if (q.starts && q.starts[c.id]) car.tyre = q.starts[c.id]; else if (!c.tyre) car.tyre = guessStart(G, car);   // start tyres are secret on the grid: every simulated race draws what a team would likely pick
      car.cross[0] = car.pitlane ? R.cars.length * 0.28 + 4 : (car.grid - 1) * 0.28; car.used = [car.tyre]; car.wetUsed = !TYRES[car.tyre].slick; car.fuelLeft = R.laps * 1.5 + 0.5; car.soc = 70; car.ers = 'bal'; car.otArm = true;
      if (!G.teams[car.ti].ghost && TYRES[car.tyre].slick) car.stintLen = firstStint(G, car, 0);
    }
    R.t = 0; for (const c of R.cars.filter(Boolean).sort((a, b) => a.grid - b.grid)) computeLap(G, c, 1);
    return;
  }
  const L0 = S.lead + 1, now = R.t;
  if (v.sc) { const from = v.scFrom ?? L0; R.sc = { from, until: Math.max(L0, from + rint(2, 3)), at: now - 20 }; } else if (v.vsc) R.vsc = { until: L0 + rint(0, 1), at: now - 10 };
  const run = [];
  for (const c of v.cars) {
    const car = byId[c.id], dur = c.p || c.last || R.track.base + 3; car.lap = c.lap; car.stops = c.stops; car.used = (c.used || [c.tyre]).slice(); car.wetUsed = !!c.wetUsed; car.pen = c.pen || 0; car.age = c.age != null ? Math.max(0, c.age - 1) : 0; car.wear = c.w0 ?? c.wear ?? 0; car.soc = 60; car.ers = 'bal'; car.otArm = true; car.stintLen = null; car.damage = c.damage || 0; car.dt = c.dt || 0; if (c.limp) car.limp = { from: c.lap, loss: c.limp };
    for (let L = 0; L <= c.lap; L++) { car.cross[L] = c.s != null ? c.s - (c.lap - L) * dur : L * dur; car.pure[L] = dur; car.pitArr[L] = false; car.scArr[L] = false; }
    car.fuelLeft = (R.laps - c.lap) * 1.47 - 0.3;
    if (c.st === 'fin') { car.status = 'fin'; car.cross[c.lap] = c.s ?? now; R.finishOrder.push(c.id); R.finishT = Math.min(R.finishT, car.cross[c.lap]); continue; }
    if (c.st === 'dnf' || (c.dnfT != null && now >= c.dnfT)) { car.status = 'dnf'; continue; }
    run.push([car, c]);
  }
  run.sort((a, b) => a[0].cross[a[0].lap] - b[0].cross[b[0].lap]);
  if (q.scNow && !R.sc) { const from = L0 + 1; R.vsc = null; R.sc = { from, until: from + rint(2, 3), at: now }; }
  for (const [car, c] of run) {
    const L = car.lap + 1, s0 = car.cross[L - 1], friend = !!G.teams[car.ti].ghost, plan = PLANS[car.id];
    if (!friend && TYRES[car.tyre].slick && !car.wetUsed) car.stintLen = car.stops ? laterStint(G, car, L, c.age || 0) : firstStint(G, car, c.age || 0);
    // boxing on this lap? Computer teams decide at the start of a lap, people can still call it before the pit entry
    let box = false;
    if (c.pit && (c.__in || !friend || c.id === ME || (q.own || []).includes(c.id))) box = 'known';
    else if (friend && !c.__late && L < R.laps) { if (plan) box = !!(plan[0] && plan[0].lap <= L); else { const cl = call0(G, { ...car, wear: car.wear }, L); box = !!cl; } }
    if (box === true) { computeLap(G, car, L); if (isFinite(car.cross[L]) && car.cross[L] < now + 0.05) car.cross[L] = now + 0.05 + Math.random() * 0.1; continue; }
    car.wear = c.wear || 0; car.age = c.age || 0; car.pure[L] = c.p || 90; car.scArr[L] = !!v.sc && L >= R.sc.from; car.sec[L] = c.sec || [30, 30, 30]; car.pitArr[L] = false; car.fuelLeft -= 1.45;
    let e = c.e ?? s0 + (c.p || 90) + (box ? R.track.pitLoss + 2.4 : 0); if (c.pit && !box) e = s0 + (c.p || e - s0);
    car.cross[L] = Math.max(e, now + 0.02);
    if (c.dnfSoon) car.dnf = null;
    if (box) {                                                             // already boxing: let that stop finish
      car.pitArr[L] = true; car.pitAt = L; car.pitInfo = { stat: c.pst || 2.4 }; const left = Math.max(1, R.laps - L), cls = wetClass(wetness(R.W, L + 1)), next = { ...car, lap: L };
      car.nextTyre = cls !== 'D' ? cls : c.id === ME && q.inTy ? q.inTy : friend ? (ghostPlan(G, next, left) || { cs: ['H'] }).cs[0] : dryChoice(G, car, left); if (plan && plan[0] && plan[0].lap <= L) (car.__plan = plan.map((x) => ({ ...x }))).shift();
    }
    if (L === R.laps) R.finishT = Math.min(R.finishT, car.cross[L]);
  }
}
function play(S) {
  const { G, R } = S;
  for (let g = 0; g < 6000; g++) {
    let nx = null, nt = Infinity, dnf = false;
    for (const c of R.cars) { if (!c || c.status !== 'run') continue; if (c.dnf) { if (c.dnf.t < nt) { nt = c.dnf.t; nx = c; dnf = true; } } else { const e = c.cross[c.lap + 1]; if (e < nt) { nt = e; nx = c; dnf = false; } } }
    if (!nx) break; R.t = Math.max(R.t, nt); if (dnf) retire(G, nx); else completeLap(G, nx);
  }
  const fin = R.finishOrder.map((id) => R.cars[id]), dsq = fin.filter((c) => needsStop(c)), ok = fin.filter((c) => !needsStop(c));
  const tot = (c) => c.cross[c.lap] + (c.pen || 0) + 25 * (c.dt || 0); ok.sort((a, b) => b.lap - a.lap || tot(a) - tot(b));
  const out = R.cars.filter((c) => c && c.status === 'dnf').sort((a, b) => b.lap - a.lap);
  return { order: [...ok, ...out, ...dsq], n: ok.length, tot };
}
function runs(q, plan, N, acc) {
  ME = q.me; PLANS = {}; DRIVE = q.drive || null; mine.clear(); if (ME >= 0) mine.add(ME); for (const id in q.plans || {}) mine.add(+id); const all = { ...(q.plans || {}) }; if (plan) all[ME] = plan; q.starts = {}; for (const id in all) { PLANS[id] = Object.assign(all[id].stops.slice(), { hold: all[id].hold || 0 }); if (all[id].start) q.starts[id] = all[id].start; } const pts = q.v.kind === 'sprint' ? SPRINT_PTS : PTS;
  acc = acc || { N: 0, pos: new Array(24).fill(0), sum: 0, sq: 0, pts: 0, time: 0, tn: 0, win: 0, pod: 0, top10: 0, out: 0, cars: {} };
  for (let i = 0; i < N; i++) {
    const S = build(q); startFrom(S, q); const { order, n, tot } = play(S), lead = order[0];
    order.forEach((c, k) => {
      const f = k < n, a = acc.cars[c.id] || (acc.cars[c.id] = { sum: 0, n: 0, time: 0, tn: 0, win: 0, pod: 0, out: 0, seq: {} }); a.sum += k + 1; a.n++;
      if (f) { a.time += tot(c) + (R_LAPS(S) - c.lap) * (tot(lead) / Math.max(1, lead.lap)); a.tn++; } else a.out++; if (f && k === 0) a.win++; if (f && k < 3) a.pod++;
      const key = [...(c.stintLog.length ? [] : []), ...(c.pitLaps || [])].length; const sq = `${key}`; const y = a.seq[sq] || (a.seq[sq] = { n: 0, laps: [], ty: [] }); y.n++; (c.pitLaps || []).forEach((l, j) => { (y.laps[j] = y.laps[j] || []).push(l); }); c.stintLog.forEach((s, j) => { const m = (y.ty[j] = y.ty[j] || {}); m[s.c] = (m[s.c] || 0) + 1; });
    });
    const k = order.findIndex((c) => c.id === ME); acc.N++; if (k < 0) continue; const f = k < n, sc = (f ? pts[k] || 0 : 0) + (24 - (k + 1)) * 0.3; acc.pos[k]++; acc.sum += k + 1; acc.pts += f ? pts[k] || 0 : 0; acc.sc = (acc.sc || 0) + sc; acc.sq += sc * sc; if (!f) acc.out++; if (f && !k) acc.win++; if (f && k < 3) acc.pod++; if (f && k < 10) acc.top10++;
    if (f) { acc.time += tot(order[k]); acc.tn++; }
  }
  return acc;
}
const R_LAPS = (S) => S.R.laps;
// every plan worth testing: legal ones, quickest first on paper, then the engine decides
function candidates(q) {
  ME = q.me; PLANS = {}; const S = build({ ...q, v: { ...q.v, w: 0, forecast: {} } }), { G, R } = S, v = q.v, car = R.cars[ME], c = v.cars.find((x) => x.id === ME), out = [], prer = S.prer, sprint = v.kind === 'sprint';
  const L = prer ? 1 : c.lap + 1 + (q.late ? 1 : 0), n = R.laps; car.lap = 0;
  const rate = {}, cost = {}; for (const t of 'SMH') { rate[t] = wearRate(G, car, t, 'normal') * 1.04; const a = [0]; let w = 0, s = 0; for (let k = 0; k < n + 2; k++) { s += TYRES[t].pace + wearLoss(Math.min(1.3, w)) * R.degCost + (w > 0.9 ? 2.5 : 0) + (k === 0 ? WARMUP[t] : k === 1 ? -PEAK[t] : 0); w += rate[t]; a.push(s); } cost[t] = a; }
  const pit = R.track.pitLoss + 2.3, now = (v.sc ? 0.55 : v.vsc ? 0.65 : 1), used0 = prer ? [] : (c.used || []).filter((t) => 'SMH'.includes(t)), stops0 = prer ? 0 : c.stops, need = R.minStops > 0 && !(c.wetUsed && !prer);
  const legal = (tys, st) => !need || (stops0 + st >= R.minStops && new Set([...used0, ...tys]).size >= 2), add = (o) => out.push(o);
  if (prer) {
    const best = {}; const put = (key, o) => { if (!best[key] || o.t < best[key].t) best[key] = o; };
    for (const a of 'SMH') {
      if (legal([a], 0)) put(a, { start: a, stops: [], t: cost[a][n] });
      if (sprint) continue;
      for (const b of 'SMH') { if (legal([a, b], 1)) for (let p = 3; p <= n - 3; p++) put(a + b, { start: a, stops: [{ lap: p, ty: b }], t: cost[a][p] + cost[b][n - p] + pit }); for (const d of 'SMH') if (n >= 14 && legal([a, b, d], 2)) for (let p = 4; p <= n - 8; p++) for (let r = p + 4; r <= n - 4; r++) put(a + b + d, { start: a, stops: [{ lap: p, ty: b }, { lap: r, ty: d }], t: cost[a][p] + cost[b][r - p] + cost[d][n - r] + pit * 2 }); }
    }
    const l = Object.values(best).sort((x, y) => x.t - y.t), keep = l.filter((x) => x.t < l[0].t + 14).slice(0, 9); for (const a of 'SMH') { const f = l.find((x) => x.start === a); if (f && !keep.includes(f)) keep.push(f); }
    if (v.w > 0.15 || (v.forecast || {}).wetStart) { keep.length = Math.min(keep.length, 3); keep.push({ start: 'I', stops: [], t: 0, wet: true }, { start: 'W', stops: [], t: 0, wet: true }); }
    return keep;
  }
  const old = (k) => { let w = c.wear ?? 0, s = 0; const r = Math.max(0.006, rate[c.tyre] || 0.05); for (let i = 0; i < k; i++) { s += (TYRES[c.tyre] || { pace: 0 }).pace + wearLoss(Math.min(1.3, w)) * R.degCost + (w > 0.9 ? 2.5 : 0); w += r; } return s; }, slick = 'SMH'.includes(c.tyre), left = n - L;
  if (left < 1) return [{ stops: [], t: 0 }];
  if (!slick || v.w > 0.15) { const o = [{ stops: [], t: 0, wet: true, hold: L }]; for (const t of ['I', 'W', 'S', 'M', 'H']) if (t !== c.tyre || (c.wear || 0) > 0.4) o.push({ stops: [{ lap: L, ty: t, force: true }], t: 0, wet: true }); return o; }
  if (legal([], 0)) add({ stops: [], t: old(left) });
  if (!(sprint && (c.damage || 0) < 25 && (c.wear || 0) + (rate[c.tyre] || 0) * left < 0.95)) {
    const at = new Set(); for (let k = 0; k <= left - 1; k += k < 6 ? 1 : 2) at.add(k);
    for (const k of at) for (const a of 'SMH') {
      const p1 = pit * (k === 0 ? now : 1); if (legal([a], 1)) add({ stops: [{ lap: L + k, ty: a }], t: old(k) + cost[a][left - k] + p1 });
      if (left - k >= 9 && R.laps > 12) { let b = null; for (const d of 'SMH') if (legal([a, d], 2)) for (let r = 4; r <= left - k - 4; r++) { const t = old(k) + p1 + cost[a][r] + pit + cost[d][left - k - r]; if (!b || t < b.t) b = { stops: [{ lap: L + k, ty: a }, { lap: L + k + r, ty: d }], t }; } if (b) add(b); }
    }
  }
  if (!out.length) for (const a of 'SMH') if (!used0.includes(a) || new Set(used0).size > 1) add({ stops: [{ lap: L, ty: a }], t: cost[a][left] + pit });
  out.sort((x, y) => x.t - y.t); const lim = out[0].t + 16, keep = [], seen = {};
  // a spread of choices: box now, box soon, box later, stay out, for one stop and for two
  for (const o of out) { const k = o.stops[0] ? o.stops[0].lap - L : -1, b = `${o.stops.length}|${k < 0 ? 'x' : k === 0 ? 'now' : k <= 2 ? 'soon' : k <= 5 ? 'mid' : 'late'}|${o.stops.map((s) => s.ty).join('')}`; if (o.t > lim && keep.length >= 4) continue; if (seen[b]) continue; seen[b] = 1; keep.push(o); if (keep.length >= 13) break; }
  const nowB = out.find((o) => o.stops[0] && o.stops[0].lap === L), stay = out.find((o) => !o.stops[0] || o.stops[0].lap > L); for (const o of [nowB, stay]) if (o && !keep.includes(o)) keep.push(o);
  return keep;
}
onmessage = (e) => {
  const q = e.data;
  try {
    if (q.do === 'cands') { memo.clear(); return postMessage({ id: q.id, cands: candidates(q) }); }
    if (q.do === 'drive') return postMessage({ id: q.id, drive: driveTable(q) });
    if (q.key !== self.__k) { memo.clear(); self.__k = q.key; }
    postMessage({ id: q.id, acc: runs(q, q.plan, q.N, null) });
  } catch (err) { postMessage({ id: q.id, err: String((err && err.stack) || err).slice(0, 400) }); }
};
