// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Address} from "@openzeppelin/contracts/utils/Address.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";

/// @dev A contract wallet that can't receive ETH but can act on its owner's behalf.
contract RejectingWallet {
    address public immutable owner;

    error NotOwner();

    constructor(address owner_) {
        owner = owner_;
    }

    function execute(address target, bytes calldata data) external returns (bytes memory) {
        if (msg.sender != owner) revert NotOwner();
        return Address.functionCall(target, data);
    }
}

/// @dev Pays the way older contracts do, with only 2,300 gas for the receiver.
contract LegacyPayer {
    function pay(address payable to) external payable {
        to.transfer(msg.value);
    }
}

/// @dev Runs one prepared call when it receives ETH, or when a token announces a transfer.
contract CallbackWallet {
    address private _target;
    bytes private _data;
    bool public called;
    bool public succeeded;
    bytes public result;

    receive() external payable {
        _run();
    }

    function beforeReceive() external {
        _run();
    }

    function prepare(address target, bytes calldata data) external {
        (_target, _data) = (target, data);
    }

    function execute(address target, bytes calldata data) external returns (bool ok) {
        (ok,) = target.call(data);
    }

    function _run() private {
        if (_target == address(0) || called) return;
        called = true;
        (succeeded, result) = _target.call(_data);
    }
}

/// @dev A contract wallet whose owner signs messages for it, as ERC-1271 describes.
contract SigningWallet {
    address public immutable owner;

    constructor(address owner_) {
        owner = owner_;
    }

    function isValidSignature(bytes32 hash, bytes calldata signature) external view returns (bytes4) {
        return ECDSA.recover(hash, signature) == owner ? this.isValidSignature.selector : bytes4(0xffffffff);
    }
}
