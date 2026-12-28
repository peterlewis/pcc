// The picture of a connected clock: the emulator gets the clock's own lines and pulses, and shows what the clock shows.
import test from 'node:test';
import assert from 'node:assert/strict';
import { inside, readout, run, second, setTime, startApp, until, withClock, withSim } from './app.mjs';
import { frame, nodeEmu } from './fakes.mjs';
import { DEFAULT_CONFIG } from '../js/default-config.js';

const T0 = Date.UTC(2026, 11, 24, 12) / 1000, hms = (t) => new Date(t * 1000).toISOString().slice(11, 19).replaceAll(':', '');
/// `seconds` of a clock whose lines come `late` ms after each pulse, drawn every `step` ms. From `lost` on without pulses.
/// → one entry for each frame after the first ten seconds: { want, big, ms, level, row }.
function watch(emu, step, { seconds = 25, late = 40, lost = Infinity, report } = {}) {
    const seen = [];
    emu.setLive(true); let drawn = 0;
    for (let at = 0; at < seconds * 1000; at += step) {
        for (let s = Math.floor((at - step - late) / 1000) + 1; s * 1000 + late <= at; s++) {
            if (s < 0 || s >= lost) continue;
            if (report) emu.reported(report);
            emu.pulsePps(s * 1000 + late - drawn); drawn = s * 1000 + late;
            emu.feedLine(frame(`GNRMC,${hms(T0 + s)}.00,A,5128.67400,N,00000.09000,W,0.0,,241226,,,A,V`));
            emu.feedLine(frame(`GNGGA,${hms(T0 + s)}.00,5128.67400,N,00000.09000,W,1,12,0.72,46.0,M,45.3,M,,`));
        }
        emu.tick(at - drawn); drawn = at;
        const f = emu.frame().time;
        if (at >= 10e3) seen.push({ want: hms(T0 + Math.floor((at - late) / 1000)), big: f.big.join(''), ms: f.smallFade.map((v) => +v.toFixed(2)), level: emu.precision().level, row: emu.frame().dateRow });
    }
    return seen;
}

for (const fade of ['off', 'on']) test(`significance_fade = ${fade}: with a pulse each second all digits are lit`, async () => {
    const seen = watch(await nodeEmu(`MODE_ISO8601_STD = enabled\nsignificance_fade = ${fade}\n`), 16);
    assert.deepEqual([...new Set(seen.map((f) => `${f.level} ${f.ms}`))], ['P3 1,1,1']);
});

test('significance_fade = on: without pulses the digits go out one after the other, by the firmware\'s own bound', async () => {
    const seen = watch(await nodeEmu('MODE_ISO8601_STD = enabled\nsignificance_fade = on\n'), 50, { seconds: 200, lost: 12 });
    const last = seen.at(-1), first = seen[0];
    assert.deepEqual(first.ms, [1, 1, 1]);
    assert.ok(last.ms[2] === 0 && last.ms[0] === 1, `the thousandths are out, the tenths still lit: ${last.ms}`);
    assert.ok(seen.every((f, i) => !i || f.ms.every((v, k) => v <= seen[i - 1].ms[k])), 'none lights up again');
});

for (const step of [16, 130, 333, 500, 1000]) test(`a page that draws every ${step} ms shows each second`, async () => {
    const seen = watch(await nodeEmu('MODE_ISO8601_STD = enabled\n'), step), off = seen.filter((f) => f.big !== f.want);
    assert.ok(off.length <= seen.length * 0.1, `${off.length} of ${seen.length} frames show another second, such as ${JSON.stringify(off[0])}`);
});

