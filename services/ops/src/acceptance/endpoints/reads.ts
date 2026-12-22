// Everything that anybody can read, in every environment.
import { computeEpoch, hashLeaf, hashLedger, keccak256Hex, verifyProof, writeResult, ZERO_ADDRESS } from "@azara/protocol";
import type { Address } from "@azara/protocol";
import {
  accountPayoutsResponse, configResponse, distributorResponse, distributorsResponse, epochResponse, epochsResponse, errorResponse, fundingsResponse,
  launchResponse, payoutsResponse, peerLaunchResponse, preflightResponse, proofResponse, statsResponse, statusResponse,
} from "@azara/protocol/api";
import { SIGNATURE_HEADER, signRequest } from "@azara/shared";
import { getAddress } from "viem";
import { z } from "zod";
import type { Question } from "../api.ts";
import { must, mustEqual, present } from "../check.ts";
import { readPayouts } from "../distributors.ts";
import { EVERYWHERE } from "../runner.ts";
import type { Notes } from "../runner.ts";
import { CACHE, checkHeaders, page, read } from "./shared.ts";
import type { ApiScenario, ApiWorld } from "./shared.ts";

/** Everything that this suite asks for. An endpoint that is missing here was never tried. */
const ENDPOINTS = [
  "get /v1/accounts/{address}/payouts", "get /v1/config", "get /v1/distributors", "get /v1/distributors/{address}",
  "get /v1/distributors/{address}/epochs", "get /v1/distributors/{address}/epochs/{id}", "get /v1/distributors/{address}/epochs/{id}/payouts",
  "get /v1/distributors/{address}/epochs/{id}/proof/{account}", "get /v1/distributors/{address}/fundings", "get /v1/launch",
  "get /v1/ledgers/{dataHash}", "get /v1/ledgers/{dataHash}/result", "get /v1/openapi.json", "get /v1/policies/{hash}", "get /v1/stats",
  "get /v1/status", "get /v1/tokens/{address}/preflight", "post /v1/distributors/{address}/profile", "post /v1/distributors/{address}/retry",
  "post /v1/policies",
];
const LAUNCH = { method: "GET", path: "/v1/internal/launch" };
const NO_HASH = `0x${"0".repeat(64)}`;
const NO_CONTRACT: Address = "0x00000000000000000000000000000000000a11ce";

const documentShape = z.looseObject({ openapi: z.string(), paths: z.record(z.string(), z.record(z.string(), z.unknown())) });

/** API1 */
async function describeSite(world: ApiWorld, { evidence }: Notes): Promise<void> {
  const { api, commit, config, operators } = world;
  const document = await read(world, "/v1/openapi.json", documentShape, "public, max-age=300");
  const described = Object.entries(document.paths).flatMap(([path, methods]) => Object.keys(methods).map((method) => `${method} ${path}`));
  mustEqual("the list of endpoints", described.sort(), ENDPOINTS);

  const site = await read(world, "/v1/config", configResponse, CACHE.list);
  mustEqual("the configuration", {
    env: site.env, chainId: site.chainId, factory: site.factory, contractsReady: site.contractsReady, operators: site.operators, commit: site.commit,
    explorerUrl: site.explorerUrl, periods: site.periods, assets: site.assets,
  }, {
    env: config.appEnv, chainId: config.chainId, factory: config.factory, contractsReady: true, operators, commit,
    explorerUrl: config.explorerUrl, periods: config.allowedPeriods.map(Number),
    assets: config.assets.map(({ maxPool, ...asset }) => ({ ...asset, maxPool: String(maxPool) })),
  });
  const status = await api.until("/v1/status", statusResponse, "every service works", (answer) => answer.overall === "operational" && answer);
  mustEqual("the services", status.services.map(({ name, state, version }) => ({ name, state, version })), (["api", "indexer", "publisher", "attester"] as const).map(
    (name) => ({ name, state: "ok", version: commit }),
  ));
  await read(world, "/v1/status", statusResponse, CACHE.live);
  await read(world, "/v1/stats", statsResponse, CACHE.list);
  await read(world, "/v1/distributors", distributorsResponse, CACHE.list);
  await read(world, `/v1/accounts/${operators.publisher}/payouts`, accountPayoutsResponse, CACHE.list);

  const token = present(config.assets.find(({ address }) => address !== ZERO_ADDRESS), "SUPPORTED_ASSETS has no token");
  const { maxPool: _, ...known } = token;
  const preflight = await read(world, `/v1/tokens/${token.address}/preflight`, preflightResponse, CACHE.list);
  mustEqual("the token", preflight.token, known);
  const stranger = await read(world, `/v1/tokens/${NO_CONTRACT}/preflight`, preflightResponse, CACHE.list);
  mustEqual("an address without a contract", { token: stranger.token, eligible: stranger.eligible, reasons: stranger.reasons }, {
    token: null, eligible: false, reasons: ["NOT_ERC20"],
  });
  evidence({ version: site.version, engine: status.engine.level, engineSha256: status.engine.engineSha256, endpoints: described.length });
}

