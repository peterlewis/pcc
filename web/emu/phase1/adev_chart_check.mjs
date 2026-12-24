// adev_chart_check.mjs: the Allan ladder of the simulated clock, from its pulses to the chart on TIMING.
// crystals.js says where the cycle counter is at each pulse; the firmware captures it, reduces its own record and writes
// $PMADEV; pmext.js reads that. The values must be those of the reference (adev_ref.mjs), and near those of a real
// Mk IV with its GPS receiver.
// Run: node adev_chart_check.mjs
import factory from '../clock-fw.mjs';
import { VirtualGPS } from '../sim-gps.mjs';
import { cycles } from '../../js/crystals.js';
import { parsePMADEV } from '../../js/pmext.mjs';
import { oadev } from './adev_ref.mjs';

const M = await factory(), w = (n, r = 'void', a = []) => M.cwrap(n, r, a);
const tick = w('emu_tick'), pendsv = w('emu_pendsv'), pending = w('emu_pendsv_pending', 'number');
const setDwt = w('emu_set_dwt', 'void', ['number']), pps = w('emu_pps'), feed = w('emu_feed_nmea', 'void', ['string']);
let failed = 0;
const check = (name, ok) => { if (!ok) failed++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}`); };

const START = 1798027200, MINUTES = 12, at = [];
w('emu_boot_cold', 'void', ['number'])(START);
const gps = new VirtualGPS({ line: (s) => feed(s + '\r\n'), pps() { setDwt(cycles(gps.t)); pps(); at.push(gps.t); } }, { at: START * 1000 });
for (let ms = 0; ms < MINUTES * 60e3; ms++) { if (!gps.tick()) tick(); if (pending()) pendsv(); }

const ladder = parsePMADEV((w('emu_adev_line', 'string')() || '').trim());
check('the firmware writes a $PMADEV that the app reads', ladder);
const of = new Map((ladder ? ladder.taus : []).map((t, i) => [t, ladder.sigmas[i]]));
console.log('      ' + [...of].map(([t, s]) => `${t} s ${s.toExponential(2)}`).join('   '));
check(`it has every step that ${at.length} pulses allow, four averaging times each`, [1, 2, 4, 8, 16, 32, 64, 128].every((t) => of.get(t) > 0));

// The first pulse comes before the firmware knows the time, and is not in its record.
const x = [0];
for (let k = 2; k < at.length; k++) x.push(x.at(-1) + (((cycles(at[k]) - cycles(at[k - 1])) >>> 0) - 80e6) / 80e6);
for (const [t, s] of of) { const want = oadev(x, 1, t); check(`${t} s: as the reference (${want.toExponential(2)})`, Math.abs(s / want - 1) < 0.02); }

// Three hours of a real clock's pulses.
for (const [t, real] of [[1, 4.6e-8], [2, 2.2e-8], [4, 1.1e-8], [8, 5.9e-9], [16, 3.2e-9], [32, 2.0e-9]]) check(`${t} s: near a real clock's ${real.toExponential(1)}`, of.get(t) > real / 1.6 && of.get(t) < real * 1.6);

console.log(failed ? `\n${failed} FAIL` : '\nALL PASS');
process.exitCode = failed ? 1 : 0;
