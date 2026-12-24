// settings-bin.js — parse the Mk IV's /SETTINGS.BIN menu-override store (firmware ≥ v0.0.5+rollup)
// and replicate the firmware's boot merge, so PCC can sync the clock's EFFECTIVE config —
// config.txt ⊕ on-device menu edits — not just the config.txt baseline.
//
// Byte-faithful to mk4-time main.c (ee_pack / ee_scan / menu_apply_overrides):
//   · The file is 16 KiB; the MENU store ping-pongs across the first two 4 KiB sectors
//     (file offsets 0x0000 and 0x1000), 64 slots of 64-byte records each. (Sectors 2–3 hold the
//     independent tempcomp store, magic "MK4T" — not parsed here; tc read-back has $PMTXTC.)
//   · Record layout (little-endian):  0 magic u32 "MK4E" | 4 gen u32 | 8 schema u16 | 10 fdate u16 |
//     12 ftime u16 | 14 simple_mask u16 | 16 modes_mask_lo u32 | 20 modes_val_lo u32 | 24 brightness i16 |
//     26 colon u8 | 27 alt_colon u8 | 28 page_ms u16 | 30 sig_fade u8 | 31 pps u8 | 32 nmea u8 |
//     33 matrix_freq u32 | 37 tc u8 | 38 bal u8 | 39 cuckoo u8 | 40 modes_mask_hi u32 |
//     44 modes_val_hi u32 | 48 brit u8 | 49 freq_hold u8 | 50 watchdog u8 | 51..61 rsvd | 62 crc16.
//   · CRC-16-CCITT (poly 0x1021, init 0xFFFF) over bytes 0..61; the winner is the highest-generation
//     record that passes magic + schema + CRC (a torn write self-rejects, exactly like ee_scan).
//   · MERGE RULE. Firmware from 2026-11 (menu_reconcile) works one setting at a time: a stored choice
//     applies unless config.txt's line for that setting is new or has changed since the last merge,
//     and a choice the file beats is DELETED from the store. It also writes a "file record" (magic
//     "MK4X", same generation) in the slot after each menu record, holding what config.txt said at
//     that merge. So when the winning record has its file record, the store already holds only the
//     choices that stand, and every one of them applies.
//     A store without a file record is from earlier firmware, which used the whole file's stamp: an
//     override applies iff config.txt does not define that key, OR the stored config.txt-mtime stamp
//     equals config.txt's current mtime. A zero stamp never matches.

export const EE_MAGIC = 0x4d4b3445;         // "MK4E" read as u32-LE
export const EE_SCHEMA = 1;
export const EE_XMAGIC = 0x4d4b3458;        // "MK4X": the file record that follows a menu record
export const EE_XSCHEMA = 0x5801;
const REC_SZ = 64, PAGE_SZ = 4096, PAGES = [0x0000, 0x1000], SLOTS = PAGE_SZ / REC_SZ;

// KID numbering (main.h) + the config.txt keys that mark each KID "defined by config this load"
// (parseConfigString sets cfg_simple_defined for exactly these keys; TEMPCOMP and BALANCE are
// bundles — ANY of their keys in config.txt gives config precedence for the whole bundle).
export const KIDS = [
  { kid: 1, id: 'brightness', label: 'BRIGHTNESS', cfgKeys: ['brightness'] },
  { kid: 2, id: 'colon', label: 'COLON', cfgKeys: ['colon_mode'] },
  { kid: 3, id: 'colonAlt', label: 'COLON ALT', cfgKeys: ['colon_alt_mode'] },
  { kid: 4, id: 'pageMs', label: 'PAGE DWELL', cfgKeys: ['page_ms'] },
  { kid: 5, id: 'sigFade', label: 'SIG FADE', cfgKeys: ['significance_fade'] },
  { kid: 6, id: 'pps', label: 'PPS EMIT', cfgKeys: ['pps'] },
  { kid: 7, id: 'nmea', label: 'NMEA LEVEL', cfgKeys: ['nmea'] },
  { kid: 8, id: 'matrixFreq', label: 'MATRIX', cfgKeys: ['matrix_frequency'] },
  { kid: 9, id: 'tempcomp', label: 'TEMPCOMP', cfgKeys: ['tc_learn', 'tc_apply', 'tc_persist'] },
  { kid: 10, id: 'balance', label: 'LED BALANCE', cfgKeys: ['seg_balance', 'colon_balance'] },
  { kid: 12, id: 'cuckoo', label: 'CUCKOO', cfgKeys: ['cuckoo'] },
  { kid: 13, id: 'brit', label: 'DIMMER REPORT', cfgKeys: ['brightness_report'] },
  { kid: 14, id: 'freqHold', label: 'FREQ HOLD', cfgKeys: ['freq_hold'] },
  { kid: 15, id: 'watchdog', label: 'WATCHDOG', cfgKeys: ['watchdog'] },
];

