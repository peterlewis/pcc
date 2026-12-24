# config_sync_test.py: pccd writes the clock's menu choices into config.txt, end to end.
# It checks that pccd asks for the choices, applies a $PMCFG set to config.txt (in place, comments kept, a
# backup made, a "# synced" line added), writes nothing for a set the file already satisfies, and ignores a
# damaged set.
# Run: python3 test/config_sync_test.py ./pccd        (from host/pccd, after make)
import glob, os, time
from rig import Pccd, check, finish, sentence, wait_for

ORIG = "# my clock\r\nMODE_ISO8601_STD = enabled\r\nMODE_UNIX = enabled\r\npage_ms = 2000\r\nbrightness = 2000\r\n"

with Pccd(drive={"config.txt": ORIG}) as d:
    cfg = os.path.join(d.drive, "config.txt")
    read = lambda: open(cfg, newline="").read()
    check("pccd asks the clock for its menu choices (menu_export = on)", wait_for(lambda: b"menu_export = on" in d.commands(), 8))
    items = [("page_ms", "2250"), ("freq_hold", "on"), ("MODE_UNIX", "disabled"), ("brightness", "")]
    for i, (k, v) in enumerate(items): d.feed(sentence("PMCFG,5,%d,%s,%s" % (i + 1, k, v)))
    d.feed(sentence("PMCFG,5,0,END,%d" % len(items)))
    wait_for(lambda: "config sync: wrote" in d.log(), 5)
    new = read(); lines = new.split("\r\n")
    check("page_ms is rewritten where it stood", lines[3] == "page_ms = 2250")
    check("MODE_UNIX is rewritten", "MODE_UNIX = disabled" in lines and "MODE_UNIX = enabled" not in lines)
    check("the brightness line is removed (AUTO)", not any(l.startswith("brightness") for l in lines))
    check("freq_hold is added", "freq_hold = on" in lines)
    check("the comment and the untouched key are still there", lines[0] == "# my clock" and lines[1] == "MODE_ISO8601_STD = enabled")
    check("a sync comment records it", any(l.startswith("# synced ") and "4 settings from the clock's menu" in l for l in lines))
    check("the file keeps its CRLF line endings", "\n" not in new.replace("\r\n", ""))
    backups = glob.glob(os.path.join(d.hist, "config-backups", "config-*.txt"))
    check("the old file is kept as a backup", len(backups) == 1 and open(backups[0], newline="").read() == ORIG)
    check("no temporary file is left on the drive", sorted(os.listdir(d.drive)) == ["config.txt"], os.listdir(d.drive))
    m1 = os.stat(cfg).st_mtime_ns
    # The clock reads the file, drops those choices, and reports what is left: only brightness on AUTO.
    d.feed(sentence("PMCFG,6,1,brightness,")); d.feed(sentence("PMCFG,6,0,END,1"))
    time.sleep(1.0)
    check("a set the file already satisfies writes nothing", os.stat(cfg).st_mtime_ns == m1 and read() == new)
    # A damaged set is not used.
    d.feed("$PMCFG,7,1,page_ms,9999*00"); d.feed(sentence("PMCFG,7,0,END,1"))
    d.feed(sentence("PMCFG,8,2,page_ms,9999")); d.feed(sentence("PMCFG,8,0,END,1"))
    time.sleep(1.0)
    check("a set with a bad checksum, or one that does not start at 1, is not used", read() == new)
# What the owner wrote stays: a note after a value, a comment that begins like the sync line, the learned model.
NOTES = ("# synced with the workshop clock every Sunday\r\n"
         "page_ms = 2000   # how long a page shows\r\n"
         "freq_hold = off ; set by hand\r\n"
         "tc_a1 = -3.21e-2   # learned 2026-11\r\n"
         " tc_seed=on\r\n"
         "# synced 2026-11-12 08:45: 2 settings from the clock's menu (pccd)\r\n"
         "# synced 2026-11-12 08:44 by the clock      \r\n"
         "MODE_UNIX = enabled\r\n")
with Pccd(drive={"config.txt": NOTES}) as d:
    cfg = os.path.join(d.drive, "config.txt")
    wait_for(lambda: b"menu_export = on" in d.commands(), 8)
    items = [("page_ms", "2250"), ("freq_hold", "on")]
    for i, (k, v) in enumerate(items): d.feed(sentence("PMCFG,5,%d,%s,%s" % (i + 1, k, v)))
    d.feed(sentence("PMCFG,5,0,END,%d" % len(items)))
    wait_for(lambda: "config sync: wrote" in d.log(), 5)
    lines = open(cfg, newline="").read().split("\r\n")
    at = lambda l: lines.index(l) if l in lines else -9
    check("a note after a value is kept, on a line of its own above the setting",
          at("# how long a page shows") + 1 == at("page_ms = 2250") and at("; set by hand") + 1 == at("freq_hold = on"), lines)
    check("a comment of the owner that begins '# synced' is kept", lines[0] == "# synced with the workshop clock every Sunday", lines)
    marks = [l for l in lines if l.startswith("# synced 2")]
    check("the sync lines of before are replaced by one", len(marks) == 1 and "2 settings from the clock's menu (pccd)" in marks[0] and lines[-2] == marks[0], marks)
    check("the learned model is as it was, byte for byte", "tc_a1 = -3.21e-2   # learned 2026-11" in lines and " tc_seed=on" in lines, lines)
    m1 = os.stat(cfg).st_mtime_ns; new = open(cfg, newline="").read()
    d.feed(sentence("PMCFG,6,1,page_ms,2250")); d.feed(sentence("PMCFG,6,2,freq_hold,on")); d.feed(sentence("PMCFG,6,0,END,2"))
    d.feed(sentence("PMCFG,7,1,MODE_UNIX,enabled")); d.feed(sentence("PMCFG,7,0,END,1"))
    tab = d.ws(); d.feed("$GNTXT,done*00"); tab.lines(3, until=lambda o: any("GNTXT,done" in l for l in o))   # pccd has read them
    wait_for(lambda: not d.children(), 3)
    check("the same choices again write nothing", os.stat(cfg).st_mtime_ns == m1 and open(cfg, newline="").read() == new)
finish()
