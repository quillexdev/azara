import { startChain } from "@azara/chain/testing/anvil";
import type { TestChain } from "@azara/chain/testing/anvil";
import { deployAzara } from "@azara/chain/testing/azara";
import type { Azara } from "@azara/chain/testing/azara";
import { createReader } from "@azara/chain/clients";
import type { Address } from "@azara/protocol";
import { factoryAbi } from "@azara/protocol/abi";
import { encodeFunctionData, erc20Abi, toHex } from "viem";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { log, newAccount, newAddress } from "../testing/setup.ts";
import { Gone, startRpc } from "../testing/server.ts";
import type { TestServer } from "../testing/server.ts";
import { newestBlock, readNow, Wallet } from "./wallets.ts";
import type { Link } from "./wallets.ts";
import { Watch } from "./watch.ts";

let chain: TestChain;
let azara: Azara;
/** An RPC that a test can disturb. */
let rpc: TestServer;
let disturb: (method: string, result: unknown) => unknown;

beforeAll(async () => {
  chain = await startChain();
  azara = await deployAzara(chain);
  rpc = await startRpc(chain.url, (method, result) => disturb(method, result));
});
afterEach(() => {
  disturb = (_, result) => result;
});
afterAll(() => {
  rpc.stop();
  chain.stop();
});

const openLink = (signal = new AbortController().signal): Link => {
  disturb = (_, result) => result;
  return { chainId: 46_630, client: createReader({ chainId: 46_630, urls: [rpc.url], requestsPerSecond: 1_000 }), signal, pollMs: 20, height: 0n };
};
const openWallet = async (link: Link): Promise<Wallet> => {
  const account = newAccount();
  await chain.client.setBalance({ address: account.address, value: 10n ** 18n });
  return new Wallet(account, link);
};

describe("a wallet", () => {
  it("sends what is asked for at the same time one after the other", async () => {
    const wallet = await openWallet(openLink());
    const friends = Array.from({ length: 5 }, newAddress);
    const receipts = await Promise.all(friends.map((to, i) => wallet.send({ to, value: BigInt(i + 1) })));
    expect(receipts.map(({ status }) => status)).toEqual(friends.map(() => "success"));
    expect(await Promise.all(friends.map((address) => chain.client.getBalance({ address })))).toEqual([1n, 2n, 3n, 4n, 5n]);
    expect(await chain.client.getTransactionCount({ address: wallet.address })).toBe(5);
  });

  it("tells the hash before there is a receipt", async () => {
    const wallet = await openWallet(openLink());
    const seen: string[] = [];
    disturb = (method, result) => {
      if (method === "eth_getTransactionReceipt") seen.push("looked for the receipt");
      return result;
    };
    const { transactionHash } = await wallet.send({ to: newAddress(), value: 1n }, undefined, (hash) => seen.push(hash));
    expect(seen.slice(0, 2)).toEqual([transactionHash, "looked for the receipt"]);
  });

  it("sends nothing that would fail, says why, and works afterwards", async () => {
    const wallet = await openWallet(openLink());
    const token = await azara.deployToken("StagingUSD");
    const data = encodeFunctionData({ abi: erc20Abi, functionName: "transfer", args: [chain.address(1), 1n] });
    await expect(wallet.send({ to: token, data })).rejects.toThrow(`a call to ${token} would fail: `);
    expect(await chain.client.getTransactionCount({ address: wallet.address })).toBe(0);
    expect((await wallet.send({ to: newAddress(), value: 1n })).status).toBe("success");
  });

  it("finds its transaction when the answer to it got lost", async () => {
    const wallet = await openWallet(openLink());
    let isLost = false;
    disturb = (method, result) => {
      if (method !== "eth_sendRawTransaction" || isLost) return result;
      isLost = true;
      throw new Gone();
    };
    const to = newAddress();
    expect((await wallet.send({ to, value: 3n })).status).toBe("success");
    expect(isLost).toBe(true);
    expect(await chain.client.getBalance({ address: to })).toBe(3n);
    expect(await chain.client.getTransactionCount({ address: wallet.address })).toBe(1);
  });
});

describe("the newest state", () => {
  it("never comes from a server that is behind", async () => {
    const link = openLink();
    const { number: known } = await newestBlock(link);
    await chain.client.mine({ blocks: 2 });
    await newestBlock(link);
    let oldAnswers = 2;
    disturb = (method, result) => {
      if (method !== "eth_getBlockByNumber" || oldAnswers === 0) return result;
      oldAnswers--;
      return { ...(result as object), number: toHex(known) };
    };
    await expect(newestBlock(link)).rejects.toThrow(`the RPC is at block ${known}, and block ${known + 2n} exists`);
    expect(await readNow(link, (block) => Promise.resolve(block))).toBe(known + 2n);
    expect(oldAnswers).toBe(0);
  });
});

describe("the watch", () => {
  const open = (change: { signal?: AbortSignal; patienceSeconds?: number } = {}) =>
    new Watch({ link: openLink(change.signal), everyMs: 20, patienceSeconds: change.patienceSeconds ?? 20, log });
  const create = async (): Promise<Address> =>
    (await azara.createDistributor({ policyHash: `0x${"01".repeat(32)}`, startAt: await chain.now() })).address;

  it("tells everybody who waits, each about their own distributor", async () => {
    const [one, two] = [await create(), await create()];
    const watch = open();
    const paid = (address: Address, amount: bigint) => watch.until(address, `${amount} arrives`, ({ available }) => available === amount && available);
    const waits = Promise.all([paid(one, 5n), paid(two, 7n), watch.untilTime((await chain.now()) + 1_000n)]);
    // Nobody knows this one, which must not stop the others.
    const stranger = watch.until(newAddress(), "a stranger appears", () => true, 1);
    await expect(stranger).rejects.toThrow("it never happened that a stranger appears");
    await chain.send(4, one, "0x", 5n);
    await chain.send(4, two, "0x", 7n);
    await chain.wait(1_000);
    expect(await waits).toEqual([5n, 7n, await chain.now()]);
  });

  it("says what it saw last when something never happens", async () => {
    const address = await create();
    await expect(open({ patienceSeconds: 0.2 }).until(address, "an epoch opens", ({ last }) => last)).rejects.toThrow(
      new RegExp(`it never happened that an epoch opens. ${address} last showed no epoch, 0 available and \\d+ as the start of the next period`),
    );
  });

  it("lets everybody go when it is told to stop", async () => {
    const stop = new AbortController();
    const waiting = open({ signal: stop.signal }).until(await create(), "an epoch opens", ({ last }) => last);
    setTimeout(() => { stop.abort(new Error("received SIGTERM")); }, 100);
    await expect(waiting).rejects.toThrow("received SIGTERM");
  });

  it("passes on what is wrong with the state itself", async () => {
    const broken = open().until(await create(), "an epoch opens", () => {
      throw new Error("the epoch was cancelled");
    });
    await expect(broken).rejects.toThrow("the epoch was cancelled");
    expect(await chain.client.readContract({ abi: factoryAbi, address: azara.factory, functionName: "publisher" })).toBeTruthy();
  });
});
