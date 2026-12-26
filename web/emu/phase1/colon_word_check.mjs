// colon_word_check.mjs — every colon mode that the menu can store comes out whole in the export.
// The export writes a setting's value into a small buffer before it builds the $PMCFG line. The
// longest word a setting has is "alt_sawtooth": 12 characters and the byte that ends it. The buffer
// had 12 bytes, so that last byte went one past its end, into whatever the compiler had put there.
// This stores each of the six colon modes for COLON and for ACOLON, sends the set, and requires
// that each line is a sound sentence with the whole word in it.
// Run: node colon_word_check.mjs
process.env.TZ = 'UTC';
const { default: factory } = await import('../clock-fw.mjs');

const results = [];
const check = (n, pass) => results.push({ n, pass: !!pass });
const EVT = { BTN1: 0x91, BTN2: 0x92, REL: 0x93, S1: 0x94, S2: 0x95 };
const DISP = 2, WORDS = ['slowfade', 'heartbeat', 'sawtooth', 'alt_sawtooth', 'toggle', 'solid'];

const M = await factory();
const w = (n, r = 'void', a = []) => M.cwrap(n, r, a);
const ev = w('emu_menu_event', 'void', ['number']), layer = w('emu_menu_layer', 'number'), secOf = w('emu_menu_section', 'number');
const rowPtr = w('emu_daterow', 'number'), dirty = w('emu_menu_dirty', 'number'), eeCommit = w('emu_ee_commit', 'number');
const exStart = w('emu_menu_export_start'), exNext = w('emu_menu_export_next', 'string'), exPending = w('emu_menu_export_pending', 'number');
const row = () => { const p = rowPtr(); let s = ''; for (let i = 1; i <= 10; i++) { const c = M.HEAPU8[p + i]; if (c < 32 || c > 126) break; s += String.fromCharCode(c); } return s.trimEnd(); };
const back = () => { for (let i = 0; i < 6 && layer() !== 0; i++) { ev(EVT.S2); ev(EVT.REL); } };
w('emu_boot_cold', 'void', ['number'])(1783627200);
w('emu_ee_reset')();
w('emu_usb_host', 'void', ['number'])(1);

// EDIT on the item, one step on, COMMIT, and out of the menu.
function step(label) {
  back(); ev(EVT.S1); ev(EVT.REL);
  for (let g = 0; secOf() !== DISP && g < 8; g++) ev(EVT.BTN1);
  ev(EVT.S1); ev(EVT.REL);
  for (let h = 0; !(row().startsWith(label) && (label !== 'COLON' || !row().startsWith('COLONA'))) && h < 40; h++) ev(EVT.BTN1);
  const ok = row().startsWith(label);
  ev(EVT.S1); ev(EVT.REL); ev(EVT.BTN1); ev(EVT.S1); ev(EVT.REL); back();
  if (dirty()) eeCommit();
  return ok;
}
// The set that the clock sends now: { key: value }, or null when a line is no sound sentence.
function sent() {
  exStart();
  const got = {};
  for (let i = 0; i < 300 && exPending(); i++) {
    const l = (exNext() || '').trim();
    if (!l) continue;
    const m = /^\$(PMCFG,[^*]*)\*([0-9A-F]{2})$/.exec(l);
    if (!m) return null;
    let x = 0; for (const ch of m[1]) x ^= ch.charCodeAt(0);
    const f = m[1].split(',');
    if (x !== parseInt(m[2], 16) || f.length !== 5) return null;
    if (f[2] !== '0') got[f[3]] = f[4];
  }
  return got;
}

for (const [label, key] of [['COLON', 'colon_mode'], ['ACOLON', 'colon_alt_mode']]) {
  const seen = [];
  for (let n = 0; n < WORDS.length; n++) {
    check(`${label}: the item is there (step ${n + 1})`, step(label));
    const set = sent();
    const word = set && Object.entries(set).find(([k]) => k.toLowerCase() === key);
    check(`${label} step ${n + 1}: a sound set, with ${key} = ${word ? word[1] : '(none)'}`, set && word && WORDS.includes(word[1]));
    if (word) seen.push(word[1]);
  }
  check(`${label}: all six modes came out whole (${[...new Set(seen)].join(', ')})`, WORDS.every((x) => seen.includes(x)));
}

const bad = results.filter((r) => !r.pass);
for (const r of results) console.log((r.pass ? 'ok   ' : 'FAIL ') + r.n);
console.log(bad.length ? `${bad.length} FAILED` : `ALL PASS (${results.length})`);
process.exitCode = bad.length ? 1 : 0;
