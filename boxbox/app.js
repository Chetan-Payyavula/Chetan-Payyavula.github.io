/* Box Box Manager: online lobby (PeerJS, host runs the sim) and all the screens. */
(() => {
'use strict';
const { TYRES, TRACKS, UPGRADES, SIM_RATE, LENGTHS, QSEG } = Sim;
const PREFIX = 'boxbox-mgr-26-';
const $ = (s, el = document) => el.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const store = {
  get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch (e) { /* private mode */ } },
};

const App = {
  role: null, online: false, G: null, S: null, recvAt: 0, myIds: [], seat: null,
  peer: null, conns: new Map(), hostConn: null, lastSent: 0, built: null, gapMode: 'gap', err: null, modal: null, standTab: 'drivers',
};

/* ===================== networking ===================== */
function peerOpts() {
  const q = new URLSearchParams(location.search), o = { debug: 1 };
  if (q.get('peerhost')) Object.assign(o, { host: q.get('peerhost'), port: +(q.get('peerport') || 9000), path: '/', secure: false });
  return o;
}
function genCode() { const a = 'ABCDEFGHJKMNPQRSTUVWXYZ'; return Array.from({ length: 4 }, () => a[Math.floor(Math.random() * a.length)]).join(''); }

function hostOnline(name, saved) {
  if (typeof Peer === 'undefined') return toast('Could not load the online library. Check your connection, or use "Play on one device".');
  const code = genCode();
  setBusy('Creating room…');
  const peer = new Peer(PREFIX + code, peerOpts());
  App.peer = peer;
  peer.on('open', () => { App.role = 'host'; App.online = true; startHosting(saved, code, name); });
  peer.on('connection', (conn) => {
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
    G.players.push({ id: 'L1', name, local: true, online: true, team: null, car: null });
  }
  App.G = G;
  App.myIds = G.players.filter((p) => p.local).map((p) => p.id);
  App.seat = App.myIds[0];
  if (code) history.replaceState(null, '', `${location.pathname}?join=${code}`);
  setInterval(hostTick, 50);
  changed();
}

function joinGame(code, name) {
  if (typeof Peer === 'undefined') return toast('Could not load the online library. Check your connection.');
  code = code.toUpperCase().replace(/[^A-Z]/g, '');
  if (code.length !== 4) return toast('Room codes have 4 letters.');
  setBusy('Joining room ' + code + '…');
  const peer = new Peer(peerOpts());
  App.peer = peer;
  peer.on('open', () => {
    const conn = peer.connect(PREFIX + code, { reliable: true });
    App.hostConn = conn;
    const timer = setTimeout(() => { if (!App.S) { setBusy(null); toast("Couldn't reach that room. Check the code and that the host still has the game open."); } }, 12000);
    conn.on('open', () => { conn.send({ t: 'hello', name }); });
    conn.on('data', (msg) => {
      if (msg.t === 'welcome') { App.role = 'client'; App.online = true; App.myIds = [msg.id]; App.seat = msg.id; clearTimeout(timer); history.replaceState(null, '', `${location.pathname}?join=${code}`); }
      if (msg.t === 'state') { setBusy(null); App.S = msg.j ? JSON.parse(msg.j) : msg.s; App.recvAt = performance.now(); render(); }
      if (msg.t === 'denied') { setBusy(null); toast(msg.why); }
    });
    conn.on('close', () => { App.err = 'The host left the game.'; render(); });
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
  App.S = s; App.recvAt = performance.now();
  if (App.conns.size) {
    const j = JSON.stringify(s);                 // JSON turns Infinity into null, which the binary packer can't send
    for (const c of App.conns.values()) if (c.open) c.send({ t: 'state', j });
  }
  App.lastSent = performance.now();
}
function changed() { save(); broadcast(); render(); }

function snapshot() {
  const G = App.G;
  return {
    phase: G.phase, code: G.code, online: App.online, round: G.round, calendar: G.calendar, settings: G.settings,
    players: G.players, ready: G.ready, feed: G.feed.slice(-40), results: G.results, history: G.history,
    teams: G.teams.map((t) => ({ i: t.i, name: t.name, short: t.short, color: t.color, aero: t.aero, power: t.power, rel: t.rel, owner: t.owner, owners: t.owners,
      money: t.money, lv: t.lv, points: t.points, obj: t.obj,
      drivers: t.drivers.map((d) => ({ name: d.name, code: d.code, pace: d.pace, points: d.points, wins: d.wins, podiums: d.podiums })) })),
    race: G.race && (G.phase === 'prerace' || G.phase === 'race') ? Sim.raceView(G) : null,
    quali: G.race && G.phase === 'quali' ? Sim.qualiView(G) : null,
  };
}

let lastTick = performance.now();
function hostTick() {
  const now = performance.now(), dt = Math.min(1.5, (now - lastTick) / 1000);
  lastTick = now;
  const G = App.G;
  if (G.phase !== 'race' && G.phase !== 'quali') return;
  const before = G.phase;
  Sim.advance(G, dt);
  if (G.phase !== before) { changed(); return; }
  const R = G.race;
  if (G.phase === 'race' && R.over) {
    R.overReal = (R.overReal || 0) + dt;
    if (R.overReal > 3) { Sim.finishRace(G); changed(); return; }
  }
  if (now - App.lastSent > 200) broadcast();
}

function save() {
  const G = App.G;
  if (!G || !['results', 'factory', 'final'].includes(G.phase)) return;
  store.set('boxbox.save', JSON.stringify({ ...G, race: null, savedAt: Date.now() }));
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
      Sim.feed(G, `${p.name} is back.`, 'chat');
    } else {
      if (G.players.length >= 12) { origin.conn.send({ t: 'denied', why: 'This room is full.' }); return; }
      p = { id: origin.peer, name, local: false, online: true, team: null, car: null };
      G.players.push(p);
      Sim.feed(G, `${name} joined.`, 'chat');
    }
    App.conns.set(origin.peer, origin.conn);
    origin.conn.send({ t: 'welcome', id: p.id });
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
      leaveTeam(G, p);
      if (mate) { const mine = cmd.car === 0 || cmd.car === 1 ? cmd.car : mate.car === 1 ? 0 : 1; p.car = mine; mate.car = 1 - mine; } else p.car = null;
      t.owners.push(p.id); syncOwner(t); p.team = t.i;
      break;
    }
    case 'unpick': if (G.phase === 'lobby') leaveTeam(G, p); break;
    case 'tname': if (team) team.name = String(cmd.name || '').slice(0, 22).trim() || team.name; break;
    case 'settings':
      if (!isHost || G.phase !== 'lobby') return;
      if ([3, 4, 6, 8, 10].includes(cmd.races)) G.settings.races = cmd.races;
      if (LENGTHS[cmd.len]) G.settings.len = cmd.len;
      if (typeof cmd.equal === 'boolean') G.settings.equal = cmd.equal;
      if (['versus', 'coop'].includes(cmd.mode)) G.settings.mode = cmd.mode;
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
    case 'qmode': { const c = myCar(); if (c && G.phase === 'quali' && ['banker', 'send'].includes(cmd.mode)) c.qs.mode = cmd.mode; break; }
    case 'tyre': { const c = myCar(); if (c && G.phase === 'prerace' && TYRES[cmd.tyre]) c.tyre = cmd.tyre; break; }
    case 'ready':
      if (!['prerace', 'results', 'factory'].includes(G.phase) || !team) return;
      G.ready[p.id] = !G.ready[p.id];
      maybeAdvance();
      break;
    case 'go': if (isHost) advancePhase(); break;
    case 'mode': { const c = myCar(); if (c && ['push', 'normal', 'save'].includes(cmd.mode)) { c.mode = cmd.mode; c.auto = false; } break; }
    case 'box': { const c = myCar(); if (c && G.phase === 'race' && TYRES[cmd.tyre] && Sim.requestBox(G, c, cmd.tyre, R.t)) c.auto = false; break; }
    case 'cancel': { const c = myCar(); if (c && G.phase === 'race') Sim.cancelBox(G, c, R.t); break; }
    case 'auto': { const c = myCar(); if (c) c.auto = !!cmd.on; break; }
    case 'speed': if (isHost && R && [0.5, 1, 2, 4, 8].includes(cmd.v)) R.speed = cmd.v; break;
    case 'pause': if (isHost && R) R.paused = !R.paused; break;
    case 'buy': if (team && G.phase === 'factory' && Sim.buy(G, team.i, cmd.k)) Sim.feed(G, `${p.name} bought ${UPGRADES[cmd.k].name} for ${team.name}.`, 'chat'); break;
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
  else if (G.phase === 'results') { G.phase = 'factory'; G.ready = {}; }
  else if (G.phase === 'factory') Sim.nextRound(G);
}

/* ===================== track maps + camera ===================== */
const pathCache = {};
function trackPath(ti) {
  if (pathCache[ti]) return pathCache[ti];
  let s = TRACKS[ti].seed * 9301 + 49297;
  const rng = () => { s = (s * 16807) % 2147483647; return s / 2147483647; };
  const H = [2, 3, 4, 5, 6].map((k) => ({ k, a: (rng() * 0.5 + 0.15) / k * 1.15, ph: rng() * Math.PI * 2 }));
  const pts = [], N = 720;
  for (let i = 0; i <= N; i++) {
    const th = (i / N) * Math.PI * 2;
    let r = 1;
    for (const h of H) r += h.a * Math.sin(h.k * th + h.ph);
    pts.push({ x: Math.cos(th) * r * 1.45, y: Math.sin(th) * r });
  }
  const xs = pts.map((p) => p.x), ys = pts.map((p) => p.y);
  const minx = Math.min(...xs), maxx = Math.max(...xs), miny = Math.min(...ys), maxy = Math.max(...ys);
  for (const p of pts) { p.x = (p.x - minx) / (maxx - minx); p.y = (p.y - miny) / (maxy - miny); }
  const cum = [0];
  for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y));
  return (pathCache[ti] = { pts, cum, len: cum[cum.length - 1], aspect: (maxx - minx) / (maxy - miny) });
}
function pointAt(P, f) {
  f = ((f % 1) + 1) % 1;
  const target = f * P.len;
  let lo = 0, hi = P.cum.length - 1;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (P.cum[m] < target) lo = m; else hi = m; }
  const a = P.pts[lo], b = P.pts[hi], u = (target - P.cum[lo]) / Math.max(1e-9, P.cum[hi] - P.cum[lo]);
  return { x: a.x + (b.x - a.x) * u, y: a.y + (b.y - a.y) * u, tx: b.x - a.x, ty: b.y - a.y };
}

