// Measures RPC endpoints before Azara depends on them. See docs/10 section 4.
// Every endpoint is measured at the same time, so a run takes a little over the
// minute that the steady load needs.
import { firstBlockAtOrAfter } from "@azara/chain/blocks";
import { pacedHttp, PUBLIC_RPC_PACE } from "@azara/chain/clients";
import { BaseError, createPublicClient, erc20Abi, keccak256, parseAbiItem, stringToHex } from "viem";
import type { PublicClient } from "viem";
import type { Command } from "../command.ts";

type Hex = `0x${string}`;
type Token = { address: Hex; symbol: string; decimals: number };
type Network = { chainId: number; name: string; urls: string[]; multicall: Hex; tokens: Token[] };

const MULTICALL3: Hex = "0xcA11bde05977b3631167028862bE2a173976CA11";

/** Addresses from docs/10 section 1. This command is what confirms them. */
const NETWORKS: Network[] = [
  {
    chainId: 4663,
    name: "Robinhood Chain",
    urls: ["https://rpc.mainnet.chain.robinhood.com"],
    multicall: MULTICALL3,
    tokens: [
      { address: "0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73", symbol: "WETH", decimals: 18 },
      { address: "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168", symbol: "USDG", decimals: 6 },
    ],
  },
  {
    chainId: 46630,
    name: "Robinhood Chain Testnet",
    urls: ["https://rpc.testnet.chain.robinhood.com"],
    multicall: MULTICALL3,
    tokens: [{ address: "0x7943e237c7F95DA44E0301572D358911207852Fa", symbol: "WETH", decimals: 18 }],
  },
];

const TRANSFER = parseAbiItem("event Transfer(address indexed from, address indexed to, uint256 value)");
const DIRECTORY = "https://chainid.network/chains.json";
const LOAD_SECONDS = 60;

/**
 * Creation code that uses the newest opcodes our contracts are compiled to: it
 * stores 42 with TSTORE, loads it with TLOAD, copies it with MCOPY and returns it.
 */
const CANCUN_PROBE: Hex = "0x602a5f5d5f5c5f5260205f60205e60206020f3";

type Check = { name: string; ok: boolean; detail: string; ms: number };
type Report = { chainId: number; host: string; checks: Check[] };

/** A thousand blocks from 30 days ago as the first RPC in the list reports them. */
type History = { host: string; fromBlock: bigint; digest: Hex };

/** An error in one line, without the URL, which may hold an API key. */
function explain(error: unknown, url: string): string {
  const text = error instanceof BaseError ? error.details || error.shortMessage : String(error);
  return text.replaceAll(url, new URL(url).host).replace(/\s+/g, " ").trim().slice(0, 160);
}

/** Public endpoints that a chain directory lists, without those that need a key. */
async function discover(chainId: number): Promise<string[]> {
  try {
    const response = await fetch(DIRECTORY, { signal: AbortSignal.timeout(20_000) });
    const chains = (await response.json()) as { chainId: number; rpc: string[] }[];
    const listed = chains.find((chain) => chain.chainId === chainId)?.rpc ?? [];
    return listed.filter((url) => url.startsWith("https://") && !/[${}]/.test(url)).map((url) => url.replace(/\/$/, ""));
  } catch (error) {
    console.error(`the chain directory gave no answer: ${String(error)}`);
    return [];
  }
}

/** One hash over a block and the transfers after it, so that two RPCs can be compared. */
async function digestHistory(client: PublicClient, token: Hex, fromBlock: bigint): Promise<{ digest: Hex; logs: number }> {
  const [block, logs] = await Promise.all([
    client.getBlock({ blockNumber: fromBlock }),
    client.getLogs({ address: token, event: TRANSFER, fromBlock, toBlock: fromBlock + 999n }),
  ]);
  const rows = logs
    .map((log) => [log.blockHash, log.transactionHash, log.logIndex, ...log.topics, log.data].join())
    .sort();
  return { digest: keccak256(stringToHex([block.hash, ...rows].join("\n"))), logs: logs.length };
}

