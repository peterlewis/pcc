// emu-driver.js — the WASM firmware emulator as a live driver for the app's clock faces.
// Wraps the real clock4 firmware (WebAssembly) + a virtual GPS + the input shims (location,
// buttons, light sensor, VBUS/power, config.txt) behind one small interface the app can pump
// each frame. This is the emulator BECOMING the display: driver.frame() feeds the same device
// frame the physical clock's segment buffers produce, straight into applyDeviceFrame().
// NOTE: bump the ?v= whenever the firmware WASM is rebuilt — clock-fw.mjs keeps one URL, so without
// a cache-bust a dev-server tab can pair NEW app JS with a STALE cached firmware (e.g. a renamed
// config key silently ignored). Production is immune: the build inlines this module into the bundle.
import factory from '../emu/clock-fw.mjs?v=13';
import { VirtualGPS } from '../emu/sim-gps.mjs?v=3';
import { createSatTracker } from './sat-tracker.js?v=4';
import { POWER_ON, effective, meaning, readSettings } from './clock-settings.js?v=2';
import { ownZone } from './zones.js?v=1';

const SEG = [0x3f,0x06,0x5b,0x4f,0x66,0x6d,0x7d,0x07,0x7f,0x6f]; // 0-9 seven-seg
const DASH = 0x40;
const decode = (b) => { const p=b&0x7f; if(p===0)return 'BLANK'; if(p===DASH)return 'DASH';
  const d=SEG.indexOf(p); return d<0?'DASH':d; };

// The firmware COLON_MODE enum index -> the face's colon-animation name. The firmware enum
// (main.h) and the face's COLON_MODES are the SAME order, so this is 1:1 by index.
const COLON_NAME = ['slowfade', 'heartbeat', 'sawtooth', 'alt_sawtooth', 'toggle', 'solid'];

// Fallback config ONLY (used when createEmuDriver gets no config). The APP always passes the
// golden config.txt instead — config is the single source of truth for what the clock enables.
// Real keys, real firmware parser.
export const DEFAULT_CONFIG = [
  'colon_mode = heartbeat',       // civil colon (matches the shipped device config.txt)
  'MODE_ISO8601_STD = enabled',
  'MODE_UNIX = enabled',
  'MODE_WEEKDAY = enabled',
  'MODE_ISO_WEEK = enabled',
  'MODE_MOON = enabled',
  'MODE_GRID = enabled',
  'MODE_SUN = enabled',
  'MODE_LATLON = enabled',
  'MODE_LST = enabled',
  'MODE_SOLAR = enabled',
  'MODE_STAR = enabled',
  'MODE_ADEV = enabled',
  'MODE_DARK = enabled',
  'MODE_ZONE2 = enabled',
  'zone2 = UTC',                   // give the second-zone mode a real target (else it shows dashes)
].join('\n');

