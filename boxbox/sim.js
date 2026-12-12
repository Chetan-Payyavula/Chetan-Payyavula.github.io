/* Box Box Manager: race and season simulation (runs on the host; also loads in Node for tests). */
'use strict';

const SIM_RATE = 10;              // race seconds per real second at 1x
const PTS = [25, 18, 15, 12, 10, 8, 6, 4, 2, 1];
const LENGTHS = { sprint: 12, short: 20, medium: 30, long: 44 };

const TEAMS = [
  { name: 'Apex Velocity', short: 'APX', color: '#e8262c', aero: 91, power: 90, rel: 87, drivers: [
    { name: 'Luca Ferrand', code: 'FER', pace: 94, craft: 89, tyre: 84, wet: 86 },
    { name: 'Kai Sorensen', code: 'SOR', pace: 89, craft: 84, tyre: 86, wet: 80 }] },
  { name: 'Nordlicht GP', short: 'NRD', color: '#18c7b3', aero: 90, power: 91, rel: 90, drivers: [
    { name: 'Jonas Weber', code: 'WEB', pace: 92, craft: 90, tyre: 88, wet: 90 },
    { name: 'Mateo Ruiz', code: 'RUI', pace: 88, craft: 85, tyre: 85, wet: 82 }] },
  { name: 'Ember Motorsport', short: 'EMB', color: '#ff8a1f', aero: 90, power: 88, rel: 86, drivers: [
    { name: 'Oscar Lindqvist', code: 'LIN', pace: 93, craft: 87, tyre: 87, wet: 84 },
    { name: 'Theo Marchetti', code: 'MAR', pace: 90, craft: 88, tyre: 82, wet: 85 }] },
  { name: 'Bluefin Racing', short: 'BLF', color: '#2f6bff', aero: 88, power: 87, rel: 88, drivers: [
    { name: 'Aiden Brooks', code: 'BRO', pace: 91, craft: 86, tyre: 83, wet: 88 },
    { name: 'Yuki Tanabe', code: 'TAN', pace: 87, craft: 83, tyre: 86, wet: 81 }] },
  { name: 'Viper GP', short: 'VPR', color: '#2fbf4a', aero: 85, power: 86, rel: 84, drivers: [
    { name: 'Rafael Costa', code: 'COS', pace: 89, craft: 88, tyre: 80, wet: 86 },
    { name: 'Emil Novak', code: 'NOV', pace: 86, craft: 82, tyre: 85, wet: 80 }] },
  { name: 'Halcyon F1', short: 'HAL', color: '#d6dbe2', aero: 84, power: 85, rel: 89, drivers: [
    { name: 'Nathan Cole', code: 'COL', pace: 88, craft: 85, tyre: 88, wet: 83 },
    { name: 'Felix Arnaud', code: 'ARN', pace: 86, craft: 84, tyre: 84, wet: 82 }] },
  { name: 'Kitsune Racing', short: 'KIT', color: '#ff4fa3', aero: 83, power: 83, rel: 83, drivers: [
    { name: 'Hiro Sakamoto', code: 'SAK', pace: 88, craft: 83, tyre: 82, wet: 87 },
    { name: 'Dev Malhotra', code: 'MAL', pace: 85, craft: 82, tyre: 84, wet: 79 }] },
  { name: 'Monolith GP', short: 'MON', color: '#c9a227', aero: 82, power: 84, rel: 85, drivers: [
    { name: 'Sasha Ivanov', code: 'IVA', pace: 87, craft: 86, tyre: 81, wet: 84 },
    { name: 'Ben Okafor', code: 'OKA', pace: 85, craft: 80, tyre: 86, wet: 78 }] },
  { name: 'Aurora Works', short: 'AUR', color: '#8b5cf6', aero: 80, power: 81, rel: 82, drivers: [
    { name: 'Leo Fontaine', code: 'FON', pace: 86, craft: 84, tyre: 83, wet: 82 },
    { name: 'Arjun Rao', code: 'RAO', pace: 84, craft: 81, tyre: 82, wet: 80 }] },
  { name: 'Sabre Racing', short: 'SAB', color: '#f5d90a', aero: 79, power: 80, rel: 80, drivers: [
    { name: 'Max Hollis', code: 'HOL', pace: 85, craft: 83, tyre: 80, wet: 83 },
    { name: 'Tomas Vidal', code: 'VID', pace: 83, craft: 80, tyre: 83, wet: 79 }] },
];

