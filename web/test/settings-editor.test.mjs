// What SEND and SAVE would change, and that both do no more than that.
import test from 'node:test';
import assert from 'node:assert/strict';
import { fakeBridge } from './fakes.mjs';
import { DEFAULT_CONFIG } from '../js/default-config.js';
import { changes, readSettings, setLines } from '../js/clock-settings.js';
import { SettingsEditor, valueText } from '../js/settings-editor.js';
import { BridgeClock } from '../js/serial.js';

const FILE = '# my clock\r\nMODE_ISO8601_STD = enabled\r\nMODE_MOON = enabled\r\nbrightness = 0.5\r\ncolon_mode = solid\r\npage_ms = 3000\r\nMATRIX_FREQUENCY = 40000\r\nzone_override = Etc/UTC\r\n';
const short = (rows) => rows.map((r) => `${r.key}: ${r.from} > ${r.to}`);

test('one edited line is one change and one command', () => {
    const ed = new SettingsEditor();
    ed.load(FILE);
    assert.deepEqual([ed.rows(), ed.fileRows(), ed.edited], [[], [], false]);
    ed.edit(FILE.replace('page_ms = 3000', 'page_ms = 5000'));
    assert.deepEqual(short(ed.rows()), ['page_ms: 3000 > 5000']);
    assert.deepEqual(ed.apply(), { send: ['page_ms = 5000'], needFile: [] });
    assert.deepEqual(ed.rows(), [], 'the clock runs it');
    assert.deepEqual(short(ed.fileRows()), ['page_ms: 3000 > 5000'], 'the file does not hold it yet');
    ed.edit(FILE);
    assert.deepEqual(short(ed.rows()), ['page_ms: 5000 > 3000'], 'back again is a change too');
    ed.edit(FILE.replace('page_ms = 3000', 'page_ms = 5000'));
    ed.saved(ed.text);
    assert.deepEqual([ed.rows(), ed.fileRows(), ed.edited], [[], [], false]);
});

test('an unedited file stays that file, byte for byte, though the page\'s text box drops its \\r', () => {
    const ed = new SettingsEditor(), box = FILE.replace(/\r\n/g, '\n');
    ed.load(FILE);
    ed.edit(box);
    assert.deepEqual([ed.edited, ed.text], [false, FILE]);
    ed.edit(box.replace('page_ms = 3000', 'page_ms = 5000'));
    assert.equal(ed.text, FILE.replace('page_ms = 3000', 'page_ms = 5000'));
});

test('a comment is an edit of the file and no change on the clock', () => {
    const ed = new SettingsEditor();
    ed.load(FILE);
    ed.edit('# the shelf\r\n' + FILE);
    assert.deepEqual([ed.rows(), ed.fileRows(), ed.edited], [[], [], true]);
    ed.revert();
    assert.equal(ed.text, FILE);
});

test('a line that serial cannot undo is marked, and left to config.txt', () => {
    const ed = new SettingsEditor();
    ed.load(FILE);
    ed.edit(FILE.replace('zone_override = Etc/UTC\r\n', '').replace('0.5', '2000') + 'star_max_mag = 3\r\n');
    assert.deepEqual(ed.rows().map((r) => [r.key, r.fileOnly]).sort(), [['brightness', false], ['star_max_mag', true], ['zone_override', false]]);
    assert.deepEqual(ed.apply(), { send: ['brightness = 2000', 'zone_override = auto'], needFile: ['star_max_mag'] });
    assert.deepEqual(short(ed.fileRows()).length, 3);
});

test('the automatic zone takes the line out of the file', () => {
    const ed = new SettingsEditor();
    ed.load(FILE);
    ed.sent('zone_override = auto');
    assert.equal(ed.text, FILE.replace('zone_override', '#zone_override'));
    assert.deepEqual([ed.list().map((r) => [r.key, valueText(r.key, r.from), valueText(r.key, r.to), r.on])], [[['zone_override', 'Etc/UTC', 'AUTO', 'save']]]);
    ed.sent('zone_override = Etc/UTC');
    assert.equal(ed.text, FILE);
});

