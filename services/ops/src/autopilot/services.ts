// What the other services say about themselves in their heartbeats, and through the API.
import type { Db, HeartbeatDetail } from "@azara/db";
import { attesterHeartbeats, heartbeats } from "@azara/db/schema";
import { configResponse } from "@azara/protocol/api";
import type { ConfigResponse } from "@azara/protocol/api";
import { sql } from "drizzle-orm";
import type { Ops } from "./context.ts";
import { NeedsAgent } from "./steps.ts";
import { until } from "./until.ts";
import type { Waiting } from "./until.ts";

/** They report every 30 seconds. */
const QUIET_SECONDS = 120;

export type Beat = { version: string; detail: HeartbeatDetail; quietFor: number };

/** The newest heartbeat of every service, by name. Their age is counted by the clock of the database. */
export async function readBeats(db: Db): Promise<Map<string, Beat>> {
  const read = (table: typeof heartbeats | typeof attesterHeartbeats) =>
    db.select({
      service: table.service, version: table.version, detail: table.detail,
      quietFor: sql<number>`extract(epoch from now() - ${table.at})::float8`,
    }).from(table);
  const rows = await Promise.all([read(heartbeats), read(attesterHeartbeats)]);
  return new Map(rows.flat().map(({ service, ...beat }) => [service, beat]));
}

/** Why nobody can rely on this service right now. Null when it is alive and runs this version. */
export function whyNotAlive(beats: Map<string, Beat>, name: string, commit: string): string | null {
  const beat = beats.get(name);
  if (beat === undefined) return `the ${name} has not started yet`;
  if (beat.quietFor > QUIET_SECONDS) return `the ${name} has been silent for ${Math.round(beat.quietFor / 60)} minutes`;
  return beat.version === commit ? null : `the ${name} runs another version`;
}

/**
 * Raises an alarm for a service that has been silent for a quarter of an hour. They watch what the
 * others do, but nobody notices that there is no publisher any more. The first look comes after
 * the same time, because all of them may have been stopped until just now.
 */
export function createPulseWatch({ db, alert }: Pick<Ops, "db" | "alert">, silentMs = 15 * 60_000): () => Promise<void> {
  const startedAt = Date.now();
  return async () => {
    if (Date.now() - startedAt < silentMs) return;
    const beats = await readBeats(db);
    for (const name of ["api", "indexer", "publisher", "attester"]) {
      const quietMs = (beats.get(name)?.quietFor ?? Infinity) * 1_000;
      if (quietMs >= silentMs) alert("TASK_FAILING", `the ${name} has given no sign of life for a quarter of an hour`, { service: name });
    }
  };
}

export async function readSiteConfig({ env }: Pick<Ops, "env">, signal: AbortSignal): Promise<ConfigResponse> {
  const limit = AbortSignal.any([signal, AbortSignal.timeout(10_000)]);
  const response = await fetch(`${env.PUBLIC_API_URL}/v1/config`, { signal: limit });
  if (!response.ok) throw new Error(`the API answered with ${response.status}`);
  return configResponse.parse(await response.json());
}

/**
 * The factory names both operators for good, so they have to prove first that they hold the
 * keys of the addresses that it gets.
 */
export async function requireOperators({ db, commit, operators }: Ops, waiting: Waiting): Promise<void> {
  await until(async () => {
    const beats = await readBeats(db);
    for (const name of ["publisher", "attester"] as const) {
      const problem = whyNotAlive(beats, name, commit);
      if (problem !== null) return `Waiting, because ${problem}.`;
      const wallet = beats.get(name)?.detail.wallet;
      // The first heartbeat of a process comes before it has read its key.
      if (typeof wallet !== "string") return `Waiting, because the ${name} has not said yet which wallet it uses.`;
      if (wallet !== operators[name]) throw new NeedsAgent(`The ${name} signs with ${wallet}, but the factory would get ${operators[name]}.`);
    }
    return beats;
  }, waiting);
}

/** Waits until every service has noticed the contracts and works. */
export async function awaitServices(ops: Ops, waiting: Waiting): Promise<void> {
  const { db, commit } = ops;
  await until(async () => {
    const beats = await readBeats(db);
    for (const name of ["indexer", "publisher", "attester"]) {
      const problem = whyNotAlive(beats, name, commit);
      if (problem !== null) return `Waiting, because ${problem}.`;
      if (beats.get(name)?.detail.state !== "working") return `Waiting, because the ${name} has not noticed the contracts yet.`;
    }
    const site = await readSiteConfig(ops, waiting.signal);
    if (site.commit !== commit) return "Waiting, because the API runs another version.";
    return site.contractsReady ? site : "Waiting, because the API doesn't know the contracts yet.";
  }, waiting);
}
