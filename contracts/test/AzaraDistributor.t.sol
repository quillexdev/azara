// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {AzaraDistributor} from "../src/AzaraDistributor.sol";
import {AzaraFactory} from "../src/AzaraFactory.sol";
import {AzaraTest} from "./helpers/AzaraTest.sol";
import {Payout, Tree} from "./helpers/Tree.sol";
import {FreezingToken, HookToken, NoReturnToken, StagingUSD, TwoFacedToken} from "./mocks/Tokens.sol";
import {CallbackWallet, LegacyPayer, RejectingWallet} from "./mocks/Wallets.sol";

contract ConstructionTest is AzaraTest {
    function config() internal view returns (AzaraDistributor.Config memory) {
        return AzaraDistributor.Config({
            owner: owner,
            asset: ETH,
            publisher: publisher,
            attester: attester,
            reviewPeriod: REVIEW,
            claimWindow: CLAIMS,
            roleDelay: ROLE_DELAY,
            staleAfter: STALE_AFTER,
            startAt: START,
            policyHash: POLICY
        });
    }

    function test_storesItsConfiguration() public {
        AzaraDistributor d = new AzaraDistributor(config());
        assertEq(d.VERSION(), 1);
        assertEq(d.factory(), address(this));
        assertEq(d.owner(), owner);
        assertEq(d.asset(), ETH);
        assertEq(d.publisher(), publisher);
        assertEq(d.attester(), attester);
        assertEq(d.reviewPeriod(), REVIEW);
        assertEq(d.claimWindow(), CLAIMS);
        assertEq(d.roleDelay(), ROLE_DELAY);
        assertEq(d.staleAfter(), STALE_AFTER);
        assertEq(d.nextPeriodStart(), START);
        assertEq(d.policyHash(), POLICY);
        assertEq(d.epochCount(), 0);
        assertEq(d.reserved(), 0);
    }

    function test_rejectsBadConfiguration() public {
        AzaraDistributor.Config memory c = config();
        c.owner = address(0);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableInvalidOwner.selector, address(0)));
        new AzaraDistributor(c);

        c = config();
        c.publisher = address(0);
        vm.expectRevert(AzaraDistributor.InvalidRoles.selector);
        new AzaraDistributor(c);

        c = config();
        c.attester = address(0);
        vm.expectRevert(AzaraDistributor.InvalidRoles.selector);
        new AzaraDistributor(c);

        c = config();
        c.attester = c.publisher;
        vm.expectRevert(AzaraDistributor.InvalidRoles.selector);
        new AzaraDistributor(c);

        c = config();
        c.policyHash = 0;
        vm.expectRevert(AzaraDistributor.InvalidPolicy.selector);
        new AzaraDistributor(c);
    }
}

contract FundingTest is AzaraTest {
    function test_acceptsEther() public {
        vm.deal(stranger, 5 ether);
        vm.expectEmit(address(distributor));
        emit AzaraDistributor.Funded(stranger, 5 ether);
        vm.prank(stranger);
        (bool ok,) = address(distributor).call{value: 5 ether}("");
        assertTrue(ok);
        assertEq(distributor.available(), 5 ether);
    }

    /// Contracts that still pay with `transfer` leave the receiver only 2,300 gas.
    function test_acceptsEtherWithinTheGasOfATransfer() public {
        LegacyPayer payer = new LegacyPayer();
        payer.pay{value: 1 ether}(payable(address(distributor)));
        assertEq(distributor.available(), 1 ether);
    }

    function test_tokenDistributorRejectsEther() public {
        AzaraDistributor d = create(address(new StagingUSD(address(this))));
        vm.deal(stranger, 1 ether);
        vm.prank(stranger);
        (bool ok, bytes memory reason) = address(d).call{value: 1 ether}("");
        assertFalse(ok);
        assertEq(reason, abi.encodeWithSelector(AzaraDistributor.AssetMismatch.selector));
    }

    function test_availableLeavesOutWhatIsReserved() public {
        vm.deal(address(distributor), 10 ether);
        propose(distributor, keccak256("root"), 4 ether);
        assertEq(distributor.reserved(), 4 ether);
        assertEq(distributor.available(), 6 ether);
    }

    function test_availableIsZeroWhenTheAssetShrinks() public {
        StagingUSD usd = new StagingUSD(address(this));
        AzaraDistributor d = create(address(usd));
        usd.mint(address(d), 100);
        propose(d, keccak256("root"), 100);
        vm.mockCall(address(usd), abi.encodeCall(usd.balanceOf, (address(d))), abi.encode(uint256(99)));
        assertEq(d.available(), 0);
    }
}

