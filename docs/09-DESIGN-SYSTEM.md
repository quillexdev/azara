# 09 · Sistem desain

## 1. Arah

*Azara* adalah genus perdu hijau. Daunnya tumbuh berpasangan, satu besar dan satu kecil. Itu cocok dengan produk ini: **dua mesin yang harus sepakat**, dan **pohon Merkle** yang daunnya adalah penerima.

Karakternya tenang dan presisi, seperti lembar herbarium: latar pucat kehijauan, garis tipis, label rapi, satu warna bunga kuning yang hanya dipakai untuk uang yang bisa diklaim.

Hindari: gradien ungu, *glassmorphism*, koin 3D, angka berpendar, latar hitam dengan hijau neon, dan daftar kartu ikon yang seragam.

## 2. Warna

| Token | Terang | Gelap | Pemakaian |
|---|---|---|---|
| `bg` | `#F2F6F3` | `#0C1712` | Latar |
| `surface` | `#FFFFFF` | `#13221B` | Panel, tabel, modal |
| `ink` | `#10231B` | `#E6EFE9` | Teks |
| `muted` | `#4C6157` | `#9DB2A7` | Teks sekunder |
| `line` | `#D5E0D9` | `#22362C` | Garis hias |
| `line-strong` | `#7C8F85` | `#5F766A` | Batas input dan kontrol |
| `leaf` | `#17603D` | `#6FCB9A` | Aksi utama, tautan, cocok |
| `on-leaf` | `#FFFFFF` | `#0C1712` | Teks di atas `leaf` |
| `blossom` | `#F2C230` | `#F2C230` | **Hanya** uang yang bisa diklaim |
| `on-blossom` | `#10231B` | `#0C1712` | Teks di atas `blossom` |
| `warn` | `#7A5200` | `#F0C274` | Perubahan tertunda, tenggat |
| `danger` | `#A62B1F` | `#FF9A8C` | Batal, tidak cocok, galat |

Kontras sudah dihitung: semua pasangan teks dengan `bg` ≥ 6:1, dan `line-strong` dengan `bg` ≥ 3:1. Jangan memakai `blossom` sebagai warna teks di tema terang. Status selalu disertai kata atau ikon, tidak hanya warna.

Tema mengikuti sistem, dengan tombol pilihan di kaki halaman.

## 3. Huruf

| Peran | Huruf | Catatan |
|---|---|---|
| Judul dan UI | **Schibsted Grotesk** 400/500/700 | Lewat `next/font`, di-host sendiri |
| Alamat, hash, blok | **Spline Sans Mono** 400/500 | Tidak dipakai untuk label biasa |

Skala: 13 / 15 / 17 / 21 / 28 / 38 / 56 px. Isi 17 px dengan tinggi baris 1,55. Judul memakai spasi huruf −0,015em dan tinggi baris 1,1, kecuali judul 21 px (1,4) dan 17 px (1,55), yang sering terdiri dari dua baris. Kode di dalam kalimat 0,88 kali ukuran teksnya, karena Spline Sans Mono lebih lebar. Angka memakai `font-variant-numeric: tabular-nums`. Lebar baca maksimal 66 karakter. Label memakai *sentence case*, tidak huruf besar semua.

## 4. Ruang dan bentuk

- Kelipatan 4: 4, 8, 12, 16, 24, 32, 48, 72, 112. Di luar itu hanya 2, 3, 6, dan 10 px untuk meluruskan tanda atau tombol dengan baris teksnya, serta 28, 40, dan 64 px untuk ruang tanda atau satuan di dalam sebuah kolom isian.
- Lebar isi 1.120 px, halaman baca 720 px.
- Sudut: 4 px untuk input dan tombol, 8 px untuk panel, 0 untuk baris tabel.
- Pemisah utama adalah garis dan jarak. Bayangan hanya untuk yang melayang di atas halaman: modal, menu, dan pesan singkat.
- Halaman tidak dibangun dari deretan kartu. Pakai tabel, daftar bergaris, dan dua kolom.

## 5. Komponen

