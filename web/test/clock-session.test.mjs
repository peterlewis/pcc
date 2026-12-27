// What a visit of the app changes on the clock, and what it puts back when it leaves.
import test from 'node:test';
import assert from 'node:assert/strict';
import { frame, fakeBridge, fakePort, gsa, newSession, tick } from './fakes.mjs';
import { ClockSession } from '../js/clock-session.js';
import { createRealDevice } from '../js/realdev.js';

const ALL = [frame('GPGSV,1,1,00'), frame('GNRMC,120000.00,A,5128.67400,N,00000.09000,W,0.0,,231226,,,A')];
const PPS = frame('PMTXTS,1798027200,1,80000000,0,0,31.2,7');
const BRIT = frame('PMBRIT,400,666,A,63,256');
const own = (o) => new Map(Object.entries(o).map(([k, v]) => [k, { key: k, value: v }]));

/// Play `lines` once a second from `from` to `to` (ms), and collect what the app asks for.
function play(s, lines, from, to) {
    const asked = [];
    for (let t = from; t <= to; t += 500) {
        if (t % 1000 === 0) for (const l of lines) s.line(l, t);
        for (const c of s.needs(t)) { asked.push(c); s.sent(c); }
    }
    return asked;
}

test('a clock that already sends everything is asked for nothing', () => {
    const s = new ClockSession();
    assert.deepEqual(play(s, [...ALL, PPS, BRIT], 0, 60000), []);
    assert.deepEqual(s.undo(), []);
});

test('the clock has its time to speak before it is asked, whenever its first line comes', () => {
    for (const first of [200, 900, 3000, 4500]) {
        const s = new ClockSession(), asked = [];
        for (let t = 0; t <= 60000; t += 100) {
            if (t >= first && (t - first) % 1000 === 0) for (const l of [ALL[1], ALL[0], BRIT]) s.line(l, t);
            if (t >= first && (t - first) % 1000 === 900) s.line(PPS, t);
            if (t % 500 === 0) for (const c of s.needs(t)) { asked.push(c); s.sent(c); }
        }
        assert.deepEqual([asked, s.undo()], [[], []], `the first line after ${first} ms`);
    }
});

test('when nothing comes at all for some seconds, that says nothing about the settings', () => {
    for (const gap of [2000, 5000, 6000, 7900]) {
        const s = new ClockSession();
        const asked = [...play(s, [...ALL, PPS, BRIT], 0, 10000), ...play(s, [], 10500, 10000 + gap), ...play(s, [...ALL, PPS, BRIT], Math.ceil((10000 + gap) / 1000) * 1000, 60000)];
        assert.deepEqual([asked, s.undo()], [[], []], gap + ' ms');
    }
});

test('a message that stops alone was switched off, and is off again in the end', () => {
    const s = new ClockSession();
    play(s, [...ALL, PPS, BRIT], 0, 10000);
    assert.deepEqual(play(s, [ALL[1], PPS, BRIT], 11000, 17000), ['nmea = all'], 'the menu of the clock says RMC now');
    assert.deepEqual(s.undo(), ['nmea = rmc']);
});

test('the message level goes back to what it was', () => {
    let s = new ClockSession();
    assert.ok(play(s, [ALL[1], PPS, BRIT], 0, 3000).includes('nmea = all'), 'RMC alone is not enough');
    assert.deepEqual(s.undo(), ['nmea = rmc']);
    s = new ClockSession();
    assert.deepEqual(play(s, [], 0, 6000).sort(), ['brightness_report = on', 'nmea = all', 'pps = on']);
    assert.deepEqual(s.undo(), ['nmea = off', 'brightness_report = off'], 'pps stays: chrony may live on it');
});

const pulse = (n, sec = 0) => frame(`PMTXTS,${n},${1798027200 + sec},1,80000000,79999,0,0,31,7`);

test('the count of pulses says that the clock started again', () => {
    const s = new ClockSession();
    for (const n of [500, 501, 503]) s.line(pulse(n), n * 1000);
    s.line(pulse(3).replace('*', '9*'), 504000);
    assert.equal(s.restarted, false, 'a damaged line says nothing');
    s.line(pulse(3), 504000);
    assert.equal(s.restarted, true);
    const typed = new ClockSession();
    typed.sent('reboot now = 1'); assert.equal(typed.restarted, false);
    typed.sent(' ReBoot '); assert.equal(typed.restarted, true);
});

