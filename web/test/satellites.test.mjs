// The satellites as the receiver reports them: when the list changes, which ones are in the position, and what a
// room shows for a value that the receiver left empty. The sky is made up; the place is Greenwich.
process.env.TZ = 'UTC';
import test from 'node:test';
import assert from 'node:assert/strict';
import { fakeCanvas, frame, gsa, gsv, newSession } from './fakes.mjs';
import { run, second, startApp } from './app.mjs';
import { createRealDevice } from '../js/realdev.js';
import { drawCn0Elev, drawSky } from '../js/charts.js';

globalThis.window ??= {};
const T0 = 1798027200, DB = { GP: 30, GL: 22, GA: 26, GB: 18 };
const SYSTEMS = { GP: [10, 1], GL: [6, 65], GA: [7, 1], GB: [6, 21] };       // 29 satellites: how many, and the first number
const PREFIX = { GP: 'G', GL: 'R', GA: 'E', GB: 'C' };
/// One report: every system's satellites with a signal, then those without one. `louder` is added to each C/N0, `edit`
/// changes a satellite ([number, elevation, azimuth, C/N0]) or takes it out (null).
function report({ louder = 0, systems = Object.keys(SYSTEMS), edit = (id, s) => s } = {}) {
    const out = [];
    for (const tk of systems) {
        const [n, first] = SYSTEMS[tk];
        const sats = Array.from({ length: n }, (_, i) => edit(PREFIX[tk] + String(first + i).padStart(2, '0'), [first + i, 12 + 8 * i, (i * 47) % 360, i % 3 === 2 ? null : DB[tk] + i + louder])).filter(Boolean);
        out.push(...gsv(tk, sats.filter((s) => s[3] != null), 1), ...gsv(tk, sats.filter((s) => s[3] == null), 0));
    }
    return [...out, ...gsv('GQ', [], 0), LAST];
}
const LAST = frame('GNGLL,5128.6740,N,00000.0900,W,120000.00,A,A');            // what follows a report
const USED = [gsa(1, [1, 2, 4, 5, 7, 8]), gsa(3, [1, 2, 4, 5, 7]), frame('PMBRIT,400,666,A,63,256'), gsa(4, [21, 22, 24]), gsa(5, []), LAST];

/// The app's reader on a time of its own: each line comes 50 ms after the one before.
async function receiver() {
    const session = await newSession(), rd = createRealDevice(session, { replay: true });
    rd.replayBegin(T0 * 1000);
    const r = { S: session.S, rd, at: T0 * 1000, by: (id) => r.S.sats.find((s) => s.key === id),
        feed(lines) { for (const l of [lines].flat()) { r.at += 50; rd.replayLine(r.at, l); } return r; },
        wait(s) { r.at += s * 1000; return r; } };
    return r;
}

test('the list changes once for each report, when the report is over', async () => {
    const r = await receiver(), seen = [];
    r.feed(report());
    assert.equal(r.S.sats.length, 29);
    for (const line of report({ louder: 5 })) {
        r.feed(line);
        const louder = new Set(r.S.sats.filter((s) => s.cn0 != null).map((s) => s.cn0 - DB[s.talker] - (s.prn - SYSTEMS[s.talker][1])));
        assert.equal(r.S.sats.length, 29, 'a part of the sky was shown');
        assert.equal(louder.size, 1, 'two reports were mixed');
        seen.push([...louder][0]);
    }
    assert.deepEqual([seen[0], seen.at(-2), seen.at(-1)], [0, 0, 5]);
});

test('a satellite without a signal has none, and one without a direction has none', async () => {
    const r = await receiver();
    r.feed(report({ edit: (id, s) => (id === 'G02' ? [2, null, null, 33] : s) }));
    assert.equal(r.by('G03').cn0, null);
    assert.deepEqual([r.by('G03').el, r.by('G03').visible], [28, true]);
    const { az, el, cn0, visible } = r.by('G02');
    assert.deepEqual({ az, el, cn0, visible }, { az: null, el: null, cn0: 33, visible: true });
});

test('a satellite that loses its signal stays in the list', async () => {
    const r = await receiver();
    r.feed(report());
    assert.equal(r.by('G01').cn0, 30);
    for (const line of report({ edit: (id, s) => (id === 'G01' ? [1, 12, 0, null] : s) })) { r.feed(line); assert.ok(r.by('G01'), 'it was gone for a moment'); }
    assert.equal(r.by('G01').cn0, null);
});

