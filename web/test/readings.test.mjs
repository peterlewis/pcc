// The functions that turn what the clock sent into the numbers of the page. The pulses are 120 in a row of a real
// clock: how far each came from the start of its second, in ticks of 12.5 ns.
import test from 'node:test';
import assert from 'node:assert/strict';
import { driftFit, lasted, lockState, pulses, tiny } from '../js/readings.js';
import { TICKS } from './app.mjs';

const near = (a, b, within, what = '') => assert.ok(Math.abs(a - b) <= within, `${what} ${a}, expected ${b}`);
const list = (ticks) => ticks.map((v, i) => ({ t: 1798027200 + i, us: v / 80 }));

test('the lock is the age of the last pulse', () => {
    const at = (now) => lockState({ lastEdge: 1000, now });
    assert.deepEqual([at(1000), at(1003), at(1004), at(9999)], ['locked', 'locked', 'holdover', 'holdover']);
    assert.deepEqual([lockState({ lastEdge: 0, now: 1000 }), lockState({ lastEdge: null, now: 1000 })], ['none', 'none']);
});

test('the jitter is how far the pulses spread', () => {
    const p = pulses(list(TICKS));
    near(p.sigma, 0.0349, 0.0001, 'one standard deviation, in \u00b5s');
    near(p.mid, -3.08125, 1e-9, 'the middle');
    near(p.span, 0.2, 1e-9, 'first to last');
    assert.equal(p.odd, 0);
    assert.ok(p.limit >= 0.10625 && p.limit < 0.13, 'the scale holds the furthest pulse and not much more: ' + p.limit);
});

test('a capture that went wrong is counted, and changes nothing else', () => {
    const good = pulses(list(TICKS)), bad = list(TICKS);
    bad[60] = { ...bad[60], us: bad[60].us - 1000 };                // the millisecond before
    const p = pulses(bad);
    assert.equal(p.odd, 1);
    near(p.sigma, good.sigma, 0.0005); near(p.span, good.span, 1e-9); near(p.limit, good.limit, 0.001);
});

test('one pulse has no spread, and equal ones have none', () => {
    assert.equal(pulses([]), null);
    assert.equal(pulses(list([-246])), null);
    const p = pulses(list([-246, -246, -246]));
    assert.deepEqual([p.sigma, p.span, p.odd, p.limit], [0, 0, 0, 0.1]);
});

test('a small time is written in its own unit', () => {
    assert.deepEqual([tiny(0.0349), tiny(0.2), tiny(26.14), tiny(0), tiny(null)], [['35', 'ns'], ['200', 'ns'], ['26.1', '\u00b5s'], ['0', 'ns'], ['\u2014', 'ns']]);
    assert.deepEqual([lasted(0), lasted(2.1), lasted(42), lasted(599), lasted(601), lasted(40000)], [['0', 's'], ['2.1', 's'], ['42', 's'], ['599', 's'], ['10', 'min'], ['11.1', 'h']]);
});

const curve = (temps, ppm) => temps.map((temp, i) => ({ t: i * 64, temp, ppm: ppm(temp - 25) }));
const steps = (from, to, n) => Array.from({ length: n }, (_, i) => from + (to - from) * i / (n - 1));

test('no fit without thirty values and eight degrees', () => {
    for (const [what, s] of [['none', []], ['one temperature', curve(steps(32, 32, 40), () => 18.4)], ['too few', curve(steps(20, 40, 29), (x) => x)], ['too narrow', curve(steps(25, 32, 60), (x) => x)]]) {
        const f = driftFit(s);
        assert.deepEqual([f.ready, f.k0, f.k1, f.k2, f.rms], [false, null, null, null, null], what);
        assert.equal(f.n, s.length);
    }
    assert.equal(driftFit(curve(steps(25, 32, 60), (x) => x)).spread, 7);
});

test('the fit finds the curve: a line under fifteen degrees, a parabola from there', () => {
    const line = driftFit(curve(steps(25, 35, 40), (x) => 18.7 - 0.05 * x));
    assert.deepEqual([line.ready, line.lineOnly, line.k2], [true, true, 0]);
    near(line.k0, 18.7, 1e-6); near(line.k1, -0.05, 1e-6); near(line.rms, 0, 1e-6);
    const bow = driftFit(curve(steps(10, 45, 60), (x) => 18 + 0.01 * x - 0.035 * x * x));
    assert.deepEqual([bow.ready, bow.lineOnly], [true, false]);
    near(bow.k0, 18, 1e-6); near(bow.k1, 0.01, 1e-6); near(bow.k2, -0.035, 1e-6);
});
