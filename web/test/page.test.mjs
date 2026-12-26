// index.html against the app: every control does something, and every name in it has a value.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { startApp } from './app.mjs';
import { tick } from './fakes.mjs';

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8').replace(/<!--[\s\S]*?-->/g, (c) => c.replace(/[^\n]/g, '')).replace(/hint-placeholder-\w+="[^"]*"/g, '');
const line = (at) => html.slice(0, at).split('\n').length;

test('every button and field is connected', () => {
    const loose = [...html.matchAll(/<(input|select|textarea|button)\b[^>]*>/g)].filter((m) => !/\son[A-Z]\w*=|\sref=/.test(m[0]));
    assert.deepEqual(loose.map((m) => `line ${line(m.index)}: ${m[0].slice(0, 80)}`), []);
});

test('no field for a time or a number starts with a name of the page as its value', () => {
    // The browser reads the page before the app does. Such a field then gets "{{name}}" as its value, which is no time
    // and no number, and the browser says so in the console at each load. defaultValue is no attribute of HTML.
    const typed = [...html.matchAll(/<input\b[^>]*\btype="(?:time|date|datetime-local|month|week|number|color)"[^>]*>/g)].filter((m) => /\svalue="[^"]*\{\{/.test(m[0]));
    assert.deepEqual(typed.map((m) => `line ${line(m.index)}: ${m[0].slice(0, 90)}`), []);
});

/// What the app works out for the page, in Standby and with a recorder.
async function values() {
    const recorder = { history: { from: '2026-12-23', days: 2, bytes: 1000, retain: 365, stream: { from: '2026-12-23T23', hours: 2, bytes: 1000, retain: 30 } } };
    return { ...(await startApp({ pccd: false })).rv(), ...(await startApp({ clock: false, health: recorder })).rv() };
}
const body = html.slice(html.indexOf('<body')), rows = new Set([...body.matchAll(/<sc-for\b[^>]*\bas="(\w+)"/g)].map((m) => m[1]));
const names = new Set([...body.matchAll(/\{\{\s*([^}]+?)\s*\}\}/g)].map((m) => m[1]).filter((n) => !rows.has(n.split('.')[0])));

test('every name in the page has a value', async () => {
    const rv = await values();
    assert.ok(names.size > 300, names.size + ' names');
    assert.deepEqual([...names].filter((n) => rv[n] === undefined && !/^ref[A-Z]/.test(n)), []);       // ref…: an element, which the app finds by that name
});

test('the app has nothing left over: no value, no element and no method that nobody uses', async () => {
    const code = readFileSync(new URL('../js/app-controller.js', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\/|(?<![:'"`\\])\/\/[^\n]*/g, ' ');
    const rack = new Set([...code.matchAll(/\bv\.(\w+)/g)].map((m) => m[1]));                  // the readouts on top take theirs from the same values
    assert.deepEqual(Object.keys(await values()).filter((n) => !names.has(n) && !rack.has(n)), []);
    const elements = [...code.matchAll(/(?:this\.els|\bE)\.([a-z]\w*)/g)].map((m) => 'ref' + m[1][0].toUpperCase() + m[1].slice(1));
    assert.ok(elements.length > 60);
    assert.deepEqual([...new Set(elements)].filter((n) => !names.has(n)), []);
    const methods = [...code.matchAll(/^  (?:async |get )?([a-z_]\w*)\([^)]*\) \{/gmi)].map((m) => m[1]), count = (n) => (code.match(new RegExp(`(?<![\\w$])${n}(?![\\w$])`, 'g')) || []).length;
    assert.ok(methods.length > 200, methods.length + ' methods');
    assert.deepEqual(methods.filter((n) => count(n) < 2 && !['constructor', 'componentDidMount', 'ref'].includes(n)), []);
});

test('the page has an icon, a manifest, and a text for shared links', () => {
    const site = new URL('../', import.meta.url), head = html.slice(0, html.indexOf('</head>')), css = readFileSync(new URL('css/base.css', site), 'utf8');
    const meta = (name) => (head.match(new RegExp(`<meta (?:name|property)="${name}" content="([^"]*)"`)) || [])[1];
    const links = [...head.matchAll(/<link rel="(icon|apple-touch-icon|manifest)" href="([^"]+)"/g)];
    assert.deepEqual(links.map((l) => l[1]), ['icon', 'icon', 'apple-touch-icon', 'manifest']);
    for (const [, , file] of links) assert.ok(existsSync(new URL(file, site)), file);
    const m = JSON.parse(readFileSync(new URL('manifest.webmanifest', site), 'utf8'));
    for (const { src, sizes, type } of m.icons) {
        const file = readFileSync(new URL(src, site));
        if (type === 'image/png') assert.equal(`${file.readUInt32BE(16)}x${file.readUInt32BE(20)}`, sizes, src);
        else assert.match(file.toString(), /^<svg /);
    }
    assert.deepEqual([meta('og:title'), meta('og:description'), meta('description')], [m.name, m.description, m.description]);
    assert.ok(existsSync(new URL(meta('og:image').replace(meta('og:url'), ''), site)), meta('og:image'));
    assert.deepEqual([m.theme_color, m.background_color, css.match(/data-theme="dark"\] \{[^}]*--bg:(#\w+)/)[1]], [meta('theme-color'), meta('theme-color'), meta('theme-color')]);
});

test('without JavaScript the page says what it needs, and hides the rest', () => {
    assert.match(html.slice(0, html.indexOf('</head>')), /<noscript><style>#root\{display:none\}<\/style><\/noscript>/);
    assert.match(html.slice(html.indexOf('<body>')), /^<body>\s*<noscript><p class="nojs">[^<]*needs JavaScript\.[^<]*<\/p><\/noscript>/);
});

test('the browser\'s own bar follows the theme', async () => {
    const app = await startApp({ pccd: false, local: { 'pccweb.theme': 'light' } }), bar = document.querySelector('meta[name="theme-color"]');
    assert.equal(bar.content, 'light --bg');
    app.setTheme('dark'); await tick();
    assert.equal(bar.content, 'dark --bg');
});

test('the README names every module, and none that is gone', () => {
    const at = (name) => new URL('../js/' + name, import.meta.url), tree = readFileSync(at('../README.md'), 'utf8').match(/└── js\/\n([\s\S]*?)```/)[1];
    const named = [...tree.replace(/#.*/g, '').matchAll(/[\w-]+\.m?js\b/g)].map((m) => m[0]), there = readdirSync(at('.')).filter((n) => /\.m?js$/.test(n) && !n.includes('.test.'));
    assert.deepEqual([named.filter((n) => !there.includes(n)), there.filter((n) => !named.includes(n))], [[], []]);
});
