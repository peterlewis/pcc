// TIMING: what the room says about the pulses while they come, after they stop, and before the first one. The app
// runs on a time of its own here. The place is Greenwich.
process.env.TZ = 'UTC';
import test from 'node:test';
import assert from 'node:assert/strict';
import { inside, readout, second, setTime, startApp, TICKS, withClock, withSim } from './app.mjs';
import { all, has, one, show, words } from './markup.mjs';
import { fakeCanvas, frame, newSession, tick } from './fakes.mjs';
import { createRealDevice } from '../js/realdev.js';
import { drawPhase, drawPpmTemp, drawSignalPath, drawStair } from '../js/charts.js';
import { modelStream, runPrefilter } from '../js/prefilter.mjs';
import { driftFit } from '../js/readings.js';

const T0 = 1798027200;
const connected = async (app) => { for (let i = 0; i < 200 && app.appMode() !== 'connected'; i++) await tick(10); assert.equal(app.appMode(), 'connected'); };
/// `n` seconds of the clock from `t`, each on its own time. `without` leaves out the lines that match, `cal` is when the
/// clock last calibrated its crystal. Returns the next second.
function play(app, t, n, { without = /^$/, ns = (i) => TICKS[i % TICKS.length] * 12.5, cal, ...opts } = {}) {
    for (let i = 0; i < n; i++, t++) {
        setTime(t * 1000 + 150);
        for (const l of second(t, { ns: ns(i), ...(cal && { sincecal: t - cal }), ...opts })) if (!without.test(l)) app.bridge.line(l);
        setTime(t * 1000 + 900);
        app.onTickStats();
    }
    return t;
}
async function timing(opts) {
    setTime(T0 * 1000);
    const app = await startApp(opts);
    await connected(app);
    return app;
}
const cell = (v, k) => [v['t' + k], v['t' + k + 'U']].join(' ');
test.afterEach(() => setTime(null));

test('while the pulses come, the room is locked and shows how far they spread', async () => {
    const app = await timing();
    play(app, T0, 120);
    const v = app.rv();
    assert.deepEqual(readout(app, 'Holdover'), ['0s', 'GPS DISCIPLINED', 'live']);
    assert.deepEqual([cell(v, 'Jitter'), cell(v, 'P2p')], ['35 ns', '200 ns']);
    assert.match(v.ppsBanner, /LIVE/);
});

test('when the pulses stop, the room says so, although the clock\'s flag stays', async () => {
    const app = await timing();
    let t = play(app, T0, 60);
    t = play(app, t, 12, { fix: false });
    let v = app.rv();
    assert.deepEqual(readout(app, 'Holdover'), ['12s', 'RUNS FREE', 'stale']);
    assert.match(v.ppsBanner, /^NO PULSE FOR 12 s$/);
    assert.equal(cell(v, 'Jitter').slice(-2), 'ns', 'the pulses of the last quarter of an hour still count');
    play(app, t + 1200, 3, { fix: false });
    v = app.rv();
    assert.deepEqual([v.tHold, v.tHoldU, v.tJitter, v.tP2p, v.tTemp], ['20', 'min', '—', '—', '—'], 'nothing is left of them');
    play(app, t + 1300, 5);
    assert.deepEqual(readout(app, 'Holdover'), ['0s', 'GPS DISCIPLINED', 'live'], 'and back');
});

test('before the first pulse there are dashes and the reason', async () => {
    const app = await timing();
    let t = play(app, T0, 5, { fix: false });
    let v = app.rv();
    assert.deepEqual([v.tJitter, v.tP2p, v.tDrift, v.tHold, v.tTemp, v.tSeq], Array(6).fill('—'));
    assert.deepEqual([v.ppsBanner, ...readout(app, 'Holdover')], ['NO FIX · NO PULSE YET', '—', 'NO PULSE YET', 'absent']);
    t = play(app, t, 3, { without: /PMTXTS/ });
    assert.equal(app.rv().ppsBanner, 'NO PULSE YET', 'the app has just asked for them');
    play(app, t, 5, { without: /PMTXTS/ });
    assert.deepEqual([readout(app, 'PPS edges')[2], app.rv().ppsBanner], ['absent', 'NO $PMTXTS · NEEDS THE EXTENDED FIRMWARE']);
});

