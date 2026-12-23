# 14 · Operasi

## 1. Alarm

Dikirim ke `ALERT_WEBHOOK_URL` bila ada, dan selalu ke log tingkat `error` serta tabel `heartbeats`, yang menyimpan 20 alarm terakhir setiap service, juga setelah service itu mulai ulang. Webhook yang menolak dicoba lagi empat kali selama sekitar 13 menit, lalu setiap jam sampai alarmnya diterima atau 20 alarm yang lebih baru menggantikannya. Alarm yang terlambat menyebut kapan ia muncul. Service yang mulai ulang tidak mengirim ulang alarm lamanya, tetapi memberi alarm baru bila masalahnya masih ada. Alarm yang sama tentang hal yang sama baru dikirim lagi setelah enam jam, juga bila jumlah atau alasan di teksnya berubah. Alarm dari perintah `ops` yang dijalankan dengan tangan hanya masuk log.

| Alarm | Tingkat | Pemicu |
|---|---|---|
| `ATTESTER_REJECTED` | Kritis | Attester membatalkan epoch. Bila hanya A8 yang gagal (ada dana baru), satu alarm per distributor tiap enam jam |
| `UNEXPECTED_PROPOSAL` | Kritis | `EpochProposed` dengan kunci publisher tanpa catatan di outbox, yang ledger, root, total, atau jumlah penerimanya tidak bisa dihitung ulang |
| `UNEXPECTED_ATTESTATION` | Kritis | Epoch yang disetujui dengan kunci attester tanpa catatan di `attester.reviews`, dan tidak lolos pemeriksaan atau tidak sempat diperiksa sebelum klaim dibuka |
| `UNEXPECTED_CANCELLATION` | Kritis | Dalam sehari terakhir, epoch sebuah distributor dibatalkan dengan kunci publisher atau attester tanpa catatan di outbox atau `attester.reviews`. Satu alarm per distributor dan kunci tiap enam jam |
| `DRIFT` | Kritis | Database berbeda dari kontrak |
| `RECOMPUTE_MISMATCH` | Kritis | `recompute-audit` gagal, atau ledger sebuah epoch hilang dan tidak bisa dihitung lagi |
| `EPOCH_HELD` | Tinggi | Job berstatus `held` selain `CANCELLED_BY_ISSUER`, epoch yang gagal dihitung 8 kali berturut-turut (sekitar satu jam), usulan yang gagal 8 kali berturut-turut (sekitar 35 menit), atau tidak ada yang mencapai pembayaran minimum walau pool sudah sebesar batas per epoch, bila distributornya berisi paling sedikit seperseribu batas per epoch |
| `NO_VERDICT` | Tinggi | Attester belum menjawab usulan setelah 2 jam atau setengah `staleAfter` |
| `LOW_GAS` | Tinggi | Saldo operator < kebutuhan 7 hari dan Treasury tidak bisa mengisinya |
| `LOW_SPACE` | Tinggi | Database memakai lebih dari 70% `DATABASE_MAX_GB`. Di atas itu, epoch yang besar dibanding pembayarannya menunggu, dan di atas 97% semua epoch (`16` D-72) |
| `FEE_TOO_HIGH` | Tinggi | Biaya satu transaksi publisher atau attester di atas `MAX_TX_FEE_WEI`, jadi belum dikirim. Treasury menunggu 5 menit, lalu langkahnya gagal |
| `INDEXER_LAG` | Tinggi | > 5 menit di belakang chain, atau event sebuah distributor maupun transfer sebuah token tidak bisa dibaca selama 5 menit |
| `TASK_FAILING` | Tinggi | Satu tugas di dalam service gagal terus selama 5 menit (di autopilot 15 atau 30 menit, dihitung dari kegagalan pertama), `drift-check` atau `recompute-audit` terputus dua kali berturut-turut, transaksi tanpa receipt selama beberapa menit, mesin kedua tidak bisa dimuat selama 5 menit, attester tidak bisa membaca transfer sebuah token selama 5 menit, atau `api`, `indexer`, `publisher`, maupun `attester` diam selama 15 menit |
| `LAUNCH_STOPPED` | Tinggi | Autopilot berhenti dan butuh perhatian |
| `ENGINE_HASH` | Kritis | Saat `attester` mulai, SHA-256 mesin kedua yang diunduh bukan yang dikunci, atau mesin itu salah menjawab vektor uji. Attester lalu tidak menyetujui apa pun. Salinan di image yang tidak cocok diganti unduhan tanpa alarm |
| `BACKUP_FAILED` | Sedang | Backup harian gagal |

## 2. Penanganan insiden

**Setiap insiden yang memengaruhi dana**
Dalam 1 jam setelah dikonfirmasi: `ops notice <teks>`. Teks biasa berbahasa Inggris, paling banyak 600 karakter: apa yang terjadi, siapa yang terdampak, apa yang harus dilakukan. Dalam beberapa detik ia tampil di atas setiap halaman web. Setelah selesai: `ops notice --clear`.

**Usulan, persetujuan, atau pembatalan yang tidak dikenal (kemungkinan kunci bocor)**

`UNEXPECTED_PROPOSAL` berarti kunci publisher, `UNEXPECTED_ATTESTATION` berarti kunci attester, dan `UNEXPECTED_CANCELLATION` menyebut kunci yang dipakai.

