# usb_test.py: which port and which drive are the clock's, on Linux. Beside the clock there are another board of
# the same maker and another disk that is also called CLOCK.
# The files that Linux describes USB devices with are made here, in mounts that only this test sees; the two disks
# are real FAT volumes. That takes root. On a Mac it takes the clock itself, so there and without root it is skipped.
# Run: sudo python3 test/usb_test.py ./pccd
import ctypes, os, pty, shutil, subprocess, sys, tempfile, time, tty

IN = "PCCD_USB_TEST"
if IN not in os.environ:
    def skip(why): print("SKIP  " + why); sys.exit(77)
    if not sys.platform.startswith("linux"): skip("needs Linux")
    if os.geteuid() != 0: skip("needs root")
    top = tempfile.mkdtemp(prefix="pccd-usb-test-")
    ok = subprocess.run(["unshare", "-m", "sh", "-c", "mount --make-rprivate / && mount -t tmpfs tmpfs '%s'" % top], stderr=subprocess.DEVNULL).returncode == 0
    r = subprocess.run(["unshare", "-m", sys.executable, os.path.abspath(__file__)] + sys.argv[1:], env={**os.environ, IN: top}).returncode if ok else 0
    shutil.rmtree(top, ignore_errors=True)
    if not ok: skip("needs mounts of its own (docker run --privileged)")
    sys.exit(r)

from rig import Pccd, check, finish, sentence, wait_for

T = os.environ[IN]
sh = lambda *a: subprocess.run(a, check=True, stdout=subprocess.DEVNULL)
sh("mount", "--make-rprivate", "/"); sh("mount", "-t", "tmpfs", "tmpfs", T)


def disk(name, text):
    """A FAT disk with a config.txt, mounted at T/<name>. Returns its device."""
    img, at = os.path.join(T, name + ".img"), os.path.join(T, name); os.mkdir(at)
    with open(img, "wb") as f: f.truncate(1 << 20)
    sh("mkfs.vfat", "-n", "CLOCK", img); sh("mount", "-t", "vfat", "-o", "loop", img, at)
    with open(os.path.join(at, "CONFIG.TXT"), "w") as f: f.write(text)
    with open("/proc/self/mounts") as f: return next(l.split()[0] for l in f if l.split()[1] == at.replace(" ", "\\040"))


theirs = disk("CLOCK", "not = the clock's\n"); ours = disk("My CLOCK", "page_ms = 2000\n")

# /dev: the few names that are needed. The disks' are only looked up, never opened.
old = os.path.join(T, "dev"); os.mkdir(old); sh("mount", "--rbind", "/dev", old); sh("mount", "-t", "tmpfs", "tmpfs", "/dev")
for n in ("null", "zero", "random", "urandom", "tty", "fd"): os.symlink(os.path.join(old, n), "/dev/" + n)
os.mkdir("/dev/pts"); sh("mount", "--bind", os.path.join(old, "pts"), "/dev/pts"); os.symlink("pts/ptmx", "/dev/ptmx")
for n in (theirs, ours): open(n, "w").close()

# /sys: a USB device is a folder with its IDs in it, and what belongs to it lies somewhere below.
sh("mount", "-t", "tmpfs", "tmpfs", "/sys")
USB = "/sys/devices/pci0000:00/0000:00:14.0/usb1"


def usb(place, vid, pid):
    os.makedirs(os.path.join(USB, place))
    for n, v in (("idVendor", vid), ("idProduct", pid)):
        with open(os.path.join(USB, place, n), "w") as f: f.write("%04x\n" % v)


def port(place, name):
    d = os.path.join(USB, place, "%s:1.2/tty" % place, name); os.makedirs(d); os.symlink("../../../%s:1.2" % place, os.path.join(d, "device"))
    os.makedirs("/sys/class/tty", exist_ok=True); os.symlink(d, "/sys/class/tty/" + name)


