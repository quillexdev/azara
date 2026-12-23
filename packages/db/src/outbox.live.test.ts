import { Outbox } from "@azara/chain/tx";
import type { OutboxEvent, OutboxOptions } from "@azara/chain/tx";
import { artifact, startChain } from "@azara/chain/testing/anvil";
import type { TestChain } from "@azara/chain/testing/anvil";
import { distributorAbi } from "@azara/protocol/abi";
import type { Address, Hex } from "@azara/protocol";
import { eq } from "drizzle-orm";
import {
  concatHex, encodeAbiParameters, encodeFunctionData, erc20Abi, getContractAddress, RpcRequestError, TransactionReceiptNotFoundError,
} from "viem";
import type { PublicClient } from "viem";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { createOutboxStore } from "./outbox.ts";
import { outboxTxs } from "./schema.ts";
import { createTestDatabase } from "./testing/index.ts";
import type { TestDatabase } from "./testing/index.ts";

const SENDER = 3;
const ONE_ETHER = 10n ** 18n;
const tokenAbi = [
  ...erc20Abi,
  { type: "function", name: "mint", stateMutability: "nonpayable", inputs: [{ name: "to", type: "address" }, { name: "amount", type: "uint256" }], outputs: [] },
] as const;

let database: TestDatabase;
let chain: TestChain;
let token: Address;
beforeAll(async () => {
  [database, chain] = await Promise.all([createTestDatabase(inject("postgresPort")), startChain()]);
  const { bytecode } = artifact("StagingUSD", "Tokens");
  token = await chain.deploy(0, concatHex([bytecode, encodeAbiParameters([{ type: "address" }], [chain.address(SENDER)])]));
});
afterAll(async () => {
  chain.stop();
  await database.drop();
});

/** A fresh outbox, as after a restart. `client` can misbehave to act out a crash. */
function open(options: Partial<Pick<OutboxOptions, "client" | "maxFee" | "receiptWaitMs" | "patienceMs" | "refuse">> & { sender?: number } = {}) {
  const events: OutboxEvent[] = [];
  const outbox = new Outbox({
    store: createOutboxStore(database.app.db),
    client: options.client ?? chain.reader,
    account: chain.account(options.sender ?? SENDER),
    maxFee: options.maxFee ?? ONE_ETHER,
    receiptWaitMs: options.receiptWaitMs ?? 1_000,
    ...(options.patienceMs === undefined ? {} : { patienceMs: options.patienceMs }),
    ...(options.refuse === undefined ? {} : { refuse: options.refuse }),
    onEvent: (event) => events.push(event),
  });
  return { outbox, events };
}

const mint = (to: Address, amount: bigint) => encodeFunctionData({ abi: tokenAbi, functionName: "mint", args: [to, amount] });
const balance = (account: Address) => chain.client.readContract({ abi: tokenAbi, address: token, functionName: "balanceOf", args: [account] });
const nonce = () => chain.client.getTransactionCount({ address: chain.address(SENDER) });

