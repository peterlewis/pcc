// bs_line_check.mjs — a BS line needs both of its numbers.
// BS1 to BS5 are the five points of the curve from the light on the sensor to the brightness: "BS2 = 131,365".
// The parser looked for the comma one byte ahead of where it stood. For a line with no comma it ended one byte
// PAST the end of the value, and read what an earlier, longer line had left there as the second number: "BS2 = 300"
// after "BS2 = 200,500" set the point to 300 and 0. A value that filled the buffer was read, and written, one byte
// past the buffer.
// The rule now: with no comma the line changes nothing.
// This runs the firmware's REAL parser, over USB and from an in-memory /CONFIG.TXT.
// Run: node bs_line_check.mjs
process.env.TZ = 'UTC';
const { default: factory } = await import('../clock-fw.mjs');

const results = [];
const check = (n, pass, why = '') => results.push({ n: pass ? n : `${n}${why && ' (' + why + ')'}`, pass: !!pass });

let stamp = 100;
async function clock() {
  const M = await factory();
  const w = (n, r = 'void', a = []) => M.cwrap(n, r, a);
  const reg = w('emu_register_file', 'void', ['string', 'number', 'number']), mtime = w('emu_file_mtime', 'void', ['number', 'number']);
  const readConfig = w('emu_read_config'), peek = w('emu_cfg_peek', 'number', ['string']);
  w('emu_boot_cold', 'void', ['number'])(1718971200);
  return {
    serial: w('emu_config_line', 'void', ['string']),
    point: () => [peek('BS2_in'), peek('BS2_out')].map((v) => Math.round(v * 1e4) / 1e4),
    load(text) {
      const bytes = new TextEncoder().encode(text.join('\r\n') + '\r\n'), ptr = M._malloc(bytes.length);
      M.HEAPU8.set(bytes, ptr); reg('/CONFIG.TXT', ptr, bytes.length);
      const t = ++stamp; mtime(t, t); readConfig();
    },
  };
}
const same = (a, b) => a[0] === b[0] && a[1] === b[1];

// 1. Over USB: a whole line sets the point, a line with one number leaves it.
{
  const c = await clock(), def = c.point();
  c.serial('BS2 = 200,500');
  const set = c.point();
  check('a line with both numbers sets the point', !same(set, def), `${def} -> ${set}`);
  c.serial('BS2 = 300');
  check('over USB, a line with no comma changes nothing', same(c.point(), set), `${set} -> ${c.point()}`);
  c.serial('BS2 = 300,');
  check('a comma with nothing after it changes nothing', same(c.point(), set), `${set} -> ${c.point()}`);
  c.serial('BS2 = ,300');
  check('a comma with nothing before it changes nothing', same(c.point(), set), `${set} -> ${c.point()}`);
  c.serial('BS2 = 1111111111111111111111111111111');     // 31 characters: all that a value holds
  check('a value that fills the buffer, with no comma, changes nothing', same(c.point(), set), `${set} -> ${c.point()}`);
  c.serial('BS2 = 131,365');
  check('and the next whole line is read as before', !same(c.point(), set), String(c.point()));
}
// 2. From config.txt: the line before it is longer, so its second number lies past the end of this one.
{
  const whole = await clock(); whole.load(['MODE_ISO8601_STD = enabled', 'BS3 = 131,365']);
  const c = await clock(); c.load(['MODE_ISO8601_STD = enabled', 'BS3 = 131,365', 'BS2 = 200']);
  check('in config.txt, a line with no comma changes nothing', same(c.point(), whole.point()), `${whole.point()} -> ${c.point()}`);
}

let fail = 0;
for (const r of results) { if (!r.pass) fail++; console.log(`${r.pass ? 'PASS' : 'FAIL'}  ${r.n}`); }
console.log(fail ? `\n${fail} FAIL` : `\nALL PASS`);
process.exitCode = fail ? 1 : 0;
