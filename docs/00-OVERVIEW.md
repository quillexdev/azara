# Azara: spesifikasi proyek

**Azara** adalah aplikasi web untuk membagikan pendapatan proyek kripto ke penerimanya di **Robinhood Chain**, dengan pembagian yang bisa dihitung ulang oleh siapa saja.

> Kalimat produk (dipakai di web, bahasa Inggris): **"Revenue payouts anyone can recompute."**

Folder ini berisi spesifikasi untuk AI agent yang membangun Azara **dalam satu pengerjaan tanpa henti**. Setelah pengerjaan itu selesai, hanya tersisa satu hal: mengisi saldo wallet, lalu kontrak ter-deploy ke testnet secara otomatis.

Dokumen ditulis dalam bahasa Indonesia. Kode, komentar, commit, README repo publik, dan seluruh teks aplikasi ditulis dalam **bahasa Inggris**.

---

## Untuk pemilik

### 1. Siapkan sekali, sebelum agent dimulai

Agent tidak akan bertanya apa pun selama bekerja. Karena itu semua akses harus siap di awal. Jalankan di komputer yang dipakai agent:

| Langkah | Perintah atau tindakan | Kenapa |
|---|---|---|
| 1 | Pasang Git, Node.js 24, pnpm, GitHub CLI, Railway CLI, Vercel CLI | Alat kerja agent |
| 2 | `gh auth login` | Repo publik |
| 3 | `railway login`, dengan paket **Pro** aktif | Batas waktu build dan memori paket kecil tidak cukup |
| 4 | `railway ssh keys add` | Agent menjalankan pemeriksaan di Railway, bukan di komputer Anda |
| 5 | `vercel login` | Web |
| 6 | Atur alat agent agar **tidak meminta izin per perintah** untuk folder ini | Setiap permintaan izin akan menghentikan pengerjaan |
| 7 | Pastikan komputer tidak tidur dan kuota agent cukup untuk sesi panjang | Pengerjaan berlangsung berjam-jam |

Opsional, taruh di berkas `owner.env` di folder ini (diabaikan git). Kosongkan yang tidak ada:

```
RPC_URL_PRIMARY=        # mainnet, misalnya Alchemy
RPC_URL_SECONDARY=      # mainnet, penyedia berbeda
WC_PROJECT_ID=          # WalletConnect, belum dipakai (docs/16 D-64)
CUSTOM_DOMAIN=
ALERT_WEBHOOK_URL=      # menerima alarm dari staging dan production
MAX_POOL=               # batas per epoch di mainnet, misalnya ETH=2,WETH=2,USDG=5000 (docs/13 §5)
RATTLE_SSH_TARGET=      # user@host, Linux x86-64, 12 core, RAM 32 GB
```

### 2. Mulai

Buka folder ini dengan AI agent, lalu kirim:

> **Read AGENTS.md and complete the full run in docs/15-BUILD-PLAN.md from S0 to S13 without stopping and without asking me anything. Finish only when the Run Definition of Done passes.**

Bila sesi terputus (kuota habis, komputer mati), buka lagi dan kirim:

> **Read PROGRESS.md and continue the run.**

### 3. Setelah agent selesai

1. Buka halaman `/launch` di situs staging. Di sana ada alamat wallet dan jumlah ETH testnet yang dibutuhkan.
2. Kirim ETH testnet ke alamat itu (faucet: `https://faucet.testnet.chain.robinhood.com`).
3. Selesai. *Autopilot* di Railway mendeploy kontrak, memverifikasinya, dan menguji semuanya. Tidak perlu agent.
4. Setelah staging berjalan 72 jam dan semua gerbang lulus, halaman yang sama menampilkan alamat dan jumlah untuk **mainnet**. Mengirim ETH ke alamat itu berarti Anda menyetujui deploy mainnet.

---

## Untuk agent: urutan baca

