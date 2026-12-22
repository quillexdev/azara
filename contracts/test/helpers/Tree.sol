// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Arrays} from "@openzeppelin/contracts/utils/Arrays.sol";

struct Payout {
    address account;
    uint256 amount;
}

/// @dev Builds the tree of docs/04 section 7 from its definition, without the code under test: 2n - 1
///      nodes, the sorted leaves at the end in reverse order, and every parent the hash of its sorted pair.
library Tree {
    function build(bytes32[] memory leaves) internal pure returns (bytes32[] memory nodes) {
        uint256 count = leaves.length;
        bytes32[] memory sorted = new bytes32[](count);
        for (uint256 i = 0; i < count; i++) {
            sorted[i] = leaves[i];
        }
        Arrays.sort(sorted); // in place, so it works on a copy
        nodes = new bytes32[](2 * count - 1);
        for (uint256 i = 0; i < count; i++) {
            nodes[nodes.length - 1 - i] = sorted[i];
        }
        for (uint256 parent = count - 1; parent > 0; parent--) {
            nodes[parent - 1] = hashPair(nodes[2 * parent - 1], nodes[2 * parent]);
        }
    }

    function proof(bytes32[] memory nodes, bytes32 leaf) internal pure returns (bytes32[] memory path) {
        uint256 at = nodes.length / 2;
        while (nodes[at] != leaf) at++;
        uint256 length = 0;
        for (uint256 i = at; i > 0; i = (i - 1) / 2) length++;
        path = new bytes32[](length);
        for (uint256 i = 0; i < length; i++) {
            path[i] = nodes[at % 2 == 1 ? at + 1 : at - 1];
            at = (at - 1) / 2;
        }
    }

    function hashPair(bytes32 a, bytes32 b) internal pure returns (bytes32) {
        return a < b ? keccak256(bytes.concat(a, b)) : keccak256(bytes.concat(b, a));
    }

    function sum(Payout[] memory payouts) internal pure returns (uint256 total) {
        for (uint256 i = 0; i < payouts.length; i++) total += payouts[i].amount;
    }
}
