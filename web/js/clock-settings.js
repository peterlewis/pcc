// clock-settings.js: what the clock runs on, and what differs between two config.txt texts.
//
// The clock's settings come from config.txt, from the choices made on its own menu (settings-bin.js) and
// from lines sent over serial. This reads a text as the firmware does (mk4-time, main_parts/config.h),
// compares two texts by what they mean to the clock, and gives the serial lines that take it from one to
// the other. Nothing here talks to the clock.

const MODES = ['MODE_ISO8601_STD', 'MODE_ISO_ORDINAL', 'MODE_ISO_WEEK', 'MODE_UNIX', 'MODE_JULIAN_DATE', 'MODE_MODIFIED_JD',
    'MODE_SHOW_OFFSET', 'MODE_SHOW_TZ_NAME', 'MODE_WEEKDAY', 'MODE_WEEKDA_DD', 'MODE_WDY_MM_DD', 'MODE_STANDBY', 'MODE_COUNTDOWN',
    'MODE_SATVIEW', 'MODE_DEBUG_BRIGHTNESS', 'MODE_DEBUG_RTC', 'MODE_TEXT', 'MODE_VBAT', 'MODE_DISPLAYTEST', 'MODE_TTFF',
    'MODE_FIRMWARE_CRC', 'MODE_SUN', 'MODE_SUN_AZEL', 'MODE_MOON', 'MODE_GRID', 'MODE_LATLON', 'MODE_TEMPCOMP', 'MODE_LST',
    'MODE_SOLAR', 'MODE_ADEV', 'MODE_STAR', 'MODE_ZONE2', 'MODE_DARK'];
const SWITCHES = ['pps', 'tc_learn', 'tc_apply', 'tc_rtc', 'tc_persist', 'freq_hold', 'significance_fade', 'tc_seed', 'loop_diag',
    'brightness_report', 'watchdog', 'config_write', 'zone_gate', 'ms_align'];
const off = (keys) => Object.fromEntries(keys.map((k) => [k, 'off']));

/// Every key a config.txt can set, with the value the clock has when no file sets it: the firmware's
/// cfg_defaults, and what it resets on each load. null: no serial line brings the key back to that.
export const POWER_ON = Object.freeze({
    text: '', zone_override: 'auto', zone2: '', countdown_to: '1970-01-01T00:00:01Z',
    ...off(MODES), ...off(SWITCHES), page_ms: '0', fake_longitude: '', fake_latitude: '', nmea: 'on', cuckoo: 'off',
    seg_balance: 'off', colon_balance: 'off', colon_full_at: '2048', colon_floor: '20',
    tc_t0: '40', tc_engage_s: '2', tc_max_ppm: '100', tc_hse_b: 'nan', tc_hse_c: 'nan', tc_lse_a: 'nan', tc_lse_b: 'nan', tc_lse_c: 'nan',
    tc_seed_lo: '0', tc_seed_hi: '0', star_max_mag: '6',
    BS1: '0,0', BS2: '131,365', BS3: '1076,1422', BS4: '2774,2665', BS5: '3849,4095',
    brightness: '', colon_mode: 'slowfade', colon_alt_mode: 'alt_sawtooth',
    Tolerance_time_1ms: '1000', Tolerance_time_10ms: '10000', Tolerance_time_100ms: '100000', MATRIX_FREQUENCY: null,
});
const OWN = new Map(Object.entries(POWER_ON).map(([key, value]) => [key.toLowerCase(), { key, value }]));
/// Is this a key that a config.txt can set?
export const isSetting = (key) => OWN.has(key.toLowerCase());
const isSwitch = new Set([...MODES, ...SWITCHES].map((k) => k.toLowerCase()));

// Commands for the serial port. In a file they do nothing, so they are no settings.
const SERIAL_ONLY = new Set(['cuckoo_preview', 'tc_forget', 'tc_dump', 'adev_dump', 'hdev_dump', 'star_dump', 'wdt_dump', 'menu_dump',
    'menu_export', 'factory_reset', 'tc_reset']);
