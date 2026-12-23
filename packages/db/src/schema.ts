// The tables from migrations/, typed. A test compares both. Column names are the
// snake_case form of the names here.
import type { Address, Hex, Policy } from "@azara/protocol";
import {
  bigint, boolean, customType, integer, jsonb, numeric, pgSchema, pgTable, primaryKey, text, timestamp,
} from "drizzle-orm/pg-core";

/** The migration these definitions belong to. Services wait until the database has reached it. */
export const SCHEMA_VERSION = 4;

const address = () => text().$type<Address>();
const hash = () => text().$type<Hex>();
const int64 = () => bigint({ mode: "bigint" });
const uint64 = () => numeric({ precision: 20, scale: 0, mode: "bigint" });
const uint256 = () => numeric({ precision: 78, scale: 0, mode: "bigint" });
const anyInteger = () => numeric({ mode: "bigint" });
const time = () => timestamp({ withTimezone: true });
const bytes = customType<{ data: Uint8Array; driverData: Buffer }>({
  dataType: () => "bytea",
  toDriver: (value) => Buffer.from(value.buffer, value.byteOffset, value.byteLength),
});

export type PendingRoles = { publisher: Address; attester: Address; effectiveAt: string };
export type PendingPolicy = { policyHash: Hex; effectiveAt: string };
export type FactoryParams = {
  roleDelay: string;
  staleAfter: string;
  minReviewPeriod: string;
  maxReviewPeriod: string;
  minClaimWindow: string;
  maxClaimWindow: string;
};
/** What a service says about itself every 30 seconds. */
export type HeartbeatDetail = {
  state: "awaiting_contracts" | "awaiting_engine" | "working";
  /** When it began to work. Tells a service that was started anew from one that kept running. */
  startedAt?: string;
  /** The last alarms, newest first. */
  alerts?: { code: string; message: string; at: string; about?: string }[];
  [key: string]: unknown;
};
/** What /launch shows of a step, and whatever else the step has to remember. */
export type LaunchStepDetail = {
  message?: string;
  transactions?: Hex[];
  /** Unix seconds. Set while a step waits for a certain time to pass. */
  endsAt?: number;
  [key: string]: unknown;
};
/** The role in which somebody cancelled an epoch. Strangers can do that once it is stale. */
export type CancelledAs = "issuer" | "publisher" | "attester" | "anyone";
export type ReviewCheck = { id: string; passed: boolean; detail: string };

// -------------------------------------------------------------------- chain

export const chainHead = pgTable("chain_head", {
  id: boolean().primaryKey().default(true),
  latestBlock: int64().notNull(),
  latestTime: int64().notNull(),
  safeBlock: int64().notNull(),
  safeTime: int64().notNull(),
  updatedAt: time().notNull().defaultNow(),
});

export const chainCursors = pgTable("chain_cursors", {
  stream: text().primaryKey(),
  startBlock: int64().notNull(),
  nextBlock: int64().notNull(),
  /** Transfers before this block were replaced by the balances that they add up to. */
  summedUpTo: int64(),
  /** The block of the first transfer of a token. */
  firstTransfer: int64(),
  updatedAt: time().notNull().defaultNow(),
});

export const chainEvents = pgTable("chain_events", {
  blockNumber: int64().notNull(),
  logIndex: integer().notNull(),
  blockHash: hash().notNull(),
  blockTime: int64().notNull(),
  txHash: hash().notNull(),
  distributor: address().notNull(),
  address: address().notNull(),
  topics: hash().array().notNull(),
  data: hash().notNull(),
}, (table) => [primaryKey({ columns: [table.blockNumber, table.logIndex, table.blockHash] })]);

export const factories = pgTable("factories", {
  address: address().primaryKey(),
  chainId: int64().notNull(),
  deployBlock: int64().notNull(),
  publisher: address().notNull(),
  attester: address().notNull(),
  params: jsonb().$type<FactoryParams>().notNull(),
  retired: boolean().notNull().default(false),
});

export const distributors = pgTable("distributors", {
  address: address().primaryKey(),
  factory: address().notNull(),
  owner: address().notNull(),
  pendingOwner: address(),
  asset: address().notNull(),
  publisher: address().notNull(),
  attester: address().notNull(),
  policyHash: hash().notNull(),
  reviewPeriod: int64().notNull(),
  claimWindow: int64().notNull(),
  roleDelay: int64().notNull(),
  staleAfter: int64().notNull(),
  startAt: int64().notNull(),
  nextPeriodStart: int64().notNull(),
  epochCount: integer().notNull().default(0),
  pendingRoles: jsonb().$type<PendingRoles>(),
  pendingPolicy: jsonb().$type<PendingPolicy>(),
  createdBlock: int64().notNull(),
  createdTx: hash().notNull(),
  createdTime: int64().notNull(),
});

