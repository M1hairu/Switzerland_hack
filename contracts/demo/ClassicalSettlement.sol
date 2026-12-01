// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.24;

/// @title ClassicalSettlement — DEMO ONLY, deliberately Q-Day-broken. Not part of Bergwacht.
/// @notice Mirrors the *shape* of BergwachtSettlement.attest (creator, layer, batch, state root)
///         but checks a secp256k1 signature with ecrecover — the design most bridges use today.
///         Once the creator's classical key is broken, anyone who holds it can attest an invented
///         root and unlock anything that trusted that root. Lives under contracts/demo/ so the
///         CBOM check on production contracts (no classical signature verification) still holds.
contract ClassicalSettlement {
    mapping(address => bool) public isCreator;
    mapping(bytes32 => bytes32) public roots; // key => stateRoot

    event Attested(address indexed creator, string layerId, uint64 indexed batchIndex, bytes32 stateRoot);

    error NotCreator();
    error BadSignature();

    constructor(address[] memory creators) {
        for (uint256 i = 0; i < creators.length; i++) isCreator[creators[i]] = true;
    }

    function key(address creator, string memory layerId, uint64 batchIndex) public pure returns (bytes32) {
        return keccak256(abi.encode(creator, layerId, batchIndex));
    }

    function digest(address creator, string calldata layerId, uint64 batchIndex, bytes32 stateRoot)
        public view returns (bytes32)
    {
        bytes32 inner = keccak256(abi.encode(
            keccak256("BergwachtClassicalAttest(v1)"),
            block.chainid,
            address(this),
            creator,
            keccak256(bytes(layerId)),
            batchIndex,
            stateRoot
        ));
        return keccak256(abi.encodePacked("\x19Ethereum Signed Message:\n32", inner));
    }

    /// Anyone may submit a creator's classical signature. Quorum of one — common bridge pattern.
    function attest(
        address creator,
        string calldata layerId,
        uint64 batchIndex,
        bytes32 stateRoot,
        uint8 v,
        bytes32 r,
        bytes32 s
    ) external {
        address signer = ecrecover(digest(creator, layerId, batchIndex, stateRoot), v, r, s);
        if (signer == address(0) || signer != creator || !isCreator[creator]) revert NotCreator();
        roots[key(creator, layerId, batchIndex)] = stateRoot;
        emit Attested(creator, layerId, batchIndex, stateRoot);
    }

    function isSettled(address creator, string calldata layerId, uint64 batchIndex, bytes32 stateRoot)
        external view returns (bool)
    {
        return roots[key(creator, layerId, batchIndex)] == stateRoot && stateRoot != bytes32(0);
    }
}