`Button` (primary, secondary, quiet, danger; sedang memuat; nonaktif dengan alasan), `AddressChip` (pendek 6…4, salin, explorer, alamat penuh saat fokus), `Amount` (maks 6 angka penting, nilai penuh di tooltip dan `title`, simbol aset), `StatusTag`, `Timeline`, `DataTable` (menjadi daftar di < 640 px), `Field` dengan bantuan dan galat, `StepWizard`, `Dialog`, `Toast`, `Countdown`, `HashCompare`, `BranchView`, `EmptyState`, `ErrorState`, `Skeleton`, `CodeBlock`, `WalletModal`, `PolicySentence`, `DiffTable`.

Aturan penting:
- `Amount` tidak pernah menampilkan `0` untuk nilai kecil. Pakai `<0.000001 ETH`.
- `HashCompare` menampilkan dua hash bertumpuk dan menandai byte pertama yang berbeda.
- Tombol menyebut hasilnya: `Claim 3 payouts`, bukan `Submit`. Kata yang sama dipakai di toast: `Claimed 3 payouts`.

## 6. Branch: elemen khas

Gambar satu epoch sebagai cabang dengan daun.

- Data: 48 payout terbesar. Sisanya menjadi satu tunas dengan label `+{n} more`.
- Setiap daun = satu penerima. **Luas** daun sebanding dengan jumlah. Hanya payout terkecil yang tidak: daunnya berukuran tetap, supaya masih terlihat dan bisa disentuh, dan teks di bawah gambar menyebutnya. Daun yang sudah diklaim terisi `leaf`, yang belum hanya garis. Daun milik alamat pengguna berwarna `blossom`.
- Percabangan mengikuti struktur pohon Merkle yang disederhanakan. Pangkal cabang memuat empat karakter pertama dan terakhir root.
- Saat **Recompute** berjalan, daun terisi satu per satu mengikuti progres perhitungan yang sebenarnya, lalu cabang menebal sampai pangkal ketika root cocok. Bila tidak cocok, cabang berhenti di pangkal dan berubah `danger`.
- Dibuat dengan SVG, posisi deterministik dari root, tanpa pustaka 3D.
- Fokus dan arahkan: alamat, jumlah, status.
- Aksesibilitas: `role="img"` dengan ringkasan, dan tabel payout menyajikan data yang sama.
- 1 penerima: satu daun besar. 0: tidak dirender.

## 7. Gerak

- 150–220 ms untuk respons antarmuka, `cubic-bezier(0.2, 0, 0, 1)`.
- Satu momen utama: Branch saat Recompute. Tidak ada animasi masuk pada setiap bagian.
- `prefers-reduced-motion`: Branch langsung ke keadaan akhir, teks progres tetap ada.

## 8. Standar visual saat ditinjau

Sebelum gerbang S8, buka setiap tangkapan layar dan jawab:

1. Apa satu hal yang dilihat pertama? Itu harus hal terpenting di halaman.
2. Adakah teks yang terpotong, bertumpuk, atau menempel ke tepi?
3. Apakah alamat, hash, dan angka panjang tetap rapi di 360 px?
4. Apakah kuning hanya muncul pada uang yang bisa diklaim?
5. Apakah halaman kosong tetap terlihat disengaja?
6. Apakah dua halaman berbeda punya susunan yang sama persis tanpa alasan? Bila ya, sesuaikan dengan isinya.

Ulangi sampai semua jawaban baik di empat lebar dan dua tema.

## 9. Logo

Dua daun tidak sama besar di satu tangkai, membentuk kesan huruf A. Bentuk geometris sederhana, terbaca di 16 px. Hasil: `mark.svg`, `wordmark.svg`, favicon, ikon 180/192/512, versi satu warna. Tanda ini buatan sendiri dan tidak meniru logo lain.

## 10. Aksesibilitas (WCAG 2.2 AA)

Semua bisa dioperasikan dengan papan tik. Fokus terlihat 2 px `leaf` dengan jarak 2 px. Sasaran sentuh ≥ 44 px, kecuali tautan di dalam kalimat, yang setinggi barisnya. Galat formulir terhubung lewat `aria-describedby` dan fokus pindah ke galat pertama. Perubahan status transaksi diumumkan lewat `aria-live="polite"`. Zoom 200% tanpa kehilangan fungsi. `lang="en"`.
