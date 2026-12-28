// The clock on the screen has the measures of the real one. This reads mitxela's own drawings from the firmware
// repository (cad/acrylic-case/3mm-acrylic.svg, cad/hinge.svg, cad/colons.scad) and compares the app's numbers with them.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PANE, LINK, BLOCK, COVER, COLON, HOLE, HEAD, MODULE, PITCH, DIGITS_X0, PIVOT, PARTS, RECTS, SHEET, partList } from '../js/clock-parts.js';
import { CLOCKFACE_CORE } from '../js/clockface.js';
import { createClockFaceSVG } from '../js/clockface-svg.js';

const cad = (file) => readFileSync(new URL('../emu/firmware/cad/' + file, import.meta.url), 'utf8');
const near = (a, b, what) => assert.ok(Math.abs(a - b) < 1e-6, `${what}: ${a} is not ${b}`);
/// An outline as its steps: ['M' or 'L', x, y], ['A', radius, sweep, x, y], ['Z'].
const steps = (d) => [...d.matchAll(/([MLAZ])([^MLAZ]*)/g)].map(([, op, rest]) => { const n = (rest.match(/-?[\d.]+/g) || []).map(Number); return op === 'A' ? ['A', n[0], n[4], n[5], n[6]] : [op, ...n]; });
const alike = (mine, theirs, what) => { assert.deepEqual(mine.map((s) => s.length + s[0]), theirs.map((s) => s.length + s[0]), what); mine.forEach((s, i) => s.slice(1).forEach((v, j) => near(v, theirs[i][j + 1], `${what}, step ${i}`))); };
/// The groups of the acrylic sheet: the link (red), the date pane (black) and the time pane (blue).
const sheet = (() => {
    const groups = [...cad('acrylic-case/3mm-acrylic.svg').matchAll(/<g[^>]*>([\s\S]*?)<\/g>/g)].map((m) => m[1]);
    const read = (g) => ({
        holes: [...g.matchAll(/<circle cx="([\d.]+)" cy="([\d.]+)" r="([\d.]+)"/g)].map((m) => ({ x: +m[1], y: +m[2], r: +m[3] })),
        path: [...g.match(/ d="([^"]+)"/)[1].matchAll(/-?[\d.]+/g)].map(Number),
        steps: steps(g.match(/ d="([^"]+)"/)[1]),
    });
    const [link, date, time] = groups.map(read);
    return { link, date, time };
})();
const at = (g, x, r) => g.holes.filter((h) => h.x === x && h.r === r).map((h) => h.y).sort((a, b) => a - b);
const mine = (row, kind, front) => PARTS.filter((p) => p.row === row && p.kind === kind && p.front === front).map((p) => p.y).sort((a, b) => a - b);
const BARE = PARTS.filter((p) => !p.front);   // what every clock has

test('a board has the outline of the acrylic sheet', () => {
    // Date pane: M6,0 L6,22.56 L12,22.56 A6,6 0 0,1 18,28.56 L18,34.56 L271.365,34.56 L271.365,0 L6,0
    assert.deepEqual(sheet.date.path, [6, 0, 6, 22.56, 12, 22.56, 6, 6, 0, 0, 1, 18, 28.56, 18, 34.56, 271.365, 34.56, 271.365, 0, 6, 0]);
    assert.deepEqual([PANE.x0, PANE.x1, PANE.h], [6, 271.365, 34.56]);
    // The time pane is the same, turned over: 45.44 to 80.
    near(80 - 45.44, PANE.h, 'the height of the time pane');
    assert.ok(sheet.time.path.includes(271.365) && sheet.time.path.includes(45.44));
});

test('the link is a 12 by 24 mm stadium on two pins 12 mm apart, and each board gives it a 12 mm corner', () => {
    const [a, b] = sheet.link.holes;
    assert.deepEqual([b.y - a.y, a.r, b.r], [LINK.pins, HOLE.screw, HOLE.screw]);
    // M0,46 A6,6 0 0,0 12,46 L12,34 A6,6 0 0,0 0,34 L0,46: two half circles of radius 6 about the pins
    assert.deepEqual(sheet.link.path.filter((n) => n === 6).length, 4);
    assert.deepEqual([LINK.w, LINK.l], [12, 24]);
    // The corner cut from each pane starts 22.56 mm down, with a 6 mm arc about the pivot, 6 mm from the seam.
    assert.deepEqual([PIVOT.x, PIVOT.fromSeam], [12, 6]);
    near(PANE.h - PIVOT.fromSeam, 28.56, 'the pivot of the date board');
    near(PANE.h - LINK.l / 2, BLOCK.l, 'what the corner leaves of the hinge column');
});

