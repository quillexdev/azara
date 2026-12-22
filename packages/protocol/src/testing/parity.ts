// Checks one ledger against the reference engine and the properties P1 to P6 in
// docs/04 section 4. The weights are computed here a second time, straight from
// the formula, so a mistake shared with the engine's own loop would still show.
import { StandardMerkleTree } from "@openzeppelin/merkle-tree";
import { computeEpoch, writeResult } from "../engine.ts";
import { AzaraError } from "../errors.ts";
import { hashLeaf } from "../leaf.ts";
import { ZERO_ADDRESS } from "../ledger.ts";
import { proofFor, verifyProof } from "../merkle.ts";
import type { Address, LedgerInput } from "../types.ts";
import { EngineError, run } from "./reference.mjs";

/** The text an engine printed, or the code of the error it stopped at. */
export type Outcome = { result: string } | { code: string };

export function describeOutcome(outcome: Outcome): string {
  return "code" in outcome ? outcome.code : outcome.result;
}

export function referenceOutcome(ledger: string): Outcome {
  try {
    return { result: run(ledger).result };
  } catch (error) {
    if (error instanceof EngineError) return { code: error.code };
    throw error;
  }
}

export function engineOutcome(bytes: Uint8Array): Outcome {
  try {
    return { result: new TextDecoder().decode(writeResult(computeEpoch(bytes))) };
  } catch (error) {
    if (error instanceof AzaraError) return { code: error.code };
    throw error;
  }
}

function weightsByFormula(input: LedgerInput): Map<Address, bigint> {
  const weights = new Map<Address, bigint>();
  const add = (account: Address, weight: bigint) => weights.set(account, (weights.get(account) ?? 0n) + weight);
  if (input.mode === "fixed-split") {
    for (const { account, share } of input.shares) add(account, share);
  } else {
    for (const { account, balance } of input.opening) add(account, balance * (input.endBlock - input.startBlock));
    for (const { block, from, to, amount } of input.transfers) {
      add(from, -amount * (input.endBlock - block));
      add(to, amount * (input.endBlock - block));
    }
    for (const account of input.exclude) weights.delete(account);
  }
  weights.delete(ZERO_ADDRESS);
  weights.delete(input.distributor);
  for (const [account, weight] of weights) if (weight === 0n) weights.delete(account);
  return weights;
}

function must(holds: boolean, property: string): void {
  if (!holds) throw new Error(`property ${property} does not hold`);
}

/** Throws when a successful result breaks a property. Failed ledgers have nothing to check. */
export function checkProperties(bytes: Uint8Array, input: LedgerInput): void {
  let epoch;
  try {
    epoch = computeEpoch(bytes);
  } catch (error) {
    if (error instanceof AzaraError) return;
    throw error;
  }
  const { payouts, total, dust, root, tree } = epoch;
  const weights = weightsByFormula(input);
  const whole = [...weights.values()].reduce((sum, weight) => sum + weight, 0n);

  must(total <= input.pool && dust === input.pool - total, "P1");
  if (input.minAmount === 0n) must(dust < BigInt(weights.size), "P2");

  const expected = [...weights]
    .map(([account, weight]) => ({ account, amount: (input.pool * weight) / whole }))
    .filter(({ amount }) => amount > 0n && amount >= input.minAmount)
    .sort((a, b) => (a.account < b.account ? -1 : 1));
  must(epoch.weightTotal === whole && expected.length === payouts.length, "P3");
  const same = expected.every(({ account, amount }, i) => {
    const payout = payouts[i];
    return payout?.account === account && payout.amount === amount;
  });
  must(same, "P3");
  must(payouts.every(({ account }, i) => i === 0 || (payouts[i - 1]?.account ?? "") < account), "P4");

  const { chainId, distributor, epochId } = input;
  const official = StandardMerkleTree.of(
    payouts.map(({ account, amount }) => [chainId, distributor, epochId, account, amount]),
    ["uint256", "address", "uint256", "address", "uint256"],
  );
  must(official.root === root, "P5");
  payouts.forEach(({ account, amount }, i) => {
    const proof = proofFor(tree, account);
    must(verifyProof(root, hashLeaf({ chainId, distributor, epochId, account, amount }), proof), "P5");
    must(official.getProof(i).join() === proof.join(), "P5");
  });

  must(describeOutcome(engineOutcome(bytes)) === new TextDecoder().decode(writeResult(epoch)), "P6");
}