// Read at power-on only: a serial line changes the number and nothing else.
const AT_POWER_ON = new Set(['star_max_mag']);
const SERIAL_MAX = 30;                    // the firmware cuts a value from the serial port here, and one from a file at 31
const COLONS = ['slowfade', 'heartbeat', 'sawtooth', 'alt_sawtooth', 'toggle', 'solid'];

const int = (v) => parseInt(v, 10) || 0;  // atoi

/// A `brightness` value as a fraction of full, or null for automatic (the light sensor), which is also what a word is.
/// `0.5` is a fraction; without a point it is a raw step of 4095, so `1` is almost dark.
export function brightnessOf(value) {
    const v = String(value ?? ''), b = parseFloat(v);
    if (!(b >= 0 && b <= 4095)) return null;
    return b <= 1 && v.includes('.') ? b : b / 4095;
}
// Has the calendar such a moment? The clock passes over a date that is none.
const inCalendar = (y, mo, d, h, mi, s) => y >= 1970 && y <= 9999 && mo >= 1 && mo <= 12 && d >= 1 && d <= 31 && h <= 24 && mi <= 59 && s <= 60;
// One number of the fixed position, or null: past the pole or the date line, or no number.
const degrees = (v, max) => { const d = parseFloat(v); return Math.abs(d) <= max ? d : null; };
// One end of a brightness curve point, in the same notation, as a step.
const step = (v) => { const b = brightnessOf(v); return b == null ? null : Math.round(b * 4095); };

/// What the firmware makes of a value. Two values that mean the same to the clock give the same answer;
/// undefined is a line that it passes over.
export function meaning(key, value) {
    const k = key.toLowerCase(), v = String(value ?? '');
    const on = /^(on|enabled|1)$/i.test(v);
    if (isSwitch.has(k)) return on;
    if (/^bs[1-5]$/.test(k)) {
        const [a, b] = v.split(/,(.*)/), x = step(a), y = step(b);
        return x == null || y == null ? undefined : x + ',' + y;
    }
    switch (k) {
        case 'zone_override': return v.includes('/') ? v : v ? null : undefined;  // a name that is no zone (auto): the one of its position
        case 'brightness': return brightnessOf(v);
        case 'nmea': return /^(off|disabled|0|none)$/i.test(v) ? 'off' : /^rmc$/i.test(v) ? 'rmc' : 'all';
        case 'cuckoo': return /^trust$/i.test(v) ? 'trust' : 'off';
        case 'colon_mode': case 'colon_alt_mode': return COLONS.includes(v.toLowerCase()) ? v.toLowerCase() : 'slowfade';
        case 'seg_balance': case 'colon_balance': return on ? 1 : Math.max(0, int(v));
        case 'page_ms': return Math.min(65535, Math.max(0, int(v))) || 5500;      // 0 is the built-in time
        case 'countdown_to': {
            const m = /^(\d+)-(\d+)-(\d+)(?:T(\d+)(?::(\d+)(?::(\d+))?)?)?/.exec(v);
            const [y, mo, d, h, mi, s] = m ? m.slice(1).map((x) => +(x || 0)) : [];
            return m && inCalendar(y, mo, d, h, mi, s) ? Date.UTC(y, mo - 1, d, h, mi, s) : undefined;
        }
        case 'text': case 'zone2': return v;
        case 'fake_latitude': return degrees(v, 90);
        case 'fake_longitude': return degrees(v, 180);
        default: break;
    }
    if (/^tolerance_time_/.test(k)) return int(v) > 0 ? int(v) : Infinity;        // 0 is never
    if (!OWN.has(k)) return v;                                                    // a key of another firmware
    const n = parseFloat(v);
    return Number.isNaN(n) ? (/^tc_[hl]se_/.test(k) ? 'nan' : 0) : n;
}

