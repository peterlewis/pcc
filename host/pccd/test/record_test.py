# record_test.py: the recordings. A wrong date on the computer deletes nothing, replaces nothing and hides nothing,
# and a closed file is compressed whole or stays as it is. When nothing can be recorded, pccd says so.
# Run: python3 test/record_test.py ./pccd
import fcntl, gzip, os, re, tempfile, threading, time
from rig import Pccd, check, finish, pretend, sentence, wait_for

while time.time() % 3600 > 3550: time.sleep(1)            # an hour that ends during the test would be closed
NOW = int(time.time()); D = 86400
day = lambda t: time.strftime("%Y-%m-%d", time.gmtime(t))
hour = lambda t: time.strftime("%Y-%m-%dT%H", time.gmtime(t))
YEARS, TEN, YDAY = NOW - 2000 * D, NOW - 10 * D, NOW - D
H = YDAY - YDAY % 3600                                   # an hour of yesterday, closed
line = lambda t, s: "%d $GNTXT,%s\n" % (t * 1000, s)
KEPT = ["stream/%s.nmea.gz" % hour(NOW - 29 * D), day(NOW - 364 * D) + ".log.gz"]                       # on this side of 30 and 365 days
ANCIENT = ["stream/%s.nmea.gz" % hour(NOW - 31 * D), day(NOW - 366 * D) + ".log.gz", day(YEARS) + ".log", day(YEARS - D) + ".log.gz", "stream/%s.nmea" % hour(YEARS), "stream/%s.nmea.gz" % hour(YEARS - D)]
twice, cut, done, fresh = (H - 3600 * k for k in range(4))   # four closed hours, each found in another state
gz = lambda t: "stream/%s.nmea.gz" % hour(t)
raw = lambda t: "stream/%s.nmea" % hour(t)


def before(hist):
    os.makedirs(os.path.join(hist, "stream"))
    def put(name, text, z=False):
        with (gzip.open if z else open)(os.path.join(hist, name), "wb") as f: f.write(text.encode())
    for n in ANCIENT + KEPT: put(n, "x\n", n.endswith(".gz"))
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
    check("closed hours are compressed at once", wait_for(stored, 40), [t for t in ("twice", "cut", "done", "fresh") if there(raw(globals()[t]))])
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
    check("once it agrees, clean-up runs", wait_for(lambda: len(gone()) == len(ANCIENT), 40), gone())
    check("what is not past its time stays: 30 days of the stream, 365 of the rest", all(map(there, KEPT)), [n for n in KEPT if not there(n)])
    check("a day older than a week is compressed", wait_for(lambda: there(day(TEN) + ".log.gz") and not there(day(TEN) + ".log"), 40))
    check("a day of this week stays plain", there(day(YDAY) + ".log"))
    left = [f for _, _, fs in os.walk(d.hist) for f in fs if f.endswith(".new")]
    check("no unfinished file is left", not left, left)
    got = d.get("/history?series=phase&from=%d&to=%d" % (TEN - 60, TEN + 60)).body.decode()
    check("the compressed day reads back", "%d,5,1.0" % TEN in got, got)


def month(hist):
    os.makedirs(os.path.join(hist, "stream"))
    for n in ["stream/%s.nmea.gz" % hour(NOW - 3600 * k) for k in range(2, 28 * 24, 9)] + [day(NOW - D * k) + ".log.gz" for k in range(1, 360, 5)]:
        with gzip.open(os.path.join(hist, n), "wb") as f: f.write(b"x\n")
files = lambda d: {os.path.relpath(os.path.join(at, f), d.hist) for at, _, fs in os.walk(d.hist) for f in fs}
bare = lambda names: {n[:-3] if n.endswith(".gz") else n for n in names}
removed = lambda had, d: sorted(bare(had) - bare(files(d)))                          # compressed is not removed

# ---- the full stream is switched off: what there is of it stays ----
with Pccd("-F", "0", hist=before) as d:
    d.pulse(int(time.time()))
    check("-F 0: the days are cleaned up", wait_for(lambda: day(YEARS) + ".log" not in files(d) and day(TEN) + ".log.gz" in files(d), 40))
    time.sleep(0.3); gone = removed([n for n in ANCIENT + KEPT if n.startswith("stream/")], d)
    check("...and no hour of the stream is removed", not gone, gone)

# ---- the computer's date jumps while pccd runs, and the clock is fine ----
shift = os.path.join(tempfile.mkdtemp(prefix="pccd-test-"), "date")
def set_date(seconds):
    with open(shift + ".new", "w") as f: f.write(str(seconds))
    os.replace(shift + ".new", shift)