test('the black block on each hinge column is the 12 by 22.56 mm piece of the hinge drawing', () => {
    const rect = cad('hinge.svg').match(/<polyline points="([^"]+)"/)[1].split(/[ ,]+/).map(Number);   // 16,53.28 4,53.28 4,30.72 16,30.72 16,53.28
    const xs = rect.filter((n, i) => i % 2 === 0), ys = rect.filter((n, i) => i % 2 === 1);
    near(Math.max(...xs) - Math.min(...xs), BLOCK.w, 'its width');
    near(Math.max(...ys) - Math.min(...ys), BLOCK.l, 'its length');
    const [date, time] = ['date', 'time'].map((row) => RECTS.find((r) => r.row === row && r.kind === 'block'));
    assert.deepEqual([date.x, date.y, date.w, date.h], [6, 0, 12, 22.56]);          // away from the seam on the date board
    assert.deepEqual([time.x, time.w, time.h], [6, 12, 22.56]);                     // and on the time board
    near(time.y, 12, 'the block of the time board starts under the link');
});

test('every screw, button and the sensor is where the drawing has its hole', () => {
    assert.deepEqual(mine('date', 'screw'), at(sheet.date, 12, 1.5));                               // 6 and 17.28
    assert.deepEqual(mine('time', 'screw'), at(sheet.time, 12, 1.5).map((y) => +(y - 45.44).toFixed(2)));   // 17.28 and 28.56
    assert.deepEqual(mine('date', 'button'), at(sheet.date, 265.365, 1.75));                        // 12.78 and 21.78
    assert.deepEqual(mine('time', 'sensor'), at(sheet.time, 265.365, 2.5).map((y) => +(y - 45.44).toFixed(2)));   // 17.28
    for (const p of BARE) assert.equal(p.x, p.kind === 'screw' ? 12 : 265.365, p.id);
    assert.deepEqual([HOLE.button, HOLE.sensor], [1.75, 2.5]);
    assert.equal(BARE.length, 7);                                                                   // four screws, two buttons, one sensor
});

test('the covers at the far ends and their holes are those of colons.scad', () => {
    const scad = cad('colons.scad'), num = (re) => +scad.match(re)[1];
    assert.equal(num(/^w=([\d.]+);/m), COVER.w);
    assert.equal(num(/switchcover\(\)[\s\S]*?cylinder\(11,d=([\d.]+)\)/), HOLE.button * 2);         // 3.5
    near(num(/switchcover\(\)[\s\S]*?h\/2-([\d.]+),-1/), (21.78 - 12.78) / 2, 'a button from the middle');   // 4.5
    assert.equal(num(/vtt9812fh\(\)[\s\S]*?cylinder\(d=([\d.]+),h=5\)/), HOLE.sensor * 2);          // 5
    assert.equal(num(/vtt9812fh\(\)[\s\S]*?cylinder\(d=([\d.]+),h=2\.8\)/), HOLE.boss * 2);         // 7
    assert.equal(num(/^led_dia=([\d.]+);/m), HOLE.colon * 2);                                       // 3.15
    assert.deepEqual([COLON.w, COLON.h], [num(/^w=([\d.]+);/m), num(/^h=revD \? ([\d.]+) :/m)]);                  // 12.0 by 34.2
    for (const row of ['date', 'time']) {
        const c = RECTS.find((r) => r.row === row && r.kind === 'cover');
        assert.deepEqual([c.x, c.y, c.w, c.h], [PANE.x1 - COVER.w, 0, COVER.w, PANE.h]);
        for (const p of BARE.filter((q) => q.row === row && q.kind !== 'screw')) near(p.x, c.x + c.w / 2, p.id + ' in the middle of its cover');
    }
});

