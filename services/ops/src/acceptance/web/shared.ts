// What the flows look at. On the test networks the suite makes it, and in production it takes what
// is there, because nothing may change.
import type { Address, FixedPolicy, HoldersPolicy, Policy } from "@azara/protocol";
import { acceptedResponse, accountPayoutsResponse, distributorResponse, SIGNATURE_TYPES, signatureDomain } from "@azara/protocol/api";
import { distributorAbi } from "@azara/protocol/abi";
import { encodeFunctionData, toHex } from "viem";
import type { HDAccount } from "viem/accounts";
import { generatePrivateKey, privateKeyToAccount, privateKeyToAddress } from "viem/accounts";
import { lowercase } from "../../context.ts";
import { creationCode } from "../../contracts/build.ts";
import { priceOf, readGasPrices } from "../../gas.ts";
import { recipientOf } from "../chain/shared.ts";
import type { ChainWorld } from "../chain/shared.ts";
import { present } from "../check.ts";
import {
  createDistributor, fixedRules, holderRules, HOUR, mintAbi, NOBODY, payIn, POOL, publishRules, splitPool, startPaying, untilOpen,
} from "../distributors.ts";
import type { Sample } from "../endpoints/shared.ts";
import { NOWHERE } from "../runner.ts";
import type { Scenario } from "../runner.ts";
import { readNow, Wallet } from "../wallets.ts";
import type { Site } from "../world.ts";
import type { Examples } from "./epochs.ts";
import type { Tour } from "./tour.ts";
import type { Visit } from "./visits.ts";
import { BrowserWallet } from "./wallet.ts";

/** Each flow takes a new one, and once more when it is repeated. */
const VISITORS = 20;
const CONTRACTS = 2;
/** They never come, and make the list of payouts longer than one page. */
const OTHERS = 40;
/** A claim, and more than twice of it, because a node wants to see that before it accepts one. */
const VISITOR_USAGE = { gas: 900_000n, bytes: 4_000n };
/** 4,321.987654 test dollars, so that amounts have something to show. One epoch may pay 5,000. */
const DOLLARS = 4_321_987_654n;
const TOKEN = 10n ** 18n;
/** Three wallets hold these. The smallest payout stays above what holders get at least. */
const BALANCES = [5_000n * TOKEN, 2_500n * TOKEN, 625n * TOKEN];
export const POOL_FOR_HOLDERS = 20n * POOL;
/** Longer than any run. */
export const CLAIM_WINDOW = 24n * HOUR;

/** Somebody who has never been on the chain and has a payout in ETH and one in dollars. */
export type Visitor = { wallet: Wallet; ether: bigint; dollars: bigint };

export type Paying<Rules extends Policy> = { address: Address; issuer: Wallet; policy: Rules; name: string };

/** A contract with the same two payouts. It rejects ETH, and its owner can make it call others. */
export type Refuser = { address: Address; owner: Wallet; ether: bigint; dollars: bigint };

/** Two distributors that pay the same accounts. The first epoch of both is open. */
export type Payday = { ether: Paying<FixedPolicy>; dollars: Paying<FixedPolicy>; contracts: { address: Address; owner: Wallet }[] };

/** A distributor that pays the holders of a token. Nobody moves the token during its first period. */
export type Holding = Paying<HoldersPolicy> & {
  token: Address;
  symbol: string;
  /** Whoever gets a payout, with what each of them holds. */
  holders: ReadonlyMap<Address, bigint>;
  /** A contract that holds the token as well, and that the rules leave out. */
  excluded: Address;
};

export type Lab = ChainWorld & {
  payday: () => Promise<Payday>;
  holding: () => Promise<Holding>;
  nextVisitor: () => Promise<Visitor>;
  nextContract: () => Promise<Refuser>;
  /** Enough for a few claims. */
  giveGas: (to: Address) => Promise<void>;
};

export type Web = Site & {
  /** The website, without a slash at its end. */
  url: string;
  visit: Visit;
  /** Where the pictures go. */
  folder: string;
  /** An epoch that everybody could claim from, and the account with the largest payout. */
  sample: () => Promise<Sample>;
  /** Epochs in every state that lasts. */
  examples: () => Promise<Examples>;
  /** One look at every page. Several flows judge what it has found. */
  tour: () => Promise<Tour>;
  /** The wallets of the first payout of production. Elsewhere there are none. */
  canary: readonly HDAccount[];
  /** Null where nothing may be created. */
  lab: Lab | null;
};

export type Flow = Scenario<Web>;

/** For flows that change something. They only run on the test networks, and those have wallets for it. */
export const labOf = ({ lab }: Web): Lab => present(lab, "TEST_MNEMONIC is missing, and nothing can be created without it");

/** Puts one of the wallets of ops into a browser. */
export const walletOf = ({ client, config }: Lab, wallet: Wallet): BrowserWallet => new BrowserWallet({ wallet, client, chainId: config.chainId });

/** Gives everybody the same result, as `once` does, but forgets a failure, so that whoever comes next tries again. */
export function keep<T>(make: () => Promise<T>): () => Promise<T> {
  let made: Promise<T> | null = null;
  return () => {
    if (made === null) {
      made = make();
      made.catch(() => {
        made = null;
      });
    }
    return made;
  };
}

