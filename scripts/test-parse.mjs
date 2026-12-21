import XLSX from 'xlsx';
import { readFileSync } from 'fs';
import { parseWorkbook } from '../public/js/parse.js';
const res = parseWorkbook(XLSX, readFileSync(process.argv[2]));
for (const s of res) console.log(s.sheet.padEnd(18), 'rows', String(s.rows.length).padStart(4), 'hdr', s.headerRows, 'skip', s.skipped, s.hidden?'(hidden)':'');
const show = process.argv[3];
if (show) for (const r of res.find(s=>s.sheet===show).rows) console.log(JSON.stringify(r));
