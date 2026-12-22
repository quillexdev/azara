// Writes a large valid ledger for measuring the engines. The same arguments always
// give the same bytes.
//
//   node packages/protocol/src/testing/large.ts --transfers 500000 --holders 100000 --out <file>
//
// `writeLedger` keeps every row in memory. Here each transfer is written at once. Every
// holder ends with a payout, so the result has one row for each of them. The last
// line is a JSON summary.
import { appendFileSync, closeSync, openSync } from "node:fs";
import { parseArgs } from "node:util";
import type { Address } from "../types.ts";
import { Random } from "./random.ts";

const TOKEN = 10n ** 18n;
const START_BLOCK = 1_000_000;
/** One week of blocks that take 100 ms each. */
const BLOCKS = 6_048_000;
const CHUNK = 1 << 20;

function wholeNumber(text: string, name: string, least: number): number {
  const value = Number(text);
  if (!Number.isSafeInteger(value) || value < least) {
    throw new Error(`--${name} needs a whole number of at least ${least}`);
  }
  return value;
}

function at<T>(items: readonly T[], index: number): T {
  const item = items[index];
  if (item === undefined) throw new RangeError(`there is no item ${index}`);
  return item;
}

const { values } = parseArgs({
  options: {
    transfers: { type: "string", default: "500000" },
    holders: { type: "string", default: "100000" },
    out: { type: "string" },
  },
});
const transfers = wholeNumber(values.transfers, "transfers", 0);
const holders = wholeNumber(values.holders, "holders", 2);
if (values.out === undefined) throw new Error("--out needs a file");

const random = new Random(1);
const file = openSync(values.out, "w");
let pending = "";
let bytes = 0;

function flush(): void {
  appendFileSync(file, pending);
  bytes += pending.length;
  pending = "";
}

function write(line: string): void {
  pending += line;
  if (pending.length >= CHUNK) flush();
}

// Even one token held for one block has to earn something. The pool of 1000 ETH is
// large enough for that with any number of holders that fits in a ledger.
write(
  "azara-ledger,1\nchain,46630\ndistributor,0x00000000000000000000000000000000000d1577\nepoch,1\n" +
    `policy,0x${"11".repeat(32)}\nmode,holders-twab\ntoken,0x00000000000000000000000000000000000070c0\n` +
    `period,1767225600,1767830400\nwindow,${START_BLOCK},${START_BLOCK + BLOCKS}\npool,${1000n * TOKEN}\nmin,0\n`,
);

const addresses = new Set<Address>();
while (addresses.size < holders) addresses.add(random.hex(20));
const accounts = [...addresses];

// Up to half of the holders start with nothing and only show up as the receiver of
// a transfer, because an engine has to find those as well.
const newcomers = Math.min(Math.floor(holders / 2), transfers);
const balances: bigint[] = [];
const opening: string[] = [];
for (const account of accounts.slice(0, holders - newcomers)) {
  const balance = 1000n * TOKEN + random.bits(80);
  balances.push(balance);
  opening.push(`o,${account},${balance}\n`);
}
for (const line of opening.sort()) write(line);

for (let index = 0; index < transfers; index++) {
  const known = balances.length;
  // A sender keeps at least one token, so nobody who ever held some drops to zero.
  let from = random.below(known);
  while (at(balances, from) < 2n * TOKEN) from = (from + 1) % known;
  const balance = at(balances, from);
  const amount = TOKEN + (random.bits(128) % (balance / 2n - TOKEN + 1n));
  balances[from] = balance - amount;

  let to = known;
  if (known < holders) {
    balances.push(amount);
  } else {
    to = random.below(known - 1);
    if (to >= from) to += 1;
    balances[to] = at(balances, to) + amount;
  }
  const block = START_BLOCK + Math.floor((index * BLOCKS) / transfers);
  write(`t,${block},${at(accounts, from)},${at(accounts, to)},${amount}\n`);
}

write(`end,${opening.length + transfers}\n`);
flush();
closeSync(file);
console.log(JSON.stringify({ out: values.out, bytes, holders, transfers }));
