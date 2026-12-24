# private_test.py: the recordings say where this computer is, so other accounts cannot read them.
# As a service (root) they are for root and the folder's group; run by hand, for that user alone.
# Run: python3 test/private_test.py ./pccd
import os, stat, time
from rig import PCCD, Pccd, check, finish, sentence, wait_for

mode = lambda p: oct(stat.S_IMODE(os.stat(p).st_mode))
DIR, FILE = ("0o750", "0o640") if os.geteuid() == 0 else ("0o700", "0o600")
DAY = time.strftime("%Y-%m-%d", time.gmtime(time.time() - 86400))
OLD = ["2026-01-02.log.gz", DAY + ".log", "stream/%sT04.nmea.gz" % DAY, "config-backups/config-20260103-040506.txt"]


def before(hist):
    """What an older pccd left: open to every account."""
    for sub in ("stream", "config-backups"): os.makedirs(os.path.join(hist, sub))
    for n in OLD + ["notes.txt"]:
        with open(os.path.join(hist, n), "w") as f: f.write("x\n")
        os.chmod(os.path.join(hist, n), 0o644)
    for sub in ("", "stream", "config-backups"): os.chmod(os.path.join(hist, sub), 0o755)


def look(d, given):
    p = lambda n: os.path.join(d.hist, n)
    wait_for(lambda: mode(p("config-backups")) == DIR, 3)
    check("the recordings already there are closed", [mode(p(n)) for n in OLD] == [FILE] * 4, [mode(p(n)) for n in OLD])
    check("their folders are closed", [mode(p("stream")), mode(p("config-backups"))] == [DIR] * 2)
    if given: check("a folder chosen with -H keeps its own mode", mode(p("")) == "0o755", mode(p("")))
    else: check("pccd's own folder is closed", mode(p("")) == DIR, mode(p("")))
    check("a file pccd did not make is left alone", mode(p("notes.txt")) == "0o644", mode(p("notes.txt")))
    # What the running daemon writes: a day file, an hour of the stream, a backup of config.txt.
    wait_for(lambda: b'"mounted":"' in d.get("/drive").body, 7)
    d.pulse(int(time.time())); d.feed(sentence("PMCFG,6,1,page_ms,1750")); d.feed(sentence("PMCFG,6,0,END,1"))
    new = lambda: {os.path.relpath(os.path.join(r, f), d.hist): mode(os.path.join(r, f)) for r, _, fs in os.walk(d.hist) for f in fs if os.path.relpath(os.path.join(r, f), d.hist) not in OLD + ["notes.txt"]}
    wait_for(lambda: len(new()) >= 3, 5); got = new()
    check("new recordings and backups are closed from the start", len(got) == 3 and set(got.values()) == {FILE}, got)
    check("the app still reads them", b"t,dwt_ticks" in d.get("/history?series=phase").body)


print("-- a folder chosen with -H")
with Pccd("-R", "36500", "-F", "3650", hist=before) as d: look(d, True)
print("-- pccd's own folder, from an older pccd")
with Pccd("-R", "36500", "-F", "3650", hist=before, own_folder=True) as d: look(d, False)
print("-- pccd's own folder, new")
beside = os.path.join(os.path.dirname(PCCD), "history"); os.makedirs(beside)      # beside the copy that the tests run
with open(os.path.join(beside, "2026-07-04.log"), "w") as f: f.write("x\n")
with Pccd(own_folder=True) as d:
    d.pulse(int(time.time())); wait_for(lambda: os.path.isdir(d.hist) and len(os.listdir(d.hist)) >= 2, 3)
    got = {n: mode(os.path.join(d.hist, n)) for n in ["."] + os.listdir(d.hist)}
    check("it is closed from the start", len(got) >= 3 and set(got.values()) == {DIR, FILE}, got)
    check("recordings of an old version beside the program move in", "2026-07-04.log" in got and not os.path.exists(beside), got)
finish()