test('without the clock\'s file only the edited lines are sent', () => {
    const ed = new SettingsEditor();
    ed.load(DEFAULT_CONFIG, 'unread');
    assert.deepEqual(ed.rows(), []);
    ed.edit(DEFAULT_CONFIG.replace(/^colon_mode = .*$/m, 'colon_mode = toggle'));
    assert.deepEqual(ed.rows(), [{ key: 'colon_mode', from: undefined, to: 'toggle', fileOnly: false }]);
    assert.deepEqual(ed.fileRows(), []);
    assert.deepEqual(ed.apply().send, ['colon_mode = toggle']);
    assert.deepEqual(ed.rows(), []);
});

test('the choices of the clock\'s own menu are what it runs', () => {
    const ed = new SettingsEditor(), menu = [['brightness', '1000'], ['MODE_MOON', 'off']];
    ed.load(FILE, 'clock', menu);
    assert.deepEqual([ed.rows(), ed.fileRows()], [[], []], 'nothing was edited');
    ed.edit(FILE.replace('brightness = 0.5', 'brightness = 0.7'));
    assert.deepEqual(short(ed.rows()), ['brightness: 1000 > 0.7'], 'from what the clock runs, not from the file');
    ed.edit(setLines(FILE, menu));
    assert.deepEqual(ed.rows(), [], 'the clock has them already');
    assert.deepEqual(short(ed.fileRows()).sort(), ['MODE_MOON: enabled > off', 'brightness: 0.5 > 1000']);
    // A saved line takes its setting back from the menu; the other choice stands.
    ed.edit(FILE.replace('brightness = 0.5', 'brightness = 0.7'));
    ed.saved(ed.text, menu.slice(1));
    ed.edit(ed.text.replace('MODE_MOON = enabled', 'MODE_MOON = on').replace('0.7', '0.9'));
    assert.deepEqual(short(ed.rows()), ['brightness: 0.7 > 0.9']);
});

test('what another control sent is in the text, ready to be saved', () => {
    const ed = new SettingsEditor();
    ed.load(FILE);
    for (const l of ['MODE_TEXT = enabled', 'text = HI', 'nmea = all', 'pps = on', 'tc_dump = on', 'MODE_STANDBY = enabled', 'reboot', 'page_ms = 3000', 'MODE_MOON = on'])
        assert.equal(ed.sent(l), false, l);
    assert.equal(ed.text, FILE);
    assert.equal(ed.sent('colon_mode = heartbeat'), true);
    assert.equal(ed.sent('brightness = '), true, 'automatic again');
    assert.deepEqual(ed.rows(), []);
    assert.deepEqual(short(ed.fileRows()).sort(), ['brightness: 0.5 > null', 'colon_mode: solid > heartbeat']);
    assert.equal(ed.text, FILE.replace('solid', 'heartbeat').replace('brightness', '#brightness'));
});

test('sending a line that was taken out does not put it back in the text', () => {
    const ed = new SettingsEditor();
    ed.load(FILE);
    const text = FILE.replace('page_ms = 3000\r\n', '').replace('MODE_MOON = enabled\r\n', '').replace('brightness = 0.5\r\n', '');
    ed.edit(text);
    const { send } = ed.apply();
    assert.deepEqual([...send].sort(), ['MODE_MOON = off', 'brightness = ', 'page_ms = 0']);
    for (const line of send) assert.equal(ed.sent(line), false, line);        // the app tells the editor of every line it sends
    assert.equal(ed.text, text);
    assert.deepEqual(ed.rows(), []);
});

test('an import shows its whole difference, and a read that comes later keeps the edits', () => {
    const ed = new SettingsEditor();
    ed.load(FILE);
    ed.edit('MODE_UNIX = enabled\nMATRIX_FREQUENCY = 40000\n');
    assert.deepEqual(ed.rows().map((r) => r.key).sort(), ['MODE_ISO8601_STD', 'MODE_MOON', 'MODE_UNIX', 'brightness', 'colon_mode', 'page_ms', 'zone_override']);
    ed.load(FILE.replace('page_ms = 3000', 'page_ms = 4000'), 'clock', [], true);
    assert.equal(ed.text, 'MODE_UNIX = enabled\r\nMATRIX_FREQUENCY = 40000\r\n', 'the text stays whole, with the line ends of the file');
    assert.ok(short(ed.fileRows()).includes('page_ms: 4000 > null'));
    ed.load(FILE, 'clock');
    assert.equal(ed.text, FILE);
    // Typed before the file was read: the changed line goes onto the clock's own text.
    ed.load(DEFAULT_CONFIG, 'unread');
    ed.edit(DEFAULT_CONFIG.replace(/^page_ms = .*$/m, 'page_ms = 9000'));
    ed.load(FILE, 'clock', [], true);
    assert.equal(ed.text, FILE.replace('page_ms = 3000', 'page_ms = 9000'));
});

