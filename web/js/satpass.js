// satpass.js: the point on the Earth under a satellite. The receiver says only where it stands in the sky.
import { CONSTELLATIONS } from './nmea.js?v=5';

const EARTH_KM = 6371, RAD = Math.PI / 180;
const ORBIT_KM = Object.fromEntries(Object.values(CONSTELLATIONS).map((c) => [c.prefix, c.orbitKm]));
/// BeiDou has satellites at two heights. These numbers keep to one part of the Earth, as high as QZSS.
const HIGH = new Set([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 13, 16, 38, 39, 40, 59, 60, 61, 62, 63].map((n) => 'C' + String(n).padStart(2, '0')));

/// { lat, lon } where the satellite `name` (such as G05) is overhead, when it is seen at azimuth `az` and elevation `el`
/// (degrees) from `at` ({ lat, lon }). It takes the usual height of its system. Null without a direction above the horizon.
export function groundPoint(name, az, el, at) {
    const km = HIGH.has(name) ? ORBIT_KM.J : ORBIT_KM[name[0]];
    if (!(el > 0 && el <= 90) || !Number.isFinite(az) || !km) return null;
    // How far away it is, as an angle at the centre of the Earth.
    const far = Math.acos(Math.cos(el * RAD) * EARTH_KM / (EARTH_KM + km)) - el * RAD, from = at.lat * RAD;
    const sinLat = Math.sin(from) * Math.cos(far) + Math.cos(from) * Math.sin(far) * Math.cos(az * RAD);
    const lon = at.lon + Math.atan2(Math.sin(az * RAD) * Math.sin(far) * Math.cos(from), Math.cos(far) - Math.sin(from) * sinLat) / RAD;
    return { lat: Math.asin(Math.max(-1, Math.min(1, sinLat))) / RAD, lon: ((lon + 540) % 360 + 360) % 360 - 180 };
}
