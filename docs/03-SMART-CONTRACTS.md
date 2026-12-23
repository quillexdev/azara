# 03 · Smart contract

> Perilaku dan ABI (`17` §4) bersifat mengikat. Sumber di bawah ditulis sebelum pernah dikompilasi. Yang berlaku adalah `contracts/src`: tulisannya diperbaiki di S3 agar lolos compiler, dan beberapa hal dibuat lebih ketat (`16` D-26, D-91, D-92, D-93).

## 1. Ringkasan

| Kontrak | Tugas | Admin |
|---|---|---|
| `AzaraFactory` | Membuat distributor dan splitter, menyimpan daftar resmi | Tidak ada owner |
| `AzaraDistributor` | Memegang dana satu proyek, mencatat epoch, membayar klaim | Issuer, dengan kuasa terbatas |
| `RevenueSplitter` | Membagi pendapatan dengan persentase tetap | Beneficiary, hanya untuk bagiannya |

Tidak ada proxy, upgrade, pause, atau fungsi tarik dana oleh admin.

**Kenapa bukan clone murah (EIP-1167)?** Penerimaan ETH lewat `transfer` atau `send` hanya membawa 2.300 gas. `delegatecall` ke alamat yang belum diakses dalam transaksi itu sudah memakan 2.600 gas, jadi clone gagal menerima fee dari kontrak yang memakai cara lama. Distributor dideploy penuh dan konfigurasinya `immutable`.

## 2. Kuasa tiap peran

| Tindakan | Publisher | Attester | Issuer (owner) | Siapa saja |
|---|:-:|:-:|:-:|:-:|
| Mengusulkan epoch | ✓ | | | |
| Menyetujui epoch | | ✓ | | |
| Membatalkan sebelum klaim dibuka | ✓ | ✓ | ✓ | Hanya bila basi |
| Mengklaim untuk pemilik jatah | ✓ | ✓ | ✓ | ✓ |
| Mengirim klaim ke alamat lain | | | | Hanya pemilik jatah |
| Menutup epoch yang jendelanya habis | ✓ | ✓ | ✓ | ✓ |
| Menjadwalkan policy atau peran baru | | | ✓ (ada jeda) | |
| Menarik dana aset payout | | | | |

Policy yang sudah diumumkan tidak bisa ditarik atau diganti lagi begitu periode pertamanya mulai (§3).

**Batas yang harus dijelaskan jujur di UI:** issuer bisa menjadwalkan publisher dan attester baru. Setelah jeda peran lewat, issuer yang menguasai keduanya bisa mengarahkan dana yang *belum* dialokasikan. Policy baru yang hanya membayar alamat issuer sendiri berakibat sama, dan operator Azara tetap menjalankannya. Karena itu jeda dan perubahan yang tertunda ditampilkan mencolok di halaman publik.

## 3. Status epoch

```mermaid
stateDiagram-v2
  [*] --> Proposed: propose
  Proposed --> Review: attest
  Proposed --> Stale: staleAfter lewat
  Proposed --> Cancelled: cancel
  Stale --> Cancelled: cancel (siapa saja)
  Review --> Cancelled: cancel
  Review --> Open: reviewPeriod lewat
  Open --> Ended: claimWindow lewat
  Ended --> Closed: close (siapa saja)
```

Aturan:
- Hanya **satu** epoch boleh berada di `Proposed`, `Stale`, atau `Review`. Epoch baru diusulkan setelah yang terakhir `Open`, `Ended`, `Closed`, atau `Cancelled`.
- Periode bersambung: `periodStart` epoch baru harus sama dengan `periodEnd` epoch valid terakhir. Pembatalan mengembalikan titik itu, jadi periode yang batal bisa diusulkan ulang dengan ID baru.
- `total` adalah jumlah semua payout, bukan pool. Sisa pembulatan tidak pernah dicadangkan dan ikut epoch berikutnya.
- Policy baru aktif otomatis pada epoch pertama yang `periodStart`-nya ≥ waktu efektif.
- Begitu periode itu mulai, issuer tidak bisa lagi menarik atau menggantinya: `cancelScheduledPolicy` gagal dengan `NothingScheduled`, dan `schedulePolicy` lebih dulu memberlakukan policy yang sudah diumumkan. Selama epoch sebelumnya masih bisa dibatalkan (`Proposed`, `Stale`, `Review`), keduanya gagal dengan `EpochPending`, karena pembatalan menggeser awal periode kembali ke masa policy lama. Tanpa aturan ini, issuer bisa melihat saldo semua orang dulu, lalu memilih policy mana yang berlaku. Yang menentukan adalah awal periode berikutnya di kontrak, bukan jam: sebelum epoch terakhir di bawah policy lama diusulkan, atau setelah epoch itu dibatalkan, awal itu masih berada di masa policy lama, jadi policy yang diumumkan masih bisa ditarik atau diganti.
- Policy baru hanya bisa mulai setelah sebuah epoch menutup semua periode sebelumnya. Epoch terakhir itu tidak menunggu `minPool` lama (`04` §2).

