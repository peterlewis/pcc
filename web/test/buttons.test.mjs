// The two buttons go through the clock's own date board: its firmware says what a tap, a hold and both together are, and
// the time board's firmware does it. Nothing of that is the app's.
process.env.TZ = 'Europe/London';
import test from 'node:test';
import assert from 'node:assert/strict';
import { inside, run, startApp, withClock, withSim } from './app.mjs';
import { control } from './markup.mjs';
import { Buttons } from '../js/date-board.js';
import image from '../emu/date-fw.mjs';

// ---- the board by itself. Times are in ms of its own.
/// `act(b, wait)` presses; the bytes that the board sends come back with their times.
function sends(act, folded = false) {
    const b = new Buttons(image), out = []; let ms = 0;
    b.turn(folded);
    const wait = (n) => { for (let i = 0; i < n; i += 4) { ms += 4; for (const byte of b.run(4)) out.push([byte.toString(16), ms]); } };
    act(b, wait); wait(400);
    return { out, bytes: out.map(([byte]) => byte).join(' '), b };
}
const near = (out, times) => times.every((t, i) => Math.abs(out[i][1] - t) <= 24);      // it looks at them every 20 ms

test('a press that is over at once is still a tap, and two of them are two', () => {
    assert.equal(sends((b) => { b.press(1); b.letGo(1); }).bytes, '91');
    assert.equal(sends((b) => { b.press(2); b.letGo(2); }).bytes, '92');
    assert.equal(sends((b) => { for (let i = 0; i < 2; i++) { b.press(1); b.letGo(1); } }).bytes, '91 91');
    assert.equal(sends((b) => { b.letGo(1); }).bytes, '', 'a release without a press is none');
});

test('a button that is held goes on by itself, at the times of the board', () => {
    const { out, bytes } = sends((b, wait) => { b.press(1); wait(1300); b.letGo(1); });
    assert.equal(bytes, '91 91 91 91');
    assert.ok(near(out, [120, 840, 1040, 1240]), JSON.stringify(out));
});

test('both together are the stages of the menu, and too short they are nothing', () => {
    const { out, bytes } = sends((b, wait) => { b.press(1); b.press(2); wait(1700); b.letGo(1); b.letGo(2); });
    assert.equal(bytes, '94 95 93');
    assert.ok(near(out, [840, 1540, 1700]), JSON.stringify(out));
    assert.equal(sends((b, wait) => { b.press(1); b.press(2); wait(500); b.letGo(1); b.letGo(2); }).bytes, '');
    assert.equal(sends((b, wait) => { for (const n of [1, 2]) b.press(n, 900); for (const n of [1, 2]) b.letGo(n); wait(700); }).bytes, '94 93', 'a click that is told how long it lasts');
});

test('in a folded clock the board hangs upside down, and its firmware changes the two', () => {
    assert.equal(sends((b) => { b.press(1); b.letGo(1); }, true).bytes, '92');
    assert.equal(sends((b) => { b.press(2); b.letGo(2); }, true).bytes, '91');
});

test('the board runs only while a button is down and a moment after', () => {
    const { b } = sends((b, wait) => { b.press(1); wait(100); b.letGo(1); }), at = b.board.now;
    assert.equal(b.awake, false);
    b.run(5000);
    assert.equal(b.board.now, at);
});

// ---- in the app
/// Drawn frames of 10 ms, as a page draws them. `each(ms)` after every one.
function go(app, ms, each) { for (let i = 10; i <= ms; i += 10) { app._emuLast = app._idleLast = performance.now() - 10; app.driveEmu(); if (each) each(i); } }
const pointer = (el, type) => el.fire(type, { pointerId: 1, button: 0, detail: 1, currentTarget: { setPointerCapture() {} } });
const label = { 1: 'Button 1', 2: 'Button 2', both: 'Buttons 1 and 2' };
const hold = (app, which, ms, each) => { pointer(control(app, 'display', label[which]), 'pointerdown'); go(app, ms, each); pointer(control(app, 'display', label[which]), 'pointerup'); go(app, 200); };
const shows = (app) => app.fwModeKey(app.emu.state().mode);
const layer = (app) => app.emu.menuState().layer;
const THREE = 'MODE_ISO8601_STD = on\nMODE_WEEKDAY = on\nMODE_MOON = on\n';
/// A simulated clock with three modes on, in the middle of a second.
async function sim(t) {
    const app = await withSim(t);
    for (const m of ['WEEKDAY', 'MOON', 'ISO8601_STD']) app.command(`MODE_${m} = enabled`);
    app.frame(300);
    assert.equal(shows(app), 'iso8601');
    return app;
}

