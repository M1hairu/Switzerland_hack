// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.24;

/// QoreChain post-quantum precompiles (same as BergwachtSettlement).
interface IQorePQC {
    function pqcVerify(bytes calldata pubkey, bytes calldata signature, bytes calldata message)
        external view returns (bool valid);

    function pqcKeyStatus(address account)
        external view returns (bool registered, uint8 algorithmId, bytes memory pubkey, bool possessionProven);
}

/// @title BergwachtExitVault
/// @notice Instant exits for a qledger-v1 rollup: pay before the challenge window ends, recover after.
///
/// Flow:
/// 1. User withdraws on L2 to `exitAddressOf(payout)` (CREATE2; qor1 of that address).
/// 2. Quorum of watchers sign the exit with ML-DSA-87; anyone calls `front` → payout gets amount−fee.
/// 3. After finality the chain pays the CREATE2 address; `sweep` repays the vault then the rest to payout.
///
/// Authority is ML-DSA-87 only (`pqcVerify` + live `pqcKeyStatus`). No owner, no msg.sender trust.
contract BergwachtExitVault {
    address public constant PQC_VERIFY = 0x0000000000000000000000000000000000000a01;
    address public constant PQC_KEY_STATUS = 0x0000000000000000000000000000000000000a02;

    string public constant EXIT_DOMAIN = "bergwacht/instant-exit/v1/exit";
    string public constant WITHDRAW_DOMAIN = "bergwacht/instant-exit/v1/withdraw";
    uint8 public constant ALG_ML_DSA_87 = 1;
    uint256 public constant ML_DSA_87_PUBKEY_LEN = 2592;
    uint256 public constant ML_DSA_87_SIG_LEN = 4627;
    uint256 public constant WEI_PER_UQOR = 1e12;
    uint16 public constant MAX_FEE_BPS = 1000;

    string public chainId;
    string public rollupId;
    address public immutable lp;
    uint16 public immutable feeBps;
    uint256 public immutable threshold;
    address[] internal members;

    mapping(bytes32 => bool) public fronted;
    mapping(address => uint256) public owed;
    uint256 public totalOwed;
    uint256 public withdrawNonce;

    bytes internal exitPrefix;

    struct Exit {
        uint64 batchIndex;
        bytes32 stateRoot;
        uint64 withdrawalIndex;
        uint64 amountUqor;
        address payout;
        uint64 deadline;
    }

    event Fronted(bytes32 indexed exitId, address indexed payout, uint64 batchIndex, uint64 withdrawalIndex, uint256 paid, uint256 fee);
    event Settled(address indexed payout, uint256 repaid, uint256 stillOwed);
    event Deposited(address indexed from, uint256 amount);
    event LiquidityWithdrawn(uint256 indexed nonce, address indexed to, uint256 amount);

    error BadConfig();
    error UnknownChain();
    error Expired();
    error AlreadyFronted();
    error NotEnoughSigners();
    error SignersNotAscending();
    error BadSignature(uint256 member);
    error KeyNotUsable(address member);
    error NotEnoughLiquidity(uint256 available, uint256 needed);
    error NotExitAddress();
    error BadNonce();
    error PrecompileUnavailable();
    error TransferFailed();

    constructor(
        string memory chainId_,
        string memory rollupId_,
        address[] memory members_,
        uint256 threshold_,
        address lp_,
        uint16 feeBps_
    ) {
        bytes32 c = keccak256(bytes(chainId_));
        bool known = (block.chainid == 9800 && c == keccak256("qorechain-diana"))
            || (block.chainid == 9801 && c == keccak256("qorechain-vladi"));
        if (!known) revert UnknownChain();
        if (bytes(rollupId_).length == 0 || lp_ == address(0) || feeBps_ > MAX_FEE_BPS) revert BadConfig();
        if (threshold_ == 0 || threshold_ > members_.length) revert BadConfig();
        for (uint256 i = 0; i < members_.length; i++) {
            if (members_[i] == address(0)) revert BadConfig();
            for (uint256 j = 0; j < i; j++) if (members_[j] == members_[i]) revert BadConfig();
        }
        chainId = chainId_;
        rollupId = rollupId_;
        members = members_;
        threshold = threshold_;
        lp = lp_;
        feeBps = feeBps_;
        exitPrefix = abi.encodePacked(
            EXIT_DOMAIN,
            uint64(block.chainid),
            address(this),
            uint64(bytes(chainId_).length),
            chainId_,
            uint64(bytes(rollupId_).length),
            rollupId_
        );
    }

    receive() external payable {
        emit Deposited(msg.sender, msg.value);
    }

    function quorum() external view returns (address[] memory) {
        return members;
    }

    function exitMessage(Exit calldata e) public view returns (bytes memory) {
        return abi.encodePacked(
            exitPrefix,
            e.batchIndex,
            e.stateRoot,
            e.withdrawalIndex,
            e.amountUqor,
            exitAddressOf(e.payout),
            e.deadline
        );
    }

    function exitId(Exit calldata e) public pure returns (bytes32) {
        return keccak256(abi.encode(e.batchIndex, e.stateRoot, e.withdrawalIndex));
    }

    function exitAddressOf(address payout) public view returns (address) {
        bytes32 h = keccak256(
            abi.encodePacked(bytes1(0xff), address(this), bytes32(uint256(uint160(payout))), _exitInitHash(payout))
        );
        return address(uint160(uint256(h)));
    }

    function available() public view returns (uint256) {
        return address(this).balance;
    }

    function withdrawMessage(address to, uint256 amount, uint256 nonce, uint64 deadline)
        public view returns (bytes memory)
    {
        return abi.encodePacked(WITHDRAW_DOMAIN, uint64(block.chainid), address(this), to, amount, nonce, deadline);
    }

    function keyOf(address account) public view returns (bytes memory pubkey) {
        (bool ok, bytes memory ret) = PQC_KEY_STATUS.staticcall(abi.encodeCall(IQorePQC.pqcKeyStatus, (account)));
        if (!ok || ret.length < 160) revert PrecompileUnavailable();
        (bool registered, uint8 alg, bytes memory pk, bool proven) = abi.decode(ret, (bool, uint8, bytes, bool));
        if (!registered || alg != ALG_ML_DSA_87 || !proven || pk.length != ML_DSA_87_PUBKEY_LEN) return "";
        return pk;
    }

    function front(Exit calldata e, uint256[] calldata signers, bytes[] calldata sigs) external {
        bytes32 id = verifyExit(e, signers, sigs);
        uint256 amount = uint256(e.amountUqor) * WEI_PER_UQOR;
        uint256 fee = (amount * feeBps) / 10_000;
        uint256 pay = amount - fee;
        if (address(this).balance < pay) revert NotEnoughLiquidity(address(this).balance, pay);
        fronted[id] = true;
        owed[e.payout] += amount;
        totalOwed += amount;
        emit Fronted(id, e.payout, e.batchIndex, e.withdrawalIndex, pay, fee);
        (bool ok,) = payable(e.payout).call{value: pay}("");
        if (!ok) revert TransferFailed();
    }

    function verifyExit(Exit calldata e, uint256[] calldata signers, bytes[] calldata sigs)
        public view returns (bytes32 id)
    {
        if (block.timestamp > e.deadline) revert Expired();
        if (e.payout == address(0)) revert BadConfig();
        id = exitId(e);
        if (fronted[id]) revert AlreadyFronted();
        if (signers.length < threshold || sigs.length != signers.length) revert NotEnoughSigners();
        bytes memory message = exitMessage(e);
        for (uint256 k = 0; k < signers.length; k++) {
            if (k > 0 && signers[k] <= signers[k - 1]) revert SignersNotAscending();
            _requireSigned(members[signers[k]], sigs[k], message, signers[k]);
        }
    }

    function sweep(address payout) external {
        address a = exitAddressOf(payout);
        if (a.code.length == 0) {
            new BergwachtExitAddress{salt: bytes32(uint256(uint160(payout)))}(payable(address(this)), payable(payout));
        }
        BergwachtExitAddress(payable(a)).sweep();
    }

    function settle(address payout) external payable {
        if (msg.sender != exitAddressOf(payout)) revert NotExitAddress();
        uint256 o = owed[payout];
        uint256 repaid = msg.value > o ? o : msg.value;
        owed[payout] = o - repaid;
        totalOwed -= repaid;
        emit Settled(payout, msg.value, owed[payout]);
    }

    function withdrawLiquidity(address to, uint256 amount, uint256 nonce, uint64 deadline, bytes calldata sig)
        external
    {
        if (block.timestamp > deadline) revert Expired();
        if (nonce != withdrawNonce) revert BadNonce();
        _requireSigned(lp, sig, withdrawMessage(to, amount, nonce, deadline), type(uint256).max);
        withdrawNonce = nonce + 1;
        emit LiquidityWithdrawn(nonce, to, amount);
        (bool ok,) = payable(to).call{value: amount}("");
        if (!ok) revert TransferFailed();
    }

    function _exitInitHash(address payout) internal view returns (bytes32) {
        return keccak256(abi.encodePacked(type(BergwachtExitAddress).creationCode, abi.encode(address(this), payout)));
    }

    function _requireSigned(address account, bytes calldata sig, bytes memory message, uint256 member)
        internal view
    {
        if (sig.length != ML_DSA_87_SIG_LEN) revert BadSignature(member);
        bytes memory pk = keyOf(account);
        if (pk.length == 0) revert KeyNotUsable(account);
        (bool ok, bytes memory ret) = PQC_VERIFY.staticcall(abi.encodeCall(IQorePQC.pqcVerify, (pk, sig, message)));
        if (!ok || ret.length != 32) revert PrecompileUnavailable();
        if (!abi.decode(ret, (bool))) revert BadSignature(member);
    }
}

/// CREATE2 repayment pocket: rollup pays here; sweep repays vault then forwards rest to payout.
contract BergwachtExitAddress {
    BergwachtExitVault public immutable vault;
    address payable public immutable payout;

    constructor(address payable vault_, address payable payout_) {
        vault = BergwachtExitVault(vault_);
        payout = payout_;
    }

    receive() external payable {}

    function sweep() external {
        uint256 bal = address(this).balance;
        uint256 o = vault.owed(payout);
        uint256 repay = bal < o ? bal : o;
        if (repay > 0) vault.settle{value: repay}(payout);
        uint256 rest = bal - repay;
        if (rest > 0) {
            (bool ok,) = payout.call{value: rest}("");
            ok;
        }
    }
}
