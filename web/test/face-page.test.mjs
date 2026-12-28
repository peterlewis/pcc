// FACE: what its page says, and what its controls do when a person uses them. (Its readouts are in face.test.mjs.)
process.env.TZ = 'Europe/London';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mapBox, stageFold } from '../js/stage-measures.js';
import { inside, run, setTime, startApp, until, withClock, withSim } from './app.mjs';
import { all, control, has, name, one, press, pressOn, room, show, words } from './markup.mjs';

const standby = async (more = {}) => inside(await startApp({ clock: false, left: true, ...more }));
/// The clock's own part of the page, above the readouts.
const hero = (app) => { app.go('display'); return one(show(app), '.face'); };
const mod = (app, title) => all(room(app, 'display'), '.mod').find((m) => words(one(m, 'h2')) === title);
const buttons = (el) => all(el, 'button').filter((b) => !has(b, 'disabled')).map(name);
const sent = (app, act) => { const n = app.bridge.sent.length; act(); return app.bridge.sent.slice(n); };
const review = (app) => { app._review = { playT: Date.now() / 1000 - 60, source: 'pccd' }; app._replay = { seek() {}, kind: 'pccd' }; app.enterReview(); };
const LOST = 'No clock is connected. The page shows the time of this computer.';

test('FACE says once that no clock is connected, with the ways on beside it', async (t) => {
    const app = await standby(), says = () => words(hero(app)) + ' ' + words(room(app, 'display'));
    assert.equal(says().split(LOST).length, 2);
    assert.equal(says().match(/no clock|not connected|system time|standby/gi).length, 1, says());
    const about = () => buttons(hero(app)).filter((b) => /connect|simulat|try/i.test(b));
    assert.deepEqual(about(), ['Connect device', 'Simulate']);
    press(app, 'display', 'Simulate');
    assert.deepEqual([app.appMode(), about()], ['simulation', ['Connect device', 'Stop the simulation']]);
    assert.match(words(hero(app)), /A simulated clock runs in this page\. No data here is from a real one\./);
    press(app, 'display', 'Stop the simulation');
    assert.equal(app.appMode(), 'standby');
});

test('with a clock FACE offers no connection, and says where its controls go', async () => {
    const app = await withClock(), says = words(hero(app));
    assert.deepEqual(buttons(hero(app)).filter((b) => /connect|simulat|try/i.test(b)), []);
    assert.match(says, /What you change in the app goes to it/);
    assert.match(says, /The menu \(hold 1 \+ 2\) changes nothing on the clock\./);
});

test('the picture of the clock says what it shows', async (t) => {
    const app = await withSim(t), says = () => all(hero(app), (el) => el.getAttribute('role') === 'img').map((el) => el.getAttribute('aria-label'));
    app.frame(100);
    assert.deepEqual(says(), ['The clock shows 2026-12-24, 12:02:00.']);
    app.state.standby = true;
    assert.deepEqual(says(), ['The clock is blank.']);
});

// ---- the clock's two buttons
const key = (el, type, k, more = {}) => { let kept = 0; el.fire(type, { key: k, repeat: false, preventDefault: () => kept++, ...more }); return kept; };
const pointer = (el, type) => el.fire(type, { pointerId: 1, button: 0, detail: 1, currentTarget: { setPointerCapture() {} } });
// How often the clock has gone to the next mode (1) and to the one before (2). Three are on. (What the date board makes of a press: buttons.test.mjs.)
function count(app) {
    const n = { 1: 0, 2: 0 }, ring = ['weekday', 'moon', 'iso8601'], at = () => ring.indexOf(app.fwModeKey(app.emu.state().mode));
    for (const m of ['WEEKDAY', 'MOON', 'ISO8601_STD']) app.command(`MODE_${m} = enabled`);
    let was = at();
    n.now = () => { for (let i = 0; i < 4; i++) { app.frame(100); const now = at(); if (now !== was) n[(now - was + 3) % 3]++; was = now; } return [n[1], n[2]]; };
    return n;
}

test('the clock\'s buttons: one step for a press, a key, or a screen reader\'s click', async (t) => {
    const app = await withSim(t), n = count(app), b = (label) => control(app, 'display', label);
    pointer(b('Button 1'), 'pointerdown'); pointer(b('Button 1'), 'pointerup'); pointer(b('Button 1'), 'click');
    assert.deepEqual(n.now(), [1, 0]);
    for (const k of ['Enter', ' ']) {
        assert.equal(key(b('Button 2'), 'keydown', k), 1, 'the page does not scroll and no click follows');
        key(b('Button 2'), 'keydown', k, { repeat: true });
        assert.equal(key(b('Button 2'), 'keyup', k), 1);
        n.now();
    }
    assert.deepEqual(n.now(), [1, 2]);
    b('Button 1').fire('click', { detail: 0 });
    assert.deepEqual(n.now(), [2, 2]);
    assert.equal(key(b('Button 1'), 'keydown', 'Tab') + key(b('Button 1'), 'keyup', 'Tab'), 0, 'Tab goes on');
    pointer(b('Button 1'), 'pointercancel');
    assert.deepEqual(n.now(), [2, 2]);
});

test('with one mode on, a tap has nowhere to go, and the page says so', async (t) => {
    const app = await withSim(t), row = () => { app.frame(400); return app.emu.frame().dateRow; }, tap = () => control(app, 'display', 'Button 1').fire('click', { detail: 0 });
    const was = row(); tap();
    assert.equal(row(), was);
    assert.match(words(hero(app)), /Only one mode is on: DEVICE has more, under DISPLAY MODES\. Hold 1 \+ 2 for the menu/);
    pressOn(app, 'devmodes', 'MOON PHASE');                  // it goes on, and is shown
    assert.match(words(hero(app)), /Tap 1 or 2 for another mode\. Hold/);
    tap();
    assert.equal(row(), was);
});

