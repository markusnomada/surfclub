import { currentMember, login, logoutCookie, hashPassword, sessionCookie } from '../../lib/auth.js';
import { fetchConditions } from '../../lib/conditions.js';
import { ensureSchema } from '../../lib/schema.js';

const json = (data, status = 200, extra = {}) =>
  new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...extra } });
const err = (code, status = 400) => json({ error: code }, status);
const uid = () => crypto.randomUUID().replace(/-/g, '').slice(0, 16);
const clampRating = (v) => (v === null || v === undefined || v === '' ? null : Math.max(0, Math.min(5, Math.round(Number(v)))));
const slug = (s) => String(s).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40);

const VIDEO_FIELDS = ['surfer_email', 'surfer_name', 'board_id', 'spot_id', 'recorded_at', 'wave_rating', 'surf_rating',
  'duration', 'width', 'height', 'size_bytes', 'subject_ratio', 'flags', 'highlight_at', 'loop_end', 'featured', 'wave_dir'];

function cleanVideoInput(body) {
  const v = {};
  for (const f of VIDEO_FIELDS) if (f in body) v[f] = body[f];
  if ('wave_rating' in v) v.wave_rating = clampRating(v.wave_rating);
  if ('surf_rating' in v) v.surf_rating = clampRating(v.surf_rating);
  if ('flags' in v) v.flags = JSON.stringify(Array.isArray(v.flags) ? v.flags.slice(0, 10) : []);
  if ('recorded_at' in v && v.recorded_at && !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(v.recorded_at)) delete v.recorded_at;
  if (typeof v.surfer_name === 'string') v.surfer_name = v.surfer_name.slice(0, 80);
  if ('featured' in v) v.featured = v.featured ? 1 : 0;
  if ('wave_dir' in v && !['left', 'right'].includes(v.wave_dir)) v.wave_dir = null;
  for (const k of Object.keys(v)) if (v[k] === '') v[k] = null;
  return v;
}


// ---------- tablas: ficha técnica (todo opcional salvo un nombre, que se arma solo) ----------
const BOARD_TEXT = { brand: 60, model: 60, length: 20, width: 20, thickness: 20, construction: 40, details: 300 };
function boardInput(raw, partial = false) {
  const b = {};
  for (const [k, max] of Object.entries(BOARD_TEXT)) if (k in raw) b[k] = raw[k] == null ? null : String(raw[k]).trim().slice(0, max) || null;
  if ('volume' in raw) { const v = parseFloat(String(raw.volume ?? '').replace(',', '.')); b.volume = Number.isFinite(v) && v > 0 && v < 200 ? Math.round(v * 10) / 10 : null; }
  let name = 'name' in raw ? String(raw.name || '').trim().slice(0, 80) : '';
  if (!name && !partial) name = [b.brand, b.model, b.length].filter(Boolean).join(' ');
  if (name || !partial) b.name = name;
  if (!partial || 'owner_email' in raw) b._owner = raw.owner_email;
  return b;
}

// ---------- condiciones editadas por el usuario ----------
const num = (v, min, max, d = 1) => { const n = parseFloat(String(v ?? '').replace(',', '.')); return Number.isFinite(n) && n >= min && n <= max ? Math.round(n * 10 ** d) / 10 ** d : null; };
const WIND_STATES = ['onshore', 'cross-on', 'cross', 'cross-off', 'offshore'];
function cleanConditions(c) {
  if (!c || typeof c !== 'object' || !Array.isArray(c.day)) return null;
  const day = c.day.slice(0, 8).map((d) => ({
    h: Math.max(0, Math.min(23, parseInt(d.h, 10) || 0)),
    wave: num(d.wave, 0, 30), swell: num(d.swell, 0, 30), period: num(d.period, 0, 30, 0), swell_dir: num(d.swell_dir, 0, 360, 0),
    wind: num(d.wind, 0, 200, 0), gust: num(d.gust, 0, 250, 0), wind_dir: num(d.wind_dir, 0, 360, 0),
    wind_state: WIND_STATES.includes(d.wind_state) ? d.wind_state : null, tide: num(d.tide, -10, 10),
  }));
  const out = { ...c, day, edited: true, source_label: String(c.source_label || 'Usuario').slice(0, 60) };
  const curve = Array.isArray(c.tide_curve) ? c.tide_curve.slice(0, 24).map(([t, v]) => [String(t).slice(0, 5), num(v, -10, 10)]) : null;
  out.tide_curve = curve;
  const s = JSON.stringify(out);
  return s.length < 20000 ? s : null;
}

// ---------- notificaciones ----------
function notify(env, email, kind, data) {
  return env.DB.prepare('INSERT INTO notifications (id, email, kind, data) VALUES (?, ?, ?, ?)').bind(uid(), email, kind, JSON.stringify(data || {}));
}

// ---------- permisos ----------
// El dueño de un video es el surfista (o quien lo subió, si el surfista no es miembro).
const ownerOf = (v) => v.surfer_email || v.uploader_email;
const canEdit = (me, v) => v.uploader_email === me.email || v.surfer_email === me.email;
async function grant(env, owner, viewer) {
  if (owner === viewer) return { can_view: 1, can_interact: 1 };
  return (await env.DB.prepare('SELECT can_view, can_interact FROM friends WHERE owner_email = ? AND friend_email = ?').bind(owner, viewer).first()) || { can_view: 0, can_interact: 0 };
}
async function access(env, me, v) {
  if (canEdit(me, v)) return { view: true, interact: true, edit: true };
  const g = await grant(env, ownerOf(v), me.email);
  return { view: !!g.can_view, interact: !!(g.can_view && g.can_interact), edit: false };
}
const VISIBLE_SQL = `(v.uploader_email = ?1 OR v.surfer_email = ?1 OR EXISTS (SELECT 1 FROM friends f WHERE f.owner_email = COALESCE(v.surfer_email, v.uploader_email) AND f.friend_email = ?1 AND f.can_view = 1))`;

