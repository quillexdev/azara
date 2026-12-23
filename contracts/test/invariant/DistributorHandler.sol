// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Test} from "forge-std/Test.sol";
import {AzaraDistributor} from "../../src/AzaraDistributor.sol";
import {Payout, Tree} from "../helpers/Tree.sol";
import {StagingUSD} from "../mocks/Tokens.sol";
import {RejectingWallet} from "../mocks/Wallets.sol";

/// @dev Everyone who can touch a distributor, honest or not, acting in random order. `violation` is set
///      as soon as something happens that never may.
contract DistributorHandler is Test {
    uint64 private constant PERIOD = 1 days;

    AzaraDistributor public immutable d;
    address public immutable asset;
    StagingUSD private immutable _foreign;
    address private immutable _owner;
    address private immutable _stranger = makeAddr("stranger");

    address[] private _operators;
    address[] private _accounts;

    uint256 public deposited;
    uint256 public paid;
    string public violation;

    /// @dev The policy of every period whose beginning is certain.
    mapping(uint64 periodStart => bytes32) private _rulesOf;
    mapping(uint256 id => address) public proposer;
    mapping(uint256 id => address) public confirmedBy;
    mapping(uint256 id => mapping(address account => uint256)) public timesPaid;
    mapping(string what => uint256) public successes;
    mapping(uint256 id => Payout[]) private _payouts;
    mapping(uint256 id => bytes32[]) private _nodes;

    constructor(AzaraDistributor d_, address owner_, StagingUSD foreign_) {
        d = d_;
        asset = d_.asset();
        _owner = owner_;
        _foreign = foreign_;
        _operators = [d_.publisher(), d_.attester(), makeAddr("third operator"), makeAddr("fourth operator")];
        for (uint256 i = 0; i < 6; i++) {
            _accounts.push(address(uint160(0xACC0000 + i)));
        }
        _accounts.push(address(new RejectingWallet(address(this))));
    }

    function accountCount() external view returns (uint256) {
        return _accounts.length;
    }

    function accountAt(uint256 index) external view returns (address) {
        return _accounts[index];
    }

    function held() public view returns (uint256) {
        return asset == address(0) ? address(d).balance : IERC20(asset).balanceOf(address(d));
    }

    /// @dev The policy that the next epoch gets if it is proposed now. Once its period has begun and the
    ///      epoch before it is settled, this may never change again.
    function _checkRules() private {
        uint256 last = d.epochCount();
        AzaraDistributor.Status s = d.statusOf(last);
        uint64 start = d.nextPeriodStart();
        bool isSettled = s != AzaraDistributor.Status.Proposed && s != AzaraDistributor.Status.Stale
            && s != AzaraDistributor.Status.Review;
        if (!isSettled || block.timestamp < start) return;
        (bytes32 announced, uint64 effectiveAt) = d.pendingPolicy();
        bytes32 rules = effectiveAt != 0 && start >= effectiveAt ? announced : d.policyHash();
        if (_rulesOf[start] == 0) _rulesOf[start] = rules;
        else if (_rulesOf[start] != rules) violation = "the rules of a running period changed";
    }

    // ------------------------------------------------------------- everyone

    function fund(uint256 amount) public {
        amount = bound(amount, 1, 100 ether);
        if (asset == address(0)) {
            vm.deal(_stranger, amount);
            vm.prank(_stranger);
            (bool ok,) = address(d).call{value: amount}("");
            require(ok);
        } else {
            StagingUSD(asset).mint(address(d), amount);
        }
        deposited += amount;
    }

    function wait(uint256 time) public {
        vm.warp(block.timestamp + bound(time, 1 minutes, 6 days));
    }

    /// @dev Does the next useful thing, so that many runs get through whole epochs.
    function advance(uint256 seed) external {
        uint256 id = d.epochCount();
        AzaraDistributor.Status status = d.statusOf(id);
        if (status == AzaraDistributor.Status.Proposed) {
            attest(1);
        } else if (status == AzaraDistributor.Status.Review) {
            vm.warp(d.epoch(id).claimableAt);
        } else if (status == AzaraDistributor.Status.Open) {
            claim(id - 1, seed, seed % 2 == 0);
        } else if (status == AzaraDistributor.Status.Ended) {
            close(id - 1);
        } else if (status == AzaraDistributor.Status.Stale) {
            cancel(5);
        } else {
            if (d.available() == 0) fund(seed);
            propose(seed, 0);
        }
    }

    // ------------------------------------------------------------- services

    /// @param kind 0 and 1 are honest, 2 names a random total, 3 invents a root, 4 leaves out a single unit.
    function propose(uint256 seed, uint256 kind) public {
        kind = kind % 5;
        uint256 id = d.epochCount() + 1;
        uint64 start = d.nextPeriodStart();
        if (block.timestamp < start + PERIOD) vm.warp(start + PERIOD);
        // Most of the time an epoch covers every period that is over.
        uint64 covered = seed % 3 == 0 ? 1 : (uint64(block.timestamp) - start) / PERIOD;
        uint256 pool = d.available();
        if (pool == 0) return;

        delete _payouts[id];
        uint256 count = 1 + seed % _accounts.length;
        bytes32[] memory leaves = new bytes32[](count);
        uint256 total = 0;
        for (uint256 i = 0; i < count; i++) {
            Payout memory p = Payout(_accounts[(seed + i) % _accounts.length], _random(seed, i) % (pool / count + 1));
            leaves[i] = d.leafOf(id, p.account, p.amount);
            total += p.amount;
            _payouts[id].push(p);
        }
        if (kind == 2) total = 1 + _random(seed, count) % pool;
        if (kind == 4 && total > 1) total -= 1;
        if (total == 0) total = 1;
        _nodes[id] = Tree.build(leaves);

        _checkRules();
        address caller = d.publisher();
        vm.prank(caller);
        d.propose(
            AzaraDistributor.Proposal({
                epochId: id,
                root: kind == 3 ? keccak256(abi.encode(seed)) : _nodes[id][0],
                dataHash: keccak256(abi.encode(id, seed)),
                total: uint128(total),
                pool: pool,
                periodStart: start,
                periodEnd: start + covered * PERIOD,
                startBlock: 1,
                endBlock: 2,
                recipients: uint32(count),
                dataURI: ""
            })
        );
        if (_rulesOf[start] != 0 && d.epoch(id).policyHash != _rulesOf[start]) violation = "an epoch got other rules";
        proposer[id] = caller;
        successes["propose"]++;
    }

    function attest(uint256 who) public {
        uint256 id = d.epochCount();
        AzaraDistributor.Epoch memory e = d.epoch(id);
        address active = d.attester();
        address caller = who % 4 == 0 ? _operators[(who / 4) % _operators.length] : active;
        vm.prank(caller);
        try d.attest(id, e.root, e.dataHash) {
            if (caller != active) violation = "someone else attested";
            if (caller == proposer[id]) violation = "one key proposed and attested";
            confirmedBy[id] = caller;
            successes["attest"]++;
        } catch {}
    }

    function cancel(uint256 who) public {
        uint256 id = d.epochCount();
        AzaraDistributor.Status status = d.statusOf(id);
        address caller = who % 6 < 4 ? _operators[who % 6] : who % 6 == 4 ? _owner : _stranger;
        bool trusted = caller == _owner || caller == d.publisher() || caller == d.attester();
        uint256 before = held();
        vm.prank(caller);
        try d.cancel(id) {
            if (held() != before) violation = "cancel moved funds";
            bool early = status == AzaraDistributor.Status.Proposed || status == AzaraDistributor.Status.Review;
            if (!early && status != AzaraDistributor.Status.Stale) violation = "cancelled after claims opened";
            if (early && !trusted) violation = "a stranger cancelled";
            successes["cancel"]++;
        } catch {}
    }

    function close(uint256 which) public {
        uint256 id = _pick(which);
        AzaraDistributor.Status status = d.statusOf(id);
        uint256 before = held();
        vm.prank(_stranger);
        try d.close(id) {
            if (held() != before) violation = "close moved funds";
            if (status != AzaraDistributor.Status.Ended) violation = "closed too early";
            successes["close"]++;
        } catch {}
    }

    // ----------------------------------------------------------- recipients

    function claim(uint256 which, uint256 index, bool elsewhere) public {
        uint256 id = _pick(which);
        if (_payouts[id].length == 0) return;
        Payout memory p = _payouts[id][index % _payouts[id].length];
        bytes32[] memory proof = Tree.proof(_nodes[id], d.leafOf(id, p.account, p.amount));
        AzaraDistributor.Status status = d.statusOf(id);
        address to = elsewhere ? makeAddr("elsewhere") : p.account;
        uint256 before = _balance(to);

        vm.prank(elsewhere ? p.account : _stranger);
        (bool ok,) = address(d)
            .call(
                elsewhere
                    ? abi.encodeCall(d.claimTo, (id, p.amount, proof, to))
                    : abi.encodeCall(d.claim, (id, p.account, p.amount, proof))
            );
        if (!ok) return;
        if (status != AzaraDistributor.Status.Open) violation = "claimed outside the window";
        if (_balance(to) != before + p.amount) violation = "paid the wrong amount";
        paid += p.amount;
        timesPaid[id][p.account]++;
        successes["claim"]++;
    }

    /// @dev Tries payouts that are not in the tree: another amount, another account, another epoch's proof.
    function forge(uint256 which, uint256 seed) external {
        uint256 id = _pick(which);
        uint256 from = _pick(seed);
        if (_payouts[from].length == 0) return;
        Payout memory p = _payouts[from][seed % _payouts[from].length];
        bytes32[] memory proof = Tree.proof(_nodes[from], d.leafOf(from, p.account, p.amount));
        if (seed % 3 == 0) p.amount += 1 + seed % 1 ether;
        if (seed % 3 == 1) p.account = _stranger;
        if (seed % 3 == 2 && from == id) return;
        try d.claim(id, p.account, p.amount, proof) {
            violation = "a forged claim was paid";
        } catch {}
    }

    // ---------------------------------------------------------------- owner

    function scheduleRoles(uint256 seed) external {
        address nextPublisher = _operators[seed % _operators.length];
        address nextAttester = _operators[(seed / 7) % _operators.length];
        vm.prank(_owner);
        d.scheduleRoles(nextPublisher, nextAttester);
    }

    function applyRoles() external {
        vm.prank(_stranger);
        d.applyRoles();
        successes["applyRoles"]++;
    }

    function schedulePolicy(uint256 seed) public {
        _checkRules();
        vm.prank(_owner);
        try d.schedulePolicy(keccak256(abi.encode(seed))) {
            successes["schedulePolicy"]++;
        } catch {}
        _checkRules();
    }

    function cancelScheduledPolicy() public {
        _checkRules();
        vm.prank(_owner);
        try d.cancelScheduledPolicy() {
            successes["cancelScheduledPolicy"]++;
        } catch {}
        _checkRules();
    }

    function rescue(uint256 seed, uint256 amount) external {
        _foreign.mint(address(d), 1 ether);
        uint256 before = held();
        vm.prank(_owner);
        try d.rescue(seed % 2 == 0 ? asset : address(_foreign), _owner, amount % 2 ether) {
            if (held() < before) violation = "the owner took payout funds";
        } catch {}
    }

    // -------------------------------------------------------------- helpers

    function _pick(uint256 which) private view returns (uint256) {
        uint256 count = d.epochCount();
        return count == 0 ? 0 : 1 + which % count;
    }

    function _balance(address account) private view returns (uint256) {
        return asset == address(0) ? account.balance : IERC20(asset).balanceOf(account);
    }

    function _random(uint256 seed, uint256 index) private pure returns (uint256) {
        return uint256(keccak256(abi.encode(seed, index)));
    }
}
