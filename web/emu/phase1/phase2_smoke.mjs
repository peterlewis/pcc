// The firmware and its simulated receiver, without the app: switched on, searching, then locked to the pulses.
// Run: node phase2_smoke.mjs
import factory from '../clock-fw.mjs';
import { VirtualGPS } from '../sim-gps.mjs';

const M = await factory(), w = (n, r = 'void', a = []) => M.cwrap(n, r, a);
const tick = w('emu_tick'), pendsv = w('emu_pendsv'), pending = w('emu_pendsv_pending', 'number');
const flags = w('emu_flags', 'number'), hadPps = w('emu_had_pps', 'number'), sats = w('emu_satcount', 'number'), now = w('emu_now', 'number');
const b = w('emu_bufb', 'number', ['number']), c = w('emu_bufc_low', 'number', ['number']), feed = w('emu_feed_nmea', 'void', ['string']), pps = w('emu_pps');
let failed = 0;
const check = (name, ok) => { if (!ok) failed++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}`); };

// The time row, as its segments show it.
const LUT = [0x3f, 0x06, 0x5b, 0x4f, 0x66, 0x6d, 0x7d, 0x07, 0x7f, 0x6f];
const digit = (bits) => { const d = LUT.indexOf(bits & 0x7f); return d < 0 ? ((bits & 0x7f) === 0 ? ' ' : '-') : d; };
const row = () => [0, 1, 2, 3, 4].map((i) => digit(b(i) >> 2)).join('') + [0, 1, 2, 3].map((i) => digit(c(i))).join('');

const START = Date.UTC(2026, 6, 5, 13, 20, 0), SKY = Array.from({ length: 8 }, (_, i) => ({ prn: i + 1, az: i * 45, el: 80 - i * 8 }));
w('emu_boot_cold', 'void', ['number'])(START / 1000); w('emu_enable_mode', 'void', ['number'])(0);
const gps = new VirtualGPS({ line: (s) => feed(s + '\r\n'), pps }, { at: START, acquireSec: 6, sky: () => SKY });
const at = [];                                     // what is to be seen in the middle of each second
for (let ms = 1; ms <= 12e3; ms++) {
  if (!gps.tick()) tick();
  if (pending()) pendsv();
  if (ms % 1000 === 500) at.push({ state: gps.state, had: hadPps(), known: flags() & 1, sats: sats(), row: row(), now: now() });
}
for (const s of at) console.log(`      ${s.state.padEnd(9)} ${s.row}  satellites ${s.sats}`);
check('it searches for six seconds', at.map((s) => s.state).join() === [...Array(6).fill('ACQUIRING'), ...Array(6).fill('LOCKED')].join());
check('the first pulse comes before the time is known and does not count, the second does', at.every((s, i) => !!s.had === i > 6));
check('the time is known with the first valid sentence', at.every((s) => !!s.known === (s.state === 'LOCKED')));
check('the hours, minutes and seconds are right all the time', at.every((s, i) => s.now === START / 1000 + i && (i === 0 || s.row.slice(0, 6) === '1320' + String(i).padStart(2, '0'))));
check('locked: the thousandths are there', at.slice(7).every((s) => /^50\d$|^49\d$/.test(s.row.slice(6))));
check('the satellites found so far, then all of them, and no gap between two lists', at.slice(5, 10).every((s) => s.sats === 6) && at.slice(10).every((s) => s.sats === 8));

console.log(failed ? `\n${failed} FAIL` : '\nALL PASS');
process.exitCode = failed ? 1 : 0;
