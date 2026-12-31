// Only for checks on the workbench: this server makes up every answer. Nothing bundles or deploys it.
//
// It plays the API of docs/07 with data in the shape of @azara/protocol/api, and the public RPC at
// /rpc. fixture-api.test.ts checks every answer against the schemas. Transactions and posts change its
// data, and a post to /reset takes everything back.
//
//   node apps/web/test/fixture-api.mjs --port 4010 --scenario live
//
//   live      distributors, epochs and payouts in every state there is
//   notice    like live, with a notice on every page
//   empty     the contracts exist, but nobody has created a distributor. A service is late, and the launch
//             waits for mainnet funds
//   waiting   the contracts don't exist yet
//   closed    production before its opening
//   mismatch  like live, but the API belongs to another factory than the site, and services have trouble
//   down      the API doesn't answer, the RPC does
//   launch-…  like empty, but with everything working. fixture-launch.mjs has the launch of every scenario
import { createServer } from "node:http";
import { parseArgs } from "node:util";
import { canonicalizePolicy, computeEpoch, hashPolicy, MAX_EXCLUDED, MAX_SHARES, writeResult } from "@azara/protocol";
import allLimits from "../../../contracts/limits.json" with { type: "json" };
import engine from "../../../engine/verdict.json" with { type: "json" };
import { publishPolicy, saveProfile } from "./fixture-changes.mjs";
import { LAUNCH_SCENARIOS, launchOf } from "./fixture-launch.mjs";
import { answerRpc } from "./fixture-rpc.mjs";
import { address, blockAt, CHAIN_ID, createWorld, ETH, FACTORY, hash, OPERATORS, preflight, USDG, WETH } from "./fixture-world.mjs";

export { PENNILESS, UNUSABLE_TOKENS, VISITOR } from "./fixture-world.mjs";

export const SCENARIOS = ["live", "notice", "empty", "waiting", "closed", "mismatch", "down", ...LAUNCH_SCENARIOS];

const HOUR = 3_600;
const DAY = 24 * HOUR;
const EXPLORER = "https://explorer.testnet.chain.robinhood.com";
const COMMIT = "3f0c1d5e7a9b2468ace013579bdf02468ace1357";
const ASSETS = [{ ...ETH, maxPool: "2000000000000000000" }, { ...WETH, maxPool: "2000000000000000000" }, { ...USDG, maxPool: "5000000000" }];

class Refusal extends Error {
  constructor(status, code, reason) {
    super(code);
    Object.assign(this, { status, code, reason });
  }
}
const missing = (code) => new Refusal(404, code);

const NOTICE = {
  text: "The publisher proposed a wrong epoch for one distributor today, and the attester cancelled it. Nobody could claim it. "
    + "Until we know the cause, no new epochs are proposed. Epochs that are already open are not affected.",
  since: 1_798_000_000,
};

function configOf(scenario) {
  const contractsReady = !["waiting", "closed"].includes(scenario);
  const env = scenario === "closed" ? "production" : "staging";
  return {
    env, chainId: CHAIN_ID,
    factory: scenario === "mismatch" ? address("another factory") : FACTORY, contractsReady,
    siteOpen: scenario !== "closed", notice: scenario === "notice" ? NOTICE : null, explorerUrl: EXPLORER, operators: contractsReady ? OPERATORS : null,
    assets: ASSETS, periods: [DAY, 7 * DAY, 14 * DAY, 30 * DAY],
    limits: {
      ...allLimits[env], startRange: 31 * DAY, maxShares: MAX_SHARES, maxExcluded: MAX_EXCLUDED, maxTransfers: 500_000, maxRecipients: 100_000,
    },
    version: "1.0.0", commit: COMMIT,
  };
}

/** One page of a list. The cursor is the position of the next item. */
function pageOf(items, query, asOf) {
  const limit = Math.min(Number(query.get("limit") ?? 25), 100);
  const from = Number(query.get("cursor") ?? 0);
  const next = from + limit;
  return { items: items.slice(from, next), nextCursor: next < items.length ? String(next) : null, ...asOf };
}

