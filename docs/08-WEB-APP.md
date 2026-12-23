# 08 · Aplikasi web

Next.js App Router di `apps/web`. Semua teks di bawah yang berbahasa Inggris adalah **teks final**. Pakai apa adanya.

## 1. Prinsip

1. Halaman publik bisa dibaca penuh **tanpa dompet**.
2. Angka uang selalu disertai aset, dan nilai penuhnya bisa dilihat.
3. Setiap klaim tentang uang punya tautan ke transaksi atau tombol hitung ulang.
4. Keadaan kosong, memuat, gagal, dan terlambat dirancang, bukan dibiarkan.
5. Tidak ada angka karangan. Bila statistik belum ada, bagian itu tidak dirender.

## 2. Peta halaman

Semua rute dirender dinamis karena CSP memakai nonce. Yang di-cache adalah data (`fetch` dengan `revalidate`), bukan HTML.

| Rute | Nama | Data |
|---|---|---|
| `/` | Home | Server, cache 60 detik |
| `/explore` | Explore | Server, cache 10 detik, filter di URL |
| `/d/[address]` | Distributor | Server, lalu diperbarui di client |
| `/d/[address]/epochs/[id]` | Epoch | Server, verifikasi di client |
| `/claim` | Claim | Client. Dengan alamat di tautan, jawaban pertamanya dari server |
| `/create` | Create | Client |
| `/manage`, `/manage/[address]` | Manage | Client |
| `/verify` | Verify | Client |
| `/docs/[[...slug]]` | Docs | MDX |
| `/security` | Security | MDX + `/v1/config` + `/v1/status` |
| `/status` | Status | Client, tiap 15 detik. Jawaban pertamanya dari server |
| `/terms`, `/privacy` | Legal | MDX |
| `/launch` | Launch | Client, tiap 15 detik. Jawaban pertamanya dari server. Hanya `rehearsal` dan `staging`. Production 404 |

Navigasi atas: **Explore · Claim · Create · Docs** dan tombol dompet. Kaki halaman: Security, Status, Verify, API, GitHub, Terms, Privacy, dan alamat factory dengan tautan explorer.

Pengumuman dari `ops notice` tampil di atas kepala setiap halaman, dengan judul `Notice from Azara` dan waktunya. Halaman yang sudah terbuka menampilkannya dalam semenit (`16` D-116).

### Sebelum kontrak ada (`contractsReady = false`)

Situs staging sudah terbuka penuh pada akhir Run 1, sebelum kontrak ter-deploy. Perilakunya:

- Semua halaman bisa dibuka. Daftar memakai *empty state* biasa.
- `/create` bisa diisi sampai *Review*. Tombol terakhir nonaktif dengan teks `Contracts aren't live on this network yet.` Isian tidak hilang.
- `/claim` menerima alamat dan menampilkan keadaan kosong biasa.
- `/status` menampilkan `Waiting for contracts` untuk service terkait, bukan `down`.
- Begitu kontrak ada, halaman yang sedang terbuka menyesuaikan diri dalam 60 detik tanpa muat ulang.

Saat `siteOpen = false` (production), hanya halaman pembuka, Docs, Security, dan Legal yang terbuka. Rute lain diarahkan ke halaman pembuka.

## 3. Home

**Hero**
- Judul: `Revenue payouts anyone can recompute.`
- Subjudul: `Azara splits a project's revenue among its holders on Robinhood Chain. Two separate engines must agree on every payout before a claim can open.`
- Tombol utama: `Create a distributor`. Tombol kedua: `Check my payouts`.
- Visual: *Branch* (`09` §6) dari epoch terbuka terakhir. Bila belum ada epoch, tampilkan diagram cara kerja statis tanpa angka.

**How a payout happens** (urutan nyata, jadi diberi nomor)
Di bawah judulnya: `A distributor is the contract that holds a project's payout funds. Each payout round is called an epoch.` dengan tautan `The words used here` ke daftar istilah di Docs.
1. `Revenue arrives` / `Send ETH, WETH or USDG to the distributor's address. Any wallet or contract can fund it.` Nama asetnya diambil dari API.
2. `The period closes` / `Each holder's share is based on their average balance across the whole period, so buying just before the count doesn't help.`
3. `Two engines compute it` / `The publisher proposes a result. The attester rebuilds the inputs from its own data source and must reach the same one.`
4. `The issuer reviews` / `The project has a fixed time to stop a wrong payout. It can't change who gets paid in that epoch.`
5. `Recipients claim` / `Claim every payout in one transaction, or let someone else pay the gas for you.`

