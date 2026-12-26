// text_bytes_check.mjs — no byte of a text reaches the date board as a command.
// The date board takes every byte with bit 7 set as a command: 0x90 starts a new text, 0x91 sets the matrix
// frequency from the digits after it, 0x94 loads the nine bytes after it as its balance table, 0x9F starts its
// bootloader. The time board sent a `text` from config.txt or from USB as it stood. Outside ASCII every character
// of UTF-8 has such bytes: the sharp s is C3 9F, and most emoji begin F0 9F. A text with one of them left the
// date row dark until the power was cycled.
// The rule now: a byte with bit 7 set is left out of what goes to the date board, in every mode.
// This puts texts through the firmware's REAL parser and its REAL sendDate, and reads the bytes that go out.
// Run: node text_bytes_check.mjs
process.env.TZ = 'UTC';
const { default: factory } = await import('../clock-fw.mjs');

const results = [];
const check = (n, pass, why = '') => results.push({ n: pass ? n : `${n}${why && ' (' + why + ')'}`, pass: !!pass });
const hex = (bytes) => [...bytes].map((b) => b.toString(16).padStart(2, '0')).join(' ');

const M = await factory();
const w = (n, r = 'void', a = []) => M.cwrap(n, r, a);
w('emu_boot_cold', 'void', ['number'])(1718971200);
const serial = w('emu_config_line', 'void', ['string']), render = w('emu_render_mode', 'void', ['number']);
const TEXT = w('emu_mode_id', 'number', ['string'])('MODE_TEXT'), row = w('emu_daterow', 'number');
const LOAD_TEXT = 0x90, RELOAD_TEXT = 0x92;

/// The frame that sendDate hands to the UART for this text: [the text's bytes, the bytes after them up to the end].
function frame(text) {
  serial('text = ' + text);                              // cwrap writes the string as UTF-8, as a file or a terminal does
  render(TEXT);
  const all = M.HEAPU8.slice(row(), row() + 32), end = all.indexOf(RELOAD_TEXT, 1);
  return { first: all[0], body: all.slice(1, end < 0 ? 32 : end), end };
}
const ascii = (bytes) => String.fromCharCode(...bytes);

// 1. A plain text goes out as it is.
{
  const f = frame('HELLO');
  check('a plain text goes out as it is, between the two commands', f.first === LOAD_TEXT && ascii(f.body) === 'HELLO', hex(f.body));
}
// 2. Characters outside ASCII: none of their bytes goes out, and the rest of the text does.
for (const [name, text, want] of [
  ['a sharp s (C3 9F: the bootloader)', 'Stra\u00dfe', 'Strae'],
  ['an emoji (F0 9F 98 80)', 'HI \u{1F600} YOU', 'HI  YOU'],
  ['an N with a tilde (C3 91: the matrix frequency)', 'A\u00d1O 2027', 'AO 2027'],
  ['an O with a circumflex (C3 94: the balance table)', 'H\u00d4TEL 123456789', 'HTEL 123456789'],
  ['a degree sign', '21.5\u00b0C', '21.5C'],
]) {
  const f = frame(text), high = [...f.body].filter((b) => b & 0x80);
  check(`${name}: no byte of it reaches the date board`, f.end > 0 && !high.length, 'sent ' + hex(f.body));
  check(`${name}: the rest of the text is shown`, ascii(f.body) === want, JSON.stringify(ascii(f.body)));
}
// 3. A text of nothing but such characters leaves an empty row, and the frame is whole.
{
  const f = frame('\u00df\u00df\u00df');
  check('nothing but such characters: an empty text, and the frame still ends', f.first === LOAD_TEXT && f.end === 1, `end at ${f.end}, sent ${hex(f.body)}`);
}
// 4. The longest text that a line can hold still ends inside the buffer.
{
  const f = frame('ABCDEFGHIJKLMNOPQRSTUVWXYZ\u00df\u00df\u00df\u00df');
  check('a long text with such characters at its end: the frame ends, with no command in it', f.end > 0 && ![...f.body].some((b) => b & 0x80), hex(f.body));
}

let fail = 0;
for (const r of results) { if (!r.pass) fail++; console.log(`${r.pass ? 'PASS' : 'FAIL'}  ${r.n}`); }
console.log(fail ? `\n${fail} FAIL` : `\nALL PASS`);
process.exitCode = fail ? 1 : 0;