| # | Berkas | Isi |
|---|---|---|
| 0 | [`AGENTS.md`](../AGENTS.md) | Aturan kerja wajib, termasuk cara bekerja tanpa berhenti |
| 1 | [`docs/15-BUILD-PLAN.md`](15-BUILD-PLAN.md) | Satu pengerjaan utuh, langkah S0–S13, lalu autopilot |
| 2 | [`docs/17-BLUEPRINT.md`](17-BLUEPRINT.md) | Daftar berkas, tanda tangan modul, ABI, jebakan teknis |
| 3 | [`docs/01-PRODUCT.md`](01-PRODUCT.md) | Masalah, pengguna, fitur, batas lingkup |
| 4 | [`docs/02-ARCHITECTURE.md`](02-ARCHITECTURE.md) | Komponen, lingkungan, alur data, versi |
| 5 | [`docs/03-SMART-CONTRACTS.md`](03-SMART-CONTRACTS.md) | Kontrak Solidity, sumber acuan, invariant |
| 6 | [`docs/04-DISTRIBUTION-PROTOCOL.md`](04-DISTRIBUTION-PROTOCOL.md) | Algoritme pembagian, format berkas, vektor uji |
| 7 | [`docs/05-RATTLE-ENGINE.md`](05-RATTLE-ENGINE.md) | Mesin hitung kedua |
| 8 | [`docs/06-BACKEND.md`](06-BACKEND.md) | Service, database, state machine, job |
| 9 | [`docs/07-API.md`](07-API.md) | Endpoint, skema, galat |
| 10 | [`docs/08-WEB-APP.md`](08-WEB-APP.md) | Halaman, alur, keadaan, teks Inggris |
| 11 | [`docs/09-DESIGN-SYSTEM.md`](09-DESIGN-SYSTEM.md) | Warna, huruf, komponen, gerak |
| 12 | [`docs/10-CHAIN-AND-WALLETS.md`](10-CHAIN-AND-WALLETS.md) | Robinhood Chain, RPC, dompet, pendanaan |
| 13 | [`docs/11-DEPLOYMENT.md`](11-DEPLOYMENT.md) | Railway, Vercel, variabel, autopilot |
| 14 | [`docs/12-LIVE-ACCEPTANCE.md`](12-LIVE-ACCEPTANCE.md) | Pengujian dan gerbang |
| 15 | [`docs/13-SECURITY.md`](13-SECURITY.md) | Ancaman, kunci, batas nilai |
| 16 | [`docs/14-OPERATIONS.md`](14-OPERATIONS.md) | Pemantauan dan insiden |
| 17 | [`docs/16-DECISIONS.md`](16-DECISIONS.md) | Keputusan dan fakta terverifikasi |

## Gagasan inti

1. **Dua mesin harus sepakat.** Publisher menghitung dan mengusulkan. Attester mengambil datanya sendiri, menghitung dengan mesin lain, dan hanya menyetujui bila hasilnya sama. Kontrak butuh **dua kunci berbeda**.
2. **Ada masa tinjau.** Issuer punya waktu untuk membatalkan sebelum klaim dibuka.
3. **Bobot memakai saldo rata-rata sepanjang periode**, bukan satu potret.
4. **Siapa pun bisa menghitung ulang di browser** dari ledger yang hash-nya tersimpan di chain.
5. **Tidak ada kunci admin Azara** yang bisa menarik dana, menjeda, atau meng-upgrade kontrak.

## Status kode acuan

- **Sudah dijalankan saat spesifikasi ditulis:** mesin TypeScript/JavaScript dan semua vektor di `docs/04`, dengan root dari `@openzeppelin/merkle-tree` 1.0.8. ABI di `docs/17` sudah lolos `parseAbi` viem 2.58.15.
- **Belum pernah dikompilasi:** Solidity di `docs/03` dan potongan Rattle di `docs/05`. Perilakunya mengikat, tulisannya boleh diperbaiki agar lolos compiler. Kompilasi pertama terjadi di Railway pada langkah S3.
