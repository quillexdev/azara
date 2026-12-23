// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Test} from "forge-std/Test.sol";
import {RevenueSplitter} from "../../src/RevenueSplitter.sol";
import {FreezingToken} from "../mocks/Tokens.sol";

/// @dev Revenue arrives, and everybody does what they can in random order. A token refuses the distributor
///      from time to time. `violation` is set as soon as something fails that never may.
contract SplitterHandler is Test {
    RevenueSplitter public immutable s;
    FreezingToken private immutable _token; // the zero address stands for ETH
    address private immutable _distributor;
    address[2] private _people = [makeAddr("first"), makeAddr("second")];
    uint256 private _unreleased;
    uint256 public deposited;
    string public violation;
    mapping(string what => uint256) public successes;

    constructor(address distributor, FreezingToken token) {
        s = new RevenueSplitter(distributor, address(token), _people[0], 3_333);
        _distributor = distributor;
        _token = token;
    }

    function receiveRevenue(uint256 amount) public {
        amount = bound(amount, 1, 100 ether);
        if (address(_token) == address(0)) {
            vm.deal(address(this), amount);
            (bool ok,) = address(s).call{value: amount}("");
            require(ok);
        } else {
            _token.mint(address(s), amount);
        }
        deposited += amount;
        _unreleased += amount;
    }

    function setFrozen(bool isFrozen) public {
        if (address(_token) == address(0)) return;
        if (isFrozen) _token.freeze(_distributor);
        else _token.thaw(_distributor);
    }

    function release() public {
        uint256 before = balanceOf(_distributor);
        try s.release() {
            _unreleased = 0;
            successes[balanceOf(_distributor) > before ? "sent" : "kept"]++;
        } catch {
            if (_unreleased > 0) violation = "revenue could not be released";
        }
    }

    function withdraw() public {
        uint256 owed = s.owed();
        try s.withdraw() {
            successes["withdraw"]++;
        } catch {
            if (owed > 0) violation = "the beneficiary could not withdraw";
        }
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
        s.rescue(address(_token), amount);
    }

    function balanceOf(address account) public view returns (uint256) {
        return address(_token) == address(0) ? account.balance : _token.balanceOf(account);
    }

    function withdrawn() external view returns (uint256) {
        return balanceOf(_people[0]) + balanceOf(_people[1]);
    }
}

/// @dev Statement I8 of docs/03 section 10.
abstract contract SplitterInvariants is Test {
    address internal distributor = makeAddr("distributor");
    SplitterHandler internal handler;
    RevenueSplitter internal splitter;

    function token() internal virtual returns (FreezingToken);

    function setUp() public {
        handler = new SplitterHandler(distributor, token());
        splitter = handler.s();
        targetContract(address(handler));
    }

    function invariant_I8_theBalanceCoversTheBeneficiary() public view {
        assertGe(handler.balanceOf(address(splitter)), splitter.owed());
    }

    function invariant_I8_theDistributorGetsAtLeastItsShare() public view {
        uint256 promised = splitter.totalReceived() * splitter.shareBps();
        assertGe((splitter.totalShared() + splitter.pending()) * 10_000, promised);
        assertEq(handler.balanceOf(distributor), splitter.totalShared());
    }

    function invariant_I8_theBeneficiaryGetsNoMoreThanItsPart() public view {
        uint256 part = splitter.totalReceived() * (10_000 - splitter.shareBps());
        assertLe((splitter.owed() + handler.withdrawn()) * 10_000, part);
    }

    function invariant_I8_nothingIsLost() public view {
        uint256 found = handler.balanceOf(address(splitter)) + handler.balanceOf(distributor) + handler.withdrawn();
        assertEq(found, handler.deposited());
        assertLe(splitter.totalReceived(), handler.deposited(), "nothing is counted twice");
    }

    function invariant_I8_neitherSideBlocksTheOther() public view {
        assertEq(handler.violation(), "");
    }
}

contract EtherSplitterInvariants is SplitterInvariants {
    function token() internal pure override returns (FreezingToken) {
        return FreezingToken(address(0));
    }
}

contract TokenSplitterInvariants is SplitterInvariants {
    function token() internal override returns (FreezingToken) {
        return new FreezingToken();
    }

    /// Without this, a handler that never gets anywhere would pass every invariant.
    function test_theHandlerReachesEverything() public {
        for (uint256 i = 0; i < 4; i++) {
            handler.setFrozen(i % 2 == 0);
            handler.receiveRevenue(1 ether + i);
            handler.release();
            handler.withdraw();
        }
        string[3] memory actions = ["sent", "kept", "withdraw"];
        for (uint256 i = 0; i < actions.length; i++) {
            assertGt(handler.successes(actions[i]), 0, actions[i]);
        }
        assertEq(handler.violation(), "");
    }
}