**Check it yourself**
`Every epoch publishes the exact file it was computed from. Your browser can download it, match its hash to the chain, and rebuild the result.` Tombol: `Open the verifier`.

**Live numbers** (hanya bila `epochsOpened > 0`): `Distributors`, `Epochs opened`, `Claimed` per aset. Tautan ke Explore: `See the distributors behind these numbers`.

**What the issuer can and can't do** (tabel dua kolom)

| Can | Can't |
|---|---|
| `Stop an epoch during its review period` | `Withdraw the payout asset` |
| `Schedule new rules, announced to everyone {roleDelay} ahead` | `Change rules without that delay` |
| `Schedule new operators, with the same delay` | `Pause or block claims that are open` |

Di bawahnya: `New rules can name other recipients, even the issuer itself. If an issuer replaces both operators, they control future payouts after the delay. Pending changes appear at the top of the distributor's page.`

## 4. Explore

Tabel di desktop, daftar di ponsel: nama atau alamat, aset, penerima (`Holders of {SYMBOL}` atau `Fixed list`), total diklaim, epoch terakhir, epoch berikutnya. Filter: aset. Urut: terbaru, terbanyak diklaim. Cari: alamat, nama, simbol token.

- Kosong: `No distributors yet.` / `The first one will appear here as soon as it's created.` / tombol `Create a distributor`
- Hasil cari kosong: `Nothing matches "{q}".` / `Search by name, token symbol or address.`

## 5. Halaman distributor

Urutan:
1. **Kepala:** nama, alamat dengan salin dan tautan explorer, `Name set by the issuer`, aset, situs. Tombol: `Copy funding address`, `Claim`.
2. **Peringatan perubahan** (bila ada): `New rules take effect {date}.` atau `New operators take effect {date}. After that, {publisher} and {attester} decide future payouts.` dengan tautan `See what changes` yang membuka perbandingan.
3. **Angka:** `Received`, `Paid out`, `Waiting to be claimed`, `Available for the next epoch`.
4. **Epoch berikutnya:** hitung mundur ke `periodEnd` dan pool sementara. Bila pool < minimum: `The pool is below this distributor's minimum of {min}. It will roll into the next period.`
5. **Policy** dalam kalimat, dibuat dari data: `Every week, holders of {SYMBOL} share the pool in proportion to their average balance. {n} addresses are excluded. Payouts under {minAmount} are skipped.` Dengan `Show excluded addresses` dan `View raw policy`.
6. **Epochs:** tabel dengan status, periode, pool, penerima, persentase diklaim.
7. **Funding:** riwayat dana masuk. Dana lewat splitter diberi label `Fixed {x}% share`.
8. **Splitters:** alamat, persentase, total diterima, total dikirim, tombol `Release` untuk siapa saja. Splitter yang dibuat bersama distributornya tampil lebih dulu. Yang lain ada di bagian `Created later` dengan peringatan, karena siapa pun bisa membuatnya. API memberi paling banyak 20.
9. **Who controls this:** issuer, publisher, attester, jeda, masa tinjau, jendela klaim, tautan sumber terverifikasi.

Progres indexing token: `Reading transfer history: {percent}%. The first epoch starts after this finishes.`

Epoch tertahan: `Epoch on hold` dengan alasan dari §13.

## 6. Halaman epoch

- Kepala: `Epoch {id}` dan status: `Proposed`, `In review`, `Open`, `Ended`, `Cancelled`, `Closed`, `Expired proposal`.
- **Garis waktu** dengan tautan transaksi: period closed → proposed → attested → claims open → claims end. Pembatalan: `Cancelled by the issuer`, `Cancelled by the attester: results didn't match`, dan seterusnya.
- **Branch** (`09` §6).
- **Recompute** (§7).
- **Payouts:** tabel dengan saldo rata-rata (atau persentase, pada daftar tetap), jumlah, status klaim, dan paginasi server. Pencarian alamat muncul bila penerimanya lebih dari satu halaman (25). Tombol `Download CSV`, yang juga memuat bobotnya.
- **Details:** root, hash ledger, jendela blok, policy, dust: `{dust} left over from rounding stays in the distributor.` Bila ada pembayaran minimum: `{dust} left over from rounding and from payouts below the minimum stays in the distributor.` Bila nol: `Nothing is left over.`

## 7. Recompute

