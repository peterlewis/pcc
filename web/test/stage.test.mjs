// The stage: the clock alone, above the whole page. The page opens here.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { setTime, startApp, until, withSim } from './app.mjs';
import { all, has, name, one, show, words } from './markup.mjs';
import * as ASTRO from '../js/astro-fw.js';
import { DROPS, OWN, backdrop, sky } from '../js/backdrops.js';
import { barLevel, mapBox, stageFold, stageRest } from '../js/stage-measures.js';

const board = { W: 265.365, H: 34.56 }, near = (a, b, what) => assert.ok(Math.abs(a - b) < 0.01, `${what}: ${a} is not ${b}`);
/// An element that keeps what the code gives it, and writes down in `log` how it is moved.
const part = (name, log = []) => ({
    style: { setProperty(k, v) { this[k] = v; }, removeProperty(k) { delete this[k]; } }, dataset: {}, focus() { document.activeElement = this; },
    animate(frames, opts) { const move = { name, frames, opts, finished: Promise.resolve(), cancel() { move.ended = true; } }; log.push(move); return move; },
});
const PARTS = ['stage', 'stageRoom', 'stageWall', 'stageFloor', 'stageSpill', 'stageShade', 'stageClock', 'foldStage', 'timeHalf', 'dateHalf', 'linkWrap', 'linkPlate', 'pinTop', 'pinBot'];
/// The app on its stage, with these parts in the page.
async function onStage(opts = {}) {
    const app = await startApp({ pccd: false, entry: 'stage', ...opts }), log = [];
    for (const name of PARTS) app.els[name] = part(name, log);
    app.dressStage(); app.layStage();
    return Object.assign(app, { log });
}
const stage = (app) => one(show(app), '.stage');
/// A moment on 21 June 2027 at which the sun is `el` degrees over Greenwich, before noon.
function sunAt(el) {
    let lo = Date.UTC(2027, 5, 21, 0), hi = Date.UTC(2027, 5, 21, 12);
    while (hi - lo > 1000) { const mid = (lo + hi) / 2; if (ASTRO.sunPos(mid, 51.4779, -0.0015).el < el) lo = mid; else hi = mid; }
    return hi;
}
const at = (t, ms) => { setTime(ms); t.after(() => setTime(null)); };

test('the page opens on the stage, also with reduced motion', async () => {
    const app = await startApp({ pccd: false, entry: 'stage' });
    assert.equal(app.reduced, true);
    assert.deepEqual([app.state.phase, app.rv().stageUp, app.rv().stageState], ['stage', true, 'up']);
    assert.equal(all(show(app), '.app__frame').length, 0, 'the app is inert');
    const skip = await startApp({ pccd: false });
    assert.deepEqual([skip.state.phase, skip.rv().stageUp, skip.rv().stageState], ['app', false, 'down']);
    assert.equal(all(show(skip), '.stage').length, 0, 'the stage is inert');
    assert.match(readFileSync(new URL('../js/app-controller.js', import.meta.url), 'utf8'), /const PROPS = \{[^}]*entry: 'stage' \}/);
});

test('kept choices that are not ours give SKY, the first colour of your own, and a stacked clock', async () => {
    const own = (app) => [app.state.stageDrop, app.state.stageOwn, app.state.stagePose], first = ['sky', OWN, 'stacked'];
    assert.equal(OWN, '#3a4a3f');
    for (const local of [{}, { 'pccweb.stageDrop': 'purple' }, { 'pccweb.stageOwn': 'red' }, { 'pccweb.stageOwn': '#12' }, { 'pccweb.stagePose': 'up' }, null]) {
        assert.deepEqual(own(await startApp({ pccd: false, entry: 'stage', local })), first, JSON.stringify(local));
    }
    assert.deepEqual(own(await startApp({ pccd: false, entry: 'stage', local: { 'pccweb.stageDrop': 'own', 'pccweb.stageOwn': '#a0b0c0', 'pccweb.stagePose': 'flat' } })), ['own', '#a0b0c0', 'flat']);
});

test('the sky of the stage is that of the place and the time of the page', async (t) => {
    const ms = sunAt(25.3); at(t, ms);
    const app = await onStage(), height = (when) => ASTRO.sunPos(when, 51.4779, -0.0015).el, wall = () => app.els.stage.style['--wall-a'];
    assert.match(app.rv().stageSun, /^SUN 25\.\d° OVER THE HORIZON$/);
    const s = sky(height(ms)), style = app.els.stage.style;
    assert.deepEqual(['wall-a', 'wall-b', 'floor-a', 'floor-b', 'lamp', 'gloss', 'spill-a', 'shade-a'].map((k) => style['--' + k]),
        [s.wallA, s.wallB, s.floorA, s.floorB, s.lamp, s.gloss, `rgba(255,59,46,${s.spill})`, s.shade]);
    assert.equal(app.rv().stageTone, s.tone);
    // It is read once a minute.
    const later = sunAt(4), was = wall();
    app._dressed.at = later - 59000; setTime(later); app.frame(); assert.equal(wall(), was, 'not before a minute is over');
    app._dressed.at = later - 60000; app.frame(); assert.equal(wall(), sky(height(later)).wallA);
    // REVIEW has the time of its playhead, and the recorded place.
    app._reviewing = true; app._review = { playT: sunAt(10) / 1000 }; app.session.S.fix = { ...app.session.S.fix, valid: true, lat: 51.4779, lon: -0.0015 };
    app.dressStage(); assert.equal(wall(), sky(height(app.viewNowMs())).wallA); near(height(app.viewNowMs()), 10, 'the playhead');
    app._reviewing = false;
    // No place, no sky. The page sees at once that it has one, or none.
    app.here = { ...app.here, src: 'none' }; app.frame();
    assert.deepEqual([app.rv().stageSun, wall()], ['SKY: NO FIX', backdrop('ink').wallA]);
});

