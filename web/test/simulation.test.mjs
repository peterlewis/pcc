// The simulation is one simulated clock. What it sends over USB goes through the parser of a real clock, its receiver
// hears the satellites that are up at the time, and its crystals do what a real clock's do.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { readout, second, setTime, startApp } from './app.mjs';
import { room, words } from './markup.mjs';
import { gpsOrbits, tick } from './fakes.mjs';
import { oadev } from '../emu/phase1/adev_ref.mjs';

process.env.TZ = 'Europe/London';
const START = Date.UTC(2026, 11, 24, 12, 0, 0);

/// The app with a simulation that has just been started. `go(n)`: n seconds later.
async function simulation({ orbits = true, ...opts } = {}) {
    setTime(START);
    const local = orbits ? { 'pcc.tle.gps-ops': JSON.stringify({ t: START, txt: gpsOrbits(START) }) } : {};
    const app = await startApp({ clock: false, left: true, local, ...opts });
    app.setSim(true);
    let now = START;
    const go = (n) => { for (let i = 0; i < n; i++) { setTime(now += 1000); app.frame(1000); app.onTick(); } };
    return { app, go, S: app.session.S, sec: () => now / 1000 };
}
const sigma = (v) => { const m = v.reduce((a, b) => a + b, 0) / v.length; return Math.sqrt(v.reduce((a, b) => a + (b - m) ** 2, 0) / v.length); };
const firstFix = (app) => app.rv().posRows.find((r) => r.k === 'First fix after connecting').v;
const sentences = (S, kind) => S.nmeaLog.map((l) => l.text).filter((l) => l.slice(3, 6) === kind || l.startsWith(kind));
const heardIn = (lines) => new Set(lines.flatMap((l) => l.split('*')[0].split(',').slice(4).reduce((a, v, i, f) => (i % 4 === 0 && f[i + 3] !== undefined ? [...a, 'G' + v] : a), [])));

test('it starts like a clock that was switched on: searching first, then locked, and everything says the same', async (t) => {
    t.after(() => setTime(null));
    const { app, go, S } = await simulation();
    const shown = () => { const rv = app.rv(); return [rv.connState, rv.cFix, rv.fFix, ...readout(app, 'Holdover').slice(1), app.emu.precision().hadPps]; };
    go(3);
    assert.deepEqual(shown(), ['NO FIX', 'NO FIX', 'NO FIX', 'NO PULSE YET', 'absent', false]);
    assert.match(app.rv().connSub, /^SIMULATION/);
    assert.equal(firstFix(app), '—');
    go(3);
    const few = S.sats.length;
    go(6);
    assert.deepEqual(shown(), ['LOCKED', '3D · HDOP ' + S.fix.hdop.toFixed(2), '3D FIX', 'GPS DISCIPLINED', 'sim', true]);
    assert.ok(few > 0 && few < S.sats.length, `the satellites come one after the other: ${few}, then ${S.sats.length}`);
    assert.match(firstFix(app), /^[678] s$/, 'the time to the first fix is measured');
    assert.equal(app.rv().rkFresh, 'live');
});