// Display-name tables (enum order from main.h — used to render values, and to synthesize the
// config-equivalent value when merging an override into PCC's parsed-config object).
export const COLON_NAMES = ['slowfade', 'heartbeat', 'sawtooth', 'alt_sawtooth', 'toggle', 'solid'];
export const NMEA_NAMES = ['all', 'rmc', 'off'];   // NMEA_ALL=0, NMEA_RMC, NMEA_NONE
export const CUCKOO_NAMES = ['off', 'trust'];      // CK_OFF=0, CK_TRUST

// Every MODE_* enum name (main.h). Consumers must NOT trust this order — resolve each name to its
// ordinal through the emulator's modeId export at runtime (the emu IS the firmware, so the mapping
// can never drift); names the firmware doesn't know simply resolve to -1 and are skipped.
export const MODE_NAMES = [
  'MODE_ISO8601_STD', 'MODE_ISO_ORDINAL', 'MODE_ISO_WEEK', 'MODE_UNIX', 'MODE_JULIAN_DATE',
  'MODE_MODIFIED_JD', 'MODE_SHOW_OFFSET', 'MODE_SHOW_TZ_NAME', 'MODE_WEEKDAY', 'MODE_WEEKDA_DD',
  'MODE_WDY_MM_DD', 'MODE_STANDBY', 'MODE_COUNTDOWN', 'MODE_SATVIEW', 'MODE_DEBUG_BRIGHTNESS',
  'MODE_DEBUG_RTC', 'MODE_TEXT', 'MODE_FIRMWARE_CRC_T', 'MODE_FIRMWARE_CRC_D', 'MODE_VBAT',
  'MODE_DISPLAYTEST', 'MODE_TTFF', 'MODE_SUN', 'MODE_SUN_AZEL', 'MODE_MOON', 'MODE_GRID',
  'MODE_LATLON', 'MODE_DARK', 'MODE_TEMPCOMP', 'MODE_LST', 'MODE_SOLAR', 'MODE_ADEV', 'MODE_STAR', 'MODE_ZONE2',
];

export function crc16ccitt(bytes, n) {
  let c = 0xffff;
  for (let i = 0; i < n; i++) {
    c ^= (bytes[i] << 8) & 0xffff;
    for (let b = 0; b < 8; b++) c = (c & 0x8000) ? (((c << 1) ^ 0x1021) & 0xffff) : ((c << 1) & 0xffff);
  }
  return c;
}

