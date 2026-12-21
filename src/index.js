// Procurement Tooling Register - Cloudflare Worker (API) + static assets (public/)
import { authRoutes, userRoutes, currentUser } from './auth.js';

const EDITABLE = [
  'site', 'purchase_date', 'date_raw', 'order_no', 'qty', 'description', 'bay',
  'assigned_to', 'vendor', 'docket', 'serial', 'notes', 'section', 'status',
];
const IMPORT_FIELDS = [
  'purchase_date', 'date_raw', 'order_no', 'qty', 'description', 'bay',
  'assigned_to', 'vendor', 'docket', 'serial', 'notes', 'section',
];
export const STATUSES = ['In service', 'Repair / warranty', 'Lost / stolen', 'Written off', 'Consumable'];

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });
const bad = (msg, status = 400) => json({ error: msg }, status);

// signed-in user for each request (set by the router)
const REQ_USER = new WeakMap();
function userOf(req) {
  const u = REQ_USER.get(req);
  return u ? u.username : (req.headers.get('cf-access-authenticated-user-email') || null);
}

function cleanVal(k, v) {
  if (v === undefined) return undefined;
  if (v === null) return null;
  if (k === 'qty') {
    if (v === '') return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }
  const s = String(v).trim();
  return s === '' ? null : s.slice(0, 2000);
}

