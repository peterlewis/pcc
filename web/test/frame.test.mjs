// The frame around the rooms: header, rail, tabs, the readouts on top of each room, the status menu and MONITOR.
import test from 'node:test';
import assert from 'node:assert/strict';
import { inside, run, startApp, until, withClock, withSim } from './app.mjs';
import { tick } from './fakes.mjs';
import { all, has, live, name, off, one, show, words } from './markup.mjs';

const ROOMS = { FACE: ['display'], SKY: ['satellites', 'signal', 'position', 'ground', 'archive', 'export'], TIMING: ['timing'], DEVICE: ['connect', 'devmodes', 'devbright', 'devconfig', 'devadvanced', 'devupdates'] };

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

test('behind the stage nothing can be reached', async () => {
    const app = await startApp({ pccd: false, entry: 'stage' }), names = () => all(show(app), 'button').map(name), frame = () => all(show(app), '.app__frame').length;
    assert.deepEqual([frame(), names().filter((n) => n === 'Open'), names().includes('FACE')], [0, ['Open'], false]);
    app.onKey({ key: 'Enter', target: {}, preventDefault() {} });
    assert.deepEqual([app.state.phase, frame(), names().includes('Open'), names().length > 10], ['app', 1, false, true], 'and in the app the stage cannot be');
});

test('MONITOR: its button says if it is open, and closed it cannot be reached', async () => {
    const app = inside(await startApp({ pccd: false })), button = () => all(show(app), 'button').find((b) => b.getAttribute('aria-controls') === 'monitor');
    let focused = null; const focus = (what) => ({ focus: () => { focused = what; }, contains: (el) => el === what });
    app.els.monitorBtn = focus('button'); app.els.drawer = focus('drawer');
    assert.deepEqual([button().getAttribute('aria-expanded'), all(show(app), '.drawer').length], ['false', 0]);
    app.rv().onToggleDrawer(); await until(() => focused);
    assert.equal(focused, 'drawer', 'it stands at the end of the page, so it takes the focus');
    assert.deepEqual([button().getAttribute('aria-expanded'), all(show(app), '.drawer').length], ['true', 1]);
    assert.deepEqual(['id', 'tabindex'].map((a) => one(show(app), '.drawer').getAttribute(a)), ['monitor', '-1']);
    document.activeElement = 'drawer';
    app.onKey({ key: 'Escape', target: {}, preventDefault() {} });
    assert.deepEqual([app.state.drawerOpen, focused], [false, 'button'], 'Escape closes it, and the focus goes back to its button');
    app.rv().onToggleDrawer(); await until(() => focused === 'drawer');
    app.els.monitorBtn.offsetParent = null; app.els.statusBtn = focus('status');
    all(one(show(app), '.drawer'), 'button').find((b) => name(b) === 'Close').fire('click');
    assert.deepEqual([app.state.drawerOpen, focused], [false, 'status'], 'and so does Close; on a phone the button is in the status menu');
    focused = null; app.rv().onToggleDrawer(); await until(() => focused); document.activeElement = 'elsewhere'; focused = null;
    app.rv().onToggleDrawer();
    assert.deepEqual([app.state.drawerOpen, focused], [false, null], 'a focus outside of it stays where it is');
});

test('a control that goes away hands the focus to the one left beside it, and else to the page', async () => {
    const app = inside(await startApp({ pccd: false })), engine = Object.getPrototypeOf(Object.getPrototypeOf(app)), draw = engine.render;
    const el = (cls, ...kids) => {
        const e = { style: {}, isConnected: true, parentElement: null, matches: (q) => q.split(', ').includes(cls), focus() { document.activeElement = e; },
            get offsetParent() { for (let p = e; p; p = p.parentElement) if (p.style.display === 'none') return null; return document; },
            querySelectorAll: () => kids.flatMap((k) => [...(k.cls === 'button' ? [k] : []), ...k.querySelectorAll()]) };
        e.cls = cls; for (const k of kids) k.parentElement = e;
        return e;
    };
    const connect = el('button'), leave = el('button'), other = el('button'), off = el('sc-if', connect), on = el('sc-if', leave), room = el('.room', el('.line', off, on), other), page = el('.page', room, el('button'));
    app.els.main = el('main', page); on.style.display = 'none';
    const render = (change) => { engine.render = change; try { app.render(); } finally { engine.render = draw; } };
    document.activeElement = connect;
    render(() => {}); assert.equal(document.activeElement, connect, 'it stays: so does the focus');
    render(() => { off.style.display = 'none'; on.style.display = 'contents'; }); assert.equal(document.activeElement, leave, 'Connect is gone, and Disconnect is there');
    render(() => { leave.isConnected = false; on.style.display = 'none'; }); assert.equal(document.activeElement, other, 'nothing is left in its line');
    render(() => { room.style.display = 'none'; }); assert.equal(document.activeElement, app.els.main, 'nor in its room');
    document.activeElement = null;
});

