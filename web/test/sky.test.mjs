// SKY: what its pages say, and what their controls do when a person uses them. (ARCHIVE is in timing.test.mjs.)
import test from 'node:test';
import assert from 'node:assert/strict';
import { inside, readout, run, second, setTime, startApp, until, withClock, withSim } from './app.mjs';
import { all, control, enter, has, one, press, room, words } from './markup.mjs';
import { fakeCanvas, frame, gsa, gsv, nodeEmu } from './fakes.mjs';

process.env.TZ = 'UTC';
/// The module with this title: its words, its state beside the title, its rows and the rows of its table.
const mod = (app, section, title) => all(room(app, section), '.mod').find((m) => words(one(m, 'h2')) === title);
const stat = (m) => { const [s] = all(m, '.mod__stat'); return s ? [words(s), s.getAttribute('data-state') || ''] : null; };
const rows = (m) => Object.fromEntries(all(m, '.row').map((r) => { const v = one(r, '.row__v'); return [words(one(r, '.row__k')), [words(v), v.getAttribute('data-state') || '']]; }));
const table = (m) => all(one(m, '.table__rows'), '.table__row').map((r) => all(r, (el) => /^(cell|rowheader)$/.test(el.getAttribute('role') || '')).map(words));
const list = (m) => all(m, '.item').map((r) => [words(one(r, '.item__k')), words(one(r, '.item__n')), !has(one(r, 'button'), 'disabled')]);
/// A rack inside a module: { name: [value with its unit, the line under it, state] }.
const rack = (m) => Object.fromEntries(all(m, '.rack__cell').map((c) => [words(one(c, '.rack__k')), [words(one(c, '.rack__v')), words(one(c, '.rack__s')), c.getAttribute('data-state') || '']]));
const picked = (m) => all(m, '.seg').map((s) => words(all(s, '.seg__btn').find((b) => b.getAttribute('aria-pressed') === 'true')));
const standby = async (more = {}) => inside(await startApp({ clock: false, pccd: false, left: true, ...more }));

const SKY = [...gsv('GP', [[5, 45, 100, 41], [7, 20, 200, 33], [13, 70, 300, 44], [30, 10, 30, null]]), ...gsv('GL', [[3, 50, 80, 38], [9, 5, 10, null]]),
    gsa(1, [5, 13]), gsa(2, [3]), frame('GNGLL,,,,,,V,N')];
/// `n` seconds of a clock from `t` on, with satellites, at their own time. Returns the next second.
function hear(app, t, n, opts = {}) {
    for (let i = 0; i < n; i++, t++) { setTime(t * 1000 + 20); for (const l of [...second(t, opts), ...SKY]) app.bridge.line(l); app.frame(1000); app.onTick(); }
    return t;
}
const T0 = Date.UTC(2026, 11, 24, 12) / 1000;
async function clock(t, more = {}) { setTime(T0 * 1000); t.after(() => setTime(null)); return withClock(more); }

test('SATELLITES: sunrise and sunset are the ones that the clock shows', async (t) => {
    t.after(() => setTime(null));
    const file = 'MODE_SUN = on\nzone_override = Etc/UTC\npage_ms = 1000\n', app = await standby(), emu = await nodeEmu(file);
    for (const [y, m, d] of [[2026, 0, 4], [2026, 1, 28], [2026, 2, 20], [2026, 5, 21], [2026, 7, 9], [2026, 10, 3], [2026, 11, 24], [2028, 1, 29], [2028, 8, 30]]) {
        const ms = Date.UTC(y, m, d, 12), seen = new Set();
        setTime(ms); emu.applyConfig(file, ms / 1000); emu.setLocation(51.4779, -0.0015);
        for (let i = 0; i < 120; i++) { emu.tick(100); seen.add(emu.frame().dateRow); }
        const says = rows(mod(app, 'satellites', 'Sun and moon'));
        for (const [name, page] of [['Sunrise', 'RISE '], ['Sunset', 'SET  ']]) assert.ok(seen.has(page + says[name][0].slice(0, 5).replace(':', '.')), `${y}-${m + 1}-${d}: ${says[name][0]}, and the clock ${[...seen]}`);
    }
});