test('a pulse without a valid time is no lock', async () => {
    const app = await timing();
    play(app, T0, 5, { flags: 6 });
    assert.deepEqual(readout(app, 'Phase jitter'), ['—', 'NO PULSE YET', 'absent']);
});

test('the drift is a dash until the crystal has been measured', async () => {
    const app = await timing();
    const t = play(app, T0, 10, { calerr: 0, cal: T0 - 5000 });
    assert.deepEqual([app.rv().tDrift, app.rv().tTemp], ['—', '32'], 'the clock has just started');
    play(app, t, 3, { calerr: 38, cal: t - 1 });
    assert.equal(app.rv().tDrift, '18.4');
});

test('the fit says what it still needs', async () => {
    const app = await timing(), t = play(app, T0, 5), P = app.session.S.pps;
    const says = (n, from, to) => { P.samples = Array.from({ length: n }, (_, i) => ({ t: T0, temp: Math.round(from + (to - from) * i / (n - 1)), ppm: 18 })); app.onTickStats(); return app.rv().fitStatus; };
    assert.deepEqual([says(0), says(200, 24, 27), says(12, 20, 29), says(200, 20, 29), says(200, 10, 40)],
        ['NOT MEASURED YET', 'SPANS 3 OF 8 °C', '12 OF 30 SAMPLES', 'READY · LINE', 'READY · PARABOLA'], t);
});

test('each calibration of the crystal is one value, also when it does not change', async () => {
    const session = await newSession(), rd = createRealDevice(session, { replay: true });
    rd.replayBegin(T0 * 1000);
    const pulse = (s, calerr, cal) => rd.replayLine((T0 + s) * 1000, frame(`PMTXTS,${100 + s},${T0 + s},999,246,79999,${calerr},${s - cal},32,7`));
    for (let s = 0; s < 40; s++) pulse(s, 0, -9000);                       // after a start: no result yet, the last one long ago
    assert.deepEqual([session.S.pps.samples.length, session.S.pps.ppm], [0, null]);
    for (let s = 40; s < 240; s++) pulse(s, 38, 39 + 64 * Math.floor((s - 40) / 64));
    assert.deepEqual(session.S.pps.samples.map((p) => [p.t - T0, +p.ppm.toFixed(2)]), [[39, 18.41], [103, 18.41], [167, 18.41], [231, 18.41]],
        'each at the time of its calibration');
});

test('a computer whose time is out is named, and its pulses are not shown', async () => {
    const app = await timing({ health: { far_offset_s: -2.104, raw: 600 } });
    play(app, T0, 20);
    app.spSyncSource();
    const v = app.rv();
    assert.equal(v.ppsBanner, 'COMPUTER 2.1 s OUT');
    assert.deepEqual([v.cOutOn, v.cOut], [true, '2.1 s OUT']);
    assert.deepEqual([v.spOn, v.spAbsent], [false, true]);
    assert.match(v.spAbsentMsg, /^This computer is 2\.1 s out\./);
    assert.equal(v.tJitterU, 'ns', 'the clock measures these by itself');
});

// ---- the charts ----
const TOK = { bg: '#000', inset: '#010101', line: '#222', lineSoft: '#191919', line2: '#333', txt: '#fff', txt2: '#aaa', txt3: '#777', led: '#e00', acq: '#fa0', lock: '#0c8', none: '#f63', gps: '#48f', glo: '#e55', gal: '#fa4', bds: '#7cf' };
const texts = (c) => c.calls.filter(([k]) => k === 'fillText').map(([, s]) => String(s));
const drawn = (paint) => {
    globalThis.window ??= {};
    const c = fakeCanvas(600, 240); paint(c);
    for (const [k, ...a] of c.calls) for (const x of a.flat()) if (typeof x === 'number') assert.ok(Number.isFinite(x), k + ' got ' + a.join(', '));
    return c;
};
const list = TICKS.map((v, i) => ({ t: T0 + i, us: v / 80 }));

