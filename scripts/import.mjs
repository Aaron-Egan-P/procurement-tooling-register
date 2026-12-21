// Usage: node scripts/import.mjs <workbook.xlsx> <base-url> [mode] [sheet names...]
// Pushes sheets from the workbook to the register's /api/import (same as the web Import button).
import XLSX from 'xlsx';
import { readFileSync } from 'fs';
import { basename } from 'path';
import { parseWorkbook } from '../public/js/parse.js';

const [file, base, mode = 'new', ...only] = process.argv.slice(2);
if (!file || !base) { console.error('Usage: node scripts/import.mjs <workbook.xlsx> <base-url> [new|replace|append] [sheet ...]'); process.exit(1); }
const headers = { 'content-type': 'application/json' };
// For a site behind Cloudflare Access, create a service token and set these env vars
if (process.env.CF_ACCESS_CLIENT_ID) {
  headers['CF-Access-Client-Id'] = process.env.CF_ACCESS_CLIENT_ID;
  headers['CF-Access-Client-Secret'] = process.env.CF_ACCESS_CLIENT_SECRET;
}
const sheets = parseWorkbook(XLSX, readFileSync(file)).filter((s) => s.rows.length && (!only.length || only.includes(s.sheet)));
const CHUNK = 150;
for (const s of sheets) {
  const ids = []; const tot = { inserted: 0, skipped: 0, deleted: 0 };
  for (let i = 0; i < s.rows.length; i += CHUNK) {
    const m = mode === 'replace' && i > 0 ? 'append' : mode;
    const res = await fetch(new URL('/api/import', base), {
      method: 'POST', headers,
      body: JSON.stringify({ filename: basename(file), mode: m, sheets: [{ sheet: s.sheet, site: s.sheet.trim(), rows: s.rows.slice(i, i + CHUNK), exclude_import_ids: ids }] }),
    });
    const text = await res.text();
    let out; try { out = JSON.parse(text); } catch { console.error(res.status, text.slice(0, 300)); process.exit(1); }
    if (!res.ok) { console.error(res.status, out.error); process.exit(1); }
    const x = out.results[0]; ids.push(x.import_id);
    tot.inserted += x.inserted; tot.skipped += x.skipped; tot.deleted += x.deleted;
  }
  console.log(s.sheet.padEnd(18), JSON.stringify(tot));
}
