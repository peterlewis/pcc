// The date row is that of the clock's own date board: the image that is flashed runs in an emulated processor, gets the
// bytes that the time board's firmware sends, and the app draws what its pins light.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { nodeEmu } from './fakes.mjs';
import { CLOCKFACE_CORE } from '../js/clockface.js';
import { DateRow } from '../js/date-board.js';
import image from '../emu/date-fw.mjs';

const { dateCells } = CLOCKFACE_CORE;
const MODES = ['ISO8601_STD', 'ISO_ORDINAL', 'ISO_WEEK', 'UNIX', 'JULIAN_DATE', 'MODIFIED_JD', 'SHOW_OFFSET', 'SHOW_TZ_NAME', 'WEEKDAY', 'WEEKDA_DD', 'WDY_MM_DD', 'SATVIEW',
    'DEBUG_BRIGHTNESS', 'DEBUG_RTC', 'TEXT', 'FIRMWARE_CRC', 'VBAT', 'DISPLAYTEST', 'TTFF', 'SUN', 'SUN_AZEL', 'MOON', 'GRID', 'LATLON', 'TEMPCOMP', 'LST', 'SOLAR', 'ADEV', 'STAR', 'ZONE2'];
const all = MODES.map((m) => `MODE_${m} = on`).join('\n') + '\npage_ms = 700\ntext = a1.b2.c3\nzone2 = UTC\n';

/// The computer's time by hand, with a driver that follows it. go(ms, step) lets it pass.
async function clock(t, config) {
    const real = Date.now; let now = Date.UTC(2026, 11, 26, 12); Date.now = () => now; t.after(() => { Date.now = real; });
    const emu = await nodeEmu(config);
    return { emu, go(ms, step = 20, each) { for (let i = 0; i < ms; i += step) { now += step; emu.tick(step); if (each) each(); } } };
}
/// Is what the board lights the text of the row, in the app's own copy of the board's font? In a folded clock and in an open one.
function same(emu, what) {
    const { dateRow, dateLamps } = emu.frame();
    assert.ok(dateLamps, 'the frame has the lamps of the date board');
    for (const open of [false, true]) {
        const { byte, dp } = dateCells(dateRow, open), lit = dateLamps[+open];
        assert.deepEqual([lit.byte, lit.dp], [byte, dp], `${what}, ${open ? 'open' : 'folded'}: ${JSON.stringify(dateRow)}`);
    }
    return dateRow;
}

test('every row of the clock is lit by its date board, folded and open', async (t) => {
    const { emu, go } = await clock(t, all), seen = new Set(), modes = new Set();
    go(9000);
    for (let i = 0; i < MODES.length + 1; i++) {
        modes.add(emu.state().mode);
        for (let k = 0; k < 3; k++) { go(740); seen.add(same(emu, 'mode ' + emu.state().mode)); }
        emu.button1();
    }
    assert.ok(modes.size > MODES.length - 1 && seen.size > 35, `${modes.size} modes, ${seen.size} rows`);
    assert.ok(seen.has('2026-12-26') && seen.has('a1b2.c3'), 'the board has one place for a point');
});

test('a frame says which row came last and which one is lit: a second\'s row comes 0.1 s before it', async (t) => {
    const { emu, go } = await clock(t, 'MODE_UNIX = on\n'); go(9000);
    const seen = new Map(); let last = null;
    go(5000, 10, () => { const { dateRow, dateRows: { laid, lit }, time } = emu.frame(); if (last) assert.ok(laid >= last.laid && lit >= last.lit); last = { laid, lit }; const at = time.small[0]; seen.set(at, (seen.get(at) || new Set()).add(laid - lit)); assert.ok(dateRow); });
    for (const [tenth, ahead] of seen) assert.deepEqual([...ahead].filter((n) => n), tenth === 9 ? [1] : [], 'at .' + tenth);
    const was = last.lit; go(3000); assert.equal(emu.frame().dateRows.lit - was, 3, 'one in each second');
});

test('the checksums of the simulated clock are those of the two images that are flashed', async (t) => {
    const last = (name) => readFileSync(new URL(`../emu/firmware/qspi/output/${name}.bin`, import.meta.url)).subarray(-4).toString('hex');
    const { emu, go } = await clock(t, 'MODE_FIRMWARE_CRC = on\nMODE_WEEKDAY = on\n'), seen = [];
    go(9000);
    for (let i = 0; i < 6; i++) { go(1100); seen.push(same(emu, 'row ' + i)); emu.button1(); }
    assert.deepEqual([...new Set(seen)].sort(), ['Saturday', 'd ' + last('fwd'), 't ' + last('fwt')]);
});

test('and at each rate of the scan, with the brightness balance too', async (t) => {
    for (const rate of [1000, 5000, 20000, 100000]) for (const balance of ['off', 'on']) {
        const { emu, go } = await clock(t, `MODE_WEEKDAY = on\nMODE_UNIX = on\nmatrix_frequency = ${rate}\nseg_balance = ${balance}\n`);
        for (let i = 0; i < 4; i++) { go(1100); same(emu, `${rate} Hz, balance ${balance}`); emu.button1(); }
    }
});

test('a page that has slept has the row of the time that it is now', async (t) => {
    const { emu, go } = await clock(t, 'MODE_UNIX = on\nseg_balance = on\n');
    go(9000); go(50 * 60e3, 50 * 60e3); go(3000);
    for (let i = 0; i < 60; i++) go(20);
    assert.ok(Math.abs(+same(emu, 'the simulation') * 1000 - Date.now()) <= 1000);
    emu.setLive(true); emu.pulsePps(); go(20); go(3600e3 - 1, 3600e3 - 1);
    assert.ok(Math.abs(+same(emu, 'the picture of a clock') - emu.state().now) <= 1);
});

