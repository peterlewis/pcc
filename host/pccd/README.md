# pccd — Precision Clock bridge daemon (macOS + Linux)

One small daemon that owns the Mk IV's serial port and fans it out to everything
that wants it, simultaneously:

- **chrony** gets the clock's PPS over the SOCK refclock protocol
  → your machine becomes a stratum-1 NTP source, disciplined by the clock.
- **PCC (the web app)** gets the raw NMEA/telemetry line stream over a localhost
  WebSocket, with config commands flowing back — no Web Serial picker, no port
  contention, and it works in browsers that have no Web Serial at all (Safari,
  Firefox).
- **/health** endpoint lets the app auto-detect the daemon: when pccd is running,
  PCC's CONNECT button transparently uses the bridge instead of Web Serial.
- **The flight recorder** keeps the record while no tab is open: offset to GPS time,
  the sky (every satellite's az/el/C/N₀ once a minute) and the fix (every 10 s), in
  plain daily files, served back decimated over **/history** for the app's SKY,
  SIGNAL, POSITION and ARCHIVE rooms.
- **/drive** serves the clock's own USB volume (`config.txt`, `SETTINGS.BIN`): the
  daemon finds the mounted CLOCK drive, so the app reads the clock's real config
  with no file picker — in any browser — and writes it back, origin-gated.

Why a daemon and not a Service Worker: the port is exclusive-open (one owner),
and browsers cannot emit UDP/NTP or feed chrony. A native process can do both
and multiplex the browser on top.

## Install (prebuilt, from GitHub Releases)

Each release is a tarball: `pccd` next to a copy of the PCC web app (`pcc-web/`).
Run it and open the local address it prints — the app is served **same-origin**,
so the bridge WebSocket works in **every browser** (Safari and Firefox too), not
just Chromium.

macOS (universal — Apple Silicon + Intel):

    curl -L https://github.com/peterlewis/pcc/releases/latest/download/pccd-macos-universal.tar.gz | tar xz && cd pcc && ./pccd

Linux (static musl — runs on any distro; x86_64 and aarch64):

    curl -L https://github.com/peterlewis/pcc/releases/latest/download/pccd-linux-$(uname -m).tar.gz | tar xz && cd pcc && ./pccd

Then open **http://localhost:4192** and click CONNECT DEVICE.

`pccd` auto-serves the co-located `pcc-web/`. Pass `-w <dir>` to serve a
different app copy, or run the bare binary (no bundle) if you only want the
bridge/chrony feed and will open the hosted app in a Chromium browser.

`SHA256SUMS` is attached to each release, and the macOS program is signed with a
Developer ID. Every binary answers `./pccd -t` with `self-test OK`.

## Which address? (hosted vs local)

Two copies of one app, and the choice is simple:

- **<https://pcc.ptrl.ws>** — the hosted app, for everyone. Simulation, the emulator,
  and a real clock over Web Serial (Chromium). In Chromium it will also use a local
  pccd it can see.
- **<http://localhost:4192>** — the same app, served by *your* pccd. Same-origin with the
  bridge, so it connects in **every** browser (Safari and Firefox included) with no
  local-network permission prompts; the flight-recorder archive, raw-sample feed and
  the clock's drive are all behind it.

**If you run pccd, use the local address.** The hosted page says so itself the moment
it can see a daemon on your machine — a band at the top with OPEN LOCAL APP, and
**ALWAYS OPEN LOCAL** to skip the question next time (it then goes straight there;
DEVICE › CONNECT holds the setting: ASK / ALWAYS OPEN LOCAL / STAY HOSTED). Safari
cannot probe `http://localhost` from an `https` page, so there the band appears when
you try to connect, and ALWAYS goes blind — keep pccd running. Two shortcuts:
**<https://pcc.ptrl.ws/local>** bounces straight to the local app, and `?hosted` on
the hosted URL keeps you there for one visit.

## Updating (v0.4.1+)

Once you're on **v0.4.1 or later**, pccd keeps itself current. The app checks
GitHub and, when a newer pccd exists, shows **UPDATE NOW** in DEVICE → UPDATES.
One click: the running daemon downloads the latest release, checks it, puts it in
place and starts it (the app reconnects on its own). Or from a shell; for the
service that is `sudo /usr/local/pcc/pccd --update`:

    ./pccd --update              # fetch the latest, check it, put it in place; restarts the service that runs it
    ./pccd --version             # print the running version
    ./pccd --self-update-dry     # fetch and check only; change nothing

The download and the checks run beside the daemon: time, the recording and the app
go on until the new files are moved into place. A release is installed only when

- the archive matches `SHA256SUMS`;
- on macOS, the new program carries the release signature, which is checked before
  anything from the archive runs;
- the app and the installer beside it are the ones it was packed with, and no
  other file from the archive is installed;
- it passes its own `-t` self-test and is newer than the running one.

If not, the install stays as it was and the app shows the reason. On Linux there is
no signature: trust rests on HTTPS and GitHub. The program from before stays as
`pccd.bak` until the new one has run for 15 seconds. If the new one does not start,
put the old one back, and the service starts it at its next try:

    sudo mv /usr/local/pcc/pccd.bak /usr/local/pcc/pccd

Only a pccd from a release archive updates itself. Update one that you built, or
that runs with `-w`, with `git pull && make`.

### Tracking the web app between releases

`--update` swaps the whole daemon (binary + bundled app) from a GitHub *release*.
But the **web app** (the UI you open in a browser) also ships to GitHub Pages on
every push — often ahead of the next release. A bundled install can pull those
web-only fixes straight from Pages and serve them from an overlay dir, **without
restarting** (timekeeping never pauses), leaving the bundled app intact as fallback:

    ./pccd --web-refresh         # fetch the latest app from Pages, verify, swap it in
    ./pccd --web-refresh-dry     # fetch + verify only; change nothing

or click **GET THE NEWEST APP** in DEVICE → UPDATES. Integrity: Pages ships an
`app-manifest.sha256` over the deployed tree; pccd re-validates every path, downloads
only changed files, and gates the swap on `shasum -c` — any mismatch refuses. Trust
rests on HTTPS + your own Pages origin (there is no signature), so it is **opt-in**.

To track Pages automatically (a check every 6 h), set `PCCD_WEB_TRACK=1` in the
daemon's environment (LaunchDaemon/systemd `Environment`), optionally with
`PCCD_WEB_BASE=https://<you>.github.io/pcc`. Off by default — a time server
shouldn't reach out to the internet unless asked. Daemon *features* (new endpoints)
still arrive via `--update`; `--web-refresh` only tracks the app. An update and the
installer both remove the overlay, so the app that came with them shows.

**One-time manual step for v0.3 and v0.4.** Those predate a working update path
(v0.3 has no self-update; v0.4's version check couldn't see a `.patch` bump, so it
reports "already-current" for v0.4.1 and refuses it). Install once by hand — plain
run: re-run the `curl … | tar xz` one-liner above; service install: re-run
`sudo ./install-service.sh` from a fresh tarball. Self-update works from v0.4.1 on.

Note (macOS): the program is signed with a Developer ID, but it is not notarized by
Apple. The `curl | tar` pipe avoids the browser quarantine flag; if you download with a
browser instead, run `xattr -dr com.apple.quarantine pcc` once on the extracted folder.

Note (Linux): reading the serial device usually needs membership of the
`dialout` (Debian/Ubuntu) or `uucp` (Arch) group, or a udev rule.

## Run it always-on (macOS LaunchDaemon / Linux systemd)

Each tarball ships an installer that turns pccd into a boot-time service — it
restarts if it dies, serves the app at `http://localhost:4192`, and is ready to
feed chrony as a stratum-1 source:

    curl -L https://github.com/peterlewis/pcc/releases/latest/download/pccd-macos-universal.tar.gz | tar xz
    cd pcc && sudo ./install-service.sh          # Linux: pccd-linux-$(uname -m).tar.gz

It copies the bundle to `/usr/local/pcc`, where every file belongs to root, and installs
a LaunchDaemon (`ws.ptrl.pcc.d`, logs `/var/log/pccd.log`) or a systemd
unit (`pccd.service`, `journalctl -u pccd -f`). The service **updates itself**: UPDATE NOW
puts the new program in the same place. Re-run the installer to upgrade by hand. It keeps
the options and the environment in the service file, so what you add there (`-o`,
`PCCD_WEB_TRACK`) stays. `sudo ./install-service.sh --uninstall` removes it.

The service runs as root, so only root should be able to change its program. pccd checks
this when it starts; if another account can, its log shows the command that puts it right.

Then wire chrony (below) for the stratum-1 feed. On macOS also turn off
**System Settings → General → Date & Time → Set time automatically**.

## Build from source

    make            # clang/gcc; IOKit+CoreFoundation on macOS, no deps on Linux
    make install    # -> /usr/local/bin/pccd
    make -j8 test   # every test, with a stand-in clock (needs python3; about 15 s)

`make` runs the self-test after compiling.

## Run

    ./pccd                          # auto-pick device; feeds the default chrony socket, silent per-sample
    ./pccd -n -v                    # dry-run + verbose: preview offsets, never write to chrony
    ./pccd -d /dev/cu.usbmodemXXXX  # explicit device (macOS)
    ./pccd -d /dev/ttyACM0          # explicit device (Linux)
    ./pccd -s /var/run/chrony.pcc.sock   # explicit chrony SOCK path (this is already the default)

Without `-d`, pccd opens the clock's own port and no other: it goes by the clock's USB IDs
(0483:5741) and leaves other boards alone. Name a port that has other IDs with `-d`.

Flags: `-d <device>` serial device, `-s <path>` chrony SOCK socket path,
`-p <port>` HTTP/WS port (default 4192), `-w <dir>` serve the PCC app from dir
(same-origin, fixes Safari — see below), `-H <dir>` flight-recorder directory
(default: the OS data directory, see below; `off` disables), `-R <days>` recorder
retention (default 365), `-F <days>` full-stream retention (default 30, `0` off), `-o <secs>` fixed offset trim, `-n` dry-run, `-v` verbose,
`-r` raw (bypass the sample prefilter), `-t` self-test, `-T` frame-clock probe
(macOS), `-h` help. `PCCD_DRIVE=<dir>` in the environment points the drive endpoint
at any directory holding a `config.txt` (development without a clock).

The daemon listens on this computer's own addresses only, 127.0.0.1 and `[::1]`, so `localhost`
is pccd whichever of the two a browser asks. It reconnects automatically when the
clock re-enumerates (unplug, reboot, firmware flash). It takes 128 connections at one
time, tabs and requests together: 64 tabs at most, and 32 answers that are being written. A tab
that stops reading is dropped when half a megabyte waits for it; it can connect again. `/health`
has 8 places of its own, so it answers when a program that reads slowly holds every other one.
The log says when a tab or a request found every place in use.

## Timing path — what accuracy to expect

The clock's draft firmware ($PMTXTS with SOF extension, clock4 PR #5) latches
its DWT cycle counter at the true PPS edge *and* at a named USB SOF frame.

- **macOS**: pccd anchors the frame clock to the host clock and computes
  `offset = UTC(edge) − host_wall(edge)` with USB transport jitter removed.
  Since v0.2 the anchor is a **microframe edge-hunt** — spin-reading
  `GetBusMicroFrameNumber` (the 125 µs MFINDEX counter) until it increments
  pins a boundary to within the bracketed width of one call, a few µs; it
  agrees with the driver-supplied `GetBusFrameNumberWithTime` anchor to
  −2…−8 µs on bench hardware (`pccd -T` prints the comparison live).
  Samples log as `[sof]`.
- **Linux**: no userspace API names a SOF frame, so pccd reconstructs the
  anchor by **SOF-clock regression** (v0.3) — the device's SOF counter is
  locked to the host's 1 ms frame clock, so regressing sentence-arrival-time
  against the frame number (both already in `$PMTXTS`) over a sliding window
  recovers host-time-of-frame; the random USB delivery jitter averages out in
  the fit. `PPS = fit(sof_frame) + (dwt_pps−dwt_sof)/f_dwt`. This is the macOS
  correlation in pure userspace — no root, no usbmon, no kernel module. Samples
  log as `[reg]` once the fit is warm (~40 s), `[arr]` (plain arrival stamp)
  before that. A constant delivery-latency bias remains — trim with `-o`. The
  macOS build runs the regression beside the IOKit anchor and prints its error
  vs that hardware truth at exit (`SOF-regression vs IOKit anchor: … jitter …`).

### Sample prefilter (v0.2, both platforms)

Raw per-second offsets carry scatter plus rare large outliers (USB retries,
IRQ preemption). By default pccd conditions the stream before chrony sees it:
samples more than 3 robust-sigma (MAD over the last 64, 5 µs floor) from the
running median are rejected outright, and each 8 accepted samples are sent as
ONE trimmed-mean sample stamped at the group's centre time. Scatter drops
~√8 and chrony stops chasing individual samples. `-r` bypasses the filter
(raw sample-per-second, the v0.1 behaviour); rejects and group emissions show
under `-v`. The filter vectors run in `pccd -t`.

To smooth the tracking further, let chrony average more per update in
chrony.conf, and correct more gently:

    refclock SOCK /var/run/chrony.pcc.sock refid PCC precision 1e-4 poll 6 filter 128
    corrtimeratio 30

## Linux accuracy — considerations (macOS-first, for now)

Development has focused on macOS, where IOKit's `GetBusFrameNumberWithTime`
pairs a SOF frame number with a hardware host timestamp in one call — that is
the whole trick behind the ~±70 µs result. Linux never plumbed its equivalent
kernel primitive (`usb_get_current_frame_number()`) through to userspace: a
[`USBDEVFS_GETFRAMENUM` patch was proposed in 2007](https://www.spinics.net/lists/linux-usb-devel/msg04458.html)
and died unmerged, current
[uapi headers](https://github.com/torvalds/linux/blob/master/include/uapi/linux/usbdevice_fs.h)
carry no frame ioctl, and the URB `start_frame` field is populated for
isochronous transfers only — which CDC ACM doesn't have. Hence today's
arrival-timestamp fallback.

Parity looks reachable regardless. The firmware already emits everything the
host needs (`$PMTXTS` names a SOF frame and gives DWT cycle offsets from it to
the PPS edge); what's missing is host-side frame↔time pairing, and there is a
ladder of ways to approximate it:

| Tier | Mechanism | Expected accuracy | Needs |
|---|---|---|---|
| 0 | **Min-filter / prefilter** — ✅ **shipped (v0.2)**. Delivery latency is one-sided, and chrony's own refclock `filter` is a median that [handles one-sided distributions poorly](https://chrony-users.chrony.tuxfamily.narkive.com/R927UEDz/chrony-configuration-with-gps-direct-phc), so pccd rejects outliers and trims-means upstream of the SOCK feed. | 0.1–1 ms, host-dependent | nothing |
| 2 | **SOF-clock regression** — ✅ **shipped (v0.3)**. Regress arrival-time against the firmware's `sof_frame` (locked to the host's 1 ms frame clock), evaluate at the PPS frame, add the DWT cycle offset. The macOS correlation in pure userspace — no privileges. Turned out to *not* need tier 1 underneath. Graded against the macOS IOKit anchor: **~290 µs jitter** in a 3.5-min window-filling run (fit window only 57% full; expected to improve with a full window and a longer run — not yet re-measured). ~10× better than raw arrival, not parity. usbmon (tier 1) is the lever if tighter is needed. | ~0.3 ms measured; sub-ms | nothing |
| 1 | **usbmon arrival stamping** — the [usbmon binary API](https://docs.kernel.org/usb/usbmon.html) timestamps the bulk completion carrying `$PMTXTS` in the USB core, before cdc_acm/tty/scheduler. Now an *optional refinement*: it cleans the regression's input (less jitter to average out), not a prerequisite. | tightens tier 2 | root, `CONFIG_USB_MON` |
| 3 | **debugfs MFINDEX anchor** (optional) — edge-detect the 125 µs microframe counter via [xHCI debugfs](https://github.com/torvalds/linux/blob/master/drivers/usb/host/xhci-debugfs.c) to pin tier 2's static bias directly; unstable ABI, feature-detect only. | removes tier 2's bias | root + debugfs |
| 4 | **Out-of-tree kernel module** returning an atomic (frame, timestamp) pair — the exact macOS semantic. Only worth it if tiers 2–3 measurably fall short. | µs-class | DKMS |

Working notes for whoever picks this up:

- Naive arrival stamping is wildly host-controller dependent — measured
  [anywhere from ~2 µs to 350 µs to milliseconds](https://digitalnigel.com/wordpress/?p=3449)
  across machines — so measure a given host before assuming the worst; `-o`
  trims the constant part.
- usbmon records use `CLOCK_REALTIME` at µs resolution (the very clock chrony
  is steering — handle steps), and its device nodes are deliberately
  root-only.
- The frame number the device sees in SOF packets and the host's MFINDEX>>3
  may differ by a small fixed offset depending on controller/hub topology —
  calibrate once empirically rather than assuming equality.
- Don't bother adding an ISO endpoint to the firmware just to harvest URB
  `start_frame`, and there is no FTDI-style latency timer to tune on native
  CDC ACM.
- Validate every tier against the macOS SOF result with the same clock before
  claiming a number.

## chrony setup

The minimal line, in `/etc/chrony/chrony.conf` (Linux) or
`/opt/homebrew/etc/chrony.conf` (macOS, Homebrew chrony):

    refclock SOCK /var/run/chrony.pcc.sock refid PCC precision 1e-4

Use `precision 1e-2` on Linux (arrival-mode samples). Start chronyd first (it
creates the socket), then pccd with `-s` pointing at the same path.

For a production stratum-1 server, [`chrony.conf.example`](chrony.conf.example)
in this directory is a complete, commented config: PCC steers alone (`prefer`),
an internet pool provides seamless fallback and a falseticker jury, the LAN is
served (with rate-limiting), and the v0.2 smoothing (`poll 6 filter 128`,
`corrtimeratio 30`) is applied. Copy the parts you need.

**Set the computer's time roughly right first.** A pulse says where a second begins. More
than 0.5 s away it could belong to another second, so pccd does not use it. When that
goes on, the log says so and `/health` shows `far_offset_s`. Set the time once, from an NTP
server or by hand, and the pulses count again.

**Permissions requisite:** chronyd creates the socket root-owned with no write
bit for others, so an unprivileged pccd gets `PERMISSION DENIED` (it prints
this once and keeps retrying). Either

    sudo chmod 666 /var/run/chrony.pcc.sock     # after every chronyd (re)start

or run pccd itself as root. **Beware: every chronyd restart (including config
changes via ChronyControl) recreates the socket root-only**, so the chmod must
be repeated. The durable setup is pccd as a service, which runs as root: see
[Run it always-on](#run-it-always-on-macos-launchdaemon--linux-systemd). Stop any
`./pccd` of your own first, because the serial port has one owner.

Without a writable socket, chrony silently falls back to any
`local stratum N` directive and *looks* synced (refid `7F7F0101`) while
free-running — check `chronyc tracking` shows refid `PCC`, not `7F7F0101`.

`chronyc sources -v` should show `#* PCC` once samples flow.

On macOS, also disable the system's own time sync so it doesn't fight chrony:
System Settings → General → Date & Time → turn off "Set time and date
automatically".

## PCC integration

Nothing to configure. With pccd running, open PCC and press CONNECT — the app
probes `http://127.0.0.1:4192/health` (350 ms budget) and, if the daemon
answers, connects over the WebSocket instead of Web Serial. The daemon injects
a `#PCCD v1 device=<path>` hello so the app can show the real port name.
Multiple tabs can connect at once; commands from any tab go to the clock,
every line from the clock goes to every tab (and to chrony, independently).

### Serving the app locally (`-w`) — the Safari fix

The deployed `https://` site can't reach `http://127.0.0.1` in Safari (and strict
Chromium): mixed content. Chromium exempts localhost so the bridge works there
from the deployed site, but Safari blocks the `/health` fetch outright. The fix
is to let pccd serve the app itself, so it loads over `http://localhost:<port>` —
**same origin** as the bridge, which every browser allows:

    ./pccd -w /path/to/pcc/docs      # docs/ is the built web app (node web/build.mjs)

Then open **http://localhost:4192** (or `http://127.0.0.1:4192`). The app detects
that it's served by pccd and points the bridge at its own origin, so the
WebSocket and `/health` are same-origin — no mixed content, works in Safari,
Firefox, everything. Web Serial is unaffected: in a Chromium browser the app
still offers it as the fallback when no daemon is running. For a service that serves your
checkout, `ws.ptrl.pcc.d.plist` in this directory runs `/usr/local/bin/pccd`
(`sudo make install`) with a `-w` line; set the path in it first.

## config.txt follows the clock's menu

A setting changed with the clock's own buttons is kept in `SETTINGS.BIN`, where `config.txt` cannot
show it. Firmware from November 2026 sends those choices as `config.txt` lines (`$PMCFG`), after
every saved change and whenever `pccd` asks, which it does when the port opens and when the clock's
drive appears. `pccd` then gives each key that value in `config.txt` on the drive:

- a line for the key is rewritten where it stands; a key with no line gets one at the end;
- comments, blank lines and every other key are left exactly as they were;
- a note after the old value (`page_ms = 2000   # how long`) goes to a line of its own above the
  setting: the clock reads all that follows the `=` as the value;
- a set the file already satisfies writes nothing;
- the file as it was is kept in `<history>/config-backups/` (the newest 200 copies stay);
- a comment records it: `# synced 2026-11-12 08:45: 2 settings from the clock's menu (pccd)`. It
  replaces the sync line of before. Another comment that begins `# synced` is left alone.

The clock reads the new file, finds those lines new or changed, and drops its stored choices, so the
file is the one record again. Nothing is written for a set that arrives damaged or out of order.

`--no-config-sync` turns this off. Earlier firmware never sends `$PMCFG` and ignores the request.

## The flight recorder

The daemon is the always-on component, so it keeps the record — whether or not a PCC
tab is open. One file per UTC day (`YYYY-MM-DD.log`), four row types:

    T,<epoch>,<offset_us>,<jitter_us>,<ppm>,<temp_c>                    one per prefilter group (~8 s)
    S,<epoch>,<fix>,<used>,<hdop>,<TKprn:az:el:cn0;...>                 one sky snapshot per 60 s
    P,<epoch>,<lat>,<lon>,<alt_m>,<hdop>,<pdop>,<vdop>,<fixtype>,<used>   one position sample per 10 s, while fixed
    C,<epoch>,<dwt_ticks>,<residual_ns>                                 the clock's own phase, every second

`T` is this host's offset against the clock's PPS: what chrony is fed. `C` is the clock
itself: `dwt_ticks` is the core cycle count over the second minus 80,000,000 (12.5 ns per
tick), the free-running crystal's frequency error that the firmware's ADEV integrates;
`residual_ns` is the disciplined clock's position at the PPS edge, centred and folded
across the 1 ms boundary. SysTick is re-pinned every second, so the residual measures the
discipline loop and the DWT field measures the crystal. `dwt_ticks` is empty across a
gap or on firmware without the DWT fields.

Where it lives (unless `-H` says otherwise), following each OS's place for daemon state:

| | service (root) | run by hand |
|---|---|---|
| macOS | `/Library/Application Support/Precision Clock Companion/pccd/history` | `~/Library/Application Support/Precision Clock Companion/pccd/history` |
| Linux | `/var/lib/pcc/history` (systemd `StateDirectory=pcc`) | `$XDG_STATE_HOME/pcc/history` (`~/.local/state/…`) |

A pccd older than 0.9 kept it in `history/` next to the binary; 0.9 moves those files on
first start. Uninstalling the service leaves the history where it is.

For the service, a folder named with `-H` has to be one that only root can write. pccd follows
no link in it, but it trusts the folder itself.

The recordings say where the clock is, so other accounts cannot open the files. The service's
are for root and the folder's group (`admin` on macOS). Run by hand, they are for your
account alone. Programs on this computer can still ask pccd for the record (`/history`), as
the app does.

Real-only by construction (pccd never sees a simulation); a missing span *is* the
record of the clock being unplugged. Files rotate at UTC midnight. Days older than 7 are
gzipped (`YYYY-MM-DD.log.gz`, by the system `gzip` in a niced background process) and read
back through `gzip -dc`; the last week stays plain, so the app's usual windows read
without decompressing. Files older than `-R` days (default 365) are pruned, but only while
the clock agrees with the computer's date: on a wrong date every file looks old. Budget with a
clock streaming: about 3.4 MB a day plain and 0.7 MB compressed, so a year is roughly
275 MB. `/health` reports what is on disk and the retention window
(`"history":{"from","days","bytes","retain"}`) and the app's ARCHIVE caption states both.

When nothing can be recorded (a full disk, or a folder that pccd may not write in), the log says
so and `/health` gives the reason in `history_error`. The app then records in the browser. The next
line from the clock tries again, so the recording goes on when there is room.

### The full stream

Beside the rows, pccd keeps every line the clock sends and every command written to it, as
received, one file per UTC hour (`stream/YYYY-MM-DDTHH.nmea`):

    1792519798123 $GNRMC,170958.00,A,...
    1792519798530 > pps = on

The stamp is the host's receive time in ms; `>` marks a command. The app's REVIEW replays
this through the same parser as a live connection, so every room shows a past moment as
it showed it live. Closed hours are gzipped; hours older than `-F` days (default 30) are
pruned. `-F 0` records no stream and leaves the hours that are there. About 12 lines a second: 56 MB a day plain, 9 MB compressed, so 30 days is roughly
280 MB. The folder may take 64 MB for each day that it keeps (1.9 GB for 30 days): when a clock
sends far more than that, the oldest hours go first. `/health` reports it as `history.stream`
(`from`, `hours`, `bytes`, `retain`).

### Exports

Every row in a window, streamed, in formats other tools read (default window: the last
24 h; `from`/`to` are epoch seconds):

    curl -OJ 'http://localhost:4192/history?series=phase&format=stable32&from=…&to=…'
    curl -OJ 'http://localhost:4192/history?series=timing&format=chrony'
    curl -OJ 'http://localhost:4192/history?series=pos&format=csv'
    curl -OJ 'http://localhost:4192/history?series=stream&format=nmea&from=…&to=…'

- `series=phase&format=stable32`: `MJD y` per second, `y` = the crystal's fractional
  frequency from the `C` rows. Load into Stable32 as frequency data with time tags.
  Missing seconds are absent rows.
- `series=timing&format=chrony`: chrony's `refclocks.log` layout (refid `PCC`, offset as
  sent to chrony's SOCK refclock, jitter as dispersion) for chrony log tooling.
- `format=csv` with `series=timing|sats|pos|phase`: the raw rows.
- `series=stream&format=nmea`: the full stream as plain NMEA (stamps and commands stripped),
  for RTKLIB, gpsd's `gpsfake`, u-center and the like. Without `format`, `series=stream` returns
  the stream as kept (at most 24 h a request): REVIEW's source.

The app reads it back decimated: **ARCHIVE** (6 h … 30 d, all) from the `timing` and
`sky` series; the SKY plot's trails from `sats`; and, from v0.8, SIGNAL's C/N₀ over
time and the POSITION scatter/DOP/continuity from `sats` and `pos` — so a 6 H or 24 H
window reaches back through the night, tab or no tab. Where the record is younger than
the window the chart says so (`RECORDED: 3.2 H OF 6 H`).

## HTTP endpoints (127.0.0.1:<port> and [::1]:<port>)

Browsers may read these cross-origin only from the app's own origins — the same list the
WebSocket accepts (`https://pcc.ptrl.ws`, `https://peterlewis.github.io`, any loopback
origin). The daemon echoes that `Origin` back in `Access-Control-Allow-Origin`; any other
page gets no CORS grant, so it cannot read the clock's config, the recorded position or
the sky. Same-origin pages and non-browser clients (curl) need no grant. The address must
be this computer's (`localhost`, `127.0.0.1` or `[::1]`, any port); a request to any other
name is refused.

- `GET /health` — liveness + capabilities JSON: `version`, `device`, `serial_open`,
  sample counters, `updatable`, `webrefresh`, `history` and `history_error` (above), `raw` (pre-gate
  samples held), `drive` (where the clock's drive is mounted, or null; `drive_error` says
  why it cannot be read), `far_offset_s` (how far this computer's time is from the clock's
  while pulses are not used for that reason, else null).
- `GET /history?series=timing|sky|sats|pos|phase&from=E&to=E&points=N` — decimated CSV.
  `timing` and `sky` aggregate per bucket (min/max/mean); `sats`, `pos` and `phase` pass
  the first row of each bucket through unchanged. With `format=` it streams an export
  instead (see Exports). `points` ≤ 4000; the window is clamped
  to the retention span.
- `GET /raw[?n=N]` — the in-memory pre-gate offset samples (SIGNAL PATH's real source).
- `GET /drive` — the clock drive: `{"mounted":<path>|null,"files":[{name,size,mtime}]}`.
  `GET /drive?file=config.txt` sends a file from its root (any letter case), with the
  file's time in `X-Mtime` (epoch seconds) and a version of its text in `X-Version`.
  `POST /drive?file=config.txt` puts the body in place of `config.txt`, the only file that
  can be written, and only with an allowed `Origin` (the same list as the WebSocket). With
  `&was=<X-Version>` it answers 409 and writes nothing if the file has changed since you
  read it, for example from the clock's menu. The file as it was goes into
  `<history>/config-backups/`; `"backup":false` in the answer says that it could not. The new
  one is written beside it and swapped in, so the clock never reads half a file. `OPTIONS` answers CORS preflights. The drive is the FAT
  volume on the clock's own USB device, whatever its name; pccd looks for it every 5 s.
  **macOS:** macOS does not let a LaunchDaemon read a removable volume, so `/health`
  reports `"drive":null,"drive_error":"Operation not permitted"` and the app reads the
  drive itself (READ CLOCK DRIVE; Chromium remembers the drive). Optional, if you want
  pccd to serve it: System Settings > Privacy & Security > Full Disk Access > add
  `/usr/local/pcc/pccd`, then `sudo launchctl kickstart -k system/ws.ptrl.pcc.d`. The grant
  lasts across updates, because every release has the same signature.

## Protocol (WebSocket, text frames)

- daemon → client: `#PCCD v1 device=<path>` once, then every serial line as it came. A byte above 127
  goes out as `?`, because a browser ends a connection that brings it a byte that is not text.
- client → daemon: one command per frame, e.g. `nmea = all`; the daemon appends
  CRLF and writes it to the port. Non-printable characters are dropped. The message has to come whole:
  a client that splits one is disconnected, because half a command is another command.
- daemon → client, when a command of that client was not written to the clock (no clock, or its
  port takes no more): `pccd:command not-sent <command>` for the first one, and
  `pccd:command sent-again <n>` when a command of that client is written again, with how many
  were not. One frame for a run of them.

## Releasing (maintainer note)

Push an annotated version tag and CI does the rest — [`.github/workflows/release.yml`](../../.github/workflows/release.yml)
builds the web app once and runs every test ([`test.yml`](../../.github/workflows/test.yml)), then packs that app in all
three tarballs (`dist.sh` per runner) + `SHA256SUMS`, and publishes the GitHub release. A test that fails stops it:

    git tag -a pccd-vX.Y.Z -m 'pccd vX.Y.Z' && git push origin pccd-vX.Y.Z

Release notes come from `host/pccd/RELEASE_NOTES_<version>.md` (e.g. `RELEASE_NOTES_v0.4.md`).
The workflow stops at its start when the tag, `PCCD_VERSION` in `pccd.c` and that file do not
belong together. Ask the same before the tag:

    bash host/pccd/dist.sh agrees pccd-vX.Y.Z

The macOS job stops when it cannot sign (secrets `MACOS_CERT_P12`, `MACOS_CERT_PASSWORD`,
`MACOS_SIGN_ID`), because an installed pccd takes only a signed release. The signature has
to come from the same team as before.

To build the tarballs locally (needs macOS for the universal binary + Docker for
the Linux musl builds), the same recipe runs by hand:

    (cd web && npm ci && npm run build && npm test && npm run test:emulator)   # docs/ — the app the tarballs bundle
    make -C host/pccd -j8 test
    export PCCD_SIGN_ID='Developer ID Application: …'
    bash host/pccd/dist.sh      # → host/pccd/dist/*.tar.gz + SHA256SUMS
    gh release create pccd-vX.Y.Z host/pccd/dist/*.tar.gz host/pccd/dist/SHA256SUMS \
      --title "pccd vX.Y.Z" --notes-file host/pccd/RELEASE_NOTES_vX.Y.Z.md

`bash host/pccd/dist.sh local` packs an archive for this machine alone; the tests use it.
