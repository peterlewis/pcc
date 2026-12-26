// Runs ref.elf's image in m0plus.mjs and prints what it prints.
import { readFileSync } from 'node:fs';
import { M0Plus } from '../m0plus.mjs';
const img = readFileSync(process.argv[2]), flash = new Uint8Array(256 * 1024); flash.set(img);
const bus = { flash, flashBase: 0x10000000, ram: new Uint8Array(16384), ramBase: 0x20000000, read(a) { throw new Error('read ' + a.toString(16)); }, write(a) { throw new Error('write ' + a.toString(16)); }, event() {} };
const cpu = new M0Plus(bus); let out = '';
cpu.semihost = (op, arg) => { if (op === 4) { let a = arg; for (;;) { const c = cpu.load(a++, 1); if (!c) break; out += String.fromCharCode(c); } } else if (op === 0x18) cpu.stopped = 'exit ' + arg.toString(16); return 0; };
cpu.reset(); const t0 = performance.now();
try { cpu.run(4e9); } catch (e) { out += `${e.message}\n`; }
process.stdout.write(out); console.error(`${cpu.stopped}; ${(cpu.instructions / 1e6).toFixed(1)} million instructions, ${(cpu.instructions / (performance.now() - t0) / 1e3).toFixed(0)} million a second, ${(cpu.cycles / cpu.instructions).toFixed(2)} cycles each`);
