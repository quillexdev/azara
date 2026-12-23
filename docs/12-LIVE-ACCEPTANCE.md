# 12 · Pengujian

Tidak ada pengujian lokal dan tidak ada CI. Semua berjalan di Railway terhadap sistem yang sudah ter-deploy.

## 1. Tiga lapis

| Lapis | Tempat | Kapan | Isi |
|---|---|---|---|
| Cepat | `workbench` | Setiap modul | Tipe, lint, unit, `forge test`, kesamaan mesin |
| **Gladi penuh** | `rehearsal` | S9–S11 di Run 1 | Semua suite di bawah, terhadap service, database, dan web sungguhan dengan chain privat |
| Chain asli | `staging`, lalu `production` | Autopilot | Suite yang sama, ditambah hal yang hanya ada di chain asli |

Yang **tidak** bisa dibuktikan di `rehearsal` dan baru teruji di testnet: perilaku RPC sungguhan, tag `safe`, biaya data L1, verifikasi explorer, dan WETH asli. Tulis daftar ini di `KNOWN_LIMITS.md` saat Run 1 selesai.

| Suite | `rehearsal` | `staging` | `production` |
|---|:-:|:-:|:-:|
| `contracts`, `engine` | ✓ | | |
| `pre-contract` (§4) | ✓ bagian dari `all` | ✓ sebelum kontrak | ✓ sebelum kontrak |
| `chain` (§2) | ✓ | ✓ | |
| `faults` (§3) | ✓ | | |
| `api` | ✓ | ✓ | baca saja |
| `web` (§5) | ✓ | ✓ | W1–W3, W8, W11, W15, W16 |
| `content` (§6) | ✓ | ✓ | ✓ |
| `canary` (§7) | ✓ latihan | ✓ latihan | ✓ |

`rehearsal-reset` mengosongkan chain dan database, lalu memulai dari Treasury tanpa saldo. Suite `all` menjalankan autopilot dari keadaan itu, mengirim saldo setelah 60 detik seperti yang akan dilakukan pemilik, lalu semua suite. Harus lulus **3× berturut-turut**.

Alur `web` yang gagal dimainkan sekali lagi, dan W15 serta W16 mengulang halaman yang gagal. Yang lulus pada kali kedua tetap dihitung lulus, tetapi hasilnya menyebut `repeatedAfter` dengan alasan pertama, juga di hasil `all` dan di laporan gladi. Alasan yang sama di dua putaran adalah cacat, bukan kebetulan.

Dua keadaan hanya bisa dibuat dengan API tiruan (W14, W15). Keduanya diperiksa di `workbench` pada commit rilis: `apps/web/test/flows/wallet-pages.mjs` skenario `down`, dan `texts-and-reports.mjs` skenario `closed`.

## 2. Skenario chain

Periode 60 detik di `rehearsal`, 600 detik di `staging`.

| ID | Skenario | Lulus bila |
|---|---|---|
| C1 | Buat distributor ETH, `fixed-split`, 5 penerima | Event dan API cocok |
| C2 | Danai lewat transfer biasa dan lewat kontrak yang memakai `transfer` (2.300 gas) | Keduanya diterima, `Funded` tercatat |
| C3 | Epoch otomatis penuh: propose → attest → review → open | Tanpa campur tangan. Diusulkan ≤ 3 menit setelah blok aman |
| C4 | Klaim sendiri, klaim untuk orang lain, `Claim all` 5 epoch lewat Multicall3 | Saldo penerima naik tepat sesuai `amount` |
| C5 | `holders-twab` atas token uji, 25 dompet, transfer acak selama jendela | Jatah sama dengan perhitungan `ops` yang ditulis terpisah |
| C6 | Dompet membeli besar beberapa detik sebelum periode berakhir (3 di `rehearsal`, 10 di `staging`) | Jatahnya mendekati nol dan persis sesuai rumus. Pembelian yang masuk lebih dari seperdua puluh periode sebelum akhir, atau sesudah akhir, menggagalkan skenario, dan suite diulang dengan distributor baru |
| C7 | Pengecualian pool dan burn, serta distributor yang memegang token yang sama | Semuanya tidak ada di pohon |
| C8 | Issuer membatalkan saat review, lalu *Propose again* | Periode sama, ID baru, klaim berhasil |
| C9 | Pool di bawah minimum | Tidak ada epoch, periode bergabung |
| C10 | Jendela klaim habis → `close` | Sisa masuk epoch berikutnya |
| C11 | Jadwalkan policy baru | Berlaku tepat pada periode yang benar |
| C12 | Jadwalkan operator baru, lalu terapkan | Service Azara berhenti melayani, UI menyebutnya |
| C13 | Distributor ERC-20 6 desimal | Pembulatan benar, dust benar |
| C14 | Splitter 30%: terima, `release`, `withdraw` | Persentase tepat, dibulatkan ke atas untuk distributor |
| C15 | Penerima kontrak yang menolak ETH | `claim` gagal rapi, `claimTo` berhasil |
| C16 | Pool di atas batas `13` §5 | Dipotong sesuai batas, sisanya ikut epoch berikutnya |
| C17 | Hanya chain asli: factory, 2 distributor, 1 splitter terverifikasi di explorer | Sumber tampil |

