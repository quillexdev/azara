// What Azara's transactions cost. The measured gas is in one table, and every amount of
// money that `ops` asks for or hands out is computed from it. See docs/10 section 6.
import type { AppEnv } from "@azara/chain/config";
import type { Hex } from "@azara/protocol";
import { concatHex, keccak256, toHex } from "viem";
import type { PublicClient } from "viem";

export type Usage = {
  gas: bigint;
  /** The size of the calldata, which is what the L1 share depends on. */
  bytes: bigint;
};

/**
 * Measured on the private chain, which has no L1 share, by `gas.live.test.ts`. The test
 * measures again whenever it runs, and fails when a number here is more than 5% off.
 */
export const MEASURED = {
  createDistributor: { gas: 2_235_959n, bytes: 228n },
  createDistributorWithSplitter: { gas: 2_989_954n, bytes: 292n },
  /** ETH sent to a distributor. */
  fund: { gas: 22_529n, bytes: 0n },
  propose: { gas: 215_952n, bytes: 548n },
  attest: { gas: 44_063n, bytes: 100n },
  /** With 25 recipients, so the proof has five hashes. */
  claim: { gas: 81_161n, bytes: 324n },
  close: { gas: 33_460n, bytes: 36n },
  /** The first one for a beneficiary that had nothing yet. */
  release: { gas: 103_812n, bytes: 4n },
  /** To an account that had none of the token yet. */
  transferToken: { gas: 51_411n, bytes: 68n },
} as const satisfies Record<string, Usage>;

export type Action = keyof typeof MEASURED;

/**
 * One launch on a test network. The suite `chain` creates 17 distributors and one with a splitter, has
 * 21 epochs, and uses 53 million gas, counted on the private chain. The rest is for the suites `api` and
 * `web`, the canary and the three distributors of the last step. Whatever has no line of its own above,
 * such as the contracts that only a test needs, is counted as transfers of a token.
 */
const ACCEPTANCE: Record<Action, bigint> = {
  createDistributor: 36n,
  createDistributorWithSplitter: 2n,
  fund: 60n,
  propose: 40n,
  attest: 40n,
  claim: 30n,
  close: 5n,
  release: 3n,
  transferToken: 120n,
};

/**
 * What a launch pays into its distributors in ETH, most of it for the holders of a token. Nothing comes
 * back. Production has no suite that does this, and its first payout is counted by itself.
 */
const POOLS_OF_LAUNCH = 600_000_000_000_000n;

/** Production's shortest period is a day, and it is meant to serve this many distributors. */
const EPOCHS_PER_DAY = 20n;
const RESERVE_DAYS = 90n;
const RUNS = 3n;
/** Shared by the three wallets that get the first payout of production. */
export const CANARY_VALUE = 3_000_000_000_000_000n;

/** Both public networks never charge less. A chain in a test does, which would make every estimate useless. */
const LOWEST_PRICE = 10_000_000n;
const SAMPLE_WORDS = 32;
const SAMPLE_BYTES = BigInt(32 * SAMPLE_WORDS);
const NOBODY: Hex = "0x000000000000000000000000000000000000dead";

/** Bytes that don't compress, and just as many that do. Neither has a zero, which would be cheaper. */
const RANDOM = concatHex(
  Array.from({ length: SAMPLE_WORDS }, (_, i) => toHex(keccak256(toHex(i), "bytes").map((byte) => Math.max(byte, 1)))),
);
const REPEATED: Hex = `0x${"01".repeat(32 * SAMPLE_WORDS)}`;

export type GasPrices = {
  /** In wei. */
  price: bigint;
  /** Gas on top for each byte of calldata, which pays for storing it on L1. */
  l1GasPerByte: bigint;
};

/** Asks the network what gas costs. The L1 share comes from two estimates that differ in nothing else. */
export async function readGasPrices(client: PublicClient): Promise<GasPrices> {
  const estimate = (data: Hex) => client.estimateGas({ account: NOBODY, to: NOBODY, data });
  const [price, random, repeated] = await Promise.all([client.getGasPrice(), estimate(RANDOM), estimate(REPEATED)]);
  const share = random > repeated ? random - repeated : 0n;
  return { price: price > LOWEST_PRICE ? price : LOWEST_PRICE, l1GasPerByte: (share + SAMPLE_BYTES - 1n) / SAMPLE_BYTES };
}

/** What this much use of the network costs, in wei. */
export const priceOf = ({ gas, bytes }: Usage, { price, l1GasPerByte }: GasPrices): bigint => (gas + bytes * l1GasPerByte) * price;

const costOf = (action: Action, prices: GasPrices): bigint => priceOf(MEASURED[action], prices);

/** What each operator spends in one day, in wei. */
export type OperatorNeeds = { publisher: bigint; attester: bigint };

export function operatorNeeds(prices: GasPrices): OperatorNeeds {
  const publisher = costOf("propose", prices) + costOf("close", prices) + costOf("release", prices);
  return { publisher: EPOCHS_PER_DAY * publisher, attester: EPOCHS_PER_DAY * costOf("attest", prices) };
}

export type Funding = {
  prices: GasPrices;
  /** Everything below is in wei, and the first four add up to the last one. */
  deploy: bigint;
  tests: bigint;
  canary: bigint;
  /** The operators' gas for 90 days, and a little more from rounding up. */
  reserve: bigint;
  required: bigint;
};

/** Rounds up to two digits, which is easier to type and to compare. */
function roundUp(value: bigint): bigint {
  const unit = 10n ** BigInt(Math.max(0, value.toString().length - 2));
  return ((value + unit - 1n) / unit) * unit;
}

/** `deployGas` is what the target network estimates for creating the contracts, L1 share included. */
export function fundingFor(prices: GasPrices, deployGas: bigint, appEnv: AppEnv): Funding {
  const deploy = roundUp(RUNS * deployGas * prices.price);
  const pools = appEnv === "production" ? 0n : POOLS_OF_LAUNCH;
  const run = Object.entries(ACCEPTANCE).reduce((sum, [action, times]) => sum + times * costOf(action as Action, prices), pools);
  const { publisher, attester } = operatorNeeds(prices);
  const tests = roundUp(RUNS * run);
  const others = deploy + tests + CANARY_VALUE;
  const required = roundUp(others + RESERVE_DAYS * (publisher + attester));
  return { prices, deploy, tests, canary: CANARY_VALUE, reserve: required - others, required };
}
