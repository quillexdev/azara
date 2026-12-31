// Only for checks on the workbench: everything in this file is made up. Nothing bundles or deploys it.
//
// Builds the data that fixture-api.mjs serves. Ledgers, roots, tree positions and proofs come from
// the real engine in @azara/protocol, so recomputing an epoch of the fixture works.
import { computeEpoch, hashPolicy, keccak256Hex, parseAmount, proofAt, writeLedger, ZERO_ADDRESS } from "@azara/protocol";

export const CHAIN_ID = 46630;
export const FACTORY = "0xfac70000000000000000000000000000000000a1";
/** Has payouts in every state, and is the issuer of the first distributors. */
export const VISITOR = "0x52fa8a7bd1c4e0f1a2b3c4d5e6f708192a3b91c4";
/** A contract that several keys control. */
export const MULTISIG = "0x5afe00000000000000000000000000000000beef";

const HOUR = 3_600;
const DAY = 24 * HOUR;
const WEEK = 7 * DAY;
const MONTH = 30 * DAY;
const BLOCKS_PER_SECOND = 10n;
const BURN = "0x000000000000000000000000000000000000dead";

export const hash = (label) => keccak256Hex(Buffer.from(label));
export const address = (label) => `0x${hash(label).slice(-40)}`;
/** Between 0 and 1, and always the same for the same label. */
const chance = (label) => Number(BigInt(hash(label)) >> 204n) / 2 ** 52;
export const blockAt = (time) => 20_000_000n + BigInt(time - 1_760_000_000) * BLOCKS_PER_SECOND;

const asset = (symbol, name, decimals, at) => ({ address: at ?? address(`token ${symbol}`), symbol, name, decimals });
export const ETH = asset("ETH", "Ether", 18, ZERO_ADDRESS);
export const WETH = asset("WETH", "Wrapped Ether", 18, "0x7943e237c7f95da44e0301572d358911207852fa");
export const USDG = asset("USDG", "Global Dollar", 6);
const ROSE = asset("ROSE", "Rose", 18);
// Strangers choose names and symbols. The API passes on up to 40 letters, and they need no space.
const FERN = asset("BRACKENFERNLADYFERNHARTSTONGUEMAIDENHAIR", "Bracken and Fern Exchange", 18);
const GIANT = asset("GIANTSEQUOIAREDWOODCYPRESSHEMLOCKJUNIPER", "A token without decimals", 0);
/** Somebody has made another token with the name of ROSE. */
const TWIN = asset("ROSE", "Rose", 18, address("another token ROSE"));

/** A recipient that is a contract and rejects ETH. Only `claimTo` pays it. */
export const REJECTING = address("ROSE holder 9");
/** A recipient whose address the issuer of USDG has frozen. The token refuses every transfer to it. */
export const FROZEN = address("sage b");
/** A recipient that has never had any ETH, so it can't pay for gas. */
export const PENNILESS = address("ROSE holder 4");

const PUBLISHER = address("publisher");
const ATTESTER = address("attester");
export const OPERATORS = { publisher: PUBLISHER, attester: ATTESTER };
const units = (text, { decimals }) => parseAmount(text, decimals);

/** Balances with a long tail, as real tokens have them. The visitor is the ninth largest holder. */
function holders(token, count) {
  return Array.from({ length: count }, (_, rank) => {
    const account = rank === 8 ? VISITOR : address(`${token.symbol} holder ${rank}`);
    const tokens = Math.round((900_000 / (rank + 3) ** 0.95) * (0.7 + 0.6 * chance(`${token.symbol} ${rank}`)) * 1_000);
    return { account, balance: BigInt(tokens) * 10n ** 15n };
  });
}