/** API2 */
async function describeEpoch(world: ApiWorld, { evidence }: Notes): Promise<void> {
  const { api, config } = world;
  const { distributor, id, account, root } = await world.sample();
  const path = `${page(distributor)}/epochs/${id}`;
  const shown = await read(world, page(distributor), distributorResponse, CACHE.live);
  // Wallets show addresses with capital letters.
  mustEqual("the address", (await read(world, page(getAddress(distributor)), distributorResponse, CACHE.live)).address, distributor);
  const epoch = await read(world, path, epochResponse, CACHE.live);
  const { items: epochs } = await read(world, `${page(distributor)}/epochs`, epochsResponse, CACHE.list);
  const listed = present(epochs.find((item) => item.id === id), "the list of epochs doesn't have this one");
  mustEqual("the epoch in the list", { pool: listed.pool, total: listed.total, periodStart: listed.periodStart, recipients: listed.recipients }, {
    pool: epoch.pool, total: epoch.total, periodStart: epoch.periodStart, recipients: epoch.recipients,
  });
  const { items: fundings } = await read(world, `${page(distributor)}/fundings`, fundingsResponse, CACHE.list);
  must(fundings.length > 0, "an epoch was paid out of nothing");

  await read(world, `${path}/payouts`, payoutsResponse, CACHE.list);
  const payouts = await readPayouts(world, distributor, BigInt(id));
  mustEqual("the payouts together", {
    recipients: payouts.length, total: String(payouts.reduce((sum, { amount }) => sum + BigInt(amount), 0n)),
  }, { recipients: epoch.recipients, total: epoch.total });
  const { items: [own] } = await read(world, `${path}/payouts?account=${account}`, payoutsResponse, CACHE.list);
  const { amount, proof } = await read(world, `${path}/proof/${account}`, proofResponse, CACHE.live);
  mustEqual("the amount in the list", own?.amount, amount);
  const leaf = hashLeaf({ chainId: BigInt(config.chainId), distributor, epochId: BigInt(id), account, amount: BigInt(amount) });
  must(verifyProof(root, leaf, proof), "the proof doesn't lead to the root");
  const claimable = await read(world, `/v1/accounts/${account}/payouts?limit=100`, accountPayoutsResponse, CACHE.list);
  mustEqual("the payout in the list of its account", claimable.items.find((item) => item.distributor === distributor && item.epochId === id)?.amount, amount);

  mustEqual("the answer for an epoch that doesn't exist", await api.refusal(`${page(distributor)}/epochs/2147483647`), "EPOCH_NOT_FOUND");
  mustEqual("the answer for somebody without a payout", await api.refusal(`${path}/proof/${NO_CONTRACT}`), "PAYOUT_NOT_FOUND");
  evidence({ distributor, epoch: id, recipients: payouts.length, status: epoch.status, epochs: shown.epochCount });
}

/** API3 */
async function serveFiles(world: ApiWorld, { evidence }: Notes): Promise<void> {
  const { api } = world;
  const { dataHash, policyHash, root } = await world.sample();
  const load = async (path: string, type: string, encoding: string) => {
    const response = await api.request(path, { headers: { "accept-encoding": encoding } });
    mustEqual(`the status of ${path}`, response.status, 200);
    checkHeaders(`GET ${path}`, response, { "cache-control": CACHE.forever, "content-type": type });
    return new Uint8Array(await response.arrayBuffer());
  };
  const text = "text/plain; charset=utf-8";
  const [ledger, packed, result, rules] = await Promise.all([
    load(`/v1/ledgers/${dataHash}`, text, "identity"), load(`/v1/ledgers/${dataHash}`, text, "gzip"),
    load(`/v1/ledgers/${dataHash}/result`, text, "gzip"), load(`/v1/policies/${policyHash}`, "application/json", "identity"),
  ]);
  mustEqual("the hash of the ledger", hashLedger(ledger), dataHash);
  mustEqual("the hash of the packed ledger", hashLedger(packed), dataHash);
  mustEqual("the hash of the rules", keccak256Hex(rules), policyHash);
  const computed = computeEpoch(ledger);
  mustEqual("the root of the ledger", computed.root, root);
  must(Buffer.from(result).equals(writeResult(computed)), "the published result is not what the ledger gives");

  mustEqual("the answer for an unknown ledger", await api.refusal(`/v1/ledgers/${NO_HASH}`), "LEDGER_NOT_FOUND");
  mustEqual("the answer for an unknown result", await api.refusal(`/v1/ledgers/${NO_HASH}/result`), "LEDGER_NOT_FOUND");
  mustEqual("the answer for unknown rules", await api.refusal(`/v1/policies/${NO_HASH}`), "NOT_FOUND");
  evidence({ dataHash, policyHash, root, ledgerBytes: ledger.length, resultBytes: result.length });
}

