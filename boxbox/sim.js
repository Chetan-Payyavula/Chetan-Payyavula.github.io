/* Box Box Manager: race and season simulation (runs on the host; also loads in Node for tests). */
'use strict';

const SIM_RATE = 3;               // race seconds per real second at 1x (a 90 s lap takes 30 s)
const SPEEDS = [1, 2, 3, 5];
const SPEED_MULT = { 1: 1, 2: 1.6, 3: 2.3, 5: 5 };     // 3x runs a bit slower than its label
const speedOf = (v) => SPEED_MULT[v] || v || 1;
const PTS = [25, 18, 15, 12, 10, 8, 6, 4, 2, 1];
const LENGTHS = { sprint: 12, short: 20, medium: 30, long: 44 };
const REAL_LAPS = { 'Australian GP': 58, 'Chinese GP': 56, 'Japanese GP': 53, 'Miami GP': 57, 'Canadian GP': 70, 'Monaco GP': 78, 'Barcelona GP': 66,
  'Austrian GP': 71, 'British GP': 52, 'Belgian GP': 44, 'Hungarian GP': 70, 'Dutch GP': 72, 'Italian GP': 53, 'Spanish GP': 57, 'Azerbaijan GP': 51,
  'Bahrain GP': 57, 'Singapore GP': 62, 'United States GP': 56, 'Mexico City GP': 71, 'São Paulo GP': 71, 'Las Vegas GP': 50, 'Qatar GP': 57, 'Abu Dhabi GP': 58 };
const DISTANCES = [25, 45, 70, 100];
const raceLaps = (track, dist) => Math.max(5, Math.round((REAL_LAPS[track.gp] || 57) * (dist || 45) / 100));

// 2026 grid. color = timing-tower colour, body/accent/accent2 = car livery
const T = (name, short, color, body, accent, accent2, aero, power, rel, drivers) => ({ name, short, color, body, accent, accent2, aero, power, rel, drivers });
const D = (name, code, pace, craft, tyre, wet) => ({ name, code, pace, craft, tyre, wet });
const hash = (str) => { let h = 7; for (const ch of str) h = (h * 31 + ch.charCodeAt(0)) % 9973; return h; };
// the skills beyond the original four, filled in from the driver's profile (with a small personal spread)
function withSkills(d) {
  const j = (k) => ((hash(d.name + k) % 5) - 2);
  return { quali: d.pace + j('q'), cons: Math.round((d.craft + d.tyre) / 2) + j('c'), starts: d.craft - 2 + j('s'), fit: 88 + j('f') * 2,
    brake: Math.round((d.pace + d.craft) / 2) + j('b'), ...d };
}
const SKILL_KEYS = ['pace', 'quali', 'craft', 'brake', 'tyre', 'cons', 'wet', 'starts', 'fit'];
const salaryOf = (d) => +(0.15 + Math.max(0, (SKILL_KEYS.reduce((a, k) => a + d[k], 0) / SKILL_KEYS.length) - 80) * 0.03).toFixed(2);
const TEAMS = [
  T('McLaren', 'MCL', '#FF8000', '#FF8000', '#1a1a1a', '#47c7fc', 90, 90, 88, [D('Lando Norris', 'NOR', 95, 90, 89, 88), D('Oscar Piastri', 'PIA', 93, 89, 90, 86)]),
  T('Mercedes', 'MER', '#27F4D2', '#2b2f33', '#27F4D2', '#c8ccd0', 90, 91, 89, [D('George Russell', 'RUS', 93, 89, 88, 90), D('Kimi Antonelli', 'ANT', 91, 86, 84, 87)]),
  T('Red Bull Racing', 'RBR', '#3671C6', '#1b2a5c', '#e10600', '#ffc906', 88, 90, 86, [D('Max Verstappen', 'VER', 96, 96, 90, 97), D('Isack Hadjar', 'HAD', 88, 85, 84, 85)]),
  T('Ferrari', 'FER', '#E8002D', '#dc0000', '#ffffff', '#ffd700', 90, 90, 87, [D('Charles Leclerc', 'LEC', 94, 90, 86, 88), D('Lewis Hamilton', 'HAM', 92, 94, 92, 95)]),
  T('Williams', 'WIL', '#1868DB', '#1868db', '#ffffff', '#0b1f4d', 86, 87, 87, [D('Carlos Sainz', 'SAI', 90, 90, 90, 88), D('Alexander Albon', 'ALB', 88, 88, 88, 86)]),
  T('Racing Bulls', 'RB', '#6692FF', '#f2f4f8', '#1634cb', '#e10600', 85, 85, 86, [D('Liam Lawson', 'LAW', 85, 84, 82, 82), D('Arvid Lindblad', 'LIN', 84, 82, 82, 82)]),
  T('Alpine', 'ALP', '#FF87BC', '#0a62c4', '#ff87bc', '#0b1530', 85, 86, 85, [D('Pierre Gasly', 'GAS', 87, 87, 86, 87), D('Franco Colapinto', 'COL', 84, 83, 82, 82)]),
  T('Haas', 'HAA', '#B6BABD', '#f0f0f0', '#1a1a1a', '#e10600', 84, 85, 85, [D('Esteban Ocon', 'OCO', 86, 87, 85, 88), D('Oliver Bearman', 'BEA', 86, 85, 84, 84)]),
  T('Aston Martin', 'AMR', '#229971', '#006f62', '#cedc00', '#0b2b26', 83, 84, 84, [D('Fernando Alonso', 'ALO', 90, 95, 92, 94), D('Lance Stroll', 'STR', 83, 82, 82, 85)]),
  T('Audi', 'AUD', '#FF2D2D', '#9aa1a8', '#1a1a1a', '#f50537', 83, 84, 84, [D('Nico Hülkenberg', 'HUL', 86, 88, 88, 89), D('Gabriel Bortoleto', 'BOR', 86, 84, 85, 85)]),
  T('Cadillac', 'CAD', '#C9A34E', '#141414', '#ffffff', '#c9a34e', 81, 82, 83, [D('Sergio Pérez', 'PER', 86, 90, 92, 87), D('Valtteri Bottas', 'BOT', 86, 87, 88, 86)]),
];

// real circuits, in 2026 calendar order (outlines + characteristics in tracks.js)
const TRACKS = typeof F1_TRACKS !== 'undefined' ? F1_TRACKS : require('./tracks.js');

const TYRES = {
  S: { name: 'Soft', color: '#ff3b3b', pace: 0, wr: [0.05, 0.08], slick: true },
  M: { name: 'Medium', color: '#ffd21f', pace: 0.4, wr: [0.04, 0.07], slick: true },
  H: { name: 'Hard', color: '#eeeeee', pace: 0.8, wr: [0.03, 0.06], slick: true },
  I: { name: 'Intermediate', color: '#30c15b', pace: 0, wr: [0.04, 0.06], slick: false },
  W: { name: 'Wet', color: '#2f8fff', pace: 0, wr: [0.03, 0.05], slick: false },
};

const UPGRADES = {
  frontwing: { name: 'Front wing', desc: '+2 aero: sharper in slow corners', base: 4, step: 2, races: 1, fx: { aero: 2 } },
  floor: { name: 'Floor', desc: '+3 aero: more grip everywhere', base: 7, step: 3, races: 2, fx: { aero: 3 } },
  rearwing: { name: 'Low-drag rear wing', desc: '+2 power: higher top speed', base: 4, step: 2, fx: { power: 2 } },
  engine: { name: 'Power unit', desc: '+3 power: stronger acceleration', base: 7, step: 3, races: 2, fx: { power: 3 } },
  suspension: { name: 'Suspension', desc: '-6% tyre wear', base: 4, step: 2, max: 4, fx: { tyre: 1 } },
  cooling: { name: 'Cooling & brakes', desc: '+4 reliability: fewer failures', base: 3, step: 1.5, fx: { rel: 4 } },
  crew: { name: 'Pit crew training', desc: '-0.25 s every pit stop', base: 3, step: 2, max: 3, pit: true, fx: { crew: 1 } },
  pitgear: { name: 'Pit equipment', desc: 'Faster wheel guns and jacks: -0.15 s a stop, fewer slow stops', base: 3, step: 2, max: 3, pit: true, fx: { pitgear: 1 } },
  simulator: { name: 'Driver simulator', desc: '+1 pace for both drivers', base: 5, step: 3, max: 4, fx: { pace: 1 } },
};
const zeroLv = () => Object.fromEntries(Object.keys(UPGRADES).map((k) => [k, 0]));
const QSEG = [{ n: 'Q1', len: 900, keep: 16 }, { n: 'Q2', len: 720, keep: 10 }, { n: 'Q3', len: 600, keep: 0 }];   // long enough for three runs

/* ---------------- helpers ---------------- */
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const rnd = (a, b) => a + Math.random() * (b - a);
const pick = (a) => a[Math.floor(Math.random() * a.length)];
function gauss() { let u = 0, v = 0; while (!u) u = Math.random(); while (!v) v = Math.random(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); }
function shuffle(a) { a = a.slice(); for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; }
// every part gets dearer each level, and every purchase makes the next one a little dearer (a good technical director cuts it)
function upgradeCost(k, lv, t) {
  const bought = t ? t.bought || 0 : 0, td = t && t.staff ? t.staff.td || 0 : 0;
  return +(UPGRADES[k].base * Math.pow(1.22, lv) * (1 + 0.03 * bought) * (1 - 0.05 * td)).toFixed(1);
}
const nextCarCost = (t) => +(5 * Math.pow(1.3, t.nextCar || 0) * (1 - 0.05 * ((t.staff && t.staff.td) || 0))).toFixed(1);

