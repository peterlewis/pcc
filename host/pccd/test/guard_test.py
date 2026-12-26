# guard_test.py: what reaches pccd from outside is not taken on trust: a date from the clock, a link or a pipe in
# one of its own folders, a row in a recording, the name of a port, a page that asks again and again.
# As a service pccd is root, so a link that it follows lets whoever made the link choose the file.
# Run: python3 test/guard_test.py ./pccd
import json, os, pty, shutil, tempfile, time
from rig import PCCD, Pccd, check, finish, sentence, wait_for

while time.time() % 3600 > 3480: time.sleep(1)            # the hour, and so the day, stays the same during the test
NOW = int(time.time()); D = 86400; YDAY = NOW - D; H = YDAY - YDAY % 3600      # H: an hour of yesterday, closed
day = lambda t: time.strftime("%Y-%m-%d", time.gmtime(t))
hour = lambda t: time.strftime("%Y-%m-%dT%H", time.gmtime(t))
OUT = tempfile.mkdtemp(prefix="pccd-guard-")              # a place that is not pccd's
MINE = "not for pccd\n"


def outside(name, text=MINE):
    p = os.path.join(OUT, name)
    with open(p, "w") as f: f.write(text)
    return p


def text(p):
    with open(p) as f: return f.read()


def lines(d, seconds=1.4):
    """The clock goes on sending for a while: the stream's file is written about once a second."""
    end = time.time() + seconds; i = 0
    while time.time() < end: d.pulse(int(time.time()), seq=i); d.feed(sentence("GNTXT,line %d" % i)); i += 1; time.sleep(0.1)


# ---- a date from the clock that no calendar has ----
with Pccd() as d:
    d.pulse(NOW)
    for e in (40000000000000000, 9223372036854775807, 99999999999, 4102444800, 5):      # the last three: the years 5138, 2100 and 1970
        d.feed(sentence("PMTXTS,2,%d,0,79990,79999,0,60,25.0,3" % e))
    d.pulse(int(time.time()), seq=3); time.sleep(0.4)
    names = sorted(n for n in os.listdir(d.hist) if n != "stream")
    check("a pulse with a date that cannot be right gets no file", names == [day(NOW) + ".log"], names)
    check("...and pccd goes on", d.health()[0])

# ---- a link where pccd writes ----
def planted(hist):
    os.makedirs(os.path.join(hist, "stream"))
    os.symlink(outside("day"), os.path.join(hist, day(NOW) + ".log"))
    os.symlink(outside("hour"), os.path.join(hist, "stream", hour(NOW) + ".nmea"))
with Pccd(hist=planted) as d:
    lines(d)
    check("a link in place of today's file is not written through", text(os.path.join(OUT, "day")) == MINE, text(os.path.join(OUT, "day"))[:200])
    check("a link in place of this hour's file is not written through", text(os.path.join(OUT, "hour")) == MINE, text(os.path.join(OUT, "hour"))[:200])
    said = d.get("/health").json().get("history_error")
    check("...and pccd says that it cannot record", bool(said), said)

def swapped(hist):
    for name in ("stream", "config-backups"):
        os.makedirs(os.path.join(OUT, name)); os.symlink(os.path.join(OUT, name), os.path.join(hist, name))
    for t in THEIRS:
        with open(os.path.join(OUT, "stream", t), "w") as f: f.write("0 $GNTXT,theirs\n")
THEIRS = sorted(hour(t) + ".nmea" for t in (H, NOW - 40 * D))          # there: a closed hour, and one past its 30 days
with Pccd(hist=swapped) as d:
    wait_for(lambda: d.get("/drive").json()["mounted"], 7); lines(d)
    r = d.get("/drive?file=config.txt", method="POST", origin="http://localhost:%d" % d.port, body=b"page_ms = 3000\r\n", timeout=8)
    wait_for(lambda: sorted(os.listdir(os.path.join(OUT, "stream"))) != THEIRS, 3)                  # a clean-up there would have had its turn
    check("a link in place of the stream's folder: nothing is written, compressed or removed where it points", sorted(os.listdir(os.path.join(OUT, "stream"))) == THEIRS, os.listdir(os.path.join(OUT, "stream")))
    check("a link in place of the backups' folder: nothing is written where it points", r.status == 200 and os.listdir(os.path.join(OUT, "config-backups")) == [], (r.status, os.listdir(os.path.join(OUT, "config-backups"))))
    check("...and the save says that the old file is not kept", r.status == 200 and r.json().get("backup") is False, r.body)

