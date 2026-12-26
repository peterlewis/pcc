// tz_name_check.mjs — the row that shows the zone's name never sends more than it has room for.
// MODE_SHOW_TZ_NAME shows the two halves of the zone's name in turn: "America", then "Los_Angeles". The
// row has ten places. For the second half the firmware took the length of the WHOLE name as the length of
// what it had written, so with a place of more than ten characters the frame went on past the text: the
// zero byte that ends the ten characters, then whatever an earlier row had left in the buffer. The date
// board takes a zero byte as the end of the text and waits for its latch from there.
// This loads zones from the real TZRULES.BIN and reads the bytes that sendDate hands to the UART.
// Run: node tz_name_check.mjs
process.env.TZ = 'UTC';
import { readFileSync } from 'node:fs';
const { default: factory } = await import('../clock-fw.mjs');

const results = [];
const check = (n, pass, why = '') => results.push({ n: pass ? n : `${n}${why && ' (' + why + ')'}`, pass: !!pass });
const hex = (bytes) => [...bytes].map((b) => b.toString(16).padStart(2, '0')).join(' ');

const M = await factory();
const w = (n, r = 'void', a = []) => M.cwrap(n, r, a);
const reg = w('emu_register_file', 'void', ['string', 'number', 'number']);
const rules = readFileSync(new URL('../tzrules.bin', import.meta.url));
{ const p = M._malloc(rules.length); M.HEAPU8.set(rules, p); reg('/TZRULES.BIN', p, rules.length); }
const boot = w('emu_boot_cold', 'void', ['number']), serial = w('emu_config_line', 'void', ['string']), loadZone = w('emu_load_zone', 'number', ['string']);
const render = w('emu_render_mode', 'void', ['number']), row = w('emu_rowbuf', 'number');
const TZ_NAME = w('emu_mode_id', 'number', ['string'])('MODE_SHOW_TZ_NAME'), TEXT = w('emu_mode_id', 'number', ['string'])('MODE_TEXT');
const RELOAD_TEXT = 0x92, T0 = 1783627200;                    // a time with (t % 4) = 0

/// The frame for the zone's name at time `t`: the bytes between the two commands.
function frame(zone, t) {
  boot(t);
  const loaded = loadZone(zone) === 0;                         // the firmware's own loader, on the real file
  serial('text = ABCDEFGHIJKLMNOPQRSTUVWXYZ012'); render(TEXT);   // an earlier row: the buffer is full of it
  render(TZ_NAME);
  const all = M.HEAPU8.slice(row(), row() + 32), end = all.indexOf(RELOAD_TEXT, 1);
  return { loaded, body: all.slice(1, end < 0 ? 32 : end), end };
}
const ascii = (bytes) => String.fromCharCode(...bytes);

for (const [zone, area, place] of [
  ['Europe/London', 'Europe', 'London'],                    // both halves fit
  ['America/Los_Angeles', 'America', 'Los_Angele'],         // 11 characters: one too many
  ['Africa/Johannesburg', 'Africa', 'Johannesbu'],          // 12
  ['Africa/Dar_es_Salaam', 'Africa', 'Dar_es_Sal'],         // 13
]) {
  const p = frame(zone, T0), a = frame(zone, T0 + 2);
  check(`${zone}: the rules file has it`, p.loaded && a.loaded);
  check(`${zone}: the place is shown in ten places at most, and the frame ends after it`, p.end > 0 && ascii(p.body) === place, `end at ${p.end}, sent ${hex(p.body)}`);
  check(`${zone}: no zero byte goes to the date board`, !p.body.includes(0) && !a.body.includes(0), hex(p.body));
  check(`${zone}: the area is shown in the other two seconds`, ascii(a.body) === area, JSON.stringify(ascii(a.body)));
}

const bad = results.filter((r) => !r.pass);
for (const r of results) console.log((r.pass ? 'ok   ' : 'FAIL ') + r.n);
console.log(bad.length ? `${bad.length} FAILED` : `ALL PASS (${results.length})`);
process.exitCode = bad.length ? 1 : 0;