/// Scan both menu-store pages; return the highest-generation CRC-valid record (or found:false).
export function parseSettingsBin(buf) {
  const u8 = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  const out = { found: false, gen: 0, validRecords: 0 };
  if (u8.length < PAGES[PAGES.length - 1] + PAGE_SZ) return out;   // needs ≥ 8 KiB (both menu pages)
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  let best = null;
  for (const base of PAGES) {
    for (let s = 0; s < SLOTS; s++) {
      const off = base + s * REC_SZ;
      if (dv.getUint32(off, true) !== EE_MAGIC) continue;
      if (dv.getUint16(off + 8, true) !== EE_SCHEMA) continue;
      if (crc16ccitt(u8.subarray(off, off + 62), 62) !== dv.getUint16(off + 62, true)) continue;   // torn write → reject
      out.validRecords++;
      const gen = dv.getUint32(off + 4, true);
      if (!best || gen > best.gen) best = { gen, off, base, slot: s };
    }
  }
  if (!best) return out;
  const o = best.off;
  out.found = true;
  out.gen = best.gen;
  out.stamp = { fdate: dv.getUint16(o + 10, true), ftime: dv.getUint16(o + 12, true) };
  out.simpleMask = dv.getUint16(o + 14, true);
  // Mode masks are u64 (MODE_ZONE2 is ordinal 33): low words at 16/20, high words at 40/44.
  const u64 = (lo, hi) => (BigInt(dv.getUint32(o + hi, true)) << 32n) | BigInt(dv.getUint32(o + lo, true));
  out.modesMask = u64(16, 40);
  out.modesVal = u64(20, 44);
  out.fields = {
    brightness: dv.getInt16(o + 24, true),
    colon: u8[o + 26], colonAlt: u8[o + 27],
    pageMs: dv.getUint16(o + 28, true),
    sigFade: u8[o + 30], pps: u8[o + 31], nmea: u8[o + 32],
    matrixFreq: dv.getUint32(o + 33, true) >>> 0,   // unaligned — DataView handles it
    tempcomp: u8[o + 37], balance: u8[o + 38], cuckoo: u8[o + 39], brit: u8[o + 48],
    freqHold: u8[o + 49], watchdog: u8[o + 50],
  };
  // The file record, if this store has one: the slot after the winner, same generation, CRC-valid.
  out.fileRecord = false;
  if (best.slot + 1 < SLOTS) {
    const x = best.base + (best.slot + 1) * REC_SZ;
    out.fileRecord = dv.getUint32(x, true) === EE_XMAGIC && dv.getUint16(x + 8, true) === EE_XSCHEMA &&
      dv.getUint32(x + 4, true) === best.gen && crc16ccitt(u8.subarray(x, x + 62), 62) === dv.getUint16(x + 62, true);
  }
  return out;
}

/// Encode a JS ms-epoch as the FAT fdate/ftime pair FATFS reports for the file. FAT timestamps are
/// timezone-naive LOCAL time (2 s resolution) — macOS/Linux present them as local time, so encoding
/// the host file's lastModified with the browser's local calendar reproduces the dirent bytes.
export function fatStamp(msEpoch) {
  const d = new Date(msEpoch);
  return {
    fdate: (((d.getFullYear() - 1980) & 0x7f) << 9) | ((d.getMonth() + 1) << 5) | d.getDate(),
    ftime: (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1),
  };
}

// The key that config.txt has for a mode: one for the two ordinals of the firmware's checksum display.
const modeKey = (name) => name.replace(/^(MODE_FIRMWARE_CRC)_[TD]$/, '$1');

/// What this config.txt says about the settings that the menu has too: { simple: Map of KID -> its lines, modes: Map of
/// 'MODE_XXX' -> on? }.
export function cfgLines(text) {
  const kidOf = new Map(KIDS.flatMap((k) => k.cfgKeys.map((key) => [key, k.kid])));
  const simple = new Map(), modes = new Map();
  for (const raw of String(text || '').split(/\r?\n/)) {
    const line = raw.replace(/ /g, ''), eq = line.indexOf('=');        // the firmware passes over every space
    if (eq < 1 || line[0] === '#' || line[0] === ';') continue;
    const key = line.slice(0, eq).toLowerCase(), value = line.slice(eq + 1, eq + 32), kid = kidOf.get(key);
    if (kid) simple.set(kid, (simple.get(kid) || '') + `${key}=${value}\n`);
    else if (key.startsWith('mode_')) modes.set(key.toUpperCase(), /^(on|enabled|1)$/i.test(value));
  }
  return { simple, modes };
}

