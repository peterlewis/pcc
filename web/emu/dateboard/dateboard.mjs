// The date board of the Mk IV: an STM32L010C6 with ten digits, two buttons, the switch in the hinge and a serial
// line to the time board. It runs the image that is flashed (qspi/output/fwd.bin or a build of mk4-date).
//
//   const board = new DateBoard(image);
//   board.boot();
//   board.send([0x90, 0x32, 0x30, 0x92]);      // bytes from the time board, back to back
//   board.run(2e-3);                           // seconds
//   board.row();                               // what the pins light: ten cells of { segments, point }
//
// Time is in cycles of the processor, 32 million a second. The serial line is a waveform, because the firmware
// reads its pin as a port while it waits for the latch byte.
import { M0Plus } from './m0plus.mjs';

export const HZ = 32e6;
const NEVER = Infinity;
const FLASH = 0x08000000, RAM = 0x20000000;
const TIM2 = 0x40000000, USART2 = 0x40004400, TIM21 = 0x40010800, RCC = 0x40021000, FLASH_R = 0x40022000;
const IRQ_TIM2 = 15, IRQ_TIM21 = 20;
const SYSTEM_MEMORY = 0x1ff00000;               // the chip's own bootloader starts here

// The time board makes its bits from 80 MHz: 694 clocks each.
const TIME_BOARD_BIT = 694 / 80e6 * HZ;

// The digit that a word on a port lights: the cathode that is low, of bits 0, 1, 11, 12, 15 on A and 11 to 15 on B.
const COLUMN_A = [[0, 0], [1, 1], [11, 2], [12, 3], [15, 4]], COLUMN_B = [[11, 0], [12, 1], [13, 2], [14, 3], [15, 4]];
const CATHODES_A = 0x9803, CATHODES_B = 0xf800;

class Timer {
  constructor(irq) { this.irq = irq; this.reset(); }
  reset() { this.cr1 = 0; this.dier = 0; this.sr = 0; this.psc = 0; this.arr = 0xffff; this.pscNow = 0; this.arrNow = 0xffff; this.base = 0; this.next = NEVER; this.other = {}; }
  period() { return (this.pscNow + 1) * (this.arrNow + 1); }
}

export class DateBoard {
  // `waits`: the wait states of the flash. By default the firmware's own setting counts. 0 gives a chip that is
  // faster than any real one: a fault that shows there too does not come from the model's count.
  constructor(image, { waits = null } = {}) {
    this.flash = new Uint8Array(32768).fill(0xff);
    this.flash.set(image.subarray(0, 32768));
    this.flashBase = FLASH;
    this.ram = new Uint8Array(8192);
    this.ramBase = RAM;
    this.fixedWaits = waits;
    this.cpu = new M0Plus(this, { waits: waits ?? 0 });
    this.cpu.onException = (number, entering) => this.exception(number, entering);
    this.tim2 = new Timer(IRQ_TIM2); this.tim21 = new Timer(IRQ_TIM21);
    this.pins = { button1: false, button2: false, turned: false };
    this.onByte = null;                         // (byte, cycle) => …: a byte that the board sends
    this.stats = {};
    this.boot();
  }

  boot() {
    const cpu = this.cpu;
    this.ram.fill(0);
    this.rcc = new Uint32Array(32); this.rcc[0] = 0x300; this.acr = 0; this.store = new Map();
    this.gpio = [0, 1, 2].map(() => ({ moder: 0xffffffff, odr: 0, other: {} }));
    this.tim2.reset(); this.tim21.reset();
    this.usart = { cr1: 0, cr2: 0, cr3: 0, brr: 0, isr: 0xc0, rdr: 0, shift: null, holding: null, other: {} };
    this.frames = []; this.lineFree = 0; this.level = 1; this.edges = []; this.receiving = null;
    this.light = new Float64Array(80); this.lightFrom = 0; this.odrAt = [0, 0]; this.shown = [];
    for (let i = 0; i < 10; i++) this.shown.push({ word: 0, at: -NEVER });
    this.bootloader = false;
    this.stats = { received: 0, lost: 0, scans: 0, missed: 0, scanCycles: 0, scanWorst: 0, enteredAt: 0 };
    this.sent = [];
    cpu.cycles = 0; cpu.instructions = 0; cpu.waits = this.fixedWaits ?? 0;
    cpu.reset();
    this.schedule();
  }