test('in REVIEW the sky follows each minute of the playhead, however fast it runs', async (t) => {
    let now = Date.UTC(2027, 5, 21, 12); at(t, now);
    const app = await onStage(), wall = () => app.els.stage.style['--wall-a'], dress = app.dressStage; let dressed = 0; app.dressStage = function () { dressed++; dress.call(this); };
    const colour = (when) => sky(ASTRO.sunPos(when, 51.4779, -0.0015).el).wallA, from = sunAt(0.7);
    app._reviewing = app._reviewPlaying = true; app._review = { playT: from / 1000 }; app.session.S.fix = { ...app.session.S.fix, valid: true, lat: 51.4779, lon: -0.0015 };
    app.frame(); dressed = 0; const first = wall();
    // 120 times as fast as time: 59 s of the computer are nearly two hours of the recording.
    for (let i = 0; i < 590; i++) { setTime(now += 100); app._review.playT += 12; app.frame(); }
    const shown = app.viewNowMs(); assert.equal(shown - from, 7080e3);
    assert.ok([0, 12, 24, 36, 48].some((s) => wall() === colour(shown - s * 1000)), 'the sky is less than a minute old'); assert.notEqual(wall(), first);
    const says = +app.rv().stageSun.match(/^SUN (\d+\.\d)° OVER THE HORIZON$/)[1], high = ASTRO.sunPos(shown, 51.4779, -0.0015).el;
    assert.ok(Math.abs(says - high) < 0.3, `it says ${says}°, and the sun is ${high}° high`);
    assert.equal(dressed, 118, 'once for each minute of the recording');
    // Paused, its time stands still, and so does the sky.
    dressed = 0; app._reviewPlaying = false; setTime(now += 600e3); app.frame(); assert.equal(dressed, 0);
    app._reviewing = false; app.frame(); assert.equal(wall(), colour(now), 'and after REVIEW it is the sky of now');
});

test('the sky of the stage at a pole, and at a place that is not a number', async (t) => {
    const app = await onStage(); t.after(() => setTime(null));
    const colours = () => Object.entries(app.els.stage.style).filter(([k, v]) => k.startsWith('--') && typeof v === 'string');
    const real = (what) => { assert.equal(colours().length, 8); for (const [k, v] of colours()) assert.doesNotMatch(v, /NaN|undefined|Infinity/, `${what}: ${k}`); };
    for (const month of [2, 5, 8, 11]) for (const lat of [90, -90]) {
        setTime(Date.UTC(2027, month, 21, 12)); app.here = { ...app.here, lat, lon: 0, src: 'device' }; app.dressStage();
        real(`${lat}, month ${month}`);
        assert.match(app.rv().stageSun, /^SUN \d+\.\d° (OVER|UNDER) THE HORIZON$/);
    }
    app.here = { ...app.here, lat: NaN }; app.dressStage(); real('no number');
    assert.deepEqual([app.rv().stageSun, app.els.stage.style['--wall-a']], ['SKY: NO FIX', backdrop('ink').wallA]);
});

test('the frame of the browser reaches the stage', async (t) => {
    const now = Date.UTC(2027, 5, 21, 12); at(t, now);
    const app = await onStage(); app.nextFrame(); assert.equal(app.state.barRest, false);
    setTime(now + 3001); app.nextFrame();
    assert.equal(app.state.barRest, true);
});

// The rig of the stage lies ready while the app is open, and nobody sees it.
test('the clock of the stage is painted while the stage is seen, and once before it comes up. The clock on FACE is not, behind it', async (t) => {
    const app = await withSim(t), painted = new Set();
    const seen = (act) => { painted.clear(); act(); return [...painted].sort(); };
    const face = (k) => new Proxy({}, { get: (_, call) => (['applyDeviceFrame', 'render', 'setSegField'].includes(call) ? () => painted.add(k) : call === 'computeField' ? () => ({}) : call === 'segGeometry' ? () => ({ els: [] }) : typeof call === 'string' && !call.startsWith('_') ? () => {} : undefined), set: () => true });
    app.faces = Object.fromEntries(['entryDate', 'entryTime', 'dispDate', 'dispTime'].map((k) => [k, face(k)]));
    app.emu.cuckooActive = () => true;
    const painters = { frame: () => app.nextFrame(), emulator: () => app.paintEmuFrame(), 'wall time': () => app.paintFaceAt(Date.now()), cuckoo: () => app.driveCuckoo({}) };
    for (const [what, paint] of Object.entries(painters)) {
        assert.deepEqual(seen(paint), what === 'cuckoo' ? ['dispTime'] : ['dispDate', 'dispTime'], 'in the app: ' + what);
    }
    assert.deepEqual(seen(() => app.toStage()), ['entryDate', 'entryTime'], 'once before the page shows it');
    for (const [what, paint] of Object.entries(painters)) assert.deepEqual(seen(paint), what === 'cuckoo' ? ['entryTime'] : ['entryDate', 'entryTime'], 'on the stage: ' + what);
    assert.deepEqual(seen(() => app.jumpToApp()).filter((k) => k.startsWith('disp')), ['dispDate', 'dispTime'], 'and the clock on FACE before the page shows it');
});