async function fingerprint(site, r) {
  const key = [site, r.purchase_date || r.date_raw, r.order_no, r.qty, r.description, r.bay,
    r.assigned_to, r.vendor, r.docket, r.serial]
    .map((x) => String(x ?? '').trim().toUpperCase()).join('|');
  const buf = await crypto.subtle.digest('SHA-1', new TextEncoder().encode(key));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function runBatches(db, stmts, size = 90) {
  for (let i = 0; i < stmts.length; i += size) await db.batch(stmts.slice(i, i + size));
}

// ---------- handlers ----------

async function listSites(env) {
  const { results } = await env.DB.prepare(
    `SELECT site, COUNT(*) AS count, SUM(COALESCE(qty,0)) AS qty,
            COUNT(DISTINCT UPPER(TRIM(bay))) AS bays, MAX(purchase_date) AS last_purchase,
            MAX(updated_at) AS last_updated
       FROM tools GROUP BY site ORDER BY site`
  ).all();
  return json(results);
}

async function listTools(env, url) {
  const site = url.searchParams.get('site');
  const q = url.searchParams.get('q');
  const status = url.searchParams.get('status');
  const where = [], args = [];
  if (site) { where.push('site = ?'); args.push(site); }
  if (status) { where.push('status = ?'); args.push(status); }
  if (q) {
    const cols = ['description', 'serial', 'order_no', 'vendor', 'assigned_to', 'bay', 'docket', 'notes', 'section'];
    where.push('(' + cols.map((c) => `${c} LIKE ?`).join(' OR ') + ')');
    for (const _ of cols) args.push(`%${q}%`);
  }
  let sql = `SELECT * FROM tools`;
  if (where.length) sql += ' WHERE ' + where.join(' AND ');
  sql += ` ORDER BY COALESCE(purchase_date, '0000') DESC, id DESC LIMIT 10000`;
  const { results } = await env.DB.prepare(sql).bind(...args).all();
  return json(results);
}

async function getTool(env, id) {
  const row = await env.DB.prepare('SELECT * FROM tools WHERE id = ?').bind(id).first();
  return row;
}

async function createTool(env, req) {
  const body = await req.json().catch(() => null);
  if (!body) return bad('Invalid JSON');
  const rec = {};
  for (const k of EDITABLE) { const v = cleanVal(k, body[k]); if (v !== undefined) rec[k] = v; }
  if (!rec.site) return bad('Location is required');
  const u = REQ_USER.get(req);
  if (u && u.role === 'foreman' && Array.isArray(u.sites) && u.sites.length
      && !u.sites.some((x) => x.toLowerCase() === rec.site.toLowerCase())) {
    return bad(`Your login can only add tools to: ${u.sites.join(', ')}`, 403);
  }
  if (!rec.description) return bad('Description is required');
  if (rec.status && !STATUSES.includes(rec.status)) return bad('Unknown status');
  const user = userOf(req);
  const cols = Object.keys(rec);
  const row = await env.DB.prepare(
    `INSERT INTO tools (${cols.join(',')}, source, updated_by) VALUES (${cols.map(() => '?').join(',')}, 'manual', ?) RETURNING *`
  ).bind(...cols.map((c) => rec[c]), user).first();
  await env.DB.prepare(`INSERT INTO tool_log (tool_id, site, action, changes, by_user) VALUES (?,?,?,?,?)`)
    .bind(row.id, row.site, 'create', JSON.stringify(rec), user).run();
  return json(row, 201);
}

async function updateTool(env, req, id) {
  let body = await req.json().catch(() => null);
  if (!body) return bad('Invalid JSON');
  const old = await getTool(env, id);
  if (!old) return bad('Not found', 404);
  const u = REQ_USER.get(req);
  if (u && u.role === 'foreman') {
    // foremen may only change a tool's bay and status, within their own locations
    if (Array.isArray(u.sites) && u.sites.length && !u.sites.some((x) => x.toLowerCase() === String(old.site).toLowerCase())) {
      return bad(`Your login can only change tools at: ${u.sites.join(', ')}`, 403);
    }
    body = { bay: body.bay, status: body.status };
  }
  const changes = {};
  for (const k of EDITABLE) {
    const v = cleanVal(k, body[k]);
    if (v === undefined) continue;
    if ((old[k] ?? null) !== v) changes[k] = [old[k] ?? null, v];
  }
  if ('description' in changes && !changes.description[1]) return bad('Description is required');
  if ('site' in changes && !changes.site[1]) return bad('Site is required');
  if ('status' in changes && !STATUSES.includes(changes.status[1])) return bad('Unknown status');
  if (!Object.keys(changes).length) return json(old);
  const user = userOf(req);
  const cols = Object.keys(changes);
  const row = await env.DB.prepare(
    `UPDATE tools SET ${cols.map((c) => `${c} = ?`).join(', ')},
       updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'), updated_by = ?
     WHERE id = ? RETURNING *`
  ).bind(...cols.map((c) => changes[c][1]), user, id).first();
  await env.DB.prepare(`INSERT INTO tool_log (tool_id, site, action, changes, by_user) VALUES (?,?,?,?,?)`)
    .bind(id, row.site, 'update', JSON.stringify(changes), user).run();
  return json(row);
}

async function deleteTool(env, req, id) {
  const old = await getTool(env, id);
  if (!old) return bad('Not found', 404);
  await env.DB.batch([
    env.DB.prepare('DELETE FROM tools WHERE id = ?').bind(id),
    env.DB.prepare(`INSERT INTO tool_log (tool_id, site, action, changes, by_user) VALUES (?,?,?,?,?)`)
      .bind(id, old.site, 'delete', JSON.stringify(old), userOf(req)),
  ]);
  return json({ ok: true });
}

async function toolLog(env, id) {
  const { results } = await env.DB.prepare(
    'SELECT * FROM tool_log WHERE tool_id = ? ORDER BY id DESC LIMIT 200'
  ).bind(id).all();
  return json(results);
}

async function recentLog(env) {
  const { results } = await env.DB.prepare(
    `SELECT l.*, t.description FROM tool_log l LEFT JOIN tools t ON t.id = l.tool_id ORDER BY l.id DESC LIMIT 100`
  ).all();
  return json(results);
}

// body: { filename, mode: 'new'|'replace'|'append', sheets: [{ sheet, site, rows: [...] }] }
async function importSheets(env, req) {
  const body = await req.json().catch(() => null);
  if (!body || !Array.isArray(body.sheets)) return bad('Invalid import payload');
  const mode = ['new', 'replace', 'append'].includes(body.mode) ? body.mode : 'new';
  const user = userOf(req);
  const out = [];

  for (const sh of body.sheets) {
    const site = cleanVal('site', sh.site || sh.sheet);
    if (!site || !Array.isArray(sh.rows)) continue;

    let deleted = 0;
    const existing = new Map(); // fingerprint -> remaining count
    if (mode === 'replace') {
      const r = await env.DB.prepare(`DELETE FROM tools WHERE site = ? AND source = 'import'`).bind(site).run();
      deleted = r.meta?.changes ?? 0;
    } else if (mode === 'new') {
      // ignore rows added by earlier chunks of this same upload
      const skipIds = (Array.isArray(sh.exclude_import_ids) ? sh.exclude_import_ids : []).map(Number).filter(Number.isInteger).slice(0, 50);
      const { results } = await env.DB.prepare(
        `SELECT fingerprint, COUNT(*) AS n FROM tools WHERE site = ? AND fingerprint IS NOT NULL
         ${skipIds.length ? `AND (import_id IS NULL OR import_id NOT IN (${skipIds.map(() => '?').join(',')}))` : ''}
         GROUP BY fingerprint`
      ).bind(site, ...skipIds).all();
      for (const r of results) existing.set(r.fingerprint, r.n);
    }

    const imp = await env.DB.prepare(
      `INSERT INTO imports (filename, sheet, site, mode, created_by) VALUES (?,?,?,?,?) RETURNING id`
    ).bind(cleanVal('x', body.filename), cleanVal('x', sh.sheet), site, mode, user).first();

    const stmts = [];
    let skipped = 0;
    for (const raw of sh.rows) {
      const r = {};
      for (const k of IMPORT_FIELDS) r[k] = cleanVal(k, raw[k]) ?? null;
      if (!r.description) { skipped++; continue; }
      const fp = await fingerprint(site, r);
      const n = existing.get(fp);
      if (n) { existing.set(fp, n - 1); skipped++; continue; }
      stmts.push(env.DB.prepare(
        `INSERT INTO tools (site, ${IMPORT_FIELDS.join(',')}, source, import_id, source_row, fingerprint, updated_by)
         VALUES (?, ${IMPORT_FIELDS.map(() => '?').join(',')}, 'import', ?, ?, ?, ?)`
      ).bind(site, ...IMPORT_FIELDS.map((k) => r[k]), imp.id, Number(raw.source_row) || null, fp, user));
    }
    await runBatches(env.DB, stmts);
    await env.DB.prepare(`UPDATE imports SET inserted = ?, skipped = ?, deleted = ? WHERE id = ?`)
      .bind(stmts.length, skipped, deleted, imp.id).run();
    out.push({ sheet: sh.sheet, site, inserted: stmts.length, skipped, deleted, import_id: imp.id });
  }
  return json({ mode, results: out });
}

async function listImports(env) {
  const { results } = await env.DB.prepare('SELECT * FROM imports ORDER BY id DESC LIMIT 100').all();
  return json(results);
}

async function health(env) {
  if (!env.DB) return bad('No D1 binding named DB on this Worker. Check d1_databases in wrangler.jsonc.', 500);
  const { results } = await env.DB.prepare(`SELECT name FROM sqlite_master WHERE type = 'table'`).all();
  const have = results.map((r) => r.name);
  const missing = ['tools', 'imports', 'tool_log', 'users', 'sessions'].filter((t) => !have.includes(t));
  if (missing.length) return bad(`Database tables missing (${missing.join(', ')}). Run: npx wrangler d1 migrations apply tooling-register --remote`, 500);
  const n = await env.DB.prepare('SELECT COUNT(*) AS n FROM tools').first();
  return json({ ok: true, tools: n.n });
}

// ---------- router ----------

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    const p = url.pathname;
    if (!p.startsWith('/api/')) return env.ASSETS.fetch(req);

    try {
      const m = req.method;
      // CSRF: state-changing calls must be JSON (forces a CORS preflight from other sites)
      if (m !== 'GET' && m !== 'HEAD' && !(req.headers.get('content-type') || '').includes('application/json')) {
        return bad('Requests must be JSON', 415);
      }
      if (p === '/api/health' && m === 'GET') return await health(env);
      if (p.startsWith('/api/auth/')) { const r = await authRoutes(env, req, p); if (r) return r; return bad('Not found', 404); }

      const user = await currentUser(env, req);
      if (user) REQ_USER.set(req, user);
      const role = user?.role || 'viewer';
      const isProc = role === 'procurement';
      const canAdd = isProc || role === 'foreman';
      const denied = () => bad(user ? "Your login doesn't have access to do that" : 'Sign in to do that', user ? 403 : 401);

      if (p === '/api/meta' && m === 'GET') return json({ statuses: STATUSES, user });

      // read only: anyone
      if (p === '/api/sites' && m === 'GET') return await listSites(env);
      if (p === '/api/tools' && m === 'GET') return await listTools(env, url);

      // add: foreman + procurement
      if (p === '/api/tools' && m === 'POST') return canAdd ? await createTool(env, req) : denied();

      // everything else: procurement
      if (p.startsWith('/api/users')) { if (!isProc) return denied(); const r = await userRoutes(env, req, p, user); if (r) return r; return bad('Not found', 404); }
      if (p === '/api/import' && m === 'POST') return isProc ? await importSheets(env, req) : denied();
      if (p === '/api/imports' && m === 'GET') return isProc ? await listImports(env) : denied();
      if (p === '/api/log' && m === 'GET') return isProc ? await recentLog(env) : denied();

      const t = p.match(/^\/api\/tools\/(\d+)(\/log)?$/);
      if (t) {
        const id = Number(t[1]);
        if (!t[2] && m === 'GET') { const r = await getTool(env, id); return r ? json(r) : bad('Not found', 404); }
        if (!t[2] && m === 'PUT' && canAdd) return await updateTool(env, req, id); // foreman: bay + status only (enforced in updateTool)
        if (!isProc) return denied();
        if (t[2] && m === 'GET') return await toolLog(env, id);
        if (!t[2] && m === 'DELETE') return await deleteTool(env, req, id);
      }
      return bad('Not found', 404);
    } catch (e) {
      console.error(e);
      let msg = e.message || 'Server error';
      if (/no such table/i.test(msg)) msg = 'Database tables missing. Run: npx wrangler d1 migrations apply tooling-register --remote';
      if (!env.DB) msg = 'No D1 binding named DB on this Worker. Check d1_databases in wrangler.jsonc.';
      return bad(msg, 500);
    }
  },
};