// base lap (s), tyre deg, overtaking difficulty 0-1, rain chance, pit loss (s), safety-car likelihood, power sensitivity
const TRACKS = [
  { name: 'Sakhir', place: 'Bahrain', base: 92, deg: 1.25, ot: 0.35, rain: 0.03, pitLoss: 22, sc: 0.35, pw: 0.5, seed: 11 },
  { name: 'Albert Park', place: 'Australia', base: 80, deg: 0.95, ot: 0.5, rain: 0.2, pitLoss: 20, sc: 0.65, pw: 0.45, seed: 23 },
  { name: 'Monte Carlo', place: 'Monaco', base: 73, deg: 0.7, ot: 0.92, rain: 0.2, pitLoss: 19, sc: 0.65, pw: 0.2, seed: 37 },
  { name: 'Silverstone', place: 'Great Britain', base: 88, deg: 1.15, ot: 0.45, rain: 0.45, pitLoss: 21, sc: 0.35, pw: 0.4, seed: 41 },
  { name: 'Spa', place: 'Belgium', base: 106, deg: 1.0, ot: 0.3, rain: 0.6, pitLoss: 20, sc: 0.45, pw: 0.62, seed: 53 },
  { name: 'Monza', place: 'Italy', base: 81, deg: 0.85, ot: 0.3, rain: 0.15, pitLoss: 24, sc: 0.35, pw: 0.75, seed: 61 },
  { name: 'Suzuka', place: 'Japan', base: 91, deg: 1.2, ot: 0.55, rain: 0.4, pitLoss: 22, sc: 0.4, pw: 0.35, seed: 71 },
  { name: 'Interlagos', place: 'Brazil', base: 71, deg: 1.05, ot: 0.35, rain: 0.55, pitLoss: 21, sc: 0.6, pw: 0.5, seed: 83 },
  { name: 'Marina Bay', place: 'Singapore', base: 94, deg: 1.0, ot: 0.75, rain: 0.3, pitLoss: 27, sc: 0.85, pw: 0.25, seed: 97 },
  { name: 'Las Vegas', place: 'USA', base: 94, deg: 0.8, ot: 0.3, rain: 0.02, pitLoss: 21, sc: 0.5, pw: 0.7, seed: 101 },
];

const TYRES = {
  S: { name: 'Soft', color: '#ff3b3b', pace: 0, wear: 0.052, slick: true },
  M: { name: 'Medium', color: '#ffd21f', pace: 0.55, wear: 0.036, slick: true },
  H: { name: 'Hard', color: '#eeeeee', pace: 1.0, wear: 0.025, slick: true },
  I: { name: 'Intermediate', color: '#30c15b', pace: 0, wear: 0.03, slick: false },
  W: { name: 'Wet', color: '#2f8fff', pace: 0, wear: 0.024, slick: false },
};

const UPGRADES = {
  aero: { name: 'Aero package', desc: '+2 downforce: faster in corners', base: 4, step: 2 },
  power: { name: 'Power unit', desc: '+2 power: faster on straights', base: 4, step: 2 },
  rel: { name: 'Reliability', desc: '+4 reliability: fewer breakdowns', base: 3, step: 1.5 },
  crew: { name: 'Pit crew', desc: '-0.25 s per pit stop', base: 3, step: 2, max: 3 },
};

/* ---------------- helpers ---------------- */
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const rnd = (a, b) => a + Math.random() * (b - a);
const pick = (a) => a[Math.floor(Math.random() * a.length)];
function gauss() { let u = 0, v = 0; while (!u) u = Math.random(); while (!v) v = Math.random(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); }
function shuffle(a) { a = a.slice(); for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; }
const upgradeCost = (k, lv) => +(UPGRADES[k].base + UPGRADES[k].step * lv).toFixed(1);

function wetLoss(c, w) {
  if (TYRES[c].slick) return 14 * w + (w > 0.45 ? 10 * (w - 0.45) : 0);
  if (c === 'I') return 1.8 + 9 * Math.max(0, 0.3 - w) + 9 * Math.max(0, w - 0.7);
  return 3.2 + 9 * Math.max(0, 0.65 - w);
}
function wearLoss(x) { return 2 * x * x + (x > 0.75 ? 40 * (x - 0.75) ** 2 : 0) + (x > 1 ? 4 : 0); }
function wetClass(w) {                    // which tyre family is fastest at wetness w: 'D' (slicks), 'I' or 'W'
  const c = { D: wetLoss('M', w), I: wetLoss('I', w), W: wetLoss('W', w) };
  return Object.keys(c).reduce((a, b) => (c[b] < c[a] ? b : a));
}

/* ---------------- weather ---------------- */
function makeWeather(track, laps) {
  const w0 = Math.random() < track.rain * 0.35 ? rnd(0.35, 0.85) : 0;
  let rain = null;
  if (Math.random() < track.rain) {
    const s = 3 + Math.floor(Math.random() * Math.max(1, laps * 0.6));
    rain = { s, e: Math.min(laps + 2, s + 3 + Math.floor(Math.random() * laps * 0.35)), peak: rnd(0.3, 0.95) };
  }
  const pct = rain ? Math.round(rnd(55, 92)) : Math.round(rnd(0, 30));
  const around = rain ? clamp(rain.s + Math.round(rnd(-2, 2)), 1, laps) : Math.round(rnd(4, laps));
  return { w0, rain, forecast: { pct, around, heavy: !!rain && rain.peak > 0.65, wetStart: w0 > 0 } };
}
function wetness(W, L) {
  let w = W.w0 * Math.max(0, 1 - (L - 1) / 8);
  if (W.rain) {
    const { s, e, peak } = W.rain;
    let r = 0;
    if (L >= s && L <= e) r = peak * Math.min(1, (L - s + 1) / 2);
    else if (L > e) r = peak * Math.max(0, 1 - (L - e) / 5);
    w = Math.max(w, r);
  }
  return clamp(w, 0, 1);
}

