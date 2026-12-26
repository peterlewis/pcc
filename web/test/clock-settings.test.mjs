// The app reads a config.txt as the clock does, and sends only what differs. The last tests put both to the
// firmware itself (emu/clock-fw.mjs, compiled from the clock's source).
process.env.TZ = 'UTC';                          // the emulator's mktime follows the host zone
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { firmware } from './fakes.mjs';
import { DEFAULT_CONFIG } from '../js/default-config.js';
import { brightnessOf, changes, commandsFor, fromBytes, meaning, POWER_ON, readSettings, running, setLines, showable, toBytes, withEnds } from '../js/clock-settings.js';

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
    assert.deepEqual(['auto', 'on', 'nan', '4096'].map(brightnessOf), [null, null, null, null], 'no number: the sensor sets it');
    assert.deepEqual(['.5', '0.', '1.', '+0.5'].map(brightnessOf), [0.5, 0, 1, 0.5], 'any number up to 1 with a point in it is a fraction');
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

test('a comment about a setting is no switched-off setting', () => {
    const on = 'MODE_ISO8601_STD = on\r\n';
    for (const note of ['# brightness = 0.5 is good at night, 0.8 in summer', '#brightness = 0.5 (night)', '; brightness = see the manual'])
        assert.equal(setLines(on + note + '\r\n', [['brightness', '0.7']]), on + note + '\r\n\r\nbrightness = 0.7\r\n');
    for (const off of ['#BS2 = 0.1, 0.2', '# BS2=0.1,0.2', ';BS2 ='])
        assert.equal(setLines(on + off + '\r\n', [['BS2', '0,1']]).replace(/ ?= ?/g, '='), 'MODE_ISO8601_STD=on\r\nBS2=0,1\r\n');
});

test('each line keeps its own line end', () => {
    const t = 'a = 1\nnmea = all\r\n# two\npage_ms = 3000\n# end';
    assert.equal(setLines(t, [['nmea', 'rmc'], ['page_ms', '5000']]), 'a = 1\nnmea = rmc\r\n# two\npage_ms = 5000\n# end');
    assert.equal(setLines(t, [['cuckoo', 'trust']]), t + '\r\n\r\ncuckoo = trust\r\n');
    const box = t.replace(/\r/g, '');                                     // what a text box holds
    assert.equal(withEnds(box, t), t);
    assert.equal(withEnds(box.replace('3000', '5000').replace('a = 1', 'a = 2'), t), t.replace('3000', '5000').replace('a = 1', 'a = 2'));
    assert.equal(withEnds(box.replace('# two\n', ''), t), t.replace('# two\n', ''));
    assert.equal(withEnds(box.replace('# two', '# two\nnew = 1'), t), t.replace('# two\n', '# two\nnew = 1\r\n'), 'a new line has the end that the file has');
    assert.equal(withEnds('', t), '');
    assert.equal(withEnds(box, ''), box);
});

test('a text line for the display has plain letters, and the rest of the file stays', () => {
    const t = '# Zürich\r\nTe xt = Grüße, “É” – 21°\r\nzone2 = Europe/Zürich\r\ntext=ok\n';
    assert.equal(showable(t), '# Zürich\r\nTe xt = Grue, "E" - 21\r\nzone2 = Europe/Zürich\r\ntext=ok\n');
    assert.equal(showable(DEFAULT_CONFIG), DEFAULT_CONFIG);
});

test('the bytes of a file come back as they were, whatever they are', () => {
    const all = Uint8Array.from({ length: 256 }, (_, i) => i), utf8 = new TextEncoder().encode('\ufeff# 21°C – Zürich\r\n');
    for (const b of [all, utf8, new Uint8Array(0)]) { const { text, bytewise } = fromBytes(b); assert.deepEqual(toBytes(text, bytewise), b); }
    assert.deepEqual([fromBytes(utf8), fromBytes(Uint8Array.of(0x32, 0x31, 0xb0, 0x43))], [{ text: '\ufeff# 21°C – Zürich\r\n', bytewise: false }, { text: '21°C', bytewise: true }]);
    assert.deepEqual(toBytes('21°Ω', true), new TextEncoder().encode('21°Ω'), 'a letter that has no byte of its own');
});