test('PHASE fits its scale to the pulses, in nanoseconds', () => {
    const c = drawn((c) => drawPhase(c, TOK, list, 1800, T0 + 120, 0));
    assert.ok(texts(c).includes('ns'), texts(c).join(' '));
    assert.ok(texts(c).includes('+100') && texts(c).includes('−100') || texts(c).includes('+50') && texts(c).includes('−50'), 'round steps: ' + texts(c).join(' '));
    const y = c.calls.filter(([k, x]) => k === 'lineTo' && x > 520 && x < 589).map(([, , v]) => v);
    assert.ok(Math.max(...y) - Math.min(...y) > 100, 'the pulses fill the frame');
    assert.ok(!texts(c).some((s) => /OUTLIER/.test(s)));
});

test('PHASE counts a capture that went wrong, and says when the pulses stopped', () => {
    const bad = list.map((p, i) => (i === 60 ? { ...p, us: p.us - 1000 } : p));
    assert.ok(texts(drawn((c) => drawPhase(c, TOK, bad, 1800, T0 + 120, 0))).includes('1 OUTLIER'));
    assert.ok(texts(drawn((c) => drawPhase(c, TOK, list, 1800, T0 + 300, T0 + 119))).includes('NO PULSE'));
});

test('without pulses PHASE has no scale and no band', () => {
    for (const none of [[], list.map((p) => ({ ...p, t: p.t - 4000 }))]) {
        const c = drawn((c) => drawPhase(c, TOK, none, 1800, T0 + 120, 0));
        assert.deepEqual(texts(c), ['NO PULSE IN THE LAST 30 MIN']);
    }
});

test('OSCILLATOR DRIFT carries the last value on, and shows none before there is one', () => {
    const temps = steps(0, 1800, 10).map((ago) => ({ t: T0 - ago, temp: 32 })).reverse();
    const c = drawn((c) => drawStair(c, TOK, [{ t: T0 - 5000, temp: 32, ppm: 18.4 }], 1800, T0, temps, T0));
    const xs = c.calls.filter(([k, , y]) => /To$/.test(k) && y > 9 && y < 140).map(([, x]) => x);
    assert.ok(Math.min(...xs) <= 45 && Math.max(...xs) >= 585, 'a line over the whole frame');
    assert.ok(texts(c).includes('18.8'), texts(c).join(' '));
    const none = texts(drawn((c) => drawStair(c, TOK, [], 1800, T0, temps, T0)));
    assert.ok(!none.includes('0.4') && none.includes('NOT MEASURED YET'), none.join(' '));
    assert.deepEqual(texts(drawn((c) => drawStair(c, TOK, [], 1800, T0, [], 0))), ['NO PULSE IN THE LAST 30 MIN']);
});

test('DRIFT VS DIE TEMP draws its curve when there is one', () => {
    const at = (n, from, to) => steps(from, to, n).map((temp, i) => ({ t: i, temp, ppm: 18 - 0.03 * (temp - 25) }));
    const lines = (s) => drawn((c) => drawPpmTemp(c, TOK, s, driftFit(s))).calls.filter(([k]) => k === 'lineTo').length;
    assert.ok(lines(at(40, 32, 32)) < 20, 'one temperature: the values, no curve');
    assert.ok(lines(at(40, 20, 40)) >= 60, 'twenty degrees: the curve');
    assert.deepEqual(texts(drawn((c) => drawPpmTemp(c, TOK, [], driftFit([])))), ['NOT MEASURED YET']);
});
function steps(from, to, n) { return Array.from({ length: n }, (_, i) => from + (to - from) * i / (n - 1)); }

