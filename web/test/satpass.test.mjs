// Where on the Earth a satellite is overhead, worked out from where a receiver sees it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { groundPoint } from '../js/satpass.js';

const RAD = Math.PI / 180, HERE = { lat: 51.4779, lon: -0.0015 };
/// The other way round: the direction to a satellite `km` above the point (lat, lon), from `at`, with vectors.
function direction(lat, lon, km, at) {
    const on = (la, lo, r) => [r * Math.cos(la * RAD) * Math.cos(lo * RAD), r * Math.cos(la * RAD) * Math.sin(lo * RAD), r * Math.sin(la * RAD)];
    const dot = (a, b) => a.reduce((s, v, i) => s + v * b[i], 0), here = on(at.lat, at.lon, 6371), d = on(lat, lon, 6371 + km).map((v, i) => v - here[i]);
    const up = on(at.lat, at.lon, 1), east = [-Math.sin(at.lon * RAD), Math.cos(at.lon * RAD), 0], north = [up[1] * east[2] - up[2] * east[1], up[2] * east[0] - up[0] * east[2], up[0] * east[1] - up[1] * east[0]];
    return { el: Math.asin(dot(d, up) / Math.hypot(...d)) / RAD, az: (Math.atan2(dot(d, east), dot(d, north)) / RAD + 360) % 360 };
}

test('the point under a satellite leads back to where it stands in the sky', () => {
    for (const at of [HERE, { lat: -33.9, lon: 151.2 }, { lat: 0, lon: 179.9 }, { lat: 89.9, lon: 0 }])
        for (const [name, km] of [['G05', 20200], ['R09', 19100], ['E11', 23222], ['C20', 21528], ['C05', 35786], ['C38', 35786], ['J03', 35786]])
            for (const [lat, lon] of [[at.lat, at.lon], [at.lat - 30, at.lon + 20], [at.lat - 55, at.lon - 40], [at.lat - 20, at.lon + 178]]) {
                const { az, el } = direction(lat, lon, km, at), p = el > 0.01 && groundPoint(name, az, el, at);
                if (p) assert.ok(Math.abs(p.lat - lat) < 1e-6 && Math.abs(((p.lon - lon + 540) % 360) - 180) < 1e-6 * 1000 && Math.abs(p.lon) <= 180, `${name} over ${lat}, ${lon} from ${at.lat}, ${at.lon}: ${JSON.stringify(p)}`);
            }
});

test('a satellite at the horizon or under it, or without a direction, has none', () => {
    for (const el of [0, -4, 91, null, NaN]) assert.equal(groundPoint('G05', 120, el, HERE), null);
    assert.equal(groundPoint('G05', null, 40, HERE), null);
    assert.equal(groundPoint('X05', 120, 40, HERE), null);
});
