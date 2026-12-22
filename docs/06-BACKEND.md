# 06 · Backend

## 1. Umum

- Node.js, TypeScript, satu Dockerfile multi-stage per service, pengguna non-root, `NODE_ENV=production`.
- Setiap service menyajikan `GET /healthz` (proses hidup) dan `GET /readyz` (database, RPC, dan pekerjaan pertama siap). Railway memakai `/readyz` sebagai healthcheck.
- Log JSON lewat `pino` dengan `service`, `env`, `requestId`, `distributor`, `epochId`, `txHash`. Kunci, header otorisasi, dan URL RPC berisi API key disensor.
- `SIGTERM`: berhenti mengambil pekerjaan, selesaikan yang berjalan (maks 25 detik), tutup koneksi.
- **`awaiting_contracts`:** bila `eth_getCode(FACTORY_ADDRESS)` kosong, service tetap `ready`, menulis detak dengan keadaan itu, dan memeriksa lagi setiap 60 detik. Tidak ada service yang gagal mulai karena kontrak belum ada.
- Worker tunggal memegang `pg_advisory_lock` di koneksi khusus. Bila dua instance menyala saat deploy, yang kedua menunggu.
- Migrasi database berjalan lewat *pre-deploy command* service `api`, bukan di setiap service.

## 2. Role database

| Role | Hak |
|---|---|
| `azara_app` | Baca-tulis skema `public` (indexer, publisher, api, ops) |
| `azara_attester` | Baca-tulis skema `attester`, **baca** `public.ledgers` dan `public.policies` saja |
| `azara_migrator` | DDL, hanya untuk migrasi |

## 3. Skema (Postgres)

```sql
create table chain_cursors (
  stream text primary key,                 -- 'factory', 'distributor:0x…', 'token:0x…'
  next_block bigint not null,
  updated_at timestamptz not null default now()
);

create table policies (
  hash text primary key,                   -- 0x…
  body jsonb not null,                     -- validated azara-policy-1
  canonical text not null,                 -- exact bytes that were hashed
  created_at timestamptz not null default now()
);

create table distributors (
  address text primary key,
  owner text not null, pending_owner text,
  asset text not null,
  publisher text not null, attester text not null,
  policy_hash text not null,
  review_period bigint not null, claim_window bigint not null,
  role_delay bigint not null, start_at bigint not null,
  next_period_start bigint not null,
  epoch_count integer not null default 0,
  pending_roles jsonb, pending_policy jsonb,
  created_block bigint not null, created_tx text not null, created_at timestamptz not null,
  source_verified boolean not null default false
);
create index on distributors (owner);

create table splitters (
  address text primary key,
  distributor text not null references distributors,
  beneficiary text not null, share_bps integer not null,
  total_received numeric(78,0) not null default 0,
  total_shared numeric(78,0) not null default 0,
  created_tx text not null
);

create table epochs (
  distributor text not null references distributors,
  id integer not null,
  status text not null,                    -- proposed|review|cancelled|closed; open/ended/stale derived from time
  root text not null, data_hash text not null, policy_hash text not null,
  pool numeric(78,0) not null, total numeric(78,0) not null,
  claimed numeric(78,0) not null default 0,
  recipients integer not null,
  period_start bigint not null, period_end bigint not null,
  start_block bigint not null, end_block bigint not null,
  proposed_at bigint not null, claimable_at bigint, expires_at bigint,
  propose_tx text not null, attest_tx text, cancel_tx text, cancelled_by text, close_tx text,
  primary key (distributor, id)
);

create table payouts (
  distributor text not null, epoch_id integer not null, data_hash text not null,
  account text not null,
  weight numeric(78,0) not null, amount numeric(78,0) not null,
  tree_index integer not null,
  claimed_tx text, claimed_to text, claimed_at timestamptz,
  primary key (distributor, epoch_id, account)
);
create index on payouts (account);

create table ledgers (
  data_hash text primary key,
  body_gzip bytea not null, raw_bytes integer not null,
  result_gzip bytea not null,
  tree bytea not null,                     -- concatenated 32-byte nodes, for proofs
  created_at timestamptz not null default now()
);

create table fundings (
  distributor text not null, tx_hash text not null, log_index integer not null,
  from_address text not null, amount numeric(78,0) not null,
  via_splitter boolean not null default false,
  block_number bigint not null, block_time timestamptz not null,
  primary key (tx_hash, log_index)
);

create table tokens (
  address text primary key,
  symbol text, name text, decimals integer,
  created_block bigint, tracked boolean not null default false, status text not null default 'ok'
);
create table token_transfers (
  token text not null, block_number bigint not null, log_index integer not null,
  from_address text not null, to_address text not null, amount numeric(78,0) not null,
  primary key (token, block_number, log_index)
);
create table balance_checkpoints (
  token text not null, block_number bigint not null,       -- balances after all transfers before this block
  account text not null, balance numeric(78,0) not null,
  primary key (token, block_number, account)
);

create table epoch_jobs (
  distributor text not null, period_start bigint not null,
  state text not null, attempt integer not null default 0,
  epoch_id integer, data_hash text, last_error_code text, last_error text,
  next_run_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  primary key (distributor, period_start)
);

create table outbox_txs (
  id bigserial primary key, sender text not null, purpose text not null unique,
  to_address text not null, data text not null, nonce integer,
  tx_hash text, status text not null default 'queued',      -- queued|sent|confirmed|failed
  gas_used numeric(78,0), fee_paid numeric(78,0),
  created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);

create table profiles (
  distributor text primary key references distributors,
  name text not null, description text not null default '', website text,
  signer text not null, nonce integer not null, updated_at timestamptz not null default now()
);

create table factories (
  address text primary key, chain_id bigint not null,
  deploy_block bigint not null, publisher text not null, attester text not null,
  params jsonb not null, retired boolean not null default false
);

create table contract_artifacts (           -- written by ops from the tested image
  name text not null, commit text not null,
  standard_json jsonb not null, abi jsonb not null, bytecode text not null,
  primary key (name, commit)
);

create table settings (key text primary key, value jsonb not null, updated_at timestamptz not null default now());
-- keys: site_open, hidden_distributors

create table launch_steps (
  id text primary key,                     -- T1..T8, M1..M6
  state text not null,                     -- pending|running|done|waiting|needs_agent
  attempt integer not null default 0, detail jsonb not null default '{}',
  started_at timestamptz, finished_at timestamptz
);

create table ops_runs (
  id bigserial primary key, command text not null, commit text not null,
  passed boolean, summary jsonb not null default '{}',
  started_at timestamptz not null default now(), finished_at timestamptz
);

create table heartbeats (
  service text primary key, version text not null, detail jsonb not null, at timestamptz not null
);
```

