// The picture of a connected clock: the emulator gets the clock's own lines and pulses, and shows what the clock shows.
import test from 'node:test';
import assert from 'node:assert/strict';
import { frame, nodeEmu } from './fakes.mjs';

const T0 = Date.UTC(2026, 11, 24, 12) / 1000, hms = (t) => new Date(t * 1000).toISOString().slice(11, 19).replaceAll(':', '');
/// `seconds` of a clock whose lines come `late` ms after each pulse, drawn every `step` ms. From `lost` on without pulses.
/// → one entry for each frame after the first ten seconds: { want, big, ms, level }.
function watch(emu, step, { seconds = 25, late = 40, lost = Infinity } = {}) {
    const seen = [];
    emu.setLive(true);
    for (let at = 0; at < seconds * 1000; at += step) {
        for (let s = Math.floor((at - step - late) / 1000) + 1; s * 1000 + late <= at; s++) {
            if (s < 0 || s >= lost) continue;
            emu.pulsePps();
            emu.feedLine(frame(`GNRMC,${hms(T0 + s)}.00,A,5128.67400,N,00000.09000,W,0.0,,241226,,,A,V`));
            emu.feedLine(frame(`GNGGA,${hms(T0 + s)}.00,5128.67400,N,00000.09000,W,1,12,0.72,46.0,M,45.3,M,,`));
        }
        emu.tick(step);
        const f = emu.frame().time;
        if (at >= 10e3) seen.push({ want: hms(T0 + Math.floor((at - late) / 1000)), big: f.big.join(''), ms: f.smallFade.map((v) => +v.toFixed(2)), level: emu.precision().level });
    }
    return seen;
}

for (const fade of ['off', 'on']) test(`significance_fade = ${fade}: with a pulse each second all digits are lit`, async () => {
    const seen = watch(await nodeEmu(`MODE_ISO8601_STD = enabled\nsignificance_fade = ${fade}\n`), 16);
    assert.deepEqual([...new Set(seen.map((f) => `${f.level} ${f.ms}`))], ['P3 1,1,1']);
});

test('significance_fade = on: without pulses the digits go out one after the other, by the firmware\'s own bound', async () => {
    const seen = watch(await nodeEmu('MODE_ISO8601_STD = enabled\nsignificance_fade = on\n'), 50, { seconds: 200, lost: 12 });
    const last = seen.at(-1), first = seen[0];
    assert.deepEqual(first.ms, [1, 1, 1]);
    assert.ok(last.ms[2] === 0 && last.ms[0] === 1, `the thousandths are out, the tenths still lit: ${last.ms}`);
    assert.ok(seen.every((f, i) => !i || f.ms.every((v, k) => v <= seen[i - 1].ms[k])), 'none lights up again');
});

for (const step of [16, 130, 333, 500, 1000]) test(`a page that draws every ${step} ms shows each second`, async () => {
    const seen = watch(await nodeEmu('MODE_ISO8601_STD = enabled\n'), step), off = seen.filter((f) => f.big !== f.want);
    assert.ok(off.length <= seen.length * 0.1, `${off.length} of ${seen.length} frames show another second, such as ${JSON.stringify(off[0])}`);
});
