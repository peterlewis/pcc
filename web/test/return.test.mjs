// The connection goes away and comes back. The clock ran on, or it started again, or nobody wants it any more.
process.env.TZ = 'Europe/London';
import test from 'node:test';
import assert from 'node:assert/strict';
import { inside, run, second, setTime, startApp } from './app.mjs';
import { control, pressOn } from './markup.mjs';
import { tick } from './fakes.mjs';
import { DEFAULT_CONFIG } from '../js/default-config.js';

const files = { 'config.txt': DEFAULT_CONFIG };
const until = async (ok, what) => { for (let i = 0; i < 700; i++) { if (ok()) return; await tick(10); } assert.fail('never happened: ' + what); };
const list = (app) => app.cfgEd.list().map((c) => [c.key, c.to, c.on]);
const face = (app) => app.emu.frame().dateRow.trim();
const asked = /^(tc|adev|hdev)_dump = on$|^(nmea|pps|brightness_report) = /;     // what every connection may ask for
const sent = (app) => app.bridge.sent.splice(0).filter((l) => !asked.test(l));

/// Connected, the file read, and the clock with a count of pulses that says it runs for a long time.
async function start() {
    const app = await startApp({ files });
    await until(() => app.appMode() === 'connected' && app.cfgEd.from === 'clock', 'the clock connects');
    run(app, 3, { from: Math.floor(Date.now() / 1000) - 2 });
    app.bridge.sent.length = 0;
    return app;
}
/// The clock sends a second every 50 ms until the app is with it again and its file is read. `seq`: its count of pulses now.
async function back(app, seq) {
    let i = 0;
    app._cfgRead = null;
    await until(() => { if (i++ % 5 === 0) run(app, 1, seq == null ? {} : { seq: seq + i / 5 }); return app.appMode() === 'connected' && app._cfgRead && !app._connecting; }, 'the app is with the clock again');
    run(app, 2, seq == null ? {} : { seq: seq + 1000 });
}
const say = (app, text) => { app.els.textInput = { value: text }; app.rv().onSendText(); };

test('pccd starts again while the clock runs on: the app goes on where it was', async () => {
    const app = await start();
    pressOn(app, 'devbright', 'SOLID'); say(app, 'HELLO');
    assert.deepEqual(sent(app), ['colon_mode = solid', 'text = HELLO', 'MODE_TEXT = enabled']);
    app.bridge.drop();
    assert.deepEqual([app.appMode(), app.state.linkLost], ['standby', 'lost']);
    await back(app);
    assert.deepEqual([app.state.mode, app.state.text, face(app), app.state.colon, app.emu.colonName()], ['text', 'HELLO', 'HELLO', 'solid', 'solid']);
    assert.deepEqual([list(app), sent(app)], [[['colon_mode', 'solid', 'save']], []], 'the clock has it still, and gets nothing again');
    app.rv().onDisconnect(); await tick(20);
    assert.deepEqual(sent(app).filter((l) => /text/i.test(l)), ['mode_text = disabled'], 'the text goes with the app, as if nothing had been');
});

test('a look at the drive changes nothing on the display, until its file has changed', async () => {
    const app = await start();
    say(app, 'HELLO');
    await app.readClockDrive('pick');
    app.frame(400);                                  // a row comes with the next second
    assert.deepEqual([app.state.mode, face(app)], ['text', 'HELLO']);
    app.rv().oStandby();
    await app.readClockDrive('pick');
    assert.equal(app.state.standby, true);
    app.rv().oStandby(); say(app, 'HELLO');
    app.bridge.drive['config.txt'] = DEFAULT_CONFIG.replace('colon_mode = heartbeat', 'colon_mode = toggle');   // saved by another program
    assert.match(DEFAULT_CONFIG, /^MODE_TEXT\s*= disabled/m);
    await app.readClockDrive('pick');
    app.frame(200);
    assert.deepEqual([app.state.mode, app.state.colon], ['time', 'toggle'], 'the clock has read it, and it says no text');
});

