// The `azara-ledger,1` format, described in docs/04 section 5. Its hash is stored
// on chain, so every byte matters.
import { AzaraError } from "./errors.ts";
import type { EngineErrorCode } from "./errors.ts";
import { keccak256Hex } from "./keccak.ts";
import type { Address, Hex, LedgerHeader, LedgerInput } from "./types.ts";

export const ZERO_ADDRESS: Address = "0x0000000000000000000000000000000000000000";
export const MAX_UINT256 = (1n << 256n) - 1n;

const DECIMAL = /^(0|[1-9][0-9]{0,77})$/;
const ADDRESS = /^0x[0-9a-f]{40}$/;
const HASH = /^0x[0-9a-f]{64}$/;
const NEWLINE = 0x0a;

export function fail(code: EngineErrorCode, message?: string): never {
  throw new AzaraError(code, message);
}

export function isDecimal(text: string): boolean {
  return DECIMAL.test(text) && BigInt(text) <= MAX_UINT256;
}

export function isAddress(text: string): text is Address {
  return ADDRESS.test(text);
}

export function readNumber(text: string | undefined): bigint {
  return text !== undefined && isDecimal(text) ? BigInt(text) : fail("BAD_NUMBER");
}

export function readAddress(text: string | undefined): Address {
  return text !== undefined && isAddress(text) ? text : fail("BAD_ADDRESS");
}

function readHash(text: string | undefined): Hex {
  return text !== undefined && HASH.test(text) ? (text as Hex) : fail("BAD_HASH");
}

// ------------------------------------------------------------------ reading

function decode(bytes: Uint8Array): string {
  if (bytes.at(-1) !== NEWLINE) fail("BAD_ENCODING");
  for (const byte of bytes) {
    if ((byte < 0x20 && byte !== NEWLINE) || byte > 0x7e) fail("BAD_ENCODING");
  }
  return new TextDecoder().decode(bytes);
}

/**
 * Reads a ledger line by line. The header is checked on construction. The engine
 * decides what the body lines mean, so that errors surface in file order.
 */
export class LedgerReader {
  readonly header: LedgerHeader;
  /** Length of the ledger in bytes. */
  readonly size: number;
  readonly #text: string;
  #position = 0;

  constructor(bytes: Uint8Array) {
    this.#text = decode(bytes);
    this.size = bytes.length;
    this.header = this.#readHeader();
  }

  get position(): number {
    return this.#position;
  }