/* ---------------- game state ---------------- */
function newGame(code) {
  return {
    phase: 'lobby', code, round: 0, calendar: [],
    settings: { races: 6, len: 'short', equal: true },
    players: [], teams: TEAMS.map((t, i) => ({
      i, name: t.name, short: t.short, color: t.color, aero: t.aero, power: t.power, rel: t.rel,
      owner: null, money: 20, lv: { aero: 0, power: 0, rel: 0, crew: 0 }, points: 0,
      drivers: t.drivers.map((d) => ({ ...d, points: 0, wins: 0, podiums: 0 })),
    })),
    ready: {}, feed: [], feedId: 0, results: null, history: [],
  };
}

function startSeason(G) {
  G.calendar = shuffle(TRACKS.map((_, i) => i)).slice(0, G.settings.races);
  G.round = 0;
  for (const t of G.teams) {
    const base = TEAMS[t.i];
    Object.assign(t, { aero: base.aero, power: base.power, rel: base.rel, money: 20, points: 0, lv: { aero: 0, power: 0, rel: 0, crew: 0 } });
    t.drivers = base.drivers.map((d) => ({ ...d, points: 0, wins: 0, podiums: 0 }));
    if (G.settings.equal && t.owner) {         // same car and driver level for every player team
      Object.assign(t, { aero: 88, power: 88, rel: 88 });
      t.drivers.forEach((d, k) => Object.assign(d, { pace: k ? 87 : 90, craft: 86, tyre: 85, wet: 84 }));
    }
  }
  G.history = [];
  return newRace(G);
}

function feed(G, txt, k = 'info') {
  G.feed.push({ id: ++G.feedId, txt, k, lap: G.race && G.phase === 'race' ? Math.min(G.race.laps, G.race.leaderLap + 1) : 0 });
  if (G.feed.length > 80) G.feed.splice(0, G.feed.length - 80);
}

function newRace(G) {
  const track = TRACKS[G.calendar[G.round]];
  const laps = LENGTHS[G.settings.len] || 20;
  const W = makeWeather(track, laps);
  const R = {
    track, ti: G.calendar[G.round], laps, W, t: 0, speed: 1, paused: false, countdown: 4, sc: null, finishT: Infinity,
    fastest: { t: Infinity, car: null, lap: 0 }, finishOrder: [], over: false, leaderLap: 0, cars: [], overAt: null,
  };
  G.race = R;
  G.phase = 'prerace';
  G.ready = {};
  G.feed = [];
  // qualifying
  const w = W.w0;
  for (const t of G.teams) {
    t.drivers.forEach((d, di) => {
      const car = {
        id: t.i * 2 + di, ti: t.i, di, tyre: 'M', wear: 0, age: 0, mode: 'normal', auto: !t.owner, lap: 0,
        cross: [0], pure: [0], pitArr: [false], scArr: [false], box: null, pitAt: null, nextTyre: null, stops: 0,
        used: [], wetUsed: false, status: 'run', dnf: null, best: null, last: null, pen: 0, grid: 0, q: 0,
      };
      car.q = track.base - 2.5 + carPerf(G, car) + driverPace(G, car) + Math.min(wetLoss('S', w), wetLoss('I', w), wetLoss('W', w)) * (1.25 - getDriver(G, car).wet / 200) + w * 3 + gauss() * 0.22;
      R.cars.push(car);
    });
  }
  const order = R.cars.slice().sort((a, b) => a.q - b.q);
  order.forEach((c, i) => { c.grid = i + 1; });
  const start = wetClass(w);
  for (const c of R.cars) c.tyre = start === 'D' ? pick(['S', 'M', 'M', 'H']) : start;
  feed(G, `Round ${G.round + 1}: ${track.name} (${track.place}). ${getDriver(G, order[0]).name} takes pole for ${G.teams[order[0].ti].name}.`);
  return R;
}

const getTeam = (G, car) => G.teams[car.ti];
const getDriver = (G, car) => G.teams[car.ti].drivers[car.di];
function carPerf(G, car) {
  const t = getTeam(G, car), pw = G.race.track.pw;
  return (95 - ((1 - pw) * t.aero + pw * t.power)) * 0.11;
}
const driverPace = (G, car) => (96 - getDriver(G, car).pace) * 0.045;
function wearRate(G, car, c, mode) {
  const R = G.race, d = getDriver(G, car);
  const w = wetness(R.W, Math.max(1, car.lap + 1));
  let r = TYRES[c].wear * R.track.deg * (25 / R.laps) * (1.14 - d.tyre * 0.003);
  if (c === 'I') r *= 1 + 2 * Math.max(0, 0.3 - w) / 0.3;
  if (c === 'W') r *= 1 + 2.5 * Math.max(0, 0.55 - w) / 0.55;
  if (TYRES[c].slick && w > 0.2) r *= 0.8;
  return r * ({ push: 1.35, normal: 1, save: 0.7 }[mode || car.mode]);
}

