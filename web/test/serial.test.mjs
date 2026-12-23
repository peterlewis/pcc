// The two transports, without a browser: what goes to the clock, and how its lines come back.
import test from 'node:test';
import assert from 'node:assert/strict';
import { fakePort, fakeSocket, tick } from './fakes.mjs';
import { Clock, BridgeClock } from '../js/serial.js?v=24';
import { createRealDevice } from '../js/realdev.js?v=122';

test('a command goes out as one clean line', async () => {
    const p = fakePort(), c = new Clock();
    await c.connect();
    p.sent.length = 0;
    c.send('a\u0007b = 1\r\nreboot');          // control characters cannot start a second command
    await tick();
    assert.deepEqual(p.sent, ['ab = 1reboot']);
});

test('a line that comes in two parts arrives once and whole', async () => {
    const p = fakePort(), c = new Clock(), lines = [];
    c.addEventListener('line', (e) => lines.push(e.detail));
    await c.connect();
    p.bytes('$GNRMC,1200'); await tick(); p.bytes('00.00,A*00\r\n$GN'); await tick();
    assert.deepEqual(lines, ['$GNRMC,120000.00,A*00\r\n']);
});

test('the bridge names the port and passes lines on', async () => {
    const s = fakeSocket(), c = new BridgeClock(), lines = [];
    c.addEventListener('line', (e) => lines.push(e.detail));
    await c.connect();
    s.line('$GNRMC,120000.00,A*00');
    assert.match(c.describe(), /usbmodem1$/);
    assert.equal(lines.at(-1), '$GNRMC,120000.00,A*00\n');
});

test('the receiver code passes its own checks', () => {
    const r = createRealDevice({ S: { nmeaLog: [] } }).selfTest();
    const bad = (r.checks || []).filter((c) => !c.ok);
    assert.deepEqual(bad, []);
    assert.ok(r.checks.length > 10);
});
