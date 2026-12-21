// HenCo Tooling Register: front end (vanilla JS, no build step)
import { parseWorkbook } from './parse.js';

const XLSX_SRC = '/vendor/xlsx.full.min.js'; // SheetJS CE 0.18.5 (Apache-2.0), vendored

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const app = $('#app');
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const icon = (n) => `<svg class="ic" aria-hidden="true"><use href="#i-${n}"/></svg>`;
const debounce = (fn, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };
const isTyping = (el) => el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName));
const fmtNum = (n) => (Number.isInteger(n) ? String(n) : String(Math.round(n * 100) / 100));
const fmtDate = (r) => (r.purchase_date ? `${r.purchase_date.slice(8, 10)}/${r.purchase_date.slice(5, 7)}/${r.purchase_date.slice(0, 4)}` : (r.date_raw || ''));
const fmtISO = (iso) => (iso ? `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}` : '');
const fmtWhen = (iso) => (iso ? new Date(iso).toLocaleString('en-AU', { day: '2-digit', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' }) : '');
const siteHash = (s) => '#/site/' + encodeURIComponent(s);
const statusClass = (s) => 'st-' + String(s || '').toLowerCase().replace(/[^a-z]+/g, '-').replace(/-$/, '');

const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch { /* ignore */ } },
};

const ROLE_LABEL = { procurement: 'Procurement', foreman: 'Foreman', viewer: 'Read only' };
const role = () => state.user?.role || 'viewer';
const isProc = () => role() === 'procurement';
const canAdd = () => role() === 'procurement' || role() === 'foreman';
const FOREMAN_EDITABLE = ['bay', 'status'];

const state = {
  sites: [],
  statuses: [],
  rows: [],          // rows for the open location
  allRows: null,     // cache for cross-location search / export
  site: null,
  q: '',
  status: '',
  collapsed: {},     // `${site}|${bayKey}` -> true
  editing: null,
  user: null,
  needsSetup: false,
  setupKey: false,
  users: [],
  editingUser: null,
  parsed: null,
  filename: null,
};

// ---------------- API ----------------
async function api(path, opts = {}) {
  const init = { method: opts.method || 'GET', headers: {} };
  if (init.method !== 'GET') init.headers['content-type'] = 'application/json';
  if (opts.body !== undefined) init.body = JSON.stringify(opts.body);
  let res;
  try { res = await fetch(path, init); } catch (e) { throw new Error('Network error: ' + e.message); }
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : {}; } catch { /* not JSON */ }
  if (res.redirected && !data) throw new Error('Redirected to a sign-in page. Refresh the page and sign in again.');
  if (!res.ok || data === null) {
    if (data && data.error) {
      if (res.status === 401 && state.user) { state.user = null; applyRole(); }
      throw new Error(data.error);
    }
    const snippet = text.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 180);
    throw new Error(`HTTP ${res.status}${snippet ? ': ' + snippet : ''}`);
  }
  return data;
}

function toast(msg, isErr = false) {
  const t = $('#toast');
  t.innerHTML = icon(isErr ? 'warn' : 'check') + '<span></span>';
  t.lastChild.textContent = msg;
  t.classList.add('show');
  t.classList.toggle('err', isErr);
  clearTimeout(toast._t);
  toast._t = setTimeout(() => t.classList.remove('show'), isErr ? 5000 : 2500);
}

let xlsxPromise;
function loadXLSX() {
  if (window.XLSX) return Promise.resolve(window.XLSX);
  xlsxPromise ||= new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = XLSX_SRC;
    s.onload = () => resolve(window.XLSX);
    s.onerror = () => { xlsxPromise = null; reject(new Error('Could not load the Excel library')); };
    document.head.appendChild(s);
  });
  return xlsxPromise;
}

// ---------------- Theme ----------------
function applyThemeButton() {
  const dark = document.documentElement.dataset.theme === 'dark';
  $('#btnTheme').innerHTML = icon(dark ? 'sun' : 'moon') + `<span>${dark ? 'Light mode' : 'Dark mode'}</span>`;
  $('meta[name=theme-color]').content = dark ? '#0f1318' : '#1e252d';
}
function toggleTheme() {
  const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
  document.documentElement.dataset.theme = next;
  store.set('theme', next);
  applyThemeButton();
}

