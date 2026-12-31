// What new rules change for single addresses. See docs/08 section 5.
import type { Address, Policy } from "@azara/protocol";
import { partText } from "@/lib/format.ts";

/** One address, and what the rules on both sides say about it. */
export type AccountChange = { account: Address; before: string; after: string };

/**
 * Whose part of the pool differs, the largest change first. Rules for holders name no parts, so
 * between them and a fixed list that is everybody on the list.
 */
export function changedShares(before: Policy, after: Policy): AccountChange[] {
  const [old, next] = [sideOf(before), sideOf(after)];
  const accounts = [...new Set([...old.shares.keys(), ...next.shares.keys()])].sort();
  return accounts
    .map((account) => {
      // The parts and not the shares, because 1 and 1 pay the same as 2 and 2.
      const change = (next.shares.get(account) ?? 0n) * old.sum - (old.shares.get(account) ?? 0n) * next.sum;
      return { account, change, size: change < 0n ? -change : change };
    })
    .filter(({ size }) => size > 0n)
    .sort((a, b) => Number(b.size > a.size) - Number(b.size < a.size))
    .map(({ account, change }) => {
      const [was, is] = [old.textOf(account), next.textOf(account)];
      // Less than a hundredth of a percent doesn't show in the numbers.
      return { account, before: was, after: was === is ? `${is}, a little ${change > 0n ? "more" : "less"}` : is };
    });
}

/** A fixed list leaves nobody out. It names everybody who gets paid. */
export const excludedOf = (policy: Policy): readonly Address[] => (policy.mode === "holders-twab" ? policy.exclude : []);

/** Whom new rules leave out, and whom they let in again. Before a fixed list that says nothing about who gets paid. */
export function changedExclusions(before: Policy, after: Policy): AccountChange[] {
  if (after.mode === "fixed-split") return [];
  const [old, next] = [excludedOf(before), excludedOf(after)];
  const [was, is] = [new Set(old), new Set(next)];
  return [
    ...next.filter((account) => !was.has(account)).map((account) => ({ account, before: "Not excluded", after: "Excluded" })),
    ...old.filter((account) => !is.has(account)).map((account) => ({ account, before: "Excluded", after: "Not excluded" })),
  ];
}

/** Rules for holders count as an empty list. */
function sideOf(policy: Policy) {
  if (policy.mode === "holders-twab") {
    const excluded = new Set(excludedOf(policy));
    const textOf = (account: Address) => (excluded.has(account) ? "Excluded" : "By average balance");
    return { shares: new Map<Address, bigint>(), sum: 1n, textOf };
  }
  const shares = new Map(policy.shares.map(({ account, share }) => [account, BigInt(share)]));
  const sum = [...shares.values()].reduce((all, share) => all + share, 0n);
  const textOf = (account: Address) => {
    const share = shares.get(account);
    return share === undefined ? "Not on the list" : partText(share, sum);
  };
  return { shares, sum, textOf };
}
