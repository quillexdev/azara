// What happens when the database is lost, or falls back to how it was a while ago. Everything that
// says who may claim what has to come back from the chain, exactly as it was.
import { chainHead } from "@azara/db/schema";
import { accountPayoutsResponse } from "@azara/protocol/api";
import { pause } from "@azara/shared";
import { sql } from "drizzle-orm";
import backup from "../../commands/backup.ts";
import restore from "../../commands/restore.ts";
import { asAdmin, lockServices, rebuildDatabase } from "../../database.ts";
import type { DatabaseAdmin } from "../../database.ts";
import { lastRun } from "../../jobs/runs.ts";
import { must, mustEqual, present } from "../check.ts";
import { payIn, POOL, prepareClaim, startPaying, untilOpen } from "../distributors.ts";
import type { Notes } from "../runner.ts";
import { newestBlock, patiently } from "../wallets.ts";
import { callsOf } from "./shared.ts";
import type { FaultScenario, FaultWorld } from "./shared.ts";

/** Without its database a service ends within 25 seconds. After this long, none can write what it remembers. */
const OLD_ONES_GONE_MS = 30_000;
const BACK_WITHIN_MS = 10 * 60_000;
const LOOK_EVERY_MS = 2_000;

const OURS = "select publisher from factories";
/** Everything that comes from the chain, or can be computed from it. A ledger of others can't. */
const FACTS = {
  factories: "select * from factories",
  distributors: "select * from distributors",
  splitters: "select * from splitters",
  epochs: "select * from epochs",
  claims: "select * from claims",
  fundings: "select * from fundings",
  chain_events: "select * from chain_events",
  ledgers: `select data_hash, raw_bytes, md5(body_gzip) as body, md5(result_gzip) as result, md5(tree) as tree from ledgers
    where data_hash in (select data_hash from epochs where status <> 'cancelled' and publisher in (${OURS}))`,
  payouts: `select p.* from payouts p join epochs e on e.distributor = p.distributor and e.id = p.epoch_id and e.data_hash = p.data_hash
    where e.status <> 'cancelled' and e.publisher in (${OURS})`,
} as const;
type Facts = Record<keyof typeof FACTS, string[]>;

/** These hold what people have handed in and what `ops` has noted. Only a copy brings them back. */
const NOT_ON_CHAIN = ["policies", "profiles", "settings", "launch_steps", "ops_runs", "contract_artifacts"] as const;

/** Stops the chain, so that what the database has to say about it stays the same meanwhile. */
async function withFrozenChain<T>({ chain, link, signal }: FaultWorld, use: (block: bigint) => Promise<T>): Promise<T> {
  await chain.client.setIntervalMining({ interval: 0 });
  try {
    return await use((await patiently(signal, () => newestBlock(link))).number);
  } finally {
    await chain.client.setIntervalMining({ interval: 1 });
  }
}

/** Reads all facts once the indexer has seen this block. Null while it has not. */
async function readFacts({ database: { db } }: FaultWorld, block: bigint): Promise<Facts | null> {
  return await db.transaction(async (tx) => {
    const [head] = await tx.select().from(chainHead);
    if (head === undefined || head.latestBlock < block) return null;
    const facts: Partial<Facts> = {};
    for (const [name, query] of Object.entries(FACTS)) {
      const { rows } = await tx.execute<{ row: string }>(sql.raw(`select row_to_json(t)::text as row from (${query}) t order by 1`));
      facts[name as keyof Facts] = rows.map(({ row }) => row);
    }
    return facts as Facts;
  }, { isolationLevel: "repeatable read" });
}

/** Says where the two differ. Null when they don't. */
export function compareFacts(found: Facts, wanted: Facts): string | null {
  for (const name of Object.keys(wanted) as (keyof Facts)[]) {
    const [now, before] = [new Set(found[name]), new Set(wanted[name])];
    const [missing, added] = [[...before].filter((row) => !now.has(row)), [...now].filter((row) => !before.has(row))];
    if (missing.length + added.length === 0) continue;
    return `of ${before.size} rows in ${name}, ${missing.length} are missing, and ${added.length} are new. For example ${[missing[0], added[0]].join(" and ")}`;
  }
  return null;
}

/** Waits until the database says about the chain what it said before. Returns how many seconds that took. */
async function untilSame(world: FaultWorld, block: bigint, wanted: Facts | null): Promise<{ facts: Facts; seconds: number }> {
  const startedAt = Date.now();
  let problem = "the indexer has not read the chain yet";
  for (;;) {
    // While the services come back, the database can be away for a moment.
    const facts = await readFacts(world, block).catch((error: unknown) => {
      problem = String(error);
      return null;
    });
    if (facts !== null) {
      const difference = wanted === null ? null : compareFacts(facts, wanted);
      if (difference === null) return { facts, seconds: Math.round((Date.now() - startedAt) / 1_000) };
      problem = difference;
    }
    if (Date.now() - startedAt > BACK_WITHIN_MS) throw new Error(`the database is not as it was. ${problem.slice(0, 2_000)}`);
    await pause(LOOK_EVERY_MS, world.signal);
    world.signal.throwIfAborted();
  }
}

