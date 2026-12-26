process.env.TZ = 'Asia/Tokyo';                  // the browser's zone, far from UTC
import test from 'node:test';
import assert from 'node:assert/strict';
import { inside, readout, run, startApp } from './app.mjs';
import { pressOn } from './markup.mjs';
import { tick } from './fakes.mjs';
import { DEFAULT_CONFIG } from '../js/default-config.js';

const files = { 'config.txt': DEFAULT_CONFIG };
const until = async (ok, what) => { for (let i = 0; i < 200; i++) { if (ok()) return; await tick(10); } assert.fail('never happened: ' + what); };
async function withClock(opts = {}) {
    const app = await startApp({ files, ...opts });
    if (opts.left) app.rv().onConnectReal();
    await until(() => app.appMode() === 'connected' && app.cfgEd.from === 'clock', 'the clock connects and its file is read');
    return app;
}
/// The lines that the clock gets when the app does this.
const sent = (app, act) => { const n = app.bridge.sent.length; act(); return app.bridge.sent.slice(n); };
const type = (app, name, value) => { app.els[name] = { value }; };
const row = (app) => { app.frame(1500); return app.emu.frame().dateRow; };
const errors = (app) => app.session.S.nmeaLog.filter((l) => l.err).map((l) => l.text);

test('DIAGNOSTICS: OFF ends the display that was on', async () => {
    const app = await withClock();
    run(app, 2);
    const date = row(app);
    assert.deepEqual(sent(app, () => pressOn(app, 'devadvanced', 'DISPLAY TEST')), ['MODE_DISPLAYTEST = enabled']);
    assert.notEqual(row(app), date);
    assert.deepEqual(sent(app, () => pressOn(app, 'devadvanced', 'SAT VIEW')), ['MODE_SATVIEW = enabled', 'MODE_DISPLAYTEST = disabled']);
    assert.deepEqual(sent(app, () => pressOn(app, 'devadvanced', 'OFF')), ['MODE_ISO8601_STD = enabled', 'MODE_SATVIEW = disabled']);
    assert.deepEqual([app.state.diag, row(app)], ['off', date]);
});

test('TEXT: an empty field sends nothing, CLEAR brings the clock back', async () => {
    const app = await withClock();
    for (const empty of ['', '   ']) { type(app, 'textInput', empty); assert.deepEqual(sent(app, () => app.rv().onSendText()), []); }
    assert.deepEqual([sent(app, () => pressOn(app, 'display', 'Text')), app.state.mode], [[], 'time'], 'there is no text to show');
    type(app, 'textInput', 'HELLO');
    assert.deepEqual(sent(app, () => app.rv().onSendText()), ['text = HELLO', 'MODE_TEXT = enabled']);
    assert.equal(row(app), 'HELLO');
    assert.deepEqual(sent(app, () => app.rv().onClearText()), ['MODE_ISO8601_STD = enabled', 'MODE_TEXT = disabled', 'text = ']);
    assert.deepEqual([app.state.mode, app.els.textInput.value, app.cfgEd.edited], ['time', '', false]);
});

test('a long text from before does not scroll on a clock that has just connected', async () => {
    const app = await startApp({ files, left: true });
    app.setSim(true);
    type(app, 'textInput', 'A LONG TEXT FROM BEFORE');
    app.rv().onSendText();
    app._mq = 0; app.marqueeTick();
    assert.equal(row(app), ' LONG TEXT');                // a point holds the space, and there is no lamp for it
    app.rv().onConnectReal();
    await until(() => app.appMode() === 'connected' && app.cfgEd.from === 'clock', 'the clock connects');
    assert.deepEqual(sent(app, () => { for (let i = 0; i < 5; i++) { app._mq = 0; app.marqueeTick(); } }), []);
});

test('a text that scrolls is whole again when the app leaves', async () => {
    const app = await withClock();
    type(app, 'textInput', 'HELLO WORLD');
    app.rv().onSendText();
    assert.deepEqual(sent(app, () => { app._mq = 0; app.marqueeTick(); }), ['text = ELLO WORLD']);
    const n = app.bridge.sent.length;
    app.rv().onDisconnect();
    await tick(20);
    assert.equal(app.bridge.sent.slice(n)[0], 'text = HELLO WORLD');
});

test('COUNTDOWN: without a target nothing is sent', async () => {
    const app = await withClock();
    assert.deepEqual([sent(app, () => pressOn(app, 'display', 'Countdown')), app.state.mode], [[], 'time']);
    type(app, 'cdInput', '2030-01-01T09:00');            // in the browser's zone
    assert.deepEqual(sent(app, () => app.rv().onSetCd()), ['countdown_to = 2030-01-01T00:00:00Z', 'MODE_COUNTDOWN = enabled']);
    assert.deepEqual(sent(app, () => pressOn(app, 'display', 'Modes')).slice(0, 2), ['MODE_ISO8601_STD = enabled', 'MODE_COUNTDOWN = disabled']);
});

