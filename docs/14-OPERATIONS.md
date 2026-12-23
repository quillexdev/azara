# 14 · Operasi

## 1. Alarm

Dikirim ke `ALERT_WEBHOOK_URL` bila ada, dan selalu ke log tingkat `error` serta tabel `heartbeats`, yang menyimpan 20 alarm terakhir setiap service, juga setelah service itu mulai ulang. Webhook yang menolak dicoba lagi empat kali selama sekitar 13 menit, lalu setiap jam sampai alarmnya diterima atau 20 alarm yang lebih baru menggantikannya. Alarm yang terlambat menyebut kapan ia muncul. Service yang mulai ulang tidak mengirim ulang alarm lamanya, tetapi memberi alarm baru bila masalahnya masih ada. Alarm yang sama tentang hal yang sama baru dikirim lagi setelah enam jam, juga bila jumlah atau alasan di teksnya berubah. Alarm dari perintah `ops` yang dijalankan dengan tangan hanya masuk log.

| Alarm | Tingkat | Pemicu |
|---|---|---|
| `ATTESTER_REJECTED` | Kritis | Attester membatalkan epoch. Bila hanya A8 yang gagal (ada dana baru), satu alarm per distributor tiap enam jam |
| `UNEXPECTED_PROPOSAL` | Kritis | `EpochProposed` dengan kunci publisher tanpa catatan di outbox, yang ledger, root, total, atau jumlah penerimanya tidak bisa dihitung ulang |
| `UNEXPECTED_ATTESTATION` | Kritis | Epoch yang disetujui dengan kunci attester, atau mungkin oleh attester sebelumnya (§2), tanpa catatan persetujuan di `attester.reviews`, dan tidak lolos pemeriksaan atau tidak sempat diperiksa sebelum klaim dibuka. Bila klaimnya sudah dibuka, teksnya berakhir dengan `and people can claim from it`, dan alarm itu datang walau epoch yang sama sudah dilaporkan |
| `UNEXPECTED_CANCELLATION` | Kritis | Dalam sehari terakhir, epoch sebuah distributor dibatalkan dengan kunci publisher atau attester tanpa catatan di outbox atau `attester.reviews`. Satu alarm per distributor dan kunci tiap enam jam. Sampai sehari setelah `restore`, ia juga bisa menyebut pembatalan Azara sendiri yang belum ada di cadangan itu |
| `DRIFT` | Kritis | Database berbeda dari kontrak |
| `RECOMPUTE_MISMATCH` | Kritis | `recompute-audit` gagal, atau ledger sebuah epoch hilang dan tidak bisa dihitung lagi |
| `EPOCH_HELD` | Tinggi | Job berstatus `held` selain `CANCELLED_BY_ISSUER`, epoch yang 8 kali berturut-turut gagal dihitung atau diusulkan (sekitar 35 menit sampai satu jam, dan teksnya menyebut alasan terakhir), atau pool sudah sebesar batas per epoch tetapi tidak ada yang bisa dibayar, karena tidak ada yang mencapai pembayaran minimum atau hanya akun yang dikecualikan yang memegang tokennya. Semuanya hanya bila distributornya berisi paling sedikit seperseribu batas per epoch |
| `NO_VERDICT` | Tinggi | Attester milik Azara, juga yang dari factory lama, belum menjawab usulan setelah 2 jam atau setengah `staleAfter`, bila dana di distributor dan di usulan itu bersama-sama paling sedikit seperseribu batas per epoch. Attester pilihan issuer sendiri tidak memberi alarm |
| `LOW_GAS` | Tinggi | Saldo operator < kebutuhan 7 hari dan Treasury tidak mengisinya: isinya kurang, operator itu sudah mendapat gas untuk 30 hari dalam seminggu, kontrak barunya belum ada, atau satu langkah peluncuran butuh perhatian |
| `LOW_SPACE` | Tinggi | Database memakai lebih dari 70% `DATABASE_MAX_GB`. Di atas itu, epoch yang besar dibanding pembayarannya menunggu, dan di atas 97% semua epoch (`16` D-72) |
| `FEE_TOO_HIGH` | Tinggi | Biaya satu transaksi publisher atau attester di atas `MAX_TX_FEE_WEI`, jadi belum dikirim. Treasury menunggu 5 menit, lalu langkahnya gagal |
| `INDEXER_LAG` | Tinggi | > 5 menit di belakang chain, atau event sebuah distributor maupun transfer sebuah token tidak bisa dibaca selama 5 menit |
| `TASK_FAILING` | Tinggi | Satu tugas di dalam service gagal terus selama 5 menit (di autopilot 15 atau 30 menit, dihitung dari kegagalan pertama), `drift-check` atau `recompute-audit` terputus dua kali berturut-turut, transaksi tanpa receipt selama beberapa menit, mesin kedua tidak bisa dimuat selama 5 menit, attester tidak bisa membaca transfer sebuah token selama 5 menit, publisher tidak bisa mengosongkan splitter selama 5 menit, atau `api`, `indexer`, `publisher`, maupun `attester` diam selama 15 menit |
| `LAUNCH_STOPPED` | Tinggi | Autopilot berhenti dan butuh perhatian |
| `ENGINE_HASH` | Kritis | Saat `attester` mulai, SHA-256 mesin kedua yang diunduh bukan yang dikunci, atau mesin itu salah menjawab vektor uji. Attester lalu tidak menyetujui apa pun. Salinan di image yang tidak cocok diganti unduhan tanpa alarm |
| `BACKUP_FAILED` | Sedang | Backup harian gagal |

