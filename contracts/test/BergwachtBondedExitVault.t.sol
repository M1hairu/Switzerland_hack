// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.24;

import {BergwachtBondedExitVault} from "../BergwachtBondedExitVault.sol";
import {IQorePQC} from "../BergwachtExitVault.sol";

interface VmBondedExit {
    function chainId(uint256) external;
    function deal(address, uint256) external;
    function prank(address) external;
    function warp(uint256) external;
    function expectRevert(bytes4) external;
    function mockCall(address, bytes calldata, bytes calldata) external;
}

contract BergwachtBondedExitVaultTest {
    VmBondedExit internal constant vm = VmBondedExit(address(uint160(uint256(keccak256("hevm cheat code")))));
    address internal constant FIRST = address(0xa11);
    address internal constant SECOND = address(0xb22);
    address internal constant LP = address(0xc33);
    address internal constant PAYEE = address(0xd44);
    uint256 internal constant MIN_BOND = 0.495 ether;

    BergwachtBondedExitVault internal vault;

    function setUp() external {
        vm.chainId(9800);
        vault = new BergwachtBondedExitVault("bergwacht-1", FIRST, SECOND, LP, 100, 2 hours);
        vm.deal(address(this), 10 ether);
        (bool funded,) = address(vault).call{value: 2 ether}("");
        require(funded);
        vm.deal(FIRST, MIN_BOND);
        vm.prank(FIRST);
        vault.depositBond{value: MIN_BOND}();
    }

    function testRejectWithoutBothShares() external {
        BergwachtBondedExitVault.Exit memory e = example();
        bytes[] memory sigs = signatures(e);
        vm.expectRevert(BergwachtBondedExitVault.InsufficientBond.selector);
        vault.front(e, sigs);
        require(PAYEE.balance == 0);
    }

    function testPayoutCannotReplayAndRepaymentUnlocksBothBonds() external {
        fundSecond();
        BergwachtBondedExitVault.Exit memory e = example();
        address pocket = vault.repaymentAddress(e);
        bytes[] memory sigs = signatures(e);
        vault.front(e, sigs);
        require(PAYEE.balance == 0.99 ether);
        require(vault.availableLiquidity() == 1.01 ether);
        require(vault.locked(FIRST) == MIN_BOND && vault.locked(SECOND) == MIN_BOND);

        vm.expectRevert(BergwachtBondedExitVault.AlreadyUsed.selector);
        vault.front(e, sigs);

        vm.deal(pocket, 1 ether);
        vault.sweep(e);
        require(vault.locked(FIRST) == 0 && vault.locked(SECOND) == 0);
        require(vault.bond(FIRST) == MIN_BOND && vault.bond(SECOND) == MIN_BOND);
        require(vault.availableLiquidity() == 2.01 ether);
        require(PAYEE.balance == 0.99 ether);
    }

    function testAnOpenAdvanceExhaustsCoverageForAnotherExit() external {
        fundSecond();
        vm.deal(FIRST, MIN_BOND);
        vm.prank(FIRST);
        vault.depositBond{value: MIN_BOND}();
        BergwachtBondedExitVault.Exit memory e = example();
        vault.front(e, signatures(e));

        e.requestId = bytes32(uint256(24));
        bytes[] memory sigs = signatures(e);
        vm.expectRevert(BergwachtBondedExitVault.InsufficientBond.selector);
        vault.front(e, sigs);
        require(PAYEE.balance == 0.99 ether);
    }

    function testPartialDefaultThenLateRepaymentRestoresOnlySlashedPrincipal() external {
        fundSecond();
        BergwachtBondedExitVault.Exit memory e = example();
        address pocket = vault.repaymentAddress(e);
        vault.front(e, signatures(e));

        vm.deal(pocket, 0.2 ether);
        vault.sweep(e);
        require(vault.locked(FIRST) == MIN_BOND);
        vm.warp(block.timestamp + 2 hours);
        vault.sweep(e);
        require(vault.availableLiquidity() == 2 ether);
        require(vault.bond(FIRST) == 0.1 ether && vault.bond(SECOND) == 0.1 ether);
        require(vault.locked(FIRST) == 0 && vault.locked(SECOND) == 0);

        vm.deal(pocket, 0.8 ether);
        vault.sweep(e);
        vault.sweep(e);
        require(vault.bond(FIRST) == MIN_BOND && vault.bond(SECOND) == MIN_BOND);
        require(vault.availableLiquidity() == 2.01 ether);
    }

    function testOrdinaryWithdrawalRemainsAvailableWithoutQuorum() external {
        BergwachtBondedExitVault.Exit memory e = example();
        vm.deal(vault.repaymentAddress(e), 1 ether);
        vault.sweep(e);
        require(PAYEE.balance == 1 ether);
        require(vault.availableLiquidity() == 2 ether);

        bytes[] memory sigs = signatures(e);
        vm.expectRevert(BergwachtBondedExitVault.AlreadyUsed.selector);
        vault.front(e, sigs);
    }

    function testLPWithdrawalCannotSpendBond() external {
        fundSecond();
        bytes memory sig = new bytes(4627);
        approve(LP, vault.withdrawMessage(LP, 2 ether + 1, 0), sig);
        vm.expectRevert(BergwachtBondedExitVault.InsufficientLiquidity.selector);
        vault.withdraw(LP, 2 ether + 1, sig);
        require(vault.withdrawNonce(LP) == 0);
    }

    function testWatcherCannotWithdrawLockedBond() external {
        fundSecond();
        BergwachtBondedExitVault.Exit memory e = example();
        vault.front(e, signatures(e));
        bytes memory sig = new bytes(4627);
        approve(FIRST, vault.withdrawMessage(FIRST, 1, 0), sig);
        vm.expectRevert(BergwachtBondedExitVault.InsufficientBond.selector);
        vault.withdraw(FIRST, 1, sig);
    }

    function testDifferentWatcherAccountsCannotUseTheSamePQCKey() external {
        fundSecond();
        BergwachtBondedExitVault.Exit memory e = example();
        bytes[] memory sigs = new bytes[](2);
        sigs[0] = new bytes(4627);
        sigs[1] = sigs[0];
        bytes memory pk = watcherKey(FIRST);
        approve(FIRST, vault.exitMessage(e), sigs[0]);
        vm.mockCall(
            vault.PQC_KEY_STATUS(),
            abi.encodeCall(IQorePQC.pqcKeyStatus, (SECOND)),
            abi.encode(true, uint8(1), pk, true)
        );
        vm.expectRevert(BergwachtBondedExitVault.InvalidSignature.selector);
        vault.front(e, sigs);
    }

    function testSecondSignatureMustAuthorizeSameExit() external {
        fundSecond();
        BergwachtBondedExitVault.Exit memory e = example();
        bytes[] memory sigs = signatures(e);
        bytes memory pk = watcherKey(SECOND);
        vm.mockCall(
            vault.PQC_VERIFY(),
            abi.encodeCall(IQorePQC.pqcVerify, (pk, sigs[1], vault.exitMessage(e))),
            abi.encode(false)
        );
        vm.expectRevert(BergwachtBondedExitVault.InvalidSignature.selector);
        vault.front(e, sigs);
    }

    function example() internal view returns (BergwachtBondedExitVault.Exit memory) {
        return BergwachtBondedExitVault.Exit(PAYEE, bytes32(uint256(23)), 1_000_000, uint64(block.timestamp + 5 minutes));
    }

    function fundSecond() internal {
        vm.deal(SECOND, MIN_BOND);
        vm.prank(SECOND);
        vault.depositBond{value: MIN_BOND}();
    }

    function signatures(BergwachtBondedExitVault.Exit memory e) internal returns (bytes[] memory sigs) {
        sigs = new bytes[](2);
        sigs[0] = new bytes(4627);
        sigs[1] = new bytes(4627);
        sigs[1][0] = 0x01;
        approve(FIRST, vault.exitMessage(e), sigs[0]);
        approve(SECOND, vault.exitMessage(e), sigs[1]);
    }

    function watcherKey(address signer) internal pure returns (bytes memory pk) {
        pk = new bytes(2592);
        pk[0] = bytes1(uint8(uint160(signer)));
    }

    function approve(address signer, bytes memory message, bytes memory sig) internal {
        bytes memory pk = watcherKey(signer);
        vm.mockCall(
            vault.PQC_KEY_STATUS(),
            abi.encodeCall(IQorePQC.pqcKeyStatus, (signer)),
            abi.encode(true, uint8(1), pk, true)
        );
        vm.mockCall(vault.PQC_VERIFY(), abi.encodeCall(IQorePQC.pqcVerify, (pk, sig, message)), abi.encode(true));
    }
}
