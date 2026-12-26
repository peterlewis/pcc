process.env.TZ = 'Europe/London';               // the browser's zone
import test from 'node:test';
import assert from 'node:assert/strict';
import { run, startApp, withClock } from './app.mjs';
import { tick } from './fakes.mjs';
import { DEFAULT_CONFIG } from '../js/default-config.js';

const files = { 'config.txt': DEFAULT_CONFIG.replace('colon_mode = heartbeat', 'colon_mode = solid') };
const until = async (ok, what) => { for (let i = 0; i < 200; i++) { if (ok()) return; await tick(10); } assert.fail('never happened: ' + what); };
const connected = (app) => until(() => app.appMode() === 'connected' && app.cfgEd.from === 'clock', 'the clock connects and its file is read');
const place = (app) => { const e = app.emu.state(), S = app.session.S; return { face: [+e.lat.toFixed(4), +e.lon.toFixed(4)], sky: [+S.obs.lat.toFixed(4), +S.obs.lon.toFixed(4)], zone: app.emu.tz().zone }; };
const drills = (app) => ({ signal: app.emu.state().signal, lapse: app.emu.timelapseOn(), limits: app.emu.precision().t1, fade: app.emu.holdoverFadeOn() });
const typed = (app, lat, lon) => { app.els.emuLat = { value: String(lat) }; app.els.emuLon = { value: String(lon) }; app.rv().onSetLoc(); };
const GREENWICH = [51.4779, -0.0015], TOKYO = [35.6762, 139.6503], PARIS = [48.8566, 2.3522];
const HOME = { face: GREENWICH, sky: GREENWICH, zone: 'Europe/London' };

const NONE = { signal: true, lapse: false, limits: 1000, fade: false };          // as a clock starts

// A simulation in Tokyo without a signal, in time lapse, with the fade.
async function simulate(app) {
    app.setSim(true);
    app.frame(8000);
    typed(app, ...TOKYO);
    await until(() => app.emu.tz().zone === 'Asia/Tokyo', 'the zone of Tokyo');
    app.rv().onGpsSignal(); app.rv().onTimelapse(); app.rv().onHoldoverFade();
    assert.deepEqual([app.appMode(), place(app), drills(app)], ['simulation', { face: TOKYO, sky: TOKYO, zone: 'Asia/Tokyo' }, { signal: false, lapse: true, limits: 6, fade: true }]);
}

test('CONNECT ends a simulation, with its place and its switches', async () => {
    const app = await startApp({ files, left: true });
    await simulate(app);
    const rv = app.rv();
    assert.equal(rv.realDisabled, false, 'CONNECT DEVICE can be pressed');
    rv.onConnectReal();
    await connected(app);
    assert.equal(app.state.sim, false);
    assert.deepEqual([place(app).zone, drills(app)], ['Europe/London', NONE]);
    assert.equal(app.session.S.trails.size, 0, 'nothing of the simulated sky');
    run(app, 3, { lat: PARIS[0], lon: PARIS[1] });
    assert.deepEqual([place(app).face, place(app).sky], [PARIS, PARIS], 'the clock\'s own fix is the place');
});

test('the menu in the header connects during a simulation too', async () => {
    const app = await startApp({ files, left: true });
    app.setSim(true); app.frame(1000);
    app.rv().onHdrConnect();
    await connected(app);
    assert.equal(app.state.sim, false);
});

test('after DISCONNECT the app is in Standby, with what it had before', async () => {
    const app = await startApp({ files });
    await connected(app);
    run(app, 3, { lat: PARIS[0], lon: PARIS[1] });
    app.rv().onDisconnect();
    await tick(20);
    app.frame(200);
    const rv = app.rv();
    assert.deepEqual([app.appMode(), rv.hdrState ?? app.connInfo().state, app.cfgEd.from, app.state.colon], ['standby', 'STANDBY', 'app', 'heartbeat']);
    assert.deepEqual(place(app), HOME);
});

test('DISCONNECT ends a simulation, and nothing of it is left in the next one', async () => {
    const app = await startApp({ files, left: true });
    await simulate(app);
    app.rv().onDisconnect();
    assert.deepEqual([app.appMode(), app.connInfo().state, place(app), drills(app)], ['standby', 'STANDBY', HOME, NONE]);
    app.setSim(true);
    app.frame(8000);
    assert.deepEqual([place(app), drills(app), app.emu.state().locked], [HOME, NONE, true]);
});

test('a place set in Standby comes back after a simulation and after a clock', async () => {
    const app = await startApp({ files, left: true });
    typed(app, ...TOKYO);
    await until(() => app.emu.tz().zone === 'Asia/Tokyo', 'the zone of Tokyo');
    app.setSim(true);
    typed(app, ...PARIS);
    await until(() => app.emu.tz().zone === 'Europe/Paris', 'the zone of Paris');
    app.rv().onDisconnect();
    await until(() => app.emu.tz().zone === 'Asia/Tokyo', 'the zone of Tokyo again');
    assert.deepEqual(place(app), { face: TOKYO, sky: TOKYO, zone: 'Asia/Tokyo' });
    app.rv().onConnectReal();
    await connected(app);
    assert.equal(place(app).zone, 'Europe/London', 'the zone of that place is not the clock\'s');
    run(app, 2, { lat: PARIS[0], lon: PARIS[1] });
    app.rv().onDisconnect();
    await until(() => app.emu.tz().zone === 'Asia/Tokyo', 'the zone of Tokyo once more');
    assert.deepEqual(place(app), { face: TOKYO, sky: TOKYO, zone: 'Asia/Tokyo' });
});