test('a time axis has its marks at round times', () => {
    const marks = (span) => texts(drawn((c) => drawPhase(c, TOK, list, span, T0 + 120, 0))).filter((s) => /^−\d+[′h]$|^now$/.test(s)).reverse();
    assert.deepEqual([900, 1800, 3600, 6 * 3600, 86400].map(marks), [
        ['−15′', '−10′', '−5′', 'now'], ['−30′', '−20′', '−10′', 'now'], ['−1h', '−45′', '−30′', '−15′', 'now'], ['−6h', '−4h', '−2h', 'now'], ['−24h', '−18h', '−12h', '−6h', 'now']]);
});

test('SIGNAL PATH keeps its data in the frame and counts the pulses below it', () => {
    const c = drawn((c) => drawSignalPath(c, TOK, runPrefilter(modelStream({ n: 480, coreSigmaUs: 10, outlierRate: 0.035, outlierMagUs: 120, driftUs: 6, seed: 7 })), {}));
    const at = c.calls.findIndex(([k]) => k === 'clip'), [, l, t, w, h] = c.calls[at - 1];
    assert.equal(c.calls[at - 1][0], 'rect');
    assert.ok(c.calls.findIndex(([k]) => k === 'closePath') > at, 'the gate is drawn after it');
    assert.ok(l > 20 && t >= 8 && w < 480 && h < 230, [l, t, w, h].join(' '));
    assert.deepEqual(texts(c).filter((s) => /^\d00$|^0$/.test(s)).sort((a, b) => a - b).slice(-5), ['0', '100', '200', '300', '400']);
});

// ---- the rest of the room ----
/// What the clock answers to "tc_dump = on" (dumps.h).
const MODEL = ['# tempcomp: hse n=7421 lse n=512, die 21..34 C, state A', 'tc_t0 = 40', 'tc_hse_b = 0.04210', 'tc_hse_c = -0.001250', 'tc_lse_a = 21.4200', 'tc_lse_b = 0.17350', 'tc_lse_c = 0.000910',
    frame('PMTXTC,H,7421,21,34,0.04210,-0.001250,V'), frame('PMTXTC,L,512,21.4200,0.17350,0.000910,V'), 'tc_seed_lo = 21', 'tc_seed_hi = 34'];
const compensation = (app) => { app.go('timing'); const box = all(show(app), '.mod').find((m) => words(one(m, 'h2')) === 'Temperature compensation'); return { box, rows: Object.fromEntries(all(box, '.table__row').slice(1).map((r) => { const [k, ...v] = all(r, 'span').map(words); return [k, v]; })) }; };

test('TEMPERATURE COMPENSATION: the clock\'s model and the fit of the app, about the same temperature', async () => {
    const app = await timing();
    play(app, T0, 5);
    assert.deepEqual([app.rv().tcSays, app.rv().tcState], ['ASKED, NO ANSWER YET', 'warn']);
    for (const l of MODEL) app.bridge.line(l);
    const k = [18.2, 0.17, 0.001], ppm = (T) => k[0] + k[1] * (T - 25) + k[2] * (T - 25) ** 2, S = app.session.S;
    S.pps.samples.length = 0;
    for (let i = 0; i < 90; i++) S.pps.samples.push({ t: T0 - 6000 + 64 * i, temp: 16 + (i % 20), ppm: ppm(16 + (i % 20)) });
    app.onTickStats();
    const { box, rows } = compensation(app);
    assert.equal(words(one(box, '.mod__stat')), 'APPLIED IN HOLDOVER');
    assert.deepEqual(rows['Samples'], ['512', String(S.pps.samples.length), '7,421']);
    assert.deepEqual(rows['Drift at 40 °C, ppm'], ['21.4200', ppm(40).toFixed(4), '—']);
    assert.deepEqual(rows['Slope, ppm/°C'], ['0.17350', (k[1] + 2 * k[2] * 15).toFixed(5), '0.04210']);
    assert.deepEqual(rows['Curve, ppm/°C²'], ['0.000910', '0.001000', '-0.001250']);
    assert.deepEqual([rows['Die temperature, °C'], rows['State']], [['—', '16–35', '21–34'], ['VALID', 'PARABOLA', 'VALID']]);
    assert.match(words(one(box, '.code')), /tc_lse_a = .* tc_seed = on$/, 'the lines for config.txt, tc_seed last');
    for (const l of [frame('PMTXTC,H,12,24,26,0.00000,0.000000,-'), frame('PMTXTC,L,3,0.0000,0.00000,0.000000,-')]) app.bridge.line(l);
    const { rows: young } = compensation(app);
    assert.deepEqual([young['Slope, ppm/°C'][0], young['Slope, ppm/°C'][2], young['State'][0]], ['—', '—', 'LEARNING'], 'a model that is not valid yet has no numbers');
});

