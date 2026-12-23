# 05 · Mesin Rattle

> Potongan Rattle dan AnTT di sini ditulis menurut dokumentasi resmi pada commit `3237c14`, tetapi **belum pernah dikompilasi**. Bila sintaksnya ditolak, ikuti compiler dan pertahankan arti kontraknya.

## 1. Peran

`azara_engine` adalah mesin hitung kedua. Program ini dipakai **attester** untuk menghitung ulang setiap epoch sebelum menandatangani.

- Masukan: ledger `azara-ledger,1` lewat stdin.
- Keluaran: hasil `azara-result,1` lewat stdout. Kode keluar sesuai `04` §8.
- Tidak ada jaringan, berkas, waktu, atau rahasia.

Rattle dipilih karena build-nya gagal bila bukti tidak lolos. Overflow dan indeks di luar batas menjadi kewajiban bukti, bukan bug yang ditemukan belakangan.

## 2. Fakta yang membentuk rancangan

Dari README, panduan, dan threat model resmi:

| Fakta | Akibat |
|---|---|
| Hanya menghasilkan executable **x86-64 Linux** | Kontrak tetap Solidity, browser tetap TypeScript |
| Tidak ada rilis biner. Compiler dibangun dari source: **4–6 jam, 12 core, RAM 32 GiB**, rustup | Perlu service khusus `rattle-forge` |
| Pemakaian harian: AVX2 (x86-64-v3), RAM 16 GiB, disk 10 GB, gcc, Bazelisk (Bazel 9.3.1) | Build mesin bisa di Railway Pro |
| Berstatus *research preview*, tidak dipelihara, dan pembuatnya meminta tidak dipakai untuk produksi | Rattle **tidak pernah menjadi satu-satunya penentu**. Mesin TypeScript harus menghasilkan root yang sama |
| Celah yang diketahui: cache basi, kontrak yang tampak lebih kuat dari isinya, bug front end | Selalu build bersih, kontrak ditinjau, hasil dibandingkan dengan mesin lain |
| FFI menjadi aksioma | Tidak ada FFI |
| Kode total tidak boleh melakukan I/O | Logika di `azara_core`, I/O di `azara_engine` |
| `main` yang memakai `println!` harus `#[unconfined]` | Tulis stdout lewat `io::write` seperti program `cat` resmi |

## 3. Tiga tingkat, dan jalur yang tidak memblokir rilis

| Tingkat | Nama | Isi | Teks yang boleh tampil di `/status` dan `/security` |
|---|---|---|---|
| **L0** | `rust` | `engine/rust`, dikompilasi `cargo` | "Second engine: Rust" |
| **L1** | `rattle-safe` | Berkas `.rs` yang sama dikompilasi Rattle dengan bukti aktif | "Second engine: Rattle. Its build proves memory safety." |
| **L2** | `rattle-proved` | Inti ditulis `.rt` dengan kontrak §5 | "Second engine: Rattle. Its build proves that payouts never exceed the pool and follow the published formula." |

**Aturan rilis:** L0, L1, dan L2 sama-sama sah untuk rilis, selama lolos semua uji §8.

- `rattle-forge` dimulai di S1, jadi berjalan paralel dengan seluruh Run 1.
- Di awal setiap langkah S4–S11, periksa apakah toolchain sudah jadi. Bila sudah, kerjakan L1 lalu L2.
- Bila sampai S11 selesai toolchain belum ada, atau sebuah bukti macet melewati kotak waktu §4, **Run 1 ditutup dengan tingkat tertinggi yang sudah lolos**. Run 1 tidak menunggu.
- Kode `.rt` yang belum pernah lolos build tidak boleh masuk `main`. Simpan di branch `rattle-wip` dan tulis keadaannya di `KNOWN_LIMITS.md`.
- Naik tingkat setelah rilis hanya mengganti biner attester. Kontrak dan data tidak berubah.

Teks di UI selalu mengikuti tingkat yang benar-benar berjalan.

