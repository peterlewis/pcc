// The session: since when the clock is connected (or the simulation runs), how long the first fix took, and the counters.
import test from 'node:test';
import assert from 'node:assert/strict';
import { startApp, second, setTime } from './app.mjs';
import { gsv, tick } from './fakes.mjs';

process.env.TZ = 'UTC';
const T0 = Date.UTC(2026, 0, 2, 12) / 1000;
async function start(t, options) {
    setTime(T0 * 1000); t.after(() => setTime(null));
    return startApp({ left: true, ...options });
}
async function connected(t, options) { const app = await start(t, options); await app.connectRealDevice(); await tick(20); return app; }
/// `n` seconds of the clock from `t`, with `more` lines in each. Returns the next second.
function play(app, t, n, { more = [], ...opts } = {}) {
    for (let i = 0; i < n; i++, t++) {
        setTime(t * 1000 + 20);
        for (const l of [...second(t, { ns: -3075, ...opts }), ...more]) app.bridge.line(l);
        app.frame(1000); app.onTick();
    }
    return t;
}
const times = (v) => [v.cSession, v.sStarted, v.eStarted, v.eDur, v.ttffLabel];

test('without a clock there is no session', async (t) => {
    const app = await start(t, { clock: false });
    assert.deepEqual(times(app.rv()), ['—', '—', '—', '—', '—']);
    assert.equal(JSON.parse(app.session.toJSON()).session.started, null);
});

test('the session of a clock starts when it is connected, and ends with it', async (t) => {
    const app = await start(t);
    setTime((T0 + 600) * 1000);                       // the page has been open for ten minutes
    await app.connectRealDevice(); await tick(20);
    play(app, T0 + 600, 75);
    assert.deepEqual(times(app.rv()), ['1m 14s', '12:10:00 UTC', '2026-01-02 12:10:00 UTC', '1m 14s', '—']);
    assert.equal(JSON.parse(app.session.toJSON()).session.started, '2026-01-02T12:10:00.000Z');
    await app.leaveClock();
    assert.deepEqual(times(app.rv()), ['—', '—', '—', '—', '—']);
});

test('the session of a simulation starts with it, and so do its counts', async (t) => {
    const app = await start(t, { clock: false });
    app.setSim(true);
    for (let i = 1; i <= 5; i++) { setTime((T0 + i) * 1000); app.frame(1000); app.onTick(); }
    const v = app.rv(), S = app.session.S;
    assert.deepEqual([v.cSession, v.sStarted, v.ttffLabel], ['0m 05s', '12:00:00 UTC', '—']);
    assert.ok(S.posHist.length > 1000, 'the charts have the simulated half hour before it');
    assert.ok(S.passes > 5 && S.passes < 60 && S.obsCount <= 6 * 60, S.passes + ' passes, ' + S.obsCount + ' observations in five seconds');
    app.setSim(false);
    assert.equal(app.rv().cSession, '—');
});

test('the time to the first fix is measured when the app saw the clock without one', async (t) => {
    const app = await connected(t);
    let next = play(app, T0, 31, { fix: false });
    assert.equal(app.rv().ttffLabel, '—');
    next = play(app, next, 5);
    assert.equal(app.rv().ttffLabel, '31 s');
    next = play(app, next, 10, { fix: false }); play(app, next, 5);
    assert.equal(app.rv().ttffLabel, '31 s', 'a later loss does not count');
    await app.leaveClock(); setTime((T0 + 100) * 1000);
    await app.connectRealDevice(); await tick(20);
    play(app, T0 + 100, 5);
    assert.equal(app.rv().ttffLabel, '—', 'this time the clock had its fix already');
});

test('the counters are of the clock: lines in a second, satellites in view', async (t) => {
    const app = await connected(t), sky = gsv('GP', [[1, 40, 100, 40], [2, 30, 200, 38], [3, 20, 300, null]]);
    play(app, T0, 20, { more: sky });
    const v = app.rv(), sent = second(T0).length + sky.length;
    assert.equal(v.monRate, sent + ' LINES/S');
    assert.match(v.emuObserverTag, / · 3 SATELLITES IN VIEW$/);
    await app.leaveClock();
    assert.equal(app.rv().monRate, '0 LINES/S');
});

test('REVIEW drops no pulse, and has no session', async (t) => {
    const app = await connected(t);
    let next = play(app, T0, 10);
    app._review = { playT: T0 - 600, source: 'pccd' }; app._replay = { seek() {}, kind: 'pccd' };
    app.enterReview();
    assert.equal(app.rv().cSession, '—');
    next = play(app, next, 60);
    app.exitReview();
    play(app, next, 5);
    assert.deepEqual([app.session.S.pps.dropped, app.rv().cSession], [0, '1m 14s']);
});

test('a clock without a fix has one word for it', async (t) => {
    const app = await connected(t);
    play(app, T0, 5, { fix: false, more: gsv('GP', [[1, 40, 100, 40]]) });
    const v = app.rv();
    assert.deepEqual([v.connState, v.cFix, v.fFix], ['NO FIX', 'NO FIX', 'NO FIX']);
});
