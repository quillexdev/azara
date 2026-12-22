// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Test} from "forge-std/Test.sol";
import {RevenueSplitter} from "../../src/RevenueSplitter.sol";

contract SplitterHandler is Test {
    RevenueSplitter public immutable s;
    address[2] private _people = [makeAddr("first"), makeAddr("second")];
    uint256 public deposited;

    constructor(address distributor) {
        s = new RevenueSplitter(distributor, address(0), _people[0], 3_333);
    }

    function receiveRevenue(uint256 amount) external {
        amount = bound(amount, 1, 100 ether);
        vm.deal(address(this), amount);
        (bool ok,) = address(s).call{value: amount}("");
        require(ok);
        deposited += amount;
    }

    function release() external {
        s.release();
    }

    function withdraw() external {
        s.withdraw();
    }

    function offer(uint256 who) external {
        vm.prank(s.beneficiary());
        s.transferBeneficiary(_people[who % 2]);
    }

    function accept(uint256 who) external {
        vm.prank(_people[who % 2]);
        s.acceptBeneficiary();
    }

    function rescue(uint256 amount) external {
        vm.prank(s.beneficiary());
        s.rescue(address(0), amount);
    }

    function withdrawn() external view returns (uint256) {
        return _people[0].balance + _people[1].balance;
    }
}

/// @dev Statement I8 of docs/03 section 10.
contract SplitterInvariants is Test {
    address private _distributor = makeAddr("distributor");
    SplitterHandler private _handler;
    RevenueSplitter private _splitter;

    function setUp() public {
        _handler = new SplitterHandler(_distributor);
        _splitter = _handler.s();
        targetContract(address(_handler));
    }

    function invariant_I8_theBalanceCoversTheBeneficiary() public view {
        assertGe(address(_splitter).balance, _splitter.owed());
    }

    function invariant_I8_theDistributorGetsAtLeastItsShare() public view {
        assertGe(_splitter.totalShared() * 10_000, _splitter.totalReceived() * _splitter.shareBps());
        assertEq(_distributor.balance, _splitter.totalShared());
    }

    function invariant_I8_nothingIsLost() public view {
        assertEq(address(_splitter).balance + _distributor.balance + _handler.withdrawn(), _handler.deposited());
    }
}
