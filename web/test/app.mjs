// The whole app in Node: its real code and the real firmware, with a page that has no elements. `app.rv()` is what
// the page would show (every {{name}} of index.html), and a test calls the app's own functions as the buttons do.
// Nothing here reaches the network: `fetch` answers from this folder, from the pretend pccd, or with 404.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { after, afterEach } from 'node:test';
import { fakeBridge, frame, gpsOrbits, tick } from './fakes.mjs';
import { DEFAULT_CONFIG } from '../js/default-config.js';

const web = new URL('../', import.meta.url);
const store = (init = {}) => {
    const m = new Map(Object.entries(init));
    return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), clear: () => m.clear() };
};
const set = (name, value) => Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
let n = 0;

// move() catches what fails in a move of the clock, and logs it. No test that starts an app passes over that: the test in
// which it happened fails. One that expects the error takes console.error for itself (errors() in moves.test.mjs).
const MOVE_FAILED = /^\[pcc\] (a move of the clock failed|the clock is not in its place)/, failed = [], say = console.error;
console.error = (...a) => { if (MOVE_FAILED.test(a[0])) failed.push(a.map((v) => v?.stack || String(v)).join(' ')); say.apply(console, a); };
const noFailedMove = () => { const all = failed.splice(0); assert.equal(all.length, 0, all.join('\n')); };
afterEach(noFailedMove);
after(noFailedMove);                                 // what came when the last test was over

const bytes = (v) => (typeof v === 'string' ? new TextEncoder().encode(v) : new Uint8Array(v));

