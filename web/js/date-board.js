// date-board.js: the date row and the two buttons, both by the clock's own date board. The image that is flashed runs in an emulated
// processor (emu/dateboard) and gets the bytes that the time board's firmware sends. What its pins light is what the app
// draws.
//
// A second of a board takes 45 ms here, and nearly all of it goes into the same scan again and again. So a board runs
// only when somebody looks, until it has settled after the last byte. The rest of its time would change nothing: without
// a byte, a button or a turn of the clock its picture stays (emu/dateboard/look_check.mjs).
import { DateBoard, HZ, turnCell } from '../emu/dateboard/dateboard.mjs?v=1';

const CUT = 3, LATCH = 4;                                       // kinds of what is on the line: 1 a send by DMA, 2 a blocking one
const LOAD = 0x90, CRC = 0x9d, SHOW = 0x92, RATE = 0x91, BALANCE = 0x94;
const START = 25e-3;                                            // s: it looks at the hinge fifty times a second
const SETTLED = 7000;                                           // us after the last byte (6000 at most, at any rate)
const LIT = 5.5e-3;                                             // s: the slowest scan, and the deepest balance, come back to a digit after 5 ms

const rowAt = (bytes) => bytes.findIndex((b) => b === LOAD || b === CRC);
// The board takes a moment to write its checksum. A row that stops that one can come too early, and is lost: is line[i] so?
const early = (line, i) => line[i - 1]?.kind === CUT && line[i - 2]?.bytes[0] === CRC;

/// The text of a row on the line. It ends with a line feed (show it at the latch) or with 0x92 (show it now). The board
/// has ten digits and one place for a point, that of the last one. null: these bytes are no row.
export function rowText(bytes) {
    const from = rowAt(bytes);
    if (from < 0) return null;
    let text = '', point = 0;
    for (const c of bytes.subarray(from + 1)) {
        if (c === 0x0a || c === 0 || c > 0x7f) break;
        if (c === 0x2e) point = text.length; else text += c >= 32 && c < 127 ? String.fromCharCode(c) : ' ';
    }
    text = text.slice(0, 10);
    return point && point <= 10 ? text.slice(0, point) + '.' + text.slice(point) : text;
}
/// The same row with another text.
export const withText = (bytes, text) => Uint8Array.from([LOAD, ...Array.from(text, (c) => c.charCodeAt(0)), bytes.at(-1)]);

/// Two boards on one line, because each stands its digits by the switch in the hinge: one is in a folded clock and one in
/// an open one. A face takes the lamps of the one that is in its pose.
export class DateRow {
    constructor(image) {
        this.sum = 'd ' + Array.from(image.slice(-4), (b) => b.toString(16).padStart(2, '0')).join('');      // the row that the board writes itself: its checksum
        this.boards = [true, false].map((folded) => { const b = new DateBoard(image); b.turn(folded); return b; });
        this.rows = { laid: 0, lit: 0 };       // the number of the row that came last, and of the one that is lit
        this.start();
    }
    /// Power comes on.
    start() {
        for (const b of this.boards) { b.boot(); b.run(START); }
        this.line = []; this.has = {}; this.text = this.next = ''; this.rows.lit = ++this.rows.laid;
        this.lamps = this.boards.map(lampsOf);
    }
    /// Something goes over the line: { kind, bytes, us }, with the time in microseconds, modulo 2^32.
    put(sent) {
        this.line.push(sent);
        const { rows } = this;
        if (sent.kind === LATCH) { this.text = this.next; rows.lit = rows.laid; }
        else if (sent.kind !== CUT && rowAt(sent.bytes) >= 0) {
            this.next = sent.bytes[rowAt(sent.bytes)] === CRC ? this.sum : rowText(sent.bytes);
            rows.laid++;
            if (sent.bytes.at(-1) === SHOW) { this.text = this.next; rows.lit = rows.laid; }
        }
        if (this.line.length > 256) this.trim();
    }
    /// What is lit: [folded, open], each { byte, dp } as dateCells() has them. `text` is the row in words.
    look() {
        if (!this.line.length) return this.lamps;
        this.trim();
        if (this.news()) this.run();
        this.line = [];
        return this.lamps;
    }
    run() {
        const { line } = this;
        // A board that waits for a latch takes any byte for it, the first of a row too. So one goes ahead: a board that does
        // not wait leaves it. It is 10 ms ahead, so that a stop does not meet it.
        if (line[0].kind !== LATCH) line.unshift({ kind: LATCH, bytes: [0xfe], us: (line[0].us - 1e4) >>> 0 });
        for (const b of this.boards) {
            let awake = 0, us = line[0].us;
            const run = (time) => { const n = Math.min(time, awake); b.run(n / 1e6); awake -= n; };
            for (const { kind, bytes, us: at } of line) {
                run((at - us) >>> 0); us = at;
                if (kind === CUT) b.cut(b.now); else awake = (b.send(bytes) - b.now) / HZ * 1e6 + SETTLED;
            }
            run(Infinity);
        }
        this.lamps = this.boards.map(lampsOf);
    }
    // Is there anything on the line that the boards do not have? The clock sends its row every second, and a date is the same
    // all day. Keeps what they have after it: `row` is lit, `next` waits for the latch or is the same.
    news() {
        let news = false, { has } = this;
        for (const [i, { kind, bytes }] of this.line.entries()) {
            const at = kind === CUT || kind === LATCH ? -1 : rowAt(bytes);
            if (kind === CUT) { news = true; has = {}; }                       // it may have come in half
            else if (kind === LATCH) { news ||= has.row !== has.next; has.row = has.next; }
            else if (at >= 0) {
                const row = bytes.subarray(at, -1).join();
                news ||= has.row !== row || has.next !== row;
                has.next = early(this.line, i) ? null : row; if (bytes.at(-1) === SHOW) has.row = has.next;
            } else { const value = bytes.join(); news ||= has[bytes[0]] !== value; has[bytes[0]] = value; }
        }
        this.has = has;
        return news;
    }
    // A minute of rows can wait here. The boards need the last one that was shown with all that came after it, and from
    // before it the last rate and the last balance table. A send that was stopped does not count, but one that this row has
    // stopped comes with it: its last byte still went out, and this row began that much later.
    trim() {
        const { line } = this; let i = line.length, latched = false, stopped = false, from = 0; const before = new Map();
        while (i-- > 0) {
            const { kind, bytes } = line[i];
            if (kind === LATCH) latched = true;
            else if (kind === CUT) stopped = true;
            else {
                const row = rowAt(bytes) >= 0;
                if (!from && row) {
                    if (!stopped && (latched || bytes.at(-1) === SHOW)) {
                        while (line[i - 1]?.kind === CUT) i -= 2;
                        if (i <= 0) return;
                        from = i;
                    }
                    latched = false;
                }
                else if (from && !row && !stopped && !before.has(bytes[0])) before.set(bytes[0], bytes);
                if (kind === 1) stopped = false;
            }
        }
        if (!from) return;
        const us = (line[from].us - 1e4) >>> 0, first = [RATE, BALANCE].filter((c) => before.has(c)).map((c) => ({ kind: 2, bytes: before.get(c), us }));   // ahead, so that a stop does not meet them
        this.line = [...first, ...line.slice(from)];
    }
}

