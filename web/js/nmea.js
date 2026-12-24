// nmea.js: the receiver's own sentences. GGA (position and fix), RMC (date and time), and GSV with GSA (the
// satellites). A parser takes one line and gives a plain object, or null for a line that it cannot read.
//
// The receiver is of several systems: GGA, RMC and GSA come from all of them together ($GN…), GSV from each
// ($GP…, $GL…, $GA…, $GB…, $GQ…).

/// The satellite systems. `prefix` starts a satellite's name (G05), `nmea` is the system's number in GSA.
export const CONSTELLATIONS = {
    gps:     { id: 'gps',     name: 'GPS',     prefix: 'G', nmea: 1, talkers: ['GP'],       rgb: [0, 122, 255] },
    glonass: { id: 'glonass', name: 'GLONASS', prefix: 'R', nmea: 2, talkers: ['GL'],       rgb: [255, 59, 48] },
    galileo: { id: 'galileo', name: 'Galileo', prefix: 'E', nmea: 3, talkers: ['GA'],       rgb: [255, 149, 0] },
    beidou:  { id: 'beidou',  name: 'BeiDou',  prefix: 'C', nmea: 4, talkers: ['GB', 'BD'], rgb: [90, 200, 250] },
    qzss:    { id: 'qzss',    name: 'QZSS',    prefix: 'J', nmea: 5, talkers: ['GQ', 'QZ'], rgb: [142, 142, 147] },
};
const SYSTEMS = Object.values(CONSTELLATIONS), byTalker = (t) => SYSTEMS.find((c) => c.talkers.includes(t));

const checksum = (body) => { let c = 0; for (let i = 0; i < body.length; i++) c ^= body.charCodeAt(i); return c; };
/// `body` as a sentence, `$body*HH`.
export const sentence = (body) => `$${body}*${checksum(body).toString(16).toUpperCase().padStart(2, '0')}`;
/// Is this a whole sentence, `$…*HH` with the right checksum? The receiver puts one on every line.
export function sentenceOK(line) {
    const star = line.lastIndexOf('*');
    return line[0] === '$' && star > 0 && /^[0-9A-Fa-f]{2}$/.test(line.slice(star + 1).trim()) && checksum(line.slice(1, star)) === parseInt(line.slice(star + 1), 16);
}

/// Strip the `*XX` checksum and split on commas, keeping empty fields.
function splitSentence(line) {
    const stripped = line.split('*')[0].trim();
    return stripped.split(',');
}

/// Parse $xxGGA — position + fix.
/// Returns { lat, lon, altitudeM, fix, satsUsed, hdop } or null.
export function parseGGA(line) {
    const fields = splitSentence(line);
    if (fields.length < 10) return null;
    if (!fields[0].endsWith('GGA')) return null;
    const fix = parseInt(fields[6], 10);
    if (!Number.isFinite(fix) || fix <= 0) return { fix: 0 };

    const rawLat = parseFloat(fields[2]);
    const rawLon = parseFloat(fields[4]);
    if (!Number.isFinite(rawLat) || !Number.isFinite(rawLon)) return null;
    if (!fields[3] || !fields[5]) return null;

    // DDMM.MMMM → decimal degrees
    const latDeg = Math.floor(rawLat / 100);
    let lat = latDeg + (rawLat - latDeg * 100) / 60;
    if (fields[3] === 'S') lat = -lat;

    const lonDeg = Math.floor(rawLon / 100);
    let lon = lonDeg + (rawLon - lonDeg * 100) / 60;
    if (fields[5] === 'W') lon = -lon;

    const altParsed = parseFloat(fields[9]);
    const hdopParsed = parseFloat(fields[8]);
    const satsParsed = parseInt(fields[7], 10);
    return {
        lat,
        lon,
        // parseFloat/parseInt can return 0 for a legitimate "0" field;
        // use isFinite so we keep that and only swap NaN → null.
        altitudeM: Number.isFinite(altParsed) ? altParsed : null,
        fix,
        satsUsed: Number.isFinite(satsParsed) ? satsParsed : null,
        hdop: Number.isFinite(hdopParsed) ? hdopParsed : null,
    };
}

/// Parse $xxRMC — recommended minimum, gives UTC time + date.
/// Returns { utc: Date, active: boolean } or null.
export function parseRMC(line) {
    const fields = splitSentence(line);
    if (fields.length < 10) return null;
    if (!fields[0].endsWith('RMC')) return null;
    if (fields[2] !== 'A') return { active: false };

    const timeStr = fields[1];
    const dateStr = fields[9];
    if (timeStr.length < 6 || dateStr.length !== 6) return null;

    const hh = parseInt(timeStr.slice(0, 2), 10);
    const mm = parseInt(timeStr.slice(2, 4), 10);
    const ss = parseFloat(timeStr.slice(4));
    const day = parseInt(dateStr.slice(0, 2), 10);
    const mon = parseInt(dateStr.slice(2, 4), 10);
    const yr  = parseInt(dateStr.slice(4, 6), 10);
    if ([hh, mm, ss, day, mon, yr].some(n => !Number.isFinite(n))) return null;

    const utc = new Date(Date.UTC(2000 + yr, mon - 1, day, hh, mm, Math.floor(ss),
                                  Math.round((ss - Math.floor(ss)) * 1000)));
    return { utc, active: true };
}