contract ProposeTest is AzaraTest {
    bytes32 internal constant ROOT = keccak256("root");

    function setUp() public override {
        super.setUp();
        vm.deal(address(distributor), 100 ether);
        vm.warp(START + PERIOD);
    }

    function expectInvalid(AzaraDistributor.Proposal memory p) internal {
        vm.prank(publisher);
        vm.expectRevert(AzaraDistributor.InvalidProposal.selector);
        distributor.propose(p);
    }

    function test_recordsTheEpoch() public {
        AzaraDistributor.Proposal memory p = proposal(distributor, ROOT, 3 ether);
        p.pool = 4 ether;
        vm.expectEmit(address(distributor));
        emit AzaraDistributor.EpochProposed(1, ROOT, DATA, 3 ether, 4 ether);
        vm.expectEmit(address(distributor));
        emit AzaraDistributor.EpochContext(1, START, START + PERIOD, 100, 200, 2, POLICY, "https://example.org/ledger");
        vm.prank(publisher);
        distributor.propose(p);

        AzaraDistributor.Epoch memory e = distributor.epoch(1);
        assertEq(e.root, ROOT);
        assertEq(e.dataHash, DATA);
        assertEq(e.policyHash, POLICY);
        assertEq(e.total, 3 ether);
        assertEq(e.claimed, 0);
        assertEq(e.periodStart, START);
        assertEq(e.periodEnd, START + PERIOD);
        assertEq(e.proposedAt, block.timestamp);
        assertEq(e.claimableAt, 0);
        assertEq(e.expiresAt, 0);
        assertStatus(distributor, 1, AzaraDistributor.Status.Proposed);
        assertEq(distributor.epochCount(), 1);
        assertEq(distributor.reserved(), 3 ether);
        assertEq(distributor.nextPeriodStart(), START + PERIOD);
    }

    function test_onlyThePublisherMayPropose() public {
        AzaraDistributor.Proposal memory p = proposal(distributor, ROOT, 1 ether);
        address[3] memory others = [owner, attester, stranger];
        for (uint256 i = 0; i < others.length; i++) {
            vm.prank(others[i]);
            vm.expectRevert(AzaraDistributor.NotPublisher.selector);
            distributor.propose(p);
        }
    }

    function test_rejectsEveryInvalidField() public {
        AzaraDistributor.Proposal memory p = proposal(distributor, ROOT, 1 ether);

        p.epochId = 2;
        expectInvalid(p);
        p.epochId = 0;
        expectInvalid(p);
        p.epochId = 1;

        p.root = 0;
        expectInvalid(p);
        p.root = ROOT;

        p.dataHash = 0;
        expectInvalid(p);
        p.dataHash = DATA;

        p.total = 0;
        expectInvalid(p);
        p.total = uint128(p.pool) + 1;
        expectInvalid(p);
        p.total = uint128(p.pool);

        p.recipients = 0;
        expectInvalid(p);
        p.recipients = 1;

        p.startBlock = p.endBlock;
        expectInvalid(p);
        p.startBlock = p.endBlock - 1;

        p.periodStart = START + 1;
        expectInvalid(p);
        p.periodStart = START - 1;
        expectInvalid(p);
        p.periodStart = START;

        p.periodEnd = START;
        expectInvalid(p);
        p.periodEnd = uint64(block.timestamp) + 1;
        expectInvalid(p);
        p.periodEnd = uint64(block.timestamp);

        // What is left is valid, so each rejection above came from its own field.
        vm.prank(publisher);
        distributor.propose(p);
    }

    function test_needsTheWholePool() public {
        AzaraDistributor.Proposal memory p = proposal(distributor, ROOT, 1 ether);
        p.pool = 100 ether + 1;
        vm.prank(publisher);
        vm.expectRevert(AzaraDistributor.InsufficientFunds.selector);
        distributor.propose(p);

        p.pool = 100 ether;
        vm.prank(publisher);
        distributor.propose(p);
    }

    function test_reservedFundsCannotBeProposedAgain() public {
        open(distributor, single(alice, 60 ether));
        AzaraDistributor.Proposal memory p = proposal(distributor, ROOT, 40 ether + 1);
        vm.warp(p.periodEnd);
        vm.prank(publisher);
        vm.expectRevert(AzaraDistributor.InsufficientFunds.selector);
        distributor.propose(p);
        propose(distributor, ROOT, 40 ether);
    }

    function expectPending(uint256 id) internal {
        AzaraDistributor.Proposal memory p = proposal(distributor, ROOT, 1 ether);
        vm.prank(publisher);
        vm.expectRevert(abi.encodeWithSelector(AzaraDistributor.EpochPending.selector, id));
        distributor.propose(p);
    }

    function test_waitsForAProposedOrStaleEpoch() public {
        uint256 id = propose(distributor, ROOT, 1 ether);
        expectPending(id);
        vm.warp(block.timestamp + STALE_AFTER + 1);
        assertStatus(distributor, id, AzaraDistributor.Status.Stale);
        expectPending(id);
    }

    function test_waitsForAnEpochInReview() public {
        uint256 id = propose(distributor, ROOT, 1 ether);
        attest(distributor, id);
        assertStatus(distributor, id, AzaraDistributor.Status.Review);
        expectPending(id);
    }

    function test_followsACancelledOpenEndedOrClosedEpoch() public {
        uint256 id = propose(distributor, ROOT, 1 ether);
        vm.prank(owner);
        distributor.cancel(id);
        id = propose(distributor, ROOT, 1 ether);
        assertEq(id, 2);

        attest(distributor, id);
        vm.warp(block.timestamp + REVIEW);
        assertStatus(distributor, id, AzaraDistributor.Status.Open);
        id = propose(distributor, ROOT, 1 ether);

        attest(distributor, id);
        vm.warp(block.timestamp + REVIEW + CLAIMS);
        assertStatus(distributor, id, AzaraDistributor.Status.Ended);
        id = propose(distributor, ROOT, 1 ether);

        attest(distributor, id);
        vm.warp(block.timestamp + REVIEW + CLAIMS);
        distributor.close(id);
        assertEq(propose(distributor, ROOT, 1 ether), 5);
    }

    /// A payout asset that calls the receiver first could otherwise let a publisher count funds twice.
    function test_cannotRunInsideAClaim() public {
        HookToken token = new HookToken();
        AzaraDistributor d = create(address(token));
        token.mint(address(d), 100);
        CallbackWallet wallet = new CallbackWallet();

        vm.prank(owner);
        d.scheduleRoles(address(wallet), attester);
        (uint256 id, bytes32[] memory nodes) = open(d, single(address(wallet), 100));
        vm.warp(block.timestamp + ROLE_DELAY);
        d.applyRoles();

        AzaraDistributor.Proposal memory p = proposal(d, ROOT, 100);
        wallet.prepare(address(d), abi.encodeCall(d.propose, (p)));
        d.claim(id, address(wallet), 100, proofOf(d, nodes, id, Payout(address(wallet), 100)));

        assertTrue(wallet.called());
        assertFalse(wallet.succeeded());
        assertEq(wallet.result(), abi.encodeWithSelector(ReentrancyGuard.ReentrancyGuardReentrantCall.selector));
        assertEq(d.reserved(), 0);
    }
}

