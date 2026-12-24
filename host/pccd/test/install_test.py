# install_test.py: the installer, for launchd and for systemd. It keeps the options a service already has, gives
# every file to root, and stops nothing until the new files are ready.
# It installs into a temporary folder. launchctl, systemctl, chown and id are stand-ins that write down what
# they were asked, so no service is started or stopped.
# Run: python3 test/install_test.py
import os, plistlib, shlex, shutil, stat, subprocess, sys, tempfile
from rig import check, finish

HERE = os.path.dirname(os.path.abspath(__file__)); TOP = tempfile.mkdtemp(prefix="pccd-install-test-")
FAKE = os.path.join(TOP, "bin"); CALLS = os.path.join(TOP, "calls"); os.makedirs(FAKE)
for name, body in {"id": "echo 0", "uname": 'echo "$FAKE_OS"', "chown": "", "systemctl": "", "launchctl": '[ "$1" = print ] && exit 1', "cp": 'exec /bin/cp "$@"'}.items():
    p = os.path.join(FAKE, name)
    with open(p, "w") as f: f.write('#!/bin/sh\necho "%s $*" >>"$CALLS"\n%s\nexit 0\n' % (name, body))
    os.chmod(p, 0o755)


def text(path):
    try:
        with open(path) as f: return f.read()
    except OSError: return None


class Place:
    """One computer: an unpacked release in .src, an install in .prefix, and the folder with the service files."""
    def __init__(self, system):
        self.system = system; self.dir = tempfile.mkdtemp(dir=TOP); self.prefix = os.path.join(self.dir, "opt", "pcc")
        self.services = os.path.join(self.dir, "services"); os.makedirs(self.services); self.src = os.path.join(self.dir, "pcc"); self.release("one")
        self.file = os.path.join(self.services, "ws.ptrl.pcc.d.plist" if system == "Darwin" else "pccd.service")

    def release(self, name):
        shutil.rmtree(self.src, ignore_errors=True); os.makedirs(os.path.join(self.src, "pcc-web"))
        for f, t in {"pccd": "#!/bin/sh\necho %s\n" % name, "pcc-web/index.html": name}.items():
            with open(os.path.join(self.src, f), "w") as o: o.write(t)
        shutil.copy(os.path.join(HERE, "..", "install-service.sh"), self.src)
        os.chmod(os.path.join(self.src, "pccd"), 0o775); os.chmod(os.path.join(self.src, "pcc-web", "index.html"), 0o666)

    def run(self, *args, at=None):
        open(CALLS, "w").close()
        r = subprocess.run(["sh", os.path.join(at or self.src, "install-service.sh"), *args], stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                           env={**os.environ, "PATH": FAKE + ":" + os.environ["PATH"], "CALLS": CALLS, "FAKE_OS": self.system, "PCC_PREFIX": self.prefix, "PCC_SERVICES": self.services})
        self.out = r.stdout.decode(); self.calls = text(CALLS).splitlines(); return r.returncode

    def command(self):
        """The service's command, as a list."""
        if self.system == "Darwin":
            with open(self.file, "rb") as f: return plistlib.load(f)["ProgramArguments"]
        return shlex.split([l[10:] for l in text(self.file).splitlines() if l.startswith("ExecStart=")][0])

    def env(self):
        if self.system == "Darwin":
            with open(self.file, "rb") as f: return plistlib.load(f).get("EnvironmentVariables", {})
        return dict(shlex.split(l[12:])[0].split("=", 1) for l in text(self.file).splitlines() if l.startswith("Environment="))

    def give(self, args, env):
        """The service as its owner changed it."""
        if self.system == "Darwin":
            with open(self.file, "rb") as f: d = plistlib.load(f)
            d["ProgramArguments"] = [self.prefix + "/pccd"] + args; d["EnvironmentVariables"] = env
            with open(self.file, "wb") as f: plistlib.dump(d, f)
        else:
            t = text(self.file).splitlines(); i = [k for k, l in enumerate(t) if l.startswith("ExecStart=")][0]
            t[i] = "ExecStart=%s/pccd %s" % (self.prefix, " ".join('"%s"' % a if " " in a else a for a in args)); t[i + 1:i + 1] = ['Environment="%s=%s"' % kv for kv in env.items()]
            with open(self.file, "w") as f: f.write("\n".join(t) + "\n")


