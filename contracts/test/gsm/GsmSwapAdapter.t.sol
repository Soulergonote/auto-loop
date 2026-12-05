// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

import {GsmSwapAdapter} from "../../src/GsmSwapAdapter.sol";
import {IGsm} from "../../src/interfaces/IGsm.sol";
import {MockToken, MockVault, MockGsm, ReenteringGsm} from "./GsmMocks.sol";

contract GsmSwapAdapterTest is Test {
    GsmSwapAdapter internal adapter;
    MockToken internal usd;
    MockToken internal gho;
    MockVault internal vault;
    MockGsm internal gsm;

    address internal alice = makeAddr("alice");
    address internal bob = makeAddr("bob");
    uint256 internal constant MAX = type(uint256).max;

    function setUp() public {
        adapter = new GsmSwapAdapter();
        usd = new MockToken("USDT0", 6);
        gho = new MockToken("GHO", 18);
        vault = new MockVault(usd);
        gsm = new MockGsm(address(gho), address(vault), 10); // 0.1 %

        // share price 1.04: 1 000 000 shares backed by 1 040 000 USD
        usd.mint(address(this), 1_040_000e6);
        usd.approve(address(vault), MAX);
        vault.deposit(1_000_000e6, address(gsm));
        usd.transfer(address(vault), 40_000e6);
        gho.mint(address(gsm), 10_000_000e18);

        usd.mint(alice, 100_000e6);
        gho.mint(alice, 100_000e18);
    }

    function _noLeftovers() internal view {
        assertEq(usd.balanceOf(address(adapter)), 0, "usd left");
        assertEq(gho.balanceOf(address(adapter)), 0, "gho left");
        assertEq(vault.balanceOf(address(adapter)), 0, "shares left");
        assertEq(usd.allowance(address(adapter), address(vault)), 0, "vault allowance");
        assertEq(vault.allowance(address(adapter), address(gsm)), 0, "gsm share allowance");
        assertEq(gho.allowance(address(adapter), address(gsm)), 0, "gsm gho allowance");
    }

    function test_sell_exactAmount() public {
        vm.startPrank(alice);
        usd.approve(address(adapter), 10_000e6);
        uint256 out = adapter.sellToGsm(IGsm(address(gsm)), 10_000e6, 9_980e18, bob);
        vm.stopPrank();
        assertApproxEqAbs(out, 9_990e18, 1e13, "0.1 % fee");
        assertEq(gho.balanceOf(bob), out);
        assertEq(usd.balanceOf(alice), 90_000e6);
        _noLeftovers();
    }

    function test_sell_wholeApproval() public {
        vm.startPrank(alice);
        usd.approve(address(adapter), 2_500e6);
        uint256 out = adapter.sellToGsm(IGsm(address(gsm)), MAX, 0, alice);
        vm.stopPrank();
        assertEq(usd.balanceOf(alice), 97_500e6, "pulled the approval");
        assertApproxEqAbs(out, 2_497.5e18, 1e13);
        _noLeftovers();
    }

    function test_sell_wholeApprovalCappedAtBalance() public {
        vm.startPrank(alice);
        usd.approve(address(adapter), MAX);
        adapter.sellToGsm(IGsm(address(gsm)), MAX, 0, alice);
        vm.stopPrank();
        assertEq(usd.balanceOf(alice), 0, "pulled the balance");
        _noLeftovers();
    }

    function test_sell_sharesTheGsmLeavesGoBackAsAsset() public {
        gsm.setKeepShares(1e6);
        vm.startPrank(alice);
        usd.approve(address(adapter), 10_000e6);
        adapter.sellToGsm(IGsm(address(gsm)), 10_000e6, 0, alice);
        vm.stopPrank();
        assertApproxEqAbs(usd.balanceOf(alice), 90_000e6 + 1.04e6, 1, "one share back as 1.04 USD");
        _noLeftovers();
    }

    function test_sell_revertsUnderMinimum() public {
        vm.startPrank(alice);
        usd.approve(address(adapter), 10_000e6);
        vm.expectRevert(
            abi.encodeWithSelector(GsmSwapAdapter.InsufficientOutput.selector, 9_989.999999001e18, 9_991e18)
        );
        adapter.sellToGsm(IGsm(address(gsm)), 10_000e6, 9_991e18, alice);
        vm.stopPrank();
    }

    function test_sell_revertsOnZero() public {
        vm.prank(alice);
        vm.expectRevert(GsmSwapAdapter.ZeroAmount.selector);
        adapter.sellToGsm(IGsm(address(gsm)), MAX, 0, alice);
    }

    function test_refusesToKeepTheOutput() public {
        vm.startPrank(alice);
        usd.approve(address(adapter), 1_000e6);
        vm.expectRevert(GsmSwapAdapter.InvalidReceiver.selector);
        adapter.sellToGsm(IGsm(address(gsm)), 1_000e6, 0, address(adapter));
        gho.approve(address(adapter), 1_000e18);
        vm.expectRevert(GsmSwapAdapter.InvalidReceiver.selector);
        adapter.buyFromGsm(IGsm(address(gsm)), 1_000e18, 0, address(0));
        vm.stopPrank();
    }

    function test_sell_pullsOnlyFromTheCaller() public {
        // alice approved the adapter; bob cannot spend it
        vm.prank(alice);
        usd.approve(address(adapter), MAX);
        vm.prank(bob);
        vm.expectRevert();
        adapter.sellToGsm(IGsm(address(gsm)), 1_000e6, 0, bob);
        assertEq(usd.balanceOf(alice), 100_000e6);
    }

    function test_buy_exactAmount() public {
        vm.startPrank(alice);
        gho.approve(address(adapter), 10_000e18);
        uint256 out = adapter.buyFromGsm(IGsm(address(gsm)), 10_000e18, 9_980e6, bob);
        vm.stopPrank();
        assertApproxEqAbs(out, 9_990.01e6, 20, "0.1 % fee on the gross, rounding down");
        assertEq(usd.balanceOf(bob), out);
        assertApproxEqAbs(gho.balanceOf(alice), 90_000e18, 1e13, "rounding change back");
        _noLeftovers();
    }

    function test_buy_wholeApproval() public {
        vm.startPrank(alice);
        gho.approve(address(adapter), 3_000e18);
        uint256 out = adapter.buyFromGsm(IGsm(address(gsm)), MAX, 0, alice);
        vm.stopPrank();
        assertApproxEqAbs(out, 2_997.003e6, 20);
        _noLeftovers();
    }

    function test_buy_revertsUnderMinimum() public {
        vm.startPrank(alice);
        gho.approve(address(adapter), 10_000e18);
        vm.expectRevert();
        adapter.buyFromGsm(IGsm(address(gsm)), 10_000e18, 9_991e6, alice);
        vm.stopPrank();
    }

    function test_reentryIsRefused() public {
        ReenteringGsm bad = new ReenteringGsm(address(gho), address(vault), address(adapter));
        vm.startPrank(alice);
        usd.approve(address(adapter), 1_000e6);
        vm.expectRevert(bytes4(keccak256("ReentrancyGuardReentrantCall()")));
        adapter.sellToGsm(IGsm(address(bad)), 1_000e6, 0, alice);
        vm.stopPrank();
    }

    function testFuzz_sell_neverKeepsAnything(uint256 amount, uint256 keep) public {
        amount = bound(amount, 1, 100_000e6);
        keep = bound(keep, 0, 2);
        vm.assume(vault.convertToShares(amount) > keep);
        gsm.setKeepShares(keep);
        vm.startPrank(alice);
        usd.approve(address(adapter), amount);
        adapter.sellToGsm(IGsm(address(gsm)), amount, 0, alice);
        vm.stopPrank();
        assertEq(usd.balanceOf(address(adapter)), 0);
        assertEq(gho.balanceOf(address(adapter)), 0);
        assertLe(vault.balanceOf(address(adapter)), 1, "at most a share worth nothing");
    }
}
