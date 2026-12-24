// The rooms that are made of the kit's parts: what each of them keeps to, whatever the app shows.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { inside, startApp, withClock, withSim } from './app.mjs';
import { all, has, name, one, show, words } from './markup.mjs';

const MOVED = ['display', 'satellites', 'signal', 'position', 'ground', 'archive', 'export', 'timing', 'connect', 'devmodes', 'devbright', 'devconfig', 'devadvanced', 'devupdates', 'datalink'];

const read = (file) => readFileSync(new URL('../' + file, import.meta.url), 'utf8'), page = read('index.html');
const kit = new Set([...read('css/pcc-components.css').replace(/\/\*[\s\S]*?\*\/|\{[^{}]*\}/g, ' ').matchAll(/\.([a-z][\w-]*)/g)].map((m) => m[1]));
/// Its markup. FACE is in two places: the clock, above the readouts, and the modules.
const source = (room) => page.split(/(?=<sc-if value="\{\{(?:sec_|rackOn))/).filter((part) => part.startsWith(`<sc-if value="{{sec_${room}}}"`)).join('').split('<script')[0];
const tags = (html) => [...html.matchAll(/<([a-z][\w-]*)((?:\s+[\w:-]+(?:="[^"]*")?)*)\s*\/?>/gi)].map(([, tag, attrs]) => ({ tag: tag.toLowerCase(), ...Object.fromEntries([...attrs.matchAll(/([\w:-]+)(?:="([^"]*)")?/g)].map((a) => [a[1].toLowerCase(), a[2] ?? ''])) }));

for (const room of MOVED) test(`${room}: made of the kit's parts`, () => {
    const list = tags(source(room));
    assert.ok(list.length > 10);
    assert.deepEqual(list.filter((t) => 'style' in t || 'style-hover' in t), [], 'no style of its own');
    assert.deepEqual(list.flatMap((t) => (t.class || '').split(/\s+/)).filter((c) => c && !kit.has(c)), [], 'no class that the kit does not have');
    assert.deepEqual(list.filter((t) => t.onclick && !['button', 'a', 'input'].includes(t.tag)), [], 'what can be clicked can be reached with the keys');
    const drawn = list.filter((t) => t.tag === 'canvas' && !/^\{\{refDisp/.test(t.ref));     // the boards of the clock are one picture, with one name
    assert.deepEqual(drawn.filter((t) => !(['img', 'slider'].includes(t.role) && t['aria-label'])), [], 'a picture has a name');
    assert.deepEqual(list.filter((t) => t.type === 'range' && !(t.oninput && !t.onchange)), [], 'a slider works while it moves');
    const plots = list.filter((t) => (t.class || '').split(/\s+/).includes('plot')).length;
    assert.equal(drawn.length, plots, 'and a frame');
});

const STATES = ['', 'live', 'sim', 'warn', 'stale', 'absent', 'alert', 'rec'];
/// Every moved room as the app shows it now.
function look(app, state) {
    Object.defineProperty(app, 'DATALINK_SHOW', { get: () => true });      // not on the page yet
    for (const room of MOVED) {
        app.go(room);
        const box = one(show(app), '.page'), at = `${room}, ${state}`;
        assert.deepEqual(all(box).filter((el) => ['BUTTON', 'INPUT', 'SELECT', 'TEXTAREA', 'A'].includes(el.tagName) && !name(el)).length, 0, at + ': each control has a name');
        assert.deepEqual(all(box, (el) => has(el, 'data-state')).map((el) => el.getAttribute('data-state')).filter((s) => !STATES.includes(s)), [], at + ': a state is one of the kit\'s words');
        assert.deepEqual(all(box, '.seg__btn').filter((b) => !['true', 'false'].includes(b.getAttribute('aria-pressed'))).length, 0, at + ': one of a few says which');
        for (const seg of all(box, '.seg')) assert.equal(all(seg, '.seg__btn').filter((b) => b.getAttribute('aria-pressed') === 'true').length, 1, at);
        assert.doesNotMatch(words(box), /undefined|\bNaN\b|\bnull\b|\[object|\{\{/, at);
        const heads = all(box, (el) => /^H\d$/.test(el.tagName)).map((el) => +el.tagName[1]);
        assert.ok(heads[0] === 1 && heads.every((n, i) => !i || n <= heads[i - 1] + 1), `${at}: the headings are in order, ${heads}`);
        for (const mod of all(box, '.mod')) assert.ok(all(mod, 'h2').length === 1 && words(one(mod, 'h2')), at + ': each module has a title');
    }
}
test('the rooms in Standby', async () => look(inside(await startApp({ pccd: false })), 'Standby'));
test('the rooms in a simulation', async (t) => look(await withSim(t), 'simulation'));
test('the rooms with a clock', async () => look(await withClock(), 'clock'));
