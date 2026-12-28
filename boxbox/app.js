/* Box Box Manager: online lobby (PeerJS, host runs the sim) and all the screens. */
(() => {
'use strict';
const { TYRES, TRACKS, UPGRADES, SIM_RATE, LENGTHS, QSEG, TRAIN, SPEEDS, STAFF, STAFF_LV } = Sim;
const PREFIX = 'boxbox-mgr-26-';
const BUILD = '20261228223658';
// Browsers keep the game's files for up to 10 minutes. Ask the server which version is current (never cached)
// and reload onto it if this copy is older, so every friend runs the same version as the host.
function freshUrl(v) { const q = new URLSearchParams(location.search); q.set('v', v); return `${location.pathname}?${q}`; }
function checkVersion() {
  return fetch(`version.json?t=${Date.now()}`, { cache: 'no-store' }).then((r) => r.json()).then((j) => {
    if (j && j.v && j.v !== BUILD) {
      let tried = null; try { tried = sessionStorage.getItem('boxbox.reloadFor'); } catch (e) { /* ignore */ }
      if (tried !== j.v) { try { sessionStorage.setItem('boxbox.reloadFor', j.v); } catch (e) { /* ignore */ } location.replace(freshUrl(j.v)); return true; }
    }
    return false;
  }).catch(() => false);
}
const $ = (s, el = document) => el.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const store = {
  get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); return true; } catch (e) { return false; } },   // false: private mode or the browser's storage is full
};

const App = {
  role: null, online: false, G: null, S: null, recvAt: 0, myIds: [], seat: null,
  peer: null, conns: new Map(), hostConn: null, lastSent: 0, built: null, err: null, modal: null, standTab: 'drivers',
  tab: 'dashboard', next: {}, gapMode: 'leader',
};

/* ===================== networking ===================== */
// Direct connections fail on some networks (campus/work wifi, strict home routers, phone carriers).
// TURN servers relay the game data when that happens; STUN helps everyone else connect directly.
const TURN_KEY = '';   // optional: Metered API key to fetch fresh relay credentials instead of the fixed ones below
const RELAY = { username: 'e58558462270b4e4059c1dca', credential: 'dqRje2IYRlQXwIsl' };   // Metered TURN (team relay), 500 MB free
const ICE = [
  { urls: ['stun:stun.l.google.com:19302', 'stun:stun.relay.metered.ca:80'] },
  { urls: 'turn:global.relay.metered.ca:80', ...RELAY },
  { urls: 'turn:global.relay.metered.ca:80?transport=tcp', ...RELAY },
  { urls: 'turn:global.relay.metered.ca:443', ...RELAY },
  { urls: 'turns:global.relay.metered.ca:443?transport=tcp', ...RELAY },
];
let iceReady = Promise.resolve();
// Cloudflare relay (1,000 GB free a month): our Cloudflare Worker hands out short-lived relay logins. Tried first;
// Metered stays as the backup.
const CF_RELAY = 'https://boxbox-relay.chetanpayyavula65.workers.dev';
if (CF_RELAY && /github\.io$/.test(location.hostname)) {               // the Worker only answers the real site
  const ctl = new AbortController(); setTimeout(() => ctl.abort(), 4000);
  iceReady = fetch(CF_RELAY, { signal: ctl.signal }).then((r) => r.json())
    .then((j) => { const l = [].concat(j.iceServers || []).filter((x) => x && x.urls); if (l.length) ICE.splice(1, 0, ...l); }).catch(() => {});
}
if (TURN_KEY) {
  iceReady = fetch(`https://openrelayproject.metered.live/api/v1/turn/credentials?apiKey=${TURN_KEY}`).then((r) => r.json())
    .then((list) => { if (Array.isArray(list) && list.length) ICE.push(...list); }).catch(() => {});
}
function peerOpts() {
  const q = new URLSearchParams(location.search), o = { debug: 1, config: { iceServers: ICE } };
  if (q.get('relayonly')) o.config.iceTransportPolicy = 'relay';   // testing: force every connection through the relay
  if (q.get('peerhost')) Object.assign(o, { host: q.get('peerhost'), port: +(q.get('peerport') || 9000), path: '/', secure: false });
  return o;
}
function genCode() { const a = 'ABCDEFGHJKMNPQRSTUVWXYZ'; return Array.from({ length: 4 }, () => a[Math.floor(Math.random() * a.length)]).join(''); }

async function hostOnline(name, saved) {
  if (typeof Peer === 'undefined') return toast('Could not load the online library. Check your connection, or use "Play on one device".');
  const code = genCode();
  setBusy('Creating room…');
  await iceReady;
  const peer = new Peer(PREFIX + code, peerOpts());
  App.peer = peer;
  peer.on('open', () => { App.role = 'host'; App.online = true; startHosting(saved, code, name); });
  peer.on('connection', (conn) => {
    if (conn.metadata && conn.metadata.wall) return addWall(conn);
    if (conn.label === 'live' || (conn.metadata && conn.metadata.live)) {      // a friend's fast lane for live car data
      App.live = App.live || new Map();
      conn.on('open', () => { App.live.set(conn.peer, conn); });
      conn.on('close', () => { if (App.live.get(conn.peer) === conn) App.live.delete(conn.peer); });
      conn.on('error', () => { if (App.live.get(conn.peer) === conn) App.live.delete(conn.peer); });
      return;
    }
    conn.on('data', (msg) => handleCmd(msg, { peer: conn.peer, conn }));
    conn.on('close', () => {
      if (App.conns.get(conn.peer) !== conn) return;
      App.conns.delete(conn.peer);
      const p = App.G && App.G.players.find((x) => x.id === conn.peer);
      if (p) { p.online = false; Sim.feed(App.G, `${p.name} disconnected.`, 'chat'); changed(); }
    });
  });
  peer.on('error', (e) => {
    if (e.type === 'unavailable-id') { peer.destroy(); return hostOnline(name, saved); }
    if (!App.role) { setBusy(null); toast(`Couldn't create the room (${e.type}). Try again or play on one device.`); }
  });
  peer.on('disconnected', () => { try { peer.reconnect(); } catch (e) { /* ignore */ } });
}
function hostOffline(name, saved) { App.role = 'host'; App.online = false; startHosting(saved, null, name); }

function startHosting(saved, code, name) {
  setBusy(null);
  let G;
  if (saved) {
    G = saved; G.code = code;
    G.players.forEach((p) => { p.online = !!p.local; });
    if (!G.players.some((p) => p.local)) G.players.unshift({ id: 'L1', name, local: true, online: true, team: null, car: null });
  } else {
    G = Sim.newGame(code);
    G.settings.regs = store.get('boxbox.regs') === '2026' ? '2026' : 'classic';
    G.players.push({ id: 'L1', name, local: true, online: true, team: null, car: null });
  }
  App.G = G;
  App.myIds = G.players.filter((p) => p.local).map((p) => p.id);
  App.seat = App.myIds[0];
  if (code) history.replaceState(null, '', `${location.pathname}?join=${code}`);
  startTicker();
  changed();
}
// Chrome slows timers in background tabs to once a second (or worse), which froze the race for everyone whenever
// the host switched apps. A tiny worker keeps the beat instead: worker timers aren't throttled like the page's.
function startTicker() {
  if (App.ticking) return;
  App.ticking = true;
  try {
    const src = 'let i=null;onmessage=(e)=>{clearInterval(i);i=setInterval(()=>postMessage(0),e.data)}';
    const w = new Worker(URL.createObjectURL(new Blob([src], { type: 'text/javascript' })));
    w.onmessage = () => hostTick(); w.onerror = () => { if (!App.tickFallback) { App.tickFallback = setInterval(hostTick, 50); } };
    w.postMessage(50); App.ticker = w;
  } catch (e) { App.tickFallback = setInterval(hostTick, 50); }
}

async function joinGame(code, name) {
  if (typeof Peer === 'undefined') return toast('Could not load the online library. Check your connection.');
  code = code.toUpperCase().replace(/[^A-Z]/g, '');
  if (code.length !== 4) return toast('Room codes have 4 letters.');
  setBusy('Joining room ' + code + '…');
  await iceReady;
  const peer = new Peer(peerOpts());
  App.peer = peer;
  peer.on('open', () => {
    let tries = 0, timer = null;
    const attempt = () => {
      tries++;
      setBusy(tries > 1 ? `Still connecting to ${code}… trying again` : `Joining room ${code}…`);
      const conn = peer.connect(PREFIX + code, { reliable: true });
      App.hostConn = conn;
      timer = setTimeout(() => {
        if (App.S) return;
        try { conn.close(); } catch (e) { /* ignore */ }
        if (tries < 2) return attempt();
        setBusy(null);
        toast("Couldn't connect to that room. Check the code and that the host has the game open. If it still fails, this network is blocking it: try a phone hotspot, or have someone else host.");
      }, 20000);
      wire(conn);
    };
    const wire = (conn) => {
    conn.on('open', () => { conn.send({ t: 'hello', name }); });
    conn.on('data', (msg) => {
      if (conn !== App.hostConn) return;              // a slow first attempt that opened late
      if (msg.t === 'welcome' && msg.build && msg.build !== BUILD && !/^__/.test(BUILD)) { setBusy('Updating to the host\'s version…'); location.replace(freshUrl(msg.build)); return; }
      if (msg.t === 'welcome') { App.role = 'client'; App.online = true; App.myIds = [msg.id]; App.seat = msg.id; clearTimeout(timer); history.replaceState(null, '', `${location.pathname}?join=${code}`); openLive(peer, code); }
      if (msg.t === 'state') { setBusy(null); const o = msg.j ? unpackCars(JSON.parse(msg.j)) : msg.s; if (o.ps) App.maxPs = Math.max(App.maxPs || 0, o.ps); App.S = { ...(App.S || {}), ...o }; if (o.race || o.quali || !App.S.race) App.recvAt = performance.now(); render(); }
      if (msg.t === 'denied') { setBusy(null); toast(msg.why); }
      if (msg.t === 'toast') toast(msg.msg);
    });
    conn.on('close', () => { if (App.hostConn === conn && App.S) { App.err = 'The host left the game.'; render(); } });
    };
    attempt();
  });
  peer.on('error', (e) => {
    setBusy(null);
    toast(e.type === 'peer-unavailable' ? `No room called ${code}. Check the code with your host.` : `Connection problem (${e.type}).`);
  });
}

function act(cmd) {
  cmd.seat = cmd.seat || App.seat;
  if (App.role === 'host') handleCmd(cmd, { local: true });
  else if (App.hostConn && App.hostConn.open) App.hostConn.send(cmd);
}

function broadcast() {
  const s = snapshot();
  const sidNow = `${s.phase}-${s.round}`;
  if (App.lastSid !== sidNow) { App.lastSid = sidNow; App.ps = (App.ps || 0) + 1; }
  s.ps = App.ps;                                                   // session serial: friends ignore anything from an older session
  App.S = s; App.recvAt = performance.now();
  if (App.conns.size) {
    // Keep updates small (friends on a relay use data): parts that rarely change are only sent when they do,
    // and live timing numbers are rounded. JSON also turns Infinity into null, which the binary packer can't send.
    const round = (k, v) => (typeof v === 'number' && !Number.isInteger(v) ? Math.round(v * 1000) / 1000 : v);
    const parts = {}, liveNow = s.phase === 'race' || s.phase === 'quali', tNow = performance.now();
    App.slowCache = App.slowCache || { at: 0, parts: {} };
    const refreshSlow = !liveNow || tNow - App.slowCache.at >= 4000;   // (teams/history/replays then only go out every 12 s)
    for (const k of STICKY) {
      if (liveNow && SLOW_STICKY.has(k) && !refreshSlow && k in App.slowCache.parts) { parts[k] = App.slowCache.parts[k]; continue; }
      parts[k] = JSON.stringify(s[k] ?? null);
      if (SLOW_STICKY.has(k)) App.slowCache.parts[k] = parts[k];
    }
    if (refreshSlow) App.slowCache.at = tNow;
    const feedFor = new Map();                                   // team radio only goes to that team
    const feedPart = (ti) => { if (!feedFor.has(ti)) feedFor.set(ti, JSON.stringify((s.feed || []).filter((f) => f.to == null || f.to === ti))); return feedFor.get(ti); };
    const liveObj = Object.fromEntries(Object.entries(s).filter(([k]) => !STICKY.includes(k)));
    const live = liveObj;
    // tows are a team secret: each friend only gets their own team's tow plan
    const liveFor = new Map();
    const livePart = (ti) => {
      if (s.phase === 'prerace' && s.race) { if (!liveFor.has(ti)) liveFor.set(ti, { ...liveObj, race: hideStart(s.race, ti) }); return liveFor.get(ti); }
      if (!s.quali) return live;
      if (!liveFor.has(ti)) {
        const q = s.quali, tow = q.tow && q.tow[ti] ? { [ti]: q.tow[ti] } : {};
        liveFor.set(ti, { ...liveObj, quali: { ...q, tow, cars: q.cars.map((c) => (c.ti === ti || !c.towing ? c : { ...c, towing: false })) } });
      }
      return liveFor.get(ti);
    };
    for (const c of App.conns.values()) {
      if (!c.open) continue;
      // a friend on a slow connection: if the last updates haven't gone out yet, skip this one rather than queue it
      // (a queue makes their screen fall further and further behind). The next one they get is a full refresh.
      const dc = c.dataChannel, backed = (c.bufferSize || 0) > 1 || (dc && dc.bufferedAmount > 48000);
      if (backed) { c.__lagged = true; continue; }
      if (c.__lagged) { c.__lagged = false; c.__n = 0; }   // cars resent in full; the big parts they already have are not sent again
      c.__last = c.__last || {};
      const me = App.G.players.find((p) => App.conns.get(p.id) === c), myTi = me && me.team != null ? me.team : -1, mine = { ...parts, feed: feedPart(myTi) };
      // during a session the team data (money, parts wear...) changes all the time but nobody needs it every
      // third of a second: it goes out at most every 4 s, which is most of the saving for friends on the relay
      const liveSess = s.phase === 'race' || s.phase === 'quali', nowB = performance.now();
      c.__at = c.__at || {};
      const keys = STICKY.filter((k) => c.__last[k] !== mine[k] && !(liveSess && SLOW_STICKY.has(k) && nowB - (c.__at[k] || 0) < (k === 'teams' || k === 'history' || k === 'replays' ? 12000 : 4000)));
      const extra = keys.map((k) => `"${k}":${mine[k]}`);
      keys.forEach((k) => { c.__last[k] = mine[k]; c.__at[k] = nowB; });
      const lc = App.live && App.live.get(c.peer), ldc = lc && lc.dataChannel;
      if (liveSess && lc && lc.open && ldc && ldc.readyState === 'open') {
        // fast lane: updates may arrive out of order, so a late one never holds up the newer ones behind it
        if (!((lc.bufferSize || 0) > 1 || ldc.bufferedAmount > 48000)) {
          const lv = packCars(lc, livePart(myTi), round);
          lc.__q = (lc.__q || 0) + 1;
          try { lc.send({ t: 'live', q: lc.__q, j: lv }); } catch (e) { /* the normal connection still works */ }
          lc.__stuck = 0;
        } else {
          lc.__n = 0;                                                  // backed up: the next one it gets has every car
          lc.__stuck = lc.__stuck || performance.now();
          if (performance.now() - lc.__stuck > 3000) { App.live.delete(c.peer); try { lc.close(); } catch (e) { /* ignore */ } c.__n = 0; }   // stuck: back to the normal connection
        }
        if (extra.length) c.send({ t: 'state', j: `{${extra.join(',')}}` });
      } else {
        const lv = packCars(c, livePart(myTi), round);
        c.send({ t: 'state', j: extra.length ? `${lv.slice(0, -1)}${lv.length > 2 ? ',' : ''}${extra.join(',')}}` : lv });
      }
    }
  }
  sendWalls(s);
  App.lastSent = performance.now();
}
/* ---------- pit wall site (/boxbox-pitwall/): watches a room by its code, never joins it ---------- */
// It only ever gets what everyone on the pit lane could see. Team orders, box calls, fuel, engine modes, parts wear and
// team-only radio are never sent, so a rival can't use it to read your strategy.
const WALL_CAR = ['id', 'ti', 'di', 'code', 'name', 'pos', 'grid', 'lap', 'st', 's', 'e', 'p', 'pit', 'po', 'pst', 'bk', 'dnfT', 'dnfF', 'dnfCause', 'drs', 'ot', 'otAvail', 'pen', 'tyre', 'wear', 'w0', 'age', 'stops', 'sec', 'lsec', 'bsec', 'last', 'best', 'used', 'wetUsed', 'pitlane', 'gap', 'int', 'active', 'elim', 'leg', 'runs', 'drop', 'del', 'qgap', 'q', 'gridPen', 'damage', 'limp', 'dt', 'x'];
const WALL_VIEW = ['ti', 'laps', 'lap', 't', 'speed', 'paused', 'countdown', 'over', 'lights', 'temp', 'sc', 'scCar', 'scFrom', 'vsc', 'kind', 'minStops', 'w', 'forecast', 'fastest', 'bsec', 'night', 'flag', 'brk', 'seg', 'segName', 'keep', 'segStart', 'len', 'qbsec', 'wprof'];
// start tyres, fuel and engine parts are a team secret on the grid: until the lights go out everyone only gets their own
const hideStart = (v, ti) => (v ? { ...v, cars: v.cars.map((c) => (c.ti === ti ? c : { ...c, tyre: null, fuel: null, comp: null, auto: null })) } : v);
const pickKeys = (o, keys) => { const out = {}; for (const k of keys) if (o[k] !== undefined) out[k] = o[k]; return out; };
// how fast each car really is here, as a pit wall would know it from practice: seconds a lap against the reference, tyre wear
// per lap on mediums, racecraft, consistency, starts, wet skill, fitness, how quick its pit stops are, reliability. Rounded, and
// not broken down: nothing says why a car is quick (wing level, engine parts, staff and so on stay secret).
function wallPerf(G) {
  const R = G.race; if (!R || !R.cars) return {};
  const key = `${G.season}.${G.round}.${R.kind}.${G.phase === 'race' ? 1 : 0}`; if (App.perfKey === key && App.perfR === R) return App.perf;
  const out = {};
  for (const c of R.cars) {
    const d = getDriver(G, c), t = getTeam(G, c), clean = { ...c, order: null, lap: 0, tyre: 'M' };
    const p = carPerf(G, c) + driverPace(G, c) + (90 - d.brake) * R.track.pw * 0.02 - reBonus(G, c) + compLoss(G, c) + dfLoss(R.track, c.df) + ((MORALE_FX[d.morale || 'med'] || {}).pace || 0);
    const W = R.W; let wr; try { R.W = { w0: 0, rain: null, forecast: {} }; wr = wearRate(G, clean, 'M', 'normal'); } finally { R.W = W; }
    out[c.id] = [+p.toFixed(2), +(wr * 100).toFixed(2), d.craft, d.cons, d.starts, d.wet, d.fit, +(((t.on || {}).crew || 0) * 0.25 + ((t.staff || {}).pitchief || 0) * 0.1).toFixed(1), Math.round(t.rel / 5) * 5];
  }
  App.perfKey = key; App.perfR = R; App.perf = out; return out;
}
const wallView = (v, perf, R) => (v ? { ...pickKeys(v, WALL_VIEW), ...(R ? { full: Math.round(26 / R.wearScale), neutral: R.neutral || 0, radar: v.lap ? radar(R, Math.max(1, v.lap)).map((x) => +x.w.toFixed(2)) : null } : {}), cars: (v.cars || []).map((c) => { const o = pickKeys(c, WALL_CAR); if (perf && perf[c.id]) o.x = perf[c.id]; return o; }), ...(v.forecast ? { forecast: pickKeys(v.forecast, ['pct', 'around', 'heavy', 'wetStart']) } : {}) } : null);
function wallPart(s) {
  const who = (t) => (t.owners || []).map((id) => (s.players.find((p) => p.id === id) || {}).name).filter(Boolean).join(' + ');
  return { phase: s.phase, round: s.round, season: s.season, code: s.code, ps: s.ps, is26: (s.settings || {}).regs === '2026', gp: (TRACKS[s.calendar[s.round]] || {}).gp || '', rounds: s.calendar.length, rules: (s.meta || {}).rules || {},
    teams: s.teams.map((t) => ({ i: t.i, short: t.short, name: t.name, color: t.color, who: who(t), aero: t.aero, power: t.power, dr: t.drivers.map((d) => d.code) })),
    feed: (s.feed || []).filter((f) => f.to == null).slice(-24).map((f) => ({ id: f.id, txt: f.txt, k: f.k, lap: f.lap })),
    race: wallView(s.phase === 'prerace' ? hideStart(s.race, -1) : s.race, s.race ? wallPerf(s.G || App.G) : null, (s.G || App.G || {}).race), quali: wallView(s.quali),
    results: s.phase === 'results' && s.results ? { rows: (s.results.rows || []).slice(0, 22).map((x) => ({ code: x.code, pos: x.pos, dnf: !!x.dnf, pts: x.pts })) } : null };
}
function addWall(conn) {
  App.walls = App.walls || new Set();
  conn.on('data', () => { conn.__seen = performance.now(); });
  conn.on('open', () => {
    conn.__seen = performance.now(); pruneWalls();
    if (App.walls.size >= 10) { try { conn.send({ t: 'denied', why: 'This room already has 10 pit walls open.' }); setTimeout(() => conn.close(), 500); } catch (e) { /* ignore */ } return; }
    App.walls.add(conn); if (App.S) sendWalls(App.S);
  });
  const drop = () => App.walls.delete(conn);
  conn.on('close', drop); conn.on('error', drop);
}
// a closed tab doesn't always say goodbye: a pit wall checks in every few seconds, and one that stops is dropped
function pruneWalls() { for (const c of App.walls) if (performance.now() - (c.__seen || 0) > 75000 || (c.peerConnection && /failed|closed|disconnected/.test(c.peerConnection.iceConnectionState || ''))) { App.walls.delete(c); try { c.close(); } catch (e) { /* ignore */ } } }
function sendWalls(s) {
  if (!App.walls || !App.walls.size) return;
  pruneWalls();
  let part = null;
  const round = (k, v) => (typeof v === 'number' && !Number.isInteger(v) ? Math.round(v * 1000) / 1000 : v);
  try {
    for (const c of App.walls) {
      const dc = c.dataChannel;
      if (!c.open || (c.bufferSize || 0) > 1 || (dc && dc.bufferedAmount > 48000)) { c.__n = 0; continue; }
      part = part || wallPart(s);
      c.send({ t: 'wall', j: packCars(c, part, round) });
    }
  } catch (e) { /* a pit wall can never stop the game */ }
}
// Only the cars whose data changed since the last update go to each friend (the rest of a car's motion is worked out
// on their screen), which cuts the data a friend on the relay uses by about 90%. Every 20th update is complete.
function packCars(conn, obj, round) {
  const sid = `${obj.phase}-${obj.round}`;
  if (conn.__sid !== sid) { conn.__sid = sid; conn.__cc = {}; conn.__n = 0; }
  const full = conn.__n++ % 60 === 0, out = { ...obj }, add = {};
  for (const k of ['race', 'quali']) {
    const v = obj[k];
    if (!v || !Array.isArray(v.cars)) continue;
    const cache = conn.__cc[k] || (conn.__cc[k] = new Map()), ch = [];
    // the gap texts tick every update; a car isn't resent just for those (friends' screens work gaps out themselves)
    for (const car of v.cars) { const j = JSON.stringify(car, round), key = k === 'race' ? JSON.stringify({ ...car, gap: 0, int: 0 }, round) : j; if (full || cache.get(car.id) !== key) { cache.set(car.id, key); ch.push(j); } }
    const { cars, ...rest } = v;
    out[k] = { ...rest, co: v.cars.map((x) => x.id), cd: '__CD_' + k + '__', ...(full ? { cfull: 1 } : {}) };
    add[k] = `[${ch.join(',')}]`;
  }
  let j = JSON.stringify({ ...out, sid }, round);
  for (const k in add) j = j.replace(`"__CD_${k}__"`, add[k]);
  return j;
}
// on a friend's screen: put the cars back together from the changed ones
const CarCache = { sid: null, m: {} };
// the fast lane (live car data): out-of-order delivery, so every car keeps the version it came with and an older
// update arriving late never overwrites a newer one
function openLive(peer, code) {
  try {
    if (App.liveConn) { try { App.liveConn.close(); } catch (e) { /* ignore */ } }
    const lc = peer.connect(PREFIX + code, { reliable: false, label: 'live', metadata: { live: 1 } });
    App.liveConn = lc; App.liveQ = 0;
    lc.on('data', (m) => { if (lc === App.liveConn && m && m.t === 'live' && m.j) applyLive(JSON.parse(m.j), m.q || 0); });
    lc.on('close', () => { if (App.liveConn === lc) App.liveConn = null; });
    lc.on('error', () => { /* the normal connection carries everything */ });
  } catch (e) { /* the normal connection carries everything */ }
}
function applyLive(o, q) {
  if (o.ps && o.ps < (App.maxPs || 0)) return;                       // from a session that's already over
  if (o.ps) App.maxPs = Math.max(App.maxPs || 0, o.ps);
  const newer = q > (App.liveQ || 0);
  if (o.sid && o.sid !== CarCache.sid) { if (!newer) return; CarCache.sid = o.sid; CarCache.m = {}; CarCache.v = {}; CarCache.co = {}; }
  CarCache.v = CarCache.v || {}; CarCache.co = CarCache.co || {};
  for (const k of ['race', 'quali']) {
    const v = o[k];
    if (!v || !v.co) continue;
    if (!CarCache.m[k] || (v.cfull && newer)) { CarCache.m[k] = new Map(); CarCache.v[k] = new Map(); }
    const m = CarCache.m[k], ver = CarCache.v[k] || (CarCache.v[k] = new Map());
    for (const car of v.cd || []) if ((ver.get(car.id) ?? -1) < q) { m.set(car.id, car); ver.set(car.id, q); }
    if (newer || !CarCache.co[k]) CarCache.co[k] = v.co;
    v.cars = CarCache.co[k].map((id) => m.get(id)).filter(Boolean);
    delete v.cd; delete v.co; delete v.cfull;
  }
  if (newer) { App.liveQ = q; App.S = { ...(App.S || {}), ...o }; App.recvAt = performance.now(); }
  else if (App.S) for (const k of ['race', 'quali']) if (o[k] && App.S[k]) App.S[k] = { ...App.S[k], cars: o[k].cars };   // late: only its newer cars count
  render();
}
function unpackCars(o) {
  if (!o.sid) return o;
  if (CarCache.sid !== o.sid) { CarCache.sid = o.sid; CarCache.m = {}; }
  for (const k of ['race', 'quali']) {
    const v = o[k];
    if (!v || !v.co) continue;
    const m = v.cfull || !CarCache.m[k] ? (CarCache.m[k] = new Map()) : CarCache.m[k];
    for (const car of v.cd || []) m.set(car.id, car);
    v.cars = v.co.map((id) => m.get(id)).filter(Boolean);
    delete v.cd; delete v.co; delete v.cfull;
  }
  return o;
}
const SLOW_STICKY = new Set(['past', 'gaps', 'social', 'trophies', 'sprints', 'talks', 'grudges', 'midAwards', 'teams', 'history', 'market', 'staffMarket', 'news', 'press', 'dotd', 'deals', 'awards', 'hall', 'hof', 'meta', 'replays', 'seasonPrize']);
const STICKY = ['swapAsk', 'past', 'gaps', 'seasonClips', 'pred', 'predPts', 'teams', 'feed', 'history', 'players', 'calendar', 'settings', 'results', 'seasonPrize', 'ready', 'market', 'staffMarket', 'news', 'press', 'dotd', 'deals', 'awards', 'hall', 'hof', 'meta', 'replays', 'social', 'trophies', 'sprints', 'talks', 'grudges', 'midAwards', 'launch', 'celebrate', 'celebNow'];
// hall of fame across every career played on this device (the host's), merged with this game's seasons
function hofList() {
  const G = App.G;
  let all = [];
  try { all = JSON.parse(store.get('boxbox.hof') || '[]'); } catch (e) { all = []; }
  const keys = new Set(all.map((x) => x.key));
  const add = (G.hall || []).filter((x) => !keys.has(x.key));
  if (add.length) { all = [...add, ...all].sort((a, b) => b.at - a.at).slice(0, 60); store.set('boxbox.hof', JSON.stringify(all)); }
  return all;
}
function changed() { save(); broadcast(); render(); }

function snapshot() {
  const G = App.G;
  if (G.phase !== 'race' && G.phase !== 'quali' && G.phase !== 'prerace') { try { Sim.fixSprints(G); Sim.fixTrophies(G); Sim.midAwards(G); if (G.phase === 'hq') Sim.aduoCheck(G); } catch (e) { /* never block the game */ } try { Sim.fixTitles(G); } catch (e) { /* never block the game */ } try { Sim.fixPast(G); } catch (e) { /* never block the game */ } try { gapFill(G); } catch (e) { /* never block the game */ } }
  return {
    swapAsk: G.swapAsk || [], phase: G.phase, code: G.code, online: App.online, round: G.round, calendar: G.calendar, settings: G.settings,
    players: G.players, ready: G.ready, feed: G.feed.slice(G.phase === 'race' || G.phase === 'quali' ? -16 : -40), results: G.results, history: G.history,
    season: G.season, seasonPrize: G.seasonPrize, market: G.market, staffMarket: G.staffMarket, news: G.news || [],
    social: (G.social || []).slice(0, 40), trophies: G.trophies || [], sprints: G.sprints || [], talks: G.talks || [], grudges: G.grudges || [], midAwards: G.midAwards || null, aduo: G.aduo || null, launch: G.launch || null, celebrate: G.celebrate || null, celebNow: G.celebNow || null,
    replays: G.replays || [], seasonClips: G.phase === 'final' ? G.seasonClips || [] : [], pred: G.pred || {}, predPts: G.predPts || {}, past: G.past || [], gaps: G.gaps || [],
    press: G.press || null, dotd: G.dotd ? { ...G.dotd, shares: Sim.dotdShares(G) } : null, deals: G.deals || [], awards: G.awards || null, hall: G.hall || [], hof: hofList(),
    meta: { caps: G.teams.map((t) => Sim.capCar(G, t)), teamCaps: G.teamCaps || null, rules: G.rules || {}, ruleChanges: G.ruleChanges || [], retired: G.retired || [], retiredNow: G.retiredNow || [], alloc: Sim.compAlloc(G), perRace: +Sim.compPerRace(G).toFixed(1), capCar: Sim.capCar({ ...G, teamCaps: null }), capDrv: Sim.capDrv(G) },
    teams: G.teams.map((t) => ({ ...t, drivers: t.drivers.map((d) => ({ ...d })) })),
    race: G.race && (G.phase === 'prerace' || G.phase === 'race') ? Sim.raceView(G) : null,
    quali: G.race && G.phase === 'quali' ? Sim.qualiView(G) : null,
  };
}

/* ---------- race weekend log: everything that happens, kept on the host's computer, one entry per weekend ----------
   qualifying laps, grid, every lap time and gap, tyres and wear, stops, safety cars, weather, penalties, retirements, the news feed and
   the standings. Other players' private radio, engine modes and fuel are left out. It never leaves this browser and never touches the save. */
const Rec = { d: null, fid: 0, dirty: false, R: null };
const recKey = (G, r) => `boxbox.log.${App.slot || 1}.${G.season || 1}.${r}`;
const recOwn = (G) => G.players.filter((p) => p.local && p.team != null).map((p) => p.team);
function recOpen(G) {
  if (!G.cid) G.cid = Math.random().toString(36).slice(2, 10);
  const r = G.round, id = `${App.slot}.${G.cid}.${G.season || 1}.${r}`; if (Rec.id === id) return Rec.d;
  recSave(G); let d = null; try { d = JSON.parse(store.get(recKey(G, r)) || 'null'); } catch (e) { /* start fresh */ } if (!d || d.cid !== G.cid) d = null;
  const first = Rec.id == null || Rec.cid !== G.cid; Rec.id = id; Rec.cid = G.cid; Rec.key = recKey(G, r);
  if (first) Rec.fid = d ? d.fid || 0 : G.feedId;
  return (Rec.d = d || { v: 1, cid: G.cid, s: G.season || 1, r, gp: (TRACKS[G.calendar[r]] || {}).gp, at: Date.now(), feed: [], fid: Rec.fid });
}
function recSave() {
  if (!Rec.dirty || !Rec.d) return; Rec.dirty = false; Rec.d.fid = Rec.fid;
  if (!store.set(Rec.key, JSON.stringify(Rec.d)) && !Rec.warned) { Rec.warned = true; toast('⚠ The race log could not be saved: this browser\'s storage is full.'); }
}
// the career save always comes first: if space runs out, the oldest logs lose their news feed
function recTrim() {
  try { const ks = []; for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); if (k.startsWith('boxbox.log.') && k !== Rec.key) ks.push(k); }
    const l = ks.map((k) => [k, JSON.parse(localStorage.getItem(k))]).filter((x) => x[1] && x[1].feed && x[1].feed.length).sort((a, b) => a[1].at - b[1].at)[0]; if (!l) return false;
    l[1].feed = []; return store.set(l[0], JSON.stringify(l[1])); } catch (e) { return false; }
}
function recTick(G) {
  if (!G || !G.calendar || G.round >= G.calendar.length || !['hq', 'quali', 'prerace', 'race', 'results'].includes(G.phase)) return;
  const d = recOpen(G), own = recOwn(G), R = G.race;
  if (G.feedId < Rec.fid) Rec.fid = 0;
  if (G.feedId > Rec.fid) { for (const f of G.feed) if (f.id > Rec.fid && (f.to == null || own.includes(f.to))) { d.feed.push([G.phase[0] + (R && R.kind === 'sprint' ? 's' : ''), f.lap || '', f.k, f.txt]); Rec.dirty = true; } Rec.fid = G.feedId; }
  if (!R || !R.cars) return;
  if (G.phase === 'quali' && R.Q) {
    if (Rec.Q !== R) { Rec.Q = R; Rec.ql = {}; Rec.qs = {}; d.cars = G.teams.map((t) => [t.short, t.aero, t.power]); }
    for (const c of R.cars) { const q = c.qs; if (!q || q.last == null) continue; const k = `${R.Q.seg}|${JSON.stringify(q.last)}`; if (Rec.qs[c.id] === k) continue; Rec.qs[c.id] = k; (Rec.ql[c.id] = Rec.ql[c.id] || []).push([R.Q.seg + 1, typeof q.last === 'number' ? +q.last.toFixed(3) : q.last, q.tyre, q.del ? 1 : 0, Math.round(R.Q.t)]); }
  }
  if (G.phase === 'race' && !R.over) {
    if (Rec.R !== R) { Rec.R = R; Rec.lap = {}; Rec.wear = {}; Rec.own = {}; Rec.sc = []; Rec.wet = []; Rec.st = ''; }
    const lead = Math.max(0, ...R.cars.map((c) => c.lap)), st = R.sc ? 'SC' : R.vsc ? 'VSC' : '';
    if (st !== Rec.st) { const x = Rec.sc[Rec.sc.length - 1]; if (Rec.st && x) x[2] = lead + 1; if (st) Rec.sc.push([st, lead + 1, null]); Rec.st = st; }
    Rec.wet[lead] = +Sim.wetness(R.W, Math.max(1, lead + 1)).toFixed(2);
    for (const c of R.cars) if (c.lap !== Rec.lap[c.id]) { Rec.lap[c.id] = c.lap; (Rec.wear[c.id] = Rec.wear[c.id] || [])[c.lap] = Math.round((c.wear || 0) * 100); if (own.includes(c.ti)) (Rec.own[c.id] = Rec.own[c.id] || [])[c.lap] = [c.mode, c.order || '', c.fuelLeft != null ? +c.fuelLeft.toFixed(1) : null]; }
  }
}
// career records for gaps (pole to P2, winner to P2, grands prix only): small, in the save, so friends see them too
// one entry: [season, round, 'q' or 'r', gp, first, his team, second, his team, seconds]
function gapAdd(G, d) {
  const put = (k, a, b, v) => { if (!a || !b || v == null || !isFinite(v) || v < 0) return; G.gaps = (G.gaps || []).filter((x) => !(x[0] === d.s && x[1] === d.r && x[2] === k)); G.gaps.push([d.s, d.r, k, d.gp || '', a.code, a.team, b.code, b.team, +v.toFixed(3)]); };
  const q = d.quali && d.quali.cars, r = d.race && d.race.rows;
  if (q && q[0] && q[1] && q[0].q === 1 && q[1].q === 2 && q[0].t != null && q[1].t != null) put('q', q[0], q[1], q[1].t - q[0].t);
  if (r && r[0] && r[1] && !r[0].dnf && !r[1].dnf) { const m = /^\+(\d+(?:\.\d+)?)s?$/.exec(String(r[1].gap || '').trim()); if (m) put('r', r[0], r[1], +m[1]); }   // a lapped P2 has no gap in seconds
}
// races from before these records existed: read them once from the race logs on this computer
function gapFill(G) {
  if (App.gapFor === G) return; App.gapFor = G; if (!G.cid) return;
  const have = new Set((G.gaps || []).map((x) => `${x[0]}.${x[1]}.${x[2]}`)), S0 = G.season || 1, pre = `boxbox.log.${App.slot || 1}.`;
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i); if (!k.startsWith(pre)) continue; const [s, r] = k.slice(pre.length).split('.').map(Number);
    if (!(s < S0 || (s === S0 && (r < G.round || (r === G.round && (G.phase === 'results' || G.phase === 'final')))))) continue;
    if (have.has(`${s}.${r}.q`) && have.has(`${s}.${r}.r`)) continue;
    let d = null; try { d = JSON.parse(localStorage.getItem(k)); } catch (e) { /* skip it */ } if (d && d.cid === G.cid) gapAdd(G, { ...d, s, r });
  }
}
function recQuali(G) {                                                     // qualifying is over: every lap, every segment, the grid
  const d = recOpen(G), R = G.race, own = recOwn(G);
  d[R.kind === 'sprint' ? 'sprintQuali' : 'quali'] = { at: Date.now(), wet: R.W.w0 || 0, fc: R.W.forecast ? { pct: R.W.forecast.pct, around: R.W.forecast.around } : null,
    cars: R.cars.slice().sort((a, b) => (a.qpos || 99) - (b.qpos || 99)).map((c) => ({ code: Sim.getDriver(G, c).code, team: G.teams[c.ti].short, q: c.qpos, t: c.q != null && isFinite(c.q) ? +c.q.toFixed(3) : null, out: c.qElim || null, grid: c.grid, pen: c.gridPen || 0, pl: c.pitlane ? 1 : 0, laps: (Rec.ql || {})[c.id] || [], ...(own.includes(c.ti) ? { df: c.df } : {}) })) };
  Rec.dirty = true; if (R.kind !== 'sprint') gapAdd(G, { s: d.s, r: d.r, gp: d.gp, quali: d.quali });
}
function recRace(G) {                                                      // the flag: classification with every gap, every lap of every car, and the standings after it
  const d = recOpen(G), R = G.race, res = G.results; if (!R || !res || !res.rows) return; const by = new Map(G.players.map((p) => [p.id, p.name])), own = recOwn(G), n2 = (x) => (x != null && isFinite(x) ? +x.toFixed(3) : null), me = Rec.R === R;
  const w = R.cars[res.rows[0].id], tot = (c) => c.cross[c.lap] + (c.pen || 0);
  d[R.kind === 'sprint' ? 'sprint' : 'race'] = { at: Date.now(), laps: R.laps, sc: me ? Rec.sc : [], wet: me ? Rec.wet : [], fastest: R.fastest.car != null ? [Sim.getDriver(G, R.cars[R.fastest.car]).code, n2(R.fastest.t), R.fastest.lap] : null, margin: res.rows[1] && !res.rows[1].dnf ? n2(tot(R.cars[res.rows[1].id]) - tot(w)) : null,
    rows: res.rows.map((x) => { const c = R.cars[x.id], t = G.teams[x.ti]; return { pos: x.pos, code: x.code, name: x.name, team: t.short, by: (t.owners || []).map((o) => by.get(o)).filter(Boolean).join('+'), grid: x.grid, q: x.qpos, pl: c.pitlane ? 1 : 0, gap: x.gap, behind: x.dnf ? null : n2(tot(c) - tot(w)), time: n2(c.cross[c.lap]), pen: x.pen, best: n2(x.best), pts: x.pts, dnf: x.dnf ? 1 : 0, cause: x.cause, laps: c.lap, passes: x.passes, inc: x.inc, led: x.led, dmg: x.damage,
      pits: (c.pitLaps || []).map((l, i) => [l, (x.pits || [])[i] ?? null]), tyres: (c.stintLog || []).map((y) => [y.c, y.from]), at: c.cross.slice(0, c.lap + 1).map((y) => (y != null && isFinite(y) ? +y.toFixed(2) : null)), wear: me ? Rec.wear[c.id] || [] : [], ...(own.includes(c.ti) ? { fuel: c.fuel, drive: me ? Rec.own[c.id] || [] : [], df: c.df } : {}) }; }),
    points: G.teams.flatMap((t) => t.drivers.map((y) => [y.code, y.points])).sort((a, b) => b[1] - a[1]), teams: G.teams.map((t) => [t.short, t.points]).sort((a, b) => b[1] - a[1]) };
  Rec.dirty = true; if (R.kind !== 'sprint') gapAdd(G, { s: d.s, r: d.r, gp: d.gp, race: d.race });
}
// the race before the log existed: its gaps and lap times are still in the save, so keep those too
function recBack(G) {
  const res = G && G.results, h = res && !res.sprint && (G.history || []).find((x) => x.round === res.round && x.rows); if (!h || !res.rows || G.phase !== 'hq') return;
  for (const x of h.rows) if (x.gap == null) { const y = res.rows.find((z) => z.id === x.id); if (y) x.gap = y.gap; }
  const k = recKey(G, res.round); if (!G.cid || store.get(k)) return;
  store.set(k, JSON.stringify({ v: 1, cid: G.cid, s: G.season || 1, r: res.round, gp: (TRACKS[res.ti] || {}).gp, at: Date.now(), partial: true, feed: [], race: { laps: res.charts && res.charts.laps, fastest: res.fastest, rows: res.rows, charts: res.charts || null } }));
}

let lastTick = performance.now();
function hostTick() {
  const now = performance.now(), dt = Math.min(1.5, (now - lastTick) / 1000);
  lastTick = now;
  const G = App.G;
  try { recTick(G); } catch (e) { /* the log must never stop a race */ }
  if (G.phase !== 'race' && G.phase !== 'quali') return;
  if (G.phase === 'race' && G.race.lights > 0) {                  // five red lights... and away we go
    G.race.lights = Math.max(0, G.race.lights - dt);
    if (!G.race.lights && G.race.goMsg) { Sim.feed(G, G.race.goMsg, 'sc'); G.race.goMsg = null; }
    if (now - App.lastSent > 150) broadcast();
    return;
  }
  const before = G.phase;
  Sim.advance(G, dt);
  if (G.phase !== before) { try { if (before === 'quali') { recTick(G); recQuali(G); } } catch (e) { /* ignore */ } changed(); return; }
  const R = G.race;
  if (G.phase === 'race' && R.over) {
    R.overReal = (R.overReal || 0) + dt;
    if (R.overReal > 3) { try { recTick(G); } catch (e) { /* ignore */ } Sim.finishRace(G); try { recRace(G); recTick(G); } catch (e) { console.warn('race log', e); } changed(); return; }
  }
  if (now - App.lastSent > 350) broadcast();
}

const SLOTS = [1, 2, 3, 4, 5, 6, 7, 8];
const slotKey = (n) => `boxbox.slot.${n}`;
// JSON has no Infinity (it becomes null), but the race uses it ("no finish time yet"), so saves spell it out
const INF_OUT = (k, v) => (v === Infinity ? '∞' : v === -Infinity ? '-∞' : v), INF_IN = (k, v) => (v === '∞' ? Infinity : v === '-∞' ? -Infinity : v);
function readSlot(n) { try { const j = store.get(slotKey(n)); return j ? JSON.parse(j, INF_IN) : null; } catch (e) { return null; } }
(function migrate() {                         // the single save from before slots becomes slot 1
  const old = store.get('boxbox.save3');
  if (old && !store.get(slotKey(1))) store.set(slotKey(1), old);
  if (old) { try { localStorage.removeItem('boxbox.save3'); } catch (e) { /* ignore */ } }
}());
// Saves happen between sessions only: team HQ, after qualifying (the grid is kept), after a race. Leaving in the middle of a
// session leaves the last save in place, so only that session is run again.
function save() {
  const G = App.G;
  if (!G || App.role !== 'host' || !['results', 'hq', 'final', 'prerace'].includes(G.phase) || G.phase === 'hq' && G.round === 0 && !G.history.length && (G.season || 1) < 2) return;   // a brand-new career isn't kept until it has a race; a new season always is
  if (!G.cid) G.cid = Math.random().toString(36).slice(2, 10);
  const race = G.phase === 'prerace' && G.race ? { ...G.race, trail: null, hlq: null, highlights: null } : null;
  try { recBack(G); recTick(G); recSave(); } catch (e) { /* ignore */ }
  const js = JSON.stringify({ ...G, race, savedAt: Date.now() }, INF_OUT); let ok = store.set(slotKey(App.slot || 1), js);
  for (let i = 0; !ok && i < 40 && recTrim(); i++) ok = store.set(slotKey(App.slot || 1), js);
  if (!ok && !App.saveWarned) { App.saveWarned = true; toast('⚠ Could not save: this browser\'s storage is full. Delete an old career slot on the home screen to keep saving.'); }
  if (ok) App.saveWarned = false;
}
// how much of the browser's save space (about 5 MB per site) the career slots use
function storageUsed() { let n = 0; try { for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); n += (k.length + (localStorage.getItem(k) || '').length) * 2; } } catch (e) { /* ignore */ } return n; }
// a save picked back up: carry on from the last finished session
function resumeState(g) {
  if (g.phase === 'quali' || g.phase === 'race' || (g.phase === 'prerace' && !g.race)) { g.phase = 'hq'; g.race = null; }   // older saves
  if (g.phase === 'prerace' && g.race) {
    const R = g.race;
    R.paused = false; R.countdown = 4;                                // it hasn't started yet: hold them on the grid for the lights
    if (R.finishT == null) R.finishT = Infinity;                       // saves from before the fix lost these
    if (R.fastest && R.fastest.t == null) R.fastest.t = Infinity;
    R.over = false; R.overAt = null; R.finishOrder = [];
  }
  g.ready = {}; g.swapAsk = [];
  try { Sim.fixStarts(g); Sim.deliverNow(g); Sim.rebaseDev(g); for (const t of g.teams || []) if (t.rep == null) t.rep = Sim.REP0[t.i] ?? 60; } catch (e) { /* old save shape */ }
  return g;
}

/* ---------- team seats: up to 2 players per team, one driver each ---------- */
function syncOwner(t) { t.owner = t.owners[0] ?? null; }
function leaveTeam(G, p) {
  if (p.team == null) return;
  const t = G.teams[p.team];
  t.owners = t.owners.filter((id) => id !== p.id);
  syncOwner(t);
  const mate = G.players.find((x) => x.team === t.i && x !== p);
  if (mate) mate.car = null;
  p.team = null; p.car = null;
}
// ---- switching teams inside a running career (between races, or once the season is over).
// Only the manager moves: the car, drivers, money, points and upgrades all stay with the team.
function bossChange(G, t, wasAI) {
  if (!t.owner) {                                                       // nobody left: the computer runs it from here
    t.board = null; t.boardLog = []; t.compAuto = true; t.rookieRun = null; t.offers = []; delete t.ghost;
    return;
  }
  t.board = 70; t.boardLog = []; t.boardWarned = false;                 // a new boss starts fresh with the board
  if (wasAI) {
    t.compAuto = false;
    t.rookieRaces = Math.max(t.rookieRaces || 0, Sim.rookieNeed(G));     // computer teams never had to run rookies: no ban for the new boss
    if (G.phase === 'hq') Sim.refreshOffers(G, t);
  }
}
function clearAsks(G, ids) { G.swapAsk = (G.swapAsk || []).filter((x) => !ids.includes(x.from) && !ids.includes(x.to)); for (const id of ids) delete G.ready[id]; }
function closeDeals(G, tis) { for (const x of G.deals || []) if (x.status === 'open' && (tis.includes(x.from) || tis.includes(x.to))) x.status = 'withdrawn'; }
function moveToTeam(G, p, t) {                                          // into a team nobody runs
  const old = p.team != null ? G.teams[p.team] : null;
  leaveTeam(G, p); p.spec = false; p.car = null;
  t.owners = [p.id]; syncOwner(t); p.team = t.i; delete t.ghost;
  if (old && !old.owner) bossChange(G, old, false);
  bossChange(G, t, true);
  closeDeals(G, [t.i, ...(old ? [old.i] : [])]); clearAsks(G, [p.id]);
  Sim.feed(G, `🔁 ${p.name} ${old ? `leaves ${old.name} and takes` : 'takes'} over ${t.name}!`, 'sc');
}
function swapTeams(G, p, q) {                                           // two players trade places
  const a = G.teams[p.team], b = G.teams[q.team], pc = p.car, ga = a.ghost, gb = b.ghost;
  a.owners = a.owners.map((id) => (id === p.id ? q.id : id)); b.owners = b.owners.map((id) => (id === q.id ? p.id : id));
  p.team = b.i; q.team = a.i; p.car = q.car; q.car = pc;
  syncOwner(a); syncOwner(b);
  delete a.ghost; delete b.ghost;                                       // a stand-in follows its player to the new team
  if (gb) a.ghost = { lead: a.drivers[0].code }; if (ga) b.ghost = { lead: b.drivers[0].code };
  bossChange(G, a, false); bossChange(G, b, false);
  closeDeals(G, [a.i, b.i]); clearAsks(G, [p.id, q.id]);
  Sim.feed(G, `🔁 TEAM SWAP: ${p.name} takes over ${b.name}, ${q.name} takes over ${a.name}!`, 'sc');
}
function controls(p, car) { return p && car && p.team === car.ti && (p.car == null || p.car === car.di); }

/* ---------- commands (all run on the host) ---------- */
function handleCmd(cmd, origin) {
  const G = App.G;
  if (!G || !cmd || typeof cmd !== 'object') return;
  if (cmd.t === 'hello' && origin.conn) {
    const name = String(cmd.name || 'Player').slice(0, 16).trim() || 'Player';
    let p = G.players.find((x) => !x.local && x.name.toLowerCase() === name.toLowerCase());
    if (p) {                                         // same name = the same friend reconnecting: give the team back
      const old = p.id, oldConn = App.conns.get(old);
      if (oldConn && old !== origin.peer) { App.conns.delete(old); try { oldConn.close(); } catch (e) { /* ignore */ } }
      p.id = origin.peer; p.online = true;
      G.teams.forEach((t) => { t.owners = t.owners.map((id) => (id === old ? p.id : id)); syncOwner(t); });
      if (G.ready[old]) { G.ready[p.id] = true; delete G.ready[old]; }
      for (const x of G.swapAsk || []) { if (x.from === old) x.from = p.id; if (x.to === old) x.to = p.id; }
      Sim.feed(G, `${p.name} is back.`, 'chat');
    } else {
      if (G.players.length >= 12) { origin.conn.send({ t: 'denied', why: 'This room is full.' }); return; }
      p = { id: origin.peer, name, local: false, online: true, team: null, car: null };
      G.players.push(p);
      Sim.feed(G, `${name} joined.`, 'chat');
    }
    App.conns.set(origin.peer, origin.conn);
    origin.conn.send({ t: 'welcome', id: p.id, build: BUILD });
    changed();
    return;
  }
  const p = origin.local ? G.players.find((x) => x.id === cmd.seat && x.local) : G.players.find((x) => x.id === origin.peer);
  if (!p) return;
  const isHost = !!origin.local;
  const team = p.team != null ? G.teams[p.team] : null;
  const R = G.race;
  const myCar = () => { const c = R && R.cars[cmd.car]; return controls(p, c) ? c : null; };
  switch (cmd.t) {
    case 'ers': {                                     // takes effect immediately, mid-lap
      const c = myCar(); if (!c || G.phase !== 'race') return;
      if (cmd.mode === 'eng') { c.ersAuto = true; const was = c.ers; Sim.aiErs(G, c, c.lap + 1); const m = c.ers; c.ers = was; Sim.ersSwitch(G, c, m, R.t); }
      else if (Sim.ERS[cmd.mode]) { c.ersAuto = false; Sim.ersSwitch(G, c, cmd.mode, R.t); }
      break;
    }
    case 'otarm': { const c = myCar(); if (c && G.phase === 'race') c.otArm = !!cmd.on; break; }
    case 'spectate': {                                // watch only: no team
      if (G.phase !== 'lobby') return;
      leaveTeam(G, p); p.spec = !p.spec; p.team = null; p.car = null;
      break;
    }
    case 'pred': if (Sim.setPrediction(G, p.id, cmd.picks)) break; return;
    case 'acad': { if (!team || G.phase !== 'hq') return; const r = Sim.joinAcademy(G, team.i, +cmd.mi); if (!r.ok) { if (origin.conn) origin.conn.send({ t: 'toast', msg: r.why }); else toast(r.why); return; } break; }
    case 'acadrel': if (team && G.phase === 'hq' && Sim.releaseJunior(G, team.i, +cmd.ai)) break; return;
    case 'hire': { if (!team || G.phase !== 'hq') return; const r = Sim.hirePerson(G, team.i, cmd.name, +cmd.di); if (!r.ok) { if (origin.conn) origin.conn.send({ t: 'toast', msg: r.why }); else toast(r.why); return; } break; }
    case 'rookierun': if (team && G.phase === 'hq' && Sim.setRookieRun(G, team.i, +cmd.ai, +cmd.di)) break; return;
    case 'acadpro': if (team && G.phase === 'hq' && (p.car == null || p.car === +cmd.di) && Sim.promoteJunior(G, team.i, +cmd.ai, +cmd.di)) break; return;
    case 'pick': {
      if (G.phase !== 'lobby') return;
      const t = G.teams[cmd.team];
      if (!t) return;
      const mate = G.players.find((x) => x.team === t.i && x !== p);
      if (p.team === t.i) {                          // choosing which car to drive inside your team
        if (mate && (cmd.car === 0 || cmd.car === 1)) { p.car = cmd.car; mate.car = 1 - cmd.car; }
        break;
      }
      if (t.owners.length >= 2) return;
      leaveTeam(G, p); p.spec = false;
      if (mate) { const mine = cmd.car === 0 || cmd.car === 1 ? cmd.car : mate.car === 1 ? 0 : 1; p.car = mine; mate.car = 1 - mine; } else p.car = null;
      t.owners.push(p.id); syncOwner(t); p.team = t.i;
      break;
    }
    case 'switch': {                                  // change team inside the career
      if (G.phase !== 'hq' && G.phase !== 'final') return;
      const t = G.teams[+cmd.team];
      if (!t || t.i === p.team) return;
      const boss = G.players.find((x) => x.team === t.i);
      if (!boss) { moveToTeam(G, p, t); break; }
      if (p.team == null) return;                     // nothing to give in return
      const back = (G.swapAsk || []).find((x) => x.from === boss.id && x.to === p.id);
      if (back) { swapTeams(G, p, boss); break; }      // he already asked for yours: done
      G.swapAsk = [...(G.swapAsk || []).filter((x) => x.from !== p.id), { id: Date.now(), from: p.id, to: boss.id, ft: p.team, tt: t.i }];
      Sim.feed(G, `🔁 ${p.name} wants to swap teams with ${boss.name}: ${G.teams[p.team].name} for ${t.name}.`, 'chat');
      break;
    }
    case 'switchans': {
      if (G.phase !== 'hq' && G.phase !== 'final') return;
      const x = (G.swapAsk || []).find((y) => y.id === +cmd.id);
      if (!x) return;
      const a = G.players.find((y) => y.id === x.from), b = G.players.find((y) => y.id === x.to);
      const mine = p.id === x.to || (isHost && b && !b.online && !b.local);   // the host answers for a friend who isn't here
      if (!a || !b || a.team !== x.ft || b.team !== x.tt) { G.swapAsk = G.swapAsk.filter((y) => y !== x); break; }
      if (!cmd.yes) { if (!mine && p.id !== x.from) return; G.swapAsk = G.swapAsk.filter((y) => y !== x); if (mine) Sim.feed(G, `${b.name} said no to the team swap.`, 'chat'); break; }
      if (!mine) return;
      swapTeams(G, a, b);
      break;
    }
    case 'mkteam': {
      if (G.phase !== 'lobby') return;
      const r = Sim.createMyTeam(G, cmd.o || {});
      if (!r.ok) { if (origin.conn) origin.conn.send({ t: 'toast', msg: r.why }); else toast(r.why); return; }
      const t = G.teams[r.ti]; leaveTeam(G, p); p.spec = false; p.car = null; t.owners.push(p.id); syncOwner(t); p.team = t.i;
      break;
    }
    case 'unpick': if (G.phase === 'lobby') leaveTeam(G, p); break;
    case 'settings':
      if (!isHost || G.phase !== 'lobby') return;
      if ([3, 6, 10, 16, 23, 26].includes(cmd.races)) G.settings.races = cmd.races;
      if (cmd.calMode === 'random') G.settings.cal = null;
      if (cmd.calMode === 'custom' && !G.settings.cal) G.settings.cal = [];
      if (G.settings.cal && cmd.calTog != null && TRACKS[cmd.calTog] && !TRACKS[cmd.calTog].retired) { const c = G.settings.cal, k = c.indexOf(cmd.calTog); if (k >= 0) c.splice(k, 1); else c.push(cmd.calTog); }
      if (G.settings.cal && cmd.calDo === 'sort') G.settings.cal.sort((a, b) => (TRACKS[a].ord || a) - (TRACKS[b].ord || b));
      if (G.settings.cal && cmd.calDo === 'all') G.settings.cal = TRACKS.map((t, i) => (t.retired ? -1 : i)).filter((i) => i >= 0).sort((a, b) => (TRACKS[a].ord || a) - (TRACKS[b].ord || b));
      if (G.settings.cal && cmd.calDo === 'clear') G.settings.cal = [];
      if (G.settings.cal && cmd.calDo === 'shuffle') G.settings.cal.sort(() => Math.random() - 0.5);
      if (typeof cmd.catchup === 'boolean') G.settings.catchup = cmd.catchup;
      if (LENGTHS[cmd.len]) G.settings.len = cmd.len;
      if (Sim.DISTANCES.includes(cmd.dist)) G.settings.dist = cmd.dist;
      if (typeof cmd.equal === 'boolean') G.settings.equal = cmd.equal;
      if (['versus', 'coop'].includes(cmd.mode)) G.settings.mode = cmd.mode;
      if (['classic', '2026'].includes(cmd.regs)) G.settings.regs = cmd.regs;
      break;
    case 'addlocal': {
      if (!isHost || G.phase !== 'lobby') return;
      const n = G.players.filter((x) => x.local).length + 1;
      const id = 'L' + Date.now().toString(36);
      G.players.push({ id, name: String(cmd.name || `Player ${n}`).slice(0, 16), local: true, online: true, team: null, car: null });
      App.myIds.push(id); App.seat = id;
      break;
    }
    case 'start':
      if (!isHost || G.phase !== 'lobby' || !G.players.some((x) => x.team != null)) return;
      Sim.startSeason(G);
      break;
    case 'qrun': { const c = myCar(); if (c && G.phase === 'quali' && Sim.qStartRun(G, c)) c.auto = false; break; }
    case 'qtyre': { const c = myCar(); if (c && G.phase === 'quali' && TYRES[cmd.tyre] && c.qs.st === 'garage') c.qs.tyre = cmd.tyre; break; }
    case 'qtow': {                                                  // teammate tow order for qualifying
      if (!team || G.phase !== 'quali' || !G.race.Q) return;
      const Q = G.race.Q; Q.tow = Q.tow || {};
      if (cmd.giver == null) { delete Q.tow[team.i]; break; }
      const g = G.race.cars[+cmd.giver], tk = G.race.cars.find((x) => x.ti === team.i && x.id !== +cmd.giver);
      if (!g || g.ti !== team.i || !tk) return;
      Q.tow[team.i] = { giver: g.id, taker: tk.id };
      Sim.feed(G, `📻 ${team.name}: ${Sim.getDriver(G, g).code} will tow ${Sim.getDriver(G, tk).code} on the next run.`, 'chat', null, team.i);
      break;
    }
    case 'qmode': { const c = myCar(); if (c && G.phase === 'quali' && ['banker', 'send'].includes(cmd.mode)) c.qs.mode = cmd.mode; break; }
    case 'tyre': { const c = myCar(); if (c && G.phase === 'prerace' && TYRES[cmd.tyre]) c.tyre = cmd.tyre; break; }
    case 'ready':
      if (!['prerace', 'results', 'hq'].includes(G.phase) || !team) return;
      G.ready[p.id] = !G.ready[p.id];
      maybeAdvance();
      break;
    case 'go': if (isHost) advancePhase(); break;
    case 'mode': { const c = myCar(); if (c && ['push', 'normal', 'save'].includes(cmd.mode)) { c.mode = cmd.mode; c.auto = false; } break; }
    case 'resign': { if (!team || G.phase !== 'hq') return; const r = Sim.resignTalk(G, team.i, cmd.code); if (!r.ok) { if (origin.conn) origin.conn.send({ t: 'toast', msg: r.why }); else toast(r.why); return; } break; }
    case 'feud': { if (!team) return; const r = Sim.pressFeud(G, team.i, +cmd.to); if (!r.ok) { if (origin.conn) origin.conn.send({ t: 'toast', msg: r.why }); else toast(r.why); return; } break; }
    case 'celebrate': { if (!team || !G.results || !['victory', 'champagne', 'donuts', 'crowd'].includes(cmd.k)) return; const w = G.results.rows[0]; if (!w || w.ti !== team.i) return; G.celebrate = { key: cmd.key, k: cmd.k, ti: team.i, name: w.name, n: Date.now() }; break; }
    case 'servedt': { const c = myCar(); if (c && G.phase === 'race' && Sim.serveDT(G, c, R.t, cmd.at)) break; return; }
    case 'appeal': { const c = myCar(); if (c && G.phase === 'race' && Sim.appealPenalty(G, c)) break; return; }
    case 'box': { const c = myCar(); if (c && G.phase === 'race' && TYRES[cmd.tyre] && Sim.requestBox(G, c, cmd.tyre, R.t, cmd.at)) c.auto = false; break; }
    case 'cancel': { const c = myCar(); if (c && G.phase === 'race') Sim.cancelBox(G, c, R.t, cmd.at); break; }
    case 'auto': { const c = myCar(); if (c) c.auto = !!cmd.on; break; }
    case 'speed': if (R && SPEEDS.includes(cmd.v) && R.speed !== cmd.v) { R.speed = cmd.v; Sim.feed(G, `${p.name} set the speed to ${cmd.v}x.`, 'chat'); } break;
    case 'qstay': { const c = myCar(); if (c && G.phase === 'quali' && c.qs) { c.qs.stay = !!cmd.on; c.auto = false; } break; }
    case 'pause':                                    // anyone can pause; it pauses for the whole room
      if (R && (G.phase === 'race' || G.phase === 'quali')) { R.paused = !R.paused; Sim.feed(G, `${p.name} ${R.paused ? 'paused' : 'resumed'} the session.`, 'chat'); }
      break;
    case 'staff': if (team && G.phase === 'hq' && Sim.hireStaff(G, team.i, cmd.k, cmd.dir > 0 ? 1 : -1)) Sim.feed(G, `${p.name} ${cmd.dir > 0 ? 'upgraded' : 'downsized'} ${team.name}'s ${STAFF[cmd.k].name}.`, 'chat'); break;
    case 'sponsor': { const o = team && team.offers[cmd.i]; if (team && G.phase === 'hq' && o && Sim.signSponsor(G, team.i, cmd.i)) Sim.feed(G, `${team.name} signed ${o.name}.`, 'chat'); break; }
    case 'unsponsor': if (team && G.phase === 'hq') Sim.dropSponsor(G, team.i, cmd.name); break;
    case 'setup': if (team && G.phase === 'hq' && Sim.DF[cmd.df] != null && (cmd.di === 0 || cmd.di === 1) && (p.car == null || p.car === cmd.di)) { team.setup = team.setup || ['med', 'med']; team.setup[cmd.di] = cmd.df; } break;
    case 'signdrv': {
      if (!team || G.phase !== 'hq' || !(cmd.di === 0 || cmd.di === 1) || (p.car != null && p.car !== cmd.di)) return;
      const r = Sim.signDriver(G, team.i, cmd.di, cmd.free != null ? { free: cmd.free } : { team: cmd.team, di: cmd.from });
      if (r) Sim.feed(G, `${team.name} sign ${r.in} for ${money(r.fee)}. ${r.out} leaves the team.`, 'chat');
      break;
    }
    case 'hirestaff': { if (!team || G.phase !== 'hq') return; const c = Sim.hireCandidate(G, team.i, cmd.i); if (c) Sim.feed(G, `${team.name} hire ${c.name} as ${STAFF[c.role].name}.`, 'chat'); break; }
    case 'order': {
      const c = myCar();
      if (!c || G.phase !== 'race' || ![null, 'hold', 'letby', 'attack', 'defend', 'insist'].includes(cmd.o)) return;
      c.order = cmd.o;
      const msg = { hold: 'hold position behind your teammate', letby: 'let your teammate through', attack: 'pick up the pace, everything you have', defend: 'defend, cover the inside', insist: 'this is not a request. Let him through. NOW.' }[cmd.o];
      if (msg) Sim.feed(G, `📻 ${team.name} to ${team.drivers[c.di].code}: ${msg}.`, 'chat');
      break;
    }
    case 'fuel': { const c = myCar(); if (c && G.phase === 'prerace' && isFinite(cmd.kg)) { const need = R.laps * 1.5; c.fuel = +Sim.clamp(cmd.kg, Sim.fuelMin(R.laps), need + 4).toFixed(1); } break; }
    case 'retire': { const c = myCar(); if (c && G.phase === 'race' && Sim.retireCar(G, c)) Sim.feed(G, `${team.name} retire ${team.drivers[c.di].name}'s car.`, 'dnf'); break; }
    case 'offer': {
      if (!team || G.phase !== 'hq') return;
      const o = { salary: +cmd.salary, years: +cmd.years, bonus: +cmd.bonus, no1: !!cmd.no1, seat: cmd.into === 0 || cmd.into === 1 ? cmd.into : 1 };
      if (![o.salary, o.years, o.bonus].every(isFinite) || o.years < 1 || o.years > 3 || o.salary <= 0 || o.bonus < 0) return;
      const r = Sim.offerContract(G, team.i, { team: +cmd.team, di: +cmd.di }, o);
      team.offerLog = [{ ok: !!r.ok, msg: r.ok ? r.msg : r.why || 'Offer failed.', p: r.p }, ...(team.offerLog || [])].slice(0, 6);
      if (r.ok) Sim.feed(G, `CONTRACT: ${r.msg}`, 'chat');
      break;
    }
    case 'comp': {
      if (team && G.phase === 'prerace') {                             // parc ferme: parts only, the engine mode is locked after qualifying
        const di = +cmd.di; if (!(di === 0 || di === 1) || (p.car != null && p.car !== di)) return;
        if (cmd.op === 'fit' ? !Sim.parcFerme(G, team.i, di, 'fit', cmd.kind, +cmd.idx) : cmd.op !== 'new' || !Sim.parcFerme(G, team.i, di, 'new', cmd.kind, !!cmd.up)) return;
        break;
      }
      if (!team || G.phase !== 'hq') return;
      const di = +cmd.di;
      if (cmd.op === 'auto') { team.compAuto = !!cmd.on; if (team.compAuto) Sim.manageComps(G, team); break; }
      if (!(di === 0 || di === 1) || (p.car != null && p.car !== di)) return;
      if (cmd.op === 'mode') Sim.setCompMode(G, team.i, di, cmd.mode);
      else if (cmd.op === 'fit') Sim.fitComp(G, team.i, di, cmd.kind, +cmd.idx);
      else if (cmd.op === 'new') { const r = Sim.newComp(G, team.i, di, cmd.kind, !!cmd.up); if (r && !r.over) Sim.feed(G, `${team.name} fit ${cmd.kind === 'pu' ? 'a whole new power unit' : `a new ${Sim.PARTS[cmd.kind].name}`}${cmd.up ? ' (upgraded spec ⚡)' : ''} to ${team.drivers[di].name}'s car.`, 'chat'); }
      break;
    }
    case 'press': if (team && G.press && G.press[team.i] && Sim.answerPress(G, team.i, +cmd.i)) Sim.feed(G, `${p.name} faced the press for ${team.name}.`, 'chat'); break;
    case 'dotd': if (G.phase === 'results' && Sim.voteDotd(G, p.id, +cmd.id)) break; return;
    case 'deal': {
      if (!team || G.phase !== 'hq') return;
      const r = Sim.proposeDeal(G, team.i, +cmd.to, { give: cmd.give, get: cmd.get, cash: +cmd.cash || 0, note: cmd.note });
      team.dealLog = [{ ok: !!r.ok, msg: r.ok ? `Offer sent to ${G.teams[+cmd.to].name}.` : r.why || 'Offer failed.' }, ...(team.dealLog || [])].slice(0, 4);
      if (r.ok) Sim.feed(G, `📨 ${team.name} send ${G.teams[+cmd.to].name} a deal offer.`, 'chat');
      break;
    }
    case 'dealans': {
      const x = (G.deals || []).find((y) => y.id === +cmd.id);
      if (!team || !x || G.phase !== 'hq') return;
      if (cmd.withdraw && x.from === team.i && x.status === 'open') { x.status = 'withdrawn'; break; }
      if (x.to !== team.i) return;
      const r = Sim.answerDeal(G, x.id, !!cmd.yes);
      team.dealLog = [{ ok: !!r.ok, msg: r.ok ? r.msg : r.why || 'Deal failed.' }, ...(team.dealLog || [])].slice(0, 4);
      if (r.ok) Sim.feed(G, `🤝 ${r.msg}`, 'chat');
      break;
    }
    case 'helmet': if (team && Sim.setHelmet(G, team.i, +cmd.di, cmd.h)) break; return;
    case 'livery': if (team && G.phase === 'hq' && Sim.setLivery(G, team.i, cmd.livery)) Sim.feed(G, cmd.livery && cmd.livery.reset ? `${team.name} go back to their original livery.` : `${team.name} unveil a new livery!`, 'chat'); break;
    case 'invest': if (team && G.phase === 'hq' && Sim.investNext(G, team.i)) Sim.feed(G, `${team.name} put money into next season's car.`, 'chat'); break;
    case 'nextseason': if (isHost && G.phase === 'final') Sim.startSeason(G, true); break;
    case 'buy': if (team && G.phase === 'hq' && Sim.buy(G, team.i, cmd.k)) Sim.feed(G, `${p.name} bought ${UPGRADES[cmd.k].name} for ${team.name}.`, 'chat'); break;
    case 'train': if (team && G.phase === 'hq' && (p.car == null || p.car === cmd.di) && Sim.train(G, team.i, cmd.di, cmd.stat)) Sim.feed(G, `${team.drivers[cmd.di].name} trained ${TRAIN[cmd.stat]}.`, 'chat'); break;
    case 'emote': if (['🔥', '😂', '😤', '🏁', '🐢', '👑'].includes(cmd.e)) Sim.feed(G, `${p.name}: ${cmd.e}`, 'chat'); break;
    case 'chat': { const s = String(cmd.text || '').slice(0, 100).trim(); if (s) Sim.feed(G, `${p.name}: ${s}`, 'chat'); break; }
    case 'newseason':
      if (!isHost || G.phase !== 'final') return;
      G.phase = 'lobby'; G.results = null; G.feed = []; G.ready = {};
      break;
    default: return;
  }
  changed();
}

function maybeAdvance() {
  const G = App.G, need = G.players.filter((p) => p.team != null && (p.online || p.local));
  if (need.length && need.every((p) => G.ready[p.id])) advancePhase();
}
function advancePhase() {
  const G = App.G;
  if (G.phase === 'prerace') Sim.startRace(G);
  else if (G.phase === 'results') { if (G.results && G.results.sprint) Sim.newRace(G, 'gp'); else Sim.nextRound(G); }
  else if (G.phase === 'hq') Sim.newRace(G);
}

/* ===================== track geometry ===================== */
const pathCache = {};
const drsCache = {};
function drsZones(ti) {
  if (drsCache[ti]) return drsCache[ti];
  const P = trackPath(ti), n = P.n, straight = P.turn.map((d) => Math.abs(d) < 0.06);
  let s0 = straight.findIndex((x) => !x); if (s0 < 0) s0 = 0;          // start scanning at a corner so runs don't wrap
  const runs = []; let st = null;
  for (let k = 1; k <= n; k++) {
    const i = (s0 + k) % n;
    if (straight[i] && st == null) st = k;
    if ((!straight[i] || k === n) && st != null) { runs.push({ a: (s0 + st) % n, len: k - st }); st = null; }
  }
  if (!runs.some((r) => r.len / n >= 0.05) && runs.length) runs.sort((a, b) => b.len - a.len).splice(1).forEach(() => 0);   // twisty tracks: the longest straight still gets a zone
  const z = runs.filter((r, i, all) => r.len / n >= 0.05 || all.every((x) => x.len / n < 0.05) && r === all.reduce((m, x) => (x.len > m.len ? x : m), all[0])).sort((a, b) => b.len - a.len).slice(0, 3).filter((r, i) => i < 2 || r.len / n >= 0.07)
    .map((r) => { const f0 = P.cum[r.a] / P.len, fl = r.len / n; return [f0 + fl * 0.15, f0 + fl * 0.97]; });
  return (drsCache[ti] = z);
}
const inDrs = (ti, fr) => { const f = ((fr % 1) + 1) % 1; return drsZones(ti).some(([a, b]) => (f >= a % 1 && f <= (b > 1 ? 1 : b)) || (b > 1 && f <= b - 1)); };
const drsOpen = (c, t, ti) => !!c.drs && c.st === 'run' && inDrs(ti, vProgress(c, t) % 1);   // DRS only opens in the zones
function trackPath(ti) {
  if (pathCache[ti]) return pathCache[ti];
  const T = TRACKS[ti], n = T.x.length;
  const mx = Math.max(...T.x), my = Math.max(...T.y);
  const pts = T.x.map((x, i) => ({ x: x / mx, y: T.y[i] / my }));
  pts.push({ ...pts[0] });
  const cum = [0];
  for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + Math.hypot((pts[i].x - pts[i - 1].x) * mx, (pts[i].y - pts[i - 1].y) * my));
  // corners: where the heading turns quickly get kerbs
  const head = [];
  for (let i = 0; i < n; i++) { const a = pts[i], b = pts[(i + 1) % n]; head.push(Math.atan2((b.y - a.y) * my, (b.x - a.x) * mx)); }
  const turn = head.map((h, i) => { let d = head[(i + 3) % n] - head[(i - 3 + n) % n]; while (d > Math.PI) d -= 2 * Math.PI; while (d < -Math.PI) d += 2 * Math.PI; return d; });
  const kerb = turn.map((d) => Math.abs(d) > 0.32);
  return (pathCache[ti] = { pts, cum, len: cum[cum.length - 1], aspect: mx / my, mx, my, n, turn, kerb });
}
function pointAt(P, f) {
  f = ((f % 1) + 1) % 1;
  const target = f * P.len;
  let lo = 0, hi = P.cum.length - 1;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (P.cum[m] < target) lo = m; else hi = m; }
  const a = P.pts[lo], b = P.pts[hi], u = (target - P.cum[lo]) / Math.max(1e-9, P.cum[hi] - P.cum[lo]);
  const n = P.n, p0 = P.pts[(lo - 3 + n) % n], p1 = P.pts[(lo + 4) % n], q0 = P.pts[(lo - 2 + n) % n], q1 = P.pts[(lo + 5) % n];   // heading over a few points, turning smoothly from one to the next
  return { x: a.x + (b.x - a.x) * u, y: a.y + (b.y - a.y) * u, tx: (p1.x - p0.x) * (1 - u) + (q1.x - q0.x) * u, ty: (p1.y - p0.y) * (1 - u) + (q1.y - q0.y) * u, i: lo };
}

function liveView() { const s = App.S; return s && (s.race || s.quali); }
// The race clock on this screen. Updates from the host arrive with uneven delays (network jitter), so instead of
// trusting each one we track the host clock's offset from ours over the last 1.5s and keep the least-delayed one: a late packet
// can't drag the clock (and every car) backwards. The clock then runs at a steady rate and is nudged by at most
// ±12% speed toward the host, so corrections are smooth instead of rubber-banding.
const Clock = { t: null, at: 0, key: '', off: null, recv: -1, rate: 0, win: [] };
function viewT() {
  const v = liveView();
  if (!v) return 0;
  const now = performance.now(), frozen = v.paused || v.countdown > 0 || v.over || v.brk > 0;
  const rate = SIM_RATE * Sim.speedOf(v.speed);
  const key = `${App.S.phase}-${App.S.round}`, dt = Math.min(0.25, (now - Clock.at) / 1000);
  Clock.at = now;
  if (frozen) { Clock.off = null; Clock.key = key; Clock.t = v.t; return v.t; }
  if (Clock.recv !== App.recvAt || Clock.rate !== rate || Clock.key !== key) {          // a new update: one more offset sample
    if (Clock.off == null || Clock.rate !== rate || Clock.key !== key) Clock.win = [];
    Clock.win.push([App.recvAt, v.t - (App.recvAt / 1000) * rate]);
    while (Clock.win.length > 1 && App.recvAt - Clock.win[0][0] > 1500) Clock.win.shift();
    Clock.off = Math.max(...Clock.win.map((w) => w[1]));                              // the least-delayed update of the last 1.5s
    Clock.recv = App.recvAt; Clock.rate = rate;
  }
  const target = Clock.off + (now / 1000) * rate;
  if (Clock.key !== key || !isFinite(Clock.t ?? NaN) || Math.abs(target - Clock.t) > 4 * rate) { Clock.key = key; Clock.t = target; return target; }
  const err = target - (Clock.t + dt * rate), far = Math.abs(err) > rate * 0.6;      // more than ~0.6s out: correct faster
  Clock.t += dt * rate * (1 + Sim.clamp(err / Math.max(0.05, rate * 0.5), far ? -0.35 : -0.12, far ? 0.35 : 0.12));   // steady, never backwards
  return Clock.t;
}
// Where a car is on track (laps + fraction of a lap). Sector by sector from the lap timing, through the pit lane
// on a stop lap (in, to the team's box, stationary, out), and it keeps rolling past the line until the next update
// arrives, so nothing freezes or jumps at the end of a lap.
const PIT_IN = 0.94, PIT_OUT = 0.045;
const boxFrac = (ti) => 0.957 + ti * 0.0031;
function lapFrac(c, t) {
  const s = c.s;
  const lapT = c.e != null ? c.e - s : c.p || 90;
  if (s == null) return 0;
  if (t <= s) return Math.max(-0.05, (t - s) / Math.max(1, c.p || lapT));
  const sec0 = c.sec && c.sec.length === 3 ? c.sec : [lapT / 3, lapT / 3, lapT / 3];
  const sec = c.e != null ? [sec0[0], sec0[1], Math.max(0.5, lapT - sec0[0] - sec0[1])] : sec0;   // always end the lap exactly at its line time
  if (c.pit && c.p) {
    // a lap that starts at the pit exit (the lap after a stop) and ends in the pit lane again (a drive-through): same mapping as any out-lap
    const f0 = c.po ? PIT_OUT : 0, rawIn = (PIT_IN - f0) / (1 - f0), E = s + c.p, b = c.bk;
    // boxed part-way round the lap: carry on from where the car was, at the same pace, to the pit entry
    const tEntry = !b ? s + c.p * rawIn : rawIn <= b[1] ? s + (b[0] - s) * rawIn / Math.max(1e-4, b[1]) : b[0] + (rawIn - b[1]) * (E - b[0]) / Math.max(1e-4, 1 - b[1]);
    if (t < tEntry) return f0 + (1 - f0) * (b ? bkPiece(b, [c.p, 0, 0], s, t) : (t - s) / c.p);
    const box = boxFrac(c.ti), stop = c.pst || 2.5, lane = Math.max(2, (c.e != null ? c.e : s + lapT) - tEntry - stop);
    const d1 = box - PIT_IN, d2 = 1 - box, t1 = lane * d1 / (d1 + d2);
    if (t < tEntry + t1) return PIT_IN + d1 * (t - tEntry) / t1;
    if (t < tEntry + t1 + stop) return box;
    const eT = c.e != null ? c.e : s + lapT, d3 = 1 + PIT_OUT - box;          // out of the box and down the exit lane by the lap's end
    if (t <= eT) return box + d3 * (t - tEntry - t1 - stop) / Math.max(0.5, eT - tEntry - t1 - stop);
    return 1 + PIT_OUT + Math.min(0.2, (t - eT) / c.p);                     // carry on at race pace until the next update
  }
  const pc = c.bk ? bkPiece(c.bk, sec, s, t) : piece(sec, s, t);
  if (c.po) return pc < 1 ? PIT_OUT + (1 - PIT_OUT) * pc : 1 + (pc - 1);   // lap after a stop starts at the pit exit
  return pc;
}
// a lap re-timed part-way (VSC on/off, yellow): the car keeps its place and just changes speed from that moment
function bkPiece(bk, sec, s, t) {
  const e = s + sec[0] + sec[1] + sec[2], T = bk[0], f = bk[1];
  if (t <= T) return f * (t - s) / Math.max(0.01, T - s);
  if (t <= e) return f + (1 - f) * (t - T) / Math.max(0.01, e - T);
  return 1 + Math.min(0.25, (t - e) / Math.max(1, e - s));
}
// steady speed through the lap (sector times are revealed as the car reaches each sector line), and past the
// line it keeps the same speed until the next update, so the hand-over to the next lap is seamless
function piece(sec, s, t) {
  const lap = sec[0] + sec[1] + sec[2];
  const f = (t - s) / lap;
  return f <= 1 ? f : 1 + Math.min(0.25, f - 1);
}
function vProgress(c, t) {
  if (c.st === 'fin') return c.lap;
  if (c.st === 'dnf') return c.lap + (c.dnfF || 0);
  if (c.dnfT != null && t >= c.dnfT) return c.lap + c.dnfF;
  return c.lap + lapFrac(c, t);
}
// qualifying: out of the garage, a flying lap (sector timed), back into the garage
function qProgressCar(c, t) {
  if (!c.leg) return null;
  const dur = Math.max(1, c.e - c.s), over = Math.max(0, t - c.e), box = boxFrac(c.ti);
  const f = Sim.clamp((t - c.s) / dur, 0, 1);
  if (c.leg === 'out') return over ? 1 + Math.min(0.25, over / (dur / 1.22)) : (box - 1) + (2 - box) * f;   // rolls on into the flying lap at flying-lap speed
  if (c.leg === 'fly') return c.sec ? piece(c.sec, c.s, t) : f + Math.min(0.25, over / dur);
  return over ? box : f * box;
}
// a box call shows at once and stays shown while the host's answer is on its way (an update sent just before the
// press would otherwise flick the button back for a moment)
function holdBoxCalls(v) {
  const now = performance.now();
  for (const c of v.cars) {
    const p = App.calls && App.calls[c.id];
    if (!p || now - p.at > 1200 || (c.box || null) === p.box) continue;
    c.box = p.box; c.boxLap = p.lap;
  }
}
// the lap a car would come in on if BOX BOX were pressed now: this one right up to the pit entry, then the next.
// null = too late, only the final lap is left
function boxLapOf(c, t, laps) {
  const pr = vProgress(c, t), lap = Math.max(c.lap, Math.floor(pr)), k = lap + (pr - lap >= PIT_IN ? 2 : 1);
  return k >= laps ? null : k;
}
// already past the pit entry with a stop on: it can't be called off any more
const inPitLane = (c, t) => !!c.pit && lapFrac(c, t) >= PIT_IN;
// how far into the pit lane (sideways) a car is at this point of the lap
function pitSide(fr, inLap, outLap) {
  if (inLap && fr >= PIT_IN) return Sim.clamp((fr - PIT_IN) / 0.012, 0, 1);
  if (outLap && fr < PIT_OUT && fr >= -0.1) return Sim.clamp((PIT_OUT - fr) / 0.012, 0, 1);
  return 0;
}

/* ===================== cars ===================== */
// top-down F1 car pointing along +x, L = length in px
function drawCarShape(ctx, x, y, ang, L, t, me, st = {}) {
  const lv = t.livery || {}, pat = lv.pattern || 'classic';
  const body = lv.body || t.body || t.color, acc = lv.accent || t.accent || '#111', acc2 = lv.accent2 || t.accent2 || acc;
  const tc = st.tyre && TYRES[st.tyre] ? TYRES[st.tyre].color : null, dmg = st.dmg || 0;
  ctx.save(); ctx.translate(x, y); ctx.rotate(ang);
  if (st.drs && !st.en) { ctx.fillStyle = 'rgba(60,255,120,.28)'; ctx.beginPath(); ctx.ellipse(-0.62 * L, 0, 0.2 * L, 0.11 * L, 0, 0, Math.PI * 2); ctx.fill(); }   // DRS: slipstream glow behind the car
  if (st.en === 'deploy' || st.en === 'ot') { const g = ctx.createRadialGradient(-0.6 * L, 0, 0, -0.6 * L, 0, 0.34 * L); g.addColorStop(0, st.en === 'ot' ? 'rgba(190,110,255,.75)' : 'rgba(61,220,255,.6)'); g.addColorStop(1, 'rgba(61,220,255,0)'); ctx.fillStyle = g; ctx.beginPath(); ctx.ellipse(-0.66 * L, 0, 0.34 * L, 0.16 * L, 0, 0, Math.PI * 2); ctx.fill(); }
  if (me) { ctx.shadowColor = 'rgba(255,255,255,.9)'; ctx.shadowBlur = L * 0.25; }
  const tyre = (cx, cy, l, w, side) => {
    ctx.fillStyle = '#0c0c0e'; rr(ctx, cx - l / 2, cy - w / 2, l, w, w * 0.3); ctx.fill();
    ctx.fillStyle = '#2a2a2e'; ctx.fillRect(cx - l / 2 + l * 0.15, cy - w * 0.08, l * 0.7, w * 0.16);
    if (tc && L >= 18) { ctx.fillStyle = tc; ctx.fillRect(cx - l * 0.38, cy + side * w * 0.32, l * 0.76, w * 0.14); }   // compound stripe on the sidewall
  };
  // tyres
  tyre(-0.3 * L, -0.175 * L, 0.18 * L, 0.11 * L, -1); tyre(-0.3 * L, 0.175 * L, 0.18 * L, 0.11 * L, 1);
  tyre(0.27 * L, -0.165 * L, 0.15 * L, 0.095 * L, -1); tyre(0.27 * L, 0.165 * L, 0.15 * L, 0.095 * L, 1);
  ctx.shadowBlur = 0;
  // suspension arms
  ctx.strokeStyle = '#1b1b1e'; ctx.lineWidth = Math.max(1, L * 0.015);
  ctx.beginPath(); ctx.moveTo(0.27 * L, -0.12 * L); ctx.lineTo(0.18 * L, -0.03 * L); ctx.moveTo(0.27 * L, 0.12 * L); ctx.lineTo(0.18 * L, 0.03 * L);
  ctx.moveTo(-0.3 * L, -0.12 * L); ctx.lineTo(-0.22 * L, -0.05 * L); ctx.moveTo(-0.3 * L, 0.12 * L); ctx.lineTo(-0.22 * L, 0.05 * L); ctx.stroke();
  // floor
  ctx.fillStyle = '#111114';
  ctx.beginPath(); ctx.moveTo(-0.4 * L, -0.1 * L); ctx.lineTo(-0.12 * L, -0.15 * L); ctx.lineTo(0.12 * L, -0.12 * L); ctx.lineTo(0.16 * L, -0.06 * L);
  ctx.lineTo(0.16 * L, 0.06 * L); ctx.lineTo(0.12 * L, 0.12 * L); ctx.lineTo(-0.12 * L, 0.15 * L); ctx.lineTo(-0.4 * L, 0.1 * L); ctx.closePath(); ctx.fill();
  // bodywork
  const bodyPath = () => {
    ctx.beginPath();
    ctx.moveTo(0.47 * L, -0.018 * L); ctx.lineTo(0.2 * L, -0.035 * L); ctx.lineTo(0.08 * L, -0.06 * L); ctx.lineTo(-0.02 * L, -0.13 * L);
    ctx.quadraticCurveTo(-0.16 * L, -0.14 * L, -0.26 * L, -0.09 * L); ctx.lineTo(-0.4 * L, -0.045 * L); ctx.lineTo(-0.4 * L, 0.045 * L);
    ctx.lineTo(-0.26 * L, 0.09 * L); ctx.quadraticCurveTo(-0.16 * L, 0.14 * L, -0.02 * L, 0.13 * L); ctx.lineTo(0.08 * L, 0.06 * L);
    ctx.lineTo(0.2 * L, 0.035 * L); ctx.lineTo(0.47 * L, 0.018 * L);
    ctx.closePath();
  };
  ctx.fillStyle = body; bodyPath(); ctx.fill();
  if (pat !== 'classic') {                                    // special liveries, painted inside the bodywork
    ctx.save(); ctx.clip();
    if (pat === 'stripes') { ctx.fillStyle = acc; ctx.fillRect(-0.45 * L, -0.06 * L, 0.95 * L, 0.035 * L); ctx.fillRect(-0.45 * L, 0.025 * L, 0.95 * L, 0.035 * L); ctx.fillStyle = acc2; ctx.fillRect(-0.45 * L, -0.012 * L, 0.95 * L, 0.024 * L); }
    if (pat === 'split') { ctx.fillStyle = acc; ctx.fillRect(-0.45 * L, -0.2 * L, 0.42 * L, 0.4 * L); ctx.fillStyle = acc2; ctx.fillRect(-0.04 * L, -0.2 * L, 0.025 * L, 0.4 * L); }
    if (pat === 'chevron') { ctx.fillStyle = acc; for (let k = 0; k < 4; k++) { const x0 = 0.38 * L - k * 0.16 * L; ctx.beginPath(); ctx.moveTo(x0, 0); ctx.lineTo(x0 - 0.12 * L, -0.2 * L); ctx.lineTo(x0 - 0.17 * L, -0.2 * L); ctx.lineTo(x0 - 0.05 * L, 0); ctx.lineTo(x0 - 0.17 * L, 0.2 * L); ctx.lineTo(x0 - 0.12 * L, 0.2 * L); ctx.closePath(); ctx.fill(); } }
    if (pat === 'fade') { const g = ctx.createLinearGradient(0.47 * L, 0, -0.4 * L, 0); g.addColorStop(0, body); g.addColorStop(0.55, acc); g.addColorStop(1, acc2); ctx.fillStyle = g; ctx.fillRect(-0.45 * L, -0.2 * L, 0.95 * L, 0.4 * L); }
    const W = 0.95 * L, X0 = -0.45 * L;
    if (pat === 'sash') { ctx.fillStyle = acc; ctx.beginPath(); ctx.moveTo(0.1 * L, -0.2 * L); ctx.lineTo(0.22 * L, -0.2 * L); ctx.lineTo(-0.12 * L, 0.2 * L); ctx.lineTo(-0.24 * L, 0.2 * L); ctx.closePath(); ctx.fill(); ctx.fillStyle = acc2; ctx.fillRect(0.12 * L, -0.012 * L, 0.33 * L, 0.024 * L); }
    if (pat === 'pinstripe') { ctx.fillStyle = acc; for (let k = -4; k <= 4; k++) ctx.fillRect(X0, k * 0.022 * L - 0.003 * L, W, 0.006 * L); ctx.fillStyle = acc2; ctx.fillRect(X0, -0.008 * L, W, 0.016 * L); }
    if (pat === 'halves') { ctx.fillStyle = acc; ctx.fillRect(X0, 0, W, 0.2 * L); ctx.fillStyle = acc2; ctx.fillRect(X0, -0.006 * L, W, 0.012 * L); }
    if (pat === 'arrow') { ctx.fillStyle = acc; ctx.beginPath(); ctx.moveTo(0.47 * L, 0); ctx.lineTo(0.05 * L, -0.2 * L); ctx.lineTo(-0.05 * L, -0.2 * L); ctx.lineTo(0.3 * L, 0); ctx.lineTo(-0.05 * L, 0.2 * L); ctx.lineTo(0.05 * L, 0.2 * L); ctx.closePath(); ctx.fill(); ctx.fillStyle = acc2; ctx.fillRect(-0.4 * L, -0.01 * L, 0.4 * L, 0.02 * L); }
    if (pat === 'lightning') { ctx.fillStyle = acc; for (const sg of [-1, 1]) { ctx.beginPath(); ctx.moveTo(0.3 * L, sg * 0.01 * L); ctx.lineTo(0.08 * L, sg * 0.07 * L); ctx.lineTo(0.12 * L, sg * 0.03 * L); ctx.lineTo(-0.2 * L, sg * 0.12 * L); ctx.lineTo(-0.02 * L, sg * 0.05 * L); ctx.lineTo(-0.06 * L, sg * 0.08 * L); ctx.closePath(); ctx.fill(); } ctx.fillStyle = acc2; ctx.fillRect(0.12 * L, -0.008 * L, 0.33 * L, 0.016 * L); }
    if (pat === 'checker') { const q = 0.04 * L; for (let i = 0; i < 6; i++) for (let j = -5; j < 5; j++) { ctx.fillStyle = (i + j) % 2 ? acc : acc2; ctx.fillRect(-0.4 * L + i * q, j * q, q, q); } }
    if (pat === 'tricolour') { ctx.fillStyle = acc; ctx.fillRect(X0, -0.2 * L, W, 0.14 * L); ctx.fillStyle = acc2; ctx.fillRect(X0, 0.06 * L, W, 0.14 * L); }
    if (pat === 'flames') { ctx.fillStyle = acc; ctx.beginPath(); ctx.moveTo(0.3 * L, 0); for (let k = 0; k <= 8; k++) { const xx = 0.3 * L - k * 0.08 * L, yy = (k % 2 ? 0.16 : 0.06) * L; ctx.lineTo(xx, -yy); } for (let k = 8; k >= 0; k--) { const xx = 0.3 * L - k * 0.08 * L, yy = (k % 2 ? 0.16 : 0.06) * L; ctx.lineTo(xx, yy); } ctx.closePath(); ctx.fill(); ctx.fillStyle = acc2; ctx.beginPath(); ctx.moveTo(0.22 * L, 0); for (let k = 0; k <= 6; k++) ctx.lineTo(0.22 * L - k * 0.08 * L, -(k % 2 ? 0.08 : 0.03) * L); for (let k = 6; k >= 0; k--) ctx.lineTo(0.22 * L - k * 0.08 * L, (k % 2 ? 0.08 : 0.03) * L); ctx.closePath(); ctx.fill(); }
    if (pat === 'gulf') { ctx.fillStyle = acc; ctx.fillRect(-0.18 * L, -0.2 * L, 0.2 * L, 0.4 * L); ctx.fillStyle = acc2; ctx.fillRect(-0.12 * L, -0.2 * L, 0.08 * L, 0.4 * L); ctx.fillRect(0.12 * L, -0.014 * L, 0.33 * L, 0.028 * L); }
    if (pat === 'carbon') { ctx.fillStyle = 'rgba(0,0,0,.55)'; ctx.fillRect(X0, -0.2 * L, W, 0.4 * L); ctx.strokeStyle = 'rgba(255,255,255,.07)'; ctx.lineWidth = Math.max(0.5, L * 0.004); for (let k = -20; k < 20; k++) { ctx.beginPath(); ctx.moveTo(k * 0.03 * L, -0.2 * L); ctx.lineTo(k * 0.03 * L + 0.4 * L, 0.2 * L); ctx.stroke(); } ctx.fillStyle = acc; ctx.fillRect(X0, -0.012 * L, W, 0.024 * L); }
    if (pat === 'wave' || pat === 'stars' || pat === 'camo' || pat === 'splatter') {
      let sd = { wave: 3, stars: 7, camo: 11, splatter: 19 }[pat]; const rn = () => ((sd = (sd * 16807) % 2147483647) / 2147483647);
      if (pat === 'wave') { for (const [c, w, o] of [[acc, 0.05, 0], [acc2, 0.014, 0]]) { ctx.fillStyle = c; ctx.beginPath(); for (let k = 0; k <= 40; k++) { const xx = X0 + (W * k) / 40; ctx.lineTo(xx, (Math.sin(k / 40 * Math.PI * 3) * 0.07 + o - w / 2) * L); } for (let k = 40; k >= 0; k--) { const xx = X0 + (W * k) / 40; ctx.lineTo(xx, (Math.sin(k / 40 * Math.PI * 3) * 0.07 + o + w / 2) * L); } ctx.closePath(); ctx.fill(); } }
      if (pat === 'stars') { ctx.fillStyle = acc2; ctx.fillRect(0.12 * L, -0.012 * L, 0.33 * L, 0.024 * L); ctx.fillStyle = acc; for (let k = 0; k < 16; k++) { const cx = -0.38 * L + rn() * 0.72 * L, cy = (rn() - 0.5) * 0.26 * L, r = (0.012 + rn() * 0.014) * L; ctx.beginPath(); for (let q = 0; q < 10; q++) { const a = (q * Math.PI) / 5 - Math.PI / 2, rr2 = q % 2 ? r * 0.45 : r; ctx.lineTo(cx + Math.cos(a) * rr2, cy + Math.sin(a) * rr2); } ctx.closePath(); ctx.fill(); } }
      if (pat === 'camo') { for (let k = 0; k < 22; k++) { ctx.fillStyle = k % 2 ? acc : acc2; ctx.beginPath(); ctx.ellipse(-0.42 * L + rn() * 0.9 * L, (rn() - 0.5) * 0.3 * L, (0.03 + rn() * 0.04) * L, (0.015 + rn() * 0.025) * L, rn() * 3, 0, Math.PI * 2); ctx.fill(); } }
      if (pat === 'splatter') { for (let k = 0; k < 40; k++) { ctx.fillStyle = k % 3 ? acc : acc2; ctx.beginPath(); ctx.arc(-0.42 * L + rn() * 0.9 * L, (rn() - 0.5) * 0.3 * L, (0.004 + rn() * rn() * 0.03) * L, 0, Math.PI * 2); ctx.fill(); } }
    }
    if (pat === 'diamond') { ctx.fillStyle = acc; const q = 0.045 * L; for (let i = 0; i < 6; i++) for (let j = -3; j <= 3; j++) { const cx = -0.38 * L + i * q * 1.1 + (j % 2 ? q * 0.55 : 0), cy = j * q * 0.8; ctx.beginPath(); ctx.moveTo(cx, cy - q * 0.4); ctx.lineTo(cx + q * 0.4, cy); ctx.lineTo(cx, cy + q * 0.4); ctx.lineTo(cx - q * 0.4, cy); ctx.closePath(); ctx.fill(); } ctx.fillStyle = acc2; ctx.fillRect(0.0, -0.012 * L, 0.45 * L, 0.024 * L); }
    if (pat === 'retro') { ctx.fillStyle = acc; ctx.fillRect(-0.16 * L, -0.2 * L, 0.07 * L, 0.4 * L); ctx.fillStyle = acc2; for (const x of [-0.08, -0.05, -0.2]) ctx.fillRect(x * L, -0.2 * L, 0.018 * L, 0.4 * L); ctx.fillStyle = acc; ctx.fillRect(0.12 * L, -0.03 * L, 0.33 * L, 0.018 * L); ctx.fillRect(0.12 * L, 0.012 * L, 0.33 * L, 0.018 * L); }
    if (pat === 'band') { ctx.fillStyle = acc; ctx.fillRect(-0.22 * L, -0.2 * L, 0.16 * L, 0.4 * L); ctx.fillStyle = acc2; ctx.fillRect(-0.06 * L, -0.2 * L, 0.03 * L, 0.4 * L); ctx.fillRect(0.12 * L, -0.012 * L, 0.33 * L, 0.024 * L); }
    ctx.restore();
    bodyPath();                                              // back to the bodywork outline for the finish and the edge line
  }
  const fin = lv.finish || 'gloss';
  if (fin !== 'gloss' && L >= 14) {                       // paint finish: matte flattens, chrome and pearl shine
    ctx.save(); ctx.clip();
    if (fin === 'matte') { ctx.fillStyle = 'rgba(0,0,0,.22)'; ctx.fillRect(-0.5 * L, -0.2 * L, L, 0.4 * L); }
    else { const g = ctx.createLinearGradient(0, -0.15 * L, 0, 0.15 * L); const a = fin === 'chrome' ? 0.55 : 0.3, c = fin === 'chrome' ? '255,255,255' : '255,220,255';
      g.addColorStop(0, `rgba(${c},0)`); g.addColorStop(0.35, `rgba(${c},${a})`); g.addColorStop(0.5, `rgba(${c},0.05)`); g.addColorStop(0.7, `rgba(${c},${a * 0.6})`); g.addColorStop(1, `rgba(${c},0)`); ctx.fillStyle = g; ctx.fillRect(-0.5 * L, -0.2 * L, L, 0.4 * L); }
    ctx.restore();
  }
  ctx.lineWidth = Math.max(0.8, L * 0.008); ctx.strokeStyle = 'rgba(0,0,0,.55)'; ctx.stroke();
  // livery stripes (classic pattern)
  if (pat === 'classic') {
  ctx.fillStyle = acc;
  ctx.beginPath(); ctx.moveTo(-0.38 * L, -0.02 * L); ctx.lineTo(0.0, -0.025 * L); ctx.lineTo(0.0, 0.025 * L); ctx.lineTo(-0.38 * L, 0.02 * L); ctx.closePath(); ctx.fill();
  ctx.fillRect(0.12 * L, -0.012 * L, 0.33 * L, 0.024 * L);
  ctx.fillStyle = acc2;
  ctx.beginPath(); ctx.moveTo(-0.05 * L, -0.12 * L); ctx.quadraticCurveTo(-0.15 * L, -0.13 * L, -0.24 * L, -0.085 * L); ctx.lineTo(-0.2 * L, -0.07 * L); ctx.quadraticCurveTo(-0.13 * L, -0.1 * L, -0.05 * L, -0.1 * L); ctx.closePath(); ctx.fill();
  ctx.beginPath(); ctx.moveTo(-0.05 * L, 0.12 * L); ctx.quadraticCurveTo(-0.15 * L, 0.13 * L, -0.24 * L, 0.085 * L); ctx.lineTo(-0.2 * L, 0.07 * L); ctx.quadraticCurveTo(-0.13 * L, 0.1 * L, -0.05 * L, 0.1 * L); ctx.closePath(); ctx.fill();
  }
  // sidepod inlets, engine cover spine, mirrors
  ctx.fillStyle = 'rgba(0,0,0,.65)';
  ctx.beginPath(); ctx.ellipse(-0.03 * L, -0.105 * L, 0.03 * L, 0.018 * L, 0.3, 0, Math.PI * 2); ctx.fill();
  ctx.beginPath(); ctx.ellipse(-0.03 * L, 0.105 * L, 0.03 * L, 0.018 * L, -0.3, 0, Math.PI * 2); ctx.fill();
  ctx.strokeStyle = 'rgba(0,0,0,.45)'; ctx.lineWidth = Math.max(0.8, L * 0.01);
  ctx.beginPath(); ctx.moveTo(-0.05 * L, 0); ctx.lineTo(-0.4 * L, 0); ctx.stroke();
  ctx.fillStyle = '#16171a'; ctx.fillRect(-0.035 * L, -0.022 * L, 0.05 * L, 0.044 * L);            // airbox behind the driver
  ctx.fillStyle = acc; ctx.fillRect(0.07 * L, -0.085 * L, 0.025 * L, 0.018 * L); ctx.fillRect(0.07 * L, 0.067 * L, 0.025 * L, 0.018 * L);
  // cockpit, helmet, halo
  ctx.fillStyle = '#0a0a0c'; ctx.beginPath(); ctx.ellipse(0.03 * L, 0, 0.07 * L, 0.038 * L, 0, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = acc2; ctx.beginPath(); ctx.arc(0.015 * L, 0, 0.026 * L, 0, Math.PI * 2); ctx.fill();
  ctx.strokeStyle = '#3a3d42'; ctx.lineWidth = Math.max(1, L * 0.014);
  ctx.beginPath(); ctx.moveTo(0.1 * L, 0); ctx.lineTo(0.06 * L, 0); ctx.moveTo(0.075 * L, -0.03 * L); ctx.quadraticCurveTo(0.1 * L, 0, 0.075 * L, 0.03 * L); ctx.stroke();
  // front wing: main plane, two flaps, endplates (one breaks off with heavy damage)
  const fw = dmg >= 25 ? 0.12 : 0.215;
  ctx.fillStyle = '#141417'; rr(ctx, 0.4 * L, -0.215 * L, 0.075 * L, (0.215 + fw) * L, L * 0.015); ctx.fill();
  ctx.fillStyle = lv.wing || acc; ctx.fillRect(0.405 * L, -0.215 * L, 0.03 * L, (0.215 + fw) * L);
  ctx.fillStyle = 'rgba(255,255,255,.18)'; ctx.fillRect(0.445 * L, -0.2 * L, 0.008 * L, (0.2 + fw - 0.015) * L); ctx.fillRect(0.462 * L, -0.19 * L, 0.006 * L, (0.19 + fw - 0.025) * L);
  ctx.fillStyle = acc2; ctx.fillRect(0.4 * L, -0.215 * L, 0.075 * L, 0.03 * L); if (dmg < 25) ctx.fillRect(0.4 * L, 0.185 * L, 0.075 * L, 0.03 * L);
  // rear wing: the top flap opens with DRS
  ctx.fillStyle = '#141417'; rr(ctx, -0.5 * L, -0.15 * L, 0.09 * L, 0.3 * L, L * 0.012); ctx.fill();
  ctx.fillStyle = lv.wing || body; ctx.fillRect(-0.49 * L, -0.12 * L, 0.05 * L, 0.24 * L);
  if ((st.en === 'harvest' || st.en === 'superclip') && Math.floor(performance.now() / 160) % 2) { ctx.fillStyle = '#ff2a2a'; ctx.shadowColor = '#ff2a2a'; ctx.shadowBlur = L * 0.3; ctx.fillRect(-0.5 * L, -0.05 * L, 0.05 * L, 0.1 * L); ctx.shadowBlur = 0; }   // rear light flashes while harvesting
  if (st.drs) { ctx.fillStyle = '#3cff78'; ctx.fillRect(-0.455 * L, -0.12 * L, 0.012 * L, 0.24 * L); }
  ctx.fillStyle = acc; ctx.fillRect(-0.5 * L, -0.15 * L, 0.09 * L, 0.028 * L); ctx.fillRect(-0.5 * L, 0.122 * L, 0.09 * L, 0.028 * L);
  ctx.fillStyle = st.wet ? (Math.floor(performance.now() / 180) % 2 ? '#ff2a2a' : '#5a0000') : '#3a0b0b'; ctx.fillRect(-0.53 * L, -0.015 * L, 0.025 * L, 0.03 * L);   // rain light
  if (st.night) { ctx.fillStyle = '#ff3a3a'; ctx.shadowColor = '#ff2020'; ctx.shadowBlur = L * 0.6; ctx.fillRect(-0.535 * L, -0.03 * L, 0.03 * L, 0.06 * L); ctx.shadowBlur = 0; }   // rear light glowing under the floodlights
  if (me) { ctx.strokeStyle = '#fff'; ctx.lineWidth = Math.max(1.2, L * 0.02); ctx.beginPath(); ctx.ellipse(0, 0, 0.56 * L, 0.3 * L, 0, 0, Math.PI * 2); ctx.globalAlpha = 0.35; ctx.stroke(); ctx.globalAlpha = 1; }
  ctx.restore();
}
const FX = {
  pass: ['OVERTAKE!', '#16c25a'], divebomb: ['DIVEBOMB!', '#ff8a00'], lock: ['LOCK-UP', '#ffffff'], wide: ['OFF TRACK', '#ffd400'], spin: ['SPIN!', '#ff4f5e'],
  ot: ['⚡ OVERTAKE MODE', '#b05cff'], duel: ['WHEEL TO WHEEL', '#3ddcff'], restart: ['GREEN FLAG', '#16c25a'], blue: ['BLUE FLAG', '#2a7fff'], tl: ['TRACK LIMITS', '#ffd400'], stall: ['STALLED!', '#ff4f5e'],
  contact: ['CONTACT!', '#ff2a2a'], puncture: ['PUNCTURE', '#ff4f5e'], fail: ['FAILURE', '#ff4f5e'], crash: ['CRASH', '#ff2a2a'], piterr: ['SLOW STOP', '#ffd400'],
};
function drawFx(ctx, list, where, SX, SY, Lpx, big, now, dur) {
  const stack = new Map();                                          // several effects on one car: stack the labels
  for (const f of list.slice().sort((a, b) => b.t - a.t)) {
    const it = where.get(f.id); if (!it) continue;
    const x = SX(it.x), y = SY(it.y), k = Math.min(1, (now - f.t) / dur), L = Math.max(10, Lpx);
    const sd = (n) => { const v = Math.sin(n * 12.9898 + f.t * 78.233) * 43758.5453; return v - Math.floor(v); };
    ctx.save();
    if (f.k === 'lock' || f.k === 'wide' || f.k === 'spin') {      // tyre smoke / dust
      for (let i = 0; i < 6; i++) { const a = sd(i) * Math.PI * 2, r = L * (0.2 + k * 0.9) * (0.5 + sd(i + 9)); ctx.fillStyle = f.k === 'wide' ? `rgba(190,160,110,${0.45 * (1 - k)})` : `rgba(235,235,235,${0.5 * (1 - k)})`; ctx.beginPath(); ctx.arc(x + Math.cos(a) * r * 0.6, y + Math.sin(a) * r * 0.6, L * (0.18 + k * 0.35), 0, Math.PI * 2); ctx.fill(); }
    }
    if (f.k === 'contact' || f.k === 'puncture' || f.k === 'crash') {   // sparks and bits of carbon
      const o0 = f.vs != null && where.get(f.vs), o = o0 && Math.hypot(SX(o0.x) - x, SY(o0.y) - y) < L * 2 ? o0 : null;   // only between cars that are actually close
      const mx = o ? (x + SX(o.x)) / 2 : x + Math.cos(it.ang) * L * 0.45, my = o ? (y + SY(o.y)) / 2 : y + Math.sin(it.ang) * L * 0.45;
      for (let i = 0; i < 12; i++) { const a = sd(i) * Math.PI * 2, r = L * (0.2 + k * 1.4) * sd(i + 3); ctx.strokeStyle = i % 3 ? `rgba(255,190,60,${1 - k})` : `rgba(40,40,40,${1 - k})`; ctx.lineWidth = 2; ctx.beginPath(); ctx.moveTo(mx + Math.cos(a) * r, my + Math.sin(a) * r); ctx.lineTo(mx + Math.cos(a) * (r + L * 0.25), my + Math.sin(a) * (r + L * 0.25)); ctx.stroke(); }
    }
    if (f.k === 'fail') {                                             // engine smoke
      for (let i = 0; i < 7; i++) { ctx.fillStyle = `rgba(120,120,120,${0.55 * (1 - k) * (1 - i / 8)})`; ctx.beginPath(); ctx.arc(x - L * 0.2 * i * (0.6 + sd(i)), y - L * 0.15 * i * sd(i + 4), L * (0.2 + i * 0.07), 0, Math.PI * 2); ctx.fill(); }
    }
    if ((f.k === 'pass' || f.k === 'divebomb') && f.vs != null && big) {   // arrow from the overtaken car
      const o = where.get(f.vs);
      if (o && Math.hypot(SX(o.x) - x, SY(o.y) - y) < L * 5) { ctx.strokeStyle = FX[f.k][1]; ctx.globalAlpha = 1 - k; ctx.lineWidth = Math.max(2, L * 0.08); ctx.beginPath(); ctx.moveTo(SX(o.x), SY(o.y)); ctx.quadraticCurveTo((SX(o.x) + x) / 2 + (SY(o.y) - y) * 0.3, (SY(o.y) + y) / 2 - (SX(o.x) - x) * 0.3, x, y); ctx.stroke(); ctx.globalAlpha = 1; }
    }
    const [txt, col] = FX[f.k] || [f.k.toUpperCase(), '#fff'];
    ctx.font = `900 ${big ? 13 : 11}px Montserrat, system-ui, sans-serif`;
    const n = stack.get(f.id) || 0; stack.set(f.id, n + 1);
    const w = ctx.measureText(txt).width + 10, yy = y - (big ? L * 0.75 + 22 : 18) - k * 10 - n * 20;
    ctx.globalAlpha = k > 0.75 ? (1 - k) * 4 : 1;
    ctx.fillStyle = col; rr(ctx, x - w / 2, yy - 12, w, 17, 4); ctx.fill();
    ctx.fillStyle = lum(col) > 0.6 ? '#111' : '#fff'; ctx.fillText(txt, x - w / 2 + 5, yy + 1);
    ctx.restore();
  }
}
function rr(ctx, x, y, w, h, r) { ctx.beginPath(); ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r); ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath(); }
const carImgCache = {};
function carImg(ti, override) {
  const t = override ? { ...App.S.teams[ti], livery: override } : App.S.teams[ti], key = `${ti}|${JSON.stringify(t.livery || '')}`;
  if (carImgCache[key]) return carImgCache[key];
  const c = document.createElement('canvas'), L = 160;
  c.width = L * 1.05; c.height = L * 0.5;
  drawCarShape(c.getContext('2d'), c.width / 2, c.height / 2, 0, L, t, false);
  return (carImgCache[key] = c.toDataURL());
}
const lum = (hex) => { const n = parseInt(hex.slice(1), 16); return (0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255; };

/* ===================== camera ===================== */
const Lanes = { v: {}, at: 0 };
const Cam = { prog: new Map(), zoom: 1, zoomTo: null, cx: null, cy: null, mode: 'fit', target: null, myIdx: 0, tvAt: 0, label: '', W: 0, H: 0, view: null };
function camMode(mode, target) {
  Cam.mode = mode;
  Cam.target = target ?? null;
  if (mode === 'fit') Cam.zoomTo = 1;
  else if (mode !== 'free' && Cam.zoom < 4) Cam.zoomTo = 6;
  Cam.tvAt = 0;
}
function camZoomBy(f, mx, my) {
  const W = Cam.W, H = Cam.H;
  if (mx == null) { mx = W / 2; my = H / 2; }
  const z0 = Cam.zoom, z1 = Sim.clamp(z0 * f, 1, 24);
  if (Cam.cx == null) { Cam.cx = W / 2; Cam.cy = H / 2; }
  const wx = (mx - W / 2) / z0 + Cam.cx, wy = (my - H / 2) / z0 + Cam.cy;
  Cam.zoom = z1; Cam.zoomTo = null;
  if (Cam.mode === 'fit' || Cam.mode === 'free') { Cam.cx = wx - (mx - W / 2) / z1; Cam.cy = wy - (my - H / 2) / z1; Cam.mode = z1 <= 1.01 ? 'fit' : 'free'; }
}

let grassPat = null;
function grass(ctx) {
  if (grassPat) return grassPat;
  const c = document.createElement('canvas'); c.width = c.height = 64;
  const g = c.getContext('2d');
  g.fillStyle = '#3b8a3e'; g.fillRect(0, 0, 64, 64);
  g.fillStyle = '#41933f'; for (let i = -64; i < 64; i += 16) { g.beginPath(); g.moveTo(i, 0); g.lineTo(i + 8, 0); g.lineTo(i + 72, 64); g.lineTo(i + 64, 64); g.closePath(); g.fill(); }
  return (grassPat = ctx.createPattern(c, 'repeat'));
}

// night races: how dark it is (0 day .. 1 full night). Sunset races (Bahrain, Abu Dhabi) get darker lap by lap.
const nightKind = (ti) => (Sim.NIGHT || {})[(TRACKS[ti] || {}).gp] || null;
const NIGHT_TAG = { hot: '🌙 NIGHT RACE · HOT & HUMID', cold: '🌙 NIGHT RACE · COLD TRACK', night: '🌙 NIGHT RACE', dusk: '🌅 SUNSET RACE' };
function nightLevel(ti, opts) {
  const k = nightKind(ti); if (!k) return 0;
  if (k !== 'dusk') return 1;
  if (opts.quali) return 0.55;
  const v = S() && S().race; const p = v && v.laps ? Math.min(1, (v.lap || 0) / v.laps) : 0.8;
  return 0.45 + 0.55 * p;
}
let _lightSprite = null;
const LIGHT_SPRITE = () => {
  if (_lightSprite) return _lightSprite;
  const c = document.createElement('canvas'); c.width = c.height = 128; const x = c.getContext('2d'), g = x.createRadialGradient(64, 64, 0, 64, 64, 64);
  g.addColorStop(0, 'rgba(255,236,200,0.26)'); g.addColorStop(0.45, 'rgba(255,226,180,0.12)'); g.addColorStop(1, 'rgba(255,220,170,0)');
  x.fillStyle = g; x.fillRect(0, 0, 128, 128); return (_lightSprite = c);
};
// darkness over the whole scene, then pools of floodlight along the circuit (drawn additively so the track glows)
function drawNight(ctx, dpr, W, H, z, cx, cy, P, bx, by, TW, k, dusk) {
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = `rgba(4,8,26,${(0.68 * k).toFixed(3)})`; ctx.fillRect(0, 0, W, H);
  if (dusk && k < 0.97) {                                   // sunset: a warm orange wash, strongest at the top of the screen, fading as night falls
    const f = (1 - k) / 0.55, g = ctx.createLinearGradient(0, 0, 0, H);
    g.addColorStop(0, `rgba(255,120,45,${(0.5 * f).toFixed(3)})`); g.addColorStop(0.55, `rgba(255,90,60,${(0.22 * f).toFixed(3)})`); g.addColorStop(1, `rgba(140,60,120,${(0.15 * f).toFixed(3)})`);
    ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
  }
  if (!P._lights) { P._lights = []; const N = 90; for (let i = 0; i < N; i++) { const f = i / N; P._lights.push({ a: pointAt(P, f), b: pointAt(P, (f + 0.003) % 1), side: i % 2 ? 1 : -1, main: f < 0.05 || f > 0.95 }); } }
  ctx.globalCompositeOperation = 'lighter';
  const r = TW * 2.6, rs = r * z;
  for (const L of P._lights) {
    const x0 = bx(L.a), y0 = by(L.a), dx = bx(L.b) - x0, dy = by(L.b) - y0, l = Math.hypot(dx, dy) || 1;
    for (const sd of L.main ? [1, -1] : [L.side]) {
      const x = x0 + (-dy / l) * TW * 1.15 * sd, y = y0 + (dx / l) * TW * 1.15 * sd, sx = (x - cx) * z + W / 2, sy = (y - cy) * z + H / 2;
      if (sx < -rs || sy < -rs || sx > W + rs || sy > H + rs) continue;
      ctx.globalAlpha = k; ctx.drawImage(LIGHT_SPRITE(), sx - rs, sy - rs, rs * 2, rs * 2); ctx.globalAlpha = 1;   // one cached sprite, not a new gradient per light per frame
      if (z > 2.5) { ctx.fillStyle = `rgba(255,250,235,${(0.9 * k).toFixed(3)})`; ctx.beginPath(); ctx.arc(sx + (-dy / l) * TW * 0.9 * sd * z, sy + (dx / l) * TW * 0.9 * sd * z, Math.max(1, TW * 0.09 * z), 0, Math.PI * 2); ctx.fill(); }   // the light tower
    }
  }
  ctx.globalCompositeOperation = 'source-over';
}
// some laptops' graphics chips drop the picture now and then: the track, the cars and the writing vanish and only plain grass is left.
// Every couple of seconds a few spots on the road are compared with the grass next to them. If they look the same twice in a row,
// the map is swapped for one drawn by the processor instead, which can't lose it, and this device remembers that.
const Soft = { on: false, at: 0, bad: 0, probe: null };
try { Soft.on = localStorage.getItem('boxbox.softmap') === '1'; } catch (e) { /* private window */ }
function softMap(cv) {
  if (!cv || !cv.parentNode) return;
  Soft.on = true; Soft.bad = 0; grassPat = null; _lightSprite = null;
  try { localStorage.setItem('boxbox.softmap', '1'); } catch (e) { /* only for this visit then */ }
  const n = cv.cloneNode(false); n.getContext('2d', { willReadFrequently: true });
  cv.replaceWith(n); bindMapInput(n);
}
function checkMap(cv, dpr, W, H, bx, by, SX, SY, P, TW, z) {
  const now = performance.now();
  if (Soft.on || now - Soft.at < 1500 || z * TW < 14) return;           // too far zoomed out to tell road from grass
  Soft.at = now;
  const pts = [];
  for (let f = 0; f < 1 && pts.length < 8; f += 0.002) {
    const a = pointAt(P, f), b = pointAt(P, (f + 0.002) % 1), x = bx(a), y = by(a), dx = bx(b) - x, dy = by(b) - y, l = Math.hypot(dx, dy) || 1;
    const at = (o) => [SX(x - (dy / l) * TW * o), SY(y + (dx / l) * TW * o)], road = at(0.2), side = at(-2.2), ok = (q) => q[0] > 4 && q[1] > 4 && q[0] < W - 4 && q[1] < H - 4;
    if (ok(road) && ok(side) && (f > 0.06 && f < 0.94)) pts.push([road, side]);
  }
  if (pts.length < 4) return;
  try {
    if (!Soft.probe) { const c = document.createElement('canvas'); c.width = 16; c.height = 1; Soft.probe = c.getContext('2d', { willReadFrequently: true }); }
    const g = Soft.probe; g.clearRect(0, 0, 16, 1);
    pts.forEach(([a, b], k) => { g.drawImage(cv, a[0] * dpr - 1, a[1] * dpr - 1, 2, 2, k * 2, 0, 1, 1); g.drawImage(cv, b[0] * dpr - 1, b[1] * dpr - 1, 2, 2, k * 2 + 1, 0, 1, 1); });
    const d = g.getImageData(0, 0, 16, 1).data;
    const same = pts.filter((_, k) => { const i = k * 8; return Math.abs(d[i] - d[i + 4]) + Math.abs(d[i + 1] - d[i + 5]) + Math.abs(d[i + 2] - d[i + 6]) <= 18; }).length;
    Soft.runs = (Soft.runs || 0) + 1; Soft.bad = same >= pts.length - 1 ? Soft.bad + 1 : 0; if (Soft.bad) Soft.hits = (Soft.hits || 0) + 1;
    if (Soft.bad >= 2) softMap(cv);
  } catch (e) { /* never stop the race for this */ }
}
function drawMap(cv, ti, cars, opts = {}) {
  const ctx = cv.getContext('2d'), P = trackPath(ti);
  const dpr = Soft.on && opts.interactive ? 1 : window.devicePixelRatio || 1, W = cv.clientWidth, H = cv.clientHeight;
  if (!W || !H) return;
  if (cv.width !== Math.round(W * dpr) || cv.height !== Math.round(H * dpr)) { cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr); }
  const interactive = !!opts.interactive;
  if (interactive) { Cam.W = W; Cam.H = H; }
  const pad = opts.mini ? 8 : 40;
  const sc = Math.min((W - pad * 2) / P.aspect, H - pad * 2), ox = (W - sc * P.aspect) / 2, oy = (H - sc) / 2;
  const bx = (p) => ox + p.x * sc * P.aspect, by = (p) => oy + p.y * sc;
  const TW = sc * 0.011;                                    // track width in base px
  const t = opts.replay ? opts.t : viewT(), mine = new Set(myCars().map((c) => c.id));
  const items = [];
  for (const c of cars || []) {
    if (opts.replay) { const fr = c.rpr - Math.floor(c.rpr); items.push({ c, pr: c.rpr, fr, side: 0, inPit: false }); continue; }
    let pr = opts.quali ? qProgressCar(c, t) : vProgress(c, t);
    if (pr == null || (c.st === 'fin' && opts.phase === 'race')) continue;
    if (interactive && !opts.quali && !opts.noPass && c.st === 'run') {  // smooth out small corrections from the host: a tiny step back is
      const last = Cam.prog.get(c.id);                                  // held (the car just waits a frame or two), a bigger one glides back
      if (last && last.key === App.S.round && pr > last.pr - 0.03 && pr < last.pr + 0.03) {   // over ~0.2s, a jump forward eases in
        const dtp = Math.max(0, (performance.now() - last.at) / 1000);
        pr = pr < last.pr ? last.pr : last.pr + (pr - last.pr) * Math.min(1, 0.35 + dtp * 10);   // never drawn going backwards: it waits a beat and the true position catches up
      }
      Cam.prog.set(c.id, { pr, at: performance.now(), key: App.S.round });
    }
    const fr = pr - Math.floor(pr);
    const side = opts.quali ? (c.leg === 'out' ? (pr < PIT_OUT ? pitSide(pr < 0 ? pr + 1 : pr, pr < 0, pr >= 0) : 0) : c.leg === 'in' ? pitSide(fr, true, false) : 0)
      : (() => { const lf = c.st === 'run' ? lapFrac(c, t) : 0; return pitSide(fr, !!c.pit && lf < 1, (!!c.po && fr < 0.5) || (!!c.pit && lf >= 1)); })();
    items.push({ c, pr, fr, side, inPit: side > 0.5 });
  }
  // traffic: cars never drive through each other; a car right behind another pulls alongside instead
  const lenPx = P.len * sc / P.my, carFrac = (TW * 0.95) / Math.max(1, lenPx);
  // wheel to wheel: around an overtake or a duel the two cars run side by side for a few seconds (the attacker
  // pulls alongside, then either clears the other car or drops back in behind) instead of slipping through it
  const W2W = new Map();
  if (!opts.quali && !opts.noPass) {
    const tN = opts.t ?? 0, span = 6, byId = new Map(items.map((i) => [i.c.id, i]));
    for (const f of opts.fx || []) {
      if (!['pass', 'divebomb', 'duel'].includes(f.k) || f.vs == null || Math.abs(tN - f.t) >= span) continue;
      const a = byId.get(f.id), v = byId.get(f.vs);
      if (!a || !v || a.side > 0.05 || v.side > 0.05 || a.c.st !== 'run' || v.c.st !== 'run') continue;
      const e = 1 - Math.abs(tN - f.t) / span, u = Math.min(1, e * 1.7), sm = u * u * (3 - 2 * u), sd = f.id % 2 ? 1 : -1;
      W2W.set(a.c.id, -0.3 * sd * sm); W2W.set(v.c.id, 0.3 * sd * sm);
      if (!opts.replay && Math.abs(a.pr - v.pr) < 0.02) {           // pull the two level with each other through the corner
        const goal = f.k === 'duel' ? v.pr - carFrac * 0.45 : v.pr + (tN < f.t ? -carFrac * 0.3 : carFrac * 0.3);
        a.pr += (goal - a.pr) * sm * (f.k === 'duel' ? 1 : 0.6); a.fr = a.pr - Math.floor(a.pr);
      }
    }
  }
  // safety car or VSC: single file, nobody passes. Between network updates a car that has crossed the line keeps
  // rolling at its last lap's speed, which on a guest's screen could carry it past the car in front, so on screen
  // every car stays behind the one ahead of it in the race order.
  if (opts.noPass && !opts.quali && !opts.replay) {
    let prev = null;
    for (const it of items.slice().sort((a, b) => (a.c.pos || 99) - (b.c.pos || 99))) {
      if (it.c.st !== 'run' || it.side > 0.05) continue;
      if (prev != null && it.pr > prev - carFrac * 1.8) { it.pr = prev - carFrac * 1.8; it.fr = it.pr - Math.floor(it.pr); }
      prev = it.pr;
    }
  }
  const onTrack = items.filter((i) => i.side < 0.05 && i.c.st !== 'dnf').sort((a, b) => b.fr - a.fr);
  const fnowL = performance.now(), ldt = Math.min(0.1, (fnowL - (Lanes.at || fnowL)) / 1000);
  Lanes.at = fnowL;
  onTrack.forEach((it, k) => {
    const ahead = onTrack[k - 1] || (onTrack.length > 1 ? { fr: onTrack[0].fr + 1, c: onTrack[0].c } : null);
    let target = (((it.c.id * 37) % 5) - 2) * 0.03;
    if (opts.noPass) target = 0;
    else if (W2W.has(it.c.id)) target = W2W.get(it.c.id);
    else if (ahead && ahead.fr - it.fr < carFrac * 1.6) {
      const al = Lanes.v[ahead.c.id] ?? 0;
      target = al > 0.02 ? -0.27 : al < -0.02 ? 0.27 : (it.c.id % 2 ? 0.27 : -0.27);
    }
    const cur = Lanes.v[it.c.id] ?? target;
    Lanes.v[it.c.id] = cur + (target - cur) * (1 - Math.exp(-ldt * (W2W.has(it.c.id) ? 9 : 3.5)));
  });
  for (const it of items) {
    const pt = pointAt(P, it.pr), tl = Math.hypot(pt.tx * P.aspect, pt.ty) || 1;
    const nx = -pt.ty / tl, ny = (pt.tx * P.aspect) / tl;
    let lane = it.side > 0 ? (Lanes.v[it.c.id] ?? 0) * (1 - it.side) + 1.45 * it.side : Lanes.v[it.c.id] ?? 0;
    if (it.c.st === 'dnf' && !opts.quali) {             // a car that's out slides off the racing line onto the verge and stays there
      const e = opts.replay ? Math.min(1, (it.c.outFor || 0) / 1.2) : 1, u = e * e * (3 - 2 * e);
      lane = lane * (1 - u) - 1.2 * u;
    }
    Object.assign(it, { x: bx(pt) + nx * TW * lane, y: by(pt) + ny * TW * lane, ang: Math.atan2(pt.ty * sc, pt.tx * sc * P.aspect) });
  }
  if (interactive) Dbg.items = items.filter((i) => i.c.st === 'run' && i.side < 0.05).map((i) => [i.c.id, i.pr]);
  // the safety car leads the field
  if (opts.sc && !opts.mini) {
    const lead = items.filter((i) => i.c.st === 'run').sort((a, b) => b.pr - a.pr)[0];
    if (lead) {
      const spr = lead.pr + carFrac * 3.2, pt = pointAt(P, spr);
      items.push({ c: { id: -1, code: 'SC', ti: -1, st: 'run', pos: 0 }, pr: spr, fr: spr % 1, side: 0, x: bx(pt), y: by(pt), ang: Math.atan2(pt.ty * sc, pt.tx * sc * P.aspect), safety: true });
    }
  }
  let z = 1, cx = W / 2, cy = H / 2;
  if (interactive) {
    if (Cam.cx == null) { Cam.cx = W / 2; Cam.cy = H / 2; }
    const fnow = performance.now(), fdt = Math.min(0.1, (fnow - (Cam.frameAt || fnow)) / 1000);
    Cam.frameAt = fnow;
    if (Cam.zoomTo != null) { Cam.zoom += (Cam.zoomTo - Cam.zoom) * (1 - Math.exp(-fdt * 5)); if (Math.abs(Cam.zoomTo - Cam.zoom) < 0.02) { Cam.zoom = Cam.zoomTo; Cam.zoomTo = null; } }
    let tgt = null;
    const run = items.filter((i) => i.c.st !== 'dnf' && !i.safety);
    if (Cam.mode === 'car') tgt = items.find((i) => i.c.id === Cam.target);
    if (Cam.mode === 'me') { const m = run.filter((i) => mine.has(i.c.id)); tgt = m.length ? m[Cam.myIdx % m.length] : null; }
    if (Cam.mode === 'leader') tgt = run.slice().sort((a, b) => a.c.pos - b.c.pos)[0];
    if (Cam.mode === 'tv' || (Cam.mode === 'me' && !tgt)) {
      const now = performance.now();
      if (now - Cam.tvAt > 12000 || !run.some((i) => i.c.id === Cam.target)) {
        Cam.tvAt = now;
        let best = null;
        if (!opts.quali) { for (const i of run) { const g = parseFloat(i.c.int); if (i.c.pos > 1 && !isNaN(g) && g < 1.2 && (!best || g < best.g)) best = { id: i.c.id, g }; } }
        else { const fly = run.filter((i) => i.c.leg === 'fly').sort((a, b) => (a.c.pos || 99) - (b.c.pos || 99)); if (fly.length) best = { id: fly[0].c.id }; }
        Cam.target = best ? best.id : (run.slice().sort((a, b) => a.c.pos - b.c.pos)[0] || {}).c?.id;
      }
      tgt = items.find((i) => i.c.id === Cam.target);
    }
    if (Cam.mode === 'fit') { const k = 1 - Math.exp(-fdt * 6); Cam.cx += (W / 2 - Cam.cx) * k; Cam.cy += (H / 2 - Cam.cy) * k; }
    else if (tgt) {
      // a spring that settles on the car: soft glide to a new car, then a firm follow with no lag or shake
      if (Cam.lastId !== tgt.c.id) { Cam.lastId = tgt.c.id; Cam.blendUntil = fnow + 900; }
      const far = Math.abs(tgt.x - Cam.cx) > (W / Cam.zoom) * 2 || Math.abs(tgt.y - Cam.cy) > (H / Cam.zoom) * 2;
      const k = far ? 1 : 1 - Math.exp(-fdt * (fnow < Cam.blendUntil ? 4 : 14));
      Cam.cx += (tgt.x - Cam.cx) * k; Cam.cy += (tgt.y - Cam.cy) * k;
    } else if (Cam.mode !== 'free') {                      // nobody on track yet: wait over the start line
      const st = pointAt(P, 0), k = 1 - Math.exp(-fdt * 6);
      Cam.cx += (bx(st) - Cam.cx) * k; Cam.cy += (by(st) - Cam.cy) * k;
    }
    z = Cam.zoom; cx = Cam.cx; cy = Cam.cy;
    Cam.tvFallback = Cam.mode === 'me' && tgt && !mine.has(tgt.c.id);
    Cam.label = tgt ? `${opts.quali ? '' : `P${tgt.c.pos} `}${tgt.c.name || tgt.c.code}${!opts.quali && tgt.c.int ? `  ${tgt.c.int}` : ''}${opts.quali && tgt.c.leg ? ` · ${{ out: 'out lap', fly: 'flying lap', in: 'in lap' }[tgt.c.leg]}` : ''}` : '';
    Cam.view = { ox, oy, sc, W, H, z, cx, cy, aspect: P.aspect };
    { const vz = z, vx = cx, vy = cy; Cam.check = (el) => checkMap(el, dpr, W, H, bx, by, (x) => (x - vx) * vz + W / 2, (y) => (y - vy) * vz + H / 2, P, TW, vz); }
  }
  if (opts.replay && opts.rcam) {                        // replays: a TV camera that frames the cars involved, closer as they come together
    const f = items.filter((i) => (opts.follow || []).includes(i.c.id));
    const pts = f.length ? f : items.slice(0, 1);
    if (pts.length) {
      const RC = opts.rcam, rnow = performance.now(), rdt = Math.min(0.1, (rnow - (RC.at || rnow)) / 1000); RC.at = rnow;
      const xs = pts.map((i) => i.x), ys = pts.map((i) => i.y), x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
      const mx = (x0 + x1) / 2, my = (y0 + y1) / 2, top = Sim.clamp((opts.close || 34) / (TW * 0.62), 4, 26);
      const want = Sim.clamp(1 / Math.max((x1 - x0) / (W * 0.55), (y1 - y0) / (H * 0.45), 1e-6), top * 0.3, top);
      if (RC.cx == null || opts.snap) { RC.cx = mx; RC.cy = my; RC.z = want * 0.8; }
      else { const k = 1 - Math.exp(-rdt * 14); RC.cx += (mx - RC.cx) * k; RC.cy += (my - RC.cy) * k; RC.z += (want - RC.z) * (1 - Math.exp(-rdt * 1.8)); }
      z = RC.z; cx = RC.cx; cy = RC.cy;
    }
  }
  const SX = (x) => (x - cx) * z + W / 2, SY = (y) => (y - cy) * z + H / 2;
  // ground
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  if (opts.mini) { ctx.clearRect(0, 0, W, H); }
  else { ctx.fillStyle = grass(ctx); ctx.save(); ctx.translate((W / 2 - cx * z) % 64, (H / 2 - cy * z) % 64); ctx.fillRect(-64, -64, W + 128, H + 128); ctx.restore(); }
  ctx.setTransform(dpr * z, 0, 0, dpr * z, dpr * (W / 2 - cx * z), dpr * (H / 2 - cy * z));
  ctx.lineJoin = 'round'; ctx.lineCap = 'round';
  const pathLine = (off) => {
    ctx.beginPath();
    for (let i = 0; i <= P.n; i++) {
      const a = P.pts[i % P.n], b = P.pts[(i + 1) % P.n];
      let x = bx(a), y = by(a);
      if (off) { const dx = bx(b) - x, dy = by(b) - y, l = Math.hypot(dx, dy) || 1; x += (-dy / l) * off; y += (dx / l) * off; }
      i ? ctx.lineTo(x, y) : ctx.moveTo(x, y);
    }
    ctx.closePath();
  };
  const minPx = 1 / z;
  if (opts.mini) {
    pathLine(0); ctx.lineWidth = Math.max(TW * 0.9, 4 * minPx); ctx.strokeStyle = '#5b6068'; ctx.stroke();
    if (opts.wprof && opts.wprof.some((x) => x > 0.05)) {      // weather radar: the wet parts of the lap glow blue
      opts.wprof.forEach((x, k) => {
        if (x <= 0.05) return;
        ctx.beginPath();
        for (let f = k / 8; f <= (k + 1) / 8 + 1e-6; f += 0.004) { const q = pointAt(P, f); f === k / 8 ? ctx.moveTo(bx(q), by(q)) : ctx.lineTo(bx(q), by(q)); }
        ctx.lineWidth = Math.max(TW * 1.6, 7 * minPx); ctx.strokeStyle = `rgba(${x > 0.6 ? '60,90,255' : '70,170,255'},${0.25 + x * 0.6})`; ctx.stroke();
      });
    }
    if (opts.cell && !opts.cell.full) {                       // the rain cloud drifting over the track
      const q = pointAt(P, opts.cell.c), r = sc * (0.18 + opts.cell.width * 0.6), tt = performance.now() / 1000;
      const g = ctx.createRadialGradient(bx(q), by(q), 0, bx(q), by(q), r);
      g.addColorStop(0, 'rgba(90,140,255,.45)'); g.addColorStop(1, 'rgba(90,140,255,0)');
      ctx.fillStyle = g; ctx.beginPath(); ctx.arc(bx(q) + Math.sin(tt) * r * 0.05, by(q), r, 0, Math.PI * 2); ctx.fill();
    }
  } else {
    // run-off, asphalt, white edges, kerbs on corners
    pathLine(0); ctx.lineWidth = TW * 1.9; ctx.strokeStyle = '#6f8d5f'; ctx.stroke();
    // pit lane alongside the start straight
    const pitPt = (f, side) => { const p = pointAt(P, f), l = Math.hypot(p.tx * P.aspect, p.ty) || 1; return { x: bx(p) + (-p.ty / l) * TW * side, y: by(p) + ((p.tx * P.aspect) / l) * TW * side, a: Math.atan2(p.ty * sc, p.tx * sc * P.aspect) }; };
    ctx.beginPath();
    for (let f = PIT_IN - 0.002; f <= 1 + PIT_OUT + 0.002; f += 0.0015) {
      const side = f < PIT_IN + 0.012 ? Sim.clamp((f - PIT_IN) / 0.012, 0, 1) * 1.45 : f > 1 + PIT_OUT - 0.012 ? Sim.clamp((1 + PIT_OUT - f) / 0.012, 0, 1) * 1.45 : 1.45;
      const q = pitPt(f, side);
      f === PIT_IN - 0.002 ? ctx.moveTo(q.x, q.y) : ctx.lineTo(q.x, q.y);
    }
    ctx.lineWidth = TW * 0.62; ctx.strokeStyle = '#55595f'; ctx.stroke();
    ctx.lineWidth = Math.max(minPx, TW * 0.03); ctx.strokeStyle = 'rgba(255,255,255,.55)'; ctx.setLineDash([TW * 0.2, TW * 0.2]); ctx.stroke(); ctx.setLineDash([]);
    if (z * TW > 14) {                                         // team garages along the pit lane
      for (const tm of App.S.teams) {
        const q = pitPt(boxFrac(tm.i), 1.95);
        ctx.save(); ctx.translate(q.x, q.y); ctx.rotate(q.a);
        ctx.fillStyle = '#2a2c31'; ctx.fillRect(-TW * 0.26, -TW * 0.2, TW * 0.52, TW * 0.4);
        ctx.fillStyle = tm.color; ctx.fillRect(-TW * 0.26, TW * 0.13, TW * 0.52, TW * 0.07);
        ctx.restore();
      }
    }
    pathLine(0); ctx.lineWidth = TW * 1.08; ctx.strokeStyle = '#f2f2f2'; ctx.stroke();
    pathLine(0); ctx.lineWidth = TW; ctx.strokeStyle = opts.wet > 0.15 ? '#4b5058' : '#5d6168'; ctx.stroke();
    if (z * TW > 18) {
      // kerbs
      for (const side of [-1, 1]) {
        ctx.lineWidth = TW * 0.12; ctx.lineCap = 'butt';
        let run = [];
        const flush = () => {
          if (run.length < 2) { run = []; return; }
          ctx.beginPath();
          run.forEach((p, k) => (k ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
          ctx.strokeStyle = '#f4f4f4'; ctx.setLineDash([]); ctx.stroke();
          ctx.strokeStyle = '#d32020'; ctx.setLineDash([TW * 0.22, TW * 0.22]); ctx.stroke(); ctx.setLineDash([]);
          run = [];
        };
        for (let i = 0; i <= P.n; i++) {
          const ii = i % P.n;
          if (P.kerb[ii]) {
            const a = P.pts[ii], b = P.pts[(ii + 1) % P.n], dx = bx(b) - bx(a), dy = by(b) - by(a), l = Math.hypot(dx, dy) || 1;
            run.push({ x: bx(a) + (-dy / l) * side * TW * 0.52, y: by(a) + (dx / l) * side * TW * 0.52 });
          } else flush();
        }
        flush();
        ctx.lineCap = 'round';
      }
      // grid boxes behind the line
      for (let g = 0; g < Math.ceil(((App.S && App.S.teams) || []).length || 11); g++) {
        const p = pointAt(P, 1 - 0.0016 - g * 0.0032), l = Math.hypot(p.tx * P.aspect, p.ty) || 1, nx = -p.ty / l, ny = (p.tx * P.aspect) / l;
        const ang = Math.atan2(p.ty * sc, p.tx * sc * P.aspect);
        for (const s of [-1, 1]) {
          const gx = bx(p) + nx * s * TW * 0.22, gy = by(p) + ny * s * TW * 0.22 + 0;
          ctx.save(); ctx.translate(gx, gy + (s > 0 ? 0 : 0)); ctx.rotate(ang);
          ctx.strokeStyle = 'rgba(255,255,255,.8)'; ctx.lineWidth = TW * 0.025;
          ctx.beginPath(); ctx.moveTo(-TW * 0.12, -TW * 0.12); ctx.lineTo(-TW * 0.18, -TW * 0.12); ctx.lineTo(-TW * 0.18, TW * 0.12); ctx.lineTo(-TW * 0.12, TW * 0.12); ctx.stroke();
          ctx.restore();
        }
      }
    }
    // chequered start/finish line
    const s0 = pointAt(P, 0), l0 = Math.hypot(s0.tx * P.aspect, s0.ty) || 1, nx0 = -s0.ty / l0, ny0 = (s0.tx * P.aspect) / l0;
    const ang0 = Math.atan2(s0.ty * sc, s0.tx * sc * P.aspect);
    ctx.save(); ctx.translate(bx(s0), by(s0)); ctx.rotate(ang0);
    const sq = TW / 8;
    for (let r = 0; r < 2; r++) for (let k = 0; k < 8; k++) { ctx.fillStyle = (r + k) % 2 ? '#111' : '#fff'; ctx.fillRect(r * sq - sq, -TW / 2 + k * sq, sq, sq); }
    ctx.restore();
    void nx0; void ny0;
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const nightK = opts.mini ? 0 : nightLevel(ti, opts);
  if (nightK > 0) drawNight(ctx, dpr, W, H, z, cx, cy, P, bx, by, TW, nightK, nightKind(ti) === 'dusk');
  // cars
  items.sort((a, b) => (mine.has(a.c.id) ? 1 : 0) - (mine.has(b.c.id) ? 1 : 0));
  const Lpx = TW * 0.62 * z, big = !opts.mini && Lpx >= 12;
  const labels = [];
  // action effects (overtakes, lock-ups, contact...) last ~2.5 real seconds at any speed
  const fxT = opts.t ?? 0, fxDur = 2.6 * Sim.SIM_RATE * (Sim.SPEED_MULT[opts.speed || 1] || 1);
  const fxOn = (opts.fx || []).filter((f) => f.t <= fxT + 0.05 && fxT - f.t < fxDur);
  const spinning = new Map(fxOn.filter((f) => f.k === 'spin').map((f) => [f.id, (fxT - f.t) / fxDur]));
  const where = new Map(items.map((it) => [it.c.id, it]));
  if (!opts.mini && !opts.quali && big) {                       // close fights: a line to the car ahead
    for (const it of items) {
      const c = it.c, gap = parseFloat(String(c.int || '').replace('+', ''));
      if (c.st !== 'run' || !(gap < 0.7) || it.inPit) continue;
      const ah = items.find((o) => o.c.pos === c.pos - 1 && o.c.st === 'run' && !o.inPit);
      if (!ah) continue;
      const x1 = SX(it.x), y1 = SY(it.y), x2 = SX(ah.x), y2 = SY(ah.y);
      if (Math.hypot(x2 - x1, y2 - y1) > Lpx * 4) continue;
      ctx.strokeStyle = c.drs && inDrs(ti, it.fr) ? 'rgba(60,255,120,.55)' : 'rgba(255,170,40,.45)'; ctx.lineWidth = Math.max(1.5, Lpx * 0.06); ctx.setLineDash([Lpx * 0.15, Lpx * 0.12]);
      ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke(); ctx.setLineDash([]);
    }
  }
  for (const it of items) {
    const { c } = it;
    const team = c.ti >= 0 ? App.S.teams[c.ti] : { color: '#ffcc00', owner: null }, me = mine.has(c.id), human = team.owner !== null;
    const x = SX(it.x), y = SY(it.y);
    if (spinning.has(c.id)) it.ang += Math.sin(Math.min(1, spinning.get(c.id) * 1.6) * Math.PI) * Math.PI * 1.1;
    if (x < -80 || y < -80 || x > W + 80 || y > H + 80) continue;
    ctx.globalAlpha = c.st === 'dnf' ? 0.4 : 1;
    if (it.safety) {
      if (big) { drawCarShape(ctx, x, y, it.ang, Lpx * 1.05, { body: '#e8e8e8', accent: '#111', accent2: Math.floor(performance.now() / 250) % 2 ? '#ffb000' : '#ff6a00' }, false); }
      else { ctx.beginPath(); ctx.arc(x, y, 5, 0, Math.PI * 2); ctx.fillStyle = '#ffcc00'; ctx.fill(); }
      ctx.globalAlpha = 1;
      if (!opts.mini) labels.push({ c, x, y, me: false, team: { color: '#ffcc00' }, prio: 0, sc: true });
      continue;
    }
    if (big) drawCarShape(ctx, x, y, it.ang, Lpx, team, me, { night: nightK > 0.35, tyre: opts.quali ? c.tyre : c.tyre, drs: !opts.quali && (c.drs || (opts.x26 && c.st === 'run')) && inDrs(ti, it.fr), en: opts.x26 && !opts.quali && !opts.replay && c.en ? energyNow(c, opts.t, ti).state : null, dmg: c.damage, wet: (opts.wet || 0) > 0.25 });
    else {
      const r = opts.mini ? (me ? 3.6 : 2.6) : me ? 6.5 : human ? 5.5 : 4.5;
      ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fillStyle = team.color; ctx.fill();
      ctx.lineWidth = me ? 2 : 1; ctx.strokeStyle = me ? '#fff' : '#0b0d12'; ctx.stroke();
    }
    ctx.globalAlpha = 1;
    if (!opts.mini && (big || human || c.pos <= 3)) labels.push({ c, x, y, me, team, prio: me ? 0 : interactive && Cam.mode !== 'fit' && c.id === Cam.target ? 1 : human ? 2 : c.pos <= 3 ? 3 : 4, inPit: it.inPit, dnf: c.st === 'dnf' });
  }
  if (!opts.mini && fxOn.length) drawFx(ctx, fxOn, where, SX, SY, Lpx, big, fxT, fxDur);
  if (!opts.mini && big && !opts.quali) for (const it of items) if ((it.c.drs || it.c.ot) && it.c.st === 'run' && inDrs(ti, it.fr)) {   // DRS / overtake mode tag, only in the zones
    const x = SX(it.x), y = SY(it.y); if (x < 0 || y < 0 || x > W || y > H) continue;
    const lab = it.c.ot ? '⚡ OVERTAKE' : 'DRS';
    ctx.font = `900 ${Math.max(9, Math.min(12, Lpx * 0.3))}px Montserrat, system-ui, sans-serif`;
    ctx.fillStyle = it.c.ot ? '#b05cff' : '#16c25a'; const w2 = ctx.measureText(lab).width + 6; ctx.fillRect(x - w2 / 2, y + Lpx * 0.42, w2, 13); ctx.fillStyle = '#fff'; ctx.fillText(lab, x - w2 / 2 + 3, y + Lpx * 0.42 + 10.5);
  }
  if (opts.mini && Cam.view && Cam.view.z > 1.05) {             // what the big view is showing
    const v = Cam.view, k = sc / v.sc;
    const w = (v.W / v.z) * k, h = (v.H / v.z) * k;
    const ccx = ox + ((v.cx - v.ox) / (v.sc * v.aspect)) * sc * P.aspect, ccy = oy + ((v.cy - v.oy) / v.sc) * sc;
    ctx.strokeStyle = '#fff'; ctx.lineWidth = 1.2; ctx.strokeRect(ccx - w / 2, ccy - h / 2, w, h);
  }
  if (!opts.mini && opts.wet > 0.12) {                       // rain streaks over the track view
    const n = Math.round(60 + opts.wet * 160), tt = performance.now() / 1000;
    ctx.strokeStyle = `rgba(200,220,255,${0.18 + opts.wet * 0.25})`; ctx.lineWidth = 1;
    ctx.beginPath();
    for (let i = 0; i < n; i++) {
      const x = ((i * 97.13 + tt * 60) % (W + 40)) - 20, y = ((i * 53.71 + tt * (520 + (i % 5) * 60)) % (H + 40)) - 20;
      ctx.moveTo(x, y); ctx.lineTo(x - 4, y + 14);
    }
    ctx.stroke();
    ctx.fillStyle = `rgba(40,70,120,${opts.wet * 0.18})`; ctx.fillRect(0, 0, W, H);
  }
  labels.sort((a, b) => a.prio - b.prio || a.c.pos - b.c.pos);
  const taken = [];
  for (const l of labels) {
    const { c, x, y, me, team } = l;
    const txt = c.code + (l.inPit ? ' PIT' : '') + (opts.quali && c.leg === 'fly' ? ' ⏱' : '');
    ctx.font = `800 ${big ? 12 : 11}px Montserrat, system-ui, sans-serif`;
    const tw2 = ctx.measureText(txt).width;
    const lx = big ? x - tw2 / 2 : x + 9, ly = big ? y - Lpx * 0.5 - 10 : y - 7;
    const r = { x0: lx - 5, y0: ly - 11, x1: lx + tw2 + 5, y1: ly + 4 };
    if (l.prio > 0 && taken.some((q) => r.x0 < q.x1 && r.x1 > q.x0 && r.y0 < q.y1 && r.y1 > q.y0)) continue;
    taken.push(r);
    ctx.globalAlpha = l.dnf ? 0.5 : 1;
    if (big) {
      ctx.fillStyle = me ? '#fff' : team.color; ctx.fillRect(r.x0, r.y0, r.x1 - r.x0, 15);
      ctx.fillStyle = me ? '#e10600' : lum(team.color) > 0.6 ? '#111' : '#fff';
    } else ctx.fillStyle = me ? '#fff' : 'rgba(255,255,255,.88)';
    ctx.fillText(txt, lx, ly);
    ctx.globalAlpha = 1;
  }
}

function bindMapInput(cv) {
  cv.addEventListener('contextlost', () => { if (!Soft.on) setTimeout(() => softMap(cv), 0); });
  if (cv.__bound) return;
  cv.__bound = true;
  const pts = new Map();
  let pinch = null;
  cv.addEventListener('wheel', (e) => { e.preventDefault(); const r = cv.getBoundingClientRect(); camZoomBy(Math.exp(-e.deltaY * 0.0018), e.clientX - r.left, e.clientY - r.top); }, { passive: false });
  cv.addEventListener('pointerdown', (e) => { cv.setPointerCapture(e.pointerId); pts.set(e.pointerId, { x: e.clientX, y: e.clientY }); });
  cv.addEventListener('pointermove', (e) => {
    if (!pts.has(e.pointerId)) return;
    const prev = pts.get(e.pointerId), cur = { x: e.clientX, y: e.clientY };
    pts.set(e.pointerId, cur);
    if (pts.size === 2) {
      const [a, b] = [...pts.values()], d = Math.hypot(a.x - b.x, a.y - b.y), r = cv.getBoundingClientRect();
      if (pinch) camZoomBy(d / pinch, (a.x + b.x) / 2 - r.left, (a.y + b.y) / 2 - r.top);
      pinch = d;
    } else if (Cam.zoom > 1.01) {
      if (Cam.mode !== 'free') Cam.mode = 'free';
      Cam.cx -= (cur.x - prev.x) / Cam.zoom; Cam.cy -= (cur.y - prev.y) / Cam.zoom;
    }
  });
  const up = (e) => { pts.delete(e.pointerId); if (pts.size < 2) pinch = null; };
  cv.addEventListener('pointerup', up); cv.addEventListener('pointercancel', up);
  cv.addEventListener('dblclick', () => camMode(Cam.mode === 'fit' ? 'tv' : 'fit'));
}

/* ===================== helpers for screens ===================== */
const S = () => App.S;
function seatsHere() { const s = S(); return s ? App.myIds.map((id) => s.players.find((p) => p.id === id)).filter(Boolean) : []; }
function myTeams() {
  const s = S();
  if (!s) return [];
  return seatsHere().filter((p) => p.team != null).map((p) => ({ ...s.teams[p.team], seat: p.id, pname: p.name, car: p.car }));
}
function myCars() {
  const v = liveView();
  if (!v) return [];
  const out = [];
  for (const t of myTeams()) for (const c of v.cars) if (c.ti === t.i && (t.car == null || t.car === c.di)) out.push({ ...c, seat: t.seat });
  return out;
}
const isHost = () => App.role === 'host';
const ownerName = (t) => { const s = S(); return (t.owners || []).map((id) => s.players.find((p) => p.id === id)).filter(Boolean).map((p) => p.name).join(' & ') || null; };
const driverOwner = (ti, di) => { const p = S().players.find((x) => x.team === ti && (x.car == null || x.car === di)); return p ? p.name : null; };
function tyreDot(c, size = 18) { const T = TYRES[c] || { color: '#8a8a94', name: 'Secret until the lights go out' }; if (!TYRES[c]) c = '?'; return `<span class="tyre" style="--tc:${T.color};width:${size}px;height:${size}px;font-size:${size * 0.55}px" title="${T.name}">${c}</span>`; }
const money = (m) => `$${(+m).toFixed(1)}M`;
const clock = (sec) => { sec = Math.max(0, sec); const m = Math.floor(sec / 60), s = Math.floor(sec % 60); return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`; };
function setHTML(el, html) { if (el && el.__h !== html) { el.innerHTML = html; el.__h = html; } }
const bar = (v, lo = 70, hi = 100, cls = '') => `<span class="mbar ${cls}"><i style="width:${Sim.clamp((v - lo) / (hi - lo), 0.04, 1) * 100}%"></i></span>`;
const lvlBar = (n, labels, cls) => `<span class="lvl ${cls}">${[0, 1, 2].map((k) => `<i class="${k <= n ? 'on' : ''}"></i>`).join('')}</span><b class="${cls}">${labels[n]}</b>`;
const lvl3 = (v) => (v < 0.34 ? 0 : v < 0.67 ? 1 : 2);

function topbar(center, right = '') {
  const s = S(), t = myTeams().find((x) => x.seat === App.seat) || myTeams()[0];
  return `<header class="tb">
    <div class="tb-l">${quitBtn()}${s.phase !== 'lobby' ? '<button class="ib" data-act="standings" title="Standings">🏆</button>' : ''}${soundBtn()}${s.code ? `<span class="room">ROOM <b>${esc(s.code)}</b></span>` : ''}</div>
    <div class="tb-c">${center ?? (t ? `<b class="tname">${esc(t.name).toUpperCase()}</b>` : '<b class="tname">BOX BOX</b>')}</div>
    <div class="tb-r">${right}${t ? `<div class="bal"><small>TEAM BALANCE</small><b>${money(t.money)}</b></div>` : ''}<div class="season"><b>Season</b><small>${s.phase === 'lobby' ? 'Setup' : `Round ${Math.min(s.round + 1, s.calendar.length)} / ${s.calendar.length}`}</small></div></div>
  </header>`;
}

/* ===================== screens ===================== */
function render() {
  const root = $('#app');
  if (App.err) { root.innerHTML = `<div class="center panel"><h2>Game over</h2><p>${esc(App.err)}</p><button class="btn red" onclick="location.href=location.pathname">Back to menu</button></div>`; return; }
  const s = S();
  if (!s) { if (App.built !== 'home') renderHome(); return; }
  const phase = s.phase;
  if (phase === 'race' || phase === 'quali') renderLive();
  else {
    App.built = phase;
    const views = { lobby: renderLobby, hq: renderHQ, prerace: renderPrerace, results: renderResults, final: renderFinal };
    setHTML(root, views[phase]());
    if (phase === 'prerace') requestAnimationFrame(() => { const cv = $('#premap'); if (cv) drawMap(cv, s.race.ti, null, { mini: true }); });
    if (phase === 'results') requestAnimationFrame(() => { drawChart(); startTitle(); startCeremony(); });
    if (phase === 'final' && App.reviewSeen !== (s.season || 1)) { App.reviewSeen = s.season || 1; setTimeout(openReview, 600); }
    if (phase === 'hq' && App.tab === 'dashboard') requestAnimationFrame(() => { const cv = $('#nextmap'); if (cv) drawMap(cv, s.calendar[s.round], null, { mini: true }); });
  }
  renderModal();
}

// ---- moving saves to another device: no accounts. The two devices talk directly for a moment (PeerJS), or use a backup file.
// Nothing is ever overwritten: an incoming career goes into an empty slot, or replaces only an older copy of the same career.
const SYNC_PREFIX = PREFIX + 'sync-';
function allSaves() {
  const slots = {};
  SLOTS.forEach((n) => { const j = store.get(slotKey(n)); if (j) slots[n] = j; });
  return { boxbox: 1, slots, hof: store.get('boxbox.hof') || '[]', name: store.get('boxbox.name') || '' };
}
function mergeSaves(p) {
  if (!p || p.boxbox !== 1 || typeof p.slots !== 'object') throw new Error('That is not a Box Box save file.');
  const parse = (j) => { try { return JSON.parse(j); } catch (e) { return null; } };
  const r = { added: 0, updated: 0, same: 0, full: 0 };
  for (const j of Object.values(p.slots)) {
    if (typeof j !== 'string') continue;
    const g = parse(j);
    if (!g || !Array.isArray(g.teams) || !Array.isArray(g.calendar)) continue;
    const local = SLOTS.map((n) => { const lj = store.get(slotKey(n)); return { n, j: lj, cid: lj ? (parse(lj) || {}).cid : null, at: lj ? (parse(lj) || {}).savedAt || 0 : 0 }; });
    if (local.some((x) => x.j === j)) { r.same++; continue; }
    const twin = g.cid ? local.find((x) => x.cid === g.cid) : null;
    if (twin) {
      if ((g.savedAt || 0) > twin.at) { if (store.set(slotKey(twin.n), j)) r.updated++; else r.full++; } else r.same++;
      continue;
    }
    const empty = local.find((x) => !x.j);
    if (!empty) { r.full++; continue; }
    if (store.set(slotKey(empty.n), j)) r.added++; else r.full++;
  }
  try {                                            // hall of fame: keep everything from both devices
    const mine = JSON.parse(store.get('boxbox.hof') || '[]'), theirs = JSON.parse(p.hof || '[]'), seen = new Set(mine.map((x) => JSON.stringify(x)));
    const all = [...mine, ...theirs.filter((x) => !seen.has(JSON.stringify(x)))].sort((a, b) => (b.at || 0) - (a.at || 0)).slice(0, 60);
    store.set('boxbox.hof', JSON.stringify(all));
  } catch (e) { /* ignore */ }
  if (!store.get('boxbox.name') && p.name) store.set('boxbox.name', p.name);
  return r;
}
function mergeText(r) {
  const parts = [];
  if (r.added) parts.push(`${r.added} career${r.added > 1 ? 's' : ''} added`);
  if (r.updated) parts.push(`${r.updated} brought up to date`);
  if (r.same) parts.push(`${r.same} already here`);
  if (r.full) parts.push(`${r.full} didn't fit: delete a slot and try again`);
  return parts.length ? parts.join(' · ') : 'No saves to move.';
}
function syncStop() { try { if (App.syncPeer) App.syncPeer.destroy(); } catch (e) { /* ignore */ } App.syncPeer = null; App.sync = null; }
function syncCode() { const a = 'ABCDEFGHJKMNPQRSTUVWXYZ'; return Array.from({ length: 6 }, () => a[Math.floor(Math.random() * a.length)]).join(''); }
function syncSend() {
  if (typeof Peer === 'undefined') return toast('Could not load the online library. Use the backup file instead.');
  syncStop();
  const code = syncCode();
  App.sync = { mode: 'send', code, st: 'Getting ready…' };
  renderHome();
  iceReady.then(() => {
    if (!App.sync || App.sync.code !== code) return;
    const peer = new Peer(SYNC_PREFIX + code, peerOpts());
    App.syncPeer = peer;
    peer.on('open', () => { if (App.sync && App.sync.code === code) { App.sync.st = 'Waiting for your other device…'; renderHome(); } });
    peer.on('error', (e) => { if (App.sync && App.sync.code === code) { App.sync.st = `Something went wrong (${e.type}). Press DONE and try again.`; renderHome(); } });
    peer.on('connection', (conn) => {
      conn.on('open', () => {
        const data = JSON.stringify(allSaves()), CH = 5000, n = Math.ceil(data.length / CH);   // small pieces: the JSON channel takes up to ~16 KB a message
        conn.send({ k: 'meta', n });
        for (let i = 0; i < n; i++) conn.send({ k: 'part', i, d: data.slice(i * CH, (i + 1) * CH) });
        conn.send({ k: 'done' });
        if (App.sync && App.sync.code === code) { App.sync.st = 'Sending…'; renderHome(); }
      });
      conn.on('data', (m) => { if (m && m.k === 'got' && App.sync && App.sync.code === code) { App.sync.st = `✓ Done. Your other device says: ${m.txt}`; App.sync.ok = true; renderHome(); } });
    });
  });
}
function syncGet(raw) {
  const code = String(raw || '').toUpperCase().replace(/[^A-Z]/g, '');
  if (code.length !== 6) return toast('Type the 6-letter code from your other device.');
  if (typeof Peer === 'undefined') return toast('Could not load the online library. Use the backup file instead.');
  syncStop();
  App.sync = { mode: 'get', code, st: 'Connecting…' };
  renderHome();
  iceReady.then(() => {
    if (!App.sync || App.sync.code !== code) return;
    const peer = new Peer(peerOpts());
    App.syncPeer = peer;
    const parts = [];
    let n = 0;
    const fail = (msg) => { if (App.sync && App.sync.code === code && !App.sync.ok) { App.sync.st = msg; renderHome(); } };
    const timer = setTimeout(() => fail("Couldn't reach your other device. Check the code, and keep Box Box open on that screen."), 25000);
    peer.on('error', (e) => { clearTimeout(timer); fail(e.type === 'peer-unavailable' ? 'No device found with that code. Check it and make sure the other screen is still open.' : `Something went wrong (${e.type}). Try again.`); });
    peer.on('open', () => {
      const conn = peer.connect(SYNC_PREFIX + code, { reliable: true, serialization: 'json' });
      conn.on('data', (m) => {
        if (!m || !App.sync || App.sync.code !== code) return;
        if (m.k === 'meta') { n = m.n; parts.length = 0; }
        else if (m.k === 'part') { parts[m.i] = m.d; App.sync.st = `Receiving… ${Math.round(parts.filter(Boolean).length / Math.max(1, n) * 100)}%`; renderHome(); }
        else if (m.k === 'done') {
          clearTimeout(timer);
          let txt;
          try { txt = mergeText(mergeSaves(JSON.parse(parts.join('')))); } catch (e) { txt = 'The saves arrived damaged. Try again.'; }
          App.sync.st = `✓ ${txt}`; App.sync.ok = true;
          try { conn.send({ k: 'got', txt }); } catch (e) { /* ignore */ }
          renderHome();
        }
      });
    });
  });
}
function syncDownload() {
  const blob = new Blob([JSON.stringify(allSaves())], { type: 'application/json' }), a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `boxbox-saves-${new Date().toISOString().slice(0, 10)}.json`;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}
function syncLoadFile(file) {
  if (!file) return;
  const rd = new FileReader();
  rd.onload = () => { try { toast(`📂 ${mergeText(mergeSaves(JSON.parse(rd.result)))}`); } catch (e) { toast(e.message && e.message.startsWith('That') ? e.message : 'That file is not a Box Box save.'); } renderHome(); };
  rd.readAsText(file);
}
function syncHTML() {
  const s = App.sync, link = `${location.origin}${location.pathname}?sync=`;
  if (!s) return `<div class="syncbox"><b>📲 PLAY ON ANOTHER DEVICE</b><small>Copy your careers to your phone or another computer. No account needed. Nothing gets overwritten.</small>
    <div class="syncrow"><button class="btn red sm" id="bSyncSend">SEND MY SAVES TO ANOTHER DEVICE</button></div>
    <div class="syncrow"><input id="syncCode" maxlength="6" placeholder="6-LETTER CODE"><button class="btn green sm" id="bSyncGet">GET SAVES</button></div>
    <div class="syncrow"><button class="btn dark sm" id="bSyncDown">⬇ BACKUP FILE</button><label class="btn dark sm">⬆ LOAD BACKUP<input type="file" id="syncFile" accept=".json,application/json" hidden></label></div></div>`;
  return `<div class="syncbox on"><b>📲 ${s.mode === 'send' ? 'SENDING YOUR SAVES' : 'GETTING SAVES'}</b>
    ${s.mode === 'send' ? `<div class="synccode">${esc(s.code)}</div><small>On your other device open Box Box, type this code next to GET SAVES. Or open this link there:</small><div class="syncrow"><input readonly value="${esc(link + s.code)}" id="syncLink"><button class="btn dark sm" id="bSyncCopy">${navigator.share ? 'SHARE' : 'COPY'}</button></div>` : ''}
    <div class="syncst ${s.ok ? 'ok' : ''}">${esc(s.st)}</div><div class="syncrow"><button class="btn ${s.ok ? 'green' : 'dark'} sm" id="bSyncDone">DONE</button></div></div>`;
}
function syncWire() {
  const on = (id, f) => { const el = document.getElementById(id); if (el) el.onclick = f; };
  on('bSyncSend', syncSend);
  on('bSyncGet', () => syncGet(($('#syncCode') || {}).value));
  on('bSyncDown', syncDownload);
  on('bSyncDone', () => { syncStop(); renderHome(); });
  on('bSyncCopy', () => { const v = ($('#syncLink') || {}).value; if (navigator.share) navigator.share({ title: 'Box Box saves', url: v }).catch(() => {}); else if (navigator.clipboard) navigator.clipboard.writeText(v).then(() => toast('Link copied.')).catch(() => {}); });
  const f = $('#syncFile'); if (f) f.onchange = () => syncLoadFile(f.files && f.files[0]);
  const c = $('#syncCode'); if (c) c.onkeydown = (e) => { if (e.key === 'Enter') syncGet(c.value); };
}

// phones: full screen and turn sideways for the whole pit wall. Android can lock it sideways; iPhones can't, so they get a tip.
const SIDEWAYS_TIP = '📱 Turn your phone sideways for the full pit wall: timing, map and controls side by side.';
async function goLandscape() {
  const el = document.documentElement;
  if (document.fullscreenElement) {
    try { if (screen.orientation && screen.orientation.unlock) screen.orientation.unlock(); } catch (e) { /* ignore */ }
    try { await document.exitFullscreen(); } catch (e) { /* ignore */ }
    return;
  }
  if (!el.requestFullscreen) return toast(SIDEWAYS_TIP);
  try { await el.requestFullscreen({ navigationUI: 'hide' }); } catch (e) { return toast(SIDEWAYS_TIP); }
  try { if (screen.orientation && screen.orientation.lock) await screen.orientation.lock('landscape'); } catch (e) { toast(SIDEWAYS_TIP); }
}
function sidewaysHint() {
  if (App.sidewaysHinted || !window.matchMedia || !matchMedia('(orientation: portrait) and (max-width: 600px)').matches) return;
  App.sidewaysHinted = true;
  setTimeout(() => toast('📱 Tip: turn your phone sideways (or tap ⛶ on the map) for the full pit wall.'), 1500);
}

function renderHome() {
  App.built = 'home';
  const q = new URLSearchParams(location.search), code = q.get('join') || '';
  const slots = SLOTS.map((n) => { const g = readSlot(n); return { n, g: g && Array.isArray(g.teams) && Array.isArray(g.calendar) && Array.isArray(g.players) ? g : null, bad: !!g && !(Array.isArray(g.teams) && Array.isArray(g.calendar)) }; });
  const firstEmpty = (slots.find((x) => !x.g) || slots[0]).n;
  if (!App.newSlot) App.newSlot = firstEmpty;
  const slotInfo = (g) => `${g.solo ? 'SOLO COPY · ' : ''}S${g.season || 1} · ROUND ${Math.min(g.round + 1, g.calendar.length)}/${g.calendar.length} · ${g.players.filter((p) => p.team != null).map((p) => `${p.name} (${g.teams[p.team].short})`).join(', ')}`;
  const demo = { body: '#dc0000', accent: '#ffffff', accent2: '#ffd700', color: '#E8002D' };
  $('#app').innerHTML = `
  <div class="home">
    <div class="logo"><span class="chq"></span><div><h1>BOX BOX</h1><span class="sub">F1 TEAM MANAGER · PARTY MODE</span></div></div>
    <label class="namebox">YOUR NAME<input id="nm" maxlength="16" placeholder="e.g. Chetan" value="${esc(store.get('boxbox.name') || '')}"></label>
    <div class="regs">${[['classic', 'CLASSIC', 'DRS within 1s · the cars you know'], ['2026', '2026 REGS', 'No DRS · active aero · overtake mode · battery management · new power units']].map(([k, l, d]) => `<button class="regb ${(store.get('boxbox.regs') || 'classic') === k ? 'on' : ''}" data-regs="${k}"><b>${l}</b><small>${d}</small></button>`).join('')}</div>
    <div class="tiles">
      <button class="tile big" id="bHost"><b>${code ? 'HOST NEW GAME' : 'HOST ONLINE'}</b><canvas id="homecar"></canvas><small>Create a room and send your friends the code</small></button>
      <div class="tile join">${code ? `<b>JOIN ROOM</b><span class="code">${esc(code)}</span><button class="btn green" id="bJoinLink">JOIN GAME</button>` : `<b>JOIN</b><input id="jc" maxlength="4" placeholder="CODE"><button class="btn red" id="bJoin">JOIN</button>`}</div>
      <button class="tile" id="bLocal"><b>PASS &amp; PLAY</b><span class="ico">👥</span><small>Everyone on one device</small></button>
      <div class="tile slots"><b>CAREER SLOTS</b><div class="slotlist">
        ${slots.map(({ n, g }) => `<div class="slot ${App.newSlot === n ? 'sel' : ''}"><span class="sn">${n}</span>${g ? `<div class="si"><small>${esc((() => { try { return slotInfo(g); } catch (e) { return 'Saved career'; } })())}</small></div><button class="btn green sm" data-resume="${n}">RESUME</button><button class="btn dark sm" data-delslot="${n}">${App.confirmDel === n ? 'SURE?' : '✕'}</button>` : `<div class="si"><small>EMPTY</small></div><button class="btn dark sm" data-newslot="${n}">${App.newSlot === n ? 'NEW GAME SAVES HERE' : 'USE FOR NEW GAME'}</button>`}</div>`).join('')}
        </div><small>A new game saves into the highlighted slot. Resume picks a save back up and hosts it. Saves use ${(storageUsed() / 1048576).toFixed(1)} MB of about 5 MB this browser allows.</small>${syncHTML()}</div>
    </div>
    <p class="disc">Unofficial fan game. Not affiliated with Formula 1, the FIA or any team.</p>
  </div>`;
  requestAnimationFrame(() => { const c = $('#homecar'); if (!c) return; const d = window.devicePixelRatio || 1; c.width = c.clientWidth * d; c.height = c.clientHeight * d; const x = c.getContext('2d'); x.scale(d, d); drawCarShape(x, c.clientWidth / 2, c.clientHeight / 2, 0, Math.min(c.clientWidth * 0.8, 340), demo, false); });
  const name = () => { const n = $('#nm').value.trim().slice(0, 16); if (!n) { toast('Type your name first.'); $('#nm').focus(); return null; } store.set('boxbox.name', n); return n; };
  if ($('#bJoin')) { $('#bJoin').onclick = () => { const n = name(); if (n) joinGame($('#jc').value, n); }; $('#jc').onkeydown = (e) => { if (e.key === 'Enter') $('#bJoin').click(); }; }
  if ($('#bJoinLink')) $('#bJoinLink').onclick = () => { const n = name(); if (n) joinGame(code, n); };
  $('#bHost').onclick = () => { const n = name(); if (n) { App.slot = App.newSlot; hostOnline(n); } };
  $('#bLocal').onclick = () => { const n = name(); if (n) { App.slot = App.newSlot; hostOffline(n); } };
  document.querySelectorAll('[data-resume]').forEach((b) => { b.onclick = () => { const n = name(); if (!n) return; const k = +b.dataset.resume, g = readSlot(k); if (!g) return; App.slot = k; hostOnline(n, resumeState(g)); }; });
  document.querySelectorAll('[data-regs]').forEach((b) => { b.onclick = () => { store.set('boxbox.regs', b.dataset.regs); renderHome(); }; });
  syncWire();
  if (q.get('sync') && !App.syncAuto) { App.syncAuto = true; setTimeout(() => syncGet(q.get('sync')), 50); }
  document.querySelectorAll('[data-newslot]').forEach((b) => { b.onclick = () => { App.newSlot = +b.dataset.newslot; renderHome(); }; });
  document.querySelectorAll('[data-delslot]').forEach((b) => { b.onclick = () => { const k = +b.dataset.delslot; if (App.confirmDel === k) { try { localStorage.removeItem(slotKey(k)); } catch (e) { /* ignore */ } App.confirmDel = null; App.newSlot = k; } else App.confirmDel = k; renderHome(); }; });
}

function quitBtn() {
  if (App.role === 'host' && S() && S().phase !== 'lobby') return '<button class="ib wide" data-act="menu" title="Save and go back to the main menu">💾 SAVE &amp; QUIT</button>';
  return `<button class="ib" data-act="menu" title="${App.role === 'host' ? 'Main menu' : 'Leave the game'}">⌂</button>`;
}
function seatTabs(label = 'Acting as') {
  const mine = seatsHere();
  if (mine.length < 2) return '';
  return `<div class="seats"><span>${label}</span>${mine.map((p) => `<button class="chip ${p.id === App.seat ? 'on' : ''}" data-seat="${p.id}" data-seattab="1">${esc(p.name)}</button>`).join('')}</div>`;
}

function renderLobby() {
  const s = S(), me = s.players.find((p) => p.id === App.seat);
  const link = `${location.origin}${location.pathname}?join=${s.code}`;
  const myTeam = me && me.team != null ? s.teams[me.team] : null;
  const mate = myTeam && s.players.find((x) => x.team === myTeam.i && x.id !== me.id);
  const chip = (set, v, label, on) => `<button class="chip ${on ? 'on' : ''}" data-set="${set}" data-v="${v}">${label}</button>`;
  return `
  ${topbar('<b class="tname">TEAM SELECT</b>', s.code ? `<button class="btn dark sm" data-copy="${esc(link)}">COPY INVITE LINK</button>` : '')}
  <div class="page lobby">
    <section class="panel">
      <h3>PLAYERS</h3>
      <ul class="players">${s.players.map((p) => { const t = p.team != null ? s.teams[p.team] : null; const drv = t && p.car != null ? t.drivers[p.car].code : null; return `<li><span class="sw" style="background:${t ? t.color : '#555'}"></span><b>${esc(p.name)}</b>${p.online || p.local ? '' : ' <small class="off">offline</small>'}<span class="r">${t ? `${esc(t.name)}${drv ? ` · ${drv}` : ''}` : p.spec ? '<i>👁 spectator</i>' : '<i>picking…</i>'}</span></li>`; }).join('')}</ul>
      ${isHost() ? `<div class="addlocal"><input id="lname" maxlength="16" placeholder="Add a player on this device"><button class="btn dark sm" data-act="addlocal">ADD</button></div>` : ''}
      ${s.code ? `<p class="hint">Friends open the link or type <b>${esc(s.code)}</b> on the menu. Keep this tab open: the races run here.</p>` : ''}
      <h3>SEASON</h3>
      ${isHost() ? `
        <div class="setting"><span>MODE</span>${chip('mode', 'versus', '⚔️ VERSUS', s.settings.mode === 'versus')}${chip('mode', 'coop', '🤝 CO-OP VS AI', s.settings.mode === 'coop')}</div>
        <div class="setting"><span>RULES</span>${chip('regs', 'classic', 'CLASSIC (DRS)', s.settings.regs !== '2026')}${chip('regs', '2026', '⚡ 2026 REGS', s.settings.regs === '2026')}</div>
        <div class="setting"><span>CALENDAR</span><button class="chip ${!s.settings.cal ? 'on' : ''}" data-cal="random">🎲 RANDOM SEASON</button><button class="chip ${s.settings.cal ? 'on' : ''}" data-cal="custom">📍 PICK YOUR TRACKS</button></div>
        ${s.settings.cal ? calPicker(s.settings.cal) : `<div class="setting"><span>RACES</span>${[3, 6, 10, 16, 26].map((n) => chip('races', n, n === 26 ? 'FULL 26' : n, s.settings.races === n)).join('')}</div>`}
        <div class="setting"><span>RACE DISTANCE <small>(SHARE OF EACH TRACK'S REAL LAP COUNT: MONACO ${Sim.raceLaps(TRACKS.find((x) => x.gp === 'Monaco GP'), s.settings.dist || 45)} LAPS, SPA ${Sim.raceLaps(TRACKS.find((x) => x.gp === 'Belgian GP'), s.settings.dist || 45)})</small></span>${Sim.DISTANCES.map((d) => chip('dist', d, `${d}%`, (s.settings.dist || 45) === d)).join('')}</div>
        <div class="setting"><span>BUDGETS</span>${chip('catchup', '1', 'CATCH-UP (SLOWER TEAMS GET MORE)', s.settings.catchup !== false)}${chip('catchup', '0', 'SAME FOR EVERYONE', s.settings.catchup === false)}</div>
        <div class="setting"><span>PLAYER CARS</span>${chip('equal', '1', 'EQUAL (FAIR)', s.settings.equal)}${chip('equal', '0', 'REAL TEAM STRENGTH', !s.settings.equal)}</div>
        <button class="btn green full big" data-act="start" ${s.players.some((p) => p.team != null) && !(s.settings.cal && !s.settings.cal.length) ? '' : 'disabled'}>${s.settings.cal && s.settings.cal.length === 1 ? 'START SINGLE RACE' : 'START SEASON'}</button>`
: `<p class="hint">${s.settings.regs === '2026' ? '⚡ 2026 regs · ' : ''}${s.settings.mode === 'coop' ? '🤝 Co-op vs AI' : '⚔️ Versus'} · ${s.settings.cal ? `${s.settings.cal.length} picked track${s.settings.cal.length === 1 ? "" : "s"}` : `${s.settings.races} races`} · ${s.settings.dist || 45}% distance · ${s.settings.equal ? 'equal cars' : 'real team strength'}<br>Waiting for the host to start…</p>`}
    </section>
    <section class="panel">
      ${seatTabs('PICKING FOR')}
      <h3>${myTeam ? 'YOUR TEAM' : "PICK A TEAM · OR JOIN A FRIEND'S"}</h3>
      ${me ? `<button class="btn ${me.spec ? 'green' : 'dark'} sm specbtn" data-act="spectate" data-seat="${me.id}">${me.spec ? '👁 SPECTATING · TAP TO STOP' : '👁 JUST WATCH (SPECTATOR)'}</button>${me.spec ? '<p class="hint">You\'ll see every session live, the whole timing tower, battles, replays and standings, and you can still vote for Driver of the Day and predict the podium.</p>' : ''}` : ''}
      ${myTeam ? `<div class="drivepick">${mate ? `Sharing with <b>${esc(mate.name)}</b>. You drive: ${myTeam.drivers.map((d, di) => `<button class="chip ${me.car === di ? 'on' : ''}" data-pick="${myTeam.i}" data-car="${di}">${esc(d.name)}</button>`).join('')}` : 'You run both cars. A friend can join to drive one.'}<button class="btn dark sm" data-act="unpick">LEAVE TEAM</button></div>` : ''}
      ${myTeamBuilder(s)}
      <div class="teams">${s.teams.map((t) => {
        const own = me && t.owners.includes(me.id), full = t.owners.length >= 2 && !own, shared = t.owners.length === 1 && !own;
        return `<button class="team ${own ? 'own' : ''} ${full ? 'taken' : ''}" data-pick="${t.i}" ${full ? 'disabled' : ''} style="--c:${t.color}">
          <span class="tn">${esc(t.name)}</span><img class="tcar" src="${carImg(t.i)}" alt="">
          <span class="td">${t.drivers.map((d) => `${esc(d.name)} <b>${Sim.ovrOf(d)}</b>`).join(' · ')}</span>
          <span class="ts"><span>AERO ${bar(t.aero, 75)}</span><span>POWER ${bar(t.power, 75)}</span></span>${s.settings.regs === '2026' ? `<span class="pu">⚡ ${esc(Sim.PU_OF[t.short] || '')} POWER UNIT ${(() => { const d = (Sim.PU26[Sim.PU_OF[t.short]] || {}).power || 0; return d > 0 ? `<b class="good">+${d} POWER</b>` : d < 0 ? `<b class="bad">${d} POWER</b>` : ''; })()}</span>` : ''}
          ${t.owners.length ? `<span class="owner">${own ? 'YOU' : esc(ownerName(t))}</span>` : ''}${shared ? '<span class="join">+ JOIN AS TEAMMATE</span>' : ''}
        </button>`;
      }).join('')}</div>
    </section>
  </div>`;
}

/* ---------- season launch event: every player team unveils its new car ---------- */
function launchHTML(s) {
  const teams = s.teams.filter((t) => t.owner);
  return `<div class="launch"><div class="lbox"><small>BOX BOX PRESENTS</small><h1>🚀 SEASON ${s.season} CAR LAUNCH</h1>
    <div class="lgrid">${teams.map((t, i) => `<div class="lcar" style="--c:${t.color};animation-delay:${(0.4 + i * 0.6).toFixed(1)}s"><img src="${carImg(t.i)}" alt=""><b>${esc(t.name)}</b><small>${t.drivers.map((d) => esc(d.name)).join(' · ')}</small><span>AERO ${t.aero} · POWER ${t.power}</span></div>`).join('')}</div>
    <button class="btn green big" data-launchclose="1">LET'S GO RACING</button></div></div>`;
}

/* ---------- custom calendar (lobby): one race, a handful, or your own season ---------- */
function calPicker(cal) {
  const tracks = TRACKS.map((t, i) => ({ t, i })).filter(({ t }) => !t.retired).sort((a, b) => (a.t.ord || a.i) - (b.t.ord || b.i));
  return `<div class="calpick"><div class="calbar"><b>${cal.length ? `${cal.length} RACE${cal.length > 1 ? 'S' : ''}` : 'TAP TRACKS TO ADD THEM'}</b>
      <button class="chip" data-caldo="sort">REAL F1 ORDER</button><button class="chip" data-caldo="shuffle">SHUFFLE</button><button class="chip" data-caldo="all">ALL</button><button class="chip" data-caldo="clear">CLEAR</button></div>
    <div class="calgrid">${tracks.map(({ t, i }) => { const k = cal.indexOf(i); return `<button class="calt ${k >= 0 ? 'on' : ''}" data-caltog="${i}">${k >= 0 ? `<em>${k + 1}</em>` : ''}<b>${esc(t.gp.replace(' GP', ''))}</b><small>${esc(t.name)}${Sim.SPRINT_GPS && Sim.SPRINT_GPS.includes(t.gp) ? ' · SPRINT' : ''}</small></button>`; }).join('')}</div>
    <p class="hint">Races run in the order you tap them (numbers). Pick one track for a single race.</p></div>`;
}

/* ---------- MY TEAM builder (lobby) ---------- */
function myTeamBuilder(s) {
  if (!App.mk) return `<button class="btn dark full mkopen" data-act="mkopen">🆕 CREATE YOUR OWN TEAM (MY TEAM)</button>`;
  const m = App.mk, pool = Sim.allDriverPool(s).sort((a, b) => Sim.ovrOf(b.d) - Sim.ovrOf(a.d));
  const opt = (sel) => pool.map(({ d }) => `<option value="${d.code}" ${sel === d.code ? 'selected' : ''}>${esc(d.name)} · ${Sim.ovrOf(d)} OVR${d.pot ? ` (POT ${d.pot})` : ''} · ${d.tier === 'F2' ? 'F2' : d.tier === 'F3' ? 'F3' : 'FREE AGENT'} · age ${d.age ?? '?'} · $${Sim.baseSalary(d)}M</option>`).join('');
  return `<div class="mkteam panel">
    <h4>🆕 MY TEAM <small>NEW ENTRY · 86 OVR MIDFIELD CAR</small></h4>
    <div class="mkrow"><input id="mkname" maxlength="24" placeholder="Team name" value="${esc(m.name || '')}"><input id="mkshort" maxlength="3" placeholder="ABC" value="${esc(m.short || '')}" style="width:70px;text-transform:uppercase">
      <label>Body <input type="color" id="mkcol" value="${m.color || '#1e90ff'}"></label><label>Accent <input type="color" id="mkacc" value="${m.accent || '#ffd400'}"></label></div>
    <div class="mkrow"><label>DRIVER 1 <select id="mkd1">${opt(m.d1)}</select></label></div>
    <div class="mkrow"><label>DRIVER 2 <select id="mkd2">${opt(m.d2 || (pool[1] && pool[1].d.code))}</select></label></div>
    <div class="mkrow"><span>No.1 DRIVER</span><button class="chip ${(m.no1 ?? 0) === 0 ? 'on' : ''}" data-act="mkno1" data-v="0">DRIVER 1</button><button class="chip ${m.no1 === 1 ? 'on' : ''}" data-act="mkno1" data-v="1">DRIVER 2</button></div>
    <p class="hint">Only unsigned drivers: free agents plus F2 and F3 rookies (POT = how good they can become). 2-year contracts.</p>
    <h4>ENGINE</h4><div class="engines">${Object.entries(Sim.ENGINES).map(([k, e]) => `<button class="eng ${(m.engine || 'Mercedes') === k ? 'on' : ''}" data-act="mkeng" data-v="${k}"><b>${k === 'Own' ? '🔧 BUILD YOUR OWN' : esc(k)}</b><span>POWER ${e.power >= 0 ? '+' : ''}${e.power} · REL ${e.rel >= 0 ? '+' : ''}${e.rel} · ${e.fee ? `$${e.fee}M fee` : 'no fee'}</span><small>${esc(e.desc)}</small></button>`).join('')}</div>
    <div class="mkrow"><button class="btn green" data-act="mkgo">CREATE TEAM</button><button class="btn dark" data-act="mkclose">CANCEL</button></div>
  </div>`;
}
const mkRead = () => { const g = (id) => { const e = $(id); return e ? e.value : undefined; }; Object.assign(App.mk, { name: g('#mkname'), short: g('#mkshort'), color: g('#mkcol'), accent: g('#mkacc'), d1: g('#mkd1'), d2: g('#mkd2') }); };

/* ---------- switch team inside the career ---------- */
function swapAsksHTML() {
  const s = S(), my = new Set(App.myIds), who = (id) => s.players.find((p) => p.id === id);
  return (s.swapAsk || []).map((x) => {
    const a = who(x.from), b = who(x.to); if (!a || !b) return '';
    const A = s.teams[x.ft], B = s.teams[x.tt], forB = my.has(b.id), proxy = !forB && isHost() && !b.online && !b.local, sent = my.has(a.id);
    if (!forB && !proxy && !sent) return '';
    return `<div class="boardbar good"><span>🔁 TEAM SWAP: <b>${esc(a.name)}</b> takes ${esc(B.name)}, <b>${esc(b.name)}</b> takes ${esc(A.name)}</span>
      <small>${forB ? `${esc(a.name)} wants to swap teams with you. Cars, drivers, money and points stay with the teams.` : proxy ? `${esc(b.name)} isn't in the room. You're the host, so you can answer for him: only do it if he said yes.` : `Waiting for ${esc(b.name)} to answer.`}</small>
      <div>${forB || proxy ? `<button class="btn green sm" data-swans="${x.id}" data-yes="1" data-seat="${forB ? b.id : App.myIds[0]}">ACCEPT THE SWAP</button> <button class="btn dark sm" data-swans="${x.id}" data-seat="${forB ? b.id : App.myIds[0]}">NO</button>` : `<button class="btn dark sm" data-swans="${x.id}" data-seat="${a.id}">CANCEL</button>`}</div></div>`;
  }).join('');
}
function switchHTML(seat) {
  const s = S(), me = s.players.find((p) => p.id === seat); if (!me) return '';
  const own = me.team != null ? s.teams[me.team] : null, open = App.swOpen || !own;
  if (!open) return `<section class="panel swt"><button class="btn dark" data-swopen="1">🔁 SWITCH TEAM</button></section>`;
  const list = s.teams.slice().sort((a, b) => b.aero + b.power - a.aero - a.power);
  return `<section class="panel swt"><h4>🔁 ${own ? 'SWITCH TEAM' : 'PICK A TEAM'}</h4>
    <p class="hint">Only you move. The car, drivers, money, points, upgrades and next-season fund stay with the team. A free team is yours straight away; a friend has to accept the swap.</p>
    <table class="cal"><thead><tr><th>TEAM</th><th>CAR</th><th>POINTS</th><th>DRIVERS</th><th>RUN BY</th><th></th></tr></thead><tbody>
    ${list.map((t) => { const boss = s.players.find((p) => p.team === t.i), mine = own && own.i === t.i, asked = boss && (s.swapAsk || []).some((x) => x.from === me.id && x.to === boss.id), key = `${seat}.${t.i}`, sure = App.swConf === key;
      return `<tr class="${mine ? 'next' : ''}"><td><i class="sw" style="background:${t.color}"></i>${esc(t.name)}</td><td>${((t.aero + t.power) / 2).toFixed(1)}</td><td>${t.points}</td><td>${t.drivers.map((d) => esc(d.code)).join(' · ')}</td><td>${boss ? esc(ownerName(t)) : `Free · ${money(t.money)}`}</td>
        <td>${mine ? '<b class="gold">YOU</b>' : asked ? 'ASKED' : boss && !own ? '' : `<button class="btn ${sure ? 'red' : boss ? 'dark' : 'green'} sm" data-switch="${t.i}" data-seat="${seat}">${sure ? 'TAP AGAIN' : boss ? 'ASK TO SWAP' : 'TAKE OVER'}</button>`}</td></tr>`; }).join('')}
    </tbody></table>${own ? '<button class="btn dark sm" data-swopen="0">CLOSE</button>' : ''}</section>`;
}
/* ---------- team HQ between races ---------- */
function renderHQ() {
  const s = S(), t = myTeams().find((x) => x.seat === App.seat) || myTeams()[0];
  const tabs = [['dashboard', 'DASHBOARD'], ['news', 'NEWS'], ['replays', '▶ REPLAYS'], ['drivers', 'DRIVERS'], ['contracts', 'CONTRACTS'], ['market', 'MARKET'], ['car', 'CAR'], ['livery', 'LIVERY'], ['staff', 'STAFF'], ['sponsors', 'SPONSORS'], ['finances', 'FINANCES'], ['stats', 'TEAM STATS'], ['standings', 'STANDINGS'], ['calendar', 'CALENDAR'], ['trophies', '🏆 TROPHIES'], ['hall', 'HALL OF FAME']];
  if (!t && !['standings', 'calendar', 'news', 'hall', 'replays', 'trophies'].includes(App.tab)) App.tab = 'standings';
  const body = { dashboard: hqDashboard, news: hqNews, replays: hqReplays, contracts: hqContracts, livery: hqLivery, drivers: hqDrivers, market: hqMarket, car: hqCar, staff: hqStaff, sponsors: hqSponsors, finances: hqFinances, stats: hqStats, standings: hqStandings, calendar: hqCalendar, hall: hqHall, trophies: hqTrophies }[App.tab](t);
  const s0 = S(), launch = s0.launch && s0.launch === s0.season && s0.round === 0 && App.launchSeen !== s0.season ? launchHTML(s0) : '';
  return `${launch}${topbar()}<div class="page hq">${seatTabs('TEAM OF')}${swapAsksHTML()}${!t ? switchHTML(App.seat) : ''}${body}${t && App.tab === 'dashboard' ? switchHTML(t.seat) : ''}</div>
    <nav class="tabbar">${tabs.map(([k, l]) => `<button class="${App.tab === k ? 'on' : ''}" data-tab="${k}">${l}</button>`).join('')}</nav>`;
}
function readyList() {
  const s = S(), need = s.players.filter((p) => p.team != null && (p.online || p.local));
  return `<div class="who">${need.map((p) => `<span class="${s.ready[p.id] ? 'ok' : ''}">${s.ready[p.id] ? '✓' : '…'} ${esc(p.name)}</span>`).join('')}</div>`;
}
function readyButtons(label, waitingLabel) {
  const s = S(), seats = seatsHere().filter((p) => p.team != null);
  return seats.map((p) => `<button class="btn ${s.ready[p.id] ? 'dark' : 'green'} full big" data-act="ready" data-seat="${p.id}">${s.ready[p.id] ? `${waitingLabel}${seats.length > 1 ? ` (${esc(p.name)})` : ''} · UNDO` : `${label}${seats.length > 1 ? ` · ${esc(p.name)}` : ''}`}</button>`).join('')
    + (isHost() ? `<button class="btn dark sm full" data-act="go">HOST: DON'T WAIT, GO NOW</button>` : '');
}
// who gets how much ADUO power, now or when the next window opens
function aduoBar(s, t, tr) {
  const w = Sim.aduoWindows(s), on = s.aduo && s.aduo.s === s.season && s.round <= s.aduo.to ? s.aduo : null, next = w.find((x) => x.from > s.round);
  if (!on && (!next || next.from - s.round > 3)) return '';
  const g = on ? on.g : Sim.aduoGaps(s), me = g[t.i], at = on ? Sim.aduoAt(s, tr) : null, sec = at ? at[t.i] * tr.pw * 0.11 : 0;
  const chips = g.slice().sort((a, b) => a.gap - b.gap).map((x) => `<b style="${x.i === t.i ? 'color:#ffd21f' : ''}">${esc(s.teams[x.i].short)} ${x.b > 0 ? `+${x.b.toFixed(1)}` : '0'}</b>`).join(' · ');
  const left = on ? on.to - s.round + 1 : next.from - s.round;
  return `<div class="boardbar ${on && me.b > 0 ? 'good' : ''}"><span>📐 ADUO ${on ? `OPEN · ${left} RACE${left > 1 ? 'S' : ''} LEFT` : `OPENS IN ${left} RACE${left > 1 ? 'S' : ''}, FOR ${next.to - next.from + 1} RACES`}${me.b > 0 ? ` · <b>${on ? 'YOU HAVE' : 'YOU WOULD GET'} +${me.b.toFixed(1)} POWER</b>` : ''}</span><small>${me.b > 0 ? `Your engine ${on ? 'was' : 'is'} ${me.gap.toFixed(1)} behind the best one.${on ? ` Worth about ${sec.toFixed(2)}s a lap at this track.` : ''}` : me.gap > 0 ? 'Your engine is too close to the best one to get help.' : 'You have the best engine: no help.'} ADUO gives back half of the power an engine is missing, up to +3.${on ? ((k) => (k ? ` <b>You have the ${k + 1}${['', 'nd', 'rd'][k] || 'th'} best car: parts you order now gain +${Sim.aduoPart(s, t, 'frontwing').toFixed(1)} extra, big ones +${Sim.aduoPart(s, t, 'floor').toFixed(1)}, and every upgrade is ${Math.round((t.cheap || 0) * 100)}% cheaper.</b>` : ' <b>You have the best car right now, so your parts get no extra gain or discount.</b>'))(Sim.aduoRank(s, t)) : ''}${on ? '' : ' Measured when the window opens.'}</small><small>${chips}</small></div>`;
}
function hqDashboard(t) {
  const s = S(), tr = TRACKS[s.calendar[s.round]];
  const teamsSorted = s.teams.slice().sort((a, b) => b.points - a.points);
  const pos = teamsSorted.findIndex((x) => x.i === t.i) + 1;
  const perf = (x) => x.aero + x.power;
  const carRank = s.teams.slice().sort((a, b) => perf(b) - perf(a)).findIndex((x) => x.i === t.i) + 1;
  const drvRank = s.teams.slice().sort((a, b) => (b.drivers[0].pace + b.drivers[1].pace) - (a.drivers[0].pace + a.drivers[1].pace)).findIndex((x) => x.i === t.i) + 1;
  const cornering = 1 - tr.pw;
  const need = Sim.rookieNeed(s), rr = t.rookieRaces || 0, left = s.calendar.length - s.round;
  const rookieAlert = need ? `<div class="boardbar ${rr >= need ? 'good' : left - (t.rookieRun ? 1 : 0) <= need - rr ? 'bad' : ''}"><span>🎓 MANDATORY ROOKIE RACES <b>${rr}/${need}</b>${t.rookieRun ? ' · one booked for this GP' : ''}</span><small>Every team must give an academy rookie ${need} race start${need > 1 ? 's' : ''} this season, or it is disqualified from the championship. Sign one in MARKET → academy, then tap ROOKIE OUTING.</small></div>` : '';
  const slAlert = t.drivers.filter((d) => (d.sl || 0) >= 6 || d.banNext).map((d) => `<div class="boardbar bad"><span>📋 ${esc(d.name)}: <b>${d.sl || 0}/10</b> superlicence penalty points${d.banNext ? ' · BANNED NEXT RACE' : ''}</span></div>`).join('');
  const ex = Sim.expectOf(t), bd = t.board ?? 70;
  const board = `<div class="boardbar ${bd <= 25 ? 'bad' : bd >= 60 ? 'good' : ''}"><span>🏛 BOARD CONFIDENCE <b>${bd}%</b></span><div class="bb"><i style="width:${bd}%"></i></div><small>Expectation: ${esc(ex.txt)}. Judged across the season${t.custom ? ' · your own team: nobody can sack you' : bd <= 25 ? ' · <b>AT RISK OF THE SACK</b>' : ''}.</small>
    ${t.aduo ? '<small class="aduo">📐 ADUO EXTRA: power parts 40% cheaper and 25% stronger, bigger budget cap next season</small>' : ''}${t.ownEngine ? `<small>🔧 Own power unit: power parts find +25%, and it keeps most of its gains into next season.</small>` : ''}</div>`;
  const talks = (s.talks || []).filter((x) => x.from === t.i).map((x) => { const d = t.drivers.find((y) => y.code === x.code); return d ? `<div class="boardbar bad"><span>🤫 RUMOUR: <b>${esc(d.name)}</b> is in secret talks with <b>${esc(s.teams[x.to].name)}</b></span><small>Re-sign him now on a bigger deal, or he walks at the end of the season.</small><button class="btn green sm" data-resign="${esc(d.code)}" data-seat="${t.seat}" ${t.money < Sim.resignCost(d) ? 'disabled' : ''}>RE-SIGN NOW · ${money(Sim.resignCost(d))}</button></div>` : ''; }).join('');
  const rivalsP = s.teams.filter((x) => x.owner && x.i !== t.i);
  const feud = rivalsP.length ? `<div class="boardbar"><span>🗞️ PRESS WAR</span><small>Blast a rival team in the press: their drivers might get rattled (morale down). Beat them next race and the board loves it; lose and it backfires.</small><div>${rivalsP.map((x) => `<button class="btn dark sm" data-feud="${x.i}" data-seat="${t.seat}" ${t.feudRound === s.round ? 'disabled' : ''}>BLAST ${esc(x.short)}</button>`).join(' ')}</div></div>` : '';
  const gr = (s.grudges || []).filter((g) => t.drivers.some((d) => d.code === g.a || d.code === g.b)).map((g) => `<div class="boardbar bad"><span>⚔️ GRUDGE MATCH: <b>${esc(g.an)}</b> vs <b>${esc(g.bn)}</b></span><small>Whoever finishes ahead earns $1M every race.</small></div>`).join('');
  const cel = s.celebNow && s.celebNow.ti === t.i ? `<div class="boardbar good"><span>⭐ ${esc(s.celebNow.who)} is visiting your garage this weekend!</span><small>Morale boost for the drivers. Score points or the fans will call it a curse.</small></div>` : '';
  return `${dashAlerts(t)}${board}${aduoBar(s, t, tr)}${cel}${talks}${gr}${rookieAlert}${slAlert}${feud}<div class="grid3">
    <section class="panel"><h4>TEAM OVERVIEW</h4><div class="ov-name" style="--c:${t.color}">${esc(t.name)}</div><img class="bigcar" src="${carImg(t.i)}" alt="">
      <div class="stats"><div class="st"><span>AERO</span>${bar(t.aero, 70)}<b>${t.aero}</b></div><div class="st"><span>POWER</span>${bar(t.power, 70)}<b>${t.power}</b></div><div class="st"><span>RELIABILITY</span>${bar(t.rel, 70)}<b>${t.rel}</b></div></div>
      <div class="kv" style="margin-top:8px"><span>PLAYERS</span><b>${esc(ownerName(t))}</b></div></section>
    <section class="panel next"><h4>NEXT WEEKEND</h4>
      <div class="nw"><div><div class="gp">${esc(tr.gp)}</div><div class="cn">${esc(tr.name)}</div></div><div class="meta">${Sim.raceLaps(tr, s.settings.dist)} LAPS · ROUND ${s.round + 1} OF ${s.calendar.length}</div></div>
      <div class="badges">${nightKind(TRACKS.indexOf(tr)) ? `<span class="bdg night">${NIGHT_TAG[nightKind(TRACKS.indexOf(tr))]}</span>` : ''}${Sim.SPRINT_GPS.includes(tr.gp) ? '<span class="bdg spr">SPRINT WEEKEND</span>' : ''}${Sim.TWO_STOP_GPS.includes(tr.gp) ? '<span class="bdg two">2 STOPS MANDATORY</span>' : ''}${t.drivers.some((d) => Sim.isHome(t, d, tr.gp)) ? '<span class="bdg home">🏠 HOME RACE −0.2s</span>' : ''}</div>
      <div class="nwrow"><canvas id="nextmap" class="nextmap"></canvas><div class="lvls">
        <div><span>OVERTAKING</span>${lvlBar(2 - lvl3(tr.ot), ['HARD', 'MEDIUM', 'EASY'], ['bad', 'mid', 'good'][2 - lvl3(tr.ot)])}</div>
        <div><span>TYRE WEAR</span>${lvlBar(tr.deg > 1.1 ? 2 : tr.deg > 0.9 ? 1 : 0, ['LOW', 'MEDIUM', 'HIGH'], ['good', 'mid', 'bad'][tr.deg > 1.1 ? 2 : tr.deg > 0.9 ? 1 : 0])}</div>
        <div><span>CORNERING DEMAND</span>${lvlBar(lvl3(cornering), ['LOW', 'MEDIUM', 'HARD'], ['good', 'mid', 'bad'][lvl3(cornering)])}</div>
        <div><span>RAIN RISK</span>${lvlBar(tr.rain > 0.4 ? 2 : tr.rain > 0.15 ? 1 : 0, ['LOW', 'MEDIUM', 'HIGH'], ['good', 'mid', 'bad'][tr.rain > 0.4 ? 2 : tr.rain > 0.15 ? 1 : 0])}</div>
      </div></div>
      ${setupBox(t, tr)}
      ${readyButtons('START RACE WEEKEND', 'READY · WAITING FOR OTHERS')}${readyList()}
    </section>
    <section class="panel"><h4>LEAGUE POSITION</h4><div class="lp">P${pos} <small>IN THE CHAMPIONSHIP</small></div><div class="pts">${t.points} POINTS</div>
      <p class="hint">${s.settings.mode === 'coop' ? '🤝 CO-OP: beat the best AI team together' : '⚔️ VERSUS'} · ${s.calendar.length} ROUNDS</p>
      ${s.settings.mode === 'coop' ? playersTable(true) : ''}</section>
  </div>
  <div class="grid2">
    <section class="panel"><h4>DRIVERS</h4>${t.drivers.map((d, di) => `<div class="kv"><span><i class="sw" style="background:${t.color}"></i>${esc(d.name)} <small>${esc(driverOwner(t.i, di) || '')}</small></span><b>${d.points} PTS · ${d.wins} WINS</b></div>`).join('')}
      ${s.results ? `<h4 style="margin-top:14px">LAST RACE</h4>${lastRaceLines(t)}` : ''}</section>
    <section class="panel"><h4>TEAM REPORTS</h4>
      <div class="kv"><span>CAR RANK</span><b class="${carRank <= 3 ? 'good' : ''}">P${carRank} / ${s.teams.length}</b></div>
      <div class="kv"><span>DRIVER RANK</span><b>P${drvRank} / ${s.teams.length}</b></div>
      <div class="kv"><span>CAR PERFORMANCE</span><b>${((t.aero + t.power) / 2).toFixed(1)}</b></div>
      <div class="kv"><span>TEAM REPUTATION</span><b class="rep" title="Results above what the car should manage, wins and podiums raise it; retirements, penalties and fines lower it. A bigger name gets bigger sponsor offers and convinces drivers to sign.">${Sim.repStars(Sim.repOf(t))} ${Math.round(Sim.repOf(t))}/100</b></div>
      <div class="kv"><span>RELIABILITY</span><b>${t.rel}</b></div>
      ${capBars(t)}
      <div class="kv"><span>PIT STOP ESTIMATE</span><b>${(2.5 - ((t.on || {}).crew || 0) * 0.25 - (t.staff.pitchief || 0) * 0.1 + 0.2).toFixed(2)}s</b></div>
      ${healthLine(t)}
      <div class="kv"><span>TYRE WEAR</span><b>${(t.lv.suspension || 0) ? `-${t.lv.suspension * 6}%` : 'STANDARD'}</b></div>
      <div class="kv"><span>TEAM GOAL NEXT RACE</span><b class="gold">SET AT THE WEEKEND</b></div>
    </section>
  </div>`;
}
function setupBox(t, tr) {
  const p = S().players.find((x) => x.id === t.seat), setup = t.setup || ['med', 'med'];
  return `<div class="setup"><div class="sh"><b>CAR SETUP</b><small>Wing level for this weekend. Low = faster on straights and easier overtakes; high = faster in corners, kinder to tyres, better in the rain.</small></div>
    <div class="dfstats">${['low', 'med', 'high'].map((k) => `<div><b>${k.toUpperCase()}</b><span>TOP SPEED ${bar(1 - Sim.DF_STRAIGHT[k], 0, 1)}</span><span>CORNERING ${bar(1 - Sim.DF_CORNER[k], 0, 1)}</span></div>`).join('')}</div>
    ${t.drivers.map((d, di) => { const mine = p.car == null || p.car === di; return `<div class="srow2"><span>${esc(d.code)}</span>${['low', 'med', 'high'].map((k) => `<button class="${setup[di] === k ? 'on' : ''}" data-df="${k}" data-di="${di}" data-seat="${t.seat}" ${mine ? '' : 'disabled'}>${k.toUpperCase()} DF</button>`).join('')}</div>`; }).join('')}
    <small class="hint">This track: ${Math.round(tr.pw * 100)}% of the lap is about straight-line speed, ${Math.round((1 - tr.pw) * 100)}% about corners.</small></div>`;
}
function hqPeople(t) {
  const s = S(), list = (k) => Sim.PEOPLE.filter((x) => x.kind === k).sort((a, b) => b.ovr - a.ovr);
  const owner = (n) => s.teams.find((x) => x.tech === n || x.mentor === n || (x.re || []).includes(n));
  const row = (x, btns, eff) => { const o = owner(x.name), fee = Sim.personFee(x); return `<div class="mrow"><div class="mn"><b>${esc(x.name)} <small>OVR ${x.ovr}</small></b><small>${eff}${o ? ` · <b>${o.i === t.i ? 'YOURS' : `AT ${esc(o.short)}`}</b>` : ''}</small></div>
    <div class="mb">${o ? '' : btns.map(([lbl, di]) => `<button class="btn green sm" data-hire="${esc(x.name)}" ${di != null ? `data-di="${di}"` : ''} data-seat="${t.seat}" ${t.money < fee ? 'disabled' : ''}>${lbl} · ${money(fee)}</button>`).join('')}</div></div>`; };
  const fc = (o) => Math.round(Math.max(3, Math.min(20, 20 - (o - 80) * 0.85))), acc = (o) => Math.round(Math.min(78, Math.max(60, 60 + (o - 70) * 0.6)));
  const cur = `<div class="kv"><span>TECHNICAL DIRECTOR</span><b>${esc(t.tech || 'none')} · upgrade failure ${Math.round(Sim.failChance(t) * 100)}%</b></div>
    ${t.drivers.map((d, di) => `<div class="kv"><span>RACE ENGINEER · ${esc(d.code)}</span><b>${esc((t.re || [])[di] || 'team engineer (OVR 74)')}</b></div>`).join('')}
    <div class="kv"><span>MENTOR</span><b>${esc(t.mentor || 'none')}</b></div>`;
  return `<section class="panel"><h4>YOUR PEOPLE</h4>${cur}<p class="hint">One-off fee, they stay with you. Nobody else can hire someone who works for you.</p></section>
    <section class="panel"><h4>🔧 TECHNICAL DIRECTORS <small>FEWER UPGRADE FAILURES</small></h4>${list('tech').map((x) => row(x, [['HIRE']], `Upgrade failure chance ~${fc(x.ovr)}%`)).join('')}</section>
    <section class="panel"><h4>🎧 RACE ENGINEERS <small>ONE PER CAR · PACE + BETTER STRATEGY CALLS</small></h4>${list('re').map((x) => row(x, t.drivers.map((d, di) => [`FOR ${d.code}`, di]), `−${Math.max(0, (x.ovr - 78) * 0.007).toFixed(2)} s/lap · strategy calls right ~${acc(x.ovr)}%`)).join('')}</section>
    <section class="panel"><h4>🏆 MENTORS <small>RETIRED F1 DRIVERS · ROOKIES AND JUNIORS GROW FASTER</small></h4>${list('mentor').map((x) => row(x, [['HIRE']], `Rookie growth +${Math.round(Math.max(0, (x.ovr - 78) / 18) * 100)}%`)).join('')}</section>`;
}
function hqMarket(t) {
  const mt = App.mtab || 'drivers', tabs = `<div class="tabs mtabs">${[['drivers', 'DRIVERS'], ['people', '🎧 ENGINEERS & MENTORS']].map(([k, l]) => `<button class="chip ${mt === k ? 'on' : ''}" data-mtab="${k}">${l}</button>`).join('')}</div>`;
  if (mt === 'people') return tabs + hqPeople(t);
  return tabs + hqMarketDrivers(t);
}
function hqMarketDrivers(t) {
  const s = S(), p = s.players.find((x) => x.id === t.seat);
  const seats = t.drivers.map((d, di) => ({ d, di })).filter(({ di }) => p.car == null || p.car === di);
  const ovr = (d) => Sim.ovrOf(d);
  const row = (d, attrs, fee, tag) => `<div class="mrow"><div class="mn"><b>${esc(d.name)}</b><small>${tag} · OVR ${ovr(d)} · PACE ${d.pace} · ONE-LAP ${d.quali} · RACECRAFT ${d.craft} · TYRES ${d.tyre} · WET ${d.wet} · SALARY ${money(Sim.salaryOf(d))}/RACE</small></div>
    <div class="mb">${seats.map(({ d: cur, di }) => `<button class="btn red sm" ${attrs} data-di="${di}" data-seat="${t.seat}" ${t.money < fee ? 'disabled' : ''}>REPLACE ${esc(cur.code)} · ${money(fee)}</button>`).join('')}</div></div>`;
  const free = (s.market || []).map((d, i) => ({ d, i })).sort((a, b) => ovr(b.d) - ovr(a.d));
  const tierList = (tier) => free.filter(({ d }) => (d.tier || 'F1') === tier).map(({ d, i }) => row(d, `data-signfree="${i}"`, Sim.signFee(d, false), d.pot ? `${tier} · POTENTIAL ${d.pot} · IMPROVES EVERY RACE` : 'FREE AGENT')).join('') || '<p class="hint">Nobody available.</p>';
  const cands = (s.staffMarket || []).map((c, i) => ({ c, i })).sort((a, b) => a.c.role.localeCompare(b.c.role) || b.c.lv - a.c.lv);
  const rivals = s.teams.filter((x) => !x.owner && x.i !== t.i).flatMap((x) => x.drivers.map((d, di) => ({ d, x, di }))).sort((a, b) => ovr(b.d) - ovr(a.d));
  const acad = t.academy || [], full = acad.length >= Sim.ACADEMY_MAX, rep = Sim.repOf(t);
  const juniorRow = (d, i) => `<div class="mrow"><div class="mn"><b>${esc(d.name)} <small>${esc(d.tier)} · AGE ${d.age || '?'}</small></b><small>OVR ${ovr(d)} → POTENTIAL ${d.pot} · PACE ${d.pace} · RACECRAFT ${d.craft} · TYRES ${d.tyre} · STARTS ${d.starts}</small></div>
    <div class="mb"><button class="btn ${full ? 'dark' : 'green'} sm" data-acad="${i}" data-seat="${t.seat}" ${full || t.money < Sim.academyFee(d) || (d.pot >= 90 && rep < 55) ? 'disabled' : ''}>${d.pot >= 90 && rep < 55 ? 'NEEDS REP 55+' : `🎓 ACADEMY · ${money(Sim.academyFee(d))}`}</button></div></div>`;
  const academyPanel = `<section class="panel acad"><h4>🎓 DRIVER ACADEMY <small>${acad.length}/${Sim.ACADEMY_MAX} JUNIORS · ${money(Sim.academyWage)}/RACE EACH · THEY GROW ~2× FASTER (MORE WITH A GOOD DRIVER COACH)</small></h4>
      ${acad.map((d, ai) => { const o = ovr(d), pct = Math.round(((o - 70) / Math.max(1, d.pot - 70)) * 100); return `<div class="mrow"><div class="mn"><b>${esc(d.name)} <small>${esc(d.tier)} · AGE ${d.age || '?'}</small></b>
        <small>OVR <b>${o}</b> / POTENTIAL ${d.pot} · PACE ${d.pace} · ONE-LAP ${d.quali} · RACECRAFT ${d.craft} · TYRES ${d.tyre} · WET ${d.wet}</small><span class="mbar"><i style="width:${clampN(pct, 3, 100)}%"></i></span></div>
        <div class="mb">${t.drivers.map((cur, di) => { const on = t.rookieRun && t.rookieRun.code === d.code && t.rookieRun.di === di; return `<button class="btn ${on ? 'green' : 'dark'} sm" data-rookierun="${ai}" data-di="${di}" data-seat="${t.seat}">${on ? '✓ RACES NEXT GP' : 'ROOKIE OUTING'} · FOR ${esc(cur.code)}</button>`; }).join('')}<small class="f1r">${d.f1Races || 0} F1 START${(d.f1Races || 0) === 1 ? '' : 'S'}</small>${seats.map(({ d: cur, di }) => `<button class="btn red sm" data-acadpro="${ai}" data-di="${di}" data-seat="${t.seat}">PROMOTE · REPLACES ${esc(cur.code)}</button>`).join('')}<button class="btn dark sm" data-acadrel="${ai}" data-seat="${t.seat}">RELEASE</button></div></div>`; }).join('') || '<p class="hint">No juniors yet. Sign F2/F3 talent below: cheap now, and they could be your future race drivers.</p>'}
      ${free.filter(({ d }) => d.pot && (d.tier === 'F2' || d.tier === 'F3')).slice(0, 8).map(({ d, i }) => juniorRow(d, i)).join('')}
      <p class="hint">Promoting gives the junior a 2-season rookie contract; your driver in that seat goes to the free-agent list. The best prospects (potential 90+) only join teams with a reputation of 55 or more.</p></section>`;
  return `${academyPanel}<section class="panel"><h4>YOUR DRIVERS</h4>${t.drivers.map((d) => `<div class="kv"><span><i class="sw" style="background:${t.color}"></i>${esc(d.name)}</span><b>OVR ${ovr(d)}${ovrTrend(d)} · ${d.points} PTS · ${money(Sim.salaryOf(d))}/RACE</b></div>`).join('')}
      <p class="hint">Signing a driver replaces one of yours: they go to the free-agent list and keep their skills. Buying out another team's driver costs more; that team takes the best free agent.</p></section>
    <section class="panel"><h4>F1 FREE AGENTS</h4>${tierList('F1')}</section>
    <section class="panel"><h4>FORMULA 2 <small>READY SOON · CHEAPER · GROW EVERY RACE</small></h4>${tierList('F2')}</section>
    <section class="panel"><h4>FORMULA 3 <small>RAW TALENT · CHEAPEST · HIGHEST POTENTIAL</small></h4>${tierList('F3')}</section>
    <section class="panel"><h4>STAFF MARKET <small>TEAM PRINCIPALS, ENGINEERS, PIT CREW BOSSES · NEW NAMES EVERY TWO RACES</small></h4>
      ${cands.map(({ c, i }) => { const cur = t.staff[c.role] || 0; return `<div class="mrow"><div class="mn"><b>${esc(c.name)} · ${esc(STAFF[c.role].name)}</b><small>LEVEL ${c.lv} (${STAFF_LV[c.lv].toUpperCase()}) · YOURS NOW: LEVEL ${cur} · WAGE ${money(Sim.staffWage(c.lv))}/RACE · ${esc(STAFF[c.role].desc)}</small></div>
        <div class="mb"><button class="btn ${c.lv > cur ? 'red' : 'dark'} sm" data-hire="${i}" data-seat="${t.seat}" ${t.money < c.fee ? 'disabled' : ''}>HIRE · ${money(c.fee)}</button></div></div>`; }).join('') || '<p class="hint">Nobody available.</p>'}</section>
    <section class="panel"><h4>BUY OUT A RIVAL'S DRIVER <small>AI TEAMS ONLY</small></h4>${rivals.map(({ d, x, di }) => row(d, `data-signteam="${x.i}" data-from="${di}"`, Sim.signFee(d, true), esc(x.name))).join('')}</section>`;
}
const capC = (t) => { const i = t ? t.i : (myTeams()[0] || { i: 0 }).i, m = S().meta || {}; if (m.caps && m.caps[i] != null) return m.caps[i]; return m.teamCaps && m.teamCaps[i] != null ? m.teamCaps[i] + ((m.capCar || Sim.CAP_CAR) - Sim.CAP_CAR) : Sim.teamCap(i, m.capCar || Sim.CAP_CAR); }, capD = () => (S().meta && S().meta.capDrv) || Sim.CAP_DRV;
function capBars(t) {
  const c = t.capCar || 0, d = t.capDrv || 0;
  return `<div class="kv"><span>BUDGET CAP · CAR UPGRADES</span><b class="${c > capC(t) * 0.85 ? 'bad' : ''}">${money(c)} / ${money(capC(t))}</b></div>
    <div class="kv"><span>BUDGET CAP · DRIVER TRAINING</span><b class="${d > capD() * 0.85 ? 'bad' : ''}">${money(d)} / ${money(capD())}</b></div>`;
}
const MOR = { low: ['LOW', 'bad'], med: ['MEDIUM', 'mid'], high: ['HIGH', 'good'] };
const moraleTag = (d) => { const m = MOR[d.morale || 'med']; return `<b class="${m[1]}">${m[0]}</b>${d.moraleRaces ? ` <small>(${d.moraleRaces} race${d.moraleRaces > 1 ? 's' : ''})</small>` : ''}`; };
function lastRaceLines(t) {
  const r = S().results;
  return r.rows.filter((x) => x.ti === t.i).map((x) => `<div class="kv"><span>${esc(x.name)}</span><b>${x.dsq ? 'DSQ' : x.dnf ? 'DNF' : 'P' + x.pos} · ${x.pts} PTS</b></div>`).join('')
    + (r.money[t.i] && r.money[t.i].obj ? `<div class="kv"><span>GOAL: ${esc(r.money[t.i].obj.txt)}</span><b class="${r.money[t.i].obj.done ? 'good' : 'bad'}">${r.money[t.i].obj.done ? 'DONE' : 'MISSED'}</b></div>` : '');
}
function hqDrivers(t) {
  const sub = `<div class="subtabs"><button class="${App.dsub !== 'comp' ? 'on' : ''}" data-dsub="drivers">DRIVERS</button><button class="${App.dsub === 'comp' ? 'on' : ''}" data-dsub="comp">COMPONENT MANAGEMENT${compWarn(t) ? ' ⚠' : ''}</button></div>`;
  return sub + (App.dsub === 'comp' ? hqComponents(t) : hqDriverCards(t));
}
function hqDriverCards(t) {
  const s = S(), p = s.players.find((x) => x.id === t.seat);
  const ovr = (d) => Math.round(Sim.SKILL_KEYS.reduce((a, k) => a + d[k], 0) / Sim.SKILL_KEYS.length);
  return `<div class="grid2">${t.drivers.map((d, di) => {
    const mine = p.car == null || p.car === di, cost = Sim.trainCost(d, t);
    return `<section class="panel drvcard">
      <h4>DRIVER ${di + 1}</h4>
      <div class="dhead"><div class="helmw">${helmetSVG(helmetOf(t, d), 58)}</div><div><div class="dn">${esc(d.name)}</div><div class="dm">${esc(d.code)} · ${esc(t.name)}${driverOwner(t.i, di) ? ` · DRIVEN BY ${esc(driverOwner(t.i, di).toUpperCase())}` : ''}</div>
        <div class="dm">${d.points} PTS · ${d.wins} WINS · ${d.podiums} PODIUMS · OVR ${ovr(d)}${ovrTrend(d)} · SALARY ${money(Sim.salaryOf(d))}/RACE</div>
        <div class="dm trait">${(() => { const k = Sim.traitOf(d), x = Sim.TRAITS[k]; return `${x.e} ${x.n.toUpperCase()} <small>${esc(x.d)}</small>`; })()}${d.sl ? ` · 📋 ${d.sl}/10 PENALTY POINTS` : ''}</div>
        <div class="dm">AGE ${d.age || '?'} · MORALE ${moraleTag(d)} · CONTRACT ${d.contract ? `${d.contract.years} SEASON${d.contract.years === 1 ? '' : 'S'} LEFT` : '-'}${d.dotdS ? ` · DRIVER OF THE DAY ×${d.dotdS}` : ''}</div></div></div>
      <div class="train"><span class="gold">TRAIN DRIVER</span><small>CAP ${money(t.capDrv || 0)} / ${money(capD())} THIS SEASON</small><small>+1 to a skill · ${money(cost)} (gets dearer each session${t.staff.coach ? `, coach −${t.staff.coach * 10}%` : ''})</small></div>
      <div class="stats">${Object.entries(TRAIN).map(([k, label]) => `<div class="st sk"><span>${label}<small>${Sim.TRAIN_DESC[k]}</small></span>${bar(d[k], 70, 100)}<b>${d[k]}</b>
        <button class="btn ${d[k] >= 99 ? 'dark' : 'red'} sm" data-train="${k}" data-di="${di}" data-seat="${t.seat}" ${!mine || d[k] >= 99 || t.money < cost ? 'disabled' : ''}>${d[k] >= 99 ? 'MAX' : '+1'}</button></div>`).join('')}</div>
      ${!mine ? '<p class="hint">Your teammate trains this driver.</p>' : ''}
    </section>`;
  }).join('')}</div>`;
}
function hqCar(t) {
  const s = S();
  const avg = (k) => s.teams.reduce((a, x) => a + x[k], 0) / s.teams.length;
  const ranked = s.teams.slice().sort((a, b) => (b.aero + b.power) - (a.aero + a.power));
  return `<div class="grid21">
    <section class="panel"><h4>CURRENT CAR</h4><p class="hint">AERO ${t.aero} (LEAGUE AVG ${avg('aero').toFixed(1)}) · POWER ${t.power} (LEAGUE AVG ${avg('power').toFixed(1)}) · RELIABILITY ${t.rel}${t.owners.length > 1 ? ` · SHARED BUDGET WITH ${esc(ownerName(t))}` : ''}</p>
      ${Object.entries(UPGRADES).filter(([, u]) => !u.pit).map(([k, u]) => upgradeRow(t, k, u)).join('')}
      <div class="avail">AVAILABLE BALANCE <b>${money(t.money)}</b> · BUDGET CAP USED <b class="${(t.capCar || 0) > capC(t) * 0.85 ? 'bad' : ''}">${money(t.capCar || 0)} / ${money(capC(t))}</b></div>
      <p class="hint"><b class="${Sim.upsLeft(S(), t) ? '' : 'gold'}">UPGRADES BEFORE THIS RACE: ${Sim.UP_MAX - Sim.upsLeft(S(), t)} / ${Sim.UP_MAX}</b> · You can order two car parts per race weekend (the driver simulator doesn't count). Every part costs more at each level, and every purchase (${t.bought || 0} so far this season) makes the next one 3% dearer.${t.staff.td ? ` Your Technical Director takes ${t.staff.td * 5}% off.` : ''}</p>
      <h4 style="margin-top:18px">NEXT SEASON'S CAR</h4>
      <div class="part"><div class="pn"><b>INVEST IN ${(S().season || 1) + 1}</b><small>No help this year: each step is +1 aero AND +1 power when next season starts, up to 5 steps. Next season's cars start in the same order as this year's: every car drops back by the same amount, and the fund comes on top of that. Outside the budget cap.</small></div>
        <div class="pb">${bar(t.nextCar || 0, 0, 5)}<small>STEP ${t.nextCar || 0} / 5 · +${(t.nextCar || 0)} AERO/POWER BANKED</small></div>
        <button class="btn red" data-invest="1" data-seat="${t.seat}" ${(t.nextCar || 0) >= 5 || t.money < Sim.nextCarCost(t) ? 'disabled' : ''}>${(t.nextCar || 0) >= 5 ? 'MAXED' : money(Sim.nextCarCost(t))}</button></div></section>
    <section class="panel"><h4>LEAGUE CAR RANKING</h4>${ranked.map((x, i) => `<div class="kv ${x.i === t.i ? 'meline' : ''}"><span>P${i + 1} <i class="sw" style="background:${x.color}"></i>${esc(x.name)}</span><b>${((x.aero + x.power) / 2).toFixed(1)}</b></div>`).join('')}
      <p class="hint">Power tracks reward the engine, twisty tracks reward aero. Gains shrink as your car gets closer to the limit (full gain up to 87, half at 92, almost nothing past 96). AI teams develop by buying parts under their own caps.</p></section>
  </div>`;
}
const bt = (t, u) => Math.max(1, (u.races || 1) - ((t.staff.eng || 0) >= 3 ? 1 : 0));
function upgradeRow(t, k, u) {
        const lv = t.lv[k] || 0, max = u.max ?? 6, maxed = u.max != null && lv >= u.max, cost = Sim.upgradeCost(k, lv, t);
        const pend = (t.pending || []).filter((x) => x.k === k), full = !u.pit && !u.now && !Sim.upsLeft(S(), t);
        return `<div class="part"><div class="pn"><b>${u.name.toUpperCase()}</b><small>${u.desc}${u.fx.aero || u.fx.power ? ` <b class="eff">→ +${Sim.devGain(u.fx.aero ? t.aero : t.power, u.fx.aero || u.fx.power).toFixed(1)}${Sim.aduoPart(S(), t, k) ? ` <span class="gold">+${Sim.aduoPart(S(), t, k).toFixed(1)} ADUO</span>` : ''} on your car now</b>` : ''} · ${u.now ? '<b class="eff">WORKS STRAIGHT AWAY</b>' : `BUILD TIME ${bt(t, u)} RACE${bt(t, u) > 1 ? 'S' : ''}`}</small></div><div class="pb">${bar(lv, 0, max)}<small>LEVEL ${lv}${u.max != null ? ` / ${u.max}` : ''}${pend.length ? ` · <span class="gold">${pend.map((x) => `${x.left} RACE${x.left > 1 ? 'S' : ''} PENDING`).join(', ')}</span>` : ''}</small></div>
          <button class="btn red" data-buy="${k}" data-seat="${t.seat}" ${maxed || full || t.money < cost || (t.capCar || 0) + cost > capC(t) ? 'disabled' : ''}>${maxed ? 'MAXED' : (t.capCar || 0) + cost > capC(t) ? 'OVER CAP' : full ? `${Sim.UP_MAX} / ${Sim.UP_MAX} THIS RACE` : `${(t.cheap || 0) > 0 ? `<s style="opacity:.6;font-weight:600">${money(Sim.upgradeCost(k, lv, { ...t, cheap: 0, aduo: false }))}</s> ` : ''}${money(cost)}`}</button></div>`;
      }
function hqSocial() {
  const s = S(), posts = s.social || [], K = (n) => (n >= 1e6 ? (n / 1e6).toFixed(1) + 'M' : n >= 1e3 ? Math.round(n / 1e3) + 'K' : n);
  return `<section class="panel"><h4>📱 DRIVER SOCIAL MEDIA <small>WHAT THE DRIVERS POSTED AFTER EACH RACE</small></h4>${posts.length ? posts.map((x) => { const t = x.ti != null ? s.teams[x.ti] : null, d = t && t.drivers.find((y) => y.code === x.code);
    return `<article class="post"><div class="pav" style="background:${t ? t.color : '#555'}">${d ? helmetSVG(helmetOf(t, d), 40) : '👥'}</div><div class="pbody"><div class="ph"><b>${esc(x.name)}</b> <small>@${esc((x.code || 'fans').toLowerCase())}_official · ${esc(x.gp)}</small></div><p>${esc(x.txt)}</p><div class="pst">❤️ ${K(x.likes)} · 🔁 ${K(x.rt)}</div></div></article>`; }).join('') : '<p class="hint">Nothing posted yet. Race first!</p>'}</section>`;
}
function hqNews() {
  const sub = `<div class="subtabs"><button class="${App.nsub !== 'social' ? 'on' : ''}" data-nsub="news">📰 NEWS</button><button class="${App.nsub === 'social' ? 'on' : ''}" data-nsub="social">📱 SOCIAL</button></div>`;
  if (App.nsub === 'social') return sub + hqSocial();
  const ma = S().midAwards;
  return sub + (ma ? `<section class="panel awards"><h4>🏅 MID-SEASON AWARDS</h4>${ma.list.map((x) => `<div class="kv"><span>${esc(x[0])}</span><b>${esc(x[1])}</b></div>`).join('')}</section>` : '') + hqNewsList();
}
function hqTrophies(t) {
  const s = S(), T = (s.trophies || []).filter((x) => !t || x.ti === t.i), E = { win: '🏆', p2: '🥈', p3: '🥉', pole: '⏱️', wdc: '👑', wcc: '🏛️', ms: '🎉' }, N = { win: 'WIN', p2: 'P2', p3: 'P3', pole: 'POLE', wdc: "DRIVERS' TITLE", wcc: "CONSTRUCTORS' TITLE" };
  if (!T.length) return `<section class="panel"><h4>🏆 TROPHY CABINET</h4><p class="hint">Empty for now. Wins, podiums, poles, titles and team milestones end up here.</p></section>`;
  const seasons = [...new Set(T.map((x) => x.s))].sort((a, b) => b - a);
  const cnt = (k) => T.filter((x) => x.k === k && !x.sprint).length;
  return `<section class="panel"><h4>🏆 TROPHY CABINET <small>${esc(t ? t.name : 'ALL TEAMS')}</small></h4><div class="tcount">${['wdc', 'wcc', 'win', 'p2', 'p3', 'pole'].map((k) => `<span>${E[k]} <b>${cnt(k)}</b></span>`).join('')}</div>
    ${seasons.map((se) => `<h5 class="tseason">SEASON ${se}</h5><div class="cabinet">${T.filter((x) => x.s === se).map((x) => `<div class="trophy k-${x.k}"><i>${E[x.k] || '🏆'}</i><b>${esc(x.k === 'ms' ? x.name : N[x.k])}${x.sprint ? ' · SPRINT' : ''}</b><small>${esc(x.code || x.name || '')} · ${esc(x.gp)}</small></div>`).join('')}</div>`).join('')}</section>`;
}
function hqNewsList() {
  const all = S().news || [], big = (n) => n.tag === 'WORLD CHAMPION' || n.tag === 'CONSTRUCTORS';
  const items = [...all.filter(big), ...all.filter((n) => !big(n))];          // championship headlines stay at the top
  return `<section class="panel"><h4>PADDOCK NEWS <small>HIGHLIGHTS, DRAMA, TRANSFERS AND NONSENSE</small></h4>
    ${items.length ? items.map((n) => `<article class="news t-${esc(n.tag).toLowerCase()}"><div class="nh"><span class="tag">${esc(n.tag)}</span><small>${n.r ? `ROUND ${n.r} · ` : ''}${esc(n.gp)}</small></div><b>${esc(n.title)}</b><p>${esc(n.body)}</p></article>`).join('') : '<p class="hint">No news yet. Go racing!</p>'}</section>`;
}
// offer form state per driver, kept on this screen until sent
function offerState(key) {
  App.offers = App.offers || {};
  if (!App.offers[key]) {
    const [team, di] = key.split('.').map(Number), d = S().teams[team].drivers[di], dem = Sim.demandOf(S(), d);
    App.offers[key] = { team, di, salary: dem.salary, years: dem.years, bonus: dem.bonus, no1: dem.no1, seat: 1 };
  }
  return App.offers[key];
}
function hqContracts(t) {
  const s = S(), day = Sim.seasonDay(s), open = Sim.windowOpen(s);
  const myI = t.i;
  const card = (team, d, di) => {
    const key = `${team.i}.${di}`, o = offerState(key), dem = Sim.demandOf(s, d), p = Sim.acceptChance(s, myI, d, o, team.i), own = team.i === myI;
    const step = (f, dv, label, fmt) => `<span class="ofl">${label}</span><button class="chip" data-ofk="${key}" data-ofv="${f}" data-val="${Math.max(0, +(o[f] - dv).toFixed(2))}">−</button><b>${fmt(o[f])}</b><button class="chip" data-ofk="${key}" data-ofv="${f}" data-val="${+(o[f] + dv).toFixed(2)}">+</button>`;
    return `<div class="ctr ${own ? 'own' : ''}"><div class="cth"><i class="sw" style="background:${team.color}"></i><b>${esc(d.name)}</b><small>${esc(team.name)} · OVR ${Sim.ovrOf(d)} · ${d.contract ? `${d.contract.years} season${d.contract.years === 1 ? '' : 's'} left` : 'no contract'} · morale ${MOR[d.morale || 'med'][0]}${d.rejected ? ` · rejected you ${d.rejected}×` : ''}</small></div>
      <div class="dem">WANTS ${money(dem.salary)}/RACE · ${dem.years} YEAR${dem.years > 1 ? 'S' : ''} · ${money(dem.bonus)} BONUS${dem.no1 ? ' · NO.1 STATUS' : ''}</div>
      ${open ? `<div class="ofrow">${step('salary', 0.05, 'SALARY/RACE', (x) => money(x))}${step('years', 1, 'YEARS', (x) => Math.max(1, Math.min(3, x)))}${step('bonus', 0.5, 'BONUS', (x) => money(x))}
        <button class="chip ${o.no1 ? 'on' : ''}" data-ofk="${key}" data-ofv="no1">${o.no1 ? 'NO.1 DRIVER' : 'EQUAL STATUS'}</button>
        ${own ? '' : `<span class="ofl">REPLACES</span>${t.drivers.map((x, k) => `<button class="chip ${o.seat === k ? 'on' : ''}" data-ofk="${key}" data-ofv="seat" data-val="${k}">${esc(x.code)}</button>`).join('')}`}</div>
        <div class="odds"><span class="mbar"><i style="width:${(p * 100).toFixed(0)}%;background:${p > 0.6 ? 'var(--green)' : p > 0.35 ? 'var(--gold)' : '#ff4f5e'}"></i></span><b>${(p * 100).toFixed(0)}% CHANCE TO ACCEPT</b>
          <button class="btn ${own ? 'green' : 'red'} sm" data-offerto="${key}" data-seat="${t.seat}" ${t.money < o.bonus || o.years < 1 || o.years > 3 ? 'disabled' : ''}>${own ? 'OFFER NEW DEAL' : 'SEND OFFER'}</button></div>` : ''}
    </div>`;
  };
  const mine = t.drivers.map((d, di) => card(t, d, di)).join('');
  const others = s.teams.filter((x) => x.i !== myI && !x.owner).flatMap((x) => x.drivers.map((d, di) => ({ x, d, di }))).sort((a, b) => (a.d.contract ? a.d.contract.years : 0) - (b.d.contract ? b.d.contract.years : 0) || Sim.ovrOf(b.d) - Sim.ovrOf(a.d));
  return `<section class="panel"><h4>CONTRACTS <small>SEASON DAY ${day} OF 280</small></h4>
      <div class="kv"><span>CONTRACT WINDOW</span><b class="${open ? 'good' : 'gold'}">${open ? 'OPEN' : `OPENS ON DAY 60 (${60 - day} DAYS)`}</b></div>
      ${(t.incoming || []).map((x) => `<div class="kv"><span>SIGNED FOR NEXT SEASON</span><b class="good">${esc(x.name)} → replaces ${esc(t.drivers[x.seat].name)}</b></div>`).join('')}
      ${(t.offerLog || []).map((x) => `<div class="kv"><span>${x.ok ? '✅' : '❌'} ${esc(x.msg)}</span><b>${x.p != null ? `${Math.round(x.p * 100)}% ODDS` : ''}</b></div>`).join('')}
      <p class="hint">Drivers want a salary, contract length, signing bonus and sometimes number-one status. Better terms and a faster car raise the odds. They can say no: every rejection makes them a bit harder to convince. Other teams' drivers join you next season, and the driver they replace goes the other way.</p></section>
    ${dealsPanel(t)}
    <section class="panel"><h4>YOUR DRIVERS</h4>${mine}</section>
    <section class="panel"><h4>AI TEAMS' DRIVERS <small>EXPIRING CONTRACTS FIRST · OTHER PLAYERS' DRIVERS GO THROUGH DEALS ABOVE</small></h4>${others.slice(0, 24).map(({ x, d, di }) => card(x, d, di)).join('')}</section>`;
}
/* ---------- component management ---------- */
const PK = () => Sim.PART_KEYS, PT = () => Sim.PARTS;
const partHz = (k, w) => PT()[k].hz * (Math.max(0, w - 100) / 10) ** 2;
const wcls = (w) => (w >= 95 ? 'bad' : w >= 75 ? 'gold' : 'good');
const okC = (t) => !!(t && t.comp && t.comp[0] && t.comp[0].parts);
const fitP = (c, k) => c.parts[k][c.fit[k]];
// season rating change plus current form, like F1 25's driver ratings
function ovrTrend(d) {
  const ch = d.ovr0 != null ? Sim.ovrOf(d) - d.ovr0 : 0, f = d.rform || 0;
  const form = f >= 2.5 ? '<span class="frm up" title="In form: rating rising">🔥</span>' : f <= -3 ? '<span class="frm dn" title="Out of form">🥶</span>' : '';
  const dec = Sim.declineChance(d.age || 24) > 0 ? `<span class="frm dn" title="Age ${d.age}: losing a little pace, one-lap speed, fitness and reactions race by race">📉</span>` : '';
  return `${ch ? ` <span class="ovch ${ch > 0 ? 'up' : 'dn'}">${ch > 0 ? '▲' : '▼'}${Math.abs(ch)}</span>` : ''}${form}${dec}`;
}
function compWarn(t) { return okC(t) && t.comp.some((c) => PK().some((k) => fitP(c, k).w >= 85 || fitP(c, k).dead)); }
// one car's engine parts. grid: the car on the starting grid (parc ferme, between qualifying and the race), where penalties count straight away
function compSeat(t, di, grid) {
    const s = S(), p = s.players.find((x) => x.id === t.seat) || {}, m = s.meta || {}, alloc = m.alloc || 4, per = m.perRace || 13.3, rem = Math.max(1, s.calendar.length - s.round);
    const up = App.compUp !== false;                                 // build new parts to the upgraded spec?
    const now = grid && s.race.kind === 'gp';
    const c = t.comp[di], d = t.drivers[di], mine = p.car == null || p.car === di, mw = Sim.COMP_MODES[c.mode].wear;
    const risk = PK().reduce((a, k) => a + partHz(k, fitP(c, k).w + per * mw * PT()[k].wear), 0) * (c.mode === 'push' ? 1.15 : 1);
    const power = PK().reduce((a, k) => a + (fitP(c, k).up ? PT()[k].up.power : 0), 0);
    const overNow = grid ? PK().length : PK().filter((k) => c.parts[k].length >= alloc).length;
    const penAfter = (n) => { const o = now ? (grid.penN || 0) + n : c.over + n, x = now ? Sim.penText(Math.min(5, o)) + (o > 5 ? `, then ${Sim.penText(o - 5)}` : '') : Sim.penText(o) + (grid ? ' at the grand prix' : ''); return x.toUpperCase(); };
    const row = (k) => {
      const P = PT()[k], arr = c.parts[k], over = !!grid || arr.length >= alloc, ck = `${di}.${k}`, conf = App.confirmComp === ck;
      const life = arr.filter((x) => !x.dead).reduce((a, x) => a + Math.max(0, 100 - x.w), 0) + Math.max(0, alloc - arr.length) * 100;
      const races = life / (per * mw * P.wear), cost = up ? P.up.cost : 0;
      return `<div class="prow"><div class="ph"><b>${P.name}</b><small>${esc(P.full)} · ${arr.length}/${alloc} USED</small><em class="${races >= rem ? 'good' : 'bad'}">≈${races.toFixed(1)} RACES LEFT FOR ${rem}</em></div>
        <div class="pparts">${arr.map((x, i) => `<button class="pp ${i === c.fit[k] ? 'fit' : ''} ${x.dead ? 'dead' : ''}" data-comp="fit" data-ck="${k}" data-idx="${i}" data-di="${di}" data-seat="${t.seat}" ${!mine || x.dead || i === c.fit[k] ? 'disabled' : ''} title="${i === c.fit[k] ? 'Fitted' : 'Tap to fit'}">
          <span>#${i + 1}${x.up ? ' ⚡' : ''}</span><span class="mbar"><i style="width:${Math.min(100, x.w)}%;background:var(--${x.dead || x.w >= 95 ? 'red' : x.w >= 75 ? 'gold' : 'green'})"></i></span><b class="${x.dead ? 'bad' : wcls(x.w)}">${x.dead ? 'BROKEN' : Math.round(x.w) + '%'}</b>${i === c.fit[k] ? '<em>FITTED</em>' : ''}</button>`).join('')}</div>
        <button class="btn ${over ? (conf ? 'red' : 'dark') : 'green'} sm" data-comp="new" data-ck="${k}" data-di="${di}" data-seat="${t.seat}" data-conf="${over ? ck : ''}" data-up="${up ? 1 : 0}" ${mine && t.money >= cost ? '' : 'disabled'}>${conf ? `TAP AGAIN: ${penAfter(1)}` : `NEW ${P.name}${up ? ` ⚡ +${P.up.power} POWER · ${money(P.up.cost)}` : ''} · ${over ? penAfter(1) : 'NO PENALTY'}`}</button></div>`;
    };
    const pk = `${di}.pu`, pconf = App.confirmComp === pk, puCost = up ? PK().reduce((a, k) => a + PT()[k].up.cost, 0) : 0;
    const upBar = `<div class="kv"><span>BUILD NEW PARTS TO</span><span class="modes"><button class="chip ${up ? 'on' : ''}" data-compup="1">⚡ UPGRADED SPEC (+POWER, COSTS MONEY)</button><button class="chip ${!up ? 'on' : ''}" data-compup="0">STANDARD (FREE)</button></span></div>`;
    const puBtn = `<button class="btn ${pconf ? 'red' : 'dark'} sm full" data-comp="new" data-ck="pu" data-di="${di}" data-seat="${t.seat}" data-conf="${overNow ? pk : ''}" data-up="${up ? 1 : 0}" ${mine && t.money >= puCost ? '' : 'disabled'}>${pconf ? `TAP AGAIN: ALL FIVE NEW, ${penAfter(overNow)}` : `WHOLE NEW POWER UNIT (ALL 5 PARTS)${up ? ` ⚡ · ${money(puCost)}` : ''} · ${overNow ? penAfter(overNow) : 'NO PENALTY'}`}</button>`;
    if (grid) return `<div class="parc"><p class="hint">Going back to a part you already have is free. After qualifying every NEW part is a penalty, even if you have some left: 1 = 5 grid places, 2 = 10, 3 or more = pit lane start${now ? ', and the grid changes straight away' : ', served at the grand prix'}. It can't be undone.</p>${upBar}${PK().map(row).join('')}${puBtn}</div>`;
    return `<section class="panel"><h4>${esc(d.name)} <small>${esc(d.code)}${driverOwner(t.i, di) ? ` · ${esc(driverOwner(t.i, di))}` : ''}</small></h4>
      ${c.pen || c.pitlane ? `<div class="alert bad">PENALTY AT THE NEXT GRAND PRIX: ${c.pitlane ? 'PIT LANE START' : `${c.pen} GRID PLACES`} (${esc(c.notes.join(', '))})${c.over > 5 ? ` · THEN ${Sim.penText(c.over - 5).toUpperCase()} AT THE RACES AFTER` : ''}</div>` : ''}
      <div class="kv"><span>ENGINE MODE</span><span class="modes">${Object.entries(Sim.COMP_MODES).map(([k, x]) => `<button class="chip ${c.mode === k ? 'on' : ''}" data-comp="mode" data-cm="${k}" data-di="${di}" data-seat="${t.seat}" ${mine ? '' : 'disabled'}>${x.name.toUpperCase()}</button>`).join('')}</span></div>
      <div class="kv"><span>FAILURE RISK NEXT RACE</span><b class="${risk > 0.15 ? 'bad' : risk > 0.04 ? 'gold' : 'good'}">${risk < 0.01 ? 'VERY LOW' : `${Math.round(Math.min(0.95, risk) * 100)}%`}</b></div>
      ${power ? `<div class="kv"><span>UPGRADED PARTS FITTED</span><b class="good">⚡ +${power.toFixed(1)} POWER</b></div>` : ''}
      ${PK().map(row).join('')}
      ${puBtn}
    </section>`;
}
function hqComponents(t) {
  const m = S().meta || {}, alloc = m.alloc || 4, per = m.perRace || 13.3, up = App.compUp !== false;
  if (!okC(t)) return '<section class="panel"><p class="hint">Components arrive at the start of the season.</p></section>';
  return `<section class="panel"><h4>COMPONENT MANAGEMENT <small>${alloc} OF EACH PART PER CAR THIS SEASON · EACH LASTS ABOUT ${Sim.PART_LIFE} RACES</small></h4>
      <label class="kv chk"><span>LET THE ENGINEERS MANAGE PARTS (SWAPS, UPGRADES AND ENGINE MODE BEFORE EACH WEEKEND)</span><input type="checkbox" data-compauto="1" data-seat="${t.seat}" ${t.compAuto ? 'checked' : ''}></label>
      <div class="kv"><span>BUILD NEW PARTS TO</span><span class="modes"><button class="chip ${up ? 'on' : ''}" data-compup="1">⚡ UPGRADED SPEC (+POWER, COSTS MONEY)</button><button class="chip ${!up ? 'on' : ''}" data-compup="0">STANDARD (FREE)</button></span></div>
      <p class="hint">Five parts: ICE, turbocharger (TC), MGU-K, energy store (ES) and gearbox (GB). Each wears about ${per.toFixed(0)}% a race weekend (a third more on sprint weekends). Past 65% a part costs lap time; past 100% (about 7.5 races) it can fail. Swap between your own parts for free; new parts within the allocation are free. Beyond it: 1 new part = 5 grid places, 2 = 10, 3 or more = pit lane start. Every extra full power unit is its own pit lane start, served one race at a time. Upgraded-spec parts add power while they're fitted (ICE +2, TC +1, MGU-K +1, ES +0.8, GB +0.5), so a penalty can pay off. They are paid from the bank, not the car budget cap. You can also change parts on the starting grid, after qualifying: old parts are free there, but every new one is a penalty.</p></section>
    <div class="grid2">${compSeat(t, 0)}${compSeat(t, 1)}</div>`;
}

/* ---------- dashboard alerts: rules, retirements, parts, press, deals ---------- */
function dashAlerts(t) {
  const s = S(), m = s.meta || {}, out = [];
  if (s.round === 0 && (m.ruleChanges || []).length) out.push(`<section class="panel rules"><h4>NEW FOR SEASON ${s.season}: RULE CHANGES</h4>${m.ruleChanges.map((r) => `<div class="kv"><span><b>${esc(r.title)}</b></span><small>${esc(r.body)}</small></div>`).join('')}</section>`);
  if (s.round === 0 && (m.retiredNow || []).length) out.push(`<section class="panel"><h4>RETIREMENTS</h4>${m.retiredNow.map((x) => `<div class="kv"><span>👋 ${esc(x.name)} <small>${x.age} · ${esc(x.team)}</small></span><small>replaced by ${esc(x.by)}</small></div>`).join('')}</section>`);
  const warn = okC(t) ? t.comp.map((c, di) => ({ c, di, ks: PK().filter((k) => fitP(c, k).w >= 85 || fitP(c, k).dead) })).filter((x) => x.ks.length) : [];
  if (warn.length) out.push(`<section class="panel alertp"><h4>⚠ COMPONENTS</h4>${warn.map(({ c, di, ks }) => `<div class="kv"><span>${esc(t.drivers[di].name)}</span><b class="bad">${ks.map((k) => `${PT()[k].name} ${fitP(c, k).dead ? 'BROKEN' : Math.round(fitP(c, k).w) + '%'}`).join(' · ')}</b></div>`).join('')}<button class="btn dark sm" data-tab="drivers" data-dsubgo="comp">OPEN COMPONENT MANAGEMENT</button></section>`);
  const pr = pressCard(t, true); if (pr) out.push(pr);
  const inc = (s.deals || []).filter((x) => x.to === t.i && x.status === 'open');
  if (inc.length) out.push(`<section class="panel alertp"><h4>📨 DEAL OFFERS FOR YOU</h4>${inc.map((x) => dealLine(x, t)).join('')}</section>`);
  return out.length ? `<div class="alerts">${out.join('')}</div>` : '';
}
function pressCard(t, compact) {
  const s = S(), P = s.press && s.press[t.i];
  if (!P || (compact && P.ans != null)) return '';
  return `<section class="panel press"><h4>🎤 PRESS CONFERENCE · ${esc(t.name)}</h4>${P.by ? `<p class="hint by">${esc(P.by.charAt(0).toUpperCase() + P.by.slice(1))} asks:</p>` : ''}<p class="q">"${esc(P.q)}"</p>
    ${P.o.map((o, i) => `<button class="pressopt ${P.ans === i ? 'on' : ''}" data-press="${i}" data-seat="${t.seat}" ${P.ans != null ? 'disabled' : ''}><b>"${esc(o.txt)}"</b><small>${esc(o.eff)}</small></button>`).join('')}
    ${P.ans === -1 ? '<p class="hint">No comment.</p>' : P.ans == null ? '<p class="hint">Skip it and it counts as "no comment" when the next weekend starts.</p>' : ''}</section>`;
}
function dotdCard() {
  const s = S(), D = s.dotd;
  if (!D || D.round !== s.results.round) return '';
  const seats = seatsHere(), sh = (D.shares || []).slice().sort((a, b) => b.share - a.share);
  return `<section class="panel dotd"><h4>⭐ DRIVER OF THE DAY <small>FANS + YOUR VOTES · RESULT IN THE NEWS</small></h4>
    ${sh.map((c) => { const mineV = seats.filter((p) => D.votes[p.id] === c.id); return `<div class="dotdrow"><i class="sw" style="background:${c.color}"></i><b>${esc(c.name)}</b><small>P${c.grid} → P${c.pos}</small>
      <span class="mbar"><i style="width:${Math.round(c.share * 100)}%"></i></span><em>${Math.round(c.share * 100)}%</em>
      <span class="vb">${seats.map((p) => `<button class="chip ${D.votes[p.id] === c.id ? 'on' : ''}" data-dotd="${c.id}" data-seat="${p.id}">${D.votes[p.id] === c.id ? '✓ ' : ''}VOTE${seats.length > 1 ? ` · ${esc(p.name)}` : ''}</button>`).join('')}</span>${mineV.length ? '' : ''}</div>`; }).join('')}</section>`;
}
function awardsHTML(A) {
  if (!A || !A.length) return '';
  return `<section class="panel"><h4>🏆 SEASON AWARDS</h4><div class="awards">${A.map((a) => `<div class="award" style="--c:${a.color}"><small>${esc(a.title)}</small><b>${esc(a.who)}</b><span>${esc(a.team)}${a.owner ? ` · ${esc(a.owner)}` : ''}</span><em>${esc(a.txt)}</em></div>`).join('')}</div></section>`;
}

/* ---------- deals between players ---------- */
function dealState(t) {
  const s = S(), others = s.teams.filter((x) => x.owner && x.i !== t.i);
  App.deal = App.deal && others.some((x) => x.i === App.deal.to) ? App.deal : { to: others[0] ? others[0].i : null, give: null, get: null, cash: 0 };
  return App.deal;
}
function dealLine(x, t) {
  const s = S(), A = s.teams[x.from], B = s.teams[x.to], incoming = x.to === t.i;
  const what = x.give != null ? `${esc(x.giveName)} ⇄ ${esc(x.getName)}` : '';
  const cash = x.cash ? `${x.cash > 0 ? `${esc(A.short)} pays` : `${esc(B.short)} pays`} ${money(Math.abs(x.cash))}` : '';
  return `<div class="deal"><span><i class="sw" style="background:${A.color}"></i><b>${esc(A.name)}</b> → <i class="sw" style="background:${B.color}"></i><b>${esc(B.name)}</b>: ${[what, cash].filter(Boolean).join(' · ')}${x.note ? ` <small>"${esc(x.note)}"</small>` : ''}</span>
    ${x.status !== 'open' ? `<b class="${x.status === 'accepted' ? 'good' : 'bad'}">${x.status.toUpperCase()}</b>` : incoming ? `<span><button class="btn green sm" data-dealans="${x.id}" data-yes="1" data-seat="${t.seat}">ACCEPT</button><button class="btn dark sm" data-dealans="${x.id}" data-yes="0" data-seat="${t.seat}">DECLINE</button></span>` : `<span><b class="gold">WAITING</b><button class="chip" data-dealans="${x.id}" data-withdraw="1" data-seat="${t.seat}">WITHDRAW</button></span>`}</div>`;
}
function dealsPanel(t) {
  const s = S(), others = s.teams.filter((x) => x.owner && x.i !== t.i);
  const mineDeals = (s.deals || []).filter((x) => x.from === t.i || x.to === t.i).slice().reverse();
  if (!others.length) return `<section class="panel"><h4>PLAYER DEALS</h4><p class="hint">Deals are between players. Nobody else is running a team in this game.</p></section>`;
  const D = dealState(t), B = s.teams[D.to];
  const chip = (f, v, label) => `<button class="chip ${D[f] === v ? 'on' : ''}" data-dl="${f}" data-dv="${v == null ? '' : v}">${label}</button>`;
  return `<section class="panel"><h4>PLAYER DEALS <small>SWAP DRIVERS WITH ANOTHER PLAYER, WITH CASH EITHER WAY, OR JUST SEND MONEY</small></h4>
    <div class="ofrow"><span class="ofl">WITH</span>${others.map((x) => chip('to', x.i, `<i class="sw" style="background:${x.color}"></i>${esc(x.name)} <small>${esc(ownerName(x) || '')}</small>`)).join('')}</div>
    <div class="ofrow"><span class="ofl">YOU GIVE</span>${chip('give', null, 'NO DRIVER')}${t.drivers.map((d, i) => chip('give', i, `${esc(d.name)} · OVR ${Sim.ovrOf(d)}`)).join('')}</div>
    <div class="ofrow"><span class="ofl">YOU GET</span>${chip('get', null, 'NO DRIVER')}${B.drivers.map((d, i) => chip('get', i, `${esc(d.name)} · OVR ${Sim.ovrOf(d)}`)).join('')}</div>
    <div class="ofrow"><span class="ofl">CASH</span><button class="chip" data-dl="cash" data-dv="${D.cash - 5}">−5</button><button class="chip" data-dl="cash" data-dv="${D.cash - 1}">−1</button><b>${D.cash > 0 ? `YOU PAY ${money(D.cash)}` : D.cash < 0 ? `THEY PAY YOU ${money(-D.cash)}` : 'NO CASH'}</b><button class="chip" data-dl="cash" data-dv="${D.cash + 1}">+1</button><button class="chip" data-dl="cash" data-dv="${D.cash + 5}">+5</button></div>
    <div class="odds"><small>${(D.give == null) !== (D.get == null) ? '<span class="bad">Drivers move as a swap: pick one of yours and one of theirs.</span>' : 'They see the offer on their dashboard and in this tab, and can accept or decline.'}</small>
      <button class="btn red sm" data-dealsend="1" data-seat="${t.seat}" ${(D.give == null) !== (D.get == null) || (D.give == null && !D.cash) || (D.cash > 0 && t.money < D.cash) ? 'disabled' : ''}>SEND OFFER</button></div>
    ${(t.dealLog || []).map((x) => `<div class="kv"><span>${x.ok ? '✅' : '❌'} ${esc(x.msg)}</span></div>`).join('')}
    ${mineDeals.length ? `<h4 style="margin-top:12px">OFFERS</h4>${mineDeals.map((x) => dealLine(x, t)).join('')}` : ''}</section>`;
}

/* ---------- team stats ---------- */
// which season to look at: this one, or any finished one
function seasonPick(s) {
  const past = s.past || []; if (!past.length) return '';
  const on = past.some((p) => p.s === App.statS) ? App.statS : s.season;
  return `<div class="modes seasonpick">${past.map((p) => p.s).concat([s.season]).map((n) => `<button class="chip ${n === on ? 'on' : ''}" data-statseason="${n}">SEASON ${n}${n === s.season ? ' · NOW' : ''}</button>`).join('')}</div>`;
}
// a season finished before race histories were kept: the totals are all there is
function oldStats(t, rec) {
  const x = rec.teams[t.i], tile = (l, v) => (v == null ? '' : `<div class="stile"><small>${l}</small><b>${v}</b></div>`), NAME = { win: '🥇 WIN', p2: '🥈 P2', p3: '🥉 P3', pole: '⏱ POLE' }, by = {};
  for (const y of (x && x.list) || []) (by[y.gp] = by[y.gp] || []).push(y);
  return `<section class="panel"><h4>TEAM STATS · ${esc(t.name)} <small>SEASON ${rec.s}</small></h4>${seasonPick(S())}
    ${x ? `<div class="stiles">${tile('CHAMPIONSHIP', x.pos ? `P${x.pos}` : null)}${tile('POINTS', x.pts)}${tile('WINS', x.wins)}${tile('PODIUMS', x.pods)}${tile('POLES', x.poles)}</div>` : ''}
    <p class="hint">${x ? 'Season totals only: race-by-race numbers were not being kept back then. Every season from now on is saved in full.' : 'This team was not on the grid that season.'}</p></section>
  ${Object.keys(by).length ? `<section class="panel"><h4>PODIUMS &amp; POLES</h4>${Object.entries(by).map(([gp, L]) => `<div class="kv"><span>${esc(gp)}</span><b>${L.map((y) => `${NAME[y.k]} ${esc(y.code)}`).join(' · ')}</b></div>`).join('')}</section>` : ''}`;
}
function hqStats(t) {
  const s = S(), rec = (s.past || []).find((p) => p.s === App.statS && p.s !== s.season) || null, old = rec && rec.teams[t.i];
  if (rec && (rec.part || !old)) return oldStats(t, rec);
  const H = (rec ? Sim.pastHistory(rec) : s.history || []).filter((h) => h.rows && h.rows[0] && typeof h.rows[0] === 'object');
  const rows = H.flatMap((h) => h.rows.filter((r) => r.ti === t.i).map((r) => ({ ...r, gp: TRACKS[h.ti].gp })));
  const fin = rows.filter((r) => !r.st), pits = rows.flatMap((r) => r.pit || []);
  const avg = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : null);
  const st = t.stats || {}, pos = old ? old.pos : s.teams.slice().sort((a, b) => b.points - a.points).findIndex((x) => x.i === t.i) + 1;
  const D = old ? old.d.map((d) => d.c) : t.drivers.map((d) => d.code);
  const tile = (l, v, c = '') => `<div class="stile"><small>${l}</small><b class="${c}">${v}</b></div>`;
  const codes = [...new Set(rows.map((r) => r.code))];
  const per = codes.map((c) => { const rs = rows.filter((r) => r.code === c), f = rs.filter((r) => !r.st); return { c, n: rs.length, pts: rs.reduce((a, r) => a + r.pts, 0), w: f.filter((r) => r.pos === 1).length, pod: f.filter((r) => r.pos <= 3).length, best: f.length ? Math.min(...f.map((r) => r.pos)) : null, ag: avg(rs.map((r) => r.q || r.g)), af: avg(f.map((r) => r.pos)), dnf: rs.filter((r) => r.st).length, pa: rs.reduce((a, r) => a + (r.pa || 0), 0), led: rs.reduce((a, r) => a + (r.led || 0), 0), poles: rs.filter((r) => r.q === 1).length }; });
  let h2hQ = [0, 0], h2hR = [0, 0];
  for (const h of H) { const [a, b] = [0, 1].map((di) => h.rows.find((r) => r.ti === t.i && r.di === di)); if (!a || !b) continue; if ((a.q || 99) < (b.q || 99)) h2hQ[0]++; else h2hQ[1]++; if (a.pos < b.pos) h2hR[0]++; else h2hR[1]++; }
  const comps = okC(t) ? t.comp.map((c) => PK().map((k) => `${PT()[k].name} ${c.parts[k].length}`).join(' ')).join(' | ') : '';
  const ledger = t.ledger || [], earned = ledger.reduce((a, l) => a + (l.prize || 0) + (l.sponsors || 0) + (l.bonus || 0) + (l.obj || 0), 0), spent = ledger.reduce((a, l) => a + (l.spent || 0), 0);
  const maxPts = Math.max(1, ...H.map((h) => h.rows.filter((r) => r.ti === t.i).reduce((a, r) => a + r.pts, 0)));
  const car = t.career || {};
  return `<section class="panel"><h4>TEAM STATS · ${esc(t.name)} <small>SEASON ${rec ? rec.s : s.season} · ${H.length} ${H.length === 1 ? 'GRAND PRIX' : 'GRANDS PRIX'}</small></h4>${seasonPick(s)}
    <div class="stiles">${tile('CHAMPIONSHIP', (old || {}).dsq ? `P${pos} · DSQ` : `P${pos}`)}${tile('POINTS', old ? old.pts : t.points)}${tile('WINS', fin.filter((r) => r.pos === 1).length)}${tile('PODIUMS', fin.filter((r) => r.pos <= 3).length)}${tile('POLES', rows.filter((r) => r.q === 1).length)}
      ${tile('POINTS FINISHES', fin.filter((r) => r.pos <= 10).length)}${tile('DNFS', rows.filter((r) => r.st).length, rows.filter((r) => r.st).length > 2 ? 'bad' : '')}${tile('PART FAILURES', rows.filter((r) => r.comp).length)}${tile('FASTEST LAPS', rows.filter((r) => r.fl).length)}${tile('OVERTAKES', rows.reduce((a, r) => a + (r.pa || 0), 0))}
      ${tile('AVG GRID', avg(rows.map((r) => r.q || r.g))?.toFixed(1) ?? '-')}${tile('AVG FINISH', avg(fin.map((r) => r.pos))?.toFixed(1) ?? '-')}${tile('PLACES GAINED', fin.reduce((a, r) => a + ((r.g || 0) - r.pos), 0))}${tile('PIT STOPS', pits.length)}${tile('AVG STOP', avg(pits)?.toFixed(2) ?? '-')}
      ${tile('FASTEST STOP', pits.length ? Math.min(...pits).toFixed(2) : '-')}${tile('SLOW STOPS', pits.filter((x) => x > 4.5).length)}${tile('TIME PENALTIES', `${rows.reduce((a, r) => a + (r.pen || 0), 0)} s`)}${tile('GRID PENALTIES', old ? old.grid : st.gridPens || 0)}${tile('DRIVER OF THE DAY', old ? old.dotd : st.dotd || 0)}${tile('LAPS LED', rows.reduce((a, r) => a + (r.led || 0), 0))}${tile('GRAND SLAMS', old ? old.slam : t.drivers.reduce((a, d) => a + (d.slamsS || 0), 0))}${tile('HAT-TRICKS', old ? old.hat : t.drivers.reduce((a, d) => a + (d.hatS || 0), 0))}${tile('REPUTATION', `${old ? old.rep : Math.round(Sim.repOf(t))}/100`)}</div></section>
  <div class="grid2">
    <section class="panel"><h4>DRIVERS</h4><div class="tscroll"><table class="stt"><thead><tr><th>DRIVER</th><th>RACES</th><th>PTS</th><th>WINS</th><th>PODS</th><th>POLES</th><th>BEST</th><th>AVG QUALI</th><th>AVG FINISH</th><th>DNF</th><th>PASSES</th><th>LAPS LED</th></tr></thead><tbody>
      ${per.map((x) => `<tr><td><b>${esc(x.c)}</b></td><td>${x.n}</td><td>${x.pts}</td><td>${x.w}</td><td>${x.pod}</td><td>${x.poles}</td><td>${x.best ? 'P' + x.best : '-'}</td><td>${x.ag?.toFixed(1) ?? '-'}</td><td>${x.af?.toFixed(1) ?? '-'}</td><td>${x.dnf}</td><td>${x.pa}</td><td>${x.led}</td></tr>`).join('') || '<tr><td colspan="12">No races yet.</td></tr>'}</tbody></table></div>
      <div class="kv"><span>TEAMMATE HEAD-TO-HEAD · QUALIFYING</span><b>${esc(D[0])} ${h2hQ[0]} – ${h2hQ[1]} ${esc(D[1])}</b></div>
      <div class="kv"><span>TEAMMATE HEAD-TO-HEAD · RACE</span><b>${esc(D[0])} ${h2hR[0]} – ${h2hR[1]} ${esc(D[1])}</b></div></section>
    <section class="panel"><h4>CAR &amp; MONEY</h4>
      <div class="kv"><span>AERO / POWER / RELIABILITY${old ? ' AT THE END' : ''}</span><b>${(old || t).aero} / ${(old || t).power} / ${(old || t).rel}</b></div>
      ${old ? '' : `<div class="kv"><span>PARTS USED (CAR 1 | CAR 2, ALLOCATION ${(s.meta || {}).alloc || '-'})</span><b>${comps || '-'}</b></div>`}
      <div class="kv"><span>MONEY IN ${old ? 'THAT' : 'THIS'} SEASON</span><b class="good">+${money(old ? old.inn : earned)}</b></div>
      <div class="kv"><span>SPENT ON THE TEAM</span><b>${money(old ? old.out : spent)}</b></div>
      <div class="kv"><span>BUDGET CAP USED</span><b>${money((old || t).capCar || 0)} CAR · ${money((old || t).capDrv || 0)} DRIVERS</b></div>
      <h4 style="margin-top:12px">CAREER</h4>
      <div class="kv"><span>SEASONS</span><b>${car.seasons || 0} COMPLETED</b></div>
      <div class="kv"><span>TITLES</span><b class="gold">${car.titles || 0} DRIVERS' · ${car.ctitles || 0} CONSTRUCTORS'</b></div>
      <div class="kv"><span>WINS · PODIUMS · POINTS</span><b>${car.wins || 0} · ${car.podiums || 0} · ${car.points || 0}</b></div>
      <div class="kv"><span>BEST CHAMPIONSHIP FINISH</span><b>${car.best && car.best < 99 ? 'P' + car.best : '-'}</b></div></section>
  </div>
  <section class="panel"><h4>RACE BY RACE</h4><div class="rbr">${H.map((h) => { const rs = h.rows.filter((r) => r.ti === t.i).sort((a, b) => a.di - b.di), pts = rs.reduce((a, r) => a + r.pts, 0);
    return `<div class="rb"><span class="pb"><i style="height:${(pts / maxPts) * 100}%;background:${t.color}"></i></span><b>${pts}</b><small>${esc(TRACKS[h.ti].gp.replace(' GP', ''))}</small>${rs.map((r) => `<em class="${r.st ? 'bad' : r.pos <= 3 ? 'good' : ''}">${esc(r.code)} ${r.st ? 'DNF' : 'P' + r.pos}</em>`).join('')}</div>`; }).join('') || '<p class="hint">Stats fill in after the first grand prix.</p>'}</div></section>`;
}

/* ---------- hall of fame ---------- */
function hqHall() {
  const s = S(), hof = s.hof || [], m = s.meta || {};
  const tally = {};
  const ppl = (e) => (e.players || []).filter((p, i, a) => p.pos && a.findIndex((q) => q.pos && q.name === p.name) === i);
  for (const e of hof) for (const p of ppl(e)) {
    const x = (tally[p.name] = tally[p.name] || { name: p.name, seasons: 0, wcc: 0, wdc: 0, best: 99 });
    x.seasons++; if (p.pos) x.best = Math.min(x.best, p.pos);
    if (e.cons.owner === p.name) x.wcc++; if (e.champ.owner === p.name) x.wdc++;
  }
  const lead = Object.values(tally).sort((a, b) => b.wcc + b.wdc - (a.wcc + a.wdc) || a.best - b.best);
  return `<section class="panel"><h4>🏛 HALL OF FAME <small>EVERY SEASON PLAYED ON THE HOST'S DEVICE</small></h4>
    ${lead.length ? `<table class="cal"><thead><tr><th>PLAYER</th><th>SEASONS</th><th>CONSTRUCTORS' TITLES</th><th>DRIVERS' TITLES</th><th>BEST FINISH</th></tr></thead><tbody>${lead.map((x) => `<tr><td><b>${esc(x.name)}</b></td><td>${x.seasons}</td><td class="gold">${x.wcc}</td><td class="gold">${x.wdc}</td><td>${x.best < 99 ? 'P' + x.best : '-'}</td></tr>`).join('')}</tbody></table>` : '<p class="hint">Finish a season to get the first entry in the hall of fame.</p>'}</section>
    ${hof.map((e) => `<section class="panel hofe"><h4>${e.year} · SEASON ${e.season} <small>${new Date(e.at).toLocaleDateString()}</small></h4>
      <div class="kv"><span>🏆 DRIVERS' CHAMPION</span><b><i class="sw" style="background:${e.champ.color}"></i>${esc(e.champ.name)} <small>${esc(e.champ.team)}${e.champ.owner ? ` · ${esc(e.champ.owner)}` : ''} · ${e.champ.pts} PTS</small></b></div>
      <div class="kv"><span>🏆 CONSTRUCTORS' CHAMPION</span><b><i class="sw" style="background:${e.cons.color}"></i>${esc(e.cons.team)} <small>${e.cons.owner ? esc(e.cons.owner) + ' · ' : ''}${e.cons.pts} PTS</small></b></div>
      ${ppl(e).length ? `<div class="kv"><span>PLAYERS</span><b>${ppl(e).map((p) => `${esc(p.name)} P${p.pos || '-'}`).join(' · ')}</b></div>` : ''}
      <div class="kv"><span>AWARDS</span><small>${(e.awards || []).map((a) => `${esc(a.title)}: <b>${esc(a.who)}</b>`).join(' · ')}</small></div></section>`).join('')}
    ${(m.retired || []).length ? `<section class="panel"><h4>LEGENDS WHO RETIRED IN THIS CAREER</h4>${m.retired.map((x) => `<div class="kv"><span>${esc(x.name)} <small>${x.age} · last drove for ${esc(x.team)}</small></span><b>${x.titles ? `${x.titles}× CHAMPION · ` : ''}${x.wins} WINS · ${x.pts} PTS</b></div>`).join('')}</section>` : ''}`;
}

/* ---------- replays ---------- */
const RP = { sess: 0, clip: 0, t: null, playing: true, rate: 0.5, all: true, raf: null, cam: {}, last: 0, reel: false, done: false, again: false, todo: null, wipeAt: -1e9, card: null, seen: '' };
const RP_KIND = { start: '🚦', finish: '🏁', lead: '👑', pass: '↗', divebomb: '💥', duel: '⚔', restart: '🟢', contact: '💢', crash: '💥', spin: '🌀', fail: '🔥', puncture: '🛞' };
const RP_AGAIN = ['lead', 'divebomb', 'contact', 'crash', 'finish'];                     // shown a second time, close up and slower
const RP_WIPE = 620;                                                                    // ms: the sweep between two clips
// what the commentator says: before the moment, then after it
const RP_SAY = {
  start: [['The grid is set. Lights out any second!', 'Twenty-two cars, one first corner.'], ['GO GO GO! Everyone dives for turn one!', 'They launch! Elbows out into the first corner!']],
  finish: [['{a} can see the flag!', 'Last few corners for {a}. Just bring it home!'], ['{a} WINS IT! What a drive!', 'There it is! {a} takes the chequered flag!']],
  lead: [['{a} is hunting {b} down for the lead!', '{b} is defending the lead with everything!'], ['{a} TAKES THE LEAD!', 'New leader! {a} is through!']],
  pass: [['{a} is all over the back of {b}!', '{a} gets a tow from {b}. Here it comes!'], ['{a} makes it stick!', 'Lovely move! {a} is through!']],
  divebomb: [['{a} looks miles back... surely not?', '{b} thinks he is safe here.'], ['WHERE DID THAT COME FROM?! {a} sends it!', 'Straight down the inside! {a}, that is outrageous!']],
  duel: [['{a} and {b}, nose to tail!', 'Neither of these two wants to back off.'], ['Side by side! {b} hangs on!', 'Wheel to wheel, and nobody lifts!']],
  restart: [['Safety car in. {a} controls the pace.', 'Tyres are cold. This is where it gets messy.'], ['{a} floors it! We are racing again!', 'And they are away again!']],
  contact: [['{a} is getting very close to {b}...', 'There is not much room here.'], ['CONTACT! They touch!', 'Oh, that is contact! Bits of car everywhere!']],
  crash: [['Keep your eyes on {a} here.', '{a} is right on the limit.'], ['{a} IS IN THE WALL!', 'Huge moment! {a} is out of the race!']],
  spin: [['{a} is pushing hard on those tyres.', 'Watch the rear of {a}...'], ['{a} LOSES IT! Round he goes!', 'He has spun it! {a} throws away seconds!']],
  fail: [['Something does not sound right for {a}.', '{a} has been told to manage the car.'], ['Heartbreak for {a}!', 'No power! It is all over for {a}!']],
  puncture: [['{a} is complaining about a vibration.', 'Look at that tyre on {a}...'], ['PUNCTURE! {a} has to limp back!', 'The tyre has let go on {a}!']],
};
function rpName(c, id) {
  const x = c.cars.find((y) => y.id === id); if (!x) return 'the other car';
  const t = S().teams[x.ti], d = t && t.drivers.find((y) => y.code === x.code);
  return d ? d.name.split(' ').slice(1).join(' ') || d.name : x.code;
}
function rpSay(c, after) {
  const L = (RP_SAY[c.k] || RP_SAY.pass)[after ? 1 : 0];
  return L[Math.floor(c.t0) % L.length].split('{a}').join(rpName(c, c.focus[0])).split('{b}').join(rpName(c, c.focus[1]));
}
function rpSessions() { return (S().replays || []).slice().sort((a, b) => (a.kind === 'gp') - (b.kind === 'gp')); }
const rpAfter = (c) => RP.t != null && RP.t >= c.t0 - 0.2;
const rpCardOn = () => !!(RP.card && performance.now() < RP.card.until);
// the full programme shows the 14 best moments, in race order: the start and the finish, then drama first and no endless duels
function reelClips(sess) {
  const W = { start: 99, finish: 99, lead: 9, crash: 8, contact: 7, divebomb: 7, restart: 6, fail: 6, spin: 5, puncture: 5, pass: 5, duel: 4 }, n = {};
  const L = sess.clips.map((c, i) => { n[c.k] = (n[c.k] || 0) + 1; return { i, w: (W[c.k] || 4) + (c.pri || 0) * 0.3 - (n[c.k] - 1) * 0.8 }; });
  return L.sort((a, b) => b.w - a.w).slice(0, 14).map((x) => x.i).sort((a, b) => a - b);
}
function rpTitle(c, sess) { const L = RP.reel ? reelClips(sess) : null; return `${RP_KIND[c.k] || ''} ${L && L.includes(RP.clip) ? `${L.indexOf(RP.clip) + 1}/${L.length} · ` : ''}LAP ${c.lap} · ${esc(c.title)}`; }
// the lower third: who is fighting whom, and the commentary
function rpLower(c) {
  const who = c.focus.slice(0, 2).map((id) => { const x = c.cars.find((y) => y.id === id), t = x && S().teams[x.ti]; return x ? `<span class="rpwho" style="border-left:4px solid ${t ? t.color : '#888888'}">${esc(rpName(c, id)).toUpperCase()}</span>` : ''; }).join(c.focus.length > 1 ? '<em>VS</em>' : '');
  return `${RP.again ? '<div class="rpagain">🔁 SLOW-MOTION REPLAY</div>' : ''}<div class="rpnames">${who}</div><p>🎙 ${esc(rpSay(c, rpAfter(c)))}</p>`;
}
function hqReplays() {
  const ss = rpSessions();
  if (!ss.length) { stopReplay(); return '<section class="panel"><h4>▶ REPLAYS</h4><p class="hint">Race highlights show up here after each race: the start, overtakes, lead changes, contact, spins, failures and the finish.</p></section>'; }
  RP.sess = Math.min(RP.sess, ss.length - 1);
  const sess = ss[RP.sess], clips = sess.clips;
  RP.clip = Math.min(RP.clip, Math.max(0, clips.length - 1));
  const c = clips[RP.clip];
  setTimeout(startReplay, 0);
  RP.seen = '';
  return `<div class="grid21 rpwrap"><section class="panel"><h4>▶ ${esc(sess.gp)}${sess.kind === 'sprint' ? ' SPRINT' : ''} <small>${clips.length} HIGHLIGHTS</small></h4>
      <button class="btn ${RP.reel ? 'dark' : 'green'} full reelbtn" data-rpreel="1">${RP.reel ? '■ STOP FULL HIGHLIGHTS' : '🎬 WATCH FULL RACE HIGHLIGHTS'}</button>
      ${ss.length > 1 ? `<div class="modes" style="margin-bottom:8px">${ss.map((x, i) => `<button class="chip ${i === RP.sess ? 'on' : ''}" data-rpsess="${i}">${x.kind === 'sprint' ? 'SPRINT' : 'GRAND PRIX'}</button>`).join('')}</div>` : ''}
      <div class="rpstage"><canvas id="rpcv"></canvas><div class="rptitle" id="rptitle">${c ? rpTitle(c, sess) : ''}</div><div class="rplow" id="rplow">${c ? rpLower(c) : ''}</div><div class="rpgap" id="rpgap"></div><div class="rpwipe" id="rpwipe"></div><div class="rpcard ${rpCardOn() ? 'on' : ''}" id="rpcard">${rpCardOn() ? RP.card.html : ''}</div><div class="rpbar"><i id="rpprog"></i></div></div>
      <div class="rpctl">
        <button class="btn dark sm" data-rpnav="-1">⏮</button>
        <button class="btn ${RP.playing ? 'dark' : 'green'} sm" data-rpplay="1">${RP.playing ? '❚❚ PAUSE' : '▶ PLAY'}</button>
        <button class="btn dark sm" data-rpnav="1">⏭</button>
        <button class="btn dark sm" data-rpre="1">↺ REPLAY</button>
        <span class="modes">${[[0.25, 'SLOW-MO'], [0.5, '½×'], [1, '1×']].map(([r, l]) => `<button class="chip ${RP.rate === r ? 'on' : ''}" data-rprate="${r}">${l}</button>`).join('')}</span>
        <label class="eng"><input type="checkbox" data-rpall="1" ${RP.all ? 'checked' : ''}> PLAY ALL</label>
      </div></section>
    <section class="panel"><h4>HIGHLIGHTS</h4><div class="rplist">${clips.map((x, i) => `<button class="rpitem ${i === RP.clip ? 'on' : ''}" data-rpclip="${i}"><span>${RP_KIND[x.k] || '▶'}</span><b>${esc(x.title)}</b><small>LAP ${x.lap}</small></button>`).join('')}</div></section></div>`;
}
// the full race highlights: one programme of every clip in race order, with a title card, lap captions and the podium
function rpCard(html, ms) { RP.card = { until: performance.now() + ms, html }; const el = document.getElementById('rpcard'); if (el) { el.innerHTML = html; el.classList.add('on'); } }
function reelIntro(sess) {
  return `<div class="ri"><small>${sess.kind === 'sprint' ? 'SPRINT' : 'GRAND PRIX'} · ${sess.laps} LAPS</small><h2>${esc(sess.gp).toUpperCase()}</h2><b>RACE HIGHLIGHTS</b></div>`;
}
function reelOutro(sess) {
  const pod = sess.pod || [];
  return `<div class="ri"><small>${esc(sess.gp).toUpperCase()} · CLASSIFICATION</small>${pod.map((d, i) => `<div class="rpod"><span>${['🥇', '🥈', '🥉'][i]}</span><i style="background:${d.color}"></i><b>${esc(d.name)}</b><em>${esc(d.team)}</em></div>`).join('')}
    ${sess.fl ? `<p class="rfl">⏱ Fastest lap: <b>${esc(sess.fl.code)}</b> ${esc(sess.fl.t)}</p>` : ''}</div>`;
}
// a car's place between two samples: a curve through them that never overshoots, so its speed changes gradually
function rpPos(T, P, i, t) {
  const n = T.length, h = Math.max(0.01, T[i + 1] - T[i]), u = Sim.clamp((t - T[i]) / h, 0, 1), d = (P[i + 1] - P[i]) / h;
  const slope = (j) => (j < 0 || j > n - 2 ? d : (P[j + 1] - P[j]) / Math.max(0.01, T[j + 1] - T[j]));
  const mix = (a, b) => (a * b <= 0 ? 0 : (2 * a * b) / (a + b)), m0 = mix(slope(i - 1), d), m1 = mix(d, slope(i + 1)), u2 = u * u, u3 = u2 * u;
  return P[i] * (2 * u3 - 3 * u2 + 1) + m0 * h * (u3 - 2 * u2 + u) + P[i + 1] * (3 * u2 - 2 * u3) + m1 * h * (u3 - u2);
}
function rpCarsAt(c, t) {
  const T = c.frames.t, n = T.length;
  let i = 0; while (i < n - 2 && T[i + 1] < t) i++;
  const cars = c.cars.map((x) => { const pr = rpPos(T, c.frames.p[x.id], i, t), out = x.out != null && t >= x.out; return { ...x, name: x.code, st: out ? 'dnf' : 'run', outFor: out ? t - x.out : 0, rpr: pr, damage: 0, drs: false }; });
  cars.slice().sort((a, b) => b.rpr - a.rpr).forEach((x, k) => { x.pos = k + 1; });
  return cars;
}
// slow motion eases in towards the big moment and back out again
function rpRate(c, t) {
  if (c.k === 'start') return 1;
  const u = Sim.clamp((Math.abs(t - c.t0) - 1.2) / 3.5, 0, 1), lo = c.k === 'finish' ? 0.5 : 0.38;
  return lo + (1 - lo) * u * u * (3 - 2 * u);
}
const rpFollow = (c) => (c.k === 'start' ? c.focus.concat(c.cars.slice(2, 4).map((x) => x.id)) : c.focus.slice(0, 2));
const rpClose = (c, again) => (again ? 52 : ['start', 'restart'].includes(c.k) ? 30 : c.focus.length > 1 ? 40 : 34);
// the gap between the two cars involved, in seconds
function rpGap(c, t, cars) {
  if (c.focus.length < 2 || c.k === 'start') return '';
  const a = cars.find((x) => x.id === c.focus[0]), b = cars.find((x) => x.id === c.focus[1]);
  if (!a || !b || a.st !== 'run' || b.st !== 'run') return '';
  const T = c.frames.t, P = c.frames.p[b.id], v = (P[P.length - 1] - P[0]) / Math.max(1, T[T.length - 1] - T[0]), g = v > 0 ? (a.rpr - b.rpr) / v : 0;
  return Math.abs(g) < 0.06 ? 'SIDE BY SIDE' : `${esc(a.code)} ${g > 0 ? '+' : '−'}${Math.abs(g).toFixed(1)}s`;
}
// the clip after this one (null = that was the last)
function rpNext(sess) {
  const L = RP.reel ? reelClips(sess).filter((i) => i > RP.clip) : RP.clip < sess.clips.length - 1 ? [RP.clip + 1] : [];
  return L.length ? L[0] : null;
}
// moves the replay on to this moment; says what to draw (null = nothing to show)
function rpStep(now) {
  const sess = rpSessions()[RP.sess], c = sess && sess.clips[RP.clip];
  if (!c) return null;
  const T = c.frames.t, t1 = T[T.length - 1], small = RP.reel && !RP_AGAIN.includes(c.k) && c.k !== 'start';      // in the full programme the smaller moments get a shorter run-up
  const t0 = small ? Math.max(T[0], c.t0 - 8) : T[0], dt = Sim.clamp((now - RP.last) / 1000, 0, 0.1);
  RP.last = now;
  let snap = false;
  if (RP.t == null || RP.t < t0 || RP.t > t1 + 2) { RP.t = t0; RP.again = false; RP.todo = null; snap = true; }
  if (RP.todo && now - RP.wipeAt >= RP_WIPE / 2) {                    // the screen is covered: change the picture
    const k = RP.todo; RP.todo = null; snap = true;
    if (k === 'next') { RP.clip = rpNext(sess); RP.t = null; return rpStep(now); }
    RP.again = k === 'again'; RP.t = RP.again ? Math.max(t0, c.t0 - 2.8) : t0;
  }
  const cardOn = rpCardOn(), v = Sim.SIM_RATE * RP.rate * (RP.again ? 0.45 : rpRate(c, RP.t));
  if (RP.playing && !cardOn && !RP.done) RP.t += dt * v;
  const end = RP.again ? Math.min(t1, c.t0 + 2.6) : t1;
  if (RP.playing && !RP.todo && !RP.done && RP.t >= end - (v * RP_WIPE) / 2000) {     // nearly over: start the sweep while the cars are still moving
    if (!RP.again && RP.reel && RP_AGAIN.includes(c.k)) RP.todo = 'again';
    else if ((RP.all || RP.reel) && rpNext(sess) != null) RP.todo = 'next';
    else if (RP.reel) { RP.done = true; rpCard(reelOutro(sess), 1e9); }
    else RP.todo = 'loop';
    if (RP.todo) RP.wipeAt = now;
  }
  const tt = Math.min(RP.t, t1), cars = rpCarsAt(c, tt), w = (now - RP.wipeAt) / RP_WIPE, e = (x) => x * x * (3 - 2 * x);
  return { c, sess, t: tt, cars, cardOn: cardOn || RP.done, prog: Sim.clamp((tt - t0) / Math.max(1, t1 - t0), 0, 1), gap: rpGap(c, tt, cars),
    wipe: w >= 0 && w < 1 ? (w < 0.5 ? e(w * 2) - 1 : e(w * 2 - 1)) : null, key: `${c.id}|${RP.again}|${rpAfter(c)}`,
    opts: { replay: true, t: tt, fx: c.fx, speed: 1, follow: rpFollow(c), close: rpClose(c, RP.again), rcam: RP.cam, snap, phase: 'race' } };
}
function rpSound(c, r) {
  const after = rpAfter(c), id = `${c.id}|${RP.again}`;
  if (after && RP.heard !== id && RP.playing && r.t - c.t0 < 1) { RP.heard = id; if (Snd.on) { const k = { pass: 'pass', lead: 'pass', divebomb: 'pass', duel: 'pass', contact: 'crash', crash: 'crash', start: 'go', finish: 'cheer' }[c.k]; if (k && SFX[k]) SFX[k](); } }
}
function startReplay() {
  if (RP.raf || App.tab !== 'replays') return;
  RP.last = performance.now();
  const loop = (now) => {
    const $id = (x) => document.getElementById(x), cv = $id('rpcv');
    if (!cv || App.tab !== 'replays' || !S() || S().phase === 'race' || S().phase === 'quali') { RP.raf = null; return; }
    const r = rpStep(performance.now());
    if (!r) { RP.raf = null; return; }
    drawMap(cv, r.sess.ti, r.cars, r.opts);
    rpSound(r.c, r);
    if (RP.seen !== r.key) {                                       // new clip, new caption: only the words change, the page stays as it is
      RP.seen = r.key;
      const a = $id('rptitle'), b = $id('rplow'); if (a) a.innerHTML = rpTitle(r.c, r.sess); if (b) b.innerHTML = rpLower(r.c);
      document.querySelectorAll('.rpitem').forEach((x) => { const on = +x.dataset.rpclip === RP.clip; if (on && !x.classList.contains('on')) { const p = x.parentElement; p.scrollTo({ top: x.offsetTop - p.offsetTop - p.clientHeight / 2 + 20, behavior: 'smooth' }); } x.classList.toggle('on', on); });
    }
    const cel = $id('rpcard'); if (cel && cel.classList.contains('on') !== r.cardOn) { if (r.cardOn) cel.innerHTML = RP.card.html; cel.classList.toggle('on', r.cardOn); }
    const g = $id('rpgap'); if (g && g.textContent !== r.gap && now - (RP.gapAt || 0) > 180) { RP.gapAt = now; g.textContent = r.gap; g.style.visibility = r.gap ? 'visible' : 'hidden'; }
    const wp = $id('rpwipe'); if (wp) wp.style.transform = `translateX(${r.wipe == null ? -130 : r.wipe * 130}%) skewX(-12deg)`;
    const pb = $id('rpprog'); if (pb) pb.style.width = `${r.prog * 100}%`;
    RP.raf = requestAnimationFrame(loop);
  };
  RP.raf = requestAnimationFrame(loop);
}
function stopReplay() { if (RP.raf) cancelAnimationFrame(RP.raf); RP.raf = null; }
// how long a clip runs in the season review, in seconds
function clipTime(c, rate) { const T = c.frames.t; let s = 0; for (let t = T[0]; t < T[T.length - 1]; t += 0.25) s += 0.25 / (Sim.SIM_RATE * rate * rpRate(c, t)); return s; }

const LIVERY_PRESETS = [
  { name: 'Midnight Neon', pattern: 'stripes', body: '#0d0d1a', accent: '#00f0ff', accent2: '#ff2bd6' },
  { name: 'Sky & Sunset', pattern: 'fade', body: '#3aa0ff', accent: '#ff8a3d', accent2: '#ffd23f' },
  { name: 'Racing Green', pattern: 'band', body: '#0b4d2c', accent: '#f2e8c9', accent2: '#c9a34e' },
  { name: 'Chrome Arrow', pattern: 'chevron', body: '#c9ced6', accent: '#1a1a1a', accent2: '#e10600', finish: 'chrome' },
  { name: 'Carbon Black', pattern: 'split', body: '#121212', accent: '#2b2b2b', accent2: '#ffd400' },
  { name: 'Tropical', pattern: 'fade', body: '#00b38a', accent: '#ffe14d', accent2: '#ff4f8b' },
  { name: 'Ocean Wave', pattern: 'wave', body: '#0a2a5c', accent: '#2fd6ff', accent2: '#ffffff' },
  { name: 'Starfield', pattern: 'stars', body: '#0b0b24', accent: '#ffe14d', accent2: '#7b5cff', finish: 'pearl' },
  { name: 'Urban Camo', pattern: 'camo', body: '#3a3f44', accent: '#5c6268', accent2: '#1d2124', finish: 'matte' },
  { name: 'Desert Camo', pattern: 'camo', body: '#c2a679', accent: '#8a6f45', accent2: '#e6d2a8', finish: 'matte' },
  { name: 'Paint Splash', pattern: 'splatter', body: '#f4f4f6', accent: '#ff2bd6', accent2: '#00c2ff' },
  { name: 'Diamond Pearl', pattern: 'diamond', body: '#f2eef7', accent: '#c7b8e6', accent2: '#5b3fa8', finish: 'pearl' },
  { name: '70s Retro', pattern: 'retro', body: '#f2e8c9', accent: '#d9481c', accent2: '#2a5a8a' },
  { name: 'Lava', pattern: 'flames', body: '#1a0c08', accent: '#ff5a1f', accent2: '#ffd23f' },
  { name: 'Ice', pattern: 'fade', body: '#e8f6ff', accent: '#8fd6ff', accent2: '#2f6fd6', finish: 'pearl' },
  { name: 'Toxic', pattern: 'lightning', body: '#111111', accent: '#8cff2b', accent2: '#e8ff5a' },
  { name: 'Royal Purple', pattern: 'pinstripe', body: '#3d1a6e', accent: '#c9a34e', accent2: '#f2e8c9', finish: 'pearl' },
  { name: 'Bubblegum', pattern: 'halves', body: '#ff8fc8', accent: '#8fd6ff', accent2: '#ffffff' },
  { name: 'Gold Rush', pattern: 'band', body: '#111111', accent: '#d4af37', accent2: '#f7e7a6', finish: 'chrome' },
  { name: 'Full Chrome', pattern: 'classic', body: '#c9ced6', accent: '#8b9099', accent2: '#ffffff', finish: 'chrome' },
];
// one-off special editions for each real team: colour schemes inspired by famous one-off liveries (no team or sponsor logos)
const TEAM_LIVERIES = {
  RBR: [
    { name: 'Rising Sun White', pattern: 'sash', body: '#f4f4f6', accent: '#d7182a', accent2: '#1b2a6b' },
    { name: 'Neon Strip', pattern: 'stars', body: '#101935', accent: '#ff2bd6', accent2: '#c9ced6', finish: 'pearl' },
    { name: 'Miami Pastel', pattern: 'fade', body: '#162a5c', accent: '#ff8fc8', accent2: '#59d0ff' },
    { name: 'Fan Graffiti', pattern: 'splatter', body: '#1b2450', accent: '#ffcc00', accent2: '#e10600' },
    { name: 'Matte Stealth', pattern: 'classic', body: '#0f1a3a', accent: '#c8102e', accent2: '#ffcc00', finish: 'matte' },
  ],
  MCL: [
    { name: 'Chrome Papaya', pattern: 'halves', body: '#c9ced6', accent: '#ff8000', accent2: '#1a1a1a', finish: 'chrome' },
    { name: 'Retro Red & White', pattern: 'split', body: '#f4f4f4', accent: '#d40d1d', accent2: '#111111' },
    { name: 'Black Papaya', pattern: 'arrow', body: '#111111', accent: '#ff8000', accent2: '#47c7fc' },
    { name: 'Papaya Wave', pattern: 'wave', body: '#ff8000', accent: '#47c7fc', accent2: '#111111' },
    { name: 'Pearl Papaya', pattern: 'classic', body: '#ff8000', accent: '#1a1a1a', accent2: '#ffffff', finish: 'pearl' },
  ],
  MER: [
    { name: 'Silver Arrow', pattern: 'arrow', body: '#c4c9d0', accent: '#00d2be', accent2: '#111111', finish: 'chrome' },
    { name: 'Black Arrow', pattern: 'arrow', body: '#111214', accent: '#00d2be', accent2: '#c4c9d0' },
    { name: 'Teal Fade', pattern: 'fade', body: '#1a1a1a', accent: '#00a19b', accent2: '#c4c9d0' },
    { name: 'Diamond Silver', pattern: 'diamond', body: '#c4c9d0', accent: '#111111', accent2: '#00d2be' },
    { name: '1950s Silver', pattern: 'classic', body: '#d9dde2', accent: '#b0b5bb', accent2: '#111111', finish: 'chrome' },
  ],
  FER: [
    { name: 'Miami Blue', pattern: 'stripes', body: '#dc0000', accent: '#2fa8ff', accent2: '#0a3d91' },
    { name: 'Monza Yellow', pattern: 'band', body: '#dc0000', accent: '#ffe500', accent2: '#111111' },
    { name: 'Vegas White', pattern: 'halves', body: '#f4f4f4', accent: '#dc0000', accent2: '#111111' },
    { name: 'Heritage Burgundy', pattern: 'pinstripe', body: '#7b0d1e', accent: '#f2e8c9', accent2: '#ffe500', finish: 'pearl' },
    { name: 'Rosso Matte', pattern: 'classic', body: '#b00000', accent: '#111111', accent2: '#ffffff', finish: 'matte' },
  ],
  WIL: [
    { name: 'Sky & Orange', pattern: 'gulf', body: '#8ec5e8', accent: '#ff7a00', accent2: '#1b2a6b' },
    { name: 'Heritage Navy', pattern: 'stripes', body: '#0b1f4d', accent: '#ffffff', accent2: '#e10600' },
    { name: "'90s White & Gold", pattern: 'retro', body: '#f4f4f4', accent: '#0b3d91', accent2: '#ffd400' },
    { name: 'Electric Blue', pattern: 'lightning', body: '#005aff', accent: '#00e0ff', accent2: '#111111' },
  ],
  RB: [
    { name: 'Street Art', pattern: 'splatter', body: '#f4f4f6', accent: '#1e41ff', accent2: '#ff2bd6' },
    { name: 'Midnight Wave', pattern: 'wave', body: '#0c1d5c', accent: '#ffffff', accent2: '#ff2b2b' },
    { name: 'Miami Sunset', pattern: 'fade', body: '#ff5f8a', accent: '#2fd6ff', accent2: '#ffffff' },
  ],
  ALP: [
    { name: 'Pink Edition', pattern: 'split', body: '#f78fc6', accent: '#0d2a7a', accent2: '#ffffff' },
    { name: 'Yellow Heritage', pattern: 'band', body: '#ffd400', accent: '#111111', accent2: '#ffffff' },
    { name: 'Blue & Pink', pattern: 'chevron', body: '#0d2a7a', accent: '#f78fc6', accent2: '#00a3ff' },
  ],
  HAA: [
    { name: 'Black & Gold', pattern: 'pinstripe', body: '#111111', accent: '#c9a34e', accent2: '#f2e8c9' },
    { name: 'Retro Red & White', pattern: 'sash', body: '#f4f4f4', accent: '#d7182a', accent2: '#111111' },
    { name: 'Stealth Camo', pattern: 'camo', body: '#2b2f33', accent: '#4a4f55', accent2: '#e10600', finish: 'matte' },
  ],
  AMR: [
    { name: 'Green & Lime', pattern: 'stripes', body: '#00594f', accent: '#cedc00', accent2: '#ffffff' },
    { name: 'Gold Rush Green', pattern: 'retro', body: '#0b3b30', accent: '#c9a34e', accent2: '#f2e8c9', finish: 'pearl' },
    { name: 'Matte Emerald', pattern: 'classic', body: '#004d3a', accent: '#cedc00', accent2: '#111111', finish: 'matte' },
  ],
  AUD: [
    { name: 'Titanium & Red', pattern: 'split', body: '#b5b9bd', accent: '#e10600', accent2: '#111111', finish: 'chrome' },
    { name: 'Black Titanium', pattern: 'diamond', body: '#1a1a1a', accent: '#b5b9bd', accent2: '#e10600' },
    { name: 'Neon Green', pattern: 'lightning', body: '#111111', accent: '#52e252', accent2: '#ffffff' },
  ],
  CAD: [
    { name: 'Stars & Stripes', pattern: 'stars', body: '#0a2e6e', accent: '#ffffff', accent2: '#d7182a' },
    { name: 'Black Chrome', pattern: 'chevron', body: '#111111', accent: '#c9ced6', accent2: '#ffffff', finish: 'chrome' },
    { name: 'White Edition', pattern: 'retro', body: '#f4f4f4', accent: '#111111', accent2: '#c9a34e' },
  ],
};
const teamLiveries = (t) => (t && !t.custom && TEAM_LIVERIES[t.short]) || [];
const presetOf = (t, key) => { const [g, i] = String(key).split(':'); return g === 'g' ? LIVERY_PRESETS[+i] : (TEAM_LIVERIES[g] || [])[+i]; };
/* ===================== sound =====================
   Everything is synthesised live with Web Audio (no sound files): the engine note of the car the camera follows
   (revs and gear changes from where it is on the lap), the start lights, team radio beeps, pit guns, the safety car
   alarm, crowd noise, the chequered flag and a podium fanfare. 🔊 in the top bar mutes it. */
const Snd = { on: store.get('boxbox.sound') !== '0', ctx: null, eng: null, seenFeed: 0, lastLight: 0, lastSC: false, lastPit: {}, rev: 0.3 };
function sctx() {
  if (!Snd.on) return null;
  if (!Snd.ctx) {
    try { const A = window.AudioContext || window.webkitAudioContext; Snd.ctx = new A(); Snd.out = Snd.ctx.createGain(); Snd.out.gain.value = 0.55; Snd.out.connect(Snd.ctx.destination); }
    catch (e) { Snd.on = false; return null; }
  }
  if (Snd.ctx.state === 'suspended') Snd.ctx.resume();
  return Snd.ctx;
}
function noiseBuf(ac) { if (Snd.nb) return Snd.nb; const b = ac.createBuffer(1, ac.sampleRate * 2, ac.sampleRate), d = b.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1; return (Snd.nb = b); }
function tone(f, dur, { type = 'sine', vol = 0.2, at = 0, slide = null, attack = 0.005 } = {}) {
  const ac = sctx(); if (!ac) return;
  const t0 = ac.currentTime + at, o = ac.createOscillator(), g = ac.createGain();
  o.type = type; o.frequency.setValueAtTime(f, t0); if (slide) o.frequency.exponentialRampToValueAtTime(slide, t0 + dur);
  g.gain.setValueAtTime(0, t0); g.gain.linearRampToValueAtTime(vol, t0 + attack); g.gain.exponentialRampToValueAtTime(0.0008, t0 + dur);
  o.connect(g); g.connect(Snd.out); o.start(t0); o.stop(t0 + dur + 0.05);
}
function noise(dur, { f = 1000, q = 1, vol = 0.2, at = 0, type = 'bandpass', swell = false, f2 = null } = {}) {
  const ac = sctx(); if (!ac) return;
  const t0 = ac.currentTime + at, src = ac.createBufferSource(), bp = ac.createBiquadFilter(), g = ac.createGain();
  src.buffer = noiseBuf(ac); src.loop = true; bp.type = type; bp.frequency.setValueAtTime(f, t0); if (f2) bp.frequency.exponentialRampToValueAtTime(f2, t0 + dur); bp.Q.value = q;
  g.gain.setValueAtTime(0, t0); g.gain.linearRampToValueAtTime(vol, t0 + (swell ? dur * 0.4 : 0.01)); g.gain.exponentialRampToValueAtTime(0.0008, t0 + dur);
  src.connect(bp); bp.connect(g); g.connect(Snd.out); src.start(t0); src.stop(t0 + dur + 0.05);
}
const SFX = {
  light: () => tone(880, 0.22, { type: 'square', vol: 0.12 }),
  go: () => { noise(2.4, { f: 400, q: 0.6, vol: 0.35, swell: true, type: 'lowpass', f2: 3000 }); noise(3.5, { f: 1200, q: 0.4, vol: 0.12, at: 0.2, swell: true }); },
  radio: () => { noise(0.06, { f: 2500, q: 2, vol: 0.12 }); tone(1046, 0.07, { type: 'square', vol: 0.06, at: 0.05 }); tone(1318, 0.09, { type: 'square', vol: 0.06, at: 0.13 }); },
  pit: () => { for (let i = 0; i < 4; i++) noise(0.18, { f: 3200 - i * 300, q: 3, vol: 0.18, at: 0.15 + i * 0.32 }); },
  sc: () => { for (let i = 0; i < 3; i++) { tone(740, 0.22, { type: 'triangle', vol: 0.12, at: i * 0.5 }); tone(587, 0.22, { type: 'triangle', vol: 0.12, at: i * 0.5 + 0.25 }); } },
  pass: () => tone(300, 0.35, { type: 'sawtooth', vol: 0.05, slide: 900 }),
  crash: () => { noise(0.5, { f: 200, q: 0.7, vol: 0.4, type: 'lowpass' }); noise(0.9, { f: 2500, q: 0.8, vol: 0.12, at: 0.05 }); },
  cheer: () => { noise(4.5, { f: 1500, q: 0.35, vol: 0.32, swell: true }); noise(4, { f: 600, q: 0.5, vol: 0.18, swell: true, at: 0.3 }); },
  fanfare: () => {                                                  // an original little brass fanfare for the podium
    const N = [[392, 0, 0.3], [523, 0.3, 0.3], [659, 0.6, 0.3], [784, 0.9, 0.8], [659, 1.7, 0.25], [784, 1.95, 1.2], [523, 3.2, 0.3], [659, 3.5, 0.3], [784, 3.8, 0.3], [1046, 4.1, 1.6]];
    for (const [f, at, d] of N) { tone(f, d, { type: 'sawtooth', vol: 0.06, at, attack: 0.04 }); tone(f / 2, d, { type: 'triangle', vol: 0.08, at, attack: 0.04 }); }
    [[262, 0.9], [349, 1.95], [392, 3.2], [523, 4.1]].forEach(([f, at]) => [1, 1.25, 1.5].forEach((m) => tone(f * m, 1.1, { type: 'triangle', vol: 0.035, at, attack: 0.08 })));
  },
  pop: () => { noise(0.08, { f: 900, q: 1, vol: 0.4, type: 'lowpass' }); noise(1.6, { f: 5000, q: 0.5, vol: 0.08, at: 0.05, swell: true }); },
};
// the engine note: a V6 hybrid buzz whose revs follow the car the camera is on (straights wind up through the gears,
// corners drop the revs); the rest of the field and the crowd are a low rumble underneath
function engineUpdate(v, live, phase) {
  const ac = Snd.on ? sctx() : null;
  const want = !!(ac && live && v && v.cars && (phase === 'race' || phase === 'quali') && !v.paused);
  if (!want) { if (Snd.eng) { const e = Snd.eng; e.g.gain.setTargetAtTime(0, e.ac.currentTime, 0.15); e.ng.gain.setTargetAtTime(0, e.ac.currentTime, 0.15); setTimeout(() => { try { e.o1.stop(); e.o2.stop(); e.n.stop(); } catch (x) { /* already stopped */ } }, 600); Snd.eng = null; } return; }
  if (!Snd.eng) {
    const o1 = ac.createOscillator(), o2 = ac.createOscillator(), lp = ac.createBiquadFilter(), g = ac.createGain(), n = ac.createBufferSource(), nf = ac.createBiquadFilter(), ng = ac.createGain();
    o1.type = 'sawtooth'; o2.type = 'square'; lp.type = 'lowpass'; lp.Q.value = 3; g.gain.value = 0;
    o1.connect(lp); o2.connect(lp); lp.connect(g); g.connect(Snd.out);
    n.buffer = noiseBuf(ac); n.loop = true; nf.type = 'bandpass'; nf.frequency.value = 500; nf.Q.value = 0.5; ng.gain.value = 0; n.connect(nf); nf.connect(ng); ng.connect(Snd.out);
    o1.start(); o2.start(); n.start();
    Snd.eng = { ac, o1, o2, lp, g, n, ng };
  }
  const e = Snd.eng, now = ac.currentTime, t = viewT();
  let target = 0.25;
  const fc = v.cars.find((c) => c.id === (Cam.mode === 'me' ? (myCars()[0] || {}).id : Cam.target)) || v.cars[0];
  if (v.lights > 0) target = 0.28 + Math.random() * 0.12;            // revving on the grid
  else if (fc && fc.st === 'run') {
    const pr = phase === 'quali' ? qProgressCar(fc, t) : vProgress(fc, t), f = pr == null ? 0 : (((pr % 1) + 1) % 1);
    const P = Sim.energyProfile26(TRACKS[v.ti]), b = Math.min(P.B - 1, Math.floor(f * P.B)), k = P.kind[b];
    target = k === 1 ? 0.6 + 0.4 * (P.runPos[b] || 0) : k === 2 ? 0.35 : 0.5;
    if (fc.pit || v.sc) target = Math.min(target, 0.32);
  }
  Snd.rev += (target - Snd.rev) * 0.08;
  const gears = 8, x = Snd.rev * gears, gear = Math.min(gears, Math.floor(x) + 1), inGear = x - Math.floor(x);
  const rpm = 0.55 + 0.45 * inGear, f0 = 95 + rpm * 230 + gear * 6;
  e.o1.frequency.setTargetAtTime(f0, now, 0.03); e.o2.frequency.setTargetAtTime(f0 * 0.5, now, 0.03);
  e.lp.frequency.setTargetAtTime(500 + rpm * 1900, now, 0.05);
  e.g.gain.setTargetAtTime(0.045 + rpm * 0.03, now, 0.08);
  e.ng.gain.setTargetAtTime(phase === 'race' ? 0.03 : 0.015, now, 0.3);
}
// one-off sounds from what's happening: new team radio, my pit stops, the safety car, crashes, the flag
function soundEvents(s) {
  if (!Snd.on) return;
  const v = s.phase === 'race' ? s.race : null, mine = new Set(myCars().map((c) => c.id)), myT = new Set(myTeams().map((t) => t.i));
  if (v && v.lights > 0) { const n = Math.min(5, Math.floor((5.2 - v.lights) / 0.8) + 1); if (n > Snd.lastLight && n <= 5) { SFX.light(); Snd.lastLight = n; } }
  else if (v && Snd.lastLight === 5) { SFX.go(); Snd.lastLight = 6; }
  if (!v) Snd.lastLight = 0;
  if (v && v.cars) {
    const scNow = !!(v.sc || v.vsc); if (scNow && !Snd.lastSC) SFX.sc(); Snd.lastSC = scNow;
    for (const c of v.cars) if (mine.has(c.id) && c.pit && Snd.lastPit[c.id] !== c.lap) { Snd.lastPit[c.id] = c.lap; SFX.pit(); }
  }
  const fd = s.feed || []; let newest = Snd.seenFeed;
  for (const f of fd) {
    if (!(f.id > Snd.seenFeed)) continue; newest = Math.max(newest, f.id);
    if (Snd.seenFeed === 0) continue;                                // don't replay the backlog on join
    if (f.k === 'radio' || (f.to != null && myT.has(f.to))) SFX.radio();
    else if (/CHEQUERED FLAG/.test(f.txt)) SFX.cheer();
    else if (/crashed out|IN THE WALL|CONTACT!/.test(f.txt)) SFX.crash();
  }
  Snd.seenFeed = newest || Snd.seenFeed || 1;
}
function soundBtn() { return `<button class="ib snd" data-act="sound" title="${Snd.on ? 'Mute' : 'Sound on'}">${Snd.on ? '🔊' : '🔇'}</button>`; }

// helmet drawing (side view), used in the designer, the driver cards, the podium and the season review
let helmetN = 0;
function helmetOf(t, d) { return (d && d.helmet) || Sim.defaultHelmet(t || {}, d || {}); }
function helmetSVG(H, size = 64, extra = '') {
  const id = 'hm' + ++helmetN, c1 = H.c1, c2 = H.c2, c3 = H.c3;
  const pat = {
    stripe: `<rect x="0" y="36" width="100" height="9" fill="${c2}"/><rect x="0" y="45" width="100" height="3" fill="${c3}"/>`,
    halo: `<path d="M0 0H100V26C70 18 35 18 0 30Z" fill="${c2}"/><path d="M0 30C35 18 70 18 100 26V30C70 22 35 22 0 34Z" fill="${c3}"/>`,
    split: `<path d="M0 0H62L28 80H0Z" fill="${c2}"/><path d="M62 0H68L34 80H28Z" fill="${c3}"/>`,
    chevron: `<path d="M8 40L34 18L60 40L60 50L34 28L8 50Z" fill="${c2}"/><path d="M8 54L34 32L60 54L60 60L34 38L8 60Z" fill="${c3}"/>`,
    flame: `<path d="M0 62C14 52 18 40 30 44C24 34 36 26 44 30C42 22 54 18 58 26C62 18 72 22 70 32C80 30 84 40 78 48C90 46 96 56 100 62V80H0Z" fill="${c2}"/><path d="M0 70C16 62 26 56 40 60C46 52 60 52 66 60C76 56 88 60 100 70V80H0Z" fill="${c3}"/>`,
    stars: `${[[22, 26, 7], [44, 16, 5], [34, 50, 6], [64, 58, 5], [16, 46, 4]].map(([x, y, r]) => `<path d="M${x} ${y - r}L${x + r * 0.3} ${y - r * 0.3}L${x + r} ${y}L${x + r * 0.3} ${y + r * 0.3}L${x} ${y + r}L${x - r * 0.3} ${y + r * 0.3}L${x - r} ${y}L${x - r * 0.3} ${y - r * 0.3}Z" fill="${c2}"/>`).join('')}<rect x="0" y="64" width="100" height="4" fill="${c3}"/>`,
    dots: `${Array.from({ length: 14 }, (_, i) => `<circle cx="${8 + (i % 5) * 13 + (Math.floor(i / 5) % 2) * 6}" cy="${18 + Math.floor(i / 5) * 14}" r="${3.4 - Math.floor(i / 5) * 0.6}" fill="${i % 3 ? c2 : c3}"/>`).join('')}`,
    wave: `<path d="M0 40C20 30 35 50 55 40C70 33 85 44 100 38V50C85 56 70 45 55 52C35 62 20 42 0 52Z" fill="${c2}"/><path d="M0 56C20 46 35 66 55 56C70 49 85 60 100 54V58C85 64 70 53 55 60C35 70 20 50 0 60Z" fill="${c3}"/>`,
  }[H.p] || '';
  return `<svg class="hsvg" ${extra} width="${size}" height="${Math.round(size * 0.8)}" viewBox="0 0 100 80" xmlns="http://www.w3.org/2000/svg"><defs><clipPath id="${id}"><path d="M8 56C6 28 26 6 54 6C80 6 96 24 96 48V60C96 67 91 72 84 72H22C14 72 9 66 8 56Z"/></clipPath>
    <linearGradient id="${id}g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fff" stop-opacity=".35"/><stop offset=".5" stop-color="#fff" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity=".35"/></linearGradient></defs>
    <g clip-path="url(#${id})"><rect width="100" height="80" fill="${c1}"/>${pat}<rect width="100" height="80" fill="url(#${id}g)"/></g>
    <path d="M8 56C6 28 26 6 54 6C80 6 96 24 96 48V60C96 67 91 72 84 72H22C14 72 9 66 8 56Z" fill="none" stroke="#000" stroke-opacity=".5" stroke-width="2"/>
    <path d="M54 30H94C95.5 35 96 40 96 46H62C56 46 52 40 54 30Z" fill="${H.v}" stroke="#000" stroke-opacity=".6" stroke-width="1.5"/><path d="M58 33H90" stroke="#fff" stroke-opacity=".35" stroke-width="2"/>
    <rect x="18" y="72" width="62" height="5" rx="2" fill="#111"/>
    ${H.n ? `<text x="30" y="64" font-family="Montserrat, sans-serif" font-weight="900" font-size="15" fill="${c3}" stroke="${c2}" stroke-width=".8">${H.n}</text>` : ''}</svg>`;
}
function curLivery() {
  const t = myTeams().find((x) => x.seat === App.seat) || myTeams()[0];
  return App.liv || (t && t.livery) || { pattern: 'classic', body: t ? t.body : '#e10600', accent: t ? t.accent : '#111111', accent2: t ? t.accent2 : '#ffffff' };
}
function hqLivery(t) {
  const L = curLivery();
  return `<div class="grid21"><section class="panel"><h4>LIVERY DESIGNER</h4>
      <img class="livprev" src="${carImg(t.i, L)}" alt="">
      <div class="setting"><span>PATTERN</span>${Sim.LIVERY_PATTERNS.map((k) => `<button class="chip ${L.pattern === k ? 'on' : ''}" data-livpat="${k}">${k.toUpperCase()}</button>`).join('')}</div>
      <div class="setting"><span>COLOURS</span>${[['body', 'MAIN'], ['accent', 'SECOND'], ['accent2', 'DETAIL'], ['wing', 'WINGS']].map(([k, l]) => `<label class="col">${l}<input type="color" data-livcol="${k}" value="${L[k] || L.accent}"></label>`).join('')}</div>
      <div class="setting"><span>FINISH</span>${Sim.LIVERY_FINISH.map((k) => `<button class="chip ${(L.finish || 'gloss') === k ? 'on' : ''}" data-livfin="${k}">${k.toUpperCase()}</button>`).join('')}</div>
      <button class="btn green big full" data-livsave="1" data-seat="${t.seat}">SAVE LIVERY</button>
      <button class="btn dark full" data-livreset="1" data-seat="${t.seat}" style="margin-top:8px" ${!t.livery && !App.liv ? 'disabled' : ''}>RESET TO ORIGINAL LIVERY</button>
      <p class="hint">Your livery shows on track, in the lobby and on the podium for everyone in the room.</p></section>
    <section class="panel"><h4>SPECIAL LIVERIES</h4>
      ${teamLiveries(t).length ? `<div class="livgrp"><h5>${esc(t.name.toUpperCase())} SPECIAL EDITIONS</h5><div class="livgrid">${teamLiveries(t).map((p, i) => `<button class="preset" data-livpre="${t.short}:${i}"><img src="${carImg(t.i, p)}" alt=""><b>${esc(p.name)}</b></button>`).join('')}</div></div>` : ''}
      <div class="livgrp"><h5>ANY TEAM</h5><div class="livgrid">${LIVERY_PRESETS.map((p, i) => `<button class="preset" data-livpre="g:${i}"><img src="${carImg(t.i, p)}" alt=""><b>${esc(p.name)}</b></button>`).join('')}</div></div>
      <details class="livgrp"><summary>OTHER TEAMS' SPECIAL EDITIONS</summary>${Object.entries(TEAM_LIVERIES).filter(([k]) => k !== t.short).map(([k, ps]) => `<h5>${esc(((App.S.teams || []).find((x) => x.short === k && !x.custom) || { name: k }).name.toUpperCase())}</h5><div class="livgrid">${ps.map((p, i) => `<button class="preset" data-livpre="${k}:${i}"><img src="${carImg(t.i, p)}" alt=""><b>${esc(p.name)}</b></button>`).join('')}</div>`).join('')}</details>
      <p class="hint">Colour schemes inspired by famous one-off liveries. No real team or sponsor logos.</p></section></div>
    ${helmetDesigner(t)}`;
}
function helmetDesigner(t) {
  const seats = myDriversIn(t), di = App.hdi != null && seats.some((x) => x.di === App.hdi) ? App.hdi : (seats[0] || { di: 0 }).di, d = t.drivers[di];
  const H = (App.helm && App.helm.di === di && App.helm.ti === t.i ? App.helm.h : null) || helmetOf(t, d);
  return `<section class="panel helmd"><h4>🪖 HELMET DESIGNER</h4>
    <div class="setting"><span>DRIVER</span>${seats.map(({ d: x, di: k }) => `<button class="chip ${k === di ? 'on' : ''}" data-hdi="${k}">${esc(x.name)}</button>`).join('')}</div>
    <div class="hgrid"><div class="hprev">${helmetSVG(H, 230, 'id="hprev"')}</div>
    <div><div class="setting"><span>DESIGN</span>${Sim.HELMET_PATTERNS.map((k) => `<button class="chip ${H.p === k ? 'on' : ''}" data-hpat="${k}">${k.toUpperCase()}</button>`).join('')}</div>
      <div class="setting"><span>COLOURS</span>${[['c1', 'BASE'], ['c2', 'MAIN STRIPE'], ['c3', 'DETAIL'], ['v', 'VISOR']].map(([k, l]) => `<label class="col">${l}<input type="color" data-hcol="${k}" value="${H[k]}"></label>`).join('')}
        <label class="col">NUMBER<input type="number" min="0" max="99" data-hnum="1" value="${H.n || 0}"></label></div>
      <button class="btn green big full" data-hsave="${di}" data-seat="${t.seat}">SAVE ${esc(d.name.toUpperCase())}'S HELMET</button>
      <p class="hint">Helmets show on the podium, in the season review and on the driver cards, for everyone in the room.</p></div></div></section>`;
}
function myDriversIn(t) { const cars = myCars().filter((c) => c.ti === t.i); return (cars.length ? cars : t.drivers.map((d, di) => ({ di }))).map((c) => ({ d: t.drivers[c.di], di: c.di })); }
function hqStaff(t) {
  return `<div class="grid21"><section class="panel"><h4>STAFF</h4>
    ${Object.entries(STAFF).map(([k, st]) => { const lv = t.staff[k] || 0; return `<div class="part staff">
      <div class="pn"><b>${st.name.toUpperCase()}</b><small>${(t.staffNames || {})[k] ? `${esc(t.staffNames[k])} · ` : ''}${st.desc}</small></div>
      <div class="pb">${bar(lv, 0, 5)}<small>${STAFF_LV[lv].toUpperCase()} · LEVEL ${lv} / 5 · WAGE ${money(Sim.staffWage(lv))}/RACE</small></div>
      <div class="sbtn"><button class="btn red" data-staff="${k}" data-dir="1" data-seat="${t.seat}" ${lv >= 5 || t.money < Sim.staffHire(lv) ? 'disabled' : ''}>${lv >= 5 ? 'MAXED' : `TRAIN UP ${money(Sim.staffHire(lv))}`}</button>
        <button class="btn dark sm" data-staff="${k}" data-dir="-1" data-seat="${t.seat}" ${lv <= 0 ? 'disabled' : ''}>DOWNSIZE</button></div></div>`; }).join('')}
    <p class="hint">Or sign someone better from the <b>MARKET</b> tab: new candidates every two races.</p>
    <h4 style="margin-top:16px">PIT CREW UPGRADES</h4>
    ${Object.entries(UPGRADES).filter(([, u]) => u.pit).map(([k, u]) => upgradeRow(t, k, u)).join('')}
    <p class="hint">Current pit stop: about ${(2.5 - ((t.on || {}).crew || 0) * 0.25 - ((t.on || {}).pitgear || 0) * 0.15 - (t.staff.pitchief || 0) * 0.1 + 0.2).toFixed(2)} s stationary.</p>
  </section><section class="panel"><h4>WAGE BILL</h4>${(() => { const f = Sim.finance(t); return `
    <div class="kv"><span>STAFF</span><b>${money(f.staffWages)}/RACE</b></div><div class="kv"><span>DRIVERS</span><b>${money(f.driverWages)}/RACE</b></div>
    <div class="kv"><span>TOTAL</span><b class="bad">${money(f.wages)}/RACE</b></div>${healthLine(t)}`; })()}
    <p class="hint">Hiring better people costs a fee up front and higher wages every race. Downsizing saves wages but weakens that department.</p></section></div>`;
}
function hqSponsors(t) {
  const titles = t.sponsors.filter((x) => x.kind === 'title').length, partners = t.sponsors.length - titles;
  const mult = 1 + 0.1 * (t.staff.commercial || 0);
  const card = (x, offer, i) => `<div class="spon ${x.kind}"><div><small>${x.kind === 'title' ? 'TITLE SPONSOR' : 'PARTNER'}</small><b>${esc(x.name)}</b></div>
    <div class="kv"><span>PER RACE</span><b class="good">${money(x.perRace * mult)}</b></div>
    <div class="kv"><span>BONUS: ${esc(x.bonus.txt)}</span><b class="gold">+${money(x.bonus.amt * mult)}</b></div>
    <div class="kv"><span>${offer ? 'CONTRACT' : 'RACES LEFT'}</span><b>${offer ? x.races : x.left} RACES</b></div>
    ${offer ? `<div class="kv"><span>SIGNING BONUS</span><b class="good">+${money(x.sign)}</b></div>
      <button class="btn green full" data-sign="${i}" data-seat="${t.seat}" ${(x.kind === 'title' ? titles >= 1 : partners >= 3) ? 'disabled' : ''}>${(x.kind === 'title' ? titles >= 1 : partners >= 3) ? 'NO FREE SLOT' : 'SIGN'}</button>`
      : `<button class="btn dark sm full" data-drop="${esc(x.name)}" data-seat="${t.seat}">END DEAL</button>`}</div>`;
  return `<section class="panel"><h4>CURRENT SPONSORS <small>${titles}/1 TITLE · ${partners}/3 PARTNERS${t.staff.commercial ? ` · COMMERCIAL DIRECTOR +${t.staff.commercial * 10}%` : ''}</small></h4>
    <div class="spgrid">${t.sponsors.length ? t.sponsors.map((x) => card(x, false)).join('') : '<p class="hint">No sponsors yet. Sign some offers below: they pay every race, plus a bonus when you hit their goal.</p>'}</div></section>
    <section class="panel"><h4>OFFERS <small>NEW OFFERS AFTER EVERY RACE · BETTER RESULTS BRING BIGGER OFFERS</small></h4>
    <div class="spgrid">${t.offers.length ? t.offers.map((x, i) => card(x, true, i)).join('') : '<p class="hint">No offers right now.</p>'}</div></section>`;
}
function healthLine(t) {
  const f = Sim.finance(t), cls = { EXCELLENT: 'good', HEALTHY: 'good', STABLE: 'mid', 'AT RISK': 'bad', CRITICAL: 'bad' }[f.label];
  return `<div class="kv"><span>FINANCIAL HEALTH</span><b class="${cls}">${f.label} · ${f.score}/100</b></div>`;
}
function hqFinances(t) {
  const f = Sim.finance(t), L = t.ledger || [], cls = { EXCELLENT: 'good', HEALTHY: 'good', STABLE: 'mid', 'AT RISK': 'bad', CRITICAL: 'bad' }[f.label];
  const sum = (k) => L.reduce((a, l) => a + (l[k] || 0), 0);
  return `<div class="grid3">
    <section class="panel"><h4>FINANCIAL HEALTH</h4><div class="health ${cls}"><b>${f.label}</b><span>${f.score}/100</span></div>
      <span class="mbar hbar"><i style="width:${f.score}%;background:${cls === 'good' ? 'var(--green)' : cls === 'mid' ? 'var(--gold)' : '#ff4f5e'}"></i></span>
      <div class="kv"><span>BALANCE</span><b class="${t.money < 0 ? 'bad' : 'good'}">${money(t.money)}</b></div>
      <div class="kv"><span>RACES OF WAGES IN THE BANK</span><b>${f.runway}</b></div>
      <div class="kv"><span>AVG PROFIT LAST 3 RACES</span><b class="${f.net >= 0 ? 'good' : 'bad'}">${f.net >= 0 ? '+' : ''}${money(f.net)}</b></div>
      <p class="hint">Health falls when wages eat your balance. Below zero you can't buy anything until money comes in.</p></section>
    <section class="panel"><h4>PER RACE</h4>
      <div class="kv"><span>SPONSOR BASE PAY</span><b class="good">+${money(f.sponsorBase * (1 + 0.1 * (t.staff.commercial || 0)))}</b></div>
      <div class="kv"><span>PRIZE MONEY</span><b class="good">+${money(3 + (t.tier ?? 5) * 0.35)} + 0.2M A POINT</b></div>
      <div class="kv"><span>STAFF WAGES</span><b class="bad">−${money(f.staffWages)}</b></div>
      <div class="kv"><span>DRIVER SALARIES</span><b class="bad">−${money(f.driverWages)}</b></div>
      <p class="hint">${S().settings.catchup !== false ? 'Catch-up budgets are on: slower teams get a bigger payment every race.' : ''} End of season: constructors' prize money from $45M for the champions down to $14M for last.</p></section>
    <section class="panel"><h4>THIS SEASON</h4>
      <div class="kv"><span>PRIZE MONEY</span><b class="good">+${money(sum('prize'))}</b></div>
      <div class="kv"><span>SPONSORS</span><b class="good">+${money(sum('sponsors') + sum('bonus'))}</b></div>
      <div class="kv"><span>TEAM GOALS</span><b class="good">+${money(sum('obj'))}</b></div>
      <div class="kv"><span>WAGES</span><b class="bad">−${money(sum('staff') + sum('drivers'))}</b></div>
      <div class="kv"><span>SPENT ON CAR, STAFF, TRAINING</span><b class="bad">−${money(sum('spent') + (t.spentRound || 0))}</b></div></section>
  </div>
  <section class="panel"><h4>RACE BY RACE</h4><table class="cal"><thead><tr><th>ROUND</th><th>PRIZE</th><th>SPONSORS</th><th>BONUSES</th><th>WAGES</th><th>SPENT</th><th>NET</th></tr></thead><tbody>
    ${L.length ? L.slice().reverse().map((l) => { const net = l.prize + l.sponsors + l.bonus + (l.obj || 0) - l.staff - l.drivers - (l.spent || 0); return `<tr><td>${l.r}</td><td>+${money(l.prize)}</td><td>+${money(l.sponsors)}</td><td>+${money(l.bonus + (l.obj || 0))}</td><td>−${money(l.staff + l.drivers)}</td><td>−${money(l.spent || 0)}</td><td class="${net >= 0 ? 'done' : 'bad'}">${net >= 0 ? '+' : ''}${money(net)}</td></tr>`; }).join('') : '<tr><td colspan="7">No races yet.</td></tr>'}
  </tbody></table></section>`;
}
function standingsTables(limit = 22) {
  const s = S();
  const drivers = s.teams.flatMap((t) => t.drivers.map((d, di) => ({ ...d, t, own: driverOwner(t.i, di) }))).sort((a, b) => b.points - a.points || b.wins - a.wins);
  const teams = s.teams.slice().sort((a, b) => b.points - a.points);
  return `<div class="grid2">
    <section class="panel"><h4>TEAM STANDINGS</h4>${teams.map((t, i) => `<div class="srow ${t.owner ? 'human' : ''}"><span class="p">${i + 1}</span><i class="sw" style="background:${t.color}"></i><b>${esc(t.name)}</b><small>${t.owner ? esc(ownerName(t)) : ''}</small><span class="pts">${t.points} PTS</span></div>`).join('')}</section>
    <section class="panel"><h4>DRIVER STANDINGS</h4>${drivers.slice(0, limit).map((d, i) => `<div class="srow ${d.own ? 'human' : ''}"><span class="p">${i + 1}</span><i class="sw" style="background:${d.t.color}"></i><b>${esc(d.name)}</b><small>${d.own ? esc(d.own) : esc(d.t.short)}</small><span class="pts">${d.points} PTS</span></div>`).join('')}</section>
  </div>`;
}
function hqStandings() { return standingsTables() + `<section class="panel"><h4>${S().settings.mode === 'coop' ? 'PLAYERS VS AI' : 'PLAYERS'}</h4>${playersTable()}</section>`; }
function hqCalendar() {
  const s = S();
  return `<section class="panel"><h4>CALENDAR</h4><table class="cal"><thead><tr><th>ROUND</th><th>GRAND PRIX</th><th>CIRCUIT</th><th>EVENT</th><th>STATUS</th><th>WINNER</th></tr></thead><tbody>
    ${s.calendar.map((ti, i) => { const tr = TRACKS[ti], h = s.history.find((x) => x.round === i && x.ti === ti); const st = h || i < s.round ? 'DONE' : i === s.round ? 'NEXT' : 'PENDING'; return `<tr class="${st === 'NEXT' ? 'next' : ''}"><td>${String(i + 1).padStart(2, '0')}</td><td><b>${esc(tr.gp)}</b>${nightKind(ti) ? ` <span title="${NIGHT_TAG[nightKind(ti)]}">${nightKind(ti) === 'dusk' ? '🌅' : '🌙'}</span>` : ''}</td><td>${esc(tr.name)}</td><td>${Sim.raceLaps(tr, s.settings.dist)} LAPS</td><td class="${st.toLowerCase()}">${st}</td><td>${h ? `${esc(h.winner)} · ${esc(h.wteam)}` : ''}</td></tr>`; }).join('')}
  </tbody></table></section>`;
}

function forecastText(f) {
  if (f.wetStart) return `🌧️ WET TRACK AT THE START · ${f.pct}% CHANCE OF MORE RAIN`;
  return f.pct >= 50 ? `🌧️ ${f.pct}% CHANCE OF ${f.heavy ? 'HEAVY' : 'LIGHT'} RAIN AROUND LAP ${f.around}` : f.pct >= 20 ? `⛅ ${f.pct}% CHANCE OF RAIN, MAYBE AROUND LAP ${f.around}` : `☀️ DRY · ${f.pct}% CHANCE OF RAIN`;
}
function objectivesHTML() {
  const mine = myTeams(), seen = new Set();
  return mine.filter((t) => t.obj && !seen.has(t.i) && seen.add(t.i)).map((t) => `<div class="obj" style="--c:${t.color}"><span>🎯 TEAM GOAL${mine.length > 1 ? ` · ${esc(t.name)}` : ''}</span><b>${esc(t.obj.txt)}</b><small>BONUS ${money(t.obj.reward)}</small></div>`).join('');
}

function renderPrerace() {
  const s = S(), v = s.race, tr = TRACKS[v.ti];
  const mine = myCars();
  return `${topbar(`<b class="tname">${esc(tr.gp).toUpperCase()}</b>`)}
  <div class="page pre">
    <section class="panel"><h4>RACE STRATEGY</h4><div class="gp">${esc(tr.gp)}</div><div class="cn">${esc(tr.name)} · ${v.laps} LAPS</div>
      <canvas id="premap" class="premap"></canvas>
      <div class="forecast">${forecastText(v.forecast)}</div>${objectivesHTML()}</section>
    <section class="panel"><h4>STARTING GRID <small>🔒 RIVAL TYRES ARE SECRET UNTIL LIGHTS OUT</small></h4>
      <div class="gridlist">${v.cars.map((c) => { const t = s.teams[c.ti], own = driverOwner(c.ti, c.di); return `<div class="grow ${own ? 'human' : ''} ${mine.some((m) => m.id === c.id) ? 'me' : ''}"><span class="p">${c.pos}</span><i class="sw" style="background:${t.color}"></i><b>${c.code}</b>${c.pitlane ? '<em class="penb" style="white-space:nowrap" title="Starts from the pit lane">PIT</em>' : c.gridPen ? `<em class="penb" style="white-space:nowrap" title="${c.gridPen}-place grid penalty">−${c.gridPen}</em>` : `<small>${own ? esc(own) : esc(t.short)}</small>`}<span class="qt">${c.pos === 1 && c.q != null ? Sim.fmtLap(c.q) : c.qgap != null ? (c.qgap < 0 ? '−' : '+') + Math.abs(c.qgap).toFixed(3) : 'NO TIME'}</span>${tyreDot(mine.some((m) => m.id === c.id) ? c.tyre : null, 16)}</div>`; }).join('')}</div></section>
    <section class="panel"><h4>${v.kind === 'sprint' ? 'SPRINT: ' : ''}START TYRES &amp; FUEL</h4>
      ${mine.length ? mine.sort((a, b) => a.pos - b.pos).map((c) => { const need = v.laps * 1.5, f = c.fuel ?? need + 0.5, diff = f - need; return `<div class="drv" style="--c:${s.teams[c.ti].color}"><b>P${c.pos} ${esc(c.name)} <small>OVR ${c.ovr}${c.home ? ' · 🏠 HOME' : ''}</small></b><div class="tyrebig">${Object.keys(TYRES).map((k) => `<button class="tb-${k} ${c.tyre === k ? 'on' : ''}" data-tyre="${k}" data-car="${c.id}" data-seat="${c.seat}">${k}</button>`).join('')}</div>
        ${c.comp && c.comp.w ? `<div class="kv"><span>POWER UNIT</span><b class="${c.comp.max >= 95 ? 'bad' : c.comp.max >= 75 ? 'gold' : ''}">MOST WORN PART ${c.comp.max}% · ${Sim.COMP_MODES[c.comp.mode].name.toUpperCase()} MODE${c.comp.power ? ` · ⚡ +${c.comp.power} POWER` : ''}${c.comp.risk > 0.02 ? ` · ${Math.round(c.comp.risk * 100)}% FAILURE RISK` : ''}</b></div>` : ''}
        ${((tm) => (okC(tm) ? `<button class="btn dark sm full" data-parc="${c.id}">🔧 PARC FERMÉ: CHANGE ENGINE PARTS${c.pitlane ? ' · PIT LANE START' : c.gridPen ? ` · −${c.gridPen} PLACES` : ''} ${App.parc === c.id ? '▲' : '▼'}</button>${App.parc === c.id ? compSeat({ ...tm, seat: c.seat }, c.di, c) : ''}` : ''))(s.teams[c.ti])}
        <div class="fuel"><span>FUEL</span><button class="chip" data-fuelcar="${c.id}" data-dkg="-1" data-seat="${c.seat}">−1 kg</button><b>${f.toFixed(1)} kg</b><button class="chip" data-fuelcar="${c.id}" data-dkg="1" data-seat="${c.seat}">+1 kg</button>
          <small>${fuelPlan(f, v.laps)}</small></div></div>`; }).join('') : '<p>Spectating.</p>'}
      <p class="hint"><b>S</b> fastest, wears quickest · <b>M</b> ~0.5 s slower, lasts longer · <b>H</b> ~0.8 s slower, lasts longest. ${v.minStops === 0 ? 'Sprint: no mandatory pit stop, run it flat out.' : `Dry races: every car must pit ${v.minStops === 2 ? '<b>twice</b>' : 'at least once'} and use two dry compounds, or it's disqualified.`} <b>I</b>/<b>W</b> are for rain. <b>FUEL</b> per lap: PUSH ${Sim.FUEL.push} kg, BALANCED ${Sim.FUEL.normal}, CONSERVE ${Sim.FUEL.save}, safety car ${Sim.FUEL.sc}, VSC ${Sim.FUEL.vsc}. Every kg costs 0.035 s a lap, so start light and gamble on saving it. Come up short and the car lifts and coasts at the end.</p>
      ${readyButtons("I'M READY · LIGHTS OUT", 'READY · WAITING')}${readyList()}
    </section>
    ${v.kind !== 'sprint' ? predictHTML(v) : ''}
  </div>`;
}
// pre-race predictions: pick the podium. 5 pts for an exact spot, 2 for a podium finisher in the wrong spot, +5 for all three
function predictHTML(v) {
  const s = S(), me = seatsHere()[0], mine = me && (s.pred || {})[me.id];
  const byGrid = v.cars.slice().sort((a, b) => a.pos - b.pos), opt = (sel) => `<option value="-1">pick…</option>${byGrid.map((c) => `<option value="${c.id}" ${sel === c.id ? 'selected' : ''}>P${c.pos} ${esc(c.name)} (${esc(s.teams[c.ti].short)})</option>`).join('')}`;
  const others = Object.entries(s.pred || {}).map(([pid, ids]) => { const pl = s.players.find((x) => x.id === pid); return pl ? `<div class="kv"><span>${esc(pl.name)}</span><b>${ids.map((id) => esc((v.cars.find((c) => c.id === id) || {}).code || '?')).join(' · ')}</b></div>` : ''; }).join('');
  return `<section class="panel pred"><h4>🔮 PREDICT THE PODIUM <small>5 PTS EXACT SPOT · 2 PTS ON THE PODIUM · +5 PERFECT</small></h4>
    ${me ? `<div class="predsel">${['🥇 P1', '🥈 P2', '🥉 P3'].map((l, k) => `<label>${l}<select data-predpick="${k}">${opt(mine ? mine[k] : -1)}</select></label>`).join('')}
      <button class="btn ${mine ? 'dark' : 'red'} full" data-predslot="1" data-seat="${me.id}">${mine ? 'UPDATE PREDICTION' : 'LOCK IN PREDICTION'}</button></div>` : ''}
    ${others ? `<h5>PREDICTIONS IN</h5>${others}` : '<p class="hint">Nobody has predicted yet. Predictions lock when the lights go out.</p>'}
    ${Object.keys(s.predPts || {}).length ? `<p class="hint">Season so far: ${Object.entries(s.predPts).sort((a, b) => b[1] - a[1]).map(([n, x]) => `${esc(n)} ${x}`).join(' · ')}</p>` : ''}</section>`;
}

/* ---------- live screens: qualifying and the race ---------- */
function renderLive() {
  const root = $('#app'), s = S(), quali = s.phase === 'quali', v = quali ? s.quali : s.race;
  if (!quali) holdBoxCalls(v);
  const key = `${s.phase}-${s.round}`;
  if (App.built !== key) {
    App.built = key;
    camMode(myCars().length ? 'me' : 'tv');
    root.innerHTML = `
    <div class="live">
      <aside class="tower"><div class="twh">${quitBtn()}<button class="ib" data-act="standings" title="Standings">🏆</button>${soundBtn()}${s.code ? `<span class="room">ROOM <b>${esc(s.code)}</b></span>` : ''}</div>
        ${quali ? '' : '<div class="gapsel"><span>GAP</span>' + [['leader', 'LEADER'], ['ahead', 'AHEAD'], ['behind', 'BEHIND']].map(([k, l]) => `<button data-gapmode="${k}">${l}</button>`).join('') + '</div>'}
        <div id="tower"></div></aside>
      <main class="stage">
        <canvas id="map"></canvas>
        <div class="hud2" id="hud"></div>
        <div class="camctl"><button data-cam="out" title="Zoom out">−</button><button data-cam="in" title="Zoom in">+</button><button data-cam="me">MY CAR</button><button data-cam="tv">TV</button><button data-cam="leader">LEADER</button><button data-cam="fit">TRACK</button><button class="fsb" data-fs="1" title="Full screen, sideways">⛶</button></div>
        <div class="camlabel" id="camlabel" hidden></div>
        <canvas id="mini"></canvas>
        <div class="lights" id="lights" hidden></div><div class="banner" id="banner"></div>
        <div class="ticker" id="ticker"></div>
        <div class="battles" id="battles"></div>
        <div class="tv" id="tv"></div>
      </main>
      <aside class="side">${quali ? '<div class="sidetabs"><button data-side="controls">CONTROLS</button><button data-side="radio">📻 RADIO</button><button data-side="times">⏱ TIMES</button></div>' : '<div class="sidetabs"><button data-side="controls">CONTROLS</button><button data-side="mfd">MFD</button><button data-side="radio">📻 RADIO</button></div>'}<div id="mine"></div>
        <div class="feedbox"><div class="emotes">${['🔥', '😂', '😤', '🏁', '🐢', '👑'].map((e) => `<button data-emote="${e}">${e}</button>`).join('')}<input id="chat" maxlength="100" placeholder="Talk trash…"></div><ul id="feed"></ul></div>
      </aside>
    </div>`;
    $('#chat').onkeydown = (e) => { if (e.key === 'Enter' && e.target.value.trim()) { act({ t: 'chat', text: e.target.value }); e.target.value = ''; } };
    if (window.matchMedia && matchMedia('(max-width: 860px), (orientation: landscape) and (max-height: 520px)').matches) { const bt = $('#battles'), lv = root.querySelector('.live'); if (bt && lv) lv.insertBefore(bt, lv.querySelector('.side')); }
    if (Soft.on) $('#map').getContext('2d', { willReadFrequently: true });
    bindMapInput($('#map'));
    sidewaysHint();
  }
  document.querySelectorAll('[data-gapmode]').forEach((b) => b.classList.toggle('on', b.dataset.gapmode === App.gapMode));
  const tr = TRACKS[v.ti], t = viewT();
  const pauseBtn = `<button class="${v.paused ? 'on' : ''}" data-act="pause" title="Pause for everyone">${v.paused ? '▶' : '❚❚'}</button>`;
  const speeds = `<div class="hbox spd">${SPEEDS.map((x) => `<button class="${v.speed === x ? 'on' : ''}" data-speed="${x}">${x}x</button>`).join('')}${pauseBtn}</div>`;
  const wx = (() => {
    const now = `<span class="now">${v.w > 0.6 ? '🌧️' : v.w > 0.15 ? '🌦️' : '☀️'}<b>${Math.round(v.w * 100)}%</b><small>WET</small></span>`;
    const tT = v.temp != null ? `<span class="now ttemp" title="Track temperature: hotter = more tyre wear (about 1.2% per °C above 35°C)"><b class="${v.temp >= 45 ? 'hot' : v.temp <= 22 ? 'cold' : ''}">${v.temp}°</b><small>TRACK</small></span>` : '';
    if (quali) return `<div class="hbox wx">${now}${tT}</div>`;
    const W = s.race.forecast;
    const wp = v.wprof || [], secW = [0, 1, 2].map((k) => Math.max(...wp.slice(Math.round(k * 8 / 3), Math.round((k + 1) * 8 / 3)), 0));
    const local = wp.length && Math.max(...wp) > 0.15 && Math.min(...secW) < Math.max(...secW) - 0.3 ? `<span class="radar"><small>RADAR</small>${secW.map((x, k) => `<i class="${x > 0.6 ? 'hv' : x > 0.15 ? 'lt' : ''}">S${k + 1}</i>`).join('')}</span>` : '';
    return `<div class="hbox wx">${now}${tT}${local}${[3, 6, 9].map((k) => { const lap = v.lap + k, rainy = W && W.pct >= 50 && Math.abs(lap - W.around) <= 3; return `<span><small>+${k}L</small>${rainy ? '🌧️' : v.w > 0.15 ? '🌦️' : '☀️'}</span>`; }).join('')}</div>`;
  })();
  if (quali) {
    const left = v.flag - t, segPct = Sim.clamp(1 - left / (v.len || 1), 0, 1);
    setHTML($('#hud'), `<div class="hbox lapbox"><small>${v.segName}</small><b>${v.brk > 0 ? `0:${String(Math.ceil(v.brk)).padStart(2, '0')}` : left > 0 ? clock(left) : 'FLAG'}</b><i class="pbar"><i style="width:${(segPct * 100).toFixed(1)}%"></i></i></div>
      <div class="hbox flag ${v.brk > 0 ? 'wait' : left > 0 ? 'green' : 'chq'}">${v.brk > 0 ? 'STARTING' : left > 0 ? (v.keep ? `BOTTOM ${22 - v.keep} OUT` : 'POLE SHOOTOUT') : 'CHEQUERED'}</div>
      <div class="hbox gpb"><b>${esc(tr.gp)}</b><small>QUALIFYING${nightKind(TRACKS.indexOf(tr)) ? ` · ${nightKind(TRACKS.indexOf(tr)) === 'dusk' ? '🌅 SUNSET' : '🌙 NIGHT'}` : ''} · ${esc(tr.name)} · ROUND ${s.round + 1}/${s.calendar.length}</small></div>${wx}${speeds}`);
  } else {
    const lapPct = Sim.clamp((v.lap - 1 + (v.cars[0] ? (vProgress(v.cars[0], t) % 1) : 0)) / v.laps, 0, 1);
    const flag = v.over ? ['chq', 'CHEQUERED FLAG'] : v.sc ? ['sc', v.scCar === false ? 'SAFETY CAR DEPLOYED' : 'SAFETY CAR'] : v.vsc ? ['sc', 'VIRTUAL SAFETY CAR'] : v.lap >= v.laps ? ['final', 'FINAL LAP'] : v.countdown > 0 ? ['wait', 'FORMATION'] : ['green', 'GREEN FLAG'];
    const gl = v.lights > 0 ? Math.min(5, Math.floor((5.2 - v.lights) / 0.8) + 1) : 0;
    const gantry = v.lights > 0 || (v.lap === 0 && t < 4) ? `<div class="gantry ${v.lights > 0 ? '' : 'out'}">${[1, 2, 3, 4, 5].map((k) => `<i class="${k <= gl ? 'on' : ''}"><b></b><b></b></i>`).join('')}<span>${v.lights > 0 ? '' : 'LIGHTS OUT AND AWAY WE GO!'}</span></div>` : '';
    setHTML($('#hud'), `${gantry}<div class="hbox lapbox"><small>LAP</small><b>${Math.max(1, v.lap)}<span>/${v.laps}</span></b><i class="pbar"><i style="width:${(lapPct * 100).toFixed(1)}%"></i></i></div>
      <div class="hbox flag ${flag[0]}">${flag[1]}</div>
      <div class="hbox gpb"><b>${esc(tr.gp)}</b><small>${nightKind(TRACKS.indexOf(tr)) ? `${NIGHT_TAG[nightKind(TRACKS.indexOf(tr))]} · ` : ''}${esc(tr.name)} · ROUND ${s.round + 1}/${s.calendar.length} · ${Sim.degClass(tr).toUpperCase()} TYRE WEAR</small></div>${wx}${speeds}`);
  }
  const mineIds = new Set(myCars().map((c) => c.id));
  if (quali) {
    let rows = '';
    v.cars.forEach((c, i) => {
      const tm = s.teams[c.ti], own = driverOwner(c.ti, c.di);
      if (v.keep && i === v.keep && c.active) rows += `<div class="cut">DROP ZONE</div>`;
      const st = !c.active ? `<em class="ko">Q${c.elim}</em>` : c.leg === 'fly' ? '<em class="fly">⏱</em>' : c.leg === 'out' ? '<em>OUT</em>' : c.leg === 'in' ? '<em>IN</em>' : '<em class="pitb">PIT</em>';
      const run = c.leg === 'fly' ? `<span class="run">${lapClock(t - c.s)}</span>` : c.best != null ? (c.pos === 1 && c.active ? Sim.fmtLap(c.best) : c.gap || Sim.fmtLap(c.best)) : '';
      const picked = App.sideTab === 'times' && (App.cmp || []).includes(c.id);
      rows += `<div class="tr ${mineIds.has(c.id) ? 'me' : own ? 'hum' : ''} ${c.drop ? 'drop' : ''} ${!c.active ? 'out' : ''} ${picked ? 'cmp' : ''}" data-follow="${c.id}"><span class="p">${c.pos}</span><span class="cb" style="background:${tm.color}"></span><b class="cd">${c.code}</b>
        <span class="gp">${run}${c.imp ? '<em class="penb" title="Under investigation for impeding">INV</em>' : ''}${c.towing && mineIds.has(c.id) ? '<em class="towb" title="Following a teammate for a tow">TOW</em>' : ''}</span><span class="ty">${c.active ? `<i style="color:${TYRES[c.tyre].color}">${c.tyre}</i>` : ''}</span><span class="md">${st}</span></div>`;
    });
    setHTML($('#tower'), rows);
    const cars = myCars().sort((a, b) => a.ti - b.ti || a.di - b.di);
    const qtab = ['radio', 'times'].includes(App.sideTab) ? App.sideTab : 'controls';
    document.querySelectorAll('[data-side]').forEach((b) => b.classList.toggle('on', b.dataset.side === qtab));
    setHTML($('#mine'), qtab === 'times' ? timesHTML(v, cars) : cars.length ? (qtab === 'radio' ? qRadioHTML(cars, v) : cars.map((c) => qualiPanel(c, v, t)).join('')) : `<div class="dp"><p class="hint">Spectating qualifying. Click any driver in the tower to follow them.</p></div>`);
  } else {
    const G2 = liveGaps(v, t);
    if (App.role !== 'host') for (const c of v.cars) { const g = G2.get(c.id); if (g && c.st === 'run') c.int = c.pos === 1 ? '' : g.ahead || c.int; }
    setHTML($('#tower'), v.cars.map((c) => {
      const tm = s.teams[c.ti], own = driverOwner(c.ti, c.di), g = G2.get(c.id) || {};
      const inPit = c.pit && lapFrac(c, t) > PIT_IN;
      const health = Math.round(Sim.clamp(1 - wearNow(c, t), 0, 1) * 100);
      const gtxt = c.st === 'dnf' ? 'OUT' : c.st === 'fin' ? (c.pos === 1 ? 'WINNER' : '🏁') : App.gapMode === 'behind' ? (g.behind || '') : c.pos === 1 ? (App.gapMode === 'leader' ? 'LEADER' : 'INTERVAL') : App.gapMode === 'ahead' ? (g.ahead || '') : (g.leader || '');
      return `<div class="tr ${mineIds.has(c.id) ? 'me' : own ? 'hum' : ''} ${c.st === 'dnf' ? 'out' : ''} ${App.watch === c.id ? 'watch' : ''}" data-follow="${c.id}"><span class="p">${c.pos}</span><span class="cb" style="background:${tm.color}"></span><b class="cd">${c.code}</b>
        <span class="gp">${inPit ? '<em class="pitb">PIT</em>' : esc(gtxt)}${c.pen ? `<em class="penb">+${c.pen}s</em>` : ''}${c.damage >= 10 ? '<em class="dmgb">⚠</em>' : ''}</span>
        <span class="ty"><i style="color:${TYRES[c.tyre].color}">${c.tyre}</i> ${c.st === 'dnf' ? '' : health + '%'}</span><span class="md">${is26() && c.st === 'run' && c.soc != null ? (() => { const e = energyNow(c, t, v.ti), b = e.soc; return `${e.state === 'ot' ? '<em class="otm">⚡</em>' : e.state === 'clip' ? '<em class="clp">!</em>' : ''}<i class="bat ${e.state === 'harvest' || e.state === 'superclip' ? 'chg' : ''}" style="--b:${b}%;--bc:${b < 15 ? '#ff3b3b' : b < 35 ? '#ffb020' : '#3ddcff'}" title="Battery ${b}%"></i>`; })() : drsOpen(c, t, v.ti) ? '<em class="drs">D</em>' : c.st === 'run' ? { push: 'P', normal: 'B', save: 'C' }[c.mode] : ''}</span></div>`;
    }).join('') + (v.fastest && v.fastest.car != null ? `<div class="flap">FASTEST LAP ${esc(v.cars.find((c) => c.id === v.fastest.car)?.code || '')} ${Sim.fmtLap(v.fastest.t)}</div>` : ''));
    setHTML($('#battles'), battlesHTML(v, t, mineIds));
    const cars = myCars().sort((a, b) => a.ti - b.ti || a.di - b.di);
    document.querySelectorAll('[data-side]').forEach((b) => b.classList.toggle('on', b.dataset.side === (App.sideTab || 'controls')));
    setHTML($('#mine'), (cars.length ? cars.map((c) => (App.sideTab === 'mfd' ? mfdHTML(c, s.teams[c.ti], v, t) : App.sideTab === 'radio' ? radioHTML(c, s.teams[c.ti], v, t, G2.get(c.id) || {}) : racePanel(c, s.teams[c.ti], v, t, G2.get(c.id) || {}))).join('') : `<div class="dp"><p class="hint">Spectating. Click any driver in the tower to follow them.</p></div>`) + objectivesHTML());
  }
  const myT = new Set(seatsHere().map((p) => p.team).filter((x) => x != null)), vis = s.feed.filter((f) => f.k !== 'tv' && (f.to == null || myT.has(f.to)));
  if (!quali) tvTick(s, v, myT);
  setHTML($('#feed'), vis.slice().reverse().slice(0, 12).map((f) => `<li class="k-${f.k} ${f.to != null ? 'priv' : ''}">${f.lap ? `<small>${esc(f.lap)}</small>` : ''}${f.to != null ? '<em class="privb">🔒 TEAM</em>' : ''}${esc(f.txt)}</li>`).join(''));
  setHTML($('#ticker'), vis.slice(-2).reverse().map((f) => `<div class="k-${f.k} ${f.to != null ? 'priv' : ''}">${f.to != null ? '🔒 ' : ''}${esc(f.txt)}</div>`).join(''));
}

// live battle tracker: the closest fights on track right now (cars within 1.2 s on the same lap), with the trend
const BT = { at: 0, prev: {}, trend: {}, html: '' };
/* ---------- TV graphics: driver cam, pit wall cutaways, team radio, battles, photo finish, title decider ---------- */
const TV = { q: [], cur: null, until: 0, seen: 0 };
function tvPush(x) { if (TV.q.length < 6) TV.q.push(x); }
function tvTick(s, v, myT) {
  const fd = s.feed || [];
  if (!TV.seen) TV.seen = fd.length ? fd[fd.length - 1].id : 1;
  for (const f of fd) {
    if (!(f.id > TV.seen)) continue; TV.seen = f.id;
    if (f.k === 'tv' && f.x && (f.x.k === 'champ' || f.x.k === 'champt')) { TV.q.unshift(f.x); TV.until = 0; }   // a title beats everything else on screen
    else if (f.k === 'tv' && f.x) tvPush(f.x);
    else if (f.k === 'radio' && /^📻/.test(f.txt)) { const m = f.txt.match(/^📻\s*([A-Z]{3})?:?\s*(.*)$/); if (m) tvPush({ k: 'radio', code: m[1] || '', txt: m[2] || f.txt }); }
  }
  const now = performance.now(), el = $('#tv'); if (!el) return;
  if (TV.cur && now < TV.until) return;
  TV.cur = TV.q.shift() || null;
  if (!TV.cur) { if (el.innerHTML) el.innerHTML = ''; return; }
  TV.until = now + (TV.cur.k === 'champ' || TV.cur.k === 'champt' ? 9000 : TV.cur.k === 'decider' ? 7000 : TV.cur.k === 'photo' ? 5500 : 3800);
  el.innerHTML = tvHTML(TV.cur, s);
}
const MOOD = { joy: '🤩', win: '🏆', rage: '😤', sad: '😩', smoke: '😰', pit: '🤦' };
const WALL = { joy: ['🙌', 'The pit wall is on its feet!'], win: ['🙌🍾', 'Scenes on the pit wall! Headsets off, hugs everywhere!'], rage: ['😤', 'The team principal slams the desk.'], sad: ['😭', 'Silence on the pit wall. Heads in hands.'], smoke: ['😰', 'Engineers glued to the data. Will it last?'], pit: ['🤦', 'Head in hands on the pit wall after that stop.'] };
function tvHTML(x, s) {
  const tm = (i) => s.teams[i] || {}, drv = (ti, code) => (tm(ti).drivers || []).find((d) => d.code === code);
  if (x.k === 'cam') { const t = tm(x.ti), d = (t.drivers || [])[x.di]; return `<div class="tvc cam" style="--c:${t.color}"><div class="tvh">📹 DRIVER CAM · ${esc(x.code)}</div><div class="cambox"><div class="camhel">${d ? helmetSVG(helmetOf(t, d), 70) : ''}<span class="camface">${MOOD[x.mood] || '😮'}</span></div><div class="camtxt"><b>${esc(x.name)}</b><p>"${esc(x.line)}"</p></div></div></div>`; }
  if (x.k === 'wall') { const t = tm(x.ti), w = WALL[x.mood] || WALL.joy; return `<div class="tvc wall" style="--c:${t.color}"><div class="tvh">🎧 ${esc((t.name || '').toUpperCase())} PIT WALL</div><div class="wallbox"><span class="tp">${w[0]}</span><p>${esc(w[1])}</p></div></div>`; }
  if (x.k === 'radio') { const c = (liveView() || { cars: [] }).cars.find((y) => y.code === x.code), t = c ? tm(c.ti) : {}; return `<div class="tvc radio" style="--c:${t.color || '#888'}"><div class="tvh">📻 TEAM RADIO · ${esc(x.code || 'PIT WALL')}</div><div class="wave">${Array.from({ length: 18 }, (_, i) => `<i style="animation-delay:${(i * 0.07).toFixed(2)}s"></i>`).join('')}</div><p>"${esc(x.txt)}"</p></div>`; }
  if (x.k === 'battle') return `<div class="tvc battle"><div class="tvh">⚔️ BATTLE FOR P${x.p}</div><div class="bvs"><b style="--c:${tm(x.at).color}">${esc(x.a)}</b><span>${x.g}s</span><b style="--c:${tm(x.bt).color}">${esc(x.b)}</b></div></div>`;
  if (x.k === 'fl') return `<div class="tvc fl"><div class="tvh">🟣 FASTEST LAP FIGHT</div><div class="bvs"><b style="--c:${tm(x.ti).color}">${esc(x.code)}</b><span class="purple">${esc(x.t)}</span></div></div>`;
  if (x.k === 'photo') return `<div class="tvc photo"><div class="tvh">📸 PHOTO FINISH · P${x.pos}</div><div class="pf"><div><img src="${carImg(x.a)}"><b>${esc(x.ac)}</b></div><span>${x.gap.toFixed(3)}s</span><div><img src="${carImg(x.b)}"><b>${esc(x.bc)}</b></div></div></div>`;
  if (x.k === 'grudge') return `<div class="tvc battle"><div class="tvh">⚔️ IT'S PERSONAL NOW</div><div class="bvs"><b>${esc(x.a)}</b><span>GRUDGE</span><b>${esc(x.b)}</b></div></div>`;
  if (x.k === 'champ') { const t = tm(x.ti), d = drv(x.ti, x.code); return `<div class="tvc champtv" style="--c:${t.color}"><div class="tvh">👑 WORLD CHAMPION</div><div class="ctv">${d ? helmetSVG(helmetOf(t, d), 72) : ''}<div><b>${esc(x.name)}</b><small>${esc(t.name || '')}</small></div></div></div>`; }
  if (x.k === 'champt') { const t = tm(x.ti); return `<div class="tvc champtv" style="--c:${t.color}"><div class="tvh">🏛️ CONSTRUCTORS' CHAMPIONS</div><div class="ctv"><img src="${carImg(x.ti)}" alt=""><div><b>${esc(x.name)}</b><small>WORLD CHAMPIONS</small></div></div></div>`; }
  if (x.k === 'decider') { const da = drv(x.at, x.ac), db = drv(x.bt, x.bc); return `<div class="tvc decider"><div class="tvh">🏆 TITLE DECIDER</div><div class="dvs"><div style="--c:${tm(x.at).color}">${da ? helmetSVG(helmetOf(tm(x.at), da), 64) : ''}<b>${esc(x.a)}</b><small>LEADS BY ${x.g}</small></div><span>VS</span><div style="--c:${tm(x.bt).color}">${db ? helmetSVG(helmetOf(tm(x.bt), db), 64) : ''}<b>${esc(x.b)}</b><small>${x.n > 2 ? `+${x.n - 2} MORE IN THE FIGHT` : 'MUST BEAT HIM'}</small></div></div></div>`; }
  return '';
}
function battlesHTML(v, t, mineIds) {
  const now = performance.now();
  if (now - BT.at < 1000 && BT.html) return BT.html;
  BT.at = now;
  if (v.sc || v.vsc || v.lap < 1) return (BT.html = '');
  const run = v.cars.filter((c) => c.st === 'run' && !(c.pit && lapFrac(c, t) > PIT_IN)).sort((a, b) => a.pos - b.pos);
  const pr = new Map(run.map((c) => [c.id, vProgress(c, t)])), dur = (c) => c.p || (c.e != null ? c.e - c.s : 90) || 90;
  const list = [];
  for (let i = 1; i < run.length; i++) {
    const a = run[i - 1], b = run[i], d = pr.get(a.id) - pr.get(b.id);
    if (d <= 0 || d >= 0.5) continue;
    const g = d * dur(b);
    if (g < 1.2) list.push({ a, b, g, key: `${a.id}-${b.id}` });
  }
  const trend = {};
  for (const x of list) { const p = BT.prev[x.key]; trend[x.key] = p == null ? (BT.trend[x.key] || 0) : x.g < p - 0.02 ? -1 : x.g > p + 0.02 ? 1 : 0; }
  BT.prev = Object.fromEntries(list.map((x) => [x.key, x.g])); BT.trend = trend;
  BT.since = BT.since || {}; BT.spot = BT.spot || {};
  for (const x of list) { if (x.g >= 0.5) { delete BT.since[x.key]; continue; } if (BT.since[x.key] == null) BT.since[x.key] = v.lap;
    if (v.lap - BT.since[x.key] >= 3 && !(BT.spot[x.key] > v.lap - 8) && x.b.pos <= 12) { BT.spot[x.key] = v.lap; tvPush({ k: 'battle', a: x.a.code, at: x.a.ti, b: x.b.code, bt: x.b.ti, p: x.b.pos - 1, g: x.g.toFixed(2) }); } }
  for (const k of Object.keys(BT.since)) if (!list.some((x) => x.key === k)) delete BT.since[k];
  const top = list.sort((x, y) => (x.b.pos <= 3 ? -1 : 0) - (y.b.pos <= 3 ? -1 : 0) || x.g - y.g).slice(0, 4);
  if (!top.length) return (BT.html = '');
  const tm = (c) => S().teams[c.ti];
  return (BT.html = `<h5>⚔ BATTLES</h5>${top.map((x) => {
    const tr = trend[x.key], mine = mineIds.has(x.a.id) || mineIds.has(x.b.id);
    return `<div class="bt ${mine ? 'me' : ''}" data-follow="${x.b.id}"><span class="bp">P${x.b.pos}</span><i style="background:${tm(x.b).color}"></i><b>${esc(x.b.code)}</b><span class="bg ${tr < 0 ? 'cl' : tr > 0 ? 'op' : ''}">${tr < 0 ? '▲' : tr > 0 ? '▼' : '•'} ${x.g.toFixed(1)}s</span><b>${esc(x.a.code)}</b><i style="background:${tm(x.a).color}"></i>${drsOpen(x.b, t, v.ti) ? '<em class="drs">DRS</em>' : ''}</div>`;
  }).join('')}`);
}
const lapClock = (x) => { x = Math.max(0, x); const m = Math.floor(x / 60); return `${m}:${(x - m * 60).toFixed(1).padStart(4, '0')}`; };
const fmtGap = (x) => `+${Math.max(0, x).toFixed(3)}`;
// live gaps from where every car is right now (refreshed once a second, three decimals)
function liveGaps(v, t) {
  const now = performance.now();
  if (App.gapCache && now - App.gapCache.at < 1000 && App.gapCache.n === v.cars.length) return App.gapCache.map;
  const run = v.cars.filter((c) => c.st === 'run');
  const pr = new Map(run.map((c) => [c.id, vProgress(c, t)]));
  const dur = (c) => c.p || (c.e != null ? c.e - c.s : 90) || 90;
  const gap = (a, b) => {                    // how far car a is behind car b
    const d = pr.get(b.id) - pr.get(a.id);
    if (d >= 1) return `+${Math.floor(d)} LAP${d >= 2 ? 'S' : ''}`;
    return fmtGap(d * dur(a));
  };
  const map = new Map();
  run.forEach((c, i) => {
    map.set(c.id, {
      leader: i > 0 ? gap(c, run[0]) : '',
      ahead: i > 0 ? gap(c, run[i - 1]) : '',
      behind: run[i + 1] ? `−${gap(run[i + 1], c).slice(1)}` : '',
    });
  });
  App.gapCache = { at: now, map, n: v.cars.length };
  return map;
}
// tyre wear right now: it drops through the lap, corner by corner, not in one step at the line
function wearNow(c, t) {
  if (c.w0 == null || c.st !== 'run') return c.wear;
  const f = Sim.clamp(lapFrac(c, t), 0, 1);
  return c.w0 + (c.wear - c.w0) * Math.floor(f * 16) / 16;
}
function sectorBoxes(sec, s, t, mineBest, allBest, done) {
  let acc = s;
  return `<div class="secs">${[0, 1, 2].map((k) => {
    const x = sec && sec[k];
    const shown = x != null && (done || t >= acc + x);
    const cls = !shown ? '' : allBest[k] != null && x <= allBest[k] + 1e-6 ? 'purple' : mineBest[k] == null || x <= mineBest[k] + 1e-6 ? 'green' : 'yellow';
    const out = `<div class="sec ${cls}"><small>S${k + 1}</small><b>${shown ? x.toFixed(3) : '—'}</b></div>`;
    if (x != null) acc += x;
    return out;
  }).join('')}</div>`;
}

// MFD: the engineer's screen for one of your cars: tyres, pit window, where a stop now would drop you, and a rival
// tyre carcass temperature for the MFD: track heat, driving mode, a battle, fresh tyres still coming in, and wear all move it
function tyreTemp(c, v) {
  const mode = { push: 8, normal: 0, save: -7 }[c.mode || 'normal'] || 0;
  return Math.round(86 + ((v.temp ?? 35) - 35) * 0.6 + mode + (c.order === 'attack' ? 6 : c.order === 'defend' ? 3 : 0) + (c.age === 0 ? -18 : c.age === 1 ? -6 : 0) + (c.wear || 0) * 12 + (TYRES[c.tyre] && !TYRES[c.tyre].slick ? -10 : 0));
}
function mfdHTML(c, tm, v, t) {
  if (c.st !== 'run') return `<div class="dp mfd" style="--c:${tm.color}"><div class="dp-h"><span class="pos">P${c.pos}</span><b>${esc(c.name)}</b></div><p class="hint">${c.st === 'fin' ? 'Finished.' : 'Out of the race.'}</p></div>`;
  const tr = TRACKS[v.ti], wear = wearNow(c, t), life = 1 - wear, pw = tr.pw;
  const perLap = Math.max(0.005, (c.wear - (c.w0 ?? c.wear)) || 0.05);
  const to50 = Math.max(0, (life - 0.5) / perLap), to30 = Math.max(0, (life - 0.3) / perLap);
  const lapsLeft = Math.max(0, v.laps - v.lap);
  const corner = (k) => Math.max(0, Math.round((1 - wear * k) * 100));
  const tyres = [['FL', 1 + 0.06 * (1 - pw)], ['FR', 1 + 0.11 * (1 - pw)], ['RL', 1 + 0.05 * pw], ['RR', 1 + 0.09 * pw]];
  const prs = new Map(v.cars.filter((x) => x.st === 'run').map((x) => [x.id, vProgress(x, t)]));
  const myPr = prs.get(c.id), dur = c.p || (c.e - c.s) || 90;
  const team = S().teams[c.ti], loss = tr.pitLoss + 2.5 - ((team.on || {}).crew || 0) * 0.25 - ((team.staff || {}).pitchief || 0) * 0.1;
  const rejoinPr = myPr - loss / dur;
  const others = [...prs.entries()].filter(([id]) => id !== c.id);
  const rejoinPos = 1 + others.filter(([, p]) => p > rejoinPr).length;
  const behindAfter = others.filter(([, p]) => p < rejoinPr).sort((a, b) => b[1] - a[1])[0];
  const aheadAfter = others.filter(([, p]) => p > rejoinPr).sort((a, b) => a[1] - b[1])[0];
  const code = (id) => (v.cars.find((x) => x.id === id) || {}).code || '';
  const w = v.cars.find((x) => x.id === App.watch && x.id !== c.id);
  let rival = '<p class="hint">Tap a driver in the timing tower to track the gap to them here (for undercuts and covering their stop).</p>';
  if (w) {
    const d = (prs.get(w.id) ?? vProgress(w, t)) - myPr, sec = d * dur, wl = Math.round((1 - wearNow(w, t)) * 100);
    rival = `<div class="kv"><span>GAP TO ${esc(w.code)}</span><b>${d >= 1 || d <= -1 ? `${Math.trunc(d)} LAP` : `${sec >= 0 ? '+' : '−'}${Math.abs(sec).toFixed(3)}`}</b></div>
      <div class="kv"><span>${esc(w.code)} TYRES</span><b><span style="color:${TYRES[w.tyre].color}">${w.tyre}</span> · ${wl}% · ${w.age} LAPS · ${w.stops} STOP${w.stops === 1 ? '' : 'S'}${w.pit ? ' · <span class="gold">PITTING</span>' : ''}</b></div>
      <div class="kv"><span>UNDERCUT</span><b class="${Math.abs(sec) < 3 && sec > 0 ? 'good' : ''}">${sec > 0 && sec < 3 ? 'IN RANGE: box first on fresher tyres' : sec < 0 && -sec < loss ? `COVER: if ${esc(w.code)} boxes, box next lap` : 'OUT OF RANGE'}</b></div>`;
  }
  const W = v.forecast;
  return `<div class="dp mfd" style="--c:${tm.color}">
    <div class="dp-h"><span class="pos">P${c.pos}</span><b>${esc(c.name)}</b><span class="dfb">MFD</span></div>
    <div class="mfdgrid">
      <div class="tyre4">${tyres.map(([n, k]) => { const x = corner(k); return `<div class="t4 ${x < 40 ? 'bad' : x < 55 ? 'mid' : 'good'}"><small>${n}</small><b>${x}%</b></div>`; }).join('')}<div class="t4c" style="--tc:${TYRES[c.tyre].color}">${c.tyre}<small>${c.age}L</small></div></div>
      <div class="kv"><span>TRACK TEMP</span><b class="${v.temp >= 45 ? 'bad' : v.temp <= 22 ? 'cold' : ''}">${v.temp ?? '—'}°C · ${v.temp >= 45 ? 'HOT: tyres wear fast' : v.temp <= 22 ? 'COLD: kind to tyres, slow to warm up' : 'normal wear'}</b></div>
      <div class="kv"><span>TYRE TEMP</span><b class="${tyreTemp(c, v) > 110 ? 'bad' : tyreTemp(c, v) < 88 ? 'cold' : 'good'}">${tyreTemp(c, v)}°C · ${tyreTemp(c, v) > 110 ? 'OVERHEATING: ease off' : tyreTemp(c, v) < 88 ? 'COLD: no grip yet' : 'IN THE WINDOW (90–110°C)'}</b></div>
      ${c.eng ? radarHTML(c.eng.radar) : ''}
      <div class="kv"><span>WEAR PER LAP</span><b>${(perLap * 100).toFixed(1)}%</b></div>
      <div class="kv"><span>LAPS TO 50% (DROP-OFF)</span><b class="${to50 < 1 ? 'bad' : ''}">${to50.toFixed(1)}</b></div>
      <div class="kv"><span>LAPS TO 30%</span><b>${to30.toFixed(1)}</b></div>
      <div class="kv"><span>PIT WINDOW</span><b class="gold">${to50 < 1 ? 'OPEN NOW' : `LAP ${v.lap + Math.floor(to50)}–${v.lap + Math.ceil(to30)}`} · ${lapsLeft} LAPS LEFT</b></div>
      <div class="kv"><span>PIT LOSS HERE</span><b>${loss.toFixed(1)}s</b></div>
      <div class="kv"><span>BOX NOW → REJOIN</span><b>P${rejoinPos}${aheadAfter ? ` · behind ${esc(code(aheadAfter[0]))} ${((aheadAfter[1] - rejoinPr) * dur).toFixed(1)}s` : ''}${behindAfter ? ` · ahead of ${esc(code(behindAfter[0]))} ${((rejoinPr - behindAfter[1]) * dur).toFixed(1)}s` : ''}</b></div>
      <div class="kv"><span>DAMAGE</span><b class="${c.damage >= 50 ? 'bad' : c.damage >= 20 ? 'gold' : ''}">${c.damage}% · −${Sim.dmgLoss(c.damage).toFixed(2)} s/LAP · ${c.damage === 0 ? 'NONE' : c.damage < 50 ? `REPAIR +${Sim.repairTime(c.damage).toFixed(1)} s IN THE STOP` : 'CAN\'T BE REPAIRED'}</b></div>
      ${fuelRow(c, v)}
      <div class="kv"><span>MORALE</span><b class="${(MOR[c.morale || 'med'])[1]}">${MOR[c.morale || 'med'][0]}</b></div>
      <div class="kv"><span>LAPS LED</span><b>${c.led || 0}</b></div>
      <div class="kv"><span>TRACK LIMITS</span><b class="${(c.tl || 0) >= 3 ? 'bad' : (c.tl || 0) === 2 ? 'gold' : ''}">${(c.tl || 0) >= 4 ? `${c.tl} · PENALISED` : `${c.tl || 0} / 3`}</b></div>
      ${c.comp && c.comp.w ? `<div class="kv"><span>ICE · TC · MGU-K · ES · GB</span><b class="${c.comp.max >= 95 ? 'bad' : c.comp.max >= 75 ? 'gold' : ''}">${PK().map((k) => c.comp.w[k]).join(' · ')}%${c.comp.risk > 0.02 ? ` · ${Math.round(c.comp.risk * 100)}% RISK` : ''}</b></div>` : ''}
      ${is26() ? `<div class="kv"><span>BATTERY · ERS</span><b class="${energyNow(c, t, v.ti).soc < 15 ? 'bad' : energyNow(c, t, v.ti).soc < 35 ? 'gold' : ''}">${energyNow(c, t, v.ti).soc}% · ${c.ersAuto ? 'ENGINEER: ' : ''}${(Sim.ERS[c.ers || 'bal'] || {}).name.toUpperCase()} · MGU-K ${energyNow(c, t, v.ti).kw} kW</b></div>
      <div class="kv"><span>OVERTAKE MODE</span><b class="${c.ot ? 'good' : c.otAvail ? 'gold' : ''}">${c.ot ? 'ACTIVE THIS LAP' : c.otAvail ? 'IN RANGE' : c.otArm ? 'ARMED' : 'OFF'}</b></div>
      <div class="kv"><span>ACTIVE AERO</span><b>X-MODE ON THE STRAIGHTS · Z-MODE IN THE CORNERS</b></div>`
      : `<div class="kv"><span>DRS</span><b class="${drsOpen(c, t, v.ti) ? 'good' : c.drs ? 'gold' : ''}">${drsOpen(c, t, v.ti) ? 'OPEN' : c.drs ? 'ENABLED: OPENS IN THE NEXT ZONE (WITHIN 1s)' : 'CLOSED'}</b></div>`}
    </div>
    <h4 class="mh">RIVAL</h4>${rival}
    <h4 class="mh">WEATHER</h4><div class="fcl">${[1, 2, 3, 4, 5, 6, 7, 8].map((k) => { const lap = v.lap + k, rainy = W && W.pct >= 45 && lap >= W.around - 1; return `<span><small>L${lap}</small>${rainy ? (W.heavy ? '🌧️' : '🌦️') : v.w > 0.15 ? '🌦️' : '☀️'}</span>`; }).join('')}</div>
    <small class="hint">${forecastText(W)} · track ${Math.round(v.w * 100)}% wet now</small>
  </div>`;
}
// team radio: orders that change how the car races the cars around it
const RADAR_COL = { DRY: '#2fc06a', DAMP: '#ffd400', WET: '#3a8dff', HEAVY: '#1d3bd1' };
function radarHTML(rad) {
  if (!rad) return '';
  return `<div class="radar"><span>📡 RADAR <small>~80% ACCURATE</small></span>${rad.map((x) => `<i style="background:${RADAR_COL[x.label]}" title="Lap ${x.lap}: ${x.label}"><small>L${x.lap}</small>${x.label}</i>`).join('')}</div>`;
}
function engRadioHTML(c) {
  const e = c.eng;
  if (!e) return '';
  const ic = { strat: '🧠', weather: '🌦', driver: '🏎' };
  return `<div class="engr"><button class="engh" data-engtab="1">🎧 ENGINEER RADIO <small>${esc(e.eng)} · RIGHT ~${e.acc}% OF THE TIME</small><b>${App.engOpen ? '▲' : '▼'}</b></button>
    ${App.engOpen ? `${e.msgs.map((m) => `<div class="engm ${m.k}">${ic[m.k] || '📻'} ${esc(m.txt)}${m.k === 'strat' && m.box ? ` <button class="btn green sm" data-box="${m.box}" data-car="${c.id}" data-seat="${c.seat}">FOLLOW: BOX</button>` : ''}</div>`).join('')}${radarHTML(e.radar)}` : ''}</div>`;
}
function radioHTML(c, tm, v, t, g) {
  if (c.st !== 'run') return `<div class="dp" style="--c:${tm.color}"><div class="dp-h"><b>${esc(c.name)}</b></div><p class="hint">Not running.</p></div>`;
  const mate = v.cars.find((x) => x.ti === c.ti && x.id !== c.id);
  let mateGap = '';
  if (mate && mate.st === 'run') { const d = (vProgress(mate, t) - vProgress(c, t)) * (c.p || 90); mateGap = `${esc(mate.code)} ${d >= 0 ? `${d.toFixed(3)}s AHEAD` : `${(-d).toFixed(3)}s BEHIND`}`; }
  const O = [
    ['hold', 'HOLD POSITION', "Don't attack your teammate ahead"],
    ['letby', 'LET TEAMMATE THROUGH', 'Move over when your teammate is behind'],
    ['attack', 'PICK UP THE PACE', '−0.35 s a lap, tyres wear 25% faster, more contact risk'],
    ['defend', 'DEFEND', 'Much harder to pass, holds the car behind up; costs you 0.7-0.8 s a lap with a car close behind'],
  ];
  return `<div class="dp radio2" style="--c:${tm.color}">
    <div class="dp-h"><span class="pos">P${c.pos}</span><b>${esc(c.name)}</b><span class="dfb">📻</span></div>
    <div class="gaps"><span>AHEAD <b>${c.pos === 1 ? 'LEADER' : esc(g.ahead || '-')}</b></span><span>BEHIND <b>${esc(g.behind || '-')}</b></span></div>
    ${mateGap ? `<div class="gaps"><span>TEAMMATE <b>${mateGap}</b></span></div>` : ''}
    ${O.map(([k, l, d]) => `<button class="ord ${c.order === k ? 'on' : ''}" data-order="${c.order === k ? '' : k}" data-car="${c.id}" data-seat="${c.seat}"><b>${l}</b><small>${d}</small></button>`).join('')}
    ${c.order === 'refused' ? `<button class="ord warn" data-order="insist" data-car="${c.id}" data-seat="${c.seat}"><b>⚠ HE REFUSED. INSIST?</b><small>He'll move over, but his morale drops to LOW for the next couple of races</small></button>` : ''}
    ${c.order === 'insist' ? '<div class="radio">📻 Order insisted. He will move over when his teammate is close.</div>' : ''}
    <button class="ord danger" data-retire="${c.id}" data-seat="${c.seat}"><b>${App.confirmRetire === c.id ? 'TAP AGAIN TO RETIRE THE CAR' : 'RETIRE CAR'}</b><small>${c.damage >= 50 ? `${c.damage}% damage can't be repaired. Box to retire.` : 'Park it in the garage. Only if it is hopeless.'}</small></button>
    ${engRadioHTML(c)}
    <div class="radio">📻 ${c.order && O.find((x) => x[0] === c.order) ? `Current order: ${O.find((x) => x[0] === c.order)[1].toLowerCase()}. Tap it again to cancel.` : c.order === 'refused' ? 'Your driver refused the order.' : 'No team orders. The driver races freely.'}</div>
  </div>`;
}
function nextTyreFor(c) {
  if (App.next[c.id] && TYRES[App.next[c.id]]) return App.next[c.id];
  const v = liveView();
  if (v && v.w > 0.3) return v.w > 0.75 ? 'W' : 'I';
  return c.tyre === 'H' ? 'M' : 'H';
}
function boxButton(c, nxt, v, t) {
  if (c.box) return `<div class="pitbox armed"><small>${inPitLane(c, t) ? 'IN THE PIT LANE' : c.boxLap === c.lap + 1 ? `BOXING THIS LAP (LAP ${c.boxLap})` : `BOXING END OF LAP ${c.boxLap}`}</small><b>BOX BOX → ${TYRES[c.box].name.toUpperCase()}</b>${inPitLane(c, t) ? '' : `<button class="btn dark sm" data-cancel="${c.id}" data-seat="${c.seat}">CANCEL</button>`}</div>`;
  const k = boxLapOf(c, t, v.laps);
  if (k == null) return '<div class="pitbox done">NO STOPS LEFT: FINAL LAP</div>';
  return `<button class="pitbox" data-box="${nxt}" data-car="${c.id}" data-seat="${c.seat}"><small>${k > Math.max(c.lap, Math.floor(vProgress(c, t))) + 1 ? `PAST THE PIT ENTRY: PIT ON LAP ${k}` : 'PIT THIS LAP'} FOR ${TYRES[nxt].name.toUpperCase()}S</small><b>BOX BOX</b></button>`;
}
function racePanel(c, tm, v, t, g) {
  const wear = wearNow(c, t), health = Math.max(0, Math.round((1 - wear) * 100)), col = health < 40 ? '#ff3b3b' : health < 55 ? '#ffb020' : '#2fc06a';
  const nxt = c.box || nextTyreFor(c), done = c.st !== 'run';
  const curLap = c.st === 'run' && c.s != null && t >= c.s ? t - c.s : null;
  const needStop = v.minStops !== 0 && !c.wetUsed && (c.stops < (v.minStops ?? 1) || new Set((c.used || []).filter((x) => TYRES[x].slick)).size < 2);
  return `<div class="dp" style="--c:${tm.color}">
    <div class="dp-h"><span class="pos">P${c.pos}</span><b>${esc(c.name)}</b><span class="dfb">OVR ${c.ovr} · ${(c.df || 'med').toUpperCase()} DF</span>${c.home ? '<span class="dfb">🏠</span>' : ''}${c.morale && c.morale !== 'med' ? `<span class="mor ${c.morale}">${c.morale === 'high' ? '▲' : '▼'} MORALE</span>` : ''}${drsOpen(c, t, v.ti) ? '<span class="drsb">DRS</span>' : ''}<button class="follow" data-follow="${c.id}" title="Follow on track">🎥</button></div>
    <div class="laps"><div><small>BEST</small><b class="${v.fastest && v.fastest.car === c.id ? 'purple' : ''}">${Sim.fmtLap(c.best)}</b></div><div><small>LAST</small><b>${Sim.fmtLap(c.last)}</b></div><div><small>THIS LAP</small><b>${curLap != null ? lapClock(curLap) : '-'}</b></div></div>
    ${sectorBoxes(c.sec, c.s, t, c.bsec || [], v.bsec || [], false)}
    <div class="gaps"><span>AHEAD <b>${c.pos === 1 ? 'LEADER' : esc(g.ahead || '-')}</b></span><span>BEHIND <b>${esc(g.behind || '-')}</b></span></div>
    <div class="tyreinfo">TYRE <b style="color:${TYRES[c.tyre].color}">${c.tyre}</b> · <b style="color:${col}">${health}%</b> · ${c.age} LAPS · NEXT <b style="color:${TYRES[nxt].color}">${nxt}</b>${health < 50 && !done ? ' · <span class="bad">TYRES FADING</span>' : ''}</div>
    <div class="wear"><i style="width:${health}%;background:${col}"></i></div>
    ${c.damage ? `<div class="tyreinfo dmg">DAMAGE <b class="${c.damage >= 50 ? 'bad' : c.damage >= 20 ? 'gold' : ''}">${c.damage}%</b> · −${Sim.dmgLoss(c.damage).toFixed(2)} s/LAP · ${c.damage < 50 ? `FIXED IN THE NEXT STOP (+${Sim.repairTime(c.damage).toFixed(1)} s)` : "CAN'T BE FIXED"}${c.pen ? ` · <span class="bad">+${c.pen}s PENALTY</span> (served at your next stop)` : ''}</div>` : c.pen ? `<div class="tyreinfo"><span class="bad">+${c.pen}s TIME PENALTY</span> · served in the box at your next stop, or added at the flag</div>` : ''}
    ${done ? `<div class="pitbox done">${c.st === 'fin' ? '🏁 FINISHED' : `💥 OUT · ${esc(c.dnfCause || '')}`}</div>` : `
    <div class="tyrebig">${Object.keys(TYRES).map((k) => `<button class="tb-${k} ${nxt === k ? 'on' : ''}" data-next="${k}" data-car="${c.id}" data-seat="${c.seat}" title="${TYRES[k].name}">${k}</button>`).join('')}</div>
    ${boxButton(c, nxt, v, t)}
    ${c.limp ? `<div class="rule urgent">💨 SMOKING: −${c.limp}s a lap. CONSERVE lowers the risk of it blowing up. Or RETIRE it in the radio tab.</div>` : ''}
    ${c.dt ? `<button class="pitbox dtb" data-servedt="${c.id}" data-seat="${c.seat}"><small>${c.dt} DRIVE-THROUGH${c.dt > 1 ? 'S' : ''} PENDING · NOT SERVED = +25 s AT THE FLAG</small><b>SERVE DRIVE-THROUGH</b></button>` : ''}
    ${(c.dt || c.pen) && !c.appealed ? `<button class="ord appeal" data-appeal="${c.id}" data-seat="${c.seat}"><b>⚖️ APPEAL THE PENALTY · $0.5M</b><small>30% chance it's thrown out. Lose and you're fined another $0.5M.</small></button>` : ''}
    <div class="pace">${[['push', 'PUSH', `+0.0s · ${Sim.FUEL.push}kg`], ['normal', 'BALANCED', `+0.15s · ${Sim.FUEL.normal}kg`], ['save', 'CONSERVE', `+0.35s · ${Sim.FUEL.save}kg`]].map(([m, l, d]) => `<button class="${c.mode === m ? 'on' : ''} m-${m}" data-mode="${m}" data-car="${c.id}" data-seat="${c.seat}">${l}<small>${d}</small></button>`).join('')}</div>
    ${v.minStops === 0 ? '<div class="rule done">SPRINT: NO MANDATORY PIT STOP</div>' : needStop ? `<div class="rule ${v.laps - v.lap <= 3 ? 'urgent' : ''}">⚠ MANDATORY PIT STOP${(v.minStops || 1) > 1 ? `S: ${c.stops}/${v.minStops} DONE` : ' NOT DONE'}: box ${(v.minStops || 1) > 1 ? 'twice' : 'once'} and use a 2nd dry compound, or DISQUALIFIED${v.laps - v.lap <= 3 ? ` · ${Math.max(0, v.laps - v.lap)} LAPS LEFT` : ''}</div>` : '<div class="rule done">✓ MANDATORY PIT STOP DONE</div>'}
    ${is26() ? ersHTML(c, t) : ''}
    <label class="eng"><input type="checkbox" data-auto="${c.id}" data-seat="${c.seat}" ${c.auto ? 'checked' : ''}> ENGINEER RUNS THIS CAR</label>
    <div class="radio">📻 ${esc(c.advice || '')}</div>${c.radioMsg ? `<div class="radio drv">🎙️ ${esc(c.code)}: ${esc(c.radioMsg)}</div>` : ''}`}
  </div>`;
}
// 2026 regs, live: where on the lap each car deploys (straights) and harvests (braking zones). The sim fixes how much
// energy a lap uses and wins back; the screen spreads it over the lap so the battery moves in real time.
const enCache = new Map();
function energyTrace(c, ti) {
  const en = c.en, key = `${c.id}|${en.L}|${en.s0}|${en.m}|${en.ot}|${en.sw ? en.sw.b + en.sw.m + (en.sw.b2 ?? '') + (en.sw.m2 || '') : ''}`;
  let tr = enCache.get(c.id);
  if (!tr || tr.key !== key) { tr = { key, ...Sim.lapEnergy(TRACKS[ti], en.s0, en.m, en.ot, en.T, en.sw, true) }; enCache.set(c.id, tr); }
  return tr;
}
const ST_NAME = ['idle', 'deploy', 'harvest', 'clip', 'superclip', 'ot'];
function energyNow(c, t, ti) {
  const en = c.en;
  if (!en || c.st !== 'run') return { soc: Math.round(c.soc ?? 70), state: 'idle', kw: 0, f: 0 };
  const P = Sim.energyProfile26(TRACKS[ti]), f = Math.max(0, Math.min(0.999, (vProgress(c, t) || 0) - (c.lap || 0)));
  if (en.sc) { const soc = en.s0 + (Math.min(100, en.s0 + 45) - en.s0) * f; return { soc: Math.round(soc), state: 'harvest', kw: -60, f }; }
  const tr = energyTrace(c, ti), b = Math.min(P.B - 1, Math.floor(f * P.B)), prev = b ? tr.trace[b - 1] : en.s0, fb = f * P.B - b;
  return { soc: Math.round(prev + (tr.trace[b] - prev) * fb), state: ST_NAME[tr.st[b]] || 'idle', kw: tr.kw[b], f, tr };
}
// 2026 regs: battery state of charge, how hard to deploy it, and overtake mode
const is26 = () => !!(S() && S().settings && S().settings.regs === '2026');
function ersHTML(c, t) {
  const v = S().race, tr = TRACKS[v.ti], live = energyNow(c, t, v.ti), soc = live.soc, col = soc < 15 ? '#ff3b3b' : soc < 35 ? '#ffb020' : '#3ddcff';
  const en = c.en || {}, ST = { deploy: ['⚡ DEPLOYING', 'dep'], ot: ['⚡ OVERTAKE · FULL 350 kW', 'ot'], harvest: ['🔋 HARVESTING', 'har'], superclip: ['🔋 SUPER-CLIPPING', 'har'], clip: ['⚠ CLIPPING · BATTERY EMPTY', 'clip'], idle: ['· COASTING', 'idle'] }[live.state] || ['-', 'idle'];
  const P = Sim.energyProfile26(tr), strip = Array.from({ length: 60 }, (_, i) => `<i class="k${P.kind[Math.floor((i / 60) * P.B)]}"></i>`).join('');
  const AUTO = c.ersAuto, mj = (soc / 100) * Sim.ES_CAP, cur = AUTO ? 'eng' : c.ers || 'bal';
  return `<div class="ers" data-erscar="${c.id}"><div class="ersh"><span>⚡ BATTERY</span><b class="livesoc" style="color:${col}">${soc}%</b><small class="mj">${mj.toFixed(2)} / ${Sim.ES_CAP} MJ</small><em class="es ${ST[1]}">${ST[0]}</em><b class="kw ${live.kw < 0 ? 'neg' : ''}">MGU-K ${live.kw > 0 ? '+' : ''}${live.kw} kW</b></div>
    <div class="soc"><i style="width:${soc}%;background:${col}"></i></div>
    <div class="estrip">${strip}<b style="left:${((live.f || 0) * 100).toFixed(1)}%"></b></div>
    <div class="elap">THIS LAP · ⚡ DEPLOYING <b>${(en.del ?? 0).toFixed(1)} MJ</b> · 🔋 HARVESTING <b>${(en.hv ?? 0).toFixed(1)} MJ</b> · AT THE LINE <b>${Math.round(c.soc ?? soc)}%</b>${(en.clip || 0) > 0.25 ? ' · <span class="bad">CLIPS ON THE STRAIGHTS</span>' : ''}${c.ot ? ' · <span class="otx">OVERTAKE MODE</span>' : c.otAvail ? ' · <span class="otx dim">IN RANGE</span>' : ''}</div>
    <div class="ersm four">${Object.entries(Sim.ERS).map(([k, e]) => `<button class="${cur === k ? 'on' : ''}" data-ers="${k}" data-car="${c.id}" data-seat="${c.seat}">${e.name.toUpperCase()}<small>${e.sub} · ${e.kw} kW</small></button>`).join('')}<button class="${AUTO ? 'on eng' : ''}" data-ers="eng" data-car="${c.id}" data-seat="${c.seat}">🎧 ENGINEER<small>${AUTO ? `RUNNING ${(Sim.ERS[c.ers || 'bal'] || {}).name.toUpperCase()}` : 'LET HIM DECIDE'}</small></button></div>
    <button class="otbtn ${c.otArm ? 'on' : ''}" data-otarm="${c.id}" data-on="${c.otArm ? 0 : 1}" data-seat="${c.seat}">⚡ OVERTAKE MODE: ${c.otArm ? 'ARMED' : 'OFF'}<small>${c.otArm ? `full 350 kW for longer on the straights, a lap at a time, when you cross the line within 1s of the car ahead (needs ${Sim.OT_MIN}%+)` : 'saving the battery'}</small></button>
    <small class="hint">${esc(tr.name)} gives back ~${Sim.harvestMJ(tr).toFixed(1)} MJ a lap under braking. Switching mode works instantly, mid-lap. Deploy only gives power while there's charge: a 4 MJ battery lasts about 11 s at 350 kW.</small></div>`;
}
// pick up to 6 drivers in the timing tower; compare their best sectors to yours or to the fastest of the session
function timesHTML(v, mine) {
  App.cmp = (App.cmp || []).filter((id) => v.cars.some((c) => c.id === id));
  const ref = App.cmpRef === 'mine' && mine.length ? 'mine' : 'fast';
  const meCar = mine.find((c) => c.id === App.cmpMine) || mine[0];
  const R = ref === 'mine' ? (meCar ? meCar.bsec || [null, null, null] : [null, null, null]) : v.qbsec || [null, null, null];
  const refLap = ref === 'mine' ? (meCar ? meCar.best : null) : Math.min(...v.cars.map((c) => c.best ?? Infinity));
  const sel = App.cmp.map((id) => v.cars.find((c) => c.id === id)).filter(Boolean);
  const fmt = (x) => (x == null ? '–' : x.toFixed(3));
  const dl = (x, r) => (x == null || r == null ? '' : `<em class="${x - r <= 0.0005 ? 'good' : 'bad'}">${x - r > 0 ? '+' : ''}${(x - r).toFixed(3)}</em>`);
  const cell = (c, k) => { const x = (c.bsec || [])[k]; const purple = x != null && v.qbsec && v.qbsec[k] != null && Math.abs(x - v.qbsec[k]) < 0.0005; return `<td class="${purple ? 'purple' : ''}"><b>${fmt(x)}</b>${ref === 'mine' && meCar && c.id === meCar.id ? '' : dl(x, R[k])}</td>`; };
  const ideal = (c) => ((c.bsec || []).every((x) => x != null) ? c.bsec.reduce((a, b) => a + b, 0) : null);
  return `<div class="dp times">
    <div class="dp-h"><b>⏱ SECTOR TIMES</b><span class="dfb">${sel.length}/6 PICKED</span></div>
    <div class="kv"><span>COMPARE TO</span><span class="modes"><button class="chip ${ref === 'fast' ? 'on' : ''}" data-cmpref="fast">FASTEST SECTORS</button>${mine.length ? `<button class="chip ${ref === 'mine' ? 'on' : ''}" data-cmpref="mine">MY SECTORS</button>` : ''}</span></div>
    ${ref === 'mine' && mine.length > 1 ? `<div class="kv"><span>MY CAR</span><span class="modes">${mine.map((c) => `<button class="chip ${meCar && meCar.id === c.id ? 'on' : ''}" data-cmpmine="${c.id}">${esc(c.code)}</button>`).join('')}</span></div>` : ''}
    <div class="tscroll"><table class="stt sect"><thead><tr><th>DRIVER</th><th>S1</th><th>S2</th><th>S3</th><th>BEST LAP</th><th>IDEAL</th></tr></thead><tbody>
      <tr class="refrow"><td><b>${ref === 'mine' ? (meCar ? esc(meCar.code) : '-') : 'FASTEST'}</b></td>${[0, 1, 2].map((k) => `<td><b>${fmt(R[k])}</b></td>`).join('')}<td><b>${refLap != null && isFinite(refLap) ? Sim.fmtLap(refLap) : '–'}</b></td><td><b>${R.every((x) => x != null) ? Sim.fmtLap(R.reduce((a, b) => a + b, 0)) : '–'}</b></td></tr>
      ${sel.map((c) => `<tr><td><i class="sw" style="background:${S().teams[c.ti].color}"></i><b>${esc(c.code)}</b> <small>P${c.pos}</small></td>${[0, 1, 2].map((k) => cell(c, k)).join('')}<td><b>${c.best != null ? Sim.fmtLap(c.best) : '–'}</b>${refLap != null && isFinite(refLap) && c.best != null ? dl(c.best, refLap) : ''}</td><td>${ideal(c) != null ? Sim.fmtLap(ideal(c)) : '–'}</td></tr>`).join('') || '<tr><td colspan="6">Tap up to 6 drivers in the timing tower on the left.</td></tr>'}
    </tbody></table></div>
    ${sel.length ? `<button class="btn dark sm" data-cmpclear="1">CLEAR PICKS</button>` : ''}
    <p class="hint">While this tab is open, tapping a driver in the timing tower adds or removes them (up to 6). Best sectors of the session; <span class="purple">purple</span> = fastest of everyone. Green/red = quicker/slower than what you compare to. IDEAL = the driver's three best sectors added up.</p></div>`;
}
function qRadioHTML(cars, v) {
  const byTeam = {};
  for (const c of cars) (byTeam[c.ti] = byTeam[c.ti] || []).push(c);
  return Object.entries(byTeam).map(([ti, cs]) => {
    const tm = S().teams[+ti], all = v.cars.filter((x) => x.ti === +ti).sort((a, b) => a.di - b.di), tow = (v.tow || {})[ti];
    const bothIn = all.length === 2 && all.every((x) => x.active);
    const opt = (giver, label, sub) => { const on = giver == null ? !tow : tow && tow.giver === giver; return `<button class="ord ${on ? 'on' : ''}" data-qtow="${giver == null ? '' : giver}" data-seat="${cs[0].seat}" ${bothIn ? '' : 'disabled'}><b>${label}</b><small>${sub}</small></button>`; };
    return `<div class="dp radio2" style="--c:${tm.color}"><div class="dp-h"><b>${esc(tm.name)}</b><span class="dfb">📻 QUALIFYING</span></div>
      <div class="gaps"><span>A TOW IS WORTH UP TO <b>−${(v.towMax || 0).toFixed(2)} s</b> HERE</span></div>
      ${all.length === 2 ? `${opt(all[0].id, `${esc(all[0].code)} TOWS ${esc(all[1].code)}`, `${esc(all[0].code)} goes out first, ${esc(all[1].code)} follows ~2 s behind to use the slipstream`)}
      ${opt(all[1].id, `${esc(all[1].code)} TOWS ${esc(all[0].code)}`, `${esc(all[1].code)} goes out first, ${esc(all[0].code)} follows ~2 s behind`)}
      ${opt(null, 'NO TOW', 'Each driver finds his own clear lap (4.5 s+ to the car ahead)')}` : ''}
      ${bothIn ? '' : '<p class="hint">Tows need both cars still in the session.</p>'}
      ${all.map((c) => `<div class="radio ${/IMPEDED|dirty/.test(c.tnote || '') ? 'bad' : /tow/.test(c.tnote || '') ? 'good' : ''}">📻 ${esc(c.code)}: ${esc(c.tnote || (c.leg === 'out' ? 'Out lap, finding a gap.' : 'In the garage.'))}</div>${c.imp ? `<div class="radio bad">⚠ ${esc(c.code)} under investigation for impeding: ${c.imp}-place grid penalty likely</div>` : ''}`).join('')}
      <p class="hint">Under 1 s behind another flying car = dirty air (slower). 1–3 s = tow. 4.5 s+ = clear. Catch a car on its cool-down lap and it must get out of the way, or the stewards give it 3 grid places.</p></div>`;
  }).join('');
}
function qualiPanel(c, v, t) {
  const tm = S().teams[c.ti];
  const status = !c.active ? `KNOCKED OUT IN Q${c.elim} · STARTS P${c.pos}` : c.leg === 'out' ? 'OUT LAP' : c.leg === 'fly' ? '⏱ FLYING LAP' : c.leg === 'in' ? 'IN LAP' : 'IN THE GARAGE';
  const left = v.flag - t;
  const canRun = c.active && !c.leg && left > 0 && !(v.brk > 0);
  const flying = c.leg === 'fly';
  return `<div class="dp" style="--c:${tm.color}">
    <div class="dp-h"><span class="pos">P${c.pos}</span><b>${esc(c.name)}</b><span class="dfb">${(c.df || 'med').toUpperCase()} DF</span><button class="follow" data-follow="${c.id}" title="Follow on track">🎥</button></div>
    <div class="laps"><div><small>${flying ? 'LAP TIME' : 'BEST'}</small><b class="${flying ? 'run' : ''}">${flying ? lapClock(t - c.s) : Sim.fmtLap(c.best)}</b></div><div><small>LAST</small><b class="${c.del ? 'bad' : ''}">${c.last != null ? Sim.fmtLap(c.last) + (c.del ? ' ✕' : '') : '-'}</b></div><div><small>RUNS</small><b>${c.runs}</b></div></div>
    ${sectorBoxes(flying ? c.sec : c.lsec, flying ? c.s : -1e9, t, c.bsec || [], v.qbsec || [], !flying)}
    ${c.tnote && c.leg === 'fly' ? `<div class="radio ${/IMPEDED|dirty/.test(c.tnote) ? 'bad' : /tow/.test(c.tnote) ? 'good' : ''}">📻 ${esc(c.tnote)}</div>` : ''}${c.imp ? '<div class="radio bad">⚠ UNDER INVESTIGATION FOR IMPEDING</div>' : ''}
    <div class="tyreinfo ${c.drop ? 'danger' : ''}">${status}${c.drop && c.active ? ' · DROP ZONE!' : ''} · TYRE <b style="color:${TYRES[c.tyre].color}">${c.tyre}</b> ${Math.round((1 - (c.wear || 0)) * 100)}%</div>
    ${c.active ? `
    <div class="tyrebig">${['S', 'M', 'H', 'I', 'W'].map((k) => `<button class="tb-${k} ${c.tyre === k ? 'on' : ''}" data-qtyre="${k}" data-car="${c.id}" data-seat="${c.seat}" ${c.leg ? 'disabled' : ''}>${k}</button>`).join('')}</div>
    <div class="pace two">${[['banker', '🛡️ BANKER'], ['send', '🔥 SEND IT']].map(([m, l]) => `<button class="${c.qmode === m ? 'on' : ''}" data-qmode="${m}" data-car="${c.id}" data-seat="${c.seat}">${l}</button>`).join('')}</div>
    <button class="pitbox go" data-qrun="${c.id}" data-seat="${c.seat}" ${canRun ? '' : 'disabled'}><small>${c.leg ? 'ON TRACK' : left <= 0 ? 'SESSION OVER' : 'OUT LAP MUST FINISH BEFORE THE FLAG'}</small><b>SEND OUT · RUN ${c.runs + 1}</b></button>
    <button class="stay ${c.stay ? 'on' : ''}" data-qstay="${c.stay ? 0 : 1}" data-car="${c.id}" data-seat="${c.seat}">${c.stay ? '🔁 STAYING OUT: ANOTHER FLYING LAP NEXT · TAP TO BOX AFTER THIS LAP' : '↩ BOX AFTER THIS LAP · TAP TO STAY OUT FOR ANOTHER LAP'}</button>
    <label class="eng"><input type="checkbox" data-auto="${c.id}" data-seat="${c.seat}" ${c.auto ? 'checked' : ''}> ENGINEER RUNS QUALIFYING</label>` : ''}
  </div>`;
}

// season records from every grand prix so far: laps led, grand slams, poles, wins, fastest laps, driver of the day
function recordsHTML() {
  const s = S(), all = s.teams.flatMap((t) => t.drivers.map((d) => ({ d, t }))), H = (s.history || []).filter((h) => h.rows && h.rows[0] && !Array.isArray(h.rows[0]));
  const by = (code, f) => H.reduce((a, h) => a + h.rows.filter((r) => r.code === code).reduce((b, r) => b + f(r), 0), 0);
  const stat = all.map((x) => ({ ...x, led: x.d.ledS || 0, slams: x.d.slamsS || 0, hats: x.d.hatS || 0, poles: by(x.d.code, (r) => (r.q === 1 ? 1 : 0)), wins: by(x.d.code, (r) => (r.pos === 1 && !r.st ? 1 : 0)), fl: by(x.d.code, (r) => r.fl || 0), dotd: x.d.dotdS || 0 }));
  const top = (k, n = 5) => stat.filter((x) => x[k]).sort((a, b) => b[k] - a[k]).slice(0, n);
  const box = (title, k, unit) => `<div class="rec"><h5>${title}</h5>${top(k).map((x, i) => `<div class="kv"><span>${i + 1}. <i class="sw" style="background:${x.t.color}"></i>${esc(x.d.name)} <small>${esc(x.t.short)}</small></span><b>${x[k]}${unit ? ` ${unit}` : ''}</b></div>`).join('') || '<p class="hint">None yet.</p>'}</div>`;
  const totLaps = H.reduce((a, h) => a + h.rows.reduce((b, r) => b + (r.led || 0), 0), 0);
  return `<div class="recs">${box('MOST LAPS LED', 'led', 'laps')}${box('GRAND SLAMS', 'slams')}${box('HAT-TRICKS', 'hats')}${box('POLE POSITIONS', 'poles')}${box('WINS', 'wins')}${box('FASTEST LAPS', 'fl')}${box('DRIVER OF THE DAY', 'dotd')}</div>
    <p class="hint">${totLaps} grand prix laps raced this season. Grand slam = pole, win, fastest lap and every lap led. Hat-trick = pole, win and fastest lap.</p>${gapsHTML(s)}`;
}
function gapsHTML(s) {
  const L = s.gaps || []; if (!L.length) return '';
  const col = (sh) => (s.teams.find((t) => t.short === sh) || {}).color || '#888', now = s.season || 1, first = L.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1])[0];
  const box = (title, k, dir) => `<div class="rec"><h5>${title}</h5>${L.filter((x) => x[2] === k).sort((a, b) => dir * (a[8] - b[8]) || a[0] - b[0] || a[1] - b[1]).slice(0, 5).map((x, i) => `<div class="kv"><span>${i + 1}. <i class="sw" style="background:${col(x[5])}"></i>${esc(x[4])} over ${esc(x[6])} <small>${esc(x[3].replace(/ GP$/, ''))} · ${x[0] === now ? 'THIS SEASON' : `S${x[0]}`}</small></span><b style="text-transform:none">${x[8].toFixed(3)} s</b></div>`).join('') || '<p class="hint">None yet.</p>'}</div>`;
  return `<h4 style="margin-top:18px">GAPS <small>WHOLE CAREER · GRANDS PRIX ONLY</small></h4><div class="recs" style="grid-template-columns:repeat(auto-fit,minmax(min(100%,360px),1fr))">${box('CLOSEST RACES', 'r', 1)}${box('BIGGEST RACE WINS', 'r', -1)}${box('CLOSEST QUALIFYING', 'q', 1)}${box('BIGGEST QUALIFYING GAPS', 'q', -1)}</div>
    <p class="hint">Race: winner to second. Qualifying: pole to second.${first[0] > 1 || first[1] > 0 ? ` Kept since season ${first[0]}, round ${first[1] + 1}.` : ''}</p>`;
}
// what a fuel load gets you: which driving mode reaches the flag, and what happens if none of them does
const FMODE = [['push', 'PUSH'], ['normal', 'BALANCED'], ['save', 'CONSERVE']];
function fuelPlan(f, laps) {
  const F = Sim.FUEL, ok = FMODE.find(([m]) => f >= laps * F[m] - 0.01), diff = f - laps * F.push;
  if (ok && ok[0] === 'push') return diff > 2 ? `<span class="bad">${diff.toFixed(1)} kg more than you need: ${(diff * 0.035).toFixed(2)} s/lap slower</span>` : 'Enough to PUSH all race';
  const light = `${(-diff * 0.035).toFixed(2)} s/lap lighter`;
  if (ok) return `<span class="gold">Lasts on ${ok[1]} · ${light} · push all race and you coast the last ~${Math.ceil(-diff / (F.push - F.coast))} laps (+${Sim.coastLoss(laps).toFixed(2)} s each)</span>`;
  return `<span class="bad">GAMBLE: ${(laps * F.save - f).toFixed(1)} kg short even on CONSERVE · ${light} · needs a safety car (saves ~${(F.push - F.sc).toFixed(1)} kg a lap)</span>`;
}
function fuelRow(c, v) {
  if (c.fuelLeft == null) return '<div class="kv"><span>FUEL</span><b>-</b></div>';
  const F = Sim.FUEL, left = Math.max(0, v.laps - Math.max(1, c.lap || v.lap)), ok = FMODE.find(([m]) => c.fuelLeft >= left * F[m] - 0.05);
  return `<div class="kv"><span>FUEL</span><b class="${!ok ? 'bad' : ok[0] === 'push' ? '' : 'gold'}">${c.fuelLeft.toFixed(1)} kg · ${ok ? `LASTS ON ${ok[1]}` : `${(left * F.save - c.fuelLeft).toFixed(1)} kg SHORT ON CONSERVE`}</b></div>`;
}
// every sprint of the career, season by season: the points places, then the sprint points table
function sprintsHTML() {
  const s = S(), all = s.sprints || [], now = s.season || 1, short = (ti) => TRACKS[ti].gp.replace(/ GP$/, '');
  if (!all.length) return '<p class="hint">No sprints yet. Results show up here after each sprint race.</p>';
  const col = (ti) => (s.teams[ti] || {}).color || '#888', mine = (ti) => (s.teams[ti] || {}).owner;
  return [...new Set(all.map((x) => x.s))].sort((a, b) => b - a).map((n) => {
    const L = all.filter((x) => x.s === n), tot = {};
    for (const x of L) for (const r of x.rows) if (r[5]) { const t = (tot[r[0]] = tot[r[0]] || { name: r[1], ti: r[2], pts: 0, w: 0 }); t.pts += r[5]; t.w += r[4] === 1 ? 1 : 0; t.ti = r[2]; }
    return `<h4>SEASON ${n}${n === now ? ' <small>THIS SEASON</small>' : ''}</h4>
      <table class="stt"><thead><tr><th></th>${L.map((x) => `<th>${esc(short(x.ti))}</th>`).join('')}</tr></thead><tbody>${[0, 1, 2, 3, 4, 5, 6, 7].map((i) => `<tr><td>${i + 1}</td>${L.map((x) => { const r = x.rows[i]; return r ? `<td title="${esc(r[6] || '')}"><i class="sw" style="background:${col(r[2])}"></i>${mine(r[2]) ? `<b>${esc(r[1])}</b>` : esc(r[1])}</td>` : '<td></td>'; }).join('')}</tr>`).join('')}</tbody></table>
      <table class="stt"><thead><tr><th></th><th>SPRINT POINTS</th><th>WINS</th><th>PTS</th></tr></thead><tbody>${Object.values(tot).sort((a, b) => b.pts - a.pts || b.w - a.w).slice(0, 10).map((t, i) => `<tr class="${mine(t.ti) ? 'human' : ''}"><td>${i + 1}</td><td><i class="sw" style="background:${col(t.ti)}"></i>${esc(t.name)}</td><td>${t.w}</td><td><b>${t.pts}</b></td></tr>`).join('')}</tbody></table>`;
  }).join('') + (now > 1 && !all.some((x) => x.s === 1) ? '<p class="hint">Season 1 sprints were raced before the game kept their results.</p>' : '');
}
/* ---------- standings popup + results + final ---------- */
function renderModal() {
  let el = $('#modal');
  if (!App.modal || !S()) { if (el) el.remove(); return; }
  if (!el) { el = document.createElement('div'); el.id = 'modal'; document.body.appendChild(el); }
  const s = S(), tab = App.standTab, rounds = s.history || [];
  const abbr = (ti) => TRACKS[ti].gp.replace(/ GP$/, '').replace(/[^A-Za-zÀ-ÿ ]/g, '').slice(0, 3).toUpperCase();
  const cell = (pos, pts, dnf) => { const lab = dnf === 2 ? 'DSQ' : dnf ? 'DNF' : pos; return `<td class="rc ${dnf ? 'dnf' : pos === 1 ? 'g' : pos === 2 ? 's' : pos === 3 ? 'b' : pts ? 'pt' : ''}" title="${dnf ? lab : 'P' + pos} · ${pts} pts">${lab}</td>`; };
  let body;
  if (tab === 'drivers') {
    const list = s.teams.flatMap((t) => t.drivers.map((d, di) => ({ d, t, id: t.i * 2 + di, own: driverOwner(t.i, di) }))).sort((a, b) => b.d.points - a.d.points || b.d.wins - a.d.wins);
    body = `<table class="stt"><thead><tr><th></th><th>DRIVER</th>${rounds.map((r) => `<th>${abbr(r.ti)}</th>`).join('')}<th>PTS</th></tr></thead><tbody>${list.map((x, i) => `<tr class="${x.own ? 'human' : ''}"><td>${i + 1}</td><td><i class="sw" style="background:${x.t.color}"></i>${esc(x.d.name)} <small>${x.own ? esc(x.own) : esc(x.t.short)}</small></td>${rounds.map((r) => { const row = (r.rows || []).find((q) => (Array.isArray(q) ? q[0] === x.id : q.code === x.d.code)); return row ? (Array.isArray(row) ? cell(row[1], row[2], row[3]) : cell(row.pos, row.pts, row.st)) : '<td></td>'; }).join('')}<td><b>${x.d.points}</b></td></tr>`).join('')}</tbody></table>`;
  } else if (tab === 'teams') {
    const list = s.teams.slice().sort((a, b) => b.points - a.points);
    body = `<table class="stt"><thead><tr><th></th><th>TEAM</th>${rounds.map((r) => `<th>${abbr(r.ti)}</th>`).join('')}<th>PTS</th></tr></thead><tbody>${list.map((t, i) => `<tr class="${t.owner ? 'human' : ''}"><td>${i + 1}</td><td><i class="sw" style="background:${t.color}"></i>${esc(t.name)} <small>${t.owner ? esc(ownerName(t)) : ''}</small></td>${rounds.map((r) => `<td class="rc">${(r.rows || []).filter((q) => (Array.isArray(q) ? Math.floor(q[0] / 2) : q.ti) === t.i).reduce((a, q) => a + (Array.isArray(q) ? q[2] : q.pts), 0) || ''}</td>`).join('')}<td><b>${t.points}</b></td></tr>`).join('')}</tbody></table>`;
  } else if (tab === 'records') body = recordsHTML();
  else if (tab === 'sprints') body = sprintsHTML();
  else if (tab === 'rep') {
    const list = s.teams.slice().sort((a, b) => Sim.repOf(b) - Sim.repOf(a));
    body = `<table class="stt"><thead><tr><th></th><th>TEAM</th><th>REPUTATION</th><th></th><th>ACADEMY</th></tr></thead><tbody>${list.map((t, i) => `<tr class="${t.owner ? 'human' : ''}"><td>${i + 1}</td><td><i class="sw" style="background:${t.color}"></i>${esc(t.name)}</td><td class="rep">${Sim.repStars(Sim.repOf(t))}</td><td><b>${Math.round(Sim.repOf(t))}</b></td><td>${(t.academy || []).map((d) => esc(d.code)).join(', ') || '-'}</td></tr>`).join('')}</tbody></table>
      <p class="hint">Reputation grows when a team beats what its car should manage, wins and gets podiums, and drops with retirements, penalties and fines. Big names get bigger sponsor offers and convince drivers to sign.</p>`;
  } else if (tab === 'preds') {
    const list = Object.entries(s.predPts || {}).sort((a, b) => b[1] - a[1]);
    body = list.length ? `<table class="stt"><thead><tr><th></th><th>PLAYER</th><th>PREDICTION POINTS</th></tr></thead><tbody>${list.map(([n, x], i) => `<tr><td>${i + 1}</td><td>${esc(n)}</td><td><b>${x}</b></td></tr>`).join('')}</tbody></table>` : '<p class="hint">No predictions scored yet this season. Pick the podium on the grid screen before a grand prix.</p>';
  } else body = playersTable();
  el.innerHTML = `<div class="mback" data-act="closemodal"></div><div class="mbox panel">
    <div class="mhead"><h3>STANDINGS <small>AFTER ${rounds.length} OF ${s.calendar.length} RACES</small></h3><button class="btn dark sm" data-act="closemodal">CLOSE</button></div>
    <div class="tabs">${[['drivers', 'DRIVERS'], ['teams', 'TEAMS'], ['sprints', 'SPRINTS'], ['records', 'RECORDS'], ['rep', 'REPUTATION'], ['preds', '🔮 PREDICTIONS'], ['players', s.settings.mode === 'coop' ? 'PLAYERS VS AI' : 'PLAYERS']].map(([k, l]) => `<button class="chip ${tab === k ? 'on' : ''}" data-stab="${k}">${l}</button>`).join('')}</div>
    <div class="mscroll">${body}</div></div>`;
}
function playersTable(compact) {
  const s = S();
  const humans = s.teams.filter((t) => t.owner);
  const ai = s.teams.filter((t) => !t.owner).sort((a, b) => b.points - a.points);
  if (s.settings.mode === 'coop') {
    const total = humans.reduce((a, t) => a + t.points, 0), best = ai[0];
    return `<div class="vs ${compact ? 'compact' : ''}"><div class="side us"><small>PLAYERS</small><b>${total}</b></div><div class="vsx">VS</div><div class="side them" style="--c:${best ? best.color : '#888'}"><small>${best ? esc(best.name).toUpperCase() : 'AI'}</small><b>${best ? best.points : 0}</b></div></div>
      ${compact ? '' : `<p class="hint">${total > (best ? best.points : 0) ? 'You are beating the AI!' : `${(best ? best.points : 0) - total + 1} more points to pass ${best ? esc(best.name) : 'the AI'}.`}</p>`}`;
  }
  const ps = s.players.filter((p) => p.team != null).map((p) => { const t = s.teams[p.team]; return { p, t, pts: p.car == null ? t.points : t.drivers[p.car].points }; }).sort((a, b) => b.pts - a.pts);
  return `<ol class="plist">${ps.map((x, i) => `<li style="--c:${x.t.color}"><span class="pp">${i + 1}</span><b>${esc(x.p.name)}</b><small>${esc(x.t.name)}${x.p.car != null ? ` · ${esc(x.t.drivers[x.p.car].name)}` : ''}</small><span class="pts">${x.pts} PTS</span></li>`).join('')}</ol>`;
}

// podium ceremony: the top three rise onto the steps, confetti, champagne, then on to the results
// the podium celebration: steps rise, the top three walk out in their helmets, the anthem fanfare, trophies are
// lifted P3, P2, then the winner, and then the champagne goes everywhere
const TROPHY = (c1, c2) => `<svg viewBox="0 0 60 80" class="trs"><path d="M12 6H48V20C48 34 40 42 30 42C20 42 12 34 12 20Z" fill="${c1}" stroke="${c2}" stroke-width="2"/><path d="M12 10C2 10 2 26 14 28M48 10C58 10 58 26 46 28" fill="none" stroke="${c1}" stroke-width="4"/><rect x="26" y="42" width="8" height="16" fill="${c1}"/><rect x="16" y="58" width="28" height="7" rx="2" fill="${c2}"/><rect x="12" y="65" width="36" height="9" rx="2" fill="#2a2a2a"/><path d="M20 12H24V28C24 31 21 31 20 28Z" fill="#fff" opacity=".45"/></svg>`;
const BOTTLE = `<svg viewBox="0 0 24 70" class="bot"><path d="M9 2H15V16C15 20 21 22 21 30V66C21 68 19 69 17 69H7C5 69 3 68 3 66V30C3 22 9 20 9 16Z" fill="#0d4d2c" stroke="#062b18"/><rect x="8.5" y="2" width="7" height="12" fill="#d8b24a"/><rect x="5" y="36" width="14" height="14" fill="#f2e6c0"/><path d="M6 33H18" stroke="#d8b24a" stroke-width="2"/></svg>`;
const SUIT = (c, a) => `<svg viewBox="0 0 80 90" class="suit"><path d="M18 20C18 10 62 10 62 20L68 60C68 64 64 66 60 64L56 46V88H24V46L20 64C16 66 12 64 12 60Z" fill="${c}"/><path d="M36 14H44L43 88H37Z" fill="${a}" opacity=".85"/><path d="M18 22L12 60M62 22L68 60" stroke="${a}" stroke-width="3" opacity=".6"/><rect x="26" y="30" width="10" height="5" rx="1" fill="#fff" opacity=".8"/><rect x="45" y="30" width="10" height="5" rx="1" fill="#fff" opacity=".8"/></svg>`;
function ceremonyHTML(tr, pod, key) {
  const s = S(), conf = Array.from({ length: 90 }, (_, i) => `<i style="left:${(i * 37) % 100}%;background:${['#e10600', '#ffd400', '#fff', '#00d2be', '#ff8000', pod[0].color][i % 6]};animation-delay:${(3 + ((i * 0.13) % 3)).toFixed(2)}s;animation-duration:${(2.6 + (i % 5) * 0.5).toFixed(1)}s"></i>`).join('');
  const team = (r) => s.teams[r.ti] || {}, drv = (r) => (team(r).drivers || [])[r.di];
  const MET = [['#ffd400', '#a07800'], ['#d9dde3', '#8a8f96'], ['#d98a4a', '#7a4a20']];
  const step = (i) => { const r = pod[i], t = team(r); return `<div class="cs s${i + 1}" style="--c:${r.color};--a:${t.accent2 || '#fff'}">
      <div class="pdrv" data-pi="${i}"><div class="ptro">${TROPHY(MET[i][0], MET[i][1])}</div>
        <div class="phel">${helmetSVG(helmetOf(t, drv(r)), i === 0 ? 92 : 78)}</div>${SUIT(r.color, t.accent2 || '#ffffff')}<div class="pbot">${BOTTLE}</div></div>
      <div class="pname"><b>${esc(r.name)}</b><small>${esc(r.team)}${i === 0 ? '' : ` · ${esc(r.gap || '')}`}</small></div>
      <div class="pstep"><span>${i + 1}</span></div></div>`; };
  return `<div class="cere podc" data-pod="${key}"><div class="crowd"></div><div class="beams"><i></i><i></i><i></i></div><div class="conf">${conf}</div><canvas id="champ"></canvas>
    <div class="cbox"><h2>🏆 ${esc(tr.gp).toUpperCase()}</h2>
      <p class="anth">🎵 The anthem plays for <b>${esc(pod[0].name)}</b> · Constructors' trophy to <b style="color:${pod[0].color}">${esc(pod[0].team)}</b></p>
      <div class="steps">${step(1)}${step(0)}${step(2)}</div>
      ${(() => { const mineWin = myTeams().some((m) => m.i === pod[0].ti), ce = s.celebrate && s.celebrate.key === key ? s.celebrate : null;
        return `${ce ? `<div class="celeb c-${ce.k}"><b>${{ champagne: '🍾🍾🍾', donuts: '🍩💨🍩', crowd: '🙌🧑‍🤝‍🧑🙌', victory: '🏁🏆🏁' }[ce.k]}</b><p>${esc(ce.name)} ${{ champagne: 'sprays the champagne all over the podium!', donuts: 'pulls donuts in front of the grandstand!', crowd: 'jumps into the crowd!', victory: 'does a victory lap waving the flag!' }[ce.k]}</p></div>` : ''}
          ${mineWin ? `<div class="celbtns"><span>CELEBRATE:</span>${[['champagne', '🍾 CHAMPAGNE SPRAY'], ['donuts', '🍩 DONUTS'], ['crowd', '🙌 CROWD JUMP'], ['victory', '🏁 FLAG LAP']].map(([k, l]) => `<button class="btn dark sm" data-celeb="${k}" data-key="${key}">${l}</button>`).join('')}</div>` : ''}`; })()}
      <button class="btn" data-act="podclose">CONTINUE TO RESULTS</button></div></div>`;
}
/* ---------- season review: the year in a few minutes ---------- */
const REV = { i: 0, raf: null, slides: [], playing: true, at: 0 };
function clipSlide(c) { return { clip: c, d: clipTime(c, 0.55) + 0.4, html: `<div class="rclip"><canvas id="revcv"></canvas><div class="rcap"><small>ROUND ${c.round + 1} · ${esc(c.gp).toUpperCase()}</small><b>${esc(c.title || '')}</b></div></div>` }; }
function reviewSlides() {
  const s = S(), H = (s.history || []).filter((h) => h.rows && h.rows[0] && !Array.isArray(h.rows[0])).map((h) => ({ ...h, gp: (TRACKS[h.ti] || {}).gp || '' }));
  const drivers = s.teams.flatMap((t) => t.drivers.map((d, di) => ({ d, t, di }))).sort((a, b) => b.d.points - a.d.points || (b.d.wins || 0) - (a.d.wins || 0));
  const teams = s.teams.slice().sort((a, b) => b.points - a.points), champ = drivers[0], season = s.season || 1;
  const winners = H.map((h) => { const w = h.rows.find((r) => r.pos === 1); const t = w ? s.teams[w.ti] : null; return { gp: (h.gp || '').replace(' GP', ''), code: w ? w.code : '-', color: t ? t.color : '#555' }; });
  const uniq = new Set(winners.map((w) => w.code)).size;
  const per = (f) => { const m = {}; for (const h of H) for (const r of h.rows) m[r.code] = (m[r.code] || 0) + f(r); return Object.entries(m).sort((a, b) => b[1] - a[1]); };
  const byCode = Object.fromEntries(drivers.map((x) => [x.d.code, x]));
  const comeback = H.flatMap((h) => h.rows.filter((r) => !r.st && r.g).map((r) => ({ code: r.code, gain: r.g - r.pos, gp: h.gp, pos: r.pos }))).sort((a, b) => b.gain - a.gain)[0];
  const stat = (label, list, unit) => list[0] ? `<div class="rstat"><small>${label}</small><div class="rhel">${helmetSVG(helmetOf(byCode[list[0][0]]?.t, byCode[list[0][0]]?.d), 64)}</div><b>${esc(byCode[list[0][0]]?.d.name || list[0][0])}</b><em>${list[0][1]} ${unit}</em></div>` : '';
  const slides = [];
  slides.push({ d: 5, html: `<div class="rintro"><small>BOX BOX</small><h1>SEASON ${season}<br>REVIEW</h1><p>${H.length} grands prix · ${uniq} different winners</p></div>`, sfx: 'fanfare' });
  slides.push({ d: 7, html: `<div class="rchamp" style="--c:${champ.t.color}"><small>WORLD CHAMPION</small><div class="rbig">${helmetSVG(helmetOf(champ.t, champ.d), 220)}</div><h1>${esc(champ.d.name)}</h1>
      <p>${esc(champ.t.name)} · <b>${champ.d.points} pts</b> · ${champ.d.wins || 0} wins · ${champ.d.podiums || 0} podiums</p><p class="rcons">CONSTRUCTORS' CHAMPIONS: <b style="color:${teams[0].color}">${esc(teams[0].name)}</b> · ${teams[0].points} pts</p></div>`, sfx: 'cheer' });
  slides.push({ d: Math.max(6, winners.length * 0.35 + 3), html: `<div class="rwin"><h2>EVERY WINNER</h2><div class="rgrid">${winners.map((w, i) => `<div style="--c:${w.color};animation-delay:${(i * 0.3).toFixed(1)}s"><small>R${i + 1} ${esc(w.gp)}</small><b>${esc(w.code)}</b></div>`).join('')}</div></div>` });
  const clips = (s.seasonClips || []).slice().sort((a, b) => b.score - a.score).slice(0, 6).sort((a, b) => a.round - b.round);
  try {   // driver of the season: the best drive relative to his car (not just the champion), with his own highlight reel
    const all = s.teams.flatMap((t) => t.drivers.map((d) => ({ d, t }))), rank = (t) => s.teams.slice().sort((a, b) => b.aero + b.power - a.aero - a.power).indexOf(t);
    const sc = (x) => x.d.points + rank(x.t) * 6 + (x.d.wins || 0) * 8, dos = all.slice().sort((a, b) => sc(b) - sc(a))[0];
    if (dos) {
      const mc = clips.filter((c) => c.focus.some((id) => c.cars.some((x) => x.id === id && x.code === dos.d.code))).slice(0, 2);
      slides.push({ d: 7, html: `<div class="rchamp" style="--c:${dos.t.color}"><small>🎬 DRIVER OF THE SEASON</small><div class="rbig">${helmetSVG(helmetOf(dos.t, dos.d), 150)}</div><h1>${esc(dos.d.name)}</h1><p>${esc(dos.t.name)} · ${dos.d.points} pts · ${dos.d.wins || 0} wins · ${dos.d.podiums || 0} podiums${dos.d.dotdS ? ` · ${dos.d.dotdS}× Driver of the Day` : ''}</p><p class="rsub">Got more out of his car than anyone else.</p></div>` });
      for (const c of mc) slides.push(clipSlide(c));
    }
  } catch (e) { /* review must always play */ }
  if (clips.some((c) => !slides.some((x) => x.clip === c))) slides.push({ d: 3, html: `<div class="rintro"><small>THE MOMENTS</small><h1>BEST OF THE SEASON</h1></div>` });
  for (const c of clips) if (!slides.some((x) => x.clip === c)) slides.push(clipSlide(c));
  slides.push({ d: 8, html: `<div class="rstats"><h2>THE NUMBERS</h2><div class="rsgrid">${stat('MOST WINS', per((r) => (r.pos === 1 && !r.st ? 1 : 0)), 'wins')}${stat('MOST POLES', per((r) => (r.q === 1 ? 1 : 0)), 'poles')}${stat('MOST LAPS LED', per((r) => r.led || 0), 'laps')}${stat('MOST OVERTAKES', per((r) => r.pa || 0), 'passes')}${stat('FASTEST LAPS', per((r) => r.fl || 0), 'fastest laps')}
      ${comeback && comeback.gain > 0 ? `<div class="rstat"><small>DRIVE OF THE YEAR</small><div class="rhel">${helmetSVG(helmetOf(byCode[comeback.code]?.t, byCode[comeback.code]?.d), 64)}</div><b>${esc(byCode[comeback.code]?.d.name || comeback.code)}</b><em>P${comeback.pos + comeback.gain} → P${comeback.pos} at the ${esc(comeback.gp)}</em></div>` : ''}</div></div>` });
  const mine = s.teams.filter((t) => t.owner);
  if (mine.length) slides.push({ d: 7, html: `<div class="rmine"><h2>YOUR SEASON</h2>${mine.map((t) => { const pos = teams.indexOf(t) + 1, best = Math.min(...H.flatMap((h) => h.rows.filter((r) => r.ti === t.i && !r.st).map((r) => r.pos)), 99); const w = H.reduce((a, h) => a + h.rows.filter((r) => r.ti === t.i && r.pos === 1 && !r.st).length, 0), p = H.reduce((a, h) => a + h.rows.filter((r) => r.ti === t.i && r.pos <= 3 && !r.st).length, 0);
      return `<div class="rteam" style="--c:${t.color}"><b>${esc(t.name)}</b><span>P${pos} in the constructors · ${t.points} pts</span><span>${w} wins · ${p} podiums · best finish ${best < 99 ? 'P' + best : '-'}</span><span>${t.drivers.map((d) => `${helmetSVG(helmetOf(t, d), 40)} ${esc(d.name)} ${d.points} pts`).join(' &nbsp; ')}</span></div>`; }).join('')}</div>` });
  slides.push({ d: 9, html: `<div class="rfinal"><h2>FINAL STANDINGS</h2><div class="rcols"><div>${drivers.slice(0, 5).map((x, i) => `<div class="rrow" style="--c:${x.t.color};animation-delay:${(i * 0.25).toFixed(2)}s"><span>${i + 1}</span>${helmetSVG(helmetOf(x.t, x.d), 34)}<b>${esc(x.d.name)}</b><em>${x.d.points}</em></div>`).join('')}</div>
      <div>${teams.slice(0, 5).map((t, i) => `<div class="rrow" style="--c:${t.color};animation-delay:${(i * 0.25 + 0.4).toFixed(2)}s"><span>${i + 1}</span><b>${esc(t.name)}</b><em>${t.points}</em></div>`).join('')}</div></div><p class="rsee">SEE YOU IN SEASON ${season + 1} 🏁</p></div>`, sfx: 'cheer' });
  return slides;
}
function openReview() {
  closeReview();
  REV.slides = reviewSlides(); REV.i = 0; REV.playing = true;
  const el = document.createElement('div'); el.className = 'review'; el.id = 'review';
  el.innerHTML = `<div class="rstage" id="rstage"></div><div class="rbar"><button data-rev="prev">◀</button><button data-rev="play" id="revplay">❚❚</button><button data-rev="next">▶</button><div class="rdots" id="rdots"></div><button data-rev="close">✕ CLOSE</button></div>`;
  document.body.appendChild(el);
  el.addEventListener('click', (e) => { const b = e.target.closest('[data-rev]'); if (!b) return; const k = b.dataset.rev; if (k === 'close') return closeReview(); if (k === 'play') { REV.playing = !REV.playing; b.textContent = REV.playing ? '❚❚' : '▶'; return; } showSlide(REV.i + (k === 'next' ? 1 : -1)); });
  showSlide(0);
  const loop = (now) => {
    if (!document.getElementById('review')) return;
    const sl = REV.slides[REV.i], dt = Math.min(0.1, (now - (REV.last || now)) / 1000); REV.last = now;
    if (REV.playing) REV.at += dt;
    if (sl && sl.clip) drawReviewClip(sl.clip);
    if (sl && REV.at > sl.d) { if (REV.i < REV.slides.length - 1) showSlide(REV.i + 1); else REV.playing = false; }
    REV.raf = requestAnimationFrame(loop);
  };
  REV.raf = requestAnimationFrame(loop);
}
function showSlide(i) {
  REV.i = Math.max(0, Math.min(REV.slides.length - 1, i)); REV.at = 0; REV.cam = {}; REV.snap = true;
  const sl = REV.slides[REV.i], st = document.getElementById('rstage'); if (!st) return;
  st.innerHTML = `<div class="rslide">${sl.html}</div>`;
  const dots = document.getElementById('rdots'); if (dots) dots.innerHTML = REV.slides.map((_, k) => `<i class="${k === REV.i ? 'on' : ''}"></i>`).join('');
  if (sl.sfx && SFX[sl.sfx]) SFX[sl.sfx]();
}
// the season review's clip at this moment
function revStep(c) {
  const T = c.frames.t, now = performance.now();
  if (REV.snap || REV.ct == null) REV.ct = T[0];
  else if (REV.playing) REV.ct = Math.min(T[T.length - 1], REV.ct + Math.min(0.1, (now - REV.cat) / 1000) * Sim.SIM_RATE * 0.55 * rpRate(c, REV.ct));
  REV.cat = now;
  const snap = REV.snap; REV.snap = false;
  return { cars: rpCarsAt(c, REV.ct), opts: { replay: true, t: REV.ct, fx: c.fx, speed: 1, follow: rpFollow(c), close: rpClose(c, false), rcam: REV.cam, snap, phase: 'race' } };
}
function drawReviewClip(c) {
  const cv = document.getElementById('revcv'); if (!cv) return;
  const r = revStep(c); drawMap(cv, c.ti, r.cars, r.opts);
}
function closeReview() { const el = document.getElementById('review'); if (el) el.remove(); if (REV.raf) cancelAnimationFrame(REV.raf); REV.raf = null; }

// champagne: spray from each bottle in arcs over the others and into the crowd
function startCeremony() {
  const el = document.querySelector('.podc'); if (!el || el.dataset.go) return;
  el.dataset.go = '1';
  const timers = [setTimeout(() => SFX.fanfare(), 1300), setTimeout(() => SFX.cheer(), 2800), setTimeout(() => SFX.pop(), 5600), setTimeout(() => SFX.cheer(), 6000)];
  const cv = el.querySelector('#champ'), ctx = cv.getContext('2d'), P = [];
  const fit = () => { cv.width = innerWidth; cv.height = innerHeight; }; fit();
  const t0 = performance.now();
  const loop = (now) => {
    if (!document.body.contains(el)) { timers.forEach(clearTimeout); return; }
    const t = (now - t0) / 1000; ctx.clearRect(0, 0, cv.width, cv.height);
    if (t > 5.6 && t < 13) el.querySelectorAll('.pbot').forEach((b, i) => {
      const r = b.getBoundingClientRect(), x = r.left + r.width * 0.5, y = r.top + 4, dir = i === 1 ? -1 : 1, wob = Math.sin(t * 3 + i) * 0.5;
      for (let k = 0; k < 7; k++) P.push({ x, y, vx: (dir * (2 + Math.random() * 5) + wob * 3), vy: -(7 + Math.random() * 6), life: 1, r: 1 + Math.random() * 2.6, foam: Math.random() < 0.3 });
    });
    for (let i = P.length - 1; i >= 0; i--) {
      const p = P[i]; p.vy += 0.28; p.x += p.vx; p.y += p.vy; p.life -= 0.012;
      if (p.life <= 0 || p.y > cv.height) { P.splice(i, 1); continue; }
      ctx.globalAlpha = Math.max(0, p.life); ctx.fillStyle = p.foam ? '#fffbe8' : '#f7dc6f';
      ctx.beginPath(); ctx.arc(p.x, p.y, p.r * (p.foam ? 1.8 : 1), 0, 7); ctx.fill();
    }
    ctx.globalAlpha = 1;
    if (t < 16 || P.length) requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);
}
// shareable race poster: a PNG for the group chat
function makePoster() {
  const s = S(), r = s.results; if (!r) return;
  const tr = TRACKS[r.ti], W = 1080, H = 1350, c = document.createElement('canvas'); c.width = W; c.height = H; const x = c.getContext('2d');
  const win = r.rows[0], wc = (s.teams[win.ti] || {}).color || '#e10600';
  const g = x.createLinearGradient(0, 0, 0, H); g.addColorStop(0, '#0b0b0f'); g.addColorStop(0.55, wc); g.addColorStop(1, '#050507'); x.fillStyle = g; x.fillRect(0, 0, W, H);
  x.fillStyle = 'rgba(255,255,255,.06)'; for (let i = 0; i < 14; i++) x.fillRect(i * 90 - 200, 0, 30, H);
  x.fillStyle = '#e10600'; x.fillRect(60, 70, 14, 120);
  x.fillStyle = '#fff'; x.font = '900 40px system-ui, sans-serif'; x.fillText('BOX BOX · ' + (r.sprint ? 'SPRINT' : 'RACE') + ' RESULT', 95, 110);
  x.font = '900 86px system-ui, sans-serif'; x.fillText(tr.gp.toUpperCase(), 95, 190);
  x.font = '500 34px system-ui, sans-serif'; x.fillStyle = 'rgba(255,255,255,.75)'; x.fillText(`${tr.name} · Season ${s.season || 1} · Round ${r.round + 1}`, 95, 240);
  const pod = r.rows.slice(0, 3), sx = [540, 230, 850], sh = [420, 330, 290], lab = ['1', '2', '3'];
  pod.forEach((p, i) => { const t = s.teams[p.ti] || {}, bx = sx[i] - 140, by = 1050 - sh[i];
    x.fillStyle = 'rgba(0,0,0,.55)'; x.fillRect(bx, by, 280, sh[i]); x.fillStyle = t.color || '#888'; x.fillRect(bx, by, 280, 12);
    x.fillStyle = '#fff'; x.font = '900 120px system-ui, sans-serif'; x.textAlign = 'center'; x.fillText(lab[i], sx[i], by + 150);
    x.font = '800 34px system-ui, sans-serif'; x.fillText(p.name, sx[i], by + 215); x.font = '500 26px system-ui, sans-serif'; x.fillStyle = 'rgba(255,255,255,.7)'; x.fillText(p.team, sx[i], by + 255); x.textAlign = 'left'; });
  const imgs = pod.map((p) => { const im = new Image(); im.src = carImg(p.ti); return im; });
  const mine = r.rows.filter((p) => myTeams().some((m) => m.i === p.ti)).slice(0, 2);
  x.fillStyle = 'rgba(0,0,0,.6)'; x.fillRect(60, 1090, W - 120, 190); x.fillStyle = '#fff'; x.font = '800 30px system-ui, sans-serif';
  x.fillText(mine.length ? 'MY RESULT: ' + mine.map((p) => `${p.code} ${p.dnf ? 'DNF' : 'P' + p.pos}`).join(' · ') : `WINNER: ${win.name}`, 90, 1140);
  const fl = r.rows.find((p) => p.fl); x.font = '500 28px system-ui, sans-serif'; x.fillStyle = 'rgba(255,255,255,.8)';
  x.fillText(`🟣 Fastest lap: ${fl ? fl.name : '-'}${s.dotd && s.dotd.winner ? `   ⭐ Driver of the Day: ${s.dotd.winner}` : ''}`, 90, 1190);
  x.fillText(`🏎️ ${r.rows.filter((p) => !p.dnf).length} finishers · ${r.rows.filter((p) => p.dnf).length} DNF`, 90, 1240);
  setTimeout(() => {
    imgs.forEach((im, i) => { try { x.drawImage(im, sx[i] - 125, 1050 - sh[i] - 140, 250, 120); } catch (e) {} });
    c.toBlob((blob) => {
      const url = URL.createObjectURL(blob), name = `boxbox-${tr.gp.replace(/\s+/g, '-').toLowerCase()}.png`;
      const box = document.createElement('div'); box.className = 'postermodal';
      box.innerHTML = `<div class="pmb"><img src="${url}" alt="Race poster"><div class="pmr"><a class="btn green" href="${url}" download="${name}">⬇ DOWNLOAD</a>${navigator.canShare ? '<button class="btn dark" id="pshare">📤 SHARE</button>' : ''}<button class="btn dark" id="pclose">CLOSE</button></div></div>`;
      document.body.appendChild(box);
      box.querySelector('#pclose').onclick = () => box.remove();
      const sh2 = box.querySelector('#pshare'); if (sh2) sh2.onclick = () => { const f = new File([blob], name, { type: 'image/png' }); if (navigator.canShare({ files: [f] })) navigator.share({ files: [f], title: tr.gp + ' result' }).catch(() => {}); };
    }, 'image/png');
  }, 120);
}
// world champions: the biggest moment of the season. Full screen, before the podium, for everyone in the room.
function champKey(x) { return `${x.k}-${x.s}`; }
function titleHTML(x) {
  const s = S(), t = s.teams[x.ti] || {}, d = x.k === 'wdc' ? (t.drivers || []).find((y) => y.code === x.code) : null, mine = myTeams().some((m) => m.i === x.ti);
  const conf = Array.from({ length: 140 }, (_, i) => `<i style="left:${(i * 37) % 100}%;background:${['#ffd400', '#fff3b0', t.color || '#e10600', '#ffffff', t.accent2 || '#ffd400'][i % 5]};animation-delay:${(0.4 + ((i * 0.07) % 3)).toFixed(2)}s;animation-duration:${(2.4 + (i % 6) * 0.45).toFixed(1)}s"></i>`).join('');
  const how = x.final ? `Decided at the final round, the ${esc(x.gp)}` : `Clinched at the ${esc(x.gp)} with ${x.left} round${x.left > 1 ? 's' : ''} to spare`;
  const stat = (l, v) => `<div><b>${v}</b><small>${l}</small></div>`;
  const hero = x.k === 'wdc'
    ? `<div class="thero"><div class="thel">${d ? helmetSVG(helmetOf(t, d), 150) : ''}</div><div class="ttro">${TROPHY('#ffd400', '#a07800')}</div></div>`
    : `<div class="thero"><img class="tcar" src="${carImg(x.ti)}" alt=""><div class="ttro">${TROPHY('#ffd400', '#a07800')}</div></div>`;
  return `<div class="titlec ${x.k}" data-champ="${champKey(x)}" style="--c:${t.color || '#e10600'}"><div class="tglow"></div><div class="trays"></div><div class="conf">${conf}</div><canvas id="fworks"></canvas>
    <div class="tbox">
      <div class="tcrown">${x.k === 'wdc' ? '👑' : '🏛️'}</div>
      <div class="tkind">SEASON ${x.s} · ${x.k === 'wdc' ? "DRIVERS' WORLD CHAMPION" : "CONSTRUCTORS' WORLD CHAMPIONS"}</div>
      <h1 class="tname">${esc(x.name)}</h1>
      <div class="tteam">${x.k === 'wdc' ? esc(x.team) : esc((x.drivers || []).join(' · '))}${(() => { const o = s.players.filter((p) => p.team === x.ti).map((p) => p.name); return o.length ? ` · <span class="towner">run by ${esc(o.join(' & '))}</span>` : ''; })()}</div>
      ${hero}
      <div class="tstats">${stat('POINTS', x.pts)}${stat('WINS', x.wins)}${stat('PODIUMS', x.pods)}${x.k === 'wdc' ? stat('POLES', x.poles || 0) : ''}${x.rival ? stat(`AHEAD OF ${esc((x.k === 'wdc' ? x.rival.split(' ').slice(-1)[0] : x.rival).toUpperCase())}`, '+' + x.gap) : ''}</div>
      <p class="thow">${how}.${mine ? ' <b>This one is yours. 🏆</b>' : ''}</p>
      <button class="btn big" data-champclose="${champKey(x)}">${mine ? '🍾 CELEBRATE AND CONTINUE' : 'CONTINUE'}</button>
    </div></div>`;
}
function startTitle() {
  const el = document.querySelector('.titlec'); if (!el || el.dataset.go) return;
  el.dataset.go = '1';
  const timers = [setTimeout(() => SFX.fanfare(), 600), setTimeout(() => SFX.cheer(), 1400), setTimeout(() => SFX.pop(), 2600), setTimeout(() => SFX.cheer(), 3200), setTimeout(() => SFX.fanfare(), 5200)];
  const cv = el.querySelector('#fworks'), ctx = cv.getContext('2d'), P = [];
  const fit = () => { cv.width = innerWidth; cv.height = innerHeight; }; fit();
  const cols = ['#ffd400', '#ffffff', getComputedStyle(el).getPropertyValue('--c').trim() || '#e10600', '#fff3b0'];
  let next = 0;
  const loop = (now) => {
    if (!document.body.contains(el)) { timers.forEach(clearTimeout); return; }
    if (now > next) {                                   // a new firework burst every so often
      next = now + 380 + Math.random() * 520;
      const x = cv.width * (0.1 + Math.random() * 0.8), y = cv.height * (0.1 + Math.random() * 0.35), c = cols[Math.floor(Math.random() * cols.length)];
      for (let i = 0; i < 70; i++) { const a = (i / 70) * Math.PI * 2, v = 1.5 + Math.random() * 3.2; P.push({ x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, life: 1, c }); }
    }
    ctx.clearRect(0, 0, cv.width, cv.height);
    for (let i = P.length - 1; i >= 0; i--) {
      const p = P[i]; p.x += p.vx; p.y += p.vy; p.vy += 0.035; p.vx *= 0.985; p.life -= 0.012;
      if (p.life <= 0) { P.splice(i, 1); continue; }
      ctx.globalAlpha = Math.max(0, p.life); ctx.fillStyle = p.c; ctx.fillRect(p.x, p.y, 2.6, 2.6);
    }
    ctx.globalAlpha = 1;
    requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);
}
function renderResults() {
  const s = S(), r = s.results, tr = TRACKS[r.ti];
  const pod = r.rows.slice(0, 3), mine = myTeams(), seen = new Set();
  const podKey = `${s.season || 0}-${r.round}-${r.sprint ? 's' : 'g'}`;
  App.champSeen = App.champSeen || new Set();
  const champ = (r.champs || []).find((x) => !App.champSeen.has(champKey(x)));
  const cere = !champ && !r.sprint && pod.length === 3 && App.podSeen !== podKey ? ceremonyHTML(tr, pod, podKey) : '';
  return `${champ ? titleHTML(champ) : ''}${cere}${topbar(`<b class="tname">${esc(tr.gp).toUpperCase()} · ${r.sprint ? 'SPRINT RESULT' : 'RESULT'}</b>`)}
  <div class="page">
    <div class="postbar"><button class="btn dark" data-poster="1">📸 SHARE RACE POSTER</button></div>
    <div class="podium">${[1, 0, 2].map((i) => pod[i] ? `<div class="pd p${i + 1}" style="--c:${pod[i].color}"><span class="pp">${i + 1}</span><img src="${carImg(pod[i].ti)}" alt=""><b>${esc(pod[i].name)}</b><small>${esc(pod[i].team)}</small></div>` : '').join('')}</div>
    <div class="grid21">
      <section class="panel"><h4>CLASSIFICATION</h4>${r.slam ? `<div class="slam ${r.slam.kind === 'GRAND SLAM' ? 'gs' : ''}">${r.slam.kind === 'GRAND SLAM' ? '🏆 GRAND SLAM' : '🎩 HAT-TRICK'}: <b>${esc(r.slam.name)}</b> · pole, win, fastest lap${r.slam.kind === 'GRAND SLAM' ? ` and all ${r.slam.laps} laps led` : `, led ${r.slam.led}/${r.slam.laps} laps`}</div>` : ''}<table class="cls"><thead><tr><th>POS</th><th>DRIVER</th><th>TEAM</th><th>TIME</th><th title="Laps led">LED</th><th>PTS</th></tr></thead><tbody>
        ${r.rows.map((x) => { const own = driverOwner(x.ti, x.di); return `<tr class="${own ? 'human' : ''} ${mine.some((m) => m.i === x.ti) ? 'me' : ''}"><td>${x.pos}<small class="dlt">${x.grid > x.pos ? `▲${x.grid - x.pos}` : x.grid < x.pos ? `▼${x.pos - x.grid}` : ''}</small></td><td><i class="sw" style="background:${x.color}"></i>${esc(x.name)}${x.fl ? ' <em class="flb">FL</em>' : ''}${own ? ` <small>${esc(own)}</small>` : ''}</td><td>${esc(x.team)}</td><td class="mono">${esc(x.gap)}${x.pen ? ` <em class="pen">+${x.pen}s</em>` : ''}</td><td>${x.led || ''}</td><td><b>${x.pts || ''}</b></td></tr>`; }).join('')}
      </tbody></table></section>
      <section class="panel">${mine.filter((t) => !seen.has(t.i) && seen.add(t.i)).map((t) => { const m = r.money[t.i]; if (!m) { const pts = r.rows.filter((x) => x.ti === t.i).reduce((a, x) => a + x.pts, 0); return `<div class="earn" style="--c:${t.color}"><b>${esc(t.name)}</b><span>+${pts} SPRINT POINTS</span></div>`; } return `<div class="earn" style="--c:${t.color}"><b>${esc(t.name)}</b><span>+${m.pts} PTS · +${money(m.earn)} PRIZE MONEY · +${money(m.sponsor || 0)} SPONSORS · −${money(m.costs || 0)} WAGES</span>${(m.sponsorLines || []).filter((l) => l.bonus).map((l) => `<span class="good">✅ ${esc(l.name)}: ${esc(l.goal)} · +${money(l.bonus)}</span>`).join('')}${m.obj ? `<span class="${m.obj.done ? 'good' : 'bad'}">${m.obj.done ? '✅' : '❌'} ${esc(m.obj.txt)}${m.obj.done ? ` · +${money(m.obj.reward)}` : ''}</span>` : ''}</div>`; }).join('')}
        ${s.settings.mode === 'coop' ? playersTable() : ''}
        ${!r.sprint ? dotdCard() : ''}
        ${r.preds && r.preds.length ? `<div class="predres"><h5>🔮 PREDICTIONS</h5>${r.preds.map((x) => `<div class="kv"><span>${esc(x.name)} <small>${x.picks.map(esc).join(' · ')}</small></span><b class="${x.pts >= 10 ? 'gold' : ''}">+${x.pts} · ${x.total} total</b></div>`).join('')}</div>` : ''}
        ${!r.sprint ? mine.filter((t, i, a) => a.findIndex((x) => x.i === t.i) === i).map((t) => pressCard(t)).join('') : ''}
        ${readyButtons(r.sprint ? 'ON TO GRAND PRIX QUALIFYING' : 'CONTINUE TO TEAM HQ', 'READY · WAITING')}${readyList()}</section>
    </div>
    ${r.charts ? chartsHTML() : ''}
  </div>`;
}
// post-race charts: positions lap by lap, lap times, gap to the leader, tyre stints
const CHART_TABS = [['pos', 'POSITIONS'], ['lt', 'LAP TIMES'], ['gap', 'GAP TO LEADER'], ['tyre', 'TYRE STRATEGY']];
function chartsHTML() {
  App.chart = App.chart || 'pos';
  return `<section class="panel charts"><h4>📈 RACE CHARTS</h4>
    <div class="tabs">${CHART_TABS.map(([k, l]) => `<button class="${App.chart === k ? 'on' : ''}" data-chart="${k}">${l}</button>`).join('')}</div>
    <canvas id="chartcv"></canvas>
    <p class="hint">Your drivers and the top 3 are highlighted. Yellow bands are safety car / VSC laps. Click a driver's name on the right to highlight them.</p></section>`;
}
function drawChart() {
  const cv = document.getElementById('chartcv'), s = S(), ch = s && s.results && s.results.charts;
  if (!cv || !ch) return;
  const W = cv.clientWidth || 900, H = App.chart === 'tyre' ? Math.max(300, ch.cars.length * 20 + 50) : 380, dpr = window.devicePixelRatio || 1;
  cv.width = W * dpr; cv.height = H * dpr; cv.style.height = H + 'px';
  const ctx = cv.getContext('2d'); ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, W, H);
  const mineTi = new Set(myTeams().map((t) => t.i)), top3 = new Set(s.results.rows.slice(0, 3).map((r) => r.id)), pickId = App.chartPick;
  const hot = (c) => c.id === pickId || mineTi.has(c.ti) || top3.has(c.id);
  const L0 = 46, R0 = 64, T0 = 16, B0 = 30, w = W - L0 - R0, h = H - T0 - B0, N = ch.laps;
  const X = (lap) => L0 + (lap / Math.max(1, N)) * w;
  ctx.font = '11px Montserrat, sans-serif'; ctx.fillStyle = '#888'; ctx.strokeStyle = '#2a2a30'; ctx.lineWidth = 1;
  if (App.chart !== 'tyre') {
    ch.sc.forEach((v, L) => { if (v) { ctx.fillStyle = 'rgba(255,212,0,.09)'; ctx.fillRect(X(L - 1), T0, X(L) - X(L - 1), h); } });
    ctx.fillStyle = '#888';
    for (let L = 0; L <= N; L += Math.max(1, Math.round(N / 10))) { ctx.beginPath(); ctx.moveTo(X(L), T0); ctx.lineTo(X(L), T0 + h); ctx.stroke(); ctx.fillText(L, X(L) - 4, H - 10); }
  }
  const order = ch.cars.slice().sort((a, b) => hot(a) - hot(b));            // highlighted lines on top
  const label = (c, x, y) => { ctx.fillStyle = c.color; ctx.font = (hot(c) ? 'bold ' : '') + '11px Montserrat, sans-serif'; ctx.fillText(c.code, x, y + 4); App.chartHit.push({ id: c.id, x, y }); };
  App.chartHit = [];
  cv.onclick = (e) => { const b = cv.getBoundingClientRect(), mx = e.clientX - b.left, my = e.clientY - b.top; let best = null, bd = 30;
    for (const hh of App.chartHit) { const dd = Math.hypot(hh.x + 12 - mx, hh.y - my); if (dd < bd) { bd = dd; best = hh; } }
    App.chartPick = best ? (App.chartPick === best.id ? null : best.id) : null; drawChart(); };
  if (App.chart === 'pos') {
    const n = ch.cars.length, Y = (p) => T0 + ((p - 1) / Math.max(1, n - 1)) * h;
    for (let p = 1; p <= n; p += p < 10 ? 1 : 2) { ctx.fillStyle = '#666'; ctx.fillText('P' + p, 8, Y(p) + 4); }
    for (const c of order) {
      ctx.strokeStyle = c.color; ctx.globalAlpha = hot(c) ? 1 : 0.28; ctx.lineWidth = hot(c) ? 3 : 1.5; ctx.beginPath();
      ctx.moveTo(X(0), Y(c.grid)); let lastP = c.grid, lastL = 0;
      for (let L = 1; L <= N; L++) if (c.pos[L] != null) { ctx.lineTo(X(L), Y(c.pos[L])); lastP = c.pos[L]; lastL = L; }
      ctx.stroke(); ctx.globalAlpha = 1;
      if (c.out != null) { ctx.fillStyle = '#ff4f5e'; ctx.fillText('✕', X(lastL) - 3, Y(lastP) + 4); }
      else label(c, X(N) + 6, Y(lastP));
      for (const pl of c.pit) if (c.pos[pl] != null && hot(c)) { ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.arc(X(pl), Y(c.pos[pl]), 3, 0, 7); ctx.fill(); }
    }
  } else if (App.chart === 'lt' || App.chart === 'gap') {
    const key = App.chart === 'lt' ? 'lt' : 'gap', vals = [];
    for (const c of ch.cars) for (let L = 2; L <= N; L++) { const v = c[key][L]; if (v != null && !ch.sc[L] && !(key === 'lt' && c.pit.includes(L))) vals.push(v); }
    vals.sort((a, b) => a - b);
    const lo = key === 'lt' ? vals[0] - 0.3 : 0, hi = key === 'lt' ? vals[Math.floor(vals.length * 0.97)] + 0.5 : Math.min(vals[vals.length - 1] || 60, 90);
    const Y = (v) => T0 + clampN((v - lo) / Math.max(0.1, hi - lo), 0, 1) * h;
    for (let k = 0; k <= 4; k++) { const v = lo + ((hi - lo) * k) / 4; ctx.fillStyle = '#666'; ctx.fillText(key === 'lt' ? Sim.fmtLap(v).slice(-6) : `+${v.toFixed(0)}s`, 2, Y(v) + 4); }
    for (const c of order) {
      ctx.strokeStyle = c.color; ctx.globalAlpha = hot(c) ? 1 : 0.22; ctx.lineWidth = hot(c) ? 2.5 : 1.2; ctx.beginPath(); let first = true, lx = 0, ly = 0;
      for (let L = key === 'lt' ? 2 : 1; L <= N; L++) { const v = c[key][L]; if (v == null) continue; if (key === 'lt' && (c.pit.includes(L) || ch.sc[L])) { first = true; continue; } const x = X(L), y = Y(v); if (first) ctx.moveTo(x, y); else ctx.lineTo(x, y); first = false; lx = x; ly = y; }
      ctx.stroke(); ctx.globalAlpha = 1; if (hot(c) && lx) label(c, Math.min(lx + 6, W - R0 + 6), ly);
    }
  } else {                                                                 // tyre stints, finishing order
    const rowsOrd = s.results.rows.map((r) => ch.cars.find((c) => c.id === r.id)).filter(Boolean), rowH = (H - 40) / rowsOrd.length;
    for (let L = 0; L <= N; L += Math.max(1, Math.round(N / 10))) { ctx.fillStyle = '#666'; ctx.fillText(L, X(L) - 4, H - 10); }
    rowsOrd.forEach((c, i) => {
      const y = 10 + i * rowH; ctx.fillStyle = hot(c) ? '#fff' : '#999'; ctx.font = (hot(c) ? 'bold ' : '') + '11px Montserrat, sans-serif'; ctx.fillText(c.code, 6, y + rowH * 0.7);
      c.stints.forEach((st, k) => {
        const to = k < c.stints.length - 1 ? c.stints[k + 1].from : c.last, T = TYRES[st.c] || {};
        ctx.fillStyle = T.color || '#ccc'; rr(ctx, X(st.from) + 1, y + 3, Math.max(2, X(to) - X(st.from) - 2), rowH - 6, 4); ctx.fill();
        if (X(to) - X(st.from) > 22) { ctx.fillStyle = st.c === 'H' || st.c === 'M' ? '#111' : '#fff'; ctx.fillText(st.c, X(st.from) + 6, y + rowH * 0.68); }
      });
      if (c.out != null) { ctx.fillStyle = '#ff4f5e'; ctx.fillText('DNF', X(c.last) + 4, y + rowH * 0.7); }
    });
  }
}
const clampN = (v, a, b) => Math.max(a, Math.min(b, v));

function renderFinal() {
  const s = S();
  const drivers = s.teams.flatMap((t) => t.drivers.map((d) => ({ ...d, t }))).sort((a, b) => b.points - a.points || b.wins - a.wins);
  const teams = s.teams.slice().sort((a, b) => b.points - a.points);
  const humans = teams.filter((t) => t.owner), ai = teams.filter((t) => !t.owner);
  const coop = s.settings.mode === 'coop', total = humans.reduce((a, t) => a + t.points, 0), won = coop && ai.length && total > ai[0].points;
  return `${topbar('<b class="tname">SEASON COMPLETE</b>')}
  <div class="page">
    <div class="champ panel"><span class="chq big"></span>
      ${coop ? `<h1>${won ? 'YOU BEAT THE AI! 🏆' : 'THE AI WINS THIS TIME'}</h1><p>PLAYERS ${total} PTS · ${esc(ai[0] ? ai[0].name : '')} ${ai[0] ? ai[0].points : 0} PTS</p>` : ''}
      <h2>${esc(drivers[0].name)}</h2><p>DRIVERS' CHAMPION · ${esc(drivers[0].t.name)} · ${drivers[0].points} PTS</p>
      <p>CONSTRUCTORS' CHAMPION: <b style="color:${teams[0].color}">${esc(teams[0].name)}</b></p>
      <button class="btn green big revbtn" data-act="review">🎬 WATCH THE SEASON ${s.season || 1} REVIEW</button>
      ${!coop && humans.length ? `<h3>BRAGGING RIGHTS</h3>${playersTable()}` : ''}
      ${isHost() ? `<div class="finbtns"><button class="btn green big" data-act="nextseason">START SEASON ${(s.season || 1) + 1} · KEEP CAREER</button><button class="btn dark" data-act="newseason">NEW GAME FROM SCRATCH</button></div>` : '<p class="hint">Waiting for the host to start the next season…</p>'}
    </div>
    ${swapAsksHTML()}${seatsHere().map((p) => switchHTML(p.id)).join('')}
    ${awardsHTML(s.awards)}
    ${s.seasonPrize ? `<section class="panel"><h4>END-OF-SEASON PRIZE MONEY</h4><table class="cal"><thead><tr><th>POS</th><th>TEAM</th><th>CONSTRUCTORS' PRIZE</th><th>DRIVERS' BONUS</th><th>TOTAL</th></tr></thead><tbody>
      ${s.seasonPrize.map((o) => { const t = s.teams[o.ti]; return `<tr class="${t.owner ? 'next' : ''}"><td>${o.pos}</td><td><i class="sw" style="background:${t.color}"></i>${esc(t.name)}</td><td>+${money(o.prize)}</td><td>${o.drv ? `+${money(o.drv)} <small>${esc(o.drvNames.join(', '))}</small>` : ''}</td><td><b>+${money(o.prize + o.drv)}</b></td></tr>`; }).join('')}
    </tbody></table><p class="hint">Keeping the career carries over money, staff, sponsors and drivers. Next season's cars start in the same order as this year's: every car drops back by the same amount, and everything in the next-season car fund comes on top.</p></section>` : ''}
    ${standingsTables()}
  </div>`;
}

/* ===================== input ===================== */
// Race controls react on pointer-down: the panels redraw several times a second, and a click (down + up) can land
// on a button that was just replaced. The change also shows immediately instead of after the host's next update.
const FAST = '[data-ers],[data-otarm],[data-cmpref],[data-cmpmine],[data-cmpclear],[data-qtow],[data-order],[data-side],[data-qstay],[data-mode],[data-next],[data-cancel],[data-qrun],[data-qtyre],[data-qmode],[data-speed],[data-act="pause"],[data-cam],[data-gapmode],.tr[data-follow],.bt[data-follow],.follow';
// The live panels are redrawn several times a second. If that happens between pressing and letting go, the browser
// never reports a click, so presses are handled here: most buttons (and BOX BOX with a mouse) act the moment they're
// pressed; the rest, and BOX BOX on a touch screen (where the press may be the start of a scroll), when the finger lifts.
const PRESS = { b: null, x: 0, y: 0, done: 0 };
document.addEventListener('pointerdown', () => { if (Snd.on && (!Snd.ctx || Snd.ctx.state !== 'running')) sctx(); }, { capture: true });
function pressNow(b, e) {
  PRESS.x = e.clientX; PRESS.y = e.clientY;
  PRESS.done = performance.now();                                    // the click that may follow is this same press
  if (doublePress(b)) return;
  optimistic(b.dataset);
  handlePress(b, e);
}
document.addEventListener('pointerdown', (e) => {
  PRESS.b = null; PRESS.done = 0;
  if (e.button !== 0) return;
  const b = e.target.closest('button, .tr[data-follow], .bt[data-follow]');
  if (!b || !b.closest('.live') || b.disabled) return;
  if (b.matches(FAST) || (e.pointerType === 'mouse' && b.matches('[data-box],[data-servedt]'))) return pressNow(b, e);
  PRESS.b = b; PRESS.x = e.clientX; PRESS.y = e.clientY;
});
document.addEventListener('pointerup', (e) => {
  const b = PRESS.b; PRESS.b = null;
  if (!b || Math.hypot(e.clientX - PRESS.x, e.clientY - PRESS.y) > 14) return;
  if (!b.isConnected || b.matches('[data-box],[data-servedt]')) pressNow(b, e);       // redrawn under the finger: no click will come
});
document.addEventListener('pointercancel', () => { PRESS.b = null; });               // it was a scroll
// a BOX button that has just appeared or moved (a line popped in above it) can't be hit by accident
const BOXPOS = new Map(), TABBAR = { el: null, x: 0 };
function watchBoxes() {
  const now = performance.now(), seen = new Set();
  document.querySelectorAll('.live [data-box]').forEach((b) => {
    const k = (b.dataset.car || '') + '|' + b.className.split(' ')[0], r = b.getBoundingClientRect(), o = BOXPOS.get(k);
    seen.add(k);
    const m = b.closest('.side'), y = r.top + (m ? m.scrollTop : 0) + window.scrollY;                  // scrolling isn't moving
    if (!o || Math.abs(o.y - y) > 14 || Math.abs(o.x - r.left) > 14) BOXPOS.set(k, { x: r.left, y, at: now, was: o ? { x: o.x, y: o.y, w: r.width, h: r.height, dy: r.top - y } : null });
  });
  for (const k of BOXPOS.keys()) if (!seen.has(k)) BOXPOS.delete(k);
  // phones: the HQ tab bar scrolls sideways. When the screen is redrawn, put it back where it was and keep the open tab in view.
  const tb = document.querySelector('.tabbar');
  if (tb && tb !== TABBAR.el) {
    TABBAR.el = tb;
    tb.scrollLeft = TABBAR.x;
    const on = tb.querySelector('button.on');
    if (on && (on.offsetLeft < tb.scrollLeft || on.offsetLeft + on.offsetWidth > tb.scrollLeft + tb.clientWidth)) tb.scrollLeft = Math.max(0, on.offsetLeft - 8);
    tb.addEventListener('scroll', () => { TABBAR.x = tb.scrollLeft; }, { passive: true });
  }
  requestAnimationFrame(watchBoxes);
}
requestAnimationFrame(watchBoxes);
function boxJustMoved(b) {
  const o = BOXPOS.get((b.dataset.car || '') + '|' + b.className.split(' ')[0]);
  if (!o) return true;
  if (performance.now() - o.at >= 250) return false;
  const w = o.was, px = PRESS.x, py = PRESS.y;                        // it moved, but the pointer was on it before too: a real press
  return !(w && px >= w.x && px <= w.x + w.w && py >= w.y + w.dy && py <= w.y + w.dy + w.h);
}
// a quick second press must not undo the first: BOX BOX turns into CANCEL (and back) right under the pointer
function doublePress(b) {
  const now = performance.now(), d = b.dataset;
  if (d.cancel) return now - (App.boxAt || 0) < 450;
  if (d.box) return now - (App.cancelAt || 0) < 450 || boxJustMoved(b);
  return false;
}
function optimistic(d) {
  const v = liveView(), c = v && v.cars && v.cars.find((x) => x.id === +(d.car ?? d.cancel ?? d.qrun));
  if (!c) return;
  if (d.mode) c.mode = d.mode;
  if ((d.box || d.cancel) && !App.G) {                       // the host's own screen is already up to date
    const lap = d.box ? (c.box ? c.boxLap : boxLapOf(c, viewT(), v.laps)) : null;
    if (d.box && lap == null) return;
    App.calls = App.calls || {}; App.calls[c.id] = { box: d.box || null, lap, at: performance.now() };
    c.box = d.box || null; c.boxLap = lap;
  }
  if (d.qtyre) c.tyre = d.qtyre;
  if (d.qmode) c.qmode = d.qmode;
  if (d.qstay != null) c.stay = d.qstay === '1';
  if (d.order != null) c.order = d.order || null;
  if (d.ers) { if (d.ers === 'eng') c.ersAuto = true; else { c.ers = d.ers; c.ersAuto = false; } App.built = null; }
  if (d.otarm != null) c.otArm = d.on === '1';
}
document.addEventListener('click', (e) => {
  const b = e.target.closest('button, input[type=checkbox], .tr[data-follow], .bt[data-follow], .mback');
  if (!b) return;
  if (performance.now() - PRESS.done < 1500 && PRESS.done && b.closest('.live')) return;   // already handled on press
  if (b.closest('.live')) { if (doublePress(b)) return; optimistic(b.dataset); }
  handlePress(b, e);
});
function handlePress(b, e) {
  const d = b.dataset, seat = d.seat || App.seat;
  if (d.seattab) { App.seat = d.seat; render(); return; }
  if (d.copy) { navigator.clipboard?.writeText(d.copy).then(() => toast('Invite link copied'), () => prompt('Copy this link:', d.copy)); return; }
  if (d.tab) { App.tab = d.tab; if (d.dsubgo) App.dsub = d.dsubgo; App.built = null; render(); window.scrollTo(0, 0); return; }
  if (d.rpclip != null) { RP.clip = +d.rpclip; RP.t = null; RP.playing = true; App.built = null; render(); return; }
  if (d.rpsess != null) { RP.sess = +d.rpsess; RP.clip = 0; RP.t = null; RP.reel = false; RP.done = false; RP.card = null; App.built = null; render(); return; }
  if (d.rpnav) { RP.done = false; RP.card = null; const n = (rpSessions()[RP.sess] || { clips: [] }).clips.length; RP.clip = Math.max(0, Math.min(n - 1, RP.clip + +d.rpnav)); RP.t = null; App.built = null; render(); return; }
  if (d.rpplay) { RP.playing = !RP.playing; App.built = null; render(); return; }
  if (d.rpreel) {
    RP.reel = !RP.reel; RP.done = false; RP.card = null; RP.t = null; RP.playing = true;
    if (RP.reel) { RP.clip = 0; RP.rate = Math.max(RP.rate, 0.5); const sess = rpSessions()[RP.sess]; App.built = null; render(); if (sess) rpCard(reelIntro(sess), 2600); }
    else { App.built = null; render(); }
    return;
  }
  if (d.rpre) { RP.t = null; RP.playing = true; App.built = null; render(); return; }
  if (d.statseason) { App.statS = +d.statseason; App.built = null; render(); return; }
  if (d.rprate) { RP.rate = +d.rprate; App.built = null; render(); return; }
  if (d.rpall != null && b.type === 'checkbox') { RP.all = b.checked; return; }
  if (d.dsub) { App.dsub = d.dsub === 'comp' ? 'comp' : 'drivers'; App.built = null; render(); return; }
  if (d.comp) {
    if (d.comp === 'mode') return act({ t: 'comp', op: 'mode', di: +d.di, mode: d.cm, seat });
    if (d.comp === 'fit') return act({ t: 'comp', op: 'fit', di: +d.di, kind: d.ck, idx: +d.idx, seat });
    if (d.comp === 'new') {
      if (d.conf && App.confirmComp !== d.conf) { App.confirmComp = d.conf; App.built = null; render(); return; }   // penalties need a second tap
      App.confirmComp = null;
      return act({ t: 'comp', op: 'new', di: +d.di, kind: d.ck, up: d.up === '1', seat });
    }
  }
  if (d.parc != null) { App.parc = App.parc === +d.parc ? null : +d.parc; App.confirmComp = null; App.built = null; render(); return; }
  if (d.compup != null) { App.compUp = d.compup === '1'; App.built = null; render(); return; }
  if (d.compauto != null && b.type === 'checkbox') return act({ t: 'comp', op: 'auto', on: b.checked, seat });
  if (d.press != null) return act({ t: 'press', i: +d.press, seat });
  if (d.dotd != null) return act({ t: 'dotd', id: +d.dotd, seat });
  if (d.chart) { App.chart = d.chart; App.built = null; render(); return; }
  if (d.hdi != null) { App.hdi = +d.hdi; App.helm = null; App.built = null; render(); return; }
  if (d.hpat) { const t = myTeams().find((x) => x.seat === seat) || myTeams()[0]; const di = App.hdi ?? myDriversIn(t)[0].di; const cur = (App.helm && App.helm.di === di && App.helm.ti === t.i) ? App.helm.h : helmetOf(t, t.drivers[di]); App.helm = { ti: t.i, di, h: { ...cur, p: d.hpat } }; App.built = null; render(); return; }
  if (d.hsave != null) { const t = myTeams().find((x) => x.seat === seat) || myTeams()[0]; const di = +d.hsave; const h = (App.helm && App.helm.di === di && App.helm.ti === t.i) ? App.helm.h : helmetOf(t, t.drivers[di]); App.helm = null; toast('Helmet saved'); return act({ t: 'helmet', di, h, seat }); }
  if (d.predslot != null) { const sel = [0, 1, 2].map((k) => { const el = document.querySelector(`[data-predpick="${k}"]`); return el ? +el.value : -1; }); if (sel.some((v) => v < 0) || new Set(sel).size < 3) return toast('Pick three different drivers.'); return act({ t: 'pred', picks: sel, seat }); }
  if (d.acad != null) return act({ t: 'acad', mi: +d.acad, seat });
  if (d.acadrel != null) return act({ t: 'acadrel', ai: +d.acadrel, seat });
  if (d.acadpro != null) return act({ t: 'acadpro', ai: +d.acadpro, di: +d.di, seat });
  if (d.rookierun != null) return act({ t: 'rookierun', ai: +d.rookierun, di: +d.di, seat });
  if (d.hire != null) return act({ t: 'hire', name: d.hire, di: d.di != null ? +d.di : 0, seat });
  if (d.mtab != null) { App.mtab = d.mtab; App.built = null; render(); return; }
  if (d.engtab != null) { App.engOpen = !App.engOpen; App.built = null; renderLive && renderLive(); return; }
  if (d.servedt != null) return act({ t: 'servedt', car: +d.servedt, seat, at: viewT() });
  if (d.resign != null) return act({ t: 'resign', code: d.resign, seat });
  if (d.feud != null) return act({ t: 'feud', to: +d.feud, seat });
  if (d.celeb != null) return act({ t: 'celebrate', k: d.celeb, key: d.key, seat });
  if (d.nsub != null) { App.nsub = d.nsub; App.built = null; render(); return; }
  if (d.poster != null) { makePoster(); return; }
  if (d.launchclose != null) { App.launchSeen = S().season; const el = document.querySelector('.launch'); if (el) el.remove(); return; }
  if (d.appeal != null) return act({ t: 'appeal', car: +d.appeal, seat });
  if (d.dl) { const D = App.deal || {}; D[d.dl] = d.dv === '' ? null : +d.dv; if (d.dl === 'to') { D.get = null; } if (d.dl === 'cash') D.cash = Math.max(-80, Math.min(80, D.cash)); App.deal = D; App.built = null; render(); return; }
  if (d.dealsend != null) { const D = App.deal || {}; act({ t: 'deal', to: D.to, give: D.give, get: D.get, cash: D.cash || 0, seat }); App.deal = { ...D, give: null, get: null, cash: 0 }; return; }
  if (d.dealans != null) return act({ t: 'dealans', id: +d.dealans, yes: d.yes === '1', withdraw: d.withdraw === '1', seat });
  if (d.cam) {
    if (d.cam === 'in') camZoomBy(1.6); else if (d.cam === 'out') camZoomBy(1 / 1.6);
    else if (d.cam === 'me') { if (Cam.mode === 'me') Cam.myIdx++; camMode('me'); if (!myCars().length) toast("You don't have a car out there."); }
    else camMode(d.cam);
    return;
  }
  if (d.follow != null && b.classList.contains('tr') && App.S && App.S.phase === 'quali' && App.sideTab === 'times') {   // picking drivers to compare
    const id = +d.follow, L = (App.cmp = App.cmp || []);
    if (L.includes(id)) L.splice(L.indexOf(id), 1); else if (L.length < 6) L.push(id); else toast('Up to 6 drivers. Tap one to remove it first.');
    renderLive(); return;
  }
  if (d.fs) { goLandscape(); return; }
  if (d.champclose) { (App.champSeen = App.champSeen || new Set()).add(d.champclose); App.built = null; render(); return; }
  if (d.cmpref) { App.cmpRef = d.cmpref; renderLive(); return; }
  if (d.cmpmine) { App.cmpMine = +d.cmpmine; renderLive(); return; }
  if (d.cmpclear) { App.cmp = []; renderLive(); return; }
  if (d.follow != null) { camMode('car', +d.follow); if (b.classList.contains('tr')) { App.watch = +d.follow; renderLive(); } return; }
  if (d.side) { App.sideTab = d.side; renderLive(); return; }
  if (d.stab) { App.standTab = d.stab; renderModal(); return; }
  if (d.next) {                                  // choose the next tyre; if a stop is already called, change it
    App.next[d.car] = d.next;
    const c = myCars().find((x) => x.id === +d.car);
    if (c && c.box) { if (!App.G) { App.calls = App.calls || {}; App.calls[c.id] = { box: d.next, lap: c.boxLap, at: performance.now() }; c.box = d.next; } act({ t: 'box', car: +d.car, tyre: d.next, seat, at: viewT() }); }
    renderLive();
    return;
  }
  if (d.swopen != null) { App.swOpen = d.swopen === '1'; App.swConf = null; App.built = null; render(); return; }
  if (d.switch != null) {
    const key = `${seat}.${d.switch}`;
    if (App.swConf !== key) { App.swConf = key; App.built = null; render(); return; }                       // second tap to be sure
    App.swConf = null; App.swOpen = false; App.liv = null;
    return act({ t: 'switch', team: +d.switch, seat });
  }
  if (d.swans) { App.liv = null; return act({ t: 'switchans', id: +d.swans, yes: d.yes === '1', seat }); }
  if (d.pick != null) return act({ t: 'pick', team: +d.pick, car: d.car != null ? +d.car : undefined, seat });
  if (d.cal) return act({ t: 'settings', calMode: d.cal });
  if (d.caltog != null) return act({ t: 'settings', calTog: +d.caltog });
  if (d.caldo) return act({ t: 'settings', calDo: d.caldo });
  if (d.set) { const v = d.set === 'equal' || d.set === 'catchup' ? d.v === '1' : d.set === 'races' || d.set === 'dist' ? +d.v : d.v; return act({ t: 'settings', [d.set]: v }); }
  if (d.staff) return act({ t: 'staff', k: d.staff, dir: +d.dir, seat });
  if (d.sign != null) return act({ t: 'sponsor', i: +d.sign, seat });
  if (d.drop) return act({ t: 'unsponsor', name: d.drop, seat });
  if (d.invest != null) return act({ t: 'invest', seat });
  if (d.fuelcar != null) { const c = (S().race.cars || []).find((x) => x.id === +d.fuelcar); if (c) act({ t: 'fuel', car: +d.fuelcar, kg: (c.fuel || 0) + +d.dkg, seat }); return; }
  if (d.retire != null) { if (App.confirmRetire === +d.retire) { App.confirmRetire = null; act({ t: 'retire', car: +d.retire, seat }); } else { App.confirmRetire = +d.retire; renderLive(); } return; }
  if (d.offerto != null) { const o = offerState(d.offerto); act({ t: 'offer', team: o.team, di: o.di, salary: o.salary, years: o.years, bonus: o.bonus, no1: o.no1, into: o.seat, seat }); return; }
  if (d.ofk) { const o = offerState(d.ofk); if (d.ofv === 'no1') o.no1 = !o.no1; else o[d.ofv] = +d.val; App.built = null; render(); return; }
  if (d.livpat) { App.liv = { ...curLivery(), pattern: d.livpat }; App.built = null; render(); return; }
  if (d.livfin) { App.liv = { ...curLivery(), finish: d.livfin }; App.built = null; render(); return; }
  if (d.livpre != null) { const p = presetOf(null, d.livpre); if (p) { const { name, ...look } = p; App.liv = { wing: null, finish: 'gloss', ...curLivery(), ...look, finish: look.finish || 'gloss' }; App.built = null; render(); } return; }
  if (d.livsave != null) { act({ t: 'livery', livery: curLivery(), seat }); return; }
  if (d.livreset != null) { App.liv = null; act({ t: 'livery', livery: { reset: true }, seat }); App.built = null; render(); return; }
  if (d.hire != null) return act({ t: 'hirestaff', i: +d.hire, seat });
  if (d.order != null) return act({ t: 'order', car: +d.car, o: d.order || null, seat });
  if (d.df) return act({ t: 'setup', df: d.df, di: +d.di, seat });
  if (d.signfree != null) return act({ t: 'signdrv', free: +d.signfree, di: +d.di, seat });
  if (d.signteam != null) return act({ t: 'signdrv', team: +d.signteam, from: +d.from, di: +d.di, seat });
  if (d.qrun) return act({ t: 'qrun', car: +d.qrun, seat });
  if (d.qtow != null) return act({ t: 'qtow', giver: d.qtow === '' ? null : +d.qtow, seat });
  if (d.qtyre) return act({ t: 'qtyre', car: +d.car, tyre: d.qtyre, seat });
  if (d.qmode) return act({ t: 'qmode', car: +d.car, mode: d.qmode, seat });
  if (d.qstay != null) return act({ t: 'qstay', car: +d.car, on: d.qstay === '1', seat });
  if (d.tyre) return act({ t: 'tyre', car: +d.car, tyre: d.tyre, seat });
  if (d.mode) return act({ t: 'mode', car: +d.car, mode: d.mode, seat });
  if (d.ers) return act({ t: 'ers', car: +d.car, mode: d.ers, seat });
  if (d.otarm != null) return act({ t: 'otarm', car: +d.otarm, on: d.on === '1', seat });
  if (d.box) { App.boxAt = performance.now(); act({ t: 'box', car: +d.car, tyre: d.box, seat, at: viewT() }); renderLive(); return; }
  if (d.cancel) { App.cancelAt = performance.now(); act({ t: 'cancel', car: +d.cancel, seat, at: viewT() }); renderLive(); return; }
  if (d.auto != null && b.type === 'checkbox') return act({ t: 'auto', car: +d.auto, on: b.checked, seat });
  if (d.speed) return act({ t: 'speed', v: +d.speed });
  if (d.buy) return act({ t: 'buy', k: d.buy, seat });
  if (d.train) return act({ t: 'train', stat: d.train, di: +d.di, seat });
  if (d.emote) return act({ t: 'emote', e: d.emote });
  if (d.gapmode != null) { App.gapMode = d.gapmode; App.gapCache = null; renderLive(); return; }
  switch (d.act) {
    case 'start': case 'go': case 'pause': case 'unpick': case 'newseason': case 'nextseason': return act({ t: d.act });
    case 'ready': return act({ t: 'ready', seat });
    case 'review': openReview(); return;
    case 'sound': Snd.on = !Snd.on; store.set('boxbox.sound', Snd.on ? '1' : '0'); if (Snd.on) { sctx(); SFX.radio(); } else engineUpdate(null, false); App.built = null; render(); return;
    case 'spectate': return act({ t: 'spectate', seat });
    case 'mkopen': App.mk = { engine: 'Mercedes', no1: 0 }; App.built = null; render(); return;
    case 'mkclose': App.mk = null; App.built = null; render(); return;
    case 'mkeng': mkRead(); App.mk.engine = d.v; App.built = null; render(); return;
    case 'mkno1': mkRead(); App.mk.no1 = +d.v; App.built = null; render(); return;
    case 'mkgo': { mkRead(); act({ t: 'mkteam', o: { ...App.mk }, seat }); App.mk = null; App.built = null; return; }
    case 'addlocal': { const n = $('#lname').value.trim(); act({ t: 'addlocal', name: n || undefined }); return; }
    case 'standings': App.modal = App.modal ? null : 'standings'; renderModal(); return;
    case 'podclose': { const el = document.querySelector('.cere'); App.podSeen = el ? el.dataset.pod : App.podSeen; if (el) el.remove(); return; }
    case 'closemodal': App.modal = null; renderModal(); return;
    case 'menu': {
      const ph = S() && S().phase, mid = ph === 'quali' || ph === 'race';
      if (App.role === 'host' && ph && ph !== 'lobby') {
        const msg = (mid ? `Save & quit? This ${ph === 'quali' ? 'qualifying session' : 'race'} isn't finished, so you'll run it again when you resume. Everything finished before it is saved.` : 'Save & quit? You can resume from the main menu.')
          + (App.online ? ' Everyone in your room will be disconnected.' : '');
        if (!confirm(msg)) return;
        save();
      }
      location.href = location.pathname; return;
    }
    default:
  }
}
document.addEventListener('input', (e) => {
  const ds = e.target.dataset || {};
  if (ds.hcol || ds.hnum) {
    const t = myTeams().find((x) => x.seat === App.seat) || myTeams()[0]; if (!t) return;
    const di = App.hdi ?? myDriversIn(t)[0].di, cur = (App.helm && App.helm.di === di && App.helm.ti === t.i) ? App.helm.h : helmetOf(t, t.drivers[di]);
    App.helm = { ti: t.i, di, h: { ...cur, ...(ds.hcol ? { [ds.hcol]: e.target.value } : { n: +e.target.value || 0 }) } };
    const pv = document.querySelector('.hprev'); if (pv) pv.innerHTML = helmetSVG(App.helm.h, 230, 'id="hprev"');
  }
});
document.addEventListener('input', (e) => { const k = e.target.dataset && e.target.dataset.livcol; if (k) { App.liv = { ...curLivery(), [k]: e.target.value }; const img = document.querySelector('.livprev'); const tm = myTeams().find((x) => x.seat === App.seat) || myTeams()[0]; if (img && tm) img.src = carImg(tm.i, App.liv); } });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && App.modal) { App.modal = null; renderModal(); } });

function toast(msg) {
  const el = $('#toast');
  el.textContent = msg; el.hidden = false;
  clearTimeout(toast.t); toast.t = setTimeout(() => { el.hidden = true; }, 4500);
}
function setBusy(msg) { const el = $('#busy'); el.hidden = !msg; el.textContent = msg || ''; }

/* ===================== animation loop ===================== */
let lastUi = 0;
function frame(now) {
  const s = S();
  try { engineUpdate(s && (s.phase === 'race' ? s.race : s.phase === 'quali' ? s.quali : null), !!document.getElementById('map'), s && s.phase); if (s) soundEvents(s); } catch (e) { /* sound is optional */ }
  const v = s && (s.phase === 'race' ? s.race : s.phase === 'quali' ? s.quali : null);
  if (v) {
    const cv = $('#map');
    let wet = v.w;
    if (v.wprof && Cam.mode !== 'fit') {                       // rain on screen where the camera is, not everywhere
      const tc = v.cars.find((c) => c.id === (Cam.mode === 'me' ? (myCars()[0] || {}).id : Cam.target));
      if (tc) { const pr = s.phase === 'quali' ? qProgressCar(tc, viewT()) : vProgress(tc, viewT()); if (pr != null) wet = v.wprof[Math.floor((((pr % 1) + 1) % 1) * 8)] ?? v.w; }
    }
    const opts = { wet, phase: s.phase, quali: s.phase === 'quali', sc: !!(v.scCar ?? v.sc), x26: is26(), noPass: s.phase === 'race' && !!(v.sc || v.vsc), wprof: v.wprof, cell: v.cell, fx: v.fx, t: viewT(), speed: v.speed };
    if (cv) { drawMap(cv, v.ti, v.cars, { ...opts, interactive: true }); if (Cam.check) Cam.check(cv); }
    const mini = $('#mini');
    if (mini) drawMap(mini, v.ti, v.cars, { ...opts, mini: true });
    const lab = $('#camlabel');
    if (lab) { const txt = Cam.mode === 'fit' || Cam.mode === 'free' ? '' : Cam.label ? `🎥 ${Cam.mode === 'tv' || Cam.tvFallback ? 'TV · ' : ''}${Cam.label}` : ''; if (lab.textContent !== txt) lab.textContent = txt; lab.hidden = !txt; }
    document.querySelectorAll('[data-cam]').forEach((b) => b.classList.toggle('on', b.dataset.cam === Cam.mode));
    const L = $('#lights');
    if (L && s.phase === 'race') {
      const cd = v.countdown - (App.role === 'host' ? 0 : (now - App.recvAt) / 1000);
      L.hidden = !(cd > -0.9);
      if (!L.hidden) { const on = cd > 0 ? Math.min(5, Math.ceil((4 - cd) / 0.7)) : 0; setHTML(L, Array.from({ length: 5 }, (_, i) => `<i class="${i < on ? 'on' : ''}"></i>`).join('') + (cd <= 0 ? '<b>GO!</b>' : '')); }
    } else if (L) L.hidden = true;
    const B = $('#banner');
    if (B) {
      const txt = v.paused ? 'PAUSED' : s.phase === 'quali' ? (v.brk > 0 ? `${v.segName} STARTS IN ${Math.ceil(v.brk)}` : v.flag - viewT() <= 0 ? 'CHEQUERED FLAG' : '') : v.sc ? (v.scCar === false ? 'SAFETY CAR DEPLOYED · NO OVERTAKING' : 'SAFETY CAR') : v.vsc ? 'VIRTUAL SAFETY CAR' : v.over ? 'CHEQUERED FLAG' : '';
      if (B.textContent !== txt) B.textContent = txt;
      B.className = 'banner' + (txt ? ' show' + (v.sc || v.vsc ? ' sc' : '') : '');
    }
    if (now - lastUi > 250) { lastUi = now; renderLive(); }
  }
  requestAnimationFrame(frame);
}

window.addEventListener('beforeunload', (e) => { if (App.role === 'host' && App.online && App.G && App.G.phase !== 'lobby') { e.preventDefault(); e.returnValue = ''; } });
window.addEventListener('resize', () => { const s = S(); if (s && (s.phase === 'prerace' || s.phase === 'hq')) { App.built = null; render(); } });
// if anything breaks while starting up, show a way out instead of a blank page
function crashScreen(e) {
  const msg = esc(String((e && (e.message || e.reason)) || e || 'unknown error')).slice(0, 300);
  if (document.querySelector('.crash')) return;
  const d = document.createElement('div'); d.className = 'crash';
  d.innerHTML = `<div class="cbx"><h2>😬 Box Box hit a snag</h2><p>${msg}</p>
    <button class="btn green big" id="crReload">RELOAD</button>
    <button class="btn dark" id="crHome">OPEN THE HOME SCREEN (NO ROOM LINK)</button>
    <p class="hint">Your career saves are safe either way.</p></div>`;
  document.body.appendChild(d);
  d.querySelector('#crReload').onclick = () => location.reload();
  d.querySelector('#crHome').onclick = () => { location.href = location.pathname + '?v=' + Date.now(); };
}
window.addEventListener('error', (e) => { if (!$('#app') || !$('#app').innerHTML.trim()) crashScreen(e.error || e.message); });
try { render(); } catch (e) { console.error(e); crashScreen(e); }
requestAnimationFrame(frame);
if (!/^__/.test(BUILD)) checkVersion();
window.App = App;
const Dbg = { items: [] };
window.__dbg = { Soft, Cam,  mapItems: () => Dbg.items, vProgress, lapFrac, viewT, qProgressCar, act, render, changed, drawCarShape, drsZones, inDrs, RP };
window.Cam = Cam;
})();
