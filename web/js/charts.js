// charts.js — flat instrument-grade canvas charts for PCC Web.
// Discipline: hairline graticules, square markers, mono labels, no gradients, no glow.

import { pulses } from './readings.js?v=3';
import { onGlobe } from './land.js?v=1';

export { loadLand } from './land.js?v=1';

const TAU = Math.PI * 2;

// Should a ground-trail polyline BREAK between consecutive points a→b? Trail history deliberately
// persists across a disconnect (recorded history is a feature) — but a reconnect minutes later
// would otherwise draw a straight chord from each sat's last pre-disconnect point to wherever it
// is now, slicing across the globe/map. Break on: a real time gap (points land every 30–45 s, so
// >150 s = a gap), a missing-timestamp boundary (history saved before points carried `t`), an
// implausible jump for a single step (legacy no-t points; even a LEO track moves ≲3° per step),
// or a dateline wrap (`wrapLon`, the equirectangular map's seam).
export function trailBreak(a, b, wrapLon) {
  const dLon = Math.abs(b.lon - a.lon);
  if (wrapLon && dLon > 180) return true;                                 // map seam crossing
  // An impossible single step breaks UNCONDITIONALLY — even a fast sim track moves ≲4° per
  // 30–45 s point, so >12° is a data boundary whatever the timestamps claim.
  if (Math.abs(b.lat - a.lat) + Math.min(dLon, 360 - dLon) > 12) return true;
  if (a.t != null && b.t != null) {
    const dt = b.t - a.t;
    return dt > 150 || dt < 0;      // real time gap — or incoherent (backwards) time = boundary
  }
  return (a.t != null) !== (b.t != null);                                 // old/new history boundary
}

export function c2d(canvas) {
  const w = canvas.clientWidth || 300, h = canvas.clientHeight || 150;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
    canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
  }
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return { ctx, w, h };
}

const FONT = '11px "B612 Mono", monospace', LETTER = 7.15;      // px that a letter of it takes

function clear(ctx, w, h, tok) { ctx.clearRect(0, 0, w, h); ctx.fillStyle = tok.inset; ctx.fillRect(0, 0, w, h); }

function sq(ctx, x, y, s) { ctx.fillRect(x - s / 2, y - s / 2, s, s); }

// The scale mark for a frame of that half height: the largest of 1, 2 and 5 times a power of ten that is not above it.
const roundMark = (half) => { const p = 10 ** Math.floor(Math.log10(half)); return [5, 2, 1].map((k) => k * p).find((v) => v <= half); };
/// A number for a label, with a real minus sign.
const signed = (v, digits = 0) => v.toFixed(digits).replace('-', '−');
/// The margin for the labels beside a frame: the smaller of two that holds the longest of them.
const gutter = (labels) => (labels.every((s) => String(s).length <= 4) ? 34 : 55);
/// A text where there is nothing to draw: a line for each sentence, and more where the picture is narrow.
function say(ctx, w, h, tok, text) {
  const most = Math.floor((w - 26) / LETTER), lines = [];
  for (const sentence of text.split(/(?<=\.) /)) {
    lines.push('');
    for (const word of sentence.split(' ')) {
      const line = lines.pop(), more = line ? line + ' ' + word : word;
      if (more.length <= most || !line) lines.push(more); else lines.push(line, word);
    }
  }
  ctx.font = FONT; ctx.fillStyle = tok.txt3; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  lines.forEach((line, i) => ctx.fillText(line, w / 2, h / 2 + 17 * (i - (lines.length - 1) / 2)));
}
export function drawNothing(canvas, tok, text) { const { ctx, w, h } = c2d(canvas); clear(ctx, w, h, tok); say(ctx, w, h, tok, text); }
const inLast = (sec) => 'IN THE LAST ' + (sec >= 7200 ? Math.round(sec / 3600) + ' H' : Math.round(sec / 60) + ' MIN');
/// The points from `from` on, and the last one before them: a line comes into the frame from there.
const since = (pts, from) => { const i = pts.findIndex((p) => p.t >= from); return i < 0 ? [] : pts.slice(Math.max(0, i - 1)); };

// A line through points in the order of their time. The pen is lifted where a value is missing and across a gap, more
// than 3 times the usual `step` in seconds. A recorded point has its own `step`: the live ones after it come faster.
function trace(ctx, pts, X, Y, key, step) {
  let last = null, alone = null;
  const dot = () => { if (alone) ctx.lineTo(X(alone.t) + 1, Y(alone[key])); };      // a value between two gaps
  ctx.beginPath();
  for (const p of pts) {
    if (p[key] == null || !Number.isFinite(p[key])) { last = null; continue; }
    if (last && p.t - last.t <= 3 * (last.step || step)) { ctx.lineTo(X(p.t), Y(p[key])); alone = null; }
    else { dot(); ctx.moveTo(X(p.t), Y(p[key])); alone = p; }
    last = p;
  }
  dot(); ctx.stroke();
}
/// The usual step of rows that all come from one record.
function usualStep(rows) {
  const steps = rows.slice(1).map((r, i) => r.t - rows[i].t).sort((a, b) => a - b);
  return Math.max(1, steps[steps.length >> 1] || 0);
}

// The colour of a track by the first letter of its satellite's name: the satellite itself may have set.
const SYSTEM_TOK = { G: 'gps', R: 'glo', E: 'gal', C: 'bds', J: 'txt2' };
const trackColor = (tok, key) => tok[SYSTEM_TOK[key[0]]] || tok.txt3;

// ---------------------------------------------------------------- sky plot
export function drawSky(canvas, tok, data, opts) {
  const { ctx, w, h } = c2d(canvas);
  clear(ctx, w, h, tok);
  const cx = w / 2, cy = h / 2, R = Math.min(w, h) / 2 - 22;
  const pt = (az, el) => {
    const r = (90 - Math.max(-4, el)) / 90 * R;
    return [cx + r * Math.sin(az * Math.PI / 180), cy - r * Math.cos(az * Math.PI / 180)];
  };

  // signal-density field — per-sat soft radial blobs, C/N0 ramped red(weak)→green(strong),
  // accumulated additively into a continuous KDE-style field (current sats + decimated trails)
  if (opts.heatmap) {
    // inset is a dark screen in both shipping themes; stay robust if it ever goes light
    const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})/i.exec(tok.inset || '') ||
      /(\d+)\D+(\d+)\D+(\d+)/.exec(tok.inset || '');
    const nb = m ? (m[0][0] === '#' || /[a-f]/i.test(m[1]) ? 16 : 10) : 10;
    const lum = m ? (parseInt(m[1], nb) * 0.299 + parseInt(m[2], nb) * 0.587 + parseInt(m[3], nb) * 0.114) : 0;
    const onLight = lum > 140, k = onLight ? 2.2 : 1;   // lift a touch if bg is bright
    // The heatmap is a SKY-OCCUPANCY density field, not a C/N0 quality field — one honest meaning that
    // holds for both the live buffer and the computed long-window tracks (which have no measured C/N0).
    // Signal quality is shown by the sat markers (SIZE = C/N0) and the C/N0 charts. Single amber hue;
    // intensity comes from blob overlap under 'lighter', so dense sky reads bright, gaps read dark.
    const hm = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})/i.exec(tok.acq || '');
    const amb = hm ? (parseInt(hm[1], 16) + ',' + parseInt(hm[2], 16) + ',' + parseInt(hm[3], 16)) : '232,166,74';
    const blob = (x, y, rad, a) => {
      const g = ctx.createRadialGradient(x, y, 0, x, y, rad);
      g.addColorStop(0, 'rgba(' + amb + ',' + Math.min(0.5, a * k).toFixed(3) + ')');   // cap keeps multiply from over-darkening
      g.addColorStop(1, 'rgba(' + amb + ',0)');
      ctx.fillStyle = g; ctx.beginPath(); ctx.arc(x, y, rad, 0, TAU); ctx.fill();
    };
    ctx.save();
    ctx.beginPath(); ctx.arc(cx, cy, R, 0, TAU); ctx.clip();     // keep blobs inside the sky disc
    ctx.globalCompositeOperation = onLight ? 'multiply' : 'lighter';
    // trail history — newest-first, ≥10 px apart, ≤32 samples per sat: a soft base field of
    // travelled sky. Points without cn0 (older persisted history) still contribute at neutral
    // quality — dropping them left the heatmap with no history at all, i.e. a dead control.
    // The sample budget per sat scales with the SPAN (one per ~2 min of it, 32..720; ≥10 px apart still
    // dedupes), so a 24 h span paints the whole travelled sky and 45 min stays a soft halo.
    const hmCap = Math.max(32, Math.min(720, Math.round((opts.trailAge || 2700) / 120)));
    for (const tr of data.trails.values()) {
      let lx = -1e9, ly = -1e9, n = 0;
      for (let i = tr.length - 1; i >= 0 && n < hmCap; i--) {
        const p = tr[i];
        if (p.el < 0) continue;
        const [x, y] = pt(p.az, p.el);
        if ((x - lx) * (x - lx) + (y - ly) * (y - ly) < 100) continue;
        blob(x, y, 26, 0.05); lx = x; ly = y; n++;
      }
    }
    // current sats — the design blob: radius 30, centre alpha .16 (bright foreground)
    for (const s of data.sats) {
      if (!(s.el > 0)) continue;
      const [x, y] = pt(s.az, s.el);
      blob(x, y, 30, 0.16);
    }
    ctx.restore();   // resets clip, globalCompositeOperation, fillStyle; globalAlpha never touched
  }

  // below the measured horizon (horizon.js), direction by direction
  if (opts.horizon && opts.horizon.heights) {
    ctx.beginPath();
    opts.horizon.heights.forEach((el, i, all) => {
      if (!(el > 0)) return;
      const wide = TAU / all.length, from = i * wide - TAU / 4, r = (90 - el) / 90 * R;
      ctx.moveTo(cx + R * Math.cos(from), cy + R * Math.sin(from));
      ctx.arc(cx, cy, R, from, from + wide); ctx.arc(cx, cy, r, from + wide, from, true); ctx.closePath();
    });
    ctx.fillStyle = tok.line2; ctx.globalAlpha = 0.45; ctx.fill(); ctx.globalAlpha = 1;
  }

  // graticule
  ctx.strokeStyle = tok.line; ctx.lineWidth = 1;
  for (const el of [0, 30, 60]) { ctx.beginPath(); ctx.arc(cx, cy, (90 - el) / 90 * R, 0, TAU); ctx.stroke(); }
  ctx.beginPath();
  for (let a = 0; a < 360; a += 30) {
    ctx.moveTo(cx, cy);
    ctx.lineTo(cx + R * Math.sin(a * Math.PI / 180), cy - R * Math.cos(a * Math.PI / 180));
  }
  ctx.globalAlpha = 0.6; ctx.stroke(); ctx.globalAlpha = 1;
  ctx.strokeStyle = tok.line2; ctx.beginPath(); ctx.arc(cx, cy, R, 0, TAU); ctx.stroke();
  ctx.fillStyle = tok.txt3; ctx.font = FONT; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillText('N', cx, cy - R - 11); ctx.fillText('S', cx, cy + R + 11);
  ctx.fillText('E', cx + R + 11, cy); ctx.fillText('W', cx - R - 11, cy);
  ctx.font = FONT; ctx.textAlign = 'left';
  ctx.fillText('30°', cx + 3, cy - (60 / 90) * R - 5);
  ctx.fillText('60°', cx + 3, cy - (30 / 90) * R - 5);

  // trails (age-faded). The fade normalises over the SPAN control, so a shorter span fades to nothing
  // over its own length — same visual language as the long one, just a shorter ribbon. The span is the
  // whole ribbon: a 24 h span draws 24 h of each track (thin and faint at the old end), never a capped
  // 45 min with the rest handed to the heatmap. Segments are batched per alpha step (20 steps), so a
  // long recorded span costs a few dozen strokes per sat rather than one per minute of track.
  if (opts.trails) {
    const now = data.now;
    const span = opts.lineAge || opts.trailAge || 5400;
    // A recorded track has one point per minute or two (pccd decimates to the window); the live buffer
    // one per 30 s. A gap past that is a disconnect — don't bridge it.
    const gapMax = Math.max(150, Math.min(900, span / 240));
    ctx.lineWidth = 1;
    for (const [key, tr] of data.trails) {
      ctx.strokeStyle = trackColor(tok, key);
      let curA = -1;
      for (let i = 1; i < tr.length; i++) {
        if (tr[i].el < -2 || tr[i - 1].el < -2) continue;
        if (tr[i].t - tr[i - 1].t > gapMax) continue;
        const age = (now - tr[i].t) / span;
        if (age > 1) continue;
        const a = Math.round((0.55 * (1 - age) + 0.04) * 20) / 20;
        if (a !== curA) { if (curA >= 0) ctx.stroke(); ctx.globalAlpha = a; ctx.beginPath(); curA = a; }
        const [x0, y0] = pt(tr[i - 1].az, tr[i - 1].el);
        const [x1, y1] = pt(tr[i].az, tr[i].el);
        if (Math.hypot(x1 - x0, y1 - y0) < R) { ctx.moveTo(x0, y0); ctx.lineTo(x1, y1); }
      }
      if (curA >= 0) ctx.stroke();
    }
    ctx.globalAlpha = 1;
  }

  // sun & moon
  if (data.sun && data.sun.el > -6) {
    const [x, y] = pt(data.sun.az, data.sun.el);
    ctx.strokeStyle = tok.acq; ctx.fillStyle = tok.acq;
    ctx.globalAlpha = data.sun.el > 0 ? 1 : 0.4;
    ctx.beginPath(); ctx.arc(x, y, 5.5, 0, TAU); ctx.stroke();
    ctx.beginPath(); ctx.arc(x, y, 1.6, 0, TAU); ctx.fill();
    ctx.font = FONT; ctx.fillText('SUN', x + 8, y + 3); ctx.globalAlpha = 1;
  }
  if (data.moon && data.moon.el > -6) {
    const [x, y] = pt(data.moon.az, data.moon.el);
    ctx.strokeStyle = tok.txt2; ctx.fillStyle = tok.txt2;
    ctx.globalAlpha = data.moon.el > 0 ? 1 : 0.4;
    ctx.beginPath(); ctx.arc(x, y, 4.5, 0, TAU); ctx.stroke();
    ctx.beginPath(); ctx.arc(x, y, 4.5, -Math.PI / 2, Math.PI / 2, data.moon.illum < 0.5); ctx.fill();
    ctx.font = FONT; ctx.fillText('MOON', x + 8, y + 3); ctx.globalAlpha = 1;
  }

  // satellites: size = C/N0, filled = used, faint = no signal. One without a direction has no place here (null).
  ctx.font = FONT; ctx.textAlign = 'left';
  for (const s of data.sats) {
    if (!(s.el > 0)) continue;
    const [x, y] = pt(s.az, s.el);
    const col = tok[s.tok];
    const size = 3.5 + 5.5 * cn0Part(s.cn0);
    ctx.fillStyle = col; ctx.strokeStyle = col;
    if (s.used !== false) sq(ctx, x, y, size);
    else { ctx.globalAlpha = s.cn0 == null ? 0.4 : 0.75; ctx.strokeRect(x - size / 2, y - size / 2, size, size); ctx.globalAlpha = 1; }
    if (opts.labels) { ctx.fillStyle = tok.txt3; ctx.fillText(s.key, x + size / 2 + 3, y + 3); }
  }

  // Connected recording depth (opts.accNote): the trail buffer is younger than the TRAIL
  // window — state the recorded depth so a short ribbon reads as honest, not broken.
  if (opts.accNote) {
    ctx.font = FONT; ctx.fillStyle = tok.txt3; ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic';
    ctx.fillText(opts.accNote, 8, h - 8);
  }
  if (opts.horizon) {
    ctx.font = FONT; ctx.fillStyle = tok.txt3; ctx.textAlign = 'right'; ctx.textBaseline = 'alphabetic';
    ctx.fillText(opts.horizon.note, w - 8, h - 8);
  }
}