test('the sky, the charts, the sentences and the firmware have the same satellites', async (t) => {
    t.after(() => setTime(null));
    const { app, go, S, sec } = await simulation();
    go(25);
    const keys = S.sats.map((s) => s.key).sort(), used = S.sats.filter((s) => s.used).length;
    assert.ok(keys.length >= 6 && keys.every((k) => /^G(0[1-9]|1\d|2[0-4])$/.test(k)), 'GPS satellites that have an orbit: ' + keys);
    assert.deepEqual([...heardIn(sentences(S, 'GSV').slice(-Math.ceil(keys.length / 4)))].sort(), keys, 'the last list of the receiver');
    assert.equal(app.rv().cSats, `${used} / ${S.sats.filter((s) => s.visible).length}`);
    assert.ok(used >= 5 && used <= 12, used + ' satellites used');
    for (const map of [S.trails, S.cn0Hist, S.gtrails]) assert.ok([...map.keys()].every((k) => /^G(0[1-9]|1\d|2[0-4])$/.test(k)), 'no satellite from another sky');
    const [s] = S.sats.filter((x) => x.el > 40), h = S.cn0Hist.get(s.key), start = START / 1000;
    assert.ok(h[0].t < start - 1500 && h.at(-1).t > sec() - 6, 'a satellite that is high up has its half hour before the start, and goes on');
    assert.ok(Math.abs(h.filter((p) => p.t < start).at(-1).v - h.filter((p) => p.t > start + 6)[0].v) <= 5, 'without a step at the start');
    assert.ok(S.posHist.length > 1500 && S.posHist.every((p) => Math.hypot(p.e, p.n) < 12), 'the position wanders by metres');
    assert.equal(S.obsUserSet, false);
});

test('each room marks a simulation as one', async (t) => {
    t.after(() => setTime(null));
    const { app, go } = await simulation();
    go(12);
    const rv = app.rv();
    assert.deepEqual(['Satellites', 'Fix age', 'PPS edges', 'Significant to', 'Stream'].map((k) => readout(app, k)[2]), Array(5).fill('sim'), 'amber readouts in every room');
    assert.deepEqual([rv.fFixSt, rv.ppsState, rv.ppsBanner], ['sim', 'sim', 'SIMULATED PULSES']);
    assert.ok(Object.entries(rv).every(([k, v]) => typeof v !== 'string' || !/\bLIVE\b/.test(v) || k === 'hwJsonStatus'), 'nothing is called live');
    assert.doesNotMatch(readFileSync(new URL('../index.html', import.meta.url), 'utf8'), />LIVE</);
});

test('the counts of the session start with it', async (t) => {
    t.after(() => setTime(null));
    const { app, go, S } = await simulation();
    go(20);
    assert.equal(S.t0, START / 1000);
    assert.equal(S.passes, S.sats.filter((s) => s.cn0 != null).length);
    assert.ok(S.obsCount <= 5 * S.sats.length, 'observations of these 20 s: ' + S.obsCount);
    assert.equal(app.rv().tSeq !== '—' && Number(app.rv().tSeq) < 20, true, 'the pulses since the clock was switched on');
    assert.match(app.rv().sesItems[0].size, /^15\d\d rows, \d+ KB$/, 'and a file has the half hour before it too');
});

test('without orbits there are no satellites, and their number is a dash', async (t) => {
    t.after(() => setTime(null));
    const { app, go, S } = await simulation({ orbits: false });
    go(12);
    const rv = app.rv();
    assert.deepEqual([rv.connState, rv.cSats, rv.fSatsUV, ...readout(app, 'Satellites'), readout(app, 'Fix')[1], S.sats.length], ['LOCKED', '— / —', '— / —', '—', 'NOT GIVEN', 'absent', 'SATS NOT GIVEN', 0]);
    assert.match(words(room(app, 'satellites')), /No orbits from CelesTrak, so this simulation has no satellites\./);
    assert.equal(rv.fHdop, '—');
    assert.ok(S.fixHist.at(-1).sats === null && S.fixHist.at(-1).type === 3);
});

test('GPS SIGNAL off takes the fix, the satellites and the pulses away everywhere, and on brings them back', async (t) => {
    t.after(() => setTime(null));
    const { app, go, S } = await simulation();
    go(12);
    app.rv().onGpsSignal(); go(8);
    let rv = app.rv();
    assert.deepEqual([rv.connState, rv.fFix, S.sats.length, ...readout(app, 'Holdover').slice(1), app.emu.state().signal], ['NO FIX', 'NO FIX', 0, 'RUNS FREE', 'stale', false]);
    assert.ok(sentences(S, 'RMC').at(-1).split(',')[2] === 'V' && sentences(S, 'RMC').at(-1).split(',')[3] === '', 'the receiver knows the time and no position');
    const dropped = S.pps.dropped;
    app.rv().onGpsSignal(); go(8);
    rv = app.rv();
    assert.deepEqual([rv.connState, readout(app, 'Holdover')[2]], ['LOCKED', 'sim']);
    assert.equal(S.pps.dropped, dropped, 'the clock counts pulses: those that did not come are not lost ones');
});