function summaryOf({ of, epochs }) {
  const last = epochs.at(-1)?.summary;
  // New rules may count for the running period already, before the contract has noted them.
  const { recipients } = (of.pendingPolicy?.effectiveAt ?? Infinity) <= (of.nextEpoch?.periodStart ?? 0) ? of.pendingPolicy : of;
  return {
    address: of.address, name: of.profile?.name ?? null, asset: of.asset, recipients, claimed: of.totals.claimed,
    lastEpoch: last === undefined ? null : { id: last.id, status: last.status, periodEnd: last.periodEnd },
    nextPeriodEnd: of.nextEpoch?.periodEnd ?? null, createdAt: of.createdAt,
  };
}

/** The directory and the statistics leave out assets that Azara didn't check. */
const isListed = ({ of }) => ASSETS.some((asset) => asset.address === of.asset.address);

function listDistributors(entries, query) {
  const text = (query.get("q") ?? "").toLowerCase();
  const [asset, owner] = [query.get("asset"), query.get("owner")];
  const isFound = ({ of }) =>
    [of.profile?.name, of.asset.symbol, of.recipients.token?.symbol].some((name) => name?.toLowerCase().includes(text)) ||
    [of.address, of.owner, of.recipients.token?.address].some((at) => at?.startsWith(text));
  const byAmount = (a, b) => (BigInt(b.claimed) > BigInt(a.claimed) ? 1 : -1);
  return entries
    .filter((entry) => (owner === null ? isListed(entry) : entry.of.owner === owner))
    .filter((entry) => (asset === null || entry.of.asset.address === asset) && isFound(entry))
    .map(summaryOf)
    .sort(query.get("sort") === "claimed" ? byAmount : (a, b) => b.createdAt - a.createdAt);
}

function statsOf(entries) {
  const opened = entries.flatMap(({ epochs }) => epochs).filter(({ summary }) => ["open", "ended", "closed"].includes(summary.status));
  const claimed = new Map();
  for (const { detail } of opened) {
    const sum = claimed.get(detail.asset.address)?.amount ?? 0n;
    claimed.set(detail.asset.address, { asset: detail.asset, amount: sum + BigInt(detail.claimed) });
  }
  const latest = entries[0]?.epochs.findLast(({ summary }) => summary.status === "open")?.detail;
  return {
    distributors: entries.length, epochsOpened: opened.length,
    claimed: [...claimed.values()].map(({ asset, amount }) => ({ asset, amount: String(amount) })),
    latestOpenEpoch: latest === undefined ? null : { distributor: latest.distributor, epochId: latest.id, claimableAt: latest.claimableAt },
  };
}

function payoutsOf(entries, account) {
  const statusOf = ({ status }, claim) =>
    ({ review: "upcoming", open: claim === null ? "claimable" : "claimed" })[status] ?? (claim === null ? "expired" : "claimed");
  return entries.flatMap(({ epochs }) =>
    epochs
      .filter(({ summary }) => ["review", "open", "ended", "closed"].includes(summary.status))
      .flatMap(({ detail, payouts, proof }) => {
        const payout = payouts.find((item) => item.account === account);
        if (payout === undefined) return [];
        const status = statusOf(detail, payout.claim);
        return [{
          distributor: detail.distributor, distributorName: detail.distributorName, asset: detail.asset, epochId: detail.id, status,
          amount: payout.amount, claimableAt: detail.claimableAt, expiresAt: detail.expiresAt,
          proof: status === "claimable" ? proof(payout.treeIndex) : null, claim: payout.claim,
        }];
      }),
  ).reverse();
}

function fundingsOf({ of }, now) {
  if (of.totals.received === "0") return [];
  return Array.from({ length: 30 }, (_, index) => {
    const splitter = index % 3 === 1 ? of.splitters[0] : undefined;
    const at = now - index * 9 * HOUR;
    return {
      txHash: hash(`funding ${of.address} ${index}`), logIndex: index, from: address(`payer ${index % 4}`),
      amount: String((BigInt(index + 1) * 10n ** BigInt(of.asset.decimals)) / 7n + 1n),
      splitter: splitter === undefined ? null : { address: splitter.address, shareBps: splitter.shareBps },
      blockNumber: String(blockAt(at)), at,
    };
  });
}

/** What the status says once the attester's engine has a proof. See docs/05 section 7. */
const PROVED_ENGINE = {
  ...engine, level: "rattle-proved", rattleCommit: COMMIT, provedAt: "2026-12-20T12:00:00Z",
  properties: engine.properties.map((property) => ({ ...property, status: property.id === "P6" ? "tested" : "proved" })),
};

