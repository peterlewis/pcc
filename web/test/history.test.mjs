// The app's own points and pccd's recording are one history: each second of it counts once, wherever it comes from.
import test from 'node:test';
import assert from 'node:assert/strict';
import { run, second, setTime, startApp } from './app.mjs';
import { fakeCanvas, frame, gsa, gsv, tick } from './fakes.mjs';
import { DEFAULT_CONFIG } from '../js/default-config.js';
import { filled } from '../js/readings.js';
import { drawArchiveSky, drawContinuity, drawGlobe, drawMap } from '../js/charts.js';

process.env.TZ = 'UTC';
const NOW = Date.UTC(2026, 11, 20, 12) / 1000, HOUR = 3600, LAT = 51.4779, LON = -0.0015;
const until = async (ok) => { for (let i = 0; i < 300 && !ok(); i++) await tick(10); assert.ok(ok(), String(ok)); };
const every = (step, from, to, of) => { const out = []; for (let t = Math.ceil(from / step) * step; t <= to; t += step) out.push(of(t)); return out; };
const longestGap = (list) => list.slice(1).reduce((most, p, i) => Math.max(most, p.t - list[i].t), 0);

/// What pccd answers: a fix every 10 s at `north(t)` metres from the usual place, and one satellite each minute.
const recorder = (north = () => 0) => (u) => {
    const q = Object.fromEntries(u.searchParams), from = +q.from, to = +q.to;
    const [head, rows] = {
        pos: ['t,lat,lon,alt,hdop,pdop,vdop,fix,used', () => every(Math.max(10, (to - from) / q.points), from, to, (t) => [Math.round(t), (LAT + north(t) / 111320).toFixed(7), LON, 46, 0.9, 1.5, 1.2, 3, 9])],
        sats: ['t,sats', () => every(60, from, to, (t) => [t, 'GP05:' + (100 + Math.floor((t - NOW) / 600)) + ':45:41'])],
        sky: ['t,fix,used,hdop,nsats,cn0_mean,cn0_max', () => every(60, from, to, (t) => [t, 1, 9, 0.9, 1, 41, 41])],
    }[q.series] || ['t', () => []];
    return new Response([head, ...rows().map((r) => r.join(',')), ''].join('\n'));
};
async function connected(t, { local = {}, north } = {}) {
    setTime(NOW * 1000); t.after(() => setTime(null));
    const app = await startApp({ files: { 'config.txt': DEFAULT_CONFIG }, local, health: { history: { from: '2026-12-01', days: 19, retain: 365 } } });
    app.bridge.routes['/history'] = recorder(north);
    await until(() => app.appMode() === 'connected' && app.cfgEd.from === 'clock');
    return app;
}

test('recorded points go into the gaps of the live ones, and not beside them', () => {
    const own = [100, 101, 102, 200, 201].map((t) => ({ t, own: true }));
    const rows = every(10, 80, 220, (t) => ({ t, step: 10 }));
    assert.deepEqual(filled(own, rows).map((p) => p.t), [80, 90, 100, 101, 102, 110, 120, 130, 140, 150, 160, 170, 180, 190, 200, 201, 210, 220]);
    assert.ok(filled(own, rows).filter((p) => p.t === 100 || p.t === 200).every((p) => p.own));
    assert.deepEqual(filled([], rows), rows);
    assert.deepEqual(filled(own, []), own);
    assert.deepEqual(filled([{ t: 100 }, { t: 104 }], [{ t: 96, step: 10 }, { t: 95, step: 10 }].reverse()).map((p) => p.t), [95, 100, 104], 'a row stands for the time around it');
});