function startRace(G) {
  const R = G.race;
  G.phase = 'race';
  G.ready = {};
  for (const c of R.cars) {
    c.cross[0] = (c.grid - 1) * 0.28;
    c.used = [c.tyre];
    if (!TYRES[c.tyre].slick) c.wetUsed = true;
  }
  feed(G, `Lights out and away we go at ${R.track.name}!`, 'sc');
  const ord = R.cars.slice().sort((a, b) => a.grid - b.grid);
  for (const c of ord) computeLap(G, c, 1);
}

function leaderLap(R) { return Math.max(0, ...R.cars.filter((c) => c.status !== 'dnf').map((c) => c.lap)); }
const scActive = (R) => !!R.sc;

/* ---------------- lap model ---------------- */
function lapTime(G, car, L, w) {
  const R = G.race, d = getDriver(G, car);
  let t = R.track.base + carPerf(G, car) + driverPace(G, car);
  t += TYRES[car.tyre].pace + wearLoss(car.wear);
  t += wetLoss(car.tyre, w) * (1.25 - d.wet / 200) + w * 3;
  t += 1.6 * (1 - (L - 1) / R.laps);                         // fuel burn
  t += { push: -0.35, normal: 0, save: 0.5 }[car.mode];
  t += gauss() * (0.16 + (100 - d.craft) * 0.004);
  if (L === 1) t += 3.5 + gauss() * 0.45 - (d.craft - 85) * 0.02;
  return t;
}

function aheadOf(R, car, L, before) {
  let best = null;
  for (const o of R.cars) {
    if (o === car || o.status === 'dnf' || o.dnf || o.cross.length <= L) continue;
    const s = o.cross[L - 1];
    if (s <= before && (!best || s > best.cross[L - 1])) best = o;
  }
  return best;
}

function dryChoice(G, car, left) {
  const opts = ['S', 'M', 'H'].map((c) => ({ c, life: 0.74 / wearRate(G, car, c, 'normal') })).filter((o) => o.life >= left);
  const wetUsed = car.wetUsed, needNew = !wetUsed && new Set(car.used.filter((c) => TYRES[c].slick)).size < 2;
  let pool = opts;
  if (needNew) { const p2 = opts.filter((o) => !car.used.includes(o.c)); if (p2.length) pool = p2; }
  if (!pool.length) {
    const alt = needNew ? ['M', 'H', 'S'].filter((c) => !car.used.includes(c)) : ['M'];
    return alt[0] || 'M';
  }
  return pool.reduce((a, b) => (TYRES[b.c].pace < TYRES[a.c].pace ? b : a)).c;
}

// what a race engineer would do now (AI teams, and player cars with the engineer switched on)
function engineerCall(G, car, L) {
  const R = G.race, left = R.laps - L + 1;
  const wNow = wetness(R.W, L), wNext = wetness(R.W, L + 1);
  const cls = wetClass((wNow + wNext) / 2), mine = TYRES[car.tyre].slick ? 'D' : car.tyre;
  if (left <= 1) return null;
  if (cls !== mine) {
    const gain = wetLoss(mine === 'D' ? car.tyre : mine, wNow) - wetLoss(cls === 'D' ? 'M' : cls, wNow);
    if (gain > 1.2) return { box: cls === 'D' ? dryChoice(G, car, left) : cls, why: 'weather' };
  }
  const sc = scActive(R);
  car.thr = car.thr || rnd(0.62, 0.74);
  const endWear = car.wear + wearRate(G, car, car.tyre, 'normal') * left;
  if (mine === 'D') {
    if ((car.wear > car.thr && left > 2) || (sc && car.wear > 0.33 && left > 4) || (endWear > 0.95 && car.wear > 0.5 && left > 3))
      return { box: dryChoice(G, car, left), why: sc ? 'sc' : 'tyres' };
    if (!car.wetUsed && new Set(car.used).size < 2 && left <= 4 && left > 1) return { box: dryChoice(G, car, left), why: 'rule' };
  } else if (car.wear > 0.8 && left > 3) return { box: car.tyre, why: 'tyres' };
  return null;
}

function aiDecide(G, car, L) {
  if (car.box || car.pitAt) return;
  const call = engineerCall(G, car, L);
  if (call && (call.why !== 'weather' || Math.random() < 0.8)) car.box = call.box;
  const R = G.race, left = R.laps - L + 1;
  const ahead = aheadOf(R, car, L, car.cross[L - 1]);
  const gap = ahead ? car.cross[L - 1] - ahead.cross[L - 1] : 99;
  car.mode = car.wear > 0.58 && left > 4 ? 'save' : (gap < 1.2 && car.wear < 0.55) || left <= 3 ? 'push' : 'normal';
}

function pitTime(G, car) {
  const R = G.race, t = getTeam(G, car);
  let stat = 2.5 - t.lv.crew * 0.25 + Math.abs(gauss()) * 0.25;
  let slow = false;
  if (Math.random() < 0.06) { stat += rnd(2, 6); slow = true; }
  return { loss: R.track.pitLoss * (scActive(R) ? 0.55 : 1) + stat, stat, slow };
}