test('its pulses and its 32 kHz crystal do what a real clock\'s do', async (t) => {
    t.after(() => setTime(null));
    const { S, go } = await simulation();
    go(90);
    const us = S.pps.list.map((p) => p.us), mean = us.reduce((a, b) => a + b, 0) / us.length;
    assert.ok(us.length > 1600);
    assert.ok(mean > -3.2 && mean < -2.95, 'mean ' + mean);                       // a real clock: −3.08 µs, 37 ns, up to 0.3 µs apart
    assert.ok(sigma(us) > 0.029 && sigma(us) < 0.045, 'sigma ' + sigma(us));
    assert.ok(us.every((v) => Math.abs(v / 0.0125 - Math.round(v / 0.0125)) < 1e-3 && Math.abs(v - mean) < 0.4), 'steps of 12.5 ns');
    const { samples, tempHist } = S.pps;
    assert.ok(samples.length >= 23, samples.length + ' calibrations');
    const apart = samples.slice(1).map((s, i) => s.t - samples[i].t).filter((d) => d > 0);
    assert.ok(apart.filter((d) => d === 64).length >= apart.length - 1, 'one every 64 s: ' + apart);
    assert.ok(samples.every((s) => s.ppm > 15 && s.ppm < 21), 'ppm ' + samples.map((s) => s.ppm.toFixed(1)));
    assert.ok(tempHist.every((p) => Number.isInteger(p.temp) && p.temp > 18 && p.temp < 32), 'whole degrees');
});

test('one feeder: the ladder on TIMING is the firmware\'s, from the pulses that the charts show', async (t) => {
    t.after(() => setTime(null));
    const { app, S, go } = await simulation();
    go(150);
    const L = app.adevData();
    assert.ok(L === S.stab && L.adev && L.hdev, 'it comes as $PMADEV and $PMHDEV');
    // The same phases, from the charts: each reading is how much longer a second was than the crystal's count.
    let x = 0; const own = S.pps.list.filter((p) => p.t > START / 1000).map((p) => (x += p.us * 1e-6));
    for (const [i, tau] of L.adev.taus.entries()) {
        if (tau > 16) continue;
        const theirs = L.adev.sigmas[i], ours = oadev(own, 1, tau);
        assert.ok(Math.abs(theirs / ours - 1) < 0.35, `tau ${tau}: ${theirs} and ${ours}`);
    }
    assert.ok(L.adev.sigmas[0] > 2.5e-8 && L.adev.sigmas[0] < 7e-8, 'as a real clock at 1 s: ' + L.adev.sigmas[0]);
});

test('a download holds one source and has it in its name', async (t) => {
    t.after(() => setTime(null));
    const { app, go } = await simulation({ orbits: false });
    go(10);
    const files = []; app.dl = (name, type, text) => files.push([name, text]);
    const all = () => { files.length = 0; for (const r of app.rv().sesItems) r.save(); return Object.fromEntries(files); };
    let got = all();
    assert.deepEqual(Object.keys(got), ['pcc-simulation.csv', 'pcc-simulation.json', 'pcc-simulation.gpx', 'pcc-simulation-sats.csv', 'pcc-simulation.nmea']);
    assert.equal(JSON.parse(got['pcc-simulation.json']).source, 'simulation');
    assert.match(got['pcc-simulation.gpx'], /<name>PCC simulation<\/name>/);
    assert.ok(got['pcc-simulation.nmea'].split('\n').every((l) => /^\$(G|PM)/.test(l)), 'sentences, and no notes of the app');
    assert.ok(got['pcc-simulation.nmea'].length > 500);
    const [head, row] = got['pcc-simulation.csv'].split('\n').map((l) => l.split(','));
    assert.deepEqual(['hdop', 'pdop', 'vdop', 'sats'].map((k) => row[head.indexOf(k)]), ['', '', '', ''], 'what is not known stays empty');
    app.setSim(false);
    got = all();
    assert.ok(got['pcc-simulation.nmea'].length > 500, 'the lines are still in the monitor, and still a simulation\'s');
});