function transfersOf(opening, startBlock, endBlock, count) {
  return Array.from({ length: count }, (_, index) => {
    const from = opening[Math.floor(chance(`from ${index}`) * opening.length)];
    const to = opening[Math.floor(chance(`to ${index}`) * opening.length)];
    const at = startBlock + ((endBlock - startBlock) * BigInt(index)) / BigInt(count);
    // Every sender keeps most of its balance, so no transfer can overdraw it.
    return { block: at, logIndex: index, from: from.account, to: to.account, amount: from.balance / 1_000n };
  });
}

export function makeDistributor(now, { name = null, asset: payout = ETH, periodSeconds = WEEK, periods = 9, ...given }) {
  const label = given.label ?? name;
  const at = given.address ?? address(`distributor ${label}`);
  const createdAt = now - periods * periodSeconds - DAY;
  const startAt = createdAt - (createdAt % DAY) + DAY;
  const { policy: policyRules, recipients } = given;
  const policy = policyRules === undefined ? null : {
    version: "azara-policy-1", chainId: String(CHAIN_ID), asset: payout.address, periodSeconds: String(periodSeconds),
    minPool: "0", minAmount: "0", ...policyRules,
  };
  const policyHash = policy === null ? hash(`unknown policy ${label}`) : hashPolicy(policy);
  return {
    address: at, factory: FACTORY, owner: address(`issuer of ${label}`), pendingOwner: null, asset: payout,
    profile: name === null ? null : { name, description: "", website: null, updatedAt: createdAt + HOUR },
    profileNonce: name === null ? "0" : "1", operators: { ...OPERATORS, azara: true, retired: false },
    reviewPeriod: DAY, claimWindow: MONTH, roleDelay: 10 * 60, staleAfter: 30 * 60, startAt, policyHash, policy,
    recipients: recipients ?? { kind: "unknown" }, pendingPolicy: null, pendingOperators: null,
    totals: { received: "0", claimed: "0", waiting: "0", available: "0" }, nextEpoch: null, hold: null, indexing: null,
    splitters: [], epochCount: 0, maxPool: String(units("5000", payout)), sourceVerified: true, createdAt,
    createdTx: hash(`created ${label}`), ...given.changes,
  };
}

const holdersOf = (token, exclude = [], rules = {}) => ({
  policy: { mode: "holders-twab", token: token.address, exclude: [...exclude].sort(), ...rules },
  recipients: { kind: "holders", token },
});
const fixed = (shares) => ({
  policy: {
    mode: "fixed-split",
    shares: shares.map(([account, share]) => ({ account, share })).sort((a, b) => (a.account < b.account ? -1 : 1)),
  },
  recipients: { kind: "fixed", count: shares.length },
});

/** What the attester says about every point it checks, in its own words. */
function checksOf({ mode }, wrongRoot) {
  const details = [
    `The factory ${FACTORY} created this distributor, and it names this attester.`,
    "The ledger has the hash that the contract stores.",
    "The header of the ledger says the same as the contract.",
    "The ledger follows the policy that the contract applied to this period.",
    "The blocks of the period are the same through this service's own RPC, and final.",
    "The rows are the same as those from this service's own RPC.",
    "The pool is within the limit and what the distributor holds.",
    "The pool pays out what was there.",
    wrongRoot ?? "The second engine computes the same root, total and number of recipients.",
    mode === "fixed-split" ? "The shares come from the policy, so there are no balances to compare." : "The total supply and the compared balances match what the token itself says.",
  ];
  return details.map((detail, index) => ({ id: `A${index + 1}`, passed: detail !== wrongRoot, detail }));
}

/**
 * One epoch with its ledger, its payouts and its proofs. As in the contract, the time decides the
 * status, unless somebody cancelled or closed the epoch. `verdict` is null while the attester
 * hasn't looked at it.
 */
