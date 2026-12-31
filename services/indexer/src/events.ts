// Applies stored contract events to the tables that everything else reads. Playing all
// events of a distributor again gives the same rows, which is how a reorganisation is
// repaired.
import { chunk } from "@azara/db";
import type { CancelledAs, Tx } from "@azara/db";
import { chainEvents, claims, distributors, epochs, factories, fundings, sourceChecks, splitters } from "@azara/db/schema";
import { ZERO_ADDRESS } from "@azara/protocol";
import type { Address, Hex } from "@azara/protocol";
import { distributorAbi, factoryAbi, splitterAbi } from "@azara/protocol/abi";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { decodeEventLog, encodeAbiParameters, erc20Abi, toEventSelector } from "viem";
import type { Abi } from "viem";

export type ChainEvent = typeof chainEvents.$inferSelect;
type ClaimRow = typeof claims.$inferInsert;
type FundingRow = typeof fundings.$inferInsert;
/** What the first of the two events of a proposal says, by distributor and epoch, until the second one comes. */
type Proposals = Map<string, { root: Hex; dataHash: Hex; total: bigint; pool: bigint }>;

const eventTopics = (abi: Abi) => new Set(abi.filter((item) => item.type === "event").map((event) => toEventSelector(event)));
const FACTORY_TOPICS = eventTopics(factoryAbi);
const [TRANSFER] = eventTopics(erc20Abi.filter((item) => item.type === "event" && item.name === "Transfer"));

/** Anybody can be a publisher and write a whole book there. */
const LONGEST_URI = 2_000;
/** Anybody can also send a distributor a million payments, or fill events with megabytes, so not all of them are read at once. */
const EVENTS_AT_ONCE = 10_000;
const DATA_AT_ONCE = 20_000_000;

const lower = (address: string) => address.toLowerCase() as Address;
const topicsOf = (event: ChainEvent) => event.topics as [Hex, ...Hex[]];

/** Applies events in chain order. Parts that may cut a transaction in two have to share their `proposals`. */
export async function applyEvents(tx: Tx, events: readonly ChainEvent[], proposals: Proposals = new Map()): Promise<void> {
  const claimed: ClaimRow[] = [];
  const funded: FundingRow[] = [];

  for (const event of events) {
    const [topic] = topicsOf(event);
    if (FACTORY_TOPICS.has(topic)) {
      await applyFactoryEvent(tx, event);
    } else if (topic === TRANSFER) {
      const { args } = decodeEventLog({ abi: erc20Abi, eventName: "Transfer", topics: topicsOf(event), data: event.data });
      funded.push(fundingOf(event, args.from, args.value));
    } else if (event.address !== event.distributor) {
      await applySplitterEvent(tx, event);
    } else {
      await applyDistributorEvent(tx, event, { claimed, funded, proposals });
    }
  }
  await storeClaims(tx, claimed);
  await storeFundings(tx, funded);
}

/** Computes every row of a distributor again from its stored events. */
export async function rebuild(tx: Tx, distributor: Address, { dataAtOnce = DATA_AT_ONCE } = {}): Promise<void> {
  for (const table of [claims, fundings, epochs, splitters]) {
    await tx.delete(table).where(eq(table.distributor, distributor));
  }
  await tx.delete(distributors).where(eq(distributors.address, distributor));
  const { blockNumber, logIndex, data } = chainEvents;
  const inChainOrder = [asc(blockNumber), asc(logIndex)];
  const proposals: Proposals = new Map();
  let after = { blockNumber: -1n, logIndex: -1 };
  for (;;) {
    const isNext = and(
      eq(chainEvents.distributor, distributor), sql`(${blockNumber}, ${logIndex}) > (${after.blockNumber}::bigint, ${after.logIndex}::integer)`,
    );
    const next = await tx
      .select({ blockNumber, logIndex, length: sql<number>`octet_length(${data})` })
      .from(chainEvents).where(isNext).orderBy(...inChainOrder).limit(EVENTS_AT_ONCE);
    let length = 0;
    const last = next.find((event) => {
      length += event.length;
      return length > dataAtOnce;
    }) ?? next.at(-1);
    if (last === undefined) return;
    const isInPart = and(isNext, sql`(${blockNumber}, ${logIndex}) <= (${last.blockNumber}::bigint, ${last.logIndex}::integer)`);
    await applyEvents(tx, await tx.select().from(chainEvents).where(isInPart).orderBy(...inChainOrder), proposals);
    after = last;
  }
}

function fundingOf(event: ChainEvent, from: string, amount: bigint): FundingRow {
  const { blockNumber, logIndex, distributor, txHash, blockTime } = event;
  return { blockNumber, logIndex, distributor, txHash, blockTime, fromAddress: lower(from), amount, viaSplitter: false };
}

// ------------------------------------------------------------------ factory