function wetLoss(c, w) {
  if (TYRES[c].slick) return 14 * w + (w > 0.45 ? 10 * (w - 0.45) : 0);
  if (c === 'I') return 1.8 + 9 * Math.max(0, 0.3 - w) + 9 * Math.max(0, w - 0.7);
  return 3.2 + 9 * Math.max(0, 0.65 - w);
}
function wearLoss(x) {
  const h = 1 - x;                                   // tyre life left
  return 1.1 * x + (h < 0.5 ? 12 * (0.5 - h) ** 2 + 3 * (0.5 - h) : 0) + (h < 0 ? 4 : 0);   // worn tyres cost real time: ~0.8 s at 45% life
}
// low / medium / high degradation tracks: 6% / 8% / 10% a lap on mediums at balanced pace
const degClass = (track) => (track.deg >= 1.12 ? 'high' : track.deg >= 0.92 ? 'med' : 'low');
const DEG_BASE = { low: 0.06, med: 0.08, high: 0.10 };
const WARMUP = { S: 0.2, M: 0.45, H: 0.8 }, PEAK = { S: 0.25, M: 0.2, H: 0.1 };   // hards are slow to warm up, softs bite straight away
const MODES = { push: { pace: 0, wear: 1.15 }, normal: { pace: 0.15, wear: 1 }, save: { pace: 0.35, wear: 0.85 } };
const degFrac = (track) => clamp((track.deg - 0.7) / 0.6, 0, 1);
const tyreRate = (track, c) => TYRES[c].wr[0] + (TYRES[c].wr[1] - TYRES[c].wr[0]) * degFrac(track);
// downforce setups: each track has a sweet spot; low wings win on straights, high wings in corners and the rain
const DF = { low: -1, med: 0, high: 1 };
const dfIdeal = (track) => clamp((0.5 - track.pw) * 4, -1, 1);
const dfBest = (track) => ['low', 'med', 'high'].reduce((a, b) => (dfLoss(track, b) < dfLoss(track, a) ? b : a));
const DF_STRAIGHT = { low: 0, med: 0.5, high: 1.0 }, DF_CORNER = { low: 1.0, med: 0.5, high: 0 };   // seconds lost on an all-straight / all-corner lap
const dfLoss = (track, df) => track.pw * DF_STRAIGHT[df || 'med'] + (1 - track.pw) * DF_CORNER[df || 'med'];
const SECTOR_SHARE = (track) => { const h = hash(track.name); const a = 0.3 + (h % 7) / 100, b = 0.33 + ((h >> 3) % 7) / 100; return [a, b, 1 - a - b]; };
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
    rain = { s, e: Math.min(laps + 2, s + 5 + Math.floor(Math.random() * laps * 0.35)), peak: Math.random() < 0.3 ? rnd(0.2, 0.35) : rnd(0.4, 0.95), ramp: 4 + Math.floor(Math.random() * 4) };
  }
  // forecasts are a guide, not a promise: sometimes the rain never comes, sometimes it's only a shower
  const pct = rain ? Math.round(rnd(45, 90)) : Math.round(Math.random() < 0.25 ? rnd(35, 60) : rnd(0, 25));
  const around = rain ? clamp(rain.s + Math.round(rnd(-2, 2)), 1, laps) : Math.round(rnd(4, laps));
  return { w0, rain, forecast: { pct, around, heavy: !!rain && rain.peak > 0.65, wetStart: w0 > 0 } };
}
function wetness(W, L) {
  let w = W.w0 * Math.max(0, 1 - (L - 1) / 8);
  if (W.rain) {
    const { s, e, peak } = W.rain;
    let r = 0;
    const ramp = W.rain.ramp || 5, sm = (x) => x * x * (3 - 2 * x);
    if (L >= s && L <= e) r = peak * sm(Math.min(1, (L - s + 1) / ramp));      // builds lap by lap: stay out or box?
    else if (L > e) r = peak * sm(Math.max(0, 1 - (L - e) / 6));
    w = Math.max(w, r);
  }
  return clamp(w, 0, 1);
}

/* ---------------- game state ---------------- */
function newGame(code) {
  return {
    phase: 'lobby', code, round: 0, calendar: [],
    settings: { races: 6, len: 'short', dist: 45, equal: true, mode: 'versus', catchup: true }, season: 1, seasonPrize: null,
    players: [], teams: TEAMS.map((t, i) => ({
      i, name: t.name, short: t.short, color: t.color, body: t.body, accent: t.accent, accent2: t.accent2, aero: t.aero, power: t.power, rel: t.rel,
      owner: null, owners: [], money: 20, lv: zeroLv(), points: 0, obj: null,
      drivers: t.drivers.map((d) => ({ ...withSkills(d), points: 0, wins: 0, podiums: 0, trained: 0 })),
      staff: baseStaff(i), sponsors: [], offers: [], ledger: [], nextCar: 0, bought: 0,
    })),
    ready: {}, feed: [], feedId: 0, results: null, history: [], market: null,
  };
}

function startSeason(G, carry) {
  // a spread of real rounds, in calendar order (the full season when races = 23)
  const n = Math.min(G.settings.races, TRACKS.length);
  G.calendar = shuffle(TRACKS.map((_, i) => i)).slice(0, n).sort((a, b) => a - b);
  G.round = 0;
  if (carry) G.season = (G.season || 1) + 1; else { G.season = 1; G.seasonPrize = null; }
  for (const t of G.teams) {
    const base = TEAMS[t.i], eq = G.settings.equal && t.owner;
    const b0 = eq ? { aero: 90, power: 90, rel: 88 } : base;
    if (carry) {
      // new regulations: most of this year's gains wash out, the money put into next year's car comes through
      const keep = (cur, b) => Math.min(99, Math.round(b + 0.35 * (cur - b) + 1.5 * (t.nextCar || 0)));
      Object.assign(t, { aero: keep(t.aero, b0.aero), power: keep(t.power, b0.power), rel: Math.min(99, Math.round(b0.rel + 0.5 * (t.rel - b0.rel) + 0.5 * (t.nextCar || 0))) });
      t.drivers.forEach((d) => Object.assign(d, { points: 0, wins: 0, podiums: 0 }));
    } else {
      Object.assign(t, { aero: b0.aero, power: b0.power, rel: b0.rel, money: 20, staff: baseStaff(t.i), sponsors: [], ledger: [] });
      t.drivers = base.drivers.map((d) => ({ ...withSkills(d), points: 0, wins: 0, podiums: 0, trained: 0 }));
      if (eq) t.staff = Object.fromEntries(Object.keys(t.staff).map((k) => [k, 2]));
      if (eq) t.drivers.forEach((d, k) => Object.assign(d, { pace: k ? 90 : 92, quali: k ? 90 : 92, craft: 88, brake: 88, tyre: 87, cons: 87, wet: 87, starts: 86, fit: 88 }));
    }
    Object.assign(t, { points: 0, lv: zeroLv(), on: zeroLv(), pending: [], obj: null, nextCar: 0, bought: 0, offers: [] });
  }
  // catch-up budgets: the slower the car, the bigger the starting budget (and the bigger the payment after every race)
  for (const t of G.teams) {
    const r = perfRank(G, t.i);
    t.tier = G.settings.catchup ? r : 5;
    if (!carry) t.money = G.settings.catchup ? +(14 + r * 1.8).toFixed(1) : 20;
    else if (G.settings.catchup) t.money = +(t.money + r * 1.2).toFixed(1);
  }
  for (const t of G.teams) { if (!t.owner) { aiSpend(G, t); aiSponsors(G, t); } else refreshOffers(G, t); }
  G.history = [];
  if (!carry || !G.market) initMarket(G);
  G.race = null; G.results = null; G.feed = [];
  G.phase = 'hq'; G.ready = {};
}

function feed(G, txt, k = 'info', at = null) {
  const R = G.race;
  if (at != null && R && G.phase === 'race' && at > R.t) { (R.pendingFeed = R.pendingFeed || []).push({ at, txt, k }); return; }
  const lap = R && G.phase === 'race' ? 'L' + Math.min(R.laps, R.leaderLap + 1) : R && G.phase === 'quali' && R.Q ? QSEG[R.Q.seg].n : '';
  G.feed.push({ id: ++G.feedId, txt, k, lap });
  if (G.feed.length > 80) G.feed.splice(0, G.feed.length - 80);
}