/// The app with a clock on the wire, in a time of its own. `draw(step, ms)` draws every `step` ms for so long, and gives how far
/// each picture was ahead of the clock, in ms. `says(s)`: what the clock sends of the second `s`, [[ms after it, lines], …].
async function onTheWire(t) {
    const app = await withClock(), real = Object.getOwnPropertyDescriptor(performance, 'now');
    let now = (Math.floor(Date.now() / 1000) + 200) * 1000, next = now / 1000, waits = [];
    Object.defineProperty(performance, 'now', { value: () => now, configurable: true });
    t.after(() => { setTime(null); if (real) Object.defineProperty(performance, 'now', real); else delete performance.now; });
    const at = (ms) => { now = ms; setTime(Math.floor(ms)); };
    app._emuLast = now;
    return function draw(step, length, says = (s) => [[1.4, second(s)]]) {
        const from = now, off = [];
        for (let i = 1; i * step < length; i++) {
            const drawn = from + i * step;
            for (; next * 1000 <= drawn; next++) waits.push(...says(next).map(([ms, lines]) => [next * 1000 + ms, lines]));
            while (waits.length && waits[0][0] <= drawn) { const [ms, lines] = waits.shift(); at(ms); for (const l of lines) app.bridge.line(l); }
            at(drawn); app.driveEmu();
            const f = app.emu.frame().time, [, , m1, m2, s1, s2, ds, cs, ms] = [...f.big, ...f.small];
            off.push(((m1 * 10 + m2) * 60 + s1 * 10 + s2) * 1000 + ds * 100 + cs * 10 + ms - drawn % 3600e3);
        }
        return off;
    };
}
const within = (off, least, most, what) => assert.ok(Math.min(...off) >= least && Math.max(...off) <= most, `${what}: ${Math.min(...off).toFixed(1)} to ${Math.max(...off).toFixed(1)} ms`);

// The pulse's line comes 1 to 2 ms after it. The time between two frames is no whole number of milliseconds on most screens,
// and a page that nobody looks at draws seldom.
test('the picture is within 4 ms of the clock, however often the page draws', async (t) => {
    const draw = await onTheWire(t);
    for (const [what, step] of [['24 times a second', 1000 / 24], ['60 times', 1000 / 60], ['120 times', 1000 / 120], ['144 times', 1000 / 144], ['every 37 ms', 37], ['every 700 ms', 700], ['every 2.3 s', 2300]]) {
        draw(step, 5000); within(draw(step, 15e3), -4, 1, what);
    }
});

// The receiver has lost its pulse for a second, and the clock's other lines say the time as late as ever.
test('one pulse that does not come: the picture is never a second off', async (t) => {
    const draw = await onTheWire(t); let n = 0;
    draw(1000 / 60, 5000);
    for (const [what, step] of [['60 times a second', 1000 / 60], ['every 100 ms', 100], ['every 300 ms', 300]])
        within(draw(step, 12e3, (s) => { const [pulse, ...rest] = second(s); return n++ % 4 === 2 ? [[121, rest]] : [[1.4, [pulse]], [121, rest]]; }), -160, 1, what);
});

// Without pulses the tenths rest on the last calibration of the clock's 32 kHz crystal, and $PMTXTS tells when that was.
const LIMITS = 'MODE_ISO8601_STD = on\nTolerance_time_1ms = 10\nTolerance_time_10ms = 20\nTolerance_time_100ms = 100\n';
const digits = (emu) => emu.frame().time.small.filter((d) => typeof d === 'number').length;
/// `next(i)` draws the second `i`: how many digits are lit behind the point, and from which second on. The panel says the same.
function goOut(emu, seconds, next) {
    const steps = []; let differ = 0;
    for (let i = 1; i <= seconds; i++) {
        next(i);
        if (steps.at(-1)?.[0] !== digits(emu)) steps.push([digits(emu), i]);
        if (emu.precision().level !== 'P' + digits(emu)) differ++;
    }
    assert.ok(differ <= steps.length, `the panel says something else ${differ} times`);       // the digits follow with the next second
    return steps;
}

test('without pulses a connected clock keeps its tenths for as long as its last calibration allows', async () => {
    for (const [what, report, want] of [
        ['30 seconds before', { calibrated: T0 - 30 }, [[2, 10], [1, 20], [0, 50]]],
        ['none yet', { calibrated: 0 }, [[2, 10], [0, 20]]],
        ['not reported', {}, [[2, 10], [0, 20]]],
    ]) {
        const emu = await nodeEmu(LIMITS);
        watch(emu, 100, { seconds: 20, report });                                      // the last pulse is a second old then
        const steps = goOut(emu, 60, () => emu.tick(1000));
        assert.equal(steps[0][0], 3, what);
        assert.deepEqual(steps.slice(1).map(([lit]) => lit), want.map(([lit]) => lit), what);
        for (const [k, [, at]] of want.entries()) assert.ok(Math.abs(steps[k + 1][1] - at) <= 2, `${what}: ${want[k][0]} digits from ${steps[k + 1][1]} s on, not ${at}`);
    }
});

