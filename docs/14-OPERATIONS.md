# 14 · Operasi

## 1. Alarm

Dikirim ke `ALERT_WEBHOOK_URL` bila ada, dan selalu ke log tingkat `error` serta tabel `heartbeats`.

| Alarm | Tingkat | Pemicu |
|---|---|---|
| `ATTESTER_REJECTED` | Kritis | Attester membatalkan epoch |
| `UNEXPECTED_PROPOSAL` | Kritis | `EpochProposed` tanpa catatan di outbox publisher |
| `UNEXPECTED_ATTESTATION` | Kritis | `EpochAttested` tanpa catatan di outbox attester |
| `DRIFT` | Kritis | Database berbeda dari kontrak |
| `RECOMPUTE_MISMATCH` | Kritis | `recompute-audit` gagal |
| `EPOCH_HELD` | Tinggi | Job berstatus `held` selain `CANCELLED_BY_ISSUER` |
| `LOW_GAS` | Tinggi | Saldo operator < kebutuhan 7 hari |
| `INDEXER_LAG` | Tinggi | > 5 menit |
| `ENGINE_HASH` | Kritis | SHA-256 biner tidak cocok saat mulai |
| `BACKUP_FAILED` | Sedang | Backup harian gagal |

## 2. Penanganan insiden

**Usulan atau persetujuan yang tidak dikenal (kemungkinan kunci bocor)**
1. Kunci yang masih aman segera `cancel` semua epoch `Proposed` dan `Review` yang tidak dikenal. Service melakukan ini otomatis untuk `UNEXPECTED_*`.
2. Hentikan service yang kuncinya dicurigai.
3. Pindahkan sisa ETH operator ke Treasury.
4. Buat kunci baru, deploy factory baru, tandai operator lama pensiun, tampilkan ajakan mengganti operator di setiap distributor terkait.
5. Tulis laporan kejadian di `reports/incidents/`.

**Attester menolak**
1. Bandingkan alasan A2–A10 di `attester.reviews`.
2. Jalankan kedua mesin atas ledger yang sama di `ops`.
3. Bila mesin berbeda hasil: hentikan publisher untuk **semua** distributor, karena satu di antaranya salah. Temukan ledger terkecil yang menimbulkan perbedaan, tambahkan ke vektor, perbaiki, uji ulang, lanjutkan.
4. Bila masukan berbeda: periksa RPC dan kursor, bangun ulang transfer token itu.

**Epoch terlambat**
Periksa berurutan: blok aman, kemajuan indexer, saldo gas, job tertahan, RPC.

**Distributor kehabisan waktu klaim**
Tidak ada tindakan. `close` otomatis dan sisanya ikut epoch berikutnya. Jangan mencoba membayar di luar kontrak.

**Azara berhenti beroperasi**
1. Umumkan minimal 60 hari sebelumnya.
2. Terbitkan arsip semua ledger dan CLI di GitHub Release.
3. Panduan *Claim without this website* dan *Schedule new operators* tetap daring selama mungkin.

## 3. Rutin

| Kapan | Apa |
|---|---|
| Mingguan | Lihat epoch tertahan, saldo gas, tren biaya |
| Bulanan | Uji pemulihan backup di `staging`, perbarui dependensi yang punya celah |
| Tiap rilis mesin | Semua uji kesamaan, perbarui `ENGINE_SHA256`, catat verdict |

## 4. Mengisi gas

`gas-watch` membagikan gas dari Treasury secara otomatis. Bila Treasury sendiri kurang, alarm `LOW_GAS` menyebut alamat dan jumlah yang perlu dikirim.

## 5. Bila autopilot berhenti

Keadaan `needs_agent` selalu aman: tidak ada transaksi baru yang dikirim. Pemilik membuka folder proyek dengan agent dan mengirim: **"Read PROGRESS.md and fix the launch."** Agent membaca `/v1/launch` dan log `ops`, memperbaiki penyebabnya, membuktikannya di `rehearsal`, membuat tag baru, lalu menyetel ulang langkah yang gagal. Bila yang berubah adalah kontrak, S3, S9, S10, dan S11 diulang, dan Treasury baru dibuat bila nonce 0 sudah terpakai.
