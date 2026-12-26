// config_values_check.mjs — config.txt with a value that the clock does not expect.
//   - fake_latitude and fake_longitude: a position on the equator or on the meridian of Greenwich has a 0 in it. The
//     clock took 0 for "not given" and used neither this position nor the one from GPS. A number of degrees that no
//     place has is not a position.
//   - brightness: a word was read as 0, the darkest setting, and ".5" as 0.5 of 4095. A word is no setting, so the
//     clock dims by its sensor, as without the line.
//   - countdown_to: a date that is not in the calendar was worked out month by month, 12 s and more for a day of ten
//     digits. The time row stood meanwhile.
// Run: node config_values_check.mjs
import factory from '../clock-fw.mjs';

const results = []; const check = (n, pass, detail = '') => results.push([n, !!pass, detail]);
const RMC = '$GNRMC,120000.00,A,5128.67400,N,00000.09000,W,0.004,,210626,,,A,V*';
const sum = (s) => { let x = 0; for (const c of s.slice(1, s.indexOf('*'))) x ^= c.charCodeAt(0); return s + x.toString(16).toUpperCase().padStart(2, '0') + '\r\n'; };
async function clock(config) {
  const M = await factory(), w = (n, r = 'void', a = []) => M.cwrap(n, r, a);
  w('emu_boot_cold', 'void', ['number'])(1782043200);
  let at = 9;
  const load = (lines) => {
    const b = new TextEncoder().encode(lines.join('\r\n') + '\r\n'), p = M._malloc(b.length); M.HEAPU8.set(b, p);
    w('emu_register_file', 'void', ['string', 'number', 'number'])('/CONFIG.TXT', p, b.length); w('emu_file_mtime', 'void', ['number', 'number'])(9, ++at); w('emu_read_config')();
  };
  w('emu_set_pos', 'void', ['number', 'number'])(-9999, -9999); load(config);
  return { w, load, serial: w('emu_config_line', 'void', ['string']), peek: w('emu_cfg_peek', 'number', ['string']), lat() { return this.peek('latitude'); }, lon() { return this.peek('longitude'); }, nmea: w('emu_feed_nmea', 'void', ['string']), due: w('emu_zone_lookup_due', 'number') };
}
const near = (a, b) => Math.abs(a - b) < 1e-4;

for (const [lat, lon, what] of [['51.4779', '0', 'on the meridian of Greenwich'], ['0', '32.5', 'on the equator'], ['51.4779', '-0.0015', 'with no 0 in it']]) {
  const c = await clock([`fake_latitude = ${lat}`, `fake_longitude = ${lon}`]);
  check(`a fixed position ${what} is the clock's position`, near(c.lat(), +lat) && near(c.lon(), +lon), `${c.lat()} ${c.lon()}`);
  check('...and its zone is looked up without GPS', c.due() === 1, c.due());
  c.nmea(sum(RMC)); check('...and GPS does not move it', near(c.lat(), +lat) && near(c.lon(), +lon), `${c.lat()} ${c.lon()}`);
}
for (const [lat, lon] of [['51.4779', '1e40'], ['91', '10'], ['nan', '10'], ['10', 'inf'], ['51.4779', '-180.5']]) {
  const c = await clock([`fake_latitude = ${lat}`, `fake_longitude = ${lon}`]); c.nmea(sum(RMC));
  check(`${lat}, ${lon} is no position: the clock uses the one from GPS`, near(c.lat(), 51.4779) && near(c.lon(), -0.0015), `${c.lat()} ${c.lon()}`);
}
for (const [lines, what] of [[['fake_latitude = 10'], 'a latitude alone'], [['fake_longitude = 10'], 'a longitude alone'], [['fake_latitude = 0', 'fake_longitude = 0'], '0, 0']]) {
  const c = await clock(lines); c.nmea(sum(RMC)); check(`${what} is no position`, near(c.lat(), 51.4779) && near(c.lon(), -0.0015), `${c.lat()} ${c.lon()}`);
}
for (const [what, to] of [['its longitude taken out', (c) => c.load(['fake_latitude = 10'])], ['0, 0 from the app', (c) => { c.serial('fake_longitude = 0'); c.serial('fake_latitude = 0'); }]]) {
  const c = await clock(['fake_latitude = 10', 'fake_longitude = 20']); c.nmea(sum(RMC)); const fixed = near(c.lat(), 10) && near(c.lon(), 20);
  to(c); c.nmea(sum(RMC)); check(`a fixed position ends with ${what}`, fixed && near(c.lat(), 51.4779) && near(c.lon(), -0.0015), `${fixed} ${c.lat()} ${c.lon()}`);
}
const none = await clock(['page_ms = 2000']); none.nmea(sum(RMC));
check('without the two lines the clock uses the position from GPS', near(none.lat(), 51.4779) && near(none.lon(), -0.0015));

const AUTO = -1, rail = async (v) => (await clock([`brightness = ${v}`])).peek('brightness');
for (const v of ['auto', 'automatic', 'on', '-1', 'nan', '4096']) { const r = await rail(v); check(`brightness = ${v}: the sensor sets it`, r === AUTO, r); }
for (const [v, want] of [['.5', 2047.5], ['0.5', 2047.5], ['0.25', 3071.25], ['1.0', 0], ['0.0', 4095], ['0', 4095], ['1', 4094], ['2000', 2095], ['4095', 0]]) { const r = await rail(v); check(`brightness = ${v}: ${want} on the rail, where 0 is the brightest`, Math.abs(r - want) < 1, r); }

const countdown = async (v) => (await clock([`countdown_to = ${v}`])).peek('countdown_to');
for (const [v, iso] of [['2030-01-01', '2030-01-01T00:00:00Z'], ['2026-12-31T23:59:59Z', '2026-12-31T23:59:59Z'], ['2028-2-29T12:00:00Z', '2028-02-29T12:00:00Z']]) { const r = await countdown(v); check(`countdown_to = ${v} is that moment`, r === Date.parse(iso) / 1000 - 1, r); }
for (const v of ['2025-1-2147483647', '2025-2147483647-1', '2025-1-1T2147483647:0:0Z', '2025-1-1T0:2147483647:0Z', '-2147483647-1-1', '2026-13-01', '2026-12-32', '2026-0-10', '10000-1-1']) { const r = await countdown(v); check(`countdown_to = ${v} is no date`, r === 0, r); }

let fail = 0;
for (const [n, ok, detail] of results) { if (!ok) fail++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}${ok ? '' : `   [${detail}]`}`); }
console.log(fail ? `\n${fail} FAIL of ${results.length}` : `\nALL PASS (${results.length})`); process.exitCode = fail ? 1 : 0;
