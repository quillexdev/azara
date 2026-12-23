// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Test} from "forge-std/Test.sol";
import {AzaraDistributor} from "../../src/AzaraDistributor.sol";
import {StagingUSD} from "../mocks/Tokens.sol";
import {DistributorHandler} from "./DistributorHandler.sol";

/// @dev The statements I1 to I7 of docs/03 section 10.
abstract contract DistributorInvariants is Test {
    AzaraDistributor internal d;
    DistributorHandler internal handler;

    function asset(StagingUSD usd) internal pure virtual returns (address);

    function setUp() public {
        vm.warp(1_767_225_600);
        address owner = makeAddr("owner");
        // The handler has to be the minter, and it doesn't exist yet.
        address handlerAddress = vm.computeCreateAddress(address(this), vm.getNonce(address(this)) + 3);
        StagingUSD usd = new StagingUSD(handlerAddress);
        StagingUSD foreign = new StagingUSD(handlerAddress);
        d = new AzaraDistributor(
            AzaraDistributor.Config({
                owner: owner,
                asset: asset(usd),
                publisher: makeAddr("publisher"),
                attester: makeAddr("attester"),
                reviewPeriod: 1 days,
                claimWindow: 5 days,
                roleDelay: 4 days,
                staleAfter: 3 days,
                startAt: 1_767_225_600,
                policyHash: keccak256("policy")
            })
        );
        handler = new DistributorHandler(d, owner, foreign);
        assertEq(address(handler), handlerAddress);
        targetContract(address(handler));
    }

    function invariant_I1_theBalanceCoversWhatIsReserved() public view {
        assertGe(handler.held(), d.reserved());
    }

    function invariant_I2_I3_reservedIsWhatEpochsStillOwe() public view {
        uint256 owed = 0;
        for (uint256 id = 1; id <= d.epochCount(); id++) {
            AzaraDistributor.Epoch memory e = d.epoch(id);
            assertLe(e.claimed, e.total, "I3");
            if (e.stored != AzaraDistributor.Stored.Cancelled && e.stored != AzaraDistributor.Stored.Closed) {
                owed += e.total - e.claimed;
            }
        }
        assertEq(d.reserved(), owed, "I2");
    }

    function invariant_I4_nobodyIsPaidTwice() public view {
        for (uint256 id = 1; id <= d.epochCount(); id++) {
            for (uint256 i = 0; i < handler.accountCount(); i++) {
                address account = handler.accountAt(i);
                uint256 times = handler.timesPaid(id, account);
                assertLe(times, 1);
                assertEq(d.hasClaimed(id, account), times == 1);
            }
        }
    }

    function invariant_I5_onlyClaimsTakeFundsOut() public view {
        assertEq(handler.held(), handler.deposited() - handler.paid());
    }

    function invariant_I6_everyOpenEpochHadTwoKeys() public view {
        for (uint256 id = 1; id <= d.epochCount(); id++) {
            AzaraDistributor.Stored stored = d.epoch(id).stored;
            if (stored != AzaraDistributor.Stored.Attested && stored != AzaraDistributor.Stored.Closed) continue;
            assertNotEq(handler.confirmedBy(id), address(0));
            assertNotEq(handler.confirmedBy(id), handler.proposer(id));
        }
    }

    /// Covers I7, I9 and everything else the handler watches while it acts.
    function invariant_I7_nothingForbiddenHappened() public view {
        assertEq(handler.violation(), "");
    }

    /// Without this, a handler that never gets anywhere would pass every invariant.
    function test_theHandlerReachesEveryStatus() public {
        handler.fund(10 ether);
        for (uint256 seed = 1; seed < 60; seed++) {
            handler.advance(seed);
            if (seed % 9 == 0) handler.wait(6 days);
        }
        handler.propose(1, 0);
        handler.cancel(4);
        handler.schedulePolicy(1);
        handler.cancelScheduledPolicy();
        string[7] memory actions =
            ["propose", "attest", "claim", "close", "cancel", "schedulePolicy", "cancelScheduledPolicy"];
        for (uint256 i = 0; i < actions.length; i++) {
            assertGt(handler.successes(actions[i]), 0, actions[i]);
        }
        assertEq(handler.violation(), "");
    }
}

contract EtherDistributorInvariants is DistributorInvariants {
    function asset(StagingUSD) internal pure override returns (address) {
        return address(0);
    }
}

contract TokenDistributorInvariants is DistributorInvariants {
    function asset(StagingUSD usd) internal pure override returns (address) {
        return address(usd);
    }
}
