// The moves of the clock between its places, one at a time.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { setTime, startApp, until } from './app.mjs';
import { all, has, name, one, page as shownPage, press, show } from './markup.mjs';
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
    // A flight that was taken away is not brought back.
    const gone = app.move(async () => { await app.flight(el, 'none', 'scale(2)', 60000, EASE); await new Promise((done) => setTimeout(done, 5)); });
    app.endPlays(); const after = app.move(async () => {}); await Promise.all([gone, after]);
    assert.deepEqual([el.runs[2].gone, el.runs[2].ended], [true, undefined]);
});

/// This test expects errors: what the page writes to its console as one, until the test ends. Without this a move that fails
/// makes the test fail (app.mjs).
function errors(t) { const lost = [], real = console.error; console.error = (...a) => lost.push(a); t.after(() => { console.error = real; }); return lost; }

test('a move that fails, and a flight that cannot be ended, do not close the door', async (t) => {
    const app = await startApp({ pccd: false }), lost = errors(t), said = [], no = new Error('no');
    for (const fails of [async () => { throw no; }, () => { throw no; }]) {
        lost.length = 0; const first = app.move(fails), second = app.move(async () => { said.push('next'); });
        await Promise.all([first, second]);
        assert.deepEqual([lost.length, lost[0].at(-1), app._moving], [1, no, false], 'it is said, and the promise does not reject');
    }
    assert.deepEqual(said, ['next', 'next']);
    // finish() throws at a playback rate of 0. The flight's own time ends it.
    const el = { animate: () => ({ finished: new Promise(() => {}), finish() { throw new DOMException('no', 'InvalidStateError'); }, cancel() {} }) };
    const flight = app.move(() => app.flight(el, 'none', 'scale(2)', 5, EASE)), waits = app.move(async () => { said.push('after'); });
    await Promise.all([flight, waits]);
    assert.deepEqual([said.at(-1), app._moving, app._next], ['after', false, null]);
});

