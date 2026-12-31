# 17 · Blueprint implementasi

Dokumen ini menghilangkan tebakan. Nama berkas, tanda tangan, dan ABI di sini mengikat, kecuali compiler menolaknya.

## 1. Konvensi

- ESM di semua paket. Nama paket: `@azara/protocol`, `@azara/chain`, `@azara/db`, `@azara/cli`.
- Paket dikonsumsi sebagai source TypeScript. Service dibundel dengan **esbuild** menjadi satu berkas `dist/main.js`, supaya image tidak bergantung pada tautan workspace. Pemeriksaan tipe terpisah dengan `tsc --noEmit`.
- Uji unit memakai Vitest di sebelah kodenya (`*.test.ts`), hanya dijalankan di `workbench`.
- Skrip akar: `typecheck`, `lint`, `test`, `build`, `check` (semuanya). Skrip ini tidak dijalankan di lokal.
- Galat domain memakai kelas `AzaraError` dengan `code` dari satu daftar di `@azara/protocol/errors`.

## 2. Daftar berkas

Uji (`*.test.ts`), folder `testing/`, `package.json`, dan `tsconfig.json` tidak disebut. Setiap berkas menjelaskan dirinya di baris pertamanya.

```
/
  .gitattributes .gitignore .npmrc .nvmrc package.json pnpm-workspace.yaml pnpm-lock.yaml
  tsconfig.base.json eslint.config.js vitest.config.ts README.md LICENSE NOTICE SECURITY.md
  AGENTS.md CLAUDE.md PROGRESS.md KNOWN_LIMITS.md
deployments/<chainId>.json   alamat publik setiap lingkungan (docs/11 §8)
reports/run-<n>/             laporan setiap langkah
packages/protocol/src/
  index.ts        ekspor publik
  errors.ts       AzaraError, daftar kode
  values.ts       Address, Hex, dan nilai dasar lain, tanpa Zod
  types.ts        Policy, LedgerInput, EpochResult
  policy.ts       skema Zod, bentuk kanonik, hash
  ledger.ts       tulis dan baca ledger
  engine.ts       perhitungan (docs/04 §9)
  keccak.ts       pembungkus @noble/hashes
  merkle.ts       pohon, proof, verifikasi
  leaf.ts         abi.encode daun tanpa viem
  period.ts       perhitungan periode, murni
  abi.ts          §4, lewat parseAbi viem
  format.ts       bigint ↔ teks desimal
  fields.ts api.ts      semua jawaban dan masukan API sebagai skema Zod
  launch.ts       langkah peluncuran dan gerbangnya
packages/chain/src/
  config.ts       chain, aset, batas, dari variabel
  clients.ts      klien publik dengan fallback dan batas laju
  rpc-errors.ts   mengapa sebuah RPC tidak menjawab (docs/06 §9.5)
  strangers.ts    pertanyaan kepada kontrak yang bisa ditulis siapa saja
  logs.ts         pembaca log adaptif
  blocks.ts       pencarian blok menurut waktu, blok aman
  transfers.ts    salinan semua transfer sebuah token
  balances.ts     memutar transfer menjadi saldo
  reconcile.ts    docs/06 §6.4
  snapshot.ts     membuat LedgerInput dari chain
  distributor.ts  keadaan sebuah distributor, dibaca di satu blok
  token.ts        nama, simbol, dan desimal token
  turns.ts        urutan kerja yang tidak bisa dikuasai orang lain
  tx.ts           pengirim lewat outbox
  explorer.ts sourcify.ts   Blockscout dan Sourcify: blok pembuatan, pemegang, verifikasi
packages/db/
  src/schema.ts src/client.ts src/lock.ts src/migrate.ts src/roles.ts migrations/*.sql
  src/outbox.ts src/transfers.ts   penyimpanan untuk Outbox dan salinan transfer
  src/settings.ts src/reviews.ts   nilai bersama antar-service, catatan attester
packages/cli/src/main.ts
services/_shared/   service.ts env.ts log.ts alerts.ts health.ts repeat.ts watch.ts lag.ts
                    contracts.ts peer.ts transactions.ts entrypoint.sh build.mjs
services/api/src/        main.ts server.ts app.ts context.ts openapi.ts descriptions.ts errors.ts
                         routes/{site,status,launch,distributors,distributor,epochs,accounts,issuer,
                                 policies,ledgers,tokens}.ts
                         middleware/{headers,log,rate-limit}.ts
                         flow.ts caching.ts page.ts stored-file.ts proofs.ts signatures.ts
                         preflight.ts directory.ts totals.ts epoch-state.ts engine.ts assets.ts policies.ts
services/indexer/src/    main.ts factory.ts contracts.ts events.ts times.ts token.ts jobs/{prune,verify-source}.ts
services/publisher/src/  main.ts plan.ts build.ts jobs.ts round.ts space.ts submit.ts upkeep.ts
services/attester/       fetch-engine.mjs src/{main,follow,review,engine,submit}.ts
services/ops/src/        main.ts command.ts context.ts commands/*.ts jobs/*.ts contracts/*.ts
                         autopilot/*.ts acceptance/**/*.ts
                         wallets.ts treasury.ts funding.ts gas.ts database.ts backup.ts
                         engines.ts holds.ts hidden.ts lockfile.ts rehearsal-chain.ts
services/ops/scripts/    create-wallets.mjs open-wallets.mjs set-environment.mjs
                         stack.mjs (seluruh Azara di workbench) shots.mjs
services/workbench/      Dockerfile run.mjs call.mjs (docs/11 §3)
services/rattle-forge/   Dockerfile forge.sh
services/chain/          Dockerfile serve.mjs (anvil, hanya rehearsal)
contracts/               docs/03, check-abi.ts limits.json mutate.mjs mutations.json
engine/                  rust/ vectors/ release.json verdict.json
apps/web/
  app/(site)/…           rute docs/08 §2
  app/(site)/launch/page.tsx   hanya staging dan rehearsal
  app/(site)/opening/page.tsx  sebelum production dibuka
  components/ui components/domain components/branch components/shell
  components/{create,claim,manage,policy}            halaman dengan dompet
  components/{distributor,epoch,recompute,status,launch,content,mdx}
  lib/api.ts lib/wagmi.ts lib/config.ts lib/errors.ts lib/format.ts lib/…
  lib/{claims,policy-form,recompute,og}/             logika tanpa React
  workers/recompute.worker.ts
  content/docs/*.mdx content/legal/*.mdx content/security.mdx
  proxy.ts               header dan CSP
```

