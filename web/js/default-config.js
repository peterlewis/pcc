// default-config.js — config.txt is the SINGLE SOURCE OF TRUTH for PCC Web.
//
// DEFAULT_CONFIG is the canonical, annotated "golden" config.txt: every option the clock4 firmware
// understands, curated in the device's own house style. It does three jobs:
//   1. Seeds the app's boot defaults (configToState) — so the UI and the clock start from ONE place.
//   2. Is the text in the app's editor until a clock's own file is read (settings-editor.js).
//   3. Is the sample config.txt the firmware ships: emu/firmware/qspi/config.txt is this text, byte
//      for byte. emu/phase1/config_template_check.mjs fails if the two differ, if the firmware's
//      parser knows a key this does not list, or if a switched-off line shows a value that is not
//      the firmware's default. Change the file there and paste it here, or the other way round.
// retemplate() lays any config.txt onto it: that file's settings, this file's layout and comments.
//
// Keys use the CURRENT firmware spellings (e.g. MODE_SOLAR, not the older MODE_SUNDIAL).
import { POWER_ON, brightnessOf, meaning, readSettings } from './clock-settings.js?v=1';

export const DEFAULT_CONFIG = `# =============================================================================
# Precision Clock Mk IV: config.txt
#
# Edit this file on the CLOCK drive. The clock reads it at power-on and again
# when you save it. A line that starts with # is switched off: the clock then
# uses its built-in value for that key. Delete a line, or put # in front of it,
# and that setting goes back to its built-in value.
#
# Every key the firmware knows is in this file. Precision Clock Companion (PCC)
# uses the same file as its template.
#
# As supplied, this file gives the stock clock: everything this firmware adds
# is switched off. The additions its author runs with are marked
# "Recommended: on". Change those lines to "on" to use them.
# =============================================================================


## display

# Matrix refresh rate in Hz, 1000 to 100000. The clock uses the nearest rate it
# can divide from its processor clock.
MATRIX_FREQUENCY = 20000


## timezone

# Leave ZONE_OVERRIDE switched off to find the zone from the GPS position. To
# fix it, give an IANA name: Europe/London, Etc/UTC, or Etc/GMT+5 for a fixed
# offset. The value below is an example.
#ZONE_OVERRIDE = Europe/London

# The second timezone, shown by MODE_ZONE2. Same format. An example.
#zone2 = America/New_York

# off: look the timezone up from the position every second, as the stock clock
# does. Each lookup keeps the clock busy for about a third of a second.
# on: look it up again only when the clock has moved about half a kilometre.
# Recommended: on for a clock that stays put, if you use seg_balance.
zone_gate = off


## display modes
# Enable each mode you want. The two buttons step through the enabled modes.

# Date row: ISO 8601 date (YYYY-MM-DD), day of the year, week number
MODE_ISO8601_STD = enabled
MODE_ISO_ORDINAL = disabled
MODE_ISO_WEEK    = disabled
# Unix time (always UTC), Julian Date, Modified Julian Date
MODE_UNIX        = disabled
MODE_JULIAN_DATE = disabled
MODE_MODIFIED_JD = disabled

# Weekday name, alone and with the date
MODE_WEEKDAY   = disabled
MODE_WDY_MM_DD = disabled
MODE_WEEKDA_DD = disabled

# UTC offset (+01:00) and timezone name
MODE_SHOW_OFFSET  = disabled
MODE_SHOW_TZ_NAME = disabled

# Other clocks on the time row. The date row keeps the local date.
# Local sidereal time, apparent solar (sundial) time, the second timezone.
MODE_LST   = disabled
MODE_SOLAR = disabled
MODE_ZONE2 = disabled

# The text and the countdown set further down
MODE_TEXT      = disabled
MODE_COUNTDOWN = disabled

# All LEDs off. GPS stays on.
MODE_STANDBY = disabled


## astronomy modes
# These need a position: a GPS fix, or the fixed position below.

# Sunrise, sunset and solar noon. The sun's azimuth and elevation now.
MODE_SUN      = disabled
MODE_SUN_AZEL = disabled
# Moon phase and illuminated percentage (needs no position)
MODE_MOON     = disabled
# Maidenhead grid locator. Latitude and longitude.
MODE_GRID     = disabled
MODE_LATLON   = disabled
# Countdown to astronomical darkness (sun 18 degrees down), and the twilight times
MODE_DARK     = disabled
# Countdown to the next bright stars crossing your meridian. Needs STARS.BIN on the drive.
MODE_STAR     = disabled

# Use only stars brighter than this magnitude. A smaller number gives fewer,
# better-known stars: 1.5 is about two dozen.
#star_max_mag = 6

# How long each page of a paged mode stays up, in milliseconds. 250 or more.
page_ms = 5500

# A fixed position, in decimal degrees, north and east positive. With these set
# the clock ignores the GPS position. An example.
#fake_latitude  = 51.4779
#fake_longitude = -0.0015


## diagnostic modes

# Satellites in view
MODE_SATVIEW  = disabled
# Allan deviation of the clock's own oscillator, measured against GPS
MODE_ADEV     = disabled
# What the temperature compensation has learned
MODE_TEMPCOMP = disabled
# Coin-cell voltage
MODE_VBAT     = disabled
# Checksum of the installed firmware
MODE_FIRMWARE_CRC = disabled
# Time to first fix after power-on. Light every segment. Raw brightness. RTC calibration.
MODE_TTFF             = disabled
MODE_DISPLAYTEST      = disabled
MODE_DEBUG_BRIGHTNESS = disabled
MODE_DEBUG_RTC        = disabled


## colons

# slowfade, heartbeat, sawtooth, alt_sawtooth, toggle or solid
colon_mode = heartbeat
# The colon for MODE_LST, MODE_SOLAR and MODE_ZONE2. Switched off, the clock
# picks one that differs from colon_mode, so those modes never look like local time.
#colon_alt_mode = alt_sawtooth

# A small flourish on each quarter-hour and a longer one on the hour: off or trust
cuckoo = off


## the millisecond count

# on: start each second's millisecond count at the GPS pulse. Without it, on
# some clocks the count runs one millisecond ahead, as with the stock firmware.
# On a clock that does not need it, it does nothing. Recommended: on. Checked
# in the emulator and against one clock's own timing reports; not yet filmed
# on a clock.
ms_align = off


## text and countdown

# The text MODE_TEXT shows. An example.
#text = HELLO
# The moment MODE_COUNTDOWN counts down to, in UTC. An example.
#countdown_to = 2027-01-01T00:00:00Z


## when GPS is lost

# The clock hides its last digits as its time gets less certain. These are the
# seconds without GPS after which the 1 ms, 10 ms and 100 ms digits go.
Tolerance_time_1ms   = 1000
Tolerance_time_10ms  = 10000
Tolerance_time_100ms = 100000
# on: use the clock's own measurement of its error and not the three times above.
# Each digit fades as the error reaches it. Recommended: on.
significance_fade = off

# on: without GPS, hold the oscillator frequency measured while GPS was present.
# The clock needs 48 seconds of GPS first. Recommended: on.
freq_hold = off

# Temperature compensation. With GPS, tc_learn measures how the oscillators
# drift with temperature. Without GPS, tc_apply corrects the display for it and
# tc_rtc corrects the battery-backed clock. tc_persist keeps what was learned
# across power-off. Recommended: tc_learn, tc_apply and tc_persist on.
tc_learn   = off
tc_apply   = off
tc_rtc     = off
tc_persist = off
# Reference temperature in degrees C. Seconds without GPS before the correction
# starts (2 or more). The largest correction, in parts per million.
#tc_t0       = 40
#tc_engage_s = 2
#tc_max_ppm  = 100
# A model to start from. Send "tc_dump = on" over USB serial and paste the lines
# it prints here. The numbers below are placeholders.
#tc_hse_b = 0
#tc_hse_c = 0
#tc_lse_a = 0
#tc_lse_b = 0
#tc_lse_c = 0
#tc_seed_lo = 0
#tc_seed_hi = 0
#tc_seed = on


## brightness

# The curve from the light sensor to the display brightness: five points, each
# "sensor,brightness", 0 to 4095. This one suits the VTT9812FH sensor with R11 = 470K.
BS1 = 0,0
BS2 = 131,365
BS3 = 1076,1422
BS4 = 2774,2665
BS5 = 3849,4095
# A fixed brightness, 0.0 to 1.0 or 0 to 4095. Switched off, the light sensor sets it. An example.
#brightness = 0.5

# on: make every digit equally bright. Without it a 1 is brighter than an 8.
# A number from 2 to 300 sets a fixed strength. Recommended: on, together with
# the zone_gate line under timezone. With the timezone looked up every second
# the fast digits may flicker faintly once a second: not yet checked on a clock.
seg_balance = off
# on: dim the colons with the digits. A number from 2 to 256 sets a fixed level.
# Recommended: on.
colon_balance = off
# The two ends of the automatic colon curve: the brightness at or below which the
# colons are full, and their level (of 256) at the dimmest setting.
#colon_full_at = 2048
#colon_floor   = 20


## USB serial output

# GPS sentences: on, rmc (position and time only) or off
nmea = on
# on: one $PMTXTS timing sentence for each GPS pulse. Recommended: on if you
# use PCC, which reads it.
pps = off
# on: report the automatic dimmer once a second as $PMBRIT. PCC asks for this
# when it connects. Leave it switched off here, or a reload of this file stops it.
#brightness_report = on
# on: report the main loop's longest pause once a second as $PMLOOP
#loop_diag = on


## reliability

# on: restart the clock if its firmware stops for 8 seconds. Once on, "off"
# takes effect at the next restart. Recommended: on.
watchdog = off


## this file and the menu

# A setting you change with the clock's buttons stays until you change that
# setting's line in this file. Changing a different line does not undo it.
#
# on: the clock writes its menu changes into this file, so the file shows what
# the clock is doing. It only does this when no computer has been connected
# since power-on. It then adds a line that starts "# synced". With PCC's pccd
# running on a connected computer, pccd writes the changes whatever this says.
# Recommended: on.
config_write = off

# To erase every menu change and everything the clock has learned, choose
# SYS > RESET in the menu, or send "factory_reset = on" over USB serial. The
# clock then does exactly what this file says.
`;