function liveView() { const s = App.S; return s && (s.race || s.quali); }
function viewT() {
  const v = liveView();
  if (!v) return 0;
  const frozen = v.paused || v.countdown > 0 || v.over || v.brk > 0;
  return frozen ? v.t : v.t + ((performance.now() - App.recvAt) / 1000) * SIM_RATE * v.speed;
}
function vProgress(c, t) {
  if (c.st === 'fin') return c.lap;
  if (c.st === 'dnf') return c.lap + (c.dnfF || 0);
  if (c.dnfT != null && t >= c.dnfT) return c.lap + c.dnfF;
  const dur = c.pit ? c.p : c.e != null ? c.e - c.s : c.p;
  let f = (t - c.s) / Math.max(1, dur || 90);
  if (c.pit) f = Math.min(f, 0.985);
  return c.lap + Sim.clamp(f, -0.2, 0.9995);
}
function qProgressCar(c, t) {
  if (!c.leg) return null;
  const f = Sim.clamp((t - c.s) / Math.max(1, c.e - c.s), 0, 1);
  return c.leg === 'out' ? 0.03 + 0.97 * f : c.leg === 'fly' ? f : f * 0.97;
}

const Cam = { zoom: 1, zoomTo: null, cx: null, cy: null, mode: 'fit', target: null, myIdx: 0, tvAt: 0, label: '', W: 0, H: 0 };
function camMode(mode, target) {
  Cam.mode = mode;
  Cam.target = target ?? null;
  if (mode === 'fit') Cam.zoomTo = 1;
  else if (mode !== 'free' && Cam.zoom < 3) Cam.zoomTo = 3.4;
  Cam.tvAt = 0;
}
function camZoomBy(f, mx, my) {
  const W = Cam.W, H = Cam.H;
  if (mx == null) { mx = W / 2; my = H / 2; }
  const z0 = Cam.zoom, z1 = Sim.clamp(z0 * f, 1, 12);
  if (Cam.cx == null) { Cam.cx = W / 2; Cam.cy = H / 2; }
  const wx = (mx - W / 2) / z0 + Cam.cx, wy = (my - H / 2) / z0 + Cam.cy;
  Cam.zoom = z1; Cam.zoomTo = null;
  if (Cam.mode === 'fit' || Cam.mode === 'free') { Cam.cx = wx - (mx - W / 2) / z1; Cam.cy = wy - (my - H / 2) / z1; Cam.mode = z1 <= 1.01 ? 'fit' : 'free'; }
}

function drawCarShape(ctx, x, y, ang, L, color, me) {
  const Wd = L * 0.38;
  ctx.save(); ctx.translate(x, y); ctx.rotate(ang);
  ctx.fillStyle = '#08090c';
  for (const [tx, ty] of [[-0.3, -0.5], [-0.3, 0.5], [0.24, -0.47], [0.24, 0.47]]) ctx.fillRect(tx * L - L * 0.08, ty * Wd * 1.25 - Wd * 0.16, L * 0.16, Wd * 0.32);
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(-L * 0.44, -Wd * 0.28); ctx.lineTo(-L * 0.18, -Wd * 0.42); ctx.lineTo(L * 0.1, -Wd * 0.34); ctx.lineTo(L * 0.47, -Wd * 0.09);
  ctx.lineTo(L * 0.47, Wd * 0.09); ctx.lineTo(L * 0.1, Wd * 0.34); ctx.lineTo(-L * 0.18, Wd * 0.42); ctx.lineTo(-L * 0.44, Wd * 0.28); ctx.closePath();
  ctx.fill();
  ctx.fillStyle = '#111';
  ctx.fillRect(-L * 0.5, -Wd * 0.6, L * 0.1, Wd * 1.2);          // rear wing
  ctx.fillRect(L * 0.42, -Wd * 0.66, L * 0.08, Wd * 1.32);       // front wing
  ctx.beginPath(); ctx.ellipse(-L * 0.02, 0, L * 0.09, Wd * 0.16, 0, 0, Math.PI * 2); ctx.fill();
  if (me) { ctx.lineWidth = Math.max(1.2, L * 0.05); ctx.strokeStyle = '#fff'; ctx.stroke(); }
  ctx.restore();
}

