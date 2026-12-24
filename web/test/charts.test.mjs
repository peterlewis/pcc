// The charts of SKY: they show what was measured. A gap stays a gap, a peak stays on the chart, and what nobody measured is
// not drawn. The places are Greenwich and well-known ones.
process.env.TZ = 'UTC';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { run, setTime, startApp } from './app.mjs';
import { fakeCanvas, tick } from './fakes.mjs';
import { drawArchiveOffset, drawContinuity, drawDop, drawCn0Elev, drawCn0Time, drawGlobe, drawMap, drawPosScatter, drawSky } from '../js/charts.js';
import { decimate } from '../js/decimate.js';
import { horizon } from '../js/horizon.js';
import { landFrom, onGlobe, onMap } from '../js/land.js';
import { drawReview, prepReview } from '../js/review.js';

const NOW = 1798027200;
const TOK = { inset: '#010101', line: '#222', lineSoft: '#191919', line2: '#333', txt: '#fff', txt2: '#aaa', txt3: '#777', led: '#e00', acq: '#fa0', lock: '#0c8', none: '#f63', gps: '#48f', glo: '#e44', gal: '#fb4', bds: '#4bf' };
const texts = (c) => c.calls.filter(([k]) => k === 'fillText').map(([, s]) => String(s));
function drawn(paint, w = 634, h = 240) {
    globalThis.window ??= {};
    const c = fakeCanvas(w, h); paint(c);
    for (const [k, ...a] of c.calls) for (const x of a.flat()) if (typeof x === 'number') assert.ok(Number.isFinite(x), k + ' got ' + a.join(', '));
    return c;
}
/// The lines of one colour, each from where the pen came down to where it was lifted.
function strokes(c, ink) {
    const out = []; let open = [];
    for (const call of c.calls) {
        const [k, x, y] = call;
        if (k === 'beginPath') open = [];
        else if (k === 'moveTo') open.push([[x, y]]);
        else if (k === 'lineTo') open.at(-1)?.push([x, y]);
        else if (k === 'stroke' && call.ink.stroke === ink) out.push(...open);
    }
    return out;
}
const every = (step, from, to, of) => Array.from({ length: Math.floor((to - from) / step) + 1 }, (_, i) => ({ t: from + i * step, ...of(i) }));

test('a line breaks where the values stop', () => {
    // Half an hour of a record with one value a minute, then live values every 5 s. Each has a gap.
    const rec = every(60, NOW - 3000, NOW - 1200, () => ({ v: 30, step: 60 })).filter((p) => p.t < NOW - 2400 || p.t > NOW - 2000);
    const live = every(5, NOW - 1190, NOW, () => ({ v: 40 })).filter((p) => p.t < NOW - 600 || p.t > NOW - 570);
    const lines = strokes(drawn((c) => drawCn0Time(c, TOK, [{ tok: 'gps', pts: [...rec, ...live] }], 3600, NOW, '')), TOK.gps);
    assert.equal(lines.length, 3, 'two gaps, and none where the live values begin');
    const x = (t) => 34 + (634 - 44) * (1 - (NOW - t) / 3600);
    assert.ok(lines.every((l) => Math.max(...l.slice(1).map((p, i) => p[0] - l[i][0])) <= x(180) - x(0) + 0.01));
    // One value alone between two gaps is still to be seen.
    const alone = strokes(drawn((c) => drawCn0Time(c, TOK, [{ tok: 'gps', pts: [{ t: NOW - 900, v: 30 }] }], 3600, NOW, '')), TOK.gps);
    assert.deepEqual(alone.map((l) => l.length), [2]);
});

