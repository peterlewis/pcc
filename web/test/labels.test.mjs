// The words on the charts: 11 px at least, inside the picture, and never one on another. On a phone as on a wide screen.
process.env.TZ = 'UTC';
import test from 'node:test';
import assert from 'node:assert/strict';
import { fakeCanvas } from './fakes.mjs';
import { drawAdev, drawArchiveAux, drawArchiveOffset, drawArchiveSky, drawCn0Elev, drawCn0Time, drawContinuity, drawDacCurve, drawDop, drawGlobe, drawMap, drawPhase, drawPosScatter, drawPpmTemp, drawSignalPath, drawSky, drawStair } from '../js/charts.js';
import { drawReview, prepReview } from '../js/review.js';
import { driftFit } from '../js/readings.js';
import { modelStream, runPrefilter } from '../js/prefilter.mjs';

const NOW = 1798027200, SIZES = [[276, 144], [334, 233], [470, 233], [610, 233], [980, 377], [1500, 377]];
const TOK = new Proxy({}, { get: () => '#888888' });
const every = (step, span, of) => Array.from({ length: Math.floor(span / step) + 1 }, (_, i) => ({ t: NOW - span + i * step, ...of(i) }));
const wave = (i, by) => by * Math.sin(i / 7) + (by / 3) * Math.sin(i / 1.7);

/// What is wrong with the labels of a picture.
function faults(c) {
    const out = [], all = c.labels().filter((b) => b.text.trim());
    all.forEach((a, i) => {
        if (!(a.px >= 11) || !a.font.includes('B612 Mono')) out.push(`"${a.text}" is in ${a.font}`);
        if (a.l < -0.5 || a.t < -1.5 || a.r > c.clientWidth + 0.5 || a.b > c.clientHeight + 1.5) out.push(`"${a.text}" runs out of the picture`);
        for (const b of all.slice(i + 1)) if (Math.min(a.r, b.r) - Math.max(a.l, b.l) > 1 && Math.min(a.b, b.b) - Math.max(a.t, b.t) > 3) out.push(`"${a.text}" and "${b.text}" lie on each other`);
    });
    return out;
}
function sound(name, paint, sizes = SIZES) {
    test(name, () => {
        globalThis.window ??= {};
        const bad = sizes.flatMap(([w, h]) => { const c = fakeCanvas(w, h); paint(c); return faults(c).map((s) => `${w} × ${h}: ${s}`); });
        assert.deepEqual(bad, []);
    });
}

const pulses = (by, more = () => 0) => every(1, 1800, (i) => ({ us: wave(i, by) + more(i) }));
sound('PHASE: nanoseconds, outliers and no pulse', (c) => drawPhase(c, TOK, pulses(0.12, (i) => (i % 300 === 7 ? -1000 : 0)), 1800, NOW, NOW - 200));
sound('PHASE: hundreds of microseconds', (c) => drawPhase(c, TOK, pulses(700), 1800, NOW, 0));
sound('PHASE: nothing', (c) => drawPhase(c, TOK, [], 1800, NOW, 0));

const steps = (ppm) => every(64, 1800, (i) => ({ ppm: ppm + wave(i, 1.3), temp: 24 + wave(i, 2) })), heat = every(10, 1800, (i) => ({ temp: 24 + wave(i, 3) }));
for (const ppm of [-119, -18, 3, 18]) sound(`DRIFT: about ${ppm} ppm`, (c) => drawStair(c, TOK, steps(ppm), 1800, NOW, heat, NOW));
sound('DRIFT: only the temperature', (c) => drawStair(c, TOK, [], 1800, NOW, heat, NOW));
sound('DRIFT: nothing', (c) => drawStair(c, TOK, [], 1800, NOW, [], 0));

