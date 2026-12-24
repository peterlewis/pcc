// The frame around the rooms: header, rail, tabs, the readouts on top of each room, the status menu and MONITOR.
import test from 'node:test';
import assert from 'node:assert/strict';
import { run, setTime, startApp } from './app.mjs';
import { all, has, name, one, show, words } from './markup.mjs';
import { gpsOrbits, tick } from './fakes.mjs';
import { DEFAULT_CONFIG } from '../js/default-config.js';

const ROOMS = { FACE: ['display'], SKY: ['satellites', 'signal', 'position', 'ground', 'archive', 'export'], TIMING: ['timing'], DEVICE: ['connect', 'devmodes', 'devbright', 'devconfig', 'devadvanced', 'devupdates'] };
const until = async (ok, what) => { for (let i = 0; i < 200; i++) { if (ok()) return; await tick(10); } assert.fail('never happened: ' + what); };
const inside = (app) => { app.jumpToApp(); return app; };                    // past the entry screen
async function withClock(opts = {}) {
    const app = inside(await startApp({ files: { 'config.txt': DEFAULT_CONFIG }, ...opts }));
    await until(() => app.appMode() === 'connected' && app.cfgEd.from === 'clock', 'the clock connects and its file is read');
    run(app, 130);
    return app;
}
/// A simulation that runs for two minutes, with satellites in its sky.
async function withSim(t) {
    let now = Date.UTC(2026, 11, 24, 12); setTime(now); t.after(() => setTime(null));
    const app = inside(await startApp({ clock: false, left: true, local: { 'pcc.tle.gps-ops': JSON.stringify({ t: now, txt: gpsOrbits(now) }) } }));
    app.rv().onStandbyExplore();
    for (let i = 0; i < 120; i++) { setTime(now += 1000); app.frame(1000); app.onTick(); }
    return app;
}

test('the rail and the tabs name the open room and the open tab', async () => {
    const app = inside(await startApp({ pccd: false }));
    for (const [room, tabs] of Object.entries(ROOMS)) for (const tab of tabs) {
        app.go(tab);
        const page = show(app), current = (part) => all(page, part).filter((b) => b.getAttribute('aria-current') === 'page').map(words);
        assert.deepEqual(current('.nav'), [room]);
        assert.deepEqual(current('.tab').length, tabs.length > 1 ? 1 : 0, tab);
        assert.equal(words(one(page, 'h1')), [room, ...current('.tab')].join(', '));
    }
});

test('the keys 1 to 4 open the rooms in the order of the rail', async () => {
    const app = inside(await startApp({ pccd: false })), key = (k, target = {}) => app.onKey({ key: k, target, preventDefault() {} });
    const open = ['1', '2', '3', '4'].map((k) => { key(k); return app.roomOf(app.state.section); });
    assert.deepEqual(open, ['display', 'sky', 'timing', 'device']);
    key('1', { tagName: 'INPUT' });
    assert.equal(app.roomOf(app.state.section), 'device', 'a number that is typed into a field stays there');
    key('9');
    assert.equal(app.roomOf(app.state.section), 'device');
});

test('behind the entry screen nothing can be reached', async () => {
    const app = await startApp({ pccd: false });
    assert.equal(app.state.entryVisible, false, 'reduced motion goes straight in');
    app.setState({ phase: 'entry', entryVisible: true });
    assert.deepEqual(all(show(app), 'button').map(name), ['Open']);
    app.onKey({ key: 'Enter', target: {}, preventDefault() {} });
    assert.equal(app.state.entryVisible, false);
    assert.ok(all(show(app), 'button').length > 10);
});

test('MONITOR: its button says if it is open, and closed it cannot be reached', async () => {
    const app = inside(await startApp({ pccd: false })), button = () => all(show(app), 'button').find((b) => b.getAttribute('aria-controls') === 'monitor');
    let focused = null; const focus = (what) => ({ focus: () => { focused = what; }, contains: (el) => el === what });
    app.els.monitorBtn = focus('button'); app.els.drawer = focus('drawer');
    assert.deepEqual([button().getAttribute('aria-expanded'), all(show(app), '.drawer').length], ['false', 0]);
    app.rv().onToggleDrawer();
    assert.deepEqual([button().getAttribute('aria-expanded'), all(show(app), '.drawer').length], ['true', 1]);
    assert.equal(one(show(app), '.drawer').getAttribute('id'), 'monitor');
    document.activeElement = 'drawer';
    app.onKey({ key: 'Escape', target: {}, preventDefault() {} });
    assert.deepEqual([app.state.drawerOpen, focused], [false, 'button'], 'Escape closes it, and the focus goes back to its button');
});

test('the status menu: a button that opens and closes it, Escape, and a click beside it', async () => {
    const app = await withClock(), button = () => all(show(app), 'button').find((b) => b.getAttribute('aria-controls') === 'status');
    let focused = null; app.els.statusBtn = { focus: () => { focused = 'button'; } }; app.els.statusMenu = { contains: (el) => el === 'in it' };
    assert.deepEqual([button().getAttribute('aria-expanded'), words(button())], ['false', 'LOCKED FIX']);
    app.rv().onHdrStatus();
    const menu = one(show(app), '.pop');
    assert.equal(button().getAttribute('aria-expanded'), 'true');
    assert.deepEqual(all(menu, '.row').map(words), [`Port ${app.rv().portLabel}`, 'Framing 115200 8N1', 'Fix FIX', 'Satellites 9 / —', `Fix age ${app.rv().cAge}`]);
    app.onPointerDown({ target: 'in it' });
    assert.equal(app.state.hdrPop, true);
    app.onPointerDown({ target: 'beside it' });
    assert.equal(app.state.hdrPop, false);
    app.rv().onHdrStatus();
    app.onKey({ key: 'Escape', target: {}, preventDefault() {} });
    assert.deepEqual([app.state.hdrPop, focused], [false, 'button']);
});