test('both buttons held open the clock\'s menu, with the keys too, and the button shows it', async (t) => {
    const app = await withSim(t), both = () => control(app, 'display', 'Buttons 1 and 2'), menu = () => app.emu.menuState().layer;
    key(both(), 'keydown', 'Enter'); app.frame(1000);
    assert.ok(has(both(), 'data-held') && !has(control(app, 'display', 'Button 1'), 'data-held'));
    key(both(), 'keyup', 'Enter'); app.frame(300);
    assert.deepEqual([menu(), has(both(), 'data-held')], [1, false]);
    const at = app.emu.menuState().section;
    control(app, 'display', 'Button 1').fire('click', { detail: 0 }); app.frame(300);
    assert.notEqual(app.emu.menuState().section, at, 'a tap moves in the menu');
    key(both(), 'keydown', ' '); app.frame(1000);
    assert.equal(app.emu.frame().dateRow, 'ENTER');
    both().fire('blur'); app.frame(300);                     // the focus goes away while the key is down
    assert.deepEqual([menu(), has(both(), 'data-held')], [2, false]);
});

// The clock's menu takes the date row only. The time row goes on, as on the clock itself.
const openMenu = (app) => { const both = control(app, 'display', 'Buttons 1 and 2'); key(both, 'keydown', 'Enter'); app.frame(1000); key(both, 'keyup', 'Enter'); app.frame(200); };
const menuShows = (app) => [app.emu.menuState().layer, app.emu.frame().dateRow];

test('a simulated clock keeps its time while its menu is open', async (t) => {
    const app = await withSim(t);
    openMenu(app);
    const at = app.emu.state().now;
    app.frame(3000);
    assert.deepEqual(menuShows(app), [1, 'CAL'], 'the menu keeps the date row');
    assert.equal(app.emu.state().now - at, 3);
});

test('the picture of a clock on the wire follows it while the menu is open', async () => {
    const app = await withClock(), from = Math.floor(Date.now() / 1000);
    run(app, 3, { from });
    openMenu(app); run(app, 1, { from: from + 4 });           // it takes a second
    const at = app.emu.state().now;
    run(app, 4, { from: from + 5 });
    assert.deepEqual(menuShows(app), [1, 'CAL']);
    assert.equal(app.emu.state().now - at, 4, 'the lines of the clock reach its picture');
});

test('without a clock the menu takes the date row, and the time of this computer stays on the time row', async () => {
    const app = await standby(), d = new Date(), two = (n) => [Math.floor(n / 10), n % 10];
    openMenu(app);
    app.frame(100);
    assert.equal(app._frame.dateRow, 'CAL');
    assert.deepEqual(app._frame.dateLamps, app.emu.frame().dateLamps, 'as the clock\'s date board lights it');
    assert.ok(app._frame.dateLamps[0].byte.some(Boolean));
    assert.deepEqual(app._frame.time.big.slice(0, 4), [...two(d.getHours()), ...two(d.getMinutes())]);
    assert.equal(app.appMode(), 'standby', 'and nothing is simulated for it');
});

test('a row comes each second in Standby too, so a fold turns it there as on the clock. With the menu open none comes', async () => {
    const app = await standby(), at = (ms) => { setTime(ms); app.frame(16); return app._frame.dateRows; }, T = 1798412400;
    assert.deepEqual([at(T * 1000 + 850), at(T * 1000 + 950), at(T * 1000 + 1010)], [{ laid: T, lit: T }, { laid: T + 1, lit: T }, { laid: T + 1, lit: T + 1 }]);
    setTime(null); openMenu(app); app.frame(100);
    assert.equal(app._frame.dateRow, 'CAL');
    assert.equal(app._frame.dateRows, null);
});

test('in REVIEW the buttons and the date row are off, and nothing goes to the clock', async () => {
    const app = await withClock();
    app.setState({ dataSources: [{ id: 'a', name: 'Temp', endpoint: 'https://feed.test/t', displayFormat: '{v}', pollSec: 3600, enabled: false }] });
    app.dsValues.set('a', { value: '21' }); app.els.textInput = { value: 'HELLO' }; app.els.cdInput = { value: '2030-01-01T09:00' };
    review(app);
    assert.deepEqual(['Button 1', 'Button 2', 'Buttons 1 and 2', 'Modes', 'Text', 'Countdown', 'Send', 'Clear', 'Set the countdown', 'Send Temp', 'Auto for Temp'].filter((b) => !has(control(app, 'display', b), 'disabled')), []);
    assert.match(words(hero(app)), /off in REVIEW/);
    assert.deepEqual(sent(app, () => { for (const field of ['Text for the date row', 'Count down to']) control(app, 'display', field).fire('keydown', { key: 'Enter', preventDefault() {} }); }), [], 'Enter in a field neither');
    assert.deepEqual(sent(app, () => { for (const b of ['d-btn-1', 'd-btn-2']) { app.onFaceButtonDown(b); app.onFaceButtonUp(b); } }), [], 'the two on the edge of the board');
    app.exitReview();
    assert.ok(!has(control(app, 'display', 'Button 1'), 'disabled'));
});

// ---- the date row
test('DATE ROW: Modes, Text and Countdown are one of three, and nothing without a clock', async (t) => {
    const app = await standby(), three = ['Modes', 'Text', 'Countdown'], at = () => three.filter((b) => control(app, 'display', b).getAttribute('aria-pressed') === 'true');
    assert.deepEqual([...three, 'Send', 'Set the countdown', '+1 week'].filter((b) => !has(control(app, 'display', b), 'disabled')), []);
    app.setSim(true);
    assert.deepEqual(at(), ['Modes']);
    let focus = ''; app.els.textInput = { value: '', focus: () => { focus = 'text'; } }; app.els.cdInput = { value: '', focus: () => { focus = 'countdown'; } };
    press(app, 'display', 'Text');
    assert.deepEqual([at(), focus], [['Modes'], 'text'], 'without a text the cursor goes into its field');
    press(app, 'display', 'Countdown');
    assert.deepEqual([at(), focus], [['Modes'], 'countdown']);
    app.els.textInput.value = 'HELLO';
    let kept = 0; control(app, 'display', 'Text for the date row').fire('keydown', { key: 'Enter', preventDefault: () => kept++ });
    assert.deepEqual([at(), app.state.text], [['Text'], 'HELLO'], 'Enter sends it too');
    press(app, 'display', 'New year');
    assert.deepEqual([at(), control(app, 'display', 'Count down to').value], [['Countdown'], '2027-01-01T00:00'], 'the field has the target');
    press(app, 'display', 'Clear');
    assert.deepEqual([app.state.text, at()], ['', ['Countdown']]);
});

