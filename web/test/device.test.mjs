// DEVICE: what its pages say, and what their controls do when a person uses them.
import test from 'node:test';
import assert from 'node:assert/strict';
import { inside, run, startApp, until, withClock, withSim } from './app.mjs';
import { all, control, controls, enter, has, name, off, one, press, room, words } from './markup.mjs';
import { tick } from './fakes.mjs';
import { DEFAULT_CONFIG } from '../js/default-config.js';

const sent = (app, act) => { const n = app.bridge.sent.length; act(); return app.bridge.sent.slice(n); };
const on = (app, section, label) => control(app, section, label).getAttribute('aria-checked');
/// The value beside `label`, and its state.
const row = (app, section, label) => {
    const at = all(room(app, section), '.row').find((r) => words(one(r, '.row__k')) === label), v = at && one(at, '.row__v');
    return v ? [words(v), v.getAttribute('data-state') || ''] : null;
};

test('MODES: every mode is a switch, and the arrows step through those that are on', async () => {
    const app = await withClock();
    assert.equal(all(room(app, 'devmodes'), (el) => el.getAttribute('role') === 'switch').length, app.MODE_DEFS.length + 1, 'and one for a blank display');
    assert.ok(has(control(app, 'devmodes', 'Next mode'), 'disabled'), 'one mode is on: there is no next one');
    assert.deepEqual([on(app, 'devmodes', 'MOON PHASE'), sent(app, () => press(app, 'devmodes', 'MOON PHASE')), on(app, 'devmodes', 'MOON PHASE')], ['false', ['MODE_MOON = enabled'], 'true']);
    assert.match(words(room(app, 'devmodes')), /2 ON .*MOON PHASE/);
    press(app, 'devmodes', 'Next mode');
    assert.equal(app.state.currentMode, 'iso8601');
    press(app, 'devmodes', 'Previous mode');
    assert.equal(app.state.currentMode, 'moon');
});

test('MODES: what the firmware of the clock does not have cannot be switched on', async () => {
    const old = DEFAULT_CONFIG.replace(/^MODE_(LST|SOLAR|ZONE2|SUN|SUN_AZEL|MOON|GRID|LATLON|DARK|STAR|TEMPCOMP|ADEV)\b.*$/gm, '');
    const app = inside(await startApp({ files: { 'config.txt': old } }));
    await until(() => app.appMode() === 'connected' && app.cfgEd.from === 'clock', 'its file is read');
    assert.deepEqual(['MOON PHASE', 'ISO WEEK'].map((m) => has(control(app, 'devmodes', m), 'disabled')), [true, false]);
    assert.match(words(room(app, 'devmodes')), /does not have the grey ones/);
    assert.doesNotMatch(words(room(await withClock(), 'devmodes')), /grey ones/);
});

test('MODES: the limits without a pulse', async (t) => {
    const app = await withClock();
    assert.deepEqual(sent(app, () => { app.els.tol1In = { value: '2000' }; press(app, 'devmodes', 'Apply the limits'); }), ['Tolerance_time_1ms = 2000']);
    const sim = await withSim(t);
    press(sim, 'connect', 'SIGNIFICANCE FADE');
    assert.ok(has(control(sim, 'devmodes', 'Apply the limits'), 'disabled'));
    assert.match(words(room(sim, 'devmodes')), /SIGNIFICANCE FADE is on/);
});

test('BRIGHTNESS: a slider works while it is held', async () => {
    const app = await withClock();
    assert.deepEqual(sent(app, () => press(app, 'devbright', 'Hold this brightness')).length, 1);
    const n = app.bridge.sent.length;
    for (const v of ['30', '35', '40']) enter(app, 'devbright', 'Brightness', v);
    assert.equal(control(app, 'devbright', 'Brightness').value, '40', 'a new look at the page leaves the thumb where it is');
    await tick(260);
    assert.deepEqual(app.bridge.sent.slice(n), ['brightness = 0.400'], 'the clock gets where it came to rest');
    assert.ok(has(control(app, 'devbright', 'Light on the sensor'), 'disabled'), 'the sensor of a clock is read, and not set');
});

