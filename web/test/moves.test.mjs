// The moves of the clock between its places, one at a time.
import test from 'node:test';
import assert from 'node:assert/strict';
import { startApp, until } from './app.mjs';

const EASE = 'cubic-bezier(.5,.03,.16,1)';
/// A promise that a test keeps, and the way to keep it.
const later = () => { let end; const done = new Promise((yes) => { end = yes; }); return { done, end }; };
/// An element whose animations go on until somebody ends them.
const slow = () => { const el = { runs: [], animate() { const { done, end } = later(), a = { finished: done, finish() { a.ended = true; end(); }, cancel() { a.gone = true; end(); } }; el.runs.push(a); return a; } }; return el; };

test('move() keeps one move at a time', async () => {
    const app = await startApp({ pccd: false }), el = slow(), said = [];
    const fly = (name) => app.move(async () => { said.push(name); await app.flight(el, 'none', 'scale(2)', 60000, EASE); said.push(name + ' is there'); });
    // A flight: it ends at once, and then the other one runs.
    const first = fly('a'); assert.deepEqual(said, ['a'], 'at once');
    const second = fly('b'); assert.equal(el.runs[0].ended, true);
    await first; await until(() => said.length === 3, 'the second');
    assert.deepEqual(said, ['a', 'a is there', 'b']);
    el.runs[1].finish(); await second; assert.equal(app._moving, false);
    // A fold: it ends by itself, then only the last request runs. What is left of the move takes no time.
    said.length = 0; const turn = later();
    const fold = app.move(async () => { await turn.done; said.push('fold'); await app.flight(el, 'none', 'scale(2)', 60000, EASE); said.push('its flight'); });
    const waits = ['c', 'd'].map((name) => app.move(async () => { said.push(name); }));
    await new Promise((done) => setTimeout(done, 5)); assert.deepEqual(said, []);
    turn.end(); await Promise.all([fold, ...waits]);
    assert.deepEqual([said, el.runs.length, app._moving], [['fold', 'its flight', 'd'], 2, false]);
    // One that fails does not close the door.
    await assert.rejects(app.move(async () => { throw new Error('no'); })); await app.move(async () => { said.push('e'); });
    assert.equal(said.at(-1), 'e');
    // A flight that was taken away is not brought back.
    const gone = app.move(async () => { await app.flight(el, 'none', 'scale(2)', 60000, EASE); await new Promise((done) => setTimeout(done, 5)); });
    app.endPlays(); const after = app.move(async () => {}); await Promise.all([gone, after]);
    assert.deepEqual([el.runs[2].gone, el.runs[2].ended], [true, undefined]);
});