## 4. Parameter

| Parameter | Mainnet | Testnet | Rehearsal |
|---|---|---|---|
| `roleDelay` (jeda policy dan peran) | 7 hari | 10 menit | 2 menit |
| `staleAfter` | 3 hari | 30 menit | 2 menit |
| `minReviewPeriod` / `maxReviewPeriod` | 12 jam / 7 hari | 2 menit / 7 hari | 15 detik / 7 hari |
| `minClaimWindow` / `maxClaimWindow` | 30 hari / 365 hari | 10 menit / 365 hari | 60 detik / 365 hari |
| Bawaan wizard: review / klaim | 24 jam / 90 hari | 5 menit / 1 hari | 15 detik / 10 menit |

UI mewajibkan `reviewPeriod < periodSeconds`. Untuk jadwal harian, bawaannya 12 jam.

## 5. Daun Merkle

```
leaf = keccak256(bytes.concat(keccak256(abi.encode(
         uint256 chainId, address distributor, uint256 epochId, address account, uint256 amount))))
```

Chain, distributor, dan epoch ikut di-hash supaya proof tidak bisa dipakai di tempat lain. Format pohonnya `standard-v1` milik OpenZeppelin.

## 6. `AzaraDistributor.sol`

```solidity
// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {MerkleProof} from "@openzeppelin/contracts/utils/cryptography/MerkleProof.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

/// @title AzaraDistributor
/// @notice Holds one project's payout funds. An epoch becomes claimable only after the publisher
///         proposes it, a separate attester confirms the same root, and a review period passes.
///         Funds in the payout asset leave this contract only through claims.
contract AzaraDistributor is Ownable2Step, ReentrancyGuard {
    using SafeERC20 for IERC20;

    enum Status { None, Proposed, Stale, Review, Open, Ended, Cancelled, Closed }
    enum Stored { None, Proposed, Attested, Cancelled, Closed }

    struct Config {
        address owner;
        address asset; // address(0) means native ETH
        address publisher;
        address attester;
        uint64 reviewPeriod;
        uint64 claimWindow;
        uint64 roleDelay;
        uint64 staleAfter;
        uint64 startAt;
        bytes32 policyHash;
    }

    struct Epoch {
        bytes32 root;
        bytes32 dataHash;
        bytes32 policyHash;
        uint128 total;
        uint128 claimed;
        uint64 periodStart;
        uint64 periodEnd;
        uint64 proposedAt;
        uint64 claimableAt;
        uint64 expiresAt;
        Stored stored;
    }

    struct Proposal {
        uint256 epochId;
        bytes32 root;
        bytes32 dataHash; // keccak256 of the ledger file
        uint128 total;
        uint256 pool;
        uint64 periodStart;
        uint64 periodEnd;
        uint64 startBlock;
        uint64 endBlock;
        uint32 recipients;
        string dataURI;
    }

    struct PendingRoles { address publisher; address attester; uint64 effectiveAt; }
    struct PendingPolicy { bytes32 policyHash; uint64 effectiveAt; }

    uint256 public constant VERSION = 1;

    address public immutable factory;
    address public immutable asset;
    uint64 public immutable reviewPeriod;
    uint64 public immutable claimWindow;
    uint64 public immutable roleDelay;
    uint64 public immutable staleAfter;

    address public publisher;
    address public attester;
    bytes32 public policyHash;
    PendingRoles public pendingRoles;
    PendingPolicy public pendingPolicy;

    uint256 public epochCount;
    uint256 public reserved;
    uint64 public nextPeriodStart;

    mapping(uint256 epochId => Epoch) private _epochs;
    mapping(uint256 epochId => mapping(address account => bool)) public hasClaimed;

    event Funded(address indexed from, uint256 amount);
    event EpochProposed(uint256 indexed epochId, bytes32 root, bytes32 dataHash, uint256 total, uint256 pool);
    event EpochContext(uint256 indexed epochId, uint64 periodStart, uint64 periodEnd, uint64 startBlock,
        uint64 endBlock, uint32 recipients, bytes32 policyHash, string dataURI);
    event EpochAttested(uint256 indexed epochId, uint64 claimableAt, uint64 expiresAt);
    event EpochCancelled(uint256 indexed epochId, address indexed by);
    event EpochClosed(uint256 indexed epochId, uint256 returned);
    event Claimed(uint256 indexed epochId, address indexed account, address to, uint256 amount);
    event RolesScheduled(address publisher, address attester, uint64 effectiveAt);
    event RolesApplied(address publisher, address attester);
    event RolesScheduleCancelled();
    event PolicyScheduled(bytes32 policyHash, uint64 effectiveAt);
    event PolicyApplied(bytes32 policyHash);
    event PolicyScheduleCancelled();
    event ForeignAssetRescued(address indexed token, address indexed to, uint256 amount);

    error NotPublisher();
    error NotAttester();
    error NotAllowed();
    error InvalidRoles();
    error InvalidPolicy();
    error InvalidProposal();
    error EpochPending(uint256 epochId);
    error WrongStatus(uint256 epochId, Status status);
    error RootMismatch();
    error InsufficientFunds();
    error AlreadyClaimed();
    error InvalidProof();
    error ExceedsTotal();
    error InvalidRecipient();
    error TransferFailed();
    error NothingScheduled();
    error TooEarly();
    error AssetMismatch();
    error CannotRescueAsset();
    error RenounceDisabled();

    constructor(Config memory c) Ownable(c.owner) {
        _checkRoles(c.publisher, c.attester);
        if (c.policyHash == bytes32(0)) revert InvalidPolicy();
        factory = msg.sender;
        asset = c.asset;
        reviewPeriod = c.reviewPeriod;
        claimWindow = c.claimWindow;
        roleDelay = c.roleDelay;
        staleAfter = c.staleAfter;
        publisher = c.publisher;
        attester = c.attester;
        policyHash = c.policyHash;
        nextPeriodStart = c.startAt;
    }

    /// @dev Kept small so that it fits in the 2,300 gas of a plain `transfer`.
    receive() external payable {
        if (asset != address(0)) revert AssetMismatch();
        emit Funded(msg.sender, msg.value);
    }

    // ---------------------------------------------------------------- views

    /// @notice Funds that no epoch has reserved.
    function available() public view returns (uint256) {
        uint256 held = asset == address(0) ? address(this).balance : IERC20(asset).balanceOf(address(this));
        return held > reserved ? held - reserved : 0;
    }

    function epoch(uint256 id) external view returns (Epoch memory) {
        return _epochs[id];
    }

    function statusOf(uint256 id) public view returns (Status) {
        Epoch storage e = _epochs[id];
        Stored s = e.stored;
        if (s == Stored.None) return Status.None;
        if (s == Stored.Cancelled) return Status.Cancelled;
        if (s == Stored.Closed) return Status.Closed;
        if (s == Stored.Proposed) {
            return block.timestamp > uint256(e.proposedAt) + staleAfter ? Status.Stale : Status.Proposed;
        }
        if (block.timestamp < e.claimableAt) return Status.Review;
        return block.timestamp < e.expiresAt ? Status.Open : Status.Ended;
    }

    function leafOf(uint256 id, address account, uint256 amount) public view returns (bytes32) {
        return keccak256(bytes.concat(keccak256(abi.encode(block.chainid, address(this), id, account, amount))));
    }

    // ---------------------------------------------------------------- epochs

    function propose(Proposal calldata p) external {
        if (msg.sender != publisher) revert NotPublisher();
        uint256 last = epochCount;
        _requireSettled(last);
        if (
            p.epochId != last + 1 || p.root == bytes32(0) || p.dataHash == bytes32(0) || p.total == 0
                || p.total > p.pool || p.recipients == 0 || p.startBlock >= p.endBlock
                || p.periodStart != nextPeriodStart || p.periodEnd <= p.periodStart || p.periodEnd > block.timestamp
        ) revert InvalidProposal();
        if (p.pool > available()) revert InsufficientFunds();

        _applyPolicy(p.periodStart);

        epochCount = p.epochId;
        reserved += p.total;
        nextPeriodStart = p.periodEnd;

        Epoch storage e = _epochs[p.epochId];
        e.root = p.root;
        e.dataHash = p.dataHash;
        e.policyHash = policyHash;
        e.total = p.total;
        e.periodStart = p.periodStart;
        e.periodEnd = p.periodEnd;
        e.proposedAt = uint64(block.timestamp);
        e.stored = Stored.Proposed;

        emit EpochProposed(p.epochId, p.root, p.dataHash, p.total, p.pool);
        emit EpochContext(
            p.epochId, p.periodStart, p.periodEnd, p.startBlock, p.endBlock, p.recipients, policyHash, p.dataURI
        );
    }

    /// @notice Confirms a proposal. The caller repeats both hashes, so it can't confirm something else by mistake.
    function attest(uint256 id, bytes32 root, bytes32 dataHash) external {
        if (msg.sender != attester) revert NotAttester();
        _requireStatus(id, Status.Proposed);
        Epoch storage e = _epochs[id];
        if (e.root != root || e.dataHash != dataHash) revert RootMismatch();
        uint64 claimableAt = uint64(block.timestamp) + reviewPeriod;
        uint64 expiresAt = claimableAt + claimWindow;
        e.claimableAt = claimableAt;
        e.expiresAt = expiresAt;
        e.stored = Stored.Attested;
        emit EpochAttested(id, claimableAt, expiresAt);
    }

    /// @notice Stops an epoch before claims open. Either service key or the owner can do this alone.
    function cancel(uint256 id) external {
        Status s = statusOf(id);
        if (s == Status.Proposed || s == Status.Review) {
            if (msg.sender != owner() && msg.sender != publisher && msg.sender != attester) revert NotAllowed();
        } else if (s != Status.Stale) {
            revert WrongStatus(id, s);
        }
        Epoch storage e = _epochs[id];
        e.stored = Stored.Cancelled;
        reserved -= e.total;
        nextPeriodStart = e.periodStart;
        emit EpochCancelled(id, msg.sender);
    }

    /// @notice Releases what nobody claimed. It stays here and joins a later epoch.
    function close(uint256 id) external {
        _requireStatus(id, Status.Ended);
        Epoch storage e = _epochs[id];
        uint256 returned = uint256(e.total) - e.claimed;
        e.stored = Stored.Closed;
        reserved -= returned;
        emit EpochClosed(id, returned);
    }

    // ---------------------------------------------------------------- claims

    /// @notice Anyone may call this. The funds always go to `account`.
    function claim(uint256 id, address account, uint256 amount, bytes32[] calldata proof) external nonReentrant {
        _claim(id, account, amount, proof, account);
    }

    /// @notice Lets an account that can't receive the asset send its own payout elsewhere.
    function claimTo(uint256 id, uint256 amount, bytes32[] calldata proof, address to) external nonReentrant {
        if (to == address(0) || to == address(this)) revert InvalidRecipient();
        _claim(id, msg.sender, amount, proof, to);
    }

    function _claim(uint256 id, address account, uint256 amount, bytes32[] calldata proof, address to) private {
        _requireStatus(id, Status.Open);
        if (hasClaimed[id][account]) revert AlreadyClaimed();
        Epoch storage e = _epochs[id];
        if (!MerkleProof.verifyCalldata(proof, e.root, leafOf(id, account, amount))) revert InvalidProof();
        uint256 claimed = uint256(e.claimed) + amount;
        if (claimed > e.total) revert ExceedsTotal();

        hasClaimed[id][account] = true;
        e.claimed = uint128(claimed);
        reserved -= amount;
        emit Claimed(id, account, to, amount);

        if (asset == address(0)) {
            (bool ok,) = to.call{value: amount}("");
            if (!ok) revert TransferFailed();
        } else {
            IERC20(asset).safeTransfer(to, amount);
        }
    }

    // ---------------------------------------------------------------- owner

    function scheduleRoles(address newPublisher, address newAttester) external onlyOwner {
        _checkRoles(newPublisher, newAttester);
        uint64 effectiveAt = uint64(block.timestamp) + roleDelay;
        pendingRoles = PendingRoles(newPublisher, newAttester, effectiveAt);
        emit RolesScheduled(newPublisher, newAttester, effectiveAt);
    }

    function cancelScheduledRoles() external onlyOwner {
        if (pendingRoles.effectiveAt == 0) revert NothingScheduled();
        delete pendingRoles;
        emit RolesScheduleCancelled();
    }

    /// @notice Anyone may apply roles once the delay has passed.
    function applyRoles() external {
        PendingRoles memory next = pendingRoles;
        if (next.effectiveAt == 0) revert NothingScheduled();
        if (block.timestamp < next.effectiveAt) revert TooEarly();
        delete pendingRoles;
        publisher = next.publisher;
        attester = next.attester;
        emit RolesApplied(next.publisher, next.attester);
    }

    /// @notice Announces a new policy. It applies to the first period that starts after `roleDelay`, and
    ///         replaces an announced one whose first period hasn't begun.
    function schedulePolicy(bytes32 newPolicyHash) external onlyOwner {
        if (newPolicyHash == bytes32(0)) revert InvalidPolicy();
        _applyDuePolicy();
        uint64 effectiveAt = uint64(block.timestamp) + roleDelay;
        pendingPolicy = PendingPolicy(newPolicyHash, effectiveAt);
        emit PolicyScheduled(newPolicyHash, effectiveAt);
    }

    /// @notice Takes an announced policy back, as long as its first period hasn't begun.
    function cancelScheduledPolicy() external onlyOwner {
        _applyDuePolicy();
        if (pendingPolicy.effectiveAt == 0) revert NothingScheduled();
        delete pendingPolicy;
        emit PolicyScheduleCancelled();
    }

    /// @notice Returns tokens sent here by mistake. The payout asset can never leave this way.
    function rescue(address token, address to, uint256 amount) external onlyOwner nonReentrant {
        if (token == asset) revert CannotRescueAsset();
        if (to == address(0)) revert InvalidRecipient();
        emit ForeignAssetRescued(token, to, amount);
        if (token == address(0)) {
            (bool ok,) = to.call{value: amount}("");
            if (!ok) revert TransferFailed();
        } else {
            IERC20(token).safeTransfer(to, amount);
        }
    }

    function renounceOwnership() public pure override {
        revert RenounceDisabled();
    }

    // ---------------------------------------------------------------- internal

    function _requireSettled(uint256 id) private view {
        Status s = statusOf(id); // None before the first epoch
        if (s == Status.Proposed || s == Status.Stale || s == Status.Review) revert EpochPending(id);
    }

    /// @dev Puts the announced policy into force if its first period has begun.
    function _applyDuePolicy() private {
        uint64 start = nextPeriodStart;
        uint64 effectiveAt = pendingPolicy.effectiveAt;
        if (effectiveAt == 0 || start < effectiveAt || block.timestamp < start) return;
        _requireSettled(epochCount); // a cancellation would move `start` back into the old policy's time
        _applyPolicy(start);
    }

    function _applyPolicy(uint64 periodStart) private {
        PendingPolicy memory next = pendingPolicy;
        if (next.effectiveAt == 0 || periodStart < next.effectiveAt) return;
        policyHash = next.policyHash;
        delete pendingPolicy;
        emit PolicyApplied(next.policyHash);
    }

    function _checkRoles(address p, address a) private pure {
        if (p == address(0) || a == address(0) || p == a) revert InvalidRoles();
    }

    function _requireStatus(uint256 id, Status wanted) private view {
        Status s = statusOf(id);
        if (s != wanted) revert WrongStatus(id, s);
    }
}
```

