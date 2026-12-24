<!-- Rename this file to RELEASE_NOTES_v<version>.md before the tag is made. -->
# pccd (next)

## Better

- **A damaged pulse message is not used.** Each `$PMTXTS` line has a checksum, and pccd now checks
  it. A line with a wrong or missing checksum sets no time and gets no row in the recording. The
  tabs and the stream record still get the line as it arrived. The log says so once, and gives the
  count at exit.
