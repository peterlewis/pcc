// sim.js: the session, which every room reads (`S`), how a simulation fills it, and what can be downloaded of it.
// The sun, the moon and the grid square are here too. No DOM.
import { noPulses } from './ppsts.js?v=18';
import { driftFit } from './readings.js?v=3';
import { createRealDevice } from './realdev.js?v=131';

const D2R = Math.PI / 180, R2D = 180 / Math.PI;

// ---------------------------------------------------------------- astronomy (approx, design-grade)
function daysJ2000(ms) { return ms / 86400000 - 10957.5; }

export function sunPos(ms, lat, lon) {
  const d = daysJ2000(ms);
  const g = ((357.529 + 0.98560028 * d) % 360) * D2R;
  const q = (280.459 + 0.98564736 * d) % 360;
  const L = (q + 1.915 * Math.sin(g) + 0.020 * Math.sin(2 * g)) * D2R;
  const e = (23.439 - 0.00000036 * d) * D2R;
  const RA = Math.atan2(Math.cos(e) * Math.sin(L), Math.cos(L));
  const decl = Math.asin(Math.sin(e) * Math.sin(L));
  const gmstH = ((18.697374558 + 24.06570982441908 * d) % 24 + 24) % 24;
  let subLon = (RA * R2D - gmstH * 15);
  subLon = ((subLon + 540) % 360) - 180;
  const subLat = decl * R2D;
  return { subLat, subLon, ...azelFromSub(lat, lon, subLat, subLon) };
}

function azelFromSub(lat, lon, sLat, sLon) {
  const H = (lon - sLon) * D2R, la = lat * D2R, de = sLat * D2R;
  const el = Math.asin(Math.sin(la) * Math.sin(de) + Math.cos(la) * Math.cos(de) * Math.cos(H)) * R2D;
  let az = Math.atan2(Math.sin(H), Math.cos(H) * Math.sin(la) - Math.tan(de) * Math.cos(la)) * R2D + 180;
  az = ((az % 360) + 360) % 360;
  return { az, el };
}

export function moonPos(ms, lat, lon) {
  const d = daysJ2000(ms);
  const L = (218.316 + 13.176396 * d) * D2R;
  const M = (134.963 + 13.064993 * d) * D2R;
  const F = (93.272 + 13.229350 * d) * D2R;
  const l = L + 6.289 * D2R * Math.sin(M);
  const b = 5.128 * D2R * Math.sin(F);
  const e = 23.439 * D2R;
  const RA = Math.atan2(Math.sin(l) * Math.cos(e) - Math.tan(b) * Math.sin(e), Math.cos(l));
  const dec = Math.asin(Math.sin(b) * Math.cos(e) + Math.cos(b) * Math.sin(e) * Math.sin(l));
  const gmstH = ((18.697374558 + 24.06570982441908 * d) % 24 + 24) % 24;
  let subLon = (RA * R2D - gmstH * 15);
  subLon = ((subLon + 540) % 360) - 180;
  const jd = ms / 86400000 + 2440587.5;
  const age = (((jd - 2451550.26) % 29.53059) + 29.53059) % 29.53059;
  const illum = (1 - Math.cos(2 * Math.PI * age / 29.53059)) / 2;
  const names = ['NEW', 'WAXING CRESCENT', 'FIRST QUARTER', 'WAXING GIBBOUS', 'FULL', 'WANING GIBBOUS', 'LAST QUARTER', 'WANING CRESCENT'];
  const phaseName = names[Math.floor(((age / 29.53059) * 8 + 0.5)) % 8];
  return { subLat: dec * R2D, subLon, age, illum, phaseName, ...azelFromSub(lat, lon, dec * R2D, subLon) };
}

