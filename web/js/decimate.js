// decimate.js: a long row of readings with about one for each pixel, for the timeline of a recording.

/// About `target` of the `points` ({ t, v }), in their order: the first, the last, and the peaks between them. A short row
/// stays as it is. (Largest Triangle Three Buckets, Sveinn Steinarsson, 2013: of each bucket, the point that makes the
/// largest triangle with the point kept before it and the middle of the next bucket.)
export function decimate(points, target) {
  const n = points.length, size = (n - 2) / (target - 2);
  if (target < 3 || n <= target * 1.5) return points;
  const kept = [points[0]], bucket = (i) => points.slice(Math.floor(i * size) + 1, Math.min(n, Math.floor((i + 1) * size) + 1));
  for (let i = 0; i < target - 2; i++) {
    const last = kept.at(-1), next = bucket(i + 1), t = next.reduce((s, p) => s + p.t, 0) / next.length, v = next.reduce((s, p) => s + p.v, 0) / next.length;
    let best = null, most = -1;
    for (const p of bucket(i)) {
      const area = Math.abs((last.t - t) * (p.v - last.v) - (last.t - p.t) * (v - last.v));
      if (area > most) { most = area; best = p; }
    }
    kept.push(best);
  }
  kept.push(points[n - 1]);
  return kept;
}