// ---------------------------------------------------------------- generic XY frame
function frame(ctx, w, h, tok, o = {}) {
  const m = { l: o.ml ?? 34, r: o.mr ?? 13, t: o.mt ?? 8, b: o.mb ?? 21 };
  const iw = w - m.l - m.r, ih = h - m.t - m.b;
  ctx.strokeStyle = tok.lineSoft || tok.line; ctx.lineWidth = 1;   // chart well: 1px --line-soft (hairline economy)
  ctx.strokeRect(m.l + 0.5, m.t + 0.5, iw - 1, ih - 1);
  return { m, w, iw, ih, X: (f) => m.l + f * iw, Y: (f) => m.t + (1 - f) * ih };
}

function yTicks(ctx, tok, fr, vals, fmt) {
  ctx.font = FONT; ctx.fillStyle = tok.txt3; ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
  ctx.strokeStyle = tok.lineSoft || tok.line;   // gridlines --line-soft (Comp B)
  for (const v of vals) {
    const y = fr.Y(v.f);
    ctx.globalAlpha = 0.55; ctx.beginPath(); ctx.moveTo(fr.m.l + 1, y); ctx.lineTo(fr.m.l + fr.iw - 1, y); ctx.stroke(); ctx.globalAlpha = 1;
    ctx.fillText(fmt(v.v), fr.m.l - 5, y);
  }
}

/// The labels under a frame, [text, x] from left to right. None runs out of the picture, and where two would touch the
/// right one stays. `from`: nothing begins before it.
function below(ctx, tok, fr, marks, from = 0) {
  ctx.font = FONT; ctx.fillStyle = tok.txt3; ctx.textAlign = 'center'; ctx.textBaseline = 'top';
  let end = Infinity;
  for (const [text, x] of [...marks].reverse()) {
    const half = ctx.measureText(text).width / 2, at = Math.max(half + 2, Math.min(fr.w - half - 2, x));
    if (at + half > end - 8 || at - half < from) continue;
    ctx.fillText(text, at, fr.m.t + fr.ih + 5); end = at - half;
  }
}

/// A word in a corner of the frame ('tl', 'tr', 'bl', 'br'), on a piece of ground, so that no line crosses it.
function tag(ctx, tok, fr, corner, text, ink = tok.txt3, row = 0) {
  ctx.font = FONT;
  const wide = ctx.measureText(text).width, x = corner[1] === 'l' ? fr.m.l + 5 : fr.m.l + fr.iw - 5 - wide;
  const y = corner[0] === 't' ? fr.m.t + 4 + 13 * row : fr.m.t + fr.ih - 16 - 13 * row;
  ctx.globalAlpha = 0.8; ctx.fillStyle = tok.inset; ctx.fillRect(x - 2, y - 1, wide + 4, 13); ctx.globalAlpha = 1;
  ctx.fillStyle = ink; ctx.textAlign = 'left'; ctx.textBaseline = 'top'; ctx.fillText(text, x, y);
}

function xTimeTicks(ctx, tok, fr, h, spanSec) {
  const step = 60 * ([1, 2, 5, 10, 15, 30, 60, 120, 180, 360].find((min) => spanSec / 60 / min <= 4) || 720), marks = [];
  for (let ago = Math.floor(spanSec / step) * step; ago >= 0; ago -= step)
    marks.push([!ago ? 'now' : ago % 3600 ? '−' + ago / 60 + '′' : '−' + ago / 3600 + 'h', fr.X(1 - ago / spanSec)]);
  below(ctx, tok, fr, marks);
  nowEdge(ctx, tok, fr);
}

// THE NOW-EDGE. A strip-chart recorder has one fixed pen and the paper advances under it; these
// plots work the same way, so the right-hand edge is not merely where the data stops — it is the
// instant being measured. A 1 px LED rule states that, and it gives the eye a fixed anchor to read
// "how long ago" against instead of counting tick labels.
// It lives inside xTimeTicks deliberately: that helper is called by exactly the charts whose x-axis
// IS time, so a plot against tau (Allan deviation) or die temperature (drift fit) can never acquire
// a "now" it does not have. Marking an instant on an axis that has no instants would be decoration.
// Static, and low-alpha — the motion budget forbids a pulsing edge, and the data is what should
// carry the eye.
function nowEdge(ctx, tok, fr) {
  const x = Math.round(fr.X(1)) - 0.5;          // half-pixel: a crisp 1 px rule, not a 2 px blur
  ctx.save();
  ctx.strokeStyle = tok.led; ctx.globalAlpha = 0.5; ctx.lineWidth = 1;
  ctx.beginPath(); ctx.moveTo(x, fr.m.t + 1); ctx.lineTo(x, fr.m.t + fr.ih - 1); ctx.stroke();
  ctx.restore();
}

// ---------------------------------------------------------------- C/N0 vs elevation
// The C/N0 scale of every chart, dB-Hz. A receiver behind a window still tracks at 6: a scale from 15 put one reading in
// six below the frame.
const CN0_LO = 5, CN0_HI = 55, CN0_TICKS = [10, 20, 30, 40, 50];
const cn0Part = (v) => Math.max(0, Math.min(1, ((v ?? CN0_LO) - CN0_LO) / (CN0_HI - CN0_LO)));
const cn0Ticks = (ctx, tok, fr) => yTicks(ctx, tok, fr, CN0_TICKS.map((v) => ({ v, f: cn0Part(v) })), (v) => v);
export function drawCn0Elev(canvas, tok, sats, showMedian) {
  const { ctx, w, h } = c2d(canvas);
  clear(ctx, w, h, tok);
  sats = sats.filter((s) => s.el > 0 && s.cn0 != null);
  if (!sats.length) { say(ctx, w, h, tok, 'NO SIGNAL'); return; }
  const fr = frame(ctx, w, h, tok, { ml: 34 });
  const X = (el) => fr.X(el / 90), Y = (c) => fr.Y(cn0Part(c));
  cn0Ticks(ctx, tok, fr);
  ctx.font = FONT; ctx.fillStyle = tok.txt3; ctx.textAlign = 'center'; ctx.textBaseline = 'top';
  for (const e of [0, 30, 60, 90]) ctx.fillText(e + '°', X(e), fr.m.t + fr.ih + 4);
  ctx.textAlign = 'left';
  ctx.fillText('dB-Hz', fr.m.l + 4, fr.m.t + 3);
  for (const s of sats) {
    ctx.fillStyle = tok[s.tok]; ctx.globalAlpha = s.used === false ? 0.45 : 1;
    sq(ctx, X(s.el), Y(s.cn0), 4);
  }
  ctx.globalAlpha = 1;
  if (showMedian) {
    const bins = [];
    for (let b = 0; b < 9; b++) {
      const arr = sats.filter((s) => s.el >= b * 10 && s.el < b * 10 + 10).map((s) => s.cn0).sort((a, c) => a - c);
      if (arr.length) bins.push({ el: b * 10 + 5, v: arr[Math.floor(arr.length / 2)] });
    }
    // The binned-median is the ONLY white line in the room (Comp B): --txt-hi @ 85%, ~1.1px.
    ctx.globalAlpha = 0.85; ctx.strokeStyle = tok.txtHi || tok.txt; ctx.lineWidth = 1.1; ctx.beginPath();
    bins.forEach((b, i) => { const x = X(b.el), y = Y(b.v); i ? ctx.lineTo(x, y) : ctx.moveTo(x, y); });
    ctx.stroke();
    ctx.fillStyle = tok.txtHi || tok.txt;
    for (const b of bins) sq(ctx, X(b.el), Y(b.v), 3);
    ctx.globalAlpha = 1;
  }
}

// ---------------------------------------------------------------- C/N0 over time (multi-trace)
// Recorded / buffered depth (note): the history is younger than the WINDOW — say how much is really
// there, so a part-filled chart reads as honest rather than broken. Inside the frame's bottom-right
// corner on a time-axis chart (the tick labels own the strip below it); bottom-left on a frameless one.
function depthNote(ctx, tok, fr, h, note) {
  if (!note) return;
  ctx.font = FONT; ctx.fillStyle = tok.txt3; ctx.textBaseline = 'alphabetic';
  if (fr) { ctx.textAlign = 'right'; ctx.fillText(note, fr.m.l + fr.iw - 6, fr.m.t + fr.ih - 5); }
  else { ctx.textAlign = 'left'; ctx.fillText(note, 8, h - 8); }
}
export function drawCn0Time(canvas, tok, series, spanSec, now, note) {
  const { ctx, w, h } = c2d(canvas);
  clear(ctx, w, h, tok);
  if (!series.some((tr) => tr.pts.some((p) => p.t >= now - spanSec))) { say(ctx, w, h, tok, 'NO SIGNAL ' + inLast(spanSec)); return; }
  const fr = frame(ctx, w, h, tok, { ml: 34 });
  cn0Ticks(ctx, tok, fr);
  xTimeTicks(ctx, tok, fr, h, spanSec);
  ctx.save();
  ctx.beginPath(); ctx.rect(fr.m.l, fr.m.t, fr.iw, fr.ih); ctx.clip();
  const from = now - spanSec, X = (t) => fr.X((t - from) / spanSec), Y = (v) => fr.Y(cn0Part(v));
  for (const tr of series) { ctx.strokeStyle = tok[tr.tok]; ctx.lineWidth = 1; trace(ctx, since(tr.pts, from), X, Y, 'v', 5); }
  ctx.restore();
  depthNote(ctx, tok, fr, h, note);
}

