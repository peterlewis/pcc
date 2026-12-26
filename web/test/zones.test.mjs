process.env.TZ = 'Asia/Kolkata';          // which a browser calls Asia/Calcutta
import test from 'node:test';
import assert from 'node:assert/strict';
import { clockZone, zoneAt } from '../js/zones.js';
import { nodeEmu } from './fakes.mjs';

test('the clock knows every zone that a browser can name', async () => {
    const names = new Set((await nodeEmu('MODE_ISO8601_STD = on')).zones());
    assert.deepEqual([...Intl.supportedValuesOf('timeZone'), 'UTC', 'GMT'].map(clockZone).filter((z) => !names.has(z)), []);
    assert.deepEqual(['Europe/Kiev', 'Asia/Calcutta', 'Europe/London'].map(clockZone), ['Europe/Kyiv', 'Asia/Kolkata', 'Europe/London']);
});

test('a file that gets lost on its way is fetched once more', async () => {
    for (const times of [1, 9]) {                    // it comes the second time, or never
        const asked = {}, emu = await nodeEmu('MODE_ISO8601_STD = on', (name) => (asked[name] = (asked[name] || 0) + 1) <= times);
        assert.deepEqual(asked, { 'tzrules.bin': 2, 'stars.bin': 2 });
        assert.equal(emu.zones().length > 300, times === 1);
        emu.tick(1500);                              // the date row comes with the first second
        assert.match(emu.frame().dateRow, /^\d{4}-\d\d-\d\d/, 'the clock runs in any case');
    }
});

test('a zone has its offset and its summer time', () => {
    const jan = Date.UTC(2026, 0, 15), jul = Date.UTC(2026, 6, 15), at = (zone, t) => { const z = zoneAt(zone, t); return z && [z.offset / 3600, z.summer]; };
    assert.deepEqual([at('Europe/London', jan), at('Europe/London', jul)], [[0, false], [1, true]]);
    assert.deepEqual([at('America/New_York', jan), at('America/New_York', jul)], [[-5, false], [-4, true]]);
    assert.deepEqual([at('Australia/Sydney', jan), at('Australia/Sydney', jul)], [[11, true], [10, false]]);
    assert.deepEqual([at('Asia/Kolkata', jan), at('America/St_Johns', jan), at('Etc/UTC', jul)], [[5.5, false], [-3.5, false], [0, false]]);
    assert.equal(zoneAt('Nowhere/At_All', jan), null);
});

test('a name that the clock does not have leaves it in its own zone', async () => {
    const own = clockZone(Intl.DateTimeFormat().resolvedOptions().timeZone);
    for (const name of ['auto', 'UTC', 'Europe/Lodnon', 'asia/tokyo']) {
        const emu = await nodeEmu(`MODE_ISO8601_STD = on\nzone_override = ${name}`);
        assert.equal(emu.tz().zone, own, name);
        emu.configLine('zone_override = Etc/UTC');
        assert.equal(emu.tz().zone, 'Etc/UTC');
        emu.configLine('zone_override = ' + name);
        assert.equal(emu.tz().zone, own, name + ' over serial');
    }
});

test('the emulator and the browser agree on a zone', async () => {
    for (const zone of ['Asia/Kolkata', 'America/New_York', 'Pacific/Auckland']) {
        const emu = await nodeEmu(`MODE_ISO8601_STD = on\nzone_override = ${zone}`);
        for (let i = 0; i < 8; i++) emu.tick(250);
        assert.deepEqual([emu.tz().zone, emu.tz().offsetSec], [zone, zoneAt(zone, Date.now()).offset]);
    }
});

test('the emulated clock keeps UTC, whatever zone the computer is in', async () => {
    // This file runs in Asia/Kolkata. The firmware makes its time from the fields of a GPS sentence, and on the real
    // clock that is UTC. In the emulator it was the computer's zone: five and a half hours off here.
    const emu = await nodeEmu('MODE_ISO8601_STD = on\nzone_override = Etc/UTC');
    for (let i = 0; i < 12; i++) emu.tick(250);
    const off = emu.state().now - Date.now() / 1000;
    assert.ok(Math.abs(off) < 60, `the firmware's time is ${Math.round(off)} s from the computer's`);
    const big = emu.frame().time.big.slice(0, 2).join(''), utc = String(new Date(emu.state().now * 1000).getUTCHours()).padStart(2, '0');
    assert.equal(big, utc, 'and the hours on the face are those of UTC');
});