test('after a lost connection the edits stay, and what was sent counts as an edit again', () => {
    const ed = new SettingsEditor();
    ed.load(FILE);
    ed.edit(FILE.replace('page_ms = 3000', 'page_ms = 5000'));
    ed.apply();
    ed.unread();
    assert.deepEqual(ed.rows(), [{ key: 'page_ms', from: undefined, to: '5000', fileOnly: false }]);
    ed.load(FILE, 'clock', [], true);                // it had restarted
    assert.deepEqual(short(ed.rows()), ['page_ms: 3000 > 5000']);
});

test('a file that changed on the drive gets the edited settings, and keeps its own changes', () => {
    const ed = new SettingsEditor(), theirs = FILE.replace('colon_mode = solid', 'colon_mode = toggle');
    ed.load(FILE);
    ed.edit(FILE.replace('page_ms = 3000', 'page_ms = 5000'));
    ed.load(theirs, 'clock', [], true);
    assert.equal(ed.text, theirs.replace('page_ms = 3000', 'page_ms = 5000'));
    assert.deepEqual(short(ed.fileRows()), ['page_ms: 3000 > 5000']);
    // With a comment of its own too, and the file changes once more.
    ed.edit('# the shelf\r\n' + ed.text);
    ed.load(FILE, 'clock', [], true);
    assert.equal(ed.text, '# the shelf\r\n' + FILE.replace('page_ms = 3000', 'page_ms = 5000'));
    assert.deepEqual(short(ed.fileRows()), ['page_ms: 3000 > 5000']);
});

test('a comment is typed while somebody else changes the file: both edits stay', () => {
    const after = (mine, theirs, base = FILE) => { const ed = new SettingsEditor(); ed.load(base); ed.edit(mine); ed.load(theirs, 'clock', [], true); return ed; };
    const mine = FILE.replace('page_ms', '# slower\r\npage_ms');
    // The menu of the clock changed page_ms, and pccd wrote it.
    let ed = after(mine, FILE.replace('page_ms = 3000', 'page_ms = 2250'));
    assert.deepEqual([ed.text, ed.list()], [mine.replace('page_ms = 3000', 'page_ms = 2250'), []]);
    // Another tab wrote two comments, and a setting that this text does not have.
    const theirs = '# in the hall\r\n' + FILE + '# since May\r\nstar_max_mag = 3\r\n';
    ed = after(mine, theirs);
    assert.equal(ed.text, theirs.replace('page_ms', '# slower\r\npage_ms'));
    // A line that was taken out here stays out, although the other one changed it.
    ed = after(FILE.replace('page_ms = 3000\r\n', ''), FILE.replace('page_ms = 3000', 'page_ms = 2250'));
    assert.deepEqual([ed.text, short(ed.fileRows())], [FILE.replace('page_ms = 3000\r\n', ''), ['page_ms: 2250 > null']]);
    // A line that only moved has the value of the other one.
    ed = after('page_ms = 3000\r\n' + FILE.replace('page_ms = 3000\r\n', ''), FILE.replace('page_ms = 3000', 'page_ms = 2250'));
    assert.deepEqual([ed.fileRows(), /^page_ms = 2250\r$/m.test(ed.text)], [[], true]);
    // The same line in both: this text counts, and the list says so.
    ed = after(FILE.replace('3000', '9000'), FILE.replace('3000', '2250'));
    assert.deepEqual([ed.text, short(ed.fileRows())], [FILE.replace('3000', '9000'), ['page_ms: 2250 > 9000']]);
});