L0 dan L1 memakai source yang sama. `.rs` di Rattle memakai "dialek Rust": overflow dan indeks salah membuat program berhenti, dan build membuktikan tidak ada *undefined behavior*.

## 4. Service `rattle-forge`

Tujuan: menghasilkan toolchain, lalu biner mesin beserta verdict-nya. Satu volume dipasang di `/forge`.

**Langkah**

1. Catat kemampuan mesin: `nproc`, batas memori cgroup, `/proc/cpuinfo` (wajib `avx2`, `bmi2`, `fma`), ruang disk.
2. Pasang rustup, Bazelisk sebagai `bazel`, gcc, git, Bash ≥ 4.4, coreutils ≥ 8.31.
3. Clone `anthropics/rattle` dan checkout commit `3237c1496bb7566637d2bacf51c67d8c984d4e56`. Cocokkan hash penuh.
4. `(cd antt && rustup target add x86_64-unknown-linux-musl)` lalu `cd rattle && ./bootstrap.sh`, di latar belakang dengan log ke `/forge/logs`. Build yang sehat bisa diam selama satu jam.
5. Cek instalasi: `echo hello | bazel run //tests/programs/cat` mencetak `hello`.
6. Simpan `build/rattle` dan SHA-256-nya di `/forge/toolchain/`.
7. Build `engine/rattle`, salin hasil ke `/forge/artifacts/<hash sumber>/`.

**Memori.** Kebutuhan resmi bootstrap adalah 32 GiB, sedangkan dokumentasi Railway menyebut satu replika Pro maksimal **24 vCPU dan 24 GB**. Jadi bootstrap di Railway **mungkin gagal**, dan jalur cadangan harus siap sejak awal. Setelah toolchain jadi, build mesin sehari-hari (16 GiB) muat di Railway Pro.

Bila `RATTLE_SSH_TARGET` diisi (Linux x86-64, ≥ 12 core, ≥ 32 GiB), jalankan langkah 1–6 di sana dengan skrip yang sama, lalu salin `build/rattle` dan SHA-256-nya ke volume `/forge`. Ini opsional dan tidak ditunggu.

| Kondisi | Tindakan |
|---|---|
| RAM ≥ 32 GiB dan ≥ 12 core | Jalankan bootstrap |
| RAM 20–31 GiB | Coba **satu kali**. Bila proses dimatikan karena memori, ke baris berikutnya |
| Tidak cukup, dan `RATTLE_SSH_TARGET` ada di `owner.env` | Jalankan bootstrap di sana |
| Tidak cukup, tanpa mesin lain | Pakai L0. Tulis di laporan bahwa L1/L2 butuh mesin 32 GiB, dan lanjut |

**Kotak waktu:** bootstrap maksimal 12 jam waktu nyata, lalu pembuktian L2 maksimal 40 siklus build per modul. Modul yang tidak selesai tetap `tested`. Hentikan replika setelah selesai supaya tidak terus ditagih.

**Bazel di container.** Bila sandbox gagal karena namespace, pakai `--spawn_strategy=local`. Selalu mulai dari `bazel clean --expunge` untuk build yang verdict-nya dipakai, dan jangan mengubah berkas selama build berjalan. Keduanya menutup celah yang dicatat threat model.

**Railway mematikan proses?** Bootstrap berjalan sebagai proses utama service, bukan di tahap build image, karena build image punya batas waktu. Skrip harus bisa dilanjutkan: cek berkas penanda sebelum mengulang langkah.

## 5. L2: modul dan kontrak

```
engine/rattle/
  MODULE.bazel  .bazelversion (9.3.1)
  azara_core/     # rattle_library, #![total], no IO
    BUILD.bazel
    src/lib.rt  src/u256.rt  src/keccak.rt  src/merkle.rt  src/alloc.rt  src/twab.rt  src/parse.rt
    specs/Lib.antt  specs/U256.antt  specs/Alloc.antt  specs/Merkle.antt  specs/Keccak.antt
    proofs/Lib.antt  proofs/Invariants.antt  …
  azara_engine/   # rattle_binary, o3 = True
    BUILD.bazel  src/main.rt
```

