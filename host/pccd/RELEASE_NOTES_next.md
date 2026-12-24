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