Catatan implementasi:
- `renounceOwnership` di OpenZeppelin adalah `public virtual onlyOwner`. Bila compiler menolak perubahan mutabilitas ke `pure`, pakai `view`.
- `block.number` di Robinhood Chain mengembalikan perkiraan blok L1. Kontrak ini sengaja tidak memakainya. Nomor blok L2 datang dari `Proposal`.
- `Funded` hanya mencatat ETH. Dana ERC-20 dicatat indexer dari event `Transfer`.

## 7. `RevenueSplitter.sol`

```solidity
// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

/// @title RevenueSplitter
/// @notice Sends a fixed share of everything it receives to a distributor. The share can never change.
///         The rest is credited to the beneficiary and withdrawn separately. If one of the two can't
///         receive funds, the other still gets its part.
contract RevenueSplitter is ReentrancyGuard {
    using SafeERC20 for IERC20;

    uint256 public constant BPS = 10_000;

    address public immutable distributor;
    address public immutable asset;
    uint16 public immutable shareBps;

    address public beneficiary;
    address public pendingBeneficiary;
    uint256 public owed;
    uint256 public totalReceived;
    uint256 public totalShared; // what the distributor has got
    uint256 private _unsent; // its part of earlier releases that it couldn't receive, still pending

    event Released(uint256 received, uint256 shared);
    event Withdrawn(address indexed beneficiary, uint256 amount);
    event BeneficiaryTransferStarted(address indexed from, address indexed to);
    event BeneficiaryTransferred(address indexed from, address indexed to);
    event ForeignAssetRescued(address indexed token, uint256 amount);

    error InvalidConfig();
    error AssetMismatch();
    error NothingToRelease();
    error NotBeneficiary();
    error TransferFailed();
    error CannotRescueAsset();

    constructor(address distributor_, address asset_, address beneficiary_, uint16 shareBps_) {
        if (distributor_ == address(0) || beneficiary_ == address(0) || shareBps_ == 0 || shareBps_ > BPS) {
            revert InvalidConfig();
        }
        distributor = distributor_;
        asset = asset_;
        beneficiary = beneficiary_;
        shareBps = shareBps_;
    }

    receive() external payable {
        if (asset != address(0)) revert AssetMismatch();
    }

    function pending() public view returns (uint256) {
        uint256 held = asset == address(0) ? address(this).balance : IERC20(asset).balanceOf(address(this));
        return held > owed ? held - owed : 0;
    }

    /// @notice Anyone may call this. The distributor's share is rounded up. If the distributor can't
    ///         receive it, for example because the asset has frozen its address, the share waits here
    ///         for the next release.
    function release() external nonReentrant {
        uint256 waiting = pending();
        if (waiting == 0) revert NothingToRelease();
        uint256 received = waiting > _unsent ? waiting - _unsent : 0;
        uint256 rest = received - Math.mulDiv(received, shareBps, BPS, Math.Rounding.Ceil);
        uint256 shared = waiting - rest;
        owed += rest;
        totalReceived += received;
        if (_sendToDistributor(shared)) {
            _unsent = 0;
            totalShared += shared;
            emit Released(received, shared);
        } else {
            if (received == 0) revert TransferFailed(); // nothing has changed since the last attempt
            _unsent = shared;
            emit Released(received, 0);
        }
    }

    /// @notice Anyone may trigger this. The funds always go to the beneficiary.
    function withdraw() external nonReentrant {
        uint256 amount = owed;
        if (amount == 0) revert NothingToRelease();
        owed = 0;
        emit Withdrawn(beneficiary, amount);
        _send(beneficiary, amount);
    }

    function transferBeneficiary(address to) external {
        if (msg.sender != beneficiary) revert NotBeneficiary();
        pendingBeneficiary = to;
        emit BeneficiaryTransferStarted(msg.sender, to);
    }

    function acceptBeneficiary() external {
        if (msg.sender != pendingBeneficiary) revert NotBeneficiary();
        emit BeneficiaryTransferred(beneficiary, msg.sender);
        beneficiary = msg.sender;
        delete pendingBeneficiary;
    }

    function rescue(address token, uint256 amount) external nonReentrant {
        if (msg.sender != beneficiary) revert NotBeneficiary();
        if (token == asset) revert CannotRescueAsset();
        emit ForeignAssetRescued(token, amount);
        if (token == address(0)) {
            (bool ok,) = msg.sender.call{value: amount}("");
            if (!ok) revert TransferFailed();
        } else {
            IERC20(token).safeTransfer(msg.sender, amount);
        }
    }

    /// @dev Says whether the shared asset has arrived, instead of failing.
    function _sendToDistributor(uint256 amount) private returns (bool sent) {
        if (asset != address(0)) return IERC20(asset).trySafeTransfer(distributor, amount);
        (sent,) = distributor.call{value: amount}("");
    }

    function _send(address to, uint256 amount) private {
        if (asset == address(0)) {
            (bool ok,) = to.call{value: amount}("");
            if (!ok) revert TransferFailed();
        } else {
            IERC20(asset).safeTransfer(to, amount);
        }
    }
}
```