contract PolicyTest is AzaraTest {
    bytes32 internal constant ROOT = keccak256("root");

    function setUp() public override {
        super.setUp();
        vm.deal(address(distributor), 100 ether);
    }

    function schedule(uint256 at) internal {
        vm.warp(at);
        vm.prank(owner);
        distributor.schedulePolicy(NEW_POLICY);
    }

    function test_schedulingAnnouncesTheChange() public {
        vm.expectEmit(address(distributor));
        emit AzaraDistributor.PolicyScheduled(NEW_POLICY, START + ROLE_DELAY);
        vm.prank(owner);
        distributor.schedulePolicy(NEW_POLICY);
        (bytes32 hash, uint64 effectiveAt) = distributor.pendingPolicy();
        assertEq(hash, NEW_POLICY);
        assertEq(effectiveAt, START + ROLE_DELAY);
        assertEq(distributor.policyHash(), POLICY);
    }

    function test_startsWithThePeriodThatBeginsWhenTheDelayEnds() public {
        // The delay ends at START + PERIOD, exactly where the second period begins.
        schedule(START + PERIOD - ROLE_DELAY);
        uint256 id = propose(distributor, ROOT, 1 ether);
        assertEq(distributor.epoch(id).policyHash, POLICY, "the first period started before the change");
        attest(distributor, id);
        vm.warp(block.timestamp + REVIEW);

        AzaraDistributor.Proposal memory p = proposal(distributor, ROOT, 1 ether);
        vm.warp(p.periodEnd);
        vm.expectEmit(address(distributor));
        emit AzaraDistributor.PolicyApplied(NEW_POLICY);
        vm.prank(publisher);
        distributor.propose(p);
        assertEq(distributor.epoch(2).policyHash, NEW_POLICY);
        assertEq(distributor.policyHash(), NEW_POLICY);
        (, uint64 effectiveAt) = distributor.pendingPolicy();
        assertEq(effectiveAt, 0);
    }

    function test_doesNotStartOneSecondEarly() public {
        schedule(START + PERIOD - ROLE_DELAY + 1);
        uint256 id = propose(distributor, ROOT, 1 ether);
        attest(distributor, id);
        vm.warp(block.timestamp + REVIEW);
        id = propose(distributor, ROOT, 1 ether);
        assertEq(distributor.epoch(id).policyHash, POLICY);
        (bytes32 hash,) = distributor.pendingPolicy();
        assertEq(hash, NEW_POLICY, "still scheduled");
    }

    function test_cancellingTheEpochKeepsTheNewPolicy() public {
        schedule(START);
        uint256 id = propose(distributor, ROOT, 1 ether);
        attest(distributor, id);
        vm.warp(block.timestamp + REVIEW);
        id = propose(distributor, ROOT, 1 ether);
        assertEq(distributor.epoch(id).policyHash, NEW_POLICY);

        vm.prank(owner);
        distributor.cancel(id);
        assertEq(distributor.policyHash(), NEW_POLICY);
        id = propose(distributor, ROOT, 1 ether);
        assertEq(distributor.epoch(id).policyHash, NEW_POLICY);
    }

    function test_theLastScheduleWins() public {
        schedule(START);
        vm.warp(START + 1 days);
        vm.prank(owner);
        distributor.schedulePolicy(keccak256("other"));
        (bytes32 hash, uint64 effectiveAt) = distributor.pendingPolicy();
        assertEq(hash, keccak256("other"));
        assertEq(effectiveAt, START + 1 days + ROLE_DELAY);
    }

    function test_canBeWithdrawn() public {
        schedule(START);
        vm.expectEmit(address(distributor));
        emit AzaraDistributor.PolicyScheduleCancelled();
        vm.prank(owner);
        distributor.cancelScheduledPolicy();

        vm.prank(owner);
        vm.expectRevert(AzaraDistributor.NothingScheduled.selector);
        distributor.cancelScheduledPolicy();
    }

    function test_rejectsAnEmptyHash() public {
        vm.prank(owner);
        vm.expectRevert(AzaraDistributor.InvalidPolicy.selector);
        distributor.schedulePolicy(0);
    }

    /// Announces the new policy for the second period, and pays the first one.
    function startSecondPeriod() internal {
        schedule(START);
        uint256 id = propose(distributor, ROOT, 1 ether);
        attest(distributor, id);
        vm.warp(block.timestamp + REVIEW);
        assertEq(distributor.nextPeriodStart(), START + ROLE_DELAY);
    }

    /// Otherwise the owner could wait for the end of a period and then choose who gets its money.
    function test_cannotBeTakenBackOnceItsFirstPeriodHasBegun() public {
        startSecondPeriod();
        vm.warp(START + 2 * PERIOD);
        vm.prank(owner);
        vm.expectRevert(AzaraDistributor.NothingScheduled.selector);
        distributor.cancelScheduledPolicy();
        uint256 id = propose(distributor, ROOT, 1 ether);
        assertEq(distributor.epoch(id).periodStart, START + PERIOD);
        assertEq(distributor.epoch(id).policyHash, NEW_POLICY);
    }

    function test_aLaterScheduleLeavesTheRunningPeriodAlone() public {
        startSecondPeriod();
        bytes32 third = keccak256("third policy");
        vm.warp(START + 9 days);
        vm.expectEmit(address(distributor));
        emit AzaraDistributor.PolicyApplied(NEW_POLICY);
        vm.expectEmit(address(distributor));
        emit AzaraDistributor.PolicyScheduled(third, START + 16 days);
        vm.prank(owner);
        distributor.schedulePolicy(third);
        assertEq(distributor.policyHash(), NEW_POLICY);

        bytes32[3] memory wanted = [NEW_POLICY, NEW_POLICY, third]; // from day 7, from day 14, from day 21
        for (uint256 i = 0; i < wanted.length; i++) {
            uint256 id = propose(distributor, ROOT, 1 ether);
            assertEq(distributor.epoch(id).policyHash, wanted[i]);
            attest(distributor, id);
            vm.warp(block.timestamp + REVIEW);
        }
    }

    /// An epoch that can still be cancelled may give its period back, and that one belongs to the old policy.
    function test_waitsUntilThePeriodBeforeIsSettled() public {
        schedule(START);
        uint256 id = propose(distributor, ROOT, 1 ether);
        bytes[2] memory calls = [
            abi.encodeCall(distributor.cancelScheduledPolicy, ()),
            abi.encodeCall(distributor.schedulePolicy, (keccak256("third policy")))
        ];
        uint256 proposed = vm.snapshotState();
        for (uint256 i = 0; i < 3; i++) {
            vm.warp(START + PERIOD + (i == 1 ? STALE_AFTER + 1 : 0));
            if (i == 2) attest(distributor, id);
            for (uint256 j = 0; j < calls.length; j++) {
                vm.prank(owner);
                (bool ok, bytes memory reason) = address(distributor).call(calls[j]);
                assertFalse(ok);
                assertEq(reason, abi.encodeWithSelector(AzaraDistributor.EpochPending.selector, id));
            }
            vm.revertToState(proposed);
        }

        vm.prank(owner);
        distributor.cancel(id);
        vm.prank(owner);
        distributor.cancelScheduledPolicy();
        id = propose(distributor, ROOT, 1 ether);
        assertEq(distributor.epoch(id).policyHash, POLICY);
    }

    function test_canBeTakenBackUntilItsFirstPeriodBegins() public {
        AzaraFactory.CreateParams memory p = params(ETH);
        p.startAt = START + 20 days;
        distributor = AzaraDistributor(payable(factory.createDistributor(p)));
        schedule(START);
        uint256 waiting = vm.snapshotState();
        vm.warp(START + 20 days - 1);
        vm.prank(owner);
        distributor.cancelScheduledPolicy();
        assertEq(distributor.policyHash(), POLICY);

        vm.revertToState(waiting);
        vm.warp(START + 20 days);
        vm.prank(owner);
        vm.expectRevert(AzaraDistributor.NothingScheduled.selector);
        distributor.cancelScheduledPolicy();
    }
}

