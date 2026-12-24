// clock-session.js: what one visit of the app changes on the clock, and how it puts that back.
//
// The serial channel cannot be read back, so the app listens before it asks. A kind of message that
// comes by itself is never asked for. For one that does not come, the request is remembered together
// with how the clock was, and leaving sends the way back. TEXT and COUNTDOWN work the same way: they go
// off at the end only when this visit switched them on.
//
// The clock counts its pulses from when it starts. That count says whether it ran on while the connection was
// away, so that the visit goes on too, or has started again with its own settings.
//
// No page and no socket in here: realdev.js feeds it every line and every command.
import { sentenceOK } from './nmea.js?v=5';

const LISTEN_MS = 1500;        // the clock sends each kind once a second
const QUIET_MS = 5000;         // a kind that stopped while others come was switched off; a clock that never speaks, too
const AGAIN_MS = 15000;        // an unanswered request is repeated after this, then after twice as long...
const LONGEST_MS = 300000;     // ...up to this

const isOn = (v) => /^(on|enabled|1)$/i.test(v || '');     // the firmware's truthy()
const STREAMS = ['nmea', 'pps', 'brightness_report'];

export class ClockSession {
    constructor() {
        this._open = null;             // the first call of needs(): the port is open
        this._heard = -Infinity;       // the last line of a stream
        this._since = null;            // the first one, or the first one after a silence
        this._seen = { all: -Infinity, rmc: -Infinity, pps: -Infinity, brit: -Infinity };
        this._fix = false;             // the receiver reports a fix, so there are pulses to report
        this._asked = {};              // stream -> { n, due }
        this._before = {};             // stream -> how the clock was before the first request
        this._mine = new Set();        // requests handed out by needs(), to tell them from the person's own
        this._byHand = new Set();      // streams the person set: neither asked for nor put back
        this._on = new Set();          // 'mode_text', 'mode_countdown' switched on in this visit
        this._changed = new Set();     // 'text', 'countdown_to' changed in this visit
        this._own = null;              // the clock's own settings (clock-settings.js readSettings), when read
        this.pulse = null;             // the newest pulse that the clock counted: { n, at }, at its own second (UTC, ms)
        this.restarted = false;        // the clock started again during this visit
    }

    /// Does this visit go on where the lost one, `was`, ended? It does when the clock is the same one and ran all the
    /// time. A clock that started again since has counted fewer pulses than there were seconds, and another clock
    /// has a count of its own.
    follows(was) {
        if (!this.pulse || !was.pulse || was.restarted) return false;
        const away = (this.pulse.at - was.pulse.at) / 1000 + 2, more = this.pulse.n - was.pulse.n;
        return more > 0 && more <= away && this.pulse.n > away;
    }
    /// ...and then this visit puts back what that one changed.
    goesOnFrom(was) {
        this._before = { ...this._before, ...was._before };
        for (const set of ['_byHand', '_on', '_changed']) this[set] = new Set([...was[set], ...this[set]]);
        this._own ??= was._own;
    }

    /// The clock's own settings are known now.
    startsWith(settings) { this._own = settings || null; }

    /// Every line from the clock.
    line(text, now = Date.now()) {
        const t = String(text);
        if (/^\$(G[A-Z]|PMTXTS,|PMBRIT,)/.test(t)) {
            if (now - this._heard > LISTEN_MS) this._since = now;
            this._heard = now;
        }
        if (t.startsWith('$PMTXTS,')) { this._came('pps', 'pps', now); this._count(t, now); }
        else if (t.startsWith('$PMBRIT,')) this._came('brit', 'brightness_report', now);
        else if (/^\$G[A-Z](GSV|GGA|GSA),/.test(t)) this._came('all', 'nmea', now);
        else {
            const m = /^\$G[A-Z]RMC,[^,]*,([AV])/.exec(t);
            if (m) { this._seen.rmc = now; this._fix = m[1] === 'A'; }
        }
    }
    // A pulse counts at the second that the clock gives it. Its line can be minutes old: pccd keeps the lines for a page
    // that slept, and the browser hands them over when it wakes up.
    _count(t, now) {
        const [, count, second] = t.split(','), n = sentenceOK(t) ? +count : NaN;
        if (!Number.isInteger(n)) return;
        if (this.pulse && n < this.pulse.n) this.restarted = true;
        this.pulse = { n, at: +second > 1e9 ? second * 1000 : now };
    }
    _came(kind, stream, now) { this._seen[kind] = now; delete this._asked[stream]; }

    /// The commands to send now for messages that the app needs and that do not come. Call it about twice
    /// a second, from when the port is open.
    needs(now = Date.now()) {
        const out = [];
        this._open ??= now;
        // Nothing comes at all: the clock restarts, or USB waits. That says nothing about its settings.
        if (this._since !== null && now - this._heard > LISTEN_MS) return out;
        const first = this._since === null ? this._open + QUIET_MS : this._since + LISTEN_MS;
        const fresh = (kind) => now - this._seen[kind] < QUIET_MS;
        const ask = (stream, command, before) => {
            if (this._byHand.has(stream)) return;
            const a = this._asked[stream] || { n: 0, due: first };
            if (now < a.due) return;
            this._asked[stream] = { n: a.n + 1, due: now + Math.min(AGAIN_MS * 2 ** a.n, LONGEST_MS) };
            if (!(stream in this._before)) this._before[stream] = before;
            this._mine.add(command);
            out.push(command);
        };
        if (!fresh('all')) ask('nmea', 'nmea = all', fresh('rmc') ? 'rmc' : 'off');
        // Without a fix there are no pulses to report, so silence says nothing about the setting.
        if (!fresh('pps') && (this._fix || !this._asked.pps)) ask('pps', 'pps = on', '');
        if (!fresh('brit')) ask('brightness_report', 'brightness_report = on', 'off');
        return out;
    }

    /// Every command that went to the clock, from the app or typed by the person.
    sent(command) {
        if (this._mine.delete(command)) return;
        if (/^\s*reboot\s*$/i.test(command)) this.restarted = true;
        const m = /^\s*([^=\s]+)\s*=\s*(.*?)\s*$/.exec(String(command));
        if (!m) return;
        const key = m[1].toLowerCase(), value = m[2];
        if (STREAMS.includes(key)) this._byHand.add(key);
        else if (key === 'mode_text' || key === 'mode_countdown') { if (isOn(value)) this._on.add(key); else this._on.delete(key); }
        else if (key === 'text' || key === 'countdown_to') this._changed.add(key);
    }

    /// The commands that leave the clock as this visit found it.
    undo() {
        const out = [];
        const own = (k) => { const s = this._own && this._own.get(k); return s ? s.value : undefined; };
        for (const [mode, content] of [['mode_text', 'text'], ['mode_countdown', 'countdown_to']]) {
            if (isOn(own(mode))) { if (this._changed.has(content) && own(content)) out.push(`${content} = ${own(content)}`); }
            else if (this._on.has(mode)) out.push(`${mode} = disabled`);
        }
        // `pps` stays on: over pccd, chrony takes the computer's time from it, and it costs one line a second.
        for (const stream of ['nmea', 'brightness_report'])
            if (stream in this._before && !this._byHand.has(stream)) out.push(`${stream} = ${this._before[stream]}`);
        return out;
    }
}
