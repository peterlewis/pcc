// What the simulated clock shows, against what the firmware does on the clock.
import test from 'node:test';
import assert from 'node:assert/strict';
import { nodeEmu } from './fakes.mjs';
import { CLOCKFACE_CORE } from '../js/clockface.js';

// The computer's clock, by hand: the driver follows it.
async function sim(config, at = Date.UTC(2026, 5, 26, 12)) {
  const real = Date.now; let now = at; Date.now = () => now;
  const emu = await nodeEmu(config);
  return {
    emu, end() { Date.now = real; },
    run(ms, each) { for (let t = 0; t < ms; t += 20) { now += 20; emu.tick(20); if (each) each(t + 20); } },
    show(mode) { const id = emu.modeId('MODE_' + mode); for (let i = 0; i < 60 && emu.state().mode !== id; i++) emu.button1(); assert.equal(emu.state().mode, id, mode); },
  };
}
const on = (...modes) => ['ISO8601_STD', ...modes].map((m) => `MODE_${m} = on`).join('\n') + '\n';

test('a position in the file is the position of the clock', async () => {
  const s = await sim(on('LATLON') + 'fake_latitude = 51.4779\nfake_longitude = -0.0015\n');
  try {
    s.show('LATLON'); s.run(1500);                 // it searches for satellites still
    assert.match(s.emu.frame().dateRow, /^(LAT  51\.48|LON +-?0\.00)$/);
    s.run(9000);                                   // the receiver's own place does not take over
    assert.match(s.emu.frame().dateRow, /^(LAT  51\.48|LON +-?0\.00)$/);
  } finally { s.end(); }
});

test('the offset has a plus of two digits', async () => {
  const s = await sim(on('SHOW_OFFSET'));
  try {
    s.run(8000); s.show('SHOW_OFFSET'); s.run(1200);
    const { time } = s.emu.frame();
    assert.deepEqual(time.bigSeg.slice(0, 2), [0x46, 0x70]);     // g with b and c of the first, g with e and f of the second
  } finally { s.end(); }
});

test('the display test lights the points and the colons one by one', async () => {
  const s = await sim(on('DISPLAYTEST'), Date.UTC(2026, 5, 26, 12, 0, 1));
  try {
    s.run(8000); s.show('DISPLAYTEST');
    const points = new Set(), colons = new Set();
    s.run(21000, () => { const { time } = s.emu.frame(); points.add(time.points.map(Number).join('')); colons.add(JSON.stringify(time.colons)); });
    for (const p of ['0000', '1000', '0100', '0010', '0001']) assert.ok(points.has(p), p + ' of ' + [...points]);
    for (const c of ['[1,0]', '[0,1]', '[0,0]']) assert.ok(colons.has(c), c + ' of ' + [...colons]);
  } finally { s.end(); }
});

test('the drill without GPS: the digits go one by one, and the panel says the same', async () => {
  const s = await sim(on() + 'significance_fade = off\n');
  try {
    s.run(9000); s.emu.setTimelapse(true); s.emu.setSignal(false);
    const steps = [], differ = [];
    s.run(24000, (t) => {
      const shown = s.emu.frame().time.small.filter((d) => typeof d === 'number').length, { level } = s.emu.precision();
      if (steps.at(-1) !== shown) steps.push(shown);
      if (level !== 'P' + shown) differ.push(`${t}: ${shown} digits, ${level}`);
    });
    assert.deepEqual(steps, [3, 2, 1, 0]);
    assert.ok(differ.length <= 3 * 50, `${differ.length} frames differ: ${differ[0]}`);   // the digits follow with the next pulse
  } finally { s.end(); }
});

test('a page turns when its time is over, not with the next second', async () => {
  const s = await sim(on('SUN') + 'page_ms = 1500\n');
  try {
    s.run(9000); s.show('SUN'); s.run(1500);
    const at = []; let last = '';
    s.run(9000, (t) => { const row = s.emu.frame().dateRow; if (row !== last) { at.push(t); last = row; } });
    const steps = at.slice(2).map((t, i) => t - at[i + 1]);
    assert.ok(steps.length >= 4 && steps.every((d) => Math.abs(d - 1500) <= 120), String(steps));
  } finally { s.end(); }
});

test('the coin cell: the simulated one has its volts, that of a connected clock is not known', async () => {
  const s = await sim(on('VBAT'));
  try {
    s.run(8000); s.show('VBAT'); s.run(1200);
    assert.match(s.emu.frame().dateRow, /^bat 3\.\d{4}$/);
    s.emu.setLive(true); s.run(2200);
    assert.equal(s.emu.frame().dateRow, 'bat -');
  } finally { s.end(); }
});

test('a time cell takes the segments as they are, when it has them', () => {
  const time = { mode: 'cells', big: ['DASH', 'DASH', 0, 1, 0, 0], small: ['BLANK', 'BLANK', 'BLANK'], dp: false }, cell = { role: 'big', src: 0 };
  assert.equal(CLOCKFACE_CORE.timeByte(time, cell), 0x40);
  assert.equal(CLOCKFACE_CORE.timeByte({ ...time, bigSeg: [0x46, 0x70, 0x3f, 6, 0x3f, 0x3f] }, cell), 0x46);
  assert.equal(CLOCKFACE_CORE.timeByte(time, { role: 'small', src: 0 }), -1);
});
