// Stand-ins for the two ways to a clock: a Web Serial port and pccd's WebSocket. Each keeps the commands
// the app sent and lets a test play the clock's side. Nothing here opens a port or a socket.
import { existsSync, readFileSync } from 'node:fs';
import { MODE_NAMES } from '../js/settings-bin.js';

/// `body` as the firmware sends it: `$body*HH`, with the real checksum.
export function frame(body) {
    let c = 0;
    for (const ch of body) c ^= ch.charCodeAt(0);
    return `$${body}*${c.toString(16).toUpperCase().padStart(2, '0')}`;
}

/// The satellites of one system on one signal, as GSV lists them: four in a sentence. A satellite is
/// [number, elevation, azimuth, C/N0]; null leaves the field empty, as the receiver does.
export function gsv(talker, sats, signal = 1) {
    const f = (v, w = 2) => (v == null ? '' : String(v).padStart(w, '0')), n = Math.max(1, Math.ceil(sats.length / 4));
    return Array.from({ length: n }, (_, m) => frame([talker + 'GSV', n, m + 1, f(sats.length),
        ...sats.slice(m * 4, m * 4 + 4).flatMap(([prn, el, az, snr]) => [f(prn), f(el), f(az, 3), f(snr)]), ...(signal == null ? [] : [signal])].join(',')));
}
/// The satellites of one system in the position (GSA). `system`: 1 GPS, 2 GLONASS, 3 Galileo, 4 BeiDou, 5 QZSS; null leaves the field away.
export function gsa(system, prns, { mode = 3, talker = 'GN', pdop = 1.5, hdop = 0.9, vdop = 1.2 } = {}) {
    const slots = Array.from({ length: 12 }, (_, i) => (prns[i] == null ? '' : String(prns[i]).padStart(2, '0')));
    return frame([talker + 'GSA', 'A', mode, ...slots, pdop, hdop, vdop, ...(system == null ? [] : [system])].join(','));
}

/// GPS orbits as CelesTrak lists them (two-line elements): 24 made-up satellites in six planes, PRN 1 to 24.
export function gpsOrbits(ms) {
    const d = new Date(ms), day = 1 + (ms - Date.UTC(d.getUTCFullYear(), 0, 1)) / 864e5, deg = (v) => v.toFixed(4).padStart(8);
    return Array.from({ length: 24 }, (_, i) => {
        const plane = i % 6, slot = Math.floor(i / 6), n = String(i + 1).padStart(2, '0');
        return `GPS TEST-${n} (PRN ${n})\n`
            + `1 900${n}U 90001A   ${d.getUTCFullYear() % 100}${day.toFixed(8).padStart(12, '0')}  .00000000  00000-0  00000-0 0  9990\n`
            + `2 900${n} ${deg(55)} ${deg(plane * 60)} 0100000 ${deg(0)} ${deg(slot * 90 + plane * 15)} 2.00560000    10\n`;
    }).join('');
}