const source = { id: 'a', name: 'TEMP', endpoint: 'https://feed.test/t', extractMode: 'json', jsonKeyPath: 't', displayFormat: '{v}C', pollSec: 3600, autoPush: true, enabled: true };
test('a data source sends to the clock after the user switched it on there', async () => {
    let t = 21;
    const app = await withClock({ local: { 'pccweb.dataSources': JSON.stringify([source]) }, web: { 'https://feed.test/t': () => ({ t }) } });
    const poll = async (value) => { t = value; const n = app.bridge.sent.length; await app.pollDataSource(app.state.dataSources[0]); return app.bridge.sent.slice(n); };
    const d = () => app.rv().dsList[0];
    assert.deepEqual(await poll(21), [], 'AUTO is from an earlier visit');
    assert.equal(d().autoOn, false);
    assert.deepEqual(sent(app, () => d().onAuto()), ['text = 21C', 'MODE_TEXT = enabled']);
    assert.equal(d().autoOn, true);
    assert.deepEqual(await poll(21), [], 'the same value');
    assert.deepEqual(await poll(22), ['text = 22C', 'MODE_TEXT = enabled']);
    type(app, 'textInput', 'MINE');
    app.rv().onSendText();
    assert.deepEqual(await poll(23), [], 'the text is the user\'s own');
    assert.deepEqual(sent(app, () => d().onPush()), ['text = 23C', 'MODE_TEXT = enabled'], 'SEND is a request');
    pressOn(app, 'display', 'Modes');
    assert.deepEqual(await poll(23), []);
    assert.deepEqual(await poll(24), ['text = 24C', 'MODE_TEXT = enabled'], 'AUTO is still on');
    app.rv().onDisconnect();
    await until(() => app.appMode() === 'standby', 'Standby');
    app.rv().onConnectReal();
    await until(() => app.appMode() === 'connected', 'the next visit');
    assert.deepEqual(await poll(25), [], 'and asks again after a DISCONNECT');
});
// AUTO that is switched on with no clock is for the app's own display.
for (const where of ['in Standby', 'in a simulation']) test('AUTO that was switched on ' + where + ' sends nothing to a clock that connects later', async () => {
    let t = 21;
    const app = inside(await startApp({ files, clock: false, local: { 'pccweb.dataSources': JSON.stringify([{ ...source, autoPush: false }]) }, web: { 'https://feed.test/t': () => ({ t }) } }));
    await until(() => app.dsValues.get('a')?.value === '21C', 'the first value');
    const sim = where !== 'in Standby', d = () => app.rv().dsList[0];
    if (sim) { app.rv().onConnect(); app.frame(500); }
    d().onAuto();
    assert.equal(d().autoOn, true);
    if (sim) app.rv().onConnect();                       // the simulation ends
    app.bridge.plugged = true;                           // the clock is plugged in, and the page of pccd connects by itself
    await app.askPccd();
    await until(() => app.appMode() === 'connected' && app.cfgEd.from === 'clock', 'the clock connects');
    t = 22;
    const n = app.bridge.sent.length;
    await app.pollDataSource(app.state.dataSources[0]);
    assert.deepEqual([app.bridge.sent.slice(n), d().autoOn], [[], false]);
});

test('DISPLAY MODES: one that goes on is shown, and a text ends', async () => {
    const app = await withClock();
    run(app, 1);
    type(app, 'textInput', 'HI');
    app.rv().onSendText();
    assert.deepEqual(sent(app, () => pressOn(app, 'devmodes', 'MOON PHASE')), ['MODE_MOON = enabled', 'MODE_TEXT = disabled', 'text = ']);
    assert.match(row(app), /^MOON/);
    assert.deepEqual([app.state.mode, app.rv().modeCurLabel], ['time', 'MOON PHASE']);
    assert.deepEqual(sent(app, () => pressOn(app, 'devmodes', 'MOON PHASE')), ['MODE_ISO8601_STD = enabled', 'MODE_MOON = disabled']);
    assert.match(row(app), /^\d{4}-/);
});