test('SATELLITES: a fix is of the clock, and without one there are dashes', async (t) => {
    const none = await standby(), fix = (app) => mod(app, 'satellites', 'GPS fix');
    assert.deepEqual([stat(fix(none)), Object.values(rows(fix(none)))], [['NO CLOCK', 'absent'], Array(3).fill(['—', 'absent'])]);
    const app = await clock(t);
    assert.deepEqual([stat(fix(app)), rows(fix(app))], [['FIX', 'live'], { Latitude: ['51.47790° N', ''], Longitude: ['0.00150° W', ''], Altitude: ['46.0 m', ''] }]);
    const next = hear(app, T0 + 130, 3);
    assert.deepEqual(stat(fix(app)), ['3D FIX', 'live']);
    hear(app, next, 5, { fix: false });
    assert.deepEqual([stat(fix(app)), rows(fix(app)).Latitude], [['NO FIX', 'warn'], ['—', 'absent']]);
    const sim = await withSim(t);
    assert.deepEqual(stat(fix(sim)), ['3D FIX', 'sim']);
});

test('SATELLITES: the sun and the moon where the clock is', async (t) => {
    // Christmas Eve at Greenwich, noon: the sun is in the south, 90° - 51.5° - 23.4° high. The moon was full at 01:28 UTC (almanac).
    const app = await clock(t), sky = () => mod(app, 'satellites', 'Sun and moon'), [sun, moon] = table(sky());
    assert.deepEqual(sun, ['Sun', '15.1°', '180.1°']);
    assert.ok(moon[0] === 'Moon' && /^-\d+\.\d°$/.test(moon[1]) && /^\d+\.\d°$/.test(moon[2]), 'opposite to the sun: ' + moon);
    assert.deepEqual(rows(sky())['Moon phase'], ['FULL, 100 %', '']);
    // A clock that has no fix yet: nobody knows its place.
    app.session.S.fix.valid = false; app.here = { ...app.here, src: 'none' };
    assert.deepEqual([table(sky()), rows(sky()).Sunrise], [[['Sun', '—', '—'], ['Moon', '—', '—']], ['—', 'absent']]);
});

test('SATELLITES: the span is for the trails and the heat map', async () => {
    const app = await standby(), off = () => all(mod(app, 'satellites', 'Sky plot'), '.seg__btn').filter((b) => has(b, 'disabled')).length;
    app.setState({ skyTrails: true, skyHeatmap: false, skyTrailAge: 2700 });
    assert.deepEqual([picked(mod(app, 'satellites', 'Sky plot')), off()], [['45 min'], 0]);
    press(app, 'satellites', '6 h');
    assert.deepEqual([picked(mod(app, 'satellites', 'Sky plot')), app.state.skyTrailAge], [['6 h'], 21600]);
    press(app, 'satellites', 'Trails');
    assert.equal(off(), 6);
    press(app, 'satellites', 'Heat map');
    assert.equal(off(), 0);
    for (const [name, key] of [['Horizon', 'skyHorizon'], ['Labels', 'skyLabels']]) {
        const was = app.state[key];
        assert.equal(control(app, 'satellites', name).getAttribute('aria-checked'), String(was));
        press(app, 'satellites', name);
        assert.equal(app.state[key], !was);
    }
});

test('SATELLITES: the page says how far back its trails go, and where the horizon comes from', async (t) => {
    const app = await clock(t), says = () => words(one(mod(app, 'satellites', 'Sky plot'), '.mod__foot'));
    app.setState({ skyTrails: true, skyHeatmap: false, skyHorizon: false, skyTrailAge: 2700 });
    hear(app, T0 + 130, 121);
    assert.match(says(), /^North is up\..* The trails reach back 2 min\.$/);
    app.setState({ skyTrails: false });
    assert.doesNotMatch(says(), /reach|horizon/i);
    app.setState({ skyHorizon: true });
    assert.match(says(), / The horizon needs recordings from pccd\.$/);
});

