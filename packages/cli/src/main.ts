// Recomputes a payout without trusting Azara's website or API. It reads the root
// from the chain through an RPC of your choice.
import { readFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { gunzipSync } from "node:zlib";
import { firstBlockAtOrAfter } from "@azara/chain/blocks";
import { AzaraError, computeEpoch, hashLedger, isAddress, proofFor, readLedgerHeader, writeResult } from "@azara/protocol";
import type { Address } from "@azara/protocol";
import { distributorAbi, EPOCH_STATUSES } from "@azara/protocol/abi";
import type { EpochStatus } from "@azara/protocol/abi";
import { createPublicClient, http } from "viem";
import type { PublicClient } from "viem";

const USAGE = `Usage:
  azara verify --distributor <address> --epoch <id> --rpc <url> [--ledger <file>]
      Read the root from the chain, recompute the epoch from its ledger, and compare.
  azara result --ledger <file>
      Print the full result of a ledger as azara-result,1.
  azara proof --ledger <file> --account <address>
      Print the amount and the proof to paste into claim() on a block explorer.

Run it from a clone of the repository: node packages/cli/src/main.ts <command>`;

const MAX_LEDGER_BYTES = 130 * 1024 * 1024;

/** A match says that the payouts follow from the ledger. Whether anybody can claim them is something else. */
const NOTES: Partial<Record<EpochStatus, string>> = {
  Proposed: "The attester hasn't confirmed this epoch yet.",
  Stale: "The attester didn't confirm this epoch in time, so nobody can claim from it.",
  Review: "The issuer can still stop this epoch.",
  Cancelled: "This epoch was cancelled, so nobody can claim from it.",
};

class UsageError extends Error {}

function required(value: string | undefined, name: string): string {
  if (value === undefined || value === "") throw new UsageError(`--${name} is missing`);
  return value;
}

function toAddress(value: string, name: string): Address {
  const address = value.toLowerCase();
  if (!isAddress(address)) throw new UsageError(`--${name} is not an address`);
  return address;
}

/** Ledgers are often saved as they were sent, so a gzip file works as well. */
function unpack(bytes: Uint8Array): Uint8Array {
  const zipped = bytes[0] === 0x1f && bytes[1] === 0x8b;
  return zipped ? new Uint8Array(gunzipSync(bytes, { maxOutputLength: MAX_LEDGER_BYTES })) : bytes;
}

async function readLedgerFile(file: string): Promise<Uint8Array> {
  return unpack(new Uint8Array(await readFile(file)));
}

/** Finds where the ledger was published. Only the blocks of the proposal's own second are searched. */
async function findDataUri(client: PublicClient, address: Address, epochId: bigint, proposedAt: bigint): Promise<string> {
  const fromBlock = await firstBlockAtOrAfter(client, proposedAt);
  const next = await firstBlockAtOrAfter(client, proposedAt + 1n).catch(() => undefined);
  const events = await client.getContractEvents({
    abi: distributorAbi,
    address,
    args: { epochId },
    eventName: "EpochContext",
    fromBlock,
    toBlock: next === undefined ? "latest" : next - 1n,
    strict: true,
  });
  const uri = events.at(-1)?.args.dataURI;
  if (uri === undefined) throw new Error("the RPC did not return the event that names the ledger, so pass --ledger");
  return uri;
}

async function download(uri: string): Promise<Uint8Array> {
  if (!/^https?:\/\//.test(uri)) throw new Error(`the ledger is published at ${uri}, so download it and pass --ledger`);
  const response = await fetch(uri, { signal: AbortSignal.timeout(120_000) });
  if (!response.ok) throw new Error(`${uri} answered with status ${response.status}, so pass --ledger`);
  return unpack(new Uint8Array(await response.arrayBuffer()));
}

async function verify(options: { distributor: string; epoch: string; rpc: string; ledger: string | undefined }): Promise<boolean> {
  const address = toAddress(options.distributor, "distributor");
  if (!/^[1-9][0-9]{0,18}$/.test(options.epoch)) throw new UsageError("--epoch is not a number");
  const epochId = BigInt(options.epoch);
  const client = createPublicClient({ transport: http(options.rpc, { timeout: 30_000 }) });

  const chainId = await client.getChainId();
  const [onChain, statusCode] = await Promise.all([
    client.readContract({ abi: distributorAbi, address, functionName: "epoch", args: [epochId] }),
    client.readContract({ abi: distributorAbi, address, functionName: "statusOf", args: [epochId] }),
  ]);
  const status = EPOCH_STATUSES[statusCode] ?? "None";
  if (onChain.stored === 0) throw new Error(`epoch ${epochId} does not exist on ${address}`);

  const uri = options.ledger === undefined ? await findDataUri(client, address, epochId, onChain.proposedAt) : "";
  const ledger = options.ledger === undefined ? await download(uri) : await readLedgerFile(options.ledger);
  // The publisher writes the address freely, but the hash is what the attester has confirmed.
  if (options.ledger === undefined && hashLedger(ledger) !== onChain.dataHash) {
    throw new Error(`the file at ${uri} is not the ledger of this epoch, so find it elsewhere and pass --ledger`);
  }
  const header = readLedgerHeader(ledger);
  const result = computeEpoch(ledger);

  const rows: [string, string, string][] = [
    ["Ledger hash", onChain.dataHash, hashLedger(ledger)],
    ["Root", onChain.root, result.root],
    ["Total", String(onChain.total), String(result.total)],
    ["Chain", String(chainId), String(header.chainId)],
    ["Distributor", address, header.distributor],
    ["Epoch", String(epochId), String(header.epochId)],
    ["Policy hash", onChain.policyHash, header.policyHash],
    ["Period start", String(onChain.periodStart), String(header.periodStart)],
    ["Period end", String(onChain.periodEnd), String(header.periodEnd)],
  ];
  for (const [name, chain, computed] of rows) {
    console.log(`${chain === computed ? "ok      " : "DIFFERS "} ${name.padEnd(13)} chain ${chain}`);
    if (chain !== computed) console.log(`${" ".repeat(23)}ledger ${computed}`);
  }
  console.log(`${" ".repeat(9)}${"Status".padEnd(13)} chain ${status}`);
  const matches = rows.every(([, chain, computed]) => chain === computed);
  const note = NOTES[status];
  console.log(`${matches ? `Match. ${result.payouts.length} payouts recomputed.` : "No match."}${note === undefined ? "" : ` ${note}`}`);
  return matches;
}

async function main(args: string[]): Promise<number> {
  const { positionals, values } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      account: { type: "string" },
      distributor: { type: "string" },
      epoch: { type: "string" },
      help: { type: "boolean", short: "h" },
      ledger: { type: "string" },
      rpc: { type: "string" },
    },
  });
  const [command] = positionals;
  if (values.help === true || command === undefined) {
    console.log(USAGE);
    return values.help === true ? 0 : 2;
  }

  switch (command) {
    case "verify": {
      const matches = await verify({
        distributor: required(values.distributor, "distributor"),
        epoch: required(values.epoch, "epoch"),
        rpc: required(values.rpc, "rpc"),
        ledger: values.ledger,
      });
      return matches ? 0 : 1;
    }
    case "result": {
      const ledger = await readLedgerFile(required(values.ledger, "ledger"));
      process.stdout.write(writeResult(computeEpoch(ledger)));
      return 0;
    }
    case "proof": {
      const account = toAddress(required(values.account, "account"), "account");
      const { payouts, tree } = computeEpoch(await readLedgerFile(required(values.ledger, "ledger")));
      const payout = payouts.find((item) => item.account === account);
      if (payout === undefined) {
        console.log(`${account} has no payout in this ledger.`);
        return 1;
      }
      console.log(`account ${account}\namount  ${payout.amount}\nproof   ${JSON.stringify(proofFor(tree, account))}`);
      return 0;
    }
    default:
      throw new UsageError(`unknown command ${command}`);
  }
}

try {
  process.exitCode = await main(process.argv.slice(2));
} catch (error) {
  const invalidOption = error instanceof TypeError && "code" in error;
  if (error instanceof UsageError || invalidOption) console.error(`${error.message}\n\n${USAGE}`);
  else if (error instanceof AzaraError) console.error(`The ledger is not valid: ${error.code}`);
  else console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 2;
}