// ---------------------------------------------------------------- position scatter + CEP/2DRMS
// `stats`: { n, cep, drms, me, mn, span, note }. cep and drms are null while there are too few fixes to say.
export function drawPosScatter(canvas, tok, pts, stats, now) {
  const { ctx, w, h } = c2d(canvas);
  clear(ctx, w, h, tok);
  if (!pts.length) { say(ctx, w, h, tok, 'NO FIX ' + inLast(stats.span)); return; }
  const cx = w / 2, cy = h / 2;
  const maxR = Math.max((stats.drms || 0) * 1.35, 2.2);
  const scale = (Math.min(w, h) / 2 - 26) / maxR;
  // a few rings, at round distances from the mean
  ctx.strokeStyle = tok.line; ctx.font = FONT; ctx.fillStyle = tok.txt3; ctx.textAlign = 'left';
  const stepM = roundMark(maxR / 2);
  for (let r = stepM; r * scale < Math.min(w, h) / 2 - 8; r += stepM) {
    ctx.globalAlpha = 0.6; ctx.beginPath(); ctx.arc(cx, cy, r * scale, 0, TAU); ctx.stroke(); ctx.globalAlpha = 1;
    ctx.fillText(+r.toFixed(2) + ' m', cx + r * scale + 3, cy - 3);
  }
  ctx.strokeStyle = tok.line;
  ctx.beginPath(); ctx.moveTo(cx, 10); ctx.lineTo(cx, h - 10); ctx.moveTo(10, cy); ctx.lineTo(w - 10, cy); ctx.stroke();
  ctx.fillStyle = tok.txt3; ctx.textAlign = 'center';
  ctx.fillText('N', cx, 8); ctx.fillText('E', w - 8, cy + 10);
  // points, age-faded
  for (const p of pts) {
    const age = (now - p.t) / (pts.length ? now - pts[0].t + 1 : 1);
    ctx.fillStyle = tok.led;
    ctx.globalAlpha = 0.06 + 0.55 * (1 - age);
    sq(ctx, cx + (p.e - stats.me) * scale, cy - (p.n - stats.mn) * scale, 2.4);
  }
  ctx.globalAlpha = 1;
  if (stats.cep != null) {
    ctx.strokeStyle = tok.lock; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.arc(cx, cy, stats.cep * scale, 0, TAU); ctx.stroke();
    ctx.setLineDash([4, 3]);
    ctx.strokeStyle = tok.acq;
    ctx.beginPath(); ctx.arc(cx, cy, stats.drms * scale, 0, TAU); ctx.stroke();
    ctx.setLineDash([]);
    ctx.font = FONT;
    ctx.fillStyle = tok.lock; ctx.textAlign = 'left';
    ctx.fillText('CEP ' + stats.cep.toFixed(2) + ' m', cx + stats.cep * scale * 0.71 + 4, cy - stats.cep * scale * 0.71 - 4);
    ctx.fillStyle = tok.acq;
    ctx.fillText('2DRMS ' + stats.drms.toFixed(2) + ' m', cx - stats.drms * scale * 0.71 - 4, cy + stats.drms * scale * 0.71 + 10);
    ctx.textAlign = 'center';
  }
  // mean marker — red center dot + cross (design's fix marker)
  ctx.strokeStyle = tok.led; ctx.lineWidth = 1; ctx.beginPath();
  ctx.moveTo(cx - 5, cy); ctx.lineTo(cx + 5, cy); ctx.moveTo(cx, cy - 5); ctx.lineTo(cx, cy + 5); ctx.stroke();
  ctx.fillStyle = tok.led; ctx.beginPath(); ctx.arc(cx, cy, 2.1, 0, TAU); ctx.fill();
  depthNote(ctx, tok, null, h, stats.note);
}

// ---------------------------------------------------------------- DOP history
// The scale is logarithmic: DOP multiplies the error, it is near 1 most of the time and can go to 20 and more.
export function drawDop(canvas, tok, hist, spanSec, now, note) {
  const { ctx, w, h } = c2d(canvas);
  clear(ctx, w, h, tok);
  const from = now - spanSec, shown = since(hist, from), values = shown.flatMap((p) => [p.h, p.p, p.v]).filter((v) => v > 0);
  if (!values.length) { say(ctx, w, h, tok, 'NO FIX ' + inLast(spanSec)); return; }
  const fr = frame(ctx, w, h, tok, { ml: 30 });
  const most = values.reduce((a, b) => Math.max(a, b)), hi = [4, 10, 20, 50, 100].find((v) => v >= most) || most, lo = values.reduce((a, b) => Math.min(a, b), 0.5);
  const part = (v) => Math.log(v / lo) / Math.log(hi / lo), X = (t) => fr.X((t - from) / spanSec);
  yTicks(ctx, tok, fr, (hi === 4 ? [1, 2, 3] : [1, 2, 5, 10, 20, 50]).filter((v) => v < hi).map((v) => ({ v, f: part(v) })), (v) => v);
  xTimeTicks(ctx, tok, fr, h, spanSec);
  ctx.save(); ctx.beginPath(); ctx.rect(fr.m.l, fr.m.t, fr.iw, fr.ih); ctx.clip();
  for (const [key, dash, ink] of [
    ['p', [4, 3], tok.txt2],      // PDOP — grey dashed
    ['v', [1.5, 2.5], tok.gps],   // VDOP — blue dotted
    ['h', [], tok.lock],          // HDOP — green solid (primary)
  ]) { ctx.strokeStyle = ink; ctx.setLineDash(dash); ctx.lineWidth = 1; trace(ctx, shown, X, (v) => fr.Y(part(v)), key, 1); }
  ctx.setLineDash([]); ctx.restore();
  depthNote(ctx, tok, fr, h, note);
}

// ---------------------------------------------------------------- fix continuity strip
export function drawContinuity(canvas, tok, hist, spanSec, now, firstFix, note) {
  const { ctx, w, h } = c2d(canvas);
  clear(ctx, w, h, tok);
  const from = now - spanSec, shown = since(hist, from);
  if (!shown.length) { say(ctx, w, h, tok, 'NOTHING RECORDED ' + inLast(spanSec)); return; }
  const fr = frame(ctx, w, h, tok, { ml: 30, mb: 18 }), X = (t) => fr.X((t - from) / spanSec);
  const bandH = 12;
  // The fix: one bar for as long as it stays the same. A row counts until the next one, or for its own step before a gap.
  const ink = ({ type }) => (type === 0 || type === 1 ? tok.none : type === 2 ? tok.acq : tok.lock);     // null: a fix, 2D or 3D not known
  const bars = [];
  shown.forEach((p, i) => {
    const step = p.step || 1, next = shown[i + 1], bar = bars.at(-1), to = next && next.t - p.t <= 3 * step ? next.t : p.t + step;
    if (bar && bar.ink === ink(p) && bar.to >= p.t) bar.to = to; else bars.push({ ink: ink(p), from: p.t, to });
  });
  ctx.globalAlpha = 0.9;
  for (const bar of bars) {
    const x = X(Math.max(from, bar.from)), end = X(Math.min(now, bar.to));
    if (bar.to > from) { ctx.fillStyle = bar.ink; ctx.fillRect(x, fr.m.t + 3, Math.max(1, end - x), bandH); }
  }
  ctx.globalAlpha = 1;
  ctx.font = FONT; ctx.fillStyle = tok.txt3; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
  ctx.fillText('FIX', fr.m.l - 26, fr.m.t + 3 + bandH / 2);
  // sats-used steps
  const yBase = fr.m.t + bandH + 8, yh = fr.ih - bandH - 12;
  const mark = Math.max(8, 4 * Math.ceil(shown.reduce((a, p) => Math.max(a, p.sats || 0), 0) / 12)), marks = [mark, 2 * mark, 3 * mark];
  const Y = (s) => yBase + yh * (1 - s / (3 * mark));
  ctx.strokeStyle = tok.line; ctx.globalAlpha = 0.6;
  for (const g of marks) { ctx.beginPath(); ctx.moveTo(fr.m.l + 1, Y(g)); ctx.lineTo(fr.m.l + fr.iw - 1, Y(g)); ctx.stroke(); }
  ctx.globalAlpha = 1;
  ctx.fillStyle = tok.txt3; ctx.textAlign = 'right';
  for (const g of marks) ctx.fillText(g, fr.m.l - 4, Y(g));
  ctx.save(); ctx.beginPath(); ctx.rect(fr.m.l, fr.m.t, fr.iw, fr.ih); ctx.clip();
  ctx.strokeStyle = tok.txt; ctx.lineWidth = 1; trace(ctx, shown, X, Y, 'sats', 1);
  ctx.restore();
  // The first fix of this connection, when the app saw it come (else null).
  const fT = firstFix == null ? -1 : 1 - (now - firstFix) / spanSec;
  if (fT > 0 && fT < 1) {
    const x = fr.X(fT);
    ctx.strokeStyle = tok.acq; ctx.setLineDash([3, 3]);
    ctx.beginPath(); ctx.moveTo(x, fr.m.t + 2); ctx.lineTo(x, fr.m.t + fr.ih - 2); ctx.stroke();
    ctx.setLineDash([]);
    const fits = x + 4 + ctx.measureText('FIRST FIX').width < fr.m.l + fr.iw;       // else to the left of the mark, and above the note there
    ctx.fillStyle = tok.acq; ctx.textAlign = fits ? 'left' : 'right';
    ctx.fillText('FIRST FIX', x + (fits ? 4 : -4), fr.m.t + fr.ih - (fits ? 8 : 24));
  }
  xTimeTicks(ctx, tok, fr, h, spanSec);
  depthNote(ctx, tok, fr, h, note);
}

// ---------------------------------------------------------------- PPS phase strip
// How far each pulse came from the middle of them all. The scale fits the pulses; an outlier is cut off at its edge.
export function drawPhase(canvas, tok, list, spanSec, now, holdSince) {
  const { ctx, w, h } = c2d(canvas);
  clear(ctx, w, h, tok);
  const shown = list.filter((p) => now - p.t <= spanSec), P = pulses(shown);
  if (!P) { say(ctx, w, h, tok, shown.length ? 'ONE PULSE' : 'NO PULSE ' + inLast(spanSec)); return; }
  const lim = P.limit, [scale, unit] = lim < 1 ? [1000, 'ns'] : [1, 'µs'], mark = roundMark(lim * scale), marks = [-mark, 0, mark];
  const name = (v) => (v > 0 ? '+' : '') + signed(v), fr = frame(ctx, w, h, tok, { ml: gutter(marks.map(name)) });
  const Y = (us) => fr.Y((us + lim) / (2 * lim)), X = (t) => fr.X(1 - (now - t) / spanSec);
  yTicks(ctx, tok, fr, marks.map((v) => ({ v, f: (v / scale + lim) / (2 * lim) })), name);
  xTimeTicks(ctx, tok, fr, h, spanSec);
  // ±1σ band — soft red, the design's signature timing fill
  ctx.fillStyle = tok.led; ctx.globalAlpha = 0.08;
  ctx.fillRect(fr.m.l + 1, Y(P.sigma), fr.iw - 2, Y(-P.sigma) - Y(P.sigma));
  ctx.globalAlpha = 1;
  ctx.save(); ctx.beginPath(); ctx.rect(fr.m.l, fr.m.t, fr.iw, fr.ih); ctx.clip();
  ctx.strokeStyle = tok.led; ctx.lineWidth = 1.3; ctx.beginPath();
  let last = null; const gaps = [];
  for (const p of shown) {
    const x = X(p.t), y = Y(Math.max(-lim, Math.min(lim, p.us - P.mid)));
    if (last !== null && p.t - last > 4) { gaps.push(x); last = null; }
    last === null ? ctx.moveTo(x, y) : ctx.lineTo(x, y); last = p.t;
  }
  ctx.stroke();
  // where pulses are missing: an amber line at the first one after the gap
  if (gaps.length) {
    ctx.strokeStyle = tok.acq; ctx.globalAlpha = 0.55; ctx.lineWidth = 1; ctx.beginPath();
    for (const x of gaps) { ctx.moveTo(x + 0.5, fr.m.t + 1); ctx.lineTo(x + 0.5, fr.m.t + fr.ih - 1); }
    ctx.stroke(); ctx.globalAlpha = 1;
  }
  ctx.restore();
  tag(ctx, tok, fr, 'tl', unit);
  if (P.odd) tag(ctx, tok, fr, 'tr', P.odd + (P.odd > 1 ? ' OUTLIERS' : ' OUTLIER'), tok.acq);
  if (holdSince) {
    const x = X(holdSince);
    ctx.fillStyle = tok.acq; ctx.globalAlpha = 0.08; ctx.fillRect(x, fr.m.t + 1, fr.m.l + fr.iw - x - 1, fr.ih - 2); ctx.globalAlpha = 1;
    tag(ctx, tok, fr, 'tr', 'NO PULSE', tok.acq, P.odd ? 1 : 0);
  }
}

