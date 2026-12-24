// The page before the emulator has loaded: it needs two downloads, and a browser without WebAssembly never has one.
import test from 'node:test';
import assert from 'node:assert/strict';
import { inside, startApp, until, withClock } from './app.mjs';
import { page, press, words } from './markup.mjs';

/// Every room is drawn, the seconds go by and the charts are painted, all without the emulator. Returns what each room says.
function rooms(app, what) {
    return Object.fromEntries(app.SECTIONS.map((sec) => {
        try {
            app.go(sec); app.onTick(); app.onTickStats?.(); app.drawCharts(); app.frame(200);
            return [sec, words(page(app, sec))];
        } catch (e) { assert.fail(`${what}, ${sec}: ${e.stack.split('\n').slice(0, 3).join(' | ')}`); }
    }));
}

test('SIMULATE works before the emulator is there, and the simulation begins when it comes', async () => {
    const app = inside(await startApp({ clock: false, left: true })), emu = app.emu;
    app.emu = undefined;
    rooms(app, 'Standby');
    app.go('connect'); press(app, 'connect', 'Simulate');
    assert.equal(app.appMode(), 'simulation');
    rooms(app, 'Simulation');
    press(app, 'connect', 'Stop the simulation');
    assert.equal(app.appMode(), 'standby');
    app.go('connect'); press(app, 'connect', 'Simulate');
    app.emu = emu;
    for (let i = 0; i < 20; i++) { app.frame(1000); app.onTick(); }
    assert.ok(app.session.S.lastRxT > 0, 'the simulated clock sends');
});

test('a clock and REVIEW without the emulator', async () => {
    const app = await withClock(), emu = app.emu;
    app.emu = undefined;
    rooms(app, 'Connected');
    app._review = { playT: Date.now() / 1000 - 60, source: 'pccd' }; app._replay = { seek() {}, kind: 'pccd' };
    app.enterReview();
    rooms(app, 'REVIEW');
    app.exitReview();
    app.emu = emu;
});
