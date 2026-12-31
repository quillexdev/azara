// Only for checks on the workbench: what transactions and posts change in the made-up world. Nothing
// bundles or deploys it.
//
// A transaction is refused for the reasons that a page has to explain. The contracts check much more,
// and their own tests cover that. The API knows of every change at once, unlike the real one.
import { hashPolicy, parsePolicy, ZERO_ADDRESS } from "@azara/protocol";
import { distributorAbi, EPOCH_STATUSES, factoryAbi, splitterAbi } from "@azara/protocol/abi";
import { encodeAbiParameters, encodeErrorResult, encodeEventTopics, getAbiItem } from "viem";
import { address, ETH, FACTORY, FROZEN, makeDistributor, OPERATORS, PENNILESS, REJECTING, settle, TOKENS, USDG } from "./fixture-world.mjs";

export class Revert extends Error {
  /** Without a name the contract gives no reason. */
  constructor(errorName, args, abi = distributorAbi) {
    super("execution reverted");
    this.code = 3;
    this.data = errorName === undefined ? "0x" : encodeErrorResult({ abi, errorName, args });
  }
}

const now = () => Math.floor(Date.now() / 1_000);

export function logOf(at, abi, eventName, args) {
  const inputs = getAbiItem({ abi, name: eventName }).inputs.filter(({ indexed }) => !indexed);
  return { address: at, topics: encodeEventTopics({ abi, eventName, args }), data: encodeAbiParameters(inputs, inputs.map(({ name }) => args[name])) };
}

/** Everybody starts with a quarter of each token, except for the one who has nothing, and the contract that rejects ETH. */
export function balanceOf({ balances }, token, account) {
  const hasNone = account === PENNILESS || (account === REJECTING && token === ETH);
  return balances.get(`${token.address} ${account}`) ?? (hasNone ? 0n : (25n * 10n ** BigInt(token.decimals)) / 100n);
}

export const move = (world, token, from, to, amount) => () => {
  for (const [account, change] of [[from, -amount], [to, amount]]) {
    world.balances.set(`${token.address} ${account}`, balanceOf(world, token, account) + change);
  }
};

const STATUS_NAMES = { stale: "Stale", proposed: "Proposed", review: "Review", open: "Open", ended: "Ended", cancelled: "Cancelled", closed: "Closed" };
export const statusOf = (epoch) => EPOCH_STATUSES.indexOf(STATUS_NAMES[epoch?.summary.status] ?? "None");

/** The list and the page of an epoch say the same. */
function changeEpoch({ summary, detail }, changes) {
  Object.assign(summary, changes);
  Object.assign(detail, changes);
}

function claim({ of, epochs }, id, account, to) {
  const epoch = epochs.find(({ summary }) => summary.id === Number(id));
  const payout = epoch?.payouts.find((item) => item.account === account);
  if (epoch?.summary.status !== "open") throw new Revert("WrongStatus", [id, statusOf(epoch)]);
  if (payout === undefined) throw new Revert("InvalidProof");
  if (payout.claim !== null) throw new Revert("AlreadyClaimed");
  if (to === REJECTING && of.asset.address === ZERO_ADDRESS) throw new Revert("TransferFailed");
  if (to === FROZEN && of.asset.address === USDG.address) throw new Revert();
  return (txHash) => {
    const amount = BigInt(payout.amount);
    payout.claim = { txHash, sentTo: to, at: now() };
    const { claimed, claimedCount } = epoch.summary;
    changeEpoch(epoch, { claimed: String(BigInt(claimed) + amount), claimedCount: claimedCount + 1 });
    of.totals.claimed = String(BigInt(of.totals.claimed) + amount);
    of.totals.waiting = String(BigInt(of.totals.waiting) - amount);
    return [logOf(of.address, distributorAbi, "Claimed", { epochId: id, account, to, amount })];
  };
}

const isStoppable = (epoch) => ["proposed", "stale", "review"].includes(epoch?.summary.status);