test('DOP has room for its peaks, and none for values that are not there', () => {
    const calm = every(1, NOW - 899, NOW, () => ({ h: 0.9, p: 1.6, v: 1.3 })), bad = calm.map((p, i) => (i > 400 && i < 420 ? { ...p, h: 9, p: 12, v: 7 } : p));
    const at = (hist, v, k = TOK.lock) => strokes(drawn((c) => drawDop(c, TOK, hist, 900, NOW, '')), k);
    const top = (lines) => Math.min(...lines.flat().map((p) => p[1]));
    assert.ok(top(at(bad, 0, TOK.txt2)) > 9 && top(at(bad)) > top(at(bad, 0, TOK.txt2)), 'PDOP 12 is above HDOP 9 and below the top of the frame');
    assert.ok(!texts(drawn((c) => drawDop(c, TOK, calm, 900, NOW, ''))).includes('10'));
    assert.ok(texts(drawn((c) => drawDop(c, TOK, bad, 900, NOW, ''))).includes('10'));
    const holes = calm.map((p, i) => (i > 400 && i < 500 ? { t: p.t, h: null, p: null, v: null } : p));
    assert.equal(at(holes).length, 2);
    assert.deepEqual(texts(drawn((c) => drawDop(c, TOK, holes.slice(401, 500), 900, NOW, ''))), ['NO FIX IN THE LAST 15 MIN']);
});

const bars = (hist, span = 900, now = NOW) => drawn((c) => drawContinuity(c, TOK, hist, span, now, null, '')).calls.filter(([k, , , , h]) => k === 'fillRect' && h === 12);
test('FIX CONTINUITY is one bar while there is a fix, whatever the rate of the record', () => {
    const fix = (i) => ({ type: 3, sats: 12, step: 10 });
    const whole = bars(every(10, NOW - 890, NOW, fix));
    assert.equal(whole.length, 1);
    assert.ok(whole[0][3] > 580, 'over the frame');
    const hole = bars(every(10, NOW - 890, NOW, fix).filter((p) => p.t < NOW - 600 || p.t > NOW - 300));
    assert.equal(hole.length, 2, 'what is not recorded stays empty');
    const lost = bars(every(1, NOW - 890, NOW, (i) => ({ type: i > 300 && i < 400 ? 0 : 3, sats: i > 300 && i < 400 ? 0 : 12 })));
    assert.deepEqual(lost.map((b) => b.ink.fill), [TOK.lock, TOK.none, TOK.lock]);
    assert.deepEqual(texts(drawn((c) => drawContinuity(c, TOK, [], 7200, NOW, null, ''))), ['NOTHING RECORDED IN THE LAST 2 H']);
    // The mark of the first fix has its name inside the frame, wherever it is.
    for (const ago of [890, 450, 5]) {
        const c = drawn((x) => drawContinuity(x, TOK, every(1, NOW - 890, NOW, fix), 900, NOW, NOW - ago, '')), name = c.calls.find(([k, s]) => k === 'fillText' && s === 'FIRST FIX');
        const left = name[2] - (name.ink.align === 'right' ? 54 : 0);
        assert.ok(left >= 30 && left + 54 <= 634 - 10, `${ago} s ago: from ${left}`);
    }
    // More than 24 satellites: they fit too.
    const many = drawn((c) => drawContinuity(c, TOK, every(1, NOW - 800, NOW, () => ({ type: 3, sats: 37 })), 900, NOW, null, ''));
    assert.ok(Math.min(...strokes(many, TOK.txt).flat().map((p) => p[1])) > 28);
});

test('POSITION without fixes is a dash and a text', async () => {
    const c = drawn((c) => drawPosScatter(c, TOK, [], { n: 0, span: 900 }, NOW), 500, 500);
    assert.deepEqual(texts(c), ['NO FIX IN THE LAST 15 MIN']);
    const app = await startApp({ clock: false, left: true });
    const values = () => { app.onTickStats(); const v = app.rv(); return [v.pN, v.pCep, v.pDrms, ...v.posRows.map((r) => r.v)]; };
    assert.deepEqual(values(), ['', ...Array(7).fill('—')]);
});

test('POSITION needs some fixes before it says how good they are', async (t) => {
    t.after(() => setTime(null));
    const app = await startApp({ files: {} });
    for (let i = 0; i < 200 && app.appMode() !== 'connected'; i++) await tick(10);
    let at = Math.floor(Date.now() / 1000);
    const live = (n) => { for (let i = 0; i < n; i++) { setTime(at * 1000 + 300); at = run(app, 1, { from: at, lat: 51.4779 + (i % 3) * 1e-5 }); } app.onTickStats(); return app.rv(); };
    assert.deepEqual([live(3)].map((v) => [v.pCep, v.pN])[0], ['—', '3 FIXES']);
    const v = live(20);
    assert.match(v.pCep, /^\d\.\d\d$/); assert.notEqual(v.pCep, '0.00');
});