function makeEpoch(now, of, {
  id, index, covered = 1, pool, opening, claimed = 0, isVisitorClaimed = false, cancelledBy = null, isClosed = false, delay = 95,
  verdict = cancelledBy === "attester" ? "cancelled" : cancelledBy === null || cancelledBy === "issuer" ? "attested" : null,
}) {
  const { policy, policyHash, asset: payout } = of;
  const period = Number(policy.periodSeconds);
  const periodStart = of.startAt + index * period;
  const periodEnd = periodStart + covered * period;
  const [startBlock, endBlock] = [blockAt(periodStart), blockAt(periodEnd)];
  const common = {
    chainId: BigInt(CHAIN_ID), distributor: of.address, epochId: BigInt(id), policyHash, startBlock, endBlock, pool,
    periodStart: BigInt(periodStart), periodEnd: BigInt(periodEnd), minAmount: BigInt(policy.minAmount),
  };
  const ledger = writeLedger(
    policy.mode === "fixed-split"
      ? { ...common, mode: policy.mode, shares: policy.shares.map(({ account, share }) => ({ account, share: BigInt(share) })) }
      : {
          ...common, mode: policy.mode, token: policy.token, exclude: policy.exclude, opening,
          transfers: opening.length < 20 ? [] : transfersOf(opening, startBlock, endBlock, 300),
        },
  );
  const result = computeEpoch(ledger);
  const label = `${of.address} ${id}`;
  const proposedAt = periodEnd + delay;
  const checkedAt = proposedAt + 140;
  const claimableAt = verdict === "attested" ? checkedAt + of.reviewPeriod : null;
  const expiresAt = claimableAt === null ? null : claimableAt + of.claimWindow;
  const status =
    cancelledBy !== null ? "cancelled"
    : isClosed ? "closed"
    : claimableAt === null ? (now > proposedAt + of.staleAfter ? "stale" : "proposed")
    : now < claimableAt ? "review" : now < expiresAt ? "open" : "ended";
  const wasOpen = ["open", "ended", "closed"].includes(status);
  const payouts = result.payouts
    .map(({ account, weight, amount, treeIndex }) => {
      const isClaimed = account === VISITOR ? isVisitorClaimed : chance(`${label} ${account}`) < claimed;
      const claim = { txHash: hash(`claim ${label} ${account}`), sentTo: account, at: Math.min(now, (claimableAt ?? now) + 5 * HOUR) };
      return { account, weight, amount, treeIndex, claim: wasOpen && isClaimed ? claim : null };
    })
    .sort((a, b) => (a.amount === b.amount ? (a.account < b.account ? -1 : 1) : a.amount > b.amount ? -1 : 1));
  const taken = payouts.filter(({ claim }) => claim !== null);
  const overview = {
    id, status, periodStart, periodEnd, periodsCovered: covered, pool: String(pool), total: String(result.total),
    claimed: String(taken.reduce((sum, { amount }) => sum + amount, 0n)), recipients: payouts.length,
    claimedCount: taken.length, proposedAt, claimableAt, expiresAt,
  };
  const wrongRoot = verdict === null || verdict === "attested" ? null : `The root is ${result.root}, and should be ${hash(`other root ${label}`)}.`;
  return {
    summary: overview,
    detail: {
      distributor: of.address, distributorName: of.profile?.name ?? null, asset: payout, ...overview, root: result.root,
      dataHash: result.dataHash, policyHash, policy, payees: of.recipients, dust: String(result.dust), startBlock: String(startBlock),
      endBlock: String(endBlock), dataUri: `https://api.example/v1/ledgers/${result.dataHash}`, ledgerBytes: ledger.length,
      tx: {
        propose: hash(`propose ${label}`), attest: verdict === "attested" ? hash(`attest ${label}`) : null,
        cancel: cancelledBy === null ? null : hash(`cancel ${label}`), close: isClosed ? hash(`close ${label}`) : null,
      },
      cancelledBy, cancelledAt: cancelledBy === null ? null : checkedAt + (cancelledBy === "anyone" ? of.staleAfter : 600),
      review: verdict === null ? null : { verdict, checks: checksOf(policy, wrongRoot), checkedAt },
      // Somebody had installed an engine then that nobody has described.
      engines: { publisher: "TypeScript", ...(id === 1 ? { attester: null, attesterLevel: "unknown" } : { attester: "Rust", attesterLevel: "rust" }) },
    },
    payouts: payouts.map((payout) => ({ ...payout, weight: String(payout.weight), amount: String(payout.amount) })),
    proof: (treeIndex) => proofAt(result.tree, treeIndex),
    ledger,
  };
}