1. Kunci yang masih aman segera `cancel` semua epoch `Proposed` dan `Review` yang tidak dikenal. Service melakukan ini otomatis untuk usulan dan persetujuan. Pembatalan tidak memindahkan dana, hanya menunda pembayaran, dan publisher mengusulkan lagi dengan jeda yang tumbuh.
2. Hentikan service yang kuncinya dicurigai, hanya selama kunci yang lain aman. **Bila keduanya bocor, biarkan keduanya menyala:** pencuri bisa mengusulkan dan menyetujui sendiri, dan pembatalan dari kedua service itulah yang masih menahannya. Minta semua issuer lewat `ops notice` untuk membatalkan epoch yang tidak mereka kenal di halaman Manage dan menjadwalkan operator lain. Ganti dompetnya baru saat factory baru siap (langkah 4), karena service dengan kunci baru tidak bisa membatalkan apa pun di distributor lama.
3. Biarkan sisa ETH di dompet operator itu. Isinya paling banyak gas untuk 30 hari, service menolak mengirimnya, dan memindahkannya dengan tangan berarti membuka kunci di komputer lain.
4. Buat dompet baru dengan `create-wallets.mjs --rotate`, lalu deploy factory baru (`11` §8). Operator lama lalu tercatat pensiun, dan setiap distributor yang masih menyebutnya menampilkan ajakan mengganti operator dengan tautan ke halaman Manage.
5. Tulis laporan kejadian di `reports/incidents/`.

**Attester menolak**
1. Bandingkan alasan A2–A10 di `attester.reviews`.
2. `ops compare-engines <distributor> <epoch>` menjalankan kedua mesin atas ledger epoch itu, dan membandingkan hasilnya dengan kontrak.
3. Bila mesin berbeda hasil: hentikan publisher untuk **semua** distributor, karena satu di antaranya salah. Temukan ledger terkecil yang menimbulkan perbedaan, tambahkan ke vektor, perbaiki, uji ulang, lanjutkan.
4. Bila masukan berbeda: periksa RPC dan kursor. Attester dan publisher sudah membaca ulang transfer token itu sekali.
5. Setelah penyebabnya hilang: `ops release-hold <distributor>`. Publisher lalu menghitung periode itu lagi.

**Epoch tertahan karena kapasitas**
Satu periode berisi lebih banyak transfer atau penerima daripada batasnya. Naikkan `MAX_EPOCH_TRANSFERS` atau `MAX_EPOCH_RECIPIENTS` di `api`, `indexer`, `publisher`, **dan** `attester`, lalu `ops release-hold <distributor>`. Jangan pernah menurunkannya lagi. Periksa dulu memori service dan ruang database.

**Database hampir penuh**
Perbesar volume (atau pindah paket Railway), lalu naikkan `DATABASE_MAX_GB` di `publisher`.

**Epoch terlambat**
Periksa berurutan: blok aman, kemajuan indexer, saldo gas, job tertahan, RPC. Token baru di mainnet dibaca attester selama beberapa jam, dan epoch pertamanya menunggu sampai selesai.

**Distributor kehabisan waktu klaim**
Tidak ada tindakan. `close` otomatis dan sisanya ikut epoch berikutnya. Jangan mencoba membayar di luar kontrak.

**Azara berhenti beroperasi**
1. Umumkan minimal 60 hari sebelumnya.
2. Terbitkan arsip semua ledger dan CLI di GitHub Release. Belum ada perintah yang mengumpulkannya. Daftarnya ada di `/v1/distributors` dan `/v1/distributors/{address}/epochs`, dan setiap ledger di `/v1/ledgers/{dataHash}`.
3. Panduan *Claim without this website* dan bagian *New operators* di *Roles and limits* tetap daring selama mungkin.

## 3. Rutin

| Kapan | Apa |
|---|---|
| Mingguan | Lihat epoch tertahan, saldo gas, tren biaya |
| Bulanan | Uji pemulihan backup di `staging`, perbarui dependensi yang punya celah |
| Tiap rilis mesin | Semua uji kesamaan, perbarui hash di `engine/release.json` dan verdict di `engine/verdict.json` |

## 4. Mengisi gas

`gas-watch` membagikan gas dari Treasury secara otomatis. Bila Treasury sendiri kurang, alarm `LOW_GAS` menyebut alamat dan jumlah yang perlu dikirim. Saat factory diganti, Treasury baru belum boleh mengirim apa pun sebelum kontraknya ada. Bila operator kekurangan gas di masa itu, alarm yang sama menyebut alamat operator, dan gasnya dikirim langsung ke sana.

## 5. Bila autopilot berhenti

Keadaan `needs_agent` selalu aman: tidak ada transaksi baru yang dikirim. Pemilik membuka folder proyek dengan agent dan mengirim: **"Read PROGRESS.md and fix the launch."** Agent membaca `/v1/launch` dan log `ops`, memperbaiki penyebabnya, membuktikannya di `rehearsal`, membuat tag baru, lalu menyetel ulang langkah yang gagal. Bila yang berubah adalah kontrak, S3, S9, S10, dan S11 diulang, dan Treasury baru dibuat bila nonce 0 sudah terpakai (`create-wallets.mjs --rotate-treasury`, `10` §5).
