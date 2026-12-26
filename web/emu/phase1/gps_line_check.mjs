// gps_line_check.mjs — a damaged sentence from the GPS module changes nothing.
// RMC (time and position) always had its checksum tested. GSV had not: SATVIEW took its count from any line that
// began like one, so one damaged digit was a wrong number of satellites until the next sentence.
// Run: node gps_line_check.mjs
import factory from '../clock-fw.mjs';

const M = await factory(), w = (n, r = 'void', a = []) => M.cwrap(n, r, a);
w('emu_boot_cold', 'void', ['number'])(1782043200);
const feed = w('emu_feed_nmea', 'void', ['string']), sats = w('emu_satcount', 'number'), peek = w('emu_cfg_peek', 'number', ['string']);
const nmea = (body) => { let x = 0; for (const c of body) x ^= c.charCodeAt(0); return `$${body}*${x.toString(16).toUpperCase().padStart(2, '0')}\r\n`; };
const results = []; const check = (n, pass, detail = '') => results.push([n, !!pass, detail]);

const GSV = [nmea('GPGSV,3,1,09,02,45,120,40,05,30,200,38,07,60,300,42,13,15,080,30,1'), nmea('GLGSV,1,1,04,65,20,040,30,66,40,100,35,72,10,200,25,81,55,310,41'), nmea('GAGSV,1,1,00,7')];
const zero = sats(); for (const l of GSV) feed(l);
check('good GSV sentences are counted, with and without a signal ID', sats() - zero === 13, sats() - zero);
let changed = 0, tried = 0; const before = sats();
for (const l of GSV) for (let i = 1; i < l.length; i++) for (const bit of [1, 4, 16]) {
  const c = String.fromCharCode(l.charCodeAt(i) ^ bit); if (c === '\0' || c === '\n') continue;
  tried++; feed(l.slice(0, i) + c + l.slice(i + 1)); if (sats() !== before && ++changed) for (const g of GSV) feed(g);
}
for (const l of ['$GPGSV\n', '$GPGSV,3,1,99,02*00\r\n', '$GPGSV,1,1,99*\r\n', '$GPGSV,*4A\r\n']) { tried++; feed(l); if (sats() !== before && ++changed) for (const g of GSV) feed(g); }
check(`${tried} damaged or cut GSV sentences change no count`, changed === 0, `${changed} did`);

const RMC = nmea('GNRMC,120000.00,A,5128.67400,N,00000.09000,W,0.004,,210626,,,A,V'); feed(RMC);
const at = () => `${peek('latitude')} ${peek('longitude')}`, home = at(); let moved = 0, n = 0;
for (let i = 7; i < RMC.length - 2; i++) for (const bit of [1, 4, 16]) { n++; feed(RMC.slice(0, i) + String.fromCharCode(RMC.charCodeAt(i) ^ bit) + RMC.slice(i + 1)); if (at() !== home) moved++; }
check(`${n} damaged RMC sentences move the clock nowhere`, moved === 0 && Math.abs(peek('latitude') - 51.4779) < 1e-4, `${moved} did`);

// A sentence that ends early lies in the buffer in front of the rest of the one before it.
let cuts = 0, taken = 0;
for (let s = 0; s < 60; s++) {
  const other = nmea(`GNRMC,1200${String(s).padStart(2, '0')}.00,A,5228.67400,N,00100.09000,W,0.004,,210626,,,A,V`);
  for (let i = 24; i < other.length - 5; i++) { feed(RMC); cuts++; feed(other.slice(0, i) + '\n'); if (at() !== home) taken++; }
}
check(`${cuts} RMC sentences that end early move the clock nowhere`, taken === 0, `${taken} did`);

let fail = 0;
for (const [t, ok, detail] of results) { if (!ok) fail++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${t}${ok ? '' : `   [${detail}]`}`); }
console.log(fail ? `\n${fail} FAIL` : '\nALL PASS'); process.exitCode = fail ? 1 : 0;