test('a gap that is shorter than the steps of the recording is filled too', () => {
    // The page was loaded again: its own points stop for eight seconds, or for most of a minute.
    const own = (from, to, step) => every(step, from, to, (t) => ({ t, type: 3, sats: 22, own: true }));
    const added = (a, b, step) => filled([...own(1000, a, step), ...own(b, 1400, step)], every(60 * step / 5, 900, 1500, (t) => ({ t, type: 3, sats: 22, step: 60 * step / 5 }))).filter((p) => !p.own && p.t > 1000 && p.t < 1400).map((p) => p.t);
    assert.deepEqual(added(1196, 1204, 1), [1200]);
    assert.deepEqual(added(1180, 1230, 5), [1200]);
    assert.deepEqual(added(1200, 1201, 1), [], 'no point twice');
    assert.deepEqual(added(1200, 1212, 1), [], 'nor beside the ends of a gap');
    // One bar for the fix, and one line for the satellites.
    globalThis.window ??= { devicePixelRatio: 1 };
    const TOK = new Proxy({}, { get: (_, name) => String(name) });
    const parts = (hist) => { const c = fakeCanvas(300, 150); drawContinuity(c, TOK, hist, 600, 1500, null); return [c.calls.filter((a) => a[0] === 'fillRect' && a.ink.fill === 'lock').length, c.calls.filter((a) => a[0] === 'moveTo' && a.ink.stroke === 'txt').length]; };
    const again = [...own(1000, 1196, 1), ...own(1204, 1400, 1)];
    assert.deepEqual(parts(again), [2, 2], 'nobody knows what was in between');
    assert.deepEqual(parts(filled(again, every(10, 1000, 1400, (t) => ({ t, type: 3, sats: 22, step: 10 })))), [1, 1]);
});

test('a second has the satellites, the kind of fix and the precision that came with it', async (t) => {
    const app = await connected(t), { S } = app.session;
    setTime(NOW * 1000 + 200);
    // The first seconds after connecting: the receiver names the satellites of a second after its GGA, which has room for 12.
    for (const [i, n] of [5, 6].entries()) {
        const names = every(1, 1, n, (p) => p), report = [...second(NOW + i, { lat: LAT, lon: LON, sats: 12 }), ...[1, 2, 3, 4].map((system) => gsa(system, names, { pdop: 1.4 + i, vdop: 1.1 + i, hdop: 0.8 + i }))];
        setTime((NOW + i) * 1000 + 200);
        for (const l of [...report, frame('GNGLL,,,,,,A,A')]) app.bridge.line(l);
        assert.deepEqual([S.fixHist.at(-1), S.dopHist.at(-1)], [{ t: NOW + i, type: 3, sats: 4 * n }, { t: NOW + i, h: 0.8 + i, p: 1.4 + i, v: 1.1 + i }]);
    }
});

test('the sky that the page kept does not hide what pccd recorded since', async (t) => {
    // The page was open until three hours ago.
    const end = NOW - 3 * HOUR, open = every(1, end - 600, end, (s) => s), at = (s) => ({ t: s, lat: LAT, lon: LON });
    const kept = {
        v: 2, clock: 'PCC BRIDGE · /dev/cu.usbmodem1', savedAt: end * 1000, obs: { lat: LAT, lon: LON },
        trails: [['G05', [{ az: 80, el: 45, t: end - 30 }, { az: 80, el: 45, t: end }]]], gtrails: [['G05', [at(end - 30), at(end)]]],
        cn0: [['G05', open.slice(-120).map((s) => ({ t: s, v: 40 }))]], posHist: open.map((s) => ({ ...at(s), e: 0, n: 0, alt: 46 })),
        dopHist: open.map((s) => ({ t: s, h: 0.9, p: 1.5, v: 1.2 })), fixHist: open.map((s) => ({ t: s, type: 3, sats: 9 })),
    };
    const app = await connected(t, { local: { 'pccweb.skyHist.real': JSON.stringify(kept) } });
    assert.equal(app.session.S.posHist.length, 601, 'the page has it back');
    run(app, 5, { from: NOW, lat: LAT, lon: LON });
    app.setPosWindow(6 * HOUR);
    await until(() => { app.onTickStats(); app.archTrails(6 * HOUR); return [app._archHist, app._archTrail].every((x) => x && x.win === 6 * HOUR); });
    const h = app.histSeries(), tracks = app.archTrails(6 * HOUR);
    for (const [name, list, most] of [['position', h.posHist, 20], ['DOP', h.dopHist, 20], ['fix', h.fixHist, 20], ['C/N0', h.cn0Hist.get('G05'), 90], ['track', tracks.trails.get('G05'), 90], ['ground track', tracks.gtrails.get('G05'), 90]]) {
        assert.ok(longestGap(list) <= most, `${name}: a gap of ${longestGap(list)} s`);
        assert.ok(NOW - list[0].t > 5.9 * HOUR && NOW - list.at(-1).t <= 90, name);
        assert.ok(list.every((p, i) => !i || p.t > list[i - 1].t), `${name}: in the order of time, and each second once`);
    }
});

