// The whole launch of production, on a private chain that answers as mainnet. The test plays the
// test network, the website and the owner, and everything else is real.
import { readSetting } from "@azara/db";
import type { Address } from "@azara/protocol";
import { distributorAbi } from "@azara/protocol/abi";
import { accountPayoutsResponse, distributorsResponse, peerLaunchResponse } from "@azara/protocol/api";
import { isSignedRequest, SIGNATURE_HEADER, signRequest } from "@azara/shared";
import { encodeFunctionData } from "viem";
import { afterEach, expect, inject, it } from "vitest";
import { Wallet } from "../acceptance/wallets.ts";
import { canaryWallets, lowercase } from "../context.ts";
import { SECRET } from "../testing/environment.ts";
import { startLaunch } from "../testing/launch.ts";
import type { Launch, Stage } from "../testing/launch.ts";
import { COMMIT, ETHER } from "../testing/setup.ts";
import { GATE_ITEMS } from "./gate.ts";

const QUESTION = { method: "GET", path: "/v1/internal/launch" };

let launch: Launch;

afterEach(async () => {
  await launch.stop();
}, 60_000);

const ask = async (path: string, headers: Record<string, string> = {}): Promise<{ status: number; body: unknown }> => {
  const response = await fetch(`${launch.env.PUBLIC_API_URL ?? ""}${path}`, { headers });
  return { status: response.status, body: await response.json() };
};

/** What production tells somebody who knows the secret. */
const askAsPeer = async () => peerLaunchResponse.parse((await ask(QUESTION.path, { [SIGNATURE_HEADER]: signRequest(SECRET, QUESTION) })).body);

/** What the page for claims does for a visitor with this wallet. */
const claim: Stage["claim"] = async ({ account, distributor }) => {
  const { items } = accountPayoutsResponse.parse((await ask(`/v1/accounts/${account}/payouts?status=claimable`)).body);
  const payout = items.find((item) => item.distributor === distributor);
  const owner = canaryWallets.CANARY_MNEMONIC.parse(launch.env.CANARY_MNEMONIC).find(({ address }) => lowercase(address) === account);
  if (owner === undefined || payout === undefined || payout.proof === null) throw new Error(`${account} has nothing to claim`);
  const wallet = new Wallet(owner, { chainId: 4_663, client: launch.chain.reader, signal: new AbortController().signal, pollMs: 50, height: 0n });
  const args = [BigInt(payout.epochId), account, BigInt(payout.amount), payout.proof] as const;
  return (await wallet.send({ to: distributor, data: encodeFunctionData({ abi: distributorAbi, functionName: "claim", args }) })).transactionHash;
};

it("sends nothing before the test network has passed and the owner has paid, and then gets through every step, although it is killed at each of them", async () => {
  const items = GATE_ITEMS.map((item) => ({ ...item, passed: true, detail: "" }));
  const staging = { secret: SECRET, commit: COMMIT, items };
  const recomputed: { distributor: Address; epoch: string }[] = [];
  launch = await startLaunch({
    appEnv: "production", postgresPort: inject("postgresPort"),
    stage: {
      peer: ({ headers }) => {
        const signature = headers[SIGNATURE_HEADER];
        if (!isSignedRequest(staging.secret, QUESTION, typeof signature === "string" ? signature : undefined)) return { status: 404, body: {} };
        const gate = { passed: true, checkedAt: Math.floor(Date.now() / 1_000), items: staging.items };
        return { body: { env: "staging", commit: staging.commit, gate, funding: null, siteOpen: false, steps: [] } };
      },
      claim, recompute: (question) => recomputed.push(question),
      isSiteOpen: async () => (await readSetting(launch.db, "site_open"))?.open === true,
    },
  });
  const { addresses: { Treasury: address, ...addresses }, chain, db, deaths, suites } = launch;
  launch.haunt();

  // Somebody has guessed the address and paid already. That must not start anything.
  await chain.client.setBalance({ address, value: 100n * ETHER });
  staging.secret = "another secret than ours";
  await launch.untilStep("M1", "waiting", 60, "The test network has not answered yet.");
  staging.secret = SECRET;
  staging.commit = "fedcba9876543210fedcba9876543210fedcba98";
  await launch.untilStep("M1", "waiting", 20, "The test network runs another version.");
  // It claims to have passed, but not everything that this version asks for.
  staging.commit = COMMIT;
  staging.items = items.slice(1);
  await launch.untilStep("M1", "waiting", 20, "Waiting for the test network to pass every check.");
  expect(await readSetting(db, "funding")).toBeNull();
  expect((await askAsPeer()).funding).toBeNull();
  expect(await chain.client.getTransactionCount({ address })).toBe(0);

  await chain.client.setBalance({ address, value: 0n });
  staging.items = items;
  await launch.untilStep("M2", "waiting", 20, "Waiting for");
  const { funding } = await askAsPeer();
  expect(funding).toMatchObject({ address, balanceWei: "0" });
  expect((await ask(QUESTION.path, { [SIGNATURE_HEADER]: signRequest("a guess", QUESTION) })).status).toBe(404);
  expect(await chain.client.getTransactionCount({ address })).toBe(0);

  // The owner pays while nobody is looking.
  expect(await launch.autopilot.stop()).toBe(0);
  await chain.client.setBalance({ address, value: BigInt(funding?.requiredWei ?? 0) });
  launch.autopilot.resume();
  await launch.untilStep("M3", "done", 90);
  launch.restartServices();
  await launch.untilStep("M4", "done", 90);
  expect(await readSetting(db, "site_open")).not.toMatchObject({ open: true });
  launch.hurry(900); // the first epoch opens after half a day of review
  await launch.untilStep("M6", "done", 150);

  const purposes = await launch.spent();
  expect(purposes.slice(0, 5)).toEqual([
    expect.stringContaining("deploy:AzaraFactory:"), `gas:${addresses.Publisher}:1`, `gas:${addresses.Attester}:2`, "canary:create", "canary:fund",
  ]);
  expect(purposes.slice(5).map((purpose) => purpose.replace(/0x[0-9a-f]{40}/, "a canary wallet"))).toEqual([5, 6, 7].map((nonce) => `gas:a canary wallet:${nonce}`));
  expect([...deaths].filter((place) => place.startsWith("step ")).sort()).toEqual(["M1", "M2", "M3", "M4", "M5", "M6"].map((id) => `step ${id}`));
  expect([...deaths].filter((place) => place.includes("sending"))).toHaveLength(2 * purposes.length);
  expect([...deaths].filter((place) => place.includes("/tools/claim"))).toHaveLength(6);

  // The first payout is over, and the directory doesn't show it.
  const hidden = (await readSetting(db, "hidden_distributors"))?.addresses ?? [];
  expect(hidden).toHaveLength(1);
  expect(recomputed).toContainEqual({ distributor: hidden[0], epoch: "1" });
  expect(distributorsResponse.parse((await ask("/v1/distributors")).body).items).toEqual([]);
  expect(await readSetting(db, "site_open")).toMatchObject({ open: true });
  expect([...new Set(suites)]).toEqual(["acceptance api", "acceptance web", "acceptance content"]);
  expect(await launch.autopilot.stop()).toBe(0);
}, 480_000);