  get now() { return this.cpu.cycles; }
  get seconds() { return this.cpu.cycles / HZ; }

  // ── what is outside the board ──────────────────────────────────────────────────────────────────────────────
  // Bytes on the line from the time board: 8 data bits, even parity, one stop bit. They follow what is on the
  // line already. Returns the cycle at which the last one ends.
  send(bytes, { at = this.now, bit = TIME_BOARD_BIT } = {}) {
    let start = Math.max(at, this.lineFree);
    for (const byte of typeof bytes === 'number' ? [bytes] : bytes) {
      let parity = 0; const levels = [0];
      for (let i = 0; i < 8; i++) { const b = (byte >> i) & 1; parity ^= b; levels.push(b); }
      levels.push(parity, 1);
      this.frames.push({ start, bit, levels });
      let was = 1;
      for (let i = 0; i < 11; i++) if (levels[i] !== was) { was = levels[i]; this.edges.push([start + i * bit, was]); }
      start += 11 * bit;
    }
    this.lineFree = start;
    this.schedule();
    return start;
  }
  // The sender gives up: what has not begun does not come, but for the byte that waits behind the one on the line.
  cut(at) {
    const kept = this.frames.filter(f => f.start <= at), behind = this.frames.find(f => f.start > at);
    if (behind && behind.start < at + 11 * behind.bit) kept.push(behind);
    if (kept.length === this.frames.length) return;
    this.frames = kept; this.lineFree = kept.length ? kept.at(-1).start + 11 * kept.at(-1).bit : at;
    this.edges = this.edges.filter(([t]) => t < this.lineFree - 1);
    this.schedule();
  }
  // The line's level at a time, from the frames.
  levelAt(t) {
    for (const f of this.frames) if (t >= f.start && t < f.start + 11 * f.bit) return f.levels[Math.floor((t - f.start) / f.bit)];
    return 1;
  }
  press(which, down) { this.pins['button' + which] = down; }
  turn(turned) { this.pins.turned = turned; }

  run(seconds) { this.runTo(this.cpu.cycles + seconds * HZ); }
  runTo(cycle) { this.cpu.run(cycle); }

  // ── what the pins light ────────────────────────────────────────────────────────────────────────────────────
  // Ten cells from left to right for somebody who looks at the board. Bit 0 to 6 are the segments a to g, seen
  // upright. A digit that was not lit `within` so many seconds is dark. By default a millisecond: at the rate of the
  // default file the balance leaves digits out for shorter. At any rate and balance 5 ms are enough.
  row(within = 1e-3) {
    const cells = [], now = this.cpu.cycles;
    for (let i = 0; i < 10; i++) {
      const s = this.shown[i], word = now - s.at < HZ * within ? s.word : 0;
      let segments = (word >> 4) & 0x7f; const point = !!(word & (i < 5 ? 1 : 0x4000));
      if (this.pins.turned) segments = turnCell(segments);
      cells.push({ segments, point });
    }
    // Digits 0 to 4 are on port B and 5 to 9 on port A. Seen from the other side the order is reversed.
    return this.pins.turned ? cells.reverse() : cells;
  }
  // The share of the time for which each segment was lit since measure(): 10 digits of 8 numbers, a to g and the point.
  measure() { this.light.fill(0); this.lightFrom = this.cpu.cycles; this.odrAt = [this.cpu.cycles, this.cpu.cycles]; }
  measured() {
    this.account(0, this.cpu.cycles); this.account(1, this.cpu.cycles);
    const all = this.cpu.cycles - this.lightFrom, out = [];
    for (let i = 0; i < 10; i++) out.push(Array.from(this.light.subarray(i * 8, i * 8 + 8), v => v / all));
    return out;
  }
  account(port, now) {
    const word = this.gpio[port].odr, dt = now - this.odrAt[port]; this.odrAt[port] = now;
    if (dt <= 0) return;
    for (const [bit, column] of port ? COLUMN_B : COLUMN_A) if (!((word >> bit) & 1)) {
      const at = (port ? column : column + 5) * 8;
      for (let k = 0; k < 7; k++) if ((word >> (4 + k)) & 1) this.light[at + k] += dt;
      if ((word >> (port ? 0 : 14)) & 1) this.light[at + 7] += dt;
    }
  }
  portWritten(port, word) {
    this.account(port, this.cpu.cycles);
    this.gpio[port].odr = word;
    const low = ~word & (port ? CATHODES_B : CATHODES_A);
    if (low & (low - 1)) return;                // no digit, or all of them before the first text
    for (const [bit, column] of port ? COLUMN_B : COLUMN_A) if ((low >> bit) & 1) {
      if (!(word & (port ? 0x07f1 : 0x47f0))) return;
      const s = this.shown[port ? column : column + 5]; s.word = word; s.at = this.cpu.cycles;
      return;
    }
  }

