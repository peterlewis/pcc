// main_loop_check.mjs: the whole main loop, as the app runs it (emu_main_pass, once a millisecond), with what the app
// puts in for the hardware: the interrupt controller, the temperature sensor, and the counters at each pulse.
//   1. colon_balance masks an interrupt while it fills the colons' table. It must run here, and dim them.
//   2. The sensor reads what the app says: the firmware's own conversion gives the same degree, over the chip's range.
//   3. The firmware's own $PMTXTS is the line that the simulated clock sends (js/crystals.js).
//   4. From these pulses the clock learns how the simulated crystal goes with the temperature, and from each measurement of the
//      32 kHz crystal how far that one is off. When the app moves the time of the last measurement, it learns nothing.
//   5. The picture of a connected clock keeps the models which that clock has reported.
// Run: node main_loop_check.mjs   (from phase1/, after build.sh)
import factory from '../clock-fw.mjs';
import { Pulses, counted, cycles, left, temperature } from '../../js/crystals.js';

const results = [];
const check = (n, pass) => results.push({ n, pass: !!pass });
const AT = 1798300000;

async function clock(...lines) {
  const M = await factory({ print() {}, printErr() {} }), w = (n, r = 'void', a = []) => M.cwrap(n, r, a);
  const line = w('emu_config_line', 'void', ['string']), tick = w('emu_tick'), pass = w('emu_main_pass'), pendsv = w('emu_pendsv'), pending = w('emu_pendsv_pending', 'number');
  const settle = () => { if (pending()) pendsv(); }, step = () => { settle(); pass(); settle(); };
  w('emu_boot_cold', 'void', ['number'])(AT); for (const l of lines) line(l);
  // The display goes to this mode.
  const show = (name) => { const id = w('emu_mode_id', 'number', ['string'])(name), mode = w('emu_mode', 'number'), next = w('emu_button1'); for (let i = 0; mode() !== id && i < 60; i++) next(); if (mode() !== id) throw new Error('no ' + name); };
  return { M, w, line, step, show, ms(n) { for (let i = 0; i < n; i++) { tick(); step(); } }, taken: w('emu_cdc_take', 'string'), probe: w('emu_tc_probe', 'number', ['number']), temp: w('emu_told_temp', 'void', ['number']) };
}

// 1. The third number of $PMBRIT after its source is the scale of the colons, of 256.
{
  const c = await clock('brightness_report = on'), scale = () => { c.w('emu_usb_host', 'void', ['number'])(1); c.taken(); c.ms(2100); return +(/^\$PMBRIT,.*?(\d+)\*/.exec(c.taken()) || [])[1]; };
  const was = scale(); c.line('colon_balance = 100');
  let now; try { now = scale(); } catch (e) { now = e.message; }
  check(`colon_balance = 100: the colons go from ${was} to ${now} of 256`, was === 256 && now === 100);
}

// 2. Every four seconds the firmware measures; the row says what it found.
{
  const c = await clock('MODE_TEMPCOMP = on', 'page_ms = 1500'), row = c.w('emu_daterow', 'number')(), wrong = [];
  c.show('MODE_TEMPCOMP');
  for (let t = -20; t <= 85; t++) {
    const text = () => { let s = ''; for (let p = row + 1; c.M.HEAPU8[p] > 31; p++) s += String.fromCharCode(c.M.HEAPU8[p]); return s; };
    c.temp(t); c.ms(5000);
    let s = text(); for (let i = 0; i < 80 && !s.startsWith('tC'); i++) { c.ms(100); s = text(); }       // until its page comes
    if (+(/^tC +(-?\d+)C/.exec(s) || [])[1] !== t) wrong.push(`${t}: "${s}"`);
  }
  check(`the sensor, -20 to 85 °C: ${wrong.length ? wrong.length + ' wrong, ' + wrong[0] : 'the same degree'}`, !wrong.length);
}

// The simulated clock: its receiver gives a pulse each second, in place of the last millisecond's tick.
function pulse(c, t, lapse = false) {
  c.temp(Math.round(temperature(t))); c.w('emu_set_dwt', 'void', ['number'])(cycles(t)); c.w('emu_set_systick', 'void', ['number'])(left(t)); c.w('emu_set_lptim', 'void', ['number'])(counted(t)); c.w('emu_pps')(); if (lapse) c.w('emu_calibrated', 'void', ['number'])(0); c.step();
}
const fix = (c, t) => { const d = new Date(t * 1000).toISOString(); c.w('emu_feed_nmea', 'void', ['string'])(`$GNRMC,${d.slice(11, 19).replaceAll(':', '')}.00,A,5128.67400,N,00000.09000,W,0.010,,${d.slice(8, 10)}${d.slice(5, 7)}${d.slice(2, 4)},,,A,V*00\r\n`); };