test('the sky that the page kept is of one clock: another clock does not get it', async (t) => {
    const end = NOW - HOUR, open = every(1, end - 60, end, (s) => s), at = (s) => ({ t: s, lat: LAT, lon: LON });
    const kept = (clock) => JSON.stringify({
        v: 2, ...clock, savedAt: end * 1000, obs: { lat: LAT, lon: LON },
        trails: [['G05', [{ az: 80, el: 45, t: end - 30 }, { az: 80, el: 45, t: end }]]], gtrails: [['G05', [at(end - 30), at(end)]]],
        cn0: [['G05', open.map((s) => ({ t: s, v: 40 }))]], posHist: open.map((s) => ({ ...at(s), e: 0, n: 0, alt: 46 })),
        dopHist: open.map((s) => ({ t: s, h: 0.9, p: 1.5, v: 1.2 })), fixHist: open.map((s) => ({ t: s, type: 3, sats: 9 })),
    });
    const held = (S) => [S.posHist.length, S.dopHist.length, S.fixHist.length, S.trails.size, S.gtrails.size, S.cn0Hist.size];
    // The pretend pccd has the clock on /dev/cu.usbmodem1.
    for (const [clock, what] of [[{ clock: 'PCC BRIDGE · /dev/cu.usbmodem7' }, 'of a clock on another port'], [{ clock: 'USB 0483:5741' }, 'of a clock on Web Serial'], [{}, 'without a mark']]) {
        const app = await connected(t, { local: { 'pccweb.skyHist.real': kept(clock) } });
        assert.deepEqual(held(app.session.S), [0, 0, 0, 0, 0, 0], what);
    }
    const app = await connected(t, { local: { 'pccweb.skyHist.real': kept({ clock: 'PCC BRIDGE · /dev/cu.usbmodem1' }) } });
    assert.deepEqual(held(app.session.S), [61, 61, 61, 1, 1, 1], 'its own');
    run(app, 3, { from: NOW, lat: LAT, lon: LON });
    app.saveSkyHistory();
    assert.equal(JSON.parse(localStorage.getItem(app.SKY_HIST)).clock, 'PCC BRIDGE · /dev/cu.usbmodem1', 'what it keeps says which clock it is of');
});

test('each part of the window counts as long as it lasted, whether or not the page was open', async (t) => {
    // For 23 hours the fix is 5 m to the north and 5 m to the south in turn. In the last one, with the page open, it stays in the north.
    const north = (s) => (s < NOW && Math.floor(s / 600) % 2 ? -5 : 5);
    const app = await connected(t, { north });
    app.setPosWindow(24 * HOUR);
    let at = NOW;
    for (; at < NOW + HOUR; at++) { setTime(at * 1000 + 20); for (const l of second(at, { lat: LAT + 5 / 111320, lon: LON })) app.bridge.line(l); }
    app._archHist = null; app.onTickStats();
    await until(() => app._archHist);
    app.onTickStats();
    const { me, mn, cep, sigN } = app._pos, of = app.histSeries().posHist;
    assert.ok(of.filter((p) => p.t >= NOW).length > 3500 && of.filter((p) => p.t < NOW).length > 3500, 'half of the points are of one hour');
    const mean = 5 / 24;                                  // 23 hours around 0 and one at +5 m
    assert.ok(Math.abs(mn - mean) < 0.1, `the middle: ${mn}`);
    assert.ok(Math.abs(me) < 0.1);
    assert.ok(Math.abs(sigN - 5) < 0.05, `the spread: ${sigN}`);
    assert.ok(Math.abs(cep - (5 - mean)) < 0.2, `half of the time within ${cep}`);
});

