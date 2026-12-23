# 13 · Keamanan

## 1. Yang dilindungi

1. Dana di distributor dan splitter.
2. Kebenaran jatah setiap penerima.
3. Kunci publisher, attester, dan treasury.
4. Kejujuran informasi di web.

## 2. Ancaman dan penahan

| Ancaman | Penahan | Sisa risiko |
|---|---|---|
| Kunci publisher bocor | Attester menolak hasil yang tidak bisa ia hitung ulang. Usulan dan pembatalan tanpa catatan publisher memberi alarm | Gangguan: epoch palsu dan pembatalan berulang sampai issuer mengganti operator |
| Kunci attester bocor | Tidak bisa mengusulkan. Persetujuan dan pembatalan tanpa catatan attester memberi alarm | Gangguan: pembatalan berulang |
| Siapa pun yang bisa membatalkan (issuer, atau pencuri satu kunci operator) menunda payout | Periode yang batal tidak bisa dilewati, hanya dibayar belakangan | Satu epoch lalu mencakup seluruh waktunya, jadi pemegang yang sudah menjual mendapat lebih sedikit daripada dari epoch yang dibatalkan |
| **Kedua** kunci bocor | Masa tinjau, alarm, issuer bisa membatalkan | Dana hilang bila tidak ada yang bereaksi selama masa tinjau |
| Issuer berniat buruk | Tidak ada tarik dana. Perubahan peran dan policy tertunda 7 hari dan terlihat publik | Setelah jeda, issuer bisa mengarahkan dana yang belum dialokasikan: lewat operatornya sendiri, atau lewat policy yang hanya membayar alamatnya sendiri. Policy seperti itu tetap dijalankan operator Azara |
| Issuer mengubah policy untuk periode yang sudah berjalan | Policy yang diumumkan berlaku mulai periode pertamanya. Ia tidak bisa ditarik atau diganti lagi setelah epoch sebelumnya tidak bisa dibatalkan | Selama epoch itu masih ditinjau, issuer bisa membatalkannya dan menarik policy barunya. Kedua periode lalu dibayar menurut policy lama. Di chain hanya ada hash: selama teksnya belum diterbitkan, tidak ada yang tahu isinya, dan tidak ada epoch menurut policy itu |
| Bug di satu mesin | Dua implementasi harus menghasilkan root sama | Bug yang sama di keduanya |
| Bug di pembaca log bersama | Rekonsiliasi dengan `totalSupply` dan `balanceOf` | Token yang berbohong konsisten |
| RPC berbohong | Dua penyedia berbeda | Keduanya salah dengan cara sama |
| Reorg atau penundaan sequencer | Hanya memakai blok aman | |
| Manipulasi saldo sesaat | Rata-rata waktu sepanjang periode | Pemegang besar sepanjang periode memang mendapat lebih banyak |
| Reentrancy, transfer gagal | `nonReentrant`, efek sebelum interaksi, `claimTo` | |
| Aset ERC-20 dibekukan penerbit | Klaim akun itu gagal, akun lain tidak terpengaruh | Bila alamat distributor dibekukan, semua klaim aset itu berhenti. Splitter menyimpan bagiannya dan tetap membayar beneficiary. Bila penerbit menghentikan seluruh token, tidak ada yang bisa mengklaim, sementara jendela klaim terus berjalan |
| Proof dipakai di tempat lain | Chain, distributor, dan epoch ada di daun | |
| Situs dipalsukan | Alamat kontrak dan domain di repo, tautan explorer | Phishing tetap mungkin |
| Nama distributor meniru proyek lain | Alamat selalu tampil di samping nama. Di halaman distributor juga label "Name set by the issuer" | |
| Rantai pasok npm | Versi dikunci, lockfile, `pnpm` dengan skrip instalasi dimatikan kecuali daftar izin, usia rilis minimum 3 hari. Paket pembuat dompet (`10` §5) harus sama dengan yang ada di lockfile | |
| XSS | React, CSP nonce, tanpa HTML dari pengguna | |
| Rattle sendiri | Tidak pernah penentu tunggal. Verdict diperiksa, hash biner dikunci | |

## 3. Aturan kunci