export function sunTimes(ms, lat, lon) {
  const dt = new Date(ms);
  const doy = Math.floor((Date.UTC(dt.getUTCFullYear(), dt.getUTCMonth(), dt.getUTCDate()) - Date.UTC(dt.getUTCFullYear(), 0, 0)) / 86400000);
  const gam = 2 * Math.PI / 365 * (doy - 1 + 0.5);
  const eq = 229.18 * (0.000075 + 0.001868 * Math.cos(gam) - 0.032077 * Math.sin(gam) - 0.014615 * Math.cos(2 * gam) - 0.040849 * Math.sin(2 * gam));
  const decl = 0.006918 - 0.399912 * Math.cos(gam) + 0.070257 * Math.sin(gam) - 0.006758 * Math.cos(2 * gam) + 0.000907 * Math.sin(2 * gam) - 0.002697 * Math.cos(3 * gam) + 0.00148 * Math.sin(3 * gam);
  const cosH = (Math.cos(90.833 * D2R) / (Math.cos(lat * D2R) * Math.cos(decl))) - Math.tan(lat * D2R) * Math.tan(decl);
  if (cosH < -1 || cosH > 1) return null;
  const H = Math.acos(cosH) * R2D;
  const noonMin = 720 - 4 * lon - eq;
  const day0 = Date.UTC(dt.getUTCFullYear(), dt.getUTCMonth(), dt.getUTCDate());
  return { rise: new Date(day0 + (noonMin - 4 * H) * 60000), set: new Date(day0 + (noonMin + 4 * H) * 60000) };
}

export function maidenhead(lat, lon) {
  const A = 'ABCDEFGHIJKLMNOPQRSTUVWX';
  const lo = lon + 180, la = lat + 90;
  return A[Math.floor(lo / 20)] + A[Math.floor(la / 10)] +
    Math.floor((lo % 20) / 2) + Math.floor(la % 10) +
    A.toLowerCase()[Math.floor(((lo % 2) / 2) * 24)] + A.toLowerCase()[Math.floor((la % 1) * 24)];
}