function computeLap(G, car, L) {
  const R = G.race, d = getDriver(G, car), team = getTeam(G, car);
  const start = car.cross[L - 1];
  const w = wetness(R.W, L);
  if (car.auto) aiDecide(G, car, L);
  const sc = scActive(R);
  let raw = sc ? R.track.base * 1.35 + rnd(0, 0.4) : lapTime(G, car, L, w);
  // tyre wear this lap
  car.wear += wearRate(G, car, car.tyre, sc ? 'save' : car.mode) * (sc ? 0.5 : 1);
  car.age += 1;
  if (car.wear > 1.02 && Math.random() < 0.12 && !car.box) {   // puncture: limp in and pit
    raw += 18;
    car.box = TYRES[car.tyre].slick ? dryChoice(G, car, R.laps - L) : car.tyre;
    feed(G, `PUNCTURE for ${d.name} (${team.short})! The tyres were completely gone.`, 'dnf');
  }
  let pit = null;
  if (car.box && L < R.laps) { pit = pitTime(G, car); car.pitAt = L; car.nextTyre = car.box; car.box = null; car.pitInfo = pit; }
  else if (car.box && L >= R.laps) car.box = null;
  let arr = start + raw + (pit ? pit.loss : 0);
  // racing the car ahead
  if (!pit) {
    let A = aheadOf(R, car, L, start), tries = 0;
    while (A && tries < 4) {
      tries++;
      const aEnd = A.cross[L], gap0 = start - A.cross[L - 1];
      if (A.pitAt === L || !isFinite(aEnd)) { A = aheadOf(R, car, L, A.cross[L - 1] - 1e-6); continue; }
      if (sc) { arr = Math.max(arr, aEnd + 0.7); break; }
      if (arr > aEnd + 0.35 || gap0 > 2.2) break;
      const margin = aEnd - arr;
      if (margin > 0) {
        const p = clamp(0.2 + 0.45 * margin - R.track.ot * 0.55 + (d.craft - getDriver(G, A).craft) * 0.012 + (L === 1 ? 0.15 : 0) + (gap0 < 1 ? 0.1 : 0), 0.04, 0.9);
        if (Math.random() < p) {
          arr = Math.min(arr, aEnd - 0.12);
          passEvent(G, car, A);
          A = aheadOf(R, car, L, A.cross[L - 1] - 1e-6);
          continue;
        }
      }
      arr = aEnd + 0.25 + Math.random() * 0.35;
      car.wear += 0.004;
      break;
    }
  }
  // incidents
  const pFail = ((100 - team.rel) / 100) * 0.006 * (car.mode === 'push' ? 1.3 : 1);
  const pCrash = sc ? 0 : 0.0006 + w * 0.006 * (1.2 - d.wet / 100) + (car.mode === 'push' ? 0.0008 : 0) + (L === 1 ? 0.006 : 0)
    + (TYRES[car.tyre].slick && w > 0.35 ? 0.02 : 0);
  const roll = Math.random();
  if (roll < pFail + pCrash) {
    const f = rnd(0.1, 0.9);
    car.dnf = { t: start + raw * f, f, cause: roll < pFail ? pick(['engine failure', 'gearbox failure', 'hydraulics issue', 'brake failure']) : pick(['crash', 'spin into the wall', 'collision damage']) };
    arr = Infinity;
  }
  car.cross[L] = arr;
  car.pure[L] = raw;
  car.pitArr[L] = !!pit;
  car.scArr[L] = sc;
  if (L === R.laps && isFinite(arr)) R.finishT = Math.min(R.finishT, arr);
}

function passEvent(G, car, A) {
  const tc = getTeam(G, car), ta = getTeam(G, A);
  const dc = getDriver(G, car), da = getDriver(G, A);
  const pc = G.players.find((p) => p.team === tc.i), pa = G.players.find((p) => p.team === ta.i);
  if (pc && pa && pc !== pa) {
    const lines = [
      `${dc.name} sends it past ${da.name}! ${pa.name} will not be happy with that.`,
      `${pc.name}'s ${dc.code} makes ${pa.name}'s ${da.code} look slow. Brutal.`,
      `Wheel to wheel... and ${dc.code} gets the job done on ${da.code}. Point to ${pc.name}.`,
      `${da.code} left the door open and ${dc.code} walked right through. Sorry ${pa.name}.`,
    ];
    feed(G, pick(lines), 'pass');
  } else if (pc || pa) feed(G, `${dc.code} (${tc.short}) overtakes ${da.code} (${ta.short}).`, 'pass');
}

// box this lap if the car hasn't reached the pit entry yet, otherwise next lap
function requestBox(G, car, tyre, nowT) {
  const R = G.race, L = car.lap + 1;
  if (car.status !== 'run' || car.dnf || L >= R.laps) return false;
  const s = car.cross[L - 1], e = car.cross[L];
  const frac = (nowT - s) / Math.max(1, car.pure[L]);
  if (car.pitAt === L) { car.nextTyre = tyre; return true; }
  if (frac < 0.8 && !car.pitArr[L] && isFinite(e)) {
    const p = pitTime(G, car);
    car.cross[L] = e + p.loss;
    car.pitArr[L] = true;
    car.pitAt = L;
    car.nextTyre = tyre;
    car.pitInfo = p;
    if (L === R.laps) R.finishT = Infinity;
    return true;
  }
  car.box = tyre;
  return true;
}

