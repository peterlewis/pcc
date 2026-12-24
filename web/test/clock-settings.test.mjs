// The app reads a config.txt as the clock does, and sends only what differs. The last tests put both to the
// firmware itself (emu/clock-fw.mjs, compiled from the clock's source).
process.env.TZ = 'UTC';                          // the emulator's mktime follows the host zone
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { firmware } from './fakes.mjs';
import { DEFAULT_CONFIG } from '../js/default-config.js';
import { POWER_ON, brightnessOf, changes, commandsFor, meaning, readSettings, running, setLines } from '../js/clock-settings.js';

const plain = (text) => Object.fromEntries([...readSettings(text)].map(([k, s]) => [k, s.value]));

const TIDY = ['MODE_ISO8601_STD = enabled', 'MODE_MOON = enabled', 'brightness = 0.5', 'colon_mode = solid', 'page_ms = 3000',
    'zone_override = Etc/UTC', 'text = HELLOWORLD', 'nmea = rmc', 'pps = on', 'Tolerance_time_1ms = 500', 'BS2 = 200,500'].join('\n') + '\n';
// CRLF, any case, spaces, double keys, both comment marks, a blank zone, serial commands, and no newline at the end.
const MESSY = ['; the clock on the shelf', '# brightness = 0.9', '  # colon_mode = toggle', 'mode_iso8601_std=Enabled', 'MODE_MOON = disabled', '  Mode_Moon =   ON',
    'BRIGHTNESS = 2000', 'brightness = 0.5', 'Colon_Mode=SOLID', 'page_ms   =3000', 'zone_override = ', 'zone_override = Etc/UTC', 'zone_override = Europe/London',
    'text = HELLO WORLD', 'nmea = RMC', 'pps = 1', 'tolerance_time_1ms = 500 # no comment, but atoi stops here', 'BS2 = 200,500', 'bs3 = 1,2',
    'factory_reset = on', 'tc_dump = on', 'a line that says nothing', '= 5', '', 'MODE_UNIX = yes'].join('\r\n');

test('a messy file reads as the clock reads it', () => {
    const s = plain(MESSY);
    assert.equal(s.brightness, '0.5', 'the last line counts');
    assert.equal(s.mode_moon, 'ON');
    assert.equal(s.text, 'HELLOWORLD', 'the clock drops the spaces of a file');
    assert.equal(s.zone_override, 'Etc/UTC', 'a blank zone sets nothing, and a second name is passed over');
    assert.equal(plain('BS2 = 200,500\nBS2 = nothing').bs2, '200,500', 'a point that cannot be read is passed over');
    for (const k of ['bs3', 'factory_reset', 'tc_dump', '']) assert.ok(!(k in s), k + ' is no setting');
    assert.deepEqual(changes(MESSY, TIDY), []);
    assert.deepEqual(changes(TIDY, MESSY), []);
});

