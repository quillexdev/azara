// The rules of a distributor in words. See docs/08 section 5.
import type { Address, FixedPolicy, Policy } from "@azara/protocol";
import type { Asset, Recipients } from "@azara/protocol/api";
import { amountText, countOf, everyText, partText } from "@/lib/format.ts";

/** `Holders of ROSE` or `Fixed list`, for tables and headings. */
export function recipientsText(recipients: Recipients): string {
  switch (recipients.kind) {
    case "holders":
      return `Holders of ${recipients.token.symbol}`;
    case "fixed":
      return "Fixed list";
    case "unknown":
      return "Rules not published";
  }
}

/** One sentence per rule. A rule that changes nothing gets no sentence. */
export function policySentences(policy: Policy, recipients: Recipients, asset: Asset): string[] {
  const every = everyText(Number(policy.periodSeconds));
  const often = `${every.slice(0, 1).toUpperCase()}${every.slice(1)}`;
  const minimum = `${amountText(policy.minAmount, asset.decimals).exact} ${asset.symbol}`;
  const skipped = policy.minAmount === "0" ? [] : [`Payouts under ${minimum} are skipped.`];
  if (policy.mode === "fixed-split") {
    const count = policy.shares.length;
    const share = count === 1 ? "1 address receives the whole pool" : `${countOf(count, "address", "addresses")} split the pool by fixed shares`;
    return [`${often}, ${share}.`, ...skipped];
  }
  const holders = recipients.kind === "holders" ? `holders of ${recipients.token.symbol}` : "the holders of one token";
  const excluded = policy.exclude.length;
  return [
    `${often}, ${holders} share the pool in proportion to their average balance.`,
    ...(excluded === 0 ? [] : [`${countOf(excluded, "address is", "addresses are")} excluded.`]),
    ...skipped,
  ];
}

/** Everybody on a fixed list with the part of the pool, the largest first. */
export function partsOf({ shares }: Pick<FixedPolicy, "shares">): { account: Address; part: string }[] {
  const sum = shares.reduce((all, { share }) => all + BigInt(share), 0n);
  return shares
    .map(({ account, share }) => ({ account, share: BigInt(share) }))
    .sort((a, b) => Number(b.share > a.share) - Number(b.share < a.share))
    .map(({ account, share }) => ({ account, part: partText(share, sum) }));
}