function drawMap(cv, ti, cars, opts = {}) {
  const ctx = cv.getContext('2d'), P = trackPath(ti);
  const dpr = window.devicePixelRatio || 1, W = cv.clientWidth, H = cv.clientHeight;
  if (!W || !H) return;
  if (cv.width !== Math.round(W * dpr) || cv.height !== Math.round(H * dpr)) { cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr); }
  const interactive = !!opts.interactive;
  if (interactive) { Cam.W = W; Cam.H = H; }
  const pad = 26, sc = Math.min((W - pad * 2) / P.aspect, H - pad * 2), ox = (W - sc * P.aspect) / 2, oy = (H - sc) / 2;
  const bx = (p) => ox + p.x * sc * P.aspect, by = (p) => oy + p.y * sc;
  // where every car is (base coordinates, before the camera)
  const t = viewT(), mine = new Set(myCars().map((c) => c.id));
  const items = [];
  for (const c of cars || []) {
    const pr = opts.quali ? qProgressCar(c, t) : vProgress(c, t);
    if (pr == null || (c.st === 'fin' && opts.phase === 'race')) continue;
    const pt = pointAt(P, pr);
    items.push({ c, pr, x: bx(pt), y: by(pt), ang: Math.atan2(pt.ty * sc, pt.tx * sc * P.aspect), inPit: !opts.quali && c.pit && pr - Math.floor(pr) > 0.95 });
  }
  // camera
  let z = 1, cx = W / 2, cy = H / 2;
  if (interactive) {
    if (Cam.cx == null) { Cam.cx = W / 2; Cam.cy = H / 2; }
    if (Cam.zoomTo != null) { Cam.zoom += (Cam.zoomTo - Cam.zoom) * 0.12; if (Math.abs(Cam.zoomTo - Cam.zoom) < 0.01) { Cam.zoom = Cam.zoomTo; Cam.zoomTo = null; } }
    let tgt = null;
    const run = items.filter((i) => i.c.st !== 'dnf');
    if (Cam.mode === 'car') tgt = items.find((i) => i.c.id === Cam.target);
    if (Cam.mode === 'me') { const m = run.filter((i) => mine.has(i.c.id)); tgt = m.length ? m[Cam.myIdx % m.length] : null; }
    if (Cam.mode === 'leader') tgt = run.slice().sort((a, b) => a.c.pos - b.c.pos)[0];
    if (Cam.mode === 'tv') {
      const now = performance.now();
      if (now - Cam.tvAt > 5000 || !run.some((i) => i.c.id === Cam.target)) {
        Cam.tvAt = now;
        let best = null;
        if (!opts.quali) {
          for (const i of run) { const g = parseFloat(i.c.int); if (i.c.pos > 1 && !isNaN(g) && g < 1.2 && i.c.pos <= 16 && (!best || g < best.g)) best = { id: i.c.id, g }; }
        } else {
          const fly = run.filter((i) => i.c.leg === 'fly').sort((a, b) => (a.c.pos || 99) - (b.c.pos || 99));
          if (fly.length) best = { id: fly[0].c.id };
        }
        Cam.target = best ? best.id : (run.slice().sort((a, b) => a.c.pos - b.c.pos)[0] || {}).c?.id;
      }
      tgt = items.find((i) => i.c.id === Cam.target);
    }
    if (Cam.mode === 'fit') { Cam.cx += (W / 2 - Cam.cx) * 0.15; Cam.cy += (H / 2 - Cam.cy) * 0.15; }
    else if (tgt) { Cam.cx += (tgt.x - Cam.cx) * 0.2; Cam.cy += (tgt.y - Cam.cy) * 0.2; }
    z = Cam.zoom; cx = Cam.cx; cy = Cam.cy;
    const ahead = tgt && !opts.quali ? (cars || []).find((c) => c.pos === tgt.c.pos - 1) : null;
    Cam.label = tgt ? `${opts.quali ? '' : `P${tgt.c.pos} `}${tgt.c.code}${tgt.c.int && !opts.quali ? ` · ${tgt.c.int} to ${ahead ? ahead.code : 'car ahead'}` : ''}${opts.quali && tgt.c.leg ? ` · ${{ out: 'out lap', fly: 'flying lap', in: 'in lap' }[tgt.c.leg]}` : ''}` : '';
  }
  const SX = (x) => (x - cx) * z + W / 2, SY = (y) => (y - cy) * z + H / 2;
  // track
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, W, H);
  ctx.setTransform(dpr * z, 0, 0, dpr * z, dpr * (W / 2 - cx * z), dpr * (H / 2 - cy * z));
  ctx.lineJoin = 'round'; ctx.lineCap = 'round';
  const tw = 11 * Math.pow(z, 0.92);                               // track width on screen
  const line = (w, col, dash) => {
    ctx.beginPath(); P.pts.forEach((p, i) => (i ? ctx.lineTo(bx(p), by(p)) : ctx.moveTo(bx(p), by(p)))); ctx.closePath();
    ctx.lineWidth = w / z; ctx.strokeStyle = col; ctx.setLineDash(dash ? dash.map((d) => d / z) : []); ctx.stroke(); ctx.setLineDash([]);
  };
  line(tw + 8 * Math.pow(z, 0.8), '#1f2530');
  if (z > 2) line(tw + 3 * Math.pow(z, 0.8), '#c8343c', [6 * z, 6 * z]);         // kerbs when zoomed in
  line(tw, opts.wet > 0.15 ? '#38455a' : '#3b404b');
  line(1.2, 'rgba(255,255,255,.18)');
  const s0 = pointAt(P, 0), tl = Math.hypot(s0.tx, s0.ty) || 1, nx = -s0.ty / tl, ny = s0.tx / tl;
  const half = (tw / 2 + 2) / z;
  ctx.strokeStyle = '#fff'; ctx.lineWidth = 3 / z;
  ctx.beginPath(); ctx.moveTo(bx(s0) - nx * half, by(s0) - ny * half); ctx.lineTo(bx(s0) + nx * half, by(s0) + ny * half); ctx.stroke();
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  // cars
  items.sort((a, b) => (mine.has(a.c.id) ? 1 : 0) - (mine.has(b.c.id) ? 1 : 0));
  const big = z >= 2.2, L = Sim.clamp(tw * 1.05, 10, 46);
  const labels = [];
  for (const it of items) {
    const { c } = it;
    const team = App.S.teams[c.ti], me = mine.has(c.id), human = team.owner !== null;
    const off = it.inPit ? tw * 0.9 : 0, ang = it.ang;
    const x = SX(it.x) + Math.cos(ang + Math.PI / 2) * off, y = SY(it.y) + Math.sin(ang + Math.PI / 2) * off;
    if (x < -60 || y < -60 || x > W + 60 || y > H + 60) continue;
    ctx.globalAlpha = c.st === 'dnf' ? 0.35 : 1;
    if (big) drawCarShape(ctx, x, y, ang, L, team.color, me);
    else { ctx.beginPath(); ctx.arc(x, y, me ? 7 : human ? 6 : 4.6, 0, Math.PI * 2); ctx.fillStyle = team.color; ctx.fill(); ctx.lineWidth = me ? 2.5 : 1.2; ctx.strokeStyle = me ? '#fff' : '#0b0d12'; ctx.stroke(); }
    if (big || human || c.pos <= 3) {
      const prio = me ? 0 : interactive && Cam.mode !== 'fit' && c.id === Cam.target ? 1 : human ? 2 : c.pos <= 3 ? 3 : 4;
      labels.push({ c, x, y, me, prio, inPit: it.inPit, alpha: ctx.globalAlpha });
    }
    ctx.globalAlpha = 1;
  }
  // labels last, most important first, skipping any that would overlap one already drawn
  labels.sort((a, b) => a.prio - b.prio || a.c.pos - b.c.pos);
  const taken = [];
  for (const l of labels) {
    const { c, x, y, me } = l;
    const txt = (big && !opts.quali && c.pos ? `P${c.pos} ` : '') + c.code + (l.inPit ? ' PIT' : '') + (opts.quali && c.leg === 'fly' ? ' ⏱' : '');
    ctx.font = `${me ? 800 : 650} ${big ? 12 : 11}px ui-monospace, SFMono-Regular, Menlo, monospace`;
    const tw2 = ctx.measureText(txt).width;
    const lx = x + (big ? -tw2 / 2 : 9), ly = y - (big ? L * 0.55 + 8 : 7);
    const r = { x0: lx - 4, y0: ly - 11, x1: lx + tw2 + 4, y1: ly + 4 };
    if (l.prio > 0 && taken.some((q) => r.x0 < q.x1 && r.x1 > q.x0 && r.y0 < q.y1 && r.y1 > q.y0)) continue;
    taken.push(r);
    ctx.globalAlpha = l.alpha;
    if (big) { ctx.fillStyle = me ? 'rgba(255,255,255,.95)' : 'rgba(11,13,18,.8)'; ctx.fillRect(r.x0, r.y0, r.x1 - r.x0, 15); }
    ctx.fillStyle = big ? (me ? '#111' : '#fff') : me ? '#fff' : 'rgba(255,255,255,.85)';
    ctx.fillText(txt, lx, ly);
    ctx.globalAlpha = 1;
  }
}

function bindMapInput(cv) {
  if (cv.__bound) return;
  cv.__bound = true;
  const pts = new Map();
  let pinch = null;
  cv.addEventListener('wheel', (e) => { e.preventDefault(); const r = cv.getBoundingClientRect(); camZoomBy(Math.exp(-e.deltaY * 0.0015), e.clientX - r.left, e.clientY - r.top); }, { passive: false });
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
      if (Cam.mode !== 'free') { Cam.mode = 'free'; }
      Cam.cx -= (cur.x - prev.x) / Cam.zoom; Cam.cy -= (cur.y - prev.y) / Cam.zoom;
    }
  });
  const up = (e) => { pts.delete(e.pointerId); if (pts.size < 2) pinch = null; };
  cv.addEventListener('pointerup', up); cv.addEventListener('pointercancel', up);
  cv.addEventListener('dblclick', () => camMode('fit'));
}

