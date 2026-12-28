import test from 'node:test';
import assert from 'node:assert/strict';
import { PHI, stageRest, stageFold, bayRest, bayFree, mapBox, barLevel, barEdge } from '../js/stage-measures.js';
import { PANE } from '../js/clock-parts.js';

const board = { W: PANE.x1 - PANE.x0, H: PANE.h }, { W, H } = board;
const SIZES = [[390, 844], [844, 390], [820, 1180], [1280, 720], [1728, 1000], [3440, 1440], [6016, 3384]], POSES = ['stacked', 'flat'];
const near = (a, b, d = 0.5) => Math.abs(a - b) <= d;
const isNear = (a, b, d, what) => assert.ok(near(a, b, d), `${what}: ${a} is not ${b}`);
const isBox = (box, want, d, what) => { for (const key of ['x', 'y', 'w', 'h']) isNear(box[key], want[key], d, `${what} ${key}`); };
const each = (check) => { for (const [w, h] of SIZES) for (const pose of POSES) check(w, h, pose, `${w} by ${h}, ${pose}`); };

test('the clock stands on the floor, whole, in the middle of every stage', () => {
    each((w, h, pose, at) => {
        const r = stageRest(w, h, board, pose), rows = pose === 'stacked' ? 2 : 1;
        assert.equal(r.row, H * r.k, at);
        assert.equal(r.horizon, Math.round(h / PHI), at);
        assert.equal(r.base, r.horizon + Math.round(r.row / PHI ** 3), at);
        isNear(r.side, w / PHI ** (pose === 'stacked' ? 5 : 7), 0.5, at);
        assert.ok(r.clock.h <= h * rows / PHI ** 3 + 0.5, at);
        assert.ok(r.clock.x >= r.side - 0.5 && r.clock.x + r.clock.w <= w - r.side + 0.5 && r.clock.y >= 0, at);
        isNear(r.clock.y + r.clock.h, r.base, 0.5, at);
        isNear(r.clock.x + r.clock.w / 2, w / 2, 0.5, at);
    });
});

test('the red light and the shade lie under the clock', () => {
    each((w, h, pose, at) => {
        const { clock, spill, shade, row, base } = stageRest(w, h, board, pose);
        isBox(spill, { x: w / 2 - 0.636 * clock.w, y: base - 0.382 * spill.h, w: 1.272 * clock.w, h: 1.618 * row }, 0.5, `${at}: red light`);
        isBox(shade, { x: w / 2 - 0.545 * clock.w, y: base - 0.191 * row, w: 1.09 * clock.w, h: 0.382 * row }, 0.5, `${at}: shade`);
    });
});

test('the measures of a stage of 1728 by 1000', () => {
    const stacked = stageRest(1728, 1000, board, 'stacked'), flat = stageRest(1728, 1000, board, 'flat');
    isNear(stacked.k, 5.3375, 0.001, 'k stacked');
    isNear(flat.k, 3.0316, 0.001, 'k flat');
    assert.deepEqual([stacked.base, flat.base], [662, 643]);
    isBox(stacked.clock, { x: 155.8, y: 293.1, w: 1416.4, h: 368.9 }, 0.1, 'stacked');
    isBox(flat.clock, { x: 59.5, y: 538.2, w: 1609.0, h: 104.8 }, 0.1, 'flat');
});

test('the bar has room under the clock on every stage', () => {
    each((w, h, pose, at) => assert.ok(h - stageRest(w, h, board, pose).base >= 34 + 55 + 13, at));
});

test('for the fold the clock has one size, and both poses share the hinge', () => {
    for (const [w, h] of SIZES) {
        const f = stageFold(w, h, board), { k, hinge } = f, at = `${w} by ${h}`;
        for (const pose of POSES) assert.ok(k <= stageRest(w, h, board, pose).k + 1e-9, `${at}: larger than ${pose}`);
        assert.equal(hinge.x, Math.round(w / 2), at);
        isBox(f.flat, { x: hinge.x - W * k, y: hinge.y, w: 2 * W * k, h: H * k }, 1e-9, `${at}: flat`);
        isBox(f.stacked, { x: hinge.x, y: hinge.y - H * k, w: W * k, h: 2 * H * k }, 1e-9, `${at}: stacked`);
        isNear(hinge.y + H * k, f.base, 0.5, at);
    }
    isNear(stageFold(1728, 1000, board).k, 1.8996, 0.002, 'k at 1728 by 1000');
    isNear(stageFold(390, 844, board).k, 0.6842, 0.002, 'k at 390 by 844');
});

