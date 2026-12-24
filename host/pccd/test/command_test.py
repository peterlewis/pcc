# command_test.py: a command for the clock, and what the stream record says of it.
# Run: python3 test/command_test.py ./pccd
import os, time
from rig import Pccd, check, finish, wait_for


def recorded(d, t0):
    """The commands in the stream record, in order."""
    text = d.get("/history?series=stream&from=%d&to=%d" % (t0 - 5, time.time() + 5), timeout=15).body.decode("latin1")
    return [l.split(" ", 2)[2] for l in text.split("\n") if l.split(" ", 2)[1:2] == [">"]]


def processed(tab, name):
    """pccd answers a control line that it does not know. The answer says that it has read every line before it.
    What the tab got up to there, or [] when no answer came."""
    tab.send("pccd:" + name)
    got = tab.lines(20, until=lambda o: any("unknown-control" in l for l in o))
    return got if any("unknown-control" in l for l in got) else []


with Pccd() as d:
    t0 = int(time.time()); tab = d.ws()
    tab.send("mode = 3"); wait_for(lambda: b"mode = 3\r\n" in d.commands(), 3)
    check("a command reaches the clock, and the record has it", "mode = 3" in recorded(d, t0), recorded(d, t0))

    # The clock stops reading: the test takes nothing from the port, and the app goes on with commands.
    before = len(d.commands())
    sent = ["note = %04d %s" % (i, "x" * 80) for i in range(3000)]
    for c in sent: tab.send(c)
    heard = processed(tab, "mark")
    check("pccd read them all", heard)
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
    # The tab is told: the first command that was not written by name, and how many it was when one goes out again.
    # That can be more than one run. A busy Linux moves what the port took out of the way a moment late: the port
    # then refuses, takes some forty commands more, and refuses again, all while the clock reads nothing.
    took = set(got); runs = []                                               # of each run: its first command, how many
    for i, c in enumerate(sent):
        if c in took: continue
        if i and sent[i - 1] not in took: runs[-1][1] += 1
        else: runs.append([c, 1])
    want = [f for c, n in runs for f in ("pccd:command not-sent " + c, "pccd:command sent-again %d" % n)]
    told = [l for l in heard if l.startswith("pccd:command")]
    check("the tab is told of the first command that was not sent, once for each run", runs and told == want[:-1], (told[:5], want[:5]))
    after = [l for l in tab.lines(3, until=lambda o: any("sent-again" in l for l in o)) if l.startswith("pccd:command")]
    check("...and how many it was, when its commands reach the clock again", after == want[-1:], (after[:3], want[-1:], runs[-3:]))

# ---- no clock at all ----
with Pccd(port_dev=False) as d:
    tab = d.ws(); tab.send("mode = 3"); tab.send("mode = 4")
    told = [l for l in processed(tab, "mark") if l.startswith("pccd:command")]
    check("without a clock the tab is told too", told == ["pccd:command not-sent mode = 3"], told)

# ---- pccd's own question for the menu choices, when the port refuses it ----
with Pccd(drive={}) as d:                                                    # the clock's drive is not there yet
    tab = d.ws()
    for i in range(3000): tab.send("note = %04d %s" % (i, "x" * 80))          # the clock stops reading
    check("the port is full", processed(tab, "mark") and "takes no more" in d.log(), d.log()[-300:])
    with open(os.path.join(d.drive, "config.txt"), "w") as f: f.write("page_ms = 2000\r\n")   # the drive comes: pccd asks
    wait_for(lambda: "clock drive mounted" in d.log(), 12)
    waits = wait_for(lambda: "menu choices" in d.log(), 3)                     # ...and the port refuses the question
    check("pccd asks for the menu choices again when the clock reads", wait_for(lambda: b"menu_export = on\r\n" in d.commands(), 6), d.log()[-400:])
    check("the log says that the question waits", waits, d.log()[-400:])
    tab.send("last = 1"); wait_for(lambda: b"last = 1\r\n" in d.commands(), 5)
    check("...and it asks once", d.commands().count(b"menu_export = on\r\n") == 1, d.commands().count(b"menu_export = on\r\n"))
finish()