test('the numbers on POSITION are those of the window that is chosen', async (t) => {
    t.after(() => setTime(null)); setTime(NOW * 1000);
    const app = await startApp({ clock: false, left: true }), now = NOW;
    app.session.S.posHist = every(10, now - 3000, now, (i) => ({ e: i % 4, n: i % 3, lat: 51.4779, lon: -0.0015 }));
    let page; const values = app.renderVals; app.renderVals = function () { const v = values.call(this); page = v.pN; return v; };      // what the page got last
    for (const [seconds, fixes] of [[900, '91 FIXES'], [3600, '301 FIXES'], [900, '91 FIXES']]) {
        app.setPosWindow(seconds); await tick(20);
        assert.equal(page, fixes);
    }
});

test('the position chart has a few rings, however far the fixes are apart', () => {
    for (const drms of [0.4, 3, 18, 140]) {
        const c = drawn((c) => drawPosScatter(c, TOK, [{ t: NOW, e: 0, n: 0 }], { n: 50, span: 900, cep: drms / 2.4, drms, me: 0, mn: 0 }, NOW), 500, 500);
        const rings = texts(c).filter((s) => /^[\d.]+ m$/.test(s));
        assert.ok(rings.length >= 2 && rings.length <= 6, `${drms} m: ${rings.join(' ')}`);
    }
});

test('a track fades with its age, on each picture', () => {
    // Two satellites with the same track: one still in the sky, the other one set 80 minutes ago.
    const way = (end) => every(120, end - 600, end, (i) => ({ az: 40 + i, el: 40, lat: 40 + i / 9, lon: 5 + i / 9 })), tracks = new Map([['G01', way(NOW)], ['R02', way(NOW - 4800)]]);
    const opts = { trails: true, trailAge: 5400 }, view = { rot: { lon: 0, lat: 20 }, sats: [], now: NOW, sun: null, moon: null, obs: null, opts };
    const strength = (paint, key) => { const c = drawn(paint, 500, 500); return Math.max(...c.calls.filter((a) => a[0] === 'stroke' && a.ink.stroke === TOK[key]).map((a) => a.ink.alpha)); };
    for (const [name, paint] of [['sky', (c) => drawSky(c, TOK, { sats: [], trails: tracks, now: NOW }, opts)], ['globe', (c) => drawGlobe(c, TOK, { ...view, gtrails: tracks })], ['map', (c) => drawMap(c, TOK, { ...view, gtrails: tracks })]])
        assert.ok(strength(paint, 'gps') > 3 * strength(paint, 'glo'), name);
});

test('SIGNAL without satellites says so', () => {
    const none = [{ key: 'G05', el: 40, cn0: null, tok: 'gps' }];
    assert.deepEqual(texts(drawn((c) => drawCn0Elev(c, TOK, none, true))), ['NO SIGNAL']);
    assert.deepEqual(texts(drawn((c) => drawCn0Time(c, TOK, [{ tok: 'gps', pts: [] }], 3600, NOW, ''))), ['NO SIGNAL IN THE LAST 60 MIN']);
});

test('the archive shows a night without records as a night without records', () => {
    const row = (i) => ({ off_mean: 3 + (i % 5), off_min: 0, off_max: 9 }), rows = every(60, NOW - 40000, NOW, row).filter((r) => r.t < NOW - 30000 || r.t > NOW - 9000);
    const c = drawn((c) => drawArchiveOffset(c, TOK, rows)), x = c.calls.filter(([k]) => k === 'closePath');
    assert.deepEqual([x.length, strokes(c, TOK.led).length], [2, 2], 'a band and a line on each side of the gap');
});

