# pulse_test.py: the pulse message ($PMTXTS). pccd uses one only when it arrived whole.
# Run: python3 test/pulse_test.py ./pccd
import os, time
from rig import Pccd, check, finish, sentence, wait_for


def early():
    """Wait for the start of a second: a pulse message arrives just after the second it names."""
    while time.time() % 1 > 0.25: time.sleep(0.01)
    return int(time.time())


def damaged(body, how):
    good = sentence(body)
    if how == "sum": return good[:-2] + "%02X" % (int(good[-2:], 16) ^ 0x10)
    if how == "digit": return good.replace(",79990,", ",79980,")           # one character changed on the way
    if how == "cut": return good[:-3]                                       # the end is missing
    return good + "0"                                                       # something more after the sum


with Pccd() as d:
    health = lambda: d.get("/health").json()
    tab = d.ws(); t = early()
    body = "PMTXTS,%d,%d,0,79990,79999,0,60,25.0,3"
    bad = [damaged(body % (i + 1, t), how) for i, how in enumerate(("sum", "digit", "cut", "more"))]
    for l in bad: d.feed(l)
    d.feed(damaged(body % (5, t + 400 * 86400), "sum"))                     # and one that names another year
    good = sentence(body % (6, t)); d.feed(good)
    wait_for(lambda: health()["sent"] >= 1, 2); h = health()
    check("a pulse message with a wrong checksum is no pulse", (h["sent"], h["rejected"]) == (1, 0), (h["sent"], h["rejected"]))
    check("the log says so, once", d.log().count("checksum") == 1, d.log()[-300:])
    got = tab.lines(1, until=lambda o: good in o)
    check("the tabs get every line as it came", all(l in got for l in bad + [good]), got)
    day = os.path.join(d.hist, time.strftime("%Y-%m-%d", time.gmtime(t)) + ".log")
    rows = [l for l in open(day).read().split("\n") if l.startswith("C,")] if os.path.exists(day) else []
    check("only the whole one gets a row in the recording", len(rows) == 1 and rows[0].startswith("C,%d," % t), rows)
    stream = d.get("/history?series=stream&from=%d&to=%d" % (t - 5, t + 5)).body.decode()
    check("the stream record keeps the damaged ones too", all(l in stream for l in bad), stream[-400:])
finish()