## 2. Penanganan insiden

**Menjalankan perintah `ops`**
Selalu di samping autopilot, di container yang sama:

```
railway ssh --service ops --environment <lingkungan> -- node /repo/services/ops/src/main.ts <perintah>
```

`OPS_COMMAND` tetap `autopilot`. Mengubahnya menghentikan peluncuran, pengisian gas, dan pengawasan service. Hanya `restore` yang dijalankan lewat variabel itu. Perintah yang berhasil ditutup baris `finished` yang memuat `"passed":true`.

**Setiap insiden yang memengaruhi dana**
Dalam 1 jam setelah dikonfirmasi: `notice "<teks>"`. Teks biasa berbahasa Inggris, paling banyak 600 karakter dan tanpa `"`, `$`, atau backtick: apa yang terjadi, siapa yang terdampak, apa yang harus dilakukan. Dalam beberapa detik ia tampil di atas setiap halaman yang dibuka, dan paling lambat semenit kemudian di halaman yang sudah terbuka. Selama API mati, halaman yang baru dibuka tidak menampilkannya. Setelah selesai: `notice --clear`.

**Usulan, persetujuan, atau pembatalan yang tidak dikenal (kemungkinan kunci bocor)**

`UNEXPECTED_PROPOSAL` berarti kunci publisher, `UNEXPECTED_ATTESTATION` berarti kunci attester, dan `UNEXPECTED_CANCELLATION` menyebut kunci yang dipakai. Bila `UNEXPECTED_ATTESTATION` berbunyi `by another attester or with our key`, operator distributor itu berganti setelah epochnya disetujui, dan attester tidak punya catatan siapa operator sebelumnya. Lihat dulu di explorer siapa attester distributor itu saat `attest` dikirim: bila alamat lain, tidak ada kunci yang bocor.

1. Kunci yang masih aman segera `cancel` semua epoch `Proposed` dan `Review` yang tidak dikenal. Service melakukan ini otomatis untuk usulan dan persetujuan. Bila pembatalan sebuah persetujuan gagal, attester mencobanya lagi di setiap putaran sampai berhasil atau klaim dibuka. Pembatalan tidak memindahkan dana, hanya menunda pembayaran, dan publisher mengusulkan lagi dengan jeda yang tumbuh.
2. Hentikan service yang kuncinya dicurigai, hanya selama kunci yang lain aman. **Bila keduanya bocor, biarkan keduanya menyala dengan kunci lamanya:** pencuri bisa mengusulkan dan menyetujui sendiri, dan pembatalan dari kedua service itulah yang masih menahannya. Service dengan kunci baru tidak bisa membatalkan apa pun di distributor lama.
3. Biarkan sisa ETH di dompet operator itu. Service menolak mengirimnya, dan memindahkannya dengan tangan berarti membuka kunci di komputer lain. Pencuri mendapat paling banyak gas untuk 30 hari, karena Treasury tidak mengirim lebih dari itu dalam seminggu (`10` §6). Bila dompetnya terus dikosongkan, `LOW_GAS` memberi tahu. Service yang harus tetap membatalkan lalu butuh ETH sedikit demi sedikit, langsung dari Anda. Setiap kiriman bisa ikut dicuri, jadi cukup untuk beberapa transaksi saja.
4. Buat dompet baru dengan `create-wallets.mjs --environment <lingkungan> --rotate`. Service yang berjalan tetap memakai kunci lama sampai deploy berikutnya. `--rotate-treasury` tidak cukup, karena ia mempertahankan kedua operator.
5. Beri tahu semua issuer dengan `notice`: batalkan epoch yang tidak dikenal di halaman Manage, dan jadwalkan operator baru di sana. Sebut kedua alamat baru yang dicetak langkah 4. Jeda 7 hari berjalan sejak issuer menjadwalkannya, jadi setiap hari yang dihemat berarti. Halaman distributor belum mengajak mereka sebelum factory baru ada.
6. Siapkan factory baru menurut "The contracts change" di `services/ops/README.md`, tetapi deploy `publisher` dan `attester` paling akhir: sesudah gerbang lulus dan Treasury baru terisi, dan bila bisa sesudah jeda para issuer lewat. Bila M3 sudah berhenti karena keduanya masih memakai kunci lama, jalankan `retry-step M3` setelah itu. Begitu factory baru ada, operator lama tercatat pensiun, dan setiap distributor yang masih menyebutnya menampilkan ajakan mengganti operator dengan tautan ke halaman Manage.
7. Tulis laporan kejadian di `reports/incidents/`.