test('without a clock TEMPERATURE COMPENSATION has dashes, and nothing to copy', async (t) => {
    const app = inside(await startApp({ pccd: false }));
    const { box, rows } = compensation(app);
    assert.equal(words(one(box, '.mod__stat')), 'NO CLOCK');
    assert.deepEqual([...new Set(Object.values(rows).flat())], ['—']);
    assert.ok(all(box, 'button').every((b) => has(b, 'disabled')));
    assert.equal(compensation(await withSim(t)).rows['Samples'][0], '—', 'the simulation has no model of its own');
});

test('COPY says what it did', async () => {
    const app = inside(await startApp({ pccd: false })), had = [];
    navigator.clipboard = { writeText: async (s) => { had.push(s); } };
    await app.rv().onSpCopy();
    assert.deepEqual([app.rv().spCopy, app.rv().tcCopy], ['Copied', 'Copy']);
    assert.match(had[0], /^# recommended configuration\n[\s\S]*corrtimeratio 10\n$/);
    navigator.clipboard = { writeText: async () => { throw new Error('not allowed'); } };
    await app.rv().onSpCopy();
    assert.equal(app.rv().spCopy, 'Not copied');
    delete navigator.clipboard;                      // a page that is not on https has none
    await app.rv().onSpCopy();
    assert.equal(app.rv().spCopy, 'Not copied');
});

test('SIGNAL PATH: where its samples come from', async (t) => {
    const says = (app) => { app.go('timing'); app.spSyncSource(); const v = app.rv(); return [v.spChip, v.spState, v.spOn ? '' : v.spAbsentMsg]; };
    assert.deepEqual(says(inside(await startApp({ pccd: false }))), ['NO SOURCE', 'absent', 'Connect through pccd, or start a simulation.']);
    const sim = await withSim(t);
    assert.deepEqual(says(sim), ['SIMULATED PULSES', 'sim', '']);
    sim._review = { playT: T0, source: 'pccd' }; sim._replay = { seek() {}, kind: 'pccd' }; sim.enterReview();
    assert.deepEqual(says(sim), ['NO SOURCE', 'absent', 'A recording holds no raw samples.']);
    sim.exitReview();
    assert.deepEqual(says(await withClock({ health: { raw: 9 } })), ['NO SOURCE', 'absent', 'pccd collects raw samples. It has 9 of the 16 that the filter needs.']);
});

test('SIGNAL PATH: a slider says when it is not at the recommended value, and goes back to it', async (t) => {
    const app = await withSim(t); app.go('timing'); app.spSyncSource();
    const knobs = () => app.rv().spKnobs, gate = () => knobs()[0];
    assert.deepEqual(knobs().map((k) => [k.val, k.state, k.atRec]), [['3.0', '', true], ['64', '', true], ['8', '', true], ['5', '', true], ['10', '', true]]);
    assert.equal(app.rv().spAtRec, true);
    const kept = () => +app.rv().spRack.find((c) => c.k === 'Rejected').v, before = kept();
    gate().set({ target: { value: '2' } });
    assert.deepEqual([gate().val, gate().state, gate().atRec, app.rv().spAtRec], ['2.0', 'warn', false, false]);
    assert.ok(kept() > before, 'a narrower gate rejects more');
    assert.match(app.rv().spConfig, /^# NON-DEFAULT/);
    gate().rec();
    assert.deepEqual([gate().val, app.rv().spAtRec, kept()], ['3.0', true, before]);
});

test('the recordings are of the real clock: a simulation does not show them', async (t) => {
    const history = { from: '2026-12-20', days: 4, bytes: 2400000, retain: 365 };
    const app = inside(await startApp({ clock: false, left: true, health: { history } }));
    app.go('archive');
    assert.deepEqual([app.rv().archShown, app.rv().archCaption.replace(' Reading…', '')], [true, 'pccd has 4 days, 2.4 MB, since 2026-12-20. It keeps 365 days.']);
    app.setSim(true);
    const v = app.rv();
    assert.deepEqual([v.archShown, v.archAbsent, v.archAbsentMsg], [false, true, 'The recordings are of the real clock. End the simulation to see them.']);
});

test('the recordings: while they are read and after a failure there is another text than for an empty time', async () => {
    const app = inside(await startApp({ clock: false, left: true, health: { history: { from: '2026-12-20', days: 4, bytes: 2400000, retain: 365 } } }));
    const sky = 't,fix,used,hdop,nsats,cn0_mean,cn0_max\n', timing = 't,off_min,off_max,off_mean,jit,ppm,temp\n', says = () => { const c = app.els.archSky = fakeCanvas(700, 233); app.drawChart('archSky'); return c.labels()[0].text; };
    const answer = (rows) => (u) => new Response(u.searchParams.get('series') === 'sky' ? sky + rows : timing);
    let open; app.bridge.routes['/history'] = () => new Promise((r) => { open = r; });
    app.go('archive'); app.setArchRange('7d'); await tick(20);
    assert.equal(says(), 'READING THE RECORDING');
    app.bridge.routes['/history'] = () => new Response('', { status: 500 });
    open(new Response('', { status: 500 })); await tick(20);
    assert.equal(says(), 'pccd DID NOT ANSWER');
    app.bridge.routes['/history'] = answer(''); app.fetchArchive(true); await tick(20);
    assert.equal(says(), 'NOTHING RECORDED IN THIS TIME');
    app.bridge.routes['/history'] = answer('1798020000,3,9,0.9,12,40,45\n1798020600,3,9,0.9,12,40,45\n'); app.fetchArchive(true); await tick(20);
    const drawn = says(); assert.doesNotMatch(drawn, /NOTHING|READING|ANSWER/);
    app.bridge.routes['/history'] = () => new Response('', { status: 503 }); app.fetchArchive(true); await tick(20);
    assert.equal(says(), drawn, 'a refresh that fails takes nothing away');
});

test('another time span while the first one is still read: the chart has the one that is chosen', async () => {
    const app = inside(await startApp({ clock: false, left: true, health: { history: { from: '2026-12-20', days: 4, bytes: 2400000, retain: 365 } } })), spans = [], wait = [];
    app.bridge.routes['/history'] = (u) => new Promise((r) => { spans.push(u.searchParams.get('to') - u.searchParams.get('from')); wait.push(() => r(new Response('t\n'))); });
    app.go('archive'); app.setArchRange('7d'); await tick(10); app.setArchRange('6h'); await tick(10);
    for (let i = 0; i < 4; i++) { wait.splice(0).forEach((go) => go()); await tick(10); }
    assert.deepEqual([spans.at(-1), app._arch.range], [21600, '6h']);
});

test('in Standby the charts say that there is no clock', async () => {
    const app = inside(await startApp({ pccd: false }));
    for (const name of ['phase', 'stair', 'ppmtemp', 'adev']) {
        const c = app.els[name] = fakeCanvas(400, 200); app.drawChart(name);
        assert.deepEqual(texts(c), ['NO CLOCK'], name);
    }
});

test('a chart in a dark frame has the dark colours on a light page', async () => {
    const app = inside(await startApp({ pccd: false }));
    app.setTheme('light');
    assert.match(app.tok().led, /^light /);
    assert.match(app.tok({ closest: (q) => (q === '[data-theme]' ? { dataset: { theme: 'dark' } } : null) }).led, /^dark /);
});