// Not in the drawings: where the digits stand. The pane is the hinge column and ten and a half digit steps of 0.95 inch.
test('the digits fill the board between the hinge column and the cover', () => {
    near(PITCH, 0.95 * 25.4, 'the step of the digits');
    near(PANE.x0 + BLOCK.w + 10.5 * PITCH, PANE.x1, 'the hinge column and ten and a half steps');
    assert.equal(DIGITS_X0, PANE.x0 + BLOCK.w);
    const { GEO, buildLayout, COLON_W } = CLOCKFACE_CORE, mm = (h) => h * 34.2;
    near(mm(GEO.pitch), PITCH, 'the step on the face');
    near(mm(COLON_W), PITCH / 2, 'a colon takes half a step');
    for (const row of ['date', 'time']) near(mm(buildLayout([row]).W), 10 * PITCH, `the ${row} row`);
    const scad = cad('colons.scad');
    near(mm(GEO.colonTopY - GEO.colonBotY), +scad.match(/^deltaV=([\d.]+);/m)[1], 'the two dots of a colon');
});

test('the app draws this one list of parts', () => {
    const list = partList();
    assert.deepEqual(list.map((p) => p.id), ['d-scr-1', 'd-scr-2', 'd-btn-1', 'd-btn-2', 't-scr-1', 't-scr-2', 't-sensor']);
    assert.deepEqual(partList('acrylic').map((p) => p.id).slice(7), ['d-scr-3', 'd-scr-4', 't-scr-3', 't-scr-4']);   // and what the acrylic front adds
    assert.notEqual(list[0], PARTS[0]);                                    // a copy: the list of the app can be edited
    for (const p of list) assert.ok(p.x >= PANE.x0 && p.x <= PANE.x1 && p.y >= 0 && p.y <= PANE.h, p.id);
});

// ---- the drawing --------------------------------------------------------------------------------------------------
// One board as the app draws it, in a page that only keeps what is put into it. Its numbers come back in millimetres.
function board(row, opts = {}) {
    const node = (tag) => ({
        tag, attrs: {}, style: {}, children: [], heard: {},
        setAttribute(k, v) { this.attrs[k] = String(v); }, getAttribute(k) { return this.attrs[k]; },
        appendChild(c) { this.children.push(c); c.parentNode = this; return c; },
        removeChild(c) { this.children = this.children.filter((x) => x !== c); },
        addEventListener(type, f) { (this.heard[type] ||= []).push(f); },
        set innerHTML(v) { this.children = []; }, set textContent(v) { this.text = String(v); },
    });
    globalThis.document = { createElementNS: (ns, tag) => node(tag) };
    const holder = node('div'), face = createClockFaceSVG(holder, { rows: [row], hardware: true, ...opts });
    const [vx, vy, vw, vh] = holder.children[0].attrs.viewBox.split(' ').map(Number), k = (PANE.x1 - PANE.x0) / vw;
    const layer = (name) => holder.children[0].children.find((c) => c.attrs.class === 'cf-' + name);
    const all = (n, tag, out = []) => { if (n.tag === tag) out.push(n); for (const c of n.children) all(c, tag, out); return out; };
    const mm = (n) => ({ n, x: PANE.x0 + (+n.attrs.cx - vx) * k, y: (+n.attrs.cy - vy) * k, r: +n.attrs.r * k });
    const box = (n) => [PANE.x0 + (+n.attrs.x - vx) * k, (+n.attrs.y - vy) * k, +n.attrs.width * k, +n.attrs.height * k].map((v) => +v.toFixed(6));
    const solid = (kind) => all(layer('body'), 'rect').filter((r) => r.attrs.class === 'cf-' + kind).map(box);
    const lamps = () => all(layer('crisp'), 'circle').map(mm);
    const x = (v) => PANE.x0 + (v - vx) * k, y = (v) => (v - vy) * k;
    /// An outline of the drawing, as its steps in mm.
    const outline = (name) => steps(layer(name).attrs.d).map(([op, ...n]) => (op === 'A' ? ['A', n[0] * k, n[1], x(n[2]), y(n[3])] : op === 'Z' ? ['Z'] : [op, x(n[0]), y(n[1])]));
    return { face, layer, outline, solid, all, mm, lamps, shape: [vw * k, vh * k], x, y, get svg() { return holder.children[0]; }, get parts() { return layer('hw'); }, get body() { return layer('body'); } };
}
const has = (list, x, y, r) => list.some((c) => Math.abs(c.x - x) < 1e-6 && Math.abs(c.y - y) < 1e-6 && Math.abs(c.r - r) < 1e-6);
test('a board on the screen has the shape of the real one, and its digits start at the hinge column', () => {
    for (const row of ['date', 'time']) {
        const b = board(row);
        near(b.shape[0], PANE.x1 - PANE.x0, 'the length of the ' + row + ' board');
        near(b.shape[1], PANE.h, 'its height');
        near(b.x(0), DIGITS_X0, 'where the first digit starts');
        near(b.y(0.5), PANE.h / 2, 'the middle of the digits is the middle of the board');
    }
});

