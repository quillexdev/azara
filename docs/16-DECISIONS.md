# 16 · Keputusan dan fakta

Agent menambah entri di sini saat membuat keputusan baru. Format: tanggal, keputusan, alasan, akibat.

## 1. Keputusan

| ID | Keputusan | Alasan |
|---|---|---|
| D-01 | Dua kunci (propose dan attest) ditambah masa tinjau | Brief awal hanya punya satu `poster`. Satu kunci bocor bisa mengalihkan semua dana yang tersedia |
| D-02 | Daun Merkle memuat chain, distributor, dan epoch | Brief awal memakai `(address, uint256)` dan mengandalkan root yang tidak berulang. Pengikatan langsung lebih kuat |
| D-03 | Bobot rata-rata waktu, bukan potret satu blok | Potret bisa diakali dengan membeli sesaat sebelum hitungan |
| D-04 | Distributor dideploy penuh, bukan clone | Clone tidak bisa menerima ETH dari `transfer` 2.300 gas |
| D-05 | Rattle sebagai mesin kedua, dengan cadangan Rust | Rattle adalah riset yang tidak dipelihara, dan compiler-nya butuh RAM lebih besar dari satu replika Railway Pro |
| D-06 | Financial Engine tidak dikerjakan | Pemilik memilih Revenue Distribution. Hanya `mul_div` 512 bit yang dibutuhkan |
| D-07 | Tanpa biaya protokol | Kontrak lebih sederhana. Bila kelak dibutuhkan, tambahkan di factory versi baru dan tampilkan terbuka |
| D-08 | Tidak ada admin global | Tidak ada satu pihak yang bisa menjeda atau menarik dana. Akibatnya rotasi kunci operator dilakukan per distributor |
| D-09 | Batas nilai awal per epoch | Membatasi kerugian selama kontrak belum ditinjau pihak independen |
| D-10 | Semua uji di Railway terhadap lingkungan live | Permintaan pemilik: tidak ada uji lokal atau CI GitHub |
| D-11 | Tidak ada teks "not audited" di web, dan tidak ada klaim audit | Permintaan pemilik, dengan syarat tidak menyesatkan. Fakta kuasa dan batas ditampilkan di `/security` |
| D-12 | Berkas ledger di Postgres | Cukup untuk kapasitas v1, tanpa layanan tambahan |
| D-13 | Wizard mengirim policy sebelum transaksi | Mencegah distributor yang aturannya tidak diketahui |
| D-14 | Satu pengerjaan tanpa henti, tanpa pertanyaan | Permintaan pemilik. Semua titik keputusan diganti aturan tetap dan cadangan di `15` §6 |
| D-15 | Lingkungan `rehearsal` dengan chain privat di Railway | Membuktikan seluruh sistem sebelum testnet, tanpa uji lokal. Tanpa ini, "tinggal deploy ke testnet" tidak bisa dibuktikan |
| D-16 | Deploy testnet dan mainnet oleh autopilot, dipicu saldo | Pemilik hanya mengisi saldo. Mengirim ETH mainnet setelah melihat hasil gerbang adalah persetujuannya |
| D-17 | Factory dideploy dari nonce 0 Treasury | Alamatnya diketahui di muka, jadi tidak ada konfigurasi atau deploy ulang setelah kontrak muncul |
| D-18 | Attester memeriksa dua kali sebelum membatalkan | Satu gangguan RPC tidak boleh membatalkan epoch yang benar |
| D-19 | Mesin selalu mengecualikan distributor | Mesin acuan versi pertama hanya mengecualikan alamat nol, padahal aturannya menyebut keduanya. Vektor V5 menguji ini |
| D-20 | Semua halaman web dirender dinamis | CSP dengan nonce tidak bisa dipakai pada HTML yang di-cache |

## 2. Fakta yang sudah dicek (22 Desember 2026)

