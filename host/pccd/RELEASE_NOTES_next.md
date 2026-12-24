<!-- Rename this file to RELEASE_NOTES_v<version>.md before the tag is made. -->
# pccd (next)

The faults that the review before v0.12.0 left for later.

## Better

- **A damaged pulse message is not used.** Each `$PMTXTS` line has a checksum, and pccd now checks
  it. A line with a wrong or missing checksum sets no time and gets no row in the recording. The
  tabs and the stream record still get the line as it arrived. The log says so once, and gives the
  count at exit.
- **One odd second of the clock's counter changes nothing.** pccd learns how fast the clock's
  cycle counter runs, and uses that rate to place each pulse between two USB frames. Before, one
  reading far from the rate (a pulse that came early, or the first one after a long gap) was mixed
  into it, and the pulses were placed wrong by tens of microseconds for about half a minute. Now a
  reading more than 100 ppm from the learned rate is not used, and another rate replaces the learned
  one only after it held for 8 seconds. The log says when that happens.
- **The stream record has the commands that the clock's port took.** Before, a command was put in
  the record first and written after, so a clock that had stopped reading gave a record of commands
  that never went out. A command is now recorded when the port has all of it. One that the port
  took in part is completed before the next command. Before, the clock read the part and the next
  command as one line. A command that the port refuses is not sent later; the log says when that
  starts, and how many it was.
- **The app is told when a command did not reach the clock.** pccd tells the tab that sent it: the
  first command by name, and how many it was when its commands are written again. The app shows
  both in the log on DEVICE. Before, only pccd's own log had it. This holds too when pccd has no
  clock.
- **Config sync asks again.** pccd asks the clock for its menu choices when the port opens and when
  the clock's drive comes. Before, a question that the clock's port refused was not asked again,
  and `config.txt` got those choices only after the next change in the menu. Now the question goes
  out when the port takes commands again. The log says when it waits.
- **Config sync keeps your notes.** When pccd writes a menu choice into `config.txt`, a note after
  the old value (`page_ms = 2000   # how long a page shows`) is kept. It goes to a line of its own
  above the setting, because the clock reads all that follows the `=` as the value. A comment of
  yours that begins `# synced` is kept too: only the sync lines that pccd and the clock write are
  replaced. Before, both were removed.
- **The recordings have a size.** The stream record may take 64 MB for each day that it keeps
  (`-F`, so 1.9 GB for 30 days; 0.3 GB is usual). `config-backups` keeps the newest 200 copies of
  `config.txt`. What is over goes, the oldest first, and the log says so. Before, a clock that sent
  far more lines than usual could fill the disk, and no copy of `config.txt` was ever removed. A
  file of your own in `config-backups` is left alone.
- **`/health` answers when every other place is held.** pccd writes 32 answers at one time. A
  program that takes its downloads slowly could hold all 32, and the app then showed pccd as gone.
  `/health` now has 8 places of its own, which no client can hold. The log says when a request or
  a tab found every place in use.

## In the app

- **The sky history belongs to one clock.** The history of the sky that the browser keeps is marked
  with the clock that it came from, and is shown for that clock only. Before, the history of one
  clock could show under another. History from before this version has no mark and is not shown;
  the chart fills again from pccd's recording.
- **CONNECT right after DISCONNECT connects.** Before, a click in the first third of a second did
  nothing.
- **One lost answer from pccd changes nothing.** The app asks every 15 s if pccd is there. Before,
  one answer that got lost made the app forget pccd until the next question. Now it asks once more
  a second later, and only two misses in a row say that pccd is gone.

## Security

- **`localhost` is pccd at both of its addresses.** pccd now listens on `[::1]` as well as on
  `127.0.0.1`, with the same rules for both. Before, another program on this computer could listen
  on `[::1]` at pccd's port and answer a browser that asked for `http://localhost:4192` there. If
  another program has that place when pccd starts, the log says so, and pccd takes the place when
  it is free.

## Changed

- A `$PMTXTS` line must carry its checksum. Every firmware that sends the line does.
- With `-F` set to many days, the stream record can lose its oldest hours before that many days
  are over, when it is larger than 64 MB for each day.
- In `config-backups`, copies beyond the newest 200 are removed at the next clean-up.
- pccd writes 40 answers at one time, of which 8 are for `/health` only. Before: 32.
- After the port opens, the first pulse that is placed by USB frames comes one second later: the
  rate of the clock's counter is taken from two readings that agree.