Distributor yang dibuat suite di `staging` hanya terlihat selama suite berjalan. Setelah itu alamatnya masuk `settings.hidden_distributors`, termasuk tiga distributor masa pengamatan 72 jam, sehingga Explore dan statistik publik tidak berisi data uji. Yang tertinggal dari suite yang terhenti di tengah disembunyikan suite berikutnya, karena pemiliknya dompet uji. W13 menyembunyikan distributornya sendiri sebelum menyerahkannya ke pemilik lain.

## 3. Uji gangguan (`rehearsal`)

| ID | Gangguan | Lulus bila |
|---|---|---|
| F1 | Publisher uji mengusulkan root salah. Memakai distributor resmi yang publisher-nya diganti ke kunci milik `ops`, dengan attester milik service (`16` D-44) | Attester membatalkan setelah dua pemeriksaan, alarm muncul, tidak ada dana keluar |
| F2 | Ledger diubah satu byte di database | Attester menolak pada A2, browser menampilkan `No match` |
| F3 | RPC A mati | Beralih ke cadangan, tidak ada transaksi ganda |
| F4 | RPC B mati | Attester diam, tidak menyetujui apa pun |
| F5 | Publisher dimatikan tepat setelah mengirim transaksi | Setelah hidup lagi, tidak mengirim dua kali |
| F6 | Database dipulihkan dari backup | Sistem mengejar dari chain, hasil sama |
| F7 | Database `public` dibangun ulang dari nol | Data yang sama kembali |
| F8 | Token yang mengubah saldo tanpa event | `RECONCILIATION_FAILED`, tidak ada epoch |
| F9 | Dua replika publisher menyala | Hanya satu yang bekerja |
| F10 | Autopilot dimatikan di setiap langkah T1–T8 lalu dinyalakan lagi | Lanjut dari langkah itu, tanpa kontrak atau transaksi ganda |

## 4. Suite `pre-contract` (staging dan production, akhir Run 1)

- Semua service `ready`, tabel `heartbeats` segar, status `awaiting_contracts`.
- `/v1/config` menampilkan alamat factory yang dihitung, dan alamat itu belum punya kode.
- `deployments/<chainId>.json` di repo memuat situs, API, dompet, dan kontrak yang sama dengan yang dipakai service.
- RPC A dan B memberi chain ID yang benar dan blok yang maju.
- Staging: semua halaman terbuka, `/create` bisa diisi sampai langkah *Review*, dan tombol terakhir nonaktif dengan alasan yang benar (`08` §2).
- `/launch` menampilkan alamat Treasury, jumlah, dan status. Alamatnya diturunkan ulang dari kunci di `ops` dan harus sama.
- Production: halaman pembuka tampil. Dengan cookie pratinjau, yang membuka situs sebelum waktunya (`08` §2), `/launch` menjawab 404, karena halaman itu tidak ada di production.
- Backup dibuat dan bisa dibaca.

Bila kontrak ini menggantikan yang lama (`OLDER_FACTORIES`), service sudah bekerja untuk yang lama: statusnya `working`, `/v1/distributors` boleh berisi, dan situs production yang sudah terbuka tetap terbuka (`16` D-107, D-108). Yang lain sama.

## 5. Web (Playwright terhadap URL Vercel)

Dompet uji: skrip awal mendaftarkan penyedia EIP-6963 yang ditandatangani kunci uji di `ops`. Kode ini hanya ada di suite, tidak di aplikasi.