test('a report with a sentence missing or damaged leaves that system as it was', async () => {
    const r = await receiver();
    r.feed(report());
    const next = report({ louder: 5 }), second = next.findIndex((l) => l.startsWith('$GPGSV,2,2,'));
    r.feed(next.filter((_, i) => i !== second));
    assert.deepEqual([r.by('G01').cn0, r.by('R65').cn0], [30, 27]);
    const damaged = report({ louder: 9 }); damaged[second] = damaged[second].replace('$GPGSV,2,2,', '$GPGSV,2,2,1');
    r.feed(damaged);
    assert.deepEqual([r.by('G01').cn0, r.by('R65').cn0], [30, 31]);
    assert.deepEqual(r.S.nmeaLog.filter((l) => l.err).map((l) => l.text), [damaged[second]], 'the monitor marks the damaged line');
});

test('a system that goes silent leaves after 15 s', async () => {
    const r = await receiver();
    r.feed(report());
    const others = () => report({ systems: ['GP', 'GA', 'GB'] });
    r.wait(5).feed(others()).wait(5).feed(others());
    assert.equal(r.S.sats.length, 29, 'the receiver lists its satellites every 5 s');
    r.wait(5).feed(others());
    assert.equal(r.S.sats.length, 23);
    r.wait(16).feed(USED);                       // no list at all any more
    assert.equal(r.S.sats.length, 0);
});

test('the used satellites are those in GSA, of every system', async () => {
    const r = await receiver();
    r.feed(report()).feed(second(T0, { sats: 12 })).feed(USED);           // GGA has room for 12
    assert.equal(r.S.fix.sats, 14);
    assert.equal(r.S.sats.filter((s) => s.used).length, 14);
    assert.deepEqual(['G01', 'E01', 'G10', 'R65'].map((id) => r.by(id).used), [true, true, false, false]);
    r.wait(1).feed(second(T0 + 1, { sats: 12 }));
    assert.equal(r.S.fix.sats, 14, 'the next second does not go back to 12');
});

test('GSA without a system number: the talker names it, or the satellite number does', async () => {
    const r = await receiver();
    r.feed(report()).feed([gsa(null, [1, 4], { talker: 'GP' }), gsa(null, [65], { talker: 'GL' }), LAST]);
    assert.deepEqual(r.S.sats.filter((s) => s.used).map((s) => s.key), ['G01', 'G04', 'R65']);
    r.feed([gsa(null, [2, 66]), LAST]);
    assert.deepEqual(r.S.sats.filter((s) => s.used).map((s) => s.key), ['G02', 'R66']);
});

test('without GSA nobody knows which are used, and the number is GGA\'s', async () => {
    const r = await receiver();
    r.feed(report()).feed(second(T0, { sats: 9 }));
    assert.deepEqual([r.S.fix.sats, r.S.fix.type, r.by('G01').used], [9, null, null]);
    r.feed(USED).wait(20).feed(report()).feed(second(T0 + 20, { sats: 9 }));
    assert.deepEqual([r.S.fix.sats, r.S.fix.type, r.by('G01').used], [9, null, null], 'an old answer does not stay');
});

test('a fix is 2D or 3D as the receiver says', async () => {
    const r = await receiver();
    r.feed(second(T0)).feed(USED);
    assert.equal(r.S.fix.type, 3);
    r.feed([gsa(1, [1, 2, 4], { mode: 2 }), LAST]);
    assert.deepEqual([r.S.fix.type, r.S.fix.sats], [2, 9]);
    r.feed([...second(T0 + 1, { fix: false }), gsa(1, [], { mode: 1 }), LAST]);
    assert.deepEqual([r.S.fix.valid, r.S.fix.type, r.S.fix.sats], [false, 0, 0]);
});

test('the C/N0 history holds one point for each reading, and none where there was no signal', async () => {
    const r = await receiver();
    r.feed(report());
    for (let i = 0; i < 9; i++) r.wait(1).feed(USED);                       // nine seconds without a new list
    r.feed(report({ louder: 2 }));
    assert.deepEqual(r.S.cn0Hist.get('G01').map((p) => p.v), [30, 32]);
    assert.equal(r.S.cn0Hist.get('G03'), undefined);
    assert.equal(r.S.trails.get('G03')[0].cn0, null, 'its way over the sky is known all the same');
});

test('a pass counts once, although the satellite flickers at the horizon', async () => {
    const r = await receiver(), only = (el, snr) => [...gsv('GP', el == null ? [] : [[7, el, 40, snr]]), LAST];
    r.feed(only(1, null));
    assert.equal(r.S.passes, 0, 'known, and not received yet');
    for (const el of [1, 0, 1, null, 2, 1, null, 3]) r.wait(60).feed(only(el, 20));
    assert.deepEqual([r.S.passes, r.S.obsCount, r.S.peakEl], [1, 5, 3]);
    r.wait(3600).feed(only(2, 20));
    assert.equal(r.S.passes, 2);
});

