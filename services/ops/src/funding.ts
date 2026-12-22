// How much ETH an environment needs, and how the Treasury shares it out.
import type { Address, Hex } from "@azara/protocol";
import type { PublicClient } from "viem";
import type { Operators } from "./context.ts";
import { creationCode } from "./contracts/build.ts";
import { constructionOf } from "./contracts/deploy.ts";
import type { DeployContext } from "./contracts/deploy.ts";
import { planContracts } from "./contracts/plan.ts";
import { fundingFor, operatorNeeds, readGasPrices } from "./gas.ts";
import type { Funding } from "./gas.ts";
import type { Treasury } from "./treasury.ts";

/** An operator with gas for fewer days than this gets more. */
export const LOW_GAS_DAYS = 7n;
/** Fills up to a little less than the 30 days that `withTreasury` allows, because the price may fall in between. */
const FILL_DAYS = 25n;
/** A plain transfer uses 21,000 gas, and the L1 share comes on top. The outbox reserves 2.6 times the cost. */
const TRANSFER_RESERVE_GAS = 100_000n;

export type FundingEstimate = Funding & { address: Address; balance: bigint };

/** What the Treasury needs before the first contract is deployed. See docs/10 section 6. */
export async function estimateFunding(
  { client, config, builds, operators, minter, treasury }: Pick<DeployContext, "client" | "config" | "builds" | "operators" | "minter"> & { treasury: Address },
): Promise<FundingEstimate> {
  const creations = planContracts(config.appEnv, treasury).map(({ name }) =>
    creationCode(builds.contracts[name], constructionOf(name, { appEnv: config.appEnv, operators, minter }).args),
  );
  const [prices, balance, ...gas] = await Promise.all([
    readGasPrices(client),
    client.getBalance({ address: treasury }),
    ...creations.map((data) => client.estimateGas({ account: treasury, data })),
  ]);
  return { ...fundingFor(prices, gas.reduce((sum, used) => sum + used, 0n), config.appEnv), address: treasury, balance };
}

export type GasShare = {
  operator: keyof Operators;
  address: Address;
  /** Before anything was sent. All amounts are in wei. */
  balance: bigint;
  needPerDay: bigint;
  sent: bigint;
  hash: Hex | null;
  /** What the Treasury could not pay. */
  missing: bigint;
};

/** Gives gas to the operators that are running low, and to nobody else. */
export async function distributeGas({ client, operators, treasury }: { client: PublicClient; operators: Operators; treasury: Treasury }): Promise<GasShare[]> {
  const shares: GasShare[] = [];
  for (const operator of ["publisher", "attester"] as const) {
    const address = operators[operator];
    const prices = await readGasPrices(client);
    const needPerDay = operatorNeeds(prices)[operator];
    // Read before the balance. A transfer that is mined in between then keeps its name.
    const nonce = await client.getTransactionCount({ address: treasury.address });
    const balance = await client.getBalance({ address });
    const share: GasShare = { operator, address, balance, needPerDay, sent: 0n, hash: null, missing: 0n };
    shares.push(share);
    if (balance >= LOW_GAS_DAYS * needPerDay) continue;

    const wanted = FILL_DAYS * needPerDay - balance;
    const own = (await client.getBalance({ address: treasury.address })) - TRANSFER_RESERVE_GAS * prices.price;
    const value = own < wanted ? own : wanted;
    if (value > 0n) {
      // Named after the transaction it will be, so that a run after a crash finds it again.
      const { hash, value: sent } = await treasury.send({ purpose: `gas:${address}:${nonce}`, to: address, data: "0x", value });
      Object.assign(share, { hash, sent });
    }
    if (share.sent < wanted) share.missing = wanted - share.sent;
  }
  return shares;
}