function camBar() {
  return `<div class="camctl"><button data-cam="out" title="Zoom out">−</button><button data-cam="in" title="Zoom in">+</button>
    <button data-cam="fit">Whole track</button><button data-cam="me">My car</button><button data-cam="leader">Leader</button><button data-cam="tv">TV cam</button></div>
    <div class="camlabel" id="camlabel" hidden></div>`;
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
function tyreDot(c, size = 18) { const T = TYRES[c]; return `<span class="tyre" style="--tc:${T.color};width:${size}px;height:${size}px;font-size:${size * 0.55}px" title="${T.name}">${c}</span>`; }
const money = (m) => `$${(+m).toFixed(1)}M`;
const clock = (sec) => { sec = Math.max(0, sec); const m = Math.floor(sec / 60), s = Math.floor(sec % 60); return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`; };
function setHTML(el, html) { if (el && el.__h !== html) { el.innerHTML = html; el.__h = html; } }
const header = (right) => `<header class="top"><div class="logo sm"><span class="flag"></span><b>BOX BOX</b></div><div class="room">${right}${S().phase !== 'lobby' ? '<button class="btn ghost sm" data-act="standings">📊 Standings</button>' : ''}</div></header>`;

/* ===================== screens ===================== */
function render() {
  const root = $('#app');
  if (App.err) { root.innerHTML = `<div class="center card"><h2>Game over</h2><p>${esc(App.err)}</p><button class="btn" onclick="location.href=location.pathname">Back to menu</button></div>`; return; }
  const s = S();
  if (!s) { if (App.built !== 'home') renderHome(); return; }
  const phase = s.phase;
  if (phase === 'race' || phase === 'quali') renderLive();
  else {
    App.built = phase;
    const views = { lobby: renderLobby, prerace: renderPrerace, results: renderResults, factory: renderFactory, final: renderFinal };
    setHTML(root, views[phase]());
    if (phase === 'prerace') requestAnimationFrame(() => { const cv = $('#premap'); if (cv) drawMap(cv, s.race.ti, null); });
  }
  renderModal();
}

function renderHome() {
  App.built = 'home';
  const q = new URLSearchParams(location.search), code = q.get('join') || '';
  const saved = store.get('boxbox.save');
  let savedInfo = null;
  try { if (saved) { const g = JSON.parse(saved); savedInfo = `Round ${Math.min(g.round + 2, g.calendar.length)} of ${g.calendar.length} next · ${g.players.map((p) => p.name).join(', ')}`; } } catch (e) { /* ignore */ }
  $('#app').innerHTML = `
  <div class="home">
    <div class="logo"><span class="flag"></span><h1>BOX BOX</h1><span class="sub">F1 team manager · party mode</span></div>
    <p class="tag">Run an F1 team with or against your friends. Fight through Q1, Q2 and Q3, call the pit stops, gamble on the weather and spend your prize money on upgrades. Play head to head, or share a team and take on the AI together.</p>
    <div class="card form">
      <label>Your name<input id="nm" maxlength="16" placeholder="e.g. Chetan" value="${esc(store.get('boxbox.name') || '')}"></label>
      ${code ? `<div class="joinbox"><div>Join room <b class="code">${esc(code)}</b></div><button class="btn big" id="bJoinLink">Join game</button></div>` : ''}
      <div class="row2">
        <button class="btn ${code ? 'ghost' : 'big'}" id="bHost">Host online game</button>
        <div class="joinrow"><input id="jc" maxlength="4" placeholder="CODE"><button class="btn ghost" id="bJoin">Join</button></div>
      </div>
      <button class="btn ghost" id="bLocal">Play on one device (pass and play)</button>
      ${savedInfo ? `<div class="resume"><div><b>Saved season</b><br><small>${esc(savedInfo)}</small></div><button class="btn ghost" id="bResume">Resume and host</button></div>` : ''}
    </div>
    <div class="how">
      <div><b>1</b> One person hosts and shares the 4-letter code or link.</div>
      <div><b>2</b> Pick a team, or join a friend's team and drive one car each (co-op).</div>
      <div><b>3</b> Qualify in Q1 → Q2 → Q3, then call tyres, pace and pit stops live.</div>
      <div><b>4</b> Hit your team goal for bonus cash, buy upgrades, chase the title.</div>
    </div>
  </div>`;
  const name = () => { const n = $('#nm').value.trim().slice(0, 16); if (!n) { toast('Type your name first.'); $('#nm').focus(); return null; } store.set('boxbox.name', n); return n; };
  $('#bHost').onclick = () => { const n = name(); if (n) hostOnline(n); };
  $('#bLocal').onclick = () => { const n = name(); if (n) hostOffline(n); };
  $('#bJoin').onclick = () => { const n = name(); if (n) joinGame($('#jc').value, n); };
  $('#jc').onkeydown = (e) => { if (e.key === 'Enter') $('#bJoin').click(); };
  if ($('#bJoinLink')) $('#bJoinLink').onclick = () => { const n = name(); if (n) joinGame(code, n); };
  if ($('#bResume')) $('#bResume').onclick = () => { const n = name(); if (!n) return; const g = JSON.parse(saved); if (g.phase === 'results') g.phase = 'factory'; hostOnline(n, g); };
}

function seatTabs(label = 'Acting as') {
  const mine = seatsHere();
  if (mine.length < 2) return '';
  return `<div class="seats"><span>${label}</span>${mine.map((p) => `<button class="chip ${p.id === App.seat ? 'on' : ''}" data-seat="${p.id}" data-seattab="1">${esc(p.name)}</button>`).join('')}</div>`;
}

function renderLobby() {
  const s = S(), me = s.players.find((p) => p.id === App.seat);
  const link = `${location.origin}${location.pathname}?join=${s.code}`;
  const stat = (v) => `<span class="bar"><i style="width:${(v - 70) * 3.4}%"></i></span>`;
  const myTeam = me && me.team != null ? s.teams[me.team] : null;
  const mate = myTeam && s.players.find((x) => x.team === myTeam.i && x.id !== me.id);
  return `
  <div class="page">
    ${header(s.code ? `Room <b class="code">${esc(s.code)}</b><button class="btn ghost sm" data-copy="${esc(link)}">Copy invite link</button>` : 'Pass and play on this device')}
    <div class="lobby">
      <section class="card">
        <h3>Players</h3>
        <ul class="players">${s.players.map((p) => { const t = p.team != null ? s.teams[p.team] : null; const drv = t && p.car != null ? t.drivers[p.car].code : null; return `<li><span class="dot" style="background:${t ? t.color : '#555'}"></span><b>${esc(p.name)}</b>${p.local && s.code ? ' <small>(host device)</small>' : ''}${p.online || p.local ? '' : ' <small class="off">offline</small>'}<span class="r">${t ? `${esc(t.name)}${drv ? ` · drives ${drv}` : ''}` : '<i>picking…</i>'}</span></li>`; }).join('')}</ul>
        ${isHost() ? `<div class="addlocal"><input id="lname" maxlength="16" placeholder="Add a player on this device"><button class="btn ghost sm" data-act="addlocal">Add</button></div>` : ''}
        ${s.code ? `<p class="hint">Friends open the link or enter <b>${esc(s.code)}</b> on the menu. Keep this tab open while you play: the race runs here.</p>` : ''}
        <h3>Season</h3>
        ${isHost() ? `
          <div class="setting"><span>Game mode</span><button class="chip ${s.settings.mode === 'versus' ? 'on' : ''}" data-set="mode" data-v="versus">⚔️ Versus</button><button class="chip ${s.settings.mode === 'coop' ? 'on' : ''}" data-set="mode" data-v="coop">🤝 Co-op vs AI</button></div>
          <p class="hint">${s.settings.mode === 'coop' ? 'Co-op: all players add up their points and try to beat the best AI team. Share a team to drive one car each.' : 'Versus: every player for themselves. You can still share a team with a friend.'}</p>
          <div class="setting"><span>Races</span>${[3, 4, 6, 8, 10].map((n) => `<button class="chip ${s.settings.races === n ? 'on' : ''}" data-set="races" data-v="${n}">${n}</button>`).join('')}</div>
          <div class="setting"><span>Race length</span>${Object.entries(LENGTHS).map(([k, v]) => `<button class="chip ${s.settings.len === k ? 'on' : ''}" data-set="len" data-v="${k}">${k} · ${v} laps</button>`).join('')}</div>
          <div class="setting"><span>Player teams</span><button class="chip ${s.settings.equal ? 'on' : ''}" data-set="equal" data-v="1">Equal cars (fair)</button><button class="chip ${!s.settings.equal ? 'on' : ''}" data-set="equal" data-v="0">Real team strength</button></div>
          <button class="btn big full" data-act="start" ${s.players.some((p) => p.team != null) ? '' : 'disabled'}>Start season</button>`
        : `<p>${s.settings.mode === 'coop' ? '🤝 Co-op vs AI' : '⚔️ Versus'} · ${s.settings.races} races · ${s.settings.len} (${LENGTHS[s.settings.len]} laps) · ${s.settings.equal ? 'equal cars' : 'real team strength'}</p><p class="hint">Waiting for the host to start…</p>`}
      </section>
      <section class="card">
        ${seatTabs('Picking for')}
        <h3>${myTeam ? 'Your team' : 'Pick a team (or join a friend\'s)'}</h3>
        ${myTeam ? `<div class="rename"><input id="tname" maxlength="22" value="${esc(myTeam.name)}"><button class="btn ghost sm" data-act="tname">Rename</button><button class="btn ghost sm" data-act="unpick">Leave team</button></div>
          <div class="drivepick">${mate ? `You share this team with <b>${esc(mate.name)}</b>. You drive:${myTeam.drivers.map((d, di) => `<button class="chip ${me.car === di ? 'on' : ''}" data-pick="${myTeam.i}" data-car="${di}">${esc(d.name)}</button>`).join('')}` : 'You run both cars. A friend can join your team to drive one of them.'}</div>` : ''}
        <div class="teams">${s.teams.map((t) => {
          const own = me && t.owners.includes(me.id), full = t.owners.length >= 2 && !own, shared = t.owners.length === 1 && !own;
          return `<button class="team ${own ? 'own' : ''} ${full ? 'taken' : ''}" data-pick="${t.i}" ${full ? 'disabled' : ''} style="--c:${t.color}">
            <span class="tn">${esc(t.name)}</span>
            <span class="td">${t.drivers.map((d) => esc(d.name)).join(' · ')}</span>
            <span class="ts">Aero ${stat(t.aero)} Power ${stat(t.power)}</span>
            ${t.owners.length ? `<span class="owner">${own ? 'YOU' : esc(ownerName(t))}</span>` : ''}
            ${shared ? '<span class="join">+ Join as teammate</span>' : ''}
          </button>`;
        }).join('')}</div>
      </section>
    </div>
  </div>`;
}

function trackFacts(tr, laps) {
  const lvl = (v, a) => a[v < 0.34 ? 0 : v < 0.67 ? 1 : 2];
  return `<div class="facts">
    <div><small>Laps</small><b>${laps}</b></div>
    <div><small>Tyre wear</small><b>${tr.deg > 1.1 ? 'High' : tr.deg > 0.9 ? 'Medium' : 'Low'}</b></div>
    <div><small>Overtaking</small><b>${lvl(tr.ot, ['Easy', 'Medium', 'Hard'])}</b></div>
    <div><small>Pit stop cost</small><b>~${tr.pitLoss + 2} s</b></div>
    <div><small>Favours</small><b>${tr.pw > 0.55 ? 'Power' : tr.pw < 0.35 ? 'Downforce' : 'Balanced'}</b></div>
    <div><small>Safety cars</small><b>${lvl(tr.sc, ['Rare', 'Sometimes', 'Likely'])}</b></div>
  </div>`;
}
function forecastText(f) {
  if (f.wetStart) return `🌧️ Wet track at the start. ${f.pct}% chance of more rain later.`;
  return f.pct >= 50 ? `🌧️ ${f.pct}% chance of rain, ${f.heavy ? 'heavy' : 'light'}, around lap ${f.around}.` : f.pct >= 20 ? `⛅ ${f.pct}% chance of rain, maybe around lap ${f.around}.` : `☀️ Dry. ${f.pct}% chance of rain.`;
}
function objectivesHTML() {
  const mine = myTeams();
  const seen = new Set();
  return mine.filter((t) => t.obj && !seen.has(t.i) && seen.add(t.i)).map((t) => `<div class="obj" style="--c:${t.color}"><span>🎯 Team goal${mine.length > 1 ? ` (${esc(t.name)})` : ''}</span><b>${esc(t.obj.txt)}</b><small>Bonus ${money(t.obj.reward)}</small></div>`).join('');
}

function readyBar() {
  const s = S();
  const need = s.players.filter((p) => p.team != null && (p.online || p.local));
  const seats = seatsHere().filter((p) => p.team != null);
  const mineHtml = seats.map((p) => `<button class="btn ${s.ready[p.id] ? 'ghost' : 'big'}" data-act="ready" data-seat="${p.id}">${s.ready[p.id] ? `✓ ${esc(p.name)} is ready (undo)` : `I'm ready${seats.length > 1 ? ` (${esc(p.name)})` : ''}`}</button>`).join('');
  return `<div class="readybar">
    <div class="who">${need.map((p) => `<span class="${s.ready[p.id] ? 'ok' : ''}">${s.ready[p.id] ? '✓' : '…'} ${esc(p.name)}</span>`).join('')}</div>
    <div class="acts">${mineHtml}${isHost() ? `<button class="btn ghost sm" data-act="go">Don't wait, go now</button>` : ''}</div>
  </div>`;
}

function renderPrerace() {
  const s = S(), v = s.race, tr = TRACKS[v.ti];
  const pole = v.cars[0];
  const mine = myCars();
  return `
  <div class="page">
    ${header(`Round ${s.round + 1} of ${s.calendar.length} · Race strategy${s.code ? ` · Room <b class="code">${esc(s.code)}</b>` : ''}`)}
    <div class="pre">
      <section class="card">
        <h2>${esc(tr.name)} <small>${esc(tr.place)}</small></h2>
        <canvas id="premap" class="premap"></canvas>
        ${trackFacts(tr, v.laps)}
        <div class="forecast">${forecastText(v.forecast)}</div>
        ${objectivesHTML()}
      </section>
      <section class="card">
        <h3>Starting grid <small>from qualifying</small></h3>
        <ol class="grid">${v.cars.map((c) => { const t = s.teams[c.ti]; const own = driverOwner(c.ti, c.di); return `<li class="${own ? 'human' : ''}"><span class="p">${c.pos}</span><span class="dot" style="background:${t.color}"></span><b>${c.code}</b><span class="tm">${own ? esc(own) : esc(t.short)}</span><span class="qt">${c.pos === 1 && c.q != null ? Sim.fmtLap(c.q) : c.qgap != null ? '+' + c.qgap.toFixed(3) : 'no time'}</span>${tyreDot(c.tyre, 16)}</li>`; }).join('')}</ol>
        <p class="hint">Pole: ${esc(pole.name)}. P11–15 went out in Q2, P16–20 in Q1.</p>
      </section>
      <section class="card">
        <h3>Your start tyres</h3>
        ${mine.length ? mine.sort((a, b) => a.pos - b.pos).map((c) => `<div class="drv" style="--c:${s.teams[c.ti].color}"><b>P${c.pos} ${esc(c.name)}</b> <small>${esc(s.teams[c.ti].name)}</small><div class="tyres">${Object.keys(TYRES).map((k) => `<button class="tbtn ${c.tyre === k ? 'on' : ''}" data-tyre="${k}" data-car="${c.id}" data-seat="${c.seat}" style="--tc:${TYRES[k].color}"><i>${k}</i>${TYRES[k].name}</button>`).join('')}</div></div>`).join('') : '<p>You are spectating this season.</p>'}
        <div class="tips">
          <p><b>Soft</b> fastest, wears out quickest. <b>Medium</b> about 0.5 s slower per lap, lasts longer. <b>Hard</b> about 1 s slower and lasts longest.</p>
          <p>In a dry race you must use <b>two different dry compounds</b>, or you get +20 s after the flag. <b>Inters</b> and <b>Wets</b> are only for rain.</p>
        </div>
      </section>
    </div>
    ${readyBar()}
  </div>`;
}

/* ---------- live screens: qualifying and the race ---------- */
function renderLive() {
  const root = $('#app'), s = S(), quali = s.phase === 'quali', v = quali ? s.quali : s.race;
  const key = `${s.phase}-${s.round}`;
  if (App.built !== key) {
    App.built = key;
    camMode('fit');
    root.innerHTML = `
    <div class="race">
      <div class="rtop" id="rtop"></div>
      <div class="rmap"><canvas id="map"></canvas>${camBar()}<div class="lights" id="lights" hidden></div><div class="banner" id="banner"></div></div>
      <div class="tower card" id="tower"></div>
      <div class="mine" id="mine"></div>
      <div class="feed card"><div class="emotes">${['🔥', '😂', '😤', '🏁', '🐢', '👑'].map((e) => `<button data-emote="${e}">${e}</button>`).join('')}<input id="chat" maxlength="100" placeholder="Talk trash…"></div><ul id="feed"></ul></div>
    </div>`;
    $('#chat').onkeydown = (e) => { if (e.key === 'Enter' && e.target.value.trim()) { act({ t: 'chat', text: e.target.value }); e.target.value = ''; } };
    bindMapInput($('#map'));
  }
  const tr = TRACKS[v.ti];
  const speeds = isHost() ? `<div class="rt-r">${[0.5, 1, 2, 4, 8].map((x) => `<button class="chip ${v.speed === x ? 'on' : ''}" data-speed="${x}">${x}x</button>`).join('')}<button class="chip ${v.paused ? 'on' : ''}" data-act="pause">${v.paused ? '▶ Resume' : '❚❚ Pause'}</button><button class="chip" data-act="standings">📊</button></div>`
    : `<div class="rt-r"><span class="chip">${v.paused ? 'Paused by host' : v.speed + 'x'}</span><button class="chip" data-act="standings">📊 Standings</button></div>`;
  const wx = `<span class="wx">${v.w > 0.6 ? '🌧️ Heavy rain' : v.w > 0.15 ? '🌦️ Wet' : '☀️ Dry'}<span class="wbar"><i style="width:${v.w * 100}%"></i></span></span>`;
  if (quali) {
    const left = v.flag - viewT();
    setHTML($('#rtop'), `<div class="rt-l"><b>${esc(tr.name)}</b><span class="qseg">${QSEG.map((q, i) => `<i class="${i === v.seg ? 'on' : i < v.seg ? 'done' : ''}">${q.n}</i>`).join('')}</span>
      <span class="qclock">${v.brk > 0 ? `${v.segName} starts in ${Math.ceil(v.brk)}` : left > 0 ? `${clock(left)} left` : '🏁 Flag out: last laps'}</span>${wx}</div>${speeds}`);
  } else {
    setHTML($('#rtop'), `<div class="rt-l"><b>${esc(tr.name)}</b><span class="lap">LAP <b>${Math.max(1, v.lap)}</b>/${v.laps}</span>
      <span class="flag-st ${v.sc ? 'sc' : v.over ? 'fin' : 'green'}">${v.sc ? 'SAFETY CAR' : v.over ? 'CHEQUERED' : 'GREEN'}</span>${wx}</div>${speeds}`);
  }
  const mineIds = new Set(myCars().map((c) => c.id));
  const t = viewT();
  if (quali) {
    let rows = '';
    v.cars.forEach((c, i) => {
      const tm = s.teams[c.ti], own = driverOwner(c.ti, c.di);
      if (v.keep && i === v.keep && c.active) rows += `<div class="cut">— drop zone —</div>`;
      const stIcon = !c.active ? `<small class="ko">${c.elim ? 'Q' + c.elim : ''}</small>` : c.leg === 'fly' ? '<em class="fly">⏱</em>' : c.leg === 'out' ? '<small>OUT</small>' : c.leg === 'in' ? '<small>IN</small>' : '<small>⌂</small>';
      rows += `<div class="tr q ${mineIds.has(c.id) ? 'me' : own ? 'hum' : ''} ${c.drop ? 'drop' : ''} ${!c.active ? 'out' : ''}" data-follow="${c.id}"><span class="p">${c.pos}</span><span class="cbar" style="background:${tm.color}"></span>
        <span class="cd">${c.code}${own ? `<small>${esc(own)}</small>` : ''}</span><span class="gp">${c.best != null ? (c.pos === 1 && c.active ? Sim.fmtLap(c.best) : c.gap || Sim.fmtLap(c.best)) : '—'}</span><span class="ty">${stIcon}</span></div>`;
    });
    setHTML($('#tower'), `<div class="th"><span>Pos</span><span></span><span>Driver</span><span class="r">Best</span><span></span></div>${rows}`);
    const cars = myCars().sort((a, b) => a.ti - b.ti || a.di - b.di);
    setHTML($('#mine'), cars.length ? cars.map((c) => qualiCard(c, v)).join('') : `<div class="card"><p>You're spectating qualifying.</p></div>`);
  } else {
    setHTML($('#tower'), `<div class="th"><span>Pos</span><span></span><span>Driver</span><button data-gapmode>${App.gapMode === 'gap' ? 'Gap' : 'Int'} ⇄</button><span>Tyre</span></div>
    ${v.cars.map((c) => {
      const tm = s.teams[c.ti], own = driverOwner(c.ti, c.di);
      const inPit = c.pit && vProgress(c, t) % 1 > 0.9;
      return `<div class="tr ${mineIds.has(c.id) ? 'me' : own ? 'hum' : ''} ${c.st === 'dnf' ? 'out' : ''}" data-follow="${c.id}"><span class="p">${c.pos}</span><span class="cbar" style="background:${tm.color}"></span>
        <span class="cd">${c.code}${own ? `<small>${esc(own)}</small>` : ''}</span>
        <span class="gp">${inPit ? '<em>PIT</em>' : c.st === 'dnf' ? 'OUT' : esc(App.gapMode === 'gap' || c.pos === 1 ? c.gap : c.int)}</span>
        <span class="ty">${tyreDot(c.tyre, 15)}<small>${c.age}</small></span></div>`;
    }).join('')}
    ${v.fastest && v.fastest.car != null ? `<div class="fl">Fastest lap: ${esc(v.cars.find((c) => c.id === v.fastest.car)?.code || '')} ${Sim.fmtLap(v.fastest.t)}</div>` : ''}`);
    const cars = myCars().sort((a, b) => a.ti - b.ti || a.di - b.di);
    const obj = objectivesHTML();
    setHTML($('#mine'), (obj ? `<div class="card objcard">${obj}</div>` : '') + (cars.length ? cars.map((c) => carCard(c, s.teams[c.ti])).join('') : `<div class="card"><p>You're spectating. Enjoy the chaos.</p></div>`));
  }
  setHTML($('#feed'), s.feed.slice().reverse().slice(0, 14).map((f) => `<li class="k-${f.k}">${f.lap ? `<small>${esc(f.lap)}</small>` : ''}${esc(f.txt)}</li>`).join(''));
}

