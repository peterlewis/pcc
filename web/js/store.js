// What the app keeps in the browser for the next visit (localStorage). A browser can refuse storage to a site, as
// with cookies blocked: then the name `localStorage` itself throws. The app starts with its defaults then, and
// keeps nothing.
const box = () => { try { return globalThis.localStorage || null; } catch (e) { return null; } };

export const kept = {
    /// The text under `key`, or null.
    get(key) { try { const b = box(); return b ? b.getItem(key) : null; } catch (e) { return null; } },
    /// Was it stored? (No: storage is refused, or full.)
    set(key, value) { try { const b = box(); if (!b) return false; b.setItem(key, String(value)); return true; } catch (e) { return false; } },
    remove(key) { try { const b = box(); if (b) b.removeItem(key); } catch (e) { /* nothing to remove */ } },
};
