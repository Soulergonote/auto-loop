// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {ERC4626} from "@openzeppelin/contracts/token/ERC20/extensions/ERC4626.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";

contract MockToken is ERC20 {
    uint8 internal immutable dec;

    constructor(string memory n, uint8 d) ERC20(n, n) {
        dec = d;
    }

    function decimals() public view override returns (uint8) {
        return dec;
    }

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }
}

/// @notice ERC-4626 over a 6-decimal stablecoin whose share price grows when `asset` is sent to it (static aToken-like)
contract MockVault is ERC4626 {
    constructor(IERC20 asset_) ERC20("waUSD", "waUSD") ERC4626(asset_) {}
}

/// @notice GSM-like: 1 asset unit (1e6) of the vault's underlying = 1 GHO (1e18), fee in bps each way, rounding down
/// like the real one. `greedy` makes sellAsset pull more shares than approved (must revert), `dust` keeps 1 share.
contract MockGsm {
    using SafeERC20 for IERC20;

    address public immutable GHO_TOKEN;
    address public immutable UNDERLYING_ASSET;
    uint256 public feeBps;
    uint256 public keepShares;

    constructor(address gho, address vault, uint256 fee) {
        GHO_TOKEN = gho;
        UNDERLYING_ASSET = vault;
        feeBps = fee;
    }

    function setKeepShares(uint256 n) external {
        keepShares = n;
    }

    function _ghoFor(uint256 shares) internal view returns (uint256) {
        return ERC4626(UNDERLYING_ASSET).convertToAssets(shares) * 1e12;
    }

    function sellAsset(uint256 maxAmount, address receiver) external returns (uint256, uint256) {
        uint256 shares = maxAmount - keepShares;
        uint256 gross = _ghoFor(shares);
        uint256 out = gross - gross * feeBps / 10_000;
        IERC20(UNDERLYING_ASSET).safeTransferFrom(msg.sender, address(this), shares);
        IERC20(GHO_TOKEN).safeTransfer(receiver, out);
        return (shares, out);
    }

    function getAssetAmountForBuyAsset(uint256 maxGho) public view returns (uint256, uint256, uint256, uint256) {
        uint256 gross = maxGho * 10_000 / (10_000 + feeBps);
        uint256 shares = ERC4626(UNDERLYING_ASSET).convertToShares(gross / 1e12);
        uint256 g = _ghoFor(shares);
        uint256 fee = g * feeBps / 10_000;
        return (shares, g + fee, g, fee);
    }

    function buyAsset(uint256 minAmount, address receiver) external returns (uint256, uint256) {
        uint256 g = _ghoFor(minAmount);
        uint256 sold = g + g * feeBps / 10_000;
        IERC20(GHO_TOKEN).safeTransferFrom(msg.sender, address(this), sold);
        IERC20(UNDERLYING_ASSET).safeTransfer(receiver, minAmount);
        return (minAmount, sold);
    }
}

/// @notice A GSM that calls back into the adapter while it holds the caller's tokens
contract ReenteringGsm {
    address public immutable GHO_TOKEN;
    address public immutable UNDERLYING_ASSET;
    address internal immutable adapter;

    constructor(address gho, address vault, address adapter_) {
        GHO_TOKEN = gho;
        UNDERLYING_ASSET = vault;
        adapter = adapter_;
    }

    function sellAsset(uint256, address) external returns (uint256, uint256) {
        (bool ok, bytes memory ret) = adapter.call(
            abi.encodeWithSignature("sellToGsm(address,uint256,uint256,address)", address(this), 1, 0, address(this))
        );
        if (!ok) {
            assembly ("memory-safe") {
                revert(add(ret, 32), mload(ret))
            }
        }
        return (0, 0);
    }
}