// ---- the clock in a page that can move
const BAY = { stacked: { x: 300, y: 100, w: 200, h: 400 * board.H / board.W }, flat: { x: 300, y: 100, w: 400, h: 200 * board.H / board.W } };
const POCKET = { flat: { x: 250, y: 10, w: 68 * board.W / board.H, h: 34 }, stacked: { x: 250, y: 10, w: 17 * board.W / board.H, h: 34 } };
const FLIES = ['stageClock', 'dateHalf', 'linkWrap'], SEEN = ['stageRoom', 'stageBar', 'stageBadge'], ms = (n) => n / 40;
/// The app with the parts of the stage in its page. `log` has each animation, and what was so when it began. `held`: the
/// parts whose animations go on until the test ends them, or only the second one of a part ('stageClock 2'). A clock on FACE has this pose.
/// Its box is that of its pose, and it has the parts of its own fold. So does the clock in the header.
async function page({ entry = 'stage', bay = 'flat', pose = 'stacked', held = [], section = 'display' } = {}) {
    const app = await startApp({ pccd: false, entry, local: { 'pccweb.section': section, 'pccweb.facePose': bay, 'pccweb.stagePose': pose } }), log = [], phases = [app.state.phase], turns = [], focus = [], set = app.setState, box = BAY[bay], bayBox = () => { const b = BAY[app.state.facePose]; return { left: b.x, top: b.y, width: b.w, height: b.h }; };
    const part = (name) => ({
        style: { setProperty(k, v) { this[k] = v; }, removeProperty(k) { delete this[k]; } }, dataset: {}, offsetHeight: 55, matches: () => false, contains: () => false, querySelectorAll: () => [], getBoundingClientRect: bayBox,
        focus() { focus.push(name); document.activeElement = this; },
        animate(frames, opts) {
            const n = log.filter((a) => a.name === name).length + 1, { done, end } = later(), a = { name, frames, opts, finished: held.includes(name) || held.includes(name + ' ' + n) ? done : Promise.resolve(), finish() { a.ended = true; end(); }, cancel() { a.gone = true; end(); },
                rig: { ...app.rig }, phase: app.state.phase, lift: app.state.lifted, bay: app.els.dispBar.style.visibility, turns: turns.length, stage: app.stageShows, pocket: app.state.pocketHas };
            log.push(a); return a;
        },
    });
    for (const name of ['stage', 'stageWall', 'stageFloor', 'stageSpill', 'stageShade', 'foldStage', 'timeHalf', 'linkPlate', 'pinTop', 'pinBot', 'clockOnly', ...FLIES, ...SEEN]) app.els[name] = part(name);
    for (const name of ['dispBar', 'dispFoldWrap', 'dispFoldInner', 'dispDateHalf', 'dispTimeHalf']) app.els[name] = part(name);
    Object.assign(app.els.dispDateHalf.style, { width: '200px', height: '26px' }); app.els.dispBar.parentElement = { dataset: {}, clientWidth: 1000 };
    for (const name of ['hdrFoldWrap', 'hdrFoldInner', 'hdrDateHalf', 'hdrTimeHalf', 'dock']) app.els[name] = part(name);
    const dock = app.els.dock; delete app.els.dock; app.els.hdrDateHalf.style.width = '130px'; app.els.hdrDateHalf.style.height = '17px';
    dock.getBoundingClientRect = () => { const b = POCKET[app.state.hdrPose === 'closed' ? 'stacked' : 'flat']; return { left: b.x, top: b.y, width: b.w, height: b.h }; };
    app.els.dockSlot = { querySelector: (q) => (q === '[data-dockbar]' ? dock : null) };
    // The room: it has a box, it scrolls, and it says so.
    const room = app.els.main = Object.assign(part('main'), { heard: [], clientWidth: 1000, scrollTop: 0, addEventListener(type, fn) { if (type === 'scroll') room.heard.push(fn); }, scroll(top) { room.scrollTop = top; for (const fn of room.heard) fn({ type: 'scroll' }); } });
    room.getBoundingClientRect = () => ({ left: 100, top: 55, right: 1100, bottom: 800, width: 1000, height: 745 }); app.initEl('main', room);
    app.faces = { entryDate: { turn: (open) => turns.push(open), setInverted() {}, resize() {}, render() {}, setStandby() {}, setColonMode() {}, setBrightness() {}, applyDeviceFrame() {} } };
    app.canAnimate = () => document.visibilityState !== 'hidden'; app.sizeDispBar = () => {}; app.props.foldTempo = app.props.stackFoldTempo = 40;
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

/// Wait for the animation that `held` names: 'dateHalf', or 'stageClock 2'.
const beat = (app, held) => { const [name, n = 1] = held.split(' '); return app.began(name, +n); };
test('a second press of a pose key during the fold does nothing, and none during the beats before and after it', async () => {
    for (const held of ['stageClock 1', 'dateHalf', 'linkWrap', 'stageClock 2']) {
        const app = await page({ held: [held] });
        app.setStagePose('flat'); await beat(app, held);
        for (const label of ['Flat', 'Stacked']) pressStage(app, label);
        assert.deepEqual([app._next, app.log.at(-1).ended], [null, undefined], held);
        app.log.at(-1).finish(); await until(() => !app._moving, 'the end');
        assert.equal(app.clock().length, 4); atRest(app, 'flat', held);
    }
});

test('a pose key during Open leaves the flight alone', async () => {
    const app = await page({ bay: 'stacked', held: ['stageClock'] }), opening = app.openStage(); await app.began('stageClock');
    for (const label of ['Flat', 'Stacked']) pressStage(app, label);
    assert.deepEqual([app.state.phase, app._next, app.clock()[0].ended], ['leaving', null, undefined]);
    app.clock()[0].finish(); await opening; assert.deepEqual([app.state.phase, app.state.stagePose], ['app', 'stacked']);
});

test('the window changes, or the page goes out of sight, while the stage\'s clock folds: it is there at once', async (t) => {
    t.after(() => { document.visibilityState = 'visible'; });
    for (const part of ['stageClock 1', 'dateHalf', 'linkWrap', 'stageClock 2']) for (const [what, act] of [['resize', (app) => app.handleResize()], ['hidden', (app) => { document.visibilityState = 'hidden'; app.onVis(); }]]) {
        document.visibilityState = 'visible';
        const app = await page({ held: [part] });
        app.setStagePose('flat'); await beat(app, part); const n = app.log.length;
        act(app); atRest(app, 'flat', `${part}, ${what}`);
        await until(() => !app._moving, 'the move is over');
        assert.equal(app.log.length, n, 'and nothing moves after it'); atRest(app, 'flat', `${part}, ${what}`);
    }
});

// ---- from FACE to the stage, and back
const clearsOrComes = (app, frames, time) => { for (const n of SEEN) assert.deepEqual(app.log.filter((a) => a.name === n).map((a) => [a.frames, a.opts.duration]), [[frames, ms(time)]], n); };

test('Clock only, same pose: one flight', async (t) => {
    let now = Date.UTC(2027, 5, 21, 12); setTime(now); t.after(() => setTime(null));
    for (const pose of ['stacked', 'flat']) {
        const app = await page({ entry: 'skip', bay: pose, pose });
        press(app, 'display', 'Clock only'); await until(() => !app._moving, 'the stage');
        const [fly, ...more] = app.clock();
        assert.equal(more.length, 0);
        isFlight(fly, from(app.box, rest(pose)), 680, 'from the bay to its rest');
        assert.deepEqual([fly.bay, fly.phase], ['hidden', 'arriving'], 'the clock on FACE is hidden from the first frame');
        clearsOrComes(app, [{ opacity: 0 }, { opacity: 1 }], 680);
        assert.deepEqual([app.phases, app.focused], [['app', 'arriving', 'stage'], ['stage']]); atRest(app, pose);
        // The bar goes 3 s later.
        app.frame(); setTime(now += 2999); app.frame(); assert.equal(app.state.barRest, false);
        setTime(now += 2); app.frame(); assert.equal(app.state.barRest, true);
    }
});

test('Clock only, poses differ: a flight, the fold on the stage, larger', async () => {
    for (const [bay, pose] of [['flat', 'stacked'], ['stacked', 'flat']]) {
        const app = await page({ entry: 'skip', bay, pose });
        await app.showStage();
        const [fly, one, two, more, ...others] = app.clock();
        assert.equal(others.length, 0);
        isFlight(fly, from(app.box, fold[bay]), 680, 'to the size of the fold'); assert.equal(fly.rig.pose, bay);
        isFold([one, two], pose);
        isFlight(more, to(fold[pose], rest(pose)), 377, 'larger');
        assert.deepEqual([one.bay, more.bay], ['hidden', 'hidden']);
        assert.deepEqual([app.phases, app.state.facePose], [['app', 'arriving', 'stage'], bay]); atRest(app, pose);
    }
});

test('Open from a flat stage to a stacked bay: smaller, the fold to stacked, the flight', async () => {
    const app = await page({ bay: 'stacked', pose: 'flat' });
    await app.openStage();
    const [less, one, two, fly, ...more] = app.clock();
    assert.equal(more.length, 0);
    isFlight(less, to(rest('flat'), fold.flat), 377, 'smaller'); isFold([one, two], 'stacked'); isFlight(fly, to(fold.stacked, app.box), 680, 'to the bay');
    clearsOrComes(app, [{ opacity: 0 }], 680);
    assert.deepEqual([fly.bay, app.els.dispBar.style.visibility, app.phases, app.state.facePose, app.state.stagePose], ['hidden', '', ['stage', 'leaving', 'app'], 'stacked', 'flat']);
});

test('Open puts the focus on Clock only', async () => {
    for (const still of [false, true]) {
        const app = await page(); if (still) app.canAnimate = () => false;
        await app.openStage(); await until(() => app.focused.length, 'the focus');
        assert.deepEqual(app.focused, ['clockOnly']);
    }
    // The page may have been in another room: then the key comes with FACE.
    const app = await page(), key = app.els.clockOnly; app.canAnimate = () => false; delete app.els.clockOnly;
    app.openStage(); app.els.clockOnly = key; await until(() => app.focused.length, 'the focus');
    assert.deepEqual(app.focused, ['clockOnly']);
});

test('a request for the other place while the clock flies: it is there at once, and goes back', async () => {
    const app = await page({ entry: 'skip', bay: 'stacked', held: ['stageClock'] });
    const coming = app.showStage(); assert.equal(app.state.phase, 'arriving');
    app.onKey({ key: 'Escape', target: {}, preventDefault() {} });
    assert.equal(app.clock()[0].ended, true); await coming; await app.began('stageClock', 2);
    assert.equal(app.state.phase, 'leaving'); app.clock()[1].finish(); await until(() => !app._moving, 'FACE');
    assert.deepEqual([app.phases, app.els.dispBar.style.visibility], [['app', 'arriving', 'stage', 'leaving', 'app'], '']);
    // During a fold the request waits for the fold, and no flight follows it.
    const other = await page({ held: ['linkWrap'] });
    other.setStagePose('flat'); await other.began('linkWrap'); pressStage(other, 'Open');
    assert.equal(other.state.phase, 'stage'); other.log.at(-1).finish(); await until(() => !other._moving, 'FACE');
    assert.deepEqual([other.state.phase, other.state.stagePose, other.clock().map((a) => a.name)], ['app', 'flat', ['stageClock', 'dateHalf', 'linkWrap', 'stageClock']]);
});

// Enter presses Clock only as it goes down, and a key that is held repeats itself.
test('an Enter that is still down from Clock only does not open', async () => {
    const app = await page({ entry: 'skip', bay: 'stacked', held: ['stageClock'] }), enter = (repeat) => app.onKey({ key: 'Enter', repeat, target: { tagName: 'SECTION' }, preventDefault() {} });
    const coming = app.showStage(); enter(true);
    assert.deepEqual([app._next, app.clock()[0].ended], [null, undefined]);
    app.clock()[0].finish(); await coming; enter(true); assert.equal(app.state.phase, 'stage');
    app.canAnimate = () => false; await until(() => !app._moving, 'the end'); enter(false); assert.equal(app.state.phase, 'app');
});

// The browser clicks the key that has the focus at each repeat of Enter, and after Open that is Clock only.
test('an Enter that is still down from Open does not press Clock only', async () => {
    const app = await page(); await app.openStage(); await until(() => app.focused.length, 'the focus');
    const taken = (key, repeat, target) => { let n = 0; app.fire('keydown', { key, repeat, target, preventDefault() { n++; } }); return n > 0; }, it = app.els.clockOnly;
    for (const key of ['Enter', ' ']) assert.deepEqual([taken(key, true, it), taken(key, false, it), taken(key, true, { tagName: 'BUTTON' })], [true, false, false], JSON.stringify(key));
    assert.equal(taken('Tab', true, it), false);
});

test('a move that fails leaves the clock in its place, and the next one plays', async (t) => {
    const lost = errors(t), inert = (app) => [app.rv().stageUp, app.rv().stageIdle];
    /// Every part throws until the first one has. The parts of the page are whole after that.
    const broken = (app) => { let thrown = 0; for (const name of [...FLIES, ...SEEN]) { const el = app.els[name], real = el.animate; el.animate = function (...a) { if (!thrown++) throw new Error('animate'); return real.apply(this, a); }; } return () => thrown; };
    const cases = {
        'Open, one flight': [{ bay: 'stacked' }, (app) => app.openStage(), 'app', (app) => app.showStage()],
        'Open, with a fold': [{ bay: 'flat' }, (app) => app.openStage(), 'app', (app) => app.showStage()],
        'Clock only': [{ entry: 'skip', bay: 'flat' }, (app) => app.showStage(), 'stage', (app) => app.openStage()],
        'a pose key': [{}, (app) => app.setStagePose('flat'), 'stage', (app) => app.setStagePose('stacked')],
    };
    for (const [what, [opts, act, phase, next]] of Object.entries(cases)) {
        const app = await page(opts), thrown = broken(app); lost.length = 0;
        await act(app);
        assert.equal(thrown(), 1, what); assert.deepEqual([lost.length, lost[0].at(-1).message], [1, 'animate'], what);
        if (phase === 'stage') atRest(app, what === 'a pose key' ? 'flat' : 'stacked', what);
        assert.ok(app.log.every((a) => a.gone), what + ': no move holds its end');
        assert.deepEqual([app.state.phase, app.state.lifted, app.els.dispBar.style.visibility || '', inert(app), app._moving], [phase, false, '', phase === 'app' ? [false, true] : [true, false], false], what);
        await next(app); assert.ok(app.clock().length > 0, what + ': the next one plays'); assert.equal(lost.length, 1, what);
    }
});

test('the landing after a move that failed throws too: both errors are said, and the door opens', async (t) => {
    const lost = errors(t), app = await page({ bay: 'stacked' }), no = (what) => () => { throw new Error(what); }, { jumpToApp } = app;
    app.els.stageClock.animate = no('animate'); app.jumpToApp = no('land');
    let next = 0; await app.openStage(); await app.move(async () => { next++; });
    assert.deepEqual(lost.map((a) => [a[0], a.at(-1).message]), [['[pcc] a move of the clock failed:', 'animate'], ['[pcc] the clock is not in its place:', 'land']]);
    assert.deepEqual([next, app._moving, app._next], [1, false, null]);
    app.jumpToApp = jumpToApp;
});

test('without motion each of these is its final state at once', async () => {
    const app = await page({ entry: 'skip', bay: 'flat' }); app.canAnimate = () => false;
    const go = async (act, check) => { const moving = act(); check(); await moving; check(); };
    await go(() => app.showStage(), () => atRest(app, 'stacked'));
    await go(() => app.setStagePose('flat'), () => atRest(app, 'flat'));
    await go(() => app.setStagePose('stacked'), () => atRest(app, 'stacked'));
    await go(() => app.openStage(), () => assert.deepEqual([app.state.phase, app.state.lifted, app.els.dispBar.style.visibility], ['app', false, '']));
    assert.deepEqual([app.log, app.phases], [[], ['app', 'stage', 'app']]);
});

test('the window changes, or the page goes out of sight, while the clock comes to the stage: it is there at once', async (t) => {
    t.after(() => { document.visibilityState = 'visible'; });
    for (const part of ['stageClock 1', 'dateHalf', 'linkWrap', 'stageClock 2']) for (const [what, act] of [['resize', (app) => app.handleResize()], ['hidden', (app) => { document.visibilityState = 'hidden'; app.onVis(); }]]) {
        document.visibilityState = 'visible';
        const app = await page({ entry: 'skip', bay: 'flat', held: [part] });
        app.showStage(); await beat(app, part); const n = app.log.length;
        act(app); atRest(app, 'stacked', `${part}, ${what}`);
        await until(() => !app._moving, 'the move is over');
        assert.deepEqual([app.log.length, app.phases], [n, ['app', 'arriving', 'stage']]); atRest(app, 'stacked', `${part}, ${what}`);
    }
});

// The light and the shade on a floor belong to the clock that stands on it.
test('the floor of the bay has no light and no shade while the clock is away', async () => {
    const app = await page({ held: ['stageClock'], bay: 'stacked' }), away = () => has(one(show(app), '.face__stage'), 'data-away');
    assert.equal(app.rv().stageUp, true);
    const opening = app.openStage(); await app.began('stageClock'); assert.equal(app.rv().stageUp, true, 'on its way');
    app.clock()[0].finish(); await opening; assert.equal(away(), false, 'it has landed');
    assert.match(readFileSync(new URL('../index.html', import.meta.url), 'utf8'), /<div class="face__stage" ref="\{\{refDispWrap\}\}" data-away="\{\{bayAway\}\}">/);
    assert.match(readFileSync(new URL('../css/pcc-components.css', import.meta.url), 'utf8'), /\.face__stage\[data-away\] :is\(\.stage__spill, \.stage__shade\) \{ opacity:0; \}/);
});

test('Clock only is offered in FACE only, does nothing in another room, and waits while the clock folds in the bay', async () => {
    const app = await page({ entry: 'skip' }), offered = (section) => all(shownPage(app, section), 'button').some((b) => name(b) === 'Clock only');
    for (const section of ['timing', 'sky', 'device']) {
        assert.equal(offered(section), false, section);
        await app.showStage(); assert.equal(app.state.phase, 'app', section);
    }
    assert.equal(offered('display'), true);
    assert.deepEqual(all(one(shownPage(app, 'display'), '.face__tools'), 'button').map(name), ['Flat', 'Stacked', 'Acrylic', 'Bare', 'Clock only']);
    // It folds in the bay: Clock only waits for the fold, and then plays from the new pose.
    const folds = await page({ entry: 'skip', bay: 'flat' }); pressFace(folds, 'Stacked'); assert.equal(folds._faceFolding, true);
    press(folds, 'display', 'Clock only'); assert.deepEqual([folds.state.phase, folds.clock().length], ['app', 0], 'the fold goes on');
    await until(() => !folds._moving, 'the stage');
    assert.deepEqual([folds._faceFolding, folds.state.facePose, folds.clock().length], [false, 'stacked', 1]);
    isFlight(folds.clock()[0], from(BAY.stacked, rest('stacked')), 680, 'from the stacked clock'); atRest(folds, 'stacked');
    const open = await page(); await open.showStage();
    assert.deepEqual([open.phases, open.log], [['stage'], []], 'it is on the stage');
});

// Nothing lays, dresses or paints the stage while it is down.
test('the stage comes up for the window, the sky and the clock of this moment', async (t) => {
    const noon = Date.UTC(2027, 5, 21, 12); setTime(noon); t.after(() => setTime(null));
    const app = await page({ entry: 'skip', bay: 'stacked', held: ['stageClock'] }), wall = () => app.els.stage.style['--wall-a']; app.dressStage(); const day = wall();
    const seen = [], face = (k) => ({ setStandby: (on) => seen.push([k, 'blank', on]), applyDeviceFrame: () => seen.push([k, 'row', app.state.phase]), setInverted: (open) => seen.push([k, 'stands', open]), turn() {}, resize() {}, render() {}, setColonMode() {}, setBrightness() {} });
    app.faces = { entryDate: face('entryDate'), entryTime: face('entryTime') };
    const of = (what) => seen.filter((s) => s[1] === what);
    app.driveEmu(); seen.length = 0;
    // BLANK fades, so a face that nobody sees has it when it changes, and it is over before the stage comes up.
    app.state.standby = true; app.driveEmu();
    assert.deepEqual([of('blank'), of('row')], [[['entryTime', 'blank', true], ['entryDate', 'blank', true]], []]);
    window.innerWidth = 1000; window.innerHeight = 700; setTime(noon + 11 * 3600e3); seen.length = 0;
    const coming = app.showStage();
    assert.deepEqual([of('blank'), of('row').map((s) => [s[0], s[2]]).sort()], [[], [['entryDate', 'arriving'], ['entryTime', 'arriving']]], 'painted before the page shows it, and no fade');
    assert.notEqual(wall(), day, 'the sky of the night');
    const want = stageRest(1000, 700, board, 'stacked').clock; for (const side of ['x', 'y', 'w', 'h']) near(app.rig[side], want[side], side);
    app.clock()[0].finish(); await coming;
});

test('the date row of the clock that leaves the bay is the right way up at once', async () => {
    const app = await page({ entry: 'skip', bay: 'flat' }), calls = [];
    app.faces = { entryDate: { setInverted: (open) => calls.push(['stands', open]), turn: (open) => calls.push(['turn', open]), resize() {}, render() {}, setStandby() {}, setColonMode() {}, setBrightness() {}, applyDeviceFrame() {} } };
    await app.showStage();
    const at = calls.findIndex(([what, open]) => what === 'stands' && open), turned = calls.findIndex(([what, open]) => what === 'turn' && open);
    assert.ok(at >= 0 && at < turned, JSON.stringify(calls));
});

// ---- the keys of FACE and of the pocket
const pressFace = (app, label) => all(one(show(app), '.face__tools'), 'button').find((b) => name(b) === label).fire('click');

test('a pose key of FACE goes through the one door, and a second press during the fold does nothing', async () => {
    const app = await page({ entry: 'skip', bay: 'flat' }), bay = () => app.log.filter((a) => a.name === 'dispFoldWrap').length;
    pressFace(app, 'Stacked'); assert.deepEqual([app._moving, app._faceFolding], [true, true]);
    for (const label of ['Flat', 'Stacked']) pressFace(app, label);
    assert.equal(app._next, null); await until(() => !app._moving, 'the fold');
    assert.deepEqual([bay(), app.state.facePose, app.els.dispBar.parentElement.dataset], [1, 'stacked', {}]);
    pressFace(app, 'Stacked'); assert.equal(app._moving, false, 'it stands so');
});

test('endFaceFold() ends the fold on FACE at once, in its final pose, and nothing of it comes after', async () => {
    for (const [was, pose] of [['flat', 'stacked'], ['stacked', 'flat']]) {
        const app = await page({ entry: 'skip', bay: was }), hinge = []; app.props.stackFoldTempo = 8; let laid = 0;
        app.faces.dispDate = { turn: (open) => hinge.push(open), setInverted() {} };
        app.endFaceFold(); assert.equal(app.state.facePose, was, 'no fold runs');
        const fold = app.setFacePose(pose); await new Promise((done) => setTimeout(done, 20));
        app.sizeDispBar = () => { laid++; };
        app.endFaceFold(); const n = app.log.length;
        const there = () => assert.deepEqual([app._faceFolding, app.state.facePose, laid, app.els.dispBar.parentElement.dataset, app.log.length, app.log.every((a) => a.gone)], [false, pose, 1, {}, n, true], pose);
        there(); await fold; assert.equal(app._moving, false);
        await new Promise((done) => setTimeout(done, 200)); there(); assert.deepEqual(hinge, [], 'the switch does not turn after it');
    }
});

test('a room change ends the fold on FACE at once, in its final pose', async () => {
    const app = await page({ entry: 'skip', bay: 'flat' }); app.props.stackFoldTempo = 8;
    app.setFacePose('stacked'); assert.equal(app._faceFolding, true);
    app.go('timing'); assert.deepEqual([app._faceFolding, app.state.facePose, app.state.section], [false, 'stacked', 'timing']);
    await until(() => !app._moving, 'the end');
});

// ---- between FACE and the header
const toRoom = (app, section) => { app.go(section); return until(() => !app._moving, section); };
const flat = { entry: 'skip', bay: 'flat' }, atHeader = { ...flat, section: 'timing' };
/// The clock is in one seat, and nothing is left of a move. In the pocket, or on FACE.
function seated(app, pocket, what) {
    const v = app.rv();
    assert.deepEqual([app.state.pocketHas, v.hdrEmpty, v.stageState, app.state.flying, app.state.lifted, app.els.dispBar.style.visibility || ''], [pocket, !pocket, 'down', false, false, ''], what);
    if (!pocket) assert.equal(v.bayAway, false, what);
    assert.ok(app.log.every((a) => a.gone), what + ': no move holds its end');
}

test('leaving FACE, same pose: one flight from the bay to the pocket', async () => {
    for (const pose of ['flat', 'stacked']) {
        const app = await page({ entry: 'skip', bay: pose, held: ['stageClock'] }); app.state.hdrPose = pose === 'flat' ? 'open' : 'closed';
        seated(app, false, 'before');
        app.go('timing'); await app.began('stageClock');
        const [fly] = app.clock();
        isFlight(fly, to(BAY[pose], POCKET[pose]), 520, pose);
        for (const side of ['x', 'y', 'w', 'h']) near(fly.rig[side], BAY[pose][side], side);
        assert.deepEqual([fly.rig.pose, fly.stage, fly.pocket], [pose, 'fly', false]);
        // The new room is open and can be used. The pocket is empty until the clock is in it, and has no red light before.
        const v = app.rv(), seen = show(app), stage = all(seen, (el) => el.getAttribute('data-state') === 'fly');
        assert.deepEqual([app.state.section, v.stageUp, v.stageIdle, v.stageLift, v.hdrEmpty, v.hdrDocked], ['timing', false, true, true, true, true]);
        assert.deepEqual([all(seen, '.app__frame').length, stage.length, has(one(seen, '.tray'), 'data-empty'), all(seen, '.face__stage').length], [1, 0, true, 0], 'the stage is inert');
        fly.finish(); await until(() => !app._moving, 'the landing');
        assert.equal(app.clock().length, 1); seated(app, true, pose);
        assert.equal(has(one(show(app), '.tray'), 'data-empty'), false);
    }
    const css = readFileSync(new URL('../css/pcc-components.css', import.meta.url), 'utf8');
    for (const rule of [/\.stage\[data-state="fly"\] \{ pointer-events:none; \}/, /\.face__stage\[data-away\] \.face__bar \{ visibility:hidden; \}/, /\.head\[data-docked\] \.tray\[data-empty\] \{ display:block; visibility:hidden; \}/]) assert.match(css, rule);
});

test('entering FACE, same pose: one flight from the pocket to the bay', async () => {
    const app = await page({ ...atHeader, held: ['stageClock'] }), away = () => has(one(show(app), '.face__stage'), 'data-away');
    seated(app, true, 'before');
    app.go('display'); await app.began('stageClock');
    const [fly] = app.clock();
    isFlight(fly, from(POCKET.flat, BAY.flat), 520, 'it is laid at the size of FACE');
    for (const side of ['x', 'y', 'w', 'h']) near(fly.rig[side], BAY.flat[side], side);
    assert.deepEqual([fly.pocket, fly.stage, app.rv().hdrEmpty, app.rv().hdrDocked, away()], [false, 'fly', true, false, true]);
    fly.finish(); await until(() => !app._moving, 'the landing');
    assert.equal(app.clock().length, 1); seated(app, false, 'FACE'); assert.equal(away(), false);
});

test('an overtaken flight lands at once, and the next one starts from there', async () => {
    for (const [first, second, opts] of [['timing', 'display', flat], ['display', 'timing', atHeader]]) {
        const app = await page({ ...opts, held: ['stageClock'] }), seats = [], set = app.setState;
        app.go(first); await app.began('stageClock');
        app.setState = function (patch, then) { if ('pocketHas' in patch) seats.push([patch.pocketHas, patch.flying]); return set.call(this, patch, then); };
        app.go(second); assert.equal(app.clock()[0].ended, true, first); await app.began('stageClock', 2);
        const inPocket = first === 'timing';
        assert.deepEqual(seats, [[inPocket, false], [false, true]], 'it lands in its own seat, and takes off again');
        isFlight(app.clock()[1], inPocket ? from(POCKET.flat, BAY.flat) : to(BAY.flat, POCKET.flat), 520, second);
        app.clock()[1].finish(); await until(() => !app._moving, 'the landing');
        assert.equal(app.clock().length, 2); seated(app, !inPocket, second);
    }
});

test('the rooms change faster than the page is drawn: the clock is in the seat of the last one', async () => {
    const app = await page(flat);
    for (const section of ['timing', 'display', 'satellites', 'display', 'timing']) app.go(section);
    await until(() => !app._moving, 'the end'); seated(app, true, 'TIMING');
});

test('a room change during a fold on FACE: the fold is over at once, and the flight starts from its new pose', async () => {
    const app = await page(flat); app.state.hdrPose = 'closed'; app.props.stackFoldTempo = 2;
    app.setFacePose('stacked'); await app.began('dispFoldWrap');
    app.go('timing'); assert.deepEqual([app._faceFolding, app.state.facePose], [false, 'stacked']);
    await until(() => !app._moving, 'the landing');
    assert.equal(app.clock().length, 1); isFlight(app.clock()[0], to(BAY.stacked, POCKET.stacked), 520, 'from the stacked clock'); seated(app, true, 'TIMING');
});

test('a room change during the header\'s fold waits for it, and until then the clock is in the pocket', async () => {
    const app = await page({ ...atHeader, bay: 'stacked' }), folds = () => app.log.filter((a) => a.name === 'hdrFoldWrap').length;
    const key = () => one(show(app), '.dock__fold'); key().fire('click'); assert.deepEqual([app._hdrFolding, app._moving], [true, true]);
    key().fire('click'); assert.equal(app._next, null, 'a second press does nothing');
    app.go('display'); await new Promise((done) => setTimeout(done, 5));
    assert.deepEqual([app.state.section, app._hdrFolding, app.clock().length], ['display', true, 0]);
    // FACE is open, and shows no clock yet. The pocket is in the page, on a phone too.
    assert.deepEqual([app.rv().hdrEmpty, app.rv().bayAway, app.rv().hdrDocked], [false, true, true]);
    await until(() => !app._moving, 'the landing');
    assert.deepEqual([folds(), app.state.hdrPose, app.clock().length], [1, 'closed', 1]);
    isFlight(app.clock()[0], from(POCKET.stacked, BAY.stacked), 520, 'from the folded clock'); seated(app, false, 'FACE');
    // Back in the room before the fold is over: there is nothing to do.
    const back = await page(atHeader); one(show(back), '.dock__fold').fire('click');
    back.go('display'); back.go('timing'); await until(() => !back._moving, 'the fold'); assert.equal(back.clock().length, 0); seated(back, true, 'TIMING');
});

// The red light on the floor of the pocket belongs to a clock at rest.
test('the pocket has no red light while the clock of the header folds', async () => {
    const app = await page(atHeader), lift = () => has(one(show(app), '.tray'), 'data-lift');
    assert.equal(lift(), false);
    for (const pose of ['closed', 'open']) {
        const fold = app.foldPocket(pose === 'closed'); assert.deepEqual([app._hdrFolding, lift()], [true, true], pose);
        await fold; assert.deepEqual([app.state.hdrPose, lift()], [pose, false], pose);
    }
    // It goes at once, and comes as it does for a clock that lands: the rule stands after the one that lights it.
    const css = readFileSync(new URL('../css/pcc-components.css', import.meta.url), 'utf8');
    assert.match(css, /\n\.tray:not\(\[data-empty\]\)::after \{[^}]*\}\n\.tray\[data-lift\]::after \{ opacity:0; transition:none; \}/);
});

