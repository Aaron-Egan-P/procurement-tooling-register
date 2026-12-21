// Logins, sessions and roles for the tooling register.
// Roles: 'procurement' (full access), 'foreman' (add tools only). Not signed in = read only.

export const ROLES = ['procurement', 'foreman'];
const COOKIE = 'tr_session';
const SESSION_DAYS = 30;
const MAX_FAILS = 8;          // per username within the window
const FAIL_WINDOW_MIN = 15;

const enc = new TextEncoder();
const b64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf)));
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');

export async function sha256hex(s) {
  return hex(await crypto.subtle.digest('SHA-256', enc.encode(s)));
}

function iterationsFor(env) {
  // Workers caps PBKDF2 at 100k iterations. Lower PBKDF2_ITERATIONS if sign-in hits CPU limits on the free plan.
  const n = Number(env.PBKDF2_ITERATIONS);
  return Number.isInteger(n) && n >= 10000 && n <= 100000 ? n : 100000;
}

async function pbkdf2(password, salt, iterations) {
  const key = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
  return crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, key, 256);
}

export async function hashPassword(env, password) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const it = iterationsFor(env);
  return `pbkdf2$${it}$${b64(salt)}$${b64(await pbkdf2(password, salt, it))}`;
}

export async function verifyPassword(password, stored) {
  const [scheme, it, salt, hash] = String(stored || '').split('$');
  if (scheme !== 'pbkdf2') return false;
  const got = new Uint8Array(await pbkdf2(password, unb64(salt), Number(it)));
  const want = unb64(hash);
  if (got.length !== want.length) return false;
  let diff = 0;
  for (let i = 0; i < got.length; i++) diff |= got[i] ^ want[i];
  return diff === 0;
}

export function passwordProblem(pw) {
  if (typeof pw !== 'string' || pw.length < 8) return 'Password must be at least 8 characters';
  if (pw.length > 200) return 'Password is too long';
  return null;
}

function readCookie(req, name) {
  const h = req.headers.get('cookie') || '';
  for (const part of h.split(/;\s*/)) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i) === name) return decodeURIComponent(part.slice(i + 1));
  }
  return null;
}

function cookieHeader(req, value, maxAge) {
  const secure = new URL(req.url).protocol === 'https:' ? '; Secure' : '';
  return `${COOKIE}=${encodeURIComponent(value)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure}`;
}

export function publicUser(u) {
  if (!u) return null;
  let sites = null;
  try { sites = u.sites ? JSON.parse(u.sites) : null; } catch { sites = null; }
  return {
    id: u.id, username: u.username, name: u.name, role: u.role, sites,
    must_change: !!u.must_change, active: !!u.active, created_at: u.created_at, last_login: u.last_login,
  };
}

export async function currentUser(env, req) {
  const token = readCookie(req, COOKIE);
  if (!token || !env.DB) return null;
  const row = await env.DB.prepare(
    `SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = ? AND s.expires_at > strftime('%Y-%m-%dT%H:%M:%fZ','now') AND u.active = 1`
  ).bind(await sha256hex(token)).first().catch(() => null);
  return row ? publicUser(row) : null;
}

async function startSession(env, req, userId, extraHeaders = {}) {
  const token = hex(crypto.getRandomValues(new Uint8Array(32)));
  const expires = new Date(Date.now() + SESSION_DAYS * 86400 * 1000).toISOString();
  await env.DB.batch([
    env.DB.prepare('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?,?,?)').bind(await sha256hex(token), userId, expires),
    env.DB.prepare(`UPDATE users SET last_login = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?`).bind(userId),
    env.DB.prepare(`DELETE FROM sessions WHERE expires_at < strftime('%Y-%m-%dT%H:%M:%fZ','now')`),
  ]);
  return { 'set-cookie': cookieHeader(req, token, SESSION_DAYS * 86400), ...extraHeaders };
}

const json = (data, status = 200, headers = {}) =>
  new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers } });
const bad = (msg, status = 400) => json({ error: msg }, status);

