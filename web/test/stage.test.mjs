// The stage: the clock alone, above the whole page. The page opens here.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { setTime, startApp } from './app.mjs';
import { all, one, show, words } from './markup.mjs';
import * as ASTRO from '../js/astro-fw.js';
import { OWN, backdrop, sky } from '../js/backdrops.js';
import { stageFold, stageRest } from '../js/stage-measures.js';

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