test('the clock starts again: it runs its file, and what was sent is an edit', async () => {
    const app = await start();
    pressOn(app, 'devbright', 'SOLID'); say(app, 'HELLO');
    sent(app);
    run(app, 1, { seq: 2 });                         // behind pccd: the connection stays, and the count begins anew
    await until(() => app.state.linkLost === 'lost', 'the app sees the restart');
    await back(app, 5);
    assert.deepEqual([app.state.mode, app.state.colon, app.emu.colonName(), list(app)], ['time', 'heartbeat', 'heartbeat', [['colon_mode', 'solid', 'both']]]);
    assert.match(face(app), /^\d{4}-\d\d-\d\d$/);
    app.rv().onDisconnect(); await tick(20);
    assert.deepEqual(sent(app), [], 'nothing of the time before is put back');
});

test('REBOOT DEVICE is a restart, whatever the clock sends after it', async () => {
    const app = await start();
    pressOn(app, 'devbright', 'SOLID');
    app.rv().onReboot(); app.rv().onReboot();
    assert.deepEqual(sent(app), ['colon_mode = solid', 'reboot']);
    await until(() => app.state.linkLost === 'lost', 'the app waits for the clock');
    await back(app);
    assert.deepEqual([app.state.colon, list(app)], ['heartbeat', [['colon_mode', 'solid', 'both']]]);
});

test('a control that is used while the app waits is an edit, and the clock keeps what it had', async () => {
    const app = await start();
    app.bridge.drop();
    pressOn(app, 'devbright', 'SOLID'); say(app, 'BYE');
    assert.deepEqual(list(app), [['colon_mode', 'solid', 'both']]);
    await back(app);
    assert.deepEqual([app.state.colon, app.emu.colonName(), app.state.mode, list(app), sent(app)], ['heartbeat', 'heartbeat', 'time', [['colon_mode', 'solid', 'both']], []]);
    app.rv().onCfgSend();
    assert.deepEqual([sent(app), app.state.colon], [['colon_mode = solid'], 'solid']);
});

test('SIMULATE while the app waits for the clock: a simulation with the settings of the app', async () => {
    const app = await start();
    pressOn(app, 'devbright', 'SOLID'); sent(app);
    app.bridge.plugged = false; app.bridge.drop();
    control(app, 'display', 'Simulate');             // FACE has it too
    pressOn(app, 'connect', 'Simulate');
    app.frame(1000);
    assert.deepEqual([app.appMode(), app.state.linkLost, app.cfgEd === app.appCfg, app.state.colon, app.emu.colonName()], ['simulation', null, true, 'heartbeat', 'heartbeat']);
    pressOn(app, 'devbright', 'TOGGLE');
    assert.deepEqual(list(app), []);
    app.bridge.plugged = true;                       // the clock is back meanwhile
    await tick(2500);
    assert.equal(app.appMode(), 'simulation');
    app.rv().onConnect();                            // STOP SIMULATION
    assert.deepEqual([app.appMode(), app.state.linkLost], ['standby', null]);
    await app.askPccd();                             // its regular question: the page of pccd connects by itself
    await back(app);
    assert.deepEqual([app.state.colon, list(app), sent(app)], ['heartbeat', [], []]);
});

test('a try that breaks off before the first pulse does not end the visit', async () => {
    const app = await start();
    pressOn(app, 'devbright', 'SOLID'); sent(app);
    app.bridge.drop();
    await until(() => app.session.S.real, 'connected, and the clock has said nothing yet');
    app.bridge.drop();
    await until(() => app.state.linkLost === 'lost', 'gone again');
    await back(app);
    assert.deepEqual([list(app), app.state.colon], [[['colon_mode', 'solid', 'save']], 'solid'], 'the clock has it still');
});

