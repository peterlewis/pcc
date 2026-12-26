// A Cortex-M0+ (ARMv6-M): the processor of the date board, an STM32L010. It runs the board's own image, the bytes
// that are flashed. It has all the instructions of the architecture, exceptions, and a count of the cycles.
//
// The cycles are those of ARM's table for the M0+ (DDI 0484, 3.3) with the one-cycle multiplier. `waits` is the
// number of wait states of the flash. With 0 the count is a lower bound: no real chip is faster. With 1 (the
// board runs at 32 MHz with one) a branch and a load from the flash wait for the flash too. The chip's buffer
// hides the wait in straight code.
//
// The bus is an object: { flash: Uint8Array, flashBase, ram: Uint8Array, ramBase, read(addr, size), write(addr,
// size, value) }. The core reads and writes the two memories itself and asks the bus for the rest.

const NEVER = Infinity;
const EXC_RETURN = 0xfffffff1 >>> 0;

export class Fault extends Error {
  constructor(what, pc, cpu) { super(`${what} at 0x${(pc >>> 0).toString(16)}`); this.pc = pc >>> 0; this.cpu = cpu; }
}

export class M0Plus {
  constructor(bus, { waits = 0 } = {}) {
    this.bus = bus;
    this.waits = waits;
    this.r = new Uint32Array(16);           // r13 is the stack pointer in use, r15 the address of the next instruction
    this.n = 0; this.z = 0; this.c = 0; this.v = 0;
    this.primask = 0;
    this.ipsr = 0;                          // the number of the exception that runs, 0 in the main program
    this.cycles = 0;
    this.instructions = 0;
    this.pending = 0;                       // one bit for each interrupt line, 0 to 31
    this.enabled = 0;
    this.priority = new Uint8Array(32);     // 0 to 3
    this.active = [];                       // the exceptions that were interrupted, with their priorities
    this.vtor = 0;
    this.sleeping = false;
    this.stopped = null;                    // why the core stopped, if it did
    this.semihost = null;                   // (r0, r1) => value for r0, for test programs
    this.onException = null;                // (number, entering) is called at each entry and each return
    this.idle = { pc: 0, cycles: 0, regs: new Uint32Array(16), flags: 0, writes: -1 };
    this.writes = 0;
    this.nextEvent = NEVER;                 // the cycle at which the bus wants to be called
    this.until = 0;                         // the cycle at which run() stops
    this.fl16 = new Uint16Array(bus.flash.buffer, bus.flash.byteOffset, bus.flash.length >> 1);
    this.fl32 = new Uint32Array(bus.flash.buffer, bus.flash.byteOffset, bus.flash.length >> 2);
    this.ram = new DataView(bus.ram.buffer, bus.ram.byteOffset, bus.ram.length);
  }

  reset() {
    this.r.fill(0);
    this.n = this.z = this.c = this.v = 0;
    this.primask = 0; this.ipsr = 0; this.active.length = 0;
    this.pending = 0; this.enabled = 0; this.priority.fill(0);
    this.sleeping = false; this.stopped = null; this.vtor = 0;
    this.idle.pc = 0;
    this.r[13] = this.load(0, 4) & ~3;
    this.r[14] = 0xffffffff;
    this.r[15] = this.load(4, 4) & ~1;
  }