// ---------------------------------------------------------------- the crystal's error, and the die temperature
// One step for each calibration. A value holds until the next one, so the last one before the frame comes in at its
// left edge, and the line ends at the last pulse.
export function drawStair(canvas, tok, samples, spanSec, now, tempHist, lastEdge) {
  const { ctx, w, h } = c2d(canvas);
  clear(ctx, w, h, tok);
  const from = now - spanSec, end = Math.min(now, lastEdge || 0);
  const temps = tempHist.filter((p) => p.t >= from), steps = samples.filter((p) => p.t >= from), before = samples.filter((p) => p.t < from).pop();
  if (before && end >= from) steps.unshift({ ...before, t: from });
  if (!steps.length && !temps.length) { say(ctx, w, h, tok, 'NO PULSE ' + inLast(spanSec)); return; }
  /// The part of the frame that some values fill: their least and most with a `margin`, and the names of both.
  const scale = (values, margin, digits, unit) => {
    const lo = Math.min(...values) - margin, hi = Math.max(...values) + margin;
    return { lo, hi, names: [hi, lo].map((v) => signed(v, digits) + unit) };
  };
  const drift = steps.length ? scale(steps.map((p) => p.ppm), 0.4, 1, '') : null, heat = temps.length ? scale(temps.map((p) => p.temp), 1, 0, '°') : null;
  const fr = frame(ctx, w, h, tok, { ml: gutter([drift, heat].flatMap((k) => (k ? k.names : []))) }), X = (t) => fr.X(1 - (now - t) / spanSec), at = (f) => fr.m.t + fr.ih * f;
  ctx.strokeStyle = tok.line; ctx.globalAlpha = 0.7;
  ctx.beginPath(); ctx.moveTo(fr.m.l + 1, at(0.65)); ctx.lineTo(fr.m.l + fr.iw - 1, at(0.65)); ctx.stroke();
  ctx.globalAlpha = 1;
  const pane = ({ lo, hi, names }, top, bottom) => {
    ctx.font = FONT; ctx.fillStyle = tok.txt3; ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
    ctx.fillText(names[0], fr.m.l - 5, top + 4); ctx.fillText(names[1], fr.m.l - 5, bottom - 4);
    return (v) => bottom - (v - lo) / (hi - lo) * (bottom - top);
  };
  if (drift) {
    const Y = pane(drift, at(0), at(0.62));
    ctx.strokeStyle = tok.led; ctx.lineWidth = 1.4; ctx.beginPath();
    steps.forEach((p, i) => { if (i) ctx.lineTo(X(p.t), Y(steps[i - 1].ppm)); else ctx.moveTo(X(p.t), Y(p.ppm)); ctx.lineTo(X(p.t), Y(p.ppm)); });
    const last = steps[steps.length - 1];
    ctx.lineTo(X(Math.max(last.t, end)), Y(last.ppm));
    ctx.stroke();
  } else {
    ctx.font = FONT; ctx.fillStyle = tok.txt3; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText('NOT MEASURED YET', fr.m.l + fr.iw / 2, at(0.31));
  }
  if (heat) {
    const Y = pane(heat, at(0.68), at(0.94));
    ctx.strokeStyle = tok.acq; ctx.lineWidth = 1; trace(ctx, temps, X, Y, 'temp', 10);
  }
  tag(ctx, tok, fr, 'tl', 'ppm', drift ? tok.led : tok.txt3);
  tag(ctx, tok, { ...fr, m: { ...fr.m, t: at(0.65) } }, 'tl', 'die °C', tok.acq);
  xTimeTicks(ctx, tok, fr, h, spanSec);
}

// ---------------------------------------------------------------- Allan deviation σ_y(τ)
// The classic log-log stability ladder ($PMADEV octave taus, plus the drift-immune Hadamard twin
// when present). Points are the firmware's own reductions — real device over serial, or the
// emulator's identical accumulator in simulation; nothing is synthesised here.
export function drawAdev(canvas, tok, stab, hint) {
  const { ctx, w, h } = c2d(canvas);
  clear(ctx, w, h, tok);
  const series = [];
  if (stab && stab.adev) series.push({ r: stab.adev, color: tok.led, wide: true });
  if (stab && stab.hdev) series.push({ r: stab.hdev, color: tok.acq, wide: false });
  // keep only published octaves (σ>0); the firmware emits 0 for octaves not yet reduced
  const pts = series.map((s) => ({ ...s, p: s.r.taus.map((t, i) => ({ t, s: s.r.sigmas[i] })).filter((q) => q.s > 0) }))
    .filter((s) => s.p.length);
  if (!pts.length) {
    say(ctx, w, h, tok, {
      'no-answer': 'NO $PMADEV REPLY TO adev_dump. FLASH THE CURRENT mk4-time BUILD.',
      'waiting': 'σ_y(τ) REQUESTED. FIRST REPLY ≈15 s.',
      'sim': 'COMPUTING σ_y(τ) FROM THE VIRTUAL PPS. FIRST τ ≈1 MIN · EACH OCTAVE ≈2× LONGER.',
      'standby': 'NO CLOCK',
    }[hint] || 'NO σ_y(τ) DATA YET.');
    return;
  }
  const fr = frame(ctx, w, h, tok, { ml: 55 });
  // log-log range: x across the emitted octaves, y snapped to whole decades around the data
  const allT = pts.flatMap((s) => s.p.map((q) => q.t)), allS = pts.flatMap((s) => s.p.map((q) => q.s));
  const lx0 = Math.log2(Math.min(...allT)), lx1 = Math.max(Math.log2(Math.max(...allT)), lx0 + 1);
  const ly0 = Math.floor(Math.log10(Math.min(...allS))), ly1 = Math.max(Math.ceil(Math.log10(Math.max(...allS))), ly0 + 1);
  const X = (t) => fr.X((Math.log2(t) - lx0) / (lx1 - lx0));
  const Y = (s) => fr.Y((Math.log10(s) - ly0) / (ly1 - ly0));
  // decade gridlines + engineering labels (1E-6 …)
  yTicks(ctx, tok, fr, Array.from({ length: ly1 - ly0 + 1 }, (_, i) => ({ v: ly0 + i, f: i / (ly1 - ly0) })), (v) => '1E' + signed(v));
  const octaves = [];
  for (let k = Math.ceil(lx0); k <= lx1; k += 2) {   // τ ticks every other octave: 1,4,16,64,256,1024 s
    const x = X(2 ** k);
    ctx.globalAlpha = 0.4; ctx.strokeStyle = tok.lineSoft || tok.line;
    ctx.beginPath(); ctx.moveTo(x, fr.m.t + 1); ctx.lineTo(x, fr.m.t + fr.ih - 1); ctx.stroke(); ctx.globalAlpha = 1;
    octaves.push([2 ** k + 's', x]);
  }
  below(ctx, tok, fr, octaves);
  // τ^-1/2 white-FM reference slope, anchored on the first point — a guide, not data
  const a0 = pts[0].p[0], tEnd = 2 ** lx1;
  ctx.setLineDash([3, 4]); ctx.strokeStyle = tok.txt3; ctx.globalAlpha = 0.5; ctx.beginPath();
  ctx.moveTo(X(a0.t), Y(a0.s)); ctx.lineTo(X(tEnd), Y(a0.s * Math.sqrt(a0.t / tEnd)));
  ctx.stroke(); ctx.setLineDash([]); ctx.globalAlpha = 1;
  ctx.font = FONT; ctx.fillStyle = tok.txt3; ctx.textAlign = 'right'; ctx.textBaseline = 'bottom';
  ctx.fillText('τ^−½', fr.m.l + fr.iw - 5, Math.min(fr.m.t + fr.ih - 3, Y(a0.s * Math.sqrt(a0.t / tEnd)) - 3));
  // the ladders: line + dots, clipped to the frame
  ctx.save(); ctx.beginPath(); ctx.rect(fr.m.l, fr.m.t, fr.iw, fr.ih); ctx.clip();
  for (const s of pts) {
    ctx.strokeStyle = s.color; ctx.lineWidth = s.wide ? 1.5 : 1; ctx.globalAlpha = s.wide ? 1 : 0.85;
    ctx.beginPath();
    s.p.forEach((q, i) => { const x = X(q.t), y = Y(q.s); i ? ctx.lineTo(x, y) : ctx.moveTo(x, y); });
    ctx.stroke();
    ctx.fillStyle = s.color;
    for (const q of s.p) { ctx.beginPath(); ctx.arc(X(q.t), Y(q.s), s.wide ? 2.6 : 2, 0, 7); ctx.fill(); }
    ctx.globalAlpha = 1;
  }
  ctx.restore();
  tag(ctx, tok, fr, 'tl', 'σ_y(τ)');
}

// ---------------------------------------------------------------- ppm vs temp + fit
export function drawPpmTemp(canvas, tok, samples, fit) {
  const { ctx, w, h } = c2d(canvas);
  clear(ctx, w, h, tok);
  if (!samples.length) { say(ctx, w, h, tok, 'NOT MEASURED YET'); return; }
  const temps = samples.map((p) => p.temp), ppms = samples.map((p) => p.ppm);
  const tLo = Math.min(...temps) - 1, tHi = Math.max(...temps) + 1;
  const pLo = Math.min(...ppms) - 0.5, pHi = Math.max(...ppms) + 0.5;
  const levels = [0.25, 0.5, 0.75].map((f) => ({ v: pLo + (pHi - pLo) * f, f })), fr = frame(ctx, w, h, tok, { ml: gutter(levels.map(({ v }) => signed(v, 1))) });
  const X = (t) => fr.X((t - tLo) / (tHi - tLo)), Y = (p) => fr.Y((p - pLo) / (pHi - pLo)), degrees = [];
  for (let t = Math.ceil(tLo); t <= tHi; t += Math.max(1, Math.round((tHi - tLo) / 6))) {
    degrees.push([signed(t) + '°', X(t)]);
    ctx.strokeStyle = tok.line; ctx.globalAlpha = 0.5;
    ctx.beginPath(); ctx.moveTo(X(t), fr.m.t + 1); ctx.lineTo(X(t), fr.m.t + fr.ih - 1); ctx.stroke(); ctx.globalAlpha = 1;
  }
  below(ctx, tok, fr, degrees);
  yTicks(ctx, tok, fr, levels, (v) => signed(v, 1));
  for (const p of samples) { ctx.fillStyle = tok.gps; ctx.globalAlpha = 0.6; ctx.beginPath(); ctx.arc(X(p.temp), Y(p.ppm), 2.4, 0, TAU); ctx.fill(); }
  ctx.globalAlpha = 1;
  if (fit.ready) {
    ctx.strokeStyle = tok.acq; ctx.lineWidth = 1.6; ctx.beginPath();
    for (let i = 0; i <= 60; i++) {
      const t = tLo + (tHi - tLo) * i / 60, x = t - 25;
      const p = fit.k0 + fit.k1 * x + fit.k2 * x * x;
      i ? ctx.lineTo(X(t), Y(p)) : ctx.moveTo(X(t), Y(p));
    }
    ctx.stroke(); ctx.lineWidth = 1;
    // turnover (parabola vertex) — where drift is least temperature-sensitive
    if (Math.abs(fit.k2) > 1e-6) {
      const turnT = 25 - fit.k1 / (2 * fit.k2);
      if (turnT > tLo && turnT < tHi) {
        const tx = X(turnT);
        ctx.strokeStyle = tok.txt3; ctx.setLineDash([2, 3]);
        ctx.beginPath(); ctx.moveTo(tx, fr.m.t + 1); ctx.lineTo(tx, fr.m.t + fr.ih - 1); ctx.stroke(); ctx.setLineDash([]);
        tag(ctx, tok, { ...fr, m: { ...fr.m, l: tx }, iw: 0 }, tx < fr.m.l + fr.iw / 2 ? 'bl' : 'br', 'TURNOVER ' + signed(turnT) + '°');
      }
    }
  }
  tag(ctx, tok, fr, 'tl', 'ppm vs die °C');
}

// ---------------------------------------------------------------- globe (orthographic, cartographic)
function ll2xyz(lat, lon) {
  const la = lat * Math.PI / 180, lo = lon * Math.PI / 180;
  return [Math.cos(la) * Math.cos(lo), Math.cos(la) * Math.sin(lo), Math.sin(la)];
}

