import { connect, createServer } from "node:net";
import type { AddressInfo } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";
import type { Address, Hex, Transfer } from "@azara/protocol";
import { balancesAt } from "@azara/chain/balances";
import type { TransferStore } from "@azara/chain/balances";
import type { BlockFinder } from "@azara/chain/blocks";
import { addressToTopic, transferTopics } from "@azara/chain/logs";
import { makeRoom, readLostAgain, shareRoom, syncInTurns, syncTransfers } from "@azara/chain/transfers";
import type { Payer, Payers } from "@azara/chain/transfers";
import type { Candidate, TokenRounds } from "@azara/chain/turns";
import { eq, getTableColumns, is, sql } from "drizzle-orm";
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import type { PublicClient } from "viem";
import { afterAll, beforeAll, describe, expect, inject, it, vi } from "vitest";
import { openDatabase, schemaVersion } from "./client.ts";
import { migrate } from "./migrate.ts";
import * as schema from "./schema.ts";
import { readSetting, writeSetting } from "./settings.ts";
import { createTestDatabase } from "./testing/index.ts";
import type { TestDatabase } from "./testing/index.ts";
import { createTransferStore } from "./transfers.ts";

let database: TestDatabase;
beforeAll(async () => void (database = await createTestDatabase(inject("postgresPort"))));
afterAll(() => database.drop());

