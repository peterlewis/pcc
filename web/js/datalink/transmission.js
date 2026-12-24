// DATALINK: what goes to a Timex Datalink 150 watch (its protocol 3), and the bytes as light on the page. That light is
// a preview: a watch reads flashes of 15 µs, which a screen cannot make (see datalink-decode.mjs). A clock's LEDs can.
import { Protocol3, compile } from './timex-datalink.mjs?v=1';

export const START = { time: true, h24: true, date: '%y.%m.%d', zone: '', alarm: false, at: '07:00', label: 'wake up', audible: true, sounds: false, chime: false, beep: false };

/// The packets for what is chosen. `at` is the time to set, as a Date whose UTC fields read as the local time.
export function packets(w, at) {
    const models = [Protocol3.sync(), Protocol3.start()], [hour, min] = w.at.split(':').map(Number);
    if (w.time) models.push(Protocol3.time({ zone: 1, is24h: w.h24, dateFormat: w.date, name: w.zone.trim() || null, time: {
        sec: at.getUTCSeconds(), min: at.getUTCMinutes(), hour: at.getUTCHours(), day: at.getUTCDate(), month: at.getUTCMonth() + 1, year: at.getUTCFullYear(), wday: at.getUTCDay() } }));
    if (w.alarm) models.push(Protocol3.alarm({ number: 1, audible: w.audible, message: w.label, time: { hour, min } }));
    if (w.sounds) models.push(Protocol3.soundOptions({ hourlyChime: w.chime, buttonBeep: w.beep }));
    models.push(Protocol3.end());
    return compile(models);
}

/// How long Timex's own adapter takes for them: 25 ms for a byte, and 250 ms after each packet.
export const seconds = (list) => list.flat().length * 0.025 + list.length * 0.25;

const NAMES = { 0x20: 'START', 0x21: 'END', 0x32: 'TIME', 0x50: 'ALARM', 0x71: 'SOUNDS' };
/// A packet as a line of text. The first one only wakes the watch: it is the same two bytes again and again.
export const line = (p) => (p[0] === 0x78 ? `SYNC    78  55 × ${p.filter((b) => b === 0x55).length}  aa × ${p.filter((b) => b === 0xaa).length}`
    : (NAMES[p[1]] || '').padEnd(8) + p.map((b) => b.toString(16).padStart(2, '0')).join(' '));

export const EVERY = 22;                   // ms for half a bit on the page
/// Shows the bytes as light: on(light) for each half of a bit, the second half the other way round, so that every bit
/// shows; sent(n) after each byte; done() after the last one. Returns what stops it.
export function flash(bytes, { every = EVERY, on, sent, done }) {
    let i = 0, half = 0;
    const timer = setInterval(() => {
        if (i === bytes.length) { clearInterval(timer); return done(); }
        on(!!((bytes[i] >> (7 - (half >> 1))) & 1) !== !!(half & 1));
        if (++half === 16) { half = 0; sent(++i); }
    }, every);
    return () => clearInterval(timer);
}
