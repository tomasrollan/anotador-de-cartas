// API del club de amigos: jugadores e historial compartidos entre teléfonos.
// No hay cuentas: el código del club es la llave. El que lo tiene puede ver y anotar.
const TYPES = ['truco', 'escoba', 'estratega', 'chinchon', 'chancho', 'pedro'];
const ALPHA = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // sin 0, O, 1 ni I, para dictarlo sin errores
const CODE = /^[A-HJ-NP-Z2-9]{8}$/;
const MAX_BODY = 120000, MAX_MATCHES = 3000, MAX_PLAYERS = 80, CLUBS_PER_DAY = 10;

const json = (o, status) => new Response(JSON.stringify(o), { status: status || 200, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });
const text = (v, max) => String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max);

function cleanMatch(r, now) {
  if (!r || typeof r !== 'object') return null;
  if (typeof r.id !== 'string' || !/^[a-z0-9]{6,24}$/.test(r.id)) return null;
  const t = Math.floor(Number(r.t));
  if (!(t > 0) || t > now + 86400000) return null;
  if (TYPES.indexOf(r.type) < 0) return null;
  if (!Array.isArray(r.sides) || r.sides.length < 2 || r.sides.length > 7) return null;
  const n = r.sides.length;
  if (!Array.isArray(r.scores) || r.scores.length !== n || !Array.isArray(r.win) || !Array.isArray(r.people) || r.people.length !== n) return null;
  const sides = r.sides.map((s) => text(s, 40));
  const scores = r.scores.map((s) => (typeof s === 'number' && isFinite(s) ? Math.round(s) : text(s, 12)));
  const win = r.win.map(Number).filter((i) => Number.isInteger(i) && i >= 0 && i < n).slice(0, n);
  const people = r.people.map((l) => (Array.isArray(l) ? l.slice(0, 3).map((p) => text(p, 14)).filter(Boolean) : []));
  return { id: r.id, t: t, type: r.type, data: JSON.stringify({ sides: sides, scores: scores, win: win, people: people }) };
}

async function apply(db, code, body) {
  const now = Date.now(), st = [];
  const players = (Array.isArray(body.players) ? body.players : []).slice(0, MAX_PLAYERS).map((p) => text(p, 14)).filter(Boolean);
  const removed = (Array.isArray(body.removed) ? body.removed : []).slice(0, MAX_PLAYERS).map((p) => text(p, 14)).filter(Boolean);
  const matches = (Array.isArray(body.matches) ? body.matches : []).slice(0, 300).map((r) => cleanMatch(r, now)).filter(Boolean);
  const deleted = (Array.isArray(body.deleted) ? body.deleted : []).slice(0, 300).filter((id) => typeof id === 'string' && /^[a-z0-9]{6,24}$/.test(id));
  if (players.length) {
    const have = await db.prepare('SELECT COUNT(*) AS n FROM players WHERE club = ?').bind(code).first();
    const room = Math.max(0, MAX_PLAYERS - ((have && have.n) || 0));
    players.slice(0, room).forEach((p) => st.push(db.prepare('INSERT OR IGNORE INTO players (club, key, name) VALUES (?, ?, ?)').bind(code, p.toLowerCase(), p)));
  }
  removed.forEach((p) => st.push(db.prepare('DELETE FROM players WHERE club = ? AND key = ?').bind(code, p.toLowerCase())));
  if (matches.length) {
    const have = await db.prepare('SELECT COUNT(*) AS n FROM matches WHERE club = ?').bind(code).first();
    const room = Math.max(0, MAX_MATCHES - ((have && have.n) || 0));
    matches.slice(0, room).forEach((m) => st.push(db.prepare('INSERT OR IGNORE INTO matches (club, id, t, type, data, deleted) VALUES (?, ?, ?, ?, ?, 0)').bind(code, m.id, m.t, m.type, m.data)));
  }
  deleted.forEach((id) => st.push(db.prepare('UPDATE matches SET deleted = 1 WHERE club = ? AND id = ?').bind(code, id)));
  if (st.length) await db.batch(st);
}

async function state(db, code, name) {
  const ps = await db.prepare('SELECT name FROM players WHERE club = ? ORDER BY rowid').bind(code).all();
  const ms = await db.prepare('SELECT id, t, type, data FROM matches WHERE club = ? AND deleted = 0 ORDER BY t DESC LIMIT 500').bind(code).all();
  const matches = [];
  (ms.results || []).forEach((r) => { try { matches.push(Object.assign({ id: r.id, t: r.t, type: r.type }, JSON.parse(r.data))); } catch (e) {} });
  return { code: code, name: name, players: (ps.results || []).map((r) => r.name), matches: matches };
}

