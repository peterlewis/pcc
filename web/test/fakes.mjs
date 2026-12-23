// Stand-ins for the two ways to a clock: a Web Serial port and pccd's WebSocket. Each keeps the commands
// the app sent and lets a test play the clock's side. Nothing here opens a port or a socket.

/// `body` as the firmware sends it: `$body*HH`, with the real checksum.
export function frame(body) {
    let c = 0;
    for (const ch of body) c ^= ch.charCodeAt(0);
    return `$${body}*${c.toString(16).toUpperCase().padStart(2, '0')}`;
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
                if (me.refuse) { this.onerror?.({}); this.onclose?.({}); return; }
                this.open = true;
                this.onopen?.({});
                this.onmessage?.({ data: `#PCCD v1 device=${me.device}` });
            });
        }
        send(text) { me.sent.push(String(text).replace(/\r?\n$/, '')); }
        close() { if (!this.open) return; this.open = false; setTimeout(() => this.onclose?.({})); }
    };
    const live = () => me.sockets.filter((s) => s.open);
    me.line = (text) => { for (const s of live()) s.onmessage?.({ data: text }); };
    me.drop = () => { for (const s of live()) { s.open = false; s.onclose?.({}); } };
    return me;
}

/// A session with the fields a connected clock writes, as sim.js makes it.
export async function newSession() {
    const { createSession } = await import('../js/sim.js?v=101');
    return createSession();
}
