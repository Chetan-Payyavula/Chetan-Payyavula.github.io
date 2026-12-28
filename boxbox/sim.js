/* Box Box Manager: race and season simulation (runs on the host; also loads in Node for tests). */
'use strict';

const SIM_RATE = 3;               // race seconds per real second at 1x (a 90 s lap takes 30 s)
const SPEEDS = [1, 2, 3, 5];
const SPEED_MULT = { 1: 1, 2: 1.6, 3: 2.3, 5: 7 };     // 3x runs a bit slower than its label
const speedOf = (v) => SPEED_MULT[v] || v || 1;
const PTS = [25, 18, 15, 12, 10, 8, 6, 4, 2, 1];
const LENGTHS = { sprint: 12, short: 20, medium: 30, long: 44 };
const REAL_LAPS = { 'Australian GP': 58, 'Chinese GP': 56, 'Japanese GP': 53, 'Miami GP': 57, 'Canadian GP': 70, 'Monaco GP': 78, 'Barcelona GP': 66, 'Emilia Romagna GP': 63, 'German GP': 67, 'Turkish GP': 58, 'Russian GP': 53, 'Eifel GP': 60, 'Madrid GP': 57,
  'Austrian GP': 71, 'British GP': 52, 'Belgian GP': 44, 'Hungarian GP': 70, 'Dutch GP': 72, 'Italian GP': 53, 'Spanish GP': 66, 'Azerbaijan GP': 51,
  'Bahrain GP': 57, 'Singapore GP': 62, 'United States GP': 56, 'Mexico City GP': 71, 'São Paulo GP': 71, 'Las Vegas GP': 50, 'Qatar GP': 57, 'Abu Dhabi GP': 58 };
const DISTANCES = [25, 45, 70, 100];
const raceLaps = (track, dist) => Math.max(5, Math.round((REAL_LAPS[track.gp] || 57) * (dist || 45) / 100));

// 2026 grid. color = timing-tower colour, body/accent/accent2 = car livery
const T = (name, short, color, body, accent, accent2, aero, power, rel, drivers) => ({ name, short, color, body, accent, accent2, aero, power, rel, drivers });
const D = (name, code, pace, craft, tyre, wet) => ({ name, code, pace, craft, tyre, wet });
const hash = (str) => { let h = 7; for (const ch of str) h = (h * 31 + ch.charCodeAt(0)) % 9973; return h; };
// the skills beyond the original four, filled in from the driver's profile (with a small personal spread)
const AGES = { NOR: 27, PIA: 25, RUS: 28, ANT: 20, VER: 29, HAD: 22, LEC: 29, HAM: 41, SAI: 32, ALB: 30, LAW: 24, LIN: 19, GAS: 30, COL: 23, OCO: 30, BEA: 21, ALO: 45, STR: 28, HUL: 39, BOR: 22, PER: 36, BOT: 37,
  ZHO: 27, MSC: 27, DOO: 23, DRU: 26, OWA: 27, ARO: 22, VTI: 24, FOR: 21, VSR: 25, BRO: 24, HIR: 32, BEG: 22,
  DUN: 20, CRA: 21, MAR: 25, MIN: 21, MRT: 20, STA: 22, MON: 21, MAI: 25, DUR: 22, CAM: 21, UGO: 19, TSO: 20, TAP: 19, SLA: 17, STE: 20, LEO: 17, TRA: 21, WUR: 21 };
function withSkills(d) {
  const j = (k) => ((hash(d.name + k) % 5) - 2);
  return { age: AGES[d.code] || 24, quali: d.pace + j('q'), cons: Math.round((d.craft + d.tyre) / 2) + j('c'), starts: d.craft - 2 + j('s'), fit: 88 + j('f') * 2,
    brake: Math.round((d.pace + d.craft) / 2) + j('b'), ...d };
}
const SKILL_KEYS = ['pace', 'quali', 'craft', 'brake', 'tyre', 'cons', 'wet', 'starts', 'fit'];
// one-off repair: race starts used to be counted in the 'starts' skill, inflating it by one every race
function fixStarts(G) {
  if (G.startsFixed) return;
  G.startsFixed = 1;
  const all = [...G.teams.flatMap((t) => [...t.drivers, ...(t.academy || [])]), ...(G.market || [])];
  for (const d of all) {
    if (!d || d.starts == null || d.craft == null) continue;
    const base = d.craft - 2 + ((hash(d.name + 's') % 5) - 2) + (d.startsTrained || 0);
    if (d.starts > base + 1) { d.careerStarts = d.careerStarts || d.starts - base; d.starts = base; }
  }
}
const baseSalary = (d) => +(0.15 + Math.max(0, (SKILL_KEYS.reduce((a, k) => a + d[k], 0) / SKILL_KEYS.length) - 80) * 0.03).toFixed(2);
const salaryOf = (d) => (d.contract && d.contract.salary != null ? d.contract.salary : baseSalary(d));
const TEAMS = [
  T('McLaren', 'MCL', '#FF8000', '#FF8000', '#1a1a1a', '#47c7fc', 91, 91, 88, [D('Lando Norris', 'NOR', 95, 90, 89, 88), D('Oscar Piastri', 'PIA', 93, 89, 90, 86)]),
  T('Mercedes', 'MER', '#27F4D2', '#2b2f33', '#27F4D2', '#c8ccd0', 90, 90, 89, [D('George Russell', 'RUS', 93, 89, 88, 90), D('Kimi Antonelli', 'ANT', 91, 86, 84, 87)]),
  T('Red Bull Racing', 'RBR', '#3671C6', '#1b2a5c', '#e10600', '#ffc906', 89, 89, 86, [D('Max Verstappen', 'VER', 96, 96, 90, 97), D('Isack Hadjar', 'HAD', 88, 85, 84, 85)]),
  T('Ferrari', 'FER', '#E8002D', '#dc0000', '#ffffff', '#ffd700', 88, 88, 87, [D('Charles Leclerc', 'LEC', 94, 90, 86, 88), D('Lewis Hamilton', 'HAM', 92, 94, 92, 95)]),
  T('Williams', 'WIL', '#1868DB', '#1868db', '#ffffff', '#0b1f4d', 87, 87, 87, [D('Carlos Sainz', 'SAI', 90, 90, 90, 88), D('Alexander Albon', 'ALB', 88, 88, 88, 86)]),
  T('Racing Bulls', 'RB', '#6692FF', '#f2f4f8', '#1634cb', '#e10600', 84, 85, 86, [D('Liam Lawson', 'LAW', 85, 84, 82, 82), D('Arvid Lindblad', 'LIN', 84, 82, 82, 82)]),
  T('Alpine', 'ALP', '#FF87BC', '#0a62c4', '#ff87bc', '#0b1530', 85, 86, 85, [D('Pierre Gasly', 'GAS', 87, 87, 86, 87), D('Franco Colapinto', 'COL', 84, 83, 82, 82)]),
  T('Haas', 'HAA', '#B6BABD', '#f0f0f0', '#1a1a1a', '#e10600', 84, 84, 85, [D('Esteban Ocon', 'OCO', 86, 87, 85, 88), D('Oliver Bearman', 'BEA', 86, 85, 84, 84)]),
  T('Aston Martin', 'AMR', '#229971', '#006f62', '#cedc00', '#0b2b26', 83, 83, 84, [D('Fernando Alonso', 'ALO', 90, 95, 92, 94), D('Lance Stroll', 'STR', 83, 82, 82, 85)]),
  T('Audi', 'AUD', '#FF2D2D', '#9aa1a8', '#1a1a1a', '#f50537', 82, 83, 84, [D('Nico Hülkenberg', 'HUL', 86, 88, 88, 89), D('Gabriel Bortoleto', 'BOR', 86, 84, 85, 85)]),
  T('Cadillac', 'CAD', '#C9A34E', '#141414', '#ffffff', '#c9a34e', 81, 81, 83, [D('Sergio Pérez', 'PER', 86, 90, 92, 87), D('Valtteri Bottas', 'BOT', 86, 87, 88, 86)]),
];

// real circuits, in 2026 calendar order (outlines + characteristics in tracks.js)
const TRACKS = typeof F1_TRACKS !== 'undefined' ? F1_TRACKS : require('./tracks.js');

const TYRES = {
  S: { name: 'Soft', color: '#ff3b3b', pace: 0, wr: [0.06, 0.12], slick: true },          // wear per lap: [lowest-deg track, highest-deg track]
  M: { name: 'Medium', color: '#ffd21f', pace: 0.4, wr: [0.035, 0.085], slick: true },
  H: { name: 'Hard', color: '#eeeeee', pace: 0.8, wr: [0.022, 0.065], slick: true },
  I: { name: 'Intermediate', color: '#30c15b', pace: 0, wr: [0.04, 0.06], slick: false },
  W: { name: 'Wet', color: '#2f8fff', pace: 0, wr: [0.03, 0.05], slick: false },
};

const UPGRADES = {
  frontwing: { name: 'Front wing', desc: '+1.5 aero: sharper in slow corners', base: 4, step: 2, races: 1, fx: { aero: 1.5 } },
  floor: { name: 'Floor', desc: '+2.5 aero: more grip everywhere', base: 7, step: 3, races: 2, fx: { aero: 2.5 } },
  rearwing: { name: 'Low-drag rear wing', desc: '+1.5 power: higher top speed', base: 4, step: 2, fx: { power: 1.5 } },
  engine: { name: 'Power unit', desc: '+2.5 power: stronger acceleration', base: 7, step: 3, races: 2, fx: { power: 2.5 } },
  suspension: { name: 'Suspension', desc: '-6% tyre wear', base: 4, step: 2, max: 4, fx: { tyre: 1 } },
  cooling: { name: 'Cooling & brakes', desc: '+4 reliability: fewer failures', base: 3, step: 1.5, fx: { rel: 4 } },
  crew: { name: 'Pit crew training', desc: '-0.25 s every pit stop', base: 3, step: 2, max: 3, pit: true, fx: { crew: 1 } },
  pitgear: { name: 'Pit equipment', desc: 'Faster wheel guns and jacks: -0.15 s a stop, fewer slow stops', base: 3, step: 2, max: 3, pit: true, fx: { pitgear: 1 } },
  simulator: { name: 'Driver simulator', desc: '+1 pace for both drivers', base: 5, step: 3, max: 4, now: true, fx: { pace: 1 } },
};
// sprint weekends (2026 calendar), tracks that force two stops, home races
const SPRINT_GPS = ['Chinese GP', 'Miami GP', 'Canadian GP', 'British GP', 'Dutch GP', 'Singapore GP'];
const TWO_STOP_GPS = ['Monaco GP', 'Qatar GP'];
const SPRINT_PTS = [8, 7, 6, 5, 4, 3, 2, 1];
const TEAM_HOME = { MCL: ['British GP'], WIL: ['British GP'], AMR: ['British GP'], MER: ['British GP', 'German GP', 'Eifel GP'], RBR: ['Austrian GP'], RB: ['Italian GP', 'Emilia Romagna GP'], FER: ['Italian GP', 'Emilia Romagna GP'], HAA: ['United States GP'], CAD: ['Miami GP', 'Las Vegas GP'], ALP: ['Monaco GP'], AUD: ['German GP', 'Eifel GP'] };
const DRIVER_HOME = { NOR: 'British GP', RUS: 'British GP', HAM: 'British GP', BEA: 'British GP', LIN: 'British GP', VER: 'Dutch GP', LEC: 'Monaco GP', SAI: 'Spanish GP', ALO: 'Spanish GP', PIA: 'Australian GP',
  ANT: 'Italian GP', STR: 'Canadian GP', BOR: 'São Paulo GP', PER: 'Mexico City GP', COL: 'São Paulo GP', LAW: 'Australian GP', ALB: 'Bahrain GP', OCO: 'Monaco GP', GAS: 'Monaco GP', HAD: 'Monaco GP', HUL: 'German GP', BOT: 'Australian GP' };
const isHome = (team, d, gp) => (TEAM_HOME[team.short] || []).includes(gp) || DRIVER_HOME[d.code] === gp;
const RIVALS = [['VER', 'NOR'], ['VER', 'HAM'], ['VER', 'RUS'], ['NOR', 'PIA'], ['LEC', 'SAI'], ['ALO', 'HAM'], ['GAS', 'OCO'], ['RUS', 'ANT']];
const isRival = (a, b) => RIVALS.some(([x, y]) => (x === a && y === b) || (x === b && y === a));
// car damage: 5% ≈ 0.05 s a lap, 20% ≈ 0.25 s, 50% ≈ 1.45 s, 70% ≈ 3 s
function dmgLoss(p) { return p <= 20 ? p * 0.0125 : p <= 50 ? 0.25 + (p - 20) * 0.04 : 1.45 + (p - 50) * 0.0775; }
const repairTime = (p) => (p <= 0 ? 0 : Math.min(25, 3.5 + Math.max(0, (p - 5) / 5) * 1.0));   // 5% = 3.5 s, 25% = 7.5 s, 60% = 14.5 s
// every pit stop fixes whatever damage the car has (the crew always change the wing / patch the floor)
function addRepair(car, pit) {
  car.repaired = (car.repaired || 0) + (car.damage || 0);
  if ((car.damage || 0) > 0) { const fix = repairTime(car.damage); pit.stat += fix; pit.loss += fix; pit.repair = car.damage; }
  // time penalties are served in the pit box, like F1: the car sits for the penalty before the crew touches it, and it's cleared
  if ((car.pen || 0) > 0) { pit.stat += car.pen; pit.loss += car.pen; pit.served = car.pen; car.penServed = (car.penServed || 0) + car.pen; car.pen = 0; }
  return pit;
}
const MORALE_FX = { low: { pace: 0.2, cons: -3 }, med: { pace: 0, cons: 0 }, high: { pace: -0.15, cons: 2 } };
const zeroLv = () => Object.fromEntries(Object.keys(UPGRADES).map((k) => [k, 0]));
/* ---------------- rule changes between seasons ---------------- */
const rule = (G, k, def) => (G && G.rules && G.rules[k] != null ? G.rules[k] : def);
const RULE_CHANGES = [
  { k: 'aero', title: 'New aero rules', body: 'Aero advantages are cut back: the whole field gets squeezed together, in the same order.', apply: (G) => G.teams.forEach((t) => { t.aero = Math.min(99, +(87 + (t.aero - 87) * 0.4).toFixed(2)); }) },
  { k: 'engine', title: 'New engine formula', body: 'Power unit advantages are cut back: the engines are much closer, in the same order.', apply: (G) => G.teams.forEach((t) => { t.power = Math.min(99, +(87 + (t.power - 87) * 0.4).toFixed(2)); }) },
  { k: 'capdown', title: 'Budget cap cut', body: "Every team's car upgrade cap is $12M lower this season.", set: { capCar: 68 } },
  { k: 'capup', title: 'Budget cap raised', body: "Every team's car upgrade cap is $15M higher this season.", set: { capCar: 95 } },
  { k: 'soft', title: 'Softer tyres', body: 'Pirelli brings softer compounds: 15% more tyre wear, more pit stops.', set: { wear: 1.15 } },
  { k: 'hard', title: 'Harder tyres', body: 'Pirelli plays it safe: 12% less tyre wear.', set: { wear: 0.88 } },
  { k: 'nofl', title: 'Fastest lap point scrapped', body: 'No bonus point for the fastest lap any more.', set: { noFL: true } },
  { k: 'comps', title: 'One engine fewer', body: 'Every car gets one engine and one gearbox fewer this season. Look after them.', set: { compDelta: -1 } },
  { k: 'drs', title: 'Bigger DRS', body: 'A bigger DRS opening: worth 0.45 s a lap instead of 0.3 s.', set: { drs: 0.45 } },
  { k: 'drvcap', title: 'Driver development cap raised', body: 'Teams can now spend $70M on driver training.', set: { capDrv: 70 } },
];
function applyRuleChanges(G) {
  G.rules = {}; G.ruleChanges = [];
  if ((G.season || 1) <= 1) return;
  const major = G.season % 3 === 1;                              // every third season: brand new regulations
  const picks = major ? [RULE_CHANGES[0], RULE_CHANGES[1], pick(RULE_CHANGES.slice(2))]
    : shuffle(RULE_CHANGES.filter((r, i) => i >= 2 || Math.random() < 0.25)).slice(0, Math.random() < 0.5 ? 1 : 2);
  const seen = new Set();
  for (const r of picks) {
    if (seen.has(r.set ? Object.keys(r.set)[0] : r.k)) continue;
    seen.add(r.set ? Object.keys(r.set)[0] : r.k);
    if (r.apply) r.apply(G);
    if (r.set) Object.assign(G.rules, r.set);
    G.ruleChanges.push({ k: r.k, title: r.title, body: r.body });
  }
  if (major) G.ruleChanges.unshift({ k: 'major', title: `${2025 + G.season} REGULATIONS RESET`, body: 'All-new cars: everyone is much closer together, but the best cars from last season still start in front.' });
  G.news = [...G.ruleChanges.map((r) => ({ r: 0, gp: `Season ${G.season}`, tag: 'RULES', title: r.title, body: r.body, at: Date.now() })), ...(G.news || [])].slice(0, 80);
}
// car upgrade budget cap by team: the teams that start further back are allowed to spend more to catch up
// (McLaren $80M, Mercedes $84M, Red Bull and Ferrari $96M, Williams $98M rising to Cadillac $108M).
// A season's rule change raises or cuts every team's cap by the same amount.
const TEAM_CAP = [80, 84, 96, 96, 98, 99, 100, 102, 104, 106, 108];
const CAP_NEXT = { base: 86, max: 160, point: 18 };      // base for the fastest car, $M more per OVR point behind it, ceiling
const NEXT_CAR_STEP = 1;                                                     // next year's fund: aero and power added per step when the new season starts                                     // from season 2: base cap for the fastest car, and a ceiling
const teamCap = (i, ruleCap) => (TEAM_CAP[i] ?? 100) + ((ruleCap ?? CAP_CAR) - CAP_CAR);
// a save can carry its own per-team caps (G.teamCaps), set by the host; otherwise the default ladder
const capCar = (G, t) => { const i = t ? t.i : 0, r = rule(G, 'capCar', CAP_CAR), b = (G && G.capNext && G.capNext[i]) || 0; return Math.round((G && G.teamCaps && G.teamCaps[i] != null ? G.teamCaps[i] + (r - CAP_CAR) : teamCap(i, r)) * (1 + b)); }, capDrv = (G) => rule(G, 'capDrv', CAP_DRV);

/* ---------------- power unit components ---------------- */
// five parts per car: each lasts about 7-8 race weekends at standard; worn parts are slower and can fail.
// Beyond the season's allocation a new part costs grid places: 5 for one, 10 for two, three or more in one weekend = pit lane start.
const PARTS = {
  ice: { name: 'ICE', full: 'Internal combustion engine', wear: 1.0, loss: 0.12, hz: 0.35, up: { power: 2.0, cost: 3.0 } },
  tc: { name: 'TC', full: 'Turbocharger', wear: 1.0, loss: 0.06, hz: 0.25, up: { power: 1.0, cost: 1.5 } },
  mguk: { name: 'MGU-K', full: 'Motor generator unit (kinetic)', wear: 0.97, loss: 0.06, hz: 0.2, up: { power: 1.0, cost: 1.5 } },
  es: { name: 'ES', full: 'Energy store', wear: 0.95, loss: 0.05, hz: 0.2, up: { power: 0.8, cost: 1.2 } },
  gb: { name: 'GB', full: 'Gearbox', wear: 0.95, loss: 0.04, hz: 0.2, up: { power: 0.5, cost: 1.0 } },
};
const PART_KEYS = Object.keys(PARTS);
const PART_LIFE = 7.5;                                              // race weekends a part lasts at standard
const COMP_MODES = { save: { name: 'Save', pace: 0.08, wear: 0.8 }, std: { name: 'Standard', pace: 0, wear: 1 }, push: { name: 'Push', pace: -0.08, wear: 1.2 } };
const seasonWeekends = (G) => { const cal = G.calendar || [], n = Math.max(1, cal.length || 6), sp = cal.filter((i) => TRACKS[i] && SPRINT_GPS.includes(TRACKS[i].gp)).length; return n + sp / 3; };
const compAlloc = (G) => Math.max(2, Math.ceil(seasonWeekends(G) / PART_LIFE) + rule(G, 'compDelta', 0));
const compPerRace = () => 100 / PART_LIFE;                         // % per race weekend at standard (13.3%)
const newSeat = () => ({ parts: Object.fromEntries(PART_KEYS.map((k) => [k, [{ w: 0 }]])), fit: Object.fromEntries(PART_KEYS.map((k) => [k, 0])), mode: 'std', over: 0, pen: 0, pitlane: false, notes: [] });
function initComps(G) {
  for (const t of G.teams) {
    t.comp = [newSeat(), newSeat()];
    if (t.compAuto == null) t.compAuto = !t.owner;
  }
}
const okComps = (t) => !!(t && t.comp && t.comp[0] && t.comp[0].parts);
const seatComp = (G, car) => { const t = getTeam(G, car); return okComps(t) ? t.comp[car.di] : null; };
const fitted = (c, k) => c.parts[k][c.fit[k]];
function compLoss(G, car) {
  const c = seatComp(G, car);
  if (!c) return 0;
  return PART_KEYS.reduce((a, k) => a + PARTS[k].loss * Math.max(0, fitted(c, k).w - 65) / 35, 0) + COMP_MODES[c.mode || 'std'].pace;
}
// upgraded-spec parts add power while they're fitted
function compPower(G, car) {
  const c = seatComp(G, car);
  return c ? PART_KEYS.reduce((a, k) => a + (fitted(c, k).up ? PARTS[k].up.power : 0), 0) : 0;
}
function wearComps(G, car, frac) {                                 // frac: share of a race weekend's wear
  const c = seatComp(G, car);
  if (!c) return;
  const w = compPerRace(G) * COMP_MODES[c.mode || 'std'].wear * frac;
  for (const k of PART_KEYS) { const x = fitted(c, k); x.w = +Math.min(140, x.w + w * PARTS[k].wear).toFixed(2); }
}
const partHz = (k, w) => PARTS[k].hz * (Math.max(0, w - 100) / 10) ** 2;   // safe for ~7.5 race weekends, risky after
function compHazard(G, car) {                                      // chance of a failure over a full race at the current wear
  const c = seatComp(G, car);
  if (!c) return 0;
  return PART_KEYS.reduce((a, k) => a + partHz(k, fitted(c, k).w), 0) * (c.mode === 'push' ? 1.15 : 1);
}
function fitComp(G, ti, di, kind, idx) {
  const t = G.teams[ti], c = okComps(t) && t.comp[di];
  if (!c || !PARTS[kind]) return false;
  const x = c.parts[kind][idx];
  if (!x || x.dead) return false;
  c.fit[kind] = idx;
  return true;
}
// what `n` parts over the limit cost: every full power unit is its own pit lane start, one race after another
function penText(n) { const k = Math.floor(n / 5) + (n % 5 >= 3 ? 1 : 0), g = n % 5 && n % 5 < 3 ? n % 5 * 5 : 0; return [k ? `${k} pit lane start${k > 1 ? 's' : ''}` : '', g ? `a ${g}-place grid penalty` : ''].filter(Boolean).join(' and ') || 'no penalty'; }
function setPen(c) { c.pitlane = c.over >= 3; c.pen = c.pitlane ? 0 : c.over * 5; }
// a new part, optionally built to the upgraded spec (+power, costs money and car budget); 'pu' = all five
function newComp(G, ti, di, kind, up) {
  const t = G.teams[ti], c = okComps(t) && t.comp[di], d = t.drivers[di];
  if (!c) return false;
  const kinds = kind === 'pu' || kind === 'pkg' ? PART_KEYS : PARTS[kind] ? [kind] : null;
  if (!kinds) return false;
  const cost = up ? +kinds.reduce((a, k) => a + PARTS[k].up.cost, 0).toFixed(1) : 0;
  if (up && t.money < cost) return false;                              // power unit parts are paid from the bank, outside the car budget cap
  if (up) { t.money = +(t.money - cost).toFixed(1); t.spentRound = +((t.spentRound || 0) + cost).toFixed(1); }
  const alloc = compAlloc(G);
  let over = 0;
  for (const k of kinds) {
    if (c.parts[k].length >= alloc) { over++; c.notes.push(`new ${PARTS[k].name}`); }
    c.parts[k].push(up ? { w: 0, up: true } : { w: 0 });
    c.fit[k] = c.parts[k].length - 1;
  }
  if (over) {
    const before = c.over; c.over += over; setPen(c);
    if (G.phase !== 'prerace') feed(G, `${d.name} (${t.short}) takes ${over === 1 ? `a new ${PARTS[kinds.find((k) => c.notes.includes(`new ${PARTS[k].name}`)) || kinds[0]].name}` : `${over} new power unit parts`} beyond the allocation: ${penText(c.over).toUpperCase()}${before ? ' in total' : ''}.`, 'dnf');
  }
  return { over, pen: c.pitlane ? 'pitlane' : c.pen, cost };
}
function setCompMode(G, ti, di, mode) {
  const t = G.teams[ti], c = okComps(t) && t.comp[di];
  if (!c || !COMP_MODES[mode]) return false;
  c.mode = mode; return true;
}
// life left in a part type (spares plus unused allocation) against the race weekends still to come
function compBudget(G, t, di, kind) {
  const c = t.comp[di], alloc = compAlloc(G), arr = c.parts[kind];
  const life = arr.filter((x) => !x.dead).reduce((a, x) => a + Math.max(0, 100 - x.w), 0) + Math.max(0, alloc - arr.length) * 100;
  const rem = Math.max(1, (G.calendar.length - G.round) * (seasonWeekends(G) / Math.max(1, G.calendar.length)));
  return { life, need: rem * compPerRace(G) * PARTS[kind].wear, rem };
}
// the engineers' call: AI teams (and players who hand it over). Broken parts get replaced for everyone.
function manageComps(G, t, force) {
  if (!okComps(t)) return;
  const alloc = compAlloc(G), rem = G.calendar.length - G.round;
  const keen = ghostOn(G, t) && !!t.ghost.aduo;                    // a stand-in playing like a friend: upgraded engines whenever there is one, paid from the bank
  const canUp = (ks) => { const cost = ks.reduce((a, k) => a + PARTS[k].up.cost, 0); return t.money >= cost + 20 && (keen || (t.capCar || 0) + cost <= capCar(G, t)); };
  const fresh = (di, k, wantUp) => newComp(G, t.i, di, k, wantUp && canUp([k])) || newComp(G, t.i, di, k, false);   // upgraded if affordable, else standard
  t.comp.forEach((c, di) => {
    const auto = force || t.compAuto || !t.owner || ghostOn(G, t);
    for (const k of PART_KEYS) if (fitted(c, k).dead) {              // broken: something has to go in
      const spare = c.parts[k].map((x, i) => ({ x, i })).filter((o) => !o.x.dead).sort((a, b) => a.x.w - b.x.w)[0];
      if (spare && spare.x.w < 88) c.fit[k] = spare.i; else fresh(di, k, auto);
    }
    if (!auto) return;
    const b = compBudget(G, t, di, 'ice');
    c.mode = b.life < b.need * 0.92 ? 'save' : b.life > b.need * 1.05 ? 'push' : 'std';
    const pens = [], next = compPerRace(G) * COMP_MODES[c.mode].wear * (SPRINT_GPS.includes(TRACKS[G.calendar[G.round]].gp) ? 1.33 : 1);
    const end = (k, x) => x.w + next * PARTS[k].wear;               // wear after the coming weekend
    for (const k of PART_KEYS) {
      const cur = fitted(c, k);
      if (end(k, cur) <= 101) continue;
      const ups = keen && c.parts[k].map((x, i) => ({ x, i })).filter((o) => o.x.up && !o.x.dead && o.i !== c.fit[k] && end(k, o.x) <= 101).sort((a, b2) => b2.x.w - a.x.w)[0];
      if (ups) { c.fit[k] = ups.i; continue; }
      if (c.parts[k].length < alloc) { fresh(di, k, keen || Math.random() < 0.5); continue; }
      const spare = c.parts[k].map((x, i) => ({ x, i })).filter((o) => !o.x.dead && o.i !== c.fit[k] && end(k, o.x) <= 101).sort((a, b2) => a.x.w - b2.x.w)[0];
      if (spare) { c.fit[k] = spare.i; continue; }
      if (end(k, cur) > 106 && rem >= 2) pens.push(k);               // running it would risk a DNF: take the penalty
    }
    if (pens.length) {
      // if we're taking a penalty anyway, change the other tired parts too (unless that tips us into a pit lane start)
      const tired = PART_KEYS.filter((k) => !pens.includes(k) && c.parts[k].length >= alloc && fitted(c, k).w > 75);
      const take = pens.length >= 3 ? [...pens, ...tired] : [...pens, ...tired].slice(0, 2);
      for (const k of take) fresh(di, k, true);
    } else if (!t.owner && !c.over && rem >= 2 && TRACKS[G.calendar[G.round]].ot <= 0.45
      && c.parts.ice.length >= alloc - 1 && fitted(c, 'ice').w > 10 && !fitted(c, 'ice').up && canUp(['ice', 'tc']) && Math.random() < 0.3) {
      fresh(di, 'ice', true); fresh(di, 'tc', true);                 // strategic: fresh upgraded ICE + turbo at an easy track to overtake, 10 places
    }
  });
}
// grid penalties for the grand prix
function applyGridPenalties(G) {
  const R = G.race;
  const ord = R.cars.slice().sort((a, b) => a.grid - b.grid);
  for (const c of ord) {
    const sc = seatComp(G, c);
    c.grid0 = c.grid; c.penN = sc ? Math.min(5, sc.over || 0) : 0;      // the grid before engine penalties, and how many parts this race pays for
    c.gridPen = sc ? sc.pen : 0; c.pitlane = !!(sc && sc.pitlane);
    if (sc && (sc.pen || sc.pitlane)) {
      const d = getDriver(G, c), t = getTeam(G, c);
      feed(G, `GRID PENALTY: ${d.name} (${t.short}) ${sc.pitlane ? 'starts from the PIT LANE' : `drops ${sc.pen} places`} for ${sc.notes.join(', ') || 'new parts'}.`, 'dnf');
      R.events.push({ k: 'gridpen', who: d.name, team: t.name, pen: sc.pitlane ? 'pit lane' : sc.pen });
      (t.stats = t.stats || {}).gridPens = (t.stats.gridPens || 0) + 1;
      // one race pays for one power unit (five parts) at most: anything more is served at the races after it
      sc.over = Math.max(0, sc.over - 5); sc.notes = sc.over ? ['engine penalties still to serve'] : []; setPen(sc);
      if (sc.over) feed(G, `${d.name} still has ${penText(sc.over)} to serve from his new engines.`, 'dnf');
    }
  }
  regrid(R);
}
// the grid from the qualifying order and everybody's engine penalties
function regrid(R) {
  const key = (c) => (c.pitlane ? 1000 + c.grid0 : c.grid0 + c.gridPen + (c.gridPen ? 0.5 : 0));
  R.cars.slice().sort((a, b) => key(a) - key(b)).forEach((c, i) => { c.grid = i + 1; });
}
// parc ferme: parts changed between qualifying and the race. A part you already have is a free swap; every new one is a penalty, even inside
// the allocation: one costs 5 places, two 10, three or more a pit lane start, and the grid is redrawn straight away. On a sprint grid the grand prix pays for it.
function parcFerme(G, ti, di, op, kind, x) {
  const R = G.race, t = G.teams[ti], sc = t && okComps(t) && t.comp[di];
  if (!R || G.phase !== 'prerace' || !sc) return false;
  if (op === 'fit') return fitComp(G, ti, di, kind, x);
  const car = R.cars.find((c) => c.ti === ti && c.di === di), had = sc.over; if (!car) return false;
  const r = newComp(G, ti, di, kind, !!x); if (!r) return false;
  const add = kind === 'pu' ? PART_KEYS.length : 1;                  // new after qualifying: it always counts
  const d = t.drivers[di], what = kind === 'pu' ? 'a whole new power unit' : `a new ${PARTS[kind].name}`;
  if (R.kind !== 'gp') {
    sc.over = had + add; if (!sc.notes.length) sc.notes.push('parts changed after sprint qualifying'); setPen(sc);
    feed(G, `PARC FERMÉ: ${d.name} (${t.short}) takes ${what}${x ? ' ⚡' : ''} after sprint qualifying. ${penText(sc.over).replace(/^./, (y) => y.toUpperCase())} at the grand prix.`, 'dnf'); return r;
  }
  if (R.cars.some((c) => c.grid0 == null)) {                          // a grid saved before this existed: put the qualifying order back first
    R.cars.forEach((c) => { c.penN = c.pitlane ? 3 : Math.round((c.gridPen || 0) / 5); });
    const q = (c) => (c.qpos || c.grid) + (c.impPen ? c.impPen + 0.5 : 0); R.cars.slice().sort((a, b) => q(a) - q(b)).forEach((c, i) => { c.grid0 = i + 1; });
  }
  const first = !car.penN, n = (car.penN || 0) + add, late = Math.max(0, n - 5);
  car.penN = Math.min(5, n); car.pitlane = car.penN >= 3; car.gridPen = car.pitlane ? 0 : car.penN * 5;
  sc.over = had + late; if (!sc.over) sc.notes = []; setPen(sc);       // one race pays for five parts at most, like everywhere else
  regrid(R);
  const pen = car.pitlane ? 'pit lane' : car.gridPen, ev = R.events.find((e) => e.k === 'gridpen' && e.who === d.name);
  if (ev) ev.pen = pen; else R.events.push({ k: 'gridpen', who: d.name, team: t.name, pen });
  if (first) (t.stats = t.stats || {}).gridPens = ((t.stats || {}).gridPens || 0) + 1;
  feed(G, `PARC FERMÉ: ${d.name} (${t.short}) takes ${what}${x ? ' ⚡' : ''} after qualifying and ${car.pitlane ? 'starts from the PIT LANE' : `drops ${car.gridPen} places, to P${car.grid}`}.${sc.over ? ` ${penText(sc.over)} still to serve.` : ''}`, 'dnf');
  return r;
}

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
  return +(UPGRADES[k].base * Math.pow(1.22, lv) * (1 + 0.03 * bought) * (1 - 0.05 * td) * (1 - Math.max((t && t.cheap) || 0, t && t.aduo && UPGRADES[k].fx.power ? 0.4 : 0))).toFixed(1);   // ADUO: every part 25-30% cheaper while it is open, power parts 40% for the slowest
}
const nextCarCost = (t) => +(6 * Math.pow(1.35, t.nextCar || 0) * (1 - 0.05 * ((t.staff && t.staff.td) || 0))).toFixed(1);

// wetness: 0 dry · 0.12-0.3 damp (the gamble: slicks and inters within a second or two) · 0.3-0.65 wet (inters) · 0.65+ heavy (full wets)
function wetLoss(c, w) {
  if (TYRES[c].slick) return w < 0.12 ? 7 * w : w < 0.3 ? 0.84 + (w - 0.12) * 16 : 3.7 + (w - 0.3) * 48;   // damp: hanging on; wet: 10-30 s a lap
  if (c === 'I') return 1.3 + 22 * Math.max(0, 0.22 - w) + 30 * Math.max(0, w - 0.68);                      // bone dry: ~6 s off, and they overheat
  return 3.2 + 16 * Math.max(0, 0.62 - w);
}
function wearLoss(x) {
  const h = 1 - x;                                   // tyre life left
  return 1.1 * x + (h < 0.5 ? 12 * (0.5 - h) ** 2 + 3 * (0.5 - h) : 0) + (h < 0 ? 4 : 0);   // worn tyres cost real time: ~0.8 s at 45% life
}
// low / medium / high degradation tracks: 6% / 8% / 10% a lap on mediums at balanced pace
const degClass = (track) => (track.deg >= 1.12 ? 'high' : track.deg >= 0.92 ? 'med' : 'low');
const DEG_BASE = { low: 0.06, med: 0.08, high: 0.10 };
const DEG_COST = 3.2;
// night races: Singapore, Las Vegas and Qatar run under floodlights; Bahrain and Abu Dhabi start at sunset and finish in the dark.
// hot = Singapore (humid even at night: tired drivers fade hard), cold = Las Vegas (tyres hard to switch on), dusk = the track cools through the race
const NIGHT = { 'Singapore GP': 'hot', 'Las Vegas GP': 'cold', 'Qatar GP': 'night', 'Bahrain GP': 'dusk', 'Abu Dhabi GP': 'dusk' };
// track temperature: every circuit has its own, and it moves with the weather and (at sunset races) the time of day.
// Hot tracks chew tyres, cold ones are kind to them: about 1.2% more wear per °C above 35°C.
const TRACK_TEMP = { 'Australian GP': 34, 'Chinese GP': 30, 'Japanese GP': 31, 'Bahrain GP': 40, 'Miami GP': 50, 'Emilia Romagna GP': 34, 'Monaco GP': 40,
  'Spanish GP': 48, 'Canadian GP': 34, 'Austrian GP': 40, 'British GP': 30, 'Belgian GP': 24, 'Hungarian GP': 52, 'Dutch GP': 28, 'Italian GP': 44,
  'Madrid GP': 46, 'Azerbaijan GP': 38, 'Singapore GP': 36, 'United States GP': 44, 'Mexico City GP': 42, 'São Paulo GP': 42, 'Las Vegas GP': 14,
  'Qatar GP': 30, 'Abu Dhabi GP': 36, 'German GP': 38, 'Turkish GP': 40, 'Russian GP': 30, 'Eifel GP': 16 };
const trackTemp = (R, lap) => {
  const p = Math.min(1, Math.max(0, (lap || 0) / (R.laps || 1)));
  return Math.round((R.temp0 ?? 35) - (R.night === 'dusk' ? 9 * p : 0) - (R.W ? 12 * Math.min(1, wetness(R.W, Math.max(1, lap || 1))) : 0));
};
const tempWear = (R, lap) => clamp(1 + (trackTemp(R, lap) - 35) * 0.012, 0.75, 1.25);
const nightWear = (R, lap) => ({ cold: 0.82, night: 0.92, hot: 1, dusk: 1 - 0.16 * Math.min(1, Math.max(0, lap / (R.laps || 1))) })[R.night] || 1;                // how hard a worn tyre hurts in a race: makes a second stop pay off on high-deg tracks
const WARMUP = { S: 0.2, M: 0.45, H: 0.8 }, PEAK = { S: 0.25, M: 0.2, H: 0.1 };   // hards are slow to warm up, softs bite straight away
const MODES = { push: { pace: 0, wear: 1.15 }, normal: { pace: 0.15, wear: 1 }, save: { pace: 0.35, wear: 0.85 } };
// fuel in kg a lap: pushing burns the most, conserving the least, and a slow lap behind the safety car hardly any
const FUEL = { push: 1.5, normal: 1.43, save: 1.3, sc: 0.5, vsc: 0.85, coast: 1 };
const fuelMin = (laps) => +Math.max(laps * 1.5 * 0.8, laps * FUEL.coast + 0.5).toFixed(1);   // the lightest a car may start: it can still get home by coasting
const coastLoss = (laps) => Math.max(0.45, 0.023 * laps);                                   // s a lap: always a bit worse than what the light start won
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
  const w0 = Math.random() < track.rain * 0.2 ? rnd(0.35, 0.85) : 0;
  let rain = null;
  if (Math.random() < track.rain * 0.6) {
    const s = 3 + Math.floor(Math.random() * Math.max(1, laps * 0.6));
    const kind = Math.random() < 0.22 ? 'storm' : Math.random() < 0.45 ? 'shower' : 'rain';     // a passing shower, a proper rain race, or a storm
    rain = { s, kind, e: Math.min(laps + 2, s + (kind === 'shower' ? 3 : 5) + Math.floor(Math.random() * laps * (kind === 'shower' ? 0.15 : 0.35))),
      peak: kind === 'storm' ? rnd(0.8, 1) : kind === 'shower' ? rnd(0.16, 0.34) : rnd(0.4, 0.75), ramp: kind === 'storm' ? 2 + Math.floor(Math.random() * 2) : 3 + Math.floor(Math.random() * 4) };
  }
  // forecasts are a guide, not a promise: sometimes the rain never comes, sometimes it's only a shower
  const pct = rain ? Math.round(rnd(45, 90)) : Math.round(Math.random() < 0.25 ? rnd(35, 60) : rnd(0, 25));
  const around = rain ? clamp(rain.s + Math.round(rnd(-2, 2)), 1, laps) : Math.round(rnd(4, laps));
  // where on the lap the rain falls: a cell covering part of the track, drifting a little each lap
  const cell = { c: Math.random(), width: rnd(0.3, 0.55), drift: rnd(-0.04, 0.04), full: !rain || rain.peak > 0.4 || Math.random() < 0.6 };   // real rain soaks the whole lap; only light showers hit one part
  return { w0, rain, cell, seed: Math.floor(Math.random() * 1e6), forecast: { pct, around, heavy: !!rain && rain.peak > 0.65, kind: rain ? rain.kind : null, wetStart: w0 > 0 } };
}
// wetness along the lap in 8 parts: heavy rain in one part can leave another part dry
function wetProfile(W, L) {
  const w = wetness(W, L), cell = W.cell;
  if (!cell || cell.full || w <= 0) return Array(8).fill(w);
  const c = (cell.c + cell.drift * L + 10) % 1;
  return Array.from({ length: 8 }, (_, k) => {
    const f = (k + 0.5) / 8, d = Math.min(Math.abs(f - c), 1 - Math.abs(f - c));
    return clamp(w * (0.45 + 0.9 * Math.exp(-((d / cell.width) ** 2) * 2.2)), 0, 1);
  });
}
// weather radar: the next 5 laps, 80% accurate (each read can be wrong by a whole category). Same answer all lap, updates every lap.
const prand = (n) => { const x = Math.sin(n * 12.9898 + 78.233) * 43758.5453; return x - Math.floor(x); };
const wetLabel = (w) => (w < 0.12 ? 'DRY' : w < 0.3 ? 'DAMP' : w < 0.65 ? 'WET' : 'HEAVY');
function radar(R, L) {
  const W = R.W, seed = (W && W.seed) || 7;
  return Array.from({ length: 5 }, (_, k) => {
    const lap = L + k + 1, w = W ? wetness(W, lap) : 0, r = prand(seed + L * 31 + k * 7);
    const REP = [0, 0.2, 0.45, 0.8], cat = w < 0.12 ? 0 : w < 0.3 ? 1 : w < 0.65 ? 2 : 3;
    let p = w;
    if (r < (W && W.rain ? 0.2 : 0.08)) {                                            // radar got this one wrong by a category
      const up = cat === 0 ? true : cat === 3 ? false : prand(seed + L * 17 + k) < 0.5;
      p = REP[cat + (up ? 1 : -1)];
    }
    return { lap, w: +p.toFixed(2), label: wetLabel(p) };
  });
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

/* ---------------- people you can hire: technical directors, race engineers, mentors ---------------- */
// technical director/designer: fewer failed upgrades. Race engineer (one per car): a little pace and better strategy calls.
// Mentor (retired F1 drivers): rookies and academy juniors grow faster.
const PEOPLE = [
  ...[['Adrian Newey', 98], ['Rory Byrne', 94], ['James Allison', 93], ['Pierre Waché', 90], ['Rob Marshall', 89], ['Peter Prodromou', 88], ['Enrico Cardile', 88],
    ['Loïc Serra', 87], ['Pat Fry', 86], ['Dan Fallows', 85], ['Mike Elliott', 84], ['Jody Egginton', 83], ['Simone Resta', 82]].map(([n, o]) => ({ kind: 'tech', name: n, ovr: o })),
  ...[['Gianpiero Lambiase', 95], ['Peter Bonnington', 93], ['Tom Stallard', 89], ['Will Joseph', 88], ['Bryan Bozzi', 87], ['Riccardo Adami', 86], ['Xavi Marcos Padros', 86],
    ['Marcus Dudley', 85], ['James Urwin', 84], ['Gaëtan Jego', 83]].map(([n, o]) => ({ kind: 're', name: n, ovr: o })),
  ...[['Alain Prost', 96], ['Sebastian Vettel', 95], ['Mika Häkkinen', 93], ['Nigel Mansell', 92], ['Mario Andretti', 90], ['Nico Rosberg', 90], ['Jenson Button', 90],
    ['Emerson Fittipaldi', 89], ['Kimi Räikkönen', 89], ['Damon Hill', 88], ['Jody Scheckter', 87], ['Alan Jones', 86], ['Jacques Villeneuve', 86], ['Mark Webber', 86],
    ['Daniel Ricciardo', 86], ['David Coulthard', 85], ['Gerhard Berger', 85], ['Rubens Barrichello', 85], ['Felipe Massa', 84], ['Juan Pablo Montoya', 84],
    ['Riccardo Patrese', 82], ['Martin Brundle', 82], ['Eddie Irvine', 81], ['Johnny Herbert', 80]].map(([n, o]) => ({ kind: 'mentor', name: n, ovr: o })),
];
const personFee = (x) => +(x.kind === 'tech' ? Math.max(6, 4 * Math.exp((x.ovr - 82) * 0.135)) : x.kind === 're' ? Math.max(3, 1.5 * Math.exp((x.ovr - 83) * 0.17)) : Math.max(2, Math.exp((x.ovr - 80) * 0.145))).toFixed(1);   // stars cost star money: Newey ~$35M
const personOf = (name) => PEOPLE.find((x) => x.name === name);
const hiredBy = (G, name) => G.teams.find((t) => t.tech === name || t.mentor === name || (t.re || []).includes(name));
function hirePerson(G, ti, name, di) {
  const t = G.teams[ti], x = personOf(name);
  if (!t || !x) return { ok: false, why: 'Not found.' };
  if (hiredBy(G, name)) return { ok: false, why: `${name} already works for ${hiredBy(G, name).name}.` };
  const fee = personFee(x);
  if (t.money < fee) return { ok: false, why: 'Not enough money.' };
  t.money = +(t.money - fee).toFixed(1); t.spentRound = +((t.spentRound || 0) + fee).toFixed(1);
  if (x.kind === 'tech') t.tech = name; else if (x.kind === 'mentor') t.mentor = name; else { t.re = t.re || [null, null]; t.re[di === 1 ? 1 : 0] = name; }
  feed(G, `🤝 ${t.name} hire ${name} as ${x.kind === 'tech' ? 'technical director' : x.kind === 'mentor' ? 'driver mentor' : `race engineer for ${t.drivers[di === 1 ? 1 : 0].name}`}.`, 'chat');
  return { ok: true, fee };
}
const reOvr = (G, car) => { const t = getTeam(G, car), n = (t.re || [])[car.di]; return n ? personOf(n).ovr : 74; };
const reBonus = (G, car) => Math.max(0, (reOvr(G, car) - 78) * 0.007);                          // Lambiase: about −0.12 s a lap
const engAcc = (G, car) => clamp(0.6 + (reOvr(G, car) - 70) * 0.006, 0.6, 0.78);                // how often the pit wall's call is right: 62-75%
const mentorBoost = (t) => (t.mentor ? (personOf(t.mentor).ovr - 78) / 18 : 0);                    // 0 to 1
const failChance = (t) => (t.tech ? clamp(0.2 - (personOf(t.tech).ovr - 80) * 0.0085, 0.03, 0.2) : clamp(0.22 - 0.02 * ((t.staff || {}).td || 0), 0.12, 0.22));

/* ---------------- characters and stories ---------------- */
const TRAITS = { hothead: { n: 'Hothead', e: '🔥', d: 'Passes more, crashes more' }, iceman: { n: 'Iceman', e: '🧊', d: 'Never panics: fewer incidents' },
  charger: { n: 'Charger', e: '⚡', d: 'Lives for overtakes' }, smooth: { n: 'Smooth operator', e: '🧈', d: 'Kind to his tyres' }, moaner: { n: 'Radio moaner', e: '📢', d: 'Complains all race, still quick' } };
const TRAIT_KEYS = Object.keys(TRAITS);
const traitOf = (d) => (d ? d.trait || TRAIT_KEYS[hash((d.code || d.name || '') + 'trait') % TRAIT_KEYS.length] : 'iceman');
const news = (G, tag, title, body) => { G.news = [{ r: G.round + 1, gp: G.calendar[G.round] != null ? TRACKS[G.calendar[G.round]].gp : 'Season', tag, title, body, at: Date.now() }, ...(G.news || [])].slice(0, 120); };
const gkey = (a, b) => [a, b].sort().join('|');
const isGrudge = (G, a, b) => !!(G.grudges || []).find((x) => x.k === gkey(a, b));
function grudgeHit(G, d, dA, t, tA) {
  if (!t.owner || !tA.owner || t === tA) return;
  const k = gkey(d.code, dA.code); G.gcount = G.gcount || {}; G.gcount[k] = (G.gcount[k] || 0) + 1;
  if (G.gcount[k] === 2 && !isGrudge(G, d.code, dA.code)) {
    (G.grudges = G.grudges || []).push({ k, a: d.code, b: dA.code, an: d.name, bn: dA.name, s: G.season });
    news(G, 'GRUDGE', `It's personal: ${d.name} vs ${dA.name}`, `Two clashes this season. From now on, whoever finishes ahead in a race earns their team a $1M grudge bonus.`);
    tv(G, { k: 'grudge', a: d.code, b: dA.code });
  }
}
const CELEBS = ['pop star Lyra Vance', 'footballer Marco Steele', 'actor Jax Rivera', 'rapper K-Volt', 'tennis champion Nina Okoro', 'YouTuber SpeedyKev', 'chef Gordon Blaze', 'DJ Nova Ray', 'boxer "Iron" Rui Santos', 'film director Ava Lindqvist'];
const POSTS = {
  win: ['P1!!! What a day. This one is for the whole team 🏆', 'WINNERS. No words. Thank you team 🙌', 'Told you we would be back on top 😤🏆'],
  pod: ['Podium! Great points for the team today 🍾', 'Back on the box 🥂 Proud of everyone', 'P{p}, we take that! On to the next one'],
  pts: ['P{p}, solid points. We keep pushing 💪', 'Points in the bag. Not perfect, but we go again', 'P{p} today. Small steps 📈'],
  out: ['Not our day. We go again next weekend.', 'Tough one. Head down, back to work.', 'P{p}. We need to understand what happened.'],
  dnf: ['DNF. Gutted for the team 💔', "Racing can be cruel. We'll be back.", 'Not how we wanted it to end today...'],
  moan: ['P{p}. Honestly? The strategy today... no comment 🙃', 'We had the pace. That is all I will say 🤐'],
  hot: ['Some drivers need to learn how to race 😤', 'Fight hard, race hard. No regrets 🔥'],
};
function socialPosts(G, rows, R) {
  const out = [];
  for (const r of rows) {
    const t = G.teams[r.ti], d = t.drivers[r.di]; if (!d) continue;
    if (!t.owner && r.pos > 6 && Math.random() < 0.7) continue;
    const tr = traitOf(d), key = r.dnf ? 'dnf' : r.pos === 1 ? 'win' : r.pos <= 3 ? 'pod' : r.pos <= 10 ? (tr === 'moaner' && Math.random() < 0.5 ? 'moan' : 'pts') : tr === 'moaner' ? 'moan' : 'out';
    let txt = pick(POSTS[key]).replace('{p}', r.pos);
    if (tr === 'hothead' && (r.inc || 0) > 0) txt = pick(POSTS.hot);
    const fans = Math.round((r.pos === 1 ? 250 : r.pos <= 3 ? 120 : 40) * (0.6 + Math.random()) * (1 + (d.ovrCache || 0)));
    out.push({ r: G.round, s: G.season, gp: R.track.gp, code: d.code, name: d.name, ti: t.i, txt, likes: fans * 1000, rt: Math.round(fans * 80) });
  }
  if (R.celeb && (rows.filter((r) => r.ti === R.celeb.ti).every((r) => r.dnf || r.pos > 10))) {
    news(G, 'CURSE', `The ${R.celeb.who} curse strikes ${G.teams[R.celeb.ti].name}`, `A famous visitor in the garage, and not a single point. Fans want them banned from the paddock.`);
    out.push({ r: G.round, s: G.season, gp: R.track.gp, code: 'FAN', name: 'F1 Fans', ti: null, txt: `${R.celeb.who} visits the garage and the team scores ZERO. Coincidence? 👀`, likes: 88000, rt: 9100 });
  }
  G.social = [...out.sort((a, b) => b.likes - a.likes).slice(0, 8), ...(G.social || [])].slice(0, 80);
}
function narratives(G, rows, R) {
  const H = G.history.filter((h) => h.rows && h.rows.length).slice(-4), last = (n) => H.slice(-n);
  const w = rows.find((r) => r.pos === 1 && !r.dnf);
  if (w && last(3).length === 3 && last(3).every((h) => h.winner === w.code)) news(G, 'STORY', `${w.name || w.code} is unstoppable: three wins in a row`, 'Can anyone on the grid end the streak?');
  for (const t of G.teams) {
    if (last(3).length === 3 && last(3).every((h) => h.rows.filter((r) => r.ti === t.i).every((r) => r.st === 1))) news(G, 'CRISIS', `Crisis at ${t.name}: no finishes in three races`, 'Questions are being asked about reliability and the management.');
    const tier = tierOf(t); if (tier !== 'top' && rows.some((r) => r.ti === t.i && r.pos <= 3 && !r.dnf)) news(G, 'UPSET', `${t.name} on the podium!`, 'A result nobody saw coming. The paddock is talking.');
  }
  const ds = G.teams.flatMap((t) => t.drivers).sort((a, b) => b.points - a.points);
  if (ds[1] && ds[0].points - ds[1].points <= 8 && G.round > 2) news(G, 'TITLE FIGHT', `Just ${ds[0].points - ds[1].points} points between ${ds[0].name} and ${ds[1].name}`, 'The championship is on a knife edge.');
}
function milestones(G, rows, R) {
  for (const t of G.teams) {
    const mine = rows.filter((r) => r.ti === t.i); if (!mine.length) continue;
    t.ms = t.ms || {}; t.raceN = (t.raceN || 0) + 1; t.ptsAll = (t.ptsAll || 0) + mine.reduce((a, r) => a + r.pts, 0);
    const hit = [];
    if (mine.some((r) => r.pos === 1 && !r.dnf) && !t.ms.win) { t.ms.win = 1; hit.push('FIRST WIN'); }
    if (mine.some((r) => r.pos <= 3 && !r.dnf) && !t.ms.pod) { t.ms.pod = 1; hit.push('FIRST PODIUM'); }
    if (mine.length === 2 && mine.every((r) => r.pos <= 2 && !r.dnf) && !t.ms.onetwo) { t.ms.onetwo = 1; hit.push('FIRST 1-2 FINISH'); }
    for (const n of [10, 25, 50, 100]) if (t.raceN === n) hit.push(`${n}TH RACE`);
    for (const n of [100, 250, 500, 1000]) if (t.ptsAll >= n && !t.ms['p' + n]) { t.ms['p' + n] = 1; hit.push(`${n} POINTS`); }
    for (const h of hit) { if (t.owner) feed(G, `🎉 MILESTONE: ${t.name} · ${h}!`, 'sc'); if (t.owner || /WIN|1-2/.test(h)) news(G, 'MILESTONE', `${t.name}: ${h.toLowerCase()}`, 'A moment for the history books.'); (G.trophies = G.trophies || []).push({ ti: t.i, k: 'ms', name: h, gp: R.track.gp, s: G.season }); }
  }
}
function trophies(G, rows, R) {
  const T = (G.trophies = G.trophies || []);
  for (const r of rows) {
    const t = G.teams[r.ti]; if (!t.owner || r.dnf) continue;
    if (r.pos <= 3) T.push({ ti: t.i, k: ['win', 'p2', 'p3'][r.pos - 1], code: r.code, gp: R.track.gp, s: G.season, sprint: R.kind === 'sprint' });
    if (r.grid === 1 && R.kind !== 'sprint') T.push({ ti: t.i, k: 'pole', code: r.code, gp: R.track.gp, s: G.season });
  }
  if (T.length > 400) T.splice(0, T.length - 400);
}
function grudgeBonus(G, rows) {
  for (const g of G.grudges || []) {
    const a = rows.find((r) => r.code === g.a), b = rows.find((r) => r.code === g.b);
    if (!a || !b || (a.dnf && b.dnf)) continue;
    const win = (a.dnf ? 99 : a.pos) < (b.dnf ? 99 : b.pos) ? a : b, t = G.teams[win.ti];
    t.money = +(t.money + 1).toFixed(1); feed(G, `⚔️ GRUDGE MATCH: ${win.code} beats ${win === a ? g.b : g.a}. $1M bonus for ${t.name}.`, 'sc');
  }
}
// contract drama: a driver in his last year (or unhappy) is caught in secret talks with another team
function contractDrama(G) {
  if (G.round < 2 || G.phase !== 'hq' || Math.random() > 0.22) return;
  G.talks = G.talks || [];
  const cands = G.teams.filter((t) => t.owner).flatMap((t) => t.drivers.map((d, di) => ({ t, d, di }))).filter(({ d }) => !d.sub && !G.talks.some((x) => x.code === d.code) && ((d.contract && d.contract.years <= 1) || d.morale === 'low' || Math.random() < 0.2));
  if (!cands.length) return;
  const { t, d } = pick(cands), to = pick(G.teams.filter((x) => x !== t && !x.owner && x.aero + x.power >= t.aero + t.power - 4)) || pick(G.teams.filter((x) => x !== t && !x.owner));
  if (!to) return;
  G.talks.push({ code: d.code, name: d.name, from: t.i, to: to.i, s: G.season });
  news(G, 'RUMOUR', `${d.name} in secret talks with ${to.name}`, `Paddock sources say ${d.name} has met ${to.name} bosses. ${t.name} can re-sign him now on a better deal, or risk losing him at the end of the season.`);
  feed(G, `🤫 RUMOUR: ${d.name} has been in secret talks with ${to.name}!`, 'chat', null, t.i);
}
const resignCost = (d) => +(Math.max(1, baseSalary(d)) * 1.3 + 2).toFixed(1);
function resignTalk(G, ti, code) {
  const t = G.teams[ti], k = (G.talks || []).findIndex((x) => x.code === code && x.from === ti), d = t && t.drivers.find((x) => x.code === code);
  if (k < 0 || !d) return { ok: false, why: 'No talks to deal with.' };
  const fee = resignCost(d); if (t.money < fee) return { ok: false, why: 'Not enough money.' };
  t.money = +(t.money - fee).toFixed(1); d.contract = { ...(d.contract || {}), years: Math.max(2, ((d.contract || {}).years || 1) + 1), salary: +(salaryOf(d) * 1.3).toFixed(2), signed: true };
  d.morale = 'high'; d.moraleRaces = 2; G.talks.splice(k, 1);
  news(G, 'CONTRACT', `${d.name} commits his future to ${t.name}`, 'A new, bigger deal ends the rumours.');
  return { ok: true, fee };
}
function talksSeasonEnd(G) {                     // unresolved talks: he walks
  for (const x of G.talks || []) {
    const t = G.teams[x.from], di = t.drivers.findIndex((d) => d.code === x.code), to = G.teams[x.to];
    if (di < 0 || !to) continue;
    const d = t.drivers[di], wi = to.drivers[0].pace + to.drivers[0].quali < to.drivers[1].pace + to.drivers[1].quali ? 0 : 1, out = to.drivers[wi];
    const rep = (G.market || []).filter((m) => m.tier === 'F1').sort((a, b) => ovrOf(b) - ovrOf(a))[0];
    to.drivers[wi] = { ...d, contract: { salary: salaryOf(d), years: 2, signed: true }, points: 0, wins: 0, podiums: 0 };
    if (rep) { G.market.splice(G.market.indexOf(rep), 1); t.drivers[di] = { ...rep, contract: { salary: baseSalary(rep), years: 1 }, points: 0, wins: 0, podiums: 0 }; }
    else t.drivers[di] = { ...out, contract: { salary: salaryOf(out), years: 1 }, points: 0, wins: 0, podiums: 0 };
    (G.market = G.market || []).push({ ...out, contract: null });
    news(G, 'TRANSFER', `${d.name} leaves ${t.name} for ${to.name}`, `The secret talks were real. ${t.drivers[di].name} takes the empty seat.`);
  }
  G.talks = [];
}
// press feuds between players: rattle a rival's drivers, but if they beat you next race it backfires
function pressFeud(G, ti, to) {
  const t = G.teams[ti], T = G.teams[to];
  if (!t || !T || !T.owner || t === T || G.phase !== 'hq' || t.feudRound === G.round) return { ok: false, why: 'You can only start one press war per race weekend, and only with another player.' };
  t.feudRound = G.round;
  const hit = T.drivers.filter(() => Math.random() < 0.45);
  hit.forEach((d) => { d.morale = d.morale === 'high' ? 'med' : 'low'; d.moraleRaces = 2; });
  (G.feuds = G.feuds || []).push({ from: ti, to, r: G.round });
  news(G, 'WAR OF WORDS', `${t.name} boss blasts ${T.name}`, pick([`"They are a midfield team pretending to be champions."`, `"Their car is quick. Their drivers? We'll see."`, `"Ask them about their last pit stop."`]) + (hit.length ? ` ${hit.map((d) => d.name).join(' and ')} look rattled.` : ` ${T.name} shrug it off.`));
  return { ok: true, rattled: hit.length };
}
function feudCheck(G, rows) {
  for (const f of (G.feuds || []).filter((x) => x.r === G.round)) {
    const pa = rows.filter((r) => r.ti === f.from).reduce((a, r) => a + r.pts, 0), pb = rows.filter((r) => r.ti === f.to).reduce((a, r) => a + r.pts, 0), t = G.teams[f.from];
    if (pb > pa) { t.board = Math.max(0, (t.board ?? 90) - 5); news(G, 'BACKFIRE', `${t.name}'s press attack backfires`, `${G.teams[f.to].name} out-score them. The board is not amused.`); }
    else if (pa > pb) { t.board = Math.min(100, (t.board ?? 90) + 3); news(G, 'MIND GAMES', `${t.name} win the war of words`, 'They talked the talk, then delivered.'); }
  }
}
function midAwards(G) {
  const n = G.calendar.length, half = Math.floor(n / 2);
  const redo = G.midAwards && G.midAwards.s === G.season && G.midAwards.v !== 2 && G.round >= half;   // older saves: hand out the full set
  if (!redo && (n < 6 || G.round !== half || G.midAwarded === G.season)) return;
  G.midAwarded = G.season;
  const all = G.teams.flatMap((t) => t.drivers.map((d) => ({ d, t })));
  const H = G.history.filter((h) => h.rows && h.rows.length && h.s == null && h.round < half);
  if (!H.length) return;
  const rowsOf = (code) => H.flatMap((h) => h.rows.filter((r) => r.code === code));
  const sum = (code, f) => rowsOf(code).reduce((a, r) => a + f(r), 0);
  const top = (f, min = 1) => { const x = all.map((a) => ({ ...a, v: f(a) })).filter((a) => a.v >= min).sort((a, b) => b.v - a.v)[0]; return x || null; };
  const best = top((a) => sum(a.d.code, (r) => r.pts));
  const mover = top((a) => sum(a.d.code, (r) => (r.st ? 0 : r.g - r.pos)));
  const passer = top((a) => sum(a.d.code, (r) => r.pa || 0));
  const poles = top((a) => sum(a.d.code, (r) => (r.q === 1 ? 1 : 0)));
  const fls = top((a) => sum(a.d.code, (r) => r.fl || 0));
  const led = top((a) => sum(a.d.code, (r) => r.led || 0));
  const cons = top((a) => sum(a.d.code, (r) => (!r.st && r.pts > 0 ? 1 : 0)) * 10 - sum(a.d.code, (r) => (r.st ? 1 : 0)));
  const unlucky = top((a) => sum(a.d.code, (r) => (r.st === 1 ? 1 : 0)), 2);
  const chaos = top((a) => sum(a.d.code, (r) => (r.inc || 0) + (r.st === 1 ? 1 : 0)));
  const rook = all.filter((a) => a.d.rookie || (a.d.age || 30) <= 21).map((a) => ({ ...a, v: sum(a.d.code, (r) => r.pts) })).sort((a, b) => b.v - a.v)[0];
  const mate = all.map((a) => { const o = a.t.drivers.find((x) => x !== a.d); return { ...a, v: o ? sum(a.d.code, (r) => r.pts) - sum(o.code, (r) => r.pts) : 0 }; }).sort((a, b) => b.v - a.v)[0];
  const tp = G.teams.filter((t) => t.owner).sort((a, b) => (b.board ?? 0) - (a.board ?? 0))[0];
  const tpts = G.teams.map((t) => ({ t, v: H.reduce((a, h) => a + h.rows.filter((r) => r.ti === t.i).reduce((x, r) => x + r.pts, 0), 0) }));
  const team = tpts.slice().sort((a, b) => b.v - a.v)[0];
  const carRank = G.teams.slice().sort((a, b) => (b.aero + b.power) - (a.aero + a.power)), ptsRank = tpts.slice().sort((a, b) => b.v - a.v).map((x) => x.t);
  const flop = G.teams.map((t) => ({ t, v: ptsRank.indexOf(t) - carRank.indexOf(t) })).sort((a, b) => b.v - a.v)[0];
  const star = G.teams.map((t) => ({ t, v: carRank.indexOf(t) - ptsRank.indexOf(t) })).sort((a, b) => b.v - a.v)[0];
  const pit = G.teams.map((t) => { const ps = H.flatMap((h) => h.rows.filter((r) => r.ti === t.i).flatMap((r) => r.pit || [])).filter((x) => x > 0); return { t, n: ps.length, v: ps.length ? ps.reduce((a, b) => a + b, 0) / ps.length : 99 }; }).filter((x) => x.n >= 3).sort((a, b) => a.v - b.v)[0];
  G.midAwards = { s: G.season, v: 2, list: [
    ['🏆 Driver of the half-season', best && `${best.d.name} (${best.v} pts)`],
    ['🏛️ Team of the half', team && team.v > 0 && `${team.t.name} (${team.v} pts)`],
    ['🎩 Team principal of the half', tp && tp.name],
    ['⏱️ Qualifying king', poles && `${poles.d.name} (${poles.v} pole${poles.v > 1 ? 's' : ''})`],
    ['👑 Laps led', led && `${led.d.name} (${led.v} laps)`],
    ['🟣 Fastest lap hunter', fls && `${fls.d.name} (${fls.v})`],
    ['📈 Comeback king', mover && `${mover.d.name} (+${mover.v} places)`],
    ['⚔️ Overtaker of the half', passer && `${passer.d.name} (${passer.v} passes)`],
    ['🎯 Mr Consistent', cons && `${cons.d.name}`],
    ['🥊 Teammate destroyer', mate && mate.v > 0 && `${mate.d.name} (+${mate.v} pts on ${(mate.t.drivers.find((x) => x !== mate.d) || {}).code || 'teammate'})`],
    ['🌟 Rookie of the half', rook && `${rook.d.name}`],
    ['🚀 Punching above its weight', star && star.v > 0 && star.t.name],
    ['🔧 Pit crew of the half', pit && pit.v < 99 && `${pit.t.name} (${pit.v.toFixed(2)}s avg)`],
    ['😬 Disappointment of the half', flop && flop.v > 0 && flop.t.name],
    ['🍀 Bad luck award', unlucky && `${unlucky.d.name} (${unlucky.v} DNFs)`],
    ['💥 Chaos award', chaos && chaos.d.name],
  ].filter((x) => x[1]) };
  if (!redo) news(G, 'AWARDS', 'Mid-season awards', G.midAwards.list.map((x) => `${x[0]}: ${x[1]}`).join(' · '));
}
// a title wrongly given early (a banned leader was missed): put the real champion back, once the season's hall entry says who won
function fixTitles(G) {
  if (!G || !G.champs || !G.hall || !G.teams) return false;
  let did = false;
  for (const e of G.hall || []) {
    const s = e.season, rec = G.champs['wdc' + s];
    if (!rec || !e.champ || rec.name === e.champ.name) continue;
    const wrong = rec, x = allDrivers(G).find((y) => y.d.name === e.champ.name);
    const t = x ? x.t : G.teams.find((y) => y.name === e.champ.team);
    if (!t) continue;
    const code = x ? x.d.code : (e.champ.name.split(' ').pop() || '').slice(0, 3).toUpperCase();
    const H = (G.history || []).filter((h) => (h.s == null ? 1 : h.s) === s && h.rows);
    const rows = H.flatMap((h) => h.rows.filter((r) => !Array.isArray(r) && r.code === code));
    const wins = rows.filter((r) => r.pos === 1).length, pods = rows.filter((r) => r.pos && r.pos <= 3).length, poles = rows.filter((r) => r.q === 1).length;
    const wcc = G.champs['wcc' + s] || {}, gp = wcc.gp || wrong.gp, final = wcc.final !== false;
    G.champs['wdc' + s] = { k: 'wdc', s, gp, round: wcc.round != null ? wcc.round : wrong.round, left: 0, final: true, name: e.champ.name, code, ti: t.i, team: t.name, pts: e.champ.pts, gap: 0, rival: wrong.name, wins, pods, poles, fixed: true };
    for (const n of G.news || []) if (n.tag === 'WORLD CHAMPION' && n.title === `${wrong.name} is the Season ${s} World Champion!`) {
      n.title = `${e.champ.name} is the Season ${s} World Champion!`;
      n.body = `Decided at the final round at the ${gp}. ${wins} wins, ${pods} podiums, ${e.champ.pts} points, beating ${wrong.name}.`;
      if (wcc.round != null) n.r = wcc.round + 1; n.gp = gp; if (wcc.at) n.at = wcc.at;
    }
    G.trophies = (G.trophies || []).filter((y) => !(y.k === 'wdc' && y.s === s));
    if (t.owner != null || (t.owners && t.owners.length)) G.trophies.push({ ti: t.i, k: 'wdc', code, name: e.champ.name, s, gp });
    G.social = (G.social || []).filter((p) => !(p.s === s && ((p.code === wrong.code && /WORLD CHAMPION\./.test(p.txt || '')) || (p.txt || '').startsWith(`Congratulations ${wrong.name}, a deserved champion`))));
    G.social.unshift({ r: G.round, s, gp, code, name: e.champ.name, ti: t.i, txt: `WORLD CHAMPION. I can't believe it. To ${t.name}, to every mechanic, to everyone who believed in me: THANK YOU. 👑🏆`, likes: 4200000, rt: 610000 },
      { r: G.round, s, gp, code: wrong.code, name: wrong.name, ti: wrong.ti, txt: `Congratulations ${e.champ.name}, a deserved champion. I'll be back stronger next year. 🤝`, likes: 980000, rt: 74000 });
    did = true;
  }
  return did;
}
// trophies only started being kept part-way through some seasons: rebuild this season's cabinet from the race history (once per season)
function fixTrophies(G) {
  if (!G || G.trophyFix === G.season || !G.history || !G.teams) return false;
  G.trophyFix = G.season;
  try {
    const H = G.history.filter((h) => h.rows && h.rows.length && h.s == null), T = G.trophies || [];
    const gpOf = (h) => ((TRACKS[G.calendar[h.round]] || {}).gp) || '';
    const roundOf = (x) => { const k = H.findIndex((h) => gpOf(h) === x.gp); return k < 0 ? 999 : k; };
    const keep = T.filter((x) => x.s !== G.season || x.k === 'wdc' || x.k === 'wcc');
    const sprints = T.filter((x) => x.s === G.season && x.sprint);
    const fresh = [], s1 = G.season === 1 || G.season == null;
    const ms = {};
    if (s1) for (const t of G.teams) { t.ms = {}; t.raceN = 0; t.ptsAll = 0; }
    H.forEach((h, k) => {
      const gp = gpOf(h);
      for (const x of sprints) if (roundOf(x) === k) fresh.push(x);
      for (const r of h.rows) {
        const t = G.teams[r.ti]; if (!t || !t.owner || r.st) continue;
        if (r.pos <= 3) fresh.push({ ti: t.i, k: ['win', 'p2', 'p3'][r.pos - 1], code: r.code, gp, s: G.season });
        if (r.g === 1) fresh.push({ ti: t.i, k: 'pole', code: r.code, gp, s: G.season });
      }
      if (!s1) return;
      for (const t of G.teams) {
        const mine = h.rows.filter((r) => r.ti === t.i); if (!mine.length) continue;
        t.raceN++; t.ptsAll += mine.reduce((a, r) => a + r.pts, 0);
        const hit = [];
        if (mine.some((r) => r.pos === 1 && !r.st) && !t.ms.win) { t.ms.win = 1; hit.push('FIRST WIN'); }
        if (mine.some((r) => r.pos <= 3 && !r.st) && !t.ms.pod) { t.ms.pod = 1; hit.push('FIRST PODIUM'); }
        if (mine.length === 2 && mine.every((r) => r.pos <= 2 && !r.st) && !t.ms.onetwo) { t.ms.onetwo = 1; hit.push('FIRST 1-2 FINISH'); }
        for (const n of [10, 25, 50, 100]) if (t.raceN === n) hit.push(`${n}TH RACE`);
        for (const n of [100, 250, 500, 1000]) if (t.ptsAll >= n && !t.ms['p' + n]) { t.ms['p' + n] = 1; hit.push(`${n} POINTS`); }
        for (const x of hit) fresh.push({ ti: t.i, k: 'ms', name: x, gp, s: G.season });
      }
    });
    for (const x of sprints) if (roundOf(x) === 999) fresh.push(x);
    if (!s1) for (const x of T) if (x.s === G.season && x.k === 'ms') fresh.push(x);   // later seasons: milestones were tracked all along
    G.trophies = [...keep, ...fresh].slice(-400);
    return true;
  } catch (e) { return false; }
}
function postRace(G, R, rows) {
  if (R.kind === 'sprint') { trophies(G, rows, R); return; }
  socialPosts(G, rows, R); narratives(G, rows, R); milestones(G, rows, R); trophies(G, rows, R); grudgeBonus(G, rows); feudCheck(G, rows);
}
/* ---------------- championships: won the moment nobody can catch the leader ---------------- */
// most points anyone can still score after this session (a sprint just run still leaves its grand prix)
function pointsLeft(G, sprintJustRun) {
  const fl = rule(G, 'noFL', false) ? 0 : 1;
  let d = sprintJustRun ? 25 + fl : 0, t = sprintJustRun ? 43 + fl : 0;
  for (const i of G.calendar.slice(G.round + 1)) { const sp = TRACKS[i] && SPRINT_GPS.includes(TRACKS[i].gp); d += 25 + fl + (sp ? 8 : 0); t += 43 + fl + (sp ? 15 : 0); }
  return { d, t };
}
// every driver in the title fight: a driver banned or rested for this weekend still counts, his stand-in never does
const allDrivers = (G) => G.teams.flatMap((t) => {
  const seen = new Set(), out = [];
  for (const d of [...t.drivers, ...(t.swaps || []).map((sw) => sw.out)]) if (d && !d.sub && !seen.has(d.code)) { seen.add(d.code); out.push({ d, t }); }
  return out;
});
function champRecord(G, k, R, extra) {
  const s = G.season || 1, left = Math.max(0, G.calendar.length - 1 - G.round) + (R.kind === 'sprint' ? 1 : 0);
  return { k, s, gp: R.track.gp, round: G.round, left, final: left === 0, ...extra };
}
// live, as the cars take the flag: called each time one finishes. Only certain results count: a rival who is still
// running gets the best place left, the champion's own result must be in (and carry no penalty still to come).
function liveTitle(G, R, t) {
  const s = G.season || 1; G.champs = G.champs || {}; R.liveTitle = R.liveTitle || {};
  const sprint = R.kind === 'sprint', table = sprint ? SPRINT_PTS : PTS, fl = sprint || rule(G, 'noFL', false) ? 0 : 1, left = pointsLeft(G, sprint);
  const fo = R.finishOrder, posOf = (c) => fo.indexOf(c.id), free = (k) => table[fo.length + k] || 0;
  const carsOf = (pred) => R.cars.filter(pred);
  const worst = (c) => (c.dnf || c.status === 'dnf' ? 0 : posOf(c) >= 0 && !(c.pen > 0) && !(c.dt > 0) ? table[posOf(c)] || 0 : null);
  const best = (c, k) => (c.dnf || c.status === 'dnf' ? 0 : posOf(c) >= 0 ? (table[posOf(c)] || 0) + (fl && R.fastest.car === c.id && posOf(c) < 10 ? 1 : 0) : free(k) + fl);
  if (!G.champs['wdc' + s] && !R.liveTitle.wdc) {
    const ds = allDrivers(G);
    for (const x of ds) {
      const xc = carsOf((c) => getDriver(G, c) === x.d)[0], xw = xc ? worst(xc) : 0;
      if (xw == null || x.d.points + xw <= 0) continue;
      const mine = x.d.points + xw;
      const ok = ds.every((y) => { if (y === x) return true; const yc = carsOf((c) => getDriver(G, c) === y.d)[0]; return y.d.points + (yc ? best(yc, 0) : 0) + left.d < mine; });
      if (ok) {
        R.liveTitle.wdc = true;
        const rival = ds.filter((y) => y !== x).sort((a, b) => b.d.points - a.d.points)[0];
        feed(G, `👑 ${x.d.name.toUpperCase()} IS THE SEASON ${s} WORLD CHAMPION!`, 'sc', t + 0.5);
        tv(G, { k: 'champ', ti: x.t.i, code: x.d.code, name: x.d.name }, t + 1);
        comm(G, 'champ', { a: x.d.name, t: x.t.name, r: rival ? `, beating ${rival.d.name}` : '' }, t + 1.2, 'force');
        break;
      }
    }
  }
  if (!G.champs['wcc' + s] && !R.liveTitle.wcc) {
    const pts = (t2, f) => { const cs = carsOf((c) => c.ti === t2.i); let k = 0, sum = 0; for (const c of cs) { const v = f(c, k); if (v == null) return null; if (!(c.dnf || c.status === 'dnf') && posOf(c) < 0) k++; sum += v; } return sum; };
    for (const x of G.teams) {
      const xw = pts(x, (c) => worst(c));
      if (xw == null || x.points + xw <= 0) continue;
      const mine = x.points + xw;
      if (G.teams.every((y) => y === x || y.points + pts(y, (c, k) => best(c, k)) + left.t < mine)) {
        R.liveTitle.wcc = true;
        feed(G, `🏛️ ${x.name.toUpperCase()} ARE THE SEASON ${s} CONSTRUCTORS' CHAMPIONS!`, 'sc', t + 0.7);
        tv(G, { k: 'champt', ti: x.i, name: x.name }, t + 1.4);
        comm(G, 'champt', { t: x.name }, t + 2.5, 'force');
        break;
      }
    }
  }
}
// official, after the session: records the titles, the news, the trophies and what the screens celebrate
function titleCheck(G, R) {
  if (R.pendingFeed && R.pendingFeed.length) {             // the live call at the flag is never lost if the race ends a moment later
    const keep = [];
    for (const f of R.pendingFeed) { if (/👑|🏛️/.test(f.txt || '')) feed(G, f.txt, f.k); else keep.push(f); }
    R.pendingFeed = keep;
  }
  const s = G.season || 1, left = pointsLeft(G, R.kind === 'sprint'), out = [];
  G.champs = G.champs || {};
  const end = G.round >= G.calendar.length - 1 && R.kind !== 'sprint';
  const ds = allDrivers(G).sort((a, b) => b.d.points - a.d.points || b.d.wins - a.d.wins);
  const H = (G.history || []).filter((h) => h.s == null || h.s === s);
  const poles = (code) => H.reduce((a, h) => a + (h.rows || []).filter((r) => !Array.isArray(r) && r.code === code && r.q === 1).length, 0);
  if (!G.champs['wdc' + s] && ds[0] && ds[0].d.points > 0 && (end || ds[0].d.points - (ds[1] ? ds[1].d.points : 0) > left.d)) {
    const a = ds[0], b = ds[1];
    const x = champRecord(G, 'wdc', R, { name: a.d.name, code: a.d.code, ti: a.t.i, team: a.t.name, pts: a.d.points, gap: b ? a.d.points - b.d.points : 0, rival: b ? b.d.name : '', wins: a.d.wins || 0, pods: a.d.podiums || 0, poles: poles(a.d.code) });
    G.champs['wdc' + s] = x; out.push(x);
    news(G, 'WORLD CHAMPION', `${a.d.name} is the Season ${s} World Champion!`, `${x.final ? 'Decided at the final round' : `Wrapped up with ${x.left} round${x.left > 1 ? 's' : ''} to spare`} at the ${R.track.gp}. ${x.wins} wins, ${x.pods} podiums, ${x.pts} points${b ? `, ${x.gap} clear of ${b.d.name}` : ''}.`);
    if (a.t.owner && !(G.trophies || []).some((y) => y.k === 'wdc' && y.s === s)) (G.trophies = G.trophies || []).push({ ti: a.t.i, k: 'wdc', code: a.d.code, name: a.d.name, s, gp: R.track.gp });
    G.social = [{ r: G.round, s, gp: R.track.gp, code: a.d.code, name: a.d.name, ti: a.t.i, txt: `WORLD CHAMPION. I can't believe it. To ${a.t.name}, to every mechanic, to everyone who believed in me: THANK YOU. 👑🏆`, likes: 4200000, rt: 610000 },
      ...(b ? [{ r: G.round, s, gp: R.track.gp, code: b.d.code, name: b.d.name, ti: b.t.i, txt: `Congratulations ${a.d.name}, a deserved champion. I'll be back stronger next year. 🤝`, likes: 980000, rt: 74000 }] : []), ...(G.social || [])].slice(0, 80);
    if (!(R.liveTitle && R.liveTitle.wdc)) feed(G, `👑 ${a.d.name.toUpperCase()} IS THE SEASON ${s} WORLD CHAMPION!`, 'sc');
  }
  const ts = G.teams.slice().sort((a, b) => b.points - a.points);
  if (!G.champs['wcc' + s] && ts[0] && ts[0].points > 0 && (end || ts[0].points - (ts[1] ? ts[1].points : 0) > left.t)) {
    const a = ts[0], b = ts[1];
    const x = champRecord(G, 'wcc', R, { name: a.name, ti: a.i, team: a.name, pts: a.points, gap: b ? a.points - b.points : 0, rival: b ? b.name : '', wins: a.drivers.reduce((n, d) => n + (d.wins || 0), 0), pods: a.drivers.reduce((n, d) => n + (d.podiums || 0), 0), drivers: a.drivers.map((d) => d.name) });
    G.champs['wcc' + s] = x; out.push(x);
    news(G, 'CONSTRUCTORS', `${a.name} are the Season ${s} Constructors' Champions!`, `${x.final ? 'Decided at the final round' : `Sealed with ${x.left} round${x.left > 1 ? 's' : ''} to go`} at the ${R.track.gp}. ${x.pts} points${b ? `, ${x.gap} ahead of ${b.name}` : ''}.`);
    if (a.owner && !(G.trophies || []).some((y) => y.k === 'wcc' && y.s === s)) (G.trophies = G.trophies || []).push({ ti: a.i, k: 'wcc', s, gp: R.track.gp });
    if (!(R.liveTitle && R.liveTitle.wcc)) feed(G, `🏛️ ${a.name.toUpperCase()} ARE THE SEASON ${s} CONSTRUCTORS' CHAMPIONS!`, 'sc');
  }
  if (out.length && G.results) G.results.champs = out;
}

function titleDecider(G) {
  const R = G.race; if (!R || R.kind === 'sprint' || G.round !== G.calendar.length - 1 || G.calendar.length < 3) return;
  const ds = allDrivers(G).sort((a, b) => b.d.points - a.d.points);
  const maxLeft = 26 + (SPRINT_GPS.includes(R.track.gp) && G.sprintRound === G.round ? 0 : 0);
  const alive = ds.filter((x) => ds[0].d.points - x.d.points <= maxLeft);
  if (alive.length < 2 || alive.length > 4 || !ds[0].d.points) return;
  R.decider = { a: alive[0].d.name, ac: alive[0].d.code, at: alive[0].t.i, b: alive[1].d.name, bc: alive[1].d.code, bt: alive[1].t.i, g: alive[0].d.points - alive[1].d.points, n: alive.length };
  tv(G, { k: 'decider', ...R.decider }, (R.t || 0) + 1);
  comm(G, 'decider', { a: R.decider.a, b: R.decider.b, g: R.decider.g }, (R.t || 0) + 2, 'force');
}

/* ---------------- driver swaps for one weekend: race bans and mandatory rookie outings ---------------- */
const ROOKIE_RACES = 2;
const rookieNeed = (G) => (G.calendar.length >= 6 ? ROOKIE_RACES : G.calendar.length >= 3 ? 1 : 0);
function setRookieRun(G, ti, ai, di) {
  const t = G.teams[ti], j = (t.academy || [])[ai];
  if (!j || !t.drivers[di]) return false;
  t.rookieRun = t.rookieRun && t.rookieRun.code === j.code && t.rookieRun.di === di ? null : { code: j.code, di };
  return true;
}
function applySwaps(G) {
  if (G.swapRound === G.round) return;
  G.swapRound = G.round;
  for (const t of G.teams) {
    t.swaps = [];
    t.drivers.forEach((d, di) => {
      if (!d.banNext) return;
      const res = (t.academy || []).slice().sort((a, b) => ovrOf(b) - ovrOf(a))[0] || (G.market || []).filter((x) => x.tier === 'F1').sort((a, b) => ovrOf(b) - ovrOf(a))[0];
      if (!res) return;
      const fromAcad = (t.academy || []).includes(res);
      t.swaps.push({ di, out: d, inCode: res.code, kind: 'ban', fromAcad });
      t.drivers[di] = { ...res, tier: 'F1', points: 0, wins: 0, podiums: 0, sub: 'ban' };
      feed(G, `⛔ RACE BAN: ${d.name} has 10 superlicence penalty points and sits this race out. ${res.name} replaces him at ${t.name}.`, 'dnf');
    });
    if (t.rookieRun && !t.swaps.some((x) => x.di === t.rookieRun.di)) {
      const j = (t.academy || []).find((x) => x.code === t.rookieRun.code);
      if (j) {
        const di = t.rookieRun.di;
        t.swaps.push({ di, out: t.drivers[di], inCode: j.code, kind: 'rookie', fromAcad: true });
        t.drivers[di] = { ...j, tier: 'F1', points: 0, wins: 0, podiums: 0, sub: 'rookie' };
        feed(G, `🎓 ROOKIE OUTING: ${j.name} drives for ${t.name} this weekend in place of ${t.swaps[t.swaps.length - 1].out.name}.`, 'sc');
      }
    }
  }
}
function restoreSwaps(G) {
  for (const t of G.teams) {
    for (const sw of t.swaps || []) {
      const sub = t.drivers[sw.di];
      t.drivers[sw.di] = sw.out;
      if (sw.kind === 'ban') { sw.out.banNext = false; sw.out.sl = 0; }
      if (sw.fromAcad) {
        const j = (t.academy || []).find((x) => x.code === sw.inCode);
        if (j) {                                                           // F1 experience: +1 to +3 skills, more with a good mentor
          for (const k of SKILL_KEYS) j[k] = sub[k];
          j.f1Races = (j.f1Races || 0) + 1;
          const n = 1 + (Math.random() < 0.5 ? 1 : 0) + (Math.random() < mentorBoost(t) ? 1 : 0);
          for (let i = 0; i < n; i++) { const k = pick(SKILL_KEYS.filter((x) => j[x] < (j.pot || 95))); if (k) j[k]++; }
        }
        if (sw.kind === 'rookie') t.rookieRaces = (t.rookieRaces || 0) + 1;
      }
    }
    t.swaps = []; t.rookieRun = null;
  }
}
function rookieRule(G) {                       // end of season: teams that never ran their rookie are thrown out of the championship
  const need = rookieNeed(G);
  if (!need) return;
  for (const t of G.teams) {
    if (!t.owner || (t.rookieRaces || 0) >= need) continue;
    t.dsqSeason = true; t.points = 0;
    G.news = [{ r: G.round, gp: 'Season', tag: 'DISQUALIFIED', title: `${t.name} disqualified from the championship`, body: `They gave a rookie only ${t.rookieRaces || 0} of the ${need} mandatory race starts.`, at: Date.now() }, ...(G.news || [])].slice(0, 80);
    feed(G, `🚫 ${t.name} are DISQUALIFIED from the championship: only ${t.rookieRaces || 0}/${need} mandatory rookie races.`, 'dnf');
  }
}
// appeal a time penalty or drive-through: $0.5M, a 30% chance it's thrown out, otherwise another $0.5M fine
function appealPenalty(G, car) {
  const t = getTeam(G, car), d = getDriver(G, car);
  if (car.appealed || !((car.pen || 0) > 0 || (car.dt || 0) > 0) || t.money < 0.5) return false;
  car.appealed = true; t.money = +(t.money - 0.5).toFixed(1);
  if (Math.random() < 0.3) { const was = car.dt ? 'drive-through' : `${car.pen} s penalty`; if (car.dt) car.dt--; else car.pen = 0; feed(G, `⚖️ APPEAL UPHELD: ${d.name}'s ${was} is overturned!`, 'sc'); }
  else { t.money = +(t.money - 0.5).toFixed(1); feed(G, `⚖️ Appeal rejected: ${d.name}'s penalty stands, and ${t.name} are fined another $0.5M.`, 'dnf'); }
  return true;
}
// boxing part-way round a lap: the car stays exactly where it is and keeps its pace to the pit entry; the pit lane takes the extra time
function boxMid(car, L, nowT, loss) {
  const s = car.cross[L - 1], e = car.cross[L];
  if (nowT > s && nowT < e) { car.bk = { L, T: nowT, f: clamp(lapF(car, L, nowT), 0, 0.999) }; car.pure[L] = e - s; }
  car.cross[L] = e + loss; if (car.sec[L]) car.sec[L][2] = +(car.sec[L][2] + loss).toFixed(3);
}
// raw distance round a lap for a car that drives to a virtual end E, with an optional mid-lap breakpoint
function bkRaw(b, s, E, t) {
  if (!b) return (t - s) / Math.max(1, E - s);
  return t <= b.T ? b.f * (t - s) / Math.max(0.01, b.T - s) : b.f + (1 - b.f) * (t - b.T) / Math.max(0.01, E - b.T);
}
function bkTime(b, s, E, raw) {                    // when that raw distance is reached
  if (!b) return s + raw * (E - s);
  return raw <= b.f ? s + (b.T - s) * raw / Math.max(1e-4, b.f) : b.T + (raw - b.f) * (E - b.T) / Math.max(1e-4, 1 - b.f);
}
// where the car is on the lap (0 to 1, as drawn on the map), so a call to box counts right up to the pit entry
const PIT_ENTRY = 0.94, PIT_EXIT = 0.045;
function trackPos(car, L, t) {
  const s = car.cross[L - 1], e = car.cross[L], E = car.pitArr[L] || !isFinite(e) ? s + (car.pure[L] || 90) : e;
  const f0 = car.pitArr[L - 1] ? PIT_EXIT : 0;
  return f0 + (1 - f0) * bkRaw(car.bk && car.bk.L === L ? car.bk : null, s, E, t);
}
// can it still come in this lap? seenT = the moment on the screen of whoever pressed the button: a press made before the
// pit entry still counts if it reaches the host a moment after the car has gone by
function canPitNow(G, car, nowT, seenT) {
  const R = G.race, L = car.lap + 1, lag = SIM_RATE * speedOf(R.speed || 1);
  const t = seenT == null ? nowT - 0.35 * lag : clamp(+seenT || nowT, nowT - 1.5 * lag, nowT);
  return trackPos(car, L, t) < PIT_ENTRY && trackPos(car, L, nowT) < 0.985;
}
// drive-through: down the pit lane at the limit, no stop
function serveDT(G, car, nowT, seenT) {
  const R = G.race, L = car.lap + 1;
  if (!(car.dt > 0) || car.status !== 'run' || car.dnf || L >= R.laps || car.pitAt === L || car.pitArr[L]) return false;
  if (!isFinite(car.cross[L]) || !canPitNow(G, car, nowT, seenT)) return false;
  const loss = R.track.pitLoss * 0.95;
  boxMid(car, L, nowT, loss);
  car.pitArr[L] = true; car.pitAt = L; car.nextTyre = car.tyre; car.pitInfo = { loss, stat: 0, dt: true };
  return true;
}

/* ---------------- game state ---------------- */
/* ---------------- MY TEAM: create your own team in the lobby (like F1 25 My Team) ---------------- */
// engine suppliers for a new team. 'Own' = build your own power unit: the slowest at the start, but it develops faster
// (and qualifies for ADUO help), so by the second season it can be competitive
const ENGINES = {
  Mercedes: { power: 1.5, rel: 1, fee: 8, desc: 'The benchmark: most power, solid reliability' },
  Ferrari: { power: 1, rel: 0, fee: 7, desc: 'Strong all-round customer engine' },
  Honda: { power: 0.5, rel: 0, fee: 6, desc: 'Good power, fair price' },
  'Red Bull Ford': { power: 0, rel: -1, fee: 5, desc: 'New project, cheaper, a little fragile' },
  Audi: { power: -1, rel: -2, fee: 4, desc: 'Cheapest customer deal, down on power' },
  Own: { power: -4, rel: -5, fee: 0, own: true, desc: 'Your own power unit: slowest and fragile at first, no fee, power upgrades find +25% and it gets ADUO help' },
};
const MYTEAM_BASE = 86;          // a new team starts with a midfield car
function allDriverPool(G) {      // drivers a new team can sign: anyone without an F1 seat (free agents, F2 and F3 rookies), never a driver another team has
  if (!G.market) initMarket(G);
  const taken = new Set(G.teams.flatMap((t) => t.drivers.map((d) => d.code)));
  return G.market.filter((d) => !taken.has(d.code)).map((d) => ({ d, ti: null, di: null }));
}
function createMyTeam(G, o) {
  if (G.phase !== 'lobby') return { ok: false, why: 'Teams can only be created in the lobby, before the season.' };
  const name = String(o.name || '').trim().slice(0, 24), short = String(o.short || '').trim().toUpperCase().replace(/[^A-Z]/g, '').slice(0, 3);
  if (name.length < 2 || short.length !== 3) return { ok: false, why: 'Give the team a name and a 3-letter code.' };
  if (G.teams.some((t) => t.short === short || t.name.toLowerCase() === name.toLowerCase())) return { ok: false, why: 'That name or code is taken.' };
  if (G.teams.length >= 13) return { ok: false, why: 'The grid is full (13 teams max).' };
  const eng = ENGINES[o.engine] ? o.engine : 'Mercedes', E = ENGINES[eng];
  const codes = [o.d1, o.d2];
  if (!codes[0] || !codes[1] || codes[0] === codes[1]) return { ok: false, why: 'Pick two different drivers.' };
  const pool = allDriverPool(G), picked = codes.map((c) => pool.find((x) => x.d.code === c));
  if (picked.some((x) => !x)) return { ok: false, why: 'That driver is already signed to a team.' };
  G.market = G.market.filter((d) => !codes.includes(d.code));             // off the market and into your cars
  const drivers = picked.map((x, k) => {
    const d = { ...x.d, tier: 'F1', points: 0, wins: 0, podiums: 0, trained: x.d.trained || 0, rookie: x.d.tier !== 'F1' || undefined };
    d.contract = { salary: baseSalary(d), years: 2, no1: (o.no1 ?? 0) === k, signed: true };
    return d;
  });
  const i = G.teams.length, base = { aero: MYTEAM_BASE, power: +(MYTEAM_BASE + E.power).toFixed(1), rel: Math.round(MYTEAM_BASE + E.rel) };
  const col = /^#[0-9a-f]{6}$/i.test(o.color || '') ? o.color : '#e8e8e8', acc = /^#[0-9a-f]{6}$/i.test(o.accent || '') ? o.accent : '#111111';
  G.teams.push({ i, name, short, color: col, body: col, accent: acc, accent2: acc, ...base, owner: null, owners: [], money: 30 - E.fee, lv: zeroLv(), points: 0, obj: null,
    drivers, staff: baseStaff(6), sponsors: [], offers: [], ledger: [], nextCar: 0, bought: 0, custom: true, base, engine: eng, ownEngine: !!E.own, tier: 6 });
  feed(G, `🆕 ${name} (${short}) joins the grid: ${drivers.map((d) => d.name).join(' & ')}, ${E.own ? 'with its OWN power unit' : `${eng} power`}.`, 'sc');
  return { ok: true, ti: i };
}
function newGame(code) {
  return {
    phase: 'lobby', code, round: 0, calendar: [], created: Date.now(), rules: {}, deals: [],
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

/* ---------------- sprint results: kept for every season of the career ---------------- */
// one entry a sprint: { s: season, r: round, ti: track, rows: [code, name, team, grid, pos, pts, gap] }
const putSprint = (G, e) => { G.sprints = [...(G.sprints || []).filter((x) => x.s !== e.s || x.r !== e.r), e].sort((a, b) => a.s - b.s || a.r - b.r).slice(-60); };
function saveSprint(G, R, rows) {
  putSprint(G, { s: G.season || 1, r: G.round, ti: R.ti, rows: rows.map((r) => [r.code, r.name, r.ti, r.grid, r.pos, r.pts, r.dnf ? 'DNF' : r.gap]) });
}
// sprints from before results were kept: a race row holds the whole weekend's points, so what is left after the grand prix is the
// sprint, and 8-7-6-5-4-3-2-1 gives the top eight. Anything that doesn't add up exactly is left out.
function fixSprints(G) {
  if (!G || !G.history) return;
  const s = G.season || 1;
  for (const h of G.history) {
    const gp = (TRACKS[h.ti] || {}).gp;
    if (!SPRINT_GPS.includes(gp) || !h.rows || !h.rows[0] || Array.isArray(h.rows[0]) || (G.sprints || []).some((x) => x.s === s && x.r === h.round)) continue;
    const got = h.rows.map((r) => ({ r, p: r.pts - (r.st ? 0 : (r.pos <= 10 ? PTS[r.pos - 1] : 0) + (r.fl ? 1 : 0)) })).filter((x) => x.p).sort((a, b) => b.p - a.p);
    if (got.map((x) => x.p).join() !== SPRINT_PTS.join()) continue;
    const name = (r) => { const d = [...G.teams.flatMap((t) => [...t.drivers, ...(t.academy || [])]), ...(G.market || [])].find((x) => x.code === r.code); return d ? d.name : r.code; };
    putSprint(G, { s, r: h.round, ti: h.ti, rows: got.map((x, i) => [x.r.code, name(x.r), x.r.ti, 0, i + 1, x.p, '']) });
  }
}

/* ---------------- past seasons: every race of a finished season, packed small ---------------- */
const PAST_KEYS = ['ti', 'di', 'code', 'pos', 'pts', 'st', 'g', 'q', 'pa', 'inc', 'pit', 'pen', 'fl', 'comp', 'led', 'gap'];
function archiveSeason(G) {
  const s = G.season || 1, order = G.teams.slice().sort((a, b) => b.points - a.points);
  const sum = (t, ks) => +(t.ledger || []).reduce((a, l) => a + ks.reduce((x, k) => x + (l[k] || 0), 0), 0).toFixed(1);
  const rec = {
    s,
    races: (G.history || []).filter((h) => h.rows && h.rows[0] && !Array.isArray(h.rows[0])).map((h) => ({ ti: h.ti, r: h.rows.map((r) => PAST_KEYS.map((k) => r[k] ?? 0)) })),
    teams: G.teams.map((t) => ({ n: t.name, c: t.color, pts: t.points, pos: order.indexOf(t) + 1, dsq: !!t.dsqSeason, grid: (t.stats || {}).gridPens || 0, dotd: (t.stats || {}).dotd || 0, rep: Math.round(repOf(t)),
      slam: t.drivers.reduce((a, d) => a + (d.slamsS || 0), 0), hat: t.drivers.reduce((a, d) => a + (d.hatS || 0), 0), aero: t.aero, power: t.power, rel: t.rel,
      inn: sum(t, ['prize', 'sponsors', 'bonus', 'obj']), out: sum(t, ['spent']), capCar: +(t.capCar || 0).toFixed(1), capDrv: +(t.capDrv || 0).toFixed(1), d: t.drivers.map((d) => ({ c: d.code, n: d.name, pts: d.points })) })),
  };
  G.past = [...(G.past || []).filter((x) => x.s !== s), rec].sort((a, b) => a.s - b.s).slice(-15);
  // saves have to stay small: seasons more than three years back keep the players' teams only
  for (const x of G.past.slice(0, -3)) if (!x.slim && x.races.length) { x.slim = true; x.races = x.races.map((h) => ({ ti: h.ti, r: h.r.filter((v) => { const t = G.teams[v[0]]; return t && t.owner !== null; }) })); }
}
// a packed season back in the shape of the race history
function pastHistory(rec) {
  return (rec.races || []).map((h) => ({ ti: h.ti, rows: h.r.map((v) => { const o = {}; PAST_KEYS.forEach((k, i) => { o[k] = v[i]; }); o.pit = o.pit || []; return o; }) }));
}
// seasons finished before this was kept: only the totals are left (the career record, the trophies)
function fixPast(G) {
  const now = G.season || 1;
  if (now < 2 || !G.teams || G.pastFix === now) return false;
  G.pastFix = now;
  const have = (G.past || []).map((x) => x.s), add = [];
  for (let s = 1; s < now; s++) {
    if (have.includes(s)) continue;
    add.push({ s, part: true, races: [], teams: G.teams.map((t) => {
      const T = (G.trophies || []).filter((x) => x.ti === t.i && x.s === s), n = (k) => T.filter((x) => x.k === k && !x.sprint).length, c = t.career || {}, only = c.seasons === 1 && now === 2;
      const kept = T.filter((x) => ['win', 'p2', 'p3', 'pole'].includes(x.k) && !x.sprint).map((x) => ({ k: x.k, code: x.code || '', gp: x.gp || '' }));
      return { n: t.name, c: t.color, pts: only ? c.points : null, pos: only ? c.best : null, wins: only ? c.wins : kept.length ? n('win') : null, pods: only ? c.podiums : kept.length ? n('win') + n('p2') + n('p3') : null, poles: kept.length ? n('pole') : null, list: kept, d: [] };
    }) });
  }
  if (add.length) G.past = [...(G.past || []), ...add].sort((a, b) => a.s - b.s);
  return add.length > 0;
}

function startSeason(G, carry) {
  if (carry) { fixPast(G); archiveSeason(G); } else { G.past = []; G.pastFix = null; }
  // a spread of real rounds, in calendar order (the full season when races = 23)
  const n = Math.min(G.settings.races, TRACKS.filter((t) => !t.retired).length);
  const pool = TRACKS.map((t, i) => (t.retired ? -1 : i)).filter((i) => i >= 0);
  const cal = (G.settings.cal || []).filter((i, k, a) => TRACKS[i] && !TRACKS[i].retired && a.indexOf(i) === k);
  G.calendar = cal.length ? cal.slice() : shuffle(pool).slice(0, n).sort((a, b) => (TRACKS[a].ord || a) - (TRACKS[b].ord || b));   // custom calendar: your tracks, in your order
  if (cal.length) G.settings.races = cal.length;
  G.round = 0;
  if (carry) { G.season = (G.season || 1) + 1; contractsSeasonEnd(G); ageAndRetire(G); } else { G.season = 1; G.seasonPrize = null; G.news = []; G.hall = G.hall || []; }
  G.awards = null; G.dotd = null; G.press = null; G.deals = []; G.retired = carry ? G.retired || [] : [];
  G.capNext = carry ? G.capBoost || {} : {}; G.capBoost = {};                 // last season's ADUO raises this season's caps
  if (carry) talksSeasonEnd(G);
  G.launch = carry ? G.season : null; G.grudges = (G.grudges || []).filter(() => false); G.gcount = {}; G.feuds = []; G.midAwards = null; G.aduo = null;
  for (const t of G.teams) { t.board = Math.round(rnd(90, 100)); t.boardWarned = false; t.aduo = false; t.cheap = 0; t.frozen = false; t.rookieRaces = 0; t.dsqSeason = false; t.rookieRun = null; t.swaps = []; t.failed = []; t.drivers.forEach((d) => { d.sl = Math.floor((d.sl || 0) / 2); }); }
  // next season's cars follow the cars this season ended with, not a fixed list: the whole field drops back by the same amount,
  // so the gaps and the order carry over, and only the next-season fund moves a team up
  const drop = {};
  if (carry) for (const k of ['aero', 'power']) drop[k] = G.teams.reduce((a, t) => a + 0.7 * (t[k] - ((TEAMS[t.i] || t.base)[k])), 0) / G.teams.length;
  for (const t of G.teams) {
    const base = TEAMS[t.i] || t.base, eq = G.settings.equal && t.owner && !t.custom, keepDrv = G.teams.some((x) => x.custom);   // a new team keeps its 86 car and its signings
    const b0 = eq ? { aero: 90, power: 90, rel: 88 } : base;
    if (carry) {
      // the field drops back together, the money put into next year's car comes through
      const keep = (k, own = 0) => Math.max(70, Math.min(99, +(t[k] - drop[k] + own + NEXT_CAR_STEP * (t.nextCar || 0)).toFixed(1)));   // next year's fund: +1 aero and +1 power a step
      Object.assign(t, { aero: keep('aero'), power: keep('power', t.ownEngine ? 0.4 * Math.max(0, t.power - b0.power) : 0), rel: Math.min(99, Math.round(b0.rel + 0.5 * (t.rel - b0.rel) + 0.5 * (t.nextCar || 0))) });
      t.drivers.forEach((d) => Object.assign(d, { points: 0, wins: 0, podiums: 0 }));
    } else {
      Object.assign(t, { aero: b0.aero, power: b0.power, rel: b0.rel, money: t.custom ? 30 - ((ENGINES[t.engine] || {}).fee || 0) : 20, staff: baseStaff(t.custom ? 6 : t.i), sponsors: [], ledger: [] });
      if (!keepDrv) t.drivers = base.drivers.map((d) => ({ ...withSkills(d), points: 0, wins: 0, podiums: 0, trained: 0 }));
      if (eq) t.staff = Object.fromEntries(Object.keys(t.staff).map((k) => [k, 2]));
      if (eq) t.drivers.forEach((d, k) => Object.assign(d, { pace: k ? 90 : 92, quali: k ? 90 : 92, craft: 88, brake: 88, tyre: 87, cons: 87, wet: 87, starts: 86, fit: 88 }));
    }
    t.fundIn = carry ? (t.nextCar || 0) : 0;
    Object.assign(t, { points: 0, lv: zeroLv(), on: zeroLv(), pending: [], obj: null, nextCar: 0, bought: 0, offers: [], capCar: 0, capDrv: 0 });
    t.drivers.forEach((d) => { if (!d.contract) d.contract = { years: 1 + (hash(d.name) % 3), salary: baseSalary(d) }; d.morale = d.morale || 'med'; });
  }
  if (carry) applyRuleChanges(G); else { G.rules = {}; G.ruleChanges = []; }
  if (carry) {
    // this season's car budget caps, set on the cars that will really start the season (after the wash-out, the next-year fund AND the
    // rule changes): the fastest car's team gets the base cap, every other team gets the base plus $18M for each OVR point it is behind
    const carOvr = (t) => (t.aero + t.power) / 2, order = G.teams.slice().sort((a, b) => carOvr(b) - carOvr(a)), top = carOvr(order[0]);
    G.teamCaps = G.teams.map(() => CAP_NEXT.base);
    G.capOrder = order.map((t) => {
      const gap = +(top - carOvr(t)).toFixed(2);
      G.teamCaps[t.i] = Math.min(CAP_NEXT.max, Math.round(CAP_NEXT.base + CAP_NEXT.point * gap));
      return { i: t.i, car: +carOvr(t).toFixed(1), gap };
    });
  }
  if (carry && G.capOrder) {                                       // after this season's rule changes and ADUO help: the caps teams actually get
    const rc = rule(G, 'capCar', CAP_CAR) - CAP_CAR;                 // each team's cap is its own business: the news gives the rule, never the numbers
    G.news = [{ r: 0, gp: `Season ${G.season}`, tag: 'BUDGET CAP', title: `Season ${G.season} car budget caps are set`, body: `Every car dropped back by the same amount, so last season's order carries over (plus each team's next-year fund). The further behind the fastest car you start, the more you may spend catching up${rc ? `, and this season's rules ${rc > 0 ? 'add to' : 'cut'} every team's cap` : ''}. Your own cap is on your CAR page: nobody else can see it there.`, at: Date.now() }, ...(G.news || [])];
  }
  initComps(G);
  for (const t of G.teams) { t.stats = {}; t.drivers.forEach((d) => { d.dotdS = 0; d.ledS = 0; d.slamsS = 0; d.hatS = 0; d.ovr0 = ovrOf(d); d.gainS = 0; d.lossS = 0; d.rform = 0; d.rateLog = []; }); }
  // catch-up budgets: the slower the car, the bigger the starting budget (and the bigger the payment after every race)
  for (const t of G.teams) {
    const r = perfRank(G, t.i);
    t.startRank = r;
    t.tier = G.settings.catchup ? r : 5;
    if (!carry) t.money = G.settings.catchup ? +(12 + r * 3.5).toFixed(1) : 20;      // ~3.5M more for each place down the order
    else if (G.settings.catchup) t.money = +(t.money + r * 2).toFixed(1);
  }
  for (const t of G.teams) { if (!t.owner) { aiSpend(G, t); aiSponsors(G, t); } else refreshOffers(G, t); }
  G.history = [];
  if ((!carry && !G.teams.some((t) => t.custom)) || !G.market) initMarket(G);
  G.predPts = {}; G.pred = {}; G.seasonClips = [];
  for (const t of G.teams) {
    if (t.rep == null) t.rep = REP0[t.i] ?? 60;
    for (const d of [...t.drivers, ...(t.academy || [])]) for (const k of SKILL_KEYS) if (d[k] > 99) d[k] = 99;   // repairs the old starts bug
  }
  fixStarts(G);
  rebaseDev(G);
  aiAcademies(G);
  apply26(G);
  G.race = null; G.results = null; G.feed = [];
  G.phase = 'hq'; G.ready = {};
}

// to: a team index for team radio only that team sees (null = everyone)
function feed(G, txt, k = 'info', at = null, to = null, x = null) {
  const R = G.race;
  if (at != null && R && G.phase === 'race' && at > R.t) { (R.pendingFeed = R.pendingFeed || []).push({ at, txt, k, to, x }); return; }
  const lap = R && G.phase === 'race' ? 'L' + Math.min(R.laps, R.leaderLap + 1) : R && G.phase === 'quali' && R.Q ? G.race.qseg[R.Q.seg].n : '';
  const f = to == null ? { id: ++G.feedId, txt, k, lap } : { id: ++G.feedId, txt, k, lap, to };
  if (x) f.x = x;
  G.feed.push(f);
  if (G.feed.length > 80) G.feed.splice(0, G.feed.length - 80);
}

// TV graphics for everyone in the room: driver cam reactions, pit wall cutaways, photo finishes, title deciders
function tv(G, x, at) { if (G.race && G.phase === 'race') feed(G, '', 'tv', at, null, x); }
function camReact(G, car, mood, at, force) {
  const R = G.race, t = getTeam(G, car), d = getDriver(G, car);
  if (!force && !t.owner && (car.pos || 99) > 3) return;
  R.camT = R.camT || {};
  if (!force && R.camT[car.id] != null && Math.abs((at ?? R.t) - R.camT[car.id]) < 40) return;
  if (!force && R.camAny != null && Math.abs((at ?? R.t) - R.camAny) < 35) return;   // one cutaway at a time, like a real broadcast
  R.camT[car.id] = at ?? R.t; R.camAny = at ?? R.t;
  const L = { joy: ['YESSS!', 'Get in there!', 'Bye bye!', 'Too easy.'], win: ['WE DID IT!', 'YES! YES! YES!', 'Simply lovely!'], rage: ['Are you kidding me?!', 'What was that?!', 'NO! NO! NO!'], sad: ["I'm out, sorry guys.", 'It is over...', 'Unbelievable.'], smoke: ['I have smoke! Smoke!', 'Losing power, losing power!'] }[mood] || ['...'];
  tv(G, { k: 'cam', ti: car.ti, di: car.di, code: d.code, name: d.name, mood, line: pick(L) }, at);
  if ((t.owner && mood !== 'joy' && mood !== 'rage') || mood === 'win' || (t.owner && force)) tv(G, { k: 'wall', ti: car.ti, mood, code: d.code }, (at ?? R.t) + 2.5);
}

function newRace(G, kindIn) {
  resolvePress(G);
  for (const t of G.teams) ghostHQ(G, t);
  applySwaps(G);
  if (G.celebRound !== G.round) { G.celebRound = G.round; G.celebNow = null; if (Math.random() < 0.35) { const t = pick(G.teams.filter((x) => x.owner).concat(G.teams.slice(0, 4))); G.celebNow = { who: pick(CELEBS), ti: t.i }; t.drivers.forEach((d) => { if (d.morale === 'low') d.morale = 'med'; else if (Math.random() < 0.5) { d.morale = 'high'; d.moraleRaces = 1; } }); news(G, 'PADDOCK', `${G.celebNow.who} visits ${t.name}`, 'Selfies in the garage and a morale boost for the drivers. Or a curse?'); } }                                 // unanswered press questions: "no comment"
  const track = TRACKS[G.calendar[G.round]];
  const kind = kindIn || (SPRINT_GPS.includes(track.gp) && G.sprintRound !== G.round ? 'sprint' : 'gp');
  if (kind === 'sprint') G.sprintRound = G.round;
  const laps = kind === 'sprint' ? Math.max(4, Math.round(raceLaps(track, G.settings.dist) / 3)) : raceLaps(track, G.settings.dist);
  const W = makeWeather(track, laps);
  const R = {
    track, ti: G.calendar[G.round], laps, W, t: 0, speed: 1, wearScale: 26 / raceLaps(track, G.settings.dist), degCost: DEG_COST * 26 / raceLaps(track, G.settings.dist),
      // tyre wear and the cost of a worn tyre are set per GP-length race (normalised to 26 laps), so stop counts match real F1 at any distance
      // and on any lap length: low-deg tracks are one-stops, high-deg tracks (Bahrain, Qatar, Barcelona, Suzuka...) two-stops
    paused: false, countdown: 4, sc: null, finishT: Infinity,
    fastest: { t: Infinity, car: null, lap: 0 }, finishOrder: [], over: false, leaderLap: 0, cars: [], overAt: null, Q: null,
    kind, night: NIGHT[track.gp] || null, temp0: Math.round((TRACK_TEMP[track.gp] ?? 35) + (Math.random() * 8 - 4)), minStops: kind === 'sprint' ? 0 : TWO_STOP_GPS.includes(track.gp) ? 2 : 1, qseg: kind === 'sprint' ? [{ n: 'SQ', len: 900, keep: 0 }] : QSEG, vsc: null, events: [],
  };
  R.aduo = aduoAt(G, track);                                            // extra engine power per team while a window is open
  G.race = R;
  G.phase = 'quali';
  G.ready = {};
  G.feed = [];
  for (const t of G.teams) {
    if (kind === 'gp') t.obj = t.owner !== null ? makeObjective(G, t) : null;
    if (!t.owner) {                                          // AI engineers pick a wing level close to the track's sweet spot
      const best = dfBest(track), pickDf = () => (Math.random() < 0.75 ? best : pick(['low', 'med', 'high']));
      t.setup = [pickDf(), pickDf()];
    } else t.setup = t.setup || ['med', 'med'];
    t.drivers.forEach((d, di) => {
      R.cars.push({
        id: t.i * 2 + di, ti: t.i, di, tyre: 'M', wear: 0, age: 0, mode: 'normal', auto: !t.owner || ghostOn(G, t), lap: 0,
        cross: [0], pure: [0], pitArr: [false], scArr: [false], sec: [], bsec: [null, null, null], df: (t.setup && t.setup[di]) || 'med', box: null, pitAt: null, nextTyre: null, stops: 0,
        used: [], wetUsed: false, status: 'run', dnf: null, best: null, last: null, pen: 0, grid: 0, q: null, qs: null, qElim: 0, damage: 0, minStops: 0, fuel: null, fuelLeft: null, order: null,
      });
    });
  }
  for (const c of R.cars) c.minStops = R.minStops;
  if (!okComps(G.teams[0])) initComps(G);
  if (kind === 'sprint' || G.sprintRound !== G.round) for (const t of G.teams) manageComps(G, t);
  for (const c of R.cars) wearComps(G, c, 0.12);
  R.fx = [];
  startQuali(G);
  feed(G, kind === 'sprint' ? `Round ${G.round + 1}: SPRINT WEEKEND at ${track.name}! One 15-minute sprint qualifying, then the top 10 start the sprint in reverse order.`
    : `Round ${G.round + 1}: ${track.gp} at ${track.name}. Qualifying is about to start: Q1 knocks out the slowest 6.${R.minStops === 2 ? ' Two pit stops are mandatory here.' : ''}`);
  return R;
}

/* ---------------- qualifying ---------------- */
function startQuali(G) {
  const R = G.race;
  R.Q = { seg: 0, t: 0, segStart: 0, flag: R.qseg[0].len, brk: 10, active: R.cars.map((c) => c.id), done: false, results: [], w: R.W.w0 };
  for (const c of R.cars) resetQ(G, c, true);
}
// each team picks its own run plan for a session: when it sends its cars out (early, standard or late), whether it does
// three runs, and the order and spacing of its two cars. Stronger teams like to go last on the final run (best track).
const towMax = (track) => 0.02 + Math.max(0, track.pw - 0.15) * 0.4;   // what a tow is worth here: ~0.27 s at Monza, ~0.02 at Monaco
function teamQPlan(G, ti) {
  const R = G.race, Q = R.Q;
  Q.tplan = Q.tplan || {};
  const key = `${Q.seg}.${ti}`;
  if (Q.tplan[key]) return Q.tplan[key];
  const len = R.qseg[Q.seg].len, latest = len - R.track.base * 1.4, short = len < 800;
  const strength = G.teams.slice().sort((a, b) => (b.aero + b.power) - (a.aero + a.power)).findIndex((t) => t.i === ti);
  const style = Math.random() < 0.22 ? 'early' : Math.random() < 0.75 ? 'standard' : 'late';
  const first = { early: rnd(0.01, 0.1), standard: rnd(0.12, 0.33), late: rnd(0.33, 0.5) }[style];
  const three = !short && Q.seg === 0 && Math.random() < 0.3;
  const last = clamp(0.8 + (10 - strength) * 0.012 + rnd(-0.04, 0.04), 0.76, 0.99);   // the quick teams queue up last
  const lead = Math.random() < 0.5 ? 0 : 1;
  const plan = { style, runs: three ? [first, rnd(0.5, 0.64), last] : [first, last], lead, gap: rnd(4, 9) };
  plan.at = plan.runs.map((f) => Q.segStart + f * latest);
  return (Q.tplan[key] = plan);
}
function resetQ(G, c, first) {
  const R = G.race, Q = R.Q;
  const old = c.qs;
  const cls = wetClass(Q.w), tp = teamQPlan(G, c.ti);
  c.qs = {
    st: 'garage', runs: 0, best: null, bestAt: null, last: null, del: false, mis: false, leg: null, s: 0, e: 0,
    tyre: old && !first ? old.tyre : cls === 'D' ? 'S' : cls, mode: old && !first ? old.mode : 'banker',
    plan: tp.at.map((t) => t + (c.di === tp.lead ? 0 : tp.gap) + rnd(0, 1.5)),   // teammates leave a few seconds apart
    tnote: null,
  };
  if (Q.seg === 0 && first) { c.qImp = 0; c.qImpBy = []; }
  // AI teams set up a tow at power tracks, mostly in Q2/Q3: the slower driver tows the faster one
  const t = getTeam(G, c), mate = R.cars.find((x) => x.ti === c.ti && x.id !== c.id);
  if (!t.owner && c.di === 1 && Q.tow) delete Q.tow[c.ti];
  if (!t.owner && c.di === 1 && mate && Q.active.includes(mate.id) && Q.active.includes(c.id) && R.track.pw >= 0.55 && Math.random() < (Q.seg ? 0.45 : 0.25)) {
    const dq = (x) => getDriver(G, x).quali, giver = dq(c) < dq(mate) ? c : mate, taker = giver === c ? mate : c;
    (Q.tow = Q.tow || {})[c.ti] = { giver: giver.id, taker: taker.id };
  }
}
function qProgress(Q, R) { const segs = (R && R.qseg) || QSEG; return (Q.seg + clamp((Q.t - Q.segStart) / segs[Q.seg].len, 0, 1)) / segs.length; }
function qStartRun(G, c) {
  const R = G.race, Q = R.Q, q = c.qs;
  if (q.st !== 'garage' || Q.t >= Q.flag || !Q.active.includes(c.id)) return false;
  q.runs++; q.st = 'out'; q.leg = 'out'; q.wear = 0.01; q.s = Q.t; q.e = Q.t + R.track.base * 1.2 + rnd(0, 4);
  if (c.auto && q.runs === 2) q.mode = Math.random() < 0.35 ? 'send' : 'banker';
  const tow = Q.tow && Q.tow[c.ti], partner = tow ? (tow.taker === c.id ? tow.giver : tow.giver === c.id ? tow.taker : null) : null;
  if (tow && tow.taker === c.id) {                                // follow the teammate out: ~2 s behind at the line
    const g = R.cars[tow.giver];
    if (g.qs.st === 'garage' && Q.active.includes(g.id) && Q.t < Q.flag) qStartRun(G, g);
    if (g.qs.st === 'out') { q.e = g.qs.e + rnd(2.2, 2.7); q.towing = true; return true; }
  }
  // gap finding: back off on the out lap (up to ~15 s) so nobody is within 4.5 s at the start of the flying lap
  const starts = R.cars.filter((o) => o !== c && o.id !== partner && o.qs && (o.qs.st === 'out' || o.qs.st === 'fly')).map((o) => (o.qs.st === 'out' ? o.qs.e : o.qs.s));
  const t0 = q.e;
  for (let k = 0; k < 16; k++) {
    const near = starts.filter((x) => Math.abs(x - q.e) < 4.5);     // don't sit in anyone's dirty air, and don't ruin theirs
    if (!near.length) break;
    const nq = Math.max(...near) + 4.5 + rnd(0, 0.8);
    if (nq - t0 > 15 || nq > Q.flag - 0.5) break;                  // no more room: take what you get
    q.e = nq;
  }
  if (tow && tow.giver === c.id) {                                // the tow car takes its teammate with it
    const tk = R.cars[tow.taker];
    if (tk.qs.st === 'garage' && Q.active.includes(tk.id) && Q.t < Q.flag) { tk.qs.runs++; tk.qs.st = 'out'; tk.qs.leg = 'out'; tk.qs.wear = 0.01; tk.qs.s = Q.t; }
    if (tk.qs.st === 'out' && (tk.qs.e == null || tk.qs.s === Q.t || tk.qs.e < q.e + 2.2)) { tk.qs.e = Math.max(q.e + rnd(2.2, 2.7), tk.qs.e || 0); tk.qs.towing = true; }
  }
  q.towing = false;
  return true;
}
// what other cars do to a flying lap that starts at t0: tow, dirty air, traffic, impeding
function qTraffic(G, c, t0, lapT) {
  const R = G.race, Q = R.Q, w = Q.w;
  let gain = 0, loss = 0; const notes = [];
  for (const o of R.cars) {
    if (o === c || !o.qs || !o.qs.leg || !Q.active.includes(o.id) && o.qs.leg !== 'in') continue;
    const L = o.qs.leg, os = o.qs.s, oe = o.qs.e, dur = Math.max(1, oe - os);
    let g = Infinity, prev = null, caught = false, nDirty = 0, nTow = 0, nNear = 0, sum = 0, n = 0;
    const K = 20;
    for (let k = 0; k <= K; k++) {                                 // sample the lap: how far ahead is the other car, in seconds?
      const t = t0 + (lapT * k) / K;
      if (t < os || t > oe) continue;
      const po = (t - os) / dur, pc = (t - t0) / lapT;
      let d = (((po - pc) % 1) + 1) % 1;
      if (d > 0.5) { prev = null; continue; }                       // it's behind us
      const gs = d * lapT;
      if (prev != null && gs > prev + 0.5 * lapT) caught = true;
      g = Math.min(g, gs); prev = gs;
      if (gs < 1) nDirty++; else if (gs <= 3) nTow++; else if (gs <= 4.5) nNear++;
      if (gs <= 4.5) { sum += gs; n++; }
    }
    if (!isFinite(g)) continue;
    const who = getDriver(G, o).code;
    if (L === 'fly') {
      // what counts is how much of the lap is spent in each zone: right behind (under 1 s) the dirty air costs time in
      // the corners, 1-3 s back the tow pays on the straights, 3-4.5 s back there's a little left, further back nothing
      const fD = nDirty / (K + 1), fT = nTow / (K + 1), fN = nNear / (K + 1), avg = n ? sum / n : g;
      const lossX = rnd(0.12, 0.3) * fD * (1 - w * 0.5), gainX = towMax(R.track) * (rnd(0.75, 1) * fT + 0.25 * fN) * (1 - w);
      if (lossX >= 0.02) { loss += lossX; notes.push(`dirty air behind ${who} (${g.toFixed(1)} s at the closest): +${lossX.toFixed(2)} s`); }
      if (gainX >= 0.02) { if (gainX > gain) gain = gainX; notes.push(`tow from ${who} (${avg.toFixed(1)} s back on average): −${gainX.toFixed(2)} s`); }
      else if (gainX > gain) gain = gainX;
    } else if (g <= 3 || caught) {
      if (L === 'in') {                                              // a car on its cool-down lap: it has to get out of the way
        const p = g <= 1.5 || caught ? 0.008 : 0.003;                // almost always it moves off line in time
        if (Math.random() < p) {
          const x = rnd(0.3, 0.8); loss += x;
          notes.push(`IMPEDED by ${who} on his cool-down lap: +${x.toFixed(2)} s`);
          qOffence(G, o, c, x, 'cool-down lap');
        } else if (Math.random() < 0.025) { const x = rnd(0.02, 0.08); loss += x; notes.push(`traffic: ${who} on a cool-down lap moved over late (+${x.toFixed(2)} s)`); qOffence(G, o, c, x, 'cool-down lap'); }
      } else if ((g <= 1.5 || caught) && Math.random() < 0.025) { const x = rnd(0.03, 0.28); loss += x; notes.push(`traffic: ${who} on his out lap (+${x.toFixed(2)} s)`); qOffence(G, o, c, x, 'out lap'); }
    }
  }
  return { dt: Math.min(1.2, loss) - gain, notes };
}
// Stewards judge a hold-up by what it cost the car on its flying lap: more than 0.15 s is a 3-place grid penalty,
// 0.01-0.15 s is a fine of $500K-$1.2M (bigger for a bigger loss).
function qOffence(G, o, c, x, where) {
  const R = G.race, to = getTeam(G, o), dO = getDriver(G, o), dC = getDriver(G, c);
  if (x > 0.15) {
    o.qImp = (o.qImp || 0) + 3; (o.qImpBy = o.qImpBy || []).push(dC.code);
    feed(G, `UNDER INVESTIGATION: ${qName(G, o)} for impeding ${qName(G, c)} on his ${where} (cost him ${x.toFixed(2)} s). A grid penalty is likely.`, 'dnf');
    R.events.push({ k: 'impede', who: dO.name, team: to.name, vs: dC.name });
  } else if (x >= 0.01) {
    const fine = clamp(Math.round((0.5 + ((x - 0.01) / 0.14) * 0.7) * 10) / 10, 0.5, 1.2);   // $500K-$1.2M, never above $1.5M
    to.money = +(to.money - fine).toFixed(1); to.finesRound = +((to.finesRound || 0) + fine).toFixed(1);
    feed(G, `STEWARDS: ${to.name} fined ${fine < 1 ? `$${Math.round(fine * 1000)}K` : `$${fine}M`}. ${dO.name} held up ${dC.name} on his ${where} (cost him ${x.toFixed(2)} s).`, 'dnf');
    R.events.push({ k: 'fine', who: dO.name, team: to.name, vs: dC.name, amt: fine });
  }
}
// stewards: 3 places for every impeding offence, applied to the final grid
function applyImpeding(G) {
  const R = G.race;
  const ord = R.cars.slice().sort((a, b) => a.grid - b.grid), key = new Map();
  for (const c of ord) {
    key.set(c.id, c.grid + (c.qImp || 0) + (c.qImp ? 0.5 : 0));
    if (c.qImp) feed(G, `STEWARDS: ${qName(G, c)} gets a ${c.qImp}-place grid penalty for impeding ${[...new Set(c.qImpBy || [])].join(' and ')}.`, 'dnf');
  }
  ord.sort((a, b) => key.get(a.id) - key.get(b.id)).forEach((c, i) => { c.grid = i + 1; });
  for (const c of R.cars) { c.impPen = c.qImp || 0; c.qImp = 0; c.qImpBy = []; }
}
function qLap(G, c) {
  const R = G.race, Q = R.Q, q = c.qs, d = getDriver(G, c), w = Q.w;
  let t = R.track.base - 2.8 + (is26(G) ? 1.0 : 0) + carPerf(G, c) + dfLoss(R.track, c.df) + MORALE_FX[d.morale || 'med'].pace + (isHome(getTeam(G, c), d, R.track.gp) ? -0.2 : 0) + (96 - (d.pace + d.quali) / 2) * 0.045 + (90 - d.brake) * R.track.pw * 0.02 + TYRES[q.tyre].pace + wetLoss(q.tyre, w) * (1.25 - d.wet / 200) + w * 3;
  t += compLoss(G, c);                                            // worn engine or gearbox, engine mode
  t += 0.9 * (1 - qProgress(Q, R));                               // the track gets faster as rubber goes down
  t += gauss() * 0.16;
  t += q.mode === 'send' ? -0.2 : 0.15;
  const tr = qTraffic(G, c, q.e, t);                            // tow, dirty air, traffic, impeding
  t += tr.dt; q.tnote = tr.notes.length ? tr.notes.join(' · ') : 'Clear lap, nobody around.';
  if (tr.notes.length && getTeam(G, c).owner !== null && Math.abs(tr.dt) > 0.05) feed(G, `${qName(G, c)}: ${tr.notes[0]}.`, 'team', null, c.ti);
  t += wearLoss(q.wear || 0);                                   // a used tyre is slower
  let del = false, mis = false;
  if (Math.random() < ((q.mode === 'send' ? 0.13 : 0.04) + w * 0.08) * (1 + (88 - d.cons) * 0.04)) {
    if (q.mode === 'send' && Math.random() < 0.5) del = true;
    else { mis = true; t += rnd(0.6, 2.4); }
  }
  return { t, del, mis };
}
// race engineers on the qualifying radio: position, margin to the drop zone, what's needed. Team only.
const nextSeg = (R, k) => (R.qseg[k + 1] ? R.qseg[k + 1].n : '');
function qEngineer(G, lapCar) {
  const R = G.race, Q = R.Q, seg = R.qseg[Q.seg], ord = qOrder(R), keep = seg.keep;
  ord.forEach((c, i) => {
    if (getTeam(G, c).owner === null || c.qs.best == null) return;
    const d = getDriver(G, c), pos = i + 1, nxt = nextSeg(R, Q.seg);
    let msg, state;
    if (keep) {
      if (pos <= keep) {
        const first = ord[keep];                                     // first car in the drop zone
        state = 'safe';
        msg = first && first.qs.best != null ? `P${pos}, ${(first.qs.best - c.qs.best).toFixed(3)} clear of the drop zone.` : `P${pos}, safe for now.`;
      } else {
        const last = ord[keep - 1];
        state = 'out';
        msg = `P${pos}, in the drop zone. You need ${(c.qs.best - last.qs.best + 0.001).toFixed(3)} to get into ${nxt}.`;
      }
    } else { state = pos === 1 ? 'pole' : 'p'; msg = pos === 1 ? 'PROVISIONAL POLE! Mega lap.' : `P${pos}, ${(c.qs.best - ord[0].qs.best).toFixed(3)} off pole.`; }
    const was = c.qs.radioState;
    c.qs.radioState = state;
    if (c === lapCar) feed(G, `🎧 Engineer to ${d.code}: ${msg}`, 'team', null, c.ti);   // after his own lap
    else if (was === 'safe' && state === 'out') feed(G, `🎧 Engineer to ${d.code}: Bad news, you've been knocked into the drop zone. ${msg}`, 'team', null, c.ti);
    else if (was === 'pole' && state === 'p') feed(G, `🎧 Engineer to ${d.code}: We've lost pole. ${msg}`, 'team', null, c.ti);
  });
}
function qName(G, c) { const d = getDriver(G, c), t = getTeam(G, c); return `${d.code} (${t.short})`; }
function advanceQuali(G, dt) {
  const R = G.race, Q = R.Q;
  if (!Q) return;
  if (Q.done) { if (G.phase === 'quali') { G.phase = 'prerace'; G.ready = {}; } return; }                    // never stay stuck behind the flag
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
  qEngineer(G, c);
  if (pos === 1 && prev !== c) feed(G, `${qName(G, c)} goes P1 with ${fmtLap(lt.t)}!`, Q.seg === 2 ? 'sc' : 'fl');
  else if (human && lt.mis) feed(G, `${qName(G, c)}: mistake on the lap, ${fmtLap(lt.t)}.`, 'pit');
}
function endQSeg(G) {
  const R = G.race, Q = R.Q, seg = R.qseg[Q.seg];
  const order = qOrder(R);
  Q.results.push({ n: seg.n, order: order.map((c) => ({ id: c.id, best: c.qs.best })) });
  // end of the session: each player's engineer tells the driver how it went
  order.forEach((c, i) => {
    if (getTeam(G, c).owner === null) return;
    const d = getDriver(G, c), nxt = nextSeg(R, Q.seg);
    let msg;
    if (c.qs.best == null) msg = `No time set. That's P${i + 1}.`;
    else if (seg.keep && i >= seg.keep) msg = `That's it, P${i + 1}. We missed out on ${nxt} by ${(c.qs.best - order[seg.keep - 1].qs.best).toFixed(3)}. Sorry mate.`;
    else if (seg.keep) msg = `Through to ${nxt}, P${i + 1}${order[seg.keep] && order[seg.keep].qs.best != null ? `, ${(order[seg.keep].qs.best - c.qs.best).toFixed(3)} to spare` : ''}. Good job.`;
    else msg = i === 0 ? `POLE POSITION! ${R.kind === 'sprint' ? 'Sprint pole' : 'Pole'}, by ${order[1] && order[1].qs.best != null ? (order[1].qs.best - c.qs.best).toFixed(3) : '-'}. Get in there!` : `P${i + 1} on the grid, ${(c.qs.best - order[0].qs.best).toFixed(3)} off pole.${i < 3 ? ' Great job.' : ''}`;
    feed(G, `🎧 Engineer to ${d.code}: ${msg}`, 'team', null, c.ti);
  });
  if (seg.keep) {
    const out = order.slice(seg.keep);
    out.forEach((c, i) => { c.grid = seg.keep + i + 1; c.qpos = c.grid; c.q = c.qs.best; c.qElim = Q.seg + 1; c.qs.st = 'garage'; c.qs.leg = null; });
    feed(G, `${seg.n} is over. Knocked out: ${out.map((c) => getDriver(G, c).code).join(', ')}.`, 'sc');
    Q.active = order.slice(0, seg.keep).map((c) => c.id);
    Q.seg++;
    Q.segStart = Q.t; Q.flag = Q.t + R.qseg[Q.seg].len; Q.brk = 10;
    for (const c of order.slice(0, seg.keep)) resetQ(G, c, false);
    feed(G, `${R.qseg[Q.seg].n} starts in a moment: ${R.qseg[Q.seg].keep ? `the slowest ${seg.keep - R.qseg[Q.seg].keep} are out after it` : 'the top 10 fight for pole'}.`);
  } else {
    order.forEach((c, i) => { c.grid = i + 1; c.q = c.qs.best; c.qpos = i + 1; });
    Q.done = true;
    const pole = order[0];
    feed(G, `${R.kind === 'sprint' ? 'SPRINT QUALIFYING' : 'POLE POSITION'}: ${getDriver(G, pole).name} (${getTeam(G, pole).name}) ${fmtLap(pole.qs.best)}!`, 'sc');
    if (R.kind === 'sprint') {                                   // reverse grid: the top 10 start in reverse order
      order.slice(0, 10).forEach((c, i) => { c.grid = 10 - i; });
      const p1 = R.cars.find((c) => c.grid === 1);
      feed(G, `REVERSE GRID! ${getDriver(G, p1).name} starts the sprint from pole, the fastest qualifier from 10th.`, 'sc');
    }
    applyImpeding(G);
    if (R.kind === 'gp') applyGridPenalties(G);
    const start = wetClass(R.W.w0);
    for (const c of R.cars) {
      c.tyre = start === 'D' ? (c.auto ? pick(R.kind === 'sprint' ? ['S', 'M', 'M'] : ['S', 'M', 'M', 'H']) : 'M') : start;
      if (start === 'D' && R.kind === 'gp') {                         // engineers plan the race: a soft-or-medium two-stop vs a medium-hard one-stop...
        const plan = planDry(G, { ...c, used: [], stops: 0, minStops: c.minStops ?? 1, wetUsed: false }, R.laps, 4);
        if (plan) { c.stintLen = plan.lens[0]; c.plan = plan.cs.map((x, i) => `${x}${plan.lens[i]}`).join('-'); if (c.auto) c.tyre = plan.cs[0]; else if (c.tyre !== plan.cs[0]) c.stintLen = null; }
      }
      if (start === 'D' && c.auto && ghostOn(G, getTeam(G, c))) ghostStart(G, c);
      c.mode = 'normal';
      const need = R.laps * 1.5;
      c.fuel = getTeam(G, c).owner && c.fuel != null ? c.fuel : +(need + (c.auto ? rnd(-1, 1.5) - R.laps * 0.04 : 0.5)).toFixed(1);   // kg
    }
    G.phase = 'prerace';
    G.ready = {};
  }
}
function qualiView(G) {
  const R = G.race, Q = R.Q, seg = (R.qseg || QSEG)[Q.seg], act = new Set(Q.active);
  const ord = qOrder(R), p1 = ord[0] && ord[0].qs.best;
  const others = R.cars.filter((c) => !act.has(c.id)).sort((a, b) => a.grid - b.grid);
  const cars = [...ord, ...others].map((c, i) => {
    const d = getDriver(G, c), q = c.qs, on = act.has(c.id);
    return {
      id: c.id, ti: c.ti, di: c.di, code: d.code, name: d.name, pos: on ? i + 1 : c.grid, active: on, elim: c.qElim, st: q.st, leg: q.leg,
      wear: +(q.wear || 0).toFixed(3), stay: !!q.stay, s: q.s, e: q.e, sec: q.leg === 'fly' ? q.sec : null, lsec: q.sec, bsec: q.bsec || [null, null, null], df: c.df, best: q.best, last: q.last, del: q.del, mis: q.mis, runs: q.runs, tyre: q.tyre, qmode: q.mode, auto: c.auto,
      gap: on && q.best != null && p1 != null && i > 0 ? `+${(q.best - p1).toFixed(3)}` : '', drop: on && seg.keep && i >= seg.keep,
      tnote: q.tnote || null, imp: c.qImp || 0, towing: !!q.towing,
    };
  });
  return {
    kind: 'quali', ti: R.ti, laps: R.laps, seg: Q.seg, segName: seg.n, keep: seg.keep, t: Q.t, flag: Q.flag, segStart: Q.segStart, len: seg.len,
    brk: Q.brk, speed: R.speed, paused: R.paused, qbsec: Q.bsec || [null, null, null], w: +Q.w.toFixed(2), forecast: R.W.forecast, cars,
    tow: Q.tow || {}, towMax: +towMax(R.track).toFixed(2),
  };
}

/* ---------------- board expectations: deliver or get sacked ---------------- */
// every team expects something different. Judged on the season's average, so one bad race won't end you, but a run of them will.
const TOP_TEAMS = ['MCL', 'MER', 'RBR', 'FER'], MID_TEAMS = ['WIL', 'RB', 'AMR', 'ALP'];
const tierOf = (t) => (TOP_TEAMS.includes(t.short) ? 'top' : MID_TEAMS.includes(t.short) ? 'mid' : 'back');
const EXPECT = {
  top: { ppr: 18, txt: 'Fight for wins: a couple of victories and regular podiums' },
  mid: { ppr: 5, txt: 'Score points consistently: top-10 finishes most weekends' },
  back: { ppr: 1.5, txt: 'Get off the bottom: points finishes when the chance comes' },
};
const expectOf = (t) => EXPECT[t.custom ? 'back' : tierOf(t)];
function boardReview(G, rows) {
  for (const t of G.teams) {
    if (!t.owner || ghostOn(G, t)) continue;                      // a stand-in can't get your friend sacked
    if (t.board == null) t.board = 70;
    // judged against the car: the team expects you to finish where its car ranks (car 3rd fastest → around P5-P6), plus its tier's points target
    const ex = expectOf(t), mine = rows.filter((r) => r.ti === t.i), pts = mine.reduce((a, r) => a + r.pts, 0);
    const rank = [...G.teams].sort((a, b) => b.aero + b.power - (a.aero + a.power)).findIndex((x) => x === t) + 1;
    const avg = mine.reduce((a, r) => a + (r.dnf ? 20 : r.pos), 0) / Math.max(1, mine.length), best = Math.min(...mine.filter((r) => !r.dnf).map((r) => r.pos), 99);
    let delta = clamp((2 * rank - 0.5 - avg) * 1.1, -7, 6) + clamp(((pts - ex.ppr) / ex.ppr) * 2, -3, 3) + (best === 1 ? 3 : 0);
    if (tierOf(t) === 'top' && !t.custom && best > 10) delta -= 3;      // a top car outside the points is a disaster
    t.board = Math.round(clamp(t.board + delta, 0, 100));
    t.boardLog = [...(t.boardLog || []), Math.round(delta)].slice(-8);
    if (t.board <= 25 && t.board > 0 && !t.boardWarned) { t.boardWarned = true; G.news = [{ r: G.round + 1, gp: TRACKS[G.calendar[G.round]].gp, tag: 'BOARD', title: `${t.name}'s board is losing patience`, body: `Expectation: ${ex.txt.toLowerCase()}. Results need to improve, fast.`, at: Date.now() }, ...(G.news || [])].slice(0, 80); }
    if (t.board > 40) t.boardWarned = false;
    if (t.custom) t.board = Math.max(t.board, 10);                     // it's your own team: nobody can sack you, the investors just grumble
    else if (t.board <= 0 && G.round >= 4) sackPlayer(G, t);
  }
}
function sackPlayer(G, t) {
  const ids = [...(t.owners || [])];
  const nxt = G.teams.filter((x) => !x.owner && !(x.owners || []).length && x !== t).sort((a, b) => (a.aero + a.power) - (b.aero + b.power))[0];
  for (const id of ids) { const p = G.players.find((x) => x.id === id); if (p && nxt) p.team = nxt.i; }
  if (nxt) { nxt.owners = ids; nxt.owner = ids[0] || null; nxt.board = 60; }
  t.owners = []; t.owner = null; t.board = null;
  G.news = [{ r: G.round + 1, gp: TRACKS[G.calendar[G.round]].gp, tag: 'SACKED', title: `SACKED: ${t.name} let their team principal go`, body: nxt ? `The results weren't good enough. ${nxt.name} has offered a lifeline: you run them from now on.` : 'The results weren\'t good enough.', at: Date.now() }, ...(G.news || [])].slice(0, 80);
  feed(G, `🚪 SACKED by ${t.name}! ${nxt ? `You now run ${nxt.name}.` : ''}`, 'dnf');
}

/* ---------------- ADUO: catch-up help for every car slower than the fastest one ---------------- */
// Two windows: the 4 races after the British GP, and the last 7 races (round 20 on in a 26-race season). When a window opens every engine is measured against the
// best one (power only, not the whole car) and gets back half of what it is missing (up to 3 points). It can never end up with more power than the best engine,
// and on no track can it make a car quicker than the fastest car (aduoAt). The help is set when the window opens, so buying parts during it never costs you any of it.
// In the last window the 3 slowest cars (and own-engine teams well down on power) also get cheaper, stronger power parts and a
// bigger budget cap next season.
const ADUO_MAX = 6, ADUO_MIN = 0.5, ADUO_SHARE = 0.5;
function aduoWindows(G) {
  const n = (G.calendar || []).length, w = [];
  if (n < 8) return w;
  const ord = G.calendar.map((i) => TRACKS[i].ord || 0), inOrder = n >= 20 && ord.every((o, k) => !k || o > ord[k - 1]);
  const last = n - (n >= 20 ? 7 : 6);
  const b = inOrder ? ord.findIndex((o) => o > 11) : Math.round(n * 0.42), len = Math.min(4, last - b - 1);          // after Britain in a real calendar, the same point of the season in any other
  if (len >= 2) w.push({ w: 1, from: b, to: b + len - 1 });
  w.push({ w: 2, from: last, to: n - 1 });
  return w;
}
const carPts = (t) => (t.aero + t.power) / 2;
function aduoGaps(G) {                                                   // what each team would get if a window opened now
  // the engine against the best engine, and half of what's missing: a car that is only short of aero gets nothing for its engine, and nobody ends up with more power than the best one
  const top = Math.max(...G.teams.map((t) => t.power)), car = Math.max(...G.teams.map(carPts));
  return G.teams.map((t) => { const gap = +(top - t.power).toFixed(1); return { i: t.i, gap, car: +(car - carPts(t)).toFixed(1), b: gap < ADUO_MIN ? 0 : +(Math.min(ADUO_MAX, gap) * ADUO_SHARE).toFixed(1) }; });
}
// help with parts goes by where the car ranks today: nothing for the fastest, a bit for the 2nd, more for the 3rd, more again for the 4th, the most from 5th down
const ADUO_RANK = { small: [0, 0.1, 0.2, 0.3, 0.4], big: [0, 0.2, 0.3, 0.5, 0.6], off: [0, 0.1, 0.15, 0.2, 0.25] };
const aduoRank = (G, t) => { const own = carPts(t); return G.teams.filter((x) => carPts(x) > own + 0.001).length; };          // 0: the fastest car
const aduoStep = (G, t) => Math.min(4, aduoRank(G, t));
const aduoPrices = (G) => G.teams.forEach((t) => { t.cheap = ADUO_RANK.off[aduoStep(G, t)]; });
function aduoCheck(G) {
  const cur = aduoWindows(G).find((x) => G.round >= x.from && G.round <= x.to);
  if (!cur) {
    G.teams.forEach((t) => { t.cheap = 0; });
    if (G.aduo) { G.aduo = null; if (G.round < G.calendar.length) feed(G, '📐 The ADUO window is closed: the extra engine power is gone.', 'sc'); }
    return;
  }
  if (G.aduo && G.aduo.s === G.season && G.aduo.w === cur.w) { aduoPrices(G); return; }
  const g = aduoGaps(G), by = g.slice().sort((a, b) => a.gap - b.gap), fast = G.teams[by[0].i], races = cur.to - G.round + 1;
  G.aduo = { s: G.season, w: cur.w, from: cur.from, to: cur.to, fast: fast.i, g };
  aduoPrices(G);
  const list = by.filter((x) => x.b > 0).map((x) => `${G.teams[x.i].name} +${x.b.toFixed(1)}`).join(', ');
  let extra = '';
  if (cur.w === 2 && G.aduoSeason !== G.season) {
    G.aduoSeason = G.season;
    const slow = g.slice().sort((a, b) => a.car - b.car).slice(-3).reverse().map((x) => G.teams[x.i]), bestPow = Math.max(...G.teams.map((t) => t.power));
    const help = [...slow, ...G.teams.filter((t) => t.ownEngine && bestPow - t.power >= 3 && !slow.includes(t))];
    G.capBoost = {};
    help.forEach((t, k) => { t.aduo = true; G.capBoost[t.i] = k < 3 ? [0.2, 0.15, 0.1][k] : 0.2; });
    extra = ` ${help.map((t) => t.name).join(', ')} also get power parts 40% cheaper and 25% stronger, and a bigger budget cap next season.`;
  }
  G.news = [{ r: G.round + 1, gp: TRACKS[G.calendar[G.round]].gp, tag: 'ADUO', title: `ADUO opens for ${races} races: extra power for every engine weaker than the ${fast.name} one`,
    body: `Each engine gets back half of what it is missing to the best one (up to +${ADUO_MAX * ADUO_SHARE}), so nobody ends up with more power than the best engine. Upgrades ordered in these races get help by where the car ranks that day: nothing for the fastest, a little for the 2nd (10% off), more for the 3rd (15%) and the 4th (20%), and the most from 5th down (25% off, and up to +0.6 extra from a part). ${list || 'Nobody is far enough behind to need it'}.${extra}`, at: Date.now() }, ...(G.news || [])].slice(0, 80);
  feed(G, `📐 ADUO is open for ${races} races: ${by.filter((x) => x.b > 0).map((x) => `${G.teams[x.i].short} +${x.b.toFixed(1)}`).join(' · ') || 'nobody needs it'}.`, 'sc');
}
// the extra power a team really has on this track: never enough to be quicker there than the quickest car without help
function aduoAt(G, track) {
  if (!G.aduo || G.aduo.s !== G.season || G.round < G.aduo.from || G.round > G.aduo.to) return null;
  const pw = track.pw, mix = (t) => (1 - pw) * t.aero + pw * t.power, top = Math.max(...G.teams.map(mix));
  return G.aduo.g.map((x) => +Math.max(0, Math.min(x.b, (top - mix(G.teams[x.i])) / pw)).toFixed(2));
}

// aero and power parts bought while a window is open are worth more, by the car's rank when they are ordered (ADUO_RANK). Never
// enough to go past the fastest car.
function aduoPart(G, t, k) {
  const fx = UPGRADES[k].fx, a = G.aduo;
  if (!(fx.aero || fx.power) || !a || a.s !== G.season || G.round < a.from || G.round > a.to) return 0;
  return ADUO_RANK[(fx.aero || fx.power) > 2 ? 'big' : 'small'][aduoStep(G, t)];
}
const aduoRoom = (G, t) => Math.max(0, 2 * (Math.max(...G.teams.map(carPts)) - carPts(t)));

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
  return (95 - ((1 - pw) * t.aero + pw * (t.power + compPower(G, car) + ((G.race.aduo && G.race.aduo[t.i]) || 0)))) * 0.11;
}
const driverPace = (G, car) => (96 - getDriver(G, car).pace) * 0.045;
function wearRate(G, car, c, mode) {
  const R = G.race, d = getDriver(G, car);
  const w = wetness(R.W, Math.max(1, car.lap + 1));
  let r = tyreRate(R.track, c) * (1.12 - d.tyre * 0.0014) * ({ low: 1.06, med: 1, high: 0.94 }[car.df || 'med']);
  if (c === 'I') r *= 1 + 3 * Math.max(0, 0.25 - w) / 0.25;            // inters on a drying track overheat and get eaten
  if (c === 'W') r *= 1 + 2.5 * Math.max(0, 0.55 - w) / 0.55;
  if (TYRES[c].slick && w > 0.15) r *= 0.55;                          // slicks in the wet: no grip, but they hardly wear
  r *= 1 - 0.06 * ((getTeam(G, car).on || {}).suspension || 0) - 0.04 * ((getTeam(G, car).staff || {}).engineer || 0);
  if (car.order === 'attack') r *= 1.25;
  return r * MODES[mode || car.mode].wear * (R.wearScale || 1) * rule(G, 'wear', 1) * tempWear(R, car.lap || 0);
}

function startRace(G) {
  if (G.race && G.celebNow && G.race.kind !== 'sprint') { G.race.celeb = G.celebNow; }
  const R = G.race;
  G.phase = 'race';
  G.ready = {};
  R.lights = 5.2;                                                       // five red lights, then lights out (counted down in real time by the host)
  try { titleDecider(G); if (R.celeb) comm(G, 'celeb', { a: R.celeb.who, t: G.teams[R.celeb.ti].name }, 1, 'force'); } catch (e) { /* never block a start */ }
  for (const c of R.cars) {
    c.cross[0] = c.pitlane ? R.cars.length * 0.28 + 4 : (c.grid - 1) * 0.28;     // pit lane starters wait for the field to pass
    c.used = [c.tyre];
    c.stintLog = [{ c: c.tyre, from: 0 }];
    if (is26(G)) { c.soc = 70; c.ers = c.ers || 'bal'; if (c.otArm == null) c.otArm = true; }
    if (c.fuel == null) c.fuel = R.laps * 1.5 + 0.5;
    c.fuelLeft = c.fuel;
    if (!TYRES[c.tyre].slick) c.wetUsed = true;
  }
  R.goMsg = `Lights out and away we go in the ${R.track.gp}${R.kind === 'sprint' ? ' SPRINT' : ''}!`;   // posted when the lights go out
  const ord = R.cars.slice().sort((a, b) => a.grid - b.grid);
  for (const c of ord) computeLap(G, c, 1);
}

function leaderLap(R) { return Math.max(0, ...R.cars.filter((c) => c.status !== 'dnf').map((c) => c.lap)); }
const scActive = (R) => !!R.sc;                                     // deployed (announced or already on track)
const scLap = (R, L) => !!R.sc && L >= R.sc.from;                    // laps run behind the safety car itself
// the moment a safety car or VSC is called: no more overtaking. Passes already worked out for after that moment are
// cancelled and everyone reaches the line in the order they were in when the flag came out.
function freezeOrder(G, tI) {
  const R = G.race, run = R.cars.filter((c) => c.status === 'run' && !c.dnf);
  const prog = new Map(run.map((c) => [c.id, carProg(R, c, tI)]));
  R.fx = (R.fx || []).filter((f) => !((f.k === 'pass' || f.k === 'divebomb') && f.t > tI));
  R.pendingFeed = (R.pendingFeed || []).filter((f) => !(f.at > tI && /overtakes|passes|DIVEBOMB|lunges|sweeps past|goes past|undercut|overcut/i.test(f.txt)));
  const order = run.slice().sort((a, b) => prog.get(b.id) - prog.get(a.id));
  for (let i = 1; i < order.length; i++) {
    const a = order[i - 1], c = order[i], L = Math.floor(prog.get(c.id));
    if (Math.floor(prog.get(a.id)) !== L || c.pitAt === L + 1 || a.pitAt === L + 1) continue;
    const ea = a.cross[L + 1], ec = c.cross[L + 1];
    if (isFinite(ea) && isFinite(ec) && ec < ea + 0.3) { const ne = ea + 0.3 + rnd(0, 0.2), dl = ne - ec; c.cross[L + 1] = ne; if (c.sec[L + 1]) c.sec[L + 1][2] = +(c.sec[L + 1][2] + dl).toFixed(3); if (c.pure[L + 1] && !c.pitArr[L + 1]) c.pure[L + 1] += dl; }
  }
}
function deploySC(G, reason) {
  const R = G.race, lead = leaderLap(R), from = lead + 2;              // incident on lap N: the safety car picks up the leader on lap N+1
  R.sc = { from, until: from + (Math.random() < 0.5 ? 2 : 3), at: R.t };  // 3-4 laps behind it while the debris is cleared
  comm(G, 'scout', {}, R.t + 2, true);
  R.neutral = (R.neutral || 0) + 1;
  freezeOrder(G, R.t);
  feed(G, `SAFETY CAR DEPLOYED${reason ? `: ${reason}` : ''}. No overtaking. The safety car will pick up the leader on lap ${from}.`, 'sc');
  R.events.push({ k: 'sc' });
}
function deployVSC(G, reason, laps = 2) {
  const R = G.race;
  R.vsc = { until: leaderLap(R) + laps };
  vscRescale(R, R.t + aheadT(R), 1.3);                                  // everyone slows down at the same moment, wherever they are on the lap
  R.neutral = (R.neutral || 0) + 1;
  freezeOrder(G, R.t);
  feed(G, `VIRTUAL SAFETY CAR${reason ? `: ${reason}` : ''}. Everyone slows to a set delta, no overtaking. Pit stops are cheaper.`, 'sc');
  R.events.push({ k: 'vsc' });
}
const vscActive = (R) => !!R.vsc;
// VSC delta: stretch (or, when it ends, shrink back) the rest of every car's current lap from time T, so the gaps stay as they were
// how far through lap L a car is at time t, honouring a mid-lap change of pace (VSC on/off, yellow flags)
function lapF(c, L, t) {
  const s = c.cross[L - 1], e = c.cross[L], b = c.bk && c.bk.L === L ? c.bk : null;
  if (!b) return (t - s) / Math.max(1, e - s);
  return t <= b.T ? b.f * (t - s) / Math.max(0.01, b.T - s) : b.f + (1 - b.f) * (t - b.T) / Math.max(0.01, e - b.T);
}
// change the end of the lap a car is on, from time T on, without moving the car: it simply carries on at the new pace
function retime(c, T, newE) {
  const L = c.lap + 1, e = c.cross[L];
  if (!isFinite(e) || e <= T || !(c.cross[L - 1] <= T)) return false;
  const f = clamp(lapF(c, L, T), 0, 0.999), dl = newE - e;
  c.cross[L] = newE;
  if (c.sec[L]) c.sec[L][2] = +(c.sec[L][2] + dl).toFixed(3);
  if (c.pure[L] && !c.pitArr[L]) c.pure[L] += dl;                    // a car on its in-lap keeps its pace to the pit entry; the pit lane absorbs it
  if (!c.pitArr[L]) c.bk = { L, T, f };
  return true;
}
// pace changes are scheduled ~0.8 real seconds ahead, so friends' screens get them before they happen (no hop back)
const aheadT = (R) => SIM_RATE * speedOf(R.speed || 1) * 0.8;
function vscRescale(R, T, f) {
  for (const c of R.cars) {
    if (c.status !== 'run' || c.dnf) continue;
    const L = c.lap + 1, e = c.cross[L];
    if (!(c.cross[L - 1] <= T) || !isFinite(e) || e <= T) continue;
    if (f > 1 && c.vscL === L) continue;                                // this lap is already a VSC lap
    if (f < 1 && c.vscL !== L) continue;                                // only VSC laps speed back up
    const pl = c.pitArr[L] && c.pitInfo ? c.pitInfo.loss : 0;             // the pit stop itself isn't slowed by the VSC
    const drive = e - T - pl;
    if (pl && drive <= 0.5) { c.vscL = f > 1 ? L : null; continue; }   // already in the pit lane: the lane runs at its own limit
    if (retime(c, T, T + Math.max(0, drive) * f + pl)) c.vscL = f > 1 ? L : null;
  }
}
// debris from contact: a yellow, a double yellow, or a VSC to clear it
function debris(G, who, L, heavy, at) {
  const R = G.race;
  (R.flags = R.flags || []).push({ at: Math.max(at, R.t) + 0.5, who, heavy, L });
}
// flags fall when their moment comes: a yellow costs every running car the same small amount (gaps stay put), a VSC slows everyone at once
function flagsDue(G) {
  const R = G.race;
  if (!R.flags || !R.flags.length) return;
  R.flags.sort((a, b) => a.at - b.at);
  while (R.flags.length && R.flags[0].at <= R.t) {
    const x = R.flags.shift();
    if (R.sc || R.vsc || leaderLap(R) >= R.laps - 1 || leaderLap(R) < 1) continue;
    const r = Math.random(), sector = 1 + Math.floor(Math.random() * 3);
    if (x.heavy && r < 0.4) { deployVSC(G, `debris from the ${x.who} contact`, 1 + (Math.random() < 0.5 ? 1 : 0)); continue; }
    const dbl = x.heavy || r < 0.35, loss = dbl ? rnd(0.45, 0.7) : rnd(0.15, 0.3);
    for (const c of R.cars) if (c.status === 'run' && !c.dnf) retime(c, R.t + aheadT(R), c.cross[c.lap + 1] + loss);
    feed(G, `${dbl ? '🟡🟡 DOUBLE YELLOW' : '🟡 YELLOW FLAG'} in sector ${sector}: debris from the ${x.who} contact. ${dbl ? 'Slow right down, no overtaking there.' : 'Drivers lift in that sector.'}`, 'sc');
  }
}

// where on the lap the corners are (from the track outline): crashes and contact happen in corners, not on straights
const CORNERS = {};
function cornerAt(track) {
  if (!CORNERS[track.name]) {
    const X = track.x || [], Y = track.y || [], n = X.length, list = [];
    if (n > 10) {
      const mx = Math.max(...X), my = Math.max(...Y), cum = [0];
      for (let i = 1; i <= n; i++) cum.push(cum[i - 1] + Math.hypot((X[i % n] - X[i - 1]) / mx * mx, (Y[i % n] - Y[i - 1]) / my * my));
      const head = X.map((x, i) => Math.atan2(Y[(i + 1) % n] - Y[i], X[(i + 1) % n] - x));
      for (let i = 0; i < n; i++) {
        let d = head[(i + 3) % n] - head[(i - 3 + n) % n]; while (d > Math.PI) d -= 2 * Math.PI; while (d < -Math.PI) d += 2 * Math.PI;
        const f = cum[i] / cum[n];
        if (Math.abs(d) > 0.32 && f > 0.04 && f < 0.97) list.push(f);
      }
    }
    CORNERS[track.name] = list.length ? list : [0.25, 0.5, 0.75];
  }
  return pick(CORNERS[track.name]);
}

/* ---------------- 2026 regulations mode ----------------
   No DRS. Active aero: every car runs low-drag "X-mode" on the straights, so the field is quicker on the straights but
   nobody gets a free pass from it. Instead, overtake mode: within 1 s of the car ahead at the line, a car can deploy
   extra battery energy for the next lap. The battery (0-100%) is the game: harvest under braking (stop-start tracks give
   back more), then deploy. Run it flat and you're "clipping": the electric boost cuts out on the straights.
   New power units for everyone, so the engine suppliers start in a different order. */
const is26 = (G) => !!(G && G.settings && G.settings.regs === '2026');
const PU_OF = { MCL: 'Mercedes', MER: 'Mercedes', WIL: 'Mercedes', ALP: 'Mercedes', FER: 'Ferrari', HAA: 'Ferrari', CAD: 'Ferrari', RBR: 'Red Bull Ford', RB: 'Red Bull Ford', AMR: 'Honda', AUD: 'Audi' };
const PU26 = { Mercedes: { power: 2.5, rel: 0 }, Ferrari: { power: 1, rel: -1 }, 'Red Bull Ford': { power: -1, rel: -4 }, Honda: { power: -2, rel: -3 }, Audi: { power: -3, rel: -5 } };
// The power unit, 2026 style: a 4 MJ battery and a 350 kW MGU-K. Energy is won back under braking (up to ~8.5 MJ a
// lap on stop-start tracks, less on fast ones) and spent on the straights. Full deployment empties the battery in about
// 11 seconds, so on a long straight it runs dry ("clipping") unless you manage it. By the rules the electric power also
// fades away towards the end of long straights at very high speed; overtake mode keeps full power for longer.
const ES_CAP = 4.0;                                                    // MJ of usable battery
const ERS = { harvest: { name: 'Harvest', sub: 'RECHARGE', kw: 70 }, bal: { name: 'Balanced', sub: 'MEDIUM', kw: 190 }, deploy: { name: 'Deploy', sub: 'HOTLAP', kw: 350 } };
const OT_MIN = 20, E_REF = 7.0, S_PER_MJ = 0.14;                        // lap time: 0.14 s for every MJ actually deployed
const harvestMJ = (track) => +(5.4 + 3.1 * (1 - track.pw)).toFixed(2);  // stop-start tracks give back the most under braking
const EPROF = {};
function energyProfile26(track) {
  if (EPROF[track.name]) return EPROF[track.name];
  const X = track.x || [], Y = track.y || [], n = X.length, B = 240;
  const kind = new Uint8Array(B), runPos = new Float32Array(B), runLen = new Float32Array(B);
  if (n < 10) { kind.fill(1); return (EPROF[track.name] = { B, kind, runPos, runLen, brakeN: 1 }); }
  const cum = [0]; for (let i = 1; i <= n; i++) cum.push(cum[i - 1] + Math.hypot(X[i % n] - X[i - 1], Y[i % n] - Y[i - 1]));
  const len = cum[n], head = X.map((x, i) => Math.atan2(Y[(i + 1) % n] - Y[i], X[(i + 1) % n] - x));
  const turn = head.map((h, i) => { let d = head[(i + 3) % n] - head[(i - 3 + n) % n]; while (d > Math.PI) d -= 2 * Math.PI; while (d < -Math.PI) d += 2 * Math.PI; return Math.abs(d); });
  const tAt = (f) => { const d = (((f % 1) + 1) % 1) * len; let lo = 0, hi = n - 1; while (lo < hi) { const m = (lo + hi + 1) >> 1; if (cum[m] <= d) lo = m; else hi = m - 1; } return turn[lo]; };
  for (let b = 0; b < B; b++) {
    const f = (b + 0.5) / B, here = tAt(f);
    let brake = false; for (let k = 1; k <= 6; k++) if (tAt(f + k * 0.004) > 0.3) { brake = true; break; }
    kind[b] = brake && here < 0.3 ? 2 : here < 0.1 ? 1 : 3;            // 1 straight · 2 braking zone · 3 corner
  }
  for (let b = 0; b < B; b++) if (kind[b] === 1 && kind[(b - 1 + B) % B] !== 1) {   // each straight: how far along it we are
    let L = 0; while (L < B && kind[(b + L) % B] === 1) L++;
    for (let k = 0; k < L; k++) { runPos[(b + k) % B] = k / Math.max(1, L - 1); runLen[(b + k) % B] = L / B; }
  }
  return (EPROF[track.name] = { B, kind, runPos, runLen, brakeN: Math.max(1, kind.reduce((a, k) => a + (k === 2), 0)) });
}
// play out one lap of the battery: s0 (% at the line), mode, overtake mode, lap time; sw = {b, m} switches mode mid-lap
function lapEnergy(track, s0, mode, ot, T, sw, keep) {
  const P = energyProfile26(track), dt = Math.max(30, T || 90) / P.B, H = harvestMJ(track), hBin = H / P.brakeN;
  let soc = (clamp(s0, 0, 100) / 100) * ES_CAP, delivered = 0, clipped = 0, wasted = 0, harvested = 0;
  const trace = keep ? new Float32Array(P.B) : null, kw = keep ? new Int16Array(P.B) : null, st = keep ? new Uint8Array(P.B) : null;   // st: 1 deploy 2 harvest 3 clip 4 superclip 5 overtake 0 idle
  for (let b = 0; b < P.B; b++) {
    const m = sw && sw.b2 != null && b >= sw.b2 ? sw.m2 : sw && b >= sw.b ? sw.m : mode, k = P.kind[b], E = ERS[m] || ERS.bal;
    let dem = 0, gain = 0, state = 0;
    if (k === 2) { gain = hBin; state = 2; }
    else {
      let pw = E.kw * (k === 3 ? 0.45 : 1);
      if (k === 1 && P.runLen[b] > 0.06) {                              // long straight: the electric power fades at top speed
        const fade0 = ot ? 0.8 : 0.55;
        if (P.runPos[b] > fade0) pw *= Math.max(0, 1 - (P.runPos[b] - fade0) / (1 - fade0));
      }
      if (ot && k === 1) pw = Math.max(pw, 350 * (P.runPos[b] > 0.8 ? Math.max(0, 1 - (P.runPos[b] - 0.8) / 0.2) : 1));
      if (m === 'harvest' && k === 1 && P.runPos[b] > 0.7) { gain = 0.15 * dt; pw = 0; state = 4; }   // super-clipping: harvesting at the end of the straight
      dem = (pw * dt) / 1000;
      if (dem > 0) state = ot && k === 1 ? 5 : 1;
    }
    soc += gain; harvested += gain;
    if (soc > ES_CAP) { wasted += soc - ES_CAP; soc = ES_CAP; }
    const got = Math.min(dem, soc); soc -= got; delivered += got;
    if (got < dem - 1e-6) { clipped += dem - got; state = 3; }
    if (keep) { trace[b] = (soc / ES_CAP) * 100; kw[b] = state === 2 ? -Math.round(Math.min(350, (gain * 1000) / dt)) : state === 4 ? -150 : Math.round((got * 1000) / dt); st[b] = state; }
  }
  return { socEnd: +((soc / ES_CAP) * 100).toFixed(1), delivered: +delivered.toFixed(3), clipped: +clipped.toFixed(3), wasted: +wasted.toFixed(3), harvested: +harvested.toFixed(3), trace, kw, st };
}
function ers26(G, car, L, gapAhead, sc, vsc, pit, raw0) {
  const R = G.race, d = getDriver(G, car), team = getTeam(G, car), start = car.cross[L - 1];
  if (car.soc == null) car.soc = 70;
  if (sc || vsc) { const s0 = car.soc; car.ot = false; car.otAvail = false; car.clip = false; car.soc = clamp(car.soc + 45, 0, 100); car.en = { L, s0: +s0.toFixed(1), m: 'sc', ot: false, T: raw0, sc: 1 }; return 0; }
  car.otAvail = L >= 2 && !pit && gapAhead < 1.0;
  const wantOT = car.otAvail && car.otArm !== false && car.soc >= OT_MIN, mode = ERS[car.ers] ? car.ers : 'bal', s0 = car.soc;
  const r = lapEnergy(R.track, s0, mode, wantOT, raw0);
  car.soc = r.socEnd;
  car.clip = r.clipped > 0.25;
  car.en = { L, s0: +s0.toFixed(1), m: mode, ot: wantOT, T: +raw0.toFixed(2), del: r.delivered, hv: r.harvested, clip: r.clipped };
  if (car.clip && !car.clipMsg && team.owner) { car.clipMsg = true; feed(G, `📻 ${d.code}: I'm clipping on the straights, no battery!`, 'radio', start + raw0 * 0.4); }
  if (!car.clip) car.clipMsg = false;
  car.ot = wantOT;
  if (wantOT) { (R.fx || (R.fx = [])).push({ k: 'ot', id: car.id, t: start + raw0 * 0.15 }); car.otUsed = (car.otUsed || 0) + 1; }
  if (team.owner && car.soc < 12 && !car.lowBatMsg && mode !== 'harvest' && !car.ersAuto) { car.lowBatMsg = true; feed(G, `📻 Engineer to ${d.code}: battery's flat. Recharge mode for a lap.`, 'radio', start + raw0 * 0.6); }
  if (car.soc > 40) car.lowBatMsg = false;
  return -S_PER_MJ * (r.delivered - E_REF) + (r.clipped > 0.25 ? 0.12 : 0);
}
// switching mode mid-lap takes effect straight away: replay the rest of the lap with the new mode and move the finish
function ersSwitch(G, car, mode, nowT) {
  const R = G.race, L = car.lap + 1, en = car.en;
  if (!is26(G) || !en || en.L !== L || en.sc || !ERS[mode] || car.status !== 'run' || car.pitAt === L) { car.ers = mode; return; }
  const e = car.cross[L], s0t = car.cross[L - 1];
  if (!isFinite(e) || nowT >= e - 0.5) { car.ers = mode; return; }
  const P = energyProfile26(R.track), f = clamp((nowT - s0t) / (e - s0t), 0, 0.999), b = Math.floor(f * P.B);
  const cur = lapEnergy(R.track, en.s0, en.m, en.ot, en.T, en.sw);
  const nxt = lapEnergy(R.track, en.s0, en.sw && en.sw.b <= b ? en.sw.m : en.m, en.ot, en.T, { b, m: mode });
  const sameStart = en.sw && en.sw.b <= b ? { b: en.sw.b, m: en.sw.m } : null;
  // keep any earlier switch: lap = [start .. sw.b) old mode, [sw.b .. b) first switch, [b ..) new mode
  const nxt2 = sameStart ? lapEnergy(R.track, en.s0, en.m, en.ot, en.T, { b: sameStart.b, m: sameStart.m, b2: b, m2: mode }) : nxt;
  let dT = -S_PER_MJ * (nxt2.delivered - cur.delivered) + ((nxt2.clipped > 0.25 ? 0.12 : 0) - (cur.clipped > 0.25 ? 0.12 : 0));
  const A = aheadOf(R, car, L, s0t);
  if (A && isFinite(A.cross[L]) && e >= A.cross[L] && e + dT < A.cross[L] + 0.15) dT = Math.min(0, A.cross[L] + 0.15 - e);   // can't drive through the car ahead
  car.cross[L] = +(e + dT).toFixed(3);
  if (car.pure[L]) car.pure[L] += dT;
  if (car.sec[L]) car.sec[L][2] = +(car.sec[L][2] + dT).toFixed(3);
  car.en = { ...en, sw: sameStart ? { b: sameStart.b, m: sameStart.m, b2: b, m2: mode } : { b, m: mode }, del: nxt2.delivered, hv: nxt2.harvested, clip: nxt2.clipped };
  car.soc = nxt2.socEnd; car.clip = nxt2.clipped > 0.25;
  car.ers = mode;
  if (L === R.laps && isFinite(car.cross[L])) R.finishT = Math.min(R.finishT, car.cross[L]);
}
function aiErs(G, car, L) {                                           // AI / engineer energy management
  const R = G.race, soc = car.soc ?? 70, before = car.ers || 'bal', net = Math.round(lapEnergy(R.track, 50, 'bal', false, R.track.base).socEnd - 50);
  const A = aheadOf(R, car, L, car.cross[L - 1]), gapA = A ? car.cross[L - 1] - A.cross[L - 1] : 99;
  const B = R.cars.find((c) => c !== car && c.status === 'run' && c.lap === car.lap && c.cross[L - 1] > car.cross[L - 1] && c.cross[L - 1] - car.cross[L - 1] < 0.8);
  let why;
  if (soc < 22) { car.ers = 'harvest'; why = `battery at ${Math.round(soc)}%, recharge mode this lap`; }
  else if (gapA < 1.5 && soc > 40) { car.ers = 'deploy'; why = `full deployment, ${getDriver(G, A).code} is ${gapA.toFixed(1)} s ahead. Go get him`; }
  else if (B && soc > 40) { car.ers = 'deploy'; why = `deploy to defend, ${getDriver(G, B).code} is ${(B.cross[L - 1] - car.cross[L - 1]).toFixed(1)} s behind`; }
  else if (soc > 78) { car.ers = 'deploy'; why = `battery's full, use it: hotlap mode`; }
  else if (net < -4 && soc < 50) { car.ers = 'harvest'; why = `we're draining ${-net}% a lap here, harvest to top it up`; }
  else { car.ers = 'bal'; why = 'medium deployment, keep the battery level'; }
  car.otArm = true;
  const t = getTeam(G, car);
  if (t.owner && car.ersAuto && car.ers !== before) feed(G, `📻 Engineer to ${getDriver(G, car).code}: ${why}.`, 'team', car.cross[L - 1] + 1, t.i);
}
function apply26(G) {                                                 // new regs: new power units, aero reset closer together
  if (!is26(G) || G.applied26) return;
  G.applied26 = 1;
  const mean = G.teams.reduce((a, t) => a + t.aero, 0) / G.teams.length;
  for (const t of G.teams) {
    t.pu = t.engine ? (t.engine === 'Own' ? 'Own' : t.engine) : PU_OF[t.short] || 'Mercedes';
    const pu = PU26[t.pu] || (t.pu === 'Own' ? { power: -2, rel: -3 } : { power: 0, rel: 0 });
    t.aero = +(mean + (t.aero - mean) * 0.7).toFixed(1);
    t.power = +clamp(t.power + pu.power, 70, 99).toFixed(1);
    t.rel = +clamp(t.rel + pu.rel, 70, 99).toFixed(1);
  }
}

/* ---------------- lap model ---------------- */
function lapTime(G, car, L, w) {
  const R = G.race, d = getDriver(G, car);
  let t = R.track.base + carPerf(G, car) + driverPace(G, car) + (is26(G) ? 1.0 : 0);
  t += TYRES[car.tyre].pace + wearLoss(car.wear) * (R.degCost || 1);
  if (car.stops > 0 && TYRES[car.tyre].slick) {               // after a stop: cold tyres on the out-lap, then a lap at peak grip
    if (car.age === 0) t += WARMUP[car.tyre] * (R.night === 'cold' ? 2.2 : 1);
    else if (car.age === 1) t -= R.night === 'cold' ? -0.35 : PEAK[car.tyre];      // Vegas: still not switched on a lap later
  }
  if (R.night === 'cold' && L === 1) t += 0.8;                          // Vegas: the first lap on cold tyres
  if (car.coldLaps) t += 0.45 * car.coldLaps;                           // Vegas: tyres cooled behind the safety car
  const prof = wetProfile(R.W, L), wf = (1.25 - d.wet / 200) * (car.df === 'high' ? 0.9 : car.df === 'low' ? 1.08 : 1);
  t += prof.reduce((a, x) => a + wetLoss(car.tyre, x) * wf + x * 9, 0) / prof.length;      // part-wet laps: slicks lose time in the wet bits, inters in the dry bits
  if (!TYRES[car.tyre].slick && w < 0.15) t += Math.min(3, 0.12 * (car.age || 0) * (car.tyre === 'W' ? 1.5 : 1));   // wet tyres on a dry track: overheating, grip goes away lap by lap
  if (car.limp) t += car.limp.loss;                                    // smoking car: nursing it home
  t -= reBonus(G, car);                                                // a great race engineer finds pace
  t += Math.max(0, car.fuelLeft ?? (R.laps - L + 1) * 1.5) * 0.035;                         // fuel load: 1.5 kg a lap, 0.035 s per kg
  t += dmgLoss(car.damage || 0) + MORALE_FX[d.morale || 'med'].pace + compLoss(G, car);
  if (isHome(getTeam(G, car), d, R.track.gp)) t -= 0.2;      // home crowd
  t += MODES[car.mode].pace + dfLoss(R.track, car.df);
  t += (90 - d.brake) * R.track.pw * 0.02;                     // late braking pays on stop-start tracks
  t += gauss() * (0.12 + (100 - Math.min(99, d.cons + MORALE_FX[d.morale || 'med'].cons + ((getTeam(G, car).staff || {}).tp || 0))) * 0.005);
  t += Math.max(0, (L - 1) / R.laps - 0.5) * (95 - d.fit) * 0.04 * (R.night === 'hot' ? 2.5 : 1);   // tired drivers fade late on (Singapore's heat and humidity: much more)
  if (L === 1) t += 3.5 + gauss() * 0.45 - (d.starts - 85) * 0.035 + ((car.grid || 1) % 2 === 0 ? 0.18 : 0) * (R.W && wetness(R.W, 1) > 0.3 ? 0.3 : 1);   // even slots: the dirty, off-line side of the grid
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
const needsStop = (car) => car.minStops !== 0 && !car.wetUsed && (car.stops < (car.minStops ?? 1) || new Set(car.used.filter((c) => TYRES[c].slick)).size < 2);
// strategy planner: the quickest way to run `left` laps on fresh tyres, 1 to 3 stints, using the same lap-time model as the race.
// Plans within `spread` seconds of the best are treated as equal and one is picked at random, so the grid splits strategies.
function planDry(G, car, left, spread = 0, only = 0) {
  const R = G.race, C = ['S', 'M', 'H'], cost = {};
  for (const c of C) {
    const r = wearRate(G, car, c, 'normal'); cost[c] = [0]; let w = 0, t = 0;
    for (let a = 0; a < left; a++) { t += TYRES[c].pace + wearLoss(w) * (R.degCost || 1) + (a === 0 ? WARMUP[c] : a === 1 ? -PEAK[c] : 0); w += r; cost[c].push(t); }
  }
  const pit = R.track.pitLoss, used = new Set(car.used.filter((c) => TYRES[c].slick));
  const needNew = car.minStops !== 0 && !car.wetUsed && used.size < 2, minStints = 1 + Math.max(0, (car.minStops ?? 1) - car.stops - (car.used.length ? 1 : 0));
  const ok = (cs) => !needNew || cs.some((c) => !used.has(c)) && new Set([...used, ...cs]).size >= 2;
  // every plan is looked at twice and none is kept: first the best time, then one at random from those close enough to it.
  // (A full-distance race has 30,000 of them: too many to hold in one list on Roblox.)
  const sets = [], fit = (cs) => (!only || cs.length === only) && cs.length >= minStints && ok(cs);
  for (const a of C) { if (fit([a])) sets.push([a]); for (const b of C) { if (fit([a, b])) sets.push([a, b]); for (const c of C) if (left >= 9 && fit([a, b, c])) sets.push([a, b, c]); } }
  let best = Infinity, n = 0, got = null;
  for (let pass = 0; pass < 2; pass++) {
    const lim = best + spread;
    const see = (t, cs, p, q) => { if (pass === 0) { if (t < best) best = t; } else if (t <= lim) { n++; if (Math.random() * n < 1) got = { cs, p, q, t }; } };
    for (const cs of sets) {
      const A = cost[cs[0]], B = cs.length > 1 ? cost[cs[1]] : null, D = cs.length > 2 ? cost[cs[2]] : null;
      if (!B) { if (left >= 3) see(A[left], cs, left, 0); }
      else if (!D) { for (let p = 3; p <= left - 3; p++) { const t = A[p] + B[left - p] + pit; if (pass === 0 ? t < best : t <= lim) see(t, cs, p, 0); } }
      else for (let p = 3; p <= left - 6; p++) { const x = A[p] + 2 * pit, m = left - p; for (let q = 3; q <= m - 3; q++) { const t = x + B[q] + D[m - q]; if (pass === 0 ? t < best : t <= lim) see(t, cs, p, q); } }
    }
  }
  if (!got) return null;
  const k = got.cs.length;
  return { cs: got.cs, lens: k === 1 ? [left] : k === 2 ? [got.p, left - got.p] : [got.p, got.q, left - got.p - got.q], t: got.t };
}
function dryChoice(G, car, left) {
  const plan = planDry(G, car, left);
  if (plan) { car.stintLen = plan.lens[0]; car.plan = plan.cs.map((c, i) => `${c}${plan.lens[i]}`).join('-'); return plan.cs[0]; }
  car.stintLen = null;
  // the fewest further stops first (a stint runs to ~62% wear), then the fastest compound that gets there
  const stopsLeft = Math.max(0, (car.minStops ?? 1) - car.stops - 1);
  const all = ['S', 'M', 'H'].map((c) => { const life = 0.6 / wearRate(G, car, c, 'normal'); return { c, life, stints: Math.max(1 + stopsLeft, Math.ceil(left / life)) }; });
  const wetUsed = car.wetUsed, needNew = car.minStops !== 0 && !wetUsed && new Set(car.used.filter((c) => TYRES[c].slick)).size < 2;
  let pool = all;
  if (needNew) { const p2 = all.filter((o) => !car.used.includes(o.c)); if (p2.length) pool = p2; }
  const fewest = Math.min(...pool.map((o) => o.stints));
  const best = pool.filter((o) => o.stints === fewest);
  // with the stints spread out evenly, pick the quickest compound that still lasts its share
  const share = left / fewest, ok = best.filter((o) => o.life >= share * 0.95);
  return (ok.length ? ok : best).reduce((a, b) => (TYRES[b.c].pace < TYRES[a.c].pace ? b : a)).c;
}

// what a race engineer would do now (AI teams, and player cars with the engineer switched on)
function engineerCall(G, car, L) {
  const R = G.race, left = R.laps - L + 1;
  const avg = (a) => a.reduce((x, y) => x + y, 0) / a.length;
  const wNow = avg(wetProfile(R.W, L)), wNext = avg(wetProfile(R.W, L + 1));
  const cls = wetClass((wNow + wNext) / 2), mine = TYRES[car.tyre].slick ? 'D' : car.tyre;
  if (left <= 1) return null;
  if (cls !== mine) {
    const gain = wetLoss(mine === 'D' ? car.tyre : mine, wNow) - wetLoss(cls === 'D' ? 'M' : cls, wNow);
    if (gain > 1.2) return { box: cls === 'D' ? dryChoice(G, car, left) : cls, why: 'weather' };
  }
  const sc = scActive(R) || vscActive(R);
  if ((car.damage || 0) >= 15 && left > 1) return { box: mine === 'D' ? dryChoice(G, car, left) : car.tyre, why: 'damage' };
  car.thr = car.thr || rnd(0.56, 0.66);
  const endWear = car.wear + wearRate(G, car, car.tyre, 'normal') * left;
  if (mine === 'D') {
    const due = car.stintLen ? car.age >= car.stintLen && left > 2 : car.wear > car.thr && left > 2 && endWear > 0.74;
    if (due || (sc && car.wear > 0.3 && left > 4) || (!car.stintLen && endWear > 0.78 && car.wear > 0.45 && left > 3) || (car.wear > 0.95 && left > 2))
      return { box: dryChoice(G, car, left), why: sc ? 'sc' : 'tyres' };
    if (needsStop(car) && left > 1 && left <= 4 + Math.max(0, (car.minStops ?? 1) - car.stops - 1) * Math.max(4, Math.round(R.laps / 3))) return { box: dryChoice(G, car, left), why: 'rule' };
  } else if (car.wear > 0.8 && left > 3) return { box: car.tyre, why: 'tyres' };
  return null;
}

function aiDecide(G, car, L) {
  if (car.box || car.pitAt) return;
  if (car.dt > 0 && L > (car.dtLap || 0) && serveDT(G, car, car.cross[L - 1])) return;
  const call = engineerCall(G, car, L);
  if (call && (call.why !== 'weather' || Math.random() < 0.8)) {
    car.box = call.box; (car.whys = car.whys || []).push(call.why);
    const tm = G.teams[car.ti];
    if (tm && tm.owner !== null) feed(G, `📻 ${getDriver(G, car).code}: AUTO strategy is boxing for ${TYRES[call.box].name}s (${{ weather: 'weather', sc: 'cheap stop under the safety car', tyres: 'tyres worn', damage: 'damage', rule: 'mandatory stop' }[call.why] || call.why}).`, 'radio');
  }
  const R = G.race, left = R.laps - L + 1;
  const ahead = aheadOf(R, car, L, car.cross[L - 1]);
  const gap = ahead ? car.cross[L - 1] - ahead.cross[L - 1] : 99;
  car.mode = car.wear > 0.45 && left > 4 ? 'save' : (gap < 1.2 && car.wear < 0.55) || left <= 3 ? 'push' : 'normal';
  if (car.fuelLeft != null && left > 0) { const short = left * FUEL[car.mode] - car.fuelLeft; if (short > 0.3) car.mode = car.mode === 'push' && left * FUEL.normal <= car.fuelLeft + 0.3 ? 'normal' : 'save'; }
  if ((car.damage || 0) >= 90 && !car.dnf) { car.dnf = { t: car.cross[L - 1] + R.track.base * 0.6, f: 0.6, cause: 'retired with heavy damage' }; return; }
  if (getTeam(G, car).owner) return;
  // AI team orders: the same radio calls the players have
  const behind = R.cars.filter((o) => o !== car && o.status === 'run' && o.cross.length > L - 1 && o.cross[L - 1] > car.cross[L - 1] && o.lap === car.lap).sort((a, b) => a.cross[L - 1] - b.cross[L - 1])[0];
  const gapB = behind ? behind.cross[L - 1] - car.cross[L - 1] : 99;
  if (behind && behind.ti === car.ti && gapB < 1.0 && (behind.pure[L - 1] || 99) < (car.pure[L - 1] || 99) - 0.3 && Math.random() < 0.35) car.order = 'letby';
  else if (behind && behind.ti !== car.ti && gapB < 0.6 && left <= 6) car.order = 'defend';
  else if (ahead && gap < 1.5 && left <= 5 && car.wear < 0.5) car.order = 'attack';
  else if (car.order !== 'letby') car.order = null;
}

/* ---------------- stand-ins: the game runs an absent friend's team the way a good player would ---------------- */
// t.ghost = { lead: 'ALO' } is only ever set on a solo copy of a career. The moment the real player is in the room, the team is theirs.
const ghostOn = (G, t) => !!(t && t.ghost && t.owner && !G.players.some((p) => (t.owners || [t.owner]).includes(p.id) && (p.online || p.local)));
function ghostLead(G, t) {                                               // the number one: the driver the team is backing for the title
  const [a, b] = t.drivers, named = t.drivers.findIndex((d) => d.code === t.ghost.lead);
  let k = named >= 0 ? named : (a.points - b.points || ovrOf(a) - ovrOf(b)) >= 0 ? 0 : 1;
  const o = t.drivers[1 - k];
  if (!o.sub && G.round >= G.calendar.length * 0.5 && o.points > t.drivers[k].points + 40) k = 1 - k;    // half the season gone and the other one is miles ahead: back him instead
  return t.drivers[k].sub ? 1 - k : k;
}
const GHOST_STAFF = ['td', 'pitchief', 'engineer', 'reliability', 'eng', 'commercial', 'coach', 'tp'];
function ghostHQ(G, t) {
  if (!ghostOn(G, t) || t.ghostR === `${G.season}.${G.round}`) return;
  t.ghostR = `${G.season}.${G.round}`;
  const N = G.calendar.length, left = N - G.round, lead = ghostLead(G, t), track = TRACKS[G.calendar[G.round]];
  for (const x of (G.talks || []).filter((y) => y.from === t.i)) resignTalk(G, t.i, x.code);              // nobody poaches their drivers
  for (let n = 0; n < 4 && (t.offers || []).length; n++) {                                              // sponsors: the best paying offers that still fit
    const i = t.offers.map((o, k) => ({ k, v: o.perRace * o.races + o.sign })).sort((a, b) => b.v - a.v).map((x) => x.k).find((k) => signSponsor(G, t.i, k));
    if (i == null) break;
  }
  // parts: the most lap time for the money, spread over the season, with some of the cap kept back for engine parts
  const now = (capCar(G, t) - 10) * Math.min(1, (G.round + 3) / (N * 0.8));
  const worth = (k) => {
    const f = UPGRADES[k].fx, pw = 0.45;
    if (f.aero) return 0.11 * (1 - pw) * devGain(t.aero, f.aero);
    if (f.power) return 0.11 * pw * devGain(t.power, f.power);
    if (f.tyre) return 0.05; if (f.pace) return 0.03 * t.drivers.filter((d) => d.pace < 99).length; if (f.rel) return t.rel < 97 ? 0.03 : 0;
    return 0.012;
  };
  // a stand-in told to play it like a friend who saves up for ADUO (ghost.aduo): no parts until the window opens, then the best two every race
  if (t.ghost.aduo && aduoWindows(G).length) {
    const a = G.aduo, open = a && a.s === G.season && G.round >= a.from && G.round <= a.to;
    for (let n = 0; open && n < 2; n++) {
      const k = ['floor', 'engine', 'frontwing', 'rearwing'].map((x) => { const f = UPGRADES[x].fx, c = upgradeCost(x, t.lv[x], t), first = (t.pending || []).some((q) => UPGRADES[q.k].fx.aero && f.aero || UPGRADES[q.k].fx.power && f.power);
        return { x, c, v: ((f.aero ? devGain(t.aero, f.aero) : devGain(t.power, f.power)) * (first ? 0.85 : 1) + aduoPart(G, t, x)) / Math.pow(c, 0.75) }; })
        .filter((x) => upsLeft(G, t) && t.money >= x.c + 5 && (t.capCar || 0) + x.c <= capCar(G, t) - 4).sort((x, y) => y.v - x.v)[0];
      if (!k || !buy(G, t.i, k.x)) break;
    }
  } else for (let n = 0; n < 4; n++) {
    const k = Object.keys(UPGRADES).filter((x) => { const c = upgradeCost(x, t.lv[x], t); return (UPGRADES[x].max == null || t.lv[x] < UPGRADES[x].max) && (UPGRADES[x].pit || UPGRADES[x].now || upsLeft(G, t)) && t.money >= c + 5 && (t.capCar || 0) + c <= now; })
      .map((x) => ({ x, v: worth(x) / upgradeCost(x, t.lv[x], t) * rnd(0.85, 1.15) })).sort((a, b) => b.v - a.v)[0];
    if (!k || k.v <= 0.0008 || !buy(G, t.i, k.x)) break;
  }
  // training: mostly the number one, on what is worth the most to him
  for (let n = 0; n < 3; n++) {
    const di = Math.random() < 0.65 ? lead : 1 - lead, d = t.drivers[di];
    if (d.sub || t.money < 20 || (t.capDrv || 0) >= capDrv(G) * Math.min(1, (G.round + 2) / (N * 0.9))) break;
    const W = { pace: 5, quali: 4, tyre: 3, craft: 3, cons: 2, starts: 1.5, wet: 1, brake: 1.5, fit: 1 };
    const k = Object.keys(W).filter((x) => d[x] < 97).sort((a, b) => W[b] * (99 - d[b]) - W[a] * (99 - d[a]))[0];
    if (k) train(G, t.i, di, k);
  }
  const job = GHOST_STAFF.filter((k) => (t.staff[k] || 0) < 5).sort((a, b) => (t.staff[a] || 0) - (t.staff[b] || 0))[0];
  if (job && t.money > 60) hireStaff(G, t.i, job, 1);
  if (G.round >= N * 0.5 && G.round % 2 === 0 && t.money > nextCarCost(t) * 5) investNext(G, t.i);
  // the two mandatory rookie races: in the second car, spread out, never left too late
  const need = rookieNeed(G) - (t.rookieRaces || 0);
  if (need > 0) {
    if (!(t.academy || []).length && G.market) { const m = G.market.map((d, i) => ({ d, i })).filter((x) => x.d.pot && x.d.tier !== 'F1').sort((a, b) => ovrOf(b.d) - ovrOf(a.d)); for (const x of m) if (joinAcademy(G, t.i, x.i).ok) break; }
    const due = Math.round(N * (need > 1 ? 0.3 : 0.6)) + (t.i % 4), sprint = SPRINT_GPS.includes(track.gp);
    if ((t.academy || []).length && !t.rookieRun && (left <= need + 1 || (G.round >= due && !sprint))) setRookieRun(G, t.i, t.academy.map((d, i) => ({ i, o: ovrOf(d) })).sort((a, b) => b.o - a.o)[0].i, 1 - lead);
  }
  t.setup = [dfBest(track), dfBest(track)];
}
// quickest legal way to the flag from here on new tyres; every extra stop has to be worth 3 s more than it costs (traffic, slow stops)
function ghostPlan(G, car, left) {
  let best = null;
  for (let n = 1; n <= 3; n++) { const p = planDry(G, car, left, 0, n); if (p && (!best || p.t + 3 * (n - 1) < best.t)) best = { ...p, t: p.t + 3 * (n - 1) }; }
  return best;
}
function ghostStart(G, c) {                                              // starting tyres
  const p = G.race.kind === 'gp' ? ghostPlan(G, { ...c, used: [], stops: 0, minStops: c.minStops ?? 1, wetUsed: false }, G.race.laps) : planDry(G, { ...c, used: [], stops: 0, minStops: 0, wetUsed: false }, G.race.laps, 0, 1);
  if (p) { c.tyre = p.cs[0]; c.stintLen = p.lens[0]; }
}
function ghostCall(G, car, L) {
  const R = G.race, left = R.laps - L + 1, sc = scActive(R), vsc = vscActive(R), now = wetness(R.W, L), mine = TYRES[car.tyre].slick ? 'D' : car.tyre;
  car.runTo = left;
  if (left <= 2) return null;
  const stop = R.track.pitLoss * (sc ? 0.55 : vsc ? 0.65 : 1) + 2.4 + repairTime(car.damage || 0), must = needsStop(car);
  // weather: add up what each tyre loses over the laps the radar can see, and count the stops it takes
  const sky = [now, ...radar(R, L).map((x) => x.w)].slice(0, left), wet = sky.some((w) => w > 0.15);
  if (wet || mine !== 'D') {
    const end = wetClass(sky[sky.length - 1]), more = left > sky.length;
    const lose = (c) => sky.reduce((a, w) => a + wetLoss(c === 'D' ? (mine === 'D' ? car.tyre : 'M') : c, w), 0) + (end !== c && more ? R.track.pitLoss + 2.4 : 0);
    const best = ['D', 'I', 'W'].filter((c) => c !== mine).map((c) => ({ c, t: lose(c) + (must && mine === 'D' ? 0 : stop) })).sort((a, b) => a.t - b.t)[0];
    if (best.t < lose(mine) - 1 && wetClass((now + sky[1]) / 2) !== mine) return { box: best.c === 'D' ? (ghostPlan(G, car, left) || { cs: ['M'] }).cs[0] : best.c, why: 'weather' };
    if (mine !== 'D') return car.wear > 0.85 && left > 4 && end === mine ? { box: mine, why: 'tyres' } : null;
    if (sky.slice(1).some((w) => w > 0.25) && car.wear < 0.8) return null;                                       // rain on the radar: don't waste a stop on slicks now
  }
  // dry: stop now only if that beats staying out for any number of laps more
  const ord = car.order; car.order = null;
  const rate = wearRate(G, car, car.tyre, 'normal') * 1.05, stay = [0];
  for (let a = 0, w = car.wear, t = 0; a < left; a++) { t += TYRES[car.tyre].pace + wearLoss(w) * (R.degCost || 1) + (w > 0.9 ? 1.5 : 0) + (car.damage ? dmgLoss(car.damage) : 0); w += rate; stay.push(t); }
  const box = ghostPlan(G, car, left);
  let best = must ? Infinity : stay[left] + 4, at = left;                                                           // not needed by the rules: has to be clearly worth it
  const normal = R.track.pitLoss + 2.4 + repairTime(car.damage || 0);
  for (let k = 1; k <= left - 3; k += k < 6 ? 1 : k < 14 ? 2 : 4) { const p = ghostPlan(G, car, left - k); if (p) { const t = stay[k] + normal + p.t; if (t < best) { best = t; at = k; } } }
  car.order = ord; car.runTo = at;
  if (box && stop + box.t < best - (sc || vsc ? 1 : 0)) return { box: box.cs[0], why: sc || vsc ? 'sc' : (car.damage || 0) >= 15 ? 'damage' : 'tyres' };
  if (must && left <= 3) return { box: box ? box.cs[0] : 'S', why: 'rule' };
  return null;
}
function ghostDecide(G, car, L) {
  if (car.box || car.pitAt) return;
  if (car.dt > 0 && L > (car.dtLap || 0) && serveDT(G, car, car.cross[L - 1])) return;
  const R = G.race, t = getTeam(G, car), left = R.laps - L + 1;
  if ((car.damage || 0) >= 90 && !car.dnf) { car.dnf = { t: car.cross[L - 1] + R.track.base * 0.6, f: 0.6, cause: 'retired with heavy damage' }; return; }
  const call = ghostCall(G, car, L);
  if (call) { car.box = call.box; (car.whys = car.whys || []).push(call.why); }
  const before = car.cross[L - 1], A = aheadOf(R, car, L, before), gapA = A ? before - A.cross[L - 1] : 99;
  const B = R.cars.filter((o) => o !== car && o.status === 'run' && !o.dnf && o.cross.length > L - 1 && isFinite(o.cross[L - 1]) && o.cross[L - 1] > before).sort((a, b) => a.cross[L - 1] - b.cross[L - 1])[0], gapB = B ? B.cross[L - 1] - before : 99;
  // engine mode: push in a fight or when the tyres will last anyway, save when they won't, and always reach the flag on the fuel aboard
  const runTo = car.box ? 1 : Math.min(left, car.runTo || left), endWear = car.wear + wearRate(G, car, car.tyre, 'normal') * runTo;
  car.mode = endWear > 0.85 && left > 4 ? 'save' : gapA < 1.6 || gapB < 1.2 || left <= 5 || endWear < 0.6 ? 'push' : 'normal';
  if (car.fuelLeft != null) { if (car.mode === 'push' && left * FUEL.push > car.fuelLeft + 0.2) car.mode = 'normal'; if (car.mode === 'normal' && left * FUEL.normal > car.fuelLeft + 0.2) car.mode = 'save'; }
  // radio: the number one comes first
  const one = car.di === ghostLead(G, t), pace = (c) => c.pure[L - 1] || 99, quiet = scActive(R) || vscActive(R) || L < 3, was = car.order;
  car.order = null;
  if (quiet) return;
  if (!one && B && B.ti === car.ti && gapB < 1.8) car.order = was === 'refused' || was === 'insist' ? 'insist' : 'letby';
  else if (!one && A && A.ti === car.ti && gapA < 1.5 && pace(car) > pace(A) - 0.8) car.order = 'hold';
  else if (B && B.ti !== car.ti && gapB < 0.8 && (left <= 6 || (!one && A && A.ti === car.ti && gapA < 4))) car.order = 'defend';      // last laps, or covering the number one
  else if (A && A.ti !== car.ti && gapA < 1.3 && car.wear < 0.55 && endWear < 0.85 && Math.random() < 0.6) car.order = 'attack';
}
// a team can retire a car (badly damaged, or to save the engine)
function retireCar(G, car) {
  const R = G.race;
  if (!R || car.status !== 'run' || car.dnf) return false;
  const L = car.lap + 1, s = car.cross[L - 1], e = car.cross[L];
  const t = Math.max(R.t + 1, s + 1), f = isFinite(e) ? clamp((t - s) / Math.max(1, e - s), 0.02, 0.98) : 0.5;
  car.dnf = { t, f, cause: car.damage >= 50 ? 'retired: too much damage' : 'retired by the team' };
  if (isFinite(e) && e > t) car.cross[L] = Infinity;
  return true;
}

function pitTime(G, car) {
  const R = G.race, t = getTeam(G, car);
  const on = t.on || {};
  let stat = 2.5 - (on.crew || 0) * 0.25 - (on.pitgear || 0) * 0.15 - ((t.staff || {}).pitchief || 0) * 0.1 + Math.abs(gauss()) * 0.25;
  // pit crew errors: better equipment and a better pit chief make them rarer
  const crew = Math.max(0.3, (1 - 0.25 * (on.pitgear || 0)) * (1 - 0.08 * ((t.staff || {}).pitchief || 0)) * (R.sc ? 1.3 : 1));
  const r = Math.random();
  let err = null, lost = 0;
  if (r < 0.011 * crew) { err = 'wheel'; lost = rnd(3, 8); }          // cross-threaded wheel nut
  else if (r < 0.021 * crew) { err = 'jack'; lost = rnd(1.5, 3); }    // front jack slips, car dropped late
  else if (r < 0.026 * crew) { err = 'release'; lost = rnd(0.3, 1); }  // unsafe release: 5 s penalty
  else if (r < 0.028 * crew) { err = 'tyres'; lost = rnd(4, 7); }     // tyres not ready
  stat += lost;
  return { loss: R.track.pitLoss * (scActive(R) ? 0.55 : vscActive(R) ? 0.65 : 1) + stat, stat, slow: !!err, err, lost };
}

function computeLap(G, car, L) {
  const R = G.race, d = getDriver(G, car), team = getTeam(G, car);
  const start = car.cross[L - 1];
  if (!car.limp && L > 2 && L < R.laps - 1 && car.status === 'run' && Math.random() < 0.0009 * Math.max(0.5, (100 - team.rel) / 10)) {   // smoke! nurse it or retire
    car.limp = { from: L, loss: +rnd(1.0, 2.2).toFixed(1) };
    feed(G, `💨 SMOKE! ${d.name} (${team.short}) has a problem: ${pick(['engine', 'gearbox', 'hydraulics', 'MGU-K'])} trouble. ${team.owner ? 'Nurse it home or retire it?' : ''}`, 'dnf', start + 3);
    comm(G, 'smoke', { a: d.name, t: team.name }, start + 4, (car.pos || 99) <= 8);
    camReact(G, car, 'smoke', start + 3.5, true);
    if (!team.owner && (car.pos || 99) > 12 && Math.random() < 0.5) car.limpRetire = true;
  } else if (car.limp && L > car.limp.from && car.status === 'run' && !car.dnf && Math.random() < (car.mode === 'save' ? 0.05 : 0.09)) {
    car.dnf = { t: start + R.track.base * 0.55, f: 0.55, cause: 'engine failure after smoking' };
  }
  if (car.limpRetire && !car.dnf) { car.limpRetire = false; car.dnf = { t: start + R.track.base * 0.9, f: 0.9, cause: 'retired by the team (smoking car)' }; }
  const w = wetness(R.W, L);
  if (car.auto) (ghostOn(G, team) ? ghostDecide : aiDecide)(G, car, L);
  if (is26(G) && (car.auto || car.ersAuto || !team.owner)) aiErs(G, car, L);
  const sc = scLap(R, L), vsc = vscActive(R) || (!!R.sc && !sc);      // announced but not out yet: no overtaking, like a VSC
  let raw = sc ? R.track.base * 1.4 + rnd(0, 0.3) : vsc && R.vsc ? R.track.base * 1.3 + rnd(0, 0.15) : lapTime(G, car, L, w);
  car.vscL = vsc && R.vsc ? L : null;
  if (sc) {                                                          // behind the safety car the field closes up nose to tail
    let A = aheadOf(R, car, L, start), k2 = 0;
    while (A && (A.pitAt === L || !isFinite(A.cross[L])) && k2++ < 6) A = aheadOf(R, car, L, A.cross[L - 1] - 1e-6);
    if (A && isFinite(A.cross[L])) raw = Math.max(R.track.base * 1.12, A.cross[L] + 0.6 + rnd(0, 0.25) - start);
  }
  // the start: reaction to the lights (better with a good 'starts' skill), the odd stall or jump start
  if (L === 1 && !car.pitlane && R.kind !== 'q') {
    const react = clamp(0.21 + gauss() * 0.035 - ((d.starts || 85) - 85) * 0.0015, 0.12, 0.42);
    car.react = +react.toFixed(3);
    raw += (react - 0.21) * 4;
    if (react < 0.15 && Math.random() < 0.3) {
      car.pen += 5; car.jump = true;
      feed(G, `JUMP START! ${d.name} (${team.short}) moved before the lights went out. 5-second time penalty.`, 'dnf', start + 2);
      R.events.push({ k: 'jumpstart', who: d.name, team: team.name });
    } else if (Math.random() < 0.004 + Math.max(0, 85 - (d.starts || 85)) * 0.0003) {
      const lost = rnd(6, 11); raw += lost; car.stall = true;
      feed(G, `STALL! ${d.name} (${team.short}) bogs down off the line and the whole field streams past.`, 'dnf', start + 1);
      R.events.push({ k: 'stall', who: d.name, team: team.name, lost });
      (R.fx || (R.fx = [])).push({ k: 'stall', id: car.id, t: start + 0.5 });
    }
  }
  // tyre wear this lap
  car.wear += wearRate(G, car, car.tyre, sc || vsc ? 'save' : car.mode) * (sc || vsc ? 0.5 : 1);
  car.age += 1;
  if (car.coldLaps) car.coldLaps -= 1;
  // punctures: a risk once the tyres are below 20%, certain at 0%
  const life = 1 - car.wear;
  if (life < 0.2 && !car.box && (life <= 0 || Math.random() < 0.01 + ((0.2 - life) / 0.2) ** 2 * 0.35)) {
    raw += 18; car.damage = Math.min(100, (car.damage || 0) + 8);
    car.box = TYRES[car.tyre].slick ? dryChoice(G, car, R.laps - L) : car.tyre;
    feed(G, `PUNCTURE for ${d.name} (${team.short})! ${life <= 0 ? 'The tyre is completely gone.' : 'The worn tyre has given up.'} Limping back to the pits.`, 'dnf', start + raw * 0.5);
    R.events.push({ k: 'puncture', who: d.name, team: team.name, lap: L });
    (R.fx || (R.fx = [])).push({ k: 'puncture', id: car.id, t: start + raw * 0.5 });
  }
  // driver mistakes: rare, more likely when pushing, on worn tyres, in the wet or with low morale
  if (!sc && !vsc && L > 1) {
    const pm = 0.0012 * (1 + Math.max(0, 90 - d.cons) * 0.08) * (car.mode === 'push' ? 1.5 : 1) * (car.order === 'attack' ? 1.3 : 1) * (w > 0.2 ? 2.5 : 1) * (life < 0.3 ? 1.8 : 1) * (d.morale === 'low' ? 1.4 : 1);
    if (Math.random() < pm) {
      const kind = pick(['lock', 'lock', 'wide', 'wide', 'spin']), lost = kind === 'spin' ? rnd(3, 7) : kind === 'wide' ? rnd(1, 2.5) : rnd(0.6, 1.6);
      raw += lost; if (kind === 'lock') car.wear += 0.03;
      car.inc = (car.inc || 0) + (kind === 'spin' ? 1 : 0);
      feed(G, `${{ lock: 'LOCK-UP!', wide: 'OFF TRACK!', spin: 'SPIN!' }[kind]} ${d.name} (${team.short}) ${{ lock: 'flat-spots the tyres into the hairpin', wide: 'runs wide and loses time', spin: 'spins but keeps it off the wall' }[kind]}: ${lost.toFixed(1)} s lost.`, 'dnf', start + raw * rnd(0.2, 0.8));
      R.events.push({ k: 'mistake', who: d.name, team: team.name, kind, lost, lap: L });
      (R.fx || (R.fx = [])).push({ k: kind, id: car.id, t: start + raw * 0.5 });
    }
  }
  // track limits: pushing (and worn tyres) means running wide at the edges. 3 strikes is the black-and-white flag,
  // the 4th a 5-second penalty, and another 5 s for every 2 more after that
  if (!sc && !vsc && L > 1) {
    const ptl = 0.011 * (car.mode === 'push' ? 1.8 : car.mode === 'save' ? 0.5 : 1) * (car.order === 'attack' ? 1.3 : 1) * (life < 0.3 ? 1.4 : 1) * (1 + Math.max(0, 90 - d.cons) * 0.04) * (R.track.tl || 1);
    if (Math.random() < ptl) {
      car.tl = (car.tl || 0) + 1;
      const at = start + raw * clamp(cornerAt(R.track), 0.1, 0.9), n = car.tl;
      if (n >= 4 && (n - 4) % 2 === 0) {
        car.pen += 5;
        feed(G, `TRACK LIMITS: ${d.name} (${team.short}) has exceeded track limits again. 5-SECOND TIME PENALTY (${n} strikes).`, 'dnf', at);
        R.events.push({ k: 'tlpen', who: d.name, team: team.name, n });
      } else if (n === 3) feed(G, `🏁 BLACK AND WHITE FLAG for ${d.name} (${team.short}): third track limits warning. One more and it's a penalty.`, 'pit', at);
      else if (team.owner) feed(G, `📻 ${d.code}: track limits, lap ${L} deleted. That's ${n} of 3, watch the white lines.`, 'team', at, team.i);
      (R.fx || (R.fx = [])).push({ k: 'tl', id: car.id, t: at });
    }
  }
  // fuel: the burn depends on the driving mode and on safety cars. The car only lifts and coasts once that is the last way to reach the flag,
  // so a light start can still be saved by conserving or by a safety car.
  if (car.fuelLeft != null) {
    const after = R.laps - L;                                        // laps still to do after this one
    let burn = sc ? FUEL.sc : vsc ? FUEL.vsc : FUEL[car.mode] || FUEL.push;
    if (!sc && !vsc && car.fuelLeft - burn < after * FUEL.coast - 0.01) {
      raw += coastLoss(R.laps); burn = FUEL.coast;
      if (!car.lico) { car.lico = true; if (team.owner) feed(G, `📻 ${d.code}: lift and coast, we're short on fuel.`, 'radio', start, team.i); }
    } else if (!car.fuelWarn && team.owner && L >= Math.ceil(R.laps / 2) && car.fuelLeft - burn < after * (FUEL[car.mode] || FUEL.push) - 0.75) {
      car.fuelWarn = true; feed(G, `📻 ${d.code}: fuel won't last at this pace. Conserve, or hope for a safety car.`, 'radio', start, team.i);
    }
    car.fuelLeft = +(car.fuelLeft - burn).toFixed(2);
  }
  let pit = null;
  if (car.box && L < R.laps) {
    pit = pitTime(G, car);
    addRepair(car, pit);                                             // fix the damage while it's in the box
    car.pitAt = L; car.nextTyre = car.box; car.box = null; car.pitInfo = pit; (car.pitLaps = car.pitLaps || []).push(L);
  }
  else if (car.box && L >= R.laps) car.box = null;
  const ahead0 = !pit ? aheadOf(R, car, L, start) : null, gapAhead = ahead0 ? start - ahead0.cross[L - 1] : 99;
  car.drs = !sc && !vsc && !pit && L >= 3 && w < 0.3 && gapAhead < 1.0 && !(R.scEnd != null && L <= R.scEnd + 2);   // DRS: within a second; off for 2 laps after a restart
  if (is26(G)) { car.drs = false; raw += ers26(G, car, L, gapAhead, sc, vsc, pit, raw); }
  if (car.drs) raw -= rule(G, 'drs', 0.3);
  if (!sc && car.order === 'attack') raw -= 0.35;                      // radio: pick up the pace / attack (tyres pay for it)
  if (!sc && car.order === 'defend') {                                 // defending: covering the inside every corner costs 0.7-0.8 s a lap
    let gb = Infinity;                                                 // ... but only when someone is actually there to defend against
    for (const o of R.cars) if (o !== car && o.status === 'run' && o.cross[L - 1] != null && o.cross[L - 1] > start) gb = Math.min(gb, o.cross[L - 1] - start);
    raw += gb < 1.2 ? rnd(0.7, 0.8) : 0.1;
  }
  if (!sc && !vsc && car.fought === L - 1) raw += rnd(0.15, 0.35);    // fought for position last lap: the cars around catch up / pull away
  let arr = start + raw + (pit ? pit.loss : 0);
  // racing the car ahead
  if (!pit) {
    let A = aheadOf(R, car, L, start), tries = 0;
    while (A && tries < 4) {
      tries++;
      const aEnd = A.cross[L], gap0 = start - A.cross[L - 1];
      if (A.pitAt === L || !isFinite(aEnd)) { A = aheadOf(R, car, L, A.cross[L - 1] - 1e-6); continue; }
      if (sc) { arr = Math.max(arr, aEnd + 0.7); break; }
      if (vsc) { arr = Math.max(arr, aEnd + 0.3); break; }                      // no overtaking under a VSC either
      const mate = A.ti === car.ti;
      if (mate && car.order === 'hold') { arr = Math.max(arr, aEnd + 0.4); break; }      // radio: hold position behind the teammate
      if (mate && (A.order === 'letby' || A.order === 'insist') && gap0 < 2.5) {        // radio: teammate moves over
        const dA = getDriver(G, A), faster = (A.pure[L] || 99) < raw - 0.05;
        if (A.order === 'letby' && faster && Math.random() < 0.65) {                   // "I'm faster, why should I?"
          A.order = 'refused';
          feed(G, `📻 ${dA.code}: ${pick(["No way, I'm faster than him!", 'Are you serious? I have the pace!', "Let me race him, I'm quicker.", 'Why? Tell him to get closer first.'])} (${dA.name} refuses to move over)`, 'radio', start + raw * 0.4);
          R.events.push({ k: 'refuse', who: dA.name, team: team.name });
        } else {
          arr = Math.min(arr, aEnd - 0.1);
          if (A.order === 'insist' && faster) { dA.morale = 'low'; dA.moraleRaces = 2; feed(G, `📻 ${dA.code}: ${pick(['Fine. But we will talk about this later.', 'Unbelievable. Unbelievable.', 'OK, OK... I am letting him by.'])} (${dA.name}'s morale drops)`, 'radio', start + raw * 0.5); R.events.push({ k: 'forced', who: dA.name, mate: d.name, team: team.name }); }
          A.order = null;
          feed(G, `Team orders at ${team.name}: ${dA.name} lets ${d.name} through.`, 'pass', start + raw * 0.5);
          A = aheadOf(R, car, L, A.cross[L - 1] - 1e-6);
          continue;
        }
      }
      if (arr > aEnd + 0.6 || gap0 > 2.2) break;
      // close behind, the tow and DRS give a real shot even without a big pace advantage
      const boost = car.drs || car.ot, aDef = is26(G) && A.ers === 'deploy' && (A.soc || 0) > 15;
      const margin = aEnd - arr, eff = margin + (boost ? 0.45 : gap0 < 1 ? 0.2 : 0) + (A.order === 'defend' ? -0.4 : 0) + (aDef ? -0.12 : 0);
      if (eff > 0) {
        const p = clamp(0.31 + 0.55 * eff + (boost ? 0.12 : 0) + ({ low: 0.08, med: 0, high: -0.05 }[car.df || 'med']) - R.track.ot * 0.4
          + (d.craft - getDriver(G, A).craft) * 0.012 + (L === 1 ? 0.15 : 0) + (A.order === 'defend' ? -0.45 : 0) + (car.order === 'attack' ? 0.12 : 0), 0.05, 0.88);
        const dA = getDriver(G, A), rivals = isRival(d.code, dA.code);
        const divebomb = gap0 > 0.6 && !car.drs;
        const pContact = 0.004 + (L === 1 ? 0.012 : 0) + (rivals ? 0.03 : 0) + (divebomb ? 0.01 : 0) + w * 0.01 + Math.max(0, 88 - d.craft) * 0.001 + (A.order === 'defend' ? 0.006 : 0)
          + (car.order === 'attack' ? (A.order === 'defend' ? 0.05 : 0.02) : 0);   // all-out attack on a defending car: +5% risk of contact
        const pC = pContact * (traitOf(d) === 'hothead' ? 1.6 : traitOf(d) === 'iceman' ? 0.6 : 1);
        if (Math.random() < pC) {                                 // contact!
          const at = start + raw * clamp(cornerAt(R.track) + rnd(-0.01, 0.01), 0.05, 0.95), sev = Math.random(), fA = clamp((at - A.cross[L - 1]) / Math.max(1, aEnd - A.cross[L - 1]), 0.05, 0.95);
          let txt;
          if (sev < (rivals ? 0.08 : 0.02)) {                  // both out
            car.dnf = { t: at, f: clamp((at - start) / raw, 0.05, 0.95), cause: `collision with ${dA.code}` };
            if (!A.dnf && A.status === 'run' && at < aEnd) A.dnf = { t: at + 0.2, f: fA, cause: `collision with ${d.code}` };
            txt = `HUGE CRASH! ${d.name} and ${dA.name} collide${rivals ? ' (the rivalry boils over)' : ''}: BOTH OUT!`;
            R.events.push({ k: 'doublednf', who: d.name, vs: dA.name, rivals });
          } else if (sev < 0.6) {                                // minor: a touch of wheels
            car.damage = Math.min(100, (car.damage || 0) + Math.round(rnd(3, 10)));
            if (Math.random() < 0.5) A.damage = Math.min(100, (A.damage || 0) + Math.round(rnd(2, 8)));
            const pen = Math.random() < 0.5; if (pen) car.pen += 3;
            txt = `CONTACT: ${d.code} and ${dA.code} touch wheels${pen ? `. 3-SECOND PENALTY for ${d.name}.` : ', racing incident, no action.'}`;
            R.events.push({ k: 'contact', who: d.name, vs: dA.name, pen: pen ? 3 : 0 });
          } else {                                               // heavy: real damage, maybe a puncture for the other car
            car.damage = Math.min(100, (car.damage || 0) + Math.round(rnd(8, 35)));
            A.damage = Math.min(100, (A.damage || 0) + Math.round(rnd(10, 45)));
            if (A.cross[L] > R.t && isFinite(A.cross[L])) { const spin = rnd(1.5, 5); if (A.lap + 1 !== L || !retime(A, Math.min(A.cross[L] - 0.5, R.t + aheadT(R)), A.cross[L] + spin)) { A.cross[L] += spin; if (A.sec[L]) A.sec[L][2] = +(A.sec[L][2] + spin).toFixed(3); } }   // slows from here, no hop back
            const pen = Math.random() < 0.75; if (pen) car.pen += 5;
            txt = `${divebomb ? 'DIVEBOMB GOES WRONG! ' : 'BIG CONTACT! '}${d.name} hits ${dA.name}${rivals ? ' (the rivals collide again)' : ''}. Damage for both${pen ? `, and a 5-SECOND PENALTY for ${d.code}` : ''}.`;
            R.events.push({ k: 'contact', who: d.name, vs: dA.name, pen: pen ? 5 : 0, heavy: true, divebomb });
          }
          feed(G, txt, 'dnf', at);
          if (!car.dnf && Math.random() < (sev < 0.6 ? 0.3 : 0.75)) debris(G, `${d.code}/${dA.code}`, L, sev >= 0.6, at);
          (R.fx || (R.fx = [])).push({ k: 'contact', id: car.id, vs: A.id, t: at });
          if ((A.pos || 99) <= 10) comm(G, 'contact', { a: d.name, b: dA.name }, at, (A.pos || 99) <= 5);
          car.inc = (car.inc || 0) + 1;
          grudgeHit(G, d, dA, team, getTeam(G, A));
          if (car.dnf) { arr = Infinity; break; }
          if (Math.random() < 0.5) { arr = aEnd + rnd(0.5, 2); break; }      // lost the move in the chaos
        }
        if (Math.random() < p + (traitOf(d) === 'charger' || traitOf(d) === 'hothead' ? 0.05 : 0)) {
          if (divebomb || L === 1) R.events.push({ k: divebomb ? 'divebomb' : 'pass', who: d.name, vs: dA.name, lap: L });
          const forLead = R.cars.every((o) => o === A || o.status !== 'run' || !(o.cross[L - 1] < A.cross[L - 1]));   // A crossed the line first: it was leading
          if (forLead) R.events.push({ k: 'lead', who: d.name, vs: dA.name, lap: L });
          arr = Math.min(arr, aEnd - 0.12);
          const sA = A.cross[L - 1], eA = aEnd, sB = start, eB = arr, lenA = eA - sA, lenB = eB - sB;
          const at = lenA !== lenB ? (sB * lenA - sA * lenB) / (lenA - lenB) : (sB + eB) / 2;
          passEvent(G, car, A, clamp(at, sB, eB));
          if (forLead && !sc && !vsc) comm(G, 'leadchange', { a: d.name.toUpperCase(), b: dA.name }, clamp(at, sB, eB), true);
          else if ((A.pos || 99) <= 3 && L > 1) comm(G, 'podium', { a: d.name, b: dA.name, p: A.pos }, clamp(at, sB, eB));
          else if ((A.pos || 99) >= 8 && (A.pos || 99) <= 11 && L > 1) comm(G, (A.pos || 99) === 10 ? 'intopts' : 'points', { a: d.name, b: dA.name, p: A.pos }, clamp(at, sB, eB));
          else if (car.ti === A.ti && L > 1 && !(R.matesT && R.matesT[car.ti] > L - 6)) { (R.matesT = R.matesT || {})[car.ti] = L; comm(G, 'mates', { a: d.name, b: dA.name, t: team.name }, clamp(at, sB, eB)); }
          if (isGrudge(G, d.code, dA.code)) comm(G, 'grudge', { a: d.name, b: dA.name }, clamp(at, sB, eB) + 1, true);
          if (L > 1 && ((A.pos || 99) <= 3 || team.owner)) camReact(G, car, 'joy', clamp(at, sB, eB) + 0.5);
          else if (L > 1 && getTeam(G, A).owner && (A.pos || 99) <= 15) camReact(G, A, 'rage', clamp(at, sB, eB) + 1.5);
          car.passes = (car.passes || 0) + 1;
          (R.fx || (R.fx = [])).push({ k: divebomb ? 'divebomb' : 'pass', id: car.id, vs: A.id, t: clamp(at, sB, eB) });
          A = aheadOf(R, car, L, A.cross[L - 1] - 1e-6);
          continue;
        }
      }
      if (gap0 < 1.2 && aEnd - arr > -0.45 && Math.random() < 0.55) {           // had a real look: side by side into a corner, but the door was shut
        const tD = start + raw * clamp(cornerAt(R.track) + rnd(-0.01, 0.01), 0.1, 0.92);
        (R.fx || (R.fx = [])).push({ k: 'duel', id: car.id, vs: A.id, t: tD });
      }
      arr = aEnd + 0.15 + Math.random() * 0.45 + (A.order === 'defend' ? 0.15 : 0);   // held up (more so by a defending car)
      A.fought = L; car.fought = L;                                    // both lose a little next lap: the battle lets others close in
      car.wear += 0.004;
      break;
    }
  }
  // blue flags: lapping a backmarker this lap. It has to let us by (costing it a little time and us a touch);
  // ignore the flags twice and it's a 5-second penalty
  if (!sc && !vsc && !pit && L >= 2 && isFinite(arr)) {
    for (const B of R.cars) {
      if (B === car || B.status !== 'run' || B.dnf || B.pitArr[L - 1]) continue;
      const bs = B.cross[L - 2], be = B.cross[L - 1];
      if (bs == null || be == null || !isFinite(be) || !(bs < start && be > arr)) continue;
      const bd = getDriver(G, B), bt = getTeam(G, B);
      if (Math.random() < 0.2) {                                             // holds us up: and the stewards act every time
        arr += rnd(0.7, 1.5);
        B.blue = (B.blue || 0) + 1;
        const dt = B.blue >= 2 || Math.random() < 0.3;
        if (dt) B.dt = (B.dt || 0) + 1; else B.pen += 10;
        B.dtLap = B.dtLap || L;
        feed(G, `🔵 BLUE FLAGS ignored: ${bd.name} (${bt.short}) holds up ${d.name}. ${dt ? 'DRIVE-THROUGH PENALTY' : '10-SECOND PENALTY'} for ${bd.code}.`, 'dnf', arr);
        R.events.push({ k: 'bluepen', who: bd.name, team: bt.name });
      } else {
        arr += rnd(0.05, 0.25);
        const lost = +rnd(0.3, 0.7).toFixed(2);
        if (B.lap + 1 !== L - 1 || !retime(B, Math.min(B.cross[L - 1] - 0.3, R.t + aheadT(R)), B.cross[L - 1] + lost)) { B.cross[L - 1] += lost; if (B.sec[L - 1]) B.sec[L - 1][2] = +(B.sec[L - 1][2] + lost).toFixed(3); if (B.pure[L - 1]) B.pure[L - 1] += lost; }
      }
      B.lappedBy = (B.lappedBy || 0) + 1;
      (R.fx || (R.fx = [])).push({ k: 'blue', id: B.id, vs: car.id, t: Math.min(arr, be) - 3 });
    }
  }
  // incidents
  wearComps(G, car, (R.kind === 'sprint' ? 0.3 : 0.88) / R.laps);
  const compP = !sc && !car.dnf ? compHazard(G, car) / R.laps * (1 - 0.08 * ((team.staff || {}).reliability || 0)) : 0;
  if (Math.random() < compP && isFinite(arr)) {                      // a worn engine or gearbox lets go
    const sc2 = seatComp(G, car), hz = PART_KEYS.map((k) => partHz(k, fitted(sc2, k).w)), tot = hz.reduce((a, b) => a + b, 0) || 1;
    let r2 = Math.random() * tot, pk = PART_KEYS[0];
    for (let i = 0; i < PART_KEYS.length; i++) { r2 -= hz[i]; if (r2 <= 0) { pk = PART_KEYS[i]; break; } }
    const part = fitted(sc2, pk), wearPct = Math.round(part.w);
    part.dead = true;
    const f = rnd(0.1, 0.9), CAUSE = { ice: 'engine failure', tc: 'turbo failure', mguk: 'MGU-K failure', es: 'energy store failure', gb: 'gearbox failure' };
    car.dnf = { t: start + raw * f, f, cause: CAUSE[pk], comp: true };
    R.events.push({ k: 'failure', who: d.name, team: team.name, part: PARTS[pk].name, wear: wearPct });
    (R.fx || (R.fx = [])).push({ k: 'fail', id: car.id, t: car.dnf.t });
    arr = Infinity;
  }
  const pFail = ((100 - team.rel) / 100) * 0.0045 * (car.mode === 'push' ? 1.3 : 1) * (1 - 0.12 * ((team.staff || {}).reliability || 0));
  const pCrash = sc || vsc ? 0 : 0.00025 + Math.max(0, 90 - d.cons) * 0.00003 + w * 0.005 * (1.2 - d.wet / 100) + (car.mode === 'push' ? 0.00015 : 0) + (L === 1 ? 0.004 : 0)
    + (TYRES[car.tyre].slick && w > 0.35 ? 0.02 : 0);
  const roll = Math.random();
  if (!car.dnf && isFinite(arr) && roll < pFail + pCrash) {
    const f = roll < pFail ? rnd(0.1, 0.9) : clamp(cornerAt(R.track) + rnd(-0.008, 0.008), 0.05, 0.95);   // a crash happens in a corner
    car.dnf = { t: start + raw * f, f, cause: roll < pFail ? pick(['hydraulics issue', 'brake failure', 'electrical problem', 'water leak', 'power loss']) : pick(['crash', 'spin into the wall', 'collision damage']) };
    (R.fx || (R.fx = [])).push({ k: roll < pFail ? 'fail' : 'crash', id: car.id, t: car.dnf.t });
    arr = Infinity;
  }
  if (car.dnf && car.dnf.t < arr) arr = Infinity;
  car.cross[L] = arr;
  car.pure[L] = raw;
  if (team.owner && isFinite(arr) && !sc) {
    if (L === 2) { const r = perfRank(G, team.i); if (r <= 3 && Math.random() < 0.5) radio(G, car, 'good', start + raw * 0.5); else if (r >= 7 && Math.random() < 0.5) radio(G, car, 'bad', start + raw * 0.5); }
    if (1 - car.wear < 0.35 && Math.random() < 0.3) radio(G, car, 'tyres', start + raw * 0.6);
    if ((car.damage || 0) >= 10 && Math.random() < 0.35) radio(G, car, 'damage', start + raw * 0.5);
    if ((car.damage || 0) >= 55 && !car.retireMsg) { car.retireMsg = true; feed(G, `📻 Engineer to ${d.code}: Box, box. Heavy damage, we'll fix it in the stop. (${car.damage}% damage)`, 'radio', start + raw * 0.3); }
  }
  car.w0 = car.wear - wearRate(G, car, car.tyre, sc ? 'save' : car.mode) * (sc ? 0.5 : 1);   // wear when the lap began
  if (isFinite(arr)) {
    const sh = SECTOR_SHARE(R.track), lap = arr - start, base = pit ? raw : lap;
    const j = [gauss() * 0.04, gauss() * 0.04];
    const s1 = base * sh[0] + j[0], s2 = base * sh[1] + j[1];
    car.sec[L] = [s1, s2, lap - s1 - s2].map((x) => +x.toFixed(3));
  }
  car.pitArr[L] = !!pit;
  car.scArr[L] = sc || vsc;
  if (L === R.laps && isFinite(arr)) R.finishT = Math.min(R.finishT, arr);
}

function passEvent(G, car, A, at) {
  if (Math.random() < 0.25) radio(G, car, 'pass', at + 2);
  if (Math.random() < 0.2) radio(G, A, 'passed', at + 3);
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
function requestBox(G, car, tyre, nowT, seenT) {
  const R = G.race, L = car.lap + 1;
  if (car.status !== 'run' || car.dnf || L >= R.laps) return false;
  if (car.pitAt === L && !(car.pitInfo || {}).dt) { car.nextTyre = tyre; return true; }
  if (!car.pitArr[L] && isFinite(car.cross[L]) && canPitNow(G, car, nowT, seenT)) {
    const p = addRepair(car, pitTime(G, car));
    boxMid(car, L, nowT, p.loss);
    car.pitArr[L] = true;
    car.pitAt = L;
    car.nextTyre = tyre;
    car.pitInfo = p;
    (car.pitLaps = car.pitLaps || []).push(L);
    car.box = null;
    return true;
  }
  if (L + 1 >= R.laps) return false;                                   // next lap is the last one: no stop left to make
  car.box = tyre;
  return true;
}

function cancelBox(G, car, nowT, seenT) {
  const L = car.lap + 1;
  if (car.box) { car.box = null; return true; }
  if (car.pitAt === L) {
    if ((car.pitInfo || {}).dt || !canPitNow(G, car, nowT, seenT)) return false;   // already in the pit lane
    car.pitLaps = (car.pitLaps || []).filter((x) => x !== L);
    const was = car.pitInfo;                                         // no stop, so nothing was repaired and no penalty was served
    if (was.served) { car.pen = (car.pen || 0) + was.served; car.penServed = Math.max(0, (car.penServed || 0) - was.served); }
    if (was.repair) car.repaired = Math.max(0, (car.repaired || 0) - was.repair);
    car.cross[L] -= car.pitInfo.loss;
    if (car.sec[L]) car.sec[L][2] = +(car.sec[L][2] - car.pitInfo.loss).toFixed(3);
    car.pitArr[L] = false;
    car.pitAt = null;
    car.nextTyre = null;
    if (G.race.sc || G.race.vsc) freezeOrder(G, nowT);              // the cars behind stay behind
    return true;
  }
  return false;
}

/* ---------------- replays: the news in motion ---------------- */
// The host samples every car's track position twice a (race) second. When something happens worth showing (the start,
// overtakes, lead changes, contact, spins, failures, the finish) a short clip of the cars involved is cut from the samples.
const HL_PRI = { start: 10, finish: 10, lead: 9, contact: 8, crash: 8, divebomb: 7, restart: 6, fail: 6, duel: 5, spin: 5, puncture: 5, pass: 3 };
const HL_MAX = 18, TRAIL_DT = 0.5, TRAIL_KEEP = 60;
function carProg(R, c, t) {
  const cr = c.cross;
  if (c.dnf && t >= c.dnf.t) t = c.dnf.t;
  if (t < cr[0]) return (t - cr[0]) / R.track.base;                // still on the grid
  let L = Math.min(c.lap + 1, cr.length - 1);
  while (L > 0 && !(cr[L] <= t)) L--;
  const s0 = cr[L], e = cr[L + 1];
  if (c.dnf && t >= c.dnf.t - 1e-6 && (!isFinite(e) || e == null || e > t)) return L + Math.min(0.99, c.dnf.f ?? (t - s0) / R.track.base);
  // the lap it goes out on: drive at a steady pace to exactly where it stops (no jump back down the track)
  if (c.dnf && c.dnf.f != null && c.dnf.t > s0 && (e == null || !isFinite(e))) return L + Math.min(0.99, c.dnf.f) * clamp((t - s0) / (c.dnf.t - s0), 0, 1);
  if (e == null || !isFinite(e)) return L >= R.laps ? R.laps + Math.min(0.1, (t - s0) / R.track.base * 0.5) : L + Math.min(0.99, (t - s0) / R.track.base);
  if (c.pitArr[L + 1] && c.pure[L + 1]) {                          // a stop this lap: race pace to the pit entry, then the slow pit lane
    const b = c.bk && c.bk.L === L + 1 ? c.bk : null, E = s0 + c.pure[L + 1], tIn = bkTime(b, s0, E, 0.94);
    if (t < tIn) return L + bkRaw(b, s0, E, t);
    return L + 0.94 + 0.06 * clamp((t - tIn) / Math.max(1, e - tIn), 0, 1);
  }
  if (c.bk && c.bk.L === L + 1) return L + lapF(c, L + 1, t);
  return L + (t - s0) / Math.max(1, e - s0);
}
function recordReplay(G) {
  const R = G.race;
  if (!R.trail) { R.trail = { t: [], p: [] }; R.trailT = -TRAIL_DT; R.hlq = [{ k: 'start', t: 2, pre: 3, post: 25 }]; R.highlights = []; R.fxSeen = 0; }
  while (R.trailT + TRAIL_DT <= R.t) {                              // positions of every car
    R.trailT += TRAIL_DT;
    R.trail.t.push(+R.trailT.toFixed(2));
    R.trail.p.push(R.cars.map((c) => +carProg(R, c, R.trailT).toFixed(5)));
  }
  while (R.trail.t.length && R.trail.t[0] < R.t - TRAIL_KEEP) { R.trail.t.shift(); R.trail.p.shift(); }
  const fx = R.fx || [];
  for (; R.fxSeen < fx.length; R.fxSeen++) {                       // new things that happened on track
    const f = fx[R.fxSeen];
    if (HL_PRI[f.k] || f.k === 'divebomb') R.hlq.push({ k: f.k, id: f.id, vs: f.vs, t: f.t, pre: 12, post: 9 });
  }
  if (!R.hlFinish) {
    const fin = R.cars.filter((c) => c.status === 'fin');
    if (fin.length) { const w = fin.sort((a, b) => a.cross[R.laps] - b.cross[R.laps])[0]; R.hlFinish = true; R.hlq.push({ k: 'finish', id: w.id, t: w.cross[R.laps], pre: 16, post: 7 }); }
  }
  R.hlq = R.hlq.filter((h) => {
    if (R.t < h.t + h.post && !(R.over && R.t >= h.t)) return true;   // wait until the clip has happened
    cutClip(G, h);
    return false;
  });
}
function cutClip(G, h) {
  const R = G.race, T = R.trail, idx = T.t.map((t, i) => i).filter((i) => T.t[i] >= h.t - h.pre && T.t[i] <= h.t + h.post);
  if (idx.length < 4) return;
  const at = idx.reduce((b, i) => (Math.abs(T.t[i] - h.t) < Math.abs(T.t[b] - h.t) ? i : b), idx[0]);
  const order = R.cars.map((c) => c.id).sort((a, b) => T.p[at][b] - T.p[at][a]), posOf = (id) => order.indexOf(id) + 1;
  let k = h.k, focus = [h.id, h.vs].filter((x) => x != null);
  if (k === 'start') focus = R.cars.slice().sort((a, b) => a.grid - b.grid).slice(0, 2).map((c) => c.id);
  if ((k === 'pass' || k === 'divebomb') && posOf(h.id) === 1) k = 'lead';
  // the cars in shot: the ones involved plus whoever is close on track
  const base = T.p[at][focus[0]], near = R.cars.filter((c) => !focus.includes(c.id) && Math.abs(T.p[at][c.id] - base) < (k === 'finish' ? 0.12 : 0.05))
    .sort((a, b) => Math.abs(T.p[at][a.id] - base) - Math.abs(T.p[at][b.id] - base)).slice(0, k === 'start' ? 10 : 6).map((c) => c.id);
  const ids = [...focus, ...near];
  const own = ids.slice(0, 2).some((id) => getTeam(G, R.cars[id]).owner);
  const pri = (HL_PRI[k] || 3) + (own ? 2 : 0);
  if (R.highlights.some((x) => x.k === k && x.focus[0] === focus[0] && Math.abs(x.t0 - h.t) < 30)) return;   // same move again: once is enough
  if (k === 'duel' && R.highlights.some((x) => x.focus.length > 1 && x.focus.includes(focus[0]) && x.focus.includes(focus[1]) && Math.abs(x.t0 - h.t) < 240)) return;   // one duel clip per fight
  if (['pass', 'divebomb', 'lead'].includes(k) && R.highlights.some((x) => ['pass', 'divebomb', 'lead'].includes(x.k) && x.focus.length > 1 && x.focus.includes(focus[0]) && x.focus.includes(focus[1]) && Math.abs(x.t0 - h.t) < 400)) return;   // the same two swapping back and forth
  if (R.highlights.length >= HL_MAX) {
    const low = R.highlights.reduce((m, x) => (x.pri < m.pri ? x : m), R.highlights[0]);
    if (low.pri >= pri) return;
    R.highlights.splice(R.highlights.indexOf(low), 1);
  }
  const code = (id) => getDriver(G, R.cars[id]).code, lap = Math.max(1, Math.floor(T.p[at][focus[0]]) + 1);
  const cause = (id) => (R.cars[id].dnf ? R.cars[id].dnf.cause : '');
  const title = ({
    start: () => `Lights out at the ${R.track.gp}${R.kind === 'sprint' ? ' sprint' : ''}`,
    finish: () => `${getDriver(G, R.cars[h.id]).name} wins the ${R.track.gp}${R.kind === 'sprint' ? ' sprint' : ''}!`,
    lead: () => `${code(h.id)} takes the lead from ${code(h.vs)}`,
    pass: () => `${code(h.id)} passes ${code(h.vs)} for P${posOf(h.id)}`,
    divebomb: () => `DIVEBOMB! ${code(h.id)} lunges past ${code(h.vs)}`,
    duel: () => `Wheel to wheel: ${code(h.id)} vs ${code(h.vs)} for P${Math.max(posOf(h.id), posOf(h.vs)) - 1}`,
    restart: () => `Safety car restart: ${code(h.id)} leads them away`,
    contact: () => `Contact: ${code(h.id)} and ${h.vs != null ? code(h.vs) : '?'}`,
    crash: () => `${code(h.id)} crashes out`,
    spin: () => `${code(h.id)} spins`,
    fail: () => `${code(h.id)}: ${cause(h.id) || 'mechanical failure'}`,
    puncture: () => `Puncture for ${code(h.id)}`,
  }[k] || (() => k))();
  const frames = { t: idx.map((i) => T.t[i]), p: Object.fromEntries(ids.map((id) => [id, idx.map((i) => T.p[i][id])])) };
  if (['pass', 'divebomb', 'lead', 'contact', 'duel'].includes(k) && focus.length === 2 && frames.p[focus[1]]) {
    // Positions between lap lines are averages, so on their own the two cars can be far apart at the moment of the
    // pass or contact. Steer the attacker onto the other car: alongside then ahead for a pass, onto its gearbox for contact.
    const carLen = 5.6 / ((R.track.km || 5) * 1000), pa = frames.p[focus[0]], pv = frames.p[focus[1]], ft = frames.t, n2 = ft.length;
    const ease = (x) => { const u = clamp(x, 0, 1); return u * u * (3 - 2 * u); };
    const r0 = clamp(pa[0] - pv[0], -carLen * 22, -carLen * 3), contact = k === 'contact', orig = pa.slice();
    const atI = Math.max(0, ft.findIndex((x) => x >= h.t));
    for (let i = 0; i < n2; i++) {
      const before = ft[i] <= h.t, u = (ft[i] - ft[0]) / Math.max(0.5, h.t - ft[0]), w = (ft[i] - h.t) / Math.max(0.5, ft[n2 - 1] - h.t);
      if (contact && !before) {
        // after the hit the attacker carries on at its own pace from where the contact happened (or stays put if it's
        // out), and the other car does the same, so nobody is dragged backwards or teleported down the road
        pa[i] = +(pv[atI] - carLen * 1.05 + (orig[i] - orig[atI])).toFixed(5);
        if (pa[i] > pv[i] - carLen * 1.05 && !(R.cars[focus[1]].dnf && R.cars[focus[1]].dnf.t <= ft[i] + 0.5)) pa[i] = +(pv[i] - carLen * 1.05).toFixed(5);
        continue;
      }
      const r = before ? r0 + ((contact ? -carLen * 1.05 : k === 'duel' ? -carLen * 0.35 : 0) - r0) * ease(u) : k === 'duel' ? -carLen * 0.35 - carLen * 3 * ease(w) : carLen * 5 * ease(w);
      pa[i] = +(pv[i] + r).toFixed(5);
    }
    // nobody else sits between them at the moment it happens
    const at2 = Math.max(0, ft.findIndex((x) => x >= h.t)), lo = Math.min(pa[at2], pv[at2]) - carLen * 2, hi = Math.max(pa[at2], pv[at2]) + carLen * 2;
    for (const id of ids.slice(2)) {
      const q = frames.p[id];
      if (q[at2] > lo && q[at2] < hi) { const d = q[at2] < (lo + hi) / 2 ? lo - carLen * 2 - q[at2] : hi + carLen * 2 - q[at2]; for (let i = 0; i < n2; i++) q[i] = +(q[i] + d * ease(1 - Math.abs(ft[i] - h.t) / 6)).toFixed(5); }
    }
  }
  // speed changes are spread over a second or two (a car's sampled speed jumps at every timing line), so nothing jerks
  for (const id of ids) {
    const q = frames.p[id], c = R.cars[id], end = c.dnf ? frames.t.filter((x) => x < c.dnf.t).length : q.length;
    for (let k = 0; k < 4; k++) {
      let last = q[0];
      for (let i = 1; i < end - 1; i++) { const now = q[i]; q[i] = (last + 2 * now + q[i + 1]) / 4; last = now; }
    }
    for (let i = 0; i < q.length; i++) q[i] = +q[i].toFixed(5);
  }
  // cars only ever drive forwards, and a car that's out stays exactly where it stopped
  for (const id of ids) {
    const q = frames.p[id], c = R.cars[id];
    for (let i = 1; i < q.length; i++) {
      if (c.dnf && frames.t[i] >= c.dnf.t) { q[i] = q[i - 1]; continue; }
      if (q[i] < q[i - 1] && q[i - 1] - q[i] < 0.05) q[i] = q[i - 1];
    }
  }
  R.highlights.push({
    id: `${R.ti}-${R.kind}-${Math.round(h.t * 10)}-${k}`, k, pri, t0: +h.t.toFixed(2), lap, title, focus,
    cars: ids.map((id) => { const c = R.cars[id]; return { id, ti: c.ti, di: c.di, code: code(id), tyre: c.tyre, out: c.dnf && c.dnf.t <= h.t + h.post ? +c.dnf.t.toFixed(2) : null }; }),
    frames,
    fx: (R.fx || []).filter((f) => ids.includes(f.id) && f.t >= h.t - h.pre && f.t <= h.t + h.post).map((f) => ({ ...f, t: +f.t.toFixed(2) })),
  });
}
function saveReplays(G) {
  const R = G.race;
  if (!R.highlights) return;
  recordReplay(G);
  for (const h of R.hlq || []) cutClip(G, h);
  R.hlq = [];
  const pod = R.finishOrder.slice(0, 3).map((id) => { const c = R.cars[id], d = getDriver(G, c), t = getTeam(G, c); return { name: d.name, code: d.code, team: t.name, color: t.color, ti: c.ti }; });
  const fl = R.fastest && R.fastest.car != null ? { code: getDriver(G, R.cars[R.fastest.car]).code, t: fmtLap(R.fastest.t) } : null;
  const sess = { round: G.round, gp: R.track.gp, ti: R.ti, kind: R.kind, laps: R.laps, pod, fl, clips: R.highlights.slice().sort((a, b) => a.t0 - b.t0) };
  G.replays = [...(G.replays || []).filter((x) => x.round === G.round && x.kind !== R.kind), sess];
  // the season review keeps the best moment of every grand prix (trimmed to the cars that matter)
  if (R.kind === 'gp') {
    const BEST = { lead: 10, divebomb: 9, contact: 8, crash: 8, duel: 6, restart: 5, pass: 4, spin: 4, fail: 3, puncture: 3 };
    const best = R.highlights.filter((h) => BEST[h.k]).sort((a, b) => BEST[b.k] - BEST[a.k] || b.t0 - a.t0)[0];
    if (best) {
      const keep = new Set([...best.focus, ...best.cars.slice(0, 5).map((x) => x.id)]);
      const clip = { ...best, cars: best.cars.filter((x) => keep.has(x.id)), frames: { t: best.frames.t, p: Object.fromEntries(Object.entries(best.frames.p).filter(([id]) => keep.has(+id))) }, gp: R.track.gp, round: G.round, ti: R.ti, score: BEST[best.k] };
      G.seasonClips = [...(G.seasonClips || []).filter((x) => x.round !== G.round), clip];
    }
  }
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
  recordReplay(G);
  flagsDue(G);
  if (R.pendingFeed && R.pendingFeed.length) {               // news is told when it happens on track, not when it's worked out
    R.pendingFeed.sort((a, b) => a.at - b.at);
    while (R.pendingFeed.length && R.pendingFeed[0].at <= R.t) { const f = R.pendingFeed.shift(); feed(G, f.txt, f.k, null, f.to ?? null, f.x || null); }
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
  if (!/retired/.test(car.dnf.cause)) comm(G, /crash|spin|collision/.test(car.dnf.cause) ? 'crash' : 'failure', { a: d.name.toUpperCase() }, car.dnf.t + 0.5, (car.pos || 99) <= 8);
  R.events.push({ k: 'dnf', who: d.name, team: t.name, cause: car.dnf.cause, lap: car.lap + 1 });
  if (!/retired by the team/.test(car.dnf.cause)) camReact(G, car, crash ? 'rage' : 'sad', car.dnf.t + 1, (car.pos || 99) <= 5);
  // Real F1: a car parked in the wall usually brings out the safety car (more often on street tracks), a car that
  // stops with a failure is usually a VSC or nothing at all, and a car retired by the team just drives into the pits.
  // Every neutralisation already this race makes another one less likely.
  if (!R.sc && !R.vsc && leaderLap(R) < R.laps - 2 && !/retired/.test(car.dnf.cause)) {
    const r = Math.random() / Math.pow(0.6, R.neutral || 0), sc = R.track.sc;
    if (crash) { if (leaderLap(R) < 2 || Math.random() < 0.55 + 0.3 * sc) deploySC(G, `${d.name}'s car is in the barrier`); else deployVSC(G, `${d.name}'s car is being recovered`); }   // a first-lap crash is always a full safety car   // a crash always brings out the SC or VSC
    else if (r < 0.03 + 0.05 * sc) deploySC(G, `${d.name}'s car needs recovering`);
    else if (r < 0.22 + 0.08 * sc) deployVSC(G, `${d.name}'s car is being recovered`);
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
      R.fastest = { t: lt, car: car.id, lap: L, who: d.name };
      if (!first && team.owner !== null) feed(G, `Fastest lap for ${d.name} (${team.short}): ${fmtLap(lt)}.`, 'fl');
      if (!first && L >= R.laps - 5 && R.kind !== 'sprint') { tv(G, { k: 'fl', ti: car.ti, code: d.code, t: fmtLap(lt) }, car.cross[L] + 0.3); comm(G, 'flfight', { a: d.name, t: fmtLap(lt) }, car.cross[L] + 0.8, true); }
      if (!first && L > R.laps * 0.4 && Math.random() < 0.5) comm(G, 'fl', { a: d.name, t: fmtLap(lt) }, car.cross[L] + 1);
    }
  }
  if (car.pitAt === L && (car.pitInfo || {}).dt) {
    car.dt = Math.max(0, (car.dt || 0) - 1); car.dtServed = (car.dtServed || 0) + 1;
    feed(G, `${d.name} (${team.short}) serves the drive-through penalty.`, 'pit');
    car.pitAt = null; car.nextTyre = null; car.pitInfo = null;
  } else if (car.pitAt === L) {
    const p = car.pitInfo || {};
    if ((car.pos || 99) === 1 && !car.scArr[L]) comm(G, 'pitlead', { a: d.name, tb: TYRES[car.nextTyre || car.tyre].name.toLowerCase() + 's' }, car.cross[L] - 8);
    car.tyre = car.nextTyre || car.tyre;
    car.wear = 0; car.age = 0; car.stops++;
    if (p.err && team.owner !== null) tv(G, { k: 'wall', ti: car.ti, mood: 'pit', code: d.code }, car.cross[L] - 3);
    if (p.served && team.owner !== null) feed(G, `${d.code} sits for ${p.served} s in the box: penalty served.`, 'pit');
    if (p.repair || car.damage) { const was = p.repair || car.damage; car.damage = 0; if (team.owner) feed(G, `${d.code}: ${was}% damage repaired in the stop (+${repairTime(was).toFixed(1)} s).`, 'pit'); }
    if (!car.used.includes(car.tyre)) car.used.push(car.tyre);
    (car.stintLog = car.stintLog || []).push({ c: car.tyre, from: L });
    if (!TYRES[car.tyre].slick) car.wetUsed = true;
    car.pitAt = null; car.nextTyre = null;
    (car.pitTimes = car.pitTimes || []).push(+(p.stat || 2.5).toFixed(2));
    if (p.err) {
      const T = { wheel: `a stuck wheel nut! The rear-left won't come off`, jack: 'the front jack slips and the car is dropped late', release: 'UNSAFE RELEASE into the path of another car. 5-SECOND PENALTY', tyres: "the tyres aren't ready! The crew scramble" };
      if (p.err === 'release') car.pen += 5;
      feed(G, `PIT DRAMA for ${d.name} (${team.short}): ${T[p.err]}. ${(p.stat || 2.5).toFixed(1)} s stop.`, 'dnf');
      R.events.push({ k: 'piterr', who: d.name, team: team.name, kind: p.err, lost: +(p.lost || 0).toFixed(1) });
      (R.fx || (R.fx = [])).push({ k: 'piterr', id: car.id, t: car.cross[L] - (p.loss || 20) * 0.5 });
    } else if (team.owner !== null)
      feed(G, `${d.code} (${team.short}) pits for ${TYRES[car.tyre].name}s: ${(p.stat || 2.5).toFixed(1)} s stop${p.served ? ` (${p.served} s penalty served)` : ''}.`, 'pit');
    if (p.served && team.owner === null) feed(G, `${d.code} serves a ${p.served}-second penalty in the pit box.`, 'pit');
  }
  const lead = leaderLap(R);
  if (lead > R.leaderLap) {
    R.leaderLap = lead;
    if (car.lap === lead) car.led = (car.led || 0) + 1;              // first across the line: led this lap
    if (!R.sc && !R.vsc && lead >= 2 && lead < R.laps - 3 && Math.random() < (0.0004 + R.track.sc * 0.001) * Math.pow(0.6, R.neutral || 0)) {
      if (Math.random() < 0.5) deployVSC(G, pick(['debris on the racing line', 'a marshal recovering a bollard', 'a loose piece of bodywork']));
      else deploySC(G, pick(['debris on the track', 'a stranded car in a dangerous spot', 'barrier repairs needed']));
    }
    if (R.vsc && lead >= R.vsc.until) { R.vsc = null; vscRescale(R, Math.max(car.cross[L], R.t) + aheadT(R), 1 / 1.3); feed(G, 'VSC ending. GREEN FLAG!', 'sc'); }
    const w = wetness(R.W, lead + 1), wPrev = wetness(R.W, lead);
    if (w > 0.15 && wPrev <= 0.15) { feed(G, 'RAIN is falling! The track is getting wet.', 'rain'); comm(G, 'rain', {}, car.cross[L] + 3, true); }
    if (w <= 0.15 && wPrev > 0.15) feed(G, 'The rain has stopped and a dry line is appearing.', 'rain');
    if (R.sc && lead + 1 === R.sc.from) feed(G, 'The safety car is out and has picked up the leader. The field is bunching up behind it.', 'sc');
    if (R.sc && lead + 1 === R.sc.until && R.sc.until > R.sc.from) feed(G, 'SAFETY CAR IN THIS LAP. Get ready for the restart!', 'sc');
    if (R.sc && lead >= R.sc.until) { (R.fx || (R.fx = [])).push({ k: 'restart', id: car.id, t: car.cross[L] + 1 }); R.sc = null; R.scEnd = lead;
      if (R.night === 'cold') R.cars.forEach((x) => { if (x.status === 'run') x.coldLaps = 2; }); comm(G, 'restart', { a: d.name }, car.cross[L] + 1.5, true); feed(G, 'Safety car is in. GREEN FLAG, racing resumes!', 'sc'); }
    if (lead === R.laps - 1) feed(G, 'FINAL LAP!', 'sc');
    commentary(G, lead);
  }
  if (L >= R.laps || car.cross[L] >= R.finishT) {
    car.status = 'fin';
    R.finishOrder.push(car.id);
    const n = R.finishOrder.length, prev = n > 1 ? R.cars[R.finishOrder[n - 2]] : null;
    if (prev && n <= 10 && car.lap === prev.lap) {
      const gap = car.cross[L] - prev.cross[L];
      if (gap >= 0 && gap < 0.1) {
        tv(G, { k: 'photo', a: prev.ti, ac: getDriver(G, prev).code, b: car.ti, bc: d.code, gap: +gap.toFixed(3), pos: n - 1 }, car.cross[L] + 0.5);
        comm(G, 'photo', { a: getDriver(G, prev).name, b: d.name, g: gap.toFixed(3), p: n - 1 }, car.cross[L] + 1, 'force');
      }
    }
    if (n === 1) camReact(G, car, 'win', car.cross[L] + 1, true);
    try { liveTitle(G, R, car.cross[L]); } catch (e) { /* the celebration must never break a race */ }
    if (R.finishOrder.length === 1) {
      feed(G, `CHEQUERED FLAG! ${d.name} wins ${R.kind === 'sprint' ? 'the SPRINT ' : ''}for ${team.name}!`, 'sc'); radio(G, car, 'win');
      comm(G, 'win', { a: d.name.toUpperCase(), gp: (R.track.gp + (R.kind === 'sprint' ? ' sprint' : '')).toUpperCase(), t: team.name.toUpperCase() }, car.cross[L], 'force');
      R.commWin = { a: d.name, g: car.grid || '?' };
    } else if (R.finishOrder.length === 3 && R.commWin) {
      const [b, c] = R.finishOrder.slice(1, 3).map((id) => getDriver(G, R.cars[id]).name);
      comm(G, 'winreact', { ...R.commWin, b, c }, car.cross[L] + 2, 'force');
    }
    return;
  }
  computeLap(G, car, L + 1);
}

/* ---------------- commentary ---------------- */
// commentary: two voices. MIKE calls the action, ELLIE (a former race engineer) reads the strategy.
const VOICES = { pbp: 'MIKE', col: 'ELLIE' };
const COMM = {
  points: ['{a} goes past {b} for P{p}! Every point counts.', 'Into P{p} goes {a}, that is a big move in the fight for points.', '{a} through on {b}. P{p} now.'],
  intopts: ['{a} is INTO THE POINTS! Past {b} for P10!', 'P10 for {a}! {b} drops out of the points.', 'That move puts {a} in the points!'],
  mates: ['Team-mates at war! {a} goes past {b}, the {t} garage holds its breath.', '{a} gets the better of team-mate {b}! That will be a tense debrief.'],
  grudge: ['These two again! {a} and {b} have history, and {a} gets one over on his rival!', 'The grudge match continues: {a} past {b}! No love lost there.'],
  flfight: ['PURPLE! {a} goes fastest of all: {t}!', 'Fastest lap fight! {a} sets a {t}, the bonus point is on the line!', 'Look at the time from {a}: {t}! Purple, purple, purple!'],
  photo: ['PHOTO FINISH! {a} and {b} across the line together for P{p}! {g} seconds!', "You couldn't split them! {a} holds P{p} from {b} by {g} seconds!"],
  champ: ['{a} IS THE WORLD CHAMPION! Crosses the line and the title is theirs. {t} have done it, and the paddock erupts!',
    'THERE IT IS! {a}, WORLD CHAMPION! Nobody can catch them now. What a season, what a driver!',
    'History! {a} becomes World Champion{r}. Tears on the pit wall, fireworks over the grandstand!'],
  champt: ['{t} ARE THE CONSTRUCTORS\' WORLD CHAMPIONS! The whole factory will be celebrating tonight!',
    'The constructors\' crown goes to {t}! Every mechanic, every engineer: this one is for them.'],
  decider: ['This is it. The title decider. {a} leads {b} by {g} points, and everything comes down to this race.', 'Welcome to the championship showdown! {a} or {b}? We find out today.'],
  smoke: ['Oh no, smoke from the back of the {t}! {a} is in trouble!', "That's not good: {a} is trailing smoke. Can he nurse it home?"],
  celeb: ['A famous face in the {t} garage today: {a} is here! Will it bring them luck?'],
  n_hot: ['Marina Bay under the lights, and it is still 30 degrees out there. Fitness will decide this one late on.', 'Singapore at night: the toughest race of the year on the body. Watch for drivers fading in the last third.'],
  n_cold: ['Las Vegas under the neon, and the track is freezing. Nobody wants to be on cold tyres tonight.', 'Cold, dark and fast on the Strip. Tyre warm-up is everything here, especially after a safety car.'],
  n_night: ['Racing under the floodlights in {gp}. Cooler air, kinder tyres tonight.', '{gp} under the lights, and the cooler track should help the tyres go longer.'],
  n_dusk: ['The sun is going down over {gp}. The track will cool as we go, and the tyres will last longer at the end.', 'A sunset start in {gp}. By the chequered flag we will be racing in the dark.'],
  start: ['What a start from {a}! Up {n} places on the opening lap!', '{a} has made an absolute flyer, {n} places gained already!', 'Lights out and away we go... and {a} is the big mover, +{n} on lap one!', 'Look at {a}! Threading the needle through the first corners, {n} places up!'],
  bad: ['A nightmare opening lap for {a}, down {n} places.', '{a} has gone backwards at the start: {n} places lost. That will hurt.', 'Oh dear, {a} got swamped off the line. Down {n}.'],
  lead: ['{a} leads by {g} seconds and looks in total control.', 'A comfortable gap at the front: {a} is {g} seconds clear.', '{a} is managing this from the front, {g} seconds up the road.', 'Metronomic from {a}. {g} seconds the gap and growing.'],
  close: ['{b} is all over the back of {a} for the lead! Just {g} seconds between them!', 'The fight for the win is ON: {b} is {g} seconds behind {a}!', '{a} under real pressure now, {b} within {g}!'],
  battle: ['Great battle for P{p}: {b} is {g} seconds behind {a}.', 'Keep an eye on P{p}, {b} is hunting {a} down. Gap: {g}.', '{a} is defending hard for P{p}, {b} is right there.', 'P{p} is the fight to watch: {a} and {b}, {g} apart.'],
  tyres: ['{a} is on {ta} that are {aa} laps old, {b} has fresh {tb}. That tyre offset could decide it.', 'Tyre offset alert: {a} on old {ta}, {b} on {tb} only {ab} laps old. {b} should have the grip.', 'Look at the tyre ages: {aa} laps for {a}, {ab} for {b}. Advantage {b}.'],
  half: ['We are at half distance. {a} leads, {b} is second, {c} third.', 'Halfway through and it is {a} from {b} and {c}. Plenty still to play for.'],
  five: ['Five laps to go! Can anyone stop {a}?', 'Five laps left. {a} leads, {b} needs a miracle.', 'Five to go. The tension is building at the front.'],
  sc: ['The safety car has bunched them up. {a} will have to do it all again at the restart.', "That safety car has wiped out {a}'s lead. Game on."],
  leadchange: ['{a} GOES PAST {b}! WE HAVE A NEW LEADER!', 'AND {a} TAKES THE LEAD! What a move on {b}!', 'INTO THE LEAD! {a} gets it done on {b}!', '{a} sweeps by {b}... {a} LEADS THE GRAND PRIX!'],
  podium: ['{a} through on {b}, and that is a move for a podium spot!', 'Up into P{p} goes {a}, {b} has no answer.'],
  contact: ['CONTACT! {a} and {b} have touched!', 'Oh, they have banged wheels! {a} and {b}!', 'That was too close. {a} into {b}!'],
  crash: ["{a} IS IN THE WALL! That's the end of {a}'s race!", 'OH NO! {a} has crashed out!', 'BIG MOMENT for {a}... and it is over. Into the barrier.', '{a} has lost it! Race over for {a}.'],
  failure: ["Smoke from the back of {a}'s car! Something has let go.", "{a} is slowing... and parking it. That's a failure."],
  scout: ["SAFETY CAR! SAFETY CAR! The race is neutralised.", "Here's the safety car. Strategy calls on the pit wall, everyone!", "That brings out the safety car. Cheap pit stop, anyone?"],
  vsc: ['Virtual safety car. Everybody slow down.', "It's a VSC: delta times on, no overtaking."],
  restart: ['GREEN FLAG! {a} gets the restart away!', 'And we are racing again! {a} bolts at the restart!', 'Safety car in, here we go! {a} leads them away!'],
  fl: ['Purple sector after purple sector, {a} sets the fastest lap: {t}.', 'Fastest lap for {a}, a {t}. The tyres are working.', '{a} lights up the timing screens: {t}.'],
  pitlead: ['The leader {a} pits! Fresh {tb} for the run to the end.', '{a} dives into the pits from the lead. Will the undercut work for the cars behind?', "{a} is in! Let's see where {a} comes out."],
  rain: ["It's starting to rain! This changes everything.", 'Spots of rain on the visors. Inters at the ready?', "Here comes the rain! Who gambles first?"],
  final: ['FINAL LAP! {a} leads, {g} seconds to {b}!', 'Last lap! One more lap for {a}!', 'The white flag... sorry, wrong sport. FINAL LAP! {a} leads!'],
  win: ["AND IT'S {a}! {a} WINS THE {gp}!", 'CHEQUERED FLAG! {a} WINS THE {gp} FOR {t}!', '{a} crosses the line... VICTORY at the {gp}!'],
  winreact: ['What a drive from {a}. Started P{g}, and {b} and {c} complete the podium.', 'A superb win for {a}. {b} second, {c} third.', '{a} was simply untouchable. {b} and {c} join on the podium.'],
};
function say(G, voice, txt, at, big) {
  const R = G.race; if (!R || !txt) return;
  const now = at ?? R.t;
  if (!big && R.commT != null && Math.abs(now - R.commT) < 8) return;   // they don't talk over each other
  if (big && big !== 'force' && R.commT != null && Math.abs(now - R.commT) < 1.5) return;
  R.commT = now;
  feed(G, `🎙️ ${VOICES[voice]}: ${txt}`, 'comm', at);
}
function comm(G, kind, o, at, big, voice) {
  const L = COMM[kind]; if (!L) return;
  const txt = pick(L).replace(/\{(\w+)\}/g, (m, x) => (o[x] != null ? o[x] : m));
  say(G, voice || (['tyres', 'half', 'fl', 'pitlead', 'rain', 'winreact', 'lead', 'sc'].includes(kind) ? 'col' : 'pbp'), txt, at, big);
}
function commentary(G, lead) {
  const R = G.race;
  if (lead < 1 || lead >= R.laps || (R.commLap != null && lead - R.commLap < 2 && lead !== R.laps - 1)) return;
  // the order and gaps as the cars cross the line on this lap (lapped cars aside)
  const run = R.cars.filter((c) => !c.dnf && c.status !== 'dnf' && isFinite(c.cross[lead])).sort((a, b) => a.cross[lead] - b.cross[lead]);
  if (run.length < 3) return;
  const nm = (c) => getDriver(G, c).name, gap = (a, b) => Math.max(0, b.cross[lead] - a.cross[lead]);
  const fill = (k, o) => ({ k, o });
  let line = null;
  if (lead === 1) {
    if (R.night) comm(G, 'n_' + R.night, { gp: R.track.gp.replace(' GP', '') }, run[0].cross[1] - 3, true, 'col');
    const moves = run.map((c, i) => ({ c, d: (c.grid || i + 1) - (i + 1) })).sort((a, b) => b.d - a.d);
    if (moves[0].d >= 3) line = fill('start', { a: nm(moves[0].c), n: moves[0].d });
    else { const w = moves[moves.length - 1]; if (w.d <= -4) line = fill('bad', { a: nm(w.c), n: -w.d }); }
  } else if (lead === Math.floor(R.laps / 2) && R.laps >= 8) line = fill('half', { a: nm(run[0]), b: nm(run[1]), c: nm(run[2]) });
  else if (lead === R.laps - 5) line = fill('five', { a: nm(run[0]), b: nm(run[1]) });
  else if (R.sc && lead + 1 === R.sc.from) line = fill('sc', { a: nm(run[0]) });
  else if (Math.random() < 0.55) {
    const g1 = gap(run[0], run[1]), pairs = [];
    for (let i = 1; i < Math.min(run.length, 12); i++) { const g = gap(run[i - 1], run[i]); if (g < 1.2 && g > 0.05) pairs.push({ i: i + 1, g }); }
    const b2 = pairs.sort((a, b) => a.g - b.g)[0];
    if (g1 < 1.2) line = fill('close', { a: nm(run[0]), b: nm(run[1]), g: g1.toFixed(1) });
    else if (b2 && Math.random() < 0.6) {
      const a = run[b2.i - 2], b = run[b2.i - 1];
      line = Math.abs(a.age - b.age) >= 10 && Math.random() < 0.5 ? fill('tyres', { a: nm(a), b: nm(b), ta: TYRES[a.tyre].name + 's', tb: TYRES[b.tyre].name + 's', aa: a.age, ab: b.age }) : fill('battle', { a: nm(a), b: nm(b), p: b2.i, g: b2.g.toFixed(1) });
    } else if (g1 > 4) line = fill('lead', { a: nm(run[0]), g: g1.toFixed(1) });
  }
  if (lead === R.laps - 1 && run[1]) line = fill('final', { a: nm(run[0]), b: nm(run[1]), g: gap(run[0], run[1]).toFixed(1) });
  if (!line) return;
  R.commLap = lead;
  comm(G, line.k, line.o, undefined, line.k === 'final');
}

/* ---------------- morale ---------------- */
// low / medium / high; a win or a podium run lifts it for a couple of races, being forced to give up a place drops it
function updateMorale(G, rows) {
  for (const t of G.teams) for (const d of t.drivers) {
    if (d.moraleRaces > 0) { d.moraleRaces--; if (d.moraleRaces === 0) d.morale = 'med'; }
  }
  for (const r of rows) {
    const d = G.teams[r.ti].drivers[r.di];
    d.form = [...(d.form || []), r.dnf ? 99 : r.pos].slice(-3);
    const podiumRun = d.form.length >= 2 && d.form.slice(-2).every((x) => x <= 3);
    if (r.pos === 1 && !r.dnf) { d.morale = 'high'; d.moraleRaces = 2; }
    else if (podiumRun && d.morale !== 'low') { d.morale = 'high'; d.moraleRaces = 2; }
  }
}

/* ---------------- news ---------------- */
const NEWS_FUN = [
  (G, w) => ['Paddock gossip', `${w.team} mechanics celebrate by stealing the hospitality chef's last croissants. Again.`],
  (G, w) => ['Off track', `Fans spot ${w.name} trying to parallel park a road car. It took six attempts. "Still faster than our pit stops," says a rival.`],
  (G, w) => ['Social media', `${w.name}'s post-race selfie crashes the paddock wifi. Team principal "not amused, but also in the photo".`],
  (G, w) => ['Rumour mill', 'A team boss was heard saying "we are not under pressure" for the 47th time this season.'],
  (G, w) => ['Paddock life', 'The weather app used by every team has been sacked. It is replaced by a man who licks his finger and holds it up.'],
];
function makeNews(G, R, rows) {
  const gp = R.track.gp + (R.kind === 'sprint' ? ' Sprint' : ''), out = [], add = (tag, title, body) => out.push({ r: G.round + 1, gp, tag, title, body, at: Date.now() });
  const w = rows[0], ev = R.events || [];
  add('RESULT', `${w.name} wins the ${gp}`, `${w.name} (${w.team}) takes the chequered flag${rows[1] ? ` ahead of ${rows[1].name}${rows[2] ? ` and ${rows[2].name}` : ''}` : ''}. Started P${w.grid}.`);
  const gains = rows.filter((r) => !r.dnf).map((r) => ({ r, g: r.grid - r.pos })).sort((a, b) => b.g - a.g)[0];
  if (gains && gains.g >= 4) add('HIGHLIGHT', `Charge of the day: ${gains.r.name} +${gains.g} places`, `From P${gains.r.grid} to P${gains.r.pos} for ${gains.r.team}.`);
  const upset = rows.slice(0, 3).find((r) => perfRank(G, r.ti) >= 6 && !r.dnf);
  if (upset) add('UPSET', `${upset.team} on the podium!`, `${upset.name} drags a midfield car to P${upset.pos}. Nobody saw that coming.`);
  const leads = ev.filter((e) => e.k === 'lead');
  if (leads.length) add('HIGHLIGHT', `${leads.length} lead change${leads.length > 1 ? 's' : ''}`, leads.slice(0, 3).map((e) => `Lap ${e.lap}: ${e.who} takes the lead from ${e.vs}.`).join(' '));
  for (const e of ev.filter((e) => e.k === 'divebomb').slice(0, 2)) add('HIGHLIGHT', `Divebomb! ${e.who} on ${e.vs}`, `A late lunge on lap ${e.lap} and it sticks. Bold, brave, borderline.`);
  for (const e of ev.filter((e) => e.k === 'doublednf')) add('DRAMA', `${e.who} and ${e.vs} take each other out`, e.rivals ? 'The rivalry boils over again. Expect a frosty press conference.' : 'Two cars, one corner, zero points.');
  for (const e of ev.filter((e) => e.k === 'contact' && e.pen)) add('PENALTY', `${e.pen}-second penalty for ${e.who}`, `The stewards blame ${e.who} for contact with ${e.vs}.`);
  const dnfs = ev.filter((e) => e.k === 'dnf');
  if (dnfs.length) add('DNF', `${dnfs.length} retirement${dnfs.length > 1 ? 's' : ''}`, dnfs.map((e) => `${e.who} (${e.cause})`).join(', ') + '.');
  for (const e of ev.filter((e) => e.k === 'refuse' || e.k === 'forced').slice(0, 2)) add('DRAMA', e.k === 'refuse' ? `${e.who} ignores team orders` : `${e.who} forced to give way to ${e.mate}`, e.k === 'refuse' ? `${e.team} asked, ${e.who} said no. Awkward debrief incoming.` : `${e.who} is not happy. Morale has taken a hit.`);
  if (ev.some((e) => e.k === 'sc' || e.k === 'vsc')) add('RACE', 'Safety car shakes things up', 'Cheap pit stops under caution reshuffled the order.');
  const mistakes = ev.filter((e) => e.k === 'mistake' && e.kind === 'spin');
  if (mistakes.length) add('HIGHLIGHT', `Spin for ${mistakes[0].who}`, `${mistakes[0].who} looped it on lap ${mistakes[0].lap} and lost ${mistakes[0].lost.toFixed(1)} s.`);
  for (const e of ev.filter((e) => e.k === 'failure').slice(0, 2)) add('DNF', `${e.part} failure for ${e.who}`, `${e.team}'s ${e.part} gave up at ${e.wear}% worn. Somebody should have swapped it.`);
  for (const e of ev.filter((e) => e.k === 'gridpen').slice(0, 2)) add('PENALTY', `${e.who}: ${e.pen === 'pit lane' ? 'pit lane start' : `${e.pen}-place grid penalty`}`, `${e.team} went over the engine allocation.`);
  const pe = ev.filter((e) => e.k === 'piterr').sort((a, b) => b.lost - a.lost)[0];
  if (pe) add('HIGHLIGHT', `Pit stop nightmare for ${pe.who}`, { wheel: 'A stuck wheel nut', jack: 'A slipping front jack', release: 'An unsafe release and a 5-second penalty', tyres: "Tyres that weren't ready" }[pe.kind] + ` cost ${pe.team} ${pe.lost.toFixed(1)} s.`);
  if (Math.random() < 0.6) { const [tag, body] = pick(NEWS_FUN)(G, w); add('FUN', tag, body); }
  return out;
}

/* ---------------- liveries ---------------- */
const LIVERY_PATTERNS = ['classic', 'stripes', 'split', 'chevron', 'fade', 'band', 'sash', 'pinstripe', 'halves', 'arrow', 'lightning', 'checker', 'tricolour', 'flames', 'gulf', 'carbon', 'wave', 'diamond', 'stars', 'camo', 'retro', 'splatter'];
const LIVERY_FINISH = ['gloss', 'matte', 'chrome', 'pearl'];
function setLivery(G, ti, L) {
  const t = G.teams[ti], hex = (x) => /^#[0-9a-f]{6}$/i.test(x);
  if (L && L.reset) { delete t.livery; return true; }                // back to the team's original colours
  if (!L || !LIVERY_PATTERNS.includes(L.pattern) || ![L.body, L.accent, L.accent2].every(hex)) return false;
  t.livery = { pattern: L.pattern, body: L.body, accent: L.accent, accent2: L.accent2, wing: hex(L.wing) ? L.wing : null, finish: LIVERY_FINISH.includes(L.finish) ? L.finish : 'gloss', num: hex(L.num) ? L.num : null };
  return true;
}

// helmets: pattern, three colours, visor and race number, for each driver
const HELMET_PATTERNS = ['stripe', 'halo', 'split', 'chevron', 'flame', 'stars', 'dots', 'wave'];
function defaultHelmet(t, d) {
  const h = hash(d.name || 'x');
  return { p: HELMET_PATTERNS[h % HELMET_PATTERNS.length], c1: h % 3 === 0 ? '#ffffff' : t.body || t.color, c2: t.accent2 || '#ffffff', c3: t.accent || '#111111', v: ['#1a1a1a', '#3a2a7a', '#7a4a00', '#0f3d4d'][h % 4], n: d.num || (h % 98) + 2 };
}
function setHelmet(G, ti, di, H) {
  const t = G.teams[ti], d = t && t.drivers[di], hex = (x) => /^#[0-9a-f]{6}$/i.test(x);
  if (!d || !H || !HELMET_PATTERNS.includes(H.p) || ![H.c1, H.c2, H.c3, H.v].every(hex)) return false;
  d.helmet = { p: H.p, c1: H.c1, c2: H.c2, c3: H.c3, v: H.v, n: clamp(Math.round(+H.n || 0), 0, 99) };
  return true;
}

/* ---------------- team radio ---------------- */
const RADIO = {
  good: ['This car is on rails today!', 'The balance is perfect, mega job guys.', 'What a car! Keep it coming.', 'Smooth operator... the car feels amazing.', 'I can push everywhere, this is fun!'],
  bad: ['No grip, no grip! The rear is all over the place.', 'This car is undriveable today.', "I'm a passenger here, the car is just sliding.", 'The power... I have no power on the straights!', 'Honestly, this feels like a GP2 car.'],
  tyres: ['These tyres are gone, mate.', 'The tyres are dead, I have nothing left.', 'Rears are overheating, box soon?', "I can't hold this pace on these tyres."],
  damage: ['I think the front wing is damaged, heavy understeer.', 'Something broke on that kerb, the car feels weird.', 'Floor damage! I am losing downforce everywhere.'],
  win: ['YES! YES! YES! Get in there!', 'Simply lovely, thank you guys!', 'WE DID IT! What a race!', 'Get in there, lads!'],
  pass: ['Easy, easy.', 'Bye bye!', 'Get in there!', 'He left the door open.'],
  passed: ['He just divebombed me!', 'Did you see that? He pushed me off!', 'Leave me alone, I know what I am doing.', 'What was that? Unbelievable.'],
};
function radio(G, car, kind, at) {
  const R = G.race, t = getTeam(G, car), d = getDriver(G, car);
  if (!t.owner || !RADIO[kind]) return;
  const now = at ?? R.t;
  if (car.radioAt && now - car.radioAt < 120 && kind !== 'win') return;    // not chatty: one message every couple of minutes
  car.radioAt = now;
  const msg = pick(RADIO[kind]);
  car.radioMsg = msg;
  feed(G, `📻 ${d.code}: ${msg}`, 'radio', at);
}

/* ---------------- what everyone sees ---------------- */
function progress(c, t) {
  if (c.status === 'fin') return c.lap;
  if (c.status === 'dnf') return c.dnfLap + c.dnf.f;
  const L = c.lap + 1, s = c.cross[L - 1], e = c.cross[L];
  if (c.dnf && t >= c.dnf.t) return c.lap + c.dnf.f;
  const dur = c.pitArr[L] ? c.pure[L] : e - s;
  let f = !c.pitArr[L] && isFinite(e) && c.bk && c.bk.L === L ? lapF(c, L, t) : (t - s) / Math.max(1, isFinite(dur) ? dur : c.pure[L]);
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
      ti: R.ti, laps: R.laps, lap: 0, t: 0, night: R.night, temp: R.temp0, speed: R.speed, paused: false, countdown: R.countdown, over: false, sc: false, kind: R.kind, minStops: R.minStops,
      w: +R.W.w0.toFixed(2), forecast: R.W.forecast, fastest: null,
      cars: grid.map((c) => { const d = getDriver(G, c); return { id: c.id, ti: c.ti, di: c.di, code: d.code, name: d.name, pos: c.grid, grid: c.grid, qpos: c.qpos, gridPen: c.gridPen || 0, penN: c.penN || (c.pitlane ? 3 : Math.round((c.gridPen || 0) / 5)), pitlane: !!c.pitlane, comp: compView(G, c), tyre: c.tyre, fuel: c.fuel, auto: c.auto, ovr: ovrOf(d), home: isHome(getTeam(G, c), d, R.track.gp), q: c.q, qElim: c.qElim, qgap: c.q != null && grid[0].q != null ? +(c.q - grid[0].q).toFixed(3) : null }; }),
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
      drs: !!c.drs && c.status === 'run', order: c.order || null, led: c.led || 0, tl: c.tl || 0, soc: c.soc != null ? Math.round(c.soc) : null, ers: c.ers || 'bal', ot: !!c.ot, otAvail: !!c.otAvail, otArm: c.otArm !== false, clip: !!c.clip, en: c.en || null, ersAuto: !!c.ersAuto, react: c.react || null, comp: compView(G, c), pitlane: !!c.pitlane, gridPen: c.gridPen || 0, damage: c.damage || 0, pen: c.pen || 0, fuelLeft: c.fuelLeft, morale: d.morale || 'med', ovr: ovrOf(d), home: isHome(tm, d, R.track.gp), radioMsg: c.radioMsg || null, tyre: c.tyre, wear: +c.wear.toFixed(3), w0: +(c.w0 ?? 0).toFixed(3), age: c.age, stops: c.stops, mode: c.mode, auto: c.auto, df: c.df,
      sec: c.sec[L] || null, lsec: c.sec[L - 1] || null, bsec: c.bsec, pst: c.pitArr[L] && c.pitInfo ? +c.pitInfo.stat.toFixed(2) : null, po: !!c.pitArr[L - 1],
      box: c.pitAt === L ? c.nextTyre : c.box, boxLap: c.pitAt === L ? L : c.box ? L + 1 : null,
      last: c.last, best: c.best, used: c.used, wetUsed: c.wetUsed,
      gap: i === 0 ? (c.status === 'fin' ? 'WINNER' : 'LEADER') : c.status === 'dnf' ? 'DNF' : gapText(c, leader, pr.get(c.id), pr.get(leader.id)),
      int: i === 0 || c.status === 'dnf' ? '' : gapText(c, order[i - 1], pr.get(c.id), pr.get(order[i - 1].id)),
      advice: tm.owner !== null ? adviceFor(G, c) : null,
      bk: c.bk && c.bk.L === L ? [+c.bk.T.toFixed(3), +c.bk.f.toFixed(4)] : null,
      dt: c.dt || 0, pen: c.pen || 0, appealed: !!c.appealed, sl: d.sl || 0, sub: d.sub || null, limp: c.limp ? c.limp.loss : 0, trait: traitOf(d),
      eng: tm.owner !== null ? engineerRadio(G, c) : null,
    };
  });
  const lead = Math.min(R.laps, R.leaderLap + (R.finishOrder.length ? 0 : 1));
  return {
    ti: R.ti, laps: R.laps, lap: lead, t, speed: R.speed, paused: R.paused, countdown: R.countdown, over: R.over, lights: R.lights > 0 ? +R.lights.toFixed(2) : 0,
    temp: trackTemp(R, leaderLap(R) + 1), sc: !!R.sc, scCar: !!R.sc && leaderLap(R) + 1 >= R.sc.from, scFrom: R.sc ? R.sc.from : null, vsc: !!R.vsc, kind: R.kind, minStops: R.minStops, wprof: wetProfile(R.W, Math.max(1, lead)).map((x) => +x.toFixed(2)), wnext: wetProfile(R.W, Math.max(1, lead) + 3).map((x) => +x.toFixed(2)), cell: R.W.cell && R.W.rain ? { c: +((R.W.cell.c + R.W.cell.drift * Math.max(1, lead) + 10) % 1).toFixed(3), width: R.W.cell.width, full: R.W.cell.full } : null,
    w: +wetness(R.W, Math.max(1, lead)).toFixed(2), forecast: R.W.forecast, fastest: R.fastest, bsec: R.bsec || [null, null, null], cars,
    fx: (R.fx || []).filter((f) => f.t > t - 12).slice(-40).map((f) => ({ ...f, t: +f.t.toFixed(2) })),
  };
}

function compView(G, c) {
  const sc = seatComp(G, c);
  if (!sc) return null;
  const w = Object.fromEntries(PART_KEYS.map((k) => [k, Math.round(fitted(sc, k).w)]));
  return { w, max: Math.max(...Object.values(w)), mode: sc.mode, risk: +compHazard(G, c).toFixed(2), up: PART_KEYS.filter((k) => fitted(sc, k).up).length, power: +compPower(G, c).toFixed(1) };
}
// the pit wall's call, as your engineer sees it: right engAcc of the time (62-75%), the same answer all lap
function gatedCall(G, c) {
  const R = G.race, L = c.lap + 1, truth = engineerCall(G, c, L), acc = engAcc(G, c);
  const ok = prand(((R.W && R.W.seed) || 3) + c.id * 101 + L * 7) < acc;
  if (ok) return { call: truth, ok };
  const left = R.laps - L + 1;
  if (truth) return { call: null, ok };                                          // wrongly tells you to stay out
  if (left <= 2) return { call: null, ok };
  const w = wetness(R.W, L + 1);
  return { call: { box: w > 0.12 && TYRES[c.tyre].slick ? 'I' : !TYRES[c.tyre].slick ? dryChoice(G, c, left) : dryChoice(G, c, left), why: w > 0.12 || !TYRES[c.tyre].slick ? 'weather' : 'tyres' }, ok };
}
function engineerRadio(G, c) {
  const R = G.race;
  if (!R || G.phase !== 'race' || c.status !== 'run') return null;
  const L = c.lap + 1;
  if (c.engCache && c.engCache.L === L && c.engCache.box === (c.box || c.pitAt)) return c.engCache.v;
  const d = getDriver(G, c), t = getTeam(G, c), g = gatedCall(G, c), rad = radar(R, L), now = wetLabel(wetness(R.W, L));
  const msgs = [];
  const wx = rad.find((x) => x.label !== now);
  msgs.push({ k: 'weather', txt: wx ? `Radar: ${wx.label.toLowerCase()} expected around lap ${wx.lap}. Track is ${now.toLowerCase()} now.` : `Radar: ${now.toLowerCase()} for the next 5 laps.` });
  if (g.call) msgs.push({ k: 'strat', box: g.call.box, txt: g.call.why === 'weather' ? `Box, box. ${TYRES[g.call.box].name}s are the tyre now.` : g.call.why === 'sc' ? `Safety car, cheap stop. Box for ${TYRES[g.call.box].name}s.` : `Box this lap for ${TYRES[g.call.box].name}s.` });
  else msgs.push({ k: 'strat', box: null, txt: (c.box || c.pitAt === L) ? 'Copy, we are boxing.' : 'Stay out, stay out. Current tyres are the right call.' });
  const tt = Math.round(86 + (trackTemp(R, L) - 35) * 0.6 + ({ push: 8, normal: 0, save: -7 }[c.mode || 'normal'] || 0) + (c.age === 0 ? -18 : 0) + (c.wear || 0) * 12);
  msgs.push({ k: 'driver', txt: `${d.code}: tyres ${Math.round((1 - c.wear) * 100)}% left, carcass ~${tt}°C${tt > 110 ? ' (overheating)' : tt < 88 ? ' (too cold)' : ''}. ${c.dt ? 'Drive-through pending! ' : c.pen ? `${c.pen}s penalty pending. ` : ''}` });
  const v = { msgs, acc: Math.round(engAcc(G, c) * 100), eng: (t.re || [])[c.di] || 'Team race engineer', radar: rad };
  c.engCache = { L, box: c.box || c.pitAt, v };
  return v;
}
function adviceFor(G, c) {
  const R = G.race;
  if (c.status === 'fin') return 'Chequered flag. Car home.';
  if (c.status === 'dnf') return 'Car retired.';
  if (G.phase !== 'race') return '';
  const L = c.lap + 1, left = R.laps - L + 1;
  if (c.pitAt === L) return `Boxing at the end of this lap for ${TYRES[c.nextTyre].name}s.`;
  if (c.box) return `Boxing at the end of next lap for ${TYRES[c.box].name}s.`;
  const call = gatedCall(G, c).call;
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
  if (G.race && G.race.highlights) saveReplays(G);
  const R = G.race;
  for (const c of R.cars) {
    if (c.dt > 0) { c.pen = (c.pen || 0) + 25 * c.dt; c.dtUnserved = c.dt; c.dt = 0; }      // never served: 25 s added at the flag
    const d = getDriver(G, c), t = getTeam(G, c);
    const secs = (c.penServed || 0) + (c.pen || 0) - 25 * (c.dtUnserved || 0), pts = Math.min(6, Math.round(secs / 2.5) + 3 * ((c.dtServed || 0) + (c.dtUnserved || 0)));
    if (pts > 0 && !d.sub) {
      d.sl = (d.sl || 0) + pts;
      if (t.owner) feed(G, `📋 ${d.name}: +${pts} superlicence penalty point${pts > 1 ? 's' : ''} (${d.sl}/10).`, 'pit');
      if (d.sl >= 10 && !d.banNext) { d.banNext = true; feed(G, `⛔ ${d.name} reaches ${d.sl} penalty points: BANNED for the next race.`, 'dnf'); }
    }
    const crash = c.dnf && /crash|collision|spin/.test(c.dnf.cause || ''), dmg = (c.repaired || 0) + (c.damage || 0);
    const bill = +((crash ? 2.5 : 0) + dmg * 0.03).toFixed(1);                     // repair bill: paid from the bank, not from the budget cap
    if (bill >= 0.3) { t.money = +(t.money - bill).toFixed(1); c.bill = bill; if (t.owner) feed(G, `💸 ${t.name}: $${bill}M repair bill for ${d.code}'s car (not counted against the budget cap).`, 'pit'); }
  }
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
  const sprint = R.kind === 'sprint';
  const rows = cls.map((c, i) => {
    const d = getDriver(G, c), t = getTeam(G, c), classified = c.status === 'fin' && !c.dsq;
    let pts = classified ? (sprint ? SPRINT_PTS[i] || 0 : i < 10 ? PTS[i] : 0) : 0;
    const fl = !sprint && R.fastest.car === c.id && i < 10 && classified && !rule(G, 'noFL', false);
    if (fl) pts += 1;
    d.points += pts; t.points += pts;
    if (!sprint && i === 0) d.wins++;
    if (!sprint && i < 3 && classified) d.podiums++;
    const gap = c.dsq ? 'DSQ (no pit stop)' : i === 0 ? fmtLap(c.total) : c.status === 'dnf' ? `DNF (${c.dnf.cause})`
      : c.lap < winner.lap ? `+${winner.lap - c.lap} lap${winner.lap - c.lap > 1 ? 's' : ''}` : `+${(c.total + c.pen - winner.total - winner.pen).toFixed(3)}`;
    return { pos: i + 1, id: c.id, ti: c.ti, di: c.di, code: d.code, name: d.name, team: t.name, color: t.color, grid: c.grid,
      gap, pts, fl, stops: c.stops, pen: c.pen, best: c.best, dnf: c.status === 'dnf' || !!c.dsq, dsq: !!c.dsq, damage: c.damage || 0,
      passes: c.passes || 0, inc: c.inc || 0, led: c.led || 0, qpos: c.qpos || c.grid, pits: c.pitTimes || [], cause: c.dnf ? c.dnf.cause : null, comp: !!(c.dnf && c.dnf.comp) };
  });
  if (sprint) {                                           // sprint: points only, then on to the grand prix qualifying
    G.results = { round: G.round, ti: R.ti, rows, money: {}, sprint: true, fastest: null };
    try { titleCheck(G, R); } catch (e) { /* ignore */ }
    G.lastSprint = { round: G.round, pts: Object.fromEntries(rows.map((r) => [r.code, r.pts])) };
    saveSprint(G, R, rows);
    G.news = [...makeNews(G, R, rows), ...(G.news || [])].slice(0, 80);
    G.phase = 'results'; G.ready = {};
    return;
  }
  updateMorale(G, rows);
  boardReview(G, rows);
  for (const t of G.teams) { t.objPaid = 0; if (t.owner !== null) checkObjective(G, t, rows); }
  const money = {};
  for (const t of G.teams) {
    const pts = rows.filter((r) => r.ti === t.i).reduce((s, r) => s + r.pts, 0);
    const earn = +(3 + (t.tier ?? 5) * 0.35 + pts * 0.2).toFixed(1);
    const sp = sponsorPay(G, t, rows), sal = salaries(t);
    t.money = +(t.money + earn + sp.total - sal.total).toFixed(1);
    money[t.i] = { pts, earn, sponsor: sp.total, sponsorLines: sp.lines, costs: sal.total };
    t.ledger.push({ r: G.round + 1, prize: earn, sponsors: sp.base, bonus: sp.bonus, obj: t.objPaid || 0, staff: sal.staff, drivers: sal.drivers, spent: t.spentRound || 0, fines: t.finesRound || 0 });
    t.finesRound = 0;
    if (t.ledger.length > 30) t.ledger.shift();
    t.spentRound = 0;
    if (t.owner === null) aiSpend(G, t);   // AI teams earn and spend under the same rules as players
  }
  for (const t of G.teams) if (t.obj) money[t.i].obj = { txt: t.obj.txt, done: t.obj.done, reward: t.obj.reward };
  G.results = { round: G.round, ti: R.ti, rows, money, fastest: R.fastest.car != null ? { code: getDriver(G, R.cars[R.fastest.car]).code, t: R.fastest.t } : null };
  for (const r of rows) { const d = G.teams[r.ti].drivers[r.di]; if (d) { d.ledS = (d.ledS || 0) + (r.led || 0); d.ledC = (d.ledC || 0) + (r.led || 0); } }
  const w = rows[0], wc = R.cars[w.id];
  if (w && !w.dnf && wc.qpos === 1 && R.fastest.car === w.id) {                     // pole, win, fastest lap (+ led every lap)
    const d = G.teams[w.ti].drivers[w.di], slam = (w.led || 0) >= R.laps;
    G.results.slam = { name: w.name, code: w.code, team: w.team, kind: slam ? 'GRAND SLAM' : 'HAT-TRICK', led: w.led, laps: R.laps };
    if (slam) { d.slamsS = (d.slamsS || 0) + 1; d.slamsC = (d.slamsC || 0) + 1; } else { d.hatS = (d.hatS || 0) + 1; d.hatC = (d.hatC || 0) + 1; }
    G.news = [{ r: G.round + 1, gp: R.track.gp, tag: 'HIGHLIGHT', title: slam ? `GRAND SLAM for ${w.name}!` : `Hat-trick for ${w.name}`,
      body: slam ? `Pole position, the win, fastest lap and every one of the ${R.laps} laps led. The perfect weekend for ${w.team}.` : `Pole, the win and fastest lap at the ${R.track.gp}. He led ${w.led} of ${R.laps} laps.`, at: Date.now() }, ...(G.news || [])].slice(0, 80);
  }
  G.news = [...makeNews(G, R, rows), ...(G.news || [])].slice(0, 80);
  const sp = G.lastSprint && G.lastSprint.round === G.round ? G.lastSprint.pts : {};
  G.history.push({ ti: R.ti, round: G.round, winner: rows[0].code, wteam: rows[0].team, events: R.events.filter((e) => ['piterr', 'gridpen', 'failure', 'contact', 'doublednf', 'mistake', 'puncture'].includes(e.k)).length,
    rows: rows.map((r) => ({ id: r.id, ti: r.ti, di: r.di, code: r.code, pos: r.pos, pts: r.pts + (sp[r.code] || 0), st: r.dsq ? 2 : r.dnf ? 1 : 0, g: r.grid, q: r.qpos, s: r.stops, pa: r.passes, inc: r.inc, pit: r.pits, pen: r.pen, fl: r.fl ? 1 : 0, comp: r.comp ? 1 : 0, led: r.led || 0, gap: r.gap })) });
  try { postRace(G, R, rows); } catch (e) { /* stories must never break a race */ }
  try { titleCheck(G, R); } catch (e) { /* ignore */ }
  for (const r of rows) { const d = G.teams[r.ti].drivers[r.di]; if (d) { d.careerStarts = (d.careerStarts || 0) + 1; d.careerPts = (d.careerPts || 0) + r.pts; if (r.pos === 1 && !r.dnf) d.careerWins = (d.careerWins || 0) + 1; if (r.pos <= 3 && !r.dnf) d.careerPod = (d.careerPod || 0) + 1; } }
  G.results.charts = raceCharts(G, R);
  if (!sprint) { scorePredictions(G, rows); updateReputation(G, R, rows); }
  rateDrivers(G, rows);
  makePress(G, R, rows);
  makeDotd(G, rows);
  G.phase = 'results';
  G.ready = {};
}

// post-race charts: every car's lap times, position at the end of each lap, gap to the leader and tyre stints
function raceCharts(G, R) {
  const laps = Math.max(...R.cars.map((c) => c.lap));
  const pos = R.cars.map(() => []), gap = R.cars.map(() => []);
  for (let L = 1; L <= laps; L++) {
    const on = R.cars.filter((c) => c.cross[L] != null && isFinite(c.cross[L])).sort((a, b) => a.cross[L] - b.cross[L]);
    const lead = on[0] ? on[0].cross[L] : 0;
    on.forEach((c, i) => { pos[c.id][L] = i + 1; gap[c.id][L] = +(c.cross[L] - lead).toFixed(2); });
  }
  return {
    laps, sc: Array.from({ length: laps + 1 }, (_, L) => (L && R.cars.some((c) => c.scArr[L]) ? 1 : 0)),
    cars: R.cars.map((c) => {
      const d = getDriver(G, c), t = getTeam(G, c);
      const lt = []; for (let L = 1; L <= c.lap; L++) { const x = c.cross[L] - c.cross[L - 1]; lt[L] = isFinite(x) ? +x.toFixed(3) : null; }
      return { id: c.id, ti: c.ti, code: d.code, color: t.color, grid: c.grid, out: c.status === 'dnf' ? c.lap : null, lt, pos: pos[c.id], gap: gap[c.id],
        pit: c.pitLaps || [], stints: (c.stintLog || [{ c: c.tyre, from: 0 }]).map((x) => ({ c: x.c, from: x.from })), last: c.lap };
    }),
  };
}

// pre-race predictions: everyone (players and spectators) picks the podium before the start.
// 5 points for each driver in the exact spot, 2 for one on the podium in the wrong spot, +5 for the perfect podium
function setPrediction(G, pid, picks) {
  if (G.phase !== 'prerace' || !G.race || G.race.kind === 'sprint') return false;
  const ids = (picks || []).map(Number).filter((x) => G.race.cars[x]);
  if (ids.length !== 3 || new Set(ids).size !== 3) return false;
  (G.pred = G.pred || {})[pid] = ids;
  return true;
}
function scorePredictions(G, rows) {
  const top = rows.filter((r) => !r.dnf).slice(0, 3).map((r) => r.id), out = [];
  for (const [pid, picks] of Object.entries(G.pred || {})) {
    const pl = G.players.find((p) => p.id === pid); if (!pl) continue;
    let pts = 0; picks.forEach((id, i) => { if (top[i] === id) pts += 5; else if (top.includes(id)) pts += 2; });
    if (picks.every((id, i) => top[i] === id)) pts += 5;
    G.predPts = G.predPts || {}; G.predPts[pl.name] = (G.predPts[pl.name] || 0) + pts;
    out.push({ name: pl.name, picks: picks.map((id) => getDriver(G, G.race.cars[id]).code), pts, total: G.predPts[pl.name] });
  }
  G.results.preds = out.sort((a, b) => b.pts - a.pts);
  G.pred = {};
  if (out.length) { const best = out[0]; feed(G, `🔮 Predictions: ${best.name} scores ${best.pts} pts (${best.picks.join(', ')}).`, 'chat'); }
}

// team reputation (0-100): grows with results better than the car should manage, wins and podiums; drops with
// poor results, retirements and penalties. Big names attract bigger sponsors and convince drivers to sign.
const REP0 = [86, 84, 92, 94, 72, 64, 62, 56, 70, 60, 52];
function updateReputation(G, R, rows) {
  for (const t of G.teams) {
    if (t.rep == null) t.rep = REP0[t.i] ?? 60;
    const mine = rows.filter((r) => r.ti === t.i), exp = perfRank(G, t.i) * 2 - 0.5;   // where the car "should" finish
    let dr = 0;
    for (const r of mine) {
      if (r.dnf) { dr -= 0.6; continue; }
      dr += clamp((exp - r.pos) * 0.12, -0.8, 0.8);
      if (r.pos === 1) dr += 1.6; else if (r.pos <= 3) dr += 0.8; else if (r.pts > 0) dr += 0.15;
      if (r.pen) dr -= 0.3;
    }
    dr -= (t.finesRound || 0) > 0 ? 0.3 : 0;
    dr += (60 - t.rep) * 0.01;                                              // slowly settles back toward the middle
    const before = t.rep;
    t.rep = +clamp(t.rep + clamp(dr, -3, 3), 5, 100).toFixed(1);
    if (t.owner && Math.floor(before / 10) !== Math.floor(t.rep / 10)) feed(G, `${t.name}: reputation ${t.rep > before ? 'up' : 'down'} to ${Math.round(t.rep)}/100.`, 'chat');
  }
}
const repOf = (t) => (t.rep == null ? REP0[t.i] ?? 60 : t.rep);
const repStars = (r) => '★★★★★'.slice(0, Math.max(1, Math.round(r / 20))) + '☆☆☆☆☆'.slice(0, 5 - Math.max(1, Math.round(r / 20)));

// driver academy: sign up to 2 juniors (F2/F3 drivers with potential). They develop faster than in the open market,
// more so with a good driver coach. Promote one to a race seat any time (your driver in that seat goes to the market).
const ACADEMY_MAX = 2;
const academyFee = (d) => +Math.max(0.5, signFee(d, false) * 0.15).toFixed(1);
const academyWage = 0.05;                                                   // $M a race per junior
function joinAcademy(G, ti, mi) {
  const t = G.teams[ti], d = (G.market || [])[mi];
  if (!d || !d.pot || d.tier === 'F1') return { ok: false, why: 'Only F2 and F3 juniors can join an academy.' };
  if ((t.academy || []).length >= ACADEMY_MAX) return { ok: false, why: `The academy holds ${ACADEMY_MAX} juniors.` };
  if (d.pot >= 90 && repOf(t) < 55) return { ok: false, why: `${d.name} wants a team with a bigger name (reputation 55+).` };
  const fee = academyFee(d);
  if (t.money < fee) return { ok: false, why: 'Not enough money.' };
  t.money = +(t.money - fee).toFixed(1);
  t.spentRound = +((t.spentRound || 0) + fee).toFixed(1);
  G.market.splice(mi, 1);
  (t.academy = t.academy || []).push({ ...d, joined: G.round });
  feed(G, `🎓 ${t.name} sign ${d.name} (${d.tier}) to their driver academy.`, 'chat');
  return { ok: true, fee };
}
function releaseJunior(G, ti, ai) {
  const t = G.teams[ti], d = (t.academy || [])[ai];
  if (!d) return false;
  t.academy.splice(ai, 1); (G.market = G.market || []).push(d);
  return true;
}
function promoteJunior(G, ti, ai, di) {
  const t = G.teams[ti], j = (t.academy || [])[ai];
  if (!j || !t.drivers[di]) return false;
  const out = t.drivers[di];
  t.academy.splice(ai, 1);
  const salary = +baseSalary(j).toFixed(2);
  t.drivers[di] = { ...j, tier: 'F1', points: 0, wins: 0, podiums: 0, trained: j.trained || 0, contract: { salary, years: 2, no1: false, signed: true }, rookie: true };
  (G.market = G.market || []).push({ ...out, contract: null });
  feed(G, `🎓 PROMOTED: ${j.name} steps up from the ${t.name} academy to a race seat, replacing ${out.name}.`, 'sc');
  return { in: j.name, out: out.name };
}
function academyRound(G) {
  for (const t of G.teams) {
    if (!t.academy || !t.academy.length) continue;
    t.money = +(t.money - academyWage * t.academy.length).toFixed(2);
    for (const d of t.academy) {
      const coach = (t.staff && t.staff.coach) || 0, n = (Math.random() < 0.55 + coach * 0.07 ? 2 : 1) + (Math.random() < mentorBoost(t) * 0.6 ? 1 : 0);
      for (let i = 0; i < n; i++) { const k = pick(SKILL_KEYS.filter((x) => d[x] < d.pot)); if (k) d[k]++; }
    }
  }
}
function aiAcademies(G) {                                                     // each AI team keeps one junior on the books
  if (!G.market) return;
  for (const t of G.teams) {
    if (t.owner || (t.academy || []).length) continue;
    const pool = G.market.map((d, i) => ({ d, i })).filter((x) => x.d.pot && x.d.tier !== 'F1' && !(x.d.pot >= 90 && repOf(t) < 55));
    if (!pool.length || Math.random() < 0.4) continue;
    const pickJ = pool.sort((a, b) => b.d.pot - a.d.pot)[Math.floor(Math.random() * Math.min(4, pool.length))];
    G.market.splice(pickJ.i, 1); (t.academy = t.academy || []).push({ ...pickJ.d, joined: G.round });
  }
}

// every team may order at most two car parts before each race (pit crew and pit gear don't count)
const UP_MAX = 2;
const upsUsed = (G, t) => (t.upR && t.upR.s === (G.season || 1) && t.upR.r === G.round ? t.upR.n : 0);
const upsLeft = (G, t) => Math.max(0, UP_MAX - upsUsed(G, t));
function buy(G, ti, k) {
  const t = G.teams[ti], u = UPGRADES[k];
  if (!u) return false;
  if (u.max != null && t.lv[k] >= u.max) return false;
  const slot = !u.pit && !u.now;                                     // pit crew and simulator aren't car parts: they don't use one of the two orders
  if (slot && !upsLeft(G, t)) return false;
  const cost = upgradeCost(k, t.lv[k], t);
  if (t.money < cost || (t.capCar || 0) + cost > capCar(G, t)) return false;
  if (slot) t.upR = { s: G.season || 1, r: G.round, n: upsUsed(G, t) + 1 };
  t.capCar = +((t.capCar || 0) + cost).toFixed(1);
  t.money = +(t.money - cost).toFixed(1);
  t.spentRound = +((t.spentRound || 0) + cost).toFixed(1);
  t.lv[k]++; t.bought = (t.bought || 0) + 1;
  if (u.now) { applyUpgrade(t, k); return true; }                     // nothing to build: it works straight away
  (t.pending = t.pending || []).push({ k, ad: aduoPart(G, t, k), left: Math.max(1, (u.races || 1) - (((t.staff || {}).eng || 0) >= 3 ? 1 : 0)) });
  return true;
}
// development gets harder near the limit: a part finds its full gain on a car rated 87 or lower, half at 92, a third at 94, almost nothing past 96
const devGain = (stat, fx) => +(fx * Math.max(0.06, Math.min(1, (97 - stat) / 10))).toFixed(2);
// parts reach the car after the races they need to be built
function applyUpgrade(t, k, ad) {                                         // ad: the extra from ADUO
  const u = UPGRADES[k];
  t.on = t.on || zeroLv(); t.on[k] = (t.on[k] || 0) + 1;
  if (u.fx.aero) t.aero = Math.min(99, +(t.aero + devGain(t.aero, u.fx.aero) + (ad || 0)).toFixed(1));
  if (u.fx.power) t.power = Math.min(99, +(t.power + devGain(t.power, u.fx.power) * (t.ownEngine ? 1.25 : 1) * (t.aduo ? 1.25 : 1) + (ad || 0)).toFixed(1));   // own engines develop faster; ADUO boosts
  if (u.fx.rel) t.rel = Math.min(99, t.rel + u.fx.rel);
  if (u.fx.pace) t.drivers.forEach((d) => { d.pace = Math.min(99, d.pace + u.fx.pace); d.quali = Math.min(99, d.quali + u.fx.pace); });
}
// saves from when the simulator still took a race: hand over the ones already paid for
function deliverNow(G) {
  for (const t of G.teams || []) {
    const go = (t.pending || []).filter((p) => UPGRADES[p.k] && UPGRADES[p.k].now);
    if (go.length) { t.pending = t.pending.filter((p) => !go.includes(p)); go.forEach((p) => applyUpgrade(t, p.k)); }
    if (t.upR) t.upR.n = Math.min(t.upR.n, (t.pending || []).filter((p) => !UPGRADES[p.k].pit).length);   // simulators used to take an order: give it back
  }
}
function deliverUpgrades(G) {
  for (const t of G.teams) {
    if (!t.pending) continue;
    const arrived = [];
    t.pending.forEach((p) => {
      p.left--; if (p.left > 0) return;
      const fx = UPGRADES[p.k].fx;
      if ((fx.aero || fx.power) && Math.random() < failChance(t)) {          // doesn't correlate with the wind tunnel: no gain, maybe a step back
        const k = fx.aero ? 'aero' : 'power', loss = +rnd(0, 0.8).toFixed(1);
        t[k] = +(t[k] - loss).toFixed(1); t.lv[p.k] = (t.lv[p.k] || 0) + 1;
        if (t.owner) { feed(G, `❌ UPGRADE FAILURE: ${t.name}'s new ${UPGRADES[p.k].name} doesn't work on track${loss ? ` (−${loss} ${k})` : ''}.`, 'dnf'); (t.failed = t.failed || []).push({ r: G.round, k: p.k, loss }); }
        return;
      }
      applyUpgrade(t, p.k, Math.min(p.ad || 0, aduoRoom(G, t))); arrived.push(UPGRADES[p.k].name);
    });
    t.pending = t.pending.filter((p) => p.left > 0);
    if (arrived.length) t.lastArrived = { r: G.round, names: arrived };
    if (arrived.length && t.owner) feed(G, `${t.name}: new ${arrived.join(', ')} fitted to the car.`, 'chat');
  }
}
// money put into next season's car: no help this year, +1.5 aero and power at the start of next season per step
function investNext(G, ti) {
  const t = G.teams[ti], cost = nextCarCost(t);
  if (t.money < cost || (t.nextCar || 0) >= 5) return false;
  t.money = +(t.money - cost).toFixed(1);
  t.spentRound = +((t.spentRound || 0) + cost).toFixed(1);
  t.nextCar = (t.nextCar || 0) + 1;
  return true;
}

// AI teams spread their development through the year like real ones: by round r they may have used about (r + 2) / rounds
// of their cap (less ~$4M kept for repairs), so they don't make all their gains in the first few races
const aiBudgetNow = (G, t) => (capCar(G, t) - 4) * Math.min(1, ((G.round || 0) + 2) / Math.max(1, (G.calendar || []).length || 1));
// AI teams buy upgrades with their prize money, mostly the big aero/power parts, now and then something else
function aiSpend(G, t) {
  if (G.staffMarket && Math.random() < 0.2) { const i = G.staffMarket.findIndex((c) => c.lv > (t.staff[c.role] || 0) && c.fee < t.money * 0.3); if (i >= 0) hireCandidate(G, t.i, i); }
  for (let n = 0; n < 3; n++) {
    if (Math.random() < 0.1) return;
    if (G.calendar.length && G.round >= G.calendar.length * 0.6 && Math.random() < 0.35 && investNext(G, t.i)) continue;
    const opts = Object.keys(UPGRADES).filter((k) => (UPGRADES[k].max == null || t.lv[k] < UPGRADES[k].max) && t.money >= upgradeCost(k, t.lv[k], t) && (t.capCar || 0) + upgradeCost(k, t.lv[k], t) <= aiBudgetNow(G, t));   // keeps ~$8M of the cap for upgraded engine parts
    if (!opts.length) return;
    const main = opts.filter((k) => UPGRADES[k].fx.aero || UPGRADES[k].fx.power);
    buy(G, t.i, main.length && Math.random() < 0.75 ? pick(main) : pick(opts));
  }
}

function nextRound(G) {
  resolveDotd(G);
  restoreSwaps(G);
  G.round++;
  G.race = null; G.ready = {};
  deliverUpgrades(G);
  if (G.settings && G.settings.aiFactory) aiFactory(G);              // off: AI teams develop only through the parts they buy
  growYoung(G);
  declineOld(G);
  academyRound(G);
  aduoCheck(G);
  midAwards(G);
  if (G.round % 2 === 0 || !G.staffMarket) refreshStaffMarket(G);
  G.phase = G.round >= G.calendar.length ? 'final' : 'hq';
  if (G.phase === 'final') { resolvePress(G); rookieRule(G); seasonPrizes(G); seasonTrophies(G); }
  else { contractDrama(G); for (const t of G.teams) if (t.owner) { refreshOffers(G, t); ghostHQ(G, t); } }
}

// driver training between races: +1 to one skill, a little more expensive each time
const CAP_CAR = 80, CAP_DRV = 60;   // budget cap per season: car upgrades, driver training
const TRAIN = { pace: 'Race pace', quali: 'One-lap pace', craft: 'Racecraft', brake: 'Braking', tyre: 'Tyre management', cons: 'Consistency', wet: 'Wet weather', starts: 'Starts', fit: 'Fitness' };
const TRAIN_DESC = { pace: 'Lap time in the race', quali: 'Lap time in qualifying', craft: 'Overtaking and defending', brake: 'Time on stop-start tracks',
  tyre: 'Slower tyre wear', cons: 'Fewer mistakes, steadier laps', wet: 'Speed in the rain', starts: 'Places gained off the line', fit: 'Less fade late in races' };
const trainCost = (d, t) => +((2 + 0.5 * (d.trained || 0)) * (1 - 0.1 * ((t && t.staff && t.staff.coach) || 0))).toFixed(1);
function train(G, ti, di, stat) {
  const t = G.teams[ti], d = t && t.drivers[di];
  if (!d || !TRAIN[stat] || d[stat] >= 99) return false;
  const cost = trainCost(d, t);
  if (t.money < cost || (t.capDrv || 0) + cost > capDrv(G)) return false;
  t.capDrv = +((t.capDrv || 0) + cost).toFixed(1);
  t.money = +(t.money - cost).toFixed(1);
  t.spentRound = +((t.spentRound || 0) + cost).toFixed(1);
  d[stat] = Math.min(99, d[stat] + 1);
  d.trained = (d.trained || 0) + 1;
  if (stat === 'starts') d.startsTrained = (d.startsTrained || 0) + 1;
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
  const rep = (1.25 - rank * 0.06) * 0.5 + (0.7 + repOf(t) / 160) * 0.5;   // better teams, and bigger names, get bigger offers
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
const CONSTRUCTOR_PRIZE = [60, 47, 40, 34, 30, 26, 23, 20, 18, 16, 14];   // the champions earn a real premium over second place
const DRIVER_PRIZE = [10, 6, 4];
function seasonTrophies(G) {
  const T = (G.trophies = G.trophies || []), teams = G.teams.slice().sort((a, b) => b.points - a.points), ds = allDrivers(G).sort((a, b) => b.d.points - a.d.points || b.d.wins - a.d.wins);
  if (teams[0] && teams[0].owner && !T.some((x) => x.k === 'wcc' && x.s === G.season)) T.push({ ti: teams[0].i, k: 'wcc', s: G.season, gp: `Season ${G.season}` });
  if (ds[0] && ds[0].t.owner && !T.some((x) => x.k === 'wdc' && x.s === G.season)) T.push({ ti: ds[0].t.i, k: 'wdc', code: ds[0].d.code, name: ds[0].d.name, s: G.season, gp: `Season ${G.season}` });
}
function seasonPrizes(G) {
  const teams = G.teams.slice().sort((a, b) => b.points - a.points);
  const drivers = G.teams.flatMap((t) => t.drivers.map((d) => ({ d, t }))).sort((a, b) => b.d.points - a.d.points || b.d.wins - a.d.wins);
  const out = teams.map((t, i) => ({ ti: t.i, pos: i + 1, prize: CONSTRUCTOR_PRIZE[i] || 12, drv: 0, drvNames: [] }));
  drivers.slice(0, 3).forEach((x, i) => { const o = out.find((y) => y.ti === x.t.i); o.drv += DRIVER_PRIZE[i]; o.drvNames.push(`P${i + 1} ${x.d.name}`); });
  for (const o of out) G.teams[o.ti].money = +(G.teams[o.ti].money + o.prize + o.drv).toFixed(1);
  G.seasonPrize = out;
  makeAwards(G, teams, drivers);
}
const ownerOf = (G, t) => { const p = G.players.find((x) => x.id === t.owner); return p ? p.name : null; };
// season awards, and this career's entry in the hall of fame
function makeAwards(G, teams, drivers) {
  const agg = {};                                                  // per driver code over the season's grands prix
  for (const h of G.history || []) for (const r of h.rows || []) {
    if (!r || typeof r !== 'object') continue;
    const a = (agg[r.code] = agg[r.code] || { code: r.code, ti: r.ti, pa: 0, inc: 0, dnf: 0, races: 0, gained: 0, pts: 0 });
    a.ti = r.ti; a.pa += r.pa || 0; a.inc += r.inc || 0; a.dnf += r.st ? 1 : 0; a.races++; a.pts += r.pts || 0; if (!r.st) a.gained += (r.g || 0) - r.pos;
  }
  const dByCode = (c) => { for (const t of G.teams) for (const d of t.drivers) if (d.code === c) return { d, t }; return null; };
  const A = [];
  const add = (k, title, who, t, txt) => { if (who) A.push({ k, title, who, team: t ? t.name : '', color: t ? t.color : '#888', owner: t ? ownerOf(G, t) : null, txt }); };
  const champ = drivers[0], cons = teams[0];
  add('wdc', "Drivers' Champion", champ.d.name, champ.t, `${champ.d.points} points, ${champ.d.wins} win${champ.d.wins === 1 ? '' : 's'}`);
  add('wcc', "Constructors' Champion", cons.name, cons, `${cons.points} points`);
  const list = Object.values(agg);
  const best = (f, min = 1) => list.filter((a) => f(a) >= min).sort((a, b) => f(b) - f(a))[0];
  const ov = best((a) => a.pa); if (ov) { const x = dByCode(ov.code); if (x) add('ovt', 'Overtaker of the Year', x.d.name, x.t, `${ov.pa} overtakes`); }
  const ledK = G.teams.flatMap((t) => t.drivers.map((d) => ({ d, t }))).filter((x) => x.d.ledS).sort((a, b) => b.d.ledS - a.d.ledS)[0];
  if (ledK) add('led', 'Most Laps Led', ledK.d.name, ledK.t, `${ledK.d.ledS} laps in front${ledK.d.slamsS ? `, ${ledK.d.slamsS} grand slam${ledK.d.slamsS > 1 ? 's' : ''}` : ''}`);
  const fan = G.teams.flatMap((t) => t.drivers.map((d) => ({ d, t }))).filter((x) => x.d.dotdS).sort((a, b) => b.d.dotdS - a.d.dotdS)[0];
  if (fan) add('fan', 'Fan Favourite', fan.d.name, fan.t, `Driver of the Day ${fan.d.dotdS} time${fan.d.dotdS > 1 ? 's' : ''}`);
  const young = drivers.filter((x) => (x.d.age || 30) <= 23).sort((a, b) => b.d.points - a.d.points)[0];
  if (young) add('young', 'Young Driver of the Year', young.d.name, young.t, `${young.d.points} points at ${young.d.age}`);
  const ch = best((a) => a.gained, 1); if (ch) { const x = dByCode(ch.code); if (x) add('charge', 'Charger of the Year', x.d.name, x.t, `${ch.gained} places gained from the grid`); }
  const pit = G.teams.map((t) => { const ps = (G.history || []).flatMap((h) => (h.rows || []).filter((r) => r && r.ti === t.i).flatMap((r) => r.pit || [])); return { t, n: ps.length, avg: ps.length ? ps.reduce((a, b) => a + b, 0) / ps.length : 99 }; })
    .filter((x) => x.n >= 3).sort((a, b) => a.avg - b.avg)[0];
  if (pit) add('pit', 'Pit Crew of the Year', pit.t.name, pit.t, `${pit.avg.toFixed(2)} s average stop`);
  const over = teams.map((t, i) => ({ t, d: (t.startRank ?? i) - i })).sort((a, b) => b.d - a.d)[0];
  if (over && over.d > 0) add('over', 'Overachievers', over.t.name, over.t, `${over.d} place${over.d > 1 ? 's' : ''} above where their car started the year`);
  const wreck = best((a) => a.inc, 2); if (wreck) { const x = dByCode(wreck.code); if (x) add('wreck', 'Wrecking Ball', x.d.name, x.t, `${wreck.inc} incidents. The marshals know him by name`); }
  const iron = list.filter((a) => a.races >= Math.max(2, (G.history || []).length * 0.8)).sort((a, b) => a.dnf - b.dnf || b.pts - a.pts)[0];
  if (iron) { const x = dByCode(iron.code); if (x) add('iron', 'Mr Reliable', x.d.name, x.t, `${iron.dnf} DNF${iron.dnf === 1 ? '' : 's'} all year`); }
  G.awards = A;
  for (const x of drivers.slice(0, 1)) x.d.titles = (x.d.titles || 0) + 1;
  for (const t of G.teams) {
    t.career = t.career || { seasons: 0, wins: 0, podiums: 0, points: 0, titles: 0, ctitles: 0, best: 99 };
    const pos = teams.indexOf(t) + 1;
    Object.assign(t.career, { seasons: t.career.seasons + 1, wins: t.career.wins + t.drivers.reduce((a, d) => a + d.wins, 0), podiums: t.career.podiums + t.drivers.reduce((a, d) => a + d.podiums, 0),
      points: t.career.points + t.points, ctitles: t.career.ctitles + (pos === 1 ? 1 : 0), titles: t.career.titles + (champ.t === t ? 1 : 0), best: Math.min(t.career.best, pos) });
  }
  G.hall = G.hall || [];
  G.hall.unshift({ key: `${G.code || 'G'}-${G.created || 0}-${G.season}`, season: G.season, year: 2025 + (G.season || 1), at: Date.now(),
    champ: { name: champ.d.name, team: champ.t.name, color: champ.t.color, owner: ownerOf(G, champ.t), pts: champ.d.points },
    cons: { team: cons.name, color: cons.color, owner: ownerOf(G, cons), pts: cons.points },
    awards: A.filter((a) => !['wdc', 'wcc'].includes(a.k)).map((a) => ({ title: a.title, who: a.who, owner: a.owner })),
    players: G.players.map((p) => { const t = G.teams.find((x) => x.owners && x.owners.includes(p.id)); return { name: p.name, team: t ? t.name : '-', pos: t ? teams.indexOf(t) + 1 : null, pts: t ? t.points : 0 }; })
      .filter((p, i, a) => p.pos && a.findIndex((q) => q.pos && q.name === p.name) === i) });
  G.hall = G.hall.slice(0, 40);
}

/* ---------------- driver ratings move with results (like F1 25) ---------------- */
// beat what the car should do, beat your teammate, qualify well: form builds up and nudges a skill up; the opposite drags one down
function rateDrivers(G, rows) {
  const carRank = G.teams.slice().sort((a, b) => (b.aero + b.power) - (a.aero + a.power)).map((t) => t.i);
  const out = [];
  for (const r of rows) {
    const t = G.teams[r.ti], d = t.drivers[r.di];
    if (!d) continue;
    const exp = carRank.indexOf(r.ti) * 2 + 1.5, mate = rows.find((x) => x.ti === r.ti && x.di !== r.di);
    const fault = r.dnf && /crash|spin|collision/.test(r.cause || '');
    if (r.dnf && !fault) continue;                                  // a broken car says nothing about the driver
    const race = fault ? -3 : clamp(exp - r.pos, -6, 6) * 0.5, quali = clamp(exp - (r.qpos || r.grid), -6, 6) * 0.25;
    const vsMate = mate && !mate.dnf ? (r.pos < mate.pos ? 0.8 : -0.8) : 0;
    d.rform = +((d.rform || 0) * 0.8 + race + quali + vsMate).toFixed(2);
    const before = ovrOf(d);
    if (d.rform >= 5 && (d.gainS || 0) < 3) {
      const k = quali > race && quali > 0.5 ? 'quali' : pick(['pace', 'craft', 'cons', 'tyre']);
      d[k] = Math.max(d[k], Math.min(98, d[k] + 1)); d.gainS = (d.gainS || 0) + 1; d.rform -= 5;   // form lifts a skill to 98 at most, and never lowers one already higher
      (d.rateLog = d.rateLog || []).push({ r: G.round + 1, k, v: 1 });
    } else if (d.rform <= -5 && (d.lossS || 0) < 3) {
      const k = pick(['cons', 'pace', 'craft']);
      d[k] = Math.max(60, d[k] - 1); d.lossS = (d.lossS || 0) + 1; d.rform += 5;
      (d.rateLog = d.rateLog || []).push({ r: G.round + 1, k, v: -1 });
    }
    const after = ovrOf(d);
    if (after !== before) out.push({ d, t, before, after });
  }
  for (const x of out) G.news = [{ r: G.round + 1, gp: TRACKS[G.calendar[G.round]].gp, tag: 'RATING', title: `${x.d.name} ${x.after > x.before ? 'rated up' : 'rated down'}: OVR ${x.before} → ${x.after}`,
    body: x.after > x.before ? `${x.t.name}'s driver keeps beating what the car should do.` : `A rough run of form for ${x.t.name}'s driver.`, at: Date.now() }, ...(G.news || [])].slice(0, 80);
}

/* ---------------- press conferences ---------------- */
// after every grand prix each team faces one question; the answer moves morale and the sponsors
function setMorale(d, m, races = 2) { if (!d) return; d.morale = m; d.moraleRaces = m === 'med' ? 0 : races; }
// Questions come from what actually happened to the team in the race, worded differently each time, from different
// reporters. A team doesn't get the same kind of question again for a few races.
const REPORTERS = ['British press', 'Italian press', 'Dutch TV', 'Spanish radio', 'German press', 'French TV', 'Brazilian TV', 'Japanese press', 'an American podcaster', 'a veteran journalist', 'the TV pen', 'the local press', 'a fan reporter', 'a sponsor\'s magazine'];
const P_ = (...xs) => pick(xs);
function pressCtx(G, R, rows, t) {
  const mine = rows.filter((r) => r.ti === t.i).sort((x, y) => x.pos - y.pos), [a, b] = mine;
  if (!a) return null;
  const drv = (r) => (r ? t.drivers[r.di] : null), d1 = drv(a), d2 = drv(b), ev = R.events;
  const ours = (name) => t.drivers.some((d) => d.name === name);
  const tStand = G.teams.slice().sort((x, y) => y.points - x.points), tPos = tStand.indexOf(t) + 1;
  const gapN = (r) => { const x = parseFloat(String(r && r.gap || '').replace('+', '')); return isFinite(x) ? x : null; };
  return {
    t, mine, a, b, d1, d2, ev, ours, tPos, tStand, gp: R.track.gp, laps: R.laps,
    winGap: a.pos === 1 && rows[1] ? gapN(rows[1]) : null,
    contact: ev.filter((e) => (e.k === 'contact' || e.k === 'doublednf') && (ours(e.who) || ours(e.vs))),
    pen: ev.find((e) => e.k === 'contact' && ours(e.who) && e.pen),
    mate: ev.find((e) => (e.k === 'contact' || e.k === 'doublednf') && ours(e.who) && ours(e.vs)),
    clash: ev.find((e) => (e.k === 'forced' || e.k === 'refuse') && e.team === t.name),
    rival: ev.find((e) => (e.k === 'contact' || e.k === 'doublednf') && ours(e.who) && G.teams.some((o) => o !== t && o.owner && o.drivers.some((x) => x.name === e.vs))),
    crash: mine.find((r) => r.dnf && /crash|spin|collision/.test(r.cause || '')),
    fail: mine.find((r) => r.comp || (r.dnf && /failure|issue|problem|leak|loss/.test(r.cause || ''))),
    punct: ev.find((e) => e.k === 'puncture' && ours(e.who)),
    pitErr: ev.find((e) => e.k === 'piterr' && e.team === t.name),
    gridPen: ev.find((e) => e.k === 'gridpen' && e.team === t.name),
    impede: ev.find((e) => e.k === 'impede' && e.team === t.name),
    sc: ev.some((e) => e.k === 'sc'), wet: R.cars.some((c) => c.wetUsed),
    gain: mine.filter((r) => !r.dnf).sort((x, y) => (y.grid - y.pos) - (x.grid - x.pos))[0],
    home: mine.find((r) => isHome(t, t.drivers[r.di], R.track.gp)),
    rookie: mine.find((r) => !r.dnf && r.pos <= 10 && (t.drivers[r.di].age || 30) <= 21),
    expiring: t.drivers.find((d) => d.contract && d.contract.years <= 1),
    upgrade: t.lastArrived && t.lastArrived.r === G.round ? t.lastArrived.names : null,
    ratedUp: t.drivers.find((d) => (d.rateLog || []).some((x) => x.r === G.round + 1 && x.v > 0)),
    pts: mine.reduce((s2, r) => s2 + (r.pts || 0), 0),
  };
}
const PRESS_Q = [
  { k: 'win-pole', w: (c) => (c.a.pos === 1 && !c.a.dnf && c.a.grid === 1 ? 5 : 0), q: (c) => ({
    q: P_(`Pole, the win, barely a wheel out of place. Was this the perfect weekend for ${c.d1.name}?`, `Lights to flag from pole. Did anyone ever really threaten ${c.d1.name} today?`, `${c.d1.name} controlled it from pole. Is this the dominant ${c.t.name} we'll see for the rest of the year?`),
    o: [{ txt: P_('It was perfect. The car was on rails all weekend.', 'Honestly? Nobody could touch us today.'), fx: { money: 0.6 }, eff: 'Sponsors love the swagger: +$0.6M' },
      c.d2 ? { txt: P_(`${c.d2.name} pushed him all weekend. That's what made the difference.`, `Credit to ${c.d2.name} too: his data helped us find the last tenth.`), fx: { mor: [[c.b.di, 'high']] }, eff: `${c.d2.code} feels part of it: morale HIGH` } : { txt: 'Team effort.', fx: {}, eff: 'Nothing changes' },
      { txt: P_('Perfect? No. We left time on the table in qualifying.', 'There is always more. We will find it.'), fx: { rel: 1 }, eff: 'The factory digs into the data: +1 reliability' }] }) },
  { k: 'win-charge', w: (c) => (c.a.pos === 1 && !c.a.dnf && c.a.grid >= 4 ? 6 : 0), q: (c) => ({
    q: P_(`From P${c.a.grid} on the grid to the win. When did ${c.d1.name} start believing?`, `Nobody had ${c.d1.name} down as a winner from P${c.a.grid}. What happened out there?`, `P${c.a.grid} to P1. Was that strategy or pure driving?`),
    o: [{ txt: P_('The start. He made up places on lap one and never looked back.', 'Pure driving. He was on another planet.'), fx: { mor: [[c.a.di, 'high']] }, eff: `${c.d1.code} morale HIGH` },
      { txt: P_('The strategy team nailed it. They deserve the trophy.', 'We called the stop perfectly. The pit wall won this one.'), fx: { money: 0.5 }, eff: 'Strategy department in the spotlight: +$0.5M' },
      { txt: P_('Honestly? The others hit trouble and we were there to pick it up.', 'A bit of luck. We will take it.'), fx: {}, eff: 'Nothing changes' }] }) },
  { k: 'win-close', w: (c) => (c.a.pos === 1 && c.winGap != null && c.winGap < 1.5 ? 6 : 0), q: (c) => ({
    q: P_(`Only ${c.winGap.toFixed(3)} seconds in it at the flag. How close did ${c.d1.name} come to losing that?`, `${c.winGap.toFixed(3)} seconds. Were you watching through your fingers on the pit wall?`),
    o: [{ txt: 'Too close. My heart rate is still at 180.', fx: { money: 0.3 }, eff: 'Great TV: +$0.3M' },
      { txt: P_('He had it under control. He was managing the gap.', 'Never in doubt. He was saving tyres.'), fx: { mor: [[c.a.di, 'high']] }, eff: `${c.d1.code} morale HIGH` },
      { txt: 'We need more pace. A win like that can easily be a second place.', fx: { rel: 1 }, eff: '+1 reliability: the engineers get to work' }] }) },
  { k: 'win', w: (c) => (c.a.pos === 1 && !c.a.dnf ? 3 : 0), q: (c) => ({
    q: P_(`A brilliant win for ${c.d1.name}. What made the difference today?`, `Champagne for ${c.t.name}. Where was this race won?`, `${c.d1.name} wins the ${c.gp}. How does it feel?`),
    o: [{ txt: P_('The car was a rocket. Credit to everyone back at the factory.', 'This one is for the people back at the factory.'), fx: { money: 0.8 }, eff: 'Sponsors love it: +$0.8M' },
      { txt: `${c.d1.name} drove like a champion. Nobody else wins that race.`, fx: { mor: [[c.a.di, 'high']], ...(c.d2 ? { mor2: [[c.b.di, 'med']] } : {}) }, eff: `${c.d1.code} morale HIGH${c.d2 ? `, ${c.d2.code} feels a bit ignored` : ''}` },
      { txt: P_('We were lucky. There is still a lot of work to do.', 'One win means nothing. We keep our heads down.'), fx: { rel: 1 }, eff: 'The factory gets the message: +1 reliability' }] }) },
  { k: 'one-two', w: (c) => (c.b && c.a.pos === 1 && c.b.pos === 2 ? 8 : c.b && c.a.pos <= 3 && c.b.pos <= 3 ? 5 : 0), q: (c) => ({
    q: c.b.pos === 2 ? P_(`A one-two! Did you let them race for the win?`, `${c.d1.name} and ${c.d2.name}, one and two. Who's your number one now?`) : `Both cars on the podium. Is ${c.t.name} the team to beat now?`,
    o: [{ txt: 'They were free to race. That is how we do it.', fx: { mor: [[c.a.di, 'high'], [c.b.di, 'high']] }, eff: 'Both drivers morale HIGH' },
      { txt: `We managed it. The points matter more than who wins.`, fx: { money: 0.5, mor2: [[c.b.di, 'med']] }, eff: `+$0.5M, ${c.d2.code} a little frustrated` },
      { txt: P_('Best day of my career. I am going to enjoy tonight.', 'Ask me tomorrow. Tonight we celebrate.'), fx: { money: 0.3 }, eff: 'The party photos go viral: +$0.3M' }] }) },
  { k: 'podium', w: (c) => (c.a.pos >= 2 && c.a.pos <= 3 && !c.a.dnf ? 3 : 0), q: (c) => ({
    q: P_(`P${c.a.pos} for ${c.d1.name}. Was that the maximum, or was there a win in it?`, `A podium today. Happy, or is P${c.a.pos} a disappointment for ${c.t.name} now?`, `${c.d1.name} on the podium. What was missing to beat the winner?`),
    o: [{ txt: 'That was the maximum. The winner was just quicker today.', fx: {}, eff: 'Nothing changes' },
      { txt: P_('There was a win in it. We got the strategy wrong.', 'We should have pitted a lap earlier. That cost us the win.'), fx: { money: -0.3, rel: 1 }, eff: 'Strategy review: -$0.3M, +1 reliability' },
      { txt: `Next time it's the top step. ${c.d1.name} is ready.`, fx: { mor: [[c.a.di, 'high']] }, eff: `${c.d1.code} morale HIGH` }] }) },
  { k: 'teamorder', w: (c) => (c.clash && c.d2 ? 7 : 0), q: (c) => ({
    q: c.clash.k === 'forced' ? P_(`You made ${c.clash.who} move over for ${c.clash.mate}. Was that fair?`, `${c.clash.who} sounded furious on the radio when you forced the swap. Is there a problem in the team?`) : P_(`${c.clash.who} ignored a team order today. Who runs this team?`, `${c.clash.who} refused to let his teammate through. Will there be consequences?`),
    o: [{ txt: P_('The team comes first. Always.', 'The rules are clear and everyone signed up to them.'), fx: { mor: [[c.a.di, 'high'], [c.b.di, 'low']] }, eff: `${c.d1.code} morale HIGH, ${c.d2.code} LOW` },
      { txt: P_('We will sort it out behind closed doors.', 'That stays in the team.'), fx: {}, eff: 'Nothing changes' },
      { txt: P_('He had every right to be angry. We made the wrong call.', 'My mistake. I should have let them race.'), fx: { mor: [[c.a.di, 'med'], [c.b.di, 'med']], money: -0.2 }, eff: 'Calm restored, the sponsors are not thrilled: -$0.2M' }] }) },
  { k: 'mate-crash', w: (c) => (c.mate ? 9 : 0), q: (c) => ({
    q: P_(`Your two drivers collided. Who's to blame?`, `${c.mate.who} and ${c.mate.vs}, team-mates, into each other. How angry are you?`),
    o: [{ txt: `${c.mate.who}. He went for a gap that was never there.`, fx: { mor: [[c.t.drivers.findIndex((d) => d.name === c.mate.who), 'low']] }, eff: `${c.mate.who.split(' ').pop()} morale LOW` },
      { txt: 'Both of them. There will be a very long meeting tonight.', fx: { mor: [[0, 'low'], [1, 'low']], rel: 1 }, eff: 'Both drivers morale LOW, focus +1 reliability' },
      { txt: 'Racing incident. I would rather they race than drive around.', fx: {}, eff: 'Nothing changes' }] }) },
  { k: 'penalty', w: (c) => (c.pen ? 6 : 0), q: (c) => ({
    q: P_(`${c.pen.who} got ${c.pen.pen} seconds for the clash with ${c.pen.vs}. Fair call?`, `Do you agree with the ${c.pen.pen}-second penalty for ${c.pen.who}?`, `The stewards hit ${c.pen.who} with a ${c.pen.pen}-second penalty. Will you appeal?`),
    o: [{ txt: P_('Fair. He went for a gap that was not there.', 'The stewards got it right. He knows it.'), fx: { mor: [[c.t.drivers.findIndex((d) => d.name === c.pen.who), 'low']], money: 0.2 }, eff: 'Sportsmanship points: +$0.2M, driver morale LOW' },
      { txt: P_('No. It was a racing incident and the stewards got it wrong.', 'Ridiculous. You cannot race any more in this sport.'), fx: { mor: [[c.t.drivers.findIndex((d) => d.name === c.pen.who), 'high']], money: -0.4 }, eff: 'Driver feels backed (morale HIGH), the FIA fines you: -$0.4M' },
      { txt: 'We will look at the footage with the stewards.', fx: {}, eff: 'Nothing changes' }] }) },
  { k: 'rival', w: (c) => (c.rival && !c.pen ? 6 : 0), q: (c) => ({
    q: P_(`${c.rival.who} and ${c.rival.vs} came together today. Whose fault was it?`, `Another clash with ${c.rival.vs}. Is this rivalry getting out of hand?`),
    o: [{ txt: P_('Clearly theirs. That was shocking driving.', 'Ask them. We were on the racing line.'), fx: { mor: [[c.t.drivers.findIndex((d) => d.name === c.rival.who), 'high']], drama: c.rival.vs }, eff: 'Your driver feels backed (morale HIGH). The other team will read this.' },
      { txt: 'A racing incident. These things happen.', fx: {}, eff: 'Nothing changes' },
      { txt: 'Ours. We will apologise to them.', fx: { money: 0.6 }, eff: 'Fair play: +$0.6M from the sponsors' }] }) },
  { k: 'crash', w: (c) => (c.crash ? 6 : 0), q: (c) => ({
    q: P_(`${c.t.drivers[c.crash.di].name} threw it away. What happened?`, `${c.t.drivers[c.crash.di].name} is out after a ${c.crash.cause}. Driver error?`, `That's an expensive one for ${c.t.name}. Is ${c.t.drivers[c.crash.di].name} pushing too hard?`),
    o: [{ txt: 'He pushed too hard. He knows it.', fx: { mor: [[c.crash.di, 'low']] }, eff: `${c.t.drivers[c.crash.di].code} morale LOW` },
      { txt: 'These things happen when you race at the limit. He has my full support.', fx: { mor: [[c.crash.di, 'med']] }, eff: 'Driver feels backed' },
      { txt: 'The car snapped on him. That is on us, not him.', fx: { rel: 1, money: -0.3 }, eff: 'Engineers investigate: +1 reliability, -$0.3M' }] }) },
  { k: 'fail', w: (c) => (c.fail && !c.crash ? 6 : 0), q: (c) => ({
    q: P_(`Another ${c.fail.cause || 'failure'}. Are you worried about reliability?`, `${c.t.drivers[c.fail.di].name} parked it with a ${c.fail.cause || 'failure'}. What went wrong?`, `Is ${c.t.name}'s reliability costing you the championship?`),
    o: [{ txt: 'Yes. We are pushing our engine people very hard.', fx: { rel: 1 }, eff: '+1 reliability' },
      { txt: 'No. Bad luck, that is racing.', fx: {}, eff: 'Nothing changes' },
      { txt: 'Our supplier has some explaining to do.', fx: { rel: 2, money: -0.6 }, eff: '+2 reliability, but it costs $0.6M to sort out' }] }) },
  { k: 'puncture', w: (c) => (c.punct ? 5 : 0), q: (c) => ({
    q: P_(`${c.punct.who}'s tyre gave up. Did you run that stint too long?`, `A puncture for ${c.punct.who}. Was that debris, or were the tyres finished?`),
    o: [{ txt: 'Yes, we got greedy with the stint. Lesson learned.', fx: { money: 0.2 }, eff: 'Honesty goes down well: +$0.2M' },
      { txt: 'Debris. Nothing we could do.', fx: {}, eff: 'Nothing changes' },
      { txt: 'The tyre supplier will need to answer that.', fx: { money: -0.2, drama: 'the tyre supplier' }, eff: 'Awkward call from the supplier: -$0.2M' }] }) },
  { k: 'pit', w: (c) => (c.pitErr ? 5 : 0), q: (c) => ({
    q: c.pitErr.kind === 'release' ? P_(`An unsafe release cost ${c.pitErr.who} five seconds. What happened in the pit lane?`, 'The stewards punished an unsafe release. Was it a mistake from the crew?') : P_(`That pit stop cost ${c.pitErr.who} ${(c.pitErr.lost || 0).toFixed(1)} seconds. What went wrong?`, 'Your pit crew had a rough day. Do you still trust them?'),
    o: [{ txt: 'Human error. We win and lose as a team.', fx: { mor: [[c.a.di, 'med']] }, eff: 'The crew appreciates it' },
      { txt: 'Unacceptable. Heads will roll.', fx: { money: -0.3 }, eff: '-$0.3M in extra pit stop practice' },
      { txt: 'Honestly? The wheel gun has a mind of its own.', fx: { money: 0.3 }, eff: 'The internet loves it: +$0.3M' }] }) },
  { k: 'gridpen', w: (c) => (c.gridPen ? 5 : 0), q: (c) => ({
    q: P_(`${c.gridPen.who} started ${c.gridPen.pen === 'pit lane' ? 'from the pit lane' : `${c.gridPen.pen} places back`} after the engine change. Worth it?`, `Taking an engine penalty here: was that the plan all along?`),
    o: [{ txt: 'Yes. Fresh parts for the rest of the year.', fx: { rel: 1 }, eff: '+1 reliability' },
      { txt: `Ask me after the next race.`, fx: {}, eff: 'Nothing changes' },
      { txt: 'No. We lost too many points today.', fx: { mor: [[c.a.di, 'med']], money: -0.2 }, eff: '-$0.2M' }] }) },
  { k: 'impede', w: (c) => (c.impede ? 5 : 0), q: (c) => ({
    q: P_(`${c.impede.who} got a grid penalty for impeding ${c.impede.vs}. How did that happen?`, `Impeding in qualifying. Was ${c.impede.who} told the car was coming?`),
    o: [{ txt: 'We did not warn him in time. That is on us.', fx: { mor: [[c.t.drivers.findIndex((d) => d.name === c.impede.who), 'med']] }, eff: 'Driver feels backed' },
      { txt: 'He has mirrors. He should have seen him.', fx: { mor: [[c.t.drivers.findIndex((d) => d.name === c.impede.who), 'low']] }, eff: 'Driver morale LOW' },
      { txt: 'Harsh. Nobody lost a lap.', fx: { money: -0.2 }, eff: 'The FIA notes your tone: -$0.2M' }] }) },
  { k: 'wet', w: (c) => (c.wet ? 4 : 0), q: (c) => ({
    q: c.pts ? P_('That rain caught a lot of people out. How did you read the conditions so well?', 'A wet race and good points. Is this your weather?') : P_('The rain made a mess of your race. Did you get the tyre call wrong?', 'Wrong tyres at the wrong time today?'),
    o: [{ txt: c.pts ? 'Our radar guy is the best in the paddock.' : 'Yes. We gambled and lost.', fx: c.pts ? { money: 0.3 } : { rel: 1 }, eff: c.pts ? '+$0.3M' : 'Lessons learned: +1 reliability' },
      { txt: 'The drivers made the calls. We trust them.', fx: { mor: [[c.a.di, 'high']] }, eff: `${c.d1.code} morale HIGH` },
      { txt: 'Rain is a lottery. Next question.', fx: {}, eff: 'Nothing changes' }] }) },
  { k: 'sc', w: (c) => (c.sc && c.a.pos <= 10 ? 2 : 0), q: (c) => ({
    q: P_('The safety car shook things up. Did it help you or hurt you?', `Were you lucky with the safety car timing?`),
    o: [{ txt: 'It helped. Sometimes you need luck.', fx: {}, eff: 'Nothing changes' },
      { txt: 'It killed our strategy. We had a big gap before it.', fx: { mor: [[c.a.di, 'med']] }, eff: 'Driver feels hard done by' },
      { txt: 'Our strategists saw it coming. That is why they are paid.', fx: { money: 0.3 }, eff: '+$0.3M' }] }) },
  { k: 'charge', w: (c) => (c.gain && !c.gain.dnf && c.gain.grid - c.gain.pos >= 6 ? 5 : 0), q: (c) => ({
    q: P_(`${c.t.drivers[c.gain.di].name} gained ${c.gain.grid - c.gain.pos} places today. Is he your secret weapon?`, `P${c.gain.grid} to P${c.gain.pos}. What a drive from ${c.t.drivers[c.gain.di].name}. Can he do that every week?`),
    o: [{ txt: 'He is the best racer on the grid. I have said it for years.', fx: { mor: [[c.gain.di, 'high']] }, eff: `${c.t.drivers[c.gain.di].code} morale HIGH` },
      { txt: 'Great race, but he should never have been that far back.', fx: { mor: [[c.gain.di, 'med']], rel: 1 }, eff: 'Focus on qualifying: +1 reliability' },
      { txt: 'The car is quicker in race trim. That is the engineers.', fx: { money: 0.3 }, eff: '+$0.3M' }] }) },
  { k: 'title-lead', w: (c) => (c.tPos === 1 && c.tStand[1] ? 3 : 0), q: (c) => ({
    q: P_(`You lead the championship by ${c.t.points - c.tStand[1].points} points. Can anyone stop you?`, `${c.tStand[1].name} are ${c.t.points - c.tStand[1].points} points behind. Are you looking over your shoulder?`),
    o: [{ txt: 'We take it one race at a time.', fx: {}, eff: 'Nothing changes' },
      { txt: 'No. This year is ours.', fx: { mor: [[c.a.di, 'high']], drama: c.tStand[1].name }, eff: `${c.d1.code} morale HIGH, ${c.tStand[1].name} take note` },
      { txt: `${c.tStand[1].name} are quicker than people think.`, fx: { money: 0.3 }, eff: '+$0.3M for keeping it classy' }] }) },
  { k: 'title-chase', w: (c) => (c.tPos === 2 && c.tStand[0].points - c.t.points <= 40 ? 3 : 0), q: (c) => ({
    q: P_(`Only ${c.tStand[0].points - c.t.points} points behind ${c.tStand[0].name}. Can you catch them?`, `Is the championship still on for ${c.t.name}?`),
    o: [{ txt: 'Absolutely. The momentum is with us.', fx: { mor: [[c.a.di, 'high']] }, eff: `${c.d1.code} morale HIGH` },
      { txt: `The pressure is on ${c.tStand[0].name}, not us.`, fx: { drama: c.tStand[0].name }, eff: 'Mind games: the leaders will read this' },
      { txt: 'We need upgrades. We are investing heavily.', fx: { money: -0.4, rel: 1 }, eff: '-$0.4M, +1 reliability' }] }) },
  { k: 'contract', w: (c) => (c.expiring ? 2 : 0), q: (c) => ({
    q: P_(`${c.expiring.name} is out of contract at the end of the year. Will he stay?`, `There are rumours ${c.expiring.name} is talking to other teams. Should you be worried?`),
    o: [{ txt: 'We want him here long-term. Talks are going well.', fx: { mor: [[c.t.drivers.indexOf(c.expiring), 'high']] }, eff: `${c.expiring.code} morale HIGH` },
      { txt: 'We are looking at all our options.', fx: { mor: [[c.t.drivers.indexOf(c.expiring), 'low']] }, eff: `${c.expiring.code} morale LOW` },
      { txt: 'Contracts are discussed in private.', fx: {}, eff: 'Nothing changes' }] }) },
  { k: 'upgrade', w: (c) => (c.upgrade ? 4 : 0), q: (c) => ({
    q: P_(`You brought a new ${c.upgrade[0].toLowerCase()} this weekend. Did it work?`, `Is the new ${c.upgrade[0].toLowerCase()} the step you hoped for?`),
    o: [{ txt: 'Yes, a clear step. Exactly what the tunnel said.', fx: { money: 0.5 }, eff: 'Sponsors are impressed: +$0.5M' },
      { txt: 'Too early to say. Ask me in two races.', fx: {}, eff: 'Nothing changes' },
      { txt: 'It did not do what the simulator promised.', fx: { rel: 1, money: -0.2 }, eff: 'Back to the drawing board: +1 reliability, -$0.2M' }] }) },
  { k: 'home', w: (c) => (c.home ? 3 : 0), q: (c) => ({
    q: P_(`${c.t.drivers[c.home.di].name} at his home race. How much did the crowd lift him?`, `A home race for ${c.t.drivers[c.home.di].name}. Was there extra pressure?`),
    o: [{ txt: 'The crowd was incredible. He was flying.', fx: { mor: [[c.home.di, 'high']] }, eff: `${c.t.drivers[c.home.di].code} morale HIGH` },
      { txt: 'Every race counts the same.', fx: {}, eff: 'Nothing changes' },
      { txt: 'Too many media duties. It distracted him.', fx: { money: 0.3 }, eff: 'The sponsors got their money\'s worth: +$0.3M' }] }) },
  { k: 'rookie', w: (c) => (c.rookie ? 3 : 0), q: (c) => ({
    q: P_(`${c.t.drivers[c.rookie.di].name} is only ${c.t.drivers[c.rookie.di].age} and scoring points. How good can he be?`, `Is ${c.t.drivers[c.rookie.di].name} a future world champion?`),
    o: [{ txt: 'World champion material. No doubt.', fx: { mor: [[c.rookie.di, 'high']] }, eff: 'Morale HIGH' },
      { txt: 'Let him grow. No pressure.', fx: { mor: [[c.rookie.di, 'med']] }, eff: 'A steady head' },
      { txt: 'He still has a lot to learn. He knows that.', fx: { rel: 1 }, eff: '+1 reliability' }] }) },
  { k: 'form', w: (c) => (c.ratedUp ? 3 : 0), q: (c) => ({
    q: P_(`${c.ratedUp.name} is in the form of his life. What has changed?`, `${c.ratedUp.name} keeps getting better. Is he your number one now?`),
    o: [{ txt: 'Confidence. He believes in the car now.', fx: { mor: [[c.t.drivers.indexOf(c.ratedUp), 'high']] }, eff: 'Morale HIGH' },
      { txt: 'Hard work in the simulator.', fx: { money: -0.2, rel: 1 }, eff: '-$0.2M simulator time, +1 reliability' },
      { txt: 'We have no number one. Both drivers are equal.', fx: {}, eff: 'Nothing changes' }] }) },
  { k: 'seat', w: (c) => (c.mine.every((r) => r.dnf || r.pos > 10) && c.d2 ? 3 : 0), q: (c) => ({
    q: P_(`Another race without points. Is ${(c.d2 || c.d1).name}'s seat safe?`, `Rumours say you are talking to other drivers. Is ${(c.d2 || c.d1).name} under pressure?`),
    o: [{ txt: 'He has our full support.', fx: { mor: [[(c.b || c.a).di, 'high']] }, eff: 'Morale HIGH' },
      { txt: 'Everyone has to earn their seat. Including him.', fx: { mor: [[(c.b || c.a).di, 'low']] }, eff: 'Morale LOW' },
      { txt: 'The car is the problem, not the drivers.', fx: { money: -0.5 }, eff: 'Sponsors get nervous: -$0.5M' }] }) },
  { k: 'bad', w: (c) => (c.mine.every((r) => r.dnf || r.pos > 10) ? 2 : 0), q: (c) => ({
    q: P_(`A tough day for ${c.t.name}. Where did it go wrong?`, `No points again. What's the plan to turn this around?`, `${c.t.name} were nowhere today. Why?`),
    o: [{ txt: 'We let our drivers down. That is on the team.', fx: { mor: c.mine.map((r) => [r.di, c.t.drivers[r.di].morale === 'low' ? 'med' : c.t.drivers[r.di].morale]) }, eff: 'Drivers feel backed (low morale lifted)' },
      { txt: `${(c.d2 || c.d1).name} has to do better.`, fx: { mor: [[(c.b || c.a).di, 'low']] }, eff: `${(c.d2 || c.d1).code} morale LOW` },
      { txt: 'The car is just not quick enough. We need upgrades.', fx: { money: -0.8 }, eff: 'Sponsors get nervous: -$0.8M' }] }) },
  { k: 'points', w: (c) => (c.a.pos >= 4 && c.a.pos <= 10 && !c.a.dnf ? 1.5 : 0), q: (c) => ({
    q: P_(`P${c.a.pos} for ${c.d1.name}. Best of the rest?`, `${c.pts} points today. Is that what ${c.t.name} can do right now?`, `Points on the board for ${c.t.name}. Happy?`),
    o: [{ txt: 'Solid. We take it and move on.', fx: {}, eff: 'Nothing changes' },
      { txt: 'Not good enough. We are here to win.', fx: { mor: [[c.a.di, 'high']], money: -0.3 }, eff: `${c.d1.code} fired up (morale HIGH), -$0.3M on extra testing` },
      { txt: 'The car is getting better every week.', fx: { money: 0.5 }, eff: 'Sponsors like that: +$0.5M' }] }) },
  { k: 'fun', w: () => 0.6, q: (c) => P_(
    { q: `What do you think of the ${c.gp} as a circuit?`, o: [{ txt: 'One of my favourites. Proper old-school.', fx: { money: 0.2 }, eff: 'The promoter loves you: +$0.2M' }, { txt: 'It is fine. Overtaking is hard.', fx: {}, eff: 'Nothing changes' }, { txt: 'I would happily never come back.', fx: { money: -0.2 }, eff: 'The promoter is not amused: -$0.2M' }] },
    { q: 'If you could sign any driver on the grid, who would it be?', o: [{ txt: `I already have the two best. ${c.d1.name} and ${c.d2 ? c.d2.name : 'him'}.`, fx: { mor: [[0, 'high'], [1, 'high']] }, eff: 'Both drivers morale HIGH' }, { txt: 'Nice try. No comment.', fx: {}, eff: 'Nothing changes' }, { txt: 'Max. Everyone says Max.', fx: { mor: [[0, 'low'], [1, 'low']], money: 0.3 }, eff: 'Your drivers heard that: both morale LOW, but the clip goes viral +$0.3M' }] },
    { q: 'Sprint weekends: love them or hate them?', o: [{ txt: 'Love them. More racing, more fun.', fx: { money: 0.2 }, eff: '+$0.2M' }, { txt: 'Hate them. Less time to set up the car.', fx: {}, eff: 'Nothing changes' }, { txt: 'Ask the mechanics. They do the overtime.', fx: { mor: [[0, 'med']] }, eff: 'The crew appreciates it' }] }) },
];
function makePress(G, R, rows) {
  G.press = {};
  G.pressHist = G.pressHist || {};
  for (const t of G.teams) {
    const c = pressCtx(G, R, rows, t);
    if (!c) continue;
    const recent = G.pressHist[t.i] || [];
    const cands = PRESS_Q.map((x) => ({ x, w: (() => { try { return x.w(c); } catch (e) { return 0; } })() * (recent.includes(x.k) ? 0.15 : 1) })).filter((y) => y.w > 0);
    let r = Math.random() * cands.reduce((s2, y) => s2 + y.w, 0), pickd = cands[0];
    for (const y of cands) { r -= y.w; if (r <= 0) { pickd = y; break; } }
    let q;
    try { q = pickd.x.q(c); } catch (e) { q = PRESS_Q.find((x) => x.k === 'points').q(c); }
    q.o = q.o.map((o) => ({ ...o, fx: { ...o.fx, mor: (o.fx.mor || []).filter(([di]) => di >= 0 && t.drivers[di]) } }));
    G.pressHist[t.i] = [pickd.x.k, ...recent].slice(0, 4);
    G.press[t.i] = { k: pickd.x.k, q: q.q, o: q.o, by: pick(REPORTERS), ans: null, gp: R.track.gp, r: G.round + 1 };
    if (!t.owner || ghostOn(G, t)) answerPress(G, t.i, Math.floor(Math.random() * 3), true);   // AI principals answer on the spot
  }
}
function answerPress(G, ti, i, ai) {
  const P = G.press && G.press[ti], t = G.teams[ti];
  if (!P || P.ans != null || !P.o[i]) return false;
  P.ans = i;
  const o = P.o[i], fx = o.fx || {};
  for (const [di, m] of fx.mor || []) setMorale(t.drivers[di], m);
  for (const [di, m] of fx.mor2 || []) if (t.drivers[di] && t.drivers[di].morale === 'high') setMorale(t.drivers[di], m);
  if (fx.money) t.money = +(t.money + fx.money).toFixed(1);
  if (fx.rel) t.rel = Math.min(99, t.rel + fx.rel);
  if (!ai || P.k === 'win' || P.k === 'clash' || Math.random() < 0.2) {
    const who = ownerOf(G, t) || `${t.short} boss`;
    G.news = [{ r: P.r || G.round + 1, gp: P.gp || '', tag: 'PRESS', title: `${who} (${t.name}): "${o.txt}"`,
      body: fx.drama ? `Asked about ${fx.drama}. That will not go down well in the other garage.` : P.q, at: Date.now() }, ...(G.news || [])].slice(0, 80);
  }
  return true;
}
function resolvePress(G) { for (const k of Object.keys(G.press || {})) if (G.press[k].ans == null) G.press[k].ans = -1; }   // skipped: "no comment", nothing changes

/* ---------------- driver of the day ---------------- */
function makeDotd(G, rows) {
  const sc = rows.map((r) => ({ r, s: (r.dnf ? -10 : 0) + Math.max(0, (r.grid || 0) - r.pos) * 1 + (r.pos === 1 ? 4 : r.pos <= 3 ? 2 : r.pos <= 10 ? 0.8 : 0) + (r.passes || 0) * 0.35 + gauss() * 1.2 }))
    .sort((a, b) => b.s - a.s).slice(0, 5);
  const ex = sc.map((x) => Math.exp(x.s / 2.5)), tot = ex.reduce((a, b) => a + b, 0);
  G.dotd = { round: G.round, cands: sc.map((x, i) => ({ id: x.r.id, ti: x.r.ti, di: x.r.di, code: x.r.code, name: x.r.name, team: x.r.team, color: x.r.color, grid: x.r.grid, pos: x.r.pos, fan: +(ex[i] / tot).toFixed(3) })), votes: {}, winner: null };
}
function voteDotd(G, pid, id) {
  const D = G.dotd;
  if (!D || D.winner || !D.cands.some((c) => c.id === id)) return false;
  D.votes[pid] = id; return true;
}
function dotdShares(G) {
  const D = G.dotd; if (!D) return [];
  const n = Object.keys(D.votes).length, np = Math.max(1, G.players.length);
  return D.cands.map((c) => { const v = Object.values(D.votes).filter((x) => x === c.id).length; return { ...c, votes: v, share: n ? c.fan * 0.55 + (v / np) * 0.45 : c.fan }; });
}
function resolveDotd(G) {
  const D = G.dotd;
  if (!D || D.winner) return;
  const sh = dotdShares(G).sort((a, b) => b.share - a.share), w = sh[0];
  if (!w) return;
  D.winner = w.id;
  const t = G.teams[w.ti], d = t.drivers[w.di];
  if (d) { d.dotdS = (d.dotdS || 0) + 1; d.dotd = (d.dotd || 0) + 1; setMorale(d, d.morale === 'low' ? 'med' : 'high'); }
  (t.stats = t.stats || {}).dotd = (t.stats.dotd || 0) + 1;
  G.news = [{ r: G.round + 1, gp: TRACKS[G.calendar[G.round]].gp, tag: 'DOTD', title: `Driver of the Day: ${w.name}`, body: `${Math.round(w.share * 100)}% of the vote for ${w.name} (${w.team}), P${w.grid} to P${w.pos}.`, at: Date.now() }, ...(G.news || [])].slice(0, 80);
}

/* ---------------- aging and retirement ---------------- */
function ageAndRetire(G) {
  const all = [...G.teams.flatMap((t) => t.drivers), ...(G.market || [])];
  for (const d of all) {
    d.age = (d.age || 24) + 1;
    d.declined = 0;                                                     // decline happens race by race (declineOld)
    if (d.age <= 24 && !d.pot && Math.random() < 0.6) { const s = pick(SKILL_KEYS); d[s] = Math.min(97, d[s] + 1); }   // still learning
  }
  const gone = [];
  for (const t of G.teams) t.drivers.forEach((d, i) => {
    if (d.contract && d.contract.signed && d.contract.years > 0) return;   // he signed a contract: he sees it out, whatever his age
    const ovr = ovrOf(d), p = d.age >= 35 ? 0.18 + (d.age - 35) * 0.13 + (ovr < 86 ? 0.15 : 0) : d.age >= 32 && ovr < 83 ? 0.25 : 0;
    if (Math.random() >= p) return;
    G.market = G.market || [];
    G.market.sort((a, b) => (b.tier === 'F1') - (a.tier === 'F1') || ovrOf(b) - ovrOf(a));
    const nd = G.market.shift() || { ...withSkills(D(`${pick(FIRST)} ${pick(LAST)}`, 'NEW', 80, 80, 80, 80)), age: 21, points: 0, wins: 0, podiums: 0, trained: 0 };
    t.drivers[i] = { ...nd, points: 0, wins: 0, podiums: 0, contract: { years: 2, salary: baseSalary(nd) }, morale: 'med' };
    gone.push({ name: d.name, age: d.age, team: t.name, wins: d.careerWins || 0, pts: d.careerPts || 0, titles: d.titles || 0, by: nd.name });
  });
  G.market = (G.market || []).filter((d) => !(d.age >= 36 && Math.random() < 0.5));
  G.retired = [...gone, ...(G.retired || [])].slice(0, 40);
  G.retiredNow = gone;
  for (const x of gone) G.news = [{ r: 0, gp: `Season ${G.season}`, tag: 'RETIRED', title: `${x.name} retires at ${x.age}`, body: `${x.team} bring in ${x.by}. ${x.wins ? `${x.wins} wins in this career. ` : ''}Thanks for the memories.`, at: Date.now() }, ...(G.news || [])].slice(0, 80);
}

/* ---------------- deals between players ---------------- */
// swap drivers (with cash either way) or just send money; the other player has to accept
function proposeDeal(G, from, to, offer) {
  const A = G.teams[from], B = G.teams[to];
  if (!A || !B || from === to || !A.owner || !B.owner) return { ok: false, why: 'Deals are between two players.' };
  const give = offer.give == null ? null : +offer.give, get = offer.get == null ? null : +offer.get, cash = clamp(+offer.cash || 0, -80, 80);
  if ((give == null) !== (get == null)) return { ok: false, why: 'Drivers move as a swap: pick one of yours and one of theirs.' };
  if (give != null && (!A.drivers[give] || !B.drivers[get])) return { ok: false };
  if (give == null && !cash) return { ok: false, why: 'An empty deal.' };
  G.deals = (G.deals || []).filter((x) => x.status === 'open' || G.round - x.round < 3);
  if (G.deals.filter((x) => x.status === 'open' && x.from === from).length >= 3) return { ok: false, why: 'You have 3 open offers already.' };
  const id = (G.dealId = (G.dealId || 0) + 1);
  G.deals.push({ id, from, to, give, get, giveName: give != null ? A.drivers[give].name : null, getName: get != null ? B.drivers[get].name : null, cash, note: String(offer.note || '').slice(0, 80), status: 'open', round: G.round });
  return { ok: true, id };
}
function answerDeal(G, id, yes) {
  const x = (G.deals || []).find((y) => y.id === id && y.status === 'open');
  if (!x) return { ok: false };
  const A = G.teams[x.from], B = G.teams[x.to];
  if (!yes) { x.status = 'declined'; return { ok: true, msg: `${B.name} turn down ${A.name}'s offer.` }; }
  if (x.give != null && (A.drivers[x.give]?.name !== x.giveName || B.drivers[x.get]?.name !== x.getName)) { x.status = 'void'; return { ok: false, why: 'The drivers have moved since the offer was made.' }; }
  const payer = x.cash > 0 ? A : B, amt = Math.abs(x.cash);
  if (amt && payer.money < amt) return { ok: false, why: `${payer.name} can't afford it.` };
  if (amt) { payer.money = +(payer.money - amt).toFixed(1); const rec = payer === A ? B : A; rec.money = +(rec.money + amt).toFixed(1); }
  if (x.give != null) { const dA = A.drivers[x.give], dB = B.drivers[x.get]; A.drivers[x.give] = dB; B.drivers[x.get] = dA; }
  x.status = 'accepted';
  const body = x.give != null ? `${x.giveName} joins ${B.name}, ${x.getName} goes to ${A.name}${amt ? `, with ${'$'}${amt}M going to ${payer === A ? B.name : A.name}` : ''}.` : `${A.name} ${x.cash > 0 ? 'send' : 'receive'} ${'$'}${amt}M ${x.cash > 0 ? 'to' : 'from'} ${B.name}.`;
  G.news = [{ r: G.round + 1, gp: 'Paddock', tag: 'DEAL', title: x.give != null ? `SWAP DEAL: ${x.giveName} for ${x.getName}` : `${A.name} and ${B.name} do a deal`, body: body + (x.note ? ` "${x.note}"` : ''), at: Date.now() }, ...(G.news || [])].slice(0, 80);
  return { ok: true, msg: body };
}


/* ---------------- contracts ---------------- */
// the season runs ~280 days; the contract window opens on day 60
const seasonDay = (G) => Math.round((G.round / Math.max(1, G.calendar.length)) * 280);
const windowOpen = (G) => seasonDay(G) >= 60;
function demandOf(G, d) {
  const ovr = ovrOf(d), base = baseSalary(d) * (1 + Math.max(0, ovr - 85) * 0.08);
  return { salary: +(base * (d.morale === 'low' ? 1.15 : 1) * (1 + 0.05 * (d.rejected || 0))).toFixed(2), years: ovr >= 90 ? 3 : ovr >= 86 ? 2 : 1, bonus: +(driverValue(d) * 0.08).toFixed(1), no1: ovr >= 90 };
}
// how likely a driver says yes (salary per race, years, signing bonus in $M, number-one status)
function acceptChance(G, ti, d, offer, fromTi) {
  const dem = demandOf(G, d), rank = perfRank(G, ti), cur = fromTi != null ? perfRank(G, fromTi) : 10;
  let x = (offer.salary / dem.salary - 1) * 2 + (offer.bonus / Math.max(0.5, dem.bonus) - 1) * 0.5;
  x += offer.years === dem.years ? 0.3 : -0.15 * Math.abs(offer.years - dem.years);
  if (dem.no1) x += offer.no1 ? 0.4 : -0.6;
  x += fromTi === ti ? 0.2 : (cur - rank) * 0.12 - 0.6 - Math.max(0, ovrOf(d) - 88) * 0.15;   // moving teams takes convincing, stars most of all; they like moving up, not down
  x += d.morale === 'high' && fromTi === ti ? 0.3 : d.morale === 'low' && fromTi === ti ? -0.5 : 0;
  x -= (d.rejected || 0) * 0.15;
  x += (repOf(G.teams[ti]) - 60) * 0.02;                                    // drivers want to drive for a big name
  return clamp(1 / (1 + Math.exp(-(x * 2))), 0.02, 0.98);
}
function offerContract(G, ti, target, offer) {
  const t = G.teams[ti];
  if (!windowOpen(G)) return { ok: false, why: 'The contract window opens on day 60.' };
  const src = G.teams[target.team], d = src && src.drivers[target.di];
  if (!d) return { ok: false };
  if (src.owner && src.i !== ti) return { ok: false, why: `${d.name} drives for another player: make them a deal instead.` };
  if (t.money < offer.bonus) return { ok: false, why: 'Not enough money for the signing bonus.' };
  if (src.i !== ti && (t.incoming || []).some((x) => x.seat === offer.seat)) return { ok: false, why: 'You already signed someone for that seat next season.' };
  const p = acceptChance(G, ti, d, offer, src.i);
  if (Math.random() < p) {
    t.money = +(t.money - offer.bonus).toFixed(1);
    t.spentRound = +((t.spentRound || 0) + offer.bonus).toFixed(1);
    d.rejected = 0;
    if (src.i === ti) { d.contract = { years: offer.years, salary: offer.salary, no1: offer.no1, signed: true }; return { ok: true, p, msg: `${d.name} signs a new ${offer.years}-year deal with ${t.name}.` }; }
    (t.incoming = t.incoming || []).push({ from: src.i, di: target.di, name: d.name, seat: offer.seat ?? 1, contract: { years: offer.years, salary: offer.salary, no1: offer.no1, signed: true } });
    return { ok: true, p, msg: `${d.name} signs for ${t.name} from next season!` };
  }
  d.rejected = (d.rejected || 0) + 1;
  return { ok: false, p, why: `${d.name} rejects ${t.name}'s offer.` };
}
// end of a season: contracts tick down, signed drivers move, AI teams re-sign or replace
function contractsSeasonEnd(G) {
  for (const t of G.teams) for (const d of t.drivers) if (d.contract) d.contract.years--;
  for (const t of G.teams) {
    for (const inc of t.incoming || []) {
      const src = G.teams[inc.from], idx = src.drivers.findIndex((x) => x.name === inc.name);
      if (idx < 0) continue;
      const mover = src.drivers[idx], leaving = t.drivers[inc.seat];
      mover.contract = { ...inc.contract, signed: true };
      t.drivers[inc.seat] = mover;
      src.drivers[idx] = { ...leaving, contract: { years: 1 + Math.floor(Math.random() * 2), salary: baseSalary(leaving) } };   // swap: your driver goes the other way
      G.news = [{ r: 0, gp: 'Transfer', tag: 'TRANSFER', title: `${mover.name} joins ${t.name}`, body: `${leaving.name} heads the other way to ${src.name}.`, at: Date.now() }, ...(G.news || [])];
    }
    t.incoming = [];
  }
  for (const t of G.teams) t.drivers.forEach((d, i) => {
    if (d.contract && d.contract.years > 0) return;
    if (t.owner) { d.contract = { years: 1, salary: +(baseSalary(d) * 1.2).toFixed(2) }; return; }   // player teams: rolled over a year at a higher wage
    if (Math.random() < 0.75 || !G.market || !G.market.length) { d.contract = { years: 1 + Math.floor(Math.random() * 3), salary: baseSalary(d) }; return; }
    G.market.sort((a, b) => ovrOf(b) - ovrOf(a));
    const nd = G.market.shift();
    G.market.push({ ...d, contract: null });
    t.drivers[i] = { ...nd, contract: { years: 2, salary: baseSalary(nd), signed: true } };
    G.news = [{ r: 0, gp: 'Transfer', tag: 'TRANSFER', title: `${nd.name} replaces ${d.name} at ${t.name}`, body: 'Silly season strikes again.', at: Date.now() }, ...(G.news || [])];
  });
}

/* ---------------- driver market ---------------- */
const FREE_AGENTS = [
  D('Zhou Guanyu', 'ZHO', 85, 85, 86, 84), D('Mick Schumacher', 'MSC', 84, 84, 85, 85), D('Jack Doohan', 'DOO', 84, 82, 82, 82),
  D('Felipe Drugovich', 'DRU', 84, 83, 85, 84), D('Pato O\'Ward', 'OWA', 84, 85, 83, 82), D('Paul Aron', 'ARO', 84, 82, 83, 82),
  D('Frederik Vesti', 'VTI', 83, 83, 84, 82), D('Leonardo Fornaroli', 'FOR', 83, 84, 84, 83), D('Richard Verschoor', 'VSR', 83, 84, 83, 82),
  D('Luke Browning', 'BRO', 83, 82, 83, 83), D('Ryo Hirakawa', 'HIR', 82, 83, 84, 84), D('Dino Beganovic', 'BEG', 82, 82, 82, 81),
];
const ovrOf = (d) => Math.round(SKILL_KEYS.reduce((a, k) => a + d[k], 0) / SKILL_KEYS.length);
// what a driver is worth: Verstappen-level (OVR 94) about $150M, OVR 90 about $67M, OVR 85 about $25M, OVR 80 about $9M
const driverValue = (d) => 150 * Math.exp((ovrOf(d) - 94) * 0.2);
const signFee = (d, fromTeam) => +(driverValue(d) * (fromTeam ? 1 : d.tier === 'F3' ? 0.35 : d.tier === 'F2' ? 0.45 : 0.6) + (d.pot ? Math.max(0, d.pot - 85) * 1.5 : 0)).toFixed(1);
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
    ...YOUNG.map(([tier, n, c, pa, cr, ty, we, pot]) => ({ ...withSkills(D(n, c, pa, cr, ty, we)), tier, pot: Math.min(97, pot + 3), points: 0, wins: 0, podiums: 0, trained: 0 })),
  ];
  refreshStaffMarket(G);
}
// saves from before the new development curve: take this season's parts off each car and put them back on with the diminishing gains
function rebaseDev(G) {
  if (!G.teams) return;
  if (G.devV2 && !G.devV3) {                                           // rescaled while AI factories were on: take that factory credit back off
    G.devV3 = 1;
    for (const t of G.teams) if (!t.owner) for (const stat of ['aero', 'power']) t[stat] = +(t[stat] - (G.round || 0) * devGain(t[stat], 0.12)).toFixed(1);
    return;
  }
  if (G.devV2) return;
  G.devV2 = 1; G.devV3 = 1;
  for (const t of G.teams) {
    const on = t.on || {};
    for (const stat of ['aero', 'power']) {
      const parts = Object.keys(UPGRADES).filter((k) => UPGRADES[k].fx[stat] && on[k]).flatMap((k) => Array(on[k]).fill(UPGRADES[k].fx[stat])).sort((a, b) => b - a);
      let v = Math.max(70, t[stat] - parts.reduce((a, b) => a + b, 0));
      for (const fx of parts) v = Math.min(99, v + devGain(v, fx));
      t[stat] = +v.toFixed(1);
    }
  }
}
// AI factories never stop: every race weekend each AI team finds a little aero and power on its own, on top of the parts it buys,
// so the field keeps moving and a player who stops spending gets caught
function aiFactory(G) {
  for (const t of G.teams) {
    if (t.owner) continue;
    t.aero = Math.min(99, +(t.aero + devGain(t.aero, rnd(0.06, 0.18))).toFixed(1));
    t.power = Math.min(99, +(t.power + devGain(t.power, rnd(0.06, 0.18))).toFixed(1));
  }
}
// driver age decline is switched off: skills no longer fade with age (set DECLINE_ON to true to bring it back). Before: from 32, a race by race chance to lose a point
// racecraft, tyre management and consistency (experience) hold. The older, the faster it goes.
const DECLINE_SKILLS = ['pace', 'quali', 'fit', 'starts', 'brake', 'wet'];
const DECLINE_ON = false;
const declineChance = (age) => (DECLINE_ON && age >= 32 ? Math.min(0.7, 0.07 * (age - 31)) : 0);
function declineOld(G) {
  const all = [...G.teams.flatMap((t) => t.drivers.map((d) => ({ d, t }))), ...(G.market || []).map((d) => ({ d, t: null }))];
  for (const { d, t } of all) {
    if (Math.random() >= declineChance(d.age || 24)) continue;
    const before = ovrOf(d), k = pick(DECLINE_SKILLS);
    d[k] = Math.max(60, d[k] - 1);
    d.declined = (d.declined || 0) + 1;
    if (t && ovrOf(d) < before) G.news = [{ r: G.round, gp: TRACKS[G.calendar[Math.max(0, G.round - 1)]].gp, tag: 'DECLINE', title: `${d.name} is slowing down: OVR ${before} → ${ovrOf(d)}`, body: `At ${d.age}, ${d.name} (${t.name}) is losing a little ${({ pace: 'raw pace', quali: 'one-lap speed', fit: 'fitness', starts: 'reaction time', brake: 'late braking', wet: 'feel in the wet' })[k]}. Experience is keeping the racecraft sharp.`, at: Date.now() }, ...(G.news || [])].slice(0, 80);
  }
}
// young drivers improve race by race, in the market or in your car, until they reach their potential
function growYoung(G) {
  const all = [...(G.market || []), ...G.teams.flatMap((t) => t.drivers)];
  for (const d of all) {
    if (!d.pot) continue;
    const tm = G.teams.find((t) => t.drivers.includes(d)), mb = tm ? mentorBoost(tm) * 0.35 : 0;
    if (Math.random() < (d.tier === 'F3' ? 0.6 : 0.45) + mb) { const k = pick(SKILL_KEYS.filter((x) => d[x] < d.pot)); if (k) d[k]++; }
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
  t.drivers[di] = { ...incoming, points: incoming.points || 0, trained: incoming.trained || 0, contract: { ...(incoming.contract || { salary: baseSalary(incoming) }), years: Math.max(2, (incoming.contract || {}).years || 0), signed: true } };
  G.market.push({ ...out });
  return { in: incoming.name, out: out.name, fee };
}

function driverStandings(G) {
  return G.teams.flatMap((t) => t.drivers.map((d, di) => ({ ...d, ti: t.i, di, team: t.name, color: t.color, owner: t.owner })))
    .sort((a, b) => b.points - a.points || b.wins - a.wins);
}
function teamStandings(G) { return G.teams.slice().sort((a, b) => b.points - a.points); }

const Sim = { SIM_RATE, PTS, LENGTHS, TEAMS, TRACKS, TYRES, UPGRADES, clamp, rnd, pick, gauss, wetLoss, wearLoss, wetClass, wetness,
  fixTrophies, fixTitles, midAwards, makeWeather, newGame, startSeason, newRace, startRace, advance, process, requestBox, cancelBox, raceView, trackPos, pastHistory, fixPast, progress, finishRace,
  buy, nextRound, driverStandings, teamStandings, fmtLap, feed, upgradeCost, getDriver, getTeam, engineerCall, wearRate,
  aduoCheck, aduoWindows, aduoGaps, aduoAt, aduoPart, aduoRank, COMP_MODES, PARTS, PART_KEYS, PART_LIFE, compPower, okComps, compAlloc, compPerRace, initComps, fitComp, newComp, parcFerme, setCompMode, compBudget, manageComps, compHazard, compLoss, RULE_CHANGES, applyRuleChanges, capCar, capDrv, rule,
  answerPress, resolvePress, voteDotd, dotdShares, resolveDotd, ageAndRetire, proposeDeal, answerDeal, makeAwards, AGES, ownerOf,
  deliverNow, penText, ghostOn, ghostHQ, UP_MAX, upsLeft, FUEL, fuelMin, coastLoss, fixSprints, rateDrivers, TEAM_CAP, teamCap, HELMET_PATTERNS, defaultHelmet, setHelmet, fixStarts, is26, ERS, PU_OF, PU26, harvestMJ, OT_MIN, ES_CAP, energyProfile26, lapEnergy, ersSwitch, aiErs, setPrediction, joinAcademy, releaseJunior, promoteJunior, academyFee, ACADEMY_MAX, academyWage, repOf, repStars, REP0, carProg, deploySC, deployVSC, scLap, towMax, qTraffic, needsStop, DF, DF_STRAIGHT, DF_CORNER, dfBest, tyreRate, REAL_LAPS, DISTANCES, raceLaps, dfIdeal, dfLoss, degClass, DEG_BASE, MODES, SPEED_MULT, speedOf, FREE_AGENTS, initMarket, signDriver, signFee, ovrOf, growYoung, refreshStaffMarket, hireCandidate, retireCar, dmgLoss, repairTime, wetProfile, SPRINT_GPS, TWO_STOP_GPS, isHome, CAP_CAR, CAP_DRV, driverValue, demandOf, acceptChance, offerContract, windowOpen, seasonDay, LIVERY_PATTERNS, setLivery, LIVERY_FINISH, baseSalary, MORALE_FX, QSEG, qualiView, qStartRun, zeroLv, TRAIN, TRAIN_DESC, trainCost, train, SPEEDS, STAFF, STAFF_LV, staffHire, staffWage, hireStaff, salaries,
  refreshOffers, signSponsor, dropSponsor, finance, seasonPrizes, CONSTRUCTOR_PRIZE, investNext, nextCarCost, SKILL_KEYS, devGain, declineChance, rebaseDev, planDry, NIGHT, trackTemp, TRACK_TEMP, ENGINES, createMyTeam, allDriverPool, expectOf, tierOf, PEOPLE, TRAITS, traitOf, resignTalk, resignCost, pressFeud, personFee, personOf, hiredBy, hirePerson, setRookieRun, rookieNeed, appealPenalty, serveDT, radar, wetLabel, failChance,  salaryOf, withSkills };
if (typeof module !== 'undefined') module.exports = Sim;
if (typeof window !== 'undefined') window.Sim = Sim;
