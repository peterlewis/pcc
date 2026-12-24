// clock-parts.js: the Precision Clock Mk IV in millimetres.
//
// The numbers are from mitxela's own drawings in the firmware repository:
//   cad/acrylic-case/3mm-acrylic.svg   the outline of a board, the link of the hinge, and every hole
//   cad/hinge.svg                      the Delrin pieces of the hinge
//   cad/colons.scad                    the covers: switches, light sensor, colons
// test/clock-parts.test.mjs reads those files and fails if a number here differs from them.
// What the drawings do not hold has its own part at the end, with where each number comes from.
//
// Frame: one board as it stands in the stacked pose, the date board above the time board.
//   x  along the board from the hinge end, in the numbers of the drawing: the edge of the board is at x = 6.
//   y  down from the top edge of that board.
// In the flat pose the date board is turned half a turn about the hinge. Its parts turn with it.

export const PANE = { x0: 6, x1: 271.365, h: 34.56 };     // one board: 265.365 by 34.56
export const LINK = { w: 12, l: 24, pins: 12 };           // the link: a stadium with 6 mm ends about its two pins
export const PIVOT = { x: 12, fromSeam: 6 };              // a pin: 6 mm from the hinge end, 6 mm from the seam
export const BLOCK = { w: 12, l: 22.56 };                 // the black 6 mm Delrin piece on each hinge column
export const COVER = { w: 12 };                           // the clip-on cover at the far end, and a colon cover
export const HOLE = { screw: 1.5, button: 1.75, sensor: 2.5, boss: 3.5, colon: 1.575 };   // radii
export const COLON = { w: 12, h: 34.2, dv: 11.3, dh: 1.85 };   // a colon's cover, and its two lamps: 11.3 apart, the upper one 1.85 to the right

const FAR = PANE.x1 - COVER.w / 2;                        // 265.365: the middle of the cover at the far end
/// Round and pressable parts. Two more screws hold the link: those are its two pins (PIVOT).
export const PARTS = [
    { id: 'd-scr-1', row: 'date', kind: 'screw', x: PIVOT.x, y: 6 },
    { id: 'd-scr-2', row: 'date', kind: 'screw', x: PIVOT.x, y: 17.28 },
    { id: 'd-btn-1', row: 'date', kind: 'button', x: FAR, y: 12.78 },
    { id: 'd-btn-2', row: 'date', kind: 'button', x: FAR, y: 21.78 },
    { id: 't-scr-1', row: 'time', kind: 'screw', x: PIVOT.x, y: 17.28 },
    { id: 't-scr-2', row: 'time', kind: 'screw', x: PIVOT.x, y: 28.56 },
    { id: 't-sensor', row: 'time', kind: 'sensor', x: FAR, y: 17.28 },
];
/// Flat pieces: the block on each hinge column, away from the seam, and the cover at each far end.
export const RECTS = [
    { row: 'date', kind: 'block', x: PANE.x0, y: 0, w: BLOCK.w, h: BLOCK.l },
    { row: 'time', kind: 'block', x: PANE.x0, y: PANE.h - BLOCK.l, w: BLOCK.w, h: BLOCK.l },
    { row: 'date', kind: 'cover', x: PANE.x1 - COVER.w, y: 0, w: COVER.w, h: PANE.h },
    { row: 'time', kind: 'cover', x: PANE.x1 - COVER.w, y: 0, w: COVER.w, h: PANE.h },
];

// ---- not in the drawings ------------------------------------------------------------------------------------------
// The digits. The board is its 12 mm hinge column and ten and a half steps of 0.95 inch: 12 + 10.5 × 24.13 = 265.365.
// So a digit takes 24.13 mm, and a colon or the cover at the far end takes half of that. mitxela's photographs agree.
export const PITCH = 24.13;
export const DIGITS_X0 = PANE.x0 + BLOCK.w;               // 18: the first digit starts at the hinge column
// The package of a digit, from the data sheet of the part (KYX-1106, a 1 inch digit).
export const MODULE = { w: 24.0, h: 34.0 };
// The screws. The drawings have only their 3 mm holes. mitxela's photographs show black button heads with a hex
// socket, about 5.5 mm across: that is an M3 button head (ISO 7380: head 5.7 mm, socket 2 mm across the flats).
// r is the radius of the head. hex is the radius about the corners of the socket.
export const HEAD = { r: 2.85, hex: 1 / Math.cos(Math.PI / 6) };

/// A copy of the parts for the app, which lets a person move them.
export const partList = () => PARTS.map((p) => ({ ...p }));
