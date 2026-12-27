// realdev.js — bridge a REAL Precision Clock Mk IV (Web Serial) into the same
// session-state object the UI rooms read from the simulator. A physical device
// then drives the identical views (polar sky, globe, signal bars, fix panel,
// NMEA log) with no room-side changes.
//
// The contract is deliberately narrow: we write into `session.S` using the
// EXACT item shapes the sim produces (see sim.js satSnapshot / tick), so every
// consumer — charts.js drawSky/drawGlobe/drawCn0Elev, app-controller bar rows,
// the fix panel — keeps working unmodified. We do NOT touch the clock face here
// (Tier-1 time mirroring is the app-controller's job); we only stash the device
// UTC epoch in `S.deviceTimeMs` for it to pick up.
//
// Chromium only (Web Serial). Gate the connect button on isSupported().

import { Clock, BridgeClock } from './serial.js?v=30';
import { ClockSession } from './clock-session.js?v=3';
import { fromBytes, toBytes } from './clock-settings.js?v=6';
import { parseGGA, parseRMC, parseGSA, sentenceOK, Satellites } from './nmea.js?v=5';
import { parsePMTXTS, parsePMTXTC, centrePhase, foldPhase1ms, noPulses } from './ppsts.js?v=20';
import { parsePMSTAR, parsePMADEV, parsePMBRIT } from './pmext.mjs?v=2';
import { groundPoint } from './satpass.js?v=4';

// What a satellite of each system carries in S.sats: the rooms colour, count and filter by it. QZSS has no colour of its
// own: it is over Asia and the Pacific, and a neutral one says enough.
const TAGS = {
    G: { constId: 'G', tok: 'gps', talker: 'GP', sysId: 1 }, // GPS
    R: { constId: 'R', tok: 'glo', talker: 'GL', sysId: 2 }, // GLONASS
    E: { constId: 'E', tok: 'gal', talker: 'GA', sysId: 3 }, // Galileo
    C: { constId: 'C', tok: 'bds', talker: 'GB', sysId: 4 }, // BeiDou
    J: { constId: 'J', tok: 'txt2', talker: 'GQ', sysId: 5 }, // QZSS
};
const PASS_GAP_MS = 1800e3;    // out of view for this long, and the next time is a new pass

// A tiny IndexedDB cell for the picked CLOCK-drive handle (FileSystemHandle objects survive a reload only
// in IndexedDB — localStorage can't hold them). One store, one key; resolves null where IndexedDB is absent.
function handleCell(mode, fn) {
    return new Promise((resolve, reject) => {
        if (typeof indexedDB === 'undefined') { resolve(null); return; }
        let req;
        try { req = indexedDB.open('pcc_handles', 1); } catch (e) { resolve(null); return; }
        req.onupgradeneeded = () => req.result.createObjectStore('h');
        req.onerror = () => reject(req.error);
        req.onsuccess = () => {
            const db = req.result;
            let out = null;
            try {
                const tx = db.transaction('h', mode);
                const r = fn(tx.objectStore('h'));
                tx.oncomplete = () => { db.close(); resolve(r && 'result' in r ? r.result : out); };
                tx.onerror = () => { db.close(); reject(tx.error); };
            } catch (e) { db.close(); reject(e); }
        };
    });
}

