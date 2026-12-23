// Creates the contracts. The factory comes first, as transaction 0 of a Treasury that has
// never sent anything. A mistake here would cost the announced address, so everything that
// can be checked is checked before the transaction is signed. See docs/11 sections 4 and 6.
import { setTimeout as sleep } from "node:timers/promises";
import type { AppEnv, ChainConfig } from "@azara/chain/config";
import { readSetting } from "@azara/db";
import type { Db } from "@azara/db";
import type { Address, Hex } from "@azara/protocol";
import type { PublicClient } from "viem";
import allLimits from "../../../../contracts/limits.json" with { type: "json" };
import type { Operators } from "../context.ts";
import type { Treasury } from "../treasury.ts";
import { creationCode, expectedCode } from "./build.ts";
import type { ContractBuilds, ContractName } from "./build.ts";
import type { PlannedContract } from "./plan.ts";

/** The outbox leaves the same room: 30% more gas than estimated, at twice the current fee. */
const COST_MARGIN_PERCENT = 260n;
const NODES_AGREE_WITHIN_MS = 5_000;

export type DeployContext = {
  config: ChainConfig;
  client: PublicClient;
  db: Db;
  /** The commit that this image was built from. */
  commit: string;
  builds: ContractBuilds;
  operators: Operators;
  /** Who may mint the test tokens. Production has none. */
  minter: Address | null;
  treasury: Treasury;
};

export type Deployment = {
  name: ContractName;
  address: Address;
  /** Null when the database has forgotten the transaction, for example after it was restored. */
  hash: Hex | null;
  /** False when an earlier run had finished it already. */
  isNew: boolean;
};

export type Construction = { args: readonly unknown[]; immutables: Record<string, Address | bigint> };

/** What the constructor gets, and what the contract keeps of it for good. */
export function constructionOf(name: ContractName, { appEnv, operators, minter }: {
  appEnv: AppEnv; operators: Operators; minter: Address | null;
}): Construction {
  switch (name) {
    case "AzaraFactory": {
      const limits = Object.fromEntries(Object.entries(allLimits[appEnv]).map(([key, seconds]) => [key, BigInt(seconds)]));
      return { args: [operators.publisher, operators.attester, limits], immutables: { ...operators, ...limits } };
    }
    case "StagingUSD":
    case "StagingToken":
      if (minter === null) throw new Error(`${name} needs a wallet that may mint it`);
      return { args: [minter], immutables: { minter } };
    case "RehearsalWETH":
      return { args: [], immutables: {} };
    default:
      throw new Error(`the Treasury doesn't create ${name}`);
  }
}

/** Mainnet stays closed until staging has passed everything with the very same commit. */
async function requireGate(db: Db, commit: string): Promise<void> {
  const peer = await readSetting(db, "peer");
  if (peer?.env !== "staging" || !peer.gate.passed) throw new Error("the mainnet gate has not passed");
  if (peer.commit !== commit) throw new Error(`the mainnet gate passed for ${peer.commit}, but this is ${commit}`);
}

/** Deploys the factory, or finishes a deployment that was interrupted. Never sends a second transaction. */
export async function deployFactory(context: DeployContext): Promise<Deployment> {
  const { config, client, operators, treasury } = context;
  const [factory] = treasury.plan;
  const chainId = await client.getChainId();
  if (chainId !== config.chainId) throw new Error(`the RPC is on chain ${chainId}, not ${config.chainId}`);
  if (operators.publisher === operators.attester) throw new Error("the publisher and the attester have to be two different wallets");
  if (operators.publisher === treasury.address || operators.attester === treasury.address) {
    throw new Error("the Treasury can't be an operator as well");
  }
  if (config.factory !== factory.address) {
    throw new Error(`FACTORY_ADDRESS is ${config.factory}, but this Treasury creates its factory at ${factory.address}`);
  }
  return await deployOnce(context, factory);
}

