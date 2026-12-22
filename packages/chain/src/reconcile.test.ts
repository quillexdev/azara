import type { Address, Hex, HoldersLedgerInput, Transfer } from "@azara/protocol";
import type { PublicClient } from "viem";
import { describe, expect, it } from "vitest";
import type { TransferStore } from "./balances.ts";
import { addressToTopic, transferTopics } from "./logs.ts";
import { reconcileLedger } from "./reconcile.ts";

const TOKEN: Address = "0x00000000000000000000000000000000000000aa";
const account = (i: number): Address => `0x${i.toString(16).padStart(40, "0")}`;
const [ALICE, BOB, CAROL] = [account(1), account(2), account(3)];
const SEED: Hex = `0x${"5e".repeat(32)}`;
const [TRANSFER] = transferTopics() as [Hex];

/** A store that has these transfers, and every other one before `next`. */
const storeWith = (next: bigint, transfers: readonly Transfer[] = [], from = 0n) => ({
  read: (work: (view: unknown) => Promise<unknown>) => work({
    stored: () => Promise.resolve({ from, next }),
    async *transfers(_token: Address, first: bigint, end: bigint) {
      yield await Promise.resolve(transfers.filter(({ block }) => block >= first && block < end));
    },
  }),
}) as unknown as TransferStore;

/** A public RPC: it tells the balances of its newest block only until the first log query, which has to begin at `from`. */
function forgetfulClient(balances: Record<Address, bigint>, later: readonly Transfer[], supply = 100n, from = 1_000n) {
  let isGone = false;
  const asked: Address[] = [];
  const answer = <T>(value: T) => (isGone ? Promise.reject(new Error("historical state is not available")) : Promise.resolve(value));
  const client = {
    getBlock: () => Promise.resolve({ number: 5_000n, timestamp: 9_000n }),
    readContract: () => answer(supply),
    multicall: ({ contracts, blockNumber }: { contracts: { args: [Address] }[]; blockNumber: bigint }) => {
      expect(blockNumber).toBe(5_000n);
      asked.push(...contracts.map(({ args }) => args[0]));
      return answer(contracts.map(({ args }) => balances[args[0]] ?? 0n));
    },
    request: ({ params: [{ fromBlock, toBlock }] }: { params: [{ fromBlock: Hex; toBlock: Hex }] }) => {
      isGone = true;
      expect([BigInt(fromBlock), BigInt(toBlock)]).toEqual([from, 5_000n]);
      return Promise.resolve(later.map(({ block, logIndex, from, to, amount }) => ({
        address: TOKEN, blockNumber: `0x${block.toString(16)}`, blockHash: "0x01", logIndex: `0x${logIndex.toString(16)}`, transactionHash: "0x02",
        topics: [TRANSFER, addressToTopic(from), addressToTopic(to)], data: `0x${amount.toString(16).padStart(64, "0")}`, removed: false,
      })));
    },
  };
  return { client: client as unknown as PublicClient, asked };
}

const ledger = {
  mode: "holders-twab", token: TOKEN, startBlock: 500n, endBlock: 1_000n,
  opening: [{ account: ALICE, balance: 60n }, { account: BOB, balance: 40n }],
  transfers: [{ block: 700n, logIndex: 0, from: BOB, to: CAROL, amount: 40n }],
} as unknown as HoldersLedgerInput;
const since: Transfer[] = [{ block: 1_200n, logIndex: 3, from: ALICE, to: BOB, amount: 10n }];
const AFTER = { [ALICE]: 50n, [BOB]: 10n, [CAROL]: 40n };
const FINE = { ok: true, checked: 2, differences: [] };

describe("reconcileLedger", () => {
  it("reads the balances before the RPC forgets them, and only then the transfers since the period", async () => {
    const { client, asked } = forgetfulClient(AFTER, since);
    expect(await reconcileLedger({ client, store: storeWith(1_000n) }, ledger, SEED)).toEqual(FINE);
    expect(asked).toEqual([ALICE, CAROL]); // who held the token when the period ended
  });

  it("asks the RPC only for transfers that are not stored yet", async () => {
    const [stored, last] = [{ ...since[0], amount: 4n }, { ...since[0], block: 3_000n, amount: 6n }] as [Transfer, Transfer];
    const { client } = forgetfulClient(AFTER, [last], 100n, 2_000n);
    expect(await reconcileLedger({ client, store: storeWith(2_000n, [stored]) }, ledger, SEED)).toEqual(FINE);
    // A store that is ahead of this RPC says more than the RPC can confirm.
    const early = forgetfulClient(AFTER, [], 100n);
    const ahead = storeWith(6_000n, [...since, { ...last, block: 5_001n }]);
    expect(await reconcileLedger({ client: early.client, store: ahead }, ledger, SEED)).toEqual(FINE);
    // One that has summed up the period doesn't help.
    const { client: whole } = forgetfulClient(AFTER, since);
    expect(await reconcileLedger({ client: whole, store: storeWith(2_000n, [], 1_001n) }, ledger, SEED)).toEqual(FINE);
  });

  it("gives no answer when the RPC has not seen the end of the period", async () => {
    const { client } = forgetfulClient(AFTER, []);
    const later = { ...ledger, endBlock: 5_002n };
    await expect(reconcileLedger({ client, store: storeWith(5_002n) }, later, SEED)).rejects.toMatchObject({ code: "BLOCK_NOT_FOUND" });
  });

  it("finds a balance that changed without a transfer, and a supply that doesn't fit", async () => {
    const { client } = forgetfulClient({ [ALICE]: 49n, [BOB]: 10n, [CAROL]: 40n }, since, 99n);
    const { ok, differences } = await reconcileLedger({ client, store: storeWith(1_000n) }, ledger, SEED);
    expect(ok).toBe(false);
    expect(differences).toEqual(["all balances add up to 100, the total supply is 99", `${ALICE} has 49, its transfers add up to 50`]);
  });
});
