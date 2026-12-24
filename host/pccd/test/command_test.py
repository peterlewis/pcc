# command_test.py: a command for the clock, and what the stream record says of it.
# Run: python3 test/command_test.py ./pccd
import time
from rig import Pccd, check, finish, wait_for


def recorded(d, t0):
    """The commands in the stream record, in order."""
    text = d.get("/history?series=stream&from=%d&to=%d" % (t0 - 5, time.time() + 5), timeout=15).body.decode("latin1")
    return [l.split(" ", 2)[2] for l in text.split("\n") if l.split(" ", 2)[1:2] == [">"]]


def processed(tab, name):
    """pccd answers a control line that it does not know. The answer says that it has read every line before it."""
    tab.send("pccd:" + name)
    return any(name in l or "unknown-control" in l for l in tab.lines(20, until=lambda o: any("unknown-control" in l for l in o)))


with Pccd() as d:
    t0 = int(time.time()); tab = d.ws()
    tab.send("mode = 3"); wait_for(lambda: b"mode = 3\r\n" in d.commands(), 3)
    check("a command reaches the clock, and the record has it", "mode = 3" in recorded(d, t0), recorded(d, t0))

    # The clock stops reading: the test takes nothing from the port, and the app goes on with commands.
    before = len(d.commands())
    sent = ["note = %04d %s" % (i, "x" * 80) for i in range(3000)]
    for c in sent: tab.send(c)
    check("pccd read them all", processed(tab, "mark"))
    quiet = d.health()                                                       # and it still answers
    # The clock reads again.
    first = d.commands()[before:]
    tab.send("last = 1"); wait_for(lambda: b"last = 1\r\n" in d.commands(), 5)
    got = d.commands()[before:].decode("latin1").split("\r\n")
    check("the port did not take every command (or this test shows nothing)", 0 < len(first) and len(got) - 2 < len(sent), (len(first), len(got)))
    whole = set(sent) | {"last = 1"}
    odd = [l for l in got[:-1] if l not in whole]
    check("what the clock got is whole commands: no part of one, and no two as one line", not odd and got[-1] == "", odd[:3])
    rec = [c for c in recorded(d, t0) if c.startswith(("note = ", "last = "))]
    check("the record has the commands that the port took, and no other", rec == got[:-1],
          "%d in the record, %d at the clock" % (len(rec), len(got) - 1))
    check("the log says that commands were not sent", "not sent" in d.log(), d.log()[-300:])
    check("pccd answered while the port was full", quiet[0] and quiet[1] < 1.0, quiet)
finish()