const curve = Array.from({ length: 160 }, (_, i) => ({ t: NOW - 64 * i, temp: 14 + i / 6, ppm: 18 - 0.035 * (14 + i / 6 - 25) ** 2 + wave(i, 0.2) }));
sound('DRIFT AND TEMPERATURE: a parabola', (c) => drawPpmTemp(c, TOK, curve, driftFit(curve)));
sound('DRIFT AND TEMPERATURE: its top at the left', (c) => drawPpmTemp(c, TOK, curve.filter((p) => p.temp > 24), driftFit(curve.filter((p) => p.temp > 24))));
sound('DRIFT AND TEMPERATURE: one sample', (c) => drawPpmTemp(c, TOK, curve.slice(0, 1), driftFit(curve.slice(0, 1))));
sound('DRIFT AND TEMPERATURE: below zero', (c) => drawPpmTemp(c, TOK, curve.map((p) => ({ ...p, ppm: -p.ppm, temp: p.temp - 30 })), driftFit([])));

const taus = Array.from({ length: 12 }, (_, i) => 2 ** i), ladder = (from) => ({ taus, sigmas: taus.map((t) => from / t ** 0.8 + 1e-10) });
sound('ALLAN DEVIATION: both ladders', (c) => drawAdev(c, TOK, { adev: ladder(4.6e-8), hdev: ladder(5e-8) }, ''));
sound('ALLAN DEVIATION: one octave', (c) => drawAdev(c, TOK, { adev: { taus: [1], sigmas: [4e-8] } }, ''));
for (const why of ['no-answer', 'waiting', 'sim', 'standby', '']) sound('ALLAN DEVIATION: nothing, ' + (why || 'no reason'), (c) => drawAdev(c, TOK, null, why));

const record = (span, off) => every(span / 300, span, (i) => ({ off_min: wave(i, off) - off / 2, off_max: wave(i, off) + off / 2, off_mean: wave(i, off), jit: 4, ppm: -17 + wave(i, 1), temp: 24 + wave(i, 3), used: 12 + (i % 9), cn0_mean: 30, cn0_max: 47 }));
for (const [name, span] of [['6 h', 21600], ['a day', 86400], ['a week', 604800], ['a month', 2592000], ['a year', 31536000], ['five minutes', 300]]) {
    sound(`RECORDINGS of ${name}: offset`, (c) => drawArchiveOffset(c, TOK, record(span, 12)));
    sound(`RECORDINGS of ${name}: drift and temperature`, (c) => drawArchiveAux(c, TOK, record(span, 12)));
    sound(`RECORDINGS of ${name}: satellites`, (c) => drawArchiveSky(c, TOK, record(span, 12)));
}
sound('RECORDINGS: an offset of milliseconds', (c) => drawArchiveOffset(c, TOK, record(86400, 42000)));
sound('RECORDINGS: one row', (c) => { for (const f of [drawArchiveOffset, drawArchiveAux, drawArchiveSky]) { c.calls.length = 0; f(c, TOK, record(86400, 3).slice(-1)); } });
sound('RECORDINGS: nothing', (c) => drawArchiveOffset(c, TOK, []));

for (const us of [10, 400]) {
    const pf = runPrefilter(modelStream({ n: 480, coreSigmaUs: us, outlierRate: 0.035, outlierMagUs: 12 * us, driftUs: 0.6 * us, seed: 7 }), {});
    for (const at of [20, 90, 479]) sound(`SIGNAL PATH: ±${us} µs, sample ${at}`, (c) => drawSignalPath(c, TOK, pf, { K: 3, window: 64, nowIdx: at }));
}
sound('SIGNAL PATH: nothing', (c) => drawSignalPath(c, TOK, null, {}));

const CURVES = [[[0, 0], [131, 365], [1076, 1422], [2774, 2665], [3849, 4095]], [[0, 0], [1024, 500], [2048, 1500], [3072, 3000], [4095, 4095]]].map((c) => c.map(([adc, dac]) => ({ adc, dac })));
for (const [what, live] of [['no reading', null], ['dark', { adc: 0, dac: 0 }], ['bright', { adc: 4095, dac: 4095 }], ['the corner of the words', { adc: 3900, dac: 200 }]])
    sound(`the brightness curve: ${what}`, (c) => drawDacCurve(c, TOK, CURVES[0], 2, { presets: CURVES, live }));