contract AttestTest is AzaraTest {
    bytes32 internal constant ROOT = keccak256("root");
    uint256 internal id;

    function setUp() public override {
        super.setUp();
        vm.deal(address(distributor), 100 ether);
        id = propose(distributor, ROOT, 1 ether);
    }

    function test_startsTheReview() public {
        uint64 claimableAt = uint64(block.timestamp) + REVIEW;
        vm.expectEmit(address(distributor));
        emit AzaraDistributor.EpochAttested(id, claimableAt, claimableAt + CLAIMS);
        vm.prank(attester);
        distributor.attest(id, ROOT, DATA);

        AzaraDistributor.Epoch memory e = distributor.epoch(id);
        assertEq(e.claimableAt, claimableAt);
        assertEq(e.expiresAt, claimableAt + CLAIMS);
    }

    function test_statusFollowsTheClock() public {
        attest(distributor, id);
        AzaraDistributor.Epoch memory e = distributor.epoch(id);
        assertStatus(distributor, id, AzaraDistributor.Status.Review);
        vm.warp(e.claimableAt - 1);
        assertStatus(distributor, id, AzaraDistributor.Status.Review);
        vm.warp(e.claimableAt);
        assertStatus(distributor, id, AzaraDistributor.Status.Open);
        vm.warp(e.expiresAt - 1);
        assertStatus(distributor, id, AzaraDistributor.Status.Open);
        vm.warp(e.expiresAt);
        assertStatus(distributor, id, AzaraDistributor.Status.Ended);
    }

    function test_onlyTheAttesterMayAttest() public {
        address[3] memory others = [owner, publisher, stranger];
        for (uint256 i = 0; i < others.length; i++) {
            vm.prank(others[i]);
            vm.expectRevert(AzaraDistributor.NotAttester.selector);
            distributor.attest(id, ROOT, DATA);
        }
    }

    function test_theHashesMustMatch() public {
        vm.startPrank(attester);
        vm.expectRevert(AzaraDistributor.RootMismatch.selector);
        distributor.attest(id, keccak256("other"), DATA);
        vm.expectRevert(AzaraDistributor.RootMismatch.selector);
        distributor.attest(id, ROOT, keccak256("other"));
    }

    function test_needsAProposedEpoch() public {
        vm.startPrank(attester);
        vm.expectRevert(wrongStatus(0, AzaraDistributor.Status.None));
        distributor.attest(0, 0, 0);
        vm.expectRevert(wrongStatus(2, AzaraDistributor.Status.None));
        distributor.attest(2, 0, 0);

        distributor.attest(id, ROOT, DATA);
        vm.expectRevert(wrongStatus(id, AzaraDistributor.Status.Review));
        distributor.attest(id, ROOT, DATA);

        distributor.cancel(id);
        vm.expectRevert(wrongStatus(id, AzaraDistributor.Status.Cancelled));
        distributor.attest(id, ROOT, DATA);
    }

    function test_aStaleEpochCannotBeAttested() public {
        vm.warp(block.timestamp + STALE_AFTER);
        assertStatus(distributor, id, AzaraDistributor.Status.Proposed);
        vm.warp(block.timestamp + 1);
        assertStatus(distributor, id, AzaraDistributor.Status.Stale);
        vm.prank(attester);
        vm.expectRevert(wrongStatus(id, AzaraDistributor.Status.Stale));
        distributor.attest(id, ROOT, DATA);
    }

    /// The scheduled attester takes over an epoch that was already waiting.
    function test_afterARoleChangeOnlyTheNewAttesterCounts() public {
        address next = makeAddr("next attester");
        vm.prank(owner);
        distributor.cancel(id);
        vm.prank(owner);
        distributor.scheduleRoles(publisher, next);
        vm.warp(block.timestamp + ROLE_DELAY);
        id = propose(distributor, ROOT, 1 ether);
        distributor.applyRoles();

        vm.prank(attester);
        vm.expectRevert(AzaraDistributor.NotAttester.selector);
        distributor.attest(id, ROOT, DATA);
        vm.prank(next);
        distributor.attest(id, ROOT, DATA);
        assertStatus(distributor, id, AzaraDistributor.Status.Review);
    }

    /// When an owner swaps the two roles, the old publisher must not confirm its own proposal.
    function test_oneKeyCannotProposeAndAttest() public {
        vm.prank(owner);
        distributor.cancel(id);
        vm.prank(owner);
        distributor.scheduleRoles(attester, publisher);
        vm.warp(block.timestamp + ROLE_DELAY);
        id = propose(distributor, ROOT, 1 ether);
        distributor.applyRoles();
        assertEq(distributor.attester(), publisher);

        vm.prank(publisher);
        vm.expectRevert(AzaraDistributor.NotAllowed.selector);
        distributor.attest(id, ROOT, DATA);

        // The same key may confirm what the new publisher proposes.
        vm.prank(publisher);
        distributor.cancel(id);
        id = propose(distributor, ROOT, 1 ether);
        attest(distributor, id);
        assertStatus(distributor, id, AzaraDistributor.Status.Review);
    }
}

