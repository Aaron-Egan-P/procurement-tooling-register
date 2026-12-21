// Shared Excel -> register-row parser.
// Works in the browser (window.XLSX from CDN) and in Node (pass the xlsx module).
// Each sheet in the workbook is treated as one site. Header rows are detected
// anywhere in the sheet (the old register repeats headers between sections).

export const FIELDS = [
  'purchase_date', 'date_raw', 'order_no', 'qty', 'description', 'bay',
  'assigned_to', 'vendor', 'docket', 'serial', 'notes', 'section',
];

// Header text -> field. First match wins, checked in order.
const HEADER_RULES = [
  [/^DATE/, 'date'],
  [/^ORDER/, 'order_no'],
  [/^(QNTY|QTY|QUANTITY)/, 'qty'],
  [/^DESCRIPTION/, 'description'],
  [/^(BAY|LOCATION)/, 'bay'],
  [/^(EMPLOYEE|NAME|DEPARTMENT|ASSIGNED)/, 'assigned_to'],
  [/^VENDOR|SUPPLIER/, 'vendor'],
  [/DOCKET|DCKT/, 'docket'],
  [/SERIAL|ENGRAVED|ENGRVD/, 'serial'],
  [/^(NOTES?|COMMENTS?|STATUS)/, 'notes'],
];

const MAX_COLS = 20; // some sheets have 4000+ empty formatted columns