## 3. Tanda tangan modul

```ts
// @azara/protocol
export function parsePolicy(input: unknown): Policy;                       // melempar POLICY_INVALID
export function canonicalizePolicy(p: Policy): string;                     // RFC 8785
export function hashPolicy(p: Policy): Hex;
export function writeLedger(input: LedgerInput): Uint8Array;               // mengurutkan, memvalidasi
export function hashLedger(bytes: Uint8Array): Hex;
export function computeEpoch(bytes: Uint8Array, onProgress?: (p: Progress) => void): EpochResult;
export function writeResult(r: EpochResult): Uint8Array;                   // azara-result,1
export function buildTree(leaves: readonly Uint8Array[], onProgress?: (done: number, of: number) => void): MerkleTree;  // daun belum diurutkan
export function proofFor(tree: MerkleTree, account: Address): Hex[];
export function verifyProof(root: Hex, leaf: Hex, proof: readonly Hex[]): boolean;
export function nextPeriod(a: { nextStart: bigint; safeTime: bigint; period: bigint }): { start: bigint; end: bigint; covered: number } | null;

type EpochResult = {
  dataHash: Hex; root: Hex; weightTotal: bigint; total: bigint; dust: bigint;
  payouts: { account: Address; weight: bigint; amount: bigint; treeIndex: number }[];
  tree: MerkleTree;
};
type Progress = { stage: "parse" | "weights" | "leaves" | "tree"; done: number; of: number };

// @azara/chain
export function readLogs(c: PublicClient, q: LogQuery, sink: (logs: Log[], upTo: bigint) => Promise<unknown>): Promise<void>;  // sink yang menjawab false menghentikannya
export function firstBlockAtOrAfter(c: PublicClient, timestamp: bigint, options?: { within?: bigint }): Promise<bigint>;
export function safeBlock(c: PublicClient, mode: SafeMode): Promise<{ number: bigint; timestamp: bigint }>;
export function balancesAt(view: TransferView, token: Address, block: bigint): Promise<Map<Address, bigint>>;  // satu potret dari TransferStore
export function reconcile(c: PublicClient, token: Address, expected: Map<Address, bigint>, seed: Hex, blockNumber: bigint): Promise<ReconcileReport>;
export function buildLedgerInput(ctx: SnapshotContext): Promise<LedgerInput>;
export class Outbox { enqueue(t: TxIntent): Promise<bigint>; pump(signal?: AbortSignal): Promise<boolean>; }  // false: masih menunggu receipt

// @azara/db
export function openDatabase(options: DatabaseOptions): Database;
type Database = { db: Db; close(): Promise<void>;
  withSingleton<T>(name: string, run: (signal: AbortSignal) => Promise<T>, options?: LockOptions): Promise<T> };  // advisory lock
```

