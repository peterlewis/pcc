// The moves of the clock between its places, one at a time.
import test from 'node:test';
import assert from 'node:assert/strict';
import { startApp, until } from './app.mjs';
import { all, name, one, show } from './markup.mjs';
import { mapBox, stageFold, stageRest } from '../js/stage-measures.js';

const board = { W: 265.365, H: 34.56 }, near = (a, b, what) => assert.ok(Math.abs(a - b) < 0.01, `${what}: ${a} is not ${b}`);
const EASE = 'cubic-bezier(.5,.03,.16,1)';
/// A promise that a test keeps, and the way to keep it.
const later = () => { let end; const done = new Promise((yes) => { end = yes; }); return { done, end }; };
/// An element whose animations go on until somebody ends them.
const slow = () => { const el = { runs: [], animate() { const { done, end } = later(), a = { finished: done, finish() { a.ended = true; end(); }, cancel() { a.gone = true; end(); } }; el.runs.push(a); return a; } }; return el; };

test('move() keeps one move at a time', async () => {
    const app = await startApp({ pccd: false }), el = slow(), said = [];
    const fly = (name) => app.move(async () => { said.push(name); await app.flight(el, 'none', 'scale(2)', 60000, EASE); said.push(name + ' is there'); });
    // A flight: it ends at once, and then the other one runs.
    const first = fly('a'); assert.deepEqual(said, ['a'], 'at once');
    const second = fly('b'); assert.equal(el.runs[0].ended, true);
    await first; await until(() => said.length === 3, 'the second');
    assert.deepEqual(said, ['a', 'a is there', 'b']);
    el.runs[1].finish(); await second; assert.equal(app._moving, false);
    // A fold: it ends by itself, then only the last request runs. What is left of the move takes no time.
    said.length = 0; const turn = later();
    const fold = app.move(async () => { await turn.done; said.push('fold'); await app.flight(el, 'none', 'scale(2)', 60000, EASE); said.push('its flight'); });
    const waits = ['c', 'd'].map((name) => app.move(async () => { said.push(name); }));
    await new Promise((done) => setTimeout(done, 5)); assert.deepEqual(said, []);
    turn.end(); await Promise.all([fold, ...waits]);
    assert.deepEqual([said, el.runs.length, app._moving], [['fold', 'its flight', 'd'], 2, false]);
    // One that fails does not close the door.
    await assert.rejects(app.move(async () => { throw new Error('no'); })); await app.move(async () => { said.push('e'); });
    assert.equal(said.at(-1), 'e');
    // A flight that was taken away is not brought back.
    const gone = app.move(async () => { await app.flight(el, 'none', 'scale(2)', 60000, EASE); await new Promise((done) => setTimeout(done, 5)); });
    app.endPlays(); const after = app.move(async () => {}); await Promise.all([gone, after]);
    assert.deepEqual([el.runs[2].gone, el.runs[2].ended], [true, undefined]);
});