function newRace(G) {
  const track = TRACKS[G.calendar[G.round]];
  const laps = raceLaps(track, G.settings.dist);
  const W = makeWeather(track, laps);
  const R = {
    track, ti: G.calendar[G.round], laps, W, t: 0, speed: 1, wearScale: (G.settings.dist || 45) <= 45 ? 1 : 1 - (((G.settings.dist || 45) - 45) / 55) * 0.4, paused: false, countdown: 4, sc: null, finishT: Infinity,
    fastest: { t: Infinity, car: null, lap: 0 }, finishOrder: [], over: false, leaderLap: 0, cars: [], overAt: null, Q: null,
  };
  G.race = R;
  G.phase = 'quali';
  G.ready = {};
  G.feed = [];
  for (const t of G.teams) {
    t.obj = t.owner !== null ? makeObjective(G, t) : null;
    if (!t.owner) {                                          // AI engineers pick a wing level close to the track's sweet spot
      const best = dfBest(track), pickDf = () => (Math.random() < 0.75 ? best : pick(['low', 'med', 'high']));
      t.setup = [pickDf(), pickDf()];
    } else t.setup = t.setup || ['med', 'med'];
    t.drivers.forEach((d, di) => {
      R.cars.push({
        id: t.i * 2 + di, ti: t.i, di, tyre: 'M', wear: 0, age: 0, mode: 'normal', auto: !t.owner, lap: 0,
        cross: [0], pure: [0], pitArr: [false], scArr: [false], sec: [], bsec: [null, null, null], df: (t.setup && t.setup[di]) || 'med', box: null, pitAt: null, nextTyre: null, stops: 0,
        used: [], wetUsed: false, status: 'run', dnf: null, best: null, last: null, pen: 0, grid: 0, q: null, qs: null, qElim: 0,
      });
    });
  }
  startQuali(G);
  feed(G, `Round ${G.round + 1}: ${track.gp} at ${track.name}. Qualifying is about to start: Q1 knocks out the slowest 6.`);
  return R;
}

/* ---------------- qualifying ---------------- */
function startQuali(G) {
  const R = G.race;
  R.Q = { seg: 0, t: 0, segStart: 0, flag: QSEG[0].len, brk: 5, active: R.cars.map((c) => c.id), done: false, results: [], w: R.W.w0 };
  for (const c of R.cars) resetQ(G, c, true);
}
function resetQ(G, c, first) {
  const R = G.race, Q = R.Q, len = QSEG[Q.seg].len, latest = len - R.track.base * 1.4;
  const old = c.qs;
  const cls = wetClass(Q.w);
  c.qs = {
    st: 'garage', runs: 0, best: null, bestAt: null, last: null, del: false, mis: false, leg: null, s: 0, e: 0,
    tyre: old && !first ? old.tyre : cls === 'D' ? 'S' : cls, mode: old && !first ? old.mode : 'banker',
    plan: Math.random() < 0.4 ? [Q.segStart + rnd(0.02, 0.15) * latest, Q.segStart + rnd(0.45, 0.6) * latest, Q.segStart + rnd(0.88, 1.0) * latest]
      : [Q.segStart + rnd(0.04, 0.32) * latest, Q.segStart + rnd(0.74, 1.0) * latest],
  };
}
function qProgress(Q) { return (Q.seg + clamp((Q.t - Q.segStart) / QSEG[Q.seg].len, 0, 1)) / 3; }
function qStartRun(G, c) {
  const R = G.race, Q = R.Q, q = c.qs;
  if (q.st !== 'garage' || Q.t >= Q.flag || !Q.active.includes(c.id)) return false;
  q.runs++; q.st = 'out'; q.leg = 'out'; q.wear = 0.01; q.s = Q.t; q.e = Q.t + R.track.base * 1.2 + rnd(0, 4);
  if (c.auto && q.runs === 2) q.mode = Math.random() < 0.35 ? 'send' : 'banker';
  return true;
}
function qLap(G, c) {
  const R = G.race, Q = R.Q, q = c.qs, d = getDriver(G, c), w = Q.w;
  let t = R.track.base - 2.8 + carPerf(G, c) + dfLoss(R.track, c.df) + (96 - (d.pace + d.quali) / 2) * 0.045 + (90 - d.brake) * R.track.pw * 0.02 + TYRES[q.tyre].pace + wetLoss(q.tyre, w) * (1.25 - d.wet / 200) + w * 3;
  t += 0.9 * (1 - qProgress(Q));                               // the track gets faster as rubber goes down
  t += gauss() * 0.16;
  for (const o of R.cars) if (o !== c && o.qs && o.qs.st === 'fly' && Math.abs(o.qs.s - q.e) < 10) t += rnd(0, 0.22);   // traffic
  t += q.mode === 'send' ? -0.2 : 0.15;
  t += wearLoss(q.wear || 0);                                   // a used tyre is slower
  let del = false, mis = false;
  if (Math.random() < ((q.mode === 'send' ? 0.13 : 0.04) + w * 0.08) * (1 + (88 - d.cons) * 0.04)) {
    if (q.mode === 'send' && Math.random() < 0.5) del = true;
    else { mis = true; t += rnd(0.6, 2.4); }
  }
  return { t, del, mis };
}
function qName(G, c) { const d = getDriver(G, c), t = getTeam(G, c); return `${d.code} (${t.short})`; }
function advanceQuali(G, dt) {
  const R = G.race, Q = R.Q;
  if (!Q || Q.done) return;
  if (Q.brk > 0) { Q.brk -= dt; return; }
  if (R.paused) return;
  Q.t += dt * SIM_RATE * speedOf(R.speed);
  processQuali(G);
}
function processQuali(G) {
  const R = G.race, Q = R.Q, base = R.track.base;
  const act = Q.active.map((id) => R.cars[id]);
  for (const c of act) {
    const q = c.qs;
    if (q.st === 'garage' && c.auto && q.runs < q.plan.length && Q.t >= q.plan[q.runs]) {
      const cls = wetClass(Q.w);
      q.tyre = cls === 'D' ? 'S' : cls;
      qStartRun(G, c);
    }
    for (let g = 0; g < 4; g++) {
      if (q.st === 'out' && Q.t >= q.e) {
        if (q.e > Q.flag) {
          q.st = 'in'; q.leg = 'in'; q.s = q.e; q.e = q.s + base * 1.1;
          if (getTeam(G, c).owner !== null) feed(G, `${qName(G, c)} reached the line after the chequered flag. No lap!`, 'dnf');
        } else {
          const lt = qLap(G, c), sh = SECTOR_SHARE(R.track);
          const s1 = +(lt.t * sh[0] + gauss() * 0.03).toFixed(3), s2 = +(lt.t * sh[1] + gauss() * 0.03).toFixed(3);
          q.st = 'fly'; q.leg = 'fly'; q.s = q.e; q.e = q.s + lt.t; q.pend = lt; q.sec = [s1, s2, +(lt.t - s1 - s2).toFixed(3)];
        }
      } else if (q.st === 'fly' && Q.t >= q.e) {
        recordQLap(G, c);
        q.wear = (q.wear || 0) + tyreRate(R.track, q.tyre) * 0.45;   // qualifying laps wear tyres, just less than race laps
        if (q.stay && q.e < Q.flag) {                                  // stay out: straight into another flying lap
          const lt = qLap(G, c), sh = SECTOR_SHARE(R.track);
          const s1 = +(lt.t * sh[0] + gauss() * 0.03).toFixed(3), s2 = +(lt.t * sh[1] + gauss() * 0.03).toFixed(3);
          q.runs++; q.st = 'fly'; q.leg = 'fly'; q.s = q.e; q.e = q.s + lt.t; q.pend = lt; q.sec = [s1, s2, +(lt.t - s1 - s2).toFixed(3)];
          continue;
        }
        q.st = 'in'; q.leg = 'in'; q.s = q.e; q.e = q.s + base * 1.15;
      } else if (q.st === 'in' && Q.t >= q.e) { q.st = 'garage'; q.leg = null; }
      else break;
    }
  }
  if (Q.t >= Q.flag && act.every((c) => c.qs.st === 'garage' || c.qs.st === 'in' || (c.qs.st === 'out' && c.qs.e > Q.flag))) endQSeg(G);
}
function qOrder(R) {
  return R.Q.active.map((id) => R.cars[id]).sort((a, b) => (a.qs.best ?? 1e9) - (b.qs.best ?? 1e9) || (a.qs.bestAt ?? 0) - (b.qs.bestAt ?? 0));
}
function recordQLap(G, c) {
  const R = G.race, Q = R.Q, q = c.qs, lt = q.pend, human = getTeam(G, c).owner !== null;
  q.last = lt.t; q.del = lt.del; q.mis = lt.mis;
  if (q.sec && !lt.del) { Q.bsec = Q.bsec || [null, null, null]; q.bsec = q.bsec || [null, null, null];
    q.sec.forEach((x, k) => { if (q.bsec[k] == null || x < q.bsec[k]) q.bsec[k] = x; if (Q.bsec[k] == null || x < Q.bsec[k]) Q.bsec[k] = x; }); }
  if (lt.del) { if (human) feed(G, `${qName(G, c)}: lap DELETED for track limits! Sent it too hard.`, 'dnf'); return; }
  const prev = qOrder(R)[0];
  if (q.best == null || lt.t < q.best) { q.best = lt.t; q.bestAt = Q.t; }
  const now = qOrder(R), pos = now.indexOf(c) + 1;
  if (pos === 1 && prev !== c) feed(G, `${qName(G, c)} goes P1 with ${fmtLap(lt.t)}!`, Q.seg === 2 ? 'sc' : 'fl');
  else if (human) feed(G, `${qName(G, c)}: ${fmtLap(lt.t)}${lt.mis ? ' (mistake, lost time)' : ''}, P${pos}${QSEG[Q.seg].keep && pos > QSEG[Q.seg].keep ? ', in the drop zone!' : ''}`, 'pit');
}
function endQSeg(G) {
  const R = G.race, Q = R.Q, seg = QSEG[Q.seg];
  const order = qOrder(R);
  Q.results.push({ n: seg.n, order: order.map((c) => ({ id: c.id, best: c.qs.best })) });
  if (seg.keep) {
    const out = order.slice(seg.keep);
    out.forEach((c, i) => { c.grid = seg.keep + i + 1; c.q = c.qs.best; c.qElim = Q.seg + 1; c.qs.st = 'garage'; c.qs.leg = null; });
    feed(G, `${seg.n} is over. Knocked out: ${out.map((c) => getDriver(G, c).code).join(', ')}.`, 'sc');
    Q.active = order.slice(0, seg.keep).map((c) => c.id);
    Q.seg++;
    Q.segStart = Q.t; Q.flag = Q.t + QSEG[Q.seg].len; Q.brk = 5;
    for (const c of order.slice(0, seg.keep)) resetQ(G, c, false);
    feed(G, `${QSEG[Q.seg].n} starts in a moment: ${QSEG[Q.seg].keep ? `the slowest ${order.length - QSEG[Q.seg].keep - (order.length - seg.keep)} are out after it` : 'the top 10 fight for pole'}.`);
  } else {
    order.forEach((c, i) => { c.grid = i + 1; c.q = c.qs.best; });
    Q.done = true;
    const pole = order[0];
    feed(G, `POLE POSITION: ${getDriver(G, pole).name} (${getTeam(G, pole).name}) ${fmtLap(pole.qs.best)}!`, 'sc');
    const start = wetClass(R.W.w0);
    for (const c of R.cars) {
      c.tyre = start === 'D' ? (c.auto ? pick(['S', 'M', 'M', 'H']) : 'M') : start;
      c.mode = 'normal';
    }
    G.phase = 'prerace';
    G.ready = {};
  }
}
function qualiView(G) {
  const R = G.race, Q = R.Q, seg = QSEG[Q.seg], act = new Set(Q.active);
  const ord = qOrder(R), p1 = ord[0] && ord[0].qs.best;
  const others = R.cars.filter((c) => !act.has(c.id)).sort((a, b) => a.grid - b.grid);
  const cars = [...ord, ...others].map((c, i) => {
    const d = getDriver(G, c), q = c.qs, on = act.has(c.id);
    return {
      id: c.id, ti: c.ti, di: c.di, code: d.code, name: d.name, pos: on ? i + 1 : c.grid, active: on, elim: c.qElim, st: q.st, leg: q.leg,
      wear: +(q.wear || 0).toFixed(3), stay: !!q.stay, s: q.s, e: q.e, sec: q.leg === 'fly' ? q.sec : null, lsec: q.sec, bsec: q.bsec || [null, null, null], df: c.df, best: q.best, last: q.last, del: q.del, mis: q.mis, runs: q.runs, tyre: q.tyre, qmode: q.mode, auto: c.auto,
      gap: on && q.best != null && p1 != null && i > 0 ? `+${(q.best - p1).toFixed(3)}` : '', drop: on && seg.keep && i >= seg.keep,
    };
  });
  return {
    kind: 'quali', ti: R.ti, laps: R.laps, seg: Q.seg, segName: seg.n, keep: seg.keep, t: Q.t, flag: Q.flag, segStart: Q.segStart, len: seg.len,
    brk: Q.brk, speed: R.speed, paused: R.paused, qbsec: Q.bsec || [null, null, null], w: +Q.w.toFixed(2), forecast: R.W.forecast, cars,
  };
}

