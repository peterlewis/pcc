// SEND, SAVE, IMPORT and MERGE as the buttons do them, on a pretend clock and its drive.
import test from 'node:test';
import assert from 'node:assert/strict';
import { run, startApp } from './app.mjs';
import { pressOn } from './markup.mjs';
import { tick } from './fakes.mjs';
import { crc16ccitt, EE_MAGIC, EE_SCHEMA, EE_XMAGIC, EE_XSCHEMA } from '../js/settings-bin.js';

const FILE = '# my clock\r\nMODE_ISO8601_STD = on\r\ncolon_mode = heartbeat\r\npage_ms = 3000\r\n';
const until = async (ok, what) => { for (let i = 0; i < 300; i++) { if (ok()) return; await tick(10); } assert.fail('never happened: ' + what); };
/// The app with its clock, in DEVICE > CONFIG, with saving allowed. `box` is the text box: put a text in as the person types.
async function config(files) {
    const app = await startApp({ files: typeof files === 'string' || files instanceof Uint8Array ? { 'config.txt': files } : files });
    await until(() => app.appMode() === 'connected' && app.cfgEd.from === 'clock', 'the clock connects and its file is read');
    app.setState({ cfgWrite: true, section: 'devconfig' });
    await tick();
    let shown = app.cfgEd.text.replace(/\r\n?/g, '\n');                  // a text box has \n alone
    app.els.cfgEditor = { get value() { return shown; }, set value(v) { shown = v.replace(/\r\n?/g, '\n'); } };
    app.box = (change) => { app.els.cfgEditor.value = typeof change === 'function' ? change(shown) : change; app.rv().onCfgInput(); };
    app.save = async () => { app.rv().onCfgSave(); await until(() => !app._cfgSaving, 'the file is stored'); };
    return app;
}
const list = (app) => app.rv().cfgList.map((c) => [c.key, c.from, c.to, c.note]);
const sent = (app, act) => { const n = app.bridge.sent.length; act(); return app.bridge.sent.slice(n); };

test('SAVE writes the edited line, and no other byte of the file', async () => {
    const degree = Buffer.from('# shelf at 21\xb0C, \x93quiet\x94\r\nMODE_ISO8601_STD = on\r\npage_ms = 3000\r\n', 'latin1');
    for (const [what, file] of [
        ['one byte for each letter, as older editors save it', degree],
        ['UTF-8 with its mark at the start', Buffer.from('\ufeff# shelf 21°C\r\nMODE_ISO8601_STD = on\r\npage_ms = 3000\r\n')],
        ['two kinds of line ends', Buffer.from('# one\nMODE_ISO8601_STD = on\r\n# two\npage_ms = 3000\n# three\r\n# four')],
    ]) {
        const app = await config(new Uint8Array(file));
        app.box((t) => t.replace('page_ms = 3000', 'page_ms = 5000'));
        assert.deepEqual(list(app), [['page_ms', '3000', '5000', '']], what);
        await app.save();
        assert.equal(Buffer.from(app.bridge.drive['config.txt']).toString('latin1'), file.toString('latin1').replace('3000', '5000'), what);
        assert.deepEqual([list(app), app.cfgEd.edited], [[], false], what);
    }
});

test('a letter that the display does not have never reaches the clock, not through the file either', async () => {
    const app = await config(FILE);
    app.box((t) => t + 'text = STRAßE\nMODE_TEXT = on\n');
    assert.deepEqual(list(app), [['text', 'DEFAULT', 'STRAE', ''], ['MODE_TEXT', 'DEFAULT', 'on', '']], 'the list says it before');
    await app.save();
    assert.equal(app.bridge.text('config.txt'), FILE + 'text = STRAE\r\nMODE_TEXT = on\r\n');
    assert.match(app.els.cfgEditor.value, /^text = STRAE$/m, 'the box shows what was saved');
    // The same through SEND.
    app.box((t) => t.replace('STRAE', 'CAFÉ 21°'));
    assert.deepEqual(sent(app, () => app.rv().onCfgSend()), ['text = CAFE21']);
    // A file that had such a line before: it changes with the next SAVE, and the list shows that.
    const other = await config(FILE + 'text = CAFÉ\r\n');
    assert.deepEqual([list(other), other.rv().cfgSaveDisabled], [[], true], 'nothing was edited');
    other.box((t) => t.replace('3000', '5000'));
    assert.deepEqual(list(other).map((c) => c.slice(0, 3)), [['page_ms', '3000', '5000'], ['text', 'CAFÉ', 'CAFE']]);
});

