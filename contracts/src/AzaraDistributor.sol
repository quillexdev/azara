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

    /// @notice What an epoch is right now. Stale, Review, Open and Ended follow from the clock.
    enum Status {
        None,
        Proposed,
        Stale,
        Review,
        Open,
        Ended,
        Cancelled,
        Closed
    }

    /// @notice The part of the status that transactions change.
    enum Stored {
        None,
        Proposed,
        Attested,
        Cancelled,
        Closed
    }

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

    struct PendingRoles {
        address publisher;
        address attester;
        uint64 effectiveAt;
    }

    struct PendingPolicy {
        bytes32 policyHash;
        uint64 effectiveAt;
    }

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
    /// @notice What the epochs still owe. It can't be proposed a second time.
    uint256 public reserved;
    /// @notice Where the next epoch has to start, so that periods never overlap or leave a gap.
    uint64 public nextPeriodStart;
    /// @dev Who proposed the latest epoch. That key may not confirm it, even if it becomes the attester.
    address private _proposer;

    mapping(uint256 epochId => Epoch) private _epochs;
    mapping(uint256 epochId => mapping(address account => bool)) public hasClaimed;

    event Funded(address indexed from, uint256 amount);
    event EpochProposed(uint256 indexed epochId, bytes32 root, bytes32 dataHash, uint256 total, uint256 pool);
    event EpochContext(
        uint256 indexed epochId,
        uint64 periodStart,
        uint64 periodEnd,
        uint64 startBlock,
        uint64 endBlock,
        uint32 recipients,
        bytes32 policyHash,
        string dataURI
    );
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
        uint256 held = _held();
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

    /// @notice The Merkle leaf of one payout. It is tied to this chain, this contract and this epoch.
    function leafOf(uint256 id, address account, uint256 amount) public view returns (bytes32) {
        return keccak256(bytes.concat(keccak256(abi.encode(block.chainid, address(this), id, account, amount))));
    }

    // ---------------------------------------------------------------- epochs

    /// @notice Publishes the payouts of one period. Nothing can be claimed until the attester confirms them.
    /// @dev Not reentrant, because a payout asset with transfer hooks could call back between the update of
    ///      `reserved` and the update of the balance.
    function propose(Proposal calldata p) external nonReentrant {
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
        _proposer = msg.sender;

        Epoch storage e = _epochs[p.epochId];
        e.root = p.root;
        e.dataHash = p.dataHash;
        e.policyHash = policyHash;
        e.total = p.total;
        e.periodStart = p.periodStart;
        e.periodEnd = p.periodEnd;
        e.proposedAt = _now();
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
        // Roles can change while an epoch waits. One key must still never do both steps.
        if (msg.sender == _proposer) revert NotAllowed();
        Epoch storage e = _epochs[id];
        if (e.root != root || e.dataHash != dataHash) revert RootMismatch();
        uint64 claimableAt = _now() + reviewPeriod;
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
        // forge-lint: disable-next-line(unsafe-typecast)
        e.claimed = uint128(claimed); // at most e.total, which is a uint128
        reserved -= amount;
        emit Claimed(id, account, to, amount);

        _send(asset, to, amount);
    }

    // ---------------------------------------------------------------- owner

    /// @notice Announces new operators. They take over after `roleDelay`, once anyone calls `applyRoles`.
    function scheduleRoles(address newPublisher, address newAttester) external onlyOwner {
        _checkRoles(newPublisher, newAttester);
        uint64 effectiveAt = _now() + roleDelay;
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
        // slither-disable-next-line incorrect-equality
        if (next.effectiveAt == 0) revert NothingScheduled(); // zero marks that nothing is scheduled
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
        uint64 effectiveAt = _now() + roleDelay;
        pendingPolicy = PendingPolicy(newPolicyHash, effectiveAt);
        emit PolicyScheduled(newPolicyHash, effectiveAt);
    }

    /// @notice Takes an announced policy back, as long as its first period hasn't begun.
    function cancelScheduledPolicy() external onlyOwner {
        _applyDuePolicy();
        // slither-disable-next-line incorrect-equality
        if (pendingPolicy.effectiveAt == 0) revert NothingScheduled(); // zero marks that nothing is scheduled
        delete pendingPolicy;
        emit PolicyScheduleCancelled();
    }

    /// @notice Returns tokens sent here by mistake. The payout asset can never leave this way.
    function rescue(address token, address to, uint256 amount) external nonReentrant onlyOwner {
        if (token == asset) revert CannotRescueAsset();
        if (to == address(0)) revert InvalidRecipient();
        uint256 held = _held();
        emit ForeignAssetRescued(token, to, amount);
        _send(token, to, amount);
        // Some tokens have a second address that moves the same balances. The check stops that, unless
        // such a token also calls its receiver: revenue that is let in during the call hides the loss.
        // slither-disable-next-line reentrancy-balance
        if (_held() < held) revert CannotRescueAsset();
    }

    /// @notice Disabled. A distributor without an owner could never replace its operators.
    function renounceOwnership() public pure override {
        revert RenounceDisabled();
    }

    // ---------------------------------------------------------------- internal

    /// @dev Until claims open, an epoch can be cancelled, and the next one would start where it did.
    function _requireSettled(uint256 id) private view {
        Status s = statusOf(id); // None before the first epoch
        if (s == Status.Proposed || s == Status.Stale || s == Status.Review) revert EpochPending(id);
    }

    /// @dev Once a period has begun, the owner can't change its policy any more. Without this, the owner
    ///      could wait for the end of a period and then choose between the old and the announced policy.
    function _applyDuePolicy() private {
        uint64 start = nextPeriodStart;
        uint64 effectiveAt = pendingPolicy.effectiveAt;
        // slither-disable-next-line incorrect-equality
        if (effectiveAt == 0 || start < effectiveAt || block.timestamp < start) return; // zero: nothing is scheduled
        _requireSettled(epochCount); // a cancellation would move `start` back into the old policy's time
        _applyPolicy(start);
    }

    /// @dev Switches to the scheduled policy when the period starts late enough. Cancelling the epoch
    ///      doesn't switch back.
    function _applyPolicy(uint64 periodStart) private {
        PendingPolicy memory next = pendingPolicy;
        // slither-disable-next-line incorrect-equality
        if (next.effectiveAt == 0 || periodStart < next.effectiveAt) return; // zero: nothing is scheduled
        policyHash = next.policyHash;
        delete pendingPolicy;
        emit PolicyApplied(next.policyHash);
    }

    function _now() private view returns (uint64) {
        // forge-lint: disable-next-line(unsafe-typecast)
        return uint64(block.timestamp); // enough for 584 billion years
    }

    function _held() private view returns (uint256) {
        return asset == address(0) ? address(this).balance : IERC20(asset).balanceOf(address(this));
    }

    function _send(address token, address to, uint256 amount) private {
        if (token == address(0)) {
            // The Merkle proof or the owner of a foreign token decides who `to` is. Every caller is nonReentrant.
            // forge-lint: disable-next-item(arbitrary-send-eth, reentrancy-balance)
            // slither-disable-next-line arbitrary-send-eth,low-level-calls
            (bool ok,) = to.call{value: amount}("");
            if (!ok) revert TransferFailed();
        } else {
            IERC20(token).safeTransfer(to, amount);
        }
    }

    function _checkRoles(address p, address a) private pure {
        if (p == address(0) || a == address(0) || p == a) revert InvalidRoles();
    }

    function _requireStatus(uint256 id, Status wanted) private view {
        Status s = statusOf(id);
        if (s != wanted) revert WrongStatus(id, s);
    }
}
