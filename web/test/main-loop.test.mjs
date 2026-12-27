// The simulated clock and the picture of a connected one run the whole main loop of the firmware, not a part of it:
// the menu, its store, the factory reset and what the clock learns about its crystals go on by themselves.
import test from 'node:test';
import assert from 'node:assert/strict';
import { nodeEmu } from './fakes.mjs';
import { DEFAULT_CONFIG } from '../js/default-config.js';
import { temperature } from '../js/crystals.js';

const STAGE = 0x94, STAGE2 = 0x95, STAGE3 = 0x96, TAP = 0x91, LET_GO = 0x93;

/// The simulated clock, and the computer's clock by hand.
async function sim(t, config) {
    const real = Date.now; let now = Date.UTC(2026, 5, 26, 12);
    Date.now = () => now; t.after(() => { Date.now = real; });
    const emu = await nodeEmu(config);
    const run = (ms, each) => { for (let done = 0; done < ms; done += 20) { now += 20; emu.tick(20); if (each) each(); } };
    /// Both buttons held to a stage, and let go; or one of them pressed. The menu answers within a tenth of a second.
    const press = (...codes) => { for (const c of codes) { emu.menuEvent(c); if (c >= STAGE) emu.menuEvent(LET_GO); run(200); } };
    /// To the item of the menu whose name begins with `name`, in the section with this number.
    const goTo = (section, name) => {
        press(STAGE); while (emu.menuState().section !== section) press(TAP);
        press(STAGE); for (let i = 0; !emu.frame().dateRow.startsWith(name); i++) { assert.ok(i < 20, 'no item ' + name); press(TAP); }
    };
    const toClock = () => { for (let i = 0; emu.menuState().layer !== 0; i++) { assert.ok(i < 5, 'the menu does not close'); press(STAGE2); } };
    /// One step in the item, and SAVE.
    const step = (section, name) => { goTo(section, name); press(STAGE, TAP, STAGE); toClock(); };
    run(9000);
    return { emu, run, press, goTo, toClock, step, skip(ms) { now += ms; } };
}
const DISP = 2, SYS = 4;

test('an open menu closes by itself after 15 seconds', async (t) => {
    const { emu, run, press } = await sim(t, DEFAULT_CONFIG);
    press(STAGE);
    assert.equal(emu.menuState().layer, 1);
    run(13000);
    assert.equal(emu.menuState().layer, 1, 'not before');
    run(3000);
    assert.equal(emu.menuState().layer, 0);
});

test('a choice on the menu is stored when the menu is closed', async (t) => {
    const { emu, run, press, goTo, toClock } = await sim(t, DEFAULT_CONFIG);
    goTo(DISP, 'BRIGH'); press(STAGE, TAP, STAGE);
    assert.equal(emu.menuState().dirty, 1, 'it waits for the menu to close');
    toClock(); run(2000);
    assert.equal(emu.menuState().dirty, 0);
    assert.notEqual(emu.brightnessOverride(), -1);
});

test('SIG FADE on the menu: the digits and the panel follow', async (t) => {
    const { emu, run, step } = await sim(t, DEFAULT_CONFIG);
    assert.equal(emu.holdoverFadeOn(), false);
    step(DISP, 'SIG FA'); run(200);
    assert.equal(emu.holdoverFadeOn(), true);
    assert.equal(emu.precision().fade, true);
});