  /** The next body line split into fields, or null once `end` or the end of the file is next. */
  nextBodyLine(): string[] | null {
    if (this.#position >= this.#text.length) return null;
    const stop = this.#text.indexOf("\n", this.#position);
    const fields = this.#text.slice(this.#position, stop).split(",");
    if (fields[0] === "end") return null;
    this.#position = stop + 1;
    return fields;
  }

  /** Checks the `end` line and that nothing follows it. */
  finish(bodyLines: number): void {
    const [count] = this.#take("end", 1);
    if (readNumber(count) !== BigInt(bodyLines) || this.#position !== this.#text.length) fail("BAD_END");
  }

  #take(key: string, values: number): string[] {
    if (this.#position >= this.#text.length) fail("BAD_HEADER");
    const stop = this.#text.indexOf("\n", this.#position);
    const [name, ...fields] = this.#text.slice(this.#position, stop).split(",");
    if (name !== key || fields.length !== values) fail("BAD_HEADER");
    this.#position = stop + 1;
    return fields;
  }

  #readHeader(): LedgerHeader {
    if (this.#take("azara-ledger", 1)[0] !== "1") fail("BAD_VERSION");
    const chainId = readNumber(this.#take("chain", 1)[0]);
    const distributor = readAddress(this.#take("distributor", 1)[0]);
    const epochId = readNumber(this.#take("epoch", 1)[0]);
    const policyHash = readHash(this.#take("policy", 1)[0]);
    const mode = this.#take("mode", 1)[0];
    if (mode !== "holders-twab" && mode !== "fixed-split") return fail("BAD_MODE");
    const token = mode === "holders-twab" ? readAddress(this.#take("token", 1)[0]) : undefined;
    const period = this.#take("period", 2);
    const periodStart = readNumber(period[0]);
    const periodEnd = readNumber(period[1]);
    const window = this.#take("window", 2);
    const startBlock = readNumber(window[0]);
    const endBlock = readNumber(window[1]);
    if (periodStart >= periodEnd || startBlock >= endBlock) fail("BAD_WINDOW");
    const pool = readNumber(this.#take("pool", 1)[0]);
    const minAmount = readNumber(this.#take("min", 1)[0]);
    if (pool === 0n) fail("ZERO_POOL");
    const common = {
      chainId, distributor, epochId, policyHash, periodStart, periodEnd, startBlock, endBlock, pool, minAmount,
    };
    return token === undefined
      ? { ...common, mode: "fixed-split" }
      : { ...common, mode: "holders-twab", token };
  }
}

export function readLedgerHeader(bytes: Uint8Array): LedgerHeader {
  return new LedgerReader(bytes).header;
}

export function hashLedger(bytes: Uint8Array): Hex {
  return keccak256Hex(bytes);
}

// ------------------------------------------------------------------ writing

function writeNumber(value: bigint): string {
  return value >= 0n && value <= MAX_UINT256 ? value.toString() : fail("BAD_NUMBER", `${value} is out of range`);
}

/** Sorts by address and rejects invalid, zero and repeated addresses where they are not allowed. */
function sortedByAccount<T>(rows: readonly T[], accountOf: (row: T) => Address): T[] {
  const sorted = [...rows].sort((a, b) => (accountOf(a) < accountOf(b) ? -1 : 1));
  let last = "";
  for (const row of sorted) {
    const account = readAddress(accountOf(row));
    if (account === last) fail("BAD_ORDER", `${account} is listed twice`);
    last = account;
  }
  return sorted;
}

function writeBody(input: LedgerInput): string[] {
  if (input.mode === "fixed-split") {
    return sortedByAccount(input.shares, (row) => row.account).map(({ account, share }) => {
      if (share === 0n || account === ZERO_ADDRESS) fail("BAD_LINE", `${account} cannot have a share of ${share}`);
      return `w,${account},${writeNumber(share)}`;
    });
  }

  const lines = sortedByAccount(input.exclude, (account) => account).map((account) => `x,${account}`);
  const opening = input.opening.filter(({ balance }) => balance !== 0n);
  for (const { account, balance } of sortedByAccount(opening, (row) => row.account)) {
    if (account === ZERO_ADDRESS) fail("BAD_LINE", "the zero address holds no balance");
    lines.push(`o,${account},${writeNumber(balance)}`);
  }
  // A transfer to oneself or of nothing changes no balance, so it is left out.
  const transfers = input.transfers
    .filter(({ from, to, amount }) => from !== to && amount !== 0n)
    .sort((a, b) => (a.block === b.block ? a.logIndex - b.logIndex : a.block < b.block ? -1 : 1));
  for (const { block, from, to, amount } of transfers) {
    if (block < input.startBlock || block >= input.endBlock) fail("BAD_ORDER", `block ${block} is outside the window`);
    lines.push(`t,${writeNumber(block)},${readAddress(from)},${readAddress(to)},${writeNumber(amount)}`);
  }
  return lines;
}

/** Writes the canonical bytes of a ledger. The rows may be given in any order. */
export function writeLedger(input: LedgerInput): Uint8Array {
  if (input.periodStart >= input.periodEnd || input.startBlock >= input.endBlock) fail("BAD_WINDOW");
  if (input.pool === 0n) fail("ZERO_POOL");
  const body = writeBody(input);
  const lines = [
    "azara-ledger,1",
    `chain,${writeNumber(input.chainId)}`,
    `distributor,${readAddress(input.distributor)}`,
    `epoch,${writeNumber(input.epochId)}`,
    `policy,${readHash(input.policyHash)}`,
    `mode,${input.mode}`,
    ...(input.mode === "holders-twab" ? [`token,${readAddress(input.token)}`] : []),
    `period,${writeNumber(input.periodStart)},${writeNumber(input.periodEnd)}`,
    `window,${writeNumber(input.startBlock)},${writeNumber(input.endBlock)}`,
    `pool,${writeNumber(input.pool)}`,
    `min,${writeNumber(input.minAmount)}`,
  ];
  return new TextEncoder().encode(`${lines.join("\n")}\n${body.map((line) => `${line}\n`).join("")}end,${body.length}\n`);
}