test('no text on the stage has a coordinate', async () => {
    for (const drop of ['sky', 'ink']) {
        const app = await onStage({ local: { 'pccweb.stageDrop': drop } }), text = words(stage(app));
        assert.match(text, /PRECISION CLOCK COMPANION BETA/);
        assert.doesNotMatch(text, /\d+\.\d{2,}|51\.?4|0\.00/);
    }
});

test('SIMULATION and REVIEW stay named on the stage, beside the bar', async () => {
    const app = await startApp({ pccd: false, entry: 'stage' }), badge = () => all(stage(app), '.stage__badge').map(words);
    assert.deepEqual([app.rv().stageBadge, badge()], ['', []], 'Standby');
    app.setSim(true);
    assert.deepEqual([app.rv().stageBadge, badge()], ['SIMULATION', ['SIMULATION']]);
    app._reviewing = true;
    assert.deepEqual(badge(), ['REVIEW']);
    assert.equal(all(one(stage(app), '.stage__bar'), '.stage__badge').length, 0);
    app._reviewing = false;
});

test('the clock of the stage is a picture, and a click on it does not open', async () => {
    const app = await onStage(), clock = one(stage(app), '.stage__clock');
    assert.deepEqual([clock.getAttribute('role'), clock.getAttribute('aria-label')], ['img', app.faceSays()]);
    clock.fire('click');
    assert.equal(app.state.phase, 'stage');
});

test('Enter opens from the stage and leaves a key alone that has the focus. Esc opens from anywhere', async () => {
    const cases = [['Enter', 'SECTION', 'app'], [' ', 'SECTION', 'app'], ['Enter', 'BUTTON', 'stage'], [' ', 'BUTTON', 'stage'], ['Enter', 'INPUT', 'stage'], ['Escape', 'SECTION', 'app'], ['Escape', 'BUTTON', 'app'], ['1', 'SECTION', 'stage']];
    for (const [key, tagName, phase] of cases) {
        const app = await onStage(); let taken = false;
        app.onKey({ key, target: { tagName }, preventDefault() { taken = true; } });
        assert.deepEqual([app.state.phase, taken], [phase, phase === 'app'], `${key} on ${tagName}`);
    }
});

test('the clock of the stage is laid again when the window changes', async () => {
    const app = await onStage();
    for (const [w, h] of [[1280, 800], [390, 844], [844, 390]]) {
        window.innerWidth = w; window.innerHeight = h; app.handleResize();
        const rest = stageRest(w, h, board, 'stacked');
        for (const side of ['x', 'y', 'w', 'h']) near(app.rig[side], rest.clock[side], `${w} by ${h}: ${side}`);
        assert.deepEqual([app.els.stageWall.style.height, app.els.stageFloor.style.top], [rest.horizon + 'px', rest.horizon + 'px']);
        assert.equal(app.els.stageShade.style.top, Math.round(rest.shade.y) + 'px');
    }
    app.setState({ phase: 'leaving' }); app.handleResize();
    assert.equal(app.state.phase, 'app', 'the clock that is on its way is there at once');
});

