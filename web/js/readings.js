// readings.js: how the rooms write down a measurement, and the numbers that are worked out from several of them.
// What was not measured is null, and a dash on the page.

/// `v` with `digits` decimals and its unit, or a dash when there is no number.
export const num = (v, digits = 0, unit = '') => (Number.isFinite(v) ? v.toFixed(digits) + unit : '—');

/// A fix as the receiver gives it: '3D' or '2D', or 'FIX' when it did not say which (realdev.js: type null).
export const fixKind = (fix) => ({ 3: '3D', 2: '2D' }[fix.type] || 'FIX');
export const fixName = (fix) => (!fix.valid ? 'NO FIX' : fixKind(fix) === 'FIX' ? 'FIX' : fixKind(fix) + ' FIX');

/// A small time in microseconds as [number, unit]: under one microsecond in whole nanoseconds.
export const tiny = (us) => (us == null ? ['—', 'ns'] : us < 1 ? [num(us * 1000), 'ns'] : [num(us, 1), 'µs']);
/// How long something has lasted, from seconds, as [number, unit].
export const lasted = (s) => (s < 600 ? [num(s, s % 1 ? 1 : 0), 's'] : s < 36000 ? [num(s / 60), 'min'] : [num(s / 3600, 1), 'h']);

/// How far a record reaches, from seconds, in words: '38 min', '3.2 h', '29.6 days'.
export const reach = (s) => {
  const [n, unit] = s < 3570 ? [Math.round(s / 60), ' min'] : s < 2 * 86400 ? [s / 3600, ' h'] : [s / 86400, ' days'];
  return n.toFixed(1).replace('.0', '') + unit;
};

/// 'locked' while pulses come, 'holdover' when the last one is more than three seconds old, 'none' before the first
/// one (times in seconds). The clock's own flag for a pulse is set by the first one and stays set.
export const lockState = ({ lastEdge, now }) => (!lastEdge ? 'none' : now - lastEdge <= 3 ? 'locked' : 'holdover');

/// The usual step of points that all come from one record, in seconds.
export function usualStep(points) {
  const steps = points.slice(1).map((p, i) => p.t - points[i].t).sort((a, b) => a - b);
  return Math.max(1, steps[steps.length >> 1] || 0);
}
/// Two points of a record belong together, with nothing missing between them: they are no more than three steps apart. A
/// recorded point has its own `step`; the live ones come faster.
export const joined = (a, b, step) => b.t - a.t <= 3 * Math.max(a.step || step, b.step || step);

/// Two records of one thing as one list: the points of `own` and, where it has none, those of `rows`. Both are in the
/// order of time. A row that is less than `apart` seconds from a point of `own` is left out: half of the row's `step`,
/// as it stands for the time around it. In a gap of `own` each row counts, however short the gap is.
export function filled(own, rows, apart = (r) => r.step / 2) {
  const late = 3 * usualStep(own);
  let i = 0;
  const far = rows.filter((r) => {
    while (i < own.length && own[i].t < r.t) i++;
    const least = own[i]?.t - own[i - 1]?.t > late ? 1 : apart(r);
    return !(own[i]?.t - r.t < least) && !(r.t - own[i - 1]?.t < least);
  });
  return [...own, ...far].sort((a, b) => a.t - b.t);
}

const middle = (v) => { const s = [...v].sort((a, b) => a - b), h = s.length >> 1; return s.length % 2 ? s[h] : (s[h - 1] + s[h]) / 2; };

/// What the pulses of a list ({ us }) did, in microseconds, or null for fewer than two: `mid` their middle, `sigma`
/// the spread (one standard deviation), `span` from the first to the last of them, `limit` the half height of a scale
/// that holds them all. A capture that went wrong lies a whole millisecond away (the count of milliseconds was
/// behind): it is counted in `odd` and left out of the rest. The other pulses of a real clock stay within 0.3.
export function pulses(list) {
  if (list.length < 2) return null;
  const mid = middle(list.map((p) => p.us)), all = list.map((p) => p.us - mid);
  const far = Math.max(1, 8 * 1.4826 * middle(all.map(Math.abs)));
  const kept = all.filter((v) => Math.abs(v) <= far);
  let sum = 0, lo = 0, hi = 0;
  for (const v of kept) { sum += v; lo = Math.min(lo, v); hi = Math.max(hi, v); }
  const mean = sum / kept.length, sigma = Math.sqrt(kept.reduce((a, v) => a + (v - mean) ** 2, 0) / kept.length);
  return { mid, sigma, span: hi - lo, odd: all.length - kept.length, limit: Math.max(0.1, 1.15 * Math.max(-lo, hi)) };
}

/// The error of the 32 kHz crystal over its temperature, from one value ({ temp, ppm }) for each calibration:
/// ppm = k0 + k1·x + k2·x², x = temp − 25. It needs 30 values over 8 degrees (`ready`); until then there is no curve.
/// Under 15 degrees the bend cannot be told from the noise, so it is a line (`lineOnly`).
export function driftFit(samples) {
  const n = samples.length;
  let lo = Infinity, hi = -Infinity;
  for (const p of samples) { lo = Math.min(lo, p.temp); hi = Math.max(hi, p.temp); }
  const spread = n ? hi - lo : 0, lineOnly = spread < 15, fit = { n, spread, tMin: lo, tMax: hi, ready: n >= 30 && spread >= 8, lineOnly, k0: null, k1: null, k2: null, rms: null };
  if (!fit.ready) return fit;
  // Least squares: the sums of the powers of x, then the equations solved by elimination.
  const size = lineOnly ? 2 : 3, M = Array.from({ length: size }, () => new Array(size + 1).fill(0));
  for (const p of samples) {
    const x = [1, p.temp - 25, (p.temp - 25) ** 2];
    for (let r = 0; r < size; r++) { for (let c = 0; c < size; c++) M[r][c] += x[r] * x[c]; M[r][size] += x[r] * p.ppm; }
  }
  for (let c = 0; c < size; c++) {
    let top = c;
    for (let r = c + 1; r < size; r++) if (Math.abs(M[r][c]) > Math.abs(M[top][c])) top = r;
    [M[c], M[top]] = [M[top], M[c]];
    for (let r = 0; r < size; r++) if (r !== c) { const f = M[r][c] / M[c][c]; for (let k = c; k <= size; k++) M[r][k] -= f * M[c][k]; }
  }
  const [k0, k1, k2 = 0] = M.map((row, i) => row[size] / row[i]);
  const rms = Math.sqrt(samples.reduce((a, p) => { const x = p.temp - 25; return a + (p.ppm - k0 - k1 * x - k2 * x * x) ** 2; }, 0) / n);
  return { ...fit, k0, k1, k2, rms };
}
