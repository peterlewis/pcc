// review.js: the time line of REWIND, over everything that the recorder has.
//
// prepReview() makes a model of it: when the clock was there, three tracks (die temperature, satellites, drift) and the
// moment that is shown, playT. drawReview() paints the model in the frame of the other charts. tAtX() says which moment
// is under the pointer. The tracks come from the recorder's summaries; the frame at playT comes from its lines, which
// streamreplay.js plays again.

import { c2d, clear, dateTicks, frame, say, signed, tag, yTicks } from './charts.js?v=117';
import { decimate } from './decimate.js?v=2';
import { joined, usualStep } from './readings.js?v=3';

const BAR = 13, GAP = 5;                          // px: the bar on top, and the space between two tracks
const TRACKS = [
  { key: 'temp', name: 'die °C', ink: 'acq', digits: 0 },
  { key: 'sats', name: 'satellites used', ink: 'txt', digits: 0 },
  { key: 'ppm', name: 'drift, ppm', ink: 'led', digits: 1 },
];

/// The points of a track, each with the number of its line. A line ends where the clock was away, and where this reading
/// stopped. The runs and the points come from different records, so a point can stand a little inside the time without
/// the clock: the middle of that time is where one line ends and the next one begins.
function inLines(points, runs) {
  const away = runs.slice(1).map((r, i) => (runs[i].t1 + r.t0) / 2), step = usualStep(points);
  let line = 0, next = 0;
  return points.map((p, i) => {
    let ends = i > 0 && !joined(points[i - 1], p, step);
    while (away[next] < p.t) { next++; ends = true; }
    return { ...p, line: ends ? ++line : line };
  });
}

/// `runs`: [{ t0, t1 }], when the clock sent its lines, oldest first. `points`: { temp, sats, ppm }, each [{ t, v }].
/// All times are in seconds, the whole goes from tMin to tMax.
export function prepReview({ tMin, tMax, runs = [], points = {}, source = '' }) {
  if (!(tMin < tMax)) tMax = tMin + 1;
  const there = runs.map((r) => ({ t0: Math.max(tMin, r.t0), t1: Math.min(tMax, r.t1) })).filter((r) => r.t1 > r.t0);
  const tracks = TRACKS.map((k) => ({ ...k, pts: inLines((points[k.key] || []).filter((p) => p.v != null && Number.isFinite(p.v)).sort((a, b) => a.t - b.t), there) }));
  return { source, runs: there, tracks, tMin, tMax, playT: tMax, _plot: null };
}

/// The moment at `x` px of the picture.
export function tAtX(R, x) { const p = R._plot; return p ? R.tMin + Math.max(0, Math.min(1, (x - p.x0) / p.w)) * (R.tMax - R.tMin) : R.tMin; }

export function drawReview(canvas, tok, R, nothing = 'NOTHING RECORDED YET') {
  const { ctx, w, h } = c2d(canvas);
  clear(ctx, w, h, tok);
  if (!R) { say(ctx, w, h, tok, nothing); return; }
  const fr = frame(ctx, w, h, tok, { ml: 41 }), X = (t) => fr.X((t - R.tMin) / (R.tMax - R.tMin));
  R._plot = { x0: fr.m.l, w: fr.iw };
  dateTicks(ctx, tok, fr, R.tMin, R.tMax);

  // Green: the clock was there.
  ctx.fillStyle = tok.lock; ctx.globalAlpha = 0.55;
  for (const r of R.runs) ctx.fillRect(X(r.t0), fr.m.t + 1, Math.max(1, X(r.t1) - X(r.t0)), BAR);
  ctx.globalAlpha = 1;

  const high = (fr.ih - BAR - GAP) / R.tracks.length;
  R.tracks.forEach((k, i) => {
    const t = fr.m.t + BAR + GAP + i * high, ih = high - GAP, lane = { ...fr, m: { ...fr.m, t }, ih, Y: (f) => t + (1 - f) * ih };
    ctx.strokeStyle = tok.lineSoft || tok.line; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(fr.m.l, t - GAP / 2); ctx.lineTo(fr.m.l + fr.iw, t - GAP / 2); ctx.stroke();
    if (k.pts.length) {
      const least = k.pts.reduce((a, p) => Math.min(a, p.v), Infinity), most = k.pts.reduce((a, p) => Math.max(a, p.v), -Infinity), digits = most - least < 1 ? Math.max(1, k.digits) : k.digits;
      const pad = Math.max((most - least) * 0.2, 0.5 * 10 ** -digits), lo = least - pad, hi = most + pad, Y = (v) => lane.Y((v - lo) / (hi - lo));
      yTicks(ctx, tok, lane, (signed(least, digits) === signed(most, digits) ? [most] : [least, most]).map((v) => ({ v, f: (v - lo) / (hi - lo) })), (v) => signed(v, digits));
      // One point for each pixel.
      ctx.strokeStyle = tok[k.ink]; ctx.lineWidth = 1.25; ctx.beginPath();
      let last = null;
      for (const p of decimate(k.pts, Math.max(3, fr.iw | 0))) {
        if (last && last.line === p.line) ctx.lineTo(X(p.t), Y(p.v)); else { ctx.moveTo(X(p.t), Y(p.v)); ctx.lineTo(X(p.t) + 1, Y(p.v)); }
        last = p;
      }
      ctx.stroke();
    }
    tag(ctx, tok, lane, 'tl', k.pts.length ? k.name : k.name + ': not recorded', k.pts.length ? tok[k.ink] : tok.txt3);
  });

  // the moment that is shown
  const x = Math.round(X(R.playT)) + 0.5;
  ctx.strokeStyle = tok.led; ctx.fillStyle = tok.led; ctx.lineWidth = 1;
  ctx.beginPath(); ctx.moveTo(x, fr.m.t); ctx.lineTo(x, fr.m.t + fr.ih); ctx.stroke();
  ctx.fillRect(x - 2.5, fr.m.t - 3, 5, BAR + 4);
}