export function createRealDevice(session, opts = {}) {
    const S = session.S;
    let clock = null;
    let visit = null;             // what this connection changed on the clock (clock-session.js)
    let lost = null;              // the visit that ended with a lost connection, until goesOn() has looked at the next one
    let attempt = 0;              // connect() and disconnect() count it up: an attempt that is not the last one stops
    let visitTimer = null;        // asks for the messages that do not come by themselves
    let usbIds = null;            // the USB IDs of the last Web Serial clock: how a lost one is found again
    let onDrop = null;            // (why): the clock went away without a DISCONNECT
    // REPLAY (opts.replay): an instance with no transport that REVIEW feeds recorded lines through. It
    // runs on the recording's clock: every wall-clock read below is now(), which a replay sets to the
    // stamp of the line it is feeding. A past moment then goes through the exact live path.
    const replay = !!opts.replay;
    let counts = !replay;         // the session's own time and counters run (in a recording: no)
    let vNow = 0;
    const now = replay ? () => vNow : () => Date.now();
    let onTraffic = null;   // (ms, text, tx): every line in and command out, as it happens (the browser recorder)

    const sky = new Satellites();     // the receiver's list and the ones it uses
    const inView = new Map();         // satellite → { at, heard }: its way over the sky, for the SESSION panel
    let ggaUsed = null;               // GGA's own number of used satellites (12 at most)

    const gtrailLast = new Map(); // sat.key → last wall-clock ms a ground-trail point was appended
    const trailLast = new Map();  // sat.key → last wall-clock ms a polar az/el trail point was appended
    let ingesting = false;        // are we CONSUMING this transport? (set on connect, cleared on every leave)
    let held = false;             // REVIEW holds S at the playhead: lines still reach the RX watchdog, not S
    let heldLog = [];             // ...and wait here for the monitor, which shows the replay meanwhile
    let clearOnRelease = false;   // the clock left during REVIEW: its buffers go once REVIEW lets go of S
    let obsSeeded = false;        // adopt the device's own fix as the observer once per connection
    let obsAtConnect = null;      // pre-connect observer, restored on disconnect
    let lastHistT = 0;            // last whole-second we sampled POSITION/DOP/continuity history
    let lastRxT = 0;              // uwTick-equivalent: last time ANY line arrived (RX-staleness watchdog)
    let lookedT = 0, wokeT = 0;   // the watchdog's last look, and the look that followed a time the page did not run
    let rxSeq = 0;                // monotonic id per rx line — survives the 420 front-trim (see log())

    /// Push one line into S.nmeaLog with the sim's item shape, capped like sim.
    /// Each item carries a MONOTONIC `seq`: the log is front-trimmed at 420, so any
    /// consumer that tracks "new sentences since" by absolute array index silently
    /// breaks once the cap is hit (this froze the emulator clock ~40 s after connect).
    /// `seq` survives the splice, so the drive loop can advance reliably.
    function log(text, err, dir = 'rx') {
        const L = held ? heldLog : S.nmeaLog;
        L.push({ t: now(), dir, text, err: !!err, seq: ++rxSeq });
        if (L.length > 420) L.splice(0, L.length - 420);
    }

    /// Tear down all real-device telemetry so the app can fall to STANDBY (or a
    /// clean simulation) with no lingering real data. Shared by the explicit
    /// disconnect() and the physical-unplug status edge.
    function clearRealBuffers() {
        ingesting = false;   // stop consuming: no leave-path may keep refilling telemetry behind our back
        S.real = false;
        S.connected = false;
        // REVIEW holds S: its buffers are the replay's now. Clear the live ones when REVIEW gives S back.
        if (held) { clearOnRelease = true; return; }
        wipeTelemetry();
    }
    /// The session is over and the rooms are empty at once. What it measured stays for the downloads, until the next one begins.
    function endSession() {
        if (S.t0 != null) S.ended = { ...S, obs: { ...S.obs }, posHist: [...S.posHist], dopHist: [...S.dopHist], fixHist: [...S.fixHist], trails: new Map(S.trails), cn0Hist: new Map(S.cn0Hist), nmeaLog: [...S.nmeaLog] };
        freshTelemetry();
        S.t0 = null;
    }
    function wipeTelemetry() {
        endSession();
        // Restore the observer we adopted from the device fix back to whatever it
        // was before connecting, so the sim resumes from the honest default.
        if (obsAtConnect) { S.obs.lat = obsAtConnect.lat; S.obs.lon = obsAtConnect.lon; S.obsUserSet = !!obsAtConnect.userSet; obsAtConnect = null; }
        S.portLabel = '';
    }
    /// The clock went away by itself. Nothing is sent: the next one on that port is not ours to change.
    function drop(why) {
        if (visit && (visit.pulse || !lost)) lost = visit;
        S.rebooting = false;
        clearRealBuffers();
        letGo();
        log(`[serial] ${why}`, true);
        if (onDrop) onDrop(why);
    }

    /// S.sats from the receiver's list. What it left empty is null: a signal, a direction, whether it is used.
    /// `report`: a new list has come at this moment, so its readings go into the histories too.
    /// `S.viewed`: how many are in view, or null while the receiver has sent no list.
    function showSky(t, report) {
        S.sats = sky.list(t).map((s) => {
            // GSV has no sub-point: it is worked out from the direction, the system's usual height and the observer
            // (S.obs, which GGA keeps right). Without a direction, or before the first fix, it is NaN, and the globe
            // leaves the satellite out.
            const sp = s.el > 0 && (obsSeeded || S.obsUserSet) ? groundPoint(s.key, s.az, s.el, S.obs) : null;
            const sat = {
                key: s.key, ...TAGS[s.system.prefix], prn: s.prn, az: s.az, el: s.el, cn0: s.snr, used: s.used,
                visible: s.el == null ? s.snr != null : s.el > 0,
                geo: sp ? { lat: sp.lat, lon: sp.lon } : { lat: NaN, lon: NaN },
            };
            if (report && s.at === t && sat.visible) remember(sat, t);
            return sat;
        });
        S.viewed = sky.listed(t) ? S.sats.filter((x) => x.visible).length : null;
    }
    /// A new reading of a satellite in view goes into the histories: the ground track and the way over the sky one
    /// point every 30 s, the C/N0 each time, and the SESSION numbers. Those count what was received: a satellite that the
    /// receiver knows only from the almanac is no observation.
    function remember(sat, t) {
        const ts = Math.floor(t / 1000), { key, az, el, cn0 } = sat;
        const add = (map, point, keep) => { let h = map.get(key); if (!h) map.set(key, h = []); h.push(point); if (h.length > keep) h.shift(); };
        const due = (last) => { if (t - (last.get(key) || 0) < 30000) return false; last.set(key, t); return true; };
        if (el > 0) {
            if (Number.isFinite(sat.geo.lat) && due(gtrailLast)) add(S.gtrails, { lat: sat.geo.lat, lon: sat.geo.lon, t: ts }, 180);
            if (due(trailLast)) add(S.trails, { t: ts, az, el, cn0 }, 180);       // 90 min
        }
        let pass = inView.get(key);
        if (!pass || t - pass.at > PASS_GAP_MS) inView.set(key, pass = { heard: false });
        pass.at = t;
        if (cn0 == null) return;
        if (S.cn0Hist.get(key)?.at(-1)?.t !== ts) add(S.cn0Hist, { t: ts, v: cn0 }, 3600);   // an hour or more: the longest live WINDOW
        S.obsCount += 1;
        if (!pass.heard) { pass.heard = true; S.passes += 1; }
        if (el > 0) { S.peakEl = Math.max(S.peakEl, el); S.bins.add(Math.floor(az / 10) + ':' + Math.floor(el / 10)); }
    }
    /// How long the clock took to its first fix, from the connection. It is only known when the clock came without one.
    let firstFix = null;              // null: no GGA yet; 'none': it had no fix; 'done'
    function timeFirstFix() {
        if (S.fix.valid && firstFix === 'none') S.ttff = Math.round(now() / 1000 - S.t0);
        if (firstFix !== 'done') firstFix = S.fix.valid ? 'done' : 'none';
    }
    /// 2D or 3D, and how many satellites are used: GSA says it. Without it the kind is not known (null), and the number
    /// is GGA's. GGA has room for 12, GSA for 12 of each system, so the larger number is the right one. null: neither says it.
    function solution(t) {
        const u = sky.used(t);
        S.fix.type = !S.fix.valid ? 0 : u && u.type > 1 ? u.type : null;
        S.fix.sats = !S.fix.valid ? 0 : Math.max(ggaUsed ?? 0, u ? u.used.size : 0) || ggaUsed;
    }
    /// The last second of the histories. The receiver names the satellites and the DOP of a second after its GGA, so the
    /// second is complete when they have come.
    function thisSecond() {
        const { type, sats, hdop, pdop, vdop } = S.fix;
        Object.assign(S.fixHist.at(-1) ?? {}, { type, sats }); Object.assign(S.dopHist.at(-1) ?? {}, { h: hdop, p: pdop, v: vdop });
    }

    // ---- $PMTXTS → S.pps: the clock sends one for each pulse of the receiver (`pps = on`), and none without a pulse.
    let ppsLastSeq = null;
    let lastCal = null;                  // when the clock last calibrated its 32 kHz crystal (its own seconds)

    function ingestPMTXTS(text) {
        const r = parsePMTXTS(text);
        if (!r) return false;              // not a $PMTXTS line
        if (!r.checksumOK) return true;    // it is one, but corrupt — logged, not applied
        const P = S.pps;
        // History timestamps are in WHOLE SECONDS across the app (sim tick floors
        // ms→s; the charts compare against a seconds `now` and a seconds span).
        const ts = Math.floor(now() / 1000);

        // missed edges: only count small forward jumps (a reboot/reorder just resyncs)
        if (ppsLastSeq !== null) {
            const d = r.seq - ppsLastSeq;
            if (d > 1 && d < 256) P.dropped += d - 1;
        }
        ppsLastSeq = r.seq;
        P.seq = r.seq;
        P.temp = r.temp; P.calerr = r.calerr;
        // The die temperature comes every second: keep one of ten.
        if (!P.tempT || ts - P.tempT >= 10) {
            P.tempHist.push({ t: ts, temp: r.temp });
            if (P.tempHist.length > 360) P.tempHist.shift();
            P.tempT = ts;
        }

        // The error of the 32 kHz crystal: one value for each calibration, also when it is the same as before. The
        // clock sends the last one's result with its age. After a start the result is 0 until the first is done.
        const calibrated = r.epoch - r.sincecal;
        if (lastCal === null ? r.calerr !== 0 : calibrated > lastCal) {
            P.ppm = r.ppm;
            P.samples.push({ t: ts - r.sincecal, temp: r.temp, ppm: r.ppm });
            if (P.samples.length > 1500) P.samples.shift();   // a day of them
        }
        lastCal = P.calibrated = calibrated;

        // The receiver can send pulses before it knows the time. The clock does not set itself by those.
        if (!r.valid) return true;
        P.lastEdge = ts;

        // phase jitter series (µs), centred about the second boundary like the sim's `us` — then
        // fold the 1 ms ms-attribution race (subms vs SysTick cascade, see foldPhase1ms) so the
        // chart shows the CLOCK, not the race. Folds are counted and surfaced in the Timing banner
        // rather than healed silently.
        const usRaw = centrePhase(r.phaseMs) * 1000;
        const us = foldPhase1ms(usRaw, P.phaseRef);
        if (us !== usRaw) P.msFolds = (P.msFolds || 0) + 1;
        P.phaseRef = us;
        P.list.push({ t: ts, us });
        if (P.list.length > 1800) P.list.shift();
        return true;
    }

    /// Route one raw serial line into session state.
    function ingestLine(line) {
        const text = String(line).trim();
        if (!text) return;
        // pccd's word on a command of this tab. It is no line of the clock, so the watchdog below does not count it.
        const said = /^pccd:command (not-sent|sent-again) (.+)$/.exec(text);
        if (said) {
            if (said[1] === 'not-sent') log(`${said[2]} not sent. pccd cannot write to the clock.`, true, 'tx');
            else log(`pccd writes to the clock again. Commands not sent: ${said[2]}.`, false, 'tx');
            return;
        }
        // Only a line that begins $G is from the GPS module, and only that one has its checksum tested here. Its values
        // are read below under the same condition.
        const fromGnss = text[0] === '$' && text[1] === 'G', damaged = fromGnss && !sentenceOK(text);
        log(text, damaged);   // the monitor always shows raw traffic — that part is honest either way
        // Telemetry only flows while we are actually CONSUMING a real device. The bridge WebSocket can
        // outlive real-device mode (checkRxStale drops us to Standby while pccd keeps its socket up), and
        // an unguarded ingest would then refill S.pps / S.fix / S.sats the moment the stream resumed —
        // behind a STANDBY chip. That is precisely the fake-data-in-Standby the three-state model forbids.
        if (!ingesting) return;
        // RX-staleness watchdog: over the pccd bridge an unplug on the daemon HOST
        // does NOT close the browser WebSocket (pccd just retries the serial port),
        // so ws.onclose never fires and the app stays CONNECTED on frozen telemetry.
        // Stamp every arriving line; onTick flips to a no-signal state if this ages out.
        lastRxT = now();
        if (damaged) return;
        const news = fromGnss ? sky.push(text, lastRxT) : null;
        if (held) return;   // REVIEW owns S: the clock is still alive (watchdog stamped), its telemetry waits
        S.lastRxT = lastRxT;
        if (news === 'used') { solution(lastRxT); if (lastHistT === Math.floor(lastRxT / 1000)) thisSecond(); }
        if (news) showSky(lastRxT, news === 'list');

        // GGA — position + fix quality → S.fix
        if (/GGA/.test(text) && fromGnss) {
            const g = parseGGA(text);
            if (g) {
                if (Number.isFinite(g.fix) && g.fix > 0 &&
                    Number.isFinite(g.lat) && Number.isFinite(g.lon)) {
                    S.fix.valid = true;
                    // FIX AGE freshness stamp. Without this the header/CONNECTION
                    // age readouts (which render `S.fix.valid && S.fixAgeT ? … : '—'`)
                    // are dead on a live clock — S.fixAgeT was only ever set by the
                    // simulator, so a real device showed '—' forever and could inherit
                    // a prior sim's timestamp. Stamp it here, exactly as sim.tick does.
                    S.fixAgeT = now();
                    S.fix.lat = g.lat;
                    S.fix.lon = g.lon;
                    S.fix.alt = g.altitudeM;
                    S.fix.hdop = g.hdop;
                    ggaUsed = g.satsUsed;
                    // Where the satellites are overhead is worked out from S.obs, and the globe marks it. The first fix of
                    // a connection sets it. Only the first, so that the noise of the receiver does not clear the trails,
                    // and not when it is within about 10 m already.
                    if (!obsSeeded && !S.obsUserSet) {
                        obsSeeded = true;
                        if (Math.abs(g.lat - S.obs.lat) > 1e-4 || Math.abs(g.lon - S.obs.lon) > 1e-4) {
                            S.obs.lat = g.lat; S.obs.lon = g.lon;
                            S.gtrails.clear(); S.trails.clear(); gtrailLast.clear(); trailLast.clear();
                            if (Array.isArray(S.posHist)) S.posHist.length = 0;
                        }
                    }
                } else {
                    Object.assign(S.fix, { valid: false, hdop: null, pdop: null, vdop: null });     // fix === 0: no position, and no precision of one
                }
                solution(lastRxT);
                if (counts) timeFirstFix();
                // Sample POSITION-scatter / DOP / continuity history once per whole
                // second (GGA is ~1 Hz; guard against faster emitters), mirroring
                // sim.tick so the POSITION room populates on hardware. ENU east/north
                // are metres of the fix off the observer origin (the inverse of the
                // sim's forward projection) — the scatter then shows GPS wander about
                // S.obs. PDOP/VDOP come from GSA (below); HDOP from GGA.
                const tSec = Math.floor(now() / 1000);
                if (tSec !== lastHistT) {
                    lastHistT = tSec;
                    if (S.fix.valid && Array.isArray(S.posHist)) {
                        const cosLat = Math.cos(S.obs.lat * Math.PI / 180);
                        const e = (S.fix.lon - S.obs.lon) * 111320 * cosLat;
                        const n = (S.fix.lat - S.obs.lat) * 111320;
                        S.posHist.push({ t: tSec, e, n, lat: S.fix.lat, lon: S.fix.lon, alt: S.fix.alt });
                        if (S.posHist.length > 3600) S.posHist.shift();
                    }
                    if (Array.isArray(S.dopHist)) {
                        S.dopHist.push({ t: tSec, h: S.fix.hdop, p: S.fix.pdop, v: S.fix.vdop });
                        if (S.dopHist.length > 3600) S.dopHist.shift();
                    }
                    if (Array.isArray(S.fixHist)) {
                        S.fixHist.push({ t: tSec, type: S.fix.type, sats: S.fix.sats });
                        if (S.fixHist.length > 3600) S.fixHist.shift();
                    }
                }
            }
            return;
        }

        // GSA — DOP + solution PRNs. Fills PDOP/VDOP that GGA lacks (HDOP is in
        // both); the per-second DOP history above reads these back. Emitted by
        // u-blox by default; if the module is configured silent, PDOP/VDOP simply
        // stay null and the DOP chart shows only the HDOP trace from GGA.
        if (/GSA/.test(text) && fromGnss) {
            const a = parseGSA(text);
            if (a && a.fixType > 1) {                      // without a fix the receiver writes 99.99 for each
                if (Number.isFinite(a.pdop)) S.fix.pdop = a.pdop;
                if (Number.isFinite(a.vdop)) S.fix.vdop = a.vdop;
                if (Number.isFinite(a.hdop)) S.fix.hdop = a.hdop;
            }
            return;
        }

        // RMC — authoritative UTC date+time. Stash the epoch for the clock-face
        // mirror; do NOT drive the face from here.
        if (/RMC/.test(text) && fromGnss) {
            const r = parseRMC(text);
            if (r && r.active && r.utc instanceof Date && Number.isFinite(r.utc.getTime())) {
                S.deviceTimeMs = r.utc.getTime();
                S.deviceTimeAtHost = now(); // host clock when this device second landed → for the time mirror
            }
            return;
        }

        if (/GSV/.test(text) && fromGnss) return;     // the satellites: `sky` has it

        // $PMTXTS — per-PPS timing record → S.pps (drives the Timing room)
        if (text.startsWith('$PMTXTS,')) {
            ingestPMTXTS(text);
            return;
        }

        // $PMTXTC — the firmware's learned tempcomp model (reply to "tc_dump = on") → S.tc.
        // Two checksummed sentences: H (system-clock HSE model) and L (battery-RTC LSE model).
        if (text.startsWith('$PMTXTC,')) {
            const r = parsePMTXTC(text);
            if (r && r.checksumOK) {
                const tc = (S.tc = S.tc || { hse: null, lse: null, state: '', die: null, at: 0 });
                if (r.kind === 'H') tc.hse = { n: r.n, tmin: r.tmin, tmax: r.tmax, b: r.b, c: r.c, valid: r.valid };
                else tc.lse = { n: r.n, a: r.a, b: r.b, c: r.c, valid: r.valid };
                tc.at = Math.floor(now() / 1000);
            }
            return;
        }

        // $PMSTAR — MODE_STAR's next-meridian-transit list (requires STARS.BIN on the CLOCK drive). Latest sentence wins: the firmware re-emits the whole re-sorted
        // list, so there is no history to keep. `at` timestamps the receive second so
        // the NEXT TRANSITS readout can age the countdowns between emissions.
        if (text.startsWith('$PMSTAR,')) {
            const r = parsePMSTAR(text);
            if (r) S.star = { ...r, at: Math.floor(now() / 1000) };
            return;
        }

        // $PMADEV and $PMHDEV: how steady the crystal is over each span of time (the Allan deviation, and the Hadamard
        // deviation, which a steady drift leaves alone). TIMING charts the latest of each kind.
        if (text.startsWith('$PMADEV,') || text.startsWith('$PMHDEV,')) {
            const r = parsePMADEV(text);
            if (r) {
                const sb = (S.stab = S.stab || { adev: null, hdev: null, hist: [], at: 0 });
                sb[r.kind] = r;
                sb.hist.push(r);
                if (sb.hist.length > 64) sb.hist.shift();
                sb.at = Math.floor(now() / 1000);
            }
            return;
        }

        // $PMBRIT — the auto-dimmer's operating point, once a second (reply to "brightness_report = on"):
        // the ambient code the sensor read, the rail it chose on the BS scale, what chose it (A auto ·
        // M manual · S standby), and the balance values that follow the rail. Latest wins; `at` (ms)
        // lets readers drop it once the stream stops, so a silent clock never shows a frozen rail.
        if (text.startsWith('$PMBRIT,')) {
            const r = parsePMBRIT(text);
            if (r) S.bright = { ...r, at: now() };
            return;
        }

        // tc_dump's human header carries the learn-state letter (A applying · F frozen · L learning ·
        // S seeded · - idle) and the observed die range — the only place the firmware reports them.
        if (text.startsWith('# tempcomp:')) {
            const m = text.match(/die (-?\d+)\.\.(-?\d+) C, state (\S)/);
            if (m) {
                const tc = (S.tc = S.tc || { hse: null, lse: null, state: '', die: null, at: 0 });
                tc.die = [+m[1], +m[2]];
                tc.state = m[3];
                tc.at = Math.floor(now() / 1000);
            }
            return;
        }
        // The next line of it: the temperature about which both models are given.
        if (S.tc && /^tc_t0 = -?\d+$/.test(text)) { S.tc.t0 = +text.slice(8); return; }
        // And its last two: how far the processor's crystal is off, as measured against GPS, and how much it wanders. The
        // digits that stay lit without GPS rest on both.
        if (S.tc && text.startsWith('# freq_hold: ')) { const m = text.match(/: ([+-]\d+\.\d+) ppm/); S.tc.offset = m ? +m[1] : null; return; }
        if (S.tc && text.startsWith('# fade: ')) { const m = text.match(/wander (\d+) e-12\/rt-s \(\w+, (\d+) windows\)/); S.tc.wander = m ? { level: +m[1], windows: +m[2] } : null; return; }

        // Everything else ($PMTX ACKs, boot banners, plain text): logged only.
    }

    /// Nothing is known of the clock yet and nothing is counted: how every connection begins.
    function freshStart() {
        S.sats = []; S.viewed = null; sky.clear(); inView.clear();
        Object.assign(S.fix, { valid: false, type: 0, sats: 0, alt: null, hdop: null, pdop: null, vdop: null });
        S.passes = 0; S.obsCount = 0; S.peakEl = 0;
        if (S.bins && S.bins.clear) S.bins.clear();
        S.ttff = null; firstFix = null; ggaUsed = null;
        obsSeeded = false;
        S.deviceTimeMs = 0;             // no device time until an RMC lands
        ppsLastSeq = null; lastCal = null;
        S.tc = null;   // learned model belongs to ONE device — never show a previous clock's
        S.star = null; // same rule for the transit list and stability ladders: they arrive
        S.stab = null; // fresh from THIS device or not at all
        S.bright = null;
        S.fixAgeT = 0; // no fix seen yet this session — FIX AGE dashes until a valid GGA lands
        S.lastRxT = 0; lastRxT = 0;   // watchdog clock starts when the first line arrives
        lookedT = 0; wokeT = 0;
    }
    /// ...and with every history empty. connect(), a replay's start and a simulation's share it.
    function freshTelemetry() {
        freshStart();
        S.gtrails.clear(); S.trails.clear(); gtrailLast.clear(); trailLast.clear();
        if (S.cn0Hist && S.cn0Hist.clear) S.cn0Hist.clear();
        if (Array.isArray(S.posHist)) S.posHist.length = 0;
        if (Array.isArray(S.dopHist)) S.dopHist.length = 0;
        if (Array.isArray(S.fixHist)) S.fixHist.length = 0;
        lastHistT = 0;
        S.pps = noPulses();
    }

    function stopAsking() { clearInterval(visitTimer); visitTimer = null; }
    /// Let the transport go. `last` are the commands to send first; none for a clock that is gone.
    async function letGo(last = []) {
        stopAsking();
        const c = clock;
        clock = null; visit = null;
        try { await c?.disconnect(last); } catch { /* leaving anyway */ }
    }

    return {
        // Web Serial (Chromium) OR any browser when the pccd bridge can carry the connection.
        isSupported() { return Clock.isSupported() || BridgeClock.isSupported(); },
        // Which transport carries the clock right now: 'bridge' (pccd), 'serial' (Web Serial), or null.
        transport() { return clock ? (clock instanceof BridgeClock ? 'bridge' : 'serial') : null; },

        // Is the pccd daemon running? Resolves its /health JSON ({pccd, version, device, chrony})
        // or null. The app polls this for the Connection room's live BRIDGE row.
        detectBridge() { return BridgeClock.detect(); },
        bridgeHasClock(health) { return BridgeClock.hasClock(health); },
        /// The clock's own settings are known (clock-settings.js readSettings), so leaving puts back what they say.
        settingsRead(settings) { if (visit) visit.startsWith(settings); },
        /// Is a clock that this visit used before plugged in again (Web Serial)?
        async knownPortReady() { return !!(await Clock.knownPort(usbIds)); },
        updateBridge(onLine) { return BridgeClock.selfUpdate(onLine); },   // pccd self-update (tarball installs)
        refreshBridgeApp(onLine) { return BridgeClock.refreshApp(onLine); },// pull the latest web app from Pages (no relaunch)
        fetchBridgeHistory(params) { return BridgeClock.fetchHistory(params); },   // flight-recorder readout
        fetchBridgeRaw(n) { return BridgeClock.fetchRaw(n); },                       // pre-gate raw samples (SIGNAL PATH real source)
        fetchBridgeStream(from, to) { return BridgeClock.fetchStream(from, to); },   // the full stream (REVIEW's replay)
        bridgeUrl(path) { return BridgeClock.url(path); },

        // RX-staleness watchdog (bridge parity). The direct Web Serial transport detects an unplug
        // two ways (navigator.serial 'disconnect' + readLoop end). The bridge transport only reacts
        // to ws.onclose — so when the clock is unplugged from the pccd HOST, pccd keeps the browser
        // socket open and silently retries the port, the line stream just stops, and the app would
        // sit CONNECTED forever on frozen telemetry. Called each app tick: if a live device has sent
        // nothing for STALE_MS, mirror the physical-unplug teardown (drop to Standby; the app comes
        // back when the clock does). Self-guards, so it's harmless on the direct path — a genuinely
        // dead direct device deserves the same treatment.
        checkRxStale(nowMs = Date.now()) {
            // The app looks once a second. A longer gap means that the page did not run: the computer slept. Nothing
            // arrived in that time, and the clock is not gone for it. The 8 s count from this look. Once for each
            // silence: the page of a tab in the background is run about once a minute, and that is no sleep.
            if (lookedT && nowMs - lookedT > 4000 && wokeT <= lastRxT) wokeT = nowMs;
            lookedT = nowMs;
            if (!S.real || !S.connected || !lastRxT) return false;
            if (nowMs - Math.max(lastRxT, wokeT) <= 8000) return false;
            // The TRANSPORT goes too. The bridge socket does NOT close when the clock unplugs at the daemon host
            // (pccd just retries the port), so leaving it attached means the instant that stream resumes it quietly
            // refills the rooms while the app still says STANDBY. The app connects again (reconnect.js) when pccd
            // has the clock back.
            drop('no data for 8 s. The clock is gone from the pccd host.');
            return true;
        },

        /// Called with the reason when the clock goes away by itself (unplugged, restarted, pccd gone).
        setDropHandler(fn) { onDrop = typeof fn === 'function' ? fn : null; },

        /// Connect. `quiet` is an attempt nobody clicked for: it needs a clock that is there, opens no
        /// picker, and rejects with .noClock otherwise.
        async connect({ quiet = false } = {}) {
            const turn = ++attempt, stop = () => { if (turn !== attempt) throw Object.assign(new Error('given up'), { left: true }); };
            // Transport: if the pccd bridge daemon is running it OWNS the serial port (and is
            // feeding chrony), so direct Web Serial would fail anyway — auto-prefer the bridge.
            // No daemon -> the classic Web Serial picker. Same Clock surface either way.
            const bridge = await BridgeClock.detect();
            if (!bridge && !Clock.isSupported())
                throw new Error('No transport: this browser lacks Web Serial and the pccd bridge is not running. Start pccd, or use Chrome/Edge.');
            const before = S.nmeaLog.at(-1);
            const known = quiet && !bridge ? await Clock.knownPort(usbIds) : null;
            stop();
            if (bridge ? !BridgeClock.hasClock(bridge) : (quiet && !known))
                throw Object.assign(new Error(bridge ? 'pccd is running and finds no clock. Check the USB cable.' : 'no clock on USB'), { noClock: true });
            clock = bridge ? new BridgeClock() : new Clock();
            const me = clock, v = visit = new ClockSession();
            ingesting = true;   // consume from the first sentence (S.real is only set at the end of connect())
            // A clock that the app has let go says nothing more in here.
            clock.addEventListener('line', (e) => { if (clock !== me) return; v.line(e.detail); if (onTraffic) onTraffic(Date.now(), e.detail, false); this.ingestLine(e.detail); });
            clock.addEventListener('tx', (e) => { v.sent(e.detail); if (onTraffic) onTraffic(Date.now(), e.detail, true); });
            clock.addEventListener('status', (e) => {
                const d = e.detail || {};
                if (clock !== me) return;
                if (d.connected) { S.connected = true; if (d.message) log(`[serial] ${d.message}`); return; }
                clock = null;                // unplugged, or restarted: this transport has closed itself
                drop(d.message || 'connection lost');
            });
            clock.addEventListener('error', (e) => {
                const msg = e.detail && e.detail.message ? e.detail.message : String(e.detail);
                log(`[serial error] ${msg}`, true);
            });

            try {
                await me.connect(known);     // without a known port: the picker, which needs a click
                usbIds = me.port && me.port.getInfo ? me.port.getInfo() : usbIds;
                if (clock !== me) me.disconnect();   // it opened for nobody
                stop();
            } catch (e) {
                // Picker cancelled / bridge unreachable: `ingesting` was armed before the await, so undo it
                // (else a later stray line from a half-open transport would ingest into a non-connected app),
                // drop the transport, and rethrow for the caller's error handling.
                if (clock === me) { S.connected = false; ingesting = false; letGo(); }
                throw e;
            }
            // One-time answers: these change nothing on the clock. The messages that stream (NMEA, $PMTXTS,
            // $PMBRIT) are asked for below, and only when they do not come by themselves.
            clock.send('tc_dump = on'); // read back the learned tempcomp model → $PMTXTC → S.tc
            // $PMADEV/$PMHDEV are DUMP-ON-REQUEST (adev_dump=on), NOT streamed by MODE_ADEV — so ask, or
            // the σ_y(τ) chart never fills. The firmware's accumulator is already mature, so one reply
            // populates it; app-controller re-polls while the TIMING room is open.
            clock.send('adev_dump = on');   // → $PMADEV → S.stab.adev
            clock.send('hdev_dump = on');   // → $PMHDEV → S.stab.hdev
            const c = clock;
            visitTimer = setInterval(() => {
                if (v.restarted) drop('the clock starts again');     // it runs its own settings now, so the next visit is a new one
                else for (const cmd of v.needs()) c.send(cmd);
            }, 500);

            // Enter real-device mode. Clear any stale sim telemetry so the rooms
            // start from the device's honest state and fill in as sentences land.
            S.real = true;
            S.connected = true;
            // The monitor and the downloads hold the lines of one source: a simulation's go now.
            if (S.source !== 'clock') S.nmeaLog.splice(0, S.nmeaLog.indexOf(before) + 1);
            S.source = 'clock'; S.ended = null;
            freshTelemetry();
            S.t0 = Math.floor(Date.now() / 1000);
            // Allow one observer seed from the device's first fix; remember the current observer
            // (and whether it was a deliberate user pin) so disconnect() can restore it. Clearing
            // obsUserSet here is essential: without it a manual pin set earlier (e.g. in a prior
            // simulation) would block the real device's own fix from ever seeding the observer.
            obsAtConnect = { lat: S.obs.lat, lon: S.obs.lon, userSet: S.obsUserSet };
            S.obsUserSet = false;
            S.realConnectedAt = Date.now(); // to distinguish "still connecting" from "not a clock"
            S.portLabel = clock.describe(); // honest USB id — no invented cu.usbmodem path
        },

        /// Leave the clock, or stop an attempt to connect. S is free at once, before this resolves.
        async disconnect() {
            // The way back for what this visit changed, and nothing else. `pps = off` is never part of it: over
            // pccd, chrony takes the computer's time from that stream (a closed tab once cost 7 h of it).
            const last = visit ? visit.undo() : [];
            attempt++; lost = null;
            const gone = letGo(last);
            clearRealBuffers();
            await gone;
        },

        /// After a lost connection: is this the same visit going on, with a clock that ran all the time? Its first pulse
        /// says so, within a second or two. (A clock without $PMTXTS cannot say it.) Then this visit has the way back of
        /// the lost one too.
        async goesOn() {
            const v = visit, was = lost, until = Date.now() + 3000;
            if (!v || !was) return false;
            while (visit === v && !v.pulse && was.pulse && Date.now() < until) await new Promise((r) => setTimeout(r, 50));
            if (visit !== v) return false;
            lost = null;
            if (!v.follows(was)) return false;
            v.goesOnFrom(was);
            return true;
        },

        ingestLine,
        beginIngest() { ingesting = true; },   // take lines without a transport (tests)
        // REVIEW rebuilds S from a recording; while it does, a connected clock's lines must not write into
        // that frame (live GSV replaced the reviewed sky; live fixes joined a week-old position history).
        setHold(v) {
            held = !!v;
            if (held) return;
            // Back to live: the clock left meanwhile → its buffers go now; else the traffic that came in
            // during REVIEW joins the monitor and the RX clock catches up.
            if (clearOnRelease) { clearOnRelease = false; heldLog = []; wipeTelemetry(); return; }
            ppsLastSeq = null;      // the pulses that came meanwhile were not dropped
            if (heldLog.length) { S.nmeaLog.push(...heldLog); if (S.nmeaLog.length > 420) S.nmeaLog.splice(0, S.nmeaLog.length - 420); heldLog = []; }
            if (lastRxT) { S.lastRxT = lastRxT; showSky(now(), false); }
        },
        // The browser recorder's tap: fn(ms, text, tx) for every line received and command sent.
        setTrafficTap(fn) { onTraffic = typeof fn === 'function' ? fn : null; },

        // ---- REPLAY: recorded lines through this ingest, on the recording's clock (opts.replay) ----
        // replayBegin starts a fresh frame at `ms`, the way a connect does; replayLine feeds one recorded
        // line (tx: a command written to the clock, shown in the monitor only); replayTo advances the
        // clock with no line.
        replayBegin(ms) {
            vNow = ms; ingesting = true;
            freshTelemetry();
            S.t0 = Math.floor(ms / 1000);
            S.obsUserSet = false;   // like a connect: the recorded clock's first fix sets the observer
        },
        /// The session begins at `ms`, after the lines of an earlier time: the charts keep these, and the rest starts anew.
        replayStart(ms) {
            vNow = ms; counts = true;
            freshStart();
            const { list, samples, tempHist, tempT, phaseRef } = S.pps;
            S.pps = { ...noPulses(), list, samples, tempHist, tempT, phaseRef };
            S.t0 = Math.floor(ms / 1000);
        },
        /// Nothing more comes.
        replayEnd() { ingesting = false; endSession(); },
        replayLine(ms, text, tx) {
            vNow = ms;
            if (tx) { log(String(text).trim(), false, 'tx'); return; }
            ingestLine(text);
        },
        replayTo(ms) {
            if (ms > vNow) vNow = ms;
        },
        replayNow() { return vNow; },

        send(cmd) { clock && clock.send(cmd); },

        /// Read the device's config.txt via the File System Access API (the Mk IV
        /// mounts its QSPI flash as a drive; serial can't read config back). Must be
        /// called from a user gesture. Returns { name, text, fh } or throws/cancels.
        async readConfigFile() {
            if (typeof window === 'undefined' || !window.showOpenFilePicker) {
                throw new Error('File System Access API unavailable (Chromium + https/localhost only)');
            }
            const [fh] = await window.showOpenFilePicker({
                types: [{ description: 'Mk IV config.txt', accept: { 'text/plain': ['.txt', '.TXT'] } }],
                excludeAcceptAllOption: false, multiple: false,
            });
            // The handle too, so that the editor can write back to the same file.
            return { name: (await fh.getFile()).name, ...await this.readFile(fh), fh };
        },
        /// The text of a file, and how its bytes stand for it (clock-settings.js fromBytes).
        async readFile(fh) { return fromBytes(new Uint8Array(await (await fh.getFile()).arrayBuffer())); },

        /// Read the WHOLE CLOCK volume in one gesture: pick the drive root, get config.txt (text +
        /// mtime + writable handle) AND SETTINGS.BIN (the ≥v0.0.5 on-device menu-override store, if
        /// present) so the caller can reconstruct the clock's EFFECTIVE config, not just the
        /// baseline. The picked directory is remembered (IndexedDB) so the next connect can re-read it
        /// without the picker. Falls back to the single-file picker where showDirectoryPicker is
        /// missing — the result then simply carries no settings bytes.
        async readClockVolume() {
            if (typeof window !== 'undefined' && window.showDirectoryPicker) {
                const dir = await window.showDirectoryPicker({ id: 'pcc-clock' });
                const r = await this.readVolumeDir(dir);
                this.rememberClockVolume(dir).catch(() => {});   // best effort: a private window may refuse
                return r;
            }
            const r = await this.readConfigFile();
            return { ...r, mtime: null, settings: null, via: 'picker' };
        },
        /// The read itself, for a directory handle however it was obtained (picker or remembered).
        async readVolumeDir(dir) {
            let fh = null, file = null;
            for await (const [name, h] of dir.entries()) {
                if (h.kind === 'file' && /^config\.txt$/i.test(name)) { fh = h; break; }
            }
            if (!fh) throw new Error('No config.txt in that folder. Pick the CLOCK drive root.');
            file = await fh.getFile();
            let settings = null;
            try {
                for await (const [name, h] of dir.entries()) {
                    if (h.kind === 'file' && /^settings\.bin$/i.test(name)) {
                        settings = new Uint8Array(await (await h.getFile()).arrayBuffer());
                        break;
                    }
                }
            } catch (e) { /* stock firmware / older image: no SETTINGS.BIN — baseline only */ }
            return { name: file.name, ...await this.readFile(fh), fh, mtime: file.lastModified, settings, via: 'picker' };
        },
        /// Remember / recall the picked CLOCK-drive handle across reloads.
        rememberClockVolume(dir) { return handleCell('readwrite', (st) => st.put(dir, 'clock')); },
        recallClockVolume() { return handleCell('readonly', (st) => st.get('clock')).catch(() => null); },
        forgetClockVolume() { return handleCell('readwrite', (st) => st.delete('clock')).catch(() => null); },
        /// Re-read the remembered CLOCK drive. Without `ask` only a permission the browser still holds is
        /// used (Chromium keeps one across reloads for a while, and for good on a persistent grant), so the
        /// read needs no click; with `ask` (from a click) the permission is requested — one prompt, no
        /// picker. Resolves the readClockVolume shape; null when nothing is remembered or permission is
        /// not held; 'gone' when the remembered drive is no longer there. Throws on a real read failure.
        async reopenClockVolume(ask) {
            const dir = await this.recallClockVolume();
            if (!dir || typeof dir.queryPermission !== 'function') return null;
            const opt = { mode: 'read' };
            let perm = await dir.queryPermission(opt);
            if (perm !== 'granted' && ask) perm = await dir.requestPermission(opt);
            if (perm !== 'granted') return null;
            try {
                const r = await this.readVolumeDir(dir);
                r.via = 'remembered';
                return r;
            } catch (e) {
                if (e && (e.name === 'NotFoundError' || e.name === 'NotAllowedError')) return 'gone';   // unplugged, or revoked
                throw e;
            }
        },
        hasRememberedVolume() { return this.recallClockVolume().then((d) => !!d); },

        /// Read the CLOCK volume through pccd (GET /drive): the daemon has found the mounted volume, so
        /// there is no picker, no gesture, and it works in every browser. Same shape as readClockVolume
        /// with fh null — writes go back through the bridge (writeConfigBridge).
        async readClockVolumeBridge() {
            const file = await BridgeClock.driveRead('config.txt');
            if (!file) throw new Error('pccd sees the clock drive, but there is no config.txt on it');
            let settings = null;
            // Stock firmware has no such file (null). An answer that got lost is an error: the menu's choices are not known then.
            const sb = await BridgeClock.driveRead('SETTINGS.BIN'); if (sb) settings = sb.bytes;
            return { name: 'config.txt', ...fromBytes(file.bytes), fh: null, mtime: file.mtime, version: file.version, settings, via: 'bridge' };
        },
        /// Rewrite config.txt on the clock's drive through pccd (origin-gated there; temp file + rename on disk).
        /// `was` is what was read: { text, bytewise, version }. Rejects with `.changed` when the file is not that any more
        /// (the clock's own menu writes it too). Resolves the new version, and `backup`: false when pccd kept no copy of the old file.
        async writeConfigBridge(text, was) {
            if (!was.version) {                       // an older pccd cannot compare: look first
                const now = await BridgeClock.driveRead('config.txt');
                if (now && fromBytes(now.bytes).text !== was.text) throw Object.assign(new Error('config.txt changed on the drive since it was read'), { changed: true });
            }
            const { version = null, backup } = await BridgeClock.driveWrite('config.txt', toBytes(text, was.bytewise), was.version);
            return { version, backup };
        },

        /// Write edited text back to a config.txt file handle (from readConfigFile). Re-checks
        /// readwrite permission (may re-prompt), then truncates + writes. User-gesture + gated. `was` as above.
        async writeConfigFile(fh, text, was) {
            if (!fh || !fh.createWritable) throw new Error('No writable file handle. Read config.txt first.');
            const opt = { mode: 'readwrite' };
            let perm = await fh.queryPermission(opt);
            if (perm !== 'granted') perm = await fh.requestPermission(opt);
            if (perm !== 'granted') throw new Error('Write permission denied');
            if ((await this.readFile(fh)).text !== was.text) throw Object.assign(new Error('config.txt changed on the drive since it was read'), { changed: true });
            const w = await fh.createWritable();
            await w.write(toBytes(text, was.bytewise));
            await w.close();
            return { version: null };
        },
    };
}