set_date(0)
with Pccd(hist=month, binary=pretend(), env={"PRETEND_DATE": shift}) as d:
    fed = 0; tab = d.ws()
    def second(n=1, pulse=True):
        global fed
        for _ in range(n):
            if pulse: d.pulse(int(time.time()))
            for _ in range(11): d.feed(sentence("GNTXT,line %s" % ("right" if pulse else "wrong"))); time.sleep(0.03); fed += pulse
        end = sentence("GNTXT,read %.6f" % time.time()); d.feed(end); tab.lines(9, until=lambda o: end in o)     # a busy computer: pccd reads it all before the date changes
    second(2); had = files(d)
    check("a month of recordings", len(had) > 140, len(had))
    for days in (40, 400, -40):
        second(); set_date(days * D)                     # between two pulses
        second(pulse=False); d.pulse(int(time.time())); second(pulse=False); time.sleep(0.2)
        check("the date jumps by %d days: no recording is removed" % days, not removed(had, d), removed(had, d)[:3])
        check("...and the hour that it left is not taken for a closed one: the date may come back", raw(int(time.time())) in files(d) and gz(int(time.time())) not in files(d))
        set_date(0); second(2)
        check("...nor when it is right again", not removed(had, d), removed(had, d)[:3])
    def kept():
        n = 0
        for f in files(d):
            if f.startswith("stream/"):
                with (gzip.open if f.endswith(".gz") else open)(os.path.join(d.hist, f), "rb") as g: n += g.read().count(b"line right")
        return n
    time.sleep(1.1); d.feed(sentence("GNTXT,line right")); fed += 1                    # written out once a second, when a line comes
    check("every line of the hour that the jumps interrupted is there", wait_for(lambda: kept() == fed, 9), (kept(), fed))
    os.unlink(os.path.join(d.hist, raw(int(time.time())))); time.sleep(1.1); second(2); time.sleep(1.1); second()
    check("an hour's file is taken away while it is written: a new one begins", raw(int(time.time())) in files(d) and kept() >= 11, kept())

# ---- a day that began two hours ahead, until the date was set right ----
DAY = NOW - NOW % D - 2 * D; AT = DAY + 8 * 3600
def ahead(hist):
    row = lambda t: "P,%d,51.4779000,-0.0015000,46.0,0.90,1.50,1.20,3,9\nS,%d,1,9,0.90,GP05:45:100:41\nT,%d,1.0,1.0,18.4,24.0\nC,%d,5,1.0\n" % (t, t, t, t)
    with open(os.path.join(hist, day(DAY) + ".log"), "w") as f:
        for t in [*range(AT + 7200, AT + 7320, 30), *range(AT + 120, AT + 6 * 3600, 30)]: f.write(row(t))
with Pccd(hist=ahead) as d:
    holes = {}
    for s in ("pos", "sats", "phase", "sky", "timing"):
        ts = [int(r.split(",")[0]) for r in d.get("/history?series=%s&from=%d&to=%d&points=300" % (s, AT, AT + 6 * 3600)).body.decode().splitlines()[1:]]
        holes[s] = max((b - a for a, b in zip([AT, *ts], [*ts, AT + 6 * 3600])), default=0)
        if ts != sorted(set(ts)): holes[s] = "not in the order of time"
    check("a day that began with a wrong date: every row after it is there", all(type(h) is int and h <= 130 for h in holes.values()), holes)

# ---- nothing can be written ----
full = os.path.join(os.path.dirname(shift), "full")
def long_files(hist):                                    # the day's file is longer than the hour's, and both than the log
    os.makedirs(os.path.join(hist, "stream"))
    for name, kb in ((day(NOW) + ".log", 600), (raw(NOW), 300)):
        with open(os.path.join(hist, name), "w") as f: f.write("x\n" * 512 * kb)
