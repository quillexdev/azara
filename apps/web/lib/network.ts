// The name of the network of this build, for whoever sends funds or has to switch a wallet. The test
// website is public, and what somebody sends on the real network to an address from there is lost.
//
// Next replaces the variable while it builds. lib/config.ts needs all settings, which unit tests don't
// have, and lib/errors.ts is on every page. So this file loads nothing.
export const NETWORK = process.env.NEXT_PUBLIC_APP_ENV === "production" ? "Robinhood Chain" : "Robinhood Chain Testnet";