test('SATELLITES: the next stars, with the time until each', async (t) => {
    const app = await clock(t), stars = () => mod(app, 'satellites', 'Next star transits');
    assert.equal(stars(), undefined, 'nothing without a list from the clock');
    setTime((T0 + 200) * 1000);
    app.bridge.line(frame('PMSTAR,3,VEGA,7543,63,S,M31 ,753,12,N,CAPH,2,89,N'));
    assert.deepEqual(table(stars()), [['VEGA', '2:05:43', '63°', 'S'], ['M31', '0:12:33', '12°', 'N'], ['CAPH', '0:00:02', '89°', 'N']]);
    setTime((T0 + 260) * 1000);
    assert.deepEqual(table(stars()).map((r) => r[1]), ['2:04:43', '0:11:33', 'now']);
});

test('SIGNAL: the satellites in view, the strongest first', async (t) => {
    const app = await clock(t), view = () => mod(app, 'signal', 'Satellites in view');
    hear(app, T0 + 130, 2);
    assert.deepEqual(table(view()).map((r) => r.join('|').replace(/\s+/g, ' ')), ['G13||44|70°', 'G05||41|45°', 'R03||38|50°', 'G07 not used||33|20°', 'G30 not used||—|10°', 'R09 not used||—|5°']);
    const bars = all(view(), 'progress').map((b) => [b.getAttribute('data-key'), b.getAttribute('value'), has(b, 'data-hollow')]);
    assert.deepEqual(bars, [['gps', '44', false], ['gps', '41', false], ['glo', '38', false], ['gps', '33', true], ['gps', '0', true], ['glo', '0', true]]);
    assert.match(words(mod(await standby(), 'signal', 'Satellites in view')), /No satellites/);
});

test('SIGNAL and POSITION have one window', async (t) => {
    const app = await clock(t);
    press(app, 'signal', 'GPS');
    assert.equal(app.state.sigFilter, 'G');
    assert.deepEqual(picked(mod(app, 'signal', 'C/N₀ over time')), ['GPS', '30 min']);
    press(app, 'signal', '1 h');
    assert.deepEqual([app.state.posWindow, picked(mod(app, 'position', 'Position'))], [3600, ['1 h']]);
    press(app, 'signal', 'Median of each 10°');
    assert.equal(app.state.sigMedian, control(app, 'signal', 'Median of each 10°').getAttribute('aria-checked') === 'true');
});

test('POSITION: how far the fixes scatter', async (t) => {
    const none = await standby();
    assert.deepEqual(all(mod(none, 'position', 'Precision'), '.big').map(words), ['—', '—']);
    assert.ok(Object.values(rows(mod(none, 'position', 'Precision'))).every(([v, s]) => v === '—' && s === 'absent'));
    const app = await clock(t), says = () => mod(app, 'position', 'Precision');
    hear(app, T0 + 130, 129);
    assert.deepEqual(stat(says()), ['130 FIXES', '']);
    assert.deepEqual(all(says(), '.big').map(words), ['0.00 m', '0.00 m']);
    const r = rows(says());
    assert.deepEqual(Object.keys(r), ['East, 1 σ', 'North, 1 σ', 'Mean latitude', 'Mean longitude', 'First fix after connecting']);
    assert.deepEqual([r['Mean latitude'][0], r['Mean longitude'][0]], ['51.47790° N', '0.00150° W']);
});

test('GROUND TRACK: a globe or a map, with the layers of the user', async (t) => {
    const app = await clock(t), track = () => mod(app, 'ground', 'Ground track');
    assert.deepEqual([picked(track())[0], all(track(), 'canvas').length], ['Globe', 1]);
    press(app, 'ground', 'Flat');
    assert.deepEqual([app.state.groundProj, all(track(), 'canvas').length, has(control(app, 'ground', 'Rotate'), 'disabled')], ['flat', 1, true], 'a map does not rotate');
    press(app, 'ground', 'Globe');
    assert.ok(!has(control(app, 'ground', 'Rotate'), 'disabled'));
    for (const [name, key] of [['Day and night', 'globeTerm'], ['Trails', 'globeTrails'], ['Labels', 'globeLabels'], ['Grid lines', 'globeGrat'], ['Rotate', 'globeRotate'], ['Time', 'globeClock']]) {
        const was = !!app.state[key]; press(app, 'ground', name);
        assert.deepEqual([app.state[key], control(app, 'ground', name).getAttribute('aria-checked')], [!was, String(!was)], name);
    }
    assert.match(words(track()), /Sun over \d+\.\d° [NS], \d+\.\d° [EW] Moon over \d+\.\d° [NS], \d+\.\d° [EW]/);
    app.land = null; app.landTried = true;
    assert.match(words(track()), /The coastline could not be loaded\./);
});

