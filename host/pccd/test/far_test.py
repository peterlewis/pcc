# far_test.py: a computer whose time is far out. pccd does not use the pulses, and says so once.
# Run: python3 test/far_test.py ./pccd
import re, time
from rig import Pccd, check, finish, wait_for


def early():
    """Wait for the start of a second: a pulse message arrives just after the second it names."""
    while time.time() % 1 > 0.25: time.sleep(0.01)
    return int(time.time())


with Pccd() as d:
    health = lambda: d.get("/health").json()
    far = lambda: health().get("far_offset_s", "missing")
    check("nothing is said before a pulse", far() is None, far())
    d.pulse(early()); wait_for(lambda: health()["sent"] == 1, 2)
    check("a pulse that agrees is used", health()["sent"] == 1 and far() is None, health())

    d.pulse(early() + 2, seq=2); time.sleep(0.1)
    check("one odd pulse is no reason to speak", far() is None and " behind " not in d.log(), far())
    for i in range(5): d.pulse(early() + 2, seq=3 + i)
    v = wait_for(far, 2)
    check("2 s behind: /health says how far", isinstance(v, float) and 1.5 < v < 2.05, v)
    said = re.findall(r"time is ([\d.]+) s behind", d.log())
    check("the log says it once", len(said) == 1 and 1.5 < float(said[0]) < 2.05, said)
    h = health()
    check("those pulses are not used", h["sent"] == 1 and h["rejected"] == 6, (h["sent"], h["rejected"]))

    d.pulse(early(), seq=9); wait_for(lambda: far() is None, 2)
    check("once it agrees again, it is over", far() is None and health()["sent"] == 2 and "within 0.5 s again" in d.log(), d.log()[-300:])

    for i in range(4): d.pulse(early() - 3600, seq=20 + i)
    v = wait_for(far, 2)
    check("an hour ahead is said too", isinstance(v, float) and -3600.5 < v < -3599.5 and "3600" in d.log() and "ahead" in d.log(), v)

with Pccd() as d:
    # This computer is a little behind: each pulse falls just before its second here.
    named = []
    for i in range(2):
        while time.time() % 1 < 0.75: time.sleep(0.005)
        named.append(int(time.time()) + 1); d.pulse(named[-1], seq=i + 1); time.sleep(0.3)
    rows = [l.split(",") for l in d.get("/raw").body.decode().split()[1:]]
    check("each pulse is listed under the second it names", [int(r[0]) for r in rows] == named and all(0 < float(r[1]) < 260e3 for r in rows), (rows, named))
finish()