test('the power-on values are the firmware\'s', () => {
    const src = readFileSync(new URL('../emu/firmware/mk4-time/Core/Src/main_parts/config.h', import.meta.url), 'utf8');
    const table = src.slice(src.indexOf('cfg_defaults[] = {'), src.indexOf('#ifdef NONCOMPLIANT_DATE_MODES', src.indexOf('cfg_defaults[] = {')));
    const rows = [...table.matchAll(/\{"(\w+)",\s*(?:"([^"]*)"|NULL)\}/g)].map((m) => [m[1], m[2] ?? null]);
    assert.ok(rows.length > 70, rows.length + ' rows');
    for (const [key, value] of rows) assert.equal(POWER_ON[key], value ?? 'auto', key);   // no value: a zone from the position
    // The rest: what readConfigFile resets itself, and the matrix rate, which the two boards start differently.
    const rest = Object.keys(POWER_ON).filter((k) => !rows.some((r) => r[0] === k));
    assert.deepEqual(rest.sort(), ['MATRIX_FREQUENCY', 'Tolerance_time_100ms', 'Tolerance_time_10ms', 'Tolerance_time_1ms', 'brightness', 'colon_alt_mode', 'colon_mode'].sort());
});

test('the order, the spacing, the comments and the spelling of a file are no changes', () => {
    const shuffled = DEFAULT_CONFIG.split('\n').filter((l) => l && l[0] !== '#').reverse().map((l) => l.replace(/ = enabled/, '=ON').replace(/ = disabled/, '  = 0').toUpperCase().replace('HEARTBEAT', 'heartbeat')).join('\r\n');
    assert.deepEqual(changes(DEFAULT_CONFIG, shuffled), []);
    assert.deepEqual(changes('MODE_UNIX = off\npage_ms = 5500\nTolerance_time_1ms = 1000', ''), [], 'a line with the power-on value');
});

test('one edit is one change, and a line that goes away is one too', () => {
    const edited = TIDY.replace('colon_mode = solid', 'colon_mode = heartbeat');
    assert.deepEqual(changes(TIDY, edited), [{ key: 'colon_mode', from: 'solid', to: 'heartbeat' }]);
    const without = (k) => TIDY.split('\n').filter((l) => !l.startsWith(k)).join('\n');
    assert.deepEqual(changes(TIDY, without('pps')), [{ key: 'pps', from: 'on', to: null }]);
    assert.deepEqual(commandsFor(changes(TIDY, without('pps'))), { send: ['pps = off'], needFile: [] });
    assert.deepEqual(commandsFor(changes(TIDY, without('brightness'))), { send: ['brightness = '], needFile: [] }, 'automatic again');
    assert.deepEqual(commandsFor(changes(TIDY, without('zone'))), { send: ['zone_override = auto'], needFile: [] }, 'a name that is no zone: the clock looks its own up');
    assert.deepEqual(['zone_override = UTC', 'zone_override = auto', ''].map((t) => changes('zone_override = Etc/UTC', t).length + changes('', t).length), [1, 1, 1], 'UTC alone is no zone to it either');
    assert.deepEqual(commandsFor(changes('', 'text = ' + 'X'.repeat(31))), { send: [], needFile: ['text'] }, 'serial would cut it');
    assert.deepEqual(commandsFor(changes('', 'star_max_mag = 3')), { send: [], needFile: ['star_max_mag'] }, 'read at power-on');
    assert.deepEqual(commandsFor(changes('', 'new_thing = 7')), { send: ['new_thing = 7'], needFile: [] }, 'a key of a later firmware');
});

test('a file with no mode on shows ISO 8601, and that counts', () => {
    assert.equal(plain('pps = on').mode_iso8601_std, 'on');
    assert.equal(plain('MODE_ISO8601_STD = off\nMODE_STANDBY = on').mode_iso8601_std, 'on');
    assert.ok(!('mode_iso8601_std' in plain('MODE_MOON = on')));
    assert.deepEqual(changes('', 'MODE_ISO8601_STD = enabled'), []);
    assert.deepEqual(commandsFor(changes('MODE_MOON = on', '')).send, ['MODE_ISO8601_STD = on', 'MODE_MOON = off']);
});

test('modes come last: on before off, and the dark one never as the last of them', () => {
    const { send } = commandsFor(changes('MODE_ISO8601_STD = on\nMODE_MOON = on', 'MODE_UNIX = on\nMODE_STANDBY = on\npps = on\ntc_seed = on\ntc_hse_b = 0.01'));
    assert.deepEqual(send, ['pps = on', 'tc_hse_b = 0.01', 'tc_seed = on', 'MODE_STANDBY = on', 'MODE_UNIX = on', 'MODE_ISO8601_STD = off', 'MODE_MOON = off']);
});

test('brightness', () => {
    assert.equal(brightnessOf('2000').toFixed(3), '0.488');
    assert.equal(brightnessOf('0.5'), 0.5);
    assert.equal(brightnessOf('1'), 1 / 4095);
    assert.equal(brightnessOf('1.0'), 1);
    assert.equal(brightnessOf(''), null);
    assert.equal(brightnessOf('-1'), null);
    assert.equal(brightnessOf('auto'), 0, 'the firmware reads a word as 0, which is dark');
    assert.equal(meaning('brightness', '2047.5'), meaning('brightness', '0.5'));
});

test('laying values over a text changes their lines and no other', () => {
    const t = 'a = 1\r\n#brightness = 0.5\r\ncolon_mode = solid # c\r\nCOLON_MODE=toggle\r\nnmea = all\r\n';
    assert.equal(setLines(t, [['brightness', '2000'], ['colon_mode', 'heartbeat'], ['nmea', null], ['cuckoo', 'trust']]),
        'a = 1\r\nbrightness = 2000\r\ncolon_mode = heartbeat\r\nCOLON_MODE=heartbeat\r\n#nmea = all\r\n\r\ncuckoo = trust\r\n');
    assert.equal(setLines(t, []), t);
    assert.equal(running(DEFAULT_CONFIG), DEFAULT_CONFIG);
    assert.deepEqual(changes(DEFAULT_CONFIG, running(DEFAULT_CONFIG, [['brightness', '1000'], ['MODE_MOON', 'on']])).map((c) => c.key).sort(), ['MODE_MOON', 'brightness']);
});

// ---- the firmware -------------------------------------------------------------------------------
const PEEKS = ['pps', 'nmea', 'page_ms', 'text_len', 'fake_longitude', 'fake_latitude', 'countdown_to', 'brightness', 'tolerance_1ms', 'colon_mode', 'zone2_set', 'matrix',
    'BS2_in', 'BS2_out', 'seg_balance', 'colon_balance', 'colon_full_at', 'colon_floor', 'cuckoo', 'tc_learn', 'tc_apply', 'tc_rtc', 'significance_fade', 'tc_t0', 'tc_engage_s',
    'tc_max_ppm', 'tc_hse_b', 'tc_lse_a', 'tc_seed', 'tc_seed_lo', 'tc_persist', 'brightness_report', 'watchdog', 'freq_hold', 'loop_diag', 'config_write', 'zone_gate', 'ms_align',
    ...Object.keys(POWER_ON).filter((k) => /^MODE_/.test(k)).map((k) => 'MODE:' + (k === 'MODE_FIRMWARE_CRC' ? 'MODE_FIRMWARE_CRC_T' : k))];
const state = (c) => Object.fromEntries(PEEKS.map((k) => {
    const v = c.peek(k);
    assert.notEqual(v, -12345, k);
    return [k, Number.isNaN(v) ? 'nan' : k === 'page_ms' && !v ? 5500 : +v.toFixed(6)];   // page_ms 0 is the built-in 5500
}));
async function loaded(text) { const c = await firmware(); c.load(text); return c; }

test('the firmware reads the messy file and the tidy one to the same settings', async () => {
    assert.deepEqual(state(await loaded(MESSY)), state(await loaded(TIDY)));
});

test('after the lines for the changes, the clock runs as if it had loaded the other file', async () => {
    const FULL = TIDY + ['MODE_ISO8601_STD = off', 'MODE_UNIX = on', 'MODE_STANDBY = on', 'MODE_FIRMWARE_CRC = on', 'cuckoo = trust', 'seg_balance = on', 'colon_balance = 80', 'colon_full_at = 1500',
        'colon_floor = 40', 'significance_fade = on', 'tc_learn = on', 'tc_apply = on', 'tc_t0 = 33', 'tc_engage_s = 5', 'tc_max_ppm = 50', 'tc_hse_b = 0.002', 'tc_lse_a = 15.3',
        'tc_seed_lo = 26', 'tc_seed = on', 'freq_hold = on', 'loop_diag = on', 'brightness_report = on', 'watchdog = on', 'fake_longitude = -0.0015', 'fake_latitude = 51.4779',
        'countdown_to = 2030-01-01T00:00:00Z', 'zone2 = +05:30', 'MATRIX_FREQUENCY = 40000', 'config_write = on', 'zone_gate = on', 'ms_align = on'].join('\n') + '\n';
    const files = { DEFAULT_CONFIG, TIDY, FULL, 'one mode': 'MODE_MOON = on\nMATRIX_FREQUENCY = 20000\n', 'no mode': 'MATRIX_FREQUENCY = 20000\n' };
    for (const [a, A] of Object.entries(files)) for (const [b, B] of Object.entries(files)) {
        if (a === b) continue;
        const clock = await loaded(A), { send, needFile } = commandsFor(changes(A, B));
        for (const line of send) clock.serial(line);
        clock.settle();
        const got = state(clock), want = state(await loaded(B));
        if (needFile.includes('MATRIX_FREQUENCY')) delete got.matrix, delete want.matrix;   // see POWER_ON
        assert.deepEqual(got, want, a + ' -> ' + b);
        assert.equal(clock.modeIsOn(), true, a + ' -> ' + b + ': the clock shows a mode that is on');
    }
});