  // ── the bus ────────────────────────────────────────────────────────────────────────────────────────────────
  read(a, size) {
    const word = a & ~3, v = this.read32(word);
    return size === 4 ? v : size === 2 ? (v >>> ((a & 2) * 8)) & 0xffff : (v >>> ((a & 3) * 8)) & 0xff;
  }
  read32(a) {
    if (a >= 0x50000000 && a < 0x50000c00) {
      const port = (a - 0x50000000) >> 10, g = this.gpio[port], o = a & 0x3ff;
      if (o === 0) return g.moder;
      if (o === 0x10) return this.idr(port);
      if (o === 0x14) return g.odr;
      return g.other[o] ?? 0;
    }
    if (a >= TIM2 && a < TIM2 + 0x400) return this.timerRead(this.tim2, a - TIM2);
    if (a >= TIM21 && a < TIM21 + 0x400) return this.timerRead(this.tim21, a - TIM21);
    if (a >= USART2 && a < USART2 + 0x400) return this.usartRead(a - USART2);
    if (a >= RCC && a < RCC + 0x80) return this.rccRead((a - RCC) >> 2);
    if (a === FLASH_R) return this.acr;
    if (a >= SYSTEM_MEMORY && a < SYSTEM_MEMORY + 0x2000) return a === SYSTEM_MEMORY ? RAM + 0x1000 : (SYSTEM_MEMORY + 0x100) | 1;
    if (a >= 0xe0000000) return this.systemRead(a);
    return this.store.get(a) ?? 0;
  }
  write(a, size, v) {
    if (size !== 4) { const at = a & ~3, shift = (a & 3) * 8, mask = (size === 2 ? 0xffff : 0xff) << shift; v = ((this.read32(at) & ~mask) | (v << shift)) >>> 0; a = at; }
    if (a >= 0x50000000 && a < 0x50000c00) {
      const port = (a - 0x50000000) >> 10, g = this.gpio[port], o = a & 0x3ff;
      if (o === 0) g.moder = v;
      else if (o === 0x14) this.portWritten(port, v & 0xffff);
      else if (o === 0x18) this.portWritten(port, ((g.odr & ~(v >>> 16)) | (v & 0xffff)) & 0xffff);
      else if (o === 0x28) this.portWritten(port, g.odr & ~v & 0xffff);
      else g.other[o] = v;
      return;
    }
    if (a >= TIM2 && a < TIM2 + 0x400) this.timerWrite(this.tim2, a - TIM2, v);
    else if (a >= TIM21 && a < TIM21 + 0x400) this.timerWrite(this.tim21, a - TIM21, v);
    else if (a >= USART2 && a < USART2 + 0x400) this.usartWrite(a - USART2, v);
    else if (a >= RCC && a < RCC + 0x80) this.rcc[(a - RCC) >> 2] = v;
    else if (a === FLASH_R) { this.acr = v; if (this.fixedWaits === null) this.cpu.waits = v & 1; }
    else if (a >= 0xe0000000) this.systemWrite(a, v);
    else this.store.set(a, v);
  }
  // The jump into the chip's own bootloader ends the firmware.
  execute(pc) {
    if (pc >= SYSTEM_MEMORY && pc < SYSTEM_MEMORY + 0x2000) { this.bootloader = true; this.cpu.stopped = 'the bootloader runs'; return true; }
    return false;
  }

  idr(port) {
    const g = this.gpio[port];
    if (port === 0) return (g.odr & ~8) | (this.level << 3);
    if (port === 1) return (g.odr & ~8) | (this.pins.button1 ? 0 : 8);
    return (this.pins.turned ? 1 : 0) | (this.pins.button2 ? 0 : 0x2000);
  }