describe("Outbox", () => {
  it("sends once, however often the same purpose is asked for", async () => {
    const to: Address = `0x${"01".repeat(20)}`;
    const { outbox, events } = open();
    for (let i = 0; i < 3; i++) {
      await outbox.enqueue({ purpose: "mint:1", to: token, data: mint(to, 7n) });
      await outbox.pump();
    }
    expect(await balance(to)).toBe(7n);
    expect(events.map(({ type }) => type)).toEqual(["sent", "confirmed"]);
    const [row] = await database.app.db.select().from(outboxTxs).where(eq(outboxTxs.purpose, "mint:1"));
    expect(row).toMatchObject({ status: "confirmed" });
    expect(row?.gasUsed).toBeGreaterThan(21_000n);
    expect(row?.feePaid).toBeGreaterThan(0n);
  });

  it("sends the same bytes again when it stopped before they went out", async () => {
    const to: Address = `0x${"02".repeat(20)}`;
    const before = await nonce();
    // The transaction is stored as sent, but the process dies before the network has it.
    const silent = { ...chain.reader, sendRawTransaction: () => Promise.reject(new Error("the connection broke")) } as unknown as PublicClient;
    const { outbox } = open({ client: silent, receiptWaitMs: 50 });
    await outbox.enqueue({ purpose: "mint:2", to: token, data: mint(to, 5n) });
    await outbox.pump();
    expect(await outbox.find("mint:2")).toMatchObject({ status: "sent" });
    expect(await balance(to)).toBe(0n);

    const hash = (await outbox.find("mint:2"))?.hash;
    const restarted = open({ receiptWaitMs: 50 });
    await restarted.outbox.pump(); // finds no receipt and sends the stored bytes
    await open().outbox.pump(); // waits longer, because the machine may be busy
    expect(await restarted.outbox.find("mint:2")).toMatchObject({ status: "confirmed", hash });
    expect(await balance(to)).toBe(5n);
    expect(await nonce()).toBe(before + 1);
  });

  it("does not send again when it stopped right after sending", async () => {
    const to: Address = `0x${"03".repeat(20)}`;
    const before = await nonce();
    // The transaction goes out and is mined, but the process dies before it sees the receipt.
    const crash = { ...chain.reader, getTransactionReceipt: () => Promise.reject(new Error("killed")) } as unknown as PublicClient;
    const first = open({ client: crash });
    await first.outbox.enqueue({ purpose: "mint:3", to: token, data: mint(to, 9n) });
    await expect(first.outbox.pump()).rejects.toThrow("killed");

    const restarted = open();
    await restarted.outbox.enqueue({ purpose: "mint:3", to: token, data: mint(to, 9n) });
    await restarted.outbox.pump();
    expect(restarted.events.map(({ type }) => type)).toEqual(["confirmed"]);
    expect(await balance(to)).toBe(9n);
    expect(await nonce()).toBe(before + 1);
  });

  it("starts over when something else took its nonce", async () => {
    const to: Address = `0x${"04".repeat(20)}`;
    const silent = { ...chain.reader, sendRawTransaction: () => Promise.reject(new Error("the connection broke")) } as unknown as PublicClient;
    const { outbox } = open({ client: silent, receiptWaitMs: 50 });
    await outbox.enqueue({ purpose: "mint:4", to: token, data: mint(to, 3n) });
    await outbox.pump();
    await chain.send(SENDER, chain.address(0), "0x", 1n); // the same key used elsewhere
    await database.app.db.update(outboxTxs).set({ sentAt: new Date(Date.now() - 120_000) }).where(eq(outboxTxs.purpose, "mint:4"));

    const restarted = open({ receiptWaitMs: 50, patienceMs: 500 });
    await restarted.outbox.pump();
    expect(await restarted.outbox.find("mint:4")).toMatchObject({ status: "sent" }); // one look is not enough
    await expect.poll(async () => {
      await restarted.outbox.pump();
      return await restarted.outbox.find("mint:4");
    }, { timeout: 10_000 }).toMatchObject({ status: "queued", nonce: null });
    await open().outbox.pump();
    expect(await restarted.outbox.find("mint:4")).toMatchObject({ status: "confirmed" });
    expect(await balance(to)).toBe(3n);
  });

  it.each([
    ["one server knows the nonce, and another one not yet the receipt", 0],
    ["the server that is asked is behind, and another one refuses the same bytes because their nonce is used", 1],
  ])("does not pay twice when %s", async (_, behind) => {
    const to: Address = `0x${`2${behind}`.repeat(20)}`;
    const purpose = `mint:behind:${behind}`;
    const late = {
      ...chain.reader,
      getTransactionReceipt: ({ hash }: { hash: Hex }) => Promise.reject(new TransactionReceiptNotFoundError({ hash })),
      getTransactionCount: async (args: Parameters<PublicClient["getTransactionCount"]>[0]) => (await chain.reader.getTransactionCount(args)) - behind,
    } as unknown as PublicClient;
    const { outbox } = open({ client: late, receiptWaitMs: 50 });
    await open().outbox.enqueue({ purpose, to: token, data: mint(to, 6n) });
    // The server falls behind right after the transaction was mined.
    await open({ client: { ...late, getTransactionCount: chain.reader.getTransactionCount }, receiptWaitMs: 50 }).outbox.pump();
    expect(await balance(to)).toBe(6n);
    await database.app.db.update(outboxTxs).set({ sentAt: new Date(Date.now() - 120_000) }).where(eq(outboxTxs.purpose, purpose));
    for (let round = 0; round < 3; round++) expect(await outbox.pump()).toBe(false);
    expect(await outbox.find(purpose)).toMatchObject({ status: "sent" });

    expect(await open().outbox.pump()).toBe(true);
    expect(await outbox.find(purpose)).toMatchObject({ status: "confirmed" });
    expect(await balance(to)).toBe(6n);
  });

  it("signs again with the same nonce when blocks have become too expensive for its fee", async () => {
    const to: Address = `0x${"22".repeat(20)}`;
    const { baseFeePerGas } = await chain.client.getBlock();
    if (baseFeePerGas === null) throw new Error("the chain has no base fee");
    const silent = { ...chain.reader, sendRawTransaction: () => Promise.reject(new Error("the connection broke")) } as unknown as PublicClient;
    const { outbox } = open({ client: silent, receiptWaitMs: 50 });
    await outbox.enqueue({ purpose: "mint:fee", to: token, data: mint(to, 2n) });
    await outbox.pump();
    const first = await outbox.find("mint:fee");
    await database.app.db.update(outboxTxs).set({ sentAt: new Date(Date.now() - 120_000) }).where(eq(outboxTxs.purpose, "mint:fee"));

    const expensive = async (fee: bigint) => {
      await chain.client.setNextBlockBaseFeePerGas({ baseFeePerGas: fee });
      await chain.client.mine({ blocks: 1 });
    };
    await expensive(10n * baseFeePerGas);
    expect(await open({ receiptWaitMs: 50 }).outbox.pump()).toBe(false);
    expect(await outbox.find("mint:fee")).toMatchObject({ status: "queued", nonce: null });
    expect(await open().outbox.pump()).toBe(true);
    const second = await outbox.find("mint:fee");
    expect(second).toMatchObject({ status: "confirmed", nonce: first?.nonce });
    expect(second?.hash).not.toBe(first?.hash);
    expect(await balance(to)).toBe(2n);
    await expensive(baseFeePerGas);
  });

  it("doesn't take its own transaction for another one that used the nonce", async () => {
    const to: Address = `0x${"0a".repeat(20)}`;
    // The receipt appears only after the nonce was asked for, as if it was mined in between.
    let isHidden = true;
    const slow = {
      ...chain.reader,
      getTransactionReceipt: ({ hash }: { hash: Hex }) =>
        isHidden ? Promise.reject(new TransactionReceiptNotFoundError({ hash })) : chain.reader.getTransactionReceipt({ hash }),
    };
    const { outbox } = open({ client: slow, receiptWaitMs: 50 });
    await outbox.enqueue({ purpose: "mint:11", to: token, data: mint(to, 6n) });
    expect(await outbox.pump()).toBe(false);
    await database.app.db.update(outboxTxs).set({ sentAt: new Date(Date.now() - 120_000) }).where(eq(outboxTxs.purpose, "mint:11"));

    const late = {
      ...slow,
      getTransactionCount: async (args: Parameters<PublicClient["getTransactionCount"]>[0]) => {
        const count = await chain.reader.getTransactionCount(args);
        isHidden = false;
        return count;
      },
    };
    expect(await open({ client: late, receiptWaitMs: 50 }).outbox.pump()).toBe(true);
    expect(await outbox.find("mint:11")).toMatchObject({ status: "confirmed" });
    expect(await balance(to)).toBe(6n);
  });

  it("names the contract error, sends nothing and goes on with the next one", async () => {
    const to: Address = `0x${"05".repeat(20)}`;
    const { bytecode } = artifact("AzaraDistributor");
    const config = {
      type: "tuple",
      components: [
        { name: "owner", type: "address" }, { name: "asset", type: "address" }, { name: "publisher", type: "address" },
        { name: "attester", type: "address" }, { name: "reviewPeriod", type: "uint64" }, { name: "claimWindow", type: "uint64" },
        { name: "roleDelay", type: "uint64" }, { name: "staleAfter", type: "uint64" }, { name: "startAt", type: "uint64" },
        { name: "policyHash", type: "bytes32" },
      ],
    } as const;
    const distributor = await chain.deploy(0, concatHex([bytecode, encodeAbiParameters([config], [{
      owner: chain.address(0), asset: `0x${"00".repeat(20)}`, publisher: chain.address(1), attester: chain.address(2),
      reviewPeriod: 60n, claimWindow: 600n, roleDelay: 120n, staleAfter: 120n, startAt: await chain.now(), policyHash: `0x${"11".repeat(32)}`,
    }])]));
    const before = await nonce();
    const { outbox, events } = open();
    await outbox.enqueue({
      purpose: "attest:0", to: distributor,
      data: encodeFunctionData({ abi: distributorAbi, functionName: "attest", args: [1n, `0x${"22".repeat(32)}`, `0x${"33".repeat(32)}`] }),
    });
    await outbox.enqueue({ purpose: "mint:5", to: token, data: mint(to, 1n) });
    await outbox.pump();
    expect(events[0]).toEqual({ type: "failed", purpose: "attest:0", error: "NotAttester" });
    expect(await outbox.find("attest:0")).toMatchObject({ status: "failed", error: "NotAttester", hash: null });
    expect(await balance(to)).toBe(1n);
    expect(await nonce()).toBe(before + 1);
  });

  it("queues a failed purpose again when it is asked for again", async () => {
    const to: Address = `0x${"06".repeat(20)}`;
    const { outbox } = open();
    const early = encodeFunctionData({ abi: tokenAbi, functionName: "transfer", args: [to, 50n] });
    await outbox.enqueue({ purpose: "transfer", to: token, data: early });
    await outbox.pump();
    expect(await outbox.find("transfer")).toMatchObject({ status: "failed" });
    await outbox.enqueue({ purpose: "mint:6", to: token, data: mint(chain.address(SENDER), 50n) });
    await outbox.pump();
    await outbox.enqueue({ purpose: "transfer", to: token, data: early });
    await outbox.pump();
    expect(await balance(to)).toBe(50n);
  });

  it("creates a contract once, also when it stopped before the transaction went out", async () => {
    const before = await nonce();
    const address = getContractAddress({ from: chain.address(SENDER), nonce: BigInt(before) });
    const { bytecode } = artifact("StagingToken", "Tokens");
    const intent = { purpose: "deploy:1", to: null, data: concatHex([bytecode, encodeAbiParameters([{ type: "address" }], [chain.address(SENDER)])]) };
    const silent = { ...chain.reader, sendRawTransaction: () => Promise.reject(new Error("the connection broke")) } as unknown as PublicClient;
    const { outbox } = open({ client: silent, receiptWaitMs: 50 });
    await outbox.enqueue(intent);
    await outbox.pump();
    expect(await chain.client.getCode({ address })).toBeUndefined();

    const restarted = open();
    await restarted.outbox.enqueue(intent);
    await restarted.outbox.pump();
    await restarted.outbox.pump();
    expect(await restarted.outbox.find("deploy:1")).toMatchObject({ status: "confirmed", to: null, nonce: before });
    expect(await chain.client.getCode({ address })).toBeDefined();
    expect(await nonce()).toBe(before + 1);
  });

  it("signs nothing when the last check refuses, and goes on with the next one", async () => {
    const to: Address = `0x${"09".repeat(20)}`;
    const before = await nonce();
    const asked: [string, number][] = [];
    const { outbox, events } = open({
      refuse: ({ purpose }, next) => {
        asked.push([purpose, next]);
        return Promise.resolve(purpose === "mint:9" ? "not now" : null);
      },
    });
    await outbox.enqueue({ purpose: "mint:9", to: token, data: mint(to, 1n) });
    await outbox.enqueue({ purpose: "mint:10", to: token, data: mint(to, 2n) });
    await outbox.pump();
    expect(asked).toEqual([["mint:9", before], ["mint:10", before]]);
    expect(events[0]).toEqual({ type: "failed", purpose: "mint:9", error: "not now" });
    expect(await outbox.find("mint:9")).toMatchObject({ status: "failed", error: "not now", hash: null });
    expect(await balance(to)).toBe(2n);
    expect(await nonce()).toBe(before + 1);
  });

  it("sends once when two processes both take themselves for the only one", async () => {
    const to: Address = `0x${"0b".repeat(20)}`;
    const before = await nonce();
    const second = open();
    // The second process does everything while the first one is about to sign.
    const first = open({
      refuse: async () => {
        await second.outbox.pump();
        return null;
      },
    });
    const id = await first.outbox.enqueue({ purpose: "mint:12", to: token, data: mint(to, 4n) });
    await expect(first.outbox.pump()).rejects.toThrow("was sent by another process");
    await createOutboxStore(database.app.db).markFailed(id, "too late to matter");
    expect(await second.outbox.find("mint:12")).toMatchObject({ status: "confirmed", nonce: before });
    expect(await balance(to)).toBe(4n);
    expect(await nonce()).toBe(before + 1);
  });

  it("sends again what a reorganisation has undone", async () => {
    const [first, second]: [Address, Address] = [`0x${"0c".repeat(20)}`, `0x${"0d".repeat(20)}`];
    // One of them fails on chain, and uses up its nonce all the same.
    const blind = { ...chain.reader, call: () => Promise.resolve({}), estimateGas: () => Promise.resolve(100_000n) } as unknown as PublicClient;
    const tooMuch = encodeFunctionData({ abi: tokenAbi, functionName: "transfer", args: [first, 10n ** 40n] });
    const snapshot = await chain.client.snapshot();
    const before = await nonce();
    const { outbox, events } = open({ client: blind, patienceMs: 400 });
    await outbox.enqueue({ purpose: "reorg:0", to: token, data: mint(first, 1n) });
    await outbox.enqueue({ purpose: "reorg:1", to: token, data: tooMuch });
    await outbox.enqueue({ purpose: "reorg:2", to: token, data: mint(second, 1n) });
    await outbox.pump();
    expect(events.filter(({ type }) => type !== "sent").map(({ type }) => type)).toEqual(["confirmed", "failed", "confirmed"]);
    expect(await nonce()).toBe(before + 3);
    await chain.client.revert({ id: snapshot });
    expect(await balance(first)).toBe(0n);

    // Without help, the next transaction would wait for a nonce that never comes.
    await outbox.enqueue({ purpose: "reorg:3", to: token, data: mint(second, 5n) });
    events.length = 0;
    await expect.poll(async () => {
      await outbox.pump();
      return await balance(second);
    }, { timeout: 10_000 }).toBe(6n);
    expect(await balance(first)).toBe(1n);
    expect(await nonce()).toBe(before + 4);
    expect(events.filter(({ type }) => type === "restored").map(({ purpose }) => purpose)).toEqual(["reorg:0", "reorg:1", "reorg:2"]);
  });

  it("sends what a reorganisation has undone in the order of the nonces, and not of the rows", async () => {
    const [first, second]: [Address, Address] = [`0x${"1b".repeat(20)}`, `0x${"1c".repeat(20)}`];
    const snapshot = await chain.client.snapshot();
    const before = await nonce();
    const refusing = open({ refuse: () => Promise.resolve("not now") }).outbox;
    await refusing.enqueue({ purpose: "order:0", to: token, data: mint(first, 1n) });
    await refusing.pump();
    const { outbox } = open();
    for (const [purpose, to] of [["order:1", second], ["order:0", first]] as const) {
      await outbox.enqueue({ purpose, to: token, data: mint(to, 1n) });
      await outbox.pump();
    }
    const nonces = await Promise.all(["order:0", "order:1"].map(async (purpose) => (await outbox.find(purpose))?.nonce));
    expect(nonces).toEqual([before + 1, before]);

    await chain.client.revert({ id: snapshot });
    let isShaky = true;
    const sendRawTransaction: PublicClient["sendRawTransaction"] = async (transaction) => {
      if (!isShaky) return await chain.reader.sendRawTransaction(transaction);
      isShaky = false;
      throw new Error("upstream timeout");
    };
    const after = open({ client: { ...chain.reader, sendRawTransaction }, patienceMs: 400, receiptWaitMs: 100 }).outbox;
    await expect.poll(async () => {
      await after.pump();
      return [await balance(first), await balance(second)];
    }, { timeout: 10_000 }).toEqual([1n, 1n]);
    expect([await nonce(), isShaky]).toEqual([before + 2, false]);
  });

  it("notices when a transaction fails that worked before a reorganisation", async () => {
    const [holder, to]: [number, Address] = [4, `0x${"1a".repeat(20)}`];
    const allow = (amount: bigint) =>
      chain.send(holder, token, encodeFunctionData({ abi: tokenAbi, functionName: "approve", args: [chain.address(SENDER), amount] }));
    const take = encodeFunctionData({ abi: tokenAbi, functionName: "transferFrom", args: [chain.address(holder), to, 9n] });
    await chain.send(SENDER, token, mint(chain.address(holder), 9n));
    await allow(9n);
    const snapshot = await chain.client.snapshot();
    const { outbox } = open({ patienceMs: 400 });
    await outbox.enqueue({ purpose: "reorg:take", to: token, data: take });
    await outbox.pump();
    expect(await outbox.find("reorg:take")).toMatchObject({ status: "confirmed" });

    await chain.client.revert({ id: snapshot });
    await allow(0n);
    await expect.poll(async () => {
      await outbox.pump();
      return (await outbox.find("reorg:take"))?.status;
    }, { timeout: 10_000 }).toBe("failed");
    expect(await balance(to)).toBe(0n);
    await allow(9n);
    await outbox.enqueue({ purpose: "reorg:take", to: token, data: take });
    await outbox.pump();
    expect(await balance(to)).toBe(9n);
  });

  it("says so when a transaction waits for very long", async () => {
    const to: Address = `0x${"0f".repeat(20)}`;
    const deaf = { ...chain.reader, sendRawTransaction: () => Promise.resolve("0x") } as unknown as PublicClient;
    // Ten times the patience is late. A busy machine needs a moment for the first look alone.
    const { outbox, events } = open({ client: deaf, receiptWaitMs: 10, patienceMs: 300 });
    await outbox.enqueue({ purpose: "mint:late", to: token, data: mint(to, 1n) });
    await outbox.pump();
    expect(events.map(({ type }) => type)).toEqual(["sent"]);
    await expect.poll(async () => {
      await outbox.pump();
      return events.at(-1);
    }, { timeout: 10_000 }).toMatchObject({ type: "late", refusal: null });
    const next = open({ receiptWaitMs: 10 });
    expect(await next.outbox.pump()).toBe(false); // sends the same bytes again
    await expect.poll(() => next.outbox.pump(), { timeout: 10_000 }).toBe(true);
    expect(await balance(to)).toBe(1n);
  });

  it("tells what the RPC says about a late transaction that it doesn't take", async () => {
    const to: Address = `0x${"1d".repeat(20)}`;
    const refusal = new RpcRequestError({ body: {}, error: { code: -32_000, message: "insufficient funds for gas" }, url: chain.url });
    const client = { ...chain.reader, sendRawTransaction: () => Promise.reject(refusal) } as unknown as PublicClient;
    const { outbox, events } = open({ client, receiptWaitMs: 10, patienceMs: 100 });
    await outbox.enqueue({ purpose: "mint:refused", to: token, data: mint(to, 1n) });
    await expect.poll(async () => {
      await outbox.pump();
      return events.find(({ type }) => type === "late");
    }, { timeout: 10_000 }).toMatchObject({ purpose: "mint:refused", refusal: "insufficient funds for gas" });
    await expect.poll(() => open({ receiptWaitMs: 10 }).outbox.pump(), { timeout: 10_000 }).toBe(true);
    expect(await balance(to)).toBe(1n);
  });

  it("takes over what another key has left unfinished, but nothing that it finished", async () => {
    const [old, next] = [6, 5];
    const to: Address = `0x${"0e".repeat(20)}`;
    const give = (amount: bigint) => encodeFunctionData({ abi: tokenAbi, functionName: "transfer", args: [to, amount] });
    for (const account of [old, next]) {
      await chain.send(SENDER, token, mint(chain.address(account), 100n));
    }
    const silent = { ...chain.reader, sendRawTransaction: () => Promise.reject(new Error("the connection broke")) } as unknown as PublicClient;
    const before = open({ sender: old });
    await before.outbox.enqueue({ purpose: "old:done", to: token, data: give(1n) });
    await before.outbox.pump();
    const dying = open({ sender: old, client: silent, receiptWaitMs: 50 });
    await dying.outbox.enqueue({ purpose: "old:sent", to: token, data: give(10n) });
    await dying.outbox.pump();
    await dying.outbox.enqueue({ purpose: "old:queued", to: token, data: give(20n) });

    const after = open({ sender: next });
    expect(await after.outbox.find("old:done")).toMatchObject({ status: "confirmed" });
    expect(await after.outbox.find("old:sent")).toBeNull();
    for (const [purpose, amount] of [["old:done", 1n], ["old:sent", 10n], ["old:queued", 20n]] as const) {
      await after.outbox.enqueue({ purpose, to: token, data: give(amount) });
    }
    await after.outbox.pump();
    expect(after.events.filter(({ type }) => type === "confirmed").map(({ purpose }) => purpose)).toEqual(["old:sent", "old:queued"]);
    expect(await balance(to)).toBe(31n);
  });

  it("holds back a transaction that would cost too much", async () => {
    const to: Address = `0x${"07".repeat(20)}`;
    const { outbox, events } = open({ maxFee: 1n });
    await outbox.enqueue({ purpose: "mint:7", to: token, data: mint(to, 1n) });
    await outbox.pump();
    expect(events.map(({ type }) => type)).toEqual(["held"]);
    expect(await outbox.find("mint:7")).toMatchObject({ status: "queued" });
    await open().outbox.pump();
    expect(await balance(to)).toBe(1n);
  });

  it("reports an RPC failure as such and tries again later", async () => {
    const to: Address = `0x${"08".repeat(20)}`;
    const down = { ...chain.reader, call: () => Promise.reject(new Error("no answer")) } as unknown as PublicClient;
    const { outbox } = open({ client: down });
    await outbox.enqueue({ purpose: "mint:8", to: token, data: mint(to, 1n) });
    await expect(outbox.pump()).rejects.toThrow("no answer");
    expect(await outbox.find("mint:8")).toMatchObject({ status: "queued" });
    await open().outbox.pump();
    expect(await balance(to)).toBe(1n);
  });
});
