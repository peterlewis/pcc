// The two buttons, through the date board's own firmware: what it sends to the time board and when. The app's buttons
// keep the same times (PRESS in js/clock-commands.js). Run: node buttons_check.mjs
import { Clock } from './clock.mjs';
import { PRESS } from '../../js/clock-commands.js';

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
check('a button that is held steps again and again, at the times of the app', near(held, [PRESS.first, PRESS.hold, PRESS.hold + PRESS.again, PRESS.hold + 2 * PRESS.again]), JSON.stringify(held.sent) + JSON.stringify(PRESS));
const both = await press(false, (c) => { c.press(1); c.press(2); c.run(3200); c.press(1, false); c.press(2, false); c.run(300); });
check('both buttons: the stages of the menu, at the times of the app', bytes(both) === '94 95 96 94 93' && near(both, [PRESS.both, PRESS.both + PRESS.stage, PRESS.both + 2 * PRESS.stage]), JSON.stringify(both.sent));
const short = await press(false, (c) => { c.press(1); c.press(2); c.run(500); c.press(1, false); c.press(2, false); c.run(300); });
check('both for half a second: nothing', !short.sent.length, JSON.stringify(short.sent));
const menu = await press(false, (c) => { c.press(1); c.press(2); c.run(1000); c.press(1, false); c.press(2, false); c.run(200); });
check('both for a second: the menu is open and the date board shows it', menu.c.E.layer() === 1 && menu.c.dateRow().trim() === menu.c.E.menuText().trim() && menu.c.dateRow().trim() !== '', JSON.stringify([menu.c.dateRow(), menu.c.E.menuText()]));

console.log(failed ? `\n${failed} FAIL` : '\nALL PASS');
process.exitCode = failed ? 1 : 0;
