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
├── css/                # base.css + pcc-tokens.css (inlined at build; light/dark via CSS vars)
├── build.mjs           # bundles the app + compiles the firmware WASM → ../docs/
├── test/               # the app's tests, with their stand-ins for the clock, pccd and the page
├── local/              # pcc.ptrl.ws/local — bounces to the local copy pccd serves (localhost:4192)
├── emu/                # the firmware emulator
│   ├── firmware/       #   clock4 submodule (@ rollup) — the real C source
│   ├── phase1/         #   emscripten shim (main_wrap.c + HAL stubs) + build.sh + the suites
│   ├── test.mjs        #   runs every suite
│   └── clock-fw.mjs    #   compiled WASM (gitignored; built from source)
└── js/
    ├── app-controller.js   # the app: state machine, rooms, the rAF drive loop, all bindings
    ├── dc-lite.js          # tiny template/reactive-render runtime
    ├── clockface.js /-svg.js  # the two clock-face renderers (canvas + SVG), fed device frames
    ├── emu-driver.js       # wraps the WASM firmware + virtual GPS + input shims
    ├── sim-gps (emu/) / sim.js  # virtual GPS + the simulation session/state
    ├── realdev.js          # bridges a real Mk IV (Web Serial) into the same session state
    ├── serial.js / nmea.js / ppsts.js  # Web Serial, NMEA parsers, $PMTXTS timing
    ├── charts.js           # every SKY/TIMING chart (polar, globe, map, phase, drift, …)
    ├── sat-tracker.js / satpass.js  # live TLE → SGP4-lite sat positions
    ├── default-config.js   # the golden config.txt the app + emulator boot from
    ├── review.js / decimate.js  # the recorded-data scrub timeline
    ├── telemetrylog.js / skytrailstore  # opt-in persistence
    └── datasources.js / datalink/  # REST date-row sources; Timex Datalink (hidden, WIP)
```

## Three states

They never mix:

- **Standby**: the computer's time on the clock's face, no measurements.
- **Simulation**: only on request, and labelled. A virtual GPS feeds the real firmware.
- **Connected**: a real Mk IV. What was not measured is a dash.

What the app sends to a clock by itself: requests for a report (`tc_dump`, `adev_dump`, `hdev_dump`), and `nmea`, `pps` and `brightness_report` when those lines do not come. DISCONNECT sets `nmea` and `brightness_report` back, and ends a text or a countdown on the display. `pps` stays on, because the computer's time may depend on it. Everything else is sent by a click, and only SAVE writes to the clock's drive.

## Feedback

[GitHub issues](https://github.com/peterlewis/pcc/issues) — prefix web-specific bugs with `[web]`.