test('a tap goes to the next mode and back, and the app says what the clock shows', async (t) => {
    const app = await sim(t), seen = [];
    for (const which of [1, 1, 2, 2]) { hold(app, which, 60); seen.push(shows(app)); assert.equal(app.state.currentMode, shows(app)); }
    assert.deepEqual(seen, ['weekday', 'moon', 'weekday', 'iso8601']);
});

test('a held button steps at the times of the date board, on the clock itself too', async (t) => {
    for (const drawn of [false, true]) {
        const app = await sim(t), at = []; let was = shows(app);
        const step = (ms) => { if (shows(app) !== was) { was = shows(app); at.push(ms); } };
        if (drawn) { app.onFaceButtonDown('d-btn-1'); go(app, 1300, step); app.onFaceButtonUp('d-btn-1'); go(app, 300, step); }
        else hold(app, 1, 1300, step);
        assert.equal(at.length, 4, at.join());
        for (const [i, want] of [120, 840, 1040, 1240].entries()) assert.ok(at[i] >= want - 20 && at[i] <= want + 140, `step ${i + 1} at ${at[i]} ms`);    // a step waits for the end of a second's last tenth
        assert.equal(app.state.currentMode, shows(app));
    }
});

test('the upper button of the drawn clock goes on and the lower one back, folded and open', async (t) => {
    const app = await sim(t), tap = (id) => { app.onFaceButtonDown(id); go(app, 60); app.onFaceButtonUp(id); go(app, 200); return shows(app); };
    hold(app, 1, 60); const next = shows(app); hold(app, 2, 60);
    for (const [pose, upper, lower] of [['stacked', 'd-btn-1', 'd-btn-2'], ['flat', 'd-btn-2', 'd-btn-1']]) {
        app.state.facePose = pose;                               // open, the board has turned about the hinge, and its buttons with it
        assert.equal(tap(upper), next, pose); assert.equal(tap(lower), 'iso8601', pose);
        hold(app, 1, 60); assert.equal(shows(app), next, 'the one below the clock: ' + pose); hold(app, 2, 60);
        assert.equal(shows(app), 'iso8601');
    }
});

test('both open the menu when the date row says SETUP, and not before', async (t) => {
    const app = await sim(t);
    hold(app, 'both', 600);
    assert.deepEqual([layer(app), shows(app)], [0, 'iso8601'], 'too short: nothing');
    let row = ''; hold(app, 'both', 1000, () => { row = app.emu.frame().dateRow; });
    assert.deepEqual([row, layer(app)], ['SETUP', 1]);
    const { section } = app.emu.menuState(); hold(app, 1, 60);
    assert.notEqual(app.emu.menuState().section, section, 'a tap moves in the menu');
    assert.equal(shows(app), 'iso8601', 'and the clock keeps its mode');
    control(app, 'display', label.both).fire('click', { detail: 0 }); go(app, 1300);
    assert.equal(layer(app), 2, 'the click of a screen reader chooses');
});

test('one button and then the other is both: the step of the first is undone, in the app too', async (t) => {
    const app = await sim(t);
    app.onFaceButtonDown('d-btn-1'); go(app, 350);
    assert.notEqual(shows(app), 'iso8601');
    app.onFaceButtonDown('d-btn-2'); go(app, 1000);
    for (const b of ['d-btn-1', 'd-btn-2']) app.onFaceButtonUp(b);
    go(app, 300);
    assert.deepEqual([layer(app), shows(app), app.state.currentMode], [1, 'iso8601', 'iso8601']);
});