// ---- the firmware -------------------------------------------------------------------------------
const PEEKS = ['pps', 'nmea', 'page_ms', 'text_len', 'fake_longitude', 'fake_latitude', 'fake_position', 'countdown_to', 'brightness', 'tolerance_1ms', 'colon_mode', 'zone2_set', 'matrix',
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

test('values that the clock does not expect mean to the app what they mean to the firmware', async () => {
    const same = async (key, values, peek, want) => { for (const v of values) { const c = await loaded(`${key} = ${v}\n`); assert.equal(c.peek(peek), want(meaning(key, v)), `${key} = ${v}`); } };
    await same('brightness', ['auto', '.5', '0.', '1.', '1', '0', '2000', '4096', '-1', 'nan', '50%'], 'brightness', (m) => (m == null ? -1 : Math.fround(4095 - Math.fround(m * 4095))));
    await same('countdown_to', ['2030-01-01', '2028-2-29T12:00:00Z', '2026-13-01', '2026-12-32', '2026-0-10', '1969-1-1', '10000-1-1', '2025-1-1T24:00:00Z', '2025-1-1T25:00:00Z', '2025-1-1T0:60:00Z', 'soon'], 'countdown_to', (m) => (m === undefined ? 0 : m / 1000 - 1));
    for (const [lat, lon] of [['51.4779', '0'], ['0', '32.5'], ['0', '0'], ['91', '10'], ['10', '181'], ['x', '10'], ['-90', '-180']]) {
        const c = await loaded(`fake_latitude = ${lat}\nfake_longitude = ${lon}\n`), [a, b] = [meaning('fake_latitude', lat), meaning('fake_longitude', lon)];
        assert.deepEqual([c.peek('fake_position'), a == null, b == null], [+(a != null && b != null && (a !== 0 || b !== 0)), c.peek('fake_latitude') === 0 && lat !== '0', c.peek('fake_longitude') === 0 && lon !== '0'], `${lat}, ${lon}`);
        if (c.peek('fake_position')) assert.deepEqual([c.peek('latitude'), c.peek('longitude')], [Math.fround(a), Math.fround(b)], `${lat}, ${lon}`);
    }
});

test('after the lines for the changes, the clock runs as if it had loaded the other file', async () => {
    const FULL = TIDY + ['MODE_ISO8601_STD = off', 'MODE_UNIX = on', 'MODE_STANDBY = on', 'MODE_FIRMWARE_CRC = on', 'cuckoo = trust', 'seg_balance = on', 'colon_balance = 80', 'colon_full_at = 1500',
        'colon_floor = 40', 'significance_fade = on', 'tc_learn = on', 'tc_apply = on', 'tc_t0 = 33', 'tc_engage_s = 5', 'tc_max_ppm = 50', 'tc_hse_b = 0.002', 'tc_lse_a = 15.3',
        'tc_seed_lo = 26', 'tc_seed = on', 'freq_hold = on', 'loop_diag = on', 'brightness_report = on', 'watchdog = on', 'fake_longitude = -0.0015', 'fake_latitude = 51.4779',
        'countdown_to = 2030-01-01T00:00:00Z', 'zone2 = +05:30', 'MATRIX_FREQUENCY = 40000', 'config_write = on', 'zone_gate = on', 'ms_align = on'].join('\n') + '\n';
    const files = { DEFAULT_CONFIG, TIDY, FULL, 'one mode': 'MODE_MOON = on\nMATRIX_FREQUENCY = 20000\n', 'half a position': 'fake_latitude = 10\nMATRIX_FREQUENCY = 20000\n', 'no mode': 'MATRIX_FREQUENCY = 20000\n' };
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
