// Both boards of the clock, each with its own firmware: the time board's C, compiled (clock-fw.mjs), and the date
// board's image in an emulated STM32L010 (dateboard.mjs). A serial line joins them, as on the clock: rows, the
// latch, the refresh rate and the balance table go one way, the buttons the other.
//
//   const clock = await Clock.start({ at: 1798300000 });
//   clock.config('MODE_WEEKDAY = on');
//   clock.run(1500);                 // milliseconds
//   clock.dateRow();                 // the date row as it is lit, as text
import { readFileSync } from 'node:fs';
import { DateBoard, HZ, turnCell } from './dateboard.mjs';
import factory from '../clock-fw.mjs';

export const IMAGE = new URL('../firmware/qspi/output/fwd.bin', import.meta.url);
const MS = HZ / 1000;

// The names of the cells: the segments of each character, from the date board's own font. Several characters can
// have the same segments (0 and O). text() takes the first of this list.
const NAMES = ' 0123456789-ABCDEFHJLPUbcdhiklmnoqrtuvwxy=_"\'()/?GIKMNOQRSTVWXYZaefgjpsz[]^`';

export class Clock {
  static async start({ at = 1798300000, image = readFileSync(IMAGE), cold = false, passes = 3, turned = false } = {}) {
    const M = await factory({ print: () => {}, printErr: () => {} });
    return new Clock(M, { at, image, cold, passes, turned });
  }
  constructor(M, { at, image, cold, passes, turned }) {
    this.M = M;
    const w = (n, r = 'void', a = []) => M.cwrap(n, r, a);
    this.E = {
      boot: w('emu_boot', 'void', ['number']), cold: w('emu_boot_cold', 'void', ['number']), tick: w('emu_tick'), pass: w('emu_main_pass'),
      pendsv: w('emu_pendsv'), pending: w('emu_pendsv_pending', 'number'), pps: w('emu_pps'), nmea: w('emu_feed_nmea', 'void', ['string']),
      line: w('emu_config_line', 'void', ['string']), enable: w('emu_enable_mode', 'void', ['number']), modeId: w('emu_mode_id', 'number', ['string']), mode: w('emu_mode', 'number'),
      start: w('emu_link_start'), log: w('emu_link_log', 'number'), length: w('emu_link_length', 'number'), clear: w('emu_link_clear'), receive: w('emu_link_receive', 'void', ['number']),
      uwtick: w('emu_uwtick', 'number'), daterow: w('emu_daterow', 'number'), render: w('emu_render_mode', 'void', ['number']), now: w('emu_now', 'number'),
      layer: w('emu_menu_layer', 'number'), menuText: w('emu_menu_text', 'string'), setVbat: w('emu_set_vbat', 'void', ['number']), setDie: w('emu_set_die_temp', 'void', ['number']),
      peek: w('emu_cfg_peek', 'number', ['string']), adc: w('emu_set_adc', 'void', ['number']), display: w('emu_display_on', 'number'),
    };
    this.passes = passes;                          // of the main loop in a millisecond
    this.board = new DateBoard(image);
    this.board.turn(turned);
    this.board.run(3e-3);                          // its start
    this.font = readFont(image);
    this.names = new Map();
    for (const ch of NAMES) { const s = this.font(ch); if (s !== undefined && !this.names.has(s)) this.names.set(s, ch); }
    this.log = [];                                 // what went over the line: { ms, kind, bytes }
    this.keep = false;
    this.buttons = [];                             // what the date board sent: { ms, byte }
    this.board.onByte = (byte, cycle) => { this.buttons.push({ ms: (cycle - this.zero) / MS, byte }); this.toTime.push(byte); };
    this.toTime = [];
    this.E.cold(at); this.E.boot(at);
    if (cold) this.E.cold(at);
    this.E.start();
    this.ms = 0; this.zero = this.board.now; this.t0 = this.E.uwtick();
    this.pulse = null;                             // (ms) => true for a pulse in place of this tick
  }

  config(line) { this.E.line(line); this.carry(); }
  // Milliseconds of both boards. The time board runs first in each, then the date board gets what it has sent.
  run(ms) {
    for (let i = 0; i < ms; i++) {
      this.ms++;
      if (!(this.pulse && this.pulse(this.ms))) this.E.tick();
      if (this.E.pending()) this.E.pendsv();
      for (let p = 0; p < this.passes; p++) this.E.pass();
      if (this.E.pending()) this.E.pendsv();
      this.carry();
      this.board.runTo(this.zero + this.ms * MS);
      for (const byte of this.toTime.splice(0)) this.E.receive(byte);
      if (this.each) this.each(this.ms);
    }
  }
  carry() {
    const n = this.E.length(); if (!n) return;
    const heap = this.M.HEAPU8, p = this.E.log(), at = p + n;
    for (let i = p; i < at;) {
      const kind = heap[i], count = heap[i + 1], us = (heap[i + 2] | heap[i + 3] << 8 | heap[i + 4] << 16 | heap[i + 5] << 24) >>> 0;
      const bytes = Array.from(heap.subarray(i + 6, i + 6 + count)); i += 6 + count;
      const cycle = Math.max(this.board.now, this.zero + (us / 1000 - this.t0) * MS);
      if (kind === 3) this.board.cut(cycle); else this.board.send(bytes, { at: cycle });
      if (this.keep) this.log.push({ ms: us / 1000 - this.t0, kind: ['', 'row', 'send', 'cut', 'latch'][kind], bytes });
    }
    this.E.clear();
  }
  press(which, down = true) { this.board.press(which, down); }
  // The pins as text, with the points: '12.5'. A cell that is no character of the font is a '?'.
  dateRow() { return this.board.row().map(c => (this.names.get(c.segments) ?? '?') + (c.point ? '.' : '')).join(''); }
  cells() { return this.board.row(); }
}

// The date board's font, from its image: 96 bytes for the characters from the space on. The two tables (upright and
// upside down) begin with the segments of " and of ', which no other data does.
export function readFont(image) {
  const start = [0, 64, 0b00100010, 64, 64, 64, 64, 0b00000010, 0b00111001, 0b00001111];
  let at = -1;
  outer: for (let i = 0; i < image.length - 96; i++) { for (let k = 0; k < start.length; k++) if (image[i + k] !== start[k]) continue outer; at = i; break; }
  if (at < 0) throw new Error('the image has no font table');
  return ch => { const c = ch.charCodeAt(0); return c >= 32 && c < 128 ? image[at + c - 32] : undefined; };
}
export { turnCell };