test('another clock is plugged in: its file keeps its own lines', () => {
    const own = (t) => FILE + t, ed = new SettingsEditor();
    ed.load(own('tc_lse_a = 1.11\r\n'));
    ed.edit(ed.text.replace('# my clock\r\n', '# my clock\r\n# in the hall\r\n'));
    ed.unread();
    const second = own('tc_lse_a = 7.77\r\n').replace('# my clock', '# the kitchen').replace('3000', '2000');
    ed.load(second, 'clock', [], true);
    assert.deepEqual([ed.fileRows(), ed.text.replace('# in the hall\r\n', '')], [[], second]);
});

test('two edits of one file, put together: 3,000 random pairs', () => {
    let seed = 7; const dice = (n) => (seed = (seed * 48271) % 2147483647) % n;
    const KEYS = ['page_ms', 'brightness', 'MATRIX_FREQUENCY', 'colon_floor', 'star_max_mag', 'tc_t0'], line = () => (dice(4) ? `${KEYS[dice(6)]} = ${1000 + dice(50) * 100}` : dice(3) ? `# note ${dice(1000)}` : '');
    const change = (list) => { const out = [...list]; for (let n = 1 + dice(3); n > 0; n--) { const at = dice(out.length + 1), how = dice(3); if (how === 0) out.splice(at, 0, line()); else if (how === 1) out.splice(at, 1); else if (at < out.length) out[at] = line(); } return out; };
    const comments = (list) => list.filter((l) => l[0] === '#');
    for (let i = 0; i < 3000; i++) {
        const end = dice(2) ? '\r\n' : '\n', text = (list) => list.join(end) + (list.length ? end : ''), base = Array.from({ length: 1 + dice(12) }, line), mine = change(base), theirs = change(base);
        const ed = new SettingsEditor(); ed.load(text(base)); ed.edit(text(mine)); ed.load(text(theirs), 'clock', [], true);
        const got = ed.text.split(/\r?\n/), what = JSON.stringify({ base, mine, theirs, got }), left = comments(got);
        // The settings: those of the other one, with what was changed here. Nothing else.
        const want = new Map(readSettings(text(theirs))); for (const c of changes(text(base), text(mine))) if (c.to == null) want.delete(c.key.toLowerCase()); else want.set(c.key.toLowerCase(), { key: c.key, value: c.to });
        assert.deepEqual(changes(want, ed.text), [], what);
        // The comments: no one's is lost, except where one of the two took it out.
        for (const [a, b] of [[mine, theirs], [theirs, mine]]) for (const c of comments(a)) if (!base.includes(c) || b.includes(c)) assert.ok(left.includes(c), c + ' ' + what);
        assert.ok(!end.includes('\r') || !/[^\r]\n/.test(ed.text), 'the line ends of the file ' + what);
    }
});

test('what was sent before the drive was read is running still', () => {
    const ed = new SettingsEditor();
    ed.load(DEFAULT_CONFIG, 'unread');
    ed.sent('page_ms = 5000');                       // a control, in the first moments
    ed.load(FILE, 'clock', [], true);
    assert.deepEqual([ed.known('page_ms'), ed.list().map((c) => [c.key, c.from, c.to, c.on])], ['5000', [['page_ms', '3000', '5000', 'save']]]);
    assert.equal(ed.text, FILE.replace('3000', '5000'));
});

test('after SEND, a key that only the file can change is still to be saved', () => {
    const ed = new SettingsEditor(), file = FILE + 'star_max_mag = 4\r\n';
    ed.load(file);
    ed.edit(file.replace('= 4\r', '= 3\r').replace('3000', '5000'));
    assert.deepEqual(ed.apply(), { send: ['page_ms = 5000'], needFile: ['star_max_mag'] });
    assert.deepEqual(ed.list().map((c) => [c.key, c.on]), [['page_ms', 'save'], ['star_max_mag', 'file']]);
    assert.equal(ed.known('star_max_mag'), '4');
    ed.saved(ed.text);
    assert.deepEqual([ed.list(), ed.known('star_max_mag')], [[], '3']);
    // The emulator starts anew with the text, so it takes every key.
    const own = new SettingsEditor(file);
    own.edit(file.replace('= 4\r', '= 3\r'));
    own.apply();
    assert.deepEqual([own.known('star_max_mag'), own.edited], ['3', false]);
});

