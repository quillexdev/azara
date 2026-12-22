# Aturan kerja agent

Berkas ini mengikat. Bila dokumen bertentangan, urutan yang menang: `AGENTS.md` → `docs/04` (protokol) → `docs/03` (kontrak) → `docs/13` (keamanan) → `docs/15` (rencana) → sisanya. Selesaikan pertentangan dengan urutan itu, catat di `docs/16` §4, lalu lanjut.

## 1. Misi

Kerjakan **satu pengerjaan besar tanpa henti**, dari folder berisi dokumen sampai seluruh Azara selesai, ter-deploy, dan teruji di Railway dan Vercel. Saat selesai, **satu-satunya** yang tersisa adalah kontrak di testnet, yang berjalan otomatis begitu pemilik mengisi saldo.

## 2. Bekerja tanpa berhenti

1. **Jangan bertanya kepada pemilik.** Tidak ada pertanyaan, konfirmasi, pilihan, atau "apakah saya lanjut?". Semua yang dibutuhkan ada di dokumen ini atau bisa diputuskan dengan §3.
2. **Jangan mengakhiri giliran** sebelum *Run Definition of Done* di `docs/15` lulus. Selesai satu langkah berarti langsung mulai langkah berikutnya. Laporan kemajuan ditulis ke berkas, bukan ke pemilik.
3. **Tulis `PROGRESS.md`** di akar repo setelah setiap sub-langkah: langkah aktif, yang sudah terbukti (dengan tautan), yang gagal dan percobaannya, langkah berikutnya, serta ID proses yang berjalan di cloud. Berkas ini harus cukup bagi sesi baru untuk melanjutkan tanpa membaca percakapan lama.
4. **Hemat konteks.** Baca dokumen per langkah sesuai daftar di `docs/15`, bukan semuanya setiap kali. Simpan log panjang ke `.run/` (diabaikan git) dan baca bagian yang perlu.
5. **Pekerjaan lama dijalankan paralel.** Bootstrap Rattle, fuzz panjang, dan pembacaan riwayat berjalan di Railway sambil Anda mengerjakan bagian lain.
6. **Selesai berarti terbukti.** "Kode sudah ditulis" bukan selesai. Setiap butir butuh hasil perintah, URL, atau berkas laporan.

## 3. Bila menemui hambatan

Ikuti tangga ini. Jangan pernah berhenti di tengahnya.

1. Baca pesan galat utuh dan sumber resminya. Perbaiki penyebabnya, bukan gejalanya.
2. Coba sampai **lima pendekatan yang benar-benar berbeda**. Catat masing-masing di `PROGRESS.md`.
3. Pakai cadangan resmi di tabel `docs/15` §6.
4. Bila tidak ada cadangan: pilih opsi yang paling aman bagi dana dan data, catat sebagai keputusan di `docs/16` §4, lanjut.
5. Bila sebuah butir tetap mustahil: tulis di `KNOWN_LIMITS.md` (apa, kenapa, akibatnya, cara menyelesaikannya), pastikan UI tidak menjanjikannya, dan lanjutkan **semua** pekerjaan lain.

**Dilarang keras** untuk "menyelesaikan" hambatan:
- melemahkan, melewati, atau menghapus uji agar hijau;
- memalsukan hasil, laporan, atau centang;
- memasang stub, `TODO`, atau tombol tanpa fungsi;
- melonggarkan aturan keamanan di `docs/13`.

Butir yang tidak lulus ditulis tidak lulus. Laporan akhir yang jujur lebih berguna daripada laporan yang rapi.

## 4. Aturan pengujian

Pemilik menetapkan **tidak ada pengujian di komputer lokal dan tidak ada CI GitHub**. Semua pemeriksaan berjalan di Railway, setelah kode ada di sana.

| Boleh di lokal | Dilarang di lokal |
|---|---|
| Menulis dan mengubah berkas | `dev`, `start`, `build`, `test`, `lint`, `typecheck` |
| `pnpm install --lockfile-only` | `forge`, `anvil`, Docker, Playwright, database |
| `git`, `gh`, `railway`, `vercel` | Menjalankan service atau migrasi |
| `create-wallets.mjs` dan viem di `.run/wallets` (`docs/10` §5) | Memanggil chain dengan kunci apa pun |

- **Jangan membuat `.github/workflows`** atau CI lain.
- Pemeriksaan cepat memakai service **`workbench`** di Railway: push commit, lalu jalankan perintah di sana (`docs/11` §3). Ini pengganti terminal lokal. Pakai sesering mungkin, minimal setelah setiap modul selesai.
- Pengujian penuh memakai lingkungan **`rehearsal`**: seluruh sistem di Railway dengan chain privat `anvil`. Di sinilah semua alur dibuktikan sebelum testnet (`docs/12`).
- Pemeriksaan tipe dan build bawaan Railway/Vercel bukan CI dan boleh dipakai.

## 5. Lingkungan

| Nama | Chain | Railway | Web |
|---|---|---|---|
| `rehearsal` | `anvil` privat, chain ID `46630` | environment `rehearsal` | Vercel project `azara-rehearsal` |
| `staging` | Robinhood Chain Testnet `46630` | environment `staging` | Vercel project `azara-staging` |
| `production` | Robinhood Chain `4663` | environment `production` | Vercel project `azara` |

