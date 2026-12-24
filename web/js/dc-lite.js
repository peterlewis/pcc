// dc-lite.js — a tiny, dependency-free runtime that replaces the Claude-Design
// React/Babel authoring shell for PCC Web. It binds a STATIC {{…}}-templated DOM to a
// controller's `state` + `renderVals()`, replicating the exact DC contract the app body
// (app-controller.js) was written against, with zero framework and zero network fetches.
//
// Contract replicated (verified against the prototype + its support.js runtime):
//   • ref="{{refX}}"                → this.ref('x')(el): caches el into this.els.x  (X → lc first)
//   • onClick|onInput|onChange|…="{{handler}}"  → event listener calling the current renderVals value
//   • style|disabled|value|any-attr="{{name}}"  → set from renderVals each render
//   • text  …{{name}}…             → substituted each render
//   • <sc-if value="{{cond}}">…</sc-if>  → subtree shown/hidden by the boolean renderVals value
//   • <sc-for list="{{items}}" as="r">…{{r.field}}…</sc-for>  → its one element, once for each item. A row belongs
//     to its item's `k` or `key` (else to its place in the list), stays while the list has it, and gets the new values.
//     In a row {{r.field}} is the item's, and any other name the page's. A row holds no <sc-if> and no other <sc-for>.
//     Outside a list a name has no dot.
//
// Design: scan the DOM ONCE on mount to collect binding points; each render re-runs
// renderVals() and updates only those points. Handlers are late-bound (read renderVals at
// event time) so closures created in renderVals stay fresh without re-attaching listeners.

const EVT = {
  onclick: 'click', oninput: 'input', onchange: 'change', onsubmit: 'submit',
  onmouseenter: 'mouseenter', onmouseleave: 'mouseleave', onmousedown: 'mousedown',
  onmouseup: 'mouseup', onmousemove: 'mousemove', onkeydown: 'keydown', onkeyup: 'keyup',
  onfocus: 'focus', onblur: 'blur', onwheel: 'wheel', onpointerdown: 'pointerdown',
  onpointermove: 'pointermove', onpointerup: 'pointerup',
  onpointerleave: 'pointerleave', onpointercancel: 'pointercancel',
};
const PH = /\{\{\s*([^}]+?)\s*\}\}/g;          // {{ name }}
const PARTS = /\{\{\s*([^}]+?)\s*\}\}/;       // the same, for split(): text, name, text, name, … text
const lcFirst = (s) => s.charAt(0).toLowerCase() + s.slice(1);

export class DcLite {
  constructor(props = {}) {
    this.props = props;
    this.state = {};
    this.els = {};
    this._binds = [];      // { el, attr, tmpl } or { text, tmpl }  (attr updated each render)
    this._ifs = [];        // { el, name } sc-if conditions
    this._fors = [];       // { anchor, listName, asVar, tmpl, rows } sc-for repeaters
    this._pending = false;
    this._cbs = [];
  }

  // ---- React-shaped API the app body calls -------------------------------------------
  setState(patch, cb) {
    const next = typeof patch === 'function' ? patch(this.state) : patch;
    Object.assign(this.state, next);
    if (cb) this._cbs.push(cb);
    if (!this._pending) {                 // coalesce to one microtask render
      this._pending = true;
      Promise.resolve().then(() => {
        this._pending = false;
        this.render();
        const cbs = this._cbs; this._cbs = [];
        for (const f of cbs) { try { f(); } catch (e) { console.error(e); } }
      });
    }
  }
  forceUpdate() { this.setState({}); }

  // stable per-name ref callback → caches the element into this.els (matches the prototype)
  ref(name) {
    (this._refs || (this._refs = {}));
    if (!this._refs[name]) {
      this._refs[name] = (el) => {
        if (el) { this.els[name] = el; if (this.ready) this.initEl && this.initEl(name, el); }
        else { delete this.els[name]; this.dropEl && this.dropEl(name); }
      };
    }
    return this._refs[name];
  }

  // ---- mount -------------------------------------------------------------------------
  async mount(root) {
    this.root = root;
    this._scan(root);                 // establishes refs (this.els populated) + collects binds
    this.render();                    // first paint of dynamic content
    if (this.componentDidMount) await this.componentDidMount();
  }