test('+1 MONTH and +1 YEAR stay in the month that they name', async (t) => {
    const app = await withSim(t), field = () => control(app, 'display', 'Count down to').value;
    try {
        app.els.cdInput = { value: '', focus() {} };
        setTime(new Date(2027, 0, 31, 12, 0).getTime());         // the last day of a long month
        press(app, 'display', '+1 month');
        assert.equal(field(), '2027-02-28T12:00', 'not the third of March');
        setTime(new Date(2028, 1, 29, 12, 0).getTime());         // the day that only a leap year has
        press(app, 'display', '+1 year');
        assert.equal(field(), '2029-02-28T12:00', 'not the first of March');
        setTime(new Date(2027, 4, 15, 12, 0).getTime());
        press(app, 'display', '+1 month');
        assert.equal(field(), '2027-06-15T12:00', 'and a day that every month has stays');
    } finally { setTime(null); }
});

test('the speed of a long text is one of three', async (t) => {
    const app = await withSim(t), speeds = ['Slow', 'Standard', 'Fast'], at = () => speeds.filter((b) => control(app, 'display', b).getAttribute('aria-pressed') === 'true');
    assert.deepEqual(at(), ['Standard']);
    press(app, 'display', 'Fast');
    assert.deepEqual([at(), app.state.marqueeSpeed], [['Fast'], 'fast']);
});

// ---- data sources
test('DATA SOURCES: a source is added in fields with names, and its buttons are named after it', async (t) => {
    const app = await standby({ web: { 'https://feed.test/t': () => ({ main: { temp: 21 } }) } });
    app.setSim(true);
    for (const [label, ref, value] of [['Name', 'dsName', 'Temp'], ['Address', 'dsUrl', 'https://feed.test/t'], ['Path', 'dsPath', 'main.temp'], ['Format', 'dsFormat', '{v}C'], ['Every s', 'dsInterval', '60']]) {
        control(app, 'display', label);
        app.els[ref] = { value };
    }
    press(app, 'display', 'Add');
    await until(() => app.dsValues.get(app.state.dataSources[0]?.id)?.value === '21C', 'the first value');
    const row = () => one(mod(app, 'Data sources'), '.item');
    assert.match(words(row()), /^Temp https:\/\/feed\.test\/t 21C /);
    assert.deepEqual(buttons(row()), ['Send Temp', 'Auto for Temp', 'Poll Temp', 'Remove Temp']);
    press(app, 'display', 'Send Temp');
    assert.deepEqual([app.state.mode, app.state.text], ['text', '21C']);
    press(app, 'display', 'Poll Temp');
    assert.deepEqual([control(app, 'display', 'Poll Temp').getAttribute('aria-pressed'), words(one(row(), '.val'))], ['false', 'OFF']);
    press(app, 'display', 'Remove Temp');
    assert.deepEqual([app.state.dataSources, all(mod(app, 'Data sources'), '.item').length], [[], 0]);
});

test('DATA SOURCES: how the answer is read is one of three, and the first line needs no path', async () => {
    const app = await standby();
    assert.equal(control(app, 'display', 'JSON path').getAttribute('aria-pressed'), 'true');
    press(app, 'display', 'Regex');
    control(app, 'display', 'Pattern');
    press(app, 'display', 'First line');
    assert.deepEqual(all(mod(app, 'Data sources'), 'input').map(name), ['Name', 'Address', 'Format', 'Every s']);
});

test('DATA SOURCES: without an address nothing is added, and the cursor goes there', async () => {
    const app = await standby(); let focus = 0;
    app.els.dsUrl = { value: ' ', focus: () => focus++ };
    press(app, 'display', 'Add');
    assert.deepEqual([app.state.dataSources, focus], [[], 1]);
});

test('DATA SOURCES: an address without a scheme gets the one that its server speaks', async () => {
    const app = await standby(), add = (value) => { app.els.dsUrl = { value }; app.addDataSource(); return app.state.dataSources.at(-1).endpoint; };
    for (const [typed, kept] of [['example.com/x.json', 'https://example.com/x.json'], ['example.com:8443/x', 'https://example.com:8443/x'], ['http://example.com/x', 'http://example.com/x'], ['HTTPS://example.com', 'HTTPS://example.com'],
        ['homeassistant.local:8123/api/states', 'http://homeassistant.local:8123/api/states'], ['localhost:8080/value', 'http://localhost:8080/value'], ['192.168.1.20/value', 'http://192.168.1.20/value'], ['local.example.com', 'https://local.example.com']])
        assert.equal(add(typed), kept);
});

test('DATA SOURCES: a value is on a line of its own, and a long one is cut', async () => {
    const source = { id: 'a', name: 'TEMP', endpoint: 'https://feed.test/t', extractMode: 'json', jsonKeyPath: '', displayFormat: '{v}', pollSec: 3600, enabled: true };
    const app = await standby({ local: { 'pccweb.dataSources': JSON.stringify([source]) }, web: { 'https://feed.test/t': () => ({ list: Array(500).fill(21.5) }) } });
    await until(() => app.dsValues.get('a')?.value, 'the first answer');
    const row = one(mod(app, 'Data sources'), '.item'), says = one(row, '.val');
    assert.deepEqual([words(says).length, words(says).slice(0, 14), words(says).at(-1)], [48, '{"list":[21.5,', '…']);
    assert.equal(says.parentNode, one(row, '.item__k').parentNode, 'under the name, so that it takes no width from it');
});

test('a data source that fails says why', async () => {
    const source = { id: 'a', name: 'TEMP', endpoint: 'https://feed.test/none', extractMode: 'json', jsonKeyPath: 't', displayFormat: '{v}', pollSec: 3600, enabled: true };
    const app = await standby({ local: { 'pccweb.dataSources': JSON.stringify([source]) } });
    await until(() => app.dsValues.get('a')?.error, 'the first answer');
    const says = one(mod(app, 'Data sources'), '.val');
    assert.deepEqual([words(says), says.getAttribute('data-state')], ['HTTP 404', 'alert']);
});

