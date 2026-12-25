(() => {
'use strict';
/* shared with Box Box (app.js), copied by build.py */
const pathCache = {}, drsCache = {};
const PIT_IN = 0.94, PIT_OUT = 0.045;
const boxFrac = (ti) => 0.957 + ti * 0.0031;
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
function bkPiece(bk, sec, s, t) {
  const e = s + sec[0] + sec[1] + sec[2], T = bk[0], f = bk[1];
  if (t <= T) return f * (t - s) / Math.max(0.01, T - s);
  if (t <= e) return f + (1 - f) * (t - T) / Math.max(0.01, e - T);
  return 1 + Math.min(0.25, (t - e) / Math.max(1, e - s));
}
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
function qProgressCar(c, t) {
  if (!c.leg) return null;
  const dur = Math.max(1, c.e - c.s), over = Math.max(0, t - c.e), box = boxFrac(c.ti);
  const f = Sim.clamp((t - c.s) / dur, 0, 1);
  if (c.leg === 'out') return over ? 1 + Math.min(0.25, over / (dur / 1.22)) : (box - 1) + (2 - box) * f;   // rolls on into the flying lap at flying-lap speed
  if (c.leg === 'fly') return c.sec ? piece(c.sec, c.s, t) : f + Math.min(0.25, over / dur);
  return over ? box : f * box;
}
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

const WALL_CAR = ['id', 'ti', 'di', 'code', 'name', 'pos', 'grid', 'lap', 'st', 's', 'e', 'p', 'pit', 'po', 'pst', 'bk', 'dnfT', 'dnfF', 'dnfCause', 'drs', 'ot', 'otAvail', 'pen', 'tyre', 'wear', 'w0', 'age', 'stops', 'sec', 'lsec', 'bsec', 'last', 'best', 'used', 'wetUsed', 'pitlane', 'gap', 'int', 'active', 'elim', 'leg', 'runs', 'drop', 'del', 'qgap', 'q'];
const WALL_VIEW = ['ti', 'laps', 'lap', 't', 'speed', 'paused', 'countdown', 'over', 'lights', 'temp', 'sc', 'scCar', 'vsc', 'kind', 'minStops', 'w', 'forecast', 'fastest', 'bsec', 'night', 'flag', 'brk', 'seg', 'segName', 'keep', 'segStart', 'len', 'qbsec', 'wprof'];
const pickKeys = (o, keys) => { const out = {}; for (const k of keys) if (o[k] !== undefined) out[k] = o[k]; return out; };
const wallView = (v) => (v ? { ...pickKeys(v, WALL_VIEW), cars: (v.cars || []).map((c) => pickKeys(c, WALL_CAR)) } : null);
function wallPart(s) {
  const who = (t) => (t.owners || []).map((id) => (s.players.find((p) => p.id === id) || {}).name).filter(Boolean).join(' + ');
  return { phase: s.phase, round: s.round, season: s.season, code: s.code, ps: s.ps, is26: (s.settings || {}).regs === '2026', gp: (TRACKS[s.calendar[s.round]] || {}).gp || '', rounds: s.calendar.length,
    teams: s.teams.map((t) => ({ i: t.i, short: t.short, name: t.name, color: t.color, who: who(t), aero: t.aero, power: t.power, dr: t.drivers.map((d) => d.code) })),
    feed: (s.feed || []).filter((f) => f.to == null).slice(-24).map((f) => ({ id: f.id, txt: f.txt, k: f.k, lap: f.lap })),
    race: wallView(s.race), quali: wallView(s.quali),
    results: s.phase === 'results' && s.results ? { rows: (s.results.rows || []).slice(0, 22).map((x) => ({ code: x.code, pos: x.pos, dnf: !!x.dnf, pts: x.pts })) } : null };
}

const CF_RELAY = 'https://boxbox-relay.chetanpayyavula65.workers.dev';
const RELAY = { username: 'e58558462270b4e4059c1dca', credential: 'dqRje2IYRlQXwIsl' };   // Metered TURN (team relay), 500 MB free
const ICE = [
  { urls: ['stun:stun.l.google.com:19302', 'stun:stun.relay.metered.ca:80'] },
  { urls: 'turn:global.relay.metered.ca:80', ...RELAY },
  { urls: 'turn:global.relay.metered.ca:80?transport=tcp', ...RELAY },
  { urls: 'turn:global.relay.metered.ca:443', ...RELAY },
  { urls: 'turns:global.relay.metered.ca:443?transport=tcp', ...RELAY },
];
/* runs in a worker: plays the rest of the race hundreds of times for each option */
const SIM_SRC = (base, v) => `self.window=self;importScripts('${base}tracks.js?v=${v}','${base}sim.js?v=${v}');
const G0=()=>{let u=0,w=0;while(!u)u=Math.random();while(!w)w=Math.random();return Math.sqrt(-2*Math.log(u))*Math.cos(6.283*w)};
const wl=[];for(let i=0;i<=140;i++)wl[i]=Sim.wearLoss(i/100);const WL=(x)=>wl[Math.max(0,Math.min(140,(x*100)|0))];
onmessage=(e)=>{const q=e.data;try{postMessage({id:q.id,out:q.options.map((o)=>one(q,o)),base:q})}catch(err){postMessage({id:q.id,err:String(err)})}};
function bestTyre(q,left,used,second){let b='M',bt=1e9;for(const c of 'SMH'){if(second&&used.length&&used.every((x)=>x===c))continue;const r=q.rate[c];let t=0,w=0;for(let a=0;a<left;a++){t+=q.pace[c]+WL(w)*q.deg+(w>.85?1.5:0);w+=r}if(t<bt){bt=t;b=c}}return b}
const memo={};const pickTyre=(q,left,used,second)=>{const k=q.key+'|'+left+'|'+(second?used.join(''):'');return memo[k]||(memo[k]=bestTyre(q,left,used,second))};
function one(q,opt){const N=q.N,n=q.cars.length,pos=new Array(n+2).fill(0),me=q.cars.findIndex((c)=>c.id===q.me);let sum=0,time=0,done=0;
for(let r=0;r<N;r++){const cs=q.cars.map((c,i)=>({i,x:c.x,w:c.w,ty:c.ty,k:c.k,stops:c.stops,used:c.used.slice(),cool:0,out:false,aim:.5+G0()*.07,plan:i===me&&opt?opt:null,form:G0()*.06,age:c.age}));
let sc=q.scNow?3:0;const first=Math.min(...cs.map((c)=>c.k))+1;
for(let L=first;L<=q.laps;L++){if(sc>0)sc--;else if(L<q.laps-1&&Math.random()<q.scP)sc=3;const left=q.laps-L;
const act=cs.filter((c)=>!c.out&&c.k<L).sort((a,b)=>a.x-b.x);let ahead=null;
for(const c of act){const C=q.cars[c.i];if(Math.random()<.0012){c.out=true;continue}
let t=C.pace+q.pace[c.ty]+WL(c.w)*q.deg+c.form+G0()*.17+(c.w>.9?1.2:0);if(c.cool===1){t+=q.warm[c.ty]}else if(c.cool===2)t-=q.peak[c.ty];if(c.cool)c.cool=c.cool===1?2:0;
if(sc)t=C.pace*1.35;
c.w+=q.rate[c.ty]*C.wr*(sc?.5:1);c.age++;const must=q.minStops>0&&(c.stops<q.minStops||new Set(c.used).size<2);
let box=null;
if(c.plan&&!c.plan.done){if(c.plan.lap!=null&&L>=c.plan.lap){box=c.plan.ty||pickTyre(q,left,c.used,must);c.plan={...c.plan,done:true}}else if(c.plan.lap==null&&c.w>.98&&left>2)box=pickTyre(q,left,c.used,must)}
else if(left>0){const end=c.w+q.rate[c.ty]*C.wr*left;if(must&&left<=1)box=pickTyre(q,Math.max(1,left),c.used,true);else if(sc&&left>3&&(must?c.w>.2:end>.8&&c.w>.35)&&Math.random()<.75)box=pickTyre(q,left,c.used,must);else if(must?c.w>c.aim||(left<=3):(end>.86&&c.w>c.aim+.08&&left>4))box=pickTyre(q,left,c.used,must)}
if(box&&left>0){t+=q.loss*(sc?.55:1)+Math.max(-.4,G0()*.35)+(Math.random()<.04?3:0);c.ty=box;c.used.push(box);c.w=0;c.age=0;c.stops++;c.cool=1;c.boxed=L}else c.boxed=0;
let nx=c.x+t;
if(ahead&&!ahead.boxed&&!box){const lim=ahead.x;if(nx<lim+.15){const m=lim-nx;const p=sc?0:Math.max(.04,Math.min(.88,.36+.5*m-q.ot*.4));if(m>-.05&&Math.random()<p){}else nx=lim+.25+Math.random()*.4}}
c.x=nx;c.k=L;if(!ahead||c.x>ahead.x||ahead.boxed)ahead=c}
if(sc===3){const o=act.filter((c)=>!c.out).sort((a,b)=>a.x-b.x);let p=null;for(const c of o){if(p!=null)c.x=Math.min(c.x,p+.5+Math.random()*.3);p=c.x}}}
const fin=cs.filter((c)=>!c.out).sort((a,b)=>{const fa=q.cars[a.i],fb=q.cars[b.i];return (a.x+fa.pen)-(b.x+fb.pen)});const m=fin.findIndex((c)=>c.i===me);
if(m<0){pos[n+1]++;continue}pos[m+1]++;sum+=m+1;done++;time+=cs[me].x}
const P=(a,b)=>{let s=0;for(let i=a;i<=b;i++)s+=pos[i]||0;return s/N};return {win:P(1,1),pod:P(1,3),pts:P(1,10),avg:done?sum/done:n,pos:pos.slice(1,n+1).map((x)=>x/N),time:done?time/done:null}}`;
/* ================= Box Box Pit Wall ================= */
const $ = (q, el = document) => el.querySelector(q), $$ = (q, el = document) => [...el.querySelectorAll(q)];
const esc = (x) => String(x ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const med = (a) => { const b = a.slice().sort((x, y) => x - y); return b.length ? b[b.length >> 1] : null; };
const hash = (n) => { let x = Math.imul(n ^ 0x9e3779b9, 0x85ebca6b); x ^= x >>> 13; x = Math.imul(x, 0xc2b2ae35); x ^= x >>> 16; return (x >>> 0) / 4294967296; };
const fmtLap = (x) => (x == null || !isFinite(x) ? '–' : `${Math.floor(x / 60)}:${(x % 60).toFixed(3).padStart(6, '0')}`);
const store = { get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }, set(k, v) { try { localStorage.setItem(k, v); } catch (e) { /* private window */ } } };
const TY = { S: '#ff3b3b', M: '#ffd21f', H: '#f2f4f7', I: '#35c46a', W: '#3a8dff' };
const MINI = 24;

const A = { S: null, recv: 0, tab: 'wall', focus: null, vs: null, team: store.get('wall.team'), hist: {}, key: '', miniBest: null, sims: {}, demo: null, room: null, conn: null, peer: null, status: 'idle', radio: [] };

/* ---------- connection ---------- */
let iceReady = Promise.resolve();
if (/github\.io$/.test(location.hostname)) {
  const ctl = new AbortController(); setTimeout(() => ctl.abort(), 4000);
  iceReady = fetch(CF_RELAY, { signal: ctl.signal }).then((r) => r.json()).then((j) => { const l = [].concat(j.iceServers || []).filter((x) => x && x.urls); if (l.length) ICE.splice(1, 0, ...l); }).catch(() => {});
}
const params = new URLSearchParams(location.search);
function peerOpts() {
  const o = { debug: 0, config: { iceServers: ICE } };
  if (params.get('peerhost')) Object.assign(o, { host: params.get('peerhost'), port: +(params.get('peerport') || 9000), path: '/', secure: false });
  return o;
}
function setStatus(st, msg) { A.status = st; A.msg = msg || ''; paintGate(); }
let retry = null;
async function connect(code) {
  code = String(code || '').toUpperCase().replace(/[^A-Z]/g, '');
  if (code.length !== 4) return setStatus('idle', 'Room codes have 4 letters.');
  if (typeof Peer === 'undefined') return setStatus('idle', 'Could not load the online library. Check your connection and refresh.');
  stopAll(); A.room = code; setStatus('busy', `Opening the pit wall for ${code}…`);
  await iceReady;
  if (A.room !== code) return;
  const peer = new Peer(peerOpts()); A.peer = peer;
  const again = (why, ms = 4000) => { if (A.room !== code || A.peer !== peer) return; clearTimeout(retry); setStatus(A.S ? 'lost' : 'busy', why); retry = setTimeout(() => { if (A.room === code) connect2(code); }, ms); };
  let tries = 0;
  const open = () => {
    const c = peer.connect('boxbox-mgr-26-' + code, { reliable: true, label: 'wall', metadata: { wall: 1 } }); A.conn = c;
    let got = false; tries++;
    const timer = setTimeout(() => {                                       // no data: the link stalled (try again), or the host is on an older version
      if (A.conn !== c || A.peer !== peer || got) return;
      if (tries >= 3) setStatus(A.S ? 'lost' : 'busy', `Still trying ${code}. If it stays like this, the host needs to refresh Box Box once to get the pit wall update.`);
      A.conn = null; try { c.close(); } catch (e) { /* ignore */ } open();
    }, tries < 3 ? 6000 : 10000);
    c.on('data', (m) => {
      if (A.conn !== c || !m) return;
      if (m.t === 'denied') { clearTimeout(timer); A.room = null; return setStatus('idle', m.why); }
      if (m.t !== 'wall') return;
      clearTimeout(timer); got = true; tries = 0;
      const first = !A.S; take(unpack(JSON.parse(m.j)));
      if (first || A.status !== 'live') { setStatus('live'); history.replaceState(null, '', `${location.pathname}?room=${code}`); store.set('wall.room', code); }
    });
    c.on('close', () => { clearTimeout(timer); if (A.conn === c) again('The host dropped out. Trying again…'); });
    c.on('error', () => { if (A.conn === c) again('Connection problem. Trying again…'); });
  };
  peer.on('open', open);
  peer.on('error', (e) => {
    if (A.peer !== peer) return;
    if (e.type === 'peer-unavailable') { if (A.S) return again(`Room ${code} is closed. Waiting for the host…`, 6000); A.room = null; return setStatus('idle', `No room called ${code}. Check the code with your host.`); }
    again(`Connection problem (${e.type}). Trying again…`);
  });
}
const connect2 = (code) => { const keep = A.S; connect(code); A.S = keep; setStatus('lost'); };   // keep the last picture on screen while it reconnects
function stopAll() {
  clearTimeout(retry); if (A.demo) { clearInterval(A.demo.timer); A.demo = null; }
  const p = A.peer; A.peer = null; A.conn = null; if (p) { try { p.destroy(); } catch (e) { /* ignore */ } }
  A.S = null; Cache.sid = null; Cache.m = {};
}
const Cache = { sid: null, m: {} };
function unpack(o) {
  if (Cache.sid !== o.sid) { Cache.sid = o.sid; Cache.m = {}; }
  for (const k of ['race', 'quali']) {
    const v = o[k]; if (!v || !v.co) continue;
    const m = v.cfull || !Cache.m[k] ? (Cache.m[k] = new Map()) : Cache.m[k];
    for (const c of v.cd || []) m.set(c.id, c);
    v.cars = v.co.map((id) => m.get(id)).filter(Boolean); delete v.cd; delete v.co; delete v.cfull;
  }
  return o;
}

/* ---------- demo: a computer-only race run right here ---------- */
function startDemo() {
  stopAll(); A.room = null;
  const G = Sim.newGame('DEMO'); G.settings.dist = 45; Sim.startSeason(G);
  const i = Math.floor(Math.random() * G.calendar.length); G.round = i;
  Sim.newRace(G, 'gp'); G.race.speed = 40; let n = 0;
  while (G.phase === 'quali' && n++ < 3e5) Sim.advance(G, 0.5);
  Sim.startRace(G); G.race.countdown = 0; G.race.lights = 0; G.race.speed = 1;
  let last = performance.now();
  const push = () => {
    const calendar = G.calendar;
    take(JSON.parse(JSON.stringify(wallPart({ phase: G.phase, round: G.round, season: G.season || 1, code: 'DEMO', ps: 1, settings: G.settings, calendar, players: [], teams: G.teams, feed: G.feed, race: G.race && G.phase === 'race' ? Sim.raceView(G) : null, quali: null, results: G.results }))));
  };
  A.demo = { G, timer: setInterval(() => {
    const now = performance.now(), dt = Math.min(1.5, (now - last) / 1000); last = now;
    if (G.phase !== 'race') return;
    Sim.advance(G, dt * 1);
    if (G.race.over) { Sim.finishRace(G); }
    if (now - (A.demo.sent || 0) > 300) { A.demo.sent = now; push(); }
  }, 60) };
  A.radioAll = true; push(); setStatus('live');
}

/* ---------- state coming in ---------- */
function take(o) {
  if (A.S && o.ps && A.S.ps && o.ps < A.S.ps && A.S.code === o.code) return;
  const key = `${o.code}-${o.season}-${o.round}-${o.race ? o.race.kind : 'q'}-${o.quali ? 'q' + o.quali.seg : 'r'}`;
  if (key !== A.key) { A.key = key; A.hist = {}; A.miniBest = Array(MINI).fill(Infinity); A.trapBest = 0; A.sims = {}; if (!A.S || A.S.round !== o.round || A.S.code !== o.code) A.radio = []; }
  A.S = o; A.recv = performance.now();
  const seen = new Set(A.radio.map((f) => f.id));
  for (const f of o.feed || []) if (!seen.has(f.id)) A.radio.push(f);
  A.radio = A.radio.slice(-120);
  const v = o.race || o.quali; if (v && v.cars) learn(v);
  if (A.focus == null || !(v && v.cars.some((c) => c.id === A.focus))) pickFocus(v);
}
function pickFocus(v) {
  if (!v || !v.cars.length) return;
  const mine = v.cars.filter((c) => A.S.teams[c.ti] && A.S.teams[c.ti].short === A.team);
  A.focus = (mine[0] || v.cars[0]).id;
}
const H = (id) => A.hist[id] || (A.hist[id] = { laps: {}, mb: Array(MINI).fill(Infinity), stops: [], wr: {}, trap: null, trapBest: 0 });
// remember every lap as it goes by: the game only sends the current one
function learn(v) {
  if (!A.S.race) return;
  for (const c of v.cars) {
    const h = H(c.id), L = c.lap + 1;
    if (c.st !== 'run' || v.lap === 0) continue;
    if (h.L !== L) {
      const prev = h.laps[h.L];
      if (prev && h.L === L - 1) { prev.done = true; if (c.last != null) prev.time = c.last; if (c.lsec) prev.sec = c.lsec; closeLap(c.id, h, prev, v); }
      h.L = L;
      h.laps[L] = { L, s: c.s, sec: c.sec, p: c.p, tyre: c.tyre, age: c.age, w0: c.w0, w1: c.wear, pit: c.pit, po: c.po, sc: v.sc || v.vsc };
      h.pace = c.p != null && !v.sc && !v.vsc && L > 1 ? c.p : null;
    } else Object.assign(h.laps[L], { s: c.s, sec: c.sec, p: c.p, w0: c.w0, w1: c.wear, tyre: c.tyre, pit: c.pit, pst: c.pst ?? h.laps[L].pst });
    if (v.sc || v.vsc) h.laps[L].sc = true;
    if (h.stopsN != null && c.stops > h.stopsN) { const pl = h.laps[L - 1]; h.stops.push({ L: L - 1, stat: pl && pl.pst, to: c.tyre }); }
    h.stopsN = c.stops;
  }
}
function closeLap(id, h, lap, v) {
  if (!lap.sec || lap.pit || lap.po || lap.L === 1 || lap.sc) return;
  const m = minis(id, lap.L, lap.sec, v.ti);
  m.forEach((x, k) => { if (x < h.mb[k]) h.mb[k] = x; if (x < A.miniBest[k]) A.miniBest[k] = x; });
}
// each sector is split into 8 mini sectors: the same split for everyone, plus a little of each driver's own lap
const miniCache = new Map();
function minis(id, L, sec, ti) {
  const key = `${A.key}|${id}|${L}|${sec.join()}`; let m = miniCache.get(key); if (m) return m;
  if (miniCache.size > 3000) miniCache.clear();
  m = [];
  for (let s = 0; s < 3; s++) {
    const w = Array.from({ length: 8 }, (_, k) => 1 + (hash(ti * 97 + s * 8 + k) - 0.5) * 0.5 + (hash(id * 131 + L * 1009 + s * 8 + k * 17 + 7) - 0.5) * 0.012), sum = w.reduce((a, b) => a + b, 0);
    for (const x of w) m.push(sec[s] * x / sum);
  }
  miniCache.set(key, m); return m;
}

/* ---------- race clock (same idea as the game: least-delayed update wins, never runs backwards) ---------- */
const Clock = { t: null, at: 0, key: '', win: [], recv: -1, rate: 0, off: null };
function viewT() {
  const v = A.S && (A.S.race || A.S.quali); if (!v) return 0;
  const now = performance.now(), frozen = v.paused || v.countdown > 0 || v.over || v.brk > 0 || v.lights > 0 || A.status === 'lost';
  const rate = Sim.SIM_RATE * Sim.speedOf(v.speed), dt = Math.min(0.25, (now - Clock.at) / 1000); Clock.at = now;
  if (frozen) { Clock.off = null; Clock.key = A.key; Clock.t = v.t; return v.t || 0; }
  if (Clock.recv !== A.recv || Clock.rate !== rate || Clock.key !== A.key) {
    if (Clock.off == null || Clock.rate !== rate || Clock.key !== A.key) Clock.win = [];
    Clock.win.push([A.recv, v.t - (A.recv / 1000) * rate]); while (Clock.win.length > 1 && A.recv - Clock.win[0][0] > 1500) Clock.win.shift();
    Clock.off = Math.max(...Clock.win.map((w) => w[1])); Clock.recv = A.recv; Clock.rate = rate;
  }
  const target = Math.min(Clock.off + (now / 1000) * rate, v.t + rate * 2.5);
  if (Clock.key !== A.key || !isFinite(Clock.t ?? NaN) || Math.abs(target - Clock.t) > 4 * rate) { Clock.key = A.key; Clock.t = target; return target; }
  Clock.t += dt * rate * (1 + clamp((target - Clock.t) / Math.max(0.05, rate * 0.5), -0.35, 0.35));
  return Clock.t;
}

/* ---------- speed model: the game times laps, it has no speed gun, so speeds are worked out from the circuit and the car ---------- */
const lapModel = {};
function circuit(ti) {
  if (lapModel[ti]) return lapModel[ti];
  const T = TRACKS[ti], P = trackPath(ti), n = P.n, km = T.km || 5, ds = km * 1000 / n;
  const sm = P.turn.map((_, i) => { let a = 0; for (let k = -2; k <= 2; k++) a += Math.abs(P.turn[(i + k + n) % n]); return a / 5; });
  const curv = sm.map((d) => d / (6 * ds));
  const zone = drsZones(ti), inZone = Array.from({ length: n }, (_, i) => zone.some(([a, b]) => (i / n >= a && i / n <= b) || (b > 1 && i / n <= b - 1)));
  return (lapModel[ti] = { n, ds, curv, inZone, km });
}
const traceCache = new Map();
function trace(ti, aero, power, wear, w, boost) {
  const key = [ti, aero.toFixed(1), power.toFixed(1), wear.toFixed(1), (w || 0).toFixed(1), boost ? 1 : 0].join(); let r = traceCache.get(key); if (r) return r;
  if (traceCache.size > 400) traceCache.clear();
  const C = circuit(ti), n = C.n, v = new Float64Array(n), grip = (1 + (aero - 92) * 0.006) * (1 - 0.1 * Math.max(0, wear - 0.35)) * (w > 0.15 ? 1 - 0.3 * Math.min(1, w) : 1), pk = 1 + (power - 95) * 0.006;
  const drag = (i) => (boost && C.inZone[i] ? 0.00078 : 0.00098) * (1 + (aero - 92) * 0.002);
  for (let i = 0; i < n; i++) { const k = C.curv[i], a0 = 17 * grip, kv = 0.0058 * grip; v[i] = k <= kv * 1.02 ? 98 : Math.min(98, Math.sqrt(a0 / (k - kv))); v[i] = Math.max(16, v[i]); }
  for (let pass = 0; pass < 2; pass++) {
    for (let i = 0; i < n * 2; i++) { const a = i % n, b = (i + 1) % n, acc = Math.min(12, 880 * pk / Math.max(12, v[a])) - drag(a) * v[a] * v[a]; const nv = Math.sqrt(Math.max(100, v[a] * v[a] + 2 * acc * C.ds)); if (nv < v[b]) v[b] = nv; }
    for (let i = n * 2; i > 0; i--) { const a = i % n, b = (i - 1 + n) % n, brk = (22 + 0.0042 * v[a] * v[a] * 1.4) * grip, nv = Math.sqrt(v[a] * v[a] + 2 * brk * C.ds); if (nv < v[b]) v[b] = nv; }
  }
  const kmh = Array.from(v, (x) => x * 3.6), top = Math.max(...kmh), at = kmh.indexOf(top);
  const time = kmh.map((x) => C.ds / (x / 3.6));
  r = { kmh, top, at: at / n, time, lap: time.reduce((a, b) => a + b, 0) };
  traceCache.set(key, r); return r;
}
const engPower = (tm) => tm.power;
const carTrace = (c, v) => { const tm = A.S.teams[c.ti]; return trace(v.ti, tm.aero, engPower(tm), c.wear || 0, v.w, !!c.drs || !!c.ot); };
function trapOf(c, v, fr) {
  const h = H(c.id), tr = carTrace(c, v), L = c.lap + 1;
  if (v.sc || v.vsc || (c.pit && fr >= PIT_IN)) return h.trap;
  if (fr >= tr.at + 0.004 && h.trapL !== L) { h.trapL = L; h.trap = tr.top + (hash(c.id * 77 + L * 311 + 5) - 0.5) * 5; h.trapBest = Math.max(h.trapBest, h.trap); A.trapBest = Math.max(A.trapBest || 0, h.trap); }
  return h.trap;
}

/* ---------- what the wall works out for every car, 5 times a second ---------- */
const wearAt = (c, t) => (c.w0 == null || c.st !== 'run' ? c.wear || 0 : c.w0 + ((c.wear || 0) - c.w0) * clamp(lapFrac(c, t), 0, 1));
const pitLossOf = (v) => (TRACKS[v.ti].pitLoss || 20) + 2.4;
function normalPace(c) {                                                // a clean lap, right now
  const h = A.hist[c.id]; const l = h ? Object.values(h.laps).filter((x) => x.p && !x.sc && x.L > 1).slice(-3).map((x) => x.p) : [];
  return med(l) || c.p || c.last || (TRACKS[A.S.race.ti].base + 3);
}
function frame() {
  const v = A.S && A.S.race; if (!v || !v.lap) return null;
  const t = viewT(), run = v.cars.filter((c) => c.st === 'run' && !(c.dnfT != null && t >= c.dnfT)), pr = new Map(v.cars.map((c) => [c.id, vProgress(c, t)]));
  const live = run.slice().sort((a, b) => pr.get(b.id) - pr.get(a.id)), fin = v.cars.filter((c) => c.st === 'fin'), out = v.cars.filter((c) => !run.includes(c) && c.st !== 'fin');
  const order = [...fin, ...live, ...out];
  // a gap is how long ago the car ahead was at this point of the track: the following car's own pace makes it seconds
  const gapTo = (c, a) => { const d = pr.get(a.id) - pr.get(c.id); const dur = c.e != null && !c.pit && c.e > c.s ? c.e - c.s : c.p || 90; return { laps: d, sec: d * dur }; };
  const rows = order.map((c, i) => {
    const running = live.includes(c), a = running && i > fin.length ? order[i - 1] : null, ld = live[0];
    const fr = running ? lapFrac(c, t) : 0, gl = running && ld !== c ? gapTo(c, ld) : null, ga = a ? gapTo(c, a) : null;
    return { c, i, pos: i + 1, running, fr, pr: pr.get(c.id), gap: gl, int: ga, inPit: running && ((c.pit && fr >= PIT_IN) || (c.po && fr < PIT_OUT)), wear: wearAt(c, t) };
  });
  return { v, t, rows, live, pr, by: new Map(rows.map((r) => [r.c.id, r])) };
}
// where a car comes out if it boxes at the end of this lap
function rejoin(F, r, loss) {
  const dur = normalPace(r.c), p = r.pr - loss / dur, others = F.rows.filter((x) => x.running && x.c.id !== r.c.id);
  const ahead = others.filter((x) => x.pr > p).sort((a, b) => a.pr - b.pr)[0], behind = others.filter((x) => x.pr <= p).sort((a, b) => b.pr - a.pr)[0];
  return { p, pos: 1 + others.filter((x) => x.pr > p).length, ahead: ahead && { r: ahead, sec: (ahead.pr - p) * dur }, behind: behind && { r: behind, sec: (p - behind.pr) * dur } };
}
// wear per racing lap: laps behind a safety car don't count (tyres only wear half as much there)
function perLap(c) {
  const h = A.hist[c.id], v = A.S.race, now = (c.wear || 0) - (c.w0 ?? 0), l = h ? Object.values(h.laps).filter((x) => !x.sc && x.tyre === c.tyre && x.L > c.lap + 1 - Math.max(1, (c.age || 0) + 1) && x.w1 > (x.w0 ?? 0)).slice(-3).map((x) => x.w1 - (x.w0 ?? 0)) : [];
  const slow = v && (v.sc || v.vsc), exp = v && Sim.TYRES[c.tyre] ? Sim.tyreRate(TRACKS[v.ti], c.tyre) * wearScale(v) : 0.05;
  return Math.max(0.006, l.length ? med(l) : slow || !(now > 0) ? exp : now);
}
const wearScale = (v) => 26 / v.laps, degK = (v) => DEG_COST * wearScale(v);
const needsStop = (c, v) => v.minStops !== 0 && !c.wetUsed && (c.stops < (v.minStops ?? 1) || new Set((c.used || []).filter((x) => 'SMH'.includes(x))).size < 2);
function windowOf(r, v) {
  const pl = perLap(r.c), L = r.c.lap + 1, to50 = Math.max(0, (0.5 - r.wear) / pl), to70 = Math.max(0, (0.7 - r.wear) / pl), a = L + Math.floor(to50), b = L + Math.ceil(to70), must = needsStop(r.c, v);
  return { pl, from: a, to: Math.min(b, v.laps - 1), must, reaches: r.wear + pl * (v.laps - r.c.lap) < 0.7, end: r.wear + pl * (v.laps - r.c.lap), open: to50 < 1 && L < v.laps };
}
// undercut: box a lap earlier, gain fresh-tyre pace on the out-lap, minus the warm-up; overcut is staying out instead
function cut(me, them, gap, v) {                                          // gap: seconds `them` is ahead of `me`
  const T = TRACKS[v.ti], fresh = 'M', wl = (w) => Sim.wearLoss(clamp(w, 0, 1.2)) * degK(v);
  const old = Sim.TYRES[them.c.tyre] ? Sim.TYRES[them.c.tyre].pace + wl(them.wear + perLap(them.c)) : 0, nw = Sim.TYRES[fresh].pace;
  const gain = 2 * (old - nw) + 0.2 - 0.45 + (T.ot > 0.5 ? 0.2 : 0);      // two laps on fresh rubber against two on old
  const p = 1 / (1 + Math.exp(-(gain - gap) * 2.2));
  return { gain, p: clamp(p, 0.02, 0.97) };
}
/* ---------- simulations ---------- */
let worker = null, wjob = 0; const jobs = {};
function getWorker() {
  if (worker) return worker;
  const base = new URL('../boxbox/', location.href).href;
  worker = new Worker(URL.createObjectURL(new Blob([SIM_SRC(base, window.BOXBOX_V || '')], { type: 'text/javascript' })));
  worker.onmessage = (e) => { const j = jobs[e.data.id]; delete jobs[e.data.id]; if (j) j(e.data); };
  worker.onerror = () => { A.simErr = true; };
  return worker;
}
function simInput(F, r, scNow) {
  const v = F.v, T = TRACKS[v.ti], ws = wearScale(v), pace = {}, rate = {};
  for (const c of 'SMH') { pace[c] = Sim.TYRES[c].pace; rate[c] = Sim.tyreRate(T, c) * ws; }
  const topMix = Math.max(...A.S.teams.map((t) => (1 - T.pw) * t.aero + T.pw * t.power));
  const under = (x) => {                                                  // clean-air pace with the tyres taken out
    const h = A.hist[x.c.id], tm = A.S.teams[x.c.ti], prior = T.base + 1.6 + (topMix - ((1 - T.pw) * tm.aero + T.pw * tm.power)) * 0.11;
    const l = h ? Object.values(h.laps).filter((q) => q.p && !q.sc && q.L > 1 && 'SMH'.includes(q.tyre)).slice(-6).map((q) => q.p - pace[q.tyre] - Sim.wearLoss(q.w1 || 0) * degK(v) - Math.max(0, v.laps - q.L) * 1.5 * 0.035) : [];
    const m = med(l); return m == null ? prior : (m * l.length + prior * 1.5) / (l.length + 1.5);
  };
  const cars = F.rows.filter((x) => x.running).map((x) => {
    const c = x.c, dur = normalPace(c), ty = 'SMH'.includes(c.tyre) ? c.tyre : 'M', used = (c.used || []).filter((q) => 'SMH'.includes(q));
    return { id: c.id, x: F.t + Math.max(0, 1 - x.fr) * dur + (x.inPit && x.fr >= PIT_IN ? pitLossOf(v) * 0.6 : 0), k: c.lap + 1, w: c.wear || 0, wr: clamp(perLap(c) / (rate[ty] || 0.06), 0.6, 1.35), ty, stops: c.stops, used: used.length ? used : [ty], pace: under(x), pen: c.pen || 0, age: c.age };
  });
  return { me: r.c.id, laps: v.laps, cars, pace, rate, warm: { S: 0.2, M: 0.45, H: 0.8 }, peak: { S: 0.25, M: 0.2, H: 0.1 }, deg: degK(v), minStops: v.minStops ?? 1, loss: pitLossOf(v), ot: T.ot, scP: 0.7 * (T.sc || 0.5) / v.laps, scNow: !!scNow, key: `${A.key}|${ws}` };
}
function optionsFor(F, r) {
  const v = F.v, L = r.c.lap + 1 + (r.fr >= PIT_IN ? 1 : 0), left = v.laps - L, o = [], must = needsStop(r.c, v), slick = [...new Set((r.c.used || []).filter((x) => 'SMH'.includes(x)))];
  const legal = (ty) => !must || slick.length > 1 || !slick.includes(ty) || (r.c.stops + 1 < (v.minStops ?? 1));
  if (left > 0) for (const ty of ['S', 'M', 'H']) if (legal(ty)) o.push({ label: 'BOX NOW', ty, lap: L });
  for (const d of [3, 6, 10]) if (left - d >= 2) o.push({ label: `BOX LAP ${L + d}`, ty: null, lap: L + d });
  if (!must) o.push({ label: 'STAY OUT TO THE END', ty: null, lap: null });
  return o;
}
function runSims(F, r) {
  if (!r || !r.running || F.v.laps - r.c.lap < 2) return;
  const id = r.c.id, s = A.sims[id] || (A.sims[id] = {}), stamp = `${r.c.lap}|${r.c.stops}|${F.v.sc ? 1 : 0}${F.v.vsc ? 1 : 0}`;
  if (s.busy || (s.stamp === stamp && performance.now() - s.at < 20000)) return;
  if (F.v.w > 0.15 || !'SMH'.includes(r.c.tyre)) { s.wet = true; return; }
  s.wet = false; s.busy = true; s.stamp = stamp; const opts = optionsFor(F, r), N = 260;
  const n1 = ++wjob; jobs[n1] = (d) => {
    if (d.err) { s.busy = false; s.err = d.err; s.at = performance.now(); return; }
    s.opts = opts.map((o, i) => ({ ...o, ...d.out[i] })).sort((a, b) => a.avg - b.avg); s.lap = r.c.lap + 1;
    const now = opts.filter((o) => o.label === 'BOX NOW'), next = opts.find((o) => o.lap && o.label !== 'BOX NOW') || opts.find((o) => o.lap == null), so = [...now, ...(next ? [next] : [])];
    const n2 = ++wjob; jobs[n2] = (e) => { s.busy = false; s.at = performance.now(); if (!e.err && next) { const x = so.map((o, i) => ({ ...o, ...e.out[i] })), box = x.filter((o) => o.label === 'BOX NOW').sort((a, b) => a.avg - b.avg)[0], stay = x[x.length - 1]; s.scPlan = box ? { box, stay } : null; } };
    getWorker().postMessage({ ...simInput(F, r, true), id: n2, N: 200, options: so });
  };
  getWorker().postMessage({ ...simInput(F, r, F.v.sc), id: n1, N, options: opts });
}

/* ---------- drawing helpers ---------- */
const tyre = (c, age) => `<span class="ty" style="--t:${TY[c] || '#888'}">${c || '–'}</span>${age != null ? `<small>${age}L</small>` : ''}`;
const pct = (x) => (x >= 0.995 ? '99%' : x > 0 && x < 0.01 ? '<1%' : `${Math.round(x * 100)}%`);
const teamOf = (c) => A.S.teams[c.ti] || { short: '?', color: '#888' };
const mineCar = (c) => A.team && teamOf(c).short === A.team;
const setHTML = (el, h) => { if (el && el.__h !== h) { el.__h = h; el.innerHTML = h; } };
const secs = (x, d = 1) => `${x >= 0 ? '+' : '−'}${Math.abs(x).toFixed(d)}`;
const gapTxt = (g) => (!g ? '' : g.laps >= 1 ? `+${Math.floor(g.laps)} LAP${g.laps >= 2 ? 'S' : ''}` : `+${g.sec.toFixed(3)}`);
function fit(cv) { const r = cv.getBoundingClientRect(), d = Math.min(2, devicePixelRatio || 1), w = Math.round(r.width * d), h = Math.round(r.height * d); if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; } const g = cv.getContext('2d'); g.setTransform(d, 0, 0, d, 0, 0); g.clearRect(0, 0, r.width, r.height); return [g, r.width, r.height]; }
const shown = (el) => el && el.offsetParent !== null;

/* ---------- 1. timing ---------- */
function timingHTML(F) {
  const v = F.v, t = F.t, fast = v.fastest && v.fastest.t != null && isFinite(v.fastest.t) ? v.fastest.t : Math.min(...v.cars.map((c) => c.best ?? Infinity));
  const head = '<tr><th>P</th><th>DRIVER</th><th></th><th>GAP</th><th>INT</th><th>LAST</th><th>BEST</th><th>S1</th><th>S2</th><th>S3</th><th class="l">MINI SECTORS</th><th>TRAP</th><th>TYRE</th><th>LIFE</th><th>STOPS</th><th>LAST STOP</th></tr>';
  const body = F.rows.map((r) => {
    const c = r.c, h = H(c.id), tm = teamOf(c), cls = [c.id === A.focus ? 'foc' : '', mineCar(c) ? 'mine' : '', r.running ? '' : 'off'].join(' ');
    if (!r.running && c.st !== 'fin') return `<tr class="${cls}" data-car="${c.id}"><td>–</td><td class="drv" style="--c:${tm.color}">${esc(c.code)}</td><td colspan="14" class="l dim">OUT${c.dnfCause ? ` · ${esc(c.dnfCause)}` : ''} · LAP ${c.lap + 1}</td></tr>`;
    const lapNow = h.laps[c.lap + 1], sec = c.sec, el = t - c.s; let acc = 0;
    const S = [0, 1, 2].map((k) => {
      const x = sec ? sec[k] : null; acc += x || 0; const done = r.running && x != null && el >= acc && !(k === 2);
      const val = done ? x : (c.lsec || [])[k]; if (val == null) return '<td class="dim">–</td>';
      const pit = done ? false : k === 2 && lapNow && c.po, b = (v.bsec || [])[k], q = pit ? '' : b != null && val <= b + 1e-3 ? 'pu' : (c.bsec || [])[k] != null && val <= c.bsec[k] + 1e-3 ? 'gr' : 'ye';
      return `<td class="${q} ${done ? '' : 'old'}">${val > 99 ? val.toFixed(1) : val.toFixed(3)}</td>`;
    }).join('');
    const ms = sec ? minis(c.id, c.lap + 1, sec, v.ti) : null, pl = h.laps[c.lap], pm = pl && pl.sec ? minis(c.id, c.lap, pl.sec, v.ti) : null; let a2 = 0, bars = '';
    const slow = v.sc || v.vsc;
    for (let k = 0; k < MINI; k++) {
      const x = ms ? ms[k] : null; a2 += x || 0; const done = r.running && x != null && el >= a2, val = done ? x : pm ? pm[k] : null, bad = slow || (done ? c.lap === 0 || c.po : !pl || pl.sc || pl.pit || pl.po || pl.L === 1);
      const inLane = done && c.pit && (k + 1) / MINI > PIT_IN;
      const q = val == null ? '' : inLane ? 'pt' : bad ? 'nt' : val <= A.miniBest[k] + 1e-4 ? 'pu' : val <= h.mb[k] + 1e-4 ? 'gr' : 'ye';
      bars += `<i class="${q}${done ? '' : ' old'}${k % 8 === 7 ? ' e' : ''}"></i>`;
    }
    const trap = trapOf(c, v, r.fr), st = h.stops[h.stops.length - 1], life = Math.round((1 - r.wear) * 100), near = !slow && r.int && r.int.laps < 1 && r.int.sec < 1 && !r.inPit;
    const tag = c.st === 'fin' ? '<b class="tag fin">FIN</b>' : r.inPit ? '<b class="tag pit">PIT</b>' : c.ot || (A.S.is26 && c.otAvail) ? '<b class="tag ot">OT</b>' : c.drs ? '<b class="tag ot">DRS</b>' : near ? '<b class="tag rng">&lt;1s</b>' : c.pen ? `<b class="tag pen">+${c.pen}s</b>` : '';
    return `<tr class="${cls}" data-car="${c.id}"><td class="p">${r.pos}</td><td class="drv" style="--c:${tm.color}">${esc(c.code)}</td><td class="l tg">${tag}</td><td>${r.i === 0 ? '<b>LEADER</b>' : gapTxt(r.gap)}</td><td class="${near ? 'gr' : ''}">${gapTxt(r.int)}</td>
      <td class="${c.last != null && c.last <= fast + 1e-3 ? 'pu' : c.last != null && c.last <= (c.best ?? 0) + 1e-3 ? 'gr' : ''}">${fmtLap(c.last)}</td><td class="${c.best != null && c.best <= fast + 1e-3 ? 'pu' : 'dim'}">${fmtLap(c.best)}</td>${S}
      <td class="l"><span class="mini">${bars}</span></td><td class="${trap && trap >= (A.trapBest || 0) - 0.05 ? 'pu' : ''}">${trap ? Math.round(trap) : '–'}</td><td>${tyre(c.tyre, c.age)}</td><td class="${life < 40 ? 'rd' : life < 55 ? 'ye' : ''}">${life}%</td><td>${c.stops}</td><td>${st ? `${st.stat ? st.stat.toFixed(2) + 's' : '–'} <small>L${st.L}</small>` : '–'}</td></tr>`;
  }).join('');
  return `<table class="tt dr">${head}${body}</table>`;
}
function qualiHTML(v) {
  const t = viewT();
  return `<table class="tt dr"><tr><th>P</th><th>DRIVER</th><th>BEST</th><th>GAP</th><th>S1</th><th>S2</th><th>S3</th><th>LAST</th><th>TYRE</th><th>RUNS</th><th></th></tr>${v.cars.map((c) => {
    const tm = teamOf(c), fly = c.leg === 'fly' && c.sec; let acc = 0;
    const S = [0, 1, 2].map((k) => { const x = fly ? c.sec[k] : (c.lsec || [])[k]; acc += x || 0; if (x == null || (fly && t < c.s + acc)) return '<td class="dim">–</td>'; const b = (v.qbsec || [])[k]; return `<td class="${b != null && x <= b + 1e-3 ? 'pu' : (c.bsec || [])[k] != null && x <= c.bsec[k] + 1e-3 ? 'gr' : 'ye'} ${fly ? '' : 'old'}">${x.toFixed(3)}</td>`; }).join('');
    return `<tr class="${c.id === A.focus ? 'foc' : ''} ${mineCar(c) ? 'mine' : ''} ${c.active ? '' : 'off'}" data-car="${c.id}"><td class="p">${c.pos}</td><td class="drv" style="--c:${tm.color}">${esc(c.code)}</td><td>${fmtLap(c.best)}</td><td>${esc(c.gap || '')}</td>${S}<td class="dim">${fmtLap(c.last)}${c.del ? ' ✕' : ''}</td><td>${tyre(c.tyre)}</td><td>${c.runs ?? 0}</td><td class="l">${!c.active ? `<b class="tag">OUT Q${c.elim || ''}</b>` : c.leg === 'fly' ? '<b class="tag ot">FLYING LAP</b>' : c.leg === 'out' ? '<b class="tag rng">OUT LAP</b>' : c.leg === 'in' ? '<b class="tag">IN LAP</b>' : '<b class="tag">GARAGE</b>'}${c.drop && c.active ? ' <b class="tag pen">DROP ZONE</b>' : ''}</td></tr>`;
  }).join('')}</table>`;
}

/* ---------- 2. track position ---------- */
function drawRing(cv, F) {
  const [g, w, h] = fit(cv), cx = w / 2, cy = h / 2, R = Math.min(w, h) / 2 - 42; if (R < 40) return;
  const ang = (f) => f * 2 * Math.PI - Math.PI / 2, at = (f, r) => [cx + Math.cos(ang(f)) * r, cy + Math.sin(ang(f)) * r];
  g.lineWidth = 12; g.strokeStyle = '#20262e'; g.beginPath(); g.arc(cx, cy, R, 0, 7); g.stroke();
  const foc = F.by.get(A.focus), f1 = foc && foc.running ? foc : null, loss = pitLossOf(F.v) * (F.v.sc ? 0.55 : F.v.vsc ? 0.65 : 1);
  if (f1) { const rj = rejoin(F, f1, loss); g.strokeStyle = 'rgba(255,177,59,.28)'; g.beginPath(); g.arc(cx, cy, R, ang(rj.p), ang(f1.pr)); g.stroke(); }
  g.strokeStyle = '#fff'; g.lineWidth = 3; g.beginPath(); g.moveTo(...at(0, R - 11)); g.lineTo(...at(0, R + 11)); g.stroke();
  g.fillStyle = '#7c8794'; g.font = '700 10px "Barlow Condensed",sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
  g.fillText('LINE', ...at(0, R - 22));
  const cars = F.rows.filter((r) => r.running).map((r) => { const f = ((r.pr % 1) + 1) % 1; return { r, f, lf: f }; }).sort((a, b) => a.f - b.f), LR = R + 27, minF = 15 / (2 * Math.PI * LR), n = cars.length;
  for (let k = 0; k < 60 && n > 1; k++) { let hit = false; for (let i = 0; i < n; i++) { const p = cars[i], q = cars[(i + 1) % n], d = q.lf + (i === n - 1 ? 1 : 0) - p.lf; if (d < minF) { const s = (minF - d) / 2; p.lf -= s; q.lf += s; hit = true; } } if (!hit) break; }
  for (const { r, f, lf } of cars.slice().sort((a, b) => (a.r.c.id === A.focus) - (b.r.c.id === A.focus))) {
    const me = r.c.id === A.focus, col = teamOf(r.c).color, [x, y] = at(f, r.inPit ? R - 16 : R), [lx, ly] = at(lf, LR);
    g.strokeStyle = '#3a4653'; g.lineWidth = 1; g.beginPath(); g.moveTo(x, y); g.lineTo(...at(lf, R + 15)); g.stroke();
    g.fillStyle = col; g.beginPath(); g.arc(x, y, me ? 8 : 5.5, 0, 7); g.fill(); if (me || mineCar(r.c)) { g.strokeStyle = '#fff'; g.lineWidth = 2; g.stroke(); }
    g.fillStyle = me ? '#fff' : '#b8c2cc'; g.font = `${me ? 800 : 600} ${me ? 13 : 11.5}px "Barlow Condensed",sans-serif`; g.fillText(r.c.code, lx, ly);
  }
  if (f1) {
    const rj = rejoin(F, f1, loss), [x, y] = at(((rj.p % 1) + 1) % 1, R); g.setLineDash([3, 3]); g.strokeStyle = '#ffb13b'; g.lineWidth = 2.5; g.beginPath(); g.arc(x, y, 9, 0, 7); g.stroke(); g.setLineDash([]);
    g.fillStyle = '#7c8794'; g.font = '700 12px "Barlow Condensed",sans-serif'; g.fillText(`${f1.c.code} BOXES NOW`, cx, cy - 46);
    g.fillStyle = '#ffb13b'; g.font = '800 44px "Barlow Condensed",sans-serif'; g.fillText(`P${rj.pos}`, cx, cy - 12);
    g.fillStyle = '#e8edf2'; g.font = '600 13px "Barlow Condensed",sans-serif';
    g.fillText(rj.ahead ? `${rj.ahead.sec.toFixed(1)}s behind ${rj.ahead.r.c.code}` : 'clear road ahead', cx, cy + 20); g.fillText(rj.behind ? `${rj.behind.sec.toFixed(1)}s ahead of ${rj.behind.r.c.code}` : 'nobody behind', cx, cy + 38);
  }
}
function drawMap(cv, F) {
  const [g, w, h] = fit(cv), v = F.v, P = trackPath(v.ti), pad = 34, asp = P.aspect, W = w - pad * 2, HH = h - pad * 2, s = Math.min(W, HH * asp), sw = s, sh = s / asp, ox = (w - sw) / 2, oy = (h - sh) / 2; if (s < 40) return;
  const X = (p) => ox + p.x * sw, Y = (p) => oy + p.y * sh;
  const path = () => { g.beginPath(); P.pts.forEach((p, i) => (i ? g.lineTo(X(p), Y(p)) : g.moveTo(X(p), Y(p)))); g.closePath(); };
  g.lineJoin = 'round'; g.lineWidth = 11; g.strokeStyle = '#2a323c'; path(); g.stroke(); g.lineWidth = 7; g.strokeStyle = v.sc || v.vsc ? '#6b5a14' : '#10151b'; path(); g.stroke();
  const st = P.pts[0]; g.fillStyle = '#fff'; g.fillRect(X(st) - 2, Y(st) - 8, 4, 16);
  g.textAlign = 'center'; g.textBaseline = 'middle'; const foc = F.by.get(A.focus);
  const used = foc && foc.running ? [[X(pointAt(P, foc.pr)), Y(pointAt(P, foc.pr))]] : [];
  const dots = F.rows.filter((r) => r.running).sort((a, b) => (a.c.id === A.focus) - (b.c.id === A.focus));
  for (const r of dots) { const p = pointAt(P, r.pr), me = r.c.id === A.focus; g.fillStyle = teamOf(r.c).color; g.beginPath(); g.arc(X(p), Y(p), me ? 8 : 5.5, 0, 7); g.fill(); if (me || mineCar(r.c)) { g.lineWidth = 2; g.strokeStyle = '#fff'; g.stroke(); } g.fillStyle = me ? '#fff' : '#b8c2cc'; g.font = `${me ? 800 : 600} ${me ? 13 : 10.5}px "Barlow Condensed",sans-serif`; if (me || !used.some(([a, b]) => Math.abs(a - X(p)) < 24 && Math.abs(b - Y(p)) < 13)) { g.fillText(r.c.code, X(p), Y(p) - 14); used.push([X(p), Y(p)]); } }
  if (foc && foc.running) { const rj = rejoin(F, foc, pitLossOf(v)), p = pointAt(P, rj.p); g.setLineDash([3, 3]); g.lineWidth = 2.5; g.strokeStyle = '#ffb13b'; g.beginPath(); g.arc(X(p), Y(p), 9, 0, 7); g.stroke(); g.setLineDash([]); }
}
function trafficHTML(F, r) {
  if (!r || !r.running) return '<p class="hint">Pick a car that is still running.</p>';
  const v = F.v, dur = normalPace(r.c);
  const line = (name, loss) => { const j = rejoin(F, r, loss), near = F.rows.filter((x) => x.running && x.c.id !== r.c.id && Math.abs((((x.pr - j.p) % 1) + 1.5) % 1 - 0.5) * dur < 2.5); return `<tr><td class="l"><b>${name}</b></td><td>${loss.toFixed(1)}s</td><td class="am"><b>P${j.pos}</b> <small>${j.pos === r.pos ? 'same' : `loses ${j.pos - r.pos}`}</small></td><td>${j.ahead ? `${esc(j.ahead.r.c.code)} ${j.ahead.sec.toFixed(1)}s` : 'clear'}</td><td>${j.behind ? `${esc(j.behind.r.c.code)} ${j.behind.sec.toFixed(1)}s` : 'nobody'}</td><td class="${near.length ? 'rd' : 'gr'}">${near.length ? `TRAFFIC: ${near.slice(0, 3).map((x) => esc(x.c.code)).join(' ')}` : 'CLEAN AIR'}</td></tr>`; };
  const L = pitLossOf(v);
  return `<table class="tt sm"><tr><th class="l">IF ${esc(r.c.code)} BOXES NOW</th><th>COST</th><th>COMES OUT</th><th>CAR AHEAD</th><th>CAR BEHIND</th><th>TRAFFIC</th></tr>${line('Normal stop', L)}${line('Slow stop (+3s)', L + 3)}${line('Under VSC', L * 0.65)}${line('Under safety car', L * 0.55)}</table>`;
}

/* ---------- 3. strategy ---------- */
function windowHTML(F, r) {
  if (!r || !r.running) return '<p class="hint">This car is out of the race or has finished.</p>';
  const v = F.v, w = windowOf(r, v), L = r.c.lap + 1, n = v.laps, P = (x) => clamp((x - 0.5) / n * 100, 0, 100);
  const msg = !'SMH'.includes(r.c.tyre) ? 'ON WET TYRES: watch the track, not the wear' : w.must ? (w.from >= n - 2 ? `MUST STILL STOP: latest is lap ${n - 1}` : w.open ? 'OPEN NOW, and a stop is still needed' : `OPENS LAP ${w.from}, stop still needed`) : w.reaches ? 'NO STOP NEEDED: these tyres reach the flag' : w.open ? 'OPEN NOW: tyres past their best' : `OPENS LAP ${w.from}`;
  return `<div class="big ${w.open && !w.reaches ? 'am' : ''}">${msg}</div><div class="bar"><i class="done" style="width:${P(L)}%"></i>${w.from < n && !w.reaches || w.must ? `<i class="win" style="left:${P(Math.min(w.from, n - 2))}%;width:${Math.max(2, P(Math.max(w.to, w.from + 1)) - P(Math.min(w.from, n - 2)))}%"></i>` : ''}<b style="left:${P(L)}%">L${L}</b></div>
    <div class="kvs"><span>TYRE LIFE <b>${Math.round((1 - r.wear) * 100)}%</b></span><span>WEAR <b>${(w.pl * 100).toFixed(1)}% a lap</b></span><span>AT THE FLAG <b class="${w.end > 0.7 ? 'rd' : ''}">${Math.max(0, Math.round((1 - w.end) * 100))}%</b></span><span>STOP COSTS <b>${pitLossOf(v).toFixed(1)}s</b></span></div>`;
}
function threatHTML(F, r) {
  if (!r || !r.running) return '';
  const v = F.v, i = F.live.findIndex((c) => c.id === r.c.id), a = i > 0 ? F.by.get(F.live[i - 1].id) : null, b = i >= 0 && F.live[i + 1] ? F.by.get(F.live[i + 1].id) : null, rows = [];
  const word = (p) => (p > 0.65 ? ['HIGH', 'gr'] : p > 0.35 ? ['MAYBE', 'ye'] : ['LOW', 'dim']), wordT = (p) => (p > 0.65 ? ['HIGH', 'rd'] : p > 0.35 ? ['WATCH', 'ye'] : ['LOW', 'dim']);
  if (a && r.int && r.int.laps < 1) { const u = cut(r, a, r.int.sec, v), o = cut(a, r, 0.01, v), w1 = word(u.p), po = clamp(1 - o.p - 0.15 - r.int.sec * 0.1, 0.02, 0.9), w2 = word(po); rows.push(`<tr><td class="l">UNDERCUT ${esc(a.c.code)} <small>${tyre(a.c.tyre, a.c.age)}</small></td><td>${r.int.sec.toFixed(1)}s ahead</td><td>gain ${secs(u.gain)}s</td><td class="${w1[1]}"><b>${w1[0]} ${pct(u.p)}</b></td></tr><tr><td class="l">OVERCUT ${esc(a.c.code)} <small>stay out when he boxes</small></td><td></td><td></td><td class="${w2[1]}"><b>${w2[0]} ${pct(po)}</b></td></tr>`); }
  if (b && b.int && b.int.laps < 1) { const u = cut(b, r, b.int.sec, v), w = wordT(u.p); rows.push(`<tr><td class="l">${esc(b.c.code)} UNDERCUTS YOU <small>${tyre(b.c.tyre, b.c.age)}</small></td><td>${b.int.sec.toFixed(1)}s behind</td><td>gains ${secs(u.gain)}s</td><td class="${w[1]}"><b>${w[0]} ${pct(u.p)}</b></td></tr>`); }
  return rows.length ? `<table class="tt sm">${rows.join('')}</table>` : '<p class="hint">Nobody close enough to undercut or overcut.</p>';
}
function simsHTML(F, r) {
  const s = r && A.sims[r.c.id];
  if (!r || !r.running) return '';
  if (s && s.wet) return '<p class="hint">Wet track: the odds only work for dry races, so they\'re paused until it dries. Watch the crossover and the traffic panel instead.</p>';
  if (F.v.laps - r.c.lap < 2) return '<p class="hint">Last lap. Nothing left to plan.</p>';
  if (!s || !s.opts) return `<p class="hint">${s && s.err || A.simErr ? 'The simulator could not start in this browser.' : 'Running the rest of the race a few hundred times…'}</p>`;
  const best = s.opts[0].avg;
  return `<table class="tt sm sim"><tr><th class="l">OPTION</th><th>WIN</th><th>PODIUM</th><th>POINTS</th><th>USUALLY</th><th class="l">WHERE HE ENDS UP</th></tr>${s.opts.slice(0, 7).map((o) => `<tr class="${o.avg <= best + 0.12 ? 'best' : ''}"><td class="l"><b>${o.label}</b> ${o.ty ? tyre(o.ty) : ''}</td><td>${pct(o.win)}</td><td>${pct(o.pod)}</td><td>${pct(o.pts)}</td><td><b>P${Math.max(1, Math.round(o.avg))}</b> <small>${o.avg.toFixed(1)}</small></td><td class="l"><span class="dist">${o.pos.slice(0, 22).map((p, i) => `<i title="P${i + 1}: ${pct(p)}" style="height:${Math.max(4, Math.min(100, p * 220))}%" class="${i < 1 ? 'w' : i < 3 ? 'p' : i < 10 ? 't' : ''}"></i>`).join('')}</span></td></tr>`).join('')}</table><small class="hint">260 simulated races per option, from lap ${s.lap}. Bars run P1 to P22. Options within 0.1 of each other are a coin flip.</small>`;
}
function scHTML(F, r) {
  const s = r && A.sims[r.c.id]; if (!r || !r.running || !s || s.wet) return '<p class="hint">Needs a dry race and a running car.</p>'; if (!s.scPlan) return '<p class="hint">Working it out…</p>';
  const { box, stay } = s.scPlan, d = stay.avg - box.avg, yes = d > 0.15, flip = Math.abs(d) <= 0.15;
  return `<div class="big ${flip ? 'ye' : yes ? 'gr' : 'rd'}">${flip ? 'COIN FLIP' : yes ? `BOX for ${({ S: 'softs', M: 'mediums', H: 'hards' })[box.ty]}` : 'STAY OUT'}</div><div class="kvs"><span>BOX ${tyre(box.ty)} <b>P${box.avg.toFixed(1)}</b> · podium <b>${pct(box.pod)}</b></span><span>STAY OUT <b>P${stay.avg.toFixed(1)}</b> · podium <b>${pct(stay.pod)}</b></span></div><small class="hint">${F.v.sc ? 'The safety car is out right now: this is the live call.' : F.v.vsc ? 'Virtual safety car is on: a stop costs about 65% of normal.' : 'If a safety car came out this lap. A stop would cost about half as much.'}</small>`;
}
function wearSVG(F, r) {
  if (!r) return ''; const v = F.v, W = 640, Hh = 230, l = 34, b = 22, n = v.laps, X = (L) => l + (W - l - 8) * L / n, Y = (x) => 8 + (Hh - b - 8) * (1 - clamp(x, 0, 1)); let o = '';
  for (const y of [0, 0.25, 0.5, 0.75, 1]) o += `<line x1="${l}" x2="${W - 8}" y1="${Y(y)}" y2="${Y(y)}" stroke="#222a33"/><text x="${l - 5}" y="${Y(y) + 4}" text-anchor="end">${y * 100}</text>`;
  for (let L = 0; L <= n; L += n > 40 ? 10 : 5) o += `<text x="${X(L)}" y="${Hh - 6}" text-anchor="middle">L${L}</text>`;
  o += `<rect x="${l}" y="${Y(0.5)}" width="${W - l - 8}" height="${Y(0) - Y(0.5)}" fill="rgba(255,75,75,.07)"/><text x="${W - 12}" y="${Y(0.5) + 14}" text-anchor="end" style="fill:#ff7676">past here he loses real time</text>`;
  const i = F.live.findIndex((c) => c.id === r.c.id), who = [F.live[i - 1], F.live[i + 1], r.c].filter(Boolean);
  const ys = [];
  for (const c of who.slice().reverse()) {
    const h = H(c.id), me = c.id === r.c.id, x = F.by.get(c.id), col = me ? '#fff' : teamOf(c).color; let d = '', prev = null;
    for (const L of Object.values(h.laps).sort((p, q) => p.L - q.L)) { if (L.L > c.lap || L.w0 == null) continue; const a = 1 - L.w0, z = 1 - (L.w1 ?? L.w0); d += `${!d || (prev != null && a > prev + 0.1) ? 'M' : 'L'}${X(L.L - 1).toFixed(1)} ${Y(a).toFixed(1)}L${X(L.L).toFixed(1)} ${Y(z).toFixed(1)}`; prev = z; }
    if (x && x.running) { d += `${d && !(1 - x.wear > (prev ?? 1) + 0.1) ? 'L' : 'M'}${X(x.pr).toFixed(1)} ${Y(1 - x.wear).toFixed(1)}`; const pl = perLap(c), end = Math.min(n, x.pr + (1 - x.wear) / pl); o += `<path d="M${X(x.pr)} ${Y(1 - x.wear)}L${X(end)} ${Y(1 - x.wear - pl * (end - x.pr))}" stroke="${col}" stroke-width="${me ? 2.5 : 1.8}" stroke-dasharray="4 5" fill="none" opacity=".75"/><circle cx="${X(x.pr)}" cy="${Y(1 - x.wear)}" r="4" fill="${TY[c.tyre]}"/><text x="${X(x.pr) + 7}" y="${(() => { let y = Y(1 - x.wear) - 6; while (ys.some((q) => Math.abs(q - y) < 13)) y += 13; ys.push(y); return y; })()}" style="font-weight:800;fill:${col}">${esc(c.code)}</text>`; }
    o += `<path d="${d}" stroke="${col}" stroke-width="${me ? 3 : 2}" fill="none"/>`;
  }
  return `<svg viewBox="0 0 ${W} ${Hh}" role="img" aria-label="Tyre life by lap">${o}</svg><small class="hint">Tyre life left. Solid = so far (since this page opened), dashed = where it's heading.</small>`;
}
function skyHTML(v) { const f = v.forecast || {}; return `<span class="${v.w > 0.15 ? 'bl' : ''}">TRACK <b>${v.w > 0.15 ? `${Math.round(v.w * 100)}% WET` : 'DRY'}</b></span><span>RAIN <b>${f.pct ?? 0}%</b>${f.pct >= 20 && f.around ? ` <small>~L${f.around}</small>` : ''}</span>${v.temp != null ? `<span>TEMP <b>${v.temp}°C</b></span>` : ''}`; }

/* ---------- 4. rivals ---------- */
function estimatesHTML(F) {
  const v = F.v, T = TRACKS[v.ti], ws = wearScale(v), base = (c) => perLap(c) / Math.max(0.01, Sim.tyreRate(T, c.tyre) * ws), m = med(F.rows.filter((r) => r.running).map((r) => base(r.c))) || 1;
  return `<table class="tt sm dr"><tr><th>P</th><th>DRIVER</th><th>TYRE</th><th>LIFE</th><th>WEAR/LAP</th><th>TYRES DROP OFF</th><th>STILL TO STOP</th><th>FUEL (EST.)</th><th>ENGINE (GUESS)</th></tr>${F.rows.filter((r) => r.running).map((r) => {
    const c = r.c, w = windowOf(r, v), q = base(c) / m, slow = v.sc || v.vsc || c.lap < 2, g = slow ? ['–', 'dim'] : q > 1.075 ? ['PUSHING', 'rd'] : q < 0.925 ? ['SAVING', 'bl'] : ['NORMAL', ''], left = Math.max(0, v.laps - r.pr);
    return `<tr class="${c.id === A.focus ? 'foc' : ''} ${mineCar(c) ? 'mine' : ''}" data-car="${c.id}"><td class="p">${r.pos}</td><td class="drv" style="--c:${teamOf(c).color}">${esc(c.code)}</td><td>${tyre(c.tyre, c.age)}</td><td>${Math.round((1 - r.wear) * 100)}%</td><td>${(w.pl * 100).toFixed(1)}%</td><td class="${w.open ? 'am' : ''}">${w.open ? 'NOW' : w.from >= v.laps ? 'not before the flag' : `~L${w.from}`}</td><td class="${w.must ? 'am' : ''}">${w.must ? 'YES' : w.reaches ? 'no' : 'likely'}</td><td>~${(left * 1.45).toFixed(0)} kg</td><td class="${g[1]}">${g[0]}</td></tr>`;
  }).join('')}</table><small class="hint">Tyres are real. Fuel and engine modes are guesses from pace and tyre wear, because teams keep those private.</small>`;
}
function radioHTML() {
  const l = A.radio.filter((f) => (A.radioAll ? true : f.k === 'radio')).slice(-40).reverse();
  return l.length ? l.map((f) => `<div class="rl ${esc(f.k)}"><small>${esc(f.lap || '')}</small>${esc(f.txt)}</div>`).join('') : '<p class="hint">Quiet so far. Driver radio from every team shows up here.</p>';
}
function drawTrace(cv, F) {
  const [g, w, h] = fit(cv), v = F.v, a = F.by.get(A.focus), b = F.by.get(A.vs); if (!a || w < 80) return;
  const l = 38, top = 12, sh = h * 0.68 - top, dy = h * 0.74, dh = h - dy - 18, n = circuit(v.ti).n, km = circuit(v.ti).km, X = (i) => l + (w - l - 8) * i / (n - 1);
  const ta = carTrace(a.c, v), tb = b ? carTrace(b.c, v) : null, hi = 350, lo = 50, Y = (s) => top + sh * (1 - (s - lo) / (hi - lo));
  g.font = '600 10px "Barlow Condensed",sans-serif'; g.fillStyle = '#7c8794'; g.strokeStyle = '#222a33'; g.lineWidth = 1; g.textBaseline = 'middle'; g.textAlign = 'right';
  for (const s of [100, 200, 300]) { g.beginPath(); g.moveTo(l, Y(s)); g.lineTo(w - 8, Y(s)); g.stroke(); g.fillText(s, l - 6, Y(s)); }
  g.textAlign = 'center'; for (let k = 0; k <= km; k++) g.fillText(`${k} km`, X(k / km * (n - 1)) || l, h - 6);
  const line = (arr, col, f, wd = 2) => { g.strokeStyle = col; g.lineWidth = wd; g.beginPath(); arr.forEach((s, i) => (i ? g.lineTo(X(i), f(s)) : g.moveTo(X(i), f(s)))); g.stroke(); };
  const ca = '#fff', cb = b ? (teamOf(b.c).color) : '#888';
  if (tb) line(tb.kmh, cb, Y); line(ta.kmh, ca, Y);
  if (tb) { let d = 0; const D = ta.time.map((x, i) => (d += x - tb.time[i])), m = Math.max(0.1, ...D.map(Math.abs)), Z = (x) => dy + dh / 2 + (x / m) * dh / 2 * 0.9; g.strokeStyle = '#39434f'; g.lineWidth = 1; g.beginPath(); g.moveTo(l, Z(0)); g.lineTo(w - 8, Z(0)); g.stroke(); line(D, '#ffb13b', Z); g.fillStyle = '#ffb13b'; g.textAlign = 'left'; g.fillText(`${a.c.code} ${D[n - 1] > 0 ? 'loses' : 'gains'} ${Math.abs(D[n - 1]).toFixed(2)}s a lap (car and tyres only)`, l + 4, dy + 2); }
  g.textAlign = 'left'; g.font = '800 13px "Barlow Condensed",sans-serif'; g.fillStyle = ca; g.fillText(`${a.c.code} top ${Math.round(ta.top)}`, l + 6, top + 4); if (tb) { g.fillStyle = cb; g.fillText(`${b.c.code} top ${Math.round(tb.top)}`, l + 92, top + 4); }
}

/* ---------- page ---------- */
const TABS = [['wall', 'PIT WALL'], ['timing', 'TIMING'], ['track', 'TRACK POSITION'], ['strat', 'STRATEGY'], ['rivals', 'RIVALS']];
function paintGate() {
  const live = !!A.S; document.body.classList.toggle('live', live); const g = $('#gmsg'); if (g) { g.textContent = A.msg || ''; g.className = A.status === 'busy' ? 'busy' : ''; }
  const b = $('#go'); if (b) b.disabled = A.status === 'busy';
  const s = $('#stat'); if (s) { s.textContent = A.demo ? 'DEMO RACE' : A.status === 'lost' ? 'RECONNECTING' : `ROOM ${A.room || ''}`; s.className = A.status === 'lost' ? 'chip rd' : 'chip'; }
}
function paint() {
  if (!A.S) return;
  const S = A.S, F = frame(), v = S.race || S.quali;
  document.body.dataset.tab = A.tab; document.body.classList.toggle('racing', !!F); document.body.classList.toggle('quali', !!S.quali);
  const flag = !v ? ['', ''] : v.over ? ['CHEQUERED FLAG', 'fl'] : v.sc ? ['SAFETY CAR', 'sc'] : v.vsc ? ['VIRTUAL SAFETY CAR', 'sc'] : v.paused ? ['PAUSED', ''] : ['GREEN', 'go'];
  setHTML($('#top'), `<b class="gp">${esc(S.gp)}</b><span class="chip">${S.race ? (S.race.lap ? `LAP <b>${S.race.lap}/${S.race.laps}</b>` : 'ON THE GRID') : S.quali ? esc(S.quali.segName || 'QUALIFYING') : `ROUND ${S.round + 1}/${S.rounds}`}${v && v.kind === 'sprint' ? ' · SPRINT' : ''}</span>${flag[0] ? `<span class="chip ${flag[1]}">${flag[0]}</span>` : ''}${v ? skyHTML(v) : ''}`);
  if (S.teams.length) { const opt = '<option value="">MY TEAM…</option>' + S.teams.map((t) => `<option value="${esc(t.short)}" ${t.short === A.team ? 'selected' : ''}>${esc(t.name)}${t.who ? ` (${esc(t.who)})` : ''}</option>`).join(''); setHTML($('#team'), opt); }
  if (!F) {
    const el = $('#idle');
    if (S.quali) { setHTML($('#timing'), qualiHTML(S.quali)); setHTML(el, ''); return; }
    setHTML($('#timing'), '');
    setHTML(el, S.race ? `<h2>${esc(S.gp)}: cars on the grid</h2><p>Timing starts at lights out.</p><table class="tt sm" style="max-width:420px">${S.race.cars.map((c) => `<tr><td class="p">${c.pitlane ? 'PIT' : c.pos}</td><td class="drv" style="--c:${teamOf(c).color}">${esc(c.code)}</td><td>${tyre(c.tyre)}</td><td class="l dim">${esc(teamOf(c).name)}</td></tr>`).join('')}</table>`
      : S.results ? `<h2>${esc(S.gp)}: result</h2><table class="tt sm" style="max-width:420px">${S.results.rows.map((x) => `<tr><td class="p">${x.dnf ? 'OUT' : x.pos}</td><td>${esc(x.code)}</td><td>${x.pts ? `+${x.pts}` : ''}</td></tr>`).join('')}</table>`
        : `<h2>No session running</h2><p>You're connected. The wall comes alive when qualifying or the race starts.</p>`);
    return;
  }
  setHTML($('#idle'), '');
  const r = F.by.get(A.focus), run = F.rows.filter((x) => x.running);
  if (A.vs == null || A.vs === A.focus || !F.by.get(A.vs)) { const i = F.rows.findIndex((x) => x.c.id === A.focus), o = F.rows[i - 1] || F.rows[i + 1]; A.vs = o ? o.c.id : null; }
  const opts = (sel) => F.rows.map((x) => `<option value="${x.c.id}" ${x.c.id === sel ? 'selected' : ''}>P${x.pos} ${esc(x.c.code)}</option>`).join('');
  for (const e of $$('.fsel')) if (document.activeElement !== e) setHTML(e, opts(A.focus)); const vs = $('#vs'); if (document.activeElement !== vs) setHTML(vs, opts(A.vs));
  setHTML($('#timing'), timingHTML(F));
  const mine = run.filter((x) => mineCar(x.c)); for (const x of [r, ...mine]) if (x) runSims(F, x);
  if (shown($('#traffic'))) setHTML($('#traffic'), trafficHTML(F, r));
  if (shown($('#window'))) setHTML($('#window'), windowHTML(F, r));
  if (shown($('#threat'))) setHTML($('#threat'), threatHTML(F, r));
  if (shown($('#sims'))) setHTML($('#sims'), simsHTML(F, r));
  if (shown($('#scplan'))) setHTML($('#scplan'), scHTML(F, r));
  if (shown($('#wear'))) setHTML($('#wear'), wearSVG(F, r));
  if (shown($('#est'))) setHTML($('#est'), estimatesHTML(F));
  $('#rall').textContent = A.radioAll ? 'SHOWING EVERYTHING' : 'RADIO ONLY';
  if (shown($('#radio'))) setHTML($('#radio'), radioHTML());
  if (shown($('#trace'))) drawTrace($('#trace'), F);
}
let slow = 0;
function loop(now) {
  requestAnimationFrame(loop);
  try {
    if (!A.S) return;
    if (A.room && !A.demo && (A.S.race && A.S.race.lap || A.S.quali) && A.status === 'live' && now - A.recv > 9000) { setStatus('lost'); connect2(A.room); return; }   // the host went quiet mid-session: knock again
    if (now - slow > 220) { slow = now; paint(); }
    if (A.S.race && A.S.race.lap) { const ring = $('#ring'), map = $('#map'); if (shown(ring) || shown(map)) { const F = frame(); if (F) { if (shown(ring)) drawRing(ring, F); if (shown(map)) drawMap(map, F); } } }
  } catch (e) { if (!A.err) { A.err = e; console.error(e); } }
}
document.addEventListener('pointerdown', (e) => { const r = e.target.closest('[data-car]'); if (r) { A.focus = +r.dataset.car; paint(); } });
document.addEventListener('click', (e) => {
  const t = e.target.closest('[data-tab]'); if (t && t.tagName === 'BUTTON') { A.tab = t.dataset.tab; $$('nav button').forEach((b) => b.setAttribute('aria-pressed', b.dataset.tab === A.tab)); paint(); return; }
  if (e.target.closest('#leave')) { stopAll(); A.room = null; history.replaceState(null, '', location.pathname); setStatus('idle', ''); }
  if (e.target.closest('#demo')) startDemo();
  if (e.target.closest('#rall')) { A.radioAll = !A.radioAll; paint(); }
});
document.addEventListener('change', (e) => {
  if (e.target.matches('.fsel')) { A.focus = +e.target.value; e.target.blur(); paint(); }
  if (e.target.id === 'vs') { A.vs = +e.target.value; e.target.blur(); paint(); }
  if (e.target.id === 'team') { A.team = e.target.value || null; store.set('wall.team', A.team || ''); pickFocus(A.S && (A.S.race || A.S.quali)); e.target.blur(); paint(); }
});
$('#nav').innerHTML = TABS.map(([k, l]) => `<button data-tab="${k}" aria-pressed="${k === A.tab}">${l}</button>`).join('');
$('#gate form').addEventListener('submit', (e) => { e.preventDefault(); connect($('#code').value); });
$('#code').value = params.get('room') || params.get('join') || '';
setInterval(() => { if (A.conn && A.conn.open) { try { A.conn.send({ t: 'here' }); } catch (e) { /* ignore */ } } }, 5000);
window.addEventListener('pagehide', () => { try { if (A.conn) A.conn.close(); if (A.peer) A.peer.destroy(); } catch (e) { /* ignore */ } });
window.addEventListener('pageshow', (e) => { if (e.persisted && A.room) connect(A.room); });
window.__wall = A; requestAnimationFrame(loop); paintGate();
if (params.get('demo') != null) startDemo(); else if ($('#code').value) connect($('#code').value);
})();
