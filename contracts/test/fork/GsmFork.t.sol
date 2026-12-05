// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";

import {GsmSwapAdapter} from "../../src/GsmSwapAdapter.sol";
import {IGsm, IERC4626Minimal} from "../../src/interfaces/IGsm.sol";
import {LeverageExecutorV2} from "../../src/LeverageExecutorV2.sol";
import {IAaveV3Pool} from "../../src/interfaces/IAaveV3.sol";
import {SwapExecutorBase} from "../../src/base/SwapExecutorBase.sol";

interface IGsmRead {
    function getAvailableUnderlyingExposure() external view returns (uint256);
    function getAssetAmountForSellAsset(uint256 minGhoAmount) external view returns (uint256, uint256, uint256, uint256);
    function getIsFrozen() external view returns (bool);
}

interface IVaultRead {
    function previewMint(uint256 shares) external view returns (uint256);
}

interface IDebtTokenGsm {
    function approveDelegation(address delegatee, uint256 amount) external;
}

/// @notice GsmSwapAdapter against the five public GHO Stability Modules (address book, read 2026-12-05), and
/// LeverageExecutorV2.swapDebt GHO -> USDT0 through it on Plasma, on the owner's real position.
///   PLASMA_RPC_URL=https://rpc.plasma.to ETH_RPC_URL=https://ethereum-rpc.publicnode.com \
///   ARBITRUM_RPC_URL=https://arbitrum-one-rpc.publicnode.com MONAD_RPC_URL=https://rpc.monad.xyz \
///   forge test --match-contract GsmForkTest -vv
/// Each test is skipped when its RPC variable is not set.
contract GsmForkTest is Test {
    using SafeERC20 for IERC20;

    // Plasma
    address constant PLASMA_GSM_USDT0 = 0xd06114F714beCD6f373e5cE94E07278eF46eBF37;
    address constant PLASMA_POOL = 0x925a2A7214Ed92428B5b1B090F80b25700095e12;
    address constant PLASMA_GHO = 0xb77E872A68C62CfC0dFb02C067Ecc3DA23B4bbf3;
    address constant PLASMA_USDT0 = 0xB8CE59FC3717ada4C02eaDF9682A9e934F625ebb;
    /// the owner's wallet (USDe collateral, GHO debt, eMode 21)
    address constant OWNER = 0x1295A89691F63B25162EfADd8Eb6e5816Daf5e37;
    // Ethereum
    address constant ETH_GSM_USDC = 0x3A3868898305f04beC7FEa77BecFf04C13444112;
    address constant ETH_GSM_USDT = 0x882285E62656b9623AF136Ce3078c6BdCc33F5E3;
    // Arbitrum (native USDC)
    address constant ARB_GSM_USDC = 0x1aEe7A618B0CC687cCED9aB796e464062f1508CA;
    // Monad
    address constant MONAD_GSM_USDC = 0x3Cf3779EEf770931543ACd2C7f6ECd1b37E35caB;

    address user = makeAddr("user");

    function _fork(string memory rpcVar) internal returns (bool) {
        string memory url = vm.envOr(rpcVar, string(""));
        if (bytes(url).length == 0) {
            vm.skip(true);
            return false;
        }
        vm.createSelectFork(url);
        return true;
    }

    /// @dev sells `usd` (whole units) of the GSM's stablecoin for GHO, then buys back with half the GHO
    function _roundTrip(address gsmAddr, uint256 usd) internal {
        IGsm gsm = IGsm(gsmAddr);
        GsmSwapAdapter adapter = new GsmSwapAdapter();
        IERC4626Minimal vault = IERC4626Minimal(gsm.UNDERLYING_ASSET());
        IERC20 asset = IERC20(vault.asset());
        IERC20 gho = IERC20(gsm.GHO_TOKEN());
        uint256 amount = usd * 1e6;
        deal(address(asset), user, amount);

        vm.startPrank(user);
        asset.forceApprove(address(adapter), amount); // USDT returns no bool
        uint256 ghoOut = adapter.sellToGsm(gsm, type(uint256).max, amount * 1e12 * 99 / 100, user);
        vm.stopPrank();
        assertEq(asset.balanceOf(user), 0, "all sold");
        assertEq(gho.balanceOf(user), ghoOut);
        // at most 0.5 % fee (governance cap), at least 1:1 minus fee
        assertGe(ghoOut, amount * 1e12 * 995 / 1000, "fee too high");
        assertLe(ghoOut, amount * 1e12, "more GHO than asset");

        uint256 back = ghoOut / 2;
        vm.startPrank(user);
        gho.approve(address(adapter), back);
        uint256 assetOut = adapter.buyFromGsm(gsm, back, back / 1e12 * 99 / 100, user);
        vm.stopPrank();
        assertEq(asset.balanceOf(user), assetOut);
        assertGe(assetOut, back / 1e12 * 995 / 1000, "buy fee too high");
        assertApproxEqAbs(gho.balanceOf(user), ghoOut - back, 1e13, "GHO spent ~ asked");

        assertEq(asset.balanceOf(address(adapter)), 0);
        assertEq(gho.balanceOf(address(adapter)), 0);
        assertLe(IERC20(address(vault)).balanceOf(address(adapter)), 1);
        emit log_named_uint("GHO for the stablecoin (1e18)", ghoOut);
        emit log_named_uint("stablecoin back for half (1e6)", assetOut);
    }

    function test_plasma_usdt0() public {
        if (!_fork("PLASMA_RPC_URL")) return;
        _roundTrip(PLASMA_GSM_USDT0, 300_000);
    }

    function test_ethereum_usdc() public {
        if (!_fork("ETH_RPC_URL")) return;
        _roundTrip(ETH_GSM_USDC, 300_000);
    }

    function test_ethereum_usdt() public {
        if (!_fork("ETH_RPC_URL")) return;
        _roundTrip(ETH_GSM_USDT, 300_000);
    }

    function test_arbitrum_usdc() public {
        if (!_fork("ARBITRUM_RPC_URL")) return;
        _roundTrip(ARB_GSM_USDC, 300_000);
    }

    function test_monad_usdc() public {
        if (!_fork("MONAD_RPC_URL")) return;
        _roundTrip(MONAD_GSM_USDC, 300_000);
    }

    /// @dev beyond what the GSM can still take, the call reverts: nothing half done
    function test_plasma_overCapacityReverts() public {
        if (!_fork("PLASMA_RPC_URL")) return;
        IGsm gsm = IGsm(PLASMA_GSM_USDT0);
        GsmSwapAdapter adapter = new GsmSwapAdapter();
        uint256 shares = IGsmRead(PLASMA_GSM_USDT0).getAvailableUnderlyingExposure() + 1e6;
        uint256 amount = IVaultRead(gsm.UNDERLYING_ASSET()).previewMint(shares) + 2e6;
        deal(PLASMA_USDT0, user, amount);
        vm.startPrank(user);
        IERC20(PLASMA_USDT0).approve(address(adapter), amount);
        vm.expectRevert();
        adapter.sellToGsm(gsm, amount, 0, user);
        vm.stopPrank();
    }

    /// @notice The owner's way out on Plasma: GHO debt (no DEX liquidity, pool 100 % used) replaced by USDT0 debt in one
    /// call of a V2 whose routers include the adapter.
    function test_plasma_swapDebtGhoToUsdt0_ownerPosition() public {
        if (!_fork("PLASMA_RPC_URL")) return;
        IAaveV3Pool pool = IAaveV3Pool(PLASMA_POOL);
        address vGHO = pool.getReserveData(PLASMA_GHO).variableDebtTokenAddress;
        address vUSDT0 = pool.getReserveData(PLASMA_USDT0).variableDebtTokenAddress;
        uint256 ghoDebt = IERC20(vGHO).balanceOf(OWNER);
        if (ghoDebt == 0) {
            vm.skip(true);
            return;
        }

        GsmSwapAdapter adapter = new GsmSwapAdapter();
        address[] memory routers = new address[](1);
        routers[0] = address(adapter);
        LeverageExecutorV2 ex = new LeverageExecutorV2(pool, routers, new LeverageExecutorV2.FlashLender[](0));

        // USDT0 that buys the whole debt (+ 0.05 % for interest until the transaction)
        (uint256 shares,,,) = IGsmRead(PLASMA_GSM_USDT0).getAssetAmountForSellAsset(ghoDebt);
        uint256 usdt0 = IVaultRead(IGsm(PLASMA_GSM_USDT0).UNDERLYING_ASSET()).previewMint(shares) * 10_005 / 10_000 + 1;

        SwapExecutorBase.Step[] memory steps = new SwapExecutorBase.Step[](1);
        steps[0] = SwapExecutorBase.Step({
            router: address(adapter),
            tokenOut: PLASMA_GHO,
            data: abi.encodeCall(GsmSwapAdapter.sellToGsm, (IGsm(PLASMA_GSM_USDT0), usdt0, ghoDebt, address(ex))),
            minOut: ghoDebt
        });
        (,,,,, uint256 hfBefore) = pool.getUserAccountData(OWNER);
        uint256 ghoWalletBefore = IERC20(PLASMA_GHO).balanceOf(OWNER);

        vm.startPrank(OWNER);
        IDebtTokenGsm(vUSDT0).approveDelegation(address(ex), usdt0);
        LeverageExecutorV2.SwapDebtResult memory r = ex.swapDebt(
            LeverageExecutorV2.SwapDebtParams({
                fromAsset: PLASMA_GHO,
                toAsset: PLASMA_USDT0,
                newDebtAmount: usdt0,
                minRepaid: type(uint256).max,
                steps: steps,
                guard: LeverageExecutorV2.Guard({minHealthFactor: 1.01e18, deadline: block.timestamp + 600})
            })
        );
        vm.stopPrank();

        (,,,,, uint256 hfAfter) = pool.getUserAccountData(OWNER);
        assertEq(IERC20(vGHO).balanceOf(OWNER), 0, "GHO debt gone");
        assertApproxEqAbs(IERC20(vUSDT0).balanceOf(OWNER), usdt0, 10, "USDT0 debt opened (index rounding)");
        assertGe(r.repaid, ghoDebt);
        assertGe(hfAfter + 0.002e18, hfBefore, "health factor about unchanged");
        assertLe(IERC20(PLASMA_GHO).balanceOf(OWNER) - ghoWalletBefore, ghoDebt / 1000, "GHO surplus back, small");
        assertEq(IERC20(PLASMA_USDT0).balanceOf(address(ex)), 0);
        assertEq(IERC20(PLASMA_GHO).balanceOf(address(ex)), 0);
        emit log_named_uint("GHO debt repaid (1e18)", r.repaid);
        emit log_named_uint("USDT0 debt opened (1e6)", usdt0);
        emit log_named_uint("HF before (1e18)", hfBefore);
        emit log_named_uint("HF after (1e18)", hfAfter);
    }
}
