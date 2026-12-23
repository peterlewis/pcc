// When the app connects by itself, and how it comes back after a lost connection.
import test from 'node:test';
import assert from 'node:assert/strict';
import { frame, fakeBridge, fakePort, newSession, tick } from './fakes.mjs';
import { retryDelay, shouldConnect } from '../js/reconnect.js';
import { createRealDevice } from '../js/realdev.js';

const RMC = frame('GNRMC,120000.00,A,5128.67400,N,00000.09000,W,0.0,,231226,,,A');

test('retries come after 1, 2, 4, 8 and then every 15 seconds', () => {
    assert.deepEqual([0, 1, 2, 3, 4, 9].map(retryDelay), [1000, 2000, 4000, 8000, 15000, 15000]);
});

test('the app connects by itself only where that surprises nobody', () => {
    const base = { ownPage: true, device: true, left: false, lost: false, sim: false, connected: false, busy: false };
    const yes = (o) => shouldConnect({ ...base, ...o });
    assert.equal(yes({}), true, 'the page that pccd serves, with a clock');
    assert.equal(yes({ ownPage: false }), false, 'any other page waits for CONNECT');
    assert.equal(yes({ ownPage: false, lost: true }), true, 'any page comes back after a drop');
    assert.equal(yes({ device: false }), false, 'no clock');
    assert.equal(yes({ left: true }), false, 'the person pressed DISCONNECT');
    assert.equal(yes({ left: true, lost: true }), false);
    assert.equal(yes({ sim: true }), false, 'a simulation runs');
    assert.equal(yes({ connected: true }), false);
    assert.equal(yes({ busy: true }), false, 'an update, REVIEW or another attempt');
});

test('over pccd: a drop is reported once, and the app comes back when the clock does', async () => {
    const b = fakeBridge(), S = (await newSession()).S, rd = createRealDevice({ S }), drops = [];
    rd.setDropHandler((why) => drops.push(why));
    await rd.connect();
    b.line(RMC);
    b.plugged = false;                                // unplugged: pccd keeps the socket open, and the port's name
    assert.equal(rd.checkRxStale(Date.now() + 9000), true);
    await tick(20);
    assert.equal(drops.length, 1);
    assert.equal(S.connected, false);
    const opened = b.sockets.length;
    await assert.rejects(rd.connect({ quiet: true }), /no clock/i);
    assert.equal(b.sockets.length, opened, 'no socket for a clock that is not there');
    b.plugged = true; b.device = '/dev/cu.usbmodem2';
    await rd.connect({ quiet: true });
    assert.equal(S.real, true);
    assert.match(S.portLabel, /usbmodem2/);
    b.drop();                                         // pccd itself restarts
    assert.equal(drops.length, 2);
    await rd.connect({ quiet: true });
    await rd.disconnect();
    assert.equal(drops.length, 2, 'DISCONNECT is not a drop');
});

test('CONNECT without a clock says so', async () => {
    const b = fakeBridge({ device: '' });             // pccd has not seen a clock since it started
    const rd = createRealDevice({ S: (await newSession()).S });
    await assert.rejects(rd.connect(), (e) => e.noClock === true);
    b.device = '/dev/cu.usbmodem1'; b.plugged = false;
    await assert.rejects(rd.connect(), (e) => e.noClock === true);
});

test('over Web Serial: the same clock comes back without the picker', async () => {
    fakeBridge({ running: false });
    const p = fakePort(), S = (await newSession()).S, rd = createRealDevice({ S }), drops = [];
    rd.setDropHandler((why) => drops.push(why));
    await rd.connect();
    assert.equal(p.picks, 1);
    p.granted = false;                                // an unplugged port is not in the list
    p.unplug();
    await tick(5);
    assert.equal(drops.length, 1);
    await assert.rejects(rd.connect({ quiet: true }), /no clock/i);
    p.granted = true;
    await rd.connect({ quiet: true });
    assert.equal(S.real, true);
    assert.equal(p.picks, 1, 'the picker did not open again');
    await rd.disconnect();
});

test('another device on USB is not taken for the clock', async () => {
    fakeBridge({ running: false });
    let p = fakePort();
    const rd = createRealDevice({ S: (await newSession()).S });
    await rd.connect();
    p.unplug();
    p = fakePort({ usbVendorId: 0x2341, usbProductId: 0x0043, granted: true });
    await assert.rejects(rd.connect({ quiet: true }), /no clock/i);
    assert.equal(p.opens, 0);
});