def piped(hist): os.mkfifo(os.path.join(hist, day(NOW) + ".log"))
with Pccd(hist=piped) as d:
    d.pulse(int(time.time()))
    check("a pipe in place of today's file does not hold pccd", d.health(timeout=2)[0])

# ---- a link where pccd reads ----
def linked(hist):
    os.makedirs(os.path.join(hist, "stream"))
    os.symlink(outside("old-hour", "%d $SECRET\n" % (H * 1000)), os.path.join(hist, "stream", hour(H) + ".nmea"))
    os.symlink(outside("old-day", "C,%d,7,1.0\n" % YDAY), os.path.join(hist, day(YDAY) + ".log"))
    with open(os.path.join(hist, "stream", hour(H - 3600) + ".nmea"), "w") as f: f.write("%d $GNTXT,real\n" % ((H - 3600) * 1000))
with Pccd(hist=linked) as d:
    stream = os.path.join(d.hist, "stream")
    wait_for(lambda: os.path.exists(os.path.join(stream, hour(H - 3600) + ".nmea.gz")), 40)      # the clean-up has had its turn
    got = d.get("/history?series=stream&from=%d&to=%d" % (H - 3600, H + 3599)).body.decode()
    check("a closed hour is read back", "GNTXT,real" in got, got)
    check("a link in place of a closed hour is not read", "SECRET" not in got, got)
    check("...and not compressed into the folder", not os.path.exists(os.path.join(stream, hour(H) + ".nmea.gz")), sorted(os.listdir(stream)))
    got = d.get("/history?series=phase&from=%d&to=%d" % (YDAY - 60, YDAY + 60)).body.decode()
    check("a link in place of a day is not read", "7,1.0" not in got, got)
    check("what the links point to stays as it is", "SECRET" in text(os.path.join(OUT, "old-hour")) and text(os.path.join(OUT, "old-day")).startswith("C,"))

# ---- the day files from the folder beside the program, where pccd kept them before 0.9 ----
prog = os.path.join(OUT, "prog"); old = os.path.join(prog, "history"); os.makedirs(old)
shutil.copy(PCCD, os.path.join(prog, "pccd"))
with open(os.path.join(old, day(YDAY - D) + ".log"), "w") as f: f.write("C,%d,5,1.0\n" % (YDAY - D))
os.symlink(outside("moved-day", "C,%d,7,1.0\n" % YDAY), os.path.join(old, day(YDAY) + ".log"))
with Pccd(own_folder=True, binary=os.path.join(prog, "pccd")) as d:
    check("a day file from the old place is moved", wait_for(lambda: os.path.exists(os.path.join(d.hist, day(YDAY - D) + ".log")), 3), d.log()[-300:])
    check("a link among them is not moved", not os.path.lexists(os.path.join(d.hist, day(YDAY) + ".log")), sorted(os.listdir(d.hist)))

# ---- a link in the app's folder ----
web = tempfile.mkdtemp(prefix="pccd-web-"); os.makedirs(os.path.join(web, "sub")); os.makedirs(os.path.join(OUT, "private"))
for p, t in ((os.path.join(web, "index.html"), "<title>app</title>"), (os.path.join(web, "sub", "in.txt"), "inside"), (os.path.join(OUT, "private", "key.txt"), "secret")):
    with open(p, "w") as f: f.write(t)
os.symlink(os.path.join(OUT, "private"), os.path.join(web, "x")); os.symlink(os.path.join(OUT, "private", "key.txt"), os.path.join(web, "k.txt"))
os.symlink(web, os.path.join(OUT, "web-link"))
for how, root in (("", web), (", itself reached through a link", os.path.join(OUT, "web-link"))):
    with Pccd("-w", root) as d:
        got = [d.get(p).body for p in ("/", "/sub/in.txt")]
        check("the app's folder%s: its files are served" % how, got == [b"<title>app</title>", b"inside"], got)
        r = d.get("/x/key.txt")
        check("...a folder link that leads out of it is not followed", r.status == 404 and b"secret" not in r.body, (r.status, r.body[:60]))
        r = d.get("/k.txt")
        check("...and a file link is not followed", r.status == 404 and b"secret" not in r.body, (r.status, r.body[:60]))