// ---- SKY ----
const SYSTEMS = [['G', 'gps'], ['R', 'glo'], ['E', 'gal'], ['C', 'bds']], CROWD = [12, 29, 45];
/// `n` satellites all over the sky, some without a signal, some not in use, some close together.
const crowd = (n) => Array.from({ length: n }, (_, i) => ({ key: SYSTEMS[i % 4][0] + String(i + 1).padStart(2, '0'), tok: SYSTEMS[i % 4][1], az: (i * 47) % 360, el: 3 + (i * 13) % 86, cn0: i % 5 ? 12 + i % 35 : null, used: i % 3 > 0, visible: true, geo: { lat: -60 + (i * 31) % 120, lon: -178 + (i * 53) % 357 } }));
const tracks = (sats) => new Map(sats.map((s) => [s.key, every(120, 5400, (i) => ({ az: s.az + i / 3, el: Math.max(1, s.el - i / 4), lat: s.geo.lat + i / 5, lon: s.geo.lon }))]));
const SQUARE = [[296, 296], [334, 377], [530, 530], [684, 610]], WIDE = [[334, 377], [684, 377], [1100, 610]];
const SUN = { az: 181, el: 14, subLat: -23.4, subLon: 3 }, MOON = { az: 184, el: 17, subLat: -20, subLon: 9, illum: 0.98, age: 14 };
for (const n of CROWD) {
    const sats = crowd(n), trails = tracks(sats), opts = { labels: true, trails: true, heatmap: true, graticule: true, terminator: true, trailAge: 5400, time: '12:34:56 UTC' };
    sound(`SKY PLOT: ${n} satellites, the sun beside the moon`, (c) => drawSky(c, TOK, { sats, trails, now: NOW, sun: SUN, moon: MOON }, opts), SQUARE);
    for (const lon of [0, 120, -100]) sound(`GLOBE: ${n} satellites, seen from ${lon}°`, (c) => drawGlobe(c, TOK, { rot: { lon, lat: 20 }, sats, gtrails: trails, now: NOW, sun: SUN, moon: MOON, obs: { lat: 51.4779, lon: -0.0015 }, opts }), WIDE);
    sound(`MAP: ${n} satellites`, (c) => drawMap(c, TOK, { sats, gtrails: trails, now: NOW, sun: SUN, moon: MOON, obs: { lat: 51.4779, lon: -0.0015 }, opts }), [[334, 167], [684, 342], [1100, 550]]);
    sound(`C/N₀ AGAINST ELEVATION: ${n} satellites`, (c) => drawCn0Elev(c, TOK, sats, true));
}
const SHORT = 'RECORDED: 38 MIN OF 60 MIN';
for (const span of [900, 3600, 86400]) {
    const row = (i) => ({ h: 0.8 + i % 3, p: 1.5 + i % 9, v: 1 + i % 5, type: i % 40 ? 3 : 0, sats: 7 + i % 30, v0: 30 }), hist = every(span / 300, span, row);
    sound(`C/N₀ over ${span} s`, (c) => drawCn0Time(c, TOK, [{ tok: 'gps', pts: hist.map((p) => ({ t: p.t, v: 20 + p.sats })) }], span, NOW, SHORT));
    sound(`DOP over ${span} s`, (c) => drawDop(c, TOK, hist, span, NOW, SHORT));
    for (const ago of [span * 0.98, span / 2, span / 5, 2]) sound(`FIX CONTINUITY over ${span} s, the first fix ${ago} s ago`, (c) => drawContinuity(c, TOK, hist, span, NOW, NOW - ago, SHORT));
}
for (const [cep, drms] of [[0.2, 0.5], [1.2, 2.9], [2.5, 2.8], [30, 80], [null, null]])
    sound(`POSITION: CEP ${cep} m, 2DRMS ${drms} m`, (c) => drawPosScatter(c, TOK, every(10, 900, (i) => ({ e: wave(i, 1), n: wave(i + 3, 1) })), { n: 90, span: 900, me: 0, mn: 0, cep, drms, note: SHORT }, NOW), SQUARE);

const reel = (span, over = {}) => prepReview({ tMin: NOW - span, tMax: NOW, runs: [{ t0: NOW - span, t1: NOW - span * 0.6 }, { t0: NOW - span * 0.4, t1: NOW }],
    points: { temp: every(span / 400, span, (i) => ({ v: 24 + wave(i, 3) })), sats: every(span / 400, span, (i) => ({ v: 9 + i % 7 })), ppm: every(span / 400, span, (i) => ({ v: -17 + wave(i, 1) })), ...over } });