export function drawGlobe(canvas, tok, g) {
  const { ctx, w, h } = c2d(canvas);
  ctx.clearRect(0, 0, w, h);
  ctx.fillStyle = tok.inset; ctx.fillRect(0, 0, w, h);
  const cx = w / 2, cy = h / 2, R = Math.min(w, h) / 2 - 18;
  const rl = g.rot.lon * Math.PI / 180, rp = g.rot.lat * Math.PI / 180;
  const proj = (lat, lon) => {
    const [x0, y0, z0] = ll2xyz(lat, lon);
    const x1 = x0 * Math.cos(rl) + y0 * Math.sin(rl);
    const y1 = -x0 * Math.sin(rl) + y0 * Math.cos(rl);
    const z1 = z0;
    const x2 = x1 * Math.cos(rp) + z1 * Math.sin(rp);
    const z2 = -x1 * Math.sin(rp) + z1 * Math.cos(rp);
    return { x: cx + R * y1, y: cy - R * z2, vis: x2 > 0, at: [y1, z2, x2] };
  };

  // deep-space stars behind the globe — seeded (LCG) so they hold still frame-to-frame
  let seed = 9001; const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
  for (let i = 0; i < 190; i++) {
    const x = rnd() * w, y = rnd() * h, tw = rnd();
    if ((x - cx) * (x - cx) + (y - cy) * (y - cy) < (R + 9) * (R + 9)) continue;
    ctx.fillStyle = `rgba(200,210,230,${(0.1 + tw * 0.5).toFixed(2)})`;
    const s = tw > 0.9 ? 1.5 : 1; ctx.fillRect(x, y, s, s);
  }

  // atmosphere halo just outside the limb
  const atm = ctx.createRadialGradient(cx, cy, R * 0.92, cx, cy, R + 16);
  atm.addColorStop(0, 'rgba(80,150,240,0)');
  atm.addColorStop(0.6, 'rgba(70,140,240,0.13)');
  atm.addColorStop(1, 'rgba(70,140,240,0)');
  ctx.fillStyle = atm; ctx.beginPath(); ctx.arc(cx, cy, R + 16, 0, TAU); ctx.fill();

  // ---- globe body, clipped to the disc ----
  ctx.save();
  ctx.beginPath(); ctx.arc(cx, cy, R, 0, TAU); ctx.clip();
  ctx.fillStyle = '#0a1622'; ctx.beginPath(); ctx.arc(cx, cy, R, 0, TAU); ctx.fill(); // deep ocean

  // graticule
  if (g.opts.graticule !== false) {
    ctx.strokeStyle = 'rgba(120,150,190,0.14)'; ctx.lineWidth = 1;
    for (let lat = -60; lat <= 60; lat += 30) {
      ctx.beginPath(); let s = false;
      for (let lon = -180; lon <= 180; lon += 4) { const p = proj(lat, lon); if (p.vis) { s ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y); s = true; } else s = false; }
      ctx.stroke();
    }
    for (let lon = -180; lon < 180; lon += 30) {
      ctx.beginPath(); let s = false;
      for (let lat = -88; lat <= 88; lat += 4) { const p = proj(lat, lon); if (p.vis) { s ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y); s = true; } else s = false; }
      ctx.stroke();
    }
  }

  // land
  if (g.land) {
    ctx.fillStyle = '#183a52'; ctx.strokeStyle = 'rgba(140,190,220,0.22)'; ctx.lineWidth = 0.8;
    const draw = (lines) => { ctx.beginPath(); for (const l of lines) l.forEach(([x, y], i) => (i ? ctx.lineTo(cx + R * x, cy - R * y) : ctx.moveTo(cx + R * x, cy - R * y))); };
    for (const { rings } of g.land) {
      const { fill, coast } = onGlobe(rings, (lon, lat) => proj(lat, lon).at);
      draw(fill); ctx.fill('evenodd'); draw(coast); ctx.stroke();
    }
  }

  // night side — exact terminator geometry (great-circle ring), filled with a soft
  // twilight gradient along the sun→antisun screen axis (deep night → twilight → day)
  if (g.opts.terminator && g.sun) {
    const s3 = ll2xyz(g.sun.subLat, g.sun.subLon);
    const up = Math.abs(s3[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
    const u = norm(cross(up, s3)), v = cross(s3, u);
    const ring = [];
    for (let i = 0; i <= 128; i++) {
      const a = i / 128 * TAU;
      const p3 = [u[0] * Math.cos(a) + v[0] * Math.sin(a), u[1] * Math.cos(a) + v[1] * Math.sin(a), u[2] * Math.cos(a) + v[2] * Math.sin(a)];
      const lat = Math.asin(p3[2]) * 180 / Math.PI, lon = Math.atan2(p3[1], p3[0]) * 180 / Math.PI;
      ring.push(proj(lat, lon));
    }
    const sunP = proj(g.sun.subLat, g.sun.subLon);
    // deep night at the antisolar limb, softening toward the terminator
    let dx = sunP.x - cx, dy = sunP.y - cy; const dl = Math.hypot(dx, dy);
    const ux = dl > 1 ? dx / dl : 0, uy = dl > 1 ? dy / dl : -1;
    // RADIAL darkening centred on the antisolar screen point — NOT a linear axis. A linear gradient
    // fades along one direction, but the terminator is an ELLIPSE: the linear iso-alpha lines cross
    // it at an angle, so wherever the gradient reached ~0 alpha it left an *undarkened sliver* of
    // night-side globe right at the terminator (read as a bright diagonal band). A radial fade from
    // the antisolar point keeps a solid floor of darkness across the WHOLE lune up to the terminator
    // (never fully transparent inside the disc), so there is no sliver and no false band. The
    // terminator's soft edge comes from the polygon-edge blur below.
    const antX = cx - ux * R, antY = cy - uy * R;
    const ng = ctx.createRadialGradient(antX, antY, 0, antX, antY, 2.15 * R);
    ng.addColorStop(0.00, 'rgba(1,4,10,0.90)');
    ng.addColorStop(0.35, 'rgba(2,6,13,0.78)');
    ng.addColorStop(0.70, 'rgba(4,9,18,0.62)');
    ng.addColorStop(1.00, 'rgba(6,11,20,0.50)');
    // Night region as an exact terminator polygon. The terminator great circle projects to a full
    // ellipse (front AND back), but only the FRONT half is the real day/night edge on the visible
    // disc — filling the whole ellipse made a bowtie/X. So: extract the contiguous VISIBLE arc
    // (wrap-safe), then close the night region along the NIGHT arc of the LIMB, choosing the limb
    // direction by inverse-projecting a limb point and testing sun·p < 0 (no heuristic — verified
    // clean across a 108-angle sweep). Blur feathers the polygon edge into a soft twilight band.
    const limbNight = (phi) => {
      const y1 = Math.cos(phi), z2 = -Math.sin(phi);
      const x1 = -z2 * Math.sin(rp), z0 = z2 * Math.cos(rp);
      const x0 = x1 * Math.cos(rl) - y1 * Math.sin(rl), y0 = x1 * Math.sin(rl) + y1 * Math.cos(rl);
      return (x0 * s3[0] + y0 * s3[1] + z0 * s3[2]) < 0;
    };
    const N = ring.length;
    let start = -1;
    for (let i = 0; i < N; i++) { if (ring[i].vis && !ring[(i - 1 + N) % N].vis) { start = i; break; } }
    const arc = [];
    if (start >= 0) for (let k = 0; k < N; k++) { const p = ring[(start + k) % N]; if (!p.vis) break; arc.push(p); }
    ctx.fillStyle = ng;
    ctx.filter = `blur(${Math.max(3, R * 0.035).toFixed(1)}px)`;
    if (arc.length > 2) {
      ctx.beginPath();
      ctx.moveTo(arc[0].x, arc[0].y);
      for (const p of arc) ctx.lineTo(p.x, p.y);
      const a0 = Math.atan2(arc[arc.length - 1].y - cy, arc[arc.length - 1].x - cx);
      const a1 = Math.atan2(arc[0].y - cy, arc[0].x - cx);
      const dPos = (a1 - a0 + TAU) % TAU, rr = R - 0.5;
      const sweep = limbNight(a0 + dPos / 2) ? dPos : dPos - TAU; // walk the limb the shadowed way
      const steps = Math.max(2, Math.ceil(Math.abs(sweep) / 0.08));
      for (let i = 1; i <= steps; i++) { const a = a0 + sweep * i / steps; ctx.lineTo(cx + rr * Math.cos(a), cy + rr * Math.sin(a)); }
      ctx.closePath(); ctx.fill();
    } else {
      // terminator doesn't cross the visible disc → the whole disc is day or night
      const c3 = [Math.cos(rp) * Math.cos(rl), Math.cos(rp) * Math.sin(rl), Math.sin(rp)];
      if (c3[0] * s3[0] + c3[1] * s3[1] + c3[2] * s3[2] < 0) { ctx.beginPath(); ctx.arc(cx, cy, R - 0.5, 0, TAU); ctx.fill(); }
    }
    ctx.filter = 'none';
  }
  ctx.restore();

  // luminous limb
  ctx.strokeStyle = 'rgba(150,190,230,0.42)'; ctx.lineWidth = 1;
  ctx.beginPath(); ctx.arc(cx, cy, R, 0, TAU); ctx.stroke();

  // ground trails (per-constellation, subtle; trailBreak splits at disconnect gaps — no chords).
  // Age-faded per segment (newest brightest → oldest faintest) over a 30-min window, matching the
  // polar plot so all three sky views cue track age the same way (points carry `t`).
  if (g.opts.trails) {
    const nowS = Date.now() / 1000;
    const span = g.opts.trailAge || 1800;   // fade over the actual TRAIL window (was hardcoded 30 min)
    for (const [key, tr] of g.gtrails) {
      if (tr.length < 2) continue;
      const col = trackColor(tok, key);
      const refT = tr[tr.length - 1].t || nowS;
      let prev = null, pq = null;
      for (const p of tr) {
        const q = proj(p.lat, p.lon);
        if (!q.vis) { prev = p; pq = null; continue; }
        if (prev && pq && !trailBreak(prev, p)) {
          const age = Math.min(1, Math.max(0, (refT - (p.t || refT)) / span));
          ctx.globalAlpha = 0.5 * (1 - age) + 0.05; ctx.strokeStyle = col;
          ctx.beginPath(); ctx.moveTo(pq.x, pq.y); ctx.lineTo(q.x, q.y); ctx.stroke();
        }
        prev = p; pq = q;
      }
    }
    ctx.globalAlpha = 1;
  }

  // satellites — floated ABOVE their sub-point at a stylised altitude, with a riser down to
  // the ground: the "pinned to earth" look. The float is the sub-point's screen vector from
  // the globe centre, scaled out by SAT_ALT (orthographic keeps a sat directly over its
  // sub-point along that same ray). A used sat is brighter/larger than a tracked-but-unused one.
  const SAT_ALT = 1.26;
  ctx.font = FONT; ctx.textAlign = 'left';
  for (const sat of g.sats) {
    const g0 = proj(sat.geo.lat, sat.geo.lon); // sub-point on the surface
    if (!g0.vis) continue;
    const col = tok[sat.tok] || tok.txt3;
    const fx = cx + (g0.x - cx) * SAT_ALT, fy = cy + (g0.y - cy) * SAT_ALT; // orbit position
    // riser + sub-point tick
    ctx.strokeStyle = col; ctx.globalAlpha = 0.35; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(g0.x, g0.y); ctx.lineTo(fx, fy); ctx.stroke();
    ctx.fillStyle = col; ctx.globalAlpha = 0.5; ctx.beginPath(); ctx.arc(g0.x, g0.y, 1.3, 0, TAU); ctx.fill();
    ctx.globalAlpha = 1;
    // the satellite itself — glowing
    ctx.fillStyle = col; ctx.shadowColor = col; ctx.shadowBlur = sat.used === false ? 6 : 10;
    ctx.beginPath(); ctx.arc(fx, fy, sat.used === false ? 2.4 : 3.4, 0, TAU); ctx.fill();
    ctx.shadowBlur = 0;
    if (g.opts.labels) { ctx.fillStyle = tok.txt3; ctx.fillText(sat.key, fx + 5, fy + 3); }
  }

  // subsolar warm glow (unclipped so the bloom spills over the limb)
  if (g.sun) {
    const sp = proj(g.sun.subLat, g.sun.subLon);
    if (sp.vis) {
      ctx.fillStyle = 'rgba(255,220,120,0.95)'; ctx.shadowColor = 'rgba(255,210,90,0.9)'; ctx.shadowBlur = 20;
      ctx.beginPath(); ctx.arc(sp.x, sp.y, 4.5, 0, TAU); ctx.fill(); ctx.shadowBlur = 0;
    }
  }

  // sub-lunar cool glow — the moon was polar-plot-only; drawing it here makes the celestial
  // markers symmetric across views (it hides behind the limb like the sun via the vis test).
  if (g.moon) {
    const mp = proj(g.moon.subLat, g.moon.subLon);
    if (mp.vis) {
      const r = 3 + 1.8 * (g.moon.illum || 0);
      ctx.fillStyle = 'rgba(200,210,230,0.92)'; ctx.shadowColor = 'rgba(159,176,208,0.85)'; ctx.shadowBlur = 10;
      ctx.beginPath(); ctx.arc(mp.x, mp.y, r, 0, TAU); ctx.fill(); ctx.shadowBlur = 0;
    }
  }

  // observer
  const o = g.obs && proj(g.obs.lat, g.obs.lon);
  if (o && o.vis) {
    ctx.strokeStyle = tok.lock; ctx.lineWidth = 1.4;
    ctx.beginPath(); ctx.arc(o.x, o.y, 5, 0, TAU); ctx.stroke();
    ctx.fillStyle = tok.lock; ctx.beginPath(); ctx.arc(o.x, o.y, 1.7, 0, TAU); ctx.fill();
    if (g.opts.labels) { ctx.fillStyle = tok.lock; ctx.fillText('OBS', o.x + 8, o.y - 6); }
  }
}

function cross(a, b) { return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]; }
function norm(a) { const l = Math.hypot(...a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; }

// ---------------------------------------------------------------- flat world map ("the SICK map")
// The design handoff's "GROUND TRACKS — WORLD" view: a muted equirectangular map with the sub-solar
// point, the observer, coastlines and a graticule (design pcc-lib.js drawMap). The design was a
// decorative stand-in — it drew no real satellites and faked its trails from az/el. We keep its look
// (muted land, no POI clutter) but wire it to the app's REAL geometry: satellites at their true
// sub-points (geo, now populated on sim AND hardware), real ground tracks from gtrails, the sun from
// SIM.sunPos, and a soft day/night terminator (the design left a gradient created-but-unused — this
// completes that intent and matches the globe's terminator).
export function drawMap(canvas, tok, g) {
  const { ctx, w, h } = c2d(canvas);
  const D2R = Math.PI / 180;
  const P = (lon, lat) => ({ x: (lon + 180) / 360 * w, y: (90 - lat) / 180 * h }); // equirectangular
  ctx.clearRect(0, 0, w, h);
  ctx.fillStyle = tok.inset; ctx.fillRect(0, 0, w, h);

  // graticule — meridians / parallels every 30°, soft
  if (g.opts.graticule !== false) {
    ctx.strokeStyle = tok.line; ctx.lineWidth = 1; ctx.globalAlpha = 0.6;
    for (let lon = -150; lon <= 150; lon += 30) { const a = P(lon, 85), b = P(lon, -85); ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke(); }
    for (let lat = -60; lat <= 60; lat += 30) { const a = P(-180, lat), b = P(180, lat); ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke(); }
    ctx.globalAlpha = 1;
  }

  // land — muted fill + faint stroke
  if (g.land) {
    ctx.fillStyle = tok.panel; ctx.strokeStyle = tok.line2; ctx.lineWidth = 1;
    const draw = (lines) => { ctx.beginPath(); for (const l of lines) l.forEach(([lon, lat], i) => { const p = P(lon, lat); i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y); }); };
    for (const { map } of g.land) { draw(map.fill); ctx.fill('evenodd'); draw(map.coast); ctx.stroke(); }
  }

  // day/night — the terminator is the great circle 90° from the sub-solar point; per longitude its
  // latitude is atan(-cos(Δlon)/tan(δ)). On this already-dark map, DARKENING the night is invisible,
  // so instead we LIFT the daylit hemisphere with a soft wash and trace the terminator as a faint
  // line — a legible day/night without breaking the muted palette. (The design left an unused
  // gradient here; this completes that intent and matches the globe's terminator.) Gated on the
  // TERMINATOR toggle so the map matches the globe (it used to be always-on with no control).
  if (g.opts.terminator && g.sun) {
    const dsLat = g.sun.subLat, dsLon = g.sun.subLon;
    let tanD = Math.tan(dsLat * D2R); if (Math.abs(tanD) < 1e-4) tanD = (tanD < 0 ? -1 : 1) * 1e-4;
    const northNight = dsLat < 0; // sun in the south → north pole is in shadow (day pole is south)
    const clamp = (v) => Math.max(-90, Math.min(90, v));
    const curve = [];
    const N = 240;
    for (let i = 0; i <= N; i++) {
      const lon = -180 + 360 * i / N;
      const lat = clamp(Math.atan(-Math.cos((lon - dsLon) * D2R) / tanD) / D2R);
      curve.push(P(lon, lat));
    }
    const trace = () => { curve.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y))); };
    // fill the DAY hemisphere (opposite the night pole) with a soft daylight wash
    ctx.beginPath(); trace();
    if (northNight) { ctx.lineTo(w, h); ctx.lineTo(0, h); } else { ctx.lineTo(w, 0); ctx.lineTo(0, 0); }
    ctx.closePath(); ctx.fillStyle = 'rgba(150,170,205,0.05)'; ctx.fill();
    // faint terminator line
    ctx.beginPath(); trace(); ctx.strokeStyle = 'rgba(150,175,215,0.28)'; ctx.lineWidth = 1; ctx.stroke();
  }

  // real ground tracks — per-constellation, subtle (mirrors the globe's gtrails treatment;
  // trailBreak splits at disconnect gaps AND the ±180° seam — no chords, no full-width streaks)
  if (g.opts.trails && g.gtrails) {
    ctx.lineWidth = 1.3;
    const nowS = Date.now() / 1000;
    const span = g.opts.trailAge || 1800;   // fade over the actual TRAIL window
    for (const [key, tr] of g.gtrails) {
      if (tr.length < 2) continue;
      const col = trackColor(tok, key);
      const refT = tr[tr.length - 1].t || nowS;
      let prev = null, pq = null;
      for (const p of tr) {
        const q = P(p.lon, p.lat);
        // age-faded per segment (newest brightest), matching the globe + polar plot
        if (prev && pq && !trailBreak(prev, p, true)) {
          const age = Math.min(1, Math.max(0, (refT - (p.t || refT)) / span));
          ctx.globalAlpha = 0.45 * (1 - age) + 0.05; ctx.strokeStyle = col;
          ctx.beginPath(); ctx.moveTo(pq.x, pq.y); ctx.lineTo(q.x, q.y); ctx.stroke();
        }
        prev = p; pq = q;
      }
    }
    ctx.globalAlpha = 1;
  }

  // satellites at their true sub-points — the overlay the design lacked. Used sats brighter/larger.
  ctx.font = FONT; ctx.textAlign = 'left';
  for (const sat of g.sats) {
    if (!sat.geo || !Number.isFinite(sat.geo.lat) || !Number.isFinite(sat.geo.lon)) continue;
    const p = P(sat.geo.lon, sat.geo.lat), col = tok[sat.tok] || tok.txt3;
    ctx.fillStyle = col; ctx.shadowColor = col; ctx.shadowBlur = sat.used === false ? 4 : 8;
    ctx.globalAlpha = sat.used === false ? 0.6 : 1;
    ctx.beginPath(); ctx.arc(p.x, p.y, sat.used === false ? 2.2 : 3, 0, TAU); ctx.fill();
    ctx.shadowBlur = 0; ctx.globalAlpha = 1;
    if (g.opts.labels) { ctx.fillStyle = tok.txt3; ctx.fillText(sat.key, p.x + 5, p.y + 3); }
  }

  // sub-solar glyph — warm bloom
  if (g.sun) {
    const sp = P(g.sun.subLon, g.sun.subLat);
    ctx.fillStyle = tok.acq; ctx.shadowColor = tok.acq; ctx.shadowBlur = 16;
    ctx.beginPath(); ctx.arc(sp.x, sp.y, 6, 0, TAU); ctx.fill(); ctx.shadowBlur = 0;
  }

  // sub-lunar glyph — cool, dimmer than the sun, so celestial markers are symmetric with the
  // polar plot (which was the only view drawing the moon). Radius tracks illuminated fraction.
  if (g.moon) {
    const mp = P(g.moon.subLon, g.moon.subLat), r = 3.5 + 2 * (g.moon.illum || 0);
    ctx.fillStyle = '#c8d2e6'; ctx.shadowColor = '#9fb0d0'; ctx.shadowBlur = 8;
    ctx.beginPath(); ctx.arc(mp.x, mp.y, r, 0, TAU); ctx.fill(); ctx.shadowBlur = 0;
    if (g.opts.labels) { ctx.fillStyle = tok.txt3; ctx.fillText('☾', mp.x + 6, mp.y + 3); }
  }

  // observer — cross-haired ring
  if (g.obs) {
    const op = P(g.obs.lon, g.obs.lat);
    ctx.strokeStyle = tok.lock; ctx.lineWidth = 1.4;
    ctx.beginPath(); ctx.arc(op.x, op.y, 5, 0, TAU); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(op.x - 8, op.y); ctx.lineTo(op.x + 8, op.y); ctx.moveTo(op.x, op.y - 8); ctx.lineTo(op.x, op.y + 8); ctx.stroke();
    if (g.opts.labels) { ctx.fillStyle = tok.lock; ctx.fillText('OBS', op.x + 9, op.y - 7); }
  }
}

