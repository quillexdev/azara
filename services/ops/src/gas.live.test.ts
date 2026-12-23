// Measures the table in gas.ts again with the contracts of this commit.
import { ATTESTER, deployAzara, ISSUER, PUBLISHER } from "@azara/chain/testing/azara";
import { startChain } from "@azara/chain/testing/anvil";
import type { TestChain } from "@azara/chain/testing/anvil";
import { computeEpoch, proofFor, writeLedger } from "@azara/protocol";
import type { Address, Hex } from "@azara/protocol";
import { distributorAbi, factoryAbi, splitterAbi } from "@azara/protocol/abi";
import { encodeFunctionData, erc20Abi, toHex } from "viem";
import type { TransactionReceipt } from "viem";
import { afterAll, beforeAll, expect, it } from "vitest";
import { MEASURED } from "./gas.ts";
import type { Action } from "./gas.ts";

let chain: TestChain;
beforeAll(async () => {
  chain = await startChain();
});
afterAll(() => {
  chain.stop();
});

const wallet = (n: number): Address => `0x${(n + 1).toString(16).padStart(4, "0").repeat(10)}`;

it("matches what the transactions really use", async () => {
  const azara = await deployAzara(chain);
  const found: Partial<Record<Action, { gas: number; bytes: number }>> = {};
  const note = (action: Action, data: Hex, { gasUsed }: TransactionReceipt) => {
    found[action] = { gas: Number(gasUsed), bytes: (data.length - 2) / 2 };
  };
  const send = async (action: Action, from: number, to: Address, data: Hex, value = 0n) => {
    note(action, data, await chain.send(from, to, data, value));
  };

  const policyHash: Hex = `0x${"ab".repeat(32)}`;
  const startAt = await chain.now();
  const single = await azara.createDistributor({ policyHash, startAt });
  const { address: distributor, splitter } = await azara.createDistributor({
    policyHash, startAt, splitter: { beneficiary: wallet(90), shareBps: 3_000 },
  });
  if (splitter === null) throw new Error("there is no splitter");
  const params = {
    owner: chain.address(ISSUER), asset: wallet(0), reviewPeriod: 15n, claimWindow: 600n, startAt, policyHash, salt: toHex(1, { size: 32 }),
  };
  note("createDistributor", encodeFunctionData({ abi: factoryAbi, functionName: "createDistributor", args: [params] }), single.receipt);
  const withSplitter = await azara.createDistributor({ policyHash, startAt, splitter: { beneficiary: wallet(90), shareBps: 3_000 } });
  note(
    "createDistributorWithSplitter",
    encodeFunctionData({ abi: factoryAbi, functionName: "createDistributorWithSplitter", args: [params, wallet(90), 3_000] }),
    withSplitter.receipt,
  );

  await send("fund", ISSUER, distributor, "0x", 10n ** 18n);
  await chain.send(ISSUER, splitter, "0x", 10n ** 18n);
  await send("release", PUBLISHER, splitter, encodeFunctionData({ abi: splitterAbi, functionName: "release" }));

  // One epoch before the one that is measured, so that no storage is used for the first time. And no
  // recipient is new, because the first ETH of an account costs 25,000 gas more.
  await Promise.all(Array.from({ length: 25 }, (_, i) => chain.client.setBalance({ address: wallet(i), value: 1n })));
  await chain.wait(60);
  for (const epochId of [1n, 2n]) {
    const latest = await chain.client.getBlockNumber();
    const window = { startBlock: latest - 1n, endBlock: latest };
    const periodStart = startAt + 60n * (epochId - 1n);
    const pool = await chain.reader.readContract({ abi: distributorAbi, address: distributor, functionName: "available" });
    const bytes = writeLedger({
      mode: "fixed-split", chainId: 46_630n, distributor, epochId, policyHash, periodStart, periodEnd: periodStart + 60n, minAmount: 0n, pool,
      shares: Array.from({ length: 25 }, (_, i) => ({ account: wallet(i), share: 1n })), ...window,
    });
    const { root, dataHash, total, payouts, tree } = computeEpoch(bytes);
    const dataURI = `https://api-production-0000.up.railway.app/v1/ledgers/${dataHash}`;
    const args = [{ epochId, root, dataHash, total, pool, periodStart, periodEnd: periodStart + 60n, recipients: payouts.length, dataURI, ...window }] as const;
    await send("propose", PUBLISHER, distributor, encodeFunctionData({ abi: distributorAbi, functionName: "propose", args }));
    await send("attest", ATTESTER, distributor, encodeFunctionData({ abi: distributorAbi, functionName: "attest", args: [epochId, root, dataHash] }));
    await chain.wait(15);
    // Of 25 leaves some have a proof of four hashes, and which ones differs each time.
    const payout = payouts.find(({ account }) => proofFor(tree, account).length === 5);
    if (payout === undefined) throw new Error("no proof has five hashes");
    const claim = [epochId, payout.account, payout.amount, proofFor(tree, payout.account)] as const;
    await send("claim", ISSUER, distributor, encodeFunctionData({ abi: distributorAbi, functionName: "claim", args: claim }));
    await chain.wait(601);
    await send("close", PUBLISHER, distributor, encodeFunctionData({ abi: distributorAbi, functionName: "close", args: [epochId] }));
  }

  const token = await azara.deployToken("StagingToken");
  await azara.mint(token, chain.address(ISSUER), 10n);
  await send("transferToken", ISSUER, token, encodeFunctionData({ abi: erc20Abi, functionName: "transfer", args: [wallet(1), 1n] }));

  const off = Object.entries(MEASURED).filter(([action, { gas, bytes }]) => {
    const real = found[action as Action];
    return real === undefined || Math.abs(Number(gas) - real.gas) > real.gas * 0.05 || Number(bytes) !== real.bytes;
  });
  expect(off.map(([action]) => action), JSON.stringify(found)).toEqual([]);
});
