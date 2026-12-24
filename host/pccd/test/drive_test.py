# drive_test.py: the clock's drive. pccd serves the drive's own files and follows no link, a save of config.txt
# is whole or not at all, and a save and the clock's menu do not undo each other.
# Run: python3 test/drive_test.py ./pccd
import glob, json, os, shutil, signal, stat, sys, tempfile, threading, time
from rig import Pccd, check, finish, pretend, sentence, wait_for

APP = "https://pcc.ptrl.ws"
TEXT = "# my clock\r\npage_ms = 2000\r\nMODE_UNIX = enabled\r\n"
OUTSIDE = "not on the drive\r\n"


def mounted(d): return wait_for(lambda: d.get("/drive").json()["mounted"], 7)
def read(d, name="config.txt"): return d.get("/drive?file=" + name, origin=APP)
def save(d, text, was=None, name="config.txt"):
    return d.get("/drive?file=" + name + ("&was=" + was if was else ""), method="POST", origin=APP, body=text.encode(), timeout=8)
def menu(d, gen, **items):
    for i, (k, v) in enumerate(items.items()): d.feed(sentence("PMCFG,%d,%d,%s,%s" % (gen, i + 1, k, v)))
    d.feed(sentence("PMCFG,%d,0,END,%d" % (gen, len(items))))
def backups(d): return [open(p, newline="").read() for p in glob.glob(os.path.join(d.hist, "config-backups", "config-*.txt"))]
def disk(path):
    with open(path, newline="") as f: return f.read()
def together(d, rounds):
    """Each round, the app saves a line and the clock's menu sends a setting. Returns the rounds that lost one."""
    lost = []; cfg = os.path.join(d.drive, "config.txt")
    def app(i, out):
        for _ in range(20):                     # what the app does: read, change, save; read again when it was refused
            r = read(d); t = "# round %d\r\n" % i + r.body.decode().split("\r\n", 1)[1]
            r = save(d, t, was=r.headers.get("x-version"))
            if r.status != 409: break
        out.append(r.status)
    for i in range(rounds):
        out = []; t = threading.Thread(target=app, args=(i, out)); t.start(); asked = [d.commands().count(b"menu_export")]; menu(d, 100 + i, page_ms=str(1000 + i)); t.join()
        def both():                             # a set that arrives while the one before is written: pccd asks for it once more, and the clock answers
            n = d.commands().count(b"menu_export")
            if n > asked[0]: asked[0] = n; menu(d, 100 + i, page_ms=str(1000 + i))
            return "# round %d\r\n" % i in disk(cfg) and "page_ms = %d\r\n" % (1000 + i) in disk(cfg)
        if not (wait_for(both, 3) and out == [200]): lost.append((i, out, disk(cfg)))
    return lost


