// What time it is on the server of this website. Azara's API goes by the time of day when it checks a signature, and so
// does this server. The clock of a visitor can be wrong, and a chain can run ahead of the day.

/** For the server: its own clock, which goes to the browser together with the page. */
export const serverTime = () => Math.floor(Date.now() / 1_000);

/** The latest time that a page has named, and how many seconds it was ahead of the clock of this device. */
let known = { at: 0, ahead: 0 };

/** An older time comes from the history of the browser. A newer one also counts after somebody has changed the clock. */
export function setServerTime(at: number): void {
  if (at > known.at) known = { at, ahead: at - Date.now() / 1_000 };
}

/** For the browser: the time on the server now. Until a page has named one, the clock of the device counts. */
export const readServerTime = () => Math.floor(Date.now() / 1_000 + known.ahead);