  // ── memory ─────────────────────────────────────────────────────────────────────────────────────────────────
  load(a, size) {
    a >>>= 0;
    if (a & (size - 1)) throw new Fault(`a load of ${size} bytes from 0x${a.toString(16)}, which is not aligned,`, this.r[15], this);
    const bus = this.bus;
    let o = (a - bus.ramBase) >>> 0;
    if (o < bus.ram.length) return size === 4 ? this.ram.getUint32(o, true) : size === 2 ? this.ram.getUint16(o, true) : bus.ram[o];
    o = (a - bus.flashBase) >>> 0;
    if (o >= bus.flash.length) o = a;                       // the flash is at 0 too
    if (o < bus.flash.length) { this.cycles += this.waits; return size === 4 ? this.fl32[o >> 2] : size === 2 ? this.fl16[o >> 1] : bus.flash[o]; }
    return bus.read(a, size) >>> 0;
  }
  store(a, size, v) {
    a >>>= 0; this.writes++;
    if (a & (size - 1)) throw new Fault(`a store of ${size} bytes to 0x${a.toString(16)}, which is not aligned,`, this.r[15], this);
    const bus = this.bus, o = (a - bus.ramBase) >>> 0;
    if (o < bus.ram.length) { if (size === 4) this.ram.setUint32(o, v, true); else if (size === 2) this.ram.setUint16(o, v, true); else bus.ram[o] = v; return; }
    bus.write(a, size, size === 4 ? v >>> 0 : size === 2 ? v & 0xffff : v & 0xff);
  }
  // Two cycles for a data access, one for the ports, which hang on the core's own bus.
  cost(a) { return (a >>> 28) === 5 ? 1 : 2; }
  fetch(pc) {
    const bus = this.bus;
    let o = (pc - bus.flashBase) >>> 0;
    if (o >= bus.flash.length) o = pc >>> 0;
    if (o < bus.flash.length) return this.fl16[o >> 1];
    o = (pc - bus.ramBase) >>> 0;
    if (o < bus.ram.length) return this.ram.getUint16(o, true);
    if (bus.execute && bus.execute(pc >>> 0)) return -1;
    throw new Fault('no code', pc, this);
  }

  // ── flags ──────────────────────────────────────────────────────────────────────────────────────────────────
  nz(v) { this.n = v >>> 31; this.z = v === 0 ? 1 : 0; return v; }
  add(a, b, carry) {
    a >>>= 0; b >>>= 0;
    const sum = a + b + carry, r = sum >>> 0;
    this.c = sum > 0xffffffff ? 1 : 0;
    this.v = ((~(a ^ b) & (a ^ r)) >>> 31);
    return this.nz(r);
  }
  sub(a, b) { return this.add(a, ~b >>> 0, 1); }
  xpsr() { return ((this.n << 31) | (this.z << 30) | (this.c << 29) | (this.v << 28) | (1 << 24) | this.ipsr) >>> 0; }

  // ── exceptions ─────────────────────────────────────────────────────────────────────────────────────────────
  running() { return this.active.length ? this.active[this.active.length - 1].priority : 4; }
  // The interrupt that would be taken now: the lowest priority number, and of equals the lowest line.
  candidate() {
    let ready = this.pending & this.enabled;
    if (!ready || this.primask) return -1;
    let best = -1, level = this.running();
    for (let line = 0; ready; line++, ready >>>= 1) if ((ready & 1) && this.priority[line] < level) { best = line; level = this.priority[line]; }
    return best;
  }
  enter(line, chained) {
    const r = this.r, number = 16 + line;
    if (!chained) {
      const align = (r[13] & 4) ? 1 : 0, sp = (r[13] - 0x20 - (align ? 4 : 0)) >>> 0;
      const frame = [r[0], r[1], r[2], r[3], r[12], r[14], r[15], (this.xpsr() | (align << 9)) >>> 0];
      for (let i = 0; i < 8; i++) this.store(sp + 4 * i, 4, frame[i]);
      r[13] = sp;
      r[14] = this.active.length ? EXC_RETURN : 0xfffffff9;
      this.cycles += 15 + this.waits;
    } else this.cycles += 6 + this.waits;
    this.pending &= ~(1 << line);
    this.active.push({ line, priority: this.priority[line], ipsr: this.ipsr, link: r[14] });
    this.ipsr = number;
    r[15] = this.load(this.vtor + 4 * number, 4) & ~1;
    this.sleeping = false;
    if (this.onException) this.onException(number, true);
  }
  leave(link) {
    const r = this.r, was = this.active.pop();
    if (!was) throw new Fault('a return from an exception that does not run', r[15], this);
    if (this.onException) this.onException(this.ipsr, false);
    this.ipsr = was.ipsr;
    // Another interrupt that waits goes first, on the same frame.
    const next = this.candidate();
    if (next >= 0) { r[14] = link; this.enter(next, true); return; }
    const sp = r[13];
    for (let i = 0; i < 4; i++) r[i] = this.load(sp + 4 * i, 4);
    r[12] = this.load(sp + 16, 4); r[14] = this.load(sp + 20, 4); r[15] = this.load(sp + 24, 4) & ~1;
    const psr = this.load(sp + 28, 4);
    this.n = psr >>> 31; this.z = (psr >>> 30) & 1; this.c = (psr >>> 29) & 1; this.v = (psr >>> 28) & 1;
    r[13] = (sp + 0x20 + ((psr >>> 9) & 1) * 4) >>> 0;
    this.cycles += 10 + this.waits;
  }