test('at rest and at both ends of the fold the clock is inside the window', () => {
    for (const [w, h] of [[1728, 1000], [1280, 720], [820, 1180], [390, 844], [844, 390]]) {
        const fold = stageFold(w, h, board), boxes = { 'fold, flat': fold.flat, 'fold, stacked': fold.stacked, ...Object.fromEntries(POSES.map((pose) => ['at rest, ' + pose, stageRest(w, h, board, pose).clock])) };
        for (const [what, b] of Object.entries(boxes)) assert.ok(b.x >= 0 && b.y >= 0 && b.x + b.w <= w && b.y + b.h <= h, `${w} by ${h}, ${what}: ${JSON.stringify(b)}`);
    }
});

test('the clock is whole in every frame of the fold', () => {
    // A turn against the clock about a pin, on a page whose y goes down.
    const turn = ([x, y], [px, py], deg) => {
        const c = Math.cos(deg * Math.PI / 180), s = Math.sin(deg * Math.PI / 180), dx = x - px, dy = y - py;
        return [px + dx * c + dy * s, py - dx * s + dy * c];
    };
    for (const [w, h] of SIZES) {
        const f = stageFold(w, h, board), p = 6 * f.k, right = W * f.k, top = -H * f.k;
        const dateBoard = (a, b) => [[0, top], [right, top], [right, 0], [0, 0]]
            .map((corner) => turn(turn(corner, [p, -p], b), [p, p], a)).map(([x, y]) => [f.hinge.x + x, f.hinge.y + y]);
        for (let a = 0; a <= 90; a += 10) for (let b = 0; b <= 90; b += 10) for (const [x, y] of dateBoard(a, b)) {
            assert.ok(x >= 0 && x <= w && y >= 0 && y <= h, `${w} by ${h}, link ${a}°, board ${b}°: a corner at ${x}, ${y}`);
        }
        const end = dateBoard(90, 90), xs = end.map(([x]) => x), ys = end.map(([, y]) => y);
        isNear(Math.min(...xs), f.flat.x, 1e-6, 'the end of the fold is the flat pose');
        isNear(Math.max(...xs), f.hinge.x, 1e-6, 'the end of the fold is the flat pose');
        isNear(Math.min(...ys), f.flat.y, 1e-6, 'the end of the fold is the flat pose');
    }
});

test('a transform shows one box in the place of another', () => {
    assert.equal(mapBox({ x: 0, y: 0 }, { x: 0, y: 0, w: 100, h: 50 }, { x: 10, y: 20, w: 50, h: 25 }), 'translate(10px,20px) scale(0.5)');
    assert.equal(mapBox({ x: 100, y: 100 }, { x: 50, y: 100, w: 200, h: 50 }, { x: 0, y: 0, w: 100, h: 25 }), 'translate(-75px,-100px) scale(0.5)');
});

test('the bay is as high as its clock, with room above and floor below', () => {
    assert.deepEqual([bayFree(1000, false), bayFree(360, true)], [932, 334]);
    const r = bayRest(1000, board, 'flat', bayFree(1000, false) / (2 * 265.365), false);
    assert.deepEqual([r.side, r.top, r.floor], [34, 55, 89]);
    isBox(r.clock, { x: 34, y: 55, w: 932, h: r.row }, 1e-6, 'clock');
    isNear(r.base, 55 + r.clock.h, 1e-9, 'base');
    isNear(r.horizon, r.base - Math.round(r.row / PHI ** 3), 1e-9, 'horizon');
    isNear(r.height, r.base + 89, 1e-9, 'height');
    isBox(r.spill, { x: 500 - 0.636 * 932, y: r.base - 0.382 * 1.618 * r.row, w: 1.272 * 932, h: 1.618 * r.row }, 1e-6, 'red light');
    isBox(r.shade, { x: 500 - 0.545 * 932, y: r.base - 0.191 * r.row, w: 1.09 * 932, h: 0.382 * r.row }, 1e-6, 'shade');

    const small = bayRest(360, board, 'stacked', 1, true);
    assert.deepEqual([small.side, small.top, small.floor], [13, 34, 55]);
    isBox(small.clock, { x: (360 - W) / 2, y: 34, w: W, h: 2 * H }, 1e-9, 'narrow');
    isNear(small.height, 34 + 2 * H + 55, 1e-9, 'narrow height');
});

test('the bar takes less room where it would touch the clock', () => {
    const heights = [89, 55, 55, 34];
    assert.deepEqual([200, 110, 100, 70, 10].map((room) => barLevel(room, heights)), [0, 1, 2, 3, 3]);
    assert.deepEqual([136, 135, 102, 101, 81, 80].map((room) => barLevel(room, heights)), [0, 1, 1, 2, 2, 3], 'at the limits');
});