  rccRead(i) {
    const v = this.rcc[i];
    // Each oscillator is ready as soon as it is on, and the clock switch follows at once.
    if (i === 0) return (v & ~0x02020204) | ((v & 1) << 2) | ((v & 0x100) << 1) | ((v & 0x10000) << 1) | ((v & 0x1000000) << 1);
    if (i === 3) return (v & ~0xc) | ((v & 3) << 2);
    return v;
  }

  // ── timers ─────────────────────────────────────────────────────────────────────────────────────────────────
  timerRead(t, o) {
    switch (o) {
      case 0: return t.cr1; case 0x0c: return t.dier; case 0x10: return t.sr;
      case 0x24: return (t.cr1 & 1) ? Math.floor((this.cpu.cycles - t.base) / (t.pscNow + 1)) & 0xffff : 0;
      case 0x28: return t.psc; case 0x2c: return t.arr;
      default: return t.other[o] ?? 0;
    }
  }
  timerWrite(t, o, v) {
    const now = this.cpu.cycles;
    switch (o) {
      case 0: { const starts = (v & 1) && !(t.cr1 & 1), stops = !(v & 1); t.cr1 = v; if (starts) { t.base = now; t.next = now + t.period(); } if (stops) t.next = NEVER; break; }
      case 0x0c: t.dier = v; if ((v & 1) && (t.sr & 1)) this.raise(t); break;
      case 0x10: t.sr &= v; break;                                       // a 0 clears the flag
      case 0x14: if (v & 1) { t.pscNow = t.psc; t.arrNow = t.arr; t.base = now; if (t.cr1 & 1) t.next = now + t.period(); if (!(t.cr1 & 6)) { t.sr |= 1; this.raise(t); } } break;
      case 0x28: t.psc = v & 0xffff; break;
      case 0x2c:
        t.arr = v & 0xffff;
        if (!(t.cr1 & 0x80)) {                                           // no preload: it counts at once
          t.arrNow = t.arr;
          if (t.cr1 & 1) { const count = Math.floor((now - t.base) / (t.pscNow + 1)); t.next = t.base + (t.pscNow + 1) * ((count > t.arrNow ? 0x10000 : 0) + t.arrNow + 1); }
        }
        break;
      default: t.other[o] = v;
    }
    this.schedule();
  }
  raise(t) { if (t.dier & 1) this.cpu.pending |= 1 << t.irq; }
  update(t) {
    if (t === this.tim2) { this.stats.scans++; if (t.sr & 1) this.stats.missed++; }
    t.base = t.next; t.pscNow = t.psc; t.arrNow = t.arr;
    t.next += t.period();
    if (!(t.sr & 1)) { t.sr |= 1; this.raise(t); }
  }
  // The timers hold their line up until the flag is cleared, so an interrupt that did not clear it comes again.
  exception(number, entering) {
    if (number === 16 + IRQ_TIM2) {
      if (entering) this.stats.enteredAt = this.cpu.cycles;
      else { const took = this.cpu.cycles - this.stats.enteredAt; this.stats.scanCycles += took; if (took > this.stats.scanWorst) this.stats.scanWorst = took; }
    }
    if (!entering) for (const t of [this.tim2, this.tim21]) if ((t.sr & 1) && (t.dier & 1)) this.cpu.pending |= 1 << t.irq;
  }

