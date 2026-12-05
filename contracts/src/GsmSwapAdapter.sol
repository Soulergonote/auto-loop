// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

import {IGsm, IERC4626Minimal} from "./interfaces/IGsm.sol";

/// @title GsmSwapAdapter
/// @notice Lets a swap step go through an Aave GHO Stability Module whose asset is an ERC-4626 wrapper (Gsm4626 over
/// a static aToken: waEthUSDC, waPlaUSDT0, ...), in one call, like an aggregator router:
///   sellToGsm:  stablecoin --deposit--> wrapper shares --GSM.sellAsset--> GHO
///   buyFromGsm: GHO --GSM.buyAsset--> wrapper shares --redeem--> stablecoin
/// LeverageExecutorV2 cannot do this itself: a step's router may not be one of its tokens, and the wrapper is one.
///
/// Stateless and ownerless, no constructor argument: the same CREATE2 address on every chain. It pulls only from
/// `msg.sender`, exactly the amount asked (or what `msg.sender` approved, for `type(uint256).max`), resets every
/// approval it gives to 0, sends what it could not use back to `msg.sender` and keeps nothing between calls. The GSM
/// is named by the caller: a wrong one can only hurt the caller's own swap, which `minOut` bounds.
contract GsmSwapAdapter is ReentrancyGuard {
    using SafeERC20 for IERC20;

    event GsmSwap(
        address indexed caller,
        address indexed gsm,
        address tokenIn,
        address tokenOut,
        uint256 amountIn,
        uint256 amountOut,
        address receiver
    );

    error ZeroAmount();
    error InvalidReceiver();
    error InsufficientOutput(uint256 received, uint256 minOut);

    /// @notice Sells `amountIn` of the GSM wrapper's asset (USDC, USDT0, ...) for GHO, sent to `receiver`.
    /// @param amountIn the asset to sell; type(uint256).max = what `msg.sender` approved to this contract
    /// @return ghoOut GHO sent to `receiver`
    function sellToGsm(IGsm gsm, uint256 amountIn, uint256 minGhoOut, address receiver)
        external
        nonReentrant
        returns (uint256 ghoOut)
    {
        _checkReceiver(receiver);
        IERC4626Minimal vault = IERC4626Minimal(gsm.UNDERLYING_ASSET());
        IERC20 asset = IERC20(vault.asset());
        IERC20 gho = IERC20(gsm.GHO_TOKEN());

        amountIn = _pull(asset, amountIn);

        asset.forceApprove(address(vault), amountIn);
        uint256 shares = vault.deposit(amountIn, address(this));
        asset.forceApprove(address(vault), 0);

        uint256 ghoBefore = gho.balanceOf(receiver);
        IERC20(address(vault)).forceApprove(address(gsm), shares);
        gsm.sellAsset(shares, receiver);
        IERC20(address(vault)).forceApprove(address(gsm), 0);
        ghoOut = gho.balanceOf(receiver) - ghoBefore;
        if (ghoOut < minGhoOut) revert InsufficientOutput(ghoOut, minGhoOut);

        // shares the GSM rounded away: back to the caller as the asset (dust worth nothing stays here)
        uint256 left = IERC20(address(vault)).balanceOf(address(this));
        if (left > 0 && vault.previewRedeem(left) > 0) vault.redeem(left, msg.sender, address(this));

        emit GsmSwap(msg.sender, address(gsm), address(asset), address(gho), amountIn, ghoOut, receiver);
    }

    /// @notice Buys the GSM wrapper's asset (USDC, USDT0, ...) with `ghoIn` GHO, sent to `receiver`.
    /// @param ghoIn the GHO to spend; type(uint256).max = what `msg.sender` approved to this contract
    /// @return assetOut asset sent to `receiver`
    function buyFromGsm(IGsm gsm, uint256 ghoIn, uint256 minAssetOut, address receiver)
        external
        nonReentrant
        returns (uint256 assetOut)
    {
        _checkReceiver(receiver);
        IERC4626Minimal vault = IERC4626Minimal(gsm.UNDERLYING_ASSET());
        IERC20 asset = IERC20(vault.asset());
        IERC20 gho = IERC20(gsm.GHO_TOKEN());

        ghoIn = _pull(gho, ghoIn);

        (uint256 shares,,,) = gsm.getAssetAmountForBuyAsset(ghoIn);
        if (shares == 0) revert ZeroAmount();
        gho.forceApprove(address(gsm), ghoIn);
        (uint256 bought,) = gsm.buyAsset(shares, address(this));
        gho.forceApprove(address(gsm), 0);

        assetOut = vault.redeem(bought, receiver, address(this));
        if (assetOut < minAssetOut) revert InsufficientOutput(assetOut, minAssetOut);

        // GHO the GSM did not take (rounding): back to the caller
        uint256 left = gho.balanceOf(address(this));
        if (left > 0) gho.safeTransfer(msg.sender, left);

        emit GsmSwap(msg.sender, address(gsm), address(gho), address(asset), ghoIn - left, assetOut, receiver);
    }

    /// @dev the output must leave: kept here, the next caller's leftovers would carry it away
    function _checkReceiver(address receiver) internal view {
        if (receiver == address(0) || receiver == address(this)) revert InvalidReceiver();
    }

    /// @dev pulls `amount` from the caller; type(uint256).max = its approval to this contract, capped at its balance
    function _pull(IERC20 token, uint256 amount) internal returns (uint256) {
        if (amount == type(uint256).max) {
            amount = token.allowance(msg.sender, address(this));
            uint256 bal = token.balanceOf(msg.sender);
            if (bal < amount) amount = bal;
        }
        if (amount == 0) revert ZeroAmount();
        token.safeTransferFrom(msg.sender, address(this), amount);
        return amount;
    }
}
