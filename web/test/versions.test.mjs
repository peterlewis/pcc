// The dev server serves the modules as they are, and `?v=N` makes a browser fetch a changed one. A module
// imported under two numbers, or once without one, would load twice, as two separate copies.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve, dirname, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const web = resolve(dirname(fileURLToPath(import.meta.url)), '..');

test('every module has one version number', () => {
    const files = ['index.html', ...readdirSync(resolve(web, 'js'), { recursive: true }).filter((f) => /\.m?js$/.test(f) && !/\.test\./.test(f)).map((f) => 'js/' + f)];
    const seen = new Map();
    for (const f of files) {
        const text = readFileSync(resolve(web, f), 'utf8');
        for (const m of [...text.matchAll(/['"(]([\w./-]+\.(?:mjs|js|css))\?v=(\d+)/g), ...text.matchAll(/(?:\bfrom|\bimport\()\s*['"](\.[\w./-]+\.m?js)['"]/g)]) {
            const path = relative(web, resolve(web, dirname(f), m[1]));
            if (!seen.has(path)) seen.set(path, new Map());
            const v = seen.get(path);
            v.set(m[2] || 'none', [...(v.get(m[2] || 'none') || []), f]);
        }
    }
    assert.ok(seen.size > 20);
    const twice = [...seen].filter(([, v]) => v.size > 1).map(([p, v]) => p + ': ' + JSON.stringify([...v]));
    assert.deepEqual(twice, []);
});