test('SAVE does not undo what was sent for a key that the file does not name', () => {
    const ed = new SettingsEditor();
    ed.load(FILE);
    ed.sent('significance_fade = on');
    ed.revert();                                     // out of the text again, but it runs
    ed.edit(FILE.replace('3000', '5000'));
    ed.saved(ed.text);
    assert.deepEqual([ed.known('significance_fade'), ed.known('page_ms')], ['on', '5000']);
    ed.load(ed.text, 'clock', [], true);
    assert.equal(ed.known('page_ms'), '5000');
});

test('what was edited back while SAVE wrote is an edit', () => {
    const ed = new SettingsEditor();
    ed.load(FILE);
    const saved = FILE.replace('3000', '5000');
    ed.edit(saved);
    ed.edit(FILE);                                   // while the drive writes
    ed.saved(saved);
    assert.deepEqual([ed.text, short(ed.fileRows())], [FILE, ['page_ms: 5000 > 3000']]);
});

test('reading the drive again does not forget what was sent', () => {
    const ed = new SettingsEditor();
    ed.load(FILE);
    ed.sent('page_ms = 5000');
    ed.sent('significance_fade = on');
    ed.load(FILE, 'clock', [], true);
    assert.deepEqual(ed.rows(), [], 'the same file: the clock did not read it again');
    assert.deepEqual(ed.fileRows().map((r) => r.key).sort(), ['page_ms', 'significance_fade']);
    // Another file: the clock has read it, and a key that it names is the file's again.
    ed.load(FILE.replace('colon_mode = solid', 'colon_mode = toggle'), 'clock', [], true);
    assert.deepEqual(short(ed.rows()), ['page_ms: 3000 > 5000']);
    // Another visit starts from nothing.
    ed.revert(); ed.unread(); ed.load(FILE, 'clock', [], true);
    assert.deepEqual([ed.rows(), ed.fileRows()], [[], []]);
});

test('the list says where each change goes', () => {
    const ed = new SettingsEditor();
    ed.load(FILE);
    ed.sent('colon_mode = toggle');
    ed.edit(ed.text.replace('page_ms = 3000', 'page_ms = 5000').replace('zone_override = Etc/UTC', 'star_max_mag = 3'));
    assert.deepEqual(ed.list().map((c) => [c.key, c.on]).sort(), [['colon_mode', 'save'], ['page_ms', 'both'], ['star_max_mag', 'file'], ['zone_override', 'both']]);
    ed.apply();
    ed.edit(FILE);
    assert.deepEqual(ed.list().map((c) => [c.key, c.from, c.to, c.on]).sort(), [['colon_mode', 'toggle', 'solid', 'send'], ['page_ms', '5000', '3000', 'send'], ['zone_override', null, 'Etc/UTC', 'send']]);
    assert.deepEqual([valueText('page_ms', null), valueText('zone_override', 'UTC'), valueText('brightness', ''), valueText('text', ''), valueText('pps', undefined)], ['DEFAULT', 'AUTO', 'AUTO', '(EMPTY)', '?']);
});

test('pccd stores a text only over the one that was read', async () => {
    const b = fakeBridge(), asked = [];
    const reply = (status, body, headers = {}) => new Response(body, { status, headers });
    b.routes['/drive'] = (url, init) => {
        asked.push([init && init.method || 'GET', url.searchParams.get('was')]);
        if (!init || init.method !== 'POST') return reply(200, FILE, { 'X-Mtime': '1798027200', 'X-Version': 'v1' });
        return url.searchParams.get('was') === 'old' ? reply(409, 'config.txt has changed since it was read\n') : reply(200, '{"ok":true,"version":"v2"}');
    };
    const r = await BridgeClock.driveRead('config.txt');
    assert.deepEqual([new TextDecoder().decode(r.bytes), r.mtime, r.version], [FILE, 1798027200000, 'v1']);
    assert.equal((await BridgeClock.driveWrite('config.txt', 'x', 'v1')).version, 'v2');
    await assert.rejects(BridgeClock.driveWrite('config.txt', 'x', 'old'), (e) => e.changed === true);
    await BridgeClock.driveWrite('config.txt', 'x', null);          // a pccd that names no version
    assert.deepEqual(asked, [['GET', null], ['POST', 'v1'], ['POST', 'old'], ['POST', null]]);
});