  // walk the tree once; wire refs + events immediately, record attr/text/if bindings
  _scan(node) {
    if (node.nodeType === 3) {        // text node
      if (node.nodeValue && node.nodeValue.includes('{{')) {
        this._binds.push({ text: node, tmpl: node.nodeValue });
      }
      return;
    }
    if (node.nodeType !== 1) return;

    const tag = node.tagName.toLowerCase();
    if (tag === 'sc-if') {
      const raw = node.getAttribute('value') || '';
      const m = PH.exec(raw); PH.lastIndex = 0;
      const name = m ? m[1].trim() : null;
      // replace <sc-if> with a plain wrapper that carries display:contents so layout is
      // unaffected when shown; toggled to display:none when the condition is false.
      const wrap = document.createElement('div');
      wrap.style.display = 'contents';
      while (node.firstChild) wrap.appendChild(node.firstChild);
      node.replaceWith(wrap);
      if (name) this._ifs.push({ el: wrap, name });
      this._scan(wrap);
      return;
    }

    if (tag === 'sc-for') {
      // The template's children are kept apart (not scanned here) and cloned for each row at render time.
      const mL = PH.exec(node.getAttribute('list') || ''); PH.lastIndex = 0;
      const listName = mL ? mL[1].trim() : null;
      const asVar = node.getAttribute('as') || 'item';
      const tmpl = document.createElement('template');
      while (node.firstChild) tmpl.content.appendChild(node.firstChild);
      // Alone in its parent, a list needs no element of its own: its rows are the parent's children, for the CSS and
      // for a screen reader.
      let anchor = node.parentNode;
      const near = Array.from(anchor.childNodes).filter((n) => n !== node);
      if (near.every((n) => n.nodeType === 8 || (n.nodeType === 3 && !n.nodeValue.trim()))) { for (const n of near) n.remove(); node.remove(); }
      else { anchor = document.createElement('div'); anchor.style.display = 'contents'; node.replaceWith(anchor); }
      if (listName) this._fors.push({ anchor, listName, asVar, tmpl, rows: new Map() });
      return;
    }

    // attributes: ref / on* / dynamic {{}} values
    const toRemove = [];
    for (const at of Array.from(node.attributes)) {
      const an = at.name.toLowerCase(), av = at.value;
      if (an === 'ref') {                                   // ref="{{refX}}"
        const m = PH.exec(av); PH.lastIndex = 0;
        if (m) {
          const key = lcFirst(m[1].trim().replace(/^ref/, ''));
          this.ref(key)(node);                              // cache el now (static DOM)
        }
        toRemove.push(at.name);
      } else if (EVT[an] && av.includes('{{')) {            // onClick="{{handler}}"
        const m = PH.exec(av); PH.lastIndex = 0;
        const key = m[1].trim();
        node.addEventListener(EVT[an], (e) => {
          const fn = this._rv && this._rv[key];
          if (typeof fn === 'function') return fn(e);
        });
        toRemove.push(at.name);
      } else if (an.startsWith('hint-placeholder')) {
        toRemove.push(at.name);                             // DC authoring hint — drop
      } else if (av.includes('{{')) {                       // dynamic attribute value
        this._binds.push({ el: node, attr: at.name, tmpl: av });
      }
    }
    for (const n of toRemove) node.removeAttribute(n);

    for (const c of Array.from(node.childNodes)) this._scan(c);
  }

  // ---- render ------------------------------------------------------------------------
  render() {
    const rv = this.renderVals ? this.renderVals() : {};
    this._rv = rv;

    for (const cond of this._ifs) {
      cond.el.style.display = rv[cond.name] ? 'contents' : 'none';
    }

    for (const b of this._binds) {
      if (b.text) {
        b.text.nodeValue = b.tmpl.replace(PH, (_, k) => fmt(rv[k.trim()]));
      } else {
        const v = (b.tmpl.trim().match(/^\{\{\s*([^}]+?)\s*\}\}$/))   // pure single placeholder?
          ? rv[b.tmpl.trim().slice(2, -2).trim()]
          : b.tmpl.replace(PH, (_, k) => fmt(rv[k.trim()]));
        applyAttr(b.el, b.attr, v);
      }
    }

