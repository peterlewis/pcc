import test from 'node:test';
import assert from 'node:assert/strict';
import { DROPS, PAINT, OWN, lab, hex, paint, sky, backdrop, sunSays, ownColour } from '../js/backdrops.js';

const near = (a, b, d, what) => assert.ok(Math.abs(a - b) <= d, `${what}: ${a} is not ${b}`);
const has = (drop, want) => assert.deepEqual(Object.fromEntries(Object.keys(want).map((key) => [key, drop[key]])), want);
const walls = ([wallA, wallB, floorA, floorB]) => ({ wallA, wallB, floorA, floorB });
/// The table of the design: the sun's height, and the colour at the top of the sky.
const TOPS = [[-18, '#0a1230'], [-12, '#0b1434'], [-6, '#0f1731'], [-3, '#172142'], [0, '#243560'], [4, '#3b5585'], [10, '#4d70a1'], [25, '#5681b0'], [60, '#4f7eb4']];

test('a colour goes to OKLab and back', () => {
    for (const c of [...Object.values(PAINT), OWN, '#ffffff', '#ff0000']) assert.equal(hex(lab(c)), c);
    near(lab('#ffffff')[0], 1, 1e-6, 'white');
});

test('the sky has the colours of its hour', () => {
    has(sky(-18), { ...walls(['#0e1426', '#1c243c', '#080d19', '#010206']), tone: 'dark' });
    near(sky(-18).spill, 0.0807, 0.001, 'red light at night');
    has(sky(0), { ...walls(['#2b3751', '#ae8372', '#553f36', '#070b15']), tone: 'dark', spill: 0 });
    has(sky(4), { wallA: '#465673', wallB: '#bfaa9b', tone: 'light', spill: 0 });
    has(sky(60), { ...walls(['#627e9f', '#b3c3d0', '#586067', '#1b2532']), tone: 'light' });
    has(sky(0), { lamp: 'transparent', gloss: 'rgba(0,0,0,.34)', shade: 'rgba(0,0,0,.5)' });
    has(sky(60), { lamp: 'transparent', gloss: 'rgba(0,0,0,.22)', shade: 'rgba(0,0,0,.5)' });
    assert.deepEqual([sky(0.25).tone, sky(0.5).tone], ['dark', 'light']);
    for (const [el, top] of TOPS) {
        const [L, a, b] = lab(sky(el).wallA), [L0, a0, b0] = lab(top);
        near(L, L0, 0.01, `lightness at ${el}°`);
        near(Math.hypot(a, b), 0.618 * Math.hypot(a0, b0), 0.01, `chroma at ${el}°`);
    }
});

test('the sky changes in small steps, and holds at both ends', () => {
    assert.deepEqual(sky(-30), sky(-18));
    assert.deepEqual(sky(80), sky(60));
    for (let el = -24; el < 66; el += 0.25) for (const wall of ['wallA', 'wallB']) {
        const a = lab(sky(el)[wall]), b = lab(sky(el + 0.25)[wall]), step = Math.hypot(...a.map((v, i) => v - b[i]));
        assert.ok(step <= 0.02, `${wall} from ${el}°: a step of ${step}`);
    }
});

test('a height that is not a number gives the night', () => {
    for (const el of [NaN, undefined]) {
        assert.doesNotMatch(JSON.stringify(Object.values(sky(el)).map(String)), /NaN/);
        assert.deepEqual(sky(el), sky(-18));
    }
});

test('a paint is one colour under a lamp', () => {
    assert.deepEqual(paint('#1a2440'), { ...walls(['#0d1326', '#1a2440', '#070c1b', '#010205']), lamp: 'rgba(255,255,255,.06)', gloss: 'rgba(0,0,0,.3)', spill: 0.11, shade: 'rgba(0,0,0,.6)', tone: 'dark' });
    assert.deepEqual(paint('#cfccc4'), { ...walls(['#c3c0b8', '#cfccc4', '#bcb9b2', '#999791']), lamp: 'rgba(255,255,255,.4)', gloss: 'rgba(0,0,0,.16)', spill: 0, shade: 'rgba(30,28,24,.5)', tone: 'light' });
    has(paint('#000000'), { ...walls(Array(4).fill('#000000')), lamp: 'transparent' });
    assert.deepEqual([paint('#808080').tone, paint('#ffffff').tone], ['dark', 'light']);
});

test('a backdrop by its name', () => {
    assert.deepEqual(DROPS, ['sky', 'ink', 'pine', 'plum', 'stone', 'black', 'own']);
    assert.deepEqual(PAINT, { ink: '#1a2440', pine: '#17302a', plum: '#2b1d33', stone: '#cfccc4', black: '#000000' });
    assert.deepEqual(backdrop('sky', { el: 5 }), { ...sky(5), name: 'sky', says: 'SUN 5.0° OVER THE HORIZON' });
    for (const el of [null, undefined, NaN]) assert.deepEqual(backdrop('sky', { el }), { ...paint('#1a2440'), name: 'sky', says: 'SKY: NO FIX' });
    for (const name of Object.keys(PAINT)) assert.deepEqual(backdrop(name, { el: 5 }), { ...paint(PAINT[name]), name, says: '' });
    assert.deepEqual(backdrop('own', { own: '#808080' }), { ...paint('#808080'), name: 'own', says: '' });
    assert.deepEqual(backdrop('own', { own: 'red' }), { ...paint(OWN), name: 'own', says: '' });
    for (const name of ['purple', 'constructor', null]) assert.deepEqual(backdrop(name, {}), backdrop('sky', {}));
});

test('the words about the sun, and a colour of your own', () => {
    assert.equal(sunSays(-5), 'SUN 5.0° UNDER THE HORIZON');
    assert.equal(sunSays(25.34), 'SUN 25.3° OVER THE HORIZON');
    assert.equal(OWN, '#3a4a3f');
    assert.deepEqual(['#3A4A3F', '#80FF00', 'red', '#12', null].map(ownColour), ['#3a4a3f', '#80ff00', '#3a4a3f', '#3a4a3f', '#3a4a3f']);
});
