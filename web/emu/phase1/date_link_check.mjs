// date_link_check.mjs — what the time board sends to the date board besides the rows.
// 1. A new refresh rate (MATRIX_FREQUENCY) goes out as four bytes in a blocking send. While a row or
//    the balance table is on its way the UART is busy and the HAL refuses the send. The time board
//    then changed its own rate and the date board kept the old one. The rate is now sent again from
//    the main loop until it has gone out.
// 2. The balance table (seg_balance) is sent again from time to time, in case a frame was lost: "every
//    2 s" by its comment. It was counted in passes of the main loop, 2048 of them, and the loop does
//    many passes in a millisecond. It is now counted in time.
// Run: node date_link_check.mjs
import factory from '../clock-fw.mjs';

process.env.TZ = 'UTC';
const M = await factory();
const w = (n, r = 'void', a = []) => M.cwrap(n, r, a);
const bootWarm = w('emu_boot', 'void', ['number']), bootCold = w('emu_boot_cold', 'void', ['number']);
const tick = w('emu_tick'), poll = w('emu_poll'), pendsv = w('emu_pendsv'), pendsvPending = w('emu_pendsv_pending', 'number');
const cfg = w('emu_config_line', 'void', ['string']), peek = w('emu_cfg_peek', 'number', ['string']);
const busyNext = w('emu_u2_busy_next', 'void', ['number']), freqSent = w('emu_u2_freq_sent', 'number'), balSent = w('emu_u2_bal_sent', 'number');
const delayedRun = w('emu_delayed_freq_run'), setUart = w('emu_set_uart_ready', 'void', ['number']);

const results = [];
const check = (n, pass) => results.push({ n, pass: !!pass });
const start = () => { bootCold(1783627200); bootWarm(1783627200); busyNext(0); setUart(1); };

// ---- 1. the refresh rate ---------------------------------------------------------------------
start();
let before = freqSent();
cfg('MATRIX_FREQUENCY = 20000');
check('the UART is free: the new rate goes to the date board at once', freqSent() - before === 1);

before = freqSent();
busyNext(1);                                   // a row is on its way
cfg('MATRIX_FREQUENCY = 16000');
check('the UART is busy: the rate cannot go out now', freqSent() - before === 0);
check(`... the time board has the new rate (${peek('matrix')} Hz)`, peek('matrix') === 16000);
delayedRun();                                  // the main loop's next pass
check(`... and the date board gets it on the next pass of the main loop (${freqSent() - before} sent)`, freqSent() - before === 1);
delayedRun(); delayedRun();
check('... once, not on every pass after it', freqSent() - before === 1);

before = freqSent();
busyNext(3);                                   // busy for three passes
cfg('MATRIX_FREQUENCY = 20000');
delayedRun(); delayedRun();
check('busy for three tries: still not out', freqSent() - before === 0);
delayedRun(); delayedRun();
check('... then it goes out, once', freqSent() - before === 1);

// ---- 2. the balance table ---------------------------------------------------------------------
// `ms` of the clock, with `passes` of the main loop in each millisecond. Returns when each frame went out,
// in milliseconds from the start.
const uw = w('emu_uwtick', 'number');
function frames(ms, passes) {
  const t0 = uw(), at = []; let last = balSent();
  for (let i = 0; i < ms; i++) {
    tick(); if (pendsvPending()) pendsv();
    for (let p = 0; p < passes; p++) { poll(); const n = balSent(); if (n !== last) { at.push(uw() - t0); last = n; } }
  }
  return at;
}
for (const [passes, strength] of [[1, 100], [40, 150]]) {       // a new strength each time: the clock remembers what it sent
  start();
  cfg('MATRIX_FREQUENCY = 16000'); cfg(`seg_balance = ${strength}`);
  const at = frames(11050, passes), gaps = at.slice(1).map((t, k) => t - at[k]);
  check(`${passes} passes a millisecond: the table goes to the date board when it is set (after ${at[0]} ms)`, at[0] <= 5);
  check(`... and again every 2 s (gaps of ${gaps.join(', ')} ms)`, gaps.length === 5 && gaps.every((g) => g >= 2000 && g <= 2150));
}

const bad = results.filter((r) => !r.pass);
for (const r of results) console.log((r.pass ? 'ok   ' : 'FAIL ') + r.n);
console.log(bad.length ? `${bad.length} FAILED` : `ALL PASS (${results.length})`);
process.exitCode = bad.length ? 1 : 0;