  branch(to) { this.r[15] = to & ~1; this.cycles += this.waits + ((to & 2) ? this.waits : 0); }
  branchExchange(to) {
    if (to >= 0xfffffff0 && this.active.length) { this.leave(to >>> 0); return; }
    if (!(to & 1)) throw new Fault(`a branch to 0x${(to >>> 0).toString(16)}, which is not Thumb code,`, this.r[15], this);
    this.branch(to);
  }

  condition(k) {
    switch (k) {
      case 0: return this.z === 1; case 1: return this.z === 0;
      case 2: return this.c === 1; case 3: return this.c === 0;
      case 4: return this.n === 1; case 5: return this.n === 0;
      case 6: return this.v === 1; case 7: return this.v === 0;
      case 8: return this.c === 1 && this.z === 0; case 9: return this.c === 0 || this.z === 1;
      case 10: return this.n === this.v; case 11: return this.n !== this.v;
      case 12: return this.z === 0 && this.n === this.v; default: return this.z === 1 || this.n !== this.v;
    }
  }

  // A loop that waits for a bit reads the same register again and again. If one round of it changed nothing and
  // stored nothing, all rounds until the next event of the bus are the same: they are counted and left out.
  spin(at) {
    const idle = this.idle, r = this.r, flags = (this.n << 3) | (this.z << 2) | (this.c << 1) | this.v;
    if (idle.pc === at && idle.writes === this.writes && idle.flags === flags) {
      let same = true;
      for (let i = 0; i < 15; i++) if (idle.regs[i] !== r[i]) { same = false; break; }
      if (same) {
        const round = this.cycles - idle.cycles, rounds = Math.floor((Math.min(this.nextEvent, this.until) - this.cycles) / round);
        if (rounds > 0) this.cycles += rounds * round;
      }
    }
    idle.pc = at; idle.cycles = this.cycles; idle.writes = this.writes; idle.flags = flags; idle.regs.set(r);
  }

  // Runs until the count of the cycles reaches `until`, or until the core stops.
  run(until) {
    const bus = this.bus; this.until = until;
    while (this.cycles < until && !this.stopped) {
      if (this.cycles >= this.nextEvent) { bus.event(this.cycles); this.idle.pc = -1; }      // what the loop reads may differ now
      if (this.pending & this.enabled) { const line = this.candidate(); if (line >= 0) this.enter(line, false); }
      if (this.sleeping) { this.cycles = Math.min(until, Math.max(this.cycles + 1, this.nextEvent)); continue; }
      this.step();
    }
  }

