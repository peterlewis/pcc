// TIMING: what the room says about the pulses while they come, after they stop, and before the first one. The app
// runs on a time of its own here. The place is Greenwich.
process.env.TZ = 'UTC';
import test from 'node:test';
import assert from 'node:assert/strict';
import { second, setTime, startApp, TICKS } from './app.mjs';
import { fakeCanvas, frame, newSession, tick } from './fakes.mjs';
import { createRealDevice } from '../js/realdev.js';
import { drawPhase, drawPpmTemp, drawStair } from '../js/charts.js';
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
    assert.deepEqual([v.tHold, v.tHoldU, v.tHoldSub, v.tRackSt], ['0', 's', 'GPS DISCIPLINED', 'live']);
    assert.deepEqual([cell(v, 'Jitter'), cell(v, 'P2p')], ['35 ns', '200 ns']);
    assert.match(v.ppsBanner, /LIVE/);
});

test('when the pulses stop, the room says so, although the clock\'s flag stays', async () => {
    const app = await timing();
    let t = play(app, T0, 60);
    t = play(app, t, 12, { fix: false });
    let v = app.rv();
    assert.deepEqual([v.tHold, v.tHoldU, v.tHoldSub, v.tRackSt], ['12', 's', 'NO PULSE · FREE-RUNNING', 'stale']);
    assert.match(v.ppsBanner, /^NO PULSE FOR 12 s$/);
    assert.equal(cell(v, 'Jitter').slice(-2), 'ns', 'the pulses of the last quarter of an hour still count');
    play(app, t + 1200, 3, { fix: false });
    v = app.rv();
    assert.deepEqual([v.tHold, v.tHoldU, v.tJitter, v.tP2p, v.tTemp], ['20', 'min', '—', '—', '—'], 'nothing is left of them');
    play(app, t + 1300, 5);
    assert.deepEqual([app.rv().tHold, app.rv().tHoldSub, app.rv().tRackSt], ['0', 'GPS DISCIPLINED', 'live'], 'and back');
});

test('before the first pulse there are dashes and the reason', async () => {
    const app = await timing();
    let t = play(app, T0, 5, { fix: false });
    let v = app.rv();
    assert.deepEqual([v.tJitter, v.tP2p, v.tDrift, v.tHold, v.tTemp, v.tSeq], Array(6).fill('—'));
    assert.deepEqual([v.tRackSt, v.ppsBanner, v.tHoldSub], ['absent', 'NO FIX · NO PULSE YET', 'NO PULSE YET']);
    t = play(app, t, 3, { without: /PMTXTS/ });
    assert.equal(app.rv().ppsBanner, 'NO PULSE YET', 'the app has just asked for them');
    play(app, t, 5, { without: /PMTXTS/ });
    assert.deepEqual([app.rv().tRackSt, app.rv().ppsBanner], ['absent', 'NO $PMTXTS · NEEDS THE EXTENDED FIRMWARE']);
});

test('a pulse without a valid time is no lock', async () => {
    const app = await timing();
    play(app, T0, 5, { flags: 6 });
    assert.deepEqual([app.rv().tRackSt, app.rv().tJitter], ['absent', '—']);
});

test('the drift is a dash until the crystal has been measured', async () => {
    const app = await timing();
    const t = play(app, T0, 10, { calerr: 0, cal: T0 - 5000 });
    assert.deepEqual([app.rv().tDrift, app.rv().tTemp], ['—', '32'], 'the clock has just started');
    play(app, t, 3, { calerr: 38, cal: t - 1 });
    assert.equal(app.rv().tDrift, '18.4');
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
    assert.deepEqual([v.trBrSt, v.trBrV], ['warn', 'CONNECTED · COMPUTER 2.1 s OUT']);
    assert.deepEqual([v.spOn, v.spAbsent], [false, true]);
    assert.match(v.spAbsentMsg, /COMPUTER IS 2\.1 s OUT/);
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
