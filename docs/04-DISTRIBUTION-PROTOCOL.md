# 04 · Protokol distribusi

Dokumen ini adalah **satu-satunya acuan** untuk perhitungan. Mesin TypeScript, Rattle, dan browser harus menghasilkan byte yang sama.

## 1. Policy

Policy adalah JSON yang hash-nya disimpan di kontrak.

```json
{
  "version": "azara-policy-1",
  "chainId": "4663",
  "asset": "0x0000000000000000000000000000000000000000",
  "mode": "holders-twab",
  "token": "0x…",
  "exclude": ["0x…"],
  "periodSeconds": "604800",
  "minPool": "10000000000000000",
  "minAmount": "1000000000000"
}
```

| Field | Aturan |
|---|---|
| `mode` | `holders-twab` atau `fixed-split` |
| `token`, `exclude` | Hanya untuk `holders-twab`. `exclude` boleh kosong, maks 200 |
| `shares` | Hanya untuk `fixed-split`: `[{"account":"0x…","share":"250"}]`, 1–500 entri, `share` > 0 |
| `periodSeconds` | Production: `86400`, `604800`, atau `2592000`. Staging juga `600` |
| Semua alamat | Huruf kecil, urut naik, unik |
| Semua angka | String desimal tanpa nol di depan |

- Field yang tidak berlaku untuk suatu `mode` **tidak boleh ada**. Field asing ditolak.
- Bentuk kanonik: JSON Canonicalization Scheme (RFC 8785).
- `policyHash = keccak256(utf8(kanonik))`.
- Alamat distributor **tidak** masuk policy karena alamat itu sendiri bergantung pada `policyHash`. **Mesin** selalu mengecualikan distributor dan alamat nol, apa pun isi policy. Baris `x` di ledger sama persis dengan `exclude` di policy, tidak ditambah atau dikurangi.
- Nama, deskripsi, dan situs bukan bagian policy. Lihat profil di `06` §8.

## 2. Periode, jendela blok, dan pool

1. `periodStart` = `nextPeriodStart` di kontrak.
2. `periodEnd` = `periodStart + k · periodSeconds`, dengan `k` terbesar sehingga `periodEnd ≤ timestamp(blok aman terakhir)`. Normalnya `k = 1`. `k > 1` terjadi bila pool sebelumnya terlalu kecil, dan UI menyebutnya "covers {k} periods".
3. `startBlock` = blok L2 pertama dengan `timestamp ≥ periodStart`. `endBlock` = blok L2 pertama dengan `timestamp ≥ periodEnd`. Jendelanya `[startBlock, endBlock)`. Keduanya dicari dengan pencarian biner atas `eth_getBlockByNumber`.
4. **Blok aman:** blok dengan tag `safe`. Bila RPC tidak mendukung tag itu, pakai blok terakhir yang umurnya ≥ 20 menit.
5. `pool = min(available(), batas per epoch)`, dengan `available()` dibaca di blok terbaru saat ledger dibuat. Bila `pool < minPool`, tidak ada epoch dan periodenya digabung ke berikutnya. Kecuali bila policy baru berlaku tepat setelah periode ini (`periodStart < effectiveAt ≤ periodEnd`): epoch terakhir di bawah policy lama dibuat berapa pun isinya, asal ada yang menerima. Lihat `16` D-94.
6. Bila transfer dari semua periode yang sudah selesai tidak muat dalam satu ledger (`02` §7), `k` adalah jumlah periode terbanyak yang muat, dan epoch membayar bagiannya: `pool = min(available(), batas per epoch) × k / K` dibulatkan ke bawah, dengan `K` jumlah periode yang sudah selesai. `minPool` tidak berlaku untuk bagian ini, karena menunggu tidak akan membuatnya lebih besar. Lihat `16` D-51 dan D-65.

Dana yang masuk setelah `periodEnd` tetapi sebelum ledger dibuat ikut dibagikan. Ini disengaja dan dijelaskan di halaman bantuan.

## 3. Bobot

**`fixed-split`:** bobot = `share`.

