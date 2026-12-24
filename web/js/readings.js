// readings.js: how the rooms write down a measurement. What was not measured is a dash.

/// `v` with `digits` decimals and its unit, or a dash when there is no number.
export const num = (v, digits = 0, unit = '') => (Number.isFinite(v) ? v.toFixed(digits) + unit : '—');

/// A fix as the receiver gives it: '3D' or '2D', or 'FIX' when it did not say which (realdev.js: type null).
export const fixKind = (fix) => ({ 3: '3D', 2: '2D' }[fix.type] || 'FIX');
export const fixName = (fix) => (!fix.valid ? 'NO FIX' : fixKind(fix) === 'FIX' ? 'FIX' : fixKind(fix) + ' FIX');