test('and the app takes the time of it from the clock\'s own lines, in REVIEW too', async (t) => {
    let now = T0; setTime(now * 1000); t.after(() => setTime(null));
    const app = inside(await startApp({ files: { 'config.txt': LIMITS } }));
    await until(() => app.appMode() === 'connected' && app.cfgEd.from === 'clock', 'the clock connects');
    const go = (opts) => { setTime(++now * 1000); run(app, 1, { from: now, seq: now - T0, ...opts }); };
    for (let i = 0; i < 40; i++) go({ sincecal: 10 + i });                              // calibrated ten seconds before the first
    const S = app.session.S;
    assert.equal(S.pps.calibrated, T0 + 1 - 10);
    const steps = goOut(app.emu, 70, () => go({ fix: false }));
    assert.deepEqual(steps.map(([lit]) => lit), [3, 2, 1, 0]);
    assert.ok(Math.abs(steps[3][1] - 51) <= 2, `after ${steps[3][1]} s`);
    const emu = await nodeEmu(''), end = T0 + 500, lines = [4, 3, 2, 1].flatMap((ago) => second(end - ago).map((text) => ({ t: (end - ago) * 1000 + 60, dir: 'rx', text })));
    assert.ok(app.seedReviewEmu(emu, { nmeaLog: lines, pps: { ...S.pps, calibrated: end - 40 } }, end * 1000));
    for (let i = 0; i < 30; i++) emu.tick(1000);
    assert.equal(digits(emu), 1);
});

// What a clock says of itself: its temperature with each pulse, the rest when it is asked (tc_dump, adev_dump).
const REPORT = {
    temp: 27,
    tc: {
        hse: { n: 7421, tmin: 21, tmax: 34, b: 0.0421, c: -0.00125, valid: true }, lse: { n: 512, a: 18.5, b: -0.3, c: -0.02, valid: true },
        t0: 40, die: [21, 34], state: 'L', offset: -0.25, wander: { level: 156, windows: 300 },
    },
    adev: { sigmas: [4.6e-8, 2.3e-8, 1.2e-8] },
};
const rows = (seen) => [...new Set(seen.map((f) => f.row))].sort();

test('TEMP COMP shows what the clock reports of itself', async () => {
    const config = 'MODE_TEMPCOMP = enabled\npage_ms = 1000\nfreq_hold = on\ntc_learn = on\ntc_t0 = 40\ntc_lse_a = 3\ntc_hse_b = 1\ntc_seed_lo = 20\ntc_seed_hi = 30\ntc_seed = on\n';
    // 13 degrees below 40: 18.5 + 0.3 * 13 - 0.02 * 169 = 19.02 ppm.
    assert.deepEqual(rows(watch(await nodeEmu(config), 50, { report: REPORT })), ['HSE -0.25', 'n  7421 L', 'rtC  19.02', 'tC  27C']);
    // It has said nothing yet: dashes, and nothing from the emulator itself.
    assert.deepEqual(rows(watch(await nodeEmu(config), 50)), ['HSE ----', 'n ----', 'rtC ----', 'tC ----']);
});

test('ALLAN DEV and FIRST FIX TIME: the values of the clock, or dashes', async () => {
    const config = 'MODE_ADEV = enabled\npage_ms = 1000\n';
    assert.deepEqual(rows(watch(await nodeEmu(config), 50, { report: REPORT })), ['1 4.6e-08', '2 2.3e-08', '4 1.2e-08']);
    assert.deepEqual(rows(watch(await nodeEmu(config), 50)), ['Adev ----']);
    assert.deepEqual(rows(watch(await nodeEmu(config), 50, { report: REPORT, seconds: 40, lost: 20 }).slice(20 * 20)), ['Adev HOLd']);
    assert.deepEqual(rows(watch(await nodeEmu('MODE_TTFF = enabled\n'), 50, { report: REPORT })), ['ttff ----']);
});