// ---- place and zone
const PLACE = ['Latitude', 'Longitude', 'Set the place', 'Use my location'];
test('PLACE AND ZONE: the place can be set where it is the app\'s to choose', async (t) => {
    const app = await standby(), there = () => all(mod(app, 'Place and zone'), (el) => PLACE.includes(name(el)) && has(el, 'aria-label') | /^(INPUT|BUTTON)$/.test(el.tagName)).map(name).filter((n) => PLACE.includes(n));
    const stat = () => words(one(mod(app, 'Place and zone'), '.mod__stat'));
    assert.deepEqual([there(), stat()], [PLACE, 'DEFAULT']);
    assert.deepEqual(['Latitude', 'Longitude'].map((l) => control(app, 'display', l).value), ['51.4779', '-0.0015']);
    app.els.emuLat = { value: '-33.86' }; app.els.emuLon = { value: '151.21' };
    press(app, 'display', 'Set the place');
    assert.deepEqual([app.here.lat, app.here.lon, stat()], [-33.86, 151.21, 'SET BY HAND']);
    app.setSim(true);
    assert.deepEqual(there(), PLACE);
    const real = await withClock();
    assert.deepEqual([all(mod(real, 'Place and zone'), 'input').length, words(one(mod(real, 'Place and zone'), '.mod__stat'))], [0, 'CLOCK GPS']);
    review(real);
    assert.equal(all(mod(real, 'Place and zone'), 'input').length, 0);
    real.exitReview();
});

test('PLACE AND ZONE: a place that is none says so', async () => {
    const app = await standby(), bad = () => ['Latitude', 'Longitude'].filter((l) => control(app, 'display', l).getAttribute('aria-invalid') === 'true');
    app.els.emuLat = { value: '91' }; app.els.emuLon = { value: '' };
    press(app, 'display', 'Set the place');
    assert.deepEqual([bad(), app.here.src], [['Latitude', 'Longitude'], 'default']);
    app.els.emuLat.value = '45';
    press(app, 'display', 'Set the place');
    assert.deepEqual(bad(), ['Longitude']);
    app.els.emuLon.value = '7';
    press(app, 'display', 'Set the place');
    assert.deepEqual([bad(), app.here.src], [[], 'manual']);
});

test('PLACE AND ZONE: the zone is Auto, UTC, or the one that DEVICE has set', async () => {
    const app = await withClock();
    const zones = () => all(mod(app, 'Place and zone'), '.seg__btn').map((b) => [name(b), b.getAttribute('aria-pressed')]);
    assert.deepEqual(zones(), [['Auto', 'true'], ['UTC', 'false']]);
    assert.deepEqual(sent(app, () => press(app, 'display', 'UTC')), ['zone_override = Etc/UTC']);
    assert.deepEqual(zones(), [['Auto', 'false'], ['UTC', 'true']]);
    app.setZone('America/New_York');
    assert.deepEqual(zones(), [['Auto', 'false'], ['UTC', 'false'], ['New York', 'true']]);
    assert.deepEqual(sent(app, () => press(app, 'display', 'New York')), [], 'it is set already');
    assert.deepEqual(sent(app, () => press(app, 'display', 'Auto')), ['zone_override = auto']);
    review(app);
    assert.deepEqual(['Auto', 'UTC'].filter((b) => !has(control(app, 'display', b), 'disabled')), []);
    app.exitReview();
});

// The link is a turned part while the clock folds, and for good on the stage's clock while that one is flat. Its turn goes
// with every frame and with every pose that is held, so the kit can turn its sheen and its screw heads back: the light
// on them stays above, and nothing on them changes when a fold ends or when the clock on FACE takes the place of the other.
const turns = (frames) => frames.map((f) => [f.transform, f['--link-turn']]);
const folding = (log, held) => (name) => ({
    style: { width: '400px', height: '40px', setProperty(k, v) { this[k] = v; }, removeProperty(k) { delete this[k]; } }, dataset: {},
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 400, height: 40 }),
    animate(frames) { log.push([name, turns(frames), held()]); return { finished: Promise.resolve(), cancel() {} }; },
});
const of = (log, name) => log.filter((l) => l[0] === name);

// ---- from the stage to FACE
/// The app on the stage, with parts that write down how they move. The clock on FACE lies at `box`.
async function onStage({ local, box }) {
    const app = await standby({ local }), log = [], part = folding(log, () => null);
    app.canAnimate = () => true; app.sizeDispBar = () => {}; app.props.foldTempo = 40;
    for (const name of ['stageClock', 'foldStage', 'timeHalf', 'dateHalf', 'linkWrap', 'linkPlate', 'pinTop', 'pinBot']) app.els[name] = part(name);
    app.els.dispBar = { style: {}, dataset: {}, getBoundingClientRect: () => ({ left: box.x, top: box.y, width: box.w, height: box.h }) };
    app.setState({ phase: 'stage' }); app.layStage();
    return { app, log };
}
const stacked = { x: 300, y: 100, w: 200, h: 40 * 200 / 153.6 }, flat = { x: 300, y: 100, w: 400, h: 26 };

test('a page that goes out of sight while the clock leaves the stage is open at once, and stays open', async () => {
    for (const facePose of ['stacked', 'flat']) for (const when of ['fold', 'flight']) {
        if (facePose === 'stacked' && when === 'fold') continue;
        const { app } = await onStage({ local: { 'pccweb.facePose': facePose }, box: facePose === 'flat' ? flat : stacked }), phases = [], set = app.setState;
        app.setState = function (patch, then) { if (patch.phase) phases.push(patch.phase); return set.call(this, patch, then); };
        const part = app.els[when === 'fold' ? 'dateHalf' : 'stageClock'], move = part.animate; let began = false;
        part.animate = (...a) => { began = when === 'fold' || app.els.dispBar.style.visibility === 'hidden'; return began ? { cancel() {} } : move(...a); };
        const opening = app.openStage();
        await until(() => began, when);
        document.visibilityState = 'hidden'; app.onVis(); document.visibilityState = 'visible';
        assert.equal(app.state.phase, 'app', 'at once');
        await opening;
        assert.deepEqual([phases, app.els.dispBar.style.visibility, app.rv().stageUp, app.rig.pose], [['leaving', 'app'], '', false, 'stacked'], facePose + ', ' + when);
    }
});

