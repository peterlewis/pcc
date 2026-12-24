# access_test.py: pccd answers this computer's own pages and programs, and nobody else.
# Run: python3 test/access_test.py ./pccd
import os, shutil, tempfile
from rig import Pccd, WS, check, finish, sentence, wait_for

APP, OLD, DEV, OTHER = "https://pcc.ptrl.ws", "https://peterlewis.github.io", "http://localhost:8771", "https://other.example"
web = tempfile.mkdtemp(prefix="pccd-web-")
with open(os.path.join(web, "index.html"), "w") as f: f.write("<title>app</title>")
with open(os.path.join(web, "a.js"), "w") as f: f.write("1")
with open(os.path.join(web, "manifest.webmanifest"), "w") as f: f.write("{}")

with Pccd("-w", web) as d:
    wait_for(lambda: b'"mounted":"' in d.get("/drive").body, 7)
    PATHS = ["/health", "/history?series=pos", "/history?series=stream", "/raw", "/drive", "/drive?file=config.txt", "/", "/a.js"]

    # ---- the name in the address bar ----
    mine = ["localhost", "localhost:%d" % d.port, "LocalHost:5000", "127.0.0.1:%d" % d.port, "[::1]:4192", ""]
    for h in mine:
        got = [d.get(p, host=h).status for p in ("/health", "/drive", "/")]
        check("answered: Host %r" % (h or "none"), got == [200] * 3, got)
    for h in ["other.example", "other.example:%d" % d.port, "localhost.other.example", "127.0.0.1.other.example", "0.0.0.0:%d" % d.port, "localhost:80x", "localhost@other.example"]:
        got = [d.get(p, host=h).status for p in PATHS] + [d.ws(host=h).status]
        check("refused: Host %r" % h, got == [403] * len(got), got)
    r = d.request("GET /health HTTP/1.1\r\nHost: localhost\r\nHost: other.example\r\n\r\n")
    check("refused: two Host lines", r.status == 403, r.status)

    r = d.get("/manifest.webmanifest")
    check("the app's manifest has its own type", r.status == 200 and r.headers.get("content-type") == "application/manifest+json", r.headers)

    # ---- the page that asks ----
    for o in (None, APP, OLD, DEV, "http://127.0.0.1:%d" % d.port, "http://[::1]:4192"):
        check("a WebSocket opens for %s" % (o or "a program"), d.ws(origin=o).status == 101)
    places = {"nothing special": "/", "the app's origin": "/?Origin:" + APP, "a local origin": "/?Origin:http://localhost/", "a local port": "/x?Origin:http://127.0.0.1:1/", "a WebSocket key": "/?Sec-WebSocket-Key:abc&Origin:" + APP}
    for o in (OTHER, "null", "http://localhost.other.example", "https://pcc.ptrl.ws.other.example"):
        got = {k: d.ws(path=p, origin=o).status for k, p in places.items()}
        check("no WebSocket for a page on %s, whatever its address holds" % o, set(got.values()) == {403}, got)
    r = d.ws(headers={"upgrade": "websocket", "connection": "Upgrade", "sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==", "sec-websocket-version": "13", "origin": APP})
    check("header names in lower case work", r.status == 101 and r.reply.headers.get("sec-websocket-accept") == "s3pPLMBiTxaQ9kYGzzhZRbK+xOo=")
    for p in PATHS[:6]:
        a, b, n = (d.get(p, origin=o).headers.get("access-control-allow-origin") for o in (APP, OTHER, None))
        check("%s may be read by the app's page only" % p, a == APP and b is None and n is None, (a, b, n))

    # ---- saving config.txt ----
    def save(origin, path="/drive?file=config.txt", body=b"page_ms = 1500\r\n"): return d.get(path, method="POST", origin=origin, body=body)
    def text(): return open(os.path.join(d.drive, "config.txt"), newline="").read()
    check("a save from another page is refused", save(OTHER).status == 403 and text() == "page_ms = 2000\r\n")
    check("a save that names no page is refused", save(None).status == 403 and text() == "page_ms = 2000\r\n")
    r = save(None, body=b"page_ms = 1\r\nOrigin: " + APP.encode() + b"\r\n")
    check("an origin inside the text does not count", r.status == 403 and text() == "page_ms = 2000\r\n", r.status)
    r = save(None, path="/drive?file=config.txt&Origin:" + APP)
    check("an origin inside the address does not count", r.status == 403 and text() == "page_ms = 2000\r\n", r.status)
    r = save(APP); check("a save from the app is stored", r.status == 200 and text() == "page_ms = 1500\r\n", (r.status, text()))
    check("only config.txt can be saved", d.get("/drive?file=other.txt", method="POST", origin=APP, body=b"x").status in (403, 404))

    # ---- the app inside another page ----
    check("another page cannot frame the app", d.get("/").headers.get("x-frame-options") == "DENY")

    # ---- what a program sends to the clock: printable characters, one whole line ----
    w = d.ws(); w.lines(0.3); before = len(d.commands())
    w.send(b"mode_text = \x01h\x7fi\xc3\xa9 \x1b[0m\r\npps = off\r\n")
    wait_for(lambda: b"\r\n" in d.commands()[before:], 2)
    sent = d.commands()[before:]
    check("characters a clock command cannot hold are left out", sent == b"mode_text = hi [0mpps = off\r\n", sent)
shutil.rmtree(web, ignore_errors=True)
finish()
