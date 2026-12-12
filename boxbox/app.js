/* Box Box Manager: online lobby (PeerJS, host runs the sim) and all the screens. */
(() => {
'use strict';
const { TYRES, TRACKS, UPGRADES, SIM_RATE, LENGTHS } = Sim;
const PREFIX = 'boxbox-mgr-26-';
const $ = (s, el = document) => el.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const store = {
  get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch (e) { /* private mode */ } },
  del(k) { try { localStorage.removeItem(k); } catch (e) { /* ignore */ } },
};

const App = {
  role: null,          // 'host' | 'client'
  online: false,
  G: null,             // host only: the full game
  S: null,             // latest snapshot (what every screen renders)
  recvAt: 0,
  myIds: [],           // player seats on this device
  seat: null,          // seat the lobby/factory buttons act for
  peer: null, conns: new Map(), hostConn: null,
  lastSent: 0, lastView: 0, built: null, gapMode: 'gap', err: null,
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
  peer.on('open', () => {
    App.role = 'host'; App.online = true;
    startHosting(saved, code, name);
  });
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
    else console.warn(e);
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
    if (!G.players.some((p) => p.local)) G.players.unshift({ id: 'L1', name, local: true, online: true, team: null });
  } else {
    G = Sim.newGame(code);
    G.players.push({ id: 'L1', name, local: true, online: true, team: null });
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
    const timer = setTimeout(() => { if (!App.S) { setBusy(null); toast("Couldn't reach that room. Check the code and that the host is still on the lobby page."); } }, 12000);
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
    teams: G.teams.map((t) => ({ i: t.i, name: t.name, short: t.short, color: t.color, aero: t.aero, power: t.power, rel: t.rel, owner: t.owner,
      money: t.money, lv: t.lv, points: t.points, drivers: t.drivers.map((d) => ({ name: d.name, code: d.code, pace: d.pace, points: d.points, wins: d.wins })) })),
    race: G.race && (G.phase === 'prerace' || G.phase === 'race') ? Sim.raceView(G) : null,
  };
}