// The clock on FACE is stacked in a narrow window, and where the person left it so. The clock on the stage stands stacked
// too: it goes to its place as it is. It does not open first, to be shut in one step when it lands.
test('the clock of the stage lands in the pose of the clock on FACE: stacked as it stands, or opened flat', async () => {
    const cases = [
        { why: 'left stacked', local: { 'pccweb.facePose': 'stacked' }, pose: 'stacked' },
        { why: 'left flat', local: { 'pccweb.facePose': 'flat' }, pose: 'flat' },
        { why: 'a phone', local: {}, wrap: 360, pose: 'stacked' },
        { why: 'a wide window', local: {}, wrap: 2400, pose: 'flat' },
    ];
    for (const c of cases) {
        const box = c.pose === 'stacked' ? stacked : flat, { app, log } = await onStage({ local: c.local, box });
        if (c.wrap) app.els.dispWrap = { clientWidth: c.wrap };
        let turned = 0; app.faces = { entryDate: new Proxy({}, { get: (_, call) => (v) => { if (call === 'turn' && v) turned++; } }) };
        const fold = stageFold(window.innerWidth, window.innerHeight, app.MM), from = c.pose === 'stacked' ? app.rig : fold.flat;
        await app.openStage();
        assert.deepEqual(log.at(-1).slice(0, 2), ['stageClock', [['none', undefined], [mapBox(from, from, box), undefined]]], c.why);
        assert.deepEqual([...of(log, 'dateHalf'), ...of(log, 'linkWrap')].map((l) => l[1].at(-1)[0]), c.pose === 'stacked' ? [] : ['rotate(-90deg)', 'rotate(-90deg)'], c.why);
        assert.deepEqual([turned, app.state.facePose, app.state.phase], [c.pose === 'stacked' ? 0 : 1, c.pose, 'app'], c.why);
    }
});

test('the link of the stage\'s clock says how far it is turned', async () => {
    const { app, log } = await onStage({ local: { 'pccweb.facePose': 'flat' }, box: flat });
    await app.openStage();
    assert.deepEqual(of(log, 'linkWrap').map((l) => l[1]), [[['rotate(0deg)', '0deg'], ['rotate(-90deg)', '-90deg']]]);
    assert.deepEqual(of(log, 'dateHalf').map((l) => l[1]), [[['rotate(0deg)', undefined], ['rotate(-90deg)', undefined]]], 'a board has no link of its own');
});

test('the link of the clock on FACE says how far it is turned, in each frame of a fold and while it is held folded', async () => {
    const app = await standby({ local: { 'pccweb.facePose': 'flat' } }), log = [];
    let wrap = null; const part = folding(log, () => wrap && [wrap.style.transform || '', wrap.style['--link-turn']]);
    app.go('display'); app.canAnimate = () => true; app.sizeDispBar = () => {}; app.raf2 = async () => {}; app.faceWidth = () => 1200; app.props.stackFoldTempo = 80;
    wrap = part('link'); const bar = part('bar'); bar.parentElement = { dataset: {} };
    Object.assign(app.els, { dispFoldWrap: wrap, dispFoldInner: part('leaf'), dispDateHalf: part('date'), dispTimeHalf: part('time'), dispBar: bar });
    const hinge = []; app.faces = { dispDate: { setInverted() {}, turn: (open) => hinge.push(open) } };
    assert.equal(app.state.facePose, 'flat');
    await app.foldFacePose(true);
    assert.deepEqual(hinge, [false], 'the switch in the hinge');
    assert.deepEqual(of(log, 'link').map((l) => l[1]), [[['rotate(0deg)', '0deg'], ['rotate(90deg)', '90deg']]], 'to stacked');
    assert.deepEqual(of(log, 'leaf').map((l) => l[1]), [[['rotate(0deg)', undefined], ['rotate(90deg)', undefined]]]);
    log.length = 0;
    await app.foldFacePose(false);
    assert.deepEqual(hinge, [false, true]);
    assert.deepEqual(of(log, 'bar')[0][2], ['rotate(90deg)', '90deg'], 'held folded while the clock comes out of its place');
    assert.deepEqual(of(log, 'link').map((l) => [l[1], l[2]]), [[[['rotate(90deg)', '90deg'], ['rotate(0deg)', '0deg']], ['', undefined]]], 'to flat: the frames have the turn, and nothing is held any more');
});

test('the link of the clock in the header says how far it is turned', async () => {
    const app = await standby(), log = [];
    let wrap = null; const part = folding(log, () => wrap && [wrap.style.transform || '', wrap.style['--link-turn']]);
    app.go('timing');                         // on FACE the pocket is empty, and nothing folds there
    app.canAnimate = () => true; app.sizeHdrBar = () => {}; app.sizeFaceCanvas = () => {}; app.hdrDockAvail = () => 900; app.raf2 = async () => {}; app.props.stackFoldTempo = 80;
    wrap = part('link'); const dock = part('dock');
    Object.assign(app.els, { hdrFoldWrap: wrap, hdrFoldInner: part('leaf'), hdrDateHalf: part('date'), hdrTimeHalf: part('time'), hdrLink: part('plate'), dockSlot: { querySelector: () => dock } });
    const hinge = []; app.faces = { hdrDate: { setInverted() {}, turn: (open) => hinge.push(open) } };
    app.setState({ hdrPose: 'open' });
    await app.foldHdrClock(true);
    assert.deepEqual(hinge, [false], 'the switch in the hinge');
    assert.deepEqual(of(log, 'link').map((l) => l[1]), [[['rotate(0deg)', '0deg'], ['rotate(90deg)', '90deg']]], 'closed');
    log.length = 0;
    await app.foldHdrClock(false);
    assert.deepEqual(hinge, [false, true]);
    assert.deepEqual(of(log, 'dock')[0][2], ['rotate(90deg)', '90deg'], 'held folded while it comes out');
    assert.deepEqual(of(log, 'link').map((l) => [l[1], l[2]]), [[[['rotate(90deg)', '90deg'], ['rotate(0deg)', '0deg']], ['', undefined]]], 'opened');
});