async function loadSpot(env, id) {
  return id ? env.DB.prepare('SELECT * FROM spots WHERE id = ?').bind(id).first() : null;
}
async function refreshConditions(env, videoId) {
  const v = await env.DB.prepare('SELECT spot_id, recorded_at FROM videos WHERE id = ?').bind(videoId).first();
  if (!v || !v.spot_id || !v.recorded_at) return null;
  const spot = await loadSpot(env, v.spot_id);
  if (!spot) return null;
  try {
    const c = await fetchConditions(spot, v.recorded_at);
    await env.DB.prepare('UPDATE videos SET conditions = ? WHERE id = ?').bind(JSON.stringify(c), videoId).run();
    return c;
  } catch { return null; }
}
function parseVideo(row) {
  if (!row) return row;
  return { ...row, flags: JSON.parse(row.flags || '[]'), conditions: row.conditions ? JSON.parse(row.conditions) : null };
}

const VIDEO_SELECT = `SELECT v.*, s.name AS spot_name, b.name AS board_name, b.photo_key AS board_photo,
  mm.name AS surfer_member_name, mm.avatar_key AS surfer_avatar, mm.stance AS surfer_stance,
  (SELECT COUNT(*) FROM comments c WHERE c.video_id = v.id AND c.kind = 'general') AS n_general,
  (SELECT COUNT(*) FROM comments c WHERE c.video_id = v.id AND c.kind = 'rec') AS n_rec,
  (SELECT COUNT(*) FROM comments c WHERE c.video_id = v.id AND c.kind = 'note') AS n_note,
  (SELECT COUNT(*) FROM likes l WHERE l.video_id = v.id) AS n_likes,
  EXISTS (SELECT 1 FROM likes l WHERE l.video_id = v.id AND l.email = ?1) AS liked
  FROM videos v LEFT JOIN spots s ON s.id = v.spot_id LEFT JOIN boards b ON b.id = v.board_id
  LEFT JOIN members mm ON mm.email = v.surfer_email`;

// ---------- media ----------
const MEDIA_RE = /^(videos\/([a-f0-9]{16})\/(original|preview|poster)\.[a-z0-9]{2,5}|avatars\/[a-f0-9]{16}\.jpg|boards\/[a-f0-9]{16}\.jpg)$/;
async function serveMedia(request, env, key) {
  const obj = await env.VIDEOS.get(key, { range: request.headers, onlyIf: request.headers });
  if (!obj) return new Response('Not found', { status: 404 });
  const headers = new Headers();
  obj.writeHttpMetadata(headers);
  headers.set('etag', obj.httpEtag);
  headers.set('accept-ranges', 'bytes');
  headers.set('cache-control', 'private, max-age=86400');
  if (!('body' in obj) || !obj.body) return new Response(null, { status: 304, headers });
  if (obj.range && request.headers.get('range')) {
    const offset = obj.range.offset ?? 0;
    const length = obj.range.length ?? obj.size - offset;
    headers.set('content-range', `bytes ${offset}-${offset + length - 1}/${obj.size}`);
    headers.set('content-length', String(length));
    return new Response(obj.body, { status: 206, headers });
  }
  headers.set('content-length', String(obj.size));
  return new Response(obj.body, { status: 200, headers });
}
async function assertUploadKey(env, me, key) {
  const m = /^videos\/([a-f0-9]{16})\/(original|preview|poster)\.[a-z0-9]{2,5}$/.exec(key || '');
  if (!m) return null;
  const v = await env.DB.prepare('SELECT * FROM videos WHERE id = ?').bind(m[1]).first();
  if (!v || !canEdit(me, v)) return null;
  return { video: v, part: m[2] };
}
async function putImage(env, request, prefix, oldKey) {
  const buf = await request.arrayBuffer();
  if (!buf.byteLength || buf.byteLength > 3 * 1024 * 1024) return null;
  const key = `${prefix}/${uid()}.jpg`;
  await env.VIDEOS.put(key, buf, { httpMetadata: { contentType: 'image/jpeg' } });
  if (oldKey) await env.VIDEOS.delete(oldKey).catch(() => {});
  return key;
}