Token lain yang masuk ke splitter **tidak** ikut dibagi. UI wajib menyebutkannya: "Only {asset} is shared. Other tokens belong to the beneficiary."

## 8. `AzaraFactory.sol`

```solidity
// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {AzaraDistributor} from "./AzaraDistributor.sol";
import {RevenueSplitter} from "./RevenueSplitter.sol";

/// @title AzaraFactory
/// @notice Deploys distributors and splitters. It has no owner and holds no funds.
contract AzaraFactory {
    struct Limits {
        uint64 roleDelay;
        uint64 staleAfter;
        uint64 minReviewPeriod;
        uint64 maxReviewPeriod;
        uint64 minClaimWindow;
        uint64 maxClaimWindow;
    }

    struct CreateParams {
        address owner;
        address asset;
        uint64 reviewPeriod;
        uint64 claimWindow;
        uint64 startAt;
        bytes32 policyHash;
        bytes32 salt;
    }

    uint64 public constant START_RANGE = 31 days;

    address public immutable publisher;
    address public immutable attester;
    uint64 public immutable roleDelay;
    uint64 public immutable staleAfter;
    uint64 public immutable minReviewPeriod;
    uint64 public immutable maxReviewPeriod;
    uint64 public immutable minClaimWindow;
    uint64 public immutable maxClaimWindow;

    mapping(address => bool) public isDistributor;
    mapping(address => bool) public isSplitter;
    mapping(address => uint256) private _splittersOf; // makes the address of an account's next splitter unique

    event DistributorCreated(address indexed distributor, address indexed owner, address indexed asset,
        address creator, bytes32 policyHash, uint64 reviewPeriod, uint64 claimWindow, uint64 startAt);
    event SplitterCreated(address indexed splitter, address indexed distributor, address indexed beneficiary, uint16 shareBps);

    error InvalidConfig();
    error UnknownDistributor();

    constructor(address publisher_, address attester_, Limits memory l) {
        if (
            publisher_ == address(0) || attester_ == address(0) || publisher_ == attester_ || l.roleDelay == 0
                || l.staleAfter == 0 || l.minReviewPeriod == 0 || l.minReviewPeriod > l.maxReviewPeriod
                || l.minClaimWindow == 0 || l.minClaimWindow > l.maxClaimWindow
        ) revert InvalidConfig();
        publisher = publisher_;
        attester = attester_;
        roleDelay = l.roleDelay;
        staleAfter = l.staleAfter;
        minReviewPeriod = l.minReviewPeriod;
        maxReviewPeriod = l.maxReviewPeriod;
        minClaimWindow = l.minClaimWindow;
        maxClaimWindow = l.maxClaimWindow;
    }

    function createDistributor(CreateParams calldata p) public returns (address distributor) {
        if (
            p.owner == address(0) || p.policyHash == bytes32(0) || p.reviewPeriod < minReviewPeriod
                || p.reviewPeriod > maxReviewPeriod || p.claimWindow < minClaimWindow || p.claimWindow > maxClaimWindow
                || p.startAt + START_RANGE < block.timestamp || p.startAt > block.timestamp + START_RANGE
                || (p.asset != address(0) && p.asset.code.length == 0)
        ) revert InvalidConfig();

        AzaraDistributor d = new AzaraDistributor{salt: keccak256(abi.encode(msg.sender, p.salt))}(
            AzaraDistributor.Config({
                owner: p.owner,
                asset: p.asset,
                publisher: publisher,
                attester: attester,
                reviewPeriod: p.reviewPeriod,
                claimWindow: p.claimWindow,
                roleDelay: roleDelay,
                staleAfter: staleAfter,
                startAt: p.startAt,
                policyHash: p.policyHash
            })
        );
        distributor = address(d);
        isDistributor[distributor] = true;
        emit DistributorCreated(
            distributor, p.owner, p.asset, msg.sender, p.policyHash, p.reviewPeriod, p.claimWindow, p.startAt
        );
    }

    function createSplitter(address distributor, address beneficiary, uint16 shareBps) public returns (address splitter) {
        if (!isDistributor[distributor]) revert UnknownDistributor();
        splitter = address(
            new RevenueSplitter{salt: keccak256(abi.encode(msg.sender, _splittersOf[msg.sender]++))}(
                distributor, AzaraDistributor(payable(distributor)).asset(), beneficiary, shareBps
            )
        );
        isSplitter[splitter] = true;
        emit SplitterCreated(splitter, distributor, beneficiary, shareBps);
    }

    function createDistributorWithSplitter(CreateParams calldata p, address beneficiary, uint16 shareBps)
        external
        returns (address distributor, address splitter)
    {
        distributor = createDistributor(p);
        splitter = createSplitter(distributor, beneficiary, shareBps);
    }
}
```

