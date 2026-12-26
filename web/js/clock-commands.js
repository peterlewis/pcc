// clock-commands.js: the serial lines that a control on the page stands for. No page and no clock in here.
import { POWER_ON, effective, plainText } from './clock-settings.js?v=5';

/// When the clock's date board counts a button that is held, in ms after the press: the first step, the second, and then
/// one after another. Both together: the first stage of the menu, and the time from one stage to the next.
/// (emu/dateboard/buttons_check.mjs measures them in its firmware.)
export const PRESS = { first: 120, hold: 840, again: 200, both: 840, stage: 700 };

const TOLERANCES = { tol1: 'Tolerance_time_1ms', tol10: 'Tolerance_time_10ms', tol100: 'Tolerance_time_100ms' };

/// The tolerance fields that hold a whole number and differ from what is set (0 is never): the lines to
/// send, and the app's state after them. An empty field changes nothing.
export function tolerances(fields, state) {
    const patch = {}, lines = [];
    for (const [k, key] of Object.entries(TOLERANCES)) {
        const text = String(fields[k] ?? '').trim();
        if (!/^\d{1,10}$/.test(text) || +text === state[k]) continue;
        patch[k] = +text;
        lines.push(`${key} = ${+text}`);
    }
    return { patch, lines };
}

/// What the display shows in place of its display modes when a control asks for it: the clock's mode, and the
/// setting that holds what it shows.
export const SPECIAL = Object.freeze({
    text: { mode: 'MODE_TEXT', label: 'TEXT', value: 'text' }, countdown: { mode: 'MODE_COUNTDOWN', label: 'COUNTDOWN', value: 'countdown_to' },
    test: { mode: 'MODE_DISPLAYTEST', label: 'DISPLAY TEST' }, vbat: { mode: 'MODE_VBAT', label: 'BATTERY' },
    satview: { mode: 'MODE_SATVIEW', label: 'SAT VIEW' }, ttff: { mode: 'MODE_TTFF', label: 'FIRST FIX TIME' },
    blank: { mode: 'MODE_STANDBY', label: 'BLANK' },
});
export const shown = (s) => (s.standby ? 'blank' : s.diag !== 'off' ? s.diag : s.mode);

/// The lines that make a change of the app's state happen on the clock. `state` is the app's state before it, with
/// `display`, the clock's name for the display mode to show, and `runs`, the settings that run (null: not known).
/// What a control put on the display goes off again when something else follows, with its text or its target,
/// unless it is one of the clock's own modes. Without a text there is no TEXT, and without a target no COUNTDOWN.
export function commandsForPatch(patch, state) {
    const next = { ...state, ...patch }, a = shown(state), b = shown(next), lines = [];
    if (patch.colon) lines.push('colon_mode = ' + patch.colon);
    if (patch.astroDwell != null) lines.push('page_ms = ' + patch.astroDwell);
    if (!['mode', 'diag', 'standby', 'currentMode'].some((k) => k in patch)) return lines;
    if (b === 'text') {
        if (!plainText(next.text).trim()) return lines;
        if (a !== b || 'text' in patch) lines.push(textLine(next.text));
    }
    if (b === 'countdown') {
        if (!(next.countdownTo > 0)) return lines;
        if (a !== b || 'countdownTo' in patch) lines.push('countdown_to = ' + new Date(next.countdownTo).toISOString().replace(/\.\d+Z$/, 'Z'));
    }
    lines.push((SPECIAL[b] ? SPECIAL[b].mode : state.display) + ' = enabled');
    const left = a !== b && SPECIAL[a];
    if (!left) return lines;
    if (!(state.runs && effective(state.runs, left.mode))) lines.push(left.mode + ' = disabled');
    if (left.value && state.runs) {
        const own = state.runs.get(left.value), value = own ? own.value : POWER_ON[left.value];
        lines.push(left.value === 'text' ? textLine(value) : `${left.value} = ${value}`);
    }
    return lines;
}

// The clock passes over spaces (and =) at the start of a value. A point in front holds them, and the display does
// not draw a point that has no digit before it.
const held = (text) => (/^[ =]/.test(text) ? '.' + text : text);
/// The line that puts a text on the display.
export const textLine = (text) => { const t = plainText(text).trimEnd(); return 'text = ' + held(t); };

/// The part of a long text that the display shows at this step of its scroll, or null when all of it fits. The
/// display has ten digits, and a point takes none.
export function nextScroll(text, step) {
    const cells = plainText(text).trimEnd().match(/[^.]\.*|^\.+/g) || [];
    if (cells.length <= 10) return null;
    const ring = [...cells, ' ', ' ', ' '];
    return held(Array.from({ length: 10 }, (_, i) => ring[(step + i) % ring.length]).join(''));
}