- Satu kunci hanya ada di satu service. Tidak ada kunci di Vercel.
- Publisher dan attester tidak pernah berada di proses, container, atau role database yang sama.
- Treasury tidak punya kuasa atas factory atau distributor orang lain setelah deploy. Ia hanya pemilik distributor pembayaran pertamanya sendiri (`12` §7), seperti issuer mana pun.
- Saldo operator dibatasi kebutuhan 30 hari, dan dalam seminggu Treasury mengirim paling banyak sejumlah itu ke satu operator. Tanpa batas kedua, pencuri kunci yang terus mengosongkan dompetnya mendapat seluruh isi Treasury.
- Rotasi kunci operator membutuhkan factory baru untuk distributor baru. Distributor lama dialihkan oleh issuer masing-masing lewat *Schedule new operators*. UI menampilkan ajakan itu bila alamat operator sudah masuk daftar pensiun.
- Bila kunci publisher dan attester bocor bersamaan, kedua service tetap menyala dengan kunci lama sampai gerbang lulus dan Treasury baru terisi, karena hanya pembatalan mereka dan issuer yang menahan epoch palsu (`14` §2).
- Mnemonic uji hanya ada di `rehearsal` dan `staging`. Mnemonic canary hanya di `production`.
- `workbench` dan `rattle-forge` tidak memegang rahasia apa pun. `chain` hanya memegang `CHAIN_ADMIN_SECRET`, yang membuka metode uji chain privat itu sendiri (`16` D-40).
- `api`, satu-satunya service yang bisa dicapai dari luar di `staging` dan `production` (di `rehearsal` juga `chain`), tidak memegang kunci chain dan tidak punya peran database yang bisa mengubah tabel atau skema `attester`.
- Service `ops` production memegang kunci Treasury. Setelah canary selesai, kunci itu hanya dipakai untuk membagikan gas.

## 4. Kode kontrak

- Tidak ada `delegatecall`, `selfdestruct`, assembly buatan sendiri, atau upgrade.
- Semua pengiriman token lewat `SafeERC20`.
- Semua perubahan keadaan yang berarti memancarkan event.
- Galat memakai `custom error`.
- Perubahan pada `src/` setelah gerbang mainnet membatalkan hasil gerbang.

## 5. Batas nilai awal

Diterapkan publisher (memotong pool) dan attester (menolak lebih). Sisa pool ikut epoch berikutnya, jadi tidak ada dana yang tertahan selamanya.

| Aset | Batas pool per epoch |
|---|---|
| ETH | 2 ETH |
| WETH | 2 WETH |
| USDG | 5.000 USDG |

Ditampilkan di `/security` dan wizard: `Each epoch pays out at most {limit}. Anything above that rolls into the next one.`

Agent tidak pernah menaikkan batas ini. Pemilik bisa mengubahnya sendiri dengan baris `MAX_POOL=ETH=2,WETH=2,USDG=5000` di `owner.env`, lalu meminta deploy production. Kelima service harus memakai nilai yang sama, karena attester menolak pool di atas batasnya sendiri: bila naik, deploy `attester` lebih dulu, bila turun, `publisher` lebih dulu. Sebelum factory mainnet ada, gerbang menolak nilai di atas tabel ini. Menaikkannya sebaiknya setelah ada peninjauan kontrak oleh pihak independen serta ≥ 30 epoch production tanpa insiden. Batas ini dijalankan service, bukan kontrak, jadi issuer dengan operator sendiri tidak terikat.

## 6. Kejujuran

- Persetujuan deploy mainnet datang dari pemilik dalam bentuk saldo, setelah `/launch` menampilkan hasil setiap pemeriksaan apa adanya.
- Azara **tidak** mengklaim audit. Bila ditanya, jawab apa adanya bahwa belum ada audit pihak ketiga, sampai memang ada.
- Tabel "sisa risiko" di atas menjadi dasar halaman `/security`. Yang berarti bagi pengguna harus muncul di sana dalam bahasa sederhana.
- Bila terjadi insiden yang memengaruhi dana, tampilkan pemberitahuan di web dalam 1 jam setelah dikonfirmasi.

## 7. Laporan kerentanan

`SECURITY.md` di repo mengarah ke GitHub private vulnerability reporting. Tanggapan pertama ≤ 72 jam. Jangan menjanjikan hadiah uang.