/* ---------------- race objectives (bonus money) ---------------- */
function perfRank(G, ti) {
  const sc = (t) => t.aero + t.power + t.drivers[0].pace + t.drivers[1].pace;
  return G.teams.slice().sort((a, b) => sc(b) - sc(a)).findIndex((t) => t.i === ti);
}
function makeObjective(G, t) {
  const rank = perfRank(G, t.i);
  const opts = [];
  if (rank <= 1) opts.push({ k: 'win', txt: 'Win the race', reward: 6 });
  if (rank <= 4) opts.push({ k: 'podium', txt: 'Get a car on the podium', reward: 5 });
  if (rank <= 6) opts.push({ k: 'top5', txt: 'Finish in the top 5 with one car', reward: 4 });
  opts.push({ k: 'points2', txt: 'Get both cars into the points (top 10)', reward: 4 });
  opts.push({ k: 'gain', txt: 'Gain 4+ places from the grid with one car', reward: 3 });
  const sorted = G.teams.slice().sort((a, b) => perfRank(G, a.i) - perfRank(G, b.i));
  const rival = sorted[Math.max(0, rank - 1)] === t ? sorted[rank + 1] : sorted[Math.max(0, rank - 1)];
  if (rival) opts.push({ k: 'beat', rival: rival.i, txt: `Beat ${rival.name}: your best car ahead of theirs`, reward: 3 });
  return { ...pick(opts), done: null };
}
function checkObjective(G, t, rows) {
  const o = t.obj;
  if (!o) return;
  const mine = rows.filter((r) => r.ti === t.i), fin = mine.filter((r) => !r.dnf);
  const best = fin.length ? Math.min(...fin.map((r) => r.pos)) : 99;
  let ok = false;
  if (o.k === 'win') ok = best === 1;
  if (o.k === 'podium') ok = best <= 3;
  if (o.k === 'top5') ok = best <= 5;
  if (o.k === 'points2') ok = fin.length === 2 && fin.every((r) => r.pos <= 10);
  if (o.k === 'gain') ok = fin.some((r) => r.grid - r.pos >= 4);
  if (o.k === 'beat') { const theirs = rows.filter((r) => r.ti === o.rival && !r.dnf); ok = best < (theirs.length ? Math.min(...theirs.map((r) => r.pos)) : 99); }
  o.done = ok;
  if (ok) { t.money = +(t.money + o.reward).toFixed(1); t.objPaid = o.reward; } else t.objPaid = 0;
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
  let r = tyreRate(R.track, c) * (1.12 - d.tyre * 0.0014) * ({ low: 1.06, med: 1, high: 0.94 }[car.df || 'med']);
  if (c === 'I') r *= 1 + 2 * Math.max(0, 0.3 - w) / 0.3;
  if (c === 'W') r *= 1 + 2.5 * Math.max(0, 0.55 - w) / 0.55;
  if (TYRES[c].slick && w > 0.2) r *= 0.8;
  r *= 1 - 0.06 * ((getTeam(G, car).on || {}).suspension || 0) - 0.04 * ((getTeam(G, car).staff || {}).engineer || 0);
  if (car.order === 'attack') r *= 1.25;
  return r * MODES[mode || car.mode].wear * (R.wearScale || 1);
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
  feed(G, `Lights out and away we go in the ${R.track.gp}!`, 'sc');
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
  if (car.stops > 0 && TYRES[car.tyre].slick) {               // after a stop: cold tyres on the out-lap, then a lap at peak grip
    if (car.age === 0) t += WARMUP[car.tyre];
    else if (car.age === 1) t -= PEAK[car.tyre];
  }
  t += wetLoss(car.tyre, w) * (1.25 - d.wet / 200) * (car.df === 'high' ? 0.9 : car.df === 'low' ? 1.08 : 1) + w * 3;
  t += 1.6 * (1 - (L - 1) / R.laps);                         // fuel burn
  t += MODES[car.mode].pace + dfLoss(R.track, car.df);
  t += (90 - d.brake) * R.track.pw * 0.02;                     // late braking pays on stop-start tracks
  t += gauss() * (0.12 + (100 - Math.min(99, d.cons + ((getTeam(G, car).staff || {}).tp || 0))) * 0.005);
  t += Math.max(0, (L - 1) / R.laps - 0.5) * (95 - d.fit) * 0.04;   // tired drivers fade late on
  if (L === 1) t += 3.5 + gauss() * 0.45 - (d.starts - 85) * 0.035;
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

// F1 rule: in a dry race every car must stop at least once and use two different dry compounds
// (lifted if the car ran inters or wets). Break it and you're disqualified.
const needsStop = (car) => !car.wetUsed && (car.stops < 1 || new Set(car.used.filter((c) => TYRES[c].slick)).size < 2);
function dryChoice(G, car, left) {
  const opts = ['S', 'M', 'H'].map((c) => ({ c, life: 0.6 / wearRate(G, car, c, 'normal') })).filter((o) => o.life >= left);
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
  car.thr = car.thr || rnd(0.5, 0.6);
  const endWear = car.wear + wearRate(G, car, car.tyre, 'normal') * left;
  if (mine === 'D') {
    if ((car.wear > car.thr && left > 2) || (sc && car.wear > 0.3 && left > 4) || (endWear > 0.75 && car.wear > 0.4 && left > 3))
      return { box: dryChoice(G, car, left), why: sc ? 'sc' : 'tyres' };
    if (needsStop(car) && left <= 4 && left > 1) return { box: dryChoice(G, car, left), why: 'rule' };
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
  car.mode = car.wear > 0.45 && left > 4 ? 'save' : (gap < 1.2 && car.wear < 0.55) || left <= 3 ? 'push' : 'normal';
}

function pitTime(G, car) {
  const R = G.race, t = getTeam(G, car);
  const on = t.on || {};
  let stat = 2.5 - (on.crew || 0) * 0.25 - (on.pitgear || 0) * 0.15 - ((t.staff || {}).pitchief || 0) * 0.1 + Math.abs(gauss()) * 0.25;
  let slow = false;
  if (Math.random() < 0.06 * (1 - 0.25 * (on.pitgear || 0)) * (1 - 0.08 * ((t.staff || {}).pitchief || 0))) { stat += rnd(2, 6); slow = true; }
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
  if (car.wear > 0.95 && Math.random() < 0.25 && !car.box) {   // puncture: limp in and pit
    raw += 18;
    car.box = TYRES[car.tyre].slick ? dryChoice(G, car, R.laps - L) : car.tyre;
    feed(G, `PUNCTURE for ${d.name} (${team.short})! The tyres were completely gone.`, 'dnf', start + raw * 0.5);
  }
  let pit = null;
  if (car.box && L < R.laps) { pit = pitTime(G, car); car.pitAt = L; car.nextTyre = car.box; car.box = null; car.pitInfo = pit; }
  else if (car.box && L >= R.laps) car.box = null;
  const ahead0 = !pit ? aheadOf(R, car, L, start) : null, gapAhead = ahead0 ? start - ahead0.cross[L - 1] : 99;
  car.drs = !sc && !pit && L >= 3 && w < 0.3 && gapAhead < 1.0;       // DRS: within a second of the car ahead
  if (car.drs) raw -= 0.3;
  if (!sc && car.order === 'attack') raw -= 0.25;                      // radio: pick up the pace (tyres pay for it)
  if (!sc && car.order === 'defend') raw += 0.1;                       // defensive lines cost a little time
  let arr = start + raw + (pit ? pit.loss : 0);
  // racing the car ahead
  if (!pit) {
    let A = aheadOf(R, car, L, start), tries = 0;
    while (A && tries < 4) {
      tries++;
      const aEnd = A.cross[L], gap0 = start - A.cross[L - 1];
      if (A.pitAt === L || !isFinite(aEnd)) { A = aheadOf(R, car, L, A.cross[L - 1] - 1e-6); continue; }
      if (sc) { arr = Math.max(arr, aEnd + 0.7); break; }
      const mate = A.ti === car.ti;
      if (mate && car.order === 'hold') { arr = Math.max(arr, aEnd + 0.4); break; }      // radio: hold position behind the teammate
      if (mate && A.order === 'letby' && gap0 < 2.5) {                                    // radio: teammate moves over
        arr = Math.min(arr, aEnd - 0.1); A.order = null;
        feed(G, `Team orders at ${team.name}: ${getDriver(G, A).name} lets ${d.name} through.`, 'pass', start + raw * 0.5);
        A = aheadOf(R, car, L, A.cross[L - 1] - 1e-6);
        continue;
      }
      if (arr > aEnd + 0.6 || gap0 > 2.2) break;
      // close behind, the tow and DRS give a real shot even without a big pace advantage
      const margin = aEnd - arr, eff = margin + (car.drs ? 0.45 : gap0 < 1 ? 0.2 : 0) + (A.order === 'defend' ? -0.15 : 0);
      if (eff > 0) {
        const p = clamp(0.28 + 0.55 * eff + (car.drs ? 0.12 : 0) + ({ low: 0.08, med: 0, high: -0.05 }[car.df || 'med']) - R.track.ot * 0.4
          + (d.craft - getDriver(G, A).craft) * 0.012 + (L === 1 ? 0.15 : 0) + (A.order === 'defend' ? -0.22 : 0) + (car.order === 'attack' ? 0.08 : 0), 0.05, 0.88);
        if (Math.random() < p) {
          arr = Math.min(arr, aEnd - 0.12);
          const sA = A.cross[L - 1], eA = aEnd, sB = start, eB = arr, dA = eA - sA, dB = eB - sB;
          const at = dA !== dB ? (sB * dA - sA * dB) / (dA - dB) : (sB + eB) / 2;
          passEvent(G, car, A, clamp(at, sB, eB));
          A = aheadOf(R, car, L, A.cross[L - 1] - 1e-6);
          continue;
        }
      }
      arr = aEnd + 0.15 + Math.random() * 0.45 + (A.order === 'defend' ? 0.15 : 0);   // held up (more so by a defending car)
      car.wear += 0.004;
      break;
    }
  }
  // incidents
  const pFail = ((100 - team.rel) / 100) * 0.006 * (car.mode === 'push' ? 1.3 : 1) * (1 - 0.12 * ((team.staff || {}).reliability || 0));
  const pCrash = sc ? 0 : 0.0006 + Math.max(0, 90 - d.cons) * 0.00008 + w * 0.006 * (1.2 - d.wet / 100) + (car.mode === 'push' ? 0.0008 : 0) + (L === 1 ? 0.006 : 0)
    + (TYRES[car.tyre].slick && w > 0.35 ? 0.02 : 0);
  const roll = Math.random();
  if (roll < pFail + pCrash) {
    const f = rnd(0.1, 0.9);
    car.dnf = { t: start + raw * f, f, cause: roll < pFail ? pick(['engine failure', 'gearbox failure', 'hydraulics issue', 'brake failure']) : pick(['crash', 'spin into the wall', 'collision damage']) };
    arr = Infinity;
  }
  car.cross[L] = arr;
  car.pure[L] = raw;
  car.w0 = car.wear - wearRate(G, car, car.tyre, sc ? 'save' : car.mode) * (sc ? 0.5 : 1);   // wear when the lap began
  if (isFinite(arr)) {
    const sh = SECTOR_SHARE(R.track), lap = arr - start, base = pit ? raw : lap;
    const j = [gauss() * 0.04, gauss() * 0.04];
    const s1 = base * sh[0] + j[0], s2 = base * sh[1] + j[1];
    car.sec[L] = [s1, s2, lap - s1 - s2].map((x) => +x.toFixed(3));
  }
  car.pitArr[L] = !!pit;
  car.scArr[L] = sc;
  if (L === R.laps && isFinite(arr)) R.finishT = Math.min(R.finishT, arr);
}

function passEvent(G, car, A, at) {
  const tc = getTeam(G, car), ta = getTeam(G, A);
  const dc = getDriver(G, car), da = getDriver(G, A);
  const ctl = (c) => G.players.find((p) => p.team === c.ti && (p.car == null || p.car === c.di));
  const pc = ctl(car), pa = ctl(A);
  if (pc && pa && pc !== pa) {
    const lines = [
      `${dc.name} sends it past ${da.name}! ${pa.name} will not be happy with that.`,
      `${pc.name}'s ${dc.code} makes ${pa.name}'s ${da.code} look slow. Brutal.`,
      `Wheel to wheel... and ${dc.code} gets the job done on ${da.code}. Point to ${pc.name}.`,
      `${da.code} left the door open and ${dc.code} walked right through. Sorry ${pa.name}.`,
    ];
    feed(G, pick(lines), 'pass', at);
  } else if (pc || pa) feed(G, `${dc.code} (${tc.short}) overtakes ${da.code} (${ta.short}).`, 'pass', at);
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
    if (car.sec[L]) car.sec[L][2] = +(car.sec[L][2] + p.loss).toFixed(3);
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
    if (car.sec[L]) car.sec[L][2] = +(car.sec[L][2] - car.pitInfo.loss).toFixed(3);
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
  if (R && G.phase === 'quali') return advanceQuali(G, dtReal);
  if (!R || G.phase !== 'race' || R.over) return;
  if (R.countdown > -1) R.countdown -= dtReal;          // keeps going below 0 for a moment so the GO! light can show
  if (R.countdown > 0) return;
  if (R.paused) return;
  R.t += dtReal * SIM_RATE * speedOf(R.speed);
  process(G);
  if (R.pendingFeed && R.pendingFeed.length) {               // news is told when it happens on track, not when it's worked out
    R.pendingFeed.sort((a, b) => a.at - b.at);
    while (R.pendingFeed.length && R.pendingFeed[0].at <= R.t) { const f = R.pendingFeed.shift(); feed(G, f.txt, f.k); }
  }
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
  if (!car.scArr[L] && car.sec[L]) {
    R.bsec = R.bsec || [null, null, null];
    car.sec[L].forEach((x, k) => {
      if (k === 2 && car.pitArr[L]) return;
      if (car.bsec[k] == null || x < car.bsec[k]) car.bsec[k] = x;
      if (R.bsec[k] == null || x < R.bsec[k]) R.bsec[k] = x;
    });
  }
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
    if (!R.sc && lead >= 2 && lead < R.laps - 3 && Math.random() < 0.006 + R.track.sc * 0.012) {
      R.sc = { until: lead + 3 };
      feed(G, `SAFETY CAR! ${pick(['Debris on the track', 'A stranded car in a dangerous spot', 'Barrier repairs needed'])}. Cheap pit stops are on the table.`, 'sc');
    }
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
      cars: grid.map((c) => { const d = getDriver(G, c); return { id: c.id, ti: c.ti, di: c.di, code: d.code, name: d.name, pos: c.grid, grid: c.grid, tyre: c.tyre, q: c.q, qElim: c.qElim, qgap: c.q != null && grid[0].q != null ? +(c.q - grid[0].q).toFixed(3) : null }; }),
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
      drs: !!c.drs && c.status === 'run', order: c.order || null, tyre: c.tyre, wear: +c.wear.toFixed(3), w0: +(c.w0 ?? 0).toFixed(3), age: c.age, stops: c.stops, mode: c.mode, auto: c.auto, df: c.df,
      sec: c.sec[L] || null, lsec: c.sec[L - 1] || null, bsec: c.bsec, pst: c.pitArr[L] && c.pitInfo ? +c.pitInfo.stat.toFixed(2) : null, po: !!c.pitArr[L - 1],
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
    sc: !!R.sc, w: +wetness(R.W, Math.max(1, lead)).toFixed(2), forecast: R.W.forecast, fastest: R.fastest, bsec: R.bsec || [null, null, null], cars,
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
  const dsq = [];
  for (const c of fin) {
    c.total = c.cross[c.lap];
    if (needsStop(c)) {
      c.dsq = true; dsq.push(c);
      feed(G, `${getDriver(G, c).name} is DISQUALIFIED: no mandatory pit stop with a second dry compound.`, 'dnf');
    }
  }
  const ok = fin.filter((c) => !c.dsq);
  ok.sort((a, b) => b.lap - a.lap || a.total + a.pen - (b.total + b.pen));
  const dnf = R.cars.filter((c) => c.status === 'dnf').sort((a, b) => b.lap - a.lap);
  const cls = [...ok, ...dnf, ...dsq];
  const fin2 = ok;
  const winner = fin2[0] || fin[0];
  const rows = cls.map((c, i) => {
    const d = getDriver(G, c), t = getTeam(G, c), classified = c.status === 'fin' && !c.dsq;
    let pts = classified && i < 10 ? PTS[i] : 0;
    const fl = R.fastest.car === c.id && i < 10 && classified;
    if (fl) pts += 1;
    d.points += pts; t.points += pts;
    if (i === 0) d.wins++;
    if (i < 3 && classified) d.podiums++;
    const gap = c.dsq ? 'DSQ (no pit stop)' : i === 0 ? fmtLap(c.total) : c.status === 'dnf' ? `DNF (${c.dnf.cause})`
      : c.lap < winner.lap ? `+${winner.lap - c.lap} lap${winner.lap - c.lap > 1 ? 's' : ''}` : `+${(c.total + c.pen - winner.total - winner.pen).toFixed(3)}`;
    return { pos: i + 1, id: c.id, ti: c.ti, di: c.di, code: d.code, name: d.name, team: t.name, color: t.color, grid: c.grid,
      gap, pts, fl, stops: c.stops, pen: c.pen, best: c.best, dnf: c.status === 'dnf' || !!c.dsq, dsq: !!c.dsq };
  });
  for (const t of G.teams) { t.objPaid = 0; if (t.owner !== null) checkObjective(G, t, rows); }
  const money = {};
  for (const t of G.teams) {
    const pts = rows.filter((r) => r.ti === t.i).reduce((s, r) => s + r.pts, 0);
    const earn = +(3 + (t.tier ?? 5) * 0.35 + pts * 0.2).toFixed(1);
    const sp = sponsorPay(G, t, rows), sal = salaries(t);
    t.money = +(t.money + earn + sp.total - sal.total).toFixed(1);
    money[t.i] = { pts, earn, sponsor: sp.total, sponsorLines: sp.lines, costs: sal.total };
    t.ledger.push({ r: G.round + 1, prize: earn, sponsors: sp.base, bonus: sp.bonus, obj: t.objPaid || 0, staff: sal.staff, drivers: sal.drivers, spent: t.spentRound || 0 });
    if (t.ledger.length > 30) t.ledger.shift();
    t.spentRound = 0;
    if (t.owner === null) aiSpend(G, t);   // AI teams earn and spend under the same rules as players
  }
  for (const t of G.teams) if (t.obj) money[t.i].obj = { txt: t.obj.txt, done: t.obj.done, reward: t.obj.reward };
  G.results = { round: G.round, ti: R.ti, rows, money, fastest: R.fastest.car != null ? { code: getDriver(G, R.cars[R.fastest.car]).code, t: R.fastest.t } : null };
  G.history.push({ ti: R.ti, winner: rows[0].code, wteam: rows[0].team, rows: rows.map((r) => [r.id, r.pos, r.pts, r.dsq ? 2 : r.dnf ? 1 : 0]) });
  G.phase = 'results';
  G.ready = {};
}

function buy(G, ti, k) {
  const t = G.teams[ti], u = UPGRADES[k];
  if (!u) return false;
  if (u.max != null && t.lv[k] >= u.max) return false;
  const cost = upgradeCost(k, t.lv[k], t);
  if (t.money < cost) return false;
  t.money = +(t.money - cost).toFixed(1);
  t.spentRound = +((t.spentRound || 0) + cost).toFixed(1);
  t.lv[k]++; t.bought = (t.bought || 0) + 1;
  (t.pending = t.pending || []).push({ k, left: Math.max(1, (u.races || 1) - (((t.staff || {}).eng || 0) >= 3 ? 1 : 0)) });
  return true;
}
// parts reach the car after the races they need to be built
function applyUpgrade(t, k) {
  const u = UPGRADES[k];
  t.on = t.on || zeroLv(); t.on[k] = (t.on[k] || 0) + 1;
  if (u.fx.aero) t.aero = Math.min(99, t.aero + u.fx.aero);
  if (u.fx.power) t.power = Math.min(99, t.power + u.fx.power);
  if (u.fx.rel) t.rel = Math.min(99, t.rel + u.fx.rel);
  if (u.fx.pace) t.drivers.forEach((d) => { d.pace = Math.min(99, d.pace + u.fx.pace); d.quali = Math.min(99, d.quali + u.fx.pace); });
}
function deliverUpgrades(G) {
  for (const t of G.teams) {
    if (!t.pending) continue;
    const arrived = [];
    t.pending.forEach((p) => { p.left--; if (p.left <= 0) { applyUpgrade(t, p.k); arrived.push(UPGRADES[p.k].name); } });
    t.pending = t.pending.filter((p) => p.left > 0);
    if (arrived.length && t.owner) feed(G, `${t.name}: new ${arrived.join(', ')} fitted to the car.`, 'chat');
  }
}
// money put into next season's car: no help this year, +1.5 aero and power at the start of next season per step
function investNext(G, ti) {
  const t = G.teams[ti], cost = nextCarCost(t);
  if (t.money < cost || (t.nextCar || 0) >= 6) return false;
  t.money = +(t.money - cost).toFixed(1);
  t.spentRound = +((t.spentRound || 0) + cost).toFixed(1);
  t.nextCar = (t.nextCar || 0) + 1;
  return true;
}

// AI teams buy upgrades with their prize money, mostly the big aero/power parts, now and then something else
function aiSpend(G, t) {
  for (let n = 0; n < 2; n++) {
    if (Math.random() < 0.25) return;
    if (G.calendar.length && G.round >= G.calendar.length * 0.6 && Math.random() < 0.35 && investNext(G, t.i)) continue;
    const opts = Object.keys(UPGRADES).filter((k) => (UPGRADES[k].max == null || t.lv[k] < UPGRADES[k].max) && t.money >= upgradeCost(k, t.lv[k], t));
    if (!opts.length) return;
    const main = opts.filter((k) => UPGRADES[k].fx.aero || UPGRADES[k].fx.power);
    buy(G, t.i, main.length && Math.random() < 0.75 ? pick(main) : pick(opts));
  }
}

function nextRound(G) {
  G.round++;
  G.race = null; G.ready = {};
  deliverUpgrades(G);
  growYoung(G);
  if (G.round % 2 === 0 || !G.staffMarket) refreshStaffMarket(G);
  G.phase = G.round >= G.calendar.length ? 'final' : 'hq';
  if (G.phase === 'final') seasonPrizes(G);
  else for (const t of G.teams) if (t.owner) refreshOffers(G, t);
}

// driver training between races: +1 to one skill, a little more expensive each time
const TRAIN = { pace: 'Race pace', quali: 'One-lap pace', craft: 'Racecraft', brake: 'Braking', tyre: 'Tyre management', cons: 'Consistency', wet: 'Wet weather', starts: 'Starts', fit: 'Fitness' };
const TRAIN_DESC = { pace: 'Lap time in the race', quali: 'Lap time in qualifying', craft: 'Overtaking and defending', brake: 'Time on stop-start tracks',
  tyre: 'Slower tyre wear', cons: 'Fewer mistakes, steadier laps', wet: 'Speed in the rain', starts: 'Places gained off the line', fit: 'Less fade late in races' };
const trainCost = (d, t) => +((2 + 0.5 * (d.trained || 0)) * (1 - 0.1 * ((t && t.staff && t.staff.coach) || 0))).toFixed(1);
function train(G, ti, di, stat) {
  const t = G.teams[ti], d = t && t.drivers[di];
  if (!d || !TRAIN[stat] || d[stat] >= 99) return false;
  const cost = trainCost(d, t);
  if (t.money < cost) return false;
  t.money = +(t.money - cost).toFixed(1);
  t.spentRound = +((t.spentRound || 0) + cost).toFixed(1);
  d[stat] = Math.min(99, d[stat] + 1);
  d.trained = (d.trained || 0) + 1;
  return true;
}

/* ---------------- staff, sponsors, finances ---------------- */
const STAFF = {
  tp: { name: 'Team Principal', desc: '+5% sponsor money and +1 driver consistency per level' },
  eng: { name: 'Head of Engineering', desc: 'Level 3+: parts are built a race faster (never less than 1 race)' },
  td: { name: 'Technical Director', desc: '-5% on every upgrade per level' },
  engineer: { name: 'Race Engineer', desc: '-4% tyre wear per level' },
  pitchief: { name: 'Pit Crew Chief', desc: '-0.1 s every pit stop per level' },
  reliability: { name: 'Reliability Chief', desc: '-12% mechanical failures per level' },
  coach: { name: 'Driver Coach', desc: '-10% driver training cost per level' },
  commercial: { name: 'Commercial Director', desc: '+10% sponsor money per level' },
};
const STAFF_LV = ['Vacant', 'Junior', 'Solid', 'Experienced', 'Top', 'Elite'];
const staffHire = (lv) => +(2 + 2.5 * lv).toFixed(1);          // one-off fee to go from lv to lv + 1
const staffWage = (lv) => +(0.15 * lv).toFixed(2);             // per race
function baseStaff(i) {
  const top = TEAMS[i] ? TEAMS[i].aero + TEAMS[i].power : 170, lv = top >= 178 ? 3 : top >= 170 ? 2 : 1;
  return Object.fromEntries(Object.keys(STAFF).map((k) => [k, lv]));
}
function hireStaff(G, ti, k, dir) {
  const t = G.teams[ti];
  if (!STAFF[k]) return false;
  const lv = t.staff[k] || 0;
  if (dir > 0) {
    if (lv >= 5 || t.money < staffHire(lv)) return false;
    t.money = +(t.money - staffHire(lv)).toFixed(1);
    t.spentRound = +((t.spentRound || 0) + staffHire(lv)).toFixed(1);
    t.staff[k] = lv + 1;
  } else {
    if (lv <= 0) return false;
    t.staff[k] = lv - 1;                                         // cheaper wages, weaker department
  }
  return true;
}
function salaries(t) {
  const staff = +Object.values(t.staff || {}).reduce((a, lv) => a + staffWage(lv), 0).toFixed(2);
  const drivers = +t.drivers.reduce((a, d) => a + salaryOf(d), 0).toFixed(2);
  return { staff, drivers, total: +(staff + drivers).toFixed(1) };
}

const BRANDS = ['Volta Energy', 'Nimbus Cloud', 'Kestrel Watches', 'Orbit Telecom', 'Halcyon Bank', 'Ridgeline Tyres', 'Aurora Drinks', 'Pixelforge', 'Northwind Air',
  'Quanta Chips', 'Solace Hotels', 'Ember Coffee', 'Vertex Logistics', 'Lumen Optics', 'Bluefin Shipping', 'Cobalt Savings', 'Atlas Insurance', 'Mistral Mobility'];
const SP_GOALS = [
  { k: 'finish', txt: 'Both cars finish', f: 0.8 }, { k: 'points', txt: 'A car in the points', f: 1 }, { k: 'points2', txt: 'Both cars in the points', f: 1.6 },
  { k: 'top5', txt: 'A car in the top 5', f: 1.8 }, { k: 'podium', txt: 'A podium', f: 2.6 }, { k: 'gain', txt: 'Gain 3+ places with one car', f: 1.1 },
];
function refreshOffers(G, t) {
  const rank = G.teams.slice().sort((a, b) => b.points - a.points || perfRank(G, a.i) - perfRank(G, b.i)).findIndex((x) => x.i === t.i);
  const rep = 1.25 - rank * 0.06;                               // better teams get bigger offers
  const taken = new Set(G.teams.flatMap((x) => x.sponsors.map((s) => s.name)));
  const names = shuffle(BRANDS.filter((n) => !taken.has(n)));
  t.offers = Array.from({ length: 3 }, (_, k) => {
    const kind = k === 0 && !t.sponsors.some((s) => s.kind === 'title') ? 'title' : 'partner';
    const goals = SP_GOALS.filter((g) => !(g.k === 'podium' && rank > 6) && !(g.k === 'top5' && rank > 8));
    const g = pick(goals), size = kind === 'title' ? 2 : 1;
    return { name: names[k] || `Partner ${k + 1}`, kind, perRace: +(rnd(0.6, 1.1) * size * rep).toFixed(1), bonus: { k: g.k, txt: g.txt, amt: +(g.f * size * rnd(0.8, 1.2)).toFixed(1) },
      races: 2 + Math.floor(Math.random() * 6), sign: +(rnd(0.5, 1.5) * size * rep).toFixed(1) };
  });
}
function signSponsor(G, ti, idx) {
  const t = G.teams[ti], o = t.offers[idx];
  if (!o) return false;
  const titles = t.sponsors.filter((s) => s.kind === 'title').length, partners = t.sponsors.filter((s) => s.kind === 'partner').length;
  if (o.kind === 'title' ? titles >= 1 : partners >= 3) return false;
  t.sponsors.push({ name: o.name, kind: o.kind, perRace: o.perRace, bonus: o.bonus, left: o.races });
  t.money = +(t.money + o.sign).toFixed(1);
  t.offers.splice(idx, 1);
  return true;
}
function dropSponsor(G, ti, name) {
  const t = G.teams[ti], i = t.sponsors.findIndex((s) => s.name === name);
  if (i < 0) return false;
  t.sponsors.splice(i, 1);
  return true;
}
function aiSponsors(G, t) {                                     // AI teams: a standing deal sized to the team
  t.sponsors = [{ name: 'Team partners', kind: 'title', perRace: +(1.2 + (10 - perfRank(G, t.i)) * 0.12).toFixed(1), bonus: { k: 'points', txt: 'A car in the points', amt: 1 }, left: 999 }];
}
function sponsorGoal(k, mine) {
  const fin = mine.filter((r) => !r.dnf), best = fin.length ? Math.min(...fin.map((r) => r.pos)) : 99;
  return { finish: fin.length === 2, points: best <= 10, points2: fin.length === 2 && fin.every((r) => r.pos <= 10), top5: best <= 5, podium: best <= 3, gain: fin.some((r) => r.grid - r.pos >= 3) }[k];
}
function sponsorPay(G, t, rows) {
  const mine = rows.filter((r) => r.ti === t.i), mult = 1 + 0.1 * ((t.staff && t.staff.commercial) || 0) + 0.05 * ((t.staff && t.staff.tp) || 0);
  let base = 0, bonus = 0;
  const lines = [];
  for (const s of t.sponsors) {
    const ok = sponsorGoal(s.bonus.k, mine);
    const b = +(s.perRace * mult).toFixed(1), x = ok ? +(s.bonus.amt * mult).toFixed(1) : 0;
    base += b; bonus += x;
    lines.push({ name: s.name, base: b, bonus: x, goal: s.bonus.txt, ok });
    s.left--;
  }
  const gone = t.sponsors.filter((s) => s.left <= 0);
  t.sponsors = t.sponsors.filter((s) => s.left > 0);
  if (t.owner && gone.length) feed(G, `${t.name}: ${gone.map((s) => s.name).join(', ')} contract ended.`, 'chat');
  return { base: +base.toFixed(1), bonus: +bonus.toFixed(1), total: +(base + bonus).toFixed(1), lines };
}
// financial health: how many races the money lasts at the current wage bill, and whether the last few races made money
function finance(t) {
  const sal = salaries(t), last = (t.ledger || []).slice(-3);
  const net = last.length ? last.reduce((a, l) => a + l.prize + l.sponsors + l.bonus + (l.obj || 0) - l.staff - l.drivers, 0) / last.length : 0;
  const runway = sal.total > 0 ? t.money / sal.total : 99;
  const income = (t.sponsors || []).reduce((a, s) => a + s.perRace, 0);
  let score = Math.round(Math.max(0, Math.min(100, 35 + runway * 4 + net * 6 + (t.money < 0 ? -60 : 0))));
  const label = t.money < 0 ? 'CRITICAL' : score >= 80 ? 'EXCELLENT' : score >= 60 ? 'HEALTHY' : score >= 40 ? 'STABLE' : score >= 20 ? 'AT RISK' : 'CRITICAL';
  return { score, label, runway: +runway.toFixed(1), net: +net.toFixed(1), wages: sal.total, staffWages: sal.staff, driverWages: sal.drivers, sponsorBase: +income.toFixed(1) };
}
// end of season: prize money by constructors' position like the real thing, plus a bonus for the top three drivers' teams
const CONSTRUCTOR_PRIZE = [45, 40, 36, 32, 29, 26, 23, 20, 18, 16, 14];
const DRIVER_PRIZE = [10, 6, 4];
function seasonPrizes(G) {
  const teams = G.teams.slice().sort((a, b) => b.points - a.points);
  const drivers = G.teams.flatMap((t) => t.drivers.map((d) => ({ d, t }))).sort((a, b) => b.d.points - a.d.points || b.d.wins - a.d.wins);
  const out = teams.map((t, i) => ({ ti: t.i, pos: i + 1, prize: CONSTRUCTOR_PRIZE[i] || 12, drv: 0, drvNames: [] }));
  drivers.slice(0, 3).forEach((x, i) => { const o = out.find((y) => y.ti === x.t.i); o.drv += DRIVER_PRIZE[i]; o.drvNames.push(`P${i + 1} ${x.d.name}`); });
  for (const o of out) G.teams[o.ti].money = +(G.teams[o.ti].money + o.prize + o.drv).toFixed(1);
  G.seasonPrize = out;
}

/* ---------------- driver market ---------------- */
const FREE_AGENTS = [
  D('Zhou Guanyu', 'ZHO', 85, 85, 86, 84), D('Mick Schumacher', 'MSC', 84, 84, 85, 85), D('Jack Doohan', 'DOO', 84, 82, 82, 82),
  D('Felipe Drugovich', 'DRU', 84, 83, 85, 84), D('Pato O\'Ward', 'OWA', 84, 85, 83, 82), D('Paul Aron', 'ARO', 84, 82, 83, 82),
  D('Frederik Vesti', 'VTI', 83, 83, 84, 82), D('Leonardo Fornaroli', 'FOR', 83, 84, 84, 83), D('Richard Verschoor', 'VSR', 83, 84, 83, 82),
  D('Luke Browning', 'BRO', 83, 82, 83, 83), D('Ryo Hirakawa', 'HIR', 82, 83, 84, 84), D('Dino Beganovic', 'BEG', 82, 82, 82, 81),
];
const ovrOf = (d) => Math.round(SKILL_KEYS.reduce((a, k) => a + d[k], 0) / SKILL_KEYS.length);
const signFee = (d, fromTeam) => +((fromTeam ? 6 : d.tier === 'F3' ? 0.6 : d.tier === 'F2' ? 1 : 1.5) + Math.max(0, ovrOf(d) - 80) * (fromTeam ? 1.5 : 0.6) + (d.pot ? Math.max(0, d.pot - 85) * 0.25 : 0)).toFixed(1);
const YOUNG = [
  ['F2', 'Alex Dunne', 'DUN', 81, 80, 80, 79, 90], ['F2', 'Jak Crawford', 'CRA', 81, 81, 81, 80, 88], ['F2', 'Victor Martins', 'MAR', 81, 81, 81, 80, 87],
  ['F2', 'Gabriele Minì', 'MIN', 80, 80, 80, 79, 89], ['F2', 'Pepe Martí', 'MRT', 80, 79, 79, 78, 88], ['F2', 'Roman Staněk', 'STA', 79, 80, 80, 79, 86],
  ['F2', 'Sebastián Montoya', 'MON', 79, 79, 79, 78, 87], ['F2', 'Kush Maini', 'MAI', 79, 80, 79, 78, 85], ['F2', 'Joshua Dürksen', 'DUR', 79, 80, 79, 79, 86],
  ['F3', 'Rafael Câmara', 'CAM', 78, 77, 77, 76, 92], ['F3', 'Ugo Ugochukwu', 'UGO', 77, 76, 76, 75, 91], ['F3', 'Nikola Tsolov', 'TSO', 77, 77, 76, 76, 90],
  ['F3', 'Tuukka Taponen', 'TAP', 77, 76, 76, 76, 90], ['F3', 'Freddie Slater', 'SLA', 75, 74, 74, 74, 91], ['F3', 'Martinius Stenshorne', 'STE', 76, 76, 76, 76, 88],
  ['F3', 'Noel León', 'LEO', 76, 76, 75, 75, 87], ['F3', 'Tim Tramnitz', 'TRA', 76, 76, 76, 75, 87], ['F3', 'Charlie Wurz', 'WUR', 75, 75, 75, 75, 88],
];
function initMarket(G) {
  G.market = [
    ...FREE_AGENTS.map((d) => ({ ...withSkills(d), tier: 'F1', points: 0, wins: 0, podiums: 0, trained: 0 })),
    ...YOUNG.map(([tier, n, c, pa, cr, ty, we, pot]) => ({ ...withSkills(D(n, c, pa, cr, ty, we)), tier, pot, points: 0, wins: 0, podiums: 0, trained: 0 })),
  ];
  refreshStaffMarket(G);
}
// young drivers improve race by race, in the market or in your car, until they reach their potential
function growYoung(G) {
  const all = [...(G.market || []), ...G.teams.flatMap((t) => t.drivers)];
  for (const d of all) {
    if (!d.pot) continue;
    if (Math.random() < (d.tier === 'F3' ? 0.6 : 0.45)) { const k = pick(SKILL_KEYS.filter((x) => d[x] < d.pot)); if (k) d[k]++; }
  }
}
const FIRST = ['Marco', 'Elena', 'James', 'Sofia', 'Tom', 'Aiko', 'Luca', 'Priya', 'Ben', 'Clara', 'Diego', 'Hannah', 'Kenji', 'Nadia', 'Oscar', 'Rosa', 'Felix', 'Maya', 'Ivan', 'Lena'];
const LAST = ['Rinaldi', 'Hartmann', 'Okafor', 'Lindqvist', 'Moreau', 'Tanaka', 'Bianchi', 'Kapoor', 'Whitlock', 'Duval', 'Navarro', 'Fischer', 'Sato', 'Haddad', 'Brennan', 'Costa', 'Novak', 'Reyes', 'Petrov', 'Keane'];
function refreshStaffMarket(G) {
  G.staffMarket = Object.keys(STAFF).flatMap((role) => [0, 1].map(() => {
    const lv = Math.random() < 0.15 ? 5 : Math.random() < 0.35 ? 4 : 2 + Math.floor(Math.random() * 3);
    return { role, name: `${pick(FIRST)} ${pick(LAST)}`, lv, fee: +(staffHire(lv - 1) * rnd(0.9, 1.3)).toFixed(1) };
  }));
}
function hireCandidate(G, ti, idx) {
  const t = G.teams[ti], c = (G.staffMarket || [])[idx];
  if (!c || t.money < c.fee) return false;
  t.money = +(t.money - c.fee).toFixed(1);
  t.spentRound = +((t.spentRound || 0) + c.fee).toFixed(1);
  t.staff[c.role] = c.lv;
  (t.staffNames = t.staffNames || {})[c.role] = c.name;
  G.staffMarket.splice(idx, 1);
  return c;
}
// sign a free agent (market index) or another team's driver (team + seat); your driver in that seat is released
function signDriver(G, ti, di, from) {
  const t = G.teams[ti];
  if (!G.market) initMarket(G);
  let incoming, fee, src = null;
  if (from.free != null) { incoming = G.market[from.free]; if (!incoming) return false; fee = signFee(incoming, false); }
  else { src = G.teams[from.team]; if (!src || src.i === ti || src.owner) return false; incoming = src.drivers[from.di]; if (!incoming) return false; fee = signFee(incoming, true); }
  if (t.money < fee) return false;
  t.money = +(t.money - fee).toFixed(1);
  t.spentRound = +((t.spentRound || 0) + fee).toFixed(1);
  const out = t.drivers[di];
  if (from.free != null) G.market.splice(from.free, 1);
  else {                                                    // the AI team fills the seat with the best free agent
    G.market.sort((a, b) => ovrOf(b) - ovrOf(a));
    src.drivers[from.di] = G.market.shift() || { ...out };
  }
  t.drivers[di] = { ...incoming, points: incoming.points || 0, trained: incoming.trained || 0 };
  G.market.push({ ...out });
  return { in: incoming.name, out: out.name, fee };
}

function driverStandings(G) {
  return G.teams.flatMap((t) => t.drivers.map((d, di) => ({ ...d, ti: t.i, di, team: t.name, color: t.color, owner: t.owner })))
    .sort((a, b) => b.points - a.points || b.wins - a.wins);
}
function teamStandings(G) { return G.teams.slice().sort((a, b) => b.points - a.points); }

const Sim = { SIM_RATE, PTS, LENGTHS, TEAMS, TRACKS, TYRES, UPGRADES, clamp, rnd, pick, gauss, wetLoss, wearLoss, wetClass, wetness,
  makeWeather, newGame, startSeason, newRace, startRace, advance, process, requestBox, cancelBox, raceView, progress, finishRace,
  buy, nextRound, driverStandings, teamStandings, fmtLap, feed, upgradeCost, getDriver, getTeam, engineerCall, wearRate,
  needsStop, DF, DF_STRAIGHT, DF_CORNER, dfBest, tyreRate, REAL_LAPS, DISTANCES, raceLaps, dfIdeal, dfLoss, degClass, DEG_BASE, MODES, SPEED_MULT, speedOf, FREE_AGENTS, initMarket, signDriver, signFee, ovrOf, growYoung, refreshStaffMarket, hireCandidate, QSEG, qualiView, qStartRun, zeroLv, TRAIN, TRAIN_DESC, trainCost, train, SPEEDS, STAFF, STAFF_LV, staffHire, staffWage, hireStaff, salaries,
  refreshOffers, signSponsor, dropSponsor, finance, seasonPrizes, CONSTRUCTOR_PRIZE, investNext, nextCarCost, SKILL_KEYS, salaryOf, withSkills };
if (typeof module !== 'undefined') module.exports = Sim;
if (typeof window !== 'undefined') window.Sim = Sim;
