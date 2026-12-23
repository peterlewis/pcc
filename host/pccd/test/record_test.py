# record_test.py: the recordings. A wrong date on the computer deletes nothing and replaces nothing, and a
# closed file is compressed whole or stays as it is.
# Run: python3 test/record_test.py ./pccd
import gzip, os, time
from rig import Pccd, check, finish, sentence, wait_for

NOW = int(time.time()); D = 86400
day = lambda t: time.strftime("%Y-%m-%d", time.gmtime(t))
hour = lambda t: time.strftime("%Y-%m-%dT%H", time.gmtime(t))
YEARS, TEN, YDAY = NOW - 2000 * D, NOW - 10 * D, NOW - D
H = YDAY - YDAY % 3600                                   # an hour of yesterday, closed
line = lambda t, s: "%d $GNTXT,%s\n" % (t * 1000, s)
ANCIENT = [day(YEARS) + ".log", day(YEARS - D) + ".log.gz", "stream/%s.nmea" % hour(YEARS), "stream/%s.nmea.gz" % hour(YEARS - D)]
twice, cut, done, fresh = (H - 3600 * k for k in range(4))   # four closed hours, each found in another state
gz = lambda t: "stream/%s.nmea.gz" % hour(t)
raw = lambda t: "stream/%s.nmea" % hour(t)


def before(hist):
    os.makedirs(os.path.join(hist, "stream"))
    def put(name, text, z=False):
        with (gzip.open if z else open)(os.path.join(hist, name), "wb") as f: f.write(text.encode())
    for n in ANCIENT: put(n, "x\n", n.endswith(".gz"))
    put(day(TEN) + ".log", "C,%d,5,1.0\n" % TEN); put(day(YDAY) + ".log", "C,%d,6,1.0\n" % YDAY)
    put(gz(twice), line(twice + 1, "first"), True); put(raw(twice), line(twice + 2, "second"))          # the date was wrong: this hour came again
    put(raw(cut), line(cut + 1, "whole") * 500)                                                        # compressing it was cut short
    put(gz(cut), line(cut + 1, "whole") * 500, True); os.truncate(os.path.join(hist, gz(cut)), 40)
    put(gz(done), line(done + 1, "a") + line(done + 2, "b"), True); put(raw(done), line(done + 2, "b"))  # stored, and not yet removed
    put(raw(fresh), line(fresh + 1, "once"))
    put(raw(NOW), line(NOW, "before the restart"))                                                     # this very hour, from the run before


with Pccd(hist=before) as d:
    there = lambda n: os.path.exists(os.path.join(d.hist, n))
    gone = lambda: [n for n in ANCIENT if not there(n) and not there(n + ".gz")]        # compressed is not gone
    read = lambda t: d.get("/history?series=stream&from=%d&to=%d" % (t, t + 3599)).body.decode()
    # At the start a file is opened, so clean-up is due. No pulse yet: the date is not confirmed.
    stored = lambda: not any(there(raw(t)) for t in (twice, cut, done, fresh))
    check("closed hours are compressed at once", wait_for(stored, 8), [t for t in ("twice", "cut", "done", "fresh") if there(raw(globals()[t]))])
    check("the hour that a restart interrupted stays open", there(raw(NOW)) and not there(gz(NOW)))
    d.feed(sentence("GNTXT,after")); hour_now = NOW - NOW % 3600
    check("...and holds what came before and after", wait_for(lambda: "before the restart" in read(hour_now) and "GNTXT,after" in read(hour_now), 3), read(hour_now))
    check("an hour that was stored already keeps both parts", read(twice) == line(twice + 1, "first") + line(twice + 2, "second"), read(twice))
    check("a damaged .gz is replaced by the whole file", read(cut) == line(cut + 1, "whole") * 500, len(read(cut)))
    check("what is stored already is not stored twice", read(done) == line(done + 1, "a") + line(done + 2, "b"), read(done))
    check("a plain hour reads back the same", read(fresh) == line(fresh + 1, "once"), read(fresh))
    check("without a pulse nothing old is removed", not gone() and there(day(TEN) + ".log"), gone())
    # The clock disagrees: this computer's date is wrong.
    for i in range(3): d.pulse(NOW - 400 * D, seq=i)
    d.feed(sentence("GNTXT,hello")); time.sleep(0.7)
    check("while the clock disagrees with the date nothing old is removed", not gone(), gone())
    # The date is right again.
    d.pulse(int(time.time()), seq=9)
    check("once it agrees, clean-up runs", wait_for(lambda: len(gone()) == len(ANCIENT), 5), gone())
    check("a day older than a week is compressed", wait_for(lambda: there(day(TEN) + ".log.gz") and not there(day(TEN) + ".log"), 5))
    check("a day of this week stays plain", there(day(YDAY) + ".log"))
    left = [f for _, _, fs in os.walk(d.hist) for f in fs if f.endswith(".new")]
    check("no unfinished file is left", not left, left)
    got = d.get("/history?series=phase&from=%d&to=%d" % (TEN - 60, TEN + 60)).body.decode()
    check("the compressed day reads back", "%d,5,1.0" % TEN in got, got)
finish()