const LONG = 'THIS TEXT IS LONG ENOUGH TO SCROLL';
test('a text that was typed while the app waits is not what the clock showed, after a try that broke off', async () => {
    const app = await start();
    app.bridge.drop();
    say(app, LONG);
    await until(() => app.session.S.real, 'connected, and the clock has said nothing yet');
    app.bridge.drop();
    await until(() => app.state.linkLost === 'lost', 'gone again');
    sent(app);
    await back(app);
    await tick(1200);                                // a text that scrolls sends a part about three times a second
    assert.deepEqual([app.state.mode, /^\d{4}-/.test(face(app)), sent(app)], ['time', true, []]);
});
test('a long text that was typed while the app waits does not scroll on the clock that is back', async () => {
    const app = await start();
    app.bridge.drop();
    say(app, LONG);
    assert.deepEqual(sent(app), []);
    let i = 0, t = Math.floor(Date.now() / 1000);    // back without a fix: the app waits for a pulse, up to three seconds
    await until(() => { if (i++ % 20 === 0) for (const l of second(t++, { fix: false })) app.bridge.line(l); return app.appMode() === 'connected' && !app._connecting; }, 'the app is with the clock again');
    assert.deepEqual(sent(app), []);
});
test('a brightness that was set just before the clock is back does not go to it', async () => {
    const app = await start();
    app.bridge.drop();
    app.devBright(0.4);                              // the slider rests for 200 ms before it sends
    const tried = app.keepConnected();               // the clock is back in that moment, and has sent no pulse yet
    await tick(600);
    assert.deepEqual([app.appMode(), !!app._connecting, sent(app)], ['connected', true, []]);
    await tried;
});
test('TRY NOW while pccd has no port yet: the visit goes on when the clock is back', async () => {
    const app = await start();
    say(app, 'HELLO'); sent(app);
    app.bridge.plugged = false; app.bridge.drop();
    await app.rv().onConnectReal();
    assert.equal(app.state.linkLost, 'lost');
    app.bridge.plugged = true;
    await back(app);
    assert.deepEqual([app.state.mode, face(app)], ['text', 'HELLO']);
    sent(app); app.rv().onDisconnect(); await tick(30);
    assert.deepEqual(sent(app).filter((l) => /text/i.test(l)), ['mode_text = disabled'], 'DISCONNECT takes the text back');
});
test('CONNECT DEVICE without a clock, then a simulation: after it the page connects by itself as always', async () => {
    const app = inside(await startApp({ files, clock: false }));
    await app.rv().onConnectReal();
    assert.equal(app.state.linkLost, 'none');
    app.rv().onConnect(); app.frame(500);            // SIMULATE
    assert.deepEqual([app.appMode(), app.state.linkLost], ['simulation', null]);
    app.rv().onConnect();                            // STOP SIMULATION
    app.bridge.plugged = true;
    await app.askPccd();                             // its regular question
    await until(() => app.appMode() === 'connected', 'the page of pccd connects by itself');
});

test('the clock comes back without GPS: the app waits three seconds for a pulse, and no longer', async (t) => {
    const app = await start();
    pressOn(app, 'devbright', 'SOLID'); sent(app);
    app.bridge.drop(); app._cfgRead = null;
    let now = Math.floor(Date.now() / 1000), i = 0; t.after(() => setTime(null));
    await until(() => { setTime(now * 1000 + (i++ % 5) * 200); if (i % 5 === 0) { now++; run(app, 1, { from: now, fix: false }); } return app.appMode() === 'connected' && !app._connecting && app._cfgRead; }, 'the app goes on without a pulse');
    assert.deepEqual(list(app), [['colon_mode', 'solid', 'both']], 'it may have started again, so this is an edit');
});

// pccd 0.11.0 has room for 8 connections. What comes on top while the page loads, it drops.
test('the page that pccd serves asks again soon when an answer gets lost', async () => {
    for (const [nth, what] of [[1, 'is pccd there'], [2, 'is its clock still there, before it connects']]) {
        const app = await startApp({ files, lost: (path, n) => path === '/health' && n === nth });
        await until(() => app.appMode() === 'connected' && app.state.bridgeInfo, what);
    }
});

test('without pccd it asks four times soon, and then as often as always', async () => {
    const app = await startApp({ pccd: false });
    for (let i = 0; i < 9; i++) await app.keepConnected(null);
    assert.equal(app._tries, 4);
    app.setLeft(true); clearTimeout(app._retry);
});