## 4. ABI

Sudah lolos `parseAbi` viem 2.58.15. Suite `contracts` membandingkannya dengan artefak Foundry, dan selisih apa pun menggagalkan gerbang S3.

Nilai `statusOf`: `0 None, 1 Proposed, 2 Stale, 3 Review, 4 Open, 5 Ended, 6 Cancelled, 7 Closed`.

```ts
export const factoryAbi = parseAbi([
  "struct CreateParams { address owner; address asset; uint64 reviewPeriod; uint64 claimWindow; uint64 startAt; bytes32 policyHash; bytes32 salt; }",
  "function createDistributor(CreateParams p) external returns (address distributor)",
  "function createSplitter(address distributor, address beneficiary, uint16 shareBps) external returns (address splitter)",
  "function createDistributorWithSplitter(CreateParams p, address beneficiary, uint16 shareBps) external returns (address distributor, address splitter)",
  "function START_RANGE() external view returns (uint64)",
  "function publisher() external view returns (address)",
  "function attester() external view returns (address)",
  "function roleDelay() external view returns (uint64)",
  "function staleAfter() external view returns (uint64)",
  "function minReviewPeriod() external view returns (uint64)",
  "function maxReviewPeriod() external view returns (uint64)",
  "function minClaimWindow() external view returns (uint64)",
  "function maxClaimWindow() external view returns (uint64)",
  "function isDistributor(address account) external view returns (bool)",
  "function isSplitter(address account) external view returns (bool)",
  "event DistributorCreated(address indexed distributor, address indexed owner, address indexed asset, address creator, bytes32 policyHash, uint64 reviewPeriod, uint64 claimWindow, uint64 startAt)",
  "event SplitterCreated(address indexed splitter, address indexed distributor, address indexed beneficiary, uint16 shareBps)",
  "error InvalidConfig()",
  "error UnknownDistributor()",
]);
```

```ts
export const distributorAbi = parseAbi([
  "struct Epoch { bytes32 root; bytes32 dataHash; bytes32 policyHash; uint128 total; uint128 claimed; uint64 periodStart; uint64 periodEnd; uint64 proposedAt; uint64 claimableAt; uint64 expiresAt; uint8 stored; }",
  "struct Proposal { uint256 epochId; bytes32 root; bytes32 dataHash; uint128 total; uint256 pool; uint64 periodStart; uint64 periodEnd; uint64 startBlock; uint64 endBlock; uint32 recipients; string dataURI; }",
  "function available() external view returns (uint256)",
  "function epoch(uint256 id) external view returns (Epoch)",
  "function statusOf(uint256 id) external view returns (uint8)",
  "function leafOf(uint256 id, address account, uint256 amount) external view returns (bytes32)",
  "function propose(Proposal p) external",
  "function attest(uint256 id, bytes32 root, bytes32 dataHash) external",
  "function cancel(uint256 id) external",
  "function close(uint256 id) external",
  "function claim(uint256 id, address account, uint256 amount, bytes32[] proof) external",
  "function claimTo(uint256 id, uint256 amount, bytes32[] proof, address to) external",
  "function scheduleRoles(address newPublisher, address newAttester) external",
  "function cancelScheduledRoles() external",
  "function applyRoles() external",
  "function schedulePolicy(bytes32 newPolicyHash) external",
  "function cancelScheduledPolicy() external",
  "function rescue(address token, address to, uint256 amount) external",
  "function renounceOwnership() external pure",
  "function VERSION() external view returns (uint256)",
  "function factory() external view returns (address)",
  "function asset() external view returns (address)",
  "function reviewPeriod() external view returns (uint64)",
  "function claimWindow() external view returns (uint64)",
  "function roleDelay() external view returns (uint64)",
  "function staleAfter() external view returns (uint64)",
  "function publisher() external view returns (address)",
  "function attester() external view returns (address)",
  "function policyHash() external view returns (bytes32)",
  "function pendingRoles() external view returns (address publisher, address attester, uint64 effectiveAt)",
  "function pendingPolicy() external view returns (bytes32 policyHash, uint64 effectiveAt)",
  "function epochCount() external view returns (uint256)",
  "function reserved() external view returns (uint256)",
  "function nextPeriodStart() external view returns (uint64)",
  "function hasClaimed(uint256 epochId, address account) external view returns (bool)",
  "function owner() external view returns (address)",
  "function pendingOwner() external view returns (address)",
  "function transferOwnership(address newOwner) external",
  "function acceptOwnership() external",
  "event Funded(address indexed from, uint256 amount)",
  "event EpochProposed(uint256 indexed epochId, bytes32 root, bytes32 dataHash, uint256 total, uint256 pool)",
  "event EpochContext(uint256 indexed epochId, uint64 periodStart, uint64 periodEnd, uint64 startBlock, uint64 endBlock, uint32 recipients, bytes32 policyHash, string dataURI)",
  "event EpochAttested(uint256 indexed epochId, uint64 claimableAt, uint64 expiresAt)",
  "event EpochCancelled(uint256 indexed epochId, address indexed by)",
  "event EpochClosed(uint256 indexed epochId, uint256 returned)",
  "event Claimed(uint256 indexed epochId, address indexed account, address to, uint256 amount)",
  "event RolesScheduled(address publisher, address attester, uint64 effectiveAt)",
  "event RolesApplied(address publisher, address attester)",
  "event RolesScheduleCancelled()",
  "event PolicyScheduled(bytes32 policyHash, uint64 effectiveAt)",
  "event PolicyApplied(bytes32 policyHash)",
  "event PolicyScheduleCancelled()",
  "event ForeignAssetRescued(address indexed token, address indexed to, uint256 amount)",
  "error NotPublisher()",
  "error NotAttester()",
  "error NotAllowed()",
  "error InvalidRoles()",
  "error InvalidPolicy()",
  "error InvalidProposal()",
  "error EpochPending(uint256 epochId)",
  "error WrongStatus(uint256 epochId, uint8 status)",
  "error RootMismatch()",
  "error InsufficientFunds()",
  "error AlreadyClaimed()",
  "error InvalidProof()",
  "error ExceedsTotal()",
  "error InvalidRecipient()",
  "error TransferFailed()",
  "error NothingScheduled()",
  "error TooEarly()",
  "error AssetMismatch()",
  "error CannotRescueAsset()",
  "error RenounceDisabled()",
  "event OwnershipTransferStarted(address indexed previousOwner, address indexed newOwner)",
  "event OwnershipTransferred(address indexed previousOwner, address indexed newOwner)",
  "error OwnableUnauthorizedAccount(address account)",
  "receive() external payable",
]);
```