contract CancelAndCloseTest is AzaraTest {
    bytes32 internal constant ROOT = keccak256("root");

    function setUp() public override {
        super.setUp();
        vm.deal(address(distributor), 100 ether);
    }

    function test_ownerPublisherAndAttesterMayCancel() public {
        address[3] memory allowed = [owner, publisher, attester];
        for (uint256 i = 0; i < allowed.length; i++) {
            uint256 id = propose(distributor, ROOT, 1 ether);
            vm.expectEmit(address(distributor));
            emit AzaraDistributor.EpochCancelled(id, allowed[i]);
            vm.prank(allowed[i]);
            distributor.cancel(id);
            assertStatus(distributor, id, AzaraDistributor.Status.Cancelled);

            id = propose(distributor, ROOT, 1 ether);
            attest(distributor, id);
            vm.prank(allowed[i]);
            distributor.cancel(id);
            assertStatus(distributor, id, AzaraDistributor.Status.Cancelled);
        }
        assertEq(distributor.reserved(), 0);
        assertEq(distributor.nextPeriodStart(), START);
        assertEq(address(distributor).balance, 100 ether);
    }

    function test_strangersMayOnlyCancelStaleEpochs() public {
        uint256 id = propose(distributor, ROOT, 1 ether);
        vm.startPrank(stranger);
        vm.expectRevert(AzaraDistributor.NotAllowed.selector);
        distributor.cancel(id);
        vm.warp(block.timestamp + STALE_AFTER + 1);
        distributor.cancel(id);
        vm.stopPrank();
        assertStatus(distributor, id, AzaraDistributor.Status.Cancelled);

        id = propose(distributor, ROOT, 1 ether);
        attest(distributor, id);
        vm.prank(stranger);
        vm.expectRevert(AzaraDistributor.NotAllowed.selector);
        distributor.cancel(id);
    }

    function test_nothingCanBeCancelledOnceClaimsOpen() public {
        vm.startPrank(owner);
        vm.expectRevert(wrongStatus(1, AzaraDistributor.Status.None));
        distributor.cancel(1);
        vm.stopPrank();

        (uint256 id,) = open(distributor, single(alice, 1 ether));
        vm.startPrank(owner);
        vm.expectRevert(wrongStatus(id, AzaraDistributor.Status.Open));
        distributor.cancel(id);
        vm.warp(block.timestamp + CLAIMS);
        vm.expectRevert(wrongStatus(id, AzaraDistributor.Status.Ended));
        distributor.cancel(id);
        distributor.close(id);
        vm.expectRevert(wrongStatus(id, AzaraDistributor.Status.Closed));
        distributor.cancel(id);
    }

    function test_aCancelledEpochCannotBeCancelledAgain() public {
        uint256 id = propose(distributor, ROOT, 1 ether);
        vm.startPrank(owner);
        distributor.cancel(id);
        vm.expectRevert(wrongStatus(id, AzaraDistributor.Status.Cancelled));
        distributor.cancel(id);
    }

    function test_theSamePeriodCanBeProposedAgain() public {
        Payout[] memory payouts = pair(alice, 1 ether, bob, 2 ether);
        bytes32[] memory oldNodes = Tree.build(leaves(distributor, 1, payouts));
        propose(distributor, oldNodes[0], 3 ether);
        attest(distributor, 1);
        vm.prank(owner);
        distributor.cancel(1);

        (uint256 id, bytes32[] memory nodes) = open(distributor, payouts);
        assertEq(id, 2);
        assertEq(distributor.epoch(id).periodStart, distributor.epoch(1).periodStart);

        // Proofs of the cancelled epoch are worthless in both epochs.
        bytes32[] memory oldProof = proofOf(distributor, oldNodes, 1, payouts[0]);
        vm.expectRevert(wrongStatus(1, AzaraDistributor.Status.Cancelled));
        distributor.claim(1, alice, 1 ether, oldProof);
        vm.expectRevert(AzaraDistributor.InvalidProof.selector);
        distributor.claim(id, alice, 1 ether, oldProof);

        distributor.claim(id, alice, 1 ether, proofOf(distributor, nodes, id, payouts[0]));
        assertEq(alice.balance, 1 ether);
    }

    function test_closingReturnsWhatNobodyClaimed() public {
        Payout[] memory payouts = pair(alice, 1 ether, bob, 2 ether);
        (uint256 id, bytes32[] memory nodes) = open(distributor, payouts);
        distributor.claim(id, alice, 1 ether, proofOf(distributor, nodes, id, payouts[0]));

        vm.expectRevert(wrongStatus(id, AzaraDistributor.Status.Open));
        distributor.close(id);

        vm.warp(distributor.epoch(id).expiresAt);
        vm.expectEmit(address(distributor));
        emit AzaraDistributor.EpochClosed(id, 2 ether);
        vm.prank(stranger);
        distributor.close(id);

        assertStatus(distributor, id, AzaraDistributor.Status.Closed);
        assertEq(distributor.reserved(), 0);
        assertEq(address(distributor).balance, 99 ether);
        assertEq(distributor.available(), 99 ether);

        vm.expectRevert(wrongStatus(id, AzaraDistributor.Status.Closed));
        distributor.close(id);
        bytes32[] memory proof = proofOf(distributor, nodes, id, payouts[1]);
        vm.expectRevert(wrongStatus(id, AzaraDistributor.Status.Closed));
        distributor.claim(id, bob, 2 ether, proof);
    }
}

/// @dev Everything that can be done with an epoch, tried in every status that it can have.
contract StatusTest is AzaraTest {
    function test_everyFunctionWorksInItsOwnStatusOnly() public {
        vm.deal(address(distributor), 100 ether);
        Payout[] memory payouts = pair(alice, 1 ether, bob, 2 ether);
        bytes32[] memory nodes = Tree.build(leaves(distributor, 1, payouts));
        bytes32[] memory proof = proofOf(distributor, nodes, 1, payouts[0]);
        bytes[5] memory calls = [
            abi.encodeCall(distributor.attest, (1, nodes[0], DATA)),
            abi.encodeCall(distributor.cancel, (1)),
            abi.encodeCall(distributor.claim, (1, alice, 1 ether, proof)),
            abi.encodeCall(distributor.claimTo, (1, 1 ether, proof, bob)),
            abi.encodeCall(distributor.close, (1))
        ];
        address[5] memory callers = [attester, owner, stranger, alice, stranger];

        for (uint8 i = 0; i <= uint8(type(AzaraDistributor.Status).max); i++) {
            AzaraDistributor.Status status = AzaraDistributor.Status(i);
            uint256 untouched = vm.snapshotState();
            reach(status, nodes[0]);
            assertStatus(distributor, 1, status);
            for (uint256 j = 0; j < calls.length; j++) {
                uint256 before = vm.snapshotState();
                vm.prank(callers[j]);
                (bool worked, bytes memory answer) = address(distributor).call(calls[j]);
                assertEq(
                    worked, isAllowed(j, status), string.concat("call ", vm.toString(j), " in status ", vm.toString(i))
                );
                if (!worked) assertEq(answer, wrongStatus(1, status));
                vm.revertToState(before);
            }
            vm.revertToState(untouched);
        }
    }

    function isAllowed(uint256 call, AzaraDistributor.Status status) private pure returns (bool) {
        if (call == 0) return status == AzaraDistributor.Status.Proposed;
        if (call == 1) {
            return status == AzaraDistributor.Status.Proposed || status == AzaraDistributor.Status.Stale
                || status == AzaraDistributor.Status.Review;
        }
        return status == (call == 4 ? AzaraDistributor.Status.Ended : AzaraDistributor.Status.Open);
    }

    /// @dev Brings the first epoch into a status.
    function reach(AzaraDistributor.Status status, bytes32 root) private {
        if (status == AzaraDistributor.Status.None) return;
        propose(distributor, root, 3 ether);
        if (status == AzaraDistributor.Status.Proposed) return;
        if (status == AzaraDistributor.Status.Stale) return vm.warp(block.timestamp + STALE_AFTER + 1);
        if (status == AzaraDistributor.Status.Cancelled) {
            vm.prank(owner);
            return distributor.cancel(1);
        }
        attest(distributor, 1);
        if (status == AzaraDistributor.Status.Review) return;
        AzaraDistributor.Epoch memory e = distributor.epoch(1);
        vm.warp(status == AzaraDistributor.Status.Open ? e.claimableAt : e.expiresAt);
        if (status == AzaraDistributor.Status.Closed) distributor.close(1);
    }
}

