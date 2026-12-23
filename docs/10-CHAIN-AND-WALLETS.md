# 10 · Chain dan dompet

## 1. Jaringan

| | Production | Staging |
|---|---|---|
| Nama | Robinhood Chain | Robinhood Chain Testnet |
| Chain ID | `4663` | `46630` |
| RPC publik | `https://rpc.mainnet.chain.robinhood.com` | `https://rpc.testnet.chain.robinhood.com` |
| Explorer | `https://robinhoodchain.blockscout.com` | `https://explorer.testnet.chain.robinhood.com` |
| API verifikasi | `https://robinhoodchain.blockscout.com/api/` | `https://explorer.testnet.chain.robinhood.com/api/` |
| Gas | ETH | ETH (testnet) |
| Faucet | n/a | `https://faucet.testnet.chain.robinhood.com` |
| Definisi viem | `robinhood` | `robinhoodTestnet` |
| Multicall3 | `0xcA11bde05977b3631167028862bE2a173976CA11` | Sama |
| WETH | `0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73` | `0x7943e237c7F95DA44E0301572D358911207852Fa` |
| USDG (6 desimal) | `0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168` | Tidak ditemukan alamat resmi. Lihat §2 |

**Wajib sebelum dipakai:** cocokkan `eth_chainId`, `eth_getCode` tidak kosong, serta `symbol()` dan `decimals()` untuk setiap alamat. Simpan hasilnya di `reports/run-1/S1.md`.

## 2. Aset uji di staging

Bila USDG testnet resmi tidak ada, agent mendeploy `StagingUSD` (ERC-20, 6 desimal, mint oleh dompet uji) dan `StagingToken` (18 desimal) **hanya di 46630**. Source-nya di `contracts/test/mocks`. Keduanya tidak boleh muncul di konfigurasi production. Tambahkan pemeriksaan saat API mulai: chain `4663` menolak alamat mock.

## 3. Perilaku chain yang memengaruhi kode

| Fakta | Akibat |
|---|---|
| Blok kira-kira tiap 100 ms | Jutaan blok per minggu. Simpan nomor blok sebagai `bigint` |
| `block.number` di kontrak = perkiraan blok **L1** | Kontrak memakai `block.timestamp`. Blok L2 didapat dari RPC atau `ArbSys(0x64).arbBlockNumber()` |
| Biaya = gas L2 + biaya data L1 | Selalu pakai `eth_estimateGas`, jangan angka tetap |
| Tag `safe` tertinggal beberapa menit | Dipakai untuk memastikan data periode sudah tetap |
| Urutan transaksi sesuai kedatangan | Biaya lebih tinggi tidak mempercepat |
| RPC publik dibatasi dan tidak disarankan untuk produksi | Sediakan cadangan dan penyedia sendiri |
| Batas `eth_getLogs` beda jauh antar-penyedia | Rentang adaptif (`06` §4) |
| State lama ditolak RPC publik | Baca `available()` dan `balanceOf` di blok terbaru |

## 4. RPC

- `RPC_URLS_A` (api, indexer, publisher) dan `RPC_URLS_B` (attester): daftar URL dipisah koma, dipakai lewat `fallback` viem. RPC yang membiarkan sebuah permintaan kehabisan waktu tidak dipakai selama semenit, asalkan ada yang lain. RPC yang belum menjawab saat service mulai harus menyebut chain ID yang benar dulu sebelum dipakai (`16` D-114). `RPC_URL_PRIMARY` dan `RPC_URL_SECONDARY` dari `owner.env` menjadi yang pertama di daftar masing-masing.
- Calon tanpa API key untuk mainnet: RPC resmi dan `https://rpc.ordofi.network` (bawaan viem). Penyedia yang disarankan dokumentasi resmi adalah Alchemy, dan yang lain mencakup Chainstack, QuickNode, dan dRPC. Semuanya butuh akun pemilik.
- **S1:** ukur tiap calon dengan `ops preflight-rpc`: `getLogs` 1.000, 10.000, 100.000 blok; log berumur 30 hari; tag `safe`; `eth_call` di blok 1 jam lalu; 5 permintaan per detik selama 60 detik. Tulis tabelnya di `reports/run-1/S1.md`.
- Bila tidak ada RPC B independen yang memadai untuk mainnet, **jangan bertanya dan jangan berhenti**. Siapkan production seperti biasa. Butir RPC di gerbang mainnet akan gagal, dan `/launch` menampilkan: `Mainnet needs a second RPC from another provider. Put its address into owner.env as RPC_URL_SECONDARY.`
- Browser memakai RPC publik (`NEXT_PUBLIC_RPC_URL`), tidak pernah URL yang berisi API key.