test('what is typed or clicked while SAVE writes stays', async () => {
    const app = await config(FILE), drive = app.bridge.routes['/drive'];
    app.bridge.routes['/drive'] = async (u, init) => { if (init.method === 'POST') await tick(60); return drive(u, init); };
    app.box((t) => t.replace('3000', '5000'));
    app.rv().onCfgSave();
    await tick(20);
    app.box((t) => t.replace('5000', '7000'));
    pressOn(app, 'devbright', 'SOLID');
    await until(() => !app._cfgSaving, 'the file is stored');
    assert.equal(app.bridge.text('config.txt'), FILE.replace('3000', '5000'), 'the file has what was saved');
    assert.match(app.els.cfgEditor.value, /^colon_mode = solid\npage_ms = 7000$/m);
    assert.deepEqual(list(app), [['colon_mode', 'heartbeat', 'solid', ''], ['page_ms', '5000', '7000', '']], 'the clock has read its file again: heartbeat');
});

test('a file that changed on the drive is not overwritten', async () => {
    const app = await config(FILE), theirs = FILE.replace('heartbeat', 'toggle');
    app.box((t) => t.replace('3000', '5000'));
    app.bridge.drive['config.txt'] = theirs;                             // the clock's own menu writes it too
    await app.save();
    assert.equal(app.bridge.text('config.txt'), theirs);
    assert.equal(app.state.cfgSaid, 'config.txt changed on the drive. Check the list, then save again.');
    assert.deepEqual(list(app), [['page_ms', '3000', '5000', '']]);
    await app.save();
    assert.equal(app.bridge.text('config.txt'), theirs.replace('3000', '5000'));
});

/// A file of the drive as the browser hands it out to a page.
const onDisk = (text) => {
    const h = {
        text, queryPermission: async () => 'granted', getFile: async () => ({ name: 'config.txt', arrayBuffer: async () => new TextEncoder().encode(h.text).buffer }),
        createWritable: async () => { let next; return { write: async (b) => { next = new TextDecoder().decode(b); }, close: async () => { h.text = next; } }; },
    };
    return h;
};
test('the same without pccd, in the folder that the person picked', async () => {
    const app = await config(FILE), fh = onDisk(FILE), theirs = FILE.replace('heartbeat', 'toggle');
    app.adoptClockVolume({ name: 'config.txt', text: FILE, bytewise: false, fh, mtime: Date.now(), settings: null });
    app.box((t) => t.replace('3000', '5000'));
    fh.text = theirs;
    await app.save();
    assert.equal(fh.text, theirs);
    assert.equal(app.state.cfgSaid, 'config.txt changed on the drive. Check the list, then save again.');
    assert.deepEqual([list(app), app.state.colon], [[['page_ms', '3000', '5000', '']], 'toggle']);
    pressOn(app, 'devbright', 'SOLID');
    await app.save();
    assert.equal(fh.text, theirs.replace('3000', '5000').replace('toggle', 'solid'));
    assert.deepEqual([list(app), app.cfgEd.edited], [[], false]);
    assert.deepEqual(sent(app, () => app.rv().onDisconnect()).filter((l) => /colon/.test(l)), [], 'the clock goes on as its file says');
});

for (const [route, fh] of [['through pccd', null], ['in the picked folder', onDisk(FILE)]]) test(`a SAVE ${route} finds a newer file: DISCONNECT goes back to that one`, async () => {
    const app = await config(FILE), theirs = FILE + 'text = HOME\r\nMODE_TEXT = on\r\n';
    if (fh) app.adoptClockVolume({ name: 'config.txt', text: FILE, bytewise: false, fh, mtime: Date.now(), settings: null });
    app.box((t) => t.replace('3000', '5000'));
    if (fh) fh.text = theirs; else app.bridge.drive['config.txt'] = theirs;
    await app.save();
    assert.match(app.state.cfgSaid, /changed on the drive/);
    app.els.textInput = { value: 'HELLO' }; app.rv().onSendText();
    assert.deepEqual(sent(app, () => app.rv().onDisconnect()).filter((l) => /text/i.test(l)), ['text = HOME']);
});