test('after CONNECT nothing of the simulation is left', async (t) => {
    t.after(() => setTime(null));
    const { app, go, S, sec } = await simulation({ clock: true, files: { 'config.txt': 'MODE_ISO8601_STD = enabled\n' } });
    go(12);
    app.rv().onConnectReal();
    for (let i = 0; i < 100 && app.appMode() !== 'connected'; i++) await tick(10);
    assert.equal(app.appMode(), 'connected');
    for (let i = 1; i <= 3; i++) { for (const l of second(sec() + i, { lat: 48.8584, lon: 2.2945 })) app.bridge.line(l); app.frame(1000); }
    assert.ok(sentences(S, 'RMC').length === 3 && !S.nmeaLog.some((l) => /SIMULATION/.test(l.text)), 'the monitor has the clock\'s lines');
    assert.deepEqual([S.posHist.length <= 3, S.trails.size, S.pps.list.length <= 3, S.stab, S.star], [true, 0, true, null, null]);
    const files = []; app.dl = (name, type, text) => files.push([name, text]);
    for (const name of ['NMEA', 'SESSION JSON']) app.rv().sesItems.find((r) => r.name === name).save();
    assert.equal(files[0][0], 'pcc-clock.nmea'); assert.equal(JSON.parse(files[1][1]).source, 'clock');
    assert.equal(files[0][1].split('\n').filter((l) => /RMC/.test(l)).length, 3);
    await app.realdev.disconnect();
});

test('the long trails are of the same satellites, for the whole time', async (t) => {
    t.after(() => setTime(null));
    const { app, go, S, sec } = await simulation();
    go(12);
    const { trails, gtrails } = app.simTrails(86400);
    assert.equal(gtrails.size, 24, 'the ground track of every satellite');
    assert.ok(S.sats.every((s) => trails.has(s.key)));
    const s = S.sats.find((x) => x.el > 40), near = trails.get(s.key).at(-1);
    assert.ok(sec() - near.t <= 120 && Math.abs(near.el - s.el) < 3, 'they end where the satellite is');
    assert.ok([...trails.values()].flat().every((p) => p.el > 0 && p.t > sec() - 86400 - 1));
});

test('REBOOT stops the lines, and the clock begins again', async (t) => {
    t.after(() => setTime(null));
    const { app, go, S } = await simulation();
    go(20);
    app.rv().onReboot(); app.rv().onReboot(); go(1);
    const lines = S.nmeaLog.length;
    assert.equal(app.rv().connState, 'REBOOT');
    go(1); assert.equal(S.nmeaLog.length, lines, 'nothing comes while it restarts');
    S.rebooting = false; go(4);
    assert.equal(app.rv().connState, 'NO FIX', 'it searches again');
    go(8);
    assert.equal(app.rv().connState, 'LOCKED');
});

test('the number of firmware checks is the build\'s', async () => {
    const info = new URL('../build-info.json', import.meta.url).href, sha = 'a'.repeat(40);
    let app = await startApp({ clock: false, left: true, web: { [info]: () => ({ fwSha: sha, fwBranch: 'rollup', checks: 1234 }) } });
    await tick(20);
    const checks = () => app.rv().fwRows.find((r) => r.k === 'Reference checks passed').v;
    assert.equal(checks(), '1,234');
    app = await startApp({ clock: false, left: true, web: { [info]: () => ({ version: 'x' }) } });
    await tick(20);
    assert.equal(checks(), '—');
});