test('each board carries its block, its cover, its screws, and its buttons or its sensor', () => {
    for (const row of ['date', 'time']) {
        const b = board(row), round = b.all(b.parts, 'circle').map(b.mm), own = BARE.filter((p) => p.row === row);
        for (const p of own) {
            if (p.kind === 'screw') assert.ok(has(round, p.x, p.y, HEAD.r), p.id + ' has its head');
            if (p.kind === 'button') assert.ok(has(round, p.x, p.y, HOLE.button), p.id + ' fills its hole');
            if (p.kind === 'sensor') assert.ok(has(round, p.x, p.y, HOLE.sensor), p.id + ' shows in its window');
        }
        // Nothing round is drawn where the clock has nothing.
        for (const c of round) assert.ok(own.some((p) => Math.abs(p.x - c.x) < 1e-6 && Math.abs(p.y - c.y) < 1e-6), `${row}: a circle at ${c.x.toFixed(2)}, ${c.y.toFixed(2)}`);
        assert.equal(b.all(b.parts, 'polygon').length, 2, 'a hex socket in each of the two screws');
        // The block of the hinge and the cover are solid parts, of the sizes in the drawings.
        for (const kind of ['block', 'cover']) { const r = RECTS.find((q) => q.row === row && q.kind === kind); assert.deepEqual(b.solid(kind), [[r.x, r.y, r.w, r.h].map((v) => +v.toFixed(6))], kind); }
    }
});

test('the head of a screw is that of an M3 button head, and the pins of the link are two more of them', () => {
    assert.ok(HEAD.r > HOLE.screw && HEAD.r * 2 < BLOCK.w / 2 + 1, 'wider than its hole, and well inside the 12 mm column');
    near(HEAD.hex * Math.cos(Math.PI / 6), 1, 'a 2 mm hex socket');
    const app = readFileSync(new URL('../js/app-controller.js', import.meta.url), 'utf8');
    assert.equal((app.match(/const pd = 2 \* HEAD\.r \* k\b/g) || []).length, 3, 'entry, header and FACE size their pins from the head');
    assert.doesNotMatch(app, /3\.2 \* k\b/);
});

// The date board hangs upside down when the clock is folded: the photographs show each decimal point at the top left
// of its digit. The drawing of a board is in that frame, so there the lamp is, whichever way the board is turned.
test('a decimal point is a lamp of its digit: top left on the date board, bottom right on the time board', () => {
    const cell = (i) => [DIGITS_X0 + i * PITCH, DIGITS_X0 + (i + 1) * PITCH], within = (c, i) => c.x > cell(i)[0] && c.x < cell(i)[1];
    const date = board('date'), ghosts = date.lamps();
    assert.equal(ghosts.length, 10);
    for (const [i, c] of ghosts.entries()) assert.ok(within(c, i) && c.y < PANE.h / 2 && c.x < cell(i)[0] + PITCH / 2 && +c.n.attrs.opacity > 0, 'digit ' + i);
    const time = board('time').lamps().filter((c) => Math.abs(c.r - date.lamps()[0].r) < 1e-9);
    assert.equal(time.length, 9);
    for (const c of time) assert.ok(c.y > PANE.h / 2 && +c.n.attrs.opacity > 0);
    // Folded, mk4-date lights the lamp of the digit AFTER the point (main.c: buffer[9 - dp_pos]): it is between the same
    // two digits, at the top. After the last digit there is no lamp.
    const show = (b, text) => { b.face.applyDeviceFrame({ dateRow: text, time: null }); return b.lamps().map((c, n) => (+c.n.attrs.opacity > 0.6 ? n : -1)).filter((n) => n >= 0); };
    assert.deepEqual(show(board('date'), '12.3'), [2]);
    assert.deepEqual(show(board('date'), '0123456789.'), []);
    // Open, the board is turned: digit i is in place 9 - i and the lamp is its own.
    assert.deepEqual(show(board('date', { inverted: true }), '12.3'), [8]);
    assert.deepEqual(show(board('date', { inverted: true }), '0123456789.'), [0]);
});

