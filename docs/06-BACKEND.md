# 06 · Backend

## 1. Umum

- Node.js, TypeScript, satu Dockerfile multi-stage per service, pengguna non-root, `NODE_ENV=production`. Hanya workbench yang berjalan sebagai root, karena ia memasang alat sendiri. Ia tidak memegang rahasia.
- Setiap service menyajikan `GET /healthz` (proses hidup) dan `GET /readyz` (database dan RPC sudah menjawab, jadi service bisa mengambil alih). Railway memakai `/readyz` sebagai healthcheck, hanya saat deploy. Worker yang masih menunggu kunci §1 sudah siap, karena yang lama baru berhenti setelah yang baru siap. Keadaan sesudahnya ada di `heartbeats` dan `/v1/status`.
- Log JSON lewat `pino` dengan `service`, `env`, `requestId`, `distributor`, `epochId`, `txHash`. Kunci, header otorisasi, dan URL RPC berisi API key disensor, juga di alarm, `heartbeats`, dan alasan yang tampil lewat API.
- `SIGTERM`: berhenti mengambil pekerjaan, selesaikan yang berjalan (maks 25 detik), tutup koneksi.
- **`awaiting_contracts`:** bila `eth_getCode(FACTORY_ADDRESS)` kosong, service tetap `ready`, menulis detak dengan keadaan itu, dan memeriksa lagi setiap 60 detik. Tidak ada service yang gagal mulai karena kontrak belum ada.
- **`awaiting_engine`:** selama mesin kedua belum bisa dimuat, attester menulis detak dengan keadaan itu, dan `/status` menampilkannya sebagai `delayed`, karena tidak ada epoch yang bisa disetujui. Alarmnya `ENGINE_HASH` bila mesin itu bukan yang dikunci, dan `TASK_FAILING` setelah 5 menit (`14` §1).
- Worker tunggal memegang `pg_advisory_lock` di koneksi khusus. Bila dua instance menyala saat deploy, yang kedua menunggu. Pemegangnya berhenti bila koneksi itu diam selama 10 detik, dan Postgres melepas kuncinya sekitar semenit setelah mesin pemegangnya hilang (`16` D-114).
- Migrasi database dijalankan `ops`: oleh `autopilot` saat mulai, dan oleh `database-setup`, `rehearsal-reset`, serta `restore`. Service lain tidak punya peran yang bisa mengubah tabel (`16` D-79).

## 2. Role database

| Role | Hak |
|---|---|
| `azara_app` | Baca-tulis skema `public` (indexer, publisher, api, ops). **Baca** `attester.reviews`, `attester.heartbeats`, dan `attester.outbox_txs` |
| `azara_attester` | Baca-tulis skema `attester`. **Baca** `public.ledgers`, `public.policies`, `public.chain_cursors`, dan `public.schema_migrations` saja |
| `azara_migrator` | Pemilik semua tabel. Hanya untuk migrasi, dan kata sandinya hanya ada di `ops` |

## 3. Skema (Postgres)

Sumbernya `packages/db/migrations/*.sql`, dengan tipe TypeScript di `packages/db/src/schema.ts`. Migrasi yang sudah berjalan tidak pernah diubah. Jumlah token `numeric(78,0)`, alamat dan hash teks huruf kecil, waktu blok detik Unix (`bigint`). Pengecualiannya `balance_checkpoints.balance`, yaitu `numeric` tanpa batas, karena jumlah semua transfer yang dilaporkan token jahat bisa lebih dari 78 digit.