test('pccd stores the file, and has no room for a copy of the old one: the app says that', async () => {
    const app = await config(FILE), drive = app.bridge.routes['/drive']; let backup = true;
    app.bridge.routes['/drive'] = async (u, init) => (init.method === 'POST' ? Response.json({ ...await (await drive(u, init)).json(), backup }) : drive(u, init));
    app.box((t) => t.replace('3000', '5000')); await app.save();
    assert.equal(app.state.cfgSaid, 'Saved. The clock reads the file now.');
    backup = false; app.box((t) => t.replace('5000', '4000')); await app.save();
    assert.equal(app.state.cfgSaid, 'Saved. The clock reads the file now. No copy of the old file was kept.');
    assert.match(app.bridge.text('config.txt'), /4000/);
});

test('a SAVE that ends after DISCONNECT changes the file, and nothing in the app', async () => {
    const app = await config(FILE), drive = app.bridge.routes['/drive'];
    app.bridge.routes['/drive'] = async (u, init) => { if (init.method === 'POST') await tick(60); return drive(u, init); };
    app.box((t) => t.replace('3000', '5000'));
    app.rv().onCfgSave();
    await tick(20);
    app.rv().onDisconnect();
    const now = () => [app.cfgEd === app.appCfg, app.cfgEd.from, app.cfgEd.text, app._cfgRead, app.state.cfgSaid], was = now();
    await until(() => !app._cfgSaving, 'the file is stored');
    assert.equal(app.bridge.text('config.txt'), FILE.replace('3000', '5000'));
    assert.deepEqual([was[0], now()], [true, was]);
});

test('SEND sends every line of the list, and counts what went out', async () => {
    // A short file does not name MOON. That says nothing about the firmware.
    const app = await config('MODE_ISO8601_STD = on\r\n');
    app.box((t) => t + 'MODE_MOON = on\nstar_max_mag = 4\n');
    assert.deepEqual(list(app), [['MODE_MOON', 'DEFAULT', 'on', ''], ['star_max_mag', 'DEFAULT', '4', 'SAVE ONLY']]);
    assert.deepEqual(sent(app, () => app.rv().onCfgSend()), ['MODE_MOON = on']);
    assert.match(app.state.cfgSaid, /^1 sent\. .*star_max_mag: with SAVE only\.$/);
    assert.deepEqual(list(app), [['MODE_MOON', 'DEFAULT', 'on', 'CLOCK HAS IT'], ['star_max_mag', 'DEFAULT', '4', 'SAVE ONLY']]);
    assert.deepEqual(sent(app, () => pressOn(app, 'devmodes', 'SUN RISE/SET')), ['MODE_SUN = enabled'], 'the controls work too');
});

test('IMPORT shows its whole difference and sends nothing', async () => {
    const app = await config(FILE);
    let pick;
    app.ref('cfgFile')({ addEventListener: (what, then) => { pick = then; } });
    const n = app.bridge.sent.length, text = Buffer.from('\ufeffMODE_UNIX = on\npage_ms = 3000\ncolon_mode = heartbeat\n');
    await pick({ target: { files: [new Blob([text])], value: 'config.txt' } });
    assert.deepEqual(list(app).map((c) => c.slice(0, 3)), [['MODE_UNIX', 'DEFAULT', 'on'], ['MODE_ISO8601_STD', 'on', 'DEFAULT']]);
    assert.equal(app.bridge.sent.length, n);
    await pick({ target: { files: [new Blob([Buffer.from('# 21\xb0C\nMODE_UNIX = on\n', 'latin1')])], value: 'config.txt' } });
    assert.equal(app.els.cfgEditor.value, '# 21°C\nMODE_UNIX = on\n');
});

