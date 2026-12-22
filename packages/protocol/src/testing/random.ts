// Random ledgers for comparing engines. The same seed always gives the same ones.
import { ZERO_ADDRESS } from "../ledger.ts";
import type { Address, Hex, LedgerInput, Transfer } from "../types.ts";

const STEP = 0x9e3779b97f4a7c15n;

function mix(value: bigint): bigint {
  let mixed = value;
  mixed = BigInt.asUintN(64, (mixed ^ (mixed >> 30n)) * 0xbf58476d1ce4e5b9n);
  mixed = BigInt.asUintN(64, (mixed ^ (mixed >> 27n)) * 0x94d049bb133111ebn);
  return mixed ^ (mixed >> 31n);
}

/** SplitMix64. */
export class Random {
  #state: bigint;

  constructor(seed: number) {
    // Without mixing, the stream of seed 2 would be the stream of seed 1 one step
    // later, and tests with neighbouring seeds would repeat each other.
    this.#state = mix(BigInt.asUintN(64, BigInt(seed) * STEP));
  }

  next(): bigint {
    this.#state = BigInt.asUintN(64, this.#state + STEP);
    return mix(this.#state);
  }

  below(limit: number): number {
    return Number(this.next() % BigInt(limit));
  }

  chance(percent: number): boolean {
    return this.below(100) < percent;
  }

  /** Exactly `width` random bits. */
  bits(width: number): bigint {
    let value = 0n;
    for (let have = 0; have < width; have += 64) value = (value << 64n) | this.next();
    return BigInt.asUintN(width, value);
  }

  /** A number of up to `width` bits in which short numbers are as likely as long ones. */
  upTo(width: number): bigint {
    return this.bits(this.below(width + 1));
  }

  hex(bytes: number): Hex {
    return `0x${this.bits(bytes * 8).toString(16).padStart(bytes * 2, "0")}`;
  }

  pick<T>(items: readonly T[]): T {
    const item = items[this.below(items.length)];
    if (item === undefined) throw new RangeError("cannot pick from an empty list");
    return item;
  }

  shuffle<T>(items: readonly T[]): T[] {
    return items
      .map((item) => ({ item, key: this.next() }))
      .sort((a, b) => (a.key < b.key ? -1 : 1))
      .map(({ item }) => item);
  }
}

function randomAccounts(random: Random): Address[] {
  const accounts = new Set<Address>();
  const count = 1 + random.below(40);
  // Close neighbours such as 0x…01 and 0x…02 test the ordering of addresses.
  while (accounts.size < count) {
    accounts.add(random.chance(20) ? `0x${(1 + random.below(200)).toString(16).padStart(40, "0")}` : random.hex(20));
  }
  return [...accounts];
}

/** A well-formed ledger. A few overflow on purpose, because every engine must report that alike. */
export function randomLedger(random: Random): LedgerInput {
  const accounts = randomAccounts(random);
  const startBlock = random.upTo(40);
  const endBlock = startBlock + 1n + random.upTo(24);
  const periodStart = 1_767_225_600n + random.upTo(24);
  const common = {
    chainId: 1n + random.upTo(32),
    distributor: random.chance(20) ? random.pick(accounts) : random.hex(20),
    epochId: 1n + random.upTo(20),
    policyHash: random.hex(32),
    periodStart,
    periodEnd: periodStart + 1n + random.upTo(22),
    startBlock,
    endBlock,
    pool: 1n + random.upTo(random.chance(90) ? 100 : 255),
    minAmount: random.chance(60) ? 0n : random.upTo(60),
  };

  if (random.chance(40)) {
    const width = random.chance(95) ? 64 : 255;
    const shares = accounts.map((account) => ({ account, share: 1n + random.upTo(width) }));
    return { ...common, mode: "fixed-split", shares };
  }

  const width = random.chance(95) ? 120 : 250;
  const balances = new Map<Address, bigint>();
  for (const account of accounts) if (random.chance(60)) balances.set(account, random.upTo(width));
  const opening = [...balances].map(([account, balance]) => ({ account, balance }));

  const transfers: Transfer[] = [];
  let block = startBlock;
  const count = random.below(60);
  for (let logIndex = 0; logIndex < count; logIndex++) {
    block += random.chance(50) ? random.upTo(20) : 0n;
    if (block >= endBlock) block = endBlock - 1n;
    const from = random.chance(10) ? ZERO_ADDRESS : random.pick(accounts);
    const to = random.chance(10) ? ZERO_ADDRESS : random.pick(accounts);
    const held = from === ZERO_ADDRESS ? random.upTo(width) : (balances.get(from) ?? 0n);
    const amount = random.chance(20) ? held : random.bits(320) % (held + 1n);
    transfers.push({ block, logIndex, from, to, amount });
    if (from === to) continue;
    if (from !== ZERO_ADDRESS) balances.set(from, held - amount);
    if (to !== ZERO_ADDRESS) balances.set(to, (balances.get(to) ?? 0n) + amount);
  }

  const exclude = new Set(accounts.filter(() => random.chance(15)));
  if (random.chance(20)) exclude.add(common.distributor);
  if (random.chance(5)) exclude.add(ZERO_ADDRESS);
  return {
    ...common,
    mode: "holders-twab",
    token: random.hex(20),
    exclude: random.shuffle([...exclude]),
    opening: random.shuffle(opening),
    transfers: random.shuffle(transfers),
  };
}

/** Damages the text of a ledger in one random way. The result may still be valid. */
export function breakLedger(ledger: string, random: Random): string {
  const lines = ledger.split("\n");
  const at = random.below(lines.length);
  const line = lines[at] ?? "";
  const fields = line.split(",");
  const field = random.below(fields.length);
  switch (random.below(9)) {
    case 0:
      lines.splice(at, 1);
      break;
    case 1:
      lines.splice(at, 0, line);
      break;
    case 2:
      lines.splice(at, 2, lines[at + 1] ?? "", line);
      break;
    case 3: {
      const column = random.below(line.length + 1);
      const character = String.fromCharCode(0x1f + random.below(0x61));
      lines[at] = line.slice(0, column) + character + line.slice(column + 1);
      break;
    }
    case 4:
      fields[field] = random.pick(["0", "00", "01", "-1", "", (1n << 256n).toString(), ((1n << 256n) - 1n).toString()]);
      lines[at] = fields.join(",");
      break;
    case 5:
      fields.splice(field, random.chance(50) ? 1 : 0, "1");
      lines[at] = fields.join(",");
      break;
    case 6:
      return ledger.slice(0, random.below(ledger.length + 1));
    case 7:
      fields[0] = random.pick(["x", "o", "t", "w", "end", "", "xo"]);
      lines[at] = fields.join(",");
      break;
    default:
      fields[field] = random.pick([ZERO_ADDRESS, random.hex(20), (random.pick(lines).split(",")[1] ?? "")]);
      lines[at] = fields.join(",");
  }
  return lines.join("\n");
}
