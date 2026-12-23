// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

/// @title RevenueSplitter
/// @notice Sends a fixed share of everything it receives to a distributor. The share can never change.
///         The rest is credited to the beneficiary and withdrawn separately. If one of the two can't
///         receive funds, the other still gets its part.
contract RevenueSplitter is ReentrancyGuard {
    using SafeERC20 for IERC20;

    uint256 public constant BPS = 10_000;

    address public immutable distributor;
    address public immutable asset;
    uint16 public immutable shareBps;

    address public beneficiary;
    address public pendingBeneficiary;
    /// @notice The beneficiary's part that has been released but not withdrawn yet.
    uint256 public owed;
    uint256 public totalReceived;
    /// @notice What the distributor has got.
    uint256 public totalShared;
    /// @dev The distributor's part of earlier releases that it couldn't receive. It counts as pending.
    uint256 private _unsent;

    event Released(uint256 received, uint256 shared);
    event Withdrawn(address indexed beneficiary, uint256 amount);
    event BeneficiaryTransferStarted(address indexed from, address indexed to);
    event BeneficiaryTransferred(address indexed from, address indexed to);
    event ForeignAssetRescued(address indexed token, uint256 amount);

    error InvalidConfig();
    error AssetMismatch();
    error NothingToRelease();
    error NotBeneficiary();
    error TransferFailed();
    error CannotRescueAsset();

    /// @param asset_ The shared asset. address(0) means native ETH.
    // forge-lint: disable-next-line(missing-zero-check)
    constructor(address distributor_, address asset_, address beneficiary_, uint16 shareBps_) {
        if (distributor_ == address(0) || beneficiary_ == address(0) || shareBps_ == 0 || shareBps_ > BPS) {
            revert InvalidConfig();
        }
        distributor = distributor_;
        asset = asset_;
        beneficiary = beneficiary_;
        shareBps = shareBps_;
    }

    receive() external payable {
        if (asset != address(0)) revert AssetMismatch();
    }

    /// @notice What waits for the next release.
    function pending() public view returns (uint256) {
        uint256 held = _held();
        return held > owed ? held - owed : 0;
    }

    /// @notice Anyone may call this. The distributor's share is rounded up. If the distributor can't
    ///         receive it, for example because the asset has frozen its address, the share waits here
    ///         for the next release.
    function release() external nonReentrant {
        uint256 waiting = pending();
        // Sending dust here only makes an empty release possible, which harms nobody.
        // slither-disable-next-line incorrect-equality
        if (waiting == 0) revert NothingToRelease();
        uint256 received = waiting > _unsent ? waiting - _unsent : 0;
        uint256 rest = received - Math.mulDiv(received, shareBps, BPS, Math.Rounding.Ceil);
        uint256 shared = waiting - rest;
        owed += rest;
        totalReceived += received;
        // Only the call shows whether the share has arrived. Nothing else that moves funds or changes these
        // numbers can run during it, because every such function is nonReentrant.
        if (_sendToDistributor(shared)) {
            _unsent = 0;
            totalShared += shared;
            // forge-lint: disable-next-line(reentrancy-events)
            emit Released(received, shared);
        } else {
            // slither-disable-next-line incorrect-equality
            if (received == 0) revert TransferFailed(); // nothing has changed since the last attempt
            _unsent = shared;
            // forge-lint: disable-next-line(reentrancy-events)
            emit Released(received, 0);
        }
    }

    /// @notice Anyone may trigger this. The funds always go to the beneficiary.
    function withdraw() external nonReentrant {
        uint256 amount = owed;
        if (amount == 0) revert NothingToRelease();
        owed = 0;
        emit Withdrawn(beneficiary, amount);
        _send(asset, beneficiary, amount);
    }

    /// @notice Offers the beneficiary's part to another address, which has to accept it. The zero address
    ///         withdraws the offer.
    // forge-lint: disable-next-line(missing-zero-check)
    function transferBeneficiary(address to) external {
        if (msg.sender != beneficiary) revert NotBeneficiary();
        // forge-lint: disable-next-line(missing-events-access-control)
        pendingBeneficiary = to;
        emit BeneficiaryTransferStarted(msg.sender, to);
    }

    function acceptBeneficiary() external {
        if (msg.sender != pendingBeneficiary) revert NotBeneficiary();
        emit BeneficiaryTransferred(beneficiary, msg.sender);
        beneficiary = msg.sender;
        // forge-lint: disable-next-line(missing-events-access-control)
        delete pendingBeneficiary;
    }

    /// @notice Sends tokens that are not shared to the beneficiary. The shared asset can't leave this way.
    function rescue(address token, uint256 amount) external nonReentrant {
        if (msg.sender != beneficiary) revert NotBeneficiary();
        if (token == asset) revert CannotRescueAsset();
        uint256 held = _held();
        emit ForeignAssetRescued(token, amount);
        _send(token, msg.sender, amount);
        // Some tokens have a second address that moves the same balances. The check stops that, unless
        // such a token also calls its receiver: revenue that is let in during the call hides the loss.
        // slither-disable-next-line reentrancy-balance
        if (_held() < held) revert CannotRescueAsset();
    }

    function _held() private view returns (uint256) {
        return asset == address(0) ? address(this).balance : IERC20(asset).balanceOf(address(this));
    }

    /// @dev Says whether the shared asset has arrived, instead of failing.
    function _sendToDistributor(uint256 amount) private returns (bool sent) {
        if (asset != address(0)) return IERC20(asset).trySafeTransfer(distributor, amount);
        // Only `release` calls this, and it is nonReentrant.
        // forge-lint: disable-next-item(arbitrary-send-eth, reentrancy-balance, reentrancy-eth)
        // slither-disable-next-line arbitrary-send-eth,low-level-calls
        (sent,) = distributor.call{value: amount}("");
    }

    function _send(address token, address to, uint256 amount) private {
        if (token == address(0)) {
            // `to` is the beneficiary. Every caller is nonReentrant.
            // forge-lint: disable-next-item(arbitrary-send-eth, reentrancy-balance)
            // slither-disable-next-line arbitrary-send-eth,low-level-calls
            (bool ok,) = to.call{value: amount}("");
            if (!ok) revert TransferFailed();
        } else {
            IERC20(token).safeTransfer(to, amount);
        }
    }
}