test('a clock on the wire gets one command for a step, and none for the menu', async () => {
    const app = await withClock({ files: { 'config.txt': THREE } }), sent = (act) => { const n = app.bridge.sent.length; act(); return app.bridge.sent.slice(n); };
    let at = run(app, 2);
    const tick = (n = 2) => { at = run(app, n, { from: at }); };
    const press = (which, ms) => { pointer(control(app, 'display', label[which]), 'pointerdown'); go(app, ms); pointer(control(app, 'display', label[which]), 'pointerup'); go(app, 300); tick(); };
    const lines = sent(() => press(1, 60));
    assert.equal(lines.length, 1, lines.join());
    assert.equal(lines[0], app.modeDef(shows(app)).mode + ' = enabled');
    assert.deepEqual(sent(() => { press('both', 1000); assert.equal(layer(app), 1); press(1, 60); press('both', 1000); press('both', 1700); }), []);
    // The mode on the display can be switched off in the menu. The picture goes to the next one, and the clock keeps its own.
    app.showMode('iso8601'); tick(); const mode = shows(app);
    const off = sent(() => { press(2, 60); press('both', 1000); press('both', 1000); press(1, 60); });      // the section before, its first item, open, off
    assert.deepEqual([off, layer(app), mode], [[], 3, 'iso8601']);
    assert.notEqual(shows(app), 'iso8601');
    const only = await withClock({ files: { 'config.txt': 'MODE_WEEKDAY = on\n' } }), before = only.bridge.sent.length;
    hold(only, 1, 60); run(only, 2);
    assert.equal(only.bridge.sent.length, before, 'with one mode on nothing changes, so nothing goes out');
});

test('without a clock the menu opens too, and closes by itself after 15 seconds', async () => {
    const app = inside(await startApp({ clock: false, left: true }));
    let row = ''; hold(app, 'both', 1000, () => { row = app._frame.dateRow; });
    assert.deepEqual([row, layer(app), app._frame.dateRow], ['SETUP', 1, 'CAL']);
    go(app, 14000); assert.equal(layer(app), 1);
    go(app, 1500); assert.equal(layer(app), 0);
    assert.match(app._frame.dateRow, /^\d{4}-\d\d-\d\d$/);
    hold(app, 'both', 600); assert.match(app._frame.dateRow, /^\d{4}-\d\d-\d\d$/, 'too short');
    app.command('MODE_WEEKDAY = enabled'); app.command('MODE_ISO8601_STD = enabled');
    hold(app, 1, 60); assert.equal(app.state.currentMode, 'weekday', 'and a tap goes to the next mode');
    assert.equal(app.appMode(), 'standby');
});

test('REVIEW ends a press, and the clock behind it does not go on stepping', async (t) => {
    const app = await sim(t);
    app.onFaceButtonDown('d-btn-1'); go(app, 60);
    app._review = { playT: Date.now() / 1000 - 60, source: 'pccd' }; app._replay = { seek() {}, kind: 'pccd' }; app.enterReview();
    go(app, 1500); app.exitReview(); go(app, 1500);
    const now = shows(app); assert.notEqual(now, 'iso8601', 'the tap itself counts'); go(app, 1000);
    assert.deepEqual([shows(app), app.state.currentMode], [now, now]);
    app.onFaceButtonUp('d-btn-1'); go(app, 200);
    assert.equal(shows(app), now);
});

// ---- REBOOT: both held for more than four seconds
const REBOOT = 4500;
test('REBOOT on the buttons restarts a simulated clock, as REBOOT on DEVICE does', async (t) => {
    const app = await sim(t); let row = '';
    hold(app, 1, 60); assert.notEqual(shows(app), 'iso8601');
    pointer(control(app, 'display', label.both), 'pointerdown'); go(app, REBOOT, () => { row = app.emu.frame().dateRow; });
    assert.equal(row, 'REBOOT');
    pointer(control(app, 'display', label.both), 'pointerup'); go(app, 200);
    assert.deepEqual([app.session.S.rebooting, layer(app), app.emu.state().locked], [true, 0, false]);
    app.session.S.rebooting = false; go(app, 9000);
    assert.equal(app.emu.state().locked, true, 'and it has its fix again');
    assert.match(app.emu.frame().dateRow, /^\d{4}-\d\d-\d\d$/);
});

test('REBOOT on the picture of a clock closes the menu, and nothing goes to the clock', async () => {
    const app = await withClock({ files: { 'config.txt': THREE } });
    run(app, 2); hold(app, 1, 60); assert.equal(shows(app), 'weekday');
    const before = app.bridge.sent.length; let row = '';
    pointer(control(app, 'display', label.both), 'pointerdown'); go(app, REBOOT, () => { row = app.emu.frame().dateRow; });
    assert.equal(row, 'REBOOT');
    pointer(control(app, 'display', label.both), 'pointerup'); go(app, 200);
    // The clock itself has not restarted, so its picture has not either.
    assert.deepEqual([layer(app), shows(app), app.state.currentMode, app.emu.state().locked, app.emu.precision().level], [0, 'weekday', 'weekday', true, 'P3']);
    assert.match(app.emu.frame().dateRow, /day$/);
    assert.equal(app.bridge.sent.length, before);
});