test('the recording says "no fix" for minutes without a position, and never beside one', async (t) => {
    const app = await connected(t), hole = [NOW - 3 * HOUR, NOW - 2 * HOUR], full = recorder(), out = (at) => at >= hole[0] && at < hole[1];
    // Each minute's row has the state at its end: one inside the good hours says no fix as well.
    app.bridge.routes['/history'] = async (u) => {
        const series = u.searchParams.get('series'), [head, ...rows] = (await full(u).text()).trim().split('\n');
        return new Response([head, ...rows.filter((r) => series !== 'pos' || !out(+r.split(',')[0])).map((r) => { const f = r.split(','), at = +f[0]; if (series === 'sky' && (out(at) || at % 1800 < 60)) f[1] = 0; return f.join(','); }), ''].join('\n'));
    };
    app.setPosWindow(6 * HOUR);
    await until(() => { app.onTickStats(); return app._archHist && app._archHist.win === 6 * HOUR; });
    const { fixHist } = app._archHist, none = fixHist.filter((p) => p.type === 0).map((p) => p.t);
    assert.ok(none.length >= 57 && none.length <= 60, none.length + ' minutes without a fix');
    assert.ok(none.every(out), 'only there');
    assert.ok(fixHist.every((p, i) => !i || p.t >= fixHist[i - 1].t));
});

test('a clock without a fix: nothing is worked out for a place that nobody knows', async (t) => {
    const app = await connected(t);
    app.bridge.routes['/history'] = () => new Response('t\n');
    const sky = [...gsv('GP', [[5, 45, 100, 41], [7, 20, 200, 33], [13, 70, 300, 44], [30, 10, 30, 28]]), frame('GNGLL,,,,,,V,N')];
    const listed = (at) => { setTime(at * 1000 + 500); for (const l of sky) app.bridge.line(l); app.frame(1000); app.onTick(); };
    const next = run(app, 6, { from: NOW, fix: false });
    listed(next);
    const page = () => { const { skyBodies, skyRows } = app.rv(); return [...skyBodies.flatMap((b) => [b.el, b.az]), ...skyRows.map((r) => r.v)]; };
    let [phase, ...rest] = page().reverse();
    assert.deepEqual(rest, Array(6).fill('—'));
    assert.match(phase, /^[A-Z ]+, \d+ %$/, 'the moon\'s phase is the same everywhere');
    const { S } = app.session, seen = S.sats.filter((x) => x.visible);
    assert.equal(seen.length, 4);
    assert.ok(seen.every((x) => Number.isNaN(x.geo.lat)), 'nor where on earth its satellites stand');
    assert.equal(S.gtrails.size, 0);
    listed(run(app, 6, { from: next + 1, lat: LAT, lon: LON }));
    const [sun, , , , rise] = page();
    assert.match(sun, /^-?\d+\.\d°$/); assert.match(rise, /^\d\d:\d\d UTC$/);
    assert.ok(S.sats.filter((x) => x.visible).every((x) => Number.isFinite(x.geo.lat)));
});

test('the globe and the map are drawn without the clock\'s place', () => {
    const TOK = new Proxy({}, { get: () => '#888888' }), sun = { subLat: 10, subLon: 20 }, moon = { subLat: -10, subLon: 60, illum: 0.5 };
    const g = { rot: { lat: 0, lon: 0 }, land: null, sats: [], gtrails: new Map(), sun, moon, opts: { labels: true, graticule: true, trails: true, terminator: true }, dark: true };
    for (const draw of [drawGlobe, drawMap]) {
        const texts = (obs) => { const c = fakeCanvas(300, 300); draw(c, TOK, { ...g, obs }); return c.calls.filter(([op]) => op === 'fillText').map(([, text]) => text); };
        assert.ok(texts({ lat: 0, lon: 0 }).includes('OBSERVER'), draw.name);
        assert.ok(!texts(null).includes('OBSERVER'), draw.name);
    }
});

test('a minute without satellites is no minute with 0 dB-Hz', async () => {
    const app = await startApp({ clock: false, left: true });
    const minutes = [{ m: 0, cn0: 40, sats: 9 }, { m: 60, cn0: null, sats: null, ppmMin: 18, ppmMax: 18, tempMin: 24, tempMax: 24 }, { m: 120, cn0: null, sats: 4 }, { m: 180, cn0: 42, sats: 8 }];
    const { s } = app.archFromMinutes(minutes, 0, 240);
    assert.deepEqual(s.map((r) => [r.cn0_mean, r.used]), [[40, 9], [null, 4], [42, 8]]);
    drawArchiveSky(fakeCanvas(300, 150), new Proxy({}, { get: () => '#888888' }), s);
});
