// The words of a row in the app (rowText), in its own copy of the date board's font, are what the board lights: every
// mode, in both positions of the hinge. The app says these words, and draws other rows with that font.
// Both boards run their own firmware (clock.mjs). Run: node rows_check.mjs
import { Clock, turnCell } from './clock.mjs';
import { rowText } from '../../js/date-board.js';
import { CLOCKFACE_CORE } from '../../js/clockface.js';

let failed = 0;
const check = (name, ok, more = '') => { if (!ok) failed++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : '  ' + more}`); };
const words = (c) => { const at = c.E.daterow(); return rowText(c.M.HEAPU8.slice(at, at + 32)); };
const lit = (cells) => cells.map((c) => c.segments.toString(16).padStart(2, '0') + (c.point ? '.' : ' ')).join('');
// The app draws the row in the frame of the folded clock. Seen on the open clock, which is turned, it is the other way round.
function drawn(text, open) {
  const { byte, dp } = CLOCKFACE_CORE.dateCells(text, open), at = (k) => (open ? 9 - k : k);
  return lit(Array.from({ length: 10 }, (_, k) => ({ segments: open ? turnCell(byte[at(k)]) : byte[k], point: dp[at(k)] })));
}
const MODES = ['ISO8601_STD', 'ISO_ORDINAL', 'ISO_WEEK', 'UNIX', 'JULIAN_DATE', 'MODIFIED_JD', 'SHOW_OFFSET', 'SHOW_TZ_NAME', 'WEEKDAY', 'WEEKDA_DD',
  'WDY_MM_DD', 'COUNTDOWN', 'SATVIEW', 'DEBUG_BRIGHTNESS', 'DEBUG_RTC', 'TEXT', 'FIRMWARE_CRC_T', 'VBAT', 'DISPLAYTEST', 'TTFF', 'SUN', 'SUN_AZEL', 'MOON',
  'GRID', 'LATLON', 'TEMPCOMP', 'LST', 'SOLAR', 'ADEV', 'STAR', 'ZONE2', 'DARK'];

const clock = await Clock.start({ at: Date.UTC(2026, 11, 26, 21, 59, 50) / 1000 });
for (const line of ['page_ms = 300', 'fake_latitude = 51.4779', 'fake_longitude = -0.0015', 'text = a1.b2.c3']) clock.config(line);
clock.run(50);
for (const mode of MODES) {
  const id = clock.E.modeId('MODE_' + mode), wrong = [];
  clock.E.enable(id);
  for (const open of [false, true]) {
    clock.board.turn(!open);                             // it looks at the hinge fifty times a second
    clock.run(1050 - clock.ms % 1000);                   // from .900 to the pulse the row waits for the latch: nothing else goes out
    clock.E.render(id); clock.carry();
    for (const wait of [140, 350, 350]) {                // three moments between two turns of a page
      clock.run(wait);
      const text = words(clock), want = drawn(text, open), got = lit(clock.cells());
      if (want !== got) wrong.push(`${open ? 'open' : 'folded'}: the app has ${JSON.stringify(text)} ${want}, the board ${got}`);
    }
  }
  check(mode, !wrong.length, wrong[0]);
}

// When: the row and the seconds change together, with the pulse.
{
  const c = await Clock.start({ at: Date.UTC(2026, 11, 26, 23, 59, 58) / 1000 }), at = { app: [], board: [] };
  let a = '', b = ''; c.run(1500);
  c.each = (ms) => {
    const x = words(c), y = c.dateRow();
    if (x !== a) at.app.push([ms, a = x]); if (y !== b) at.board.push([ms, b = y]);
  };
  c.run(1500);
  check('the new date comes at midnight', at.board.at(-1)[1] === '2026-12-27' && Math.abs(at.board.at(-1)[0] - 2000) <= 1, JSON.stringify(at.board));
  check('the app changes it in the same millisecond', at.app.at(-1)[1] === '2026-12-27' && Math.abs(at.app.at(-1)[0] - at.board.at(-1)[0]) <= 1, JSON.stringify(at.app));
}
// Texts of any kind. One lamp lights at most, for the last point.
{
  const c = await Clock.start({}), id = c.E.modeId('MODE_TEXT'), wrong = [];
  let seed = 7; const r = (n) => ((seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff) >> 12) % n;
  for (let i = 0; i < 120; i++) {
    const open = i % 2 === 1, text = Array.from({ length: 1 + r(16) }, () => (r(4) ? String.fromCharCode(33 + r(94)) : '.')).join('');
    c.board.turn(!open); c.run(c.ms % 1000 > 850 ? 1021 - c.ms % 1000 : 21); c.config('text = ' + text); c.E.render(id); c.carry(); c.run(4);
    const want = drawn(words(c), open), got = lit(c.cells());
    if (want !== got) wrong.push(`${JSON.stringify(text)} ${open ? 'open' : 'folded'}: ${want}, the board ${got}`);
  }
  check('120 texts', !wrong.length, `${wrong.length} differ, the first: ${wrong[0]}`);
}
console.log(failed ? `\n${failed} FAIL` : '\nALL PASS');
process.exitCode = failed ? 1 : 0;
