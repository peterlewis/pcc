// The kit's own rules, checked in its files: golden measures, colours that can be read, and one reference page.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { classes, faults, used } from '../kit-check.mjs';
import { parse } from './markup.mjs';
import { RANGE } from '../js/prefilter.mjs';
import { clockZone } from '../js/zones.js';

const read = (file) => readFileSync(new URL('../' + file, import.meta.url), 'utf8');
const bare = (css) => css.replace(/\/\*[\s\S]*?\*\//g, '');
const base = bare(read('css/base.css')), tokens = bare(read('css/pcc-tokens.css')), kit = bare(read('css/pcc-components.css')), page = read('kit.html');

// Each step is the one before it times the golden ratio, in whole pixels. Type takes half steps (its square root),
// and so do the longer measures: a whole step is too coarse there.
const PHI = (1 + Math.sqrt(5)) / 2, HALF = Math.sqrt(PHI);
const steps = (from, by, n) => { const row = [from]; while (row.length < n) row.push(Math.round(row.at(-1) * by)); return row; };
const space = steps(3, PHI, 7), long = steps(55, PHI, 8).slice(1), type = steps(11, HALF, 6), lines = steps(18, HALF, 5);
const golden = new Set([...space, ...long, ...long.map((px) => Math.round(px * HALF)), ...type, ...lines]);
const row = (name) => [...tokens.matchAll(new RegExp(`--${name}-(\\d):\\s*(\\d+)px`, 'g'))].map((m) => +m[2]);

test('the measures step by the golden ratio', () => {
    assert.deepEqual([space, type], [[3, 5, 8, 13, 21, 34, 55], [11, 14, 18, 23, 29, 37]]);
    assert.deepEqual([row('sp'), row('fs'), row('lh')], [space, type, lines]);
    assert.deepEqual([...tokens.matchAll(/([\d.]+)px/g)].map((m) => +m[1]).filter((px) => !golden.has(px)), []);
});

test('the parts take every measure and every colour from the tokens', () => {
    const at = /@(?:media|container)[^{]*/g, rules = kit.replace(at, '');
    assert.deepEqual([...rules.matchAll(/[^;{}]*?([\d.]+)px/g)].filter((m) => m[1] !== '1' && m[1] !== '2').map((m) => m[0].trim()), [], 'only a hairline (1px) and the focus ring (2px)');
    assert.deepEqual((kit.match(at) || []).flatMap((q) => [...q.matchAll(/([\d.]+)px/g)].map((m) => +m[1])).filter((px) => !golden.has(px)), []);
    assert.deepEqual(rules.match(/#[0-9a-f]{3,8}\b|\brgba?\(|\bhsla?\(/gi) || [], []);
    assert.deepEqual([...rules.matchAll(/(?:font-size|letter-spacing|line-height|gap|padding|margin)[\w-]*:\s*([^;}]+)/g)].map((m) => m[1]).filter((v) => /\d(?:em|rem|%)|\b[2-9]\d*(?![\w)])/.test(v)), []);
});

const hex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
const light = (h) => { const [r, g, b] = hex(h); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
const contrast = (a, b) => { const [hi, lo] = [light(a), light(b)].sort((x, y) => y - x); return (hi + 0.05) / (lo + 0.05); };
const theme = (name) => Object.fromEntries([...base.match(new RegExp(`\\[data-theme="${name}"\\] \\{([^}]*)\\}`))[1].matchAll(/--([\w-]+):\s*(#[0-9a-f]{6})/g)].map((m) => [m[1], m[2]]));

for (const name of ['dark', 'light']) test(`${name}: every text can be read on every surface`, () => {
    const c = theme(name), surfaces = ['bg', 'panel', 'panel-hi', 'strip', 'well'], worst = (text) => Math.min(...surfaces.map((s) => contrast(c[text], c[s])));
    const poor = ['txt-hi', 'txt', 'txt2', 'txt3', 'led', 'lock', 'acq', 'none', 'beta'].filter((text) => !(worst(text) >= 4.5));
    assert.deepEqual(poor.map((text) => `${text} ${worst(text).toFixed(1)}`), []);
    // The three tiers of text are a golden step apart, so each one is told from the next.
    for (const [a, b] of [['txt2', 'txt3'], ['txt', 'txt2']]) assert.ok(Math.abs(worst(a) / worst(b) - PHI) < 0.03, `${a} : ${b} = ${(worst(a) / worst(b)).toFixed(2)}`);
});

const rules = [...kit.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => [m[1].split(',').map((s) => s.trim()), m[2]]);
/// All that the kit says about a part, by its exact selector.
const says = (part) => rules.filter(([names]) => names.includes(part)).map(([, body]) => body).join(';');

// One lamp above gives depth one meaning. A plate is lit along its upper edge. A pocket is cut into it: dark along its
// upper edge, with a shade from above.
test('the kit has one lamp', () => {
    for (const name of ['dark', 'light']) {
        const own = base.match(new RegExp(`\\[data-theme="${name}"\\] \\{([^}]*)\\}`))[1];
        for (const token of ['panel-hi', 'edge-hi', 'edge-lo', 'pit', 'spill']) assert.match(own, new RegExp(`--${token}:`), `${name}: --${token}`);
        // The shade of a pocket is in both themes, so that a part with a theme of its own (.plot) has its own shade.
        assert.match(own, /--pocket:inset 0 1px 0 var\(--edge-lo\), inset 0 var\(--sp-1\) var\(--sp-2\) var\(--pit\);/, name);
    }
    for (const part of ['.mod', '.rack__cell', '.pop', '.btn', '.mbtn', '.seg__btn', '.head']) for (const token of ['panel-hi', 'edge-hi']) assert.ok(says(part).includes(`var(--${token})`), `${part}: --${token}`);
    for (const part of ['.mod', '.rack', '.seg', '.btn', '.mbtn']) assert.match(says(part), /box-shadow:(?:[^;]*, )?0 1px 0 var\(--edge-lo\)/, part + ' is dark under its lower edge');
    for (const part of ['.well', '.inp', '.plot', '.code', '.log', '.btn:active', '.btn[aria-pressed="true"]', '.seg__btn[aria-pressed="true"]', '.mbtn[data-held]']) for (const token of ['well', 'pocket']) assert.ok(says(part).includes(`var(--${token})`), `${part}: --${token}`);
    assert.doesNotMatch(kit, /var\(--pit\)/, 'the shade of a pocket is written once, in base.css');
    assert.match(says('.btn--primary'), /box-shadow:[^;]*, 0 0 var\(--sp-4\) var\(--led-fill\)/, 'the primary button glows');
    // The light of the open room starts at its red line and ends at 61.8 %. On a phone the line is on the upper edge.
    const fade = (from) => `background:linear-gradient(${from}, var(--led-fill), transparent 61.8%)`, open = rules.filter(([names]) => names.includes('.nav[aria-current="page"]')).map(([, body]) => body);
    assert.equal(open.length, 2);
    assert.ok(open[0].includes(fade('90deg')) && open[0].includes('inset 2px 0 0 var(--led)'), 'from the left');
    assert.ok(open[1].includes(fade('180deg')) && open[1].includes('inset 0 2px 0 var(--led)'), 'from above');
    assert.ok(says('.tab[aria-current="page"]').includes(fade('0deg')) && says('.tab[aria-current="page"]').includes('inset 0 -2px 0 var(--led)'), 'from below');
    assert.match(says('.seg__btn[aria-pressed="true"]'), /color:var\(--led\).*inset 0 -1px 0 var\(--led\)/);
    for (const part of ['.mod__head', '.head__part', '.brand', '.rail', '.tabs']) {
        assert.match(says(part), /border-(?:left|right|bottom):1px solid var\(--edge-lo\)/, part);
        assert.match(says(part), /box-shadow:[^;]*var\(--edge-hi\)/, part);
    }
    const names = [...page.matchAll(/<span class="name">([^<]*)<\/span>/g)].map((m) => m[1].toLowerCase());
    assert.deepEqual(['plate', 'pocket', 'groove'].filter((word) => !names.includes(word)), []);
});

// The header holds the clock in a pocket: 5 px above it, 5 of padding, the clock, 5 of padding, 5 below, and the line
// under the header.
test('the measures of the header add up to the clock in its pocket', () => {
    const px = (name) => +tokens.match(new RegExp(`--${name}:\\s*(\\d+)px`))[1], clock = +read('js/app-controller.js').match(/\n  HDR_H = (\d+);/)[1];
    assert.match(says('.tray'), /padding:var\(--sp-2\) var\(--sp-3\)/);
    assert.doesNotMatch(says('.tray'), /border|overflow/);
    assert.match(says('.head'), /height:var\(--sp-7\);.*border-bottom:1px /);
    assert.equal(px('sp-7'), px('sp-2') + px('sp-2') + clock + px('sp-2') + px('sp-2') + 1);
    assert.match(says('.dock'), /padding:0 var\(--sp-4\) 0 var\(--sp-5\)/, '21 px from the name');
    for (const token of ['inset', 'pocket', 'edge-hi']) assert.ok(says('.tray').includes(`var(--${token})`), token);
    assert.match(kit, /@container app \(max-width: 610px\) \{[^\n]*\.tray\[data-empty\] \{ display:none; \}/, 'a phone has no empty pocket');
    // Its red light comes when the clock is there, and goes at once with it.
    assert.match(says('.tray::after'), /var\(--spill\).*opacity:0/);
    assert.match(says('.tray:not([data-empty])::after'), /opacity:1;.*transition:opacity var\(--t-3\) var\(--ease\) var\(--t-2\)/);
});

/// The parts of each list [a, b, c] that is written out in this source.
function lists(src) {
    const done = [], open = []; let before = '';
    for (const [token] of src.replace(/\/\/.*/g, '').matchAll(/'[^']*'|`[^`]*`|\s+|[\s\S]/g)) {
        if (']})'.includes(token)) { const l = open.pop(); if (l?.literal) done.push(l.parts.map((p) => p.trim())); }
        if (token === ',' && open.at(-1)?.parts) open.at(-1).parts.push('');
        for (const l of token === ',' ? open.slice(0, -1) : open) if (l.parts) l.parts[l.parts.length - 1] += token;
        if ('[{('.includes(token)) open.push(token === '[' ? { parts: [''], literal: !/[\w\])]\s*$/.test(before) || /\breturn\s*$/.test(before) } : {});
        before = (before + token).slice(-40);
    }
    return done;
}

// B612 Mono advances 0.65 em for each glyph, in both weights (measured in a browser). fit() leaves 8 characters at the
// full size and 11 at the size of a word. The large readouts begin at the first golden width of a room where both fit.
test('a readout is not cut', () => {
    const ADVANCE = 0.65, code = read('js/app-controller.js'), px = (name) => +tokens.match(new RegExp(`--${name}:\\s*(\\d+)px`))[1];
    const size = (body) => px(body.match(/font-size:var\(--(fs-\d)\)/)[1]), wide = (n, at) => n * ADVANCE * at;
    const [, from, large] = [...kit.matchAll(/@container room \(min-width: (\d+)px\) \{((?:[^{}]*\{[^{}]*\})*)/g)].find((m) => m[2].includes('.rack__v')) || assert.fail('the kit has no step to large readouts');
    const own = (part) => large.split('}').find((r) => r.split('{')[0].trim() === part) || assert.fail(part + ' has no large size');
    assert.match(own('.rack__v'), /font-size:var\(--fs-5\); line-height:var\(--lh-4\)/);
    assert.match(own('.rack__v[data-size="word"]'), /font-size:var\(--fs-4\)/);
    assert.deepEqual(says('.rack__v[data-size="long"]').match(/--fs-\d/g), ['--fs-2'], 'a long value has one size everywhere');
    const small = kit.match(/\n\.rack__cell \{([^}]*)\}/)[1], sides = (body) => px(body.match(/padding:(?:var\(--sp-\d\) )?var\(--(sp-\d)\);/)[1]);
    assert.deepEqual([small, own('.rack__cell')].map(sides), [13, 21], 'the padding at the sides of a cell, below the step and from it');

    // fit() itself: how many characters it leaves at each size.
    const fit = new Function('v', code.match(/\n  fit\(v\) \{(.*)\}\n/)[1]), most = (sign, kept) => { let n = 1; while (fit(sign.repeat(n + 1)) === kept) n++; return n; };
    const full = most('8', false), word = most('A', 'word');
    assert.deepEqual([full, word], [8, 11]);

    // The units in the source, in the third place of a row. One that is computed (v.tJitterU) is short: ns, µs, s, min or h.
    const rows = [...code.matchAll(/^ +\['([\w ]+)', .+?, (?:'([^']*)'|v\.\w+U), /gm)].map((m) => [m[1], m[2] ?? 'min']);
    assert.equal(rows.length, 23, 'the rows of SKY, TIMING, DEVICE and REWIND');
    const unit = Math.max(...rows.map(([, u]) => [...u].length));
    assert.equal(unit, 'lines/s'.length);
    // One cell has a longer unit: "per 16 pulses", in the rack of SIGNAL PATH. Its value is always the digit 1.
    assert.match(code, /v: '1', u: 'per ' \+ sp\.group \+ ' pulses'/);
    const need = Math.max(wide(full, size(own('.rack__v'))) + px('sp-1') + wide(unit, px('fs-1')), wide(word, size(own('.rack__v[data-size="word"]'))), wide(1, px('fs-5')) + px('sp-1') + wide('per 16 pulses'.length, px('fs-1')));

    // The content of a cell: the room without the padding of the page, the border of the rack, the lines between the cells
    // and the padding of the cell. A rack in a module (REWIND, SIGNAL PATH) also loses that module's border and padding.
    const module = 2 + 2 * px('sp-4');
    const content = (R, cells, side, { page = px('sp-5'), lost = 0 } = {}) => (Math.min(R, px('w-page')) - 2 * page - lost - 2 - (cells - 1)) / cells - 2 * side;
    const step = (R, lost) => content(R, 6, sides(own('.rack__cell')), { lost });
    assert.deepEqual([need, step(1255), step(1597)].map((n) => +n.toFixed(2)), [203.85, 159, 216]);
    assert.equal(+from, [1255, 1597].find((R) => need <= step(R, module)));

    // Every width of a room from 360 px (a small phone) up: six cells side by side, three from 987 px down, two from 610.
    const columns = [...kit.matchAll(/@container room \(max-width: (\d+)px\) \{ \.rack \{ grid-template-columns:repeat\((\d)/g)].map((m) => [+m[1], +m[2]]);
    assert.deepEqual(columns, [[987, 3], [610, 2]]);
    assert.match(kit, /@container room \(max-width: 610px\) \{ \.page \{ padding:var\(--sp-4\); \} \}/);
    const inModule = sides(kit.match(/\n:where\(\.mod\) \.rack__cell \{([^}]*)\}/)[1]), at = size(kit.match(/\n\.rack__v \{([^}]*)\}/)[1]), atWord = size(says('.rack__v[data-size="word"]'));
    assert.deepEqual([inModule, at, atWord], [8, 23, 18]);
    const cells = (R) => (R <= 610 ? 2 : R <= 987 ? 3 : 6);
    const has = (R, mod) => content(R, cells(R), R >= +from ? sides(own('.rack__cell')) : mod ? inModule : sides(small), { page: px(R <= 610 ? 'sp-4' : 'sp-5'), lost: mod ? module : 0 });
    const value = (v, u = '') => ({ text: [v, u].join(' ').trim(), need: (R) => wide([...v].length, fit(v) === 'word' ? (R >= +from ? px('fs-4') : atWord) : R >= +from ? px('fs-5') : at) + (u ? px('sp-1') + wide([...u].length, px('fs-1')) : 0) });
    const line = (text) => ({ text, need: () => wide([...text].length, px('fs-1')) }), name = (text) => ({ text, need: () => [...text].length * (ADVANCE + 0.09) * px('fs-1') });
    /// Which of these texts are cut, and in rooms of what width.
    const cut = (list, mod) => list.flatMap(({ text, need }) => [2, 3, 6].flatMap((n) => {
        const bad = []; for (let R = 360; R <= 1700; R++) if (cells(R) === n && need(R) > has(R, mod)) bad.push(R);
        return bad.length ? [`"${text}" is cut in ${n} columns, in rooms of ${bad[0]} to ${bad.at(-1)} px`] : [];
    }));

    // ASSUMPTION: below the step, a value with a unit is no longer than these. Nothing in the code limits most of them. A
    // longer one of up to 8 characters is cut at the narrowest widths of six columns, and the page then shows an ellipsis.
    // Each row with a unit is here, with the reason for its length. A new one needs a place here.
    const LONGEST = {
        Recorded: ['99999', 'passes: whole ones'],
        'Phase jitter': ['99999.9', 'tiny(): one decimal, up to a tenth of a second in µs'], 'Peak to peak': ['99999.9', 'the same'],
        'Osc drift': ['-9999.9', 'ppm with a sign and one decimal'],
        Holdover: ['9999.9', 'lasted(): one decimal under 600 s and from 10 h, so 416 days'],
        'Die temp': ['-40', 'whole degrees, down to the end of the scale of the chip'],
        Stream: ['99999', 'lines in a second: whole ones'], Config: ['99999', 'keys in config.txt: whole ones'],
        'Pulse phase': ['-999.99', 'µs with a sign and two decimals, up to a millisecond'],
    };
    const longest = (table, list) => { assert.deepEqual([...new Set(list.map(([k]) => k))].filter((k) => !table[k]), [], 'a row with a unit that this test does not know'); return list.map(([k, u]) => value(table[k][0], u)); };
    const withUnit = rows.filter(([, u]) => u), block = (from, to) => { const at = code.indexOf(from), end = code.indexOf(to, at); assert.ok(at > 0 && end > at, from); return code.slice(at, end); };
    const face = block('\n  faceRack() {', '\n    return [['), faceUnits = { "'%'": value('100', '%'), unit: value('0.1', 'ms') };         // Brightness, and Significant to: 1 ms, 10 ms, 0.1 s or 1 s
    assert.deepEqual([...new Set(lists(face).filter((l) => l.length === 4 && l[1] !== "''" && !l.every((x) => /^'\w+'$/.test(x))).map((l) => l[1]))].sort(), Object.keys(faceUnits).sort(), 'the units on FACE');
    const some = [value('8'.repeat(full)), value('A'.repeat(word)), ...longest(LONGEST, withUnit), ...Object.values(faceUnits)];
    assert.deepEqual(cut(some, false), [], 'on top of a room');

    // The lines under the values on top of SKY, TIMING, DEVICE and FACE, from the source. What the code puts together is
    // here at its longest. A new line of that kind needs a place here.
    const strings = (src) => [...src.matchAll(/'([^']*)'/g)].map((m) => m[1]), onLine = (from) => strings(block(from, '\n'));
    const CITY = 14, cities = Intl.supportedValuesOf('timeZone').map((z) => clockZone(z).split('/').pop().length);
    assert.ok(Math.max(...cities) <= CITY, 'the longest name of a city');
    const assumed = 'C'.repeat(CITY) + ' · ASSUMED', summer = 'C'.repeat(CITY) + ' · DST';
    const GROWS = {
        "inViewBySystem(S.sats, ' ')": ['G14 R10 E12 C20 J5'], "'HIGHEST ' + num(S.peakEl, 0, '°')": ['HIGHEST 90°'], "v.sObs + ' READINGS'": ['9999.9k READINGS'],
        "'FROM ' + (this._review.source === 'pccd' ? 'pccd' : 'THIS BROWSER')": ['FROM THIS BROWSER'], 'v.tHoldSub': onLine('tHoldSub: '), "'DROPPED ' + v.tDrop": ['DROPPED 999999'],
        "'pccd ' + String((bi && bi.version) || '').split('+')[0]": ['pccd 10.10.10'], 'age.rkAge': [], "'pccd · ' + (days.stream || days).retain + ' DAYS'": ['pccd · 9999 DAYS'],
        "(num(S && S.fix.sats) + ' OF ' + num(S && S.viewed)).replace(/^— OF —$/, 'SATS NOT GIVEN') + (S && S.viewed != null ? ' SATS' : '')": ['SATS NOT GIVEN', '99 OF 99 SATS'],
        'p.name': [...onLine('placeName() {'), ...strings(block('  placeShown() {', '\n  }'))],
        "'±' + (pr.uUs < 1 ? '<1' : pr.uUs) + ' µs'": ['±9999999 µs'], "'NO PULSE · ' + lasted(age).join(' ')": ['NO PULSE · 599.9 s', 'NO PULSE · 999.9 h'],
        "'AUTO · LIGHT ' + b.adc": ['AUTO · LIGHT 4095'], "'AUTO · LIGHT ' + at.adc": ['AUTO · LIGHT 4095'],
        "city + ' · ASSUMED'": [assumed], "city + (z.summer ? ' · DST' : '')": [summer],
    };
    const top = block('\n  rackOf(room, v) {', '\n    const cells ='), grid = block('\n  gridCell() {', '\n  }'), met = new Set();
    const cellRows = [...lists(top), ...lists(grid)].filter((l) => l.length >= 5 && /^'/.test(l[0])), under = [...cellRows.map((l) => l[3]), ...lists(face).filter((l) => l.length === 4).map((l) => l[2]).filter((x) => x !== 'why')];
    assert.equal(cellRows.length, 18, 'the rows of SKY, TIMING and DEVICE, with Grid');
    const written = under.flatMap((src) => {
        const found = Object.keys(GROWS).filter((part) => src.includes(part)); let rest = src;
        for (const part of found) { met.add(part); rest = rest.replace(part, ''); }
        assert.doesNotMatch(rest.replace(/'[^']*'/g, ''), /\+|\bv\.|\$\{|\b(num|String|lasted)\(/, 'a line that this test does not know: ' + src);
        return [...found.flatMap((part) => GROWS[part]), ...strings(rest)];
    });
    assert.deepEqual(Object.keys(GROWS).filter((part) => !met.has(part)), [], 'not in the source any more');
    const reasons = [...(top + face).matchAll(/\b(?:why|none)\(([^()]*)\)/g)].flatMap((m) => strings(m[1])), plain = cellRows.map((l) => l[5]).filter((x) => /^'[^']*'$/.test(x ?? '')).flatMap(strings), old = [...strings(block('\n  rackFresh() {', '\n  }')), '59 MIN AGO'];
    const subs = [...new Set([...written, ...reasons, ...plain, ...old])];
    assert.equal(plain.length, 2, 'the reasons of Link and Stream');
    for (const known of ['SENSOR IN THE CHIP', 'GPS DISCIPLINED', 'LOCATION DENIED', 'SETTINGS NOT READ', 'NO DATA RECEIVED', 'REMEMBERED DRIVE', 'NOTHING SEEN YET']) assert.ok(subs.includes(known), known);
    // The two exceptions, both under Zone on FACE: ' · ASSUMED' is cut from a city of 9 letters or more, ' · DST' from 13.
    const LONG = { [assumed]: 24, [summer]: 20 };
    assert.equal(Math.floor(has(988, false) / (ADVANCE * px('fs-1'))), 18, 'what a cell holds at 988 px');
    assert.deepEqual(Object.fromEntries(subs.filter((text) => [...text].length > 18).map((text) => [text, [...text].length])), LONG);
    assert.deepEqual(cut(subs.filter((text) => !LONG[text]).map(line), false), []);

    // The two racks in a module, with every text that they have in the source, at the ends of the sliders of SIGNAL PATH.
    const rewind = block('rvRack: this.rackCells([', ']),'), path = block('spRack: st ? [', '] : []');
    const names = (src) => [...src.matchAll(/(?:k: |^ +\[)'([^']*)'/gm)].map((m) => name(m[1]));
    const largest = { 'sp.floorUs': RANGE.floorUs[1], 'sp.group': RANGE.group[1], 'Math.sqrt(sp.group).toFixed(2)': Math.sqrt(RANGE.group[1]).toFixed(2) };
    const texts = (src) => [...src.matchAll(/'([^']*)'|`([^`]*)`/g)].map((m) => line(m[1] ?? m[2].replace(/\$\{([^}]*)\}/g, (_, x) => largest[x] ?? assert.fail(x))));
    assert.deepEqual([names(rewind).length, names(path).length], [6, 6]);
    // SIGNAL PATH writes its rows in another way, so they have a list of their own.
    const PATH = {
        'Raw, RMS': ['99999.9', 'one decimal, up to a tenth of a second in µs'], 'Filtered, RMS': ['99999.9', 'the same'],
        Rate: ['1', 'always one mean, for so many pulses'], Gate: ['±99999', 'whole µs with their sign, up to a tenth of a second'],
    };
    const pathUnits = [...path.matchAll(/\{ k: '([^']*)', v: .+?, u: (?:'([^']*)'|'per ' \+ sp\.group \+ ' pulses'), s: /g)].map((m) => [m[1], m[2] ?? `per ${RANGE.group[1]} pulses`]);
    assert.equal(pathUnits.length, 6);
    // The latitude in REWIND has no unit, but it is as long as a word can be: two digits, five decimals and its letter.
    const held = [value('8'.repeat(full)), value('51.47790° N'), ...longest(LONGEST, withUnit.filter(([k]) => rewind.includes(`['${k}'`))), ...longest(PATH, pathUnits.filter(([, u]) => u)), ...[rewind, path].flatMap((src) => [...names(src), ...texts(src)])];
    assert.ok(held.some((t) => t.text === 'SENSOR IN THE CHIP'));
    // The one exception: the line under Gate in SIGNAL PATH, with the floor at its largest.
    const known = ['"AT THE FLOOR OF 20 µs" is cut in 2 columns, in rooms of 360 to 389 px', '"AT THE FLOOR OF 20 µs" is cut in 6 columns, in rooms of 988 to 1073 px'];
    assert.deepEqual(cut(held, true), known, 'in a module only this is cut: ' + known.join('; '));
});

// The code lays the bay for a narrow room, and the kit lays its tools for one. Both change at the same width.
test('the bay is narrow at the same width in the code and in the kit', () => {
    const [, code] = read('js/app-controller.js').match(/get bayNarrow\(\) \{[^\n]*clientWidth <= (\d+);/) || assert.fail('bayNarrow has no width');
    const [, css] = kit.match(/@container room \(max-width: (\d+)px\) \{ \.face__stage \{/) || assert.fail('the kit has no narrow bay');
    assert.equal(code, css);
});

test('what a column holds cannot make it wider than its place', () => {
    for (const part of ['.page', '.room', '.stack', '.group', '.mod__body', '.face', '.split', '.half']) {
        const own = says(part);
        assert.match(own, /display:grid/, part);
        assert.match(own, /grid-template-columns:(repeat\(2,)?minmax\(0,/, part);
    }
});

// The bay on FACE. The wall, the floor and the light are in a box that is cut. The clock stands beside that box: it folds
// and flies over the page, and nothing cuts it.
test('the bay cuts its wall and its floor, and never the clock', () => {
    assert.match(says('.face__room'), /position:absolute; inset:0; overflow:hidden/);
    for (const part of ['.face', '.face__stage', '.face__bar']) assert.doesNotMatch(says(part), /overflow|clip|contain/, part);
    // The bay is a pocket. Its shade lies on the wall, so it is drawn after the wall.
    assert.match(says('.face__room'), /box-shadow:0 1px 0 var\(--edge-hi\)/, 'a lit lower lip');
    assert.match(says('.face__room::after'), /box-shadow:var\(--pocket\)/);
    const drop = ['wall-a', 'wall-b', 'floor-a', 'floor-b', 'lamp', 'gloss'];
    for (const token of drop) assert.ok(says('.face__stage').includes(`--${token}:var(--bay-${token})`), token);
    for (const token of ['spill', 'shade']) assert.ok(says('.face__stage').includes(`--${token}-a:var(--bay-${token})`), token);
    for (const name of ['dark', 'light']) {
        const own = base.match(new RegExp(`\\[data-theme="${name}"\\] \\{([^}]*)\\}`))[1];
        for (const token of [...drop, 'spill', 'shade']) assert.match(own, new RegExp(`--bay-${token}:`), `${name}: --bay-${token}`);
    }
});

test('the mirror image, the red light and the shade belong to a clock at rest', () => {
    assert.match(says('.face__bar[data-pose]'), /-webkit-box-reflect:below 0 linear-gradient\(transparent max\(52\.8%, calc\(100% - var\(--bay-under\)\)\), var\(--gloss\)\)/, 'and the image ends with the floor');
    assert.match(says('.face__stage[data-folding] .face__bar'), /-webkit-box-reflect:initial;/);
    assert.doesNotMatch(kit, /-webkit-box-reflect:\s*none/, 'Chrome drops that declaration, and the image stays');
    assert.match(kit, /\.face__stage\[data-folding\] :is\(\.stage__spill, \.stage__shade\) \{ opacity:0; \}/);
    assert.match(says('.face__stage[data-folding]::before'), /opacity:1/, 'the room gets darker');
    // At rest the tools lie over the mirror image. While the clock folds it passes over them.
    const z = (part) => +(says(part).match(/z-index:(\d+)/) || [0, 0])[1];
    assert.ok(z('.face__tools') > z('.face__bar') && z('.face__bar') > z('.face__stage::before'));
    assert.match(says('.face__stage[data-folding] .face__tools'), /z-index:auto/);
});

// The stage is above all of the page. Its clock flies over the page, so only the wall and the floor are cut.
test('the stage lies above everything, and never cuts the clock', () => {
    const z = (part) => +(says(part).match(/z-index:(\d+)/) || [0, 0])[1];
    for (const m of kit.matchAll(/z-index:(\d+)/g)) assert.ok(+m[1] <= z('.stage'), m[0]);
    assert.ok(z('.stage') > z('.pop'));
    assert.match(says('.stage__room'), /position:absolute; inset:0; overflow:hidden/);
    for (const part of ['.stage', '.stage__clock', '.stage__rig']) assert.doesNotMatch(says(part), /overflow|clip|contain/, part);
    // mapBox() counts from the upper left corner of the clock (flyToBay).
    assert.match(says('.stage__clock'), /transform-origin:0 0(;|$| )/);
    assert.match(says('.stage[data-state="down"]'), /visibility:hidden; pointer-events:none/);
    assert.match(says('.stage[data-state="fly"]'), /pointer-events:none/);
    assert.match(says('.stage__clock[data-pose]'), /-webkit-box-reflect:below 0 linear-gradient\(transparent 52\.8%, var\(--gloss\)\)/);
});

// An installed app is drawn under the notch of a phone. A browser that does not know env() keeps the declaration before it.
// The bar is in the middle, so the larger of the two sides counts for both. The controller sets its lower edge.
test('the plates of the stage keep clear of the notch', () => {
    for (const [part, plain, inset] of [
        ['.stage__badge', 'top:var(--sp-4);', 'top:max(var(--sp-4), env(safe-area-inset-top));'],
        ['.stage__bar', 'max-width:calc(100% - 2 * var(--sp-4));', 'max-width:calc(100% - 2 * max(var(--sp-4), env(safe-area-inset-left), env(safe-area-inset-right)));'],
    ]) assert.ok(says(part).includes(plain + ' ' + inset), part);
});

// The widest of the two rows gives the bar its width. In one row that wraps, the line would add its own width to that of
// the keys, also when it lies under them.
test('the bar of the stage is as wide as its keys, with its line under them', () => {
    assert.match(says('.stage__bar'), /display:flex; flex-direction:column/);
    assert.doesNotMatch(says('.stage__bar'), /flex-wrap/);
    assert.match(says('.stage__bar'), /width:max-content; max-width:calc\(100% - 2 \* var\(--sp-4\)\)/);
    assert.match(says('.stage__keys'), /display:flex;.*flex-wrap:wrap/);
    assert.doesNotMatch(says('.stage__line'), /flex:/);
    for (const page of ['index.html', 'kit.html']) {
        const bar = read(page).match(/<div class="stage__bar"[\s\S]*?<\/section>|<div class="stage__bar"[^\n]*/)[0], [keys, line] = bar.split('<div class="line stage__line">');
        assert.match(keys, /^<div class="stage__bar"[^>]*>\s*<div class="stage__keys">/, page);
        assert.equal(keys.replace(/<input[^>]*>/, '').match(/<div\b/g).length - keys.match(/<\/div>/g).length, 1, page + ': the row of keys ends before the line');
        assert.doesNotMatch(line, /<button/, page);
    }
});

test('a clock that moves on the stage takes no input', () => {
    assert.match(says('.stage[data-lift] .stage__clock'), /pointer-events:none/);
});

test('the clock of the header that folds over the open room takes no input', () => {
    assert.match(says('.tray[data-lift]'), /pointer-events:none/);
    assert.doesNotMatch(kit, /\.(?:tray|dock__stage|board|hinge|pivot|pin)\b[^{]*\{[^}]*pointer-events:(?!none)/, 'and no part of it does');
});

test('the bar of the stage rests, and takes less room', () => {
    assert.match(kit, /\.stage\[data-rest\] \.stage__bar \{ opacity:0; pointer-events:none; \}/);
    assert.match(says('.stage[data-rest]'), /cursor:none/);
    assert.match(kit, /\.stage__bar:is\(\[data-fit="1"\], \[data-fit="2"\], \[data-fit="3"\]\) \.seg__name \{ display:none; \}/);
    assert.match(kit, /\.stage__bar:is\(\[data-fit="2"\], \[data-fit="3"\]\) \{ bottom:var\(--sp-4\); \}/);
    assert.match(kit, /\.stage__bar\[data-fit="3"\] \.stage__line \{ display:none; \}/);
});

test('the clock that leaves the stage has no mirror image, no red light and no shade, and passes over the bar', () => {
    assert.match(says('.stage[data-lift] .stage__clock'), /z-index:4; -webkit-box-reflect:initial;/);
    assert.match(kit, /\.stage\[data-lift\] :is\(\.stage__spill, \.stage__shade\) \{ opacity:0; \}/);
    assert.match(says('.stage[data-lift] .stage__bar'), /pointer-events:none/);
});

test('in a narrow room the tools are a row under the bay', () => {
    const narrow = kit.match(/@container room \(max-width: 610px\) \{([^\n]*\.face__tools[^\n]*)\}/)[1];
    assert.match(narrow, /\.face__stage \{ display:flow-root; height:auto; \}/);
    assert.match(narrow, /\.face__room \{ bottom:auto; height:var\(--bay-h\); \}/);
    assert.match(narrow, /\.face__tools \{ position:static; margin-top:calc\(var\(--bay-h\) \+ var\(--sp-4\)\); \}/);
});

// The link of the hinge is the top layer of the clock: one half of it lies on each board, with a pin in each.
test('the hinge lies over both boards, so no half of its link is hidden', () => {
    const z = (part) => +(kit.match(new RegExp(`(?:^|[\\n,}])\\s*\\.${part}\\s*\\{[^}]*z-index:\\s*(\\d+)`)) || [0, 0])[1];
    const layers = { board: z('board'), pivot: z('pivot'), hinge: z('hinge') };
    assert.ok(layers.hinge > layers.board && layers.hinge > layers.pivot, JSON.stringify(layers));
    // Each view (stage, header, FACE) has its hinge in the part that turns, after the date board: the order above is theirs.
    const app = read('index.html'), views = [...app.matchAll(/<div class="pivot"[^>]*>([\s\S]*?)<div class="hinge"/g)];
    assert.equal(views.length, 3);
    for (const [, before] of views) assert.match(before, /<div class="board"/);
});

// A board is drawn to its own measures. The line at its edge lies over the drawing. A border would take a pixel
// from each side: far more of the board's height than of its length, so the drawing no longer fits its board, and
// the screws on the boards leave the line of the two in the link. (The link keeps its border: the code that places
// its two pins takes that pixel into account.)
test('the edge of a board takes no room from what is drawn in it', () => {
    const rules = [...kit.matchAll(/(?:^|\n)([^{}\n]+)\{([^}]*)\}/g)].map(([, names, body]) => ({ names: names.split(',').map((s) => s.trim()), body }));
    const board = rules.filter((r) => r.names.includes('.board')).map((r) => r.body).join(' ');
    assert.doesNotMatch(board, /border(?!-radius)/);
    assert.match(board, /outline:\s*1px solid var\(--clock-bezel\)/);
    assert.match(board, /outline-offset:\s*-1px/);
});

// Six screws hold the hinge. Four are drawn on the boards (clockface-svg.js). The two in the link are its pins.
test('a pin of the link is drawn as the screws beside it, and the link as the blocks', () => {
    const rule = (name) => kit.match(new RegExp(`(?:^|\\n)\\.${name}\\s*\\{([^}]*)\\}`))[1], face = read('js/clockface-svg.js');
    const pin = rule('pin'), socket = rule('pin::after'), lit = pin.match(/radial-gradient\(circle at (\d+)% (\d+)%, var\(--clock-head-hi\), var\(--clock-head\) \d+%, var\(--clock-head-lo\)\)/);
    assert.ok(lit && +lit[1] < 50 && +lit[2] < 50, 'a domed head, lit from the top left');
    assert.match(socket, /background:\s*var\(--inset\)/);
    assert.equal(socket.match(/clip-path:\s*polygon\(([^)]*)\)/)[1].split(',').length, 6);
    assert.match(kit, /\.hinge\s*\{[^}]*background:\s*var\(--clock-delrin\)/);
    for (const token of ['--clock-head-hi', '--clock-head', '--clock-head-lo', '--clock-delrin', '--inset']) assert.ok(face.includes(`var(${token},`), token);
    // Every colour of the clock has one value, in base.css, and the drawing falls back to that value.
    const own = Object.fromEntries([...base.matchAll(/--(clock-[\w-]+):\s*(#[0-9a-f]{6})/g)].map((m) => [m[1], m[2]]));
    for (const [, name, fallback] of face.matchAll(/var\(--(clock-[\w-]+), (#[0-9a-f]{6})\)/g)) assert.equal(fallback, own[name], name);
});

// The digits are red LEDs behind grey diffusers in a black face (mitxela's photographs). A segment that is off
// shows that grey. It is not a dim red.
test('a segment that is off is the grey of its diffuser', () => {
    const dim = base.match(/--face-dim:\s*(#[0-9a-f]{6})/)[1], [r, g, b] = [1, 3, 5].map((i) => parseInt(dim.slice(i, i + 2), 16));
    assert.ok(Math.max(r, g, b) - Math.min(r, g, b) <= 12, dim + ' has no colour of its own');
    assert.ok(r >= 48 && r <= 96, dim + ' shows on the black face and stays far under a lit segment');
    // The code falls back to the same grey on a page without the style sheet.
    assert.ok(read('js/app-controller.js').includes(`v('--face-dim', '${dim}')`));
    assert.match(read('js/clockface.js'), new RegExp(`ledDim: '${dim}'`));
});

// Smoked acrylic takes the grey of the diffusers away. Behind it a segment that is off is almost black, and only
// its outline shows on the face of its digit.
test('behind the smoked front a segment that is off is almost black', () => {
    const hex = (name) => base.match(new RegExp(`--${name}:\\s*(#[0-9a-f]{6})`))[1], light = (c) => Math.max(...[1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16)));
    const smoked = hex('face-dim-smoked');
    assert.ok(light(smoked) <= 36 && light(smoked) < light(hex('face-dim')) / 2, smoked + ' is almost black');
    assert.ok(light(smoked) > light(hex('clock-face')), 'its outline shows on the face of the digit');
    assert.ok(read('js/app-controller.js').includes(`v('--face-dim-smoked', '${smoked}')`));
    assert.match(read('js/clockface.js'), new RegExp(`ledDimSmoked: '${smoked}'`));
});

// The light sensor is a black part. Only a faint highlight shows that it is a dome.
test('the light sensor is black', () => {
    const hex = (name) => base.match(new RegExp(`--${name}:\\s*(#[0-9a-f]{6})`))[1], light = (c) => Math.max(...[1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16)));
    assert.ok(light(hex('clock-lens-lo')) <= 12, hex('clock-lens-lo') + ' is its body');
    assert.ok(light(hex('clock-lens')) <= 56 && light(hex('clock-lens')) > light(hex('clock-lens-lo')), hex('clock-lens') + ' is a faint highlight');
});

// The link of the acrylic front is cut from the same sheet as the two fronts.
test('with the acrylic front the link is of the smoked sheet', () => {
    const link = kit.match(/\[data-front="acrylic"\] \.hinge\s*\{([^}]*)\}/);
    assert.ok(link && /var\(--clock-glass\)/.test(link[1]) && /var\(--clock-glass-hi\)/.test(link[1]));
});

// The link turns when the clock folds, and the link of the stage's clock is a turned part when that clock lies flat. The light
// on the clock comes from above all the same: the code says how far the link is turned, and the sheen of the link and
// the heads of its two screws are turned back by as much.
test('the light on the link and on its two screws stays above when the link is turned', () => {
    const turn = kit.match(/@property --link-turn\s*\{([^}]*)\}/);
    assert.ok(turn && /syntax:\s*"<angle>"/.test(turn[1]) && /inherits:\s*true/.test(turn[1]) && /initial-value:\s*0deg/.test(turn[1]), 'the turn is an angle that the parts of the link inherit');
    // A browser that does not know @property has no turn until the code says one: there the link is drawn as not turned.
    assert.match(kit.match(/\[data-front="acrylic"\] \.hinge\s*\{([^}]*)\}/)[1], /linear-gradient\(calc\(180deg - var\(--link-turn, 0deg\)\),/, 'the sheen of the link');
    assert.match(kit.match(/(?:^|\n)\.pin\s*\{([^}]*)\}/)[1], /transform:\s*rotate\(calc\(-1 \* var\(--link-turn, 0deg\)\)\)/, 'the heads of its screws');
});

test('a link has the colours of the kit, not those of the browser', () => {
    assert.match(kit, /^a \{ color:inherit; text-decoration:underline 1px var\(--led\);/m);
    assert.match(page, /<a href=/, 'and the reference page shows one');
});

test('the reference page shows every part, and nothing that the kit does not have', () => {
    const have = classes(kit), shown = used(page), own = classes(bare((page.match(/<style>([\s\S]*?)<\/style>/) || [])[1] || ''));
    assert.ok(have.size > 40, have.size + ' classes');
    assert.deepEqual([...have].filter((c) => !shown.has(c)), []);
    assert.deepEqual([...shown].filter((c) => !have.has(c) && !own.has(c)), []);
});

/// What the app sets on the parts of the three seats, together as it sets them. '' is the part with nothing set.
const SEATS = {
    '.face__stage': ['', 'data-away', 'data-folding'],
    '.tray': ['', 'data-empty', 'data-lift', 'data-empty data-lift'],
    '.stage__bar': ['', 'data-fit="1"', 'data-fit="2"', 'data-fit="3"'],
    '.stage': ['data-state="up"', 'data-rest data-state="up"', 'data-lift data-state="up"', 'data-lift data-state="fly"', 'data-state="down"'],
};

test('the reference page shows each state of the three seats of the clock, on its part, and no other', () => {
    // The list above has the states that the kit draws.
    const drawn = Object.fromEntries(Object.keys(SEATS).map((part) => [part, new Set()]));
    for (const [, part, states] of kit.matchAll(/(\.(?:stage|stage__bar|tray|face__stage))(?::(?:is|not)\()?((?:\[data-[^\]]*\](?:, )?)+)/g)) for (const state of states.match(/data-[\w-]+(?:="\w+")?/g)) drawn[part].add(state);
    for (const [part, sets] of Object.entries(SEATS)) assert.deepEqual([...drawn[part]].sort(), [...new Set(sets.flatMap((set) => set.split(' ')))].filter((state) => state && state !== 'data-state="up"').sort(), part);

    const inside = (el) => el.childNodes.filter((n) => n.nodeType === 1).flatMap((n) => [n, ...inside(n)]);
    const find = (el, part) => inside(el).find((n) => (n.getAttribute('class') || '').split(' ').includes(part.slice(1)));
    const states = (attrs) => Object.entries(attrs).filter(([name]) => name.startsWith('data-') && name !== 'data-theme').map(([name, value]) => (value ? `${name}="${value}"` : name)).sort().join(' ');
    const attrs = (el) => Object.fromEntries(el.attributes.map((a) => [a.name, a.value]));
    const seats = inside(parse(page.slice(page.indexOf('<body>') + 6, page.indexOf('</body>')).replace(/<script[\s\S]*?<\/script>/g, ''))).find((n) => n.getAttribute('id') === 'seats');
    // The examples in the page itself.
    const shown = Object.fromEntries(Object.keys(SEATS).map((part) => [part, inside(seats).filter((n) => (n.getAttribute('class') || '').split(' ').includes(part.slice(1))).map((n) => states(attrs(n)))]));
    // The copies that its script makes: the group of the first `part`, with the attributes set on `on` in it. A selector
    // that finds nothing would stop the script in the browser.
    const list = page.match(/for \(const \[part, name, says, set, on = part\] of \[\n([\s\S]*?)\n\]\)/)[1].split('\n');
    for (const row of list) {
        const [, part, name, set, on = part] = row.match(/^ +\['(\.\w+)', '([^']*)', '[^']*', \{ ([^}]*) \}(?:, '(\.\w+)')?\],$/) || assert.fail('a row that this test cannot read: ' + row);
        let group = find(seats, part) || assert.fail(`${name}: no ${part} is on the page`);
        while (group.getAttribute('class')?.split(' ').includes('group') !== true) group = group.parentNode;
        const el = find(group, on) || assert.fail(`${name}: no ${on} is in the example`);
        assert.ok(shown[on], `${name}: ${on} is no part of a seat`);
        shown[on].push(states({ ...attrs(el), ...Object.fromEntries([...set.matchAll(/'([\w-]+)': '(\w*)'/g)].map((m) => [m[1], m[2]])) }));
    }
    for (const part of Object.keys(SEATS)) assert.deepEqual(shown[part].sort(), [...SEATS[part]].sort(), part);
});

test('the app is made of the kit\'s parts, uses them all, and has nothing of its own', () => {
    const css = read('css/pcc-components.css'), more = read('css/base.css');
    assert.deepEqual(faults(read('index.html'), css, more), []);
    // The check itself: each kind of fault is found, with its line.
    const found = (html) => faults(html, '.mod { gap:0 } /* .gone */ .rows > .row { gap:0 }', '.nojs { gap:0 }');
    assert.deepEqual(found('<p class="nojs"></p><div class="mod"><dl class="rows"><div class="row"></div></dl></div>'), []);
    assert.deepEqual(found('<i class="mod rows row"></i>\n<b class="gone" style="color:red" style-hover="x"></b>\n<p class="legend">' + 'word '.repeat(40) + '</p>'), [
        'line 2: style="color:red": use a part of the kit', 'line 2: style-hover="x": use a part of the kit',
        '.gone: the kit does not have it', '.legend: the kit does not have it',
        'line 3: 199 letters, and an explanation has room for 170: ' + 'word '.repeat(10) + '…']);
    assert.deepEqual(found('<i class="mod"></i>'), ['.rows: nothing on the page uses it, take it out of the kit', '.row: nothing on the page uses it, take it out of the kit']);
});