test('the globe turns with the arrow keys, as far as it does with the mouse', async (t) => {
    const app = await clock(t), key = (k) => { let used = false; one(mod(app, 'ground', 'Ground track'), 'canvas').fire('keydown', { key: k, preventDefault() { used = true; } }); return used; };
    const at = () => [app.globeRot.lon, app.globeRot.lat].map((v) => Math.round(v) + 0);
    assert.deepEqual([one(mod(app, 'ground', 'Ground track'), 'canvas').getAttribute('tabindex'), at()], ['0', [0, 51]]);
    assert.ok(key('ArrowRight') && key('ArrowRight') && key('ArrowDown'));
    assert.deepEqual(at(), [20, 41]);
    assert.ok(key('ArrowLeft') && !key('Tab') && !key('a'));
    for (let i = 0; i < 9; i++) key('ArrowUp');
    assert.deepEqual(at(), [10, 80], 'not over the pole');
});

const RECORDER = { from: '2026-10-07', days: 78, bytes: 12e6, retain: 365, stream: { from: '2026-12-24T09', hours: 3, bytes: 1.4e9, retain: 30 } };
/// A clock behind pccd with its recorder: three hours of rows, and a stream with one fix in each second.
async function recorded(t) {
    const app = await clock(t, { health: { version: '0.11.0', history: RECORDER } });
    app.bridge.routes['/history'] = (u) => {
        const q = u.searchParams, from = +q.get('from'), to = +q.get('to'), rows = [];
        if (q.get('series') === 'stream') { for (let s = from; s < Math.min(to, from + 4000); s++) for (const l of second(s)) rows.push(`${s * 1000 + 20} ${l}`); return new Response(rows.join('\n') + '\n'); }
        const sky = q.get('series') === 'sky';
        for (let s = Math.ceil(from / 60) * 60; s < to; s += 60) rows.push(sky ? `${s},3,9,0.9,12,40,45` : `${s},-1,1,0,0.03,-17.5,24`);
        return new Response([sky ? 't,fix,used,hdop,nsats,cn0_mean,cn0_max' : 't,off_min,off_max,off_mean,jit,ppm,temp', ...rows].join('\n') + '\n');
    };
    app.els.reviewCanvas = fakeCanvas(700, 233);
    return app;
}

test('EXPORT: what pccd has recorded, and its downloads', async (t) => {
    const app = await recorded(t), rec = () => mod(app, 'export', 'Recorder'), switches = () => all(rec(), '.switch').length, got = [];
    assert.deepEqual([stat(rec()), rows(rec())], [['REC · pccd', 'live'], { Source: ['pccd 0.11.0', ''], 'Every line': ['3 h of 30 days, 1.4 GB', ''], Summary: ['78 of 365 days, 12 MB', ''] }]);
    assert.equal(switches(), 0, 'its settings are in pccd');
    app.pccdDownload = (q) => got.push(q);
    const files = rec();
    assert.deepEqual(list(files), [['NMEA', '1.4 GB', true], ['TIMING CSV', '', true], ['STABLE32', '', true], ['CHRONY', '', true]]);
    for (const b of all(files, 'button')) b.fire('click');
    assert.deepEqual(got.map((q) => q.replace(/&from=.*/, '')), ['series=stream&format=nmea', 'series=timing&format=csv', 'series=phase&format=stable32', 'series=timing&format=chrony']);
    assert.deepEqual(new URLSearchParams(got[0]).get('from'), String(Date.UTC(2026, 11, 24, 9) / 1000));
});