// ---------------------------------------------------------------- session
/// A session is one clock from its connection on. A real one fills `S` through realdev.js. A simulated one does it here,
/// with the same code: the lines that it sends over USB (emu-driver.js) go through a real clock's parser.
/// `history`: so many seconds before the start come with it, so that the charts have something to show.
export function createSession({ history = 1560 } = {}) {
  const obs = { lat: 51.4779, lon: -0.0015, alt: 46.0 };   // Royal Observatory Greenwich (WGS84 prime meridian) — one default across the app

  const S = {
    obs, obsUserSet: false, connected: false, rebooting: false,
    source: null,              // whose lines these are: 'simulation' or 'clock'. It stays after the end, with the lines.
    t0: null, ttff: null,      // when this session began, and how long the first fix took (seconds; null: none, not known)
    fix: { valid: false, lat: obs.lat, lon: obs.lon, alt: null, hdop: null, pdop: null, vdop: null, sats: 0, type: 0 },
    sats: [], viewed: null,    // the satellites, and how many are in view (null: the receiver has not listed them)
    posHist: [], dopHist: [], fixHist: [], cn0Hist: new Map(), trails: new Map(), gtrails: new Map(),
    pps: noPulses(), star: null, stab: null,
    nmeaLog: [], passes: 0, obsCount: 0, peakEl: 0, bins: new Set(),
  };
  const usb = createRealDevice({ S }, { replay: true });      // the parser, at the other end of the simulated cable
  let begun = false;

  function log(dir, text, err) {
    S.nmeaLog.push({ t: Date.now(), dir, text, err: !!err });
    if (S.nmeaLog.length > 420) S.nmeaLog.splice(0, S.nmeaLog.length - 420);
  }

  return {
    S, obs,
    /// Read what the simulated clock has sent. Its start waits until the clock knows its sky.
    tick(nowMs, clock) {
      if (!S.connected || S.real || !clock || !clock.ready()) return;
      if (!begun) {
        // The time before comes first, for the charts. The monitor and the session's counts have none of it.
        const { t0, obsUserSet } = S, lines = S.nmeaLog.splice(0);
        usb.replayBegin((t0 - history) * 1000);
        for (const [t, line] of clock.past(t0 - history, t0)) usb.replayLine(t * 1000 + 300, line);
        usb.replayStart(t0 * 1000);
        S.nmeaLog.splice(0, Infinity, ...lines);
        S.obsUserSet = obsUserSet;
        begun = true;
      }
      // A clock that restarts has left the USB port. The first second may be of the place before.
      for (const [t, line] of clock.usb()) if (t > S.t0 && !S.rebooting) usb.replayLine(Math.min(nowMs, t * 1000 + 300), line);
    },
    connect() {
      if (S.source !== 'simulation') S.nmeaLog.length = 0;
      S.source = 'simulation'; S.connected = true; begun = false;
      S.t0 = Math.floor(Date.now() / 1000); S.ttff = null;
    },
    disconnect() { S.connected = false; S.rebooting = false; usb.replayEnd(); },
    reboot() {
      S.rebooting = true;
      setTimeout(() => { S.rebooting = false; }, 2600);
    },
    log,
    // ---- exports ----
    // One source in each file, and nothing in the place of a value that the receiver did not give.
    toCSV() {
      const rows = ['t_iso,lat,lon,alt_m,east_m,north_m,hdop,pdop,vdop,sats,fix'], at = (v, n) => (v == null ? '' : v.toFixed(n));
      // Join DOP / fix to positions by TIMESTAMP, not array offset: posHist is pushed only on a
      // valid fix while dopHist/fixHist are pushed every second, so any fix outage desynchronises
      // the arrays and an offset join pairs a position with DOP/sats from a different second.
      const dop = new Map(S.dopHist.map((d) => [d.t, d])), fix = new Map(S.fixHist.map((f) => [f.t, f]));
      for (const p of S.posHist) {
        const d = dop.get(p.t) || {}, f = fix.get(p.t) || {};
        rows.push([new Date(p.t * 1000).toISOString(), at(p.lat, 7), at(p.lon, 7), at(p.alt, 1), at(p.e, 3), at(p.n, 3), at(d.h, 2), at(d.p, 2), at(d.v, 2), f.sats ?? '', f.type ?? ''].join(','));
      }
      return rows.join('\n');
    },
    toGPX() {
      const pts = S.posHist.filter((_, i) => i % 5 === 0).map((p) =>
        `      <trkpt lat="${p.lat.toFixed(7)}" lon="${p.lon.toFixed(7)}">${p.alt == null ? '' : `<ele>${p.alt.toFixed(1)}</ele>`}<time>${new Date(p.t * 1000).toISOString()}</time></trkpt>`).join('\n');
      return `<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" creator="PCC Web"><trk><name>PCC ${S.source || 'session'}</name><trkseg>\n${pts}\n</trkseg></trk></gpx>`;
    },
    toJSON() {
      const round1 = (v) => (v == null ? null : +v.toFixed(1));
      return JSON.stringify({
        source: S.source,
        session: { started: S.t0 ? new Date(S.t0 * 1000).toISOString() : null, observer: obs, grid: maidenhead(obs.lat, obs.lon) },
        stats: { passes: S.passes, observations: S.obsCount, peakEl: +S.peakEl.toFixed(1), fixes: S.posHist.length },
        pps: { samples: S.pps.samples.length, jitterSeries: S.pps.list.length, fit: driftFit(S.pps.samples) },
        satellites: S.sats.filter((s) => s.visible).map((s) => ({ id: s.key, az: round1(s.az), el: round1(s.el), cn0: round1(s.cn0), used: s.used })),
      }, null, 2);
    },
    toNMEA() { return S.nmeaLog.filter((l) => l.dir === 'rx' && l.text[0] === '$').map((l) => l.text).join('\n'); },
    // Satellite history CSV — the sky views' own buffers exported: trails (az/el @ 30 s/pt) joined
    // with the C/N0 sample nearest each point (cn0Hist @ 1 s/pt; blank if none within 15 s — the
    // two histories have different retention, so either can outlive the other). Rows grouped by
    // satellite, chronological within each. 'used' exists only in the live snapshot, not in the
    // per-point history, so it is omitted rather than back-filled from the present.
    toSatCSV() {
      const rows = ['t_iso,sat,az_deg,el_deg,cn0_dbhz'];
      for (const key of [...S.trails.keys()].sort()) {
        const cn0 = S.cn0Hist.get(key) || [];
        let j = 0;
        for (const p of S.trails.get(key)) {
          while (j < cn0.length - 1 && Math.abs(cn0[j + 1].t - p.t) <= Math.abs(cn0[j].t - p.t)) j++;
          // newer trail points carry their own cn0; the nearest-sample join covers older history
          const c = p.cn0 != null ? p.cn0.toFixed(1)
            : (cn0.length && Math.abs(cn0[j].t - p.t) <= 15 ? cn0[j].v.toFixed(1) : '');
          rows.push([new Date(p.t * 1000).toISOString(), key, p.az.toFixed(1), p.el.toFixed(1), c].join(','));
        }
      }
      return rows.join('\n');
    },
  };
}
