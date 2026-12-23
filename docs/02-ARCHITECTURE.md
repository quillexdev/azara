# 02 · Arsitektur

## 1. Gambaran

```mermaid
flowchart LR
  subgraph Chain["Robinhood Chain"]
    F[AzaraFactory]
    D[AzaraDistributor]
    S[RevenueSplitter]
  end
  subgraph Railway
    I[indexer]
    P[publisher<br/>TypeScript engine]
    A[attester<br/>Rattle engine]
    API[api]
    DB[(Postgres)]
    O[ops<br/>deploy + acceptance]
    R[rattle-forge<br/>on demand]
  end
  subgraph Vercel
    W[web app]
  end
  RA[RPC A] --> I --> DB
  DB --> P -- propose --> D
  RB[RPC B] --> A -- attest --> D
  P -- ledger file --> DB --> API --> W
  DB -- ledger and policy, read only --> A
  W -- create, claim, cancel --> F & D
  F --> D & S
  S --> D
  R -- engine binary --> A
  O --> F
```

## 2. Prinsip

1. **Chain adalah sumber kebenaran.** Database boleh dihapus dan dibangun ulang dari chain ditambah berkas ledger. Factory yang sudah diganti hanya ditemukan bila alamatnya ada di `OLDER_FACTORIES` (`11` §8).
2. **Uang tidak bergantung pada web.** Bila Azara mati, klaim masih bisa dilakukan lewat explorer dengan ledger dan proof yang bisa dihitung siapa pun.
3. **Publisher dan attester tidak berbagi kunci, proses, skema database, atau mesin hitung.** Keduanya memakai paket pembaca log yang sama. Risiko bug bersama itu ditutup dengan rekonsiliasi saldo (`06` §6.4).
4. **Deterministik.** Masukan yang sama menghasilkan byte yang sama di TypeScript, Rattle, dan browser.
5. **Gagal berarti berhenti, bukan menebak.** Ketidakcocokan apa pun menahan epoch.

## 3. Service

| Service | Tipe | Replika | Publik | Memegang kunci |
|---|---|---|---|---|
| `postgres` | Railway database | 1 | Tidak | Tidak |
| `api` | Web, selalu nyala | 1–3 | Ya | Tidak |
| `indexer` | Worker, selalu nyala | 1 | Tidak | Tidak |
| `publisher` | Worker, selalu nyala | 1 | Tidak | `PUBLISHER_PRIVATE_KEY` |
| `attester` | Worker, selalu nyala | 1 | Tidak | `ATTESTER_PRIVATE_KEY` |
| `ops` | Autopilot, atau sekali jalan | 1 | Tidak | `DEPLOYER_PRIVATE_KEY`, dompet uji di luar production |
| `chain` | `anvil`, hanya `rehearsal` | 1 | Ya | Tidak. `CHAIN_ADMIN_SECRET` hanya membuka metode uji chain ini |
| `workbench` | Terminal jarak jauh agent, hanya `rehearsal` | 0–1 | Tidak | Tidak |
| `rattle-forge` | Dijalankan saat perlu, dengan volume | 0–1 | Tidak | Tidak |
| `web` | Vercel | n/a | Ya | Tidak |

`rattle-forge`, `workbench`, dan `chain` hanya ada di `rehearsal`. Biner mesin hasil `rattle-forge` dipakai di semua lingkungan.

**Tiga lingkungan** (`AGENTS.md` §5): `rehearsal` membuktikan seluruh sistem dengan chain privat, `staging` memakai testnet, `production` memakai mainnet. Kode dan image-nya sama.

**Keadaan `awaiting_contracts`.** Sebelum factory ada, semua service hidup dan sehat tetapi hanya memeriksa kode di `FACTORY_ADDRESS`. Begitu kode muncul, semuanya bekerja tanpa deploy ulang. Alamat factory sudah diketahui di muka (`11` §6). Distributor dari factory yang diganti tidak ikut menunggu: bila `OLDER_FACTORIES` terisi, semua service langsung melayaninya (`16` D-107).

## 4. Struktur repo

Daftar berkas lengkap dan tanda tangan modul ada di `17`.