// ---- the pocket in the header
// The header with sizes: a slot of `width` px, the pocket with its paddings, and the key that folds. A test reads
// what sizeHdrBar() writes. `free` is what the clock itself can take. The dock has no box while the page is drawn without
// the pocket, or while a test sets its offsetParent to null.
const REST = 21 + 13 + 2 * 8 + 8 + 30;                      // the dock's two sides, the pocket's, the gap, the fold key
function header(app, free) {
    const part = (css = {}, more = {}) => ({ style: { setProperty(k, v) { this[k] = v; }, removeProperty(k) { delete this[k]; } }, dataset: {}, css, ...more });
    const dock = part(), fold = part({}, { offsetWidth: 30 });
    const parts = { '[data-dockbar]': dock, '.dock': part({ paddingLeft: '21px', paddingRight: '13px', columnGap: '8px' }), '.tray': part({ paddingLeft: '8px', paddingRight: '8px' }), '.dock__fold': fold };
    let drawn = app.rv().hdrBarOn, parent = {}; const render = app.render;
    app.render = function () { render.call(this); drawn = this.rv().hdrBarOn; };
    Object.defineProperty(dock, 'offsetParent', { get: () => (drawn ? parent : null), set: (el) => { parent = el; } });
    const slot = { clientWidth: free + REST, offsetParent: {}, querySelector: (q) => parts[q] || null };
    globalThis.getComputedStyle = (el) => el.css || { getPropertyValue: () => '' };
    app.sizeFaceCanvas = () => {};
    Object.assign(app.els, { dockSlot: slot, hdrDateHalf: part(), hdrTimeHalf: part(), hdrFoldWrap: part(), hdrFoldInner: part() });
    const px = (v) => +parseFloat(v).toFixed(2);
    return {
        dock, fold, room: (w) => { slot.clientWidth = w + REST; },
        now: () => ({ pose: app.state.hdrPose, w: px(dock.style.width), h: px(dock.style.height) }),
    };
}
const near = (got, want) => assert.ok(Math.abs(got - want) < 0.02, `${got}, not ${want}`);

test('the docked clock is 34 px high where that fits', async () => {
    const app = await standby(), { W, H } = app.MM, head = header(app, 900);
    app.go('timing'); app.sizeHdrBar();
    assert.equal(head.now().pose, 'open');
    near(head.now().h, 34); near(head.now().w, 2 * W * 34 / H);
    // The paddings and the fold key are not free: with exactly the clock's width left it still has its full height.
    head.room(2 * W * 34 / H); app.sizeHdrBar(); near(head.now().h, 34);
    head.room(2 * W * 34 / H - 20); app.sizeHdrBar(); near(head.now().w, 2 * W * 34 / H - 20);
});

test('the pocket\'s fallbacks, in order: smaller, then two rows, then no pocket', async () => {
    const app = await standby(), { W, H } = app.MM, head = header(app, 900), flat = 2 * W * 24 / H, rows = W * 24 / (2 * H);
    app.go('timing'); app.sizeHdrBar();
    head.room(flat + 1); app.sizeHdrBar();
    assert.equal(head.now().pose, 'open'); near(head.now().w, flat + 1); near(head.now().h, (flat + 1) * H / (2 * W));
    head.room(flat - 1); app.sizeHdrBar();                  // lower than 24 px: it folds, and has its new size at once
    assert.deepEqual([head.now().pose, app.state.hdrPoseAuto, head.dock.dataset.pose], ['closed', true, 'closed']);
    near(head.now().h, 34); near(parseFloat(app.els.hdrTimeHalf.style.height), 17); near(head.now().w, W * 17 / H);
    head.room(rows + 1); app.sizeHdrBar();
    near(head.now().w, rows + 1); assert.deepEqual([app.state.hdrAutoHide, app.rv().hdrBarOn], [undefined, true]);
    head.room(rows - 1); app.sizeHdrBar();
    assert.deepEqual([app.state.hdrAutoHide, app.rv().hdrBarOn], [true, false]);
    // While the pocket is out of the page its fold key has no width. The clock does not come back into a place that
    // is too small for both.
    head.fold.offsetWidth = 0; head.room(rows); app.hdrUnhide();
    assert.equal(app.state.hdrAutoHide, true);
    head.room(rows + 25); app.hdrUnhide();
    assert.equal(app.state.hdrAutoHide, false);
});

test('the pocket stays while FACE is open, as large as with the clock in it', async () => {
    const app = await standby(), head = header(app, 480), seen = {};
    for (const room of ['timing', 'display', 'satellites']) {
        delete head.dock.dataset.pose; head.dock.style.width = head.dock.style.height = '';      // whoever sizes it now, it is the change of the room
        app.go(room); await Promise.resolve();
        const page = show(app), tray = one(page, '.tray');
        seen[room] = head.now();
        assert.deepEqual([app.rv().hdrBarOn, app.rv().hdrEmpty], [true, room === 'display'], room);
        assert.deepEqual([has(tray, 'data-empty'), tray.getAttribute('aria-hidden')], [room === 'display', String(room === 'display')], room);
        assert.equal(has(one(page, '.head'), 'data-docked'), room !== 'display', 'a phone shows the name on FACE');
    }
    near(seen.display.w, 480);
    assert.deepEqual([seen.display, seen.satellites], [seen.timing, seen.timing]);
});

test('an empty pocket takes no fold', async () => {
    const app = await standby(), head = header(app, 900), key = () => one(show(app), '.dock__fold'), click = () => one(show(app), '.dock__stage').fire('click');
    app.go('display'); app.sizeHdrBar();
    const was = head.now();
    await app.foldHdrClock(true);
    assert.deepEqual([head.now(), has(key(), 'disabled')], [was, true]);
    app.go('timing');
    assert.equal(has(key(), 'disabled'), false);
    key().fire('click');
    assert.equal(app.state.hdrPose, 'closed');
    app.go('display'); click();
    assert.equal(app.state.hdrPose, 'closed', 'a click on the outline');
    app.go('timing'); click();
    assert.equal(app.state.hdrPose, 'open', 'a click on the folded clock');
});

