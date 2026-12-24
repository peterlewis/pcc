// settings-editor.js: the text of config.txt in the app, and what sending it or saving it would change.
//
// Three things are kept apart: what the clock runs (its file, the choices of its own menu that stand, and
// what this app has sent), what the file on its drive holds, and the text in the editor. SEND is the
// difference to the first, SAVE the difference to the second. No page and no clock in here.
import { changes, commandsFor, effective, isSetting, meaning, readSettings, running, setLines, showable, withEnds } from './clock-settings.js?v=3';

// Shown for a moment, or asked for by the app itself: these come and go without being the clock's settings.
const PASSING = /^(text|countdown_to|mode_(text|countdown|standby|satview|displaytest|vbat|ttff|firmware_crc|debug_\w+)|nmea|pps|brightness_report)$/;
const lower = (s) => s.toLowerCase();

export class SettingsEditor {
    constructor(text = '') { this.load(text, 'app'); }

    /// Start from a text. `from` is 'clock' (its config.txt; `menuLines` are the choices of its menu that
    /// stand), 'app' (what the emulator runs) or 'unread' (a clock whose settings are not known: the text is
    /// only a form to fill in). With `keep` this is the same visit going on: what was sent still runs, and
    /// settings that were edited since `base` go onto the new text. A text with other edits (a comment) stays whole.
    load(text, from = 'clock', menuLines = [], keep = false, base = this._file ?? this._start) {
        const before = this._file, edited = keep && this.text !== base;
        const lines = edited ? changes(base, this.text).map((e) => [e.key, e.to]) : [];
        const whole = edited && before != null && setLines(base, lines) !== this.text;
        if (!keep) this._sent = new Map();
        this.from = from;
        this._menu = menuLines;
        this._start = String(text);
        this._file = from === 'clock' ? this._start : null;
        this._runs = from === 'unread' ? null : readSettings(running(this._start, menuLines));
        let start = this._start;
        if (this._runs) for (const [k, s] of this._sent) {
            // The clock has read a changed file, and that names the key: it is the file's again.
            if (before != null && this._start !== before && this._runs.has(k)) { this._sent.delete(k); continue; }
            put(this._runs, s.key, s.value);
            if (before == null) start = lay(start, s.key, s.value);
        }
        if (!whole) this.text = setLines(start, lines);
    }

    /// SAVE stored `text`, and the clock reads it at once. `menuLines`: the choices of its menu that stand then. What was
    /// edited since then stays an edit.
    saved(text, menuLines = []) { this.load(text, 'clock', menuLines, true, text); }

    /// The text as edited. A text box has \n alone, so each line gets its own line end back.
    edit(text) {
        const base = this._file ?? this._start, plain = (t) => String(t).replace(/\r\n/g, '\n');
        this.text = plain(text) === plain(base) ? base : withEnds(text, this.text);
    }
    /// The text as the clock gets it (clock-settings.js showable). A file that nobody edited stays as it is.
    get wanted() { return this.edited ? showable(this.text) : this.text; }
    /// The connection went, and with it what is known about the clock: a restart may have undone what was sent.
    unread() { this.from = 'unread'; this._runs = null; this._sent.clear(); if (this._file != null) this._start = this._file; }
    /// Back to the file, or to the text that the emulator runs.
    revert() { this.text = this._file ?? this._start; }
    /// The text differs from the file (or from where it started), be it by a comment.
    get edited() { return this.text !== (this._file ?? this._start); }

    /// The settings that run: lower-case key -> { key, value }, or null when they are not known.
    get runs() { return this._runs; }
    /// What the clock is known to run for a key: the value, null when no line sets it, undefined when nobody knows.
    known(key) {
        const own = (this._runs || this._sent).get(lower(key));
        return own ? own.value : this._runs ? null : undefined;
    }
    /// The settings that run (as far as they are known), as plain lines.
    get runningText() { return [...(this._runs || readSettings(running(this._start, this._menu))).values()].map((s) => `${s.key} = ${s.value}`).join('\n'); }

    /// What SEND changes on the clock: [{ key, from, to, fileOnly }]. null is "not set". `from` is undefined
    /// when the clock's settings are not known. fileOnly: a serial line cannot make this change.
    rows() {
        const edits = changes(this._start, this.wanted);
        let list = edits.map((e) => ({ key: e.key, from: undefined, to: e.to }));
        if (this._runs) {
            const want = new Map(this._runs);
            for (const e of edits) put(want, e.key, e.to);
            list = changes(this._runs, want);
        }
        return list.map((r) => ({ ...r, fileOnly: commandsFor([r]).needFile.length > 0 }));
    }
    /// What SAVE changes in config.txt: [{ key, from, to }], empty without a file.
    fileRows() { return this._file == null ? [] : changes(this._file, this.wanted); }

    /// Both together, for the page: [{ key, from, to, on }]. `on` says where the change goes: 'both', 'send'
    /// (the file has it already), 'save' (the clock has it already) or 'file' (serial cannot make it).
    list() {
        const out = new Map(this.fileRows().map((r) => [r.key, { ...r, on: 'save' }]));
        for (const { fileOnly, ...r } of this.rows()) out.set(r.key, { ...r, on: fileOnly ? 'file' : this._file == null || out.has(r.key) ? 'both' : 'send' });
        return [...out.values()];
    }

    /// SEND: the serial lines, and the keys that only config.txt can change. From now on the clock runs the first, and
    /// the others are still an edit. (The emulator starts anew with the text, so it takes them all.)
    apply() {
        const rows = this.rows(), out = commandsFor(rows), was = readSettings(this._start);
        this.text = this.wanted;
        if (this.from === 'app') { this.load(this.text, 'app'); return out; }
        for (const r of rows) if (!r.fileOnly) this._note(r.key, r.to);
        this._start = setLines(this.text, rows.filter((r) => r.fileOnly).map((r) => [r.key, was.get(lower(r.key))?.value ?? null]));
        return out;
    }

    /// Another control, or a typed command, sent this line. The clock runs it, and the text follows, so SAVE
    /// can keep it. With `away` there was no clock to send it to, and it is an edit. Returns true when the text changed.
    sent(line, away = false) {
        const m = /^\s*([^=\s]+)\s*=\s*(.*?)\s*$/.exec(String(line));
        if (!m || !isSetting(m[1]) || PASSING.test(lower(m[1]))) return false;
        const [, key, value] = m, before = this.text;
        this.text = lay(this.text, key, value);
        if (!away) {
            this._note(key, value);
            this._start = lay(this._start, key, value);
        }
        return this.text !== before;
    }
    _note(key, value) {
        this._sent.set(lower(key), { key, value });
        if (this._runs) put(this._runs, key, value);
    }
}

/// A value for the page. undefined: not known. null: no line sets the key.
export function valueText(key, value) {
    if (value === undefined) return '?';
    if (/^(brightness|zone_override)$/i.test(key) && meaning(key, value) == null) return 'AUTO';
    return value == null ? 'DEFAULT' : value === '' ? '(EMPTY)' : value;
}

// The text with this value in force: as it is, when it says the same already. Automatic is no line.
function lay(text, key, value) {
    return Object.is(effective(readSettings(text), key), meaning(key, value)) ? text : setLines(text, [[key, value === '' || meaning(key, value) === null ? null : value]]);
}

function put(settings, key, value) {
    if (value == null) settings.delete(lower(key));
    else settings.set(lower(key), { key, value });
}
