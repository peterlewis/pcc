// index.html in Node: its markup, filled by dc-lite.js with what the app says right now. A test sees the page as a
// person or a screen reader would: what can be seen, what each control is called, and which state it is in.
import { readFileSync } from 'node:fs';
import { document as paper, h } from './dom.mjs';
import { DcLite } from '../js/dc-lite.js';

const VOID = new Set(['input', 'br', 'img', 'hr', 'meta', 'link', 'source', 'wbr']);
const WORDS = { amp: '&', lt: '<', gt: '>', quot: '"', nbsp: '\u00a0', deg: '°' };
const plain = (s) => s.replace(/&(?:#(\d+)|#x([\da-f]+)|(\w+));/gi, (all, dec, hex, word) => (word ? WORDS[word] ?? all : String.fromCodePoint(dec ? +dec : parseInt(hex, 16))));

/// The elements of a piece of HTML. It stops at a tag that is closed in the wrong place, as no browser does.
export function parse(html) {
    const root = h('body'), open = [root];
    for (const m of html.matchAll(/<!--[\s\S]*?-->|<\/([\w-]+)\s*>|<([\w-]+)((?:\s+[\w:-]+(?:="[^"]*")?)*)\s*(\/?)>|[^<]+/g)) {
        const [all, close, tag, attrs, self] = m, at = open.at(-1);
        if (close) {
            if (at.tagName !== close.toUpperCase()) throw new Error(`</${close}> closes <${at.tagName.toLowerCase()}>, line ${html.slice(0, m.index).split('\n').length}`);
            open.pop();
        } else if (tag) {
            const el = h(tag, Object.fromEntries([...attrs.matchAll(/([\w:-]+)(?:="([^"]*)")?/g)].map((a) => [a[1].toLowerCase(), plain(a[2] ?? '')])));
            at.appendChild(el);
            if (!self && !VOID.has(tag)) open.push(el);
        } else if (!all.startsWith('<!--')) at.appendChild(h('i', {}, plain(all)).firstChild);
    }
    if (open.length !== 1) throw new Error(`<${open.at(-1).tagName.toLowerCase()}> is never closed`);
    return root;
}

const file = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const body = file.slice(file.indexOf('<body>') + 6, file.indexOf('</body>')).replace(/<script[\s\S]*?<\/script>|<noscript>[\s\S]*?<\/noscript>/g, '');

/// The page of this app as it is now.
export function show(app) {
    const view = new DcLite(), root = parse(body), had = globalThis.document.createElement;
    view.ref = () => () => {};
    view.renderVals = () => app.renderVals();
    globalThis.document.createElement = paper.createElement;
    try { view._scan(root); view.render(); } finally { globalThis.document.createElement = had; }
    return root;
}

const has = (el, name) => el.attributes.some((a) => a.name === name);
const gone = (el) => el.style.display === 'none' || has(el, 'hidden') || has(el, 'inert');
/// The elements that can be seen and used, in reading order. `test` picks: a tag, a .class, or a function.
export function all(el, test = () => true, out = []) {
    const want = typeof test === 'function' ? test : test.startsWith('.') ? (e) => (e.getAttribute('class') || '').split(/\s+/).includes(test.slice(1)) : (e) => e.tagName === test.toUpperCase();
    for (const c of el.childNodes) if (c.nodeType === 1 && !gone(c)) { if (want(c)) out.push(c); all(c, want, out); }
    return out;
}
export const one = (el, test) => { const found = all(el, test); if (found.length !== 1) throw new Error(`${found.length} of ${test}`); return found[0]; };
/// Its words, without what is not shown.
export const words = (el) => el.childNodes.map((c) => (c.nodeType === 3 ? c.nodeValue : c.nodeType === 1 && !gone(c) ? words(c) : '')).join(' ').replace(/\s+/g, ' ').trim();
/// What a screen reader calls it.
export function name(el) {
    let label = el;
    while (label && label.tagName !== 'LABEL') label = label.parentNode;
    return (el.getAttribute('aria-label') || (label && words(label)) || words(el) || '').trim();
}
export { has };

const CONTROLS = ['BUTTON', 'INPUT', 'SELECT', 'TEXTAREA', 'A'];
/// The modules of this section.
export function room(app, section) { app.go(section); return one(show(app), '.room'); }
/// All of its page: on FACE that is the clock too, and the readouts everywhere.
export function page(app, section) { app.go(section); return one(show(app), '.page'); }
/// Its control with this name.
export function control(app, section, label) {
    const found = all(page(app, section), (el) => CONTROLS.includes(el.tagName) && name(el) === label);
    if (found.length !== 1) throw new Error(`${section} has ${found.length} controls called "${label}"`);
    return found[0];
}
/// Whether it is off: by itself, or because the whole group is.
export const off = (el) => has(el, 'disabled') || (!!el.parentNode && el.parentNode.nodeType === 1 && up(el.parentNode));
const up = (el) => (el.tagName === 'FIELDSET' && has(el, 'disabled')) || (!!el.parentNode && el.parentNode.nodeType === 1 && up(el.parentNode));
/// Every control of a page.
export const controls = (app, section) => all(page(app, section), (el) => CONTROLS.includes(el.tagName));
/// Press it, as a person does.
export function press(app, section, label) {
    const el = control(app, section, label);
    if (off(el)) throw new Error(`"${label}" cannot be pressed`);
    el.fire('click');
}
/// Press it on its page, and come back.
export function pressOn(app, section, label) { const at = app.state.section; press(app, section, label); app.go(at); }
/// Put a value into it: 'input' while the person types or drags, 'change' at the end. Returns what the field has then.
export function enter(app, section, label, value, event = 'input') {
    const el = control(app, section, label);
    if (off(el)) throw new Error(`"${label}" cannot be changed`);
    el.value = value; el.fire(event);
    return el.value;
}

/// The real page, kept: while the test `t` runs the app writes into it, as in a browser. Its elements can have the focus.
export function live(app, t) {
    const view = new DcLite(), root = parse(body), engine = Object.getPrototypeOf(Object.getPrototypeOf(app)), draw = engine.render, make = globalThis.document.createElement, Element = Object.getPrototypeOf(root), css = globalThis.getComputedStyle;
    const inside = (el) => el.childNodes.flatMap((n) => (n.nodeType === 1 ? [n, ...inside(n)] : []));
    const is = (el, one) => (one === ':disabled' ? !!off(el) : one === 'a[href]' ? el.tagName === 'A' && has(el, 'href') : one.endsWith(':enabled') ? el.tagName === one.slice(0, -8).toUpperCase() && !off(el) : (el.getAttribute('class') || '').split(/\s+/).includes(one.slice(1)));
    Object.defineProperties(Element, Object.fromEntries(Object.entries({
        parentElement: { get() { return this.parentNode; } }, isConnected: { get() { for (let p = this; p; p = p.parentNode) if (p === root) return true; return false; } },
        offsetParent: { get() { for (let p = this; p; p = p.parentNode) { if (p.style.display === 'none') return null; if (p === root) return root; } return null; } },
        matches: { value(q) { return q.split(', ').some((o) => is(this, o)); } }, querySelectorAll: { value(q) { return inside(this).filter((el) => el.matches(q)); } },
        focus: { value() { globalThis.document.activeElement = this; } },
    }).map(([k, d]) => [k, { ...d, configurable: true }])));
    // The one style that the app asks for here: is a control hidden while it is disabled? The kit's own rules say so.
    const kit = readFileSync(new URL('../css/pcc-components.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    const hides = [...kit.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter((m) => /(^|[;\s])visibility:\s*hidden/.test(m[2])).flatMap((m) => m[1].split(',').map((s) => s.trim().match(/^\.([\w-]+):disabled$/)?.[1]).filter(Boolean));
    let asked = 0; globalThis.getComputedStyle = (el) => (el instanceof Element.constructor ? (asked++, { visibility: off(el) && hides.some((c) => is(el, '.' + c)) ? 'hidden' : 'visible' }) : css(el));
    view.ref = () => () => {}; view.renderVals = () => app.renderVals();
    const write = () => { globalThis.document.createElement = paper.createElement; try { draw.call(view); } finally { globalThis.document.createElement = make; } };
    globalThis.document.createElement = paper.createElement; try { view._scan(root); } finally { globalThis.document.createElement = make; }
    engine.render = function () { if (this === app) write(); else draw.call(this); }; write();
    app.els.main = inside(root).find((el) => el.tagName === 'MAIN');
    t.after(() => { engine.render = draw; globalThis.getComputedStyle = css; globalThis.document.activeElement = null; for (const k of ['parentElement', 'isConnected', 'offsetParent', 'matches', 'querySelectorAll', 'focus']) delete Element[k]; });
    return { root, find: (label) => all(root, (el) => CONTROLS.includes(el.tagName) && name(el) === label)[0], get asked() { return asked; } };
}
