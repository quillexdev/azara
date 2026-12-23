# 15 · Satu pengerjaan utuh

## 1. Bentuk pengerjaan

```mermaid
flowchart LR
  subgraph RUN["Run 1: agent, tanpa henti"]
    S0[S0 Fondasi] --> S1[S1 Workbench] --> S2[S2 Protokol] --> S3[S3 Kontrak]
    S3 --> S4[S4 Mesin kedua] --> S5[S5 Data dan indexer] --> S6[S6 Publisher dan attester]
    S6 --> S7[S7 API] --> S8[S8 Web] --> S9[S9 Rehearsal] --> S10[S10 Gangguan dan muatan]
    S10 --> S11[S11 Tinjauan menyeluruh] --> S12[S12 Staging dan production siap] --> S13[S13 Tutup]
  end
  S13 --> F1((Saldo testnet<br/>dari pemilik))
  F1 --> AP1[Autopilot testnet T1–T8]
  AP1 --> F2((Saldo mainnet<br/>dari pemilik))
  F2 --> AP2[Autopilot mainnet M1–M6]
```

- **Run 1** dikerjakan agent dari awal sampai akhir. Tidak ada titik tunggu ke pemilik.
- **Autopilot** adalah program di Railway (`services/ops`), bukan agent. Program ini ditulis dan diuji selama Run 1.
- Seluruh sistem dibuktikan di `rehearsal` memakai kontrak, service, database, dan web yang sama. Karena itu testnet hanya mengganti chain, bukan pertama kali sistem dijalankan.

## 2. Pemeriksaan awal (S0, menit pertama)

```
gh auth status · railway whoami · railway ssh keys list · vercel whoami · node -v · pnpm -v · git --version
```

Bila sebuah login tidak ada: tulis **satu baris** di `PROGRESS.md` dan di keluaran berisi perintah yang kurang, cek ulang setiap 5 menit, dan **sementara itu tetap menulis kode** S2–S8 tanpa berhenti. Bila SSH tidak tersedia, pakai jalur cadangan §6.

Baca `owner.env` bila ada. Nilai kosong berarti tidak tersedia, bukan alasan bertanya.

## 3. Langkah

Setiap langkah punya **gerbang**: perintah yang harus lulus sebelum langkah berikutnya. Gerbang dijalankan di `workbench` atau `ops`.

### S0 · Fondasi
Baca: `AGENTS`, `15`, `02`, `17` §1–§2.
- Git, `.gitattributes`, `.gitignore`, lisensi, NOTICE, SECURITY.md, README publik (Inggris). Pindahkan README ini ke `docs/00-OVERVIEW.md` sebelum menulis README publik, dan perbaiki tautannya.
- Monorepo, versi terkunci, lockfile.
- Repo GitHub, project Railway dengan tiga environment, Postgres di masing-masing, tiga project Vercel.

**Gerbang:** repo publik terbuka, `railway status` dan `vercel project ls` menampilkan semuanya, tidak ada workflow CI.

### S1 · Workbench dan pekerjaan panjang
Baca: `11` §3, `05` §4, `10` §4.
- Service `workbench` hidup dan perintah jarak jauh mengembalikan kode keluar yang benar. Uji dengan perintah yang sengaja gagal.
- Mulai `rattle-forge` di latar belakang.
- `ops preflight-rpc` untuk testnet dan mainnet. Pilih RPC A dan B, tulis tabelnya.
- Verifikasi alamat aset lewat RPC.

**Gerbang:** `workbench run "pnpm -v && forge --version"` lulus, dan tabel RPC ada di `reports/run-1/S1.md`.

### S2 · Protokol
Baca: `04`, `17` §3.
- `packages/protocol` dan `packages/cli` lengkap.

**Gerbang:** semua vektor `04` §10 identik byte demi byte; 10.000 ledger acak sama dengan `@openzeppelin/merkle-tree`; sifat P1–P6; semua kasus galat; bundel browser tidak mengimpor modul Node.

### S3 · Kontrak
Baca: `03`, `13`, `17` §4.
- Kontrak, skrip deploy, semua uji `03` §10, kontrak uji.

