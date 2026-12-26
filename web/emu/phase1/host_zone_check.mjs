// host_zone_check.mjs — the emulated clock keeps UTC, whatever zone the computer is in.
// The firmware makes its time with mktime(): from the fields of a GPS sentence, from the RTC at power-on,
// and from "countdown_to" in config.txt. On the clock no zone is set, so mktime takes the fields as UTC.
// In the emulator mktime was the computer's: it took them as the computer's local time, so in New York
// the emulated clock ran five hours fast and in India five and a half hours slow. Greenwich hid it.
// The emulator now builds the firmware with a mktime that takes UTC.
// The firmware also uses mktime() to tidy a date whose day number is out of range, for the ISO week: the
// replacement has to do that too (Emscripten's timegm does not), so the week of 2000-01-01 is checked.
// A zone is fixed when the program starts, so this runs itself once for each zone.
// Run: node host_zone_check.mjs
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const T = 1718971200;                                   // 2024-06-21 12:00:00 UTC
if (process.argv[2] === 'probe') {
  const { default: factory } = await import('../clock-fw.mjs');
  const M = await factory();
  const w = (n, r = 'void', a = []) => M.cwrap(n, r, a);
  const cks = (s) => { let x = 0; for (const c of s) x ^= c.charCodeAt(0); return x.toString(16).toUpperCase().padStart(2, '0'); };
  w('emu_boot_cold', 'void', ['number'])(T - 5);
  const body = 'GNRMC,120000.00,A,5128.674,N,00000.090,W,0.0,0.0,210624,,,A';
  w('emu_feed_nmea', 'void', ['string'])('$' + body + '*' + cks(body) + '\r\n');
  const now = w('emu_now', 'number')();
  w('emu_config_line', 'void', ['string'])('countdown_to = 2030-01-01T00:00:00Z');
  const countdown = w('emu_cfg_peek', 'number', ['string'])('countdown_to');
  // The ISO week row of Saturday 2000-01-01, which is in week 52 of 1999: the firmware moves the day number
  // to the Thursday of that week (day 30 of month 0... of the year before) and lets mktime() tidy the date.
  const { loadEmu, tickN, snapshot } = await import('./conform/harness.mjs');
  const emu = await loadEmu({ stockPrecision: true }), mode = emu.M_ISOWEEK;
  emu.boot(946684800 - 1); emu.enable(mode);
  for (let g = 0; g < 40 && emu.mode() !== mode; g++) { emu.button1(); if (emu.pendsvPending()) emu.pendsv(); }
  tickN(emu, 1000);
  console.log(JSON.stringify({ now, countdown, week: snapshot(emu).dateRow }));
  process.exit(0);
}

const results = [];
const check = (n, pass, why = '') => results.push({ n: pass ? n : `${n}${why && ' (' + why + ')'}`, pass: !!pass });
const want = { now: T, countdown: Date.UTC(2030, 0, 1) / 1000 };
for (const zone of ['UTC', 'Europe/London', 'America/New_York', 'Asia/Kolkata', 'Asia/Tokyo', 'Pacific/Auckland', 'America/St_Johns']) {
  const run = spawnSync(process.execPath, [fileURLToPath(import.meta.url), 'probe'], { env: { ...process.env, TZ: zone }, encoding: 'utf8' });
  let got = null; try { got = JSON.parse(run.stdout.trim().split('\n').pop()); } catch { /* reported below */ }
  if (!got) { check(`${zone}: the probe ran`, false, (run.stderr || '').trim().split('\n').pop()); continue; }
  check(`${zone}: a GPS sentence for 12:00:00 UTC gives that second`, got.now === want.now, `${got.now - want.now} s off`);
  check(`${zone}: countdown_to = 2030-01-01T00:00:00Z is that instant`, Math.abs(got.countdown - want.countdown) <= 1, `${got.countdown - want.countdown} s off`);
  check(`${zone}: 2000-01-01 is in ISO week 1999-W52, day 6`, got.week === '1999-W52-6', `the row is "${got.week}"`);
}

const bad = results.filter((r) => !r.pass);
for (const r of results) console.log((r.pass ? 'ok   ' : 'FAIL ') + r.n);
console.log(bad.length ? `${bad.length} FAILED` : `ALL PASS (${results.length})`);
process.exitCode = bad.length ? 1 : 0;