```ts
export const splitterAbi = parseAbi([
  "function pending() external view returns (uint256)",
  "function release() external",
  "function withdraw() external",
  "function transferBeneficiary(address to) external",
  "function acceptBeneficiary() external",
  "function rescue(address token, uint256 amount) external",
  "function BPS() external view returns (uint256)",
  "function distributor() external view returns (address)",
  "function asset() external view returns (address)",
  "function shareBps() external view returns (uint16)",
  "function beneficiary() external view returns (address)",
  "function pendingBeneficiary() external view returns (address)",
  "function owed() external view returns (uint256)",
  "function totalReceived() external view returns (uint256)",
  "function totalShared() external view returns (uint256)",
  "event Released(uint256 received, uint256 shared)",
  "event Withdrawn(address indexed beneficiary, uint256 amount)",
  "event BeneficiaryTransferStarted(address indexed from, address indexed to)",
  "event BeneficiaryTransferred(address indexed from, address indexed to)",
  "event ForeignAssetRescued(address indexed token, uint256 amount)",
  "error InvalidConfig()",
  "error AssetMismatch()",
  "error NothingToRelease()",
  "error NotBeneficiary()",
  "error TransferFailed()",
  "error CannotRescueAsset()",
  "receive() external payable",
]);
```

## 5. Jebakan yang sudah diketahui

**Umum**
- Komputer kerja mungkin Windows. Skrip lokal ditulis dalam Node (`.mjs`), bukan Bash. Skrip di container dipanggil dengan `sh skrip.sh` atau `bash skrip.sh`, jangan mengandalkan bit *executable*.
- `JSON.stringify` gagal pada `bigint`. Pakai serializer bersama, jangan menambal `BigInt.prototype`.
- `numeric` dari Postgres datang sebagai string. Ubah ke `bigint` di satu tempat, yaitu `packages/db`.
- `@noble/hashes` v2 memakai jalur impor berakhiran `.js`, misalnya `@noble/hashes/sha3.js`. Yang dipakai adalah `keccak_256`, **bukan** `sha3_256`.
- Mengurutkan alamat: huruf kecil, perbandingan byte. Jangan `localeCompare`.