test('DISCONNECT and SIMULATE stop an attempt that is on its way', async () => {
    for (const click of ['onDisconnect', 'onConnect']) {              // onConnect: SIMULATE
        const app = await start();
        app.bridge.drop();
        let open = null;                             // pccd takes its time to answer
        const real = app.realdev.detectBridge, health = app.bridge.routes['/health'];
        app.bridge.routes['/health'] = () => new Promise((r) => { open = () => r(Response.json({ pccd: 1, version: '0.11.0', device: app.bridge.device, serial_open: true })); });
        app.keepConnected({ pccd: 1, device: app.bridge.device, serial_open: true });
        await until(() => app._connecting && open, 'the attempt runs');
        app.rv()[click]();
        app.bridge.routes['/health'] = health; delete app.bridge.routes['/health'];
        open();
        await tick(100);
        app.frame(500);
        assert.deepEqual([app.appMode(), app.state.linkLost, app.session.S.real, app.bridge.sockets.filter((s) => s.open).length],
            [click === 'onDisconnect' ? 'standby' : 'simulation', null, false, 0], click);
        assert.equal(app.session.S.connected, click === 'onConnect');
        assert.equal(app.realdev.detectBridge, real);
        await tick(1500);
        assert.equal(app.appMode(), click === 'onDisconnect' ? 'standby' : 'simulation', click + ': nothing comes later');
    }
});

test('CONNECT right after DISCONNECT connects, while the attempt that was given up still waits for pccd', async () => {
    const app = await start();
    app.bridge.drop();
    let open = null;                                 // pccd takes its time to answer
    app.bridge.routes['/health'] = () => new Promise((r) => { open = () => r(Response.json({ pccd: 1, version: '0.11.0', device: app.bridge.device, serial_open: true })); });
    app.keepConnected({ pccd: 1, device: app.bridge.device, serial_open: true });
    await until(() => app._connecting && open, 'the attempt runs');
    app.rv().onDisconnect();
    delete app.bridge.routes['/health'];             // the next question is answered at once
    app.rv().onConnectReal();
    await until(() => app.appMode() === 'connected' && !app._connecting, 'the click connects');
    open();                                          // the answer for the attempt that was given up
    await tick(100);
    app.frame(500);
    assert.deepEqual([app.appMode(), app._left, !!app._connecting, app.bridge.sockets.filter((s) => s.open).length], ['connected', false, false, 1]);
    app.setLeft(true); clearTimeout(app._retry);
});

test('one answer of pccd that gets lost changes nothing, and two in a row say that it is gone', async () => {
    const app = await start(), had = app.state.bridgeInfo, asked = () => app.bridge.asked.filter((a) => a.path === '/health').length;
    assert.ok(had && app.rv().wayPccd.startsWith('RUNNING'));
    app.bridge.routes['/health'] = () => { delete app.bridge.routes['/health']; throw new TypeError('Failed to fetch'); };
    const before = asked();
    await app.askPccd();
    assert.equal(asked(), before + 1);
    assert.equal(app.state.bridgeInfo, had, 'the app knows of pccd what it knew');
    await until(() => asked() > before + 1, 'it asks again soon, not after 15 s');
    await tick(20);
    assert.deepEqual(app.state.bridgeInfo, had);
    app.bridge.running = false;                      // pccd has ended
    await app.askPccd();
    await until(() => app.state.bridgeInfo === null, 'the second answer in a row that is lost');
    assert.equal(app.rv().wayPccd, 'NOT RUNNING');
    app.bridge.running = true;
    await app.askPccd();
    assert.ok(app.state.bridgeInfo, 'and it is known again with its first answer');
    app.setLeft(true); clearTimeout(app._retry);
});

test('the drive is read for a clock that is there, and for nothing else', async () => {
    const app = await start();
    let picked = 0;
    window.showDirectoryPicker = async () => { picked++; throw Object.assign(new Error('closed'), { name: 'AbortError' }); };
    assert.equal(app.rv().readCfgDisabled, false);
    app.rv().onDisconnect(); await tick(20);
    for (const mode of ['standby', 'simulation']) {
        if (mode === 'simulation') { app.setSim(true); app.frame(500); }
        assert.equal(app.appMode(), mode);
        assert.equal(app.rv().readCfgDisabled, true, mode);
        await app.readClockDrive('pick');
        assert.deepEqual([picked, app.cfgEd === app.appCfg, app.cfgEd.from, app._cfgRead], [0, true, 'app', null], mode);
    }
});