Berjalan di Web Worker dengan `packages/protocol`. Browser membaca `root` dan `dataHash` **langsung dari chain lewat RPC publik**, bukan dari API Azara.

| Langkah | Teks |
|---|---|
| 1 | `Reading the epoch from the chain` |
| 2 | `Downloading the ledger ({size})` |
| 3 | `Matching its hash` |
| 4 | `Computing {n} payouts` |
| 5 | `Building the tree` |

- Cocok: `Match` / `Your browser reached the same root that is stored on chain.` Tampilkan kedua root, waktu hitung, dan `Download ledger`.
- Tidak cocok: `No match` / `Your browser reached a different root. Don't rely on this epoch, and report it.` dengan tautan issue berisi alamat, ID, dan kedua root.
- Ledger > 40 MB: `This ledger is {size}. Recompute it on a computer:` diikuti perintah CLI.
- Bila alamat pengguna diketahui: `Your share: {amount}. Your average balance was {avg} {SYMBOL}.`

`/verify` menerima: tautan epoch, alamat + ID, atau berkas ledger yang diunggah. Untuk berkas, tampilkan root dan hash hasil hitung lalu cocokkan ke chain bila ada.

## 8. Claim

1. Kolom alamat, atau `Connect wallet`. Hasil sama. Tautan `?address=` didukung.
2. Kelompok: `Ready to claim`, `Coming up`, `Claimed`, `Expired`.
3. `Claim all` memakai `Multicall3.aggregate3` dengan `allowFailure: true`, maks 40 klaim per transaksi. Bila lebih: `This takes {n} transactions.`
4. Sebelum tanda tangan: jumlah per aset, jumlah klaim, perkiraan gas. Mengklaim untuk alamat lain: `You pay the gas. The funds go to {address}.`
5. Setelah selesai: baca event `Claimed` dari receipt. Sebutkan yang gagal satu per satu.
6. Bila `claim` gagal karena penerima menolak dana: tawarkan `Claim to another address` (`claimTo`).

Keadaan:
- Tidak ada: `No payouts for this address yet.` / `Payouts appear here when an epoch that includes this address enters review.`
- Belum dibuka: `Opens {date}`
- Hampir habis (≤ 7 hari): `Claim by {date}. After that, it returns to the distributor's next pool.`

## 9. Create

Lima langkah dengan ringkasan yang selalu terlihat. Isian disimpan di `sessionStorage` sampai selesai.

1. **Payout asset** — `Which asset will recipients get?` ETH, WETH, USDG.
2. **Recipients** — `Who gets paid?`
   - `Token holders`: alamat token → preflight. Tampilkan pemegang besar yang berupa kontrak: `These contracts hold {SYMBOL}. Exclude the ones that shouldn't get paid, such as liquidity pools.` Tidak ada yang tercentang otomatis kecuali alamat burn umum.
   - `Fixed list`: tempel `address, share` per baris atau unggah CSV. Validasi per baris: `Line {n}: {reason}`.
3. **Schedule** — periode, mulai (bawaan: tengah malam UTC berikutnya), pool minimum, payout minimum, masa tinjau, jendela klaim. Sebelahnya kalimat hasil: `First epoch closes {date}, then opens for claims around {date}.`
4. **Fixed share** (opsional) — `Route revenue through a splitter?` Persentase dan penerima sisanya. `This percentage can never change. Only {asset} is shared. Other tokens belong to the beneficiary.`
5. **Review** — policy dalam kalimat, tabel nilai, pemilik, alamat operator, kuasa issuer. Kotak centang wajib: `I understand that the payout asset can't be withdrawn once it's in the distributor.` dan `I'm responsible for making sure this payout program is lawful where I operate.` Tombol: `Create distributor`.

Setelah berhasil: alamat pendanaan dengan QR, tombol `Send first funds`, tautan halaman publik, dan penyuntingan profil.

Validasi: masa tinjau < periode; pemilik bukan alamat nol; peringatan bila pemilik adalah EOA: `Consider a multisig. Whoever holds this key can stop epochs and schedule changes.`

## 10. Manage