/// Start the app. The one before it is closed, as when a page is loaded again. `files` is the pretend clock's drive ({ 'config.txt': text or bytes, ... }), read through pccd. Like
/// pccd it stores a file only over the version that was read. `app.bridge.drive` holds it, `app.bridge.text(name)` reads it.
/// `clock: false` starts pccd without a clock on USB, `pccd: false` without pccd. `left`: the user pressed
/// DISCONNECT in this tab before, so the app does not connect by itself.
/// `health` is added to what pccd answers on /health. `lost(path, n)`: does the nth question for that path get no answer?
/// `web` holds pages of the network that a data source may read: { url: () => answer }.
/// `entry`: 'skip' starts in the app, as most tests want it, and 'stage' where the page opens for a person.
/// `app.geo` answers the browser's question for the location: app.geo.answer(lat, lon) or app.geo.refuse().
export async function startApp({ files = {}, clock = true, pccd = true, local = {}, left = false, health = {}, lost, web: pages = {}, entry = 'skip' } = {}) {
    const heard = { window: [], document: [] };      // what the app listens to, on the two that hear everything
    const ears = (at) => ({ addEventListener: (type, fn, capture) => { heard[at].push({ type, fn, capture: !!(capture && (capture === true || capture.capture)) }); }, removeEventListener: (type, fn) => { heard[at] = heard[at].filter((l) => l.type !== type || l.fn !== fn); } });
    const page = { protocol: 'http:', hostname: 'localhost', host: 'localhost:4192', port: '4192', pathname: '/', search: '', hash: '', origin: 'http://localhost:4192', href: 'http://localhost:4192/', reload() {}, replace() {}, assign() {} };
    const bar = { content: '' };                     // <meta name="theme-color">
    set('document', { baseURI: web.href, getElementById: () => ({ nodeType: 9 }), querySelector: (q) => (q.startsWith('meta') ? bar : null), documentElement: { dataset: {} }, visibilityState: 'visible', ...ears('document') });
    set('getComputedStyle', (el) => ({ getPropertyValue: (name) => (el || document.documentElement).dataset.theme + ' ' + name }));
    const still = { on: true, heard: [] };           // the one question of the app: does the person want less motion?
    let started = null;                              // the app puts itself here before it starts: then its way in is chosen
    set('window', { get __pcc() { return started; }, set __pcc(app) { started = app; app.props.entry = entry; }, ...ears('window'), matchMedia: () => ({ get matches() { return still.on; }, addEventListener: (type, fn) => still.heard.push(fn), removeEventListener() {} }), location: page, innerWidth: 1280, innerHeight: 800, devicePixelRatio: 1 });
    set('location', page);
    const geo = { asked: [], answer: (lat, lon) => geo.asked.splice(0).forEach((q) => q.yes({ coords: { latitude: lat, longitude: lon } })), refuse: () => geo.asked.splice(0).forEach((q) => q.no({ code: 1 })) };
    set('navigator', { geolocation: { getCurrentPosition: (yes, no) => geo.asked.push({ yes, no }) } });
    set('localStorage', store(local || {}));
    set('sessionStorage', store(left ? { 'pcc.left': '1' } : {}));
    // `local: null`: the browser refuses storage to this site (cookies blocked). The names themselves throw then.
    if (local === null) for (const name of ['localStorage', 'sessionStorage']) Object.defineProperty(globalThis, name, { get() { throw new DOMException('The operation is insecure.', 'SecurityError'); }, configurable: true });
    set('indexedDB', { open: () => ({}) });          // a database that never opens: the browser log stays off
    let frames = [];                                 // no frames by themselves: a test calls app.frame(), or app.nextFrame()
    set('requestAnimationFrame', (fn) => { frames.push(fn); return 0; });
    set('cancelAnimationFrame', () => {});
    for (const name of ['setInterval', 'setTimeout']) {   // the app's timers must not keep the test alive, and they end with its page
        const real = globalThis[name];
        if (!real.unrefs) set(name, Object.assign((run, ...a) => {
            if (!new Error().stack.includes(new URL('js/', web).href)) return real(run, ...a);
            const page = n, t = real((...v) => { if (page === n) run(...v); }, ...a);
            t.unref?.(); return t;
        }, { unrefs: true }));
    }
    const drive = { ...files }, version = (name) => 'v' + createHash('sha1').update(bytes(drive[name])).digest('hex').slice(0, 12);
    const bridge = fakeBridge({
        running: pccd, lost,
        health: { ...(files['config.txt'] == null ? {} : { drive: '/Volumes/CLOCK' }), ...health },
        routes: {
            '/drive': (u, init) => {
                const name = u.searchParams.get('file'), was = u.searchParams.get('was');
                if (init.method === 'POST') {
                    if (was && was !== version(name)) return new Response('config.txt has changed since it was read\n', { status: 409 });
                    drive[name] = bytes(init.body);
                    return Response.json({ ok: true, version: version(name) });
                }
                return drive[name] == null ? new Response('', { status: 404 }) : new Response(drive[name], { headers: { 'X-Mtime': '1798000000', 'X-Version': version(name) } });
            },
        },
    });
    bridge.plugged = clock; bridge.drive = drive; bridge.text = (name) => new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes(drive[name]));
    const answer = globalThis.fetch;
    globalThis.fetch = async (url, init) => {
        const u = new URL(String(url), web);
        if (pages[u.href]) return Response.json(pages[u.href]());
        if (u.protocol !== 'file:') return answer(url, init);
        try { const b = readFileSync(u); return new Response(b); } catch { return new Response('', { status: 404 }); }
    };
    await import(`../js/app-controller.js?app=${++n}`);
    const app = window.__pcc;
    app.bridge = bridge; app.geo = geo;
    app.rv = () => app.renderVals();
    /// The person turns reduced motion off (`true`: things move) or on, while the page is open.
    app.motion = (moves) => { still.on = !moves; for (const fn of still.heard) fn({ matches: still.on }); };
    /// `ms` of the app's running time, one drawn frame every 100 ms.
    app.frame = (ms = 100) => { for (let t = 0; t < ms; t += 100) { app._emuLast = app._idleLast = performance.now() - 100; app.driveEmu(); app.stageTick(Date.now()); } };
    /// The next frame of the browser: what the app has asked for with requestAnimationFrame, its own loop too.
    app.nextFrame = () => { const due = frames; frames = []; for (const fn of due) fn(performance.now()); };
    /// An event that no element of the page has stopped, past the app's own listeners: down from the window, and up again.
    app.fire = (type, more = {}) => {
        let stopped = false; const e = { type, target: {}, preventDefault() {}, ...more, stopPropagation() { stopped = true; more.stopPropagation?.(); } };
        for (const [at, capture] of [['window', true], ['document', true], ['document', false], ['window', false]]) {
            if (stopped) return;
            for (const l of heard[at]) if (l.type === type && l.capture === capture) l.fn(e);
        }
    };
    for (let i = 0; i < 200 && !(app.ready && app.emuReady); i++) await tick(10);
    await app.emuReady;
    await tick();
    return app;
}

const computer = Date.now.bind(Date);
let shown = null;
Date.now = () => shown ?? computer();
globalThis.Date = class extends Date { constructor(...at) { super(...(at.length ? at : [Date.now()])); } };     // `new Date()` too
/// The time the app reads: `ms` until the next call, or the computer's own again (null).
export const setTime = (ms) => { shown = ms; };

