// The two transports, without a browser: what goes to the clock, and how its lines come back.
import test from 'node:test';
import assert from 'node:assert/strict';
import { fakePort, fakeSocket, frame, newSession, tick } from './fakes.mjs';
import { Clock, BridgeClock } from '../js/serial.js';
import { createRealDevice } from '../js/realdev.js';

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

test('a device that never ends a line does not fill the memory, and the next whole line still arrives', async () => {
    const p = fakePort(), c = new Clock(), lines = [];
    c.addEventListener('line', (e) => lines.push(e.detail));
    await c.connect();
    for (let i = 0; i < 64; i++) { p.bytes('x'.repeat(1024)); await tick(); }       // another device on the port that was picked
    assert.ok(c._buffer.length <= 4096, c._buffer.length + ' characters held');
    p.bytes('\r\n$GNRMC,120000.00,A*00\r\n'); await tick();
    assert.equal(lines.at(-1), '$GNRMC,120000.00,A*00\r\n');
});

test('a port that cannot be closed after it is lost leaves no error behind', async () => {
    const p = fakePort(), c = new Clock(), loose = [], note = (e) => loose.push(String(e));
    process.on('unhandledRejection', note);
    await c.connect();
    p.port.close = async () => { throw new Error('The device has been lost.'); };
    p.unplug(); await tick(20);
    process.off('unhandledRejection', note);
    assert.deepEqual(loose, []);
});

test('a socket that pccd shuts before it has said a word is no connection', async () => {
    const had = globalThis.WebSocket, said = [];
    globalThis.WebSocket = class { constructor() { setTimeout(() => { this.onopen?.({}); this.onclose?.({}); }); } get readyState() { return 3; } send() {} close() {} };
    const c = new BridgeClock();
    c.addEventListener('status', (e) => said.push(e.detail.connected));
    await assert.rejects(c.connect(), /pccd/);
    await tick(450);                                         // the wait for a pccd that sends no greeting is over
    globalThis.WebSocket = had;
    assert.deepEqual([c.ws, said], [null, []]);
});

test('the bridge names the port and passes lines on', async () => {
    const s = fakeSocket(), c = new BridgeClock(), lines = [];
    c.addEventListener('line', (e) => lines.push(e.detail));
    await c.connect();
    s.line('$GNRMC,120000.00,A*00');
    assert.match(c.describe(), /usbmodem1$/);
    assert.equal(lines.at(-1), '$GNRMC,120000.00,A*00\n');
});

test('a fix fills the position, its history and the time', async () => {
    const { S } = await newSession(), rd = createRealDevice({ S }, { replay: true }), at = Date.UTC(2026, 6, 3, 12);
    rd.replayBegin(at);
    for (const l of ['$GNGGA,120000.00,5212.31800,N,00007.30800,E,1,09,0.98,21.0,M,45.3,M,,*7A', '$GNRMC,120000.00,A,5212.31800,N,00007.30800,E,0.03,,030726,,,A*5C']) rd.replayLine(at, l);
    const { lat, lon, ...fix } = S.fix, near = (a, b) => assert.ok(Math.abs(a - b) < 1e-4, `${a}, not ${b}`);
    near(lat, 52.2053); near(lon, 0.1218);
    assert.deepEqual(fix, { valid: true, type: null, sats: 9, alt: 21, hdop: 0.98, pdop: null, vdop: null });
    assert.equal(S.deviceTimeMs, at);
    assert.deepEqual([S.posHist.length, S.dopHist.length, S.fixHist[0].sats], [1, 1, 9]);
    near(S.posHist[0].e, 0); near(S.posHist[0].n, 0);                       // the first fix is the origin
});

test('the clock\'s own lines become readings, and a damaged one changes nothing', async () => {
    const { S } = await newSession(), rd = createRealDevice({ S }, { replay: true });
    rd.replayBegin(1e12);
    const say = (l) => rd.replayLine(1e12, l), broken = (l) => say(l.slice(0, -2) + '00');
    const star = frame('PMSTAR,2,VEGA,754,63,S,M31 ,3541,12,N'), light = frame('PMBRIT,400,666,A,63,256');
    say(star); say(light); say(frame('PMADEV,1767225600,1,512,3,3.2e-11,2.1e-11,1.5e-11')); say(frame('PMHDEV,1767225600,1,512,3,3.0e-11,2.0e-11,1.4e-11'));
    const was = [S.star, S.bright];
    assert.deepEqual(S.star.stars.map((x) => [x.name.trim(), x.secToTransit, x.altDeg, x.dir]), [['VEGA', 754, 63, 'S'], ['M31', 3541, 12, 'N']]);
    assert.deepEqual([S.bright.adc, S.bright.dac, S.bright.src, S.bright.segk, S.bright.colon], [400, 666, 'A', 63, 256]);
    assert.deepEqual([S.stab.adev.taus, S.stab.hdev.kind, S.stab.hist.length], [[1, 2, 4], 'hdev', 2]);
    broken(star.replace('VEGA', 'DEAD')); broken(light);
    assert.deepEqual([S.star, S.bright].map((x, i) => x === was[i]), [true, true]);
});