test('the docked clock comes back as soon as it can be read again', async () => {
    const app = inside(await startApp({ pccd: false })), slot = { clientWidth: 90, offsetParent: {}, querySelector: () => null };
    app.els.dockSlot = slot; app.state.hdrAutoHide = true;
    app.onTick();
    assert.equal(app.state.hdrAutoHide, true, 'no room for a row of 12 px');
    slot.clientWidth = 233;                             // a phone, without the name beside it
    app.onTick();
    assert.equal(app.state.hdrAutoHide, false);
});

// At the narrowest that six cells stand side by side, a cell has room for 130 px of text.
const WIDTH = { v: 14.95, word: 11.7, long: 9.1, k: 8.14, s: 7.15 };
const STATES = ['live', 'sim', 'stale', 'absent', 'alert'];
function checkRack(app, what) {
    for (const [room, [tab]] of Object.entries(ROOMS)) {
        app.go(tab);
        const cells = all(show(app), '.rack__cell'), at = `${what}, ${room}: `;
        assert.equal(cells.length, 6, at + 'six readouts');
        for (const cell of cells) {
            const part = (c) => all(cell, c)[0], v = part('.rack__v'), unit = words(one(v, '.unit')), value = v.firstChild.nodeValue.trim();
            const wide = [...value].length * WIDTH[v.getAttribute('data-size') || 'v'] + (unit ? 3 + [...unit].length * 7.77 : 0), k = words(part('.rack__k')), s = words(part('.rack__s'));
            assert.ok(wide <= 130, `${at}${k} "${words(v)}" is ${Math.round(wide)} px wide`);
            assert.ok([...k].length * WIDTH.k <= 130, `${at}${k}`);
            assert.ok(s && [...s].length * WIDTH.s <= 130, `${at}${k}: "${s}"`);
            const state = cell.getAttribute('data-state');
            assert.ok(STATES.includes(state), `${at}${k}: ${state}`);
            assert.equal(value === '—', state === 'absent', `${at}${k}: "${value}" is ${state}`);
        }
    }
}

test('six readouts on top of each room, and no text in them is cut', async (t) => {
    await t.test('Standby', async () => checkRack(inside(await startApp({ pccd: false })), 'Standby'));
    await t.test('Simulation', async (t) => {
        const app = await withSim(t); checkRack(app, 'simulation');
        assert.ok(['display', 'sky', 'timing', 'device'].every((room) => app.rackOf(room, app.rv()).some((c) => c.state === 'sim') && !app.rackOf(room, app.rv()).some((c) => c.state === 'live' && c.k !== 'Recorder')), 'nothing looks measured');
    });
    await t.test('a clock', async () => checkRack(await withClock(), 'clock'));
    await t.test('a clock without a fix', async () => { const app = await withClock(); run(app, 40, { fix: false }); checkRack(app, 'no fix'); });
    await t.test('all tabs of a room show the same six', async () => {
        const app = await withClock();
        for (const tabs of Object.values(ROOMS)) {
            const names = tabs.map((tab) => { app.go(tab); return all(show(app), '.rack__k').map(words).join(); });
            assert.equal(new Set(names).size, 1, names[0]);
        }
    });
    await t.test('every mode of the date row', async () => {
        const app = inside(await startApp({ pccd: false })), labels = [...app.MODE_DEFS.map((d) => d.label), 'DISPLAY TEST', 'FIRST FIX TIME'];
        for (const label of labels) assert.ok([...label].length * WIDTH[app.fit(label) || 'v'] <= 130, label);
    });
});

test('the bands under the header: what is the matter, one line, and what to do', async () => {
    const app = await withClock({ files: {} }).catch(() => null) || inside(await startApp({ files: {} }));
    await until(() => app.appMode() === 'connected', 'the clock connects');
    app.session.S.t0 -= 10;
    const band = one(show(app), '.band');
    assert.match(words(band), /^config\.txt not read /);
    assert.ok(all(band, 'button').length >= 1);
    app.rv().onCfgNagOff();
    assert.equal(all(show(app), '.band').length, 0);
});

test('REVIEW: the header does not say that the clock is locked now', async () => {
    const app = await withClock();
    app._review = { playT: Math.floor(Date.now() / 1000) - 3600, source: 'pccd' }; app._replay = { seek() {}, kind: 'pccd' };
    app.enterReview();
    const page = show(app);
    assert.match(words(one(page, '.head__two')), /^REVIEW /);
    assert.match(words(one(page, '.band')), /^Review /);
    assert.equal(has(one(page, '.head'), 'inert'), false);
    app.exitReview();
    assert.match(words(one(show(app), '.head__two')), /^LOCKED /);
});
