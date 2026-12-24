// data_files_check.mjs — the page's data files are the clock's.
// The emulator reads the time zone rules, the map of the zones and the list of stars from web/emu. A release
// of the firmware carries the same three files in firmware/qspi/output. This fails if one of them differs by a
// byte. That also catches a map that Git LFS has left as its short pointer text.
// Run: node data_files_check.mjs
import { readFileSync } from 'node:fs';

let bad = 0;
for (const name of ['tzrules.bin', 'tzmap.bin', 'stars.bin']) {
  const page = readFileSync(new URL('../' + name, import.meta.url));
  const clock = readFileSync(new URL('../firmware/qspi/output/' + name, import.meta.url));
  const same = page.equals(clock);
  if (!same) bad++;
  console.log(`${same ? 'PASS' : 'FAIL'}  ${name} is the clock's   (${page.length} bytes${same ? '' : `, the clock's has ${clock.length}`})`);
}
console.log(bad ? `\n${bad} FAILED` : '\nALL PASS');
process.exitCode = bad ? 1 : 0;
