# rig.py: a stand-in clock and a running pccd, shared by the tests.
# The clock is a pseudo-terminal, its drive and the recordings are temporary folders, and the port is a
# free one, so no test opens the real clock, its drive or port 4192.
import atexit, fcntl, json, os, pty, select, shutil, signal, socket, struct, subprocess, sys, tempfile, threading, time

# The tests run a copy in a folder of its own. pccd also looks beside its program, and moves the recordings of an
# old version that it finds there: run from host/pccd, a test would take them and delete them with its own folder.
_bin = tempfile.mkdtemp(prefix="pccd-test-bin-"); atexit.register(shutil.rmtree, _bin, ignore_errors=True)
PCCD = shutil.copy2(os.path.abspath(sys.argv[1] if len(sys.argv) > 1 else "./pccd"), _bin)
_results = []


def pretend():
    """A copy of pccd that a test can give a wrong date and a bad drive (pretend.h). Its limits are one second: a
    client that is slow or says nothing, an answer that keeps a processor busy, a recording that failed once."""
    out, here = os.path.join(_bin, "pccd-pretend"), os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    if not os.path.exists(out):
        libs = ["-framework", "IOKit", "-framework", "CoreFoundation"] if sys.platform == "darwin" else ["-lm"]
        r = subprocess.run([os.environ.get("CC", "cc"), "-O1", "-DREADER_S=1", "-DREQUEST_S=1", "-DANSWER_S=1", "-DREC_S=1", "-include", os.path.join(here, "test/pretend.h"),
                            "-o", out, os.path.join(here, "pccd.c"), *libs], stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
        if r.returncode: print(r.stdout.decode()[-2000:]); sys.exit("FAIL  pretend.h does not compile into pccd.c")
    return out


def check(name, ok, detail=""):
    _results.append(bool(ok))
    print(("PASS  " if ok else "FAIL  ") + name + (("   [" + str(detail) + "]") if detail != "" and not ok else ""), flush=True)
    return bool(ok)


def finish():
    bad = _results.count(False)
    print("\nALL PASS (%d)" % len(_results) if _results and not bad else "\n%d FAIL of %d" % (bad, len(_results)), flush=True)
    sys.exit(1 if bad or not _results else 0)


def sentence(body):
    c = 0
    for ch in body.encode(): c ^= ch
    return "$%s*%02X" % (body, c)


def free_port():
    s = socket.socket(); s.bind(("127.0.0.1", 0)); p = s.getsockname()[1]; s.close(); return p


def wait_for(fn, seconds=5.0, step=0.02):
    end = time.time() + seconds
    while time.time() < end:
        v = fn()
        if v: return v
        time.sleep(step)
    return fn()


class Reply:
    def __init__(self, raw):
        head, _, self.body = raw.partition(b"\r\n\r\n")
        lines = head.decode("latin1").split("\r\n")
        self.first = lines[0] if lines and lines[0] else ""
        parts = self.first.split(" ")
        self.status = int(parts[1]) if len(parts) > 1 and parts[1].isdigit() else 0
        self.headers = {k.strip().lower(): v.strip() for k, _, v in (l.partition(":") for l in lines[1:])}

    def json(self): return json.loads(self.body)


class WS:
    """One WebSocket client. .status is the handshake's answer; .lines() reads whole text frames."""
    def __init__(self, port, path="/", host=None, origin=None, rcvbuf=None, headers=None, six=False):
        self.s = socket.socket(socket.AF_INET6 if six else socket.AF_INET)
        if rcvbuf: self.s.setsockopt(socket.SOL_SOCKET, socket.SO_RCVBUF, rcvbuf)
        self.s.settimeout(3); self.buf = b""; self.closed = False; self.bad = 0
        try: self.s.connect(("::1" if six else "127.0.0.1", port))
        except OSError: self.closed = True; self.reply = Reply(b""); self.status = 0; return      # nobody listens there
        h = headers if headers is not None else {"Upgrade": "websocket", "Connection": "Upgrade",
            "Sec-WebSocket-Key": "dGhlIHNhbXBsZSBub25jZQ==", "Sec-WebSocket-Version": "13"}
        req = "GET %s HTTP/1.1\r\n" % path + ("Host: %s\r\n" % (host or "127.0.0.1:%d" % port) if host != "" else "")
        req += "".join("%s: %s\r\n" % kv for kv in h.items()) + ("Origin: %s\r\n" % origin if origin else "")
        self.s.sendall((req + "\r\n").encode())
        raw = b""
        try:
            while b"\r\n\r\n" not in raw:
                d = self.s.recv(1)
                if not d: break
                raw += d
        except OSError: pass
        self.reply = Reply(raw); self.status = self.reply.status

    def send(self, text, op=1):
        b = text.encode() if isinstance(text, str) else text
        m = b"\x11\x22\x33\x44"; n = len(b)
        head = bytes([0x80 | op]) + (bytes([0x80 | n]) if n < 126 else bytes([0x80 | 126]) + struct.pack(">H", n))
        self.s.sendall(head + m + bytes(c ^ m[i & 3] for i, c in enumerate(b)))

    def lines(self, seconds=0.5, until=None):
        out = []; end = time.time() + seconds
        while time.time() < end and not self.closed:
            while True:
                b = self.buf
                if len(b) < 2: break
                n = b[1] & 0x7F; off = 2
                if n == 126:
                    if len(b) < 4: break
                    n = struct.unpack(">H", b[2:4])[0]; off = 4
                if b[0] not in (0x81, 0x88, 0x8A) or n == 127: self.bad += 1; self.closed = True; return out
                if len(b) < off + n: break
                if b[0] == 0x81: out.append(b[off:off + n].decode("latin1"))
                self.buf = b[off + n:]
                if until and until(out): return out
            r, _, _ = select.select([self.s], [], [], max(0, min(0.1, end - time.time())))
            if r:
                try: d = self.s.recv(65536)
                except OSError: d = b""
                if not d: self.closed = True
                self.buf += d
        return out

    def close(self): self.s.close()


class Pccd:
    """A running pccd with its stand-in clock. Use as a context manager. port_dev=False: a clock that is not there.
    None: pccd looks for one on USB, so it takes a real one."""
    def __init__(self, *args, env=None, drive=None, hist=None, port_dev=True, binary=None, wait=True, chrony=False, own_folder=False, own_group=False):
        self.work = tempfile.mkdtemp(prefix="pccd-test-")
        self.drive = os.path.join(self.work, "CLOCK"); self.hist = os.path.join(self.work, "hist")
        env = dict(env or {})
        if own_folder:          # no -H: the place pccd picks itself, inside this folder
            env.update(HOME=self.work, STATE_DIRECTORY=self.work, XDG_STATE_HOME="")
            self.hist = os.path.join(self.work, "Library/Application Support/Precision Clock Companion/pccd/history" if sys.platform == "darwin" else "history")
            if sys.platform == "darwin" and os.geteuid() == 0: sys.exit("not as root on a Mac: that is the real folder")
        os.makedirs(self.drive)
        if hist or not own_folder: os.makedirs(self.hist)
        for name, text in (drive if drive is not None else {"config.txt": "page_ms = 2000\r\n"}).items():
            with open(os.path.join(self.drive, name), "wb") as f: f.write(text.encode() if isinstance(text, str) else text)
        if hist: hist(self.hist)
        self.master, self.slave = pty.openpty()
        fcntl.fcntl(self.master, fcntl.F_SETFL, fcntl.fcntl(self.master, fcntl.F_GETFL) | os.O_NONBLOCK)
        self.port = free_port(); self.heard = b""; self.lock = threading.Lock()
        self.logpath = os.path.join(self.work, "log")
        # The chrony socket is always this folder's own: a test never reaches the real one.
        self.sock = os.path.join(self.work, "chrony.sock"); self.chrony = None
        if chrony: self.chrony = socket.socket(socket.AF_UNIX, socket.SOCK_DGRAM); self.chrony.bind(self.sock)
        cmd = [binary or PCCD, "-p", str(self.port), "-s", self.sock] + ([] if own_folder else ["-H", self.hist]) + ([] if chrony else ["-n"])
        cmd += ([] if port_dev is None else ["-d", os.ttyname(self.slave) if port_dev else os.path.join(self.work, "no-clock")]) + list(args)
        self.p = subprocess.Popen(cmd, env={**os.environ, "PCCD_DRIVE": self.drive, **env}, stdout=open(self.logpath, "wb"), stderr=subprocess.STDOUT, start_new_session=own_group)
        if wait:
            wait_for(lambda: self.get("/health", timeout=0.5).status == 200, 5)
            if port_dev: wait_for(lambda: b"pps = on" in self.commands(), 4)     # the port is open

    def __enter__(self): return self
    def __exit__(self, *a): self.close()

    def log(self):
        with open(self.logpath, "rb") as f: return f.read().decode("utf-8", "replace")

    def _drain(self):
        try:
            while True:
                d = os.read(self.master, 4096)
                if not d: break
                self.heard += d
        except OSError: pass

    def commands(self):
        """What pccd has written to the clock so far."""
        with self.lock: self._drain(); return self.heard

    def feed(self, line, seconds=5.0):
        """One line from the clock. False when pccd stopped reading."""
        b = (line + "\r\n").encode("latin1"); end = time.time() + seconds
        with self.lock:
            while b:
                _, w, _ = select.select([], [self.master], [], 0.05)
                if w:
                    try: b = b[os.write(self.master, b):]
                    except BlockingIOError: time.sleep(0.001)
                self._drain()
                if b and time.time() > end: return False
        return True

    def pulse(self, epoch, seq=1, flags=3, temp=25.0, calerr=0, sofs=None):
        ext = ",%d,%d,%d" % sofs if sofs else ""
        return self.feed(sentence("PMTXTS,%d,%d,0,79990,79999,%d,60,%.1f,%X%s" % (seq, epoch, calerr, temp, flags, ext)))

    def request(self, text, timeout=3.0, body=b"", six=False):
        """six: by [::1], the other address of this computer."""
        s = socket.socket(socket.AF_INET6 if six else socket.AF_INET); s.settimeout(timeout); raw = b""
        try:
            s.connect(("::1" if six else "127.0.0.1", self.port)); s.sendall(text.encode("latin1") + body)
            while True:
                d = s.recv(65536)
                if not d: break
                raw += d
        except OSError: pass
        finally: s.close()
        return Reply(raw)

    def get(self, path, host=None, origin=None, method="GET", body=b"", timeout=3.0, names=str, six=False):
        h = {} if host == "" else {"Host": host or "127.0.0.1:%d" % self.port}
        if origin: h["Origin"] = origin
        if body or method == "POST": h["Content-Length"] = str(len(body))
        return self.request("%s %s HTTP/1.1\r\n%s\r\n" % (method, path, "".join("%s: %s\r\n" % (names(k), v) for k, v in h.items())), timeout, body, six)

    def health(self, timeout=2.0):
        """(answered, seconds)"""
        t = time.time(); r = self.get("/health", timeout=timeout)
        return r.status == 200, time.time() - t

    def ws(self, **kw): return WS(self.port, **kw)

    def children(self):
        """The processes that this pccd has started and that have not ended."""
        if sys.platform == "darwin": return subprocess.run(["pgrep", "-P", str(self.p.pid)], stdout=subprocess.PIPE).stdout.split()
        out = []
        for p in filter(str.isdigit, os.listdir("/proc")):
            try:
                with open("/proc/%s/stat" % p) as f: parent = int(f.read().rpartition(")")[2].split()[1])
            except OSError: continue                             # it has just ended
            if parent == self.p.pid: out.append(p)
        return out

    def stop(self, seconds=1.0):
        """SIGTERM. True when it obeyed in time."""
        if self.p.poll() is not None: return True
        self.p.send_signal(signal.SIGTERM)
        try: self.p.wait(timeout=seconds); return True
        except subprocess.TimeoutExpired: self.p.kill(); self.p.wait(); return False

    def close(self):
        self.stop(3.0)
        if self.chrony: self.chrony.close()
        for fd in (self.master, self.slave):
            try: os.close(fd)
            except OSError: pass
        shutil.rmtree(self.work, ignore_errors=True)