/// A canvas that keeps what was drawn on it: `calls` holds [name, ...arguments] of each drawing call.
export function fakeCanvas(w = 400, h = 400) {
    const calls = [], state = { font: '10px sans-serif', textAlign: 'start', textBaseline: 'alphabetic' }, saved = [];
    let at = [1, 0, 0, 1, 0, 0];
    const by = ([a, b, c, d, e, f]) => { const [A, B, C, D, E, F] = at; at = [A * a + C * b, B * a + D * b, A * c + C * d, B * c + D * d, A * e + C * f + E, B * e + D * f + F]; };
    const px = () => parseFloat(state.font), wide = (text) => 0.65 * px() * String(text).length;      // a letter of B612 Mono
    /// The box that a text fills, from its corners on the page.
    const box = (text, x, y) => {
        const l = x - wide(text) * ({ center: 0.5, right: 1, end: 1 }[state.textAlign] || 0), t = y - px() * { top: 0, middle: 0.5, bottom: 1, alphabetic: 0.8 }[state.textBaseline];
        const X = [], Y = []; for (const u of [l, l + wide(text)]) for (const v of [t, t + px()]) { X.push(at[0] * u + at[2] * v + at[4]); Y.push(at[1] * u + at[3] * v + at[5]); }
        return { text: String(text), px: px(), font: state.font, l: Math.min(...X), r: Math.max(...X), t: Math.min(...Y), b: Math.max(...Y) };
    };
    const moves = {
        save: () => saved.push([at, { ...state }]), restore: () => { const [m, was] = saved.pop(); at = m; Object.assign(state, was); },
        setTransform: (...m) => { at = m; }, translate: (x, y) => by([1, 0, 0, 1, x, y]), rotate: (a) => by([Math.cos(a), Math.sin(a), -Math.sin(a), Math.cos(a), 0, 0]),
    };
    const ctx = new Proxy(state, {
        set: (t, k, v) => { t[k] = v; return true; },
        get: (t, k) => (k in t ? t[k] : (...a) => {
            const call = [k, ...a];
            Object.defineProperty(call, 'ink', { value: { fill: t.fillStyle, stroke: t.strokeStyle, align: t.textAlign, alpha: t.globalAlpha ?? 1 } });      // as they were at the time
            if (k === 'fillText') Object.defineProperty(call, 'box', { value: box(...a) });
            calls.push(call); moves[k]?.(...a);
            return /Gradient$/.test(k) ? { addColorStop() {} } : k === 'measureText' ? { width: wide(a[0]) } : undefined;
        }),
    });
    return { clientWidth: w, clientHeight: h, width: 0, height: 0, getContext: () => ctx, calls, labels: () => calls.filter(([k]) => k === 'fillText').map((c) => c.box) };
}

export const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));

/// Install `navigator.serial` with one port. `picks` counts how often the browser's port picker opened.
export function fakePort({ usbVendorId = 0x0483, usbProductId = 0x5741, granted = false } = {}) {
    const serial = new EventTarget();
    const enc = new TextEncoder(), dec = new TextDecoder();
    const me = { sent: [], picks: 0, granted, opens: 0, port: null, serial };
    let rx = null, tail = '';
    const port = {
        readable: null, writable: null,
        getInfo: () => ({ usbVendorId, usbProductId }),
        async open() {
            me.opens++;
            this.readable = new ReadableStream({ start(c) { rx = c; } });
            this.writable = new WritableStream({ write(chunk) {
                tail += dec.decode(chunk);
                const lines = tail.split('\r\n');
                tail = lines.pop();
                me.sent.push(...lines);
            } });
        },
        async close() { this.readable = this.writable = null; rx = null; },
    };
    me.port = port;
    serial.requestPort = async () => { me.picks++; me.granted = true; return port; };
    serial.getPorts = async () => (me.granted ? [port] : []);
    const fire = (type) => {
        const ev = new Event(type);
        Object.defineProperty(ev, 'target', { value: port });   // the real event starts at the port
        serial.dispatchEvent(ev);
    };
    me.bytes = (text) => rx && rx.enqueue(enc.encode(text));
    me.line = (text) => me.bytes(text + '\r\n');
    me.unplug = () => { fire('disconnect'); };
    me.plug = () => { fire('connect'); };
    Object.defineProperty(globalThis, 'navigator', { value: { serial }, configurable: true, writable: true });
    return me;
}

/// Install a `WebSocket` that greets like pccd. `sockets` holds every one the app opened.
export function fakeSocket({ device = '/dev/cu.usbmodem1', refuse = false } = {}) {
    const me = { sent: [], sockets: [], refuse, device };
    globalThis.WebSocket = class {
        constructor(url) {
            this.url = url; this.open = false;
            me.sockets.push(this);
            setTimeout(() => {
                if (me.refuse || this.shut) { this.onerror?.({}); this.onclose?.({}); return; }
                this.open = true;
                this.onopen?.({});
                this.onmessage?.({ data: `#PCCD v1 device=${me.device}` });
            });
        }
        get readyState() { return this.open ? 1 : 3; }
        send(text) { me.sent.push(String(text).replace(/\r?\n$/, '')); }
        close() { this.shut = true; if (!this.open) return; this.open = false; setTimeout(() => this.onclose?.({})); }
    };
    const live = () => me.sockets.filter((s) => s.open);
    me.line = (text) => { for (const s of live()) s.onmessage?.({ data: text }); };
    me.drop = () => { for (const s of live()) { s.open = false; s.onclose?.({}); } };
    return me;
}

