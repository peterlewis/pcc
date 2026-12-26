// Web Serial wrapper for the Precision Clock Mk IV.
//
// Opens the port at 115200, sends `key = value\r\n` lines without anything that the clock would take as a command
// of its own, and emits 'line' for each whole line received. Everything else hangs off that stream.
//
// Chromium only. `navigator.serial` doesn't exist in Safari/Firefox; callers
// should gate UI on `Clock.isSupported()` before asking the user to connect.

export class Clock extends EventTarget {
    constructor() {
        super();
        this.port = null;
        this.reader = null;
        this.writer = null;
        this.encoder = new TextEncoder();
        this.decoder = new TextDecoder();
        this._buffer = '';
        this._readLoopPromise = null;
        this._closing = false;
    }

    static isSupported() {
        // Truthiness, not `in`: some environments (and permission policies) define the
        // property as undefined, which would pass an `in` check and crash at requestPort.
        return !!navigator.serial;
    }

    get isConnected() {
        return this.port !== null && this.writer !== null;
    }

    /// A human label for the connected port. Web Serial deliberately withholds
    /// the OS device path (e.g. cu.usbmodem…) for privacy — getInfo() exposes
    /// only the USB vendor/product IDs — so this is the most specific honest
    /// identifier we can show. Returns '' when no port is open.
    describe() {
        if (!this.port || typeof this.port.getInfo !== 'function') return '';
        const info = this.port.getInfo() || {};
        const hex = (n) => (Number.isInteger(n) ? n.toString(16).padStart(4, '0') : null);
        const vid = hex(info.usbVendorId), pid = hex(info.usbProductId);
        return vid && pid ? `USB ${vid}:${pid}` : 'USB SERIAL';
    }

    /// A port that the person already allowed and that is plugged in, with the USB IDs of `like`
    /// (SerialPort.getInfo()), or null. Needs no click and never opens the picker.
    static async knownPort(like) {
        if (!Clock.isSupported() || !like || !navigator.serial.getPorts) return null;
        return (await navigator.serial.getPorts()).find((p) => {
            const i = p.getInfo ? p.getInfo() : {};
            return i.usbVendorId === like.usbVendorId && i.usbProductId === like.usbProductId;
        }) || null;
    }

    /// Open `known` (from knownPort), or prompt the user to pick a serial port, at 115200.
    /// Browser requires a user gesture for `requestPort`; without `known`, call this from
    /// a button click handler, not on page load.
    async connect(known = null) {
        if (!Clock.isSupported()) {
            throw new Error('Web Serial is not supported in this browser. Use Chrome, Edge, Arc, Brave, or Opera.');
        }
        if (this.isConnected) return;

        // No vendor/product filter — the Mk IV enumerates as a generic CDC
        // device and the exact IDs vary by board revision. Users pick from
        // the browser's port picker.
        const port = known || await navigator.serial.requestPort({ filters: [] });
        await port.open({
            baudRate: 115200,
            dataBits: 8,
            stopBits: 1,
            parity: 'none',
            flowControl: 'none',
        });

        this.port = port;
        this.writer = port.writable.getWriter();
        this._closing = false;
        // Detect the device vanishing — an unplug, or a `reboot` that re-enumerates USB —
        // which Web Serial signals as a 'disconnect' on navigator.serial for that port. Without
        // this the UI status lingers on "connected" after the link is actually gone.
        this._onSerialDisconnect = (e) => { if (e.target === this.port) this._handleDrop('device disconnected (USB re-enumerated)'); };
        navigator.serial.addEventListener('disconnect', this._onSerialDisconnect);
        this._readLoopPromise = this._readLoop();

        // Nothing is sent here: connecting leaves the clock as it is. realdev.js asks for what it needs.
        this.dispatchEvent(new CustomEvent('status', {
            detail: { connected: true, message: 'Connected' }
        }));
    }

    // Unexpected loss of the device (unplug / reboot re-enumeration). Distinct from
    // disconnect(), which is the courteous user-initiated teardown. Releases locks, closes
    // the port, and reports disconnected exactly once.
    _handleDrop(message) {
        if (this._closing) return;
        this._closing = true;
        if (this._onSerialDisconnect) { try { navigator.serial.removeEventListener('disconnect', this._onSerialDisconnect); } catch { /* ignore */ } this._onSerialDisconnect = null; }
        try { this.reader && this.reader.releaseLock(); } catch { /* ignore */ }
        this.reader = null;
        try { this.writer && this.writer.releaseLock(); } catch { /* ignore */ }
        this.writer = null;
        try { if (this.port) Promise.resolve(this.port.close()).catch(() => { /* a port that is gone cannot be closed */ }); } catch { /* ignore */ }
        this.port = null;
        this.dispatchEvent(new CustomEvent('status', { detail: { connected: false, message } }));
    }