test('after a lost connection the count says whether it is the same visit', () => {
    // The line comes much later than its pulse: the page slept, and pccd kept it.
    const at = (n, sec) => { const s = new ClockSession(); if (n) s.line(pulse(n, sec), 9e6); return s; };
    const was = at(1000, 100);
    for (const [n, sec, same, what] of [
        [1002, 102, true, 'two seconds later'], [1600, 700, true, 'ten minutes later'], [1400, 700, true, 'some of them without a fix'],
        [90, 200, false, 'it started 90 s ago'], [599, 700, false, 'a restart at once'], [1000, 101, false, 'no pulse more'],
        [1300, 1500, false, 'fewer pulses than seconds: a restart is possible'], [5000, 160, false, 'another clock'], [0, 0, false, 'no pulse'],
    ]) assert.equal(at(n, sec).follows(was), same, what);
    assert.equal(at(1002, 102).follows(at(0, 0)), false);
    const off = at(1000, 100); off.sent('reboot');
    assert.equal(at(1002, 102).follows(off), false);
});

test('a visit that goes on puts back what the lost one changed', () => {
    const was = new ClockSession(), now = new ClockSession();
    play(was, [ALL[1], pulse(9), BRIT], 0, 10000);
    was.sent('text = HELLO'); was.sent('MODE_TEXT = enabled');
    was.startsWith(own({ text: 'HOME' }));
    now.goesOnFrom(was);
    assert.deepEqual(now.undo(), was.undo());
    assert.deepEqual(now.undo(), ['mode_text = disabled', 'nmea = rmc']);
});

test('a request is repeated less and less often, and again after a restart', () => {
    const s = new ClockSession();
    const n = play(s, [], 0, 120000).filter((c) => c === 'nmea = all').length;
    assert.ok(n >= 3 && n <= 5, 'asked ' + n + ' times in two minutes');
    assert.deepEqual(play(s, [...ALL, PPS, BRIT], 121000, 140000), []);
    assert.ok(play(s, [ALL[1]], 141000, 148000).includes('nmea = all'), 'the clock restarted with its own level');
    assert.deepEqual(s.undo().slice(0, 1), ['nmea = off'], 'the level before the first request');
});

test('a receiver without a fix has no pulses, and is asked for them once', () => {
    const s = new ClockSession();
    const noFix = [frame('GPGSV,1,1,00'), frame('GNRMC,120000.00,V,,,,,,,231226,,,N')];
    assert.equal(play(s, [...noFix, BRIT], 0, 300000).filter((c) => c === 'pps = on').length, 1);
    assert.equal(play(s, [...ALL, BRIT], 301000, 304000).filter((c) => c === 'pps = on').length, 1, 'a fix, and no pulse');
});

test('a level set by hand is left alone', () => {
    const s = new ClockSession();
    s.sent('nmea = off');
    assert.ok(!play(s, [PPS, BRIT], 0, 60000).includes('nmea = all'));
    assert.deepEqual(s.undo(), []);
});

test('TEXT and COUNTDOWN go off only when this visit switched them on', () => {
    const s = new ClockSession();
    s.sent('text = BACK AT 5'); s.sent('MODE_TEXT = enabled'); s.sent('mode_countdown = 1');
    assert.deepEqual(s.undo(), ['mode_text = disabled', 'mode_countdown = disabled']);
    s.sent('mode_countdown = 0');
    assert.deepEqual(s.undo(), ['mode_text = disabled']);
});

test('a text that the clock shows by itself comes back', () => {
    const s = new ClockSession();
    s.startsWith(own({ mode_text: 'enabled', text: 'WORKSHOP', countdown_to: '2027-01-01T00:00:00Z' }));
    assert.deepEqual(s.undo(), []);
    s.sent('text = BACK AT 5'); s.sent('mode_text = enabled');
    assert.deepEqual(s.undo(), ['text = WORKSHOP']);
    s.sent('countdown_to = 2030-01-01T00:00:00Z'); s.sent('mode_countdown = enabled');
    assert.deepEqual(s.undo(), ['text = WORKSHOP', 'mode_countdown = disabled']);
});

// ---- the same through the whole connection, on both transports ----

test('a line whose first characters are damaged is no GPS line, so its values are not taken', async (t) => {
    const b = fakeBridge(), S = (await newSession()).S, rd = createRealDevice({ S });
    await rd.connect(); t.after(() => rd.disconnect());
    const at = () => [S.fix.lat, S.fix.lon, S.fix.pdop, S.deviceTimeMs].map((v) => (typeof v === 'number' ? +v.toFixed(4) : v));
    const good = [frame('GNRMC,120000.00,A,5128.67400,N,00000.09000,W,0.0,,241226,,,A,V'), frame('GNGGA,120000.00,5128.67400,N,00000.09000,W,1,12,0.72,46.0,M,45.3,M,,'), gsa(1, [2, 5, 7, 9])];
    for (const l of good) b.line(l);
    const was = at(); assert.equal(was[0], 51.4779);
    // The second character is wrong, and so are the values: the checksum would tell, and it was not asked.
    for (const l of ['$NNRMC,180000.00,A,1128.67400,N,01000.09000,W,0.0,,250926,,,A,V*00', '$NNGGA,180000.00,1128.67400,N,01000.09000,W,1,12,0.72,46.0,M,45.3,M,,*00', '$NNGSA,A,3,02,05,07,09,,,,,,,,,9.5,8.5,7.5,1*00']) b.line(l);
    assert.deepEqual(at(), was);
});