test('EXPORT: pccd cannot write its recording: it says why, and the browser records until it can', async (t) => {
    const app = await recorded(t), rec = () => mod(app, 'export', 'Recorder'), kept = () => { app.saveSkyHistory(); return JSON.parse(localStorage.getItem(app.SKY_HIST)).posHist.length; };
    Object.defineProperty(app.telemetryLog, 'recording', { get: () => app.browserRecords() });        // there is no IndexedDB here
    hear(app, T0 + 200, 700);
    assert.equal(kept(), 600, 'pccd has the rest');
    for (const history of [RECORDER, null]) {
        Object.assign(app.bridge.health, { history, history_error: 'No space left on device' });
        await app.askPccd();
        assert.deepEqual([stat(rec()), app.rv().recLamp], [['REC · BROWSER', 'live'], 'REC · BROWSER']);
        assert.match(words(rec()), /pccd cannot write its recording: No space left on device\./);
        assert.deepEqual(app.rackOf('device', app.rv()).filter((c) => c.k === 'Recorder').map((c) => [c.v, c.s]), [['ON', 'BROWSER · 24 H']]);
        assert.ok(kept() > 700, 'and nobody else has the rest');
    }
    Object.assign(app.bridge.health, { history: RECORDER, history_error: undefined });
    await app.askPccd();
    assert.deepEqual([stat(rec()), app.browserRecords()], [['REC · pccd', 'live'], false]);
});

test('EXPORT: the browser records when pccd does not', async () => {
    const app = await standby(), rec = () => mod(app, 'export', 'Recorder');
    assert.deepEqual([stat(rec()), rows(rec())], [['NOT RECORDING', 'absent'], { Source: ['This browser', ''], 'Every line': ['—', 'absent'], Summary: ['—', 'absent'] }]);
    const log = () => control(app, 'export', 'Log the clock in this browser').getAttribute('aria-checked');
    assert.deepEqual([log(), (press(app, 'export', 'Log the clock in this browser'), log())], ['true', 'false']);
    press(app, 'export', 'Log the clock in this browser');
    enter(app, 'export', 'Keep the summary for', '604800', 'change');
    assert.equal(app.telemetryLog.retention, 604800);
    app._telStats = { stream: { from: 0, to: 7200e3 }, days: 5, bytes: 3e6 };
    assert.deepEqual(rows(rec()), { Source: ['This browser, 3 MB', ''], 'Every line': ['2 h of 24 h', ''], Summary: ['5 of 7 days', ''] });
    assert.deepEqual(list(rec()), [['NMEA', '', true], ['SUMMARY CSV', '', true]]);
    app._telStats = null;
    assert.deepEqual(list(rec()).map((r) => r[2]), [false, false], 'nothing to save yet');
});

test('EXPORT: CLEAR is there as long as the log holds an ended session, for the place in it', async () => {
    const app = await standby(), tl = app.telemetryLog;
    let ended = [{ sessionId: 'old', observerLat: 51.4779, observerLon: -0.0015 }];
    Object.assign(tl, { streamInfo: async () => null, minuteSpans: async () => [], estimateBytes: async () => 0, ended: async () => ended });
    await app.refreshTelStats();
    assert.equal(app.rv().telClearOff, false);
    ended = [];
    await app.refreshTelStats();
    assert.equal(app.rv().telClearOff, true, 'nothing is left to clear');
});

test('EXPORT: the downloads of this session', async (t) => {
    const files = (app) => mod(app, 'export', 'Downloads of this session'), none = await standby();
    assert.deepEqual(list(files(none)).map((r) => r[2]), Array(5).fill(false));
    assert.match(words(files(none)), /No session yet\./);
    const app = await clock(t), got = []; app.dl = (name) => got.push(name);
    hear(app, T0 + 130, 129);
    assert.deepEqual(list(files(app)).map((r) => r[0]), ['POSITION CSV', 'SESSION JSON', 'TRACK GPX', 'SATELLITES CSV', 'NMEA']);
    assert.match(list(files(app))[0][1], /^130 rows, \d+ KB$/);
    assert.match(words(files(app)), /This session began 2026-12-24 12:00:00 UTC\. The page keeps its last hour, and 90 minutes of the satellites\./);
    for (const b of all(files(app), 'button')) b.fire('click');
    assert.deepEqual(got, ['pcc-clock.csv', 'pcc-clock.json', 'pcc-clock.gpx', 'pcc-clock-sats.csv', 'pcc-clock.nmea']);
});

