import type { Address, Hex, HoldersLedgerInput, Transfer } from "@azara/protocol";
import type { PublicClient } from "viem";
import { describe, expect, it } from "vitest";
import { addressToTopic, transferTopics } from "./logs.ts";
import { reconcileLedger } from "./reconcile.ts";

const TOKEN: Address = "0x00000000000000000000000000000000000000aa";
const account = (i: number): Address => `0x${i.toString(16).padStart(40, "0")}`;
const [ALICE, BOB, CAROL] = [account(1), account(2), account(3)];
const SEED: Hex = `0x${"5e".repeat(32)}`;
const [TRANSFER] = transferTopics() as [Hex];

/** A public RPC: it tells the balances of its newest block only until the first log query. */
function forgetfulClient(balances: Record<Address, bigint>, later: readonly Transfer[], supply = 100n) {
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
      expect([BigInt(fromBlock), BigInt(toBlock)]).toEqual([1_000n, 5_000n]);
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

describe("reconcileLedger", () => {
  it("reads the balances before the RPC forgets them, and only then the transfers since the period", async () => {
    const { client, asked } = forgetfulClient({ [ALICE]: 50n, [BOB]: 10n, [CAROL]: 40n }, since);
    expect(await reconcileLedger(client, ledger, SEED)).toEqual({ ok: true, checked: 2, differences: [] });
    expect(asked).toEqual([ALICE, CAROL]); // who held the token when the period ended
  });

  it("finds a balance that changed without a transfer, and a supply that doesn't fit", async () => {
    const { client } = forgetfulClient({ [ALICE]: 49n, [BOB]: 10n, [CAROL]: 40n }, since, 99n);
    const { ok, differences } = await reconcileLedger(client, ledger, SEED);
    expect(ok).toBe(false);
    expect(differences).toEqual(["all balances add up to 100, the total supply is 99", `${ALICE} has 49, its transfers add up to 50`]);
  });
});
