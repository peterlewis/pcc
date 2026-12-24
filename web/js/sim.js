// sim.js: the session, which every room reads (`S`), how a simulation fills it, and what can be downloaded of it.
// No DOM.
import { noPulses } from './ppsts.js?v=19';
import { driftFit } from './readings.js?v=3';
import { createRealDevice } from './realdev.js?v=136';
import { maidenhead } from './astro-fw.js?v=91';

// ---------------------------------------------------------------- session
/// A session is one clock from its connection on. A real one fills `S` through realdev.js. A simulated one does it here,
/// with the same code: the lines that it sends over USB (emu-driver.js) go through a real clock's parser.
/// `history`: so many seconds before the start come with it, so that the charts have something to show.
export function createSession({ history = 1560 } = {}) {
  const obs = { lat: 51.4779, lon: -0.0015, alt: 46.0 };   // Royal Observatory Greenwich (WGS84 prime meridian) — one default across the app

  const S = {
    obs, obsUserSet: false, connected: false, rebooting: false,
    source: null,              // whose lines these are: 'simulation' or 'clock'. It stays after the end, with the lines.
    ended: null,               // what the last session left for the downloads, while no other has begun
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
      S.source = 'simulation'; S.ended = null; S.connected = true; begun = false;
      S.t0 = Math.floor(Date.now() / 1000); S.ttff = null;
    },
    disconnect() { S.connected = false; S.rebooting = false; usb.replayEnd(); },
    reboot() {
      S.rebooting = true;
      setTimeout(() => { S.rebooting = false; }, 2600);
    },
    log,
    // ---- exports ----
    // One source in each file, and nothing in the place of a value that the receiver did not give. `S` is the session
    // that runs, or the one that has ended (S.ended).
    toCSV(S = this.S) {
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
    toGPX(S = this.S) {
      const pts = S.posHist.filter((_, i) => i % 5 === 0).map((p) =>
        `      <trkpt lat="${p.lat.toFixed(7)}" lon="${p.lon.toFixed(7)}">${p.alt == null ? '' : `<ele>${p.alt.toFixed(1)}</ele>`}<time>${new Date(p.t * 1000).toISOString()}</time></trkpt>`).join('\n');
      return `<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" creator="PCC Web"><trk><name>PCC ${S.source || 'session'}</name><trkseg>\n${pts}\n</trkseg></trk></gpx>`;
    },
    toJSON(S = this.S) {
      const round1 = (v) => (v == null ? null : +v.toFixed(1)), { obs } = S;
      return JSON.stringify({
        source: S.source,
        session: { started: S.t0 ? new Date(S.t0 * 1000).toISOString() : null, observer: obs, grid: maidenhead(obs.lat, obs.lon) },
        stats: { passes: S.passes, observations: S.obsCount, peakEl: +S.peakEl.toFixed(1), fixes: S.posHist.length },
        pps: { samples: S.pps.samples.length, jitterSeries: S.pps.list.length, fit: driftFit(S.pps.samples) },
        satellites: S.sats.filter((s) => s.visible).map((s) => ({ id: s.key, az: round1(s.az), el: round1(s.el), cn0: round1(s.cn0), used: s.used })),
      }, null, 2);
    },
    toNMEA(S = this.S) { return S.nmeaLog.filter((l) => l.dir === 'rx' && l.text[0] === '$').map((l) => l.text).join('\n'); },
    // Satellite history CSV — the sky views' own buffers exported: trails (az/el @ 30 s/pt) joined
    // with the C/N0 sample nearest each point (cn0Hist @ 1 s/pt; blank if none within 15 s — the
    // two histories have different retention, so either can outlive the other). Rows grouped by
    // satellite, chronological within each. 'used' exists only in the live snapshot, not in the
    // per-point history, so it is omitted rather than back-filled from the present.
    toSatCSV(S = this.S) {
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