function qualiCard(c, v) {
  const tm = S().teams[c.ti];
  const status = !c.active ? `Knocked out in Q${c.elim}: starts P${c.pos}` : c.leg === 'out' ? 'Out lap: warming the tyres' : c.leg === 'fly' ? '⏱ FLYING LAP' : c.leg === 'in' ? 'In lap' : c.runs >= 2 ? 'In the garage, no runs left' : 'In the garage';
  const left = v.flag - viewT();
  const canRun = c.active && !c.leg && c.runs < 2 && left > 0 && !(v.brk > 0);
  const tight = left > 0 && left < TRACKS[v.ti].base * 1.25;
  return `<div class="car card" style="--c:${tm.color}">
    <div class="ch"><span class="pos">P${c.pos}</span><b>${esc(c.name)}</b><span class="tmn">${esc(tm.short)}</span><button class="follow" data-follow="${c.id}" title="Follow on the map">🎥</button><span class="gp2">${c.best != null ? Sim.fmtLap(c.best) : 'no time'}</span></div>
    <div class="qstat ${c.drop ? 'danger' : ''}">${status}${c.drop && c.active ? ' · IN THE DROP ZONE' : ''}</div>
    ${c.last != null ? `<div class="hint">Last lap: ${Sim.fmtLap(c.last)}${c.del ? ' <b class="bad">DELETED (track limits)</b>' : c.mis ? ' (mistake)' : ''}</div>` : ''}
    ${c.active ? `
    <div class="tyres">${['S', 'M', 'H', 'I', 'W'].map((k) => `<button class="tbtn sm ${c.tyre === k ? 'on' : ''}" title="${TYRES[k].name}" data-qtyre="${k}" data-car="${c.id}" data-seat="${c.seat}" ${c.leg ? 'disabled' : ''} style="--tc:${TYRES[k].color}"><i>${k}</i></button>`).join('')}</div>
    <div class="seg two">${[['banker', '🛡️ Banker lap'], ['send', '🔥 Send it']].map(([m, l]) => `<button class="${c.qmode === m ? 'on' : ''}" data-qmode="${m}" data-car="${c.id}" data-seat="${c.seat}">${l}</button>`).join('')}</div>
    <button class="btn full sendout" data-qrun="${c.id}" data-seat="${c.seat}" ${canRun ? '' : 'disabled'}>${c.runs >= 2 ? 'No runs left' : `Send out · run ${c.runs + 1} of 2`}</button>
    ${tight && canRun ? '<div class="rule">⚠ Not much time: the out lap must finish before the flag!</div>' : ''}
    <div class="eng"><label><input type="checkbox" data-auto="${c.id}" data-seat="${c.seat}" ${c.auto ? 'checked' : ''}> Let my engineer run qualifying</label></div>
    <div class="advice">📻 Banker = safe lap. Send it = 0.35 s faster but you may lose the lap for track limits. The track gets faster as the session goes on.</div>` : ''}
  </div>`;
}

