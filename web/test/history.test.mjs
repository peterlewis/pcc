// The app's own points and pccd's recording are one history: each second of it counts once, wherever it comes from.
import test from 'node:test';
import assert from 'node:assert/strict';
import { run, second, setTime, startApp } from './app.mjs';
import { fakeCanvas, frame, gsv, tick } from './fakes.mjs';
import { DEFAULT_CONFIG } from '../js/default-config.js';
import { filled } from '../js/readings.js';
import { drawArchiveSky, drawGlobe, drawMap } from '../js/charts.js';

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

test('the sky that the page kept does not hide what pccd recorded since', async (t) => {
    // The page was open until three hours ago.
    const end = NOW - 3 * HOUR, open = every(1, end - 600, end, (s) => s), at = (s) => ({ t: s, lat: LAT, lon: LON });
    const kept = {
        v: 1, savedAt: end * 1000, obs: { lat: LAT, lon: LON },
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

test('a clock without a fix: nothing is worked out for a place that nobody knows', async (t) => {
    const app = await connected(t);
    app.bridge.routes['/history'] = () => new Response('t\n');
    const sky = [...gsv('GP', [[5, 45, 100, 41], [7, 20, 200, 33], [13, 70, 300, 44], [30, 10, 30, 28]]), frame('GNGLL,,,,,,V,N')];
    const listed = (at) => { setTime(at * 1000 + 500); for (const l of sky) app.bridge.line(l); app.frame(1000); app.onTick(); };
    const next = run(app, 6, { from: NOW, fix: false });
    listed(next);
    let v = app.rv();
    assert.deepEqual([v.cSunAlt, v.cSunAz, v.cMoonAlt, v.cMoonAz, v.cRise, v.cSet], Array(6).fill('—'));
    assert.match(v.cMoonPhase + v.cMoonIllum, /^[A-Z ]+\d+%$/, 'the moon\'s phase is the same everywhere');
    const { S } = app.session, seen = S.sats.filter((x) => x.visible);
    assert.equal(seen.length, 4);
    assert.ok(seen.every((x) => Number.isNaN(x.geo.lat)), 'nor where on earth its satellites stand');
    assert.equal(S.gtrails.size, 0);
    listed(run(app, 6, { from: next + 1, lat: LAT, lon: LON }));
    v = app.rv();
    assert.match(v.cSunAlt, /^-?\d+\.\d°$/); assert.match(v.cRise, /^\d\d:\d\d UTC$/);
    assert.ok(S.sats.filter((x) => x.visible).every((x) => Number.isFinite(x.geo.lat)));
});

test('the globe and the map are drawn without the clock\'s place', () => {
    const TOK = new Proxy({}, { get: () => '#888888' }), sun = { subLat: 10, subLon: 20 }, moon = { subLat: -10, subLon: 60, illum: 0.5 };
    const g = { rot: { lat: 0, lon: 0 }, land: null, sats: [], gtrails: new Map(), sun, moon, opts: { labels: true, graticule: true, trails: true, terminator: true }, dark: true };
    for (const draw of [drawGlobe, drawMap]) {
        const texts = (obs) => { const c = fakeCanvas(300, 300); draw(c, TOK, { ...g, obs }); return c.calls.filter(([op]) => op === 'fillText').map(([, text]) => text); };
        assert.ok(texts({ lat: 0, lon: 0 }).includes('OBS'), draw.name);
        assert.ok(!texts(null).includes('OBS'), draw.name);
    }
});

test('a minute without satellites is no minute with 0 dB-Hz', async () => {
    const app = await startApp({ clock: false, left: true });
    const minutes = [{ m: 0, cn0: 40, sats: 9 }, { m: 60, cn0: null, sats: null, ppmMin: 18, ppmMax: 18, tempMin: 24, tempMax: 24 }, { m: 120, cn0: null, sats: 4 }, { m: 180, cn0: 42, sats: 8 }];
    const { s } = app.archFromMinutes(minutes, 0, 240);
    assert.deepEqual(s.map((r) => [r.cn0_mean, r.used]), [[40, 9], [null, 4], [42, 8]]);
    drawArchiveSky(fakeCanvas(300, 150), new Proxy({}, { get: () => '#888888' }), s);
});
