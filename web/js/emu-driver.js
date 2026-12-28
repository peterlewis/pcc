// emu-driver.js — the WASM firmware emulator as a live driver for the app's clock faces.
// Wraps the real clock4 firmware (WebAssembly) + a virtual GPS + the input shims (location,
// buttons, light sensor, VBUS/power, config.txt) behind one small interface the app can pump
// each frame. This is the emulator BECOMING the display: driver.frame() feeds the same device
// frame the physical clock's segment buffers produce, straight into applyDeviceFrame().
// NOTE: bump the ?v= whenever the firmware WASM is rebuilt — clock-fw.mjs keeps one URL, so without
// a cache-bust a dev-server tab can pair NEW app JS with a STALE cached firmware (e.g. a renamed
// config key silently ignored). Production is immune: the build inlines this module into the bundle.
import factory from '../emu/clock-fw.mjs?v=25';
import dateImage from '../emu/date-fw.mjs?v=1';
import { Buttons, DateRow, rowText, withText } from './date-board.js?v=4';
import { VirtualGPS, strength } from '../emu/sim-gps.mjs?v=4';
import { Pulses, counted, cycles, left, temperature } from './crystals.js?v=4';
import { createSatTracker } from './sat-tracker.js?v=5';
import { POWER_ON, effective, meaning, readSettings } from './clock-settings.js?v=6';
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
    tick: w('emu_tick'), pass: w('emu_main_pass'), pps: w('emu_pps'),
    setDwt: w('emu_set_dwt','void',['number']), setSystick: w('emu_set_systick','void',['number']),   // at a pulse: the free-running cycle counter, and what is left of the millisecond
    flags: w('emu_flags','number'),                      // what the firmware knows at a pulse
    pendsv: w('emu_pendsv'), pendsvPending: w('emu_pendsv_pending','number'),
    button1: w('emu_button1'), receive: w('emu_link_receive', 'void', ['number']), resets: w('emu_resets', 'number'),
    enable: w('emu_enable_mode','void',['number']),
    setPos: w('emu_set_pos','void',['number','number']),
    setAdc: w('emu_set_adc','void',['number']), dacStep: w('emu_dac_step','void',[]),
    setVbus: w('emu_set_vbus','void',['number']),
    configLine: w('emu_config_line','void',['string']),
    readConfig: w('emu_read_config'), _fileStamp: w('emu_file_mtime','void',['number','number']),   // the firmware's own config.txt loader
    configReads: w('emu_config_reads','number'),         // how often it has read it
    _removeFile: w('emu_file_remove','void',['string']), clearMenu: w('emu_ee_reset'),              // the choices made on the emulator's menu
    // The line to the date board, with the time that each byte takes: the menu's store waits until it is free.
    linkStart: w('emu_link_start'), linkLog: w('emu_link_log','number'), linkLength: w('emu_link_length','number'), linkClear: w('emu_link_clear'),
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
    menuText: w('emu_menu_text','string'), menuLayer: w('emu_menu_layer','number'), menuSection: w('emu_menu_section','number'),
    menuIdx: w('emu_menu_idx','number'), menuDirty: w('emu_menu_dirty','number'),
    starLine: w('emu_star_line','string'),   // firmware $PMSTAR for the sim observer (SIMULATED TRANSITS)
    adevLine: w('emu_adev_line','string'), hdevLine: w('emu_hdev_line','string'),   // firmware $PMADEV/$PMHDEV — its own live sigma_y(tau) ladder
    segBalance: w('emu_seg_balance','number'), colonBalance: w('emu_colon_balance','number'),
    colonPreview: w('emu_colon_preview','number'),   // §3.5 preview (0xFF = none)
    brightnessOvr: w('emu_brightness','number'), setBrightnessOvr: w('emu_set_brightness','void',['number']),  // config.brightness_override (<0 = AUTO)
    colonScale: w('emu_colon_scale','number',['number']),   // the 2-anchor colon curve at any rail
    hadPps: w('emu_had_pps','number'), sincePps: w('emu_since_pps','number'), sinceCal: w('emu_since_cal','number'), subms: w('emu_subms','number'),
    satcount: w('emu_satcount','number'),
    colonMode: w('emu_colon_mode','number'),
    colonStep: w('emu_colon_step','number'),
    colonLevel: w('emu_colon_level','number',['number']), calibrated: w('emu_calibrated','void',['number']), setLptim: w('emu_set_lptim','void',['number']),
    bufb: w('emu_bufb','number',['number']),
    bufcLo: w('emu_bufc_low','number',['number']),
    bufcHi: w('emu_bufc_high','number',['number']),
    digitFade: w('emu_digit_fade','number',['number']),   // holdover-fade per-digit intensity 0..255
    uUsFade: w('emu_holdover_u_us','number',[]),          // live 3σ TIE bound U(τ) in µs (what digits fade by)
    forceHoldover: w('emu_force_holdover','void',['number']),   // pin the holdover age (s) → recompute fade
    // What a connected clock reports of itself (see tell()).
    toldState: w('emu_told_state', 'void', ['number']), toldTemp: w('emu_told_temp', 'void', ['number']),
    toldHse: w('emu_told_hse', 'void', Array(6).fill('number')), toldLse: w('emu_told_lse', 'void', Array(7).fill('number')),
    toldCrystal: w('emu_told_crystal', 'void', Array(3).fill('number')), toldAdev: w('emu_told_adev', 'void', Array(3).fill('number')), toldCalibration: w('emu_told_calibration', 'void', ['number']),
  };

  const state = { lat, lon, signal: true, vbus: true, adc: 2600, geo: 'default',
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
  function toHeap(bytes) {
    const ptr = M._malloc(bytes.length || 1);
    M.HEAPU8.set(bytes, ptr);
    return ptr;
  }
  const registerFile = (name, bytes) => E._registerFile(name, toHeap(bytes), bytes.length);
  // Fetch the real /TZRULES.BIN (the same MTZ database the device carries) once and register it, so
  // the firmware's OWN loadRules() can parse full IANA DST rules — byte-faithful across transitions,
  // not a single browser offset. Best-effort: on any failure we fall back to the offset shim below.
  // Resolve an emu runtime asset (tzrules.bin / tzmap.bin) relative to the DOCUMENT, not this module.
  // In dev this module lives at web/js/ so '../emu' would work — but the production build inlines this
  // code into docs/index.html, where import.meta.url is the page and '../emu' escapes the site root.
  // document.baseURI is index.html's own URL in BOTH cases, so 'emu/<f>' resolves under the app in dev
  // AND on Pages (…/pcc/emu/<f>). The runtime .mjs/.wasm are bundled (SINGLE_FILE) so only these fetch.
  const emuAsset = (name) => new URL('emu/' + name, document.baseURI);
  let tzBytes = null, tzZoneLoaded = null, tzMap = null;
  // The file's bytes, or null. Without an answer it asks once more: a pccd that has many questions at once can drop one.
  async function bring(name) {
    for (let last = false; ; last = true) {
      try { const r = await fetch(emuAsset(name)); return r.ok ? new Uint8Array(await r.arrayBuffer()) : null; }
      catch (e) { if (last) return null; await new Promise((r) => setTimeout(r, 500)); }
    }
  }
  async function initTzEngine() {
    tzBytes = await bring('tzrules.bin');          // null: the offset shim
    if (tzBytes) registerFile('/TZRULES.BIN', tzBytes);
    // Star catalogue: MODE_STAR requires /STARS.BIN (the firmware has NO baked fallback by design) —
    // ship the same 93-star catalogue the physical CLOCK drive carries and load it through the
    // firmware's own loadStars(). Offline/missing -> the mode honestly shows "STAr ----".
    const stars = await bring('stars.bin');
    if (stars) { registerFile('/STARS.BIN', stars); E._loadStars(); }
  }
  // The 12 MB /TZMAP.BIN (ZoneDetect), fetched once, when a place that was set by hand needs its zone: [where, how long]
  // in the wasm heap, or null.
  const bringTzMap = () => (tzMap ||= (async () => {
    try {
      const resp = await fetch(emuAsset('tzmap.bin'));
      if (resp.ok) { const bytes = new Uint8Array(await resp.arrayBuffer()); return [toHeap(bytes), bytes.length]; }
    } catch (e) { /* no map */ }
    return null;
  })());
  // Resolve the zone at an observed position via the firmware's own ZoneDetect, then adopt it. The map is on the drive for
  // this question only: with it, the main loop would look up the zone of each fix, and the zone is the app's to choose
  // (applyTz). Without a map it keeps the one it has, as a clock does.
  async function resolveZoneFromPos(la, lo) {
    const map = tzBytes && await bringTzMap();            // needs both /TZRULES.BIN and /TZMAP.BIN
    if (!map || state.geo !== 'manual' || state.lat !== la || state.lon !== lo) return null;   // or elsewhere by now
    E._registerFile('/TZMAP.BIN', ...map);
    const zone = E.zoneFromPos(la, lo);                   // e.g. "America/New_York" (also loads its rules)
    E._removeFile('/TZMAP.BIN');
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
  // The simulated clock: its receiver, and its crystals as the firmware reports them. What it sends over USB waits in
  // `sent` for the session, as [second, line].
  let gps, pulses, sent = [];
  let due = 0, seen = 0;       // how far its time should be by now, and the computer's time at the last frame (ms)
  // The picture of a connected clock: did its last second begin with a pulse, and how much time has passed that it has not gone through?
  let pulsed = false, held = 0;      // held: ms that the picture has yet to go, also a part of one
  let resets = 0;     // how often the firmware has reset its processor, as far as the app knows
  let spare = 0;      // idle(): the part of a millisecond that is left
  let bootMs = 1e9;   // ms since (re)boot; huge => already revealed (first paint isn't a "reboot")

  // The satellites that are up are the real ones, from CelesTrak's orbits.
  const tracker = createSatTracker();
  let orbits = sats ? 'loading' : 'none';
  if (sats) tracker.load().then((ok) => { orbits = ok ? 'loaded' : 'none'; }, () => { orbits = 'none'; });
  const waits = () => orbits === 'loading';
  const sky = (t) => (orbits === 'loaded' ? tracker.visible(state.lat, state.lon, t * 1000, 1) : null);

  const drain = () => { if (E.pendsvPending()) E.pendsv(); };
  // One pass of the firmware's main loop. On a clock it comes by many times in a millisecond. Here it does so in every
  // eighth, and at the end of each frame: the shortest thing it counts is a step of the cuckoo, a hundredth of a second.
  let ran = 0;
  const loop = () => { answer(E.pass); drain(); carry(); };
  const comesBy = () => { if (++ran % 8 === 0) { if (reads >= 8 && buttons.awake) { reads -= 8; press(8); } loop(); } };
  // The buttons. The date board reads them, and what it sends goes into the time board's own handler. `reads`: how many ms
  // it may still run in this frame. After a sleep of the page there are many, and nobody has held a button through it.
  const buttons = new Buttons(dateImage); let reads = 0;
  const press = (ms) => { for (const byte of buttons.run(ms)) E.receive(byte); };
  // The main loop answers them. In an open menu it does that by itself. At the clock they change the mode, and the app has
  // to know. (So does RESET on the menu, by the file that it reads: that is notice().)
  let stepped = false;
  function answer(pass) {
    const mode = E.mode(), atClock = !E.menuLayer(), read = E.configReads();
    pass();
    if (atClock && E.mode() !== mode && E.configReads() === read) stepped = true;
  }
  // What a connected clock has reported of itself: { temp, cal, calibrated, light, tc, adev }, as realdev.js reads it from $PMTXTS,
  // $PMBRIT, tc_dump and adev_dump. The firmware's own steps go on from its numbers. An Allan value belongs to a pulse,
  // so all of it is told again with each one.
  let told = {};
  function tell() {
    const { temp, calibrated, tc, adev } = told, { hse: H, lse: L, die, t0, state: letter, offset, wander } = tc || {};
    if (temp != null) E.toldTemp(temp);
    E.toldHse(H && H.valid ? 1 : 0, ...(H ? [H.b, H.c, H.tmin, H.tmax, H.n] : [0, 0, 0, 0, 0]));
    E.toldLse(L && L.valid ? 1 : 0, ...(L ? [L.a, L.b, L.c] : [0, 0, 0]), ...(die || [-40, 125]), t0 ?? 40);
    E.toldCrystal(offset ?? NaN, ...(wander ? [wander.level, wander.windows] : [0, 0]));
    E.toldCalibration(calibrated ?? 0);
    E.toldState((letter || '-').charCodeAt(0));
    if (adev) adev.sigmas.forEach((s, k) => E.toldAdev(adev.sigmas.length, k, s));
  }
  // The rows about a connected clock itself. The firmware makes most of them from the report, and the two debug rows are the
  // report as it is. What the clock has not said is a dash: always the time to its first fix, and the checksums of its
  // firmware. The simulated clock has its own.
  const OWN = new Map(['TTFF', 'TEMPCOMP', 'DEBUG_RTC', 'DEBUG_BRIGHTNESS', 'FIRMWARE_CRC_T', 'FIRMWARE_CRC_D'].map((m) => [E.modeId('MODE_' + m), m]));
  function ownRow(row) {
    if (!state.live) return row;
    const menu = E.menuText().trimEnd();
    if (menu && row.trimEnd() === menu) return row;
    const which = OWN.get(E.mode()), four = (v) => String(v).padStart(4, '0');
    if (which === 'FIRMWARE_CRC_T' || which === 'FIRMWARE_CRC_D') return which.at(-1).toLowerCase() + ' ----';
    if (which === 'DEBUG_RTC') return `rtc ${told.cal ?? '----'}`;
    if (which === 'DEBUG_BRIGHTNESS') return told.light ? `${four(told.light.adc)} ${four(told.light.dac)}` : '---- ----';
    if (which === 'TTFF') return 'ttff ----';
    if (which === 'TEMPCOMP' && (/^tC/.test(row) ? told.temp == null : /^n/.test(row) && !(told.tc && told.tc.hse))) return row.match(/^\w+/)[0] + ' ----';
    return row;
  }

  // What the time board has sent goes to the date board. A row that the app knows better (ownRow) gets its text here.
  const dateBoard = new DateRow(dateImage);
  function carry() {
    const length = E.linkLength(); if (!length) return;
    const from = E.linkLog(), log = M.HEAPU8.slice(from, from + length); E.linkClear();
    for (let i = 0; i < length;) {
      const kind = log[i], count = log[i + 1], us = (log[i + 2] | log[i + 3] << 8 | log[i + 4] << 16 | log[i + 5] << 24) >>> 0, bytes = log.slice(i + 6, i + 6 + count);
      const text = rowText(bytes), own = text === null ? null : ownRow(text);
      dateBoard.put({ kind, us, bytes: own === text ? bytes : withText(bytes, own) });
      i += 6 + count;
    }
  }
  const configLines = (txt) => txt.split('\n').map(s=>s.trim())
    .filter(s => s && !s.startsWith('#') && !/^reboot\b/i.test(s));

  // One config.txt, read by the firmware's own loader. It stays on the drive: RESET on the menu reads it again.
  const file = { text: '', at: 0, no: 0, reads: 0 };
  function readFile(text) {
    const bytes = new TextEncoder().encode(text), before = file.at;
    file.text = text; file.at = toHeap(bytes);
    E._registerFile('/CONFIG.TXT', file.at, bytes.length);
    if (before) M._free(before);
    file.no++; E._fileStamp(file.no, file.no);     // a new date: the firmware does not read the same file twice
    E.readConfig(); file.reads = E.configReads();
  }
  // The file on the drive is now this one. A setting that a serial line has changed stays when the file has no line
  // for it, and the display stays on its mode if that is on.
  let runs = new Map();                            // the settings that run, for what the driver does itself
  function loadConfig(text) {
    readFile(text);
    E.configDone();   // warm-start the tempco model if the config carried a seed
    ofFile();
  }
  function ofFile() { runs = readSettings(file.text); state.lapse = false; follow(); }
  // What the main loop has done by itself: read the file again (RESET on the menu), or switched the fade (SIG FADE).
  function notice() {
    if (E.configReads() !== file.reads) { file.reads = E.configReads(); ofFile(); }
    else if ((E.peek('significance_fade') === 1) !== state.holdoverFade) follow();
  }
  // The driver applies the zone, with the browser's where the file has none, and it needs the limits and the fade switch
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
    E.linkStart(); dateBoard.start(); buttons.start(); stepped = false; resets = E.resets();
    tzZoneLoaded = null;
    // Memory is not cleared here as at a real power-on: the choices of the menu go, and a file with every setting at
    // its power-on value comes first.
    E.clearMenu();
    readFile(Object.entries(POWER_ON).filter(([, v]) => v != null).map(([k, v]) => `${k} = ${v}`).join('\n'));
    E.setPos(-9999, -9999);                        // the receiver's sentences bring the place, or the file has one
    loadConfig(text);
    E.setAdc(state.adc);
    E.setVbus(state.vbus ? 1 : 0);
    pulses = new Pulses(); sent = [];
    seen = Date.now();
    gps = new VirtualGPS({ line: hear, pps: pulse }, { lat: state.lat, lon: state.lon, sky, waits, at: due = atSec != null ? atSec * 1000 : Date.now() });
    gps.setSignal(state.signal);
    warm(gps.t); loop();
    for (let i = 0; i < gps.ms; i++) E.tick();     // the seconds begin with those of the computer
    bootMs = 0;   // blank -> fade-in reveal, like the real board coming up on power/reboot
  }
  // A sentence of the receiver: the firmware reads it and passes it on.
  function hear(line) {
    E.feedNmea(line + '\r\n'); drain();
    send(line);
    // A real clock answers these when it is asked (adev_dump, hdev_dump, star_dump).
    if (/^\$GNGLL/.test(line)) {
      if (pulses.count % 15 === 5) { send(E.adevLine()); send(E.hdevLine()); }
      if (gps.t % 10 === 3) send(E.starLine());
    }
  }
  // A pulse of the receiver, with the firmware's report of it.
  function pulse() {
    const flags = E.flags();
    E.setSystick(left(gps.t)); E.setDwt(cycles(gps.t)); E.setLptim(counted(gps.t)); E.pps(); drill(); drain();
    send(pulses.report(gps.t, flags));
  }
  // The tenths rest on the last measurement of the 32 kHz crystal, which was up to a minute before the last pulse. That is
  // nothing beside a day, but more than all of the time-lapse: there it counts as made with the last pulse.
  function drill() { if (state.lapse && !state.live && E.hadPps()) E.calibrated(E.sincePps()); }
  function send(line) { if (line) sent.push([gps.t, line.trim()]); }
  const warm = (t) => E.toldTemp(Math.round(temperature(t)));        // the simulated chip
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
    if (state.live) E.setPos(la, lo);              // the simulated clock gets it from its receiver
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
    // The segments as they are, for what is no digit (the plus of UTC OFFSET has two), and the point of each of the last four.
    const bigSeg = [0, 1, 2, 3, 4].map((i) => E.bufb(i) >> 2 & 0x7f).concat(E.bufcLo(0) & 0x7f), smallSeg = [1, 2, 3].map((i) => E.bufcLo(i) & 0x7f);
    const points = [0, 1, 2, 3].map((i) => (E.bufcHi(i) & 0x10) !== 0), dp = points[0];
    // Holdover-fade per-digit intensity 0..1 for the three sub-second digits [ds, cs, ms] + the
    // decimal point. 1 = fully significant/lit; <1 = fading as it loses significance in holdover.
    // The real display fades by PWM dwell (invisible to a latched-segment read), so read it explicitly.
    // Only meaningful when significance_fade is enabled; otherwise the digits are simply full (the dash
    // ladder still blanks them, but that's carried by the segment bytes, not this intensity).
    const smallFade = state.holdoverFade ? [E.digitFade(0) / 255, E.digitFade(1) / 255, E.digitFade(2) / 255] : [1, 1, 1];
    const dpFade = state.holdoverFade ? E.digitFade(3) / 255 : 1;
    carry();
    const dateLamps = dateBoard.look(), dateRow = dateBoard.text;
    // The colons run through their table once for each pulse and stop at its end, which is dark in every mode but
    // solid. Before the first pulse they are dark too (-1).
    const colonStep = E.colonStep();
    // The display test holds one of them at a steady level.
    const level = E.colonLevel(0), colons = level < 0 ? null : [level, E.colonLevel(1)].map((v) => Math.min(1, v / 300));
    return { dateRow: dateRow.replace(/\s+$/,''), dateLamps, dateRows: { ...dateBoard.rows }, time: { mode:'cells', big, small, bigSeg, smallSeg, points, colons, dp, smallFade, dpFade, colonsOn: colonStep >= 0, colonStep: Math.max(0, colonStep) } };
  }

  // The picture of a clock on the wire goes on by `ms`. The pulse ends the clock's second, and the line that tells of it
  // comes some milliseconds later. The picture waits for it at .999. Without one it goes on after 150 ms, and makes up for them.
  const step = () => { E.tick(); drain(); comesBy(); };
  function onward(ms) {
    let n = held + ms;
    for (held = Math.max(0, n - 3600e3), n -= held; n >= 1; n--) {
      if (pulsed && E.subms() === 999) { if (held + n <= 150) break; pulsed = false; }
      step();
    }
    held += n;
  }

  return {
    // One frame, `dtMs` after the last. The page can sleep between two (a tab in the background, a computer that was off,
    // when `dtMs` may not count it), and both clocks catch up: the simulated one goes on with its receiver, an hour at most
    // and a minute of it in each frame, the picture of a clock on the wire (live) an hour in each frame.
    tick(dtMs) {
      if (!(dtMs > 0)) return;
      const now = Date.now(), passed = now - seen > dtMs + 1500 ? now - seen : dtMs;
      seen = now; reads = 1000;
      if (state.live) {
        onward(passed);
      }
      else {
        due += passed;
        if (due - gps.time > 3600e3) gps.jump(due - 3600e3);
        for (let n = Math.min(Math.floor(due - gps.time), 60e3); n > 0; n--) {
          if (gps.ms === 999) warm(gps.t + 1);
          if (!gps.tick()) { E.tick(); drain(); }
          comesBy();
        }
      }
      dtMs = Math.min(dtMs, 250);
      // The time-lapse of a simulation without GPS. The digits go out at 500, 5000 and 50000 µs, so the age grows by a
      // decade in 7 s, and faster while nothing is to be seen. In real time the firmware counts the seconds.
      if (state.holdoverFade && state.lapse && !state.signal && !state.live) {
        state.fadeAge = Math.min(1e6, Math.max(state.fadeAge, 1.2) * Math.exp((E.uUsFade() < 200 ? 3 : 0.33) * dtMs / 1000));
        E.forceHoldover(Math.round(state.fadeAge));
      } else state.fadeAge = 0;
      if (!state.live && OWN.get(E.mode()) === 'DEBUG_BRIGHTNESS') E.dacStep();   // the dimmer's loop draws its own row
      loop();                                 // also when the picture waits for a pulse
      notice();
      state.tzAge += dtMs;
      if (state.tzAge > 60000) applyTz();     // re-check the offset each minute (catches a DST flip)
      bootMs += dtMs;
    },
    // --- LIVE (real hardware) — feed the connected Mk IV's own NMEA/PPS into the SAME firmware
    // renderer, so it reconstructs exactly what the physical clock shows, with its REAL fix. This
    // is the elegant half of "one renderer": swap the virtual GPS for the real serial stream. ---
    setLive(on) { if (state.live === !!on) return; state.live = !!on; applyTz(); if (on) { told = {}; tell(); } },   // the virtual GPS stops; the zone is no longer that of a place set by hand
    feedLine(nmea) { if (nmea) { E.feedNmea(nmea.trimEnd() + '\r\n'); drain(); } },   // one raw $Gx sentence from the device, with the end that it has on the wire
    // One pulse, `ms` after the last frame (or the last pulse, if one came since). The picture goes on until then, and it ends
    // its second, if it is late: the firmware gets the next one ready at .900. After a sleep of the page one second is enough,
    // because the pulse and the lines after it set the time.
    pulsePps(ms = 0) {
      onward(Math.min(ms, 1000)); seen = Date.now();
      const left = 999 - E.subms(); if (left < 500) for (let n = left; n > 0; n--) step();
      E.pps(); drain(); tell(); pulsed = true; held = 0;
    },
    reported(what) { told = what; },                               // see tell(): from the next pulse on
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
    /// Button 1 or 2 of the date board, as its firmware counts them, down for `least` ms at least.
    press(n, least) { buttons.press(n, least); },
    letGo(n) { buttons.letGo(n); },
    turn(folded) { buttons.turn(folded); },                    // the switch in the hinge
    /// Have the buttons changed the mode since the last call?
    stepped() { const was = stepped; stepped = false; return was; },
    /// Has the menu restarted the clock (REBOOT) since the last call? The firmware's processor stands still then, and the
    /// caller has to turn the power on again (applyConfig). If not, the clock goes on with its menu closed.
    rebooted() { const was = resets; return was !== (resets = E.resets()); },
    /// Standby, where the firmware's time stands still: only the buttons and the menu go on.
    idle(dtMs) {
      if (!buttons.awake && !E.menuLayer()) { spare = 0; return; }
      press(Math.min(dtMs, 1000)); spare += dtMs;
      const ms = Math.floor(spare); spare -= ms;
      answer(() => E.menuTick(ms)); drain();
    },
    button1() { E.button1(); drain(); },                       // the next mode, at once
    modeId(name) { return E.modeId(name); },   // MODE_ constant name → firmware enum value (-1 if absent)
    // On-device two-button menu (the real firmware FSM, exercised by the physical date board's
    // chord protocol). Event bytes: 0x91/0x92 tap b1/b2, 0x93 chord release, 0x94/95/96 chord
    // stages 1/2/3. menuState().layer: 0 = clock (menu closed), 1 = section, 2 = item, 3 = edit.
    menuEvent(code) { E.menuEvent(code); drain(); },
    menuTick(ms) { E.menuTick(ms); drain(); },                 // the firmware's count of milliseconds goes on by these
    // `row`: the date row is the menu's. While both buttons are held at the clock it has their label, and the layer is still 0.
    menuState() { return { layer: E.menuLayer(), row: !!(E.menuLayer() || E.menuText()), section: E.menuSection(), idx: E.menuIdx(), dirty: E.menuDirty() }; },
    // --- the simulated clock's USB port ---
    /// It knows its sky: the orbits are there, or cannot be had.
    ready() { return !waits(); },
    /// What it has sent since the last call: [[second, line], …].
    usb() { return sent.splice(0); },
    /// What it would have sent from the second `from` to `to`, had it been on and had its fix: the time before the start.
    past(from, to) {
      const p = new Pulses(), out = [];
      for (let t = from - 70; t < from; t++) p.report(t, 7);      // it had its first calibration
      for (let t = from; t < to; t++) for (const line of [p.report(t, 7), ...gps.sentences(t, 'LOCKED')]) out.push([t, line]);
      return out;
    },
    /// The ways of all satellites over the last `seconds`: { trails, gtrails }, on the sky and on the ground. The app's own names.
    tracks(seconds) {
      const trails = new Map(), gtrails = new Map(), step = Math.max(30, Math.min(120, Math.round(seconds / 500))), now = Math.floor(Date.now() / 1000);
      const add = (map, key, p) => { if (!map.has(key)) map.set(key, []); map.get(key).push(p); };
      if (orbits === 'loaded') for (let t = now - seconds; t <= now; t += step) {
        for (const s of tracker.visible(state.lat, state.lon, t * 1000, -90)) {
          const key = 'G' + s.prn.padStart(2, '0');
          add(gtrails, key, { ...s.geo, t });
          if (s.el > 0) add(trails, key, { t, az: s.az, el: s.el, cn0: strength(s, t) });
        }
      }
      return { trails, gtrails };
    },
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
    setSignal(on) {
      state.signal = !!on; gps.setSignal(state.signal);      // the digits come back with the next pulse
    },
    setVbus(on) { state.vbus = !!on; E.setVbus(state.vbus ? 1 : 0); loop(); },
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
      const { t1, t10, t100 } = state.tol, tenths = E.sinceCal() >>> 0;
      let level, digitsTo;
      if (!hadPps) { level = 'P0'; digitsTo = 'whole seconds'; }
      else if (since < t1) { level = 'P3'; digitsTo = 'milliseconds'; }
      else if (since < t10) { level = 'P2'; digitsTo = 'centiseconds'; }
      else if (tenths < t100) { level = 'P1'; digitsTo = 'deciseconds'; }
      else { level = 'P0'; digitsTo = 'whole seconds'; }
      const uUs = hadPps && Number.isFinite(t1) ? Math.round(1000 * since / t1) : null;  // µs; = 1 ms at the P3->P2 boundary
      return { level, since, hadPps, uUs, digitsTo, t1, t100, signal: state.signal };
    },
    // Compress the ladder thresholds so holdover degradation is watchable in seconds (a labelled
    // time-lapse — the same firmware path, just faster to reveal the honesty). Off restores real.
    setTimelapse(on) { state.lapse = !!on; follow(); setLimits(); drill(); },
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
        gpsState: gps.state, satsReal: orbits !== 'none', live: !!state.live,
        // Surface a CelesTrak-source problem to the UI (there is no synthetic sat fallback any more):
        // blocked = 403/429 policy stop; satProblem carries the human-readable reason.
        satBlocked: tracker.blocked, satProblem: tracker.lastProblem,
      };
    },
  };
}
