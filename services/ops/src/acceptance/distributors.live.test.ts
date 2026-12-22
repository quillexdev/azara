import { startChain } from "@azara/chain/testing/anvil";
import type { TestChain } from "@azara/chain/testing/anvil";
import { deployAzara, ISSUER } from "@azara/chain/testing/azara";
import type { Azara } from "@azara/chain/testing/azara";
import { proofFor, ZERO_ADDRESS } from "@azara/protocol";
import type { Address, Hex } from "@azara/protocol";
import { distributorAbi } from "@azara/protocol/abi";
import { createWalletClient, encodeFunctionData, erc20Abi, http } from "viem";
import type { TransactionReceipt } from "viem";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { gained, mustRefuse, splitPool } from "./distributors.ts";

const PERIOD = 60n;
const POOL = 1_000n;
const [ALICE, BOB, CAROL] = [5, 6, 7];
const { signal } = new AbortController();

let chain: TestChain;
let azara: Azara;
let dollar: Address;

beforeAll(async () => {
  chain = await startChain();
  azara = await deployAzara(chain);
  dollar = await azara.deployToken("StagingUSD");
});
afterAll(() => {
  chain.stop();
});

type Open = { distributor: Address; claimOf: (account: number) => Hex };

/** An epoch that pays Alice a quarter and Bob the rest. */
async function openEpoch(asset = ZERO_ADDRESS): Promise<Open> {
  const startAt = await chain.now();
  const { address: distributor } = await azara.createDistributor({ policyHash: `0x${"01".repeat(32)}`, startAt, asset });
  if (asset === ZERO_ADDRESS) await chain.send(ISSUER, distributor, "0x", POOL);
  else await azara.mint(asset, distributor, POOL);
  await chain.wait(PERIOD);
  const shares = [{ account: chain.address(ALICE), share: 1n }, { account: chain.address(BOB), share: 3n }].sort((a, b) => (a.account < b.account ? -1 : 1));
  const epoch = await azara.propose(distributor, {
    epochId: 1n, policyHash: `0x${"01".repeat(32)}`, periodStart: startAt, periodEnd: startAt + PERIOD, pool: POOL, shares,
  });
  await azara.attest(distributor, 1n, epoch);
  await chain.wait(15n);
  return {
    distributor,
    claimOf: (index) => {
      const account = chain.address(index);
      const amount = epoch.payouts.find((payout) => payout.account === account)?.amount ?? 0n;
      return encodeFunctionData({ abi: distributorAbi, functionName: "claim", args: [1n, account, amount, proofFor(epoch.tree, account)] });
    },
  };
}

/** Puts these transactions into one block, and returns their receipts in the same order. */
async function together(...calls: { from: number; to: Address; data?: Hex; value?: bigint }[]): Promise<TransactionReceipt[]> {
  const { client, url } = chain;
  const wallet = createWalletClient({ chain: client.chain, transport: http(url) });
  await client.setAutomine(false);
  try {
    const hashes: Hex[] = [];
    for (const { from, ...call } of calls) hashes.push(await wallet.sendTransaction({ account: chain.account(from), gas: 500_000n, ...call }));
    await client.mine({ blocks: 1 });
    const receipts = await Promise.all(hashes.map((hash) => client.getTransactionReceipt({ hash })));
    expect(new Set(receipts.map(({ blockNumber }) => blockNumber)).size).toBe(1);
    return receipts;
  } finally {
    await client.setAutomine(true);
  }
}

const gainOf = (account: number, receipt: TransactionReceipt | undefined, token?: Address) => {
  if (receipt === undefined) throw new Error("there is no receipt");
  return gained({ client: chain.client, signal }, chain.address(account), receipt, token);
};

describe("what a claim has paid", () => {
  it("leaves out the fees and the payments of an account that claims for itself", async () => {
    const { distributor, claimOf } = await openEpoch();
    const [claim] = await together({ from: ALICE, to: distributor, data: claimOf(ALICE) }, { from: ALICE, to: chain.address(CAROL), value: 77n });
    expect(claim?.status).toBe("success");
    expect(await gainOf(ALICE, claim)).toBe(250n);
  });

  it("tells two payouts to the same account in one block apart", async () => {
    const [one, two] = [await openEpoch(), await openEpoch(dollar)];
    const third = await openEpoch();
    const receipts = await together(
      { from: CAROL, to: one.distributor, data: one.claimOf(BOB) }, { from: CAROL, to: two.distributor, data: two.claimOf(BOB) },
      { from: ALICE, to: third.distributor, data: third.claimOf(BOB) }, { from: CAROL, to: third.distributor, data: third.claimOf(ALICE) },
    );
    expect(await Promise.all(receipts.map((receipt) => gainOf(BOB, receipt)))).toEqual([750n, 0n, 750n, 0n]);
    expect(await Promise.all(receipts.map((receipt) => gainOf(BOB, receipt, dollar)))).toEqual([0n, 750n, 0n, 0n]);
  });

  it("takes out what others do with the same token in the same block", async () => {
    const { distributor, claimOf } = await openEpoch(dollar);
    await azara.mint(dollar, chain.address(CAROL), 40n);
    const [, claim] = await together(
      { from: CAROL, to: dollar, data: encodeFunctionData({ abi: erc20Abi, functionName: "transfer", args: [chain.address(ALICE), 40n] }) },
      { from: CAROL, to: distributor, data: claimOf(ALICE) },
    );
    expect(await gainOf(ALICE, claim, dollar)).toBe(250n);
  });
});

it("shows why a contract refuses a call, and doesn't accept another reason", async () => {
  const { distributor, claimOf } = await openEpoch();
  const link = { chainId: 46_630, client: chain.client, signal, pollMs: 20, height: 0n };
  const refuse = (reason: string) => mustRefuse({ client: chain.client, link }, chain.address(CAROL), { to: distributor, data: claimOf(BOB) }, reason);
  await expect(refuse("AlreadyClaimed")).rejects.toThrow("what the contract says is 'no error', not 'AlreadyClaimed'");
  await chain.send(CAROL, distributor, claimOf(BOB));
  await refuse("AlreadyClaimed");
  await expect(refuse("WrongStatus")).rejects.toThrow("what the contract says is 'AlreadyClaimed', not 'WrongStatus'");
});

it("splits a pool as docs/04 says, always rounded down", () => {
  const shares = [1n, 2n, 4n].map((share, i) => ({ account: chain.address(i), share: String(share) }));
  const rules = { version: "azara-policy-1", chainId: "46630", asset: ZERO_ADDRESS, mode: "fixed-split", periodSeconds: "60", minPool: "0", minAmount: "0", shares } as const;
  expect([...splitPool(1_000n, rules).values()]).toEqual([142n, 285n, 571n]);
});