Skema `attester` punya salinan sendiri dari `chain_cursors`, `token_transfers`, `balance_checkpoints`, ditambah `reviews(distributor, epoch_id, verdict, reasons jsonb, engine_sha256, checked_at)`.

`purpose` di `outbox_txs` unik, misalnya `propose:0xabc…:7:<dataHash>`. Ini yang mencegah transaksi ganda setelah restart.

## 4. Indexer

1. Memantau factory, semua distributor dan splitter, serta token yang dipakai policy aktif.
2. Baca log per rentang blok yang **menyesuaikan diri**: mulai 10.000 blok, kalikan dua bila sukses dan ringan, bagi dua bila RPC menolak. Batas antar-penyedia sangat berbeda (100 sampai 100.000 blok, sebagian membatasi ukuran jawaban). Jangan menanam angka tetap.
3. Menulis log dan memajukan kursor dalam **satu** transaksi database.
4. Proses dua lapis: sampai blok `latest` untuk tampilan, dan `safe` untuk perhitungan epoch. Baris di atas `safe` dihapus dan dibaca ulang bila hash blok berubah.
5. Waktu blok diambil dari `eth_getBlockByNumber`, bukan dari field log.
6. Token baru: cari blok pembuatannya lewat Blockscout, lalu baca semua `Transfer` sejak itu. Tampilkan progres di `/v1/distributors/:address`.
7. `balance_checkpoints` ditulis di setiap `endBlock` supaya epoch berikutnya tidak membaca ulang dari awal. Simpan dua checkpoint terakhir dan `token_transfers` yang belum dirangkum.

Chain ini membuat blok kira-kira setiap 100 ms, sekitar 6 juta blok per minggu. Indeks dan rentang harus dirancang untuk itu.

## 5. Publisher

Berjalan tiap 30 detik untuk setiap distributor.

```mermaid
stateDiagram-v2
  [*] --> waiting
  waiting --> building: periode selesai, pool ≥ minPool, tidak ada epoch tertunda
  waiting --> rolled_over: pool < minPool
  rolled_over --> waiting
  building --> built: ledger, mesin A, rekonsiliasi
  building --> held: galat yang tidak pulih sendiri
  built --> proposed: propose terkonfirmasi
  proposed --> attested: event EpochAttested
  proposed --> cancelled: event EpochCancelled
  cancelled --> building: dibatalkan attester, percobaan pertama, atau hanya karena ada dana baru
  cancelled --> held: dibatalkan issuer, atau ditolak dua kali
  attested --> done: status Open
```