with Pccd(drive={"config.txt": TEXT, "SETTINGS.BIN": b"\x01" * 100}) as d:
    cfg = os.path.join(d.drive, "config.txt")
    check("the drive is found", mounted(d) == d.drive)

    # ---- reading ----
    got = {f["name"]: f["size"] for f in d.get("/drive").json()["files"]}
    check("its files are listed", got == {"config.txt": len(TEXT), "SETTINGS.BIN": 100}, got)
    r = read(d); v1 = r.headers.get("x-version", "")
    check("config.txt is served as it is, with its version", r.status == 200 and r.body == TEXT.encode() and len(v1) == 40, (r.status, r.headers))
    check("the app may read both facts about it", "X-Mtime" in r.headers["access-control-expose-headers"] and "X-Version" in r.headers["access-control-expose-headers"])
    check("a name in other letters works", read(d, "CONFIG.TXT").body == TEXT.encode())

    # ---- saving ----
    two, three = TEXT.replace("2000", "1500"), TEXT.replace("2000", "1250")
    node = os.stat(cfg).st_ino; r = save(d, two); v2 = r.json().get("version", "") if r.status == 200 else ""
    check("a save is stored", r.status == 200 and disk(cfg) == two, (r.status, r.body))
    check("the new file takes the place of the old one: the clock never sees half of it", os.stat(cfg).st_ino != node)
    check("the answer gives the new version", v2 and v2 == read(d).headers.get("x-version") and v2 != v1, (v1, v2))
    r = save(d, three)
    check("each save keeps the file it replaces, also within one second", sorted(backups(d)) == sorted([TEXT, two]), len(backups(d)))
    check("nothing else is left on the drive", sorted(os.listdir(d.drive)) == ["SETTINGS.BIN", "config.txt"], os.listdir(d.drive))
    r = save(d, two, was=v1)
    check("a save made from an older copy is refused, and changes nothing", r.status == 409 and disk(cfg) == three, (r.status, r.body))
    r = save(d, two, was=read(d).headers.get("x-version"))
    check("a save made from the present copy is stored", r.status == 200 and disk(cfg) == two, (r.status, r.body))
    m, n = os.stat(cfg).st_mtime_ns, len(backups(d)); r = save(d, two)
    check("saving the same text writes nothing", r.status == 200 and os.stat(cfg).st_mtime_ns == m and len(backups(d)) == n, r.status)

    # ---- a save and the clock's menu at the same moment ----
    lost = together(d, 12)
    check("both arrive, 12 times out of 12", not lost, lost[:1])
    check("and nothing else is left on the drive", sorted(os.listdir(d.drive)) == ["SETTINGS.BIN", "config.txt"], os.listdir(d.drive))

    # ---- a save whose copy of the old file cannot be stored ----
    kept = os.path.join(d.hist, "config-backups"); r = save(d, TEXT.replace("2000", "2001"))
    check("a save says that the old file is kept", r.json().get("backup") is True, r.body)
    if os.geteuid():                            # root writes anywhere
        n = len(backups(d)); os.chmod(kept, 0o500); r = save(d, TEXT.replace("2000", "2002")); os.chmod(kept, 0o700)
        check("...or that it is not", (r.status, r.json().get("backup"), len(backups(d))) == (200, False, n) and "2002" in disk(cfg), (r.status, r.body))

    # ---- a save that cannot finish ----
    if os.geteuid():                            # root writes anywhere
        now = disk(cfg); os.chmod(d.drive, 0o555); r = save(d, three); os.chmod(d.drive, 0o755)
        check("no room for the new file: refused, and the old one is whole", r.status == 500 and disk(cfg) == now, (r.status, r.body))
    if hasattr(os, "chflags"):
        now = disk(cfg); os.chflags(cfg, stat.UF_IMMUTABLE); r = save(d, three); os.chflags(cfg, 0)
        check("the swap is refused: the old file is whole", r.status == 500 and disk(cfg) == now, (r.status, r.body))
        check("and no new one is left behind", sorted(os.listdir(d.drive)) == ["SETTINGS.BIN", "config.txt"], os.listdir(d.drive))

    # ---- links ----
    outside = os.path.join(d.work, "outside.txt")
    def fresh():
        with open(outside, "w", newline="") as f: f.write(OUTSIDE)
    fresh(); tmp = os.path.join(d.drive, "config.txt.pccd-new"); os.symlink(outside, tmp)
    r = save(d, three)
    check("a link where the new file goes is not followed", disk(outside) == OUTSIDE and r.status == 200 and disk(cfg) == three and not os.path.lexists(tmp), (r.status, disk(outside)))
    os.symlink(outside, os.path.join(d.drive, "other.txt"))
    os.unlink(cfg); os.symlink(outside, cfg)
    names = [f["name"] for f in d.get("/drive").json()["files"]]
    check("links are not listed", names == ["SETTINGS.BIN"], names)
    check("links are not read", [read(d, n).status for n in ("config.txt", "other.txt")] == [404, 404])
    fresh(); r = save(d, two)
    check("a save does not go through a link", r.status in (404, 500) and disk(outside) == OUTSIDE and os.path.islink(cfg), (r.status, disk(outside)))
    fresh(); menu(d, 200, page_ms="777"); time.sleep(0.8)
    check("a menu choice does not go through a link", disk(outside) == OUTSIDE and os.path.islink(cfg), (disk(outside), disk(cfg)))
    os.unlink(cfg); os.mkfifo(cfg)
    check("a pipe named config.txt holds nothing up", read(d).status == 404 and d.health()[0])
    os.unlink(cfg)

    # ---- a very full drive ----
    for i in range(200):
        with open(os.path.join(d.drive, "%03d-" % i + 'q"\\' * 65), "w") as f: f.write("x")
    r = d.get("/drive")
    try: full = json.loads(r.body)["files"]
    except ValueError: full = None
    check("200 very long names: the list is good JSON", full is not None and len(full) > 0 and all(f["name"] == "SETTINGS.BIN" or len(f["name"]) == 199 for f in full), r.body[-80:])
    check("and pccd is well", d.health()[0] and d.p.poll() is None)

