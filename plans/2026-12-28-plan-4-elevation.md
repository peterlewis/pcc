# PCC elevation: implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or
> superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The clock gets a stage that fills the screen on a calm backdrop, a pocket in the header, a floor in FACE
and whole moves between them, and the kit gets depth under one lamp with larger readouts.

**Architecture:** One layer above the whole page, the stage, holds the rig that was the entry's. That rig is the
clock on the stage and the clock that flies between the seats; the header's rig and FACE's rig stay the clocks at
rest and keep their folds. Measures and colours are pure modules that run in Node (`stage-measures.js`,
`backdrops.js`); the controller only lays out, dresses and plays.

**Tech Stack:** Plain ES modules, dc-lite templates, CSS with the kit's tokens, Web Animations API, `node --test`.
No new dependency.

**Spec:** `plans/2026-12-28-elevation-design.md` (approved by Peter, 2026-12-28). Reference for look and numbers:
`/Users/peter/Developer/projects/pcc/web/study/elevation.html` (untracked, only in the main checkout, never
copied into the app as it is).

## Global Constraints

- Work only in the worktree `/Users/peter/Developer/projects/pcc/.claude/worktrees/elevation`, branch
  `elevation-2026-12` (cut from `refine-2026-12` at 9d50054). The design says `refine-2026-12`; Peter does emulator
  work beside this, so the build has its own branch, and he merges.
- Do not touch: `web/emu/`, the firmware submodule, `web/test/*` files of the emulator, the main checkout, the
  worktree `.claude/worktrees/images-1-processor`, the Browser pane.
- No push, no deploy, no release. pcc's commits are signed with 1Password, and it was locked on the night of the
  build. So no commit is made: each change with its test is kept as a checkpoint, in order, with its subject line:
  `bash /Users/peter/Developer/projects/pcc/.claude/elevation-checkpoints/checkpoint.sh "<subject>" <paths>`.
  Where a step says "Commit", make a checkpoint. Never run `git commit`, `git stash`, `git reset`, `git checkout`
  or `git restore`. Subject lines are in the way of `git log --oneline` (`app: …`, `plans: …`, `docs: …`).
- `test/kit.test.mjs` and `kit-check.mjs` hold: golden measures in the tokens; no hex, `rgba()` or px (but 1 and
  2, and golden widths in queries) in `pcc-components.css`; no `style=` in `index.html`; every class of the kit
  is used by `index.html` and shown in `kit.html`; every text has 4.5:1 on every surface. No test is weakened.
- `test/page.test.mjs` holds: every button and field connected; every `{{name}}` has a value; nothing left over
  in the page or the controller; the README names every module of `web/js/`.
- UI text: Simplified Technical English. Labels and values. No em-dash pivots, no "X, not Y". Not these words:
  honest, claims, earned, owns, politely, gracefully, openly, fiction, story, seamless, simply, magic.
- Default place: Greenwich (51.4779, -0.0015). No other position in any log, commit, test or page. The stage
  shows no coordinates.
- The clock is always whole. Folds are in the plane, about the two pins of the link. No SHOWCASE. No 3D turn.
- Reduced motion and a hidden page get the final state at once (`canAnimate()`).
- No change to `clock-parts.js`, `clockface-svg.js`, or to the rig, order and times of `foldHdrClock` and
  `foldFacePose`. Only what this plan names changes in them.
- Standby, Simulation and Connected stay apart. The stage shows the same source as FACE.
- Run tests in `web/`: `npm test`. Expected at every commit: all pass.

## Review Focus

1. **The window changes size while the stage is up or a clock flies.** The clock is laid again, whole, for the
   new size; a running flight lands at once. Tests in Task 5 (`handleResize` on the stage) and Task 7.
2. **The page goes out of sight during a move, then comes back.** The move ends in its final state, the app is
   not left `inert`, no seat's clock stays hidden. Tests in Task 5 (rewritten from today's) and Task 7.
3. **Kept choices that this code did not write.** `pccweb.stageDrop = 'purple'`, `pccweb.stageOwn = 'red'` or
   `'#12'`, `pccweb.stagePose = 'up'`, a store that throws: the page opens with SKY, `#3a4a3f`, stacked. Test in
   Task 5.
4. **A sun height that is not a number, and places where the sun does not set.** `sky()` holds its end rows and
   never gives `NaN` in a colour; no place gives INK and `SKY: NO FIX`. Tests in Tasks 2 and 5.
5. **Full screen or the wake lock is refused.** `requestFullscreen` rejects, `navigator.wakeLock` is missing or
   rejects, full screen ends by the browser's own key: no unhandled rejection, the key shows the true state, the
   lock is released. Test in Task 5.

## File structure

| File | What it is for |
|---|---|
| `web/css/base.css` | New tokens for each theme: `--panel-hi`, `--edge-hi`, `--edge-lo`, `--pit`, `--spill`, the bay's eight colours; new surface and text values. |
| `web/css/pcc-components.css` | Plates, pockets, grooves, keys; `.tray`; the stage's parts; the bay; `.stage` and its bar. `.entry*` goes. |
| `web/kit.html` | Shows every new part, and a plate, a pocket and a groove by name. |
| `web/js/stage-measures.js` (new) | Where the clock stands: on the stage at rest, on the stage for the fold, in the bay; the map from one box to another; the level of the bar. Pure. |
| `web/js/backdrops.js` (new) | OKLab, SKY, the paints, the words about the sun. Pure. |
| `web/js/app-controller.js` | Lays out the three rigs, dresses the stage, plays the moves, keys and focus. |
| `web/index.html` | The stage in the place of the entry; the pocket; the bay and its tools. |
| `web/test/app.mjs` | Starts each test in the app (`entry: 'skip'`) unless the test asks for the stage. |
| `web/test/stage-measures.test.mjs`, `backdrops.test.mjs`, `stage.test.mjs`, `moves.test.mjs` (new) | The proofs. |

