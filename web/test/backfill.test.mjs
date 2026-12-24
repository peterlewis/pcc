// TIMING starts with what pccd's recorder kept: the pulses of the last half hour, and a day of the crystal's error and
// the die temperature. Then the clock's own lines go on from there.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readout, second, setTime, startApp, TICKS } from './app.mjs';
import { fakeBridge, fakeCanvas, tick } from './fakes.mjs';
import { drawArchiveAux } from '../js/charts.js';
import { addRecorded, noPulses } from '../js/ppsts.js';
import { BridgeClock } from '../js/serial.js';

process.env.TZ = 'UTC';
const T0 = Date.UTC(2026, 0, 2, 12) / 1000;
const ns = (t) => TICKS[t % TICKS.length] * 12.5;
const phases = (from, to, of = ns) => Array.from({ length: to - from }, (_, i) => ({ t: from + i, residual_ns: of(from + i) }));

/// The recorder's answers to GET /history: `pulse(t)` says whether the clock had one in the second `t`.
function recorder({ pulse = () => true, ppm = 18.4, temp = 24 } = {}) {
    const asked = [];
    const answer = (u) => {
        const q = Object.fromEntries(u.searchParams), from = +q.from, to = +q.to, width = (to - from) / q.points;
        if (q.series === 'phase' || q.points === '1350') asked.push(q.series);     // the archive asks too, with other numbers
        const rows = [];
        if (q.series === 'phase') for (let t = from; t <= to; t++) { if (pulse(t)) rows.push(`${t},,${ns(t).toFixed(1)}`); }
        if (q.series === 'timing') for (let t = from + width / 2; t < to; t += width) if (pulse(t)) rows.push(`${Math.round(t)},-1.0,1.0,0.0,5.0,${ppm.toFixed(3)},${temp.toFixed(1)}`);
        return new Response([{ phase: 't,dwt_ticks,residual_ns', timing: 't,off_min,off_max,off_mean,jit,ppm,temp' }[q.series] || 't', ...rows, ''].join('\n'));
    };
    return { asked, answer };
}
/// The app, connected at the second T0 to a clock that `rec` has recorded.
async function connected(t, rec, health = {}) {
    setTime(T0 * 1000); t.after(() => setTime(null));
    const app = await startApp({ left: true, health: { history: { from: '2026-01-01', days: 2 }, ...health } });
    app.bridge.routes['/history'] = rec.answer;
    await app.connectRealDevice(); await tick(20);
    return app;
}
const settle = async (app) => { app.onTick(); for (let i = 0; i < 5; i++) await tick(10); app.onTickStats(); };
/// `n` seconds of the clock from `t`. Returns the next second.
function play(app, t, n) {
    for (let i = 0; i < n; i++, t++) {
        setTime(t * 1000 + 20);
        for (const l of second(t, { ns: ns(t), sincecal: t % 64, temp: 24, calerr: 38 })) app.bridge.line(l);
        app.frame(1000); app.onTick(); app.onTickStats();
    }
    return t;
}

test('an empty column of the recorder is null, and so is a value that pccd did not have', async () => {
    fakeBridge({ routes: { '/history': (u) => new Response(u.searchParams.get('series') === 'phase' ? 't,dwt_ticks,residual_ns\n90301,,-887.5\n90302,0,112.5\n'
        : 't,off_min,off_max,off_mean,jit,ppm,temp\n90330,-1.0,1.0,0.0,5.0,0.000,0.0\n90394,-1.0,1.0,0.0,5.0,0.000,24.0\n90458,-1.0,1.0,0.0,5.0,18.407,0.0\n') } });
    assert.deepEqual(await BridgeClock.fetchHistory({ series: 'phase' }), [{ t: 90301, dwt_ticks: null, residual_ns: -887.5 }, { t: 90302, dwt_ticks: 0, residual_ns: 112.5 }]);
    assert.deepEqual((await BridgeClock.fetchHistory({ series: 'timing' })).map((r) => [r.ppm, r.temp]), [[null, null], [null, 24], [18.407, 0]],
        'pccd writes 0 and 0 before the first $PMTXTS, and 0 ppm until the clock has calibrated');
});

test('recorded pulses go before the live ones and into their gaps, never beside them', () => {
    const P = noPulses();
    P.list = [100, 101, 102, 140, 141].map((t) => ({ t, us: -3 })); P.lastEdge = 141; P.phaseRef = -3;
    addRecorded(P, { phase: [...phases(90, 95, () => -3100), ...phases(98, 145, () => -3100)], timing: [] });
    assert.deepEqual(P.list.map((p) => p.t), [90, 91, 92, 93, 94, ...Array.from({ length: 47 }, (_, i) => 98 + i)], 'each second once, and 95 to 97 stay empty');
    assert.deepEqual(P.list.filter((p) => p.us === -3).map((p) => p.t), [100, 101, 102, 140, 141], 'the live ones are as they were');
    assert.equal(P.list[0].us, -3.1);
    assert.equal(P.lastEdge, 144);
});

