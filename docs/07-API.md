# 07 · API

## 1. Aturan umum

- Basis: `${PUBLIC_API_URL}/v1`. JSON UTF-8. Kerangka: Hono + Zod, skema OpenAPI 3.1 dihasilkan dari Zod dan disajikan di `/v1/openapi.json`.
- Jumlah token: string desimal dalam satuan terkecil. Waktu: detik Unix (number). Alamat: huruf kecil.
- CORS: `GET` terbuka untuk semua origin. `POST` hanya dari `WEB_ORIGIN`.
- Batas laju per IP: 120/menit untuk `GET`, 10/menit untuk `POST`. Satu jaringan IPv6 /64 dihitung sebagai satu IP, karena satu pelanggan biasanya mendapat jaringan utuh. Respons 429 menyertakan `Retry-After`. Server situs web, yang meminta data untuk semua pengunjung dari beberapa IP saja, menyertakan `SITE_SERVER_KEY` di header `X-Azara-Site` dan mendapat 3.000/menit per IP untuk `GET`.
- Paginasi: `?limit=` (bawaan 25, maks 100) dan `?cursor=`. Respons: `{ "items": [...], "nextCursor": "…" | null }`.
- Setiap respons data chain menyertakan `asOfBlock` dan `asOfTime`.
- Cache: berkas ledger `public, max-age=31536000, immutable`. Daftar 10 detik dengan `stale-while-revalidate=60`.

Galat:

```json
{ "error": { "code": "EPOCH_NOT_FOUND", "message": "This epoch doesn't exist.", "requestId": "…" } }
```

## 2. Endpoint baca

| Endpoint | Isi |
|---|---|
| `GET /v1/config` | Chain, alamat factory, `contractsReady`, `siteOpen`, `notice` (pemberitahuan yang tampil di setiap halaman, biasanya `null`), aset yang didukung, batas parameter, batas nilai per epoch, versi, commit |
| `GET /v1/launch` | Hanya `rehearsal` dan `staging`: langkah autopilot, alamat dan jumlah pendanaan, hasil gerbang. Production: 404 |
| `GET /v1/stats` | Jumlah distributor, epoch dibuka, total diklaim per aset. Dari database, tanpa pembulatan |
| `GET /v1/distributors?sort=recent\|claimed&asset=&q=` | Direktori publik |
| `GET /v1/distributors/:address` | Detail, policy, profil, peran, perubahan tertunda, saldo, epoch berikutnya, progres indexing |
| `GET /v1/distributors/:address/epochs` | Riwayat |
| `GET /v1/distributors/:address/epochs/:id` | Detail epoch, transaksi, hasil pemeriksaan attester |
| `GET /v1/distributors/:address/epochs/:id/payouts?account=` | Tabel payout |
| `GET /v1/distributors/:address/epochs/:id/proof/:account` | `{ account, amount, proof[] }` |
| `GET /v1/distributors/:address/fundings` | Dana masuk |
| `GET /v1/accounts/:address/payouts?status=claimable\|upcoming\|claimed\|expired` | Semua jatah satu alamat, dengan proof untuk yang bisa diklaim |
| `GET /v1/ledgers/:dataHash` | Ledger mentah, `text/plain`. `Content-Encoding: gzip` bila peminta menerimanya |
| `GET /v1/ledgers/:dataHash/result` | Hasil `azara-result,1` |
| `GET /v1/policies/:hash` | Isi kanonik policy |
| `GET /v1/tokens/:address/preflight` | Metadata, jumlah transfer 24 jam, proyeksi, pemegang besar yang berupa kontrak, `eligible`, alasan |
| `GET /v1/status` | Kondisi sistem dan `verdict.json` |
| `GET /v1/openapi.json` | Skema |

Contoh `GET /v1/distributors/:address/epochs/:id` (bentuk, bukan data):

```ts
type EpochDetail = {
  distributor: Address; id: number;
  status: "proposed" | "stale" | "review" | "open" | "ended" | "cancelled" | "closed";
  root: Hex; dataHash: Hex; policyHash: Hex;
  pool: string; total: string; dust: string; claimed: string;
  recipients: number; claimedCount: number;
  periodStart: number; periodEnd: number; periodsCovered: number;
  startBlock: string; endBlock: string;
  proposedAt: number; claimableAt: number | null; expiresAt: number | null;
  tx: { propose: Hex; attest: Hex | null; cancel: Hex | null; close: Hex | null };
  cancelledBy: "issuer" | "publisher" | "attester" | "anyone" | null;
  // Null and "unknown" when no verdict file is about the engine that checked this epoch.
  engines: { publisher: string | null; attester: string | null; attesterLevel: "rust" | "rattle-safe" | "rattle-proved" | "unknown" };
  asOfBlock: string; asOfTime: number;
};
```