function carCard(c, tm) {
  const wear = Math.round(c.wear * 100), col = wear > 70 ? '#ff4d4d' : wear > 50 ? '#ffb020' : '#36d16b';
  const done = c.st !== 'run';
  const box = c.box ? `<div class="boxing">BOXING end of lap ${c.boxLap} → ${tyreDot(c.box, 16)} ${TYRES[c.box].name}<button class="btn ghost sm" data-cancel="${c.id}" data-seat="${c.seat}">Cancel</button></div>` : '';
  return `<div class="car card" style="--c:${tm.color}">
    <div class="ch"><span class="pos">P${c.pos}</span><b>${esc(c.name)}</b><span class="tmn">${esc(tm.short)}</span><button class="follow" data-follow="${c.id}" title="Follow on the map">🎥</button><span class="gp2">${c.pos === 1 ? c.gap : esc(c.int || c.gap)}</span></div>
    <div class="tyreline">${tyreDot(c.tyre, 22)}<div><b>${TYRES[c.tyre].name}</b> · ${c.age} laps · ${c.stops} stop${c.stops === 1 ? '' : 's'}<div class="wear"><i style="width:${Math.min(100, wear)}%;background:${col}"></i></div><small>${wear}% worn</small></div></div>
    ${done ? `<p class="done">${c.st === 'fin' ? '🏁 Finished' : `💥 Out: ${esc(c.dnfCause || '')}`}</p>` : `
    <div class="seg">${['push', 'normal', 'save'].map((m) => `<button class="${c.mode === m ? 'on' : ''}" data-mode="${m}" data-car="${c.id}" data-seat="${c.seat}">${m === 'push' ? '🔥 Push' : m === 'save' ? '🧊 Save tyres' : 'Normal'}</button>`).join('')}</div>
    ${box || `<div class="boxrow"><span>Box for</span>${Object.keys(TYRES).map((k) => `<button class="tbtn sm" title="Pit for ${TYRES[k].name}s" data-box="${k}" data-car="${c.id}" data-seat="${c.seat}" style="--tc:${TYRES[k].color}"><i>${k}</i></button>`).join('')}</div>`}
    ${!c.wetUsed && new Set(c.used).size < 2 ? '<div class="rule">⚠ Still needs a 2nd dry compound (or +20 s)</div>' : ''}
    <div class="eng"><label><input type="checkbox" data-auto="${c.id}" data-seat="${c.seat}" ${c.auto ? 'checked' : ''}> Engineer runs this car</label></div>
    <div class="advice">📻 ${esc(c.advice || '')}</div>`}
  </div>`;
}

