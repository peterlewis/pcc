// index.html against the app: every control does something, and every name in it has a value.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { startApp } from './app.mjs';
import { tick } from './fakes.mjs';

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8').replace(/<!--[\s\S]*?-->/g, (c) => c.replace(/[^\n]/g, '')).replace(/hint-placeholder-\w+="[^"]*"/g, '');
const line = (at) => html.slice(0, at).split('\n').length;

test('every button and field is connected', () => {
    const loose = [...html.matchAll(/<(input|select|textarea|button)\b[^>]*>/g)].filter((m) => !/\son[A-Z]\w*=|\sref=/.test(m[0]));
    assert.deepEqual(loose.map((m) => `line ${line(m.index)}: ${m[0].slice(0, 80)}`), []);
});

test('every name in the page has a value', async () => {
    const recorder = { history: { from: '2026-12-23', days: 2, bytes: 1000, retain: 365, stream: { from: '2026-12-23T23', hours: 2, bytes: 1000, retain: 30 } } };
    const rv = { ...(await startApp({ pccd: false })).rv(), ...(await startApp({ clock: false, health: recorder })).rv() }, body = html.slice(html.indexOf('<body'));
    const rows = new Set([...body.matchAll(/<sc-for\b[^>]*\bas="(\w+)"/g)].map((m) => m[1]));
    const names = new Set([...body.matchAll(/\{\{\s*([^}]+?)\s*\}\}/g)].map((m) => m[1]).filter((n) => !rows.has(n.split('.')[0]) && !/^ref[A-Z]/.test(n)));   // ref…: the page's elements
    assert.ok(names.size > 500, names.size + ' names');
    assert.deepEqual([...names].filter((n) => rv[n] === undefined), []);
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