## 3. `GET /v1/status`

```ts
type Status = {
  overall: "operational" | "delayed" | "down";
  chainId: number; latestBlock: string; safeBlock: string;
  services: { name: "api" | "indexer" | "publisher" | "attester"; state: "ok" | "delayed" | "down"; lastSeen: number; version: string }[];
  indexerLagSeconds: number;
  heldEpochs: number;
  attesterRpcIndependent: boolean;
  engine: Verdict;            // from docs/05 §7
  metrics: { recomputeMatches: number; recomputeChecks: number; onTimeEpochs: number; totalEpochs: number };
};
```

`delayed`: ketinggalan indexer > 120 detik atau detak service > 3 menit. `down`: > 15 menit.

```ts
type Launch = {
  commit: string;
  testnet: { state: "waiting_for_funds" | "running" | "soaking" | "done" | "needs_agent";
             address: Address; requiredWei: string; costs: Costs; balanceWei: string;
             soakEndsAt: number | null; steps: LaunchStep[] };
  gate: { passed: boolean; checkedAt: number | null; items: { id: string; label: string; passed: boolean; detail: string }[] };
  mainnet: { state: "locked" | "waiting_for_funds" | "running" | "done" | "needs_agent";
             address: Address | null; requiredWei: string | null; costs: Costs | null; balanceWei: string | null;
             siteUrl: string | null; steps: LaunchStep[] };
};
// Rincian `requiredWei`. Keempatnya berjumlah tepat sebesar itu.
type Costs = { deployWei: string; testsWei: string; canaryWei: string; reserveWei: string };
```

`mainnet.address` dan `requiredWei` bernilai `null` sampai gerbang lulus. Kedua environment bertukar keadaan lewat `GET /v1/internal/launch`, yang menuntut header `X-Azara-Signature` (HMAC-SHA256 atas metode, jalur, dan waktu, dengan `INTERNAL_HMAC_SECRET`, berlaku 60 detik). Tanpa tanda tangan yang benar, jawabannya 404.

Sebelum kontrak ada, endpoint daftar menjawab `200` dengan `items: []`, bukan galat.

## 4. Endpoint tulis

Tidak ada sesi. Setiap tulisan berupa data beralamat-isi atau pesan bertanda tangan.

| Endpoint | Isi | Pemeriksaan |
|---|---|---|
| `POST /v1/policies` | Policy JSON | Skema `04` §1, bentuk kanonik, token lolos preflight. `minPool` paling banyak batas per epoch, dan `minAmount` paling banyak yang bisa didapat satu alamat dari pool terbesar (`16` D-100). Mengembalikan `policyHash`. Idempoten |
| `POST /v1/distributors/:address/profile` | Profil + tanda tangan EIP-712 | Penanda tangan = owner di chain, nonce naik, `deadline` ≤ 10 menit, dengan kelonggaran 1 menit untuk jam yang meleset |
| `POST /v1/distributors/:address/retry` | `Retry { periodStart, nonce, deadline }` + tanda tangan | Owner, dan job berstatus `CANCELLED_BY_ISSUER`. Setelah pembatalan kedua untuk periode yang sama, publisher menunggu 1 menit, lalu dua kali lebih lama setiap kali, paling lama 1 hari |

Policy yang tidak pernah dipakai distributor dihapus setelah 7 hari. Bila ada lebih dari 2.000 yang tidak terpakai, yang tertua dihapus saat itu juga, supaya orang asing tidak bisa memenuhi database.

**Penting:** wizard mengirim policy dan menunggu jawaban sukses **sebelum** meminta tanda tangan transaksi. Dengan begitu tidak ada distributor dengan policy yang isinya tidak diketahui. Untuk distributor yang dibuat langsung lewat kontrak, siapa pun bisa mengirim isinya belakangan, karena hash membuktikan keasliannya. Aturan untuk policy baru tetap berlaku: yang chain, aset, periode, minimum, atau tokennya tidak didukung Azara ditolak, dan distributor itu butuh publisher sendiri.

## 5. Header keamanan

`Strict-Transport-Security`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `Content-Security-Policy: default-src 'none'`. Batas badan permintaan 64 KB.

## 6. Kode galat API

`BAD_REQUEST`, `NOT_FOUND`, `DISTRIBUTOR_NOT_FOUND`, `EPOCH_NOT_FOUND`, `PAYOUT_NOT_FOUND`, `LEDGER_NOT_FOUND`, `POLICY_INVALID`, `TOKEN_NOT_ELIGIBLE`, `SIGNATURE_INVALID`, `SIGNATURE_EXPIRED`, `NOT_OWNER`, `RETRY_NOT_ALLOWED`, `RATE_LIMITED`, `UPSTREAM_UNAVAILABLE`, `INTERNAL`.