/** API4 */
async function explainErrors({ api }: ApiWorld, { evidence }: Notes): Promise<void> {
  const [list, short] = ["/v1/distributors", "0x1234"];
  const wanted: Record<string, [status: number, code: string]> = {
    "/v1/nothing": [404, "NOT_FOUND"],
    "/": [404, "NOT_FOUND"],
    [page(NO_CONTRACT)]: [404, "DISTRIBUTOR_NOT_FOUND"],
    [`${page(NO_CONTRACT)}/epochs`]: [404, "DISTRIBUTOR_NOT_FOUND"],
    [`${page(NO_CONTRACT)}/fundings`]: [404, "DISTRIBUTOR_NOT_FOUND"],
    [`${page(NO_CONTRACT)}/epochs/1`]: [404, "DISTRIBUTOR_NOT_FOUND"],
    [`${list}/${short}`]: [400, "BAD_REQUEST"],
    [`${page(NO_CONTRACT)}/epochs/0`]: [400, "BAD_REQUEST"],
    [`${page(NO_CONTRACT)}/epochs/one`]: [400, "BAD_REQUEST"],
    [`${list}?limit=0`]: [400, "BAD_REQUEST"],
    [`${list}?limit=101`]: [400, "BAD_REQUEST"],
    [`${list}?cursor=1`]: [400, "BAD_REQUEST"],
    [`${list}?sort=name`]: [400, "BAD_REQUEST"],
    [`${list}?asset=ETH`]: [400, "BAD_REQUEST"],
    [`/v1/accounts/${short}/payouts`]: [400, "BAD_REQUEST"],
    [`/v1/accounts/${NO_CONTRACT}/payouts?status=paid`]: [400, "BAD_REQUEST"],
    [`/v1/tokens/${short}/preflight`]: [400, "BAD_REQUEST"],
    [`/v1/ledgers/${short}`]: [400, "BAD_REQUEST"],
    [`/v1/policies/${short}`]: [400, "BAD_REQUEST"],
  };
  await Promise.all(Object.entries(wanted).map(async ([path, answer]) => {
    const response = await api.request(path);
    const { error } = errorResponse.parse(await response.json());
    mustEqual(`the answer to GET ${path}`, [response.status, error.code], answer);
    checkHeaders(`GET ${path}`, response, { "cache-control": CACHE.never, "content-type": "application/json", "x-request-id": error.requestId });
    must(error.message.length > 10 && !/select |insert |\bat \/|node_modules/i.test(error.message), `GET ${path} explains itself with "${error.message}"`);
  }));
  evidence({ paths: Object.keys(wanted).length });
}

/** API5 */
async function answerOtherSites({ api, webUrl }: ApiWorld, { evidence }: Notes): Promise<void> {
  const stranger = "https://example.org";
  const cors = async (path: string, method: string, headers: Record<string, string>) => {
    const { status, headers: got } = await api.request(path, { method, headers });
    const names = (name: string) => (got.get(name) ?? "").toLowerCase().split(",").map((part) => part.trim()).filter((part) => part !== "").sort();
    return { status, origin: got.get("access-control-allow-origin"), exposed: names("access-control-expose-headers"), allowed: names("access-control-allow-headers") };
  };
  const exposed = ["retry-after", "x-request-id"];
  for (const [path, status] of [["/v1/config", 200], ["/v1/nothing", 404]] as const) {
    mustEqual(`what another website may do with GET ${path}`, await cors(path, "GET", { origin: stranger }), { status, origin: "*", exposed, allowed: [] });
  }
  mustEqual("the answer to HEAD /v1/config", await cors("/v1/config", "HEAD", { origin: stranger }), { status: 200, origin: "*", exposed, allowed: [] });

  // A browser sends a POST with JSON only when this answer names the website that it is on.
  const question = { "access-control-request-method": "POST", "access-control-request-headers": "content-type" };
  const ours = await cors("/v1/policies", "OPTIONS", { ...question, origin: webUrl });
  mustEqual("what our website may send", { status: ours.status, origin: ours.origin, allowed: ours.allowed }, {
    status: 204, origin: webUrl, allowed: ["content-type"],
  });
  mustEqual("who else may send something", (await cors("/v1/policies", "OPTIONS", { ...question, origin: stranger })).origin, null);
  evidence({ mayWrite: webUrl });
}