test('a hidden page ends the fold of the header at once, in its final pose, and a resize leaves it alone', async (t) => {
    t.after(() => { document.visibilityState = 'visible'; });
    for (const pose of ['closed', 'open']) for (const hidden of [true, false]) {
        document.visibilityState = 'visible';
        const app = await page(atHeader), hinge = []; app.state.hdrPose = pose === 'closed' ? 'open' : 'closed'; app.props.stackFoldTempo = 8;
        app.faces.hdrDate = { turn: (open) => hinge.push(open), setInverted() {} };
        const fold = app.foldPocket(pose === 'closed'); await new Promise((done) => setTimeout(done, 20));
        if (!hidden) { app.handleResize(); assert.equal(app._hdrFolding, true, 'it goes on'); await fold; assert.deepEqual([app.state.hdrPose, hinge], [pose, [pose === 'open']]); continue; }
        document.visibilityState = 'hidden'; app.onVis(); const n = app.log.length;
        const there = () => { assert.deepEqual([app._hdrFolding, app.state.hdrPose, app.log.length, has(one(show(app), '.tray'), 'data-lift')], [false, pose, n, false], pose); seated(app, true, pose); };
        there(); await fold; assert.equal(app._moving, false);
        await new Promise((done) => setTimeout(done, 200)); there(); assert.deepEqual(hinge, [], 'the switch does not turn after it');
    }
});