const MS = HZ / 1000;
const LEAST = 40;                                               // ms: it looks at the buttons every 20 ms, so a shorter press could be over before
const REST = 60;                                                // ms after a release: it has looked again, and has sent what it had to

/// The two buttons, 1 and 2 as the firmware counts them. A board of their own reads them. It gets no rows, because they
/// change nothing on the buttons (emu/dateboard/buttons_check.mjs), and it runs only while one is down.
export class Buttons {
    constructor(image) {
        this.board = new DateBoard(image); this.sent = [];
        this.board.onByte = (byte) => this.sent.push(byte);
        this.start();
    }
    /// Power comes on, with no button down. The board starts with the first press.
    start() { this.on = false; this.down = {}; this.edges = []; this.free = { 1: 0, 2: 0 }; this.rest = 0; this.sent.length = 0; for (const n of [1, 2]) this.board.press(n, false); }
    turn(folded) { this.board.turn(folded); }
    /// A press, of `least` ms at least.
    press(n, least = LEAST) {
        if (this.down[n]) return;
        if (!this.on) { this.on = true; this.board.boot(); this.board.run(START); }
        this.down[n] = true; this.edge(n, true, least);
    }
    letGo(n) { if (this.down[n]) { this.down[n] = false; this.edge(n, false, LEAST); } }
    // The board's time stands still between two frames of the page, so what happens there gets its time here.
    edge(n, down, least) {
        const at = Math.max(this.board.now, this.free[n]);
        this.edges.push({ n, down, at }); this.edges.sort((a, b) => a.at - b.at);
        this.free[n] = at + least * MS;
    }
    get awake() { return !!this.edges.length || this.down[1] || this.down[2] || this.board.now < this.rest; }
    /// `ms` pass. The bytes that the board has sent to the time board in them.
    run(ms) {
        const { board, edges } = this, end = board.now + ms * MS;
        while (this.awake && board.now < end) {
            while (edges.length && edges[0].at <= board.now) { const { n, down } = edges.shift(); board.press(n, down); this.rest = board.now + REST * MS; }
            board.runTo(Math.min(end, edges[0]?.at ?? end));
        }
        return this.sent.splice(0);
    }
}

// The lamps in the frame in which the app draws the board, that of the folded clock. There the board hangs upside down.
function lampsOf(board) {
    const cells = board.pins.turned ? board.row(LIT) : board.row(LIT).reverse().map((c) => ({ segments: turnCell(c.segments), point: c.point }));
    return { byte: cells.map((c) => c.segments), dp: cells.map((c) => c.point) };
}