for (const [name, seq] of [['ran on', null], ['started again', 3]])
    test(`the clock ${name}: the sky and the positions of the hours before are there again`, async () => {
        const app = await start(), S = app.session.S, held = () => [S.posHist.length, S.dopHist.length, S.fixHist.length];
        run(app, 120, { from: Math.floor(Date.now() / 1000) - 130 });
        app.saveSkyHistory();
        const had = held();
        app.bridge.drop();
        assert.deepEqual(held(), [0, 0, 0]);
        // The lines of the receiver come before the pulse that says if it ran on.
        let i = 0, t = Math.floor(Date.now() / 1000);
        await until(() => { if (i++ % 5 === 0) for (const l of second(t++, seq == null ? {} : { seq: seq + i / 5 })) if (i > 40 || !/PMTXTS/.test(l)) app.bridge.line(l); return app.appMode() === 'connected' && !app._connecting; }, 'the app is with the clock again');
        run(app, 2, { from: t, ...(seq == null ? {} : { seq: seq + 1000 }) });
        held().forEach((n, i) => assert.ok(n > had[i], `${n} points, and ${had[i]} before`));
    });

test('DISCONNECT leaves a text that was saved', async () => {
    const app = await start();
    say(app, 'HELLO');
    app.setState({ cfgWrite: true });
    const ed = app.cfgEd; ed.edit(ed.wanted.replace(/^MODE_TEXT\s*=.*$/m, 'MODE_TEXT = on').replace(/^text\s*=.*$/m, 'text = HELLO'));
    await app.saveSettings();
    assert.match(app.bridge.text('config.txt'), /^MODE_TEXT = on$/m);
    sent(app);
    app.rv().onDisconnect(); await tick(20);
    for (const l of sent(app).filter((l) => /text/i.test(l))) assert.equal(l, 'text = HELLO', 'the clock goes on as its file says');
});

test('the drive appears after the connection: its file is read then, without a click', async () => {
    const app = await startApp({ files }), route = app.bridge.routes['/drive'];
    app.bridge.routes['/drive'] = () => new Response('', { status: 404 });
    await until(() => app.appMode() === 'connected', 'the clock connects');
    await tick(600);                                 // the app looks 0.4 s after the connection
    assert.equal(app.cfgEd.from, 'unread');
    app.bridge.routes['/drive'] = route;
    await until(() => app.cfgEd.from === 'clock', 'the file is read');
});

for (const waiting of [0, 1, 120])
    test(`the computer slept for eight hours, and ${waiting} s of lines were waiting for the page: the visit goes on`, async (t) => {
        let now = Date.UTC(2026, 11, 20, 12) / 1000;
        setTime(now * 1000); t.after(() => setTime(null));
        const app = await startApp({ files }), count = 500000 - now, hear = (s) => { for (const l of second(s, { seq: count + s })) app.bridge.line(l); app.frame(100); };
        await until(() => app.appMode() === 'connected' && app.cfgEd.from === 'clock', 'the clock connects');
        for (let i = 0; i < 5; i++, now++) { setTime(now * 1000 + 20); hear(now); }
        say(app, 'HELLO'); pressOn(app, 'devbright', 'SOLID');
        const slept = now; now += 8 * 3600; setTime(now * 1000 + 300);
        for (let i = 0; i < waiting; i++) hear(slept + i);           // the browser hands these over when it wakes up
        app.bridge.drop(); app._cfgRead = null;
        let i = 0;
        await until(() => { if (i++ % 100 === 0) { now++; setTime(now * 1000 + 20); hear(now); } return app.appMode() === 'connected' && app._cfgRead && !app._connecting; }, 'the app is with the clock again');
        assert.deepEqual(list(app), [['colon_mode', 'solid', 'save']], 'the clock has it already');
        sent(app); app.rv().onDisconnect(); await tick(30);
        assert.deepEqual(sent(app).filter((l) => /text/i.test(l)), ['mode_text = disabled']);
    });
