// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Test} from "forge-std/Test.sol";
import {AzaraDistributor} from "../../src/AzaraDistributor.sol";
import {AzaraFactory} from "../../src/AzaraFactory.sol";
import {Payout, Tree} from "./Tree.sol";

/// @dev A factory with the mainnet delays, a distributor for ETH, and short ways through an epoch.
abstract contract AzaraTest is Test {
    uint64 internal constant ROLE_DELAY = 7 days;
    uint64 internal constant STALE_AFTER = 3 days;
    uint64 internal constant REVIEW = 1 days;
    uint64 internal constant CLAIMS = 90 days;
    uint64 internal constant PERIOD = 7 days;
    uint64 internal constant START = 1_767_225_600;
    bytes32 internal constant POLICY = keccak256("policy");
    bytes32 internal constant NEW_POLICY = keccak256("new policy");
    bytes32 internal constant DATA = keccak256("ledger");
    address internal constant ETH = address(0);

    address internal owner = makeAddr("owner");
    address internal publisher = makeAddr("publisher");
    address internal attester = makeAddr("attester");
    address internal stranger = makeAddr("stranger");
    address internal alice = makeAddr("alice");
    address internal bob = makeAddr("bob");

    AzaraFactory internal factory;
    AzaraDistributor internal distributor;
    uint256 private _salt;

    function setUp() public virtual {
        vm.warp(START);
        factory = new AzaraFactory(publisher, attester, limits());
        distributor = create(ETH);
    }

    function limits() internal pure returns (AzaraFactory.Limits memory) {
        return AzaraFactory.Limits({
            roleDelay: ROLE_DELAY,
            staleAfter: STALE_AFTER,
            minReviewPeriod: 12 hours,
            maxReviewPeriod: 7 days,
            minClaimWindow: 30 days,
            maxClaimWindow: 365 days
        });
    }

    function params(address asset) internal returns (AzaraFactory.CreateParams memory) {
        return AzaraFactory.CreateParams({
            owner: owner,
            asset: asset,
            reviewPeriod: REVIEW,
            claimWindow: CLAIMS,
            startAt: START,
            policyHash: POLICY,
            salt: bytes32(++_salt)
        });
    }

    function create(address asset) internal returns (AzaraDistributor) {
        return AzaraDistributor(payable(factory.createDistributor(params(asset))));
    }

    /// @dev A proposal for the next period that is valid once the period has passed.
    function proposal(AzaraDistributor d, bytes32 root, uint256 total)
        internal
        view
        returns (AzaraDistributor.Proposal memory)
    {
        uint64 start = d.nextPeriodStart();
        return AzaraDistributor.Proposal({
            epochId: d.epochCount() + 1,
            root: root,
            dataHash: DATA,
            total: uint128(total),
            pool: total,
            periodStart: start,
            periodEnd: start + PERIOD,
            startBlock: 100,
            endBlock: 200,
            recipients: 2,
            dataURI: "https://example.org/ledger"
        });
    }

    /// @dev Proposes as the current publisher, after waiting for the period to end.
    function propose(AzaraDistributor d, bytes32 root, uint256 total) internal returns (uint256 id) {
        AzaraDistributor.Proposal memory p = proposal(d, root, total);
        if (block.timestamp < p.periodEnd) vm.warp(p.periodEnd);
        vm.prank(d.publisher());
        d.propose(p);
        return p.epochId;
    }

    function attest(AzaraDistributor d, uint256 id) internal {
        AzaraDistributor.Epoch memory e = d.epoch(id);
        vm.prank(d.attester());
        d.attest(id, e.root, e.dataHash);
    }

    /// @dev Takes an epoch with these payouts all the way to Open.
    function open(AzaraDistributor d, Payout[] memory payouts) internal returns (uint256 id, bytes32[] memory nodes) {
        id = d.epochCount() + 1;
        nodes = Tree.build(leaves(d, id, payouts));
        propose(d, nodes[0], Tree.sum(payouts));
        attest(d, id);
        vm.warp(d.epoch(id).claimableAt);
    }

    function leaves(AzaraDistributor d, uint256 id, Payout[] memory payouts)
        internal
        view
        returns (bytes32[] memory list)
    {
        list = new bytes32[](payouts.length);
        for (uint256 i = 0; i < payouts.length; i++) {
            list[i] = d.leafOf(id, payouts[i].account, payouts[i].amount);
        }
    }

    function proofOf(AzaraDistributor d, bytes32[] memory nodes, uint256 id, Payout memory p)
        internal
        view
        returns (bytes32[] memory)
    {
        return Tree.proof(nodes, d.leafOf(id, p.account, p.amount));
    }

    function pair(address a, uint256 amountA, address b, uint256 amountB) internal pure returns (Payout[] memory list) {
        list = new Payout[](2);
        list[0] = Payout(a, amountA);
        list[1] = Payout(b, amountB);
    }

    function single(address account, uint256 amount) internal pure returns (Payout[] memory list) {
        list = new Payout[](1);
        list[0] = Payout(account, amount);
    }

    function assertStatus(AzaraDistributor d, uint256 id, AzaraDistributor.Status wanted) internal view {
        assertEq(uint8(d.statusOf(id)), uint8(wanted), "status");
    }

    function wrongStatus(uint256 id, AzaraDistributor.Status status) internal pure returns (bytes memory) {
        return abi.encodeWithSelector(AzaraDistributor.WrongStatus.selector, id, status);
    }
}