/** What Azara knows about an epoch without its ledger: only what is on chain. */
function withoutLedger({ summary, detail }, changes = {}) {
  return { summary, detail: { ...detail, ledgerBytes: null, ...changes }, payouts: [], ledger: null };
}
const madeByOthers = (epoch, changes) =>
  withoutLedger(epoch, { review: null, engines: { publisher: null, attester: null, attesterLevel: "unknown" }, ...changes });

/** Azara deletes the ledger of a cancelled epoch once its period has a newer one, unless the attester refused it. */
function isReplaced({ summary, detail }, epochs) {
  return summary.status === "cancelled" && detail.cancelledBy !== "attester"
    && epochs.some((other) => other.summary.periodStart === summary.periodStart && other.summary.id > summary.id);
}

/** On the first epoch by new rules, the last one before it. Cancelled epochs are passed over. */
function rulesChangedAfter({ summary: { id }, detail: { policyHash } }, epochs) {
  const before = epochs.findLast(({ summary }) => summary.id < id && summary.status !== "cancelled");
  return before === undefined || before.detail.policyHash === policyHash ? null : before.summary.id;
}

/** Adds up what the list and the detail page say about money, and describes the running period or else the first one. */
export function settle(now, of, epochs, available) {
  const sum = (items) => items.reduce((total, value) => total + BigInt(value), 0n);
  const claimed = sum(epochs.map(({ summary }) => summary.claimed));
  const waiting = sum(epochs.filter(({ summary }) => ["review", "open"].includes(summary.status)).map(({ summary }) => BigInt(summary.total) - BigInt(summary.claimed)));
  of.totals = { received: String(claimed + waiting + available), claimed: String(claimed), waiting: String(waiting), available: String(available) };
  of.epochCount = epochs.length;
  if (of.policy !== null) {
    const period = Number(of.policy.periodSeconds);
    const periodStart = of.startAt + Math.max(0, Math.floor((now - of.startAt) / period)) * period;
    const pool = available < BigInt(of.maxPool) ? available : BigInt(of.maxPool);
    of.nextEpoch = {
      periodStart, periodEnd: periodStart + period, periodsCovered: 1, pool: String(pool), minPool: of.policy.minPool,
      belowMinimum: pool < BigInt(of.policy.minPool), rolledOver: null,
    };
  }
  for (const epoch of epochs) for (const part of [epoch.summary, epoch.detail]) part.rulesChangedAfter = rulesChangedAfter(epoch, epochs);
  return { of, epochs: epochs.map((epoch) => (isReplaced(epoch, epochs) ? withoutLedger(epoch) : epoch)) };
}