contract ClaimTest is AzaraTest {
    function setUp() public override {
        super.setUp();
        vm.deal(address(distributor), 100 ether);
    }

    function test_paysTheAccountWhoeverCalls() public {
        Payout[] memory payouts = pair(alice, 1 ether, bob, 2 ether);
        (uint256 id, bytes32[] memory nodes) = open(distributor, payouts);

        vm.expectEmit(address(distributor));
        emit AzaraDistributor.Claimed(id, alice, alice, 1 ether);
        vm.prank(stranger);
        distributor.claim(id, alice, 1 ether, proofOf(distributor, nodes, id, payouts[0]));

        assertEq(alice.balance, 1 ether);
        assertEq(stranger.balance, 0);
        assertTrue(distributor.hasClaimed(id, alice));
        assertFalse(distributor.hasClaimed(id, bob));
        assertEq(distributor.epoch(id).claimed, 1 ether);
        assertEq(distributor.reserved(), 2 ether);
    }

    function test_claimToSendsElsewhere() public {
        (uint256 id, bytes32[] memory nodes) = open(distributor, pair(alice, 1 ether, bob, 2 ether));
        bytes32[] memory proof = proofOf(distributor, nodes, id, Payout(alice, 1 ether));
        address elsewhere = makeAddr("elsewhere");

        // Only Alice's own call finds her leaf.
        vm.prank(stranger);
        vm.expectRevert(AzaraDistributor.InvalidProof.selector);
        distributor.claimTo(id, 1 ether, proof, elsewhere);

        vm.startPrank(alice);
        vm.expectRevert(AzaraDistributor.InvalidRecipient.selector);
        distributor.claimTo(id, 1 ether, proof, address(0));
        vm.expectRevert(AzaraDistributor.InvalidRecipient.selector);
        distributor.claimTo(id, 1 ether, proof, address(distributor));

        vm.expectEmit(address(distributor));
        emit AzaraDistributor.Claimed(id, alice, elsewhere, 1 ether);
        distributor.claimTo(id, 1 ether, proof, elsewhere);
        assertEq(elsewhere.balance, 1 ether);
        assertEq(alice.balance, 0);
    }

    function test_nobodyIsPaidTwice() public {
        Payout[] memory payouts = pair(alice, 1 ether, bob, 2 ether);
        (uint256 id, bytes32[] memory nodes) = open(distributor, payouts);
        bytes32[] memory proofA = proofOf(distributor, nodes, id, payouts[0]);
        bytes32[] memory proofB = proofOf(distributor, nodes, id, payouts[1]);

        distributor.claim(id, alice, 1 ether, proofA);
        vm.expectRevert(AzaraDistributor.AlreadyClaimed.selector);
        distributor.claim(id, alice, 1 ether, proofA);
        vm.prank(alice);
        vm.expectRevert(AzaraDistributor.AlreadyClaimed.selector);
        distributor.claimTo(id, 1 ether, proofA, stranger);

        vm.startPrank(bob);
        distributor.claimTo(id, 2 ether, proofB, stranger);
        vm.expectRevert(AzaraDistributor.AlreadyClaimed.selector);
        distributor.claim(id, bob, 2 ether, proofB);
    }

    function test_onlyWhileTheWindowIsOpen() public {
        Payout[] memory payouts = pair(alice, 1 ether, bob, 2 ether);
        bytes32[] memory nodes = Tree.build(leaves(distributor, 1, payouts));
        bytes32[] memory proof = proofOf(distributor, nodes, 1, payouts[0]);

        vm.expectRevert(wrongStatus(1, AzaraDistributor.Status.None));
        distributor.claim(1, alice, 1 ether, proof);

        // Neither service key alone gets an epoch to Open, however long it waits.
        propose(distributor, nodes[0], 3 ether);
        vm.expectRevert(wrongStatus(1, AzaraDistributor.Status.Proposed));
        distributor.claim(1, alice, 1 ether, proof);
        uint256 proposedAt = block.timestamp;
        vm.warp(proposedAt + STALE_AFTER + REVIEW + 1);
        vm.expectRevert(wrongStatus(1, AzaraDistributor.Status.Stale));
        distributor.claim(1, alice, 1 ether, proof);
        vm.warp(proposedAt);

        attest(distributor, 1);
        AzaraDistributor.Epoch memory e = distributor.epoch(1);
        vm.warp(e.claimableAt - 1);
        vm.expectRevert(wrongStatus(1, AzaraDistributor.Status.Review));
        distributor.claim(1, alice, 1 ether, proof);

        vm.warp(e.claimableAt);
        distributor.claim(1, alice, 1 ether, proof);

        vm.warp(e.expiresAt);
        proof = proofOf(distributor, nodes, 1, payouts[1]);
        vm.expectRevert(wrongStatus(1, AzaraDistributor.Status.Ended));
        distributor.claim(1, bob, 2 ether, proof);
    }

    function test_rejectsEveryForeignProof() public {
        AzaraDistributor other = create(ETH);
        vm.deal(address(other), 100 ether);
        Payout[] memory payouts = pair(alice, 1 ether, bob, 2 ether);
        (uint256 id, bytes32[] memory nodes) = open(distributor, payouts);
        (, bytes32[] memory otherNodes) = open(other, payouts);
        bytes32[] memory proof = proofOf(distributor, nodes, id, payouts[0]);

        vm.expectRevert(AzaraDistributor.InvalidProof.selector);
        distributor.claim(id, alice, 1 ether + 1, proof);
        vm.expectRevert(AzaraDistributor.InvalidProof.selector);
        distributor.claim(id, stranger, 1 ether, proof);
        vm.expectRevert(AzaraDistributor.InvalidProof.selector);
        distributor.claim(id, alice, 1 ether, new bytes32[](0));

        // The same payouts in another distributor and in the next epoch.
        bytes32[] memory otherProof = proofOf(other, otherNodes, id, payouts[0]);
        vm.expectRevert(AzaraDistributor.InvalidProof.selector);
        distributor.claim(id, alice, 1 ether, otherProof);
        (uint256 next, bytes32[] memory nextNodes) = open(distributor, payouts);
        vm.expectRevert(AzaraDistributor.InvalidProof.selector);
        distributor.claim(next, alice, 1 ether, proof);
        bytes32[] memory nextProof = proofOf(distributor, nextNodes, next, payouts[0]);
        vm.expectRevert(AzaraDistributor.InvalidProof.selector);
        distributor.claim(id, alice, 1 ether, nextProof);
    }

    /// An inner node of the tree is not a payout, because leaves are hashed twice.
    function test_innerNodesAreNotPayouts() public {
        Payout[] memory payouts = pair(alice, 1 ether, bob, 2 ether);
        (uint256 id, bytes32[] memory nodes) = open(distributor, payouts);
        vm.expectRevert(AzaraDistributor.InvalidProof.selector);
        distributor.claim(id, address(uint160(uint256(nodes[1]))), uint256(nodes[2]), new bytes32[](0));
    }

    function test_aProofOnAnotherChainIsWorthless() public {
        (uint256 id, bytes32[] memory nodes) = open(distributor, pair(alice, 1 ether, bob, 2 ether));
        bytes32[] memory proof = proofOf(distributor, nodes, id, Payout(alice, 1 ether));
        vm.chainId(block.chainid + 1);
        vm.expectRevert(AzaraDistributor.InvalidProof.selector);
        distributor.claim(id, alice, 1 ether, proof);
    }

    function test_aSingleLeafNeedsNoProof() public {
        (uint256 id, bytes32[] memory nodes) = open(distributor, single(alice, 1 ether));
        assertEq(nodes.length, 1);
        distributor.claim(id, alice, 1 ether, new bytes32[](0));
        assertEq(alice.balance, 1 ether);
    }

    /// Even a root that both services got wrong can't pay out more than its epoch reserved.
    function test_neverPaysMoreThanTheTotal() public {
        Payout[] memory payouts = pair(alice, 6 ether, bob, 4 ether + 1); // one unit too much
        bytes32[] memory nodes = Tree.build(leaves(distributor, 1, payouts));
        propose(distributor, nodes[0], 10 ether);
        attest(distributor, 1);
        vm.warp(block.timestamp + REVIEW);
        distributor.claim(1, alice, 6 ether, proofOf(distributor, nodes, 1, payouts[0]));
        bytes32[] memory proof = proofOf(distributor, nodes, 1, payouts[1]);
        vm.expectRevert(AzaraDistributor.ExceedsTotal.selector);
        distributor.claim(1, bob, 4 ether + 1, proof);
        assertEq(distributor.reserved(), 4 ether);
    }

    function test_aWalletThatRejectsEtherCanSendItElsewhere() public {
        RejectingWallet wallet = new RejectingWallet(alice);
        (uint256 id, bytes32[] memory nodes) = open(distributor, pair(address(wallet), 1 ether, bob, 2 ether));
        bytes32[] memory proof = proofOf(distributor, nodes, id, Payout(address(wallet), 1 ether));

        vm.expectRevert(AzaraDistributor.TransferFailed.selector);
        distributor.claim(id, address(wallet), 1 ether, proof);
        assertFalse(distributor.hasClaimed(id, address(wallet)));

        vm.prank(alice);
        wallet.execute(address(distributor), abi.encodeCall(distributor.claimTo, (id, 1 ether, proof, alice)));
        assertEq(alice.balance, 1 ether);
    }

    function test_reenteringPaysNothingMore() public {
        CallbackWallet wallet = new CallbackWallet();
        (uint256 id, bytes32[] memory nodes) = open(distributor, pair(address(wallet), 1 ether, bob, 2 ether));
        bytes32[] memory proof = proofOf(distributor, nodes, id, Payout(address(wallet), 1 ether));
        bytes[2] memory attacks = [
            abi.encodeCall(distributor.claim, (id, address(wallet), 1 ether, proof)),
            abi.encodeCall(distributor.claimTo, (id, 1 ether, proof, stranger))
        ];
        uint256 clean = vm.snapshotState();
        for (uint256 i = 0; i < attacks.length; i++) {
            wallet.prepare(address(distributor), attacks[i]);
            distributor.claim(id, address(wallet), 1 ether, proof);
            assertTrue(wallet.called());
            assertFalse(wallet.succeeded());
            assertEq(wallet.result(), abi.encodeWithSelector(ReentrancyGuard.ReentrancyGuardReentrantCall.selector));
            assertEq(address(wallet).balance, 1 ether);
            assertEq(address(distributor).balance, 99 ether);
            vm.revertToState(clean);
        }
    }

    function test_paysTokensOfEveryKind() public {
        StagingUSD usd = new StagingUSD(address(this));
        AzaraDistributor d = create(address(usd));
        usd.mint(address(d), 300);
        (uint256 id, bytes32[] memory nodes) = open(d, pair(alice, 100, bob, 200));
        d.claim(id, alice, 100, proofOf(d, nodes, id, Payout(alice, 100)));
        assertEq(usd.balanceOf(alice), 100);
        assertEq(usd.balanceOf(address(d)), 200);

        NoReturnToken old = new NoReturnToken();
        d = create(address(old));
        old.mint(address(d), 300);
        (id, nodes) = open(d, pair(alice, 100, bob, 200));
        d.claim(id, alice, 100, proofOf(d, nodes, id, Payout(alice, 100)));
        assertEq(old.balanceOf(alice), 100);
    }

    function test_aFrozenAccountDoesNotBlockTheOthers() public {
        FreezingToken token = new FreezingToken();
        AzaraDistributor d = create(address(token));
        token.mint(address(d), 300);
        (uint256 id, bytes32[] memory nodes) = open(d, pair(alice, 100, bob, 200));
        token.freeze(alice);
        bytes32[] memory proof = proofOf(d, nodes, id, Payout(alice, 100));
        vm.expectRevert(abi.encodeWithSelector(SafeERC20.SafeERC20FailedOperation.selector, address(token)));
        d.claim(id, alice, 100, proof);
        d.claim(id, bob, 200, proofOf(d, nodes, id, Payout(bob, 200)));
        assertEq(token.balanceOf(bob), 200);
        assertEq(d.reserved(), 100);
    }

    /// Everyone gets exactly their amount, in any order, and nothing stays reserved.
    function testFuzz_everyoneIsPaidExactly(uint256 seed, uint256 count) public {
        count = bound(count, 1, 12);
        Payout[] memory payouts = new Payout[](count);
        for (uint256 i = 0; i < count; i++) {
            payouts[i] = Payout(address(uint160(uint256(keccak256(abi.encode(seed, i))))), 0);
            payouts[i].amount = bound(uint256(keccak256(abi.encode(seed, i, "amount"))), 0, 8 ether);
        }
        payouts[0].amount++;
        (uint256 id, bytes32[] memory nodes) = open(distributor, payouts);

        uint256 first = seed % count;
        for (uint256 i = 0; i < count; i++) {
            Payout memory p = payouts[(first + i) % count];
            distributor.claim(id, p.account, p.amount, proofOf(distributor, nodes, id, p));
            assertEq(p.account.balance, p.amount);
        }
        assertEq(distributor.reserved(), 0);
        assertEq(address(distributor).balance, 100 ether - Tree.sum(payouts));
    }

    function testFuzz_noOtherPayoutIsAccepted(address account, uint256 amount, bytes32[] calldata proof) public {
        Payout[] memory payouts = pair(alice, 1 ether, bob, 2 ether);
        (uint256 id,) = open(distributor, payouts);
        vm.assume(!(account == alice && amount == 1 ether) && !(account == bob && amount == 2 ether));
        vm.expectRevert(AzaraDistributor.InvalidProof.selector);
        distributor.claim(id, account, amount, proof);
    }
}

