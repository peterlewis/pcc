import test from 'node:test';
import assert from 'node:assert/strict';
import { commandsForPatch, nextScroll, textLine, tolerances } from '../js/clock-commands.js';
import { commandsFor, readSettings } from '../js/clock-settings.js';
import { nodeEmu } from './fakes.mjs';

test('the tolerance commands are those of the filled fields that changed', () => {
    const now = { tol1: 1000, tol10: 20000, tol100: 100000 };
    assert.deepEqual(tolerances({ tol1: '1000', tol10: '20000', tol100: '100000' }, now), { patch: {}, lines: [] });
    assert.deepEqual(tolerances({ tol1: '', tol10: ' 300 ', tol100: undefined }, now), { patch: { tol10: 300 }, lines: ['Tolerance_time_10ms = 300'] });
    assert.deepEqual(tolerances({ tol1: '0', tol10: '1.5', tol100: '-4' }, now), { patch: { tol1: 0 }, lines: ['Tolerance_time_1ms = 0'] });
});

// A clock that shows its display modes, ISO 8601 now. `runs`: the settings in its config.txt.
const clock = (more = {}, runs = '') => ({ mode: 'time', diag: 'off', standby: false, text: '', countdownTo: 0, display: 'MODE_ISO8601_STD', runs: runs === null ? null : readSettings(runs), ...more });
const NEW_YEAR = Date.UTC(2027, 0, 1);

test('a text goes on the display, and off it again without a trace', () => {
    assert.deepEqual(commandsForPatch({ mode: 'text', text: 'HELLO' }, clock()), ['text = HELLO', 'MODE_TEXT = enabled']);
    const shows = { mode: 'text', text: 'HELLO' };
    assert.deepEqual(commandsForPatch({ mode: 'text', text: 'BYE' }, clock(shows)), ['text = BYE', 'MODE_TEXT = enabled']);
    assert.deepEqual(commandsForPatch({ mode: 'time' }, clock(shows)), ['MODE_ISO8601_STD = enabled', 'MODE_TEXT = disabled', 'text = ']);
    assert.deepEqual(commandsForPatch({ mode: 'time' }, clock({ ...shows, display: 'MODE_MOON' }, 'MODE_TEXT = on\ntext = WELCOME')),
        ['MODE_MOON = enabled', 'text = WELCOME'], 'the clock has a text of its own among its modes');
    assert.deepEqual(commandsForPatch({ mode: 'time' }, clock(shows, null)), ['MODE_ISO8601_STD = enabled', 'MODE_TEXT = disabled'], 'its own text is not known');
});

test('without a text or a target nothing is sent', () => {
    assert.deepEqual(commandsForPatch({ mode: 'text' }, clock()), []);
    assert.deepEqual(commandsForPatch({ mode: 'countdown' }, clock()), []);
});

test('a countdown has its target first', () => {
    assert.deepEqual(commandsForPatch({ mode: 'countdown', countdownTo: NEW_YEAR }, clock()), ['countdown_to = 2027-01-01T00:00:00Z', 'MODE_COUNTDOWN = enabled']);
    assert.deepEqual(commandsForPatch({ mode: 'time' }, clock({ mode: 'countdown', countdownTo: NEW_YEAR }, 'countdown_to = 2030-01-01')),
        ['MODE_ISO8601_STD = enabled', 'MODE_COUNTDOWN = disabled', 'countdown_to = 2030-01-01']);
});

test('a diagnostic display goes off with the one that follows it', () => {
    assert.deepEqual(commandsForPatch({ diag: 'test' }, clock()), ['MODE_DISPLAYTEST = enabled']);
    assert.deepEqual(commandsForPatch({ diag: 'vbat' }, clock({ diag: 'test' })), ['MODE_VBAT = enabled', 'MODE_DISPLAYTEST = disabled']);
    assert.deepEqual(commandsForPatch({ diag: 'off' }, clock({ diag: 'vbat' })), ['MODE_ISO8601_STD = enabled', 'MODE_VBAT = disabled']);
    assert.deepEqual(commandsForPatch({ diag: 'off' }, clock({ diag: 'vbat' }, 'MODE_VBAT = on')), ['MODE_ISO8601_STD = enabled'], 'the clock has it among its modes');
    assert.deepEqual(commandsForPatch({ diag: 'off' }, clock({ diag: 'satview', mode: 'text', text: 'HI' })), ['text = HI', 'MODE_TEXT = enabled', 'MODE_SATVIEW = disabled']);
    assert.deepEqual(commandsForPatch({ diag: 'ttff' }, clock()), ['MODE_TTFF = enabled']);
});

test('BLANK, and back to what was there', () => {
    assert.deepEqual(commandsForPatch({ standby: true }, clock()), ['MODE_STANDBY = enabled']);
    assert.deepEqual(commandsForPatch({ standby: false }, clock({ standby: true })), ['MODE_ISO8601_STD = enabled', 'MODE_STANDBY = disabled']);
    assert.deepEqual(commandsForPatch({ standby: false }, clock({ standby: true, mode: 'text', text: 'HI' })), ['text = HI', 'MODE_TEXT = enabled', 'MODE_STANDBY = disabled']);
});

test('the other settings are one line each', () => {
    assert.deepEqual(commandsForPatch({ colon: 'solid' }, clock()), ['colon_mode = solid']);
    assert.deepEqual(commandsForPatch({ astroDwell: 7000 }, clock()), ['page_ms = 7000']);
    assert.deepEqual(commandsForPatch({ theme: 'light' }, clock()), [], 'the clock has no part in it');
});

test('the display gets plain letters', () => {
    assert.equal(textLine('It’s 21.4 °C – café “now” 😀'), 'text = It\'s 21.4 C - cafe "now"');
    assert.equal(textLine('   HI'), 'text = .   HI', 'the clock passes over spaces at the start, a point in front holds them');
    assert.equal(textLine('=5'), 'text = .=5');
    assert.equal(textLine(' '), 'text = ');
    assert.deepEqual(commandsFor([{ key: 'text', from: null, to: 'a😀b' }]).send, ['text = ab']);
});

test('a long text scrolls, and a text that fits does not', () => {
    for (const t of ['', 'HELLO', '2026-12-24', 'LAT 51.4779']) assert.equal(nextScroll(t, 3), null, t);
    const at = (n) => nextScroll('HELLO WORLD', n);
    assert.deepEqual([0, 1, 4, 5, 6, 11, 13, 14].map(at), ['HELLO WORL', 'ELLO WORLD', 'O WORLD   ', '. WORLD   H', 'WORLD   HE', '.   HELLO W', '. HELLO WOR', at(0)]);
});

test('each step of a scroll is on the display as it was meant', async () => {
    const emu = await nodeEmu('MODE_ISO8601_STD = on');
    emu.configLine('MODE_TEXT = enabled');
    const cells = (s) => [...s.replace(/^\./, '')].filter((c) => c !== '.').join('').padEnd(10).slice(0, 10);
    for (let n = 0; n < 20; n++) {
        const part = nextScroll('It is 21.4 C outside', n);
        emu.configLine('text = ' + part);
        emu.tick(250); emu.tick(250); emu.tick(250); emu.tick(250); emu.tick(250);
        assert.equal(cells(emu.frame().dateRow), cells(part), 'step ' + n);
    }
});

test('a row with a decimal point keeps its last digit', async () => {
    const emu = await nodeEmu('MODE_JULIAN_DATE = on');
    for (let i = 0; i < 80; i++) emu.tick(250);
    assert.match(emu.frame().dateRow, /^\d{7}\.\d{3}$/);
});
