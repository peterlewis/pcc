# PCC elevation: design

28 December 2026. Agreed with Peter from a study page (`web/study/elevation.html`, untracked, not part of the
app). Peter's decisions of 2026-12-28: the direction, a header of 55 px, SKY as the default backdrop.

## Why

Peter asked for three things: a kit that is golden and looks incredible, a clock with more presence whose
move to the header and whose place there are good, and a way to have a massive clock on the screen with a
backdrop that is neither black nor busy.

What is wrong today (`refine-2026-12` at af1b6b3, measured at 1728 × 1000):

- **The docked clock has no seat.** It is 46 px high in a 55 px header (`sizeHdrBar`), with 4 px of air above
  and below, and nothing around it that says where it belongs.
- **The clock jumps.** `traverseClock` does nothing when the docked clock is folded (`hdrPose !== 'open'`).
  On the way into FACE the clock that flies is the FACE clock itself, inside `.main`, which cuts what it holds
  (`overflow:auto`), and that flight starts at the header, outside `.main`.
- **The entry clock is small.** About 30 % of the width, on a plain dark field. `layoutEntry` keeps it small so
  that the fold has room.
- **The kit is flat.** A control, a readout and a frame all have the same hairline. Rack numerals are 23 px.

## The idea

**The clock lights the room.** One object is bright: the clock. Everything else is made to hold it. It stands
on a floor, it rests in a pocket, and the kit is plates and pockets under one lamp. Colour comes from the
clock, from the kit's few lamps, and from the wall behind the clock when it fills the screen.

## Goals, in order

1. **The stage.** The clock can fill the screen on a backdrop that has colour and is calm.
2. **Seats and moves.** The clock has a pocket in the header and a floor in FACE. It moves between its seats as
   one object, in every pose, never cut and never jumping.
3. **The kit.** Depth with one meaning, larger readouts, golden compositions. Same fonts, one red, hairlines,
   square corners. It passes its own tests.

## Not goals

- No new room, readout or clock setting.
- No change to the drawing of the clock (`clock-parts.js`, `clockface-svg.js`).
- No change to the mechanics of the three folds: the rig, the order and the times of `beginFold`,
  `foldHdrClock` and `foldFacePose` stay. Only their sizes and their first or last beat change (see Moves).
- No SHOWCASE. No 3D turn.
- No picture, pattern, star or moving thing on a backdrop.
- No layout made for phones only. The same rules hold at phone widths.
- No firmware change.

## What would make this a failure

- A frame in which part of the clock is outside the window, or under another part of the page.
- The clock changes its seat or its pose with no flight and no fold, where motion is allowed.
- The digits are harder to read on a backdrop than on black.
- Something on the stage moves that is not the clock. (SKY changes once a minute. That is allowed.)
- A part of the header moves when the clock comes or goes, in a window of 610 px or wider.
- A room loses a control or a reading.
- The stage shows the clock's position in digits.
- A kit test is weakened to let the look through.

## Constraints

- Branch `refine-2026-12`. Local commits, one for each change with its test. Ask before any push, deploy or
  release.
- `test/kit.test.mjs` and `kit-check.mjs` hold: golden measures in the tokens; no hex, `rgba()` or px (but 1
  and 2, and golden widths in queries) in `pcc-components.css`; no `style=` in `index.html`; every class in
  the kit is used by `index.html` and shown in `kit.html`; every text has 4.5:1 on every surface.
- `test/page.test.mjs` holds: nothing left over in the page or the controller; the README names every module.
- UI text: Simplified Technical English. Labels and values. No explanation where a label will do.
- Standby, Simulation and Connected stay apart. The stage shows the same source as FACE and says so.
- Default place: Greenwich (51.4779, -0.0015). The clock's position goes into no log, commit, test or page.
- The clock is always whole. Folds are in the plane, about the two pins of the link.
- Reduced motion and a hidden page get the final state at once (`canAnimate`).
- Nothing comes from the study without its test. The study stays untracked and is not deployed.

## Approaches

**The look.** Three were considered.

- *The clock lights the room* (chosen, Peter, 2026-12-28). Depth by light and shade only. Calm, and it gives the
  clock a seat.