export const splitters = pgTable("splitters", {
  address: address().primaryKey(),
  distributor: address().notNull(),
  beneficiary: address().notNull(),
  shareBps: integer().notNull(),
  totalReceived: uint256().notNull().default(0n),
  totalShared: uint256().notNull().default(0n),
  createdTx: hash().notNull(),
});

export const epochs = pgTable("epochs", {
  distributor: address().notNull(),
  id: integer().notNull(),
  /** The operator that proposed it. The distributor may have another one by now. */
  publisher: address().notNull(),
  status: text({ enum: ["proposed", "review", "cancelled", "closed"] }).notNull(),
  root: hash().notNull(),
  dataHash: hash().notNull(),
  policyHash: hash().notNull(),
  dataUri: text().notNull(),
  pool: uint256().notNull(),
  total: uint256().notNull(),
  claimed: uint256().notNull().default(0n),
  claimedCount: integer().notNull().default(0),
  recipients: int64().notNull(),
  periodStart: int64().notNull(),
  periodEnd: int64().notNull(),
  startBlock: uint64().notNull(),
  endBlock: uint64().notNull(),
  proposedBlock: int64().notNull(),
  proposedAt: int64().notNull(),
  claimableAt: int64(),
  expiresAt: int64(),
  proposeTx: hash().notNull(),
  attestTx: hash(),
  cancelTx: hash(),
  cancelledBy: address(),
  cancelledAs: text().$type<CancelledAs>(),
  cancelledAt: int64(),
  closeTx: hash(),
}, (table) => [primaryKey({ columns: [table.distributor, table.id] })]);

export const claims = pgTable("claims", {
  distributor: address().notNull(),
  epochId: integer().notNull(),
  account: address().notNull(),
  sentTo: address().notNull(),
  amount: uint256().notNull(),
  txHash: hash().notNull(),
  blockTime: int64().notNull(),
}, (table) => [primaryKey({ columns: [table.distributor, table.epochId, table.account] })]);

export const fundings = pgTable("fundings", {
  blockNumber: int64().notNull(),
  logIndex: integer().notNull(),
  distributor: address().notNull(),
  txHash: hash().notNull(),
  fromAddress: address().notNull(),
  amount: uint256().notNull(),
  viaSplitter: boolean().notNull(),
  blockTime: int64().notNull(),
}, (table) => [primaryKey({ columns: [table.distributor, table.blockNumber, table.logIndex] })]);

// ------------------------------------------------------------------- tokens

export const tokens = pgTable("tokens", {
  address: address().primaryKey(),
  symbol: text().notNull(),
  name: text().notNull(),
  decimals: integer().notNull(),
  status: text({ enum: ["ok", "unreliable", "over_capacity"] }).notNull().default("ok"),
  checkedAt: time().notNull().defaultNow(),
});

export const tokenTransfers = pgTable("token_transfers", {
  token: address().notNull(),
  blockNumber: int64().notNull(),
  logIndex: integer().notNull(),
  fromAddress: address().notNull(),
  toAddress: address().notNull(),
  amount: uint256().notNull(),
}, (table) => [primaryKey({ columns: [table.token, table.blockNumber, table.logIndex] })]);

export const balanceCheckpoints = pgTable("balance_checkpoints", {
  token: address().notNull(),
  blockNumber: int64().notNull(),
  account: address().notNull(),
  balance: anyInteger().notNull(),
}, (table) => [primaryKey({ columns: [table.token, table.blockNumber, table.account] })]);

// ------------------------------------------------------------- distribution

export const policies = pgTable("policies", {
  hash: hash().primaryKey(),
  body: jsonb().$type<Policy>().notNull(),
  canonical: text().notNull(),
  createdAt: time().notNull().defaultNow(),
});

export const ledgers = pgTable("ledgers", {
  dataHash: hash().primaryKey(),
  bodyGzip: bytes().notNull(),
  rawBytes: integer().notNull(),
  resultGzip: bytes().notNull(),
  tree: bytes().notNull(),
  createdAt: time().notNull().defaultNow(),
});

export const payouts = pgTable("payouts", {
  distributor: address().notNull(),
  epochId: integer().notNull(),
  account: address().notNull(),
  dataHash: hash().notNull(),
  weight: uint256().notNull(),
  amount: uint256().notNull(),
  treeIndex: integer().notNull(),
}, (table) => [primaryKey({ columns: [table.distributor, table.epochId, table.account] })]);

export const epochJobs = pgTable("epoch_jobs", {
  distributor: address().notNull(),
  periodStart: int64().notNull(),
  /** The end that was last computed or rolled over. */
  periodEnd: int64(),
  state: text({ enum: ["building", "built", "proposed", "held", "rolled_over", "done"] }).notNull(),
  attempt: integer().notNull().default(0),
  epochId: integer(),
  dataHash: hash(),
  lastErrorCode: text(),
  lastError: text(),
  nextRunAt: time().notNull().defaultNow(),
  updatedAt: time().notNull().defaultNow(),
}, (table) => [primaryKey({ columns: [table.distributor, table.periodStart] })]);

