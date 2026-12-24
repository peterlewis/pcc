// random.js: random numbers that a seed decides, for the simulated clock. The same seed gives the same row of numbers.

/// A function that gives the next number from 0 to 1 (mulberry32).
export function random(seed) {
    let a = seed >>> 0;
    return () => {
        a = (a + 0x6D2B79F5) | 0;
        let t = Math.imul(a ^ (a >>> 15), 1 | a);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}
/// A number around 0 with a standard deviation of 1 (normal distribution), from two of `next`.
export const normal = (next) => Math.sqrt(-2 * Math.log(1 - next())) * Math.cos(2 * Math.PI * next());
