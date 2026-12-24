# update_test.py: a release over a running pccd. Time and recording go on while it downloads. What does not
# match its checksum, its signature or its version changes nothing, and nothing of it runs.
# The releases are made by dist.sh itself (`dist.sh local`), with a small app in place of the real one.
# Run: python3 test/update_test.py ./pccd
import hashlib, http.server, io, os, re, shutil, subprocess, sys, tarfile, tempfile, threading, time
from rig import Pccd, check, finish, sentence, wait_for

HERE = os.path.dirname(os.path.abspath(__file__)); MAC = sys.platform == "darwin"
TOP = tempfile.mkdtemp(prefix="pccd-update-test-")
RULE = r'identifier \"ws.ptrl.pccd\"'            # these builds are signed by no one: the name alone has to fit


def build(name, version, app, lost=None):
    """dist.sh local, with this version and app. Returns the archive's path. `lost`: a file of the app that cannot be read."""
    d = os.path.join(TOP, name); web = os.path.join(d, "web"); os.makedirs(os.path.join(web, "emu"))
    for f, t in {"index.html": "<!DOCTYPE html>" + app, "emu/a b.js": app, "app-manifest.sha256": app}.items():
        with open(os.path.join(web, f), "w") as o: o.write(t)
    if lost: os.chmod(os.path.join(web, lost), 0)
    with open(os.path.join(d, "defs.h"), "w") as o: o.write('#define PCCD_VERSION "%s"\n#define PCCD_SIGNED_BY "%s"\n' % (version, RULE))
    env = {**os.environ, "PCC_WEB": web, "PCC_OUT": os.path.join(d, "out"), "PCC_CFLAGS": "-O0 -include %s -include %s" % (os.path.join(d, "defs.h"), os.path.join(HERE, "pretend.h"))}
    if MAC: env["PCCD_SIGN_ID"] = "-"
    r = subprocess.run(["bash", os.path.join(HERE, "..", "dist.sh"), "local"], env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
    if r.returncode and not lost: print(r.stdout.decode()); sys.exit("dist.sh local failed")
    return os.path.join(d, "out", "pccd-local.tar.gz")


made = {}
jobs = [threading.Thread(target=lambda a=a: made.__setitem__(a[0], build(*a))) for a in (("old", "0.1.0", "old app"), ("new", "99.0.0", "new app"), ("past", "0.0.9", "past app"), ("part", "0.0.8", "part of an app", "emu/a b.js"))]
for j in jobs: j.start()
for j in jobs: j.join()
if len(made) != 4: sys.exit(1)
if os.geteuid(): check("a file of the app that cannot be read ends the packing: no archive", not os.path.exists(made["part"]))    # root reads every file

with tarfile.open(made["new"]) as t:
    m = t.getmembers()
    check("every file in the archive belongs to root", all(x.uid == 0 and x.gid == 0 and x.uname in ("", "root") for x in m), [(x.name, x.uid, x.uname) for x in m if x.uid][:3])
    check("nobody else may write one", not any(x.mode & 0o022 for x in m), [(x.name, oct(x.mode)) for x in m if x.mode & 0o022][:3])


def changed(archive, edit):
    """The archive again, after edit(folder)."""
    d = tempfile.mkdtemp(dir=TOP)
    with tarfile.open(archive) as t: t.extractall(d, filter="fully_trusted") if sys.version_info >= (3, 12) else t.extractall(d)
    edit(os.path.join(d, "pcc")); p = os.path.join(d, "x.tgz")
    with tarfile.open(p, "w:gz") as t: t.add(os.path.join(d, "pcc"), "pcc")
    with open(p, "rb") as f: return f.read()


class Page(http.server.BaseHTTPRequestHandler):
    """The release page: .body for the archive, .sums for the checksums, .slow seconds for the download."""
    body = sums = b""; slow = 0.0; asked = 0
    def log_message(self, *a): pass
    def do_GET(self):
        b = Page.sums if self.path.endswith("SHA256SUMS") else Page.body
        if b is Page.body: Page.asked += 1
        self.send_response(200); self.send_header("Content-Length", str(len(b))); self.end_headers()
        n = 40 if b is Page.body and Page.slow else 1
        try:
            for i in range(n):
                self.wfile.write(b[len(b) * i // n:len(b) * (i + 1) // n])
                if n > 1: time.sleep(Page.slow / n)
        except OSError: pass


def offer(body, sums=None, slow=0.0):
    if isinstance(body, str):
        with open(body, "rb") as f: body = f.read()
    Page.body = body; Page.slow = slow
    Page.sums = b"%s  pccd-local.tar.gz\n" % (sums or hashlib.sha256(body).hexdigest()).encode()


page = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Page); threading.Thread(target=page.serve_forever, daemon=True).start()
INST = os.path.join(TOP, "inst")
with tarfile.open(made["old"]) as t: t.extractall(INST, filter="fully_trusted") if sys.version_info >= (3, 12) else t.extractall(INST)
INST = os.path.join(INST, "pcc"); OLD = os.path.join(INST, "pccd")


def listing():
    """Every file of the install with its contents, so that any change shows. A download that was refused is
    cleared in the background: a file that goes while this reads is a difference too, and the caller looks again."""
    out = {}
    for b, ds, fs in os.walk(INST):
        for f in fs + ds:
            p = os.path.join(b, f)
            try: out[os.path.relpath(p, INST)] = hashlib.sha1(open(p, "rb").read()).hexdigest() if os.path.isfile(p) else "dir"
            except FileNotFoundError: out[os.path.relpath(p, INST)] = "gone"
    return out


def unfinished():
    """What a download has left beside the install. pccd clears it in the background, so give it a moment."""
    return [f for f in os.listdir(INST) if f.startswith(".") or f.endswith(".old")]


def ask(d, seconds=20):
    """Press UPDATE NOW: the progress lines, up to the one that ends it."""
    w = d.ws(); w.lines(0.2); w.send("pccd:update")
    last = lambda out: any(l.startswith(("pccd:update error", "pccd:update done", "pccd:update already")) for l in out)
    got = [l[12:] for l in w.lines(seconds, last) if l.startswith("pccd:update ")]
    return got, w


version = lambda d: d.get("/health").json()["version"].split("+")[0]
url = "http://127.0.0.1:%d" % page.server_port
with Pccd(binary=OLD, env={"PCCD_UPDATE_BASE": url}) as d:
    check("the older build runs and can update", d.get("/health").json()["updatable"] and version(d) == "0.1.0", d.get("/health").body)
    before = listing(); marker = os.path.join(TOP, "it-ran")

    def refused(name, body, want, sums=None):
        offer(body, sums); got, w = ask(d); w.close()
        check(name, got and got[-1].startswith(want), got)
        check("  ...and nothing has changed", wait_for(lambda: listing() == before, 3), sorted(set(listing()) ^ set(before)))

    def script(p):       # a program that says it ran
        with open(os.path.join(p, "pccd"), "w") as f: f.write("#!/bin/sh\necho ran >>%s\necho 99.0.0\n" % marker)
        os.chmod(os.path.join(p, "pccd"), 0o755)

    refused("a wrong checksum is refused", made["new"], "error sha256-mismatch", sums="0" * 64)
    refused("an older release is not installed", made["past"], "already-current")
    if MAC:
        refused("a program without the signature is refused", changed(made["new"], script), "error not-signed")
        check("  ...before any of it runs", not os.path.exists(marker))
        def one_byte(p):
            with open(os.path.join(p, "pccd"), "r+b") as f: f.seek(-20000, 2); b = f.read(1); f.seek(-1, 1); f.write(bytes([b[0] ^ 1]))
        refused("one changed byte in the program is refused", changed(made["new"], one_byte), "error not-signed")
    def app(p):
        with open(os.path.join(p, "pcc-web", "index.html"), "a") as f: f.write("<script>1</script>")
    refused("the right program with another app is refused", changed(made["new"], app), "error wrong-files")
    refused("...or with another installer", changed(made["new"], lambda p: open(os.path.join(p, "install-service.sh"), "a").write("#\n")), "error wrong-files")
    refused("...or with one file more", changed(made["new"], lambda p: open(os.path.join(p, "pcc-web", " "), "w").write("x")), "error wrong-files")
    refused("...or with a link", changed(made["new"], lambda p: os.symlink("/etc", os.path.join(p, "pcc-web", "etc"))), "error wrong-files")

    # The real one, over a slow line.
    offer(made["new"], slow=3.0)
    pid = d.p.pid; tab = d.ws(); w = d.ws(); w.lines(0.2); w.send("pccd:update"); worst = late = 0.0; n = 0
    first = w.lines(3, lambda o: any("downloading" in l for l in o)); began = time.time()
    while time.time() - began < 2.2:
        n += 1; ok, t = d.health(); worst = max(worst, t if ok else 9)
        t = time.time(); d.feed(sentence("GNTXT,n%d" % n)); got = tab.lines(1, lambda o: any("n%d*" % n in l for l in o)); late = max(late, time.time() - t)
        time.sleep(0.05)
    check("it answers while the release downloads", worst < 0.5, "%.2f s" % worst)
    check("the clock's lines go on, too", n > 5 and late < 0.5, "%d lines, %.2f s" % (n, late))
    second = d.ws(); second.lines(0.2); second.send("pccd:update")
    check("a second request says it is busy", any("busy" in l for l in second.lines(2, lambda o: any("pccd:update" in l for l in o)))); second.close()
    lines = [l[12:] for l in first + w.lines(20, lambda o: any("pccd:update done" in l for l in o)) if l.startswith("pccd:update ")]
    check("each step is reported", [re.split(r"[ ,]", l)[0] for l in lines if not l.startswith("downloading ")] == ["downloading", "verifying", "installing", "done"], lines)
    check("the new version runs", wait_for(lambda: d.get("/health", timeout=0.5).status == 200 and version(d) == "99.0.0", 8), d.log()[-600:])
    check("...in the same process", d.p.poll() is None and d.p.pid == pid)
    check("...with its own app", d.get("/").body == b"<!DOCTYPE html>new app", d.get("/").body)
    rows = "".join(open(os.path.join(b, f)).read() for b, _, fs in os.walk(d.hist) for f in fs if f.endswith(".nmea"))
    check("nothing is missing from the recording", all("GNTXT,n%d*" % i in rows for i in range(1, n + 1)), ["%d of %d" % (i, n) for i in range(1, n + 1) if "GNTXT,n%d*" % i not in rows])
    check("no unfinished download is left", wait_for(lambda: not unfinished(), 3), unfinished())
    check("the one before is kept until the new one has proved itself", os.path.exists(OLD + ".bak"))
    offer(made["new"]); got, w = ask(d)
    check("the same release again changes nothing", got and got[-1].startswith("already-current"), got)

def old_again():
    wait_for(lambda: not unfinished(), 3); shutil.rmtree(INST)
    with tarfile.open(made["old"]) as t: t.extractall(os.path.dirname(INST), filter="fully_trusted") if sys.version_info >= (3, 12) else t.extractall(os.path.dirname(INST))


# config.txt is being written when the new version is ready to start.
old_again(); offer(made["new"]); hold = os.path.join(TOP, "hold"); open(hold, "w").close()
with Pccd(binary=OLD, env={"PCCD_UPDATE_BASE": url, "PRETEND_HOLD": hold}) as d:
    wait_for(lambda: d.get("/drive").json()["mounted"], 7); at = os.path.join(d.drive, "config.txt"); out = []
    runs = lambda: d.get("/health", timeout=0.5).status == 200 and version(d) == "99.0.0"
    save = threading.Thread(target=lambda: out.append(d.get("/drive?file=config.txt", method="POST", body=b"page_ms = 1500\r\n", origin="https://pcc.ptrl.ws", timeout=30).status)); save.start()
    wait_for(lambda: os.path.isdir(os.path.join(d.hist, "config-backups")), 5); w = d.ws(); w.send("pccd:update")
    ready = w.lines(20, lambda o: any("pccd:update done" in l for l in o)); early = wait_for(runs, 0.8)
    os.unlink(hold); ran = wait_for(runs, 9); save.join()
    with open(at, "rb") as f: now = f.read()
    check("a save that is still being written is finished before the new version starts", ready[-1:] and not early and ran and (now, out) == (b"page_ms = 1500\r\n", [200]), (ready[-1:], early, ran, now, out))

# Stopped in the middle of a download: it ends at once, and leaves nothing.
old_again(); offer(made["new"], slow=8.0)
with Pccd(binary=OLD, env={"PCCD_UPDATE_BASE": url}) as d:
    w = d.ws(); w.lines(0.2); w.send("pccd:update"); w.lines(3, lambda o: any("downloading" in l for l in o)); time.sleep(0.3)
    check("a stop request ends a download", d.stop(1.0))
    check("...and it leaves nothing", wait_for(lambda: not unfinished(), 2), os.listdir(INST))

# From the command line.
offer(made["new"])
r = subprocess.run([OLD, "--update", "-H", os.path.join(TOP, "h")], env={**os.environ, "PCCD_UPDATE_BASE": url}, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=30)
v = subprocess.run([OLD, "--version"], stdout=subprocess.PIPE).stdout.decode()
check("pccd --update installs it", r.returncode == 0 and v.startswith("99.0.0"), (r.returncode, r.stdout.decode()[-300:], v))
page.shutdown(); shutil.rmtree(TOP, ignore_errors=True)
finish()