export async function onRequest(context) {
  const { request, env, params } = context;
  const path = (params.path || []).join('/');
  const method = request.method;
  const url = new URL(request.url);

  await ensureSchema(env.DB);

  if (path === 'login' && method === 'POST') {
    const cookie = await login(request, env);
    if (!cookie) return err('bad_login', 401);
    return json({ ok: true }, 200, { 'set-cookie': cookie });
  }
  if (path === 'logout' && method === 'POST') return json({ ok: true }, 200, { 'set-cookie': logoutCookie() });

  // ---------- rutas públicas: invitación, registro y nueva clave ----------
  const token = () => crypto.randomUUID().replace(/-/g, '') + crypto.randomUUID().replace(/-/g, '').slice(0, 8);
  const live = (row) => row && !row.used_at && !row.used_by && Date.parse(row.expires_at + 'Z') > Date.now();
  const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
  let pm;
  if ((pm = /^invite\/([a-f0-9]{40})$/.exec(path)) && method === 'GET') {
    const inv = await env.DB.prepare('SELECT i.*, m.name AS inviter_name, m.avatar_key AS inviter_avatar FROM invites i JOIN members m ON m.email = i.created_by WHERE i.token = ?').bind(pm[1]).first();
    if (!live(inv)) return err('invalid_invite', 404);
    return json({ inviter_name: inv.inviter_name, inviter_avatar: inv.inviter_avatar });
  }
  if (path === 'signup' && method === 'POST') {
    const b = await request.json().catch(() => ({}));
    const inv = await env.DB.prepare('SELECT * FROM invites WHERE token = ?').bind(String(b.token || '')).first();
    if (!live(inv)) return err('invalid_invite', 400);
    const email = String(b.email || '').trim().toLowerCase();
    const name = String(b.name || '').trim().slice(0, 60);
    if (!name) return err('name_required');
    if (!EMAIL_RE.test(email)) return err('bad_email');
    if (String(b.password || '').length < 6) return err('short_password');
    if (await env.DB.prepare('SELECT 1 FROM members WHERE email = ?').bind(email).first()) return err('email_taken', 409);
    await env.DB.batch([
      env.DB.prepare("INSERT INTO members (email, name, role, pass_hash, invited_by, onboarded) VALUES (?, ?, 'member', ?, ?, 0)").bind(email, name, await hashPassword(String(b.password)), inv.created_by),
      env.DB.prepare("UPDATE invites SET used_by = ?, used_at = datetime('now') WHERE token = ?").bind(email, inv.token),
      // quien invita y el invitado quedan como amigos en ambas direcciones
      env.DB.prepare('INSERT OR IGNORE INTO friends (owner_email, friend_email, can_view, can_interact) VALUES (?, ?, 1, 1)').bind(inv.created_by, email),
      env.DB.prepare('INSERT OR IGNORE INTO friends (owner_email, friend_email, can_view, can_interact) VALUES (?, ?, 1, 1)').bind(email, inv.created_by),
      notify(env, inv.created_by, 'invite_accepted', { name, email }),
    ]);
    return json({ ok: true }, 200, { 'set-cookie': await sessionCookie(request, env, email) });
  }
  if (path === 'forgot' && method === 'POST') {
    const b = await request.json().catch(() => ({}));
    const who = String(b.who || '').trim().toLowerCase().slice(0, 120);
    const mem = who && (await env.DB.prepare('SELECT email, name FROM members WHERE lower(username) = ?1 OR lower(email) = ?1').bind(who).first());
    if (mem) {
      const recent = await env.DB.prepare("SELECT 1 FROM notifications WHERE kind = 'reset_request' AND data LIKE ? AND created_at > datetime('now', '-6 hours')").bind(`%"email":"${mem.email}"%`).first();
      if (!recent) {
        const admins = (await env.DB.prepare("SELECT email FROM members WHERE role = 'admin'").all()).results;
        if (admins.length) await env.DB.batch(admins.map((a) => notify(env, a.email, 'reset_request', { name: mem.name, email: mem.email })));
      }
    }
    return json({ ok: true });
  }
  if ((pm = /^reset\/([a-f0-9]{40})$/.exec(path)) && method === 'GET') {
    const r = await env.DB.prepare('SELECT r.*, m.name FROM password_resets r JOIN members m ON m.email = r.email WHERE r.token = ?').bind(pm[1]).first();
    if (!live(r)) return err('invalid_reset', 404);
    return json({ name: r.name });
  }
  if (path === 'reset' && method === 'POST') {
    const b = await request.json().catch(() => ({}));
    const r = await env.DB.prepare('SELECT * FROM password_resets WHERE token = ?').bind(String(b.token || '')).first();
    if (!live(r)) return err('invalid_reset', 400);
    if (String(b.password || '').length < 6) return err('short_password');
    await env.DB.batch([
      env.DB.prepare('UPDATE members SET pass_hash = ? WHERE email = ?').bind(await hashPassword(String(b.password)), r.email),
      env.DB.prepare("UPDATE password_resets SET used_at = datetime('now') WHERE token = ?").bind(r.token),
    ]);
    return json({ ok: true }, 200, { 'set-cookie': await sessionCookie(request, env, r.email) });
  }

  const auth = await currentMember(request, env);
  if (auth.error) return json(auth, 401);
  const me = auth.member;
  let m;

  try {
    // ================= sesión y perfil =================
    if (path === 'me' && method === 'GET') {
      const q = (sql, ...b) => env.DB.prepare(sql).bind(...b).all().then((r) => r.results);
      const [members, spots, favs, boards, myGrants, grantsToMe] = await Promise.all([
        q(`SELECT m.email, m.name, m.role, m.username, m.avatar_key, m.invite_quota,
          (SELECT COUNT(*) FROM invites i WHERE i.created_by = m.email AND (i.used_by IS NOT NULL OR i.expires_at > datetime('now'))) AS invites_used
          FROM members m ORDER BY m.name`),
        q('SELECT * FROM spots ORDER BY sort, name'),
        q('SELECT spot_id FROM favorite_spots WHERE email = ?', me.email),
        q('SELECT * FROM boards WHERE active = 1 ORDER BY owner_email, created_at'),
        q('SELECT friend_email, can_view, can_interact, favorite FROM friends WHERE owner_email = ?', me.email),
        q('SELECT owner_email, can_view, can_interact FROM friends WHERE friend_email = ?', me.email),
      ]);
      const [reqIn, reqOut, suggestions] = await Promise.all([
        q('SELECT from_email AS email, created_at FROM friend_requests WHERE to_email = ? ORDER BY created_at DESC', me.email),
        q('SELECT to_email AS email, created_at FROM friend_requests WHERE from_email = ?', me.email),
        // sugerencias: miembros sin vínculo conmigo, primero los que tienen más amigos en común
        q(`SELECT m.email, (SELECT COUNT(*) FROM friends a JOIN friends b ON b.owner_email = a.friend_email
              WHERE a.owner_email = ?1 AND b.friend_email = m.email) AS mutual
            FROM members m
            WHERE m.email <> ?1
              AND NOT EXISTS (SELECT 1 FROM friends f WHERE (f.owner_email = ?1 AND f.friend_email = m.email) OR (f.owner_email = m.email AND f.friend_email = ?1))
              AND NOT EXISTS (SELECT 1 FROM friend_requests r WHERE (r.from_email = ?1 AND r.to_email = m.email) OR (r.from_email = m.email AND r.to_email = ?1))
            ORDER BY mutual DESC, m.name LIMIT 12`, me.email),
      ]);
      const meFull = await env.DB.prepare('SELECT m.email, m.name, m.role, m.lang, m.username, m.avatar_key, m.stance, m.onboarded, m.invite_quota, m.invited_by, i.name AS invited_by_name FROM members m LEFT JOIN members i ON i.email = m.invited_by WHERE m.email = ?').bind(me.email).first();
      return json({ me: meFull, members, spots, favorite_spots: favs.map((f) => f.spot_id), boards, my_grants: myGrants, grants_to_me: grantsToMe, requests_in: reqIn, requests_out: reqOut, suggestions });
    }
    if (path === 'me' && method === 'PATCH') {
      const b = await request.json();
      if ('onboarded' in b) await env.DB.prepare('UPDATE members SET onboarded = ? WHERE email = ?').bind(b.onboarded ? 1 : 0, me.email).run();
      if (b.lang && ['es', 'en', 'pt'].includes(b.lang)) await env.DB.prepare('UPDATE members SET lang = ? WHERE email = ?').bind(b.lang, me.email).run();
      if ('stance' in b) await env.DB.prepare('UPDATE members SET stance = ? WHERE email = ?').bind(['regular', 'goofy', 'both'].includes(b.stance) ? b.stance : null, me.email).run();
      if (b.name) await env.DB.prepare('UPDATE members SET name = ? WHERE email = ?').bind(String(b.name).slice(0, 60), me.email).run();
      if (b.password) {
        if (String(b.password).length < 6) return err('short_password');
        await env.DB.prepare('UPDATE members SET pass_hash = ? WHERE email = ?').bind(await hashPassword(String(b.password)), me.email).run();
      }
      return json({ ok: true });
    }
    if (path === 'me/avatar' && method === 'PUT') {
      const row = await env.DB.prepare('SELECT avatar_key FROM members WHERE email = ?').bind(me.email).first();
      const key = await putImage(env, request, 'avatars', row?.avatar_key);
      if (!key) return err('bad_image');
      await env.DB.prepare('UPDATE members SET avatar_key = ? WHERE email = ?').bind(key, me.email).run();
      return json({ avatar_key: key });
    }

    if (path === 'me/metrics' && method === 'GET') {
      const r = await env.DB.prepare('SELECT * FROM body_metrics WHERE email = ? ORDER BY recorded_on DESC, created_at DESC').bind(me.email).all();
      return json(r.results);
    }
    if (path === 'me/metrics' && method === 'POST') {
      const b = await request.json();
      const row = { height_cm: num(b.height_cm, 80, 250, 0), weight_kg: num(b.weight_kg, 20, 250, 1), age: num(b.age, 5, 110, 0) };
      if (row.height_cm == null && row.weight_kg == null && row.age == null) return err('empty');
      const day = /^\d{4}-\d{2}-\d{2}$/.test(b.recorded_on || '') ? b.recorded_on : new Date().toISOString().slice(0, 10);
      await env.DB.prepare('INSERT INTO body_metrics (id, email, recorded_on, height_cm, weight_kg, age) VALUES (?, ?, ?, ?, ?, ?)').bind(uid(), me.email, day, row.height_cm, row.weight_kg, row.age).run();
      return json({ ok: true });
    }
    if ((m = /^me\/metrics\/([a-f0-9]{16})$/.exec(path)) && method === 'DELETE') {
      await env.DB.prepare('DELETE FROM body_metrics WHERE id = ? AND email = ?').bind(m[1], me.email).run();
      return json({ ok: true });
    }

    // ================= perfil de un surfista =================
    if ((m = /^people\/(.+)$/.exec(path)) && method === 'GET') {
      const email = decodeURIComponent(m[1]).toLowerCase();
      const p = await env.DB.prepare('SELECT email, name, avatar_key, stance, created_at FROM members WHERE email = ?').bind(email).first();
      if (!p) return err('not_found', 404);
      const g = await grant(env, email, me.email);
      if (!g.can_view) return json({ person: { name: p.name, avatar_key: p.avatar_key }, locked: true });
      const boards = (await env.DB.prepare('SELECT * FROM boards WHERE owner_email = ? AND active = 1 ORDER BY created_at').bind(email).all()).results;
      return json({ person: p, boards, locked: false });
    }

    // ================= notificaciones =================
    if (path === 'notifications' && method === 'GET') {
      const rows = (await env.DB.prepare('SELECT id, kind, data, created_at, read_at FROM notifications WHERE email = ? ORDER BY created_at DESC LIMIT 30').bind(me.email).all()).results;
      const q = (await env.DB.prepare('SELECT invite_quota FROM members WHERE email = ?').bind(me.email).first())?.invite_quota || 0;
      const used = (await env.DB.prepare("SELECT COUNT(*) AS n FROM invites WHERE created_by = ? AND (used_by IS NOT NULL OR expires_at > datetime('now'))").bind(me.email).first()).n;
      return json({
        items: rows.map((r) => ({ ...r, data: JSON.parse(r.data || '{}') })),
        unread: rows.filter((r) => !r.read_at).length,
        invites_left: me.role === 'admin' ? null : Math.max(0, q - used),
      });
    }
    if (path === 'notifications/read' && method === 'POST') {
      await env.DB.prepare("UPDATE notifications SET read_at = datetime('now') WHERE email = ? AND read_at IS NULL").bind(me.email).run();
      return json({ ok: true });
    }

    // ================= invitaciones (cualquier miembro) =================
    // cupo: cuentan las invitaciones usadas y las vigentes; las vencidas sin usar se devuelven
    const inviteStatus = async () => {
      const q = (await env.DB.prepare('SELECT invite_quota FROM members WHERE email = ?').bind(me.email).first())?.invite_quota || 0;
      const used = (await env.DB.prepare("SELECT COUNT(*) AS n FROM invites WHERE created_by = ? AND (used_by IS NOT NULL OR expires_at > datetime('now'))").bind(me.email).first()).n;
      return me.role === 'admin' ? { unlimited: true, used } : { quota: q, used, left: Math.max(0, q - used) };
    };
    if (path === 'invites/status' && method === 'GET') return json(await inviteStatus());
    if (path === 'invites' && method === 'POST') {
      const st = await inviteStatus();
      if (!st.unlimited && st.left <= 0) return err('no_invites_left', 403);
      const tk = token();
      await env.DB.prepare("INSERT INTO invites (token, created_by, expires_at) VALUES (?, ?, datetime('now', '+14 days'))").bind(tk, me.email).run();
      return json({ token: tk, url: `${url.origin}/#/invitacion/${tk}` });
    }
    if (path === 'invites' && method === 'GET') {
      const r = await env.DB.prepare(`SELECT i.token, i.created_at, i.expires_at, i.used_at, m.name AS used_by_name FROM invites i LEFT JOIN members m ON m.email = i.used_by
        WHERE i.created_by = ? ORDER BY i.created_at DESC LIMIT 30`).bind(me.email).all();
      return json(r.results.map((x) => ({ ...x, url: `${url.origin}/#/invitacion/${x.token}` })));
    }

    // ================= permiso para invitar (admin) =================
    if ((m = /^members\/(.+)\/invite_quota$/.exec(path)) && method === 'PUT') {
      if (me.role !== 'admin') return err('forbidden', 403);
      const { quota } = await request.json();
      const n = Math.max(0, Math.min(100, parseInt(quota, 10) || 0));
      const target = decodeURIComponent(m[1]).toLowerCase();
      const prev = (await env.DB.prepare('SELECT invite_quota FROM members WHERE email = ?').bind(target).first())?.invite_quota || 0;
      await env.DB.prepare('UPDATE members SET invite_quota = ?, can_invite = ? WHERE email = ?').bind(n, n > 0 ? 1 : 0, target).run();
      if (n > prev) await notify(env, target, 'invites_granted', { n: n - prev, by: me.name }).run();
      return json({ ok: true, quota: n });
    }

    // ================= restablecer clave (admin) =================
    if ((m = /^members\/(.+)\/reset$/.exec(path)) && method === 'POST') {
      if (me.role !== 'admin') return err('forbidden', 403);
      const email = decodeURIComponent(m[1]).toLowerCase();
      if (!(await env.DB.prepare('SELECT 1 FROM members WHERE email = ?').bind(email).first())) return err('not_found', 404);
      const tk = token();
      await env.DB.prepare("INSERT INTO password_resets (token, email, created_by, expires_at) VALUES (?, ?, ?, datetime('now', '+3 days'))").bind(tk, email, me.email).run();
      return json({ url: `${url.origin}/#/clave/${tk}` });
    }

    // ================= usuarios (admin) =================
    if (path === 'members' && method === 'POST') {
      if (me.role !== 'admin') return err('forbidden', 403);
      const b = await request.json();
      const username = String(b.username || '').trim().toLowerCase();
      if (!/^[a-z0-9._-]{2,30}$/.test(username)) return err('bad_username');
      if (String(b.password || '').length < 6) return err('short_password');
      const email = String(b.email || '').trim().toLowerCase() || `${username}@surfclub.local`;
      const role = ['member', 'coach', 'admin'].includes(b.role) ? b.role : 'member';
      await env.DB.prepare('INSERT INTO members (email, name, role, username, pass_hash) VALUES (?, ?, ?, ?, ?) ON CONFLICT(email) DO UPDATE SET name = excluded.name, role = excluded.role, username = excluded.username, pass_hash = excluded.pass_hash')
        .bind(email, String(b.name || username).slice(0, 60), role, username, await hashPassword(String(b.password))).run();
      return json({ ok: true });
    }

    // ================= solicitudes de amistad =================
    // A pide → B recibe una notificación → al aceptar quedan amigos en ambos sentidos
    const makeFriends = (a, b) => [
      env.DB.prepare('INSERT OR IGNORE INTO friends (owner_email, friend_email, can_view, can_interact) VALUES (?, ?, 1, 1)').bind(a, b),
      env.DB.prepare('INSERT OR IGNORE INTO friends (owner_email, friend_email, can_view, can_interact) VALUES (?, ?, 1, 1)').bind(b, a),
      env.DB.prepare('DELETE FROM friend_requests WHERE (from_email = ? AND to_email = ?) OR (from_email = ? AND to_email = ?)').bind(a, b, b, a),
    ];
    if (path === 'friend-requests' && method === 'POST') {
      const b = await request.json().catch(() => ({}));
      const to = String(b.to || '').toLowerCase();
      if (!to || to === me.email) return err('self');
      const target = await env.DB.prepare('SELECT email FROM members WHERE email = ?').bind(to).first();
      if (!target) return err('not_found', 404);
      const linked = await env.DB.prepare('SELECT 1 FROM friends WHERE (owner_email = ? AND friend_email = ?) OR (owner_email = ? AND friend_email = ?)').bind(me.email, to, to, me.email).first();
      if (linked) return err('already_friends', 409);
      const reverse = await env.DB.prepare('SELECT 1 FROM friend_requests WHERE from_email = ? AND to_email = ?').bind(to, me.email).first();
      if (reverse) { // los dos se pidieron: quedan amigos
        await env.DB.batch([...makeFriends(me.email, to), notify(env, to, 'friend_accepted', { name: me.name, email: me.email })]);
        return json({ ok: true, accepted: true });
      }
      const dup = await env.DB.prepare('SELECT 1 FROM friend_requests WHERE from_email = ? AND to_email = ?').bind(me.email, to).first();
      if (!dup) await env.DB.batch([
        env.DB.prepare('INSERT INTO friend_requests (from_email, to_email) VALUES (?, ?)').bind(me.email, to),
        notify(env, to, 'friend_request', { name: me.name, email: me.email }),
      ]);
      return json({ ok: true });
    }
    if ((m = /^friend-requests\/(.+)\/(accept|decline|cancel)$/.exec(path)) && method === 'POST') {
      const other = decodeURIComponent(m[1]).toLowerCase(), act = m[2];
      if (act === 'cancel') {
        await env.DB.prepare('DELETE FROM friend_requests WHERE from_email = ? AND to_email = ?').bind(me.email, other).run();
        await env.DB.prepare("DELETE FROM notifications WHERE email = ? AND kind = 'friend_request' AND data LIKE ?").bind(other, `%"email":"${me.email}"%`).run();
        return json({ ok: true });
      }
      const req = await env.DB.prepare('SELECT 1 FROM friend_requests WHERE from_email = ? AND to_email = ?').bind(other, me.email).first();
      if (!req) return err('not_found', 404);
      if (act === 'decline') {
        await env.DB.prepare('DELETE FROM friend_requests WHERE from_email = ? AND to_email = ?').bind(other, me.email).run();
        return json({ ok: true });
      }
      await env.DB.batch([...makeFriends(me.email, other), notify(env, other, 'friend_accepted', { name: me.name, email: me.email })]);
      return json({ ok: true });
    }

    // ================= amigos =================
    if ((m = /^friends\/(.+)$/.exec(path))) {
      const friend = decodeURIComponent(m[1]).toLowerCase();
      if (friend === me.email) return err('self');
      if (method === 'PUT') {
        const b = await request.json().catch(() => ({}));
        const exists = await env.DB.prepare('SELECT 1 FROM members WHERE email = ?').bind(friend).first();
        if (!exists) return err('not_found', 404);
        const mine = await env.DB.prepare('SELECT * FROM friends WHERE owner_email = ? AND friend_email = ?').bind(me.email, friend).first();
        if (!mine) { // solo se puede volver a compartir con alguien que ya comparte contigo; lo nuevo va por solicitud
          const theirs = await env.DB.prepare('SELECT 1 FROM friends WHERE owner_email = ? AND friend_email = ?').bind(friend, me.email).first();
          if (!theirs) return err('needs_request', 409);
        }
        const cur = mine || { can_view: 1, can_interact: 1, favorite: 0 };
        const val = (k) => (k in b ? (b[k] ? 1 : 0) : cur[k]);
        await env.DB.prepare(`INSERT INTO friends (owner_email, friend_email, can_view, can_interact, favorite) VALUES (?, ?, ?, ?, ?)
          ON CONFLICT(owner_email, friend_email) DO UPDATE SET can_view = excluded.can_view, can_interact = excluded.can_interact, favorite = excluded.favorite`)
          .bind(me.email, friend, val('can_view'), val('can_interact'), val('favorite')).run();
        return json({ ok: true });
      }
      if (method === 'DELETE') {
        await env.DB.prepare('DELETE FROM friends WHERE owner_email = ? AND friend_email = ?').bind(me.email, friend).run();
        return json({ ok: true });
      }
    }

    // ================= picos =================
    if (path === 'spots' && method === 'POST') {
      const b = await request.json();
      const name = String(b.name || '').trim().slice(0, 60);
      if (!name) return err('name_required');
      let lat = Number(b.lat), lon = Number(b.lon);
      const hasCoords = Number.isFinite(lat) && Number.isFinite(lon) && (lat || lon);
      if (!hasCoords) { lat = -6.23; lon = -35.044; } // por defecto: Pipa
      const id = (slug(name) || 'pico') + '-' + uid().slice(0, 4);
      // el modelo de oleaje necesita un punto en el mar: en Pipa la costa mira al este
      const fcLat = hasCoords ? lat : -6.23, fcLon = hasCoords ? lon : -34.98;
      await env.DB.prepare('INSERT INTO spots (id, name, lat, lon, fc_lat, fc_lon, sort, created_by, facing) VALUES (?, ?, ?, ?, ?, ?, 50, ?, 45)')
        .bind(id, name, lat, lon, fcLat, fcLon, me.email).run();
      await env.DB.prepare('INSERT OR IGNORE INTO favorite_spots (email, spot_id) VALUES (?, ?)').bind(me.email, id).run();
      return json(await loadSpot(env, id));
    }
    if ((m = /^spots\/([a-z0-9-]+)\/favorite$/.exec(path)) && method === 'PUT') {
      const { favorite } = await request.json();
      if (favorite) await env.DB.prepare('INSERT OR IGNORE INTO favorite_spots (email, spot_id) VALUES (?, ?)').bind(me.email, m[1]).run();
      else await env.DB.prepare('DELETE FROM favorite_spots WHERE email = ? AND spot_id = ?').bind(me.email, m[1]).run();
      return json({ ok: true });
    }

    // ================= tablas =================
    if (path === 'boards' && method === 'POST') {
      const b = boardInput(await request.json());
      if (!b.name) return err('name_required');
      const raw = b._owner;
      delete b._owner;
      const owner = raw && (raw === me.email || me.role === 'admin') ? raw : me.email;
      const id = uid();
      const cols = ['id', 'owner_email', ...Object.keys(b)];
      await env.DB.prepare(`INSERT INTO boards (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`).bind(id, owner, ...Object.values(b)).run();
      return json(await env.DB.prepare('SELECT * FROM boards WHERE id = ?').bind(id).first());
    }
    if ((m = /^boards\/([a-f0-9]{16})(\/photo)?$/.exec(path))) {
      const board = await env.DB.prepare('SELECT * FROM boards WHERE id = ?').bind(m[1]).first();
      if (!board) return err('not_found', 404);
      if (board.owner_email !== me.email && me.role !== 'admin') return err('forbidden', 403);
      if (m[2] && method === 'PUT') {
        const key = await putImage(env, request, 'boards', board.photo_key);
        if (!key) return err('bad_image');
        await env.DB.prepare('UPDATE boards SET photo_key = ? WHERE id = ?').bind(key, board.id).run();
        return json({ photo_key: key });
      }
      if (!m[2] && method === 'PATCH') {
        const raw = await request.json();
        const b = boardInput(raw, true);
        delete b._owner;
        if ('active' in raw) b.active = raw.active ? 1 : 0;
        const keys = Object.keys(b);
        if (keys.length) await env.DB.prepare(`UPDATE boards SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`).bind(...Object.values(b), board.id).run();
        return json(await env.DB.prepare('SELECT * FROM boards WHERE id = ?').bind(board.id).first());
      }
    }

    // ================= condiciones =================
    if (path === 'conditions' && method === 'GET') {
      const spot = await loadSpot(env, url.searchParams.get('spot'));
      const at = url.searchParams.get('at');
      if (!spot || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(at || '')) return err('bad_params');
      return json(await fetchConditions(spot, at));
    }

    // ================= videos =================
    if (path === 'videos' && method === 'GET') {
      const where = ["v.status = 'ready'", VISIBLE_SQL], binds = [me.email];
      const surfer = url.searchParams.get('surfer');
      if (surfer) { where.push(`COALESCE(v.surfer_email, v.uploader_email) = ?${binds.length + 1}`); binds.push(surfer); }
      const rows = await env.DB.prepare(`${VIDEO_SELECT} WHERE ${where.join(' AND ')} ORDER BY v.recorded_at DESC, v.created_at DESC LIMIT 500`).bind(...binds).all();
      const pis = await env.DB.prepare(`SELECT c.id, c.video_id, c.kind, c.body, c.at_seconds, c.author_email, mm2.name AS author_name, mm2.avatar_key AS author_avatar
        FROM comments c JOIN videos v ON v.id = c.video_id LEFT JOIN members mm2 ON mm2.email = c.author_email
        WHERE c.kind IN ('note', 'rec') AND v.status = 'ready' AND ${VISIBLE_SQL} ORDER BY c.created_at`).bind(me.email).all();
      const byVideo = {};
      for (const c of pis.results) (byVideo[c.video_id] = byVideo[c.video_id] || []).push(c);
      const own = (r) => r.uploader_email === me.email || r.surfer_email === me.email;
      return json(rows.results.map((r) => ({ ...parseVideo(r), n_likes: own(r) ? r.n_likes : null, postits: byVideo[r.id] || [] })));
    }
    if (path === 'videos' && method === 'POST') {
      const raw = await request.json();
      const b = cleanVideoInput(raw);
      const id = uid();
      const ext = String(request.headers.get('x-ext') || 'mp4').replace(/[^a-z0-9]/gi, '').toLowerCase().slice(0, 5) || 'mp4';
      if (!b.surfer_email && !b.surfer_name) b.surfer_email = me.email;
      const cols = ['id', 'uploader_email', ...Object.keys(b)];
      await env.DB.prepare(`INSERT INTO videos (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`).bind(id, me.email, ...Object.values(b)).run();
      if (raw.note && String(raw.note).trim()) {
        await env.DB.prepare("INSERT INTO comments (id, video_id, author_email, kind, body) VALUES (?, ?, ?, 'note', ?)").bind(uid(), id, me.email, String(raw.note).trim().slice(0, 2000)).run();
      }
      const edited = cleanConditions(raw.conditions);
      if (edited) await env.DB.prepare('UPDATE videos SET conditions = ? WHERE id = ?').bind(edited, id).run();
      else await refreshConditions(env, id);
      return json({ id, keys: { original: `videos/${id}/original.${ext}`, poster: `videos/${id}/poster.jpg` } });
    }

    if ((m = /^videos\/([a-f0-9]{16})(\/like|\/comments)?$/.exec(path))) {
      const id = m[1];
      const video = await env.DB.prepare(`${VIDEO_SELECT} WHERE v.id = ?2`).bind(me.email, id).first();
      if (!video) return err('not_found', 404);
      const acc = await access(env, me, video);
      if (!acc.view) return err('forbidden', 403);

      if (m[2] === '/like' && method === 'POST') {
        if (!acc.interact) return err('forbidden', 403);
        const had = await env.DB.prepare('SELECT 1 FROM likes WHERE video_id = ? AND email = ?').bind(id, me.email).first();
        if (had) await env.DB.prepare('DELETE FROM likes WHERE video_id = ? AND email = ?').bind(id, me.email).run();
        else await env.DB.prepare('INSERT INTO likes (video_id, email) VALUES (?, ?)').bind(id, me.email).run();
        const n = await env.DB.prepare('SELECT COUNT(*) AS n FROM likes WHERE video_id = ?').bind(id).first();
        return json({ liked: !had, n_likes: acc.edit ? n.n : null });
      }
      if (m[2] === '/comments' && method === 'POST') {
        const b = await request.json();
        const body = String(b.body || '').trim().slice(0, 4000);
        if (!body) return err('empty');
        const kind = ['general', 'rec', 'note'].includes(b.kind) ? b.kind : 'general';
        if (kind === 'note' ? !acc.edit : !acc.interact) return err('forbidden', 403);
        const at = b.at_seconds == null || b.at_seconds === '' ? null : Math.max(0, Number(b.at_seconds));
        const cid = uid();
        await env.DB.prepare('INSERT INTO comments (id, video_id, author_email, kind, body, at_seconds) VALUES (?, ?, ?, ?, ?, ?)').bind(cid, id, me.email, kind, body, at).run();
        return json({ id: cid });
      }
      if (!m[2] && method === 'GET') {
        const [comments, likers] = await Promise.all([
          env.DB.prepare(`SELECT c.*, mm.name AS author_name, mm.avatar_key AS author_avatar FROM comments c
            LEFT JOIN members mm ON mm.email = c.author_email WHERE c.video_id = ? ORDER BY c.created_at`).bind(id).all(),
          env.DB.prepare('SELECT mm.name, mm.avatar_key FROM likes l JOIN members mm ON mm.email = l.email WHERE l.video_id = ? ORDER BY l.created_at').bind(id).all(),
        ]);
        return json({ ...parseVideo(video), n_likes: acc.edit ? video.n_likes : null, comments: comments.results, likers: acc.edit ? likers.results : [], can_edit: acc.edit, can_interact: acc.interact });
      }
      if (!m[2] && method === 'PATCH') {
        if (!acc.edit) return err('forbidden', 403);
        const raw = await request.json();
        const b = cleanVideoInput(raw);
        if (raw.status === 'ready') b.status = 'ready';
        if (raw.clear_notes) b.notes = null;
        for (const k of ['original_key', 'preview_key', 'poster_key']) if (raw[k] && String(raw[k]).startsWith(`videos/${id}/`)) b[k] = raw[k];
        const keys = Object.keys(b);
        if (keys.length) await env.DB.prepare(`UPDATE videos SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`).bind(...Object.values(b), id).run();
        const edited = cleanConditions(raw.conditions);
        if (edited) {
          const cur = await env.DB.prepare('SELECT spot_id, recorded_at FROM videos WHERE id = ?').bind(id).first();
          await env.DB.prepare(`UPDATE videos SET conditions = ? WHERE id = ? OR (spot_id = ? AND substr(recorded_at, 1, 10) = ? AND (uploader_email = ? OR surfer_email = ?))`)
            .bind(edited, id, cur.spot_id, (cur.recorded_at || '').slice(0, 10), me.email, me.email).run();
        } else if ('spot_id' in b || 'recorded_at' in b || raw.refresh_conditions) await refreshConditions(env, id);
        return json({ ok: true });
      }
      if (!m[2] && method === 'DELETE') {
        if (!acc.edit) return err('forbidden', 403);
        const listed = await env.VIDEOS.list({ prefix: `videos/${id}/` });
        if (listed.objects.length) await env.VIDEOS.delete(listed.objects.map((o) => o.key));
        await env.DB.batch([
          env.DB.prepare('DELETE FROM comments WHERE video_id = ?').bind(id),
          env.DB.prepare('DELETE FROM likes WHERE video_id = ?').bind(id),
          env.DB.prepare('DELETE FROM videos WHERE id = ?').bind(id),
        ]);
        return json({ ok: true });
      }
    }

    if ((m = /^comments\/([a-f0-9]{16})$/.exec(path)) && method === 'PATCH') {
      const c = await env.DB.prepare('SELECT author_email FROM comments WHERE id = ?').bind(m[1]).first();
      if (!c) return err('not_found', 404);
      if (c.author_email !== me.email) return err('forbidden', 403);
      const body = String((await request.json()).body || '').trim().slice(0, 4000);
      if (!body) return err('empty');
      await env.DB.prepare('UPDATE comments SET body = ? WHERE id = ?').bind(body, m[1]).run();
      return json({ ok: true });
    }
    if ((m = /^comments\/([a-f0-9]{16})$/.exec(path)) && method === 'DELETE') {
      const c = await env.DB.prepare('SELECT c.*, v.uploader_email, v.surfer_email FROM comments c JOIN videos v ON v.id = c.video_id WHERE c.id = ?').bind(m[1]).first();
      if (!c) return err('not_found', 404);
      // borra el autor, o el dueño del video
      if (c.author_email !== me.email && c.surfer_email !== me.email && c.uploader_email !== me.email) return err('forbidden', 403);
      await env.DB.prepare('DELETE FROM comments WHERE id = ?').bind(m[1]).run();
      return json({ ok: true });
    }

    // ================= subida a R2 =================
    if (path === 'upload/put' && method === 'PUT') {
      const key = url.searchParams.get('key');
      const ok = await assertUploadKey(env, me, key);
      if (!ok || ok.part === 'original') return err('bad_key', 403);
      await env.VIDEOS.put(key, await request.arrayBuffer(), { httpMetadata: { contentType: request.headers.get('content-type') || 'application/octet-stream' } });
      return json({ ok: true });
    }
    if (path === 'upload/create' && method === 'POST') {
      const { key, contentType } = await request.json();
      if (!(await assertUploadKey(env, me, key))) return err('bad_key', 403);
      const up = await env.VIDEOS.createMultipartUpload(key, { httpMetadata: { contentType: contentType || 'video/mp4' } });
      return json({ uploadId: up.uploadId });
    }
    if (path === 'upload/part' && method === 'PUT') {
      const key = url.searchParams.get('key');
      const uploadId = url.searchParams.get('uploadId');
      const n = Number(url.searchParams.get('part'));
      if (!(await assertUploadKey(env, me, key)) || !uploadId || !(n >= 1 && n <= 10000)) return err('bad_params', 403);
      const part = await env.VIDEOS.resumeMultipartUpload(key, uploadId).uploadPart(n, await request.arrayBuffer());
      return json(part);
    }
    if (path === 'upload/complete' && method === 'POST') {
      const { key, uploadId, parts } = await request.json();
      if (!(await assertUploadKey(env, me, key))) return err('bad_key', 403);
      const obj = await env.VIDEOS.resumeMultipartUpload(key, uploadId).complete(parts);
      return json({ ok: true, size: obj.size });
    }
    if (path === 'upload/abort' && method === 'POST') {
      const { key, uploadId } = await request.json();
      if (!(await assertUploadKey(env, me, key))) return err('bad_key', 403);
      await env.VIDEOS.resumeMultipartUpload(key, uploadId).abort();
      return json({ ok: true });
    }

    // ================= servir archivos =================
    if (path.startsWith('media/') && (method === 'GET' || method === 'HEAD')) {
      const key = path.slice('media/'.length);
      const mm = MEDIA_RE.exec(key);
      if (!mm) return err('bad_key', 404);
      if (mm[2]) { // video: respetar permisos
        const v = await env.DB.prepare('SELECT uploader_email, surfer_email FROM videos WHERE id = ?').bind(mm[2]).first();
        if (!v || !(await access(env, me, v)).view) return err('forbidden', 403);
      }
      return serveMedia(request, env, key);
    }

    return err('not_found', 404);
  } catch (e) {
    return json({ error: 'server_error', detail: String((e && e.message) || e) }, 500);
  }
}
