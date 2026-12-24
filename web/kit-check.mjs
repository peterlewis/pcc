// kit-check.mjs: does a page hold to the kit (css/pcc-components.css)? build.mjs stops at what this finds in index.html,
// and test/kit.test.mjs runs it too. kit.html shows every part and its name.

const bare = (css) => css.replace(/\/\*[\s\S]*?\*\//g, '');
/// The classes that a style sheet has rules for.
export const classes = (css) => new Set([...bare(css).replace(/\{[^{}]*\}/g, ' ').matchAll(/\.([a-z][\w-]*)/g)].map((m) => m[1]));
/// The classes on a page.
export const used = (html) => new Set([...html.matchAll(/\bclass="([^"]*)"/g)].flatMap((m) => m[1].split(/\s+/)).filter(Boolean));

/// What is wrong, a line each. `base` is base.css, which has the few rules that need no part of the kit.
export function faults(html, kit, base) {
  const have = classes(kit), other = classes(base), shown = used(html), line = (m) => 'line ' + html.slice(0, m.index).split('\n').length;
  const words = (m) => m[1].replace(/<[^>]+>/g, '').replace(/&#?\w+;/g, '.').replace(/\s+/g, ' ').trim();
  return [
    ...[...html.matchAll(/\sstyle(?:-\w+)?="[^"]*"/g)].map((m) => `${line(m)}: ${m[0].trim()}: use a part of the kit`),
    ...[...shown].filter((c) => !have.has(c) && !other.has(c)).map((c) => `.${c}: the kit does not have it`),
    ...[...have].filter((c) => !shown.has(c)).map((c) => `.${c}: nothing on the page uses it, take it out of the kit`),
    ...[...html.matchAll(/<p class="(?:legend|note)[^"]*"[^>]*>([\s\S]*?)<\/p>/g)].filter((m) => words(m).length > 170).map((m) => `${line(m)}: ${words(m).length} letters, and an explanation has room for 170: ${words(m).slice(0, 50)}…`),
  ];
}