// A phone says how far its notch and its home indicator come into the page. The browser gives that to a style only.
// Upright, a side inset changes the fold and the clock at rest in both poses. On its side, only the clock at rest that is flat.
for (const [w, h] of [[844, 390], [390, 844]]) test(`the stage keeps clear of the notch of a phone, ${w} by ${h}`, async (t) => {
    const app = await onStage(), safe = { top: 0, right: 0, bottom: 21, left: 47 }, { createElement } = document, css = globalThis.getComputedStyle, probes = []; let read = 0;
    t.after(() => { document.createElement = createElement; delete document.body; globalThis.getComputedStyle = css; });
    document.createElement = () => ({ style: {} }); document.body = { appendChild: (el) => probes.push(el) };
    globalThis.getComputedStyle = (el) => (probes.includes(el) ? (read++, { paddingTop: safe.top + 'px', paddingRight: safe.right + 'px', paddingBottom: safe.bottom + 'px', paddingLeft: safe.left + 'px' }) : css(el));
    window.innerWidth = w; window.innerHeight = h; app.els.stageBar = bar([999, 999, 55, 55]);
    const lies = (box, what) => { for (const side of ['x', 'y', 'w', 'h']) near(app.rig[side], box[side], what + ', ' + side); };
    app.state.stagePose = 'flat'; app.handleResize();
    const rest = stageRest(w, h, board, 'flat', safe); lies(rest.clock, 'at rest'); assert.ok(app.rig.x >= 47 - 1e-9);
    assert.equal(read, 1, 'read once for a layout');
    for (const side of ['top', 'right', 'bottom', 'left']) assert.ok(probes[0].style.cssText.includes(`padding-${side}:env(safe-area-inset-${side})`), side);
    assert.equal(app.els.stageShade.style.left, Math.round(rest.shade.x) + 'px');
    assert.deepEqual(app.foldAt, stageFold(w, h, board, safe), 'the fold too');
    assert.deepEqual([app.rv().barFit, app.els.stageBar.style.bottom], [2, '21px'], 'and the bar');
    // The phone is turned: one probe, read again.
    Object.assign(safe, { left: 0, right: 47, bottom: 0 }); app.handleResize();
    lies(stageRest(w, h, board, 'flat', safe).clock, 'turned'); assert.deepEqual([probes.length, read, app.els.stageBar.style.bottom], [1, 2, '']);
    // The clock grows from the fold to its rest inside the same box.
    app.canAnimate = () => true; app.props.foldTempo = 40; await app.setStagePose('stacked'); lies(stageRest(w, h, board, 'stacked', safe).clock, 'stacked');
    const last = app.log.findLast((a) => a.name === 'stageClock').frames, fold = stageFold(w, h, board, safe).stacked;
    assert.equal(last[1].transform, mapBox(fold, fold, stageRest(w, h, board, 'stacked', safe).clock));
});

test('layRig lays both poses', async () => {
    const app = await onStage(), k = 2, W = app.MM.W * k, H = app.MM.H * k, E = app.els, calls = [];
    app.faces = { entryDate: { turn: (open) => calls.push(['turn', open]), setInverted: (open) => calls.push(['stand', open]), resize() {}, render() {} } };
    app.layRig({ pose: 'stacked', k, x: 10, y: 20 });
    assert.deepEqual(app.rig, { pose: 'stacked', k, x: 10, y: 20, w: W, h: 2 * H });
    assert.deepEqual([E.dateHalf.style.top, E.dateHalf.style.transform, E.linkWrap.style.transform || '', E.foldStage.style.left, E.foldStage.style.top], [-H + 'px', '', '', '0px', H + 'px']);
    app.layRig({ pose: 'flat', k, x: 10, y: 20 });
    assert.deepEqual(app.rig, { pose: 'flat', k, x: 10, y: 20, w: 2 * W, h: H });
    assert.deepEqual([E.dateHalf.style.transform, E.linkWrap.style.transform, E.linkWrap.style['--link-turn'], E.foldStage.style.left, E.foldStage.style.top], ['rotate(-90deg)', 'rotate(-90deg)', '-90deg', W + 'px', '0px']);
    assert.deepEqual(['left', 'top', 'width', 'height'].map((side) => E.stageClock.style[side]), ['10px', '20px', 2 * W + 'px', H + 'px']);
    assert.deepEqual(calls, [['stand', false], ['turn', true]]);
    // On a stage for the fold both poses have the hinge in one place.
    const fold = stageFold(1280, 800, board), hinge = () => [app.rig.x + parseFloat(E.foldStage.style.left), app.rig.y + parseFloat(E.foldStage.style.top)], places = [];
    for (const pose of ['stacked', 'flat']) { app.layRig({ pose, k: fold.k, ...{ x: fold[pose].x, y: fold[pose].y } }); places.push(hinge()); }
    for (const [x, y] of places) { near(x, fold.hinge.x, 'hinge, across'); near(y, fold.hinge.y, 'hinge, down'); near(y + fold.k * board.H, fold.base, 'the time board stands on the floor'); }
});

// The date board reads its two buttons by the switch in the hinge (Buttons in date-board.js).
test('the clock\'s own buttons go by the pose of the stage while it is up', async () => {
    const app = await onStage({ local: { 'pccweb.facePose': 'stacked' } }), told = [], turn = app.emu.turn;
    app.emu.turn = (folded) => { told.push(folded); turn(folded); };
    const press = () => { told.length = 0; for (const id of ['d-btn-1', 'd-btn-2']) { app.onFaceButtonDown(id); app.onFaceButtonUp(id); } return told; };
    assert.deepEqual(press(), [true, true], 'stacked');
    await app.setStagePose('flat');
    assert.deepEqual([app.rig.pose, press()], ['flat', [false, false]], 'flat, and the clock on FACE is stacked');
    await app.openStage();
    assert.deepEqual([app.state.phase, press()], ['app', [true, true]], 'on FACE');
});

