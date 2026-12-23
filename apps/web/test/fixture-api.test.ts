import { TEST_SETTINGS } from "./settings.ts";
import { computeEpoch, hashLeaf, verifyProof, writeResult } from "@azara/protocol";
import { distributorAbi, factoryAbi } from "@azara/protocol/abi";
import {
  accountPayoutsResponse, configResponse, distributorResponse, distributorsResponse, epochResponse, epochsResponse,
  fundingsResponse, launchResponse, payoutsResponse, payoutStatusSchema, preflightReasonSchema, preflightResponse,
  statsResponse, statusResponse,
} from "@azara/protocol/api";
import type { DistributorResponse, EpochResponse } from "@azara/protocol/api";
import { createPublicClient, createWalletClient, http, parseEventLogs } from "viem";
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import { z } from "zod";
import { nextStepOf } from "@/components/launch/next-step.ts";
import { createApi } from "@/lib/api.ts";
import type { Api } from "@/lib/api.ts";
import { chain } from "@/lib/chain.ts";
import { PENNILESS, SCENARIOS, startFixture, UNUSABLE_TOKENS, VISITOR } from "./fixture-api.mjs";
import type { Fixture, Scenario } from "./fixture-api.mjs";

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

const raw = async (url: string): Promise<unknown> => (await fetch(url)).json();