| Fakta | Sumber |
|---|---|
| Rattle commit `3237c1496bb7566637d2bacf51c67d8c984d4e56`, 17 Des 2026, Apache-2.0, tidak dipelihara, bukan untuk produksi | `github.com/anthropics/rattle`, README dan `docs/THREAT_MODEL.md` |
| Bootstrap 4–6 jam, 12 core, 32 GiB. Pemakaian 16 GiB, AVX2, disk 10 GB | `rattle/README.md` |
| Chain ID, RPC, explorer | `docs.robinhood.com/chain/connecting`, viem 2.58.15 |
| `block.number` = perkiraan L1, batas kode 96 KB | `docs.robinhood.com/chain/differences-from-ethereum` |
| WETH mainnet dan testnet | `docs.robinhood.com/chain/protocol-contracts` |
| USDG mainnet | Beberapa sumber pihak ketiga yang mengutip dokumentasi resmi. **Cek ulang di chain** |
| Blok kira-kira 100 ms, batas `eth_getLogs` berbeda antar-penyedia | Dokumentasi penyedia RPC, viem |
| Satu replika Railway Pro: 24 vCPU, 24 GB. Build: Hobby 40 menit, Pro 90 menit | `docs.railway.com/reference/scaling`, `railway.com/pricing` |
| Versi paket di `02` §5 | npm |
| `railway ssh -- <perintah>` berjalan tanpa TTY. Kode keluarnya tidak dijelaskan. Butuh kunci SSH terdaftar | `docs.railway.com/cli/ssh` |
| `vercel deploy --yes --project`, `--prod`, `--build-env`. Deploy pertama sebuah project selalu production | `vercel.com/docs/cli/deploy` |
| ABI di `17` §4 lolos `parseAbi`, vektor V1–V5 dijalankan | Dijalankan saat spesifikasi ditulis |

## 3. Harus dibuktikan agent

- [ ] Alamat USDG resmi di testnet, atau pakai `StagingUSD`
- [ ] Tag `safe` didukung kedua RPC
- [ ] RPC B independen untuk mainnet
- [ ] Next 16.5, TypeScript 7, dan Drizzle berjalan bersama di build Vercel dan Railway
- [ ] Ukuran bytecode factory
- [ ] Biaya gas nyata tiap fungsi
- [ ] Apakah distributor bisa menjadi penerima fee di launchpad tertentu. Jangan menyebut nama apa pun sebelum terbukti

## 4. Log

