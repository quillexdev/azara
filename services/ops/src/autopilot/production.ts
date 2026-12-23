// The part of the gate that only production can answer for: its connections, its assets and its
// limits. Production checks itself and tells staging, which shows the result.
import { createReader } from "@azara/chain/clients";
import type { Asset } from "@azara/chain/config";
import { ZERO_ADDRESS } from "@azara/protocol";
import { erc20Abi } from "viem";
import type { PublicClient } from "viem";
import { z } from "zod";
import type { Ops } from "./context.ts";
import type { Finding } from "./gate.ts";
import { readBeats, whyNotAlive } from "./services.ts";

/** docs/13 section 5, in the smallest units. StagingUSD stands in for USDG on the test network. */
const LIMITS: Record<string, bigint> = {
  ETH: 2n * 10n ** 18n, WETH: 2n * 10n ** 18n, USDG: 5_000n * 10n ** 6n, StagingUSD: 5_000n * 10n ** 6n,
};
const PRODUCTION_ASSETS = ["ETH", "WETH", "USDG"];
/** The next release would replace what somebody sets in Railway itself. */
const ADD_AN_RPC = "Mainnet needs a second RPC from another provider. Put its address into owner.env as RPC_URL_SECONDARY.";

const LATEST_BLOCK_SECONDS = 120;
/** So far back, every server behind an RPC has the block, and it no longer changes. */
const SETTLED_BLOCKS = 300n;
const COMPARED_BLOCKS = 1_000n;

const failed = (detail: string): Finding => ({ passed: false, detail });
const passed = (detail: string): Finding => ({ passed: true, detail });
const hostOf = (url: string) => new URL(url).host;

/** One client for each URL, because each has to be right on its own. */
function openEach({ config }: Ops, urls: readonly string[]): { host: string; client: PublicClient }[] {
  const { chainId, requestsPerSecond } = config;
  return urls.map((url) => ({ host: hostOf(url), client: createReader({ chainId, urls: [url], requestsPerSecond }) }));
}

/** The attester has to look at the chain through somebody else than the publisher. */
export async function checkRpcs(ops: Ops): Promise<Finding> {
  const { env: { RPC_URLS_A: first, RPC_URLS_B: second }, config, db, commit } = ops;
  const known = first.map(hostOf);
  if (second.length === 0 || second.some((url) => known.includes(hostOf(url)))) return failed(ADD_AN_RPC);
  const beats = await readBeats(db);
  const problem = whyNotAlive(beats, "attester", commit);
  if (problem !== null) return failed(`Not checked yet, because ${problem}.`);
  if (beats.get("attester")?.detail.rpcIndependent !== true) {
    return failed("The attester shares an RPC provider with the publisher. Put one from another provider into owner.env as RPC_URL_SECONDARY.");
  }

  const rpcs = openEach(ops, [...first, ...second]);
  const heads: bigint[] = [];
  for (const { host, client } of rpcs) {
    const [chainId, { number, timestamp }] = await Promise.all([client.getChainId(), client.getBlock({ blockTag: "latest" })]);
    if (chainId !== config.chainId) return failed(`${host} is on chain ${chainId}.`);
    const age = Math.floor(Date.now() / 1_000) - Number(timestamp);
    if (age > LATEST_BLOCK_SECONDS) return failed(`${host} is ${age} seconds behind.`);
    heads.push(number);
  }

  // Both have to tell the same about the recent past, down to every single event of a busy token.
  const lowest = heads.reduce((least, head) => (head < least ? head : least));
  const toBlock = lowest > SETTLED_BLOCKS ? lowest - SETTLED_BLOCKS : 0n;
  const fromBlock = toBlock > COMPARED_BLOCKS ? toBlock - COMPARED_BLOCKS : 0n;
  const token = config.assets.find(({ symbol }) => symbol === "WETH");
  if (token === undefined) return failed("SUPPORTED_ASSETS has no WETH, whose events are compared.");
  const answers = await Promise.all(rpcs.map(async ({ client }) => {
    const [{ hash }, logs] = await Promise.all([
      client.getBlock({ blockNumber: toBlock }), client.getLogs({ address: token.address, fromBlock, toBlock }),
    ]);
    const events = logs.map(({ blockHash, transactionHash, logIndex, topics, data }) => [blockHash, transactionHash, logIndex, ...topics, data].join());
    return { events: events.length, all: [hash, ...events.sort()].join() };
  }));
  const [one] = answers;
  if (one === undefined || answers.some(({ all }) => all !== one.all)) return failed(`The RPCs don't agree on the events up to block ${toBlock}.`);
  return passed(`${rpcs.map(({ host }) => host).join(" and ")} agree on block ${toBlock} and on ${one.events} WETH events up to it.`);
}

/** Symbols and decimals come from the contracts themselves, through every RPC. */
export async function checkAssets(ops: Ops): Promise<Finding> {
  const { env, config } = ops;
  const symbols = config.assets.map(({ symbol }) => symbol);
  if (config.appEnv === "production" && [...symbols].sort().join() !== [...PRODUCTION_ASSETS].sort().join()) {
    return failed(`SUPPORTED_ASSETS has to be ${PRODUCTION_ASSETS.join(",")}.`);
  }
  const tokens = config.assets.filter(({ address }) => address !== ZERO_ADDRESS);
  const checks = openEach(ops, [...env.RPC_URLS_A, ...env.RPC_URLS_B]).flatMap(({ client }) => tokens.map((token) => compare(client, token)));
  const problem = (await Promise.all(checks)).find((answer) => answer !== null);
  if (problem !== undefined) return failed(problem);
  const names = tokens.map(({ symbol, address, decimals }) => `${symbol} is ${address} with ${decimals} decimals`);
  return passed(`Chain ${config.chainId} pays with ETH. ${names.join(". ")}.`);
}

/** What is wrong with a token. Null when it is what the settings say. */
async function compare(client: PublicClient, { address, symbol, decimals }: Asset): Promise<string | null> {
  if ((await client.getCode({ address })) === undefined) return `There is no contract for ${symbol} at ${address}.`;
  const [foundSymbol, foundDecimals] = await Promise.all([
    client.readContract({ abi: erc20Abi, address, functionName: "symbol" }),
    client.readContract({ abi: erc20Abi, address, functionName: "decimals" }),
  ]);
  return foundSymbol === symbol && foundDecimals === decimals ? null : `${address} calls itself ${foundSymbol} with ${foundDecimals} decimals.`;
}

const reported = z.record(z.string(), z.string().regex(/^\d+$/).transform(BigInt));

/** The publisher cuts an epoch down to its limit, and the attester refuses more than its own. */
export async function checkLimits({ db, commit, config }: Ops): Promise<Finding> {
  const beats = await readBeats(db);
  for (const name of ["publisher", "attester"]) {
    const problem = whyNotAlive(beats, name, commit);
    if (problem !== null) return failed(`Not checked yet, because ${problem}.`);
    const limits = reported.safeParse(beats.get(name)?.detail.maxPools);
    if (!limits.success) return failed(`The ${name} has not said which limits it uses.`);
    for (const { symbol } of config.assets) {
      const limit = limits.data[symbol];
      const highest = LIMITS[symbol];
      if (limit === undefined || highest === undefined || limit > highest) return failed(`The ${name} has no limit for ${symbol}, or one that is too high.`);
    }
  }
  return passed("The publisher pays out at most 2 ETH, 2 WETH or 5,000 USDG in one epoch, and the attester refuses more.");
}