Alamat distributor bergantung pada pembuatnya, `salt`, dan semua parameternya. Alamat splitter bergantung pada pembuatnya, nomor urutnya, dan parameternya. Jadi setelah reorg pun alamat yang sudah dibagikan tidak bisa jatuh ke orang lain (`16` D-93).

Factory membawa kode kedua kontrak. Targetkan tetap di bawah 24 KB supaya portabel, walau chain ini mengizinkan sampai 96 KB. Bila lewat, turunkan `optimizer_runs`.

## 9. `foundry.toml`

```toml
[profile.default]
src = "src"
out = "out"
libs = ["node_modules"]
remappings = [
  "@openzeppelin/contracts/=node_modules/@openzeppelin/contracts/",
  "forge-std/=node_modules/forge-std/src/",
]
solc = "0.8.30"
evm_version = "cancun"
optimizer = true
optimizer_runs = 800
via_ir = false
bytecode_hash = "none"
fs_permissions = [{ access = "read", path = "../engine/vectors" }]

[profile.default.fuzz]
runs = 10000

[profile.default.invariant]
runs = 256
depth = 100
fail_on_revert = false

[lint]
exclude_lints = ["block-timestamp"]   # setiap jeda berukuran menit sampai bulan
ignore = ["test/**"]

[fmt]
line_length = 120
```

