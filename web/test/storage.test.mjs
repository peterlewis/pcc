// What the app keeps in the browser for the next visit, when the browser refuses it or holds something else.
import test from 'node:test';
import assert from 'node:assert/strict';
import { startApp, inside } from './app.mjs';

test('with storage refused by the browser the app starts, and its rooms and settings work for the visit', async () => {
    const app = inside(await startApp({ clock: false, local: null }));
    assert.equal(app.state.theme, 'dark');
    app.go('timing'); app.setTheme('light'); app.setFaceFront('bare');
    assert.deepEqual([app.state.section, app.state.theme, app.state.faceFront], ['timing', 'light', 'bare']);
    const tl = app.telemetryLog;
    tl.setEnabled(false); await tl.setRetention(86400);
    assert.deepEqual([tl.enabled, tl.retention], [false, 86400]);
    app.rv();                                                     // and the page can be drawn
});

for (const [what, held] of [['no list', 'null'], ['a text', '"x"'], ['one thing', '{"id":"a"}'], ['a list with holes', '[null,3,{"id":"a","name":"A","url":"https://example.test/a","enabled":false}]']])
    test(`data sources: ${what} in the browser's storage does not stop the app`, async () => {
        const app = inside(await startApp({ clock: false, local: { 'pccweb.dataSources': held } }));
        assert.deepEqual(app.state.dataSources.map((s) => s.id), what === 'a list with holes' ? ['a'] : []);
        app.go('devsources'); app.rv();
    });

test('a full storage keeps the sky trails without the bulkier histories', async () => {
    const app = inside(await startApp({ clock: false }));
    const own = localStorage.setItem, tried = [];
    localStorage.setItem = (k, v) => { if (k === app.SKY_HIST) { tried.push(v.length); if (JSON.parse(v).posHist.length) throw new DOMException('full', 'QuotaExceededError'); } own(k, v); };
    const S = app.session.S;
    S.real = true; S.connected = true; S.portLabel = 'USB · 0483:5741';
    for (let i = 0; i < 50; i++) S.posHist.push({ t: 1798000000 + i, lat: 51.4779, lon: -0.0015 });
    app.saveSkyHistory();
    const held = JSON.parse(localStorage.getItem(app.SKY_HIST));
    assert.equal(tried.length, 2, 'a second try');
    assert.deepEqual([held.posHist.length, Array.isArray(held.trails)], [0, true]);
});
