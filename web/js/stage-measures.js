// stage-measures.js: where the clock stands, in px. On the stage at rest, on the stage for the fold, and in the bay of FACE.
// `board` is one board of the clock in mm, { W, H }. `k` is px for each mm. A box is { x, y, w, h }.
// A pose is 'stacked' (one board over the other) or 'flat' (side by side).
// `safe` is how far the notch and the home indicator of a phone come into the window from each side, { top, right, bottom, left }.

export const PHI = (1 + Math.sqrt(5)) / 2;

const sizeOf = (board, pose, k) => (pose === 'stacked' ? { w: board.W * k, h: 2 * board.H * k } : { w: 2 * board.W * k, h: board.H * k });
/// A page with nothing in its way.
export const NO_INSETS = { top: 0, right: 0, bottom: 0, left: 0 };
/// `x`, or the nearest place at which `left` px of it on one side and `right` px on the other are clear of the insets.
const clearOf = (x, w, safe, left, right) => Math.min(Math.max(x, safe.left + left), w - safe.right - right);
/// The clock's lower edge is this far below the line where the wall meets the floor.
const intoFloor = (row) => Math.round(row / PHI ** 3);
/// The clock's red light on the floor, and its shade, for a clock in the middle of `width` with its lower edge on `base`.
function under(width, clock, row, base) {
    const w = 1.272 * clock.w, h = 1.618 * row, sw = 1.09 * clock.w, sh = 0.382 * row;
    return { spill: { x: (width - w) / 2, y: base - 0.382 * h, w, h }, shade: { x: (width - sw) / 2, y: base - sh / 2, w: sw, h: sh } };
}

/// The clock at rest on a stage of `w` by `h`: as wide as the stage less a golden part at each side, and no higher than its
/// share. An inset that is wider than the golden part takes its place. The clock is in the middle, or as near to it as the
/// insets let it be.
export function stageRest(w, h, board, pose, safe = NO_INSETS) {
    const stacked = pose === 'stacked', side = w / PHI ** (stacked ? 5 : 7), one = sizeOf(board, pose, 1), horizon = Math.round(h / PHI);
    const k = Math.min((w - (Math.max(side, safe.left) + Math.max(side, safe.right))) / one.w, h * (stacked ? 2 : 1) / PHI ** 3 / one.h,
        (horizon - safe.top - 0.5) / (one.h - board.H / PHI ** 3)), row = board.H * k;      // its top. Half a pixel is for intoFloor()
    const base = horizon + intoFloor(row), size = sizeOf(board, pose, k), middle = (w - size.w) / 2;
    const clock = { x: clearOf(middle, w, safe, 0, size.w), y: base - size.h, ...size };
    return { k, row, side, horizon, base, clock, ...under(w + 2 * (clock.x - middle), clock, row, base) };
}

/// The clock while it folds on the stage. Its size is the largest that keeps both boards in the window in every frame.
/// The hinge is the upper left corner of the time board, in the middle of the window or as near to it as the insets let it be.
export function stageFold(w, h, board, safe = NO_INSETS) {
    const { W, H } = board, m = w / PHI ** 7, horizon = Math.round(h / PHI), reach = Math.hypot(W, H);      // how far a board comes from the hinge while it turns
    const k = Math.min((w - (Math.max(m, safe.left) + Math.max(m, safe.right))) / 2 / W, (w - safe.left - safe.right) / 2 / reach,
        (horizon - Math.max(m, safe.top + 0.5)) / (reach + H * (1 - 1 / PHI ** 3)),
        stageRest(w, h, board, 'flat', safe).k, stageRest(w, h, board, 'stacked', safe).k);
    const base = horizon + intoFloor(H * k), hinge = { x: clearOf(Math.round(w / 2), w, safe, reach * k, reach * k), y: base - H * k };
    return { k, base, hinge, flat: { x: hinge.x - W * k, y: hinge.y, ...sizeOf(board, 'flat', k) },
        stacked: { x: hinge.x, y: hinge.y - H * k, ...sizeOf(board, 'stacked', k) } };
}

const baySpace = (narrow) => (narrow ? { side: 13, top: 34, floor: 55 } : { side: 34, top: 55, floor: 89 });
/// The width that the bay has for its clock.
export const bayFree = (width, narrow) => width - 2 * baySpace(narrow).side;
/// The clock at rest in a bay of `width`, at the size `k` that FACE gives it. The bay is `height` high.
export function bayRest(width, board, pose, k, narrow) {
    const { side, top, floor } = baySpace(narrow), row = board.H * k, size = sizeOf(board, pose, k);
    const clock = { x: (width - size.w) / 2, y: top, ...size }, base = top + size.h;
    return { side, top, floor, row, horizon: base - intoFloor(row), base, height: base + floor, clock, ...under(width, clock, row, base) };
}

/// The CSS transform that shows the box `from` in the place and size of the box `to`. `origin` is the transform-origin.
export function mapBox(origin, from, to) {
    const s = to.w / from.w, move = (axis) => to[axis] - origin[axis] - s * (from[axis] - origin[axis]);
    return `translate(${move('x')}px,${move('y')}px) scale(${s})`;
}

/// How far the bar of the stage is from the lower edge of the window at this level: as the kit has it, or over the lower inset.
export const barEdge = (level, inset = 0) => Math.max(level < 2 ? 34 : 13, inset);
/// How much the bar of the stage gives up to stay clear of the clock, from 0 (nothing) to 3. `room` is the px under the
/// clock, and `heights` has the height of the bar at each level. `inset` is the lower one of the window.
export function barLevel(room, heights, inset = 0) {
    const level = heights.findIndex((height, n) => barEdge(n, inset) + height + 13 <= room);
    return level < 0 ? 3 : level;
}