| Tanggal | Entri |
|---|---|
| 2026-12-22 | Spesifikasi versi 1 dibuat |
| 2026-12-22 | Versi 2: satu pengerjaan utuh, `rehearsal`, autopilot, blueprint, perbaikan mesin acuan (D-14 sampai D-20) |
| 2026-12-22 | **D-21.** Workspace Railway ternyata paket **Hobby**, bukan Pro. Batas yang terbaca lewat API Railway: 8 vCPU dan 8 GB per replika, volume maksimal 5 GB, build maksimal 40 menit, satu environment baru per 30 detik. Paket tidak dinaikkan (`AGENTS.md` §9). Akibat: ukuran service dan volume di `11` §2 mengikuti batas ini |
| 2026-12-22 | **D-22.** Bootstrap Rattle butuh RAM 32 GiB dan 4–6 jam. Replika Hobby hanya 8 GB, di bawah ambang "coba satu kali" (20 GiB) di `05` §4, dan `RATTLE_SSH_TARGET` tidak ada. Mesin kedua memakai L0 (Rust). `rattle-forge` tetap ditulis supaya L1 dan L2 bisa dijalankan di mesin 32 GiB |
| 2026-12-22 | **D-23.** TypeScript 5.9.3, bukan 7.1.2. `typescript-eslint` 8.76.0 hanya menerima `typescript >=4.8.4 <6.1.0`, dan aturan lint berbasis tipe (misalnya `no-floating-promises`) dibutuhkan untuk menangkap `await` yang hilang. Cadangan resmi di `15` §6 |
| 2026-12-23 | **D-24.** Beberapa versi di `02` lebih muda dari 3 hari, padahal `13` §2 melarangnya. Aturan keamanan menang: `viem` 2.58.14 (bukan 2.58.15), `typescript-eslint` 8.76.0, `vite` 8.4.4. `viem` 2.58.14 sudah memuat kedua chain Robinhood dan ABI di `17` §4 tetap lolos `parseAbi` |
| 2026-12-23 | **D-25.** Ledger tanpa baris `end` menghasilkan `BAD_HEADER`, sesuai mesin acuan di `04` §9. Tabel galat di `04` §8 tidak menyebut kasus ini |
| 2026-12-23 | **D-26.** Empat penguatan kontrak di luar teks `03` §6–§8, tanpa mengubah fungsi, event, atau galat yang ada: (1) kunci yang mengusulkan sebuah epoch tidak bisa menyetujuinya walau perannya sudah ditukar menjadi attester, karena tanpa ini satu kunci bisa membuka klaim; (2) `rescue` gagal bila saldo aset payout berkurang, sehingga alamat kedua sebuah token tidak menjadi jalan keluar; (3) `propose` memakai `nonReentrant`, karena token dengan panggilan balik bisa membuat `available()` terlalu besar di tengah klaim; (4) `startAt` yang ekstrem menghasilkan `InvalidConfig`, bukan panic |
| 2026-12-23 | **D-27.** ABI di `17` §4 tidak memuat tiga galat bawaan OpenZeppelin yang ada di artefak: `OwnableInvalidOwner`, `ReentrancyGuardReentrantCall`, dan `SafeERC20FailedOperation`. Ketiganya ditambahkan di `abi.ts`, supaya ABI sama persis dengan artefak dan galatnya bisa diterjemahkan |
| 2026-12-23 | **D-28.** Factory dideploy oleh `ops contracts-deploy` lewat viem, bukan `Deploy.s.sol` (`11` §8). Foundry memakai perkiraan gas sendiri yang tidak memuat biaya data L1, sedangkan transaksi nonce 0 yang gagal menghanguskan alamat factory. Parameter tiap lingkungan ada di `contracts/limits.json` |
| 2026-12-23 | **D-29.** RPC dipilih dari pengukuran S1. Mainnet: A resmi, B `robinhood.daybreak-rpc.network`. Testnet: A resmi, B `robinhood-sepolia-rpc.publicnode.com`. `rpc.ordofi.network` tidak bisa di-resolve. Semua service mengirim paling banyak 5 permintaan per detik ke tiap URL, karena RPC publik menjawab 429 saat dihujani permintaan |
| 2026-12-23 | **D-30.** `pg-boss` tidak dipakai. Ia membuat skema dan tabelnya sendiri saat berjalan, padahal hanya `azara_migrator` yang boleh menjalankan DDL (`06` §2). Tabel `epoch_jobs` dan `outbox_txs` sudah menyimpan keadaan yang harus bertahan, jadi jadwal cukup berupa putaran di dalam service |
| 2026-12-23 | **D-31.** `hono` 5.0.3 dan `@hono/zod-openapi` 1.6.4, versi terbaru yang sudah berumur 3 hari |
| 2026-12-23 | **D-32.** Skema database di `06` §3 ditambah: `chain_events` menyimpan event mentah, sehingga reorg dan perbaikan cukup memutar ulang event tanpa membaca chain lagi. Klaim disimpan di tabel `claims` sendiri, bukan di `payouts`, karena distributor dengan publisher sendiri punya klaim tanpa baris payout. `chain_head` menyimpan blok terbaru dan blok aman untuk `asOfBlock`. Satu kursor `contracts` dipakai untuk factory, distributor, dan splitter, supaya jumlah permintaan tidak bertambah menurut jumlah distributor. Role `azara_attester` tidak bisa menulis ke `public`, jadi skema `attester` juga punya `outbox_txs` dan `heartbeats` sendiri, dan `azara_app` boleh membacanya |
| 2026-12-23 | **D-33.** Skema respons API ada di `packages/protocol/src/api.ts` (`@azara/protocol/api`), dipakai bersama oleh service `api`, web, dan suite uji. Dengan begitu bentuk data tidak ditulis dua kali |
| 2026-12-23 | **D-34.** Kode penahan baru `POLICY_MISMATCH`: policy yang dijadwalkan pemilik bisa menyebut aset atau chain lain, dan kontrak tidak bisa memeriksanya. Epoch ditahan. Aturan baru **tidak** menolong periode yang sudah berjalan, karena kontrak hanya memakainya untuk periode yang mulai setelah jeda, sedangkan awal periode ini tidak bergeser sebelum ada epoch. Jalan keluarnya operator lain. Teksnya ada di `08` §13 |
| 2026-12-23 | **D-35.** `NO_RECIPIENTS` diperlakukan seperti pool di bawah minimum: periode digabung ke periode berikutnya. Tidak ada epoch yang bisa diusulkan tanpa penerima, dan menahannya akan membuat distributor macet sampai ada campur tangan |
| 2026-12-23 | **D-36.** Setelah pemilik membatalkan sebuah epoch, publisher menunggu permintaan ulang yang ditandatangani (EIP-712). Nonce-nya adalah ID epoch yang dibatalkan, jadi satu tanda tangan berlaku untuk satu pembatalan saja |
| 2026-12-23 | **D-37.** Mesin Rust memakai kode keluar 1 untuk "tidak ada jawaban" (masukan atau keluaran gagal, atau ledger di atas 160 MiB). Attester hanya menandatangani setelah kode 0. Berkas sumbernya langsung di `engine/rust/src`, tanpa `src/core` seperti di `02` |
| 2026-12-23 | **D-38.** Tambahan pada respons API: status service `waiting` (hidup, menunggu kontrak), `latestOpenEpoch` di statistik, dan kode peringatan `FEE_TOO_HIGH` serta `LAUNCH_STOPPED`. `totals.received` dibaca dari chain sebagai tersedia + dipesan + sudah diklaim, supaya dana yang masuk sebelum distributor dibuat tetap terhitung |
| 2026-12-23 | **D-39.** `chain_cursors.start_block` menyimpan blok pertama yang pernah dibaca, supaya `/status` bisa menampilkan kemajuan pembacaan yang sebenarnya. Transfer lama diringkas menjadi checkpoint saldo tiap 100.000 transfer, sehingga volume 5 GB cukup |
| 2026-12-23 | **D-40.** Chain privat `rehearsal` berada di belakang penyaring kecil. Metode RPC biasa terbuka untuk browser penguji, sedangkan metode uji (waktu, saldo, reset) butuh rahasia yang hanya dimiliki `ops` |
| 2026-12-23 | **D-41.** Pemeriksaan A8 (`06` §6.1) tidak menghitung dana yang masuk dalam 10 menit terakhir sebelum `propose`. Tanpa kelonggaran ini siapa pun bisa menggagalkan epoch yang benar dengan mengirim sedikit dana tepat saat publisher bekerja. ETH yang dipaksa masuk tanpa event tidak terlihat sebagai dana baru, tetapi tiap percobaan menghabiskan paling sedikit 0,5% pool, dan penerima yang mendapatkannya |
| 2026-12-23 | **D-42.** A5 juga memastikan epoch mencakup semua periode yang sudah selesai (`04` §2), dengan kelonggaran 6 jam. Tanpa ini pemegang kunci publisher bisa memilih sebagian periode yang menguntungkan pemegang tertentu |
| 2026-12-23 | **D-43.** Jeda sebelum pemeriksaan kedua attester adalah yang terkecil dari 2 menit dan `staleAfter`/4, karena `staleAfter` di `rehearsal` hanya 2 menit. Ledger atau policy yang belum ada di database bukan ketidakcocokan: attester menunggu, dan epoch menjadi basi |
| 2026-12-23 | **D-44.** Uji F1 memakai distributor dari factory resmi yang perannya diganti lewat `scheduleRoles`: publisher menjadi kunci uji milik `ops`, attester tetap service. Dengan begitu attester menguji usulan palsu sungguhan, tanpa jalan pintas di kodenya |
| 2026-12-23 | **D-45.** Tambahan skema: `epochs.publisher` (kunci yang mengusulkan), `epochs.cancelled_as` dan `cancelled_at` (peran pembatal pada saat itu), `epoch_jobs.period_end`, `tokens.status = over_capacity`, dan `attester.reviews.data_hash`. Transfer yang disimpan dibatasi 1,5 juta per token dan 4 juta seluruhnya, supaya satu token yang ramai tidak memenuhi volume 5 GB. Bila jumlah seluruhnya terlampaui, token terbesar yang dilepas |
| 2026-12-23 | **D-46.** Setelah database hilang, publisher membangun ulang ledger dari chain, dan attester memeriksa ulang epoch yang pernah ia setujui. Usulan atau persetujuan dengan kunci Azara yang tidak bisa dihitung ulang berarti kunci bocor: alarm kritis, dan epoch dibatalkan selama masih bisa |
| 2026-12-23 | **D-47.** `ops` mengendalikan service `rehearsal` lewat database, bukan lewat API Railway. Railway menolak membuat token project untuk login CLI, dan token milik orang tidak boleh masuk ke service. Gantinya: service yang kehilangan kunci tunggalnya, atau menemukan databasenya dibangun ulang, keluar dengan kode 1, dan Railway menyalakannya lagi (kebijakan `ALWAYS`, bukan `ON_FAILURE`). `rehearsal-reset` cukup mencabut login role, memutus koneksinya, lalu mengembalikannya. Suite gangguan mematikan `indexer`, `publisher`, atau `attester` dengan memutus semua koneksi yang memegang atau menunggu kunci `hashtextextended('<service>', 0)`, menahannya tetap mati dengan memegang kunci itu sendiri, dan menghidupkannya dengan melepas kunci. Cara ini sama di Railway dan di `stack.mjs`. `RAILWAY_TOKEN` tidak ada |
| 2026-12-23 | **D-48.** `publisher` di `rehearsal` selalu berjalan dengan dua replika. F9 dibuktikan dari `pg_locks`: satu koneksi memegang kunci, satu menunggu, dan hanya pemegangnya yang mengirim transaksi. Bila pemegangnya mati, yang menunggu langsung melanjutkan |
| 2026-12-23 | **D-49.** `/v1/tokens/{address}/preflight` membaca dan mencocokkan riwayat token sendiri, karena explorer mainnet menolak server (403) dan RPC publik tidak menyimpan state lama. Explorer hanya dipakai untuk nama pemegang, dan untuk riwayat yang terlalu panjang. `contractsAmong` memberi tahu dari mana daftar kontrak itu berasal |
| 2026-12-23 | **D-50.** Menggantikan bagian penyimpanan di D-39 dan D-45, dan berbeda dari `06` §4.7: tiap token punya satu jumlah saldo dan transfer sesudahnya, bukan dua checkpoint. Transfer disimpan paling sedikit 31 hari, sama dengan `START_RANGE` di factory, karena distributor boleh mulai sejauh itu ke belakang. Yang lebih tua diringkas. Batas per token adalah kelipatan `MAX_EPOCH_TRANSFERS`, dan semua token berbagi 3 juta baris (transfer ditambah akun) |
| 2026-12-23 | **D-51.** Berbeda dari `04` §2 dan `02` §7: bila transfer dalam periode yang sudah lewat tidak muat dalam satu ledger, epoch mencakup periode terbanyak J dari K yang muat dan membayar `min(tersedia, batas) × J/K`, paling sedikit pool minimum. Epoch berikutnya mencakup sisanya. Attester menghitung sendiri bahwa satu periode lagi memang tidak muat (A5, A7, A8). Tanpa ini, 500.000 transfer murah (sekitar 0,05 ETH gas) menahan sebuah token untuk selamanya. Membayar penuh untuk J periode juga salah, karena pemegang periode sisanya kehilangan bagiannya |
| 2026-12-23 | **D-52.** `CAPACITY_EXCEEDED` tetap ada bila satu periode saja sudah terlalu besar. Batasnya sekarang variabel `MAX_EPOCH_TRANSFERS` (500.000) dan `MAX_EPOCH_RECIPIENTS` (100.000), supaya operator bisa menaikkannya tanpa rilis baru. Nilainya tidak boleh diturunkan lagi, karena ledger lama harus tetap bisa dihitung |
| 2026-12-23 | **D-53.** Policy `holders-twab` harus punya `minAmount` paling sedikit batas pool dibagi 2.000.000 (0,000001 ETH atau 0,0025 USDG). API menolak yang lebih kecil. Tanpa itu, mengirim beberapa koin ke 100.000 akun menghentikan pembayaran sebuah token. Dengan itu, akun sebanyak itu harus memegang paling sedikit 5% dari semua token |
| 2026-12-23 | **D-54.** Bila semua token bersama-sama terlalu besar, yang mengalah adalah token dengan baris terbanyak dibanding uang di distributornya. Memilih menurut ukuran saja bisa dimanipulasi dengan token palsu yang murah. Token yang dilepas (`over_capacity`) dicoba lagi setelah sehari |
| 2026-12-23 | **D-55.** Token yang hampir selesai dibaca selalu didahulukan, dan dari yang lain hanya dua per putaran yang mendapat giliran: yang uangnya terbanyak dan satu bergantian. Distributor yang bermasalah tidak menahan yang lain. Attester melanjutkan putaran di belakang distributor yang terakhir ia layani |
| 2026-12-23 | **D-56.** Attester boleh mulai membaca token dari blok transfer pertama yang ditemukan indexer (`chain_cursors.first_transfer`), karena lewat RPC-nya riwayat penuh butuh sekitar 5 jam. Bila blok itu salah, A10 menemukannya, dan pemeriksaan kedua membaca dari blok 0 tanpa bertanya kepada siapa pun. Riwayat hanya dibaca ulang bila A6 atau A10 gagal |
| 2026-12-23 | **D-57.** Alarm dikirim oleh service yang tetap hidup: `NO_VERDICT` (attester diam lebih dari 2 jam atau setengah `staleAfter`) dan `INDEXER_LAG` oleh publisher. Tambahan dari `14` §1: `TASK_FAILING`, `LOW_SPACE`, `FEE_TOO_HIGH`, `LAUNCH_STOPPED`, `NO_VERDICT` |
| 2026-12-23 | **D-58.** Kode sumber kontrak baru dikirim ke Sourcify bila explorer menolak atau belum menampilkannya setelah dua percobaan. Blockscout mengambil hasilnya dari sana |
| 2026-12-23 | **D-59.** Perintah `ops release-hold <distributor>` membuat periode yang tertahan dihitung lagi setelah penyebabnya ditemukan. Epoch yang dibatalkan penerbit hanya bisa dilepas penerbit dengan tanda tangannya |
| 2026-12-23 | **D-60.** Tambahan dari `07` dan `11` §7: server situs web mengirim `SITE_SERVER_KEY` di header `X-Azara-Site` dan mendapat 3.000 `GET` per menit. Tanpa itu, semua pengunjung berbagi batas 120 per menit, karena halaman dirender di server Vercel yang hanya punya beberapa alamat |
| 2026-12-23 | **D-61.** Payout dan ledger dari epoch yang dibatalkan dihapus begitu periodenya punya epoch baru, kecuali yang ditolak attester, yang dibutuhkan untuk memeriksa sebabnya. Tanpa itu, satu penerbit bisa memenuhi disk dengan membatalkan dan meminta lagi terus-menerus. Epoch-nya sendiri tetap tercatat |
| 2026-12-23 | **D-62.** Dana yang tiba sebelum kontraknya dibuat ikut dibayarkan, tetapi tidak masuk riwayat dana, untuk semua aset. ETH tidak meninggalkan event di alamat tanpa kontrak, dan membaca token dengan aturan lain membuat hasil baca ulang berbeda dari hasil semula |
| 2026-12-23 | **D-63.** Tambahan API dari `07`: filter `owner=` di daftar distributor untuk halaman Manage (juga menampilkan yang tidak ada di direktori), field `contractsAmong` pada pemeriksaan token (`active-accounts` bila explorer menolak dan hanya kontrak yang aktif 24 jam terakhir yang diketahui), dan 429 untuk pemeriksaan token keempat sekaligus dari satu alamat. Tanda tangan diperiksa dengan `recoverAddress` dan ERC-1271, bukan `verifyTypedData`, supaya gangguan RPC tidak terbaca sebagai tanda tangan salah. Batas waktunya dibandingkan dengan jam server, bukan waktu blok |
| 2026-12-23 | **D-64.** Berbeda dari `11` §5 dan `09` §3: saat situs production tertutup, `/.well-known/*` menjawab 404 dan bukan dialihkan, karena programlah yang memintanya. Angka tabular hanya dipakai di hitung mundur, karena di huruf ini titik dan komanya melebar. WalletConnect tidak dipasang, wallet ditemukan lewat EIP-6963. Halaman dirender per permintaan karena skripnya memakai nonce, dan yang di-cache adalah jawaban API |