export function shareLab(world: ChainWorld): Lab {
  const { api, client, link, minter } = world;
  const wallets = Array.from({ length: VISITORS }, () => new Wallet(privateKeyToAccount(generatePrivateKey()), link));
  const payday = keep(() => preparePayday(world, wallets.map(({ address }) => address)));
  const turns = { visitors: 0, contracts: 0 };
  /** Waits until the website can know what this account is owed. */
  const amountsOf = async (account: Address) => {
    const { ether, dollars } = await payday();
    await api.until(`/v1/accounts/${account}/payouts?status=claimable`, accountPayoutsResponse, `${account} can claim both payouts`, ({ items }) =>
      [ether, dollars].every(({ address }) => items.some(({ distributor }) => distributor === address)));
    return { ether: shareOf(ether.policy, POOL, account), dollars: shareOf(dollars.policy, DOLLARS, account) };
  };
  return {
    ...world, payday,
    holding: keep(() => prepareHolding(world)),
    nextVisitor: async () => {
      const wallet = present(wallets[turns.visitors++], `there are only ${VISITORS} visitors`);
      return { wallet, ...(await amountsOf(wallet.address)) };
    },
    nextContract: async () => {
      const { contracts } = await payday();
      const contract = present(contracts[turns.contracts++], `there are only ${CONTRACTS} contracts`);
      return { ...contract, ...(await amountsOf(contract.address)) };
    },
    giveGas: async (to) => {
      await minter.send({ to, value: priceOf(VISITOR_USAGE, await readGasPrices(client)) });
    },
  };
}

async function preparePayday(world: ChainWorld, accounts: readonly Address[]): Promise<Payday> {
  const { builds, dollar } = world;
  const contracts = await Promise.all(Array.from({ length: CONTRACTS }, async () => {
    const owner = world.nextIssuer();
    return { owner, address: await owner.deploy(creationCode(builds.contracts.RejectingWallet, [owner.address])) };
  }));
  const everybody = [...accounts, ...contracts.map(({ address }) => address), ...Array.from({ length: OTHERS }, newAddress)];
  const shares = everybody.map((account, i) => ({ account, share: BigInt(i + 1) }));
  const start = async (name: string, policy: FixedPolicy, change: { pool: bigint; asset?: Address }): Promise<Paying<FixedPolicy>> => {
    const { address, issuer } = await startPaying(world, NOWHERE, await publishRules(world, policy), { claimWindow: CLAIM_WINDOW, ...change });
    await Promise.all([untilOpen(world, address), nameDistributor(world, issuer, address, name)]);
    return { address, issuer, policy, name };
  };
  const word = randomWord();
  const [ether, dollars] = await Promise.all([
    start(`Web suite ${word}`, fixedRules(world, shares), { pool: POOL }),
    start(`Web suite ${word}, in dollars`, fixedRules(world, shares, { asset: dollar.address, minPool: 1_000_000n }), { pool: DOLLARS, asset: dollar.address }),
  ]);
  return { ether, dollars, contracts };
}

/** Of somebody whom nobody knows. The key is gone at once. */
export const newAddress = (): Address => lowercase(privateKeyToAddress(generatePrivateKey()));

/** Different in every run, because in the rehearsal nobody hides what earlier ones have left. */
const randomWord = () => toHex(crypto.getRandomValues(new Uint8Array(3))).slice(2);

const shareOf = (policy: FixedPolicy, pool: bigint, account: Address): bigint =>
  present(splitPool(pool, policy).get(account), `${account} has no share`);

/** Signs a profile as the page for issuers does. */
export async function nameDistributor({ api, config }: Pick<Site, "api" | "config">, issuer: Wallet, distributor: Address, name: string): Promise<void> {
  const page = `/v1/distributors/${distributor}`;
  const { profileNonce: nonce } = await api.until(page, distributorResponse, "the distributor exists", (answer) => answer);
  const deadline = Math.floor(Date.now() / 1_000) + 300;
  const texts = { name, description: "Made by the acceptance suite of Azara, and worth nothing.", website: "https://example.org/" };
  const signature = await issuer.account.signTypedData({
    domain: signatureDomain(config.chainId, distributor), types: SIGNATURE_TYPES, primaryType: "Profile",
    message: { ...texts, nonce: BigInt(nonce), deadline: BigInt(deadline) },
  });
  await api.post(`${page}/profile`, { ...texts, nonce, deadline, signature }, acceptedResponse);
}

async function prepareHolding(world: ChainWorld): Promise<Holding> {
  const { builds, client, minter, pace, stranger } = world;
  const [token, excluded] = await Promise.all([
    minter.deploy(creationCode(builds.contracts.StagingToken, [minter.address])),
    stranger.deploy(creationCode(builds.contracts.RejectingWallet, [stranger.address])),
  ]);
  const holders = new Map(BALANCES.map((balance, i) => [recipientOf(world, i).address, balance]));
  for (const [to, amount] of [...holders, [excluded, 10_000n * TOKEN], [NOBODY, 1_000n * TOKEN]] as const) {
    await minter.send({ to: token, data: encodeFunctionData({ abi: mintAbi, functionName: "mint", args: [to, amount] }) });
  }
  const policy = holderRules(world, token, [excluded, NOBODY]);
  const policyHash = await publishRules(world, policy);
  const issuer = world.nextIssuer();
  const startAt = (await client.getBlock()).timestamp + pace.headStart;
  const { address } = await createDistributor(world, NOWHERE, { issuer, policyHash, startAt, claimWindow: CLAIM_WINDOW });
  await payIn(NOWHERE, issuer, address, POOL_FOR_HOLDERS);
  const name = `Web suite ${randomWord()}, for holders`;
  await Promise.all([untilOpen(world, address), nameDistributor(world, issuer, address, name)]);
  return { address, issuer, policy, name, token, symbol: "StagingToken", holders, excluded };
}

/** Whether an account has its payout, as the contract itself says. */
export function hasClaimed({ client, link }: ChainWorld, distributor: Address, account: Address, id = 1n): Promise<boolean> {
  return readNow(link, (blockNumber) =>
    client.readContract({ abi: distributorAbi, address: distributor, functionName: "hasClaimed", args: [id, account], blockNumber }));
}