| Tabel | Isi | Kunci |
|---|---|---|
| `chain_head` | Blok terbaru dan blok aman, dengan waktunya | satu baris |
| `chain_cursors` | Sampai mana setiap aliran log dibaca, dan dari mana | `stream` |
| `chain_events` | Event mentah semua kontrak Azara, supaya reorg cukup diputar ulang (`16` D-32) | `(block_number, log_index, block_hash)` |
| `factories` | Factory, operator, dan batas waktunya | `address` |
| `distributors` | Keadaan setiap distributor, dengan peran dan policy yang dijadwalkan | `address` |
| `splitters` | Splitter dan jumlah yang sudah lewat | `address` |
| `epochs` | Epoch: `proposed`, `review`, `cancelled`, atau `closed`. `open`, `ended`, dan `stale` diturunkan dari waktu. Juga siapa yang mengusulkan dan membatalkan, `data_uri`, dan `claimed_count` | `(distributor, id)` |
| `claims` | Klaim yang terjadi di chain | `(distributor, epoch_id, account)` |
| `fundings` | Dana masuk | `(distributor, block_number, log_index)` |
| `tokens` | Nama, desimal, dan `status`: `ok`, `unreliable`, atau `over_capacity` | `address` |
| `token_transfers`, `balance_checkpoints` | Transfer yang belum dirangkum, dan saldo sebelum sebuah blok | `(token, block_number, …)` |
| `policies` | Policy: isi, dan teks persis yang di-hash | `hash` |
| `ledgers` | Ledger dan hasilnya (gzip), dan simpul pohon untuk proof | `data_hash` |
| `payouts` | Pembayaran per penerima, dengan posisinya di pohon | `(distributor, epoch_id, account)` |
| `epoch_jobs` | Keadaan pekerjaan publisher (§5) | `(distributor, period_start)` |
| `outbox_txs` | Transaksi: tujuan (`null` untuk membuat kontrak), data, nilai, nonce, byte yang ditandatangani, biaya, galat | `id`, dan `purpose` unik |
| `profiles` | Nama, deskripsi, dan situs dari owner | `distributor` |
| `contract_artifacts`, `source_checks` | Standard JSON input yang diuji, dan kemajuan verifikasi sumber | `(name, commit)`, `address` |
| `settings` | `site_open`, `notice`, `hidden_distributors`, `gate`, `funding`, `peer`, `factory_wait_block:<alamat>` | `key` |
| `launch_steps`, `ops_runs`, `heartbeats` | Langkah autopilot, hasil perintah, detak service | `id`, `id`, `service` |

Skema `attester` punya `chain_cursors`, `token_transfers`, `balance_checkpoints`, `outbox_txs`, dan `heartbeats` sendiri, ditambah `known_distributors` dan `reviews(distributor, epoch_id, attempt, verdict, checks, data_hash, proposal, engine_sha256, checked_at)`. `proposal` adalah hash seluruh isi usulan di chain, jadi satu keputusan hanya berlaku untuk satu usulan (`16` D-80).

`purpose` di `outbox_txs` unik, misalnya `propose:0xabc…:7:<dataHash>`. Ini yang mencegah transaksi ganda setelah restart.

## 4. Indexer

1. Memantau factory, semua distributor dan splitter, serta token yang dipakai policy aktif.
2. Baca log per rentang blok yang **menyesuaikan diri**: mulai 10.000 blok, kalikan sampai empat bila sukses dan ringan. Bila RPC menolak, kembali ke rentang terakhir yang berhasil, atau bagi dua bila belum ada. Batas antar-penyedia sangat berbeda (100 sampai 100.000 blok, sebagian membatasi ukuran jawaban). Jangan menanam angka tetap.
3. Menulis log dan memajukan kursor dalam **satu** transaksi database.
4. Proses dua lapis: sampai blok `latest` untuk tampilan, dan `safe` untuk perhitungan epoch. Baris di atas `safe` dihapus dan dibaca ulang bila hash blok berubah. Blok yang tidak dikenal sebuah server RPC bukan reorganisasi: server itu tertinggal, dan putarannya diulang.
5. Waktu blok diambil dari `eth_getBlockByNumber`, bukan dari field log, karena server RPC resmi mengisi `blockTimestamp` dengan `0x0` kecuali untuk beberapa blok terbaru. Waktu tidak pernah mundur dari satu blok ke blok berikutnya, jadi blok di antara dua blok dengan waktu yang sama tidak ditanyakan. Biasanya itu dua atau tiga permintaan per detik waktu chain, dan tidak pernah lebih dari satu per blok yang berisi event.
6. Token baru: cari blok pembuatannya lewat Blockscout, lalu baca semua `Transfer` sejak itu. Tampilkan progres di `/v1/distributors/:address`. Nama token dan aset ditanyakan setelah transfernya, paling banyak 30 alamat per putaran: aset yang didukung dan token yang diikuti lebih dulu, lalu yang paling lama menunggu. Alamat yang namanya tetap tidak diketahui ditanya lagi setelah 1, 2, 4, 8, dan 16 hari, lalu setiap 30 hari. Distributor atau policy baru yang menyebutnya memulai jeda itu dari awal.
7. `balance_checkpoints` ditulis di setiap `endBlock` supaya epoch berikutnya tidak membaca ulang dari awal. Simpan dua checkpoint terakhir dan `token_transfers` yang belum dirangkum.

