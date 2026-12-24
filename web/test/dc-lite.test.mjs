import test from 'node:test';
import assert from 'node:assert/strict';
import { DcLite, applyAttr } from '../js/dc-lite.js';
import { document, h } from './dom.mjs';

const field = (value = '') => ({ value, ownerDocument: { activeElement: null }, setAttribute() { assert.fail('no attribute of that name'); }, removeAttribute() {} });

test('a field with a default follows a new one', () => {
    const el = field();
    applyAttr(el, 'defaultvalue', 1000);
    assert.equal(el.value, '1000');
    applyAttr(el, 'defaultvalue', 1000);
    applyAttr(el, 'defaultvalue', 500);
    assert.equal(el.value, '500');
    applyAttr(el, 'defaultvalue', null);
    assert.equal(el.value, '');
});

test('a field keeps what the user typed', () => {
    const el = field();
    applyAttr(el, 'defaultvalue', 1000);
    el.value = '700';
    applyAttr(el, 'defaultvalue', 1000);
    applyAttr(el, 'defaultvalue', 2000);
    assert.equal(el.value, '700');
    applyAttr(el, 'defaultvalue', 700);                  // the value was set
    applyAttr(el, 'defaultvalue', 900);
    assert.equal(el.value, '900', 'and from then on it follows again');
});

test('a field does not change under the cursor', () => {
    const el = field();
    applyAttr(el, 'defaultvalue', 1000);
    el.ownerDocument.activeElement = el;
    applyAttr(el, 'defaultvalue', 2000);
    assert.equal(el.value, '1000');
    el.ownerDocument.activeElement = null;
    applyAttr(el, 'defaultvalue', 2000);
    assert.equal(el.value, '2000');
});

// ---- the rows of a list ----
/// A page with one list, `rows`, and one button and one value in each row.
async function list(rows) {
    globalThis.document = document;
    const page = new (class extends DcLite {
        rows = rows;
        renderVals() { return { rows: this.rows, unit: 'dB' }; }
    })();
    const root = h('div', {}, h('sc-for', { list: '{{rows}}', as: 'r' },
        h('div', { style: 'opacity:{{r.dim}}', 'data-state': '{{r.st}}' }, h('b', {}, '{{r.name}}'), h('span', {}, '{{r.val}} {{unit}}'), h('button', { onClick: '{{r.onGo}}', disabled: '{{r.off}}' }, 'GO'))));
    await page.mount(root);
    page.show = (next) => { page.rows = next; page.render(); };
    page.els = () => root.childNodes;
    page.text = () => page.els().map((e) => e.childNodes[0].textContent + '=' + e.childNodes[1].textContent);
    return page;
}

test('a row whose key stays gets its new values', async () => {
    const p = await list([{ key: 'G05', name: 'G05', val: 40, dim: 1, st: 'live' }]);
    const [row] = p.els();
    assert.deepEqual(p.text(), ['G05=40 dB']);
    assert.equal(row.childNodes[2].getAttribute('disabled'), null, 'a value that the item does not have');
    p.show([{ key: 'G05', name: 'G05', val: 41, dim: 0.45 }]);
    assert.deepEqual(p.text(), ['G05=41 dB']);
    assert.equal(p.els()[0], row, 'the same row, so a focus in it stays');
    assert.equal(row.getAttribute('style'), 'opacity:0.45');
    assert.equal(row.getAttribute('data-state'), null);
});

test('a button in a row acts on the row as it is now', async () => {
    const did = [];
    const p = await list([{ k: 1, name: 'A', onGo: () => did.push('old'), off: false }]);
    const button = p.els()[0].childNodes[2];
    p.show([{ k: 1, name: 'A', onGo: () => did.push('new'), off: true }]);
    button.fire('click');
    assert.deepEqual(did, ['new']);
    assert.equal(button.disabled, true);
});

test('rows follow the list: order, new ones, ones that left', async () => {
    const row = (k) => ({ key: k, name: k, val: 0 });
    const p = await list(['A', 'B', 'C'].map(row));
    const [a, b, c] = p.els();
    p.show(['C', 'A', 'D'].map(row));
    assert.deepEqual(p.text().map((t) => t[0]), ['C', 'A', 'D']);
    assert.equal(p.els()[0], c); assert.equal(p.els()[1], a);
    assert.equal(b.parentNode, null);
    p.show([]);
    assert.equal(p.els().length, 0);
});

test('two rows of one name are both there', async () => {
    const p = await list([{ key: 'X', name: 'X', val: 1 }, { key: 'X', name: 'X', val: 2 }]);
    assert.deepEqual(p.text(), ['X=1 dB', 'X=2 dB']);
    p.show([{ key: 'X', name: 'X', val: 3 }, { key: 'X', name: 'X', val: 4 }]);
    assert.deepEqual(p.text(), ['X=3 dB', 'X=4 dB']);
});

test('rows without a key keep their place', async () => {
    const p = await list([{ name: 'VEGA', val: 10 }, { name: 'M31', val: 90 }]), was = [...p.els()];
    p.show([{ name: 'VEGA', val: 9 }, { name: 'M31', val: 89 }]);
    assert.deepEqual(p.text(), ['VEGA=9 dB', 'M31=89 dB']);
    assert.deepEqual([...p.els()].map((e, i) => e === was[i]), [true, true]);
});

test('a log that gets one line puts one row in the page', async () => {
    const line = (k) => ({ k, name: 'L' + k, val: 0 });
    const log = Array.from({ length: 240 }, (_, i) => line(i)), p = await list(log);
    document.moves = 0;
    p.show([...log.slice(1), line(240)]);
    assert.ok(document.moves < 10, document.moves + ' nodes moved');      // the new row and what is in it
    assert.equal(p.els().length, 240);
    assert.equal(p.text().at(-1), 'L240=0 dB');
});

test('a list among other elements keeps its place, and alone it needs no element of its own', async () => {
    globalThis.document = document;
    const page = new (class extends DcLite { rows = ['A', 'B']; renderVals() { return { rows: this.rows }; } })();
    const list = () => h('sc-for', { list: '{{rows}}', as: 'r' }, h('b', {}, '{{r}}'));
    const alone = h('div', {}, '\n  ', list(), '\n'), among = h('div', {}, h('i', {}, 'first'), list(), h('i', {}, 'last')), root = h('div', {}, alone, among);
    await page.mount(root);
    page.rows = ['A', 'B', 'C']; page.render();
    assert.equal(among.textContent, 'firstABClast');
    assert.deepEqual(alone.childNodes.map((n) => n.tagName), ['B', 'B', 'B']);
});

test('a screen reader hears "off": aria attributes keep the word false', () => {
    const el = { set: {}, setAttribute(k, v) { this.set[k] = v; }, removeAttribute(k) { delete this.set[k]; } };
    for (const [value, said] of [[true, 'true'], [false, 'false'], ['mixed', 'mixed'], [null, undefined], [undefined, undefined]]) { applyAttr(el, 'aria-checked', value); assert.equal(el.set['aria-checked'], said); }
    applyAttr(el, 'title', false); assert.equal(el.set.title, undefined);
});