test('RESET on the menu brings the settings of the file back, and the driver follows', async (t) => {
    const { emu, run, press, goTo, step } = await sim(t, 'MODE_ISO8601_STD = on\nMODE_WEEKDAY = on\nzone_override = Asia/Tokyo\nTolerance_time_1ms = 50\n');
    step(DISP, 'BRIGH'); step(DISP, 'SIG FA'); run(200);
    emu.configLine('zone_override = Etc/UTC'); emu.configLine('Tolerance_time_1ms = 70');
    assert.notEqual(emu.brightnessOverride(), -1);
    goTo(SYS, 'RESET'); press(STAGE, STAGE); run(1000);
    assert.equal(emu.brightnessOverride(), -1);
    assert.deepEqual([emu.holdoverFadeOn(), emu.precision().t1], [false, 50]);
    assert.deepEqual([emu.tz().zone, emu.tz().offsetSec], ['Asia/Tokyo', 9 * 3600]);
    assert.ok(emu.state().mode === emu.modeId('MODE_ISO8601_STD') || emu.state().mode === emu.modeId('MODE_WEEKDAY'), 'a mode of the file');
});

test('RESET in the time-lapse: the limits are those of the file again, and the time-lapse is over', async (t) => {
    const { emu, run, press, goTo } = await sim(t, 'MODE_ISO8601_STD = on\nTolerance_time_1ms = 50\n');
    emu.setTimelapse(true);
    goTo(SYS, 'RESET'); press(STAGE, STAGE); run(1000);
    assert.deepEqual([emu.timelapseOn(), emu.precision().t1], [false, 50]);
});

test('with tc_learn the simulated clock takes a sample with each pulse', async (t) => {
    const { emu, run } = await sim(t, 'MODE_TEMPCOMP = on\npage_ms = 1300\ntc_learn = on\n'), samples = [];
    run(700e3, () => { const n = /^n +(\d+) L$/.exec(emu.frame().dateRow); if (n && samples.at(-1) !== +n[1]) samples.push(+n[1]); });
    assert.ok(samples.at(-1) > 600, `${samples.at(-1)} samples in 700 s`);
    assert.ok(samples.every((n, i) => !i || n > samples[i - 1]));
});

/// What the clock says of its 32 kHz crystal over USB, second by second: the cycles that it was off in the last measurement.
const measured = (emu) => emu.usb().filter(([, line]) => line.startsWith('$PMTXTS')).map(([, line]) => +line.split(',')[6]);

test('the RTC row is the firmware\'s own measurement of the simulated crystal', async (t) => {
    const config = 'MODE_DEBUG_RTC = on\n', { emu, run } = await sim(t, config), wrong = [], seen = new Set();
    const watch = (seconds) => { for (let i = 0; i < seconds; i++) { run(1000); const says = measured(emu).at(-1), { dateRow } = emu.frame(); if (says === undefined) continue; seen.add(says); if (dateRow !== 'rtc ' + says) wrong.push(`${dateRow}, not ${says}`); } };
    measured(emu); watch(400);
    assert.deepEqual(wrong, []);
    assert.ok(seen.has(0) && [...seen].some((n) => n > 25 && n < 50), 'nothing in the first minute, then about 18.5 ppm: ' + [...seen]);
    // A new start forgets it, and the measurement that was under way too.
    run(30e3); emu.applyConfig(config); seen.clear(); run(9000);
    assert.equal(emu.frame().dateRow, 'rtc 0');
    measured(emu); watch(200);
    assert.deepEqual(wrong, [], 'after a new start');
    assert.ok(seen.has(0) && seen.size > 1);
});

test('and without GPS the last one stays, until there are 63 seconds in a row again', async (t) => {
    const { emu, run } = await sim(t, 'MODE_DEBUG_RTC = on\n'), row = () => emu.frame().dateRow;
    run(80e3); const first = row(); assert.match(first, /^rtc [34]\d$/);
    emu.setSignal(false); run(300e3); assert.equal(row(), first);
    emu.setSignal(true); measured(emu); run(40e3); assert.equal(row(), first);
    run(100e3); assert.equal(row(), 'rtc ' + measured(emu).at(-1));
});

