# release_test.py: what the release workflow asks first, `dist.sh agrees <tag>`: the tag, the version in pccd.c and
# the notes file belong together. A tag on a commit that still has the version before it would publish programs
# that no installed copy takes, because each one would call the update its own version.
# It works on copies in a temporary folder.
# Run: python3 test/release_test.py
import os, re, shutil, subprocess, tempfile
from rig import check, finish

HERE = os.path.dirname(os.path.abspath(__file__)); SRC = os.path.dirname(HERE)
with open(os.path.join(SRC, "pccd.c")) as f: CODE = f.read()
NOW = re.search(r'^#define PCCD_VERSION "([^"]*)"', CODE, re.M).group(1)


def agrees(tag, version, notes=()):
    """A folder with this version in pccd.c and these notes files: what does dist.sh say to `tag`? (exit code, text)"""
    d = tempfile.mkdtemp(prefix="pccd-release-test-")
    shutil.copy(os.path.join(SRC, "dist.sh"), d)
    with open(os.path.join(d, "pccd.c"), "w") as f: f.write(CODE.replace('PCCD_VERSION "%s"' % NOW, 'PCCD_VERSION "%s"' % version, 1))
    for n in notes: open(os.path.join(d, n), "w").close()
    r = subprocess.run(["bash", os.path.join(d, "dist.sh"), "agrees"] + ([tag] if tag else []), capture_output=True, text=True)
    left = sorted(os.listdir(d)); shutil.rmtree(d)
    return r.returncode, (r.stdout + r.stderr).strip(), left


code, said, left = agrees("pccd-v1.2.3", "1.2.3", ["RELEASE_NOTES_v1.2.3.md"])
check("the tag of the version in the program, with its notes", code == 0, said)
check("...and it builds nothing", left == ["RELEASE_NOTES_v1.2.3.md", "dist.sh", "pccd.c"], left)
code, said, _ = agrees("pccd-v1.2.4", "1.2.3", ["RELEASE_NOTES_v1.2.3.md", "RELEASE_NOTES_v1.2.4.md"])
check("a tag for another version than the program has is refused", code == 1 and "pccd-v1.2.3" in said and "pccd-v1.2.4" in said, (code, said))
code, said, _ = agrees("pccd-v1.2.3", "1.2.3", ["RELEASE_NOTES_next.md"])
check("without the notes of that version it is refused", code == 1 and "RELEASE_NOTES_v1.2.3.md" in said, (code, said))
code, said, _ = agrees("", "1.2.3", ["RELEASE_NOTES_v1.2.3.md"])
check("without a tag it is refused", code == 1, (code, said))
code, said, _ = agrees("v1.2.3", "1.2.3", ["RELEASE_NOTES_v1.2.3.md"])
check("a tag that is no pccd tag is refused", code == 1, (code, said))
check("the notes of the version that this program has are there",
      os.path.exists(os.path.join(SRC, "RELEASE_NOTES_v%s.md" % NOW)), NOW)
finish()