// ---- the bar
const keys = (app) => all(one(stage(app), '.stage__bar'), 'button'), key = (app, label) => keys(app).find((b) => name(b) === label);
/// A bar in the page. It is `heights[n]` px high at the level n. `over`: the pointer is on it. `inside`: the element in it that has the focus.
const bar = (heights = [89, 89, 89, 55]) => ({ ...part('bar'), get offsetHeight() { return heights[+this.dataset.fit]; }, over: false, inside: null, matches(q) { return q === ':hover' && this.over; }, contains(el) { return !!el && el === this.inside; }, chips: DROPS.map(() => part('chip')), querySelectorAll() { return this.chips; } });
let moved = 0;
const pointer = (type, more = {}) => { const e = { type, pointerType: 'mouse', screenX: ++moved, screenY: 5, stopped: false, preventDefault() {}, stopPropagation() { e.stopped = true; }, ...more }; return e; };

test('the bar has a key for each backdrop, the poses, the fronts, and Open', async () => {
    const app = await onStage(), pressed = () => keys(app).filter((b) => b.getAttribute('aria-pressed') === 'true').map(name);
    assert.deepEqual(keys(app).map(name), ['Sky', 'Ink', 'Pine', 'Plum', 'Stone', 'Black', 'Own', 'Stacked', 'Flat', 'Acrylic', 'Bare', 'Open']);
    assert.deepEqual(app.rv().drops.map((d) => d.k), DROPS);
    assert.deepEqual(pressed(), ['Sky', 'Stacked', 'Acrylic']);
    key(app, 'Bare').fire('click');
    assert.deepEqual([pressed(), app.state.faceFront, localStorage.getItem('pccweb.faceFront')], [['Sky', 'Stacked', 'Bare'], 'bare', 'bare'], 'one choice for every drawn clock');
    key(app, 'Open').fire('click');
    assert.equal(app.state.phase, 'app');
});

test('SKY without a kept choice, and a choice is kept', async () => {
    const app = await onStage();
    assert.equal(app.state.stageDrop, 'sky');
    key(app, 'Pine').fire('click');
    assert.deepEqual([localStorage.getItem('pccweb.stageDrop'), app.els.stage.style['--wall-b'], app.rv().stageSun], ['pine', backdrop('pine').wallB, ''], 'and only the sky speaks of the sun');
    const next = await onStage({ local: { 'pccweb.stageDrop': 'pine' } });
    assert.deepEqual([next.state.stageDrop, next.rv().drops.filter((d) => d.on).map((d) => d.k)], ['pine', ['pine']]);
});

/// Press Own. `detail`: how often the pointer was pressed, and 0 for a key. The browser then tells the bar too.
function pressOwn(app, detail) {
    const field = app.els.stageOwn = { ...part('own'), value: '', opened: 0, click() { this.opened++; } }, own = key(app, 'Own');
    own.focus = () => { document.activeElement = own; };
    own.closest = (q) => (q === 'button' ? own : null);
    document.activeElement = null; own.focus(); own.fire('click', { detail }); app.rv().onStageBar({ detail, target: own });
    return { field, own };
}

test('OWN opens the colour field of the browser, and its colour is kept', async () => {
    const app = await onStage(), { field } = pressOwn(app, 1);
    assert.deepEqual([field.opened, field.value, app.state.stageDrop, app.els.stage.style['--wall-b']], [1, OWN, 'own', OWN]);
    app.rv().onStageOwn({ target: { value: '#a0b0c0' } });
    assert.deepEqual([localStorage.getItem('pccweb.stageOwn'), app.els.stage.style['--wall-b'], app.state.stageDrop], ['#a0b0c0', '#a0b0c0', 'own']);
    const input = one(stage(app), '.stage__own');
    assert.deepEqual([input.getAttribute('type'), name(input), input.getAttribute('tabindex')], ['color', 'Your own colour', '-1']);
});

test('the focus does not stay in the colour field, and the bar waits while that field may be open', async (t) => {
    let now = Date.UTC(2027, 5, 21, 12); at(t, now);
    const frame = (app, ms) => { setTime(now += ms); app.frame(); return app.state.barRest; };
    // Opened with the pointer, and closed with no new colour: no `change` comes.
    let app = await onStage(), b = app.els.stageBar = bar(); pressOwn(app, 1);
    assert.equal(document.activeElement, app.els.stage, 'pointer');
    frame(app, 0); assert.equal(frame(app, 60000), false, 'the field may be open');
    app.fire('pointermove', pointer('pointermove')); frame(app, 0);
    assert.deepEqual([frame(app, 2999), frame(app, 2)], [false, true], 'closed: the bar rests again');
    app.fire('keydown', { key: 'Enter', target: { tagName: 'SECTION' } }); assert.equal(app.state.phase, 'app', 'and Enter is Open');
    // Opened with the pointer, and a colour is taken.
    app = await onStage(); app.els.stageBar = bar(); let press = pressOwn(app, 1);
    frame(app, 0); frame(app, 60000); app.rv().onStageOwnEnd(); frame(app, 0);
    assert.deepEqual([document.activeElement, frame(app, 3001)], [app.els.stage, true]);
    // With the keyboard the focus is on the key, before and after. There the bar stays, as with each key that has the focus.
    app = await onStage(); b = app.els.stageBar = bar(); press = pressOwn(app, 0);
    assert.equal(document.activeElement, press.own, 'keyboard');
    app.rv().onStageOwn({ target: { value: '#a0b0c0' } }); app.rv().onStageOwnEnd();
    assert.equal(document.activeElement, press.own, 'a colour is taken');
    b.inside = press.own; frame(app, 0); assert.equal(frame(app, 60000), false);
    b.inside = document.activeElement = null; assert.equal(frame(app, 3001), true, 'a key without the focus holds nothing');
    // A browser that puts the focus into the field: it comes back at the end.
    for (const detail of [0, 1]) { app = await onStage(); press = pressOwn(app, detail); document.activeElement = press.field; app.rv().onStageOwnEnd(); assert.equal(document.activeElement, detail ? app.els.stage : press.own); }
    document.activeElement = null;
});