test('what a connected clock has not said is a dash, and the board draws that too', async (t) => {
    for (const [mode, row] of [['TTFF', 'ttff ----'], ['DEBUG_RTC', 'rtc ----'], ['DEBUG_BRIGHTNESS', '---- ----'], ['FIRMWARE_CRC', 't ----']]) {
        const { emu, go } = await clock(t, `MODE_${mode} = on\n`);
        emu.setLive(true); go(2200);
        assert.equal(same(emu, mode), row);
    }
});

test('the board goes dark when the time board switches the display off', () => {
    const row = new DateRow(image), line = (us, bytes) => row.put({ kind: 1, us, bytes: Uint8Array.from(bytes) });
    line(0, [0x90, ...Buffer.from('2026-12-26'), 0x92]);
    assert.deepEqual([row.look()[0].byte[0], row.text], [0x5b, '2026-12-26']);
    line(5e5, [0x20, 0x90, 0x92]);
    assert.ok(row.look().every(({ byte, dp }) => !byte.some(Boolean) && !dp.some(Boolean)));
    assert.equal(row.text, '');
});

test('after a long wait the board has the rate and the balance of before', () => {
    const row = (text, end) => [0x90, ...Buffer.from(text), end];
    const lit = (settings, looks) => {
        const r = new DateRow(image); let us = 0; const line = (kind, bytes) => { r.put({ kind, us: us += 5e5, bytes: Uint8Array.from(bytes) }); if (looks) r.look(); };
        for (const bytes of settings) line(2, bytes);
        for (let i = 0; i < 300; i++) { line(1, row('12345678' + (10 + i % 90), 0x0a)); line(4, [0xfe]); }
        r.look(); const [b] = r.boards, n = b.stats.scans; b.measure(); b.run(0.08);
        return { scans: b.stats.scans - n, shares: b.measured().map((digit) => Math.max(...digit)) };
    };
    const settings = [[0x91, 0, 78, 16], [0x94, 16, 1, 2, 4, 6, 8, 10, 12, 16]], want = lit(settings, true), got = lit(settings, false);
    const off = (a) => Math.max(...a.shares.map((v, i) => Math.abs(v - want.shares[i]))), scans = (a) => Math.abs(a.scans - want.scans);
    assert.ok(off(got) < 0.01 && scans(got) <= 2, JSON.stringify([got, want]));
    assert.ok(off(lit(settings.slice(0, 1), false)) > 0.05, 'the table counts'); assert.ok(scans(lit(settings.slice(1), false)) > 100, 'and the rate');
});

test('the board does not run for a row, a table or a rate that it has already', () => {
    const row = new DateRow(image), sent = (text, end) => [0x90, ...Buffer.from(text), end], ran = () => row.boards.reduce((n, b) => n + b.now, 0);
    let us = 0; const line = (bytes, kind = 1) => { row.put({ kind, us: us += 5e5, bytes: Uint8Array.from(bytes) }); const from = ran(); row.look(); return ran() > from; };
    const table = [0x94, 16, 1, 2, 3, 4, 5, 6, 7, 8], second = (text) => [line(sent(text, 0x0a)), line([0xfe], 4)];
    line([0x91, 1, 28, 32], 2); line(table); second('2026-12-26');
    assert.deepEqual([...second('2026-12-26'), line(table), line([0x91, 1, 28, 32], 2), ...second('2026-12-26')], [false, false, false, false, false, false]);
    assert.deepEqual(second('2026-12-27'), [true, true]);
    assert.equal(row.look()[0].byte[9], 0x07);
    // A row that waits for the latch is not lit yet, so the one before it is new again.
    assert.deepEqual([line(sent('1', 0x0a)), line(sent('2026-12-27', 0x92))], [true, true]);
    // What was stopped may have come in half.
    line([], 3); assert.equal(line(sent('2026-12-27', 0x92)), true);
});

test('a row that the board loses while it writes its checksum is shown when it comes again', () => {
    const date = new DateRow(image), bytes = (...b) => Uint8Array.from(b), text = (s) => [0x90, ...Buffer.from(s), 0x92];
    const lit = () => date.look()[0].byte.join(), want = dateCells('2026-12-27', false).byte.join();
    date.put({ kind: 2, bytes: bytes(0x91, 6, 13, 0x20), us: 0 });                                  // 100 kHz: little time is left for all else
    date.put({ kind: 1, bytes: bytes(...text('ABCDEFGHIJ')), us: 5000 });
    date.put({ kind: 1, bytes: bytes(0x9d, ...text('1234567890').slice(1)), us: 20000 });
    date.put({ kind: 3, bytes: bytes(), us: 20050 });                                               // stopped as soon as it began
    date.put({ kind: 1, bytes: bytes(...text('2026-12-27')), us: 20050 });
    assert.notEqual(lit(), want, 'the board itself has lost the row');
    date.put({ kind: 1, bytes: bytes(...text('2026-12-27')), us: 1020050 });
    assert.equal(lit(), want);
});

test('the rows still come after an hour, and after 50 days', async (t) => {
    const { emu, go } = await clock(t, 'MODE_ISO8601_STD = on\nMODE_WEEKDAY = on\nMODE_ISO_ORDINAL = on\n');
    // The microseconds of the line pass 2^32 after 72 minutes, and the milliseconds of the firmware after 50 days.
    for (const [what, ms] of [['72 minutes', 72 * 60e3], ['25 days', 0x7fffffff], ['50 days', 0x7fffffff]]) {
        emu.menuTick(ms); go(1000);
        for (let i = 0; i < 3; i++) { emu.button1(); go(20); same(emu, what); }
        const row = emu.frame().dateRow; emu.button1(); go(20); assert.notEqual(same(emu, what), row, what);
    }
});