Chain ini membuat blok kira-kira setiap 100 ms, sekitar 6 juta blok per minggu. Indeks dan rentang harus dirancang untuk itu.

## 5. Publisher

Berjalan tiap 30 detik untuk setiap distributor (2 detik di `rehearsal`, supaya periode 60 detik bisa diuji).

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

**Setelah pembatalan:** bila `cancelled_by` adalah owner, jangan mengusulkan ulang isi yang sama secara otomatis. Tandai `held: CANCELLED_BY_ISSUER`. Issuer melanjutkan dari halaman Manage lewat tombol *Propose again* (pesan bertanda tangan, `07` §4). Untuk periode yang sama, permintaan kedua dan seterusnya menunggu lebih lama setiap kali, dari 1 menit sampai 1 hari (`16` D-97). Bila dibatalkan attester: susun ledger baru dan usulkan **sekali** lagi. Bila catatan attester menyebut A6 atau A10, transfer token itu dibaca ulang dari RPC lebih dulu. Penolakan kedua → `held: ATTESTER_REJECTED` dan alarm. Penolakan yang hanya menyangkut A8 tidak dihitung: ada dana baru yang masuk, dan epoch diusulkan lagi. Yang pertama langsung, sesudah itu dengan jeda yang tumbuh dari 1 menit sampai 1 jam (`16` D-66).

**Perawatan:** `cancel` untuk epoch basi, `close` untuk epoch yang berakhir, dan `release` pada splitter bila bagian distributornya ≥ 10× perkiraan biaya gas, paling banyak 20 splitter per jam (`16` D-96).

## 6. Attester

Membaca keadaan semua distributor dari RPC B tiap 15 detik (2 detik di `rehearsal`). Event tidak dibutuhkan: usulan yang terlewat ditemukan pada putaran berikutnya.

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
- A1 gagal → bukan distributor yang dilayani service ini, jadi epoch-nya dibiarkan.
- A2–A4 gagal → langsung `cancel(id)`. Masukannya sudah pasti salah.
- A5–A10 gagal → baca ulang semua data dari nol setelah 2 menit dan periksa sekali lagi. Gagal lagi → `cancel(id)`, simpan alasan, alarm **kritis**. Jeda ini mencegah satu gangguan RPC membatalkan epoch yang benar.
- RPC atau database bermasalah → **tidak** melakukan apa pun, coba lagi. Epoch menjadi basi setelah `staleAfter`, dan itu aman.

### 6.3 Aturan kemandirian

- RPC B harus dari penyedia berbeda. Bila di testnet hanya ada satu RPC yang memadai, setel `ATTESTER_RPC_INDEPENDENT=false` dan status menampilkannya. Di production nilai ini **harus** `true`.
- Attester tidak membaca `payouts`, `token_transfers` publik, atau hasil publisher. Epoch yang disetujui dengan kuncinya tanpa catatannya sendiri diperiksa dengan cara yang sama, dan dibatalkan sebelum klaim dibuka bila tidak lolos atau tidak sempat diperiksa (`16` D-70). Pembatalan yang gagal dicoba lagi di setiap putaran selama epoch itu masih `Review`. Ia hanya membaca berkas ledger dan isi policy, lalu memeriksa hash keduanya.
- Kunci attester hanya menandatangani keputusan yang dibuat proses itu sendiri sejak mulai. Isi databasenya bukan alasan untuk menyetujui apa pun: setelah restart, usulan yang persetujuannya belum terkirim diperiksa lagi (`16` D-80).