test('minutes without a fix come from the recorder too', async () => {
    // pccd writes a row for the sky every minute, and one for the fix every 10 s while there is a fix.
    const to = Math.floor(Date.now() / 1000) - 100, lost = (t) => t > to - 500 && t < to - 200;
    const app = await startApp({ files: {}, health: { history: { from: '2026-12-01', days: 20, bytes: 1, retain: 365 } } });
    app.bridge.routes['/history'] = (u) => {
        const s = u.searchParams.get('series');
        if (s === 'sats') return new Response('t,sats\n' + every(60, to - 780, to, () => ({})).map((r) => `${r.t},GP5:100:40:33;GL71:200:50:-1`).join('\n') + '\n');
        if (s === 'sky') return new Response('t,fix,used,hdop,nsats,cn0_mean,cn0_max\n' + every(60, to - 780, to, () => ({})).map((r) => `${r.t},${lost(r.t) ? '0,0,99.99' : '1,9,0.90'},2,33.0,33`).join('\n') + '\n');
        if (s === 'pos') return new Response('t,lat,lon,alt,hdop,pdop,vdop,fix,used\n' + every(10, to - 780, to, () => ({})).filter((r) => !lost(r.t)).map((r) => `${r.t},51.4779,-0.0015,46,0.90,0.00,0.00,3,9`).join('\n') + '\n');
        return new Response('t\n');
    };
    for (let i = 0; i < 200 && app.appMode() !== 'connected'; i++) await tick(10);
    app.histSeries();
    for (let i = 0; i < 200 && !app._archHist; i++) await tick(5);
    const { fixHist, dopHist, cn0Hist } = app.histSeries();
    const none = fixHist.filter((p) => p.type === 0);
    assert.deepEqual([none.length, none.every((p) => lost(p.t))], [5, true]);
    assert.deepEqual(bars(fixHist, 900, to).map((b) => b.ink.fill), [TOK.lock, TOK.none, TOK.lock]);
    assert.ok(fixHist.every((p, i) => !i || p.t >= fixHist[i - 1].t));
    assert.deepEqual([dopHist[0].h, dopHist[0].p, dopHist[0].v], [0.9, null, null], '0.00 is what pccd writes for a value it does not have');
    assert.deepEqual([...cn0Hist.keys()], ['G05'], 'a satellite without a signal has no C/N₀');
});

// ---- the horizon ----
/// A sky with a wall of 30° from east to south, and hills of 5° elsewhere: what a clock would list and receive.
function readings(n, wall = 30) {
    let seed = 7; const rnd = () => (seed = seed * 16807 % 2147483647) / 2147483647;
    return Array.from({ length: n }, () => { const az = rnd() * 360, el = 1 + rnd() * 80; return { az, el, heard: el > (az >= 90 && az < 180 ? wall : 5) !== rnd() < 0.05 }; });
}
test('the horizon is where most satellites stop being received', () => {
    const h = horizon(readings(20000));
    assert.equal(h.length, 36);
    for (const [i, el] of h.entries()) assert.ok(Math.abs(el - (i >= 9 && i < 18 ? 30 : 5)) <= 2, `${i * 10}°: ${el}`);
    assert.equal(horizon(readings(300)), null, 'too few to tell');
    const north = horizon(readings(20000).filter((r) => r.az > 30 && r.az < 330 || r.el > 45));
    assert.deepEqual([north[0], north[35], north[9]], [null, null, h[9]], 'where no satellite passes low, nobody knows');
    assert.ok(horizon(readings(20000).map((r) => ({ ...r, heard: true }))).every((el) => el <= 1), 'an open sky');
});

