# pccd v0.12.2

Faults that turned up when pccd and the app were fed damaged and random input, and a simulated clock
that shows what the real one shows.

Daemons on v0.4.1+ update in place: **DEVICE → UPDATES → UPDATE NOW**.

## Better

- **Many busy tabs do not hold the clock up.** Each tab gets a share of pccd's time. Before, 16 tabs
  that sent without a pause could delay a line of the clock by 4 seconds.
- **A damaged byte does not disconnect the app.** pccd sends it to the tabs as `?`. The stream record
  keeps the line as it came.
- **Half a command is not sent to the clock.** Before, a command that came in two parts set the value
  in the first part.
- **`config.txt` is saved only when the length of the text is known.** Before, a request with a damaged
  length saved an empty file. The old text was in `config-backups`.

## In the app

- **A computer that wakes from sleep keeps its connection.** Before, the app went to STANDBY.
- **The simulated clock is right in every time zone.** Before, it was wrong by the computer's offset
  from UTC: five hours in New York, one hour in London in summer.
- **The simulated clock shows what the real one shows.** This is for the moment the date changes, the
  plus of UTC OFFSET, the display test, the coin cell, a fixed position in `config.txt`, the digits that
  go out without GPS, and the times of a button that is held.
- **Odd values in `config.txt` are read as the clock reads them:** a word for the brightness, a date that
  is not in the calendar, half a position. This follows the clock4 firmware of 26 December 2026. Older
  firmware reads some of them in another way.
- **A GPS line with a damaged start sets no position and no time.**
- **The browser's own log keeps the session that is open.** CLEAR now removes the ended sessions too,
  with the position that each one holds, and also those that an earlier CLEAR left.
- **The app starts in a browser that refuses storage,** as with cookies blocked. Nothing is kept after
  the visit.
- **REWIND goes on where it was** after the tab was hidden.
- **+1 MONTH and +1 YEAR stay in the month that they name.** Before, a month after 31 January was
  3 March.

## Security

- **On Linux, a mount with a very long name is not taken for the clock's drive.** Before, someone who
  could make mounts on the same computer could give pccd a folder of their choice as the drive.

## Changed

- A command has to come in one WebSocket message that is not split. A tab that splits one is
  disconnected. Browsers do not split a message this short.
- `POST /drive?file=config.txt` needs a `Content-Length` that is a plain number.
- `/history` refuses a time before 1970.