/// The settings a config.txt makes: lower-case key -> { key, value }, read as the firmware reads the file.
/// Spaces count for nothing, `#` and `;` start a comment only as the first character, keys match in any
/// case, and the last line for a key counts. With no mode on but the dark one, the clock switches
/// ISO 8601 on, so that is in the answer too.
export function readSettings(text) {
    const out = new Map();
    for (const raw of String(text ?? '').split(/\r?\n/)) {
        const line = raw.replace(/ /g, ''), eq = line.indexOf('=');
        if (eq < 1 || line[0] === '#' || line[0] === ';') continue;
        const key = line.slice(0, eq), value = line.slice(eq + 1, eq + 32), k = key.toLowerCase();
        if (SERIAL_ONLY.has(k) || meaning(k, value) === undefined) continue;
        if (/^bs\d$/.test(k) && !key.startsWith('BS')) continue;                  // these it knows in capitals only
        // A zone is looked up after the file is read, and the first name waits for that: a second is passed over.
        if (out.has(k) && /^[a-z]/i.test(value) && (k === 'zone_override' || (k === 'zone2' && /^[a-z]/i.test(out.get(k).value) && !/^utc$/i.test(value)))) continue;
        out.set(k, { key, value });
    }
    if (![...out].some(([k, s]) => k.startsWith('mode_') && k !== 'mode_standby' && meaning(k, s.value))) out.set('mode_iso8601_std', { key: 'MODE_ISO8601_STD', value: 'on' });
    return out;
}

/// A text for the display in the letters that it has. The date board takes every byte from 0x80 up as a command (one of
/// them starts its bootloader), so nothing but plain ASCII may reach it: accents go, quotes and dashes become plain.
export function plainText(text) {
    return String(text ?? '').normalize('NFKD').replace(/[\u2018\u2019\u2032]/g, "'").replace(/[\u201c\u201d\u2033]/g, '"')
        .replace(/[\u2010-\u2015\u2212]/g, '-').replace(/[^\x20-\x7e]/g, '');
}
/// A config.txt whose `text` line has such letters only: the clock hands the line to its date board as it stands.
export const showable = (text) => String(text ?? '').split('\n')
    .map((l) => l.replace(/^( *t *e *x *t *=)([^]*?)(\r?)$/i, (all, head, value, end) => head + plainText(value) + end)).join('\n');

// Older editors save one byte for each letter. What each of the 256 bytes stands for, and the way back.
const LETTERS = new TextDecoder('windows-1252').decode(Uint8Array.from({ length: 256 }, (_, i) => i)), BYTES = new Map([...LETTERS].map((c, i) => [c, i]));
/// The text of a file from its bytes, and the bytes again, so that what nobody edits goes back as it came. `bytewise`:
/// it is no UTF-8, but has one byte for each letter. (A letter that has no such byte makes the file UTF-8.)
export function fromBytes(bytes) {
    try { return { text: new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes), bytewise: false }; }
    catch { return { text: Array.from(bytes, (b) => LETTERS[b]).join(''), bytewise: true }; }
}
export function toBytes(text, bytewise = false) {
    return bytewise && [...text].every((c) => BYTES.has(c)) ? Uint8Array.from(text, (c) => BYTES.get(c)) : new TextEncoder().encode(text);
}

/// `now` is `was` after an edit in a text box, which has \n alone. Every line gets its own line end back, and a new one
/// the end that the file has.
export function withEnds(now, was) {
    const old = String(was).split('\n'), out = String(now).replace(/\r\n/g, '\n').split('\n'), usual = was.includes('\r\n') ? '\r' : '', last = old.length - 1;
    const bare = (l) => l.replace(/\r$/, ''), least = Math.min(out.length, old.length);
    let head = 0, tail = 0;
    while (head < least && out[head] === bare(old[head])) head++;
    while (tail < least - head && out[out.length - 1 - tail] === bare(old[last - tail])) tail++;
    return out.map((l, i) => {
        const o = i >= out.length - tail ? i - out.length + old.length : i < old.length - tail ? i : -1, own = o >= 0 && old[o].endsWith('\r') ? '\r' : '';
        return l + (i === out.length - 1 ? (o === last ? own : '') : o >= 0 && o < last ? own : usual);
    }).join('\n');
}

const asSettings = (x) => (x instanceof Map ? x : readSettings(x));
/// What a key means in these settings: its line, else the power-on value.
export function effective(settings, key) {
    const k = key.toLowerCase(), own = OWN.get(k), s = settings.get(k);
    return s ? meaning(k, s.value) : own && own.value != null ? meaning(k, own.value) : undefined;
}

