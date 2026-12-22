// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

/// @title RevenueSplitter
/// @notice Sends a fixed share of everything it receives to a distributor. The share can never change.
///         The rest is credited to the beneficiary and withdrawn separately, so a beneficiary that
///         can't receive funds can't block the distributor.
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
    uint256 public totalShared;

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

    /// @notice What has arrived since the last release.
    function pending() public view returns (uint256) {
        uint256 held = _held();
        return held > owed ? held - owed : 0;
    }

    /// @notice Anyone may call this. The distributor's share is rounded up.
    function release() external nonReentrant {
        uint256 amount = pending();
        // Sending dust here only makes an empty release possible, which harms nobody.
        // slither-disable-next-line incorrect-equality
        if (amount == 0) revert NothingToRelease();
        uint256 shared = Math.mulDiv(amount, shareBps, BPS, Math.Rounding.Ceil);
        owed += amount - shared;
        totalReceived += amount;
        totalShared += shared;
        emit Released(amount, shared);
        _send(asset, distributor, shared);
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
        // Some tokens have a second address that moves the same balances. Paying the difference back
        // during the call would pass this check, but then nothing has been taken.
        // slither-disable-next-line reentrancy-balance
        if (_held() < held) revert CannotRescueAsset();
    }

    function _held() private view returns (uint256) {
        return asset == address(0) ? address(this).balance : IERC20(asset).balanceOf(address(this));
    }

    function _send(address token, address to, uint256 amount) private {
        if (token == address(0)) {
            // `to` is the distributor or the beneficiary. Every caller is nonReentrant.
            // forge-lint: disable-next-item(arbitrary-send-eth, reentrancy-balance)
            // slither-disable-next-line arbitrary-send-eth,low-level-calls
            (bool ok,) = to.call{value: amount}("");
            if (!ok) revert TransferFailed();
        } else {
            IERC20(token).safeTransfer(to, amount);
        }
    }
}