// ---- the clock in a page that can move
const BAY = { stacked: { x: 300, y: 100, w: 200, h: 400 * board.H / board.W }, flat: { x: 300, y: 100, w: 400, h: 200 * board.H / board.W } };
const FLIES = ['stageClock', 'dateHalf', 'linkWrap'], SEEN = ['stageRoom', 'stageBar', 'stageBadge'], ms = (n) => n / 40;
/// The app with the parts of the stage in its page. `log` has each animation, and what was so when it began. `held`: the
/// parts whose animations go on until the test ends them. A clock on FACE has this pose.
async function page({ entry = 'stage', bay = 'flat', pose = 'stacked', held = [] } = {}) {
    const app = await startApp({ pccd: false, entry, local: { 'pccweb.facePose': bay, 'pccweb.stagePose': pose } }), log = [], phases = [app.state.phase], turns = [], focus = [], set = app.setState, box = BAY[bay];
    const part = (name) => ({
        style: { setProperty(k, v) { this[k] = v; }, removeProperty(k) { delete this[k]; } }, dataset: {}, offsetHeight: 55, matches: () => false, contains: () => false, querySelectorAll: () => [],
        focus() { focus.push(name); document.activeElement = this; },
        animate(frames, opts) {
            const { done, end } = later(), a = { name, frames, opts, finished: held.includes(name) ? done : Promise.resolve(), finish() { a.ended = true; end(); }, cancel() { a.gone = true; end(); },
                rig: { ...app.rig }, phase: app.state.phase, lift: app.state.lifted, bay: app.els.dispBar.style.visibility, turns: turns.length };
            log.push(a); return a;
        },
    });
    for (const name of ['stage', 'stageWall', 'stageFloor', 'stageSpill', 'stageShade', 'foldStage', 'timeHalf', 'linkPlate', 'pinTop', 'pinBot', 'clockOnly', ...FLIES, ...SEEN]) app.els[name] = part(name);
    app.els.dispBar = { style: {}, dataset: {}, getBoundingClientRect: () => ({ left: box.x, top: box.y, width: box.w, height: box.h }) };
    app.faces = { entryDate: { turn: (open) => turns.push(open), setInverted() {}, resize() {}, render() {} } };
    app.canAnimate = () => document.visibilityState !== 'hidden'; app.sizeDispBar = () => {}; app.props.foldTempo = 40;
    app.layStage(); turns.length = 0;
    app.setState = function (patch, then) { if (patch.phase) phases.push(patch.phase); return set.call(this, patch, then); };
    const clock = () => log.filter((a) => FLIES.includes(a.name));
    return Object.assign(app, { log, phases, turns, focused: focus, box, clock, began: (name, n = 1) => until(() => log.filter((a) => a.name === name).length >= n, name) });
}
const fold = stageFold(1280, 800, board), rest = (pose) => stageRest(1280, 800, board, pose).clock;
/// A flight of the stage's clock from where it lies to this box, or from this box to where it lies.
const to = (from, box) => [{ transform: 'none' }, { transform: mapBox(from, from, box) }], from = (box, at) => to(at, box).reverse();
const isFlight = (a, frames, time, what) => assert.deepEqual([a.name, a.frames, a.opts.duration, a.opts.easing, a.lift], ['stageClock', frames, ms(time), EASE, true], what);
const degrees = (a) => a.frames.map((f) => [f.transform, f['--link-turn']]);
/// The two beats of the fold, in this direction.
function isFold(beats, pose) {
    const angles = pose === 'flat' ? [0, -90] : [-90, 0], [date, link] = pose === 'flat' ? beats : [...beats].reverse();
    assert.deepEqual([date.name, degrees(date), date.opts.duration, date.opts.delay, date.opts.easing], ['dateHalf', angles.map((d) => [`rotate(${d}deg)`, undefined]), ms(540), ms(70), EASE]);
    assert.deepEqual([link.name, degrees(link), link.opts.duration, link.opts.delay, link.opts.easing], ['linkWrap', angles.map((d) => [`rotate(${d}deg)`, `${d}deg`]), ms(620), ms(150), EASE]);
    for (const a of beats) { near(a.rig.y + a.rig.h, fold.base, 'the time board stands on the floor'); near(a.rig.k, fold.k, 'the size'); }
}
const atRest = (app, pose, what) => {
    assert.deepEqual([app.state.phase, app.state.stagePose, app.state.lifted, app.rig.pose, app.els.dispBar.style.visibility || ''], ['stage', pose, false, pose, ''], what);
    for (const side of ['x', 'y', 'w', 'h']) near(app.rig[side], rest(pose)[side], side);
    assert.ok(app.log.every((a) => a.gone), 'no move holds its end');
};
const pressStage = (app, label) => all(one(one(show(app), '.stage'), '.stage__bar'), 'button').find((b) => name(b) === label).fire('click');

test('the stage\'s pose key: smaller, the fold, larger', async () => {
    const app = await page();
    for (const [label, was, pose] of [['Flat', 'stacked', 'flat'], ['Stacked', 'flat', 'stacked']]) {
        app.log.length = app.turns.length = 0;
        pressStage(app, label); await until(() => !app._moving, label);
        const [less, one, two, more, ...rest4] = app.clock();
        assert.equal(rest4.length, 0);
        isFlight(less, to(rest(was), fold[was]), 377, 'smaller');
        isFold([one, two], pose);
        isFlight(more, to(fold[pose], rest(pose)), 377, 'larger');
        // The switch in the hinge turns when the clock is open, and first of all when it folds.
        assert.deepEqual([app.turns.filter((open, n, all) => open !== (n ? all[n - 1] : was === 'flat')), one.turns > 0], [[pose === 'flat'], pose === 'stacked'], label);
        atRest(app, pose, label);
        assert.equal(localStorage.getItem('pccweb.stagePose'), pose);
        assert.deepEqual(app.rv().stagePoses.map((p) => [p.name, p.on]), [['Stacked', pose === 'stacked'], ['Flat', pose === 'flat']]);
    }
    assert.deepEqual([app.phases, app.state.facePose], [['stage'], 'flat'], 'FACE keeps its own');
    app.log.length = 0; pressStage(app, 'Stacked'); await until(() => !app._moving, 'nothing');
    assert.equal(app.log.length, 0, 'it stands so');
});

test('a second press of a pose key during the fold does nothing', async () => {
    const app = await page({ held: ['dateHalf'] });
    app.setStagePose('flat'); await app.began('dateHalf');
    for (const label of ['Flat', 'Stacked']) pressStage(app, label);
    assert.equal(app._next, null);
    app.log.at(-1).finish(); await until(() => !app._moving, 'the end');
    assert.equal(app.clock().length, 4); atRest(app, 'flat');
});

test('the window changes, or the page goes out of sight, while the stage\'s clock folds: it is there at once', async (t) => {
    t.after(() => { document.visibilityState = 'visible'; });
    for (const part of ['stageClock', 'dateHalf', 'linkWrap']) for (const [what, act] of [['resize', (app) => app.handleResize()], ['hidden', (app) => { document.visibilityState = 'hidden'; app.onVis(); }]]) {
        document.visibilityState = 'visible';
        const app = await page({ held: [part] });
        app.setStagePose('flat'); await app.began(part); const n = app.log.length;
        act(app); atRest(app, 'flat', `${part}, ${what}`);
        await until(() => !app._moving, 'the move is over');
        assert.equal(app.log.length, n, 'and nothing moves after it'); atRest(app, 'flat', `${part}, ${what}`);
    }
});