test('each key has a chip of its backdrop', async (t) => {
    const ms = sunAt(25.3); at(t, ms);
    const app = await onStage(), b = app.els.stageBar = bar(); app.dressStage(); await quiet();
    const s = sky(ASTRO.sunPos(ms, 51.4779, -0.0015).el);
    assert.deepEqual(b.chips.map((c) => c.style['--c']), [`linear-gradient(${s.wallA}, ${s.wallB})`, ...DROPS.slice(1).map((d) => backdrop(d, { own: OWN }).wallB)]);
});

test('the bar goes after 3 s and comes back', async (t) => {
    let now = Date.UTC(2027, 5, 21, 12); at(t, now);
    const app = await onStage(), b = app.els.stageBar = bar(), frame = (ms) => { setTime(now += ms); app.frame(); return app.state.barRest; };
    const wakes = { 'a pointer move': () => app.fire('pointermove', pointer('pointermove')), 'a key': () => app.fire('keydown', { key: 'a' }), Tab: () => app.fire('keydown', { key: 'Tab', target: {}, preventDefault() { assert.fail('Tab is for the browser'); } }) };
    for (const [what, wake] of Object.entries(wakes)) {
        wake(); assert.equal(frame(0), false, what);
        assert.deepEqual([frame(2999), frame(2)], [false, true], what);
        assert.ok(has(stage(app), 'data-rest'));
        wake(); assert.equal(app.state.barRest, false, what);
        assert.ok(!has(stage(app), 'data-rest'));
    }
    frame(0); b.over = true; assert.equal(frame(9000), false, 'the pointer is on it');
    b.over = false; app.onStagePointer(pointer('pointermove')); frame(0); b.inside = document.activeElement = {}; assert.equal(frame(9000), false, 'the focus is in it');
    document.activeElement = null; assert.equal(frame(9000), true);
    // A browser says pointermove too when the page has changed under a pointer that lies still.
    const still = pointer('pointermove'); app.onStagePointer(still); frame(0); frame(3001); app.onStagePointer({ ...still });
    assert.equal(app.state.barRest, true, 'nobody has moved');
    // A finger leaves no pointer behind, whatever the browser says about :hover.
    app.onStagePointer(pointer('pointerdown', { pointerType: 'touch' })); b.over = true; frame(0); assert.equal(frame(3001), true, 'touch');
});

test('a touch that brings the bar back does nothing else', async () => {
    const app = await onStage(), touch = (type) => { const e = pointer(type, { pointerType: 'touch' }); app.onStagePointer(e); return e.stopped; };
    assert.deepEqual([touch('pointerdown'), touch('click')], [false, false], 'the bar is there: a touch is a touch');
    app.setState({ barRest: true });
    assert.deepEqual([touch('pointerdown'), app.state.barRest, touch('click')], [true, false, true]);
    assert.deepEqual([touch('pointerdown'), touch('click')], [false, false], 'and the next one is free');
    app.setState({ phase: 'app', barRest: true });
    assert.deepEqual([touch('pointerdown'), touch('click')], [false, false], 'the app has its own');
});

// A key that was pressed with the pointer would keep the focus, and the bar would never go.
test('a key that the pointer pressed gives the focus back to the stage', async () => {
    const app = await onStage(), focus = (detail, tagName = 'BUTTON') => { document.activeElement = 'key'; app.rv().onStageBar({ detail, target: { closest: (q) => (q === 'button' && tagName === 'BUTTON' ? {} : null) } }); return document.activeElement === app.els.stage; };
    assert.deepEqual([focus(1), focus(0), focus(1, 'INPUT')], [true, false, false], 'pointer, keyboard, the colour field');
    document.activeElement = null;
});

test('the bar takes less room where it would touch the clock', async () => {
    const app = await onStage();
    for (const [w, h] of [[1280, 800], [844, 390], [390, 844]]) for (const heights of [[89, 89, 89, 55], [233, 144, 144, 89], [89, 55, 55, 34]]) {
        window.innerWidth = w; window.innerHeight = h; app.els.stageBar = bar(heights); app.handleResize();
        const want = barLevel(h - stageRest(w, h, board, 'stacked').base, heights);
        assert.deepEqual([app.rv().barFit, app.els.stageBar.dataset.fit], [want, want], `${w} by ${h}, ${heights}`);
    }
    assert.ok(keys(app).filter((b) => b.getAttribute('aria-label')).length === 7, 'the names of the backdrops are spoken when only the chips are seen');
    // The words on the bar change with the state of the clock, and its height with them.
    app.els.stageBar = Object.assign(bar([89, 89, 89, 55]), { textContent: 'STANDBY' }); app.layStage(); const was = app.rv().barFit;
    app.els.stageBar = Object.assign(bar([999, 21, 21, 21]), { textContent: 'NO SIGNAL' }); app.onTick();
    assert.notEqual(app.rv().barFit, was);
});