    /// Leave the clock. `last` are the commands to send first (ClockSession.undo): none for a lost clock.
    async disconnect(last = []) {
        if (!this.port) return;
        this._closing = true;
        if (this._onSerialDisconnect) { try { navigator.serial.removeEventListener('disconnect', this._onSerialDisconnect); } catch { /* ignore */ } this._onSerialDisconnect = null; }

        try { for (const c of last) await this.send(c); } catch { /* disconnecting anyway */ }

        try {
            if (this.reader) {
                await this.reader.cancel();
                this.reader.releaseLock();
                this.reader = null;
            }
        } catch { /* ignore */ }

        try {
            if (this.writer) {
                this.writer.releaseLock();
                this.writer = null;
            }
        } catch { /* ignore */ }

        try {
            await this.port.close();
        } catch { /* ignore */ }

        this.port = null;
        this.dispatchEvent(new CustomEvent('status', {
            detail: { connected: false, message: 'Disconnected' }
        }));
    }

    /// Send a `key = value` command. Appends CRLF, strips control
    /// characters to prevent protocol injection (mirrors SerialManager).
    send(command) {
        if (!this.writer) return;
        const sanitised = [...command].filter(ch => {
            const c = ch.charCodeAt(0);
            return c === 0x20 || (c >= 0x21 && c < 0x7F);
        }).join('');
        const done = this._rawSend(sanitised + '\r\n').catch(err => {
            this.dispatchEvent(new CustomEvent('error', { detail: err }));
        });
        this.dispatchEvent(new CustomEvent('tx', { detail: sanitised }));   // the record keeps commands too
        return done;
    }

    async _rawSend(text) {
        if (!this.writer) return;
        await this.writer.write(this.encoder.encode(text));
    }

    async _readLoop() {
        while (this.port && this.port.readable && !this._closing) {
            this.reader = this.port.readable.getReader();
            try {
                while (true) {
                    const { value, done } = await this.reader.read();
                    if (done) break;
                    this._buffer += this.decoder.decode(value, { stream: true });
                    let newlineIdx;
                    while ((newlineIdx = this._buffer.indexOf('\n')) !== -1) {
                        const line = this._buffer.slice(0, newlineIdx + 1);
                        this._buffer = this._buffer.slice(newlineIdx + 1);
                        this.dispatchEvent(new CustomEvent('line', { detail: line }));
                    }
                    // A line of the clock has some 100 characters. More than this without an end is another device
                    // on the port that was picked: it is not kept, or it would fill the memory.
                    if (this._buffer.length > 4096) this._buffer = '';
                }
            } catch (err) {
                this.dispatchEvent(new CustomEvent('error', { detail: err }));
            } finally {
                try { this.reader.releaseLock(); } catch { /* ignore */ }
                this.reader = null;
            }
            if (this._closing) break;
        }
        // The loop only exits on its own when port.readable went null — i.e. the device
        // dropped. (A clean disconnect() sets _closing first, so _handleDrop no-ops.)
        if (!this._closing) this._handleDrop('serial stream ended. Device disconnected.');
    }
}

/// BridgeClock — the same Clock surface over the pccd local bridge daemon (host/pccd).
///
/// pccd owns the physical serial port ONCE and fans it out: chrony gets the SOF-corrected PPS
/// (stratum-1 for the machine), and any number of PCC tabs get the raw NMEA line stream over a
/// localhost WebSocket, with commands flowing back. No port contention, no picker, works in
/// browsers without Web Serial. Protocol: text frames of raw lines both ways; the first frame
/// is "#PCCD v1 device=<path>".
export class BridgeClock extends EventTarget {
    static PORT = 4192;