**`holders-twab`:** bobot = jumlah saldo akhir tiap blok sepanjang jendela.

```
w(a) = open(a) · (E − S) + Σ masuk  amount · (E − b) − Σ keluar  amount · (E − b)
```

`S = startBlock`, `E = endBlock`, `b` = blok transfer, `open(a)` = saldo setelah semua transfer sebelum blok `S`.

- Transfer di blok `b` berlaku penuh untuk blok `b`.
- Alamat nol tidak punya saldo. Mint hanya menambah penerima, burn hanya mengurangi pengirim.
- Transfer ke diri sendiri dan transfer bernilai 0 dibuang saat membuat ledger.
- Pengecualian diterapkan setelah bobot dihitung, jadi transfer dari pool ke pembeli tetap tercatat benar.

## 4. Alokasi

```
W        = Σ w(a) untuk alamat yang tidak dikecualikan dan w(a) > 0
amount(a) = floor(pool · w(a) / W)      # hasil kali 512 bit
```

Alamat dengan `amount = 0` atau `amount < min` dikeluarkan **tanpa** membagikan ulang jatahnya. `total = Σ amount`. `dust = pool − total` tetap di kontrak.

**Sifat yang harus selalu benar**

| ID | Sifat |
|---|---|
| P1 | `total ≤ pool` |
| P2 | Bila `min = 0`: `pool − total <` jumlah alamat berbobot |
| P3 | Setiap `amount` sama persis dengan rumus |
| P4 | Alamat keluaran unik, urut naik, bagian dari masukan, tidak ada yang dikecualikan |
| P5 | Setiap proof yang dibuat lolos terhadap `root` |
| P6 | Mesin yang dijalankan ulang dengan ledger sama menghasilkan byte yang sama |

## 5. Ledger `azara-ledger,1`

Teks ASCII, baris diakhiri `\n` (termasuk baris terakhir), tanpa spasi, tanpa baris kosong.

```
azara-ledger,1
chain,<chainId>
distributor,<address>
epoch,<epochId>
policy,<policyHash>
mode,<holders-twab|fixed-split>
token,<address>                    # hanya holders-twab
period,<periodStart>,<periodEnd>
window,<startBlock>,<endBlock>
pool,<pool>
min,<minAmount>
x,<address>                        # hanya holders-twab, sama dengan policy.exclude
o,<address>,<balance>              # saldo awal > 0, urut naik, unik
t,<block>,<from>,<to>,<amount>     # transfer, urut chain (blok, lalu logIndex)
w,<address>,<share>                # hanya fixed-split, urut naik, unik
end,<jumlah baris x+o+t+w>
```

(Teks setelah `#` hanya penjelasan dan tidak ada di berkas.)

- `holders-twab` memakai urutan `x*`, `o*`, `t*`. `fixed-split` hanya memakai `w*`. Baris jenis lain menghasilkan `BAD_ORDER`.
- Angka cocok dengan `0|[1-9][0-9]{0,77}` dan ≤ 2²⁵⁶−1. Alamat cocok dengan `0x[0-9a-f]{40}`.
- `dataHash = keccak256(byte ledger)`. Nilai ini disimpan di kontrak.
- Berkas disajikan dengan gzip oleh API, tetapi hash dihitung dari byte sebelum kompresi.

## 6. Hasil `azara-result,1`

```
azara-result,1
ledger,<dataHash>
root,<root>
weight,<W>
total,<total>
dust,<pool − total>
count,<n>
a,<address>,<weight>,<amount>      # urut naik
end,<n>
```

## 7. Pohon Merkle

Sama dengan `StandardMerkleTree.of(values, ["uint256","address","uint256","address","uint256"])` dari `@openzeppelin/merkle-tree` 1.0.8:

1. Daun: `keccak256(keccak256(abi.encode(chainId, distributor, epochId, account, amount)))`. Masukan pertama tepat 160 byte, jadi Keccak menyerap dua blok.
2. Urutkan daun naik menurut byte.
3. Larik `tree` berukuran `2n − 1`. Daun ke-`i` ditaruh di `tree[2n − 2 − i]`.
4. Untuk `i` dari `n − 2` turun ke `0`: `tree[i] = keccak256(min(L,R) ‖ max(L,R))` dengan `L = tree[2i+1]`, `R = tree[2i+2]`.
5. `root = tree[0]`. Untuk `n = 1`, `root` = daun itu sendiri dan proof kosong.
6. Proof untuk indeks `j`: kumpulkan saudara sambil naik ke `0`. Saudara dari `j` adalah `j + 1` bila `j` ganjil, `j − 1` bila genap.

## 8. Galat mesin

Mesin berhenti pada galat pertama, menulis kodenya ke stderr, tidak menulis apa pun ke stdout, dan keluar dengan kode berikut.

| Kode | Keluar | Penyebab |
|---|:-:|---|
| `BAD_ENCODING` | 2 | Byte di luar ASCII cetak dan `\n`, atau tanpa `\n` penutup |
| `BAD_HEADER`, `BAD_VERSION`, `BAD_MODE`, `BAD_WINDOW` | 2 | Bagian kepala salah |
| `BAD_NUMBER`, `BAD_ADDRESS`, `BAD_HASH`, `BAD_LINE` | 2 | Nilai atau jumlah kolom salah |
| `BAD_ORDER` | 2 | Baris tidak urut, ganda, atau blok di luar jendela |
| `BAD_END` | 2 | Jumlah baris salah atau ada isi setelah `end` |
| `ZERO_POOL` | 2 | `pool = 0` |
| `NEGATIVE_BALANCE` | 3 | Transfer melebihi saldo |
| `OVERFLOW` | 3 | Nilai antara melebihi 2²⁵⁶−1 |
| `NO_RECIPIENTS` | 4 | Tidak ada yang menerima |

`NO_RECIPIENTS` berarti periode digabung ke berikutnya, sama seperti pool terlalu kecil.

## 9. Mesin acuan (TypeScript/JavaScript)

Kode ini **sudah dijalankan** dan menghasilkan semua vektor di §10. Pindahkan ke `packages/protocol/src/engine.ts` dengan tipe yang ketat. Implementasi produksi menulis pohon Merkle sendiri di atas `@noble/hashes` supaya cepat di browser, dan `@openzeppelin/merkle-tree` dipakai sebagai pembanding di acceptance.

```js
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
```

## 10. Vektor uji kanonik

Simpan persis di `engine/vectors/`. Semua memakai chain `46630` dan distributor `0x00000000000000000000000000000000000d1577`.

### V1 · Daftar tetap, dua penerima, tanpa sisa

Ledger:

```
azara-ledger,1
chain,46630
distributor,0x00000000000000000000000000000000000d1577
epoch,1
policy,0x1111111111111111111111111111111111111111111111111111111111111111
mode,fixed-split
period,1767225600,1767830400
window,1000,2000
pool,1500000000000000000
min,0
w,0x1111111111111111111111111111111111111111,250
w,0x2222222222222222222222222222222222222222,750
end,2
```

Hasil:

```
azara-result,1
ledger,0x012306f73b12460a2fd5ef2b4df72ad949cfae23a14e1d24500fd99b4cc33352
root,0xdfc15a22f3713d3b130d1e9396824c19fb1a28d69db7fc3e7e0ff4fa8ce82363
weight,1000
total,1500000000000000000
dust,0
count,2
a,0x1111111111111111111111111111111111111111,250,375000000000000000
a,0x2222222222222222222222222222222222222222,750,1125000000000000000
end,2
```

Proof untuk baris `a` pertama: `["0xf1f371253f12fdbbbf2f5a3ba3f4d71724802da67a97c5cf92f15059d10b4370"]`

### V2 · TWAB dengan pengecualian, mint, burn, dan sisa pembulatan

Ledger:

```
azara-ledger,1
chain,46630
distributor,0x00000000000000000000000000000000000d1577
epoch,2
policy,0x1111111111111111111111111111111111111111111111111111111111111111
mode,holders-twab
token,0x00000000000000000000000000000000000070c0
period,1767225600,1767830400
window,1000,2000
pool,1000000000
min,0
x,0x00000000000000000000000000000000000d1577
x,0x9999999999999999999999999999999999999999
o,0x1111111111111111111111111111111111111111,600
o,0x2222222222222222222222222222222222222222,300
o,0x9999999999999999999999999999999999999999,5000
t,1000,0x9999999999999999999999999999999999999999,0x3333333333333333333333333333333333333333,100
t,1250,0x1111111111111111111111111111111111111111,0x2222222222222222222222222222222222222222,600
t,1500,0x0000000000000000000000000000000000000000,0x4444444444444444444444444444444444444444,400
t,1500,0x2222222222222222222222222222222222222222,0x0000000000000000000000000000000000000000,900
t,1999,0x9999999999999999999999999999999999999999,0x5555555555555555555555555555555555555555,1
end,10
```

Hasil:

```
azara-result,1
ledger,0x2ff1e0f8458b402d659729abda943f5c5bd81b22c8fcfb7cf8fefccf6ee65eb9
root,0x85b4dce3d3a0fde2870d51abaf8d499b11338b4d58e90b6efce77d97e5a7a7e8
weight,750001
total,999999998
dust,2
count,5
a,0x1111111111111111111111111111111111111111,150000,199999733
a,0x2222222222222222222222222222222222222222,300000,399999466
a,0x3333333333333333333333333333333333333333,100000,133333155
a,0x4444444444444444444444444444444444444444,200000,266666311
a,0x5555555555555555555555555555555555555555,1,1333
end,5
```

Proof untuk baris `a` pertama: `["0x349e4d1ed5956fd8a01a1613543486946a990dc91a5e0ac7c9cf613e357a689c","0xf6ab6a8379f42fc6e78d933c6158cf4806dd5fd72b85d3db27a491e72c537715","0xe829952e24a492e52e627dd36832cc40fe42fa8d33e1ea581de1d80f17406eb7"]`

### V3 · Satu penerima, proof kosong

Ledger:

```
azara-ledger,1
chain,46630
distributor,0x00000000000000000000000000000000000d1577
epoch,3
policy,0x1111111111111111111111111111111111111111111111111111111111111111
mode,fixed-split
period,1767225600,1767830400
window,1000,2000
pool,7
min,0
w,0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa,3
end,1
```

Hasil:

```
azara-result,1
ledger,0x72abcaa063af092bc0bc8f25cbf2fdcae09df6d0a34129a4df5421e65bffa549
root,0x0e43dc9b95a2bf01fe3c1a37a43a05035825872bce5dab428c41537b1ea62231
weight,3
total,7
dust,0
count,1
a,0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa,3,7
end,1
```

Proof untuk baris `a` pertama: `[]`

### V4 · Payout minimum mengeluarkan satu alamat

Ledger:

```
azara-ledger,1
chain,46630
distributor,0x00000000000000000000000000000000000d1577
epoch,4
policy,0x1111111111111111111111111111111111111111111111111111111111111111
mode,fixed-split
period,1767225600,1767830400
window,1000,2000
pool,1000
min,10
w,0x1111111111111111111111111111111111111111,1
w,0x2222222222222222222222222222222222222222,499
w,0x3333333333333333333333333333333333333333,500
end,3
```

Hasil:

```
azara-result,1
ledger,0x3f5e9bd647bf353d3bc9ae9907a458f41910036ae15623b4738b7d19357700b3
root,0x6ebc623ad44416188cd3c9414e24f62fcdb4c1add934dbb091f524c308bc21e5
weight,1000
total,999
dust,1
count,2
a,0x2222222222222222222222222222222222222222,499,499
a,0x3333333333333333333333333333333333333333,500,500
end,2
```

Proof untuk baris `a` pertama: `["0x5ee5865c025e6ae753d7d2be8550b32fbc59e28d686d66dd707dd3b5b8f8bc83"]`

### V5 · Distributor memegang token yang sama, tanpa baris `x`

