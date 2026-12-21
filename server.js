const http = require('http'), fs = require('fs'), path = require('path'), crypto = require('crypto');
const { WebSocketServer } = require('ws');
const stats = require('./stats');

const FILES = new Set(['/index.html', '/favicon.svg', '/terms.html', '/privacy.html', '/manifest.webmanifest', '/sw.js', '/icon-192.png', '/icon-512.png', '/styles/swiss-minimal.css']);
const REPORTS = path.join(__dirname, 'reports.jsonl'), BANF = path.join(__dirname, 'bans.json');
const SALT = process.env.SALT || 'privo-salt';
const isBanned = h => stats.isBanned(h);
const ipOf = req => String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim().replace('::ffff:', '');
const ihash = req => crypto.createHash('sha256').update(SALT + ipOf(req)).digest('hex').slice(0, 12);
const repCount = new Map();

const TYPES = { '.html': 'text/html; charset=utf-8', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json', '.js': 'text/javascript', '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.webp': 'image/webp' };
const server = http.createServer((req, res) => {
  const url = req.url.split('?')[0];
  if (url === '/health') { res.writeHead(200); return res.end('ok'); }
  if (url.startsWith('/admin')) return stats.admin(req, res, url, { online: wss.clients.size, chats: [...wss.clients].filter(c => c.peer).length / 2, waiting: pool.size });
  const name = url === '/' ? '/index.html' : url === '/terms' ? '/terms.html' : url === '/privacy' ? '/privacy.html' : url;
  if (!FILES.has(name)) { res.writeHead(404); return res.end('Not found'); }
  fs.readFile(path.join(__dirname, name), (e, d) => {
    if (e) { res.writeHead(404); return res.end('Not found'); }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(name)] });
    res.end(d);
  });
});

const wss = new WebSocketServer({ server, maxPayload: 1048576 });
const ALPHA = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const watchers = new Map(), CODE_RE = /^[A-Z0-9]{6}$/;
const rooms = new Map(), pool = new Set(), geo = new Map(), pending = new Map();
const NB = { BD: ['IN', 'NP', 'BT', 'MM', 'LK', 'PK', 'MV'], IN: ['BD', 'NP', 'BT', 'PK', 'LK', 'MM', 'MV'], NP: ['IN', 'BD', 'BT'], BT: ['IN', 'BD', 'NP'], LK: ['IN', 'MV', 'BD'], PK: ['IN', 'AF', 'IR'], MM: ['BD', 'IN', 'TH'], MV: ['LK', 'IN'] };
const EMOJI = new Set(['❤️', '😂', '😮', '😢', '👍']);

const pairCodes = new Map();
const genCode = () => { let c; do { c = Array.from({ length: 6 }, () => ALPHA[crypto.randomInt(ALPHA.length)]).join(''); } while (rooms.has(c) || pairCodes.has(c)); return c; };
const shared = (a, b) => (a.tags || []).filter(t => (b.tags || []).includes(t)).length;
const ABUSE_A = /(khanki|bokachod|madarchod|madarch|haramjad|gandu|fuck|bitch|asshole|bastard|whore|slut|মাগি|খানকি|চুদ|চোদ|গান্ডু|কুত্তা|বেশ্যা|হারামজাদা)/;
const ABUSE_B = /\b(magi|chod|chudi|chudbo|boka|kutta|harami|bal)\b/;
function bad(t) {
  const n = t.replace(/[০-৯]/g, d => '০১২৩৪৫৬৭৮৯'.indexOf(d)).toLowerCase();
  if (n.replace(/[^0-9]/g, '').length >= 8) return 'number';
  if (/(https?:|www\.|\b[a-z0-9-]+\.(com|net|org|io|me|bd|co|xyz|link|ly|gg|app|tv|info)\b|t\.me|wa\.me|@[a-z0-9_.]{3,})/.test(n)) return 'link';
  if (/\b(whatsapp|telegram|instagram|snapchat|messenger|facebook|imo)\b|হোয়াটস|ওয়াটস|টেলিগ্রাম|ইনস্টাগ্রাম|ফেসবুক|মেসেঞ্জার/.test(n)) return 'social';
  const sq = n.replace(/[^a-z\u0980-\u09ff]/g, '').replace(/(.)\1+/g, '$1');
  if (ABUSE_A.test(sq) || ABUSE_B.test(n)) return 'abuse';
  return null;
}
const send = (c, o) => { if (c && c.readyState === 1) c.send(JSON.stringify(o)); };
const broadcastOnline = () => wss.clients.forEach(c => send(c, { t: 'online', n: wss.clients.size }));