test('over pccd: connect asks only for one-time answers, and leaving sends only the way back', async () => {
    const b = fakeBridge(), S = (await newSession()).S, rd = createRealDevice({ S });
    await rd.connect();
    const lines = setInterval(() => { for (const l of [...ALL, PPS, BRIT]) b.line(l); }, 100);
    await tick(1900);
    assert.deepEqual(b.sent.sort(), ['adev_dump = on', 'hdev_dump = on', 'tc_dump = on']);
    b.sent.length = 0;
    rd.send('text = HI'); rd.send('mode_text = enabled');
    clearInterval(lines);
    await rd.disconnect();
    assert.deepEqual(b.sent, ['text = HI', 'mode_text = enabled', 'mode_text = disabled']);
    assert.equal(S.connected, false);
});

test('a computer that slept has not lost its clock: the silence counts from when the page runs again', async () => {
    const b = fakeBridge(), S = (await newSession()).S, rd = createRealDevice({ S });
    await rd.connect();
    b.line(ALL[1]);
    const at = Date.now();
    for (let s = 1; s <= 3; s++) assert.equal(rd.checkRxStale(at + s * 1000), false);        // the app looks once a second
    const woke = at + 3600e3;                                                              // an hour with the lid closed: nothing ran
    assert.equal(rd.checkRxStale(woke), false, 'the first look after the sleep');
    assert.equal(S.real, true);
    for (let s = 1; s <= 8; s++) assert.equal(rd.checkRxStale(woke + s * 1000), false, 'pccd has 8 s to pass a line on');
    assert.equal(rd.checkRxStale(woke + 9000), true, 'and a clock that stays silent after that is gone');
});

test('a tab in the background, which looks once a minute, still sees that the clock is gone', async () => {
    const b = fakeBridge(), S = (await newSession()).S, rd = createRealDevice({ S });
    await rd.connect();
    b.line(ALL[1]);
    const at = Date.now();
    for (let s = 1; s <= 3; s++) rd.checkRxStale(at + s * 1000);
    assert.equal(rd.checkRxStale(at + 60e3), false, 'the first look after a gap can be a wake');
    assert.equal(rd.checkRxStale(at + 120e3), true, 'the next one, with no line in between, is none');
    assert.equal(S.real, false);
});

test('a lost connection sends nothing', async () => {
    const b = fakeBridge(), S = (await newSession()).S, rd = createRealDevice({ S });
    await rd.connect();
    rd.send('mode_text = enabled');
    b.line(ALL[1]);
    b.sent.length = 0;
    assert.equal(rd.checkRxStale(Date.now() + 9000), true, 'eight seconds without a line');
    await tick(20);
    assert.deepEqual(b.sent, []);
    assert.equal(S.real, false);
});

test('pccd says when it could not write a command to the clock: the log shows it, and it is no line of the clock', async () => {
    const b = fakeBridge(), S = (await newSession()).S, rd = createRealDevice({ S });
    await rd.connect();
    b.line(ALL[1]);
    const at = Date.now();
    await tick(60);
    b.line('pccd:command not-sent mode = 3');
    const row = S.nmeaLog.at(-1);
    assert.deepEqual([row.dir, row.err, row.text], ['tx', true, 'mode = 3 not sent. pccd cannot write to the clock.']);
    b.line('pccd:command sent-again 4');
    assert.equal(S.nmeaLog.at(-1).text, 'pccd writes to the clock again. Commands not sent: 4.');
    assert.equal(rd.checkRxStale(at + 8010), true, 'the clock said nothing for 8 s: what pccd says does not count');
});

test('over Web Serial: the time in the list of ports does not count', async () => {
    fakeBridge({ running: false });
    const p = fakePort(), S = (await newSession()).S, rd = createRealDevice({ S }), pick = navigator.serial.requestPort;
    navigator.serial.requestPort = async () => { await tick(2000); return pick(); };       // the person reads the list
    await rd.connect();
    await tick(700);
    const lines = setInterval(() => { for (const l of [...ALL, PPS, BRIT]) p.line(l); }, 100);
    await tick(1500);
    p.sent.length = 0;
    await rd.disconnect(); clearInterval(lines);
    assert.deepEqual(p.sent, []);
});

test('over Web Serial: the clock gets its own level back', async () => {
    fakeBridge({ running: false });
    const p = fakePort(), S = (await newSession()).S, rd = createRealDevice({ S });
    await rd.connect();
    const lines = setInterval(() => { p.line(ALL[1]); p.line(BRIT); p.line(PPS); }, 100);
    await tick(2100);
    clearInterval(lines);
    assert.ok(p.sent.includes('nmea = all'));
    p.sent.length = 0;
    await rd.disconnect();
    assert.deepEqual(p.sent, ['nmea = rmc']);
});