```python
# MODULE.bazel
bazel_dep(name = "rattle")
local_path_override(module_name = "rattle", path = "/forge/src/rattle/rattle")
```

```python
# azara_core/BUILD.bazel
load("@rattle//bazel:rules.bzl", "rattle_library")
rattle_library(name = "azara_core", deps = ["@rattle//library/std"])

# azara_engine/BUILD.bazel
load("@rattle//bazel:rules.bzl", "rattle_binary")
rattle_binary(name = "azara_engine", o3 = True, deps = ["//azara_core", "@rattle//library/std"])
```

Setiap akar crate dimulai dengan `#![targets("x86_64-linux")]`, supaya bukti tidak perlu mencakup `usize` 32 bit.

### 5.1 `u256`

`U256` disimpan sebagai delapan limb `u32`, little endian. Perkalian limb pas di `u64`, jadi buktinya lebih sederhana daripada limb 64 bit.

```rattle
#[derive(Drop, Clone, Copy)]
pub struct U256 { limbs: [u32; 8] }

impl Model for U256 {
    ghost Value = { ℕ };
    ghost U256 = { λ limbs. specs.value limbs };
}

#[total]
pub fn checked_add(a: U256, b: U256) -> Option<U256>
    ensures some { (r : ℕ) → result ≡ Some r → r ≡ a + b }
    ensures none { result ≡ None → 2 ^ 256 ≤ a + b }

#[total]
pub fn checked_sub(a: U256, b: U256) -> Option<U256>
    ensures some { (r : ℕ) → result ≡ Some r → r + b ≡ a }
    ensures none { result ≡ None → a < b }

/// floor(a * b / d) through a 512-bit product.
#[total]
pub fn mul_div(a: U256, b: U256, d: U256) -> Option<U256>
    ensures some { (r : ℕ) → result ≡ Some r → (r * d ≤ a * b) × (a * b < (r + 1) * d) }
    ensures none { result ≡ None → (d ≡ 0) ⊎ (2 ^ 256 * d ≤ a * b) }
```

`mul_div` memakai pembagian panjang per bit: 512 putaran dengan invariant `q · d + rem = awalan hasil kali` dan `rem < d`. Untuk 100.000 penerima ini masih dalam hitungan detik, dan invariant-nya pendek.

### 5.2 `alloc` (target bukti utama)

```rattle
/// `weights` is sorted by address, and `whole` is their sum.
#[total]
pub fn allocate(pool: U256, min: U256, weights: &[Weighted], whole: U256) -> Vec<Payout>
    requires sum   { specs.sum_weights weights.now ≡ whole }
    requires whole { 0 < whole }
    ensures formula   { result ≡ specs.payouts pool min whole weights.now }
    ensures conserved { specs.sum_amounts result ≤ pool }
```

Definisi di `specs/Alloc.antt` harus terbaca seperti rumus `04` §4:

```antt
abbrev pub payouts : (pool min whole : ℕ) → List Weighted → List Payout
payouts _ _ _ [] = []
payouts pool min whole (w ∷ rest) =
    let amount = pool * w.weight / whole in
    cond (keeps min amount) [ record { account = w.account; amount = amount } ] []
      ++ payouts pool min whole rest
```

Lemma inti: `Σ floor(pool · wᵢ / W) ≤ pool` bila `Σ wᵢ = W`. Buktinya induksi pada daftar dengan bentuk yang diperkuat: `W · Σ amount ≤ pool · Σ w`.

### 5.3 `twab`

- `apply` membuktikan saldo tidak pernah negatif dan bobot sama dengan rumus `04` §3.
- Struktur data: `Vec` berisi akun terurut dengan pencarian biner, bukan `HashMap`, supaya bukti urutan dan keunikan (P4) lebih mudah.

### 5.4 `keccak`