async function readHistory(network: Network): Promise<History | null> {
  const [url] = network.urls;
  const token = network.tokens[0]?.address;
  if (url === undefined || token === undefined) return null;
  const client: PublicClient = createPublicClient({ transport: pacedHttp(url, PUBLIC_RPC_PACE, { retryCount: 2 }) });
  const { timestamp } = await client.getBlock({ blockTag: "latest" });
  const fromBlock = await firstBlockAtOrAfter(client, timestamp - 30n * 86_400n);
  return { host: new URL(url).host, fromBlock, digest: (await digestHistory(client, token, fromBlock)).digest };
}

async function steadyLoad(client: PublicClient): Promise<string> {
  const latencies: number[] = [];
  const failures: unknown[] = [];
  const pending: Promise<void>[] = [];
  const count = PUBLIC_RPC_PACE * LOAD_SECONDS;
  const startedAt = performance.now();
  for (let i = 0; i < count; i++) {
    // The client spreads the requests itself, so each one's time counts from its turn.
    const turn = startedAt + (i * 1000) / PUBLIC_RPC_PACE;
    pending.push(
      client.getBlock({ blockTag: "latest" }).then(
        () => void latencies.push(performance.now() - turn),
        (error: unknown) => void failures.push(error),
      ),
    );
  }
  await Promise.all(pending);
  if (failures.length > 0) throw new Error(`${failures.length} of ${count} requests failed, first: ${String(failures[0])}`);
  latencies.sort((a, b) => a - b);
  const at = (share: number) => Math.round(latencies[Math.floor(latencies.length * share)] ?? 0);
  return `${count} requests, median ${at(0.5)} ms, 95% within ${at(0.95)} ms`;
}

async function measure(network: Network, url: string, history: History | null): Promise<Report | null> {
  const client: PublicClient = createPublicClient({ transport: pacedHttp(url, PUBLIC_RPC_PACE) });
  const report: Report = { chainId: network.chainId, host: new URL(url).host, checks: [] };
  const check = async (name: string, run: () => Promise<string>): Promise<void> => {
    const startedAt = performance.now();
    const outcome = await run().then(
      (detail) => ({ ok: true, detail }),
      (error: unknown) => ({ ok: false, detail: explain(error, url) }),
    );
    report.checks.push({ name, ...outcome, ms: Math.round(performance.now() - startedAt) });
  };

  const chainId = await client.getChainId().catch(() => null);
  if (chainId !== network.chainId) return null;
  const latest = await client.getBlock({ blockTag: "latest" });
  const busyToken = network.tokens[0]?.address ?? MULTICALL3;
  const countLogs = async (fromBlock: bigint, toBlock: bigint) => {
    const logs = await client.getLogs({ address: busyToken, event: TRANSFER, fromBlock, toBlock });
    return `${logs.length} logs`;
  };

  await check("block time", async () => {
    const earlier = await client.getBlock({ blockNumber: latest.number - 100_000n });
    return `${Number(latest.timestamp - earlier.timestamp) / 100} ms`;
  });
  await check("safe tag", async () => {
    const safe = await client.getBlock({ blockTag: "safe" });
    return `${latest.timestamp - safe.timestamp} s behind`;
  });
  for (const range of [1_000n, 10_000n, 100_000n]) {
    await check(`logs, ${range} blocks`, () => countLogs(latest.number - range + 1n, latest.number));
  }
  await check("logs, 30 days old", async () => {
    if (history === null) throw new Error("the first RPC gave no history to compare with");
    const { digest, logs } = await digestHistory(client, busyToken, history.fromBlock);
    if (digest !== history.digest) throw new Error(`differs from ${history.host}`);
    return `${logs} logs, same as ${history.host}`;
  });
  await check("call at a block 1 hour old", async () => {
    const blockNumber = await firstBlockAtOrAfter(client, latest.timestamp - 3_600n);
    await client.readContract({ abi: erc20Abi, address: busyToken, blockNumber, functionName: "totalSupply" });
    return "state available";
  });
  await check("TSTORE and MCOPY", async () => {
    const { data } = await client.call({ data: CANCUN_PROBE });
    if (data === undefined || BigInt(data) !== 42n) throw new Error(`the probe returned ${data ?? "nothing"}`);
    return "supported";
  });
  await check("Multicall3", async () => {
    const code = await client.getCode({ address: network.multicall });
    if (code === undefined) throw new Error("no code at this address");
    return `${(code.length - 2) / 2} bytes`;
  });
  for (const token of network.tokens) {
    await check(`${token.symbol} ${token.address}`, async () => {
      const read = { abi: erc20Abi, address: token.address } as const;
      const [code, symbol, name, decimals] = await Promise.all([
        client.getCode({ address: token.address }),
        client.readContract({ ...read, functionName: "symbol" }),
        client.readContract({ ...read, functionName: "name" }),
        client.readContract({ ...read, functionName: "decimals" }),
      ]);
      if (code === undefined) throw new Error("no code at this address");
      if (symbol !== token.symbol || decimals !== token.decimals) {
        throw new Error(`the contract says ${symbol} with ${decimals} decimals`);
      }
      return `${name}, ${symbol}, ${decimals} decimals`;
    });
  }
  // Last, so that nothing else adds to the measured rate.
  await check(`${PUBLIC_RPC_PACE} requests per second for ${LOAD_SECONDS} s`, () => steadyLoad(client));
  return report;
}

