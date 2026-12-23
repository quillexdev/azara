# 11 · Deploy

Sintaks CLI di bawah sesuai dokumentasi saat ditulis. Cek `railway --help` dan `vercel --help` sebelum pemakaian pertama, dan selalu pakai flag non-interaktif (`--yes`, `--json`) supaya tidak ada perintah yang menunggu jawaban.

## 1. Urutan

```
repo → workbench → rehearsal (gladi penuh) → staging dan production siap → [Run 1 selesai]
→ saldo testnet → autopilot testnet → 72 jam + gerbang → saldo mainnet → autopilot mainnet
```

## 2. Railway

- Satu project `azara`, tiga environment: `rehearsal`, `staging`, `production`.
- Setiap service memakai Dockerfile sendiri lewat variabel `RAILWAY_DOCKERFILE_PATH`, misalnya `services/api/Dockerfile`. Konteks build adalah akar repo.
- Deploy: `railway up --service <svc> --environment <env> --detach`, lalu pantau status sampai sukses atau gagal. Jangan memakai GitHub Actions.
- Variabel yang dibutuhkan saat build dideklarasikan dengan `ARG` di tahap yang memakainya. **Private key tidak pernah menjadi `ARG`.**

Paket Hobby membatasi satu replika pada 8 vCPU dan 8 GB, dan satu volume pada 5 GB (D-21). Kelima service aplikasi diatur oleh `services/ops/scripts/set-environment.mjs`, jadi berkas itu yang menentukan bila tabel ini berbeda.

| Service | Environment | Healthcheck | Sumber daya | Restart | Catatan |
|---|---|---|---|---|---|
| `Postgres` | semua | bawaan | Volume 5 GB | bawaan | Versi 18, tanpa alamat publik |
| `api` | semua | `/readyz` | 1 vCPU / 1 GB | `ALWAYS` | Domain publik |
| `indexer` | semua | `/readyz` | 2 vCPU / 2 GB | `ALWAYS` | |
| `publisher` | semua | `/readyz` | 2 vCPU / 4 GB | `ALWAYS` | Dua replika di `rehearsal` (D-48) |
| `attester` | semua | `/readyz` | 2 vCPU / 4 GB | `ALWAYS` | Biner mesin dengan SHA-256 |
| `ops` | semua | tidak ada, karena perintah sekali jalan berhenti sendiri | 4 vCPU / 8 GB | `rehearsal`: `NEVER`. Lainnya: `ON_FAILURE`, 10.000 kali | Foundry, Node, Playwright, `pg_dump`. Menjalankan migrasi, jadi di-deploy lebih dulu. Volume 5 GB di `/backups`, kecuali di `rehearsal` |
| `chain` | `rehearsal` | RPC | 2 vCPU / 4 GB, volume 5 GB | `ALWAYS` | `anvil`, domain publik agar browser uji bisa membaca |
| `workbench` | `rehearsal` | `/healthz` | 8 vCPU / 8 GB, volume 5 GB | bawaan | Tanpa rahasia |
| `workbench-web` | `rehearsal` | tidak ada | 8 vCPU / 8 GB, tanpa volume | bawaan | Workbench kedua untuk build web dan browser (D-77). Tanpa rahasia |

`rattle-forge` tidak dibuat, karena bootstrap Rattle butuh RAM yang tidak ada di paket ini (D-22).

`staging` dan `production` yang belum punya kontrak berjalan dalam keadaan `awaiting_contracts`: sehat, murah, dan memeriksa `eth_getCode(FACTORY_ADDRESS)` setiap 60 detik. Begitu kode muncul, service mulai bekerja **tanpa deploy ulang**.

**Batas biaya Run 1:** hentikan `workbench` dan `rattle-forge` ketika tidak dipakai lebih dari 1 jam. Catat pemakaian Railway di `FINAL.md`.

## 3. Workbench

Service yang selalu menyala selama Run 1, berisi Node, pnpm, Foundry, Rust, Slither, dan salinan repo di `/work`. Volume di `/data` hanya menyimpan log. **Tidak memegang kunci atau variabel rahasia.**