function cancel({ of, epochs }, id, from) {
  const epoch = epochs.find(({ summary }) => summary.id === Number(id));
  if (!isStoppable(epoch)) throw new Revert("WrongStatus", [id, statusOf(epoch)]);
  const by = { [of.owner]: "issuer", [of.operators.publisher]: "publisher", [of.operators.attester]: "attester" }[from] ?? "anyone";
  if (by === "anyone" && epoch.summary.status !== "stale") throw new Revert("NotAllowed");
  return (txHash) => {
    changeEpoch(epoch, { status: "cancelled" });
    Object.assign(epoch.detail, { cancelledBy: by, cancelledAt: now(), tx: { ...epoch.detail.tx, cancel: txHash } });
    of.totals.available = String(BigInt(of.totals.available) + BigInt(epoch.summary.total));
    const { periodStart, periodEnd, periodsCovered } = epoch.summary;
    if (of.nextEpoch !== null) Object.assign(of.nextEpoch, { periodStart, periodEnd, periodsCovered });
    if (by === "issuer") of.hold = { code: "CANCELLED_BY_ISSUER", periodStart, epochId: Number(id) };
  };
}

/** The API forecasts the next epoch from there on. */
export const nextStartOf = ({ nextEpoch, hold, startAt }) => nextEpoch?.periodStart ?? hold?.periodStart ?? startAt;

/** The scheduled rules, if they count already. Nobody can change any rules while the epoch before those can still be stopped. */
function dueRules({ of, epochs }) {
  const start = nextStartOf(of);
  if (of.pendingPolicy === null || start < of.pendingPolicy.effectiveAt || start > now()) return null;
  if (isStoppable(epochs.at(-1))) throw new Revert("EpochPending", [BigInt(of.epochCount)]);
  return of.pendingPolicy;
}

/** The rules behind a hash, if anybody has published them. */
const rulesOf = ({ policies }, policyHash) => policies.get(policyHash) ?? { policy: null, recipients: { kind: "unknown" } };

/** What each function of a distributor changes. Checks at once, and changes nothing before that is called. */
export function changeDistributor(world, entry, functionName, args, from) {
  const { of } = entry;
  const effectiveAt = now() + of.roleDelay;
  if (functionName === "claim") return claim(entry, args[0], args[1], args[1]);
  if (functionName === "claimTo") return claim(entry, args[0], from, args[3]);
  if (functionName === "cancel") return cancel(entry, args[0], from);
  if (functionName === "applyRoles") {
    if (of.pendingOperators === null) throw new Revert("NothingScheduled");
    const { publisher, attester, effectiveAt: due } = of.pendingOperators;
    if (now() < due) throw new Revert("TooEarly");
    const azara = publisher === OPERATORS.publisher && attester === OPERATORS.attester;
    return () => { Object.assign(of, { operators: { publisher, attester, azara, retired: false }, pendingOperators: null }); };
  }
  if (functionName === "acceptOwnership") {
    if (from !== of.pendingOwner) throw new Revert("OwnableUnauthorizedAccount", [from]);
    return () => { Object.assign(of, { owner: from, pendingOwner: null }); };
  }
  if (from !== of.owner) throw new Revert("OwnableUnauthorizedAccount", [from]);
  switch (functionName) {
    case "schedulePolicy": {
      const due = dueRules(entry);
      return () => {
        if (due !== null) Object.assign(of, { policyHash: due.policyHash, policy: due.policy, recipients: due.recipients });
        of.pendingPolicy = { policyHash: args[0], effectiveAt, ...rulesOf(world, args[0]) };
      };
    }
    case "cancelScheduledPolicy":
      if (dueRules(entry) !== null || of.pendingPolicy === null) throw new Revert("NothingScheduled");
      return () => { of.pendingPolicy = null; };
    case "scheduleRoles":
      return () => { of.pendingOperators = { publisher: args[0], attester: args[1], effectiveAt }; };
    case "cancelScheduledRoles":
      return () => { of.pendingOperators = null; };
    case "transferOwnership":
      return () => { of.pendingOwner = args[0] === ZERO_ADDRESS ? null : args[0]; };
    case "rescue": {
      if (args[0] === of.asset.address) throw new Revert("CannotRescueAsset");
      return move(world, [ETH, ...TOKENS].find((token) => token.address === args[0]), of.address, args[1], args[2]);
    }
    default:
      throw new Error(`the fixture doesn't know ${functionName}`);
  }
}

