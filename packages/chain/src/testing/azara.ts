// Azara's contracts on a test chain, with short ways to use them.
import { computeEpoch, writeLedger, ZERO_ADDRESS } from "@azara/protocol";
import type { Address, EpochResult, Hex } from "@azara/protocol";
import { distributorAbi, factoryAbi } from "@azara/protocol/abi";
import { concatHex, encodeAbiParameters, encodeFunctionData, erc20Abi, parseEventLogs, toHex } from "viem";
import type { Abi, TransactionReceipt } from "viem";
import { artifact } from "./anvil.ts";
import type { TestChain } from "./anvil.ts";

/** Which test account plays which part. */
export const DEPLOYER = 0;
export const PUBLISHER = 1;
export const ATTESTER = 2;
export const ISSUER = 3;

/** The limits of the rehearsal environment. */
export const LIMITS = {
  roleDelay: 120n, staleAfter: 120n, minReviewPeriod: 15n, maxReviewPeriod: 604_800n, minClaimWindow: 60n, maxClaimWindow: 31_536_000n,
};

const lower = (address: string) => address.toLowerCase() as Address;

const mintAbi = [
  { type: "function", name: "mint", stateMutability: "nonpayable", inputs: [{ name: "to", type: "address" }, { name: "amount", type: "uint256" }], outputs: [] },
] as const;

export type NewDistributor = {
  policyHash: Hex;
  startAt: bigint;
  asset?: Address;
  owner?: number;
  reviewPeriod?: bigint;
  claimWindow?: bigint;
  /** Also creates a splitter that sends this share, in hundredths of a percent, on. */
  splitter?: { beneficiary: Address; shareBps: number };
  /** The same one leads to the same address. Without it, every distributor gets its own. */
  salt?: bigint;
};

export type FixedEpoch = {
  epochId: bigint;
  policyHash: Hex;
  periodStart: bigint;
  periodEnd: bigint;
  pool: bigint;
  shares: readonly { account: Address; share: bigint }[];
};

export type Azara = Awaited<ReturnType<typeof deployAzara>>;

/** Another deployer than the usual one has sent nothing yet, so a test knows the address of its factory before it exists. */
export async function deployAzara(chain: TestChain, { deployer = DEPLOYER }: { deployer?: number } = {}) {
  const { bytecode } = artifact("AzaraFactory");
  const args = encodeAbiParameters(
    [
      { type: "address" },
      { type: "address" },
      { type: "tuple", components: Object.keys(LIMITS).map((name) => ({ name, type: "uint64" })) },
    ],
    [chain.address(PUBLISHER), chain.address(ATTESTER), LIMITS],
  );
  const factory = await chain.deploy(deployer, concatHex([bytecode, args]));
  const chainId = 46_630n;
  let salt = 0;

  /** Calls a contract as one of the test accounts and returns the receipt. */
  const call = (from: number, to: Address, abi: Abi, functionName: string, values: readonly unknown[] = [], value = 0n) =>
    chain.send(from, to, encodeFunctionData({ abi, functionName, args: values }), value);

  return {
    factory,
    call,
    async createDistributor(options: NewDistributor): Promise<{ address: Address; splitter: Address | null; receipt: TransactionReceipt }> {
      const { policyHash, startAt, asset = ZERO_ADDRESS, owner = ISSUER, reviewPeriod = 15n, claimWindow = 600n, splitter } = options;
      const params = {
        owner: chain.address(owner), asset, reviewPeriod, claimWindow, startAt, policyHash, salt: toHex(options.salt ?? ++salt, { size: 32 }),
      };
      const receipt = splitter === undefined
        ? await call(owner, factory, factoryAbi, "createDistributor", [params])
        : await call(owner, factory, factoryAbi, "createDistributorWithSplitter", [params, splitter.beneficiary, splitter.shareBps]);
      const [created] = parseEventLogs({ abi: factoryAbi, eventName: "DistributorCreated", logs: receipt.logs });
      const [split] = parseEventLogs({ abi: factoryAbi, eventName: "SplitterCreated", logs: receipt.logs });
      if (created === undefined) throw new Error("no distributor was created");
      return { address: lower(created.args.distributor), splitter: split === undefined ? null : lower(split.args.splitter), receipt };
    },
    /** Deploys one of the test tokens. Account 0 may mint. */
    deployToken: (name: "StagingUSD" | "StagingToken" | "SilentToken") =>
      chain.deploy(DEPLOYER, concatHex([artifact(name, "Tokens").bytecode, encodeAbiParameters([{ type: "address" }], [chain.address(DEPLOYER)])])),
    mint: (token: Address, to: Address, amount: bigint) => call(DEPLOYER, token, mintAbi, "mint", [to, amount]),
    transfer: (from: number, token: Address, to: Address, amount: bigint) => call(from, token, erc20Abi, "transfer", [to, amount]),
    /** Computes and proposes an epoch with fixed shares as the publisher. `change` puts something else into the proposal. */
    async propose(distributor: Address, epoch: FixedEpoch, change: { root?: Hex; total?: bigint; recipients?: number; dataURI?: string } = {}): Promise<EpochResult & { ledger: Uint8Array }> {
      const latest = await chain.client.getBlockNumber();
      const window = { startBlock: latest - 1n, endBlock: latest };
      const ledger = writeLedger({ mode: "fixed-split", chainId, distributor, minAmount: 0n, ...window, ...epoch });
      const result = computeEpoch(ledger);
      const { epochId, periodStart, periodEnd, pool } = epoch;
      const { root, dataHash, total } = result;
      await call(PUBLISHER, distributor, distributorAbi, "propose", [{
        epochId, root, dataHash, total, pool, periodStart, periodEnd, ...window,
        recipients: result.payouts.length, dataURI: `https://api.example/v1/ledgers/${dataHash}`, ...change,
      }]);
      return { ...result, ledger };
    },
    attest: (distributor: Address, epochId: bigint, { root, dataHash }: { root: Hex; dataHash: Hex }) =>
      call(ATTESTER, distributor, distributorAbi, "attest", [epochId, root, dataHash]),
  };
}
