import type { Address } from "@azara/protocol";
import { computeEpoch, writeLedger, ZERO_ADDRESS } from "@azara/protocol";
import type { HoldersLedgerInput, Transfer } from "@azara/protocol";
import { Random } from "@azara/protocol/testing";
import { describe, expect, it } from "vitest";
import { computeShares } from "./shares.ts";
import type { Balances } from "./shares.ts";

const account = (n: number): Address => `0x${n.toString(16).padStart(40, "0")}`;
const [ana, ben, pool, late] = [account(1), account(2), account(3), account(4)];
const at = (block: bigint, balances: [Address, bigint][]): Balances => ({ block, of: new Map(balances) });
const window = { startBlock: 100n, endBlock: 110n, excluded: [ZERO_ADDRESS], pool: 1_000n, minAmount: 0n };

describe("the second computation of the shares", () => {
  it("counts the balance at the end of every block", () => {
    const shares = computeShares({ ...window, balances: [at(90n, [[ana, 10n], [ben, 30n]]), at(105n, [[ana, 30n], [ben, 10n]])] });
    // Ana had 10 for five blocks and 30 for the five after that.
    expect([...shares]).toEqual([[ana, { weight: 200n, amount: 500n }], [ben, { weight: 200n, amount: 500n }]]);
  });

  it("takes the last of several balances before the window, and none after it", () => {
    const balances = [at(80n, [[ana, 1n]]), at(100n, [[ana, 3n], [ben, 1n]]), at(110n, [[late, 1_000n]])];
    expect(computeShares({ ...window, balances })).toEqual(new Map([[ana, { weight: 30n, amount: 750n }], [ben, { weight: 10n, amount: 250n }]]));
  });

  it("gives next to nothing to somebody who bought in the last block", () => {
    const shares = computeShares({ ...window, balances: [at(100n, [[ana, 100n]]), at(109n, [[ana, 100n], [late, 100n]])] });
    expect(shares.get(late)).toEqual({ weight: 100n, amount: 90n });
    expect(shares.get(ana)).toEqual({ weight: 1_000n, amount: 909n });
  });

  it("leaves out who is excluded, who gets nothing, and who gets too little", () => {
    const balances = [at(100n, [[ana, 997n], [ben, 3n], [pool, 5_000n], [late, 0n]])];
    expect([...computeShares({ ...window, balances, excluded: [pool] }).keys()]).toEqual([ana, ben]);
    expect([...computeShares({ ...window, balances, excluded: [pool], minAmount: 4n }).keys()]).toEqual([ana]);
    expect([...computeShares({ ...window, balances, excluded: [pool], pool: 100n }).keys()]).toEqual([ana]);
    expect(computeShares({ ...window, balances: [at(100n, [[pool, 1n]])], excluded: [pool] }).size).toBe(0);
  });

  it("refuses to guess what was there at the start", () => {
    expect(() => computeShares({ ...window, balances: [] })).toThrow("nobody noted");
    expect(() => computeShares({ ...window, balances: [at(101n, [[ana, 1n]])] })).toThrow("nobody noted");
  });

  it("agrees with the engine on random transfers", () => {
    const random = new Random(12);
    for (let round = 0; round < 50; round++) {
      const [startBlock, distributor] = [1_000n, account(500)];
      const endBlock = startBlock + 1n + BigInt(random.below(60));
      const holders = new Map<Address, bigint>(Array.from({ length: 8 }, (_, n) => [account(n + 11), 1_000n + random.upTo(70)]));
      holders.set(distributor, 1_000n);
      const opening = [...holders].map(([address, balance]) => ({ account: address, balance }));
      const balances: Balances[] = [{ block: startBlock - 1n, of: new Map(holders) }];
      const transfers: Transfer[] = [];
      for (let block = startBlock; block < endBlock; block++) {
        if (random.chance(60)) continue;
        const count = 1 + random.below(3);
        for (let logIndex = 0; logIndex < count; logIndex++) {
          const [from = ana, to = ben] = random.shuffle([...new Set([...holders.keys(), late])]);
          const held = holders.get(from) ?? 0n;
          if (held === 0n) continue;
          const amount = 1n + (random.bits(80) % held);
          holders.set(from, held - amount);
          holders.set(to, (holders.get(to) ?? 0n) + amount);
          transfers.push({ block, logIndex, from, to, amount });
        }
        balances.push({ block, of: new Map(holders) });
      }
      const exclude = [account(13)];
      const input: HoldersLedgerInput = {
        mode: "holders-twab", chainId: 1n, distributor, epochId: 1n, policyHash: `0x${"11".repeat(32)}`, token: account(900),
        periodStart: 1n, periodEnd: 2n, startBlock, endBlock, pool: 10n ** 18n, minAmount: random.upTo(50), exclude, opening, transfers,
      };
      const { payouts } = computeEpoch(writeLedger(input));
      const shares = computeShares({ ...input, balances, excluded: [ZERO_ADDRESS, distributor, ...exclude] });
      const own = [...shares].map(([address, share]) => ({ account: address, ...share })).sort((a, b) => (a.account < b.account ? -1 : 1));
      expect(own).toEqual(payouts.map(({ account: address, weight, amount }) => ({ account: address, weight, amount })));
    }
  });
});