test('a key of FACE that takes the place of the waiting room change: the clock comes first', async () => {
    for (const [label, phase, names] of [['Flat', 'app', ['stageClock']], ['Clock only', 'stage', ['stageClock', 'stageClock']]]) {
        const app = await page({ ...atHeader, bay: 'stacked' }); one(show(app), '.dock__fold').fire('click');
        app.go('display'); pressFace(app, label); await until(() => !app._moving, label);
        assert.deepEqual([app.state.phase, app.state.pocketHas, app.clock().map((a) => a.name)], [phase, false, names], label);
        isFlight(app.clock()[0], from(POCKET.stacked, BAY.stacked), 520, 'to FACE');
        if (label === 'Flat') { assert.equal(app.state.facePose, 'flat'); seated(app, false, label); }
    }
});

test('no flight where there is none to see: the seats are right at once', async () => {
    const cases = {
        'the header has no room': [{}, (app) => { app.state.hdrAutoHide = true; }],
        'the poses differ': [{ bay: 'stacked' }, () => {}],                // the fold under the pocket comes with the next task
        'the pocket has no box': [{}, (app) => { app.els.dockSlot.querySelector = () => null; }],
    };
    for (const [what, [opts, make]] of Object.entries(cases)) {
        const app = await page({ ...flat, ...opts }); make(app);
        await toRoom(app, 'timing'); seated(app, true, what); await toRoom(app, 'display'); seated(app, false, what);
        assert.deepEqual(app.log, [], what);
    }
    const app = await page(flat); app.canAnimate = () => false;
    app.go('timing'); seated(app, true, 'without motion, at once'); app.go('display'); seated(app, false, 'and back'); assert.deepEqual(app.log, []);
    const rooms = await page(atHeader); await toRoom(rooms, 'satellites'); await toRoom(rooms, 'connect');
    assert.deepEqual(rooms.log, []); seated(rooms, true, 'two rooms that are not FACE');
});