/// Parse $xxGSA: the precision of the fix, and the satellites in it that are of one system.
/// Fields after the talker: A/M, fix (1 none, 2 2D, 3 3D), 12 satellite numbers, PDOP, HDOP, VDOP and, since
/// NMEA 4.10, the system's number. Returns { fixType, pdop, hdop, vdop, used } or null; `used` holds names (G05).
export function parseGSA(line) {
    const f = splitSentence(line);
    if (f.length < 18) return null;
    if (!f[0].endsWith('GSA')) return null;
    const num = (s) => { const v = parseFloat(s); return Number.isFinite(v) ? v : null; };
    const system = SYSTEMS.find((c) => c.nmea === parseInt(f[18], 10)) || byTalker(f[0].slice(1, 3));
    const used = [];
    // Without the system: before NMEA 4.10 the numbers from 65 on were GLONASS.
    for (let i = 3; i <= 14; i++) { const n = parseInt(f[i], 10); if (n > 0) used.push(satName(system || (n > 64 && n < 97 ? CONSTELLATIONS.glonass : CONSTELLATIONS.gps), n)); }
    return { fixType: parseInt(f[2], 10) || 0, pdop: num(f[15]), hdop: num(f[16]), vdop: num(f[17]), used };
}
const satName = (system, n) => system.prefix + String(n).padStart(2, '0');

/// The satellites as the receiver reports them. Every second it names those in its position (GSA). Every second or
/// every few seconds it lists all that it knows above the horizon (GSV): a set of sentences for each system and
/// signal, over half a second or more. Either counts as a whole, when it is over: at the receiver's next sentence of
/// another kind. The firmware's own lines ($P…) come in between and end nothing.
/// The caller gives the time in ms, so a replay runs on recorded time.
export class Satellites {
    static STAY_MS = 15000;          // how long a list or an answer counts when the receiver sends no newer one (pccd: 15 s)

    constructor() { this.clear(); }
    clear() {
        this._sets = new Map();      // talker + signal → { at, sats }
        this._open = new Map();      // the sets that are coming in: { total, next, sats }
        this._list = new Map();      // the whole sets of the report that is coming in
        this._gsa = null;            // the answer that is coming in: { type, used }
        this._used = null;           // the last whole one, with its time `at`
    }

    /// One of the receiver's sentences. Returns what it completed: 'list' (GSV), 'used' (GSA), or null. The two follow
    /// each other, so one sentence ends one of them at most.
    push(line, t) {
        const kind = line.slice(3, 6);
        if (line[0] !== '$' || line[1] === 'P') return null;
        let done = null;
        if (kind !== 'GSV' && this._list.size) {
            for (const [key, sats] of this._list) this._sets.set(key, { at: t, sats });
            this._list.clear(); done = 'list';
        }
        if (kind !== 'GSA' && this._gsa) { this._used = { at: t, ...this._gsa }; this._gsa = null; done = 'used'; }
        if (kind === 'GSV') this._gsv(splitSentence(line));
        else if (kind === 'GSA') {
            const a = parseGSA(line); if (!a) return done;
            const g = (this._gsa ??= { type: 0, used: new Set() });
            g.type = Math.max(g.type, a.fixType);
            for (const name of a.used) g.used.add(name);
        }
        return done;
    }

    _gsv(f) {
        const system = byTalker(f[0].slice(1, 3)), total = parseInt(f[1], 10), n = parseInt(f[2], 10);
        if (!system) return;
        const key = f[0] + ((f.length - 4) % 4 === 1 ? f[f.length - 1] : '');      // one field more than four for each satellite: the signal
        const set = n === 1 ? { total, next: 1, sats: [] } : this._open.get(key);
        if (!set || set.total !== total || set.next !== n) { this._open.delete(key); return; }   // a sentence is missing: the last whole set stays
        const num = (v) => (/^-?\d+$/.test(v) ? parseInt(v, 10) : null);
        for (let i = 4; i + 3 < f.length; i += 4) {
            const prn = num(f[i]), el = num(f[i + 1]), az = num(f[i + 2]), snr = num(f[i + 3]);
            if (prn > 0) set.sats.push({ key: satName(system, prn), system, prn, el: az == null ? null : el, az: el == null ? null : az, snr: snr > 0 ? snr : null });
        }
        if (n < total) { set.next++; this._open.set(key, set); return; }
        this._open.delete(key);
        this._list.set(key, set.sats);
    }

    /// Has the receiver sent a list in the last 15 s? Without one nobody knows how many are in view.
    listed(t) { return [...this._sets.values()].some((s) => t - s.at <= Satellites.STAY_MS); }
    /// Those in the position: { type: 1 none, 2 2D, 3 3D; used: names }. null: the receiver has not said for 15 s.
    used(t) { return this._used && t - this._used.at <= Satellites.STAY_MS ? this._used : null; }

    /// All that the receiver knows above the horizon: [{ key, system, prn, el, az, snr, used, at }]. null is what it did
    /// not give: a direction, a signal, whether the satellite is used. `at`: when this reading came. On two signals
    /// the stronger one counts.
    list(t) {
        const used = this.used(t), out = new Map();
        for (const { at, sats } of this._sets.values()) {
            if (t - at > Satellites.STAY_MS) continue;
            for (const s of sats) {
                const other = out.get(s.key);
                if (!other || (s.snr ?? 0) > (other.snr ?? 0)) out.set(s.key, { ...s, used: used ? used.used.has(s.key) : null, at });
            }
        }
        return [...out.values()];
    }
}