```
azara/
  AGENTS.md  CLAUDE.md  README.md  LICENSE  NOTICE  .gitignore
  package.json  pnpm-workspace.yaml  pnpm-lock.yaml  tsconfig.base.json
  docs/                         # this specification
  reports/                      # phase reports, English
  deployments/                  # 46630.json, 4663.json (public addresses only)
  contracts/
    foundry.toml  limits.json  mutate.mjs
    src/      AzaraDistributor.sol  AzaraFactory.sol  RevenueSplitter.sol
    test/     AzaraDistributor.t.sol  AzaraFactory.t.sol  RevenueSplitter.t.sol
              invariant/  RootParity.t.sol  mocks/
  packages/
    protocol/   # ledger, engine, policy, keccak, merkle, ABIs, vectors. Runs in browser and Node.
    chain/      # chain config, clients, log reader, block search, tx sender
    db/         # Drizzle schema and SQL migrations
    cli/        # azara verify | result | proof, run from a clone of this repo
  services/
    api/  indexer/  publisher/  attester/  ops/        # each with a Dockerfile
    chain/  workbench/  rattle-forge/                  # rehearsal only
  engine/
    rust/       Cargo.toml  src/*.rs    # the engine that runs, see D-22
    vectors/    # canonical vectors from docs/04
  apps/
    web/        # Next.js
```

`packages/cli` adalah jalan keluar bila situs Azara mati. Perintahnya:

- `azara verify --distributor <addr> --epoch <id> --rpc <url>`: baca root dari chain, ambil ledger dari `dataURI` atau `--ledger <file>`, hitung ulang, bandingkan.
- `azara result --ledger <file>`: cetak `azara-result,1`.
- `azara proof --ledger <file> --account <addr>`: cetak jumlah dan proof yang siap ditempel ke `claim` di explorer.

`packages/protocol` tidak boleh mengimpor API Node, jaringan, atau jam. Paket ini dijalankan di publisher, service `ops`, dan Web Worker browser.

## 5. Versi acuan

Dicek di npm pada 22 Desember 2026. Kunci persis. Bila dua paket tidak cocok, ikuti `15` §6.

| Paket | Versi | Catatan |
|---|---|---|
| Node.js | 24 LTS atau 22 LTS | Sama di semua image |
| pnpm | 12.30.1 | Lewat `packageManager` |
| esbuild | 0.28.2 | Bundel service |
| typescript | 7.1.2 | Bila alat lain belum mendukung v7, pakai 5.9.3 (minimum untuk wagmi 3) |
| next / react | 16.5.3 / 19.3.1 | App Router |
| viem | 2.58.15 | Sudah punya definisi `robinhood` dan `robinhoodTestnet` |
| wagmi | 3.7.12 | **Jangan pakai RainbowKit 2.2.11**, karena meminta wagmi 2 |
| @tanstack/react-query | 5.108.9 | |
| tailwindcss | 4.3.5 | |
| hono | 5.0.5 | API |
| drizzle-orm / pg | 0.45.4 / 8.23.1 | |
| pg-boss | 12.43.0 | Antrean di Postgres, jadi tidak perlu Redis |
| zod / pino | 4.6.7 / 10.4.0 | |
| @noble/hashes | 2.5.1 | `keccak_256` dari `@noble/hashes/sha3.js` |
| @openzeppelin/merkle-tree | 1.0.8 | Pembanding independen untuk mesin TypeScript |
| @openzeppelin/contracts | 5.6.1 | |
| @playwright/test | 1.66.1 | Hanya di `ops` |
| Solidity | 0.8.30 | OpenZeppelin 5.6.1 tidak mendukung 0.9 |
| Rattle | commit `3237c1496bb7566637d2bacf51c67d8c984d4e56` | Satu-satunya commit saat spesifikasi ditulis |

## 6. Alur satu epoch

```mermaid
sequenceDiagram
  participant P as Publisher
  participant D as Distributor
  participant A as Attester
  participant I as Issuer
  participant U as Recipient
  P->>P: Period ended and block is safe. Build ledger, run engine A
  P->>D: propose(root, dataHash, total, ...)
  D-->>A: EpochProposed
  A->>A: Rebuild inputs from RPC B, run engine B
  alt inputs and root match
    A->>D: attest(id, root, dataHash)
    Note over D: Review period starts
    opt Issuer objects
      I->>D: cancel(id)
    end
    U->>D: claim(id, account, amount, proof)
  else mismatch
    A->>D: cancel(id)
    A->>A: Raise alert
  end
```

## 7. Batas kapasitas v1

| Batas | Nilai | Perilaku bila terlewati |
|---|---|---|
| Transfer dalam satu epoch | 500.000 | Epoch ditahan: `CAPACITY_EXCEEDED` |
| Penerima per epoch | 100.000 | Sama |
| Daftar tetap | 500 alamat | Ditolak di wizard dan API |
| Pengecualian | 200 alamat | Ditolak di wizard dan API |
| Ukuran ledger mentah | 120 MB | Sama dengan batas transfer |
| Recompute di browser | Ledger ≤ 40 MB otomatis | Di atas itu UI menawarkan perintah CLI |

Wizard menjalankan *preflight* dan menolak token yang aktivitas 24 jam terakhirnya, bila diproyeksikan ke satu periode, melewati 60% batas.
