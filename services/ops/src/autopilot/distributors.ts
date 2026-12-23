// The distributors that belong to the Treasury: three that are watched before mainnet opens, and
// the one that gets the first payout of production. See docs/12 section 7.
import { safeBlock } from "@azara/chain/blocks";
import type { OutboxTx } from "@azara/chain/tx";
import { hashPolicy } from "@azara/protocol";
import type { Address, Hex, Policy } from "@azara/protocol";
import { factoryAbi } from "@azara/protocol/abi";
import { policyCreatedResponse } from "@azara/protocol/api";
import { encodeFunctionData, keccak256, stringToHex } from "viem";
import { createApi } from "../acceptance/api.ts";
import { lowercase } from "../context.ts";
import { readGasPrices } from "../gas.ts";
import { hideDistributors } from "../hidden.ts";
import { createdIn, gasPurpose, purposesOf } from "../treasury.ts";
import type { Treasury } from "../treasury.ts";
import type { Ops } from "./context.ts";
import type { Timing } from "./pace.ts";

/** A new Treasury has a new factory, and what the one before has created there must not count for it. */
const namesOf = ({ address }: Treasury, name: string) => purposesOf(`${name}:${address}`);

/** What was signed can still arrive, so it counts. */
const isSigned = (tx: OutboxTx | null): tx is OutboxTx => tx?.status === "sent" || tx?.status === "confirmed";

/** Whether there is a distributor with this name, or one on its way. */
export const isCreated = async (treasury: Treasury, name: string): Promise<boolean> => isSigned(await treasury.find(namesOf(treasury, name).create));

/** Hands in the rules, as an issuer does before the distributor exists. */
async function publishPolicy({ env }: Ops, policy: Policy, signal: AbortSignal): Promise<void> {
  const api = createApi({ url: env.PUBLIC_API_URL, pollMs: 0, signal });
  const { policyHash } = await api.post("/v1/policies", policy, policyCreatedResponse);
  if (policyHash !== hashPolicy(policy)) throw new Error("the API stored different rules from those it was given");
}

export type NewDistributor = {
  /** Names the transactions of this distributor. The same Treasury never creates a second one with the same name. */
  name: string;
  policy: Policy;
  timing: Timing;
  signal: AbortSignal;
};

export type OwnDistributor = { address: Address; hash: Hex };

/**
 * Creates a distributor, or finds the one that an earlier run has created under this name. Its
 * rules are published before it exists, and it is hidden, so that it never shows up in the
 * public directory.
 */
export async function createOwn(ops: Ops, treasury: Treasury, options: NewDistributor): Promise<OwnDistributor> {
  const { client, config, db } = ops;
  const { name, policy, timing, signal } = options;
  const { create: purpose } = namesOf(treasury, name);
  const known = await treasury.find(purpose);
  // Anything that was not signed would start in the past by now.
  let data = isSigned(known) ? known.data : null;
  if (data === null) {
    await publishPolicy(ops, policy, signal);
    const { timestamp } = await safeBlock(client, config.safeMode);
    const params = {
      owner: treasury.address, asset: policy.asset, policyHash: hashPolicy(policy), reviewPeriod: timing.reviewPeriod, claimWindow: timing.claimWindow,
      // Epochs wait for the safe block. By its clock, the first period ends right after the money arrives.
      startAt: timestamp + timing.headStart - timing.period,
      salt: keccak256(stringToHex(name)),
    };
    data = encodeFunctionData({ abi: factoryAbi, functionName: "createDistributor", args: [params] });
    const { result } = await client.simulateContract({
      abi: factoryAbi, address: config.factory, functionName: "createDistributor", args: [params], account: treasury.address,
    });
    await hideDistributors(db, [lowercase(result)]);
  }
  const { hash } = await treasury.send({ purpose, to: config.factory, data });
  const address = await createdIn(client, hash);
  if (address === null) throw new Error(`${purpose} created no distributor`);
  return { address, hash };
}

/** Pays ETH into a distributor of the Treasury, once for each name. */
export async function payIn(treasury: Treasury, name: string, distributor: Address, value: bigint): Promise<Hex> {
  return (await treasury.send({ purpose: namesOf(treasury, name).fund, to: distributor, data: "0x", value })).hash;
}

/** Fills up a test or canary wallet that can't pay for half of this much gas any more. */
export async function giveGas({ client }: Ops, treasury: Treasury, address: Address, gas: bigint): Promise<void> {
  // Read before the balance. A transfer that is mined in between then keeps its name.
  const nonce = await client.getTransactionCount({ address: treasury.address });
  const [balance, { price }] = await Promise.all([client.getBalance({ address }), readGasPrices(client)]);
  const wanted = gas * price;
  const purpose = gasPurpose(treasury.address, nonce, address);
  if (2n * balance < wanted) await treasury.send({ purpose, to: address, data: "0x", value: wanted - balance });
}