// --- config.txt grammar (mirrors the firmware): `key = value`, `#`/`;` comments, case-insensitive
// keys. Returns a lowercase-keyed map of raw string values (commented lines omitted). ----------------
export function parseConfigText(text) {
  const out = {};
  for (const raw of String(text).split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line[0] === '#' || line[0] === ';') continue;
    const eq = line.indexOf('=');
    if (eq < 0) continue;
    const key = line.slice(0, eq).trim().toLowerCase();
    const val = line.slice(eq + 1).trim();
    if (key) out[key] = val;
  }
  return out;
}

// Lay a config.txt onto the template: every setting `text` makes (its active `key = value` lines, the
// last one for a key winning, as in the firmware) goes onto the template's line for that key, which is
// switched on if it was off. The template's layout, comments and every other line stay as they are.
// MODE_* values are written as enabled/disabled. `aliases` maps an old key to the current one
// (MODE_SUNDIAL is MODE_SOLAR). Returns { text, unknown }: `unknown` lists the keys the template has
// no line for; they are added at the end, so nothing the file set is lost.
export function retemplate(text, template = DEFAULT_CONFIG, aliases = { mode_sundial: 'mode_solar', alt_colon_mode: 'colon_alt_mode', astro_page_ms: 'page_ms' }) {
  const want = new Map();
  for (const [k, v] of Object.entries(parseConfigText(text))) want.set(aliases[k] || k, v);
  const seen = new Set();
  const out = String(template).split('\n').map((line) => {
    const m = line.match(/^(#?)(\s*)([A-Za-z0-9_]+)(\s*=\s*)(.*)$/);
    if (!m) return line;
    const kl = m[3].toLowerCase();
    if (!want.has(kl)) return line;
    seen.add(kl);
    let v = want.get(kl);
    if (kl.startsWith('mode_')) v = truthy(v) ? 'enabled' : 'disabled';
    return m[2] + m[3] + m[4] + v;
  });
  const unknown = [...want.keys()].filter((k) => !seen.has(k));
  if (unknown.length) {
    while (out.length && out[out.length - 1] === '') out.pop();
    out.push('', '', '## keys this template has no line for', ...unknown.map((k) => `${k} = ${want.get(k)}`), '');
  }
  return { text: out.join('\n'), unknown };
}

const truthy = (v) => /^(enabled|on|1|true|yes)$/i.test(String(v || '').trim());

// Each firmware MODE_* key with the app's mode `key` and its group.
export const MODE_FIELDS = [
  { cfg: 'mode_iso8601_std', key: 'iso8601', group: 'date' },
  { cfg: 'mode_iso_ordinal', key: 'ordinal', group: 'date' },
  { cfg: 'mode_iso_week', key: 'isoweek', group: 'date' },
  { cfg: 'mode_unix', key: 'unix', group: 'date' },
  { cfg: 'mode_julian_date', key: 'julian', group: 'date' },
  { cfg: 'mode_modified_jd', key: 'mjd', group: 'date' },
  { cfg: 'mode_weekday', key: 'weekday', group: 'weekday' },
  { cfg: 'mode_wdy_mm_dd', key: 'wdy_mm_dd', group: 'weekday' },
  { cfg: 'mode_weekda_dd', key: 'weekda_dd', group: 'weekday' },
  { cfg: 'mode_show_offset', key: 'offset', group: 'timerow' },
  { cfg: 'mode_show_tz_name', key: 'tz', group: 'timerow' },
  { cfg: 'mode_lst', key: 'sidereal', group: 'timerow' },
  { cfg: 'mode_solar', key: 'solar', group: 'timerow', alias: ['mode_sundial'] },
  { cfg: 'mode_sun', key: 'sun', group: 'astro' },
  { cfg: 'mode_sun_azel', key: 'sun_azel', group: 'astro' },
  { cfg: 'mode_moon', key: 'moon', group: 'astro' },
  { cfg: 'mode_grid', key: 'grid', group: 'astro' },
  { cfg: 'mode_latlon', key: 'latlon', group: 'astro' },
  { cfg: 'mode_dark', key: 'dark', group: 'astro' },
  { cfg: 'mode_star', key: 'star', group: 'astro' },
  { cfg: 'mode_tempcomp', key: 'tempcomp', group: 'diag' },
  { cfg: 'mode_adev', key: 'adev', group: 'diag' },
  { cfg: 'mode_zone2', key: 'zone2', group: 'timerow' },
];

/// The part of the app's state that a config.txt decides, read as the clock reads the file
/// (clock-settings.js). A key that is not in it has the clock's power-on value. With automatic
/// brightness there is no `brightness` in the answer: the app's own number stays.
/// What only the app has (theme, panels, sim, gamma, marquee) is not in here.
export function configToState(text = DEFAULT_CONFIG) {
  const c = readSettings(text), own = Object.fromEntries(Object.entries(POWER_ON).map(([k, v]) => [k.toLowerCase(), v]));
  const val = (k) => (c.has(k) ? c.get(k).value : own[k]), is = (k) => meaning(k, val(k));
  const on = (f) => [f.cfg, ...(f.alias || [])].some((k) => /^(enabled|on|1)$/i.test(val(k) || ''));
  // The first mode of a group that is on.
  const first = (group) => { const f = MODE_FIELDS.find((x) => x.group === group && on(x)); return f && f.key; };
  const seconds = (k) => parseInt(val(k), 10) || 0;                       // 0 is never
  const zone = val('zone_override') || '', bright = brightnessOf(val('brightness'));
  return {
    modesEnabled: Object.fromEntries(MODE_FIELDS.filter(on).map((f) => [f.key, true])),
    dateFormat: first('date') || 'iso8601',
    weekdayFmt: first('weekday') || 'off',
    timeRow: is('mode_show_offset') ? 'offset' : is('mode_show_tz_name') ? 'tz' : 'std',
    astroFmt: first('astro') || 'off',
    colon: is('colon_mode'),
    astroDwell: meaning('page_ms', c.has('page_ms') ? val('page_ms') : val('astro_page_ms')),   // the old name of the key
    tol1: seconds('tolerance_time_1ms'), tol10: seconds('tolerance_time_10ms'), tol100: seconds('tolerance_time_100ms'),
    utc: /^etc\/utc$/i.test(zone),
    tzOverride: zone || 'auto',                                           // auto: from the position
    text: c.has('text') ? val('text') : 'HELLO',
    countdownTo: c.has('countdown_to') ? is('countdown_to') : 0,
    // The brightness curve: light sensor in, display out, both 0 to 4095.
    dacCurve: [1, 2, 3, 4, 5].map((i) => { const [adc, dac] = is('bs' + i).split(',').map(Number); return { adc, dac }; }),
    brightLock: bright != null, ...(bright == null ? {} : { brightness: bright }),
    matrixFreq: val('matrix_frequency') || '',                            // Hz
  };
}