/// 120 pulses in a row of a real clock: how far each came from the start of its second, in ticks of 12.5 ns.
export const TICKS = [
    -242, -244, -251, -249, -246, -247, -246, -247, -246, -247, -245, -248, -241, -253, -239, -253, -247, -247, -241, -250, -247, -246, -246, -247,
    -245, -248, -247, -246, -247, -247, -245, -247, -246, -245, -242, -251, -248, -246, -244, -240, -255, -247, -245, -247, -247, -246, -247, -246,
    -247, -246, -247, -247, -245, -247, -247, -246, -246, -247, -246, -247, -248, -245, -248, -247, -243, -248, -247, -245, -244, -247, -242, -252,
    -246, -247, -244, -244, -251, -239, -253, -246, -249, -245, -247, -246, -246, -246, -245, -246, -249, -246, -244, -247, -249, -244, -248, -243,
    -249, -246, -242, -252, -244, -247, -247, -247, -239, -255, -245, -246, -247, -246, -246, -246, -248, -244, -248, -247, -246, -247, -247, -244,
];

/// What the clock sends in the second `t` (epoch, UTC), with a fix at `lat`, `lon`. `fix: false`: no satellites.
/// The rest of $PMTXTS as a good clock has it: `ns` the phase, `flags` 7 = valid, pulse, good RTC.
export function second(t, { lat = 51.4779, lon = -0.0015, fix = true, seq = t % 1e8, ns = 0, calerr = -40, sincecal = t % 63, temp = 32, flags = fix ? 7 : 5, sats = 9 } = {}) {
    const d = new Date(t * 1000), two = (v) => String(v).padStart(2, '0');
    const hms = two(d.getUTCHours()) + two(d.getUTCMinutes()) + two(d.getUTCSeconds()) + '.000', dmy = two(d.getUTCDate()) + two(d.getUTCMonth() + 1) + two(d.getUTCFullYear() % 100);
    const dm = (v, w) => { const a = Math.abs(v), g = Math.floor(a); return String(g).padStart(w, '0') + ((a - g) * 60).toFixed(4).padStart(7, '0'); };
    const at = fix ? `${dm(lat, 2)},${lat < 0 ? 'S' : 'N'},${dm(lon, 3)},${lon < 0 ? 'W' : 'E'}` : ',,,';
    const ticks = Math.round(ns / 12.5), subms = ticks < 0 ? 999 : 0, systick = ticks < 0 ? -ticks : 79999 - ticks;
    return [
        ...(fix || flags & 2 ? [frame(`PMTXTS,${seq},${t},${subms},${systick},79999,${calerr},${sincecal},${temp},${flags}`)] : []),
        frame(`GNRMC,${hms},${fix ? 'A' : 'V'},${at},0.00,0.00,${dmy},,,${fix ? 'A' : 'N'}`),
        frame(`GNGGA,${hms},${at},${fix ? 1 : 0},${String(fix ? sats : 0).padStart(2, '0')},${fix ? '0.90' : '25.5'},${fix ? '46.0,M,45.5,M' : ',,,'},,`),
    ];
}
/// Seconds of a clock, one after the other, each drawn by the app. `seq`: its count of pulses in the first one. Returns the next second.
export function run(app, seconds, opts = {}) {
    let t = opts.from ?? Math.floor(Date.now() / 1000);
    for (let i = 0; i < seconds; i++, t++) { for (const l of second(t, opts.seq == null ? opts : { ...opts, seq: Math.floor(opts.seq) + i })) app.bridge.line(l); app.frame(1000); app.onTickStats?.(); }
    return t;
}

export const until = async (ok, what) => { for (let i = 0; i < 200; i++) { if (ok()) return; await tick(10); } assert.fail('never happened: ' + what); };
/// From the stage into the app.
export const inside = (app) => { app.jumpToApp(); return app; };
/// The app with a clock that has run for two minutes, its file read.
export async function withClock(opts = {}) {
    const app = inside(await startApp({ files: { 'config.txt': DEFAULT_CONFIG }, ...opts }));
    await until(() => app.appMode() === 'connected' && app.cfgEd.from === 'clock', 'the clock connects and its file is read');
    run(app, 130);
    return app;
}
/// A simulation that runs for two minutes, with satellites in its sky. `t`: the test, which gets its own time back at its end.
export async function withSim(t) {
    let now = Date.UTC(2026, 11, 24, 12); setTime(now); t.after(() => setTime(null));
    const app = inside(await startApp({ clock: false, left: true, local: { 'pcc.tle.gps-ops': JSON.stringify({ t: now, txt: gpsOrbits(now) }) } }));
    app.setSim(true);
    for (let i = 0; i < 120; i++) { setTime(now += 1000); app.frame(1000); app.onTick(); }
    return app;
}

/// One of the readouts on top of the rooms: its value with the unit, the line under it, and where it comes from (live:
/// the clock, sim, stale: old or assumed, absent: a dash).
export function readout(app, name) {
    const v = app.rv(), c = ['display', 'sky', 'timing', 'device'].flatMap((room) => app.rackOf(room, v)).find((x) => x.k === name);
    return [c.v + c.u, c.s, c.state];
}
