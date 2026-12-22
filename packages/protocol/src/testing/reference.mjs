// The reference engine, copied unchanged from docs/04 section 9. Tests compare
// both engines with it. Production code never imports this file.
import { StandardMerkleTree } from '@openzeppelin/merkle-tree';
import { keccak256, toBytes } from 'viem';

const LEAF = ['uint256', 'address', 'uint256', 'address', 'uint256'];
const MAX = (1n << 256n) - 1n;
const ZERO = '0x' + '0'.repeat(40);

export class EngineError extends Error {
  constructor(code) { super(code); this.code = code; }
}
const fail = (code) => { throw new EngineError(code); };
const dec = (s) => (/^(0|[1-9][0-9]{0,77})$/.test(s) && BigInt(s) <= MAX ? BigInt(s) : fail('BAD_NUMBER'));
const addr = (s) => (/^0x[0-9a-f]{40}$/.test(s) ? s : fail('BAD_ADDRESS'));
const b32 = (s) => (/^0x[0-9a-f]{64}$/.test(s) ? s : fail('BAD_HASH'));
const fit = (n) => (n <= MAX ? n : fail('OVERFLOW'));

export function run(ledger) {
  if (!ledger.endsWith('\n') || /[^\x20-\x7e\n]/.test(ledger)) fail('BAD_ENCODING');
  const lines = ledger.slice(0, -1).split('\n').map((l) => l.split(','));
  let at = 0;
  const take = (key, n) => {
    const l = lines[at++];
    return l && l[0] === key && l.length === n + 1 ? l.slice(1) : fail('BAD_HEADER');
  };
  if (take('azara-ledger', 1)[0] !== '1') fail('BAD_VERSION');
  const chain = dec(take('chain', 1)[0]);
  const distributor = addr(take('distributor', 1)[0]);
  const epoch = dec(take('epoch', 1)[0]);
  b32(take('policy', 1)[0]);
  const mode = take('mode', 1)[0];
  if (mode !== 'holders-twab' && mode !== 'fixed-split') fail('BAD_MODE');
  if (mode === 'holders-twab') addr(take('token', 1)[0]);
  const [ps, pe] = take('period', 2).map(dec);
  const [sb, eb] = take('window', 2).map(dec);
  if (ps >= pe || sb >= eb) fail('BAD_WINDOW');
  const pool = dec(take('pool', 1)[0]);
  const min = dec(take('min', 1)[0]);
  if (pool === 0n) fail('ZERO_POOL');

  const excluded = new Set([ZERO, distributor]); // always, whatever the policy says
  const acct = new Map(); // address -> { bal, inW, outW }
  const get = (a) => acct.get(a) ?? (acct.set(a, { bal: 0n, inW: 0n, outW: 0n }), acct.get(a));
  const order = mode === 'holders-twab' ? 'xot' : 'w';
  let stage = 0, last = '', lastBlock = sb, body = 0;
  for (; at < lines.length && lines[at][0] !== 'end'; at++, body++) {
    const [k, ...f] = lines[at];
    const s = order.indexOf(k);
    if (k.length !== 1 || s < stage) fail('BAD_ORDER');
    if (s > stage) { stage = s; last = ''; }
    if (k === 't') {
      if (f.length !== 4) fail('BAD_LINE');
      const block = dec(f[0]), from = addr(f[1]), to = addr(f[2]), amount = dec(f[3]);
      if (block < lastBlock || block >= eb) fail('BAD_ORDER');
      if (amount === 0n || from === to) fail('BAD_LINE');
      lastBlock = block;
      const w = fit(amount * (eb - block));
      if (from !== ZERO) {
        const a = get(from);
        if (a.bal < amount) fail('NEGATIVE_BALANCE');
        a.bal -= amount; a.outW = fit(a.outW + w);
      }
      if (to !== ZERO) { const a = get(to); a.bal = fit(a.bal + amount); a.inW = fit(a.inW + w); }
    } else {
      if (f.length !== (k === 'x' ? 1 : 2)) fail('BAD_LINE');
      const a = addr(f[0]);
      if (a <= last) fail('BAD_ORDER');
      last = a;
      if (k === 'x') excluded.add(a);
      else {
        const v = dec(f[1]);
        if (v === 0n || a === ZERO) fail('BAD_LINE');
        acct.set(a, { bal: v, inW: k === 'o' ? fit(v * (eb - sb)) : v, outW: 0n });
      }
    }
  }
  if (dec(take('end', 1)[0]) !== BigInt(body) || at !== lines.length) fail('BAD_END');

  const weights = [...acct].filter(([a]) => !excluded.has(a))
    .map(([a, v]) => [a, v.inW - v.outW]).filter(([, w]) => w > 0n)
    .sort(([a], [b]) => (a < b ? -1 : 1));
  const W = weights.reduce((s, [, w]) => fit(s + w), 0n);
  if (W === 0n) fail('NO_RECIPIENTS');
  const rows = weights.map(([a, w]) => [a, w, (pool * w) / W]).filter(([, , v]) => v > 0n && v >= min);
  if (rows.length === 0) fail('NO_RECIPIENTS');
  const total = rows.reduce((s, r) => s + r[2], 0n);
  const tree = StandardMerkleTree.of(rows.map(([a, , v]) => [chain, distributor, epoch, a, v]), LEAF);
  const result = [
    'azara-result,1', `ledger,${keccak256(toBytes(ledger))}`, `root,${tree.root}`, `weight,${W}`,
    `total,${total}`, `dust,${pool - total}`, `count,${rows.length}`,
    ...rows.map((r) => `a,${r.join(',')}`), `end,${rows.length}`,
  ].join('\n') + '\n';
  return { result, root: tree.root, total, tree, rows };
}
