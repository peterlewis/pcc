process.env.TZ = 'Europe/London';               // the browser's zone
import test from 'node:test';
import assert from 'node:assert/strict';
import { readout, run, second, setTime, startApp } from './app.mjs';
import { pressOn } from './markup.mjs';
import { frame, gsv, tick } from './fakes.mjs';
import { DEFAULT_CONFIG } from '../js/default-config.js';
import { CLOCKFACE_CORE } from '../js/clockface.js';

const until = async (ok, what) => { for (let i = 0; i < 200; i++) { if (ok()) return; await tick(10); } assert.fail('never happened: ' + what); };
async function connect(config) {
    const app = await startApp({ files: config == null ? {} : { 'config.txt': config } });
    await until(() => app.appMode() === 'connected' && (config == null || app.cfgEd.from === 'clock'), 'the clock connects');
    return app;
}
const NAMES = { Sig: 'Significant to', Row: 'Date row', Brt: 'Brightness', Zone: 'Zone', Grid: 'Grid', Src: 'Source' };
const cell = (app, k) => readout(app, NAMES[k]);
const cells = (app, ...keys) => Object.fromEntries(keys.map((k) => [k, cell(app, k)]));
const type = (app, line) => { app.els.cmd = { value: line }; app.sendCmd(); };
const PARIS = { lat: 48.8566, lon: 2.3522 };
// Seconds of a clock, and the app's own time goes along. Returns the next second.
function live(app, seconds, opts = {}) {
    let t = opts.from ?? Math.floor(Date.now() / 1000);
    for (let i = 0; i < seconds; i++) { setTime(t * 1000 + 300); t = run(app, 1, { ...opts, from: t }); }
    return t;
}

test('a clock whose settings nobody read: a dash, and the reason', async () => {
    const app = await connect(null);
    let t = run(app, 3, { fix: false });
    assert.deepEqual(cells(app, 'Sig', 'Row', 'Brt', 'Zone', 'Grid'), {
        Sig: ['—', 'NO FIX', 'absent'], Row: ['—', 'SETTINGS NOT READ', 'absent'], Brt: ['—', 'NOT REPORTED', 'absent'],
        Zone: ['—', 'SETTINGS NOT READ', 'absent'], Grid: ['—', 'NO FIX', 'absent'],
    });
    assert.deepEqual([app.rv().placeSays, app.placeShown().lat], ['NO FIX', undefined], 'and no coordinates of another place');
    run(app, 3, { from: t, ...PARIS });
    assert.deepEqual(cells(app, 'Sig', 'Grid'), { Sig: ['1ms', 'PULSE LOCK', 'live'], Grid: ['JN18eu', 'CLOCK GPS', 'live'] });
});

test('what the app sent is known, also without the file', async () => {
    const app = await connect(null);
    run(app, 2);
    app.rv().onTz({ target: { value: 'Asia/Kolkata' } });
    app.showMode('grid');
    app.state.brightness = 0.4; app.rv().oBrightLock();
    assert.deepEqual(cells(app, 'Row', 'Brt', 'Zone'), { Row: ['MAIDENHEAD', 'AS SENT', 'live'], Brt: ['40%', 'FIXED', 'live'], Zone: ['UTC+05:30', 'KOLKATA', 'live'] });
});

test('with its settings, the readouts are the clock\'s', async () => {
    const app = await connect('MODE_ISO8601_STD = off\nMODE_ISO_WEEK = on\nzone_override = Asia/Tokyo\nbrightness = 0.25\n');
    run(app, 3, PARIS);
    assert.deepEqual(cells(app, 'Row', 'Brt', 'Zone', 'Grid'), {
        Row: ['ISO WEEK', 'AT POWER-ON', 'stale'], Brt: ['25%', 'FIXED', 'live'], Zone: ['UTC+09', 'TOKYO', 'live'], Grid: ['JN18eu', 'CLOCK GPS', 'live'],
    });
});

test('a clock that finds its zone and its brightness by itself', async () => {
    const app = await connect(DEFAULT_CONFIG);
    run(app, 3);
    assert.deepEqual(cells(app, 'Brt', 'Zone'), { Brt: ['—', 'AUTO · NOT SENT', 'absent'], Zone: ['UTC+00', 'LONDON · ASSUMED', 'stale'] });
});