test('there is no step of a millisecond where the recorded pulses meet the live ones', () => {
    const P = noPulses();
    P.list = [{ t: 100, us: 499.99 }, { t: 101, us: 499.98 }]; P.lastEdge = 101; P.phaseRef = 499.98;
    addRecorded(P, { phase: phases(90, 100, () => -500000), timing: [] });          // the same moment, named from the next second
    assert.ok(P.list.every((p) => p.us > 499 && p.us < 501), JSON.stringify(P.list));
    const Q = noPulses();
    addRecorded(Q, { phase: phases(90, 100, () => -500010), timing: [] });
    assert.equal(Q.phaseRef, -500.01, 'the next live pulse is compared with the last recorded one');
});

test('recorded drift and temperature are the values that live lines give', () => {
    const P = noPulses(), row = (t, ppm, temp) => ({ t, ppm, temp });
    addRecorded(P, { phase: [], timing: [row(1000, null, null), row(1064, null, 23), row(1128, 18.4, 24), row(1192, 18.9, 25)] });
    assert.deepEqual(P.samples, [{ t: 1128, temp: 24, ppm: 18.4 }, { t: 1192, temp: 25, ppm: 18.9 }]);
    assert.deepEqual(P.tempHist, [{ t: 1064, temp: 23, step: 64 }, { t: 1128, temp: 24, step: 64 }, { t: 1192, temp: 25, step: 64 }], 'each knows how far the next one is: the chart shows a gap as a gap');
    assert.deepEqual([P.ppm, P.temp, P.lastEdge], [18.9, 25, 1192], 'the last ones are the present ones until the clock sends its own');
    P.samples.push({ t: 1300, temp: 26, ppm: 19 }); P.ppm = 19;
    addRecorded(P, { phase: [], timing: [row(1192, 18.9, 25), row(1256, 18.9, 25), row(1320, 19, 26)] });
    assert.deepEqual(P.samples.map((s) => s.t), [1128, 1192, 1300], 'a calibration that is there already is not added again');
    assert.equal(P.ppm, 19);
});

test('TIMING has its numbers as soon as the clock is connected', async (t) => {
    const rec = recorder(), app = await connected(t, rec);
    await settle(app);
    const P = app.session.S.pps, v = app.rv();
    assert.deepEqual(rec.asked, ['phase', 'timing']);
    assert.equal(P.list.length, 1800);
    assert.ok(P.samples.length > 1300, 'a day of drift against temperature');
    assert.deepEqual([v.tJitter + v.tJitterU, v.tDrift, v.tTemp, v.tHoldSub], ['35ns', '18.4', '24', 'GPS DISCIPLINED']);
    assert.deepEqual([v.fitStatus, v.tcRows.find((r) => r.k.startsWith('Curve')).fit], ['NEEDS 30 SAMPLES OVER 8 °C', '—']);
    const next = play(app, T0 + 1, 5);
    assert.deepEqual(P.list.slice(-7).map((p) => p.t), Array.from({ length: 7 }, (_, i) => next - 7 + i), 'the live pulses follow, one each second');
    assert.deepEqual(rec.asked, ['phase', 'timing'], 'asked once for a connection');
});

test('the pulses that came during REVIEW are filled in when it ends', async (t) => {
    const app = await connected(t, recorder());
    await settle(app);
    let next = play(app, T0 + 1, 5);
    app._review = { playT: T0 - 600, source: 'pccd' }; app._replay = { seek() {}, kind: 'pccd' };      // REVIEW has the store, whatever it shows
    app.enterReview();
    next = play(app, next, 60);
    app.exitReview();
    next = play(app, next, 3); await settle(app);
    assert.deepEqual(app.session.S.pps.list.slice(-70).map((p) => p.t), Array.from({ length: 70 }, (_, i) => next - 70 + i));
});

test('a clock that lost its GPS before the page was opened: HOLDOVER counts from its last pulse', async (t) => {
    const app = await connected(t, recorder({ pulse: (s) => s < T0 - 1200 }));
    await settle(app);
    assert.deepEqual(readout(app, 'Holdover'), ['20min', 'RUNS FREE', 'stale']);
});

test('nothing is taken from a recorder whose computer has the wrong time, or from a pccd without these rows', async (t) => {
    const wrong = recorder(), app = await connected(t, wrong, { far_offset_s: 2.1 });
    await settle(app);
    assert.deepEqual([wrong.asked, app.session.S.pps.list.length], [[], 0]);
    const old = await connected(t, { asked: [], answer: () => new Response('t,off_min,off_max,off_mean,jit,ppm,temp\n' + T0 + ',0,0,0,0,18.4,24\n') });
    await settle(old);
    assert.equal(old.session.S.pps.list.length, 0);
});

test('the archive has no zero where the recorder has no value', () => {
    const c = fakeCanvas(600, 200), rows = [null, null, 18.4, 18.6].map((ppm, i) => ({ t: T0 + i * 60, ppm, temp: i ? 24 + i : null }));
    drawArchiveAux(c, {}, rows);
    const marks = c.calls.filter((x) => x[0] === 'fillText').map((x) => String(x[1])).filter((s) => s.includes('.'));
    assert.deepEqual(marks, ['18.39', '18.61', '25.0°', '27.0°'], 'both scales run over the values that are there');
});
