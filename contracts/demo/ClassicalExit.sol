// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.24;

/// @title ClassicalExit — DEMO ONLY, deliberately Q-Day-broken. Not part of Bergwacht.
/// @notice Instant-exit pool that pays with ecrecover (quorum of one). Mirrors the *shape* of
///         BergwachtExitVault.front (batch, root, withdrawal, payout, amount) so the only difference
///         that matters is the signature scheme. A broken classical key drains this twin; the real
///         vault refuses the same message under the PQ precompile.
contract ClassicalExit {
    mapping(address => bool) public isWatcher;
    mapping(bytes32 => bool) public paid;

    event ClassicalFronted(bytes32 indexed id, address indexed payout, uint256 amount);

    error NotWatcher();
    error Paid();
    error TransferFailed();

    constructor(address[] memory watchers) payable {
        for (uint256 i = 0; i < watchers.length; i++) isWatcher[watchers[i]] = true;
    }

    receive() external payable {}

    function digest(
        bytes32 rollupKey,
        uint64 batchIndex,
        bytes32 stateRoot,
        uint64 withdrawalIndex,
        address payout,
        uint256 amountWei
    ) public view returns (bytes32) {
        bytes32 inner = keccak256(
            abi.encode(
                keccak256("BergwachtClassicalExit(v1)"),
                block.chainid,
                address(this),
                rollupKey,
                batchIndex,
                stateRoot,
                withdrawalIndex,
                payout,
                amountWei
            )
        );
        return keccak256(abi.encodePacked("\x19Ethereum Signed Message:\n32", inner));
    }

    function front(
        bytes32 rollupKey,
        uint64 batchIndex,
        bytes32 stateRoot,
        uint64 withdrawalIndex,
        address payable payout,
        uint256 amountWei,
        uint8 v,
        bytes32 r,
        bytes32 s
    ) external {
        address signer = ecrecover(digest(rollupKey, batchIndex, stateRoot, withdrawalIndex, payout, amountWei), v, r, s);
        if (signer == address(0) || !isWatcher[signer]) revert NotWatcher();
        bytes32 id = keccak256(abi.encode(rollupKey, batchIndex, stateRoot, withdrawalIndex));
        if (paid[id]) revert Paid();
        paid[id] = true;
        (bool ok,) = payout.call{value: amountWei}("");
        if (!ok) revert TransferFailed();
        emit ClassicalFronted(id, payout, amountWei);
    }
}
