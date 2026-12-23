// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {AzaraDistributor} from "../src/AzaraDistributor.sol";
import {RevenueSplitter} from "../src/RevenueSplitter.sol";
import {AzaraTest} from "./helpers/AzaraTest.sol";
import {FreezingToken, HookToken, StagingUSD, TwoFacedToken} from "./mocks/Tokens.sol";
import {CallbackWallet, LegacyPayer, RejectingWallet} from "./mocks/Wallets.sol";

contract SplitterTest is AzaraTest {
    RevenueSplitter internal splitter;
    StagingUSD internal usd;
    AzaraDistributor internal usdDistributor;
    RevenueSplitter internal usdSplitter;

    function setUp() public override {
        super.setUp();
        splitter = split(address(distributor), alice, 3_000);
        usd = new StagingUSD(address(this));
        usdDistributor = create(address(usd));
        usdSplitter = split(address(usdDistributor), alice, 3_333);
    }

    function split(address d, address beneficiary, uint16 bps) internal returns (RevenueSplitter) {
        return RevenueSplitter(payable(factory.createSplitter(d, beneficiary, bps)));
    }

    function test_rejectsBadConfiguration() public {
        vm.expectRevert(RevenueSplitter.InvalidConfig.selector);
        new RevenueSplitter(address(0), ETH, alice, 1);
        vm.expectRevert(RevenueSplitter.InvalidConfig.selector);
        new RevenueSplitter(address(distributor), ETH, address(0), 1);
        vm.expectRevert(RevenueSplitter.InvalidConfig.selector);
        new RevenueSplitter(address(distributor), ETH, alice, 0);
        vm.expectRevert(RevenueSplitter.InvalidConfig.selector);
        new RevenueSplitter(address(distributor), ETH, alice, 10_001);
        assertEq(new RevenueSplitter(address(distributor), ETH, alice, 10_000).shareBps(), 10_000);
        assertEq(splitter.BPS(), 10_000);
    }

    function test_sharesWhatArrives() public {
        new LegacyPayer().pay{value: 10 ether}(payable(address(splitter)));
        assertEq(splitter.pending(), 10 ether);
        vm.expectEmit(address(splitter));
        emit RevenueSplitter.Released(10 ether, 3 ether);
        vm.prank(stranger);
        splitter.release();
        assertEq(distributor.available(), 3 ether);
        assertEq(splitter.owed(), 7 ether);
        assertEq(splitter.pending(), 0);
        assertEq(splitter.totalReceived(), 10 ether);
        assertEq(splitter.totalShared(), 3 ether);

        vm.expectRevert(RevenueSplitter.NothingToRelease.selector);
        splitter.release();

        vm.expectEmit(address(splitter));
        emit RevenueSplitter.Withdrawn(alice, 7 ether);
        vm.prank(stranger);
        splitter.withdraw();
        assertEq(alice.balance, 7 ether);
        assertEq(address(splitter).balance, 0);
        vm.expectRevert(RevenueSplitter.NothingToRelease.selector);
        splitter.withdraw();
    }

    function test_roundsUpForTheDistributor() public {
        usd.mint(address(usdSplitter), 100);
        usdSplitter.release();
        assertEq(usd.balanceOf(address(usdDistributor)), 34, "33.33 becomes 34");
        assertEq(usdSplitter.owed(), 66);
        usdSplitter.withdraw();
        assertEq(usd.balanceOf(alice), 66);
    }

    function test_newRevenueDoesNotTouchWhatIsOwed() public {
        usd.mint(address(usdSplitter), 10_000);
        usdSplitter.release();
        usd.mint(address(usdSplitter), 10_000);
        assertEq(usdSplitter.pending(), 10_000);
        usdSplitter.release();
        assertEq(usdSplitter.owed(), 13_334);
        assertEq(usdSplitter.totalReceived(), 20_000);
        assertEq(usdSplitter.totalShared(), 6_666);
    }

    function test_pendingIsZeroWhenTheAssetShrinks() public {
        usd.mint(address(usdSplitter), 10_000);
        usdSplitter.release();
        vm.mockCall(address(usd), abi.encodeCall(usd.balanceOf, (address(usdSplitter))), abi.encode(uint256(1)));
        assertEq(usdSplitter.pending(), 0);
    }

    function test_aTokenSplitterRejectsEther() public {
        vm.deal(stranger, 1 ether);
        vm.prank(stranger);
        (bool ok, bytes memory reason) = address(usdSplitter).call{value: 1 ether}("");
        assertFalse(ok);
        assertEq(reason, abi.encodeWithSelector(RevenueSplitter.AssetMismatch.selector));
    }

    /// A beneficiary that can't receive ETH only blocks itself.
    function test_aRejectingBeneficiaryDoesNotBlockTheDistributor() public {
        RevenueSplitter s = split(address(distributor), address(new RejectingWallet(alice)), 5_000);
        vm.deal(address(s), 2 ether);
        s.release();
        assertEq(address(distributor).balance, 1 ether);
        vm.expectRevert(RevenueSplitter.TransferFailed.selector);
        s.withdraw();
        assertEq(s.owed(), 1 ether);
        vm.deal(address(s), address(s).balance + 2 ether);
        s.release();
        assertEq(address(distributor).balance, 2 ether);
    }

    /// The other way round: the asset has frozen the distributor, and the beneficiary still gets its part.
    function test_aFrozenDistributorDoesNotBlockTheBeneficiary() public {
        FreezingToken token = new FreezingToken();
        address d = address(create(address(token)));
        RevenueSplitter s = split(d, alice, 2_000);
        token.mint(address(s), 10_000);
        token.freeze(d);
        vm.expectEmit(address(s));
        emit RevenueSplitter.Released(10_000, 0);
        s.release();
        assertEq(s.owed(), 8_000);
        assertEq(s.pending(), 2_000, "the distributor's part waits");
        assertEq(s.totalReceived(), 10_000);
        assertEq(s.totalShared(), 0);
        s.withdraw();
        assertEq(token.balanceOf(alice), 8_000);

        // Another attempt changes nothing, and what waits is never split again.
        vm.expectRevert(RevenueSplitter.TransferFailed.selector);
        s.release();
        token.mint(address(s), 1_000);
        s.release();
        assertEq(s.owed(), 800);
        assertEq(s.pending(), 2_200);

        token.thaw(d);
        vm.expectEmit(address(s));
        emit RevenueSplitter.Released(0, 2_200);
        s.release();
        assertEq(token.balanceOf(d), 2_200);
        assertEq(s.totalShared(), 2_200);
        assertEq(s.totalReceived(), 11_000);
        assertEq(s.owed(), 800);
        vm.expectRevert(RevenueSplitter.NothingToRelease.selector);
        s.release();
    }

    /// Most dollar tokens revert for a frozen account instead of returning false.
    function test_theBeneficiaryGetsItsPartHoweverTheTransferFails() public {
        usd.mint(address(usdSplitter), 10_000);
        bytes memory transfer = abi.encodeCall(usd.transfer, (address(usdDistributor), 3_333));
        vm.mockCallRevert(address(usd), transfer, "frozen");
        usdSplitter.release();
        assertEq(usdSplitter.owed(), 6_667);
        vm.clearMockedCalls();
        usdSplitter.release();
        assertEq(usd.balanceOf(address(usdDistributor)), 3_333);

        RevenueSplitter s = new RevenueSplitter(address(new RejectingWallet(bob)), ETH, alice, 5_000);
        vm.deal(address(s), 2 ether);
        s.release();
        s.withdraw();
        assertEq(alice.balance, 1 ether);
        assertEq(s.pending(), 1 ether);
    }

    /// Some issuers can wipe a frozen balance. What is owed to the beneficiary is never sent to the distributor.
    function test_sendsNoMoreThanWhatIsLeft() public {
        FreezingToken token = new FreezingToken();
        address d = address(create(address(token)));
        RevenueSplitter s = split(d, alice, 2_000);
        token.mint(address(s), 10_000);
        token.freeze(d);
        s.release();
        deal(address(token), address(s), 8_500);
        assertEq(s.pending(), 500);
        token.thaw(d);
        s.release();
        assertEq(token.balanceOf(d), 500);
        assertEq(s.pending(), 0);
        s.withdraw();
        assertEq(token.balanceOf(alice), 8_000);
    }

    function test_theBeneficiaryMovesInTwoSteps() public {
        vm.expectRevert(RevenueSplitter.NotBeneficiary.selector);
        splitter.transferBeneficiary(bob);
        vm.expectEmit(address(splitter));
        emit RevenueSplitter.BeneficiaryTransferStarted(alice, bob);
        vm.prank(alice);
        splitter.transferBeneficiary(bob);
        assertEq(splitter.pendingBeneficiary(), bob);

        vm.prank(alice);
        vm.expectRevert(RevenueSplitter.NotBeneficiary.selector);
        splitter.acceptBeneficiary();
        vm.expectEmit(address(splitter));
        emit RevenueSplitter.BeneficiaryTransferred(alice, bob);
        vm.prank(bob);
        splitter.acceptBeneficiary();
        assertEq(splitter.beneficiary(), bob);
        assertEq(splitter.pendingBeneficiary(), address(0));

        // An offer can be withdrawn.
        vm.prank(bob);
        splitter.transferBeneficiary(alice);
        vm.prank(bob);
        splitter.transferBeneficiary(address(0));
        vm.prank(alice);
        vm.expectRevert(RevenueSplitter.NotBeneficiary.selector);
        splitter.acceptBeneficiary();
    }

    function test_onlyForeignAssetsCanBeRescued() public {
        usd.mint(address(splitter), 50);
        vm.expectRevert(RevenueSplitter.NotBeneficiary.selector);
        splitter.rescue(address(usd), 50);

        vm.startPrank(alice);
        vm.expectRevert(RevenueSplitter.CannotRescueAsset.selector);
        splitter.rescue(ETH, 1);
        vm.expectRevert(RevenueSplitter.CannotRescueAsset.selector);
        usdSplitter.rescue(address(usd), 1);
        vm.expectEmit(address(splitter));
        emit RevenueSplitter.ForeignAssetRescued(address(usd), 50);
        splitter.rescue(address(usd), 50);
        assertEq(usd.balanceOf(alice), 50);

        vm.deal(address(usdSplitter), 1 ether);
        usdSplitter.rescue(ETH, 1 ether);
        assertEq(alice.balance, 1 ether);
    }

    function test_theSharedAssetCannotBeRescuedThroughASecondAddress() public {
        TwoFacedToken token = new TwoFacedToken();
        RevenueSplitter s = split(address(create(address(token))), alice, 5_000);
        token.mint(address(s), 100);
        address secondFace = address(token.secondFace());
        vm.prank(alice);
        vm.expectRevert(RevenueSplitter.CannotRescueAsset.selector);
        s.rescue(secondFace, 1);
        assertEq(token.balanceOf(address(s)), 100);
    }

    /// Funds that leave through a release during a rescue would look like a rescued shared asset.
    function test_rescueCannotBeReentered() public {
        HookToken foreign = new HookToken();
        CallbackWallet wallet = new CallbackWallet();
        RevenueSplitter s = split(address(distributor), address(wallet), 5_000);
        vm.deal(address(s), 2 ether);
        foreign.mint(address(s), 1);
        wallet.prepare(address(s), abi.encodeCall(s.release, ()));
        assertTrue(wallet.execute(address(s), abi.encodeCall(s.rescue, (address(foreign), 1))));
        assertTrue(wallet.called());
        assertFalse(wallet.succeeded());
        assertEq(address(s).balance, 2 ether);
    }

    function test_reenteringPaysNothingMore() public {
        CallbackWallet wallet = new CallbackWallet();
        RevenueSplitter s = split(address(distributor), address(wallet), 5_000);
        vm.deal(address(s), 2 ether);
        s.release();
        vm.deal(address(s), address(s).balance + 2 ether);
        bytes[2] memory attacks = [abi.encodeCall(s.withdraw, ()), abi.encodeCall(s.release, ())];
        uint256 clean = vm.snapshotState();
        for (uint256 i = 0; i < attacks.length; i++) {
            wallet.prepare(address(s), attacks[i]);
            s.withdraw();
            assertTrue(wallet.called());
            assertFalse(wallet.succeeded());
            assertEq(wallet.result(), abi.encodeWithSelector(ReentrancyGuard.ReentrancyGuardReentrantCall.selector));
            assertEq(address(wallet).balance, 1 ether);
            vm.revertToState(clean);
        }
    }

    function testFuzz_nothingIsLostAndTheShareIsNeverTooSmall(uint96[4] calldata amounts, uint16 bps) public {
        bps = uint16(bound(bps, 1, 10_000));
        RevenueSplitter s = split(address(usdDistributor), alice, bps);
        uint256 received = 0;
        for (uint256 i = 0; i < amounts.length; i++) {
            if (amounts[i] == 0) continue;
            usd.mint(address(s), amounts[i]);
            received += amounts[i];
            s.release();
        }
        uint256 shared = usd.balanceOf(address(usdDistributor));
        assertEq(shared + s.owed(), received);
        assertEq(s.totalShared(), shared);
        assertGe(shared, Math.mulDiv(received, bps, 10_000, Math.Rounding.Ceil));
        assertLe(shared, Math.mulDiv(received, bps, 10_000) + amounts.length);
    }
}