    for (const f of this._fors) this._renderRows(f, Array.isArray(rv[f.listName]) ? rv[f.listName] : []);
  }

  // Bring a list's rows up to date. Only what changed is touched: a log of 240 lines that gets one more puts one
  // row in the page, and a row that stays keeps its element, so a focus in it stays too.
  _renderRows(f, items) {
    const had = f.rows, rows = f.rows = new Map();
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      let key = String((item && (item.k ?? item.key)) ?? '#' + i);
      for (let n = 2, name = key; rows.has(key); n++) key = name + '\0' + n;     // two of one name: the second is a row of its own
      const row = had.get(key) || this._newRow(f);
      if (!row) return;
      row.item = item;
      for (const b of row.binds) {
        const v = b.read(item, this._rv);
        if (v === b.last && !b.user) continue;
        b.last = v;
        if (b.text) b.text.nodeValue = v; else applyAttr(b.el, b.attr, v);
      }
      rows.set(key, row);
    }
    for (const [key, row] of had) if (rows.get(key) !== row) row.el.remove();
    let at = f.anchor.firstChild;
    for (const { el } of rows.values()) { if (el === at) at = at.nextSibling; else f.anchor.insertBefore(el, at); }
  }

  // One row: its element, and where its item's values go in it.
  _newRow(f) {
    const first = f.tmpl.content.firstElementChild; if (!first) return null;
    const row = { el: first.cloneNode(true), item: null, binds: [] };
    const bind = (b) => row.binds.push({ ...b, last: PH });          // PH: no value yet, not even undefined
    const walk = (node) => {
      if (node.nodeType === 3) {
        if (node.nodeValue.includes('{{')) bind({ text: node, read: reader(node.nodeValue, f.asVar, false) });
        return;
      }
      if (node.nodeType !== 1) return;
      for (const at of Array.from(node.attributes)) {
        const an = at.name.toLowerCase(), av = at.value, bound = av.includes('{{');
        if (EVT[an] && bound) {
          const read = reader(av, f.asVar, true);           // the handler of the row's present item, as at the top level
          node.addEventListener(EVT[an], (e) => { const fn = read(row.item, this._rv); if (typeof fn === 'function') return fn(e); });
          node.removeAttribute(at.name);
        } else if (an === 'ref' || an.startsWith('hint-placeholder')) node.removeAttribute(at.name);
        // What a user can change in the page as well (`user`) is set at each render, not only when its value changes.
        else if (bound) bind({ el: node, attr: at.name, read: reader(av, f.asVar, true), user: an === 'value' || an === 'checked' || an === 'defaultvalue' });
      }
      for (const c of Array.from(node.childNodes)) walk(c);
    };
    walk(row.el);
    return row;
  }
}

// A template text → a function (item, page values) → its value. {{r.name}} is the item's, any other name the page's.
// `raw`: a lone {{name}} keeps its type (a handler, true or false); all else is text.
function reader(tmpl, as, raw) {
  const parts = tmpl.split(PARTS);
  const get = parts.map((p, i) => {
    if (i % 2 === 0) return null;
    if (p === as) return (item) => item;
    if (!p.startsWith(as + '.')) return (item, rv) => (rv ? rv[p] : undefined);
    const name = p.slice(as.length + 1);
    return (item) => (item == null ? undefined : item[name]);
  });
  if (raw && parts.length === 3 && !parts[0].trim() && !parts[2].trim()) return get[1];
  return (item, rv) => parts.map((p, i) => (i % 2 ? fmt(get[i](item, rv)) : p)).join('');
}

// set an attribute/property the way the DOM expects (booleans, form values, style)
export function applyAttr(el, attr, v) {
  if (attr === 'disabled' || attr === 'checked' || attr === 'hidden' || attr === 'selected') {
    if (v) el.setAttribute(attr, ''); else el.removeAttribute(attr);
    el[attr] = !!v;
    return;
  }
  // defaultValue: what a field starts with. It follows a new default until the user has typed something else.
  if (attr === 'defaultvalue') {
    if (el.ownerDocument && el.ownerDocument.activeElement === el) return;
    const s = v == null ? '' : String(v);
    if (el.value === (el._default ?? '')) el.value = s;
    el._default = s;
    return;
  }
  if (attr === 'value' && ('value' in el)) { if (el.value !== v) el.value = v == null ? '' : v; return; }
  if (v == null || (v === false && !attr.startsWith('aria-'))) el.removeAttribute(attr);      // aria-checked="false" says something
  else el.setAttribute(attr, v === true && !attr.startsWith('aria-') ? '' : String(v));
}

function fmt(v) { return v == null || v === false ? '' : String(v); }