function cancelBox(G, car, nowT) {
  const L = car.lap + 1;
  if (car.box) { car.box = null; return true; }
  if (car.pitAt === L) {
    const frac = (nowT - car.cross[L - 1]) / Math.max(1, car.pure[L]);
    if (frac >= 0.8) return false;
    car.cross[L] -= car.pitInfo.loss;
    car.pitArr[L] = false;
    car.pitAt = null;
    car.nextTyre = null;
    return true;
  }
  return false;
}

/* ---------------- running the race ---------------- */
function advance(G, dtReal) {
  const R = G.race;
  if (!R || G.phase !== 'race' || R.over) return;
  if (R.countdown > -1) R.countdown -= dtReal;          // keeps going below 0 for a moment so the GO! light can show
  if (R.countdown > 0) return;
  if (R.paused) return;
  R.t += dtReal * SIM_RATE * R.speed;
  process(G);
}

function process(G) {
  const R = G.race;
  for (let guard = 0; guard < 2000; guard++) {
    let next = null, nt = Infinity, kind = null;
    for (const c of R.cars) {
      if (c.status !== 'run') continue;
      if (c.dnf && c.dnf.t < nt) { nt = c.dnf.t; next = c; kind = 'dnf'; }
      const e = c.cross[c.lap + 1];
      if (!c.dnf && e < nt) { nt = e; next = c; kind = 'lap'; }
    }
    if (!next || nt > R.t) break;
    if (kind === 'dnf') retire(G, next);
    else completeLap(G, next);
  }
  if (R.cars.every((c) => c.status !== 'run') && !R.over) { R.over = true; R.overAt = R.t; }
}

function retire(G, car) {
  const R = G.race, d = getDriver(G, car), t = getTeam(G, car);
  car.status = 'dnf';
  car.dnfLap = car.lap;
  const crash = /crash|spin|collision/.test(car.dnf.cause);
  feed(G, `${d.name} (${t.short}) is OUT: ${car.dnf.cause} on lap ${car.lap + 1}.`, 'dnf');
  if (!R.sc && Math.random() < (crash ? 0.75 : 0.3) * (0.5 + R.track.sc * 0.6) && leaderLap(R) < R.laps - 2) {
    R.sc = { until: leaderLap(R) + 3 };
    feed(G, 'SAFETY CAR deployed! Cheap pit stops are on the table.', 'sc');
  }
}

function completeLap(G, car) {
  const R = G.race, L = car.lap + 1, team = getTeam(G, car), d = getDriver(G, car);
  car.lap = L;
  const lt = car.cross[L] - car.cross[L - 1];
  car.last = lt;
  if (!car.pitArr[L] && !car.scArr[L] && L > 1 && !(car.pitAt === L - 1)) {
    if (!car.best || lt < car.best) car.best = lt;
    if (lt < R.fastest.t) {
      const first = !R.fastest.car;
      R.fastest = { t: lt, car: car.id, lap: L };
      if (!first && team.owner !== null) feed(G, `Fastest lap for ${d.name} (${team.short}): ${fmtLap(lt)}.`, 'fl');
    }
  }
  if (car.pitAt === L) {
    const p = car.pitInfo || {};
    car.tyre = car.nextTyre || car.tyre;
    car.wear = 0; car.age = 0; car.stops++;
    if (!car.used.includes(car.tyre)) car.used.push(car.tyre);
    if (!TYRES[car.tyre].slick) car.wetUsed = true;
    car.pitAt = null; car.nextTyre = null;
    if (team.owner !== null || p.slow)
      feed(G, `${d.code} (${team.short}) pits for ${TYRES[car.tyre].name}s: ${(p.stat || 2.5).toFixed(1)} s stop${p.slow ? '. SLOW STOP, that hurts!' : '.'}`, 'pit');
  }
  const lead = leaderLap(R);
  if (lead > R.leaderLap) {
    R.leaderLap = lead;
    const w = wetness(R.W, lead + 1), wPrev = wetness(R.W, lead);
    if (w > 0.15 && wPrev <= 0.15) feed(G, 'RAIN is falling! The track is getting wet.', 'rain');
    if (w <= 0.15 && wPrev > 0.15) feed(G, 'The rain has stopped and a dry line is appearing.', 'rain');
    if (R.sc && lead >= R.sc.until) { R.sc = null; feed(G, 'Safety car is in. GREEN FLAG, racing resumes!', 'sc'); }
    if (lead === R.laps - 1) feed(G, 'FINAL LAP!', 'sc');
  }
  if (L >= R.laps || car.cross[L] >= R.finishT) {
    car.status = 'fin';
    R.finishOrder.push(car.id);
    if (R.finishOrder.length === 1) feed(G, `CHEQUERED FLAG! ${d.name} wins for ${team.name}!`, 'sc');
    return;
  }
  computeLap(G, car, L + 1);
}

/* ---------------- what everyone sees ---------------- */
function progress(c, t) {
  if (c.status === 'fin') return c.lap;
  if (c.status === 'dnf') return c.dnfLap + c.dnf.f;
  const L = c.lap + 1, s = c.cross[L - 1], e = c.cross[L];
  if (c.dnf && t >= c.dnf.t) return c.lap + c.dnf.f;
  const dur = c.pitArr[L] ? c.pure[L] : e - s;
  let f = (t - s) / Math.max(1, isFinite(dur) ? dur : c.pure[L]);
  if (c.pitArr[L]) f = Math.min(f, 0.985);
  return c.lap + clamp(f, -0.2, 0.9995);
}