def block(place, dev):
    d = os.path.join(USB, place, "%s:1.0/host6/target6:0:0/6:0:0:0/block" % place, os.path.basename(dev)); os.makedirs(d)
    os.makedirs("/sys/class/block", exist_ok=True); os.symlink(d, "/sys/class/block/" + os.path.basename(dev))


with open("/sys/idVendor", "w") as f: f.write("0483\n")          # not a device: the search has to stop below /sys
usb("1-1", 0x0483, 0x5740); port("1-1", "ttyACM0")               # another board of the same maker, first by name
usb("1-5", 0x0781, 0x5567); block("1-5", theirs)                 # another disk that is called CLOCK
usb("1-2", 0x0483, 0x5741); port("1-2", "ttyACM1"); block("1-2", ours)

board, end = pty.openpty(); tty.setraw(end); os.symlink(os.ttyname(end), "/dev/ttyACM0"); os.set_blocking(board, False)


def board_heard():
    try: return os.read(board, 4096)
    except BlockingIOError: return b""


with Pccd(port_dev=None, env={"PCCD_DRIVE": ""}) as d:
    health = lambda: d.get("/health").json()
    time.sleep(2.5)                                              # it looks for a port every 2 s
    check("another board of the same maker is left alone", board_heard() == b"" and not health()["serial_open"], (health()["device"], d.log()[-300:]))
    os.symlink(os.ttyname(d.slave), "/dev/ttyACM1")
    check("the clock's port is opened when it appears", wait_for(lambda: b"pps = on" in d.commands(), 5) and health()["device"] == "/dev/ttyACM1", (health()["device"], d.log()[-300:]))
    w = d.ws(); l = sentence("GNTXT,hello"); d.feed(l)
    check("...and its lines arrive", l in w.lines(2, lambda o: l in o)); w.close()
    check("the other board still got nothing", board_heard() == b"")

    mine = os.path.join(T, "My CLOCK")
    check("the drive is the clock's, not the other disk of that name", wait_for(lambda: health()["drive"], 7) == mine, health()["drive"])
    r = d.get("/drive?file=config.txt")
    check("its config.txt is read", r.body == b"page_ms = 2000\n", r.body)
    r = d.get("/drive?file=config.txt&was=" + r.headers["x-version"], method="POST", body=b"page_ms = 3000\n", origin="http://localhost:%d" % d.port)
    names = sorted(os.listdir(mine))
    with open(os.path.join(mine, names[0])) as f: text = f.read()
    check("...and saved, whole and alone", r.status == 200 and [n.lower() for n in names] == ["config.txt"] and text == "page_ms = 3000\n", (r.status, r.body, names, text))
    with open(os.path.join(T, "CLOCK", "CONFIG.TXT")) as f: check("the other disk is as it was", f.read() == "not = the clock's\n")
    sh("umount", mine)
    check("without the clock's drive there is none", wait_for(lambda: health()["drive"] is None, 7), health()["drive"])
    # Whoever makes a mount picks its name, of up to 4 KB. This one's name goes on where the clock's disk would end:
    # with a folder and "vfat".
    pick, at = os.path.join(T, "pick"), os.path.join(T, "at"); os.mkdir(pick); os.mkdir(at)
    with open(os.path.join(pick, "config.txt"), "w") as f: f.write("picked = by the mount's name\n")
    wide = lambda folder, name, n: folder + "/" * (n - len(folder + name)) + name
    name = wide("/dev", os.path.basename(ours), 255) + wide(T, "pick", 1023) + "vfat"
    made = ctypes.CDLL(None).mount(name.encode(), at.encode(), b"tmpfs", 0, None)     # mount(8) takes no such name, the kernel does
    with open("/proc/self/mounts") as f: check("(the kernel lists such a name)", made == 0 and any(l.startswith(name + " ") for l in f))
    check("a mount's name does not make a folder the clock's drive", not wait_for(lambda: health()["drive"], 7), health()["drive"][-40:] if health()["drive"] else "")
    sh("umount", at)
sh("umount", os.path.join(T, "CLOCK"))
finish()
