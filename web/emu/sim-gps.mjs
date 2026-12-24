// sim-gps.mjs: the simulated GPS receiver. Each second it gives a pulse and writes what a real one writes: time and
// position (RMC, VTG, GGA, GLL), the satellites in the position and how well they stand (GSA), and every fifth second
// all that are above the horizon (GSV).
//
// The satellites are the real ones, from CelesTrak's orbits. Without orbits there are none: the receiver then has a fix
// and leaves their number empty. It never makes one up.
import { sentence } from '../js/nmea.js?v=5';
import { normal, random } from '../js/random.js?v=1';

const pad = (n, w = 2) => String(n).padStart(w, '0'), RAD = Math.PI / 180;
/// Degrees as the receiver writes them, ddmm.mmmmm, and the side of the world.
const angle = (v, w, [plus, minus]) => { const a = Math.abs(v), d = Math.floor(a); return pad(d, w) + ((a - d) * 60).toFixed(5).padStart(8, '0') + ',' + (v < 0 ? minus : plus); };

/// How strongly a satellite is heard in the second `t`, in dB-Hz: more from above, less at the horizon, with a slow swing
/// of its own and some noise. null: not heard.
export function strength({ prn, el }, t) {
    if (el < 4) return null;
    const own = random(prn * 7919), more = own() * 6 - 3, slow = 40 + own() * 80, at = own() * 6.28;
    const low = el < 18 ? (18 - el) * 0.38 * (1 + 0.5 * Math.sin(t / 41 + at)) : 0;
    return Math.round(31.5 + 15 * (el / 90) ** 0.62 + more + 1.7 * Math.sin(t / slow + at) - low + 0.7 * normal(random(t * 97 + +prn)));
}

/// How well satellites stand for a position (dilution of precision), from their directions. null for fewer than four.
export function dilution(sats) {
    if (sats.length < 4) return null;
    const M = [0, 1, 2, 3].map((r) => [0, 0, 0, 0, ...[0, 1, 2, 3].map((c) => +(c === r))]);      // the sums on the left, and their inverse on the right
    for (const { az, el } of sats) {
        const to = [Math.cos(el * RAD) * Math.sin(az * RAD), Math.cos(el * RAD) * Math.cos(az * RAD), Math.sin(el * RAD), 1];
        for (let r = 0; r < 4; r++) for (let c = 0; c < 4; c++) M[r][c] += to[r] * to[c];
    }
    for (let c = 0; c < 4; c++) {
        const p = M[c][c]; for (let k = 0; k < 8; k++) M[c][k] /= p;
        for (let r = 0; r < 4; r++) if (r !== c) { const f = M[r][c]; for (let k = 0; k < 8; k++) M[r][k] -= f * M[c][k]; }
    }
    const [e, n, u] = [M[0][4], M[1][5], M[2][6]];
    return { p: Math.sqrt(e + n + u), h: Math.sqrt(e + n), v: Math.sqrt(u) };
}

export class VirtualGPS {
    /// `emu` takes what it does: pps() at the start of a second, and line(sentence).
    /// `sky(t)`: the satellites above the horizon in the second `t`, the highest first ({ prn, az, el }), or null without
    /// orbits. `waits()`: the orbits are still on their way, and so is the first satellite.
    /// `at`: the time when it is switched on, in ms. From then on it counts by itself.
    constructor(emu, { lat = 51.4779, lon = -0.0015, acquireSec = 6, sky = () => null, waits = () => false, at = Date.now() } = {}) {
        Object.assign(this, { emu, lat, lon, acquireSec, sky, waits });
        this.t = Math.floor(at / 1000); this.ms = Math.floor(at % 1000);
        this.signal = true;                // the antenna is connected
        this.state = 'ACQUIRING';          // or LOCKED, NO SIGNAL
        this.searched = 0;                 // for how many seconds it has listened, so far
    }

    setSignal(on) { this.signal = on; }
    get time() { return this.t * 1000 + this.ms; }
    /// It was off until `at`, or nobody ran it: go on from there.
    jump(at) { this.t = Math.floor(at / 1000); this.ms = Math.floor(at % 1000); }