test('TEMP COMP learns how far the simulated crystal is off', async (t) => {
    const { emu, run } = await sim(t, 'MODE_TEMPCOMP = on\npage_ms = 1300\ntc_learn = on\n'), rows = [];
    measured(emu);
    run(1500e3, () => { const { dateRow } = emu.frame(); if (dateRow.startsWith('rtC') && rows.at(-1) !== dateRow) rows.push(dateRow); });
    assert.match(rows[0], /^rtC +----$/, 'nothing before it has measured');
    // A cycle more or less in 63 seconds is half a ppm, and the row says the mean of what was measured.
    const ppm = measured(emu).filter(Boolean).map((n) => n * 1e6 / (32768 * 63)), learned = rows.slice(1).map((r) => +r.slice(3));
    assert.ok(learned.length, 'it has learned something: ' + rows);
    assert.ok(learned.every((v) => v >= Math.min(...ppm) - 0.01 && v <= Math.max(...ppm) + 0.01), `${learned}, and it measured ${Math.min(...ppm)} to ${Math.max(...ppm)}`);
});

/// Without GPS from now on: after how many seconds there are fewer digits behind the point, and does the panel say the same?
function goOut(emu, run, seconds) {
    const steps = []; let differ = 0;
    emu.setSignal(false);
    for (let i = 0; i < seconds * 10; i++) {
        run(100);
        const lit = emu.frame().time.small.filter((d) => typeof d === 'number').length;
        if (steps.at(-1)?.[0] !== lit) steps.push([lit, Math.round(i / 10)]);
        if (emu.precision().level !== 'P' + lit) differ++;
    }
    assert.ok(differ <= 10 * steps.length, `the panel says something else ${differ} times`);      // the digits follow with the next second
    return steps;
}
const LIMITS = 'MODE_ISO8601_STD = on\nTolerance_time_1ms = 10\nTolerance_time_10ms = 20\nTolerance_time_100ms = 100\n';

test('without GPS the tenths stay for as long as the last measurement of the crystal allows', async (t) => {
    const { emu, run } = await sim(t, LIMITS), ago = () => +emu.usb().filter(([, line]) => line.startsWith('$PMTXTS')).at(-1)[1].split(',')[7];
    run(150e3); while (ago() !== 40) run(1000);
    const [all, two, one, none] = goOut(emu, run, 90), near = ([lit, at], n, s) => assert.ok(lit === n && Math.abs(at - s) <= 2, `${lit} digits after ${at} s, not ${n} after ${s}`);
    assert.equal(all[0], 3); near(two, 2, 10); near(one, 1, 20); near(none, 0, 60);
});

test('in the time-lapse the digits go one by one, whenever the last measurement was', async (t) => {
    const { emu, run } = await sim(t, LIMITS), ago = () => +emu.usb().filter(([, line]) => line.startsWith('$PMTXTS')).at(-1)[1].split(',')[7];
    emu.setTimelapse(true); run(150e3); while (ago() !== 40) run(1000);
    assert.deepEqual(goOut(emu, run, 24).map(([lit]) => lit), [3, 2, 1, 0]);
});

test('and a clock that has not measured it yet has no tenths when the hundredths are gone', async (t) => {
    const { emu, run } = await sim(t, LIMITS);
    assert.deepEqual(goOut(emu, run, 40).map(([lit]) => lit), [3, 2, 0]);
});

test('the simulated chip has its temperature from the start, and without GPS too', async (t) => {
    const config = 'MODE_TEMPCOMP = on\npage_ms = 1300\n', { emu, run } = await sim(t, config);
    const shown = () => {
        const { dateRow } = emu.frame(), row = /^tC +(-?\d+)C$/.exec(dateRow), now = Date.now() / 1000;
        if (!row) return;
        seen.add(+row[1]);
        if (![0, 1, 2, 3, 4, 5, 6].some((ago) => Math.round(temperature(now - ago)) === +row[1])) wrong.push(`${dateRow}, not ${temperature(now).toFixed(1)}`);   // it measures every 4 s, and the row stays for a page
    };
    const seen = new Set(), wrong = [];
    emu.applyConfig(config); run(12e3, shown);
    assert.deepEqual([wrong.length, wrong[0]], [0, undefined], 'while it searches');
    emu.setSignal(false); run(5400e3, shown);
    assert.deepEqual([wrong.length, wrong[0]], [0, undefined], 'without GPS');
    assert.ok(seen.size > 1, 'it changes: ' + [...seen]);
});

