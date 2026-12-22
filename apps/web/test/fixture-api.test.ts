import { TEST_SETTINGS } from "./settings.ts";
import { computeEpoch, hashLeaf, verifyProof, writeResult } from "@azara/protocol";
import { distributorAbi, factoryAbi } from "@azara/protocol/abi";
import { epochStatusSchema, payoutStatusSchema, preflightReasonSchema } from "@azara/protocol/api";
import type { DistributorResponse, EpochResponse } from "@azara/protocol/api";
import { HOLD_CODES } from "@azara/protocol/errors";
import { createPublicClient, http } from "viem";
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import { createApi } from "@/lib/api.ts";
import type { Api } from "@/lib/api.ts";
import { chain } from "@/lib/chain.ts";
import { startFixture, UNUSABLE_TOKENS, VISITOR } from "./fixture-api.mjs";
import type { Fixture } from "./fixture-api.mjs";

type Page<T> = { items: T[]; nextCursor: string | null };

async function everyItem<T>(load: (cursor: string | undefined) => Promise<Page<T>>): Promise<T[]> {
  const items: T[] = [];
  let cursor: string | undefined;
  do {
    const page = await load(cursor);
    items.push(...page.items);
    cursor = page.nextCursor ?? undefined;
  } while (cursor !== undefined);
  return items;
}

describe("the live scenario", () => {
  let fixture: Fixture;
  let api: Api;
  let distributors: DistributorResponse[];
  let epochs: EpochResponse[];

  // Every answer below has passed the schemas, because the client parses it.
  beforeAll(async () => {
    fixture = await startFixture();
    api = createApi(fixture.url);
    const list = await everyItem((cursor) => api.distributors({ cursor }));
    distributors = await Promise.all(list.map(({ address }) => api.distributor(address)));
    epochs = (
      await Promise.all(
        list.map(async ({ address }) => {
          const all = await everyItem((cursor) => api.epochs(address, { cursor }));
          return await Promise.all(all.map(({ id }) => api.epoch(address, id)));
        }),
      )
    ).flat();
  }, 60_000);
  afterEach(() => vi.restoreAllMocks());
  afterAll(() => fixture.close());

  test("covers every state a page has to show", () => {
    expect(new Set(epochs.map(({ status }) => status))).toEqual(new Set(epochStatusSchema.options));
    expect(new Set(distributors.map(({ hold }) => hold?.code))).toEqual(new Set([undefined, ...HOLD_CODES]));
    expect(new Set(distributors.map(({ recipients }) => recipients.kind))).toEqual(new Set(["holders", "fixed", "unknown"]));
    expect(distributors.some(({ pendingPolicy, pendingOperators }) => pendingPolicy !== null && pendingOperators !== null)).toBe(true);
    expect(distributors.some(({ indexing }) => indexing !== null)).toBe(true);
    expect(distributors.some(({ operators }) => !operators.azara)).toBe(true);
    expect(distributors.some(({ profile }) => profile === null)).toBe(true);
    expect(distributors.some(({ profile }) => profile?.name.length === 40)).toBe(true);
    expect(epochs.some(({ recipients }) => recipients === 1)).toBe(true);
    expect(epochs.some(({ recipients }) => recipients > 1_000)).toBe(true);
  });

  test("sends nothing that the schemas don't know", async () => {
    vi.spyOn(Date, "now").mockReturnValue(Date.now()); // or the two answers could name different seconds
    const address = distributors[0]?.address ?? VISITOR;
    const raw = async (path: string): Promise<unknown> => (await fetch(`${fixture.url}/v1${path}`)).json();
    expect(await raw("/config")).toEqual(await api.config());
    expect(await raw("/launch")).toEqual(await api.launch());
    expect(await raw("/stats")).toEqual(await api.stats());
    expect(await raw(`/distributors/${address}`)).toEqual(await api.distributor(address));
    expect(await raw(`/accounts/${VISITOR}/payouts`)).toEqual(await api.accountPayouts(VISITOR));
  });

  test("has epochs that can be recomputed, with proofs that verify", async () => {
    for (const epoch of epochs.filter(({ id }) => id < 7)) {
      const result = computeEpoch(await api.ledger(epoch.dataHash));
      expect(result.root).toBe(epoch.root);
      expect(result.dataHash).toBe(epoch.dataHash);
      expect(result.total.toString()).toBe(epoch.total);
      expect(await api.result(epoch.dataHash)).toEqual(writeResult(result));
      const [largest] = (await api.payouts(epoch.distributor, epoch.id, { limit: 1 })).items;
      const { account, amount, proof } = await api.proof(epoch.distributor, epoch.id, largest?.account ?? VISITOR);
      const leaf = hashLeaf({
        chainId: 46630n, distributor: epoch.distributor, epochId: BigInt(epoch.id), account, amount: BigInt(amount),
      });
      expect(verifyProof(epoch.root, leaf, proof)).toBe(true);
    }
  });

  test("lists payouts from the largest down, and finds one address", async () => {
    const stats = await api.stats();
    const { distributor, epochId } = stats.latestOpenEpoch ?? { distributor: VISITOR, epochId: 0 };
    const { items } = await api.payouts(distributor, epochId, { limit: 48 });
    const amounts = items.map(({ amount }) => BigInt(amount));
    expect(amounts).toHaveLength(48);
    expect(amounts).toEqual(amounts.toSorted((a, b) => (a > b ? -1 : a < b ? 1 : 0)));
    expect((await api.payouts(distributor, epochId, { account: VISITOR })).items).toHaveLength(1);
  });

  test("gives the visitor payouts in every state, and proofs only for those that can be claimed", async () => {
    const payouts = await everyItem((cursor) => api.accountPayouts(VISITOR, { cursor }));
    expect(new Set(payouts.map(({ status }) => status))).toEqual(new Set(payoutStatusSchema.options));
    for (const { status, proof } of payouts) expect(proof !== null).toBe(status === "claimable");
    expect((await api.accountPayouts(VISITOR, { status: "expired" })).items.every(({ status }) => status === "expired")).toBe(true);
  });

  test("knows tokens for every answer of the preflight", async () => {
    const { items } = await api.distributors({ q: "ROSE", limit: 1 });
    const recipients = items[0]?.recipients;
    const good = recipients?.kind === "holders" ? recipients.token.address : VISITOR;
    expect((await api.preflight(good)).eligible).toBe(true);
    for (const reason of preflightReasonSchema.options) {
      expect(await api.preflight(UNUSABLE_TOKENS[reason])).toMatchObject({ eligible: false, reasons: [reason] });
    }
  });

  test("lists its endpoints", async () => {
    const { paths } = await api.openapi();
    expect(paths["/v1/config"]?.["get"]?.tags).toEqual(["Site"]);
    expect(Object.keys(paths["/v1/policies"] ?? {})).toEqual(["post"]);
  });

  test("refuses what doesn't exist, as the API does", async () => {
    const [first] = distributors;
    await expect(api.distributor(VISITOR)).rejects.toMatchObject({ code: "DISTRIBUTOR_NOT_FOUND" });
    await expect(api.epoch(first?.address ?? VISITOR, 999)).rejects.toMatchObject({ code: "EPOCH_NOT_FOUND" });
    await expect(api.ledger(`0x${"00".repeat(32)}`)).rejects.toMatchObject({ code: "LEDGER_NOT_FOUND" });
  });

  test("has an RPC that agrees with the API", async () => {
    const client = createPublicClient({ chain, transport: http(`${fixture.url}/rpc`), batch: { multicall: true } });
    const epoch = epochs.find(({ status }) => status === "open");
    const address = epoch?.distributor ?? VISITOR;
    const args = [BigInt(epoch?.id ?? 0)] as const;
    const [onChain, isKnown] = await Promise.all([
      client.readContract({ address, abi: distributorAbi, functionName: "epoch", args }),
      client.readContract({
        address: "0xfac70000000000000000000000000000000000a1", abi: factoryAbi, functionName: "isDistributor", args: [address],
      }),
    ]);
    expect(onChain).toMatchObject({ root: epoch?.root, dataHash: epoch?.dataHash });
    expect(await client.getBalance({ address: VISITOR })).toBe(25n * 10n ** 16n);
    expect(isKnown).toBe(true);
  });
});

