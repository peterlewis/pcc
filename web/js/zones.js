// zones.js: time zones by name.

// The clock's zone table has the names of today. A browser still gives these zones their old ones.
const TODAY = {
    'Africa/Asmera': 'Africa/Asmara', 'America/Buenos_Aires': 'America/Argentina/Buenos_Aires', 'America/Catamarca': 'America/Argentina/Catamarca',
    'America/Coral_Harbour': 'America/Atikokan', 'America/Cordoba': 'America/Argentina/Cordoba', 'America/Godthab': 'America/Nuuk',
    'America/Indianapolis': 'America/Indiana/Indianapolis', 'America/Jujuy': 'America/Argentina/Jujuy', 'America/Louisville': 'America/Kentucky/Louisville',
    'America/Mendoza': 'America/Argentina/Mendoza', 'Asia/Calcutta': 'Asia/Kolkata', 'Asia/Katmandu': 'Asia/Kathmandu', 'Asia/Rangoon': 'Asia/Yangon',
    'Asia/Saigon': 'Asia/Ho_Chi_Minh', 'Atlantic/Faeroe': 'Atlantic/Faroe', 'Europe/Kiev': 'Europe/Kyiv', 'Pacific/Enderbury': 'Pacific/Kanton',
    'Pacific/Ponape': 'Pacific/Pohnpei', 'Pacific/Truk': 'Pacific/Chuuk', UTC: 'Etc/UTC', GMT: 'Etc/GMT',
};
export const clockZone = (name) => TODAY[name] || name;

/// The zone of this computer, by the name that the clock knows.
export function ownZone() {
    try { return clockZone(Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'); } catch { return 'Etc/UTC'; }
}

const formats = new Map();
function offset(name, at) {
    if (!formats.has(name)) {
        let f = null;
        try { f = new Intl.DateTimeFormat('en-US', { timeZone: name, timeZoneName: 'longOffset' }); } catch { /* a name that this browser does not have */ }
        formats.set(name, f);
    }
    const f = formats.get(name);
    if (!f) return null;
    const m = /([+-])(\d\d):(\d\d)/.exec(f.formatToParts(at).find((p) => p.type === 'timeZoneName').value);
    return m ? (m[1] === '-' ? -1 : 1) * (m[2] * 3600 + m[3] * 60) : 0;
}

/// A zone at a time (ms): seconds from UTC, east positive, and whether it is summer time. null: the browser does not
/// have the zone.
export function zoneAt(name, at) {
    const now = offset(name, at), year = new Date(at).getUTCFullYear();
    return now == null ? null : { offset: now, summer: now > Math.min(offset(name, Date.UTC(year, 0, 1)), offset(name, Date.UTC(year, 6, 1))) };
}