test('ADVANCED: the zone and the matrix rate', async () => {
    const app = await withClock(), rv = app.rv();
    assert.deepEqual([rv.tzVal, rv.mxVal], ['auto', '20000']);
    assert.deepEqual(sent(app, () => rv.onTz({ target: { value: 'America/New_York' } })), ['zone_override = America/New_York']);
    assert.deepEqual([app.rv().tzVal, app.emu.tz().zone, app.state.utc], ['America/New_York', 'America/New_York', false]);
    assert.deepEqual(sent(app, () => rv.onMx({ target: { value: '40000' } })), ['MATRIX_FREQUENCY = 40000']);
    assert.equal(app.rv().mxVal, '40000');
    assert.deepEqual(app.cfgEd.fileRows().map((r) => [r.key, r.to]), [['MATRIX_FREQUENCY', '40000'], ['zone_override', 'America/New_York']], 'SAVE can keep both');
    assert.deepEqual(sent(app, () => rv.onTz({ target: { value: 'auto' } })), ['zone_override = auto'], 'the clock looks its own zone up again');
    assert.deepEqual([app.rv().tzVal, app.emu.tz().zone], ['auto', 'Asia/Tokyo']);
    assert.deepEqual(app.cfgEd.fileRows().map((r) => r.key), ['MATRIX_FREQUENCY']);
    assert.deepEqual(sent(app, () => { pressOn(app, 'display', 'UTC'); pressOn(app, 'display', 'Auto'); }), ['zone_override = Etc/UTC', 'zone_override = auto'], 'the same setting on FACE');
    const names = app.emu.zones();
    assert.ok(names.length > 400 && names.includes('Asia/Tokyo') && names.includes('Etc/UTC') && names.includes('America/Argentina/Buenos_Aires'));
});

test('a typed command reaches the clock and its picture', async () => {
    const app = await withClock();
    run(app, 1);
    type(app, 'cmd', 'MODE_GRID = enabled');
    assert.deepEqual(sent(app, () => app.sendCmd()), ['MODE_GRID = enabled']);
    assert.match(row(app), /^IO91|^JO01/);
});

// A face that keeps what it is told.
const watch = (app) => (app.faces.dispTime = { setColonMode() {}, setBrightness() {}, setStandby(v) { this.dark = v; }, applyDeviceFrame(f) { this.shows = f; } });
const digits = (d) => [d.getUTCHours(), d.getUTCMinutes()].map((n) => String(n).padStart(2, '0')).join('');

test('Standby follows UTC, the zone and BLANK', async () => {
    const app = await startApp({ clock: false, left: true }), face = watch(app);
    const time = () => { app._mq = 0; app.frame(); return face.shows.time.big.slice(0, 4).join(''); };
    const at = (hours) => digits(new Date(Date.now() + hours * 3600e3));
    assert.deepEqual([time(), ...readout(app, 'Zone').slice(0, 2)], [at(9), 'UTC+09', 'TOKYO']);
    pressOn(app, 'display', 'UTC');
    assert.deepEqual([time(), readout(app, 'Zone')[0]], [at(0), 'UTC']);
    app.rv().onTz({ target: { value: 'Asia/Kolkata' } });
    assert.deepEqual([time(), ...readout(app, 'Zone').slice(0, 2)], [at(5.5), 'UTC+05:30', 'KOLKATA']);
    pressOn(app, 'display', 'Auto');
    assert.equal(time(), at(9));
    app.rv().oStandby(); app.frame();
    assert.equal(face.dark, true);
    app.rv().oStandby(); app.frame();
    assert.equal(face.dark, false);
});

test('REBOOT in a simulation starts the emulator again', async () => {
    const app = await startApp({ clock: false, left: true });
    app.setSim(true);
    app.frame(8000);
    assert.equal(app.emu.state().locked, true);
    app.rv().onReboot(); app.rv().onReboot();                // the second press confirms
    assert.equal(app.emu.state().locked, false);
    app.frame(8000);
    assert.equal(app.emu.state().locked, true);
});

test('without a clock a control changes the app, and nothing fails', async () => {
    const app = await startApp({ clock: false, left: true });
    const rv = app.rv();
    for (const [page, name] of [['devbright', 'SOLID'], ['devbright', 'Apply'], ['devbright', 'Hold this brightness'], ['devmodes', 'BLANK DISPLAY'], ['devmodes', 'BLANK DISPLAY']]) pressOn(app, page, name);
    await tick(250);
    assert.deepEqual([app.state.colon, app.emu.colonName(), errors(app)], ['solid', 'solid', []]);
    assert.deepEqual([rv.simOn, rv.rowOff], [false, true], 'the date row has nothing to act on');
    type(app, 'cmd', 'colon_mode = solid');
    app.sendCmd();
    assert.deepEqual(errors(app), ['NOT SENT. NO CLOCK.']);
});