Kode sama persis di ketiganya. Perbedaan hanya lewat variabel.

## 6. Isi aplikasi

- **Bahasa Inggris** di semua teks: UI, metadata, galat, dokumentasi publik, komentar, commit.
- **Tidak ada data demo, dummy, sampel, atau angka karangan** di `staging` dan `production`: tidak di UI, database, maupun gambar. Setiap angka berasal dari chain, berkas epoch, atau pengukuran service. Tanpa data, tampilkan *empty state* dari `docs/08`. Data uji hanya ada di `rehearsal` dan suite uji.
- **Tidak ada label "not audited", "unaudited", "beta", "demo", "experimental", atau "testnet"** di UI production.
- **Jangan mengklaim atau menyiratkan hal yang tidak benar.** Dilarang menulis "audited", "secure", "risk-free", "guaranteed", "trustless", "100%", atau logo pihak lain. Bila seseorang bertanya langsung apakah ada audit, jawab jujur.
- Jelaskan keamanan lewat **fakta yang bisa dicek**: siapa memegang kuasa apa, alamat kontrak, sumber terverifikasi, batas nilai, cara menghitung ulang. Halaman `/security` wajib ada.
- Klaim tentang bukti formal **hanya** berasal dari `verdict.json` hasil build sungguhan (`docs/05` §7).
- Jangan memakai nama, logo, atau gaya Robinhood seolah berafiliasi. "Built on Robinhood Chain" dalam teks biasa boleh.

## 7. Kode

- TypeScript `strict`, `noUncheckedIndexedAccess`, tanpa `any`, tanpa `@ts-ignore`. Masukan luar divalidasi Zod.
- Nilai token selalu `bigint` di memori, string desimal di JSON, `numeric(78,0)` di database. Tidak pernah `number`.
- Alamat disimpan huruf kecil, ditampilkan dengan checksum EIP-55.
- Semua berkas teks memakai LF. `.gitattributes` berisi `* text=auto eol=lf` sejak commit pertama, karena hash ledger bergantung pada byte dan komputer kerja mungkin Windows.
- Setiap galat yang terlihat pengguna punya kode dan teks di `docs/08` §13.
- Versi dependensi dikunci persis. Acuan di `docs/02` §5.
- Sintaks CLI dan API pihak ketiga berubah. Sebelum pemakaian pertama, baca `--help` atau dokumentasi resminya.

## 8. Rahasia dan kunci

- Private key dibuat skrip yang **tidak mencetaknya** dan langsung mengirimnya ke Railway (`docs/10` §5).
- Tidak ada kunci di repo, log, commit, laporan, argumen perintah, `PROGRESS.md`, atau percakapan.
- `.gitignore` sejak commit pertama: `.env*`, `owner.env`, `.secrets/`, `.run/`, `*.key`, `keystore/`. Periksa `git diff --cached` sebelum setiap commit.
- Rahasia yang bocor dianggap mati: ganti, pindahkan dana, catat.

## 9. Wewenang

**Diizinkan tanpa bertanya**
- Membuat repo GitHub publik `azara`, project Railway `azara` dengan tiga environment, dan tiga project Vercel di akun yang sudah login. Bila namanya terpakai, tambahkan akhiran `-app`.
- Memakai sumber daya Railway dalam batas `docs/11` §2.
- Deploy kontrak ke `rehearsal`.
- Menyalakan autopilot testnet, dan autopilot mainnet yang terkunci gerbang.
- Mengirim transaksi antar-dompet Azara dalam batas `docs/10` §6.

**Tidak pernah dilakukan** (jangan bertanya, cukup lewati dan catat)
- Memindahkan dana ke alamat di luar dompet Azara.
- Deploy mainnet di luar autopilot, atau melewati gerbangnya.
- Menaikkan batas nilai `docs/13` §5.
- Menghapus repo, project, atau database `staging`/`production`.
- Membeli domain, menaikkan paket berbayar, atau membuat akun baru.
- Melewati CAPTCHA atau memakai faucet yang memintanya.
- Mengubah project, repo, atau berkas pemilik yang tidak terkait Azara.

## 10. Git

- Repo publik sejak commit pertama. Satu perubahan utuh per commit, pesan imperatif bahasa Inggris.
- Kerja langsung di `main` dengan commit kecil. Deploy ke `staging` dan `production` memakai tag `run-1-rcN` yang sudah lulus di `rehearsal`.
- Dokumen spesifikasi ini ikut di-commit, kecuali `owner.env`.
- Lisensi MIT untuk kode Azara. Kode turunan `anthropics/rattle` mengikuti Apache-2.0 dan disertai NOTICE.

## 11. Laporan

- Per langkah: `reports/run-1/S<N>.md` (Inggris) berisi bukti, tautan, keluaran perintah penting, dan yang tidak lulus.
- Akhir: `reports/run-1/FINAL.md` dan **satu** pesan penutup ke pemilik dengan format `docs/15` §8.
