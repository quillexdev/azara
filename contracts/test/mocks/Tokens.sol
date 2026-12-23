// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";

/// @dev One address mints. Used on test chains only.
abstract contract MintedToken is ERC20 {
    address public immutable minter;

    error NotMinter();

    constructor(address minter_) {
        minter = minter_;
    }

    function mint(address to, uint256 amount) external {
        if (msg.sender != minter) revert NotMinter();
        _mint(to, amount);
    }
}

/// @title StagingUSD
/// @notice Has no value. Stands in for a dollar token on Robinhood Chain Testnet.
contract StagingUSD is MintedToken {
    constructor(address minter_) ERC20("Staging USD", "StagingUSD") MintedToken(minter_) {}

    function decimals() public pure override returns (uint8) {
        return 6;
    }
}

/// @title StagingToken
/// @notice Has no value. Stands in for a project token on Robinhood Chain Testnet.
contract StagingToken is MintedToken {
    constructor(address minter_) ERC20("Staging Token", "StagingToken") MintedToken(minter_) {}

    function burn(uint256 amount) external {
        _burn(msg.sender, amount);
    }
}

/// @dev Wrapped ETH for the private rehearsal chain.
contract RehearsalWETH is ERC20 {
    error SendFailed();

    constructor() ERC20("Wrapped Ether", "WETH") {}

    receive() external payable {
        _mint(msg.sender, msg.value);
    }

    function deposit() external payable {
        _mint(msg.sender, msg.value);
    }

    function withdraw(uint256 amount) external {
        _burn(msg.sender, amount);
        (bool ok,) = msg.sender.call{value: amount}("");
        if (!ok) revert SendFailed();
    }
}

/// @dev Changes balances without an event, which reconciliation has to notice.
contract SilentToken is MintedToken {
    mapping(address account => uint256) private _hidden;

    constructor(address minter_) ERC20("Silent Token", "SILENT") MintedToken(minter_) {}

    function shave(address account, uint256 amount) external {
        if (msg.sender != minter) revert NotMinter();
        _hidden[account] += amount;
    }

    function balanceOf(address account) public view override returns (uint256) {
        return super.balanceOf(account) - _hidden[account];
    }
}

/// @dev Moves tokens between numbered accounts by itself, so that few transactions fill a whole ledger.
contract BusyToken is MintedToken {
    constructor(address minter_) ERC20("Busy Token", "BUSY") MintedToken(minter_) {}

    function accountOf(uint256 number) public pure returns (address) {
        return address(uint160(uint256(keccak256(abi.encode(number)))));
    }

    /// @dev Gives every account from `first` on the same amount.
    function mintMany(uint256 first, uint256 count, uint256 amount) external {
        if (msg.sender != minter) revert NotMinter();
        for (uint256 i = first; i < first + count; i++) {
            _mint(accountOf(i), amount);
        }
    }

    /// @dev Transfer `i` goes from account `i` to the one `step` places after it, in a circle of `accounts`.
    function moveMany(uint256 first, uint256 count, uint256 accounts, uint256 step, uint256 unit) external {
        if (msg.sender != minter) revert NotMinter();
        for (uint256 i = first; i < first + count; i++) {
            _transfer(accountOf(i % accounts), accountOf((i + step) % accounts), (1 + i % 1000) * unit);
        }
    }
}

/// @dev Like the oldest dollar tokens: transfers return nothing.
contract NoReturnToken {
    mapping(address account => uint256) public balanceOf;

    function mint(address to, uint256 amount) external {
        balanceOf[to] += amount;
    }

    function transfer(address to, uint256 amount) external {
        balanceOf[msg.sender] -= amount;
        balanceOf[to] += amount;
    }
}

/// @dev Reports failure instead of reverting, for accounts its issuer has frozen.
contract FreezingToken is ERC20 {
    mapping(address account => bool) public frozen;

    constructor() ERC20("Freezing Token", "FREEZE") {}

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }

    function freeze(address account) external {
        frozen[account] = true;
    }

    function thaw(address account) external {
        frozen[account] = false;
    }

    function transfer(address to, uint256 amount) public override returns (bool) {
        if (frozen[to] || frozen[msg.sender]) return false;
        return super.transfer(to, amount);
    }
}

/// @dev Calls the recipient before it moves the balance.
contract HookToken is ERC20 {
    constructor() ERC20("Hook Token", "HOOK") {}

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }

    function transfer(address to, uint256 amount) public override returns (bool) {
        if (to.code.length > 0) IHooked(to).beforeReceive();
        return super.transfer(to, amount);
    }
}

interface IHooked {
    function beforeReceive() external;
}

/// @dev One set of balances behind two addresses, as some upgraded tokens have.
contract TwoFacedToken is ERC20 {
    SecondFace public immutable secondFace;

    constructor() ERC20("Two Faced", "TWO") {
        secondFace = new SecondFace(this);
    }

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }

    function moveFor(address from, address to, uint256 amount) external returns (bool) {
        require(msg.sender == address(secondFace));
        _transfer(from, to, amount);
        return true;
    }
}

contract SecondFace {
    TwoFacedToken public immutable first;

    constructor(TwoFacedToken first_) {
        first = first_;
    }

    function transfer(address to, uint256 amount) external returns (bool) {
        return first.moveFor(msg.sender, to, amount);
    }

    function balanceOf(address account) external view returns (uint256) {
        return first.balanceOf(account);
    }
}
