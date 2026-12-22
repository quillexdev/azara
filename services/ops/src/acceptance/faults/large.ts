// The largest epoch that docs/02 section 7 allows. Nothing about it is made up: 100,000 accounts
// move their tokens on the chain, both services read that, and one of the accounts gets its payout.
import type { Address } from "@azara/protocol";
import { epochResponse } from "@azara/protocol/api";
import { encodeFunctionData, keccak256, numberToHex, parseAbi } from "viem";
import { readBeats } from "../../autopilot/services.ts";
import { creationCode } from "../../contracts/build.ts";
import { must, mustEqual } from "../check.ts";
import { createDistributor, gained, holderRules, payIn, prepareClaim, publishRules, untilOpen, untilProposed, untilSafe } from "../distributors.ts";
import type { Notes } from "../runner.ts";
import { untilFound } from "./shared.ts";
import type { FaultScenario, FaultWorld } from "./shared.ts";

const HOLDERS = 100_000;
const TRANSFERS = 500_000;
const AT_ONCE = 5_000;
/** How many accounts further on a transfer goes. */
const STEP = 7;
const TOKEN = 10n ** 18n;
const UNIT = TOKEN / 1_000n;
const FIRST_BALANCE = 1_000n * TOKEN;
/** Half an ETH. Everybody gets a few times the smallest payout that holders may have. */
const LARGE_POOL = 500_000_000_000_000_007n;

const BLOCK_GAS = 1_000_000_000n;
const GAS_PER_ROW = 40_000n;
const HUNDRED_ETHER = 100n * TOKEN;

/** What docs/05 section 8 allows the attester. */
const LIMITS = { seconds: 60n, megabytes: 2_048 };
const SAMPLES = 3;

const busyAbi = parseAbi([
  "function mintMany(uint256 first, uint256 count, uint256 amount)",
  "function moveMany(uint256 first, uint256 count, uint256 accounts, uint256 step, uint256 unit)",
]);

/** The same as `accountOf` in BusyToken. */
const accountOf = (number: number): Address => `0x${keccak256(numberToHex(number, { size: 32 })).slice(-40)}`;

type Batch = { first: number; block: bigint };

async function payLargest(world: FaultWorld, notes: Notes): Promise<void> {
  const { chain, client } = world;
  const { gasLimit } = await client.getBlock();
  await chain.client.setBlockGasLimit({ gasLimit: BLOCK_GAS });
  try {
    await payHolders(world, notes);
  } finally {
    await chain.client.setBlockGasLimit({ gasLimit });
  }
}

