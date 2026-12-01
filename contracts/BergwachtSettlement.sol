// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.24;

/// QoreChain post-quantum precompiles (qorechain-diana testnet).
interface IQorePQC {
    /// ML-DSA-87 (FIPS 204) verification: 2592-byte key, 4627-byte signature, raw message.
    function pqcVerify(bytes calldata pubkey, bytes calldata signature, bytes calldata message)
        external view returns (bool valid);

    /// The ML-DSA-87 key an account registered on chain.
    function pqcKeyStatus(address account)
        external view returns (bool registered, uint8 algorithmId, bytes memory pubkey, bool possessionProven);
}

/// @title BergwachtSettlement
/// @notice Lets any EVM contract trust a qledger-v1 rollup's settled state, checked post-quantum.
///
/// 1. `attest` takes a batch anchor exactly as the rollup's creator signed it on QoreChain
///    ("qorechain-multilayer-anchor-v2" sign bytes), reads the creator's ML-DSA-87 key from the
///    chain's own registry (pqcKeyStatus, possession proven) and checks the signature with
///    pqcVerify. Only then is the state root stored. No relayer is trusted: anyone may submit.
/// 2. `verifyAccount` opens one L2 account (balance, nonce) against a stored root with a
///    qledger-v1 sparse Merkle witness (SHA-256, depth 256), the same tree the chain re-executes
///    in fraud proofs.
/// 3. `proveBalance` combines both: "this L2 account held at least X in a batch the rollup's
///    operator signed post-quantum" — usable by escrows, credit lines, proof of reserves.
/// 4. `sumLiabilities` adds several of those verified balances in one attested batch. One bad
///    witness reverts the whole call.
contract BergwachtSettlement {
    IQorePQC internal constant PQC_VERIFY = IQorePQC(0x0000000000000000000000000000000000000a01);
    IQorePQC internal constant PQC_KEYS = IQorePQC(0x0000000000000000000000000000000000000a02);

    uint256 internal constant DEPTH = 256;

    /// The QoreChain chain id the anchors are bound to (e.g. "qorechain-diana").
    string public chainId;

    struct Settled {
        bytes32 stateRoot;
        uint64 txCount;
        uint64 attestedAt;
    }

    /// keccak256(creator, layerId, batchIndex) => settled batch
    mapping(bytes32 => Settled) public settled;

    event Attested(address indexed creator, string layerId, uint64 indexed batchIndex, bytes32 stateRoot);
    event BalanceProven(address indexed creator, string layerId, uint64 indexed batchIndex, bytes32 indexed account, uint64 balance, uint64 atLeast);

    error KeyNotRegistered();
    error PossessionNotProven();
    error BadAnchorSignature();
    error NotSettled();
    error BadWitness();
    error BelowThreshold();

    constructor(string memory chainId_) {
        chainId = chainId_;
    }

    function key(address creator, string memory layerId, uint64 batchIndex) public pure returns (bytes32) {
        return keccak256(abi.encode(creator, layerId, batchIndex));
    }

    /// The exact bytes the rollup's creator signs for a batch anchor (v2).
    function anchorMessage(string calldata layerId, uint64 batchIndex, bytes32 stateRoot, bytes calldata validatorSetHash, uint64 txCount)
        public view returns (bytes memory)
    {
        bytes memory c = bytes(chainId);
        bytes memory l = bytes(layerId);
        return abi.encodePacked(
            "qorechain-multilayer-anchor-v2",
            uint64(c.length), c,
            uint64(l.length), l,
            batchIndex,
            uint64(32), stateRoot,
            uint64(validatorSetHash.length), validatorSetHash,
            txCount,
            uint64(0) // compressed state proof: empty for qledger-v1 batches
        );
    }

    /// Store a batch's state root after checking the creator's ML-DSA-87 anchor signature.
    function attest(
        address creator,
        string calldata layerId,
        uint64 batchIndex,
        bytes32 stateRoot,
        bytes calldata validatorSetHash,
        uint64 txCount,
        bytes calldata signature
    ) external {
        (bool registered,, bytes memory pubkey, bool proven) = PQC_KEYS.pqcKeyStatus(creator);
        if (!registered || pubkey.length == 0) revert KeyNotRegistered();
        if (!proven) revert PossessionNotProven();
        bytes memory message = anchorMessage(layerId, batchIndex, stateRoot, validatorSetHash, txCount);
        if (!PQC_VERIFY.pqcVerify(pubkey, signature, message)) revert BadAnchorSignature();
        settled[key(creator, layerId, batchIndex)] = Settled(stateRoot, txCount, uint64(block.number));
        emit Attested(creator, layerId, batchIndex, stateRoot);
    }

    // ---------------------------------------------------------------- qledger-v1 state tree

    function _hashNode(bytes32 l, bytes32 r) internal pure returns (bytes32) {
        return sha256(abi.encodePacked(bytes1(0x01), l, r));
    }

    function _leaf(bytes32 id, uint64 balance, uint64 nonce) internal pure returns (bytes32) {
        if (balance == 0 && nonce == 0) return sha256(abi.encodePacked(bytes1(0x00), "qledger/v1/empty"));
        return sha256(abi.encodePacked(bytes1(0x00), id, balance, nonce));
    }

    function _bit(bytes32 v, uint256 i) internal pure returns (uint256) {
        return (uint256(v) >> (255 - i)) & 1;
    }

    /// Recompute the state root from an account witness: siblings run leaf to root, only the
    /// non-empty ones, flagged in `bitmap` (bit d-1 for depth d, most significant first).
    function accountRoot(bytes32 id, uint64 balance, uint64 nonce, bytes32 bitmap, bytes32[] calldata siblings)
        public pure returns (bytes32 cur)
    {
        cur = _leaf(id, balance, nonce);
        bytes32 empty = sha256(abi.encodePacked(bytes1(0x00), "qledger/v1/empty"));
        uint256 si = 0;
        for (uint256 d = DEPTH; d >= 1; d--) {
            bytes32 sib = empty;
            if (_bit(bitmap, d - 1) == 1) {
                if (si >= siblings.length) revert BadWitness();
                sib = siblings[si++];
            }
            cur = _bit(id, d - 1) == 0 ? _hashNode(cur, sib) : _hashNode(sib, cur);
            empty = _hashNode(empty, empty);
        }
        if (si != siblings.length) revert BadWitness();
    }

    function verifyAccount(bytes32 root, bytes32 id, uint64 balance, uint64 nonce, bytes32 bitmap, bytes32[] calldata siblings)
        public pure returns (bool)
    {
        return accountRoot(id, balance, nonce, bitmap, siblings) == root;
    }

    /// Prove that L2 account `id` held `balance` (>= atLeast) in an attested batch.
    function proveBalance(
        address creator,
        string calldata layerId,
        uint64 batchIndex,
        bytes32 id,
        uint64 balance,
        uint64 nonce,
        bytes32 bitmap,
        bytes32[] calldata siblings,
        uint64 atLeast
    ) external returns (bool) {
        Settled memory s = settled[key(creator, layerId, batchIndex)];
        if (s.stateRoot == bytes32(0)) revert NotSettled();
        if (accountRoot(id, balance, nonce, bitmap, siblings) != s.stateRoot) revert BadWitness();
        if (balance < atLeast) revert BelowThreshold();
        emit BalanceProven(creator, layerId, batchIndex, id, balance, atLeast);
        return true;
    }

    /// One account's sparse-Merkle witness, the same shape `verifyAccount` checks.
    struct AccountProof {
        bytes32 bitmap;
        bytes32[] siblings;
    }

    /// Sum balances whose witnesses verify against one attested batch (`settled` key).
    /// A failing `verifyAccount` reverts the whole call; no partial sum is returned.
    function sumLiabilities(
        bytes32 batchId,
        bytes32[] calldata account,
        uint64[] calldata balance,
        uint64[] calldata nonce,
        AccountProof[] calldata proof
    ) public view returns (uint256 total) {
        Settled memory s = settled[batchId];
        if (s.stateRoot == bytes32(0)) revert NotSettled();
        uint256 n = account.length;
        if (balance.length != n || nonce.length != n || proof.length != n) revert BadWitness();
        for (uint256 i = 0; i < n; i++) {
            require(verifyAccount(s.stateRoot, account[i], balance[i], nonce[i], proof[i].bitmap, proof[i].siblings), "bad proof");
            total += balance[i];
        }
    }
}