function newCode() {
  const b = new Uint8Array(8);
  crypto.getRandomValues(b);
  let s = '';
  for (let i = 0; i < 8; i++) s += ALPHA[b[i] % 32];
  return s;
}
// tope de clubes nuevos por conexión y por día; se guarda un resumen de la IP con el día, no la IP
async function allowCreate(db, request) {
  const ip = request.headers.get('cf-connecting-ip') || 'sin-ip', day = new Date().toISOString().slice(0, 10);
  const h = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(day + '|' + ip));
  const k = day + ':' + Array.from(new Uint8Array(h)).slice(0, 8).map((x) => x.toString(16).padStart(2, '0')).join('');
  await db.batch([
    db.prepare('DELETE FROM limits WHERE k < ?').bind(day),
    db.prepare('INSERT INTO limits (k, n) VALUES (?, 1) ON CONFLICT(k) DO UPDATE SET n = n + 1').bind(k)
  ]);
  const row = await db.prepare('SELECT n FROM limits WHERE k = ?').bind(k).first();
  return !row || row.n <= CLUBS_PER_DAY;
}

async function api(request, env, url) {
  if (request.method !== 'POST') return json({ error: 'metodo' }, 405);
  const origin = request.headers.get('origin');
  if (origin && origin !== url.origin) return json({ error: 'origen' }, 403);
  const raw = await request.text();
  if (raw.length > MAX_BODY) return json({ error: 'grande' }, 413);
  let body;
  try { body = raw ? JSON.parse(raw) : {}; } catch (e) { return json({ error: 'json' }, 400); }
  if (!body || typeof body !== 'object') body = {};
  const db = env.DB, path = url.pathname.replace(/\/+$/, '');

  if (path === '/api/clubs') {
    const name = text(body.name, 30);
    if (!name) return json({ error: 'nombre' }, 400);
    if (!(await allowCreate(db, request))) return json({ error: 'limite' }, 429);
    let code = '';
    for (let i = 0; i < 5 && !code; i++) {
      const c = newCode();
      const r = await db.prepare('INSERT OR IGNORE INTO clubs (code, name, created) VALUES (?, ?, ?)').bind(c, name, Date.now()).run();
      if (r.meta && r.meta.changes === 1) code = c;
    }
    if (!code) return json({ error: 'server' }, 500);
    await apply(db, code, body);
    return json(await state(db, code, name));
  }

  const m = /^\/api\/clubs\/([A-Za-z0-9]{8})\/sync$/.exec(path);
  if (m) {
    const code = m[1].toUpperCase();
    if (!CODE.test(code)) return json({ error: 'codigo' }, 404);
    const club = await db.prepare('SELECT name FROM clubs WHERE code = ?').bind(code).first();
    if (!club) return json({ error: 'codigo' }, 404);
    await apply(db, code, body);
    return json(await state(db, code, club.name));
  }
  // «soy este jugador»: cada nombre lo puede tomar un solo teléfono por club
  const mc = /^\/api\/clubs\/([A-Za-z0-9]{8})\/claim$/.exec(path);
  if (mc) {
    const code = mc[1].toUpperCase();
    if (!CODE.test(code)) return json({ error: 'codigo' }, 404);
    const club = await db.prepare('SELECT name FROM clubs WHERE code = ?').bind(code).first();
    if (!club) return json({ error: 'codigo' }, 404);
    const name = text(body.name, 14), dev = typeof body.device === 'string' && /^[a-z0-9]{8,32}$/.test(body.device) ? body.device : '';
    if (!name || !dev) return json({ error: 'datos' }, 400);
    const key = name.toLowerCase();
    const row = await db.prepare('SELECT name, owner FROM players WHERE club = ? AND key = ?').bind(code, key).first();
    if (row && row.owner && row.owner !== dev) return json({ error: 'tomado', name: row.name }, 409);
    if (row) {
      const r = await db.prepare('UPDATE players SET owner = ? WHERE club = ? AND key = ? AND (owner IS NULL OR owner = ?)').bind(dev, code, key, dev).run();
      if (!r.meta || r.meta.changes !== 1) return json({ error: 'tomado', name: row.name }, 409);
    } else {
      const have = await db.prepare('SELECT COUNT(*) AS n FROM players WHERE club = ?').bind(code).first();
      if (((have && have.n) || 0) >= MAX_PLAYERS) return json({ error: 'lleno' }, 409);
      await db.prepare('INSERT OR IGNORE INTO players (club, key, name, owner) VALUES (?, ?, ?, ?)').bind(code, key, name, dev).run();
      const now = await db.prepare('SELECT owner FROM players WHERE club = ? AND key = ?').bind(code, key).first();
      if (!now || now.owner !== dev) return json({ error: 'tomado', name: name }, 409);
    }
    // al cambiar de nombre, este teléfono suelta el anterior
    await db.prepare('UPDATE players SET owner = NULL WHERE club = ? AND owner = ? AND key <> ?').bind(code, dev, key).run();
    return json(Object.assign(await state(db, code, club.name), { me: row ? row.name : name }));
  }
  return json({ error: 'ruta' }, 404);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith('/api/')) return env.ASSETS.fetch(request);
    try { return await api(request, env, url); } catch (e) { return json({ error: 'server' }, 500); }
  }
};