  // ── the serial port ────────────────────────────────────────────────────────────────────────────────────────
  usartRead(o) {
    const u = this.usart;
    switch (o) {
      case 0: return u.cr1; case 4: return u.cr2; case 8: return u.cr3; case 0x0c: return u.brr;
      case 0x1c: return u.isr | (this.receiving ? 0x10000 : 0);         // busy: a byte is on its way in
      case 0x24: u.isr &= ~0x20; return u.rdr;
      default: return u.other[o] ?? 0;
    }
  }
  usartWrite(o, v) {
    const u = this.usart;
    switch (o) {
      case 0: { const was = this.hears(); u.cr1 = v; if (was && !this.hears()) this.receiving = null; break; }
      case 4: u.cr2 = v; break; case 8: u.cr3 = v; break; case 0x0c: u.brr = v; break;
      case 0x20: u.isr &= ~(v & 0x5f); break;
      case 0x28:
        if (!(u.cr1 & 1) || !(u.cr1 & 8)) break;
        if (u.shift === null) this.transmit(v & 0xff); else { u.holding = v & 0xff; u.isr &= ~0x80; }
        u.isr &= ~0x40; break;
      default: u.other[o] = v;
    }
    this.schedule();
  }
  hears() { return (this.usart.cr1 & 5) === 5; }
  transmit(byte) { this.usart.shift = { byte, end: this.cpu.cycles + 11 * this.usart.brr }; this.usart.isr |= 0x80; }
  transmitted() {
    const u = this.usart, done = u.shift; u.shift = null;
    this.sent.push({ byte: done.byte, at: done.end });
    if (this.onByte) this.onByte(done.byte, done.end);
    if (u.holding !== null) { const next = u.holding; u.holding = null; this.transmit(next); } else u.isr |= 0x40;
  }
  // The receiver starts at a falling edge and takes each bit in its middle, by its own clock.
  received() {
    const { start } = this.receiving, u = this.usart, bit = u.brr; this.receiving = null;
    let byte = 0, parity = 0;
    for (let i = 0; i < 8; i++) { const b = this.levelAt(start + (1.5 + i) * bit); byte |= b << i; parity ^= b; }
    const p = this.levelAt(start + 9.5 * bit), stop = this.levelAt(start + 10.5 * bit);
    if (p !== parity) u.isr |= 1;
    if (!stop) u.isr |= 2;
    this.stats.received++;
    if (u.isr & 0x20) {                                                  // the last byte was not read
      this.stats.lost++;
      if (!(u.cr3 & 0x1000)) { u.isr |= 8; return; }                     // an overrun keeps the old byte
    }
    u.rdr = byte | (p << 8); u.isr |= 0x20;
  }

  // ── events ─────────────────────────────────────────────────────────────────────────────────────────────────
  schedule() {
    let next = Math.min(this.tim2.next, this.tim21.next);
    if (this.edges.length) next = Math.min(next, this.edges[0][0]);
    if (this.receiving) next = Math.min(next, this.receiving.end);
    if (this.usart.shift) next = Math.min(next, this.usart.shift.end);
    this.cpu.nextEvent = next;
  }
  event(now) {
    while (this.receiving && now >= this.receiving.end || this.edges.length && now >= this.edges[0][0]) {
      if (this.receiving && (!this.edges.length || this.receiving.end <= this.edges[0][0])) { if (now < this.receiving.end) break; this.received(); continue; }
      const [at, level] = this.edges.shift(); this.level = level;
      if (!level && !this.receiving && this.hears()) this.receiving = { start: at, end: at + 10.5 * this.usart.brr };
      while (this.frames.length && this.frames[0].start + 12 * this.frames[0].bit < at) this.frames.shift();
    }
    while (now >= this.tim2.next) this.update(this.tim2);
    while (now >= this.tim21.next) this.update(this.tim21);
    if (this.usart.shift && now >= this.usart.shift.end) this.transmitted();
    this.schedule();
  }

  // ── the interrupt controller and the system registers ──────────────────────────────────────────────────────
  systemRead(a) {
    const cpu = this.cpu;
    if (a === 0xe000e100 || a === 0xe000e180) return cpu.enabled >>> 0;
    if (a === 0xe000e200 || a === 0xe000e280) return cpu.pending >>> 0;
    if (a >= 0xe000e400 && a < 0xe000e420) { let v = 0; for (let i = 0; i < 4; i++) v |= cpu.priority[a - 0xe000e400 + i] << (6 + 8 * i); return v >>> 0; }
    if (a === 0xe000ed00) return 0x410cc601;
    if (a === 0xe000ed08) return cpu.vtor;
    return this.store.get(a) ?? 0;
  }
  systemWrite(a, v) {
    const cpu = this.cpu;
    if (a === 0xe000e100) cpu.enabled |= v;
    else if (a === 0xe000e180) cpu.enabled &= ~v;
    else if (a === 0xe000e200) cpu.pending |= v;
    else if (a === 0xe000e280) cpu.pending &= ~v;
    else if (a >= 0xe000e400 && a < 0xe000e420) for (let i = 0; i < 4; i++) cpu.priority[a - 0xe000e400 + i] = (v >>> (6 + 8 * i)) & 3;
    else if (a === 0xe000ed08) cpu.vtor = v & ~0x7f;
    else this.store.set(a, v);
  }
}

// A cell that hangs upside down: a and d, b and e, c and f change places.
export const turnCell = s => (s & 0x40) | ((s & 7) << 3) | ((s >> 3) & 7);