/** And once somebody has installed an engine of which only the hash is known. */
const FOREIGN_ENGINE = {
  level: "unknown", engineSha256: "ef".repeat(32), sourceCommit: "unknown", rattleCommit: null, axioms: [], provedAt: null, properties: [],
};

function statusOfSystem(scenario, entries, now) {
  const isWaiting = scenario === "waiting" || scenario === "closed";
  const hasTrouble = scenario === "mismatch";
  const service = (name) => ({ name, state: isWaiting && name !== "api" ? "waiting" : "ok", lastSeen: now - 12, version: COMMIT });
  const services = ["api", "indexer", "publisher", "attester"].map(service);
  if (scenario === "empty") Object.assign(services[2], { state: "delayed", lastSeen: now - 240 });
  if (hasTrouble) {
    Object.assign(services[1], { state: "delayed" });
    Object.assign(services[3], { state: "down", lastSeen: 0, version: "" }); // it has never reported
  }
  return {
    overall: hasTrouble ? "down" : scenario === "empty" ? "delayed" : "operational", contractsReady: !isWaiting, chainId: CHAIN_ID,
    latestBlock: String(blockAt(now)), safeBlock: String(blockAt(now - 900)), services,
    indexerLagSeconds: hasTrouble ? 640 : 4, heldEpochs: entries.filter(({ of }) => of.hold !== null).length, attesterRpcIndependent: !hasTrouble,
    engine: scenario === "empty" ? PROVED_ENGINE : hasTrouble ? FOREIGN_ENGINE : engine,
    metrics: entries.length === 0
      ? { recomputeMatches: 0, recomputeChecks: 0, onTimeEpochs: 0, totalEpochs: 0 }
      : { recomputeMatches: 52, recomputeChecks: 53, onTimeEpochs: 50, totalEpochs: 53 },
  };
}

/** What a list of endpoints shows of the real document. */
const ENDPOINTS = [
  ["get", "/v1/config", "Site", "Settings of this environment"],
  ["get", "/v1/stats", "Site", "Totals of all public distributors"],
  ["get", "/v1/status", "Site", "How the system is doing"],
  ["get", "/v1/launch", "Site", "The way to mainnet"],
  ["get", "/v1/distributors", "Distributors", "The public directory"],
  ["get", "/v1/distributors/{address}", "Distributors", "One distributor"],
  ["get", "/v1/distributors/{address}/fundings", "Distributors", "Funds that came in"],
  ["post", "/v1/distributors/{address}/profile", "Distributors", "Name a distributor"],
  ["post", "/v1/distributors/{address}/retry", "Distributors", "Propose a stopped period again"],
  ["get", "/v1/distributors/{address}/epochs", "Epochs", "The history of a distributor"],
  ["get", "/v1/distributors/{address}/epochs/{id}", "Epochs", "One epoch"],
  ["get", "/v1/distributors/{address}/epochs/{id}/payouts", "Epochs", "What an epoch pays to whom"],
  ["get", "/v1/distributors/{address}/epochs/{id}/proof/{account}", "Epochs", "The proof for one payout"],
  ["get", "/v1/accounts/{address}/payouts", "Accounts", "All payouts of an address"],
  ["get", "/v1/ledgers/{dataHash}", "Files", "The ledger of an epoch"],
  ["get", "/v1/ledgers/{dataHash}/result", "Files", "What was computed from a ledger"],
  ["get", "/v1/policies/{hash}", "Files", "The rules behind a hash"],
  ["post", "/v1/policies", "Files", "Hand in the rules behind a hash"],
  ["get", "/v1/tokens/{address}/preflight", "Tokens", "Whether a token's holders can be paid"],
];

function openapi() {
  const paths = {};
  for (const [method, path, tag, summary] of ENDPOINTS) paths[path] = { ...paths[path], [method]: { summary, tags: [tag] } };
  return { openapi: "3.1.0", info: { title: "Azara API", version: "1.0.0" }, paths };
}

/** The time in a signature, checked as services/api/src/signatures.ts does it. */
function checkDeadline({ deadline }) {
  const ahead = deadline - Date.now() / 1_000;
  if (ahead < 0 || ahead > 660) throw new Refusal(403, "SIGNATURE_EXPIRED");
}