// What one clock has learned about its two crystals. Another clock's numbers are wrong for it.
const MODEL = 'tc_t0 = 40\r\ntc_hse_b = -0.0312\r\ntc_hse_c = 0.00114\r\ntc_lse_a = 18.68\r\ntc_lse_b = -0.41\r\ntc_lse_c = -0.0335\r\ntc_seed_lo = 21\r\ntc_seed_hi = 47\r\ntc_seed = on\r\n';
const OTHER = 'MODE_UNIX = on\ntc_learn = off\ntc_t0 = 35\ntc_lse_a = 7\ntc_lse_b = 1\ntc_lse_c = -0.05\ntc_seed_lo = 10\ntc_seed_hi = 30\ntc_seed = on\n';
const model = (text) => text.split(/\r?\n/).filter((l) => /^tc_(t0|hse|lse|seed)/.test(l));
const pickFile = (app) => { let pick; app.ref('cfgFile')({ addEventListener: (what, then) => { pick = then; } }); return (text) => pick({ target: { files: [new Blob([Buffer.from(text)])], value: 'config.txt' } }); };
test('IMPORT keeps the temperature model that this clock has in its file', async () => {
    const app = await config(FILE + 'tc_learn = on\r\n' + MODEL), pick = pickFile(app), tc = () => list(app).filter((c) => /^tc_/.test(c[0])).map((c) => c.slice(0, 3));
    await pick(OTHER);
    assert.deepEqual([tc(), app.state.cfgSaid], [[['tc_learn', 'on', 'off']], 'The clock keeps its own temperature model.'], 'the file of another clock: a switch is a setting, the numbers are not');
    await pick('MODE_UNIX = on\n');
    assert.deepEqual(tc(), [['tc_learn', 'on', 'DEFAULT']], 'a file without a model');
    await app.save();
    assert.deepEqual(model(app.bridge.text('config.txt')), model(MODEL));
});
test('IMPORT brings a temperature model to a clock whose file has none', async () => {
    const app = await config(FILE), pick = pickFile(app);
    await pick(FILE + MODEL);
    assert.deepEqual([list(app).map((c) => c[0]), app.state.cfgSaid], [model(MODEL).map((l) => l.split(' ')[0]).filter((k) => k !== 'tc_t0'), ''], 'tc_t0 is 40 without a line too');
    await app.save();
    assert.equal(app.bridge.text('config.txt'), FILE + MODEL);
});

/// SETTINGS.BIN with one choice of the clock's menu that stands: the colon (0 slowfade, 1 heartbeat, 4 toggle, 5 solid).
function menuColon(colon) {
    const u8 = new Uint8Array(16384).fill(0xff), dv = new DataView(u8.buffer);
    u8.fill(0, 0, 128);
    dv.setUint32(0, EE_MAGIC, true); dv.setUint32(4, 7, true); dv.setUint16(8, EE_SCHEMA, true); dv.setUint16(14, 1 << 2, true);
    u8[26] = colon;
    dv.setUint16(62, crc16ccitt(u8.subarray(0, 62), 62), true);
    dv.setUint32(64, EE_XMAGIC, true); dv.setUint32(68, 7, true); dv.setUint16(72, EE_XSCHEMA, true);
    dv.setUint16(126, crc16ccitt(u8.subarray(64, 126), 62), true);
    return u8;
}
test('the choices of the clock\'s menu are read again when their answer got lost', async () => {
    const app = await startApp({ files: { 'config.txt': FILE, 'SETTINGS.BIN': menuColon(5) }, lost: (path, n) => path === '/drive' && n === 2 });
    await until(() => app.appMode() === 'connected' && app.cfgEd.from === 'clock', 'the clock connects and its file is read');
    run(app, 2);
    assert.deepEqual([app.state.colon, app.rv().menuOvrRows.map((r) => [r.label, r.value])], ['solid', [['COLON', 'SOLID']]]);
});
test('MERGE takes the choices of the clock\'s menu that stand, and after a SAVE that beat them, none', async () => {
    const app = await config({ 'config.txt': FILE, 'SETTINGS.BIN': menuColon(5) }), menu = () => app.rv().menuOvrRows.map((r) => [r.label, r.value, r.tag]);
    run(app, 2);
    assert.deepEqual([app.state.colon, menu(), list(app)], ['solid', [['COLON', 'SOLID', 'OVERRIDES config.txt']], []]);
    app.rv().onMenuOvrMerge();
    assert.deepEqual(list(app), [['colon_mode', 'heartbeat', 'solid', 'CLOCK HAS IT']]);
    pressOn(app, 'devbright', 'TOGGLE');
    await app.save();
    assert.equal(app.bridge.text('config.txt'), FILE.replace('heartbeat', 'toggle'));
    assert.deepEqual([app.state.colon, menu()], ['toggle', []]);
    app.rv().onMenuOvrMerge();
    assert.deepEqual([list(app), app.cfgEd.edited], [[], false]);
});