Names that every task shares:

- The rig of the stage keeps the refs it has today: `foldStage`, `timeHalf`, `dateHalf`, `linkWrap`, `linkPlate`,
  `pinTop`, `pinBot`, and the faces `entryTime`, `entryDate`. It is the same rig with a new home.
- A **box** is `{ x, y, w, h }` in px of the window. A **pose** is `'stacked'` or `'flat'`. The header's
  `hdrPose` `'open'` is flat and `'closed'` is stacked.
- `board` is `{ W, H }` in mm from `this.MM` (`PANE`): W 265.365, H 34.56.

---

### Task 1: The kit's light and readouts

**Files:**
- Modify: `web/css/base.css`, `web/css/pcc-components.css`, `web/kit.html`, `web/index.html` (line 9 only),
  `web/manifest.webmanifest`
- Test: `web/test/kit.test.mjs`

**Interfaces:**
- Produces: tokens `--panel-hi`, `--edge-hi`, `--edge-lo`, `--pit`, `--spill` in both themes. Later tasks use
  them and add no colour of their own to `pcc-components.css`.

- [ ] **Step 1: Write the failing tests** in `kit.test.mjs`.
  - In the contrast test the surfaces are `['bg', 'panel', 'panel-hi', 'strip', 'well']`.
  - New test `the kit has one lamp`: both theme blocks of `base.css` define the five tokens; the rules of
    `.mod`, `.rack__cell`, `.pop`, `.btn`, `.seg__btn` and `.head` use `var(--panel-hi)`; the rules of `.well`,
    `.inp`, `.plot`, `.code` and `.log` use `var(--pit)`; `.seg__btn[aria-pressed="true"]` uses `var(--pit)` and
    `var(--led)`; `kit.html` has the words `plate`, `pocket` and `groove` as names of what it shows.
  - New test `a readout is not cut`: see Step 5.
- [ ] **Step 2: Run** `npm test`. Expected: the new tests fail, the rest pass.
- [ ] **Step 3: Set the tokens** in `base.css`. These pass the contrast test (checked 2026-12-28: worst case of
  the three tiers 4.6, 7.5, 12.2 to 1 in both themes, a golden step apart within 0.03).

  | | bg | panel | panel-hi | strip | well | line | line2 | txt-hi | txt | txt2 | txt3 |
  |---|---|---|---|---|---|---|---|---|---|---|---|
  | dark | `#07080a` | `#0f1115` | `#16181e` | `#13151a` | `#050608` | `#1e2128` | `#2e323c` | `#f3f5f9` | `#d2d6df` | `#a3a9b5` | `#7b838d` |
  | light | `#dddcd6` | `#efeeea` | `#f9f8f5` | `#e6e4df` | `#dad8d0` | `#c9c7bf` | `#aaa8a0` | `#08090b` | `#191a1f` | `#3c3e46` | `#5b5d63` |

  Dark: `--edge-hi:rgba(255,255,255,.075); --edge-lo:rgba(0,0,0,.72); --pit:rgba(0,0,0,.6);
  --spill:rgba(255,59,46,.2)`. Light: `--edge-hi:rgba(255,255,255,.95); --edge-lo:rgba(22,24,29,.2);
  --pit:rgba(22,24,29,.16); --spill:rgba(168,26,16,0)`. State colours do not change. The light theme's `bg` and
  `well` are nearer to today's than the design's table: with the table's values `--lock`, `--acq` and `--beta`
  fall under 4.5:1, and the design says the surface moves back first.
  The page's `theme-color` and the manifest's `theme_color` and `background_color` become `#07080a`.
- [ ] **Step 4: Make the parts.** The study has each as an override under `[data-look="2"]`. In the kit they
  replace the part's own declarations: no second rule for the same property.
  - Plates: `.mod`, `.rack__cell`, `.pop`, `.head`, `.btn`, `.mbtn`, `.seg__btn`: face
    `linear-gradient(var(--panel-hi), var(--panel) var(--sp-7))` (keys and the header: to `var(--panel)` at the
    end), `inset 0 1px 0 var(--edge-hi)`, `0 1px 0 var(--edge-lo)` on what stands alone (`.mod`, `.rack`, `.seg`,
    `.btn`, `.mbtn`).
  - Pockets: `.well`, `.inp`, `.plot`, `.code`, `.log`: `var(--well)`,
    `inset 0 1px 0 var(--edge-lo), inset 0 var(--sp-1) var(--sp-2) var(--pit), 0 1px 0 var(--edge-hi)`.
  - Grooves: `.mod__head` (no fill of its own), the parts of the header, `.brand`, `.rail`, `.tabs`: the border
    is `var(--edge-lo)` and a 1 px shadow of `var(--edge-hi)` lies beside it.
  - Red: the open room's row fades out at 61.8 % (`.nav[aria-current="page"]` to the right, `.tab` upward); the
    key of a `.seg` that is in has pocket shade, LED text and `inset 0 -1px 0 var(--led)`; a button lies lower
    while `:active`; `.btn--primary` has a glow of `var(--led-fill)`.
  - `.mod__title` and readout values are `var(--txt-hi)`.
  - `kit.html` shows a plate, a pocket and a groove with those names.