test('BRIGHTNESS: the points of the curve can be typed', async () => {
    const app = inside(await startApp({ clock: false, left: true })), third = () => { const p = app.state.dacCurve[2]; return [p.adc, p.dac]; };
    assert.deepEqual(third(), [1076, 1422]);
    assert.equal(enter(app, 'devbright', 'Point 3, light', '900', 'change'), '900');
    assert.equal(enter(app, 'devbright', 'Point 3, brightness', '1500', 'change'), '1500');
    assert.deepEqual(third(), [900, 1500]);
    assert.equal(enter(app, 'devbright', 'Point 3, light', '99999', 'change'), '2773', 'it stays below the next point');
    assert.equal(enter(app, 'devbright', 'Point 3, light', '-5', 'change'), '132', 'and above the one before');
    assert.equal(enter(app, 'devbright', 'Point 3, brightness', 'x', 'change'), '1500', 'no number: as it was');
    assert.equal(enter(app, 'devbright', 'Point 5, light', '5000', 'change'), '4095');
    press(app, 'devbright', 'REV D');
    assert.deepEqual(third(), [1076, 1422]);
});

test('CONNECTION: how this page can reach a clock', async () => {
    const app = inside(await startApp({ pccd: false })), text = () => words(room(app, 'connect'));
    assert.match(text(), /This page cannot reach a clock/);
    assert.ok(has(control(app, 'connect', 'Connect device'), 'disabled'));
    window.isSecureContext = true; window.chrome = {}; navigator.serial = {};
    assert.doesNotMatch(text(), /cannot reach a clock/);
    assert.match(text(), /pccd Web Serial Here, now NOT RUNNING READY/);
    assert.ok(!has(control(app, 'connect', 'Connect device'), 'disabled'));
    control(app, 'connect', 'Copy for macOS'); control(app, 'connect', 'Copy for Linux');

    // Safari on the page at pcc.ptrl.ws: it lets no page there talk to this computer.
    delete window.chrome; delete navigator.serial;
    Object.assign(location, { protocol: 'https:', hostname: 'pcc.ptrl.ws' });
    assert.match(text(), /BLOCKED BY THE BROWSER/);
    assert.equal(control(app, 'connect', 'http://localhost:4192/').getAttribute('href'), 'http://localhost:4192/');
    press(app, 'connect', 'Open the local copy');
    assert.equal(app.localPref(), 'always');
});

test('CONNECTION: pccd runs, and no clock is there', async () => {
    const app = inside(await startApp({ clock: false }));
    await until(() => app.state.bridgeInfo, 'pccd answers');
    assert.match(words(room(app, 'connect')), /Here, now RUNNING · NO CLOCK/);
    assert.ok(!words(room(app, 'connect')).includes('Copy for macOS'), 'it is installed');
});

test('CONNECTION: with a clock it says through what, and no more how', async () => {
    const app = await withClock(), text = words(room(app, 'connect'));
    assert.deepEqual(row(app, 'connect', 'Clock drive'), ['/Volumes/CLOCK', 'live']);
    assert.match(row(app, 'connect', 'Port')[0], /BRIDGE/);
    assert.doesNotMatch(text, /Web Serial|Copy for|Simulate/);
    press(app, 'connect', 'Disconnect');
    await until(() => app.appMode() === 'standby', 'it leaves');
    assert.match(words(room(app, 'connect')), /Web Serial/);
});

test('CONNECTION: the switches of a simulation are there while it runs', async (t) => {
    const app = await withSim(t);
    assert.deepEqual(['GPS SIGNAL', 'TIME-LAPSE', 'SIGNIFICANCE FADE'].map((l) => on(app, 'connect', l)), ['true', 'false', 'false']);
    press(app, 'connect', 'GPS SIGNAL');
    assert.equal(on(app, 'connect', 'GPS SIGNAL'), 'false');
    press(app, 'connect', 'Stop the simulation');
    assert.equal(all(room(app, 'connect'), (el) => el.getAttribute('role') === 'switch').length, 0);
});

test('CONFIG FILE: what will change stands beside the text', async () => {
    const app = await withClock(), page = () => words(room(app, 'devconfig'));
    assert.match(page(), /No changes/);
    press(app, 'devbright', 'SOLID');
    assert.match(page(), /colon_mode .* solid/);
    assert.ok(has(control(app, 'devconfig', 'Save to clock'), 'disabled'), 'until the person allows it');
    press(app, 'devconfig', 'Allow SAVE TO CLOCK');
    assert.ok(!has(control(app, 'devconfig', 'Save to clock'), 'disabled'));
    press(app, 'devconfig', 'Revert');
    assert.match(page(), /colon_mode solid → heartbeat FILE HAS IT/, 'the text is as in the file, and the clock runs the other one');
    assert.ok(has(control(app, 'devconfig', 'Save to clock'), 'disabled'));
});

