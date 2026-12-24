# pccd v0.12.0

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
- **A pause no longer bends the time.** Without a USB frame clock (Linux, and the fallback on a Mac)
  pccd estimates where each pulse is from the last five minutes of messages. A few seconds in which
  pccd was held up put that estimate out by up to a third of a second, for five minutes. The estimate
  also lost precision the longer the clock stayed connected: a tenth of a millisecond after 30 days.
  Both are corrected.
- **A step of the computer's clock gives no mixed sample.** chrony steps the clock when it is far
  out. The sample after that could hold pulses from before and after the step.
- **It says when it cannot record.** With a full disk the log and `/health` (`history_error`) give
  the reason, and the app records in the browser until there is room.
- **It says when the computer's time is too far out.** Pulses more than 0.5 s away are not used. The
  log and `/health` (`far_offset_s`) now say so; set the computer's time once and they count again.
- **It uses the clock's own port and drive only**, by their USB IDs. Other boards are left alone.
- **A wrong date deletes nothing.** Old recordings go only while the clock agrees with the
  computer's date, and the charts show every row of a day that began with a wrong one.
- **The installer keeps your options.**

## Security

- **Other web sites are refused.** Only this computer's own pages and the hosted app can read the
  recordings and send commands to the clock. Before, any web page could.
- **Only a checked update can replace `pccd`.** On macOS the program must carry the release
  signature, and the app and the installer must be the ones it was packed with. On Linux there is no
  signature: trust rests on HTTPS and GitHub. Every installed file belongs to root. Before, another
  program on the same computer could replace it.
- **Other accounts cannot open the recordings**, which say where the clock is. Programs on this
  computer can still ask pccd for them, as the app does.
- **pccd follows no link in its own folders.** As a service it is root. A link in the recordings
  folder, the app's folder or the install folder could make it read or write a file somewhere else.
  That took another account that can write in one of these folders.

## Changed

- A port without the clock's USB IDs (0483:5741) is no longer picked by itself. Name it with `-d`.
- A request must be addressed to `localhost`, `127.0.0.1` or `[::1]`. Other names for this computer
  are refused, so a proxy in front of pccd has to send one of those as `Host`.
- `pccd --update` restarts the service that runs it.
- In the recordings folder, `stream` and `config-backups` have to be real folders. A link in their
  place is no longer followed. The folder named with `-H` may still be one.