test('EXPORT: a session that has ended can still be saved, until the next one begins', async (t) => {
    const app = await clock(t), files = () => mod(app, 'export', 'Downloads of this session'), got = {};
    app.dl = (name, type, text) => { got[name] = text; };
    const save = () => { for (const b of all(files(), 'button')) if (!has(b, 'disabled')) b.fire('click'); return { ...got }; };
    hear(app, T0 + 130, 600);
    const before = save(), rows = list(files());
    assert.equal(Object.keys(before).length, 5);
    await app.leaveClock(); app.onTick();
    assert.deepEqual(list(files()), rows, 'the same files, as long');
    assert.deepEqual(save(), before, 'and the same in them');
    assert.match(words(files()), /This session has ended\. Its files stay here until the next one begins\./);
    assert.deepEqual([app.session.S.posHist.length, app.session.S.trails.size, readout(app, 'Satellites')[0]], [0, 0, '—'], 'the rooms have nothing of it');
    app.setSim(true);
    assert.deepEqual(list(files()).map((r) => r[1]).filter((n) => /\b(7\d\d|146) /.test(n)), [], 'and then they are gone');
    app.setSim(false);
});

test('EXPORT: a clock that goes away leaves its session behind', async (t) => {
    const app = await clock(t), files = () => list(mod(app, 'export', 'Downloads of this session'));
    hear(app, T0 + 130, 60);
    const rows = files();
    app.bridge.plugged = false; app.bridge.drop(); await until(() => app.appMode() !== 'connected', 'the clock is gone');
    app.onTick(); app.onTick();
    assert.deepEqual(files(), rows);
});

test('EXPORT: in REVIEW the files are of the recording', async (t) => {
    const app = await recorded(t);
    app.go('export'); await until(() => app._review, 'the recording is there');
    const from = app._review.playT - 3600;
    app.reviewSeek(from); await until(() => app._replay.t === from && !app._replay.loading, 'read');
    app.enterReview();
    assert.match(words(mod(app, 'export', 'Downloads of this session')), new RegExp(`The recording from ${new Date((from - 2700) * 1000).toISOString().slice(0, 19).replace('T', ' ')} UTC to the moment that REVIEW shows\\.`));
    app.exitReview();
});

test('EXPORT: a simulation has no recording', async (t) => {
    const app = await withSim(t);
    assert.deepEqual(all(room(app, 'export'), 'h2').map(words), ['Recorder', 'Downloads of this session']);
    assert.match(words(mod(app, 'export', 'Recorder')), /The recordings are of the real clock\. End the simulation to see them\./);
    let asked = 0; app.reviewModelPccd = app.reviewModelBrowser = async () => { asked++; return null; };
    app.go('export'); app.drawCharts(); await app.openReview();
    assert.equal(asked, 0);
});

const slide = (app) => one(room(app, 'export'), (el) => el.getAttribute('role') === 'slider');
test('REWIND: the moment moves with the keys', async (t) => {
    const app = await recorded(t);
    app.go('export'); await until(() => app._review, 'the recording is there');
    const at = () => slide(app).getAttribute('aria-valuetext'), key = (k) => { let took = false; slide(app).fire('keydown', { key: k, preventDefault: () => { took = true; } }); return took; };
    const end = app._review.tMax;
    assert.equal(app._review.playT, end, 'it begins at the end');
    for (const [k, by] of [['ArrowLeft', -60], ['PageDown', -3660], ['ArrowRight', -3600], ['PageUp', 0], ['Home', app._review.tMin - end], ['End', 0]]) { assert.ok(key(k)); assert.equal(app._review.playT - end, by, k); }
    assert.ok(!key('Tab'));
    key('Home');
    assert.equal(at(), '2026-12-24 09:00:00 UTC');
    assert.deepEqual([slide(app).getAttribute('aria-valuenow'), slide(app).getAttribute('tabindex')], ['0', '0']);
});

test('REWIND: what the clock said at that moment', async (t) => {
    const app = await recorded(t);
    app.go('export'); await until(() => app._review, 'the recording is there');
    app.reviewSeek(T0 - 3600); await until(() => app._replay.t === T0 - 3600 && !app._replay.loading, 'the lines of that hour are read');
    assert.deepEqual(rack(mod(app, 'export', 'Rewind')), {
        Moment: ['11:00:00', '2026-12-24 UTC', ''], Position: ['51.47790° N', '0.00150° W', ''], Fix: ['FIX', 'HDOP 0.90', ''], Satellites: ['9 / —', 'USED / IN VIEW', ''],
        'Die temp': ['32 °C', 'SENSOR IN THE CHIP', ''], 'Pulse phase': ['0.00 µs', 'FROM THE SECOND', ''],
    });
    press(app, 'export', 'Review in all rooms');
    assert.deepEqual([app._reviewing, control(app, 'export', 'Review in all rooms').getAttribute('aria-pressed')], [true, 'true']);
    press(app, 'export', 'Review in all rooms');
    assert.equal(app._reviewing, false);
});

