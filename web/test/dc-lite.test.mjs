import test from 'node:test';
import assert from 'node:assert/strict';
import { applyAttr } from '../js/dc-lite.js';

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
