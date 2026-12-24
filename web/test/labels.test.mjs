// The words on the charts: 11 px at least, inside the picture, and never one on another. On a phone as on a wide screen.
process.env.TZ = 'UTC';
import test from 'node:test';
import assert from 'node:assert/strict';
import { fakeCanvas } from './fakes.mjs';
import { drawAdev, drawArchiveAux, drawArchiveOffset, drawArchiveSky, drawDacCurve, drawPhase, drawPpmTemp, drawSignalPath, drawStair } from '../js/charts.js';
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