test('the outline opens without a fold when the window gets wide again', async () => {
    const app = await standby(), head = header(app, 200);
    app.sizeDispBar = () => {}; app.go('display'); app.sizeHdrBar();
    assert.deepEqual([head.now().pose, app.state.hdrPoseAuto], ['closed', true]);
    head.room(900); app.handleResize();
    assert.deepEqual([head.now().pose, app.state.hdrPoseAuto], ['open', false]);
    near(head.now().h, 34);
});

// A pocket that is out of the page has no box, and nothing sizes it there. It has its size as soon as it is back.
test('a pocket that comes back into the page has its size at once', async () => {
    const app = await standby(), { W, H } = app.MM, head = header(app, 900);
    app.go('timing'); app.sizeHdrBar(); near(head.now().w, 2 * W * 34 / H); await Promise.resolve();
    head.room(50); app.sizeHdrBar(); await Promise.resolve(); assert.equal(app.rv().hdrBarOn, false);
    head.room(220); app.hdrUnhide(); await Promise.resolve();
    assert.deepEqual([app.rv().hdrBarOn, head.now().pose, head.dock.dataset.pose], [true, 'closed', 'closed']); near(head.now().w, W * 17 / H);
});

test('the pocket has its size while the clock flies from the stage to FACE, and at once without motion', async () => {
    for (const moves of [true, false]) {
        const { app } = await onStage({ local: { 'pccweb.facePose': 'stacked' }, box: stacked }), { W, H } = app.MM; app.canAnimate = () => moves; app.state.docked = false;
        const head = header(app, 900), clock = app.els.stageClock, { animate } = clock, seen = [];
        clock.animate = (...a) => { seen.push(head.now().w); return animate(...a); };
        await app.openStage(); await Promise.resolve();
        if (moves) { assert.equal(seen.length, 1); near(seen[0], 2 * W * 34 / H); }
        assert.equal(head.dock.dataset.pose, 'open'); near(head.now().w, 2 * W * 34 / H);
    }
});

// The pocket comes into the page with the landing itself, and no room change comes after it.
test('a page that goes out of sight before the flight to FACE: the pocket has its size at once', async (t) => {
    t.after(() => { document.visibilityState = 'visible'; });
    const { app } = await onStage({ local: { 'pccweb.facePose': 'stacked' }, box: stacked }), { W, H } = app.MM; app.state.docked = false; app.props.foldTempo = 1; app.forceUpdate(); await Promise.resolve();
    const head = header(app, 900), sleep = app.sleep; let wait; app.sleep = (ms) => { wait = ms; return sleep(ms); };
    const opening = app.openStage(); await until(() => wait, 'the pause before the flight');
    assert.deepEqual([app.state.phase, app.rv().hdrBarOn, head.dock.dataset.pose], ['leaving', false, undefined], 'no pocket is in the page');
    document.visibilityState = 'hidden'; app.onVis(); await Promise.resolve();
    assert.deepEqual([app.state.phase, app.rv().hdrBarOn, head.dock.dataset.pose], ['app', true, 'open']); near(head.now().w, 2 * W * 34 / H);
    document.visibilityState = 'visible'; await opening;
});

// Under 610 px the header shows the name while FACE is open, and the pocket is out of the page. The name takes width.
test('a visit to FACE in a narrow window leaves the docked clock as it was', async () => {
    const app = await standby(), head = header(app, 480), dock = head.dock; app.sizeDispBar = () => {};
    const open = async (section, free) => { dock.offsetParent = section === 'display' ? null : {}; head.room(free); app.go(section); await Promise.resolve(); app.onTick(); };
    await open('timing', 480); const was = head.now(); assert.equal(was.pose, 'open');
    for (const beside of [250, 40]) {                          // room for two rows, and for none
        await open('display', beside);
        assert.deepEqual([app.state.hdrPose, !!app.state.hdrPoseAuto, !!app.state.hdrAutoHide], ['open', false, false], `${beside} px beside the name`);
        await open('timing', 480); assert.deepEqual([head.now(), app.rv().hdrBarOn], [was, true]);
    }
});

test('the clock in the pocket, and the one on FACE, are painted only while they are there', async (t) => {
    const app = await withSim(t), painted = new Set();
    app.faces = Object.fromEntries(['hdrDate', 'hdrTime', 'dispTime'].map((k) => [k, new Proxy({}, { get: (_, call) => (call === 'applyDeviceFrame' ? () => painted.add(k) : typeof call === 'string' && !call.startsWith('_') ? () => {} : undefined), set: () => true })]));
    app.driveCuckoo = () => {};
    app.go('display'); app.paintEmuFrame();
    assert.deepEqual([...painted], ['dispTime']);
    app.go('timing'); painted.clear(); app.paintEmuFrame();
    assert.deepEqual([...painted].sort(), ['hdrDate', 'hdrTime']);
    // A cuckoo of the firmware plays on the same faces.
    delete app.driveCuckoo;
    const played = [], face = (name) => ({ setSegField: () => played.push(name), computeField: () => ({}), segGeometry: () => ({ els: [] }) });
    app.faces = { hdrTime: face('hdrTime'), dispTime: face('dispTime') }; app.emu.cuckooActive = () => true;
    app.driveCuckoo({}); assert.deepEqual(played, ['hdrTime']);
    app.go('display'); played.length = 0; app.driveCuckoo({}); assert.deepEqual(played, ['dispTime']);
});

// ---- the front of the clock
// mitxela's smoked acrylic front is an extra: a clock has it or is bare. The page draws it unless it is told not to.
test('the clock is drawn with its acrylic front, and FACE can take it off: every face follows and the choice is kept', async () => {
    const app = await standby(), two = ['Acrylic', 'Bare'], at = (a) => two.filter((b) => control(a, 'display', b).getAttribute('aria-pressed') === 'true');
    const told = [], face = (name) => new Proxy({}, { get: (_, call) => (v) => { if (call === 'setFront') told.push(name + ' ' + v); } });
    app.faces = { dispDate: face('FACE'), hdrTime: face('header') };
    assert.deepEqual([at(app), document.documentElement.dataset.front, 'ledDimSmoked' in app.faceTokens()], [['Acrylic'], 'acrylic', true]);
    press(app, 'display', 'Bare');
    assert.deepEqual([at(app), told, localStorage.getItem('pccweb.faceFront'), document.documentElement.dataset.front], [['Bare'], ['FACE bare', 'header bare'], 'bare', 'bare']);
    press(app, 'display', 'Bare');
    assert.equal(told.length, 2, 'the same choice again changes nothing');
    const again = await standby({ local: { 'pccweb.faceFront': 'bare' } });
    assert.deepEqual([at(again), document.documentElement.dataset.front], [['Bare'], 'bare'], 'the next visit starts with it');
});

