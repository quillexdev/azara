// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Test} from "forge-std/Test.sol";
import {AzaraDistributor} from "../src/AzaraDistributor.sol";
import {Payout, Tree} from "./helpers/Tree.sol";

/// @dev Pays out the canonical vectors that both calculation engines have to reproduce.
contract RootParityTest is Test {
    string private constant DIR = "../engine/vectors/";
    address private constant PUBLISHER = address(0xA11CE);
    address private constant ATTESTER = address(0xB0B);

    function test_V1() public {
        payOut("V1");
    }

    function test_V2() public {
        payOut("V2");
    }

    function test_V3() public {
        payOut("V3");
    }

    function test_V4() public {
        payOut("V4");
    }

    function test_V5() public {
        payOut("V5");
    }

    function payOut(string memory name) private {
        string[] memory ledger = vm.split(vm.readFile(string.concat(DIR, name, ".ledger")), "\n");
        string[] memory result = vm.split(vm.readFile(string.concat(DIR, name, ".result")), "\n");
        vm.chainId(vm.parseUint(field(ledger, "chain", 1)));
        vm.warp(1_800_000_000);
        AzaraDistributor d = deployAt(vm.parseAddress(field(ledger, "distributor", 1)));
        uint256 id = vm.parseUint(field(ledger, "epoch", 1));
        bytes32 root = vm.parseBytes32(field(result, "root", 1));
        bytes32 dataHash = vm.parseBytes32(field(result, "ledger", 1));
        assertEq(keccak256(vm.readFileBinary(string.concat(DIR, name, ".ledger"))), dataHash, "ledger hash");

        Payout[] memory payouts = readPayouts(result, vm.parseUint(field(result, "count", 1)));
        bytes32[] memory leaves = new bytes32[](payouts.length);
        for (uint256 i = 0; i < payouts.length; i++) {
            leaves[i] = d.leafOf(id, payouts[i].account, payouts[i].amount);
        }
        bytes32[] memory nodes = Tree.build(leaves);
        assertEq(nodes[0], root, "root");

        uint256 total = vm.parseUint(field(result, "total", 1));
        openEpoch(d, id, root, dataHash, total, payouts.length);
        for (uint256 i = 0; i < payouts.length; i++) {
            // The first proof comes from the official library, the others from the tree above.
            bytes32[] memory proof = i == 0 ? firstProof(name) : Tree.proof(nodes, leaves[i]);
            d.claim(id, payouts[i].account, payouts[i].amount, proof);
            assertEq(payouts[i].account.balance, payouts[i].amount);
        }
        assertEq(d.epoch(id).claimed, total);
        assertEq(d.reserved(), 0);
    }

    function deployAt(address where) private returns (AzaraDistributor) {
        AzaraDistributor.Config memory config = AzaraDistributor.Config({
            owner: address(this),
            asset: address(0),
            publisher: PUBLISHER,
            attester: ATTESTER,
            reviewPeriod: 1 days,
            claimWindow: 30 days,
            roleDelay: 7 days,
            staleAfter: 3 days,
            startAt: 1_767_225_600,
            policyHash: keccak256("policy")
        });
        deployCodeTo("AzaraDistributor.sol:AzaraDistributor", abi.encode(config), where);
        return AzaraDistributor(payable(where));
    }

    /// @dev Epoch numbers only move forward, so earlier ones are proposed and cancelled first.
    function openEpoch(
        AzaraDistributor d,
        uint256 id,
        bytes32 root,
        bytes32 dataHash,
        uint256 total,
        uint256 recipients
    ) private {
        vm.deal(address(d), total);
        AzaraDistributor.Proposal memory p = AzaraDistributor.Proposal({
            epochId: 0,
            root: root,
            dataHash: dataHash,
            total: uint128(total),
            pool: total,
            periodStart: 1_767_225_600,
            periodEnd: 1_767_830_400,
            startBlock: 1_000,
            endBlock: 2_000,
            recipients: uint32(recipients),
            dataURI: ""
        });
        for (p.epochId = 1; p.epochId < id; p.epochId++) {
            vm.prank(PUBLISHER);
            d.propose(p);
            d.cancel(p.epochId);
        }
        vm.prank(PUBLISHER);
        d.propose(p);
        vm.prank(ATTESTER);
        d.attest(id, root, dataHash);
        vm.warp(block.timestamp + 1 days);
    }

    function firstProof(string memory name) private view returns (bytes32[] memory) {
        string memory json = vm.readFile(string.concat(DIR, "canonical.json"));
        return vm.parseJsonBytes32Array(json, string.concat(".firstProof.", name));
    }

    function readPayouts(string[] memory lines, uint256 count) private pure returns (Payout[] memory payouts) {
        payouts = new Payout[](count);
        uint256 found = 0;
        for (uint256 i = 0; i < lines.length; i++) {
            string[] memory parts = vm.split(lines[i], ",");
            if (keccak256(bytes(parts[0])) != keccak256("a")) continue;
            payouts[found++] = Payout(vm.parseAddress(parts[1]), vm.parseUint(parts[3]));
        }
        assertEq(found, count, "payout lines");
    }

    function field(string[] memory lines, string memory name, uint256 index) private pure returns (string memory) {
        for (uint256 i = 0; i < lines.length; i++) {
            string[] memory parts = vm.split(lines[i], ",");
            if (keccak256(bytes(parts[0])) == keccak256(bytes(name))) return parts[index];
        }
        revert(string.concat("no line ", name));
    }
}
