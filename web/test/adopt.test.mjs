// The app runs on a config.txt: its controls, and the emulator that draws the face.
import test from 'node:test';
import assert from 'node:assert/strict';
import { isDeepStrictEqual } from 'node:util';
import { nodeEmu } from './fakes.mjs';
import { DEFAULT_CONFIG, configToState } from '../js/default-config.js';
import { setLines } from '../js/clock-settings.js';

process.env.TZ = 'Europe/London';      // the hours that these tests expect

const CLOCK = setLines(DEFAULT_CONFIG, [['colon_mode', 'toggle'], ['page_ms', '3000'], ['brightness', '2000'], ['MATRIX_FREQUENCY', '40000'],
    ['Tolerance_time_10ms', '20000'], ['MODE_ISO8601_STD', 'disabled'], ['MODE_MOON', 'enabled'], ['MODE_GRID', '1'], ['zone_override', 'Asia/Tokyo']]);

test('the controls show what the file says, and the rest stays', () => {
    const own = configToState(DEFAULT_CONFIG), st = configToState(CLOCK);
    assert.deepEqual(Object.fromEntries(Object.entries(st).filter(([k, v]) => !isDeepStrictEqual(v, own[k]))), {
        colon: 'toggle', astroDwell: 3000, brightness: 2000 / 4095, brightLock: true, matrixFreq: '40000', tol10: 20000,
        modesEnabled: { moon: true, grid: true }, tzOverride: 'Asia/Tokyo',
    });
    assert.equal(Math.round(st.brightness * 100), 49);
});

test('a file is read as the clock reads it', () => {
    assert.deepEqual(configToState('# nothing\n').modesEnabled, { iso8601: true }, 'no mode on: the clock takes ISO 8601');
    assert.equal(configToState('page_ms = 0').astroDwell, 5500);
    assert.equal(configToState('brightness = 0.5').brightness, 0.5);
    assert.equal(configToState('brightness =').brightLock, false);
    assert.equal(configToState('MODE_MOON = yes').modesEnabled.moon, undefined, '`yes` is not a word that it knows');
    assert.equal(configToState('colon_mode = Solid ').colon, 'solid');
    assert.deepEqual(['Etc/UTC', 'UTC', 'Asia/Tokyo'].map((z) => configToState('zone_override = ' + z)).map((s) => [s.utc, s.tzOverride]), [[true, 'Etc/UTC'], [false, 'auto'], [false, 'Asia/Tokyo']]);
});

test('the emulator runs the file: modes, brightness and zone', async () => {
    const emu = await nodeEmu(CLOCK);
    assert.equal(emu.state().mode, emu.modeId('MODE_MOON'));
    assert.ok(Math.abs(emu.brightnessOverride() - 2000 / 4095) < 1e-6);
    assert.deepEqual([emu.tz().zone, emu.tz().offsetSec], ['Asia/Tokyo', 9 * 3600]);
    assert.equal(emu.precision().t1, 1000);
    // A start with another text replaces all of it, also what a control has changed since.
    emu.configLine('MODE_UNIX = on'); emu.configLine('colon_mode = solid'); emu.configLine('zone_override = Etc/UTC');
    assert.equal(emu.tz().offsetSec, 0);
    emu.applyConfig(DEFAULT_CONFIG);
    assert.equal(emu.state().mode, emu.modeId('MODE_ISO8601_STD'));
    emu.button1();
    assert.equal(emu.state().mode, emu.modeId('MODE_ISO8601_STD'), 'the only mode that is on');
    assert.deepEqual([emu.brightnessOverride(), emu.colonName()], [-1, 'heartbeat']);
    assert.equal(emu.tz().zone, Intl.DateTimeFormat().resolvedOptions().timeZone);
});

test('a start begins a second, wherever the one before it was', async () => {
    const emu = await nodeEmu(DEFAULT_CONFIG), T = 1798027200;
    emu.setSignal(false);                                                      // no GPS: it counts from the start by itself
    for (const before of [0.1, 0.895]) {
        emu.applyConfig(DEFAULT_CONFIG, T - 100 + before);
        emu.applyConfig(DEFAULT_CONFIG, T);
        emu.tick(250); emu.tick(250); emu.tick(250); emu.tick(149);
        assert.equal(emu.state().now, T);
        emu.tick(1);
        assert.equal(emu.state().now, T + 1, 'the firmware takes the next second 0.1 s before it begins');
    }
});