// ---- the clock's size and its two poses
test('the clock is flat where its digits can be read, else stacked, and stacked it is 1.618 times as large', async () => {
    const app = await standby(), { W, H } = app.MM;
    assert.equal(app.faceScale(2 * W * 2, 'flat'), 2);
    assert.ok(Math.abs(app.faceScale(2 * W * 2, 'stacked') / 2 - 1.618) < 0.001);
    assert.equal(app.faceScale(360, 'stacked'), 360 / W, 'a phone: the whole width');
    for (const px of [120, 296, 360, 610, 987, 1597]) assert.ok(app.faceScale(px, 'stacked') * W <= px && app.faceScale(px, 'flat') * 2 * W <= px, 'always the whole clock');
});

// ---- the bay
/// FACE with sizes: a frame of `width` px in a room of `room` px. A test reads what sizeDispBar() writes.
function bay(app, width, room = 1280) {
    const part = (parentElement = null) => ({ style: { setProperty(k, v) { this[k] = v; } }, dataset: {}, parentElement });
    const wrap = Object.assign(part(), { clientWidth: width }), bar = part(wrap), fold = part(bar), leaf = part(fold);
    const els = { dispWrap: wrap, dispBar: bar, dispFoldWrap: fold, dispFoldInner: leaf, dispDateHalf: part(leaf), dispTimeHalf: part(bar), dispWall: part(wrap), dispFloor: part(wrap), dispSpill: part(wrap), dispShade: part(wrap) };
    app.sizeFaceCanvas = () => {}; app.faces = {};
    Object.assign(app.els, els, { main: { clientWidth: room } });
    const px = (el, name) => parseFloat(els[el].style[name]);
    return { px, box: (el) => ['left', 'top', 'width', 'height'].map((name) => px(el, name)), pose: () => bar.dataset.pose, says: (el, name) => els[el].style[name] };
}
const PHI = (1 + Math.sqrt(5)) / 2;

test('the clock stands on the bay\'s floor', async () => {
    for (const c of [
        { width: 1000, room: 1042, pose: 'flat', side: 34, top: 55, floor: 89 },
        { width: 1000, room: 1042, pose: 'stacked', top: 55, floor: 89 },
        { width: 360, room: 386, pose: 'stacked', side: 13, top: 34, floor: 55 },
    ]) {
        const app = await standby({ local: { 'pccweb.facePose': c.pose } }), { W, H } = app.MM, b = bay(app, c.width, c.room), why = `${c.width} px, ${c.pose}`;
        app.go('display'); app.sizeDispBar();
        const [left, top, w, h] = b.box('dispBar'), row = h / (c.pose === 'flat' ? 1 : 2), horizon = b.px('dispWall', 'height');
        assert.equal(b.pose(), c.pose, why);
        near(h / w, c.pose === 'flat' ? H / (2 * W) : 2 * H / W);
        if (c.side) near(left, c.side);
        near(2 * left + w, c.width);
        assert.equal(top, c.top, why);
        assert.equal(b.says('dispWrap', '--bay-h'), c.top + Math.round(h) + c.floor + 'px', why);
        assert.equal(b.says('dispWrap', '--bay-under'), c.floor + 'px', why);
        assert.equal(horizon, c.top + Math.round(h) - Math.round(row / PHI ** 3), why + ': the floor begins over the lower edge');
        assert.equal(b.px('dispFloor', 'top'), horizon, 'the floor begins where the wall ends');
        for (const [el, wide, high, over] of [['dispSpill', 1.272 * w, 1.618 * row, 0.382], ['dispShade', 1.09 * w, 0.382 * row, 0.5]]) {
            const want = [(c.width - wide) / 2, top + h - over * high, wide, high];
            b.box(el).forEach((v, i) => assert.ok(Math.abs(v - want[i]) <= 0.51, `${why}: ${el} ${b.box(el)}, not ${want}`));
        }
    }
});

test('the bay\'s pose and size follow the width that the bay leaves free', async () => {
    const app = await standby(), { W, H } = app.MM, flat = 2 * W * app.FACE_MIN_H / H;       // the narrowest flat clock that can be read
    const b = bay(app, flat + 2 * 34 + 1);
    app.go('display'); app.sizeDispBar();
    assert.equal(b.pose(), 'flat');
    app.els.dispWrap.clientWidth -= 2; app.sizeDispBar(); app.sizeDispBar();                  // the first call changes the pose, the second lays it
    assert.equal(b.pose(), 'stacked');
    // The space at the sides steps down with the room, at the width where the kit's container query does.
    const frame = { clientWidth: 584 };
    app.els.main = { clientWidth: 611 }; assert.equal(app.faceWidth(frame), 584 - 68);
    app.els.main = { clientWidth: 610 }; assert.equal(app.faceWidth(frame), 584 - 26);
});

test('the tools of the bay', async () => {
    const app = await standby(), face = hero(app), stage = one(face, '.face__stage'), tools = one(stage, '.face__tools');
    const groups = (el) => all(el, '.seg').map((s) => s.getAttribute('aria-label'));
    assert.deepEqual(groups(tools), ['Pose of the clock', 'Front of the clock']);
    assert.deepEqual(groups(face), groups(tools), 'and nowhere else');
    const order = all(face), after = order.indexOf(tools);
    for (const el of [...all(face, '.mbtn'), all(face, 'button').find((x) => name(x) === 'Connect device')]) assert.ok(order.indexOf(el) > after && !all(stage).includes(el), name(el));
    assert.equal(all(face, '.mbtn').length, 3);
    // The clock is beside the box that is cut, not in it.
    assert.equal(one(stage, '.face__bar').parentNode, stage);
    assert.equal(all(one(stage, '.face__room'), '.board').length, 0);
});
