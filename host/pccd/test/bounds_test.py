# bounds_test.py: how much the recordings may take. The stream record has a size for each day that it keeps, and
# config-backups a number of copies. The clean-up keeps both: what is over goes, the oldest first.
# Run: python3 test/bounds_test.py ./pccd
import os, time
from rig import Pccd, check, finish, wait_for

while time.time() % 3600 > 3550: time.sleep(1)            # an hour that ends during the test would be closed
NOW = int(time.time()); MB = 1 << 20
hour = lambda t: "stream/%s.nmea.gz" % time.strftime("%Y-%m-%dT%H", time.gmtime(t))
copy = lambda k: "config-backups/config-202601%02d-%06d.txt" % (1 + k // 24, k % 24 * 10000)
MINE = ["config-backups/config-as-it-came.txt", "config-backups/config-20260101-0000.txt", "config-backups/notes.txt"]   # not names that pccd gives
COPIES = 230


def before(hist):
    os.makedirs(os.path.join(hist, "stream")); os.makedirs(os.path.join(hist, "config-backups"))
    for k in range(1, 6):                                 # five closed hours of 20 MB each (the files are holes: they take no disk)
        with open(os.path.join(hist, hour(NOW - 3600 * k)), "wb") as f: f.truncate(20 * MB)
    for n in [copy(k) for k in range(COPIES)] + MINE:
        with open(os.path.join(hist, n), "w") as f: f.write("page_ms = 2000\r\n")


files = lambda d: {os.path.relpath(os.path.join(at, f), d.hist) for at, _, fs in os.walk(d.hist) for f in fs}
with Pccd("-F", "1", hist=before) as d:                  # one day of the stream: 64 MB
    d.feed("$GNTXT,01,01,02,a line opens this hour's file, and so the clean-up is due*00")
    old, new = [hour(NOW - 3600 * k) for k in (5, 4)], [hour(NOW - 3600 * k) for k in (3, 2, 1)]
    check("the stream record is over its size: the oldest hours go", wait_for(lambda: not any(n in files(d) for n in old), 20), sorted(f for f in files(d) if f.startswith("stream/")))
    check("...and no more than that", all(n in files(d) for n in new), sorted(f for f in files(d) if f.startswith("stream/")))
    thinned = wait_for(lambda: len([f for f in files(d) if f.startswith("config-backups/")]) <= 200 + len(MINE), 20)   # the stream goes first: wait for this one too
    left = sorted(f for f in files(d) if f.startswith("config-backups/") and f not in MINE)
    check("config-backups keeps the newest 200 copies", thinned and left == sorted(copy(k) for k in range(COPIES - 200, COPIES)), (len(left), left[:2]))
    check("a file there that pccd did not name stays", all(n in files(d) for n in MINE), [n for n in MINE if n not in files(d)])
    check("the log says what went", wait_for(lambda: "stream record" in d.log() and "config-backups" in d.log(), 20), d.log()[-400:])
finish()
