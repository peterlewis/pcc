// astro-fw.js: the sun, the moon and the grid square, worked out as the clock's own firmware does it (astro.c), so that a
// page and the clock's display say the same. Only the moon's place in the sky is the app's own: the clock shows its phase.
// Times are in milliseconds, angles in degrees. No DOM.

const RAD = Math.PI / 180, DAY = 86400e3, MONTH = 29.53059;
const sin = (deg) => Math.sin(deg * RAD), cos = (deg) => Math.cos(deg * RAD);
const half = (deg) => (((deg % 360) + 540) % 360) - 180;                      // -180 up to 180
const since2000 = (ms) => ms / DAY - 10957.5;                                 // days since 2000-01-01 12:00 UTC

/// Where a body with this right ascension and declination stands: over which point of the earth, and in the sky of lat, lon.
function place(ms, lat, lon, ra, dec) {
  const subLon = half(ra - 15 * (18.697374558 + 24.06570982441908 * since2000(ms))), h = lon - subLon;
  const el = Math.asin(sin(lat) * sin(dec) + cos(lat) * cos(dec) * cos(h)) / RAD;
  const az = Math.atan2(sin(h), cos(h) * sin(lat) - Math.tan(dec * RAD) * cos(lat)) / RAD + 180;
  return { subLat: dec, subLon, el, az: az % 360 };
}

/// The sun among the stars. `mean`: where it would stand if it went round evenly.
function sun(ms) {
  const n = since2000(ms), g = 357.528 + 0.9856003 * n, mean = 280.46 + 0.9856474 * n, long = mean + 1.915 * sin(g) + 0.02 * sin(2 * g), tilt = 23.439 - 0.0000004 * n;
  return { mean, ra: Math.atan2(cos(tilt) * sin(long), cos(long)) / RAD, dec: Math.asin(sin(tilt) * sin(long)) / RAD };
}
export function sunPos(ms, lat, lon) { const { ra, dec } = sun(ms); return place(ms, lat, lon, ra, dec); }

/// Sunrise and sunset in the UTC day of `ms`, or null on a day without them. The clock takes the sun's place at 12:00 UTC,
/// has it rise when its middle is 0.833° under the horizon (air bends the light), and shows the nearest minute.
export function sunTimes(ms, lat, lon) {
  const noon = Math.floor(ms / DAY) * DAY + DAY / 2, { mean, ra, dec } = sun(noon), top = half(ra - mean) - lon;      // from 12:00 to the sun's highest point
  const arc = Math.acos((sin(-0.833) - sin(lat) * sin(dec)) / (cos(lat) * cos(dec))) / RAD;
  if (Number.isNaN(arc)) return null;
  const when = (deg) => new Date(Math.round((noon + deg / 360 * DAY) / 60e3) * 60e3);
  return { rise: when(top - arc), set: when(top + arc) };
}

const PHASES = ['NEW', 'WAXING CRESCENT', 'FIRST QUARTER', 'WAXING GIBBOUS', 'FULL', 'WANING GIBBOUS', 'LAST QUARTER', 'WANING CRESCENT'];
/// The moon, its `age` in days since it was new, and how much of it is lit (0 to 1).
export function moonPos(ms, lat, lon) {
  const n = since2000(ms), long = 218.316 + 13.176396 * n + 6.289 * sin(134.963 + 13.064993 * n), b = 5.128 * sin(93.272 + 13.22935 * n), tilt = 23.439;
  const ra = Math.atan2(sin(long) * cos(tilt) - Math.tan(b * RAD) * sin(tilt), cos(long)) / RAD, dec = Math.asin(sin(b) * cos(tilt) + cos(b) * sin(tilt) * sin(long)) / RAD;
  const age = (((n - 5.26) % MONTH) + MONTH) % MONTH;
  return { ...place(ms, lat, lon, ra, dec), age, illum: (1 - Math.cos(2 * Math.PI * age / MONTH)) / 2, phaseName: PHASES[Math.floor(age / MONTH * 8 + 0.5) % 8] };
}

/// The Maidenhead grid square in six characters, as "IO91xl".
export function maidenhead(lat, lon) {
  const x = Math.min(359.99999999, lon + 180), y = Math.min(179.99999999, lat + 90), letter = (n, from) => String.fromCharCode(from.charCodeAt(0) + Math.floor(n));
  return letter(x / 20, 'A') + letter(y / 10, 'A') + Math.floor(x % 20 / 2) + Math.floor(y % 10) + letter(x % 2 * 12, 'a') + letter(y % 1 * 24, 'a');
}