test('the emulator reads a changed file without a restart: the time goes on and the face stays on its mode', async () => {
    const three = setLines(DEFAULT_CONFIG, [['MODE_MOON', 'enabled'], ['MODE_GRID', 'enabled']]), emu = await nodeEmu(three);
    emu.setSignal(false);                                                      // no GPS: it counts from here by itself
    emu.applyConfig(three, 1798027200);
    emu.button1();
    for (let i = 0; i < 12; i++) emu.tick(250);
    emu.loadConfig(setLines(three, [['colon_mode', 'solid']]));
    assert.deepEqual([emu.state().now, emu.state().mode, emu.colonName()], [1798027203, emu.modeId('MODE_MOON'), 'solid']);
    emu.loadConfig(setLines(three, [['MODE_MOON', 'disabled']]));
    assert.equal(emu.state().mode, emu.modeId('MODE_GRID'), 'its mode went off: the next one that is on');
    emu.configLine('text = HI THERE'); emu.configLine('MODE_TEXT = enabled');
    const silent = three.replace(/^(MODE_TEXT|text) .*$/gm, '');
    emu.loadConfig(silent);
    assert.deepEqual([emu.state().mode, emu.frame().dateRow], [emu.modeId('MODE_TEXT'), 'HI THERE'], 'a text that was sent stays when the file does not name it');
    emu.loadConfig(silent + 'MODE_TEXT = disabled\n');
    assert.notEqual(emu.state().mode, emu.modeId('MODE_TEXT'), 'a file with a line for it ends it');
});

test('a start with a text forgets a choice made on the emulator\'s own menu', async () => {
    const emu = await nodeEmu(DEFAULT_CONFIG), press = (...codes) => { for (const c of codes) { emu.menuEvent(c); if (c > 0x93) emu.menuEvent(0x93); } };
    const pick = () => {                                                       // BRIGHT, one step from where it is, SAVE
        press(0x94); while (emu.menuState().section !== 2) press(0x91);
        press(0x94, 0x94, 0x91, 0x94, 0x95, 0x95);
        assert.equal(emu.menuState().layer, 0);
        assert.notEqual(emu.brightnessOverride(), -1, 'the menu has set the brightness');
    };
    pick();
    emu.applyConfig(CLOCK);
    assert.ok(Math.abs(emu.brightnessOverride() - 2000 / 4095) < 1e-6);
    // Also when the text says what it said before: a clock would keep its menu's choice then.
    const auto = setLines(DEFAULT_CONFIG, [['brightness', '']]);
    emu.applyConfig(auto); pick(); emu.applyConfig(auto);
    assert.equal(emu.brightnessOverride(), -1);
});

test('what the emulator says about the digits follows the settings', async () => {
    const emu = await nodeEmu(CLOCK);
    assert.deepEqual([emu.precision().t1, emu.precision().t100, emu.holdoverFadeOn(), emu.timelapseOn()], [1000, 100000, false, false]);
    emu.setTimelapse(true);
    assert.equal(emu.precision().t1, 6);
    emu.configLine('Tolerance_time_1ms = 50');                                 // during the drill the short limits stay
    assert.equal(emu.precision().t1, 6);
    emu.setTimelapse(false);
    assert.deepEqual([emu.precision().t1, emu.timelapseOn()], [50, false]);
    emu.configLine('significance_fade = on');
    assert.equal(emu.holdoverFadeOn(), true);
    emu.applyConfig('Tolerance_time_1ms = 0\nzone_override = Nowhere/Nonesuch');
    assert.deepEqual([emu.precision().t1, emu.holdoverFadeOn()], [Infinity, false]);
    assert.equal(emu.tz().zone, Intl.DateTimeFormat().resolvedOptions().timeZone, 'a zone that it does not know');
});