```
railway ssh --service workbench --environment rehearsal -- node /opt/run.mjs <commit> "<perintah>"
```

`run.mjs`:
1. Ambil commit dari GitHub ke folder kerjanya sendiri dan jalankan `pnpm install --frozen-lockfile`. Perintah berikutnya untuk commit yang sama memakai folder itu lagi, jadi hapus sendiri berkas yang ditinggalkan bila mengganggu.
2. Jalankan perintah dengan batas waktu, alirkan keluaran, simpan log penuh di volume.
3. Cetak baris terakhir `EXIT:<kode>`. Pemanggil menilai dari baris ini.

Perintah yang lebih lama dari 10 menit dijalankan dengan `--detach`, mengembalikan ID pekerjaan, dan ditanyakan lewat `status <id>`. Dengan begitu putusnya SSH tidak membatalkan pekerjaan.

## 4. Perintah `ops`

`autopilot` · `retry-step <langkah>` · `preflight-rpc` · `estimate-funding` · `database-setup` · `contracts-build` · `contracts-deploy` · `contracts-verify` · `distribute-gas` · `rehearsal-reset` · `rehearsal-fund` · `acceptance <suite|all>` · `gate-mainnet` · `canary` · `drift-check` · `recompute-audit` · `compare-engines <distributor> <epoch>` · `backup` · `restore` · `release-hold <distributor>` · `notice <teks>|--clear` · `status`

Uji kontrak berjalan di workbench (S3), jadi tidak ada `contracts-test`.

- Sekali jalan: `OPS_COMMAND`, kebijakan restart `NEVER`. `autopilot`: `ON_FAILURE`. Perintah yang selesai dengan benar tidak diulang oleh keduanya.
- Hasil ditulis ke tabel `ops_runs` dan log dalam bentuk JSON. `preflight-rpc` dan `contracts-build` tidak butuh database dan hanya menulis ke log.
- `contracts-build` berjalan di tahap build image dan menyimpan artefak, standard JSON input, serta bytecode ke dalam image. Yang dideploy ke testnet dan mainnet adalah artefak yang sama dengan yang diuji di `rehearsal`.
- `contracts-deploy` menolak berjalan bila: chain ID RPC tidak cocok, nonce Treasury bukan 0, kode sudah ada di `FACTORY_ADDRESS`, publisher sama dengan attester, atau chain `4663` tanpa gerbang yang lulus untuk commit yang sama.

## 5. Vercel

- Tiga project dari repo yang sama, *root directory* `apps/web`: `azara-rehearsal`, `azara-staging`, `azara`.
- Instal dari akar monorepo. Deploy dari akar repo: `vercel deploy --prod --yes --project <nama>`. Deploy pertama sebuah project selalu menjadi deploy production.
- *Deployment Protection* dimatikan untuk domain production ketiga project agar publik dan suite uji bisa membuka.
- `azara-rehearsal` dan `azara-staging` memakai `noindex`.
- Situs production tertutup sampai canary lulus. Statusnya dibaca **saat berjalan** dari `GET /v1/config` (`siteOpen`), jadi membukanya tidak butuh deploy ulang. Selama API belum pernah menjawab, kode factory di chain yang menentukan (`16` D-87). Halaman pembuka: `Azara opens soon.` / `Revenue payouts anyone can recompute, on Robinhood Chain.` dengan tautan Docs, Security, dan GitHub yang sudah berfungsi.
- Domain bawaan `*.vercel.app` cukup. Bila `CUSTOM_DOMAIN` ada, pasang dan tulis catatan DNS yang diperlukan di `FINAL.md`.

## 6. Alamat factory yang sudah diketahui

Factory dideploy sebagai **transaksi pertama** (nonce 0) dari dompet Treasury yang baru. Alamatnya bisa dihitung sebelum ada saldo:

```ts
getContractAddress({ from: treasury, nonce: 0n })
```

Karena itu `FACTORY_ADDRESS` dan `NEXT_PUBLIC_FACTORY_ADDRESS` sudah benar sejak S12, dan **tidak ada variabel atau deploy ulang setelah kontrak muncul**. Akibatnya:

- `ops` menolak mengirim transaksi apa pun dari Treasury sebelum factory ada.
- Simulasikan penuh sebelum mengirim. Bila transaksi nonce 0 tetap gagal di chain, nonce itu hangus dan autopilot berhenti dengan `needs_agent`. Perbaikannya: dompet Treasury baru, alamat baru, deploy ulang variabel.
- Indexer mulai membaca dari blok saat ia pertama kali menunggu factory, yang pasti lebih awal dari deploy. Bila blok itu tidak tercatat (database baru), ia bertanya ke Blockscout, lalu mencari biner atas `eth_getCode`, dan bila keduanya gagal mulai dari blok 0.

## 7. Variabel

**Bersama (Railway)**

| Nama | Rehearsal | Staging | Production |
|---|---|---|---|
| `APP_ENV` | `rehearsal` | `staging` | `production` |
| `CHAIN_ID` | `46630` | `46630` | `4663` |
| `APP_COMMIT` | commit tag | commit tag | commit tag |
| `DATABASE_URL` | per role | per role | per role |
| `FACTORY_ADDRESS` | §6 | §6 | §6 |
| `OLDER_FACTORIES` | kosong | kosong | kosong, sampai sebuah factory diganti (§8) |
| `PUBLIC_API_URL`, `WEB_ORIGIN` | masing-masing | masing-masing | masing-masing |
| `EXPLORER_URL`, `EXPLORER_API_URL` | kosong | `10` §1 | `10` §1 |
| `SAFE_MODE` / `SAFE_LAG_SECONDS` | `age` / `5` | hasil S1 | hasil S1 |
| `SUPPORTED_ASSETS` | aset uji | ETH, WETH, `StagingUSD` | ETH, WETH, USDG |
| `MAX_POOL` | `13` §5 | `13` §5 | `13` §5, atau yang ditulis pemilik di `owner.env` |
| `ALLOWED_PERIODS` | `60,600` | `600,86400,604800,2592000` | `86400,604800,2592000` |
| `INTERNAL_HMAC_SECRET` | acak | acak, sama dengan production | acak, sama dengan staging |
| `ALERT_WEBHOOK_URL` | kosong | opsional | opsional |
| `RPC_REQUESTS_PER_SECOND` | `200` | `5` | `5`. Batas permintaan setiap service ke RPC, bawaan 5 |
| `MAX_EPOCH_TRANSFERS`, `MAX_EPOCH_RECIPIENTS` | bawaan 500.000 dan 100.000 | sama | sama. Hanya boleh naik, dan harus sama di semua service |

`StagingUSD` dan `StagingToken` dideploy autopilot setelah factory (nonce 1 dan 2), jadi alamatnya juga dihitung di muka. Sebelum kodenya ada, API tidak menampilkannya sebagai pilihan.

**Khusus**

| Service | Nama |
|---|---|
| `api`, `indexer`, `publisher`, `ops` | `RPC_URLS_A` |
| `publisher` | `PUBLISHER_PRIVATE_KEY`, `MAX_TX_FEE_WEI`, `DATABASE_MAX_GB` (bawaan 3,5) |
| `attester` | `ATTESTER_PRIVATE_KEY`, `RPC_URLS_B`, `ATTESTER_RPC_INDEPENDENT`, `ENGINE_URL`, `ENGINE_SHA256`, `MAX_TX_FEE_WEI` |
| `api` | `HIDDEN_DISTRIBUTORS`, `SITE_SERVER_KEY` |
| `ops` | `RPC_URLS_B`, `DEPLOYER_PRIVATE_KEY`, `TEST_MNEMONIC` (bukan production), `CANARY_MNEMONIC` (production), `OPS_COMMAND`, `WEB_URL`, `PEER_API_URL` (staging ↔ production), `SITE_PREVIEW_SECRET`, `SITE_SERVER_KEY` (hanya untuk mencarinya di berkas publik), `BACKUP_DIR` (bawaan `/backups`), `SOAK_SECONDS` (rehearsal), `DATABASE_ADMIN_URL`, `APP_DB_PASSWORD`, `ATTESTER_DB_PASSWORD`, `MIGRATOR_DB_PASSWORD`, `PUBLISHER_ADDRESS`, `ATTESTER_ADDRESS`, `CHAIN_ADMIN_SECRET` (rehearsal), `MAX_TX_FEE_WEI` (bawaan 0,05 ETH) |