export const outboxTxs = pgTable("outbox_txs", {
  id: int64().primaryKey().generatedAlwaysAsIdentity(),
  sender: address().notNull(),
  purpose: text().notNull().unique(),
  /** Null creates a contract. */
  toAddress: address(),
  data: hash().notNull(),
  value: uint256().notNull().default(0n),
  status: text({ enum: ["queued", "sent", "confirmed", "failed"] }).notNull().default("queued"),
  nonce: integer(),
  txHash: hash(),
  raw: hash(),
  gasUsed: uint256(),
  feePaid: uint256(),
  error: text(),
  sentAt: time(),
  createdAt: time().notNull().defaultNow(),
  updatedAt: time().notNull().defaultNow(),
});

export const profiles = pgTable("profiles", {
  distributor: address().primaryKey(),
  name: text().notNull(),
  description: text().notNull().default(""),
  website: text(),
  signer: address().notNull(),
  nonce: int64().notNull(),
  updatedAt: time().notNull().defaultNow(),
});

// --------------------------------------------------------------- operations

export const contractArtifacts = pgTable("contract_artifacts", {
  name: text().notNull(),
  commit: text().notNull(),
  standardJson: jsonb().notNull(),
  abi: jsonb().notNull(),
  bytecode: hash().notNull(),
}, (table) => [primaryKey({ columns: [table.name, table.commit] })]);

export const sourceChecks = pgTable("source_checks", {
  address: address().primaryKey(),
  name: text().notNull(),
  constructorArgs: hash().notNull(),
  state: text({ enum: ["waiting", "verified", "given_up"] }).notNull().default("waiting"),
  attempt: integer().notNull().default(0),
  lastError: text(),
  nextRunAt: time().notNull().defaultNow(),
});

/** A value is always an object. Drizzle parses a plain JSON string twice and would change it. */
export const settings = pgTable("settings", {
  key: text().primaryKey(),
  value: jsonb().$type<Record<string, unknown>>().notNull(),
  updatedAt: time().notNull().defaultNow(),
});

export const launchSteps = pgTable("launch_steps", {
  id: text().primaryKey(),
  state: text({ enum: ["pending", "running", "done", "waiting", "needs_agent"] }).notNull(),
  attempt: integer().notNull().default(0),
  detail: jsonb().$type<LaunchStepDetail>().notNull().default({}),
  startedAt: time(),
  finishedAt: time(),
});

export const opsRuns = pgTable("ops_runs", {
  id: int64().primaryKey().generatedAlwaysAsIdentity(),
  command: text().notNull(),
  commit: text().notNull(),
  passed: boolean(),
  summary: jsonb().$type<Record<string, unknown>>().notNull().default({}),
  startedAt: time().notNull().defaultNow(),
  finishedAt: time(),
});

export const heartbeats = pgTable("heartbeats", {
  service: text().primaryKey(),
  version: text().notNull(),
  detail: jsonb().$type<HeartbeatDetail>().notNull(),
  at: time().notNull().defaultNow(),
});

// ----------------------------------------------------------------- attester

/**
 * Tables that only the attester has. It also has its own chain_cursors,
 * token_transfers, balance_checkpoints, outbox_txs and heartbeats. Those need no
 * definition here, because its connection finds them under the names above.
 */
export const attesterSchema = pgSchema("attester");

export const knownDistributors = attesterSchema.table("known_distributors", {
  address: address().primaryKey(),
  asset: address().notNull(),
  createdBlock: int64().notNull(),
  /** When this service saw itself as its attester again. 0 while it has never seen another one, null while it does. */
  oursSince: int64().default(0n),
});

export const reviews = attesterSchema.table("reviews", {
  distributor: address().notNull(),
  epochId: integer().notNull(),
  dataHash: hash().notNull(),
  /** The hash of everything that the contract stored about the proposal when it was checked. */
  proposal: text().notNull(),
  attempt: integer().notNull(),
  verdict: text({ enum: ["attested", "rechecking", "cancelled"] }).notNull(),
  checks: jsonb().$type<ReviewCheck[]>().notNull(),
  engineSha256: text().notNull(),
  checkedAt: time().notNull().defaultNow(),
}, (table) => [primaryKey({ columns: [table.distributor, table.epochId] })]);

/** For the API, which shows when the attester was last alive. */
export const attesterHeartbeats = attesterSchema.table("heartbeats", {
  service: text().primaryKey(),
  version: text().notNull(),
  detail: jsonb().$type<HeartbeatDetail>().notNull(),
  at: time().notNull().defaultNow(),
});
