// clock-commands.js: the serial lines that a control on the page stands for. No page and no clock in here.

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
