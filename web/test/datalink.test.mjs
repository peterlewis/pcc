// DATALINK: what the page sends to a Timex Datalink watch, and what the watch would store. The room is not on the
// page yet (DATALINK_SHOW); here it is.
process.env.TZ = 'America/New_York';
import test from 'node:test';
import assert from 'node:assert/strict';
import { inside, setTime, startApp, until } from './app.mjs';
import { all, control, enter, has, one, press, pressOn, room, show, words } from './markup.mjs';
import { flash, line, packets, seconds, START } from '../js/datalink/transmission.js';

const NOW = Date.UTC(2026, 6, 15, 2, 5, 7);      // the evening before in New York
async function datalink(t) {
    setTime(NOW); t.after(() => setTime(null));
    const app = inside(await startApp({ pccd: false }));
    Object.defineProperty(app, 'DATALINK_SHOW', { get: () => true });
    app.go('datalink');
    return app;
}
const section = (app, title) => all(room(app, 'datalink'), '.mod').find((m) => words(one(m, 'h2')) === title);
const rows = (app, title) => Object.fromEntries(all(section(app, title), '.row').map((r) => [words(one(r, '.row__k')), words(one(r, '.row__v'))]));

test('the room is not on the page yet', async () => {
    const app = inside(await startApp({ pccd: false }));
    app.go('datalink');
    assert.equal(all(show(app), 'nav')[0] && /DATALINK/.test(words(one(show(app), '.rail'))), false);
    assert.equal(app.rv().sec_datalink, false);
});

test('the watch gets the time that the page shows, in its zone', async (t) => {
    const app = await datalink(t);
    assert.deepEqual(rows(app, 'What the watch stores'), { Time: '22:05:07, 24 h', Date: '2026-07-14', Zone: 'TZ1', Alarm: 'not sent', 'Hourly chime': 'not sent', 'Button beep': 'not sent' });
    pressOn(app, 'datalink', '12 h');
    enter(app, 'datalink', 'Zone', 'ny');
    assert.deepEqual([rows(app, 'What the watch stores').Time, rows(app, 'What the watch stores').Zone], ['22:05:07, 12 h', 'NY']);
    pressOn(app, 'datalink', 'Set the time');
    assert.deepEqual([rows(app, 'What the watch stores').Time, rows(app, 'What the watch stores').Date], ['not sent', 'not sent']);
    assert.equal(has(control(app, 'datalink', 'Zone'), 'disabled'), true);
});

test('an alarm and the sounds go to the watch only when they are on', async (t) => {
    const app = await datalink(t), bytes = () => parseInt(words(one(section(app, 'What is sent'), '.mod__stat')), 10);
    const was = bytes();
    pressOn(app, 'datalink', 'Set an alarm');
    enter(app, 'datalink', 'At', '06:45');
    enter(app, 'datalink', 'At', '');                          // half a time is none
    enter(app, 'datalink', 'Label', 'Tea & cake');              // eight characters at most
    assert.equal(rows(app, 'What the watch stores').Alarm, '06:45 TEA & CA');
    pressOn(app, 'datalink', 'It sounds');
    assert.equal(rows(app, 'What the watch stores').Alarm, '06:45 TEA & CA, silent');
    pressOn(app, 'datalink', 'Set the sounds');
    pressOn(app, 'datalink', 'Hourly chime');
    assert.deepEqual([rows(app, 'What the watch stores')['Hourly chime'], rows(app, 'What the watch stores')['Button beep']], ['on', 'off']);
    assert.ok(bytes() > was);
});

test('what is sent is counted from the bytes', () => {
    const list = packets({ ...START }, new Date(NOW)), n = list.flat().length;
    assert.equal(seconds(list), n * 0.025 + list.length * 0.25);
    assert.deepEqual(list.map((p) => line(p).slice(0, 26)), ['SYNC    78  55 × 300  aa ×', 'START   07 20 00 00 03 01 ', 'TIME    11 32 01 07 02 05 ', 'END     04 21 d8 c2']);
});

test('the panel shows each byte as light, until the last one or until it is stopped', async (t) => {
    const seen = [], halves = [];
    await new Promise((done) => flash([0xA0, 0x01], { every: 1, on: (v) => halves.push(+v), sent: (n) => seen.push(n), done }));
    assert.deepEqual(seen, [1, 2]);
    assert.equal(halves.slice(0, 16).join(''), '1001100101010101');        // each bit changes in its middle
    const app = await datalink(t), panel = () => section(app, 'Flashes');
    assert.match(words(panel()), /flashes fast/);
    press(app, 'datalink', 'Show the flashes');
    await until(() => app.state.flashed > 0, 'a byte is out');
    assert.match(words(panel()), /1 of \d+ bytes/i);
    press(app, 'datalink', 'Stop');
    assert.equal(app.state.flashed, null);
    press(app, 'datalink', 'Show the flashes');
    app.go('timing');
    assert.equal(app.state.flashed, null);
});