    /// One millisecond later. true: with a pulse. The pulse itself starts the clock's next second, so its millisecond
    /// counter does not make this step too: a real clock's restarts just before it would have ended the second.
    tick() {
        let pulse = false;
        if (++this.ms === 1000) {
            this.ms = 0; this.t++;
            if (this.signal && !this.waits()) this.searched++;
            this.state = !this.signal ? 'NO SIGNAL' : this.searched >= this.acquireSec ? 'LOCKED' : 'ACQUIRING';
            pulse = this.state === 'LOCKED';
            if (pulse) this.emu.pps();
        }
        if (this.ms === 300) this.sentences(this.t).forEach(this.emu.line);      // a receiver takes this long to work out its answer
        return pulse;
    }

    /// What it writes in the second `t`. `state`: LOCKED for a second before it was switched on.
    sentences(t, state = this.state) {
        const d = new Date(t * 1000), fix = state === 'LOCKED', sky = state === 'NO SIGNAL' ? [] : this.sky(t);
        const time = pad(d.getUTCHours()) + pad(d.getUTCMinutes()) + pad(d.getUTCSeconds()) + '.00', date = pad(d.getUTCDate()) + pad(d.getUTCMonth() + 1) + pad(d.getUTCFullYear() % 100);
        // It finds one satellite after the other, the highest first.
        const list = sky && sky.slice(0, state === 'ACQUIRING' ? Math.floor(sky.length * this.searched / this.acquireSec) : sky.length).map((s) => ({ ...s, cn0: strength(s, t) }));
        const used = fix && list ? list.filter((s) => s.el >= 8 && s.cn0 >= 28).slice(0, 12) : [], dop = dilution(used);
        const dops = ['p', 'h', 'v'].map((k) => (!fix ? '99.99' : dop ? dop[k].toFixed(2) : ''));
        // Where it finds itself: the place, and a metre or two that wander with the time.
        const r = random(t), off = (slow, quick) => 0.6 * Math.sin(t / slow) + 0.4 * Math.sin(t / quick) + 0.85 * (dop ? dop.h : 1) * normal(r);
        const at = !fix ? ',,,' : angle(this.lat + off(470, 130) / 111320, 2, 'NS') + ',' + angle(this.lon + off(540, 97) / (111320 * Math.max(0.01, Math.cos(this.lat * RAD))), 3, 'EW');
        const high = fix ? (46 + 1.2 * Math.sin(t / 380) + 1.9 * normal(r)).toFixed(1) : '', knots = 0.02 + 0.05 * r(), mode = fix ? 'A' : 'N';
        const out = [
            `GNRMC,${time},${fix ? 'A' : 'V'},${at},${fix ? knots.toFixed(3) : ''},,${date},,,${mode},V`,
            `GNVTG,,T,,M,${fix ? knots.toFixed(3) : ''},N,${fix ? (knots * 1.852).toFixed(3) : ''},K,${mode}`,
            `GNGGA,${time},${at},${fix ? 1 : 0},${fix && !list ? '' : pad(used.length)},${dops[1]},${high},M,${fix ? '45.5' : ''},M,,`,
            `GNGSA,A,${fix ? 3 : 1},${Array.from({ length: 12 }, (_, i) => (used[i] ? pad(used[i].prn) : '')).join()},${dops.join()},1`,
        ];
        if (list && t % 5 === 0) {
            const parts = Math.max(1, Math.ceil(list.length / 4));
            for (let i = 0; i < parts; i++) {
                const some = list.slice(i * 4, i * 4 + 4).map((s) => `,${pad(s.prn)},${pad(Math.round(s.el))},${pad(Math.round(s.az) % 360, 3)},${s.cn0 == null ? '' : pad(s.cn0)}`);
                out.push(`GPGSV,${parts},${i + 1},${pad(list.length)}${some.join('')},1`);
            }
        }
        out.push(`GNGLL,${at},${time},${fix ? 'A' : 'V'},${mode}`);
        return out.map(sentence);
    }
}
