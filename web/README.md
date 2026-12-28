# PCC Web

The Precision Clock Companion app — source. Built to `../docs/` by CI and served on GitHub Pages. See the [top-level README](../README.md) for what it is and how it's deployed.

> [!NOTE]
> The clock face is the real `clock4` firmware compiled to WebAssembly (see `emu/`), not a re-implementation. Everything renders from the firmware's own display buffers.

## Requirements

- Chromium-based browser (Chrome, Edge, Arc, Brave, Opera) for a direct Web Serial connection — Safari and Firefox don't implement Web Serial, but can still run the emulator, and connect through the local copy of the app that [`pccd`](../host/pccd/README.md) serves at `http://localhost:4192` (the hosted page offers it when it sees a daemon).
- HTTPS or `localhost`.

## Run locally

```bash
bash serve.sh          # http://localhost:8765 — live source, no build step
```

`file://` won't work — the modules need HTTP(S). To produce the deployed static bundle:

```bash
npm ci && npm run build      # → ../docs/ (needs emscripten to compile the firmware)
```

## Test

```bash
npm test                     # the app, with a pretend clock and a pretend pccd
npm run test:emulator        # every suite in emu/, all at once: the compiled firmware against reference values
```

Both need the compiled firmware, so build once first. Every push runs them, together with the tests of [`pccd`](../host/pccd/README.md#build-from-source), before anything is deployed or released ([`test.yml`](../.github/workflows/test.yml)).

## Structure

```
web/
├── index.html          # the UI: a dc-lite template with {{binding}} placeholders
├── kit.html            # the kit: every part of the UI, with its name and its states
├── css/                # base.css (fonts, colours), pcc-tokens.css (sizes), pcc-components.css (the parts)
├── build.mjs           # bundles the app + compiles the firmware WASM → ../docs/
├── kit-check.mjs       # what the build and the tests hold index.html to
├── test/               # the app's tests, with their stand-ins for the clock, pccd and the page
├── local/              # pcc.ptrl.ws/local — bounces to the local copy pccd serves (localhost:4192)
├── emu/                # the firmware emulator
│   ├── firmware/       #   clock4 submodule (@ rollup) — the real C source
│   ├── phase1/         #   emscripten shim (main_wrap.c + HAL stubs) + build.sh + the suites
│   ├── dateboard/      #   the date board: the image that is flashed, in an emulated STM32L010, joined to the time board
│   ├── sim-gps.mjs     #   the virtual GPS of a simulation
│   ├── test.mjs        #   runs every suite
│   ├── clock-fw.mjs    #   compiled WASM (gitignored; built from source)
│   └── date-fw.mjs     #   the date board's image, as a module (gitignored; made by build.sh)
└── js/
    ├── app-controller.js   # the app: state machine, rooms, the rAF drive loop, all bindings
    ├── dc-lite.js          # tiny template/reactive-render runtime
    │                       # The clock on the page
    ├── emu-driver.js       # wraps the WASM firmware + virtual GPS + input shims
    ├── date-board.js       # the date row: what the emulated date board lights
    ├── clockface.js / clockface-svg.js  # the glyphs, and the face that draws the firmware's frames
    ├── clock-parts.js      # the clock in millimetres, from the drawings in the firmware's cad folder
    ├── stage-measures.js   # where the clock stands on the stage and in FACE, and its size
    ├── backdrops.js        # the colours behind the clock on the stage: the sky, the paints, your own
    ├── default-config.js   # the golden config.txt the app + emulator boot from
    │                       # A clock
    ├── serial.js           # the connection: Web Serial, or pccd's WebSocket
    ├── realdev.js          # reads a clock's lines into the session. The simulation's lines go the same way
    ├── clock-session.js / reconnect.js  # is it the same clock as before; when to try again
    ├── nmea.js / ppsts.js / pmext.mjs   # the lines: NMEA, $PMTXTS timing, the other $PM… reports
    ├── clock-commands.js   # what a control on the page sends
    ├── clock-settings.js / settings-editor.js / settings-bin.js  # config.txt, its editor, SETTINGS.BIN
    ├── zones.js            # time zones, by the clock's own rules
    │                       # A simulation
    ├── sim.js / crystals.js / random.js # the session, and its crystals: the same run for the same start
    ├── sat-tracker.js      # live TLE → SGP4-lite satellite positions
    │                       # What the rooms show
    ├── readings.js         # values from the lines: lock, jitter, drift, gaps
    ├── charts.js / review.js / decimate.js  # every chart, and the timeline of a recording
    ├── astro-fw.js         # sun, moon and grid square, with the firmware's formulas
    ├── satpass.js / land.js / horizon.js    # the point under a satellite, coastlines, the skyline
    ├── prefilter.mjs       # pccd's filter in front of chrony
    ├── telemetrylog.js / streamreplay.js    # the browser's recorder; plays a recording back
    ├── store.js            # what the app keeps in the browser. A browser that refuses storage keeps nothing
    ├── datasources.js      # REST values for the date row
    └── datalink/           # Timex Datalink (hidden, WIP)
```

## The kit

Every page is made of the parts in `css/pcc-components.css`. `serve.sh` shows them all at `/kit.html`, in both themes.

- Take a part from the kit. The build stops at a `style` in `index.html`, at a class that the kit does not have, and at a part that no page uses.
- Sizes step by the golden ratio: 3, 5, 8, 13, 21, 34 and 55 px for space; 11, 14, 18, 23, 29 and 37 px for type. Colours are in `css/base.css`, and every text can be read on every surface in both themes. The tests check both.
- A new part goes into `css/pcc-components.css` and onto `kit.html`.
- `data-state` says what a value is, and gives its colour: `live` comes from the clock, `sim` from the simulation, `stale` is old, `absent` is nothing, `warn` and `alert` need a look.
- `aria-pressed`, `aria-checked` and `aria-current` say what is on. The look follows them, so a screen reader hears what the eye sees.

## The clock's three seats

The page shows one clock. It is in one of three seats at a time.

**The stage** is the clock alone, above the whole page. The page opens there. The clock stands on a floor in front of a wall.

- The backdrop is SKY, one of the paints INK, PINE, PLUM, STONE and BLACK, or OWN, a colour that you choose. SKY has the colours of the sky at the time that the page shows, for the place that the page uses. The default place is Greenwich. With no fix, SKY has the colours of INK and says `SKY: NO FIX`.
- The bar has the keys for the backdrop, the pose (Stacked, Flat), the front (Acrylic, Bare), `Full screen` and `Open`. It goes after 3 s without a movement, a key or a touch, and any of these brings it back. It stays while the pointer is on it or the focus is in it.
- `Open` goes to the app. Esc does the same. Enter or Space does it too while no key has the focus. `Clock only`, on FACE, comes back to the stage.
- In full screen the page holds a wake lock, so the display stays on. It gives the lock back when full screen ends. A browser without the Fullscreen API does not show the key.

**The bay** is the seat of the clock on FACE: a wall and a floor in the colours of the theme, let into the page. The keys for the pose and the front, and `Clock only`, are in it. In a narrow room they are in a row under it.

**The pocket** is the seat of the clock in the header, in all other rooms. While the clock is on FACE, the pocket shows its outline, so no part of the header moves. On a phone there is no empty pocket.

**The moves** between the seats are in `js/app-controller.js`. Every move goes through one door, `move()`, and one move plays at a time. A flight is one shift and one scale of the stage's clock, on the layer above the page. Where the two seats have different poses, the move has a fold too. A new request ends a flight at once in its final place, but it waits for a fold. A fold always ends in its final pose. If you open another room during a fold on FACE, the fold ends at once and the clock goes to the pocket. A clock that its room cuts at an edge does not fly when it leaves FACE, with `Clock only`, or after a fold on its way from the header to FACE: it is in its new seat at once. With reduced motion, and in a hidden page, every move is its final state at once.

## Three states

They never mix:

- **Standby**: the computer's time on the clock's face, no measurements.
- **Simulation**: only on request, and labelled. A virtual GPS feeds the real firmware.
- **Connected**: a real Mk IV. The firmware in the page draws its display again from the lines, the settings and the report that the clock sends. What it does not send is a dash.

What the app sends to a clock by itself: requests for a report (`tc_dump`, `adev_dump`, `hdev_dump`), and `nmea`, `pps` and `brightness_report` when those lines do not come. DISCONNECT sets `nmea` and `brightness_report` back, and ends a text or a countdown on the display. `pps` stays on, because the computer's time may depend on it. Everything else is sent by a click, and only SAVE writes to the clock's drive.

## Feedback

[GitHub issues](https://github.com/peterlewis/pcc/issues) — prefix web-specific bugs with `[web]`.