test('BRIGHTNESS is what the clock reports', async () => {
    const app = await connect(DEFAULT_CONFIG);
    const says = (body) => { app.bridge.line(frame('PMBRIT,' + body)); return cell(app, 'Brt'); };
    assert.deepEqual(says('2100,1229,A,40,200'), ['30%', 'AUTO · LIGHT 2100', 'live']);
    assert.deepEqual(says('2100,4095,M,0,256'), ['100%', 'FIXED', 'live'], 'its own menu, whatever the file says');
    assert.deepEqual(says('2100,0,S,0,256'), ['0%', 'DISPLAY OFF', 'live']);
});

test('DATE ROW names what the display shows', async () => {
    const app = await connect(DEFAULT_CONFIG);
    let t = run(app, 2);
    const shows = () => { t = run(app, 1, { from: t }); return cell(app, 'Row'); };
    assert.deepEqual(shows(), ['ISO 8601', 'AT POWER-ON', 'stale'], 'the clock does not report its mode');
    app.showMode('sun');
    assert.deepEqual([shows(), app.rv().modeCurLabel], [['SUN RISE/SET', 'AS SENT', 'live'], 'SUN RISE/SET']);
    type(app, 'MODE_WEEKDAY = enabled');
    assert.deepEqual([shows(), app.rv().modeCurLabel], [['WEEKDAY', 'AS SENT', 'live'], 'WEEKDAY']);
    app.onFaceButtonDown('d-btn-1'); app.onFaceButtonUp('d-btn-1');
    assert.deepEqual(shows()[0], app.modeDef(app.fwModeKey(app.emu.state().mode)).label);
    app.els.textInput = { value: 'HELLO' }; app.rv().onSendText();
    assert.deepEqual(shows(), ['TEXT', 'AS SENT', 'live']);
    pressOn(app, 'devadvanced', 'BATTERY');
    assert.deepEqual(shows(), ['BATTERY', 'SEE THE CLOCK', 'live']);
    type(app, 'MODE_STANDBY = enabled');
    assert.deepEqual([shows(), app.state.standby], [['BLANK', 'AS SENT', 'live'], true]);
    type(app, 'MODE_ISO8601_STD = enabled');
    assert.deepEqual([shows(), app.state.standby], [['ISO 8601', 'AS SENT', 'live'], false]);
});

test('SIGNIFICANT TO follows the clock\'s pulses', async (t) => {
    t.after(() => setTime(null));
    const app = await connect(DEFAULT_CONFIG);
    live(app, 40, { from: live(app, 5), fix: false });
    assert.deepEqual(cell(app, 'Sig'), ['1ms', 'NO PULSE · 40 s', 'stale'], 'the clock keeps its digits for a while');
    assert.deepEqual(cell(app, 'Grid'), ['IO91xl', 'LAST FIX', 'stale']);
});

// How bright a colon is, 0 to 1, as the face on the page draws it.
const watch = (app) => (app.faces.dispTime = { setColonMode(m) { this.mode = m; }, setBrightness() {}, setStandby() {}, applyDeviceFrame(f) { this.time = f.time; } });
const colon = (app, face) => { setTime(Date.now() + 100); app.frame(); const { colonsOn, colonStep } = face.time; return colonsOn ? CLOCKFACE_CORE.buildColonTables(face.mode).L[colonStep] : 0; };
const colons = (app, face, seconds) => Array.from({ length: seconds * 10 }, () => colon(app, face));

test('without a pulse the colon is dark, as on the clock', async (t) => {
    t.after(() => setTime(null)); setTime(1798027200000);      // an even second: five whole beats in ten seconds
    const app = await startApp({ clock: false, left: true }), face = watch(app);
    app.setSim(true);
    assert.equal(Math.max(...colons(app, face, 3)), 0, 'before the first pulse');
    const beats = (a) => a.filter((v, i) => v > 0.9 && a[i - 1] < v && a[i + 1] <= v).length;   // the peaks
    colons(app, face, 5);
    assert.deepEqual([beats(colons(app, face, 10)), app.rv().colonNote], [5, 'A pattern lasts two seconds, from an even second of UTC.']);
    app.emu.setSignal(false); colons(app, face, 3);
    assert.deepEqual([Math.max(...colons(app, face, 3)), app.rv().colonNote], [0, 'Dark: there is no pulse.'], 'the last beat is over');
    app.emu.setSignal(true); colons(app, face, 3);
    assert.equal(beats(colons(app, face, 10)), 5, 'and it beats again');
});