Daftar distributor milik dompet. Halaman detail:
- `Stop this epoch` dengan konfirmasi: `This cancels epoch {id}. Its {total} returns to the pool. You can propose it again later.`
- `Propose again` setelah pembatalan sendiri.
- `Schedule new rules`: editor policy yang sama dengan wizard, dengan perbandingan lama dan baru: `Takes effect for the first period that starts after {date}.` Di bawahnya: aturan baru mulai setelah sebuah epoch menutup semua periode sebelumnya, dan dana yang masuk sebelum epoch itu masih dibagi menurut aturan lama, paling banyak sebesar batas satu epoch. Yang melebihinya dibagi menurut aturan baru.
- `Schedule new operators`, di bagian `Advanced`: `Azara's engines stop serving this distributor after the change.`
- `Transfer ownership` dua langkah.
- `Upload policy file`, hanya selama aturan di balik hash di kontrak belum diterbitkan: `The JSON file with exactly the rules that the contract has the hash of. Everyone can read them afterwards.` Browser mencocokkan hash sebelum file dikirim.
- `Edit profile`.
- `Return other tokens`: `rescue` untuk token selain aset payout.

## 11. Docs

Halaman: *Overview*, *How shares are calculated* (rumus dengan contoh vektor V2 berlabel `Worked example`), *Lifecycle of an epoch*, *Roles and limits*, *Fund from a contract or launchpad*, *Recompute from the command line*, *Claim without this website*, *API*, *Contracts and addresses*, *FAQ*.

*Fund from a contract or launchpad* harus menyatakan: `A distributor can only receive. If a source needs its recipient to call a claim function, use a wallet you control and forward the funds.` Nama launchpad tertentu hanya ditulis setelah agent membuktikan alurnya di chain, lengkap dengan tautan transaksinya.

*Claim without this website*: memakai ledger, CLI, dan `claim` di Blockscout.

FAQ mencakup: siapa menjalankan operator, apa yang terjadi bila Azara berhenti beroperasi (`Funds stay in each distributor. The issuer can schedule new operators, which take over after the delay.`), kenapa jatah berbeda dari saldo saat ini, apa itu dust.

## 12. Security

Isi wajib, semuanya fakta:
1. `Who can do what` — tabel `03` §2 dalam bahasa Inggris.
2. `What has to go wrong` — `A wrong payout opens only if both operators sign it and the issuer misses it during review. That takes two stolen keys, or the same mistake in both engines.`
3. `How each result is checked` — dua mesin, teks tingkat dari `verdict.json`, tabel properti `proved` atau `tested`.
4. `What we rely on` — sequencer, RPC, aset ERC-20 yang bisa dibekukan penerbitnya, dan kode kontrak itu sendiri.
5. `Limits` — batas pool per epoch yang berlaku saat ini.
6. `Contracts` — alamat, tautan sumber terverifikasi, tautan repo.
7. `Report a vulnerability` — GitHub private vulnerability reporting.

Jangan menulis kata audit di halaman ini, baik mengklaim maupun menyangkal.

## 13. Galat dan alasan

Bagian *Launch* ada di §16.

| Kode | Teks |
|---|---|
| Dompet: ditolak | `You declined the request. Nothing was sent.` |
| Dompet: jaringan salah | `Switch to Robinhood Chain to continue.` + tombol `Switch network` |
| Saldo gas kurang | `You need about {amount} ETH for gas.` |
| `AlreadyClaimed` | `This payout was already claimed.` + tautan transaksi |
| `WrongStatus` | `This epoch isn't open for claims.` |
| `InvalidProof` | `This payout doesn't match the epoch. Refresh the page and try again.` |
| `TransferFailed` | `The receiving address rejected the transfer. Claim to another address instead.` |
| `TOKEN_NOT_ELIGIBLE` · `NOT_ERC20` | `This address isn't an ERC-20 token.` |
| · `CAPACITY` | `This token has more transfers than one epoch can hold.` |
| · `BALANCES_DONT_RECONCILE` | `This token changes balances without transfer events, so shares can't be computed.` |
| `held: POLICY_UNKNOWN` | `The rules for this period haven't been published. The issuer needs to upload the policy file.` |
| `held: POLICY_MISMATCH` | `The rules for this period name a different asset or network than this distributor, so it can't be computed. The issuer can schedule other operators to settle it.` |
| `held: RECONCILIATION_FAILED` | `Balances computed from transfers don't match the token contract. The payout is on hold.` |
| `held: ATTESTER_REJECTED` | `The two engines didn't agree, so nothing was paid. The pool is still in the distributor.` |
| `held: CANCELLED_BY_ISSUER` | `The issuer stopped this epoch.` |
| `held: CAPACITY_EXCEEDED` | `This period has more transfers than one epoch can hold.` |
| Berkas policy: belum dipilih | `Choose the file first.` |
| · bukan policy | `This file doesn't hold the rules of a distributor.` |
| · hash lain | `This file holds other rules. Their hash isn't the one in the contract.` |
| API mati | `We can't load this right now. Your funds aren't affected.` + `Try again` |
| Tidak ditemukan | `We couldn't find that page.` + tautan Explore |