test('the window changes, or the page goes out of sight, during a flight: the clock is in its seat at once', async (t) => {
    t.after(() => { document.visibilityState = 'visible'; });
    for (const [section, opts] of [['timing', flat], ['display', atHeader]]) for (const [what, act] of [['resize', (app) => app.handleResize()], ['hidden', (app) => { document.visibilityState = 'hidden'; app.onVis(); }]]) {
        document.visibilityState = 'visible';
        const app = await page({ ...opts, held: ['stageClock'] }); app.go(section); await app.began('stageClock');
        act(app); seated(app, section === 'timing', `${section}, ${what}`);
        await until(() => !app._moving, 'the end'); seated(app, section === 'timing', `${section}, ${what}`);
        assert.equal(app.clock().length, 1); assert.deepEqual([app.rv().stageUp, app.state.phase], [false, 'app']);
    }
    // A fold on FACE too.
    document.visibilityState = 'visible'; const app = await page(flat); app.props.stackFoldTempo = 2; app.setFacePose('stacked');
    document.visibilityState = 'hidden'; app.onVis(); assert.deepEqual([app._faceFolding, app.state.facePose], [false, 'stacked']); seated(app, false, 'the fold');
});

test('the room scrolls during a flight: the clock is in its seat at once', async () => {
    for (const [section, opts] of [['timing', flat], ['display', atHeader]]) {
        const app = await page({ ...opts, held: ['stageClock'] }), { main } = app.els;
        main.scrollTop = 30; app.go(section); assert.equal(main.scrollTop, 0); await app.began('stageClock');
        // The browser says a frame later that go() has scrolled the new room to its top. The flight was measured after that.
        main.scroll(0); assert.deepEqual([app.state.flying, app.clock()[0].gone], [true, undefined], section);
        main.scroll(5); seated(app, section === 'timing', section);
        await until(() => !app._moving, 'the end'); seated(app, section === 'timing', section); assert.equal(app.clock().length, 1);
        main.scroll(50); assert.equal(app.log.length, 1, 'and at rest a scroll does nothing');
    }
});