shutil.rmtree(web, ignore_errors=True)

# ---- a row in a recording without a time ----
def rows(hist):
    with open(os.path.join(hist, day(NOW) + ".log"), "w") as f:
        f.write("T,nan,1,1,1,1\nS,nan,1,5,1.0,GP1:10:20:30\nP,nan,51.4779,-0.0015,40,1,1,1,3,5\nC,nan,5,1.0\nT,-nan,1,1,1,1\nT,%d,2.5,1,1,1\n" % (NOW - 5))
with Pccd(hist=rows) as d:
    ask = ["series=" + s for s in ("timing", "sky", "sats", "pos", "phase", "timing&format=csv", "timing&format=chrony", "pos&format=csv", "phase&format=csv", "phase&format=stable32")]
    got = {q: d.get("/history?%s&from=%d&to=%d" % (q, NOW - 600, NOW + 600)) for q in ask}
    bad = {q: (r.status, r.body[:120]) for q, r in got.items() if r.status != 200 or b"nan" in r.body.lower()}
    check("a row without a time is in no answer", not bad, bad)
    check("...and the rows with one are", b"2.5" in got["series=timing&format=csv"].body, got["series=timing&format=csv"].body[:200])

# ---- a port with a quote in its name ----
master, slave = pty.openpty(); odd = os.path.join(OUT, 'tty"x\\y'); os.symlink(os.ttyname(slave), odd)
with Pccd("-d", odd, port_dev=None) as d:
    r = d.get("/health")
    try: dev = json.loads(r.body).get("device")
    except ValueError: dev = None
    check("/health stays JSON, with the port's name as it is", dev == odd, r.body[:200])
os.close(master); os.close(slave)

# ---- a page of another site that asks again and again ----
with Pccd() as d:
    got = {d.get("/drive?file=config.txt", method="POST", origin="https://other.example", body=b"page_ms = 1\r\n").status for i in range(40)}
    n = d.log().count("other.example")
    check("a page that is refused again and again gets one line in the log", got == {403} and n == 1, (got, n, d.log()[-300:]))

# ---- a line from the clock that was damaged on its way: a browser closes a connection that brings it a byte that is not text ----
with Pccd() as d:
    w = d.ws(); w.lines(0.2); d.feed("$GNG\xe9A,dam\xffaged*00"); d.feed(sentence("GNTXT,after"))
    got = w.lines(2, until=lambda o: len(o) > 1)
    check("a damaged byte from the clock reaches a tab as '?'", got == ["$GNG?A,dam?aged*00", sentence("GNTXT,after")], got)

# ---- a command in two frames ----
frame = lambda first, text: bytes([first, 0x80 | len(text), 0, 0, 0, 0]) + text
with Pccd() as d:
    n = len(d.commands()); w = d.ws(); w.lines(0.2)
    w.s.sendall(frame(0x01, b"page_ms = 2") + frame(0x80, b"000")); w.lines(0.5)
    check("a part of a command is not sent to the clock", b"page_ms" not in d.commands()[n:] and w.closed, (d.commands()[n:], w.closed))

# ---- a body whose length is not a number, and a time before there were recordings ----
with Pccd() as d:
    wait_for(lambda: b'"mounted":"' in d.get("/drive").body, 7); cfg = os.path.join(d.drive, "config.txt")
    ask = lambda n: d.request("POST /drive?file=config.txt HTTP/1.1\r\nHost: 127.0.0.1:%d\r\nOrigin: http://127.0.0.1:%d\r\nContent-Length: %s\r\n\r\n" % (d.port, d.port, n), body=b"x = 1").status
    got = {n: ask(n) for n in ("five", "", "-5", "5x", "0x5", "0" * 30 + "5", "99999999999999999999")}
    check("a length that is not a number saves nothing", set(got.values()) == {413} and text(cfg) == "page_ms = 2000\n", (got, text(cfg)))
    check("...and one that is saves the text", ask("5") == 200 and text(cfg) == "x = 1", text(cfg))
    r = d.get("/history?to=-1e19"); check("a time before 1970 has no history", r.status == 404 and d.health()[0], (r.status, r.body[:60]))

shutil.rmtree(OUT, ignore_errors=True)
finish()