**Railway**
- Dengarkan di `::` pada `PORT`. Jaringan privat antar-service memakai IPv6 di sebagian project.
- *Advisory lock* harus memakai koneksi khusus, bukan dari pool.
- Berkas di container hilang saat deploy ulang. Yang harus bertahan ditaruh di database atau volume.
- Kode keluar `railway ssh` tidak dijelaskan di dokumentasinya. Pembungkus `workbench` mencetak baris terakhir `EXIT:<kode>` dan skrip pemanggil membaca baris itu.
- Service `ops` yang selesai tidak boleh dianggap *crash*. Setel kebijakan restart `NEVER` untuk perintah sekali jalan dan `ON_FAILURE` untuk `autopilot`.

**Next.js 16**
- `middleware.ts` menjadi `proxy.ts`. `params` dan `searchParams` berupa Promise.
- CSP dengan nonce mewajibkan halaman dirender dinamis. Karena itu **semua rute dinamis**, dan yang di-cache adalah datanya (`fetch` dengan `revalidate`), bukan HTML.
- Web Worker: `new Worker(new URL("../workers/recompute.worker.ts", import.meta.url), { type: "module" })`. CSP butuh `worker-src 'self' blob:`.
- wagmi hanya dimuat di rute yang butuh dompet, lewat `next/dynamic`.

**viem dan chain**
- Urutkan log menurut `blockNumber` lalu `logIndex` setelah menggabungkan potongan.
- `getLogs` yang ditolak bisa berupa galat, jawaban terpotong, atau batas waktu. Ketiganya memicu pembagian rentang.
- `simulateContract` sebelum setiap kirim. Terjemahkan revert dengan ABI, bukan dengan mencocokkan teks.
- Penerima `claim` bisa kontrak. Perkiraan gas harus dari simulasi, bukan angka tetap.

**Foundry**
- `vm.readFile` butuh `fs_permissions = [{ access = "read", path = "../engine/vectors" }]`.
- `deployCodeTo` menjalankan constructor di alamat pilihan, jadi `address(this)` cocok dengan vektor.
- Di `ops`, pasang versi Foundry yang dikunci, dan cocokkan SHA-256-nya.

**anvil (`rehearsal`)**
- Jangan fork RPC publik, karena state lama ditolak. Mulai dari chain kosong dengan `--chain-id 46630 --block-time 1 --state /data/state.json`.
- Multicall3: baca kode dari testnet dengan `eth_getCode`, pasang dengan `anvil_setCode` di alamat yang sama.
- WETH: pakai kontrak uji sendiri, karena WETH asli berada di belakang proxy.
- Tag `safe` di anvil tidak mewakili chain asli. Pakai `SAFE_MODE=age`, `SAFE_LAG_SECONDS=5`.

## 6. Dockerfile acuan (service Node)

```dockerfile
FROM node:24-slim AS build
WORKDIR /repo
RUN corepack enable
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json .npmrc ./
COPY packages packages
COPY services services
RUN pnpm install --frozen-lockfile
RUN pnpm --filter @azara/api run build

FROM node:24-slim
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build /repo/services/api/dist ./dist
USER node
CMD ["node", "--enable-source-maps", "dist/main.js"]
```

`pg` dan `pg-boss` ikut dibundel. Modul opsional `pg-native` ditandai `external`. Image attester menambah tahap yang mengunduh biner mesin dan memeriksa SHA-256.

Bila `corepack` tidak ada di image Node yang dipakai, pasang pnpm versi terkunci lewat `npm i -g pnpm@<versi>`.

## 7. Matriks fitur ke kode dan uji

| Fitur | Kontrak | Backend | Web | Uji |
|---|---|---|---|---|
| F1 Create | `AzaraFactory` | `POST /v1/policies`, preflight | `/create` | C1, C5, C13, W4–W6 |
| F2 Fund | `receive`, `Transfer` | indexer | Kartu pendanaan | C2 |
| F3 Automatic epochs | `propose`, `attest` | publisher, attester | Garis waktu | C3, C9, F1–F5 |
| F4 Claim | `claim`, `claimTo` | payouts, proof | `/claim` | C4, C15, W8–W10 |
| F5 Public page | views | `GET /v1/distributors/…` | `/d/[address]` | W7 |
| F6 Verify | `epoch` | ledgers | Recompute, `/verify`, CLI | F2, W11, W12 |
| F7 Splitter | `RevenueSplitter` | indexer, `release` | Wizard langkah 4 | C14 |
| F8 Manage | `cancel`, `schedule*` | retry, profile | `/manage` | C8, C11, C12, W13 |
| F9 Developer | ABI | OpenAPI, ledgers | `/docs` | `api`, CLI |
| F10 Status | n/a | `/v1/status` | `/status` | W2, F3 |

S11 menuntut setiap baris punya bukti lulus.