/// What the store holds once the clock has read a config.txt that changed from `was` to `now`: the file takes a setting back
/// when its line for it is new or says something else, and that choice is deleted (menu_reconcile). A line that went
/// away beats nothing. A store of an earlier firmware goes by the file's time instead (winningOverrides).
export function afterChange(parsed, was, now, modeName) {
  if (!parsed || !parsed.found || !parsed.fileRecord) return parsed;
  const a = cfgLines(was), b = cfgLines(now);
  let { simpleMask, modesMask } = parsed;
  for (const [kid, lines] of b.simple) if (lines !== a.simple.get(kid)) simpleMask &= ~(1 << kid);
  for (let m = 0; m < 64; m++) {
    const key = modeKey((modeName && modeName(m)) || '');
    if (b.modes.has(key) && b.modes.get(key) !== a.modes.get(key)) modesMask &= ~(1n << BigInt(m));
  }
  return { ...parsed, simpleMask, modesMask };
}

/// Apply the firmware's merge rule. `modeName(ordinal)` maps a firmware MODE_* ordinal to its
/// 'MODE_XXX' key (PCC builds it from the emulator's modeId export, so it can never drift from the
/// compiled firmware). Returns per-key verdicts for the UI plus the effective winners for the face.
export function winningOverrides(parsed, cfgText, cfgMtimeMs, modeName) {
  if (!parsed || !parsed.found) return null;
  const def = cfgLines(cfgText);
  const now = Number.isFinite(cfgMtimeMs) ? fatStamp(cfgMtimeMs) : null;
  const stampOk = !!(now && (parsed.stamp.fdate || parsed.stamp.ftime) &&
    parsed.stamp.fdate === now.fdate && parsed.stamp.ftime === now.ftime);
  const f = parsed.fields;
  const fmt = {
    brightness: () => (f.brightness < 0 ? 'AUTO (SENSOR)' : `${f.brightness} / 4095 (${Math.round((1 - f.brightness / 4095) * 100)}%)`),
    colon: () => (COLON_NAMES[f.colon] || `#${f.colon}`).toUpperCase(),
    colonAlt: () => (COLON_NAMES[f.colonAlt] || `#${f.colonAlt}`).toUpperCase(),
    pageMs: () => `${f.pageMs} MS`,
    sigFade: () => (f.sigFade ? 'ON' : 'OFF'),
    pps: () => (f.pps ? 'ON' : 'OFF'),
    nmea: () => (NMEA_NAMES[f.nmea] || `#${f.nmea}`).toUpperCase(),
    matrixFreq: () => `${(f.matrixFreq / 1000).toFixed(f.matrixFreq % 1000 ? 1 : 0)} KHZ`,
    tempcomp: () => (f.tempcomp ? 'ARMED (LEARN+APPLY+PERSIST)' : 'OFF'),
    balance: () => (f.balance ? 'AUTO (SEG+COLON)' : 'OFF'),
    cuckoo: () => (CUCKOO_NAMES[f.cuckoo] || `#${f.cuckoo}`).toUpperCase(),
    brit: () => (f.brit ? 'ON ($PMBRIT)' : 'OFF'),
    freqHold: () => (f.freqHold ? 'ON' : 'OFF'),
    watchdog: () => (f.watchdog ? 'ON' : 'OFF'),
  };
  const perSetting = !!parsed.fileRecord;   // the store holds only the choices that stand (see MERGE RULE)
  const entries = [];
  for (const k of KIDS) {
    if (!(parsed.simpleMask & (1 << k.kid))) continue;
    const cfgHasIt = def.simple.has(k.kid);
    entries.push({ id: k.id, label: k.label, value: fmt[k.id](), wins: perSetting || !cfgHasIt || stampOk, cfgHasIt });
  }
  const modes = [];
  for (let m = 0; m < 64; m++) {
    if (!((parsed.modesMask >> BigInt(m)) & 1n)) continue;
    // A bit for an ordinal the firmware has no mode at (left by a build that numbered the modes
    // differently: MODE_DARK sat at 34 on the July bench build) is skipped by menu_apply_overrides,
    // so it never wins. Without a lookup there's no telling, so the row is taken at face value.
    const fwName = modeName ? modeName(m) : null;
    const known = !modeName || !!fwName;
    const name = fwName ? modeKey(fwName) : `MODE #${m}`;
    if (modes.some((x) => x.name === name)) continue;
    const cfgHasIt = def.modes.has(name);
    modes.push({ ordinal: m, name, known, on: !!((parsed.modesVal >> BigInt(m)) & 1n), wins: known && (perSetting || !cfgHasIt || stampOk), cfgHasIt });
  }
  return { perSetting, stampOk, stamp: parsed.stamp, gen: parsed.gen, entries, modes };
}

