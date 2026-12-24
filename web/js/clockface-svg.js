// clockface-svg.js — resolution-independent SVG face for the Precision Clock Mk IV.
//
// A drop-in alternative to the canvas renderer in clockface.js: same factory API, same
// firmware-derived geometry and pure logic (reused verbatim from CLOCKFACE_CORE — never
// re-measured), just vector output instead of raster. Because the <svg> viewBox is expressed
// in the firmware's own H-units, the browser rasterizes at native resolution: always crisp,
// no dpr / backing-store bookkeeping.

import { CLOCKFACE_CORE } from './clockface.js?v=94';
import { COLON, DIGITS_X0, HEAD, HOLE, MODULE, PANE, RECTS, SHEET, partList } from './clock-parts.js?v=3';

const SVGNS = 'http://www.w3.org/2000/svg';
const el = (tag, attrs) => {
  const e = document.createElementNS(SVGNS, tag);
  if (attrs) for (const k in attrs) e.setAttribute(k, attrs[k]);
  return e;
};

// Unique glow-filter id per instance (multiple faces coexist on one page).
let uid = 0;

// viewBox parameters (H-units): a hair of uniform pad, and the glow blur radius.
const PAD = 0.03;
const GLOW_R = 0.04;
// Off-segment opacity. The unlit "ghost 8" is a FAINT dark-red, not a solid one — kept low so
// unlit digits recede. (Previously 1.0, which — combined with a crisp-layer drop-shadow that
// follows alpha, not colour — made every off-segment cast a full red halo: the "unlit digits
// glow too strong" bug.)
const DIM_ALPHA = 0.5;

// ---- the parts on a board: hinge block, screws, cover, buttons, light sensor --------------------------------------
// clock-parts.js has every measure, in millimetres, from mitxela's drawings. The digits put 18 mm (the end of the
// hinge column) at viewBox x = 0, and 34.2 mm is one viewBox unit, so a measure maps straight in.
const HW_VBX = (mm) => (mm - DIGITS_X0) / 34.2;   // mm along the board → viewBox x
const HW_VBR = (mm) => mm / 34.2;                 // a length in mm → viewBox
// The view is the whole board: 12 mm hinge column, ten digits of 24.13 mm, 12 mm cover. 265.365 by 34.56 mm.
const HW_BOARD_L = HW_VBX(PANE.x0), HW_BOARD_R = HW_VBX(PANE.x1);
const HW_BOARD_ASPECT = (PANE.x1 - PANE.x0) / PANE.h;
const HW_HIT = 4.4;                               // mm: what a finger gets of a 3.5 mm button. The two are 9 mm apart.
// The materials of the clock. base.css has each colour once (the clock is dark in both themes). The value here is
// the same one, for a page without that style sheet.
const FACE = 'var(--clock-face, #0b0c0f)', FACE_HI = 'var(--clock-face-hi, #1a1c22)';      // the black face of a digit
const SEAM = 'var(--clock-seam, #22252c)';                                                  // the edge of a part
const PRINT = 'var(--clock-print, #0d0e11)', DELRIN = 'var(--clock-delrin, #121419)';       // printed covers, the hinge
const HEAD_HI = 'var(--clock-head-hi, #565b66)', HEAD_MID = 'var(--clock-head, #1c1e23)', HEAD_LO = 'var(--clock-head-lo, #08090b)';   // a screw head
const LENS = 'var(--clock-lens, #2c2f37)', LENS_LO = 'var(--clock-lens-lo, #050607)';       // the light sensor: a black dome, with a faint highlight
const HOLLOW = 'var(--inset, #040506)';                                                     // a socket, a button's hole
// The acrylic front: the smoke of the sheet, what its surface reflects, and its cut edge.
const SMOKE = 'var(--clock-smoke, #050607)', GLOSS = 'var(--clock-gloss, #dfe7f5)', SHEET_EDGE = 'var(--clock-glass-edge, #3a3f4a)';
const SMOKE_DEPTH = 0.62;   // how much of what is behind the sheet its smoke takes
const GHOST = 'var(--clock-ghost, #2a2d35)';   // the outline of a lamp that is off, seen through the smoke
// Lit-only glow layer. The bloom is a GPU-composited CSS drop-shadow on the GLOW group (whose
// polys are shown only where a segment is lit), NOT an feGaussianBlur (which re-rasterises
// every frame and tanks paint) and NOT on the crisp layer (which would halo off-segments too).
const GLOW = true;