test('the date face lights the lamps that the date board lights, whatever the text says', () => {
    const none = () => new Array(10).fill(0), dark = () => new Array(10).fill(false);
    const folded = { byte: none(), dp: dark() }, open = { byte: none(), dp: dark() };
    folded.byte[2] = 0x49; folded.dp[4] = true; open.byte[7] = 0x7f;
    const frame = { dateRow: '88.88888888', dateLamps: [folded, open], time: null };
    for (const [inverted, want] of [[false, folded], [true, open]]) {
        const { face, lamps } = board('date', { inverted });
        face.applyDeviceFrame(frame);
        assert.deepEqual(lamps().map((c) => +c.n.attrs.opacity > 0.6), want.dp, 'the points');
        assert.deepEqual(face.computeField(frame).map((c) => c.segs.reduce((b, on, i) => b | on << i, 0)), want.byte, 'the segments');
    }
});

// The date board lays a row out by the switch in the hinge when the row comes, and shows it later. dateRows has the numbers of the
// last row that came and of the one that is lit.
test('a clock that is folded keeps its row as it is lit, until the next one is shown', () => {
    const lit = (n) => ({ byte: new Array(10).fill(n), dp: new Array(10).fill(false) }), FOLDED = 0x49, OPEN = 0x7f;
    const start = (inverted, came = 7, shown = came) => {
        const { face } = board('date', { inverted }); let frame;
        const show = (laid, lit_) => { frame = { dateRow: '', dateLamps: [lit(FOLDED), lit(OPEN)], dateRows: laid == null ? null : { laid, lit: lit_ }, time: null }; face.applyDeviceFrame(frame); return pose(); };
        const pose = () => ({ [FOLDED]: 'folded', [OPEN]: 'open' }[face.computeField(frame)[0].segs.reduce((b, on, i) => b | on << i, 0)]);
        show(came, shown);
        return { face, show, pose };
    };
    let c = start(false); c.face.turn(true);
    assert.deepEqual([c.pose(), c.show(7, 7), c.show(8, 7), c.show(8, 8)], ['folded', 'folded', 'folded', 'open'], 'opened: the next row stands right');
    c = start(true); c.face.turn(false);
    assert.deepEqual([c.show(7, 7), c.show(8, 7), c.show(8, 8)], ['open', 'open', 'folded'], 'folded');
    c = start(true, 8, 7); c.face.turn(false);
    assert.deepEqual([c.show(8, 7), c.show(8, 8), c.show(9, 8), c.show(9, 9)], ['open', 'open', 'open', 'folded'], 'the next row had come already');
    c = start(true); c.face.turn(false); c.show(8, 7); c.face.turn(true);
    assert.deepEqual([c.show(8, 7), c.show(8, 8), c.show(9, 9)], ['open', 'folded', 'open'], 'and turned back');
    c = start(true); c.face.turn(false); c.face.setInverted(false);
    assert.equal(c.show(7, 7), 'open', 'to be laid out on the page again changes nothing');
    c = start(true); c.face.setInverted(false);
    assert.equal(c.show(7, 7), 'folded', 'a clock that is only drawn in another pose was not turned');
    c = start(true); c.face.turn(false);
    assert.equal(c.show(null), 'folded', 'where no row comes, none is waited for');
});

test('a drawn button passes its press and its release on, and a finger can hit it', () => {
    const said = [], tell = (word) => (id) => said.push(word + ' ' + id);
    const b = board('date', { onButton: tell('click'), onButtonDown: tell('down'), onButtonUp: tell('up') });
    const hit = b.all(b.parts, 'circle').filter((c) => c.heard.pointerdown);
    assert.equal(hit.length, 2);
    hit[0].heard.pointerdown[0]({ stopPropagation() {} });
    hit[0].heard.pointerup[0]({});
    assert.deepEqual(said, ['down d-btn-1', 'up d-btn-1']);
    const r = b.mm(hit[0]).r, apart = PARTS[3].y - PARTS[2].y;
    assert.ok(r >= 4 && 2 * r <= apart, `a target of ${r} mm, and the two do not overlap`);
    // The small clock in the header shows the buttons and does nothing with them.
    assert.equal(board('date').all(board('date').parts, 'circle').filter((c) => c.heard.pointerdown).length, 0);
});