// ---- full screen
/// A browser with full screen and a wake lock. `refuse`: it says no.
function screen(app, { refuse = false } = {}) {
    const s = { locks: [], asked: 0 };
    document.fullscreenEnabled = true; document.fullscreenElement = null;
    s.to = (el) => { document.fullscreenElement = el; app.fire('fullscreenchange'); };
    document.documentElement.requestFullscreen = async () => { if (refuse) throw new TypeError('no'); s.to(document.documentElement); };
    document.exitFullscreen = async () => s.to(null);
    navigator.wakeLock = { request: async (kind) => { s.asked++; assert.equal(kind, 'screen'); if (refuse) throw new DOMException('no', 'NotAllowedError'); const lock = { held: true, release: async () => { lock.held = false; } }; s.locks.push(lock); return lock; } };
    s.held = () => s.locks.filter((l) => l.held).length;
    return s;
}
const quiet = () => new Promise((done) => setTimeout(done, 5));

test('the wake lock is held in full screen only', async () => {
    const app = await onStage(), s = screen(app), shown = () => key(app, 'Full screen').getAttribute('aria-pressed');
    assert.deepEqual([shown(), s.held()], ['false', 0]);
    key(app, 'Full screen').fire('click'); await until(() => s.held() === 1, 'the lock');
    assert.deepEqual([app.state.full, shown()], [true, 'true']);
    // A page out of sight loses its lock, and takes it again.
    document.visibilityState = 'hidden'; s.locks[0].held = false; app.fire('visibilitychange'); await quiet(); assert.equal(s.held(), 0);
    document.visibilityState = 'visible'; app.fire('visibilitychange'); await until(() => s.held() === 1, 'the lock, again');
    key(app, 'Full screen').fire('click'); await quiet();
    assert.deepEqual([app.state.full, shown(), s.held()], [false, 'false', 0]);
    // The browser's own key ends it too, also before the lock is there.
    s.to(document.documentElement); s.to(null); await quiet();
    assert.deepEqual([app.state.full, s.held()], [false, 0]);
    document.visibilityState = 'hidden'; app.fire('visibilitychange'); document.visibilityState = 'visible'; app.fire('visibilitychange'); await quiet();
    assert.equal(s.held(), 0, 'not in a window');
});

test('a refused full screen, a refused lock, and a browser without them', async (t) => {
    const lost = []; const hear = (e) => lost.push(String(e)); process.on('unhandledRejection', hear); t.after(() => process.off('unhandledRejection', hear));
    const app = await onStage(), s = screen(app, { refuse: true });
    key(app, 'Full screen').fire('click'); await quiet();
    assert.deepEqual([app.state.full, s.asked], [false, 0]);
    s.to(document.documentElement); await quiet();
    assert.deepEqual([app.state.full, s.asked], [true, 1], 'full screen without a lock');
    s.to(null); delete navigator.wakeLock; s.to(document.documentElement); await quiet();
    assert.equal(app.state.full, true);
    document.documentElement.requestFullscreen = () => { throw new TypeError('no'); }; s.to(null);
    app.toggleFull(); await quiet();
    assert.deepEqual([app.state.full, lost], [false, []]);
    document.fullscreenEnabled = false;
    assert.deepEqual([app.rv().fullOn, key(app, 'Full screen')], [false, undefined]);
});

test('the stage has the focus when it comes up, so Enter is Open', async () => {
    const app = await startApp({ pccd: false, entry: 'stage' }); let focused = 0;
    app.els.stage = { ...part('stage'), focus() { focused++; } };
    app.toStage(); await until(() => focused === 1, 'the focus');
    assert.equal(stage(app).getAttribute('tabindex'), '-1');
});

// ---- Open
const BAY = { stacked: { x: 300, y: 100, w: 200, h: 400 * board.H / board.W }, flat: { x: 300, y: 100, w: 400, h: 200 * board.H / board.W } }, EASE = 'cubic-bezier(.5,.03,.16,1)';
/// The app on its stage in a page that can move, with the clock on FACE in this pose.
async function toLeave(pose, local = {}) {
    const app = await onStage({ local: { 'pccweb.facePose': pose, ...local } }), box = BAY[pose], phases = [app.state.phase], set = app.setState;
    app.canAnimate = () => true; app.sizeDispBar = () => {}; app.props.foldTempo = 40;
    for (const name of ['stageBar', 'stageBadge']) app.els[name] = Object.assign(bar(), part(name, app.log));
    app.els.dispBar = { style: {}, dataset: {}, getBoundingClientRect: () => ({ left: box.x, top: box.y, width: box.w, height: box.h }) };
    app.setState = function (patch, then) { if (patch.phase) phases.push(patch.phase); return set.call(this, patch, then); };
    // Where the rig is, and what the page shows, at the start of each move.
    for (const name of ['stageClock', 'dateHalf', 'linkWrap']) { const el = app.els[name], move = el.animate; el.animate = (...a) => Object.assign(move.apply(el, a), { rig: { ...app.rig }, lift: app.rv().stageLift, bay: app.els.dispBar.style.visibility }); }
    return Object.assign(app, { phases, box });
}
const ms = (n) => n / 40, moves = (app, ...names) => app.log.filter((m) => names.includes(m.name));