export function createClockFaceSVG(container, opts = {}) {
  const {
    SEG_POLYS, GLYPH, GEO, segOn,
    DP_DIA, DP_OFF_X, DP_OFF_Y, DASH,
    dateGlyph, LUT_TIME, MODES, getFields, buildLayout, buildColonTables, COLON_MODES,
    DEFAULT_TOKENS,
  } = CLOCKFACE_CORE;

  const state = {
    rows: opts.rows || ['date', 'time'],
    mode: opts.mode || 'iso8601',
    modeCtx: opts.modeCtx || {},
    colonMode: opts.colonMode || 'heartbeat',
    brightness: opts.brightness ?? 0.85,
    precision: opts.precision ?? 3,
    inverted: !!opts.inverted,
    utc: !!opts.utc,
    deviceFrame: null,
    hardware: !!opts.hardware,   // render the physical board furniture (buttons / screws / light sensor)
    front: opts.front === 'acrylic' ? 'acrylic' : 'bare',   // mitxela's smoked acrylic front, or the bare clock
    onButton: opts.onButton || null,            // a click on a drawn button, when press and release are not asked for
    onButtonDown: opts.onButtonDown || null,    // press and release of a drawn button, as they happen
    onButtonUp: opts.onButtonUp || null,
    hwSpec: opts.hwSpec || null,        // the parts, as clock-parts.js lists them: [{id,row,kind,x,y}] in mm
    hwCalibrate: !!opts.hwCalibrate,    // calibration overlay: mm grid + draggable handles + readout
    onHwMove: opts.onHwMove || null,    // (id, {x, y}) in mm, as a part is dragged
  };
  let vbParams = null;   // last viewBox {x,y,w,h} — for pointer→mm mapping while calibrating
  let layout = buildLayout(state.rows);
  let colonTbl = buildColonTables(state.colonMode);
  let tokens = resolveTokens(opts.tokens);

  const id = ++uid;
  let clockOffsetMs = 0;
  let raf = 0, timeSource = () => new Date(Date.now() + clockOffsetMs), destroyed = false;

  // SVG scaffolding + built element refs (created once, mutated per frame).
  let svg, glowGroup, crispGroup, ghostGroup;
  let glowFilter = 'drop-shadow(0 0 0.3px var(--face-glow, rgba(255,59,46,0.55)))';   // resize() sets its radius
  let lights = null;   // the gradients that depend on where the light is (boards with parts only)
  let cellEls = []; // per row: array of cell descriptors with element handles

  function resolveTokens(override) {
    const cs = typeof getComputedStyle === 'function' ? getComputedStyle(container) : null;
    const v = (name, fb) => {
      const x = cs && cs.getPropertyValue(name).trim();
      return x || fb;
    };
    return {
      // The LED FACE is always a bright screen on dark inset, even in light mode — so it
      // reads the dedicated --face-* tokens (bright in both themes), NOT the chrome --led
      // (which is darkened in light mode for contrast on light surfaces). --inset stays dark.
      led: v('--face-led', DEFAULT_TOKENS.led),
      ledDim: v('--face-dim', DEFAULT_TOKENS.ledDim),
      ledDimSmoked: v('--face-dim-smoked', DEFAULT_TOKENS.ledDimSmoked),
      ledGlow: v('--face-glow', DEFAULT_TOKENS.ledGlow),
      inset: v('--inset', DEFAULT_TOKENS.inset),
      ...(override || {}),
    };
  }

  // A segment that is off: the grey of its diffuser, or almost black behind the smoked front.
  const unlit = () => (state.front === 'acrylic' ? tokens.ledDimSmoked : tokens.ledDim);

  // The outline of a lamp, for the acrylic front: the same shape, as a line with nothing in it.
  function outline(parent, tag, attrs) {
    const n = el(tag, { ...attrs, fill: 'none', 'stroke-width': HW_VBR(0.16) });
    n.style.stroke = GHOST;
    return parent.appendChild(n);
  }

  // Glyph box in LAYOUT units (mirror of the canvas glyphBox(), sans the px scale S).
  //   cell centre cx = row.offX + cell.cx; glyph left = cx - GLYPH.w/2 * scale;
  //   baseline    = row.top + (cellH + GLYPH.h)/2; glyph top = baseline - GLYPH.h*scale.
  function glyphBox(row, cell) {
    const sc = cell.scale;
    const gw = GLYPH.w * sc, gh = GLYPH.h * sc;
    const cx = row.offX + cell.cx;
    const baseline = row.top + (GEO.cellH + GLYPH.h) / 2;
    const top = baseline - gh;
    const left = cx - gw / 2;
    return { left, top, gw, gh, sc };
  }

  const polyPoints = (poly) => poly.map(([x, y]) => `${x},${y}`).join(' ');

  // ----------------------------------------------------------------------------------------
  // Build the SVG DOM once. Structure (per instance):
  //   <svg viewBox=... preserveAspectRatio="xMidYMid meet" style="width/height:100%;display:block">
  //     <defs><filter id="cf-glow-N"><feGaussianBlur stdDeviation=R/></filter></defs>
  //     <rect class="cf-bg"/>                                  ← inset panel background
  //     <g class="cf-glow" filter="url(#cf-glow-N)">           ← blurred halo (lit only)
  //        …lit copies of every segment / dot (opacity toggled per frame)…
  //     </g>
  //     <g class="cf-crisp">                                   ← sharp face on top
  //        …every segment (dim/lit via fill) + colon + DP dots…
  //     </g>
  //   </svg>
  // Each digit cell is a <g transform="translate(left top)"> with a nested scale for small
  // digits, so the SEG_POLYS stay in glyph units. Colons/DP dots are positioned absolutely.
  // ----------------------------------------------------------------------------------------
  function build() {
    container.innerHTML = '';
    cellEls = [];

    let vbX = -PAD, vbW = layout.W + 2 * PAD, vbY = -PAD, vbH = layout.H + 2 * PAD;
    // A board with its parts is drawn whole, at the shape of the real one, so the SVG fills its half of the
    // clock and each digit is where it is on the board.
    if (state.hardware) {
      vbX = HW_BOARD_L; vbW = HW_BOARD_R - HW_BOARD_L;
      vbH = vbW / HW_BOARD_ASPECT;
      const rowMidY = (layout.rows[0] ? layout.rows[0].top : 0) + GEO.cellH / 2;
      vbY = rowMidY - vbH / 2;
    }
    vbParams = { x: vbX, y: vbY, w: vbW, h: vbH };
    svg = el('svg', {
      viewBox: `${vbX} ${vbY} ${vbW} ${vbH}`,
      preserveAspectRatio: 'xMidYMid meet',
    });
    svg.style.width = '100%';
    svg.style.height = '100%';
    svg.style.display = 'block';

    const defs = el('defs');
    const filter = el('filter', {
      id: `cf-glow-${id}`,
      x: '-50%', y: '-50%', width: '200%', height: '200%',
      filterUnits: 'objectBoundingBox',
    });
    filter.appendChild(el('feGaussianBlur', { in: 'SourceGraphic', stdDeviation: GLOW_R }));
    defs.appendChild(filter);
    svg.appendChild(defs);

    // Inset background panel (covers the padded viewBox).
    const bg = el('rect', { x: vbX, y: vbY, width: vbW, height: vbH, class: 'cf-bg', fill: tokens.inset });
    svg.appendChild(bg);

    // Glow layer (behind the crisp layer): lit-only copies of every segment/dot, opacity
    // toggled per frame so ONLY lit segments are visible here. A GPU-composited CSS
    // drop-shadow on this group is the LED bloom — because off-segment copies are invisible,
    // unlit digits cast no halo (the crisp layer carries no filter at all). Radius is dialled
    // in resize(); this seed keeps the first paint bloomed before the first resize lands.
    glowGroup = el('g', { class: 'cf-glow' });
    glowGroup.style.filter = glowFilter;
    crispGroup = el('g', { class: 'cf-crisp' });
    lights = null;
    const fronted = state.hardware && state.front === 'acrylic';
    if (state.hardware) svg.appendChild(buildBody(defs));   // the parts lie under the lamps
    if (fronted) svg.appendChild(buildSheet('sheet'));      // and under the smoke of the sheet
    // Through the smoke a lamp that is off is seen only as a faint outline. The lamps are drawn over the outlines.
    ghostGroup = fronted ? svg.appendChild(el('g', { class: 'cf-ghost' })) : null;
    if (ghostGroup) ghostGroup.style.pointerEvents = 'none';
    svg.appendChild(glowGroup);
    svg.appendChild(crispGroup);
    // In the hardware-calibration overlay, fade the lit digits back to 50% so the furniture
    // handles and mm grid read clearly against them (build() re-runs on toggle, so no reset needed).
    if (state.hwCalibrate) { glowGroup.style.opacity = '0.5'; crispGroup.style.opacity = '0.5'; }

    for (const row of layout.rows) {
      const rowCells = [];
      for (const cell of row.cells) {
        if (cell.kind === 'colon') {
          rowCells.push(buildColon(row, cell));
        } else {
          rowCells.push(buildDigit(row, cell));
        }
      }
      cellEls.push(rowCells);
    }

    if (fronted) svg.appendChild(buildSheet('sheen'));      // what the surface of the sheet reflects
    if (state.hardware) buildHardware();

    container.appendChild(svg);
    // refs are wired; caller renders next.
    refs.bg = bg;
  }

  const refs = { bg: null };

  // A board is drawn in its own frame (clock-parts.js, in mm), so its parts turn with it when the clock opens.
  const rowMid = () => (layout.rows[0] ? layout.rows[0].top : 0) + GEO.cellH / 2;
  const HW_VBY = (mm) => rowMid() + (mm - PANE.h / 2) / 34.2;   // mm down from the top edge of the board → viewBox y

  // The front of a board is its parts, side by side: the block of the hinge, a black package for each digit, a
  // printed cover for each colon, and the cover at the far end. A seam shows between them.
  function buildBody(defs) {
    const g = el('g', { class: 'cf-body' }), row = layout.rows[0];
    const stop = (at, colour, depth) => { const s = el('stop', { offset: at }); s.style.stopColor = colour; if (depth != null) s.setAttribute('stop-opacity', depth); return s; };
    const gradient = (tag, name, attrs, stops) => { const n = el(tag, { class: 'cf-' + name, id: `cf-${name}-${id}`, ...attrs }); for (const s of stops) n.appendChild(stop(...s)); return defs.appendChild(n); };
    lights = {
      face: gradient('linearGradient', 'face', { gradientUnits: 'userSpaceOnUse', x1: 0, x2: 0 }, [[0, FACE_HI], [0.42, FACE], [1, FACE]]),
      head: gradient('radialGradient', 'head', { cx: 0.5, cy: 0.5, r: 0.5 }, [[0, HEAD_HI], [0.5, HEAD_MID], [1, HEAD_LO]]),
      lens: gradient('radialGradient', 'lens', { cx: 0.5, cy: 0.5, r: 0.5 }, [[0, LENS], [0.6, LENS_LO], [1, LENS_LO]]),
      // The polished sheet shows the light of the room above it: most at its upper edge.
      gloss: gradient('linearGradient', 'gloss', { gradientUnits: 'userSpaceOnUse', x1: 0, x2: 0 }, [[0, GLOSS, 0.11], [0.3, GLOSS, 0.035], [0.62, GLOSS, 0]]),
    };
    applyLight();
    const solid = (kind, x, y, w, h, fill, corner) => {
      const n = el('rect', { class: 'cf-' + kind, x: HW_VBX(x), y: HW_VBY(y), width: HW_VBR(w), height: HW_VBR(h), rx: HW_VBR(corner), 'stroke-width': HW_VBR(0.2) });
      n.style.fill = fill; n.style.stroke = SEAM;
      return g.appendChild(n);
    };
    for (const cell of row ? row.cells : []) {
      const mid = DIGITS_X0 + (row.offX + cell.cx) * 34.2;   // mm
      if (cell.kind === 'colon') solid('colon', mid - COLON.w / 2, (PANE.h - COLON.h) / 2, COLON.w, COLON.h, PRINT, 0.4);
      // Behind the smoke the face of a digit is flat: the light of the room is on the sheet.
      else solid('module', mid - MODULE.w / 2, (PANE.h - MODULE.h) / 2, MODULE.w, MODULE.h, state.front === 'acrylic' ? FACE : `url(#cf-face-${id})`, 0.5);
    }
    // The block of the hinge and the printed cover are parts of the bare clock. The acrylic sheet lies where they were.
    if (state.front !== 'acrylic') for (const p of RECTS) if (row && p.row === row.type) solid(p.kind, p.x, p.y, p.w, p.h, p.kind === 'block' ? DELRIN : PRINT, 0);
    return g;
  }
  // The acrylic front of a board, twice: its smoke under the lamps ('sheet'), and what its surface reflects over
  // them, with its cut edge ('sheen'). Both have the outline of the sheet in mitxela's drawing.
  function buildSheet(layer) {
    const row = layout.rows[0], steps = (row && SHEET[row.type]) || [];
    const d = steps.map(([op, ...n]) => (op === 'Z' ? 'Z' : op === 'A' ? `A${HW_VBR(n[0])} ${HW_VBR(n[0])} 0 0 ${n[1]} ${HW_VBX(n[2])} ${HW_VBY(n[3])}` : `${op}${HW_VBX(n[0])} ${HW_VBY(n[1])}`)).join(' ');
    const path = el('path', { class: 'cf-' + layer, d });
    if (layer === 'sheet') { path.style.fill = SMOKE; path.setAttribute('fill-opacity', SMOKE_DEPTH); }
    else {
      path.style.fill = `url(#cf-gloss-${id})`; path.style.stroke = SHEET_EDGE; path.style.pointerEvents = 'none';
      path.setAttribute('stroke-width', HW_VBR(0.2)); path.setAttribute('stroke-opacity', 0.7);
    }
    return path;
  }
  // The light is over the top left of the page. A date board that is turned (the clock is open) keeps it there.
  function applyLight() {
    if (!lights) return;
    const turned = state.inverted, top = HW_VBY(0), bottom = HW_VBY(PANE.h);
    for (const g of [lights.face, lights.gloss]) { g.setAttribute('y1', turned ? bottom : top); g.setAttribute('y2', turned ? top : bottom); }
    for (const g of [lights.head, lights.lens]) { g.setAttribute('fx', turned ? 0.64 : 0.36); g.setAttribute('fy', turned ? 0.68 : 0.32); }
  }

  // What is fixed onto the parts: screws, buttons, the light sensor. They lie over the lamps' layer.
  function buildHardware() {
    const g = el('g', { class: 'cf-hw' });
    const uw = HW_VBR(0.2);   // the edge of a part
    const paint = (node, fill, line) => { node.style.fill = fill; node.style.stroke = line || 'none'; if (line) node.setAttribute('stroke-width', uw); return g.appendChild(node); };
    const rowType = layout.rows[0] && layout.rows[0].type;
    // A black M3 button head: domed, with its hex socket.
    const screw = (x, y) => {
      paint(el('circle', { cx: x, cy: y, r: HW_VBR(HEAD.r) }), `url(#cf-head-${id})`, HEAD_LO);
      const pts = [];
      for (let i = 0; i < 6; i++) pts.push((x + HW_VBR(HEAD.hex) * Math.cos(i * Math.PI / 3)) + ',' + (y + HW_VBR(HEAD.hex) * Math.sin(i * Math.PI / 3)));
      paint(el('polygon', { points: pts.join(' ') }), HOLLOW);
    };
    // The light sensor: its pale face in the 5 mm window of its cover.
    const sensor = (x, y) => { paint(el('circle', { cx: x, cy: y, r: HW_VBR(HOLE.sensor) }), `url(#cf-lens-${id})`, SEAM); };
    // A button: the cap of the switch, down in its 3.5 mm hole.
    const button = (x, y, idx) => {
      paint(el('circle', { cx: x, cy: y, r: HW_VBR(HOLE.button) }), HOLLOW, SEAM);
      const cap = paint(el('circle', { cx: x, cy: y, r: HW_VBR(HOLE.button * 0.72) }), HEAD_MID);
      if (!(state.onButton || state.onButtonDown)) return;
      const hit = paint(el('circle', { cx: x, cy: y, r: HW_VBR(HW_HIT) }), 'transparent');
      hit.style.cursor = 'pointer';
      const down = () => { cap.style.fill = HEAD_HI; }, up = () => { cap.style.fill = HEAD_MID; };
      // Press and release go to the date board as they happen, so holding both opens the menu. With only
      // onButton, a click is a press.
      if (state.onButtonDown) {
        hit.addEventListener('pointerdown', (e) => { e.stopPropagation(); down(); state.onButtonDown(idx); });
        const release = () => { up(); if (state.onButtonUp) state.onButtonUp(idx); };
        hit.addEventListener('pointerup', release); hit.addEventListener('pointerleave', release); hit.addEventListener('pointercancel', release);
      } else {
        hit.addEventListener('click', (e) => { e.stopPropagation(); state.onButton(idx); });
        hit.addEventListener('pointerdown', down);
        hit.addEventListener('pointerup', up); hit.addEventListener('pointerleave', up);
      }
    };
    if (state.hwCalibrate) drawCalibGrid(g, uw);
    const items = (state.hwSpec && state.hwSpec.length) ? state.hwSpec : partList(state.front);
    for (const it of items) {
      if (it.row !== rowType || (it.front && it.front !== state.front)) continue;   // a screw of the acrylic front is not on the bare clock
      const x = HW_VBX(it.x), y = HW_VBY(it.y);
      if (it.kind === 'screw') screw(x, y);
      else if (it.kind === 'sensor') sensor(x, y);
      else if (it.kind === 'button') button(x, y, it.id);
      if (state.hwCalibrate) addHandle(g, x, y, it);
    }
    svg.appendChild(g);
  }

  // A pointer → the board's own frame in mm. A date board that is turned (the clock is open) is turned back.
  function pointerToBoard(clientX, clientY) {
    const rect = svg.getBoundingClientRect();
    let fx = (clientX - rect.left) / rect.width, fy = (clientY - rect.top) / rect.height;
    if (state.inverted) { fx = 1 - fx; fy = 1 - fy; }
    const vx = vbParams.x + fx * vbParams.w, vy = vbParams.y + fy * vbParams.h, mm = (v) => Math.round(v * 10) / 10;
    return { x: mm(vx * 34.2 + DIGITS_X0), y: mm((vy - rowMid()) * 34.2 + PANE.h / 2), vx, vy };
  }
  // For the tool that moves parts: a line every 6 mm along the board and across it, and the line of the hinge screws.
  function drawCalibGrid(g, uw) {
    const gc = 'var(--beta,#f5b53d)', top = HW_VBY(0), bottom = HW_VBY(PANE.h);
    for (let mm = PANE.x0; mm <= PANE.x1; mm += 6) g.appendChild(el('line', { x1: HW_VBX(mm), y1: top, x2: HW_VBX(mm), y2: bottom, stroke: gc, 'stroke-width': uw * 0.35, opacity: 0.14 }));
    for (let mm = 0; mm <= PANE.h; mm += 6) g.appendChild(el('line', { x1: HW_BOARD_L, y1: HW_VBY(mm), x2: HW_BOARD_R, y2: HW_VBY(mm), stroke: gc, 'stroke-width': uw * 0.35, opacity: 0.12 }));
    g.appendChild(el('line', { x1: HW_VBX(12), y1: top, x2: HW_VBX(12), y2: bottom, stroke: gc, 'stroke-width': uw, opacity: 0.55 }));
  }
  // A handle to drag a part by, with its place in mm.
  function addHandle(g, x, y, it) {
    const gc = 'var(--beta,#f5b53d)';
    const refLine = el('line', { x1: x, y1: HW_VBY(0), x2: x, y2: HW_VBY(PANE.h), stroke: gc, 'stroke-width': 0.01, opacity: 0.55, 'stroke-dasharray': '0.055 0.045' });
    const ring = el('circle', { cx: x, cy: y, r: HW_VBR(4.6), fill: 'rgba(245,181,61,.10)', stroke: gc, 'stroke-width': 0.02 });
    ring.style.cursor = 'move';
    const label = el('text', { x, y: y - HW_VBR(6.2), fill: gc, 'font-size': '0.085', 'text-anchor': 'middle', 'font-family': 'monospace', 'paint-order': 'stroke', stroke: '#000', 'stroke-width': 0.01 });
    const setLabel = (mx, my) => { label.textContent = it.id + '  ' + mx.toFixed(1) + ', ' + my.toFixed(1); };
    setLabel(it.x, it.y);
    let dragging = false;
    ring.addEventListener('pointerdown', (e) => { dragging = true; e.stopPropagation(); try { ring.setPointerCapture(e.pointerId); } catch (x2) {} });
    ring.addEventListener('pointermove', (e) => {
      if (!dragging) return;
      const b = pointerToBoard(e.clientX, e.clientY);
      ring.setAttribute('cx', b.vx); ring.setAttribute('cy', b.vy);
      refLine.setAttribute('x1', b.vx); refLine.setAttribute('x2', b.vx);
      label.setAttribute('x', b.vx); label.setAttribute('y', b.vy - HW_VBR(6.2)); setLabel(b.x, b.y);
      if (state.onHwMove) state.onHwMove(it.id, { x: b.x, y: b.y, final: false });
    });
    const end = (e) => { if (!dragging) return; dragging = false; const b = pointerToBoard(e.clientX, e.clientY); if (state.onHwMove) state.onHwMove(it.id, { x: b.x, y: b.y, final: true }); };
    ring.addEventListener('pointerup', end); ring.addEventListener('pointercancel', end);
    g.appendChild(refLine); g.appendChild(ring); g.appendChild(label);
  }

  // One digit cell → 7 crisp polys + 7 glow polys (behind) + a DP dot (crisp + glow).
  function buildDigit(row, cell) {
    const box = glyphBox(row, cell);
    // Nested transform: translate to glyph top-left, then scale so SEG_POLYS stay in glyph units.
    const tf = `translate(${box.left} ${box.top}) scale(${box.sc})`;
    const gGlow = el('g', { transform: tf });
    const gCrisp = el('g', { transform: tf });

    const glowSegs = [], crispSegs = [], gGhost = ghostGroup && ghostGroup.appendChild(el('g', { transform: tf }));
    for (let s = 0; s < 7; s++) {
      const pts = polyPoints(SEG_POLYS[s]);
      if (gGhost) outline(gGhost, 'polygon', { points: pts });
      const gp = el('polygon', { points: pts, fill: tokens.led, opacity: '0' });
      const cp = el('polygon', { points: pts, fill: unlit() });
      gGlow.appendChild(gp);
      gCrisp.appendChild(cp);
      glowSegs.push(gp);
      crispSegs.push(cp);
    }
    glowGroup.appendChild(gGlow);
    crispGroup.appendChild(gCrisp);

    // The decimal point is a lamp of the digit's own package: bottom right of a digit that stands upright. The
    // date board hangs upside down when the clock is folded, and a board is drawn in that frame, so there the lamp
    // is top left. mitxela's photograph of the folded clock shows it. Unlit, it is a ghost like the segments.
    const r = (DP_DIA / 2), hangs = row.type === 'date';
    const dp = { x: hangs ? box.left - DP_OFF_X : box.left + box.gw + DP_OFF_X, y: hangs ? box.top + DP_OFF_Y : box.top + box.gh - DP_OFF_Y };
    const dpGlow = el('circle', { cx: dp.x, cy: dp.y, r, fill: tokens.led, opacity: '0' });
    const dpCrisp = el('circle', { cx: dp.x, cy: dp.y, r, fill: unlit(), opacity: String(DIM_ALPHA) });
    if (ghostGroup) outline(ghostGroup, 'circle', { cx: dp.x, cy: dp.y, r });
    glowGroup.appendChild(dpGlow);
    crispGroup.appendChild(dpCrisp);

    return { kind: 'digit', row, cell, box, dp, glowSegs, crispSegs, dpGlow, dpCrisp };
  }

  // One colon cell → two dots (top + bottom), each with a crisp + glow circle. The dots ride the
  // same 10° italic lean as the digits: shear each dot's x by its height about the cell centre
  // (matches the canvas face's colon shear).
  function buildColon(row, cell) {
    const cxBase = row.offX + cell.cx;
    const r = GEO.colonDotDia / 2;
    const shear = (cy) => cxBase + (GEO.cellH / 2 - cy) * GEO.colonLean;   // colons.scad: 1.85 mm across for 11.3 mm up
    const mk = (cx, cy) => {
      const glow = el('circle', { cx, cy, r, fill: tokens.led, opacity: '0' });
      const crisp = el('circle', { cx, cy, r, fill: unlit(), opacity: '1' });
      if (ghostGroup) outline(ghostGroup, 'circle', { cx, cy, r });
      glowGroup.appendChild(glow);
      crispGroup.appendChild(crisp);
      return { glow, crisp, cx, cy };   // cx/cy retained for segGeometry()
    };
    return {
      kind: 'colon', which: cell.which,
      top: mk(shear(GEO.colonTopY), row.top + GEO.colonTopY),
      bot: mk(shear(GEO.colonBotY), row.top + GEO.colonBotY),
    };
  }

  // ----------------------------------------------------------------------------------------
  // Per-frame update: recompute the lit model (reusing the canvas logic verbatim) and toggle
  // fills / opacities on the pre-built elements — no DOM churn.
  // ----------------------------------------------------------------------------------------
  function render(when) {
    if (!svg) build();
    const ms = typeof when === 'number' ? when : (when || timeSource()).getTime();
    const f = getFields(ms, state.utc);

    let model;
    if (state.deviceFrame) {
      model = state.deviceFrame; // {dateRow, time}
    } else {
      const fmt = (MODES[state.mode] || MODES.iso8601)(f, state.modeCtx);
      model = { dateRow: fmt.dateRow || '', time: fmt.time };
    }

    // Standard time values (used unless the mode overrides the time row).
    const std = {
      big: [Math.floor(f.h / 10), f.h % 10, Math.floor(f.m / 10), f.m % 10, Math.floor(f.s / 10), f.s % 10],
      small: [Math.floor(f.ms / 100), Math.floor(f.ms / 10) % 10, f.ms % 10],
      dp: state.precision > 0,
      colonsOn: true,
    };
    // precision blanking: P3 all, P2 -ms, P1 -ms-cs, P0 all blank + DP off
    const keep = state.precision; // 0..3
    for (let i = 0; i < 3; i++) if (i >= keep) std.small[i] = 'DASH';

    const timeModel = !model.time ? { mode: 'cells', ...std } : model.time;

    // Colon phase: firmware DMA index (10 ms/step, 200-entry table = 2 s cycle). When the source
    // provides the firmware's REAL phase (emulator/device deviceFrame), lock to it so the colon
    // animates with the PPS-disciplined second, not free-running host ms.
    const step = (timeModel && timeModel.colonStep != null) ? (timeModel.colonStep % 200) : (Math.floor(ms / 10) % 200);

    // keep the inset in sync if tokens changed via CSS
    if (refs.bg) refs.bg.setAttribute('fill', tokens.inset);

    // SHOWCASE override: an explicit per-element intensity field (set via setSegField) paints
    // instead of the model. The model above was still computed — callers can keep pushing device
    // frames while the field drives the pixels, so dropping the field lands on live time instantly.
    if (state.segField) { renderField(state.segField); return; }

    for (let ri = 0; ri < layout.rows.length; ri++) {
      const row = layout.rows[ri];
      if (row.type === 'date') renderDateRow(ri, row, model.dateRow);
      else renderTimeRow(ri, row, timeModel, step);
    }
  }

  // ----------------------------------------------------------------------------------------
  // Per-element intensity field (the SHOWCASE surface). A field is an array aligned with this
  // face's cells: digits {segs:[7 x 0..1], dp:0..1}, colons {a:0..1, b:0..1}. Values are linear
  // light; the ghost floor rule matches setColon (an element never dims below the unlit ghost).
  // ----------------------------------------------------------------------------------------
  // Field painting is CONTINUOUS: unlike setColon's on/off rule (where anything at or below the
  // ghost must rest ON the ghost), a 16-level dither surface needs its bottom half. v <= 0.02 is
  // "off" (the unlit ghost); anything above paints lit red from a faint floor upward, so a 2/16
  // x-ray level is visibly a faint red digit, not indistinguishable from unlit.
  const FIELD_FLOOR = 0.10;
  function paintSegLevel(desc, s, v) {
    const litOp = v > 0.02 ? Math.max(FIELD_FLOOR, state.brightness * v) : 0;
    const key = litOp > 0 ? Math.round(litOp * 200) : -1;
    const cp = desc.crispSegs[s], gp = desc.glowSegs[s];
    if (cp._fk === key) return;
    cp._fk = key;
    if (key >= 0) {
      cp.setAttribute('fill', tokens.led); cp.setAttribute('opacity', String(litOp));
      if (GLOW) { gp.setAttribute('fill', tokens.led); gp.setAttribute('opacity', String(litOp)); }
    } else {
      cp.setAttribute('fill', unlit()); cp.setAttribute('opacity', String(DIM_ALPHA));
      if (GLOW) gp.setAttribute('opacity', '0');
    }
  }
  function paintDotLevel(dot, v) {
    const litOp = v > 0.02 ? Math.max(FIELD_FLOOR, state.brightness * v) : 0;
    const key = litOp > 0 ? Math.round(litOp * 200) : -1;
    if (dot._fk === key) return;
    dot._fk = key;
    if (key >= 0) {
      dot.crisp.setAttribute('fill', tokens.led); dot.crisp.setAttribute('opacity', String(litOp));
      if (GLOW) dot.glow.setAttribute('opacity', String(litOp));
    } else {
      dot.crisp.setAttribute('fill', unlit()); dot.crisp.setAttribute('opacity', String(DIM_ALPHA));
      if (GLOW) dot.glow.setAttribute('opacity', '0');
    }
  }
  function renderField(field) {
    const rowCells = cellEls[0];
    if (!rowCells) return;
    for (let i = 0; i < rowCells.length; i++) {
      const desc = rowCells[i], fv = field[i];
      if (!desc || !fv) continue;
      if (desc.kind === 'colon') { paintDotLevel(desc.top, fv.a || 0); paintDotLevel(desc.bot, fv.b || 0); continue; }
      desc._sig = null;   // field writes bypass paintGlyph's diff — invalidate so normal render repaints
      for (let s = 0; s < 7; s++) paintSegLevel(desc, s, (fv.segs && fv.segs[s]) || 0);
      const dpv = fv.dp || 0;
      // reuse paintDP's positioning, but with continuous intensity
      paintDP(desc, dpv > 0.02, Math.max(dpv, 0));
    }
  }

  // The intensity field the NORMAL renderer would paint for a given device frame — the live
  // "glyph mask" (0/1 per segment × fades × the real colon table value). Pure; no DOM.
  function computeField(model, when) {
    const ms = typeof when === 'number' ? when : Date.now();
    const tm = model.time || { mode: 'off' };
    const step = (tm.colonStep != null) ? (tm.colonStep % 200) : (Math.floor(ms / 10) % 200);
    const out = [];
    const row = layout.rows[0];
    if (!row) return out;
    if (row.type === 'date') {
      const { byte, dp } = dateCells(model.dateRow || '');
      for (let i = 0; i < 10; i++) {
        const segs = new Array(7).fill(0);
        for (let s = 0; s < 7; s++) if (byte[i] >= 0 && segOn(byte[i], s)) segs[s] = 1;
        out[i] = { segs, dp: dp[i] ? 1 : 0 };
      }
      return out;
    }
    for (let k = 0; k < row.cells.length; k++) {
      const cell = row.cells[k];
      if (cell.kind === 'colon') {
        const b = (tm.mode !== 'off' && tm.colonsOn !== false) ? colonTbl[cell.which][step] : 0;
        out[k] = { a: b, b };
        continue;
      }
      if (tm.mode === 'off') { out[k] = { segs: new Array(7).fill(0), dp: 0 }; continue; }
      const val = cell.role === 'small' ? tm.small[cell.src] : tm.big[cell.src];
      let byte;
      if (val === 'BLANK') byte = -1;
      else if (val === 'DASH') byte = DASH;
      else byte = LUT_TIME[val] ?? -1;
      const fade = (cell.role === 'small' && tm.smallFade) ? (tm.smallFade[cell.src] ?? 1) : 1;
      const segs = new Array(7).fill(0);
      for (let s = 0; s < 7; s++) if (byte >= 0 && segOn(byte, s)) segs[s] = fade;
      const dpOn = !!(cell.dp && tm.dp);
      out[k] = { segs, dp: dpOn ? (tm.dpFade != null ? tm.dpFade : 1) : 0 };
    }
    return out;
  }

  // Element geometry for choreography: per cell, the centroid of each segment / dot / DP in
  // viewBox units, plus the viewBox itself and the inversion flag (the date board is rotated
  // 180° by its container — callers flip to get visual coordinates).
  function computeGeometry() {
    const els = [];
    const rowCells = cellEls[0] || [];
    for (let i = 0; i < rowCells.length; i++) {
      const desc = rowCells[i];
      if (desc.kind === 'colon') {
        els.push({ cell: i, kind: 'colon', which: desc.which,
          a: { x: desc.top.cx, y: desc.top.cy }, b: { x: desc.bot.cx, y: desc.bot.cy } });
        continue;
      }
      const box = desc.box;
      const segs = SEG_POLYS.map((poly) => {
        let sx = 0, sy = 0;
        for (const p of poly) { sx += p[0]; sy += p[1]; }
        return { x: box.left + (sx / poly.length) * box.sc, y: box.top + (sy / poly.length) * box.sc };
      });
      els.push({ cell: i, kind: 'digit', role: desc.cell.role || 'date', src: desc.cell.src, segs, dp: { ...desc.dp } });
    }
    return { els, vb: { ...vbParams }, inverted: !!state.inverted };
  }

  // Light a single digit cell's 7 segments + optional DP from a byte (byte<0 = fully blank).
  // fade (0..1): holdover-significance multiplier — dims this digit toward black as it loses
  // significance. dpFade: the same for the decimal point. Both default to 1 (fully lit).
  function paintGlyph(desc, byte, dpOn, fade, dpFade) {
    if (fade == null) fade = 1;
    if (dpFade == null) dpFade = 1;
    const b = state.brightness * fade;   // lit-segment opacity
    const gh = DIM_ALPHA * fade;         // off-segment ghost fades with the digit (→ true black at 0)
    // Diff: most cells are unchanged most frames (only the ms digits move). Skip the DOM writes
    // when byte/dp/brightness/fade/colours all match — this is what keeps SVG cheap.
    const sig = byte + '|' + (dpOn ? 1 : 0) + '|' + state.brightness + '|' + fade + '|' + dpFade + '|' + (state.inverted ? 1 : 0) + '|' + tokens.led + '|' + unlit();
    if (desc._sig === sig) return;
    desc._sig = sig;
    for (let s = 0; s < 7; s++) {
      const lit = byte >= 0 && segOn(byte, s);
      if (lit) {
        desc.crispSegs[s].setAttribute('fill', tokens.led);
        desc.crispSegs[s].setAttribute('opacity', String(b));
        if (GLOW) { desc.glowSegs[s].setAttribute('fill', tokens.led); desc.glowSegs[s].setAttribute('opacity', String(b)); }
      } else {
        desc.crispSegs[s].setAttribute('fill', unlit());
        desc.crispSegs[s].setAttribute('opacity', String(gh));
        if (GLOW) desc.glowSegs[s].setAttribute('opacity', '0');
      }
    }
    paintDP(desc, dpOn, dpFade, gh);
  }

  // Light the decimal point of a digit, or leave its ghost (ghost: how bright an unlit lamp of this digit is).
  function paintDP(desc, on, fade, ghost) {
    if (fade == null) fade = 1;
    if (on) {
      desc.dpCrisp.setAttribute('fill', tokens.led);
      desc.dpCrisp.setAttribute('opacity', String(state.brightness * fade));
      if (GLOW) { desc.dpGlow.setAttribute('fill', tokens.led); desc.dpGlow.setAttribute('opacity', String(state.brightness * fade)); }
    } else {
      desc.dpCrisp.setAttribute('fill', unlit());
      desc.dpCrisp.setAttribute('opacity', String(ghost == null ? DIM_ALPHA : ghost));
      if (GLOW) desc.dpGlow.setAttribute('opacity', '0');
    }
  }

  // What the date board shows of a string, by place on the board. A '.' takes no place: it lights a decimal point.
  // The board is drawn in the frame of the folded clock, where it hangs upside down. state.inverted says that it
  // is turned (the clock is open), which stands its digits upright. As on the clock (mk4-date main.c): upright, a
  // point is the lamp of the digit before it. Upside down it is the lamp of the digit after it, which is the same
  // gap at the top of the row, and after the tenth digit there is no lamp.
  function dateCells(str) {
    const byte = new Array(10).fill(0), dp = new Array(10).fill(false), upright = state.inverted;
    let n = 0;
    for (const ch of str) {
      if (ch === '.') { const digit = upright ? n - 1 : n; if (n > 0 && digit < 10) dp[upright ? 9 - digit : digit] = true; continue; }
      if (n >= 10) break;
      byte[upright ? 9 - n : n] = dateGlyph(ch, upright); n++;
    }
    return { byte, dp };
  }

  function renderDateRow(ri, row, str) {
    const { byte, dp } = dateCells(str), rowCells = cellEls[ri];
    for (let i = 0; i < 10; i++) paintGlyph(rowCells[i], byte[i], dp[i]);
  }

  function renderTimeRow(ri, row, tm, step) {
    const rowCells = cellEls[ri];
    if (tm.mode === 'off') {
      // standby: blank panel — everything dim/hidden.
      for (const desc of rowCells) {
        if (desc.kind === 'colon') { setColon(desc, 0); continue; }
        paintGlyph(desc, -1, false);
      }
      return;
    }
    const litColon = tm.colonsOn !== false;
    for (let k = 0; k < row.cells.length; k++) {
      const cell = row.cells[k];
      const desc = rowCells[k];
      if (cell.kind === 'colon') {
        const b = litColon ? colonTbl[desc.which][step] : 0;
        setColon(desc, b);
        continue;
      }
      const val = cell.role === 'small' ? tm.small[cell.src] : tm.big[cell.src];
      let byte;
      if (val === 'BLANK') byte = -1;
      else if (val === 'DASH') byte = DASH;
      else byte = LUT_TIME[val] ?? -1;
      const dpOn = !!(cell.dp && tm.dp);
      // Holdover-significance fade (emulator/device frames only): the sub-second digits dim toward
      // black per digit_bright[], the DP by dpFade. Absent (standby / no fade) → 1, i.e. no change.
      const fade = (cell.role === 'small' && tm.smallFade) ? (tm.smallFade[cell.src] ?? 1) : 1;
      const dpFade = tm.dpFade != null ? tm.dpFade : 1;
      paintGlyph(desc, byte, dpOn, fade, dpFade);
    }
  }

  // Set a colon's two dots to animation intensity b (0..1). The dot tracks brightness exactly like
  // a lit digit segment (paintGlyph uses state.brightness*fade as its opacity), so the colon
  // animates at EVERY brightness and through the boot-reveal ramp — the old fixed 0.5 floor gated
  // 'lit' on brightness*b, which clamped the whole animation to a grey ghost below ~59% brightness
  // (and froze it entirely during boot). The 'lit vs ghost' decision is now driven by b itself (the
  // animation phase), not by brightness, so only the animation's dark point (b≈0) rests on the same
  // ghost as an unlit segment.
  function setColon(desc, b) {
    const litOp = state.brightness * b;
    const lit = b > 0.02;
    const key = lit ? Math.round(litOp * 200) : -1; // diff bucket (-1 == resting on the ghost)
    for (const dot of [desc.top, desc.bot]) {
      if (dot._k === key) continue; // intensity unchanged — skip DOM write
      dot._k = key;
      if (lit) {
        dot.crisp.setAttribute('fill', tokens.led);
        dot.crisp.setAttribute('opacity', String(litOp));
        if (GLOW) dot.glow.setAttribute('opacity', String(litOp));
      } else {
        dot.crisp.setAttribute('fill', unlit());
        dot.crisp.setAttribute('opacity', String(DIM_ALPHA)); // same ghost as an unlit segment
        if (GLOW) dot.glow.setAttribute('opacity', '0');
      }
    }
  }

  // --- loop / lifecycle ----------------------------------------------------------------
  function loop() {
    render(timeSource());
    raf = requestAnimationFrame(loop);
  }

  build();
  render();

  return {
    setMode(name, modeCtx) { state.mode = name; if (modeCtx) state.modeCtx = modeCtx; state.deviceFrame = null; render(); },
    setModeCtx(modeCtx) { state.modeCtx = { ...state.modeCtx, ...modeCtx }; render(); },
    setColonMode(name) { if (COLON_MODES.includes(name)) { state.colonMode = name; colonTbl = buildColonTables(name); } render(); },
    setBrightness(b) { state.brightness = Math.max(0, Math.min(1, b)); render(); },
    setPrecision(p) { state.precision = Math.max(0, Math.min(3, p | 0)); render(); },
    setInverted(flag) { state.inverted = !!flag; applyLight(); render(); },
    /// 'acrylic': the clock with mitxela's smoked front. 'bare': without it.
    setFront(name) { const front = name === 'acrylic' ? 'acrylic' : 'bare'; if (front === state.front) return; state.front = front; build(); render(); },
    setUTC(flag) { state.utc = !!flag; render(); },
    setRows(rows) { state.rows = rows; layout = buildLayout(rows); build(); render(); },
    setTokens(t) { tokens = resolveTokens(t); render(); },
    refreshTokens() { tokens = resolveTokens(); render(); },
    applyDeviceFrame(frame) { state.deviceFrame = frame; render(); },
    clearDeviceFrame() { state.deviceFrame = null; render(); },
    // SHOWCASE surface: explicit per-element intensity field (null → back to the live model),
    // the live glyph-mask the model WOULD paint, and element geometry for choreography.
    setSegField(field) { state.segField = field; render(); },
    computeField,
    segGeometry() { if (!svg) build(); return computeGeometry(); },
    setHwSpec(list) { state.hwSpec = list; if (state.hardware) { build(); render(); } },
    setHwCalibrate(on) { state.hwCalibrate = !!on; if (state.hardware) { build(); render(); } },
    setClockOffset(ms) { clockOffsetMs = Number.isFinite(ms) ? ms : 0; },
    // Graceful standby: fade the lit digits to dark over ~0.8s (like the firmware's DAC
    // ramp) instead of a hard blank. The board bg stays; the digits keep updating under
    // the fade, so waking shows the current time. CSS opacity transition = GPU-cheap.
    setStandby(on) { crispGroup.style.transition = 'opacity .8s ease'; crispGroup.style.opacity = on ? '0' : '1'; },
    render,
    start(src) { if (raf || destroyed) return; if (src) timeSource = src; loop(); },
    stop() { cancelAnimationFrame(raf); raf = 0; },
    // SVG auto-scales via the viewBox, so a resize is just a re-render — EXCEPT the LED bloom.
    // The drop-shadow radius on this <g> is in the SVG's user units, so it magnifies with the
    // viewBox→viewport scale; a value that flatters the big docked face would smear the tiny
    // menu-bar clock's dense fraction digits. Scale it DOWN with rendered height so the halo
    // stays a tight, even glow at every size. Applied to the lit-only glow layer (see above).
    resize(w, h) {
      if (h && glowGroup) {
        const blur = Math.max(0.18, h / 900).toFixed(3);
        glowFilter = `drop-shadow(0 0 ${blur}px var(--face-glow, rgba(255,59,46,0.55)))`;
        glowGroup.style.filter = glowFilter;
      }
      render();
    },
    destroy() { cancelAnimationFrame(raf); raf = 0; destroyed = true; if (svg && svg.parentNode) svg.parentNode.removeChild(svg); },
    get state() { return { ...state }; },
    // Sanity check: layout built, elements created, colon tables sized.
    selfTest() {
      const digitCount = cellEls.flat().filter((d) => d.kind === 'digit').length;
      return {
        ok: layout.W > 0 && layout.H > 0 && digitCount > 0 && colonTbl.L.length === 200,
        W: layout.W, H: layout.H, digitCount,
        colonCount: cellEls.flat().filter((d) => d.kind === 'colon').length,
      };
    },
    COLON_MODES, MODES: Object.keys(MODES),
  };
}