- *Flat, with larger type and more space.* Small change. It gives the clock no seat and the kit no depth.
- *Materials: brushed metal, glass, blur.* Rich, but busy, and it competes with the drawn clock, which is the
  only real object on the page.

**Header height.** 55 px with a 34 px clock (chosen, Peter). The other was 89 px with a 54 px clock. It costs
34 px of every room.

**The entry and the full-screen clock.** One place, the stage (proposed with the direction, accepted). The
other way keeps the entry and adds a second full-screen view: two screens that look the same, with two sets
of rules.

**Backdrops.** SKY is the default (Peter). Five paints and one colour of the person's own are beside it. BLACK
stays as one of the paints. Photographs and animated gradients were dropped: busy, and a picture is not ours.

**How the clock travels.** Three ways:

- *One clock on a layer above the whole page, for every flight* (chosen). Nothing can cut it, and it can carry
  a fold.
- *Today's way: the destination's own clock is played from the source's box.* It is cut by `.main`, and it
  cannot fold on the way.
- *One new mechanism for flights and for all folds.* Cleanest. It rewrites three folds that were corrected five
  times on the real clock's geometry. Not now.

**Where the fold happens when the two seats differ in pose.**

- Stage and FACE: on the stage, on the clean backdrop, in the order of today's entry (chosen). The other way,
  a fold in FACE after landing, plays over the room's controls.
- FACE and header: under the pocket, with the header's own fold (chosen). It is small and short, and a room
  change happens often. The other way, a fold at FACE's size over the new room, is in the way.

**The mirror image on the floor.** `-webkit-box-reflect` (chosen): no second drawing, and it follows the clock.
Firefox does not have it and shows the floor with shade and light only. A second, mirrored drawing would work
everywhere and doubles the drawing in each frame.

## 1. The stage

The place where the page opens, and where `Clock only` in FACE leads. It replaces the entry screen.

**Parts.** A wall above, a floor below, a fine fixed grain over both (so that wide gradients do not band). The
clock stands on the floor. Under it: a contact shade, the clock's red light on the floor, and its mirror
image.

**Measures.** `w × h` is the stage, `W × H` one board in mm (`PANE`), `k` px per mm, `row = H·k`, φ = 1.618.

| | stacked (default) | flat |
|---|---|---|
| free at each side | `w / φ⁵` (9.0 %) | `w / φ⁷` (3.4 %) |
| clock no higher than | `0.472·h` (2/φ³) | `0.236·h` (1/φ³) |
| `k` | `min((w − 2·side)/W, 0.472·h/(2H))` | `min((w − 2·side)/(2W), 0.236·h/H)` |

- The wall meets the floor at `h / φ` from the top (61.8 %).
- The clock's lower edge is `row / φ³` below that line, and the clock is centred.
- Red light: an ellipse `1.272 ×` the clock's width and `1.618 × row` high, 38.2 % of it above the lower edge.
- Mirror image: fades to nothing within 47.2 % of the clock's height.

**Backdrops.** Each gives: wall at the top, wall at the floor line, floor near, floor far, a soft lamp on the
wall, the strength of the mirror, the strength of the red light, the shade, and a tone (dark or light).
Colours are mixed in OKLab. "× f" multiplies all three OKLab values.

- **SKY** (default). The sun's height `el` from `sunPos` (`astro-fw.js`), for the place and the time that the
  page's other skies use (`placeShown()`, `viewNowMs()`: in REVIEW the recorded fix and the playhead), read
  once a minute. Where the page has no place (a clock with no fix so far), SKY is the INK paint and its line
  reads `SKY: NO FIX`. Two colours from this table, mixed in a straight line between rows and held at the ends,
  then set to 61.8 % of their chroma:

  | `el` | −18 | −12 | −6 | −3 | 0 | 4 | 10 | 25 | 60 |
  |---|---|---|---|---|---|---|---|---|---|
  | top | `#0a1230` | `#0b1434` | `#0f1731` | `#172142` | `#243560` | `#3b5585` | `#4d70a1` | `#5681b0` | `#4f7eb4` |
  | floor line | `#17224a` | `#1d2a52` | `#3b304f` | `#74485a` | `#bf7b5f` | `#c9a78f` | `#b9c6d0` | `#b0c5d6` | `#abc4da` |

  Floor near: floor-line colour × 0.6. Floor far: top colour × 0.45. No lamp. Tone is light when the floor-line
  colour has L > 0.66. Mirror: black 22 % (light) or 34 % (dark). Red light: none when L > 0.5, else
  `0.11·(1 − L)`.