// ---------------- Bays ----------------
// Normalise bay text so "1", "#1", "Bay 1", "BAY No. 1" land in the same section.
function bayInfo(bay) {
  const s = String(bay ?? '').trim();
  if (!s) return { key: '9|', label: 'No bay', raw: '' };
  const m = s.match(/^(?:bay\s*(?:no\.?)?\s*)?#?\s*(\d+)$/i);
  if (m) return { key: '0|' + m[1].padStart(4, '0'), label: 'Bay ' + Number(m[1]), raw: s };
  if (/^s\s*\/\s*v$/i.test(s)) return { key: '1|SV', label: 'Service vehicles', raw: s };
  return { key: '2|' + s.toUpperCase(), label: s, raw: s };
}

function groupByBay(rows) {
  const map = new Map();
  for (const r of rows) {
    const b = bayInfo(r.bay);
    if (!map.has(b.key)) map.set(b.key, { ...b, rows: [] });
    map.get(b.key).rows.push(r);
  }
  return [...map.values()].sort((a, b) => a.key.localeCompare(b.key, 'en', { numeric: true }));
}

function sortRows(rows) {
  return [...rows].sort((a, b) => (b.purchase_date || '').localeCompare(a.purchase_date || '') || b.id - a.id);
}

function filterRows(rows) {
  let out = rows;
  if (state.status) out = out.filter((r) => r.status === state.status);
  const q = state.q.trim().toLowerCase();
  if (q) {
    const terms = q.split(/\s+/);
    out = out.filter((r) => {
      const hay = [r.description, r.serial, r.order_no, r.vendor, r.assigned_to, r.bay, r.docket, r.notes, r.section, r.date_raw, fmtDate(r)]
        .join(' ').toLowerCase();
      return terms.every((t) => hay.includes(t));
    });
  }
  return out;
}

const qtySum = (rows) => rows.reduce((a, r) => a + (Number(r.qty) || 0), 0);

// ---------------- Data ----------------
async function loadSites() {
  state.sites = await api('/api/sites');
  renderSiteNav();
}
async function loadAll() {
  state.allRows ||= await api('/api/tools');
  return state.allRows;
}
function invalidate() { state.allRows = null; }

function renderSiteNav() {
  const current = state.site;
  $('#siteNav').innerHTML = state.sites.map((s) => `
    <a href="${siteHash(s.site)}" class="${s.site === current ? 'active' : ''}">
      <span>${esc(s.site)}</span><span class="badge">${s.count}</span>
    </a>`).join('') || '<p class="rail-empty">No locations yet. Import the Excel register to start.</p>';
  $('#siteOptions').innerHTML = state.sites.map((s) => `<option value="${esc(s.site)}">`).join('');
}

// ---------------- Router ----------------
async function route() {
  const hash = location.hash || '#/';
  let m;
  state.site = (m = hash.match(/^#\/site\/(.+)$/)) ? decodeURIComponent(m[1]) : null;
  $$('.topnav a').forEach((a) => a.classList.toggle('active',
    (a.dataset.nav === 'home' && (hash === '#/' || hash === '')) || hash === '#/' + a.dataset.nav));
  renderSiteNav();
  state.q = '';
  state.status = '';
  window.scrollTo(0, 0);
  try {
    if (state.site) return await viewSite();
    if (hash === '#/activity') return isProc() ? await viewActivity() : (location.hash = '#/');
    if (hash === '#/users') return isProc() ? await viewUsers() : (location.hash = '#/');
    return await viewHome();
  } catch (e) {
    console.error(e);
    app.innerHTML = `<div class="empty"><strong>Couldn't load that page</strong>${esc(e.message)}</div>`;
  }
}

// ---------------- Home: all locations ----------------
async function viewHome() {
  const total = state.sites.reduce((a, s) => a + s.count, 0);
  app.innerHTML = `
    <div class="page-head">
      <div class="grow"><h1>All locations <span class="count">${total} tools · ${state.sites.length} locations</span></h1></div>
      <button class="btn" id="hExport">${icon('down')}Export all</button>
    </div>
    <div class="toolbar">
      <label class="search">${icon('search')}<input type="search" id="q" placeholder="Search every location: description, serial, order #, person…" autocomplete="off"><kbd>/</kbd></label>
    </div>
    <div id="homeBody"></div>`;
  $('#hExport').onclick = async () => exportRows(sortRows(await loadAll()), 'All locations');
  const body = $('#homeBody');

  const renderCards = () => {
    if (!state.sites.length) {
      body.innerHTML = isProc()
        ? `<div class="empty"><strong>The register is empty</strong>Import the tool register workbook to load the locations.<br>
          <button class="btn btn-accent" id="hImport">${icon('up')}Import Excel</button></div>`
        : `<div class="empty"><strong>The register is empty</strong>Procurement hasn't loaded any locations yet.${state.user ? '' : `<br><button class="btn" id="hLogin">${icon('in')}Sign in</button>`}</div>`;
      if ($('#hImport')) $('#hImport').onclick = openImport;
      if ($('#hLogin')) $('#hLogin').onclick = () => openLogin();
      return;
    }
    body.innerHTML = `<div class="cards">${state.sites.map((s) => `
      <a class="card" href="${siteHash(s.site)}">
        <div class="card-top">${icon('pin')}<span class="card-name">${esc(s.site)}</span></div>
        <div class="card-stats">
          <div><b>${s.count}</b><span>tool lines</span></div>
          <div><b>${fmtNum(s.qty || 0)}</b><span>items</span></div>
          <div><b>${s.bays}</b><span>bays</span></div>
        </div>
        <div class="card-foot">${s.last_purchase ? 'Last purchase ' + fmtISO(s.last_purchase) : 'No purchase dates'}</div>
      </a>`).join('')}</div>`;
  };

  const renderSearch = async () => {
    const rows = filterRows(await loadAll());
    if (!rows.length) { body.innerHTML = `<div class="empty"><strong>No matches</strong>Nothing in any location matches “${esc(state.q)}”.</div>`; return; }
    const bySite = new Map();
    for (const r of sortRows(rows)) { if (!bySite.has(r.site)) bySite.set(r.site, []); bySite.get(r.site).push(r); }
    body.innerHTML = `<p class="muted result-count">${rows.length} match${rows.length === 1 ? '' : 'es'} across ${bySite.size} location${bySite.size === 1 ? '' : 's'}</p>` +
      [...bySite.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([site, srows]) => `
        <section class="site-block">
          <a class="site-title" href="${siteHash(site)}">${icon('pin')}${esc(site)} <span class="count">${srows.length}</span></a>
          ${groupByBay(srows).map((g) => baySection(site, g, { collapsible: false })).join('')}
        </section>`).join('');
  };

  renderCards();
  $('#q').addEventListener('input', debounce((e) => {
    state.q = e.target.value;
    if (state.q.trim()) renderSearch().catch((err) => toast(err.message, true));
    else renderCards();
  }, 150));
}

// ---------------- Location view ----------------
async function viewSite() {
  const site = state.site;
  app.innerHTML = `<div class="page-head"><div class="grow"><h1>${esc(site)}</h1></div></div><div class="loading">Loading…</div>`;
  state.rows = await api('/api/tools?site=' + encodeURIComponent(site));
  if (state.site !== site) return;

  app.innerHTML = `
    <div class="page-head">
      <div class="grow">
        <div class="eyebrow">${icon('pin')}Location</div>
        <h1>${esc(site)} <span class="count" id="siteCount"></span></h1>
      </div>
      <button class="btn" id="sExport">${icon('down')}Export</button>
      <button class="btn btn-accent need-add" id="sAdd">${icon('plus')}Add tool</button>
    </div>
    <div class="toolbar">
      <label class="search">${icon('search')}<input type="search" id="q" placeholder="Search this location…" autocomplete="off"><kbd>/</kbd></label>
      <select id="statusFilter" class="status-select"><option value="">All statuses</option>${state.statuses.map((s) => `<option>${esc(s)}</option>`).join('')}</select>
      <span class="grow"></span>
      <button class="btn btn-ghost btn-sm" id="toggleAll">Collapse all</button>
    </div>
    <div class="bay-chips" id="bayChips"></div>
    <div id="bays"></div>`;

  $('#sAdd').onclick = () => openTool(null, { site });
  $('#sExport').onclick = () => exportRows(sortRows(filterRows(state.rows)), site);
  $('#q').addEventListener('input', debounce((e) => { state.q = e.target.value; renderBays(); }, 120));
  $('#statusFilter').addEventListener('change', (e) => { state.status = e.target.value; renderBays(); });
  $('#toggleAll').onclick = () => {
    const groups = groupByBay(state.rows);
    const anyOpen = groups.some((g) => !state.collapsed[site + '|' + g.key]);
    for (const g of groups) state.collapsed[site + '|' + g.key] = anyOpen;
    renderBays();
  };

  const bays = groupByBay(state.rows);
  $('#bayOptions').innerHTML = bays.filter((b) => b.raw).map((b) => `<option value="${esc(b.raw)}">`).join('');
  $('#vendorOptions').innerHTML = [...new Set(state.rows.map((r) => r.vendor).filter(Boolean))].sort().map((v) => `<option value="${esc(v)}">`).join('');
  renderBays();
}

function renderBays() {
  const site = state.site;
  const rows = filterRows(state.rows);
  const groups = groupByBay(sortRows(rows));
  const searching = !!(state.q.trim() || state.status);
  $('#siteCount').textContent = `${rows.length}${searching ? ' of ' + state.rows.length : ''} tools · ${fmtNum(qtySum(rows))} items · ${groups.length} bay${groups.length === 1 ? '' : 's'}`;

  $('#bayChips').innerHTML = groups.length > 1 ? groups.map((g) =>
    `<a href="#bay-${encodeURIComponent(g.key)}" data-jump="${esc(g.key)}">${esc(g.label)} <span>${g.rows.length}</span></a>`).join('') : '';

  const anyOpen = groups.some((g) => !state.collapsed[site + '|' + g.key]);
  $('#toggleAll').textContent = anyOpen ? 'Collapse all' : 'Expand all';

  const box = $('#bays');
  if (!state.rows.length) {
    box.innerHTML = `<div class="empty"><strong>No tools at ${esc(site)} yet</strong>Add one, or import this location's sheet from the Excel register.<br>
      <button class="btn btn-accent need-add" data-add-bay="">${icon('plus')}Add tool</button></div>`;
    return;
  }
  if (!rows.length) { box.innerHTML = `<div class="empty"><strong>No matches</strong>Nothing at ${esc(site)} matches that search.</div>`; return; }
  box.innerHTML = groups.map((g) => baySection(site, g, { collapsible: true, open: searching || !state.collapsed[site + '|' + g.key] })).join('');
}

function baySection(site, g, { collapsible, open = true }) {
  const people = [...new Set(g.rows.map((r) => r.assigned_to).filter(Boolean))];
  const who = people.length ? people.slice(0, 3).join(', ') + (people.length > 3 ? ` +${people.length - 3}` : '') : '';
  return `
  <section class="bay ${open ? '' : 'closed'}" id="bay-${encodeURIComponent(g.key)}" data-key="${esc(g.key)}" data-site="${esc(site)}">
    <header class="bay-head" ${collapsible ? 'data-toggle' : ''}>
      ${collapsible ? `<span class="chev">${icon('chev')}</span>` : ''}
      <h2>${esc(g.label)}</h2>
      ${g.raw && g.raw !== g.label ? `<span class="bay-raw">${esc(g.raw)}</span>` : ''}
      <span class="bay-meta hide-xs">${g.rows.length} line${g.rows.length === 1 ? '' : 's'} · ${fmtNum(qtySum(g.rows))} items${who ? ' · ' + esc(who) : ''}</span>
      <span class="grow"></span>
      <button class="btn btn-sm btn-ghost bay-add need-add" data-add-bay="${esc(g.raw)}" data-add-site="${esc(site)}" title="Add a tool to ${esc(g.label)}">${icon('plus')}<span class="hide-sm">Add</span></button>
    </header>
    <div class="bay-body">
      <table class="data dense bay-table">
        <colgroup><col class="c-date hide-sm"><col class="c-qty"><col class="c-desc"><col class="c-who hide-md"><col class="c-order hide-md"><col class="c-vendor hide-lg"><col class="c-serial hide-sm"><col class="c-status"></colgroup>
        <thead><tr>
          <th class="hide-sm">Date</th><th class="num c-qty">Qty</th><th>Description</th><th class="hide-md">Assigned to</th>
          <th class="hide-md">Order / docket</th><th class="hide-lg">Vendor</th><th class="hide-sm">Serial / code</th><th>Status</th>
        </tr></thead>
        <tbody>${g.rows.map(rowHtml).join('')}</tbody>
      </table>
    </div>
  </section>`;
}

function rowHtml(r) {
  return `<tr class="clickable" data-id="${r.id}">
    <td class="nowrap muted hide-sm">${esc(fmtDate(r))}</td>
    <td class="num c-qty">${r.qty ?? ''}</td>
    <td class="desc"><strong>${esc(r.description)}</strong>${r.section ? `<span class="tag">${esc(r.section)}</span>` : ''}
      ${r.notes ? `<span class="sub">${esc(r.notes)}</span>` : ''}
      <span class="sub show-md">${[r.assigned_to, r.order_no].filter(Boolean).map(esc).join(' · ')}</span>
      <span class="sub show-sm">${[fmtDate(r), r.serial].filter(Boolean).map(esc).join(' · ')}</span></td>
    <td class="hide-md">${esc(r.assigned_to)}</td>
    <td class="hide-md">${esc(r.order_no)}${r.docket ? `<span class="sub">${esc(r.docket)}</span>` : ''}</td>
    <td class="hide-lg">${esc(r.vendor)}</td>
    <td class="hide-sm mono">${esc(r.serial)}</td>
    <td><span class="status ${statusClass(r.status)}">${esc(r.status)}</span></td>
  </tr>`;
}

// ---------------- Activity ----------------
async function viewActivity() {
  app.innerHTML = `<div class="page-head"><div class="grow"><h1>Activity</h1></div></div><div class="loading">Loading…</div>`;
  const [imports, log] = await Promise.all([api('/api/imports'), api('/api/log')]);
  app.innerHTML = `
    <div class="page-head"><div class="grow"><h1>Activity</h1></div></div>
    <h2 class="section-h">Recent changes</h2>
    <div class="list"><ul class="history big">${log.map(logLine).join('') || '<li class="muted">No changes yet.</li>'}</ul></div>
    <h2 class="section-h">Imports</h2>
    <div class="list"><table class="data dense">
      <thead><tr><th>When</th><th>File</th><th>Sheet → location</th><th>Mode</th><th class="num">Added</th><th class="num">Skipped</th><th class="num">Removed</th><th class="hide-sm">By</th></tr></thead>
      <tbody>${imports.map((i) => `<tr>
        <td class="nowrap">${esc(fmtWhen(i.created_at))}</td><td>${esc(i.filename)}</td>
        <td>${esc(i.sheet)} → <a href="${siteHash(i.site)}">${esc(i.site)}</a></td><td>${esc(i.mode)}</td>
        <td class="num">${i.inserted ?? ''}</td><td class="num">${i.skipped ?? ''}</td><td class="num">${i.deleted ?? ''}</td>
        <td class="hide-sm">${esc(i.created_by ?? '')}</td></tr>`).join('') || '<tr><td colspan="8" class="muted">No imports yet.</td></tr>'}</tbody>
    </table></div>`;
}

const LABELS = { purchase_date: 'date', date_raw: 'date text', order_no: 'order #', assigned_to: 'assigned to', site: 'location' };
function logLine(l) {
  let detail = '';
  try {
    const c = JSON.parse(l.changes || '{}');
    if (l.action === 'update') {
      detail = Object.entries(c).map(([k, [a, b]]) =>
        `<span class="chg"><b>${esc(LABELS[k] || k)}</b> ${esc(a ?? '—')} → ${esc(b ?? '—')}</span>`).join(' ');
    } else detail = esc(c.description || l.description || '');
  } catch { /* ignore */ }
  const what = l.description && l.action === 'update' ? `<strong>${esc(l.description)}</strong> ` : '';
  return `<li><span class="act act-${esc(l.action)}">${esc(l.action)}</span>
    <div><div>${what}${detail}</div>
    <span class="sub">${esc(fmtWhen(l.at))}${l.site ? ' · ' + esc(l.site) : ''}${l.by_user ? ' · ' + esc(l.by_user) : ''}</span></div></li>`;
}

// ---------------- Add / edit ----------------
function openTool(row, defaults = {}) {
  const mySitesFor = role() === 'foreman' && state.user.sites?.length ? state.user.sites : null;
  // foreman editing an existing tool: only bay + status, and only at their own locations
  const bayOnly = !!row && role() === 'foreman' && (!mySitesFor || mySitesFor.some((x) => x.toLowerCase() === String(row.site).toLowerCase()));
  const readOnly = row ? !isProc() && !bayOnly : !canAdd();
  if (!row && readOnly) { openLogin('Sign in to add tools.'); return; }
  state.editing = row || null;
  const f = $('#toolForm');
  f.reset();
  f.status.innerHTML = state.statuses.map((s) => `<option>${esc(s)}</option>`).join('');
  const mySites = role() === 'foreman' && state.user.sites?.length ? state.user.sites : null;
  let site = defaults.site || state.site || '';
  if (mySites && !mySites.some((x) => x.toLowerCase() === site.toLowerCase())) site = mySites.length === 1 ? mySites[0] : '';
  const today = new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  const data = row || { status: 'In service', qty: 1, purchase_date: today, ...defaults, site };
  for (const el of f.elements) {
    if (el.name && el.name in data) el.value = data[el.name] ?? '';
    if (el.name) el.disabled = readOnly || (bayOnly && !FOREMAN_EDITABLE.includes(el.name));
  }
  if (row) $('#bayOptions').innerHTML = groupByBay(state.rows.filter((r) => r.site === row.site)).filter((b) => b.raw).map((b) => `<option value="${esc(b.raw)}">`).join('');
  $('#siteOptions').innerHTML = (mySites || state.sites.map((x) => x.site)).map((x) => `<option value="${esc(x)}">`).join('');
  $('#toolForm').classList.toggle('readonly', readOnly || bayOnly);
  $('#toolForm').classList.toggle('bay-only', bayOnly);
  $('#toolTitle').textContent = row ? (readOnly ? 'Tool details' : bayOnly ? 'Update bay or status' : 'Edit tool') : 'Add tool';
  $('#btnDelete').hidden = !row || !isProc();
  $('#btnSave').hidden = readOnly;
  $('#btnCancel').textContent = readOnly ? 'Close' : 'Cancel';
  $('#toolMeta').textContent = row
    ? `${row.source === 'import' ? `Imported from sheet row ${row.source_row ?? '?'}` : 'Added in the app'}${row.date_raw && !row.purchase_date ? ` · original date text “${row.date_raw}”` : ''} · updated ${fmtWhen(row.updated_at)}${row.updated_by ? ' by ' + row.updated_by : ''}`
    : (mySites ? `Your login can add tools to: ${mySites.join(', ')}` : '');
  if (bayOnly) $('#toolMeta').textContent = 'Foreman access: you can change the bay and status. Ask procurement to change anything else.';
  const hb = $('#historyBox');
  hb.hidden = !row || !isProc(); hb.open = false;
  $('#history').innerHTML = '';
  if (row && isProc()) api(`/api/tools/${row.id}/log`).then((log) => {
    $('#history').innerHTML = log.map(logLine).join('') || '<li class="muted">No changes since it was added.</li>';
  }).catch(() => {});
  $('#dlgTool').showModal();
  if (bayOnly) { f.bay.focus(); f.bay.select(); }
  else if (!readOnly) (row ? f.description : (data.site ? f.description : f.site)).focus();
}

async function saveTool(ev) {
  ev.preventDefault();
  const f = $('#toolForm');
  const body = {};
  for (const el of f.elements) if (el.name) body[el.name] = el.value;
  if (body.purchase_date) body.date_raw = ''; // a real date replaces the old text
  else delete body.date_raw;
  const editing = state.editing;
  // double-check the serial when adding a tool, or when its serial is being changed
  const serialChanged = !editing || (isProc() && (editing.serial || '') !== body.serial.trim());
  if (serialChanged && !(await confirmSerial(body))) { f.serial.focus(); f.serial.select(); return; }
  $('#btnSave').disabled = true;
  try {
    if (editing) await api(`/api/tools/${editing.id}`, { method: 'PUT', body: isProc() ? body : { bay: body.bay, status: body.status } });
    else await api('/api/tools', { method: 'POST', body });
    $('#dlgTool').close();
    toast(editing ? 'Saved' : 'Tool added');
    invalidate();
    await loadSites();
    if (!editing && body.site !== state.site) location.hash = siteHash(body.site.trim());
    else await refreshView();
  } catch (e) { toast(e.message, true); } finally { $('#btnSave').disabled = false; }
}

async function deleteTool() {
  const r = state.editing;
  if (!r || !confirm(`Delete this tool from the register?\n\n${r.description}\n\nIt stays in the activity log.`)) return;
  try {
    await api(`/api/tools/${r.id}`, { method: 'DELETE' });
    $('#dlgTool').close();
    toast('Deleted');
    invalidate();
    await loadSites();
    await refreshView();
  } catch (e) { toast(e.message, true); }
}

async function refreshView() {
  if (state.site) {
    const keepQ = state.q, keepS = state.status, y = scrollY;
    state.rows = await api('/api/tools?site=' + encodeURIComponent(state.site));
    state.q = keepQ; state.status = keepS;
    renderBays();
    scrollTo(0, y);
  } else if (location.hash === '#/activity') await viewActivity();
  else await viewHome();
}

// ---------------- Import ----------------
function openImport() {
  if (!isProc()) return;
  state.parsed = null;
  $('#fileInput').value = '';
  $('#fileLabel').textContent = 'Choose or drop the .xlsx file';
  $('#importSheets').hidden = true;
  $('#importResult').hidden = true;
  $('#preview').hidden = true;
  $('#btnDoImport').disabled = true;
  $('#btnDoImport').textContent = 'Import';
  $('#dlgImport').showModal();
  loadXLSX().catch((e) => toast(e.message, true));
}

async function readFile(file) {
  if (!file) return;
  $('#fileLabel').textContent = 'Reading ' + file.name + '…';
  $('#importResult').hidden = true;
  try {
    const XLSX = await loadXLSX();
    state.parsed = parseWorkbook(XLSX, new Uint8Array(await file.arrayBuffer()));
    state.filename = file.name;
    $('#fileLabel').textContent = file.name;
    renderImportSheets();
  } catch (e) {
    console.error(e);
    $('#fileLabel').textContent = 'Choose or drop the .xlsx file';
    toast('Could not read that file: ' + e.message, true);
  }
}

function renderImportSheets() {
  const counts = Object.fromEntries(state.sites.map((s) => [s.site, s.count]));
  $('#sheetTable tbody').innerHTML = state.parsed.map((s, i) => {
    const site = s.sheet.trim();
    const pre = s.rows.length && (state.sites.length ? counts[site] !== undefined : site === 'Procurement S.A.');
    return `<tr data-i="${i}">
      <td><input type="checkbox" class="chk" ${s.rows.length ? '' : 'disabled'} ${pre ? 'checked' : ''}></td>
      <td>${esc(s.sheet)}${s.hidden ? ' <span class="muted">(hidden)</span>' : ''}</td>
      <td><input type="text" class="site-name" value="${esc(site)}"></td>
      <td class="num">${s.rows.length}</td>
      <td class="num">${counts[site] ?? '—'}</td>
      <td class="right"><button type="button" class="btn btn-sm btn-ghost" data-preview="${i}">Preview</button></td>
    </tr>`;
  }).join('');
  $('#importSheets').hidden = false;
  updateImportBtn();
}

function selectedSheets() {
  return $$('#sheetTable tbody tr').filter((tr) => $('.chk', tr).checked).map((tr) => {
    const s = state.parsed[+tr.dataset.i];
    return { sheet: s.sheet, site: $('.site-name', tr).value.trim() || s.sheet.trim(), rows: s.rows };
  });
}

function updateImportBtn() {
  const sel = selectedSheets();
  const n = sel.reduce((a, s) => a + s.rows.length, 0);
  const btn = $('#btnDoImport');
  btn.disabled = !sel.length;
  btn.textContent = sel.length ? `Import ${n} rows from ${sel.length} sheet${sel.length > 1 ? 's' : ''}` : 'Import';
}

function showPreview(i) {
  const s = state.parsed[i];
  const groups = groupByBay(s.rows);
  const p = $('#preview');
  p.innerHTML = `<h3 class="preview-h">Preview: ${esc(s.sheet)} <span class="muted">${s.rows.length} rows in ${groups.length} bay${groups.length === 1 ? '' : 's'}</span></h3>
    <div class="list scroll"><table class="data dense"><thead><tr><th>Row</th><th>Bay</th><th>Date</th><th class="num">Qty</th><th>Description</th><th>Assigned to</th><th>Order #</th><th>Serial</th></tr></thead>
    <tbody>${s.rows.slice(0, 25).map((r) => `<tr><td class="muted">${r.source_row}</td><td>${esc(bayInfo(r.bay).label)}</td><td class="nowrap">${esc(fmtDate(r))}</td>
      <td class="num">${r.qty ?? ''}</td><td>${esc(r.description)}</td><td>${esc(r.assigned_to)}</td><td>${esc(r.order_no)}</td><td>${esc(r.serial)}</td></tr>`).join('')}</tbody></table></div>`;
  p.hidden = false;
}

async function doImport() {
  const sheets = selectedSheets();
  if (!sheets.length) return;
  const mode = $('input[name=mode]:checked').value;
  if (mode === 'replace' && !confirm(`Replace removes earlier imported rows for: ${sheets.map((s) => s.site).join(', ')}.\n\nTools added in the app are kept. Continue?`)) return;
  const btn = $('#btnDoImport');
  btn.disabled = true;
  btn.textContent = 'Importing…';
  try {
    const results = [];
    const CHUNK = 150;
    for (const s of sheets) {
      const total = { sheet: s.sheet, site: s.site, inserted: 0, skipped: 0, deleted: 0 };
      const importIds = [];
      for (let i = 0; i < s.rows.length; i += CHUNK) {
        btn.textContent = `Importing ${s.site} (${Math.min(i + CHUNK, s.rows.length)}/${s.rows.length})…`;
        // only the first chunk of a sheet may replace; later chunks append (replace) or dedupe (new)
        const m = mode === 'replace' && i > 0 ? 'append' : mode;
        const r = await api('/api/import', { method: 'POST', body: { filename: state.filename, mode: m, sheets: [{ ...s, rows: s.rows.slice(i, i + CHUNK), exclude_import_ids: importIds }] } });
        const x = r.results[0] || {};
        if (x.import_id) importIds.push(x.import_id);
        total.inserted += x.inserted || 0; total.skipped += x.skipped || 0; total.deleted += x.deleted || 0;
      }
      results.push(total);
    }
    const box = $('#importResult');
    box.innerHTML = `<b>Import complete</b><ul>${results.map((r) =>
      `<li>${esc(r.sheet)} → <a href="${siteHash(r.site)}">${esc(r.site)}</a>: ${r.inserted} added${r.skipped ? `, ${r.skipped} already in the register` : ''}${r.deleted ? `, ${r.deleted} old rows removed` : ''}</li>`).join('')}</ul>`;
    box.hidden = false;
    invalidate();
    await loadSites();
    renderImportSheets();
    if (!state.site && sheets.length === 1) location.hash = siteHash(sheets[0].site);
    else await refreshView();
  } catch (e) {
    toast('Import failed: ' + e.message, true);
  } finally { updateImportBtn(); }
}

// ---------------- Export ----------------
async function exportRows(rows, name) {
  try {
    const XLSX = await loadXLSX();
    const data = rows.map((r) => ({
      Location: r.site,
      Bay: r.bay ?? '',
      Date: r.purchase_date ? new Date(r.purchase_date + 'T00:00:00') : (r.date_raw || ''),
      'Order #': r.order_no ?? '',
      Qty: r.qty ?? '',
      Description: r.description,
      'Assigned to': r.assigned_to ?? '',
      'Vendor / supplier': r.vendor ?? '',
      'Delivery docket #': r.docket ?? '',
      'Serial / engraved code': r.serial ?? '',
      Status: r.status,
      Section: r.section ?? '',
      Notes: r.notes ?? '',
    }));
    data.sort((a, b) => a.Location.localeCompare(b.Location) || bayInfo(a.Bay).key.localeCompare(bayInfo(b.Bay).key, 'en', { numeric: true }));
    const ws = XLSX.utils.json_to_sheet(data, { cellDates: true, dateNF: 'dd/mm/yyyy' });
    ws['!cols'] = [16, 10, 11, 11, 5, 60, 22, 24, 16, 22, 16, 18, 30].map((w) => ({ wch: w }));
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, name.replace(/[\\/?*[\]:]/g, ' ').slice(0, 31));
    XLSX.writeFile(wb, `Tooling Register - ${name.replace(/[^\w .-]/g, '')} - ${new Date().toISOString().slice(0, 10)}.xlsx`);
  } catch (e) { toast(e.message, true); }
}

// ---------------- Wire up ----------------
function bind() {
  window.addEventListener('hashchange', route);
  $('#btnAdd').onclick = () => openTool(null, state.site ? { site: state.site } : {});
  $('#btnImport').onclick = openImport;
  $('#btnTheme').onclick = toggleTheme;
  $('#toolForm').addEventListener('submit', saveTool);
  $('#btnDelete').onclick = deleteTool;
  $$('[data-close]').forEach((b) => b.addEventListener('click', () => b.closest('dialog').close()));

  app.addEventListener('click', (e) => {
    const add = e.target.closest('[data-add-bay]');
    if (add) { e.stopPropagation(); openTool(null, { site: add.dataset.addSite || state.site || '', bay: add.dataset.addBay }); return; }
    const tog = e.target.closest('[data-toggle]');
    if (tog) {
      const sec = tog.closest('.bay');
      const k = sec.dataset.site + '|' + sec.dataset.key;
      state.collapsed[k] = !sec.classList.contains('closed');
      sec.classList.toggle('closed', state.collapsed[k]);
      const groups = groupByBay(state.rows);
      $('#toggleAll').textContent = groups.some((g) => !state.collapsed[state.site + '|' + g.key]) ? 'Collapse all' : 'Expand all';
      return;
    }
    const jump = e.target.closest('[data-jump]');
    if (jump) {
      e.preventDefault();
      const sec = document.getElementById('bay-' + encodeURIComponent(jump.dataset.jump));
      if (sec) {
        state.collapsed[state.site + '|' + jump.dataset.jump] = false;
        sec.classList.remove('closed');
        sec.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
      return;
    }
    const tr = e.target.closest('tr[data-id]');
    if (tr) {
      const id = +tr.dataset.id;
      const row = state.rows.find((r) => r.id === id) || state.allRows?.find((r) => r.id === id);
      if (row) openTool(row);
    }
  });

  // import dialog
  $('#fileInput').addEventListener('change', (e) => readFile(e.target.files[0]));
  const dz = $('#dropzone');
  dz.addEventListener('dragover', (e) => { e.preventDefault(); dz.classList.add('over'); });
  dz.addEventListener('dragleave', () => dz.classList.remove('over'));
  dz.addEventListener('drop', (e) => { e.preventDefault(); dz.classList.remove('over'); readFile(e.dataTransfer.files[0]); });
  $('#importSheets').addEventListener('change', (e) => {
    if (e.target.id === 'chkAll') $$('#sheetTable .chk:not(:disabled)').forEach((c) => (c.checked = e.target.checked));
    updateImportBtn();
  });
  $('#importSheets').addEventListener('click', (e) => {
    const b = e.target.closest('[data-preview]');
    if (b) showPreview(+b.dataset.preview);
  });
  $('#btnDoImport').onclick = doImport;
  bindAuth();

  document.addEventListener('keydown', (e) => {
    if (document.querySelector('dialog[open]') || isTyping(e.target) || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === '/') { const q = $('#q'); if (q) { e.preventDefault(); q.focus(); } }
    if ((e.key === 'n' || e.key === 'N') && canAdd()) { e.preventDefault(); $('#btnAdd').click(); }
  });
}

async function init() {
  bind();
  applyThemeButton();
  try {
    await api('/api/health');
    const [meta, me] = await Promise.all([api('/api/meta'), api('/api/auth/me')]);
    state.statuses = meta.statuses;
    state.user = me.user;
    state.needsSetup = me.needs_setup;
    state.setupKey = me.setup_key_required;
    applyRole();
    await loadSites();
  } catch (e) {
    toast('Could not load the register: ' + e.message, true);
  }
  route();
  if (state.needsSetup) openLogin();
  else if (state.user?.must_change) openPassword(true);
}

init();


// ---------------- Logins ----------------
function applyRole() {
  const r = role();
  document.body.dataset.role = r;
  const acc = $('#account');
  if (state.user) {
    const u = state.user;
    acc.innerHTML = `
      <div class="who">${icon('user')}<div><b>${esc(u.name || u.username)}</b><span class="role-tag role-${r}">${esc(ROLE_LABEL[r])}</span></div></div>
      <button class="rail-btn" id="btnPw">${icon('key')}<span>Change password</span></button>
      <button class="rail-btn" id="btnLogout">${icon('out')}<span>Sign out</span></button>`;
    $('#btnPw').onclick = () => openPassword(false);
    $('#btnLogout').onclick = logout;
  } else {
    acc.innerHTML = `
      <div class="who viewer">${icon('eye')}<div><b>Read only</b><span>Sign in to add or edit</span></div></div>
      <button class="rail-btn" id="btnSignIn">${icon('in')}<span>Sign in</span></button>`;
    $('#btnSignIn').onclick = () => openLogin();
  }
}

function openLogin(reason) {
  const f = $('#loginForm');
  f.reset();
  const setup = state.needsSetup;
  f.classList.toggle('setup', setup);
  f.classList.toggle('needs-key', setup && state.setupKey);
  f.name.required = false;
  f.setup_key.required = setup && state.setupKey;
  f.password.autocomplete = setup ? 'new-password' : 'current-password';
  $('#loginTitle').textContent = setup ? 'Create the first procurement login' : 'Sign in';
  $('#loginHint').textContent = setup
    ? 'No logins exist yet. This account gets full procurement access, and you can add foremen and other procurement staff from the Users page.'
    : (reason || 'Procurement and foremen sign in to add or change tools. Anyone can view the register without signing in.');
  $('#btnLogin span').textContent = setup ? 'Create login' : 'Sign in';
  $('#loginError').hidden = true;
  $('#dlgLogin').showModal();
  (setup ? f.name : f.username).focus();
}

async function submitLogin(ev) {
  ev.preventDefault();
  const f = $('#loginForm');
  const body = { username: f.username.value, password: f.password.value, name: f.name.value, setup_key: f.setup_key.value };
  const err = $('#loginError');
  err.hidden = true;
  $('#btnLogin').disabled = true;
  try {
    const r = await api(state.needsSetup ? '/api/auth/setup' : '/api/auth/login', { method: 'POST', body });
    state.user = r.user;
    state.needsSetup = false;
    $('#dlgLogin').close();
    applyRole();
    toast(`Signed in as ${r.user.name || r.user.username}`);
    route();
    if (r.user.must_change) openPassword(true);
  } catch (e) {
    err.textContent = e.message;
    err.hidden = false;
  } finally { $('#btnLogin').disabled = false; }
}

async function logout() {
  try { await api('/api/auth/logout', { method: 'POST' }); } catch { /* ignore */ }
  state.user = null;
  applyRole();
  toast('Signed out');
  if (location.hash === '#/activity' || location.hash === '#/users') location.hash = '#/';
  else route();
}

function openPassword(forced) {
  const f = $('#passwordForm');
  f.reset();
  $('#pwHint').textContent = forced ? 'You signed in with a temporary password. Choose your own password to continue.' : '';
  $('#pwHint').hidden = !forced;
  $('#pwError').hidden = true;
  $('#dlgPassword').showModal();
  f.current.focus();
}

async function submitPassword(ev) {
  ev.preventDefault();
  const f = $('#passwordForm');
  const err = $('#pwError');
  err.hidden = true;
  if (f.password.value !== f.password2.value) { err.textContent = "The new passwords don't match"; err.hidden = false; return; }
  try {
    await api('/api/auth/password', { method: 'POST', body: { current: f.current.value, password: f.password.value } });
    if (state.user) state.user.must_change = false;
    $('#dlgPassword').close();
    toast('Password changed');
  } catch (e) { err.textContent = e.message; err.hidden = false; }
}

// ---------------- Users (procurement) ----------------
async function viewUsers() {
  app.innerHTML = `<div class="page-head"><div class="grow"><h1>Users</h1></div></div><div class="loading">Loading…</div>`;
  state.users = await api('/api/users');
  const u = state.users;
  app.innerHTML = `
    <div class="page-head">
      <div class="grow"><h1>Users <span class="count">${u.filter((x) => x.active).length} active</span></h1></div>
      <button class="btn btn-accent" id="uAdd">${icon('plus')}Add user</button>
    </div>
    <p class="muted page-note">Procurement has full access. Foremen can add tools only, and can be limited to certain locations. Anyone who isn't signed in can view the register but not change it.</p>
    <div class="list"><table class="data">
      <thead><tr><th>Name</th><th>Username</th><th>Access</th><th class="hide-md">Locations</th><th class="hide-sm">Last sign-in</th><th></th></tr></thead>
      <tbody>${u.map((x) => `<tr class="clickable ${x.active ? '' : 'inactive'}" data-user="${x.id}">
        <td><strong>${esc(x.name || x.username)}</strong>${x.id === state.user.id ? ' <span class="muted">(you)</span>' : ''}</td>
        <td class="mono">${esc(x.username)}</td>
        <td><span class="role-tag role-${x.role}">${esc(ROLE_LABEL[x.role] || x.role)}</span>${x.active ? '' : ' <span class="muted">disabled</span>'}${x.must_change && x.active ? ' <span class="muted">· temp password</span>' : ''}</td>
        <td class="hide-md">${x.role === 'foreman' ? (x.sites?.length ? esc(x.sites.join(', ')) : '<span class="muted">Any</span>') : '<span class="muted">All</span>'}</td>
        <td class="hide-sm muted">${x.last_login ? esc(fmtWhen(x.last_login)) : 'Never'}</td>
        <td class="right"><span class="muted">Edit</span></td>
      </tr>`).join('')}</tbody>
    </table></div>`;
  $('#uAdd').onclick = () => openUser(null);
  $$('tr[data-user]').forEach((tr) => tr.addEventListener('click', () => openUser(state.users.find((x) => x.id === +tr.dataset.user))));
}

function openUser(u) {
  state.editingUser = u || null;
  const f = $('#userForm');
  f.reset();
  f.classList.toggle('editing', !!u);
  $('#userTitle').textContent = u ? `Edit ${u.name || u.username}` : 'Add user';
  f.name.value = u?.name || '';
  f.username.value = u?.username || '';
  f.username.disabled = !!u;
  $$('input[name=role]', f).forEach((r) => (r.checked = r.value === (u?.role || 'foreman')));
  f.active.checked = u ? u.active : true;
  f.password.required = !u;
  f.password.placeholder = u ? 'Leave blank to keep their password' : "They'll be asked to change it";
  $('#userPwLabel').textContent = u ? 'Reset password (optional)' : 'Temporary password *';
  const chosen = new Set((u?.sites || []).map((x) => x.toLowerCase()));
  const names = [...new Set([...state.sites.map((x) => x.site), ...(u?.sites || [])])].sort();
  $('#userSites').innerHTML = names.map((n) => `<label><input type="checkbox" value="${esc(n)}" ${chosen.has(n.toLowerCase()) ? 'checked' : ''}> ${esc(n)}</label>`).join('')
    || '<span class="muted">No locations yet. Import the register first, or leave as any.</span>';
  $('#btnUserDelete').hidden = !u || u.id === state.user.id;
  $('#userError').hidden = true;
  syncRolePick();
  $('#dlgUser').showModal();
  (u ? f.name : f.name).focus();
}

function syncRolePick() {
  const f = $('#userForm');
  f.classList.toggle('is-foreman', $('input[name=role]:checked', f)?.value === 'foreman');
}

async function submitUser(ev) {
  ev.preventDefault();
  const f = $('#userForm');
  const u = state.editingUser;
  const body = {
    name: f.name.value,
    role: $('input[name=role]:checked', f).value,
    sites: $$('#userSites input:checked').map((c) => c.value),
  };
  if (!u) { body.username = f.username.value; body.password = f.password.value; }
  else {
    body.active = f.active.checked;
    if (f.password.value) body.password = f.password.value;
  }
  const err = $('#userError');
  err.hidden = true;
  try {
    if (u) await api(`/api/users/${u.id}`, { method: 'PUT', body });
    else await api('/api/users', { method: 'POST', body });
    $('#dlgUser').close();
    toast(u ? 'User saved' : `Login created for ${body.username}`);
    if (u && u.id === state.user.id) { const me = await api('/api/auth/me'); state.user = me.user; applyRole(); }
    viewUsers();
  } catch (e) { err.textContent = e.message; err.hidden = false; }
}

async function deleteUser() {
  const u = state.editingUser;
  if (!u || !confirm(`Delete the login for ${u.name || u.username}?\n\nTheir past changes stay in the activity log. To block them temporarily, untick "Account active" instead.`)) return;
  try {
    await api(`/api/users/${u.id}`, { method: 'DELETE' });
    $('#dlgUser').close();
    toast('User deleted');
    viewUsers();
  } catch (e) { $('#userError').textContent = e.message; $('#userError').hidden = false; }
}

function bindAuth() {
  $('#loginForm').addEventListener('submit', submitLogin);
  $('#passwordForm').addEventListener('submit', submitPassword);
  $('#userForm').addEventListener('submit', submitUser);
  $('#userForm').addEventListener('change', (e) => { if (e.target.name === 'role') syncRolePick(); });
  $('#btnUserDelete').onclick = deleteUser;
}


// ---------------- Serial number check ----------------
const NO_SERIAL = /^(n\/?a|n\/?r|nil|none|not required|tba|t\.b\.a\.?|-+)$/i;

function serialHtml(serial) {
  // one box per character, easy-to-confuse characters highlighted
  return [...serial].map((c) => {
    if (c === ' ') return '<span class="sc sp"></span>';
    const tricky = /[OILSBZ]/i.test(c); // letters that look like 0 1 1 5 8 2
    return `<span class="sc${tricky ? ' tricky' : ''}">${esc(c)}</span>`;
  }).join('');
}

async function findSerialMatches(serial, excludeId) {
  try {
    const rows = await api('/api/tools?q=' + encodeURIComponent(serial));
    const norm = (x) => String(x || '').replace(/\s+/g, '').toUpperCase();
    return rows.filter((r) => r.id !== excludeId && norm(r.serial) === norm(serial));
  } catch { return []; }
}

function confirmSerial(body) {
  return new Promise(async (resolve) => {
    const dlg = $('#dlgSerial');
    const serial = String(body.serial || '').trim();
    const missing = !serial || NO_SERIAL.test(serial);
    const editing = state.editing;
    $('#serialTitle').textContent = missing ? 'No serial number?' : 'Check the serial number';
    $('#serialDesc').innerHTML = `<b>${esc(body.description || 'This tool')}</b>${body.site ? ` · ${esc(body.site)}` : ''}${body.bay ? ` · ${esc(bayInfo(body.bay).label)}` : ''}`;
    $('#serialShow').innerHTML = missing
      ? `<span class="serial-none">${serial ? esc(serial) : 'No serial entered'}</span>`
      : serialHtml(serial);
    $('#serialTip').innerHTML = missing
      ? "Most power tools, batteries and chargers have a serial or engraved code on the label. Only carry on if this tool really doesn't have one."
      : (/[OILSBZ]/i.test(serial)
        ? 'Compare it with the label on the tool, character by character. The <b>highlighted letters</b> look like numbers (O/0, I/1, L/1, S/5, B/8, Z/2). Make sure they really are letters on the label.'
        : 'Compare it with the label on the tool, character by character.');
    $('#serialOk span').textContent = missing ? "Correct, it has no serial" : "Yes, it's correct";
    $('#serialFix').textContent = missing ? 'Go back and add it' : 'Go back and fix';
    const dup = $('#serialDup');
    dup.hidden = true;

    const done = (ok) => { dlg.removeEventListener('cancel', onCancel); dlg.close(); resolve(ok); };
    const onCancel = (e) => { e.preventDefault(); done(false); };
    dlg.addEventListener('cancel', onCancel);
    $('#serialOk').onclick = () => done(true);
    $('#serialFix').onclick = () => done(false);
    dlg.showModal();
    $('#serialFix').focus(); // default to going back, so Enter doesn't skip the check

    if (!missing) {
      const matches = await findSerialMatches(serial, editing?.id);
      if (matches.length && dlg.open) {
        dup.innerHTML = `<b>This serial is already in the register:</b><ul>${matches.slice(0, 5).map((r) =>
          `<li>${esc(r.description)} · ${esc(r.site)}${r.bay ? ' · ' + esc(bayInfo(r.bay).label) : ''}</li>`).join('')}</ul>Check you aren't adding the same tool twice.`;
        dup.hidden = false;
      }
    }
  });
}
