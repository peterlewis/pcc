// The two buttons, through the date board's own firmware: what it sends to the time board and when, on a clock that runs.
// The app has a board for them that gets no rows (Buttons in js/date-board.js), so that must send the same.
// Run: node buttons_check.mjs
import { Clock } from './clock.mjs';
import { readFileSync } from 'node:fs';
import { IMAGE } from './clock.mjs';
import { Buttons } from '../../js/date-board.js';
import { MENU_AFTER } from '../../js/clock-commands.js';

let failed = 0;
const check = (name, ok, more = '') => { if (!ok) failed++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : '  ' + more}`); };
const press = async (turned, f) => { const c = await Clock.start({ turned }); c.run(30); const t0 = c.ms; f(c); return { c, sent: c.buttons.map((b) => [Math.round(b.ms - t0), b.byte]) }; };
const bytes = (r) => r.sent.map(([, b]) => b.toString(16)).join(' '), TICK = 20;      // it looks at the buttons fifty times a second
const near = (r, times) => r.sent.length >= times.length && times.every((t, i) => Math.abs(r.sent[i][0] - t) <= TICK);

for (const turned of [false, true]) {
  const where = turned ? 'folded' : 'open', [one, two] = turned ? [0x92, 0x91] : [0x91, 0x92];
  const tap = await press(turned, (c) => { c.press(1); c.run(60); c.press(1, false); c.run(300); });
  check(`${where}: a tap of button 1 goes out when it ends`, bytes(tap) === one.toString(16) && near(tap, [60]), JSON.stringify(tap.sent));
  const other = await press(turned, (c) => { c.press(2); c.run(60); c.press(2, false); c.run(300); });
  check(`${where}: and button 2 is the other one`, bytes(other) === two.toString(16), JSON.stringify(other.sent));
}
const held = await press(false, (c) => { c.press(1); c.run(2000); c.press(1, false); c.run(300); });
check('a button that is held steps again and again', near(held, [120, 840, 1040, 1240]), JSON.stringify(held.sent));
const both = await press(false, (c) => { c.press(1); c.press(2); c.run(3200); c.press(1, false); c.press(2, false); c.run(300); });
check('both buttons: the stages of the menu', bytes(both) === '94 95 96 94 93' && near(both, [MENU_AFTER, MENU_AFTER + 700, MENU_AFTER + 1400]), JSON.stringify(both.sent));
const short = await press(false, (c) => { c.press(1); c.press(2); c.run(500); c.press(1, false); c.press(2, false); c.run(300); });
check('both for half a second: nothing', !short.sent.length, JSON.stringify(short.sent));
const menu = await press(false, (c) => { c.press(1); c.press(2); c.run(1000); c.press(1, false); c.press(2, false); c.run(200); });
check('both for a second: the menu is open and the date board shows it', menu.c.E.layer() === 1 && menu.c.dateRow().trim() === menu.c.E.menuText().trim() && menu.c.dateRow().trim() !== '', JSON.stringify([menu.c.dateRow(), menu.c.E.menuText()]));

// The same presses on a clock with its rows, rates and tables, and on the board that gets none.
const image = readFileSync(IMAGE), presses = [];
for (const buttons of [[1], [2], [1, 2]]) for (const ms of [45, 110, 200, 1000]) for (const turned of [false, true]) presses.push({ buttons, ms, turned });
for (const lag of [60, 100, 150]) presses.push({ buttons: [1, 2], ms: 1200, turned: false, lag });
const wrong = [];
for (const { buttons, ms, turned, lag = 0 } of presses) {
  const [first, ...more] = buttons;
  const clock = await press(turned, (c) => { c.config('matrix_frequency = 100000'); c.press(first); c.run(lag); for (const n of more) c.press(n); c.run(ms); for (const n of buttons) c.press(n, false); c.run(300); });
  const alone = new Buttons(image), sent = []; let at = 0;
  const run = (n) => { for (let i = 0; i < n; i++) { at++; for (const byte of alone.run(1)) sent.push([at, byte]); } };
  alone.turn(turned); alone.press(first); run(lag); for (const n of more) alone.press(n); run(ms); for (const n of buttons) alone.letGo(n); run(300);
  if (sent.map(([, b]) => b).join() !== clock.sent.map(([, b]) => b).join() || sent.some(([t], i) => Math.abs(t - clock.sent[i][0]) > TICK + 1)) wrong.push(JSON.stringify({ buttons, ms, turned, lag, sent, clock: clock.sent }));
}
check(`${presses.length} presses: the board without rows sends the same bytes at the same times`, !wrong.length, wrong.join('\n      '));

console.log(failed ? `\n${failed} FAIL` : '\nALL PASS');
process.exitCode = failed ? 1 : 0;
