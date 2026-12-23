# 01 · Produk

## 1. Masalah

Banyak proyek menjanjikan bagi hasil ke komunitasnya. Penerima biasanya tidak bisa menjawab tiga pertanyaan:

1. Berapa uang yang sebenarnya masuk?
2. Bagaimana jatah saya dihitung?
3. Apakah proyek bisa mengubah atau mengambil dananya diam-diam?

Alat distribusi sudah ada di chain ini, misalnya Merkl. Azara tidak bersaing pada jumlah fitur insentif. Azara fokus pada satu hal: **pembagian berkala yang bisa dihitung ulang dari data mentah, dengan dua pihak mesin yang harus sepakat sebelum uang bisa keluar.**

## 2. Pengguna

| Peran | Siapa | Tujuan |
|---|---|---|
| **Issuer** | Proyek, kreator token, DAO, tim | Membagikan pendapatan tanpa membangun sistem sendiri, dan bisa menunjukkan buktinya |
| **Recipient** | Pemegang token atau anggota daftar tetap | Tahu jatahnya, lalu mengklaim dengan mudah |
| **Verifier** | Siapa saja: calon pembeli, analis, media | Memeriksa apakah pembagian benar, tanpa akun dan tanpa dompet |

## 3. Istilah (dipakai konsisten di UI)

| UI (Inggris) | Arti |
|---|---|
| **Distributor** | Kontrak yang memegang dana satu proyek dan membayar klaim |
| **Epoch** | Satu putaran pembagian untuk satu rentang waktu |
| **Policy** | Aturan tetap: siapa menerima, cara menghitung, seberapa sering |
| **Pool** | Dana yang dibagikan dalam satu epoch |
| **Ledger** | Berkas berisi semua masukan perhitungan satu epoch |
| **Root** | Sidik jari daftar pembayaran yang disimpan di chain |
| **Review period** | Masa sebelum klaim dibuka, saat epoch masih bisa dibatalkan |
| **Splitter** | Kontrak opsional yang otomatis mengirim persentase tetap ke distributor |
| **Publisher / Attester** | Dua kunci service yang harus sepakat |

Jangan memakai kata "dividend", "yield", "APY", "investment", atau "profit share" di UI. Pakai "payout", "revenue", "distribution".

## 4. Fitur v1

### F1 · Create a distributor
Wizard untuk membuat distributor dengan satu transaksi. Pilihan:
- **Aset payout:** ETH, WETH, atau USDG.
- **Penerima:** *Token holders* (bobot = saldo rata-rata waktu) atau *Fixed list* (daftar alamat dan bagian, maksimal 500).
- **Jadwal:** harian, mingguan, atau tiap 30 hari.
- **Pengecualian:** pool, burn, treasury, kontrak lain. Wizard menyarankan alamat kontrak yang terdeteksi sebagai pemegang besar, issuer yang memutuskan.
- **Ambang:** pool minimum per epoch dan payout minimum per alamat.
- **Masa tinjau dan jendela klaim.**
- **Splitter** opsional.

### F2 · Fund
Alamat distributor bisa menerima dana langsung seperti dompet biasa. Tidak perlu fungsi deposit. Cocok sebagai penerima fee.

### F3 · Automatic epochs
Backend menghitung, mengusulkan, memeriksa, lalu menyetujui epoch tanpa campur tangan issuer.

### F4 · Claim
- Lihat semua payout di semua distributor untuk satu alamat, dengan atau tanpa menghubungkan dompet.
- **Claim all** dalam satu transaksi.
- Dompet kontrak bisa mengklaim ke alamat lain (`claimTo`).
- Siapa pun boleh membayar gas untuk orang lain. Dana selalu ke pemilik jatah.

### F5 · Public page
Halaman untuk setiap distributor: dana masuk, sudah dibagikan, sudah diklaim, jadwal berikutnya, policy, riwayat epoch, perubahan yang dijadwalkan, dan siapa memegang kuasa apa.

### F6 · Verify in the browser
Tombol **Recompute** mengunduh ledger, mencocokkan hash dengan chain, menghitung ulang root di perangkat pengguna, lalu menampilkan hasilnya. Tidak ada kepercayaan ke server Azara untuk langkah ini.

### F7 · Fixed revenue share (Splitter)
Kontrak yang menerima pendapatan lalu mengirim persentase tetap ke distributor. Persentasenya tidak bisa diubah setelah dibuat, jadi janji "30% untuk holder" bisa dicek di chain.

### F8 · Manage
Issuer dapat: membatalkan epoch dalam masa tinjau, menjadwalkan perubahan policy atau peran (berlaku setelah jeda), memindahkan kepemilikan, dan mengedit profil publik.

### F9 · Developer access
API publik hanya-baca, berkas ledger, ABI, dan panduan menghitung ulang di baris perintah.

### F10 · Status
Halaman kondisi sistem dari pengukuran nyata: ketinggalan blok indexer, epoch terakhir, versi kedua mesin.

## 5. Yang tidak dibuat di v1

| Tidak dibuat | Alasan |
|---|---|
| Token Azara, poin, referral | Tidak dibutuhkan produk, menambah risiko hukum |
| Biaya protokol | Kontrak lebih sederhana dan mudah dijelaskan. Lihat keputusan D-07 |
| Launchpad, swap, bridge | Di luar fokus |
| Payout otomatis tanpa klaim | Biaya gas tanpa batas di sisi service |
| Token rebasing atau fee-on-transfer sebagai aset payout | Akuntansi cadangan tidak berlaku |
| Akun email dan kata sandi | Dompet sudah cukup |
| Integrasi khusus launchpad | Distributor adalah alamat biasa. Integrasi ditulis di UI hanya setelah dibuktikan di chain |

## 6. Alur utama

**Issuer:** Connect → pilih aset dan penerima → atur jadwal → cek estimasi → tinjau policy → tanda tangan → danai alamat → bagikan halaman publik.

**Recipient:** Buka `/claim` → tempel alamat atau connect → lihat jatah → *Claim all* → selesai.

**Verifier:** Buka halaman epoch → *Recompute* → lihat "Match" → unduh ledger bila ingin menghitung sendiri.

## 7. Ukuran keberhasilan

Dihitung dari data nyata. `/status` menampilkan dua yang pertama, dan perintah `status` dari `ops` yang terakhir. Kedua metrik klaim tidak diukur, karena itu butuh melacak pengunjung (`16` D-105):

| Metrik | Target 90 hari pertama |
|---|---|
| Epoch yang root-nya cocok saat dihitung ulang | 100% |
| Epoch dibuka tepat waktu (≤ 2 jam setelah masa tinjau seharusnya mulai) | ≥ 99% |
| Klaim yang berhasil di percobaan pertama | ≥ 98% |
| Waktu dari buka `/claim` sampai transaksi terkirim (median) | ≤ 45 detik |
| Distributor aktif dengan ≥ 2 epoch | 20 |

## 8. Catatan hukum untuk pemilik

Membagikan pendapatan kepada pemegang token dapat masuk aturan sekuritas di sejumlah negara. Spesifikasi ini bukan nasihat hukum. Issuer bertanggung jawab atas programnya, dan hal itu ditulis di Terms. Konsultasi dengan ahli hukum sebelum promosi luas sangat disarankan.