with Pccd(hist=long_files, binary=pretend(), env={"PRETEND_FULL": full}) as d:
    says = lambda: d.get("/health").json().get("history_error"); pulses = lambda: (lambda h: h["sent"] + h["rejected"])(d.get("/health").json()); n = 0
    def lines(seconds, least=0):                             # a pause can take three times as long on a busy computer
        global n
        end, enough = time.time() + seconds, n + least
        while time.time() < end or n < enough: n += 1; d.pulse(int(time.time()), seq=n); d.feed(sentence("GNTXT,line %d" % n)); time.sleep(0.05)
    lines(1.3); check("while there is room nothing is said", says() is None and "recording" not in d.log(), (says(), d.log()[-300:]))
    had = pulses(); room = os.path.getsize(os.path.join(d.hist, raw(int(time.time())))) + 40
    with open(full + ".new", "w") as f: f.write(str(room))
    os.replace(full + ".new", full); lines(2.4, 40)
    check("a disk without room: /health says why nothing is recorded", says() and "too large" in says().lower(), says())
    check("...and the log says it, once", d.log().count("the recording cannot be written") == 1, d.log()[-400:])
    check("...while the pulses go on", pulses() - had > 20 and d.health()[1] < 0.5, pulses() - had)
    os.unlink(full); start = n; lines(3.6, 60)
    check("room again: it goes on, and says that", wait_for(lambda: says() is None, 2) and d.log().count("the recording is written again") == 1, (says(), d.log()[-400:]))
    got = "".join(open(os.path.join(d.hist, f)).read() for f in files(d) if f.startswith("stream/")).splitlines(); there = {l[14:] for l in got}
    missing = [i for i in range(start + 1, n - 25) if sentence("GNTXT,line %d" % i) not in there]
    check("...with every line from then on", n - start > 40 and not missing, (start, n, missing[:3]))
    check("...and none begins inside the one that was cut", not [l for l in got if re.search(r".\d{13} [$>]", l)], [l for l in got if re.search(r".\d{13} [$>]", l)][:2])
def closed(folder):
    def make(hist): os.makedirs(os.path.join(hist, "stream")); os.chmod(os.path.join(hist, folder), 0o500)
    return make
for what, folder, args in (("the folder", "", ["-F", "0"]), ("the stream's folder", "stream", [])) if os.geteuid() else ():      # root writes anywhere
    with Pccd(*args, hist=closed(folder)) as d:
        for i in range(8): d.pulse(int(time.time()), seq=i); time.sleep(0.05)
        h = wait_for(lambda: d.get("/health").json().get("history_error"), 2)
        check("pccd may not write in %s: said as well" % what, h and "denied" in h.lower(), h)
        os.chmod(os.path.join(d.hist, folder), 0o700)

# ---- today's file is removed while pccd runs ----
while time.time() % 86400 > 86380: time.sleep(1)
with Pccd() as d:
    today = os.path.join(d.hist, day(int(time.time())) + ".log")
    for i in range(3): d.pulse(int(time.time()), seq=i); time.sleep(0.05)
    had = wait_for(lambda: os.path.exists(today), 2); os.remove(today)
    for i in range(3, 9): d.pulse(int(time.time()), seq=i); time.sleep(0.05)
    def rows():
        try:
            with open(today) as f: return f.read().count("C,")
        except OSError: return 0
    check("today's file was removed: the next row begins it again", had and wait_for(rows, 2), (had, rows()))

# ---- a closed hour is written again while it is compressed: the date came back just then ----
def grows(hist):
    global writer, wrote, stop
    os.makedirs(os.path.join(hist, "stream")); path = os.path.join(hist, raw(fresh)); wrote = 0; stop = False
    with open(path, "w") as f: f.write(line(fresh, "x" * 60) * 60000)
    def write():                                             # as pccd does it: into the open file, and into a new one when that is gone
        global wrote
        f = open(path, "a")
        while not stop:
            if not os.fstat(f.fileno()).st_nlink: f.close(); f = open(path, "a")
            f.write(line(fresh + 1, "again %d" % wrote)); f.flush(); wrote += 1; time.sleep(0.001)
        f.close()
    writer = threading.Thread(target=write); writer.start()
with Pccd(hist=grows) as d:
    d.pulse(int(time.time())); time.sleep(2.5); stop = True; writer.join()
    def again():
        n = 0
        for name in (raw(fresh), gz(fresh)):
            if name in files(d):
                with (gzip.open if name.endswith(".gz") else open)(os.path.join(d.hist, name), "rb") as f: n += f.read().count(b"again")
        return n
    check("an hour that is written again while it is compressed loses no line", again() == wrote, (again(), wrote))

# ---- a clean-up that still runs, of the program before an update or a restart, has the files to itself ----
def held(hist):
    global lock
    before(hist); lock = os.open(hist, os.O_RDONLY); fcntl.flock(lock, fcntl.LOCK_EX)
with Pccd(hist=held) as d:
    d.pulse(int(time.time())); time.sleep(0.8)
    check("one clean-up at a time", all(n in files(d) for n in [raw(t) for t in (twice, cut, done, fresh)] + ANCIENT))
    os.close(lock)
    check("...and the next one waits a moment for its turn", wait_for(lambda: raw(fresh) not in files(d) and gz(fresh) in files(d), 40))
finish()
