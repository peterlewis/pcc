// app-controller.js — the PCC Web application body, ported VERBATIM from the
// Claude-Design prototype (PCC Web.dc.html), reparented onto the vanilla DcLite
// runtime. All state, the fold sequence, the 14 renderVals builders, and the 1 Hz
// tick are unchanged; only 'extends DCLogic' -> 'extends DcLite' and the boot differ.
import { DcLite } from './dc-lite.js?v=94';
import * as ASTRO from './astro-fw.js?v=91';
import * as DS from './datasources.js?v=90';
import { TelemetryLog } from './telemetrylog.js?v=10';
import { kept } from './store.js?v=1';
import { prepReview, drawReview, tAtX } from './review.js?v=5';
import { StreamReplay, FRAME_FIELDS, WINDOW_S as REPLAY_REACH_S } from './streamreplay.js?v=19';
import { groundPoint } from './satpass.js?v=4';
import { DEFAULT_CONFIG, configToState } from './default-config.js?v=15';
import { brightnessOf, fromBytes, plainText, readSettings, running, setLines, toBytes, withModelOf } from './clock-settings.js?v=6';
import { MENU_AFTER, SPECIAL, commandsForPatch, nextScroll, shown, textLine, tolerances } from './clock-commands.js?v=7';
import { ownZone, zoneAt } from './zones.js?v=1';
import { driftFit, filled, fixKind, fixName, lasted, lockState, num, pulses, reach, tiny } from './readings.js?v=3';
import { SettingsEditor, valueText } from './settings-editor.js?v=7';
import { REC as PF_REC, RANGE as PF_RANGE, modelStream, runPrefilter } from './prefilter.mjs?v=2';
import { retryDelay, shouldConnect } from './reconnect.js?v=1';
import { horizon } from './horizon.js?v=1';
import { HEAD, PANE, PIVOT, partList } from './clock-parts.js?v=3';
import { NO_INSETS, barEdge, barLevel, bayFree, bayRest, mapBox, stageFold, stageRest } from './stage-measures.js?v=2';
import { DROPS, backdrop, ownColour } from './backdrops.js?v=1';
import * as DL from './datalink/transmission.js?v=1';
import { decodeWatch } from './datalink/datalink-decode.mjs?v=1';

// config.txt is the single source of truth: the clock-behaviour defaults (enabled modes, colon,
// astro dwell, …) are DERIVED from the canonical golden config, not hand-written here. See
// default-config.js. UI-only state (theme, panels, sim, gamma, marquee) stays app-owned below.
const CONFIG_DEFAULTS = configToState(DEFAULT_CONFIG);

// pccd's history names each satellite by its GSV talker (GP7, GB13), the app by its system's letter (G07, C13).
const TALKER_CONST = { GP: 'G', GL: 'R', GA: 'E', GB: 'C', BD: 'C', GQ: 'J' };
/// The satellites in the rows of pccd's series=sats: `cn0` is null without a signal. Those without a place in the sky are left out.
function* recordedSats(rows) {
  for (const r of rows) for (const e of typeof r.sats === 'string' ? r.sats.split(';') : []) {
    const [id, az, el, cn0] = e.split(':'), system = TALKER_CONST[id.slice(0, 2)];
    if (system && +el > 0 && Number.isFinite(+az)) yield { t: r.t, key: system + id.slice(2).padStart(2, '0'), az: +az, el: +el, cn0: +cn0 > 0 ? +cn0 : null };
  }
}
/// A row of a list on the page: a name, its value, and the state of that value (a dash is 'absent').
const entry = (k, v, st = v === '—' ? 'absent' : '') => ({ k, v, st });
/// What the light sensor of the clock read last ($PMBRIT, once a second), or null when it has not said so for three seconds.
const lightOf = (S, now) => (S.bright && now - S.bright.at < 3000 ? S.bright : null);
/// The second of the day (UTC) that began with a pulse of the receiver, when a line of the clock tells of one, or null.
/// $PMTXTS tells of each pulse. A time line stands for one with a fix only: without it the receiver gives none.
const pulseOf = (line) => {
  const m = /^\$(?:G.RMC,(\d\d)(\d\d)(\d\d)[^,]*,A,|PMTXTS,\d+,(\d+),)/.exec(line);
  return !m ? null : m[4] ? +m[4] % 86400 : +m[1] * 3600 + +m[2] * 60 + +m[3];
};
/// '1 row', '2 rows'.
const many = (n, what) => `${n} ${what}${n === 1 ? '' : 's'}`;
/// `map` holds a list for each key: this adds one.
const pushTo = (map, key, value) => { const list = map.get(key); if (list) list.push(value); else map.set(key, [value]); };
/// The live lists of a map, each with the recorded one of the same satellite in its gaps.
const filledEach = (live, recorded) => new Map([...new Set([...recorded.keys(), ...live.keys()])].map((key) => [key, filled(live.get(key) || [], recorded.get(key) || [])]));
// How many satellites of each system are in view: 'G8 R5 E6 C4'. QZSS (J) only where there is one.
const inViewBySystem = (sats, gap) => ['G', 'R', 'E', 'C', 'J'].map((id) => [id, sats.filter((x) => x.visible && x.constId === id).length])
  .filter(([id, n]) => n || id !== 'J').map(([id, n]) => id + n).join(gap);
// What a chart of the recordings says when the recorder gave no answer.
const NO_ANSWER = { pccd: 'pccd DID NOT ANSWER', browser: 'THE LOG OF THIS BROWSER CANNOT BE READ' };
// Where pccd serves this same app on a machine that runs it (BridgeClock.PORT in serial.js, not imported here).
const LOCAL_APP_URL = 'http://localhost:4192/';

// A turn of the hinge's link about one of its pins: a frame of a fold, or a pose that is held. --link-turn says how far.
// The kit turns the sheen of the link and the heads of its two screws back by as much, so the light on them stays above.
const linkTurn = (deg) => ({ transform: `rotate(${deg}deg)`, '--link-turn': `${deg}deg` });
const FOLD_EASE = 'cubic-bezier(.5,.03,.16,1)';
const holdLinkTurn = (el, deg) => { el.style.transform = deg ? `rotate(${deg}deg)` : ''; if (deg) el.style.setProperty('--link-turn', `${deg}deg`); else el.style.removeProperty('--link-turn'); };

// What is behind a clock at rest: `rest` says where (stage-measures.js). The lines are in whole pixels.
const whole = (v) => Math.round(v) + 'px';
function layRoom(wall, floor, spill, shade, rest) {
  if (wall) wall.style.height = whole(rest.horizon);
  if (floor) floor.style.top = whole(rest.horizon);
  for (const [el, box] of [[spill, rest.spill], [shade, rest.shade]]) if (el) Object.assign(el.style, { left: whole(box.x), top: whole(box.y), width: whole(box.w), height: whole(box.h) });
}

class Component extends DcLite {
  state = {
    phase: 'boot',     // boot, stage (the clock alone, where the page opens), leaving (the clock goes to FACE), app, arriving (it comes back)
    // The stage keeps its backdrop, a colour of your own for it, and its pose. A kept value that is none of these is not taken.
    stageDrop: DROPS.includes(kept.get('pccweb.stageDrop')) ? kept.get('pccweb.stageDrop') : 'sky',
    stageOwn: ownColour(kept.get('pccweb.stageOwn')),
    stagePose: kept.get('pccweb.stagePose') === 'flat' ? 'flat' : 'stacked',
    barRest: false,       // the bar of the stage and the pointer are gone: nobody has moved for 3 s
    barFit: 0,            // how much that bar gives up to stay clear of the clock (barLevel)
    full: false,          // the page fills the screen
    lifted: false,        // the clock of the stage is off its floor: it folds or flies
    flying: false,        // the clock of the stage flies between FACE and the header, above the open app
    pocketHas: false,     // the clock is in the pocket of the header, or folds there. Else it is on FACE, or in the air
    docked: false, drawerOpen: false, hdrPose: 'open',
    facePose: (kept.get('pccweb.facePose')) || 'flat',
    // The front of the drawn clock: mitxela's smoked acrylic front, or the bare clock. Not every clock has the front.
    faceFront: (kept.get('pccweb.faceFront')) === 'bare' ? 'bare' : 'acrylic',
    section: 'display', theme: 'dark',
    watch: DL.START, flashed: null,           // DATALINK: what goes to the watch; how many of its bytes the light has shown
    mode: 'time',
    brightness: 0.85,
    // What a config.txt decides (modes, colon, zone, tolerances, brightness curve ...) comes from one, here the
    // app's own, later the clock's (runSettings). It is not written by hand here.
    ...CONFIG_DEFAULTS,
    currentMode: 'iso8601',
    gamma: 1.0,
    standby: false, diag: 'off',
    marqueeSpeed: 'std',
    // The brightness curve that the clock runs: what REVERT TO CLOCK goes back to. null until its file is read.
    deviceCurve: null,
    // The user's own brightness curves, kept in this browser: [{ name, pts: [[adc, dac] x5] }].
    dacPresets: (() => { try { return (JSON.parse(kept.get('pccweb.dacPresets') || '[]') || []).filter((p) => p && Array.isArray(p.pts) && p.pts.length === 5); } catch (e) { return []; } })(),
    // The light on the emulator's sensor. It starts with the same value (emu-driver.js).
    ambientAdc: 2600,
    // The editor of config.txt. cfgWrite: may this browser write to the clock's drive? Not before the user says so.
    cfgName: '', cfgSaid: '', cfgWrite: (kept.get('pccweb.cfgWrite') === '1'),
    // The data sources, kept in this browser. dsMode: how the form for a new one finds the value.
    // Only a list of sources is taken. Anything else under the name (an older form, a hand's edit) is no source.
    dataSources: (() => { try { const v = JSON.parse(kept.get('pccweb.dataSources') || '[]'); return Array.isArray(v) ? v.filter((s) => s && typeof s === 'object' && typeof s.id === 'string') : []; } catch (e) { return []; } })(),
    dsMode: 'json',
    // SIGNAL PATH: the filter's settings, from the recommended ones on; they are not kept. seed gives the model's
    // samples. source follows the state of the app (spSyncSource): 'real' are the samples of pccd, 'model' made-up ones
    // for a simulation, 'none' neither.
    sp: { K: PF_REC.k, window: PF_REC.window, group: PF_REC.group, floorUs: PF_REC.floorUs, corrRatio: PF_REC.corrRatio, seed: 0x9e37, source: 'none' },
    skyHeatmap: false, skyHorizon: false, skyTrails: true, skyLabels: true,
    appStale: false,   // the served app moved under this tab (pccd overlay refresh / Pages deploy) — offer a reload
    linkLost: null,    // the app waits for a clock: 'lost' (it was connected) | 'none' (pccd has no clock) | null
    localBand: null,   // hosted page's hand-off to the local app: 'detected' | 'blocked' | 'absent' | null (see localHandoff)
    cfgReopen: false,  // a CLOCK-drive handle is remembered but needs a click to re-open (permission not held)
    cfgNote: '',       // what to do when the drive of last time could not be read
    // SPAN (s): how far back the TRAILS and HEATMAP layers reach in the sky/map/globe views — each
    // trail is the whole span, age-faded; the heatmap is sky occupancy over the same span. Default
    // 45 min; a connected clock reaches back through pccd's recorder (24 h), else the live buffer.
    skyTrailAge: 2700,
    sigMedian: true, sigFilter: 'all',
    posWindow: 1800,
    globeTerm: true, globeTrails: true, globeLabels: false, globeGrat: true, globeRotate: true, globeClock: true,
    // GROUND TRACK: a globe or a flat map, with the same layers (globe…).
    groundProj: 'globe',
    monPaused: false, monAutoscroll: true, monFilter: '',
    rebootArm: false,
    hdrPop: false,   // is the menu of the connection open, in the header?
    // Does the simulation run? Three states, one at a time, and one firmware draws them all. STANDBY: the time of this
    // computer, and no measurements. SIMULATION: only when the user starts it, a virtual GPS, and labels that say so.
    // CONNECTED: a real clock.
    sim: false,
    btnHeld: null,        // the button under the clock that is held: 1, 2 or 'both'
    placeBad: null,       // which of the two numbers of a place set by hand is none
    hwCalibrate: false,   // the tool to place the buttons, screws and the sensor on the boards
    tick: 0,
  };

  componentDidMount() {
    this.els = this.els || {};
    this.faces = {};
    this.dressStage();                     // before the page is painted for the first time
    // The browser's recorder, for a real clock without pccd. It never records a simulation.
    try { this.telemetryLog = new TelemetryLog(); } catch (e) { this.telemetryLog = null; }
    // The browser's answer to "keep this log" (navigator.storage.persist) shows in the log's stats line.
    if (this.telemetryLog) this.telemetryLog.addEventListener('persist', () => this.setState({}));
    // Closing the tab is the normal way to leave — stamp the open session's disconnectAt so it
    // isn't orphaned (an un-stamped session never prunes and stretches the scrub timeline).
    window.addEventListener('pagehide', () => { try { this.endScroll(); } catch (e) {} try { this.telemetryLog && this.telemetryLog.endSession(); } catch (e) {} });
    this.hwConfig = this.loadHwConfig();   // editable board-furniture positions (calibration overlay)
    this.MM = { W: PANE.x1 - PANE.x0, H: PANE.h, PIN: PIVOT.fromSeam }; // one board in mm (clock-parts.js): 265.365 by 34.56, its pin 6 mm from the seam
    this.layStage();                       // the wall and the floor. The clock comes when its faces are there
    this.globeRot = { lon: -0.0015, lat: 51.4779 };   // Royal Observatory Greenwich — matches the emulator's default observer
    const savedTheme = kept.get('pccweb.theme') === 'light' ? 'light' : 'dark';
    document.documentElement.dataset.theme = savedTheme;
    document.documentElement.dataset.front = this.state.faceFront;   // the link of the hinge takes its material from it
    const savedSec = kept.get('pccweb.section');
    this.setState({
      theme: savedTheme,
      section: savedSec && this.SECTIONS.includes(savedSec) ? savedSec : 'display',
    }, () => this.paintBar());
    this.state.pocketHas = this.state.section !== 'display';
    const still = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)');
    this.reduced = still && still.matches;
    // The person may change it while the page is open. A clock on its way is in its place at once then, and the
    // globe stops, as at the load.
    if (still) still.addEventListener('change', (e) => { this.reduced = e.matches; this.settleClock(); if (e.matches) this.setState({ globeRotate: false }); });
    if (this.reduced) this.state.globeRotate = false;
    // Where the firmware in this page comes from, for UPDATES. build.mjs writes it; without a build there are dashes.
    fetch('build-info.json').then((r) => (r.ok ? r.json() : null)).then((j) => {
      if (j && j.fwSha) { this.buildInfo = j; this.setState({}); }
    }).catch(() => {});
    Promise.all([import('./clockface.js?v=97'), import('./clockface-svg.js?v=121'), import('./sim.js?v=115'), import('./charts.js?v=117'), import('./realdev.js?v=139'), import('./emu-driver.js?v=66'), import('./ppsts.js?v=20'), import('./settings-bin.js?v=7')]).then(([CF, CFSVG, SIM, CH, RD, ED, PT, SB]) => {
      this.CF = CF; this.CFSVG = CFSVG; this.SIM = SIM; this.CH = CH; this.RD = RD; this.ED = ED; this.PT = PT; this.SB = SB;
      try { for (const k of ['pccweb.cuckoo', 'pccweb.skyHist.sim']) kept.remove(k); } catch (e) {}   // kept by earlier versions, read by nothing now
      this.session = SIM.createSession();
      this.realdev = RD.createRealDevice(this.session); // real Mk IV over Web Serial -> same session.S
      // ONE RECORDER: with no pccd recorder behind this connection, the browser keeps the clock's stream
      // (every line in, every command out, stamped as they happen) for REVIEW to replay.
      this.realdev.setDropHandler(() => this.clockLost());
      this.realdev.setTrafficTap((ms, text, tx) => { if (this.browserRecords()) this.telemetryLog.recordLine(ms, text, tx); });
      // pccd bridge presence: probed at boot and refreshed every 15 s. Drives the Connection
      // room's live BRIDGE row and un-gates CONNECT DEVICE in browsers without Web Serial.
      const probeBridge = this.askPccd = () => {
        if (this._pccdUpdating) return;   // don't null bridgeInfo mid-update — it would unmount the panel + its live progress
        return this.realdev.detectBridge().then((j) => {
        const next = j || null, prev = this.state.bridgeInfo;
        // One answer that gets lost says nothing about pccd: the question has 350 ms, and pccd may be busy. What the
        // app knows stays, and it asks once more a second later. Two in a row: pccd is gone.
        clearTimeout(this._askAgain);
        if (!next && prev && !this._pccdMissed) { this._pccdMissed = true; this._askAgain = setTimeout(probeBridge, 1000); return; }
        this._pccdMissed = false;
        // A different pccd (updated, restarted, or gone) may answer the per-satellite / position series differently.
        if ((next && next.version) !== (prev && prev.version)) { this._archTrail = null; this._archTrailNone = false; this._archHist = null; this._archPosNone = false; this._horizon = null; }
        if (JSON.stringify(next) !== JSON.stringify(prev || null)) this.setState({ bridgeInfo: next });
        // A recorder came or went: the archive changes source (pccd's record, else the browser log).
        if (!!(next && next.history) !== !!(prev && prev.history)) this._arch = null;
        // The hosted page with a daemon on this machine: offer the local app, or go there if that is remembered.
        this.localHandoff(next);
        if (!this.state.linkLost) this.keepConnected(next);   // while it waits, its own shorter timer runs
        // The clock's drive appeared under a live bridge connection → config.txt reads itself, no click.
        if (next && next.drive && !(prev && prev.drive) && this.session && this.session.S.real && this.realdev.transport && this.realdev.transport() === 'bridge') this.readClockDrive('auto');
        // First time we see a bridge this session, check GitHub once for a newer pccd (prompts in UPDATES).
        if (next && !this._pccdChecked) { this._pccdChecked = true; setTimeout(() => this.checkPccdUpdate(false), 600); }
        // ...and, for a web-refresh-capable daemon, compare the served app to the latest on Pages.
        if (next && next.webrefresh && !this._appChecked) { this._appChecked = true; setTimeout(() => this.checkAppFromPages(), 750); }
        // Keep the archive panels fed: self-healing (a first fetch can race module/bridge readiness)
        // and cheap (fetchArchive caches for 60 s and no-ops without a recorder).
        if (next && next.history) this.fetchArchive();
      }).catch(() => {});
      };
      try { this._localDismissed = sessionStorage.getItem('pcc.localDismissed') === '1'; } catch (e) { this._localDismissed = false; }
      try { this._left = sessionStorage.getItem('pcc.left') === '1'; } catch (e) { this._left = false; }
      this._tries = 0;
      probeBridge();
      this.bridgeTimer = setInterval(probeBridge, 15000);
      // The WASM firmware emulator draws every clock face. It loads in the background, and the render loop
      // waits for this.emu. A control, or a clock's own file, may have been quicker: then it takes that text.
      const text = this.cfgEd.runningText;
      this.emuReady = ED.createEmuDriver({ config: text }).then((d) => {
        this.emu = d; this._emuLast = performance.now();
        const live = this.appMode() === 'connected';
        d.setLive(live);
        d.setLocation(this.here.lat, this.here.lon, this.here.src);
        if (live || this.cfgEd.runningText !== text) this.runSettings(live);   // a clock has no place until its fix
      }).catch((e) => console.error('[pcc] emu init failed:', e));
      CH.loadLand().then((l) => { this.land = l; this.landTried = true; if (this.state.section === 'ground') this.drawChart(this.state.groundProj === 'flat' ? 'map' : 'globe'); });
      this.ready = true;
      this.onTickStats();
      for (const k of Object.keys(this.els)) this.initEl(k, this.els[k]);
      if (this.props.entry === 'skip') this.jumpToApp();
      else this.toStage();
      this.startLoops();
    });
    this.onResize = () => this.handleResize();
    window.addEventListener('resize', this.onResize);
    this.onKey = (e) => {
      const t0 = e.target, tag0 = t0 && t0.tagName;
      // A control that went away has given its focus to this one (render). A key that is still down does not press it.
      if (this._handed && (e.key === 'Enter' || e.key === ' ')) {
        if (e.repeat && t0 === this._handed) { e.preventDefault(); return; }
        if (!e.repeat) this._handed = null;
      }
      const typing = tag0 === 'INPUT' || tag0 === 'TEXTAREA' || tag0 === 'SELECT' || (t0 && t0.isContentEditable);
      if (this.state.phase === 'stage' || this.state.phase === 'arriving') { this.stageKey(e, typing || tag0 === 'BUTTON'); return; }
      if (this.state.phase !== 'app') return;
      // Open puts the focus on Clock only. An Enter that is still down from Open does not press it.
      if (e.repeat && (e.key === 'Enter' || e.key === ' ') && t0 && t0 === this.els.clockOnly) { e.preventDefault(); return; }
      if (e.key === 'Escape' && this.closeTop()) { e.preventDefault(); return; }
      // 1, 2, 3… open the rooms in the order of the rail.
      const room = !typing && !e.ctrlKey && !e.metaKey && !e.altKey && this.RAIL[+e.key - 1];
      if (room) { e.preventDefault(); this.goRoom(room); }
    };
    window.addEventListener('keydown', this.onKey);
    window.addEventListener('keyup', (e) => { if (e.key === 'Enter' || e.key === ' ') this._handed = null; });
    document.addEventListener('focusout', (e) => { if (e.target === this._handed) this._handed = null; });
    // The status menu closes at a click beside it.
    this.onPointerDown = (e) => { const menu = this.els.statusMenu; if (this.state.hdrPop && menu && !menu.contains(e.target)) this.setState({ hdrPop: false }); };
    document.addEventListener('pointerdown', this.onPointerDown);
    // A page that is out of sight plays no animation. The clock is in its place at once.
    this.onVis = () => {
      if (document.visibilityState === 'hidden') { this._lit = null; this.settleClock(); }      // the browser has let the wake lock go
      else this.stayLit();
    };
    document.addEventListener('visibilitychange', this.onVis);
    document.addEventListener('fullscreenchange', () => this.onFullScreen());
    // Before anything on the page gets it: a touch may be for the bar only.
    for (const type of ['pointermove', 'pointerdown', 'click']) window.addEventListener(type, (e) => this.onStagePointer(e), true);
    if (document.fonts) document.fonts.ready.then(() => this.fitBar());
  }

  // DATALINK is not on the page yet: its light is a preview that no watch can read. DATALINK_SHOW brings the room in.
  get DATALINK_SHOW() { return false; }
  get SECTIONS() { return this.RAIL.flatMap((room) => this.ROOMS[room]); }

  // ---------- refs ----------
  ref(name) {
    this._refs = this._refs || {};
    if (!this._refs[name]) {
      this._refs[name] = (el) => {
        this.els = this.els || {};
        if (el) { this.els[name] = el; if (this.ready) this.initEl(name, el); }
        else { delete this.els[name]; this.dropEl(name); }
      };
    }
    return this._refs[name];
  }

  initEl(name, el) {
    const faceDefs = {
      entryDate: { rows: ['date'] }, entryTime: { rows: ['time'] },
      hdrDate: { rows: ['date'] }, hdrTime: { rows: ['time'] },
      dispDate: { rows: ['date'] }, dispTime: { rows: ['time'] },
    };
    if (faceDefs[name]) {
      if (this.faces[name]) this.faces[name].destroy();
      // Every board renders with the crisp SVG face: it draws into a holder that fills the
      // same box the canvas would (sizeFaceCanvas makes canvases fill their holder), and the
      // underlying <canvas> ref is hidden. Because the holder is inset:0 in the board half,
      // the SVG rides the fold animation (which transforms the halves) for free. The app's
      // render loop drives it via render(now) exactly like the canvas faces.
      const useSvg = !!this.CFSVG;
      let f;
      if (useSvg) {
        el.style.display = 'none';
        const prev = el.parentElement.querySelector('.cf-svg');
        if (prev) prev.remove();
        const holder = document.createElement('div');
        holder.className = 'cf-svg';
        holder.style.cssText = 'position:absolute;inset:0';
        el.parentElement.appendChild(holder);
        const faceOpts = Object.assign({}, faceDefs[name], { tokens: this.faceTokens() });
        // Every board carries the real furniture — switch-cover buttons, edge screws, light sensor —
        // identically in ALL views (open display, the stage, AND the menu-bar miniature), so the
        // clock always reads as the same physical object. Interaction (button taps, calibration drag)
        // is wired only on the full-size boards; the tiny header clock shows the furniture but is inert.
        if (name === 'dispDate' || name === 'dispTime' || name === 'entryDate' || name === 'entryTime' ||
            name === 'hdrDate' || name === 'hdrTime') {
          faceOpts.hardware = true;
          faceOpts.front = this.state.faceFront;
          faceOpts.hwSpec = this.hwConfig;
          if (name !== 'hdrDate' && name !== 'hdrTime') {
            faceOpts.onButtonDown = (btn) => this.onFaceButtonDown(btn);
            faceOpts.onButtonUp = (btn) => this.onFaceButtonUp(btn);
            faceOpts.hwCalibrate = !!this.state.hwCalibrate;
            faceOpts.onHwMove = (id, mm) => this.onHwMove(id, mm);
          }
        }
        f = this.CFSVG.createClockFaceSVG(holder, faceOpts);
      } else {
        f = this.CF.createClockFace(el, Object.assign({}, faceDefs[name], { tokens: this.faceTokens() }));
      }
      this.faces[name] = f;
      this.blankFace(f);                    // before the browser has seen it: a new face is dark at once, with no fade
      if (name === 'hdrDate' || name === 'dispDate') f.setInverted(true);
      if (name === 'entryDate') f.setInverted(!!this.rig && this.rig.pose === 'flat');
      if (name === 'hdrDate' || name === 'hdrTime') this.sizeHdrBar(); // faithful miniature — board aspect + hinge
      if (name === 'dispDate' || name === 'dispTime') this.sizeDispBar();
      f.render(Date.now());
      return;
    }
    if (name === 'reviewCanvas') {
      let dragging = false;
      el.style.touchAction = 'pan-y'; el.style.cursor = 'ew-resize';      // a finger that moves sideways chooses the moment, up and down it scrolls the page
      el.addEventListener('pointerdown', (e) => { dragging = true; try { el.setPointerCapture(e.pointerId); } catch (x) {} this._reviewPointer(e); });
      el.addEventListener('pointermove', (e) => { if (dragging) this._reviewPointer(e); });
      const up = () => { dragging = false; };
      el.addEventListener('pointerup', up); el.addEventListener('pointercancel', up);
      return;
    }
    if (name === 'main') { el.addEventListener('scroll', () => this.onRoomScroll()); return; }
    if (name === 'hwJson') { el.value = JSON.stringify(this.hwConfig, null, 2); return; }
    if (name === 'cfgEditor') { el.value = this.cfgEd.text; return; }
    if (name === 'tzSel' || name === 'mxSel') { this.fillLists(); return; }
    if (name === 'cfgFile') {
      el.addEventListener('change', async (e) => {
        const file = e.target.files && e.target.files[0];
        if (!file) return;
        const came = fromBytes(new Uint8Array(await file.arrayBuffer())).text.replace(/^\ufeff/, '');
        // A clock keeps what it has learned about its own crystals: the file may be from another clock.
        const text = this.cfgEd === this.appCfg ? came : withModelOf(came, this.cfgEd.text);
        // The list shows its whole difference. Nothing is sent yet.
        this.cfgEd.edit(text);
        e.target.value = '';                         // the same file can be picked again
        this.fillCfgEditor(); this.setState({ cfgSaid: text === came ? '' : 'The clock keeps its own temperature model.' });
      });
      return;
    }
    if (name === 'globe') { this.bindGlobe(el); this.drawChart('globe'); return; }
    if (name === 'dacCurve') { this.bindDacCurve(el); this.drawChart('dacCurve'); return; }
    if (name === 'monLog') { this.scrollLog(true); return; }
    if (name === 'signalPath') { this.spCompute(); this.drawChart('signalPath'); return; }   // paint on mount; the timing room-hook kicks the intro sweep
    if (['sky', 'cn0elev', 'cn0time', 'posScatter', 'dop', 'cont', 'phase', 'stair', 'ppmtemp', 'adev', 'archOffset', 'archAux', 'archSky', 'map'].includes(name)) this.drawChart(name);
  }

  dropEl(name) {
    if (this.faces && this.faces[name]) { this.faces[name].destroy(); delete this.faces[name]; }
  }

  // ---------- tokens ----------
  hexC(c) { c = c.replace('#', ''); if (c.length === 3) c = c.split('').map((x) => x + x).join(''); return [0, 2, 4].map((i) => parseInt(c.slice(i, i + 2), 16)); }
  mix(a, b, t) { const pa = this.hexC(a), pb = this.hexC(b); return '#' + pa.map((v, i) => Math.round(v + (pb[i] - v) * t).toString(16).padStart(2, '0')).join(''); }
  rgba(c, a) { const p = this.hexC(c); return 'rgba(' + p[0] + ',' + p[1] + ',' + p[2] + ',' + a + ')'; }

  faceTokens() {
    const cs = getComputedStyle(document.documentElement);
    const v = (n, fb) => (cs.getPropertyValue(n).trim() || fb);
    const led = v('--face-led', '#ff3b2e'), inset = v('--inset', '#040506'), dim = v('--face-dim', '#44464c'), smoked = v('--face-dim-smoked', '#15161b');
    const glow = Math.max(0, Math.min(1, this.props.glowIntensity != null ? this.props.glowIntensity : 0.55));
    const ghost = Math.max(0, Math.min(1, this.props.ghostIntensity != null ? this.props.ghostIntensity : 1));
    return { led, inset, ledDim: this.mix(inset, dim, ghost), ledDimSmoked: this.mix(inset, smoked, ghost), ledGlow: this.rgba(led, glow) };
  }

  /// The colours for a canvas. One in a frame with a theme of its own (data-theme: a plot is dark on the light page too)
  /// has the colours of that frame, any other one those of the page.
  tok(canvas) {
    const page = document.documentElement, from = (canvas && canvas.closest && canvas.closest('[data-theme]')) || page, theme = from.dataset.theme;
    this._toks = this._toks || {};
    if (!this._toks[theme]) {
      const cs = getComputedStyle(from), g = (n) => cs.getPropertyValue(n).trim();
      this._toks[theme] = {
        inset: g('--inset'), bg: g('--bg'), panel: g('--panel'), strip: g('--strip'),
        line: g('--line'), line2: g('--line2'), lineSoft: g('--line-soft'), txt: g('--txt'), txt2: g('--txt2'), txt3: g('--txt3'), txtHi: g('--txt-hi'),
        led: g('--led'), lock: g('--lock'), acq: g('--acq'), none: g('--none'),
        gps: g('--gps'), glo: g('--glo'), gal: g('--gal'), bds: g('--bds'),
      };
    }
    return this._toks[theme];
  }

  // ---------- face state ----------
  // The firmware shows a text without scrolling it, so the app sends a long one part by part, to the clock and to the
  // emulator. These lines are in no log and not in the settings.
  marqueeTick() {
    const s = this.state, now = Date.now();
    if (s.mode !== 'text' || s.standby || s.diag !== 'off') return;
    if (this._mq && now - this._mq < ({ slow: 520, std: 300, fast: 150 }[s.marqueeSpeed] || 300)) return;
    const part = nextScroll(s.text, (this.marqOff || 0) + 1);
    if (part == null) return;
    this._mq = now; this.marqOff = (this.marqOff || 0) + 1;
    if (this.emu) this.emu.configLine('text = ' + part);
    // A clock that is just back gets nothing: the text may be one that was typed while the app waited.
    if (this.appMode() === 'connected' && !this._connecting && this.realdev) this.realdev.send('text = ' + part);
  }
  // A clock keeps the last line that it got. When the app goes, a text that scrolled is there from its start.
  endScroll() {
    const s = this.state;
    if (this.appMode() === 'connected' && s.mode === 'text' && !s.standby && s.diag === 'off' && nextScroll(s.text, 0) != null) this.command(textLine(s.text));
  }
  // Absolute ms → the "YYYY-MM-DDTHH:mm" local wall-clock string a datetime-local input wants
  // (and reads back the same way).
  msToLocalInput(ms) { const d = new Date(ms); return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16); }
  // A preset both sets the target AND writes it into the datetime-local field — otherwise the
  // input stays blank and the preset looks like it did nothing (it had set the target silently).
  setCdTarget(ms) {
    if (this.els.cdInput) this.els.cdInput.value = this.msToLocalInput(ms);
    this.set2({ countdownTo: ms, mode: 'countdown', standby: false, diag: 'off' });
  }
  allFaces(fn) { for (const k of Object.keys(this.faces || {})) { const f = this.faces[k]; if (!f) continue; try { fn(f, k); } catch (e) {} } }

  /// 'down': the app is open, and nobody sees the stage. 'fly': only its clock is there, on its way over the open app.
  get stageShows() { return this.state.phase !== 'app' ? 'up' : this.state.flying ? 'fly' : 'down'; }
  /// The clock is not on FACE, or is still in the air.
  get bayAway() { return this.state.phase !== 'app' || this.state.flying || this.state.pocketHas; }
  /// A face that nobody sees: of the stage's clock while the stage is down, of the clock on FACE while it is away, of the
  /// header's while its pocket is empty. No painter spends time on it. Who brings it back paints it first (repaintFace).
  unseen(name) {
    if (name === 'entryTime' || name === 'entryDate') return this.stageShows === 'down';
    if (name === 'dispTime' || name === 'dispDate') return this.bayAway;
    return this.hdrEmpty && (name === 'hdrTime' || name === 'hdrDate');
  }
  // The faces of the clock: the stage, the header and FACE. The firmware in the emulator draws them all (driveEmu).
  EMU_FACES = ['entryTime', 'entryDate', 'hdrDate', 'hdrTime', 'dispDate', 'dispTime'];


  // Which of the three states are we in (see [[pcc-web-three-state-model]]). Exactly one data
  // source drives the renderer: a real clock (connected), the virtual GPS (simulation), or nothing
  // but the host clock (standby). A real device always wins — the firm rule: sim and real never mix.
  appMode() {
    const S = this.session && this.session.S;
    if (S && S.real) return 'connected';
    return this.state.sim ? 'simulation' : 'standby';
  }

  // ---- hosted → local hand-off -----------------------------------------------------------------------
  // pcc.ptrl.ws is the app for everyone; a machine running pccd has a better copy of the SAME app at
  // localhost:4192 — same-origin with the bridge (every browser, no local-network prompts), the flight
  // recorder behind it, the clock's drive readable. The hosted page's job is to say so the moment it can
  // tell, and to stop asking once answered. The remembered preference (pcc.openLocal): ASK (default)
  // shows the band when a daemon answers the probe; ALWAYS goes straight there — in a browser that cannot
  // probe loopback from https (Safari) it goes blind, so pccd being up is then on you; STAY HOSTED never
  // mentions it. `?hosted` on the URL overrides ALWAYS for one visit (the local page links back that way).
  hostedPage() { try { return location.protocol === 'https:' && !/^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname); } catch (e) { return false; } }
  // Served over https from a real host, in a browser with no loopback carve-out → the local bridge is
  // unreachable from this page whatever the daemon is doing (the probe never leaves the browser).
  bridgeProbeBlocked() { return this.hostedPage() && !(typeof window !== 'undefined' && window.chrome); }
  localPref() { try { return kept.get('pcc.openLocal') || 'ask'; } catch (e) { return 'ask'; } }
  setLocalPref(v) { try { kept.set('pcc.openLocal', v); } catch (e) {} this.setState(v === 'ask' ? {} : { localBand: null }); }
  stayHosted() { try { return /(^|[?&#])hosted(=|&|$)/.test(location.search + location.hash); } catch (e) { return false; } }
  openLocalApp() { try { location.href = LOCAL_APP_URL + '?from=hosted'; } catch (e) {} }
  localHandoff(bridge) {
    if (!this.hostedPage() || this.stayHosted()) return;
    const pref = this.localPref();
    if (bridge) {
      if (pref === 'always') {
        if (this._localWent) return;
        this._localWent = true;
        if (this.session && this.session.log) this.session.log('rx', 'pccd on this machine. Opening the local app (ALWAYS OPEN LOCAL). Add ?hosted to the URL to stay.');
        this.openLocalApp(); return;
      }
      if (pref === 'ask' && !this._localDismissed && this.state.localBand !== 'detected') this.setState({ localBand: 'detected' });
      return;
    }
    // No answer. ALWAYS in a browser that cannot probe goes anyway; everyone else hears about it when they
    // try to connect (connectRealDevice), which is when it matters.
    if (pref === 'always' && this.bridgeProbeBlocked() && !this._localWent) { this._localWent = true; this.openLocalApp(); }
  }
  // ---------- sky-history persistence ----------
  // The SKY accumulations (az/el trails, ground tracks, C/N0 + pos/DOP/fix histories) build up over
  // hours and used to die on every reload. The clock's are kept, so a reload or a lost connection gets the
  // sky back. A simulation computes its own at each start.
  // What is kept is of one clock, and says which: the port as its connection names it (S.portLabel). Through pccd
  // that is the port's path, which holds the clock's serial number on a Mac. Web Serial gives the USB IDs alone, the
  // same for every Mk IV. Another clock does not get this history, and neither does one kept without the mark.
  SKY_HIST = 'pccweb.skyHist.real';
  saveSkyHistory() {
    const S = this.session && this.session.S;
    if (!S || !S.connected || !S.real || this._reviewing) return;   // REVIEW's S is the replayed past, not this sky
    const m2a = (m) => [...m.entries()];
    const paint = !!this.pccdRecorder();
    const payload = {
      v: 2, clock: S.portLabel || '', savedAt: Date.now(), obs: S.obs ? { lat: S.obs.lat, lon: S.obs.lon } : null,
      trails: m2a(S.trails), gtrails: m2a(S.gtrails),
      // With a pccd archive on the bridge host, that is the system of record — this store becomes a
      // paint cache for instant reload, so the bulky series keep only a short tail. Web Serial (no
      // daemon) keeps the full depth: nothing else records it.
      cn0: [...S.cn0Hist.entries()].map(([k, h]) => [k, h.slice(paint ? -120 : -600)]),
      posHist: paint ? S.posHist.slice(-600) : S.posHist,
      dopHist: paint ? S.dopHist.slice(-600) : S.dopHist,
      fixHist: paint ? S.fixHist.slice(-600) : S.fixHist,
    };
    if (kept.set(this.SKY_HIST, JSON.stringify(payload))) return;
    // Not stored, as with a full quota: once more without the bulkier histories. The sky trails are the part people miss.
    payload.cn0 = []; payload.posHist = []; payload.dopHist = []; payload.fixHist = [];
    kept.set(this.SKY_HIST, JSON.stringify(payload));
  }
  restoreSkyHistory() {
    const S = this.session && this.session.S;
    if (!S) return;
    let p = null;
    try { p = JSON.parse(kept.get(this.SKY_HIST) || 'null'); } catch (e) {}
    if (!p || p.v !== 2 || p.clock !== (S.portLabel || '')) return;
    if (Date.now() - p.savedAt > 12 * 3600e3) return;   // half a sidereal lap — older sky is stale
    // Adopt the saved observer BEFORE restoring, so the connect-time obs-seed (realdev.js: first
    // GGA clears the trails when the fix moved >1e-4 deg from S.obs) sees the location the history
    // was actually collected at. Same place -> the seed is a no-op and the restored sky survives;
    // genuinely moved -> the seed still (correctly) clears the now-stale trails. Without this the
    // restore was wiped ~1 s after connect for every user not sitting at the default meridian.
    if (p.obs && Number.isFinite(p.obs.lat) && Number.isFinite(p.obs.lon) && S.obs && !S.obsUserSet) {
      S.obs.lat = p.obs.lat; S.obs.lon = p.obs.lon;
    }
    const into = (arr, m) => { for (const [k, v] of arr || []) if (!m.has(k)) m.set(k, v); };
    into(p.trails, S.trails); into(p.gtrails, S.gtrails); into(p.cn0, S.cn0Hist);
    if (!S.posHist.length && p.posHist) S.posHist.push(...p.posHist);
    if (!S.dopHist.length && p.dopHist) S.dopHist.push(...p.dopHist);
    if (!S.fixHist.length && p.fixHist) S.fixHist.push(...p.fixHist);
    if (this.session.log) this.session.log('rx', 'sky history restored (saved ' + Math.round((Date.now() - p.savedAt) / 60000) + ' min ago)');
  }

  // STANDBY face: the user's own system time, no GPS fix. Big row = HH:MM:SS (24h), the three
  // sub-second digits DASHED (honest "no fix" — exactly what a real Mk IV shows before it locks),
  // decimal point off, colon steady (no PPS heartbeat to sync to). Same firmware-shaped frame the
  // emulator emits, so it flows through applyDeviceFrame unchanged — no fabricated precision.
  // The clock's menu works without GPS, so Standby has it too: the firmware's text on the date row, over the time of
  // this computer. (In a simulation and with a clock the firmware draws both rows, and keeps its time under the menu.)
  paintStandby() {
    const ms = Date.now(), menu = this.emu && this.emu.menuState().row ? this.emu.frame() : null;
    // The row of a second comes 0.1 s before it, as from the firmware. The menu has none while its time stands still.
    this.paintFaceAt(ms, menu, menu ? null : { laid: Math.floor((ms + 100) / 1000), lit: Math.floor(ms / 1000) });
  }
  // Start / stop SIMULATION: the emulator becomes a simulated clock, and the session reads what it sends (sim.js). A clock and a simulation never run together: the clock wins.
  setSim(on) {
    on = !!on;
    const S = this.session && this.session.S;
    if (!S || on === !!this.state.sim || (on && S.real)) return;
    if (this._reviewing) this.exitReview();  // REVIEW has S: give it back first
    if (on && (this.cfgEd !== this.appCfg || this._connecting || this.state.linkLost)) this.stopWaiting();
    this.setState({ sim: on });
    this._emuLast = performance.now();       // resume the emulator cleanly (no dt spike from the pause)
    if (on) {
      this.runSettings(true);                // the simulated clock powers on
      this.session.connect(); this.session.log('tx', 'SIMULATION START');
      if (this.home.src === 'default') this.geolocate(true);   // the one time that the app asks without a click on a location button
    } else {
      // What belongs to the simulation goes with it: its telemetry, its place and its switches.
      if (S.connected && !S.real) { this.session.disconnect(); this.session.log('tx', 'SIMULATION STOP'); }
      if (this.emu) this.emu.setSignal(true);
      if (!S.real) { this.runSettings(true); this.goHome(); }
    }
  }

  // ---------- the observer's place ----------
  // `here` is where the face and the sky are computed for. `home` is the app's own place: Greenwich, or the one set
  // in Standby. A simulation starts at home and may go elsewhere, a clock brings its own fix, and after both the app
  // is home again. src: default · denied · device (the browser's location) · manual · clock · none (no fix yet).
  home = { lat: 51.4779, lon: -0.0015, src: 'default' };
  here = this.home;
  placeName() { return { default: 'DEFAULT', denied: 'LOCATION DENIED', device: 'THIS COMPUTER', manual: 'SET BY HAND', clock: 'CLOCK GPS', none: 'NO FIX' }[this.here.src]; }
  // The place of the sky and the grid on this page. No `lat`: a clock without a fix so far, or none at the time that
  // REVIEW shows.
  placeShown() {
    const F = this.session && this.session.S.fix, { lat, lon, src } = this.here;
    if (this._reviewing) return F.valid ? { lat: F.lat, lon: F.lon, name: 'RECORDED FIX' } : { name: 'NO FIX' };
    if (src === 'none') return { name: 'NO FIX' };
    return { lat, lon, name: src === 'clock' && !(F && F.valid) ? 'LAST FIX' : this.placeName() };
  }
  setPlace(lat, lon, src) {
    const S = this.session && this.session.S, mode = this.appMode();
    if (!S || !(Math.abs(lat) <= 90 && Math.abs(lon) <= 180) || (mode === 'connected') !== (src === 'clock')) return;
    const moved = Math.max(Math.abs(lat - S.obs.lat), Math.abs(lon - S.obs.lon));
    this.here = { lat, lon, src };
    if (mode === 'standby') this.home = this.here;
    // What the user has typed stays in a field. Another place takes its room.
    if (src !== 'manual') for (const [k, v] of [['emuLat', lat], ['emuLon', lon]]) { const el = this.els[k]; if (el && el !== document.activeElement) el.value = v.toFixed(4); }
    S.obs.lat = lat; S.obs.lon = lon; S.obsUserSet = src === 'manual';
    if (this.emu) this.emu.setLocation(lat, lon, src);
    if (moved > 1) this.globeRot = { lat, lon };
    if (mode === 'simulation' && moved) { this.session.disconnect(); this.session.connect(); }   // its sky is computed for one place
    this.setState({ placeBad: null });
  }
  // The place of the two fields on FACE.
  placeByHand() {
    const typed = (el) => (el && String(el.value).trim() ? +el.value : NaN), lat = typed(this.els.emuLat), lon = typed(this.els.emuLon);
    const bad = { lat: !(Math.abs(lat) <= 90), lon: !(Math.abs(lon) <= 180) };
    if (bad.lat || bad.lon) this.setState({ placeBad: bad }); else this.setPlace(lat, lon, 'manual');
  }
  goHome() { if (!this._reviewing) this.setPlace(this.home.lat, this.home.lon, this.home.src); }
  // Ask the browser. The answer counts only while the app is still in the state that asked.
  geolocate(auto) {
    const mode = this.appMode();
    if (mode === 'connected' || typeof navigator === 'undefined' || !navigator.geolocation) return;
    const then = (fn) => (p) => { if (this.appMode() === mode && !this._reviewing) fn(p); };
    navigator.geolocation.getCurrentPosition(
      then((p) => this.setPlace(p.coords.latitude, p.coords.longitude, 'device')),
      then(() => { if (this.here.src === 'default') this.setPlace(this.here.lat, this.here.lon, 'denied'); }),
      { timeout: 8000, maximumAge: auto ? 600000 : 60000 });
  }
  /// What the clock of session `S` has reported of itself, as far as it still holds at `now` (ms), for the emulator that
  /// draws its picture. Without pulses it sends no temperature.
  selfReport(S, now) { return { temp: S.pps.lastEdge && now / 1000 - S.pps.lastEdge < 10 ? S.pps.temp : null, cal: S.pps.calerr, calibrated: S.pps.calibrated, light: lightOf(S, now), tc: S.tc, adev: S.stab && S.stab.adev }; }
  driveEmu() {
    if (this._reviewing) {   // REVIEW: the face shows the firmware at the playhead, else its wall-clock time
      // The live emulator keeps time behind REVIEW (no lines reach it: realdev holds them), so exit finds
      // it on the current second, not the one REVIEW began on. Standby does not tick it.
      if (this.emu && this.appMode() !== 'standby') {
        const t = performance.now();
        this.emu.tick(t - (this._emuLast || t));
        this._emuLast = t;
      }
      const shown = this.paintReviewEmu();
      if (shown !== this._rvEmuShown) { this._rvEmuShown = shown; this.setState({}); }   // the rack reads it
      if (!shown) this.paintFaceAt(((this._review && this._review.playT) || 0) * 1000);
      return;
    }
    const mode = this.appMode();
    if (mode === 'standby' || !this.emu) {   // STANDBY: honest host time, no GPS, no virtual anything
      // Self-healing, not edge-triggered: assert live=false EVERY frame we're not CONNECTED. A
      // stuck live flag (any _emuLive mirror desync — remounts, mid-transition edges) silently
      // froze the virtual GPS mid-acquisition: clock ticking, sats aged to 0, fix never arriving.
      if (this.emu) {
        this.emu.setLive(false); this._emuLive = false;
        const t = performance.now();
        this.emu.idle(t - (this._idleLast || t));
        this._idleLast = t;
        this.followButtons();
      }
      this.paintStandby();
      return;
    }
    if (mode === 'connected') {
      // CONNECTED — feed the real Mk IV's own NMEA into the firmware renderer so it reconstructs
      // the physical clock's display WITH its real fix. Switch the renderer off the virtual GPS.
      const log = this.session.S.nmeaLog || [];
      if (!this._emuLive) {
        this.emu.setLive(true);
        this._emuLive = true;
        // Track fed sentences by OBJECT IDENTITY, not array index. S.nmeaLog is front-trimmed at 420
        // (realdev), so an absolute cursor silently stops matching once the cap is hit — that froze the
        // clock ~40 s after connect, looping the last second. A WeakSet feeds each sentence exactly
        // once, survives the splice (GC-safe), and needs no per-item seq field (version-skew proof).
        this._fedNmea = new WeakSet();
        for (const it of log) if (it && typeof it === 'object') this._fedNmea.add(it);   // skip the backlog; feed from now on
        this._lastPpsSec = null;
      }
      this.emu.reported(this.selfReport(this.session.S, Date.now()));
      const t = performance.now();
      for (let i = 0; i < log.length; i++) {
        const it = log[i];
        if (!it || typeof it !== 'object' || this._fedNmea.has(it)) continue;
        this._fedNmea.add(it);
        if (it.dir !== 'rx' || it.err || typeof it.text !== 'string' || it.text[0] !== '$') continue;
        // The line names the second that has begun, so its pulse comes first: after the line, it would begin the next one.
        // One pulse for each second, though several lines name it.
        const sec = pulseOf(it.text);
        if (sec !== null && sec !== this._lastPpsSec) {
          const from = this._emuLast || t, at = Math.min(t, Math.max(from, t - (Date.now() - it.t)));      // when the line came
          this._lastPpsSec = sec; this.emu.pulsePps(at - from); this._emuLast = at;
        }
        this.emu.feedLine(it.text);
      }
      // The observer is where the clock's own fix is. Only a real move counts (0.0001 degree, about 10 m).
      const F = this.session.S.fix, at = this.here;
      if (F && F.valid && (at.src !== 'clock' || Math.abs(F.lat - at.lat) > 1e-4 || Math.abs(F.lon - at.lon) > 1e-4)) this.setPlace(F.lat, F.lon, 'clock');
    } else {   // NOT connected → the virtual GPS owns the firmware. Unconditional (same self-healing
      // rationale as the standby branch): setLive(false) is a boolean store, free at frame rate.
      this.emu.setLive(false); this._emuLive = false;
    }
    const t = performance.now();
    this.emu.tick(t - (this._emuLast || t));
    this._emuLast = t;
    this.followButtons();
    this.paintEmuFrame();
  }

  // Read the firmware's latched segment buffers and push them onto the six emulator-driven faces.
  // emu: the live emulator, or REVIEW's private one.
  paintEmuFrame(emu = this.emu) {
    const frame = this._frame = emu.frame();
    if (emu !== this.emu) frame.dateRows = null;       // in REVIEW its time stands still, and no row comes
    const colon = emu.colonName();
    // boot reveal: multiply brightness by the driver's 0..1 fade so a reboot goes blank then fades in.
    const bright = Math.pow(this.state.brightness, this.state.gamma) * (emu.reveal ? emu.reveal() : 1);
    for (const k of this.EMU_FACES) {
      const f = this.faces[k];
      if (!f) continue;
      this.blankFace(f);
      if (this.unseen(k)) continue;
      // Track colon/brightness PER FACE: dc-lite may recreate a face (new object) whose colon
      // defaults to heartbeat, so a global "changed?" gate would leave it flashing.
      if (f._emuColon !== colon) { f.setColonMode(colon); f._emuColon = colon; }
      if (f._emuBright !== bright) { f.setBrightness(bright); f._emuBright = bright; }
      f.applyDeviceFrame(frame);
    }
    if (emu === this.emu) this.driveCuckoo(frame);
  }
  // BLANK is a fade of the on-screen face. Asked for each face, because one that dc-lite builds again starts lit. A face
  // that nobody sees fades too: it is over when the face shows.
  blankFace(f) { if (f._emuStandby !== this.state.standby) { if (f.setStandby) f.setStandby(this.state.standby); f._emuStandby = this.state.standby; } }

  // FIRMWARE cuckoo animations (the clock4 `cuckoo` branch): when the engine's dither interleave
  // is running, render its per-segment levels on the time face through the same setSegField
  // same setSegField surface — the firmware is the choreographer, the face is a screen.
  // On branches without the engine (rollup today) cuckooActive() is a constant 0 and this is
  // inert. Level rows: 0..5 = the six big digits, 6..8 = ds/cs/ms; colons stay on their own
  // TIM2 PWM path (the field's colon values come from computeField as usual).
  driveCuckoo(frame) {
    if (!this.emu || !this.emu.cuckooActive) return;
    // Both time faces: the open display AND the clock on the stage — a cuckoo that fires while
    // the clock is folded plays on the fold. (The firmware separately refuses to start pieces
    // in MODE_STANDBY, the hardware's true "closed" state, and displayOff aborts a running one.)
    const targets = ['dispTime', 'entryTime', 'hdrTime'].filter((k) => this.faces[k] && this.faces[k].setSegField);
    if (!targets.length) return;
    if (!this.emu.cuckooActive()) {
      if (this._ckOn) { this._ckOn = false; for (const k of targets) this.faces[k].setSegField(null); }
      return;
    }
    for (const k of targets) {
      if (this.unseen(k)) continue;
      const t = this.faces[k];
      const field = t.computeField({ time: frame.time }, Date.now());
      const geo = t.segGeometry();
      for (const e of geo.els) {
        if (e.kind !== 'digit') continue;
        const row = e.role === 'big' ? e.src : (e.role === 'small' ? 6 + e.src : -1);
        if (row < 0 || !field[e.cell]) continue;
        const f = field[e.cell];
        for (let s = 0; s < 7; s++) if (f.segs[s] > 0) f.segs[s] = this.emu.cuckooLevel(row, s) / 16;
        if (f.dp > 0) f.dp = this.emu.cuckooLevel(row, 7) / 16;
      }
      t.setSegField(field);
    }
    this._ckOn = true;
  }


  // ---------- what the controls send (rules: clock-commands.js) ----------
  // The clock reports neither its settings nor its buttons, so the app follows what it sent.
  set2(patch) {
    const st = this.state, lines = commandsForPatch(patch, { ...st, runs: this.cfgEd.runs,
      display: (this.modeDef(patch.currentMode || st.currentMode) || { mode: 'MODE_ISO8601_STD' }).mode });
    this.setState(patch);
    for (const line of lines) this.command(line);
  }
  // Every line goes this way: into the text on DEVICE > CONFIG, to the emulator that draws the clock, and to the clock
  // when there is one. BLANK is a fade of the on-screen face, so the emulator goes on behind it, and a restart is not
  // for it (runSettings). A line that the user typed goes out as it is. A display mode that this clock's firmware
  // does not have stays on the emulator.
  command(line, typed) {
    const S = this.session && this.session.S, real = !!(S && S.real && this.realdev), mode = line.split(/[\s=]/, 1)[0];
    if (this.emu && !/^(mode_standby|reboot|factory_reset)\b/i.test(line)) this.emu.configLine(line);
    if (!typed && real && !this.deviceSupportsMode(mode)) {
      this.session.log('tx', `${mode} not sent. This firmware does not have it.`);
      return;
    }
    this.settingSent(line);
    if (real) {
      if (/^\s*mode_\w+\s*=\s*(on|enabled|1)\s*$/i.test(line)) this._modeSent = true;   // the clock shows it from now on
      this.realdev.send(line);
    }
    const blank = typed && /^\s*mode_standby\s*=\s*(\w*)/i.exec(line);
    if (blank) this.setState({ standby: /^(on|enabled|1)$/i.test(blank[1]) });
    else if (typed && this.state.standby && /^\s*mode_\w+\s*=\s*(on|enabled|1)\s*$/i.test(line)) this.setState({ standby: false });
    if (S && S.connected) this.session.log('tx', line);
  }
  // UTC and LOCAL on FACE, and the list on MODES. `auto` is the zone of the place: it is no zone, and with such a
  // name every firmware looks its own up from its position again. (An empty one it passes over.)
  setZone(zone) {
    this.setState({ tzOverride: zone, utc: zone === 'Etc/UTC' }, () => this.fillLists());
    this.command('zone_override = ' + zone);
  }
  // The zone that the face shows: its name, seconds from UTC, and whether it is summer time there.
  zoneNow(at = Date.now()) {
    const tz = this.emu ? this.emu.tz() : { zone: this.state.utc ? 'Etc/UTC' : ownZone(), offsetSec: 0 };
    return { name: tz.zone, ...(zoneAt(tz.zone, at) || { offset: tz.offsetSec, summer: false }) };
  }
  // The zones on MODES and the frequencies on ADVANCED. What is set is always one of the choices.
  fillLists() {
    const { tzSel, mxSel } = this.els, { tzOverride, matrixFreq } = this.state;
    const fill = (el, list, now, label) => {
      if (!el) return;
      if (!list.some(([v]) => v === now)) list.unshift([now, label(now)]);
      el.replaceChildren(...list.map(([v, name]) => new Option(name, v)));
      el.value = now;
    };
    const zones = this.emu ? this.emu.zones().filter((z) => z !== 'Etc/UTC') : [], kHz = (v) => (v ? v / 1000 + ' kHz' : 'NOT SET');
    fill(tzSel, [['auto', 'AUTO (GPS)'], ['Etc/UTC', 'UTC'], ...zones.map((z) => [z, z])], tzOverride, (z) => (zones.length ? z + ' (UNKNOWN)' : z));
    fill(mxSel, [8, 10, 12, 16, 20, 25, 32, 40, 50, 64, 80, 100].map((k) => [String(k * 1000), k + ' kHz']), matrixFreq, kHz);
  }

  // ---------- config.txt (settings-editor.js) ----------
  // DEVICE > CONFIG holds one text: the clock's while the app is with a clock, else the one the app runs by
  // itself. Every control that changes a setting changes the text too, so SAVE and EXPORT have it.
  appCfg = new SettingsEditor(DEFAULT_CONFIG);
  cfgEd = this.appCfg;
  fillCfgEditor() { const el = this.els.cfgEditor, text = this.cfgEd.text.replace(/\r\n?/g, '\n'); if (el && el.value !== text) el.value = text; }
  // A control that is used while the app waits for its clock is an edit.
  settingSent(line) { if (this.cfgEd.sent(line, this.cfgEd !== this.appCfg && !this.session.S.real)) this.fillCfgEditor(); }
  useEditor(ed) {
    this.cfgEd = ed;
    this.cfgHandle = null; this._cfgVia = null; this._cfgRead = null; this._menuOvr = this._menuOvrParsed = null;
    this._devCaps = null;                              // the modes that its file says the clock has
    this._modeSent = false;                            // the clock does not report what its display shows
    this.fillCfgEditor(); this.setState({ cfgName: '', cfgSaid: '' });
  }
  // With a clock: its settings are not known until its drive is read. `again` is the same visit going on
  // after a lost connection, so edits stay.
  editClock(again) {
    clearTimeout(this._brTimer);                       // a slider that moved just before is not for this clock
    if (!again) this._dsAuto.clear();                  // and AUTO was for the one before
    let ed = this.cfgEd;
    if (again && ed !== this.appCfg) ed.unread();
    else (ed = new SettingsEditor()).load(DEFAULT_CONFIG, 'unread');
    this.useEditor(ed);
    if (this.emu) this.emu.setLive(true);
    this.here = { ...this.home, src: 'none' };         // the clock's fix is still to come
    this.runSettings(true);
  }
  // The clock is back and ran all the time: its settings and its display are as they were. What was tried on this page
  // meanwhile was for the page alone.
  goOnWithClock() {
    clearTimeout(this._brTimer);
    if (this.emu) this.emu.setLive(true);
    this.here = { ...this.home, src: 'none' };
    this.runSettings(true);
    this.showAgain(this._shown);
  }
  // What the display shows. It is no setting: a text, a countdown, a test, or one of the modes that are on.
  onDisplay() { const { mode, text, countdownTo, standby, diag, currentMode } = this.state; return { mode, text, countdownTo, standby, diag, currentMode }; }
  // ...and the page's own clock shows it again, after it took settings that say something else.
  showAgain(d) {
    const display = (this.modeDef(d.currentMode) || { mode: 'MODE_ISO8601_STD' }).mode;
    if (this.emu) for (const line of commandsForPatch(d, { ...this.state, runs: this.cfgEd.runs, display })) if (!/^mode_standby/i.test(line)) this.emu.configLine(line);
    this.setState(d);
  }
  editApp() {
    if (this.cfgEd === this.appCfg) return;
    this.useEditor(this.appCfg);
    if (this.emu) this.emu.setLive(false);
    this.runSettings(true);
  }
  // The settings that run are now others: the emulator reads them, and every control shows them. Nothing goes to a
  // clock from here. `restart`: the emulator powers on with them, and a text or a test on the display is gone.
  runSettings(restart) {
    const text = this.cfgEd.runningText;
    if (this.emu) { if (restart) this.emu.applyConfig(text); else this.emu.loadConfig(text); }
    if (restart) this.setState({ mode: 'time', standby: false, diag: 'off' });
    this.showSettings();
  }
  showSettings() {
    const p = configToState(this.cfgEd.runningText), st = this.state, now = this.emu && this.emu.state().mode;
    const shows = (mode) => st.mode === mode && (!this.emu || now === this.emu.modeId(SPECIAL[mode].mode));
    const text = shows('text'), countdown = shows('countdown');
    if (!text && !countdown) p.mode = 'time';          // a file that switches its mode off ends it on the clock too
    if (text || !p.text) delete p.text;                // what the user typed stays, for the next SEND
    if (countdown || !p.countdownTo) delete p.countdownTo;
    p.currentMode = this.fwModeKey(now) || Object.keys(p.modesEnabled)[0];
    p.deviceCurve = this.cfgEd.from === 'clock' ? p.dacCurve.map((q) => ({ ...q })) : null;
    this.setState(p, () => this.fillLists());
    this.drawChart('dacCurve');
  }
  // SEND (a clock) and APPLY (the emulator).
  sendSettings() {
    const ed = this.cfgEd, S = this.session && this.session.S;
    if (ed.from === 'app') {
      ed.apply();
      this.runSettings(true);                          // the emulator restarts with it, as a clock would
      this.setState({ cfgSaid: 'The emulator runs this text.' });
      return;
    }
    if (!(S && S.real && S.connected)) return;
    const { send, needFile } = ed.apply();
    this.fillCfgEditor();
    for (const line of send) this.command(line, true);
    this.showSettings();
    this.setState({ cfgSaid: `${send.length} sent.` + (ed.edited ? ' SAVE TO CLOCK keeps the changes after a restart.' : '')
      + (needFile.length ? ` ${needFile.join(', ')}: with SAVE only.` : '') });
  }
  cfgCanSave() { return this.cfgEd.from === 'clock' && !this.state.linkLost && !!(this.cfgHandle || (this._cfgVia === 'bridge' && this.bridgeDrive())); }
  async saveSettings() {
    const ed = this.cfgEd, st = this.state, log = (m, bad) => { if (this.session && this.session.log) this.session.log('tx', m, bad); };
    if (!this.cfgCanSave() || !st.cfgWrite || !ed.edited || this._cfgSaving) return;
    this._cfgSaving = true;
    ed.text = ed.wanted; this.fillCfgEditor();         // the box shows what goes into the file
    const text = ed.text, was = this._cfgRead, viaBridge = !this.cfgHandle;
    try {
      const { version, backup } = viaBridge ? await this.realdev.writeConfigBridge(text, was) : await this.realdev.writeConfigFile(this.cfgHandle, text, was);
      log(`[config] wrote ${st.cfgName} (${toBytes(text, was.bytewise).length} bytes) to the CLOCK drive` + (viaBridge ? ' via pccd' : ''));
      if (this.cfgEd !== ed) return;                   // DISCONNECT, meanwhile
      this._cfgRead = { ...was, text, version };
      const menu = this.menuOver(text, Date.now(), was.text);
      ed.saved(text, menu);
      this.realdev.settingsRead(readSettings(running(text, menu)));      // DISCONNECT goes back to these
      this.fillCfgEditor();
      this.runSettings();
      this.setState({ cfgSaid: 'Saved. The clock reads the file now.' + (backup === false ? ' No copy of the old file was kept.' : '') });
    } catch (e) {
      log('config write failed: ' + ((e && e.message) || e), true);
      this.setState({ cfgSaid: 'Not saved: ' + ((e && e.message) || e) });
      if (e && e.changed && this.cfgEd === ed) {
        if (viaBridge) await this.readClockDrive('auto');
        else {
          const now = this._cfgRead = await this.realdev.readFile(this.cfgHandle), menu = this.menuOver(now.text, Date.now(), was.text);
          ed.load(now.text, 'clock', menu, true);
          this.realdev.settingsRead(readSettings(running(now.text, menu)));
          this.fillCfgEditor(); this.runSettings();
        }
        this.setState({ cfgSaid: 'config.txt changed on the drive. Check the list, then save again.' });
      }
    } finally { this._cfgSaving = false; }
  }
  exportSettings() {
    const bytes = toBytes(this.cfgEd.wanted, this._cfgRead && this._cfgRead.bytewise);
    const url = URL.createObjectURL(new Blob([bytes], { type: 'text/plain' })), a = document.createElement('a');
    a.href = url; a.download = 'config.txt'; a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  rvConfig() {
    const st = this.state, ed = this.cfgEd, S = this.session && this.session.S, clock = ed.from !== 'app';
    const here = st.section === 'devconfig', list = here ? ed.list() : [], n = list.filter((c) => c.on === 'both' || c.on === 'send').length;
    const NOTE = { save: 'CLOCK HAS IT', send: 'FILE HAS IT', file: 'SAVE ONLY', both: '' }, rv = !!this._reviewing, live = !!(S && S.real && S.connected) && !rv;
    return {
      cfgOfClock: clock, cfgWhose: clock ? 'of the clock' : 'of the emulator',
      cfgStat: ed.edited && ed.from !== 'unread' ? (clock ? 'NOT SAVED' : 'NOT APPLIED') : !clock ? '' : ed.from === 'unread' ? 'NOT READ' : 'READ' + (this._cfgVia === 'bridge' ? ' VIA pccd' : ''),
      cfgStatSt: ed.edited && ed.from !== 'unread' ? 'warn' : ed.from === 'clock' ? 'live' : false,
      onCfgInput: () => { ed.edit(this.els.cfgEditor.value); this.setState({ cfgSaid: '' }); },
      cfgListOn: list.length > 0, cfgListOff: !list.length, cfgListTitle: !list.length ? 'No changes' : 'Will change' + (!clock ? '' : !n ? ' in config.txt' : n === list.length ? ' on the clock' : ''),
      cfgList: list.map((c) => ({ k: c.key, key: c.key, from: valueText(c.key, c.from), to: valueText(c.key, c.to), note: clock ? NOTE[c.on] : '' })),
      cfgSendLabel: clock ? (n ? `Send ${n} change${n === 1 ? '' : 's'}` : 'Send') : 'Apply',
      cfgSendOff: clock ? !(n && live) : rv || !ed.edited, onCfgSend: () => this.sendSettings(),
      cfgSaveDisabled: rv || !(this.cfgCanSave() && st.cfgWrite && ed.edited), onCfgSave: () => this.saveSettings(),
      cfgRevertOff: !ed.edited, onCfgRevert: () => { ed.revert(); this.fillCfgEditor(); this.setState({ cfgSaid: '' }); },
      onCfgImport: () => { if (this.els.cfgFile) this.els.cfgFile.click(); }, onCfgExport: () => this.exportSettings(),
      cfgSaid: rv ? `${clock ? 'SEND and SAVE are' : 'APPLY is'} off in REVIEW.` : st.cfgSaid || (!clock ? 'APPLY restarts the emulator with this text.'
        : ed.from === 'unread' ? 'The clock\'s config.txt is not read. SEND sends only the lines that you edit.'
        : 'SEND changes the clock until it restarts. SAVE writes config.txt, and the clock reads it at once.'),
      onCfgWriteToggle: () => { const v = !st.cfgWrite; try { kept.set('pccweb.cfgWrite', v ? '1' : '0'); } catch (e) {} this.setState({ cfgWrite: v }); },
      cfgMayWrite: st.cfgWrite,
    };
  }

  // ---------- brightness ----------
  // The slider sends when it rests for a moment. The on-screen face follows at once.
  devBright(b) {
    clearTimeout(this._brTimer);
    this._brTimer = setTimeout(() => { this.command('brightness = ' + b.toFixed(3)); this.drawChart('dacCurve'); }, 200);
  }
  // LOCK: the clock keeps the brightness of the slider. Without it the light sensor decides (an empty value).
  toggleBrightLock() {
    const on = !this.state.brightLock;
    clearTimeout(this._brTimer);
    this.setState({ brightLock: on });
    this.command('brightness = ' + (on ? this.state.brightness.toFixed(3) : ''));
    this.drawChart('dacCurve');
  }

  // ---------- the stage ----------
  // The clock alone, above the whole page: a wall, a floor and the largest clock that fits. `drop` is the backdrop of the
  // moment (backdrops.js), `rig` is where its clock is: { pose, k, x, y, w, h } in px of the window.
  drop = { tone: 'dark', says: '' };
  rig = null;
  /// Lays the clock of the stage: its box has its upper left corner at (x, y), and k is px for each mm. The rig stands at
  /// its hinge, the upper left corner of the time board. Flat, the date board and the link are held at the end of the fold.
  layRig({ pose, k, x, y }) {
    const E = this.els, M = this.MM, Wk = M.W * k, Hk = M.H * k, pin = M.PIN * k, flat = pose === 'flat', px = (v) => v + 'px';
    const box = (el, left, top, width, height) => { if (el) Object.assign(el.style, { left: px(left), top: px(top), width: px(width), height: px(height) }); };
    this.rig = { pose, k, x, y, w: flat ? 2 * Wk : Wk, h: flat ? Hk : 2 * Hk };
    this.endPlays();
    if (!E.stageClock || !E.foldStage || !E.timeHalf || !E.dateHalf || !E.linkWrap || !E.linkPlate) return;
    box(E.stageClock, x, y, this.rig.w, this.rig.h);
    if (this.ready) E.stageClock.dataset.pose = pose;  // it can be seen from here on
    box(E.foldStage, flat ? Wk : 0, flat ? 0 : Hk, 0, 0);
    box(E.timeHalf, 0, 0, Wk, Hk);
    box(E.dateHalf, 0, -Hk, Wk, Hk);
    E.dateHalf.style.transformOrigin = px(pin) + ' ' + px(Hk - pin);
    E.dateHalf.style.transform = flat ? 'rotate(-90deg)' : '';
    E.linkWrap.style.transformOrigin = px(pin) + ' ' + px(pin);
    holdLinkTurn(E.linkWrap, flat ? -90 : 0);
    const pw = 12 * k, ph = 24 * k, bw = 1;            // the pins of the link are placed inside its border
    const pd = 2 * HEAD.r * k;
    box(E.linkPlate, 0, -ph / 2, pw, ph);
    E.linkPlate.style.borderRadius = px(pw / 2);
    for (const [el, cy] of [[E.pinTop, ph / 2 - pin], [E.pinBot, ph / 2 + pin]]) box(el, pw / 2 - bw - pd / 2, cy - bw - pd / 2, pd, pd);
    if (E.entryDate) this.sizeFaceCanvas('entryDate', E.entryDate, E.dateHalf);
    if (E.entryTime) this.sizeFaceCanvas('entryTime', E.entryTime, E.timeHalf);
    if (this.faces.entryDate) { if (flat) this.faces.entryDate.turn(true); else this.faces.entryDate.setInverted(false); }
  }
  /// The clock of the stage is drawn in this pose, and nobody has turned it: its date row is the right way up at once.
  standRig(pose) { if (this.faces.entryDate) this.faces.entryDate.setInverted(pose === 'flat'); }
  /// How far the notch and the home indicator of a phone come into the window, as the last layout of the stage found it. The
  /// browser gives these to a style only, so an element that nobody sees has them as its padding.
  safe = NO_INSETS;
  readInsets() {
    if (!document.body) return NO_INSETS;
    if (!this._probe) {
      this._probe = document.createElement('div');
      this._probe.style.cssText = 'position:fixed;visibility:hidden;pointer-events:none;' + Object.keys(NO_INSETS).map((side) => `padding-${side}:env(safe-area-inset-${side})`).join(';');
      document.body.appendChild(this._probe);
    }
    const css = getComputedStyle(this._probe), px = (v) => parseFloat(v) || 0;
    return { top: px(css.paddingTop), right: px(css.paddingRight), bottom: px(css.paddingBottom), left: px(css.paddingLeft) };
  }
  /// The clock at rest on the stage, and the wall and the floor behind it, for the window as it is.
  layStage() {
    const E = this.els, pose = this.state.stagePose, safe = this.safe = this.readInsets(), rest = stageRest(window.innerWidth, window.innerHeight, this.MM, pose, safe);
    this.standRig(pose);
    this.layRig({ pose, k: rest.k, x: rest.clock.x, y: rest.clock.y });
    layRoom(E.stageWall, E.stageFloor, E.stageSpill, E.stageShade, rest);
    this._underClock = window.innerHeight - rest.base;
    this.fitBar();
  }
  /// The bar at the level at which it stays clear of the clock. Its height is measured at each level.
  fitBar() {
    const bar = this.els.stageBar;
    if (!bar || this.state.phase === 'app') return;
    const heights = [0, 1, 2, 3].map((n) => { bar.dataset.fit = n; return bar.offsetHeight; }), barFit = barLevel(this._underClock, heights, this.safe.bottom), edge = barEdge(barFit, this.safe.bottom);
    bar.dataset.fit = barFit;
    bar.style.bottom = edge > barEdge(barFit) ? edge + 'px' : '';      // else the kit has it
    this._barSaid = bar.textContent;
    this.setState({ barFit });
  }
  /// The backdrop of this moment: its colours as variables on the stage, and the colour of each key's chip. The sky is that
  /// of the place and the time that the page shows.
  dressStage() {
    const place = this.placeShown(), E = this.els, el = place.lat == null ? NaN : ASTRO.sunPos(this.viewNowMs(), place.lat, place.lon).el;
    const of = (name) => backdrop(name, { own: this.state.stageOwn, el }), drop = this.drop = of(this.state.stageDrop);
    this._dressed = { at: this.viewNowMs(), place: place.name };
    if (E.stage) for (const [name, value] of [['wall-a', drop.wallA], ['wall-b', drop.wallB], ['floor-a', drop.floorA], ['floor-b', drop.floorB], ['lamp', drop.lamp],
      ['gloss', drop.gloss], ['spill-a', `rgba(255,59,46,${drop.spill})`], ['shade-a', drop.shade]]) E.stage.style.setProperty('--' + name, value);
    this.setState({}, () => {                              // the keys are in the page then
      if (E.stageBar) E.stageBar.querySelectorAll('.chip').forEach((chip, n) => { const d = of(DROPS[n]); chip.style.setProperty('--c', d.name === 'sky' ? `linear-gradient(${d.wallA}, ${d.wallB})` : d.wallB); });
    });
  }
  /// The stage is up, with its clock at rest.
  toStage() {
    if (this.els.dispBar) this.els.dispBar.style.visibility = '';      // showStage hides it while the clock comes
    this.raiseStage('stage');
  }
  /// The stage comes up. It has the focus itself, not one of its keys: so Enter is Open, and the bar can go. While it was
  /// down nobody laid it, gave it its colours or painted its clock.
  raiseStage(phase) {
    const comes = this.state.phase !== 'arriving';
    this.wakeBar();
    this.setState({ phase, lifted: phase === 'arriving' }, () => { if (comes) this.focusStage(); });
    this.dressStage(); this.layStage();
    this.repaintFace();
  }
  focusStage() { if (this.els.stage) this.els.stage.focus({ preventScroll: true }); }
  /// In each frame. The sky changes with each minute of the time that the page shows, and at once when it shows another
  /// place. The bar goes 3 s after the last movement, key or touch, and stays while the pointer is on it, the focus is in
  /// it, or the colour field may be open.
  stageTick(now) {
    if (this.state.phase !== 'stage') return;
    this._idle ??= now;
    const bar = this.els.stageBar, held = this._choosing || !!bar && ((!this._touched && bar.matches(':hover')) || bar.contains(document.activeElement));
    if (!this.state.barRest && !held && Math.abs(now - this._idle) >= 3000) this.setState({ barRest: true });
    if (Math.abs(this.viewNowMs() - this._dressed.at) >= 60000 || this._dressed.place !== this.placeShown().name) this.dressStage();
  }
  wakeBar() { this._idle = null; this._choosing = false; if (this.state.barRest) this.setState({ barRest: false }); }
  /// The pointer on the stage. A touch that brings the bar back does nothing else: its click goes nowhere.
  onStagePointer(e) {
    if (this.state.phase !== 'stage') return;
    const stop = () => { e.stopPropagation(); e.preventDefault(); };
    if (e.type === 'click') { if (this._wakes) { this._wakes = false; stop(); } return; }
    const at = e.screenX + ' ' + e.screenY;
    if (e.type === 'pointermove' && at === this._pointerAt) return;      // the page has changed under a pointer that lies still
    this._pointerAt = at;
    this._touched = e.pointerType === 'touch';
    if (e.type === 'pointerdown') { this._wakes = this._touched && this.state.barRest; if (this._wakes) stop(); }
    this.wakeBar();
  }
  /// The backdrop, or the colour of your own. The choice is kept.
  setStageDrop(name) { kept.set('pccweb.stageDrop', name); this.setState({ stageDrop: name }); this.dressStage(); }
  setStageOwn(colour) { const own = ownColour(colour); kept.set('pccweb.stageOwn', own); this.setState({ stageOwn: own }); this.setStageDrop('own'); }
  /// The browser's colour field, for the backdrop of your own. Nothing says that it was closed with no new colour, so it
  /// may be open until the next movement, key or change. The focus is never in it: it is on the key, or on the stage if
  /// the pointer pressed that key.
  openOwn(e) {
    const field = this.els.stageOwn; if (!field) return;
    this._ownKey = e.detail ? null : e.target.closest('button');
    field.value = this.state.stageOwn;
    field.click();
    this._choosing = true;
    if (this._ownKey) this._ownKey.focus();
  }
  endOwn() {
    this.wakeBar();
    if (document.activeElement !== this.els.stageOwn) return;
    // The browser has put the focus into the field.
    if (this._ownKey) this._ownKey.focus(); else this.focusStage();
  }
  /// Full screen, on or off. The browser may refuse, and its own key ends it too: onFullScreen hears what is so.
  async toggleFull() {
    try { await (document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen()); } catch (e) {}
  }
  onFullScreen() { this.setState({ full: !!document.fullscreenElement }); this.stayLit(); }
  /// In full screen, and only there, the screen stays on.
  stayLit() {
    const drop = (lock) => Promise.resolve(lock.release()).catch(() => {});
    if (!this.state.full) { if (this._lit) drop(this._lit); this._lit = null; return; }
    if (this._lit || !navigator.wakeLock) return;
    navigator.wakeLock.request('screen').then((lock) => { if (this.state.full && !this._lit) this._lit = lock; else drop(lock); }, () => {});
  }
  /// A key while the stage is up. `held`: a control has the focus, and Enter and Space are for it. A key that repeats
  /// itself may be down since Clock only.
  stageKey(e, held) {
    this._wakes = false;
    this.wakeBar();
    if (!e.repeat && (e.key === 'Escape' || ((e.key === 'Enter' || e.key === ' ') && !held))) { e.preventDefault(); this.openStage(); }
  }
  // What plays on the stage. Each animation holds its end until the clock is laid again.
  _plays = [];
  play(el, frames, opts) { const a = el.animate(frames, { fill: 'forwards', ...opts }); this._plays.push(a); return a; }
  /// Moves `el` from one CSS transform to another. The promise comes when it is there, or when somebody ends `_flight`.
  /// It takes no time when another move waits.
  async flight(el, from, to, ms, ease) {
    if (this._next) return;
    const flight = this._flight = this.play(el, [{ transform: from }, { transform: to }], { duration: ms, easing: ease });
    await this.settle(flight, ms);
    if (this._flight === flight) this._flight = null;
  }
  // One move of the clock at a time. `_next` lets the move that waits begin, or tells it that a later one took its place.
  _moving = false;
  _next = null;
  _flight = null;
  /// The one door for every move of the clock. `fn` runs now if no move does. Else it waits, and only the last one is kept:
  /// a flight ends at once, and a fold goes on to its end. A move that fails ends in its final state.
  async move(fn) {
    if (this._moving) {
      if (this._next) this._next(false);
      const turn = new Promise((go) => { this._next = go; });
      if (this._flight) { try { this._flight.finish(); } catch (e) {} }      // else its own time ends it
      if (!await turn) return;
    }
    this._moving = true;
    try { return await fn(); } catch (e) {
      console.error('[pcc] a move of the clock failed:', e);
      try { this.settleClock(); } catch (e2) { console.error('[pcc] the clock is not in its place:', e2); }
    } finally {
      const next = this._next; this._next = null;
      if (next) next(true); else this._moving = false;
    }
  }
  /// The clock is where its move takes it, at once: at rest on the stage, or in the seat of the open room.
  settleClock() {
    const { phase, lifted, section } = this.state;
    if (phase === 'leaving') this.jumpToApp();
    else if (phase !== 'app') { if (lifted) this.restOnStage(); }
    else {
      this.endFaceFold();
      // A fold in the header's own place goes on where there is motion: a resize starts one itself.
      if (this._hdrJourney || !this.canAnimate()) this.endHdrFold();
      if (this.els.dispBar) this.els.dispBar.style.visibility = '';
      this.landIn(section !== 'display');
    }
  }
  endPlays() { this._flight = null; for (const a of this._plays.splice(0)) { try { a.cancel(); } catch (e) {} } }

  sizeFaceCanvas(key, canvas, holder) {
    if (!canvas || !holder) return;
    const hw = parseFloat(holder.style.width) || holder.clientWidth;
    const hh = parseFloat(holder.style.height) || holder.clientHeight;
    canvas.style.position = 'absolute';
    canvas.style.left = '0px';
    canvas.style.top = '0px';
    canvas.style.width = hw + 'px';
    canvas.style.height = hh + 'px';
    const f = this.faces[key];
    if (f) { f.resize(hw, hh); f.render(Date.now()); }
  }

  sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }
  // Double-rAF, but never hang: some renderers (backgrounded/offscreen preview tabs,
  // reduced-motion, heavy throttling) starve requestAnimationFrame, so guard with a timer.
  raf2() { return Promise.race([new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))), this.sleep(140)]); }
  // Await a Web-Animations animation, but NEVER block app state on it: a WAAPI `.finished`
  // promise does not resolve while the document is not rendering (throttled rAF, offscreen).
  // Race it against a timer of the animation's own duration + slack; `fill:'forwards'` keeps
  // the end state either way, so the fold always completes and the user is never trapped.
  settle(anim, ms) {
    if (!anim || !anim.finished) return this.sleep(ms);
    return Promise.race([anim.finished.catch(() => {}), this.sleep(ms + 90)]);
  }

  /// Each of these is at its end now. A timer says when the beats of a fold are over, but animations have a clock of
  /// their own, and it can be behind. What is measured after the timer has to be the end of the fold.
  finishAll(anims) { for (const a of anims) { try { a.finish(); } catch (e) {} } }

  /// The switch in the hinge of the clock with this date face, when the wait is over and the fold is not.
  async turnHinge(wait, name, open) {
    try { if (!await wait && this.faces[name]) this.faces[name].turn(open); } catch (e) { console.error('[pcc] the switch in the hinge:', e); }
  }

  // Can we actually run the fold? A hidden/backgrounded document (preview panes, inactive
  // tabs, some embeds) fully pauses requestAnimationFrame and WAAPI and throttles timers, so
  // the animation can neither play nor ever "finish"; reduced-motion users opt out entirely.
  canAnimate() { return !this.reduced && typeof document !== 'undefined' && document.visibilityState !== 'hidden'; }

  /// Open: the clock goes from the stage to its place on FACE.
  async openStage() { if (this.state.phase === 'stage' || this.state.phase === 'arriving') await this.move(() => this.leaveStage()); }
  async leaveStage() {
    if (this.state.phase !== 'stage') return;
    this.go('display');
    // Nothing waits for the move: a page that cannot play it is open at once.
    if (!this.canAnimate()) { this.jumpToApp(); return; }
    await new Promise((drawn) => this.setState({ phase: 'leaving' }, drawn));      // FACE is laid out now, and can be measured
    if (this.state.phase !== 'leaving') return;
    const pose = this.takeBayPose(), tempo = 1 / (this.props.foldTempo || 1);      // it lands in the pose of the clock on FACE
    if (this.rig.pose !== pose) {
      this.setState({ lifted: true });
      await this.glide(this.foldAt[this.rig.pose], 377);
      if (this.state.lifted) await this.foldOnStage(pose);
    }
    if (this.state.phase !== 'leaving') return;
    await this.sleep(190 * tempo);
    if (this.state.phase === 'leaving') await this.flyToBay();
  }
  /// The clock on FACE has the pose for the width that it has now.
  takeBayPose() {
    const wrap = this.els.dispWrap, wide = wrap && wrap.clientWidth > 1;
    const facePose = (wide ? this.facePoseIn(this.faceWidth(wrap)) : this.state.facePose) === 'stacked' ? 'stacked' : 'flat';
    this.setState({ facePose });
    return facePose;
  }
  /// Clock only: the clock goes from its place on FACE to the stage. There it folds, if it stands in another pose. While it
  /// folds on FACE this waits. A clock that the room cuts does not fly: it is on the stage at once.
  async showStage() {
    const here = () => this.state.phase === 'app' && this.state.section === 'display';
    if (here()) await this.move(async () => {
      if (this.state.pocketHas) await this.changeSeat();      // this took the place of the move that brings it to FACE
      if (here()) await this.leaveBay();
    });
  }
  async leaveBay() {
    const E = this.els, bay = this.bayClock(), pose = this.state.stagePose;
    if (!this.canAnimate() || !bay || !this.inRoom(bay) || !E.stageClock) { this.toStage(); return; }
    const was = bay.pose;
    // All of this is in one frame: the stage's clock lies where the other one was.
    E.dispBar.style.visibility = 'hidden';
    this.raiseStage('arriving');
    if (was !== pose) { const at = this.foldAt; this.standRig(was); this.layRig({ pose: was, k: at.k, x: at[was].x, y: at[was].y }); }
    const dur = 680 / (this.props.foldTempo || 1);
    for (const el of [E.stageRoom, E.stageBar, E.stageBadge]) if (el) this.play(el, [{ opacity: 0 }, { opacity: 1 }], { duration: dur, easing: 'ease-out' });
    await this.flight(E.stageClock, mapBox(this.rig, this.rig, bay), 'none', dur, FOLD_EASE);
    if (was !== pose) {
      if (this.state.lifted) await this.foldOnStage(pose);
      if (this.state.lifted) await this.glide(stageRest(window.innerWidth, window.innerHeight, this.MM, pose, this.safe).clock, 377);
    }
    if (this.state.lifted) this.restOnStage();
  }
  /// The boxes of the clock for its fold on the stage, in the window as it is.
  get foldAt() { return stageFold(window.innerWidth, window.innerHeight, this.MM, this.safe); }
  /// The clock of the stage flies from where it lies to this box of the window.
  glide(box, ms) { return this.flight(this.els.stageClock, 'none', mapBox(this.rig, this.rig, box), ms / (this.props.foldTempo || 1), FOLD_EASE); }
  /// The fold of the clock on the stage, at the size at which it stays in the window. To flat the date board turns about
  /// its pin, and then the link about the other, with the board on it. To stacked the link comes first. The clock has been
  /// lifted (state.lifted). When somebody puts it down meanwhile, the fold is over.
  async foldOnStage(pose) {
    const E = this.els, fold = this.foldAt, open = pose === 'flat', was = open ? 'stacked' : 'flat', tempo = 1 / (this.props.foldTempo || 1);
    const turn = async (el, dur, delay, frame) => {
      const [from, to] = open ? [0, -90] : [-90, 0];
      if (el && this.state.lifted) await this.settle(this.play(el, [frame(from), frame(to)], { duration: dur * tempo, delay: delay * tempo, easing: FOLD_EASE }), (dur + delay) * tempo);
    };
    const beats = [() => turn(E.dateHalf, 540, 70, (deg) => ({ transform: `rotate(${deg}deg)` })), () => turn(E.linkWrap, 620, 150, linkTurn)];
    this.layRig({ pose: was, k: fold.k, x: fold[was].x, y: fold[was].y });
    if (!open && this.faces.entryDate) this.faces.entryDate.turn(false);       // the switch in the hinge
    for (const beat of open ? beats : beats.reverse()) await beat();
    if (this.state.lifted) this.layRig({ pose, k: fold.k, x: fold[pose].x, y: fold[pose].y });      // to flat this turns the switch
  }
  /// The pose of the clock on the stage. It is kept. FACE has its own.
  setStagePose(pose) {
    const { phase, lifted } = this.state;
    if (phase !== 'arriving' && (phase !== 'stage' || lifted)) return;        // it folds, or it leaves
    return this.move(async () => {
      if (this.state.phase !== 'stage' || pose === this.state.stagePose) return;
      kept.set('pccweb.stagePose', pose);
      const was = this.rig.pose, moves = this.canAnimate();
      this.setState({ stagePose: pose, lifted: moves });
      if (moves) await this.glide(this.foldAt[was], 377);
      if (this.state.lifted) await this.foldOnStage(pose);
      if (this.state.lifted) await this.glide(stageRest(window.innerWidth, window.innerHeight, this.MM, pose, this.safe).clock, 377);
      if (this.state.lifted || !moves) this.restOnStage();
    });
  }
  /// The clock lies at rest on the stage, at once.
  restOnStage() {
    if (this.state.phase === 'arriving') { this.toStage(); return; }
    this.setState({ lifted: false }); this.layStage();
  }
  /// The clock of the stage flies to the place of the clock on FACE.
  async flyToBay() {
    this.setState({ docked: true, lifted: true });
    await this.raf2();
    if (this.state.phase !== 'leaving') return;
    this.sizeDispBar();                       // the bay has its size before it is measured
    this.sizeHdrBar();                        // the pocket has just come into the page
    const E = this.els, bar = E.dispBar, r = bar && bar.getBoundingClientRect();
    if (!r || !r.width || !E.stageClock) { this.jumpToApp(); return; }
    bar.style.visibility = 'hidden';
    const dur = 680 / (this.props.foldTempo || 1);
    for (const el of [E.stageRoom, E.stageBar, E.stageBadge]) if (el) this.play(el, [{ opacity: 0 }], { duration: dur, easing: 'ease-out' });      // from what is seen now: the bar may be gone
    await this.flight(E.stageClock, 'none', mapBox(this.rig, this.rig, { x: r.left, y: r.top, w: r.width, h: r.height }), dur, FOLD_EASE);
    if (this.state.phase === 'leaving') this.jumpToApp();
  }

  /// The app, at once: the clock is on FACE, and the stage is away with its clock at rest.
  jumpToApp() {
    const { dispBar } = this.els, left = this.state.phase !== 'app' && this.state.phase !== 'boot';
    if (dispBar) dispBar.style.visibility = '';                            // flyToBay hides it until the clock has landed
    this.setState({ phase: 'app', docked: true, barRest: false, lifted: false, flying: false, pocketHas: this.state.section !== 'display' }, () => { this.sizeHdrBar(); const key = this.els.clockOnly || this.els.main; if (left && key) key.focus({ preventScroll: true }); });      // FACE is in the page then
    this.repaintFace();                     // behind the stage nobody painted the clock on FACE, nor that of the header
    this.layStage();
  }

  // Closing the docked clock IS closing the hinge, and it is THE STAGE'S FOLD RUN BACKWARDS —
  // in-plane, about the seam pins, the hinge axis pointing at the viewer (never a 3D turn: the
  // Mk IV has no such axis). The reverse of stacked->flat is flat->STACKED, so the closed dock
  // is the DESK POSE: date row above time row, both ticking, hinge plate vertical at their left
  // — the clock of the stage at header scale. Nothing is ever hidden.
  //
  // The reverse arc swings the leaf ABOVE the hinge and the header sits at the viewport top, so
  // the fold does what a person would: TAKE THE CLOCK OFF THE SHELF, FOLD IT, PUT IT BACK.
  //   beat 0  lift-out — the dock descends into the room (clearance = one board length)
  //   beat 1  cartwheel, first 90° — the leaf rises to vertical; the LUT switches at the top
  //   beat 2  cartwheel, second 90° + the double-hinge row-step — the leaf lays down one row up;
  //           its 180° of turn cancels the board's mounting flip exactly as the hardware's does
  //   beat 3  the stacked clock flies back onto the shelf, scaled to the height of the pocket (HDR_H)
  // Reopen is the same four beats mirrored. Degrades to an instant pose swap when animation is
  // unavailable, like every fold in the app.
  //
  // `journey`: the clock folds between the pose of FACE and the pose of the header, on its way from the one to the other.
  // A flight takes the place of one beat: { arrive } of the first, { leave } of the last. Each is a function that gets
  // the box of the two boards under the pocket, and gives a promise. The header keeps its pose, and its pocket its size.
  async foldHdrClock(toClosed, journey) {
    if (this._hdrFolding || (!journey && this.hdrEmpty)) return;      // the clock is on FACE: here is only its outline
    const pose = toClosed ? 'closed' : 'open';
    if (!journey && this.state.hdrPose === pose) return;
    const E = this.els, M = this.MM;
    const wrap = E.hdrFoldWrap, inner = E.hdrFoldInner, dh = E.hdrDateHalf, th = E.hdrTimeHalf;
    const dock = E.dockSlot ? E.dockSlot.querySelector('[data-dockbar]') : null;
    if (!this.canAnimate() || !wrap || !inner || !dh || !th || !dock) {
      if (journey) { this.settleClock(); return; }
      this.setState({ hdrPose: pose, hdrPoseAuto: false }); this.sizeHdrBar(); return;
    }
    this._hdrFolding = true; this._hdrJourney = !!journey; this.setState({});          // the page hears of it: hdrLift
    const ease = 'cubic-bezier(.5,.03,.16,1)', easeMove = 'cubic-bezier(.55,.02,.14,1)';
    const face = () => this.faces.hdrDate;
    const anims = [];
    const T = 1 / (this.props.stackFoldTempo || 1);   // same convention as the stage's foldTempo: a speed divisor
    // The end of the fold: its own, or endHdrFold() before that. Each wait says if the fold is over.
    let stop; const over = new Promise((yes) => { stop = () => yes(true); });
    const nap = (ms) => Promise.race([this.sleep(ms * T), over]);
    const land = this._endHdrFold = () => {
      if (this._endHdrFold !== land) return;
      this._endHdrFold = null; stop();
      // Land the final pose through the ONE writer of dock statics, then drop the transients.
      this._hdrFolding = this._hdrJourney = false;
      wrap.style.removeProperty('--link-turn');
      this.setState(journey ? {} : { hdrPose: pose, hdrPoseAuto: false });
      delete dock.dataset.pose;                       // after a journey the pose is the old one, and the rig is laid again too
      this.sizeHdrBar();
      for (const a of anims) { try { a.cancel(); } catch (e) {} }
    };
    const play = (el, kf, opts) => { const a = el.animate(kf, { ...opts, duration: opts.duration * T, delay: (opts.delay || 0) * T }); anims.push(a); return a; };
    const { arrive, leave } = journey || {};
    const under = () => {                             // the box of the two boards where they are now
      const [a, b] = [dh, th].map((el) => el.getBoundingClientRect()), x = Math.min(a.left, b.left), y = Math.min(a.top, b.top);
      return { x, y, w: Math.max(a.right, b.right) - x, h: Math.max(a.bottom, b.bottom) - y };
    };
    // The clock flies away, and in the same frame the rig lies in the pocket again, as the outline.
    const takeOff = async () => { const flight = leave(under()); land(); await flight; };
    // THE STAGE'S LINKAGE, copied: the leaf rotates 90° about the DATE-SIDE pin (inner wrap) while
    // the outer wrap — CARRYING THE PLATE — rotates 90° about the TIME-SIDE pin. The plate never
    // animates on its own; it rides the outer wrap, exactly like the original unfold. The glide
    // home is MEASURED from the leaf's landed position, so the linkage's true geometry (not an
    // approximation) decides where things are at every frame.
    const O0 = dock.getBoundingClientRect();   // the dock's rest frame, captured before any transform
    try {
      if (toClosed) {
        if (arrive) { const { width, height } = dock.style; this.sizeHdrBar('open'); Object.assign(dock.style, { width, height }); }
        const Wk = parseFloat(dh.style.width) || 0, Hk = parseFloat(dh.style.height) || 0;
        const kk = Hk / M.H, pin = 6 * kk;
        const k2 = Math.min(this.HDR_H / (2 * M.H), 2 * Wk / M.W);
        const s = (M.W * k2) / Wk, D = Wk + 24;
        dock.style.zIndex = '80'; dock.style.transformOrigin = '0 0';
        wrap.style.transformOrigin = (Wk + pin) + 'px ' + pin + 'px';    // time-side pin
        inner.style.transformOrigin = (Wk - pin) + 'px ' + pin + 'px';   // date-side pin
        let lift = 140;                             // the turn begins so long after the lift
        if (arrive) {
          lift = 0; dock.style.transform = 'translateY(' + D + 'px)';
          if (await Promise.race([arrive(under()), over])) return;
        } else play(dock, [{ transform: 'translateY(0px)' }, { transform: 'translateY(' + D + 'px)' }],
          { duration: 220, easing: easeMove, fill: 'forwards' });
        play(wrap, [linkTurn(0), linkTurn(90)],
          { duration: 560, delay: lift, easing: ease, fill: 'forwards' });
        play(inner, [{ transform: 'rotate(0deg)' }, { transform: 'rotate(90deg)' }],
          { duration: 500, delay: 180 + lift, easing: ease, fill: 'forwards' });
        this.turnHinge(nap(380 + lift), 'hdrDate', false);  // the switch, at the top of the arc
        if (await nap(700 + lift)) return;
        this.finishAll(anims);
        if (leave) { await takeOff(); return; }
        // Glide home, measured: wherever the linkage actually put the stack, take it to the origin.
        const S = dh.getBoundingClientRect();
        const px = S.left - O0.left, py = S.top - D - O0.top;
        play(dock, [{ transform: 'translateY(' + D + 'px)' },
                    { transform: 'translate(' + (-s * px) + 'px,' + (-s * py) + 'px) scale(' + s + ')' }],
          { duration: 300, easing: ease, fill: 'forwards' });
        if (!journey) play(dock, [{ width: (2 * Wk) + 'px' }, { width: (M.W * k2) + 'px' }],
          { duration: 300, easing: ease, fill: 'forwards' });
        await nap(320);
      } else {
        const Wc = parseFloat(dh.style.width) || 0;
        const C = dh.getBoundingClientRect();   // the closed mini's leaf, at rest
        const avail = this.hdrDockAvail();
        const kOpen = Math.min(this.HDR_H / M.H, Math.max(avail === null ? 2 * Wc : avail, 0) / (2 * M.W));
        const Wk = M.W * kOpen, Hk = M.H * kOpen, pin = 6 * kOpen, D = Wk + 24;
        dock.style.zIndex = '80'; dock.style.transformOrigin = '0 0';
        if (face()) face().setInverted(false);
        // ONE synchronous block: open statics at full scale + both wraps held folded (INLINE
        // transforms — reflected by forced layout, unlike pending WAAPI) + a dock transform that
        // pixel-matches the closed mini's rest. No intermediate paint.
        if (!arrive) { dock.style.width = Wc + 'px'; dock.style.height = parseFloat(dh.style.height) * 2 + 'px'; }
        dh.style.left = '0px'; dh.style.top = '0px'; dh.style.width = Wk + 'px'; dh.style.height = Hk + 'px'; dh.style.transform = 'rotate(180deg)';
        th.style.left = Wk + 'px'; th.style.top = '0px'; th.style.width = Wk + 'px'; th.style.height = Hk + 'px';
        if (E.hdrDate) this.sizeFaceCanvas('hdrDate', E.hdrDate, dh, kOpen);
        if (E.hdrTime) this.sizeFaceCanvas('hdrTime', E.hdrTime, th, kOpen);
        this.layHdrLink(kOpen, false);
        wrap.style.transformOrigin = (Wk + pin) + 'px ' + pin + 'px'; holdLinkTurn(wrap, 90);
        inner.style.transformOrigin = (Wk - pin) + 'px ' + pin + 'px'; inner.style.transform = 'rotate(90deg)';
        if (arrive) {
          dock.style.transform = 'translateY(' + D + 'px)';
          if (await Promise.race([arrive(under()), over])) return;
        } else {
          dock.style.transform = 'none';
          const L0 = dh.getBoundingClientRect();  // forced layout, no paint yet
          const sc = C.width / L0.width;
          const tx = (C.left - O0.left) - sc * (L0.left - O0.left), ty = (C.top - O0.top) - sc * (L0.top - O0.top);
          dock.style.transform = 'translate(' + tx + 'px,' + ty + 'px) scale(' + sc + ')';
          if (await Promise.race([this.raf2(), over])) return;
          // Fly out to full scale, descended; the dock's layout width grows in step.
          play(dock, [{ transform: dock.style.transform }, { transform: 'translateY(' + D + 'px)' }],
            { duration: 300, easing: ease, fill: 'forwards' });
          if (!journey) play(dock, [{ width: Wc + 'px' }, { width: (2 * Wk) + 'px' }],
            { duration: 300, easing: ease, fill: 'forwards' });
          if (await nap(310)) return;
        }
        // The unfold — the stage's own order: leaf first, wrap (with the plate) following.
        holdLinkTurn(wrap, 0); inner.style.transform = '';
        play(inner, [{ transform: 'rotate(90deg)' }, { transform: 'rotate(0deg)' }],
          { duration: 500, easing: ease, fill: 'forwards' });
        play(wrap, [linkTurn(90), linkTurn(0)],
          { duration: 560, delay: 180, easing: ease, fill: 'both' });
        this.turnHinge(nap(340), 'hdrDate', true);
        if (await nap(760)) return;
        if (leave) { this.finishAll(anims); await takeOff(); return; }
        play(dock, [{ transform: 'translateY(' + D + 'px)' }, { transform: 'translateY(0px)' }],
          { duration: 280, easing: easeMove, fill: 'forwards' });
        await nap(300);
      }
    } finally { land(); }
  }
  /// The fold of the header is over at once, in its final pose. After a journey that is the pose which the header had.
  _endHdrFold = null;
  endHdrFold() { if (this._endHdrFold) this._endHdrFold(); }

  /// The fold key beside the pocket, and a click on the folded clock.
  foldPocket(toClosed) {
    if (this._hdrFolding || this.hdrEmpty) return;
    const fold = () => this.foldHdrClock(toClosed);
    return this.canAnimate() ? this.move(fold) : fold();
  }

  // Pixels for one mm of the clock in a page this wide. Always the whole clock. Flat it is two boards wide. Stacked it
  // is one, and 1.618 times as large as flat. On a phone, where that is still small, it takes the whole width.
  faceScale(width, pose) {
    const { W, H } = this.MM, flat = width / (2 * W);
    return pose === 'stacked' ? Math.min(width / W, Math.max(1.618 * flat, this.FACE_MIN_H / H)) : flat;
  }
  FACE_MIN_H = 56;   // a lower board is too small to be read from a distance: the clock stacks by itself
  /// The pose of the clock on FACE in a frame `avail` px wide: what the person chose on this visit, else stacked
  /// where the digits of a flat clock are too small to read.
  facePoseIn(avail) {
    const cur = this.state.facePose;
    if (this._facePoseUser) return cur;
    if (this.MM.H * this.faceScale(avail, 'flat') < this.FACE_MIN_H) return 'stacked';
    const saved = kept.get('pccweb.facePose');
    return cur === 'stacked' && !saved ? 'flat' : cur;
  }
  // A narrow room, as the kit's container query has it: there the bay leaves less free, and its tools are a row under it.
  get bayNarrow() { const room = this.els.main; return !!room && room.clientWidth <= 610; }
  // The width that the clock has: its bay, less what the bay leaves free at each side.
  faceWidth(frame) { return Math.max(120, bayFree(frame ? frame.clientWidth : 0, this.bayNarrow)); }

  sizeDispBar(retry, forcePose) {
    const E = this.els;
    // Watch the wrap itself, exactly as the header dock is watched. sizeDispBar derives the scale
    // from wrap.clientWidth, and on a narrow first paint that width can be settled-but-wrong: the
    // room mounts, the bar sizes against a width the layout has not finished narrowing, and the
    // retry guard does not catch it because clientWidth is non-zero, merely stale. The clock then
    // stays too wide — cut off at the room edge — until some later window resize happens to fire.
    // That breaks the one rule the face has: ALWAYS SHOW THE WHOLE CLOCK. An observer on the wrap
    // closes it, because the container's own width change is the true trigger, not the window's.
    if (typeof ResizeObserver !== 'undefined' && E.dispWrap && this._dispROel !== E.dispWrap) {
      // dc-lite recreates the wrap on layout changes, so re-point at the live node rather than
      // leaving the observer on a detached one.
      if (this._dispRO) this._dispRO.disconnect();
      this._dispRO = this._dispRO || new ResizeObserver(() => {
        if (this._faceFolding) return;                 // a pose fold owns the bar; don't fight it
        const w = this.els.dispWrap ? this.els.dispWrap.clientWidth : 0;
        if (!w || w === this._dispROw) return;         // width unchanged -> no echo loop
        this._dispROw = w;
        this.sizeDispBar();
      });
      this._dispROel = E.dispWrap;
      this._dispROw = 0;
      this._dispRO.observe(E.dispWrap);
    }
    // Width comes from the DOM parent chain, NOT the dispWrap ref — on remount the canvas
    // ref fires before dispWrap re-attaches, but the canvas's own parent holders are always
    // in the DOM with a real width. This makes sizing independent of ref-callback order.
    // Chain: dateHalf > foldInner > foldWrap (0×0 rotation anchors) > dispBar (absolute stage) > dispWrap.
    const wrap = E.dispDateHalf && E.dispDateHalf.parentElement && E.dispDateHalf.parentElement.parentElement &&
      E.dispDateHalf.parentElement.parentElement.parentElement &&
      E.dispDateHalf.parentElement.parentElement.parentElement.parentElement;
    if (!E.dispDateHalf || !E.dispTimeHalf || !wrap || wrap.clientWidth < 2) {
      if ((retry || 0) < 30 && this.state.section === 'display') {
        cancelAnimationFrame(this._dispRAF);
        this._dispRAF = requestAnimationFrame(() => this.sizeDispBar((retry || 0) + 1));
      }
      return;
    }
    const M = this.MM;
    // forcePose: the pose fold laying its target statics mid-choreography through the ONE writer —
    // everything (halves, canvases, link, pins, bay) lands exactly where the post-fold relayout
    // will put it, so the finally-pass is a visual no-op instead of an end-of-fold snap. The fold
    // owns the LUT inversion timing itself (the switch belongs at the top of the arc, not here).
    if (this._faceFolding && !forcePose) return; // a pose fold is choreographing the bar — don't fight it
    const avail = this.faceWidth(wrap);
    // AUTO-POSE: on narrow layouts the 20-digit line goes sub-legible while the desk pose is twice
    // the digit height in the same width — prefer STACKED there unless the user chose explicitly.
    if (!forcePose && this.state.section === 'display') {
      const pose = this.facePoseIn(avail);
      if (pose !== this.state.facePose) { this.setState({ facePose: pose }); return; }
    }
    const stacked = (forcePose || this.state.facePose) === 'stacked', k = this.faceScale(avail, stacked ? 'stacked' : 'flat');
    const Wk = M.W * k, Hk = M.H * k;
    const bar = E.dispBar, dh = E.dispDateHalf, th = E.dispTimeHalf, fw = E.dispFoldWrap;
    for (const el of [dh, th]) { el.style.width = Wk + 'px'; el.style.height = Hk + 'px'; }
    // The clock stands on the floor of its bay. What the bay takes in the page is in whole pixels.
    const rest = bayRest(wrap.clientWidth, M, stacked ? 'stacked' : 'flat', k, this.bayNarrow);
    if (bar) { bar.style.left = rest.clock.x + 'px'; bar.style.top = rest.clock.y + 'px'; bar.style.width = rest.clock.w + 'px'; bar.style.height = rest.clock.h + 'px'; bar.style.transform = ''; }
    wrap.style.setProperty('--bay-h', whole(rest.height)); wrap.style.setProperty('--bay-under', rest.floor + 'px');
    layRoom(E.dispWall, E.dispFloor, E.dispSpill, E.dispShade, rest);
    if (fw) { fw.style.display = ''; fw.style.transform = ''; }
    if (E.dispFoldInner) E.dispFoldInner.style.transform = '';
    if (stacked) {
      // The desk pose: date directly above time, shared left edge — the stage's own layout.
      dh.style.left = '0px'; dh.style.top = '0px'; dh.style.transform = '';
      th.style.left = '0px'; th.style.top = Hk + 'px';
      if (!forcePose && this.faces.dispDate) this.faces.dispDate.setInverted(false);
    } else {
      dh.style.left = '0px'; dh.style.top = '0px'; dh.style.transform = 'rotate(180deg)';
      th.style.left = Wk + 'px'; th.style.top = '0px';
      if (!forcePose && this.faces.dispDate) this.faces.dispDate.setInverted(true);
    }
    if (E.dispDate) this.sizeFaceCanvas('dispDate', E.dispDate, dh, k);
    if (E.dispTime) this.sizeFaceCanvas('dispTime', E.dispTime, th, k);
    if (bar) bar.dataset.pose = stacked ? 'stacked' : 'flat';     // it can be seen from here on, not before it has its size
    if (E.dispLink) {
      const L = E.dispLink;
      const pd = 2 * HEAD.r * k;   // each pin of the link is the head of a screw; it scales with the clock
      // dispLink has a 1px border; its abs-positioned pins anchor to the CONTENT box
      // (inside that border), which shoves the pair 1px off the seam — the left dot ends
      // up closer to the hinge than the right. Subtract the border so the two dots sit
      // exactly symmetric about the seam (and centred vertically).
      const bw = 1;
      const pinEl = (el, cx, cy) => { if (!el) return; el.style.left = (cx - bw - pd / 2) + 'px'; el.style.top = (cy - bw - pd / 2) + 'px'; el.style.width = pd + 'px'; el.style.height = pd + 'px'; };
      if (stacked) {
        // Vertical plate straddling the row seam at the shared left edge — the stage's own hinge.
        L.style.left = '0px'; L.style.top = (Hk - 12 * k) + 'px';
        L.style.width = (12 * k) + 'px'; L.style.height = (24 * k) + 'px'; L.style.borderRadius = (6 * k) + 'px';
        pinEl(E.dispPinA, 6 * k, 6 * k); pinEl(E.dispPinB, 6 * k, 18 * k);
      } else {
        L.style.left = (Wk - 12 * k) + 'px'; // centre the hinge on the flush seam (border-box boundary at Wk)
        L.style.top = '0px';
        L.style.width = (24 * k) + 'px'; L.style.height = (12 * k) + 'px'; L.style.borderRadius = (6 * k) + 'px';
        pinEl(E.dispPinA, 6 * k, 6 * k); pinEl(E.dispPinB, 18 * k, 6 * k);
      }
    }
  }

  // The pose fold of the clock on FACE — the same four beats as the header's, at the size of the bay: lift out of
  // the bay into the room, the in-plane cartwheel about the seam (LUT switch at the top of the
  // arc, the leaf's 180° cancelling the mounting flip), then settle back into the bay in the new
  // pose. sizeDispBar owns both poses' statics and lands the result.
  async foldFacePose(toStacked) {
    if (this._faceFolding) return;
    const pose = toStacked ? 'stacked' : 'flat';
    if (this.state.facePose === pose) return;
    const E = this.els, M = this.MM;
    const wrap = E.dispFoldWrap, inner = E.dispFoldInner, dh = E.dispDateHalf, th = E.dispTimeHalf, bar = E.dispBar;
    this._facePoseUser = true;
    try { kept.set('pccweb.facePose', pose); } catch (e) {}
    if (!this.canAnimate() || !wrap || !inner || !dh || !th || !bar || this.state.section !== 'display') {
      this.setState({ facePose: pose }); this.sizeDispBar(); return;
    }
    this._faceFolding = true;
    const frame = bar.parentElement;
    frame.dataset.folding = '';                   // the room behind it gets darker
    const ease = 'cubic-bezier(.5,.03,.16,1)', easeMove = 'cubic-bezier(.55,.02,.14,1)';
    const face = () => this.faces.dispDate;
    const link = E.dispLink;
    const anims = [];
    const T = 1 / (this.props.stackFoldTempo || 1);   // same convention as the stage's foldTempo: a speed divisor
    // The end of the fold: its own, or endFaceFold() before that. Each wait says if the fold is over.
    let stop; const over = new Promise((yes) => { stop = () => yes(true); });
    const nap = (ms) => Promise.race([this.sleep(ms * T), over]);
    const land = this._endFaceFold = () => {
      if (this._endFaceFold !== land) return;
      this._endFaceFold = null; stop();
      this._faceFolding = false;
      wrap.style.removeProperty('--link-turn');
      delete frame.dataset.folding;
      this.setState({ facePose: pose });
      this.sizeDispBar();
      for (const a of anims) { try { a.cancel(); } catch (e) {} }
    };
    const play = (el, kf, opts) => { const a = el.animate(kf, { ...opts, duration: opts.duration * T, delay: (opts.delay || 0) * T }); anims.push(a); return a; };
    // The stage's linkage, same as the header fold: leaf 90° about the DATE-SIDE pin (inner wrap),
    // outer wrap — carrying the plate — 90° about the TIME-SIDE pin. The plate rides the wrap.
    // The glide home is MEASURED, with the centred bar's recentering folded into the target.
    try {
      if (toStacked) {
        const Wk = parseFloat(dh.style.width) || 0, Hk = parseFloat(dh.style.height) || 0;
        const kk = Hk / M.H, pin = 6 * kk;
        const kS = this.faceScale(this.faceWidth(bar.parentElement), 'stacked');
        const s = kS / kk, WS = M.W * kS;
        const O0 = bar.getBoundingClientRect();
        const D = Math.max(60, Wk + 24 - (O0.top - 60));   // clearance above the seam for the rising leaf
        bar.style.transformOrigin = '0 0';
        wrap.style.transformOrigin = (Wk + pin) + 'px ' + pin + 'px';    // time-side pin
        inner.style.transformOrigin = (Wk - pin) + 'px ' + pin + 'px';   // date-side pin
        play(bar, [{ transform: 'translateY(0px)' }, { transform: 'translateY(' + D + 'px)' }],
          { duration: 220, easing: easeMove, fill: 'forwards' });
        play(wrap, [linkTurn(0), linkTurn(90)],
          { duration: 560, delay: 140, easing: ease, fill: 'forwards' });
        play(inner, [{ transform: 'rotate(0deg)' }, { transform: 'rotate(90deg)' }],
          { duration: 500, delay: 320, easing: ease, fill: 'forwards' });
        this.turnHinge(nap(520), 'dispDate', false);
        if (await nap(840)) return;
        this.finishAll(anims);
        // Measured glide: take the landed stack to where the stacked statics will paint it —
        // the bar recentres when its width narrows, so the target shifts right by half the delta.
        const S = dh.getBoundingClientRect();
        const px = S.left - O0.left, py = S.top - D - O0.top;
        const tx = (2 * Wk - WS) / 2 - s * px, ty = -s * py;
        play(bar, [{ transform: 'translateY(' + D + 'px)' },
                   { transform: 'translate(' + tx + 'px,' + ty + 'px) scale(' + s + ')' }],
          { duration: 300, easing: ease, fill: 'forwards' });
        await nap(320);
      } else {
        // Reverse: swap to flat statics held folded (pixel-matched to the stacked rest), fly out,
        // unfold — leaf first, wrap with the plate following — then glide home flat.
        const C = dh.getBoundingClientRect();   // the stacked rest's leaf
        const kF = this.faceScale(this.faceWidth(bar.parentElement), 'flat');
        const Wk = M.W * kF, pin = 6 * kF, D = Wk + 24;
        bar.style.transformOrigin = '0 0';
        if (face()) face().setInverted(false);
        // ONE synchronous block, no intermediate paint: flat statics through the ONE writer — halves,
        // canvases, link, PINS and BAY all land where the post-fold relayout will put them (the
        // hand-copied subset used here before left the hinge screws and the floor shadow at their
        // stacked positions for the whole animation) — then wraps held folded INLINE (reflected by
        // forced layout, unlike pending WAAPI) + a bar transform matching the stacked rest.
        this.sizeDispBar(0, 'flat');
        wrap.style.transformOrigin = (Wk + pin) + 'px ' + pin + 'px'; holdLinkTurn(wrap, 90);
        inner.style.transformOrigin = (Wk - pin) + 'px ' + pin + 'px'; inner.style.transform = 'rotate(90deg)';
        bar.style.transform = 'none';
        const OB = bar.getBoundingClientRect(), L0 = dh.getBoundingClientRect();  // forced layout, no paint
        const sc = C.width / L0.width;
        const tx = (C.left - OB.left) - sc * (L0.left - OB.left), ty = (C.top - OB.top) - sc * (L0.top - OB.top);
        bar.style.transform = 'translate(' + tx + 'px,' + ty + 'px) scale(' + sc + ')';
        if (await Promise.race([this.raf2(), over])) return;
        play(bar, [{ transform: bar.style.transform }, { transform: 'translateY(' + D + 'px)' }],
          { duration: 300, easing: ease, fill: 'forwards' });
        if (await nap(310)) return;
        holdLinkTurn(wrap, 0); inner.style.transform = '';
        play(inner, [{ transform: 'rotate(90deg)' }, { transform: 'rotate(0deg)' }],
          { duration: 500, easing: ease, fill: 'forwards' });
        play(wrap, [linkTurn(90), linkTurn(0)],
          { duration: 560, delay: 180, easing: ease, fill: 'both' });
        this.turnHinge(nap(340), 'dispDate', true);
        if (await nap(760)) return;
        play(bar, [{ transform: 'translateY(' + D + 'px)' }, { transform: 'translateY(0px)' }],
          { duration: 280, easing: easeMove, fill: 'forwards' });
        await nap(300);
      }
    } finally { land(); }
  }
  /// The fold on FACE is over at once, in its final pose.
  _endFaceFold = null;
  endFaceFold() { if (this._endFaceFold) this._endFaceFold(); }
  /// A pose key of FACE. Without motion there is nothing to wait for.
  setFacePose(pose) {
    if (this._faceFolding || pose === this.state.facePose) return;
    if (!this.canAnimate()) return this.foldFacePose(pose === 'stacked');
    return this.move(async () => {
      if (this.state.pocketHas) await this.changeSeat();      // this took the place of the move that brings it to FACE
      await this.foldFacePose(pose === 'stacked');
    });
  }


  // The docked menu-bar clock is the SAME clock as the Display bar, just HEIGHT-constrained to
  // the menu bar instead of width-constrained to the panel. Size it from the board geometry so
  // its proportions (M.W:M.H = 7.68:1, digits inset) are respected exactly — a true miniature —
  // and lay the hinge (link + pins) on the seam with identical relative math to sizeDispBar.
  // The width that the header has for the docked clock. Its slot takes all that the other parts leave free. The sides
  // of the dock and of the pocket, the fold key and the gap before it are not the clock's.
  hdrDockAvail() {
    const slot = this.els.dockSlot;
    if (!slot || !slot.offsetParent) return null;                       // not laid out: nothing to measure
    const [dock, tray, fold] = ['.dock', '.tray', '.dock__fold'].map((q) => slot.querySelector(q));
    const css = (el, name) => (el ? getComputedStyle(el)[name] : ''), px = (el, name) => parseFloat(css(el, name)) || 0;
    const sides = (el) => px(el, 'paddingLeft') + px(el, 'paddingRight');
    // While the pocket is out of the page the key has no width: then the last one counts. A phone has no key.
    if (fold && fold.offsetWidth) this._hdrFoldW = fold.offsetWidth;
    const key = fold && css(fold, 'display') !== 'none' && this._hdrFoldW ? this._hdrFoldW + px(dock, 'columnGap') : 0;
    return slot.clientWidth - sides(dock) - sides(tray) - key;
  }
  HDR_H = 34;       // the docked clock, with 5 px of the pocket above it and below it
  HDR_MIN_H = 24;   // a lower docked clock cannot be read
  // The narrowest docked clock that can be read: open it is two boards wide, folded one board wide and two rows high.
  hdrNeeds(pose) { const M = this.MM; return pose === 'closed' ? M.W * this.HDR_MIN_H / (2 * M.H) : 2 * M.W * this.HDR_MIN_H / M.H; }
  // The clock is on FACE, or in the air. The pocket shows its outline.
  get hdrEmpty() { return !this.state.pocketHas; }
  // Hidden for want of width, the docked clock comes back when it fits again. The 24 px keep it from flickering.
  hdrUnhide() { if (this.state.hdrAutoHide && this.hdrDockAvail() >= this.hdrNeeds('closed') + 24) this.setState({ hdrAutoHide: false }, () => this.sizeHdrBar()); }

  /// `forcePose`: a journey needs the rig in this pose, at the size that it has here, however small. The header keeps its own.
  sizeHdrBar(forcePose) {
    const E = this.els, M = this.MM;
    const dock = E.dockSlot ? E.dockSlot.querySelector('[data-dockbar]') : null;
    if (!dock || !E.hdrDateHalf || !E.hdrTimeHalf) return;
    // The slot changes its width when a font loads or another part of the header changes, never through the dock.
    if (!this._hdrRO && typeof ResizeObserver !== 'undefined') { this._hdrRO = new ResizeObserver(() => this.sizeHdrBar()); this._hdrRO.observe(E.dockSlot); }
    // A narrow header shows the name while FACE is open, and no pocket. What is free beside the name says nothing about the clock.
    if (dock.offsetParent === null) return;
    // Height-constrained on a roomy header, width-constrained on a narrow one (phones): the docked
    // clock scales to the free space instead of running off the right edge of the viewport.
    const avail = this.hdrDockAvail();
    if (avail === null) return;             // no valid layout to size against — keep current state
    // (a real NEGATIVE avail is meaningful: the header is genuinely too tight -> k=0 -> auto-collapse)
    if (this._hdrFolding && !forcePose) return;           // a fold is choreographing the dock — don't fight it
    const pose = forcePose || this.state.hdrPose, closed = pose === 'closed';
    // OPEN = the flat line (2 boards wide, 1 row tall). CLOSED = the desk pose (1 board wide,
    // 2 rows tall — the clock of the stage at header scale, both rows ticking). The height is HDR_H at most
    // either way, so the closed rows are half-height; width budget is what the header spares.
    const k = closed
      ? Math.min(this.HDR_H / (2 * M.H), Math.max(avail, 0) / M.W)
      : Math.min(this.HDR_H / M.H, Math.max(avail, 0) / (2 * M.W));
    const legible = closed ? 2 * M.H * k >= this.HDR_MIN_H : M.H * k >= this.HDR_MIN_H;
    if (!legible && !forcePose) {
      // No room for a legible miniature. First fallback is PHYSICAL: fold to the desk pose (half
      // the width). Only when even that won't fit legibly does the dock hide entirely.
      if (!closed) {
        const kC = Math.min(this.HDR_H / (2 * M.H), Math.max(avail, 0) / M.W);
        if (2 * M.H * kC >= this.HDR_MIN_H) { this.setState({ hdrPose: 'closed', hdrPoseAuto: true }); this.sizeHdrBar(); return; }
      }
      if (!this.state.hdrAutoHide) this.setState({ hdrAutoHide: true });
      return;
    }
    const Wk = M.W * k, Hk = M.H * k;
    if (dock.dataset.pose === pose &&
        Math.abs((parseFloat(E.hdrTimeHalf.style.width) || 0) - Wk) < 0.5) return;   // already this pose+size — no write, no RO echo
    dock.dataset.pose = pose;
    dock.style.width = (closed ? Wk : 2 * Wk) + 'px';
    dock.style.height = (closed ? 2 * Hk : Hk) + 'px';
    dock.style.transform = ''; dock.style.zIndex = '';
    dock.style.cursor = closed ? 'pointer' : '';
    const dh = E.hdrDateHalf, th = E.hdrTimeHalf, wrap = E.hdrFoldWrap;
    for (const el of [dh, th]) { el.style.width = Wk + 'px'; el.style.height = Hk + 'px'; }
    if (wrap) { wrap.style.display = ''; wrap.style.transform = ''; }
    if (E.hdrFoldInner) E.hdrFoldInner.style.transform = '';
    if (closed) {
      // Desk pose: date directly above time, left edges shared — the stage's own layout.
      dh.style.left = '0px'; dh.style.top = '0px'; dh.style.transform = '';            // stacked mounting: no flip
      th.style.left = '0px'; th.style.top = Hk + 'px';
      if (this.faces.hdrDate) this.faces.hdrDate.setInverted(false);                   // stacked LUT
    } else {
      // Flat line: date left of time, the board's 180° mounting flip on, hinge on the seam.
      dh.style.left = '0px'; dh.style.top = '0px'; dh.style.transform = 'rotate(180deg)';
      th.style.left = Wk + 'px'; th.style.top = '0px';
      if (this.faces.hdrDate) this.faces.hdrDate.setInverted(true);                    // flat LUT
    }
    if (E.hdrDate) this.sizeFaceCanvas('hdrDate', E.hdrDate, dh, k);
    if (E.hdrTime) this.sizeFaceCanvas('hdrTime', E.hdrTime, th, k);
    this.layHdrLink(k, closed);
  }
  /// The link of the docked clock and the two pins in it.
  layHdrLink(k, closed) {
    const E = this.els, M = this.MM, L = E.hdrLink; if (!L) return;
    const pd = 2 * HEAD.r * k, bw = 1;   // each pin of the link is the head of a screw, as on FACE
    const pinEl = (el, cx, cy) => { if (!el) return; el.style.left = (cx - bw - pd / 2) + 'px'; el.style.top = (cy - bw - pd / 2) + 'px'; el.style.width = pd + 'px'; el.style.height = pd + 'px'; };
    if (closed) {
      // Vertical plate straddling the row seam at the shared left edge — exactly the stage's.
      L.style.left = '0px'; L.style.top = (M.H * k - 12 * k) + 'px';
      L.style.width = (12 * k) + 'px'; L.style.height = (24 * k) + 'px'; L.style.borderRadius = (6 * k) + 'px';
      pinEl(E.hdrPinA, 6 * k, 6 * k); pinEl(E.hdrPinB, 6 * k, 18 * k);
    } else {
      // Horizontal plate on the mid-line seam.
      L.style.left = (M.W * k - 12 * k) + 'px'; L.style.top = '0px';
      L.style.width = (24 * k) + 'px'; L.style.height = (12 * k) + 'px'; L.style.borderRadius = (6 * k) + 'px';
      pinEl(E.hdrPinA, 6 * k, 6 * k); pinEl(E.hdrPinB, 18 * k, 6 * k);
    }
  }

  handleResize() {
    if (!this.ready) return;
    // A clock on its way goes to a place that has moved: it is there at once.
    if (this.state.phase === 'leaving' || this.state.flying || this._hdrJourney) this.settleClock();
    else if (this.state.phase !== 'app') this.restOnStage();   // also a clock that folds or comes
    this.sizeDispBar();
    this.sizeHdrBar();
    this.hdrUnhide();
    // The clock folded itself for want of width: it unfolds when it fits open again.
    if (this.state.hdrPoseAuto && this.state.hdrPose === 'closed' && !this._hdrFolding && this.hdrDockAvail() >= this.hdrNeeds('open') + 24) {
      if (this.hdrEmpty || this.state.phase !== 'app') { this.setState({ hdrPose: 'open', hdrPoseAuto: false }); this.sizeHdrBar(); }       // the outline does not fold, and behind the stage nobody sees it
      else this.foldPocket(false);
    }
    this.drawCharts();
  }

  // ---------- loops ----------
  startLoops() {
    const loop = () => {
      this.raf = requestAnimationFrame(loop);
      // Guard the whole frame: this loop drives face-render, dispBar sizing and globe
      // spin. A throw in any one used to break the requestAnimationFrame chain, silently
      // freezing everything downstream (the marquee-froze-but-clock-ticks bug — the face
      // has its OWN loop so it kept animating while this loop was dead). Recover per-frame.
      try {
        const now = Date.now();
        const s = this.state;
        // Self-correcting: on any remount into Display the ref order can leave the halves
        // unsized. Detect the mismatch here (frame-driven, framework-agnostic) and re-run once.
        if (s.section === 'display' && s.phase === 'app' && this.els.dispWrap && this.els.dispDateHalf && this.els.dispWrap.clientWidth > 2) {
          const w = this.MM.W * this.faceScale(this.faceWidth(this.els.dispWrap), s.facePose);
          if (Math.abs((parseFloat(this.els.dispDateHalf.style.width) || 0) - w) > 1) this.sizeDispBar();
        }
        this.driveEmu();
        this.stageTick(now);
        this.allFaces((f, k) => { if (!this.unseen(k)) f.render(now); });
        if (s.section === 'ground' && s.groundProj !== 'flat' && s.phase === 'app' && (s.globeRotate || this._globeDrag)) {
          // Long computed trails (24h ≈ 24k points) are costly to reproject each frame, so throttle
          // the rotating globe to ~18 fps and step 3× per redraw — smooth spin, a third of the cost.
          const heavy = s.globeTrails && s.skyTrailAge > 5400 && (this.appMode() === 'simulation' || !!this.archTrails(s.skyTrailAge)) && !this._globeDrag;
          if (heavy) {
            if (now - (this._globeHeavyAt || 0) >= 55) { this._globeHeavyAt = now; this.globeRot.lon += 0.084; this.drawChart('globe'); }
          } else {
            if (s.globeRotate && !this._globeDrag) this.globeRot.lon += 0.028;
            this.drawChart('globe');
          }
        }
      } catch (e) { if (!this._loopErr) { this._loopErr = 1; console.error('[pcc] render-loop frame error (recovering):', e); } }
    };
    loop();
    this.hz = setInterval(() => this.onTick(), 1000);
    // Marquee runs on its OWN timer, decoupled from the render loop above — a stalled or
    // throwing render frame must never freeze scrolling text. setInterval also survives
    // rAF throttling. Fine-grained tick (70ms) gated by the per-speed dwell below.
    this.marqTimer = setInterval(() => { try { this.marqueeTick(); } catch (e) {} }, 70);
    this.onTick();
    this.startDataSources(); // begin polling any saved REST sources
  }

  onTickStats() {
    this._hist = this.histSeries();   // once per tick: the SIGNAL/POSITION histories (recorded + live) for the window
    this._pos = this.posStats();
    this._timing = this.timingStats();
  }

  onTick() {
    if (!this.session) return;
    if (this.state.phase === 'stage' && this.els.stageBar && this.els.stageBar.textContent !== this._barSaid) this.fitBar();      // other words, another height
    // Docked-clock fit: converge within a second in every scenario (fold reveal, font load, rotate,
    // dock toggle) — the observer/mount triggers all have gaps, and the apply-guard makes this a
    // no-op (two rect reads) when the size is already right.
    this.sizeHdrBar();
    this.hdrUnhide();
    // REVIEW: session.S is frozen to the playhead by the scrub — never advance live data over it.
    if (this._reviewing) { this.onTickStats(); this.drawCharts(); return; }
    // A clock on the wire drives session.S with its lines. In a simulation the emulator sends them.
    if (!this.session.S.real) this.session.tick(Date.now(), this.emu);
    // The menu closes by itself after 15 s, also where the page draws no frames.
    if (this.emu && this.emu.menuState().layer !== 0) this.repaintFace();
    this.mirrorDeviceClock();
    // Bridge RX-staleness watchdog: a host-side unplug over the pccd bridge leaves the WebSocket
    // open, so without this the app stays CONNECTED on a frozen stream. Drops to Standby after 8 s
    // of silence, and connects again when the clock is back (self-guarded; a no-op without a clock).
    if (this.realdev && this.realdev.checkRxStale && !this._pccdUpdating) this.realdev.checkRxStale();   // a self-update drops the bridge briefly — not a "clock lost"
    this.fillPulses();
    // Telemetry logging — CONNECTED real data only. On by default (it stays on this machine, like
    // pccd's recorder); turning it off must stop beginSession/record too, not just the UI, so nothing
    // (not even the sessions row with the observer's home coordinates) is written while it is off.
    // Paused while pccd's recorder covers this clock: one record, the daemon's. Edge-detect here
    // (rather than importing the logger into realdev.js) so simulation can never reach the log.
    // Disabling (or pccd taking over) mid-session ends the open session cleanly.
    if (this.telemetryLog) {
      const S = this.session.S;
      const on = this.telemetryLog.enabled && !this.pccdRecords();
      const real = !!(S && S.real && S.connected && on);
      if (real && !this._wasReal) {
        this.telemetryLog.beginSession({ observerLat: S.obs && S.obs.lat, observerLon: S.obs && S.obs.lon, portLabel: S.portLabel || '' });
      } else if (!real && this._wasReal) {
        this.telemetryLog.endSession();
      }
      this._wasReal = real;
      if (real) this.telemetryLog.record(S);   // dedupes on the whole second; fire-and-forget
    }
    // Firmware learned-model refresh: the on-die tempcomp model evolves slowly, so re-request the
    // read-back every 5 min while a real clock streams (sent once at connect in realdev.js). Logged
    // as tx like every other command — no silent chatter.
    this._tcDumpTick = (this._tcDumpTick || 0) + 1;
    if (this._tcDumpTick >= 300) {
      this._tcDumpTick = 0;
      const S2 = this.session.S;
      if (S2 && S2.real && S2.connected && this.realdev) {
        this.realdev.send('tc_dump = on');
        if (this.session.log) this.session.log('tx', 'tc_dump = on');
      }
    }
    // ADEV/HDEV ladder refresh: $PMADEV/$PMHDEV are dump-on-request, so poll while a real clock is
    // connected AND the TIMING room is open (where the chart lives) — else the σ_y(τ) plot never fills.
    // Every ~15 s: the curve evolves slowly, and the firmware's accumulator is already running.
    this._adevDumpTick = (this._adevDumpTick || 0) + 1;
    if (this._adevDumpTick >= 15) {
      this._adevDumpTick = 0;
      const S3 = this.session.S;
      if (S3 && S3.real && S3.connected && this.realdev && this.state.section === 'timing') {
        this.realdev.send('adev_dump = on'); this.realdev.send('hdev_dump = on');
        this._adevAsked = (this._adevAsked || 0) + 1;   // unanswered asks drive the honest no-answer state
        if (this.session.log) { this.session.log('tx', 'adev_dump = on'); this.session.log('tx', 'hdev_dump = on'); }
      }
    }
    // Sky-history persistence: snapshot the accumulations every 30 s while a session is live, so a
    // reload (or an accidental unplug) doesn't erase hours of collected sky. Kind-separated buckets.
    this._skySaveTick = (this._skySaveTick || 0) + 1;
    if (this._skySaveTick >= 30 && this.session && this.session.S.connected) { this._skySaveTick = 0; this.saveSkyHistory(); }
    // Stale-tab watch: every 10 min, compare the page's baked build stamp against the SERVED
    // build-info.json. A pccd overlay refresh (or Pages deploy behind the daemon) swaps the files
    // on disk while this tab keeps running the old JS — this is the only way the tab finds out.
    this._appStaleTick = (this._appStaleTick || 0) + 1;
    if (this._appStaleTick >= 600) { this._appStaleTick = 0; this.checkAppStale(); }
    this.onTickStats();
    this.setState({ tick: this.state.tick + 1 });
    // One frame at a time: a page that is out of sight gets none, and hours of them would all run when it is seen again.
    if (!this._paintDue) { this._paintDue = true; requestAnimationFrame(() => { this._paintDue = false; this.drawCharts(); this.scrollLog(); }); }
  }

  // Run the on-screen face on the CONNECTED clock's GPS time, not host time, so MJD / unix /
  // ISO match the real Mk IV (the host clock may be seconds — or worse — off from GPS). RMC
  // gives whole-second UTC; baseline the host→device offset from the instant a device second
  // landed (deviceTimeAtHost) and HOLD it, letting the host interpolate sub-seconds — re-
  // baselining every second would just inject sync jitter. Cleared back to host time on
  // disconnect / in simulator mode (there's no device to mirror).
  mirrorDeviceClock() {
    const S = this.session && this.session.S;
    if (S && S.real && S.deviceTimeMs && S.deviceTimeAtHost) {
      if (this._devClockOffset == null) this._devClockOffset = S.deviceTimeMs - S.deviceTimeAtHost;
      this.allFaces((f) => { if (f.setClockOffset) f.setClockOffset(this._devClockOffset); });
    } else if (this._devClockOffset != null) {
      this._devClockOffset = null;
      this.allFaces((f) => { if (f.setClockOffset) f.setClockOffset(0); });
    }
  }

  drawCharts() {
    const s = this.state.section;
    // BRIGHTNESS was painted only on mount, on drag and on preset load, so the curve's operating
    // point sat wherever it was left. Repaint it on the tick like every other live readout.
    if (s === 'devbright') this.drawChart('dacCurve');
    else if (s === 'satellites') this.drawChart('sky');
    else if (s === 'signal') { this.drawChart('cn0elev'); this.drawChart('cn0time'); }
    else if (s === 'position') { this.drawChart('posScatter'); this.drawChart('dop'); this.drawChart('cont'); }
    else if (s === 'archive') { this.fetchArchive(); this.drawChart('archSky'); }
    else if (s === 'timing') { this.drawChart('phase'); this.drawChart('stair'); this.drawChart('ppmtemp'); this.drawChart('adev'); this.spSyncSource(); this.drawChart('signalPath'); this.spKick(); this.fetchArchive(); this.drawChart('archOffset'); this.drawChart('archAux'); }
    else if (s === 'export') { this.readRecorder(); this.drawChart('reviewCanvas'); }
    else if (s === 'datalink') this.drawChart('light');
    else if (s === 'ground') {
      if (this.state.groundProj === 'flat') this.drawChart('map');
      else if (!this.state.globeRotate) this.drawChart('globe');   // rotating globe repaints on its own driver
    }
  }

  drawChart(name) {
    if (!this.ready) return;
    const el = this.els[name];
    if (!el) return;
    // Canvas-sizing race: when a room mounts (or un-hides) before layout has
    // settled, el.clientWidth is 0, so c2d() falls back to a 300px bitmap that
    // CSS then stretches across the real width — the "squished on load" flash
    // seen across every chart. Don't paint an unsized canvas; instead observe it
    // once and redraw the instant it gets a real box (RO delivers an initial
    // observation immediately if it's already sized).
    if ((el.clientWidth | 0) < 2 || (el.clientHeight | 0) < 2) { this.observeCanvas(el, name); return; }
    const T = this.tok(el), S = this.session.S, CH = this.CH, st = this.state;
    const nowMs = this.viewNowMs(), nowS = Math.floor(nowMs / 1000);   // the playhead while REVIEWING
    const known = this.placeShown().lat != null;                       // a clock without a fix: its place is not
    if (name === 'light') return st.flashed == null ? CH.drawNothing(el, T, 'DARK') : undefined;      // else startFlash() paints it
    if (name === 'dacCurve') return CH.drawDacCurve(el, T, st.dacCurve, this._dacDrag, {
      presets: Object.values(this.DAC_PRESETS).map((p) => p.map(([adc, dac]) => ({ adc, dac }))),
      interp: true, live: this.dacLive(),
    });
    if (name === 'sky') {
      const trails = new Map();
      // The span is that of the trails. The heat map takes it too, so it needs the tracks also while the trails are off.
      const cut = st.skyTrailAge, { source } = this.skyHistory();
      if (st.skyTrails || st.skyHeatmap) for (const [k, tr] of source) {
        const f = tr.filter((p) => nowS - p.t <= cut);
        if (f.length > 1) trails.set(k, f);
      }
      return CH.drawSky(el, T, {
        sats: S.sats, trails, now: nowS,
        sun: known ? ASTRO.sunPos(nowMs, S.obs.lat, S.obs.lon) : null,
        moon: known ? ASTRO.moonPos(nowMs, S.obs.lat, S.obs.lon) : null,
      }, { heatmap: st.skyHeatmap, horizon: st.skyHorizon ? this.horizonOf() : null, trails: st.skyTrails, labels: st.skyLabels, trailAge: cut, heatLong: cut > 5400, lineAge: cut });
    }
    if (name === 'cn0elev') return CH.drawCn0Elev(el, T, S.sats, st.sigMedian);
    if (name === 'cn0time') {
      const fil = st.sigFilter;
      const top = S.sats.filter((x) => x.visible && (fil === 'all' || x.constId === fil)).sort((a, b) => (b.cn0 ?? 0) - (a.cn0 ?? 0)).slice(0, 8);
      // One live WINDOW across the strip charts (SIGNAL + POSITION) — a dropout here lines up
      // with the DOP spike and position jump at the same instant on the POSITION tab.
      const H = this._hist || this.histSeries();
      return CH.drawCn0Time(el, T, top.map((x) => ({ tok: x.tok, pts: H.cn0Hist.get(x.key) || [] })), st.posWindow, nowS, H.noteCn0);
    }
    if (name === 'posScatter') return CH.drawPosScatter(el, T, this._pos.pts, { ...this._pos, note: (this._hist || this.histSeries()).notePos }, nowS);
    if (name === 'dop') { const H = this._hist || this.histSeries(); return CH.drawDop(el, T, H.dopHist, st.posWindow, nowS, H.notePos); }
    if (name === 'cont') { const H = this._hist || this.histSeries(); return CH.drawContinuity(el, T, H.fixHist, st.posWindow, nowS, S.ttff == null ? null : S.t0 + S.ttff, H.notePos); }
    // Without a clock and without a simulation S.pps can still hold the last ones: they are not drawn. REVIEW lies over any
    // state and fills S.pps from the recording.
    if (this.appMode() === 'standby' && !this._reviewing && ['phase', 'stair', 'ppmtemp', 'adev'].includes(name)) return CH.drawNothing(el, T, 'NO CLOCK');
    if (name === 'phase') return CH.drawPhase(el, T, S.pps.list, 1800, nowS, lockState({ lastEdge: S.pps.lastEdge, now: nowS }) === 'holdover' ? S.pps.lastEdge : 0);
    if (name === 'stair') return CH.drawStair(el, T, S.pps.samples, 1800, nowS, S.pps.tempHist, S.pps.lastEdge);
    if (name === 'ppmtemp') return CH.drawPpmTemp(el, T, S.pps.samples, this._timing ? this._timing.fit : driftFit([]));
    if (name === 'adev') return CH.drawAdev(el, T, S.stab, this.adevHint());
    if (name.startsWith('arch')) {
      const A = this._arch, why = !A ? 'READING THE RECORDING' : A.failed ? NO_ANSWER[A.src] : 'NOTHING RECORDED IN THIS TIME';
      if (name === 'archOffset') return CH.drawArchiveOffset(el, T, A && A.src === 'pccd' ? A.t : null, why);
      return name === 'archAux' ? CH.drawArchiveAux(el, T, A && A.t, why) : CH.drawArchiveSky(el, T, A && A.s, why);
    }
    if (name === 'signalPath') {
      const pf = this._spPf || this.spCompute();
      if (!pf) return;   // no honest source (standby, or connection without a raw feed) — the absent state owns the panel
      return CH.drawSignalPath(el, T, pf, { K: this.state.sp.K, window: this.state.sp.window, reduced: this.reduced, nowIdx: this._spNow });
    }
    const gcut = (g) => {
      const comp = this.simTrails(st.skyTrailAge) || this.archTrails(st.skyTrailAge);
      if (comp) return comp.gtrails;   // from the orbits, or from the recording: they span the window
      return new Map([...g].map(([k, way]) => [k, way.filter((p) => p.t >= nowMs / 1000 - st.skyTrailAge)]));
    };
    if (name === 'globe' || name === 'map') {
      const g = { land: this.land, sats: S.sats, gtrails: gcut(S.gtrails), now: nowS, dark: st.theme === 'dark',
        sun: ASTRO.sunPos(nowMs, S.obs.lat, S.obs.lon), moon: ASTRO.moonPos(nowMs, S.obs.lat, S.obs.lon), obs: known ? S.obs : null,
        opts: { terminator: st.globeTerm, trails: st.globeTrails, labels: st.globeLabels, graticule: st.globeGrat, trailAge: st.skyTrailAge, time: st.globeClock ? new Date(nowMs).toISOString().slice(11, 19) + ' UTC' : '' } };
      return name === 'map' ? CH.drawMap(el, T, g) : CH.drawGlobe(el, T, { ...g, rot: this.globeRot });
    }
    if (name === 'reviewCanvas') return drawReview(el, T, this._review, this._rvBusy ? 'READING THE RECORDING' : this._rvFailed ? NO_ANSWER[this._rvFailed] : 'NOTHING RECORDED YET');
  }

  // Wait until `el` has a real layout box, then draw `name` exactly once — so
  // the correct-size draw is the canvas's first-ever paint (no squished 300px
  // fallback, no blank gap). Driven by setTimeout, NOT requestAnimationFrame:
  // rAF is fully paused while the document is hidden/backgrounded (and reading
  // clientWidth in the callback forces the pending layout), whereas timers keep
  // firing. Bounded (~1.3 s) so a genuinely hidden room's canvas stops retrying;
  // the next section-change / onTick redraw paints it once it is actually shown.
  observeCanvas(el, name) {
    if (el._pccSizeWait) return; // already waiting on this element
    let tries = 0;
    const attempt = () => {
      if (!this.ready || !el.isConnected) { el._pccSizeWait = 0; return; }
      if ((el.clientWidth | 0) >= 2 && (el.clientHeight | 0) >= 2) { el._pccSizeWait = 0; this.drawChart(name); return; }
      if (++tries > 40) { el._pccSizeWait = 0; return; }
      el._pccSizeWait = setTimeout(attempt, 32);
    };
    el._pccSizeWait = setTimeout(attempt, 0);
  }

  /// The place on the Earth that faces the reader. (A globe that rotates is drawn again by itself.)
  turnGlobe(lon, lat) {
    this.globeRot = { lon, lat: Math.max(-80, Math.min(80, lat)) };
    if (!this.state.globeRotate) this.drawChart('globe');
  }
  bindGlobe(el) {
    if (el._pccBound) return;
    el._pccBound = 1;
    el.style.touchAction = 'pan-y'; el.style.cursor = 'grab';      // a finger that moves up or down moves the page
    el.addEventListener('pointerdown', (e) => {
      this._globeDrag = { x: e.clientX, y: e.clientY, lon: this.globeRot.lon, lat: this.globeRot.lat };
      try { el.setPointerCapture(e.pointerId); } catch (x) {}
    });
    el.addEventListener('pointermove', (e) => {
      if (!this._globeDrag) return;
      const R = Math.min(el.clientWidth, el.clientHeight) / 2 || 200, from = this._globeDrag;
      this.turnGlobe(from.lon - (e.clientX - from.x) / R * 70, from.lat + (e.clientY - from.y) / R * 70);
    });
    const up = () => { this._globeDrag = null; };
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
  }

  /// One value of a point, or both. The points stay in order, at least one step of the sensor apart. Returns the point.
  setDacPoint(i, { adc, dac }) {
    const c = this.state.dacCurve, was = c[i], to = (v, old, lo, hi) => (Number.isFinite(v) && lo <= hi ? Math.max(lo, Math.min(hi, Math.round(v))) : old);
    const p = { adc: to(adc, was.adc, i ? c[i - 1].adc + 1 : 0, i < c.length - 1 ? c[i + 1].adc - 1 : 4095), dac: to(dac, was.dac, 0, 4095) };
    this.setState({ dacCurve: c.map((q, j) => (j === i ? p : q)) });
    this.drawChart('dacCurve');
    return p;
  }
  // Take the point nearest to the finger, up to 24 px away, and move it. Elsewhere on the picture a finger moves the page.
  bindDacCurve(el) {
    if (el._pccBound) return;
    el._pccBound = 1;
    const at = (e) => { const r = el.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top, on: this.CH.dacPlot(r.width, r.height) }; };
    const near = (e) => { if (this._reviewing) return null; const { x, y, on } = at(e), far = this.state.dacCurve.map((p) => Math.hypot(x - on.X(p.adc), y - on.Y(p.dac))), least = Math.min(...far); return least > 24 ? null : far.indexOf(least); };
    el.addEventListener('touchstart', (e) => { if (near(e.touches[0]) != null) e.preventDefault(); }, { passive: false });
    el.addEventListener('pointerdown', (e) => {
      this._dacDrag = near(e);
      if (this._dacDrag == null) return;
      try { el.setPointerCapture(e.pointerId); } catch (x) {}
      this.drawChart('dacCurve');
    });
    el.addEventListener('pointermove', (e) => {
      if (this._dacDrag == null) { el.style.cursor = near(e) == null ? '' : 'grab'; return; }
      const { x, y, on } = at(e);
      this.setDacPoint(this._dacDrag, { adc: on.adc(x), dac: on.dac(y) });
    });
    const up = () => { if (this._dacDrag != null) { this._dacDrag = null; this.drawChart('dacCurve'); } };
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
  }
  // The three factory sensor responses. REV D
  // (VTT9812FH, R11=470K) is byte-identical to the firmware's baked brightnessCurve[]; REV C and
  // GL5549 are the LDR boards. They are also the ghost curves the editor draws underneath.
  get DAC_PRESETS() {
    return {
      revc: [[0, 0], [1425, 737], [2566, 1601], [3396, 2725], [4095, 4095]],
      gl5549: [[0, 0], [1860, 225], [3050, 684], [3920, 2269], [4095, 4095]],
      revd: [[0, 0], [131, 365], [1076, 1422], [2774, 2665], [3849, 4095]],
    };
  }
  loadDacPreset(name) {
    const P = this.DAC_PRESETS[name];
    if (!P) return;
    this.setState({ dacCurve: P.map(([adc, dac]) => ({ adc, dac })) });
    this.drawChart('dacCurve');
  }
  // Which factory response the editor is sitting on, '' once it has been dragged off one.
  dacPresetName() {
    const c = this.state.dacCurve;
    for (const [k, P] of Object.entries(this.DAC_PRESETS)) {
      if (P.every(([adc, dac], i) => c[i] && c[i].adc === adc && c[i].dac === dac)) return k;
    }
    return '';
  }
  // The operating point to mark on the curve. In simulation: the ambient code the emulator's
  // phototransistor is reading, through the firmware's own lookup. Connected: the clock's own report
  // ($PMBRIT) — the code its sensor read and the rail its loop chose, so the mark sits on the curve the
  // clock is RUNNING, which is not necessarily the one being edited here until it is applied. A manual
  // override or standby bypasses the curve altogether, and firmware without brightness_report says
  // nothing — in those cases the plot shows no operating point rather than a plausible one. The source
  // is read from the firmware, not from the checkbox, so the mark can never contradict the clock.
  dacLive() {
    if (!this.CH) return null;
    if (this._reviewing || this.appMode() === 'connected') {
      const b = this.brightLive();
      return b && b.src === 'A' ? { adc: b.adc, dac: b.dac } : null;
    }
    if (!this.emu) return null;
    if (this.emu.brightnessOverride && this.emu.brightnessOverride() >= 0) return null;
    const adc = this.state.ambientAdc;
    return { adc, dac: this.CH.dacAt(this.state.dacCurve, adc) };
  }
  // The connected clock's dimmer report, or null: no clock, a firmware without it, or a report that has stopped.
  brightLive() {
    if (this.appMode() !== 'connected' && !this._reviewing) return null;
    return this.session && this.session.S ? lightOf(this.session.S, this.viewNowMs()) : null;
  }
  // Connected long enough that a first $PMBRIT is overdue (it follows the connect-time request within
  // a second), so its absence says something about the firmware rather than the link coming up.
  brightOverdue() {
    const S = this.session && this.session.S;
    return !!(this.appMode() === 'connected' && S && S.realConnectedAt && Date.now() - S.realConnectedAt > 5000);
  }
  // Firmware brightness-curve keys. PLAIN human DAC value — the firmware stores 4095−value
  // internally (invert=1); do NOT pre-invert here (survey must-do #1).
  dacCommands() { return this.state.dacCurve.map((p, i) => `BS${i + 1} = ${p.adc},${p.dac}`); }
  applyDacCurve() { for (const line of this.dacCommands()) this.command(line); this.drawChart('dacCurve'); }
  // One stop, not five — the macOS pane's per-row Send. Same transport, same RAM-only lifetime.
  sendDacPoint(i) { const line = this.dacCommands()[i]; if (line) this.command(line); }
  // Back to what the clock's own config.txt said. Inert until a drive has actually been read —
  // there is no read-back over serial, so an unread device has told us nothing to revert to.
  revertDacCurve() {
    const c = this.state.deviceCurve;
    if (!c || c.length !== 5) return;
    this.setState({ dacCurve: c.map((p) => ({ adc: p.adc, dac: p.dac })) });
    this.drawChart('dacCurve');
  }
  // ---------- named curves (this browser only; never reaches the clock) ----------
  saveDacPresets() { try { kept.set('pccweb.dacPresets', JSON.stringify(this.state.dacPresets)); } catch (e) {} }
  saveDacPreset() {
    const el = this.els.dacPresetName;
    const name = String((el && el.value) || '').trim();
    if (!name || this.state.dacCurve.length !== 5) return;   // empty names rejected, five points or nothing
    const pts = this.state.dacCurve.map((p) => [p.adc, p.dac]);
    this.setState({ dacPresets: this.state.dacPresets.filter((p) => p.name !== name).concat([{ name, pts }]) },
      () => this.saveDacPresets());
    if (el) el.value = '';
  }
  loadDacCustom(name) {
    const p = this.state.dacPresets.find((x) => x.name === name);
    if (!p || !Array.isArray(p.pts) || p.pts.length !== 5) return;   // re-checked here, not just on load
    this.setState({ dacCurve: p.pts.map(([adc, dac]) => ({ adc, dac })) });
    this.drawChart('dacCurve');
  }
  deleteDacCustom(name) {
    this.setState({ dacPresets: this.state.dacPresets.filter((p) => p.name !== name) }, () => this.saveDacPresets());
  }

  // ---------- REST data sources ----------
  dsValues = new Map();                                // id -> { value, error, at, sent: the last value on the display }
  _textFrom = null;                                    // the source whose value is the text on the display. null: the user's own
  // AUTO of an earlier visit sends nothing to a clock. There it counts from the moment that it is switched on until DISCONNECT.
  _dsAuto = new Set();
  dsAuto(src) { return this.appMode() === 'connected' ? this._dsAuto.has(src.id) : !!src.autoPush; }
  toggleDsAuto(src) {
    const on = !this.dsAuto(src);
    if (on && this.appMode() === 'connected') this._dsAuto.add(src.id); else this._dsAuto.delete(src.id);
    this.setState({ dataSources: this.state.dataSources.map((s) => (s.id === src.id ? { ...s, autoPush: on } : s)) }, () => this.saveDataSources());
    if (on) this.pushDataSource(src);
  }
  saveDataSources() { try { kept.set('pccweb.dataSources', JSON.stringify(this.state.dataSources)); } catch (e) {} }
  startDataSources() {
    if (!this.dsTimers) this.dsTimers = new Map();
    for (const t of this.dsTimers.values()) clearInterval(t);
    this.dsTimers.clear();
    for (const src of this.state.dataSources) {
      if (!src.enabled) continue;
      this.pollDataSource(src);
      this.dsTimers.set(src.id, setInterval(() => this.pollDataSource(src), Math.max(5, src.pollSec || 60) * 1000));
    }
  }
  async pollDataSource(src) {
    const r = await DS.fetchValue(src), now = this.state.dataSources.find((s) => s.id === src.id);
    if (!now) return;                                  // deleted while it waited
    const { sent } = this.dsValues.get(src.id) || {}, value = r.ok ? String(r.value) : null;
    this.dsValues.set(src.id, { value, error: r.ok ? null : r.error, at: Date.now(), sent });
    this.setState({});
    if (r.ok && value !== sent && this.dsAuto(now)) this.pushDataSource(now, true);
  }
  // PUSH is a request. AUTO leaves a countdown, a test, BLANK and the user's own text alone.
  pushDataSource(src, auto) {
    const v = this.dsValues.get(src.id), s = this.state;
    if (!v || v.value == null || this.appMode() === 'standby') return;
    if (auto && (s.standby || s.diag !== 'off' || s.mode === 'countdown' || (s.mode === 'text' && !this._textFrom))) return;
    v.sent = v.value;
    this.showText(v.value, src.id);
  }
  // Put a text on the display. The answer is the text as the display has it, or '' when there is nothing to show.
  showText(text, from = null) {
    const t = plainText(text).trimEnd();
    if (!t.trim()) return '';
    this._textFrom = from; this.marqOff = 0;
    this.set2({ mode: 'text', text: t, standby: false, diag: 'off' });
    return t;
  }
  // SEND, or Enter in its field. The field has the text as it is on the display then.
  sendText() { const el = this.els.textInput, sent = el && this.showText(el.value); if (sent) el.value = sent; }
  addDataSource() {
    const g = (k) => this.els[k] ? this.els[k].value.trim() : '';
    let endpoint = g('dsUrl'); if (!endpoint) { this.askFor('dsUrl'); return; }
    if (!endpoint.includes('://')) endpoint = (/^(localhost|[\w-]+\.local|\d+(\.\d+){3})(?![\w.-])/i.test(endpoint) ? 'http://' : 'https://') + endpoint;     // a server at home speaks http
    const mode = this.state.dsMode || 'json';
    const src = {
      id: 'ds' + Date.now(), name: g('dsName') || endpoint, endpoint, extractMode: mode,
      jsonKeyPath: mode === 'json' ? g('dsPath') : '', regex: mode === 'regex' ? g('dsPath') : '',
      displayFormat: g('dsFormat') || '{v}', pollSec: Math.max(5, parseInt(g('dsInterval'), 10) || 60),
      autoPush: false, enabled: true,
    };
    this.setState({ dataSources: this.state.dataSources.concat([src]) }, () => { this.saveDataSources(); this.startDataSources(); });
    for (const [k, v] of [['dsName', ''], ['dsUrl', ''], ['dsPath', ''], ['dsFormat', '{v}']]) if (this.els[k]) this.els[k].value = v;
  }
  deleteDataSource(id) {
    this.dsValues.delete(id);
    this.setState({ dataSources: this.state.dataSources.filter((s) => s.id !== id) }, () => { this.saveDataSources(); this.startDataSources(); });
  }
  mutateDataSource(id, fn) {
    this.setState({ dataSources: this.state.dataSources.map((s) => s.id === id ? fn({ ...s }) : s) }, () => { this.saveDataSources(); this.startDataSources(); });
  }

  setPosWindow(s) { this.setState({ posWindow: s }, () => { this.onTickStats(); this.setState({}, () => this.drawCharts()); }); }      // the numbers for that window, then the page

  // ---- recorded SIGNAL / POSITION histories ----------------------------------------------------------
  // pccd records every satellite's C/N0 once a minute (S rows) and the fix every 10 s (P rows, 0.8+), so
  // the SIGNAL and POSITION windows reach back past this tab's connect — and past its closing. Same join
  // as the trails: recorded points up to the live buffer's first, then the live buffer (denser, and up
  // to the current second). Cached per window, refetched at most once a minute; null without a recorder,
  // from a pccd older than the series, or until the first reply lands (the live buffers draw meanwhile).
  archHist(winSec) {
    const S = this.session && this.session.S, hi = this.state.bridgeInfo && this.state.bridgeInfo.history;
    if (!S || !hi || !S.real || !this.realdev || this._archTrailNone) return null;
    const c = this._archHist, now = Date.now();
    if (!this._archHistBusy && now >= (this._archHistRetryAt || 0) && (!c || c.win !== winSec || now - c.at >= 60000)) this.fetchArchHist(winSec);
    if (!c || c.win !== winSec) return null;
    // ENU needs the observer, which the P rows don't carry (they carry the fix itself): redo on a move.
    const obsKey = S.obs.lat.toFixed(5) + ',' + S.obs.lon.toFixed(5);
    if (c.obsKey !== obsKey) { c.posHist = this.archEnu(c.pos, S.obs); c.obsKey = obsKey; c.merged = null; }
    if (!c.merged || now - c.mergedAt >= 5000) { c.merged = this.joinLiveHist(c); c.mergedAt = now; }
    return c.merged;
  }
  async fetchArchHist(winSec) {
    this._archHistBusy = true;
    const to = Math.floor(Date.now() / 1000), minutes = Math.min(1440, Math.max(60, Math.ceil(winSec / 60))), posPoints = Math.min(4000, Math.max(120, Math.ceil(winSec / 10)));
    const get = (series, points) => this.realdev.fetchBridgeHistory({ series, from: to - winSec, to, points });
    try {
      const sats = await get('sats', minutes), sky = await get('sky', minutes); let pos = this._archPosNone ? [] : await get('pos', posPoints);
      if (sats.length && !('sats' in sats[0])) { this._archTrailNone = true; return; }   // pccd < 0.7 answers with the timing series
      if (pos.length && !('lat' in pos[0])) { this._archPosNone = true; pos = []; }        // pccd < 0.8: no P rows yet
      // A point's `step`: how many seconds until the next one is due. 0 is pccd's "not known" for a DOP.
      const cn0 = new Map(), step = Math.max(10, winSec / posPoints);
      for (const { t, key, cn0: v } of recordedSats(sats)) if (v != null) pushTo(cn0, key, { t, v, step: 60 });
      for (const r of pos) r.step = step;
      const dopHist = pos.map((r) => ({ t: r.t, h: r.hdop || null, p: r.pdop || null, v: r.vdop || null, step }));
      const fixHist = pos.map((r) => ({ t: r.t, type: r.fix, sats: r.used, step }));
      // A row of `pos` needs a fix. The row that `sky` has for each minute, to half a minute, says when there was none.
      let i = 0;
      const near = (t) => { while (i < pos.length && pos[i].t < t - 1.5 * step) i++; return i < pos.length && pos[i].t <= t + 1.5 * step; };
      fixHist.push(...sky.filter((r) => r.fix === 0 && !near(r.t)).map((r) => ({ t: r.t, type: 0, sats: 0, step: 60 })));
      fixHist.sort((a, b) => a.t - b.t);
      this._archHist = { win: winSec, at: Date.now(), cn0, pos, dopHist, fixHist, posHist: null, obsKey: null, merged: null, mergedAt: 0 };
      this.onTickStats();
      this.drawChart('cn0time'); this.drawChart('posScatter'); this.drawChart('dop'); this.drawChart('cont');
      this.setState({});
    } catch (e) { this._archHistRetryAt = Date.now() + 60000; }
    finally { this._archHistBusy = false; }
  }
  archEnu(pos, obs) {
    const cosLat = Math.cos(obs.lat * Math.PI / 180);
    return pos.map((r) => ({ t: r.t, step: r.step, e: (r.lon - obs.lon) * 111320 * cosLat, n: (r.lat - obs.lat) * 111320, lat: r.lat, lon: r.lon, alt: r.alt }));
  }
  joinLiveHist(c) {
    const S = this.session.S;
    return { cn0Hist: filledEach(S.cn0Hist, c.cn0), posHist: filled(S.posHist, c.posHist || []), dopHist: filled(S.dopHist, c.dopHist), fixHist: filled(S.fixHist, c.fixHist) };
  }
  // The SIGNAL / POSITION histories for the live WINDOW: recorded + live when a recorder stands behind
  // this connection, else the live buffers. `note` states the depth when it falls short of the window,
  // so a half-empty 24 h chart reads as honest, not broken.
  histSeries() {
    const S = this.session && this.session.S, win = this.state.posWindow, nowS = Math.floor(this.viewNowMs() / 1000);
    if (!S) return { cn0Hist: new Map(), posHist: [], dopHist: [], fixHist: [], notePos: '', noteCn0: '' };
    // REVIEWING: S holds the scrubbed window already; the recorder's latest rows would paint over it.
    const rec = (!this._reviewing && S.real && this.state.bridgeInfo && this.state.bridgeInfo.history) ? this.archHist(win) : null;
    const out = rec || { cn0Hist: S.cn0Hist, posHist: S.posHist, dopHist: S.dopHist, fixHist: S.fixHist };
    // One note per record: C/N0 comes from the S rows (recorded since v0.5), position/DOP/fix from the
    // P rows (since v0.8), so their depths differ — a shared note let the long C/N0 record hide a short
    // position one.
    const depth = (oldest) => {
      if (!S.connected || nowS - oldest >= win * 0.95) return '';
      return `${rec || this._reviewing ? 'RECORDED' : S.real ? 'LIVE' : 'SIMULATED'}: ${reach(nowS - oldest)} OF ${reach(win)}`.toUpperCase();
    };
    let oldPos = nowS, oldCn0 = nowS;
    for (const arr of [out.posHist, out.dopHist, out.fixHist]) if (arr.length && arr[0].t < oldPos) oldPos = arr[0].t;
    for (const h of out.cn0Hist.values()) if (h.length && h[0].t < oldCn0) oldCn0 = h[0].t;
    return { ...out, notePos: depth(oldPos), noteCn0: depth(oldCn0) };
  }

  /// The tracks of the sky plot for its span: from the orbits (a simulation), from the recording, or as this page saw them.
  /// `short`: how many seconds they reach back, when that is less than the span.
  skyHistory() {
    const S = this.session.S, span = this.state.skyTrailAge, now = Math.floor(this.viewNowMs() / 1000), source = (this.simTrails(span) || this.archTrails(span) || S).trails;
    let first = now;
    for (const way of source.values()) if (way.length) first = Math.min(first, way[0].t);
    return { source, short: S.connected && now - first < 0.95 * span ? now - first : null };
  }

  // ---- SKY's HORIZON: what the clock cannot receive where it stands, from a week of pccd's recordings ----
  horizonOf() {
    const S = this.session.S, h = this._horizon;
    if (!(this.state.bridgeInfo && this.state.bridgeInfo.history) || !(S.real || (this._reviewing && this._replay.kind === 'pccd'))) return { heights: null, note: 'The horizon needs recordings from pccd.' };
    if (!h || Date.now() - h.at > 6 * 3600e3) this.horizonNow();
    if (!h) return { heights: null, note: 'Horizon: reading the recordings.' };
    return { heights: h.heights, note: h.heights ? `Horizon: from the recordings of the last ${h.days > 1 ? h.days + ' days' : 'day'}.` : 'The horizon needs a day of recordings.' };
  }
  // A row every five minutes, one day after another: pccd has other work too.
  async horizonNow() {
    if (this._horizonBusy) return;
    this._horizonBusy = true;
    try {
      const to = Math.floor(Date.now() / 1000), all = []; let days = 0;
      for (let d = 7; d > 0; d--) {
        const rows = await this.realdev.fetchBridgeHistory({ series: 'sats', from: to - d * 86400, to: to - (d - 1) * 86400, points: 288 });
        if (rows.length) days++;
        for (const { az, el, cn0 } of recordedSats(rows)) all.push({ az, el, heard: cn0 != null });
      }
      this._horizon = { at: Date.now(), days, heights: horizon(all) };
    } catch (e) { this._horizon = { days: 0, heights: null, ...this._horizon, at: Date.now() - 6 * 3600e3 + 60e3 }; }      // again in a minute
    this._horizonBusy = false;
    this.drawChart('sky');
  }

  // ---------- stats ----------
  posStats() {
    const S = this.session && this.session.S;
    const win = this.state.posWindow, nowS = Math.floor(this.viewNowMs() / 1000);
    const pts = S ? (this._hist || this.histSeries()).posHist.filter((p) => nowS - p.t <= win) : [];
    if (!pts.length) return { pts, span: win, me: 0, mn: 0, cep: null, drms: null, sigE: null, sigN: null, n: 0 };
    // A live fix counts for its second, a recorded one for the seconds until the next: so each part of the window
    // counts as long as it lasted, whether or not the page was open.
    let all = 0, me = 0, mn = 0, ve = 0, vn = 0;
    const secs = (p) => p.step || 1, rads = [];
    for (const p of pts) { all += secs(p); me += secs(p) * p.e; mn += secs(p) * p.n; }
    me /= all; mn /= all;
    for (const p of pts) { const de = p.e - me, dn = p.n - mn; ve += secs(p) * de * de; vn += secs(p) * dn * dn; rads.push([Math.hypot(de, dn), secs(p)]); }
    ve /= all; vn /= all;
    rads.sort((a, b) => a[0] - b[0]);
    let half = all / 2; const cep = rads.find(([, s]) => (half -= s) <= 0)[0];
    if (pts.length < 10) return { pts, span: win, me, mn, cep: null, drms: null, sigE: null, sigN: null, n: pts.length };      // too few to say how far they spread
    return { pts, span: win, me, mn, sigE: Math.sqrt(ve), sigN: Math.sqrt(vn), cep, drms: 2 * Math.sqrt(ve + vn), n: pts.length };
  }

  // Where the clock stands with its pulses, and what those of the last quarter of an hour did. The values that come
  // with a pulse (temperature, drift) are as old as the last one.
  timingStats() {
    const P = this.session && this.session.S.pps, now = Math.floor(this.viewNowMs() / 1000);
    if (!P) return null;
    const recent = now - P.lastEdge <= 900;
    return {
      lock: lockState({ lastEdge: P.lastEdge, now }), age: now - P.lastEdge, pulses: pulses(P.list.filter((p) => now - p.t <= 900)),
      ppm: recent ? P.ppm : null, temp: recent ? P.temp : null, seq: P.seq, drop: P.dropped, fit: driftFit(P.samples),
    };
  }
  // TIMING starts with what pccd's recorder kept: the pulses of the last half hour, and a day of drift and temperature.
  // Asked once for each store of pulses: after a connect, and after REVIEW, whose time is a gap in the live ones.
  async fillPulses() {
    const P = this.session.S.pps, hi = this.state.bridgeInfo && this.state.bridgeInfo.history;
    if (this._filled === P || !this.session.S.real || !hi || this.realdev.transport() !== 'bridge' || this.computerOut()) return;
    this._filled = P;
    const to = Math.floor(Date.now() / 1000), get = (series, span, points) => this.realdev.fetchBridgeHistory({ series, from: to - span, to, points });
    try {
      const phase = await get('phase', 1800, 1800), timing = await get('timing', 86400, 1350);     // one drift value in 64 s, as the clock measures them
      if (this.session.S.pps !== P) return;
      this.PT.addRecorded(P, { phase, timing });
      this.onTickStats(); this.drawCharts();
    } catch (e) { setTimeout(() => { if (this._filled === P) this._filled = null; }, 60000); }
  }
  // pccd uses no pulse while this computer's time is more than half a second from the clock's: how far, or ''.
  computerOut() {
    const s = this.state.bridgeInfo && this.state.bridgeInfo.far_offset_s;
    return Number.isFinite(s) && s !== null ? lasted(Math.abs(s)).join(' ') : '';
  }

  sendCmd() {
    const el = this.els.cmd, line = el ? el.value.trim() : '';
    if (!line || !this.session) return;
    if (this.appMode() === 'standby') this.session.log('tx', 'NOT SENT. NO CLOCK.', true);
    else { this.command(line, true); this.showSettings(); el.value = ''; }
    this.setState({});
    requestAnimationFrame(() => this.scrollLog(true));
  }

  scrollLog(force) {
    const el = this.els.monLog;
    if (el && (force || (this.state.monAutoscroll && !this.state.monPaused))) el.scrollTop = el.scrollHeight;
  }

  // ---------- actions ----------
  go(sec) {
    const prevSec = this.state.section;
    (this._lastSub = this._lastSub || {})[this.roomOf(sec)] = sec; // remember the sub-tab per room
    this.setState({ section: sec }, () => { const tab = this.els.tabs && this.els.tabs.querySelector('[aria-current="page"]'); if (tab && tab.scrollIntoView) tab.scrollIntoView({ block: 'nearest', inline: 'nearest' }); this.sizeHdrBar(); this.hdrUnhide(); this.drawCharts(); });
    this.traverseClock(prevSec, sec);        // the page is drawn again after this (dc-lite.js), so the seat that the clock leaves is still in it
    kept.set('pccweb.section', sec);
    if (this.els.main) this.els.main.scrollTop = 0;
    if (sec !== 'datalink') this.endFlash();
    // Entering TIMING with a live clock: request the σ_y(τ) ladder now (dump-on-request) so the ADEV
    // chart fills at once instead of waiting up to a full poll interval. Not in REVIEW: the answer would be dropped.
    if (sec === 'timing' && !this._reviewing) {
      const S = this.session && this.session.S;
      if (S && S.real && S.connected && this.realdev) {
        this.realdev.send('adev_dump = on'); this.realdev.send('hdev_dump = on');
        this._adevAsked = (this._adevAsked || 0) + 1;
        if (this.session.log) { this.session.log('tx', 'adev_dump = on'); this.session.log('tx', 'hdev_dump = on'); }
        this._adevDumpTick = 0;
      }
    }
  }

  // ---- between FACE and the header. The room that opens is drawn at once and can be used. The clock of the stage flies
  // above it, from the seat that the clock leaves to the other one. Until it lands neither seat shows a clock.
  /// Another room opens. If the clock has its seat elsewhere now, it goes there.
  traverseClock(prev, sec) {
    if ((prev === 'display') === (sec === 'display')) return;
    if (this.state.phase !== 'app') { this.setState({ pocketHas: sec !== 'display' }); return; }
    this.endFaceFold();                     // its seat leaves the page
    const bay = prev === 'display' ? this.bayClock() : null, from = bay && this.inRoom(bay) ? bay : null;
    // Without motion nothing waits.
    if (!this.canAnimate()) { this.settleClock(); return; }
    return this.move(() => this.changeSeat(from));
  }
  /// The clock in a seat: its box in px of the window, and its pose. null: it is not laid out.
  clockAt(el, stacked) {
    const r = el && el.getBoundingClientRect();
    return r && r.width ? { pose: stacked ? 'stacked' : 'flat', x: r.left, y: r.top, w: r.width, h: r.height } : null;
  }
  bayClock() { return this.clockAt(this.els.dispBar, this.state.facePose === 'stacked'); }
  pocketClock() {
    const slot = this.els.dockSlot;
    return this.state.hdrAutoHide || !slot ? null : this.clockAt(slot.querySelector('[data-dockbar]'), this.state.hdrPose === 'closed');
  }
  /// Is all of this box in the part of the room that is seen? The room cuts what it has scrolled away. The flying clock is
  /// above the page, and nothing cuts it: a clock that was cut would be whole over the header at once.
  inRoom(box) {
    const room = this.els.main && this.els.main.getBoundingClientRect(), near = 0.5;
    return !room || (box.x >= room.left - near && box.y >= room.top - near && box.x + box.w <= room.right + near && box.y + box.h <= room.bottom + near);
  }
  /// The room scrolls under a clock that flies: a place that was measured has moved. The browser also reports the scroll
  /// that go() made before the flight, and that one changes nothing.
  onRoomScroll() { if (this.state.flying && this.els.main.scrollTop !== this._roomAt) this.settleClock(); }
  /// The clock goes to the seat of the open room. `from`: where it was on FACE, which has left the page. null: it was not
  /// all to be seen there, and does not fly.
  async changeSeat(from) {
    const toPocket = this.state.section !== 'display';
    if (this.state.phase !== 'app' || toPocket === this.state.pocketHas) return;
    await new Promise((drawn) => this.setState({}, drawn));      // the other seat is in the page now, and can be measured
    if (toPocket) { this.sizeHdrBar(); this.hdrUnhide(); } else { this.takeBayPose(); this.sizeDispBar(); }
    const bay = toPocket ? from : this.bayClock(), pocket = this.pocketClock();
    if (!this.canAnimate() || !bay || !pocket || !this.els.stageClock) this.landIn(toPocket);
    else if (bay.pose === pocket.pose) await this.flyBetween(bay, pocket, toPocket);
    else await this.foldHdrClock((toPocket ? pocket : bay).pose === 'stacked', toPocket
      ? { arrive: (box) => this.flyBetween(bay, box, true) }
      : { leave: async (box) => {                   // the room may have scrolled during the fold
        const at = this.bayClock();
        if (at && this.inRoom(at)) await this.flyBetween(at, box, false); else this.landIn(false);
      } });
  }
  /// One flight, in the pose of FACE. `pocket`: the clock's box in the pocket, or under it where the header's rig folds.
  /// The clock is laid at the size of FACE, the larger one, in both directions.
  async flyBetween(bay, pocket, toPocket) {
    this.standRig(bay.pose);
    this.layRig({ pose: bay.pose, k: bay.w / (bay.pose === 'flat' ? 2 : 1) / this.MM.W, x: bay.x, y: bay.y });
    this._roomAt = this.els.main ? this.els.main.scrollTop : 0;
    this.setState({ flying: true, lifted: true, pocketHas: false });
    this.repaintFace();                     // while the stage was down nobody painted its clock
    const there = mapBox(this.rig, this.rig, pocket), [start, end] = toPocket ? ['none', there] : [there, 'none'];
    await this.flight(this.els.stageClock, start, end, 520 / (this.props.foldTempo || 1), FOLD_EASE);
    if (this.state.flying) this.landIn(toPocket);
  }
  /// The clock is in the pocket, or on FACE, and nothing flies.
  landIn(pocket) {
    this.setState({ flying: false, lifted: false, pocketHas: pocket });
    this.endPlays();
    this.repaintFace();                     // the clock in its seat is painted before the page shows it
  }

  // The redesign collapses the ten sections into four rooms; each room routes to one or more
  // existing sections, surfaced as a sub-tab bar. Content is unchanged — this is IA only.
  get ROOMS() {
    return {
      display: ['display'],
      sky: ['satellites', 'signal', 'position', 'ground', 'archive', 'export'], // GLOBE+MAP merged (one tab, two projections); the daemon archive got its own tab
      timing: ['timing'],
      device: ['connect', 'devmodes', 'devbright', 'devconfig', 'devadvanced', 'devupdates'], // Monitor is a slide-up drawer, not a room/tab
      datalink: ['datalink'],   // program a vintage Timex Datalink watch by light (its own room)
    };
  }
  // The rooms as the rail shows them, from top to bottom.
  get RAIL() { return ['display', 'sky', 'timing', 'device', ...(this.DATALINK_SHOW ? ['datalink'] : [])]; }
  /// A control that is no longer seen (Connect, when the clock is there; the fold key of the header, when FACE opens) hands
  /// the focus to the first one that is left beside it, and else to the page: the keyboard and a screen reader go on from
  /// there. One that is only disabled and still seen keeps the focus: the control beside Send writes to the clock's drive.
  render() {
    const had = document.activeElement, around = [], main = this.els.main;
    for (let p = had && had.parentElement; p && !p.matches('.page, .app__frame, .app'); p = p.parentElement) around.push(p);
    super.render();
    if (!around.length) return;
    const unseen = !had.isConnected || around.some((p) => p.style.display === 'none') || (had.matches(':disabled') && getComputedStyle(had).visibility === 'hidden');
    if (!unseen) return;
    const give = (el) => { el.focus({ preventScroll: true }); this._handed = el; };      // onKey: a key that is held does not press it
    for (const p of around) for (const el of p.querySelectorAll('button:enabled, input:enabled, select:enabled, textarea:enabled, a[href]')) if (el.offsetParent) return give(el);
    if (main && main.focus) give(main);
  }
  // Escape closes what lies on top, and gives the focus back to the button that opened it.
  closeTop() {
    const back = (...keys) => { const b = keys.map((k) => this.els[k]).find((el) => el && el.offsetParent !== null); if (b) b.focus(); };
    if (this.state.hdrPop) { this.setState({ hdrPop: false }); back('statusBtn'); return true; }
    if (!this.state.drawerOpen) return false;
    const inside = this.els.drawer && this.els.drawer.contains(document.activeElement);
    this.setState({ drawerOpen: false });
    if (inside) back('monitorBtn', 'statusBtn');      // on a narrow page the button is in the status menu
    return true;
  }
  /// MONITOR stands at the end of the page, so it takes the focus when it opens.
  toggleMonitor() {
    if (this.state.drawerOpen) { this.setState({ hdrPop: false }); this.closeTop(); return; }
    this.setState({ drawerOpen: true, hdrPop: false }, () => { this.scrollLog(true); if (this.els.drawer) this.els.drawer.focus(); });
  }
  roomOf(sec) { for (const r in this.ROOMS) if (this.ROOMS[r].includes(sec)) return r; return 'display'; }
  goRoom(room) {
    const subs = this.ROOMS[room] || ['display'];
    const cur = this.state.section;
    this.go(subs.includes(cur) ? cur : ((this._lastSub && this._lastSub[room]) || subs[0]));
  }
  /// The front of the drawn clock, on every face: 'acrylic' or 'bare'. The choice is kept.
  setFaceFront(front) {
    front = front === 'bare' ? 'bare' : 'acrylic';
    if (front === this.state.faceFront) return;
    try { kept.set('pccweb.faceFront', front); } catch (e) {}
    document.documentElement.dataset.front = front;
    this.setState({ faceFront: front });
    this.allFaces((f) => f.setFront && f.setFront(front));
  }
  setTheme(t) {
    document.documentElement.dataset.theme = t;
    kept.set('pccweb.theme', t);
    this.setState({ theme: t }, () => {
      this.paintBar();
      this.allFaces((f) => f.setTokens(this.faceTokens()));
      this.drawCharts();
    });
  }
  /// The browser's own bar takes the page's colour.
  paintBar() { const bar = document.querySelector('meta[name="theme-color"]'); if (bar) bar.content = this.tok().bg; }
  dl(name, mime, str) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([str], { type: mime }));
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  }

  // The lines that come in each second, over the last ten.
  linesPerSecond() {
    const S = this.session && this.session.S, now = this.viewNowMs();
    if (!S || !(S.connected || this._reviewing)) return 0;
    const span = Math.min(10, Math.max(1, now / 1000 - S.t0));
    return Math.round(S.nmeaLog.filter((l) => l.dir === 'rx' && now - l.t < span * 1000).length / span);
  }
  connInfo() {
    const S = this.session && this.session.S, info = (st, state, sub) => ({ st, state, sub });
    if (!S) return info(false, 'STARTING', 'LOADING');
    if (this._reviewing) return info('warn', 'REVIEW', 'RECORDED DATA');
    if (!S.connected && this.state.linkLost) return this.state.linkLost === 'lost' ? info('warn', 'RECONNECTING', 'CLOCK LOST') : info('warn', 'WAITING', 'NO CLOCK ON USB');
    if (!S.connected) return info(false, 'STANDBY', 'NO CLOCK');
    if (S.rebooting) return info('warn', 'REBOOT', 'USB STARTS AGAIN');
    if (S.lastRxT && this.rackFresh().rkFresh === 'dead') return info('alert', 'NO SIGNAL', this.rackFresh().rkAge);
    // The state is what the receiver's sentences say. A simulated clock sends the same ones, and is named as one.
    const sub = (text) => (S.real ? text : 'SIMULATION · ' + text);
    if (S.fix.valid) return info(this.ofNow, 'LOCKED', sub(fixName(S.fix)));
    if (S.sats.length) return info('warn', 'NO FIX', sub('SEARCHING'));
    if (S.viewed === 0) return info('alert', 'NO FIX', sub('NO SATELLITES'));
    if (!S.real) return S.lastRxT ? info('warn', 'NO FIX', sub('SEARCHING')) : info('warn', 'STARTING', 'SIMULATION');
    if (S.deviceTimeMs) return info('alert', 'NO FIX', 'GPS TIME, NO PLACE');
    return S.realConnectedAt && Date.now() - S.realConnectedAt < 6000 ? info('warn', 'CONNECTING', 'WAITING FOR DATA') : info('alert', 'NO SIGNAL', 'NOTHING FROM THIS PORT');
  }
  // The satellites in the position and those in view, as the receiver counts them. A dash: it did not say.
  satCount(S = this.session.S) { return [num(S.fix.sats), num(S.viewed)]; }

  // The firmware's cyclable display modes (modes_enabled[]). key = UI id, mode = config/serial key.
  // Enabling one over serial jumps to it (set_mode_enabled -> requestMode).
  get MODE_DEFS() {
    return [
      { key: 'iso8601', mode: 'MODE_ISO8601_STD', label: 'ISO 8601', group: 'DATE ROW' },
      { key: 'ordinal', mode: 'MODE_ISO_ORDINAL', label: 'ISO ORDINAL', group: 'DATE ROW' },
      { key: 'isoweek', mode: 'MODE_ISO_WEEK', label: 'ISO WEEK', group: 'DATE ROW' },
      { key: 'unix', mode: 'MODE_UNIX', label: 'UNIX', group: 'DATE ROW' },
      { key: 'julian', mode: 'MODE_JULIAN_DATE', label: 'JULIAN DATE', group: 'DATE ROW' },
      { key: 'mjd', mode: 'MODE_MODIFIED_JD', label: 'MODIFIED JD', group: 'DATE ROW' },
      { key: 'weekday', mode: 'MODE_WEEKDAY', label: 'WEEKDAY', group: 'WEEKDAY' },
      { key: 'wdy_mm_dd', mode: 'MODE_WDY_MM_DD', label: 'WDY MM-DD', group: 'WEEKDAY' },
      { key: 'weekda_dd', mode: 'MODE_WEEKDA_DD', label: 'WEEKDAY DD', group: 'WEEKDAY' },
      { key: 'sidereal', mode: 'MODE_LST', label: 'SIDEREAL LST', group: 'TIME ROW' },
      { key: 'solar', mode: 'MODE_SOLAR', label: 'SOLAR TIME', group: 'TIME ROW' },
      { key: 'offset', mode: 'MODE_SHOW_OFFSET', label: 'UTC OFFSET', group: 'TIME ROW' },
      { key: 'tz', mode: 'MODE_SHOW_TZ_NAME', label: 'TZ NAME', group: 'TIME ROW' },
      // Second civil timezone as a live clock on the time row, like LST/SOLAR — target set by the zone2 config key.
      { key: 'zone2', mode: 'MODE_ZONE2', label: 'ZONE 2', group: 'TIME ROW' },
      { key: 'sun', mode: 'MODE_SUN', label: 'SUN RISE/SET', group: 'ASTRO' },
      { key: 'sun_azel', mode: 'MODE_SUN_AZEL', label: 'SUN AZ·EL', group: 'ASTRO' },
      { key: 'moon', mode: 'MODE_MOON', label: 'MOON PHASE', group: 'ASTRO' },
      { key: 'grid', mode: 'MODE_GRID', label: 'MAIDENHEAD', group: 'ASTRO' },
      { key: 'latlon', mode: 'MODE_LATLON', label: 'LAT·LON', group: 'ASTRO' },
      // Observing twilight ladder — civil/nautical/astronomical dusk + countdown to darkness.
      { key: 'dark', mode: 'MODE_DARK', label: 'TWILIGHT', group: 'ASTRO' },
      // Bright-star meridian-transit predictor — paged countdowns to culminating stars.
      { key: 'star', mode: 'MODE_STAR', label: 'STAR TRANSIT', group: 'ASTRO' },
      // Tempcomp diagnostic pages (die temp / HSE / LSE / samples+state) — real firmware read-out.
      { key: 'tempcomp', mode: 'MODE_TEMPCOMP', label: 'TEMP COMP', group: 'DIAGNOSTIC' },
      // Live Allan deviation of the free-running crystal — paged sigma_y(tau) octaves.
      { key: 'adev', mode: 'MODE_ADEV', label: 'ALLAN DEV', group: 'DIAGNOSTIC' },
    ];
  }
  modeDef(key) { return this.MODE_DEFS.find((d) => d.key === key); }
  enabledModeKeys() { return this.MODE_DEFS.map((d) => d.key).filter((k) => this.state.modesEnabled[k]); }
  // Does the CONNECTED device's firmware support this mode? Emulator (always the rollup) and an
  // unknown/unread device → assume yes; a device whose config.txt was read → only if it listed the key.
  // Known config-key aliases across firmware revisions — the SAME feature has been spelled two
  // ways: apparent-solar time is MODE_SOLAR in the current firmware parser but shipped as
  // MODE_SUNDIAL in older config.txt templates (the megabuild fwt.bin only matches "MODE_SOLAR",
  // yet a device's on-disk config.txt can still carry a stale "MODE_SUNDIAL" line). Treat them as
  // one capability so detection/reflection never false-alarms on the naming drift. Bidirectional.
  get MODE_ALIASES() { return { MODE_SOLAR: ['MODE_SUNDIAL'], MODE_SUNDIAL: ['MODE_SOLAR'] }; }
  // The modes of the connected clock's firmware, or null when they are not known. Its config.txt tells them only as one of
  // the firmware's own sample files (adoptClockVolume), and a clock that sends $PMTXTS has a firmware with all modes.
  get devCaps() { const P = this.session && this.session.S.pps; return P && P.seq != null ? null : this._devCaps; }
  // Is `modeConst` one of them, under any of its names? Caller guards this.devCaps != null.
  _devCapListed(modeConst) { return [modeConst, ...(this.MODE_ALIASES[modeConst] || [])].some((k) => this.devCaps.has(k)); }
  // The display modes only: a file does not need a line for a test or a text.
  deviceSupportsMode(modeConst) {
    return this.appMode() !== 'connected' || !this.devCaps || !this.MODE_DEFS.some((d) => d.mode === modeConst) || this._devCapListed(modeConst);
  }
  // Show one of the display modes: it goes on, and a text, a countdown, a test or BLANK ends.
  showMode(key, more = {}) { this.set2({ ...more, currentMode: key, mode: 'time', standby: false, diag: 'off' }); }
  toggleMode(key) {
    const def = this.modeDef(key), st = this.state; if (!def) return;
    const on = !st.modesEnabled[key], modesEnabled = { ...st.modesEnabled, [key]: on };
    if (on) { this.showMode(key, { modesEnabled }); return; }
    const left = this.MODE_DEFS.map((d) => d.key).filter((k) => modesEnabled[k]);
    if (!left.length) return;                          // the clock always shows something, so the last one stays on
    if (st.currentMode !== key) this.setState({ modesEnabled });
    else if (st.mode === 'time' && st.diag === 'off' && !st.standby) this.showMode(left[0], { modesEnabled });
    else this.setState({ modesEnabled, currentMode: left[0] });
    this.command(def.mode + ' = disabled');
  }
  // The next one or the one before, as the clock's own buttons do.
  cycleMode(dir) {
    const on = this.enabledModeKeys();
    if (on.length < 2) return;
    const i = Math.max(0, on.indexOf(this.state.currentMode));
    this.showMode(on[(i + (dir < 0 ? -1 : 1) + on.length) % on.length]);
  }
  // What an emulator's display shows: one of MODE_DEFS (key) or of SPECIAL (kind), and its name.
  shownBy(emu) {
    const now = emu.state().mode, key = this.fwModeKey(now), kind = key ? null : Object.keys(SPECIAL).find((k) => emu.modeId(SPECIAL[k].mode) === now);
    return { key, kind, label: key ? this.modeDef(key).label : kind ? SPECIAL[kind].label : 'DIAGNOSTIC' };
  }
  // The clock of this page gets pulses (in Standby it needs none).
  pulsing() {
    if (this.appMode() === 'standby' || !this.emu) return true;
    const pr = this.emu.precision();
    return pr.hadPps && pr.since <= 2;
  }
  // firmware displayMode int → MODE_DEFS key, built once from the emulator's own enum so the
  // face label always names the mode the firmware is actually showing (no hardcoded enum ints).
  fwModeKey(modeInt) {
    if (!this.emu || !this.emu.modeId) return null;
    if (!this._fwModeKey) {
      this._fwModeKey = new Map();
      for (const d of this.MODE_DEFS) {
        const id = this.emu.modeId(d.mode);
        if (id >= 0) this._fwModeKey.set(id, d.key);
      }
    }
    return this._fwModeKey.get(modeInt) || null;
  }
  // σ_y(τ) ladder for the TIMING chart. A connected clock's $PMADEV/$PMHDEV stream (S.stab, parsed
  // in realdev) is the primary source; otherwise the EMULATOR's own accumulator — the same firmware
  // adev code fed by the virtual GPS's PPS edges — is asked for its byte-faithful sentences and run
  // through the same parser. Standby (no PPS source at all) simply has no ladder: honest absence.
  // Why is the σ_y(τ) ladder empty? Drives the honest empty-state copy in drawAdev.
  //   no-answer — we've asked the clock (adev_dump) at least twice and NOTHING came back: its
  //               firmware either predates the ADEV serial dump or has the silent CDC-drop bug
  //               (fixed on rollup) — a reflash is the cure, so say that, not "computing…" forever
  //   waiting   — connected, request(s) sent, first reply not in yet
  //   sim       — the emulator is accumulating from the virtual PPS
  //   standby   — no PPS source at all
  /// Why there is no ladder yet, for the chart.
  adevHint() {
    if (this._reviewing) return '';
    if (this.appMode() === 'simulation') return 'sim';
    return (this._adevAsked || 0) >= 2 ? 'no-answer' : 'waiting';
  }

  // Ordinal → 'MODE_XXX' enum-name lookup for the SETTINGS.BIN override decoder. Built by resolving
  // settings-bin's name list through the emulator's modeId export (the emu IS the firmware), so the
  // mapping tracks the compiled enum and can never drift. Returns a lookup fn for winningOverrides.
  fwModeName() {
    if (!this.emu || !this.emu.modeId || !this.SB) return null;
    if (!this._fwModeName) {
      this._fwModeName = new Map();
      for (const n of this.SB.MODE_NAMES) {
        const id = this.emu.modeId(n);
        if (id >= 0) this._fwModeName.set(id, n);
      }
    }
    return (ord) => this._fwModeName.get(ord) || null;
  }
  // The two buttons on the edge of the date board. That board reads them (Buttons in date-board.js): its firmware says what
  // a tap, a hold and both together are, and the firmware of the time board steps through the modes or opens its menu.
  // They are fixed to the board. When the clock is folded it hangs upside down, and its firmware changes the two: the one
  // above goes on and the one below goes back, in both poses.
  folded() { return (this.state.phase === 'app' ? this.state.facePose : this.state.stagePose) === 'stacked'; }
  onFaceButtonDown(id, least) {
    if (this._reviewing) return;               // the face shows a recording, and the clock goes on behind it
    if (!this.emu) { this.cycleMode((id === 'd-btn-1') === this.folded() ? 1 : -1); return; }
    this.emu.turn(this.folded());
    this.emu.press(id === 'd-btn-1' ? 2 : 1, least);
  }
  onFaceButtonUp(id) { if (this.emu) this.emu.letGo(id === 'd-btn-1' ? 2 : 1); }
  // What the buttons have done. The emulator steps in the firmware's own order, over a text or a test of the clock's own
  // too, and the app and the clock follow it.
  followButtons() {
    const { emu } = this;
    if (emu.rebooted() && this.appMode() !== 'connected') {      // REBOOT on the menu. A clock on the wire goes on: its menu is not this one
      if (this.appMode() === 'simulation') this.session.reboot();
      this.runSettings(true);
    }
    if (!emu.stepped()) return;
    const { key, kind } = this.shownBy(emu);
    if (key) this.showMode(key);
    else if (kind) {
      this.setState({ standby: kind === 'blank', ...(kind === 'text' || kind === 'countdown' ? { mode: kind, diag: 'off' } : kind === 'blank' ? {} : { diag: kind }) });
      this.command(SPECIAL[kind].mode + ' = enabled');
    }
  }

  // The three buttons under the clock: 1 is the upper one of the two on its board, 2 the lower one, and 1 + 2 is both, which
  // a pointer cannot hold on the clock itself. One counts at a time (state.btnHeld), and only its own release ends it.
  _pressed = [];
  extBtnDown(which, e, least) {
    if (this._reviewing || this.state.btnHeld != null) return;
    if (e) { try { e.currentTarget.setPointerCapture(e.pointerId); } catch (x) {} }
    this.setState({ btnHeld: which });
    const two = this.folded() ? ['d-btn-1', 'd-btn-2'] : ['d-btn-2', 'd-btn-1'];
    this._pressed = which === 'both' ? two : [two[which - 1]];
    for (const id of this._pressed) this.onFaceButtonDown(id, least);
  }
  extBtnUp(which) {
    if (this.state.btnHeld !== which) return;
    this.setState({ btnHeld: null });
    for (const id of this._pressed.splice(0)) this.onFaceButtonUp(id);
  }
  // With a pointer, with Enter and Space for as long as the key is down, and with the click of a screen reader, which
  // no press comes before: it holds 1 + 2 until the menu is there.
  faceButtons() {
    return [[1, '1', 'Button 1'], [2, '2', 'Button 2'], ['both', '1 + 2', 'Buttons 1 and 2']].map(([b, k, says]) => ({
      k, says, held: this.state.btnHeld === b, off: !!this._reviewing,
      down: (e) => { if (!e.button) this.extBtnDown(b, e); },
      up: () => this.extBtnUp(b),
      keys: (e) => {
        if (e.key !== 'Enter' && e.key !== ' ') return;
        e.preventDefault();
        if (e.type === 'keyup') this.extBtnUp(b); else if (!e.repeat) this.extBtnDown(b);
      },
      click: (e) => { if (e.detail === 0) { this.extBtnDown(b, null, b === 'both' ? MENU_AFTER + 60 : undefined); this.extBtnUp(b); } },
    }));
  }

  // Draws the clock now, also where the page draws no frames (a tab in the background).
  repaintFace() { try { this.driveEmu(); } catch (e) {} }

  // ---- the parts on the boards: screws, buttons, light sensor ------------------------------------------------
  // Their places are those of mitxela's drawings (clock-parts.js, in mm). The tool PARTS ON THE BOARDS can move them.
  defaultHwConfig() { return partList('acrylic'); }   // every part: a face leaves out the screws of a front that it does not have
  loadHwConfig() {
    const VER = 8;   // a saved list from before this number is dropped once. 7: places from the drawings, y in mm. 8: the screws of the acrylic front
    let saved = null;
    try { const s = kept.get('pccweb.hwConfig'); const p = s && JSON.parse(s); if (Array.isArray(p) && p.length) saved = p; } catch (e) {}
    let ver = 0; try { ver = +(kept.get('pccweb.hwConfigVer') || 0); } catch (e) {}
    if (!saved || ver < VER) {
      // Nothing saved, or a list from before the present places: take the present ones and note the number,
      // so that what a person moves from here on is kept.
      const def = this.defaultHwConfig();
      try { kept.set('pccweb.hwConfig', JSON.stringify(def)); kept.set('pccweb.hwConfigVer', String(VER)); } catch (e) {}
      return def;
    }
    // A list of the present number: keep what the person moved, and add any part it does not have yet.
    const have = new Set(saved.map((f) => f.id));
    for (const d of this.defaultHwConfig()) if (!have.has(d.id)) saved.push(d);
    return saved;
  }
  HW_FACES = ['dispDate', 'dispTime', 'entryDate', 'entryTime', 'hdrDate', 'hdrTime'];
  applyHwToFaces() { for (const k of this.HW_FACES) { const f = this.faces[k]; if (f && f.setHwSpec) f.setHwSpec(this.hwConfig); } }
  onHwMove(id, mm) {
    const it = this.hwConfig.find((f) => f.id === id); if (!it) return;
    it.x = mm.x; it.y = mm.y;
    if (mm.final) { kept.set('pccweb.hwConfig', JSON.stringify(this.hwConfig)); this.applyHwToFaces(); this.syncHwJson(); this.setState({}); }
  }
  // Mirror the current config into the JSON editor — but never while the user is typing in it.
  syncHwJson() { const el = this.els && this.els.hwJson; if (el && document.activeElement !== el) el.value = JSON.stringify(this.hwConfig, null, 2); }
  // Live-parse the JSON editor; on a valid furniture array, apply straight to the faces.
  onHwJsonInput() {
    const el = this.els && this.els.hwJson; if (!el) return;
    let parsed = null;
    try {
      const p = JSON.parse(el.value);
      if (!Array.isArray(p) || !p.length) throw 0;
      for (const it of p) {
        if (!it || typeof it.id !== 'string' || typeof it.x !== 'number' || typeof it.y !== 'number' ||
            (it.row !== 'date' && it.row !== 'time') || typeof it.kind !== 'string') throw 0;
      }
      parsed = p;
    } catch (e) { parsed = null; }
    if (parsed) {
      this.hwConfig = parsed;
      kept.set('pccweb.hwConfig', JSON.stringify(parsed));
      this.applyHwToFaces();
      if (this._hwJsonErr) { this._hwJsonErr = false; this.setState({}); }
      else this.setState({});   // refresh the mm readout live
    } else if (!this._hwJsonErr) {
      this._hwJsonErr = true; this.setState({});
    }
  }
  toggleHwCalibrate() {
    const on = !this.state.hwCalibrate;
    this.setState({ hwCalibrate: on });
    for (const k of this.HW_FACES) { const f = this.faces[k]; if (f && f.setHwCalibrate) f.setHwCalibrate(on); }
  }
  resetHwConfig() {
    this.hwConfig = this.defaultHwConfig();
    kept.remove('pccweb.hwConfig');
    this._hwJsonErr = false;
    this.applyHwToFaces(); this.syncHwJson(); this.setState({});
  }
  fmtDur(sec) {
    sec = Math.max(0, Math.floor(sec));
    const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
    return h ? h + 'h ' + String(m).padStart(2, '0') + 'm' : m + 'm ' + String(s).padStart(2, '0') + 's';
  }
  ll(v, latMode) { return Math.abs(v).toFixed(5) + '° ' + (latMode ? (v >= 0 ? 'N' : 'S') : (v >= 0 ? 'E' : 'W')); }
  hhmm(d) { return String(d.getUTCHours()).padStart(2, '0') + ':' + String(d.getUTCMinutes()).padStart(2, '0'); }

  // ---------- renderVals ----------
  renderVals() {
    const v = Object.assign({},
      this.rvShell(), this.rvDisplay(), this.rvConnect(), this.rvModes(), this.rvBright(), this.rvConfig(), this.rvAdvanced(), this.rvSats(),
      this.rvSignal(), this.rvPosition(), this.rvTiming(), this.rvGlobe(),
      this.rvMonitor(), this.rvExport(), this.rvFirmware(), this.rvArchive(), this.rvSignalPath(), this.rvDatalink());
    v.rack = this.rackOf(this.roomOf(this.state.section), v);
    v.rackOn = v.rack.length > 0;
    return v;
  }

  // ---- the readouts on top of a room ----
  // Six for each room, the same on all its tabs: [name, value, unit, line under it, state, why there is no value].
  // White: the clock says so. Amber: the simulation. Grey: old, or from this computer. What nobody knows is a dash,
  // with the reason under it.
  rackOf(room, v) {
    const S = this.session && this.session.S, st = this.state, rv = this._reviewing, conn = !!(S && (S.connected || rv)), real = conn && (S.real || rv), own = this.ofNow;
    const why = (reason) => (conn ? reason : 'NO CLOCK');
    const sky = () => {
      const F = S && S.fix, valid = conn && F.valid, age = valid && S.fixAgeT ? (this.viewNowMs() - S.fixAgeT) / 1000 : null, d = valid ? F.hdop : null, now = valid ? own : 'absent', none = why(valid ? 'NOT GIVEN' : 'NO FIX');
      return [
        ['Satellites', v.fSatsUV, '', conn && S.sats.length ? inViewBySystem(S.sats, ' ') : 'USED / IN VIEW', conn ? own : 'absent', none],
        ['HDOP', v.fHdop, '', d == null ? '' : d < 1 ? 'IDEAL GEOMETRY' : d < 2 ? 'GOOD GEOMETRY' : d < 5 ? 'MODERATE' : 'POOR GEOMETRY', now, none],
        this.gridCell(),
        ['Fix age', v.cAge, '', 'ONE EACH SECOND', age == null ? 'absent' : age < 5 ? own : age < 30 ? 'stale' : 'alert', none],
        ['Sky coverage', v.sCover, '', S && S.passes ? 'HIGHEST ' + num(S.peakEl, 0, '°') : 'OF THE SKY SEEN', conn && S.bins.size ? own : 'absent', why('NOTHING SEEN YET')],
        ['Recorded', v.sPasses, 'passes', this.withAge(v.sObs + ' READINGS'), conn && S.passes ? own : 'absent', why('NO PASS YET')],
      ];
    };
    const timing = () => {
      const lock = v.tLock, now = lock === 'locked' ? own : lock === 'none' ? 'absent' : 'stale', none = why(lock === 'none' ? 'NO PULSE YET' : 'TOO FEW PULSES');
      return [
        ['Phase jitter', v.tJitter, v.tJitterU, '1σ AT THE PULSE', now, none],
        ['Peak to peak', v.tP2p, v.tP2pU, 'WORST EXCURSION', now, none],
        ['Osc drift', v.tDrift, 'ppm', '32 kHz CRYSTAL', now, why('NOT MEASURED YET')],
        ['Holdover', v.tHold, v.tHoldU, v.tHoldSub, now, none],
        ['Die temp', v.tTemp, '°C', 'SENSOR IN THE CHIP', now, why('NOT REPORTED')],
        ['PPS edges', v.tSeq, '', this.withAge('DROPPED ' + v.tDrop), now, none],
      ];
    };
    const device = () => {
      const via = real && !rv && this.realdev && this.realdev.transport ? this.realdev.transport() : null, bi = st.bridgeInfo, rec = this.recorderState(), days = rec.kind === 'pccd' && bi.history;
      const keys = real && st.cfgName ? this.cfgKeyCount(this.cfgEd.text) : 0, age = this.rackFresh();
      return [
        ['Link', rv ? 'RECORDING' : via === 'bridge' ? 'BRIDGE' : via ? 'SERIAL' : 'EMULATOR', '', rv ? 'FROM ' + (this._review.source === 'pccd' ? 'pccd' : 'THIS BROWSER') : via === 'bridge' ? 'pccd ' + String((bi && bi.version) || '').split('+')[0] : via ? 'WEB SERIAL' : 'IN THIS BROWSER', conn ? own : 'absent', 'NOT CONNECTED'],
        ['Stream', String(this.linesPerSecond()), 'lines/s', age.rkAge || 'VIRTUAL GPS', !conn ? 'absent' : age.rkFresh === 'live' ? own : age.rkFresh === 'stale' ? 'stale' : 'alert', 'NO CLOCK'],
        ['Fix', conn && S.fix.valid ? fixKind(S.fix) : '—', '', (num(S && S.fix.sats) + ' OF ' + num(S && S.viewed)).replace(/^— OF —$/, 'SATS NOT GIVEN') + (S && S.viewed != null ? ' SATS' : ''), conn ? own : 'absent', why('NO FIX')],
        ['Session', v.cSession, '', real ? 'MK IV' : 'SIMULATED', conn ? own : 'absent', why('NOT RECORDED')],
        ['Recorder', rec.on ? 'ON' : 'OFF', '', days ? 'pccd · ' + (days.stream || days).retain + ' DAYS' : 'BROWSER · 24 H', rec.on ? 'live' : 'stale'],
        ['Config', keys ? String(keys) : '—', 'keys', { bridge: 'READ VIA pccd', remembered: 'REMEMBERED DRIVE' }[this._cfgVia] || 'READ FROM DRIVE', 'live', why('NOT READ')],
      ];
    };
    const cells = { display: () => this.faceRack(), sky, timing, device }[room];
    return cells ? this.rackCells(cells()) : [];
  }
  /// The cells of a rack: name, value, unit, the line under it, its state, and what stands there when there is no value.
  rackCells(list) {
    return list.map(([k, val, u, s, state, reason]) => {
      const none = state === 'absent' || /^[—\s/]*$/.test(val);
      return none ? { k, v: '—', u: '', s: reason || s, state: 'absent', size: false } : { k, v: val, u, s, state, size: this.fit(val) };
    });
  }
  // How large a readout is written: a number large, a word smaller, so that it fits its cell in every window.
  fit(v) { const n = [...String(v)].length; return /[A-Za-z]{2}/.test(v) ? (n > 11 ? 'long' : 'word') : n > 8 ? 'word' : false; }
  // The place on FACE and on SKY.
  gridCell() {
    const p = this.placeShown(), real = this._reviewing || this.appMode() === 'connected';
    return ['Grid', p.lat == null ? '—' : ASTRO.maidenhead(p.lat, p.lon), '', p.name, p.name === 'LAST FIX' ? 'stale' : real ? 'live' : this.appMode() === 'simulation' ? 'sim' : 'stale'];
  }

  rvShell() {
    const st = this.state, ci = this.connInfo();
    const S = this.session && this.session.S;
    const out = {
      // REVIEW banner — shown across ALL rooms while the scrub is driving the app, so it's never
      // mistaken for live data. Carries the playhead time + a one-click exit back to live.
      reviewBannerOn: !!this._reviewing,
      reviewBannerTime: this._reviewing && this._review ? new Date(this._review.playT * 1000).toISOString().slice(0, 19).replace('T', ' ') + ' UTC' : '',
      reviewBannerSrc: this._reviewing && this._review ? (this._review.source === 'pccd' ? 'the recordings of pccd' : 'the log of this browser') : '',
      // REC lamp: who keeps the clock's record right now. Opens the RECORDER panel.
      ...(() => { const r = this.recorderState(); return { recLamp: r.lamp, recLampState: r.on && 'rec', onRecLamp: () => this.openRecorder() }; })(),
      onExitReview: () => this.exitReview(),
      // The stage: the clock alone, above the page. While it is up the page behind it cannot be reached.
      stageUp: st.phase !== 'app', stageState: this.stageShows, stageIdle: st.phase === 'app',
      bayAway: this.bayAway,
      stageTone: this.drop.tone, stageSun: this.drop.says, stageLine: ci.state + ', ' + ci.sub,
      // A picture that is not of a clock now says so, also when the bar is gone.
      stageBadge: this._reviewing ? 'REVIEW' : this.appMode() === 'simulation' ? 'SIMULATION' : '',
      // One clock, one home: it lives in the Display panel while you're on Display, and in the
      // pocket of the header on every other section. On Display the pocket shows its outline. There is no "close" — closing
      // IS the fold: the date half swings shut over the hinge and the clamshell stays docked as a
      // half-width, single-row clock, still ticking (the real Mk IV keeps showing time when folded;
      // the firmware has no fold sensor). hdrAutoHide remains the last resort for headers too
      // narrow even for the closed pose.
      hdrDocked: st.docked && (st.section !== 'display' || st.pocketHas),      // on a phone the clock takes the place of the name
      hdrBarOn: st.docked && !st.hdrAutoHide,                          // the pocket is in the page
      hdrEmpty: this.hdrEmpty,                                         // the clock is not in it
      hdrLift: !!this._hdrFolding,                                     // it is off the floor of the pocket: it folds
      hdrFoldTitle: st.hdrPose === 'closed' ? 'Unfold the clock' : 'Fold the clock shut',
      // The glyph (a hinged pair of leaves) is static SVG markup: dc-lite bindings must stay on
      // HTML-namespace attributes — an SVG-attribute binding kills the template compile downstream.
      hdrDockTitle: st.hdrPose === 'closed' ? 'Closed clock — click to unfold' : '',
      // (dock layout style is STATIC markup: a bound style attr would rewrite on every render and
      // clobber sizeHdrBar's inline width/transform writes — cursor is set by sizeHdrBar instead)
      onHdrFold: () => this.foldPocket(st.hdrPose !== 'closed'),
      onHdrDockClick: () => { if (this.state.hdrPose === 'closed') this.foldPocket(false); },
      stageRests: st.barRest, stageLift: st.lifted, barFit: st.barFit,
      drops: DROPS.map((k) => ({ k, name: k[0].toUpperCase() + k.slice(1), on: k === st.stageDrop, pick: (e) => { this.setStageDrop(k); if (k === 'own') this.openOwn(e); } })),
      onStageOwn: (e) => this.setStageOwn(e.target.value), onStageOwnEnd: () => this.endOwn(),
      // A key that the pointer pressed gives the focus back.
      onStageBar: (e) => { if (e.detail && st.phase === 'stage' && e.target.closest('button')) this.focusStage(); },
      fullOn: !!document.fullscreenEnabled, fullIs: st.full, onFull: () => this.toggleFull(),
      onStageOpen: () => this.openStage(),
      connSt: ci.st, connState: ci.state, connSub: ci.sub,
      // The status in the header opens a menu with the details of the connection and the way to connect.
      onHdrStatus: () => this.setState({ hdrPop: !this.state.hdrPop }),
      hdrPopOn: !!st.hdrPop,
      onHdrConnect: () => { this.setState({ hdrPop: false }); if (S && S.real) this.goRoom('device'); else this.connectRealDevice(); },
      hdrConnectLabel: (S && S.real) ? 'Open DEVICE' : 'Connect Mk IV',
      portLabel: this.portName(S).split('/').pop(),        // the path of the port is in DEVICE
      fixTypeLabel: S ? (S.fix.valid ? fixKind(S.fix) : 'NONE') : '—',
      themeDark: st.theme === 'dark', themeLight: st.theme === 'light',
      onThemeDark: () => this.setTheme('dark'), onThemeLight: () => this.setTheme('light'),
      appStaleOn: st.appStale, onAppReload: () => { try { location.reload(); } catch (e) {} },
      // The hosted page's hand-off band (localHandoff). A title, one line, three answers.
      localBandOn: !!st.localBand,
      localBandTitle: st.localBand === 'detected' ? 'Local app ready' : st.localBand === 'blocked' ? 'Local bridge blocked' : 'No way to the clock',
      localBandMsg: st.localBand === 'detected' ? 'pccd runs on this computer. Its app has the recordings and the clock\'s drive too.'
        : st.localBand === 'blocked' ? 'This browser keeps a web page from pccd. If pccd runs on this computer, use the local app.'
        : 'This browser has no Web Serial, and pccd does not answer. DEVICE, CONNECTION shows how to install it.',
      // config.txt nag: a real clock is connected and its config.txt is not read, so the face runs on app
      // defaults. Waits 5 s after connect so a pccd 0.8 auto-read lands first. Offers the fix that applies.
      ...(() => {
        const bi = st.bridgeInfo, S2 = S;
        const viaBr = !!(S2 && S2.real && this.realdev && this.realdev.transport && this.realdev.transport() === 'bridge');
        const old = viaBr && !!bi && !('drive' in bi);                  // pccd < 0.8: no /drive
        const unmounted = viaBr && !!bi && ('drive' in bi) && !bi.drive;
        return {
          cfgNagOn: !!(S2 && S2.connected && S2.real && !st.cfgName && !this._cfgNagOff && !this._cfgReading && Date.now() / 1000 - S2.t0 > 5),
          cfgNagMsg: 'The face uses the settings of the app.' + (old ? ' pccd ' + String(bi.version || '').split('+')[0] + ' cannot read the drive. Update it.'
            : unmounted ? ' The clock\'s drive is not mounted.' : ''),
          cfgNagUpd: old && !!(bi.updatable && this._pccdNewerTag && !this._pccdUpdating),
          cfgNagRead: typeof window !== 'undefined' && !!window.showDirectoryPicker,
          onCfgNagOff: () => { this._cfgNagOff = true; this.setState({}); },
        };
      })(),
      localUrl: LOCAL_APP_URL,
      onOpenLocal: (e) => { if (e && e.preventDefault) e.preventDefault(); this.openLocalApp(); },
      onLocalAlways: () => { this.setLocalPref('always'); this.openLocalApp(); },
      onLocalNotNow: () => { this._localDismissed = true; try { sessionStorage.setItem('pcc.localDismissed', '1'); } catch (e) {} this.setState({ localBand: null }); },
    };
    // The rail: which room is open, and what its lamp says.
    const curRoom = this.roomOf(st.section), mode = this.appMode(), lock = this._timing ? this._timing.lock : 'none', own = { connected: 'live', simulation: 'sim' }[mode] || false;
    const lamps = {
      display: [own, { connected: 'Shows your clock', simulation: 'Shows the simulation', standby: 'Shows the time of this computer' }[mode]],
      sky: [ci.st, ci.state + ', ' + ci.sub],
      timing: own && lock === 'locked' ? [own, 'Pulses come'] : own && lock === 'holdover' ? ['warn', 'No pulse for ' + lasted(this._timing.age).join(' ')] : [false, own ? 'No pulse yet' : 'No clock'],
      device: mode === 'connected' ? ['live', 'Connected'] : [false, 'Not connected'],
      datalink: [false, ''],                // programs a watch: it has no state of its own
    };
    for (const [room, [lamp, says]] of Object.entries(lamps)) Object.assign(out, {
      ['goRoom_' + room]: () => this.goRoom(room), ['roomIs_' + room]: curRoom === room && 'page', ...(says && { ['roomSt_' + room]: lamp, ['roomSays_' + room]: says }),
    });
    // The tabs of the open room.
    out.roomName = { display: 'FACE', sky: 'SKY', timing: 'TIMING', device: 'DEVICE', datalink: 'DATALINK' }[curRoom];
    const tabs = this.ROOMS[curRoom], names = { satellites: 'Satellites', signal: 'Signal', position: 'Position', ground: 'Ground track', archive: 'Archive', export: 'Export',
      connect: 'Connection', devmodes: 'Display modes', devbright: 'Brightness', devconfig: 'Config file', devadvanced: 'Advanced', devupdates: 'Updates' };
    out.tabsOn = tabs.length > 1;
    out.tabs = out.tabsOn ? tabs.map((sec) => ({ k: names[sec], open: st.section === sec && 'page', go: () => this.go(sec) })) : [];
    out.pageName = out.roomName + (out.tabsOn ? ', ' + names[st.section] : '');
    // MONITOR stands under the rooms, whichever is open.
    out.onToggleDrawer = () => this.toggleMonitor();
    out.drawerOpen = !!st.drawerOpen; out.drawerShut = !st.drawerOpen;
    out.dlShow = this.DATALINK_SHOW;        // hidden while the feature is young
    if (!this.DATALINK_SHOW) out.sec_datalink = false;
    for (const sec of this.SECTIONS) out['sec_' + sec] = st.section === sec;
    return out;
  }

  // The panels below the face. They stay open or closed for the next visit.
  // Put the cursor into the field of what is missing.
  askFor(field) { const el = this.els[field]; if (el && el.focus) el.focus(); }

  // What the clock shows, in words, for who cannot see the picture.
  faceSays() {
    if (this.state.standby) return 'The clock is blank.';
    const f = this._frame; if (!f) return 'The clock.';
    const two = (i) => f.time.big.slice(i, i + 2).map((c) => (c === 'DASH' ? '-' : c === 'BLANK' ? '' : c)).join('');
    return `The clock shows ${[f.dateRow.trim(), [two(0), two(2), two(4)].filter(Boolean).join(':')].filter(Boolean).join(', ')}.`;
  }

  // ---- FACE's readouts ----
  faceRack() {
    const mode = this.appMode(), S = this.session && this.session.S, rv = this._reviewing, real = rv || mode === 'connected', sim = !rv && mode === 'simulation';
    const own = real ? 'live' : sim ? 'sim' : 'stale', none = (why) => ['—', '', why, 'absent'], pct = (v) => Math.round(v * 100);
    const emu = rv ? (this._rvEmuShown ? this._rvEmu : null) : mode === 'standby' ? null : this.emu;     // what draws the face
    const known = (key) => (mode === 'connected' ? this.cfgEd.known(key) : undefined);

    const significant = () => {
      const pr = emu && emu.precision();
      if (!pr) return none(rv ? 'WALL TIME ONLY' : 'NO CLOCK');
      const [v, unit] = { P3: ['1', 'ms'], P2: ['10', 'ms'], P1: ['0.1', 's'], P0: ['1', 's'] }[pr.level];
      if (sim) return [v, unit, !pr.hadPps ? 'NO PULSE YET' : Number.isFinite(pr.uUs) ? '±' + (pr.uUs < 1 ? '<1' : pr.uUs) + ' µs' : 'HOLDOVER', own];
      const { lock, age } = this._timing || { lock: 'none' };
      if (lock === 'locked') return [v, unit, 'PULSE LOCK', own];
      if (lock === 'holdover') return [v, unit, 'NO PULSE · ' + lasted(age).join(' '), 'stale'];
      return S.fix.valid ? [v, unit, 'GPS FIX', own] : pr.hadPps ? [v, unit, 'NO FIX', 'stale'] : none('NO FIX');
    };
    const dateRow = () => {
      const now = this.state.standby && !rv ? { kind: 'blank', label: SPECIAL.blank.label } : emu ? this.shownBy(emu) : { label: 'ISO 8601' };
      if (rv || !emu) return [now.label, '', rv ? 'RECORDED TIME' : 'SYSTEM TIME', 'stale'];
      if (sim) return [now.label, '', 'EMULATOR', own];
      if (this._modeSent) return [now.label, '', ['vbat', 'ttff', 'tempcomp', 'adev'].includes(now.key || now.kind) ? 'SEE THE CLOCK' : 'AS SENT', own];
      return this.cfgEd.runs ? [now.label, '', 'AT POWER-ON', 'stale'] : none('SETTINGS NOT READ');
    };
    const brightness = () => {
      const b = this.brightLive();
      if (b) return [pct(b.dac / 4095), '%', b.src === 'A' ? 'AUTO · LIGHT ' + b.adc : b.src === 'S' ? 'DISPLAY OFF' : 'FIXED', own];
      if (rv) return none('NOT RECORDED');
      if (real) {
        const set = known('brightness'), v = brightnessOf(set);
        return v != null ? [pct(v), '%', 'FIXED', own] : none(set === undefined ? 'NOT REPORTED' : 'AUTO · NOT SENT');
      }
      if (!sim || !emu) return [pct(this.state.brightness), '%', 'THIS SCREEN', own];
      const at = this.dacLive();
      return at ? [pct(at.dac / 4095), '%', 'AUTO · LIGHT ' + at.adc, own] : [pct(emu.brightnessOverride()), '%', 'FIXED', own];
    };
    const zone = () => {
      const set = known('zone_override');
      if (real && !rv && set === undefined) return none('SETTINGS NOT READ');
      const z = this.zoneNow(this.viewNowMs()), utc = /^(etc\/)?utc$/i.test(z.name), min = Math.abs(z.offset) / 60, two = (n) => String(n).padStart(2, '0');
      const v = 'UTC' + (utc ? '' : (z.offset < 0 ? '−' : '+') + two(Math.floor(min / 60)) + (min % 60 ? ':' + two(min % 60) : ''));
      const city = z.name.split('/').pop().replace(/_/g, ' ').toUpperCase();
      // Without a zone in its settings the clock finds it from its position, and does not report it.
      if (real && !rv && set !== z.name) return [v, '', city + ' · ASSUMED', 'stale'];
      return [v, '', utc ? 'UNIVERSAL TIME' : city + (z.summer ? ' · DST' : ''), rv ? 'stale' : own];
    };
    const source = () => (rv ? ['RECORDING', '', this._review && this._review.source === 'pccd' ? 'BY pccd' : 'BROWSER LOG', own]
      : real ? ['DEVICE', '', this.withAge(this.realdev && this.realdev.transport && this.realdev.transport() === 'bridge' ? 'PCC BRIDGE' : 'WEB SERIAL'), own]
      : sim ? ['SIM', '', 'VIRTUAL GPS', own] : ['SYSTEM', '', 'THIS COMPUTER', own]);
    return [['Significant to', ...significant()], ['Date row', ...dateRow()], ['Brightness', ...brightness()], ['Zone', ...zone()], this.gridCell(), ['Source', ...source()]];
  }

  // How old the readouts are, by the last line that came in. A clock that stops sending would else look as current as
  // before. Standby has no stream, so nothing there can be old.
  rackFresh() {
    const mode = this.appMode();
    if (mode === 'standby' && !this._reviewing) return { rkFresh: 'na', rkAge: '' };
    const S = this.session && this.session.S;
    const t = S && S.lastRxT;
    if (!t) return { rkFresh: 'dead', rkAge: 'NO DATA RECEIVED' };
    const a = (this.viewNowMs() - t) / 1000;
    return {
      rkFresh: a < 3 ? 'live' : a < 15 ? 'stale' : 'dead',
      rkAge: a < 2 ? (this._reviewing ? 'RECORDED' : mode === 'simulation' ? '' : 'LIVE')
        : a < 60 ? Math.round(a) + ' S AGO'
        : a < 3600 ? Math.round(a / 60) + ' MIN AGO'
        : 'LINK LOST',
    };
  }
  // How a readout of SKY and TIMING is marked while its value is of now: a simulation's are amber, as on FACE.
  get ofNow() { return this.appMode() === 'simulation' && !this._reviewing ? 'sim' : 'live'; }
  // The line under a readout, or how old it is once it is old.
  withAge(sub) { const { rkAge, rkFresh } = this.rackFresh(); return rkAge && rkFresh !== 'live' ? rkAge : sub; }

  rvDisplay() {
    const st = this.state, mode = this.appMode(), rv = !!this._reviewing, real = mode === 'connected', off = rv || mode === 'standby';
    const place = this.placeShown(), own = !real && !rv, bad = st.placeBad || {}, zone = st.tzOverride;
    const one = this.enabledModeKeys().length < 2 && st.mode === 'time' && st.diag === 'off' && !st.standby;       // a tap changes nothing
    const pick = (list, now, set, off = false) => list.map(([k, name]) => ({ k, name, on: k === now, off, pick: () => set(k) }));
    const later = (change) => { const d = new Date(Date.now()); change(d); return d.getTime(); };
    // So many months on, on the same day of the month, or on the last day of a month that has no such day. (setMonth
    // alone goes over the end: a month after 31 January it gave 3 March.)
    const months = (d, n) => { const day = d.getDate(); d.setDate(1); d.setMonth(d.getMonth() + n); d.setDate(Math.min(day, new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate())); };
    const enter = (act, off) => (e) => { if (e.key === 'Enter') { e.preventDefault(); if (!off) act(); } };       // in a field: what the button beside it does
    const setCd = () => {
      const v = this.els.cdInput && this.els.cdInput.value, t = v ? new Date(v).getTime() : NaN;
      if (isNaN(t)) this.askFor('cdInput'); else this.set2({ countdownTo: t, mode: 'countdown', standby: false, diag: 'off' });
    };
    return {
      rkFresh: this.rackFresh().rkFresh,
      // ---- the clock
      faceNow: !rv, faceSays: this.faceSays(), faceBtns: this.faceButtons(),
      btnNote: rv ? 'The buttons are off in REVIEW.' : off ? 'Hold 1 + 2 for the menu, and to choose in it. Tap 1 or 2 to move.'
        : (one ? 'Only one mode is on: DEVICE has more, under DISPLAY MODES. ' : `Tap 1 or 2 for another mode${real ? ', on the clock too' : ''}. `)
          + (real ? 'The menu (hold 1 + 2) changes nothing on the clock.' : 'Hold 1 + 2 for the menu, and to choose in it.'),
      poses: pick([['flat', 'Flat'], ['stacked', 'Stacked']], st.facePose === 'stacked' ? 'stacked' : 'flat', (k) => this.setFacePose(k)),
      onClockOnly: () => this.showStage(),
      stagePoses: pick([['stacked', 'Stacked'], ['flat', 'Flat']], st.stagePose, (k) => this.setStagePose(k)),
      fronts: pick([['acrylic', 'Acrylic'], ['bare', 'Bare']], st.faceFront, (k) => this.setFaceFront(k)),
      // ---- the date row. Without a text or a target there is nothing to show: the cursor goes into the field for it.
      rowShows: pick([['time', 'Modes'], ['text', 'Text'], ['countdown', 'Countdown']], st.mode, (k) => {
        if (k === 'text') { if (!this.showText(st.text)) this.askFor('textInput'); }
        else if (k === 'countdown' && !(st.countdownTo > 0)) this.askFor('cdInput');
        else this.set2({ mode: k, standby: false, diag: 'off' });
      }, off),
      rowOff: off,
      rowNote: rv ? 'Off in REVIEW.' : off ? 'For a clock or a simulation.' : 'SEND and SET show it at once. A text of more than 10 characters scrolls while this page is open.',
      textVal: st.text,
      onSendText: () => this.sendText(), onTextKey: enter(() => this.sendText(), off),
      clearOff: rv, onClearText: () => {
        if (this.els.textInput) this.els.textInput.value = '';
        if (this.state.mode === 'text') this.set2({ mode: 'time', text: '' }); else this.setState({ text: '' });
      },
      speeds: pick([['slow', 'Slow'], ['std', 'Standard'], ['fast', 'Fast']], st.marqueeSpeed, (k) => this.setState({ marqueeSpeed: k })),
      cdVal: st.countdownTo > 0 ? this.msToLocalInput(st.countdownTo) : '',
      onSetCd: setCd, onCdKey: enter(setCd, off),
      cdPresets: [['+1 week', (d) => d.setDate(d.getDate() + 7)], ['+1 month', (d) => months(d, 1)], ['+1 year', (d) => months(d, 12)], ['New year', (d) => { d.setFullYear(d.getFullYear() + 1, 0, 1); d.setHours(0, 0, 0, 0); }]]
        .map(([k, change]) => ({ k, off, set: () => this.setCdTarget(later(change)) })),
      // ---- data sources: what each one says now, and what can be done with it
      dsList: st.dataSources.map((s) => {
        const v = this.dsValues.get(s.id), error = !!(v && v.value == null), says = !s.enabled ? 'OFF' : !v ? 'READING' : error ? v.error || 'ERROR' : v.value;
        return {
          k: s.id, name: s.name, endpoint: s.endpoint, off,
          val: says.length > 48 ? says.slice(0, 47) + '…' : says, st: s.enabled && v ? (error ? 'alert' : '') : 'absent',
          autoOn: this.dsAuto(s), autoOff: rv, pollOn: !!s.enabled,
          onPush: () => this.pushDataSource(s),
          onAuto: () => this.toggleDsAuto(s),
          onTog: () => this.mutateDataSource(s.id, (x) => (x.enabled = !x.enabled, x)),
          onDel: () => this.deleteDataSource(s.id),
        };
      }),
      dsModes: pick([['json', 'JSON path'], ['regex', 'Regex'], ['text', 'First line']], st.dsMode, (k) => this.setState({ dsMode: k })),
      dsPathOn: st.dsMode !== 'text', dsPathName: st.dsMode === 'regex' ? 'Pattern' : 'Path', dsPathHint: st.dsMode === 'regex' ? 'the first group counts' : 'main.temp',
      onDsAdd: () => this.addDataSource(), onDsKey: enter(() => this.addDataSource()),
      // ---- the place and its zone. A clock has its own place: the fix.
      placeSays: place.name, placeOwn: own,
      emuLatVal: place.lat == null ? '' : place.lat.toFixed(4), emuLonVal: place.lat == null ? '' : place.lon.toFixed(4),
      latBad: !!bad.lat, lonBad: !!bad.lon,
      onSetLoc: () => this.placeByHand(), onPlaceKey: enter(() => this.placeByHand()), onGeolocate: () => this.geolocate(false),
      zonePicks: pick([['auto', 'Auto'], ['Etc/UTC', 'UTC'], ...(zone === 'auto' || zone === 'Etc/UTC' ? [] : [[zone, zone.split('/').pop().replace(/_/g, ' ')]])], zone, (k) => { if (k !== zone) this.setZone(k); }, rv),
      placeNote: (rv ? 'The place is the recorded fix.' : real ? 'The place is the GPS fix of the clock.' : 'The sun, the stars, the grid square and the sky are for this place.')
        + (rv ? '' : ' AUTO finds its zone. DEVICE has the other zones, under DISPLAY MODES.'),
      // ---- where the parts sit on the boards. The positions are measured by hand and in the app, so this tool is not
      // offered. To have it back: true.
      hwCalShow: false,
      hwCalibrateOn: !!st.hwCalibrate, onHwCalibrate: () => this.toggleHwCalibrate(),
      onHwJsonInput: () => this.onHwJsonInput(),
      hwJsonSays: this._hwJsonErr ? 'NOT VALID, NOT USED' : 'IN USE HERE', hwJsonSt: this._hwJsonErr ? 'alert' : 'live',
      hwCopy: this.copyName('hw', 'Copy JSON'), onHwCopy: () => this.copy('hw', JSON.stringify(this.hwConfig, null, 2)),
      onHwReset: () => this.resetHwConfig(),
    };
  }

  // ---------- staying connected (rules: reconnect.js) ----------
  // On the page that pccd serves, the app connects by itself. On any page it comes back after a lost
  // connection. DISCONNECT ends both for this tab, and CONNECT starts them again.
  ownPage() { try { return location.protocol === 'http:' && /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname); } catch (e) { return false; } }
  setLeft(v) { this._left = v; try { if (v) sessionStorage.setItem('pcc.left', '1'); else sessionStorage.removeItem('pcc.left'); } catch (e) { /* private mode */ } }
  clockLost() {
    if (this._left) return;
    this._tries = 0;
    // A try that breaks off before the clock has said who it is leaves what the display showed at the loss.
    if (this.state.linkLost !== 'lost' && !this._connecting) this._shown = this.onDisplay();
    this.setState({ linkLost: 'lost' });
    this.goHome();
    this.retryLater();
  }
  retryLater() { clearTimeout(this._retry); this._retry = setTimeout(() => (this.state.linkLost ? this.keepConnected() : this.askPccd()), retryDelay(this._tries++)); }
  // `health` is a /health answer that is already here; without it this asks pccd.
  async keepConnected(health) {
    const S = this.session && this.session.S, rd = this.realdev;
    if (!S || !rd) return;
    const h = health === undefined ? await rd.detectBridge() : health;
    const device = h ? rd.bridgeHasClock(h) : await rd.knownPortReady();
    if (shouldConnect({ ownPage: !!h && this.ownPage(), device, left: this._left, lost: !!this.state.linkLost, sim: this.state.sim,
      connected: S.connected, busy: this._connecting || this._reviewing || this._pccdUpdating })) await this.connectRealDevice({ quiet: true });
    if (this._left || S.connected || this.state.sim) return;
    // pccd serves this page, so it is there. With many questions at once it can drop one (0.11.0 has room for 8
    // connections, and the page loads at the same time): four more soon, and then every 15 s as always.
    if (this.state.linkLost || (this.ownPage() && (!h || device) && this._tries < 4)) this.retryLater();
  }
  // The clock, the wait for one, or an attempt to connect: it ends here, and the app has its own settings again.
  async stopWaiting() {
    clearTimeout(this._retry);
    this._connecting = false;                 // an attempt on its way is given up (realdev.disconnect), and CONNECT may start another at once
    this._dsAuto.clear();
    this.setState({ linkLost: null });
    const gone = this.realdev && this.realdev.disconnect();
    this.editApp(); this.goHome();
    await gone;
  }
  // DISCONNECT, for whatever is there: the clock, the wait for one, or a simulation.
  async leaveClock() {
    if (this.state.sim) this.setSim(false);
    else { this.setLeft(true); this.endScroll(); await this.stopWaiting(); }
    if (this.session) this.session.log('tx', 'CLOSE');
    this.setState({ linkLost: null });
  }

  // Connect to a real Mk IV. From a click it may open the browser's port picker (Web Serial needs the
  // click); `quiet` is an attempt nobody clicked for (keepConnected).
  async connectRealDevice({ quiet = false } = {}) {
    if (!this.realdev || this._connecting || this.appMode() === 'connected') return;
    if (!quiet) this.setLeft(false);
    // A hosted page that has neither Web Serial nor a bridge in sight: the way through is the local app,
    // and the band says so — a bare "no transport" error left people guessing which address to use.
    if (this.hostedPage() && !(typeof navigator !== 'undefined' && navigator.serial) && !this.state.bridgeInfo) {
      const blocked = this.bridgeProbeBlocked();
      this.setState({ localBand: blocked ? 'blocked' : 'absent' });
      if (this.session) this.session.log('rx', 'no transport: ' + (blocked ? 'browser blocks a local pccd from https' : 'no Web Serial, no pccd') + '. See the band at the top.', true);
      return;
    }
    if (this._reviewing) this.exitReview();   // a connect starts the live buffers afresh: give S back first
    this.setSim(false);                       // no line of the clock may meet the simulated ones
    // This attempt. One that stopWaiting() gave up still waits for an answer (pccd's, up to 350 ms) and ends there by
    // itself: it must not keep a click on CONNECT out meanwhile, nor take the flag from the attempt that follows it.
    const turn = this._connecting = {};
    try {
      await this.realdev.connect({ quiet });
      clearTimeout(this._brTimer);            // a slider that moved just before was for the page
      this.restoreSkyHistory();               // before the first line: a history that has begun is not filled
      clearTimeout(this._retry);
      const back = this.state.linkLost === 'lost';
      if (this.state.linkLost) this.setState({ linkLost: null });
      const on = back && await this.realdev.goesOn();
      if (this._connecting !== turn) return;  // given up while it waited for a pulse
      if (on) this.goOnWithClock();
      else if (this.session.S.real) this.editClock(back);
      if (!this.session.S.real) return;       // gone again, or left, while this waited
      try { kept.set('pcc.realDeviceSeen', '1'); } catch (e) { /* private mode */ }
      this.setState({});
      this.readWhenThere();
      if (!this.state.bridgeInfo && this.realdev.transport() === 'bridge') this.askPccd();   // pccd started after the page: its drive now, not at the next question
    } catch (e) {
      if (quiet || (e && e.left)) return;   // the clock is not back yet, or nobody waits for it any more
      if (this.session) this.session.log('rx', 'ERR: ' + ((e && e.message) || 'connect cancelled'), true);
      // pccd runs: wait for the clock. A visit that was lost is still that: the clock may have run on.
      if (e && e.noClock) { this._tries = 0; this.setState({ linkLost: this.state.linkLost === 'lost' ? 'lost' : 'none' }); this.retryLater(); }
      this.setState({});
    } finally { if (this._connecting === turn) this._connecting = false; }
  }

  // The port identifier shown in the header and Connect room. Never invent an OS
  // device path: for real hardware Web Serial only exposes the USB id (S.portLabel),
  // and the simulator has no port at all.
  portName(S) {
    if (!S || !S.connected) return '—';
    if (S.real) return S.portLabel ? 'MK IV · ' + S.portLabel : 'MK IV · USB SERIAL';
    return 'SIMULATED';
  }

  // CONNECTION: the link to a clock and, while there is none, the two ways to get one.
  rvConnect() {
    const st = this.state, S = this.session && this.session.S, conn = !!(S && S.connected), real = conn && !!S.real, sim = this.appMode() === 'simulation', bi = st.bridgeInfo;
    const serial = typeof navigator !== 'undefined' && !!navigator.serial, secure = typeof window !== 'undefined' && !!window.isSecureContext;
    const blocked = !bi && this.bridgeProbeBlocked(), hosted = this.hostedPage(), pref = this.localPref(), way = serial || !!bi;
    const via = real && this.realdev && this.realdev.transport ? this.realdev.transport() : null;        // 'bridge' (pccd) or 'serial'
    // A browser that lets no https page talk to this computer (Safari, Firefox): pccd may well run, the page cannot know.
    const note = real ? [this._reviewing ? 'The clock stays connected. REVIEW shows a recording.' : 'The clock is connected. What you change in the app goes to it.']
      : st.linkLost === 'lost' ? ['The clock is gone from USB. The app connects again when it is back.']
      : st.linkLost ? ['pccd runs, and no clock is on USB. The app connects when there is one.']
      : sim ? ['A simulated clock runs in this page. No data here is from a real one.']
      : way ? ['No clock is connected.' + (this._reviewing ? '' : ' The page shows the time of this computer.')]
      : ['This page cannot reach a clock.' + (blocked ? ' The browser keeps it from pccd: open the local copy.' : ' It needs pccd on this computer, or a Chromium browser on https or localhost.'), 'alert'];
    const drive = via !== 'bridge' ? (st.cfgName ? ['READ BY THE BROWSER', 'live'] : ['NOT READ', 'warn'])
      : bi && bi.drive ? [bi.drive, 'live']                            // the path as it is: case matters on Linux
      : bi && bi.drive_error ? ['READ BY THE APP', 'live']             // mounted, and pccd may not read it (macOS)
      : bi && 'drive' in bi ? ['NOT MOUNTED', 'warn'] : ['NEEDS pccd 0.8', 'warn'];
    return {
      cSession: S && S.t0 && !this._reviewing ? this.fmtDur(Date.now() / 1000 - S.t0) : '—',
      cSats: S && conn ? this.satCount().join(' / ') : '—',
      cAge: S && S.fix.valid && S.fixAgeT ? ((this.viewNowMs() - S.fixAgeT) / 1000).toFixed(1) + ' s' : '—',
      connReal: real, connNote: note[0], connNoteSt: note[1] || false,
      cPort: this.portName(S), cDrive: drive[0], cDriveSt: drive[1],
      cOutOn: real && !!this.computerOut(), cOut: this.computerOut() + ' OUT',
      // Connect to a clock (Web Serial needs the click). Not offered while one is connected.
      onConnectReal: () => this.connectRealDevice(),
      connectOn: !real, realDisabled: !way, connectName: st.linkLost ? 'Try now' : 'Connect device',
      // A simulation, for a visitor without a clock.
      simOn: !!st.sim, simBtnOn: !real, simBtnLabel: st.sim ? 'Stop the simulation' : 'Simulate',
      onConnect: () => this.setSim(!this.state.sim),
      leaveOn: real || !!st.linkLost,
      onDisconnect: () => { if (conn || st.linkLost) this.leaveClock(); },
      // ---- the two ways, each with what it is worth here and now
      waysOn: !real,
      wayPccd: bi ? 'RUNNING · ' + (this.realdev && this.realdev.bridgeHasClock(bi) ? 'CLOCK FOUND' : 'NO CLOCK') : blocked ? 'BLOCKED BY THE BROWSER' : 'NOT RUNNING', wayPccdSt: bi ? 'live' : blocked ? 'warn' : 'absent',
      waySerial: serial ? 'READY' : secure ? 'NOT IN THIS BROWSER' : 'NEEDS HTTPS OR LOCALHOST', waySerialSt: serial ? 'live' : 'absent',
      installOn: !bi,
      copyMac: this.copyName('mac', 'Copy for macOS'), copyLinux: this.copyName('linux', 'Copy for Linux'),
      onCopyPccd: () => this.copy('mac', 'curl -L https://github.com/peterlewis/pcc/releases/latest/download/pccd-macos-universal.tar.gz | tar xz && cd pcc && ./pccd\n'),
      onCopyPccdLinux: () => this.copy('linux', 'curl -L https://github.com/peterlewis/pcc/releases/latest/download/pccd-linux-$(uname -m).tar.gz | tar xz && cd pcc && ./pccd\n'),
      // ---- which copy of the app this is, and what the hosted one does when pccd is around
      appFrom: hosted ? location.hostname : bi && this.ownPage() ? 'pccd, on this computer' : 'this computer',
      hosted, localAsk: pref === 'ask', localAlways: pref === 'always', localNever: pref === 'never',
      oLocalAsk: () => this.setLocalPref('ask'), oLocalAlways: () => this.setLocalPref('always'), oLocalNever: () => this.setLocalPref('never'),
      // ---- the switches of a simulation: the signal goes, time runs fast, and the small digits end
      drillShow: sim && !!this.emu,
      ...(() => {
        const emu = sim && this.emu, act = (f) => () => { if (this.appMode() === 'simulation' && this.emu) { f(this.emu); this.setState({}); } };
        return {
          apGps: !!(emu && emu.state().signal), apTl: !!(emu && emu.timelapseOn()), apFade: !!(emu && emu.holdoverFadeOn()),
          onGpsSignal: act((e) => e.setSignal(!e.state().signal)), onTimelapse: act((e) => e.setTimelapse(!e.timelapseOn())), onHoldoverFade: act((e) => e.setHoldoverFade(!e.holdoverFadeOn())),
        };
      })(),
      // ---- config.txt from the clock's drive, for the band on top and for CONFIG FILE. Serial does not send it back.
      // It mostly comes by itself (readClockDrive). This is the picker, or one click to open the drive of last time.
      onReadConfig: () => this.readClockDrive(st.cfgReopen && !this.bridgeDrive() ? 'reopen' : 'pick'),
      cfgReadLabel: st.cfgReopen && !this.bridgeDrive() ? 'Re-open clock drive' : 'Read clock drive',
      cfgDriveNote: this.cfgDriveNote(),
      readCfgDisabled: this.appMode() !== 'connected' || !(this.bridgeDrive() || (typeof window !== 'undefined' && ('showDirectoryPicker' in window || 'showOpenFilePicker' in window))),
      // What was set on the clock's own menu (SETTINGS.BIN), and whether it stands over config.txt. The firmware's own rule.
      menuOvrOn: !!(this._menuOvr && (this._menuOvr.entries.length || this._menuOvr.modes.length)),
      menuOvrRows: this._menuOvr ? [
        ...this._menuOvr.entries.map((e) => ({
          k: 'e' + e.id, label: e.label, value: e.value,
          tag: e.wins ? (e.cfgHasIt ? 'OVERRIDES config.txt' : 'MENU ONLY') : 'config.txt OVERRIDES IT', st: e.wins ? 'live' : false,
        })),
        ...this._menuOvr.modes.map((m) => ({
          k: 'm' + m.ordinal, label: m.name.replace(/^MODE_/, '').replace(/_/g, ' '), value: m.on ? 'ENABLED' : 'DISABLED',
          tag: m.known === false ? 'NOT IN THIS FIRMWARE'
            : m.wins ? (m.cfgHasIt ? 'OVERRIDES config.txt' : 'MENU ONLY') : 'config.txt OVERRIDES IT',
          st: m.wins ? 'live' : false,
        })),
      ] : [],
      // The choices of the clock's menu that stand, on their lines in the text. The list then shows what SAVE changes.
      onMenuOvrMerge: () => {
        const p = this._menuOvrParsed, ovr = this._menuOvr;
        if (!p || !ovr || !this.SB) return;
        this.cfgEd.edit(setLines(this.cfgEd.text, this.SB.menuToConfigLines(p, ovr, true)));
        this.fillCfgEditor(); this.setState({ cfgSaid: '' });
      },
    };
  }

  // MODES: what the display can show. The buttons of the clock step through the modes that are on.
  rvModes() {
    const st = this.state, emu = this.emu, fade = !!(emu && emu.holdoverFadeOn && emu.holdoverFadeOn()), n = this.enabledModeKeys().length;
    const lacks = (d) => !this.deviceSupportsMode(d.mode);
    const group = (name) => this.MODE_DEFS.filter((d) => d.group === name).map((d) => ({ k: d.key, name: d.label, on: !!st.modesEnabled[d.key], off: lacks(d), set: () => this.toggleMode(d.key) }));
    return {
      modesDate: group('DATE ROW'), modesDay: group('WEEKDAY'), modesTime: group('TIME ROW'), modesSky: group('ASTRO'), modesDiag: group('DIAGNOSTIC'),
      modesLack: this.MODE_DEFS.some(lacks), modesOn: n + ' ON', modeOnly: n < 2,
      modeCurLabel: !emu || this.appMode() === 'standby' ? (this.modeDef(st.currentMode) || { label: '—' }).label : st.standby ? SPECIAL.blank.label : this.shownBy(emu).label,
      onModePrev: () => this.cycleMode(-1), onModeNext: () => this.cycleMode(1),
      astroDwellVal: String(st.astroDwell || 5500),
      onAstroDwell: () => { const v = this.els.astroDwellIn && this.els.astroDwellIn.value; const n = parseInt(v, 10); if (Number.isFinite(n)) this.set2({ astroDwell: Math.max(250, n || 5500) }); },
      // How long each digit stays without a pulse (Tolerance_time_*). With significance_fade the firmware does not use them.
      tol1Val: st.tol1, tol10Val: st.tol10, tol100Val: st.tol100, tolDisabled: fade,
      tolNote: fade ? 'SIGNIFICANCE FADE is on, so these limits are not in use.' : 'Then the digit shows a dash.',
      onTolApply: () => {
        if (fade) return;
        const E = this.els, { patch, lines } = tolerances({ tol1: E.tol1In && E.tol1In.value, tol10: E.tol10In && E.tol10In.value, tol100: E.tol100In && E.tol100In.value }, this.state);
        for (const line of lines) this.command(line);
        this.setState(patch);
      },
      tzVal: st.tzOverride, onTz: (e) => this.setZone(e.target.value),
      blank: st.standby, oStandby: () => this.set2({ standby: !st.standby }),
    };
  }

  // BRIGHTNESS: of the clock and of its picture on this page, the colon, and the curve from light to brightness.
  rvBright() {
    const st = this.state, rv = !!this._reviewing, conn = rv || this.appMode() === 'connected', b = this.brightLive(), who = conn ? 'clock' : 'emulator';
    const none = rv ? 'The recording does not have it.' : this.brightOverdue() ? 'The firmware of this clock does not report it.' : 'Waiting for the clock.';
    const emu = !conn && this.emu && this.emu.balanceState ? this.emu.balanceState() : null, dark = b && b.src === 'S', preset = this.dacPresetName();
    const typed = (i, key) => (e) => { const v = e.target.value.trim(); e.target.value = String(this.setDacPoint(i, { [key]: v ? +v : NaN })[key]); };
    const colon = (key, name) => ({ k: key, name, on: st.colon === key, set: () => this.set2({ colon: key }) });
    return {
      // The slider sets the picture. The clock gets it only while the brightness is held: without that its sensor decides.
      brightVal: Math.round(st.brightness * 100), brightPctLabel: Math.round(st.brightness * 100) + ' %',
      onBright: (e) => { const b = (+e.target.value) / 100; this.setState({ brightness: b }); this.allFaces((f) => f.setBrightness(Math.pow(b, this.state.gamma))); if (this.state.brightLock) this.devBright(b); },
      brightHeld: st.brightLock, oBrightLock: () => this.toggleBrightLock(),
      brightNote: st.brightLock ? `The ${who} keeps this brightness.` : `The ${who} follows its light sensor. The slider sets only the picture on this page.`,
      gammaVal: st.gamma, gammaLabel: st.gamma.toFixed(2),
      onGamma: (e) => { const g = +e.target.value; this.setState({ gamma: g }); this.allFaces((f) => f.setBrightness(Math.pow(this.state.brightness, g))); },
      // The light: what the simulated sensor reads, or what the sensor of the clock says that it read ($PMBRIT).
      ambientVal: b ? b.adc : st.ambientAdc, ambientLabel: (b ? b.adc : conn ? '—' : st.ambientAdc) + ' / 4095', ambientDisabled: conn,
      ambientNote: !conn ? 'For the emulator. 0 is dark.' : b ? 'Measured by the clock.' : none,
      onAmbient: (e) => {
        const v = Math.max(0, Math.min(4095, (+e.target.value) | 0));
        this.setState({ ambientAdc: v });
        if (this.emu && this.emu.setAdc) this.emu.setAdc(v);
        this.drawChart('dacCurve');
      },
      colons: [colon('slowfade', 'SLOWFADE'), colon('heartbeat', 'HEARTBEAT'), colon('sawtooth', '1PPS SAWTOOTH'), colon('alt_sawtooth', 'ALT SAWTOOTH'), colon('toggle', 'TOGGLE'), colon('solid', 'SOLID')],
      colonNote: this.pulsing() || st.colon === 'solid' ? 'A pattern lasts two seconds, from an even second of UTC.' : 'Dark: there is no pulse.',
      // Equal light for a digit with few segments and one with many. The emulator says how it is set, a clock what it does now.
      balSeg: emu ? emu.seg : !b ? '—' : dark ? 'DISPLAY OFF' : b.segk ? String(b.segk) : 'OFF', balColon: emu ? emu.colon : !b ? '—' : dark ? 'DISPLAY OFF' : b.colon + ' / 256',
      balNote: b ? `What the clock ${rv ? 'did then' : 'does now'}.` : !conn ? 'Set in config.txt, or on the menu of the clock.' : none,
      // The curve: five points, on the picture and as numbers.
      dacPts: st.dacCurve.map((p, i) => ({
        k: i, n: 'P' + (i + 1), adc: p.adc, dac: p.dac, adcName: `Point ${i + 1}, light`, dacName: `Point ${i + 1}, brightness`, sendName: `Send point ${i + 1}`,
        setAdc: typed(i, 'adc'), setDac: typed(i, 'dac'), send: () => this.sendDacPoint(i),
      })),
      dacStock: [['revc', 'REV C'], ['gl5549', 'GL5549'], ['revd', 'REV D']].map(([k, name]) => ({ k, name, on: preset === k, load: () => this.loadDacPreset(k) })),
      dacPresets: st.dacPresets.map((p) => ({ k: p.name, name: p.name, loadName: 'Load ' + p.name, delName: 'Delete ' + p.name, load: () => this.loadDacCustom(p.name), del: () => this.deleteDacCustom(p.name) })),
      onDacSavePreset: () => this.saveDacPreset(),
      onDacRevert: () => this.revertDacCurve(), dacRevertOff: !(st.deviceCurve && st.deviceCurve.length === 5),
      onDacApply: () => this.applyDacCurve(), dacSays: conn ? 'APPLY sends the five points. The clock has them until it restarts: SAVE TO CLOCK on CONFIG FILE keeps them.' : 'APPLY gives the five points to the emulator.',
      onDacCopy: () => this.copy('dac', this.dacCommands().join('\n')), dacCopy: this.copyName('dac', 'Copy as text'),
    };
  }

  // ADVANCED: tests on the display, how often it is drawn, a restart.
  rvAdvanced() {
    const st = this.state, S = this.session && this.session.S, off = this.appMode() === 'standby';
    const pick = (k, name) => ({ k, name, on: st.diag === k, off, set: () => this.set2(k === 'off' ? { diag: k } : { diag: k, standby: false }) });
    return {
      tests: [pick('off', 'OFF'), pick('test', 'DISPLAY TEST'), pick('vbat', 'BATTERY'), pick('satview', 'SAT VIEW'), pick('ttff', 'FIRST FIX TIME')],
      testsNote: off ? 'A test needs a clock, or a simulation.' : 'A test stays on the display until OFF.',
      mxVal: st.matrixFreq, onMx: (e) => { this.setState({ matrixFreq: e.target.value }); this.command('MATRIX_FREQUENCY = ' + e.target.value); },
      onReboot: () => {
        if (!(this.session && this.session.S.connected && !this.session.S.rebooting)) return;
        clearTimeout(this.rebootTimer);
        if (!this.state.rebootArm) {
          this.rebootTimer = setTimeout(() => this.setState({ rebootArm: false }), 3000);
          this.setState({ rebootArm: true });
          return;
        }
        this.command('reboot');                          // a clock leaves the USB port and comes back
        if (!this.session.S.real) { this.session.reboot(); this.runSettings(true); }
        this.setState({ rebootArm: false });
      },
      rebootLabel: st.rebootArm ? 'Press again to reboot' : 'Reboot',
      rebootDisabled: !(S && S.connected) || !!(S && S.rebooting),
      rebootNote: S && S.real ? 'The clock leaves USB for about three seconds.' : 'The emulator starts again.',
    };
  }

  rvSats() {
    const st = this.state, S = this.session && this.session.S, draw = () => this.drawChart('sky');
    const flip = (name, key) => ({ k: key, name, on: st[key], set: () => this.setState({ [key]: !st[key] }, draw) });
    const spans = (on) => [[2700, '45 min'], [3600, '1 h'], [10800, '3 h'], [21600, '6 h'], [43200, '12 h'], [86400, '24 h']].map(([s, name]) => ({ k: s, name, on: st.skyTrailAge === s, off: !on, pick: () => this.setTrailAge(s) }));
    const at = this.viewNowMs(), place = this.placeShown(), known = !!S && place.lat != null, sees = (v) => (known ? num(v, 1, '°') : '—');
    const sun = ASTRO.sunPos(at, known ? place.lat : 0, known ? place.lon : 0), moon = ASTRO.moonPos(at, known ? place.lat : 0, known ? place.lon : 0), day = known && ASTRO.sunTimes(at, place.lat, place.lon);
    const fix = S && S.fix.valid ? S.fix : null, none = !S || (!S.connected && !this._reviewing), sim = this.appMode() === 'simulation' && !this._reviewing;
    // The next stars to cross the meridian, as the firmware lists them ($PMSTAR). The clock sent the times at star.at.
    const star = S && S.star, passed = star ? Math.floor(at / 1000) - star.at : 0, two = (n) => String(n).padStart(2, '0');
    const until = (s) => (s <= 0 ? 'now' : `${Math.floor(s / 3600)}:${two(Math.floor(s / 60) % 60)}:${two(s % 60)}`);
    return {
      skyLayers: [flip('Trails', 'skyTrails'), flip('Heat map', 'skyHeatmap'), flip('Horizon', 'skyHorizon'), flip('Labels', 'skyLabels')],
      skySpans: spans(st.skyTrails || st.skyHeatmap), trackSpans: spans(st.globeTrails), skyLegend: this.skyLegend(),
      fFix: none ? 'NO CLOCK' : fixName(S.fix), fFixSt: none ? 'absent' : !fix ? 'warn' : sim ? 'sim' : 'live',
      fixRows: [entry('Latitude', fix ? this.ll(fix.lat, true) : '—'), entry('Longitude', fix ? this.ll(fix.lon, false) : '—'), entry('Altitude', fix ? num(fix.alt, 1, ' m') : '—')],
      skyBodies: [['Sun', sun], ['Moon', moon]].map(([k, p]) => ({ k, el: sees(p.el), az: sees(p.az), st: known ? '' : 'absent' })),
      skyRows: [entry('Sunrise', day ? this.hhmm(day.rise) + ' UTC' : '—'), entry('Sunset', day ? this.hhmm(day.set) + ' UTC' : '—'), entry('Moon phase', `${moon.phaseName}, ${Math.round(moon.illum * 100)} %`)],
      starShow: !!(star && star.stars.length), starRows: star ? star.stars.map((x) => ({ k: x.name, in: until(x.secToTransit - passed), alt: x.altDeg + '°', dir: x.dir })) : [],
      // for the rack
      fHdop: fix ? num(fix.hdop, 2) : '—', fSatsUV: S ? this.satCount().join(' / ') : '—', sPasses: S ? String(S.passes) : '—',
      sObs: !S ? '—' : S.obsCount > 1000 ? (S.obsCount / 1000).toFixed(1) + 'k' : String(S.obsCount), sCover: S ? Math.round(S.bins.size / (36 * 9) * 100) + '%' : '—',
    };
  }
  /// How to read the sky plot, how far back its tracks go when that is less than the span, and where the horizon comes from.
  skyLegend() {
    const st = this.state, says = ['North is up. The rings are 30° and 60° high. Size: signal strength. Filled: used in the fix.'];
    if (this.appMode() === 'simulation' && !this._reviewing && this.emu && !this.emu.state().satsReal) return 'No orbits from CelesTrak, so this simulation has no satellites.';
    if (!this.session || st.section !== 'satellites') return says[0];
    const { short } = this.skyHistory();
    if (short != null && (st.skyTrails || st.skyHeatmap)) says.push(`The ${st.skyTrails ? 'trails reach' : 'heat map reaches'} back ${reach(short)}.`);
    if (st.skyHorizon) says.push(this.horizonOf().note);
    return says.join(' ');
  }

  rvSignal() {
    const st = this.state, S = this.session && this.session.S, sats = S ? S.sats.filter((x) => x.visible).sort((a, b) => (b.cn0 ?? 0) - (a.cn0 ?? 0)) : [];
    return {
      sigMedian: st.sigMedian, onMedian: () => this.setState({ sigMedian: !st.sigMedian }, () => this.drawChart('cn0elev')),
      sigSystems: [['all', 'All'], ['G', 'GPS'], ['R', 'GLO'], ['E', 'GAL'], ['C', 'BDS']].map(([k, name]) => ({ k, name, on: st.sigFilter === k, pick: () => this.setState({ sigFilter: k }, () => this.drawChart('cn0time')) })),
      // The strongest first, in whole dB-Hz and degrees, as the receiver gives them. Those without a signal last, with a dash.
      barRows: sats.map((x) => ({ k: x.key, tok: x.tok, cn0: x.cn0 ?? 0, hollow: x.used === false, says: x.used === false ? 'not used' : '', val: num(x.cn0), st: x.cn0 == null ? 'absent' : '', el: num(x.el, 0, '°') })),
      barsOn: sats.length > 0, barsNone: !sats.length,
    };
  }

  rvPosition() {
    const st = this.state, S = this.session && this.session.S, P = this._pos || { cep: null, drms: null, sigE: null, sigN: null, me: 0, mn: 0, n: 0 }, any = !!S && P.n > 0, unit = (v) => (v == null ? '' : 'm');
    return {
      // Past the hour that the page holds, a window reads pccd's recordings (histSeries).
      posWindows: [[900, '15 min'], [1800, '30 min'], [3600, '1 h'], [21600, '6 h'], [86400, '24 h']].map(([s, name]) => ({ k: s, name, on: st.posWindow === s, pick: () => this.setPosWindow(s) })),
      pN: !P.n ? '' : P.n === 1 ? '1 FIX' : P.n + ' FIXES', pCep: num(P.cep, 2), pCepU: unit(P.cep), pDrms: num(P.drms, 2), pDrmsU: unit(P.drms),
      posRows: [
        entry('East, 1 σ', num(P.sigE, 2, ' m')), entry('North, 1 σ', num(P.sigN, 2, ' m')),
        entry('Mean latitude', any ? this.ll(S.obs.lat + P.mn / 111320, true) : '—'), entry('Mean longitude', any ? this.ll(S.obs.lon + P.me / (111320 * Math.cos(S.obs.lat * Math.PI / 180)), false) : '—'),
        entry('First fix after connecting', num(S && S.ttff, 0, ' s')),
      ],
    };
  }

  rvTiming() {
    const S = this.session && this.session.S;
    // Standby has no clock and no simulation: dashes, whatever S.pps still holds. REVIEW shows the recording's.
    const off = !S || (this.appMode() === 'standby' && !this._reviewing);
    const T = (!off && this._timing) || { lock: 'none', pulses: null, ppm: null, temp: null, seq: null, drop: 0, fit: driftFit([]) };
    const none = T.lock === 'none', locked = T.lock === 'locked', age = lasted(T.age).join(' '), fit = T.fit;
    const device = !off && (S.real || this._reviewing), out = S && S.real && !this._reviewing ? this.computerOut() : '';
    const early = device && S.realConnectedAt && Date.now() - S.realConnectedAt < 10000;     // the app has just asked for the pulses
    const [jitter, jitterU] = tiny(T.pulses && T.pulses.sigma), [span, spanU] = tiny(T.pulses && T.pulses.span);
    // msFolds: how often the clock named the wrong millisecond (foldPhase1ms). Shown, so the repair is not silent.
    const folds = S && S.pps.msFolds ? ' · MS-RACE FOLDED ×' + S.pps.msFolds : '';
    return {
      ppsBanner: off ? 'NO CLOCK' : out ? 'COMPUTER ' + out + ' OUT'
        : locked ? (device ? `$PMTXTS · ${this._reviewing ? 'RECORDED' : 'LIVE'}` + folds : 'SIMULATED PULSES')
        : !none ? 'NO PULSE FOR ' + age
        : device && S.fix.valid && !early ? 'NO $PMTXTS · NEEDS THE EXTENDED FIRMWARE' : (S.fix.valid ? '' : 'NO FIX · ') + 'NO PULSE YET',
      ppsState: off ? 'absent' : !device ? 'sim' : locked && !out ? 'live' : 'warn',
      tLock: T.lock, tDrop: T.drop,
      tJitter: jitter, tJitterU: jitterU, tP2p: span, tP2pU: spanU,
      tDrift: num(T.ppm, 1), tTemp: num(T.temp), tSeq: num(T.seq),
      tHold: none ? '—' : locked ? '0' : lasted(T.age)[0], tHoldU: none || locked ? 's' : lasted(T.age)[1],
      tHoldSub: off ? 'NO CLOCK' : none ? 'NO PULSE YET' : locked ? 'GPS DISCIPLINED' : 'RUNS FREE',
      fitStatus: off ? '' : fit.ready ? (fit.lineOnly ? 'READY · LINE' : 'READY · PARABOLA') : !fit.n ? 'NOT MEASURED YET' : fit.spread < 8 ? `SPANS ${num(fit.spread)} OF 8 °C` : fit.n + ' OF 30 SAMPLES',
      fitState: fit.ready ? 'live' : 'warn',
      ...this.rvTempComp(fit),
    };
  }

  /// TEMPERATURE COMPENSATION: what the clock has learned about its two crystals (its answer to tc_dump, S.tc), and beside
  /// it the fit that the app makes of the same 32 kHz crystal. Both give the drift at the clock's own middle temperature
  /// (tc_t0), so the two columns can be compared. The fit is about 25 °C, so it is moved there.
  rvTempComp(fit) {
    const S = this.session && this.session.S, real = !!(S && (S.real || this._reviewing)), tc = (real && S.tc) || {}, { lse, hse } = tc, own = !!(lse || hse);
    const t0 = !own ? 25 : tc.t0 ?? 40, d = t0 - 25, k2 = fit.k2 || 0, count = (n) => (n ? n.toLocaleString('en-GB') : '—');
    const at = fit.ready ? [fit.k0 + fit.k1 * d + k2 * d * d, fit.k1 + 2 * k2 * d, fit.lineOnly ? null : k2] : [];
    const range = (lo, hi) => (num(lo) === num(hi) ? num(lo) : num(lo) + '–' + num(hi)), model = (m, key, digits) => num(m && m.valid ? m[key] : null, digits);
    const row = (k, l, f, h, state = {}) => ({ k, lse: l, fit: f, hse: h, lseState: l === '—' ? 'absent' : state.lse, fitState: f === '—' ? 'absent' : state.fit, hseState: h === '—' ? 'absent' : state.hse });
    const says = (m) => (!m ? '—' : m.valid ? 'VALID' : 'LEARNING'), colour = (m) => (m && m.valid ? 'live' : 'warn');
    const age = own ? Math.max(0, Math.floor(this.viewNowMs() / 1000) - tc.at) : 0;
    return {
      tcSays: !real ? (this.appMode() === 'simulation' ? 'REAL CLOCK ONLY' : 'NO CLOCK') : !own ? 'ASKED, NO ANSWER YET'
        : { A: 'APPLIED IN HOLDOVER', F: 'FROZEN BY config.txt', L: 'LEARNING', S: 'SEEDED, LEARNING', '-': 'IDLE' }[tc.state] || '',
      tcState: !real ? 'absent' : (lse && lse.valid) || (hse && hse.valid) ? 'live' : 'warn',
      tcRows: [
        row('Samples', count(lse && lse.n), count(fit.n), count(hse && hse.n)),
        row(`Drift at ${t0} °C, ppm`, model(lse, 'a', 4), num(at[0], 4), '—'),
        row('Slope, ppm/°C', model(lse, 'b', 5), num(at[1], 5), model(hse, 'b', 5)),
        row('Curve, ppm/°C²', model(lse, 'c', 6), num(at[2], 6), model(hse, 'c', 6)),
        row('Die temperature, °C', '—', fit.n ? range(fit.tMin, fit.tMax) : '—', hse && hse.n ? range(hse.tmin, hse.tmax) : '—'),
        row('Residual, ppm', '—', num(fit.rms, 2), '—'),
        row('State', says(lse), !fit.n ? '—' : !fit.ready ? 'TOO FEW' : fit.lineOnly ? 'LINE' : 'PARABOLA', says(hse), { lse: colour(lse), fit: fit.ready ? 'live' : 'warn', hse: colour(hse) }),
      ],
      tcRead: own ? `Read from the clock ${age < 5 ? 'just now' : lasted(age).join(' ') + ' ago'}, every 5 minutes.` : '',
      // The lines for config.txt, in the firmware's own words (tc_t0, tc_lse_a/b/c, tc_seed), once the fit is good enough.
      tcBlock: fit.ready && this.PT
        ? this.PT.tcSeedBlock({ k0: fit.k0, k1: fit.k1, k2: fit.k2, tlo: fit.tMin, thi: fit.tMax, n: fit.n, rms: fit.rms }).configBlock
        : `# needs 30 samples over 8 °C\n# has ${fit.n}${fit.n ? ' over ' + num(fit.spread, 1, ' °C') : ''}`,
      tcNoCopy: !fit.ready, tcCopy: this.copyName('tc'), onTcCopy: () => this.copy('tc', this.renderVals().tcBlock + '\n'),
    };
  }

  /// Put a text on the clipboard. The button that did it says so for two seconds.
  copy(what, text) {
    const done = (said) => { this.setState({ copied: { what, said } }); clearTimeout(this._copied); this._copied = setTimeout(() => this.setState({ copied: null }), 2000); };
    return Promise.resolve().then(() => navigator.clipboard.writeText(text)).then(() => done('Copied'), () => done('Not copied'));
  }
  copyName(what, name = 'Copy') { const c = this.state.copied; return c && c.what === what ? c.said : name; }

  rvGlobe() {
    const st = this.state, flat = st.groundProj === 'flat', at = this.viewNowMs(), draw = () => this.drawGround();
    const flip = (name, key, off = false) => ({ k: key, name, on: st[key], off, set: () => this.setState({ [key]: !st[key] }, draw) });
    const over = (name, { subLat, subLon }) => `${name} over ${num(Math.abs(subLat), 1)}° ${subLat < 0 ? 'S' : 'N'}, ${num(Math.abs(subLon), 1)}° ${subLon < 0 ? 'W' : 'E'}`;
    return {
      gtGlobeOn: !flat, gtFlatOn: flat,
      onGlobeKey: (e) => {
        const by = { ArrowLeft: [-10, 0], ArrowRight: [10, 0], ArrowDown: [0, -10], ArrowUp: [0, 10] }[e.key];
        if (by) { e.preventDefault(); this.turnGlobe(this.globeRot.lon + by[0], this.globeRot.lat + by[1]); }
      },
      groundViews: [['globe', 'Globe'], ['flat', 'Flat']].map(([k, name]) => ({ k, name, on: (k === 'flat') === flat, pick: () => this.setState({ groundProj: k }, draw) })),
      groundLayers: [flip('Day and night', 'globeTerm'), flip('Trails', 'globeTrails'), flip('Labels', 'globeLabels'), flip('Grid lines', 'globeGrat'), flip('Time', 'globeClock'), flip('Rotate', 'globeRotate', flat)],
      groundKeys: [['gps', 'GPS'], ['glo', 'GLO'], ['gal', 'GAL'], ['bds', 'BDS'], ['lock', 'Observer'], ['acq', over('Sun', ASTRO.sunPos(at, 0, 0))], ['moon', over('Moon', ASTRO.moonPos(at, 0, 0))]].map(([k, name]) => ({ k, name })),
      groundLegend: `Each dot is the place on the ground under a satellite, and its trail is the way it came.${flat ? '' : ' Drag the globe to turn it, or use the arrow keys.'}${this.landTried && !this.land ? ' The coastline could not be loaded.' : ''}`,
    };
  }

  // Serial-monitor line filter. Space/comma-separated tokens, case-insensitive:
  //   plain token  → keep lines CONTAINING it (multiple = OR: "GGA RMC" shows either)
  //   -token / !token → HIDE lines containing it (exclude wins over include)
  // Empty filter keeps everything. Cheap substring match over the ~420-line capped log.
  monFilterPred(filter) {
    const q = (filter || '').trim();
    if (!q) return null;
    const inc = [], exc = [];
    for (const t of q.split(/[\s,]+/)) {
      if (!t) continue;
      if ((t[0] === '-' || t[0] === '!') && t.length > 1) exc.push(t.slice(1).toLowerCase());
      else inc.push(t.toLowerCase());
    }
    if (!inc.length && !exc.length) return null;
    return (text) => {
      const T = String(text || '').toLowerCase();
      if (exc.some((e) => T.includes(e))) return false;
      return !inc.length || inc.some((i) => T.includes(i));
    };
  }

  rvMonitor() {
    const st = this.state, S = this.session && this.session.S;
    const full = st.monPaused ? (this._monFrozen || []) : (S ? S.nmeaLog : []);
    const pred = this.monFilterPred(st.monFilter);
    const src = pred ? full.filter((l) => pred(l.text)) : full;
    return {
      monRows: src.slice(-240).map((l) => {
        if (l._id == null) l._id = (this._monN = (this._monN || 0) + 1); // stable id → row-node reuse
        return {
          k: l._id,
          ts: new Date(l.t).toISOString().slice(11, 22),
          tag: l.dir === 'tx' ? 'TX' : 'RX',
          state: l.err ? 'alert' : l.dir === 'tx' && 'tx',
          text: l.text,
        };
      }),
      monRate: this.linesPerSecond() + ' lines/s',
      monPaused: !!st.monPaused, monAuto: !!st.monAutoscroll,
      oPaused: () => { if (!st.monPaused && S) this._monFrozen = S.nmeaLog.slice(); this.setState({ monPaused: !st.monPaused }); },
      oAuto: () => this.setState({ monAutoscroll: !st.monAutoscroll }),
      // FILTER: uncontrolled input (like the command line) — read on input, re-render the rows. The
      // count shows "shown / total" only while a filter is active, so it's clear it's doing something.
      onMonFilterInput: () => this.setState({ monFilter: this.els.monFilter ? this.els.monFilter.value : '' }, () => this.scrollLog(true)),
      monShown: pred ? src.length + ' of ' + full.length : '',
      onClear: () => { if (S) { S.nmeaLog.length = 0; this._monFrozen = []; this.setState({}); } },
      onSendCmd: () => this.sendCmd(),
      onCmdKey: (e) => { if (e.key === 'Enter') { e.preventDefault(); this.sendCmd(); } },
    };
  }

  // ---- the CLOCK drive ---------------------------------------------------------------------------------
  // config.txt is the only accurate init (serial config is write-only), and it should arrive by itself.
  // Three ways in, tried in this order: the BRIDGE (pccd 0.8+ finds the mounted volume and serves it on
  // /drive — no picker, no gesture, any browser), a REMEMBERED directory handle (Chromium keeps the
  // permission across reloads for a while, and for good on a persistent grant), and the PICKER (one
  // gesture, then remembered). `mode`: 'auto' = no gesture to hand (after connect; when the drive appears);
  // 'reopen' = a click on RE-OPEN CLOCK DRIVE (asks for the remembered handle's permission, no picker);
  // 'pick' = READ CLOCK DRIVE (the picker, or the bridge when it has the drive).
  bridgeDrive() {
    const bi = this.state.bridgeInfo;
    return !!(bi && bi.drive && this.realdev && this.realdev.transport && this.realdev.transport() === 'bridge');
  }
  // pccd's flight recorder is behind this connection (bridge transport, recorder on): the browser log
  // pauses so the daemon's archive is the one record.
  pccdRecords() {
    const S = this.session && this.session.S;
    return !!(S && S.real && S.connected && this.pccdRecorder() && this.realdev && this.realdev.transport && this.realdev.transport() === 'bridge');
  }
  // What pccd has recorded, while it can write. When it cannot (a full disk), /health says why, and this browser records.
  pccdRecorder() {
    const bi = this.state.bridgeInfo;
    return (bi && !bi.history_error && bi.history) || null;
  }
  // `key = value` lines a config.txt actually sets (comments and blanks skipped) — the CONFIG tile's count.
  cfgKeyCount(text) {
    let n = 0;
    for (const raw of String(text || '').split(/\r?\n/)) { const l = raw.trim(); if (l && l[0] !== '#' && l[0] !== ';' && l.includes('=')) n++; }
    return n;
  }
  /// The clock's own settings, by themselves: through pccd, else from the folder that the browser remembers. After a restart
  /// of the clock its drive comes some seconds after its port, so the app looks again, less and less often, for 100 seconds.
  readWhenThere(wait = 400) {
    clearTimeout(this._driveTimer);
    this._driveTimer = setTimeout(async () => {
      await this.readClockDrive('auto');
      if (this.cfgEd.from === 'unread' && this.appMode() === 'connected' && wait < 30000) this.readWhenThere(wait * 2);
    }, wait);
  }
  async readClockDrive(mode) {
    const here = () => !!(this.session && this.session.S.real);      // the drive of the clock that the app is with
    if (!this.realdev || this._cfgReading || !here()) return;
    this._cfgReading = true;
    try {
      let r = null;
      if (this.bridgeDrive()) {
        r = await this.realdev.readClockVolumeBridge();
      } else if (mode === 'auto' || mode === 'reopen') {
        if (!this.realdev.reopenClockVolume) return;
        let got = null;
        try { got = await this.realdev.reopenClockVolume(mode === 'reopen'); }
        catch (e) {
          // The remembered folder is not (any more) a CLOCK drive: forget it, and in a click go to the picker.
          if (mode !== 'reopen') throw e;
          await this.realdev.forgetClockVolume(); got = 'gone';
        }
        if (got === 'gone') {
          if (mode === 'reopen') { this.setState({ cfgReopen: false, cfgNote: '' }); r = await this.realdev.readClockVolume(); }
          else { this.setState({ cfgReopen: false, cfgNote: 'The drive of last time is not there. Plug in the clock, or pick it again.' }); return; }
        } else if (!got) {
          // Nothing readable without a click. Say whether a click would do (a handle is remembered).
          const has = await this.realdev.hasRememberedVolume();
          if (has !== this.state.cfgReopen) this.setState({ cfgReopen: has });
          if (mode === 'reopen' && !has) r = await this.realdev.readClockVolume();   // gesture is live: the picker
          else return;
        } else r = got;
      } else {
        r = this.realdev.readClockVolume ? await this.realdev.readClockVolume() : await this.realdev.readConfigFile();
      }
      await this.emuReady;                             // it knows the numbers of the modes in SETTINGS.BIN
      if (r && here()) this.adoptClockVolume(r);
    } catch (e) {
      if (e && e.name === 'AbortError') return; // user dismissed the picker
      if (this.session) this.session.log('rx', 'config read failed: ' + ((e && e.message) || e), true);
      this.setState({});
    } finally { this._cfgReading = false; }
  }
  // Where the config.txt of this clock comes from.
  cfgDriveNote() {
    const st = this.state, bi = st.bridgeInfo, via = this._cfgVia, bridge = this.realdev && this.realdev.transport && this.realdev.transport() === 'bridge';
    if (st.cfgNote) return st.cfgNote;
    if (this.bridgeDrive()) return `pccd reads and writes it on ${bi.drive}.`;
    if (bridge && bi && !('drive' in bi)) return 'This pccd cannot read the drive of the clock. Update it, or pick the drive.';
    if (bridge && bi && !bi.drive && !bi.drive_error) return 'The drive of the clock is not mounted on this computer.';
    if (via === 'remembered') return 'Read from the drive that you picked last time.';
    if (st.cfgReopen) return 'One click opens the drive that you picked last time.';
    if (via === 'picker') return 'Read from the drive that you picked.';
    return bridge && bi && bi.drive_error ? 'pccd may not read the drive of the clock. Pick it, and the app reads it.' : 'Pick the drive of the clock, and the app reads it.';
  }
  // The clock's drive was read, by any route. config.txt, with the choices of the clock's own menu that stand
  // (SETTINGS.BIN), is what the clock runs: the editor, the emulator and the controls take it.
  adoptClockVolume(r) {
    const store = r.settings && this.SB ? this.SB.parseSettingsBin(r.settings) : null;
    this._menuOvrParsed = store && store.found ? store : null;
    const menu = this.menuOver(r.text, r.mtime), ovr = this._menuOvr, own = readSettings(running(r.text, menu));
    const was = this.onDisplay(), changed = this._cfgRead && this._cfgRead.text !== r.text;
    this.cfgHandle = r.fh || null; this._cfgVia = r.via || 'picker'; this._cfgRead = { text: r.text, bytewise: r.bytewise, version: r.version || null };
    this.cfgEd.load(r.text, 'clock', menu, true);
    this.fillCfgEditor();
    if (this.realdev && this.realdev.settingsRead) this.realdev.settingsRead(own);
    // The sample file of each firmware has a line for every mode that it knows, and all of them have these. A shorter
    // file says nothing about the firmware. A drive with SETTINGS.BIN is from the current one.
    const modes = new Set([...own.keys()].filter((k) => k.startsWith('mode_')).map((k) => k.toUpperCase()));
    const sample = ['ISO8601_STD', 'ISO_ORDINAL', 'ISO_WEEK', 'UNIX', 'JULIAN_DATE', 'MODIFIED_JD', 'SHOW_OFFSET', 'SHOW_TZ_NAME', 'COUNTDOWN', 'SATVIEW', 'STANDBY', 'TEXT'].every((m) => modes.has('MODE_' + m));
    this._devCaps = sample && !r.settings ? modes : null;
    this.runSettings();
    // The clock has read this file before, unless it changed: a text that was sent since then is still on its display.
    if (!changed && SPECIAL[shown(was)]) this.showAgain({ ...was, currentMode: this.state.currentMode });
    const n = ovr ? ovr.entries.length + ovr.modes.filter((m) => m.known !== false).length : 0;
    const how = r.via === 'bridge' ? 'via pccd' : r.via === 'remembered' ? 'remembered drive' : 'picked';
    if (this.session.log) this.session.log('rx', `[config] ${r.name} (${how}): colon=${this.state.colon} · ${this.enabledModeKeys().length} modes enabled`
      + (n ? ` · ${n} menu choice${n === 1 ? '' : 's'} (SETTINGS.BIN gen ${ovr.gen})` : ''));
    this.setState({ cfgName: r.name, cfgReopen: false, cfgNote: '' });
  }

  // The choices of the clock's own menu that stand over this config.txt, as lines of it: for the editor, and in _menuOvr for
  // the menu panel and MERGE INTO config.txt. `was`: the file that the clock had when its store was read, when this one is newer.
  menuOver(text, mtime, was = text) {
    const name = this.fwModeName(), store = this._menuOvrParsed = this._menuOvrParsed && this.SB.afterChange(this._menuOvrParsed, was, text, name);
    this._menuOvr = store ? this.SB.winningOverrides(store, text, mtime, name) : null;
    return store ? this.SB.menuToConfigLines(store, this._menuOvr, true) : [];
  }

  // ---- flight-recorder archive (pccd /history, else the browser log) ------------------------------
  // The daemon records timing + sky rows continuously; these fetch a decimated slice for the ARCHIVE
  // panels. Real recorded data with its source named, so it may render in any app state (incl. Standby).
  // Without a recorder (Web Serial), the same charts read the browser log's 1-minute tier.
  archSpans() { return { '6h': 21600, '24h': 86400, '7d': 604800, '30d': 2592000, 'all': 0 }; }
  fetchArchive(force) {
    const hi = this.state.bridgeInfo && this.state.bridgeInfo.history;
    if (!hi) return this.fetchArchiveLog(force);
    if (!this.realdev) { this._arch = null; return; }
    const range = this.state.archRange || '24h';
    const fresh = this._arch && this._arch.src === 'pccd' && this._arch.range === range && Date.now() - this._arch.at < 60000;
    if ((fresh && !force) || this._archBusy) return;
    this._archBusy = true;
    const to = Math.floor(Date.now() / 1000);
    const span = this.archSpans()[range];
    const from = span ? to - span : Math.floor(Date.parse(hi.from + 'T00:00:00Z') / 1000);
    Promise.all([
      this.realdev.fetchBridgeHistory({ series: 'timing', from, to, points: 700 }),
      this.realdev.fetchBridgeHistory({ series: 'sky', from, to, points: 400 }),
    ]).then(([t, s]) => {
      this._archBusy = false;
      if (range !== (this.state.archRange || '24h')) { this.fetchArchive(); return; }     // another span was chosen meanwhile
      this._arch = { t, s, range, at: Date.now(), src: 'pccd' };
      this.setState({});
      this.drawChart('archOffset'); this.drawChart('archAux'); this.drawChart('archSky');
    }).catch(() => this.archiveFailed('pccd', range));
  }
  /// The question failed. The charts keep what they have, and without anything they say so. It is asked again in ten seconds.
  archiveFailed(src, range) {
    const had = this._arch && this._arch.src === src && this._arch.range === range ? this._arch : { t: [], s: [], range, src, failed: true };
    this._archBusy = false; this._arch = { ...had, at: Date.now() - 50000 };
    this.setState({}); this.drawCharts();
  }
  // The browser log's 1-minute rollups for the range, bucketed like pccd's /history (700 timing,
  // 400 sky points) so the charts draw the same shape from either source. The log has no chrony
  // offset (that is pccd's), so the timing rows carry drift + temperature only.
  fetchArchiveLog(force) {
    const tl = this.telemetryLog;
    if (!tl) { this._arch = null; this._archLog = null; return; }
    const range = this.state.archRange || '24h';
    const fresh = this._arch && this._arch.src === 'browser' && this._arch.range === range && Date.now() - this._arch.at < 60000;
    if ((fresh && !force) || this._archBusy) return;
    this._archBusy = true;
    const to = Math.floor(Date.now() / 1000), span = this.archSpans()[range];
    tl.minuteSpans().then(async (spans) => {
      const first = spans.length ? Math.min(...spans.map((x) => x.m0)) : to;
      const rows = spans.length ? await tl.minuteRange(span ? to - span : first, to) : [];
      const days = new Set();
      for (const x of spans) for (let d = Math.floor(x.m0 / 86400); d <= Math.floor(x.m1 / 86400); d++) days.add(d);
      this._archLog = { days: days.size, since: spans.length ? new Date(first * 1000).toISOString().slice(0, 10) : '' };
      if (this.state.bridgeInfo && this.state.bridgeInfo.history) { this._archBusy = false; return; }   // pccd arrived meanwhile: its record wins
      this._archBusy = false;
      if (range !== (this.state.archRange || '24h')) { this.fetchArchive(); return; }
      this._arch = { ...this.archFromMinutes(rows, span ? to - span : first, to), range, at: Date.now(), src: 'browser' };
      this.setState({});
      this.drawChart('archAux'); this.drawChart('archSky');
    }).catch((e) => { console.warn('archive (browser log) failed', e); this.archiveFailed('browser', range); });
  }
  archFromMinutes(rows, from, to) {
    const bucket = (n, add, out) => {
      const bw = Math.max(60, (to - from) / n), B = new Map();
      for (const r of rows) {
        const i = Math.floor((r.m + 30 - from) / bw);
        let b = B.get(i); if (!b) { b = { t: from + (i + 0.5) * bw, n: {} }; B.set(i, b); }
        add(b, r);
      }
      return [...B.values()].sort((a, b) => a.t - b.t).map(out).filter(Boolean);
    };
    const acc = (b, k, v) => { if (v != null && Number.isFinite(v)) { b[k] = (b[k] || 0) + v; b.n[k] = (b.n[k] || 0) + 1; } };
    const mean = (b, k) => (b.n[k] ? b[k] / b.n[k] : null);
    const mid = (lo, hi) => (lo != null && hi != null ? (lo + hi) / 2 : null);
    const t = bucket(700, (b, r) => { acc(b, 'ppm', mid(r.ppmMin, r.ppmMax)); acc(b, 'temp', mid(r.tempMin, r.tempMax)); },
      (b) => (b.n.ppm && b.n.temp ? { t: b.t, ppm: mean(b, 'ppm'), temp: mean(b, 'temp') } : null));
    const s = bucket(400, (b, r) => { acc(b, 'cn0', r.cn0); acc(b, 'used', r.sats); },
      (b) => (b.n.cn0 || b.n.used ? { t: b.t, cn0_mean: mean(b, 'cn0'), used: b.n.used ? Math.round(mean(b, 'used')) : null } : null));
    return { t, s };
  }
  // ---- extended satellite trails --------------------------------------------------------------------
  // TRAIL windows over 90 minutes in a simulation: the way of each satellite over the whole window, from its orbit.
  // Kept for one step of the trail, so that it is not computed for each frame. null for a clock and for short windows.
  simTrails(winSec) {
    if (this.appMode() !== 'simulation' || this._reviewing || winSec <= 5400) return null;
    const obs = this.session.S.obs;
    const key = winSec + '|' + obs.lat.toFixed(3) + ',' + obs.lon.toFixed(3);
    const now = Date.now();
    const stepMs = Math.max(30, Math.min(120, Math.round(winSec / 500))) * 1000;
    if (this._simTrail && this._simTrail.key === key && (now - this._simTrail.at) < stepMs) return this._simTrail;
    const { trails, gtrails } = this.emu.tracks(winSec);
    this._simTrail = { key, at: now, trails, gtrails };
    return this._simTrail;
  }
  // A CONNECTED clock's trails come from the flight recorder: pccd logs every satellite's az/el once a
  // minute whether or not a tab is open, so the TRAIL window reaches back past this tab's connect. Rows
  // come from /history?series=sats (one per bucket); this tab's live buffer is joined on for the newest
  // minutes. Refetched at most once a minute. null without a recorder, from a pccd older than the series,
  // or until the first reply lands (the live buffer draws meanwhile).
  // REVIEW over pccd's stream: past the replay's 45 min, the same rows end at the playhead (refetched
  // once it moves a twentieth of the window), and the replayed lines join on for the newest part.
  archTrails(winSec) {
    const S = this.session.S, hi = this.state.bridgeInfo && this.state.bridgeInfo.history;
    if (!hi || !this.realdev || this._archTrailNone) return null;
    const rv = this._reviewing;
    if (rv ? !(this._replay && this._replay.kind === 'pccd' && winSec > REPLAY_REACH_S) : !S.real) return null;
    const end = rv ? Math.floor(this._review.playT) : null;
    const c = this._archTrail, now = Date.now();
    const fits = c && c.win === winSec && (rv ? c.end != null : c.end == null);
    const stale = !fits || (rv ? Math.abs(c.end - end) >= Math.max(60, winSec / 20) : now - c.at >= 60000);
    if (!this._archTrailBusy && now >= (this._archTrailRetryAt || 0) && stale) this.fetchArchTrails(winSec, end);
    if (!fits) return null;
    // Ground points need the clock's position, which pccd's rows don't carry: take the observer the live
    // fix set, and redo them when it moves (right after connect it can still be the default).
    const known = this.placeShown().lat != null, obsKey = known && S.obs.lat.toFixed(3) + ',' + S.obs.lon.toFixed(3);
    if (c.obsKey !== obsKey) { c.gtrails = known ? this.archGround(c.trails, S.obs) : new Map(); c.obsKey = obsKey; c.merged = null; }
    if (!c.merged || now - c.mergedAt >= 5000) { c.merged = this.joinLiveTrails(c); c.mergedAt = now; }
    return c.merged;
  }
  fetchArchTrails(winSec, end = null) {
    this._archTrailBusy = true;
    const to = end != null ? end : Math.floor(Date.now() / 1000);
    const points = Math.min(720, Math.ceil(winSec / 60)), step = winSec / points;
    this.realdev.fetchBridgeHistory({ series: 'sats', from: to - winSec, to, points }).then((rows) => {
      this._archTrailBusy = false;
      if (rows.length && !('sats' in rows[0])) { this._archTrailNone = true; return; }   // pccd < 0.7 answers with the timing series
      const trails = new Map();
      for (const { key, ...point } of recordedSats(rows)) pushTo(trails, key, { ...point, step });
      if ((end != null) !== !!this._reviewing) return;   // REVIEW began or ended while this was in flight
      this._archTrail = { win: winSec, end, at: Date.now(), trails, gtrails: null, obsKey: null, merged: null, mergedAt: 0 };
      this.drawChart('sky'); this.drawChart('globe'); this.drawChart('map');
    }).catch(() => { this._archTrailBusy = false; this._archTrailRetryAt = Date.now() + 60000; });
  }
  archGround(trails, obs) {
    const gtrails = new Map();
    for (const [key, tr] of trails) {
      const g = [];
      for (const p of tr) {
        const sp = groundPoint(key, p.az, p.el, obs);
        if (sp) g.push({ lat: sp.lat, lon: sp.lon, t: p.t, step: p.step });
      }
      if (g.length) gtrails.set(key, g);
    }
    return gtrails;
  }
  // The live points, and the recorded ones where those have a gap: the live ones are denser (30 s) and go up to
  // the present second, where the recorder can be a minute behind.
  joinLiveTrails(c) {
    const S = this.session.S;
    return { trails: filledEach(S.trails, c.trails), gtrails: filledEach(S.gtrails, c.gtrails) };
  }
  setTrailAge(s) {
    this._simTrail = null;
    // The span moves every layer that reads it (trails, heatmap, ground tracks) and nothing else: the
    // HEATMAP stays exactly as you left it. (It used to switch itself on past 90 min — confusing.)
    this.setState({ skyTrailAge: s }, () => { this.drawChart('sky'); this.drawChart('globe'); this.drawChart('map'); });
  }

  // ---- SIGNAL PATH — the pccd prefilter explainer -------------------------------------------------
  // Runs the REAL prefilter (prefilter.mjs, a verified port of pccd.c pf_push) over a clearly-labelled
  // MODEL stream. Model params (seed, calibrated jitter) rebuild the stream; filter knobs re-run the
  // filter on the SAME stream so a drag shows the filter's effect, not fresh noise.
  spEnsureStream() {
    const sp = this.state.sp;
    // 'real': this clock's samples before the gate, from pccd (GET /raw), 16 at least. 'model': made up, in a simulation only.
    if (sp.source === 'none') { this._spStream = null; this._spPf = null; this._spStreamKey = 'none'; return; }
    const useReal = sp.source === 'real' && this._spRaw && this._spRaw.length >= 16;
    if (sp.source === 'real' && !useReal) { this._spStream = null; this._spPf = null; this._spStreamKey = null; return; }
    const key = useReal ? 'real:' + this._spRawStamp : 'model:' + sp.seed;
    if (this._spStreamKey === key && this._spStream) return;   // unchanged — keep the stream + sweep position
    // ±10 µs is what USB does to a pulse on a usual computer; now and then one comes 12 times as late.
    this._spStream = useReal ? this._spRaw : modelStream({ n: 480, coreSigmaUs: 10, outlierRate: 0.035, outlierMagUs: 120, driftUs: 6, seed: sp.seed });
    this._spStreamKey = key;
    this._spNow = this._spStream.length - 1;   // default = the COMPLETE frame; spKick rewinds to 16 to animate
  }
  spCompute() {
    this.spEnsureStream();
    if (!this._spStream) { this._spPf = null; return null; }
    const sp = this.state.sp;
    this._spPf = runPrefilter(this._spStream, { window: sp.window, group: sp.group, k: sp.K, floorUs: sp.floorUs });
    return this._spPf;
  }
  // Fetch this clock's pre-gate raw samples from the bridge (GET /raw). `auto` = triggered by the
  // room-enter auto-select (don't fall back to MODEL on a transient fetch error).
  spFetchRaw() {
    const hi = this.state.bridgeInfo;
    if (!this.realdev || !hi || !(hi.raw > 0)) return;
    if (this._spRawBusy) return;
    this._spRawBusy = true;
    this.realdev.fetchBridgeRaw(600).then((rows) => {
      this._spRawBusy = false;
      this._spRaw = rows; this._spRawStamp = Date.now();
      if (this.state.sp.source === 'real') { this._spStreamKey = null; this._spSwept = false; this.spCompute(); this.drawChart('signalPath'); this.spKick(); this.setState({}); }
    }).catch(() => { this._spRawBusy = false; });   // no fallback: sample data never stands in for a real clock
  }
  // The source follows the app's state: a connected clock's samples when pccd has them, made-up ones in a simulation, and
  // none otherwise. A recording holds none either. Coming back to the room after a minute reads them again.
  spSyncSource() {
    const mode = this._reviewing ? 'review' : this.appMode(), now = Date.now(), back = now - (this._spShown || 0) > 5000;
    this._spShown = now;
    const eff = (mode === 'connected' && this.state.bridgeInfo && this.state.bridgeInfo.raw >= 16 && !this.computerOut()) ? 'real'
      : (mode === 'simulation' ? 'model' : 'none');
    if (this.state.sp.source === eff) { if (eff === 'real' && back && now - (this._spRawStamp || 0) > 60000) this.spFetchRaw(); return; }
    this.setState({ sp: Object.assign({}, this.state.sp, { source: eff }) });
    this._spStreamKey = null; this._spSwept = false;
    if (eff === 'real') { this._spRaw = null; this.spFetchRaw(); }
    this.spCompute(); this.drawChart('signalPath'); this.spKick();
  }
  spKick() {
    // The COMPLETE frame is always shown by default (_spNow=479). This runs the ONE-TIME fill sweep as
    // an enhancement, but only while actually viewing TIMING and only if it can animate — so a hidden
    // tab / reduced-motion never gets stuck mid-fill, and the per-tick timing hook can't restart it
    // (the _spSwept latch). A new sample clears the latch.
    if (this._spRAF || !this.els.signalPath) return;
    if (this.state.section !== 'timing') return;        // don't consume the intro while mounted off-room (boot)
    if (this._spSwept) return;                           // one-time intro already ran this view
    if (this.reduced || !this.canAnimate()) { this._spSwept = true; this.drawChart('signalPath'); return; }
    this._spNow = 16;   // rewind to the gate-arm point and climb — the pretty intro
    const tick = () => {
      this._spRAF = null;
      if (!this.els.signalPath || this.state.section !== 'timing') { this._spNow = this._spPf ? this._spPf.perSample.length - 1 : 479; this._spSwept = true; return; }
      if (!this.canAnimate()) { this._spNow = this._spPf ? this._spPf.perSample.length - 1 : 479; this._spSwept = true; this.drawChart('signalPath'); return; }
      const pf = this._spPf; if (!pf) { this._spNow = 479; this._spSwept = true; return; }
      const full = pf.perSample.length - 1;
      this._spNow = Math.min(full, this._spNow + 3);   // ~accelerated fill
      this.drawChart('signalPath');
      if (this._spNow < full) this._spRAF = requestAnimationFrame(tick);   // stop once filled
      else this._spSwept = true;                        // one-time sweep complete — the tick loop won't restart it
    };
    this._spRAF = requestAnimationFrame(tick);
  }
  spSet(key, v) {
    // filter knobs re-run the filter on the same stream (sweep position preserved); seed/reset rebuild
    const sp = Object.assign({}, this.state.sp, { [key]: v });
    this.setState({ sp });
    if (key === 'corrRatio') { this.setState({}); return; }   // downstream-only: no pf change, just the emit line
    this.spCompute();
    this.drawChart('signalPath');
    this.setState({});   // refresh tiles + config well
  }
  spReset() { this.setState({ sp: Object.assign({}, this.state.sp, { K: PF_REC.k, window: PF_REC.window, group: PF_REC.group, floorUs: PF_REC.floorUs, corrRatio: PF_REC.corrRatio }) }); this.spCompute(); this.drawChart('signalPath'); this.setState({}); }
  spReseed() { const s = ((this.state.sp.seed * 1103515245 + 12345) >>> 0) & 0x7fffffff; this.setState({ sp: Object.assign({}, this.state.sp, { seed: s }) }); this._spStream = null; this._spSwept = false; this.spCompute(); this.spKick(); this.setState({}); }
  spAtRec() { const sp = this.state.sp; return sp.K === PF_REC.k && sp.window === PF_REC.window && sp.group === PF_REC.group && sp.floorUs === PF_REC.floorUs && sp.corrRatio === PF_REC.corrRatio; }
  spConfigText() {
    const sp = this.state.sp;
    const head = this.spAtRec() ? '# recommended configuration'
      : '# NON-DEFAULT · differs from the shipped build · rebuild pccd to use';
    return head + '\n' +
      '# in pccd.c: PF_WIN ' + sp.window + ', PF_AGG ' + sp.group + ', gate ' + sp.K.toFixed(1) + ' σ, floor ' + sp.floorUs + ' µs\n' +
      'refclock SOCK /var/run/chrony.pcc.sock refid PCC precision 1e-4 poll ' + PF_REC.poll + ' filter ' + PF_REC.filter + ' prefer\n' +
      'corrtimeratio ' + sp.corrRatio;
  }
  rvSignalPath() {
    if (!this._spPf) this.spCompute();
    const sp = this.state.sp, pf = this._spPf, st = pf && pf.stats, real = sp.source === 'real', bi = this.state.bridgeInfo, out = this.computerOut();
    // The gate at the last pulse: K times the spread of the pulses before it, but never less than the floor allows.
    const last = pf && pf.perSample.findLast((p) => p.gated), floored = last && last.sigma <= sp.floorUs + 1e-9;
    const clock = (p) => new Date(p.t * 1000).toISOString().slice(11, 16);
    const via = !!(this.realdev && this.realdev.transport && this.realdev.transport() === 'bridge');
    const knob = (k, key, name, [min, max], step, digits, note) => {
      const rec = PF_REC[k], val = sp[key];
      return { k, name, min, max, step, val: val.toFixed(digits), note, atRec: val === rec, state: val === rec ? '' : 'warn', recVal: 'Use ' + rec.toFixed(digits), recName: `Set ${name} to the recommended ${rec.toFixed(digits)}`,
        set: (e) => this.spSet(key, +e.target.value), rec: () => this.spSet(key, rec) };
    };
    return {
      spOn: !!pf, spAbsent: !pf, spAtRec: this.spAtRec(),
      spChip: pf ? (real ? 'THIS CLOCK' : 'SIMULATED PULSES') : real ? 'LOADING' : 'NO SOURCE',
      spState: pf ? (real ? 'live' : 'sim') : 'absent',
      spAbsentMsg: real ? 'Reading the raw samples from pccd.' : this._reviewing ? 'A recording holds no raw samples.'
        : this.appMode() !== 'connected' ? 'Connect through pccd, or start a simulation.'
        : out ? `This computer is ${out} out. Set its time: pccd then uses the pulses again.`
        : via ? `pccd collects raw samples. It has ${(bi && bi.raw) || 0} of the 16 that the filter needs.` : 'Web Serial gives no raw samples. Connect through pccd.',
      spRack: st ? [
        { k: 'Raw, RMS', v: num(st.rawRms, 1), u: 'µs', s: st.total + ' PULSES' },
        { k: 'Filtered, RMS', v: num(st.cleanRms, 1), u: 'µs', s: st.groupsOut + ' MEANS' },
        { k: 'Reduction', v: st.reduction ? '×' + st.reduction.toFixed(1) : '—', u: '', s: `√${sp.group} GIVES ×${Math.sqrt(sp.group).toFixed(2)}` },
        { k: 'Rejected', v: String(st.rejected), u: '', s: st.kept + ' KEPT' },
        { k: 'Rate', v: '1', u: 'per ' + sp.group + ' pulses', s: 'ONE TRIMMED MEAN' },
        { k: 'Gate', v: last ? '±' + Math.round(sp.K * last.sigma) : '—', u: 'µs', s: floored ? `AT THE FLOOR OF ${sp.floorUs} µs` : 'FROM THE MEDIAN' },
      ] : [],
      spCaption: !pf ? '' : real ? `Raw offsets from ${clock(pf.perSample[0])} to ${clock(pf.perSample.at(-1))} UTC, filtered as pccd does it.` : 'Made-up offsets, filtered as pccd does it.',
      spRefreshLabel: real ? 'Refresh' : 'New sample',
      onSpRefresh: () => (real ? this.spFetchRaw() : this.spReseed()),
      spKnobs: [
        knob('k', 'K', 'GATE, × σ', PF_RANGE.k, 0.1, 1, 'Smaller drops good pulses, larger lets outliers in.'),
        knob('window', 'window', 'WINDOW, PULSES', PF_RANGE.window, 8, 0, 'The median and the spread are those of the last pulses.'),
        knob('group', 'group', 'GROUP, PULSES', PF_RANGE.group, 2, 0, 'Each mean is of so many pulses.'),
        knob('floorUs', 'floorUs', 'FLOOR OF σ, µs', PF_RANGE.floorUs, 1, 0, 'The gate gets no narrower than this allows.'),
        knob('corrRatio', 'corrRatio', 'corrtimeratio', PF_RANGE.corrRatio, 1, 0, 'After the filter: larger, and chrony corrects more slowly.'),
      ],
      spConfig: this.spConfigText(),
      spCopy: this.copyName('sp'), onSpCopy: () => this.copy('sp', this.spConfigText() + '\n'),
      onSpReset: () => this.spReset(),
    };
  }
  setArchRange(r) { this.setState({ archRange: r }); this._arch = null; this.fetchArchive(); }
  // Repaint whichever GROUND TRACK projection is live (the other canvas is unmounted; its draw
  // no-ops on the zero-size guard, so calling both would be harmless — this just names the intent).
  drawGround() { this.drawChart(this.state.groundProj === 'flat' ? 'map' : 'globe'); }
  // DATALINK: sets a Timex Datalink watch. The page shows the bytes, what the watch makes of them, and their light.
  watchPackets() {
    const at = this.emu ? this.emu.state().now * 1000 : Date.now();
    return DL.packets(this.state.watch, new Date(at + this.zoneNow(at).offset * 1000));
  }
  rvDatalink() {
    const st = this.state, w = st.watch, list = this.DATALINK_SHOW && st.section === 'datalink' ? this.watchPackets() : [], bytes = list.flat();
    const set = (patch) => () => this.setState({ watch: { ...this.state.watch, ...patch } }), turn = (k) => () => set({ [k]: !this.state.watch[k] })(), typed = (k) => (e) => set({ [k]: e.target.value })();
    const { time: t, alarms: [a], sound: s } = decodeWatch(bytes), two = (n) => String(n).padStart(2, '0'), onOff = (b) => (b ? 'on' : 'off'), row = (k, v) => ({ k, v: v || 'not sent', st: v ? '' : 'absent' });
    const sending = st.flashed != null, minutes = Math.round(bytes.length * 16 * DL.EVERY / 60000);
    return {
      ...Object.fromEntries(Object.entries(w).map(([k, v]) => ['dl_' + k, v])), dlH12: !w.h24, dlNoTime: !w.time, dlNoAlarm: !w.alarm, dlNoSounds: !w.sounds,
      onDlTime: turn('time'), onDlH12: set({ h24: false }), onDlH24: set({ h24: true }), onDlDate: typed('date'), onDlZone: typed('zone'),
      onDlAlarm: turn('alarm'), onDlAt: (e) => { if (e.target.value) typed('at')(e); }, onDlLabel: typed('label'), onDlAudible: turn('audible'), onDlSounds: turn('sounds'), onDlChime: turn('chime'), onDlBeep: turn('beep'),
      dlStored: [row('Time', t && `${two(t.hour)}:${two(t.min)}:${two(t.sec)}, ${t.is24h ? '24 h' : '12 h'}`), row('Date', t && `${t.year}-${two(t.month)}-${two(t.day)}`), row('Zone', t && t.name.toUpperCase()),
        row('Alarm', a && `${two(a.hour)}:${two(a.min)} ${a.message.toUpperCase()}${a.audible ? '' : ', silent'}`), row('Hourly chime', s && onOff(s.hourlyChime)), row('Button beep', s && onOff(s.buttonBeep))],
      dlSize: many(bytes.length, 'byte'), dlBytes: list.map(DL.line).join('\n'), dlTakes: `Timex's own adapter takes ${num(DL.seconds(list), 0)} s for them.`,
      dlMax: bytes.length || 1, dlSent: st.flashed || 0, dlFlashSays: sending ? `${st.flashed} of ${many(bytes.length, 'byte')}` : 'Off', dlFlashSt: sending ? 'live' : '',
      dlFlashName: sending ? 'Stop' : 'Show the flashes', onDlFlash: () => (this._stopFlash ? this.endFlash() : this.startFlash()),
      dlFlashNote: `The panel flashes fast, for about ${many(minutes, 'minute')}. This is a preview: a watch cannot read it from a screen.`,
    };
  }
  startFlash() {
    const el = this.els.light, paint = (on) => { const c = el && el.getContext('2d'); if (c) { c.fillStyle = on ? '#fff' : '#000'; c.fillRect(0, 0, el.width, el.height); } };
    this._stopFlash = DL.flash(this.watchPackets().flat(), { on: paint, sent: (n) => this.setState({ flashed: n }), done: () => this.endFlash() });
    if (navigator.wakeLock) navigator.wakeLock.request('screen').then((lock) => { if (this._stopFlash) this._awake = lock; else lock.release(); }, () => {});
    this.setState({ flashed: 0 });
  }
  endFlash() {
    if (!this._stopFlash) return;
    this._stopFlash(); this._stopFlash = null;
    if (this._awake) { this._awake.release(); this._awake = null; }
    this.setState({ flashed: null }, () => this.drawCharts());
  }

  rvArchive() {
    const hi = this.state.bridgeInfo && this.state.bridgeInfo.history, range = this.state.archRange || '24h';
    const lg = !hi && this._archLog, logOn = !!(lg && lg.days > 0), tl = this.telemetryLog;      // archLog is null until the log was read once
    const days = (n) => many(n, 'day');
    const keeps = !tl || !tl.retention ? '' : tl.retention >= 3650 * 86400 ? ' It keeps all of them.' : ` It keeps ${days(Math.round(tl.retention / 86400))}.`;
    const reading = this._arch && this._arch.src === (hi ? 'pccd' : 'browser') ? '' : ' Reading…';
    // The recordings are of the real clock, so a simulation does not show them.
    const sim = this.appMode() === 'simulation' && !this._reviewing;
    return {
      archShown: !sim && (!!hi || logOn), archAbsent: sim || (!hi && !!lg && !logOn),
      archOffOn: !!hi,                      // the offset is pccd's; the browser log has none
      archTimTitle: hi ? 'Recorded offset to GPS time' : 'Recorded drift and temperature',
      archTimNote: hi ? 'Above: offset of this computer, as chrony gets it. Band: least and most.' : 'One mean for each minute.',
      archAbsentMsg: sim ? 'The recordings are of the real clock. End the simulation to see them.'
        : tl && tl.enabled ? 'No recording yet. Connect the clock to start the browser log.' : 'Nothing records. Turn on the browser log in EXPORT, or connect through pccd.',
      archCaption: (hi ? `pccd has ${days(hi.days)}${hi.bytes ? ', ' + this.fmtBytes(hi.bytes) : ''}${hi.from ? ', since ' + hi.from : ''}.${hi.retain ? ` It keeps ${days(hi.retain)}.` : ''}`
        : logOn ? `The browser log has ${days(lg.days)}${lg.since ? ', since ' + lg.since : ''}.${keeps}` : '') + (hi || logOn ? reading : ''),
      archRanges: [['6h', '6 h'], ['24h', '24 h'], ['7d', '7 d'], ['30d', '30 d'], ['all', 'All']].map(([k, name]) => ({ k, name, on: k === range, pick: () => this.setArchRange(k) })),
    };
  }

  // Is a release tag (e.g. "pccd-v0.4.1") newer than the running pccd version (e.g. "0.4+abc123")?
  // Compares MAJOR.MINOR.PATCH, ignoring the "pccd-v" prefix and any "+githash" suffix on either side.
  // The patch field is REQUIRED: on major.minor alone, 0.4.1 read as equal to 0.4, so a patch release
  // never surfaced an UPDATE NOW button (and pccd's own ver_cmp refused it as "already current").
  // A missing field is 0, so "0.4" === "0.4.0" and 0.4.1 correctly beats it.
  verNewer(cur, tag) {
    const num = (s) => { const m = String(s).match(/(\d+)\.(\d+)(?:\.(\d+))?/); return m ? [+m[1], +m[2], +(m[3] || 0)] : [0, 0, 0]; };
    const a = num(cur), b = num(tag);
    for (let i = 0; i < 3; i++) if (b[i] !== a[i]) return b[i] > a[i];
    return false;
  }

  // Check GitHub for a newer pccd release and set the panel state. Called once automatically when a
  // bridge is first detected (manual=false, silent on failure) and by the panel's CHECK button
  // (manual=true, surfaces failures). Sets this._pccdNewerTag so UPDATE NOW only shows when relevant.
  checkPccdUpdate(manual) {
    const bi = this.state.bridgeInfo;
    if (!bi) return;
    if (manual) { this._pccdUpd = { s: 'Asking GitHub…' }; this.setState({}); }
    fetch('https://api.github.com/repos/peterlewis/pcc/releases/latest', { headers: { Accept: 'application/vnd.github+json' } })
      .then((r) => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
      .then((j) => {
        const tag = j.tag_name || '';
        const newer = this.verNewer(bi.version || '', tag);
        this._pccdNewerTag = newer ? tag : null;
        this._pccdUpd = !tag ? { s: 'GitHub names no version.', st: 'warn' }
          : !newer ? { s: 'Up to date: ' + tag, st: 'live' }
          : { s: 'New: ' + tag, st: 'warn' };
        this.setState({});
      })
      .catch(() => { if (manual) { this._pccdUpd = { s: 'No answer from GitHub.', st: 'warn' }; this.setState({}); } });
  }

  // Ask the running pccd to download the latest release, verify it, and relaunch itself. Streams the
  // daemon's progress into the panel, then re-probes /health until the new version answers.
  runPccdUpdate() {
    if (!this.realdev || this._pccdUpdating) return;   // in-flight guard: no double-start, no queued 2nd download
    this._pccdUpdating = true;                          // also: freezes probeBridge + suppresses the RX watchdog
    const oldV = (this.state.bridgeInfo || {}).version || '';
    const want = this._pccdNewerTag;
    this._pccdUpd = { s: 'Starting…' };
    this.setState({});
    this.realdev.updateBridge((line) => {
      this._pccdUpd = { s: line, st: line.startsWith('error') && 'warn' };
      this.setState({});
    }).then((res) => {
      if (res.msg === 'already up to date') { this._pccdUpdating = false; this._pccdNewerTag = null; this._pccdUpd = { s: 'Up to date.', st: 'live' }; this.setState({}); return; }
      // /health after reconnect is the GROUND TRUTH. The daemon re-execs itself to swap the binary, which
      // KILLS the WebSocket — so a dropped bridge (ws error/close) is the signature of a SUCCESSFUL relaunch,
      // not a failure. An explicit daemon 'error…' instead means it stayed up on the old binary. So verify by
      // OUTCOME (did the version bump?) rather than trusting a handshake that execv cuts off. This fixes the
      // false "UPDATE FAILED — BRIDGE NOT REACHABLE" reported when the update had actually succeeded.
      const failMsg = res.ok ? null : String(res.msg || '');
      this._pccdUpd = { s: res.ok ? 'Updated. Connecting again…' : 'Looking for the new version…' };
      this.setState({});
      let tries = 0, lastJ = null;
      const rc = setInterval(() => {
        tries += 1;
        this.realdev.detectBridge().then((j) => {
          if (j) lastJ = j;
          if (j && this.verNewer(oldV, j.version || '')) {
            // SUCCESS — a NEWER version answering is the ONLY trustworthy signal. `pccd --update` downloads
            // the tarball on its single thread, which stalls this WebSocket, so an old-version or unreachable
            // /health mid-flight is NOT failure (the daemon may still be downloading or relaunching). Never
            // conclude from a transient reply — only from a version bump here, or the timeout below.
            clearInterval(rc); this._pccdUpdating = false; this._pccdNewerTag = null;
            this.setState({ bridgeInfo: j });
            this._pccdUpd = { s: 'Updated to v' + (j.version || '?'), st: 'live' };
            if (this.state.linkLost) { this._tries = 0; this.keepConnected(j); }   // back to the clock at once
            this.setState({});
          } else if (tries > 40) {
            // ~28 s with no newer version — long enough to cover a blocking download + relaunch. Report by
            // what we ACTUALLY last saw, not by the (expected) mid-flight ws drop.
            clearInterval(rc); this._pccdUpdating = false;
            if (lastJ) this.setState({ bridgeInfo: lastJ });
            if (failMsg && failMsg.startsWith('error')) {
              this._pccdNewerTag = want;
              this._pccdUpd = { s: 'Not updated: ' + failMsg, st: 'warn' };
            } else if (lastJ && !this.verNewer(oldV, lastJ.version || '')) {
              this._pccdNewerTag = want;   // daemon stayed on the old binary → let them retry
              this._pccdUpd = { s: 'Still v' + (lastJ.version || '?') + '. Try again.', st: 'warn' };
            } else {
              this._pccdUpd = { s: 'pccd does not answer. Load this page again.', st: 'warn' };
            }
            this.setState({});
          }
          // else: old-version or unreachable /health before the timeout → keep polling; the relaunch may lag.
        }).catch(() => {});
      }, 700);
    });
  }

  // Stale-tab check: the page bakes its build stamp (window.__PCC_BUILT, injected by build.mjs) and
  // the SERVED build-info.json carries the current one. When they differ, the files under this tab
  // have moved (pccd REFRESH APP, or a Pages deploy) and the running JS is old — surface the header
  // RELOAD chip. Dev serving of raw web/ has no baked stamp, so the check stays off there. One-way
  // latch: once stale, always stale until the reload actually happens.
  checkAppStale() {
    if (!window.__PCC_BUILT || this.state.appStale) return;
    fetch('build-info.json?ts=' + Date.now(), { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((bi) => {
        if (bi && bi.builtAt && bi.builtAt !== window.__PCC_BUILT) this.setState({ appStale: true });
      }).catch(() => {});   // offline / file:// — nothing to compare, stay quiet
  }

  // Identify the served web app by its manifest hash (exactly what pccd's refresh compares) and say whether
  // it matches the latest on Pages. GitHub Pages is CORS-open, so the compare runs client-side. Sets
  // this._appId (the running app's short id) and this._pccdWeb (up to date, or a newer one is there).
  checkAppFromPages() {
    if (!(window.crypto && crypto.subtle)) return;   // needs a secure context (localhost / https — both are)
    const digest12 = async (text) => {
      const b = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
      return [...new Uint8Array(b)].slice(0, 6).map((x) => x.toString(16).padStart(2, '0')).join('');
    };
    Promise.all([
      fetch('app-manifest.sha256', { cache: 'no-store' }).then((r) => (r.ok ? r.text() : null)).catch(() => null),
      fetch('https://pcc.ptrl.ws/app-manifest.sha256', { cache: 'no-store' }).then((r) => (r.ok ? r.text() : null)).catch(() => null),
    ]).then(async ([mineTxt, pagesTxt]) => {
      if (!mineTxt) return;                          // served app carries no manifest (pre-0.6 build) → show nothing
      this._appId = await digest12(mineTxt);
      if (pagesTxt) {
        const latest = await digest12(pagesTxt);
        this._pccdWeb = (this._appId === latest)
          ? { s: 'The app is up to date.', st: 'live' }
          : { s: 'A newer app is on pcc.ptrl.ws.', st: 'warn' };
      }
      this.setState({});
    }).catch(() => {});
  }

  // Ask pccd to pull the latest web app from Pages (verified) and swap its served overlay — no relaunch,
  // so the bridge stays up. On success the served files changed; reload to load them. Web-only fixes reach
  // the locally-installed daemon this way BETWEEN releases (daemon features still need a real release).
  refreshPccdApp() {
    if (!this.realdev || this._pccdWebBusy) return;
    this._pccdWebBusy = true;
    this._pccdWeb = { s: 'Starting…' }; this.setState({});
    this.realdev.refreshBridgeApp((line) => {
      this._pccdWeb = { s: line, st: line.startsWith('error') && 'warn' };
      this.setState({});
    }).then((res) => {
      this._pccdWebBusy = false;
      if (res.ok && res.msg === 'done') {
        this._pccdWeb = { s: 'Updated. The page loads again…', st: 'live' }; this.setState({});
        setTimeout(() => { try { location.reload(); } catch (e) { /* ignore */ } }, 1200);
      } else if (res.ok) {
        this._pccdWeb = { s: 'The app is up to date.', st: 'live' }; this.setState({});
      } else {
        this._pccdWeb = { s: 'Not updated: ' + String(res.msg || ''), st: 'warn' }; this.setState({});
      }
    });
  }

  // UPDATES: what firmware the emulator of this app is (version + exact
  // clock4 commit the WASM was compiled from — build.mjs writes build-info.json), the tz data
  // shipped alongside, and a user-triggered GitHub check of the rollup branch head.
  rvFirmware() {
    const bi = this.buildInfo, bri = this.state.bridgeInfo, kb = (b) => (b >= 1048576 ? (b / 1048576).toFixed(1) + ' MB' : Math.round(b / 1024) + ' KB');
    const fw = this._fwUpd || {}, pu = this._pccdUpd || {}, pw = this._pccdWeb || {};
    const row = (k, v) => ({ k, v: v || '—', st: v ? false : 'absent' });
    // The command runs on the computer of pccd. Without a platform in its answer the shell there finds the right file.
    const asset = (bri && bri.platform) || '$(uname -s | grep -qi darwin && echo macos-universal || echo linux-$(uname -m))';
    return {
      fwRows: [
        row('Clock', bi && bi.version), row('Date board', bi && String(bi.dateVersion || '').replace(/^Version\s*/i, '').trim()),
        row('Source', bi && `clock4 ${bi.fwSha.slice(0, 7)}, ${bi.fwBranch}`), row('Built', bi && bi.builtAt + (bi.emcc ? ', emcc ' + bi.emcc : '')),
        row('Reference checks passed', bi && bi.checks && bi.checks.toLocaleString('en-GB')),
        row('Time zones', bi && bi.tzrules && 'rules ' + kb(bi.tzrules) + (bi.tzmap ? ', map ' + kb(bi.tzmap) : '')),
      ],
      fwUpdState: fw.s || '', fwUpdSt: fw.st || false,
      onFwCheck: () => {
        const say = (s, st) => { this._fwUpd = { s, st }; this.setState({}); };
        say('Asking GitHub…');
        fetch('https://api.github.com/repos/peterlewis/clock4/commits/rollup', { headers: { Accept: 'application/vnd.github+json' } })
          .then((r) => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
          .then((j) => {
            const sha = j.sha || '', date = String(((j.commit || {}).committer || {}).date || '').slice(0, 10), head = sha.slice(0, 7) + (date && ` of ${date}`);
            if (!sha) say('GitHub names no version.', 'warn');
            else if (!bi) say('The newest is ' + head + '. This copy of the app has no record of its own.');
            else if (bi.fwSha === sha) say('Up to date: ' + head, 'live');
            else say('New: ' + head, 'warn');
          })
          .catch(() => say('No answer from GitHub.', 'warn'));
      },
      // pccd, when it runs here.
      pccdShown: !!bri, pccdAway: !bri, onGoConnect: () => this.go('connect'),
      pccdRows: bri ? [row('Version', bri.version), row('Made for', bri.platform), row('App', this._appId && (bi && bi.builtAt ? bi.builtAt + ', ' : '') + '#' + this._appId)] : [],
      pccdUpdState: pu.s || '', pccdUpdSt: pu.st || false,
      pccdCanUpdate: !!(bri && bri.updatable && this._pccdNewerTag && !this._pccdUpdating),   // not while one is on its way
      pccdShowManual: !!(bri && !bri.updatable && this._pccdNewerTag),
      pccdCmd: 'curl -L https://github.com/peterlewis/pcc/releases/latest/download/pccd-' + asset + '.tar.gz | tar xz && cd pcc && ./pccd',
      copyCmd: this.copyName('cmd'), onCopyCmd: () => this.copy('cmd', this.renderVals().pccdCmd + '\n'),
      onPccdCheck: () => this.checkPccdUpdate(true),
      onPccdUpdate: () => this.runPccdUpdate(),
      // The newest app from pcc.ptrl.ws between two releases (pccd 0.6 and later).
      pccdCanWeb: !!(bri && bri.webrefresh && !this._pccdWebBusy),
      pccdWebState: pw.s || '', pccdWebSt: pw.st || false,
      onPccdWebRefresh: () => this.refreshPccdApp(),
    };
  }

  rvExport() {
    const rv = !!this._reviewing, now = this.session && this.session.S, S = (!rv && now && now.ended) || now, had = !!(S && (S.source || rv));
    const fixes = had ? S.posHist.length : 0, lines = had ? S.nmeaLog.filter((l) => l.dir === 'rx' && l.text[0] === '$').length : 0;
    let way = 0; if (had) for (const t of S.trails.values()) way += t.length;
    // One source in each file, and its name says which: pcc-clock, pcc-simulation or pcc-recording.
    const file = (name, says, size, n, end, type, make) => ({ k: name, name, says, size, off: !n, label: `Download ${name} of this session`, save: () => this.dl('pcc-' + (rv ? 'recording' : S.source) + end, type, this.session[make](S)) });
    return {
      sesItems: [
        file('POSITION CSV', 'Place, height, DOP and type of each fix', fixes ? `${many(fixes, 'row')}, ${Math.max(1, Math.round(fixes * 0.1))} KB` : '', fixes, '.csv', 'text/csv', 'toCSV'),
        file('SESSION JSON', 'Place, satellites and pulses, for a program', '', had, '.json', 'application/json', 'toJSON'),
        file('TRACK GPX', 'One point every 5 s, for a map', fixes ? many(Math.ceil(fixes / 5), 'point') : '', fixes, '.gpx', 'application/gpx+xml', 'toGPX'),
        file('SATELLITES CSV', 'Where each satellite was, and its signal, every 30 s', way ? many(way, 'point') : '', way, '-sats.csv', 'text/csv', 'toSatCSV'),
        file('NMEA', 'The last lines, as received', lines ? many(lines, 'line') : '', lines, '.nmea', 'text/plain', 'toNMEA'),
      ],
      sesNote: !had ? 'No session yet. Connect the clock, or start a simulation.' : S === now.ended ? 'This session has ended. Its files stay here until the next one begins.'
        : ((from) => (rv ? `The recording from ${from} UTC to the moment that REVIEW shows.` : `This session began ${from} UTC. The page keeps its last hour, and 90 minutes of the satellites.`))(new Date(S.t0 * 1000).toISOString().slice(0, 19).replace('T', ' ')),
      ...this.rvRecorder(), ...this.rvRewind(),
    };
  }
  /// REWIND: a moment of the recording, and what the clock said then.
  rvRewind() {
    const R = this._review, P = this._replay, F = P && P.frame, off = !R, moment = R ? new Date(R.playT * 1000).toISOString() : '', reading = !!R && (!F || P.t == null || (P.loading && Math.abs(P.t - R.playT) > 2));
    const there = !!R && !reading && P.live, why = off ? 'NO RECORDING' : reading ? 'READING' : 'NO CLOCK THEN', fix = there && F.fix.valid && F.fix, pulse = there && F.pps.list.at(-1);
    return {
      rvRack: this.rackCells([
        ['Moment', moment.slice(11, 19), '', off ? '' : moment.slice(0, 10) + ' UTC', '', why],
        ['Position', fix ? this.ll(fix.lat, true) : '', '', fix ? this.ll(fix.lon, false) : '', '', there ? 'NO FIX' : why],
        ['Fix', fix ? fixKind(fix) : '', '', fix && fix.hdop != null ? 'HDOP ' + num(fix.hdop, 2) : '', '', there ? 'NO FIX' : why],
        ['Satellites', there ? this.satCount(F).join(' / ') : '', '', 'USED / IN VIEW', '', there ? 'NOT GIVEN' : why],
        ['Die temp', pulse ? num(F.pps.temp) : '', '°C', 'SENSOR IN THE CHIP', '', there ? 'NO PULSE YET' : why],
        ['Pulse phase', pulse ? num(pulse.us, 2) : '', 'µs', 'FROM THE SECOND', '', there ? 'NO PULSE YET' : why],
      ]),
      rvOff: off, rvPlay: this._reviewPlaying ? 'Pause' : 'Play', reviewing: !!this._reviewing, rvTime: off ? 'No recording' : moment.slice(0, 19).replace('T', ' ') + ' UTC', rvAt: R ? Math.round(1000 * (R.playT - R.tMin) / (R.tMax - R.tMin)) : 0,
      rvNote: off ? (this._rvBusy ? 'Reading the recording.' : this._rvFailed === 'pccd' ? 'pccd did not answer.' : this._rvFailed ? 'The log of this browser cannot be read.' : 'Nothing is recorded yet. Connect the clock.') : 'Drag to a moment, or move with the arrow keys. Play is 120 times as fast as the clock. Green: the clock was there.',
      onReviewPlayPause: () => { this._reviewPlaying ? this.reviewPause() : this.reviewPlay(); },
      onReviewDrive: () => { this._reviewing ? this.exitReview() : this.enterReview(); },
      onRvKey: (e) => {
        const by = { ArrowLeft: -60, ArrowDown: -60, ArrowRight: 60, ArrowUp: 60, PageDown: -3600, PageUp: 3600, Home: -Infinity, End: Infinity }[e.key];
        if (!R || by == null) return;
        e.preventDefault(); this.reviewPause(); this.reviewSeek(R.playT + by);
      },
    };
  }
  // ---------- RECORDER: one record of the clock -----------------------------------------------------
  // pccd's flight recorder when it runs (the full stream 30 d + summaries), else this browser's log
  // (the stream 24 h + 1-minute summaries). The REC lamp in the header and the EXPORT room's RECORDER
  // panel both read this.
  // The browser keeps the record: its log is on and no pccd recorder sits behind this connection.
  browserRecords() {
    const tl = this.telemetryLog;
    if (!tl || !tl.enabled) return false;
    return !(this.pccdRecorder() && this.realdev && this.realdev.transport && this.realdev.transport() === 'bridge');
  }
  recorderState() {
    const tl = this.telemetryLog;
    if (this.pccdRecorder()) {
      const on = !!this.state.bridgeInfo.serial_open;
      return { kind: 'pccd', on, lamp: on ? 'REC · pccd' : 'NOT RECORDING' };
    }
    const on = !!(tl && tl.recording);
    return { kind: 'browser', on, lamp: on ? 'REC · BROWSER' : 'NOT RECORDING' };
  }
  openRecorder() {
    if (this.state.section !== 'export') this.go('export');
    setTimeout(() => { const el = document.querySelector('[data-recorder]'); if (el && el.scrollIntoView) el.scrollIntoView({ block: 'start', behavior: this.reduced ? 'auto' : 'smooth' }); }, 60);
  }
  fmtBytes(n) {
    const [v, unit] = n >= 1e9 ? [n / 1e9, ' GB'] : n >= 1e6 ? [n / 1e6, ' MB'] : [(n || 0) / 1e3, ' KB'];
    return (v < 10 ? +v.toFixed(1) : Math.round(v)) + unit;
  }
  // Download a pccd /history export straight to disk (an hour of stream is MBs, 30 days GBs: no Blob).
  pccdDownload(q) {
    const a = document.createElement('a');
    a.href = this.realdev.bridgeUrl('/history?' + q);
    a.download = '';
    a.rel = 'noopener';
    document.body.appendChild(a); a.click(); a.remove();
  }
  rvRecorder() {
    const r = this.recorderState(), bi = this.state.bridgeInfo, hi = bi && bi.history, tl = this.telemetryLog, now = Math.floor(Date.now() / 1000), pccd = r.kind === 'pccd';
    const sim = this.appMode() === 'simulation' && !this._reviewing;                        // the recordings are of the real clock
    const file = (name, says, size, off, save) => ({ k: name, name, says, size, off: !!off, save, label: `Download ${name} of the recording` });
    const out = { recStat: r.lamp, recStatSt: r.on ? 'live' : 'absent', recOn: !sim, recSim: sim, recBrowser: !sim && !pccd };
    if (pccd) {
      const st = hi.stream, day = (d, hour) => Date.parse(d + hour + ':00:00Z') / 1000, whole = `&from=${day(hi.from, 'T00')}&to=${now}`;
      return { ...out,
        recRows: [entry('Source', 'pccd ' + (bi.version || '')), entry('Every line', st ? `${reach(st.hours * 3600)} of ${st.retain} days, ${this.fmtBytes(st.bytes)}` : '—'), entry('Summary', `${hi.days || 0} of ${hi.retain} days, ${this.fmtBytes(hi.bytes)}`)],
        recItems: [
          file('NMEA', 'Every line of the clock, as received', st ? this.fmtBytes(st.bytes) : '', !st, () => this.pccdDownload(`series=stream&format=nmea&from=${day(st.from, '')}&to=${now}`)),
          file('TIMING CSV', 'Offset, jitter, drift and temperature', '', false, () => this.pccdDownload('series=timing&format=csv' + whole)),
          file('STABLE32', 'Frequency of the main crystal, each second', '', false, () => this.pccdDownload('series=phase&format=stable32' + whole)),
          file('CHRONY', 'As in refclocks.log of chrony', '', false, () => this.pccdDownload('series=timing&format=chrony' + whole)),
        ] };
    }
    const s = this._telStats, si = s && s.stream, kept = tl ? tl.retention : 31536000;
    const note = bi && bi.history_error ? `pccd cannot write its recording: ${bi.history_error}.` : tl && tl.persistence === 'evictable' ? 'The browser can delete this log when the disk is full.' : '';
    return { ...out,
      recRows: [entry('Source', 'This browser' + (s && s.bytes ? ', ' + this.fmtBytes(s.bytes) : '')), entry('Every line', si ? reach((si.to - si.from) / 1000) + ' of 24 h' : '—'), entry('Summary', s && s.days ? (kept < 3650 * 86400 ? `${s.days} of ${many(Math.round(kept / 86400), 'day')}` : many(s.days, 'day')) : '—')],
      recItems: [
        file('NMEA', 'Every line of the last 24 h, as received', '', !si, async () => this.dlBlob('pcc-stream-' + new Date().toISOString().slice(0, 13) + '.nmea', await tl.nmeaBlob())),
        file('SUMMARY CSV', 'One row for each minute', '', !(s && s.days), () => this.exportMinuteCsv()),
      ],
      recNote: note, recNoteOn: !!note,
      telOn: !!(tl && tl.enabled), onTelLog: () => { if (tl) { tl.setEnabled(!tl.enabled); this.setState({}); } },
      telRetVal: String(kept), onTelRet: (e) => { if (tl) tl.setRetention(+e.target.value).then(() => this.refreshTelStats()); },
      telClearOff: !(s && (si || s.days || s.ended)),                  // an ended session holds the place of its clock
      onTelClear: () => {
        if (!tl || !confirm('Delete the browser log? The stream and the summaries are erased.')) return;
        tl.clear().then(() => {
          if (this._reviewing) this.exitReview();
          if (this._replay && this._replay.kind === 'browser') this._replay = null;
          if (this._arch && this._arch.src === 'browser') this._arch = null;   // ARCHIVE reads the same log
          this._review = null; this._archLog = null; this._rvRead = null;
          this.reviewPause(); this.renderReview();
        });
      },
    };
  }
  dlBlob(name, blob) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 10000);
  }
  // The browser's summary tier as CSV: one row a minute, every session.
  async exportMinuteCsv() {
    const tl = this.telemetryLog; if (!tl) return;
    const rows = await tl.minuteRange(0, Math.floor(Date.now() / 1000));
    if (!rows.length) return;
    const f = (v, d) => (v == null || !Number.isFinite(v) ? '' : v.toFixed(d));
    const head = 't,lat,lon,hdop,sats,cn0,temp_min,temp_max,ppm_min,ppm_max,fix_pct\n';
    const body = rows.map((r) => [r.m, f(r.lat, 6), f(r.lon, 6), f(r.hdop, 2), f(r.sats, 1), f(r.cn0, 1), f(r.tempMin, 1), f(r.tempMax, 1), f(r.ppmMin, 3), f(r.ppmMax, 3), f(r.fixPct * 100, 0)].join(',')).join('\n');
    this.dl('pcc-summary.csv', 'text/csv', head + body + '\n');
  }
  // Refresh the browser log's stats for the RECORDER panel (async IndexedDB reads).
  async refreshTelStats() {
    const tl = this.telemetryLog;
    if (!tl) return;
    try {
      const [stream, spans, bytes, ended] = await Promise.all([tl.streamInfo(), tl.minuteSpans(), tl.estimateBytes(), tl.ended()]);
      const days = new Set();
      for (const x of spans) for (let d = Math.floor(x.m0 / 86400); d <= Math.floor(x.m1 / 86400); d++) days.add(d);
      this._telStats = { stream, days: days.size, bytes, ended: ended.length };
      this.setState({});
    } catch (e) { /* ignore */ }
  }

  // ---------- REVIEW: replay the recorder's stream --------------------------------------------------
  // The moment the rooms draw as "now": the playhead while REVIEWING (their windows, trails and the
  // sun/moon end there), else the wall clock.
  viewNowMs() { return this._reviewing && this._review ? this._review.playT * 1000 : Date.now(); }
  // Where REVIEW reads: pccd's stream when its recorder keeps one, else the browser's.
  reviewSource() {
    const bi = this.state.bridgeInfo;
    if (bi && bi.history && bi.history.stream && this.realdev) return 'pccd';
    return this.telemetryLog ? 'browser' : null;
  }
  // The timeline: the stream's span, when the clock was streaming, and overview tracks from the
  // summary tier. The frame at the playhead comes from the replay, not from these.
  async reviewModelPccd() {
    const st = this.state.bridgeInfo.history.stream;
    const tMin = Date.parse(st.from + ':00:00Z') / 1000, tMax = Math.floor(Date.now() / 1000);
    if (!Number.isFinite(tMin) || !(tMax > tMin)) return null;
    const N = 800, w = (tMax - tMin) / N;
    const get = (series) => this.realdev.fetchBridgeHistory({ series, from: tMin, to: tMax, points: N });
    const [sky, tim] = await Promise.all([get('sky'), get('timing')]);
    // pccd writes a sky row a minute while the clock streams; a run of empty buckets is a gap.
    const runs = [], gap = Math.max(150, 1.6 * w);
    for (const r of sky) {
      const last = runs[runs.length - 1];
      if (last && r.t - last.t1 <= gap) last.t1 = r.t + w / 2; else runs.push({ t0: r.t - w / 2, t1: r.t + w / 2 });
    }
    return {
      source: 'pccd', tMin, tMax, runs,
      points: {
        temp: tim.map((r) => ({ t: r.t, v: r.temp })),
        ppm: tim.map((r) => ({ t: r.t, v: r.ppm })),
        sats: sky.filter((r) => r.fix > 0).map((r) => ({ t: r.t, v: r.used })),
      },
    };
  }
  async reviewModelBrowser() {
    const tl = this.telemetryLog;
    const info = await tl.streamInfo();
    if (!info) return null;
    const tMin = Math.floor(info.from / 1000);
    const tMax = Math.max(Math.ceil(info.to / 1000), tl.recording ? Math.floor(Date.now() / 1000) : 0);
    const runs = (await tl.lineRuns()).map((r) => ({ t0: r.t0 / 1000, t1: r.t1 / 1000 }));
    const mins = await tl.minuteRange(tMin - 60, tMax);
    const mid = (a, b) => (a != null && b != null ? (a + b) / 2 : null);
    return {
      source: 'browser', tMin, tMax: Math.max(tMax, tMin + 1), runs,
      points: {
        temp: mins.map((r) => ({ t: r.m + 30, v: mid(r.tempMin, r.tempMax) })),
        ppm: mins.map((r) => ({ t: r.m + 30, v: mid(r.ppmMin, r.ppmMax) })),
        sats: mins.map((r) => ({ t: r.m + 30, v: r.sats })),
      },
    };
  }
  newReplay(kind) {
    const fetchText = kind === 'pccd'
      ? (a, b) => this.realdev.fetchBridgeStream(a, b)
      : (a, b) => this.telemetryLog.linesText(a * 1000, b * 1000);
    const S = this.session && this.session.S;
    const base = (this._liveSnap && this._liveSnap.obs) || (S && S.obs) || {};
    this._replay = new StreamReplay({ kind, fetchText, baseObs: { lat: base.lat, lon: base.lon } });
    this._replay.onFrame = (t) => this.onReplayFrame(t);
  }
  /// EXPORT shows the recording as it is now. It is read again each minute, and at once when it is another one, but not
  /// while the rooms are in REVIEW or the playhead runs. In a simulation it is not read: it is of the real clock.
  readRecorder() {
    const kind = this.reviewSource(), was = this._rvRead;
    if (this._reviewing || this._reviewPlaying || this.appMode() === 'simulation' || (was && was.kind === kind && Date.now() - was.at < 60000)) return;
    this._rvRead = { kind, at: Date.now() };
    this.refreshTelStats(); this.openReview();
  }
  async openReview() {
    const kind = this.reviewSource();
    if (!kind || (this.appMode() === 'simulation' && !this._reviewing)) return;
    this._rvBusy = true; this._rvFailed = null;
    const seq = this._rvSeq = (this._rvSeq || 0) + 1;    // the last one to begin wins
    try {
      const m = kind === 'pccd' ? await this.reviewModelPccd() : await this.reviewModelBrowser();
      if (seq !== this._rvSeq) return;
      if (this._replay && this._replay.kind !== kind) {   // the recorder changed (pccd came or went)
        if (this._reviewing) this.exitReview();
        this._replay = null;
      }
      if (!m) {
        if (this._reviewing) this.exitReview();
        this._review = null; this._replay = null;
        this.reviewPause(); this.renderReview();
        return;
      }
      const R = prepReview(m), old = this._review;
      // A moment that you chose stays. The end stays the end.
      if (old && old.source === R.source && old.playT < old.tMax && old.playT >= R.tMin) R.playT = old.playT;
      this._review = R;
      if (!this._replay) this.newReplay(kind);
      this.reviewPause();
      this.renderReview();
      this.reviewSeek(R.playT);
    } catch (e) { console.warn('openReview failed', e); if (seq === this._rvSeq) { this._rvFailed = kind; if (this._rvRead) this._rvRead.at -= 50000; } }     // asked again in ten seconds
    finally { if (seq === this._rvSeq) this._rvBusy = false; }
    this.renderReview();
  }
  renderReview() { this.drawChart('reviewCanvas'); this.setState({}); }
  // Move the playhead; the replay follows (latest seek wins) and repaints when its frame lands.
  reviewSeek(t) {
    const R = this._review;
    if (!R) return;
    R.playT = Math.max(R.tMin, Math.min(R.tMax, t));
    this.renderReview();
    if (this._replay) { this._replay.seek(R.playT); this._replay.prefetch(R.playT); }
  }
  reviewPlay() {
    if (!this._review || this._reviewTimer) return;
    this._reviewPlaying = true;
    let last = performance.now();
    const SPEED = 120;   // 120× real time
    const step = () => {
      if (!this._reviewPlaying || !this._review) return;
      // A browser runs no frame for a tab that is hidden. The time away is not played: the player goes on where it was.
      const now = performance.now(), dt = Math.min((now - last) / 1000, 0.25); last = now;
      let t = this._review.playT + dt * SPEED;
      if (t >= this._review.tMax) { t = this._review.tMax; this.reviewPause(); }
      this.reviewSeek(t);   // playback feeds the replay forward: only the new lines
      if (this._reviewPlaying) this._reviewTimer = requestAnimationFrame(step);
    };
    if (this._review.playT >= this._review.tMax - 1) this._review.playT = this._review.tMin;   // restart from the top
    this._reviewTimer = requestAnimationFrame(step);
    this.setState({});
  }
  reviewPause() {
    this._reviewPlaying = false;
    if (this._reviewTimer) { cancelAnimationFrame(this._reviewTimer); this._reviewTimer = null; }
    this.setState({});
  }
  // Pointer scrubbing on the timeline canvas (wired in initEl).
  _reviewPointer(e) {
    const cv = this.els.reviewCanvas; if (!cv || !this._review) return;
    const r = cv.getBoundingClientRect();
    this.reviewPause();
    this.reviewSeek(tAtX(this._review, e.clientX - r.left));
  }
  // A replayed frame landed: while REVIEW drives the rooms, point session.S at it and repaint.
  onReplayFrame() {
    if (this._reviewing && this._replay) {
      this._replay.projectInto(this.session.S);
      this.onTickStats();                        // the rooms' KPI tiles read these: recompute before the render
      if (this.drawCharts) this.drawCharts();   // repaint whichever room's charts are mounted
    }
    this.setState({});
  }

  // ---- REVIEW MODE — the scrub drives the whole app to the playhead time ----
  enterReview() {
    // Not while the app connects: the connect empties the live buffers, and REVIEW would give back the ones before it.
    if (this._reviewing || !this._review || !this._replay || this._connecting) return;
    this.extBtnUp(this.state.btnHeld); for (const id of ['d-btn-1', 'd-btn-2']) this.onFaceButtonUp(id);   // the buttons are off in REVIEW
    const S = this.session.S;
    // Snapshot COPIES of every field the replay takes over: projectInto points them at the replay's
    // frame, so exitReview's restore must put back the live buffers exactly as they were.
    const cp = (v) => (v instanceof Map ? new Map(v) : v instanceof Set ? new Set(v) : Array.isArray(v) ? v.slice() : (v && typeof v === 'object') ? { ...v } : v);
    const snap = {};
    for (const k of FRAME_FIELDS) snap[k] = cp(S[k]);
    if (S.pps) snap.pps = { ...S.pps, list: cp(S.pps.list), samples: cp(S.pps.samples), tempHist: cp(S.pps.tempHist) };
    snap.obs = S.obs ? { lat: S.obs.lat, lon: S.obs.lon } : null;
    snap.obsUserSet = S.obsUserSet;
    this._liveSnap = snap;
    this._reviewing = true;
    if (this.realdev && this.realdev.setHold) this.realdev.setHold(true);   // a connected clock's lines stop writing into S
    this._archTrail = null;                                                // the recorded trails follow the playhead now
    if (this._replay.frame && this._replay.t === this._review.playT) this.onReplayFrame();
    else this._replay.seek(this._review.playT);
    this.setState({});
  }
  exitReview() {
    if (!this._reviewing) return;
    this._reviewing = false;
    const s = this._liveSnap, S = this.session.S;
    if (s) {   // restore the live buffers untouched
      const { obs, obsUserSet, ...rest } = s;
      Object.assign(S, rest);
      if (obs && S.obs) { S.obs.lat = obs.lat; S.obs.lon = obs.lon; }
      S.obsUserSet = obsUserSet;
    }
    this._liveSnap = null;
    this._rvEmuKey = null; this._rvEmuShown = false;   // the next REVIEW seeds its emulator afresh
    // After the restore: traffic held during REVIEW joins the restored monitor (or, if the clock left
    // meanwhile, its buffers go).
    if (this.realdev && this.realdev.setHold) this.realdev.setHold(false);
    // The emulator fed live lines up to REVIEW; the ones held meanwhile are past seconds, not a burst to replay.
    if (this._fedNmea && S.nmeaLog) for (const it of S.nmeaLog) if (it && typeof it === 'object') this._fedNmea.add(it);
    this._archTrail = null;
    this.reviewPause();
    if (this.appMode() === 'standby') this.goHome();      // the clock may have gone meanwhile
    if (this.drawCharts) this.drawCharts();
    this.setState({});
  }
  // Paint the six emulator faces to a wall-clock time (STANDBY = now; REVIEW = the playhead). `menu`: a frame of the
  // firmware, whose date row is shown.
  paintFaceAt(ms, menu, dateRows = null) {
    const two = (n) => [Math.floor(n / 10), n % 10], d = new Date(ms + this.zoneNow(ms).offset * 1000);
    const big = [...two(d.getUTCHours()), ...two(d.getUTCMinutes()), ...two(d.getUTCSeconds())], dateRow = menu ? menu.dateRow : d.toISOString().slice(0, 10);
    const frame = this._frame = { dateRow, dateLamps: menu ? menu.dateLamps : null, dateRows, time: { mode: 'cells', big, small: ['DASH', 'DASH', 'DASH'], dp: false, colonsOn: true, colonStep: 0 } };
    const bright = Math.pow(this.state.brightness, this.state.gamma);
    for (const k of this.EMU_FACES) {
      const f = this.faces[k]; if (!f) continue;
      this.blankFace(f);
      if (this.unseen(k)) continue;
      if (f._emuColon !== 'solid') { f.setColonMode('solid'); f._emuColon = 'solid'; }
      if (f._emuBright !== bright) { f.setBrightness(bright); f._emuBright = bright; }
      f.applyDeviceFrame(frame);
    }
  }
  // REVIEW, paused or scrubbed: the firmware's own frame at the playhead. A private emulator takes the
  // replayed lines (none reach the live one, so exit finds it as it was). 120x playback outruns the
  // firmware's 1 kHz tick, and a playhead with no stream has nothing to feed: both paint the wall time
  // (returns false). While a seek is in flight the last seeded frame stays up, as the other rooms do.
  paintReviewEmu() {
    const R = this._review, P = this._replay, emu = this._rvEmu;
    if (this._reviewPlaying || !R || !P || !this.emu) { this._rvEmuKey = null; return false; }
    if (!emu) {
      if (!this.ED) return false;
      this._rvEmu = 'boot';
      this.ED.createEmuDriver({ config: this.cfgEd.runningText, sats: false })
        .then((d) => { this._rvEmu = d; }, (e) => { console.warn('[pcc] review emulator failed:', e); this._rvEmu = 'failed'; });
      return false;
    }
    if (typeof emu === 'string') return false;   // booting, or failed
    const K = this._rvEmuKey;
    if (P.frame && P.t === R.playT && !(K && K.frame === P.frame && K.t === P.t)) {
      this._rvEmuKey = { frame: P.frame, t: P.t, ok: this.seedReviewEmu(emu, P.frame, Math.round(P.t * 1000)) };
      this.setState({});   // the rack's SIGNIFICANT TO follows the seeded firmware
    }
    if (!this._rvEmuKey || !this._rvEmuKey.ok) return false;
    this.paintEmuFrame(emu);
    return true;
  }
  // Cold-boot emu a few seconds before endMs and feed it the replayed lines on their recorded stamps,
  // through the CONNECTED path's feedLine/pulsePps: one PPS pulse per GPS second, at that second's edge
  // (the $PMTXTS epoch, else the RMC second) so the shown milliseconds are the playhead's, not the
  // line's arrival. It locks in about a second, like a connect. False = no RMC there to lock to.
  // A no-fix RMC (status V) in those seconds: a clock that locked earlier in the run is in holdover
  // and keeps its milliseconds for Tolerance_time_1ms (1000 s), also in the second the fix returns.
  // The seed then starts a few seconds before the last valid RMC ahead of that no-fix span, at most
  // HOLD_MS back (the replay's hour cache), so the firmware counts the same holdover age. That is up
  // to 17 min of 1 ms ticks: 20 ms, or 0.1 s with every feature of the firmware on.
  seedReviewEmu(emu, S, endMs) {
    const SEED_MS = 5000, HOLD_MS = 1020e3, FIX = /^\$G.RMC,[^,]*,A,/;
    const rx = (it) => it && it.dir === 'rx' && !it.err && typeof it.text === 'string' && it.text[0] === '$';
    const rmc = (it) => rx(it) && /^\$G.RMC,/.test(it.text);
    let lines = (S.nmeaLog || []).filter((it) => rx(it) && it.t > endMs - SEED_MS && it.t <= endMs);
    if (!lines.some(rmc)) return false;
    if (lines.some((it) => rmc(it) && !FIX.test(it.text))) {
      const run = this._replay && this._replay.runBefore(endMs, HOLD_MS);
      let k = run ? run.length - 1 : -1;
      while (k >= 0 && !(rmc(run[k]) && !FIX.test(run[k].text))) k--;   // the last no-fix RMC
      while (k >= 0 && !(rmc(run[k]) && FIX.test(run[k].text))) k--;    // the last fix before it
      if (k >= 0) { const from = run[k].t - SEED_MS; lines = run.filter((it) => rx(it) && it.t > from); }
    }
    emu.setLive(true);
    let cur = Math.floor(lines[0].t / 1000) * 1000, sec = null;
    emu.applyConfig(this.cfgEd.runningText, cur / 1000);               // the settings and the mode of the live face
    const mode = this.emu.state().mode;
    for (let g = 0; emu.state().mode !== mode && g < 40; g++) emu.button1();
    emu.reported(this.selfReport(S, endMs));
    const run = (to) => { while (cur < to) { const d = Math.min(250, to - cur); emu.tick(d); cur += d; } };
    for (const it of lines) {
      const s = pulseOf(it.text), at = Math.floor(it.t / 1000);
      if (s !== null && s !== sec) {
        sec = s;
        run(at % 86400 === s ? at * 1000 : it.t);
        emu.pulsePps();
      }
      run(it.t);
      emu.feedLine(it.text);
    }
    run(endMs);
    return true;
  }
}

// ---- boot ----
const PROPS = { glowIntensity: 0.55, ghostIntensity: 1, foldTempo: 0.8, stackFoldTempo: 0.66, entry: 'stage' };
const app = new Component(PROPS);
window.__pcc = app;
app.mount(document.getElementById('root'));