describe("the live scenario", () => {
  let fixture: Fixture;
  let api: Api;
  let distributors: DistributorResponse[];
  let epochs: EpochResponse[];

  // Every answer below has passed the schemas, because the client parses it.
  beforeAll(async () => {
    fixture = await startFixture();
    api = createApi(fixture.url);
    const directory = await everyItem((cursor) => api.distributors({ cursor }));
    const own = (await api.distributors({ owner: VISITOR })).items;
    const list = [...directory, ...own.filter(({ address }) => !directory.some((item) => item.address === address))];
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

  test("has the longest names and symbols, one recipient and more than a thousand", () => {
    expect(distributors.some(({ profile }) => /^\w{40}$/.test(profile?.name ?? ""))).toBe(true);
    expect(distributors.some(({ asset }) => /^\w{40}$/.test(asset.symbol))).toBe(true);
    expect(distributors.some(({ recipients }) => recipients.kind === "holders" && /^\w{40}$/.test(recipients.token.symbol))).toBe(true);
    expect(epochs.some(({ recipients }) => recipients === 1)).toBe(true);
    expect(epochs.some(({ recipients }) => recipients > 1_000)).toBe(true);
  });

  test("lists only assets that Azara checked, unless somebody asks for an owner", async () => {
    const checked = (await api.config()).assets.map(({ address }) => address);
    const directory = await everyItem((cursor) => api.distributors({ cursor }));
    expect(directory.every(({ asset }) => checked.includes(asset.address))).toBe(true);
    const own = (await api.distributors({ owner: VISITOR })).items;
    expect(own.some(({ asset }) => !checked.includes(asset.address))).toBe(true);
    expect((await api.stats()).distributors).toBe(directory.length);
  });

  test("sends nothing that the schemas don't know", async () => {
    vi.spyOn(Date, "now").mockReturnValue(Date.now()); // or the two answers could name different seconds
    const address = distributors[0]?.address ?? VISITOR;
    const root = `${fixture.url}/v1`;
    expect(await raw(`${root}/config`)).toEqual(await api.config());
    expect(await raw(`${root}/launch`)).toEqual(await api.launch());
    expect(await raw(`${root}/stats`)).toEqual(await api.stats());
    expect(await raw(`${root}/distributors/${address}`)).toEqual(await api.distributor(address));
    expect(await raw(`${root}/accounts/${VISITOR}/payouts`)).toEqual(await api.accountPayouts(VISITOR));
  });

  test("has epochs that can be recomputed, with proofs that verify", async () => {
    for (const epoch of epochs.filter(({ id, ledgerBytes }) => id < 7 && ledgerBytes !== null)) {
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
  }, 60_000); // it computes every ledger again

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
    // Other operators computed some, and Azara deletes those that were cancelled and proposed again.
    const withoutLedger = epochs.filter(({ ledgerBytes }) => ledgerBytes === null);
    expect(new Set(withoutLedger.map(({ status }) => status === "cancelled"))).toEqual(new Set([true, false]));
    for (const { dataHash } of withoutLedger) await expect(api.ledger(dataHash)).rejects.toMatchObject({ code: "LEDGER_NOT_FOUND" });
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
    const { logs } = await client.getTransactionReceipt({ hash: epoch?.tx.propose ?? "0x" });
    const [context] = parseEventLogs({ abi: distributorAbi, eventName: "EpochContext", logs });
    expect(context?.args).toMatchObject({ epochId: args[0], recipients: epoch?.recipients, policyHash: epoch?.policyHash });
    expect(await client.getBalance({ address: VISITOR })).toBe(25n * 10n ** 16n);
    expect(await client.getBalance({ address: PENNILESS })).toBe(0n);
    expect(isKnown).toBe(true);
  });

  test("changes with a transaction, until somebody takes everything back", async () => {
    const options = { chain, transport: http(`${fixture.url}/rpc`) };
    const [payout] = (await api.accountPayouts(VISITOR, { status: "claimable", limit: 1 })).items;
    if (payout === undefined) throw new Error("the visitor has nothing to claim");
    const { distributor, epochId, amount, proof } = payout;
    const statusNow = async () => {
      const all = await everyItem((cursor) => api.accountPayouts(VISITOR, { cursor }));
      return all.find((item) => item.distributor === distributor && item.epochId === epochId)?.status;
    };
    const hash = await createWalletClient({ ...options, account: VISITOR }).writeContract({
      address: distributor, abi: distributorAbi, functionName: "claim", args: [BigInt(epochId), VISITOR, BigInt(amount), proof ?? []],
    });
    const { logs } = await createPublicClient(options).getTransactionReceipt({ hash });
    const [claimed] = parseEventLogs({ abi: distributorAbi, eventName: "Claimed", logs });
    expect(claimed?.args).toMatchObject({ epochId: BigInt(epochId), amount: BigInt(amount) });
    expect(await statusNow()).toBe("claimed");
    await fetch(`${fixture.url}/reset`, { method: "POST" });
    expect(await statusNow()).toBe("claimable");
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

describe("all scenarios together", () => {
  const NOT_SHOWN = [
    // The site takes both from its own settings.
    "config.env is rehearsal", "config.explorerUrl is null",
    // A payout counts from the attestation on, which sets both.
    "accountPayouts.items[].claimableAt is null", "accountPayouts.items[].expiresAt is null",
    // Pages say it like the other levels in status.engine.
    "status.engine.level is rattle-safe", "epoch.engines.attesterLevel is rattle-safe", "epoch.engines.attesterLevel is rattle-proved",
  ];

  /** Names every state that a page has to show: null or not, each choice, yes and no. */
  function statesOf(schema: z.core.$ZodType, path: string): string[] {
    if (schema instanceof z.ZodNullable) return [`${path} is null`, `${path} is given`, ...statesOf(schema.unwrap(), path)];
    if (schema instanceof z.ZodArray) return statesOf(schema.element, `${path}[]`);
    if (schema instanceof z.ZodUnion) return schema.options.flatMap((option) => statesOf(option, path));
    if (schema instanceof z.ZodEnum) return schema.options.map((option) => `${path} is ${option}`);
    if (schema instanceof z.ZodLiteral) return [...schema.values].map((value) => `${path} is ${String(value)}`);
    if (schema instanceof z.ZodBoolean) return [`${path} is true`, `${path} is false`];
    if (!(schema instanceof z.ZodObject)) return [];
    return Object.entries<z.core.$ZodType>(schema.shape).flatMap(([name, part]) => statesOf(part, `${path}.${name}`));
  }

  function statesIn(value: unknown, path: string): string[] {
    if (value === null) return [`${path} is null`];
    const parts = Array.isArray(value)
      ? value.flatMap((item) => statesIn(item, `${path}[]`))
      : typeof value === "object"
        ? Object.entries(value).flatMap(([name, part]) => statesIn(part, `${path}.${name}`))
        : typeof value === "string" || typeof value === "boolean"
          ? [`${path} is ${String(value)}`]
          : [];
    return [`${path} is given`, ...parts];
  }

  test("show every large sentence of the launch", async () => {
    const said = new Map<Scenario, string>();
    for (const scenario of SCENARIOS.filter((name) => name !== "down" && name !== "closed")) {
      const fixture = await startFixture({ scenario });
      said.set(scenario, nextStepOf(await createApi(fixture.url).launch(), Math.floor(Date.now() / 1_000), false).text);
      await fixture.close();
    }
    expect(Object.fromEntries(said)).toEqual({
      waiting: "Send 0.05 testnet ETH to deploy the contracts.",
      "launch-running": "Deploying and testing. Nothing to do.",
      live: "Watching the test network. 41 hours left.",
      notice: "Watching the test network. 41 hours left.",
      "launch-stuck": "This step needs attention.",
      "launch-failed": "2 checks didn't pass.",
      "launch-locked": "Every check passed. Waiting for production.",
      empty: "Ready for mainnet. Sending 0.012 ETH to this address starts the mainnet deployment.",
      "launch-mainnet": "Deploying and testing. Nothing to do.",
      "launch-mainnet-stuck": "This step needs attention.",
      "launch-done": "Azara is live.",
      mismatch: "Azara is live.",
    });
  }, 60_000);

  test("show every state that an answer can have, except for these", async () => {
    const seen = new Set<string>();
    for (const scenario of SCENARIOS.filter((name) => name !== "down")) {
      const fixture = await startFixture({ scenario });
      const root = `${fixture.url}/v1`;
      const note = async (name: string, path: string) => {
        for (const state of statesIn(await raw(`${root}${path}`), name)) seen.add(state);
      };
      const api = createApi(fixture.url);
      const list = [...(await everyItem((cursor) => api.distributors({ cursor }))), ...(await api.distributors({ owner: VISITOR })).items];
      await Promise.all([
        note("config", "/config"), note("stats", "/stats"), note("status", "/status"), note("launch", "/launch"),
        note("distributors", "/distributors"), note("distributors", "/distributors?limit=100"),
        note("accountPayouts", `/accounts/${VISITOR}/payouts`), note("accountPayouts", `/accounts/${VISITOR}/payouts?limit=100`),
        ...Object.values(UNUSABLE_TOKENS).map((token) => note("preflight", `/tokens/${token}/preflight`)),
      ]);
      for (const { address, recipients } of list) {
        const { items } = await api.epochs(address);
        await Promise.all([
          note("distributor", `/distributors/${address}`), note("epochs", `/distributors/${address}/epochs`),
          note("fundings", `/distributors/${address}/fundings`), note("fundings", `/distributors/${address}/fundings?limit=100`),
          ...(recipients.kind === "holders" ? [note("preflight", `/tokens/${recipients.token.address}/preflight`)] : []),
          ...items.flatMap(({ id }) => [
            note("epoch", `/distributors/${address}/epochs/${id}`), note("payouts", `/distributors/${address}/epochs/${id}/payouts`),
          ]),
        ]);
      }
      await fixture.close();
    }
    const wanted = [
      ...statesOf(configResponse, "config"), ...statesOf(statsResponse, "stats"), ...statesOf(statusResponse, "status"),
      ...statesOf(launchResponse, "launch"), ...statesOf(distributorsResponse, "distributors"), ...statesOf(distributorResponse, "distributor"),
      ...statesOf(fundingsResponse, "fundings"), ...statesOf(epochsResponse, "epochs"), ...statesOf(epochResponse, "epoch"),
      ...statesOf(payoutsResponse, "payouts"), ...statesOf(accountPayoutsResponse, "accountPayouts"), ...statesOf(preflightResponse, "preflight"),
    ];
    const missing = [...new Set(wanted)].filter((state) => !seen.has(state));
    expect(missing.toSorted()).toEqual(NOT_SHOWN.toSorted());
  }, 60_000);
});