describe("the other scenarios", () => {
  const load = async (scenario: "empty" | "waiting" | "closed" | "mismatch") => {
    const fixture = await startFixture({ scenario });
    try {
      const api = createApi(fixture.url);
      const [config, stats, status, list] = await Promise.all([api.config(), api.stats(), api.status(), api.distributors()]);
      const launch = await api.launch().catch(() => null);
      return { config, stats, status, list, launch };
    } finally {
      await fixture.close();
    }
  };

  test("empty has contracts and nothing else", async () => {
    const { config, stats, list } = await load("empty");
    expect(config.contractsReady).toBe(true);
    expect(stats).toMatchObject({ distributors: 0, epochsOpened: 0, latestOpenEpoch: null });
    expect(list.items).toEqual([]);
  });

  test("waiting has no contracts, and services that wait for them", async () => {
    const { config, status, launch } = await load("waiting");
    expect(config).toMatchObject({ contractsReady: false, operators: null, siteOpen: true });
    expect(status.services.map(({ state }) => state)).toContain("waiting");
    expect(launch?.testnet.state).toBe("waiting_for_funds");
  });

  test("closed is production before its opening", async () => {
    const { config, launch } = await load("closed");
    expect(config).toMatchObject({ env: "production", siteOpen: false });
    expect(launch).toBeNull();
  });

  test("mismatch names another factory", async () => {
    const { config, list } = await load("mismatch");
    expect(config.contractsReady).toBe(true);
    expect(config.factory).not.toBe(TEST_SETTINGS.NEXT_PUBLIC_FACTORY_ADDRESS);
    expect(list.items.length).toBeGreaterThan(0);
  });

  test("down doesn't answer at all", async () => {
    const fixture = await startFixture({ scenario: "down" });
    await expect(createApi(fixture.url).config()).rejects.toMatchObject({ code: "UNREACHABLE" });
    await fixture.close();
  });
});