// sats: false = no CelesTrak constellation (a private instance fed recorded NMEA, e.g. REVIEW's).
export async function createEmuDriver({ lat = 51.4779, lon = -0.0015, config = DEFAULT_CONFIG, sats = true } = {}) {
  const M = await factory();
  const w = (n, r = 'void', a = []) => M.cwrap(n, r, a);
  const E = {
    bootCold: w('emu_boot_cold','void',['number']),
    tick: w('emu_tick'), poll: w('emu_poll'), pps: w('emu_pps'),
    pendsv: w('emu_pendsv'), pendsvPending: w('emu_pendsv_pending','number'),
    button1: w('emu_button1'), button2: w('emu_button2'),
    enable: w('emu_enable_mode','void',['number']),
    setPos: w('emu_set_pos','void',['number','number']),
    setAdc: w('emu_set_adc','void',['number']),
    setVbus: w('emu_set_vbus','void',['number']),
    configLine: w('emu_config_line','void',['string']),
    readConfig: w('emu_read_config'), _fileStamp: w('emu_file_mtime','void',['number','number']),   // the firmware's own config.txt loader
    _removeFile: w('emu_file_remove','void',['string']), clearMenu: w('emu_ee_reset'),              // the choices made on the emulator's menu
    configDone: w('emu_config_done','void',[]),          // post-config hook (fires the tempcomp warm-start seed)
    peek: w('emu_cfg_peek','number',['string']),         // one setting, as the firmware has it now
    tcProbe: w('emu_tc_probe','number',['number']),      // tempcomp model read-back (see main_wrap emu_tc_probe)
    setTzOffset: w('emu_set_tz_offset','void',['number']),
    tzOffset: w('emu_tz_offset','number'),
    loadZone: w('emu_load_zone','number',['string']),               // firmware DST engine (real /TZRULES.BIN)
    zoneFromPos: w('emu_zone_from_pos','string',['number','number']),// ZoneDetect: (lat,lon)->IANA zone (/TZMAP.BIN)
    _registerFile: w('emu_register_file','void',['string','number','number']),
    _loadStars: w('emu_load_stars','void',[]),
    feedNmea: w('emu_feed_nmea','void',['string']),
    now: w('emu_now','number'), mode: w('emu_mode','number'),
    modeId: w('emu_mode_id','number',['string']),   // MODE_ name → firmware enum int (face label sync)
    menuEvent: w('emu_menu_event','void',['number']),   // date-board button/chord event byte → FSM
    menuTick: w('emu_menu_tick','void',['number']),     // advance uwTick (drives the 15 s idle exit)
    menuLayer: w('emu_menu_layer','number'), menuSection: w('emu_menu_section','number'),
    menuIdx: w('emu_menu_idx','number'), menuDirty: w('emu_menu_dirty','number'),
    starLine: w('emu_star_line','string'),   // firmware $PMSTAR for the sim observer (SIMULATED TRANSITS)
    adevLine: w('emu_adev_line','string'), hdevLine: w('emu_hdev_line','string'),   // firmware $PMADEV/$PMHDEV — its own live sigma_y(tau) ladder
    adevPush: w('emu_adev_push','void',['number']),   // feed one phase sample (DWT ticks) straight into the accumulator
    segBalance: w('emu_seg_balance','number'), colonBalance: w('emu_colon_balance','number'),
    colonPreview: w('emu_colon_preview','number'),   // §3.5 preview (0xFF = none)
    brightnessOvr: w('emu_brightness','number'), setBrightnessOvr: w('emu_set_brightness','void',['number']),  // config.brightness_override (<0 = AUTO)
    colonScale: w('emu_colon_scale','number',['number']),   // the 2-anchor colon curve at any rail
    hadPps: w('emu_had_pps','number'), sincePps: w('emu_since_pps','number'),
    satcount: w('emu_satcount','number'),
    colonMode: w('emu_colon_mode','number'),
    colonStep: w('emu_colon_step','number'),
    daterow: w('emu_daterow','number'),
    bufb: w('emu_bufb','number',['number']),
    bufcLo: w('emu_bufc_low','number',['number']),
    bufcHi: w('emu_bufc_high','number',['number']),
    digitFade: w('emu_digit_fade','number',['number']),   // holdover-fade per-digit intensity 0..255
    uUsFade: w('emu_holdover_u_us','number',[]),          // live 3σ TIE bound U(τ) in µs (what digits fade by)
    forceHoldover: w('emu_force_holdover','void',['number']),   // pin the holdover age (s) → recompute fade
  };

  let state = { lat, lon, signal: true, vbus: true, adc: 2600, geo: 'default',
    tol: { t1: 1000, t10: 10000, t100: 100000 },   // precision-ladder thresholds (s since PPS; Infinity = never)
    lapse: false,                      // time-lapse: the thresholds are seconds, not hours
    holdoverFade: false, fadeAge: 0,   // significance_fade: on? + swept holdover age (s) under time-lapse
    zone: null,                        // zone_override: wins over every other zone, as on the clock, if it is one
    locZone: null,                     // the zone at a position set by hand (ZoneDetect); wins over the browser's,
                                       // and a clock on the wire (live) does not use it
    tzZone: 'UTC', tzAge: 0,
    live: false };   // LIVE = fed by a real device's NMEA (not the virtual GPS)

  // The observer's current UTC offset, DST-aware, from the browser's IANA zone. The real device
  // derives this from /TZRULES.BIN (+ ZoneDetect on the GPS position); the emulator has no FATFS,
  // so we source the same {zone, offset} from Intl and feed it into the firmware's rules[] shim.
  function browserTz(date = new Date()) {
    return { zone: ownZone(), offsetSec: -date.getTimezoneOffset() * 60 };   // +east of UTC
  }
  // Copy a file's bytes into the wasm heap and register it with the firmware's FATFS shim. The
  // malloc'd buffer is intentionally never freed — the C shim keeps the pointer.
  function registerFile(name, bytes) {
    const ptr = M._malloc(bytes.length);
    M.HEAPU8.set(bytes, ptr);
    E._registerFile(name, ptr, bytes.length);
  }
  // Fetch the real /TZRULES.BIN (the same MTZ database the device carries) once and register it, so
  // the firmware's OWN loadRules() can parse full IANA DST rules — byte-faithful across transitions,
  // not a single browser offset. Best-effort: on any failure we fall back to the offset shim below.
  // Resolve an emu runtime asset (tzrules.bin / tzmap.bin) relative to the DOCUMENT, not this module.
  // In dev this module lives at web/js/ so '../emu' would work — but the production build inlines this
  // code into docs/index.html, where import.meta.url is the page and '../emu' escapes the site root.
  // document.baseURI is index.html's own URL in BOTH cases, so 'emu/<f>' resolves under the app in dev
  // AND on Pages (…/pcc/emu/<f>). The runtime .mjs/.wasm are bundled (SINGLE_FILE) so only these fetch.
  const emuAsset = (name) => new URL('emu/' + name, document.baseURI);
  let tzBytes = null, tzZoneLoaded = null, tzMapReady = false, tzMapPromise = null;
  async function initTzEngine() {
    try {
      const resp = await fetch(emuAsset('tzrules.bin'));
      if (resp.ok) { tzBytes = new Uint8Array(await resp.arrayBuffer()); registerFile('/TZRULES.BIN', tzBytes); }
    } catch (e) { /* offline / missing -> offset-shim fallback */ }
    // Star catalogue: MODE_STAR requires /STARS.BIN (the firmware has NO baked fallback by design) —
    // ship the same 93-star catalogue the physical CLOCK drive carries and load it through the
    // firmware's own loadStars(). Offline/missing -> the mode honestly shows "STAr ----".
    try {
      const resp = await fetch(emuAsset('stars.bin'));
      if (resp.ok) { registerFile('/STARS.BIN', new Uint8Array(await resp.arrayBuffer())); E._loadStars(); }
    } catch (e) { /* mode stays honestly empty */ }
  }
  // Lazily fetch + register the 12 MB /TZMAP.BIN (ZoneDetect) — only when a manually-observed
  // position needs its own zone, so the common case (observer ≈ browser) never pays the download.
  function ensureTzMap() {
    if (tzMapReady) return Promise.resolve(true);
    if (!tzMapPromise) tzMapPromise = (async () => {
      try {
        const resp = await fetch(emuAsset('tzmap.bin'));
        if (!resp.ok) return false;
        registerFile('/TZMAP.BIN', new Uint8Array(await resp.arrayBuffer()));
        tzMapReady = true; return true;
      } catch (e) { return false; }
    })();
    return tzMapPromise;
  }
  // Resolve the zone at an observed position via the firmware's own ZoneDetect, then adopt it.
  async function resolveZoneFromPos(la, lo) {
    if (!tzBytes || !(await ensureTzMap())) return null;  // needs both /TZRULES.BIN and /TZMAP.BIN
    if (state.geo !== 'manual' || state.lat !== la || state.lon !== lo) return null;   // elsewhere by now
    const zone = E.zoneFromPos(la, lo);                   // e.g. "America/New_York" (also loads its rules)
    if (zone) { state.locZone = zone; tzZoneLoaded = zone; applyTz(); }
    return zone || null;
  }
  // Set the observer's timezone. Prefers the firmware's real rules[] engine (loadZone -> DST handled
  // automatically by setNextTimestamp each second); without the rules file it is the browser's offset.
  // Called whenever a zone changes, and cheaply each minute for the label.
  function applyTz() {
    state.tzAge = 0;
    for (const zone of [state.zone, (!state.live && state.locZone) || browserTz().zone]) {
      if (!zone) continue;
      if (tzZoneLoaded === zone || (tzBytes && E.loadZone(zone) === 0)) { tzZoneLoaded = state.tzZone = zone; return; }   // firmware DST engine now authoritative
    }
    const t = !tzBytes && state.zone === 'Etc/UTC' ? { zone: state.zone, offsetSec: 0 } : browserTz();
    tzZoneLoaded = null; state.tzZone = t.zone; E.setTzOffset(t.offsetSec);
  }
  let gps;
  let bootMs = 1e9;   // ms since (re)boot; huge => already revealed (first paint isn't a "reboot")

  // Real GPS constellation (CelesTrak TLEs), recomputed for the observer every few seconds.
  const tracker = createSatTracker();
  let visSats = [];             // current real sats in view [{prn,az,el,cn0}]
  let satsAge = 0;             // ms since last recompute
  if (sats) tracker.load().then((ok) => { if (ok) refreshSats(); });   // best-effort; sim fallback offline
  function refreshSats() {
    if (!tracker.loaded) return;
    try { visSats = tracker.visible(state.lat, state.lon, new Date(), 5); satsAge = 0; } catch (e) {}
  }

  const drain = () => { if (E.pendsvPending()) E.pendsv(); };
  const configLines = (txt) => txt.split('\n').map(s=>s.trim())
    .filter(s => s && !s.startsWith('#') && !/^reboot\b/i.test(s));

  // One config.txt, read by the firmware's own loader.
  let fileNo = 0;
  function readFile(text) {
    const bytes = new TextEncoder().encode(text), ptr = M._malloc(bytes.length || 1);
    M.HEAPU8.set(bytes, ptr);
    E._registerFile('/CONFIG.TXT', ptr, bytes.length);
    fileNo++; E._fileStamp(fileNo, fileNo);        // a new date: the firmware does not read the same file twice
    E.readConfig();
    E._removeFile('/CONFIG.TXT'); M._free(ptr);
  }
  // The file on the drive is now this one. A setting that a serial line has changed stays when the file has no line
  // for it, and the display stays on its mode if that is on.
  let runs = new Map();                            // the settings that run, for what the driver does itself
  function loadConfig(text) {
    readFile(text);
    E.configDone();   // warm-start the tempco model if the config carried a seed
    runs = readSettings(text); state.lapse = false;
    follow();
  }
  // The driver applies the zone (emu_poll holds zone_override back), and it needs the limits and the fade switch
  // to say what the digits do.
  function follow() {
    const limit = (k) => effective(runs, 'Tolerance_time_' + k);
    state.tol = state.lapse ? { t1: 6, t10: 12, t100: 18 } : { t1: limit('1ms'), t10: limit('10ms'), t100: limit('100ms') };
    const fade = E.peek('significance_fade') === 1;
    if (fade !== state.holdoverFade) { state.holdoverFade = fade; state.fadeAge = 0; }
    state.zone = effective(runs, 'zone_override') || null;
    applyTz();
  }
  const setLimits = () => { for (const [k, v] of [['1ms', state.tol.t1], ['10ms', state.tol.t10], ['100ms', state.tol.t100]]) E.configLine(`Tolerance_time_${k} = ${Number.isFinite(v) ? v : 0}`); };

  // Cold power-on with a config.txt: the settings are those of the file alone, then position, power and the GPS.
  // atSec: the RTC's time at power-on (default now; REVIEW boots at a recorded moment).
  function applyConfig(text, atSec) {
    E.bootCold(Math.floor(atSec != null ? atSec : Date.now()/1000));
    tzZoneLoaded = null;
    // Memory is not cleared here as at a real power-on: the choices of the menu go, and a file with every setting at
    // its power-on value comes first.
    E.clearMenu();
    readFile(Object.entries(POWER_ON).filter(([, v]) => v != null).map(([k, v]) => `${k} = ${v}`).join('\n'));
    loadConfig(text);
    if (state.live) E.setPos(-9999, -9999); else E.setPos(state.lat, state.lon);   // live: the clock's sentences bring it
    E.setAdc(state.adc);
    E.setVbus(state.vbus ? 1 : 0);
    E.poll();
    // satProvider feeds the REAL constellation (if loaded) into $GxGSV; else the GPS falls back
    // to its plausible synthetic count.
    gps = new VirtualGPS(E, { lat: state.lat, lon: state.lon, acquireSec: 6,
      satProvider: () => (tracker.loaded && visSats.length ? visSats : null) });
    gps.setSignal(state.signal);
    bootMs = 0;   // blank -> fade-in reveal, like the real board coming up on power/reboot
  }
  await initTzEngine();   // register /TZRULES.BIN before the first applyTz (best-effort)
  applyConfig(config);

  // One line over serial. What the driver keeps of the settings follows.
  function serial(line) {
    E.configLine(line);
    const m = /^(\w+) *= *(.*)$/.exec(line);
    if (m && meaning(m[1], m[2]) !== undefined) runs.set(m[1].toLowerCase(), { key: m[1], value: m[2] });
    follow();
    if (state.lapse && /^tolerance_time_/i.test(line)) setLimits();      // the drill keeps its short limits
  }

  function setLoc(la, lo, src) {
    state.lat = la; state.lon = lo; state.geo = src || state.geo;
    if (gps) { gps.lat = la; gps.lon = lo; }
    E.setPos(la, lo); refreshSats();
    // A place set by hand may be in another zone than the browser: the firmware's ZoneDetect finds it, in a 12 MB
    // map that is loaded then. Every other place is taken to be in the browser's zone.
    if (src === 'manual') return resolveZoneFromPos(la, lo);
    if (state.locZone) { state.locZone = null; applyTz(); }
    return Promise.resolve(null);
  }

  // Decode the firmware's latched segment buffers into a device frame for the faces.
  function frame() {
    const big = [E.bufb(0)>>2, E.bufb(1)>>2, E.bufb(2)>>2, E.bufb(3)>>2, E.bufb(4)>>2, E.bufcLo(0)].map(decode);
    const small = [E.bufcLo(1), E.bufcLo(2), E.bufcLo(3)].map(decode);
    const dp = (E.bufcHi(0) & 0x10) !== 0;
    // Holdover-fade per-digit intensity 0..1 for the three sub-second digits [ds, cs, ms] + the
    // decimal point. 1 = fully significant/lit; <1 = fading as it loses significance in holdover.
    // The real display fades by PWM dwell (invisible to a latched-segment read), so read it explicitly.
    // Only meaningful when significance_fade is enabled; otherwise the digits are simply full (the dash
    // ladder still blanks them, but that's carried by the segment bytes, not this intensity).
    const smallFade = state.holdoverFade ? [E.digitFade(0) / 255, E.digitFade(1) / 255, E.digitFade(2) / 255] : [1, 1, 1];
    const dpFade = state.holdoverFade ? E.digitFade(3) / 255 : 1;
    const p = E.daterow(); let dateRow = '';
    // A row ends with a line feed or with a command byte (0x92: show it now). What follows is an older row. The
    // date board has ten digits, and a point takes none.
    for (let i=1, cells=0;i<31;i++){ const c=M.HEAPU8[p+i]; if(c===0x0a||c===0||c>=0x80||(c!==0x2e&&++cells>10)) break; dateRow += (c>=32&&c<127)?String.fromCharCode(c):' '; }
    // The colons run through their table once for each pulse and stop at its end, which is dark in every mode but
    // solid. Before the first pulse they are dark too (-1).
    const colonStep = E.colonStep();
    return { dateRow: dateRow.replace(/\s+$/,''), time: { mode:'cells', big, small, dp, smallFade, dpFade, colonsOn: colonStep >= 0, colonStep: Math.max(0, colonStep) } };
  }

  return {
    // pump one frame's worth of real time into the firmware (dt clamped so a backgrounded tab
    // can't desync the 1 kHz tick clock from the virtual-GPS clock).
    tick(dtMs) {
      if (!(dtMs > 0)) return;
      if (dtMs > 250) dtMs = 250;
      let steps = Math.round(dtMs);
      while (steps-- > 0) { E.tick(); drain(); }
      if (!state.live) gps.advance(dtMs/1000, new Date());   // in LIVE mode the app feeds real NMEA/PPS
      // Holdover-fade demo: with GPS dropped and the significance-fade on, the sub-second digits fade
      // (ms→cs→ds) as their significance is lost. The firmware recomputes the fade once per second, but
      // the emu runs a reduced loop where that housekeeping doesn't fire — so drive it here each frame
      // by pinning the holdover age (which also refreshes U(τ) for the panel). Two cadences:
      //  · time-lapse: the three half-weights are DECADES apart (500 / 5000 / 50000 µs), so grow the age
      //    EXPONENTIALLY (~one decade per 7 s) — each digit fades at an even, watchable rate.
      //  · real-time: pin the TRUE holdover age (idempotent on last_pps_time) — the honest ~½-hour fade.
      // setPrecision's fade overrides the dash ladder either way.
      if (state.holdoverFade && !state.signal && !state.live) {
        let age;
        if (state.lapse) {
          state.fadeAge = Math.min(3000, (state.fadeAge < 1.2 ? 1.2 : state.fadeAge) * Math.exp(0.33 * dtMs / 1000));
          age = Math.round(state.fadeAge);
        } else {
          age = E.hadPps() ? (E.sincePps() >>> 0) : 0;
        }
        E.forceHoldover(age);
      } else {
        state.fadeAge = 0;
      }
      E.poll();
      satsAge += dtMs;
      if (satsAge > 5000) refreshSats();     // sats move slowly; recompute every ~5 s
      state.tzAge += dtMs;
      if (state.tzAge > 60000) applyTz();     // re-check the offset each minute (catches a DST flip)
      bootMs += dtMs;
    },
    // --- LIVE (real hardware) — feed the connected Mk IV's own NMEA/PPS into the SAME firmware
    // renderer, so it reconstructs exactly what the physical clock shows, with its REAL fix. This
    // is the elegant half of "one renderer": swap the virtual GPS for the real serial stream. ---
    setLive(on) { if (state.live === !!on) return; state.live = !!on; applyTz(); },   // the virtual GPS stops; the zone is no longer that of a place set by hand
    feedLine(nmea) { if (nmea) { E.feedNmea(nmea); drain(); } },   // one raw $Gx sentence from the device
    pulsePps() { E.pps(); drain(); },                              // one PPS edge (from $PMTXTS or the RMC second)
    frame,
    // Boot reveal 0..1: the display comes up BLANK (all LEDs at the off/ghost floor) for a beat,
    // then fades in quickly — the real board's power-on/reboot feel. Multiplies face brightness.
    reveal() {
      const BLANK = 130, FADE = 320;
      if (bootMs < BLANK) return 0;
      const p = Math.min(1, (bootMs - BLANK) / FADE);
      return p * p * (3 - 2 * p);   // smoothstep
    },
    // --- inputs / shims ---
    button1() { E.button1(); drain(); },
    button2() { E.button2(); drain(); },
    modeId(name) { return E.modeId(name); },   // MODE_ constant name → firmware enum value (-1 if absent)
    // On-device two-button menu (the real firmware FSM, exercised by the physical date board's
    // chord protocol). Event bytes: 0x91/0x92 tap b1/b2, 0x93 chord release, 0x94/95/96 chord
    // stages 1/2/3. menuState().layer: 0 = clock (menu closed), 1 = section, 2 = item, 3 = edit.
    menuEvent(code) { E.menuEvent(code); drain(); },
    menuTick(ms) { E.menuTick(ms); drain(); },
    menuState() { return { layer: E.menuLayer(), section: E.menuSection(), idx: E.menuIdx(), dirty: E.menuDirty() }; },
    // The firmware's own $PMSTAR meridian-transit sentence for the current (simulated) observer —
    // the same MODE_STAR predictor a real clock emits. '' if no catalogue / no fix.
    starLine() { return E.starLine ? E.starLine() : ''; },
    // The firmware's own Allan/Hadamard-deviation sentences ($PMADEV/$PMHDEV) — the REAL sigma_y(tau)
    // ladder the ADEV feature computes from its free-running-oscillator phase samples. '' until the
    // accumulator has enough octaves published (same gate a real clock applies before emitting).
    adevLine() { return E.adevLine ? E.adevLine() : ''; },
    hdevLine() { return E.hdevLine ? E.hdevLine() : ''; },
    // Push one phase sample (cumulative error, DWT ticks @80 MHz) into the firmware's ADEV ring.
    // The WASM shim has no live DWT cycle counter, so the PPS path can't self-feed; in SIMULATION
    // the app pushes the sim's openly-synthetic $PMTXTS phase here — the REAL reduction (overlap,
    // maturity gates, octave cache, $PMADEV format) then runs on it, same as SAT RAIN uses sim sats.
    adevPush(xTicks) { if (E.adevPush) E.adevPush(xTicks); },
    // LED per-segment / colon brightness balance calibration read-back (applied blind until now).
    // 0 = off (stock), 1 = AUTO (the calibrated rail curve), 2..300 = fixed manual strength.
    balanceState() {
      const fmt = (v) => v === 0 ? 'OFF' : v === 1 ? 'AUTO' : String(v);
      return { seg: fmt(E.segBalance ? E.segBalance() : 0), colon: fmt(E.colonBalance ? E.colonBalance() : 0),
               preview: E.colonPreview ? E.colonPreview() : 0xFF };
    },
    setBrightness(v01) { state.adc = Math.max(0, Math.min(4095, Math.round(v01*4095))); E.setAdc(state.adc); },
    // The phototransistor reading itself (ADC1_IN10, 0..4095) — the raw code the firmware's AUTO
    // branch interpolates the brightness curve against. setBrightness above is the same injection
    // expressed 0..1; this one speaks the units the curve is drawn in.
    setAdc(adc) { state.adc = Math.max(0, Math.min(4095, Math.round(adc))); E.setAdc(state.adc); },
    // The MANUAL brightness override (config.brightness_override) — the same field the serial
    // `brightness = 0.850` key writes. Human 0..1 in and out, exactly as parseBrightness(v, invert=1)
    // reads it: the firmware stores (1−v)·4095, so 1.0 is the brightest rail. -1 = AUTO, sensor drives.
    brightnessOverride() { const v = E.brightnessOvr(); return v < 0 ? -1 : 1 - v / 4095; },
    // AUTO colon scale (of 256) at a given rail — the firmware's own two-anchor law (colon_scale_for,
    // colon_full_at / colon_floor). The colons are TIM2 PWM, outside the segment scan, so they carry
    // their own curve to dim with the digits.
    colonScale(dac) { return E.colonScale(dac | 0); },
    setLocation(la, lo, src = 'manual') { return setLoc(la, lo, src); },   // returns a promise → resolved zone (manual)
    // real sats currently reported (with az/el/cn0) — for the app to plot the true constellation
    sats() { return gps ? gps.shownSats : []; },
    satsLoaded() { return tracker.loaded; },
    setSignal(on) {
      state.signal = !!on; gps.setSignal(state.signal);
      // Restoring GPS re-locks: clear any accrued significance-fade so the sub-second digits come back
      // full rather than showing a stale holdover dim once PPS is fresh again.
      if (state.signal) { state.fadeAge = 0; if (state.holdoverFade) E.forceHoldover(0); }
    },
    setVbus(on) { state.vbus = !!on; E.setVbus(state.vbus ? 1 : 0); E.poll(); },
    /// The names of all zones in the clock's zone table, as `zone_override` takes them.
    zones() {
      if (!tzBytes) return [];
      let at = 6;
      const byte = () => tzBytes[at++], name = () => { let s = '', c; while ((c = byte())) s += String.fromCharCode(c); return s; };
      const parts = Array.from({ length: tzBytes[5] }, () => ({ name: name(), at: byte() | byte() << 8, n: byte() }));
      return parts.flatMap((p) => { at = p.at; return Array.from({ length: p.n }, () => { const z = p.name + '/' + name(); at += 4; return z; }); });
    },
    // --- timezone. Faithful: drives the firmware's rules[] so its own setNextTimestamp does the conversion. ---
    tz() {
      const sec = E.tzOffset() | 0;   // what the firmware is actually applying, right now
      const sign = sec < 0 ? '-' : '+', a = Math.abs(sec);
      const label = sec === 0 ? 'UTC'
        : 'UTC' + sign + String(Math.floor(a / 3600)).padStart(2, '0') + ':' + String(Math.floor((a % 3600) / 60)).padStart(2, '0');
      return { zone: state.tzZone, offsetSec: sec, label };
    },
    // --- HONEST DIGITS: the precision ladder made legible -------------------------------------
    // The firmware blanks sub-second digits as GPS holdover degrades. Surface WHY: which level,
    // what it shows, and the ±uncertainty (tied to the ladder — 1 ms at the P3->P2 edge).
    precision() {
      const hadPps = !!E.hadPps();
      const since = hadPps ? (E.sincePps() >>> 0) : null;
      // significance_fade on: significance is CONTINUOUS — each sub-second digit fades once the live 3σ
      // time-interval-error bound U(τ) grows past its place value. Read the SAME quantity the digits
      // fade by (U + which digits remain lit), not the dash-tolerance ladder that significance_fade
      // overrides — so this panel can never contradict the face (e.g. "P0 · whole seconds" while a
      // decisecond is still lit). least-significant lit digit → the level; U(τ) → the ± uncertainty.
      if (state.holdoverFade && hadPps) {
        const lit = [E.digitFade(0), E.digitFade(1), E.digitFade(2)].map(v => v > 128);  // ds, cs, ms
        let level, digitsTo;
        if (lit[2]) { level = 'P3'; digitsTo = 'milliseconds'; }
        else if (lit[1]) { level = 'P2'; digitsTo = 'centiseconds'; }
        else if (lit[0]) { level = 'P1'; digitsTo = 'deciseconds'; }
        else { level = 'P0'; digitsTo = 'whole seconds'; }
        return { level, since, hadPps, uUs: Math.round(E.uUsFade()), digitsTo,
          t1: state.tol.t1, t100: state.tol.t100, signal: state.signal, fade: true };
      }
      const { t1, t10, t100 } = state.tol;
      let level, digitsTo;
      if (!hadPps) { level = 'P0'; digitsTo = 'whole seconds'; }
      else if (since < t1) { level = 'P3'; digitsTo = 'milliseconds'; }
      else if (since < t10) { level = 'P2'; digitsTo = 'centiseconds'; }
      else if (since < t100) { level = 'P1'; digitsTo = 'deciseconds'; }
      else { level = 'P0'; digitsTo = 'whole seconds'; }
      const uUs = hadPps && Number.isFinite(t1) ? Math.round(1000 * since / t1) : null;  // µs; = 1 ms at the P3->P2 boundary
      return { level, since, hadPps, uUs, digitsTo, t1, t100, signal: state.signal };
    },
    // Compress the ladder thresholds so holdover degradation is watchable in seconds (a labelled
    // time-lapse — the same firmware path, just faster to reveal the honesty). Off restores real.
    setTimelapse(on) { state.lapse = !!on; follow(); setLimits(); },
    timelapseOn() { return state.lapse; },
    // --- SIGNIFICANCE FADE (significance_fade): the firmware computes a live time-interval-error bound
    // from the disciplining residual + temperature model, and fades each sub-second digit out as it
    // stops being significant — a continuous replacement for the fixed dash ladder. Enabling it here
    // flips the real firmware key; the age-sweep above then makes it watchable. ---
    setHoldoverFade(on) { serial('significance_fade = ' + (on ? 'on' : 'off')); },
    holdoverFadeOn() { return state.holdoverFade; },
    // --- config: the text on the emulator's drive, and lines over its serial port ---
    applyConfig,                                               // power-on with this text
    loadConfig,                                                // it changed on the drive: read without a restart
    configLine(text) { for (const l of configLines(text)) serial(l); },
    // --- colon animation name for the face (honesty: LST/SOLAR read as 'not civil') ---
    colonName() { return COLON_NAME[E.colonMode()] || 'heartbeat'; },
    // --- state read-out for the UI ---
    state() {
      return {
        locked: !!E.hadPps(), sats: E.satcount(), mode: E.mode(),
        now: E.now()>>>0, lat: state.lat, lon: state.lon,
        signal: state.signal, vbus: state.vbus, geo: state.geo,
        sincePps: E.hadPps() ? (E.sincePps()>>>0) : null,
        gpsState: gps.state, satsReal: tracker.loaded, live: !!state.live,
        // Surface a CelesTrak-source problem to the UI (there is no synthetic sat fallback any more):
        // blocked = 403/429 policy stop; satProblem carries the human-readable reason.
        satBlocked: tracker.blocked, satProblem: tracker.lastProblem,
      };
    },
  };
}
