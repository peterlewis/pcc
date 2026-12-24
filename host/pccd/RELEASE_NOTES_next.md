<!-- Rename this file to RELEASE_NOTES_v<version>.md before the tag is made. -->
# pccd (next)

Time and the recording no longer stop for anything else that pccd does.

Daemons on v0.4.1+ update in place: **DEVICE → UPDATES → UPDATE NOW**.

## Better

- **Nothing holds up the pulses.** A tab that stops reading, a slow answer from the clock's drive,
  a large file, a clean-up of old recordings and an update each run beside the timing loop. Before,
  any of them could stop it for seconds.
- **Every satellite is recorded.** A receiver that uses several systems now shows all of them, and
  the count of satellites in use is right above 12.
- **config.txt is safer to change.** A save from the app keeps the file as it was in
  `<history>/config-backups/`, and is refused if the clock's menu has changed the file since the app
  read it.
- **It says when it cannot record.** With a full disk the log and `/health` (`history_error`) give
  the reason, and the app records in the browser until there is room.
- **It says when the computer's time is too far out.** Pulses more than 0.5 s away are not used. The
  log and `/health` (`far_offset_s`) now say so; set the computer's time once and they count again.

## Safer

Versions up to 0.11.0 had security weaknesses. A web page could read the recordings, which say where
the clock is, and send commands to the clock. Another program on the same computer could replace
`pccd`. This version fixes them, so please update.

- **An update is checked before any of it runs.** On macOS the program must carry the release
  signature, and the app and the installer must be the ones it was packed with.
- **It uses the clock's own port and drive only**, by their USB IDs. Other boards are left alone.
- **It answers this computer's own pages and the hosted app**, and no other site.
- **Other accounts cannot open the recordings**, which say where the clock is. Programs on this
  computer can still ask pccd for them, as the app does.
- **A wrong date deletes nothing.** Old recordings go only while the clock agrees with the
  computer's date, and the charts show every row of a day that began with a wrong one.
- **The installer keeps your options.** Every installed file belongs to root.

## Changed

- A port without the clock's USB IDs (0483:5741) is no longer picked by itself. Name it with `-d`.
- A request must be addressed to `localhost`, `127.0.0.1` or `[::1]`. Other names for this computer
  are refused, so a proxy in front of pccd has to send one of those as `Host`.
- `pccd --update` restarts the service that runs it.