test('the sky plot draws the measured horizon, or says what it needs', async (t) => {
    const sky = (o) => drawn((c) => drawSky(c, TOK, { sats: [], trails: new Map(), now: NOW }, o), 500, 500);
    const wedges = (c) => c.calls.filter((a) => a[0] === 'closePath').length;
    const h = horizon(readings(20000));
    assert.deepEqual([wedges(sky({ horizon: { heights: h } })), wedges(sky({ horizon: { heights: null } })), wedges(sky({}))], [36, 0, 0]);

    // In the app: a week of rows from pccd, one day after another.
    const rows = (from, to) => { const all = readings(40 * 288, 40); let s = 't,sats\n'; for (let i = 0; i < 288; i++) s += `${from + i * 300},${all.slice(i * 40, i * 40 + 40).map((r, k) => `GP${k + 1}:${Math.floor(r.az)}:${Math.round(r.el)}:${r.heard ? 40 : -1}`).join(';')}\n`; return to - from === 86400 ? s : 't,sats\n'; };
    const app = await startApp({ files: {}, health: { history: { from: '2026-12-01', days: 20, bytes: 1, retain: 365, stream: { from: '2026-12-01T00', hours: 1, bytes: 1, retain: 30 } } } });
    for (let i = 0; i < 200 && app.appMode() !== 'connected'; i++) await tick(10);
    let open = 0, most = 0;
    app.bridge.routes['/history'] = async (u) => {
        if (u.searchParams.get('series') !== 'sats') return new Response('t\n');
        most = Math.max(most, ++open); await tick(2); open--;
        return new Response(rows(+u.searchParams.get('from'), +u.searchParams.get('to')));
    };
    await app.horizonNow();
    const o = app.horizonOf();
    assert.deepEqual([o.heights?.length, o.note, most], [36, 'Horizon: from the recordings of the last 7 days.', 1], 'one request at a time');
    assert.ok(Math.abs(o.heights[12] - 40) <= 2);
    // A simulation has no recordings.
    const sim = await startApp({ clock: false, left: true });
    sim.setSim(true);
    assert.deepEqual(sim.horizonOf(), { heights: null, note: 'The horizon needs recordings from pccd.' });
});

// ---- the land ----
const LAND = landFrom(JSON.parse(readFileSync(new URL('../data/land-110m.json', import.meta.url))));
const inside = (loops, x, y) => {                                        // even-odd
    let n = false;
    for (const l of loops) for (let i = 0, j = l.length - 1; i < l.length; j = i++) if (l[i][1] > y !== l[j][1] > y && x < (l[j][0] - l[i][0]) * (y - l[i][1]) / (l[j][1] - l[i][1]) + l[i][0]) n = !n;
    return n;
};
const D = Math.PI / 180;
/// The globe seen from above (lon0, lat0): [right, up, toward the viewer], and back.
const view = (lon0, lat0) => ({
    see: (lon, lat) => { const c = Math.cos(lat * D), s = Math.sin(lat * D), d = (lon - lon0) * D, x = c * Math.cos(d); return [c * Math.sin(d), s * Math.cos(lat0 * D) - x * Math.sin(lat0 * D), x * Math.cos(lat0 * D) + s * Math.sin(lat0 * D)]; },
    back: (x, y) => { const z = Math.sqrt(1 - x * x - y * y), s = y * Math.cos(lat0 * D) + z * Math.sin(lat0 * D), f = z * Math.cos(lat0 * D) - y * Math.sin(lat0 * D); return [((Math.atan2(x, f) / D + lon0 + 540) % 360) - 180, Math.asin(s) / D]; },
});

test('the flat map knows land from sea, and has no line across', () => {
    const map = LAND.map(onMap), land = (lon, lat) => map.some((p) => inside(p.fill, lon, lat));
    for (const [name, lon, lat, is] of [['Sahara', 10, 22, true], ['Siberia', 100, 62, true], ['Chukotka, past the date line', -175, 66.5, true], ['Antarctica', 45, -80, true], ['near the South Pole', -120, -89, true], ['Greenland', -40, 72, true], ['Australia', 134, -25, true],
        ['Atlantic', -35, 30, false], ['Pacific', -150, 0, false], ['Caspian Sea', 51, 41, false], ['Arctic Ocean', 0, 88, false], ['Southern Ocean', 0, -60, false]]) assert.equal(land(lon, lat), is, name);
    for (const p of map) for (const l of p.coast) for (let i = 1; i < l.length; i++) assert.ok(Math.abs(l[i][0] - l[i - 1][0]) < 60, 'from ' + l[i - 1] + ' to ' + l[i]);
});

