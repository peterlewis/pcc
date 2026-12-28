// Somebody folds the clock and opens it again. The app draws that with the two boards of js/date-board.js, one folded and one
// open, and a rule for the row between them (hinge() in js/clockface.js). Here it is compared with one board that is
// turned, the flashed image, as the time board sends it a row each second. Run: node fold_check.mjs [first seed]
import { readFileSync } from 'node:fs';
import { DateBoard, HZ, turnCell } from './dateboard.mjs';
import { IMAGE } from './clock.mjs';
import { DateRow } from '../../js/date-board.js';
import { CLOCKFACE_CORE } from '../../js/clockface.js';

const image = new Uint8Array(readFileSync(IMAGE)), FIRST = Number(process.argv[2] ?? 1), DMA = 1, LATCH = 4;
let failed = 0;
const check = (name, ok, more = '') => { if (!ok) failed++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : '  ' + more}`); };
// What the pins light, in the frame of a folded clock: a board that is turned keeps its lamps.
const lamps = (b) => { const cells = b.row(5.5e-3), c = b.pins.turned ? cells : cells.reverse().map((x) => ({ ...x, segments: turnCell(x.segments) })); return JSON.stringify([c.map((x) => x.segments), c.map((x) => x.point)]); };

const wrong = []; let looks = 0, turns = 0, down = 0;
for (let run = 0; run < 16; run++) {
  let seed = FIRST + run; const random = (n) => (seed = (seed * 48271) % 2147483647) % n;
  let open = run % 2 === 0;
  const one = new DateBoard(image), mine = new DateRow(image), hinge = CLOCKFACE_CORE.hinge(open);
  one.turn(!open); one.run(25e-3);
  const zero = one.now, to = (ms) => one.runTo(zero + Math.round(ms * HZ / 1000));
  const put = (ms, kind, bytes) => { to(ms); mine.put({ kind, bytes: Uint8Array.from(bytes), us: Math.round(ms * 1000) }); one.send(bytes); };
  for (let s = 0; s < 12; s++) {
    const at = s * 1000, now = random(4) === 0;                                                // a row that is shown at once, as the menu's
    const text = Array.from({ length: 10 }, () => 48 + random(43)); if (random(3) === 0) text.splice(1 + random(9), 0, 46);
    const events = [[at + 900, () => put(at + 900, DMA, [0x90, ...text, now ? 0x92 : 0x0a])]];
    if (!now) events.push([at + 1000, () => put(at + 1000, LATCH, [0xfe])]);
    // It looks at the switch fifty times a second, so a turn in the last 20 ms before a row can be too late for it.
    for (let n = random(3); n > 0; n--) { const t = at + 40 + random(1000); if (Math.abs(t - at - 900) > 45) events.push([t, () => { to(t); open = !open; one.turn(!open); hinge.turn(open); turns++; }]); }
    for (let n = 0; n < 6; n++) { const t = at + 40 + random(1000); if (Math.abs(t - at - 900) > 12 && Math.abs(t - at - 1000) > 12) events.push([t, () => look(t)]); }
    events.sort((a, b) => a[0] - b[0]).forEach(([, go]) => { go(); hinge.row(mine.rows); });       // the app draws often
  }
  function look(t) {
    to(t + 7); looks++;
    const both = mine.look(), laid = hinge.row(mine.rows), got = both[laid ? 1 : 0], want = lamps(one);
    if (laid !== open) down++;
    if (JSON.stringify([got.byte, got.dp]) !== want) wrong.push(`seed ${FIRST + run}, ${t} ms`);
  }
}
check(`${looks} looks at a clock that was turned ${turns} times, ${down} at a row that is upside down: as the board lights it`, looks > 500 && turns > 100 && down > 50 && !wrong.length, `${wrong.length} differ: ${wrong.slice(0, 4).join('; ')}`);
console.log(failed ? `\n${failed} FAIL` : '\nALL PASS');
process.exitCode = failed ? 1 : 0;