let lastTick = performance.now();
function hostTick() {
  const now = performance.now(), dt = Math.min(1.5, (now - lastTick) / 1000);
  lastTick = now;
  const G = App.G;
  if (G.phase !== 'race') return;
  Sim.advance(G, dt);
  const R = G.race;
  if (R.over) {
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

/* ---------- commands (all run on the host) ---------- */
function handleCmd(cmd, origin) {
  const G = App.G;
  if (!G || !cmd || typeof cmd !== 'object') return;
  if (cmd.t === 'hello' && origin.conn) {
    const name = String(cmd.name || 'Player').slice(0, 16).trim() || 'Player';
    // same name as a remote player already in the room = that player reconnecting (their old link may not have dropped yet)
    let p = G.players.find((x) => !x.local && x.name.toLowerCase() === name.toLowerCase());
    if (p) {                                         // rejoining: take your team back
      const old = p.id;
      const oldConn = App.conns.get(old);
      if (oldConn && old !== origin.peer) { App.conns.delete(old); try { oldConn.close(); } catch (e) { /* ignore */ } }
      p.id = origin.peer; p.online = true;
      G.teams.forEach((t) => { if (t.owner === old) t.owner = p.id; });
      if (G.ready[old]) { G.ready[p.id] = true; delete G.ready[old]; }
      Sim.feed(G, `${p.name} is back.`, 'chat');
    } else {
      if (G.players.filter((x) => x.team != null || G.phase === 'lobby').length >= 10) { origin.conn.send({ t: 'denied', why: 'This room is full.' }); return; }
      p = { id: origin.peer, name, local: false, online: true, team: null };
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
  const myCar = () => {
    const c = R && R.cars[cmd.car];
    return c && team && c.ti === team.i ? c : null;
  };
  switch (cmd.t) {
    case 'pick': {
      if (G.phase !== 'lobby') return;
      const t = G.teams[cmd.team];
      if (!t || (t.owner && t.owner !== p.id)) return;
      if (team) team.owner = null;
      t.owner = p.id; p.team = t.i;
      break;
    }
    case 'unpick': if (G.phase === 'lobby' && team) { team.owner = null; p.team = null; } break;
    case 'tname': if (team) team.name = String(cmd.name || '').slice(0, 22).trim() || team.name; break;
    case 'settings':
      if (!isHost || G.phase !== 'lobby') return;
      if ([3, 4, 6, 8, 10].includes(cmd.races)) G.settings.races = cmd.races;
      if (LENGTHS[cmd.len]) G.settings.len = cmd.len;
      if (typeof cmd.equal === 'boolean') G.settings.equal = cmd.equal;
      break;
    case 'addlocal': {
      if (!isHost || G.phase !== 'lobby') return;
      const n = G.players.filter((x) => x.local).length + 1;
      const id = 'L' + Date.now().toString(36);
      G.players.push({ id, name: String(cmd.name || `Player ${n}`).slice(0, 16), local: true, online: true, team: null });
      App.myIds.push(id); App.seat = id;
      break;
    }
    case 'start':
      if (!isHost || G.phase !== 'lobby' || !G.players.some((x) => x.team != null)) return;
      G.players.filter((x) => x.team == null && !x.local).forEach((x) => Sim.feed(G, `${x.name} is spectating (no team picked).`, 'chat'));
      Sim.startSeason(G);
      break;
    case 'tyre': { const c = myCar(); if (c && G.phase === 'prerace' && TYRES[cmd.tyre]) c.tyre = cmd.tyre; break; }
    case 'ready':
      if (!['prerace', 'results', 'factory'].includes(G.phase) || !team) return;
      G.ready[p.id] = !G.ready[p.id];
      maybeAdvance();
      break;
    case 'go': if (isHost) advancePhase(); break;
    case 'mode': { const c = myCar(); if (c && ['push', 'normal', 'save'].includes(cmd.mode)) { c.mode = cmd.mode; c.auto = false; } break; }
    case 'box': {
      const c = myCar();
      if (c && G.phase === 'race' && TYRES[cmd.tyre] && Sim.requestBox(G, c, cmd.tyre, R.t)) c.auto = false;
      break;
    }
    case 'cancel': { const c = myCar(); if (c && G.phase === 'race') Sim.cancelBox(G, c, R.t); break; }
    case 'auto': { const c = myCar(); if (c) c.auto = !!cmd.on; break; }
    case 'speed': if (isHost && R && [0.5, 1, 2, 4].includes(cmd.v)) R.speed = cmd.v; break;
    case 'pause': if (isHost && R) R.paused = !R.paused; break;
    case 'buy': if (team && G.phase === 'factory' && Sim.buy(G, team.i, cmd.k)) Sim.feed(G, `${team.name} bought: ${UPGRADES[cmd.k].name}.`, 'chat'); break;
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

function needReady() { return App.G.players.filter((p) => p.team != null && (p.online || p.local)); }
function maybeAdvance() {
  const G = App.G, need = needReady();
  if (need.length && need.every((p) => G.ready[p.id])) advancePhase();
}
function advancePhase() {
  const G = App.G;
  if (G.phase === 'prerace') Sim.startRace(G);
  else if (G.phase === 'results') { G.phase = 'factory'; G.ready = {}; }
  else if (G.phase === 'factory') Sim.nextRound(G);
}

/* ===================== track maps ===================== */
const pathCache = {};
function trackPath(ti) {
  if (pathCache[ti]) return pathCache[ti];
  let s = TRACKS[ti].seed * 9301 + 49297;
  const rng = () => { s = (s * 16807) % 2147483647; return s / 2147483647; };
  const H = [2, 3, 4, 5, 6].map((k) => ({ k, a: (rng() * 0.5 + 0.15) / k * 1.15, ph: rng() * Math.PI * 2 }));
  const pts = [], N = 480;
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
  return { x: a.x + (b.x - a.x) * u, y: a.y + (b.y - a.y) * u, nx: -(b.y - a.y), ny: b.x - a.x };
}

function viewT() {
  const v = App.S && App.S.race;
  if (!v) return 0;
  if (v.paused || v.countdown > 0 || v.over) return v.t;
  return v.t + ((performance.now() - App.recvAt) / 1000) * SIM_RATE * v.speed;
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

function drawMap(cv, ti, cars, opts = {}) {
  const ctx = cv.getContext('2d'), P = trackPath(ti);
  const dpr = window.devicePixelRatio || 1, W = cv.clientWidth, H = cv.clientHeight;
  if (!W || !H) return;
  if (cv.width !== Math.round(W * dpr)) { cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr); }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, W, H);
  const pad = 26, sc = Math.min((W - pad * 2) / P.aspect, H - pad * 2), ox = (W - sc * P.aspect) / 2, oy = (H - sc) / 2;
  const X = (p) => ox + p.x * sc * P.aspect, Y = (p) => oy + p.y * sc;
  ctx.lineJoin = 'round'; ctx.lineCap = 'round';
  const line = (w, col) => { ctx.beginPath(); P.pts.forEach((p, i) => (i ? ctx.lineTo(X(p), Y(p)) : ctx.moveTo(X(p), Y(p)))); ctx.closePath(); ctx.lineWidth = w; ctx.strokeStyle = col; ctx.stroke(); };
  line(16, '#262c38'); line(11, opts.wet > 0.15 ? '#3a4658' : '#3b404b'); line(1.2, 'rgba(255,255,255,.18)');
  const s0 = pointAt(P, 0), nl = Math.hypot(s0.nx, s0.ny) || 1;
  ctx.strokeStyle = '#fff'; ctx.lineWidth = 3;
  ctx.beginPath(); ctx.moveTo(X(s0) - (s0.nx / nl) * 9, Y(s0) - (s0.ny / nl) * 9); ctx.lineTo(X(s0) + (s0.nx / nl) * 9, Y(s0) + (s0.ny / nl) * 9); ctx.stroke();
  if (!cars) return;
  const t = viewT(), mine = new Set(myTeams().map((tm) => tm.i));
  const drawn = cars.map((c) => ({ c, pr: vProgress(c, t) })).sort((a, b) => (mine.has(a.c.ti) ? 1 : 0) - (mine.has(b.c.ti) ? 1 : 0));
  for (const { c, pr } of drawn) {
    if (c.st === 'fin' && opts.phase === 'race') continue;
    const pt = pointAt(P, pr), n = Math.hypot(pt.nx, pt.ny) || 1;
    const inPit = c.pit && pr - Math.floor(pr) > 0.95;
    const off = inPit ? 12 : 0;
    const x = X(pt) + (pt.nx / n) * off, y = Y(pt) + (pt.ny / n) * off;
    const team = App.S.teams[c.ti], me = mine.has(c.ti), human = team.owner !== null;
    ctx.globalAlpha = c.st === 'dnf' ? 0.35 : 1;
    ctx.beginPath(); ctx.arc(x, y, me ? 7 : human ? 6 : 4.6, 0, Math.PI * 2);
    ctx.fillStyle = team.color; ctx.fill();
    ctx.lineWidth = me ? 2.5 : 1.2; ctx.strokeStyle = me ? '#fff' : '#0b0d12'; ctx.stroke();
    if (human || c.pos <= 3) {
      ctx.font = `${me ? 700 : 600} 11px ui-monospace, SFMono-Regular, Menlo, monospace`;
      ctx.fillStyle = me ? '#fff' : 'rgba(255,255,255,.8)';
      ctx.fillText(c.code + (inPit ? ' PIT' : ''), x + 9, y - 7);
    }
    ctx.globalAlpha = 1;
  }
}

/* ===================== screens ===================== */
const S = () => App.S;
function myTeams() {
  const s = S();
  if (!s) return [];
  return App.myIds.map((id) => s.players.find((p) => p.id === id)).filter((p) => p && p.team != null).map((p) => ({ ...s.teams[p.team], seat: p.id, pname: p.name }));
}
const isHost = () => App.role === 'host';
const ownerName = (t) => { const p = S().players.find((x) => x.id === t.owner); return p ? p.name : null; };
function tyreDot(c, size = 18) { const T = TYRES[c]; return `<span class="tyre" style="--tc:${T.color};width:${size}px;height:${size}px;font-size:${size * 0.55}px" title="${T.name}">${c}</span>`; }
const money = (m) => `$${(+m).toFixed(1)}M`;

function setHTML(el, html) { if (el && el.__h !== html) { el.innerHTML = html; el.__h = html; } }

function render() {
  const root = $('#app');
  if (App.err) { root.innerHTML = `<div class="center card"><h2>Game over</h2><p>${esc(App.err)}</p><button class="btn" onclick="location.href=location.pathname">Back to menu</button></div>`; return; }
  const s = S();
  if (!s) { if (App.built !== 'home') renderHome(); return; }
  const phase = s.phase;
  if (phase === 'race') { renderRace(); return; }
  App.built = phase;
  const views = { lobby: renderLobby, prerace: renderPrerace, results: renderResults, factory: renderFactory, final: renderFinal };
  setHTML(root, views[phase]());
  if (phase === 'prerace') requestAnimationFrame(() => { const cv = $('#premap'); if (cv) drawMap(cv, s.race.ti, null); });
}

function renderHome() {
  App.built = 'home';
  const q = new URLSearchParams(location.search), code = q.get('join') || '';
  const saved = store.get('boxbox.save');
  let savedInfo = null;
  try { if (saved) { const g = JSON.parse(saved); savedInfo = `Round ${g.round + 1} of ${g.calendar.length} · ${g.players.map((p) => p.name).join(', ')}`; } } catch (e) { /* ignore */ }
  $('#app').innerHTML = `
  <div class="home">
    <div class="logo"><span class="flag"></span><h1>BOX BOX</h1><span class="sub">F1 team manager · party mode</span></div>
    <p class="tag">Run your own F1 team against your friends. Pick a team, call the pit stops, gamble on the weather, and spend your prize money on upgrades. Up to 4 players online, 20 cars on the grid.</p>
    <div class="card form">
      <label>Your name<input id="nm" maxlength="16" placeholder="e.g. Chetan" value="${esc(store.get('boxbox.name') || '')}"></label>
      ${code ? `<div class="joinbox"><div>Join room <b class="code">${esc(code)}</b></div><button class="btn big" id="bJoinLink">Join game</button></div>` : ''}
      <div class="row2">
        <button class="btn ${code ? 'ghost' : 'big'}" id="bHost">Host online game</button>
        <div class="joinrow"><input id="jc" maxlength="4" placeholder="CODE" value="${code ? '' : ''}"><button class="btn ghost" id="bJoin">Join</button></div>
      </div>
      <button class="btn ghost" id="bLocal">Play on one device (pass and play)</button>
      ${savedInfo ? `<div class="resume"><div><b>Saved season</b><br><small>${esc(savedInfo)}</small></div><button class="btn ghost" id="bResume">Resume and host</button></div>` : ''}
    </div>
    <div class="how">
      <div><b>1</b> One person hosts and shares the 4-letter code or link.</div>
      <div><b>2</b> Everyone picks a team. Empty seats are run by AI.</div>
      <div><b>3</b> Each race: choose start tyres, then call pit stops and pace live.</div>
      <div><b>4</b> Spend the prize money on upgrades between races. Most points wins.</div>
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
  const s = S();
  const mine = App.myIds.map((id) => s.players.find((p) => p.id === id)).filter(Boolean);
  if (mine.length < 2) return '';
  return `<div class="seats"><span>${label}</span>${mine.map((p) => `<button class="chip ${p.id === App.seat ? 'on' : ''}" data-seat="${p.id}">${esc(p.name)}</button>`).join('')}</div>`;
}

function renderLobby() {
  const s = S(), me = s.players.find((p) => p.id === App.seat);
  const link = `${location.origin}${location.pathname}?join=${s.code}`;
  const stat = (v) => `<span class="bar"><i style="width:${(v - 70) * 3.4}%"></i></span>`;
  return `
  <div class="page">
    <header class="top"><div class="logo sm"><span class="flag"></span><b>BOX BOX</b></div>
      ${s.code ? `<div class="room">Room <b class="code">${esc(s.code)}</b><button class="btn ghost sm" data-copy="${esc(link)}">Copy invite link</button></div>` : '<div class="room">Pass and play on this device</div>'}
    </header>
    <div class="lobby">
      <section class="card">
        <h3>Players</h3>
        <ul class="players">${s.players.map((p) => { const t = p.team != null ? s.teams[p.team] : null; return `<li><span class="dot" style="background:${t ? t.color : '#555'}"></span><b>${esc(p.name)}</b>${p.local && s.code ? ' <small>(host device)</small>' : ''}${p.online || p.local ? '' : ' <small class="off">offline</small>'}<span class="r">${t ? esc(t.name) : '<i>picking…</i>'}</span></li>`; }).join('')}</ul>
        ${isHost() ? `<div class="addlocal"><input id="lname" maxlength="16" placeholder="Add a player on this device"><button class="btn ghost sm" data-act="addlocal">Add</button></div>` : ''}
        ${s.code ? `<p class="hint">Friends open the link or enter <b>${esc(s.code)}</b> on the menu. Keep this tab open while you play.</p>` : ''}
        <h3>Season</h3>
        ${isHost() ? `
          <div class="setting"><span>Races</span>${[3, 4, 6, 8, 10].map((n) => `<button class="chip ${s.settings.races === n ? 'on' : ''}" data-set="races" data-v="${n}">${n}</button>`).join('')}</div>
          <div class="setting"><span>Race length</span>${Object.entries(LENGTHS).map(([k, v]) => `<button class="chip ${s.settings.len === k ? 'on' : ''}" data-set="len" data-v="${k}">${k} · ${v} laps</button>`).join('')}</div>
          <div class="setting"><span>Player teams</span><button class="chip ${s.settings.equal ? 'on' : ''}" data-set="equal" data-v="1">Equal cars (fair)</button><button class="chip ${!s.settings.equal ? 'on' : ''}" data-set="equal" data-v="0">Real team strength</button></div>
          <button class="btn big full" data-act="start" ${s.players.some((p) => p.team != null) ? '' : 'disabled'}>Start season</button>`
        : `<p>${s.settings.races} races · ${s.settings.len} (${LENGTHS[s.settings.len]} laps) · ${s.settings.equal ? 'equal cars' : 'real team strength'}</p><p class="hint">Waiting for the host to start…</p>`}
      </section>
      <section class="card">
        ${seatTabs('Picking for')}
        <h3>${me && me.team != null ? 'Your team' : 'Pick your team'}</h3>
        ${me && me.team != null ? `<div class="rename"><input id="tname" maxlength="22" value="${esc(s.teams[me.team].name)}"><button class="btn ghost sm" data-act="tname">Rename</button><button class="btn ghost sm" data-act="unpick">Change team</button></div>` : ''}
        <div class="teams">${s.teams.map((t) => {
          const taken = t.owner && (!me || t.owner !== me.id), own = me && t.owner === me.id;
          return `<button class="team ${own ? 'own' : ''} ${taken ? 'taken' : ''}" data-pick="${t.i}" ${taken ? 'disabled' : ''} style="--c:${t.color}">
            <span class="tn">${esc(t.name)}</span>
            <span class="td">${t.drivers.map((d) => esc(d.name)).join(' · ')}</span>
            <span class="ts">Aero ${stat(t.aero)} Power ${stat(t.power)}</span>
            ${taken ? `<span class="owner">${esc(ownerName(t))}</span>` : own ? '<span class="owner">YOU</span>' : ''}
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

function readyBar() {
  const s = S();
  const need = s.players.filter((p) => p.team != null && (p.online || p.local));
  const mineHtml = myTeams().map((t) => `<button class="btn ${s.ready[t.seat] ? 'ghost' : 'big'}" data-act="ready" data-seat="${t.seat}">${s.ready[t.seat] ? `✓ ${esc(t.pname)} is ready (undo)` : `I'm ready${myTeams().length > 1 ? ` (${esc(t.pname)})` : ''}`}</button>`).join('');
  return `<div class="readybar">
    <div class="who">${need.map((p) => `<span class="${s.ready[p.id] ? 'ok' : ''}">${s.ready[p.id] ? '✓' : '…'} ${esc(p.name)}</span>`).join('')}</div>
    <div class="acts">${mineHtml}${isHost() ? `<button class="btn ghost sm" data-act="go">Don't wait, go now</button>` : ''}</div>
  </div>`;
}

function renderPrerace() {
  const s = S(), v = s.race, tr = TRACKS[v.ti];
  const pole = v.cars[0];
  const mine = myTeams();
  return `
  <div class="page">
    <header class="top"><div class="logo sm"><span class="flag"></span><b>BOX BOX</b></div><div class="room">Round ${s.round + 1} of ${s.calendar.length}${s.code ? ` · Room <b class="code">${esc(s.code)}</b>` : ''}</div></header>
    <div class="pre">
      <section class="card">
        <h2>${esc(tr.name)} <small>${esc(tr.place)}</small></h2>
        <canvas id="premap" class="premap"></canvas>
        ${trackFacts(tr, v.laps)}
        <div class="forecast">${forecastText(v.forecast)}</div>
      </section>
      <section class="card">
        <h3>Starting grid</h3>
        <ol class="grid">${v.cars.map((c) => { const t = s.teams[c.ti]; const own = t.owner !== null; return `<li class="${own ? 'human' : ''}"><span class="p">${c.pos}</span><span class="dot" style="background:${t.color}"></span><b>${c.code}</b><span class="tm">${esc(t.short)}${own ? ` · ${esc(ownerName(t))}` : ''}</span>${tyreDot(c.tyre, 16)}</li>`; }).join('')}</ol>
        <p class="hint">Pole: ${esc(pole.name)}. Qualifying is simulated from car + driver speed.</p>
      </section>
      <section class="card">
        <h3>Your start tyres</h3>
        ${mine.length ? mine.map((t) => `<div class="mystart"><div class="tmh" style="--c:${t.color}">${esc(t.name)} <small>${esc(t.pname)}</small></div>
          ${v.cars.filter((c) => c.ti === t.i).sort((a, b) => a.di - b.di).map((c) => `<div class="drv"><b>P${c.pos} ${esc(c.name)}</b><div class="tyres">${Object.keys(TYRES).map((k) => `<button class="tbtn ${c.tyre === k ? 'on' : ''}" data-tyre="${k}" data-car="${c.id}" data-seat="${t.seat}" style="--tc:${TYRES[k].color}"><i>${k}</i>${TYRES[k].name}</button>`).join('')}</div></div>`).join('')}
        </div>`).join('') : '<p>You are spectating this season.</p>'}
        <div class="tips">
          <p><b>Soft</b> fastest, wears out quickest. <b>Medium</b> about 0.5 s slower per lap, lasts longer. <b>Hard</b> about 1 s slower and lasts longest.</p>
          <p>In a dry race you must use <b>two different dry compounds</b>, or you get +20 s after the flag. <b>Inters</b> and <b>Wets</b> are only for rain.</p>
        </div>
      </section>
    </div>
    ${readyBar()}
  </div>`;
}

function renderRace() {
  const root = $('#app'), s = S(), v = s.race;
  if (App.built !== 'race-' + s.round) {
    App.built = 'race-' + s.round;
    root.innerHTML = `
    <div class="race">
      <div class="rtop" id="rtop"></div>
      <div class="rmap"><canvas id="map"></canvas><div class="lights" id="lights"></div><div class="banner" id="banner"></div></div>
      <div class="tower card" id="tower"></div>
      <div class="mine" id="mine"></div>
      <div class="feed card"><div class="emotes">${['🔥', '😂', '😤', '🏁', '🐢', '👑'].map((e) => `<button data-emote="${e}">${e}</button>`).join('')}<input id="chat" maxlength="100" placeholder="Talk trash…"></div><ul id="feed"></ul></div>
    </div>`;
    $('#chat').onkeydown = (e) => { if (e.key === 'Enter' && e.target.value.trim()) { act({ t: 'chat', text: e.target.value }); e.target.value = ''; } };
  }
  const tr = TRACKS[v.ti];
  setHTML($('#rtop'), `
    <div class="rt-l"><b>${esc(tr.name)}</b><span class="lap">LAP <b>${Math.max(1, v.lap)}</b>/${v.laps}</span>
      <span class="flag-st ${v.sc ? 'sc' : v.over ? 'fin' : 'green'}">${v.sc ? 'SAFETY CAR' : v.over ? 'CHEQUERED' : 'GREEN'}</span>
      <span class="wx">${v.w > 0.6 ? '🌧️ Heavy rain' : v.w > 0.15 ? '🌦️ Wet' : '☀️ Dry'}<span class="wbar"><i style="width:${v.w * 100}%"></i></span></span></div>
    ${isHost() ? `<div class="rt-r">${[0.5, 1, 2, 4].map((x) => `<button class="chip ${v.speed === x ? 'on' : ''}" data-speed="${x}">${x}x</button>`).join('')}<button class="chip ${v.paused ? 'on' : ''}" data-act="pause">${v.paused ? '▶ Resume' : '❚❚ Pause'}</button></div>` : `<div class="rt-r"><span class="chip">${v.paused ? 'Paused by host' : v.speed + 'x'}</span></div>`}`);
  // tower
  const mine = new Set(myTeams().map((t) => t.i));
  const t = viewT();
  setHTML($('#tower'), `<div class="th"><span>Pos</span><span>Driver</span><button data-gapmode>${App.gapMode === 'gap' ? 'Gap' : 'Int'} ⇄</button><span>Tyre</span></div>
    ${v.cars.map((c) => {
      const tm = s.teams[c.ti], human = tm.owner !== null;
      const inPit = c.pit && vProgress(c, t) % 1 > 0.9;
      return `<div class="tr ${mine.has(c.ti) ? 'me' : human ? 'hum' : ''} ${c.st === 'dnf' ? 'out' : ''}"><span class="p">${c.pos}</span><span class="cbar" style="background:${tm.color}"></span>
        <span class="cd">${c.code}${human ? `<small>${esc(ownerName(tm))}</small>` : ''}</span>
        <span class="gp">${inPit ? '<em>PIT</em>' : c.st === 'dnf' ? 'OUT' : esc(App.gapMode === 'gap' || c.pos === 1 ? c.gap : c.int)}</span>
        <span class="ty">${tyreDot(c.tyre, 15)}<small>${c.age}</small></span></div>`;
    }).join('')}
    ${v.fastest && v.fastest.car != null ? `<div class="fl">Fastest lap: ${esc(v.cars.find((c) => c.id === v.fastest.car)?.code || '')} ${Sim.fmtLap(v.fastest.t)}</div>` : ''}`);
  // my cars
  const teams = myTeams();
  setHTML($('#mine'), teams.length ? teams.map((tm) => v.cars.filter((c) => c.ti === tm.i).sort((a, b) => a.di - b.di).map((c) => carCard(c, tm, v)).join('')).join('') : `<div class="card"><p>You're spectating. Enjoy the chaos.</p></div>`);
  setHTML($('#feed'), s.feed.slice().reverse().slice(0, 14).map((f) => `<li class="k-${f.k}">${f.lap ? `<small>L${f.lap}</small>` : ''}${esc(f.txt)}</li>`).join(''));
}

function carCard(c, tm, v) {
  const wear = Math.round(c.wear * 100), col = wear > 70 ? '#ff4d4d' : wear > 50 ? '#ffb020' : '#36d16b';
  const done = c.st !== 'run';
  const box = c.box ? `<div class="boxing">BOXING end of lap ${c.boxLap} → ${tyreDot(c.box, 16)} ${TYRES[c.box].name}<button class="btn ghost sm" data-cancel="${c.id}" data-seat="${tm.seat}">Cancel</button></div>` : '';
  return `<div class="car card" style="--c:${tm.color}">
    <div class="ch"><span class="pos">P${c.pos}</span><b>${esc(c.name)}</b><span class="tmn">${esc(tm.short)}</span><span class="gp2">${c.pos === 1 ? c.gap : esc(c.int || c.gap)}</span></div>
    <div class="tyreline">${tyreDot(c.tyre, 22)}<div><b>${TYRES[c.tyre].name}</b> · ${c.age} laps · ${c.stops} stop${c.stops === 1 ? '' : 's'}<div class="wear"><i style="width:${Math.min(100, wear)}%;background:${col}"></i></div><small>${wear}% worn</small></div></div>
    ${done ? `<p class="done">${c.st === 'fin' ? '🏁 Finished' : `💥 Out: ${esc(c.dnfCause || '')}`}</p>` : `
    <div class="seg">${['push', 'normal', 'save'].map((m) => `<button class="${c.mode === m ? 'on' : ''}" data-mode="${m}" data-car="${c.id}" data-seat="${tm.seat}">${m === 'push' ? '🔥 Push' : m === 'save' ? '🧊 Save tyres' : 'Normal'}</button>`).join('')}</div>
    ${box || `<div class="boxrow"><span>Box for</span>${Object.keys(TYRES).map((k) => `<button class="tbtn sm" title="Pit for ${TYRES[k].name}s" data-box="${k}" data-car="${c.id}" data-seat="${tm.seat}" style="--tc:${TYRES[k].color}"><i>${k}</i></button>`).join('')}</div>`}
    ${!c.wetUsed && new Set(c.used).size < 2 && c.st === 'run' ? '<div class="rule">⚠ Still needs a 2nd dry compound (or +20 s)</div>' : ''}
    <div class="eng"><label><input type="checkbox" data-auto="${c.id}" data-seat="${tm.seat}" ${c.auto ? 'checked' : ''}> Engineer runs this car</label></div>
    <div class="advice">📻 ${esc(c.advice || '')}</div>`}
  </div>`;
}

function standingsHTML(limit = 10) {
  const s = S();
  const drivers = s.teams.flatMap((t) => t.drivers.map((d) => ({ ...d, t }))).sort((a, b) => b.points - a.points || b.wins - a.wins);
  const teams = s.teams.slice().sort((a, b) => b.points - a.points);
  return `<div class="stand">
    <div><h3>Drivers</h3><ol>${drivers.slice(0, limit).map((d) => `<li class="${d.t.owner ? 'human' : ''}"><span class="dot" style="background:${d.t.color}"></span>${esc(d.name)} <small>${esc(d.t.short)}</small><b>${d.points}</b></li>`).join('')}</ol></div>
    <div><h3>Teams</h3><ol>${teams.map((t) => `<li class="${t.owner ? 'human' : ''}"><span class="dot" style="background:${t.color}"></span>${esc(t.name)}${t.owner ? ` <small>${esc(ownerName(t))}</small>` : ''}<b>${t.points}</b></li>`).join('')}</ol></div>
  </div>`;
}

function renderResults() {
  const s = S(), r = s.results, tr = TRACKS[r.ti];
  const pod = r.rows.slice(0, 3);
  const mine = myTeams();
  return `
  <div class="page">
    <header class="top"><div class="logo sm"><span class="flag"></span><b>BOX BOX</b></div><div class="room">Round ${r.round + 1} of ${s.calendar.length} · ${esc(tr.name)}</div></header>
    <div class="podium">${[1, 0, 2].map((i) => pod[i] ? `<div class="pd p${i + 1}" style="--c:${pod[i].color}"><span class="pp">${i + 1}</span><b>${esc(pod[i].name)}</b><small>${esc(pod[i].team)}</small></div>` : '').join('')}</div>
    <div class="res">
      <section class="card">
        <h3>Race result</h3>
        <table class="cls"><thead><tr><th>Pos</th><th>Driver</th><th>Team</th><th>Time</th><th>Pts</th></tr></thead><tbody>
        ${r.rows.map((x) => { const t = s.teams[x.ti]; return `<tr class="${t.owner ? 'human' : ''} ${mine.some((m) => m.i === x.ti) ? 'me' : ''}"><td>${x.pos}<small class="dlt">${x.grid > x.pos ? `▲${x.grid - x.pos}` : x.grid < x.pos ? `▼${x.pos - x.grid}` : ''}</small></td><td><span class="dot" style="background:${x.color}"></span>${esc(x.name)}${x.fl ? ' <em class="flb">FL</em>' : ''}</td><td>${esc(x.team)}${t.owner ? ` <small>${esc(ownerName(t))}</small>` : ''}</td><td class="mono">${esc(x.gap)}${x.pen ? ` <em class="pen">+${x.pen}s pen</em>` : ''}</td><td><b>${x.pts || ''}</b></td></tr>`; }).join('')}
        </tbody></table>
      </section>
      <section class="card">
        ${mine.map((t) => `<div class="earn" style="--c:${t.color}"><b>${esc(t.name)}</b><span>+${r.money[t.i].pts} pts · +${money(r.money[t.i].earn)} prize money</span></div>`).join('')}
        ${standingsHTML()}
      </section>
    </div>
    ${readyBar()}
  </div>`;
}

function renderFactory() {
  const s = S(), mine = myTeams();
  const next = s.calendar[s.round + 1];
  const perfRows = s.teams.slice().sort((a, b) => (b.aero + b.power) - (a.aero + a.power));
  return `
  <div class="page">
    <header class="top"><div class="logo sm"><span class="flag"></span><b>BOX BOX</b></div><div class="room">Factory · next: ${next != null ? `${esc(TRACKS[next].name)} (${TRACKS[next].pw > 0.55 ? 'power track' : TRACKS[next].pw < 0.35 ? 'downforce track' : 'balanced'})` : 'season finished'}</div></header>
    <div class="fac">
      <section class="card">
        ${mine.length ? mine.map((t) => `<div class="facteam" style="--c:${t.color}"><h3>${esc(t.name)} <span class="cash">${money(t.money)}</span></h3>
          <div class="ups">${Object.entries(UPGRADES).map(([k, u]) => {
            const lv = t.lv[k], maxed = u.max != null && lv >= u.max, cost = Sim.upgradeCost(k, lv);
            return `<div class="up"><b>${u.name}</b><small>${u.desc}</small><span>Level ${lv}${k === 'aero' ? ` · ${t.aero}` : k === 'power' ? ` · ${t.power}` : k === 'rel' ? ` · ${t.rel}` : ''}</span>
              <button class="btn sm" data-buy="${k}" data-seat="${t.seat}" ${maxed || t.money < cost ? 'disabled' : ''}>${maxed ? 'Maxed' : `Buy ${money(cost)}`}</button></div>`;
          }).join('')}</div></div>`).join('') : '<p>Spectating.</p>'}
      </section>
      <section class="card">
        <h3>Car performance</h3>
        <div class="perf">${perfRows.map((t) => `<div class="pr ${t.owner ? 'human' : ''}"><span class="nm"><span class="dot" style="background:${t.color}"></span>${esc(t.name)}</span>
          <span class="bars"><i class="a" style="width:${(t.aero - 70) * 3.3}%"></i><i class="w" style="width:${(t.power - 70) * 3.3}%"></i></span><small>${t.aero}/${t.power}</small></div>`).join('')}</div>
        <p class="hint"><span class="key a"></span> aero <span class="key w"></span> power. AI teams keep developing too.</p>
        ${standingsHTML(6)}
      </section>
    </div>
    ${readyBar()}
  </div>`;
}

function renderFinal() {
  const s = S();
  const drivers = s.teams.flatMap((t) => t.drivers.map((d) => ({ ...d, t }))).sort((a, b) => b.points - a.points || b.wins - a.wins);
  const teams = s.teams.slice().sort((a, b) => b.points - a.points);
  const humans = teams.filter((t) => t.owner);
  return `
  <div class="page">
    <div class="champ"><span class="flag big"></span><h1>${esc(drivers[0].name)}</h1><p>World Champion · ${esc(drivers[0].t.name)} · ${drivers[0].points} pts</p>
      <p>Constructors' Champion: <b style="color:${teams[0].color}">${esc(teams[0].name)}</b></p>
      ${humans.length ? `<div class="bragging"><h3>Bragging rights</h3>${humans.map((t, i) => `<div style="--c:${t.color}" class="br"><b>${i + 1}. ${esc(ownerName(t) || '')}</b> ${esc(t.name)} · ${t.points} pts</div>`).join('')}</div>` : ''}
    </div>
    <section class="card">${standingsHTML(20)}</section>
    ${isHost() ? '<div class="readybar"><div></div><div class="acts"><button class="btn big" data-act="newseason">New season</button></div></div>' : ''}
  </div>`;
}

/* ===================== input ===================== */
document.addEventListener('click', (e) => {
  const b = e.target.closest('button, input[type=checkbox]');
  if (!b) return;
  const d = b.dataset, seat = d.seat || App.seat;
  if (d.seat && b.classList.contains('chip') && !d.speed && !d.set) { App.seat = d.seat; render(); return; }
  if (d.copy) { navigator.clipboard?.writeText(d.copy).then(() => toast('Invite link copied'), () => prompt('Copy this link:', d.copy)); return; }
  if (d.pick != null) return act({ t: 'pick', team: +d.pick, seat });
  if (d.set) { const v = d.set === 'equal' ? d.v === '1' : d.set === 'races' ? +d.v : d.v; return act({ t: 'settings', [d.set]: v }); }
  if (d.tyre) return act({ t: 'tyre', car: +d.car, tyre: d.tyre, seat });
  if (d.mode) return act({ t: 'mode', car: +d.car, mode: d.mode, seat });
  if (d.box) return act({ t: 'box', car: +d.car, tyre: d.box, seat });
  if (d.cancel) return act({ t: 'cancel', car: +d.cancel, seat });
  if (d.auto != null && b.type === 'checkbox') return act({ t: 'auto', car: +d.auto, on: b.checked, seat });
  if (d.speed) return act({ t: 'speed', v: +d.speed });
  if (d.buy) return act({ t: 'buy', k: d.buy, seat });
  if (d.emote) return act({ t: 'emote', e: d.emote });
  if (d.gapmode != null) { App.gapMode = App.gapMode === 'gap' ? 'int' : 'gap'; renderRace(); return; }
  switch (d.act) {
    case 'start': case 'go': case 'pause': case 'unpick': case 'newseason': return act({ t: d.act });
    case 'ready': return act({ t: 'ready', seat });
    case 'tname': return act({ t: 'tname', name: $('#tname').value, seat });
    case 'addlocal': { const n = $('#lname').value.trim(); act({ t: 'addlocal', name: n || undefined }); return; }
    default:
  }
});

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
  if (s && s.phase === 'race' && s.race) {
    const cv = $('#map');
    if (cv) drawMap(cv, s.race.ti, s.race.cars, { wet: s.race.w, phase: 'race' });
    const L = $('#lights');
    if (L) {
      const cd = s.race.countdown - (App.role === 'host' ? 0 : (now - App.recvAt) / 1000);
      L.hidden = !(cd > -0.9);
      if (!L.hidden) { const on = cd > 0 ? Math.min(5, Math.ceil((4 - cd) / 0.7)) : 0; L.innerHTML = Array.from({ length: 5 }, (_, i) => `<i class="${i < on ? 'on' : ''}"></i>`).join('') + (cd <= 0 ? '<b>GO!</b>' : ''); }
    }
    const B = $('#banner');
    if (B) { const txt = s.race.sc ? 'SAFETY CAR' : s.race.over ? 'CHEQUERED FLAG' : ''; B.textContent = txt; B.className = 'banner' + (txt ? ' show' + (s.race.sc ? ' sc' : '') : ''); }
    if (now - lastUi > 250) { lastUi = now; renderRace(); }
  }
  requestAnimationFrame(frame);
}

window.addEventListener('beforeunload', (e) => { if (App.role === 'host' && App.online && App.G && App.G.phase !== 'lobby') { e.preventDefault(); e.returnValue = ''; } });
window.addEventListener('resize', () => { if (S() && S().phase === 'prerace') render(); });
render();
requestAnimationFrame(frame);
window.App = App;
})();