/* ---------- standings (any time after the season starts) ---------- */
function renderModal() {
  let el = $('#modal');
  if (!App.modal || !S()) { if (el) el.remove(); return; }
  if (!el) { el = document.createElement('div'); el.id = 'modal'; document.body.appendChild(el); }
  const s = S(), tab = App.standTab;
  const rounds = s.history || [];
  const abbr = (ti) => TRACKS[ti].name.replace(/[^A-Za-z]/g, '').slice(0, 3).toUpperCase();
  const cell = (pos, pts, dnf) => `<td class="rc ${dnf ? 'dnf' : pos === 1 ? 'g' : pos === 2 ? 's' : pos === 3 ? 'b' : pts ? 'pt' : ''}" title="${dnf ? 'DNF' : 'P' + pos} · ${pts} pts">${dnf ? 'DNF' : pos}</td>`;
  let body = '';
  if (tab === 'drivers') {
    const list = s.teams.flatMap((t) => t.drivers.map((d, di) => ({ d, t, id: t.i * 2 + di, own: driverOwner(t.i, di) }))).sort((a, b) => b.d.points - a.d.points || b.d.wins - a.d.wins);
    body = `<table class="stt"><thead><tr><th></th><th>Driver</th>${rounds.map((r) => `<th>${abbr(r.ti)}</th>`).join('')}<th>Pts</th></tr></thead><tbody>${list.map((x, i) => `<tr class="${x.own ? 'human' : ''}"><td>${i + 1}</td><td><span class="dot" style="background:${x.t.color}"></span>${esc(x.d.name)} <small>${x.own ? esc(x.own) : esc(x.t.short)}</small></td>${rounds.map((r) => { const row = (r.rows || []).find((q) => q[0] === x.id); return row ? cell(row[1], row[2], row[3]) : '<td></td>'; }).join('')}<td><b>${x.d.points}</b></td></tr>`).join('')}</tbody></table>`;
  } else if (tab === 'teams') {
    const list = s.teams.slice().sort((a, b) => b.points - a.points);
    body = `<table class="stt"><thead><tr><th></th><th>Team</th>${rounds.map((r) => `<th>${abbr(r.ti)}</th>`).join('')}<th>Pts</th></tr></thead><tbody>${list.map((t, i) => `<tr class="${t.owner ? 'human' : ''}"><td>${i + 1}</td><td><span class="dot" style="background:${t.color}"></span>${esc(t.name)} <small>${t.owner ? esc(ownerName(t)) : ''}</small></td>${rounds.map((r) => `<td class="rc">${(r.rows || []).filter((q) => Math.floor(q[0] / 2) === t.i).reduce((a, q) => a + q[2], 0) || ''}</td>`).join('')}<td><b>${t.points}</b></td></tr>`).join('')}</tbody></table>`;
  } else {
    body = playersTable();
  }
  el.innerHTML = `<div class="mback" data-act="closemodal"></div><div class="mbox card">
    <div class="mhead"><h2>Standings <small>after ${rounds.length} of ${s.calendar.length} races</small></h2><button class="btn ghost sm" data-act="closemodal">Close</button></div>
    <div class="tabs">${[['drivers', 'Drivers'], ['teams', 'Teams'], ['players', s.settings.mode === 'coop' ? 'Players vs AI' : 'Players']].map(([k, l]) => `<button class="chip ${tab === k ? 'on' : ''}" data-stab="${k}">${l}</button>`).join('')}</div>
    <div class="mscroll">${body}</div>
    ${rounds.length ? `<p class="hint">Winners: ${rounds.map((r) => `${abbr(r.ti)} ${esc(r.winner)}`).join(' · ')}</p>` : ''}
  </div>`;
}
function playersTable() {
  const s = S();
  const humans = s.teams.filter((t) => t.owner);
  const ai = s.teams.filter((t) => !t.owner).sort((a, b) => b.points - a.points);
  if (s.settings.mode === 'coop') {
    const total = humans.reduce((a, t) => a + t.points, 0), best = ai[0];
    return `<div class="vs"><div class="side us"><small>Players together</small><b>${total}</b><span>${humans.map((t) => esc(t.name)).join(' + ') || '—'}</span></div><div class="vsx">VS</div>
      <div class="side them" style="--c:${best ? best.color : '#888'}"><small>Best AI team</small><b>${best ? best.points : 0}</b><span>${best ? esc(best.name) : ''}</span></div></div>
      <p class="hint">${total > (best ? best.points : 0) ? 'You are beating the AI. Keep it up!' : `You need ${(best ? best.points : 0) - total + 1} more points to pass ${best ? esc(best.name) : 'the AI'}.`}</p>
      ${humans.map((t) => `<div class="earn" style="--c:${t.color}"><b>${esc(t.name)}</b><span>${esc(ownerName(t))} · ${t.points} pts · ${money(t.money)} in the bank</span></div>`).join('')}`;
  }
  const ps = s.players.filter((p) => p.team != null).map((p) => {
    const t = s.teams[p.team];
    const pts = p.car == null ? t.points : t.drivers[p.car].points;
    return { p, t, pts };
  }).sort((a, b) => b.pts - a.pts);
  return `<ol class="plist">${ps.map((x, i) => `<li style="--c:${x.t.color}"><span class="pp">${i + 1}</span><b>${esc(x.p.name)}</b><small>${esc(x.t.name)}${x.p.car != null ? ` · ${esc(x.t.drivers[x.p.car].name)}` : ''}</small><span class="pts">${x.pts} pts</span></li>`).join('')}</ol>
    <p class="hint">Players sharing a team are ranked by their own driver's points.</p>`;
}

function renderResults() {
  const s = S(), r = s.results, tr = TRACKS[r.ti];
  const pod = r.rows.slice(0, 3);
  const mine = myTeams();
  const seen = new Set();
  return `
  <div class="page">
    ${header(`Round ${r.round + 1} of ${s.calendar.length} · ${esc(tr.name)}`)}
    <div class="podium">${[1, 0, 2].map((i) => pod[i] ? `<div class="pd p${i + 1}" style="--c:${pod[i].color}"><span class="pp">${i + 1}</span><b>${esc(pod[i].name)}</b><small>${esc(pod[i].team)}</small></div>` : '').join('')}</div>
    <div class="res">
      <section class="card">
        <h3>Race result</h3>
        <table class="cls"><thead><tr><th>Pos</th><th>Driver</th><th>Team</th><th>Time</th><th>Pts</th></tr></thead><tbody>
        ${r.rows.map((x) => { const own = driverOwner(x.ti, x.di); return `<tr class="${own ? 'human' : ''} ${mine.some((m) => m.i === x.ti) ? 'me' : ''}"><td>${x.pos}<small class="dlt">${x.grid > x.pos ? `▲${x.grid - x.pos}` : x.grid < x.pos ? `▼${x.pos - x.grid}` : ''}</small></td><td><span class="dot" style="background:${x.color}"></span>${esc(x.name)}${x.fl ? ' <em class="flb">FL</em>' : ''}</td><td>${esc(x.team)}${own ? ` <small>${esc(own)}</small>` : ''}</td><td class="mono">${esc(x.gap)}${x.pen ? ` <em class="pen">+${x.pen}s pen</em>` : ''}</td><td><b>${x.pts || ''}</b></td></tr>`; }).join('')}
        </tbody></table>
      </section>
      <section class="card">
        ${mine.filter((t) => !seen.has(t.i) && seen.add(t.i)).map((t) => { const m = r.money[t.i]; return `<div class="earn" style="--c:${t.color}"><b>${esc(t.name)}</b><span>+${m.pts} pts · +${money(m.earn)} prize money</span>
          ${m.obj ? `<span class="${m.obj.done ? 'ok' : 'bad'}">${m.obj.done ? '✅' : '❌'} Goal: ${esc(m.obj.txt)}${m.obj.done ? ` · +${money(m.obj.reward)} bonus` : ''}</span>` : ''}</div>`; }).join('')}
        ${s.settings.mode === 'coop' ? playersTable() : ''}
        ${standingsMini()}
      </section>
    </div>
    ${readyBar()}
  </div>`;
}
function standingsMini(limit = 10) {
  const s = S();
  const drivers = s.teams.flatMap((t) => t.drivers.map((d, di) => ({ ...d, t, own: driverOwner(t.i, di) }))).sort((a, b) => b.points - a.points || b.wins - a.wins);
  const teams = s.teams.slice().sort((a, b) => b.points - a.points);
  return `<div class="stand">
    <div><h3>Drivers</h3><ol>${drivers.slice(0, limit).map((d) => `<li class="${d.own ? 'human' : ''}"><span class="dot" style="background:${d.t.color}"></span>${esc(d.name)} <small>${esc(d.own || d.t.short)}</small><b>${d.points}</b></li>`).join('')}</ol></div>
    <div><h3>Teams</h3><ol>${teams.map((t) => `<li class="${t.owner ? 'human' : ''}"><span class="dot" style="background:${t.color}"></span>${esc(t.name)}${t.owner ? ` <small>${esc(ownerName(t))}</small>` : ''}<b>${t.points}</b></li>`).join('')}</ol></div>
  </div>`;
}

