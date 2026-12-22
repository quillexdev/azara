// Only for checks on the workbench: everything in this file is made up. Nothing bundles or deploys it.
//
// Builds the data that fixture-api.mjs serves. Ledgers, roots, tree positions and proofs come from
// the real engine in @azara/protocol, so recomputing an epoch of the fixture works.
import { computeEpoch, hashPolicy, keccak256Hex, parseAmount, proofAt, writeLedger, ZERO_ADDRESS } from "@azara/protocol";

export const CHAIN_ID = 46630;
export const FACTORY = "0xfac70000000000000000000000000000000000a1";
/** Has payouts in every state, and is the issuer of the first distributors. */
export const VISITOR = "0x52fa8a7bd1c4e0f1a2b3c4d5e6f708192a3b91c4";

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
const FERN = asset("BRACKENFERN", "Bracken and Fern Exchange", 18);
const GIANT = asset("GIANT", "A token without decimals", 0);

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

function makeDistributor(now, { name = null, asset: payout = ETH, periodSeconds = WEEK, periods = 9, ...given }) {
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
    profileNonce: name === null ? "0" : "1", operators: { ...OPERATORS, azara: true },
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

/** One epoch with its ledger, its payouts and its proofs. */
function makeEpoch(of, { id, index, status, pool, covered = 1, opening, claimed = 0, isVisitorClaimed = false, cancelledBy = null }) {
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
  const proposedAt = periodEnd + 95;
  const attestedAt = proposedAt + 140;
  const isAttested = !["proposed", "stale"].includes(status) && cancelledBy !== "attester";
  const claimableAt = isAttested ? attestedAt + of.reviewPeriod : null;
  const expiresAt = claimableAt === null ? null : claimableAt + of.claimWindow;
  const wasOpen = ["open", "ended", "closed"].includes(status);
  const payouts = result.payouts
    .map(({ account, weight, amount, treeIndex }) => {
      const isClaimed = account === VISITOR ? isVisitorClaimed : chance(`${label} ${account}`) < claimed;
      const claim = { txHash: hash(`claim ${label} ${account}`), sentTo: account, at: (claimableAt ?? 0) + 5 * HOUR };
      return { account, weight, amount, treeIndex, claim: wasOpen && isClaimed ? claim : null };
    })
    .sort((a, b) => (a.amount === b.amount ? (a.account < b.account ? -1 : 1) : a.amount > b.amount ? -1 : 1));
  const taken = payouts.filter(({ claim }) => claim !== null);
  const overview = {
    id, status, periodStart, periodEnd, periodsCovered: covered, pool: String(pool), total: String(result.total),
    claimed: String(taken.reduce((sum, { amount }) => sum + amount, 0n)), recipients: payouts.length,
    claimedCount: taken.length, proposedAt, claimableAt, expiresAt,
  };
  const cancelTx = cancelledBy === null ? null : hash(`cancel ${label}`);
  const checks = [
    { id: "policy", passed: true, detail: "The policy hash matches the distributor" },
    { id: "ledger", passed: true, detail: "Rebuilt from another data source, byte for byte the same" },
    { id: "root", passed: cancelledBy !== "attester", detail: cancelledBy === "attester" ? "The second engine reached another root" : "The second engine reached the same root" },
  ];
  return {
    summary: overview,
    detail: {
      distributor: of.address, distributorName: of.profile?.name ?? null, asset: payout, ...overview, root: result.root,
      dataHash: result.dataHash, policyHash, policy, dust: String(result.dust), startBlock: String(startBlock),
      endBlock: String(endBlock), dataUri: `https://api.example/v1/ledgers/${result.dataHash}`, ledgerBytes: ledger.length,
      tx: {
        propose: hash(`propose ${label}`), attest: isAttested ? hash(`attest ${label}`) : null, cancel: cancelTx,
        close: status === "closed" ? hash(`close ${label}`) : null,
      },
      cancelledBy, cancelledAt: cancelledBy === null ? null : attestedAt + 600,
      review: status === "proposed" || status === "stale" ? null : {
        verdict: cancelledBy === "attester" ? "cancelled" : "attested", checks, checkedAt: attestedAt,
      },
      engines: { publisher: "azara-protocol 1.0.0", attester: "azara-engine 1.0.0", attesterLevel: "rust" },
    },
    payouts: payouts.map((payout) => ({ ...payout, weight: String(payout.weight), amount: String(payout.amount) })),
    proof: (treeIndex) => proofAt(result.tree, treeIndex),
    ledger,
  };
}

/** Adds up what the list and the detail page say about money. */
function settle(now, of, epochs, available) {
  const sum = (items) => items.reduce((total, value) => total + BigInt(value), 0n);
  const claimed = sum(epochs.map(({ summary }) => summary.claimed));
  const waiting = sum(epochs.filter(({ summary }) => ["review", "open"].includes(summary.status)).map(({ summary }) => BigInt(summary.total) - BigInt(summary.claimed)));
  of.totals = { received: String(claimed + waiting + available), claimed: String(claimed), waiting: String(waiting), available: String(available) };
  of.epochCount = epochs.length;
  if (of.policy !== null) {
    const period = Number(of.policy.periodSeconds);
    const periodStart = of.startAt + Math.floor((now - of.startAt) / period) * period;
    of.nextEpoch = {
      periodStart, periodEnd: periodStart + period, periodsCovered: 1, pool: String(available), minPool: of.policy.minPool,
      belowMinimum: available < BigInt(of.policy.minPool),
    };
  }
  return { of, epochs };
}

export function createWorld(now) {
  const entries = [];
  const add = (of, epochs = [], available = 0n) => entries.push(settle(now, of, epochs, available));

  // Every status an epoch can have after its proposal, and enough recipients for a full branch.
  const rose = makeDistributor(now, {
    name: "Rose Garden", periods: 8, changes: { owner: VISITOR },
    ...holdersOf(ROSE, [address("rose pool"), address("rose treasury"), BURN], { minAmount: String(units("0.00001", ETH)) }),
  });
  rose.profile = {
    ...rose.profile, description: "Half of all trading fees go back to the people who hold ROSE.", website: "https://rose.example",
  };
  const roses = holders(ROSE, 1_260);
  add(rose, [
    makeEpoch(rose, { id: 1, index: 0, status: "closed", pool: units("4.2", ETH), opening: roses, claimed: 0.93, isVisitorClaimed: true }),
    makeEpoch(rose, { id: 2, index: 1, status: "ended", pool: units("3.75", ETH), opening: roses, claimed: 0.88 }),
    makeEpoch(rose, { id: 3, index: 2, status: "cancelled", pool: units("9", ETH), opening: roses, cancelledBy: "issuer" }),
    makeEpoch(rose, { id: 4, index: 2, status: "open", pool: units("9", ETH), opening: roses, claimed: 1, isVisitorClaimed: true }),
    makeEpoch(rose, { id: 5, index: 3, status: "cancelled", pool: units("5.1", ETH), opening: roses, cancelledBy: "attester" }),
    makeEpoch(rose, { id: 6, index: 3, status: "open", covered: 3, pool: units("16.8", ETH), opening: roses, claimed: 0.62 }),
    makeEpoch(rose, { id: 7, index: 6, status: "review", pool: units("6.4", ETH), opening: roses }),
  ], units("2.318845120093711", ETH));

  // A long name, a long symbol, a scheduled change of everything, and two splitters.
  const fern = makeDistributor(now, {
    name: "The Fern and Bracken Exchange Fee Return", asset: WETH, periodSeconds: MONTH, periods: 3,
    ...holdersOf(FERN, [address("fern pool"), BURN]), changes: { owner: VISITOR },
  });
  const nextPolicy = { ...fern.policy, periodSeconds: String(WEEK), minPool: String(units("0.5", WETH)), exclude: [address("fern pool"), address("fern vault"), BURN].sort() };
  fern.pendingPolicy = { policyHash: hashPolicy(nextPolicy), effectiveAt: now + 3 * DAY, policy: nextPolicy, recipients: fern.recipients };
  fern.pendingOperators = { publisher: address("new publisher"), attester: address("new attester"), effectiveAt: now + 5 * DAY };
  fern.splitters = [1_250, 5_000].map((shareBps) => ({
    address: address(`splitter ${shareBps}`), beneficiary: address(`beneficiary ${shareBps}`), shareBps,
    totalReceived: String(units("120.5", WETH)), totalShared: String((units("120.5", WETH) * BigInt(shareBps)) / 10_000n),
    createdTx: hash(`splitter ${shareBps}`),
  }));
  const ferns = holders(FERN, 31);
  add(fern, [makeEpoch(fern, { id: 1, index: 0, status: "open", pool: units("48.123456789012345678", WETH), opening: ferns, claimed: 0.3 })], units("0.000000000000000001", WETH));

  // A fixed list that pays every day, long enough for a second page of epochs.
  const sage = makeDistributor(now, {
    name: "Sage Collective", asset: USDG, periodSeconds: DAY, periods: 41,
    ...fixed([[VISITOR, "5000"], [address("sage a"), "3500"], [address("sage b"), "1500"]]),
  });
  add(sage, Array.from({ length: 40 }, (_, index) => {
    const status = index === 39 ? "proposed" : index === 38 ? "review" : index < 9 ? "ended" : "open";
    const pool = units(String(180 + Math.floor(chance(`sage ${index}`) * 900)), USDG);
    return makeEpoch(sage, { id: index + 1, index, status, pool, claimed: 0.8, isVisitorClaimed: index < 36 && index > 4 });
  }), units("412.5", USDG));

  // One recipient, the smallest amounts there are, and the largest.
  const solo = makeDistributor(now, { name: "Solo", ...fixed([[address("solo"), "1"]]) });
  add(solo, [makeEpoch(solo, { id: 1, index: 6, status: "open", pool: units("0.25", ETH) })]);
  const moss = makeDistributor(now, { name: "Moss", ...fixed([[VISITOR, "1"], [address("moss a"), "1"], [address("moss b"), "2"]]) });
  add(moss, [makeEpoch(moss, { id: 1, index: 6, status: "open", pool: 5n })], 3n);
  const giant = makeDistributor(now, { name: "Giant Sequoia", asset: GIANT, ...fixed([[VISITOR, "3"], [address("giant a"), "4"]]) });
  add(giant, [makeEpoch(giant, { id: 1, index: 6, status: "open", pool: 7n * 10n ** 30n, claimed: 1 })], 123_456_789_012n);

  // Nothing can be computed, for one reason after the other.
  add(makeDistributor(now, { label: "unnamed", changes: { hold: { code: "POLICY_UNKNOWN", periodStart: now - WEEK, epochId: null } } }), [], units("1.5", ETH));
  for (const [name, code] of [
    ["Tansy Labs", "RECONCILIATION_FAILED"], ["Clover", "CAPACITY_EXCEEDED"], ["Mallow", "POLICY_MISMATCH"],
  ]) {
    add(makeDistributor(now, { name, ...holdersOf(ROSE), changes: { hold: { code, periodStart: now - WEEK, epochId: null } } }), [], units("0.8", ETH));
  }
  for (const [name, code, cancelledBy] of [["Sorrel", "ATTESTER_REJECTED", "attester"], ["Yarrow", "CANCELLED_BY_ISSUER", "issuer"]]) {
    const held = makeDistributor(now, { name, ...holdersOf(ROSE) });
    const epoch = makeEpoch(held, { id: 1, index: 7, status: "cancelled", pool: units("2", ETH), opening: roses.slice(0, 60), cancelledBy });
    held.hold = { code, periodStart: epoch.summary.periodStart, epochId: 1 };
    add(held, [epoch], units("2", ETH));
  }
  const thistle = makeDistributor(now, { name: "Thistle", ...holdersOf(ROSE) });
  add(thistle, [makeEpoch(thistle, { id: 1, index: 7, status: "stale", pool: units("1", ETH), opening: roses.slice(0, 12) })], units("1", ETH));

  add(makeDistributor(now, {
    name: "Juniper", ...holdersOf(FERN, [], { minPool: String(units("1", ETH)) }),
    changes: { indexing: { token: FERN.address, percent: 42 } },
  }), [], units("0.4", ETH));
  add(makeDistributor(now, {
    name: "Oxalis", ...holdersOf(ROSE),
    changes: { operators: { publisher: address("p2"), attester: address("a2"), azara: false }, sourceVerified: false },
  }));
  // Enough others for a second page of the directory.
  for (let index = 1; index <= 18; index++) add(makeDistributor(now, { name: `Meadow ${index}`, periods: 9 + index, ...holdersOf(ROSE) }));

  return { now, entries, roses };
}

const BUSY = asset("BUSY", "Busy", 18);
const REBASE = asset("REBASE", "Rebasing", 18);
/** Tokens that the preflight refuses, by the reason it gives. */
export const UNUSABLE_TOKENS = { CAPACITY: BUSY.address, BALANCES_DONT_RECONCILE: REBASE.address, NOT_ERC20: address("no token") };

/** What a wizard asks about a token before it is used. */
export function preflight(token, { roses }) {
  const found = [ROSE, FERN, BUSY, REBASE].find((item) => item.address === token) ?? null;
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