/** Deploys the test tokens of rehearsal and staging, those that are not there yet. */
export async function deployTestAssets(context: DeployContext): Promise<Deployment[]> {
  const { config, treasury } = context;
  const [, ...testAssets] = treasury.plan;
  const deployments: Deployment[] = [];
  for (const contract of testAssets) {
    const listed = config.assets.find(({ symbol }) => symbol === (contract.name === "RehearsalWETH" ? "WETH" : contract.name));
    if (listed !== undefined && listed.address !== contract.address) {
      throw new Error(`SUPPORTED_ASSETS has ${listed.symbol} at ${listed.address}, but it will be at ${contract.address}`);
    }
  }
  for (const contract of testAssets) deployments.push(await deployOnce(context, contract));
  return deployments;
}

async function deployOnce(context: DeployContext, contract: PlannedContract): Promise<Deployment> {
  const { config, client, db, commit, builds, treasury } = context;
  const { name, address, purpose } = contract;
  const build = builds.contracts[name];
  const { args, immutables } = constructionOf(name, { ...context, appEnv: config.appEnv });
  const data = creationCode(build, args);
  const code = expectedCode(build, immutables);

  const known = await treasury.find(purpose);
  // Once it was signed, only the outbox knows what to do. Before that, everything has to fit.
  if (known === null || known.status === "queued" || known.status === "failed") {
    // Nobody but the Treasury can put a contract here, so the same code is the same contract.
    if ((await client.getCode({ address })) === code) return { name, address, hash: null, isNew: false };
    if (config.appEnv === "production") await requireGate(db, commit);
    await requireUnused(context, contract);
    const result = await client.call({ account: treasury.address, data, batch: false });
    if (result.data !== code) throw new Error(`a trial run of ${name} did not leave the code that was built`);
    await requireFunds(context, name, data);
  }
  const { hash } = await treasury.send({ purpose, to: null, data });
  const found = await eventually(() => client.getCode({ address }), (value) => value !== undefined);
  if (found !== code) throw new Error(`${name} at ${address} does not have the code that was built`);
  return { name, address, hash, isNew: known?.status !== "confirmed" };
}

/** The nodes behind one RPC address don't all know the newest block at the same moment. */
export async function eventually<T>(read: () => Promise<T>, isEnough: (value: T) => boolean): Promise<T> {
  const deadline = Date.now() + NODES_AGREE_WITHIN_MS;
  for (;;) {
    const value = await read();
    if (isEnough(value) || Date.now() > deadline) return value;
    await sleep(250);
  }
}

/** Looks at mined and at waiting transactions, because either would move the address. */
async function requireUnused({ client, treasury }: DeployContext, { name, nonce, address }: PlannedContract): Promise<void> {
  if ((await client.getCode({ address })) !== undefined) throw new Error(`there is already code at ${address}, where ${name} belongs`);
  const count = async () => {
    const [mined, waiting] = await Promise.all([
      client.getTransactionCount({ address: treasury.address, blockTag: "latest" }),
      client.getTransactionCount({ address: treasury.address, blockTag: "pending" }),
    ]);
    return Math.max(mined, waiting);
  };
  const sent = await eventually(count, (value) => value >= nonce);
  if (sent !== nonce) {
    throw new Error(`${name} has to be transaction ${nonce} of ${treasury.address}, which has sent ${sent} so far`);
  }
}

async function requireFunds({ client, treasury }: DeployContext, name: ContractName, data: Hex): Promise<void> {
  const [gas, price, balance] = await Promise.all([
    client.estimateGas({ account: treasury.address, data }),
    client.getGasPrice(),
    client.getBalance({ address: treasury.address }),
  ]);
  const most = (gas * price * COST_MARGIN_PERCENT) / 100n;
  if (balance < most) throw new Error(`${name} can cost up to ${most} wei, but ${treasury.address} holds only ${balance}`);
}