- [ ] **Step 5: Readouts.** In a room of 1255 px or wider (`@container room (min-width: 1255px)`): `.rack__v`
  `font-size:var(--fs-5); line-height:var(--lh-4)`, `[data-size="word"]` `var(--fs-4)`, long values as today;
  `.rack__cell` `padding:var(--sp-4) var(--sp-5)` at every width. The test `a readout is not cut` proves it by
  arithmetic. B612 Mono advances 0.65 em for every glyph in both weights (measured in a browser, 2026-12-28).
  At the least room width R of the step: `cell = (min(R, 1597) − 2·21 − 2 − 5) / 6`, `content = cell − 2·21`.
  `fit()` leaves 8 characters at full size and 11 at word size. Need: `8 · 0.65 · 29` plus the gap and the
  longest unit that a rack cell has in the controller, at the unit's own size, `≤ content`; and
  `11 · 0.65 · 23 ≤ content`. Read the longest unit from the controller's source in the test. If the need is
  larger than the content at 1255 px, the step is at 1597 px (the design's rule), and the test and the query name
  that width. Report which width it is.
- [ ] **Step 6: Run** `npm test`. Expected: all pass.
- [ ] **Step 7: Commit**, one commit for the tokens and parts, one for the readouts.

---

### Task 2: Where the clock stands, and the backdrops

**Files:**
- Create: `web/js/stage-measures.js`, `web/js/backdrops.js`
- Test: `web/test/stage-measures.test.mjs`, `web/test/backdrops.test.mjs`
- Modify: `web/README.md` (the `js/` tree names the two modules)

**Interfaces:**
- Produces, `stage-measures.js`:
  - `PHI`
  - `stageRest(w, h, board, pose)` → `{ k, row, side, horizon, base, clock, spill, shade }` (`clock`, `spill`,
    `shade` are boxes)
  - `stageFold(w, h, board)` → `{ k, base, hinge: { x, y }, flat, stacked }` (`flat`, `stacked` are boxes)
  - `bayRest(width, board, pose, k, narrow)` → `{ side, top, floor, horizon, base, height, clock, spill, shade }`
  - `bayFree(width, narrow)` → px of free width for the clock
  - `mapBox(origin, from, to)` → the CSS transform, with `transform-origin` at `origin`, that shows box `from`
    in the place and size of box `to`: `'translate(<tx>px,<ty>px) scale(<s>)'`
  - `barLevel(room, heights)` → 0, 1, 2 or 3
- Produces, `backdrops.js`:
  - `DROPS = ['sky', 'ink', 'pine', 'plum', 'stone', 'black', 'own']`, `PAINT`, `OWN = '#3a4a3f'`
  - `lab(hex)` → `[L, a, b]`, `hex([L, a, b])` → `'#rrggbb'` (the study's two functions, as they are)
  - `paint(hex)`, `sky(el)` → a drop: `{ wallA, wallB, floorA, floorB, lamp, gloss, spill, shade, tone }`;
    colours are CSS strings, `spill` is a number, `tone` is `'dark'` or `'light'`
  - `backdrop(name, { own, el })` → a drop with `name` and `says`
  - `sunSays(el)` → string; `ownColour(value)` → `'#rrggbb'`

- [ ] **Step 1: Write the failing tests.**

```js
// stage-measures.test.mjs: board = { W: 265.365, H: 34.56 }, near = (a, b, d = 0.5) => Math.abs(a - b) <= d
const SIZES = [[390, 844], [844, 390], [820, 1180], [1280, 720], [1728, 1000], [3440, 1440], [6016, 3384]];
// for every size and both poses, r = stageRest(w, h, board, pose):
//   r.horizon === Math.round(h / PHI)
//   r.base === r.horizon + Math.round(r.row / PHI ** 3)
//   near(r.side, w / PHI ** (pose === 'stacked' ? 5 : 7))
//   r.clock.h <= h * (pose === 'stacked' ? 2 : 1) / PHI ** 3 + 0.5
//   r.clock.x >= r.side - 0.5, r.clock.x + r.clock.w <= w - r.side + 0.5, r.clock.y >= 0
//   near(r.clock.y + r.clock.h, r.base), near(r.clock.x + r.clock.w / 2, w / 2)
//   near(r.spill.w, 1.272 * r.clock.w), near(r.spill.h, 1.618 * r.row), near(r.spill.y, r.base - 0.382 * r.spill.h)
// stageRest(1728, 1000, board, 'stacked'): k ≈ 5.3375 (±0.001), base 662, clock ≈ { x: 155.8, y: 293.1, w: 1416.4, h: 368.9 }
// stageRest(1728, 1000, board, 'flat'):    k ≈ 3.0316, base 643, clock ≈ { x: 59.5, y: 538.2, w: 1609.0, h: 104.8 }
// for every size, f = stageFold(w, h, board):
//   f.k <= stageRest(w, h, board, 'flat').k + 1e-9, f.k <= stageRest(w, h, board, 'stacked').k + 1e-9
//   f.hinge.x === Math.round(w / 2); f.flat = { x: hinge.x − W·k, y: hinge.y, w: 2·W·k, h: H·k }
//   f.stacked = { x: hinge.x, y: hinge.y − H·k, w: W·k, h: 2·H·k }; near(f.hinge.y + H * f.k, f.base)
//   every frame of the fold is inside the window: see below
// stageFold(1728, 1000, board).k ≈ 1.8996 (±0.002); stageFold(390, 844, board).k ≈ 0.6842
// mapBox({ x: 0, y: 0 }, { x: 0, y: 0, w: 100, h: 50 }, { x: 10, y: 20, w: 50, h: 25 }) === 'translate(10px,20px) scale(0.5)'
// mapBox({ x: 100, y: 100 }, { x: 50, y: 100, w: 200, h: 50 }, { x: 0, y: 0, w: 100, h: 25 }) === 'translate(-75px,-100px) scale(0.5)'
// bayRest(1000, board, 'flat', k, false) with k = bayFree(1000, false) / (2 * 265.365): side 34, top 55, floor 89,
//   clock.x 34, clock.y 55, base = 55 + clock.h, horizon = base − round(row / PHI³), height = base + 89
// bayRest(360, board, 'stacked', k, true): side 13, top 34, floor 55; the clock is centred
// barLevel(200, [89, 55, 55, 34]) === 0; barLevel(110, [89, 55, 55, 34]) === 1; barLevel(100, [89, 55, 55, 34]) === 2
// barLevel(70, [89, 55, 55, 34]) === 3; barLevel(10, [89, 55, 55, 34]) === 3
// the bar does not touch the clock: for every size and both poses, h - stageRest(...).base >= 34 + 55 + 13
```

  The frames of the fold. The rig's origin is the hinge: the upper left corner of the time board. With
  `p = 6·k`, the time board's pin is at `(p, p)` and the date board's pin at `(p, −p)` from the origin. The date
  board lies at `(0, −H·k)` to `(W·k, 0)`. It turns by `b` about its own pin, and then, with the link, by `a`
  about the time board's pin, both from 0° to 90° against the clock. For every `a` and `b` in steps of 10°, the
  four corners of the date board are inside `0 … w` and `0 … h`.

```js
// backdrops.test.mjs: values from the study's own functions
// sky(-18): wallA '#0e1426', wallB '#1c243c', floorA '#080d19', floorB '#010206', tone 'dark', spill ≈ 0.0807 (±0.001)
// sky(-30) deep-equals sky(-18); sky(80) deep-equals sky(60)
// sky(0):  wallA '#2b3751', wallB '#ae8372', floorA '#553f36', floorB '#070b15', tone 'dark', spill 0
// sky(4):  wallA '#465673', wallB '#bfaa9b', tone 'light', spill 0
// sky(60): wallA '#627e9f', wallB '#b3c3d0', floorA '#586067', floorB '#1b2532', tone 'light'
// sky(0.25).tone === 'dark', sky(0.5).tone === 'light'
// from el = -24 to 66 in steps of 0.25: the OKLab distance between neighbours is <= 0.02 for wallA and for wallB
// for each row of the table: lab(sky(el).wallA) has the L of the row's top colour (±0.01) and 0.618 of its chroma (±0.01)
// sky(NaN), sky(undefined): no 'NaN' in any value, and equal to sky(-18)
// paint('#1a2440'): '#0d1326', '#1a2440', '#070c1b', '#010205', tone 'dark', spill 0.11, lamp 'rgba(255,255,255,.06)', gloss 'rgba(0,0,0,.3)'
// paint('#cfccc4'): '#c3c0b8', '#cfccc4', '#bcb9b2', '#999791', tone 'light', spill 0, lamp 'rgba(255,255,255,.4)', gloss 'rgba(0,0,0,.16)'
// paint('#000000'): four times '#000000', lamp 'transparent'
// paint('#808080').tone === 'dark'; paint('#ffffff').tone === 'light'
// backdrop('sky', { el: 5 }) has sky(5)'s colours, name 'sky', says 'SUN 5.0° OVER THE HORIZON'
// backdrop('sky', { el: null }) has paint('#1a2440')'s colours and says 'SKY: NO FIX'
// backdrop('own', { own: '#808080' }) has paint('#808080')'s colours; backdrop('purple', {}) is backdrop('sky', {})
// sunSays(-5) === 'SUN 5.0° UNDER THE HORIZON'; sunSays(25.34) === 'SUN 25.3° OVER THE HORIZON'
// ownColour('#3A4A3F') === '#3a4a3f'; ownColour('red'), ownColour('#12'), ownColour(null) === '#3a4a3f'
```

- [ ] **Step 2: Implement.** The study has the formulas in `makeStage().lay()`, `paint()`, `sky()` and `SKY`.
  - `stageRest`: the design's table. `side = w / PHI^(5 or 7)`; `k = min((w − 2·side) / (W or 2W),
    h·(2 or 1)/PHI³ / (2H or H))`; `horizon = round(h / PHI)`; `base = horizon + round(row / PHI³)`; the clock is
    centred with its lower edge on `base`; `spill`: `1.272 × clock.w` by `1.618 × row`, centred, top at
    `base − 0.382 × its height`; `shade`: `1.09 × clock.w` by `0.382 × row`, centred on `base`.
  - `stageFold`: `m = w / PHI⁷`; `horizon` as above; `diag = √(W² + H²)`;
    `k = min((w/2 − m) / W, (horizon − m) / (diag + H·(1 − 1/PHI³)), the two rest sizes)`;
    `base = horizon + round(H·k / PHI³)`; `hinge = { x: round(w / 2), y: base − H·k }`.
  - `bayRest`: `side, top, floor` are 34, 55, 89, and 13, 34, 55 when `narrow`. `bayFree = width − 2·side`.
  - `barLevel(room, heights)`: `room` is the px between the clock's lower edge and the stage's lower edge;
    `heights[n]` is the bar's height at level `n`. The bar's distance from the edge is 34 at levels 0 and 1, and
    13 at levels 2 and 3. The answer is the first level with `distance + heights[n] + 13 <= room`, else 3.
  - `backdrop`: a name that is not in `DROPS` is `'sky'`. `says` is `sunSays(el)` for SKY with a place,
    `'SKY: NO FIX'` for SKY without, and `''` for a paint.
- [ ] **Step 3: Run** `npm test`. Expected: all pass (`page.test.mjs` needs the README line).
- [ ] **Step 4: Commit**, one commit for each module with its test.

---

### Task 3: The pocket

**Files:**
- Modify: `web/index.html` (the dock, lines 56 to 71), `web/css/pcc-components.css`, `web/kit.html`,
  `web/js/app-controller.js` (`sizeHdrBar`, `hdrDockAvail`, `foldHdrClock`, `paintEmuFrame`, `renderVals`)
- Test: `web/test/face-page.test.mjs` (the tests of the header's sizes), `web/test/kit.test.mjs`

**Interfaces:**
- Produces: `HDR_H = 34` (beside `HDR_MIN_H`); `.tray`; `renderVals`: `hdrBarOn` (the pocket is in the page:
  `docked && !hdrAutoHide`), `hdrEmpty` (the clock is not in it). Task 7 replaces how `hdrEmpty` is found.

- [ ] **Step 1: Write the failing tests**, beside the tests of the header's sizes and in their way.
  - `the docked clock is 34 px high where that fits`: with room for it, `sizeHdrBar()` gives the dock a height
    of 34 px and a width of `2 · W · 34 / H`.
  - `the pocket's fallbacks, in order`: as the free width falls: flat and smaller down to 24 px; then two rows
    of 17 px at most; then `hdrAutoHide`. The tests that have 46 today get 34 by the same formula.
  - `the pocket stays while FACE is open`: in FACE `rv().hdrBarOn` is true and `rv().hdrEmpty` is true; in
    another room `hdrEmpty` is false; the dock's width and height are the same in both.
  - `an empty pocket takes no fold`: with `hdrEmpty`, `foldHdrClock()` and a click on the pocket change nothing,
    and the fold key is `disabled`.
  - `kit.test.mjs`: the header's measures add up: `.tray` has `padding:var(--sp-2) var(--sp-3)` and no border.
- [ ] **Step 2: Run** `npm test`. Expected: the new tests fail.
- [ ] **Step 3: Implement.**
  - Markup: `.dock` > `.tray` (`data-empty`, `aria-hidden` while empty) > `.dock__stage[data-dockbar]` with the
    rig, then the fold key. The pocket is under `{{hdrBarOn}}`, so it stays in FACE.
  - `.tray` (the study has it): floor `var(--inset)`, the pocket's inner shadows, no border,
    `padding:var(--sp-2) var(--sp-3)`. Its red light is a `::after` of `var(--spill)` (the study's gradient) that
    is clear while `[data-empty]` and comes with `transition:opacity var(--t-3) var(--ease) var(--t-2)`.
  - `[data-empty]`: floor `var(--well)`; faces and pins hidden; boards and link are outlines of `var(--line2)`
    with no fill. Under 610 px (`@container app`) an empty tray is `display:none`, and the header is as today.
  - The fold key is `disabled` while empty and then not seen; it keeps its place.
  - `HDR_H` replaces each `46` in `sizeHdrBar` and `foldHdrClock`. `hdrDockAvail()` takes the paddings of the
    dock and of the tray, the gap and the fold key from the elements.
  - `sizeHdrBar` also runs when the room changes, so that the outline has the size and pose the clock would have.
  - While the pocket is empty, `paintEmuFrame` does not paint `hdrDate` and `hdrTime`.
  - `traverseClock` stays as it is in this task.
- [ ] **Step 4: Run** `npm test`. Expected: all pass.
- [ ] **Step 5: Commit.**

---

### Task 4: The bay

**Files:**
- Modify: `web/index.html` (FACE, lines 158 to 196), `web/css/pcc-components.css`, `web/css/base.css` (the bay's
  colours), `web/kit.html`, `web/js/app-controller.js` (`sizeDispBar`, `faceWidth`, `foldFacePose` where it reads
  the frame)
- Test: `web/test/face-page.test.mjs`, `web/test/kit.test.mjs`

**Interfaces:**
- Consumes: `bayRest`, `bayFree` (Task 2); the tokens of Task 1.
- Produces: the parts `.stage__wall`, `.stage__floor`, `.stage__grain`, `.stage__spill`, `.stage__shade`. They
  read `--wall-a`, `--wall-b`, `--floor-a`, `--floor-b`, `--lamp`, `--gloss`, `--spill-a`, `--shade-a` from the
  element that holds them. `.face__room` (the cut box of the bay), `.face__tools`.

- [ ] **Step 1: Write the failing tests.**
  - `the clock stands on the bay's floor`: with a frame 1000 px wide, `sizeDispBar()` puts the bar at left 34,
    top 55; the frame's height is `55 + clock height + 89`; the floor begins `round(row / φ³)` above the clock's
    lower edge. With a narrow room: 13, 34, 55.
  - `the bay's pose and size follow today's rules`: the existing tests of `faceScale`, `facePoseIn` and
    `FACE_MIN_H` pass with the free width from `bayFree`.
  - `the tools of the bay`: in `index.html` the two `.seg`s (pose, front) are inside `.face__tools`, and
    `.face__tools` is inside `.face__stage`; the buttons 1, 2, 1 + 2 and the connection line are after it.
  - `kit.test.mjs`: `.face__room` has `overflow:hidden`; `.face__stage` does not.
- [ ] **Step 2: Run** `npm test`. Expected: the new tests fail.
- [ ] **Step 3: Implement.**
  - `base.css`, for each theme: `--bay-wall-a`, `--bay-wall-b`, `--bay-floor-a`, `--bay-floor-b`, `--bay-lamp`,
    `--bay-gloss`, `--bay-spill`, `--bay-shade`. Dark: `#101217`, `#181b22`, `#0c0e12`, `#060709`,
    `rgba(255,255,255,.05)`, `rgba(0,0,0,.3)`, `rgba(255,59,46,.09)`, `rgba(0,0,0,.6)`. Light: `#c9c7c0`,
    `#d8d6cf`, `#c2c0b8`, `#aeaca4`, `rgba(255,255,255,.45)`, `rgba(0,0,0,.16)`, `rgba(168,26,16,0)`,
    `rgba(30,28,24,.5)`. `.face__stage` gives them to the parts' eight variables.
  - `.face__stage` is a pocket (Task 1's shadows), `position:relative`, no padding. In it: `.face__room`
    (`position:absolute; inset:0; overflow:hidden`) with wall, floor, grain, spill and shade; then the bar; then
    `.face__tools` at the lower right, 13 px in. The parts are the study's (`.stage__wall` … `.stage__shade`,
    the grain's data URL without a hex colour). The clock is never inside the cut box.
  - `sizeDispBar` takes the measures from `bayRest` and writes the bar's left and top, the frame's height, the
    wall's height, and the boxes of spill and shade. `E.dispShadow` becomes the shade.
  - Mirror: `.face__bar[data-pose]` has `-webkit-box-reflect: below 0 linear-gradient(transparent 52.8%,
    var(--gloss))`. While `.face__stage[data-folding]`: no mirror, spill and shade clear. The dimmer stays.
  - Under 610 px (`@container room`) `.face__tools` is a row under the bay.
- [ ] **Step 4: Run** `npm test`. Expected: all pass.
- [ ] **Step 5: Commit.**

---

### Task 5: The stage in the place of the entry

**Files:**
- Modify: `web/index.html` (lines 31 to 47), `web/css/pcc-components.css`, `web/kit.html`,
  `web/js/app-controller.js` (state, `layoutEntry`, `beginFold`, `dockBar`, `jumpToApp`, `onKey`, `onVis`,
  `handleResize`, the frame loop, `renderVals`, `PROPS`), `web/test/app.mjs`
- Test: `web/test/stage.test.mjs` (new), `web/test/face-page.test.mjs` (the two tests from line 308, written
  again first), `web/test/kit.test.mjs` (line 61: still three rigs: stage, pocket, bay)

**Interfaces:**
- Consumes: Task 2 (all), Task 4 (the parts), `placeShown()`, `viewNowMs()`, `ASTRO.sunPos(ms, lat, lon).el`.
- Produces:
  - `state.phase`: `'boot' | 'stage' | 'leaving' | 'arriving' | 'app'` (`'entry'`, `'folding'`, `'docking'` go).
    `state.stageDrop`, `state.stageOwn`, `state.stagePose` (kept as `pccweb.stageDrop`, `pccweb.stageOwn`,
    `pccweb.stagePose`), `state.barRest`, `state.full`.
  - `PROPS.entry`: `'stage'` (was `'fold'`) or `'skip'`.
  - `layRig({ pose, k, x, y })`: lays the rig so that its box for `pose` has its upper left corner at `(x, y)`.
    Stacked is today's `layoutEntry` statics. Flat is the fold's end as statics: the date board and the link
    wrap held at −90° (`holdLinkTurn`), `entryDate.turn(true)`. It sets `this.rig = { pose, k, x, y, w, h }`.
    `refStageClock` is a box of that size at that place; `foldStage` lies in it at the hinge.
  - `layStage()`: `layRig` from `stageRest` for `state.stagePose`, and the wall, floor, spill and shade.
  - `dressStage()`: the drop of the moment onto `refStage` as the eight variables, and the tone onto the bar.
  - `flight(el, from, to, ms, ease)` → promise: plays the transform `from` → `to` on `el`, keeps the animation in
    `this._flight`, and resolves when it ends or is ended.
  - `openStage()` (was `beginFold`), `flyToBay()` (was `dockBar`), `wakeBar()`, `toggleFull()`.
  - `renderVals`: `stageUp`, `stageState` (`'up' | 'fly' | 'down'`), `stageTone`, `drops`, `stageLine`,
    `stageSun`, `stageBadge`, `fullOn`, `barFit`, and the handlers.

- [ ] **Step 1: Write the tests again that pin the entry**, for the stage, and the new ones. They fail.
  - `the page opens on the stage, also with reduced motion`: `startApp({ entry: 'stage' })` → phase `'stage'`,
    `rv().stageUp`, the app's frame is `inert`. `startApp()` (the harness's `'skip'`) → phase `'app'`.
  - `SKY without a kept choice; a choice is kept`: `rv().drops` has seven keys in the order of `DROPS`, SKY
    pressed; after `setStageDrop('pine')` the store has `pccweb.stageDrop = 'pine'` and a new app starts with it.
  - `kept choices that are not ours` (Review Focus 3): the four cases give SKY, `#3a4a3f`, stacked, no exception.
  - `the stage's sky`: with the default place and a time at which the sun is 25° up at Greenwich, `stageSun`
    reads `SUN 25.x° OVER THE HORIZON` and the stage's `--wall-a` is `sky(el).wallA`; with `here.src = 'none'`
    it reads `SKY: NO FIX` and the wall is INK's; in REVIEW it takes the playhead's time. A minute later in
    `frame()` the stage is dressed again; before that it is not (Review Focus 4).
  - `no text on the stage has a coordinate`: nothing in the stage's rendered text matches `/\d+\.\d{2,}/` or the
    place's digits.
  - `the bar goes after 3 s and comes back`: `frame(t)`, `frame(t + 3001)` → `barRest`; a pointer move, a key
    and Tab each clear it; it does not rest while the pointer is on it or the focus is in it.
  - `Enter opens from the stage and presses a key that has the focus`; `Esc opens from anywhere on the stage`;
    `a click on the clock does not open`.
  - `SIMULATION and REVIEW stay named`: `stageBadge` is that word, and it is outside the bar.
  - `the wake lock is held in full screen only` and `a refused full screen` (Review Focus 5): with stubs for
    `requestFullscreen`, `fullscreenchange` and `navigator.wakeLock`; a rejection of either leaves `state.full`
    true to the document and raises nothing; `fullOn` is false where the API is missing.
  - `the stage's clock is laid again when the window changes` (Review Focus 1): `handleResize()` on the stage
    calls `layStage` with the new size; `this.rig` is `stageRest`'s clock.
  - `layRig lays both poses`: stacked: date board at top `−H·k`, no turn; flat: both held at −90°,
    `entryDate` turned; in both `this.rig` is the box asked for.
  - `Open, with the bay stacked`: one flight: the keyframes on `stageClock` are `none` and
    `mapBox(rig's corner, rig, bay box)`, 680 ms over `foldTempo`; phases `stage, leaving, app`.
  - `Open, with the bay flat`: first the beat that makes the clock smaller (377 ms over `foldTempo`, to
    `stageFold`'s stacked box), then the fold with today's beats and `--link-turn` in each frame, then the
    flight from the fold's flat box to the bay. The time board's lower edge is on `stageFold`'s `base` during
    the fold.
  - `a page that goes out of sight while the clock leaves is open at once, and stays open` (Review Focus 2).
  - `a second Open while the first runs does nothing`.
- [ ] **Step 2: Run** `npm test`. Expected: these fail; the rest pass once `app.mjs` passes `entry: 'skip'` by
  default.
- [ ] **Step 3: The layer.** `.stage` is always in the page, above everything (`.entry` and its parts go):
  wall, floor, grain, spill, shade; `.stage__clock` (`role="img"`, FACE's spoken text) with the rig; the badge;
  `.stage__bar`. `data-state="up"`: all of it, and the app's frame is `inert`. `"down"`: nothing is seen and
  nothing takes the pointer. `"fly"` (Task 7): the clock only, and nothing takes the pointer. The stage itself
  has `tabindex="-1"` and gets the focus when it comes up.
- [ ] **Step 4: The bar** (the study's `.stage__bar` and `.chip`): seven backdrop keys with a chip each (OWN
  opens the browser's colour field), Front (Acrylic, Bare: `setFaceFront`), `Full screen` where the API is,
  `Open` (primary); one line: `connState`, `connSub`, the name with its BETA badge, `stageSun`. The bar has
  `data-theme` of the drop's tone. `data-fit` is `barLevel`'s answer from the bar's measured heights: 1 hides
  the keys' names (they stay as spoken names), 2 puts the bar 13 px from the edge, 3 takes the line away. Rest:
  `[data-rest]` clears the bar and the pointer; the frame loop sets `barRest` 3000 ms after the last pointer
  move, key or touch; a touch that wakes the bar does nothing else.
- [ ] **Step 5: Keys, focus, full screen.** As the design's sections "Keys and focus" and "Full screen" say.
  The wake lock uses the way DATALINK has (`navigator.wakeLock.request('screen')`), held only in full screen,
  taken again in `onVis`.
- [ ] **Step 6: `Open`.** `openStage()` is `beginFold` with the stage's names: `go('display')`; without motion
  `jumpToApp()`; phase `'leaving'`; bay stacked: the pause of today, then `flyToBay()`; bay flat: smaller, the
  fold as today, `flyToBay()`. `flyToBay()` is `dockBar` with `flight()` and `mapBox`, the wall, floor and bar
  cleared over the flight, the shade and red light cleared when the clock lifts. After landing the stage is
  `"down"` and the rig lies stacked at rest again.
- [ ] **Step 7: Run** `npm test`. Expected: all pass.
- [ ] **Step 8: Commit**: the tests written again; the layer and its dress; the bar and keys; `Open`.

---

### Task 6: `Clock only`, the stage's pose, the fold both ways

**Files:**
- Modify: `web/index.html` (the bar's pose keys; `Clock only` in `.face__tools`), `web/js/app-controller.js`
- Test: `web/test/moves.test.mjs` (new), `web/test/stage.test.mjs`

**Interfaces:**
- Consumes: Task 5 (`layRig`, `layStage`, `flight`, `flyToBay`, `stageFold`, `mapBox`).
- Produces:
  - `move(fn)` → promise. The one door for every move of the clock. If no move runs, `fn` runs. If a move runs,
    `fn` is kept as the next one (only the last is kept), a running flight is ended at once (`this._flight`
    finished), a running fold goes on to its end, and then the kept one runs.
  - `foldOnStage(toPose)`: the fold at `stageFold`'s size. To flat: today's beats. To stacked: the same beats in
    the opposite order, each with its own time, `entryDate.turn(false)` first. It ends with `layRig` at the
    fold's box of the new pose.
  - `setStagePose(pose)`: smaller (377 ms), `foldOnStage`, larger (377 ms), `layStage()`; kept.
  - `showStage()`: `Clock only`.
  - `refClockOnly`; `renderVals`: `stagePoses`, `onClockOnly`.

- [ ] **Step 1: Write the failing tests** (`moves.test.mjs`, with animation on and stub elements that record
  `animate`, in the way of `face-page.test.mjs`).
  - `move() keeps one move at a time`: a second request during a flight ends the flight and then runs; two
    requests during a fold: the fold ends by itself, then only the last request runs.
  - `Clock only, same pose`: one flight from the bay's box to the stage's rest box; the bay's clock is hidden
    from the first frame; the wall and floor come over the flight; phases `app, arriving, stage`; the focus is
    on the stage; the bar rests 3 s later.
  - `Clock only, poses differ`: flight to `stageFold`'s box of the bay's pose; the fold; larger to rest.
  - `Open from a flat stage to a stacked bay`: smaller, the fold to stacked, the flight.
  - `Open puts the focus on Clock only`.
  - `the stage's pose key`: smaller, fold, larger; `pccweb.stagePose` is kept; a second press during the fold
    does nothing; `--link-turn` is given in each frame of both directions.
  - `without motion each of these is its final state at once`.
  - `Clock only is offered in FACE only`, and does nothing while the clock is not in the bay.
- [ ] **Step 2: Run** `npm test`. Expected: these fail.
- [ ] **Step 3: Implement** in this order: `move`; `foldOnStage` and `setStagePose`; `showStage`; `openStage`
  through `move` and for both stage poses. `Open`, `Clock only` and the pose keys all go through `move()`.
- [ ] **Step 4: Run** `npm test`. Expected: all pass.
- [ ] **Step 5: Commit**, one for each of the three.

---

### Task 7: The clock flies between the bay and the pocket

**Files:**
- Modify: `web/js/app-controller.js` (`go`, `traverseClock`, `foldFacePose`, `foldHdrClock`, `paintEmuFrame`,
  `onVis`, `handleResize`, `renderVals`), `web/css/pcc-components.css` (a seat whose clock is away)
- Test: `web/test/moves.test.mjs`

**Interfaces:**
- Consumes: `move`, `flight`, `layRig`, `mapBox`; Task 3's pocket.
- Produces: `state.pocketHas` (the clock, or the header's rig that plays it, is in the pocket);
  `hdrEmpty: !pocketHas`; `settleClock()`: every seat and the rig as the state says, at once: no transform, no
  hidden seat, the stage `"down"` unless the phase says otherwise.

- [ ] **Step 1: Write the failing tests.**
  - `leaving FACE, same pose`: the rig is laid on the bay's box; one flight of 520 ms with
    `cubic-bezier(.5,.03,.16,1)` to the pocket's box (`mapBox`); the bay's clock is gone with its room; the
    pocket is empty until the landing; then `pocketHas`, and the stage is `"down"`.
  - `entering FACE, same pose`: the rig is laid on the bay's box and flies from the pocket's box to `none`; the
    pocket is empty from the first frame; the bay's clock is hidden until the landing.
  - `the new room takes input while the clock moves`: `rv().section` is the new room before the flight ends, and
    the stage in `"fly"` takes no pointer.
  - `an overtaken flight lands at once`: leave FACE and come back during the flight: the first flight is ended,
    the clock is in the pocket in that frame, and the second flight starts from the pocket.
  - `a room change during a fold in FACE`: the fold ends at once in its final pose, and the flight starts from
    that pose's box.
  - `a room change during the header's fold waits for it`.
  - `no flight where the header has no room` (`hdrAutoHide`), `between two rooms that are not FACE`, and
    `without motion`: the seats are right at once.
  - `the page goes out of sight during a flight` and `the window changes size during a flight` (Review Focus 1
    and 2): `settleClock()`; nothing is hidden, the stage is `"down"`.
  - `the rig's faces are painted only while it shows`.
  - `poses differ`: no flight in this task: the seats are right at once (Task 8 changes this test).
- [ ] **Step 2: Run** `npm test`. Expected: these fail.
- [ ] **Step 3: Implement.** `traverseClock(prev, sec)` measures the source's box and pose before the page is
  drawn again, as today, and then calls `move()` with the flight. The rig is laid at the bay's size (the larger
  one) in both directions. `foldFacePose` gets a way to end at once (`endFaceFold()`), used by `go()` before it
  measures. `foldHdrClock`'s key and the pocket's click go through `move()`. Rule 7: a seat whose clock is away
  shows no shade, red light or mirror.
- [ ] **Step 4: Run** `npm test`. Expected: all pass.
- [ ] **Step 5: Commit.**

---

### Task 8: A room change with a fold

**Files:**
- Modify: `web/js/app-controller.js` (`foldHdrClock`, `sizeHdrBar`, `traverseClock`)
- Test: `web/test/moves.test.mjs`

**Interfaces:**
- Consumes: Task 7.
- Produces: `foldHdrClock(toClosed, journey)`. `journey` is `{ arrive }` (the clock comes by flight in the place
  of the fold's first beat) or `{ leave }` (it goes by flight in the place of the last beat). Both are functions
  that get the box where the header's rig stands under the pocket, and give a promise. With a journey the
  header's kept pose (`hdrPose`, `hdrPoseAuto`) does not change. `sizeHdrBar(forcePose)`.

The header's pose is its own. A journey folds the clock between the bay's pose and the header's, under the
pocket, with the header's rig and the header's beats.

- [ ] **Step 1: Write the failing tests.**
  - `bay flat to a closed pocket`: the header's rig is laid open at the header's open size, held `D` under its
    place (`translateY(D)`, today's `D`), hidden; the rig of the stage flies from the bay to that box; hand-over;
    the fold's beats after the lift play in today's order, each 140 ms earlier than today (the lift's own time
    is gone); the glide home is today's. `hdrPose` stays `'closed'`.
  - `bay stacked to an open pocket`: the header's rig is laid open with both wraps held folded, at the end of
    today's fly-out; the flight lands on the box of its two boards; the unfold and the return are today's.
  - `a closed pocket to a flat bay`: today's fly-out and unfold; in the place of the return, a flight from the
    rig's box under the pocket to the bay. Then the header's rig lies closed again, as the outline.
  - `an open pocket to a stacked bay`: today's lift and fold; in the place of the glide home, a flight from the
    box of the two boards to the bay.
  - In all four: the two clocks agree within 0.5 px at each hand-over; the pocket is `display` on a phone
    while the header's rig plays (`pocketHas`); `--link-turn` is in each frame; without motion the seats are
    right at once.
- [ ] **Step 2: Run** `npm test`. Expected: these fail.
- [ ] **Step 3: Implement.** The fold's own beats, times and geometry do not change. Each end of each branch of
  `foldHdrClock` gets one `if (journey)`.
- [ ] **Step 4: Run** `npm test`. Expected: all pass.
- [ ] **Step 5: Commit.**

---

### Task 9: The whole

- [ ] `web/README.md`: the modules and what the stage is. `kit.html`: every part of the kit, nothing else.
- [ ] `npm test`: all pass. `node build.mjs` if `emcc` or the built firmware is there: no fault.
- [ ] By eye, in a browser, both themes: 1728 × 1000, 1280 × 720, 820 × 1180, 390 × 844, 844 × 390. The stage
  with each backdrop; the bay; the pocket with the clock in and out; every room's rack. Motion is judged by
  Peter in a real browser.
- [ ] A review of the whole branch against the design's "What would make this a failure".