/// The menu's stored values as config.txt `key = value` pairs, for transposing into the editor: one
/// entry per menu-set key (bundles expand to every key they cover), then the menu-set modes the
/// firmware has (a stored bit past its last mode has no config.txt key and is left out). A null
/// value means the menu holds AUTO brightness, which config.txt spells by leaving the key out. Values
/// are in config.txt's own units — BRIGHT is stored as the rail (0 brightest), and `brightness = N` is
/// read inverted, so the line carries 4095 - N. With `standing`, only the choices that the clock runs: the
/// ones config.txt does not beat.
export function menuToConfigLines(parsed, ovr, standing = false) {
  if (!parsed || !parsed.found) return [];
  const f = parsed.fields;
  const has = (id) => {
    const k = KIDS.find((x) => x.id === id);
    if (!k || !(parsed.simpleMask & (1 << k.kid))) return false;
    return !standing || !!(ovr && ovr.entries.some((e) => e.id === id && e.wins));
  };
  const kv = [];
  if (has('brightness')) kv.push(['brightness', f.brightness < 0 ? null : String(4095 - f.brightness)]);
  if (has('colon')) kv.push(['colon_mode', COLON_NAMES[f.colon] || 'slowfade']);
  if (has('colonAlt')) kv.push(['colon_alt_mode', COLON_NAMES[f.colonAlt] || 'slowfade']);
  if (has('pageMs')) kv.push(['page_ms', String(f.pageMs)]);
  if (has('sigFade')) kv.push(['significance_fade', f.sigFade ? 'on' : 'off']);
  if (has('pps')) kv.push(['pps', f.pps ? 'on' : 'off']);
  if (has('nmea')) kv.push(['nmea', NMEA_NAMES[f.nmea] || 'all']);
  if (has('matrixFreq')) kv.push(['matrix_frequency', String(f.matrixFreq)]);
  if (has('tempcomp')) { const v = f.tempcomp ? 'on' : 'off'; kv.push(['tc_learn', v], ['tc_apply', v], ['tc_persist', v]); }
  if (has('balance')) { const v = f.balance ? 'on' : 'off'; kv.push(['seg_balance', v], ['colon_balance', v]); }
  if (has('cuckoo')) kv.push(['cuckoo', CUCKOO_NAMES[f.cuckoo] || 'off']);
  if (has('brit')) kv.push(['brightness_report', f.brit ? 'on' : 'off']);
  if (has('freqHold')) kv.push(['freq_hold', f.freqHold ? 'on' : 'off']);
  if (has('watchdog')) kv.push(['watchdog', f.watchdog ? 'on' : 'off']);
  for (const m of (ovr ? ovr.modes : [])) if (m.known && m.name.startsWith('MODE_') && (!standing || m.wins)) kv.push([m.name, m.on ? 'on' : 'off']);   // never a `MODE #34` line
  return kv;
}