export function createWorld(now) {
  const entries = [];
  const add = (of, epochs = [], available = 0n) => entries.push(settle(now, of, epochs, available));
  const epoch = (of, given) => makeEpoch(now, of, given);

  // Every status an epoch can have after its proposal, and enough recipients for a full branch.
  const rose = makeDistributor(now, {
    name: "Rose Garden", periods: 8, changes: { owner: VISITOR, claimWindow: 40 * DAY },
    ...holdersOf(ROSE, [address("rose pool"), address("rose treasury"), BURN], { minAmount: String(units("0.00001", ETH)) }),
  });
  rose.profile = {
    ...rose.profile, description: "Half of all trading fees go back to the people who hold ROSE.", website: "https://rose.example",
  };
  const roses = holders(ROSE, 1_260);
  add(rose, [
    epoch(rose, { id: 1, index: 0, isClosed: true, pool: units("4.2", ETH), opening: roses, claimed: 0.93, isVisitorClaimed: true }),
    epoch(rose, { id: 2, index: 1, pool: units("3.75", ETH), opening: roses, claimed: 0.88 }),
    epoch(rose, { id: 3, index: 2, pool: units("9", ETH), opening: roses, cancelledBy: "issuer" }),
    epoch(rose, { id: 4, index: 2, delay: 5 * HOUR, pool: units("9", ETH), opening: roses, claimed: 1, isVisitorClaimed: true }),
    epoch(rose, { id: 5, index: 3, pool: units("5.1", ETH), opening: roses, cancelledBy: "attester" }),
    epoch(rose, { id: 6, index: 3, covered: 3, pool: units("16.8", ETH), opening: roses, claimed: 0.62 }),
    epoch(rose, { id: 7, index: 6, covered: 2, pool: units("6.4", ETH), opening: roses }),
  ], units("2.318845120093711", ETH));

  // A long name, a long symbol, a scheduled change of everything, and two splitters. The second one was made later.
  const fern = makeDistributor(now, {
    name: "The Fern and Bracken Exchange Fee Return", asset: WETH, periodSeconds: MONTH, periods: 3,
    ...holdersOf(FERN, [address("fern pool"), BURN]), changes: { owner: VISITOR, pendingOwner: address("new owner"), claimWindow: 3 * MONTH },
  });
  const nextPolicy = { ...fern.policy, periodSeconds: String(WEEK), minPool: String(units("0.5", WETH)), exclude: [address("fern pool"), address("fern vault"), BURN].sort() };
  fern.pendingPolicy = { policyHash: hashPolicy(nextPolicy), effectiveAt: now + 3 * DAY, policy: nextPolicy, recipients: fern.recipients };
  fern.pendingOperators = { publisher: address("new publisher"), attester: address("new attester"), effectiveAt: now + 5 * DAY };
  fern.splitters = [1_250, 5_000].map((shareBps, index) => ({
    address: address(`splitter ${shareBps}`), beneficiary: address(`beneficiary ${shareBps}`), shareBps,
    totalReceived: String(units("120.5", WETH)), totalShared: String((units("120.5", WETH) * BigInt(shareBps)) / 10_000n),
    createdTx: index === 0 ? fern.createdTx : hash(`splitter ${shareBps}`),
  }));
  const ferns = holders(FERN, 31);
  add(fern, [epoch(fern, { id: 1, index: 0, pool: units("48.123456789012345678", WETH), opening: ferns, claimed: 0.3 })], units("0.000000000000000001", WETH));

  // A fixed list that pays every day, long enough for a second page of epochs. The last one was proposed four
  // minutes ago, and more has come in than the next one can pay out.
  const sage = makeDistributor(now, {
    name: "Sage Collective", asset: USDG, periodSeconds: DAY, periods: 40, changes: { reviewPeriod: 2 * DAY },
    ...fixed([[VISITOR, "5000"], [address("sage a"), "3500"], [FROZEN, "1500"]]),
  });
  add(sage, Array.from({ length: 40 }, (_, index) => {
    const pool = units(String(180 + Math.floor(chance(`sage ${index}`) * 900)), USDG);
    const isNew = index === 39 ? { verdict: null, delay: now - 240 - (sage.startAt + 40 * DAY) } : {};
    return epoch(sage, { id: index + 1, index, pool, claimed: 0.8, isVisitorClaimed: index < 36 && index > 4, ...isNew });
  }), units("5412.5", USDG));

  // More claims for each recipient than fit into one transaction.
  const bramble = makeDistributor(now, {
    name: "Bramble", asset: USDG, periodSeconds: DAY, periods: 44, changes: { claimWindow: 2 * MONTH }, ...fixed([[address("bramble a"), "1"], [address("bramble b"), "1"]]),
  });
  add(bramble, Array.from({ length: 43 }, (_, index) => epoch(bramble, { id: index + 1, index, pool: units(String(20 + index), USDG) })), units("18", USDG));

  // One recipient, the smallest amounts there are, and the largest.
  const solo = makeDistributor(now, { name: "Solo", ...fixed([[address("solo"), "1"]]) });
  add(solo, [epoch(solo, { id: 1, index: 6, pool: units("0.25", ETH) })]);
  const moss = makeDistributor(now, { name: "Moss", ...fixed([[VISITOR, "1"], [address("moss a"), "1"], [address("moss b"), "2"]]) });
  add(moss, [epoch(moss, { id: 1, index: 6, pool: 5n })], 3n);
  // Azara hasn't checked this asset, so it proposes no epochs, and the directory leaves the distributor out. Only its
  // owner and its recipients find it.
  const giant = makeDistributor(now, {
    name: "Giantsequoiaredwoodcypresshemlockjuniper", asset: GIANT, ...fixed([[VISITOR, "3"], [address("giant a"), "4"]]),
    changes: { owner: VISITOR, maxPool: "0" },
  });
  add(giant, [epoch(giant, { id: 1, index: 6, pool: 7n * 10n ** 30n, claimed: 1 })], 123_456_789_012n);

  // Its issuer hasn't given it a name.
  const nameless = makeDistributor(now, { label: "nameless", ...fixed([[VISITOR, "1"], [address("nameless a"), "1"]]) });
  add(nameless, [epoch(nameless, { id: 1, index: 6, pool: units("0.031", ETH) })]);

  // Nothing can be computed, for one reason after the other.
  add(makeDistributor(now, { label: "unnamed", changes: { hold: { code: "POLICY_UNKNOWN", periodStart: now - WEEK, epochId: null } } }), [], units("1.5", ETH));
  for (const [name, code] of [
    ["Tansy Labs", "RECONCILIATION_FAILED"], ["Clover", "CAPACITY_EXCEEDED"], ["Mallow", "POLICY_MISMATCH"],
  ]) {
    add(makeDistributor(now, { name, ...holdersOf(ROSE), changes: { hold: { code, periodStart: now - WEEK, epochId: null } } }), [], units("0.8", ETH));
  }
  for (const [name, code, cancelledBy] of [["Sorrel", "ATTESTER_REJECTED", "attester"], ["Yarrow", "CANCELLED_BY_ISSUER", "issuer"]]) {
    const held = makeDistributor(now, { name, ...holdersOf(ROSE) });
    const stopped = epoch(held, { id: 1, index: 7, pool: units("2", ETH), opening: roses.slice(0, 60), cancelledBy });
    held.hold = { code, periodStart: stopped.summary.periodStart, epochId: 1 };
    add(held, [stopped], units("2", ETH));
  }
  // Three proposals for one period. Two are cancelled, and the attester is in doubt about the last.
  const thistle = makeDistributor(now, { name: "Thistle", ...holdersOf(ROSE) });
  const few = { index: 7, pool: units("1", ETH), opening: roses.slice(0, 12) };
  add(thistle, [
    epoch(thistle, { ...few, id: 1, cancelledBy: "publisher" }),
    epoch(thistle, { ...few, id: 2, delay: HOUR, cancelledBy: "anyone" }),
    epoch(thistle, { ...few, id: 3, delay: 2 * HOUR, verdict: "rechecking" }),
  ], units("1", ETH));

  // Its issuer has moved the rules to another token with the same symbol, stopped the first epoch by them, and has
  // scheduled the old rules again.
  const twins = { name: "Larkspur", changes: { claimWindow: 2 * MONTH } };
  const before = makeDistributor(now, { ...twins, ...holdersOf(ROSE, [address("rose pool"), BURN]) });
  const larkspur = makeDistributor(now, { ...twins, ...holdersOf(TWIN, [address("rose pool"), address("rose treasury")]) });
  larkspur.pendingPolicy = { policyHash: before.policyHash, effectiveAt: now + 2 * DAY, policy: before.policy, recipients: before.recipients };
  const onlyOne = { index: 6, pool: units("3", ETH), opening: [{ account: address("larkspur wallet"), balance: 10n ** 24n }] };
  add(larkspur, [
    epoch(before, { id: 1, index: 0, pool: units("2.4", ETH), opening: roses.slice(0, 8), claimed: 0.9 }),
    epoch(before, { id: 2, index: 1, covered: 5, pool: units("7.1", ETH), opening: roses.slice(0, 8), claimed: 0.6 }),
    epoch(larkspur, { ...onlyOne, id: 3, cancelledBy: "issuer" }),
    epoch(larkspur, { ...onlyOne, id: 4, covered: 2, delay: HOUR, claimed: 1 }),
  ], units("0.7", ETH));

  // A list as long as it can be. In the scheduled one, ten of them make way for ten others, and one of those gets much more.
  const crowd = Array.from({ length: 510 }, (_, index) => [address(`primrose ${index}`), String(1 + Math.floor(chance(`primrose ${index}`) * 900))]);
  const primrose = makeDistributor(now, { name: "Primrose", asset: USDG, ...fixed(crowd.slice(0, 500)) });
  const later = makeDistributor(now, { label: "later", asset: USDG, ...fixed([...crowd.slice(10, 509), [address("primrose 509"), "40000"]]) });
  primrose.pendingPolicy = { policyHash: later.policyHash, effectiveAt: now + 4 * DAY, policy: later.policy, recipients: later.recipients };
  add(primrose, [epoch(primrose, { id: 1, index: 7, pool: units("2600", USDG), claimed: 0.4 })], units("350", USDG));

  // Its token is still being read, its new rules pay a fixed list, and the visitor can take it over.
  const { policy, policyHash, recipients } = makeDistributor(now, { label: "new rules", ...fixed([[VISITOR, "3"], [address("juniper a"), "2"]]) });
  add(makeDistributor(now, {
    name: "Juniper", ...holdersOf(FERN, [], { minPool: String(units("1", ETH)) }),
    changes: {
      indexing: { token: FERN.address, percent: 42 }, pendingOwner: VISITOR,
      pendingPolicy: { policyHash, effectiveAt: now + 6 * DAY, policy, recipients },
    },
  }), [], units("0.4", ETH));

  // Issuers with operators of their own. The second one never published its rules, and an address of a file can be anything.
  const others = { operators: { publisher: address("p2"), attester: address("a2"), azara: false, retired: false }, sourceVerified: false };
  const oxalis = makeDistributor(now, { name: "Oxalis", ...holdersOf(ROSE), changes: others });
  add(oxalis, [madeByOthers(epoch(oxalis, { ...few, id: 1, claimed: 0.5 }), { dataUri: "https://ledgers.example/oxalis/1" })]);
  const foxglove = makeDistributor(now, { name: "Foxglove", ...holdersOf(ROSE), changes: others });
  const unknown = { policy: null, recipients: { kind: "unknown" } };
  add({
    ...foxglove, ...unknown, pendingPolicy: { policyHash: hash("another unknown policy"), effectiveAt: now + 2 * DAY, ...unknown },
  }, [madeByOthers(epoch(foxglove, { ...few, id: 1, index: 8 }), { policy: null, payees: unknown.recipients, dataUri: "javascript:alert(document.domain)" })]);

  // Enough others for a second page of the directory. Two of them stopped paying a while ago.
  for (let index = 1; index <= 18; index++) {
    const meadow = makeDistributor(now, { name: `Meadow ${index}`, periods: 9 + index, ...holdersOf(ROSE) });
    const epochs = index > 2 ? [] : [epoch(meadow, { ...few, id: 1, index: 0, claimed: 0.9, isClosed: index === 2 })];
    // A page has to believe the API that this ledger is too large for a browser. The file itself is small.
    if (index === 1) epochs[0].detail.ledgerBytes = 61_400_000;
    // Anybody may finish this change.
    if (index === 3) meadow.pendingOperators = { publisher: address("p3"), attester: address("a3"), effectiveAt: now - HOUR };
    // Azara had other operators when these two were created. The issuer of the second one has scheduled the new ones.
    if (index === 4 || index === 5) meadow.operators = { publisher: address("old publisher"), attester: address("old attester"), azara: false, retired: true };
    if (index === 5) meadow.pendingOperators = { ...OPERATORS, effectiveAt: now + 2 * DAY };
    // The first of these has new rules that count since the running period began. Those of the second came too late for it.
    const began = meadow.startAt + (9 + index) * WEEK;
    if (index === 6 || index === 7) meadow.pendingPolicy = { policyHash, effectiveAt: index === 6 ? began : began + 1, policy, recipients };
    // Here the epoch right before the new rules can still be stopped.
    if (index === 8) {
      meadow.pendingPolicy = { policyHash, effectiveAt: began, policy, recipients };
      epochs.push(epoch(meadow, { ...few, id: 1, index: 16 }));
    }
    const hasJoined = index > 8 && index < 12;
    add(meadow, epochs, hasJoined ? units("0.003", ETH) : 0n);
    // The last period of these has joined the running one: the first and the third had nobody to pay, and the second had
    // too little at that time. For the third, the running period has just ended as well.
    if (hasJoined) {
      const periodEnd = index === 11 ? now - 10 * 60 - WEEK : meadow.nextEpoch.periodStart;
      Object.assign(meadow.nextEpoch, { periodStart: periodEnd - WEEK, periodEnd, rolledOver: index === 10 ? "TOO_LITTLE" : "NO_RECIPIENTS" });
    }
  }

  return { now, entries, roses };
}