/** API6 */
async function turnPages(world: ApiWorld, { evidence }: Notes): Promise<void> {
  const { api } = world;
  const { distributor, id, account } = await world.sample();
  const { owner } = await api.get(page(distributor), distributorResponse);
  const lists: { path: string; schema: z.ZodType<{ items: unknown[]; nextCursor: string | null }>; size: number; keyOf: (item: never) => unknown }[] = [
    ...["recent", "claimed"].map((sort) => ({
      path: `/v1/distributors?owner=${owner}&sort=${sort}`, schema: distributorsResponse, size: 1, keyOf: ({ address }: { address: string }) => address,
    })),
    { path: `${page(distributor)}/epochs/${id}/payouts?`, schema: payoutsResponse, size: 2, keyOf: (item: { account: string }) => item.account },
    {
      path: `/v1/accounts/${account}/payouts?`, schema: accountPayoutsResponse, size: 1,
      keyOf: (item: { distributor: string; epochId: number }) => `${item.distributor} ${item.epochId}`,
    },
  ];
  for (const { path, schema, size, keyOf } of lists) {
    const all = await api.get(`${path}&limit=100`, schema);
    const wanted = all.items.slice(0, 5 * size).map((item) => keyOf(item as never));
    const found: unknown[] = [];
    let cursor = "";
    while (found.length < wanted.length) {
      const { items, nextCursor } = await api.get(`${path}&limit=${size}${cursor}`, schema);
      found.push(...items.map((item) => keyOf(item as never)));
      if (found.length < all.items.length) cursor = `&cursor=${encodeURIComponent(present(nextCursor, `${path} ends after ${found.length} items`))}`;
      else mustEqual(`the cursor behind the last page of ${path}`, nextCursor, null);
    }
    mustEqual(`${path} in pages of ${size}`, found.slice(0, wanted.length), wanted);
  }
  evidence({ lists: lists.length });
}

/** API7 */
async function tellTheLaunch(world: ApiWorld, { evidence }: Notes): Promise<void> {
  const { api, config: { appEnv }, peerSecret, commit } = world;
  if (appEnv === "production") {
    mustEqual("the answer to a stranger who asks for the launch", await api.refusal("/v1/launch"), "NOT_FOUND");
  } else {
    const response = await api.request("/v1/launch");
    // Without an autopilot there is nothing to tell, for example on the workbench.
    if (response.status === 503) evidence({ launch: "not started" });
    else {
      const launch = await api.readAnswer("GET /v1/launch", response, launchResponse);
      mustEqual("the version of the launch", launch.commit, commit);
      evidence({ launch: launch.testnet.state, mainnet: launch.mainnet.state });
      if (!launch.gate.passed) mustEqual("the address for mainnet", launch.mainnet.address, null);
    }
  }

  const sign = (secret: string, path: string, now?: number) => ({ headers: { [SIGNATURE_HEADER]: signRequest(secret, { ...LAUNCH, path }, now) } });
  const tenMinutesAgo = Math.floor(Date.now() / 1_000) - 600;
  const refused: [string, Question][] = [
    ["nobody", {}], ["somebody with another secret", sign("0".repeat(64), LAUNCH.path)], ["a signature for another path", sign(peerSecret, "/v1/launch")],
    ["an old signature", sign(peerSecret, LAUNCH.path, tenMinutesAgo)],
  ];
  for (const [who, init] of refused) mustEqual(`the answer to ${who}`, await api.refusal(LAUNCH.path, init), "NOT_FOUND");
  if (appEnv === "rehearsal") {
    mustEqual("the answer in the rehearsal, which has no peer", await api.refusal(LAUNCH.path, sign(peerSecret, LAUNCH.path)), "NOT_FOUND");
    return;
  }
  const own = await api.readAnswer("the question of the other environment", await api.request(LAUNCH.path, sign(peerSecret, LAUNCH.path)), peerLaunchResponse);
  mustEqual("who answers", { env: own.env, commit: own.commit }, { env: appEnv, commit });
}

export const READS: readonly ApiScenario[] = [
  { id: "API1", title: "Describe the site, its services and its tokens as they are", environments: EVERYWHERE, run: describeSite },
  { id: "API2", title: "Tell the same about an epoch from every side", environments: EVERYWHERE, run: describeEpoch },
  { id: "API3", title: "Serve the files behind an epoch, byte for byte", environments: EVERYWHERE, run: serveFiles },
  { id: "API4", title: "Explain every mistake in a question", environments: EVERYWHERE, run: explainErrors },
  { id: "API5", title: "Let every website read and only ours write", environments: EVERYWHERE, run: answerOtherSites },
  { id: "API6", title: "Turn the pages of every list without a gap", environments: EVERYWHERE, run: turnPages },
  { id: "API7", title: "Tell how the launch is going only to those who may know", environments: EVERYWHERE, run: tellTheLaunch },
];
