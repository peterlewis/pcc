// crystals.js: the two crystals of the simulated clock, and what its firmware reports of them at each pulse ($PMTXTS).
//
// The numbers are those of a real clock: three hours of its pulses, and a week of its calibrations. A second always gives
// the same values, so the pulses of the past, those to come and the firmware's own counter belong to one oscillator.
import { sentence } from './nmea.js?v=5';
import { normal, random } from './random.js?v=1';

const LOAD = 79999;              // the millisecond counter counts down from here, 80,000 steps of 12.5 ns
const RESTART = 255;             // so many steps after a pulse the firmware starts it again
const CALIBRATION = 63;          // seconds over which the firmware measures the 32 kHz crystal

/// The temperature of the chip, in °C: a room over a day's hours.
export const temperature = (t) => 24.6 + 1.2 * Math.sin(t / 2600) + 0.5 * Math.sin(t / 830);

// The 80 MHz crystal makes 8.6 cycles too many in a second, 0.25 more for each degree above 24.6, and wanders by a
// tenth. Below: these added up over time, so the integral of the temperature's two swings.
const cyclesOver = (t) => 8.6 * (t - 1.7e9) - 0.25 * (1.2 * 2600 * Math.cos(t / 2600) + 0.5 * 830 * Math.cos(t / 830)) - 0.1 * 170 * Math.cos(t / 170);
/// The moment of a pulse, in cycles too late: one cycle or so, and every seventh pulse five. That is the receiver.
const late = (t) => { const r = random(t); return (r() < 0.85 ? 1 : 4.9) * normal(r); };
const count = (t) => Math.round(cyclesOver(t) + late(t));

/// The free-running cycle counter at the pulse of the second `t` (32 bits, 80,000,000 a second).
export const cycles = (t) => (Math.imul(80000000, t) + count(t)) >>> 0;

/// The millisecond counter's steps from its start in a second to the next pulse, that of the second `t`. Less than none:
/// the pulse came before it was through, which it always does here.
const steps = (t) => count(t) - count(t - 1) - RESTART;
/// What is left of the counter's last millisecond at the pulse of the second `t`.
export const left = (t) => { const at = steps(t); return at < 0 ? -at - 1 : LOAD - at; };

/// The 32 kHz crystal's error over a calibration that ends in the second `t`, in whole cycles.
function rtcError(t) {
    const x = temperature(t) - 25, ppm = 18.48 + 0.323 * x - 0.0258 * x * x;
    return Math.round(ppm * 32768 * CALIBRATION / 1e6 + 0.3 * normal(random(t + 1e6)));
}

/// The firmware's count of that crystal at the pulse of the second `t`, if it began 63 seconds before: it starts three
/// cycles late.
export const counted = (t) => 32768 * CALIBRATION - 3 + rtcError(t);

/// The firmware's reports, from the time when the clock was switched on: one call for each pulse.
export class Pulses {
    count = 0;
    #error = 0; #measured = 0; #begun = -Infinity;

    /// The report of the pulse in the second `t`. `flags`: 1 the time is known, 2 there was a pulse before, 4 good RTC.
    report(t, flags) {
        const line = sentence(`PMTXTS,${++this.count},${t},${steps(t) < 0 ? 999 : 0},${left(t)},${LOAD},${this.#error},${t - this.#measured},${Math.round(temperature(t))},${flags}`);
        if (flags & 1) {                                       // calibrateRTC(): 63 seconds, and the next begins one later
            if (t - this.#begun > CALIBRATION) this.#begun = t;
            else if (t - this.#begun === CALIBRATION) { this.#error = rtcError(t); this.#measured = t; }
        }
        return line;
    }
}
