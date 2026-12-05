// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @notice The parts of Aave's GHO Stability Module (Gsm / Gsm4626, gho-origin) the adapter uses.
interface IGsm {
    function GHO_TOKEN() external view returns (address);

    /// @dev for a Gsm4626, an ERC-4626 vault (Aave's static aToken, e.g. waPlaUSDT0)
    function UNDERLYING_ASSET() external view returns (address);

    /// @notice sells up to `maxAmount` of the underlying asset for GHO, sent to `receiver`
    /// @return assetAmount underlying actually taken, ghoBought GHO sent
    function sellAsset(uint256 maxAmount, address receiver) external returns (uint256 assetAmount, uint256 ghoBought);

    /// @notice buys at least `minAmount` of the underlying asset with GHO pulled from the caller
    /// @return assetAmount underlying sent, ghoSold GHO taken
    function buyAsset(uint256 minAmount, address receiver) external returns (uint256 assetAmount, uint256 ghoSold);

    /// @return assetAmount underlying `maxGhoAmount` buys, ghoSold GHO it costs (fee included), grossAmount, fee
    function getAssetAmountForBuyAsset(uint256 maxGhoAmount) external view returns (uint256, uint256, uint256, uint256);
}

interface IERC4626Minimal {
    function asset() external view returns (address);
    function deposit(uint256 assets, address receiver) external returns (uint256 shares);
    function redeem(uint256 shares, address receiver, address owner) external returns (uint256 assets);
    function previewRedeem(uint256 shares) external view returns (uint256);
}