# ---- a slow drive: writing config.txt takes most of a second ----
SLOW = {"binary": pretend(), "env": {"PRETEND_SLOW": "150"}, "own_group": True}
with Pccd(drive={"config.txt": TEXT}, **SLOW) as d:
    mounted(d); lost = together(d, 4)
    check("a slow drive: a save and the menu both arrive, 4 times out of 4", not lost, lost[:1])
    time.sleep(0.6); n = d.commands().count(b"menu_export"); menu(d, 900, page_ms="3001"); time.sleep(0.1); menu(d, 901, page_ms="3002")
    check("menu choices that come while others are written: pccd asks for them again", wait_for(lambda: d.commands().count(b"menu_export") > n, 4), d.log()[-300:])
# A stop in the middle of a save. systemd asks every process to stop, launchd asks pccd and ends the rest after it.
for name, ask in (("systemd", os.killpg), ("launchd", os.kill)):
    with Pccd(drive={"config.txt": TEXT}, **SLOW) as d:
        mounted(d); new = TEXT.replace("2000", "1500"); t = threading.Thread(target=save, args=(d, new)); t.start()
        began = wait_for(lambda: os.path.exists(os.path.join(d.drive, "config.txt.pccd-new")), 3, 0.005)
        ask(d.p.pid, signal.SIGTERM); d.p.wait(8)
        try: os.killpg(d.p.pid, signal.SIGKILL)
        except (ProcessLookupError, PermissionError): pass
        t.join(); left = os.listdir(d.drive)
        check("%s stops pccd during a save: the save is finished first" % name, began and left == ["config.txt"] and disk(os.path.join(d.drive, "config.txt")) == new, (began, left))

# ---- a drive with no config.txt yet ----
with Pccd(drive={"readme.txt": "x"}) as d:
    r = wait_for(lambda: d.get("/health").json().get("drive_error"), 7)
    check("no config.txt: pccd says so", r and "no config.txt" in r and d.get("/drive").json()["mounted"] is None, r)
    with open(os.path.join(d.drive, "config.txt"), "w") as f: f.write(TEXT)
    check("and finds it when it is there", mounted(d) == d.drive)

# ---- the app's own folder ----
web = tempfile.mkdtemp(prefix="pccd-web-")
with open(os.path.join(web, "index.html"), "w") as f: f.write("app")
with open(web + ".txt", "w") as f: f.write(OUTSIDE)
os.symlink(web + ".txt", os.path.join(web, "a.js"))
with Pccd("-w", web) as d:
    check("a link among the app's files is not followed", (d.get("/").status, d.get("/a.js").status) == (200, 404), d.get("/a.js").body)
shutil.rmtree(web); os.unlink(web + ".txt")
finish()