test('colon_balance dims the colons without stopping the clock', async (t) => {
    const { emu, run } = await sim(t, 'MODE_ISO8601_STD = on\ncolon_balance = on\nseg_balance = on\n');
    const before = emu.state().now;
    run(3000);
    assert.equal(emu.state().now - before, 3);
    emu.configLine('colon_balance = 100'); run(1000);
    assert.equal(emu.state().now - before, 4);
});

test('the zone is the one that the app has chosen, whatever the receiver says', async (t) => {
    const { emu, run } = await sim(t, 'MODE_ISO8601_STD = on\n');
    const own = emu.tz().zone;
    const at = (zone, offset, what) => assert.deepEqual([emu.tz().zone, emu.tz().offsetSec], [zone, offset], what);
    const web = new URL('../', import.meta.url), { readFileSync } = await import('node:fs'), fetch = globalThis.fetch;
    globalThis.fetch = async (url) => { const b = readFileSync(new URL(url, web)); return { ok: true, arrayBuffer: async () => b.buffer.slice(b.byteOffset, b.byteOffset + b.length) }; };
    try { assert.equal(await emu.setLocation(35.68, 139.69, 'manual'), 'Asia/Tokyo'); } finally { globalThis.fetch = fetch; }
    run(5000); at('Asia/Tokyo', 9 * 3600, 'a place set by hand');
    await emu.setLocation(40.71, -74.01, 'ip');                          // the map is there now, and the receiver is in New York
    const { offsetSec } = emu.tz();
    assert.equal(emu.tz().zone, own);
    run(5000); at(own, offsetSec, 'every other place is in the browser\'s zone');
    emu.configLine('zone_override = Nowhere/Nonesuch'); run(5000);
    at(own, offsetSec, 'a name that is no zone');
    emu.configLine('zone_override = Australia/Sydney'); run(5000);
    at('Australia/Sydney', 10 * 3600, 'zone_override');
    emu.loadConfig('MODE_ISO8601_STD = on\n'); run(5000);
    at(own, offsetSec, 'without a line for it');
});

test('a connected clock\'s own numbers stay, though the picture gets pulses for ten minutes', async (t) => {
    const { emu, run } = await sim(t, 'MODE_TEMPCOMP = enabled\npage_ms = 1000\nfreq_hold = on\ntc_learn = on\ntc_apply = on\nsignificance_fade = on\ntc_t0 = 40\n');
    emu.setLive(true);
    emu.reported({
        temp: 33,
        tc: {
            hse: { n: 7421, tmin: 21, tmax: 34, b: 0.0421, c: -0.00125, valid: true }, lse: { n: 512, a: 18.5, b: -0.3, c: -0.02, valid: true },
            t0: 40, die: [21, 34], state: 'S', offset: -0.25, wander: { level: 156, windows: 300 },
        },
    });
    const rows = new Set(), utc = (s) => new Date(s * 1000).toISOString().slice(11, 19).replaceAll(':', '');
    let at = Math.floor(Date.now() / 1000);
    for (let i = 0; i < 660; i++) {
        at++; emu.pulsePps(); run(200);
        emu.feedLine(`$GNRMC,${utc(at)}.00,A,5128.67400,N,00000.09000,W,0.010,,260626,,,A,V*00`);
        run(800, () => { if (i > 2) rows.add(emu.frame().dateRow); });
    }
    // 7 degrees below 40: 18.5 + 0.3 * 7 - 0.02 * 49 = 19.62 ppm.
    assert.deepEqual([...rows].sort(), ['HSE -0.25', 'n  7421 S', 'rtC  19.62', 'tC  33C']);
});