async function applyFactoryEvent(tx: Tx, event: ChainEvent): Promise<void> {
  const { eventName, args } = decodeEventLog({ abi: factoryAbi, topics: topicsOf(event), data: event.data });
  if (eventName === "SplitterCreated") {
    const [{ asset } = {}] = await tx
      .select({ asset: distributors.asset })
      .from(distributors)
      .where(eq(distributors.address, event.distributor));
    if (asset === undefined) throw new Error(`the splitter ${args.splitter} belongs to an unknown distributor`);
    const beneficiary = lower(args.beneficiary);
    const address = lower(args.splitter);
    await tx.insert(splitters).values({
      address, distributor: event.distributor, beneficiary, shareBps: args.shareBps, createdTx: event.txHash,
    });
    const constructorArgs = encodeAbiParameters(
      [{ type: "address" }, { type: "address" }, { type: "address" }, { type: "uint16" }],
      [event.distributor, asset, beneficiary, args.shareBps],
    );
    await tx.insert(sourceChecks).values({ address, name: "RevenueSplitter", constructorArgs }).onConflictDoNothing();
    return;
  }

  const [factory] = await tx.select().from(factories).where(eq(factories.address, event.address));
  if (factory === undefined) throw new Error(`the distributor ${args.distributor} comes from an unknown factory`);
  const row = {
    address: event.distributor,
    factory: factory.address,
    owner: lower(args.owner),
    asset: lower(args.asset),
    publisher: factory.publisher,
    attester: factory.attester,
    policyHash: args.policyHash,
    reviewPeriod: args.reviewPeriod,
    claimWindow: args.claimWindow,
    roleDelay: BigInt(factory.params.roleDelay),
    staleAfter: BigInt(factory.params.staleAfter),
    startAt: args.startAt,
  };
  await tx.insert(distributors).values({
    ...row, nextPeriodStart: args.startAt, createdBlock: event.blockNumber, createdTx: event.txHash, createdTime: event.blockTime,
  });
  await tx
    .insert(sourceChecks)
    .values({ address: row.address, name: "AzaraDistributor", constructorArgs: encodeAbiParameters(DISTRIBUTOR_CONFIG, [row]) })
    .onConflictDoNothing();
}

const DISTRIBUTOR_CONFIG = [
  {
    type: "tuple",
    components: [
      { name: "owner", type: "address" },
      { name: "asset", type: "address" },
      { name: "publisher", type: "address" },
      { name: "attester", type: "address" },
      { name: "reviewPeriod", type: "uint64" },
      { name: "claimWindow", type: "uint64" },
      { name: "roleDelay", type: "uint64" },
      { name: "staleAfter", type: "uint64" },
      { name: "startAt", type: "uint64" },
      { name: "policyHash", type: "bytes32" },
    ],
  },
] as const;

// ----------------------------------------------------------------- splitter

async function applySplitterEvent(tx: Tx, event: ChainEvent): Promise<void> {
  const { eventName, args } = decodeEventLog({ abi: splitterAbi, topics: topicsOf(event), data: event.data });
  const own = eq(splitters.address, event.address);
  if (eventName === "Released") {
    await tx
      .update(splitters)
      .set({
        totalReceived: sql`${splitters.totalReceived} + ${args.received}`,
        totalShared: sql`${splitters.totalShared} + ${args.shared}`,
      })
      .where(own);
  } else if (eventName === "BeneficiaryTransferred") {
    await tx.update(splitters).set({ beneficiary: lower(args.to) }).where(own);
  }
}

// -------------------------------------------------------------- distributor

type Collected = {
  claimed: ClaimRow[];
  funded: FundingRow[];
  proposals: Proposals;
};