/// What changes on a clock that runs `from` when it gets `to` (texts or settings): [{ key, from, to }].
/// A value is null where no line sets the key.
export function changes(from, to) {
    const a = asSettings(from), b = asSettings(to), out = [];
    for (const k of new Set([...b.keys(), ...a.keys()])) {
        if (Object.is(effective(a, k), effective(b, k))) continue;
        out.push({ key: (OWN.get(k) || b.get(k) || a.get(k)).key, from: a.has(k) ? a.get(k).value : null, to: b.has(k) ? b.get(k).value : null });
    }
    return out;
}

/// The serial lines that make those changes, in order, and the keys that only config.txt and a restart can
/// change. Modes come last: first the ones that go on, so there is never a moment without a mode (the
/// clock would switch ISO 8601 on), then the ones that go off.
export function commandsFor(list) {
    const settings = [], on = [], gone = [], needFile = [];
    for (const c of list) {
        const k = c.key.toLowerCase(), own = OWN.get(k), v = k === 'text' ? plainText(c.to) : c.to ?? (own ? own.value : null);
        if (v == null || v.length > SERIAL_MAX || AT_POWER_ON.has(k)) { needFile.push(c.key); continue; }
        const line = (own ? own.key : c.key) + ' = ' + v;
        if (!k.startsWith('mode_')) settings.push(line);
        else if (meaning(k, v) === false) gone.push(line);
        else if (k === 'mode_standby') on.unshift(line);                          // the display goes dark on this one: not the last
        else on.push(line);
    }
    settings.sort((x, y) => /^tc_seed /i.test(x) - /^tc_seed /i.test(y));         // it applies the numbers that came before it
    return { send: [...settings, ...on, ...gone], needFile };
}

