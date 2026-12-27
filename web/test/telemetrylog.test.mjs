// The browser's own log (IndexedDB), with a database that holds its rows in memory: what it removes, and when it
// says that it records.
import test from 'node:test';
import assert from 'node:assert/strict';
import { tick } from './fakes.mjs';

globalThis.localStorage ??= { getItem: () => null, setItem() {} };
globalThis.indexedDB ??= { open: () => ({}) };                       // never opens: each test hands the log its database
globalThis.IDBKeyRange ??= { upperBound: (upper) => ({ upper }), bound: (lower, upper) => ({ lower, upper }) };
const { TelemetryLog } = await import('../js/telemetrylog.js');

const DAY = 86400e3;
/// A database with the three stores. `rows` holds them; `db.last` is the transaction that was opened last.
function database(rows) {
    const db = {
        transaction(stores) {
            const tx = { stores: [].concat(stores) };
            db.last = tx;
            tx.objectStore = (name) => ({
                clear() { rows[name] = []; },
                delete(key) { if (name === 'sessions') rows.sessions = rows.sessions.filter((s) => s.sessionId !== key); },
                put(row) {
                    const same = (r) => name !== 'lines' && r.sessionId === row.sessionId && r.m === row.m;
                    rows[name] = rows[name].filter((r) => !same(r)).concat(row);
                    return (tx.request = {});
                },
                get(key) { const rq = { result: rows[name].find((r) => r.sessionId === key) }; queueMicrotask(() => rq.onsuccess()); return rq; },
                getAll() { const rq = { result: rows[name].slice() }; queueMicrotask(() => rq.onsuccess()); return rq; },
                openCursor(range) {                                   // the minute rows of one session
                    const c = {}, of = () => rows[name].find((r) => r.sessionId === range.lower[0]);
                    const next = () => { const row = of(); c.onsuccess({ target: { result: row ? { delete() { rows[name].splice(rows[name].indexOf(row), 1); }, continue: next } : null } }); };
                    queueMicrotask(next);
                    return c;
                },
            });
            queueMicrotask(() => tx.oncomplete && tx.oncomplete());
            return tx;
        },
    };
    return db;
}
/// A log that is open on `rows`, in the session `live`, and keeps a day.
function log(rows) {
    const tl = new TelemetryLog();
    tl._db = database(rows); tl._ready = Promise.resolve(); tl._sid = 'live'; tl._retention = 86400; tl._enabled = true;
    return tl;
}
const stored = (now = Date.now()) => ({
    lines: [{ t: now - 5000, t1: now, sid: 'live', text: '$GNRMC' }],
    sessions: [
        { sessionId: 'live', connectedAt: now - 3 * DAY, disconnectAt: null, observerLat: 51.4779, observerLon: -0.0015 },    // connected for three days
        { sessionId: 'ended', connectedAt: now - 3 * DAY, disconnectAt: now - 2.5 * DAY, observerLat: 51.4779, observerLon: -0.0015 },
        { sessionId: 'lately', connectedAt: now - 3600e3, disconnectAt: now - 1800e3, observerLat: 51.4779, observerLon: -0.0015 },
    ],
    minute: [{ sessionId: 'live', m: 1 }, { sessionId: 'live', m: 2 }, { sessionId: 'ended', m: 1 }, { sessionId: 'lately', m: 1 }],
});
const ids = (list) => list.map((r) => r.sessionId).sort().join(' ');

test('the session that is open is not removed with the old ones, however long it has run', async () => {
    const rows = stored(), tl = log(rows);
    await tl._prune(); await tick(5);
    assert.equal(ids(rows.sessions), 'lately live');
    assert.equal(ids(rows.minute), 'lately live live');
});

test('CLEAR takes the sessions with it, and the places in them: only the one that is open stays', async () => {
    const rows = stored(), tl = log(rows);
    await tl.clear(); await tick(5);
    assert.deepEqual([rows.lines.length, rows.minute.length], [0, 0]);
    assert.equal(ids(rows.sessions), 'live');
});

test('CLEAR in another tab: the session that this one records has its row again with the next minute', async () => {
    const rows = { lines: [], sessions: [], minute: [] }, here = log(rows), there = log(rows), id = await here.beginSession({ observerLat: 51.4779, observerLon: -0.0015 });
    there._sid = null;
    await there.clear(); await tick(5);
    assert.equal(ids(rows.sessions), '', 'the other tab cannot know that it is open');
    here._accumulateMinute({ t: 60, sats: [] }); here._flushMinute(); await tick(5);
    assert.deepEqual([ids(rows.sessions), ids(rows.minute)], [id, id], 'ARCHIVE and the clean-up go by the sessions: a minute without one is lost to both');
    await here.endSession(); await tick(5);
    assert.ok(rows.sessions[0].disconnectAt, 'and it ends like any other');
});

test('the sessions that CLEAR would take are counted without the one that is open', async () => {
    const tl = log(stored());
    assert.equal(ids(await tl.ended()), 'ended lately');
});

test('a write that the browser gives up at the end, as with a full disk, ends the recording', () => {
    const tl = log(stored());
    let told = 0;
    tl.addEventListener('writefailed', () => told++);
    tl._put('minute', { sessionId: 'live', m: 3 });
    assert.equal(tl.recording, true);
    const tx = tl._db.last, quota = { target: { error: new Error('QuotaExceededError') } };
    if (tx.request.onerror) tx.request.onerror(quota);                 // some browsers say it at the request too
    if (tx.onabort) tx.onabort(quota);
    assert.equal(tl.recording, false);
    assert.equal(told, 1, 'said once');
});

test('...and so does one that the browser gives up without a word at the request', () => {
    const tl = log(stored());
    tl._put('minute', { sessionId: 'live', m: 3 });
    const tx = tl._db.last;
    if (tx.onabort) tx.onabort({ target: { error: new Error('QuotaExceededError') } });
    assert.equal(tl.recording, false);
});