### 6.4 Rekonsiliasi saldo

Dilakukan publisher dan attester masing-masing, di blok terbaru setelah memutar transfer sampai blok itu. RPC publik hanya menyimpan state beberapa ratus blok (`10` §3), jadi state di `endBlock − 1` tidak diandalkan.

1. Jumlah semua saldo hasil perhitungan = `totalSupply()`.
2. `balanceOf` untuk 200 pemegang terbesar ditambah 100 acak (benih = `dataHash`) sama persis.

Gagal berarti token mengubah saldo tanpa event, atau ada log yang hilang: `held: RECONCILIATION_FAILED`. Token ditandai dan wizard menolaknya untuk distributor baru.

## 7. Job lain

| Job | Service | Jadwal | Isi |
|---|---|---|---|
| `verify-source` | `indexer` | Saat ada kontrak baru, ulangi 5× dengan jeda naik | Verifikasi di Blockscout. Mati bila `EXPLORER_API_URL` kosong |
| `gas-watch` | `ops` | 5 menit | Saldo publisher dan attester. Di bawah kebutuhan 7 hari → `distribute-gas` dari Treasury, lalu alarm bila Treasury juga kurang atau batas `10` §6 tercapai |
| `drift-check` | `ops` | 1 jam, 30 detik di `rehearsal` | Bandingkan database dengan kontrak: `reserved`, `claimed`, `epochCount`, `nextPeriodStart`, pemilik, calon pemilik, operator, dan policy. Yang dibandingkan setiap kali: semua distributor, semua epoch yang belum berakhir atau berakhir dalam 2 hari terakhir, dan paling banyak 1.000 epoch yang lebih lama secara bergiliran. Perintah `drift-check` membandingkan semua epoch |
| `recompute-audit` | `ops` | Harian | Ambil 5 epoch lama secara acak, unduh ledger lewat API publik, hitung ulang, bandingkan root di chain |
| `backup` | `ops` | Harian | `pg_dump` terkompresi ke volume `ops`, simpan 7. Versi klien sama dengan server |
| `prune` | `indexer` | 1 jam | Hapus policy tak terpakai > 7 hari, transfer yang sudah dirangkum checkpoint, dan log `ops_runs` > 90 hari. Attester merangkum transfer di skemanya sendiri |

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
5. Tidak ada receipt: kirim lagi byte yang sama, dengan nonce yang sama, pada setiap putaran. Setelah 60 detik periksa nonce di chain. Transaksi baru hanya dibuat dalam dua keadaan (`16` D-106): transaksi lain sudah memegang nonce itu selama 60 detik, atau RPC menolak byte itu karena biayanya kini terlalu rendah. Dalam keadaan kedua nonce-nya tetap sama, jadi hanya satu dari keduanya yang bisa masuk ke blok.
6. Batas biaya per transaksi: `MAX_TX_FEE_WEI`. Terlewati → tahan dan alarm.
7. Tepat sebelum menandatangani, publisher (`16` D-71) dan attester (`16` D-80) memeriksa sendiri apakah transaksi itu memang boleh mereka kirim. Baris di `outbox_txs` saja tidak cukup. Usulan yang sempat menunggu, misalnya karena biayanya terlalu tinggi, juga dibandingkan dengan keadaan saat itu. Bila attester akan menolaknya, usulan itu tidak dikirim dan epochnya dihitung lagi (`16` D-117).

## 10. Urutan mulai dan ketahanan

- Migrasi hanya dijalankan `ops`, jadi `ops` di-deploy lebih dulu. Service lain menunggu versi skema yang diharapkan sampai 5 menit, lalu berhenti dengan pesan jelas.
- Semua pekerjaan idempoten. Kuncinya: `(distributor, period_start)` untuk epoch, `purpose` untuk transaksi, `(block_number, log_index, block_hash)` untuk event.
- Kursor chain dan data yang dihasilkannya selalu ditulis dalam satu transaksi.
- Setiap putaran worker punya batas waktu, dan galat satu distributor tidak menghentikan distributor lain.
- Jam yang dipakai untuk keputusan adalah `timestamp` blok, bukan jam server.