  step() {
    const r = this.r, pc = r[15], op = this.fetch(pc);
    if (op < 0) return;
    this.instructions++;
    r[15] = pc + 2;
    let a, b, v, d, m, i;
    switch (op >>> 11) {
      case 0: {                                                                    // LSLS Rd, Rm, #imm
        v = r[(op >> 3) & 7]; i = (op >> 6) & 31;
        if (i) { this.c = (v >>> (32 - i)) & 1; v = (v << i) >>> 0; }
        r[op & 7] = this.nz(v); this.cycles += 1; return;
      }
      case 1: {                                                                    // LSRS
        v = r[(op >> 3) & 7]; i = (op >> 6) & 31;
        if (i) { this.c = (v >>> (i - 1)) & 1; v >>>= i; } else { this.c = v >>> 31; v = 0; }
        r[op & 7] = this.nz(v); this.cycles += 1; return;
      }
      case 2: {                                                                    // ASRS
        v = r[(op >> 3) & 7]; i = (op >> 6) & 31;
        if (i) { this.c = (v >>> (i - 1)) & 1; v = (v >> i) >>> 0; } else { this.c = v >>> 31; v = (v >> 31) >>> 0; }
        r[op & 7] = this.nz(v); this.cycles += 1; return;
      }
      case 3: {                                                                    // ADDS and SUBS, three operands
        a = r[(op >> 3) & 7]; b = (op & 0x400) ? (op >> 6) & 7 : r[(op >> 6) & 7];
        r[op & 7] = (op & 0x200) ? this.sub(a, b) : this.add(a, b, 0); this.cycles += 1; return;
      }
      case 4: r[(op >> 8) & 7] = this.nz(op & 0xff); this.cycles += 1; return;     // MOVS
      case 5: this.sub(r[(op >> 8) & 7], op & 0xff); this.cycles += 1; return;     // CMP
      case 6: d = (op >> 8) & 7; r[d] = this.add(r[d], op & 0xff, 0); this.cycles += 1; return;
      case 7: d = (op >> 8) & 7; r[d] = this.sub(r[d], op & 0xff); this.cycles += 1; return;
      case 8: {
        if (!(op & 0x400)) { this.data(op); return; }
        m = (op >> 3) & 15; d = (op & 7) | ((op >> 4) & 8);
        b = m === 15 ? pc + 4 : r[m];
        switch ((op >> 8) & 3) {
          case 0:                                                                  // ADD, high registers
            v = ((d === 15 ? pc + 4 : r[d]) + b) >>> 0;
            if (d === 15) { this.cycles += 2; this.branch(v); } else { r[d] = d === 13 ? v & ~3 : v; this.cycles += 1; }
            return;
          case 1: this.sub(d === 15 ? pc + 4 : r[d], b); this.cycles += 1; return; // CMP
          case 2:                                                                  // MOV
            if (d === 15) { this.cycles += 2; this.branch(b); } else { r[d] = d === 13 ? b & ~3 : b; this.cycles += 1; }
            return;
          default:                                                                 // BX, BLX
            this.cycles += 2;
            if (op & 0x80) r[14] = (pc + 2) | 1;
            this.branchExchange(b >>> 0);
            return;
        }
      }
      case 9: a = ((pc + 4) & ~3) + (op & 0xff) * 4; r[(op >> 8) & 7] = this.load(a, 4); this.cycles += 2; return;
      case 10: case 11: {                                                          // loads and stores, register offset
        a = (r[(op >> 3) & 7] + r[(op >> 6) & 7]) >>> 0; d = op & 7;
        switch ((op >> 9) & 7) {
          case 0: this.store(a, 4, r[d]); break; case 1: this.store(a, 2, r[d]); break; case 2: this.store(a, 1, r[d]); break;
          case 3: r[d] = (this.load(a, 1) << 24) >> 24; break; case 4: r[d] = this.load(a, 4); break;
          case 5: r[d] = this.load(a, 2); break; case 6: r[d] = this.load(a, 1); break; default: r[d] = (this.load(a, 2) << 16) >> 16;
        }
        this.cycles += this.cost(a); return;
      }
      case 12: a = r[(op >> 3) & 7] + ((op >> 6) & 31) * 4; this.store(a, 4, r[op & 7]); this.cycles += this.cost(a); return;
      case 13: a = r[(op >> 3) & 7] + ((op >> 6) & 31) * 4; r[op & 7] = this.load(a, 4); this.cycles += this.cost(a); return;
      case 14: a = r[(op >> 3) & 7] + ((op >> 6) & 31); this.store(a, 1, r[op & 7]); this.cycles += this.cost(a); return;
      case 15: a = r[(op >> 3) & 7] + ((op >> 6) & 31); r[op & 7] = this.load(a, 1); this.cycles += this.cost(a); return;
      case 16: a = r[(op >> 3) & 7] + ((op >> 6) & 31) * 2; this.store(a, 2, r[op & 7]); this.cycles += this.cost(a); return;
      case 17: a = r[(op >> 3) & 7] + ((op >> 6) & 31) * 2; r[op & 7] = this.load(a, 2); this.cycles += this.cost(a); return;
      case 18: this.store(r[13] + (op & 0xff) * 4, 4, r[(op >> 8) & 7]); this.cycles += 2; return;
      case 19: r[(op >> 8) & 7] = this.load(r[13] + (op & 0xff) * 4, 4); this.cycles += 2; return;
      case 20: r[(op >> 8) & 7] = ((pc + 4) & ~3) + (op & 0xff) * 4; this.cycles += 1; return;      // ADR
      case 21: r[(op >> 8) & 7] = r[13] + (op & 0xff) * 4; this.cycles += 1; return;
      case 22: case 23: this.misc(op, pc); return;
      case 24: {                                                                   // STMIA
        d = (op >> 8) & 7; a = r[d]; this.cycles += 1;
        for (i = 0; i < 8; i++) if (op & (1 << i)) { this.store(a, 4, r[i]); a = (a + 4) >>> 0; this.cycles += 1; }
        r[d] = a; return;
      }
      case 25: {                                                                   // LDMIA
        d = (op >> 8) & 7; a = r[d]; this.cycles += 1;
        for (i = 0; i < 8; i++) if (op & (1 << i)) { v = this.load(a, 4); r[i] = v; a = (a + 4) >>> 0; this.cycles += 1; }
        if (!(op & (1 << d))) r[d] = a;
        return;
      }
      case 26: case 27: {                                                          // B<cond>, UDF, SVC
        const k = (op >> 8) & 15;
        if (k >= 14) throw new Fault(k === 15 ? 'SVC' : 'an instruction that is not defined', pc, this);
        if (!this.condition(k)) { this.cycles += 1; return; }
        const to = pc + 4 + (((op & 0xff) << 24) >> 23);
        this.cycles += 2; this.branch(to);
        if (to <= pc) this.spin(pc);
        return;
      }
      case 28: {                                                                   // B
        const to = pc + 4 + (((op & 0x7ff) << 21) >> 20);
        this.cycles += 2; this.branch(to);
        if (to <= pc) this.spin(pc);
        return;
      }
      case 30: this.wide(op, pc); return;
      default: throw new Fault(`the instruction 0x${op.toString(16)}`, pc, this);
    }
  }