Ledger:

```
azara-ledger,1
chain,46630
distributor,0x00000000000000000000000000000000000d1577
epoch,6
policy,0x1111111111111111111111111111111111111111111111111111111111111111
mode,holders-twab
token,0x00000000000000000000000000000000000070c0
period,1767225600,1767830400
window,1000,2000
pool,1000
min,0
o,0x00000000000000000000000000000000000d1577,700
o,0x1111111111111111111111111111111111111111,300
end,2
```

Hasil:

```
azara-result,1
ledger,0xea197daaa081c0a95a10ea70f6fd26563e31af058a4742031013f563b13acae8
root,0xfb051aa4202332416ae879affb86cf4217544dc1f96ad482c488e2ca1c30dbdb
weight,300000
total,1000
dust,0
count,1
a,0x1111111111111111111111111111111111111111,300000,1000
end,1
```

Proof untuk baris `a` pertama: `[]`

### Galat

| Masukan | Kode |
|---|---|
| Tanpa `\n` penutup, atau memakai CRLF | `BAD_ENCODING` |
| `pool,01000` (nol di depan) | `BAD_NUMBER` |
| `pool,0` | `ZERO_POOL` |
| Baris `x` di dalam `fixed-split` | `BAD_ORDER` |
| Transfer di blok yang sama dengan `endBlock` | `BAD_ORDER` |
| Transfer ke diri sendiri | `BAD_LINE` |
| `holders-twab`: saldo awal 5, lalu transfer keluar 6 | `NEGATIVE_BALANCE` |
| `fixed-split`: alamat `0x2222…` sebelum `0x1111…` | `BAD_ORDER` |
| `fixed-split`: `pool,10` dan `min,11` | `NO_RECIPIENTS` |
| Baris `end` tidak cocok dengan jumlah baris | `BAD_END` |
| Saldo awal 2²⁵⁶−1 dengan jendela 1.000 blok | `OVERFLOW` |

### Keccak-256

| Masukan | Hash |
|---|---|
| kosong | `0xc5d2460186f7233c927e7db2dcc703c0e500b653ca82273b7bfad8045d85a470` |
| `abc` | `0x4e03657aea45a94fc7d47ba826c8d667c0d1e6e33a64a036ec44f58fa12d6c45` |
| 135 byte `0x61` | `0x34367dc248bbd832f4e3e69dfaac2f92638bd0bbd18f2912ba4ef454919cf446` |
| 136 byte `0x61` | `0xa6c4d403279fe3e0af03729caada8374b5ca54d8065329a3ebcaeb4b60aa386e` |
| 137 byte `0x61` | `0xd869f639c7046b4929fc92a4d988a8b22c55fbadb802c0c66ebcd484f1915f39` |
| 160 byte `0x61` | `0xb22ad0bce239440246a1fc7b29c995e17ccacdb035a142a580409399267dc16f` |
| 272 byte `0x61` | `0xcf7fcd4f705ee749930d19ca84561a9bf62516bd90a471545fa2f49fdc7e63c8` |

Panjang 135, 136, dan 137 menguji batas blok 136 byte. Panjang 160 sama dengan ukuran `abi.encode` daun.

### `abi.encode` daun pertama V1

```
0x000000000000000000000000000000000000000000000000000000000000b62600000000000000000000000000000000000000000000000000000000000d157700000000000000000000000000000000000000000000000000000000000000010000000000000000000000001111111111111111111111111111111111111111000000000000000000000000000000000000000000000000053444835ec58000
```

### Alokasi 512 bit

`floor(M · (M − 1) / M) = M − 1` dan `floor(M · M / M) = M` untuk `M = 2²⁵⁶ − 1`. Implementasi yang memotong hasil kali di 256 bit akan gagal di sini.

### Vektor acak

`workbench` membuat 10.000 ledger acak (benih dicatat di laporan), menjalankannya di mesin TypeScript, mesin attester, dan `@openzeppelin/merkle-tree`, lalu menuntut hasil identik byte demi byte dan sifat P1–P6.