for (const [name, span] of [['five minutes', 300], ['a day', 86400], ['a month', 2592000]]) sound(`REWIND over ${name}`, (c) => drawReview(c, TOK, reel(span)));
sound('REWIND: no temperature, one value of the drift', (c) => drawReview(c, TOK, reel(3600, { temp: [], ppm: [{ t: NOW - 30, v: -17 }] })));
sound('REWIND: nothing', (c) => drawReview(c, TOK, null));

test('names on the pictures of the sky: beside their own satellite, and most of them have one', () => {
    const sats = crowd(29).map((s) => ({ ...s, used: true, cn0: 40 }));
    const c = fakeCanvas(684, 610); drawSky(c, TOK, { sats, trails: new Map(), now: NOW }, { labels: true });
    const marks = c.calls.filter(([k, , , w, h]) => k === 'fillRect' && w === h && w < 12).map(([, x, y, w]) => [x + w / 2, y + w / 2]), names = c.labels().filter((b) => /^[GREC]\d\d$/.test(b.text));
    assert.ok(names.length >= 26, names.length + ' of 29');
    for (const b of names) {
        const near = marks.map(([x, y]) => Math.hypot(Math.max(b.l - x, 0, x - b.r), Math.max(b.t - y, 0, y - b.b))).sort((p, q) => p - q);
        assert.ok(near[0] > 2 && near[0] < 12, `${b.text} is ${near[0]} px from the next mark`);
    }
    // Beside a mark, the middle of the word is as high as the mark.
    const alone = fakeCanvas(500, 500); drawSky(alone, TOK, { sats: [sats[1]], trails: new Map(), now: NOW }, { labels: true });
    const [mark] = alone.calls.filter(([k, , , w, h]) => k === 'fillRect' && w === h && w < 12), word = alone.labels().find((b) => b.text === sats[1].key);
    assert.ok(Math.abs((word.t + word.b) / 2 - (mark[2] + mark[4] / 2)) < 0.6);
});

test('the globe leaves room for the satellites above it', () => {
    const c = fakeCanvas(1100, 610), sats = Array.from({ length: 72 }, (_, i) => ({ key: 'G' + i, tok: 'gps', used: true, geo: { lat: -64 + (i * 7) % 129, lon: i * 5 - 180 } }));
    drawGlobe(c, TOK, { rot: { lon: 0, lat: 20 }, sats, gtrails: new Map(), now: NOW, sun: null, moon: null, obs: null, opts: { labels: true } });
    const dots = c.calls.filter(([k, , , r]) => k === 'arc' && r === 3.4);
    assert.ok(dots.length > 20);
    assert.deepEqual(dots.filter(([, x, y]) => x < 4 || y < 4 || x > 1096 || y > 606), []);
});

test('the moon is drawn as much lit as it is', () => {
    const lit = (moon) => { const c = fakeCanvas(500, 500); drawSky(c, TOK, { sats: [], trails: new Map(), now: NOW, moon: { az: 90, el: 45, ...moon } }, {}); const [, , , half, r, , from, to, back] = c.calls.find(([k]) => k === 'ellipse'); const limb = c.calls[c.calls.findIndex(([k]) => k === 'ellipse') - 1]; return { part: +(half / r).toFixed(2), bulge: back ? 'right' : 'left', limb: limb[6] ? 'left' : 'right' }; };
    assert.deepEqual(lit({ illum: 1, age: 14.7 }), { part: 1, bulge: 'left', limb: 'right' }, 'a full moon is a full disc');
    assert.deepEqual(lit({ illum: 0.1, age: 3 }), { part: 0.8, bulge: 'right', limb: 'right' }, 'a young one is a thin crescent at the right');
    assert.deepEqual(lit({ illum: 0.5, age: 7.4 }).part, 0);
    assert.deepEqual(lit({ illum: 0.1, age: 26 }), { part: 0.8, bulge: 'left', limb: 'left' });
});