    /// The daemon's authority (host:port). When the app is SERVED BY pccd itself (http on a local
    /// host, e.g. `pccd -w`), the daemon IS our origin — use `location.host` so the /health fetch and
    /// the WebSocket are SAME-ORIGIN. That dodges the mixed-content wall Safari (and strict Chromium)
    /// raise when the deployed https:// site reaches http://127.0.0.1. Otherwise (the deployed site
    /// probing a local daemon) fall back to the fixed loopback authority.
    static authority() {
        try {
            if (location.protocol === 'http:' && /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname))
                return location.host;
        } catch { /* no location (worker/test) */ }
        return `127.0.0.1:${BridgeClock.PORT}`;
    }

    /// Is the daemon running? Resolves { device } or null. Fast (350 ms cap) so the connect
    /// button can probe it inline without noticeable delay.
    static async detect() {
        try {
            const ctrl = new AbortController();
            const t = setTimeout(() => ctrl.abort(), 350);
            const r = await fetch(`http://${BridgeClock.authority()}/health`, { signal: ctrl.signal });
            clearTimeout(t);
            if (!r.ok) return null;
            const j = await r.json();
            return j && j.pccd ? j : null;
        } catch { return null; }
    }

    static isSupported() { return typeof WebSocket !== 'undefined'; }

    /// Does this /health answer come from a pccd that has a clock? `device` keeps the last port's name when
    /// the clock is unplugged; serial_open says whether it is there.
    static hasClock(health) { return !!(health && health.device && health.serial_open !== false); }

    /// Read a decimated slice of the daemon's flight-recorder archive (GET /history).
    /// params: { series: 'timing'|'phase'|'sky'|'sats'|'pos', from, to (epoch s), points }. Returns an array of
    /// objects keyed by the CSV header: numbers, except text fields (series=sats' satellite list), which stay
    /// strings, and null for a value that is not there. Throws on HTTP/parse failure.
    static async fetchHistory(params = {}) {
        const qs = new URLSearchParams(params).toString();
        const r = await fetch(`http://${BridgeClock.authority()}/history?${qs}`);
        if (!r.ok) throw new Error('history HTTP ' + r.status);
        const lines = (await r.text()).trim().split('\n');
        const keys = (lines.shift() || '').split(',');
        return lines.filter(Boolean).map((ln) => {
            const v = ln.split(','); const o = {};
            keys.forEach((k, i) => { o[k] = !v[i] ? null : Number.isNaN(+v[i]) ? v[i] : +v[i]; });
            // pccd writes 0 and 0 before the first $PMTXTS, and 0 ppm until the clock has calibrated its crystal.
            if (o.ppm === 0) { o.ppm = null; if (o.temp === 0) o.temp = null; }
            return o;
        });
    }

    /// The daemon's full-stream record for [from, to] (epoch s, at most 24 h): the lines as kept,
    /// `<epoch_ms> <line>` and `<epoch_ms> > <command>` (GET /history?series=stream). REVIEW's replay
    /// source. Resolves the text; throws on HTTP failure.
    static async fetchStream(from, to) {
        const r = await fetch(`http://${BridgeClock.authority()}/history?series=stream&from=${from}&to=${to}`, { cache: 'no-store' });
        if (!r.ok) throw new Error('stream HTTP ' + r.status);
        return r.text();
    }
    /// An absolute URL on the daemon (for downloads the browser streams to disk).
    static url(path) { return `http://${BridgeClock.authority()}${path}`; }

    /// Fetch the daemon's in-memory pre-gate raw offset ring (GET /raw). Returns [{t, raw}] (raw in
    /// microseconds) oldest->newest, the shape prefilter.runPrefilter consumes. Throws on HTTP failure.
    static async fetchRaw(n) {
        const q = n ? `?n=${n | 0}` : '';
        const r = await fetch(`http://${BridgeClock.authority()}/raw${q}`);
        if (!r.ok) throw new Error('raw HTTP ' + r.status);
        const lines = (await r.text()).trim().split('\n');
        lines.shift();   // header "t,off_us"
        return lines.filter(Boolean).map((ln) => {
            const v = ln.split(',');
            return { t: +v[0], raw: +v[1] };
        });
    }

    /// The clock's USB drive as the daemon sees it (GET /drive): { mounted: path|null, files: [{name,size,mtime}] }.
    /// pccd (0.8+) finds the mounted CLOCK volume itself, so the app reads config.txt with no picker, in any browser.
    static async driveInfo() {
        const r = await fetch(`http://${BridgeClock.authority()}/drive`, { cache: 'no-store' });
        if (!r.ok) throw new Error('drive HTTP ' + r.status);
        return r.json();
    }
    /// One root-level file off the clock's drive. Resolves { bytes: Uint8Array, mtime: ms|null, version }, or
    /// null when the drive has no such file (404). `version` changes with the text; an older pccd gives none.
    /// Throws on any other failure (daemon too old, drive gone).
    static async driveRead(name) {
        const r = await fetch(`http://${BridgeClock.authority()}/drive?file=${encodeURIComponent(name)}`, { cache: 'no-store' });
        if (r.status === 404) return null;
        if (!r.ok) throw new Error('drive HTTP ' + r.status);
        const mt = +r.headers.get('X-Mtime');
        return { bytes: new Uint8Array(await r.arrayBuffer()), mtime: Number.isFinite(mt) && mt > 0 ? mt * 1000 : null, version: r.headers.get('X-Version') };
    }
    /// Rewrite config.txt on the clock's drive through the daemon, which gates the write on this page's Origin
    /// (the same allow-list as the WebSocket). A text/plain body keeps the request CORS-simple: no preflight.
    /// `was` is the version that was read: the file is stored only while it is still that one, else this
    /// rejects with `.changed`. `body` is its text or its bytes. Resolves { ok, bytes, version }.
    static async driveWrite(name, body, was = null) {
        const r = await fetch(`http://${BridgeClock.authority()}/drive?file=${encodeURIComponent(name)}${was ? '&was=' + encodeURIComponent(was) : ''}`,
            { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=UTF-8' }, body });
        if (r.status === 409) throw Object.assign(new Error('config.txt changed on the drive since it was read'), { changed: true });
        if (!r.ok) throw new Error('drive write HTTP ' + r.status + ': ' + (await r.text()).trim());
        return r.json();
    }

    /// Trigger a pccd self-update over a throwaway socket, independent of any clock connection.
    /// Sends the `pccd:update` control frame, streams the daemon's `pccd:update <msg>` progress
    /// lines to onLine(), and settles: { ok:true } when the socket drops (daemon re-exec'd onto the
    /// new build) or reports already-current, { ok:false, msg } on a reported error / unreachable.
    static selfUpdate(onLine) {
        return new Promise((resolve) => {
            let ws, sent = false, done = false, sawDone = false, wd;
            const finish = (ok, msg) => {
                if (done) return; done = true;
                clearTimeout(openTimer); clearTimeout(wd);
                try { ws && ws.close(); } catch { /* ignore */ }
                resolve({ ok, msg });
            };
            // Per-phase watchdog: re-armed on every progress line, so download/verify/install each get a
            // fresh 3-min window. A wedged daemon then settles the promise instead of hanging the panel.
            const arm = () => { clearTimeout(wd); wd = setTimeout(() => finish(false, 'timed out. Check pccd logs.'), 180000); };
            try { ws = new WebSocket(`ws://${BridgeClock.authority()}`); } catch { resolve({ ok: false, msg: 'bridge not reachable' }); return; }
            const fire = () => { if (!sent) { sent = true; try { ws.send('pccd:update'); arm(); } catch { finish(false, 'send failed'); } } };
            const openTimer = setTimeout(fire, 500);                 // fallback if the daemon sends no hello
            ws.onopen = () => {};
            ws.onmessage = (e) => {
                const t = String(e.data);
                if (t.startsWith('#PCCD')) { fire(); return; }       // hello — now send the command
                if (!t.startsWith('pccd:update')) return;
                const m = t.slice(11).replace(/^\s+/, '');           // strip "pccd:update "
                arm(); onLine(m);
                if (m.startsWith('error')) finish(false, m);
                else if (m.startsWith('already-current')) finish(true, 'already up to date');
                else if (m.startsWith('done')) sawDone = true;       // relaunch imminent; onclose confirms it
            };
            ws.onerror = () => finish(false, 'bridge not reachable');
            // A close is success ONLY if we saw the daemon's "done" frame (it execs right after). A close
            // WITHOUT it — the daemon crashed / was killed mid-download — must NOT report success, or the
            // panel would claim an update that didn't happen (launchd relaunches the SAME old binary).
            ws.onclose = () => finish(sawDone, sawDone ? 'relaunched' : 'connection lost before the update completed');
        });
    }

    /// Ask the running pccd to pull the latest web app from Pages, verify it (shasum -c), and swap it into
    /// the overlay dir it serves — WITHOUT relaunching (unlike selfUpdate, so timekeeping never pauses). Sends
    /// `pccd:web-refresh`, streams `pccd:web-refresh <msg>` to onLine(), and settles on the terminal frame:
    /// { ok:true, msg:'done' } after the swap, { ok:true, msg:'already current' }, or { ok:false, msg } on error.
    static refreshApp(onLine) {
        return new Promise((resolve) => {
            let ws, sent = false, done = false, wd;
            const finish = (ok, msg) => {
                if (done) return; done = true;
                clearTimeout(openTimer); clearTimeout(wd);
                try { ws && ws.close(); } catch { /* ignore */ }
                resolve({ ok, msg });
            };
            const arm = () => { clearTimeout(wd); wd = setTimeout(() => finish(false, 'timed out. Check pccd logs.'), 180000); };
            try { ws = new WebSocket(`ws://${BridgeClock.authority()}`); } catch { resolve({ ok: false, msg: 'bridge not reachable' }); return; }
            const fire = () => { if (!sent) { sent = true; try { ws.send('pccd:web-refresh'); arm(); } catch { finish(false, 'send failed'); } } };
            const openTimer = setTimeout(fire, 500);                 // fallback if the daemon sends no hello
            ws.onopen = () => {};
            ws.onmessage = (e) => {
                const t = String(e.data);
                if (t.startsWith('#PCCD')) { fire(); return; }       // hello — now send the command
                if (!t.startsWith('pccd:web-refresh')) return;
                const m = t.slice(16).replace(/^\s+/, '');           // strip "pccd:web-refresh "
                arm(); onLine(m);
                if (m.startsWith('error')) finish(false, m);
                else if (m.startsWith('already-current')) finish(true, 'already current');
                else if (m.startsWith('done')) finish(true, 'done');   // no relaunch: the daemon stays up
            };
            ws.onerror = () => finish(false, 'bridge not reachable');
            ws.onclose = () => finish(false, 'connection closed before the refresh completed');   // no-op if already settled
        });
    }

    constructor() { super(); this.ws = null; this.device = ''; this._closing = false; }

    describe() { return 'PCC BRIDGE · ' + (this.device || BridgeClock.authority()); }

    async connect() {
        await new Promise((resolve, reject) => {
            const ws = new WebSocket(`ws://${BridgeClock.authority()}`);
            // Resolve on the daemon's hello frame (immediate after upgrade) rather than onopen,
            // so describe() already knows the device path when the caller stamps the port label.
            // The timeout is a safety net for a daemon too old to send a hello.
            let settled = false;
            const settle = () => { if (!settled) { settled = true; this.ws = ws; resolve(); } };
            ws.onopen = () => setTimeout(settle, 400);
            ws.onerror = () => { if (!settled) { settled = true; reject(new Error('pccd bridge not reachable at ' + BridgeClock.authority())); } };
            ws.onmessage = (e) => {
                const text = String(e.data);
                if (text.startsWith('#PCCD')) {
                    const m = text.match(/device=(\S+)/);
                    if (m) this.device = m[1];
                    settle();
                }
                // serial lines carry their trailing newline (Clock._readLoop slices inclusive) — match it
                this.dispatchEvent(new CustomEvent('line', { detail: text + '\n' }));
            };
            ws.onclose = () => {
                // Closed before the greeting, or before the wait for one was over: that is no connection. Without
                // this the wait ended with the closed socket taken as the clock.
                if (!settled) { settled = true; reject(new Error('pccd at ' + BridgeClock.authority() + ' closed the connection at once')); return; }
                const wasOpen = this.ws === ws;
                this.ws = null;
                if (wasOpen && !this._closing)
                    this.dispatchEvent(new CustomEvent('status', { detail: { connected: false, message: 'bridge connection lost' } }));
            };
        });
        this.dispatchEvent(new CustomEvent('status', { detail: { connected: true, message: 'Connected via bridge' } }));
    }

    /// Leave the clock (pccd keeps the port). `last` as in Clock.disconnect.
    async disconnect(last = []) {
        this._closing = true;
        for (const c of last) this.send(c);
        try { if (this.ws) this.ws.close(); } catch { /* ignore */ }
        this.ws = null;
        this.dispatchEvent(new CustomEvent('status', { detail: { connected: false, message: 'Disconnected' } }));
    }

    send(command) {
        if (!this.ws || this.ws.readyState !== 1) return;
        const sanitised = [...command].filter(ch => {
            const c = ch.charCodeAt(0);
            return c === 0x20 || (c >= 0x21 && c < 0x7F);
        }).join('');
        try { this.ws.send(sanitised); } catch (err) {
            this.dispatchEvent(new CustomEvent('error', { detail: err }));
            return;
        }
        this.dispatchEvent(new CustomEvent('tx', { detail: sanitised }));
    }
}