function fmtLap(t) { if (t == null || !isFinite(t)) return '-'; const m = Math.floor(t / 60); return `${m}:${(t - m * 60).toFixed(3).padStart(6, '0')}`; }

function standingOrder(R, t) {
  const pr = new Map(R.cars.map((c) => [c.id, progress(c, t)]));
  const fin = R.finishOrder.map((id) => R.cars[id]);
  const run = R.cars.filter((c) => c.status === 'run').sort((a, b) => pr.get(b.id) - pr.get(a.id));
  const dnf = R.cars.filter((c) => c.status === 'dnf').sort((a, b) => pr.get(b.id) - pr.get(a.id));
  return { order: [...fin, ...run, ...dnf], pr };
}

function gapText(a, ref, prA, prRef) {
  if (!ref) return '';
  const down = Math.floor(prRef - prA + 1e-9);
  if (down >= 1) return `+${down} LAP${down > 1 ? 'S' : ''}`;
  let k = Math.min(a.lap, ref.lap);
  if (k < 1) return '';
  const g = a.cross[k] - ref.cross[k];
  return isFinite(g) ? `+${Math.max(0, g).toFixed(1)}` : '';
}

function raceView(G) {
  const R = G.race;
  if (!R) return null;
  const t = R.t;
  if (G.phase === 'prerace') {                     // before the start: the qualifying order
    const grid = R.cars.slice().sort((a, b) => a.grid - b.grid);
    return {
      ti: R.ti, laps: R.laps, lap: 0, t: 0, speed: R.speed, paused: false, countdown: R.countdown, over: false, sc: false,
      w: +R.W.w0.toFixed(2), forecast: R.W.forecast, fastest: null,
      cars: grid.map((c) => { const d = getDriver(G, c); return { id: c.id, ti: c.ti, di: c.di, code: d.code, name: d.name, pos: c.grid, grid: c.grid, tyre: c.tyre, q: +(c.q - grid[0].q).toFixed(3) }; }),
    };
  }
  const { order, pr } = standingOrder(R, t);
  const leader = order[0];
  const cars = order.map((c, i) => {
    const L = c.lap + 1;
    const d = getDriver(G, c), tm = getTeam(G, c);
    return {
      id: c.id, ti: c.ti, di: c.di, code: d.code, name: d.name, pos: i + 1, grid: c.grid, lap: c.lap, st: c.status,
      s: c.cross[L - 1], e: isFinite(c.cross[L]) ? c.cross[L] : null, p: c.pure[L] || null, pit: !!c.pitArr[L],
      dnfT: c.dnf ? c.dnf.t : null, dnfF: c.dnf ? c.dnf.f : null, dnfCause: c.dnf ? c.dnf.cause : null,
      tyre: c.tyre, wear: +c.wear.toFixed(3), age: c.age, stops: c.stops, mode: c.mode, auto: c.auto,
      box: c.pitAt === L ? c.nextTyre : c.box, boxLap: c.pitAt === L ? L : c.box ? L + 1 : null,
      last: c.last, best: c.best, used: c.used, wetUsed: c.wetUsed,
      gap: i === 0 ? (c.status === 'fin' ? 'WINNER' : 'LEADER') : c.status === 'dnf' ? 'DNF' : gapText(c, leader, pr.get(c.id), pr.get(leader.id)),
      int: i === 0 || c.status === 'dnf' ? '' : gapText(c, order[i - 1], pr.get(c.id), pr.get(order[i - 1].id)),
      advice: tm.owner !== null ? adviceFor(G, c) : null,
    };
  });
  const lead = Math.min(R.laps, R.leaderLap + (R.finishOrder.length ? 0 : 1));
  return {
    ti: R.ti, laps: R.laps, lap: lead, t, speed: R.speed, paused: R.paused, countdown: R.countdown, over: R.over,
    sc: !!R.sc, w: +wetness(R.W, Math.max(1, lead)).toFixed(2), forecast: R.W.forecast, fastest: R.fastest, cars,
  };
}

function adviceFor(G, c) {
  const R = G.race;
  if (c.status === 'fin') return 'Chequered flag. Car home.';
  if (c.status === 'dnf') return 'Car retired.';
  if (G.phase !== 'race') return '';
  const L = c.lap + 1, left = R.laps - L + 1;
  if (c.pitAt === L) return `Boxing at the end of this lap for ${TYRES[c.nextTyre].name}s.`;
  if (c.box) return `Boxing at the end of next lap for ${TYRES[c.box].name}s.`;
  const call = engineerCall(G, c, L);
  const wNow = wetness(R.W, L);
  if (call && call.why === 'weather') return `Weather! ${TYRES[call.box].name}s are faster now. Box, box!`;
  if (call && call.why === 'sc') return `Safety car: a stop costs only half the time. Box for ${TYRES[call.box].name}s?`;
  if (call && call.why === 'rule') return `You must use 2 dry compounds or take a +20 s penalty. Box for ${TYRES[call.box].name}s.`;
  if (call && call.why === 'tyres') return `Tyres are at ${Math.round(c.wear * 100)}%. Box for ${TYRES[call.box].name}s.`;
  for (let k = 1; k <= 3; k++) if (wetness(R.W, L + k) > 0.2 && wNow <= 0.2) return `Rain expected in about ${k} lap${k > 1 ? 's' : ''}. Be ready for Inters.`;
  if (c.wear > 0.5) return `Tyres at ${Math.round(c.wear * 100)}%: the pit window is open.`;
  if (left <= 3) return 'Final laps. Push if the tyres allow it.';
  return `Tyres OK (${Math.round(c.wear * 100)}%). ${left} laps to go.`;
}