test('Open, with a stacked clock on FACE: one flight', async () => {
    const app = await toLeave('stacked'), rest = { ...app.rig };
    assert.equal(app.rv().stageLift, false);
    await app.openStage();
    const clock = moves(app, 'stageClock', 'dateHalf', 'linkWrap');
    assert.equal(clock.length, 1);
    assert.deepEqual(clock[0].frames, [{ transform: 'none' }, { transform: mapBox({ x: rest.x, y: rest.y }, rest, app.box) }]);
    assert.deepEqual([clock[0].opts.duration, clock[0].opts.easing, clock[0].bay, clock[0].lift], [ms(680), EASE, 'hidden', true]);
    for (const name of ['stageRoom', 'stageBar', 'stageBadge']) {
        const [clears, ...more] = moves(app, name);
        assert.deepEqual([clears.frames, clears.opts.duration, more.length], [[{ opacity: 0 }], ms(680), 0], name + ' clears over the flight');
    }
    assert.deepEqual(app.phases, ['stage', 'leaving', 'app']);
    // The clock on FACE is in its place, and the stage's clock lies at rest again for the next time.
    assert.deepEqual([app.els.dispBar.style.visibility, app.rv().stageState, app.rv().stageLift, app.rig], ['', 'down', false, rest]);
    assert.ok(app.log.every((m) => m.ended), 'no move holds its end');
});

test('Open, with a flat clock on FACE: smaller, the fold, and the flight', async () => {
    const app = await toLeave('flat'), rest = { ...app.rig }, fold = stageFold(1280, 800, board);
    await app.openStage();
    const [less, date, link, fly, ...more] = moves(app, 'stageClock', 'dateHalf', 'linkWrap');
    assert.equal(more.length, 0);
    assert.deepEqual([less.name, less.frames, less.opts.duration, less.opts.easing, less.lift], ['stageClock', [{ transform: 'none' }, { transform: mapBox(rest, rest, fold.stacked) }], ms(377), EASE, true]);
    assert.deepEqual([date.name, date.frames, date.opts.duration, date.opts.delay, date.opts.easing], ['dateHalf', [{ transform: 'rotate(0deg)' }, { transform: 'rotate(-90deg)' }], ms(540), ms(70), EASE]);
    assert.deepEqual([link.name, link.frames.map((f) => [f.transform, f['--link-turn']]), link.opts.duration, link.opts.delay], ['linkWrap', [['rotate(0deg)', '0deg'], ['rotate(-90deg)', '-90deg']], ms(620), ms(150)]);
    for (const beat of [date, link]) near(beat.rig.y + beat.rig.h, fold.base, 'the time board stands on the floor while the clock folds');
    assert.deepEqual([fly.name, fly.frames, fly.opts.duration, fly.bay], ['stageClock', [{ transform: 'none' }, { transform: mapBox(fold.flat, fold.flat, app.box) }], ms(680), 'hidden']);
    assert.equal(fly.rig.pose, 'flat');
    assert.deepEqual([app.phases, app.state.facePose, app.rig], [['stage', 'leaving', 'app'], 'flat', rest]);
});

test('Open from a flat stage to a flat clock on FACE: one flight', async () => {
    const app = await toLeave('flat', { 'pccweb.stagePose': 'flat' }), rest = { ...app.rig };
    await app.openStage();
    assert.deepEqual(moves(app, 'stageClock', 'dateHalf', 'linkWrap').map((m) => [m.name, m.frames[1].transform]), [['stageClock', mapBox(rest, rest, app.box)]]);
    assert.equal(rest.pose, 'flat');
});

test('a second Open while the first runs does nothing', async () => {
    const app = await toLeave('flat'), first = app.openStage(), second = app.openStage();
    app.onKey({ key: 'Enter', target: {}, preventDefault() { assert.fail('no key is for the stage now'); } });
    await Promise.all([first, second]); await app.openStage();
    assert.deepEqual([app.phases, moves(app, 'stageClock').length], [['stage', 'leaving', 'app'], 2]);
});

test('a flight can be ended: its clock is there at once', async () => {
    const app = await toLeave('stacked'), el = app.els.stageClock; let end;
    el.animate = () => ({ finished: new Promise((done) => { end = done; }), finish() { end(); }, cancel() {} });
    const flight = app.flight(el, 'none', 'scale(2)', 60000, EASE);
    app._flight.finish();
    await flight;
});
