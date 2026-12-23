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

import { Clock, BridgeClock } from './serial.js?v=27';
import { ClockSession } from './clock-session.js?v=1';
import { parseGGA, parseRMC, parseGSA, GSVBuffer } from './nmea.js?v=3';
import { parsePMTXTS, parsePMTXTC, centrePhase, foldPhase1ms } from './ppsts.js?v=15';
import { parsePMSTAR, parsePMADEV, parsePMBRIT } from './pmext.mjs?v=2';
// subSatellitePoint reconstructs a sat's ground point from observer-relative
// az/el (all GSV gives us) — the exact inverse of the sim's forward azel(). The
// import also runs satpass.js's augmentConstellations() IIFE, which sets
// .altitudeKm on the shared nmea CONSTELLATIONS entries we read below.
import { subSatellitePoint } from './satpass.js?v=2';

// nmea.js CONSTELLATIONS keys/prefixes → the sim's per-constellation metadata
// (constId / tok / talker / sysId). The sim tags every sat with these and the
// UI colours + filters by them, so a real sat must carry the same tags.
//   nmea prefix   sim constId / tok / talker / sysId
const CONST_MAP = {
    G: { constId: 'G', tok: 'gps', talker: 'GP', sysId: 1 }, // GPS
    R: { constId: 'R', tok: 'glo', talker: 'GL', sysId: 2 }, // GLONASS
    E: { constId: 'E', tok: 'gal', talker: 'GA', sysId: 3 }, // Galileo
    C: { constId: 'C', tok: 'bds', talker: 'GB', sysId: 4 }, // BeiDou
};

// Parse a Mk IV config.txt (read from the device's mass-storage drive) into the
// fields the emulator mirrors. Firmware grammar (main.c parseConfigString / the
// config.txt loader): `key = value`, `#`/`;` line comments, keys case-insensitive,
// MODE_* take enabled/disabled. This is the ONLY way to learn the device's real
// state — the serial channel is write-only (no read-back). Pure + testable.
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

export function parseDeviceConfig(text) {
    const cfg = { modes: {} };
    for (const raw of String(text).split(/\r?\n/)) {
        const line = raw.trim();
        if (!line || line[0] === '#' || line[0] === ';') continue;
        const eq = line.indexOf('=');
        if (eq < 0) continue;
        const key = line.slice(0, eq).trim();
        const val = line.slice(eq + 1).trim();
        const k = key.toLowerCase();
        if (k === 'colon_mode') cfg.colon = val.toLowerCase();
        else if (k === 'brightness') { const b = parseFloat(val); if (Number.isFinite(b)) cfg.brightness = b; }
        else if (k === 'zone_override') cfg.zone = val;
        else if (k === 'matrix_frequency') { const n = parseInt(val, 10); if (Number.isFinite(n)) cfg.matrixHz = n; }
        else if (k === 'astro_page_ms') { const n = parseInt(val, 10); if (Number.isFinite(n)) cfg.astroPageMs = n; }
        else if (/^bs[1-5]$/.test(k)) { const a = val.split(','); const adc = parseInt(a[0], 10), dac = parseInt(a[1], 10); if (Number.isFinite(adc) && Number.isFinite(dac)) (cfg.bs = cfg.bs || {})[k] = { adc, dac }; }
        else if (k.startsWith('mode_')) cfg.modes[key.toUpperCase()] = /^(enabled|on|1|true|yes)$/i.test(val);
    }
    return cfg;
}