function clean(v) {
  if (v === null || v === undefined) return null;
  if (v instanceof Date) return v;
  if (typeof v === 'number') return v;
  let s = String(v).replace(/\u00a0/g, ' ').trim();
  // Excel "force text" apostrophes typed at the end, e.g. 03/03/2026'
  s = s.replace(/'+$/, '').trim();
  if (s === '' || s === '#VALUE!' || s === '#REF!' || s === '#N/A') return null;
  return s;
}

function normHeader(v) {
  return String(v ?? '').toUpperCase().replace(/\s+/g, ' ').trim();
}

function headerField(text) {
  const t = normHeader(text);
  if (!t) return null;
  for (const [re, f] of HEADER_RULES) if (re.test(t)) return f;
  return null;
}

function isHeaderRow(row) {
  let hasDesc = false, other = 0;
  for (const c of row) {
    const f = headerField(c);
    if (f === 'description') hasDesc = true;
    else if (f) other++;
  }
  return hasDesc && other >= 1;
}

function pad(n) { return String(n).padStart(2, '0'); }

export function parseDate(v) {
  if (v === null || v === undefined || v === '') return { iso: null, raw: null };
  if (v instanceof Date && !isNaN(v)) {
    // SheetJS gives local-midnight dates; nudge to avoid TZ rollback
    const d = new Date(v.getTime() + 12 * 3600 * 1000);
    return { iso: `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`, raw: null };
  }
  if (typeof v === 'number' && v > 20000 && v < 80000) {
    // Excel serial date
    const d = new Date(Math.round((v - 25569) * 86400 * 1000));
    return { iso: `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`, raw: null };
  }
  const s = String(v).trim();
  let m = s.match(/^(\d{1,2})[\/.\-](\d{1,2})[\/.\-](\d{2}|\d{4})$/); // dd/mm/yyyy (AU)
  if (m) {
    let [, d, mo, y] = m;
    if (y.length === 2) y = '20' + y;
    if (+mo >= 1 && +mo <= 12 && +d >= 1 && +d <= 31) return { iso: `${y}-${pad(mo)}-${pad(d)}`, raw: null };
  }
  m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return { iso: `${m[1]}-${m[2]}-${m[3]}`, raw: null };
  m = s.match(/^(\d{1,2})[\/.\-](\d{4})$/); // mm/yyyy
  if (m && +m[1] >= 1 && +m[1] <= 12) return { iso: `${m[2]}-${pad(m[1])}-01`, raw: s };
  return { iso: null, raw: s };
}

function parseQty(v) {
  if (v === null || v === undefined) return null;
  if (typeof v === 'number') return v;
  const m = String(v).match(/-?\d+(\.\d+)?/);
  return m ? Number(m[0]) : null;
}

function str(v) {
  if (v === null || v === undefined) return null;
  if (v instanceof Date) {
    // A small number in a date-formatted cell (e.g. bay "2" shown as 02/01/1900): give the number back
    const serial = Math.round((v.getTime() - Date.UTC(1899, 11, 30)) / 86400000);
    if (serial > 0 && serial < 1000) return String(serial);
    return parseDate(v).iso;
  }
  if (typeof v === 'number') return Number.isInteger(v) ? String(v) : String(v);
  return v;
}

// Returns [{ sheet, rows: [...], headerRows, skipped }]
export function parseWorkbook(XLSX, data) {
  const wb = XLSX.read(data, { type: 'array', cellDates: true });
  return wb.SheetNames.map((name) => {
    const ws = wb.Sheets[name];
    const hidden = (wb.Workbook?.Sheets || []).find((s) => s.name === name)?.Hidden ? true : false;
    return { ...parseSheet(XLSX, ws, name), hidden };
  });
}

export function parseSheet(XLSX, ws, sheetName) {
  let rowOffset = 0;
  if (ws['!ref']) {
    const r = XLSX.utils.decode_range(ws['!ref']);
    rowOffset = r.s.r;
    if (r.e.c > MAX_COLS - 1) r.e.c = MAX_COLS - 1;
    ws = { ...ws, '!ref': XLSX.utils.encode_range(r) };
  }
  const grid = XLSX.utils.sheet_to_json(ws, { header: 1, blankrows: true, raw: true, defval: null });

  let map = null;           // colIndex -> field
  let section = null;       // e.g. "SERVICE VEHICLE - S480-DLK"
  let carryBay = null, carryWho = null;
  let headerRows = 0, skipped = 0;
  const rows = [];

  grid.forEach((rawRow, idx) => {
    const row = rawRow.slice(0, MAX_COLS).map(clean);
    if (!row.some((v) => v !== null)) return;

    if (isHeaderRow(row)) {
      const prev = map || {};
      map = {};
      section = null;
      carryBay = carryWho = null;
      row.forEach((c, i) => {
        const f = headerField(c);
        if (f) {
          map[i] = f;
          if (f === 'description') {
            const m = normHeader(c).match(/^DESCRIPTION\s*[-–:]\s*(.+)$/);
            if (m && !/^INC\b/.test(m[1])) section = String(c).replace(/^\s*description\s*[-–:]\s*/i, '').trim();
          }
        } else if (c !== null && prev[i] && prev[i] !== 'description') {
          // unrecognised header text in a column we already know (e.g. typo)
          map[i] = prev[i];
        }
      });
      headerRows++;
      return;
    }
    if (!map) { skipped++; return; } // title rows above the first header

    const rec = { extra: {} };
    const notes = [];
    row.forEach((v, i) => {
      if (v === null) return;
      const f = map[i];
      if (!f) { notes.push(str(v)); return; }
      if (rec[f] !== undefined && rec[f] !== null) { notes.push(str(v)); return; }
      rec[f] = v;
    });

    const desc = rec.description ? String(str(rec.description)).trim() : null;
    const qty = parseQty(rec.qty);

    if (!desc) {
      // Group label row (e.g. "Bay 1 | Ray Smith") -> carry forward to rows below
      if ((rec.bay || rec.assigned_to) && qty === null) {
        if (rec.bay) carryBay = str(rec.bay);
        if (rec.assigned_to) carryWho = str(rec.assigned_to);
      } else skipped++;
      return;
    }

    const d = parseDate(rec.date);
    rows.push({
      purchase_date: d.iso,
      date_raw: d.raw,
      order_no: str(rec.order_no),
      qty,
      description: desc,
      bay: str(rec.bay) ?? carryBay,
      assigned_to: str(rec.assigned_to) ?? carryWho,
      vendor: str(rec.vendor),
      docket: str(rec.docket),
      serial: str(rec.serial),
      notes: [str(rec.notes), ...notes].filter(Boolean).join(' | ') || null,
      section,
      source_row: idx + 1 + rowOffset,
    });
  });

  return { sheet: sheetName, rows, headerRows, skipped };
}