// While the clock is on FACE the fold key of the header is disabled, and the kit hides it.
test('key 1 with the focus on the fold key: FACE opens, and the focus goes on in the header', async (t) => {
    const app = inside(await startApp({ pccd: false })); app.go('timing'); app.setState({ docked: true, hdrAutoHide: false });
    const page = live(app, t), fold = one(page.root, '.dock__fold'); fold.focus(); app.forceUpdate(); await tick();
    assert.deepEqual([document.activeElement === fold, off(fold), page.asked], [true, false, 0], 'a render asks for no style');
    app.fire('keydown', { key: '1', target: fold }); await tick();
    assert.deepEqual([app.state.section, !!off(fold)], ['display', true]);
    assert.equal(document.activeElement.getAttribute('aria-controls'), 'status', 'the first one that is left in the header');
});

// A control that is disabled by its own press and is still seen keeps the focus. Its neighbour may write to the clock.
test('Send of CONFIG keeps the focus after its press, and Save to clock does not get it', async (t) => {
    const app = inside(await startApp({ files: { 'config.txt': 'MODE_ISO8601_STD = on\npage_ms = 3000\n' } })); await until(() => app.appMode() === 'connected' && app.cfgEd.from === 'clock');
    app.setState({ cfgWrite: true }); app.go('devconfig'); await tick();
    app.els.cfgEditor = { value: app.cfgEd.text.replace('3000', '5000') }; app.rv().onCfgInput();
    const page = live(app, t), send = one(page.root, (el) => el.tagName === 'BUTTON' && /^Send/.test(name(el)) && words(el.parentNode).includes('Save to clock')), save = page.find('Save to clock');
    assert.deepEqual([!!off(send), !!off(save)], [false, false]);
    send.focus(); send.fire('click'); await tick();
    assert.deepEqual([!!off(send), !!off(save)], [true, false], 'it is sent, and it can still be saved');
    assert.equal(document.activeElement === send, true, 'the focus');
});

test('a key that is held does not press the control that got the focus', async (t) => {
    const app = inside(await startApp({ pccd: false })); app.go('connect');
    const { root } = live(app, t);
    const taken = (key, repeat, target) => { let n = 0; app.fire('keydown', { key, repeat, target, preventDefault() { n++; } }); return n > 0; };
    /// RELOAD in the header goes away with its press, and its neighbour has the focus.
    const hand = async () => {
        app.setState({ appStale: true }); await tick(); const reload = all(root, 'button').find((b) => /RELOAD/.test(words(b)));
        reload.focus(); assert.equal(taken('Enter', false, reload), false); app.setState({ appStale: false }); await tick();
        const got = document.activeElement; assert.ok(got && got !== reload && got.tagName === 'BUTTON', 'the neighbour'); return got;
    };
    for (const key of ['Enter', ' ']) {
        const got = await hand(), other = all(root, 'button').find((b) => b !== got);
        assert.deepEqual([taken(key, true, got), taken(key, true, got), taken(key, true, other), taken('a', true, got)], [true, true, false, false], JSON.stringify(key));
        app.fire('keyup', { key: 'Shift', target: got }); assert.equal(taken(key, true, got), true, 'another key');
        app.fire('keyup', { key, target: got }); assert.deepEqual([taken(key, true, got), taken(key, false, got), taken(key, true, got)], [false, false, false], 'after its release it is as any other');
    }
    let got = await hand(); assert.deepEqual([taken('Enter', false, got), taken('Enter', true, got)], [false, false], 'a new press');
    got = await hand(); app.fire('focusout', { target: got }); assert.equal(taken('Enter', true, got), false, 'the focus has left it');
});

test('what the connection does is said to a screen reader too, in FACE and on CONNECTION', async () => {
    const app = inside(await startApp()), says = (section) => { app.go(section); return all(show(app), '.note').filter((p) => p.getAttribute('role') === 'status').map(words); };
    await until(() => app.appMode() === 'connected');
    for (const section of ['display', 'connect']) assert.deepEqual(says(section), ['The clock is connected. What you change in the app goes to it.']);
    app.rv().onDisconnect();
    for (const section of ['display', 'connect']) assert.deepEqual(says(section), ['No clock is connected. The page shows the time of this computer.']);
});

test('a new version is out: on a phone the button is one word', async () => {
    const app = inside(await startApp({ pccd: false }));
    app.setState({ appStale: true });
    const button = all(show(app), 'button').find((b) => /RELOAD/.test(words(b)));
    assert.deepEqual([words(button), words(one(button, '.head__word'))], ['NEW VERSION RELOAD', 'NEW VERSION']);
});

test('the status menu: a button that opens and closes it, Escape, and a click beside it', async () => {
    const app = await withClock(), button = () => all(show(app), 'button').find((b) => b.getAttribute('aria-controls') === 'status');
    let focused = null; app.els.statusBtn = { focus: () => { focused = 'button'; } }; app.els.statusMenu = { contains: (el) => el === 'in it' };
    assert.deepEqual([button().getAttribute('aria-expanded'), words(button())], ['false', 'LOCKED FIX']);
    app.rv().onHdrStatus();
    const menu = one(show(app), '.pop');
    assert.equal(button().getAttribute('aria-expanded'), 'true');
    const rows = all(menu, '.row').map(words);
    assert.match(rows.pop(), /^Fix age \d\.\d s$/);
    assert.deepEqual(rows, [`Port ${app.rv().portLabel}`, 'Framing 115200 8N1', 'Fix FIX', 'Satellites 9 / —']);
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
            const names = tabs.map((tab) => { app.go(tab); return all(all(show(app), '.rack')[0], '.rack__k').map(words).join(); });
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
