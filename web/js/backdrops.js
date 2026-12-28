// backdrops.js: the colours behind the clock on the stage. The sky by the height of the sun, five paints, and a colour of
// your own. Colours are mixed in OKLab, where equal steps look equal.

const lin = (c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4), gam = (c) => (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055);
/// '#rrggbb' as OKLab, [L, a, b].
export function lab(hex) {
    const [r, g, b] = [1, 3, 5].map((i) => lin(parseInt(hex.slice(i, i + 2), 16) / 255));
    const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b), m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b), s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
    return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s];
}
/// OKLab as '#rrggbb'.
export function hex([L, a, b]) {
    const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3, m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3, s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
    const rgb = [4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s, -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s, -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s];
    return '#' + rgb.map((c) => Math.round(255 * Math.min(1, Math.max(0, gam(c)))).toString(16).padStart(2, '0')).join('');
}
const mix = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);
/// Darker, with the hue kept.
const lit = (c, f) => c.map((v) => v * f);
const calm = ([L, a, b]) => [L, a * 0.618, b * 0.618];

export const DROPS = ['sky', 'ink', 'pine', 'plum', 'stone', 'black', 'own'];
export const PAINT = { ink: '#1a2440', pine: '#17302a', plum: '#2b1d33', stone: '#cfccc4', black: '#000000' };
/// The colour of your own, until you choose one.
export const OWN = '#3a4a3f';

/// A painted wall. The lamp is above the clock, so the wall is a little darker at the top. A dark floor is polished and
/// takes the clock's red light. A light floor is matt and takes none.
export function paint(c) {
    const p = lab(c), at = (f) => hex(lit(p, f));
    return p[0] > 0.6
        ? { wallA: at(0.955), wallB: c, floorA: at(0.93), floorB: at(0.8), lamp: 'rgba(255,255,255,.4)', gloss: 'rgba(0,0,0,.16)', spill: 0, shade: 'rgba(30,28,24,.5)', tone: 'light' }
        : { wallA: at(0.72), wallB: c, floorA: at(0.6), floorB: at(0.3), lamp: p[0] < 0.02 ? 'transparent' : 'rgba(255,255,255,.06)', gloss: 'rgba(0,0,0,.3)', spill: 0.11, shade: 'rgba(0,0,0,.6)', tone: 'dark' };
}

/// For each height of the sun in degrees: the colour at the top of the sky, and the colour at the horizon.
const SKY = [[-18, '#0a1230', '#17224a'], [-12, '#0b1434', '#1d2a52'], [-6, '#0f1731', '#3b304f'], [-3, '#172142', '#74485a'], [0, '#243560', '#bf7b5f'],
    [4, '#3b5585', '#c9a78f'], [10, '#4d70a1', '#b9c6d0'], [25, '#5681b0', '#b0c5d6'], [60, '#4f7eb4', '#abc4da']].map(([el, top, low]) => [el, lab(top), lab(low)]);
/// The sky with the sun at `el` degrees, as the light on a wall: 61.8 % of the sky's chroma. The table holds at both ends,
/// and a height that is not a number gives the night.
export function sky(el) {
    const [first, last] = [SKY[0][0], SKY.at(-1)[0]], e = Number.isFinite(el) ? Math.min(last, Math.max(first, el)) : first;
    const i = Math.max(1, SKY.findIndex(([row]) => row >= e)), [e0, top0, low0] = SKY[i - 1], [e1, top1, low1] = SKY[i], t = (e - e0) / (e1 - e0);
    const top = calm(mix(top0, top1, t)), low = calm(mix(low0, low1, t)), light = low[0] > 0.66;
    return { wallA: hex(top), wallB: hex(low), floorA: hex(lit(low, 0.6)), floorB: hex(lit(top, 0.45)), lamp: 'transparent', gloss: light ? 'rgba(0,0,0,.22)' : 'rgba(0,0,0,.34)',
        spill: low[0] > 0.5 ? 0 : 0.11 * (1 - low[0]), shade: 'rgba(0,0,0,.5)', tone: light ? 'light' : 'dark' };
}

export const sunSays = (el) => `SUN ${Math.abs(el).toFixed(1)}° ${el < 0 ? 'UNDER' : 'OVER'} THE HORIZON`;
/// A colour as '#rrggbb'. Anything else gives OWN.
export const ownColour = (value) => (/^#[0-9a-f]{6}$/i.test(value) ? value.toLowerCase() : OWN);

/// The backdrop `name`, with the words about it. `own` is the colour of your own. `el` is the height of the sun, and is not
/// a number while the page has no place: the sky is then the INK paint. A name that is not known is the sky.
export function backdrop(name, { own, el } = {}) {
    if (name === 'own') return { ...paint(ownColour(own)), name, says: '' };
    if (name !== 'sky' && DROPS.includes(name)) return { ...paint(PAINT[name]), name, says: '' };
    return Number.isFinite(el) ? { ...sky(el), name: 'sky', says: sunSays(el) } : { ...paint(PAINT.ink), name: 'sky', says: 'SKY: NO FIX' };
}
