// menu_time_check.mjs: the menu leaves the clock's count of the second alone.
// The clock keeps its time row running under the menu. The emulator polls the menu from outside (emu_menu_event for a
// button, emu_menu_tick once a second for the idle exit). Neither may move the count of the second. A count that is set
// back never crosses .900, where the firmware stages the next second, and the time row then repeats one second for as
// long as the menu is open. Run: node menu_time_check.mjs
import factory from '../clock-fw.mjs';

const M = await factory();
const w = (n, r = 'void', a = []) => M.cwrap(n, r, a);
const bootCold = w('emu_boot_cold', 'void', ['number']);
const ms    = w('emu_tick');
const subms = w('emu_subms', 'number');
const now   = w('emu_now', 'number');
const ev    = w('emu_menu_event', 'void', ['number']);
const poll  = w('emu_menu_tick',  'void', ['number']);
const layer = w('emu_menu_layer', 'number');
const rowPtr = w('emu_daterow', 'number');
const row = () => { const p = rowPtr(); let s = ''; for (let i = 1; i <= 10; i++) { const c = M.HEAPU8[p + i]; if (c < 32 || c > 126) break; s += String.fromCharCode(c); } return s.trimEnd(); };

const EVT = { BTN1: 0x91, REL: 0x93, S1: 0x94 };
const results = [];
const check = (n, pass) => results.push({ n, pass: !!pass });
const run = (n) => { for (let i = 0; i < n; i++) ms(); };

bootCold(1783627200);
run(1000 - subms() + 450);                    // 450 ms into a second
const at = subms();
check(`the count of the second runs (${at})`, at === 450);

poll(0);
check(`a poll with the menu closed leaves the count (${subms()})`, subms() === at);
ev(EVT.S1);
check(`both buttons held: SETUP on the date row ("${row()}"), and the count stays (${subms()})`, row() === 'SETUP' && subms() === at);
ev(EVT.REL);
check(`released: the menu is open ("${row()}"), and the count stays (${subms()})`, layer() === 1 && row() === 'CAL' && subms() === at);
ev(EVT.BTN1);
check(`a button in the menu ("${row()}"): the count stays (${subms()})`, row() === 'ASTRO' && subms() === at);
poll(0);
check(`a poll with the menu open leaves the count (${subms()})`, subms() === at);

// In the window from .900 the firmware's own sender has the date row. A button there is taken all the same.
run(500);
const late = subms();
ev(EVT.BTN1);
check(`a button at .${late}: the menu steps ("${row()}"), and the count stays (${subms()})`, late === 950 && row() === 'DISP' && subms() === late);

// Three seconds with the menu open, polled ten times a second: three seconds pass.
const t0 = now();
for (let i = 0; i < 3000; i++) { ms(); if (i % 100 === 99) poll(0); }
check(`three seconds under the menu are three seconds (${now() - t0})`, now() - t0 === 3 && layer() === 1);

let fail = 0;
for (const r of results) { if (!r.pass) fail++; console.log(`${r.pass ? 'PASS' : 'FAIL'}  ${r.n}`); }
console.log(fail ? `\n${fail} FAIL` : `\nALL PASS`);
process.exitCode = fail ? 1 : 0;