**Gerbang:** `forge build` tanpa peringatan yang belum dijelaskan; unit, fuzz 10.000, invariant 256 × 100; cakupan baris dan cabang ≥ 98%; Slither tanpa temuan *high*/*medium* terbuka; 15 mutasi tertangkap; ABI di `17` §4 cocok dengan artefak; ukuran bytecode tercatat.

### S4 · Mesin kedua
Baca: `05`.
- `engine/rust` lengkap, dikompilasi di `workbench`.
- Bila `rattle-forge` sudah menghasilkan toolchain: L1, lalu L2. Bila belum, lanjut dan periksa lagi di setiap awal langkah berikutnya.

**Gerbang:** `05` §8 lulus untuk mesin yang akan dipakai attester.

### S5 · Data dan indexer
Baca: `06` §1–§4, `17` §3 dan §5.
- Nyalakan `chain`, lalu `ops contracts-deploy` di `rehearsal`. Treasury `rehearsal` boleh dipakai ulang, karena `rehearsal-reset` mengembalikan nonce ke 0.

**Gerbang:** migrasi maju dari nol; indexer membaca chain `rehearsal`; membangun ulang database dari nol memberi isi yang sama.

### S6 · Publisher dan attester
Baca: `06` §5–§9.
**Gerbang:** satu epoch penuh berjalan otomatis di `rehearsal`; usulan yang salah dibatalkan attester; restart di tengah pengiriman tidak menggandakan transaksi.

### S7 · API
Baca: `07`.
**Gerbang:** setiap endpoint diuji untuk sukses, tidak ditemukan, masukan salah, dan batas laju; skema OpenAPI valid; respons cocok dengan skema Zod.

### S8 · Web
Baca: `08`, `09`.
- Token, komponen, logo, semua halaman, dokumentasi publik, Recompute.

**Gerbang:** W1–W18 lulus di `rehearsal`. Setiap tangkapan layar **dibuka dan dilihat**, lalu diperbaiki sampai rapi di empat lebar dan dua tema.

### S9 · Gladi penuh
Baca: `12` §2.
- Setel ulang `rehearsal` dari nol, lalu jalankan **autopilot yang sama** dengan yang dipakai testnet, termasuk menunggu saldo dan mendeploy factory.

**Gerbang:** `ops acceptance all` lulus tiga kali berturut-turut dari keadaan kosong, tanpa mengubah kode di antaranya.

### S10 · Gangguan dan muatan
Baca: `12` §3.
**Gerbang:** F1–F10 lulus, dan ledger 500.000 transfer selesai dalam batas `05` §8.

### S11 · Tinjauan menyeluruh
Kerjakan sebagai peninjau yang belum pernah melihat kodenya. Pakai subagent baru bila alat Anda mendukung. Bila tidak, baca ulang dari berkas, bukan dari ingatan.

1. **Kontrak** terhadap `03`, `04`, `13`: baris demi baris, cari cara mencuri, mengunci, atau menggandakan dana.
2. **Kesesuaian:** untuk setiap pernyataan di `01`–`14`, cari buktinya di kode atau di layar. Tulis matriks `reports/run-1/TRACE.md`: pernyataan, bukti, status.
3. **Isi:** `12` §6.
4. **Pengalaman pertama:** jalani fitur F1–F10 di `01` §4 sebagai issuer, penerima, dan pemeriksa baru di ponsel dan desktop.
5. **Rahasia:** pindai riwayat git, log, dan bundel.

Perbaiki semua temuan, lalu ulangi gerbang yang terpengaruh. **Ulangi S11 sampai satu putaran penuh tidak menghasilkan temuan baru.**

**Gerbang:** `TRACE.md` 100% terisi, tanpa baris "tidak sesuai" yang belum masuk `KNOWN_LIMITS.md`.

### S12 · Staging dan production siap
Baca: `10` §5–§6, `11`.
- Tag `run-1-rcN`. Deploy ke `staging` dan `production` dari tag itu.
- Buat dompet kedua lingkungan. Alamat factory dihitung di muka (`11` §6) dan dipasang di semua variabel.
- Staging: web terbuka penuh, menunggu kontrak. Production: halaman pembuka, service menunggu kontrak.
- Autopilot menyala di kedua environment, dalam keadaan `waiting_for_funds` dan `waiting_for_gate`.
- Commit `deployments/46630.json` dan `deployments/4663.json` dengan alamat yang sudah diketahui di muka, dan sebutkan domain serta alamat factory di README, supaya situs tiruan bisa dikenali.

**Gerbang:** semua `/readyz` hijau; suite `pre-contract` (`12` §4) lulus di staging dan production; `/launch` staging menampilkan alamat, jumlah, dan status yang benar.

### S13 · Tutup
- `reports/run-1/FINAL.md`, `KNOWN_LIMITS.md`, `PROGRESS.md` akhir.
- Hentikan `workbench`, `rattle-forge`, dan semua service `rehearsal` (setel tanpa replika, jangan dihapus).
- Kirim pesan penutup §8.

## 4. Run Definition of Done

Pengerjaan hanya boleh diakhiri bila semua butir ini benar dan punya bukti:

- [ ] S0–S12: semua gerbang lulus untuk **commit yang sama** dengan tag rilis
- [ ] `ops acceptance all` lulus 3× berturut-turut di `rehearsal`
- [ ] Web staging terbuka untuk umum, semua halaman berfungsi, tanpa data contoh
- [ ] Web production menampilkan halaman pembuka
- [ ] Service staging dan production sehat dan menunggu kontrak
- [ ] Autopilot testnet menunggu saldo, alamat dan jumlahnya tampil di `/launch`
- [ ] Autopilot mainnet terkunci sampai gerbang lulus
- [ ] Putaran S11 terakhir tanpa temuan baru
- [ ] Tidak ada `TODO`, stub, tautan mati, atau rahasia di repo
- [ ] `KNOWN_LIMITS.md` jujur, dan UI tidak menjanjikan apa pun yang ada di sana

**Yang tersisa bagi pemilik:** mengirim ETH testnet.

## 5. Autopilot

Mesin keadaan di `ops`, perintah `autopilot`. Setiap langkah idempoten, disimpan di tabel `launch_steps`, dan dilanjutkan setelah restart.

**Testnet**

| ID | Langkah | Gagal |
|---|---|---|
| T1 | Tunggu saldo Treasury ≥ kebutuhan. Cek tiap 60 detik | Terus menunggu |
| T2 | Simulasikan, lalu deploy factory sebagai transaksi pertama Treasury | `needs_agent` |
| T3 | Cek pasca-deploy: alamat sesuai perhitungan, nilai immutable, bytecode | `needs_agent` |
| T4 | Deploy aset uji, bagikan gas | Ulangi 5× |
| T5 | Verifikasi sumber di explorer | Ulangi 10× dalam 24 jam, tidak menahan T6 |
| T6 | Suite `chain`, `api`, `web`, dan `content` terhadap testnet, lalu latihan canary | Ulangi 2×, lalu `needs_agent` |
| T7 | Jalan 72 jam dengan 3 distributor uji yang penerimanya menolak ETH (`16` D-104), `drift-check` tiap jam | `needs_agent` |
| T8 | Jalankan gerbang mainnet (`12` §7), tampilkan hasilnya | Tampilkan butir yang gagal |

**Mainnet**

| ID | Langkah | Gagal |
|---|---|---|
| M1 | Tunggu gerbang T8 lulus untuk commit yang sama. Baru setelah itu `/launch` menampilkan alamat mainnet | Terus menunggu |
| M2 | Tunggu saldo. Saldo dari pemilik adalah persetujuan deploy | Terus menunggu |
| M3 | Deploy factory, cek, verifikasi | `needs_agent` |
| M4 | Bagikan gas, tunggu semua service siap | Ulangi 5× |
| M5 | Canary (`12` §7) | `needs_agent`, situs tetap tertutup |
| M6 | Setel `site_open = true`, lalu suite yang boleh berjalan di production (`12` §1) | Ulangi 2×, lalu `needs_agent`. Situs tetap terbuka |

`needs_agent` berarti autopilot berhenti dengan aman, tidak mencoba hal lain, dan `/launch` menampilkan: `This step needs attention. Open the project with your coding agent and send: "Read PROGRESS.md and fix the launch."`

## 6. Cadangan resmi

| Hambatan | Lakukan |
|---|---|
| `railway ssh` tidak bisa dipakai | Jalankan pemeriksaan lewat `ops` dengan `OPS_COMMAND`, baca hasil dari log. Lebih lambat, hasilnya sama |
| Nama repo atau project terpakai | Tambahkan `-app`, lalu `-hq` |
| Environment tidak bisa dibuat lewat CLI | Pakai Railway GraphQL API dengan token login. Bila tetap gagal, buat tiga project terpisah |
| *Root directory* Vercel tidak bisa disetel lewat CLI | Vercel REST API `PATCH /v9/projects/{id}` dengan `rootDirectory` |
| Dua paket tidak cocok | Turunkan yang lebih baru satu versi minor, lalu mayor. Catat |
| TypeScript 7 bermasalah dengan alat lain | 5.9.3 |
| Kontrak gagal kompilasi | Perbaiki tulisan, pertahankan perilaku dan ABI |
| Stack too deep | Pecah ke fungsi internal, baru `via_ir = true` sebagai pilihan terakhir |
| Bytecode factory > 24 KB | `optimizer_runs` 800 → 200 → 1, lalu pindahkan pembuatan splitter ke `SplitterFactory` terpisah |
| Toolchain Rattle gagal | L0 (`05` §3). Ini hasil yang sah, bukan kegagalan |
| RPC B mainnet independen tidak ada | Production tetap disiapkan. Gerbang mainnet menahan sendiri sampai `RPC_URL_SECONDARY` diisi. `/launch` menyebutkannya |
| Faucet butuh CAPTCHA | Memang tugas pemilik |
| Explorer testnet mati | Lewati verifikasi, ulangi terjadwal |
| Lighthouse kurang dari target | Perbaiki sampai 3 putaran, lalu catat angka sebenarnya |
| Batas laju atau gangguan penyedia | Tunggu dengan jeda naik sambil mengerjakan langkah lain |
| Konteks agent hampir penuh | Perbarui `PROGRESS.md`, commit, lanjutkan dari sana |

## 7. Urutan kerja di dalam modul

1. Tulis tipe dan antarmuka dari `17`.
2. Tulis implementasi.
3. Tulis uji, termasuk kasus gagal.
4. Baca ulang diff seperti peninjau. Cari: `await` yang hilang, urutan tak pasti, `number` untuk nilai token, galat yang ditelan, balapan saat restart.
5. Commit, push, jalankan pemeriksaan di `workbench`.
6. Perbaiki sampai hijau. Perbarui `PROGRESS.md`.

## 8. Pesan penutup

Satu pesan, bahasa Indonesia, tanpa jargon:

> **Azara selesai dibangun.**
> - Web staging: {url}
> - Web production (halaman pembuka): {url}
> - Repo: {url}
> - Pengujian: {n} dari {n} lulus. Rincian: {tautan FINAL.md}
> - Mesin kedua: {Rust | Rattle, bukti memori | Rattle, bukti pembagian}
> - Batasan yang masih ada: {daftar singkat dari KNOWN_LIMITS.md, atau "tidak ada"}
>
> **Yang tersisa untuk Anda:** kirim **{jumlah} ETH testnet** ke `{alamat}` di jaringan Robinhood Chain Testnet (46630). Faucet memberi 0,01 ETH testnet sekali per 24 jam, jadi mungkin perlu lebih dari sekali. Setelah itu kontrak ter-deploy dan teruji sendiri. Pantau di {url}/launch.
>
> Simpan berkas di `.secrets/` ke dua tempat berbeda, lalu hapus dari komputer ini.
>
> Agar alarm sampai ke Anda, isi `ALERT_WEBHOOK_URL` di `owner.env`. Tanpa itu, alarm hanya tercatat di log.