**Membuat ledger**

1. Baca keadaan kontrak lewat `multicall` di satu blok: `nextPeriodStart`, `epochCount`, `available`, `policyHash`, `pendingPolicy`, `publisher`, status epoch terakhir.
2. Bila `publisher` di kontrak bukan alamat service ini, jangan lakukan apa pun. UI menampilkan "Uses a custom publisher".
3. Tentukan policy yang berlaku: `pendingPolicy` bila `effectiveAt != 0` dan `periodStart ≥ effectiveAt`, selain itu yang aktif. Tanpa isi policy di database: `held: POLICY_UNKNOWN`.
4. Hitung jendela blok dan pool sesuai `04` §2.
5. Tulis ledger, jalankan mesin A, lakukan rekonsiliasi (§6.4).
6. Simpan `ledgers` dan `payouts` dalam satu transaksi, baru kirim `propose`. API **menyembunyikan** `payouts` sampai indexer melihat `EpochProposed` dengan `data_hash` yang sama. Bila `propose` gagal final, hapus baris itu.
7. `dataURI` = `${PUBLIC_API_URL}/v1/ledgers/{dataHash}`.

**Setelah pembatalan:** bila `cancelled_by` adalah owner, jangan mengusulkan ulang isi yang sama secara otomatis. Tandai `held: CANCELLED_BY_ISSUER`. Issuer melanjutkan dari halaman Manage lewat tombol *Propose again* (pesan bertanda tangan, `07` §4). Bila dibatalkan attester: susun ledger baru dan usulkan **sekali** lagi. Bila catatan attester menyebut A6 atau A10, transfer token itu dibaca ulang dari RPC lebih dulu. Penolakan kedua → `held: ATTESTER_REJECTED` dan alarm. Penolakan yang hanya menyangkut A8 tidak dihitung: ada dana baru yang masuk, dan epoch diusulkan lagi dengan jeda yang tumbuh dari 1 menit sampai 1 jam (`16` D-66).

**Perawatan:** `cancel` untuk epoch basi, `close` untuk epoch yang berakhir, dan `release` pada splitter bila `pending` ≥ 10× perkiraan biaya gas.

## 6. Attester

Dipicu event `EpochProposed` dari RPC B, ditambah pemindaian tiap 60 detik.

### 6.1 Pemeriksaan (semua harus lolos)

| ID | Pemeriksaan |
|---|---|
| A1 | Distributor berasal dari factory resmi dan `attester`-nya adalah alamat service ini |
| A2 | `keccak256(ledger)` = `dataHash` di chain |
| A3 | Kepala ledger cocok dengan chain: chain, distributor, epoch, policy, periode, jendela |
| A4 | Isi policy cocok dengan `policyHash`, dan policy itu yang berlaku untuk `periodStart` |
| A5 | `startBlock` dan `endBlock` benar menurut RPC B, dan `endBlock` sudah aman |
| A6 | Baris `x`, `o`, `t`, `w` sama persis dengan yang dibuat attester sendiri dari RPC B |
| A7 | `pool` ≤ batas nilai per epoch (`13` §5) dan ≤ `available()` + `total` epoch ini di kontrak |
| A8 | Pool tidak sengaja dikecilkan: `pool` ≥ min(`available()` di blok tepat sebelum `propose`, batas) − 0,5% |
| A9 | Mesin B menghasilkan `root`, `total`, dan `count` yang sama dengan chain |
| A10 | Rekonsiliasi saldo (§6.4) lolos |

### 6.2 Hasil

- Semua lolos → `attest(id, root, dataHash)`.
- A1–A4 gagal → langsung `cancel(id)`. Masukannya sudah pasti salah.
- A5–A10 gagal → baca ulang semua data dari nol setelah 2 menit dan periksa sekali lagi. Gagal lagi → `cancel(id)`, simpan alasan, alarm **kritis**. Jeda ini mencegah satu gangguan RPC membatalkan epoch yang benar.
- RPC atau database bermasalah → **tidak** melakukan apa pun, coba lagi. Epoch menjadi basi setelah `staleAfter`, dan itu aman.

### 6.3 Aturan kemandirian