START = {"Darwin": "launchctl bootstrap", "Linux": "systemctl enable --now"}; STOP = {"Darwin": "launchctl bootout", "Linux": "systemctl disable --now"}
SOCK = {"Darwin": "/var/run/chrony.pcc.sock", "Linux": "/run/chrony.pcc.sock"}
for system in (["Darwin"] if sys.platform == "darwin" else []) + ["Linux"]:     # plutil, which reads the first kind, is on a Mac only
    p = Place(system); say = lambda t: "%s: %s" % (system, t); inst = lambda f: text(os.path.join(p.prefix, f))
    check(say("installs"), p.run() == 0 and inst("pcc-web/index.html") == "one" and "one" in (inst("pccd") or ""), p.out)
    check(say("the service runs the installed copy"), p.command() == [p.prefix + "/pccd", "-s", SOCK[system]], p.command())
    check(say("it is started once"), sum(c.startswith(START[system]) for c in p.calls) == 1, p.calls)
    owned = " ".join(c for c in p.calls if c.startswith("chown") and "0:0" in c)
    check(say("every file goes to root, the folder too"), all(x in owned for x in ("pccd", "pcc-web", "install-service.sh", p.prefix)), owned)
    loose = [f for b, ds, fs in os.walk(p.prefix) for f in ds + fs if os.stat(os.path.join(b, f)).st_mode & (stat.S_IWGRP | stat.S_IWOTH)]
    check(say("nobody else can write one"), not loose, loose)

    keep = ["-s", "/tmp/a b.sock", "-R", "3650", "-F", "90", "-H", "/Volumes/My Disk & more/history", "-o", "-0.0001", "--no-config-sync"]
    p.give(keep[:2] + ["-w", "/Users/someone/pcc/docs"] + keep[2:], {"PCCD_WEB_TRACK": "1"}); p.release("two")
    os.makedirs(os.path.join(p.prefix, "pcc-web-live")); open(os.path.join(p.prefix, "pcc-web-live", "index.html"), "w").write("older, from Pages")
    check(say("installs over the one before"), p.run() == 0 and inst("pcc-web/index.html") == "two" and "two" in inst("pccd"), p.out)
    check(say("its options stay, without a developer's -w"), p.command() == [p.prefix + "/pccd"] + keep, p.command())
    check(say("...and it says so"), "-R 3650" in p.out, p.out)
    check(say("its environment stays"), p.env() == {"PCCD_WEB_TRACK": "1"}, p.env())
    check(say("an app downloaded earlier does not hide the new one"), not os.path.exists(os.path.join(p.prefix, "pcc-web-live")))
    left = [f for f in os.listdir(p.prefix) if f.startswith(".") or f.endswith(".old")]
    check(say("nothing half-done is left"), not left, left)

    if system == "Linux":                                    # systemd lets a line go on after a backslash
        t = text(p.file)
        with open(p.file, "w") as f: f.write(t.replace(" -R 3650", " \\\n    -R 3650").replace(" -F 90", " \\\n  -F 90"))
        check("Linux: a command over several lines is taken whole", "\\\n" in text(p.file) and p.run() == 0 and p.command() == [p.prefix + "/pccd"] + keep and "\\\n" not in text(p.file), text(p.file))
    check(say("the installed copy can repair itself"), p.run(at=p.prefix) == 0 and inst("pcc-web/index.html") == "two" and p.command() == [p.prefix + "/pccd"] + keep, p.out)
    # The folder was another account's before: what that account left in it must not decide what is installed.
    other = os.path.join(p.dir, "another"); os.makedirs(os.path.join(p.prefix, "history")); p.release("three")
    with open(other, "w") as f: f.write("another program\n")
    for n in (".pccd.new", ".install-service.sh.new"): os.symlink(other, os.path.join(p.prefix, n))
    check(say("a link left in the folder is not written through"), p.run() == 0 and text(other) == "another program\n", (p.out, text(other)))
    check(say("...and the program is a file of its own"), not os.path.islink(os.path.join(p.prefix, "pccd")) and "three" in (inst("pccd") or ""), inst("pccd"))
    took = [i for i, c in enumerate(p.calls) if c == "chown 0:0 " + p.prefix]; copied = [i for i, c in enumerate(p.calls) if c.startswith("cp ")]
    check(say("the folder is root's before anything is copied into it"), took and copied and took[0] < copied[0], p.calls)
    check(say("...and what else is in it goes to root as well"), any(c.startswith("chown -hR 0:0") and c.endswith(" " + p.prefix) for c in p.calls), p.calls)
    shutil.rmtree(os.path.join(p.src, "pcc-web"))
    check(say("a release with a part missing changes nothing"), p.run() != 0 and inst("pcc-web/index.html") == "three", p.out)
    check(say("...and stops nothing"), not any(c.startswith(STOP[system]) for c in p.calls), p.calls)
    check(say("--uninstall removes the service only"), p.run("--uninstall") == 0 and not os.path.exists(p.file) and inst("pcc-web/index.html") == "three", p.out)
shutil.rmtree(TOP, ignore_errors=True)
finish()