test('leaving FACE while the room cuts its clock: no flight, and the clock is in the pocket', async () => {
    const cut = { top: { y: 54 }, bottom: { y: 790 }, left: { x: 90 }, right: { x: 1000 }, 'nothing, at the upper edge': { y: 55 }, 'nothing, at the lower edge': { y: 800 - BAY.flat.h } };
    for (const [what, at] of Object.entries(cut)) {
        const app = await page(flat), b = { ...BAY.flat, ...at }; app.els.main.scrollTop = 46;
        app.els.dispBar.getBoundingClientRect = () => ({ left: b.x, top: b.y - (46 - app.els.main.scrollTop), width: b.w, height: b.h });
        await toRoom(app, 'timing');
        assert.equal(app.clock().length, what.startsWith('nothing') ? 1 : 0, what); seated(app, true, what);
    }
});

test('a flight that fails leaves the clock in the seat of the open room', async (t) => {
    const lost = errors(t);
    for (const [section, opts] of [['timing', flat], ['display', atHeader]]) {
        const app = await page(opts), { animate } = app.els.stageClock; lost.length = 0;
        app.els.stageClock.animate = () => { throw new Error('animate'); };
        await toRoom(app, section); assert.deepEqual(lost.map((a) => a.at(-1).message), ['animate']); seated(app, section === 'timing', section);
        app.els.stageClock.animate = animate; await toRoom(app, section === 'timing' ? 'display' : 'timing'); assert.equal(app.clock().length, 1, 'the next one plays');
    }
});

