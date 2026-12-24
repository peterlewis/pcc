# loopback_test.py: this computer has two addresses for itself, 127.0.0.1 and [::1], and "localhost" is both.
# A browser may ask at [::1] first. pccd listens at both, with the same rules, so no other program can answer there.
# Run: python3 test/loopback_test.py ./pccd
import errno, socket, subprocess
from rig import PCCD, Pccd, check, finish, sentence, wait_for

APP, OTHER = "https://pcc.ptrl.ws", "https://other.example"


def six(port=0, listen=False):
    """A socket at [::1], or None where this computer has no such address (some containers)."""
    s = socket.socket(socket.AF_INET6)
    try:
        s.bind(("::1", port))
        if listen: s.listen()
        return s
    except OSError as e:
        s.close(); return e.errno


said = subprocess.run([PCCD, "-h"], capture_output=True, text=True)
check("the help says that the port is at both addresses", "port on 127.0.0.1 and [::1]" in said.stdout + said.stderr, (said.stdout + said.stderr)[:300])

probe = six()
if isinstance(probe, int):
    with Pccd() as d:
        check("without [::1] on this computer, pccd runs at 127.0.0.1", d.get("/health").status == 200 and "[::1]" in d.log(), d.log()[-300:])
    finish()
probe.close()

with Pccd() as d:
    name = "[::1]:%d" % d.port
    got = [d.get("/health", host=h, six=True).status for h in (name, "localhost:%d" % d.port, "127.0.0.1:%d" % d.port)]
    check("pccd answers at [::1]", got == [200] * 3, got)
    got = [d.get(p, host="other.example", six=True).status for p in ("/health", "/drive", "/")] + [d.ws(host="other.example", six=True).status]
    check("...and refuses another Host there", got == [403] * 4, got)
    check("...and a WebSocket of another site", d.ws(origin=OTHER, six=True).status == 403)
    r = d.get("/drive?file=config.txt", host=name, origin=OTHER, method="POST", body=b"page_ms = 1\r\n", six=True)
    check("...and a write to the clock's drive from another site", r.status == 403, r.status)
    tab = d.ws(origin=APP, host=name, six=True); line = sentence("GNTXT,01,01,02,by the other address")
    d.feed(line)
    check("a tab at [::1] gets the clock's lines", tab.status == 101 and line in tab.lines(3, until=lambda o: line in o))
    tab.send("mode = 4")
    check("...and its commands reach the clock", wait_for(lambda: b"mode = 4\r\n" in d.commands(), 3))
    taken = six(d.port, listen=True)
    check("no other program can listen at [::1] on pccd's port", taken == errno.EADDRINUSE, taken)
    if not isinstance(taken, int): taken.close()

# ---- another program has the place already ----
for _ in range(20):
    held = six(0, listen=True); port = held.getsockname()[1]; four = socket.socket()
    try: four.bind(("127.0.0.1", port)); four.close(); break
    except OSError: four.close(); held.close()
with Pccd("-p", str(port), port_dev=False, wait=False) as d:
    d.port = port
    check("with [::1] taken by another program, pccd still runs at 127.0.0.1", wait_for(lambda: d.get("/health", timeout=0.5).status == 200, 5), d.log()[-300:])
    check("...and the log says who may answer there", "cannot listen on [::1]:%d" % port in d.log(), d.log()[-300:])
    held.close()
    check("...and pccd takes the place when it is free", wait_for(lambda: d.get("/health", timeout=0.5, six=True).status == 200, 12), d.log()[-300:])
finish()
