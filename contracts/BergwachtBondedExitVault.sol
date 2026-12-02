// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.24;

import {IQorePQC} from "./BergwachtExitVault.sol";

/// Two ML-DSA-87 watchers advance against an inbox withdrawal on Diana.
/// Each exit has its own CREATE2 repayment address. Settlement uses cash actually received there.
contract BergwachtBondedExitVault {
    address public constant PQC_VERIFY = 0x0000000000000000000000000000000000000a01;
    address public constant PQC_KEY_STATUS = 0x0000000000000000000000000000000000000a02;
    bytes32 private constant ADVANCE_DOMAIN = keccak256("bergwacht/bonded-exit/v1/advance");
    bytes32 private constant WITHDRAW_DOMAIN = keccak256("bergwacht/bonded-exit/v1/withdraw");

    struct Exit {
        address payout;
        bytes32 requestId;
        uint64 amountUqor;
        uint64 deadline;
    }

    struct Advance {
        bool used;
        uint256 settleBy;
        uint256 repaid;
        uint256 charged;
    }

    string public rollupId;
    address public immutable firstWatcher;
    address public immutable secondWatcher;
    address public immutable lp;
    uint16 public immutable feeBps;
    uint64 public immutable repaymentWindow;
    uint256 public totalBond;

    mapping(address => uint256) public bond;
    mapping(address => uint256) public locked;
    mapping(address => uint256) public withdrawNonce;
    mapping(bytes32 => Advance) public advances;

    event BondDeposited(address indexed watcher, uint256 amount);
    event Withdrawal(address indexed account, uint256 amount, uint256 nonce);
    event Fronted(bytes32 indexed id, address indexed payout, uint256 paid, uint256 settleBy);
    event Reconciled(bytes32 indexed id, uint256 received, uint256 charged, uint256 restored);

    error BadConfig();
    error AlreadyUsed();
    error Expired();
    error InvalidSignature();
    error Unauthorized();
    error InsufficientBond();
    error InsufficientLiquidity();
    error TransferFailed();

    constructor(string memory rollup, address first, address second, address provider, uint16 fee, uint64 window) {
        if (
            block.chainid != 9800 || bytes(rollup).length == 0 || first == address(0) || second == address(0)
                || provider == address(0) || first == second || provider == first || provider == second
                || fee > 1000 || window < 1 hours
        ) revert BadConfig();
        rollupId = rollup;
        firstWatcher = first;
        secondWatcher = second;
        lp = provider;
        feeBps = fee;
        repaymentWindow = window;
    }

    receive() external payable {}

    function depositBond() external payable {
        if (!_isWatcher(msg.sender)) revert Unauthorized();
        bond[msg.sender] += msg.value;
        totalBond += msg.value;
        emit BondDeposited(msg.sender, msg.value);
    }

    function availableLiquidity() public view returns (uint256) {
        return address(this).balance - totalBond;
    }

    function exitId(Exit calldata e) public pure returns (bytes32) {
        return keccak256(abi.encode(e.payout, e.requestId, e.amountUqor));
    }

    function repaymentAddress(Exit calldata e) public view returns (address) {
        bytes32 initHash = keccak256(
            abi.encodePacked(type(BergwachtBondedExitAddress).creationCode, abi.encode(address(this)))
        );
        return address(uint160(uint256(keccak256(abi.encodePacked(bytes1(0xff), address(this), exitId(e), initHash)))));
    }

    function exitMessage(Exit calldata e) public view returns (bytes memory) {
        return abi.encode(ADVANCE_DOMAIN, block.chainid, address(this), rollupId, exitId(e), e.deadline);
    }

    function withdrawMessage(address account, uint256 amount, uint256 nonce) public view returns (bytes memory) {
        return abi.encode(WITHDRAW_DOMAIN, block.chainid, address(this), account, amount, nonce);
    }

    function front(Exit calldata e, bytes[] calldata signatures) external {
        if (e.payout == address(0) || e.amountUqor == 0) revert BadConfig();
        if (block.timestamp > e.deadline) revert Expired();
        bytes32 id = exitId(e);
        (uint256 gross, uint256 pay) = _amounts(e);
        if (advances[id].used || repaymentAddress(e).balance >= gross) revert AlreadyUsed();
        if (signatures.length != 2) revert InvalidSignature();
        bytes memory message = exitMessage(e);
        bytes32 firstKey = _requireSigned(firstWatcher, signatures[0], message);
        bytes32 secondKey = _requireSigned(secondWatcher, signatures[1], message);
        if (firstKey == secondKey) revert InvalidSignature();

        if (availableLiquidity() < pay) revert InsufficientLiquidity();
        (uint256 first, uint256 second) = _split(pay);
        if (bond[firstWatcher] - locked[firstWatcher] < first || bond[secondWatcher] - locked[secondWatcher] < second) {
            revert InsufficientBond();
        }

        locked[firstWatcher] += first;
        locked[secondWatcher] += second;
        uint256 settleBy = block.timestamp + repaymentWindow;
        advances[id] = Advance(true, settleBy, 0, 0);
        emit Fronted(id, e.payout, pay, settleBy);
        _send(e.payout, pay);
    }

    /// Sends an ordinary withdrawal to the user if there was no advance. After an advance,
    /// permissionless reconciliation releases the bonds on repayment or charges missing principal at timeout.
    function sweep(Exit calldata e) external {
        if (e.payout == address(0) || e.amountUqor == 0) revert BadConfig();
        bytes32 id = exitId(e);
        Advance storage a = advances[id];
        address pocket = repaymentAddress(e);
        uint256 cash = pocket.balance;
        (uint256 gross, uint256 pay) = _amounts(e);

        if (!a.used && cash < gross) return;
        if (a.settleBy != 0 && cash < gross && block.timestamp < a.settleBy) return;

        if (cash != 0) {
            if (pocket.code.length == 0) new BergwachtBondedExitAddress{salt: id}(payable(address(this)));
            BergwachtBondedExitAddress(payable(pocket)).collect();
        }

        if (!a.used) {
            a.used = true;
            a.repaid = gross;
            _send(e.payout, cash);
            return;
        }

        uint256 received = cash < gross - a.repaid ? cash : gross - a.repaid;
        a.repaid += received;
        uint256 charged;
        uint256 restored;
        if (a.settleBy != 0) {
            a.settleBy = 0;
            (uint256 first, uint256 second) = _split(pay);
            locked[firstWatcher] -= first;
            locked[secondWatcher] -= second;
            if (received < pay) {
                charged = pay - received;
                a.charged = charged;
                (first, second) = _split(charged);
                bond[firstWatcher] -= first;
                bond[secondWatcher] -= second;
                totalBond -= charged;
            }
        } else if (a.charged != 0 && received != 0) {
            restored = received < a.charged ? received : a.charged;
            uint256 remaining = a.charged - restored;
            (uint256 first, uint256 second) = _split(a.charged);
            (uint256 firstRemaining, uint256 secondRemaining) = _split(remaining);
            bond[firstWatcher] += first - firstRemaining;
            bond[secondWatcher] += second - secondRemaining;
            totalBond += restored;
            a.charged = remaining;
        }

        emit Reconciled(id, received, charged, restored);
        if (cash > received) _send(e.payout, cash - received);
    }

    function withdraw(address account, uint256 amount, bytes calldata signature) external {
        if (account == lp) {
            if (amount > availableLiquidity()) revert InsufficientLiquidity();
        } else {
            if (!_isWatcher(account)) revert Unauthorized();
            if (amount > bond[account] - locked[account]) revert InsufficientBond();
        }
        uint256 nonce = withdrawNonce[account];
        _requireSigned(account, signature, withdrawMessage(account, amount, nonce));
        withdrawNonce[account] = nonce + 1;
        if (account != lp) {
            bond[account] -= amount;
            totalBond -= amount;
        }
        emit Withdrawal(account, amount, nonce);
        _send(account, amount);
    }

    function _isWatcher(address account) private view returns (bool) {
        return account == firstWatcher || account == secondWatcher;
    }

    function _split(uint256 amount) private pure returns (uint256 first, uint256 second) {
        first = amount / 2;
        second = amount - first;
    }

    function _amounts(Exit calldata e) private view returns (uint256 gross, uint256 pay) {
        gross = uint256(e.amountUqor) * 1e12;
        pay = gross - (gross * feeBps) / 10_000;
    }

    function _requireSigned(address account, bytes calldata signature, bytes memory message)
        private view returns (bytes32 keyHash)
    {
        if (signature.length != 4627) revert InvalidSignature();
        (bool ok, bytes memory result) = PQC_KEY_STATUS.staticcall(abi.encodeCall(IQorePQC.pqcKeyStatus, (account)));
        if (!ok || result.length < 160) revert InvalidSignature();
        (bool registered, uint8 algorithm, bytes memory key, bool possession) =
            abi.decode(result, (bool, uint8, bytes, bool));
        if (!registered || algorithm != 1 || !possession || key.length != 2592) revert InvalidSignature();
        (ok, result) = PQC_VERIFY.staticcall(abi.encodeCall(IQorePQC.pqcVerify, (key, signature, message)));
        if (!ok || result.length != 32 || !abi.decode(result, (bool))) revert InvalidSignature();
        return keccak256(key);
    }

    function _send(address to, uint256 amount) private {
        (bool ok,) = payable(to).call{value: amount}("");
        if (!ok) revert TransferFailed();
    }
}

contract BergwachtBondedExitAddress {
    address payable private immutable vault;

    constructor(address payable vault_) {
        vault = vault_;
    }

    receive() external payable {}

    function collect() external {
        require(msg.sender == vault);
        (bool ok,) = vault.call{value: address(this).balance}("");
        require(ok);
    }
}
