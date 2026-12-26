# clients_test.py: whatever a client does, pccd goes on answering, reading the clock and obeying a stop.
# Run: python3 test/clients_test.py ./pccd
import os, socket, tempfile, shutil, threading, time
from rig import Pccd, check, finish, pretend, sentence, wait_for

LINE = "GPTXT,01,01,02,%06d " + "x" * 420          # long lines fill a socket sooner

# ---- a WebSocket client that never reads, beside one that does ----
with Pccd() as d:
    good = d.ws(); stuck = d.ws(rcvbuf=4096)
    check("two clients connect", good.status == 101 and stuck.status == 101)
    got = []; done = threading.Event()
    def reader():
        while not done.is_set() and not good.closed: got.extend(good.lines(0.2))
        got.extend(good.lines(0.5))
    t = threading.Thread(target=reader); t.start()
    want = []; worst = 0.0; alive = True; fed = 0
    for i in range(2200):                             # about 1 MB
        l = sentence(LINE % i); want.append(l)
        if not d.feed(l, 2.0): alive = False; break
        fed += len(l)
        if i % 200 == 199:
            ok, s = d.health(1.5); worst = max(worst, s); alive = alive and ok
            if not ok: break
    done.set(); t.join()
    check("/health answers in under 0.5 s with a client that never reads", alive and worst < 0.5, "%d KB fed, worst %.2f s, answered %s" % (fed // 1024, worst, alive))
    lines = [l for l in got if l.startswith("$GPTXT")]
    check("the other client gets every line, whole and in order", lines == want and good.bad == 0, "%d of %d" % (len(lines), len(want)))
    check("the client that never reads is dropped, once", d.log().count("stopped reading") == 1, d.log().count("stopped reading"))
    back = d.ws(); l = sentence("GPTXT,01,01,02,after"); d.feed(l)
    check("it can connect again and gets whole lines", back.status == 101 and l in back.lines(2, until=lambda o: l in o) and back.bad == 0)
    d.feed(sentence("GPTXT,01,01,02,last")); time.sleep(0.05)
    check("a stop request is obeyed in under a second", d.stop(1.0))
    check("...and is not taken for a lost port", "serial lost" not in d.log(), d.log()[-200:])

# ---- tabs that send as fast as they can ----
with Pccd() as d:
    quiet = d.ws(); quiet.lines(0.3); stop = threading.Event(); word = b"pccd:?"
    many = {"empty frames": b"\x81\x80\0\0\0\0", "commands": b"\x81\x81\0\0\0\0x", "lines that pccd does not know": bytes([0x81, 0x80 | len(word), 0, 0, 0, 0]) + word}
    def flood(w, what, take):
        w.s.settimeout(0.2)
        while not stop.is_set():
            try:
                if take:
                    if not w.s.recv(1 << 20): return
                else: w.s.sendall(what * 4096)
            except socket.timeout: pass
            except OSError: return
    for name, what in many.items():
        stop.clear(); ws = [d.ws() for _ in range(16)]; th = [threading.Thread(target=flood, args=(w, what, take)) for w in ws for take in (0, 1)]
        for t in th: t.start()
        time.sleep(0.3); size = os.path.getsize(d.logpath); worst = 0
        for i in range(8):
            l = sentence("GNTXT,%s,%d" % (name, i)); t0 = time.time(); d.feed(l); quiet.lines(4, until=lambda o: l in o); worst = max(worst, time.time() - t0)
        size = os.path.getsize(d.logpath) - size; stop.set()
        for t in th: t.join()
        for w in ws: w.close()
        check("16 tabs that send %s hold no line of the clock up" % name, worst < 0.25, "%.0f ms" % (worst * 1e3))
        check("...and do not fill the log", size < 20000, "%d bytes" % size)
    one = d.ws(); one.lines(0.3); one.s.sendall(many["lines that pccd does not know"] * 500 + b"\x89\x80\0\0\0\0")
    got = one.lines(3, until=lambda o: len(o) == 500)
    check("each of 500 messages at once is answered", got == ["pccd:update error unknown-control"] * 500 and not one.closed, len(got))

# ---- the port is still taken at the start: just after an update, a child of the old program may hold it ----
s = socket.socket(); s.bind(("127.0.0.1", 0)); s.listen(); port = s.getsockname()[1]
with Pccd("-p", str(port), port_dev=False, wait=False) as d:
    d.port = port; time.sleep(0.6); s.close()
    check("a port that is taken for a moment is waited for", wait_for(lambda: d.get("/health", timeout=0.5).status == 200, 2), d.log()[-200:])
    with Pccd("-p", str(port), port_dev=False, wait=False) as e:
        check("one that stays taken is said, and ends it", wait_for(lambda: e.p.poll() == 1, 6) and "cannot listen on 127.0.0.1:%d: " % port in e.log(), e.log()[-200:])

# ---- downloads that nobody reads ----
web = tempfile.mkdtemp(prefix="pccd-web-")
with open(os.path.join(web, "index.html"), "w") as f: f.write("<title>app</title>")
with open(os.path.join(web, "big.bin"), "wb") as f: f.write(b"\0" * (12 << 20))
with open(os.path.join(web, "huge.bin"), "wb") as f: f.truncate(200 << 20)       # more than any system takes for a client that does not read
with Pccd("-w", web, drive={"config.txt": "page_ms = 2000\r\n", "fwt.bin": b"\0" * (3 << 20)}) as d:
    wait_for(lambda: b'"mounted":"' in d.get("/drive").body, 7)
    slow = []
    for path in ("/big.bin", "/drive?file=fwt.bin"):
        s = socket.socket(); s.setsockopt(socket.SOL_SOCKET, socket.SO_RCVBUF, 4096); s.connect(("127.0.0.1", d.port))
        s.sendall(("GET %s HTTP/1.1\r\nHost: 127.0.0.1:%d\r\n\r\n" % (path, d.port)).encode()); slow.append(s)
        time.sleep(0.3); ok, sec = d.health(1.5)
        check("/health answers while nobody reads %s" % path, ok and sec < 0.5, "%.2f s" % sec)
        if not ok: break
    check("a line still arrives", d.feed(sentence(LINE % 1), 1.0))
    for s in slow: s.close()
    if d.health(1.5)[0]:
        r = d.get("/big.bin", timeout=10)
        check("a client that reads gets the whole file", r.status == 200 and len(r.body) == 12 << 20, len(r.body))
        check("the page is answered", d.get("/").body == b"<title>app</title>")
        check("a missing file is a 404", d.get("/none.js").status == 404)
        # ---- many at once, and connections that say nothing ----
        def many(n):
            out = []
            for i in range(n):
                s = socket.socket(); s.settimeout(5)
                try: s.connect(("127.0.0.1", d.port)); out.append(s)
                except OSError: s.close()
            return out
        socks = many(24); ok = 0
        for s in socks:
            try: s.sendall(("GET /index.html HTTP/1.1\r\nHost: 127.0.0.1:%d\r\n\r\n" % d.port).encode())
            except OSError: pass
        for s in socks:
            try: ok += s.recv(12) == b"HTTP/1.1 200"
            except OSError: pass
            s.close()
        check("24 requests at the same moment are all answered", ok == 24, "%d of 24" % ok)
        idle = many(200); t = time.time(); h = wait_for(lambda: d.health(0.5)[0], 2); sec = time.time() - t   # the system holds 128 for pccd: on a busy computer the first try can find that full
        check("200 silent connections do not keep a real request out", h and sec < 1, "%d open, %.2f s, answered %s" % (len(idle), sec, h))
        for s in idle: s.close()

# ---- more downloads than pccd has child processes for, and nobody reads them ----
def ask(d, path, room=None):
    s = socket.socket(); s.settimeout(3)
    if room: s.setsockopt(socket.SOL_SOCKET, socket.SO_RCVBUF, room)
    s.connect(("127.0.0.1", d.port)); s.sendall(("GET %s HTTP/1.1\r\nHost: 127.0.0.1:%d\r\n\r\n" % (path, d.port)).encode()); return s
def status(s):
    try: return int((s.recv(12) or b"HTTP/1.1 0").split()[1])
    except OSError: return None                                                     # no answer in time
with Pccd("-w", web) as d:
    socks = [ask(d, "/huge.bin", 4096) for _ in range(40)]; got = [status(s) for s in socks]
    check("of 40 at once, 32 are answered and 8 are told to try again", (got.count(200), got.count(503)) == (32, 8), got)
    # One program now holds every place for a large answer. The app asks /health to learn that pccd is here.
    asked = [d.get("/health", timeout=1.5).status for _ in range(12)]
    check("/health is answered while every such place is held", asked == [200] * 12, asked)
    check("...and nothing else gets a place meanwhile", d.get("/index.html", timeout=1.5).status == 503)
    check("the log says that the places are all in use", "every place for an answer is in use" in d.log(), d.log()[-300:])
    for s in socks: s.close()
    check("when they have gone there is room again", wait_for(lambda: d.get("/big.bin", timeout=5).status == 200, 5))

# ---- a client that is slow, and a drive that does not answer (the time limits are one second here) ----
hang = os.path.join(web, "hang"); busy = os.path.join(web, "busy")
with Pccd("-w", web, binary=pretend(), env={"PRETEND_HANG": hang, "PRETEND_BUSY": busy}) as d:
    slow = ask(d, "/huge.bin", 4096); part = socket.create_connection(("127.0.0.1", d.port)); part.settimeout(3); part.sendall(b"GET / HTTP/1.1\r\n")
    t = time.time(); check("a request that does not arrive is dropped", status(part) == 0 and time.time() - t < 2, "%.1f s" % (time.time() - t))
    left = wait_for(lambda: not d.children(), 12); n = 0      # each time the system takes a little more for the client, the second begins again
    try:
        while True:
            b = slow.recv(1 << 20)
            if not b: break
            n += len(b)
    except OSError: pass
    check("a client that takes nothing is left", left and 0 < n < 200 << 20, (left, n))
    wait_for(lambda: b'"mounted":"' in d.get("/drive").body, 7)
    open(hang, "w").close(); tab = d.ws()
    socks = [ask(d, "/drive") for _ in range(12)]; time.sleep(0.5)
    check("a drive that does not answer: /health and the page go on", d.health(1.5)[0] and d.get("/").status == 200)
    tab.send("", op=8); t = time.time(); tab.lines(2.0)
    check("...and a tab that leaves is let go, while the drive is waited for", tab.closed and time.time() - t < 1, "%.1f s" % (time.time() - t))
    os.unlink(hang); got = [status(s) for s in socks]
    check("...8 wait for it, and more are told to try again", (got.count(200), got.count(503)) == (8, 4), got)
    check("...and it is there again when it answers", wait_for(lambda: d.get("/drive").status == 200, 5))
    open(busy, "w").close(); s = ask(d, "/drive"); s.settimeout(20); t = time.time(); got = status(s)    # a second of a processor: longer on a busy computer
    check("an answer that would never be ready is given up", got == 0, (got, "%.1f s" % (time.time() - t)))
    os.unlink(busy)

# ---- times that no calendar has ----
with Pccd() as d:
    slow = []
    for s in ("stream", "stream&format=nmea", "timing", "sats", "phase&format=stable32", "pos&format=csv"):
        for a, b in (("1e300", "2e300"), ("9e18", "1"), ("-1e300", "1e300"), ("nan", "inf"), ("1e19", "")):
            t = time.time(); r = d.get("/history?series=%s&from=%s&to=%s" % (s, a, b), timeout=2)
            if not r.status or time.time() - t > 1: slow.append((s, a, b, r.status, "%.1f s" % (time.time() - t)))
    check("a request with a time that no calendar has is answered at once", not slow, slow)
shutil.rmtree(web, ignore_errors=True)

# ---- a chronyd that has stopped reading its socket ----
with Pccd("-r", chrony=True) as d:
    wait_for(lambda: "chrony SOCK connected" in d.log(), 3)
    sent = 0
    for _ in range(10):                                      # until its socket is full: on a busy computer one burst is not enough
        while time.time() % 1 > 0.1: time.sleep(0.005)      # start of a second: the pulses agree with this clock
        t = time.time()
        while time.time() - t < 0.35 and d.pulse(int(t), sent): sent += 1
        if "is not reading" in d.log(): break
    ok, sec = d.health(1.5); said = d.log().count("is not reading")       # before the socket is emptied: then it can be full a second time
    d.chrony.setblocking(False); got = 0
    try:
        while d.chrony.recv(256): got += 1
    except OSError: pass
    check("samples reach chrony", got > 0, got)
    check("a chronyd that stops reading loses samples, and nothing else", ok and sec < 0.5 and sent > got and said == 1 and "reconnecting" not in d.log(), "sent %d, taken %d, said %d times, %.2f s" % (sent, got, said, sec))
finish()