async function country(req) {
  const h = req.headers;
  let cc = String(h['cf-ipcountry'] || h['x-vercel-ip-country'] || '').toUpperCase();
  if (cc && cc !== 'XX') return cc;
  const ip = String(h['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim().replace('::ffff:', '');
  if (geo.has(ip)) return geo.get(ip);
  try {
    const r = await fetch('https://ipwho.is/' + encodeURIComponent(ip), { signal: AbortSignal.timeout(2500) });
    const j = await r.json(); cc = j.success ? j.country_code : 'XX';
  } catch { cc = 'XX'; }
  if (geo.size > 5000) geo.clear();
  geo.set(ip, cc); return cc;
}

const tierOf = (a, b) => (a.cc === b.cc && a.cc !== 'XX') ? 0 : ((NB[a.cc] || []).includes(b.cc) || (NB[b.cc] || []).includes(a.cc)) ? 1 : 2;
const wantMet = (a, b) => a.want !== 'any' && b.me === a.want;

// Matching: same country first, then nearby countries after 8s, anyone after 16s.
// Each person honours their gender wish with 50% probability, relaxed after 14s so nobody waits forever.
function allowed(a, b, now) {
  if (!!a.wf !== !!b.wf) return false;
  if ((a.blk && a.blk.has(b.ih)) || (b.blk && b.blk.has(a.ih))) return false;
  const w = Math.max(now - a.since, now - b.since);
  if ((a.topic || b.topic) && w < 15000 && shared(a, b) === 0) return false;
  const bdOk = x => x.cc === 'BD' || (x.cc === 'XX' && w > 12000);
  if (a.scope === 'bd' && !bdOk(b)) return false;
  if (b.scope === 'bd' && !bdOk(a)) return false;
  if (a.scope === 'bd' || b.scope === 'bd') return true;
  return true;
}

function match() {
  const now = Date.now(), list = [...pool].sort((x, y) => x.since - y.since);
  for (const a of list) {
    if (!pool.has(a)) continue;
    let best = null, bs = 99;
    for (const b of list) {
      if (b === a || !pool.has(b) || !allowed(a, b, now)) continue;
      const same = a.me !== 'o' && b.me !== 'o' && a.me === b.me;
      const s = tierOf(a, b) * 10 + (same && a.pref ? 3 : 0) + (same && b.pref ? 3 : 0) - shared(a, b) * 0.4;
      if (s < bs) { bs = s; best = b; }
    }
    if (best) { pool.delete(a); pool.delete(best); pair(a, best, 'random'); }
  }
}

function pair(a, b, mode) {
  a.peer = b; b.peer = a; a.log = b.log = []; a.tag = 'A'; b.tag = 'B'; a.fr = b.fr = false; a.vok = b.vok = false; a.pc = b.pc = genCode(); pairCodes.set(a.pc, Date.now() + 864e5);
  const tier = mode === 'random' ? tierOf(a, b) : 0;
  a.pairAt = b.pairAt = Date.now(); stats.inc(mode === 'random' ? 'matches' : 'private');
  if (mode === 'random') { stats.inc('tier' + tier); if (wantMet(a, b)) stats.inc('met'); if (wantMet(b, a)) stats.inc('met'); if (a.want !== 'any') stats.inc('asked'); if (b.want !== 'any') stats.inc('asked'); }
  const common = (a.tags || []).filter(t => (b.tags || []).includes(t));
  send(a, { t: 'matched', mode, tier, met: wantMet(a, b), common });
  send(b, { t: 'matched', mode, tier, met: wantMet(b, a), common });
}

function unwatch(w) { (w.codes || []).forEach(c => { const set = watchers.get(c); if (set) { set.delete(w); if (!set.size) watchers.delete(c); } }); w.codes = []; }
function detach(c) {
  pool.delete(c);
  if (c.room) { if (rooms.get(c.room) === c) rooms.delete(c.room); c.room = null; }
  clearTimeout(c.timer);
  const p = c.peer; c.peer = null; c.log = null; c.fr = false; c.vok = false;
  if (p && c.pairAt) { stats.inc('chats'); stats.inc('secs', Math.round((Date.now() - c.pairAt) / 1000)); }
  c.pairAt = 0; if (p) p.pairAt = 0;
  if (p) { const key = crypto.randomBytes(6).toString('hex'); pending.set(key, { a: c, b: p, until: Date.now() + 60000, ready: new Set() }); c.last = p.last = key; }
  if (p) { p.peer = null; p.log = null; p.fr = false; p.vok = false; send(p, { t: 'ended' }); }
}

const allow = c => { const n = Date.now(); c.hits = (c.hits || []).filter(t => n - t < 5000); if (c.hits.length >= 10) return false; c.hits.push(n); return true; };
const clean = (s, n) => String(s || '').slice(0, n);

wss.on('connection', (ws, req) => {
  ws.alive = true; ws.cc = 'XX'; ws.ih = ihash(req);
  if (isBanned(ws.ih)) { send(ws, { t: 'error', m: 'Access suspended for breaking the rules.' }); return ws.close(); }
  stats.inc('conn'); stats.peak(wss.clients.size); stats.uniq(ws.ih);
  ws.on('pong', () => { ws.alive = true; });
  country(req).then(c => { ws.cc = c; stats.inc('cc.' + c); }).catch(() => {});
  broadcastOnline();

  ws.on('message', raw => {
    let m; try { m = JSON.parse(raw); } catch { return; }
    if (!m || typeof m.t !== 'string') return;
    switch (m.t) {
      case 'random':
        detach(ws);
        ws.me = ['m', 'f', 'o'].includes(m.me) ? m.me : 'o';
        ws.want = 'any'; ws.pref = Math.random() < 0.5;
        ws.wf = false; ws.scope = m.scope === 'bd' ? 'bd' : 'world';
        ws.strict = Math.random() < 0.5; ws.since = Date.now();
        ws.tags = Array.isArray(m.tags) ? m.tags.slice(0, 3).map(t => String(t).slice(0, 12)) : [];
        ws.topic = m.topic === true && ws.tags.length > 0; if (ws.topic) stats.inc('topic');
        stats.inc('g.' + ws.me); stats.inc('sc.' + ws.scope); ws.tags.forEach(t => stats.inc('tag.' + t));
        pool.add(ws); send(ws, { t: 'searching' }); match(); break;
      case 'create': {
        detach(ws);
        const code = genCode();
        ws.room = code; rooms.set(code, ws);
        ws.timer = setTimeout(() => { if (ws.room === code) { rooms.delete(code); ws.room = null; send(ws, { t: 'error', m: 'That code expired. Create a new one.' }); } }, 15 * 60 * 1000);
        send(ws, { t: 'code', code }); break;
      }
      case 'join': {
        detach(ws);
        const code = String(m.code || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
        const host = rooms.get(code);
        if (!host && (pairCodes.get(code) || 0) > Date.now()) {
          ws.room = code; rooms.set(code, ws);
          ws.timer = setTimeout(() => { if (ws.room === code) { rooms.delete(code); ws.room = null; send(ws, { t: 'error', m: 'Nobody joined in time. Try again.' }); } }, 15 * 60 * 1000);
          send(ws, { t: 'code', code, wait: true }); break;
        }
        if (!host || host === ws || host.readyState !== 1) { send(ws, { t: 'error', m: 'Code not found or already used.' }); break; }
        rooms.delete(code); clearTimeout(host.timer); host.room = null; pair(host, ws, 'private'); break;
      }
      case 'msg': {
        if (!ws.peer) break;
        if (!allow(ws)) { send(ws, { t: 'slow' }); break; }
        const text = clean(m.text, 1000).trim(); if (!text) break;
        const why = bad(text); if (why) { send(ws, { t: 'blocked', id: clean(m.id, 24), why }); stats.inc('blk.' + why); break; }
        const id = clean(m.id, 24), reply = m.reply && m.reply.id ? { id: clean(m.reply.id, 24), text: clean(m.reply.text, 80) } : null;
        ws.log.push({ from: ws.tag, text, at: Date.now() }); if (ws.log.length > 60) ws.log.shift();
        send(ws.peer, { t: 'msg', id, text, reply }); stats.inc('msgs'); stats.words(text); break;
      }
      case 'react': if (ws.peer && EMOJI.has(m.emoji)) stats.inc('react'); if (ws.peer && EMOJI.has(m.emoji)) send(ws.peer, { t: 'react', id: clean(m.id, 24), emoji: m.emoji }); break;
      case 'voice': {
        if (!ws.peer || typeof m.data !== 'string' || m.data.length > 700000) break;
        if (!ws.vok) { send(ws, { t: 'vneed' }); break; }
        if (!allow(ws)) { send(ws, { t: 'slow' }); break; }
        const fx = ['none', 'chipmunk', 'deep', 'robot', 'echo'].includes(m.fx) ? m.fx : 'none';
        send(ws.peer, { t: 'voice', id: clean(m.id, 24), data: m.data, mime: clean(m.mime, 40), fx, dur: Math.min(65, Number(m.dur) || 0) }); stats.inc('voice'); stats.inc('fx.' + fx); break;
      }
      case 'vreq': if (ws.peer && !ws.vok && allow(ws)) send(ws.peer, { t: 'vreq' }); break;
      case 'vgrant': if (ws.peer) { ws.peer.vok = true; send(ws.peer, { t: 'vgrant' }); } break;
      case 'vdeny': send(ws.peer, { t: 'vdeny' }); break;
      case 'seen': send(ws.peer, { t: 'seen', id: clean(m.id, 24) }); break;
      case 'del': send(ws.peer, { t: 'del', id: clean(m.id, 24) }); break;
      case 'timer': if ([0, 15, 60].includes(m.sec)) send(ws.peer, { t: 'timer', sec: m.sec }); break;
      case 'friend': {
        if (!ws.peer) break;
        ws.fr = true;
        if (ws.peer.fr) { stats.inc('friends'); pairCodes.set(ws.pc, Date.now() + 400 * 864e5); send(ws, { t: 'friend', code: ws.pc }); send(ws.peer, { t: 'friend', code: ws.pc }); }
        else { send(ws, { t: 'friendwait' }); send(ws.peer, { t: 'friendask' }); }
        break;
      }
      case 'g': {
        const d = m.d || {}, gm = ['ttt', 'c4', 'rps', 'chess', 'tod', 'wc'].includes(d.game) ? d.game : 'ttt', n64 = v => Number.isInteger(v) && v >= 0 && v < 64 ? v : 0;
        if (d.a === 'invite' && ws.peer) { stats.inc('games'); stats.inc('game.' + gm); }
        if (ws.peer && ['invite', 'accept', 'decline', 'move', 'quit'].includes(d.a)) send(ws.peer, { t: 'g', d: { a: d.a, game: gm, i: n64(d.i), j: n64(d.j), w: typeof d.w === 'string' ? d.w.replace(/[^a-z]/gi, '').slice(0, 20).toLowerCase() : '' } });
        break;
      }
      case 'typing': send(ws.peer, { t: 'typing' }); break;
      case 'report': {
        if (!ws.peer) break;
        const bh = ws.peer.ih;
        stats.addReport({ at: new Date().toISOString(), reporter: ws.tag, reported: bh, messages: ws.log }); stats.inc('reports');
        const n = (repCount.get(bh) || 0) + 1; repCount.set(bh, n);
        if (n >= 3 && !stats.isBanned(bh)) { stats.ban(bh, Date.now() + 864e5); const bp = ws.peer; setTimeout(() => { try { bp.close(); } catch {} }, 50); }
        send(ws, { t: 'reported' }); detach(ws); pending.delete(ws.last); break;
      }
      case 'block': {
        if (!ws.peer) break;
        const p = ws.peer; (ws.blk = ws.blk || new Set()).add(p.ih); (p.blk = p.blk || new Set()).add(ws.ih);
        stats.inc('blocks'); detach(ws); pending.delete(ws.last); break;
      }
      case 'fb': {
        const now = Date.now(); if (now - (ws.fbAt || 0) < 30000) { send(ws, { t: 'fb_wait' }); break; }
        const text = clean(m.text, 500).trim(); if (text.length < 3) break;
        ws.fbAt = now; stats.addFeedback({ at: new Date().toISOString(), kind: ['idea', 'bug', 'other'].includes(m.kind) ? m.kind : 'other', text });
        send(ws, { t: 'fb_ok' }); break;
      }
      case 'again': {
        const r = pending.get(ws.last);
        if (!r || r.until < Date.now() || ws.peer) { send(ws, { t: 'again_no' }); break; }
        const other = r.a === ws ? r.b : r.a;
        if (other.readyState !== 1 || other.peer) { send(ws, { t: 'again_no' }); break; }
        r.ready.add(ws);
        if (r.ready.has(other)) { pending.delete(ws.last); pool.delete(ws); pool.delete(other); stats.inc('rematch'); pair(ws, other, 'random'); }
        else { send(ws, { t: 'again_wait' }); send(other, { t: 'again_ask' }); }
        break;
      }
      case 'watch': {
        unwatch(ws);
        const list = (Array.isArray(m.codes) ? m.codes : []).map(c => String(c).toUpperCase()).filter(c => CODE_RE.test(c)).slice(0, 50);
        ws.codes = list;
        list.forEach(c => { if (!watchers.has(c)) watchers.set(c, new Set()); watchers.get(c).add(ws); pairCodes.set(c, Date.now() + 400 * 864e5); });
        break;
      }
      case 'presence': {
        const out = {};
        (Array.isArray(m.codes) ? m.codes : []).slice(0, 50).forEach(raw => {
          const c = String(raw).toUpperCase(); if (!CODE_RE.test(c)) return;
          const others = [...(watchers.get(c) || [])].filter(w => w !== ws && w.readyState === 1);
          out[c] = !others.length ? 'off' : others.some(w => !w.peer) ? 'online' : 'chat';
        });
        send(ws, { t: 'presence', m: out }); break;
      }
      case 'invite': {
        const c = String(m.code || '').toUpperCase(); if (!CODE_RE.test(c) || !(ws.codes || []).includes(c) || !allow(ws)) break;
        (watchers.get(c) || []).forEach(w => { if (w !== ws && w.readyState === 1 && !w.peer) send(w, { t: 'invited', code: c }); });
        break;
      }
      case 'topics': {
        const counts = {}; pool.forEach(w => { if (w.topic) (w.tags || []).forEach(t => { counts[t] = (counts[t] || 0) + 1; }); });
        send(ws, { t: 'topics', m: counts }); break;
      }
      case 'leave': detach(ws); break;
    }
  });
  ws.on('close', () => { unwatch(ws); detach(ws); broadcastOnline(); });
  ws.on('error', () => {});
});

setInterval(match, 1500);
setInterval(() => { const n = Date.now(); pending.forEach((v, k) => { if (v.until < n) pending.delete(k); }); }, 30000);
setInterval(() => { const n = Date.now(); pairCodes.forEach((v, k) => { if (v < n) pairCodes.delete(k); }); }, 600000);
setInterval(() => wss.clients.forEach(c => { if (!c.alive) return c.terminate(); c.alive = false; c.ping(); }), 30000);
setInterval(() => stats.flush(), 60000);
process.on('SIGTERM', () => { stats.flush().finally(() => process.exit(0)); });
stats.load().finally(() => server.listen(process.env.PORT || 3000, () => console.log('Privo running')));