test('the debug rows are the clock\'s reports, and it does not report its checksums', async () => {
    const row = async (config, report) => rows(watch(await nodeEmu(config), 50, { report }));
    assert.deepEqual(await row('MODE_DEBUG_RTC = on\n', { cal: -40 }), ['rtc -40']);
    assert.deepEqual(await row('MODE_DEBUG_RTC = on\n', {}), ['rtc ----']);
    assert.deepEqual(await row('MODE_DEBUG_BRIGHTNESS = on\n', { light: { adc: 168, dac: 3480 } }), ['0168 3480']);
    assert.deepEqual(await row('MODE_DEBUG_BRIGHTNESS = on\n', {}), ['---- ----']);
    const emu = await nodeEmu('MODE_FIRMWARE_CRC = on\n'), seen = [];
    emu.setLive(true);
    for (let i = 0; i < 2; i++) { emu.tick(1500); seen.push(emu.frame().dateRow); emu.button1(); }
    assert.deepEqual(seen, ['t ----', 'd ----']);
    // The open menu draws the row itself, whatever the mode below it.
    for (const mode of ['TTFF', 'TEMPCOMP', 'DEBUG_RTC', 'DEBUG_BRIGHTNESS', 'FIRMWARE_CRC']) {
        const menu = await nodeEmu(`MODE_${mode} = on\n`), plain = await nodeEmu('MODE_ISO8601_STD = on\n');
        for (const e of [menu, plain]) { e.setLive(true); e.tick(1500); }
        const own = menu.frame().dateRow, seen = new Set();
        for (const [byte, what] of [[0x94, 'both buttons held'], [0x93, 'the menu open']]) {
            for (const e of [menu, plain]) e.menuEvent(byte);
            for (let i = 0; i < 12; i++) { for (const e of [menu, plain]) e.tick(100); seen.add(menu.frame().dateRow === plain.frame().dateRow ? 'menu' : menu.frame().dateRow); }
            assert.equal(menu.frame().dateRow, plain.frame().dateRow, `${mode}, ${what}`);
        }
        assert.deepEqual([...seen].filter((r) => r !== 'menu' && r !== own), [], 'before the menu has painted: ' + mode);
        assert.match(own, /-{4}$/);
    }
});

test('without GPS the digits stay lit for as long as the clock\'s own numbers say', async () => {
    const config = 'MODE_ISO8601_STD = enabled\nsignificance_fade = on\nfreq_hold = on\ntc_apply = on\ntc_learn = on\n';
    const at = async (minutes, report) => watch(await nodeEmu(config), 1000, { report, seconds: 20 + minutes * 60, lost: 20 }).at(-1).ms;
    assert.deepEqual(await at(60, REPORT), [1, 1, 1], 'an hour: 0.2 ms at most');
    const later = await at(180, REPORT);
    assert.ok(later[2] === 0 && later[1] === 1, 'three hours: more than a millisecond: ' + later);
    assert.deepEqual((await at(3)).slice(1), [1, 0], 'a clock whose crystal nobody knows');
});

// ---- through the app ----
/// What a clock answers to "tc_dump = on" (dumps.h), as far as the picture needs it.
const DUMP = [
    '# tempcomp: hse n=7421 lse n=512, die 21..34 C, state L', 'tc_t0 = 40', frame('PMTXTC,H,7421,21,34,0.04210,-0.001250,V'), frame('PMTXTC,L,512,18.5000,-0.30000,-0.020000,V'),
    '# freq_hold: -0.2500 ppm over 80 s of lock', '# fade: wander 156 e-12/rt-s (learned, 300 windows), +-232 us at 1 h plus any offset left in',
];
const file = (more) => ({ files: { 'config.txt': DEFAULT_CONFIG.replace('freq_hold = off', 'freq_hold = on').replace('significance_fade = off', 'significance_fade = on') + more } });