test('the browser\'s answer about the location is for the simulation that asked', async () => {
    const app = await startApp({ files, left: true });
    app.setSim(true);
    assert.equal(app.geo.asked.length, 1);
    app.geo.answer(...PARIS);
    assert.deepEqual([place(app).face, place(app).sky], [PARIS, PARIS]);
    app.rv().onDisconnect();
    assert.deepEqual(place(app), HOME);
    app.setSim(true);
    app.rv().onConnectReal();
    await connected(app);
    run(app, 2, { lat: TOKYO[0], lon: TOKYO[1] });
    app.geo.answer(...PARIS);                    // too late
    app.frame(200);
    assert.deepEqual([place(app).face, place(app).sky], [TOKYO, TOKYO]);
});

test('the last click counts, also while the app connects', async () => {
    const app = await startApp({ files, left: true });
    app.rv().onConnectReal();                    // asks pccd
    app.setSim(true);                 // the answer is not here yet
    await tick(300);
    assert.deepEqual([app.appMode(), app.session.S.real, app._connecting], ['simulation', false, false]);
    app.rv().onConnectReal();
    await connected(app);
    assert.equal(app.state.sim, false);
    app.rv().onDisconnect();
    await tick(20);
    assert.deepEqual([app.appMode(), app.connInfo().state], ['standby', 'STANDBY']);
});

test('a clock without a fix has no place', async () => {
    const latlon = 'MODE_ISO8601_STD = off\nMODE_LATLON = on\n';
    const app = await startApp({ files: { 'config.txt': latlon } });
    await connected(app);
    let t = run(app, 3, { fix: false });
    assert.equal(app.emu.frame().dateRow, 'LAT  ----', 'the clock shows no position, and the face neither');
    run(app, 3, { from: t, lat: PARIS[0], lon: PARIS[1] });
    assert.match(app.emu.frame().dateRow, /48\.8|2\.3/);
});

test('pccd starts after the page: the settings come with the connection, not with the next regular question', async () => {
    const app = await startApp({ files, pccd: false });
    assert.equal(!!app.state.bridgeInfo, false);
    app.bridge.running = true;
    await app.connectRealDevice();
    await connected(app);
    assert.equal(app.state.colon, 'solid');
});

test('a page that was out of sight for hours paints once when it is seen again', async () => {
    const app = await withClock(), waiting = [], own = globalThis.requestAnimationFrame;
    globalThis.requestAnimationFrame = (f) => waiting.push(f);          // no browser runs these for a page that is hidden
    app._paintDue = false;                                              // the test app had no frames before this
    try {
        let painted = 0; app.drawCharts = () => painted++;
        for (let i = 0; i < 600; i++) app.onTick();
        assert.equal(waiting.length, 1);
        waiting.pop()();
        assert.equal(painted, 1);
        app.onTick(); app.onTick();
        assert.equal(waiting.length, 1, 'and it goes on');
    } finally { globalThis.requestAnimationFrame = own; }
});

test('REWIND: the player does not leap over the time that the tab was hidden', async () => {
    const app = await withClock(), frames = [], own = globalThis.requestAnimationFrame;
    let now = 5000;
    globalThis.requestAnimationFrame = (f) => frames.push(f);
    performance.now = () => now;
    try {
        const from = Math.floor(Date.now() / 1000) - 86400;
        app._review = { playT: from, tMin: from, tMax: from + 86400, source: 'pccd' }; app._replay = { seek() {}, prefetch() {}, kind: 'pccd' };
        app.reviewPlay();
        now += 16; frames.shift()();                          // a frame: 16 ms, played 120 times as fast
        const frame = app._review.playT - from;
        now += 60000; frames.shift()();                       // a minute in another tab: the browser ran no frame
        const back = app._review.playT - from - frame;
        assert.ok(Math.abs(frame - 1.92) < 0.01, `a frame moved it ${frame} s`);
        assert.ok(back <= 30, `back in the tab, it had moved ${back} s`);
    } finally { app.reviewPause(); delete performance.now; globalThis.requestAnimationFrame = own; }
});

test('REVIEW does not begin while the app connects: the connect starts the live buffers afresh', async () => {
    const app = await startApp({ left: true, files });
    const going = app.connectRealDevice();                      // a click on CONNECT; pccd has not answered yet
    app._review = { playT: Date.now() / 1000 - 60, source: 'pccd' }; app._replay = { seek() {}, prefetch() {}, kind: 'pccd' };
    app.rv().onReviewDrive();                                   // and a click on REVIEW in that moment
    await going;
    assert.deepEqual([!!app._reviewing, !!app._liveSnap, app.session.S.real], [false, false, true]);
});