Galat tak dikenal: `Something went wrong. Reference: {requestId}`.

## 14. Dompet

- wagmi 3, konektor `injected` dengan penemuan EIP-6963. Konektor WalletConnect hanya aktif bila `NEXT_PUBLIC_WC_PROJECT_ID` ada.
- Modal menampilkan dompet yang ditemukan. Tidak ada: `No wallet found.` / `Install a wallet extension, or open this page in your wallet's browser.` + `Copy link`.
- Chain dari `NEXT_PUBLIC_CHAIN_ID`. Tambah jaringan lewat `wallet_addEthereumChain` bila perlu.
- Setiap transaksi: simulasi → `Confirm in your wallet` → `Sending` → `Confirmed`. Tautan explorer sejak hash didapat.

## 15. Kualitas

| Aspek | Target |
|---|---|
| Lighthouse ponsel, halaman publik | Performance ≥ 90, Accessibility 100, Best Practices ≥ 95, SEO ≥ 95 |
| LCP / INP / CLS | ≤ 2,5 dtk / ≤ 200 ms / ≤ 0,1 |
| JS awal halaman publik | ≤ 180 KB gzip. `/create` dan `/manage`, tempat issuer bekerja, ≤ 250 KB (`16` D-109). wagmi dimuat saat diperlukan |
| Lebar layar | 360 px sampai 1920 px tanpa gulir samping |
| Peramban | Dua versi terakhir Chrome, Safari, Firefox, Edge |

SEO: metadata per halaman, `sitemap.xml`, `robots.txt`, gambar OG dinamis dari data chain. `azara-staging` memakai `noindex`.

CSP ketat dengan nonce lewat `proxy.ts`, `worker-src 'self' blob:`, `connect-src` hanya API, RPC, dan WalletConnect bila aktif. `frame-ancestors 'none'`. Tidak ada pelacak pihak ketiga.

## 16. Launch (`/launch`)

Halaman untuk pemilik. Tidak ada di navigasi, memakai `noindex`. Isinya dari `GET /v1/launch`.

1. **Langkah berikutnya**, satu kalimat besar sesuai keadaan:
   - Menunggu saldo testnet: `Send {amount} testnet ETH to deploy the contracts.` Alamat besar dengan salin dan QR, nama jaringan, chain ID, saldo saat ini, tautan faucet.
   - Berjalan: `Deploying and testing. Nothing to do.`
   - Masa 72 jam: `Watching the test network. {hours} hours left.`
   - Gerbang gagal: `{n} checks didn't pass.` dengan daftarnya.
   - Gerbang lulus: `Ready for mainnet. Sending {amount} ETH to this address starts the mainnet deployment.` Beserta alamat, peringatan `This uses real funds.`, dan batas nilai per epoch.
   - `needs_agent`: teks di `15` §5.
   - Selesai: `Azara is live.` dengan tautan situs production.
2. **Langkah** T1–T8 dan M1–M6: status, waktu, transaksi, alasan bila gagal.
3. **Gerbang mainnet**: setiap butir `12` §7 dengan hasilnya.

Halaman ini tidak punya tombol yang mengubah apa pun. Satu-satunya pemicu adalah saldo masuk.

## 17. Dokumen hukum

`/terms` dan `/privacy` ditulis lengkap dalam bahasa Inggris sederhana, tanpa bagian kosong atau tanda isian.

- **Terms** memuat: apa yang dilakukan Azara; issuer bertanggung jawab atas programnya dan kepatuhan hukumnya; Azara tidak memegang dana dan tidak bisa membalik transaksi; risiko kode kontrak, jaringan, dan aset; larangan pemakaian yang melanggar hukum; layanan bisa berubah atau berhenti; cara menghubungi lewat GitHub. Jangan mengarang nama badan hukum, alamat kantor, atau yurisdiksi.
- **Privacy** memuat hal yang benar-benar terjadi: alamat dompet dan transaksi bersifat publik; log server menyimpan IP dan permintaan selama masa simpan penyedia hosting; profil issuer yang dikirim sendiri; tidak ada pelacak atau penjualan data; penyedia yang dipakai (Vercel, Railway, RPC).

Tulis di `KNOWN_LIMITS.md` bahwa kedua dokumen perlu dibaca ahli hukum sebelum promosi luas.