function cleanUsername(v) {
  const s = String(v ?? '').trim().toLowerCase();
  return /^[a-z0-9._@-]{2,60}$/.test(s) ? s : null;
}
function cleanRole(v) { return ROLES.includes(v) ? v : null; }
function cleanSites(v) {
  if (v === null || v === undefined || v === '') return null;
  const arr = (Array.isArray(v) ? v : [v]).map((x) => String(x).trim()).filter(Boolean).slice(0, 50);
  return arr.length ? JSON.stringify(arr) : null;
}

// ---------- /api/auth/* ----------

export async function authRoutes(env, req, path) {
  const m = req.method;

  if (path === '/api/auth/me' && m === 'GET') {
    const user = await currentUser(env, req);
    const { n } = await env.DB.prepare('SELECT COUNT(*) AS n FROM users').first();
    return json({ user, needs_setup: n === 0, setup_key_required: !!env.SETUP_KEY });
  }

  if (path === '/api/auth/setup' && m === 'POST') {
    const { n } = await env.DB.prepare('SELECT COUNT(*) AS n FROM users').first();
    if (n > 0) return bad('Setup has already been done. Sign in instead.', 403);
    const body = await req.json().catch(() => ({}));
    if (env.SETUP_KEY && body.setup_key !== env.SETUP_KEY) return bad('Setup key is wrong', 403);
    const username = cleanUsername(body.username);
    if (!username) return bad('Username: 2-60 characters, letters, numbers, . _ @ -');
    const pwErr = passwordProblem(body.password);
    if (pwErr) return bad(pwErr);
    const row = await env.DB.prepare(
      `INSERT INTO users (username, name, role, password_hash, must_change) VALUES (?,?, 'procurement', ?, 0) RETURNING *`
    ).bind(username, String(body.name || '').trim().slice(0, 80) || null, await hashPassword(env, body.password)).first();
    const headers = await startSession(env, req, row.id);
    return json({ user: publicUser(row) }, 200, headers);
  }

  if (path === '/api/auth/login' && m === 'POST') {
    const body = await req.json().catch(() => ({}));
    const username = cleanUsername(body.username);
    const ip = req.headers.get('cf-connecting-ip') || '';
    if (!username || typeof body.password !== 'string') return bad('Enter your username and password', 400);
    const { fails } = await env.DB.prepare(
      `SELECT COUNT(*) AS fails FROM login_failures WHERE username = ? AND at > strftime('%Y-%m-%dT%H:%M:%fZ','now', ?)`
    ).bind(username, `-${FAIL_WINDOW_MIN} minutes`).first();
    if (fails >= MAX_FAILS) return bad(`Too many failed attempts. Try again in ${FAIL_WINDOW_MIN} minutes or ask procurement to reset your password.`, 429);
    const row = await env.DB.prepare('SELECT * FROM users WHERE username = ?').bind(username).first();
    const ok = row && row.active && await verifyPassword(body.password, row.password_hash);
    if (!ok) {
      await env.DB.batch([
        env.DB.prepare('INSERT INTO login_failures (username, ip) VALUES (?,?)').bind(username, ip),
        env.DB.prepare(`DELETE FROM login_failures WHERE at < strftime('%Y-%m-%dT%H:%M:%fZ','now','-1 day')`),
      ]);
      return bad(row && !row.active ? 'This account is disabled' : 'Wrong username or password', 401);
    }
    await env.DB.prepare('DELETE FROM login_failures WHERE username = ?').bind(username).run();
    const headers = await startSession(env, req, row.id);
    return json({ user: publicUser(row) }, 200, headers);
  }

  if (path === '/api/auth/logout' && m === 'POST') {
    const token = readCookie(req, COOKIE);
    if (token) await env.DB.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(await sha256hex(token)).run();
    return json({ ok: true }, 200, { 'set-cookie': cookieHeader(req, '', 0) });
  }

  if (path === '/api/auth/password' && m === 'POST') {
    const user = await currentUser(env, req);
    if (!user) return bad('Sign in first', 401);
    const body = await req.json().catch(() => ({}));
    const row = await env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(user.id).first();
    if (!await verifyPassword(String(body.current || ''), row.password_hash)) return bad('Current password is wrong', 400);
    const pwErr = passwordProblem(body.password);
    if (pwErr) return bad(pwErr);
    const token = readCookie(req, COOKIE);
    await env.DB.batch([
      env.DB.prepare('UPDATE users SET password_hash = ?, must_change = 0 WHERE id = ?').bind(await hashPassword(env, body.password), user.id),
      // sign out other devices
      env.DB.prepare('DELETE FROM sessions WHERE user_id = ? AND token_hash != ?').bind(user.id, await sha256hex(token || '')),
    ]);
    return json({ ok: true });
  }

  return null;
}