  data(op) {
    const r = this.r, d = op & 7, m = (op >> 3) & 7, b = r[m], a = r[d];
    let i, v;
    this.cycles += 1;
    switch ((op >> 6) & 15) {
      case 0: r[d] = this.nz((a & b) >>> 0); return;
      case 1: r[d] = this.nz((a ^ b) >>> 0); return;
      case 2: i = b & 0xff; v = a;
        if (i) { this.c = i > 32 ? 0 : i === 32 ? v & 1 : (v >>> (32 - i)) & 1; v = i > 31 ? 0 : (v << i) >>> 0; }
        r[d] = this.nz(v); return;
      case 3: i = b & 0xff; v = a;
        if (i) { this.c = i > 32 ? 0 : i === 32 ? v >>> 31 : (v >>> (i - 1)) & 1; v = i > 31 ? 0 : v >>> i; }
        r[d] = this.nz(v); return;
      case 4: i = b & 0xff; v = a;
        if (i) { if (i > 31) { this.c = v >>> 31; v = (v >> 31) >>> 0; } else { this.c = (v >>> (i - 1)) & 1; v = (v >> i) >>> 0; } }
        r[d] = this.nz(v); return;
      case 5: r[d] = this.add(a, b, this.c); return;
      case 6: r[d] = this.add(a, ~b >>> 0, this.c); return;
      case 7: i = b & 0xff; v = a;
        if (i) { i &= 31; if (i) v = ((v >>> i) | (v << (32 - i))) >>> 0; this.c = v >>> 31; }
        r[d] = this.nz(v); return;
      case 8: this.nz((a & b) >>> 0); return;
      case 9: r[d] = this.sub(0, b); return;
      case 10: this.sub(a, b); return;
      case 11: this.add(a, b, 0); return;
      case 12: r[d] = this.nz((a | b) >>> 0); return;
      case 13: r[d] = this.nz(Math.imul(a, b) >>> 0); return;
      case 14: r[d] = this.nz((a & ~b) >>> 0); return;
      default: r[d] = this.nz(~b >>> 0);
    }
  }