- **Paints.** INK `#1a2440`, PINE `#17302a`, PLUM `#2b1d33`, STONE `#cfccc4`, BLACK `#000000`, and OWN (the
  browser's colour field; it starts at `#3a4a3f`). A paint `c` with L ≤ 0.6 is dark: wall `c × 0.72` to `c`,
  floor `c × 0.6` to `c × 0.3`, lamp white 6 % (none for black), mirror 30 %, red light 0.11. With L > 0.6 it
  is light: wall `c × 0.955` to `c`, floor `c × 0.93` to `c × 0.8`, lamp white 40 %, mirror 16 %, no red light.

**The bar.** One plate of the kit at the lower middle, 34 px from the edge. It wraps where it does not fit.

- Backdrop: seven keys, each with a chip of its colour. Pose: Stacked, Flat. Front: Acrylic, Bare. `Full screen`.
  `Open` (primary).
- A line of text on the same plate: the two words of the header's status (`connState`, `connSub`), the name
  PRECISION CLOCK COMPANION with its BETA badge, and with SKY the sun's height: `SUN 5.0° UNDER THE HORIZON`
  or `SUN 25.3° OVER THE HORIZON`. No coordinates.
- Every word on the stage is on a plate of the kit, in the tone of the backdrop. No text lies on the wall or
  the floor, so every text keeps its contrast on every backdrop.
- The bar goes after 3 s with no pointer movement, key or touch, and the pointer with it. Any of those bring it
  back. It stays while the pointer is on it or the focus is in it. A touch that brings it back does nothing
  else.
- The bar lies under the clock's lower edge and never touches the clock. Where it would, it takes less room, in
  this order: the backdrop keys show their chips only (their names stay as spoken names), it lies 13 px from
  the edge, its line of text goes.
- In SIMULATION and in REVIEW a badge with that word stays when the bar is gone.

**Keys and focus.** Going to the stage puts the focus on the stage itself, not on a key, so the bar can go.
Tab brings the bar back and gives its first key the focus. With the focus on the stage, Enter or Space is
`Open`. With the focus on a key of the bar, they press that key. Esc is `Open` from anywhere. Coming back from
the stage puts the focus on `Clock only`. The clock's own two buttons work as in FACE. A click elsewhere on
the clock does nothing. The picture of the clock has `role="img"` and FACE's spoken text.

**Full screen.** The Fullscreen API on the page. In full screen the page holds a screen wake lock
(`navigator.wakeLock`, which DATALINK uses too), and takes it again when the page comes back into view. The key
is not shown where the API is missing.

**Kept choices.** `pccweb.stageDrop` (`sky`), `pccweb.stageOwn`, `pccweb.stagePose` (`stacked`). The front is
`pccweb.faceFront`, one choice for every drawn clock. FACE keeps its own pose.

**Opening the page.** The page opens on the stage, as it opens on the entry today, also with reduced motion.
`entry: 'skip'` still goes straight to the app. While the stage is up the app behind it is `inert` and goes
on: time, recording and the session do not stop.

## 2. The bay (FACE)

`.face__stage` becomes a pocket of the page with a small stage in it: wall, floor, grain, the clock standing
on the floor, shade, red light, mirror image.

- **Colours** come from the theme, not from the stage's backdrop. Dark: wall `#101217` to `#181b22`, floor
  `#0c0e12` to `#060709`, lamp white 5 %, mirror 30 %, red light 0.09. Light: wall `#c9c7c0` to `#d8d6cf`,
  floor `#c2c0b8` to `#aeaca4`, lamp white 45 %, mirror 16 %, no red light.
- **Measures.** 34 px free at each side, 55 px above the clock, 89 px of floor below its lower edge. The floor
  line is `row / φ³` above the lower edge. Under 610 px these step down: 13, 34, 55.
- **Size and pose** follow today's rules (`faceScale`, `facePoseIn`, `FACE_MIN_H`): flat is two boards in the
  free width; stacked is 1.618 times as large and never wider than the free width; under 56 px of board
  height the clock stacks by itself.
- **Tools** at the lower right of the bay: Flat, Stacked; Acrylic, Bare; `Clock only`. The pose and front keys
  move there from the row below. The buttons 1, 2 and 1 + 2 and the connection line stay below the bay. Under
  610 px, and wherever the tools do not fit under the clock's lower edge without touching it, they are a row
  under the bay.
- The picture keeps `role="img"` and its spoken text (`faceSays`).
- While a fold or a flight runs, the bay cuts nothing of the clock, and the room behind is dimmed as today.

## 3. The pocket (header)

The header stays 55 px: 5 above the pocket, 5 of padding, a 34 px clock, 5 of padding, 5 below, and the
header's hairline.

- **A pocket cut to the clock**, 21 px from the brand, with 8 px of padding left and right. Its floor is
  `--inset` with the clock in it. The clock's red light lies on the floor of the pocket in the dark theme. It
  fades in when the clock has landed.
- **The clock** is flat and 34 px high where that fits. The order of today stays, with 34 in the place of 46:
  it gets smaller down to 24 px (`HDR_MIN_H`), then it folds to two rows (17 px each at most), then the pocket
  and the clock go.
- **The empty pocket.** While the clock is in FACE, the pocket stays and shows the clock's outline: both boards
  and the link as `--line2` hairlines on `--well`, no digits, no screws, in the size and pose the clock would
  have there. It is not read out (`aria-hidden`). No part of the header moves when the clock comes or goes.
- The fold key beside the pocket stays. It is not offered while the pocket is empty.
- Under 610 px the header is as today: the name while FACE is open, and in the other rooms the docked clock, in
  its pocket, in the name's place. There is no empty pocket there. The rule that no part of the header moves
  holds from 610 px up.

## 4. Moves

One clock, three seats: stage, bay, pocket. It is in one seat at a time.

| Move | Same pose at both ends | Poses differ |
|---|---|---|
| Stage to bay (`Open`) | one flight | on the floor: smaller, to a size at which the fold fits; the fold; flight to the bay |
| Bay to stage (`Clock only`) | one flight | flight to the stage's floor at that size; the fold; larger, to rest |
| Bay to pocket (leave FACE) | one flight | flight to the place under the pocket where the header's fold runs; that fold; into the pocket |
| Pocket to bay (enter FACE) | one flight | out of the pocket and unfold, as the header's fold does; flight to the bay |
| Pose key, in place | | the fold of that seat |

Rules:

1. **A flight** moves one clock, on a layer above the whole page, from the box of the source to the box of the
   destination: a shift and one scale, nothing else. Between bay and pocket it starts at 520 ms. Between stage
   and bay it starts at the time of today's `dockBar` (680 ms over `foldTempo`). Both have the folds' own
   easing (`cubic-bezier(.5,.03,.16,1)`). Peter judges the times in a real browser.
2. **Hand-over.** The seat's own clock is hidden from the frame in which the flying clock appears to the frame
   in which it lands. At both ends the two agree within 0.5 px in place and size.
3. **Folds** are the three that exist. On the stage it is the entry's fold (`beginFold`) and the same fold run
   backwards, at the largest size at which every frame is inside the window: the rails of `layoutEntry`,
   measured from the stage's floor, without that function's lower limit of 1.0. The whole clock in view comes
   first, however small the fold then is. The time board stays on the floor while the date board turns over it.
4. **A move with a fold is that fold as it is today, with a flight in the place of its first beat (the lift) or
   its last (the return).** The flight may be longer than the beat it replaces. The stage's fold has no such
   beat today: the beat that makes the clock smaller or larger is new, and starts at 377 ms.
5. **The room does not wait.** On a room change the new room is drawn and can be used at once. The clock moves
   above it and takes no input.
6. **One move at a time.** A request that comes while a flight runs ends that flight at once in its final
   state, and the new move plays. A request that comes while a fold runs waits until the fold has landed, and
   only the last request is kept. A second press of a pose key during its own fold does nothing, as today. If
   the seat of a running fold leaves the page (a room change during a fold in FACE), that fold ends at once in
   its final pose, and the move to the pocket plays from there.
7. Shade, red light and mirror image belong to a clock at rest. They go when it lifts and come when it lands.
8. During `Open` the stage's backdrop fades out over the flight. During `Clock only` it fades in.
9. `--link-turn` is given in each frame of every fold, as today. `foldTempo` and `stackFoldTempo` apply.
10. Where the header has no room for the pocket (`hdrAutoHide`), there is no flight: the clock is in FACE only.
11. With reduced motion or a hidden page, every move is its final state at once.

## 5. The kit

**One lamp, above.** It gives depth one meaning, which `base.css` already states: what the clock says lies
lower.

- **A plate** is what you operate and what frames: header, rail, tabs, module, rack cell, popover, button, key.
  Lit along its upper edge (`--edge-hi`), dark under its lower edge (`--edge-lo`), its face from `--panel-hi`
  to `--panel` over 55 px.
- **A pocket** is what the clock says and what you type into: well, field, plot, code, log, the header's
  pocket, the bay. `--well`, dark along its upper edge, a short shade from above (`--pit`), lit lower lip.
- **A groove** divides one plate: a dark line with a lit line beside it. Module heads, the parts of the header,
  the brand, the rail, the tabs.
- **Red** is the clock, a lamp, the key that is in, the primary button, and the row of the open room (a fill
  that fades out at 61.8 %).
- **Keys.** The key of a `.seg` that is in lies lower: pocket shade, LED text, a 1 px LED line at its foot. A
  button lies lower while it is pressed. The primary button has a faint LED glow.
- **Readouts.** In a room of 1255 px or wider, rack numerals go from 23 px to 29 px (`--fs-5` on `--lh-4`) and
  words from 18 to 23. In a narrower room both stay as today. Long values stay everywhere, and `fit()` keeps
  its thresholds. If the longest value that `fit()` leaves at full size is cut at 1255 px, the step moves to
  1597 px. Values and module titles are `--txt-hi`. Rack cells get 13 px and 21 px of padding.
- **Golden compositions**, beside the golden steps: the header's 5 + 5 + 34 + 5 + 5; the bay's 34, 55, 89; the
  stage's floor line at 61.8 % and its sides at φ⁻⁵ and φ⁻⁷; SKY at 61.8 % chroma.

**Tokens.** New in `base.css`, for each theme: `--panel-hi`, `--edge-hi`, `--edge-lo`, `--pit`, `--spill`, and
the bay's colours. No new measure outside the golden set. Radii and times stay. The study's values are the
start:

| | bg | panel | panel-hi | strip | well | line | line2 | edge-hi | edge-lo | pit | spill |
|---|---|---|---|---|---|---|---|---|---|---|---|
| dark | `#07080a` | `#0f1115` | `#16181e` | `#13151a` | `#050608` | `#1e2128` | `#2e323c` | white 7.5 % | black 72 % | black 60 % | LED 20 % |
| light | `#d9d8d2` | `#efeeea` | `#f9f8f5` | `#e6e4df` | `#d6d4cc` | `#c9c7bf` | `#aaa8a0` | white 95 % | ink 20 % | ink 16 % | none |

`--txt-hi` in the dark theme becomes `#f3f5f9`. Text sits on `--panel-hi` now, so the contrast test takes it
as a fifth surface, and the three tiers of text are set again so that the test holds: 4.5:1 at worst, a golden
step apart. `--bg` is also the page's `theme-color` and the manifest's two colours. They change together.

The surface values are a start, not a rule. Where a text or a state colour (`--led`, `--lock`, `--acq`,
`--none`, `--beta`) has less than 4.5:1 on a new surface, the surface moves back toward today's value first.
A state colour changes only if that is not enough. The light theme's `--well` is the first such case.

**The reference page** shows a plate, a pocket and a groove by name, and every new part.

## What proves it

Each of these is a test that fails first.

- Kit: the test of the tokens and parts as it is; `--panel-hi` in the contrast test; every new class in
  `index.html` and in `kit.html`.
- Stage measures, as a function that runs in Node: at 390 × 844, 844 × 390, 820 × 1180, 1280 × 720,
  1728 × 1000, 3440 × 1440 and 6016 × 3384, in both poses, the clock is inside the stage, the floor line is at
  `h / φ`, the sides and heights are those of the table, and the bar does not touch the clock.
- Backdrops, as a function that runs in Node: the table's rows give the table's colours at 61.8 % chroma; a
  small step in `el` gives a small step in colour; the tone turns where the rule says; an own colour gets its
  tone; with no place SKY is INK and says `SKY: NO FIX`; in REVIEW it takes the playhead.
- The stage: SKY without a kept choice; a choice is kept; the bar goes after 3 s, also after `Clock only`, and
  comes back with pointer, key and Tab; Enter opens from the stage and presses a key that has the focus; no
  text on the stage has a coordinate; SIMULATION and REVIEW stay named; the wake lock is held in full screen
  only.
- The pocket: 34 px flat, the fallbacks in order, the outline while FACE is open, and the header's parts in the
  same places with the clock in and out.
- Moves: each row of the table, in both directions, ends with the clock in the destination's box and pose; the
  flying clock is inside the window in every sampled frame; the new room takes input while the clock moves; an
  overtaken flight lands at once; a request during a fold waits, and the last one wins; reduced motion and a
  hidden page give the end at once.
- The rack: at 1255 px the longest value that `fit()` leaves at full size is not cut.
- The tests that pin the entry's moves (`face-page.test.mjs`, the two from line 308) and the three clocks of
  the page (`kit.test.mjs`, line 62) are written again for the stage, first. The other tests of the folds and
  of FACE stay green with the new sizes. The harness answers yes to every media query, reduced motion too, so
  it starts each test in the app (`entry: 'skip'`) unless the test is about the stage.
- By eye, in a real browser, at Peter's sizes: both themes, each backdrop at night, dusk and day, each move.
  The automation pane holds animations at their start, so motion is not judged there.

## Limits that are accepted

- Firefox shows no mirror image.
- An iPhone has no `Full screen` key (no Fullscreen API for pages).
- If the mirror image costs frames on a large display, it goes before the clock's own drawing slows.

## Left to the builder

Names of files, functions, classes and storage keys other than those given. Whether the flying clock is the
stage's own clock or a second one. How the fold's beats and the flight are joined, within the rules. The
values of the three text tiers. The layout of the bar. How the mirror image and the bay's cut are switched for
a fold. The size and order of the commits.

## Calls made in this document

Peter decided the direction, 55 px and SKY. These are mine, for Peter to check:

1. The page opens on the stage also with reduced motion. Today it goes straight to the app.
2. The bar goes after 3 s on arrival too.
3. A click on the clock no longer opens the app. `Open` and Esc do, and Enter or Space while no key has the
   focus.
4. The wake lock is held in full screen only, so a tab left open does not keep a laptop awake.
5. The stage prints no coordinates. A picture of the big clock will be shared.
6. A SIMULATION or REVIEW badge stays when the bar is gone.
7. The pocket keeps today's order of fallbacks. The study had only two sizes.
8. The fold is on the stage for `Open` and `Clock only`, and under the pocket for a room change.
9. The three folds keep their mechanics.
10. The bay has no caption. The pose and front keys move into it.
11. The stage has its own pose (stacked at first). FACE keeps its own.
12. `Clock only` is in FACE only.
13. The surface colours change a little, and the text tiers are set again.
14. The study is not committed.
15. Under 610 px the header stays as today: the name in FACE, the clock in its place elsewhere.
16. Rack numerals are 29 px only in a room of 1255 px or wider.
17. With no fix SKY is INK and says so. In REVIEW it follows the playhead.
18. One move at a time: an overtaken flight lands at once, and a request during a fold waits.
19. A move with a fold may be longer than today's fold by its flight. Starting times: 520 ms, `dockBar`'s time
    between stage and bay, 377 ms for the new beat on the stage.
20. Where the bar or the bay's tools would touch the clock, they give way, not the clock.

## The plan

One plan, written when this is approved: `plans/2026-12-28-plan-4-elevation.md`. Proposed order, lowest risk
first: the kit's light and readouts; the pocket; the flying clock and the moves between bay and pocket; the
stage's parts and the bay; the stage in the place of the entry, with `Open` and `Clock only`.