const ADDRESS = "(0x[0-9a-f]{40})";
const HASH = "(0x[0-9a-f]{64})";

function createRoutes(scenario, world, chainAhead = 0) {
  const { entries } = world;
  const now = () => Math.floor(Date.now() / 1_000);
  const asOf = () => ({ asOfBlock: String(blockAt(now() - 900)), asOfTime: now() - 900 + chainAhead });
  const entryOf = (at) => entries.find(({ of }) => of.address === at) ?? raise(missing("DISTRIBUTOR_NOT_FOUND"));
  const epochOf = (at, id) => entryOf(at).epochs.find(({ summary }) => summary.id === Number(id)) ?? raise(missing("EPOCH_NOT_FOUND"));
  const ledgerOf = (dataHash) =>
    entries.flatMap(({ epochs }) => epochs).find(({ detail, ledger }) => detail.dataHash === dataHash && ledger !== null) ?? raise(missing("LEDGER_NOT_FOUND"));
  const policyAt = (policyHash) =>
    [...entries.flatMap(({ of }) => [of, of.pendingPolicy]), ...world.policies.values()].map((rules) => rules?.policy ?? null)
      .find((policy) => policy !== null && hashPolicy(policy) === policyHash) ?? raise(missing("NOT_FOUND"));

  return [
    ["GET", "/config", () => configOf(scenario)],
    ["GET", "/stats", () => ({ ...statsOf(entries.filter(isListed)), ...asOf() })],
    ["GET", "/status", () => statusOfSystem(scenario, entries, now())],
    ["GET", "/launch", () => (scenario === "closed" ? raise(missing("NOT_FOUND")) : launchOf(scenario === "notice" ? "live" : scenario, now(), COMMIT))],
    ["GET", "/distributors", (query) => pageOf(listDistributors(entries, query), query, asOf())],
    ["GET", `/distributors/${ADDRESS}`, (_query, at) => ({ ...entryOf(at).of, ...asOf() })],
    ["GET", `/distributors/${ADDRESS}/fundings`, (query, at) => pageOf(fundingsOf(entryOf(at), now()), query, asOf())],
    ["GET", `/distributors/${ADDRESS}/epochs`, (query, at) =>
      pageOf(entryOf(at).epochs.map(({ summary }) => summary).reverse(), query, asOf())],
    ["GET", `/distributors/${ADDRESS}/epochs/(\\d+)`, (_query, at, id) => ({ ...epochOf(at, id).detail, ...asOf() })],
    ["GET", `/distributors/${ADDRESS}/epochs/(\\d+)/payouts`, (query, at, id) => {
      const account = query.get("account");
      return pageOf(epochOf(at, id).payouts.filter((payout) => account === null || payout.account === account), query, asOf());
    }],
    ["GET", `/distributors/${ADDRESS}/epochs/(\\d+)/proof/${ADDRESS}`, (_query, at, id, account) => {
      const { payouts, proof, ledger } = epochOf(at, id);
      const payout = payouts.find((item) => item.account === account) ?? raise(missing(ledger === null ? "LEDGER_NOT_FOUND" : "PAYOUT_NOT_FOUND"));
      return { account, amount: payout.amount, proof: proof(payout.treeIndex) };
    }],
    ["GET", `/accounts/${ADDRESS}/payouts`, (query, account) => {
      const status = query.get("status");
      return pageOf(payoutsOf(entries, account).filter((payout) => status === null || payout.status === status), query, asOf());
    }],
    ["GET", `/ledgers/${HASH}`, (_query, dataHash) => Buffer.from(ledgerOf(dataHash).ledger)],
    ["GET", `/ledgers/${HASH}/result`, (_query, dataHash) => Buffer.from(writeResult(computeEpoch(ledgerOf(dataHash).ledger)))],
    ["GET", "/openapi\\.json", openapi],
    ["GET", `/policies/${HASH}`, (_query, policyHash) => Buffer.from(canonicalizePolicy(policyAt(policyHash)))],
    ["GET", `/tokens/${ADDRESS}/preflight`, (_query, token) => ({ ...preflight(token, world), ...asOf() })],
    ["POST", "/policies", (_query, body) => publishPolicy(world, body)],
    ["POST", `/distributors/${ADDRESS}/profile`, (_query, at, body) => {
      checkDeadline(body);
      return saveProfile(entryOf(at).of, body) ? { ok: true } : raise(new Refusal(403, "SIGNATURE_EXPIRED"));
    }],
    ["POST", `/distributors/${ADDRESS}/retry`, (_query, at, body) => {
      const { of } = entryOf(at);
      checkDeadline(body);
      if (of.hold?.code !== "CANCELLED_BY_ISSUER") throw new Refusal(409, "RETRY_NOT_ALLOWED");
      of.hold = null;
      return { ok: true };
    }],
  ].map(([method, path, reply]) => ({ method, path: new RegExp(`^/v1${path}$`), reply }));
}