test('a solid colon stays lit', async () => {
    const app = await connect(DEFAULT_CONFIG.replace('colon_mode = heartbeat', 'colon_mode = solid')), face = watch(app);
    let t = run(app, 1, { fix: false });
    assert.equal(colon(app, face), 0);
    t = run(app, 3, { from: t });
    t = run(app, 5, { from: t, fix: false });
    assert.equal(colon(app, face), 1);
});

test('the satellite display keeps its numbers from one list of the clock to the next', async (t) => {
    t.after(() => setTime(null));
    const app = await connect('MODE_ISO8601_STD = off\nMODE_SATVIEW = on\n'), sky = gsv('GP', [[1, 40, 100, 40], [2, 30, 200, 38], [3, 20, 300, 41], [4, 50, 10, 44]]);
    const start = Math.floor(Date.now() / 1000) + 5, seen = [];
    let now = start * 1000;
    const to = (ms) => { while (now < ms) { const step = Math.min(17, ms - now); setTime(now += step); app._emuLast = performance.now() - step; app.driveEmu(); } };      // as a screen draws
    for (let i = 0; i < 16; i++) {
        to((start + i) * 1000 + 8 + (i * 7) % 11);                             // a line comes some milliseconds after its pulse
        [...second(start + i), ...(i % 5 ? [] : sky)].forEach((l) => app.bridge.line(l));
        to((start + i) * 1000 + 950);
        if (i) seen.push([app.emu.state().sats, app.emu.frame().dateRow.trim()].join());        // the first list is on the row with the next pulse
    }
    assert.deepEqual([...new Set(seen)], ['4,GPS 4 -']);
});

test('Standby shows this computer, the simulation its own clock', async () => {
    const app = await startApp({ clock: false, left: true });
    app.state.brightness = 0.6;
    assert.deepEqual(cells(app, 'Sig', 'Row', 'Brt', 'Zone', 'Grid', 'Src'), {
        Sig: ['—', 'NO CLOCK', 'absent'], Row: ['ISO 8601', 'SYSTEM TIME', 'stale'], Brt: ['60%', 'THIS SCREEN', 'stale'],
        Zone: ['UTC+00', 'LONDON', 'stale'], Grid: ['IO91xl', 'DEFAULT', 'stale'], Src: ['SYSTEM', 'THIS COMPUTER', 'stale'],
    });
    app.setSim(true);
    app.frame(8000);
    app.showMode('moon'); app.frame(1000);
    const v = cells(app, 'Sig', 'Row', 'Brt', 'Zone', 'Grid', 'Src');
    assert.deepEqual([v.Row, v.Zone, v.Grid], [['MOON PHASE', 'EMULATOR', 'sim'], ['UTC+00', 'LONDON', 'sim'], ['IO91xl', 'DEFAULT', 'sim']]);
    assert.deepEqual([v.Sig[0], v.Sig[2], v.Src[0]], ['1ms', 'sim', 'SIM']);
    assert.match(v.Brt.join(' '), /^\d+% AUTO · LIGHT 2600 sim$/);
    app.rv().oBrightLock();
    assert.deepEqual(cell(app, 'Brt'), ['60%', 'FIXED', 'sim']);
});

test('REVIEW shows what was recorded', async () => {
    const app = await connect('MODE_ISO8601_STD = on\nzone_override = Europe/Paris\n'), S = app.session.S;
    run(app, 3);
    app._review = { playT: Date.UTC(2026, 6, 1) / 1000, source: 'pccd' }; app._replay = { seek() {}, kind: 'pccd' };
    app.enterReview();
    S.fix = { ...S.fix, valid: true, ...PARIS }; Object.assign(S.obs, PARIS);
    assert.deepEqual(cells(app, 'Sig', 'Brt', 'Zone', 'Grid'), {
        Sig: ['—', 'WALL TIME ONLY', 'absent'], Brt: ['—', 'NOT RECORDED', 'absent'], Zone: ['UTC+02', 'PARIS · DST', 'stale'], Grid: ['JN18eu', 'RECORDED FIX', 'live'],
    });
    assert.deepEqual(cell(app, 'Src'), ['RECORDING', 'BY pccd', 'live']);
    S.fix = { ...S.fix, valid: false };
    assert.deepEqual(cell(app, 'Grid'), ['—', 'NO FIX', 'absent']);
    app.exitReview();
    assert.deepEqual(cell(app, 'Grid'), ['IO91xl', 'CLOCK GPS', 'live']);
});
