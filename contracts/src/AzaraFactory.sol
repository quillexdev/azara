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

    /// @notice How far the first period may start from now, in both directions.
    uint64 public constant START_RANGE = 31 days;

    address public immutable publisher;
    address public immutable attester;
    uint64 public immutable roleDelay;
    uint64 public immutable staleAfter;
    uint64 public immutable minReviewPeriod;
    uint64 public immutable maxReviewPeriod;
    uint64 public immutable minClaimWindow;
    uint64 public immutable maxClaimWindow;

    mapping(address account => bool) public isDistributor;
    mapping(address account => bool) public isSplitter;
    /// @dev How many splitters an account has created. It makes the address of the next one unique.
    mapping(address creator => uint256) private _splittersOf;

    event DistributorCreated(
        address indexed distributor,
        address indexed owner,
        address indexed asset,
        address creator,
        bytes32 policyHash,
        uint64 reviewPeriod,
        uint64 claimWindow,
        uint64 startAt
    );
    event SplitterCreated(
        address indexed splitter, address indexed distributor, address indexed beneficiary, uint16 shareBps
    );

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

    /// @notice Creates a distributor with this factory's operators and delays.
    /// @dev The address depends on the creator, the salt and every parameter.
    function createDistributor(CreateParams calldata p) public returns (address distributor) {
        if (
            p.owner == address(0) || p.policyHash == bytes32(0) || p.reviewPeriod < minReviewPeriod
                || p.reviewPeriod > maxReviewPeriod || p.claimWindow < minClaimWindow || p.claimWindow > maxClaimWindow
                || p.startAt > block.timestamp + START_RANGE || p.startAt + START_RANGE < block.timestamp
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
        // The constructor above calls nobody, so nothing can run between it and this event.
        // forge-lint: disable-next-item(reentrancy-events)
        emit DistributorCreated(
            distributor, p.owner, p.asset, msg.sender, p.policyHash, p.reviewPeriod, p.claimWindow, p.startAt
        );
    }

    /// @notice Creates a splitter that feeds one of this factory's distributors.
    /// @dev The address depends on the creator and every parameter, so nobody else can take one that a
    ///      simulation has shown.
    function createSplitter(address distributor, address beneficiary, uint16 shareBps)
        public
        returns (address splitter)
    {
        if (!isDistributor[distributor]) revert UnknownDistributor();
        splitter = address(
            new RevenueSplitter{salt: keccak256(abi.encode(msg.sender, _splittersOf[msg.sender]++))}(
                distributor, AzaraDistributor(payable(distributor)).asset(), beneficiary, shareBps
            )
        );
        isSplitter[splitter] = true;
        // forge-lint: disable-next-line(reentrancy-events)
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