**Vercel:** `NEXT_PUBLIC_APP_ENV`, `NEXT_PUBLIC_CHAIN_ID`, `NEXT_PUBLIC_API_URL`, `NEXT_PUBLIC_RPC_URL`, `NEXT_PUBLIC_EXPLORER_URL`, `NEXT_PUBLIC_FACTORY_ADDRESS`, `NEXT_PUBLIC_OLDER_FACTORIES` (hanya bila ada, §8), `NEXT_PUBLIC_SITE_URL`, `NEXT_PUBLIC_REPO_URL`. Khusus server: `SITE_PREVIEW_SECRET`, untuk memeriksa cookie yang membuka situs tertutup bagi suite canary, dan `SITE_SERVER_KEY`, sama dengan milik `api`, supaya halaman yang dirender di server tidak dihitung sebagai permintaan satu pengunjung.

Web memakai alamat factory dari variabel build, lalu membandingkannya dengan `/v1/config`. Bila berbeda, semua transaksi dimatikan dan tampil: `This site's settings don't match its server. Don't send any funds.`

Setiap service memvalidasi variabelnya dengan Zod saat mulai dan berhenti dengan pesan yang menyebut nama variabel, bukan nilainya.

## 8. Kontrak

1. `ops contracts-deploy` membuat kontrak lewat viem (`16` D-28). Kuncinya datang dari environment, tidak pernah dari argumen. Parameter dari `03` §4 ada di `contracts/limits.json`.
2. `deployments/<chainId>.json` di repo memuat alamat publik setiap lingkungan. Alamatnya sudah diketahui sebelum deploy (§6), jadi berkas itu di-commit di S12. `/v1/config` menyajikan factory dan aset dari variabel (§7), dan setiap aset baru tampil setelah kontraknya ada. Operator dan batas parameternya datang dari tabel `factories`, yang diisi indexer dari kontrak.
3. Verifikasi: `ops contracts-verify` mengirim standard JSON input ke Blockscout, lalu ke Sourcify (`16` D-58).
4. **Cek pasca-deploy** lewat RPC: alamat sama dengan perhitungan, semua `immutable` benar, bytecode sama dengan artefak.

Factory berikutnya butuh Treasury baru, sedangkan operatornya tetap (`create-wallets.mjs --rotate-treasury`, `10` §5). Factory baru tidak memindahkan distributor lama. Semua service tetap melayani distributor factory lama selama operatornya masih milik Azara. Tulis alamat factory lama di `olderFactories` pada `services/ops/scripts/set-environment.mjs`, yang mengisi `OLDER_FACTORIES` dan `NEXT_PUBLIC_OLDER_FACTORIES`. Tanpa itu, publisher tidak menandatangani apa pun untuk distributor lama, halaman Claim menolak payout-nya, dan database yang dibangun ulang dari nol hanya menemukan factory terbaru. Selama factory baru belum dideploy, distributor lama tetap dibayar dan bisa diklaim. Hanya pembuatan distributor baru yang menunggu (`16` D-107). Di mainnet, peluncuran kedua melewati gerbang yang sama dari awal (`16` D-108). Deploy `ops` production lebih dulu. Urutannya ada di `services/ops/README.md`.

## 9. Rollback

| Bagian | Cara |
|---|---|
| Web | Promote deployment Vercel sebelumnya |
| Service | Redeploy image Railway sebelumnya |
| Database | Migrasi selalu maju dan kompatibel satu versi ke belakang. `ops` menjalankannya, jadi versi baru dimulai dengan `ops`. Aturan ini berlaku sejak rilis pertama: `0004_which_proposal.sql` belum memenuhinya, tetapi versi sebelumnya tidak pernah berjalan di staging atau production |
| Kontrak | Tidak bisa ditarik. Terbitkan factory baru, arahkan UI ke sana, distributor lama tetap dilayani |