async function applyDistributorEvent(tx: Tx, event: ChainEvent, collected: Collected): Promise<void> {
  const { distributor, txHash, blockTime } = event;
  const { eventName, args } = decodeEventLog({ abi: distributorAbi, topics: topicsOf(event), data: event.data });
  const change = async (values: Partial<typeof distributors.$inferInsert>) => {
    await tx.update(distributors).set(values).where(eq(distributors.address, distributor));
  };
  const changeEpoch = async (id: bigint, values: Partial<typeof epochs.$inferInsert>) => {
    const [row] = await tx
      .update(epochs)
      .set(values)
      .where(and(eq(epochs.distributor, distributor), eq(epochs.id, Number(id))))
      .returning();
    if (row === undefined) throw new Error(`${eventName} names epoch ${id} of ${distributor}, which was never proposed`);
    return row;
  };

  switch (eventName) {
    // The constructor emits this once more, before the factory announces the distributor.
    // There is no row yet at that moment, so nothing changes.
    case "OwnershipTransferred":
      await change({ owner: lower(args.newOwner), pendingOwner: null });
      break;
    case "OwnershipTransferStarted":
      // The zero address takes an offer back.
      await change({ pendingOwner: args.newOwner === ZERO_ADDRESS ? null : lower(args.newOwner) });
      break;
    case "RolesScheduled": {
      const { publisher, attester, effectiveAt } = args;
      await change({ pendingRoles: { publisher: lower(publisher), attester: lower(attester), effectiveAt: String(effectiveAt) } });
      break;
    }
    case "RolesApplied":
      await change({ publisher: lower(args.publisher), attester: lower(args.attester), pendingRoles: null });
      break;
    case "RolesScheduleCancelled":
      await change({ pendingRoles: null });
      break;
    case "PolicyScheduled":
      await change({ pendingPolicy: { policyHash: args.policyHash, effectiveAt: String(args.effectiveAt) } });
      break;
    case "PolicyApplied":
      await change({ policyHash: args.policyHash, pendingPolicy: null });
      break;
    case "PolicyScheduleCancelled":
      await change({ pendingPolicy: null });
      break;
    case "Funded":
      collected.funded.push(fundingOf(event, args.from, args.amount));
      break;
    case "EpochProposed": {
      const { epochId, root, dataHash, total, pool } = args;
      collected.proposals.set(`${distributor}:${epochId}`, { root, dataHash, total, pool });
      break;
    }
    case "EpochContext": {
      const key = `${distributor}:${args.epochId}`;
      const proposal = collected.proposals.get(key);
      if (proposal === undefined) throw new Error(`EpochContext came without EpochProposed for ${key}`);
      collected.proposals.delete(key);
      const { periodStart, periodEnd, startBlock, endBlock, policyHash, dataURI } = args;
      const { publisher } = await rolesOf(tx, distributor);
      await tx.insert(epochs).values({
        ...proposal,
        distributor,
        id: Number(args.epochId),
        publisher,
        status: "proposed",
        policyHash,
        dataUri: dataURI.replaceAll("\0", "").slice(0, LONGEST_URI), // Postgres takes no zero byte
        recipients: BigInt(args.recipients),
        periodStart,
        periodEnd,
        startBlock,
        endBlock,
        proposedBlock: event.blockNumber,
        proposedAt: blockTime,
        proposeTx: txHash,
      });
      await change({ epochCount: Number(args.epochId), nextPeriodStart: periodEnd });
      break;
    }
    case "EpochAttested": {
      const { claimableAt, expiresAt } = args;
      await changeEpoch(args.epochId, { status: "review", claimableAt, expiresAt, attestTx: txHash });
      break;
    }
    case "EpochCancelled": {
      const by = lower(args.by);
      const { periodStart } = await changeEpoch(args.epochId, {
        status: "cancelled", cancelTx: txHash, cancelledBy: by, cancelledAs: roleOf(by, await rolesOf(tx, distributor)), cancelledAt: blockTime,
      });
      // The period opens again and gets a new epoch.
      await change({ nextPeriodStart: periodStart });
      break;
    }
    case "EpochClosed":
      await changeEpoch(args.epochId, { status: "closed", closeTx: txHash });
      break;
    case "Claimed": {
      const { epochId, account, to, amount } = args;
      collected.claimed.push({
        distributor, epochId: Number(epochId), account: lower(account), sentTo: lower(to), amount, txHash, blockTime,
      });
      break;
    }
    case "ForeignAssetRescued":
      break; // says nothing about payouts
  }
}

type Roles = { owner: Address; publisher: Address; attester: Address };

/** Who plays which part at this point of the history. Events come in chain order, so the row says it. */
async function rolesOf(tx: Tx, distributor: Address): Promise<Roles> {
  const { owner, publisher, attester } = distributors;
  const [roles] = await tx.select({ owner, publisher, attester }).from(distributors).where(eq(distributors.address, distributor));
  if (roles === undefined) throw new Error(`an event names the unknown distributor ${distributor}`);
  return roles;
}

function roleOf(account: Address, { owner, publisher, attester }: Roles): CancelledAs {
  if (account === owner) return "issuer"; // also when issuers run their own operators
  if (account === publisher) return "publisher";
  return account === attester ? "attester" : "anyone";
}

async function storeClaims(tx: Tx, rows: readonly ClaimRow[]): Promise<void> {
  const sums = new Map<string, { distributor: Address; epochId: number; amount: bigint; count: number }>();
  for (const { distributor, epochId, amount } of rows) {
    const key = `${distributor}:${epochId}`;
    const sum = sums.get(key) ?? { distributor, epochId, amount: 0n, count: 0 };
    sums.set(key, { ...sum, amount: sum.amount + amount, count: sum.count + 1 });
  }
  for (const part of chunk(rows)) await tx.insert(claims).values(part);
  for (const { distributor, epochId, amount, count } of sums.values()) {
    await tx
      .update(epochs)
      .set({ claimed: sql`${epochs.claimed} + ${amount}`, claimedCount: sql`${epochs.claimedCount} + ${count}` })
      .where(and(eq(epochs.distributor, distributor), eq(epochs.id, epochId)));
  }
}

async function storeFundings(tx: Tx, rows: readonly FundingRow[]): Promise<void> {
  if (rows.length === 0) return;
  const known = await tx
    .select({ address: splitters.address, distributor: splitters.distributor })
    .from(splitters)
    .where(inArray(splitters.distributor, [...new Set(rows.map(({ distributor }) => distributor))]));
  const splitterOf = new Map(known.map(({ address, distributor }) => [address, distributor]));
  const marked = rows.map((row) => ({ ...row, viaSplitter: splitterOf.get(row.fromAddress) === row.distributor }));
  for (const part of chunk(marked)) await tx.insert(fundings).values(part);
}