test('a face is painted while it shows, and before the page shows it', async () => {
    const app = await page({ ...flat, held: ['stageClock'] }), seen = [], at = () => (app.state.pocketHas ? 'pocket' : app.stageShows);
    const face = (k) => ({ setStandby: (on) => seen.push([k, 'blank ' + on, at()]), applyDeviceFrame: () => seen.push([k, 'row', at()]), setInverted: (open) => seen.push([k, 'stands ' + open, at()]), render: () => seen.push([k, 'drawn', at()]), turn() {}, resize() {}, setColonMode() {}, setBrightness() {}, setSegField() {} });
    app.faces = Object.fromEntries(app.EMU_FACES.map((k) => [k, face(k)]));
    const of = (what) => { const all = seen.splice(0).filter((s) => s[1] === what).map((s) => s[0]); return [...new Set(all)].sort(); };
    const FACE = ['dispDate', 'dispTime'], STAGE = ['entryDate', 'entryTime'], HEADER = ['hdrDate', 'hdrTime'];
    app.driveEmu(); assert.deepEqual(of('row'), FACE); app.nextFrame(); assert.deepEqual(of('drawn'), FACE, 'the loop draws no other');
    app.state.standby = true; app.driveEmu(); assert.deepEqual(of('blank true'), [...FACE, ...STAGE, ...HEADER], 'BLANK reaches all of them when it changes');
    app.go('timing'); await app.began('stageClock');
    const begin = seen.filter((s) => s[2] === 'fly');
    assert.deepEqual([[...new Set(begin.filter((s) => s[1] === 'row').map((s) => s[0]))].sort(), begin.filter((s) => s[1].startsWith('blank'))], [[...FACE, ...STAGE], []]);
    assert.ok(seen.some((s) => s[0] === 'entryDate' && s[1] === 'stands true'), 'the date row is the right way up'); seen.length = 0;
    app.nextFrame(); assert.deepEqual(of('row'), [...FACE, ...STAGE]);
    app.clock()[0].finish(); await until(() => !app._moving, 'the landing');
    assert.deepEqual(seen.filter((s) => s[1] === 'row' && s[2] === 'pocket').map((s) => s[0]).sort(), [...FACE, ...HEADER], 'in the frame in which the clock lands'); seen.length = 0;
    app.nextFrame(); assert.deepEqual(of('drawn'), [...FACE, ...HEADER]);
    // REVIEW and Standby have another painter.
    app.paintFaceAt(Date.now()); assert.deepEqual(of('row'), [...FACE, ...HEADER]);
});

test('a face that dc-lite builds while the clock is blank is dark from the start', async () => {
    const app = await startApp({ pccd: false }), said = []; app.state.standby = true;
    app.CFSVG = { createClockFaceSVG: () => ({ setStandby: (on) => said.push('blank ' + on), setInverted: () => said.push('stands'), render: () => said.push('drawn'), resize() {}, destroy() {} }) };
    const had = document.createElement; document.createElement = () => ({ style: {} });
    try { app.initEl('dispDate', { style: {}, parentElement: { querySelector: () => null, appendChild() {} } }); } finally { document.createElement = had; }
    assert.equal(said[0], 'blank true');
});