const BUSY = asset("BUSY", "Busy", 18);
const REBASE = asset("REBASE", "Rebasing", 18);
/** Tokens that the preflight refuses, by the reason it gives. */
export const UNUSABLE_TOKENS = { CAPACITY: BUSY.address, BALANCES_DONT_RECONCILE: REBASE.address, NOT_ERC20: address("no token") };
export const TOKENS = [WETH, USDG, ROSE, FERN, GIANT, BUSY, REBASE, TWIN];

/** What a wizard asks about a token before it is used. */
export function preflight(token, { roses }) {
  const found = [ROSE, FERN, BUSY, REBASE, TWIN].find((item) => item.address === token) ?? null;
  const reasons = { BUSY: ["CAPACITY"], REBASE: ["BALANCES_DONT_RECONCILE"] }[found?.symbol] ?? (found === null ? ["NOT_ERC20"] : []);
  const isBusy = reasons.includes("CAPACITY");
  const holder = (at, name, shareOfSupplyBps, isBurn = false) => ({
    address: at, name, shareOfSupplyBps, isBurn, balance: String(roses[0].balance * BigInt(shareOfSupplyBps)),
  });
  return {
    token: found, eligible: reasons.length === 0, reasons,
    totalSupply: found === null ? null : String(roses[0].balance * 10_000n), transfers24h: found === null ? null : isBusy ? 910_000 : 1_240,
    projections: found === null ? [] : [DAY, WEEK, MONTH].map((periodSeconds) => {
      const transfers = (isBusy ? 910_000 : 1_240) * (periodSeconds / DAY);
      return { periodSeconds, transfers, fits: transfers <= 500_000 };
    }),
    contracts: found === null ? [] : [
      holder(address("rose pool"), "UniswapV3Pool", 1_840), holder(address("rose treasury"), null, 900), holder(BURN, null, 312, true),
    ],
    // One of the two usable tokens has a history that is too long to find its largest holders.
    contractsAmong: found === FERN ? "active-accounts" : "largest-holders",
  };
}