function toMarkdown(network: Network, reports: Report[]): string {
  const names = [...new Set(reports.flatMap(({ checks }) => checks.map(({ name }) => name)))];
  const cell = (report: Report, name: string) => {
    const found = report.checks.find((check) => check.name === name);
    return found === undefined ? "" : `${found.ok ? "yes" : "**no**"}: ${found.detail.replaceAll("|", "/")} (${found.ms} ms)`;
  };
  return [
    `### ${network.name} (${network.chainId})`,
    "",
    `| Check | ${reports.map(({ host }) => `\`${host}\``).join(" | ")} |`,
    `|---|${reports.map(() => "---|").join("")}`,
    ...names.map((name) => `| ${name} | ${reports.map((report) => cell(report, name)).join(" | ")} |`),
    "",
  ].join("\n");
}

/** Prints one table per network. Extra URLs come from RPC_CANDIDATES_<chainId>, separated by commas. */
const preflightRpc: Command = async () => {
  const tables = await Promise.all(
    NETWORKS.map(async (network) => {
      const extra = (process.env[`RPC_CANDIDATES_${network.chainId}`] ?? "").split(",").filter((url) => url !== "");
      const [listed, history] = await Promise.all([
        discover(network.chainId),
        readHistory(network).catch((error: unknown) => {
          console.error(`${network.name}: no history to compare with: ${explain(error, network.urls[0] ?? "")}`);
          return null;
        }),
      ]);
      // Several paths on one host are the same provider, so the first one is enough.
      const byHost = new Map([...extra, ...network.urls, ...listed].reverse().map((url) => [new URL(url).host, url]));
      const urls = [...byHost.values()].reverse();
      const reports = await Promise.all(
        urls.map((url) =>
          measure(network, url, history).catch((error: unknown) => {
            console.error(`${new URL(url).host}: ${explain(error, url)}`);
            return null;
          }),
        ),
      );
      const silent = urls.filter((_, i) => reports[i] === null).map((url) => new URL(url).host);
      if (silent.length > 0) console.error(`${network.name}: no usable answer from ${silent.join(", ")}`);
      return toMarkdown(network, reports.filter((report) => report !== null));
    }),
  );
  console.log(tables.join("\n"));
  return true;
};

export default preflightRpc;
