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

test('Clock only while the room cuts the clock: no flight, and the clock is at rest on the stage at once', async () => {
    const cut = { top: { y: 54 }, bottom: { y: 790 }, left: { x: 90 }, right: { x: 1000 }, 'nothing, at the upper edge': { y: 55 }, 'nothing, at the lower edge': { y: 800 - BAY.flat.h } };
    for (const pose of ['flat', 'stacked']) for (const [what, at] of Object.entries(cut)) {
        const app = await page({ entry: 'skip', bay: 'flat', pose }), b = { ...BAY.flat, ...at }, says = `${what}, to ${pose}`, whole = what.startsWith('nothing');
        app.els.dispBar.getBoundingClientRect = () => ({ left: b.x, top: b.y, width: b.w, height: b.h });
        press(app, 'display', 'Clock only'); await until(() => !app._moving, says);
        if (whole) isFlight(app.clock()[0], from(b, pose === 'flat' ? rest('flat') : fold.flat), 680, says); else assert.deepEqual(app.log, [], says);
        assert.deepEqual([app.phases, app.focused, app.state.facePose], [whole ? ['app', 'arriving', 'stage'] : ['app', 'stage'], ['stage'], 'flat'], says); atRest(app, pose, says);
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

// The person may turn reduced motion on while the page is open, and off again.
test('reduced motion turned on in the middle of a move: the clock is in its final state at once', async () => {
    const cases = {
        'Open, the flight': [{ bay: 'stacked' }, 'stageClock', (app) => app.openStage(), (app) => assert.deepEqual([app.state.phase, app.state.pocketHas, app.state.lifted, app.els.dispBar.style.visibility || ''], ['app', false, false, ''])],
        'Open, the fold': [{ bay: 'flat' }, 'dateHalf', (app) => app.openStage(), (app) => assert.deepEqual([app.state.phase, app.state.facePose, app.state.lifted], ['app', 'flat', false])],
        'Clock only, the flight': [{ entry: 'skip', bay: 'stacked' }, 'stageClock', (app) => app.showStage(), (app) => atRest(app, 'stacked')],
        'Clock only, the fold': [{ entry: 'skip', bay: 'flat' }, 'linkWrap', (app) => app.showStage(), (app) => atRest(app, 'stacked')],
        'a pose key of the stage': [{}, 'dateHalf', (app) => app.setStagePose('flat'), (app) => atRest(app, 'flat')],
        'to the header': [flat, 'stageClock', (app) => app.go('timing'), (app) => seated(app, true, 'the header')],
        'to FACE': [atHeader, 'stageClock', (app) => app.go('display'), (app) => seated(app, false, 'FACE')],
        'to the header, with the fold': [{ ...atHeader, bay: 'stacked' }, 'hdrFoldWrap', (app) => app.go('display'), (app) => { seated(app, false, 'FACE'); assert.deepEqual([app._hdrFolding, app.state.hdrPose], [false, 'open']); }],
        'the fold on FACE': [flat, 'dispFoldWrap', (app) => app.setFacePose('stacked'), (app) => { seated(app, false, 'FACE'); assert.deepEqual([app._faceFolding, app.state.facePose], [false, 'stacked']); }],
        'the fold of the header': [atHeader, 'hdrFoldWrap', (app) => app.foldPocket(true), (app) => { seated(app, true, 'the header'); assert.deepEqual([app._hdrFolding, app.state.hdrPose], [false, 'closed']); }],
    };
    for (const [what, [opts, part, act, there]] of Object.entries(cases)) {
        const app = await page({ ...opts, held: [part] }); delete app.canAnimate; app.props.stackFoldTempo = 8;
        assert.equal(app.canAnimate(), false, 'the page has opened with it'); app.motion(true); assert.equal(app.canAnimate(), true, what);
        act(app); await app.began(part); app.motion(false); const n = app.log.length;
        assert.equal(app.reduced, true, what); there(app);
        await until(() => !app._moving, what); there(app); assert.equal(app.log.length, n, what + ': and nothing moves after it');
        app.motion(true); await new Promise((done) => setTimeout(done, 5)); there(app); assert.equal(app.log.length, n, what + ': nor when it is off again');
    }
});

test('reduced motion turned on stops the globe, and turned off it changes nothing', async () => {
    const app = await startApp({ pccd: false }); assert.equal(app.state.globeRotate, false, 'as a page that opens with it');
    app.motion(true); assert.equal(app.state.globeRotate, false);
    app.setState({ globeRotate: true }); app.motion(true); assert.equal(app.state.globeRotate, true);
    app.motion(false); assert.equal(app.state.globeRotate, false);
});

test('Clock only, poses differ, on a phone with a notch: the clock ends its way beside the notch', async () => {
    const safe = { top: 0, right: 0, bottom: 0, left: 47 };
    for (const [bay, pose] of [['flat', 'stacked'], ['stacked', 'flat']]) {
        const app = await page({ entry: 'skip', bay, pose }), end = (...insets) => stageRest(390, 844, board, pose, ...insets).clock;
        assert.notDeepEqual(end(safe), end(), 'the notch moves it');
        window.innerWidth = 390; window.innerHeight = 844; app.readInsets = () => safe; await app.showStage();
        isFlight(app.clock().at(-1), to(stageFold(390, 844, board, safe)[pose], end(safe)), 377, 'larger, to ' + pose);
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

test('a switch in the hinge that throws is said, and the fold goes to its end', async (t) => {
    const lost = errors(t), broken = { turn() { throw new Error('turn'); }, setInverted() {} };
    for (const [opts, face, fold, end] of [[{ entry: 'skip' }, 'dispDate', (app, stacked) => app.setFacePose(stacked ? 'stacked' : 'flat'), (app) => app.state.facePose === 'stacked'],
        [{ entry: 'skip', section: 'timing' }, 'hdrDate', (app, stacked) => app.foldPocket(stacked), (app) => app.state.hdrPose === 'closed']]) {
        const app = await page(opts); app.faces[face] = broken;
        for (const stacked of [true, false]) {
            lost.length = 0; await fold(app, stacked);
            assert.deepEqual([lost.map((a) => [a[0], a.at(-1).message]), end(app), app._moving], [[['[pcc] the switch in the hinge:', 'turn']], stacked, false], face);
        }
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
        'the header has no room, and the poses differ': [{ bay: 'stacked' }, (app) => { app.state.hdrAutoHide = true; }],
        'the pocket has no box': [{}, (app) => { app.els.dockSlot.querySelector = () => null; }],
    };
    for (const [what, [opts, make]] of Object.entries(cases)) {
        const app = await page({ ...flat, ...opts }), poses = () => [app.state.hdrPose, app.state.facePose], was = poses(); make(app);
        await toRoom(app, 'timing'); seated(app, true, what); await toRoom(app, 'display'); seated(app, false, what);
        assert.deepEqual([app.log, poses()], [[], was], what);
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
        app.els.dispBar.getBoundingClientRect = () => ({ left: b.x, top: b.y + (46 - app.els.main.scrollTop), width: b.w, height: b.h });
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

// ---- between FACE and the header, with a fold: the poses at the two ends differ
/// What a CSS transform about `at` does to a point.
const moved = (transform, [ox, oy]) => ([x, y]) => {
    let p = [x - ox, y - oy];
    for (const [, fn, args] of [...(transform || '').matchAll(/(\w+)\(([^)]*)\)/g)].reverse()) {
        const [a, b = 0] = args.split(',').map(parseFloat), [u, v] = p;
        if (fn === 'translate') p = [u + a, v + b]; else if (fn === 'translateY') p = [u, v + a]; else if (fn === 'scale') p = [u * a, v * a];
        else if (fn === 'rotate') { const c = Math.cos(a * Math.PI / 180), s = Math.sin(a * Math.PI / 180); p = [u * c - v * s, u * s + v * c]; } else assert.fail('unknown: ' + fn);
    }
    return [p[0] + ox, p[1] + oy];
};
const PLACE = { x: 250, y: 10 };                      // the upper left corner of the clock in the pocket
/// The app with a header that has sizes: `free` px for the clock. The parts of its rig are where their styles and their
/// animations put them, each animation at its end. With `app.late` an animation is at its start until somebody finishes it. Each animation in the log has the box of the two boards as it began
/// (`boards`), the size of the clock's place in the pocket (`seat`), and what the page shows.
async function journey({ pocket, free = 900, ...opts }) {
    const app = await page({ entry: 'skip', ...opts }), E = app.els, slot = E.dockSlot, dock = slot.querySelector('[data-dockbar]');
    for (const name of ['hdrLink', 'hdrPinA', 'hdrPinB', 'hdrDate', 'hdrTime']) E[name] = { style: {} };
    slot.offsetParent = {}; app.hdrDockAvail = () => free; app.state.hdrPose = pocket; app.sizeFaceCanvas = () => {};
    const px = (v) => parseFloat(v) || 0, last = (name) => app.log.findLast((a) => a.name === name && !a.gone && a.frames[0].transform !== undefined), at = (el, name) => { const a = last(name); return a ? a.frames.at(app.late && !a.ended ? 0 : -1).transform : el.style.transform; };
    const chain = { hdrDateHalf: ['hdrDateHalf', 'hdrFoldInner', 'hdrFoldWrap', 'dock'], hdrTimeHalf: ['hdrTimeHalf', 'dock'] }, seat = () => [px(dock.style.width), px(dock.style.height)];
    for (const [name, up] of Object.entries(chain)) E[name].getBoundingClientRect = () => {
        const { style } = E[name], [x, y, w, h] = ['left', 'top', 'width', 'height'].map((k) => px(style[k]));
        let points = [[x, y], [x + w, y], [x, y + h], [x + w, y + h]];
        for (const part of up) {
            const el = part === 'dock' ? dock : E[part], about = part === name ? [x + w / 2, y + h / 2] : (el.style.transformOrigin || '0 0').split(' ').map(px);
            points = points.map(moved(at(el, part), about));
        }
        const [xs, ys] = [0, 1].map((n) => points.map((p) => p[n] + (n ? PLACE.y : PLACE.x))), left = Math.min(...xs), top = Math.min(...ys), right = Math.max(...xs), bottom = Math.max(...ys);
        return { left, top, right, bottom, width: right - left, height: bottom - top };
    };
    dock.getBoundingClientRect = () => { const [w, h] = seat(), [left, top] = moved(at(dock, 'dock'), [0, 0])([0, 0]); return { left: left + PLACE.x, top: top + PLACE.y, width: w, height: h }; };
    app.boards = () => { const [a, b] = [E.hdrDateHalf, E.hdrTimeHalf].map((el) => el.getBoundingClientRect()), x = Math.min(a.left, b.left), y = Math.min(a.top, b.top); return { x, y, w: Math.max(a.right, b.right) - x, h: Math.max(a.bottom, b.bottom) - y }; };
    app.link = () => ['hdrLink', 'hdrPinA', 'hdrPinB'].map((name) => ['left', 'top', 'width', 'height'].map((k) => +px(E[name].style[k]).toFixed(3)));      // the link, and its two pins in it
    for (const el of [E.stageClock, dock, E.hdrFoldWrap, E.hdrFoldInner]) { const { animate } = el; el.animate = function (...a) {
        const was = { boards: app.boards(), link: app.link(), seat: seat(), turned: E.hdrFoldWrap.style['--link-turn'], at: performance.now() }, v = app.rv();
        return Object.assign(animate.apply(this, a), was, { docked: v.hdrDocked, empty: v.hdrEmpty, lifted: v.hdrLift, away: v.bayAway });
    }; }
    app.hinge = []; app.faces.hdrDate = { turn: (open) => app.hinge.push(open), setInverted: (open) => { app.standing = open; }, resize() {}, render() {}, setStandby() {}, setColonMode() {}, setBrightness() {}, applyDeviceFrame() {} };
    app.sizeHdrBar(); app.dock = dock; app.home = { boards: app.boards(), seat: seat() };
    return app;
}
const same = (a, b, what, within = 0.01) => { for (const side of ['x', 'y', 'w', 'h']) assert.ok(Math.abs(a[side] - b[side]) < within, `${what}, ${side}: ${a[side]} is not ${b[side]}`); };
/// Where a frame of the flying clock shows it.
const flown = (a, n) => { const { x, y, w, h } = a.rig, f = moved(a.frames.at(n).transform === 'none' ? '' : a.frames.at(n).transform, [x, y]), [left, top] = f([x, y]), [right, bottom] = f([x + w, y + h]); return { x: left, y: top, w: right - left, h: bottom - top }; };
/// Beats of the header's rig: the part, its first and last frame, its time and its delay.
const beats = (list) => list.map((a) => [a.name, ...a.frames.map((f) => f.transform?.replace(/[\d.]+(?=px)/g, (v) => +(+v).toFixed(3)) ?? 'width'), Math.round(a.opts.duration * 40), Math.round(a.opts.delay * 40)]);
const JOURNEYS = {
    'a flat bay to a closed pocket': { bay: 'flat', pocket: 'closed', to: 'timing' },
    'a stacked bay to an open pocket': { bay: 'stacked', pocket: 'open', to: 'timing' },
    'a closed pocket to a flat bay': { bay: 'flat', pocket: 'closed', to: 'display' },
    'an open pocket to a stacked bay': { bay: 'stacked', pocket: 'open', to: 'display' },
};
const start = (j, more) => journey({ bay: j.bay, pocket: j.pocket, section: j.to === 'display' ? 'timing' : 'display', ...more });
/// The seat has the clock, and the clock or the outline in the pocket is as it was before.
function arrived(app, j, what) {
    seated(app, j.to !== 'display', what);
    assert.deepEqual([app.state.hdrPose, app.state.facePose, app.state.hdrPoseAuto, !!app._hdrFolding, app.rv().hdrLift, app.standing], [j.pocket, j.bay, undefined, false, false, j.pocket === 'open'], what);
    same(app.boards(), app.home.boards, what + ': the rig of the header');
    const { transform, zIndex } = app.dock.style; assert.deepEqual([transform, zIndex, app.dock.dataset.pose, app.els.hdrFoldWrap.style.transform, app.els.hdrFoldInner.style.transform, app.els.hdrFoldWrap.style['--link-turn']], ['', '', j.pocket, '', '', undefined], what);
    assert.deepEqual([parseFloat(app.dock.style.width), parseFloat(app.dock.style.height)], app.home.seat, what);
}
const Wk = 34 * board.W / board.H, D = Wk + 24, turn = (from, to) => [`rotate(${from}deg)`, `rotate(${to}deg)`];
const UNDER = { flat: { x: PLACE.x, y: PLACE.y + D, w: 2 * Wk, h: 34 }, stacked: { x: PLACE.x + Wk, y: PLACE.y + D - 34, w: Wk, h: 68 } };

test('a room change with a fold: the flight takes the place of one beat of the header\'s own fold', async () => {
    const down = `translateY(${D.toFixed(3)}px)`, up = 'translateY(0px)';
    for (const [what, j] of Object.entries(JOURNEYS)) {
        // The fold as the key plays it. Its beats are the measure.
        const key = await journey({ ...atHeader, pocket: j.pocket === (j.to === 'display' ? 'open' : 'closed') ? 'open' : 'closed' }), closes = key.state.hdrPose === 'open';
        await key.foldPocket(closes); const own = beats(key.log);
        assert.deepEqual(own.map((b) => b[0]), closes ? ['dock', 'hdrFoldWrap', 'hdrFoldInner', 'dock', 'dock'] : ['dock', 'dock', 'hdrFoldInner', 'hdrFoldWrap', 'dock']);
        const app = await start(j), leaves = j.to !== 'display'; await toRoom(app, j.to);
        const at = app.log.findIndex((a) => a.name === 'stageClock'), fly = app.log[at], hdr = app.log.filter((a) => a !== fly), got = beats(hdr);
        assert.deepEqual([app.clock().length, at], [1, leaves ? 0 : app.log.length - 1], what + ': one flight, first or last');
        assert.deepEqual([fly.opts.duration, fly.opts.easing, fly.rig.pose, fly.stage, fly.pocket], [ms(520), EASE, j.bay, 'fly', false], what);
        // The hand-overs. In the place of the bay, and in that of the header's rig under the pocket.
        same(flown(fly, leaves ? 0 : -1), BAY[j.bay], what + ': on FACE');
        same(flown(fly, leaves ? -1 : 0), UNDER[j.bay], what + ': under the pocket'); same(fly.boards, UNDER[j.bay], what + ': the header\'s rig there');
        // The beats that are left are those of the key. The width of the pocket does not change.
        const expected = {
            'a flat bay to a closed pocket': () => [...own.slice(1, 3).map((b) => [...b.slice(0, 4), b[4] - 140]), own[3]],
            'a stacked bay to an open pocket': () => own.slice(2),
            'a closed pocket to a flat bay': () => [own[0], own[2], own[3]],
            'an open pocket to a stacked bay': () => own.slice(0, 3),
        }[what]();
        assert.deepEqual(got.map((b) => b[0]), expected.map((b) => b[0]), what);
        got.forEach((b, n) => { assert.deepEqual(b.slice(3), expected[n].slice(3), what); if (!/scale/.test(b[1] + b[2])) assert.deepEqual(b, expected[n], what); });
        for (const a of hdr.filter((h) => h.name === 'hdrFoldWrap')) assert.deepEqual(a.frames.map((f) => f['--link-turn']), a.frames.map((f) => f.transform.match(/-?\d+deg/)[0]), what);
        if (what === 'a flat bay to a closed pocket') { assert.deepEqual(got.slice(0, 2), [['hdrFoldWrap', ...turn(0, 90), 560, 0], ['hdrFoldInner', ...turn(0, 90), 500, 180]]); assert.equal(got[2][1], down); }
        if (what === 'a stacked bay to an open pocket') { assert.deepEqual(got[2].slice(1, 3), [down, up]); assert.equal(fly.turned, '90deg', 'the wraps are held folded'); }
        assert.deepEqual([app.hinge, own.length], [[j.bay === 'stacked' ? leaves : !leaves], 5], what + ': the switch in the hinge');
        // The pocket keeps its size, and is in the page on a phone too while the header's rig plays. No red light in it.
        for (const a of app.log) assert.deepEqual([a.seat, a.lifted, a.docked], [app.home.seat, true, a === fly ? leaves : true], what);
        for (const a of hdr) assert.deepEqual([a.empty, a.away, a.stage], [false, true, 'down'], what + ': the clock is in one place');
        assert.equal(fly.empty, true, what); arrived(app, j, what);
    }
    const css = readFileSync(new URL('../css/pcc-components.css', import.meta.url), 'utf8');
    assert.match(css, /\.tray\[data-empty\]\[data-lift\] \.dock__stage \{ visibility:hidden; \}/, 'the rig that waits under the pocket shows no outline');
});

test('the open room takes input while the clock of the header folds over it', async () => {
    for (const [what, j] of Object.entries(JOURNEYS)) {
        const app = await start(j), seen = [];
        for (const name of ['hdrFoldWrap', 'hdrFoldInner']) { const el = app.els[name], { animate } = el; el.animate = function (...a) { seen.push(show(app)); return animate.apply(this, a); }; }
        await toRoom(app, j.to); assert.equal(seen.length, 2, what);
        for (const now of seen) assert.deepEqual([has(one(now, '.tray'), 'data-lift'), has(one(now, '.app__frame'), 'inert')], [true, false], what);
    }
});

// A timer says when a beat is over. The animations have a clock of their own, and it can be behind.
test('the clock takes off, and glides home, from the end of its fold, also when the animations are late', async () => {
    for (const [what, j] of Object.entries(JOURNEYS)) {
        const app = await start(j), leaves = j.to !== 'display'; app.late = true; await toRoom(app, j.to);
        same(flown(app.clock()[0], leaves ? -1 : 0), UNDER[j.bay], what); app.late = false; arrived(app, j, what);
    }
    const [own, late] = [[], []];
    for (const list of [own, late]) { const app = await journey({ ...atHeader, pocket: 'open' }); app.late = list === late; await app.foldPocket(true); list.push(...beats(app.log)); }
    assert.deepEqual(late, own, 'the glide home of the key\'s own fold');
    const face = await page(flat), board = face.els.dispDateHalf, { getBoundingClientRect } = board, read = [];
    board.getBoundingClientRect = () => { read.push(face.log.map((a) => [a.name, a.ended])); return getBoundingClientRect(); };
    await face.setFacePose('stacked');
    assert.deepEqual(read, [[['dispBar', true], ['dispFoldWrap', true], ['dispFoldInner', true]]], 'the fold on FACE');
});

test('the link and its two screws have the places of the open clock from the first frame of the unfold', async () => {
    const open = (await journey({ ...atHeader, pocket: 'open' })).link(), closed = await journey({ ...atHeader, pocket: 'closed' });
    assert.notDeepEqual(closed.link(), open); assert.ok(open[1][2] > 0 && open[2][0] > open[1][0], 'they are laid');
    await closed.foldPocket(false); for (const a of closed.log) assert.deepEqual(a.link, open, 'the key: ' + a.name); assert.deepEqual(closed.link(), open, 'at rest');
    for (const [what, j] of Object.entries(JOURNEYS)) {
        const app = await start(j), rest = app.link(); await toRoom(app, j.to);
        for (const a of app.log) assert.deepEqual(a.link, open, `${what}: ${a.name}`); assert.deepEqual(app.link(), rest, what);
    }
});

test('a closed pocket in a narrow header: the clock is laid open as wide as it can be there', async () => {
    const free = 180, k = free / (2 * board.W), j = JOURNEYS['a flat bay to a closed pocket'];
    const app = await start(j, { free }); app.state.hdrPoseAuto = true; await toRoom(app, 'timing');
    const [fly, first] = app.log, glide = app.log.at(-1);
    same(first.boards, { x: PLACE.x, y: PLACE.y + free / 2 + 24, w: free, h: board.H * k }, 'under the pocket'); same(flown(fly, -1), first.boards, 'the hand-over');
    assert.deepEqual([app.state.hdrPoseAuto, app.state.hdrAutoHide], [true, undefined]); app.state.hdrPoseAuto = undefined; arrived(app, j, 'narrow');
    // The end of the glide is the clock at rest.
    glide.gone = false; Object.assign(app.dock.style, { transform: '' }); near(+glide.frames.at(-1).transform.match(/scale\((.*)\)/)[1], app.home.boards.w / (free / 2), 'the scale of the glide home');
});

test('when a journey is over the outline is in the pocket at once, while the clock still flies to FACE', async () => {
    for (const [what, j] of Object.entries(JOURNEYS).filter(([, o]) => o.to === 'display')) {
        const app = await start(j, { held: ['stageClock'] }); app.go('display'); await app.began('stageClock');
        await until(() => !app._hdrFolding, what); same(app.boards(), app.home.boards, what); assert.deepEqual([app.rv().hdrEmpty, app.rv().hdrLift, app.state.flying], [true, false, true], what);
        app.clock()[0].finish(); await until(() => !app._moving, what); arrived(app, j, what);
    }
});

test('a resize, or a hidden page, ends a journey at once in each of its parts', async (t) => {
    t.after(() => { document.visibilityState = 'visible'; });
    for (const [what, j] of Object.entries(JOURNEYS)) for (const part of ['stageClock', 'hdrFoldWrap', 'hdrFoldInner']) for (const [how, act] of [['resize', (app) => app.handleResize()], ['hidden', (app) => { document.visibilityState = 'hidden'; app.onVis(); }]]) {
        document.visibilityState = 'visible';
        const app = await start(j, { held: ['stageClock'] }), says = `${what}, ${part}, ${how}`; app.props.stackFoldTempo = 8;
        app.go(j.to); if (part !== 'stageClock' && j.to !== 'display') { await app.began('stageClock'); app.clock()[0].finish(); }
        await app.began(part); act(app); const n = app.log.length, turned = app.hinge.length;
        arrived(app, j, says); await until(() => !app._moving, says);
        await new Promise((done) => setTimeout(done, 60));
        assert.deepEqual([app.log.length, app.hinge.length], [n, turned], says + ': nothing of it comes after'); arrived(app, j, says);
    }
});

test('a request during a journey: its flight ends at once, its fold goes to its end, and then the other move plays', async () => {
    for (const [what, j] of Object.entries(JOURNEYS)) for (const part of ['stageClock', 'hdrFoldWrap']) {
        const app = await start(j, { held: ['stageClock 1'] }), says = `${what}, ${part}`, back = j.to === 'display' ? 'timing' : 'display', first = part === 'stageClock';
        app.go(j.to); if (!first && j.to !== 'display') { await app.began('stageClock'); app.clock()[0].finish(); }
        await app.began(part); app.go(back);
        if (first) assert.equal(app.clock()[0].ended, true, says);
        for (const a of app.clock()) a.finish();
        await until(() => { for (const a of app.clock()) a.finish(); return !app._moving; }, says);
        // Each journey that began has its whole fold. What is left of the first one after its fold takes no time.
        const folds = app.log.filter((a) => a.name === 'hdrFoldWrap'); assert.equal(folds.length, 2, says);
        assert.equal(app.clock().length, !first && j.to === 'display' ? 1 : 2, says);
        arrived(app, { ...j, to: back }, says);
    }
});

test('the room scrolls during a journey: its flight ends in the seat, and the fold under the pocket goes on', async () => {
    const gone = JOURNEYS['a flat bay to a closed pocket'], app = await start(gone, { held: ['stageClock'] });
    app.go('timing'); await app.began('stageClock'); app.els.main.scroll(5); arrived(app, gone, 'during the flight');
    await until(() => !app._moving, 'the end'); assert.equal(app.log.length, 1);
    // The place on FACE is measured when the clock leaves the pocket: a scroll before that changes the flight.
    const comes = JOURNEYS['a closed pocket to a flat bay'], other = await start(comes); other.go('display'); await other.began('hdrFoldWrap');
    other.els.main.scroll(5); assert.equal(other._hdrFolding, true); other.els.dispBar.getBoundingClientRect = () => ({ left: 300, top: 95, width: BAY.flat.w, height: BAY.flat.h });
    await until(() => !other._moving, 'FACE'); same(flown(other.clock()[0], -1), { ...BAY.flat, y: 95 }, 'where the bay is now'); arrived(other, comes, 'FACE');
});

test('FACE is scrolled while the clock folds under the pocket: a clock that the room would cut is on FACE at once', async () => {
    const place = { 'over the room': [-20, 0], 'cut at its upper edge': [54, 0], 'cut at its lower edge': [790, 0], 'all to be seen': [60, 1] };
    for (const [what, j] of Object.entries(JOURNEYS).filter(([, o]) => o.to === 'display')) for (const [where, [top, flights]] of Object.entries(place)) {
        const app = await start(j), says = `${what}, ${where}`; app.go('display'); await app.began('hdrFoldWrap');
        app.els.main.scroll(5); app.els.dispBar.getBoundingClientRect = () => ({ left: 300, top, width: BAY[j.bay].w, height: BAY[j.bay].h });
        await until(() => !app._moving, says); assert.equal(app.clock().length, flights, says); arrived(app, j, says);
        assert.equal(app.log.filter((a) => a.name.startsWith('hdrFold')).length, 2, says + ': the fold goes to its end');
    }
});

test('a journey has no fold where there is none to see, and one that fails ends in the seat', async (t) => {
    for (const [what, j] of Object.entries(JOURNEYS)) {
        const still = await start(j); still.canAnimate = () => false; still.go(j.to); arrived(still, j, what + ', without motion'); assert.deepEqual(still.log, []);
        if (j.to !== 'display') { const cut = await start(j); cut.els.dispBar.getBoundingClientRect = () => ({ left: 300, top: 40, width: BAY[j.bay].w, height: BAY[j.bay].h }); await toRoom(cut, j.to); arrived(cut, j, what + ', cut by the room'); assert.deepEqual(cut.log, []); }
    }
    const lost = errors(t);
    for (const [what, j] of Object.entries(JOURNEYS)) for (const part of ['stageClock', 'hdrFoldWrap']) {
        const app = await start(j); lost.length = 0; app.els[part].animate = () => { throw new Error('animate'); };
        await toRoom(app, j.to); assert.deepEqual(lost.map((a) => a.at(-1).message), ['animate'], what); arrived(app, j, `${what}, ${part} fails`);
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
    assert.deepEqual([[...new Set(begin.filter((s) => s[1] === 'row').map((s) => s[0]))].sort(), begin.filter((s) => s[1].startsWith('blank'))], [STAGE, []]);
    assert.ok(seen.some((s) => s[0] === 'entryDate' && s[1] === 'stands true'), 'the date row is the right way up'); seen.length = 0;
    app.nextFrame(); assert.deepEqual(of('row'), STAGE, 'nobody sees the clock on FACE, nor that of the header');
    app.clock()[0].finish(); await until(() => !app._moving, 'the landing');
    assert.deepEqual(seen.filter((s) => s[1] === 'row' && s[2] === 'pocket').map((s) => s[0]).sort(), HEADER, 'in the frame in which the clock lands'); seen.length = 0;
    app.nextFrame(); assert.deepEqual(of('drawn'), HEADER);
    // REVIEW and Standby have another painter.
    app.paintFaceAt(Date.now()); assert.deepEqual(of('row'), HEADER);
    // Back to FACE. Behind the stage it is not painted either.
    app.go('display'); await app.began('stageClock', 2); seen.length = 0; app.nextFrame(); assert.deepEqual(of('row'), STAGE);
    app.clock()[1].finish(); await until(() => !app._moving, 'FACE'); assert.deepEqual(of('row'), FACE, 'in the frame in which the clock lands');
    app.canAnimate = () => false; app.showStage(); seen.length = 0; app.nextFrame(); assert.deepEqual(of('row'), STAGE, 'the stage is up');
});

/// Watches the clock on FACE. `shown` has what its two boards show each time that the page is written with the clock on
/// FACE: the row of the frame, the front, BLANK and the theme. Nothing here draws a frame of the browser.
function watchFace(app) {
    const boards = {}, shown = [], draw = app.render;
    app.faces = Object.fromEntries(app.EMU_FACES.map((k) => { const b = boards[k] = { front: app.state.faceFront, blank: false, theme: app.state.theme }; return [k, {
        applyDeviceFrame(f) { b.frame = f; }, setFront(v) { b.front = v; }, setStandby(v) { b.blank = v; }, setTokens() { b.theme = document.documentElement.dataset.theme; },
        turn() {}, resize() {}, render() {}, setInverted() {}, setColonMode() {}, setBrightness() {}, setSegField() {} }]; }));
    app.render = function () { draw.call(this); if (app.state.section === 'display' && !app.rv().bayAway) shown.push(structuredClone([boards.dispDate, boards.dispTime])); };
    app.driveEmu(); return shown;
}
/// The ways onto FACE: the page before it, and what brings the clock.
const landed = (app) => until(() => !app._moving, 'the landing'), open = async (app) => { await app.openStage(); }, enter = async (app) => { app.go('display'); await landed(app); };
const still = (go) => (app) => { app.canAnimate = () => false; return go(app); };
/// `act` comes while the flight to FACE is on its way.
const during = (go, act) => async (app) => { go(app); await app.began('stageClock'); act(app); assert.equal(app.rv().bayAway, false, 'at once'); await landed(app); }, hide = (app) => { document.visibilityState = 'hidden'; app.onVis(); };
const fails = (go) => (app) => { app.els.stageClock.animate = () => { throw new Error('animate'); }; return go(app); };
const WAYS = {
    'Open, one flight': [{ bay: 'stacked' }, open], 'Open, with the fold': [{ bay: 'flat' }, open], 'Open without motion': [{}, still(open)],
    'Open, and the page is hidden': [{ bay: 'stacked', held: ['stageClock'] }, during(open, hide)], 'Open, and the window changes': [{ bay: 'stacked', held: ['stageClock'] }, during(open, (app) => app.handleResize())],
    'Open fails': [{ bay: 'stacked' }, fails(open), 'fails'],
    'from the header, one flight': [atHeader, enter], 'from the header, with the fold': [{ ...atHeader, bay: 'stacked' }, enter], 'from the header without motion': [atHeader, still(enter)],
    'from the header, and the page is hidden': [{ ...atHeader, held: ['stageClock'] }, during(enter, hide)], 'from the header, and the window changes': [{ ...atHeader, held: ['stageClock'] }, during(enter, (app) => app.handleResize())],
    'from the header, and the room scrolls': [{ ...atHeader, held: ['stageClock'] }, during(enter, (app) => app.els.main.scroll(5))],
    'from the header fails': [atHeader, fails(enter), 'fails'],
    'the header has no room for the clock': [atHeader, (app) => { app.state.hdrAutoHide = true; return enter(app); }],
    'a request that waits for the fold of the header': [atHeader, async (app) => { app.foldPocket(true); app.go('display'); await landed(app); }],
};

test('the clock on FACE is right in the first frame that shows it, whichever way it comes', async (t) => {
    t.after(() => { document.visibilityState = 'visible'; setTime(null); }); const lost = errors(t), digits = (ms) => new Date(ms).toISOString().slice(11, 19).replaceAll(':', '');
    const then = Date.UTC(2027, 0, 21, 12), now = Date.UTC(2027, 0, 23, 21, 34, 56);
    for (const [what, [opts, come, failing]] of Object.entries(WAYS)) for (const source of ['Standby', 'REVIEW, playing', 'REVIEW, paused']) {
        const says = `${what}, ${source}`; document.visibilityState = 'visible'; setTime(then); lost.length = 0;
        const app = await page(opts), shown = watchFace(app);
        // All of this changes while the clock is away, and no frame is drawn after it.
        let row = '2027-01-23', time = digits(now); setTime(now);
        if (source !== 'Standby') { app._reviewing = true; app._review = { playT: Date.UTC(2027, 1, 3, 4, 5, 6) / 1000 }; row = '2027-02-03'; time = '040506'; }
        if (source === 'REVIEW, paused') {       // the firmware's own frame at the playhead
            const frame = {}, t = app._review.playT; app._replay = { frame, t }; app._rvEmuKey = { frame, t, ok: true }; row = 'FIRMWARE'; time = '123456';
            app._rvEmu = Object.assign(Object.create(app.emu), { frame: () => ({ dateRow: row, time: { big: [...time].map(Number) } }), colonName: () => 'solid' });
        }
        app.setFaceFront('bare'); app.setTheme('light'); app.state.standby = true; await new Promise((done) => setTimeout(done));
        assert.equal(shown.length, 0, says + ': it is away');
        await come(app); await until(() => shown.length, says);
        for (const b of shown[0]) assert.deepEqual([b.frame.dateRow, b.frame.time.big.join(''), b.front, b.blank, b.theme], [row, time, 'bare', true, 'light'], says);
        assert.equal(lost.length, failing ? 1 : 0, says);
    }
});

test('a face that dc-lite builds while the clock is blank is dark from the start', async () => {
    const app = await startApp({ pccd: false }), said = []; app.state.standby = true;
    app.CFSVG = { createClockFaceSVG: () => ({ setStandby: (on) => said.push('blank ' + on), setInverted: () => said.push('stands'), render: () => said.push('drawn'), resize() {}, destroy() {} }) };
    const had = document.createElement; document.createElement = () => ({ style: {} });
    try { app.initEl('dispDate', { style: {}, parentElement: { querySelector: () => null, appendChild() {} } }); } finally { document.createElement = had; }
    assert.equal(said[0], 'blank true');
});
