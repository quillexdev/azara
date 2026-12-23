import { describe, expect, test } from "vitest";
import { computeEpoch, writeResult } from "./engine.ts";
import { hashLeaf } from "./leaf.ts";
import { writeLedger } from "./ledger.ts";
import { proofFor, verifyProof } from "./merkle.ts";
import {
  breakLedger,
  checkProperties,
  describeOutcome,
  engineOutcome,
  loadVectors,
  Random,
  randomLedger,
  referenceOutcome,
} from "./testing/index.ts";
import type { Address, FixedLedgerInput, Progress } from "./types.ts";
import { MAX_UINT256 } from "./values.ts";

const { vectors, broken } = loadVectors();
const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
const encode = (text: string) => new TextEncoder().encode(text);

const ALICE: Address = "0x1111111111111111111111111111111111111111";
const BOB: Address = "0x2222222222222222222222222222222222222222";

function fixedSplit(pool: bigint, shares: FixedLedgerInput["shares"]): FixedLedgerInput {
  return {
    mode: "fixed-split",
    chainId: 46630n,
    distributor: "0x00000000000000000000000000000000000d1577",
    epochId: 1n,
    policyHash: `0x${"11".repeat(32)}`,
    periodStart: 1n,
    periodEnd: 2n,
    startBlock: 1n,
    endBlock: 2n,
    pool,
    minAmount: 0n,
    shares,
  };
}

describe("canonical vectors", () => {
  test.each(vectors)("$name matches byte for byte", ({ ledger, result, firstProof }) => {
    const epoch = computeEpoch(ledger);
    expect(decode(writeResult(epoch))).toBe(result);

    const first = epoch.payouts[0];
    if (first === undefined) throw new Error("the vector pays nobody");
    const proof = proofFor(epoch.tree, first.account);
    expect(proof).toEqual(firstProof);
    const [, distributor = ""] = /^distributor,(.+)$/m.exec(decode(ledger)) ?? [];
    const [, epochId = ""] = /^epoch,(.+)$/m.exec(decode(ledger)) ?? [];
    const leaf = hashLeaf({
      chainId: 46630n,
      distributor: distributor as Address,
      epochId: BigInt(epochId),
      account: first.account,
      amount: first.amount,
    });
    expect(verifyProof(epoch.root, leaf, proof)).toBe(true);
  });
});

describe("broken ledgers", () => {
  test.each(broken)("$name stops with $code", ({ ledger, code }) => {
    expect(engineOutcome(encode(ledger))).toEqual({ code });
    expect(referenceOutcome(ledger)).toEqual({ code });
  });
});

describe("allocation", () => {
  test("multiplies in 512 bits", () => {
    const split = computeEpoch(
      writeLedger(fixedSplit(MAX_UINT256, [{ account: ALICE, share: MAX_UINT256 - 1n }, { account: BOB, share: 1n }])),
    );
    expect(split.payouts.map(({ amount }) => amount)).toEqual([MAX_UINT256 - 1n, 1n]);

    const single = computeEpoch(writeLedger(fixedSplit(MAX_UINT256, [{ account: ALICE, share: MAX_UINT256 }])));
    expect(single.total).toBe(MAX_UINT256);
  });

  test("never pays the distributor, even when the split names it", () => {
    const distributor: Address = "0x00000000000000000000000000000000000d1577";
    const epoch = computeEpoch(
      writeLedger(fixedSplit(100n, [{ account: distributor, share: 9n }, { account: ALICE, share: 1n }])),
    );
    expect(epoch.payouts.map(({ account, amount }) => [account, amount])).toEqual([[ALICE, 100n]]);
  });
});

/** Both take a second or two, but the machine often does a lot more at the same time. */
const BUSY_MACHINE_MS = 60_000;

describe("random ledgers", () => {
  test("agree with the reference engine and keep every property", () => {
    const random = new Random(20261222);
    for (let i = 0; i < 300; i++) {
      const input = randomLedger(random);
      const bytes = writeLedger(input);
      expect(describeOutcome(engineOutcome(bytes))).toBe(describeOutcome(referenceOutcome(decode(bytes))));
      checkProperties(bytes, input);
    }
  }, BUSY_MACHINE_MS);

  test("fail alike when damaged", () => {
    const random = new Random(20261223);
    for (let i = 0; i < 1000; i++) {
      const text = breakLedger(decode(writeLedger(randomLedger(random))), random);
      expect(describeOutcome(engineOutcome(encode(text)))).toBe(describeOutcome(referenceOutcome(text)));
    }
  }, BUSY_MACHINE_MS);
});

test("progress reaches the end of every stage", () => {
  const last = new Map<Progress["stage"], Progress>();
  const [vector] = vectors.filter(({ name }) => name === "V2");
  if (vector === undefined) throw new Error("V2 is missing");
  computeEpoch(vector.ledger, (progress) => last.set(progress.stage, progress));
  expect([...last.keys()]).toEqual(["parse", "weights", "leaves", "tree"]);
  for (const { done, of } of last.values()) expect(done).toBe(of);
});
