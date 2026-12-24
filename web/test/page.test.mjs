// index.html against the app: every control does something, and every name in it has a value.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { startApp } from './app.mjs';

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