// ---------- /api/users (procurement only) ----------

export async function userRoutes(env, req, path, me) {
  const m = req.method;
  if (path === '/api/users' && m === 'GET') {
    const { results } = await env.DB.prepare('SELECT * FROM users ORDER BY active DESC, role, username').all();
    return json(results.map(publicUser));
  }
  if (path === '/api/users' && m === 'POST') {
    const body = await req.json().catch(() => ({}));
    const username = cleanUsername(body.username);
    if (!username) return bad('Username: 2-60 characters, letters, numbers, . _ @ -');
    const role = cleanRole(body.role);
    if (!role) return bad('Pick a role');
    const pwErr = passwordProblem(body.password);
    if (pwErr) return bad('Temporary password: ' + pwErr.toLowerCase());
    const exists = await env.DB.prepare('SELECT id FROM users WHERE username = ?').bind(username).first();
    if (exists) return bad('That username is taken');
    const row = await env.DB.prepare(
      `INSERT INTO users (username, name, role, sites, password_hash, must_change) VALUES (?,?,?,?,?,1) RETURNING *`
    ).bind(username, String(body.name || '').trim().slice(0, 80) || null, role,
      role === 'foreman' ? cleanSites(body.sites) : null, await hashPassword(env, body.password)).first();
    return json(publicUser(row), 201);
  }
  const mm = path.match(/^\/api\/users\/(\d+)$/);
  if (mm && (m === 'PUT' || m === 'DELETE')) {
    const id = Number(mm[1]);
    const target = await env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(id).first();
    if (!target) return bad('User not found', 404);
    const others = async () => (await env.DB.prepare(
      `SELECT COUNT(*) AS n FROM users WHERE role = 'procurement' AND active = 1 AND id != ?`).bind(id).first()).n;

    if (m === 'DELETE') {
      if (id === me.id) return bad("You can't delete your own account");
      if (target.role === 'procurement' && target.active && await others() === 0) return bad('Keep at least one procurement account');
      await env.DB.batch([
        env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(id),
        env.DB.prepare('DELETE FROM users WHERE id = ?').bind(id),
      ]);
      return json({ ok: true });
    }

    const body = await req.json().catch(() => ({}));
    const sets = [], args = [];
    if (body.name !== undefined) { sets.push('name = ?'); args.push(String(body.name || '').trim().slice(0, 80) || null); }
    let role = target.role;
    if (body.role !== undefined) {
      role = cleanRole(body.role);
      if (!role) return bad('Pick a role');
      if (target.role === 'procurement' && role !== 'procurement' && await others() === 0) return bad('Keep at least one procurement account');
      sets.push('role = ?'); args.push(role);
    }
    if (body.sites !== undefined || body.role !== undefined) {
      sets.push('sites = ?'); args.push(role === 'foreman' ? cleanSites(body.sites ?? (target.sites ? JSON.parse(target.sites) : null)) : null);
    }
    if (body.active !== undefined) {
      const active = body.active ? 1 : 0;
      if (!active && id === me.id) return bad("You can't disable your own account");
      if (!active && target.role === 'procurement' && await others() === 0) return bad('Keep at least one procurement account');
      sets.push('active = ?'); args.push(active);
    }
    let killSessions = body.active === false;
    if (body.password) {
      const pwErr = passwordProblem(body.password);
      if (pwErr) return bad('New password: ' + pwErr.toLowerCase());
      sets.push('password_hash = ?', 'must_change = 1'); args.push(await hashPassword(env, body.password));
      killSessions = true;
    }
    if (!sets.length) return json(publicUser(target));
    const stmts = [env.DB.prepare(`UPDATE users SET ${sets.join(', ')} WHERE id = ?`).bind(...args, id)];
    if (killSessions && id !== me.id) stmts.push(env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(id));
    await env.DB.batch(stmts);
    return json(publicUser(await env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(id).first()));
  }
  return null;
}
