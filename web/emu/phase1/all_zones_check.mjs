// all_zones_check.mjs — every zone of the TZRULES.BIN that is shipped loads, and gives the offsets that the file has.
// The clock has room for 162 rows of a zone. Two zones have 221, because the dates of their summer time are set for
// each year up to 2086. The loader refused a zone that did not fit, so at a place in one of those two the clock kept
// the zone from before. The rows are in order of time: the first 162 last until 2078.
// Run: node all_zones_check.mjs
import { readFileSync } from 'node:fs';
import factory from '../clock-fw.mjs';

const M = await factory(), w = (n, r = 'void', a = []) => M.cwrap(n, r, a);
const d = readFileSync(new URL('../tzrules.bin', import.meta.url)), p = M._malloc(d.length); M.HEAPU8.set(d, p);
w('emu_boot', 'void', ['number'])(1718971200);
w('emu_register_file', 'void', ['string', 'number', 'number'])('/TZRULES.BIN', p, d.length);
const load = w('emu_load_zone', 'number', ['string']), offsetAt = w('emu_offset_at', 'number', ['number']);

// The file: "MTZ", version, row length, categories; a category is a name, the address of its zones and their number; a
// zone is a name, the address of its rows and their number; a row is a time and the offset from then on, 4 bytes each.
const text = (o) => { const e = d.indexOf(0, o); return [d.toString('latin1', o, e), e + 1]; };
const zones = [];
for (let c = 0, o = 6; c < d[5]; c++) {
  const [cat, q] = text(o); let z = d.readUInt16LE(q); o = q + 3;
  for (let i = 0; i < d[q + 2]; i++) {
    const [name, e] = text(z), at = d.readUIntLE(e, 3), rows = [];
    for (let k = 0; k < d[e + 3]; k++) rows.push([d.readUInt32LE(at + 8 * k), d.readInt32LE(at + 8 * k + 4)]);
    zones.push({ name: `${cat}/${name}`, rows }); z = e + 4;
  }
}
const ROOM = 162, refused = [], wrong = []; let asked = 0;
for (const { name, rows } of zones) {
  if (load(name) !== 0) { refused.push(`${name.split('/')[0]}, ${rows.length} rows`); continue; }
  rows.slice(0, ROOM - 1).forEach(([t, off], k) => {
    const next = rows[k + 1]?.[0] ?? 0xFFFFFFFF; if (next - t < 2 || t < 1) return;
    for (const at of [t, next - 1]) if (at < 0xFFFFFFFF) { asked++; const got = offsetAt(at); if (got !== off) wrong.push(`${name.split('/')[0]} row ${k}: ${got}, not ${off}`); }
  });
}
const most = Math.max(...zones.map((z) => z.rows.length));
const results = [
  [`the file has ${zones.length} zones, and the longest has more rows than there is room for (${most})`, zones.length > 400 && most > ROOM],
  [`every zone loads${refused.length ? ': refused ' + refused.join('; ') : ''}`, !refused.length],
  [`each row of each zone gives its offset, at its first second and at its last (${asked} times)${wrong.length ? ': ' + wrong.slice(0, 3).join('; ') : ''}`, asked > 5000 && !wrong.length],
];
let fail = 0;
for (const [n, ok] of results) { if (!ok) fail++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}`); }
console.log(fail ? `\n${fail} FAIL` : '\nALL PASS'); process.exitCode = fail ? 1 : 0;