/// pccd as the app meets it: `fetch` answers its pages and the WebSocket carries the lines.
/// `routes` maps a path (without the query) to a function (url, init) => Response; /health is built in.
/// `lost(path, n)`: does the nth question for that path get no answer?
export function fakeBridge({ running = true, health = {}, routes = {}, lost = () => false, ...rest } = {}) {
    const me = fakeSocket(rest);
    Object.assign(me, { running, health, routes, asked: [], plugged: true });
    globalThis.fetch = async (url, init = {}) => {
        const u = new URL(String(url), 'http://127.0.0.1:4192');
        me.asked.push({ path: u.pathname, query: Object.fromEntries(u.searchParams), init });
        if (!me.running || lost(u.pathname, me.asked.filter((a) => a.path === u.pathname).length)) throw new TypeError('Failed to fetch');
        if (me.routes[u.pathname]) return me.routes[u.pathname](u, init);
        if (u.pathname === '/health') return Response.json({ pccd: 1, version: '0.11.0', device: me.device, serial_open: me.plugged, chrony: true, ...me.health });
        return new Response('not found', { status: 404 });
    };
    return me;
}

/// A session with the fields a connected clock writes, as sim.js makes it.
export async function newSession() {
    const { createSession } = await import('../js/sim.js');
    return createSession();
}

/// A clock of its own: the firmware, compiled from the clock's source. `load` is a config.txt written to its
/// drive, `serial` a line from the USB port, `peek` one of its settings.
export async function firmware() {
    const file = new URL('../emu/clock-fw.mjs', import.meta.url);
    if (!existsSync(file)) throw new Error('emu/clock-fw.mjs is not built: run `node build.mjs` first');
    const M = await (await import(file.href)).default();
    const w = (name, ret = 'void', args = []) => M.cwrap(name, ret, args);
    const put = w('emu_register_file', 'void', ['string', 'number', 'number']), stamp = w('emu_file_mtime', 'void', ['number', 'number']), read = w('emu_read_config');
    let at = 100;
    w('emu_boot_cold', 'void', ['number'])(1798027200);
    const clock = {
        peek: w('emu_cfg_peek', 'number', ['string']), serial: w('emu_config_line', 'void', ['string']), mode: w('emu_mode', 'number'), modeId: w('emu_mode_id', 'number', ['string']),
        load(text) {
            const bytes = new TextEncoder().encode(text), ptr = M._malloc(bytes.length || 1);
            M.HEAPU8.set(bytes, ptr); put('/CONFIG.TXT', ptr, bytes.length); at++; stamp(at, at); read();
        },
        settle: w('emu_config_done'),            // what the main loop does after the last line (the temperature seed)
        /// Is the mode on the display one of those that are switched on?
        modeIsOn() { const m = clock.mode(); return MODE_NAMES.some((n) => clock.modeId(n) === m && clock.peek('MODE:' + n) === 1); },
    };
    clock.load('MODE_ISO8601_STD = on');         // it booted without a file and switched this on: now a file owns it, and the next one can drop it
    return clock;
}

/// The app's emulator (js/emu-driver.js) in Node, with the files that the page would fetch. No satellites.
/// `lost(name)`: does this question for a file get no answer?
export async function nodeEmu(config, lost = () => false) {
    const web = new URL('../', import.meta.url);
    globalThis.document ??= { baseURI: web.href };
    const fetch = globalThis.fetch;
    globalThis.fetch = async (url) => { if (lost(String(url).split('/').pop())) throw new TypeError('Failed to fetch'); const bytes = readFileSync(new URL(url)); return { ok: true, arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length) }; };
    try { return await (await import('../js/emu-driver.js')).createEmuDriver({ config, sats: false }); }
    finally { globalThis.fetch = fetch; }
}
