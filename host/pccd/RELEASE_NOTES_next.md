<!-- Rename this file to RELEASE_NOTES_v<version>.md before the tag is made. -->
# pccd (next)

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
- **Config sync keeps your notes.** When pccd writes a menu choice into `config.txt`, a note after
  the old value (`page_ms = 2000   # how long a page shows`) is kept. It goes to a line of its own
  above the setting, because the clock reads all that follows the `=` as the value. A comment of
  yours that begins `# synced` is kept too: only the sync lines that pccd and the clock write are
  replaced. Before, both were removed.