async function payHolders(world: FaultWorld, notes: Notes): Promise<void> {
  const { api, builds, chain, client, database: { db }, limits, minter, period, stranger } = world;
  const issuer = world.nextIssuer();
  for (const { address } of [minter, issuer]) await chain.client.setBalance({ address, value: HUNDRED_ETHER });
  const token = await minter.deploy(creationCode(builds.contracts.BusyToken, [minter.address]));
  const gas = GAS_PER_ROW * BigInt(AT_ONCE);
  const batches = (count: number) => Array.from({ length: count / AT_ONCE }, (_, i) => i * AT_ONCE);
  const mint = (first: number) =>
    minter.send({ to: token, gas, data: encodeFunctionData({ abi: busyAbi, functionName: "mintMany", args: [BigInt(first), BigInt(AT_ONCE), FIRST_BALANCE] }) });
  const [, ...otherHolders] = batches(HOLDERS);
  await mint(0);
  // Later the API would turn the token down, because it takes only those that are far below the limit.
  const policyHash = await publishRules(world, holderRules(world, token, []));
  for (const first of otherHolders) await mint(first);

  // The latest block has the last new tokens in it. They would be 5,000 transfers more than an epoch may have.
  const startAt = (await client.getBlock()).timestamp + 1n;
  const { address } = await createDistributor(world, notes, { issuer, policyHash, startAt });
  const moved: Batch[] = [];
  for (const first of batches(TRANSFERS)) {
    const args = [BigInt(first), BigInt(AT_ONCE), BigInt(HOLDERS), BigInt(STEP), UNIT] as const;
    const { blockNumber } = await minter.send({ to: token, gas, data: encodeFunctionData({ abi: busyAbi, functionName: "moveMany", args }) });
    moved.push({ first, block: blockNumber });
  }
  // Without money there is no epoch, so all periods up to here become one.
  const { timestamp: movedAt } = await client.getBlock();
  await untilSafe(world, startAt + ((movedAt - startAt) / period + 1n) * period);
  const paid = await payIn(notes, issuer, address, LARGE_POOL);
  const { timestamp: paidAt } = await client.getBlock({ blockNumber: paid.blockNumber });

  const { proposedAt } = await untilProposed(world, address);
  const { total } = await untilOpen(world, address);
  const path = `/v1/distributors/${address}/epochs/1`;
  const shown = await api.until(path, epochResponse, "the epoch is open", (answer) => answer.status === "open" && answer);
  const tookAttester = BigInt(shown.claimableAt ?? 0) - limits.minReviewPeriod - proposedAt;
  must(tookAttester <= LIMITS.seconds, `the attester took ${tookAttester} seconds, and ${LIMITS.seconds} are allowed`);
  const megabytes = await untilFound(world, "the memory of the attester", async () => {
    const peak = (await readBeats(db)).get("attester")?.detail.peakMemoryMb;
    return typeof peak === "number" ? peak : null;
  }, 30);
  must(megabytes <= LIMITS.megabytes, `the attester used ${megabytes} MB of memory, and ${LIMITS.megabytes} are allowed`);

  mustEqual("the number of recipients", shown.recipients, HOLDERS);
  const own = shareOut(moved, { startBlock: BigInt(shown.startBlock), endBlock: BigInt(shown.endBlock) });
  mustEqual("the total on chain", total, own.reduce((sum, amount) => sum + amount, 0n));
  const start = Math.floor(Math.random() * HOLDERS);
  const samples = Array.from({ length: SAMPLES }, (_, i) => (start + Math.floor((i * HOLDERS) / SAMPLES)) % HOLDERS);
  const claims = await Promise.all(samples.map(async (number) => {
    const claim = await prepareClaim(world, address, 1n, accountOf(number));
    mustEqual(`the payout of account ${number}`, claim.amount, own[number]);
    return { ...claim, account: accountOf(number) };
  }));
  for (const { account, amount, call } of claims) {
    const receipt = await stranger.send(call);
    notes.transaction(receipt.transactionHash);
    mustEqual(`what ${account} got`, await gained(world, account, receipt), amount);
  }
  notes.evidence({
    token, transfers: TRANSFERS, recipients: shown.recipients, periodsCovered: shown.periodsCovered, total,
    secondsUntilProposed: proposedAt - paidAt, secondsUntilAttested: tookAttester, attesterMegabytes: megabytes,
  });
}

/** Computes every payout from what this scenario has sent, by the formula of docs/04 and with no code of Azara. */
function shareOut(batches: readonly Batch[], { startBlock, endBlock }: { startBlock: bigint; endBlock: bigint }): bigint[] {
  const weights = Array.from({ length: HOLDERS }, () => FIRST_BALANCE * (endBlock - startBlock));
  const add = (number: number, weight: bigint) => {
    weights[number] = (weights[number] ?? 0n) + weight;
  };
  for (const { first, block } of batches) {
    for (let i = first; i < first + AT_ONCE; i++) {
      const weight = BigInt(1 + (i % 1_000)) * UNIT * (endBlock - block);
      add(i % HOLDERS, -weight);
      add((i + STEP) % HOLDERS, weight);
    }
  }
  const all = weights.reduce((sum, weight) => sum + weight, 0n);
  return weights.map((weight) => (LARGE_POOL * weight) / all);
}

export const LARGE: readonly FaultScenario[] = [
  { id: "LARGE", title: "Pay 100,000 holders who made 500,000 transfers", environments: ["rehearsal"], isAlone: true, run: payLargest },
];