test('ADVANCED: one test at a time, and none in Standby', async () => {
    const app = await withClock(), pressed = () => all(room(app, 'devadvanced'), '.pick').filter((b) => b.getAttribute('aria-pressed') === 'true').map(words);
    assert.deepEqual(pressed(), ['OFF']);
    press(app, 'devadvanced', 'BATTERY');
    assert.deepEqual(pressed(), ['BATTERY']);
    press(app, 'devadvanced', 'OFF');
    const alone = inside(await startApp({ clock: false, left: true }));
    assert.ok(all(room(alone, 'devadvanced'), '.pick').every((b) => has(b, 'disabled')));
    assert.ok(has(control(alone, 'devadvanced', 'Reboot'), 'disabled'));
});

test('ADVANCED: REBOOT asks once more', async () => {
    const app = await withClock();
    assert.deepEqual(sent(app, () => press(app, 'devadvanced', 'Reboot')), []);
    assert.deepEqual(sent(app, () => press(app, 'devadvanced', 'Press again to reboot')), ['reboot']);
});

test('UPDATES: what is there, and what GitHub has', async () => {
    const latest = { tag_name: 'pccd-v0.11.0' }, url = 'https://api.github.com/repos/peterlewis/pcc/releases/latest';
    const app = await withClock({ health: { version: '0.11.0+abc', platform: 'macos-universal', updatable: true }, web: { [url]: () => latest } });
    const said = () => all(room(app, 'devupdates'), '.legend').map((l) => [words(l), l.getAttribute('data-state')]).filter(([, st]) => st);
    press(app, 'devupdates', 'Check for a new pccd');
    await until(() => said().length, 'GitHub answers');
    assert.deepEqual(said(), [['Up to date: pccd-v0.11.0', 'live']]);
    latest.tag_name = 'pccd-v9.0.0';
    press(app, 'devupdates', 'Check for a new pccd');
    await until(() => said()[0]?.[1] === 'warn', 'a new one');
    assert.deepEqual(said(), [['New: pccd-v9.0.0', 'warn']]);
    control(app, 'devupdates', 'Update now');
    press(app, 'devupdates', 'Check for new firmware');
    await until(() => said().length === 2, 'no answer from there');
    assert.deepEqual(said()[0], ['No answer from GitHub.', 'warn']);

    const alone = inside(await startApp({ pccd: false }));
    assert.match(words(room(alone, 'devupdates')), /pccd does not run on this computer/);
    press(alone, 'devupdates', 'Open CONNECTION');
    assert.equal(alone.state.section, 'connect');
});

test('in REVIEW the settings are off: nothing on these pages reaches the clock', async () => {
    const app = await withClock(), pages = ['devmodes', 'devbright', 'devconfig', 'devadvanced'];
    app.go('devconfig'); app.els.cfgEditor = { value: app.cfgEd.text + '\npage_ms = 4000\n' }; app.rv().onCfgInput(); app.setState({ cfgWrite: true });
    const live = pages.map((p) => controls(app, p).filter((el) => !off(el)).length);
    app._review = { playT: Date.now() / 1000 - 60, source: 'pccd' }; app._replay = { seek() {}, kind: 'pccd' }; app.enterReview();
    const went = [];
    for (const p of pages) {
        for (let i = 0; i < controls(app, p).length; i++) {
            const el = controls(app, p)[i], label = name(el);
            if (off(el) || /^(FACE|SKY|TIMING|DEVICE|Import|Export|Revert|Allow)|Exit to live/.test(label)) continue;
            went.push(...sent(app, () => { if (el.tagName === 'BUTTON') el.fire('click'); else { el.value = el.tagName === 'SELECT' ? 'Etc/UTC' : '40'; el.fire('input'); el.fire('change'); } }).map((line) => `${p}, ${label}: ${line}`));
            await tick(0);
        }
    }
    await tick(250);                                        // a slider sends when it rests
    assert.deepEqual(went, []);
    for (const p of ['devmodes', 'devbright', 'devadvanced']) assert.match(words(room(app, p)), /off in REVIEW/i, p);
    assert.match(words(room(app, 'devconfig')), /off in REVIEW/i);
    app.exitReview();
    assert.deepEqual(pages.map((p) => controls(app, p).filter((el) => !off(el)).length), live, 'and on again after it');
});

test('in REVIEW a look at TIMING asks the clock for nothing: its answer would have no place to go', async () => {
    const app = await withClock();
    app.go('display');
    assert.deepEqual(sent(app, () => app.go('timing')), ['adev_dump = on', 'hdev_dump = on'], 'live, it asks for the ladders');
    app.go('display');
    const asked = app._adevAsked;
    app._review = { playT: Date.now() / 1000 - 60, source: 'pccd' }; app._replay = { seek() {}, kind: 'pccd' }; app.enterReview();
    assert.deepEqual(sent(app, () => app.go('timing')), []);
    assert.equal(app._adevAsked, asked, 'and it does not count as a question without an answer');
    app.exitReview();
});