| ID | Alur |
|---|---|
| W1 | Home tampil tanpa dompet, tanpa galat konsol |
| W2 | Statistik di Home sama dengan pembacaan chain langsung |
| W3 | Explore: cari, filter, kosong |
| W4 | Wizard daftar tetap sampai transaksi |
| W5 | Wizard pemegang token dengan preflight dan pengecualian |
| W6 | Validasi wizard: setiap aturan `08` §9 |
| W7 | Halaman distributor: semua status epoch |
| W8 | Claim lewat alamat tempel dan lewat dompet |
| W9 | Claim all, termasuk satu yang gagal |
| W10 | Tanda tangan ditolak dan jaringan salah |
| W11 | Recompute cocok, dan root dibaca dari RPC, bukan API |
| W12 | Recompute dengan ledger rusak menampilkan `No match` |
| W13 | Manage: batal, usul ulang, jadwal policy, operator, profil |
| W14 | API mati bagi peramban: keadaan galat yang benar, sementara klaim, pembuatan, dan pembatalan tetap bekerja. API yang mati bagi server web diuji dengan API tiruan: `apps/web/test/flows/wallet-pages.mjs`, skenario `down` |
| W15 | axe: 0 pelanggaran serius di semua halaman, tema terang dan gelap. Halaman pembuka production diperiksa PRE7 (§4) dan `apps/web/test/flows/texts-and-reports.mjs`, skenario `closed` |
| W16 | Lebar 360, 768, 1280, 1920: tidak ada gulir samping. Simpan tangkapan layar dan **lihat satu per satu** |
| W17 | Navigasi papan tik untuk claim dan wizard |
| W18 | Lighthouse memenuhi `08` §15 |

## 6. Pemeriksaan isi

- Pindai semua halaman staging dan production: tidak ada `lorem`, `dummy`, `TODO`, `not audited`, `unaudited`, `audited`, `beta`, `trustless`, `guaranteed`. Kata `demo`, `sample`, dan `100%` ditinjau satu per satu, karena bisa muncul wajar.
- Production tidak memuat `testnet`, `46630`, atau alamat aset uji.
- Tidak ada teks non-Inggris.
- Bundel JS tidak memuat kunci atau URL RPC berisi API key.
- Semua tautan internal dan eksternal hidup.

## 7. Gerbang mainnet dan canary

**Gerbang.** `gate-mainnet` (langkah T8) menulis hasil yang ditampilkan di `/launch`. Hanya lulus bila semua benar, untuk commit yang sama dengan production:

- [ ] Semua suite `rehearsal` lulus 3× berturut-turut (dari Run 1)
- [ ] `chain`, `api`, `web`, `content` lulus di staging
- [ ] Slither, cakupan ≥ 98%, dan 15 mutasi lulus (S3)
- [ ] Putaran tinjauan S11 terakhir tanpa temuan baru
- [ ] Staging berjalan **72 jam** tanpa epoch tertahan yang tidak disengaja dan tanpa selisih `drift-check`
- [ ] Production: `ATTESTER_RPC_INDEPENDENT=true` dan kedua RPC lulus uji ulang
- [ ] Backup berhasil dipulihkan (F6)
- [ ] ETH, WETH, USDG mainnet dicocokkan lewat RPC
- [ ] Batas nilai `13` §5 aktif di publisher dan attester production

Satu butir gagal berarti alamat mainnet tidak ditampilkan dan tidak ada deploy.

**Canary.** Dijalankan autopilot setelah factory `4663` siap:

1. Buat satu distributor `fixed-split` milik Treasury dengan 3 dompet canary, periode 1 hari, `startAt` = kemarin, masa tinjau 12 jam, nilai kecil dari `estimate-funding`.
2. Tunggu alur penuh berjalan sendiri.
3. Klaim ketiganya lewat UI production dengan Playwright. Situs yang masih tertutup bisa dibuka suite lewat cookie bertanda tangan `ops`. Orang lain juga boleh mengisi distributor ini atau mengklaim untuk salah satu dompet. Itu tidak menghentikan peluncuran, dan `/launch` menyebut berapa yang diklaim lewat UI (`16` D-104). Bila masa klaim habis sebelum ketiganya diklaim dan sisanya di bawah `minPool`, tidak akan ada epoch lagi di sana, jadi canary dimulai lagi dengan distributor lain bernilai sama. Di production hanya sekali, dan hanya bila Treasury mampu membayar semuanya. Bila tidak, M5 menjadi `needs_agent`, dan pesannya menyebut jumlah ETH yang kurang.
4. Recompute harus `Match`.
5. Alamatnya masuk daftar tersembunyi supaya tidak tampil di direktori dan statistik.
6. `site_open = true`, lalu jalankan suite production dari tabel §1.
