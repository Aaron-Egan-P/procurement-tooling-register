import { parseWorkbook } from './parse.js';

const XLSX_SRC = '/vendor/xlsx.full.min.js'; // SheetJS CE 0.18.5 (Apache-2.0), vendored
const DEFAULT_SITE = 'Procurement S.A.';
const COLS = ['purchase_date', 'order_no', 'qty', 'description', 'bay', 'assigned_to', 'vendor', 'docket', 'serial', 'status', 'site'];

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const state = {
  site: null,          // null = all sites
  sites: [],
  rows: [],
  statuses: [],
  sort: { k: 'purchase_date', dir: -1 },
  q: '',
  status: '',
  editing: null,
  parsed: null,
  filename: null,
};

const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch { /* ignore */ } },
};

async function api(path, opts = {}) {
  const res = await fetch(path, {
    ...opts,
    headers: { 'content-type': 'application/json', ...(opts.headers || {}) },
    body: opts.body && typeof opts.body !== 'string' ? JSON.stringify(opts.body) : opts.body,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

function toast(msg, isErr = false) {
  const t = $('#toast');
  t.textContent = msg;
  t.className = 'toast' + (isErr ? ' err' : '');
  t.hidden = false;
  clearTimeout(toast._t);
  toast._t = setTimeout(() => (t.hidden = true), 3500);
}

let xlsxPromise;
function loadXLSX() {
  if (window.XLSX) return Promise.resolve(window.XLSX);
  xlsxPromise ||= new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = XLSX_SRC;
    s.onload = () => resolve(window.XLSX);
    s.onerror = () => reject(new Error('Could not load the Excel library'));
    document.head.appendChild(s);
  });
  return xlsxPromise;
}

function fmtDate(r) {
  if (r.purchase_date) {
    const [y, m, d] = r.purchase_date.split('-');
    return `${d}/${m}/${y}`;
  }
  return r.date_raw || '';
}
function fmtWhen(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  return d.toLocaleString('en-AU', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}
function statusClass(s) {
  return 'st-' + String(s || '').toLowerCase().replace(/[^a-z]+/g, '-');
}

// ---------- data ----------

async function loadSites() {
  state.sites = await api('/api/sites');
  renderSites();
}

async function loadRows() {
  const p = new URLSearchParams();
  if (state.site) p.set('site', state.site);
  state.rows = await api('/api/tools?' + p);
  renderRows();
}

// ---------- render ----------

function renderSites() {
  const total = state.sites.reduce((a, s) => a + s.count, 0);
  const items = [{ site: null, count: total }, ...state.sites];
  $('#siteList').innerHTML = items.map((s) => `
    <li><button data-site="${esc(s.site ?? '')}" class="${(s.site ?? null) === state.site ? 'active' : ''}">
      <span>${esc(s.site ?? 'All sites')}</span><span class="badge">${s.count}</span>
    </button></li>`).join('') || '<li class="muted">No sites yet</li>';
  $('#siteSelect').innerHTML = items.map((s) =>
    `<option value="${esc(s.site ?? '')}" ${(s.site ?? null) === state.site ? 'selected' : ''}>${esc(s.site ?? 'All sites')} (${s.count})</option>`).join('');
  $('#siteOptions').innerHTML = state.sites.map((s) => `<option value="${esc(s.site)}">`).join('');
  document.body.classList.toggle('all-sites', !state.site);
}

function filtered() {
  const q = state.q.trim().toLowerCase();
  let rows = state.rows;
  if (state.status) rows = rows.filter((r) => r.status === state.status);
  if (q) {
    const terms = q.split(/\s+/);
    rows = rows.filter((r) => {
      const hay = [r.description, r.serial, r.order_no, r.vendor, r.assigned_to, r.bay, r.docket, r.notes, r.section, r.date_raw]
        .join(' ').toLowerCase();
      return terms.every((t) => hay.includes(t));
    });
  }
  const { k, dir } = state.sort;
  return [...rows].sort((a, b) => {
    let x = a[k], y = b[k];
    if (k === 'purchase_date') { x = a.purchase_date || ''; y = b.purchase_date || ''; }
    if (x == null || x === '') return 1;
    if (y == null || y === '') return -1;
    if (typeof x === 'number' && typeof y === 'number') return (x - y) * dir;
    return String(x).localeCompare(String(y), 'en', { numeric: true }) * dir;
  });
}

function renderRows() {
  const rows = filtered();
  const tb = $('#grid tbody');
  const html = [];
  for (const r of rows) {
    html.push(`<tr data-id="${r.id}">
      <td class="nowrap">${esc(fmtDate(r))}</td>
      <td class="nowrap">${esc(r.order_no)}</td>
      <td class="num">${r.qty ?? ''}</td>
      <td class="wide">${esc(r.description)}${r.section ? ` <span class="tag">${esc(r.section)}</span>` : ''}${r.notes ? `<div class="note">${esc(r.notes)}</div>` : ''}</td>
      <td>${esc(r.bay)}</td>
      <td>${esc(r.assigned_to)}</td>
      <td>${esc(r.vendor)}</td>
      <td>${esc(r.docket)}</td>
      <td class="mono">${esc(r.serial)}</td>
      <td><span class="status ${statusClass(r.status)}">${esc(r.status)}</span></td>
      <td class="site-col">${esc(r.site)}</td>
    </tr>`);
  }
  tb.innerHTML = html.join('');
  const qty = rows.reduce((a, r) => a + (Number(r.qty) || 0), 0);
  $('#count').textContent = `${rows.length} line${rows.length === 1 ? '' : 's'} · ${qty} items`;
  const empty = $('#empty');
  if (!state.rows.length) {
    empty.hidden = false;
    empty.innerHTML = state.sites.length
      ? 'No tools for this site yet. Use <b>+ Add tool</b> or <b>Import Excel</b>.'
      : 'The register is empty. Click <b>Import Excel</b> and upload the tool register workbook to get started.';
  } else if (!rows.length) {
    empty.hidden = false;
    empty.textContent = 'Nothing matches that search.';
  } else empty.hidden = true;

  $$('#grid th').forEach((th) => {
    th.classList.toggle('sorted', th.dataset.k === state.sort.k);
    th.dataset.dir = th.dataset.k === state.sort.k ? (state.sort.dir > 0 ? 'asc' : 'desc') : '';
  });

  const vendors = [...new Set(state.rows.map((r) => r.vendor).filter(Boolean))].sort();
  $('#vendorOptions').innerHTML = vendors.map((v) => `<option value="${esc(v)}">`).join('');
}

function setSite(site) {
  state.site = site || null;
  store.set('site', state.site ?? '');
  renderSites();
  loadRows().catch((e) => toast(e.message, true));
}

// ---------- edit dialog ----------

function openTool(row) {
  state.editing = row || null;
  const f = $('#toolForm');
  f.reset();
  f.status.innerHTML = state.statuses.map((s) => `<option>${esc(s)}</option>`).join('');
  const data = row || { site: state.site || DEFAULT_SITE, status: 'In service', qty: 1 };
  for (const el of f.elements) {
    if (el.name && el.name in data) el.value = data[el.name] ?? '';
  }
  $('#toolTitle').textContent = row ? 'Edit tool' : 'Add tool';
  $('#btnDelete').hidden = !row;
  $('#toolMeta').textContent = row
    ? `#${row.id} · ${row.source === 'import' ? `imported (sheet row ${row.source_row ?? '?'})` : 'added manually'} · updated ${fmtWhen(row.updated_at)}${row.updated_by ? ' by ' + row.updated_by : ''}`
    : '';
  const hb = $('#historyBox');
  hb.hidden = !row;
  hb.open = false;
  $('#history').innerHTML = '';
  if (row) {
    api(`/api/tools/${row.id}/log`).then((log) => {
      $('#history').innerHTML = log.map(logLine).join('') || '<li class="muted">No changes since it was added.</li>';
    }).catch(() => {});
  }
  $('#dlgTool').showModal();
  f.description.focus();
}

const LABELS = {
  purchase_date: 'date', date_raw: 'date text', order_no: 'order #', assigned_to: 'assigned to',
  serial: 'serial', docket: 'docket',
};
function logLine(l) {
  let detail = '';
  try {
    const c = JSON.parse(l.changes || '{}');
    if (l.action === 'update') {
      detail = Object.entries(c).map(([k, [a, b]]) =>
        `<span class="chg"><b>${esc(LABELS[k] || k)}</b>: ${esc(a ?? '—')} → ${esc(b ?? '—')}</span>`).join(' ');
    } else if (l.action === 'delete' || l.action === 'create') {
      detail = esc(c.description || l.description || '');
    }
  } catch { /* ignore */ }
  const what = l.description && l.action === 'update' ? `<i>${esc(l.description)}</i> ` : '';
  return `<li><span class="when">${esc(fmtWhen(l.at))}</span> <span class="act act-${esc(l.action)}">${esc(l.action)}</span>
    ${l.site ? `<span class="muted">${esc(l.site)}</span>` : ''} ${what}${detail}${l.by_user ? ` <span class="muted">· ${esc(l.by_user)}</span>` : ''}</li>`;
}

async function saveTool(ev) {
  ev.preventDefault();
  const f = $('#toolForm');
  const body = {};
  for (const el of f.elements) if (el.name) body[el.name] = el.value;
  $('#btnSave').disabled = true;
  try {
    if (state.editing) await api(`/api/tools/${state.editing.id}`, { method: 'PUT', body });
    else await api('/api/tools', { method: 'POST', body });
    $('#dlgTool').close();
    toast(state.editing ? 'Saved' : 'Tool added');
    if (!state.editing && state.site && body.site !== state.site) setSite(body.site);
    await Promise.all([loadSites(), loadRows()]);
  } catch (e) {
    toast(e.message, true);
  } finally {
    $('#btnSave').disabled = false;
  }
}

async function deleteTool() {
  const r = state.editing;
  if (!r) return;
  if (!confirm(`Delete this tool from the register?\n\n${r.description}\n\nIt will be recorded in the activity log.`)) return;
  try {
    await api(`/api/tools/${r.id}`, { method: 'DELETE' });
    $('#dlgTool').close();
    toast('Deleted');
    await Promise.all([loadSites(), loadRows()]);
  } catch (e) { toast(e.message, true); }
}

// ---------- import ----------

function openImport() {
  state.parsed = null;
  $('#fileInput').value = '';
  $('#fileLabel').textContent = 'Choose .xlsx file…';
  $('#importSheets').hidden = true;
  $('#importResult').hidden = true;
  $('#preview').hidden = true;
  $('#btnDoImport').disabled = true;
  $('#dlgImport').showModal();
  loadXLSX().catch((e) => toast(e.message, true));
}

async function onFile(ev) {
  const file = ev.target.files[0];
  if (!file) return;
  $('#fileLabel').textContent = 'Reading ' + file.name + '…';
  $('#importResult').hidden = true;
  try {
    const XLSX = await loadXLSX();
    const buf = new Uint8Array(await file.arrayBuffer());
    state.parsed = parseWorkbook(XLSX, buf);
    state.filename = file.name;
    $('#fileLabel').textContent = file.name;
    renderImportSheets();
  } catch (e) {
    console.error(e);
    $('#fileLabel').textContent = 'Choose .xlsx file…';
    toast('Could not read that file: ' + e.message, true);
  }
}

function renderImportSheets() {
  const counts = Object.fromEntries(state.sites.map((s) => [s.site, s.count]));
  const tb = $('#sheetTable tbody');
  tb.innerHTML = state.parsed.map((s, i) => {
    const site = s.sheet.trim();
    const preselect = state.sites.length ? counts[site] !== undefined : site === DEFAULT_SITE;
    return `<tr data-i="${i}">
      <td><input type="checkbox" class="chk" ${s.rows.length ? '' : 'disabled'} ${preselect && s.rows.length ? 'checked' : ''}></td>
      <td>${esc(s.sheet)}${s.hidden ? ' <span class="muted">(hidden)</span>' : ''}</td>
      <td><input class="site-name" value="${esc(site)}"></td>
      <td class="num">${s.rows.length}</td>
      <td class="num">${counts[site] ?? '—'}</td>
      <td><button type="button" class="link" data-preview="${i}">Preview</button></td>
    </tr>`;
  }).join('');
  $('#importSheets').hidden = false;
  updateImportBtn();
}

function selectedSheets() {
  return $$('#sheetTable tbody tr').filter((tr) => $('.chk', tr).checked).map((tr) => {
    const s = state.parsed[+tr.dataset.i];
    return { sheet: s.sheet, site: $('.site-name', tr).value.trim() || s.sheet, rows: s.rows };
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
  const cols = ['purchase_date', 'date_raw', 'order_no', 'qty', 'description', 'bay', 'assigned_to', 'vendor', 'docket', 'serial', 'notes', 'section'];
  const p = $('#preview');
  p.innerHTML = `<div class="preview-head">Preview: <b>${esc(s.sheet)}</b> — first ${Math.min(15, s.rows.length)} of ${s.rows.length} rows</div>
    <div class="table-wrap small"><table class="mini"><thead><tr><th>Row</th>${cols.map((c) => `<th>${esc(c)}</th>`).join('')}</tr></thead>
    <tbody>${s.rows.slice(0, 15).map((r) => `<tr><td>${r.source_row}</td>${cols.map((c) => `<td>${esc(r[c])}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
  p.hidden = false;
}

async function doImport() {
  const sheets = selectedSheets();
  if (!sheets.length) return;
  const mode = $('input[name=mode]:checked').value;
  if (mode === 'replace' && !confirm(`Replace mode will delete previously imported rows for: ${sheets.map((s) => s.site).join(', ')}.\n\nManually added tools are kept. Continue?`)) return;
  const btn = $('#btnDoImport');
  btn.disabled = true;
  btn.textContent = 'Importing…';
  try {
    const results = [];
    // one request per sheet keeps each request small
    for (const s of sheets) {
      const r = await api('/api/import', { method: 'POST', body: { filename: state.filename, mode, sheets: [s] } });
      results.push(...r.results);
    }
    const box = $('#importResult');
    box.innerHTML = `<b>Import complete.</b><ul>${results.map((r) =>
      `<li>${esc(r.sheet)} → <b>${esc(r.site)}</b>: ${r.inserted} added${r.skipped ? `, ${r.skipped} skipped (already in register)` : ''}${r.deleted ? `, ${r.deleted} old rows removed` : ''}</li>`).join('')}</ul>`;
    box.hidden = false;
    await loadSites();
    if (!state.site && sheets.length === 1) setSite(sheets[0].site);
    else await loadRows();
    renderImportSheets();
  } catch (e) {
    toast('Import failed: ' + e.message, true);
  } finally {
    updateImportBtn();
  }
}

// ---------- export ----------

async function exportView() {
  try {
    const XLSX = await loadXLSX();
    const rows = filtered().map((r) => ({
      Site: r.site,
      Date: r.purchase_date ? new Date(r.purchase_date + 'T00:00:00') : (r.date_raw || ''),
      'Order #': r.order_no ?? '',
      Qty: r.qty ?? '',
      Description: r.description,
      Bay: r.bay ?? '',
      'Assigned to': r.assigned_to ?? '',
      'Vendor / supplier': r.vendor ?? '',
      'Delivery docket #': r.docket ?? '',
      'Serial / engraved code': r.serial ?? '',
      Status: r.status,
      Section: r.section ?? '',
      Notes: r.notes ?? '',
    }));
    const ws = XLSX.utils.json_to_sheet(rows, { cellDates: true, dateNF: 'dd/mm/yyyy' });
    ws['!cols'] = [14, 11, 10, 5, 60, 8, 22, 24, 16, 22, 14, 18, 30].map((w) => ({ wch: w }));
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, (state.site || 'All sites').replace(/[\\/?*[\]:]/g, ' ').slice(0, 31));
    const stamp = new Date().toISOString().slice(0, 10);
    XLSX.writeFile(wb, `Tooling Register - ${(state.site || 'All sites').replace(/[^\w .-]/g, '')} - ${stamp}.xlsx`);
  } catch (e) { toast(e.message, true); }
}

// ---------- activity ----------

async function openActivity() {
  $('#dlgActivity').showModal();
  const [imports, log] = await Promise.all([api('/api/imports'), api('/api/log')]).catch((e) => { toast(e.message, true); return [[], []]; });
  $('#importsTable tbody').innerHTML = imports.map((i) => `<tr>
    <td class="nowrap">${esc(fmtWhen(i.created_at))}</td><td>${esc(i.filename)}</td>
    <td>${esc(i.sheet)} → ${esc(i.site)}</td><td>${esc(i.mode)}</td>
    <td class="num">${i.inserted ?? ''}</td><td class="num">${i.skipped ?? ''}</td><td class="num">${i.deleted ?? ''}</td>
    <td>${esc(i.created_by ?? '')}</td></tr>`).join('') || '<tr><td colspan="8" class="muted">No imports yet</td></tr>';
  $('#activityLog').innerHTML = log.map(logLine).join('') || '<li class="muted">No changes yet</li>';
}

// ---------- wire up ----------

function bind() {
  $('#siteList').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-site]');
    if (b) setSite(b.dataset.site);
  });
  $('#siteSelect').addEventListener('change', (e) => setSite(e.target.value));
  let t;
  $('#search').addEventListener('input', (e) => {
    clearTimeout(t);
    t = setTimeout(() => { state.q = e.target.value; renderRows(); }, 120);
  });
  $('#statusFilter').addEventListener('change', (e) => { state.status = e.target.value; renderRows(); });
  $('#grid thead').addEventListener('click', (e) => {
    const th = e.target.closest('th[data-k]');
    if (!th) return;
    const k = th.dataset.k;
    state.sort = { k, dir: state.sort.k === k ? -state.sort.dir : (k === 'purchase_date' ? -1 : 1) };
    renderRows();
  });
  $('#grid tbody').addEventListener('click', (e) => {
    const tr = e.target.closest('tr[data-id]');
    if (!tr) return;
    const row = state.rows.find((r) => r.id === +tr.dataset.id);
    if (row) openTool(row);
  });

  $('#btnAdd').addEventListener('click', () => openTool(null));
  $('#btnImport').addEventListener('click', openImport);
  $('#btnExport').addEventListener('click', exportView);
  $('#btnActivity').addEventListener('click', openActivity);
  $('#toolForm').addEventListener('submit', saveTool);
  $('#btnDelete').addEventListener('click', deleteTool);
  $$('[data-close]').forEach((b) => b.addEventListener('click', () => b.closest('dialog').close()));

  $('#fileInput').addEventListener('change', onFile);
  $('#importSheets').addEventListener('change', (e) => {
    if (e.target.id === 'chkAll') $$('#sheetTable .chk:not(:disabled)').forEach((c) => (c.checked = e.target.checked));
    updateImportBtn();
  });
  $('#importSheets').addEventListener('click', (e) => {
    const b = e.target.closest('[data-preview]');
    if (b) showPreview(+b.dataset.preview);
  });
  $('#btnDoImport').addEventListener('click', doImport);

  document.addEventListener('keydown', (e) => {
    if (e.key === '/' && !e.target.closest('input,textarea,select,dialog')) { e.preventDefault(); $('#search').focus(); }
  });
}

async function init() {
  bind();
  try {
    const meta = await api('/api/meta');
    state.statuses = meta.statuses;
    $('#statusFilter').innerHTML += meta.statuses.map((s) => `<option>${esc(s)}</option>`).join('');
    await loadSites();
    const saved = store.get('site');
    const names = state.sites.map((s) => s.site);
    if (saved !== null && (saved === '' || names.includes(saved))) state.site = saved || null;
    else state.site = names.includes(DEFAULT_SITE) ? DEFAULT_SITE : null;
    renderSites();
    await loadRows();
  } catch (e) {
    toast('Could not load the register: ' + e.message, true);
  }
}

init();
