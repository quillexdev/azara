import type { DistributorResponse } from "@azara/protocol/api";

type Made = Pick<DistributorResponse, "createdTx" | "splitters">;

const ALL_BPS = 10_000;

/** A splitter that was made together with the distributor is one of its issuer. Anybody can have made the others. */
export function groupSplitters({ createdTx, splitters }: Made) {
  return {
    own: splitters.filter((splitter) => splitter.createdTx === createdTx),
    others: splitters.filter((splitter) => splitter.createdTx !== createdTx),
  };
}

/**
 * The other address for funds, for whoever wants to share only a part of them. The factory makes at
 * most one splitter together with a distributor. If there are more, one of them can be from somebody
 * else who got into the same transaction, so none is offered.
 */
export function splitterForFunds(distributor: Made) {
  const { own: [splitter, another] } = groupSplitters(distributor);
  return splitter === undefined || another !== undefined || splitter.shareBps === ALL_BPS ? null : splitter;
}