- RPC B harus dari penyedia berbeda. Bila di testnet hanya ada satu RPC yang memadai, setel `ATTESTER_RPC_INDEPENDENT=false` dan status menampilkannya. Di production nilai ini **harus** `true`.
- Attester tidak membaca `payouts`, `token_transfers` publik, atau hasil publisher. Epoch yang disetujui dengan kuncinya tanpa catatannya sendiri diperiksa dengan cara yang sama, dan dibatalkan sebelum klaim dibuka bila tidak lolos atau tidak sempat diperiksa (`16` D-70). Ia hanya membaca berkas ledger dan isi policy, lalu memeriksa hash keduanya.

### 6.4 Rekonsiliasi saldo

Dilakukan publisher dan attester masing-masing, di blok `endBlock − 1` bila RPC punya state-nya, atau di blok terbaru setelah memutar transfer sampai blok itu.

1. Jumlah semua saldo hasil perhitungan = `totalSupply()`.
2. `balanceOf` untuk 200 pemegang terbesar ditambah 100 acak (benih = `dataHash`) sama persis.

Gagal berarti token mengubah saldo tanpa event, atau ada log yang hilang: `held: RECONCILIATION_FAILED`. Token ditandai dan wizard menolaknya untuk distributor baru.

## 7. Job lain

| Job | Service | Jadwal | Isi |
|---|---|---|---|
| `verify-source` | `indexer` | Saat ada kontrak baru, ulangi 5× dengan jeda naik | Verifikasi di Blockscout. Mati bila `EXPLORER_API_URL` kosong |
| `gas-watch` | `ops` | 5 menit | Saldo publisher dan attester. Di bawah kebutuhan 7 hari → `distribute-gas` dari Treasury, lalu alarm bila Treasury juga kurang |
| `drift-check` | `ops` | 1 jam | Bandingkan database dengan kontrak: `reserved`, `claimed`, `epochCount` |
| `recompute-audit` | `ops` | Harian | Ambil 5 epoch lama secara acak, unduh ledger lewat API publik, hitung ulang, bandingkan root di chain |
| `backup` | `ops` | Harian | `pg_dump` terkompresi ke volume `ops`, simpan 7. Versi klien sama dengan server |
| `prune` | `indexer` | Harian | Hapus policy tak terpakai > 7 hari, transfer yang sudah dirangkum checkpoint, dan log `ops_runs` > 90 hari |

## 8. Profil distributor

Nama (≤ 40), deskripsi (≤ 280), dan situs (https) disimpan di luar chain, ditandatangani owner dengan EIP-712:

```
Domain: { name: "Azara", version: "1", chainId, verifyingContract: distributor }
Profile: { name: string, description: string, website: string, nonce: uint256, deadline: uint256 }
```

Verifikasi memakai `publicClient.verifyTypedData` agar dompet kontrak (ERC-1271) bisa. Teks dibersihkan dari karakter kontrol dan pengubah arah. UI selalu menampilkan alamat dan kalimat "Name set by the issuer". Nama yang meniru proyek lain bisa disembunyikan lewat `HIDDEN_DISTRIBUTORS` atau `settings.hidden_distributors`: hilang dari Explore dan statistik, tetapi halaman langsung dan klaim tetap bekerja.

## 9. Pengiriman transaksi

1. Tulis niat ke `outbox_txs`.
2. `simulateContract` di blok terbaru. Revert → terjemahkan galat kontrak ke kode, jangan kirim.
3. Kirim dengan nonce dari penghitung lokal yang dicocokkan dengan chain. Batas gas = estimasi × 1,3.
4. Tunggu receipt, cek `status`, lalu tunggu event terbaca indexer.
5. Tidak ada receipt dalam 60 detik: cari hash di RPC lain sebelum mengirim ulang dengan nonce yang sama.
6. Batas biaya per transaksi: `MAX_TX_FEE_WEI`. Terlewati → tahan dan alarm.

## 10. Urutan mulai dan ketahanan

- Migrasi hanya dijalankan `api`. Service lain menunggu versi skema yang diharapkan sampai 5 menit, lalu berhenti dengan pesan jelas.
- Semua pekerjaan idempoten. Kuncinya: `(distributor, period_start)` untuk epoch, `purpose` untuk transaksi, `(tx_hash, log_index)` untuk event.
- Kursor chain dan data yang dihasilkannya selalu ditulis dalam satu transaksi.
- Setiap putaran worker punya batas waktu, dan galat satu distributor tidak menghentikan distributor lain.
- Jam yang dipakai untuk keputusan adalah `timestamp` blok, bukan jam server.