// 3. and 4.
{
  const c = await clock('pps = on', 'tc_learn = on', 'significance_fade = on'), report = new Pulses(), flags = c.w('emu_flags', 'number'); c.w('emu_usb_host', 'void', ['number'])(1);
  let same = 0, first = '', n = 0, last = 0, measured = 0;
  const own = (line) => (line || '').trim().replace(/^(\$PMTXTS),\d+,(.*)\*..$/, '$1,$2');      // without the number of the pulse
  c.ms(999);
  for (let t = AT + 1; t <= AT + 9000; t++) {
    const f = flags(); c.taken(); pulse(c, t);
    const a = own(c.taken()), b = own(report.report(t, f)), [, at, , , , error, ago] = b.split(',').map(Number);
    if (error && at - ago !== last) { last = at - ago; measured++; }
    if (t > AT + 5) { n++; if (a === b) same++; else first ||= `${a} / ${b}`; }
    c.ms(300); fix(c, t); c.ms(699);
  }
  check(`$PMTXTS: ${same} of ${n} lines are those of the simulated clock ${first}`, same === n);
  // The line through its samples as the firmware takes them: in steps of two degrees, 80 cycles a second in a ppm.
  const bins = new Map();
  for (let t = AT + 13; t <= AT + 9000; t++) { const x = Math.floor(Math.round(temperature(t)) / 2) * 2, b = bins.get(x) || [0, 0]; b[0] += (cycles(t) - cycles(t - 1) - 80e6) | 0; b[1]++; bins.set(x, b); }
  const points = [...bins].map(([x, [sum, n]]) => [x, sum / n, n]), all = points.reduce((a, p) => a + p[2], 0), mean = (k) => points.reduce((a, p) => a + p[k] * p[2], 0) / all, mx = mean(0), my = mean(1);
  const line = points.reduce((a, [x, y, n]) => a + n * (x - mx) * (y - my), 0) / points.reduce((a, [x, , n]) => a + n * (x - mx) ** 2, 0) / 80, slope = c.probe(2);
  check(`it learns the crystal: ${slope.toFixed(5)} ppm for a degree, and its pulses say ${line.toFixed(5)}`, c.probe(0) === 1 && line > 0.001 && Math.abs(slope / line - 1) < 0.05);
  // The other one, by the answer to tc_dump. The first measurement after power-on only tells the firmware that there is one.
  const lse = () => { c.w('emu_tc_dump_start')(); let out = ''; for (let l, i = 0; i < 40; i++) if ((l = c.w('emu_tc_dump_next', 'string')())) out += l; return /\$PMTXTC,L,(\d+),([-.\d]+),([-.\d]+),([-.\d]+),(.)/.exec(out)?.slice(1) || []; };
  const [taken, k0, k1, k2, valid] = lse(), off = [23, 24, 25, 26].map((d) => { const x = d - c.w('emu_cfg_peek', 'number', ['string'])('tc_t0'), y = d - 25; return Math.abs(+k0 + k1 * x + k2 * x * x - (18.48 + 0.323 * y - 0.0258 * y * y)); });
  check(`the 32 kHz crystal: ${taken} samples of ${measured} measurements, ${Math.max(...off).toFixed(2)} ppm off at most`, measured > 130 && +taken === measured - 1 && valid === 'V' && Math.max(...off) < 0.5);
  for (let age = 1; age < 200; age += 3) { c.w('emu_force_holdover', 'void', ['number'])(age); c.ms(20); }
  check(`the time-lapse without GPS: ${lse()[0]} samples, as before`, lse()[0] === taken);
  // With GPS the time-lapse moves the time at each pulse. What the firmware measures meanwhile, once in 64 seconds, still counts.
  for (let t = AT + 9100; t < AT + 9800; t++) { pulse(c, t, true); c.ms(300); fix(c, t); c.ms(699); }
  const more = lse()[0] - taken;
  check(`the time-lapse with GPS: ${more} samples in 700 seconds`, more === 10 || more === 11);
  c.w('emu_boot_cold', 'void', ['number'])(AT + 20000); c.line('tc_learn = on'); c.ms(3000);
  check(`a new start: ${lse()[0]} samples`, lse()[0] === '0');
}

// 5.
{
  const c = await clock('tc_learn = on', 'tc_apply = on', 'freq_hold = on', 'MODE_TEMPCOMP = on');
  const tell = () => {
    c.w('emu_told_state', 'void', ['number'])('S'.charCodeAt(0)); c.temp(33);
    c.w('emu_told_hse', 'void', Array(6).fill('number'))(1, 0.0421, -0.00125, 21, 34, 7421); c.w('emu_told_lse', 'void', Array(7).fill('number'))(1, 18.5, -0.3, -0.02, 21, 34, 40);
  };
  const model = () => [0, 1, 2, 3, 4, 6].map((k) => +c.probe(k).toFixed(5)).join(' ');
  c.show('MODE_TEMPCOMP');
  c.ms(999); tell();
  const told = [1, 1, 0.0421, -0.00125, 18.5, 'S'.charCodeAt(0)].join(' '); let changed = 0, other = '';
  for (let t = AT + 1; t <= AT + 1000; t++) { c.w('emu_pps')(); tell(); c.step(); c.ms(300); fix(c, t); c.ms(699); if (model() !== told) { changed++; other ||= ': ' + model(); } }
  check(`a connected clock's models: ${changed} of 1000 seconds have others${other}`, changed === 0);
}

let ok = 0;
for (const r of results) { console.log(`${r.pass ? 'ok  ' : 'FAIL'} ${r.n}`); if (r.pass) ok++; }
console.log(`\n${ok}/${results.length} checks passed`);
process.exit(ok === results.length ? 0 : 1);