test('REWIND: the page reads the recording again by itself, but not while you look at a moment', async (t) => {
    const app = await recorded(t); let reads = 0; const model = app.reviewModelPccd.bind(app);
    app.reviewModelPccd = () => { reads++; return model(); };
    app.go('export'); await until(() => app._review, 'the recording is there');
    const first = app._review.tMax;
    for (let i = 1; i <= 59; i++) { setTime(first * 1000 + i * 1000); app.drawCharts(); }
    assert.equal(reads, 1);
    setTime(first * 1000 + 61000); app.drawCharts(); await until(() => app._review.tMax > first, 'it grows');
    assert.equal(app._review.playT, app._review.tMax, 'and the playhead stays at its end');
    app.reviewSeek(first - 600); app.enterReview();
    setTime(first * 1000 + 130000); app.drawCharts();
    assert.equal(reads, 2);
    app.exitReview(); app.drawCharts(); await until(() => reads === 3, 'later');
    await until(() => app._review.tMax > first + 61, 'it grows');
    assert.equal(app._review.playT, first - 600, 'a moment that you chose stays');
});

test('REWIND: without a recording', async () => {
    const app = await standby(), box = mod(app, 'export', 'Rewind');
    assert.deepEqual(all(box, 'button').map((b) => [words(b), has(b, 'disabled')]), [['Play', true], ['Review in all rooms', true]]);
    assert.deepEqual(Object.values(rack(box)), Array(6).fill(['—', 'NO RECORDING', 'absent']));
    assert.match(words(box), /Nothing is recorded yet\./);
});

test('REVIEW: each page speaks of the recording, and not of the clock that is there now', async (t) => {
    const app = await recorded(t), at = T0 - 3600, S = app.session.S;
    S.ttff = 42;                                             // this connection took 42 s to its first fix
    app.go('export'); await until(() => app._review, 'the recording is there');
    app.reviewSeek(at); await until(() => app._replay.t === at && !app._replay.loading, 'read');
    const live = rows(mod(app, 'position', 'Precision'));
    assert.deepEqual(live['First fix after connecting'], ['42 s', '']);
    app.enterReview(); app.onTick();
    assert.equal(rows(mod(app, 'position', 'Precision'))['First fix after connecting'][0], '—');
    assert.match(stat(mod(app, 'timing', 'Phase'))[0], /^\$PMTXTS · RECORDED/);
    assert.deepEqual([readout(app, 'Link')[0], readout(app, 'Link')[1]], ['RECORDING', 'FROM pccd']);
    const light = words(room(app, 'devbright'));
    assert.doesNotMatch(light, /The firmware of this clock does not report it|Waiting for the clock|For the emulator/);
    assert.match(light, /The recording does not have it\./);
    app.exitReview();
    assert.deepEqual(rows(mod(app, 'position', 'Precision'))['First fix after connecting'], ['42 s', '']);
});

test('REWIND: a recording that cannot be read is no empty one', async (t) => {
    const app = await recorded(t), good = app.bridge.routes['/history'], chart = () => { const c = app.els.reviewCanvas = fakeCanvas(700, 233); app.drawChart('reviewCanvas'); return c.labels()[0].text; };
    app.bridge.routes['/history'] = () => new Response('', { status: 500 });
    app.go('export'); app.readRecorder(); await until(() => !app._rvBusy, 'the answer');
    assert.equal(chart(), 'pccd DID NOT ANSWER');
    assert.match(words(room(app, 'export')), /pccd did not answer\./);
    app.bridge.routes['/history'] = good; app.readRecorder();
    assert.equal(chart(), 'pccd DID NOT ANSWER', 'not at once');
    setTime(Date.now() + 11000); app.readRecorder(); await until(() => app._review, 'ten seconds later it is asked again');
    assert.doesNotMatch(chart(), /ANSWER|NOTHING/);
});
