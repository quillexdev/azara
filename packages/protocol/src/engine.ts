// The first engine. It follows the reference in docs/04 section 9 step by step,
// so that it stops at the same error for the same broken ledger.
import { hashLedger, fail, LedgerReader, readAddress, readNumber } from "./ledger.ts";
import { leafHasher } from "./leaf.ts";
import { buildTree } from "./merkle.ts";
import type { Address, EpochResult, Progress } from "./types.ts";
import { MAX_UINT256, ZERO_ADDRESS } from "./values.ts";

const REPORT_EVERY = 8192;

type Account = {
  balance: bigint;
  /** Opening balance and incoming amounts, each times the blocks it counted for. */
  gained: bigint;
  /** Outgoing amounts, each times the blocks it was missing for. */
  lost: bigint;
};

function fit(value: bigint): bigint {
  return value <= MAX_UINT256 ? value : fail("OVERFLOW");
}

/** Reads the body and returns the block-weighted balance of every account. */
function readWeights(ledger: LedgerReader, report: (done: number) => void): { account: Address; weight: bigint }[] {
  const { distributor, startBlock, endBlock, mode } = ledger.header;
  // These two never receive a payout, whatever the policy says.
  const excluded = new Set<Address>([ZERO_ADDRESS, distributor]);
  const accounts = new Map<Address, Account>();
  const accountOf = (address: Address): Account => {
    let account = accounts.get(address);
    if (account === undefined) {
      account = { balance: 0n, gained: 0n, lost: 0n };
      accounts.set(address, account);
    }
    return account;
  };

  const kinds = mode === "holders-twab" ? ["x", "o", "t"] : ["w"];
  let stage = 0;
  let lastAddress = "";
  let lastBlock = startBlock;
  let lines = 0;
  for (let line = ledger.nextBodyLine(); line !== null; line = ledger.nextBodyLine()) {
    const [kind = "", ...fields] = line;
    const position = kinds.indexOf(kind);
    if (position < stage) fail("BAD_ORDER");
    if (position > stage) {
      stage = position;
      lastAddress = "";
    }

    if (kind === "t") {
      if (fields.length !== 4) fail("BAD_LINE");
      const block = readNumber(fields[0]);
      const from = readAddress(fields[1]);
      const to = readAddress(fields[2]);
      const amount = readNumber(fields[3]);
      if (block < lastBlock || block >= endBlock) fail("BAD_ORDER");
      if (amount === 0n || from === to) fail("BAD_LINE");
      lastBlock = block;
      const weight = fit(amount * (endBlock - block));
      if (from !== ZERO_ADDRESS) {
        const sender = accountOf(from);
        if (sender.balance < amount) fail("NEGATIVE_BALANCE");
        sender.balance -= amount;
        sender.lost = fit(sender.lost + weight);
      }
      if (to !== ZERO_ADDRESS) {
        const receiver = accountOf(to);
        receiver.balance = fit(receiver.balance + amount);
        receiver.gained = fit(receiver.gained + weight);
      }
    } else {
      if (fields.length !== (kind === "x" ? 1 : 2)) fail("BAD_LINE");
      const address = readAddress(fields[0]);
      if (address <= lastAddress) fail("BAD_ORDER");
      lastAddress = address;
      if (kind === "x") {
        excluded.add(address);
      } else {
        const value = readNumber(fields[1]);
        if (value === 0n || address === ZERO_ADDRESS) fail("BAD_LINE");
        const gained = kind === "o" ? fit(value * (endBlock - startBlock)) : value;
        accounts.set(address, { balance: value, gained, lost: 0n });
      }
    }
    lines += 1;
    if (lines % REPORT_EVERY === 0) report(ledger.position);
  }
  ledger.finish(lines);

  const weights: { account: Address; weight: bigint }[] = [];
  for (const [account, { gained, lost }] of accounts) {
    if (!excluded.has(account) && gained > lost) weights.push({ account, weight: gained - lost });
  }
  return weights.sort((a, b) => (a.account < b.account ? -1 : 1));
}

/** Computes every payout of an epoch and its Merkle tree from the ledger bytes alone. */
export function computeEpoch(bytes: Uint8Array, onProgress?: (progress: Progress) => void): EpochResult {
  const ledger = new LedgerReader(bytes);
  const { chainId, distributor, epochId, pool, minAmount } = ledger.header;

  const weights = readWeights(ledger, (done) => onProgress?.({ stage: "parse", done, of: ledger.size }));
  onProgress?.({ stage: "parse", done: ledger.size, of: ledger.size });

  const weightTotal = weights.reduce((sum, { weight }) => fit(sum + weight), 0n);
  if (weightTotal === 0n) fail("NO_RECIPIENTS");
  const shares = weights
    .map(({ account, weight }) => ({ account, weight, amount: (pool * weight) / weightTotal }))
    .filter(({ amount }) => amount > 0n && amount >= minAmount);
  if (shares.length === 0) fail("NO_RECIPIENTS");
  const total = shares.reduce((sum, { amount }) => sum + amount, 0n);
  onProgress?.({ stage: "weights", done: weights.length, of: weights.length });

  const hashLeaf = leafHasher({ chainId, distributor, epochId });
  const leaves = shares.map(({ account, amount }, index) => {
    if (index % REPORT_EVERY === 0) onProgress?.({ stage: "leaves", done: index, of: shares.length });
    return hashLeaf(account, amount);
  });
  onProgress?.({ stage: "leaves", done: shares.length, of: shares.length });

  const tree = buildTree(leaves, (done, of) => onProgress?.({ stage: "tree", done, of }));
  const payouts = shares.map((share, index) => ({ ...share, treeIndex: tree.treeIndexes[index] ?? 0 }));
  return {
    dataHash: hashLedger(bytes),
    root: tree.root,
    weightTotal,
    total,
    dust: pool - total,
    payouts,
    tree: { ...tree, accounts: new Map(payouts.map(({ account, treeIndex }) => [account, treeIndex])) },
  };
}

/** The canonical `azara-result,1` bytes. Both engines must produce the same ones. */
export function writeResult(result: EpochResult): Uint8Array {
  const count = result.payouts.length;
  const rows = result.payouts.map(({ account, weight, amount }) => `a,${account},${weight},${amount}\n`).join("");
  return new TextEncoder().encode(
    `azara-result,1\nledger,${result.dataHash}\nroot,${result.root}\nweight,${result.weightTotal}\n` +
      `total,${result.total}\ndust,${result.dust}\ncount,${count}\n${rows}end,${count}\n`,
  );
}