// The front of the clock is its parts: a black package for each digit (24.0 by 34.0 mm in the data sheet of the
// KYX-1106), a printed cover for each colon, and thin seams between them.
test('each digit has its own package and each colon its cover, under the lamps', () => {
    for (const row of ['date', 'time']) {
        const b = board(row), modules = b.solid('module'), colons = b.solid('colon');
        assert.deepEqual([modules.length, colons.length], row === 'date' ? [10, 0] : [9, 2]);
        for (const [x, y, w, h] of [...modules, ...colons]) near(y + h / 2, PANE.h / 2, 'centred across the board');
        for (const [x, y, w, h] of modules) assert.deepEqual([w, h], [MODULE.w, MODULE.h]);
        for (const [x, y, w, h] of colons) assert.deepEqual([w, h], [COLON.w, COLON.h]);
        // Side by side from the hinge column to the cover, each in the middle of its step, none over another.
        const row10 = [...modules, ...colons].sort((p, q) => p[0] - q[0]);
        let at = DIGITS_X0;
        for (const [x, y, w] of row10) { const step = w > COLON.w ? PITCH : PITCH / 2; near(x + w / 2, at + step / 2, 'the middle of its step'); at += step; }
        near(at, DIGITS_X0 + 10 * PITCH, 'ten steps of digits');
        const order = b.svg.children.map((c) => c.attrs.class);
        assert.ok(order.indexOf('cf-body') < order.indexOf('cf-glow') && order.indexOf('cf-crisp') < order.indexOf('cf-hw'), order.join(' '));
    }
});

// The light is over the top left of the page. A date board that is turned (the clock is open) keeps it there.
test('the light falls from the top left, whichever way a board is turned', () => {
    const b = board('date'), grad = (tag, cls) => b.all(b.svg, tag).find((g) => g.attrs.class === cls).attrs;
    const head = () => [+grad('radialGradient', 'cf-head').fx, +grad('radialGradient', 'cf-head').fy], face = () => +grad('linearGradient', 'cf-face').y1 < +grad('linearGradient', 'cf-face').y2;
    assert.ok(head()[0] < 0.5 && head()[1] < 0.5 && face());
    b.face.setInverted(true);
    assert.ok(head()[0] > 0.5 && head()[1] > 0.5 && !face());
    b.face.setInverted(false);
    assert.ok(head()[0] < 0.5 && head()[1] < 0.5 && face());
});

// ---- the acrylic front --------------------------------------------------------------------------------------------
// mitxela's acrylic case (cad/acrylic-case): a sheet of 3 mm smoked acrylic on each board, and a link cut from the
// same sheet. Not every clock has it, so a face is drawn with it or without.
test('the acrylic front is the sheet of the drawing, with two more screws at the far end of each board', () => {
    const own = (row) => SHEET[row].slice(0, -1), last = (row) => sheet[row].steps.at(-1);
    alike(own('date'), sheet.date.steps.slice(0, -1), 'the date sheet');
    const lower = sheet.time.steps.map((s) => [...s.slice(0, -1), s.at(-1) - 45.44]);                // the time pane is drawn 45.44 mm down
    alike(own('time'), lower.slice(0, -1), 'the time sheet');
    for (const row of ['date', 'time']) {
        assert.deepEqual([SHEET[row].at(-1), last(row).slice(1)], [['Z'], sheet[row].steps[0].slice(1)], 'the drawing ends where it began');
        for (const p of PARTS.filter((q) => q.row === row && q.front)) assert.deepEqual([p.kind, p.front, p.x], ['screw', 'acrylic', 265.365], p.id);
    }
    assert.deepEqual(mine('date', 'screw', 'acrylic'), at(sheet.date, 265.365, 1.5));                                   // 5.78 and 28.78
    assert.deepEqual(mine('time', 'screw', 'acrylic'), at(sheet.time, 265.365, 1.5).map((y) => +(y - 45.44).toFixed(2)));   // 6.53 and 28.03
});

