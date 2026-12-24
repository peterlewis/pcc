// A document of three small classes: enough for dc-lite.js to mount a template in Node, and for a test to look at the result.
class Node {
    parentNode = null; childNodes = [];
    get firstChild() { return this.childNodes[0] ?? null; }
    get firstElementChild() { return this.childNodes.find((n) => n.nodeType === 1) ?? null; }
    get nextSibling() { const c = this.parentNode?.childNodes; return (c && c[c.indexOf(this) + 1]) ?? null; }
    get textContent() { return this.childNodes.map((n) => n.textContent).join(''); }
    set textContent(v) { for (const n of [...this.childNodes]) n.remove(); if (v) this.appendChild(new Text(v)); }
    remove() { const c = this.parentNode?.childNodes; if (c) c.splice(c.indexOf(this), 1); this.parentNode = null; }
    insertBefore(n, at) {
        n.remove();
        this.childNodes.splice(at ? this.childNodes.indexOf(at) : this.childNodes.length, 0, n);
        n.parentNode = this; document.moves++;
        return n;
    }
    appendChild(n) { return this.insertBefore(n, null); }
    replaceWith(n) { this.parentNode.insertBefore(n, this); this.remove(); }
    copyChildren(from) { for (const c of from.childNodes) this.appendChild(c.cloneNode(true)); return this; }
}
class Text extends Node {
    nodeType = 3;
    constructor(v) { super(); this.nodeValue = v; }
    get textContent() { return this.nodeValue; }
    cloneNode() { return new Text(this.nodeValue); }
}
class Element extends Node {
    nodeType = 1; style = {}; attributes = []; listeners = {}; ownerDocument = document;
    constructor(tag) {
        super(); this.tagName = tag.toUpperCase();
        if (tag === 'template') this.content = new Element('fragment');
        if (tag === 'input' || tag === 'textarea') { let v = ''; Object.defineProperty(this, 'value', { get: () => v, set: (x) => { v = x == null ? '' : String(x); } }); }      // always a text
    }
    getAttribute(n) { return this.attributes.find((a) => a.name === n)?.value ?? null; }
    setAttribute(n, v) { if (n === 'value' && 'value' in this) this.value = String(v); const a = this.attributes.find((x) => x.name === n); if (a) a.value = String(v); else this.attributes.push({ name: n, value: String(v) }); }
    removeAttribute(n) { this.attributes = this.attributes.filter((a) => a.name !== n); }
    addEventListener(t, fn) { (this.listeners[t] ??= []).push(fn); }
    fire(t, more = {}) { for (const fn of this.listeners[t] || []) fn({ type: t, target: this, ...more }); }
    cloneNode() { const e = new Element(this.tagName.toLowerCase()); for (const a of this.attributes) e.setAttribute(a.name, a.value); return e.copyChildren(this); }
}

/// `moves` counts the nodes that were put somewhere.
export const document = { moves: 0, activeElement: null, createElement: (tag) => new Element(tag) };
/// h('span', { class: 'v' }, '{{r.val}}', h('b'))
export const h = (tag, attrs = {}, ...children) => {
    const e = new Element(tag);
    for (const [n, v] of Object.entries(attrs)) e.setAttribute(n, v);
    for (const c of children) e.appendChild(typeof c === 'string' ? new Text(c) : c);
    return e;
};
