import test from 'node:test';
import assert from 'node:assert/strict';
import { tolerances } from '../js/clock-commands.js';

test('the tolerance commands are those of the filled fields that changed', () => {
    const now = { tol1: 1000, tol10: 20000, tol100: 100000 };
    assert.deepEqual(tolerances({ tol1: '1000', tol10: '20000', tol100: '100000' }, now), { patch: {}, lines: [] });
    assert.deepEqual(tolerances({ tol1: '', tol10: ' 300 ', tol100: undefined }, now), { patch: { tol10: 300 }, lines: ['Tolerance_time_10ms = 300'] });
    assert.deepEqual(tolerances({ tol1: '0', tol10: '1.5', tol100: '-4' }, now), { patch: { tol1: 0 }, lines: ['Tolerance_time_1ms = 0'] });
});