/* ---------------- after the race ---------------- */
function finishRace(G) {
  const R = G.race;
  const fin = R.finishOrder.map((id) => R.cars[id]);
  for (const c of fin) {
    c.total = c.cross[c.lap];
    if (!c.wetUsed && new Set(c.used).size < 2) {
      c.pen = 20;
      feed(G, `${getDriver(G, c).name} gets a +20 s penalty for using only one dry tyre compound.`, 'dnf');
    }
  }
  fin.sort((a, b) => b.lap - a.lap || a.total + a.pen - (b.total + b.pen));
  const dnf = R.cars.filter((c) => c.status === 'dnf').sort((a, b) => b.lap - a.lap);
  const cls = [...fin, ...dnf];
  const winner = fin[0];
  const rows = cls.map((c, i) => {
    const d = getDriver(G, c), t = getTeam(G, c);
    let pts = c.status === 'fin' && i < 10 ? PTS[i] : 0;
    const fl = R.fastest.car === c.id && i < 10 && c.status === 'fin';
    if (fl) pts += 1;
    d.points += pts; t.points += pts;
    if (i === 0) d.wins++;
    if (i < 3 && c.status === 'fin') d.podiums++;
    const gap = i === 0 ? fmtLap(c.total) : c.status === 'dnf' ? `DNF (${c.dnf.cause})`
      : c.lap < winner.lap ? `+${winner.lap - c.lap} lap${winner.lap - c.lap > 1 ? 's' : ''}` : `+${(c.total + c.pen - winner.total - winner.pen).toFixed(3)}`;
    return { pos: i + 1, id: c.id, ti: c.ti, di: c.di, code: d.code, name: d.name, team: t.name, color: t.color, grid: c.grid,
      gap, pts, fl, stops: c.stops, pen: c.pen, best: c.best };
  });
  const money = {};
  for (const t of G.teams) {
    const pts = rows.filter((r) => r.ti === t.i).reduce((s, r) => s + r.pts, 0);
    const earn = +(3 + pts * 0.5).toFixed(1);
    t.money = +(t.money + earn).toFixed(1);
    money[t.i] = { pts, earn };
    if (t.owner === null) {             // AI teams develop their cars too
      t.aero = Math.min(99, t.aero + Math.round(rnd(0, 1.6)));
      t.power = Math.min(99, t.power + Math.round(rnd(0, 1.6)));
    }
  }
  G.results = { round: G.round, ti: R.ti, rows, money, fastest: R.fastest.car != null ? { code: getDriver(G, R.cars[R.fastest.car]).code, t: R.fastest.t } : null };
  G.history.push({ ti: R.ti, winner: rows[0].code, wteam: rows[0].team });
  G.phase = 'results';
  G.ready = {};
}

function buy(G, ti, k) {
  const t = G.teams[ti];
  if (!UPGRADES[k]) return false;
  if (UPGRADES[k].max != null && t.lv[k] >= UPGRADES[k].max) return false;
  const cost = upgradeCost(k, t.lv[k]);
  if (t.money < cost) return false;
  t.money = +(t.money - cost).toFixed(1);
  t.lv[k]++;
  if (k === 'aero') t.aero = Math.min(99, t.aero + 2);
  if (k === 'power') t.power = Math.min(99, t.power + 2);
  if (k === 'rel') t.rel = Math.min(99, t.rel + 4);
  return true;
}

function nextRound(G) {
  G.round++;
  if (G.round >= G.calendar.length) { G.phase = 'final'; G.race = null; G.ready = {}; return; }
  newRace(G);
}

function driverStandings(G) {
  return G.teams.flatMap((t) => t.drivers.map((d, di) => ({ ...d, ti: t.i, di, team: t.name, color: t.color, owner: t.owner })))
    .sort((a, b) => b.points - a.points || b.wins - a.wins);
}
function teamStandings(G) { return G.teams.slice().sort((a, b) => b.points - a.points); }

const Sim = { SIM_RATE, PTS, LENGTHS, TEAMS, TRACKS, TYRES, UPGRADES, clamp, rnd, pick, gauss, wetLoss, wearLoss, wetClass, wetness,
  makeWeather, newGame, startSeason, newRace, startRace, advance, process, requestBox, cancelBox, raceView, progress, finishRace,
  buy, nextRound, driverStandings, teamStandings, fmtLap, feed, upgradeCost, getDriver, getTeam, engineerCall, wearRate };
if (typeof module !== 'undefined') module.exports = Sim;
if (typeof window !== 'undefined') window.Sim = Sim;