**Attester menolak**
1. Bandingkan alasan A2–A10 di `attester.reviews`.
2. `compare-engines <distributor> <epoch>` menjalankan kedua mesin atas ledger epoch itu, dan membandingkan hasilnya dengan kontrak.
3. Bila mesin berbeda hasil: hentikan publisher untuk **semua** distributor, karena satu di antaranya salah. Temukan ledger terkecil yang menimbulkan perbedaan, tambahkan ke vektor, perbaiki, uji ulang, lanjutkan.
4. Bila masukan berbeda: periksa RPC dan kursor. Attester dan publisher sudah membaca ulang transfer token itu sekali.
5. Setelah penyebabnya hilang: `release-hold <distributor>`. Publisher lalu menghitung periode itu lagi.

**Epoch tertahan karena kapasitas**
Satu periode berisi lebih banyak transfer atau penerima daripada batasnya. Naikkan `MAX_EPOCH_TRANSFERS` atau `MAX_EPOCH_RECIPIENTS` di `api`, `indexer`, `publisher`, **dan** `attester`, lalu `release-hold <distributor>`. Jangan pernah menurunkannya lagi. Periksa dulu memori service dan ruang database.

**Database hampir penuh**
Perbesar volume (atau pindah paket Railway), lalu naikkan `DATABASE_MAX_GB` di `publisher`.

**Epoch terlambat**
Periksa berurutan: blok aman, kemajuan indexer, saldo gas, job tertahan, RPC. Token baru di mainnet dibaca attester selama beberapa jam, dan epoch pertamanya menunggu sampai selesai.

**Distributor kehabisan waktu klaim**
Tidak ada tindakan. `close` otomatis dan sisanya ikut epoch berikutnya. Jangan mencoba membayar di luar kontrak.

**Azara berhenti beroperasi**
1. Umumkan minimal 60 hari sebelumnya.
2. Terbitkan arsip semua ledger dan CLI di GitHub Release. Belum ada perintah yang mengumpulkannya. Ambil semuanya dari tabel `ledgers`, atau cari distributornya lewat event `DistributorCreated` dari setiap factory, epoch-nya di `/v1/distributors/{address}/epochs`, dan ledgernya di `/v1/ledgers/{dataHash}`. Jangan memakai daftar `/v1/distributors`: distributor yang disembunyikan tidak ada di sana, padahal penerimanya juga butuh ledger untuk mengklaim.
3. Panduan *Claim without this website* dan bagian *New operators* di *Roles and limits* tetap daring selama mungkin.

## 3. Rutin

| Kapan | Apa |
|---|---|
| Mingguan | Lihat epoch tertahan, saldo gas, tren biaya |
| Bulanan | Uji pemulihan backup di `staging`, perbarui dependensi yang punya celah |
| Tiap rilis mesin | Semua uji kesamaan, perbarui hash di `engine/release.json` dan verdict di `engine/verdict.json` |

## 4. Mengisi gas

`gas-watch` membagikan gas dari Treasury secara otomatis. Bila ia tidak bisa, alarm `LOW_GAS` menyebut sebabnya:

| Sebab | Yang dilakukan |
|---|---|
| Isi Treasury kurang | Kirim jumlah yang disebut ke alamat Treasury |
| Operator itu sudah mendapat gas untuk 30 hari dalam seminggu, dan hampir habis lagi | Cari dulu ke mana ETH-nya pergi. Bukan ke transaksi Azara berarti kuncinya dicuri (§2). Bila semuanya wajar, misalnya karena harga gas naik berkali lipat, kirim ETH langsung ke operator itu |
| Factory diganti, dan kontrak barunya belum ada | Treasury baru belum boleh mengirim apa pun. Kirim ETH langsung ke alamat operator yang disebut |
| Satu langkah peluncuran butuh perhatian | Selesaikan langkah itu (§5) |

## 5. Bila autopilot berhenti

Keadaan `needs_agent` selalu aman: tidak ada transaksi baru yang dikirim. Pemilik membuka folder proyek dengan agent dan mengirim: **"Read PROGRESS.md and fix the launch."** Agent membaca `/v1/launch` dan log `ops`, memperbaiki penyebabnya, membuktikannya di `rehearsal`, lalu membuat tag baru dan mendeploynya. Versi baru memulai langkah yang gagal dengan sendirinya. `retry-step` hanya untuk penyebab di luar kode, saat versinya tetap sama. Bila yang berubah adalah kontrak, S3, S9, S10, dan S11 diulang, dan Treasury baru dibuat bila nonce 0 sudah terpakai (`create-wallets.mjs --rotate-treasury`, `10` §5).