test('the globe shows the land that is in view, closed along its edge', () => {
    const map = LAND.map(onMap);
    let wrong = 0, all = 0;
    for (const [lon0, lat0] of [[0, 51], [-100, -20], [-90, -30], [150, 0], [90, 80], [20, -75], [-170, 40], [60, 10], [100, 60], [-60, -89], [0, 0], [180, 65]]) {
        const { see, back } = view(lon0, lat0), globe = LAND.map((p) => onGlobe(p, see));
        for (let i = 0; i < 400; i++) {
            const r = 0.985 * Math.sqrt((i + 0.5) / 400), a = i * 2.39996, x = r * Math.cos(a), y = r * Math.sin(a), [lon, lat] = back(x, y);
            all++;
            if (globe.some((p) => inside(p.fill, x, y)) !== map.some((p) => inside(p.fill, lon, lat))) wrong++;
        }
        for (const p of globe) for (const l of p.fill) for (const [x, y] of l) assert.ok(Math.hypot(x, y) < 1.000001);
        for (const p of globe) for (const l of p.coast) for (let i = 1; i < l.length; i++) assert.ok(Math.hypot(l[i][0] - l[i - 1][0], l[i][1] - l[i - 1][1]) < 0.25, 'no cut across the land');
    }
    assert.ok(wrong / all < 0.01, `${wrong} of ${all} points on the wrong side`);     // some lie right on a coast
});

test('a long recording is thinned to one point for each pixel, and keeps its peaks', () => {
    const row = Array.from({ length: 5000 }, (_, i) => ({ t: 1000 + i, v: i === 3210 ? 9 : Math.sin(i / 400) })), few = decimate(row, 610);
    assert.deepEqual([few.length, few[0], few.at(-1), few.includes(row[3210])], [610, row[0], row.at(-1), true]);
    assert.ok(few.every((p, i) => row.includes(p) && (!i || p.t > few[i - 1].t)), 'its own points, in their order');
    assert.equal(decimate(row.slice(0, 600), 610).length, 600);
});

test('REWIND: no line over a time without the clock, nor over one without the reading', () => {
    // As pccd gives it: a row of the sky each minute, one of the pulses every 8 s, and both begin and end where they are.
    const model = (hours, away, hole, noFix = 0) => {
        const tMin = NOW - hours * 3600, there = (t) => t < away || t >= away + hole, sky = [], pulses = [], runs = [];
        for (let t = tMin; t <= NOW; t++) if (there(t)) { if (t % 60 === 7) sky.push(t); if (t % 8 === 0) pulses.push(t); }
        for (const t of sky) if (runs.length && t - runs.at(-1).t1 <= 150) runs.at(-1).t1 = t + 7; else runs.push({ t0: t - 7, t1: t + 7 });
        return prepReview({ source: 'pccd', tMin, tMax: NOW, runs, points: {
            temp: pulses.map((t) => ({ t, v: 24 + (t % 800) / 300 })), ppm: pulses.map((t) => ({ t, v: -17 + (t % 720) / 900 })),
            sats: sky.filter((t) => !(t > NOW - 3600 && t < NOW - 3600 + noFix)).map((t) => ({ t, v: 9 + (t % 3) })) } });
    };
    /// How many lines go over the time from `a` to `b`.
    const over = (R, a, b) => {
        const c = drawn((c) => drawReview(c, TOK, R), 900, 233);
        const X = (t) => R._plot.x0 + (t - R.tMin) / (R.tMax - R.tMin) * R._plot.w; let n = 0;
        for (const ink of [TOK.acq, TOK.txt, TOK.led]) for (const line of strokes(c, ink)) line.forEach(([x], i) => { if (i && line[i - 1][0] <= X(a) + 3 && x >= X(b) - 3) n++; });
        return n;
    };
    for (const [hours, minutes] of [[3, 40], [3, 5], [10, 120], [24, 300]]) for (let s = 0; s < 60; s += 7) {
        const away = NOW - hours * 1800 + s;
        assert.equal(over(model(hours, away, minutes * 60), away, away + minutes * 60), 0, `${hours} h, away for ${minutes} min, from second ${s}`);
    }
    assert.equal(over(model(3, NOW, 0, 1200), NOW - 3600, NOW - 3600 + 1200), 0, '20 minutes without a fix');
});
