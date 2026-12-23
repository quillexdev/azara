// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {VmSafe} from "forge-std/Vm.sol";
import {AzaraDistributor} from "../src/AzaraDistributor.sol";
import {AzaraFactory} from "../src/AzaraFactory.sol";
import {RevenueSplitter} from "../src/RevenueSplitter.sol";
import {AzaraTest} from "./helpers/AzaraTest.sol";
import {StagingUSD} from "./mocks/Tokens.sol";

contract FactoryTest is AzaraTest {
    function test_storesItsConfiguration() public view {
        AzaraFactory.Limits memory l = limits();
        assertEq(factory.publisher(), publisher);
        assertEq(factory.attester(), attester);
        assertEq(factory.roleDelay(), l.roleDelay);
        assertEq(factory.staleAfter(), l.staleAfter);
        assertEq(factory.minReviewPeriod(), l.minReviewPeriod);
        assertEq(factory.maxReviewPeriod(), l.maxReviewPeriod);
        assertEq(factory.minClaimWindow(), l.minClaimWindow);
        assertEq(factory.maxClaimWindow(), l.maxClaimWindow);
        assertEq(factory.START_RANGE(), 31 days);
    }

    function expectInvalid(address p, address a, AzaraFactory.Limits memory l) internal {
        vm.expectRevert(AzaraFactory.InvalidConfig.selector);
        new AzaraFactory(p, a, l);
    }

    function test_rejectsBadOperatorsAndLimits() public {
        expectInvalid(address(0), attester, limits());
        expectInvalid(publisher, address(0), limits());
        expectInvalid(publisher, publisher, limits());

        AzaraFactory.Limits memory l = limits();
        l.roleDelay = 0;
        expectInvalid(publisher, attester, l);
        l = limits();
        l.staleAfter = 0;
        expectInvalid(publisher, attester, l);
        l = limits();
        l.minReviewPeriod = 0;
        expectInvalid(publisher, attester, l);
        l = limits();
        l.minReviewPeriod = l.maxReviewPeriod + 1;
        expectInvalid(publisher, attester, l);
        l = limits();
        l.minClaimWindow = 0;
        expectInvalid(publisher, attester, l);
        l = limits();
        l.minClaimWindow = l.maxClaimWindow + 1;
        expectInvalid(publisher, attester, l);

        l = limits();
        l.minReviewPeriod = l.maxReviewPeriod;
        l.minClaimWindow = l.maxClaimWindow;
        new AzaraFactory(publisher, attester, l);
    }

    function test_createsADistributor() public {
        AzaraFactory.CreateParams memory p = params(address(new StagingUSD(address(this))));
        uint256 before = vm.snapshotState();
        vm.prank(alice);
        address expected = factory.createDistributor(p);
        vm.revertToState(before);

        vm.expectEmit(address(factory));
        emit AzaraFactory.DistributorCreated(expected, owner, p.asset, alice, POLICY, REVIEW, CLAIMS, START);
        vm.prank(alice);
        AzaraDistributor d = AzaraDistributor(payable(factory.createDistributor(p)));

        assertEq(address(d), expected);
        assertTrue(factory.isDistributor(address(d)));
        assertFalse(factory.isDistributor(stranger));
        assertEq(d.factory(), address(factory));
        assertEq(d.owner(), owner);
        assertEq(d.asset(), p.asset);
        assertEq(d.publisher(), publisher);
        assertEq(d.attester(), attester);
        assertEq(d.reviewPeriod(), REVIEW);
        assertEq(d.claimWindow(), CLAIMS);
        assertEq(d.roleDelay(), ROLE_DELAY);
        assertEq(d.staleAfter(), STALE_AFTER);
        assertEq(d.nextPeriodStart(), START);
        assertEq(d.policyHash(), POLICY);
    }

    /// Nobody can take the address that another creator's transaction is about to use.
    function test_theAddressBelongsToTheCreator() public {
        AzaraFactory.CreateParams memory p = params(ETH);
        vm.prank(alice);
        address first = factory.createDistributor(p);
        vm.prank(bob);
        address second = factory.createDistributor(p);
        assertNotEq(first, second);

        vm.prank(alice);
        vm.expectRevert();
        factory.createDistributor(p);
    }

    function expectInvalid(AzaraFactory.CreateParams memory p) internal {
        vm.expectRevert(AzaraFactory.InvalidConfig.selector);
        factory.createDistributor(p);
    }

    function test_rejectsBadParameters() public {
        AzaraFactory.CreateParams memory p = params(ETH);
        p.owner = address(0);
        expectInvalid(p);
        p = params(ETH);
        p.policyHash = 0;
        expectInvalid(p);
        p = params(stranger); // an address without code
        expectInvalid(p);
    }

    function test_acceptsTheLimitsAndNothingBeyond() public {
        AzaraFactory.Limits memory l = limits();
        uint64[2] memory edges = [l.minReviewPeriod, l.maxReviewPeriod];
        for (uint256 i = 0; i < 2; i++) {
            AzaraFactory.CreateParams memory p = params(ETH);
            p.reviewPeriod = edges[i];
            factory.createDistributor(p);
            p.reviewPeriod = i == 0 ? edges[i] - 1 : edges[i] + 1;
            expectInvalid(p);
        }
        edges = [l.minClaimWindow, l.maxClaimWindow];
        for (uint256 i = 0; i < 2; i++) {
            AzaraFactory.CreateParams memory p = params(ETH);
            p.claimWindow = edges[i];
            factory.createDistributor(p);
            p.claimWindow = i == 0 ? edges[i] - 1 : edges[i] + 1;
            expectInvalid(p);
        }
        edges = [START - 31 days, START + 31 days];
        for (uint256 i = 0; i < 2; i++) {
            AzaraFactory.CreateParams memory p = params(ETH);
            p.startAt = edges[i];
            factory.createDistributor(p);
            p.startAt = i == 0 ? edges[i] - 1 : edges[i] + 1;
            expectInvalid(p);
        }
        AzaraFactory.CreateParams memory last = params(ETH);
        last.startAt = type(uint64).max;
        expectInvalid(last);
    }

    function test_createsASplitter() public {
        AzaraDistributor d = create(address(new StagingUSD(address(this))));
        vm.recordLogs();
        address splitter = factory.createSplitter(address(d), alice, 3_000);
        assertEq(vm.getRecordedLogs().length, 1);
        assertTrue(factory.isSplitter(splitter));
        assertFalse(factory.isSplitter(address(d)));
        assertEq(RevenueSplitter(payable(splitter)).distributor(), address(d));
        assertEq(RevenueSplitter(payable(splitter)).asset(), d.asset());
        assertEq(RevenueSplitter(payable(splitter)).beneficiary(), alice);
        assertEq(RevenueSplitter(payable(splitter)).shareBps(), 3_000);
    }

    function test_splittersNeedADistributorOfThisFactory() public {
        vm.expectRevert(AzaraFactory.UnknownDistributor.selector);
        factory.createSplitter(stranger, alice, 3_000);
        AzaraFactory other = new AzaraFactory(publisher, attester, limits());
        address foreign = other.createDistributor(params(ETH));
        vm.expectRevert(AzaraFactory.UnknownDistributor.selector);
        factory.createSplitter(foreign, alice, 3_000);
        vm.expectRevert(RevenueSplitter.InvalidConfig.selector);
        factory.createSplitter(address(distributor), alice, 0);
    }

    /// A project may already have set the address from a simulation as the receiver of its fees.
    function test_nobodyElseCanTakeTheAddressOfASplitter() public {
        address d = address(distributor);
        uint256 before = vm.snapshotState();
        vm.prank(owner);
        address shown = factory.createSplitter(d, owner, 5_000);
        vm.revertToState(before);

        vm.startPrank(stranger);
        assertNotEq(factory.createSplitter(d, owner, 5_000), shown);
        assertNotEq(factory.createSplitter(d, stranger, 1), shown);
        vm.stopPrank();
        vm.startPrank(owner);
        assertEq(factory.createSplitter(d, owner, 5_000), shown);
        assertNotEq(factory.createSplitter(d, owner, 5_000), shown, "a second one gets its own address");
        vm.stopPrank();
    }

    function test_createsBothAtOnce() public {
        AzaraFactory.CreateParams memory p = params(ETH);
        uint256 before = vm.snapshotState();
        (address d, address s) = factory.createDistributorWithSplitter(p, alice, 2_500);
        vm.revertToState(before);
        vm.expectEmit(address(factory));
        emit AzaraFactory.SplitterCreated(s, d, alice, 2_500);
        factory.createDistributorWithSplitter(p, alice, 2_500);
        assertTrue(factory.isDistributor(d));
        assertTrue(factory.isSplitter(s));
        assertEq(RevenueSplitter(payable(s)).distributor(), d);
    }

    /// The common limit for contract code is 24,576 bytes, although this chain allows more.
    function test_fitsOnEveryChain() public {
        vm.skip(vm.isContext(VmSafe.ForgeContext.Coverage), "coverage builds without the optimizer");
        assertLt(address(factory).code.length, 24_576);
        assertLt(address(distributor).code.length, 24_576);
    }
}