function raise(error) {
  throw error;
}

async function readBody(request) {
  let text = "";
  for await (const chunk of request) text += chunk;
  return text === "" ? undefined : JSON.parse(text);
}

let lastWorld = { at: 0, world: null };

/** It takes seconds to make, and never changes. */
function worldAt(at) {
  if (lastWorld.at !== at) lastWorld = { at, world: createWorld(at) };
  return lastWorld.world;
}

/** Transactions and posts change a copy, so that everybody starts with the same world. */
function copyOf({ entries, ...rest }, scenario) {
  const hasDistributors = ["live", "notice", "mismatch", "down"].includes(scenario);
  return {
    ...rest, policies: new Map(), balances: new Map(), released: new Set(), withdrawn: new Map(),
    entries: hasDistributors ? entries.map(({ of, epochs }) => ({
      of: structuredClone(of), epochs: epochs.map(({ proof, ledger, ...data }) => ({ ...structuredClone(data), proof, ledger })),
    })) : [],
  };
}

/** Listens on a free port when `port` is 0. */
export async function startFixture({ port = 0, scenario = "live" } = {}) {
  if (!SCENARIOS.includes(scenario)) throw new Error(`there is no scenario ${scenario}`);
  const minute = Math.floor(Date.now() / 60_000) * 60;
  // The last epochs closed at midnight UTC. Until they have been proposed and checked, it is five past.
  const original = worldAt(Math.max(minute, minute - (minute % DAY) + 300));
  let world = copyOf(original, scenario);
  let routes = createRoutes(scenario, world);

  const server = createServer(async (request, response) => {
    const url = new URL(request.url, "http://fixture");
    const send = (status, body) => {
      const isRaw = Buffer.isBuffer(body);
      response.writeHead(status, {
        "access-control-allow-origin": "*", "access-control-allow-headers": "content-type",
        "content-type": isRaw ? "text/plain; charset=utf-8" : "application/json",
      });
      response.end(isRaw ? body : JSON.stringify(body));
    };
    try {
      if (request.method === "OPTIONS") return send(204, {});
      const body = request.method === "POST" ? await readBody(request) : undefined;
      if (url.pathname === "/rpc") return send(200, answerRpc(body, world));
      if (url.pathname === "/reset") {
        world = copyOf(original, scenario);
        // The chain of a rehearsal runs ahead of the day: /reset?ahead=3600
        routes = createRoutes(scenario, world, Number(url.searchParams.get("ahead") ?? 0));
        return send(200, {});
      }
      if (scenario === "down") return request.socket.destroy();
      const route = routes.find(({ method, path }) => method === request.method && path.test(url.pathname)) ?? raise(missing("NOT_FOUND"));
      const parts = route.path.exec(url.pathname).slice(1);
      return send(200, route.reply(url.searchParams, ...parts, body));
    } catch (error) {
      const { status = 400, code = "BAD_REQUEST", reason } = error;
      const known = error instanceof Refusal ? code : "BAD_REQUEST";
      return send(status, { error: { code: known, message: String(error.message), ...(reason ? { reason } : {}), requestId: "req_fixture" } });
    }
  });
  await new Promise((resolve) => server.listen(port, resolve));
  return {
    url: `http://localhost:${server.address().port}`,
    close: () => new Promise((resolve) => {
      server.closeAllConnections();
      server.close(resolve);
    }),
  };
}

if (import.meta.filename === process.argv[1]) {
  const { values } = parseArgs({ options: { port: { type: "string", default: "4010" }, scenario: { type: "string", default: "live" } } });
  const { url } = await startFixture({ port: Number(values.port), scenario: values.scenario });
  console.log(`fixture ${values.scenario} at ${url}`);
}