/** The address follows from the sender and all settings, so nobody can make the same distributor twice. */
export function createDistributor(world, [settings, beneficiary, shareBps], from) {
  const { owner, policyHash } = settings;
  const distributor = address(`made by ${from} ${Object.values(settings).join(" ")}`);
  if (world.entries.some(({ of }) => of.address === distributor)) throw new Revert();
  const splitter = beneficiary === undefined ? null : address(`splitter of ${distributor}`);
  const [reviewPeriod, claimWindow, startAt] = [settings.reviewPeriod, settings.claimWindow, settings.startAt].map(Number);
  const apply = (createdTx) => {
    const asset = [ETH, ...TOKENS].find((token) => token.address === settings.asset);
    const splitters = splitter === null ? [] : [{ address: splitter, beneficiary, shareBps, totalReceived: "0", totalShared: "0", createdTx }];
    const changes = { owner, reviewPeriod, claimWindow, startAt, policyHash, createdAt: now(), createdTx, splitters, ...rulesOf(world, policyHash) };
    world.entries.push(settle(now(), makeDistributor(now(), { label: distributor, address: distributor, asset, changes }), [], 0n));
    return [
      logOf(FACTORY, factoryAbi, "DistributorCreated", { ...settings, distributor, creator: from }),
      ...splitters.map(() => logOf(FACTORY, factoryAbi, "SplitterCreated", { splitter, distributor, beneficiary, shareBps })),
    ];
  };
  return { result: splitter === null ? distributor : [distributor, splitter], apply };
}

/** A tenth of all that had come before has arrived since the last release. After that, nothing new comes. */
const pendingOf = ({ released }, { address: splitter, totalReceived }) => (released.has(splitter) ? 0n : BigInt(totalReceived) / 10n);
const owedOf = ({ withdrawn }, { address: splitter, totalReceived, totalShared }) =>
  BigInt(totalReceived) - BigInt(totalShared) - (withdrawn.get(splitter) ?? 0n);

export const viewsOf = (world, of, splitter) => ({
  distributor: of.address, beneficiary: splitter.beneficiary, shareBps: splitter.shareBps, pending: pendingOf(world, splitter),
  owed: owedOf(world, splitter), totalReceived: BigInt(splitter.totalReceived), totalShared: BigInt(splitter.totalShared),
});

export function release(world, splitter) {
  const amount = pendingOf(world, splitter);
  if (amount === 0n) throw new Revert("NothingToRelease", undefined, splitterAbi);
  return () => {
    splitter.totalReceived = String(BigInt(splitter.totalReceived) + amount);
    splitter.totalShared = String(BigInt(splitter.totalShared) + (amount * BigInt(splitter.shareBps)) / 10_000n);
    world.released.add(splitter.address);
  };
}

export function withdraw(world, { asset }, splitter) {
  const amount = owedOf(world, splitter);
  if (amount === 0n) throw new Revert("NothingToRelease", undefined, splitterAbi);
  const send = move(world, asset, splitter.address, splitter.beneficiary, amount);
  return () => {
    send();
    world.withdrawn.set(splitter.address, (world.withdrawn.get(splitter.address) ?? 0n) + amount);
  };
}

// ------------------------------------------------------- posts

export function publishPolicy({ policies, entries }, body) {
  const policy = parsePolicy(body);
  const token = TOKENS.find((item) => item.address === policy.token);
  const recipients = policy.mode === "fixed-split" ? { kind: "fixed", count: policy.shares.length } : token === undefined ? { kind: "unknown" } : { kind: "holders", token };
  const policyHash = hashPolicy(policy);
  policies.set(policyHash, { policy, recipients });
  // Whoever knew only the hash can read the rules from now on.
  for (const { of } of entries) {
    for (const rules of [of, of.pendingPolicy]) if (rules?.policyHash === policyHash) Object.assign(rules, { policy, recipients });
  }
  return { policyHash };
}

/** False when the signature was made for an earlier profile. */
export function saveProfile(of, { name, description, website, nonce }) {
  if (nonce !== of.profileNonce) return false;
  of.profile = { name, description, website: website === "" ? null : website, updatedAt: now() };
  of.profileNonce = String(BigInt(nonce) + 1n);
  return true;
}
