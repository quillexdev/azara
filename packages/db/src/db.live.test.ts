import type { Address } from "@azara/protocol";
import { balancesAt } from "@azara/chain/balances";
import { getTableColumns, is, sql } from "drizzle-orm";
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { openDatabase, schemaVersion } from "./client.ts";
import { migrate } from "./migrate.ts";
import * as schema from "./schema.ts";
import { readSetting, writeSetting } from "./settings.ts";
import { createTestDatabase } from "./testing/index.ts";
import type { TestDatabase } from "./testing/index.ts";
import { createTransferStore, reachesBackTo } from "./transfers.ts";

let database: TestDatabase;
beforeAll(async () => void (database = await createTestDatabase(inject("postgresPort"))));
afterAll(() => database.drop());

const TOKEN: Address = "0x00000000000000000000000000000000000000ff";
const ZERO: Address = "0x0000000000000000000000000000000000000000";
const [ALICE, BOB]: [Address, Address] = [`0x${"a1".repeat(20)}`, `0x${"b0".repeat(20)}`];
const snake = (name: string) => name.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`);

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
      bigint: "int8", "numeric(78, 0)": "numeric", integer: "int4", boolean: "bool", "timestamp with time zone": "timestamptz", "text[]": "_text",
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

  it("let the attester read ledgers and policies", async () => {
    await database.attester.db.select().from(schema.ledgers);
    await database.attester.db.select().from(schema.policies);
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

  it("rebuilds balances with and without a checkpoint, and after pruning", async () => {
    const { db } = database.app;
    const store = createTransferStore(db);
    await store.start(TOKEN, 1n);
    const huge = 2n ** 200n;
    await store.append(TOKEN, [
      { block: 1n, logIndex: 0, from: ZERO, to: ALICE, amount: huge },
      { block: 2n, logIndex: 0, from: ALICE, to: BOB, amount: 40n },
      { block: 2n, logIndex: 1, from: BOB, to: ALICE, amount: 10n },
      { block: 9n, logIndex: 0, from: ALICE, to: ZERO, amount: huge - 30n },
    ], 20n);
    const at = (block: bigint) => balancesAt(store, TOKEN, block);
    expect(await at(1n)).toEqual(new Map());
    expect(await at(2n)).toEqual(new Map([[ALICE, huge]]));
    const beforeBurn = new Map([[ALICE, huge - 30n], [BOB, 30n]]);
    expect(await at(9n)).toEqual(beforeBurn);
    expect(await at(10n)).toEqual(new Map([[BOB, 30n]]));
    await expect(at(21n)).rejects.toMatchObject({ code: "BLOCK_NOT_FOUND" });

    for (const block of [3n, 9n, 15n]) await store.saveCheckpoint(TOKEN, { block, balances: await at(block) });
    expect(await at(9n)).toEqual(beforeBurn);
    // Block 9 is still needed, and it is the second newest checkpoint, so only older data goes.
    await store.prune(TOKEN, 12n);
    expect(await store.checkpoint(TOKEN, 8n)).toBeNull();
    expect(await at(9n)).toEqual(beforeBurn);
    expect(await at(20n)).toEqual(new Map([[BOB, 30n]]));
    expect(await reachesBackTo(db, TOKEN, 9n)).toBe(true);
    expect(await reachesBackTo(db, TOKEN, 8n)).toBe(false);
    await store.forget(TOKEN);
  });

  it("stores the same transfers only once", async () => {
    const store = createTransferStore(database.app.db);
    await store.start(TOKEN, 0n);
    const transfer = { block: 1n, logIndex: 0, from: ZERO, to: ALICE, amount: 5n };
    await store.append(TOKEN, [transfer], 2n);
    await store.append(TOKEN, [transfer], 2n);
    expect(await balancesAt(store, TOKEN, 2n)).toEqual(new Map([[ALICE, 5n]]));
    await store.forget(TOKEN);
  });

  it("reads more rows than fit in one batch, in order", async () => {
    const store = createTransferStore(database.app.db);
    await store.start(TOKEN, 0n);
    const transfers = Array.from({ length: 45_000 }, (_, i) => ({
      block: BigInt(1 + Math.floor(i / 7)), logIndex: i % 7, from: ZERO, to: ALICE, amount: BigInt(i + 1),
    }));
    await store.append(TOKEN, transfers, 10_000n);
    const amounts: bigint[] = [];
    for await (const batch of store.transfers(TOKEN, 0n, 10_000n)) amounts.push(...batch.map(({ amount }) => amount));
    expect(amounts).toEqual(transfers.map(({ amount }) => amount));
    await store.forget(TOKEN);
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