contract OwnerTest is AzaraTest {
    function setUp() public override {
        super.setUp();
        vm.deal(address(distributor), 100 ether);
    }

    function test_strangersCannotUseOwnerFunctions() public {
        bytes[6] memory calls = [
            abi.encodeCall(distributor.scheduleRoles, (alice, bob)),
            abi.encodeCall(distributor.cancelScheduledRoles, ()),
            abi.encodeCall(distributor.schedulePolicy, (NEW_POLICY)),
            abi.encodeCall(distributor.cancelScheduledPolicy, ()),
            abi.encodeCall(distributor.rescue, (alice, bob, 1)),
            abi.encodeCall(distributor.transferOwnership, (bob))
        ];
        address[3] memory others = [publisher, attester, stranger];
        for (uint256 i = 0; i < calls.length; i++) {
            for (uint256 j = 0; j < others.length; j++) {
                vm.prank(others[j]);
                (bool ok, bytes memory reason) = address(distributor).call(calls[i]);
                assertFalse(ok);
                assertEq(reason, abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, others[j]));
            }
        }
    }

    function test_rolesChangeOnlyAfterTheDelay() public {
        vm.expectEmit(address(distributor));
        emit AzaraDistributor.RolesScheduled(alice, bob, START + ROLE_DELAY);
        vm.prank(owner);
        distributor.scheduleRoles(alice, bob);
        (address nextPublisher, address nextAttester, uint64 effectiveAt) = distributor.pendingRoles();
        assertEq(nextPublisher, alice);
        assertEq(nextAttester, bob);
        assertEq(effectiveAt, START + ROLE_DELAY);

        vm.warp(START + ROLE_DELAY - 1);
        vm.prank(owner);
        vm.expectRevert(AzaraDistributor.TooEarly.selector);
        distributor.applyRoles();
        assertEq(distributor.publisher(), publisher);
        assertEq(distributor.attester(), attester);

        vm.warp(START + ROLE_DELAY);
        vm.expectEmit(address(distributor));
        emit AzaraDistributor.RolesApplied(alice, bob);
        vm.prank(stranger);
        distributor.applyRoles();
        assertEq(distributor.publisher(), alice);
        assertEq(distributor.attester(), bob);

        vm.expectRevert(AzaraDistributor.NothingScheduled.selector);
        distributor.applyRoles();
    }

    function test_schedulingAgainRestartsTheDelay() public {
        vm.prank(owner);
        distributor.scheduleRoles(alice, bob);
        vm.warp(START + ROLE_DELAY - 1);
        vm.prank(owner);
        distributor.scheduleRoles(bob, alice);
        vm.warp(START + ROLE_DELAY);
        vm.expectRevert(AzaraDistributor.TooEarly.selector);
        distributor.applyRoles();
    }

    function test_scheduledRolesCanBeWithdrawn() public {
        vm.startPrank(owner);
        vm.expectRevert(AzaraDistributor.NothingScheduled.selector);
        distributor.cancelScheduledRoles();
        distributor.scheduleRoles(alice, bob);
        vm.expectEmit(address(distributor));
        emit AzaraDistributor.RolesScheduleCancelled();
        distributor.cancelScheduledRoles();
        vm.warp(START + ROLE_DELAY);
        vm.expectRevert(AzaraDistributor.NothingScheduled.selector);
        distributor.applyRoles();
    }

    function test_rolesMustBeTwoDifferentAddresses() public {
        vm.startPrank(owner);
        vm.expectRevert(AzaraDistributor.InvalidRoles.selector);
        distributor.scheduleRoles(address(0), bob);
        vm.expectRevert(AzaraDistributor.InvalidRoles.selector);
        distributor.scheduleRoles(alice, address(0));
        vm.expectRevert(AzaraDistributor.InvalidRoles.selector);
        distributor.scheduleRoles(alice, alice);
    }

    function test_thePayoutAssetCannotBeRescued() public {
        for (uint256 amount = 0; amount < 2; amount++) {
            vm.prank(owner);
            vm.expectRevert(AzaraDistributor.CannotRescueAsset.selector);
            distributor.rescue(ETH, owner, amount);
        }

        StagingUSD usd = new StagingUSD(address(this));
        AzaraDistributor d = create(address(usd));
        usd.mint(address(d), 100);
        vm.prank(owner);
        vm.expectRevert(AzaraDistributor.CannotRescueAsset.selector);
        d.rescue(address(usd), owner, 1);
    }

    /// The second address of a token moves the same balances, so it must not become a way out.
    function test_thePayoutAssetCannotBeRescuedThroughASecondAddress() public {
        TwoFacedToken token = new TwoFacedToken();
        AzaraDistributor d = create(address(token));
        token.mint(address(d), 100);
        address secondFace = address(token.secondFace());
        vm.prank(owner);
        vm.expectRevert(AzaraDistributor.CannotRescueAsset.selector);
        d.rescue(secondFace, owner, 1);
        assertEq(token.balanceOf(address(d)), 100);
    }

    function test_foreignAssetsCanBeRescued() public {
        StagingUSD usd = new StagingUSD(address(this));
        usd.mint(address(distributor), 100);
        vm.expectEmit(address(distributor));
        emit AzaraDistributor.ForeignAssetRescued(address(usd), alice, 40);
        vm.prank(owner);
        distributor.rescue(address(usd), alice, 40);
        assertEq(usd.balanceOf(alice), 40);

        // ETH can be forced into a token distributor, for example as a block reward.
        AzaraDistributor d = create(address(usd));
        vm.deal(address(d), 1 ether);
        vm.startPrank(owner);
        vm.expectRevert(AzaraDistributor.InvalidRecipient.selector);
        d.rescue(ETH, address(0), 1 ether);
        address rejecting = address(new RejectingWallet(alice));
        vm.expectRevert(AzaraDistributor.TransferFailed.selector);
        d.rescue(ETH, rejecting, 1 ether);
        d.rescue(ETH, alice, 1 ether);
        assertEq(alice.balance, 1 ether);
    }

    /// Funds that leave through a claim during a rescue would look like a rescued payout asset.
    function test_rescueCannotBeReentered() public {
        HookToken foreign = new HookToken();
        foreign.mint(address(distributor), 1);
        CallbackWallet wallet = new CallbackWallet();
        (uint256 id, bytes32[] memory nodes) = open(distributor, single(alice, 1 ether));
        assertEq(nodes.length, 1);
        wallet.prepare(address(distributor), abi.encodeCall(distributor.claim, (id, alice, 1 ether, new bytes32[](0))));
        vm.prank(owner);
        distributor.rescue(address(foreign), address(wallet), 1);
        assertTrue(wallet.called());
        assertFalse(wallet.succeeded());
        assertEq(alice.balance, 0);
    }

    function test_ownershipMovesInTwoStepsAndCannotBeGivenUp() public {
        vm.startPrank(owner);
        vm.expectRevert(AzaraDistributor.RenounceDisabled.selector);
        distributor.renounceOwnership();
        distributor.transferOwnership(alice);
        vm.stopPrank();
        assertEq(distributor.owner(), owner);
        assertEq(distributor.pendingOwner(), alice);
        vm.prank(alice);
        distributor.acceptOwnership();
        assertEq(distributor.owner(), alice);
    }
}
