# PCC refinement: design

23 December 2026. Agreed with Peter from the review of `main` at abeff3e (77 findings).

## Why

PCC looks right and its core is sound: the emulator matches the firmware in all 4,511 comparison
checks. It feels rough because some numbers on screen were never measured, some controls change the
clock more than they say, and the UI kit was started and not finished. The `pccd` service also has
faults that come before all of that, because it runs as root and feeds chrony.

## Goals, in order

1. **`pccd` is safe, and no client can stop it.** Time and recording go on whatever a tab, a page or a
   download does.
2. **The app changes the clock only when asked.** It shows what will change, sends only that, and
   leaves the clock as it found it.
3. **Every number is measured, or a dash.** Each fix has a test. All tests run before every deploy.
4. **One UI kit in every room.** Same margins, widths, readouts, controls and chart frames.
5. **Readable and usable** in the light theme, by keyboard, with a screen reader and on a phone.

## Not goals

- No new rooms or features, except where a finding needs one (the clock's own settings in the editor).
- No change to the visual language: B612, LED red, hairlines, square corners. The kit names it.
- No firmware change. `version.c` stays as it is.

## What would make this a failure

- A setting on Peter's clock changes, or is lost, without a request.
- The time feed or the recording stops while someone uses the app.
- A room moves to the kit and loses a control or a reading.
- A number that looks measured and is not.

## Constraints

- Local branch `refine-2026-12`. Ask before any push, release, `config.txt` write or flash.
- The clock's position never goes into a log, a commit, a test or a page.
- Simulated and real data never mix. Standby, Simulation and Connected stay apart.
- FACE always shows the whole clock. No showcase. The PRECISION panel and the rack colon stay out.
- UI text: Simplified Technical English. A title, at most one short line, and the buttons.
- No file read or large write inside `pccd`'s timing loop.
- One theme-prefixed commit for each change, with its test.

## Approaches

**Order of work.** By risk (chosen): the service, then the clock, then the numbers, then the look. The
other way was room by room, which shows progress sooner but leaves the root service open for longer
and edits each room twice.

**UI kit.** PCC finishes the kit it already has (Peter's decision, 2026-12-23). Astro Nova was the
other candidate. Its free licence covers "internal business purposes" only, leaves out custom theming and
can be withdrawn, and its components are for React and Angular, while PCC is a public app in plain
JavaScript. The cost of our own kit is that we maintain it.

**The kit is golden** (Peter's decision, 2026-12-24). Its measures step by the golden ratio, 1.618, rounded
to whole pixels so that the hairlines stay sharp:

- Space: 3, 5, 8, 13, 21, 34, 55 px.
- Type: 11, 14, 18, 23, 29, 37 px. These are half steps (1.272), because 11 followed by 18 leaves no size
  for running text. Every second size is 1.618 times larger.
- Splits: the main part of a room is 1.618 times as wide as the side part (62 % and 38 %).

The tokens hold these values and no others, the kit's CSS takes every size and gap from the tokens, and a
test checks both. The reference page shows the scales.

**How `pccd` stops waiting for clients.** Three ways were possible:

- *Never block, and hand long answers to a child process* (chosen). Live lines go out without waiting,
  and a client that cannot take them is dropped. Files and drive work use the child process that
  `/history` already uses. Small change, and it follows the rule above.
- *One event loop with an output queue for each client.* No child processes, but every answer has to
  become a state machine. More new code in the part that must not fail.
- *Threads.* Shared state would need locks in a program that has none.

**How the app knows what to send.** The editor starts from the clock's own `config.txt`, keeps that text
as the baseline, and sends the difference. The other way, sending the whole file, is what causes the
surprise today.

**How a number earns its place.** Each readout gets its value from one function that returns a number
or `null`, and `null` is drawn as a dash. The function lives in a module that runs in Node, so a test
can feed it recorded lines. The other way, checking inside each template expression, is how the
invented values got in.

## Left to the builder

File and function names, the test layout, and the size of each commit.

## The plans

1. `2026-12-23-plan-1-pccd.md`: goal 1.
2. `2026-12-23-plan-2-app.md`: goals 2 and 3, and the tests before each deploy.
3. The kit, and goal 5: written when plan 2 is done.