  misc(op, pc) {
    const r = this.r;
    let a, i, v;
    switch ((op >> 8) & 15) {
      case 0: i = (op & 0x7f) * 4; r[13] = (op & 0x80) ? r[13] - i : r[13] + i; this.cycles += 1; return;
      case 2: v = r[(op >> 3) & 7];
        i = (op >> 6) & 3; r[op & 7] = i === 0 ? (v << 16) >> 16 : i === 1 ? (v << 24) >> 24 : i === 2 ? v & 0xffff : v & 0xff;
        this.cycles += 1; return;
      case 4: case 5: {                                                            // PUSH
        let n = 0; for (i = 0; i < 9; i++) if (op & (1 << i)) n++;
        a = (r[13] - 4 * n) >>> 0; r[13] = a;
        for (i = 0; i < 8; i++) if (op & (1 << i)) { this.store(a, 4, r[i]); a += 4; }
        if (op & 0x100) this.store(a, 4, r[14]);
        this.cycles += 1 + n; return;
      }
      case 6:                                                                      // CPSIE i, CPSID i
        if ((op & 0xffef) !== 0xb662) break;
        this.primask = (op >> 4) & 1; this.cycles += 1; return;
      case 10: {
        v = r[(op >> 3) & 7]; const k = (op >> 6) & 3;
        if (k === 0) v = ((v << 24) | ((v & 0xff00) << 8) | ((v >>> 8) & 0xff00) | (v >>> 24)) >>> 0;
        else if (k === 1) v = (((v & 0x00ff00ff) << 8) | ((v >>> 8) & 0x00ff00ff)) >>> 0;
        else if (k === 3) v = ((((v & 0xff) << 8) | ((v >>> 8) & 0xff)) << 16) >> 16;
        else break;
        r[op & 7] = v; this.cycles += 1; return;
      }
      case 12: case 13: {                                                          // POP
        a = r[13]; let n = 0;
        for (i = 0; i < 8; i++) if (op & (1 << i)) { r[i] = this.load(a, 4); a = (a + 4) >>> 0; n++; }
        if (op & 0x100) { v = this.load(a, 4); r[13] = a + 4; this.cycles += 3 + n + 1; this.branchExchange(v); return; }
        r[13] = a; this.cycles += 1 + n; return;
      }
      case 14:                                                                     // BKPT
        this.cycles += 1;
        if ((op & 0xff) === 0xab && this.semihost) { r[0] = this.semihost(r[0], r[1]); return; }
        this.stopped = `BKPT ${op & 0xff} at 0x${pc.toString(16)}`; return;
      case 15:
        if (op & 15) break;
        this.cycles += 1;                                                          // NOP, YIELD, SEV
        if ((op >> 4) === 0xbf2 || (op >> 4) === 0xbf3) { this.cycles += 1; if (!(this.pending & this.enabled)) this.sleeping = true; }
        return;
    }
    throw new Fault(`the instruction 0x${op.toString(16)}`, pc, this);
  }

  wide(op, pc) {                                                                   // the 32-bit instructions
    const r = this.r, lo = this.fetch(pc + 2);
    r[15] = pc + 4;
    if ((lo & 0xd000) === 0xd000) {                                                // BL
      const s = (op >> 10) & 1, i1 = ~(((lo >> 13) & 1) ^ s) & 1, i2 = ~(((lo >> 11) & 1) ^ s) & 1;
      const off = ((s << 24) | (i1 << 23) | (i2 << 22) | ((op & 0x3ff) << 12) | ((lo & 0x7ff) << 1)) << 7 >> 7;
      r[14] = (pc + 4) | 1; this.cycles += 3; this.branch((pc + 4 + off) >>> 0);
      return;
    }
    if ((op & 0xffe0) === 0xf380 && (lo & 0xff00) === 0x8800) {                    // MSR
      const v = r[op & 15], sys = lo & 0xff; this.cycles += 3;
      if (sys < 4) { this.n = v >>> 31; this.z = (v >>> 30) & 1; this.c = (v >>> 29) & 1; this.v = (v >>> 28) & 1; } else if (sys === 8 || sys === 9) r[13] = v & ~3; else if (sys === 16) this.primask = v & 1; else if (sys !== 20) throw new Fault(`MSR to ${sys}`, pc, this);
      return;
    }
    if (op === 0xf3ef && (lo & 0xf000) === 0x8000) {                               // MRS
      const sys = lo & 0xff; this.cycles += 3;
      r[(lo >> 8) & 15] = sys < 4 ? this.xpsr() & ((sys & 1 ? 0x1ff : 0) | (sys & 2 ? 0 : 0xf0000000)) >>> 0 : sys === 5 ? this.ipsr : sys === 8 || sys === 9 ? r[13] : sys === 16 ? this.primask : 0;
      return;
    }
    if (op === 0xf3bf && (lo & 0xff00) === 0x8f00) { this.cycles += 3; return; }   // DMB, DSB, ISB
    throw new Fault(`the instruction 0x${op.toString(16)} 0x${lo.toString(16)}`, pc, this);
  }
}
