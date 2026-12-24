// horizon.js — the part of the sky that the clock's antenna does not receive, from recorded satellites.

const STEP = 10;                         // degrees of the compass that have one height
const LOW = 20, ENOUGH = 30;             // readings below 20° that a direction needs
const KNOWN = 24;                        // directions of 36 that a horizon needs

/// `readings`: [{ az, el, heard }], satellites that the receiver listed, with a signal or without one. The answer has a
/// height in degrees for each 10° of the compass, from north: the one that divides the two best, so that most satellites
/// below it were not received. It is null where too few passed low to tell, and null as a whole when too little of the
/// sky is known.
export function horizon(readings) {
    const sky = Array.from({ length: 360 / STEP }, () => ({ low: 0, heard: new Array(91).fill(0), not: new Array(91).fill(0) }));
    for (const { az, el, heard } of readings) {
        if (!(el > 0 && el <= 90) || !Number.isFinite(az)) continue;
        const part = sky[Math.floor((((az % 360) + 360) % 360) / STEP)];
        if (el < LOW) part.low++;
        (heard ? part.heard : part.not)[Math.round(el)]++;
    }
    const heights = sky.map(({ low, heard, not }) => {
        if (low < ENOUGH) return null;
        // With the division at 0° all those without a signal are on the wrong side of it. Raise it degree by degree.
        let wrong = not.reduce((a, b) => a + b, 0), least = wrong, at = 0;
        for (let el = 0; el < 90; el++) {
            wrong += heard[el] - not[el];
            if (wrong < least) { least = wrong; at = el + 1; }
        }
        return at;
    });
    return heights.filter((el) => el != null).length < KNOWN ? null : heights;
}
