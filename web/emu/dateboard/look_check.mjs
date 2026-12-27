// The app's date boards run only when somebody looks, and get only what still counts by then (js/date-board.js). Here they
// are compared with boards that never stop and get every byte at its time. Run: node look_check.mjs [first seed]
import { readFileSync } from 'node:fs';
import { DateBoard, HZ, turnCell } from './dateboard.mjs';
import { IMAGE } from './clock.mjs';
import { DateRow } from '../../js/date-board.js';

const image = new Uint8Array(readFileSync(IMAGE)), BYTE = 95.4, FIRST = Number(process.argv[2] ?? 1);
let failed = 0;
const check = (name, ok, more = '') => { if (!ok) failed++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : '  ' + more}`); };
const DMA = 1, SEND = 2, CUT = 3, LATCH = 4;

const wrong = []; let looks = 0, rows = 0, shown = new Set();
for (let run = 0; run < 24; run++) {
  let seed = FIRST + run; const random = (n) => (seed = (seed * 48271) % 2147483647) % n;
  const mine = new DateRow(image), always = [true, false].map((turned) => { const b = new DateBoard(image); b.turn(turned); b.run(25e-3); return b; });
  const zero = always.map((b) => b.now), start = run % 3 ? 5000 : 2 ** 32 - 300e3;      // some pass 2^32 microseconds
  let last = [], rate = 20000, balance = [16, 16, 16, 16, 16, 16, 16, 16, 16];                 // half of what is sent is what was sent before
  let us = 0, free = 0, waits = false, table = false;                                   // free: when the line is quiet again. The time board's log has whole microseconds, so this has them too
  const to = (t) => { us = Math.ceil(t); always.forEach((b, i) => b.runTo(zero[i] + us * HZ / 1e6)); };
  const put = (kind, bytes) => {
    mine.put({ kind, bytes: Uint8Array.from(bytes), us: (start + us) % 2 ** 32 });
    for (const b of always) if (kind === CUT) b.cut(b.now); else b.send(bytes);
  };
  const quiet = () => { if (us < free) to(free); };
  for (let step = 0; step < 140; step++) {
    const what = random(10);
    if (waits) {                                                                        // nothing goes out before the latch
      to(us + 13 + random(90e3)); quiet(); put(LATCH, [0xfe]); free = us + BYTE; waits = false;
    } else if (what < 6) {                                                              // a row, which stops the one before it
      if (us < free && !table) put(CUT, []); else quiet();
      const again = random(2) === 0 && last.length, text = again ? last : Array.from({ length: 10 }, () => 32 + random(95)); if (!again && random(3) === 0) text.splice(1 + random(10), 0, 46);
      last = text;
      waits = random(2) === 0; rows++; table = false;
      // Now and then its checksum. Behind that command come ten bytes that are left of older rows, the end of a shorter one
      // too. The clock never sends the command alone: at a high rate a byte right behind it would get lost. So a point among
      // the first of them lights or not by the microsecond, on the board itself: here there is none.
      const left = Array.from({ length: 10 }, () => 32 + random(95)).map((c, k) => (k < 4 && c === 0x2e ? 0x2d : c)); if (random(2)) left[random(10)] = 0x0a;
      const row = random(8) ? [0x90, ...text] : [0x9d, ...left];
      put(DMA, [...row, waits ? 0x0a : 0x92]); free = us + (row.length + 1) * BYTE;
    } else if (what === 6) { quiet(); const f = rate = random(2) ? rate : [1000, 4000, 8000, 20000, 64000, 100000][random(6)]; put(SEND, [0x91, f >> 14 & 127, f >> 7 & 127, f & 127]); free = us + 4 * BYTE; to(free); }
    else if (what === 7) { quiet(); if (random(2)) balance = [16, ...Array.from({ length: 8 }, () => 1 + random(16))]; put(DMA, [0x94, ...balance]); free = us + 10 * BYTE; table = true; }
    else if (what === 8) { quiet(); put(DMA, [0x20, 0x90, 0x92]); free = us + 3 * BYTE; }                                             // the display goes off
    to(us + (random(3) ? random(600) : random(40e3)));
    if (random(6) === 0 || step === 139) {                                               // somebody looks, when the last byte has had its time
      quiet(); to(us + 7000); looks++;
      const [folded, open] = mine.look();
      always.forEach((b, i) => {
        const cells = b.row(5.5e-3), want = i === 0 ? cells : cells.reverse().map((c) => ({ ...c, segments: turnCell(c.segments) }));
        const got = i === 0 ? folded : open, text = (c) => JSON.stringify(c);
        if (text(got.byte) !== text(want.map((c) => c.segments)) || text(got.dp) !== text(want.map((c) => c.point))) wrong.push(`seed ${FIRST + run}, step ${step}, ${i ? 'open' : 'folded'}: ${got.byte}, not ${want.map((c) => c.segments)}`);
        else shown.add(got.byte.join());
      });
    }
  }
}
check(`${looks} looks at ${rows} rows: what is lit is what boards that never stop light`, looks > 300 && shown.size > 200 && !wrong.length, `${shown.size} pictures, ${wrong.length} differ: ${wrong[0]}`);
console.log(failed ? `\n${failed} FAIL` : '\nALL PASS');
process.exitCode = failed ? 1 : 0;