Spesifikasi `specs/Keccak.antt` menulis Keccak-f[1600] langsung dari definisi: θ, ρ, π, χ, ι, padding `0x01 … 0x80`. Target: `ensures { result ≡ specs.keccak256 bytes.now }`. Bila bukti fungsional tidak selesai dalam kotak waktu, cukup buktikan total dan tanpa panic, lalu catat di tabel properti sebagai "tested, not proved".

### 5.5 `merkle`

```rattle
#[total]
pub fn root(leaves: &[Hash]) -> Hash
    requires some   { 0 < length leaves.now }
    requires sorted { specs.is_sorted leaves.now }
    ensures  { result ≡ specs.merkle_root leaves.now }
```

`specs.merkle_root` mengikuti tata letak larik `04` §7.

### 5.6 `azara_engine`

`main` hanya: baca seluruh stdin (batas 160 MiB), panggil `azara_core::run(&bytes) -> Result<Vec<u8>, Failure>`, tulis stdout atau stderr, kembalikan kode keluar `u8`. Tulisan parsial harus diulang sampai habis. Contoh resmi: `rattle/tests/programs/cat`.

## 6. Urutan kerja

1. Tulis versi sederhana di `engine/rust` dengan modul yang sama, tanpa dependensi luar. **Lolos semua vektor `04` §10.**
2. L1: bangun source yang sama dengan Rattle. Batasi diri pada `for`, `while`, `Vec`, larik, dan struct. Hindari iterator berantai, closure yang meminjam `&mut`, `dyn`, dan `Cell`.
3. L2 per modul: `u256` → `alloc` → `twab` → `merkle` → `parse` → `keccak`. Tulis spesifikasi dan kontrak dulu, jalankan tanpa bukti untuk mencocokkan vektor, baru buktikan.
4. Pakai skill resmi di repo Rattle: `skills/rattle/SKILL.md` dan `skills/antt/SKILL.md`.
5. **Sabotase:** untuk setiap kontrak, rusak satu baris implementasi (misalnya `floor` jadi `ceil`) dan pastikan build menolak. Catat hasilnya. Ini menangkap kontrak yang terlalu lemah.

**Dilarang** membuat build lolos dengan `proved = False`, `unproved`, `axioms`, melemahkan `ensures`, atau memperketat `requires`. Bila sebuah klaim tidak terbukti, turunkan statusnya di tabel properti.

## 7. Verdict dan pengiriman ke attester

Setiap build menghasilkan `verdict.json`:

```json
{
  "level": "rattle-proved",
  "engineSha256": "…",
  "sourceCommit": "…",
  "rattleCommit": "3237c1496bb7566637d2bacf51c67d8c984d4e56",
  "axioms": [],
  "provedAt": "2027-01-10T12:00:00Z",
  "properties": [
    { "id": "P1", "statement": "Payouts never exceed the pool", "status": "proved" },
    { "id": "P5", "statement": "Every proof verifies against the root", "status": "tested" }
  ]
}
```

- `status` hanya `proved` bila klausulnya ada di crate yang verdict-nya lolos. `axioms` dibaca dari `NAME.verdict.axioms`.
- Biner dan `verdict.json` diunggah sebagai aset GitHub Release `engine-vX`, lengkap dengan SHA-256. Ini berlaku juga untuk L0, dengan `level: "rust"` dan semua sifat berstatus `tested`.
- Dockerfile attester mengunduh aset itu dan **memeriksa SHA-256 yang tertulis di repo**. Hash tidak cocok berarti build gagal.
- Saat mulai, attester menghitung ulang SHA-256 biner, menjalankan V1–V5 dan semua vektor galat, lalu baru menerima pekerjaan.
- `/v1/status` menyajikan isi `verdict.json`. UI hanya boleh menampilkan klaim yang ada di sana.

## 8. Uji kesamaan

Di `workbench`: vektor kanonik, 10.000 ledger acak, 200 ledger rusak (kode galat harus sama), dan satu ledger besar berisi 500.000 transfer dengan 100.000 penerima. Target ledger besar: ≤ 60 detik dan ≤ 2 GiB di attester.
