// land.js — the outlines of the land, and how they lie on the globe and on the flat map.

/// The site's own copy of world-atlas (Natural Earth, 1:110m): [{ rings, map }], or null when it cannot be read.
export async function loadLand() {
    try { return landFrom(await (await fetch('./data/land-110m.json')).json()).map((rings) => ({ rings, map: onMap(rings) })); }
    catch (e) { return null; }
}

/// TopoJSON → [[outline, ...lakes], ...]. Each ring is a list of [lon, lat] with the land on its right-hand side, without
/// the first point again at its end.
export function landFrom(topology) {
    const { scale, translate } = topology.transform;
    const arcs = topology.arcs.map((arc) => { let x = 0, y = 0; return arc.map(([dx, dy]) => [(x += dx) * scale[0] + translate[0], (y += dy) * scale[1] + translate[1]]); });
    const ring = (parts) => parts.flatMap((i) => (i < 0 ? arcs[~i].slice().reverse() : arcs[i]).slice(0, -1));
    return topology.objects.land.geometries.flatMap((g) => (g.type === 'Polygon' ? [g.arcs] : g.arcs)).map((polygon) => polygon.map(ring));
}

/// Both of these answer { fill, coast }. `coast` is the outline alone, `fill` the same closed along the edge of the picture.

/// On a globe of radius 1. `see(lon, lat)` → [right, up, toward the viewer]. Where the land goes on behind the globe, it is
/// closed along the edge of the disc.
export function onGlobe(rings, see) {
    const fill = [], coast = [], cut = [], angle = ([x, y]) => Math.atan2(y, x), TURN = 2 * Math.PI;
    /// Where the line from `a` to `b` passes the edge.
    const edge = (a, b) => { const f = a[2] / (a[2] - b[2]), x = a[0] + (b[0] - a[0]) * f, y = a[1] + (b[1] - a[1]) * f, r = Math.hypot(x, y) || 1; return [x / r, y / r]; };
    for (const ring of rings) {
        const p = ring.map(([lon, lat]) => see(lon, lat)), n = p.length, hidden = p.findIndex((v) => v[2] <= 0);
        if (hidden < 0) { fill.push(p); coast.push([...p, p[0]]); continue; }
        let run = null;
        for (let i = 1; i <= n; i++) {
            const a = p[(hidden + i - 1) % n], b = p[(hidden + i) % n];
            if (b[2] > 0) (run ??= [edge(a, b)]).push(b);
            else if (run) { run.push(edge(a, b)); cut.push(run); run = null; }
        }
    }
    coast.push(...cut);
    // From where an outline leaves the disc, go along the edge with the land on the right-hand side, to the next place where one comes back.
    const left = new Set(cut);
    for (const first of cut) {
        if (!left.has(first)) continue;
        const loop = [];
        for (let run = first; left.delete(run);) {
            loop.push(...run);
            const from = angle(run.at(-1)), way = (r) => (from - angle(r[0]) + TURN) % TURN;
            run = cut.reduce((a, b) => (way(b) < way(a) ? b : a));
            for (let a = 0.03; a < way(run); a += 0.03) loop.push([Math.cos(from - a), Math.sin(from - a)]);
        }
        fill.push(loop);
    }
    return { fill, coast };
}

/// On a flat map from -180° to 180°, in degrees. An outline that crosses the date line goes on past the edge of the map,
/// and is there again on the other side. One around a pole is closed along the edge.
export function onMap(rings) {
    const fill = [], coast = [];
    for (const ring of rings) {
        const line = [ring[0]];
        for (const [lon, lat] of [...ring.slice(1), ring[0]]) { const was = line.at(-1)[0]; line.push([was + ((lon - was + 540) % 360 + 360) % 360 - 180, lat]); }
        const [start, end] = [line[0], line.at(-1)], pole = start[1] < 0 ? -90 : 90;
        const area = Math.abs(end[0] - start[0]) > 180 ? [...line, [end[0], pole], [start[0], pole]] : line;
        const lons = line.map(([lon]) => lon), west = Math.min(...lons), east = Math.max(...lons);
        for (const by of [-360, 0, 360]) {
            if (east + by <= -180 || west + by >= 180) continue;
            const move = (p) => p.map(([lon, lat]) => [lon + by, lat]);
            fill.push(move(area)); coast.push(move(line));
        }
    }
    return { fill, coast };
}
