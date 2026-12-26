// The date board's scan, in its own firmware: at every rate that the clock's menu has, the row and the settings that the
// time board sends arrive whole, and each digit is lit for the share of the time that its brightness balance says.
// Run: node scan_check.mjs [an image of the date board]
import { readFileSync } from 'node:fs';
import { DateBoard, HZ } from './dateboard.mjs';
import { IMAGE } from './clock.mjs';

const image = readFileSync(process.argv[2] ?? IMAGE), BYTE = 95.4e-6;
let failed = 0;
const check = (name, ok, more = '') => { if (!ok) failed++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : '  ' + more}`); };
const rate = (f) => [0x91, (f >> 14) & 127, (f >> 7) & 127, f & 127], text = (s, end = 0x92) => [0x90, ...Buffer.from(s), end];
const board = (f, turned = false) => { const b = new DateBoard(image); b.turn(turned); b.run(25e-3); b.send(rate(f)); b.run(2e-3); return b; };
const cells = (b) => b.row().map((c) => c.segments + (c.point ? 128 : 0)).join(' ');
let seed = 1; const random = (n) => (seed = (seed * 48271) % 2147483647) % n;

// ── every row arrives, at every rate of the menu ─────────────────────────────────────────────────────────────────────
// Each row comes with a setting right behind it, as the time board's menu sends them.
const ROWS = ['2026-12-26', '88:88:88.8', 'MAtriX 80 ', '1.1.1.1.1.', ' - _ - 0 7'], rows = new Map();
{ const b = board(8000); for (const r of ROWS) { b.send(text(r)); b.run(6e-3); rows.set(r, cells(b)); } }
check('the rows for the comparison differ', new Set(rows.values()).size === ROWS.length);
const damaged = [], starved = [];
for (let f = 8000; f <= 100000; f += 1000) {
  const b = board(f); let bad = 0, least = 1;
  for (let i = 0; i < 12; i++) {
    const r = ROWS[random(ROWS.length)], from = b.now, busy = b.stats.scanCycles, n = b.stats.scans - b.stats.missed;
    b.send([...text(r), 0x94, 16, 16, 16, 16, 16, 16, 16, 16, 16]); b.run(4e-3 + random(1000) * 1e-6);
    if (cells(b) !== rows.get(r)) bad++;
    least = Math.min(least, 1 - (b.stats.scanCycles - busy + 27 * (b.stats.scans - b.stats.missed - n)) / (b.now - from));
  }
  if (bad || b.stats.lost) damaged.push(`${f / 1000} kHz: ${bad} of 12 rows, ${b.stats.lost} bytes lost`);
  if (least < 0.2) starved.push(`${f / 1000} kHz: ${Math.round(least * 100)} %`);
}
check('at every rate of the menu each row arrives', !damaged.length, `${damaged.length} rates: ${damaged.join('; ')}`);
check('and the scan leaves the main loop a fifth of the time', !starved.length, `${starved.length} rates: ${starved.join('; ')}`);
{ const b = board(20000), t = b.now, n = b.stats.scans - b.stats.missed; b.run(0.05);
  const hz = (b.stats.scans - b.stats.missed - n) / 5 / ((b.now - t) / HZ);
  check('at the rate of the default file no scan is left out', Math.abs(hz - 20000) < 100, `${Math.round(hz)} Hz`); }

// ── the latch, at any moment after the row ───────────────────────────────────────────────────────────────────────────
{ const late = [], deaf = [];
  for (const f of [8000, 20000, 60000]) for (let us = 0; us <= 400; us += 4) {
    const b = board(f); b.send(text('2026-12-26')); b.run(6e-3);
    const end = b.send(text('88:88:88.8', 0x0a)); b.send(0xfe, { at: end + us * 1e-6 * HZ });
    const pulse = end + (us + 2 * 8.68) * 1e-6 * HZ;                   // the line is low for the first two bits
    b.send([0x94, 16, 16, 16, 16, 16, 16, 16, 16, 15], { at: end + (us * 1e-6 + BYTE) * HZ });
    b.runTo(pulse + 1.5e-3 * HZ); if (cells(b) !== rows.get('88:88:88.8')) late.push(`${f} Hz, ${us} us`);
    b.runTo(pulse + 4e-3 * HZ); if (b.stats.lost) deaf.push(`${f} Hz, ${us} us`);
  }
  check('the row changes with a latch at any moment after it', !late.length, `${late.length} of 303: ${late.slice(0, 5).join('; ')}`);
  check('and what follows the latch arrives', !deaf.length, `${deaf.length} of 303: ${deaf.slice(0, 5).join('; ')}`); }

// The latch is low for 17 us. The scan and the button interrupt, one behind the other, must not cover that.
{ const missed = [];
  for (const f of [9000, 20000]) for (let phase = 0; phase < 6; phase++) for (let d = -300; d <= 900; d += 12) {
    const b = new DateBoard(image); b.run(25e-3 + phase * 7e-6); b.send(rate(f)); b.run(2e-3); b.send(text('88:88:88.8', 0x0a)); b.run(4e-3);
    const at = b.tim21.next + d; b.send(0xfe, { at }); b.runTo(at + 1.5e-3 * HZ);
    if (cells(b) !== rows.get('88:88:88.8')) missed.push(`${f} Hz, ${d} cycles after`);
  }
  check('and with a latch at any moment around the button interrupt', !missed.length, `${missed.length} of 1212: ${missed.slice(0, 5).join('; ')}`); }

// ── the balance ──────────────────────────────────────────────────────────────────────────────────────────────────────
// A digit with n of its eight segments on is lit in table[n] of 16 sweeps. Slower scans have eight or four sweeps for it,
// and below 4 kHz it is off.
const share = (duty, depth) => duty && Math.max(1, (duty * depth + 8) >> 4) / depth, off = [];
for (const [f, depth] of [[2000, 1], [5000, 4], [10000, 8], [14000, 8], [16000, 16], [20000, 16], [40000, 16]]) for (const turned of [false, true]) {
  const b = board(f, turned), table = [16, ...Array.from({ length: 8 }, () => 1 + random(16))], row = Array.from({ length: 10 }, () => 48 + random(10));
  b.send([0x94, ...table]); b.run(2e-3); b.send(text(String.fromCharCode(...row.slice(0, 4), 46, ...row.slice(4)))); b.run(3e-3);
  b.measure(); b.run(80 / f * 4);                                        // whole periods of the balance
  for (const [i, digit] of b.measured().entries()) {
    const on = digit.filter((v) => v > 0), want = depth === 1 ? 0.2 : share(table[on.length], depth) / 5;
    if (!on.length || on.some((v) => Math.abs(v - want) > 0.004)) off.push(`${f} Hz ${turned ? 'folded' : 'open'}, digit ${i}: ${on.map((v) => (v * 100).toFixed(1))} %, not ${(want * 100).toFixed(1)}`);
  }
}
check('each digit is lit as long as the balance says', !off.length, `${off.length} of 140: ${off.slice(0, 4).join('; ')}`);

console.log(failed ? `\n${failed} FAIL` : '\nALL PASS');
process.exitCode = failed ? 1 : 0;
