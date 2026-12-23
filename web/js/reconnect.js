// reconnect.js: when the app connects by itself, and how long it waits between attempts.

/// Milliseconds before attempt n (from 0) after a lost connection: 1, 2, 4, 8, then every 15 s.
export const retryDelay = (n) => Math.min(1000 * 2 ** n, 15000);

/// ownPage: pccd serves this page, so its clock is the one the page is for. lost: this tab had a clock and
/// lost it. left: the person pressed DISCONNECT in this tab. busy: an update, REVIEW or another attempt.
export function shouldConnect({ ownPage, device, left, lost, sim, connected, busy }) {
    return !!((ownPage || lost) && device && !left && !sim && !connected && !busy);
}