test('QZSS is in the list under its own letter', async () => {
    const r = await receiver();
    r.feed(second(T0)).feed([...gsv('GQ', [[3, 60, 170, 38]]), gsa(5, [3]), LAST]);
    assert.deepEqual([r.by('J03').used, r.by('J03').cn0, Math.round(r.by('J03').geo.lat)], [true, 38, 26]);     // 36 000 km up, 60° high in the south: over 26° N (a GPS satellite there: 29° N)
});

test('the precision values are those of a fix: none without one, and none from before when it comes back', async () => {
    const r = await receiver();
    const next = (fix) => r.feed([...second(Math.floor(r.at / 1000), { fix }), fix ? gsa(1, [1, 2, 4, 5]) : gsa(1, [], { mode: 1, pdop: 99.99, hdop: 99.99, vdop: 99.99 })]).wait(1);
    next(true); next(true); next(false);
    assert.deepEqual([r.S.fix.hdop, r.S.fix.pdop, r.S.fix.vdop], [null, null, null]);
    next(false); next(true); next(true);
    assert.deepEqual(r.S.dopHist.map((p) => [p.h, p.p, p.v]), [[0.9, null, null], [0.9, 1.5, 1.2], [null, null, null], [null, null, null], [0.9, null, null], [0.9, 1.5, 1.2]]);
});

test('REVIEW gives back the sky of now, complete', async () => {
    const session = await newSession(), rd = createRealDevice(session), feed = (lines) => lines.forEach((l) => rd.ingestLine(l));
    rd.beginIngest(); session.S.real = session.S.connected = true;
    feed(report());
    rd.setHold(true); feed(report({ louder: 7 })); feed(USED);
    assert.equal(session.S.sats.find((s) => s.key === 'G01').cn0, 30, 'REVIEW has the session');
    rd.setHold(false);
    assert.deepEqual([session.S.sats.length, session.S.sats.find((s) => s.key === 'G01').cn0, session.S.sats.find((s) => s.key === 'G01').used], [29, 37, true]);
});

// ---- what the rooms show ----
test('the plots leave out what was not measured', () => {
    const sat = (key, el, cn0, used) => ({ key, constId: 'G', tok: 'gps', az: el == null ? null : 90, el, cn0, used, visible: true });
    const data = { sats: [sat('G01', 45, 40, true), sat('G02', null, 33, false), sat('G03', 20, null, false), sat('G04', 60, 8, null)], trails: new Map(), now: T0 };
    const sky = fakeCanvas(), drawn = (c, name) => c.calls.filter((a) => a[0] === name);
    drawSky(sky, {}, data, { labels: true, heatmap: true, trails: true });
    assert.deepEqual(drawn(sky, 'fillText').map((a) => a[1]).filter((t) => /^G\d/.test(t)).sort(), ['G01', 'G03', 'G04']);
    assert.equal(drawn(sky, 'strokeRect').length, 1, 'only the satellite that is known to be unused is hollow');
    const cn0 = fakeCanvas();
    drawCn0Elev(cn0, {}, data.sats, false);
    const points = drawn(cn0, 'fillRect').filter((a) => a[3] === 4), [, , , w, hgt] = drawn(cn0, 'strokeRect')[0] || [0, 0, 0, 400, 400];
    assert.equal(points.length, 2);
    for (const [, , y] of points) assert.ok(y > 0 && y < hgt, 'a weak signal is inside the frame');
});

test('SIGNAL lists every satellite, and a dash where there is no signal', async () => {
    const app = await startApp();
    let t = run(app, 1);
    for (const l of [...report(), ...USED]) app.bridge.line(l);
    const rows = app.rv().barRows;
    assert.equal(rows.length, 29);
    assert.deepEqual([rows[0].k, rows[0].val, rows[0].hollow], ['G10', '39', true]);
    assert.deepEqual([rows.at(-1).val, rows.at(-1).cn0], ['—', 0]);
    assert.deepEqual([app.rv().fixTypeLabel, app.rv().cSats, app.rv().fFix, app.rv().fSatsUV], ['3D', '14 / 29', '3D FIX', '14 / 29']);
    for (const l of [...second(t), gsa(1, [1, 2, 4], { mode: 2 }), LAST]) app.bridge.line(l);
    assert.deepEqual([app.rv().fixTypeLabel, app.rv().fFix, app.rv().cFix], ['2D', '2D FIX', '2D · HDOP 0.90']);
});

test('a fix without a height or a precision shows dashes', async () => {
    const app = await startApp(), hms = new Date().toISOString().slice(11, 19).replace(/:/g, '');
    app.bridge.line(frame(`GNGGA,${hms}.00,5128.6740,N,00000.0900,W,1,04,,,M,,M,,`));
    const v = app.rv();
    assert.deepEqual([v.fixRows[2].v, v.fHdop, v.fFix, v.cFix], ['—', '—', 'FIX', 'FIX']);
});