const TOKEN: Address = "0x00000000000000000000000000000000000000ff";
const ZERO: Address = "0x0000000000000000000000000000000000000000";
const [ALICE, BOB]: [Address, Address] = [`0x${"a1".repeat(20)}`, `0x${"b0".repeat(20)}`];
const snake = (name: string) => name.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`);
/** Stores transfers of one token behind those that it already has. */
const append = async (store: TransferStore, token: Address, transfers: readonly Transfer[], next: bigint) =>
  await store.append(new Map([[token, transfers]]), (await store.nextBlock(token)) ?? 0n, next);

describe("migrations", () => {
  it("run once", async () => {
    expect(await migrate(database.urls.migrator)).toEqual([]);
    expect(await schemaVersion(database.app.db)).toBe(schema.SCHEMA_VERSION);
  });

  it("create exactly the tables and columns of the typed schema", async () => {
    // Postgres shows each role only the columns it may use, and the migrator owns them all.
    const migrator = openDatabase({ url: database.urls.migrator });
    const { rows } = await migrator.db.execute<{ name: string; columns: string[] }>(sql`
      select c.table_schema || '.' || c.table_name as name,
        array_agg(c.column_name || ' ' || c.udt_name || case c.is_nullable when 'NO' then ' required' else '' end order by c.column_name) as columns
      from information_schema.columns c
      where c.table_schema in ('public', 'attester') and c.table_name <> 'schema_migrations'
      group by 1`);
    await migrator.close();
    const inDatabase = new Map(rows.map(({ name, columns }) => [name, columns]));
    const typeNames: Record<string, string> = {
      bigint: "int8", "numeric(78, 0)": "numeric", "numeric(20, 0)": "numeric", integer: "int4", boolean: "bool", "timestamp with time zone": "timestamptz", "text[]": "_text",
    };
    const exported: unknown[] = Object.values(schema);
    const typed = exported.filter((value) => is(value, PgTable));
    for (const table of typed) {
      const { name, schema: inSchema } = getTableConfig(table);
      const columns = Object.entries(getTableColumns(table)).map(([key, column]) => {
        const type = column.getSQLType();
        return `${snake(key)} ${typeNames[type] ?? type}${column.notNull ? " required" : ""}`;
      });
      expect(inDatabase.get(`${inSchema ?? "public"}.${name}`), name).toEqual(columns.sort());
    }
    // The attester's copies have the same columns as the originals.
    const copies = ["chain_cursors", "token_transfers", "balance_checkpoints", "outbox_txs", "heartbeats"];
    for (const name of copies) expect(inDatabase.get(`attester.${name}`)).toEqual(inDatabase.get(`public.${name}`));
    const known = typed.map((table) => getTableConfig(table)).map(({ name, schema: inSchema }) => `${inSchema ?? "public"}.${name}`);
    expect([...inDatabase.keys()].sort()).toEqual([...new Set([...known, ...copies.map((name) => `attester.${name}`)])].sort());
  });
});

describe("roles", () => {
  const refuses = async (attempt: Promise<unknown>) => {
    const error = await attempt.then(() => null, (reason: unknown) => reason as { cause?: { code?: string } });
    expect(error?.cause?.code).toBe("42501"); // insufficient_privilege
  };

  it("keep the attester out of everything the publisher writes", async () => {
    const { db } = database.attester;
    for (const table of ["payouts", "epochs", "epoch_jobs", "settings", "distributors"]) {
      await refuses(db.execute(sql`select 1 from ${sql.identifier("public")}.${sql.identifier(table)}`));
    }
    await refuses(db.execute(sql`select 1 from public.token_transfers`));
    await refuses(db.execute(sql`insert into public.ledgers (data_hash) values ('0x')`));
    await refuses(db.execute(sql`delete from public.policies`));
  });

  it("let the attester read ledgers, policies, and where the transfers of a token begin", async () => {
    await database.attester.db.select().from(schema.ledgers);
    await database.attester.db.select().from(schema.policies);
    await database.attester.db.execute(sql`select first_transfer from public.chain_cursors`);
    await refuses(database.attester.db.execute(sql`update public.chain_cursors set first_transfer = 1`));
  });

  it("keep the other services from changing the attester's data", async () => {
    const { db } = database.app;
    await db.select().from(schema.reviews);
    await refuses(db.delete(schema.reviews));
    await refuses(db.execute(sql`select 1 from attester.token_transfers`));
  });

  it("let only the migrator change tables", async () => {
    await refuses(database.app.db.execute(sql`create table extra (id integer)`));
    await refuses(database.attester.db.execute(sql`create table attester.extra (id integer)`));
  });
});

describe("transfer store", () => {
  it("keeps the attester's transfers apart from the publisher's", async () => {
    const own = createTransferStore(database.attester.db);
    await own.start(TOKEN, 5n);
    expect(await own.nextBlock(TOKEN)).toBe(5n);
    expect(await createTransferStore(database.app.db).nextBlock(TOKEN)).toBeNull();
    await own.forget(TOKEN);
  });

  const at = (store: TransferStore, block: bigint) => store.read((view) => balancesAt(view, TOKEN, block));
  /** `count` transfers, seven in each block from block 1 on. Each account gets one unit and passes nothing on. */
  const mints = (count: number, to = (i: number): Address => `0x${(i + 1).toString(16).padStart(40, "0")}`) =>
    Array.from({ length: count }, (_, i): Transfer => ({ block: BigInt(1 + Math.floor(i / 7)), logIndex: i % 7, from: ZERO, to: to(i), amount: 1n }));

  it("tells the balances at every block, until older transfers are summed up", async () => {
    const store = createTransferStore(database.app.db);
    await store.start(TOKEN, 1n);
    const huge = 2n ** 200n;
    await append(store, TOKEN, [
      { block: 1n, logIndex: 0, from: ZERO, to: ALICE, amount: huge },
      { block: 2n, logIndex: 0, from: ALICE, to: BOB, amount: 40n },
      { block: 2n, logIndex: 1, from: BOB, to: ALICE, amount: 10n },
      { block: 9n, logIndex: 0, from: ALICE, to: ZERO, amount: huge - 30n },
    ], 20n);
    const beforeBurn = new Map([[ALICE, huge - 30n], [BOB, 30n]]);
    const history: [bigint, Map<Address, bigint>][] = [
      [1n, new Map<Address, bigint>()], [2n, new Map([[ALICE, huge]])], [3n, beforeBurn], [9n, beforeBurn], [10n, new Map([[BOB, 30n]])], [20n, new Map([[BOB, 30n]])],
    ];
    await expect(at(store, 21n)).rejects.toMatchObject({ code: "BLOCK_NOT_FOUND" });
    for (const summedUpTo of [0n, 2n, 3n, 10n, 20n]) {
      if (summedUpTo > 0n) await store.sumUp(TOKEN, summedUpTo);
      for (const [block, balances] of history) {
        if (block >= summedUpTo) expect(await at(store, block)).toEqual(balances);
        else await expect(at(store, block)).rejects.toMatchObject({ code: "CAPACITY_EXCEEDED" });
      }
    }
    expect(await store.count(TOKEN)).toBe(0);
    expect(await store.sumUp(TOKEN, 5n)).toBe(1); // was done before, so nothing changes
    expect(await store.sumUp(TOKEN, 21n)).toBe(1); // is not read yet
    expect(await at(store, 20n)).toEqual(new Map([[BOB, 30n]]));
    await store.forget(TOKEN);
    expect(await store.nextBlock(TOKEN)).toBeNull();
    expect(await store.sumUp(TOKEN, 5n)).toBe(0);
  });

  it("sums up what a hostile token reports, and says that it is impossible", async () => {
    const store = createTransferStore(database.app.db);
    await store.start(TOKEN, 0n);
    const most = 2n ** 256n - 1n;
    const lies = Array.from({ length: 20 }, (_, i): Transfer => ({ block: 1n, logIndex: i, from: ALICE, to: BOB, amount: most }));
    await append(store, TOKEN, lies, 5n);
    await expect(at(store, 5n)).rejects.toMatchObject({ code: "RECONCILIATION_FAILED" });
    expect(await store.sumUp(TOKEN, 2n)).toBe(2);
    expect(await store.read((view) => view.opening(TOKEN))).toEqual(new Map([[ALICE, -20n * most], [BOB, 20n * most]]));
    await expect(at(store, 5n)).rejects.toMatchObject({ code: "RECONCILIATION_FAILED" });
    await store.forget(TOKEN);
  });

  it("stores the same transfers only once", async () => {
    const store = createTransferStore(database.app.db);
    await store.start(TOKEN, 0n);
    const transfer = { block: 1n, logIndex: 0, from: ZERO, to: ALICE, amount: 5n };
    await append(store, TOKEN, [transfer], 2n);
    await append(store, TOKEN, [transfer], 2n);
    expect(await at(store, 2n)).toEqual(new Map([[ALICE, 5n]]));
    await store.forget(TOKEN);
  });

  it("reads more rows than fit in one batch, in order", async () => {
    const store = createTransferStore(database.app.db);
    await store.start(TOKEN, 0n);
    const transfers = mints(45_000, () => ALICE).map((transfer, i) => ({ ...transfer, amount: BigInt(i + 1) }));
    await append(store, TOKEN, transfers, 10_000n);
    const amounts = await store.read(async (view) => {
      const found: bigint[] = [];
      for await (const batch of view.transfers(TOKEN, 0n, 10_000n)) found.push(...batch.map(({ amount }) => amount));
      return found;
    });
    expect(amounts).toEqual(transfers.map(({ amount }) => amount));
    await store.forget(TOKEN);
  });

  it("shows a reader one moment, whatever happens meanwhile", async () => {
    const store = createTransferStore(database.app.db);
    await store.start(TOKEN, 0n);
    await append(store, TOKEN, mints(70), 11n);
    const { before, after } = await store.read(async (view) => {
      const first = await balancesAt(view, TOKEN, 5n);
      await store.sumUp(TOKEN, 11n);
      await store.forget(TOKEN);
      return { before: first, after: await balancesAt(view, TOKEN, 5n) };
    });
    expect(before.size).toBe(28);
    expect(after).toEqual(before);
    await expect(at(store, 5n)).rejects.toMatchObject({ code: "BLOCK_NOT_FOUND" });
  });

  it("does not mix up a sum with a token that is forgotten and read again at the same time", async () => {
    const store = createTransferStore(database.app.db);
    for (let round = 0; round < 5; round++) {
      await store.start(TOKEN, 0n);
      await append(store, TOKEN, mints(20_000), 3_000n);
      const again = async () => {
        await store.forget(TOKEN);
        await store.start(TOKEN, 0n);
        await append(store, TOKEN, mints(700), 101n);
      };
      await Promise.all([store.sumUp(TOKEN, 2_000n), again()]);
      expect(await store.read((view) => view.stored(TOKEN))).toEqual({ from: 0n, next: 101n });
      expect((await at(store, 101n)).size).toBe(700);
      await store.forget(TOKEN);
    }
  });

  it("keeps what is needed, and only the newest transfers of a token that takes too much space", async () => {
    const store = createTransferStore(database.app.db);
    const stored = () => store.read((view) => view.stored(TOKEN));
    const limits = { worthIt: 100, perToken: 1_000, keptPerToken: 700, inTotal: 1_500, accounts: 5_000 };
    await store.start(TOKEN, 0n);
    await append(store, TOKEN, mints(980), 141n);
    const makeRoomFrom = (needed: bigint, change = {}) => makeRoom(store, TOKEN, () => Promise.resolve(needed), { ...limits, ...change });

    await makeRoomFrom(14n); // only 91 are older, which isn't worth it
    expect(await stored()).toEqual({ from: 0n, next: 141n });
    await makeRoomFrom(21n);
    expect(await stored()).toEqual({ from: 21n, next: 141n });
    expect(await store.count(TOKEN)).toBe(840);
    expect((await at(store, 21n)).size).toBe(140);

    // More than 1,000 are stored, so the newest 700 have to do.
    await append(store, TOKEN, mints(1_400).slice(980), 201n);
    await makeRoomFrom(21n);
    expect(await store.count(TOKEN)).toBe(700);
    expect(await stored()).toEqual({ from: 101n, next: 201n });
    expect((await at(store, 201n)).size).toBe(1_400);

    expect(await store.sizes()).toEqual([{ token: TOKEN, transfers: 700, accounts: 700 }]);
    await expect(makeRoomFrom(190n, { accounts: 1_322 })).rejects.toMatchObject({ code: "CAPACITY_EXCEEDED", token: TOKEN }); // 189 blocks with 7
    await store.forget(TOKEN);
  });

  it("takes space from the token with the least money behind it", async () => {
    const store = createTransferStore(database.app.db);
    const [BUSY, QUIET]: Address[] = [`0x${"0c".repeat(20)}`, `0x${"0d".repeat(20)}`];
    if (BUSY === undefined || QUIET === undefined) throw new Error("no tokens");
    /** Three accounts that send a coin around, so that there are many more transfers than accounts. */
    const around = (count: number) => mints(count, (i) => `0x${String((i % 3) + 1).padStart(40, "0")}`);
    for (const [token, count] of [[BUSY, 800], [QUIET, 1_000]] as const) {
      await store.start(token, 0n);
      await append(store, token, around(count), 201n);
    }
    const share = (inTotal: number, money: [Address, bigint][]) =>
      shareRoom(store, { inTotal }, () => Promise.resolve(new Map(money.map(([token, amount]) => [token, [{ since: 0n, money: amount }]]))));
    const counts = async () => [await store.count(BUSY), await store.count(QUIET)];
    await share(1_800, []);
    expect(await counts()).toEqual([800, 1_000]);
    // Somebody is paid for the larger one, so the other gives up half of its own, twice. Blocks stay whole.
    await share(1_250, [[QUIET, 50n]]);
    expect(await counts()).toEqual([191, 1_000]);
    // Without money the one with more rows is first.
    await share(1_000, []);
    expect(await counts()).toEqual([191, 496]);
    // At last there is nothing left to sum up.
    await expect(share(500, [[QUIET, 10n ** 9n]])).rejects.toMatchObject({ code: "CAPACITY_EXCEEDED", token: BUSY });
    expect(await counts()).toEqual([2, 496]);
    await Promise.all([store.forget(BUSY), store.forget(QUIET)]);
  });

  it("knows how many transfers a period has, and where the first one was", async () => {
    const store = createTransferStore(database.app.db);
    const firstOf = async () => (await database.app.db.select().from(schema.chainCursors).where(eq(schema.chainCursors.stream, `token:${TOKEN}`)))[0]?.firstTransfer;
    await store.start(TOKEN, 0n);
    await append(store, TOKEN, [], 1n);
    expect(await firstOf()).toBeNull();
    await append(store, TOKEN, mints(70), 11n);
    await append(store, TOKEN, mints(77).slice(70), 12n);
    expect(await firstOf()).toBe(1n);
    const count = (from: bigint, to: bigint) => store.read((view) => view.count(TOKEN, from, to));
    expect(await Promise.all([count(0n, 12n), count(1n, 2n), count(3n, 5n), count(11n, 11n)])).toEqual([77, 7, 14, 0]);
    await store.forget(TOKEN);
  });
});

describe("reading the transfers of many tokens", () => {
  const [TRANSFER] = transferTopics() as [Hex];
  const { signal } = new AbortController();
  const some = (count: number, first = 0xabc000) => Array.from({ length: count }, (_, i): Address => `0x${(first + i).toString(16).padStart(40, "0")}`);
  const numberToHex = (value: bigint | number): Hex => `0x${value.toString(16)}`;
  const options = {
    creationBlock: () => Promise.resolve(0n), neededFrom: () => Promise.resolve(0n), payers: () => Promise.resolve(new Map<Address, Payer[]>()), signal,
    limits: { worthIt: 100_000, perToken: 10_000_000, keptPerToken: 5_000_000, inTotal: 10_000_000, accounts: 1_000_000 },
  };

  /** A chain on which every token moves one unit in each tenth block. `before` sees which tokens a query is about. */
  function rpc(before: (tokens: readonly Address[]) => unknown = () => null) {
    const asked: number[] = [];
    const request = async ({ method, params }: { method: string; params: [{ address: Address | Address[]; fromBlock: Hex; toBlock: Hex }] }) => {
      if (method !== "eth_getLogs") throw new Error("the connection broke");
      const tokens = [params[0].address].flat();
      asked.push(tokens.length);
      await before(tokens);
      const [first, last] = [(Number(params[0].fromBlock) + 9) / 10, Number(params[0].toBlock) / 10].map(Math.floor) as [number, number];
      const blocks = Array.from({ length: Math.max(last - first + 1, 0) }, (_, i) => (first + i) * 10);
      return blocks.flatMap((block) => tokens.map((address, i) => ({
        address, blockNumber: numberToHex(block), blockHash: "0x01", logIndex: numberToHex(i), transactionHash: "0x02", removed: false,
        topics: [TRANSFER, addressToTopic(ZERO), addressToTopic(ALICE)], data: `0x${"1".padStart(64, "0")}`,
      })));
    };
    return { client: { request } as unknown as PublicClient, asked };
  }

  it("goes on with each one where that stopped, and leaves out one that is forgotten meanwhile", async () => {
    const store = createTransferStore(database.app.db);
    const tokens = some(4);
    const [behind, ahead, gone, unknown] = tokens as [Address, Address, Address, Address];
    await store.start(behind, 0n);
    await store.start(ahead, 35n);
    await store.start(gone, 0n);
    const { client } = rpc(() => store.forget(gone));
    await syncTransfers(client, store, tokens, { ...options, toBlock: 99n });
    expect(await store.nextBlocks(tokens)).toEqual(new Map([[behind, 100n], [ahead, 100n]]));
    expect(await Promise.all(tokens.map((token) => store.count(token)))).toEqual([10, 6, 0, 0]);
    // A new one has to come alone, because nobody knows yet where it begins.
    await syncTransfers(client, store, [unknown], { ...options, creationBlock: () => Promise.resolve(null), toBlock: 99n });
    expect(await store.nextBlock(unknown)).toBeNull();
    await syncTransfers(client, store, [unknown], { ...options, creationBlock: () => Promise.resolve(50n), toBlock: 99n });
    expect([await store.nextBlock(unknown), await store.count(unknown)]).toEqual([100n, 5]);
    for (const token of tokens) await store.forget(token);
  });

  it("goes on with the others when one of them fails, and reads that one on its own until it works", async () => {
    const store = createTransferStore(database.app.db);
    const tokens = some(25);
    const [broken] = tokens.slice(22) as [Address];
    for (const token of tokens) await store.start(token, 0n);
    let isBroken = true;
    const { client, asked } = rpc((about) => {
      if (isBroken && about.includes(broken)) throw new Error("the connection broke");
    });
    const rounds: TokenRounds = { round: 0, apart: new Set() };
    let toBlock = -1n;
    /** Twenty of them have money. Returns how many tokens each query was about, and which ones have failed. */
    const work = async () => {
      asked.length = 0;
      toBlock += 100n;
      const next = await store.nextBlocks(tokens);
      const candidates = tokens.map((token, i): Candidate => ({ token, next: next.get(token) ?? null, money: i < 20 ? BigInt(100 - i) : 0n }));
      const failed: Address[] = [];
      let fine = 0;
      await syncInTurns(client, store, candidates, rounds, {
        ...options, toBlock,
        report: (token, error) => {
          if (error === null) fine += 1;
          else failed.push(token);
        },
      });
      return { queries: [...asked], failed, fine };
    };
    const alone = Array.from({ length: 20 }, () => 1);
    expect(await work()).toEqual({ queries: [...alone, 5], failed: [], fine: 20 });
    expect(await work()).toEqual({ queries: [...alone, 1, 1, 1, 1, 1], failed: [broken], fine: 24 });
    expect(await work()).toEqual({ queries: [...alone, 4, 1], failed: [broken], fine: 24 });
    isBroken = false;
    expect(await work()).toEqual({ queries: [...alone, 4, 1], failed: [], fine: 25 });
    expect(await work()).toEqual({ queries: [...alone, 5], failed: [], fine: 25 });
    // Nobody misses anything.
    expect(new Set(await Promise.all(tokens.map((token) => store.count(token))))).toEqual(new Set([50]));
    for (const token of tokens) await store.forget(token);
  });

  it("gives up the token that takes too much space, whichever is being read", async () => {
    const store = createTransferStore(database.app.db);
    const [large, small] = some(2) as [Address, Address];
    await store.start(large, 0n);
    await append(store, large, some(50, 1).map((to, logIndex) => ({ block: 1n, logIndex, from: ZERO, to, amount: 1n })), 2n);
    await store.sumUp(large, 2n);
    const reported: unknown[] = [];
    await syncInTurns(rpc().client, store, [{ token: small, next: null, money: 1n }], { round: 0, apart: new Set() }, {
      ...options, toBlock: 99n, checkEvery: 1, limits: { ...options.limits, inTotal: 40 },
      report: (token, error) => void reported.push([token, (error as { code?: string } | null)?.code]),
    });
    expect(reported).toEqual([[large, "CAPACITY_EXCEEDED"]]);
    await Promise.all([store.forget(large), store.forget(small)]);
  });

  it("lets the next one begin when one takes too long", async () => {
    const store = createTransferStore(database.app.db);
    const tokens = some(2);
    const reported: unknown[] = [];
    const toBlock = 50_000_000n;
    await syncInTurns(rpc(() => sleep(20)).client, store, tokens.map((token) => ({ token, next: null, money: 0n })), { round: 0, apart: new Set() }, {
      ...options, toBlock, turnMs: 300, report: (token) => void reported.push(token),
    });
    for (const token of tokens) {
      const next = (await store.nextBlock(token)) ?? 0n;
      expect(next).toBeGreaterThan(0n);
      expect(next).toBeLessThan(toBlock);
      await store.forget(token);
    }
    expect(reported).toEqual([]); // it didn't fail, it just isn't done
  });

  it("reads a token again that has lost what its largest payer needs, one at a time", async () => {
    const store = createTransferStore(database.app.db);
    const [lost, next, fine, poor] = some(4) as [Address, Address, Address, Address];
    const start = async (token: Address) => {
      await store.start(token, 0n);
      await append(store, token, [], 100n);
      await store.sumUp(token, 50n);
    };
    for (const token of [lost, next, fine, poor]) await start(token);
    // One block per second.
    const finder = { settle: () => undefined, firstAtOrAfter: (time: bigint) => Promise.resolve(time) } as unknown as BlockFinder;
    const payers: Payers = new Map([
      [next, [{ since: 20n, money: 3n }]],
      [lost, [{ since: 60n, money: 4n }, { since: 20n, money: 5n }]],
      // Somebody with less money than another payer can't have it read again, and neither can one without any.
      [fine, [{ since: 60n, money: 9n }, { since: 20n, money: 8n }]],
      [poor, [{ since: 20n, money: 0n }]],
    ]);
    const times = new Map<Address, number>();
    const look = (keptPerToken = 1) => readLostAgain(store, finder, payers, { number: 99n, timestamp: 99n }, times, { keptPerToken });
    expect(await look(0)).toBeNull(); // each has so many of its own that it would lose them again
    const HOUR = 3_600_000;
    const forget = vi.spyOn(store, "forget").mockRejectedValueOnce(new Error("the connection broke"));
    await expect(look()).rejects.toThrow("the connection broke");
    forget.mockRestore();
    expect(await look()).toBe(lost); // at once, because it still has to be read again
    expect(await store.nextBlock(lost)).toBeNull();
    expect(await look()).toBeNull(); // the others wait for a while
    times.set(lost, Date.now() - 7 * HOUR);
    expect(await look()).toBe(next);
    // Whoever loses it again within a week has to wait.
    await start(lost);
    times.set(next, Date.now() - 7 * HOUR);
    expect(await look()).toBeNull();
    times.set(lost, Date.now() - 170 * HOUR);
    expect(await look()).toBe(lost);
    for (const token of [lost, next, fine, poor]) await store.forget(token);
  });
});

describe("settings", () => {
  it("come back as they were written, and the last one counts", async () => {
    const { db } = database.app;
    expect(await readSetting(db, "site_open")).toBeNull();
    await writeSetting(db, "site_open", { open: false });
    await writeSetting(db, "site_open", { open: true });
    expect(await readSetting(db, "site_open")).toEqual({ open: true });
  });
});

describe("a connection", () => {
  it("that breaks inside of a transaction fails the transaction and nothing else", async () => {
    const work = database.app.db.transaction(async (tx) => {
      const { rows } = await tx.execute<{ pid: number }>(sql`select pg_backend_pid() as pid`);
      await database.app.db.execute(sql`select pg_terminate_backend(${rows[0]?.pid})`);
      await sleep(100);
      await tx.execute(sql`select 1`);
    });
    await expect(work).rejects.toThrow();
    const { rows } = await database.app.db.execute(sql`select 1 as one`);
    expect(rows).toEqual([{ one: 1 }]);
  });
});

describe("singleton lock", () => {
  it("lets one process work at a time", async () => {
    const running: string[] = [];
    let release = () => {};
    const first = database.app.withSingleton("worker", async () => {
      running.push("first");
      await new Promise<void>((resolve) => void (release = resolve));
      running.push("first done");
    });
    await expect.poll(() => running).toEqual(["first"]);
    let waited = false;
    const second = database.app.withSingleton("worker", () => {
      running.push("second");
      return Promise.resolve();
    }, { onWaiting: () => void (waited = true) });
    await expect.poll(() => waited).toBe(true);
    expect(running).toEqual(["first"]);
    release();
    await Promise.all([first, second]);
    expect(running).toEqual(["first", "first done", "second"]);
  });

  it("stops the work when the connection that holds the lock is lost", async () => {
    const work = database.app.withSingleton("fragile", (signal) =>
      new Promise((_, reject) => {
        signal.addEventListener("abort", () => {
          reject(signal.reason as Error);
        });
      }));
    const outcome = expect(work).rejects.toThrow();
    await expect.poll(async () => {
      const { rows } = await database.app.db.execute<{ pid: number }>(sql`
        select pg_terminate_backend(pid) from pg_locks where locktype = 'advisory' and pid <> pg_backend_pid()
          and database = (select oid from pg_database where datname = current_database())`);
      return rows.length;
    }).toBeGreaterThan(0);
    await outcome;
  });

  it("stops the work when the connection that holds the lock goes silent", async () => {
    let [answers, isSilent] = [0, false];
    const proxy = createServer((near) => {
      const far = connect({ port: inject("postgresPort"), host: "127.0.0.1" });
      near.on("data", (part) => {
        if (!isSilent) far.write(part);
      });
      far.on("data", (part) => {
        answers += 1;
        if (!isSilent) near.write(part);
      });
      near.on("error", () => undefined).on("close", () => far.destroy());
      far.on("error", () => undefined).on("close", () => near.destroy());
    });
    await new Promise<void>((resolve) => proxy.listen(0, "127.0.0.1", resolve));
    const url = new URL(database.urls.app);
    url.port = String((proxy.address() as AddressInfo).port);
    const throughProxy = openDatabase({ url: url.href });
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "setTimeout", "clearTimeout"] });
    try {
      const held = Promise.withResolvers<AbortSignal>();
      const work = throughProxy.withSingleton("silent", (signal) =>
        new Promise((_, reject) => {
          signal.addEventListener("abort", () => {
            reject(signal.reason as Error);
          });
          held.resolve(signal);
        }));
      const outcome = expect(work).rejects.toThrow("went silent");
      const signal = await held.promise;
      const before = answers;
      await vi.advanceTimersByTimeAsync(10_000);
      while (answers === before) await new Promise((resolve) => setImmediate(resolve));
      for (let i = 0; i < 10; i++) await new Promise((resolve) => setImmediate(resolve)); // until the client has read the answer

      isSilent = true;
      await vi.advanceTimersByTimeAsync(10_000);
      expect(signal.aborted).toBe(false);
      await vi.advanceTimersByTimeAsync(10_000);
      expect(signal.aborted).toBe(true);
      await outcome;
    } finally {
      vi.useRealTimers();
      await throughProxy.close();
      proxy.close();
    }
  });

  it("stops waiting when the process shuts down", async () => {
    const shutdown = new AbortController();
    let release: (() => void) | null = null;
    const holder = database.app.withSingleton("busy", () => new Promise<void>((resolve) => void (release = resolve)));
    await expect.poll(() => release).not.toBeNull();
    const waiting = database.app.withSingleton("busy", () => Promise.resolve(), {
      signal: shutdown.signal,
      onWaiting: () => {
        shutdown.abort(new Error("shutting down"));
      },
    });
    await expect(waiting).rejects.toThrow();
    (release as (() => void) | null)?.();
    await holder;
  });
});