export function createRealDevice(session, opts = {}) {
    const S = session.S;
    let clock = null;
    let visit = null;             // what this connection changed on the clock (clock-session.js)
    let visitTimer = null;        // asks for the messages that do not come by themselves
    let usbIds = null;            // the USB IDs of the last Web Serial clock: how a lost one is found again
    let onDrop = null;            // (why): the clock went away without a DISCONNECT
    // REPLAY (opts.replay): an instance with no transport that REVIEW feeds recorded lines through. It
    // runs on the recording's clock: every wall-clock read below is now(), which a replay sets to the
    // stamp of the line it is feeding. A past moment then goes through the exact live path.
    const replay = !!opts.replay;
    let vNow = 0;
    const now = replay ? () => vNow : () => Date.now();
    let onTraffic = null;   // (ms, text, tx): every line in and command out, as it happens (the browser recorder)

    // Persistent GSV reassembler. Its onSatellites fires (debounced ~100ms)
    // with a merged, deduped snapshot across all constellations/signals seen
    // so far; we translate that into sim-shaped S.sats items. A replay runs the
    // same 100 ms debounce on recorded time (gsvDue), not a timer.
    const gsv = new GSVBuffer({
        onSatellites: (sats) => mergeSats(sats),
        debounceMs: replay ? -1 : 100,
    });
    let gsvDue = 0;

    const gtrailLast = new Map(); // sat.key → last wall-clock ms a ground-trail point was appended
    const trailLast = new Map();  // sat.key → last wall-clock ms a polar az/el trail point was appended
    const risenReal = new Set();  // sat.key currently above the horizon — rise edges count passes
    let ingesting = false;        // are we CONSUMING this transport? (set on connect, cleared on every leave)
    let held = false;             // REVIEW holds S at the playhead: lines still reach the RX watchdog, not S
    let heldLog = [];             // ...and wait here for the monitor, which shows the replay meanwhile
    let clearOnRelease = false;   // the clock left during REVIEW: its buffers go once REVIEW lets go of S
    let obsSeeded = false;        // adopt the device's own fix as the observer once per connection
    let obsAtConnect = null;      // pre-connect observer, restored on disconnect
    let lastHistT = 0;            // last whole-second we sampled POSITION/DOP/continuity history
    let lastCn0T = 0;             // last whole-second we sampled per-sat C/N0 history
    let lastRxT = 0;              // uwTick-equivalent: last time ANY line arrived (RX-staleness watchdog)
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
    function wipeTelemetry() {
        S.fix.valid = false;
        S.fix.type = 0;
        S.sats = [];
        S.gtrails.clear(); S.trails.clear(); gtrailLast.clear(); trailLast.clear();
        if (S.cn0Hist && S.cn0Hist.clear) S.cn0Hist.clear();
        if (Array.isArray(S.posHist)) S.posHist.length = 0;
        if (Array.isArray(S.dopHist)) S.dopHist.length = 0;
        if (Array.isArray(S.fixHist)) S.fixHist.length = 0;
        if (S.pps && Array.isArray(S.pps.list)) S.pps.list.length = 0;   // TIMING KPIs go honest (no stale stream)
        // Clear the oscillator samples too: they feed the drift-vs-temp scatter and the OSC DRIFT
        // staircase, so a vanished device's curve would otherwise linger and contaminate a later sim
        // fit. The TIMING room now ALSO gates its render on appMode (rvTiming/renderChart), so Standby
        // is honest even if a buffer somehow survives — but clearing on every leave is still the rule.
        if (S.pps && Array.isArray(S.pps.samples)) S.pps.samples.length = 0;
        if (S.pps && Array.isArray(S.pps.tempHist)) S.pps.tempHist.length = 0;   // continuous temp trace leaves with the device
        ppsLastCalerr = null;
        S.star = null;   // $PMSTAR transit list — real-device data, leaves with the device
        S.stab = null;   // $PMADEV/$PMHDEV stability ladders — likewise
        S.bright = null; // $PMBRIT auto-dimmer operating point — likewise
        S.fixAgeT = 0;   // freshness stamp is per-session — never bleed a prior fix/sim value
        lastRxT = 0;     // RX-staleness watchdog resets with the session
        lastHistT = 0; lastCn0T = 0;
        // The departed device's session statistics leave with it (a later sim starts honest).
        S.passes = 0; S.obsCount = 0; S.peakEl = 0;
        if (S.bins && S.bins.clear) S.bins.clear();
        risenReal.clear();
        // Restore the observer we adopted from the device fix back to whatever it
        // was before connecting, so the sim resumes from the honest default.
        if (obsAtConnect) { S.obs.lat = obsAtConnect.lat; S.obs.lon = obsAtConnect.lon; S.obsUserSet = !!obsAtConnect.userSet; obsAtConnect = null; }
        S.portLabel = '';
    }

    /// Translate a GSVBuffer snapshot (items: {id, prn, constellation,
    /// elevation, azimuth, snr}) into the EXACT sim S.sats[] item shape and
    /// replace S.sats. We rebuild the whole array each snapshot because the
    /// buffer already merges/dedupes across constellations for us.
    function mergeSats(sats) {
        if (held) return;   // a GSV debounce that fires after REVIEW took S must not replace the reviewed sats
        // A GSV debounce timer scheduled just before an unplug/disconnect can fire
        // after teardown; without this guard it would repopulate S.sats and the
        // trail/cn0 buffers with vanished-device satellites in STANDBY.
        if (!replay && (!S.connected || !S.real)) return;
        const out = [];
        const nowMs = now();
        const tSec = Math.floor(nowMs / 1000);
        const sampleCn0 = tSec !== lastCn0T; // one C/N0-history point per sat per whole second
        for (const sat of sats) {
            const c = sat.constellation;               // nmea CONSTELLATIONS entry (has .altitudeKm)
            if (!c) continue;
            const meta = CONST_MAP[c.prefix];          // → sim constId/tok/talker
            if (!meta) continue;
            const el = Number.isFinite(sat.elevation) ? sat.elevation : -99;
            const az = Number.isFinite(sat.azimuth) ? sat.azimuth : 0;
            const cn0 = Number.isFinite(sat.snr) ? sat.snr : 0;
            const visible = el > 0;
            const key = `${meta.constId}${String(sat.prn).padStart(2, '0')}`;
            // GSV gives only observer-relative az/el, never an orbital sub-point.
            // Reconstruct the ground point (the sim's `geo`) with the exact inverse
            // of the sim's forward azel(), using the constellation's nominal orbit
            // altitude and the current observer (S.obs — the same point the globe
            // draws as OBS, kept honest by the GGA seeding below). Below the horizon
            // subSatellitePoint returns null → keep NaN so the globe skips it (its
            // proj() returns vis:false on NaN) rather than plotting a bogus point.
            const sp = visible
                ? subSatellitePoint({ azDeg: az, elDeg: el, constellation: c, observerLat: S.obs.lat, observerLon: S.obs.lon })
                : null;
            out.push({
                // identity — key is the sim's "G02"-style label the UI shows
                key,
                constId: meta.constId, tok: meta.tok, talker: meta.talker,
                sysId: meta.sysId, prn: sat.prn,
                // live geometry (degrees), matching sim satSnapshot output
                az, el, cn0,
                // reconstructed sub-satellite point (NaN when below horizon)
                geo: sp ? { lat: sp.lat, lon: sp.lon } : { lat: NaN, lon: NaN },
                // "used" isn't in GSV; approximate the sim's rule (in view with
                // usable signal). The authoritative used-count is S.fix.sats.
                used: visible && cn0 >= 30,
                visible,
            });
            // Synthesise a ground track for the globe's trail layer. mergeSats
            // rebuilds S.sats on every GSV frame (~1 Hz), so throttle to one point
            // per sat per 30 s (≈ the sim's 45-tick cadence) and cap at 40 to bound
            // memory and keep the trail a sane length.
            if (sp && (nowMs - (gtrailLast.get(key) || 0) >= 30000)) {
                let gt = S.gtrails.get(key);
                if (!gt) { gt = []; S.gtrails.set(key, gt); }
                // t lets the renderers split the polyline at disconnect gaps instead of drawing
                // a chord from the last pre-disconnect point to wherever the sat is now.
                gt.push({ lat: sp.lat, lon: sp.lon, t: tSec });
                if (gt.length > 40) gt.shift();
                gtrailLast.set(key, nowMs);
            }
            // Polar az/el trail — mirrors sim.tick's cadence (1 pt / 30 s / sat, cap 180
            // ≈ 90 min). Without this, CONNECTED mode never accumulated sky trails at all:
            // the polar TRAILS layer and the heatmap's history field only worked in sim.
            if (visible && (nowMs - (trailLast.get(key) || 0) >= 30000)) {
                let tr = S.trails.get(key);
                if (!tr) { tr = []; S.trails.set(key, tr); }
                tr.push({ t: tSec, az, el, cn0 });
                if (tr.length > 180) tr.shift();
                trailLast.set(key, nowMs);
            }
            // Per-sat C/N0 history for the "C/N0 over time" chart — mirrors
            // sim.tick's cn0Hist (one point/sec/sat, cap 1800 ≈ 30 min).
            if (sampleCn0 && visible) {
                let ch = S.cn0Hist.get(key);
                if (!ch) { ch = []; S.cn0Hist.set(key, ch); }
                ch.push({ t: tSec, v: cn0 });
                if (ch.length > 3600) ch.shift();   // 1 h of 1 Hz — must cover the largest live WINDOW preset
            }
        }
        // SESSION statistics — the sim.tick recorder, mirrored at the same 1 Hz gate:
        // a rise edge counts a pass, peak elevation and 10°×10° coverage bins update,
        // one observation per visible sat per second. Without this the RECORDED PASSES
        // panel sat at zero on a connected clock while the simulation counted fine.
        if (sampleCn0) {
            const vis = out.filter((s) => s.visible);
            for (const s of vis) {
                if (!risenReal.has(s.key)) { risenReal.add(s.key); S.passes += 1; }
                S.peakEl = Math.max(S.peakEl, s.el);
                S.bins.add(Math.floor(s.az / 10) + ':' + Math.floor(Math.max(0, s.el) / 10));
            }
            for (const k of [...risenReal]) if (!vis.find((s) => s.key === k)) risenReal.delete(k);
            S.obsCount += vis.length;
        }
        if (sampleCn0) lastCn0T = tSec;
        S.sats = out;
    }

    // ---- $PMTXTS PPS-timing → S.pps (the sim's exact shape) ----------------
    // The firmware emits one $PMTXTS per PPS edge when `pps = on`. We translate
    // each record into the same S.pps fields the sim produces so the Timing room
    // (phase chart, drift staircase, ppm-vs-temp fit, KPI tiles) comes alive on
    // real hardware with zero room-side changes. Seq gaps → dropped count; a new
    // calerr value → one drift/temp sample (mirrors the sim's per-cal-window push).
    let ppsLastSeq = null;
    let ppsLastCalerr = null;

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

        // one drift/temp sample per successful RTC calibration (calerr changes)
        if (ppsLastCalerr === null || r.calerr !== ppsLastCalerr) {
            P.samples.push({ t: ts, temp: r.temp, ppm: r.ppm });
            if (P.samples.length > 200) P.samples.shift();
            ppsLastCalerr = r.calerr;
        }

        // Continuous die-temp record (10 s decimation). $PMTXTS carries temp EVERY second, but
        // drift samples land only per calibration — without this the amber temp trace froze the
        // moment calibration went quiet while the ppm staircase (hold semantics) marched on.
        if (!P.tempT || ts - P.tempT >= 10) {
            if (!Array.isArray(P.tempHist)) P.tempHist = [];
            P.tempHist.push({ t: ts, temp: r.temp });
            if (P.tempHist.length > 360) P.tempHist.shift();
            P.tempT = ts;
        }

        P.seq = r.seq;
        P.calerr = r.calerr;
        P.ppm = r.ppm;
        P.sincecal = r.sincecal;
        P.temp = r.temp;
        P.flags = (r.valid ? 0x1 : 0) | (r.hadPps ? 0x2 : 0) | (r.rtcGood ? 0x4 : 0);
        if (r.hadPps) P.lastEdge = ts;
        return true;
    }

    /// Route one raw serial line into session state.
    function ingestLine(line) {
        const text = String(line).trim();
        if (!text) return;
        log(text, false);   // the monitor always shows raw traffic — that part is honest either way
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
        if (held) return;   // REVIEW owns S: the clock is still alive (watchdog stamped), its telemetry waits
        S.lastRxT = lastRxT;

        // GGA — position + fix quality → S.fix
        if (/GGA/.test(text) && text.startsWith('$')) {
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
                    // GGA's quality field (1=GPS, 2=DGPS, 4=RTK…) is not the
                    // GSA 2D/3D flag; any positive quality means we have a
                    // position. Match the sim's convention of type 3 for a
                    // good fix (the fix panel keys its "3D FIX" label off
                    // S.fix.valid, and 3 is the sim's locked-fix value).
                    S.fix.type = 3;
                    S.fix.lat = g.lat;
                    S.fix.lon = g.lon;
                    if (Number.isFinite(g.altitudeM)) S.fix.alt = g.altitudeM;
                    if (Number.isFinite(g.hdop)) S.fix.hdop = g.hdop;
                    S.fix.sats = Number.isFinite(g.satsUsed) ? g.satsUsed : S.fix.sats;
                    // Observer honesty: the sub-point reconstruction and the globe's
                    // OBS marker both key off S.obs, which otherwise stays at the
                    // Cambridge default. Adopt the device's own fix the first time we
                    // get one so the plotted geometry matches the real location —
                    // unless the user has pinned the observer manually (onApplyPos).
                    // Once per connection only, so GPS-noise jitter doesn't keep
                    // clearing the trails. Skip when already within ~10 m.
                    if (!obsSeeded && !S.obsUserSet) {
                        obsSeeded = true;
                        if (Math.abs(g.lat - S.obs.lat) > 1e-4 || Math.abs(g.lon - S.obs.lon) > 1e-4) {
                            S.obs.lat = g.lat; S.obs.lon = g.lon;
                            S.gtrails.clear(); S.trails.clear(); gtrailLast.clear(); trailLast.clear();
                            if (Array.isArray(S.posHist)) S.posHist.length = 0;
                        }
                    }
                } else {
                    // fix === 0 → no position
                    S.fix.valid = false;
                    S.fix.type = 0;
                    S.fix.sats = 0;
                }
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
        if (/GSA/.test(text) && text.startsWith('$')) {
            const a = parseGSA(text);
            if (a) {
                if (Number.isFinite(a.pdop)) S.fix.pdop = a.pdop;
                if (Number.isFinite(a.vdop)) S.fix.vdop = a.vdop;
                if (Number.isFinite(a.hdop)) S.fix.hdop = a.hdop;
            }
            return;
        }

        // RMC — authoritative UTC date+time. Stash the epoch for the clock-face
        // mirror; do NOT drive the face from here.
        if (/RMC/.test(text) && text.startsWith('$')) {
            const r = parseRMC(text);
            if (r && r.active && r.utc instanceof Date && Number.isFinite(r.utc.getTime())) {
                S.deviceTimeMs = r.utc.getTime();
                S.deviceTimeAtHost = now(); // host clock when this device second landed → for the time mirror
            }
            return;
        }

        // GSV — satellites in view → GSVBuffer (fires mergeSats on frame close)
        if (/GSV/.test(text) && text.startsWith('$')) {
            gsv.push(text);
            return;
        }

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

        // $PMADEV / $PMHDEV — oscillator-stability ladders (Allan deviation, and the
        // drift-immune Hadamard variant; one parser, tagged by kind). PARKED DATA:
        // no room renders these yet — the Timing room (Phase 3) will chart σ(τ) from
        // S.stab. Keep the latest sentence per kind plus a small bounded history so
        // that chart can show evolution, capped like every other real-device buffer.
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

        // Everything else ($PMTX ACKs, boot banners, plain text): logged only.
    }

    /// The telemetry a fresh connection starts from — the sim's convincing leftovers cleared, every
    /// history empty, the per-device readings (tempcomp model, transits, ladders, dimmer) absent until
    /// THIS device sends them. connect() and a replay's start share it.
    function freshTelemetry() {
        S.sats = [];
        S.fix.valid = false;
        S.fix.type = 0;
        S.fix.sats = 0;
        // Stale sim ground tracks / trails / chart history must not linger.
        S.gtrails.clear(); S.trails.clear(); gtrailLast.clear(); trailLast.clear();
        if (S.cn0Hist && S.cn0Hist.clear) S.cn0Hist.clear();
        if (Array.isArray(S.posHist)) S.posHist.length = 0;
        if (Array.isArray(S.dopHist)) S.dopHist.length = 0;
        if (Array.isArray(S.fixHist)) S.fixHist.length = 0;
        lastHistT = 0; lastCn0T = 0;
        // SESSION recorder starts at zero for THIS connection — a prior sim's counts
        // must never headline a real session — and Started means connect, not page load.
        S.passes = 0; S.obsCount = 0; S.peakEl = 0;
        if (S.bins && S.bins.clear) S.bins.clear();
        risenReal.clear();
        obsSeeded = false;
        S.deviceTimeMs = 0;             // no device time until an RMC lands

        // Fresh timing state: the sim leaves S.pps populated with convincing
        // fake scalars (31.2 °C, SEQ 4211, a ppm). Clear the history AND those
        // scalars so nothing stale shows before real $PMTXTS lands (the Timing
        // KPIs also dash until S.pps.list fills — see rvTiming).
        S.pps.list = [];
        S.pps.samples = [];
        S.pps.tempHist = []; S.pps.tempT = 0;
        S.pps.dropped = 0;
        S.pps.flags = 0;
        S.pps.temp = 0; S.pps.ppm = 0; S.pps.seq = 0;
        S.pps.calerr = 0; S.pps.sincecal = 0; S.pps.lastEdge = 0;
        S.pps.phaseRef = null; S.pps.msFolds = 0;   // fresh fold state per device session
        ppsLastSeq = null;
        ppsLastCalerr = null;
        S.tc = null;   // learned model belongs to ONE device — never show a previous clock's
        S.star = null; // same rule for the transit list and stability ladders: they arrive
        S.stab = null; // fresh from THIS device or not at all
        S.bright = null;
        S.fixAgeT = 0; // no fix seen yet this session — FIX AGE dashes until a valid GGA lands
        S.lastRxT = 0; lastRxT = 0;   // watchdog clock starts when the first line arrives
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
            if (!S.real || !S.connected || !lastRxT) return false;
            if (nowMs - lastRxT <= 8000) return false;
            log('[serial] no data for 8 s. Clock lost at the pccd host. Dropping to Standby.', true);
            S.real = false; S.rebooting = false;
            clearRealBuffers();
            // Let the TRANSPORT go too. This path exists because the bridge socket does NOT close when
            // the clock unplugs at the daemon host (pccd just retries the port) — so leaving it attached
            // means the instant that stream resumes it quietly refills the rooms while the app still says
            // STANDBY. Mirror a physical unplug all the way: drop the socket, and connect again (reconnect.js)
            // when pccd has the clock back.
            letGo();   // nothing is sent: the clock is gone, and the next one on that port is not ours to change
            if (onDrop) onDrop('no data for 8 s');
            return true;
        },

        /// Called with the reason when the clock goes away by itself (unplugged, restarted, pccd gone).
        setDropHandler(fn) { onDrop = typeof fn === 'function' ? fn : null; },

        /// Connect. `quiet` is an attempt nobody clicked for: it needs a clock that is there, opens no
        /// picker, and rejects with .noClock otherwise.
        async connect({ quiet = false } = {}) {
            // Transport: if the pccd bridge daemon is running it OWNS the serial port (and is
            // feeding chrony), so direct Web Serial would fail anyway — auto-prefer the bridge.
            // No daemon -> the classic Web Serial picker. Same Clock surface either way.
            const bridge = await BridgeClock.detect();
            if (!bridge && !Clock.isSupported())
                throw new Error('No transport: this browser lacks Web Serial and the pccd bridge is not running. Start pccd, or use Chrome/Edge.');
            const known = quiet && !bridge ? await Clock.knownPort(usbIds) : null;
            if (bridge ? !BridgeClock.hasClock(bridge) : (quiet && !known))
                throw Object.assign(new Error(bridge ? 'pccd is running and finds no clock. Check the USB cable.' : 'no clock on USB'), { noClock: true });
            clock = bridge ? new BridgeClock() : new Clock();
            const me = clock, v = visit = new ClockSession();
            ingesting = true;   // consume from the first sentence (S.real is only set at the end of connect())
            clock.addEventListener('line', (e) => { v.line(e.detail); if (onTraffic) onTraffic(Date.now(), e.detail, false); this.ingestLine(e.detail); });
            clock.addEventListener('tx', (e) => { v.sent(e.detail); if (onTraffic) onTraffic(Date.now(), e.detail, true); });
            clock.addEventListener('status', (e) => {
                const d = e.detail || {};
                S.connected = !!d.connected;
                if (!d.connected) {
                    // Device dropped (physical unplug / reboot). Leave real-device mode AND tear the
                    // accumulated real telemetry down — otherwise the app falls into STANDBY (whose
                    // invariant is "no telemetry") while the SKY/SIGNAL/POSITION/TIMING rooms keep
                    // drawing the vanished device's real trails/history, and a later simulation would
                    // merge that stale real data. The explicit disconnect() path already does this;
                    // an unplug must too.
                    S.real = false; S.rebooting = false;
                    const dropped = clock === me;   // letGo() has already let go of a clock we leave
                    if (dropped) { clock = null; visit = null; stopAsking(); }
                    clearRealBuffers();
                    if (d.message) log(`[serial] ${d.message}`, true);
                    if (dropped && onDrop) onDrop(d.message || 'connection lost');
                    return;
                }
                if (d.message) log(`[serial] ${d.message}`);
            });
            clock.addEventListener('error', (e) => {
                const msg = e.detail && e.detail.message ? e.detail.message : String(e.detail);
                log(`[serial error] ${msg}`, true);
            });

            try {
                await clock.connect(known);     // without a known port: the picker, which needs a click
                usbIds = me.port && me.port.getInfo ? me.port.getInfo() : usbIds;
            } catch (e) {
                // Picker cancelled / bridge unreachable: `ingesting` was armed before the await, so undo it
                // (else a later stray line from a half-open transport would ingest into a non-connected app),
                // drop the transport, and rethrow for the caller's error handling.
                ingesting = false; letGo();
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
            visitTimer = setInterval(() => { for (const cmd of v.needs()) c.send(cmd); }, 500);

            // Enter real-device mode. Clear any stale sim telemetry so the rooms
            // start from the device's honest state and fill in as sentences land.
            S.real = true;
            S.connected = true;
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

        async disconnect() {
            // The way back for what this visit changed, and nothing else. `pps = off` is never part of it: over
            // pccd, chrony takes the computer's time from that stream (a closed tab once cost 7 h of it).
            const last = visit ? visit.undo() : [];
            await letGo(last);
            clearRealBuffers();
            S.tc = null;   // the model readout leaves with the device
        },

        ingestLine,
        beginIngest() { ingesting = true; },   // arm consumption without a transport (selfTest; mirrors connect())
        // REVIEW rebuilds S from a recording; while it does, a connected clock's lines must not write into
        // that frame (live GSV replaced the reviewed sky; live fixes joined a week-old position history).
        setHold(v) {
            held = !!v;
            if (held) return;
            // Back to live: the clock left meanwhile → its buffers go now; else the traffic that came in
            // during REVIEW joins the monitor and the RX clock catches up.
            if (clearOnRelease) { clearOnRelease = false; heldLog = []; wipeTelemetry(); return; }
            if (heldLog.length) { S.nmeaLog.push(...heldLog); if (S.nmeaLog.length > 420) S.nmeaLog.splice(0, S.nmeaLog.length - 420); heldLog = []; }
            if (lastRxT) S.lastRxT = lastRxT;
        },
        // The browser recorder's tap: fn(ms, text, tx) for every line received and command sent.
        setTrafficTap(fn) { onTraffic = typeof fn === 'function' ? fn : null; },

        // ---- REPLAY: recorded lines through this ingest, on the recording's clock (opts.replay) ----
        // replayBegin starts a fresh frame at `ms`, the way a connect does; replayLine feeds one recorded
        // line (tx: a command written to the clock, shown in the monitor only); replayTo advances the
        // clock with no line, so a GSV frame closed just before the playhead still lands.
        replayBegin(ms) {
            vNow = ms; gsvDue = 0; ingesting = true;
            gsv._buffers.clear(); gsv.closedFrame = false;
            freshTelemetry();
            S.t0 = Math.floor(ms / 1000);
            S.obsUserSet = false;   // like a connect: the recorded clock's first fix sets the observer
        },
        replayLine(ms, text, tx) {
            if (gsvDue && ms >= gsvDue) { vNow = gsvDue; gsvDue = 0; gsv._flush(); }
            vNow = ms;
            if (tx) { log(String(text).trim(), false, 'tx'); return; }
            ingestLine(text);
            if (gsv.closedFrame) { gsv.closedFrame = false; gsvDue = ms + 100; }
        },
        replayTo(ms) {
            if (gsvDue && ms >= gsvDue) { vNow = gsvDue; gsvDue = 0; gsv._flush(); }
            if (ms > vNow) vNow = ms;
        },
        replayNow() { return vNow; },

        send(cmd) { clock && clock.send(cmd); },

        /// Read the device's config.txt via the File System Access API (the Mk IV
        /// mounts its QSPI flash as a drive; serial can't read config back). Must be
        /// called from a user gesture. Returns { name, cfg, text } or throws/cancels.
        async readConfigFile() {
            if (typeof window === 'undefined' || !window.showOpenFilePicker) {
                throw new Error('File System Access API unavailable (Chromium + https/localhost only)');
            }
            const [fh] = await window.showOpenFilePicker({
                types: [{ description: 'Mk IV config.txt', accept: { 'text/plain': ['.txt', '.TXT'] } }],
                excludeAcceptAllOption: false, multiple: false,
            });
            const file = await fh.getFile();
            const text = await file.text();
            // Return the handle too so the editor can write back to the same file (write-gated).
            return { name: file.name, cfg: parseDeviceConfig(text), text, fh };
        },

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
            const text = await file.text();
            let settings = null;
            try {
                for await (const [name, h] of dir.entries()) {
                    if (h.kind === 'file' && /^settings\.bin$/i.test(name)) {
                        settings = new Uint8Array(await (await h.getFile()).arrayBuffer());
                        break;
                    }
                }
            } catch (e) { /* stock firmware / older image: no SETTINGS.BIN — baseline only */ }
            return { name: file.name, cfg: parseDeviceConfig(text), text, fh, mtime: file.lastModified, settings, via: 'picker' };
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
            const cfg = await BridgeClock.driveRead('config.txt');
            if (!cfg) throw new Error('pccd sees the clock drive, but there is no config.txt on it');
            const text = new TextDecoder().decode(cfg.bytes);
            let settings = null;
            try { const sb = await BridgeClock.driveRead('SETTINGS.BIN'); if (sb) settings = sb.bytes; } catch (e) { /* stock firmware: none */ }
            return { name: 'config.txt', cfg: parseDeviceConfig(text), text, fh: null, mtime: cfg.mtime, version: cfg.version, settings, via: 'bridge' };
        },
        /// Rewrite config.txt on the clock's drive through pccd (origin-gated there; temp file + rename on disk).
        /// `was` is what was read: { text, version }. Rejects with `.changed` when the file is not that any more
        /// (the clock's own menu writes it too). Resolves the new version.
        async writeConfigBridge(text, was) {
            if (!was.version) {                       // an older pccd cannot compare: look first
                const now = await BridgeClock.driveRead('config.txt');
                if (now && new TextDecoder().decode(now.bytes) !== was.text) throw Object.assign(new Error('config.txt changed on the drive since it was read'), { changed: true });
            }
            return (await BridgeClock.driveWrite('config.txt', text, was.version)).version || null;
        },

        /// Write edited text back to a config.txt file handle (from readConfigFile). Re-checks
        /// readwrite permission (may re-prompt), then truncates + writes. User-gesture + gated. `was` as above.
        async writeConfigFile(fh, text, was) {
            if (!fh || !fh.createWritable) throw new Error('No writable file handle. Read config.txt first.');
            const opt = { mode: 'readwrite' };
            let perm = await fh.queryPermission(opt);
            if (perm !== 'granted') perm = await fh.requestPermission(opt);
            if (perm !== 'granted') throw new Error('Write permission denied');
            if (await (await fh.getFile()).text() !== was.text) throw Object.assign(new Error('config.txt changed on the drive since it was read'), { changed: true });
            const w = await fh.createWritable();
            await w.write(text);
            await w.close();
            return true;
        },

        /// Offline self-check: drive ingestLine with fixed, checksum-valid
        /// sentences against a throwaway state and assert the parsed results.
        /// No hardware, no randomness — safe to call on load.
        selfTest() {
            // Fixed literal sentences with correct XOR checksums (nmea.js splits
            // on '*' before parsing, so a valid *HH is accepted, not required —
            // but we include real ones so this doubles as a checksum sanity net).
            //   GGA: 3D fix (qual 1), 52°12.318'N 000°07.308'E, 21.0m, hdop 0.98, 9 sats
            const GGA = '$GNGGA,120000.00,5212.31800,N,00007.30800,E,1,09,0.98,21.0,M,45.3,M,,*7A';
            //   RMC: active, same time, date 03/07/26 → 2026-07-03T12:00:00Z
            const RMC = '$GNRMC,120000.00,A,5212.31800,N,00007.30800,E,0.03,,030726,,,A*5C';
            //   GPGSV: one complete frame, 1 of 1, 3 sats (GPS)
            const GSV = '$GPGSV,1,1,03,02,45,090,44,05,30,180,40,12,60,270,48*47';
            //   GNGSA: 3D, PRNs 02/05/12, PDOP 2.10, HDOP 0.98, VDOP 1.85
            const GSA = '$GNGSA,A,3,02,05,12,,,,,,,,,,2.10,0.98,1.85*00';

            // A CONNECTED device: real+connected (mergeSats and the other writers gate on these) and
            // ingesting armed (ingestLine's guard). selfTest exercises the exact consume-a-real-device path.
            const fake = { S: { real: true, connected: true, nmeaLog: [], fix: {}, sats: [], obs: { lat: 52.2053, lon: 0.1218, alt: 21.0 }, gtrails: new Map(), trails: new Map(), cn0Hist: new Map(), posHist: [], dopHist: [], fixHist: [], bins: new Set(), passes: 0, peakEl: 0, obsCount: 0 } };
            const rd = createRealDevice(fake); // isolated instance → its own GSVBuffer
            rd.beginIngest();                   // ingestLine now no-ops unless consuming (the connect guard) — arm it

            const checks = [];
            const near = (a, b, tol) => Number.isFinite(a) && Math.abs(a - b) <= tol;

            rd.ingestLine(GSA); // before GGA so PDOP/VDOP are set when the DOP history samples
            checks.push({ name: 'GSA pdop 2.10 / vdop 1.85', ok: near(fake.S.fix.pdop, 2.10, 0.01) && near(fake.S.fix.vdop, 1.85, 0.01), detail: `pdop=${fake.S.fix.pdop} vdop=${fake.S.fix.vdop}` });

            rd.ingestLine(GGA);
            checks.push({ name: 'GGA fix.valid', ok: fake.S.fix.valid === true, detail: `valid=${fake.S.fix.valid}` });
            checks.push({ name: 'GGA fix.type 3D', ok: fake.S.fix.type === 3, detail: `type=${fake.S.fix.type}` });
            checks.push({ name: 'GGA lat ≈ 52.2053', ok: near(fake.S.fix.lat, 52.2053, 1e-3), detail: `lat=${fake.S.fix.lat}` });
            checks.push({ name: 'GGA lon ≈ 0.1218', ok: near(fake.S.fix.lon, 0.1218, 1e-3), detail: `lon=${fake.S.fix.lon}` });
            checks.push({ name: 'GGA alt ≈ 21.0', ok: near(fake.S.fix.alt, 21.0, 0.05), detail: `alt=${fake.S.fix.alt}` });
            checks.push({ name: 'GGA hdop ≈ 0.98', ok: near(fake.S.fix.hdop, 0.98, 0.01), detail: `hdop=${fake.S.fix.hdop}` });
            checks.push({ name: 'GGA sats = 9', ok: fake.S.fix.sats === 9, detail: `sats=${fake.S.fix.sats}` });

            rd.ingestLine(RMC);
            const expectMs = Date.UTC(2026, 6, 3, 12, 0, 0);
            checks.push({
                name: 'RMC deviceTimeMs plausible',
                ok: Number.isFinite(fake.S.deviceTimeMs) && fake.S.deviceTimeMs === expectMs,
                detail: `deviceTimeMs=${fake.S.deviceTimeMs} expect=${expectMs}`,
            });

            rd.ingestLine(GSV); // GSVBuffer flush is debounced; force it deterministically
            // The onSatellites callback runs on a ~100ms timer — flush synchronously in its place, so
            // selfTest returns without awaiting and leaves no timer behind. A throw here is a real
            // mergeSats failure (the fake state lacking a field the live one has), so report it.
            let gsvErr = null;
            try { rd._flushGsvNow(); } catch (e) { gsvErr = e; }

            const s0 = fake.S.sats[0] || {};
            checks.push({ name: 'GSV sat count = 3', ok: fake.S.sats.length === 3, detail: gsvErr ? `mergeSats threw: ${gsvErr.message}` : `count=${fake.S.sats.length}` });
            checks.push({ name: 'GSV sat[0] has az/el/cn0', ok: Number.isFinite(s0.az) && Number.isFinite(s0.el) && Number.isFinite(s0.cn0), detail: `az=${s0.az} el=${s0.el} cn0=${s0.cn0}` });
            checks.push({ name: 'GSV sat[0] constellation GPS', ok: s0.constId === 'G' && s0.tok === 'gps', detail: `constId=${s0.constId} tok=${s0.tok}` });
            checks.push({ name: 'GSV sat[0] key formatted', ok: s0.key === 'G02', detail: `key=${s0.key}` });
            // sub-point reconstruction: az=90/el=45 GPS sat over a Cambridge observer
            // must yield a finite ground point in-range (east of the observer).
            const geoOk = s0.geo && Number.isFinite(s0.geo.lat) && Number.isFinite(s0.geo.lon) &&
                Math.abs(s0.geo.lat) <= 90 && Math.abs(s0.geo.lon) <= 180;
            checks.push({ name: 'GSV sat[0] geo reconstructed (finite, in-range)', ok: geoOk, detail: `geo=${JSON.stringify(s0.geo)}` });

            // chart-history coverage (POSITION room + C/N0-over-time on hardware)
            const ph = fake.S.posHist[0] || {};
            checks.push({ name: 'posHist sampled (finite ENU)', ok: fake.S.posHist.length === 1 && Number.isFinite(ph.e) && Number.isFinite(ph.n), detail: `posHist=${fake.S.posHist.length} e=${ph.e} n=${ph.n}` });
            const dh = fake.S.dopHist[0] || {};
            checks.push({ name: 'dopHist sampled (h/p/v)', ok: fake.S.dopHist.length === 1 && near(dh.h, 0.98, 0.01) && near(dh.p, 2.10, 0.01) && near(dh.v, 1.85, 0.01), detail: `dop=${JSON.stringify(dh)}` });
            checks.push({ name: 'fixHist sampled (3D, 9 sats)', ok: fake.S.fixHist.length === 1 && fake.S.fixHist[0].type === 3 && fake.S.fixHist[0].sats === 9, detail: `fixHist=${JSON.stringify(fake.S.fixHist[0])}` });
            const ch0 = fake.S.cn0Hist.get('G02') || [];
            checks.push({ name: 'cn0Hist sampled for G02', ok: ch0.length === 1 && ch0[0].v === 44, detail: `cn0Hist(G02)=${JSON.stringify(ch0)}` });

            //   PMSTAR: two transits (VEGA 754 s → 63° S, M31 space-padded 3541 s → 12° N)
            const STAR = '$PMSTAR,2,VEGA,754,63,S,M31 ,3541,12,N*43';   // XOR checksum (was *2C — wrong, so parsePMSTAR rejected it)
            //   PMADEV/PMHDEV: 3 octaves at tau0=1 → taus [1,2,4]
            const ADEV = '$PMADEV,1767225600,1,512,3,3.2e-11,2.1e-11,1.5e-11*77';
            const HDEV = '$PMHDEV,1767225600,1,512,3,3.0e-11,2.0e-11,1.4e-11*7C';

            rd.ingestLine(STAR);
            const star = fake.S.star;
            checks.push({ name: 'PMSTAR → S.star (2 entries, SD catalogue)', ok: !!star && star.n === 2 &&  star.stars.length === 2, detail: `star=${JSON.stringify(star)}` });
            checks.push({ name: 'PMSTAR entry parsed (name/sec/alt/dir)', ok: !!star && star.stars[0].name === 'VEGA' && star.stars[0].secToTransit === 754 && star.stars[0].altDeg === 63 && star.stars[0].dir === 'S', detail: `star[0]=${JSON.stringify(star && star.stars[0])}` });
            rd.ingestLine(STAR.slice(0, -2) + '00');   // corrupt checksum must not replace the good list
            checks.push({ name: 'PMSTAR corrupt line dropped', ok: fake.S.star === star, detail: 'S.star replaced by a bad-checksum line' });

            rd.ingestLine(ADEV);
            rd.ingestLine(HDEV);
            const sb = fake.S.stab;
            checks.push({ name: 'PMADEV → S.stab.adev (taus 1/2/4)', ok: !!sb && !!sb.adev && sb.adev.kind === 'adev' && JSON.stringify(sb.adev.taus) === '[1,2,4]', detail: `adev=${JSON.stringify(sb && sb.adev)}` });
            checks.push({ name: 'PMHDEV → S.stab.hdev + history of 2', ok: !!sb && !!sb.hdev && sb.hdev.kind === 'hdev' && sb.hist.length === 2, detail: `hdev=${JSON.stringify(sb && sb.hdev)} hist=${sb && sb.hist.length}` });

            //   PMBRIT: ambient 400 → rail 666 on the BS scale, AUTO, segment balance 63, colons full
            const BRIT = '$PMBRIT,400,666,A,63,256*4B';
            rd.ingestLine(BRIT);
            const br = fake.S.bright;
            checks.push({ name: 'PMBRIT → S.bright (adc/dac/src/segk/colon)', ok: !!br && br.adc === 400 && br.dac === 666 && br.src === 'A' && br.segk === 63 && br.colon === 256 && br.at > 0, detail: `bright=${JSON.stringify(br)}` });
            rd.ingestLine(BRIT.slice(0, -2) + '00');   // corrupt checksum must not replace the good reading
            checks.push({ name: 'PMBRIT corrupt line dropped', ok: fake.S.bright === br, detail: 'S.bright replaced by a bad-checksum line' });

            const pass = checks.every((c) => c.ok);
            return { pass, checks };
        },

        // Test hook: flush the GSV buffer synchronously in place of its debounce timer, which is
        // cancelled so nothing fires later, making selfTest deterministic without awaiting.
        _flushGsvNow() { clearTimeout(gsv._debounceTimer); gsv._debounceTimer = null; gsv._flush(); },
    };
}