const countRows = (facts: Facts) => Object.fromEntries(Object.entries(facts).map(([name, rows]) => [name, rows.length]));

/** F7. The rules and the profiles are handed in again, because nobody can read them from the chain. */
async function rebuildFromNothing(world: FaultWorld, notes: Notes): Promise<void> {
  const { api, env, recipients, signal, stranger } = world;
  // The scenarios before this one have left open epochs, but nobody has claimed anything yet.
  const { address: account } = present(recipients[1], "there is no recipient");
  const { items: [payout] } = await api.get(`/v1/accounts/${account}/payouts?status=claimable`, accountPayoutsResponse);
  const { distributor, epochId } = present(payout, "there is no open epoch, so this would show nothing");
  const { call } = await prepareClaim(world, distributor, BigInt(epochId), account);
  notes.transaction((await stranger.send(call)).transactionHash);

  await withFrozenChain(world, async (block) => {
    const { facts } = await untilSame(world, block, null);
    const copies = await readRows(env);
    const startedAt = Date.now();
    await lockServices(env, true);
    try {
      await rebuildDatabase(env);
      await writeRows(env, copies);
      await pause(Math.max(0, startedAt + OLD_ONES_GONE_MS - Date.now()), signal);
    } finally {
      await lockServices(env, false);
    }
    const { seconds } = await untilSame(world, block, facts);
    notes.evidence({ backAfterSeconds: seconds, rows: countRows(facts) });
  });
}

type Copies = Map<string, string>;

/** As text, because the numbers of JavaScript could not hold every number in it. */
function readRows(env: DatabaseAdmin): Promise<Copies> {
  return asAdmin(env, async (client) => {
    const copies: Copies = new Map();
    for (const table of NOT_ON_CHAIN) {
      const { rows } = await client.query<{ all: string }>(`select coalesce(json_agg(t), '[]')::text as all from ${table} t`);
      copies.set(table, rows[0]?.all ?? "[]");
    }
    return copies;
  });
}

function writeRows(env: DatabaseAdmin, copies: Copies): Promise<void> {
  return asAdmin(env, async (client) => {
    for (const [table, rows] of copies) {
      await client.query(`insert into ${table} overriding system value select * from json_populate_recordset(null::${table}, $1)`, [rows]);
    }
    await client.query("select setval(pg_get_serial_sequence('ops_runs', 'id'), max(id)) from ops_runs having max(id) is not null");
  });
}

/** F6. The copy knows the distributor, but nothing of its epoch. */
async function restoreCopy(world: FaultWorld, notes: Notes): Promise<void> {
  const { database: { db }, link, operators, recipients, signal, stranger } = world;
  const { hash } = await world.fiveShares();
  const { number: since } = await newestBlock(link);
  const { address, issuer } = await startPaying(world, notes, hash);
  must(await backup([], signal), "the copy could not be made");
  const copy = String(present(await lastRun(db, "backup"), "nothing is known about the copy").summary.file);

  await untilOpen(world, address);
  const { call } = await prepareClaim(world, address, 1n, present(recipients[0], "there is no recipient").address);
  notes.transaction((await stranger.send(call)).transactionHash);
  // The next period ends while the database is away.
  await payIn(notes, issuer, address, POOL);
  await withFrozenChain(world, async (block) => {
    const { facts } = await untilSame(world, block, null);
    must(await restore([copy], signal), "the copy could not be brought back");
    const { seconds } = await untilSame(world, block, facts);
    notes.evidence({ copy, backAfterSeconds: seconds, rows: countRows(facts) });
  });

  await untilOpen(world, address, 2n);
  for (const [operator, wanted] of [[operators.publisher, "propose"], [operators.attester, "attest"]] as const) {
    const calls = await callsOf(world, operator, address, since);
    mustEqual(`what ${operator} sent`, calls.map(({ name }) => name), [wanted, wanted]);
  }
}

const ALONE = { environments: ["rehearsal"], isAlone: true } as const;

export const LOSSES: readonly FaultScenario[] = [
  { ...ALONE, id: "F7", title: "Build an empty database, and get everything back from the chain", run: rebuildFromNothing },
  { ...ALONE, id: "F6", title: "Bring back an older copy of the database, and catch up from the chain", run: restoreCopy },
];