test('a board with the acrylic front is drawn under its sheet, with the four screws that hold it', () => {
    for (const row of ['date', 'time']) {
        const b = board(row, { front: 'acrylic' });
        // From the back: the digits, the smoked sheet, the outlines of the lamps, the lamps, what the sheet reflects, and the screws.
        assert.deepEqual(b.svg.children.map((c) => c.attrs.class).filter((c) => c !== 'cf-bg' && c), ['cf-body', 'cf-sheet', 'cf-ghost', 'cf-glow', 'cf-crisp', 'cf-sheen', 'cf-hw']);
        for (const name of ['sheet', 'sheen']) alike(b.outline(name), SHEET[row], `the ${name} of the ${row} board`);
        // The block of the hinge and the printed cover are parts of the bare clock: the sheet lies where they were.
        assert.deepEqual([b.solid('module').length + b.solid('colon').length, b.solid('block').length, b.solid('cover').length], [row === 'date' ? 10 : 11, 0, 0]);
        const heads = b.all(b.parts, 'circle').map(b.mm).filter((c) => Math.abs(c.r - HEAD.r) < 1e-6), screws = PARTS.filter((p) => p.row === row && p.kind === 'screw');
        assert.equal(heads.length, 4);
        for (const p of screws) assert.ok(has(heads, p.x, p.y, HEAD.r), p.id);
        // What the sheet reflects is not in the way of a finger on a button.
        assert.equal(b.layer('sheen').style.pointerEvents, 'none');
    }
});

test('the front can be taken off and put back, and the light on it stays at the top left', () => {
    const b = board('date'), fronted = () => !!b.layer('sheet');
    assert.equal(fronted(), false, 'a face is bare until it is told of the front');
    b.face.setFront('acrylic');
    assert.equal(fronted(), true);
    const gloss = () => b.all(b.svg, 'linearGradient').find((g) => g.attrs.class === 'cf-gloss').attrs, lit = () => +gloss().y1 < +gloss().y2;
    assert.equal(lit(), true);
    b.face.setInverted(true);
    assert.equal(lit(), false, 'the board is turned: the gloss is at its own lower edge, which is up');
    b.face.setFront('bare');
    assert.deepEqual([fronted(), b.solid('block').length, b.solid('cover').length], [false, 1, 1]);
});

// Smoked acrylic takes the grey of the diffusers away: behind it a segment that is off is almost black.
test('behind the smoked front a segment that is off has its own, darker colour', () => {
    const colours = { ledDim: '#777777', ledDimSmoked: '#111111' };
    const off = (b) => { b.face.applyDeviceFrame({ dateRow: '', time: null }); return [...new Set([...b.all(b.layer('crisp'), 'polygon'), ...b.all(b.layer('crisp'), 'circle')].map((n) => n.attrs.fill))]; };
    assert.deepEqual(off(board('date', { tokens: colours })), ['#777777']);
    assert.deepEqual(off(board('date', { tokens: colours, front: 'acrylic' })), ['#111111']);
    const b = board('date', { tokens: colours });
    b.face.setFront('acrylic');
    assert.deepEqual(off(b), ['#111111']);
});

// Through the smoke a lamp that is off is seen only as a faint outline, and the face of a digit is flat black: the
// light of the room is on the sheet, not on the parts behind it.
test('behind the smoked front each lamp has a faint outline, and the faces of the digits are flat', () => {
    for (const row of ['date', 'time']) {
        const b = board(row, { front: 'acrylic' }), ghost = b.layer('ghost'), lines = [...b.all(ghost, 'polygon'), ...b.all(ghost, 'circle')];
        const digits = row === 'date' ? 10 : 9, colons = row === 'date' ? 0 : 2;
        assert.deepEqual([b.all(ghost, 'polygon').length, b.all(ghost, 'circle').length], [7 * digits, digits + 2 * colons]);
        for (const n of lines) assert.ok(n.attrs.fill === 'none' && n.style.stroke && +n.attrs['stroke-width'] > 0, 'a line, with nothing in it');
        assert.equal(ghost.style.pointerEvents, 'none');
        // Each outline is that of its lamp.
        const shape = (n) => n.attrs.points || [n.attrs.cx, n.attrs.cy, n.attrs.r].join(' '), lamps = [...b.all(b.layer('crisp'), 'polygon'), ...b.all(b.layer('crisp'), 'circle')];
        assert.deepEqual(lines.map(shape).sort(), lamps.map(shape).sort());
        for (const r of b.all(b.body, 'rect').filter((q) => q.attrs.class === 'cf-module')) assert.doesNotMatch(r.style.fill, /url\(/, 'no light on a face behind the smoke');
        const bare = board(row);
        assert.equal(bare.layer('ghost'), undefined, 'the bare clock has no outlines: its lamps are grey');
        for (const r of bare.all(bare.body, 'rect').filter((q) => q.attrs.class === 'cf-module')) assert.match(r.style.fill, /url\(#cf-face/);
    }
});