// ---- a phone with a notch
const NONE = { top: 0, right: 0, bottom: 0, left: 0 }, INSETS = [{ left: 47 }, { right: 47 }, { bottom: 21 }, { left: 47, right: 47, bottom: 21 }, { top: 59, bottom: 34 }, { top: 47, right: 47, bottom: 21, left: 47 }, { top: 130 }].map((some) => ({ ...NONE, ...some }));
const isInside = (b, w, h, safe, what) => assert.ok(b.x >= safe.left - 1e-9 && b.y >= safe.top - 1e-9 && b.x + b.w <= w - safe.right + 1e-9 && b.y + b.h <= h - safe.bottom + 1e-9, `${what}: ${JSON.stringify(b)}`);
const withInsets = (check) => { for (const [w, h] of SIZES) for (const safe of INSETS) check(w, h, safe, `${w} by ${h}, ${JSON.stringify(safe)}`); };

test('with no insets the stage has the measures that it had', () => {
    for (const [w, h] of SIZES) {
        for (const pose of POSES) assert.deepEqual(stageRest(w, h, board, pose, NONE), stageRest(w, h, board, pose));
        assert.deepEqual(stageFold(w, h, board, NONE), stageFold(w, h, board));
    }
});

test('the clock keeps clear of the insets, and is the largest that fits', () => {
    withInsets((w, h, safe, at) => {
        for (const pose of POSES) {
            const r = stageRest(w, h, board, pose, safe), { clock, side } = r, rows = pose === 'stacked' ? 2 : 1, says = `${at}, ${pose}`;
            isInside(clock, w, h, safe, says);
            isNear(clock.w / clock.h, (pose === 'stacked' ? W : 2 * W) / (rows * H), 1e-9, says + ': its shape');
            isNear(clock.y + clock.h, r.base, 1e-9, says + ': it stands on the floor'); assert.equal(r.horizon, Math.round(h / PHI), says);
            // One percent larger, and it would pass one of its limits.
            const width = w - Math.max(side, safe.left) - Math.max(side, safe.right);
            assert.ok(1.01 * clock.w > width || 1.01 * clock.h > h * rows / PHI ** 3 || r.base - 1.01 * clock.h < safe.top + 1, says + ': it can be larger');
            // Its light and its shade are under it.
            for (const under of [r.spill, r.shade]) isNear(under.x + under.w / 2, clock.x + clock.w / 2, 1e-9, says);
        }
    });
    // It leaves the middle only for an inset, and by no more than it needs.
    const notch = { ...NONE, left: 47 }, flat = stageRest(844, 390, board, 'flat', notch), stacked = stageRest(844, 390, board, 'stacked', notch);
    isNear(flat.clock.x, 47, 1e-9, 'flat'); isNear(844 - flat.clock.x - flat.clock.w, 844 / PHI ** 7, 1e-9, 'flat, the other side');
    assert.deepEqual(stacked, stageRest(844, 390, board, 'stacked'), 'stacked it has room');
});

test('the fold keeps clear of the insets in every frame', () => {
    const turn = ([x, y], [px, py], deg) => { const c = Math.cos(deg * Math.PI / 180), s = Math.sin(deg * Math.PI / 180), dx = x - px, dy = y - py; return [px + dx * c + dy * s, py - dx * s + dy * c]; };
    withInsets((w, h, safe, at) => {
        const f = stageFold(w, h, board, safe), p = 6 * f.k, right = W * f.k, top = -H * f.k;
        for (const pose of POSES) { isInside(f[pose], w, h, safe, `${at}, ${pose}`); assert.ok(f.k <= stageRest(w, h, board, pose, safe).k + 1e-9, at); }
        for (let a = 0; a <= 90; a += 5) for (let b = 0; b <= 90; b += 5) for (const corner of [[0, top], [right, top], [right, 0], [0, 0]]) {
            const [x, y] = turn(turn(corner, [p, -p], b), [p, p], a); isInside({ x: f.hinge.x + x, y: f.hinge.y + y, w: 0, h: 0 }, w, h, safe, `${at}, link ${a}°, board ${b}°`);
        }
    });
});

test('the bar is above the lower inset, and clear of the clock where it can be', () => {
    assert.deepEqual([0, 1, 2, 3].map((level) => barEdge(level)), [34, 34, 13, 13]);
    assert.deepEqual([0, 1, 2, 3].map((level) => barEdge(level, 21)), [34, 34, 21, 21]);
    assert.deepEqual([0, 1, 2, 3].map((level) => barEdge(level, 55)), [55, 55, 55, 55]);
    const heights = [89, 55, 55, 34];
    assert.deepEqual([136, 135, 102, 101, 89, 88].map((room) => barLevel(room, heights, 21)), [0, 1, 1, 2, 2, 3], 'at the limits');
    withInsets((w, h, safe, at) => { for (const pose of POSES) {
        const { base } = stageRest(w, h, board, pose, safe), level = barLevel(h - base, heights, safe.bottom), edge = barEdge(level, safe.bottom);
        assert.ok(edge >= safe.bottom && edge + heights[level] + 13 <= h - base, `${at}, ${pose}`);
    } });
});