/// `text` with these keys set: on the lines that set them, else on a switched-off line of the template
/// (`#brightness = 0.5`, one value and no more: words after it are a comment), else on a line of its own at the end.
/// null switches the key's lines off. The other lines stay as they are, with their line ends.
export function setLines(text, pairs) {
    const src = String(text ?? ''), cr = src.includes('\r\n') ? '\r' : '', lines = src.split('\n'), added = [];
    for (const [key, value] of pairs) {
        const k = key.toLowerCase(), sets = [], offs = [];
        lines.forEach((l, i) => {
            const m = /^ *([#;]?)\s*([A-Za-z0-9_]+)\s*=\s*(.*)/.exec(l);
            if (!m || m[2].toLowerCase() !== k) return;
            if (!m[1]) sets.push(i);
            else if (/^[^\s,]*(\s*,\s*[^\s,]+)?\s*$/.test(m[3])) offs.push(i);
        });
        if (value == null) for (const i of sets) lines[i] = '#' + lines[i];
        else if (sets.length || offs.length) for (const i of sets.length ? sets : offs.slice(0, 1)) lines[i] = lines[i].replace(/^ *[#;]?\s*([A-Za-z0-9_]+\s*= ?)[^\r]*/, (all, head) => head + value);
        else added.push(key + ' = ' + value + cr);
    }
    if (added.length) {
        const n = lines.length;
        while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
        if (lines.length === n) lines[n - 1] += cr;                               // it was the last line, without an end
        lines.push(...(lines.length ? [cr] : []), ...added, '');
    }
    return lines.join('\n');
}

/// Two edits of one text, put together: `mine` and `theirs` are both `was` after an edit. A line that one of them added is
/// in the answer, and a line that one of them took out is gone. A setting's line is the same line whatever its value, and
/// a setting that `mine` changed counts, for every other one `theirs` does. The line ends are those of `theirs`.
export function merge(was, mine, theirs) {
    const lines = (t) => t.split('\n').map((raw) => {
        const text = raw.replace(/\r$/, ''), m = /^ *(\w+) *=/.exec(text);
        return { raw, text, key: !!m, id: m ? '=' + m[1].toLowerCase() : text };
    });
    const W = lines(was), M = lines(mine), T = lines(theirs), m = beside(W, M), t = beside(W, T), out = [];
    const ids = (list) => new Set(list.filter(Boolean).map((l) => l.id)), id = (key) => '=' + key.toLowerCase();
    const edits = changes(was, mine), here = new Set(edits.map((c) => id(c.key))), own = ids(M), all = ids([...M, ...T]);
    const old = ids(W), stays = ids(t.kept), fresh = ids(t.added.flat());
    for (let i = 0; i <= W.length; i++) {
        out.push(...t.added[i].filter((l) => !here.has(l.id)));
        // What both added stands once. A setting that only moved here goes the way that it went there.
        out.push(...m.added[i].filter((l) => !l.text || here.has(l.id) || (l.key && old.has(l.id) ? stays.has(l.id) : !fresh.has(l.id))));
        const a = m.kept[i], b = t.kept[i];
        if (a && b) out.push(a.text === W[i].text || b.text !== W[i].text ? b : a);
        else if (a && here.has(a.id)) out.push(a);
    }
    const end = (T.length > 1 ? theirs : mine).includes('\r\n') ? '\r' : '', last = T[T.length - 1];
    const text = out.map((l, i) => (i === out.length - 1 ? l.text : T.includes(l) && l !== last ? l.raw : l.text + end)).join('\n');
    // ISO 8601 can be on without a line, when no other mode is: nobody wrote that, so it becomes no line here.
    const want = new Map(readSettings(theirs));
    for (const { key, to } of edits) if (to != null && own.has(id(key))) want.set(key.toLowerCase(), { key, value: to }); else want.delete(key.toLowerCase());
    return setLines(text, changes(text, want).filter((c) => c.to == null || all.has(id(c.key))).map((c) => [c.key, c.to]));
}
// The lines of `now` beside those of `was`, by the longest run that both have: `kept[i]` is old line i as it is now (none:
// it was taken out), `added[i]` are the new lines before it.
function beside(was, now) {
    const n = was.length, m = now.length, run = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1)), kept = [], added = Array.from({ length: n + 1 }, () => []);
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) run[i][j] = was[i].id === now[j].id ? run[i + 1][j + 1] + 1 : Math.max(run[i + 1][j], run[i][j + 1]);
    for (let i = 0, j = 0; i < n || j < m;) {
        if (i < n && j < m && was[i].id === now[j].id) kept[i++] = now[j++];
        else if (j < m && (i === n || run[i][j + 1] >= run[i + 1][j])) added[i].push(now[j++]);
        else i++;
    }
    return { kept, added };
}

// What one clock has learned about its two crystals (its answer to tc_dump). tc_seed is the last: it applies the others.
const MODEL = ['tc_t0', 'tc_hse_b', 'tc_hse_c', 'tc_lse_a', 'tc_lse_b', 'tc_lse_c', 'tc_seed_lo', 'tc_seed_hi', 'tc_seed'];
/// `text` is a file from elsewhere, `own` the text of this clock. When `own` has a temperature model and `text` says
/// another, the answer is `text` with the lines of `own` for it, at its end and in their order, and none of its own:
/// the numbers of another clock are wrong for this one. Else it is `text` as it came. Line ends are \n alone.
export function withModelOf(text, own) {
    const mine = readSettings(own), theirs = readSettings(text);
    if (!MODEL.some((k) => mine.has(k)) || MODEL.every((k) => Object.is(effective(mine, k), effective(theirs, k)))) return text;
    const model = (raw) => { const l = raw.replace(/ /g, ''), eq = l.indexOf('='); return eq > 0 && l[0] !== '#' && l[0] !== ';' && MODEL.includes(l.slice(0, eq).toLowerCase()); };
    const lines = (t) => String(t).split('\n').map((l) => l.replace(/\r$/, '')), rest = lines(text).filter((l) => !model(l));
    while (rest.length && !rest[rest.length - 1].trim()) rest.pop();
    return [...rest, ...lines(own).filter(model), ''].join('\n');
}

/// config.txt as the clock runs it: the file, with the choices of the clock's own menu that stand
/// (settings-bin.js, menuToConfigLines) laid over it.
export function running(text, menuLines = []) { return setLines(text, menuLines); }