## 10. Uji wajib (dijalankan di `workbench` dan `ops`)

**Invariant**

| ID | Pernyataan |
|---|---|
| I1 | Saldo aset ≥ `reserved` |
| I2 | `reserved` = Σ (`total` − `claimed`) dari epoch yang belum batal atau tutup |
| I3 | `claimed` ≤ `total` untuk setiap epoch |
| I4 | Satu alamat paling banyak sekali per epoch |
| I5 | Σ aset keluar = Σ `Claimed.amount` |
| I6 | Tidak ada epoch `Open` tanpa `EpochAttested` dari attester aktif saat itu |
| I7 | `cancel` dan `close` tidak memindahkan aset |
| I8 | Splitter: saldo ≥ `owed`, dan `totalShared + pending()` ≥ `totalReceived · shareBps / 10000`. Tidak ada dana yang hilang atau dihitung dua kali, juga saat distributor sementara tidak bisa menerima |
| I9 | Begitu epoch sebelumnya tidak bisa dibatalkan lagi, policy sebuah periode yang sudah mulai tidak pernah berubah (§3) |

Handler invariant melibatkan: publisher jahat (root acak, total acak), attester jahat, issuer, penerima, penyumbang, dan lompatan waktu.

**Uji unit minimum**

- Setiap `revert` di tiap fungsi, dengan pemanggil yang salah dan status yang salah.
- Publisher saja tidak bisa membuka klaim. Attester saja juga tidak.
- Batal lalu usul ulang periode yang sama berhasil dengan ID baru.
- Policy baru aktif tepat pada `periodStart ≥ effectiveAt`, tidak lebih awal.
- Policy yang diumumkan bisa ditarik sampai periode pertamanya mulai, dan tidak setelahnya.
- Peran baru tidak berlaku sebelum `roleDelay`.
- Klaim dengan proof epoch lain, distributor lain, dan jumlah lain ditolak.
- Penerima yang mencoba masuk kembali saat menerima ETH tidak bisa klaim dua kali.
- Kontrak yang menolak ETH: `claim` gagal, `claimTo` berhasil.
- Distributor yang dibekukan asetnya: beneficiary tetap menerima bagiannya, dan bagian distributor terkirim begitu bisa.
- `address(d).transfer(1)` dari kontrak lain berhasil dalam 2.300 gas.
- `rescue` atas aset payout ditolak, termasuk ETH saat aset ETH.
- Satu daun: proof kosong valid.
- Parameter batas factory: nilai minimum, maksimum, dan satu di luar keduanya.
- `propose` saat epoch terakhir `Proposed`, `Stale`, atau `Review` ditolak. Setelah `Cancelled`, `Open`, `Ended`, `Closed` diterima.
- Pembatalan setelah policy baru aktif tidak mengembalikan policy lama, dan usul ulang tetap memakai policy baru.
- Pergantian attester saat epoch `Proposed`: hanya attester baru yang bisa menyetujui.
- `RootParity.t.sol`: root dan proof dari `engine/vectors` diterima kontrak. Pakai `deployCodeTo` agar kontrak berada di alamat distributor milik vektor, dan `vm.chainId(46630)`.

## 11. Verifikasi sumber

- Factory diverifikasi autopilot setelah deploy (`11` §8).
- Setiap distributor dan splitter baru diverifikasi otomatis oleh job `verify-source` (`06` §7), memakai standard JSON input dari tabel `contract_artifacts`.

## 12. Daftar periksa peninjau (S11)

1. Adakah jalan bagi satu kunci untuk membuka klaim?
2. Adakah jalan keluar aset payout selain `_claim`?
3. Apakah `reserved` tetap benar setelah setiap urutan `propose`, `cancel`, `claim`, `close`?
4. Bisakah satu jatah dibayar dua kali, termasuk lewat panggilan masuk kembali, `claim` lalu `claimTo`, atau epoch ulang?
5. Bisakah dana terkunci selamanya? Periksa kunci operator hilang, issuer hilang, penerima menolak dana, splitter dengan beneficiary yang menolak dana.
6. Apakah setiap konversi ke `uint64` dan `uint128` aman?
7. Apakah semua `immutable` dan konstanta sesuai §4 untuk setiap lingkungan?
8. Apakah event cukup untuk membangun ulang database dari nol?