test('the app hands the clock\'s report to the picture, now and in REVIEW', async (t) => {
    t.after(() => setTime(null));
    const app = await withClock(file('\nMODE_TEMPCOMP = on\npage_ms = 1000\n')), S = app.session.S;
    for (const l of DUMP) app.bridge.line(l);
    assert.deepEqual([S.tc.offset, S.tc.wander], [-0.25, { level: 156, windows: 300 }]);
    app.showMode('tempcomp');
    const seen = new Set();
    let at = Math.floor(Date.now() / 1000);
    for (let i = 0; i < 13; i++) { at = run(app, 1, { from: at, temp: 27 }); if (i) seen.add(app._frame.dateRow); }      // the report comes with the first pulse
    assert.deepEqual([...seen].sort(), ['HSE -0.25', 'n  7421 L', 'rtC  19.02', 'tC  27C']);
    assert.equal(app.emu.precision().level, 'P3');
    // Without pulses it sends no temperature: the last one goes after ten seconds.
    seen.clear();
    for (let i = 0; i < 24; i++) { setTime((at + 1) * 1000); at = run(app, 1, { from: at, fix: false }); if (i > 11) seen.add(app._frame.dateRow); }
    assert.ok(seen.has('tC ----') && !seen.has('tC  27C'), [...seen].join(' | '));
    // REVIEW has an emulator of its own. It gets the report from the recording's session.
    const emu = await nodeEmu(''), end = 1.8e12, rows = new Set();
    for (let i = 0; i < 8; i++) {
        const now = end + i * 1000, lines = [4, 3, 2, 1].flatMap((ago) => second(now / 1000 - ago, { temp: 24 }).map((text) => ({ t: now - ago * 1000 + 60, dir: 'rx', text })));
        assert.ok(app.seedReviewEmu(emu, { nmeaLog: lines, pps: { temp: 24, lastEdge: now / 1000 - 1 }, tc: S.tc }, now));
        rows.add(emu.frame().dateRow.replace(/\d+/g, '#'));
    }
    // Its time stands still, so a clock that is folded there does not wait for a row.
    assert.ok(app._frame.dateRows); app.paintEmuFrame(emu);
    assert.equal(app._frame.dateRows, null);
    assert.ok([...rows].every((r) => /^(tC  #C|HSE -#\.#|rtC  #\.#|n  # L)$/.test(r)), [...rows].join(' | '));
    // A clock that does not say how far its crystal is off.
    app.bridge.line('# freq_hold: ---- (needs 59 s of GPS lock)');
    assert.equal(S.tc.offset, null);
});

test('a simulated clock measures its own crystal, so its digits stay lit without GPS as on a real one', async (t) => {
    const app = await withSim(t);
    app.command('significance_fade = on'); app.showMode('tempcomp', { modesEnabled: { ...app.state.modesEnabled, tempcomp: true } });
    const seen = new Set();
    for (let i = 0; i < 90; i++) { app.frame(1000); seen.add(app._frame.dateRow); }
    assert.ok(seen.has(`tC  ${app.session.S.pps.temp}C`), 'the temperature that TIMING shows: ' + [...seen].join(' | '));
    app.emu.setSignal(false);
    for (let i = 0; i < 600; i++) app.frame(1000);
    assert.deepEqual(app.emu.frame().time.smallFade, [1, 1, 1], 'ten minutes');
    // The time-lapse shows how the digits go out one after the other, in half a minute.
    app.emu.setTimelapse(true);
    const lit = () => app.emu.frame().time.smallFade.map((v) => +(v > 0.5)).join(''), steps = [];
    for (let i = 0; i < 400; i++) { app.frame(100); if (steps.at(-1) !== lit()) steps.push(lit()); }
    assert.deepEqual(steps, ['111', '110', '100', '000']);
});

test('the debug rows in the app: the calibration and the light that the pages show', async (t) => {
    const only = (mode) => ({ files: { 'config.txt': mode + ' = on\n' } }), row = (app) => { app.frame(1300); return app.emu.frame().dateRow; };      // a row comes with the next second
    let app = await withClock(only('MODE_DEBUG_RTC'));
    assert.equal(row(app), 'rtc -40');
    app = await withClock(only('MODE_DEBUG_BRIGHTNESS'));
    assert.equal(row(app), '---- ----');
    app.bridge.line(frame('PMBRIT,1168,3480,A,40,186')); run(app, 1);
    assert.equal(row(app), '1168 3480');
    app.session.S.bright.at -= 4000;
    assert.equal(row(app), '---- ----', 'no light for three seconds');
    app = await withSim(t);
    app.command('MODE_DEBUG_RTC = on'); for (let i = 0; i < 40 && !/^rtc/.test(row(app)); i++) app.emu.button1();
    assert.equal(row(app), 'rtc ' + app.session.S.pps.calerr);
    app.command('MODE_DEBUG_BRIGHTNESS = on'); for (let i = 0; i < 40 && !/^\d{4} \d{4}$/.test(row(app)); i++) app.emu.button1();
    app.frame(2000);
    const [adc, dac] = row(app).split(' ').map(Number), [shown, says] = readout(app, 'Brightness');
    assert.deepEqual([says, shown], ['AUTO · LIGHT ' + adc, Math.round(dac / 40.95) + '%']);
});

/// Seconds of a clock after `now`, drawn; the last one up to its middle, where the emulator's second is that of the clock.
function seconds(app, now, n, fix) {
    app.frame(500);
    for (let i = 1; i <= n; i++) {
        setTime((now + i) * 1000 + 20);
        for (const l of second(now + i, { fix, seq: 5000 + now + i - T0 })) app.bridge.line(l);
        app.frame(i < n ? 1000 : 500);
    }
    return now + n;
}

test('without GPS the picture goes on with the time, however long the page was in the background', async (t) => {
    let now = T0; setTime(now * 1000); t.after(() => setTime(null));
    const app = inside(await startApp({ files: { 'config.txt': DEFAULT_CONFIG } }));
    await until(() => app.appMode() === 'connected' && app.cfgEd.from === 'clock', 'the clock connects');
    now = seconds(app, seconds(app, now, 20, true), 20, false);
    assert.equal(app.emu.state().now - now, 0, 'before');
    for (const [pause, slept] of [[30], [3600], [86400], [8 * 3600, true]]) {
        now += pause; setTime(now * 1000);
        app._emuLast = performance.now() - (slept ? 100 : pause * 1000);      // the page's own clock can stand still while the computer sleeps
        app.driveEmu();
        now = seconds(app, now, 4, false);
        assert.equal(app.emu.state().now - now, 0, `after ${pause} s ${slept ? 'of sleep' : 'in the background'}`);
    }
    // The fix comes back in the background, and is lost there again: 15 s with pulses, then 15 s without.
    now += 600;
    for (let i = 1; i <= 30; i++) { setTime((now + i) * 1000 + 20); for (const l of second(now + i, { fix: i <= 15, seq: 9000 + i })) app.bridge.line(l); }
    now += 30; app._emuLast = performance.now() - 630e3; app.driveEmu();
    now = seconds(app, now, 4, false);
    assert.equal(app.emu.state().now - now, 0, 'after 15 s without pulses that no frame has seen');
});

for (const [what, lines] of [
    ['its pulse line comes first', (l) => l], ['its pulse line comes last', (l) => [...l.slice(1), l[0]]],
    ['it has no pulse line, as with the firmware that it came with', (l) => l.slice(1)],
]) test(`the picture is in the second of the clock: ${what}`, async (t) => {
    const now = T0; setTime(now * 1000); t.after(() => setTime(null));
    const app = inside(await startApp({ files: { 'config.txt': DEFAULT_CONFIG } }));
    await until(() => app.appMode() === 'connected' && app.cfgEd.from === 'clock', 'the clock connects');
    app.frame(500);
    for (let i = 1; i < 9; i++) {
        setTime((now + i) * 1000 + 20);
        for (const l of lines(second(now + i, { seq: 5000 + i }))) app.bridge.line(l);
        app.frame(500);
        assert.equal(app.emu.state().now - now, i);
        app.frame(500);
    }
});