## 5. Dompet

| Dompet | Per lingkungan | Dipakai oleh | Kuasa |
|---|:-:|---|---|
| **Treasury/Deployer** | 1 | `ops` | Deploy, mendanai publisher dan attester. Tidak punya kuasa atas kontrak setelah deploy |
| **Publisher** | 1 | `publisher` | `propose`, `cancel`, `close` |
| **Attester** | 1 | `attester` | `attest`, `cancel` |
| Dompet uji | Rehearsal dan staging: 25 dari satu mnemonic. Production: 3 untuk canary | `ops` | Tidak ada |

Treasury harus **baru dan belum pernah mengirim transaksi**, karena alamat factory bergantung pada nonce 0 (`11` §6).

**Pembuatan.** Skrip `services/ops/scripts/create-wallets.mjs`, dijalankan sekali per lingkungan di komputer kerja:

1. Buat kunci dengan `generatePrivateKey()` dari viem. Viem dipasang di folder kerja terpisah yang sudah dibuat: `pnpm --dir .run/wallets --ignore-workspace add --save-exact viem@2.58.14`. Skrip menolak bila satu saja paket di folder itu tidak ada di `pnpm-lock.yaml` repo dengan versi dan checksum yang sama, dan mencetak perintah yang memperbaikinya.
2. Kirim setiap kunci lewat **stdin** ke `railway variable set <NAME> --stdin --service <svc> --environment <env> --skip-deploys`. Kunci publisher hanya ada di service `publisher`, attester hanya di `attester`.
3. Tulis cadangan terenkripsi (scrypt + AES-256-GCM) ke `.secrets/<env>.wallets.enc`, dan kata sandi acaknya ke `.secrets/<env>.password.txt`. Folder `.secrets/` diabaikan git.
4. Cetak **alamat saja**, termasuk alamat factory, `StagingUSD`, dan `StagingToken` yang dihitung dari nonce 0, 1, dan 2. Setelah semuanya berhasil, daftar yang sama ditulis ke `.run/<env>.wallets.txt`, yang dibaca `set-environment.mjs`.
5. Menolak berjalan bila variabelnya sudah ada. `--rotate` mengganti semua dompet. `--rotate-treasury` hanya mengganti Treasury, untuk factory berikutnya: publisher dan attester diambil dari cadangan dan tetap sama, karena distributor yang sudah ada menyebut mereka. Cadangan lama tidak pernah dihapus.

Pesan penutup Run 1 meminta pemilik memindahkan kedua berkas ke tempat penyimpanan terpisah lalu menghapusnya dari komputer kerja. Tanpa cadangan ini, sisa ETH operasional hilang bila project Railway terhapus. Dana di distributor tidak terpengaruh, karena issuer bisa menjadwalkan operator baru.

## 6. Pendanaan

Pemilik hanya mengirim ke **satu alamat Treasury** per lingkungan. `ops` membagikannya.

**Menghitung jumlah.** `ops estimate-funding` memakai gas yang benar-benar terukur di `rehearsal`, ditambah biaya data L1 dari `eth_estimateGas` di jaringan tujuan, dikali `eth_gasPrice` saat itu. Angkanya diperbarui tiap jam sampai saldo masuk, dibulatkan ke atas, dan ditampilkan di `/launch`:

```
kebutuhan = 3 × (deploy factory + acceptance penuh)
          + 90 hari × perkiraan (propose + attest + close + release) × 20 distributor
          + nilai canary
```

**Permintaan ke pemilik** hanya lewat halaman `/launch` dan pesan penutup (`15` §8). Halaman itu merinci: deploy, pengujian, cadangan operasional 90 hari. Autopilot memeriksa saldo tiap 60 detik dan lanjut sendiri. Agent tidak memakai faucet.

Bila saldo masuk kurang dari kebutuhan, `/launch` menampilkan kekurangannya. Bila lebih, kelebihannya tetap menjadi cadangan gas.

**Batas transfer internal:** maksimal kebutuhan 30 hari per dompet operator, untuk saldonya dan juga untuk semua yang dikirim ke sana dalam tujuh hari. `gas-watch` menghitung kebutuhan dari harga gas terendah selama tiga jam terakhir, supaya lonjakan singkat tidak memindahkan cadangan Treasury ke dompet operator. Di luar itu Treasury hanya mengirim ke dompet uji atau canary lingkungannya dan ke distributor miliknya sendiri. `ops` menolak menandatangani transfer lain.
