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
for (const s of sheets) {
  const res = await fetch(new URL('/api/import', base), {
    method: 'POST', headers,
    body: JSON.stringify({ filename: basename(file), mode, sheets: [{ sheet: s.sheet, site: s.sheet.trim(), rows: s.rows }] }),
  });
  const out = await res.json();
  console.log(res.status, JSON.stringify(out.results?.[0] ?? out));
}
