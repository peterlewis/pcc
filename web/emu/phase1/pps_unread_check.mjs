// pps_unread_check.mjs — a timing record that no computer takes does not hold the settings back.
// With "pps = on" the clock sends one $PMTXTS line for each GPS pulse. The store of settings is not
// written while a line waits to go out, so that the 20 ms of a flash erase cannot delay the line.
// A computer that is connected but reads nothing (the port is closed: the app's tab was shut, pccd
// has stopped) never takes the line. It then waited for good, and so did the store: a setting changed
// with the clock's buttons was kept in memory only, and lost at the next power-off.
// A line that is still not out half a second after its pulse is now given up. The next pulse makes
// a new one.
// Run: node pps_unread_check.mjs
import factory from '../clock-fw.mjs';

process.env.TZ = 'UTC';
const M = await factory();
const w = (n, r = 'void', a = []) => M.cwrap(n, r, a);
const bootWarm = w('emu_boot', 'void', ['number']), bootCold = w('emu_boot_cold', 'void', ['number']);
const tick = w('emu_tick'), pps = w('emu_pps'), pendsv = w('emu_pendsv'), pendsvPending = w('emu_pendsv_pending', 'number');
const subms = w('emu_subms', 'number');
const cfg = w('emu_config_line', 'void', ['string']), usb = w('emu_usb_host', 'void', ['number']);
const pmtxts = w('emu_pmtxts_line', 'string'), busyNext = w('emu_cdc_busy_next', 'void', ['number']);
const ev = w('emu_menu_event', 'void', ['number']), menuTick = w('emu_menu_tick', 'void', ['number']);
const eeReset = w('emu_ee_reset', 'void'), eeLoad = w('emu_ee_load', 'void'), ovrClear = w('emu_ovr_clear', 'void'), ovrValid = w('emu_ovr_valid', 'number');
const setMtime = w('emu_set_mtime', 'void', ['number', 'number']), setBright = w('emu_set_brightness', 'void', ['number']);
const dirty = w('emu_menu_dirty', 'number'), setUart = w('emu_set_uart_ready', 'void', ['number']), secOf = w('emu_menu_section', 'number');

const EVT = { BTN1: 0x91, REL: 0x93, S1: 0x94, S2: 0x95 }, SEC_DISP = 2;
const results = [];
const check = (n, pass) => results.push({ n, pass: !!pass });

// A change of BRIGHT with the clock's buttons, saved, and back at the clock: the store has it to write.
function changeASetting() {
  setBright(0);
  ev(EVT.S1); ev(EVT.REL);
  for (let g = 0; secOf() !== SEC_DISP && g < 8; g++) ev(EVT.BTN1);
  ev(EVT.S1); ev(EVT.REL); ev(EVT.S1); ev(EVT.REL);
  ev(EVT.BTN1);
  ev(EVT.S1); ev(EVT.REL); ev(EVT.S2); ev(EVT.REL); ev(EVT.S2); ev(EVT.REL);
}
// `ms` of the clock running. Each millisecond the main loop tries the line (as main.c does while one
// is pending) and looks at the store. Returns the lines that went out.
function run(ms) {
  const out = [];
  for (let i = 0; i < ms; i++) {
    tick(); if (pendsvPending()) pendsv();
    const line = pmtxts(); if (line) out.push(line.trim());
    menuTick(0);
  }
  return out;
}
const pulse = () => { pps(); if (pendsvPending()) pendsv(); };
const start = () => { bootCold(1783627200); bootWarm(1783627200); eeReset(); setMtime(0x5AA5, 0x1234); setUart(1); usb(1); cfg('pps = on'); busyNext(0); pulse(); run(1000); };

// 1. A computer that reads: the line goes out at once, and the store is written after it.
start();
pulse();
changeASetting();
check('a computer that reads: the store waits for the line', dirty() === 1);
const got = run(10);
check(`... the line goes out (${got.length} line)`, got.length === 1 && /^\$PMTXTS,/.test(got[0]));
check('... and then the store is written', dirty() === 0);

// 2. A computer that reads nothing: the line cannot go out.
start();
busyNext(1e9);
pulse();
changeASetting();
const early = run(400);
check(`a computer that reads nothing: no line goes out (${early.length})`, early.length === 0);
check(`... the store still waits at ${subms()} ms after the pulse, in case the computer takes the line`, dirty() === 1);
run(200);
check(`... at ${subms()} ms the line is given up and the store is written`, dirty() === 0);
ovrClear(); eeLoad();
check('... so the setting is there after a power-off', ovrValid() === 1);

// 3. The same over many seconds: every pulse makes a line, none holds the store for more than its half second.
start();
busyNext(1e9);
let held = 0;
for (let s = 0; s < 5; s++) { pulse(); run(300); changeASetting(); run(400); if (dirty() === 1) held++; run(300); }
check(`five seconds of pulses that nobody reads: the store was written in each (${held} held)`, held === 0);

// 4. The computer reads again: the next pulse's line goes out, and it is that pulse's line.
busyNext(0);
const stale = run(5);
check(`the computer reads again: no old line goes out late (${stale.length})`, stale.length === 0);
pulse();
const fresh = run(5);
check(`... the next pulse's line goes out (${fresh.length} line)`, fresh.length === 1 && /^\$PMTXTS,/.test(fresh[0]));

// 5. A port that is busy for a moment (another line is on its way) loses nothing.
start();
pulse();
busyNext(30);
const late = run(60);
check(`a port that is busy for 30 tries: the line still goes out (${late.length} line)`, late.length === 1);

const bad = results.filter((r) => !r.pass);
for (const r of results) console.log((r.pass ? 'ok   ' : 'FAIL ') + r.n);
console.log(bad.length ? `${bad.length} FAILED` : `ALL PASS (${results.length})`);
process.exitCode = bad.length ? 1 : 0;
