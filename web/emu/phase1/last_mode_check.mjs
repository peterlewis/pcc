// last_mode_check.mjs — the clock always has a mode to show. nextMode() looks for the next mode that is on; with none
// on it never came back, and the clock stood until its power was cut.
//   - FW CRC is two modes behind one switch. As the only mode, switching it off in the menu took both: the first was
//     not the last one, and the second was never asked. Now the menu says LASt, as it does for every other mode.
//   - A factory reset takes the modes that the menu has set. Until config.txt is read again there may be none.
// Each case runs in a process of its own, because the old code does not return.
// Run: node last_mode_check.mjs
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import factory from '../clock-fw.mjs';

const EVT = { BTN1: 0x91, REL: 0x93, S1: 0x94, S2: 0x95 }, DIAG = 3;
async function clock(config) {
  const M = await factory(), w = (n, r = 'void', a = []) => M.cwrap(n, r, a);
  w('emu_boot_cold', 'void', ['number'])(1783627200);
  const b = new TextEncoder().encode(config), p = M._malloc(b.length); M.HEAPU8.set(b, p);
  w('emu_register_file', 'void', ['string', 'number', 'number'])('/CONFIG.TXT', p, b.length);
  w('emu_file_mtime', 'void', ['number', 'number'])(9, 9); w('emu_read_config')();
  const c = { w, ev: w('emu_menu_event', 'void', ['number']), layer: w('emu_menu_layer', 'number'), modes: w('emu_menu_modecount', 'number'), peek: w('emu_cfg_peek', 'number', ['string']) };
  const at = w('emu_daterow', 'number'); c.row = () => M.UTF8ToString ? M.UTF8ToString(at() + 1).trimEnd() : String.fromCharCode(...M.HEAPU8.subarray(at() + 1, at() + 11)).replace(/[^ -~].*/s, '').trimEnd();
  c.only = (mode) => { const id = w('emu_mode_id', 'number', ['string'])(mode); w('emu_render_mode', 'void', ['number'])(id); return id; };
  c.goto = (section, label) => { c.ev(EVT.S1); c.ev(EVT.REL); while (w('emu_menu_section', 'number')() !== section) c.ev(EVT.BTN1); c.ev(EVT.S1); c.ev(EVT.REL); for (let k = 0; k < 40 && !c.row().startsWith(label); k++) c.ev(EVT.BTN1); };
  return c;
}
const cases = {
  async crc() {
    const c = await clock('MODE_ISO8601_STD = off\r\nMODE_FIRMWARE_CRC = on\r\n');
    c.only('MODE_FIRMWARE_CRC_T'); const before = c.modes(); c.goto(DIAG, 'FW CRC'); const at = c.row();
    c.ev(EVT.S1); c.ev(EVT.REL); c.ev(EVT.BTN1); const says = c.row();
    return { ok: before === 2 && at.startsWith('FW CRC') && says.includes('LASt') && c.modes() === 2, before, at, says, after: c.modes() };
  },
  async crcOfMore() {
    const c = await clock('MODE_ISO8601_STD = on\r\nMODE_FIRMWARE_CRC = on\r\n');
    const before = c.modes(); c.goto(DIAG, 'FW CRC'); c.ev(EVT.S1); c.ev(EVT.REL); c.ev(EVT.BTN1);
    return { ok: before === 3 && c.modes() === 1 && c.peek('MODE:MODE_FIRMWARE_CRC_D') === 0, before, after: c.modes() };
  },
  async reset() {
    const c = await clock('page_ms = 2000\r\n');                       // it names no mode, so ISO 8601 is on
    const record = c.w('emu_record_mode', 'void', ['number', 'number']), iso = c.only('MODE_ISO8601_STD'), unix = c.only('MODE_UNIX');
    record(unix, 1); record(iso, 0);                                   // the menu's choice
    c.w('emu_factory_reset', 'void')();
    const none = c.modes(); c.ev(EVT.BTN1); c.ev(0x92); c.w('emu_read_config', 'void')();
    return { ok: none === 0 && c.modes() > 0 && c.layer() === 0, none, after: c.modes() };
  },
};
if (process.argv[2]) console.log(JSON.stringify(await cases[process.argv[2]]()));
else {
  let fail = 0;
  for (const [name, what] of [['crc', 'FW CRC as the only mode is not switched off: the menu says LASt'], ['crcOfMore', 'FW CRC beside another mode is switched off, both parts'], ['reset', 'a button between a factory reset and the reading of config.txt comes back']]) {
    const r = spawnSync(process.execPath, [fileURLToPath(import.meta.url), name], { timeout: 5000, encoding: 'utf8' });
    const got = r.status === 0 ? JSON.parse(r.stdout.trim().split('\n').pop()) : { ok: false, why: r.error?.code === 'ETIMEDOUT' ? 'it did not come back in 5 s' : r.stderr.slice(-300) };
    if (!got.ok) fail++; console.log(`${got.ok ? 'PASS' : 'FAIL'}  ${what}${got.ok ? '' : '   ' + JSON.stringify(got)}`);
  }
  console.log(fail ? `\n${fail} FAIL` : '\nALL PASS'); process.exitCode = fail ? 1 : 0;
}