// ---------------------------------------------------------------- brightness curve mini-editor
export function drawGamma(canvas, tok, gamma, brightness) {
  const { ctx, w, h } = c2d(canvas);
  clear(ctx, w, h, tok);
  ctx.strokeStyle = tok.line; ctx.strokeRect(0.5, 0.5, w - 1, h - 1);
  ctx.strokeStyle = tok.line; ctx.globalAlpha = 0.6;
  ctx.beginPath(); ctx.moveTo(0, h / 2); ctx.lineTo(w, h / 2); ctx.moveTo(w / 2, 0); ctx.lineTo(w / 2, h); ctx.stroke();
  ctx.globalAlpha = 1;
  ctx.strokeStyle = tok.txt2; ctx.beginPath();
  for (let i = 0; i <= 40; i++) {
    const x = i / 40, y = Math.pow(x, gamma);
    i ? ctx.lineTo(x * w, h - y * h) : ctx.moveTo(0, h);
  }
  ctx.stroke();
  const bx = brightness, by = Math.pow(bx, gamma);
  ctx.fillStyle = tok.led; sq(ctx, bx * w, h - by * h, 5);
}

// The firmware's OWN ADC→DAC lookup (generateDACbuffer, main.c:5686-5705): piecewise-linear over
// the five stops, EXTRAPOLATED past the ends — the linear search leaves i on the last segment, so
// `factor` runs beyond 0..1 — and then the RESULT clamped to the rails. macOS flattens at the
// endpoint DAC instead, and the two disagree below BS1 whenever BS1 isn't at (0,0). This is the law
// the clock runs, so it is the one the editor draws. Evaluated in the app's human DAC convention:
// the firmware stores each stop as 4095−out, and a linear interpolation commutes with that
// inversion, so the human answer needs no un-inverting.
export function dacAt(points, adc) {
  const n = points.length;
  if (!n) return 0;
  if (n === 1) return Math.max(0, Math.min(4095, points[0].dac));
  let i = 1;
  for (; i < n - 1; i++) if (points[i].adc > adc) break;
  const p0 = points[i - 1], p1 = points[i];
  const f = (adc - p0.adc) / (p1.adc - p0.adc);   // NO max(1,…) guard — the firmware has none either
  const out = p0.dac * (1 - f) + p1.dac * f;
  // Two coincident stops divide by zero, and the clock's answer to that is the dim rail, not a
  // sensible interpolation. Same guard, same order: out>4095 || !isfinite -> 4095, then floor at 0.
  if (!Number.isFinite(out) || out > 4095) return 4095;
  return out < 0 ? 0 : out;
}