function renderFactory() {
  const s = S(), seen = new Set();
  const teams = myTeams().filter((t) => !seen.has(t.i) && seen.add(t.i));
  const next = s.calendar[s.round + 1];
  const perfRows = s.teams.slice().sort((a, b) => (b.aero + b.power) - (a.aero + a.power));
  return `
  <div class="page">
    ${header(`Factory · next: ${next != null ? `${esc(TRACKS[next].name)} (${TRACKS[next].pw > 0.55 ? 'power track' : TRACKS[next].pw < 0.35 ? 'downforce track' : 'balanced'})` : 'season finished'}`)}
    <div class="fac">
      <section class="card">
        ${teams.length ? teams.map((t) => `<div class="facteam" style="--c:${t.color}"><h3>${esc(t.name)} <span class="cash">${money(t.money)}</span></h3>
          ${t.owners.length > 1 ? `<p class="hint">Shared budget: ${esc(ownerName(t))} can both spend it.</p>` : ''}
          <div class="carsum"><span>Aero <b>${t.aero}</b></span><span>Power <b>${t.power}</b></span><span>Reliability <b>${t.rel}</b></span><span>Tyre wear <b>-${(t.lv.suspension || 0) * 6}%</b></span><span>Pit stop <b>~${(2.5 - (t.lv.crew || 0) * 0.25).toFixed(2)} s</b></span><span>Drivers <b>${t.drivers.map((d) => d.pace).join(' / ')}</b></span></div>
          <div class="ups">${Object.entries(UPGRADES).map(([k, u]) => {
            const lv = t.lv[k] || 0, maxed = u.max != null && lv >= u.max, cost = Sim.upgradeCost(k, lv);
            return `<div class="up"><b>${u.name}</b><small>${u.desc}</small><span>Level ${lv}${u.max != null ? ` / ${u.max}` : ''}</span>
              <button class="btn sm" data-buy="${k}" data-seat="${t.seat}" ${maxed || t.money < cost ? 'disabled' : ''}>${maxed ? 'Maxed' : `Buy ${money(cost)}`}</button></div>`;
          }).join('')}</div></div>`).join('') : '<p>Spectating.</p>'}
      </section>
      <section class="card">
        <h3>Car performance</h3>
        <div class="perf">${perfRows.map((t) => `<div class="pr ${t.owner ? 'human' : ''}"><span class="nm"><span class="dot" style="background:${t.color}"></span>${esc(t.name)}</span>
          <span class="bars"><i class="a" style="width:${(t.aero - 70) * 3.3}%"></i><i class="w" style="width:${(t.power - 70) * 3.3}%"></i></span><small>${t.aero}/${t.power}</small></div>`).join('')}</div>
        <p class="hint"><span class="key a"></span> aero <span class="key w"></span> power. Power tracks reward the engine, downforce tracks reward aero. AI teams keep developing too.</p>
        ${standingsMini(6)}
      </section>
    </div>
    ${readyBar()}
  </div>`;
}

function renderFinal() {
  const s = S();
  const drivers = s.teams.flatMap((t) => t.drivers.map((d) => ({ ...d, t }))).sort((a, b) => b.points - a.points || b.wins - a.wins);
  const teams = s.teams.slice().sort((a, b) => b.points - a.points);
  const humans = teams.filter((t) => t.owner), ai = teams.filter((t) => !t.owner);
  const coop = s.settings.mode === 'coop', total = humans.reduce((a, t) => a + t.points, 0), won = coop && ai.length && total > ai[0].points;
  return `
  <div class="page">
    <div class="champ"><span class="flag big"></span>
      ${coop ? `<h1>${won ? 'YOU BEAT THE AI! 🏆' : 'The AI wins this time'}</h1><p>Players together: <b>${total}</b> pts · Best AI team (${esc(ai[0] ? ai[0].name : '')}): <b>${ai[0] ? ai[0].points : 0}</b> pts</p>` : ''}
      <h1 class="${coop ? 'small' : ''}">${esc(drivers[0].name)}</h1><p>Drivers' Champion · ${esc(drivers[0].t.name)} · ${drivers[0].points} pts</p>
      <p>Constructors' Champion: <b style="color:${teams[0].color}">${esc(teams[0].name)}</b></p>
      ${!coop && humans.length ? `<div class="bragging"><h3>Bragging rights</h3>${playersTable()}</div>` : ''}
    </div>
    <section class="card">${standingsMini(20)}</section>
    ${isHost() ? '<div class="readybar"><div></div><div class="acts"><button class="btn big" data-act="newseason">New season</button></div></div>' : ''}
  </div>`;
}

/* ===================== input ===================== */
document.addEventListener('click', (e) => {
  const b = e.target.closest('button, input[type=checkbox], .tr[data-follow], .mback');
  if (!b) return;
  const d = b.dataset, seat = d.seat || App.seat;
  if (d.seattab) { App.seat = d.seat; render(); return; }
  if (d.copy) { navigator.clipboard?.writeText(d.copy).then(() => toast('Invite link copied'), () => prompt('Copy this link:', d.copy)); return; }
  if (d.cam) {
    if (d.cam === 'in') camZoomBy(1.5); else if (d.cam === 'out') camZoomBy(1 / 1.5);
    else if (d.cam === 'me') { if (Cam.mode === 'me') Cam.myIdx++; camMode('me'); if (!myCars().length) toast("You don't have a car in this session."); }
    else camMode(d.cam);
    return;
  }
  if (d.follow != null) { camMode('car', +d.follow); return; }
  if (d.stab) { App.standTab = d.stab; renderModal(); return; }
  if (d.pick != null) return act({ t: 'pick', team: +d.pick, car: d.car != null ? +d.car : undefined, seat });
  if (d.set) { const v = d.set === 'equal' ? d.v === '1' : d.set === 'races' ? +d.v : d.v; return act({ t: 'settings', [d.set]: v }); }
  if (d.qrun) return act({ t: 'qrun', car: +d.qrun, seat });
  if (d.qtyre) return act({ t: 'qtyre', car: +d.car, tyre: d.qtyre, seat });
  if (d.qmode) return act({ t: 'qmode', car: +d.car, mode: d.qmode, seat });
  if (d.tyre) return act({ t: 'tyre', car: +d.car, tyre: d.tyre, seat });
  if (d.mode) return act({ t: 'mode', car: +d.car, mode: d.mode, seat });
  if (d.box) return act({ t: 'box', car: +d.car, tyre: d.box, seat });
  if (d.cancel) return act({ t: 'cancel', car: +d.cancel, seat });
  if (d.auto != null && b.type === 'checkbox') return act({ t: 'auto', car: +d.auto, on: b.checked, seat });
  if (d.speed) return act({ t: 'speed', v: +d.speed });
  if (d.buy) return act({ t: 'buy', k: d.buy, seat });
  if (d.emote) return act({ t: 'emote', e: d.emote });
  if (d.gapmode != null) { App.gapMode = App.gapMode === 'gap' ? 'int' : 'gap'; renderLive(); return; }
  switch (d.act) {
    case 'start': case 'go': case 'pause': case 'unpick': case 'newseason': return act({ t: d.act });
    case 'ready': return act({ t: 'ready', seat });
    case 'tname': return act({ t: 'tname', name: $('#tname').value, seat });
    case 'addlocal': { const n = $('#lname').value.trim(); act({ t: 'addlocal', name: n || undefined }); return; }
    case 'standings': App.modal = App.modal ? null : 'standings'; renderModal(); return;
    case 'closemodal': App.modal = null; renderModal(); return;
    default:
  }
});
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
  const v = s && (s.phase === 'race' ? s.race : s.phase === 'quali' ? s.quali : null);
  if (v) {
    const cv = $('#map');
    if (cv) drawMap(cv, v.ti, v.cars, { wet: v.w, phase: s.phase, quali: s.phase === 'quali', interactive: true });
    const lab = $('#camlabel');
    if (lab) { const txt = Cam.mode === 'fit' || Cam.mode === 'free' ? '' : Cam.label ? `🎥 ${Cam.mode === 'tv' ? 'TV cam: ' : ''}${Cam.label}` : ''; if (lab.textContent !== txt) lab.textContent = txt; lab.hidden = !txt; }
    document.querySelectorAll('[data-cam]').forEach((b) => b.classList.toggle('on', b.dataset.cam === Cam.mode));
    const L = $('#lights');
    if (L && s.phase === 'race') {
      const cd = v.countdown - (App.role === 'host' ? 0 : (now - App.recvAt) / 1000);
      L.hidden = !(cd > -0.9);
      if (!L.hidden) { const on = cd > 0 ? Math.min(5, Math.ceil((4 - cd) / 0.7)) : 0; setHTML(L, Array.from({ length: 5 }, (_, i) => `<i class="${i < on ? 'on' : ''}"></i>`).join('') + (cd <= 0 ? '<b>GO!</b>' : '')); }
    } else if (L) L.hidden = true;
    const B = $('#banner');
    if (B) {
      const txt = s.phase === 'quali' ? (v.brk > 0 ? `${v.segName} STARTS IN ${Math.ceil(v.brk)}` : v.flag - viewT() <= 0 ? 'CHEQUERED FLAG' : '') : v.sc ? 'SAFETY CAR' : v.over ? 'CHEQUERED FLAG' : '';
      if (B.textContent !== txt) B.textContent = txt;
      B.className = 'banner' + (txt ? ' show' + (v.sc ? ' sc' : '') : '');
    }
    if (now - lastUi > 250) { lastUi = now; renderLive(); }
  }
  requestAnimationFrame(frame);
}

window.addEventListener('beforeunload', (e) => { if (App.role === 'host' && App.online && App.G && App.G.phase !== 'lobby') { e.preventDefault(); e.returnValue = ''; } });
window.addEventListener('resize', () => { if (S() && S().phase === 'prerace') render(); });
render();
requestAnimationFrame(frame);
window.App = App;
window.Cam = Cam;
})();
