// map_swap_check.mjs — a new TZMAP.BIN is used at the next lookup.
// The lookup keeps the part of the map that it read last, and kept it from one lookup to the next. A clock that had
// looked while the file was damaged or half copied went on reading the old header, and found no zone in the good map
// that took its place until its power was cut.
// Run: node map_swap_check.mjs
import { readFileSync, existsSync } from 'node:fs';
import factory from '../clock-fw.mjs';

const at = (f) => new URL('../' + f, import.meta.url);
if (!existsSync(at('tzmap.bin'))) { console.log('SKIP  no tzmap.bin here (it is in Git LFS)'); process.exit(0); }
const M = await factory(), w = (n, r = 'void', a = []) => M.cwrap(n, r, a);
w('emu_boot_cold', 'void', ['number'])(1782043200);
const file = (name, d) => { const p = M._malloc(d.length); M.HEAPU8.set(d, p); w('emu_register_file', 'void', ['string', 'number', 'number'])(name, p, d.length); };
const zone = w('emu_zone_from_pos', 'string', ['number', 'number']), good = readFileSync(at('tzmap.bin')); file('/TZRULES.BIN', readFileSync(at('tzrules.bin')));
const results = []; const check = (n, got, want) => results.push([n, got === want, got]);
for (const [what, damage] of [['whose header is blank', (d) => d.fill(0xFF, 0, 4096)], ['of another version', (d) => { d[4] ^= 0x40; }], ['that is cut short', (d) => d.subarray(0, 300)]]) {
  const bad = Buffer.from(good); file('/TZMAP.BIN', damage(bad)?.length === 300 ? bad.subarray(0, 300) : bad);
  check(`a map ${what} gives no zone`, zone(51.4779, -0.0015), '');
  file('/TZMAP.BIN', good);
  check('...and the good one in its place gives the zone', zone(51.4779, -0.0015), 'Europe/London');
}
let fail = 0;
for (const [t, ok, got] of results) { if (!ok) fail++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${t}${ok ? '' : `   [${got}]`}`); }
console.log(fail ? `\n${fail} FAIL` : '\nALL PASS'); process.exitCode = fail ? 1 : 0;