// The 5-point ambient-light DAC curve (ADC 0..4095 → DAC 0..4095), ported from
// BrightnessView.swift's curveGraph. Accent polyline + dots over a dashed linear reference;
// the point being dragged is filled. Pure renderer — the controller owns the points + drag.
// `o` adds the three things the Mac needed a modal 3-D surface for:
//   presets — the factory responses as ghost curves, so an edit reads against them in place
//   interp  — the EFFECTIVE curve (dacAt above), which shows the extrapolated/clamped tails
//   live    — the operating point: where the ambient code currently sits on that curve
// x is sensor ADC, not time, so this plot never calls nowEdge — it has no "now" to mark.
export function drawDacCurve(canvas, tok, points, dragIdx, o = {}) {
  const { ctx, w, h } = c2d(canvas);
  clear(ctx, w, h, tok);
  ctx.strokeStyle = tok.line; ctx.strokeRect(0.5, 0.5, w - 1, h - 1);
  const X = (adc) => adc / 4095 * w, Y = (dac) => h - dac / 4095 * h;
  ctx.strokeStyle = tok.line; ctx.globalAlpha = 0.5; ctx.beginPath();
  for (let i = 1; i < 4; i++) { ctx.moveTo(w * i / 4, 0); ctx.lineTo(w * i / 4, h); ctx.moveTo(0, h * i / 4); ctx.lineTo(w, h * i / 4); }
  ctx.stroke(); ctx.globalAlpha = 1;
  ctx.strokeStyle = tok.txt3; ctx.setLineDash([3, 3]); ctx.globalAlpha = 0.55;
  ctx.beginPath(); ctx.moveTo(0, h); ctx.lineTo(w, 0); ctx.stroke();
  ctx.setLineDash([]); ctx.globalAlpha = 1;
  if (o.presets) {
    ctx.strokeStyle = tok.txt3; ctx.globalAlpha = 0.35;
    for (const g of o.presets) {
      ctx.beginPath();
      g.forEach((p, i) => { const x = X(p.adc), y = Y(p.dac); i ? ctx.lineTo(x, y) : ctx.moveTo(x, y); });
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
  }
  ctx.strokeStyle = tok.led; ctx.lineWidth = 1.6; ctx.beginPath();
  points.forEach((p, i) => { const x = X(p.adc), y = Y(p.dac); i ? ctx.lineTo(x, y) : ctx.moveTo(x, y); });
  ctx.stroke(); ctx.lineWidth = 1;
  // Over the chords: the curve the clock actually follows. Identical between BS1 and BS5, so all it
  // adds is the truth outside them — the extrapolated ramp and the rail it clamps against.
  if (o.interp) {
    ctx.strokeStyle = tok.led; ctx.lineWidth = 2.2; ctx.beginPath();
    for (let i = 0; i <= 96; i++) {
      const adc = i / 96 * 4095, x = X(adc), y = Y(dacAt(points, adc));
      i ? ctx.lineTo(x, y) : ctx.moveTo(x, y);
    }
    ctx.stroke(); ctx.lineWidth = 1;
  }
  points.forEach((p, i) => {
    const x = X(p.adc), y = Y(p.dac);
    ctx.beginPath(); ctx.arc(x, y, i === dragIdx ? 5.5 : 4, 0, Math.PI * 2);
    ctx.fillStyle = i === dragIdx ? tok.led : tok.inset; ctx.fill();
    ctx.strokeStyle = tok.led; ctx.lineWidth = 1.4; ctx.stroke(); ctx.lineWidth = 1;
  });
  // The operating point — ambient code in, rail out. Ticks on both axes give it a reading on each
  // scale; the square is the point itself. Absent (null) whenever nothing honest drives it.
  if (o.live) {
    const lx = X(o.live.adc), ly = Y(o.live.dac);
    ctx.save();
    ctx.strokeStyle = tok.led; ctx.lineWidth = 1;
    ctx.globalAlpha = 0.24; ctx.setLineDash([2, 3]);
    ctx.beginPath(); ctx.moveTo(lx, ly); ctx.lineTo(lx, h); ctx.moveTo(lx, ly); ctx.lineTo(0, ly); ctx.stroke();
    ctx.setLineDash([]); ctx.globalAlpha = 0.65;
    ctx.beginPath();
    ctx.moveTo(lx, h); ctx.lineTo(lx, h - 7); ctx.moveTo(lx, 0); ctx.lineTo(lx, 7);
    ctx.moveTo(0, ly); ctx.lineTo(7, ly); ctx.moveTo(w, ly); ctx.lineTo(w - 7, ly);
    ctx.stroke();
    ctx.restore();
    ctx.fillStyle = tok.led; sq(ctx, lx, ly, 7);
    const right = lx > w - 78;
    ctx.font = FONT; ctx.fillStyle = tok.txtHi;
    ctx.textAlign = right ? 'right' : 'left'; ctx.textBaseline = 'alphabetic';
    ctx.fillText(Math.round(o.live.adc) + ' → ' + Math.round(o.live.dac), lx + (right ? -9 : 9), Math.max(12, ly - 9));
  }
}

// ---- pccd flight-recorder archive -----------------------------------------------------------------
// Rows come from GET /history (server-side decimated CSV parsed in serial.js). Absolute-time x-axis:
// these charts show a recorded range, so ends are labelled with wall-clock times, not "-30m..now".
const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'], DAY = 86400;
const EVERY = [60, 120, 300, 600, 900, 1800, 3600, 7200, 10800, 21600, 43200, ...[1, 2, 4, 7, 14, 28, 56, 112, 224].map((d) => d * DAY)];
/// The time under a recording, in UTC as the recorder keeps it: round hours, or days, as many as have room.
function dateTicks(ctx, tok, fr, t0, t1) {
  const step = EVERY.find((s) => (t1 - t0) / s <= Math.max(1, Math.floor(fr.iw / 68))) || EVERY.at(-1), marks = [];
  ctx.strokeStyle = tok.lineSoft || tok.line; ctx.lineWidth = 1; ctx.globalAlpha = 0.55; ctx.beginPath();
  for (let t = Math.ceil(t0 / step) * step; t <= t1; t += step) {
    const x = fr.X((t - t0) / (t1 - t0)), [, month, day, hour] = new Date(t * 1000).toISOString().match(/-(\d\d)-(\d\d)T(\d\d:\d\d)/);
    ctx.moveTo(x, fr.m.t + 1); ctx.lineTo(x, fr.m.t + fr.ih - 1);
    marks.push([t % DAY ? hour : +day + ' ' + MONTHS[month - 1], x]);
  }
  ctx.stroke(); ctx.globalAlpha = 1;
  below(ctx, tok, fr, marks, 34);
  ctx.textAlign = 'left'; ctx.fillText('UTC', 5, fr.m.t + fr.ih + 5);
}
/// From the first row to the last one. One row alone is at the left edge.
const spanOf = (rows) => [rows[0].t, Math.max(rows[rows.length - 1].t, rows[0].t + 1)];
/// Three marks on a scale of microseconds from `lo` to `hi`: [the marks, how to write one, their unit].
function usScale(lo, hi) {
  const ms = Math.max(-lo, hi) >= 1000;
  return [[0.1, 0.5, 0.9].map((f) => ({ f, v: lo + (hi - lo) * f })), (v) => (ms ? signed(v / 1000, 1) : signed(v)), ms ? 'ms' : 'µs'];
}
export function drawArchiveOffset(canvas, tok, rows) {
  const { ctx, w, h } = c2d(canvas);
  clear(ctx, w, h, tok);
  if (!rows || !rows.length) { say(ctx, w, h, tok, 'NOTHING RECORDED IN THIS TIME'); return; }
  const [t0, t1] = spanOf(rows);
  let lo = Infinity, hi = -Infinity;
  for (const r of rows) { if (r.off_min < lo) lo = r.off_min; if (r.off_max > hi) hi = r.off_max; }
  const pad = Math.max((hi - lo) * 0.15, 1); lo -= pad; hi += pad;
  const [marks, name, unit] = usScale(lo, hi), fr = frame(ctx, w, h, tok, { ml: gutter(marks.map(({ v }) => name(v))) });
  const X = (t) => fr.X((t - t0) / (t1 - t0)), Y = (v) => fr.Y((v - lo) / (hi - lo));
  yTicks(ctx, tok, fr, marks, name); dateTicks(ctx, tok, fr, t0, t1);
  ctx.fillStyle = 'rgba(255,59,46,0.16)';                        // from the least to the most in each row, up to the next gap
  const step = usualStep(rows);
  for (let i = 0, j; i < rows.length; i = j) {
    for (j = i + 1; j < rows.length && rows[j].t - rows[j - 1].t <= 3 * step;) j++;
    const part = rows.slice(i, j);
    ctx.beginPath();
    part.forEach((r, k) => (k ? ctx.lineTo(X(r.t), Y(r.off_max)) : ctx.moveTo(X(r.t), Y(r.off_max))));
    for (const r of part.reverse()) ctx.lineTo(X(r.t), Y(r.off_min));
    ctx.closePath(); ctx.fill();
  }
  ctx.strokeStyle = tok.led; ctx.lineWidth = 1.25; trace(ctx, rows, X, Y, 'off_mean', step);
  if (lo < 0 && hi > 0) { ctx.strokeStyle = tok.line; ctx.globalAlpha = 0.7; ctx.beginPath(); ctx.moveTo(fr.m.l, Y(0)); ctx.lineTo(fr.m.l + fr.iw, Y(0)); ctx.stroke(); ctx.globalAlpha = 1; }
  tag(ctx, tok, fr, 'tl', unit);
}
export function drawArchiveAux(canvas, tok, rows) {
  const { ctx, w, h } = c2d(canvas);
  clear(ctx, w, h, tok);
  if (!rows || !rows.length) { say(ctx, w, h, tok, 'NOTHING RECORDED IN THIS TIME'); return; }
  const [t0, t1] = spanOf(rows);
  /// One of the two lines on its own scale, or null: its values can be missing.
  const scale = (key, digits, unit) => {
    const v = rows.map((r) => r[key]).filter((x) => x != null);
    if (!v.length) return null;
    const least = Math.min(...v), most = Math.max(...v), pad = Math.max((most - least) * 0.15, 0.05), lo = least - pad, hi = most + pad;
    return { lo, hi, marks: [0.12, 0.88].map((f) => ({ f, v: lo + (hi - lo) * f })), name: (x) => signed(x, hi - lo < 1 ? 2 : digits) + unit };
  };
  const drift = scale('ppm', 1, ''), heat = scale('temp', 1, '°'), wide = (k) => (k ? gutter(k.marks.map(({ v }) => k.name(v))) : 34);
  const fr = frame(ctx, w, h, tok, { ml: wide(drift), mr: heat ? wide(heat) : 13 }), X = (t) => fr.X((t - t0) / (t1 - t0));
  dateTicks(ctx, tok, fr, t0, t1);
  const draw = (key, k, color, width) => { ctx.strokeStyle = color; ctx.lineWidth = width; trace(ctx, rows, X, (v) => fr.Y((v - k.lo) / (k.hi - k.lo)), key, usualStep(rows)); };
  if (drift) { yTicks(ctx, tok, fr, drift.marks, drift.name); draw('ppm', drift, tok.led, 1.25); tag(ctx, tok, fr, 'tl', 'ppm', tok.led); }
  if (heat) {
    ctx.font = FONT; ctx.fillStyle = tok.acq; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
    for (const { v, f } of heat.marks) ctx.fillText(heat.name(v), fr.m.l + fr.iw + 5, fr.Y(f));
    draw('temp', heat, tok.acq, 1); tag(ctx, tok, fr, 'tr', 'die °C', tok.acq);
  }
}
export function drawArchiveSky(canvas, tok, rows) {
  const { ctx, w, h } = c2d(canvas);
  clear(ctx, w, h, tok);
  if (!rows || !rows.length) { say(ctx, w, h, tok, 'NOTHING RECORDED IN THIS TIME'); return; }
  const [t0, t1] = spanOf(rows), fr = frame(ctx, w, h, tok, { mr: 34 }), X = (t) => fr.X((t - t0) / (t1 - t0));
  const Yc = (v) => fr.Y(Math.min(v, 56) / 56);                  // C/N0 fixed 0..56 dB-Hz
  const most = rows.reduce((a, r) => Math.max(a, r.used || 0), 1), Yu = (v) => fr.Y(v / (most + 2));
  yTicks(ctx, tok, fr, [20, 40].map((v) => ({ v, f: v / 56 })), (v) => v); dateTicks(ctx, tok, fr, t0, t1);
  ctx.font = FONT; ctx.fillStyle = tok.acq; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
  ctx.fillText(most, fr.m.l + fr.iw + 5, Yu(most));
  // MAX is pccd's (per-bucket strongest sat); the browser log's minute rows keep only the mean.
  ctx.strokeStyle = tok.txt3; ctx.lineWidth = 1; ctx.setLineDash([3, 3]); trace(ctx, rows, X, Yc, 'cn0_max', usualStep(rows)); ctx.setLineDash([]);
  ctx.strokeStyle = tok.led; ctx.lineWidth = 1.25; trace(ctx, rows, X, Yc, 'cn0_mean', usualStep(rows));
  ctx.strokeStyle = tok.acq; trace(ctx, rows, X, Yu, 'used', usualStep(rows));
  tag(ctx, tok, fr, 'tl', 'dB-Hz'); tag(ctx, tok, fr, 'tr', 'USED', tok.acq);
}

// ---- SIGNAL PATH — the pccd prefilter explainer ---------------------------------------------------
// One hero canvas. LEFT: a live time-series of raw PPS offsets with the MAD gate keep-zone, the
// rejected outliers on drop-ticks, and the trimmed-mean output trace. RIGHT (>=520px wide): a
// co-registered marginal — raw vs clean distributions on the SAME microsecond ruler as the series,
// so the variance collapse is one gesture on one axis. Consumes runPrefilter() output directly.
//   pf   = { perSample:[{t,raw,med,sigma,lo,hi,rejected,gated}], groups:[{t,clean,members}], stats }
//   opts = { K, window, reduced, nowIdx }   nowIdx = newest visible sample (the sweep cursor)
function binCounts(vals, lo, hi, n) {
  const b = new Array(n).fill(0);
  const span = hi - lo || 1;
  for (const v of vals) { let i = Math.floor((v - lo) / span * n); if (i < 0) i = 0; if (i >= n) i = n - 1; b[i]++; }
  return b;
}
export function drawSignalPath(canvas, tok, pf, opts) {
  const { ctx, w, h } = c2d(canvas);
  clear(ctx, w, h, tok);
  const O = opts || {};
  const ps = pf && pf.perSample, gr = pf && pf.groups, st = pf && pf.stats;
  if (!ps || !ps.length) {
    say(ctx, w, h, tok, 'NO SAMPLES'); return;
  }
  const K = O.K != null ? O.K : 3;
  const win = O.window || 64;
  const reduced = !!O.reduced;
  const nowIdx = O.nowIdx == null ? ps.length - 1 : Math.max(0, Math.min(ps.length - 1, O.nowIdx | 0));

  // shared Y(offset µs) ruler — spans the FULL raw set so the cloud (incl. outliers) always fits
  let lo = Infinity, hi = -Infinity;
  for (const p of ps) { if (p.raw < lo) lo = p.raw; if (p.raw > hi) hi = p.raw; }
  if (!isFinite(lo)) { lo = -1; hi = 1; }
  const pad = Math.max((hi - lo) * 0.15, 2); lo -= pad; hi += pad;

  // marginal reserve: only on a roomy canvas; below ~520px give the series the full width
  const MR = w >= 520 ? Math.max(150, Math.min(184, w * 0.26)) : 0;
  const [marks, name, unit] = usScale(lo, hi), fr = frame(ctx, w, h, tok, { ml: gutter(marks.map(({ v }) => name(v))), mr: MR + 13, mt: MR ? 15 : 8 });
  const Y = (v) => fr.Y((v - lo) / (hi - lo));
  const N = ps.length;
  const X = (i) => fr.X(i / Math.max(1, N - 1));

  yTicks(ctx, tok, fr, marks, name);
  if (lo < 0 && hi > 0) { ctx.strokeStyle = tok.line; ctx.globalAlpha = 0.7; ctx.beginPath(); ctx.moveTo(fr.m.l, Y(0)); ctx.lineTo(fr.m.l + fr.iw, Y(0)); ctx.stroke(); ctx.globalAlpha = 1; }

  // The axis below counts pulses.
  const each = [10, 20, 50, 100, 200, 500, 1000].find((n) => N / n <= (fr.iw < 300 ? 3 : 6)) || 2000;
  below(ctx, tok, fr, Array.from({ length: Math.floor(N / each) + 1 }, (_, k) => [String(k * each), X(k ? k * each - 1 : 0)]));

  ctx.save(); ctx.beginPath(); ctx.rect(fr.m.l, fr.m.t, fr.iw, fr.ih); ctx.clip();       // the gate can be wider than the pulses
  const latest = ps[nowIdx].gated ? ps[nowIdx] : (() => { for (let i = nowIdx; i >= 0; i--) if (ps[i].gated) return ps[i]; return null; })();
  const med = latest ? latest.med : 0;

  // 1 — MAD gate keep-zone: ribbon between lo/hi, flat lock-tint (no gradient), hairline edges
  const gated = [];
  for (let i = 0; i <= nowIdx; i++) if (ps[i].gated) gated.push(i);
  if (gated.length > 1) {
    ctx.beginPath();
    gated.forEach((i, k) => { const x = X(i), y = Y(ps[i].hi); k ? ctx.lineTo(x, y) : ctx.moveTo(x, y); });
    for (let k = gated.length - 1; k >= 0; k--) { const i = gated[k]; ctx.lineTo(X(i), Y(ps[i].lo)); }
    ctx.closePath();
    ctx.fillStyle = tok.lock; ctx.globalAlpha = 0.07; ctx.fill(); ctx.globalAlpha = 1;
    ctx.strokeStyle = tok.line2; ctx.lineWidth = 1;
    for (const edge of ['hi', 'lo']) { ctx.beginPath(); gated.forEach((i, k) => { const x = X(i), y = Y(ps[i][edge]); k ? ctx.lineTo(x, y) : ctx.moveTo(x, y); }); ctx.stroke(); }
  }
  // 2 — running median (dashed)
  if (gated.length > 1) {
    ctx.strokeStyle = tok.txt3; ctx.lineWidth = 1; ctx.setLineDash([3, 3]); ctx.beginPath();
    gated.forEach((i, k) => { const x = X(i), y = Y(ps[i].med); k ? ctx.lineTo(x, y) : ctx.moveTo(x, y); });
    ctx.stroke(); ctx.setLineDash([]);
  }

  // 3 — raw persistence phosphor: accepted raw samples as alpha-stacked squares (no glow)
  ctx.fillStyle = tok.txt3;
  for (let i = 0; i <= nowIdx; i++) { const p = ps[i]; if (p.rejected) continue; const age = nowIdx - i; ctx.globalAlpha = reduced ? 0.18 : (0.12 + 0.5 * Math.max(0, 1 - age / win)); sq(ctx, X(i), Y(p.raw), 3); }
  ctx.globalAlpha = 1;

  // 4 — rejected outliers: the one bold accent, on drop-ticks to the gate edge they crossed
  let rejVis = 0;
  ctx.fillStyle = tok.led; ctx.strokeStyle = tok.led;
  for (let i = 0; i <= nowIdx; i++) { const p = ps[i]; if (!p.rejected) continue; rejVis++; const x = X(i); const edge = p.raw > p.med ? p.hi : p.lo; ctx.globalAlpha = 0.55; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(x, Y(p.raw)); ctx.lineTo(x, Y(edge)); ctx.stroke(); ctx.globalAlpha = 1; sq(ctx, x, Y(p.raw), 4); }

  // 5 — group boundary ticks (aggregation cadence)
  ctx.strokeStyle = tok.lineSoft || tok.line; ctx.globalAlpha = 0.6; ctx.lineWidth = 1;
  for (const g of gr) { if (g.xi > nowIdx) continue; const x = X(g.xi); ctx.beginPath(); ctx.moveTo(x, fr.m.t + fr.ih - 4); ctx.lineTo(x, fr.m.t + fr.ih); ctx.stroke(); }
  ctx.globalAlpha = 1;

  // 6 — clean output trace: the disciplined signal threading the cloud
  const gvis = gr.filter((g) => g.xi <= nowIdx);
  if (gvis.length) {
    ctx.strokeStyle = tok.lock; ctx.lineWidth = 1.5; ctx.beginPath();
    gvis.forEach((g, k) => { const x = X(g.xi), y = Y(g.clean); k ? ctx.lineTo(x, y) : ctx.moveTo(x, y); }); ctx.stroke();
    ctx.fillStyle = tok.lock;
    gvis.forEach((g, k) => { const fresh = !reduced && k === gvis.length - 1 && (nowIdx - g.xi) < 6; sq(ctx, X(g.xi), Y(g.clean), fresh ? 4 : 3); });
  }

  // 7 — RMS envelopes (reference lines): wide raw band vs thin clean band, on the shared ruler
  if (st) {
    const drawEnv = (r, col, dash) => { ctx.strokeStyle = col; ctx.lineWidth = 1; ctx.setLineDash(dash); for (const s of [med + r, med - r]) { const y = Y(s); if (y < fr.m.t || y > fr.m.t + fr.ih) continue; ctx.beginPath(); ctx.moveTo(fr.m.l, y); ctx.lineTo(fr.m.l + fr.iw, y); ctx.stroke(); } ctx.setLineDash([]); };
    ctx.globalAlpha = 0.6; drawEnv(st.rawRms, tok.txt3, [2, 3]); ctx.globalAlpha = 0.9; drawEnv(st.cleanRms, tok.lock, []); ctx.globalAlpha = 1;
  }

  ctx.restore();
  tag(ctx, tok, fr, 'tl', unit); tag(ctx, tok, fr, 'br', 'pulses');
  if (rejVis) tag(ctx, tok, fr, 'tr', 'REJECTED ' + rejVis, tok.led);
  if (!gated.length) tag(ctx, tok, fr, 'bl', 'GATE ARMING');       // the first samples: nothing is rejected yet

  // ---- RIGHT marginal: raw vs clean distributions on the SAME Y ruler ----
  if (MR) {
    const mx0 = fr.m.l + fr.iw + 14, mw = w - 14 - mx0, xs = mx0 + mw * 0.5, half = mw * 0.5 - 6;
    const nb = 41, bh = fr.ih / nb;
    ctx.strokeStyle = tok.line2; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(xs + 0.5, fr.m.t); ctx.lineTo(xs + 0.5, fr.m.t + fr.ih); ctx.stroke();
    // Both marginals summarise the FULL sets (raw = every sample, clean = every group) so a partial
    // sweep never compares mismatched populations; the live trace stays gvis.
    const rawB = binCounts(ps.map((p) => p.raw), lo, hi, nb);
    const clnB = binCounts(gr.map((g) => g.clean), lo, hi, nb);
    const rawMax = Math.max(1, ...rawB), clnMax = Math.max(1, ...clnB);
    // raw lobe grows LEFT (filled txt2), clean lobe grows RIGHT (lock outline)
    ctx.fillStyle = tok.txt2; ctx.globalAlpha = 0.5;
    for (let i = 0; i < nb; i++) { if (!rawB[i]) continue; const len = rawB[i] / rawMax * half; const y = fr.m.t + (nb - 1 - i) * bh; ctx.fillRect(xs - len, y + 0.5, len, Math.max(1, bh - 1)); }
    ctx.globalAlpha = 1; ctx.strokeStyle = tok.lock; ctx.lineWidth = 1;
    for (let i = 0; i < nb; i++) { if (!clnB[i]) continue; const len = clnB[i] / clnMax * half; const y = fr.m.t + (nb - 1 - i) * bh; ctx.strokeRect(xs + 0.5, y + 0.5, len, Math.max(1, bh - 1)); }
    // ±K·σ verticals across the raw lobe; mass beyond tints amber (what the gate clips)
    if (latest) {
      ctx.strokeStyle = tok.line2; ctx.setLineDash([2, 2]); ctx.lineWidth = 1;
      for (const s of [med + K * latest.sigma, med - K * latest.sigma]) { const y = Y(s); if (y < fr.m.t || y > fr.m.t + fr.ih) continue; ctx.beginPath(); ctx.moveTo(xs - half, y); ctx.lineTo(xs, y); ctx.stroke(); }
      ctx.setLineDash([]);
    }
    // headers + σ brackets when there's room
    ctx.font = FONT; ctx.textBaseline = 'top';
    ctx.fillStyle = tok.txt2; ctx.textAlign = 'center'; ctx.fillText('RAW', xs - half * 0.5, 2);
    ctx.fillStyle = tok.lock; ctx.fillText('FILTERED', xs + half * 0.5, 2);
    if (st && half > 40) {
      const brk = (x, r, col, lab, side) => { ctx.strokeStyle = col; ctx.lineWidth = 1; const y0 = Y(med + r), y1 = Y(med - r); ctx.beginPath(); ctx.moveTo(x, y0); ctx.lineTo(x, y1); ctx.moveTo(x - 2, y0); ctx.lineTo(x + 2, y0); ctx.moveTo(x - 2, y1); ctx.lineTo(x + 2, y1); ctx.stroke(); ctx.fillStyle = col; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.save(); ctx.translate(x, (y0 + y1) / 2); ctx.rotate(-Math.PI / 2); ctx.fillText(lab, 0, 9 * side); ctx.restore(); };
      brk(xs - half - 2, st.rawRms, tok.txt3, 'σ', -1);
      brk(xs + half + 2, st.cleanRms, tok.lock, 'σ', 1);
    }
  }
}
