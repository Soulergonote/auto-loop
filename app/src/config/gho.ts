import { getAddress, type Address } from 'viem'
import { arbitrum, mainnet, monad, plasma } from 'viem/chains'
import { create2Address } from '../chain/create2'
import { GSM_ADAPTER_BYTECODE } from '../generated/executorBytecode'

/**
 * A GHO Stability Module open to everyone, whose asset is an ERC-4626 wrapper (Aave static aToken) of a stablecoin:
 * it swaps the stablecoin and GHO at 1:1 minus a fixed fee, within its caps, with no price impact. Addresses from the
 * Aave address book (bgd-labs/aave-address-book, src/ts/Gho*.ts), checked on chain 2026-12-05 (gsm.test.ts re-reads
 * them). Avalanche's GSM (USAT) only serves a list of addresses: left out. Base, Gnosis, Mantle, Ink: GHO, no GSM.
 */
export type Gsm = {
  chainId: number
  gsm: Address
  /** the wrapper the GSM trades (UNDERLYING_ASSET) */
  vault: Address
  /** the stablecoin inside the wrapper: what the adapter takes or gives */
  asset: Address
  gho: Address
  label: string
}

const g = (chainId: number, gsm: string, vault: string, asset: string, gho: string, label: string): Gsm => ({
  chainId,
  gsm: getAddress(gsm),
  vault: getAddress(vault),
  asset: getAddress(asset),
  gho: getAddress(gho),
  label,
})

const GHO_ETHEREUM = '0x40D16FC0246aD3160Ccc09B8D0D3A2cD28aE6C2f'

export const GSMS: Gsm[] = [
  g(
    plasma.id,
    '0xd06114F714beCD6f373e5cE94E07278eF46eBF37',
    '0xE0126F0c4451B2B917064A93040fd4770D6774b5',
    '0xB8CE59FC3717ada4C02eaDF9682A9e934F625ebb',
    '0xb77E872A68C62CfC0dFb02C067Ecc3DA23B4bbf3',
    'GSM USDT0',
  ),
  g(
    mainnet.id,
    '0x882285E62656b9623AF136Ce3078c6BdCc33F5E3',
    '0x7Bc3485026Ac48b6cf9BaF0A377477Fff5703Af8',
    '0xdAC17F958D2ee523a2206206994597C13D831ec7',
    GHO_ETHEREUM,
    'GSM USDT',
  ),
  g(
    mainnet.id,
    '0x3A3868898305f04beC7FEa77BecFf04C13444112',
    '0xD4fa2D31b7968E448877f69A96DE69f5de8cD23E',
    '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48',
    GHO_ETHEREUM,
    'GSM USDC',
  ),
  g(
    arbitrum.id,
    '0x1aEe7A618B0CC687cCED9aB796e464062f1508CA',
    '0x7F6501d3B98eE91f9b9535E4b0ac710Fb0f9e0bc',
    '0xaf88d065e77c8cC2239327C5EDb3A432268e5831',
    '0x7dfF72693f6A4149b17e7C6314655f6A9F7c8B33',
    'GSM USDC',
  ),
  g(
    monad.id,
    '0x3Cf3779EEf770931543ACd2C7f6ECd1b37E35caB',
    '0xC554aFfE2f581F5E0811e0D42D484ECaC5c6B8e2',
    '0x754704Bc059F8C67012fEd69BC8A327a5aafb603',
    '0xfc421aD3C883Bf9E7C4f42dE845C4e4405799e73',
    'GSM USDC',
  ),
]

/** GsmSwapAdapter: no constructor argument, so one CREATE2 address on every chain */
export const GSM_ADAPTER: Address = create2Address(GSM_ADAPTER_BYTECODE)

export const gsmsOn = (chainId: number): Gsm[] => GSMS.filter((x) => x.chainId === chainId)

/** The GSM that swaps `a` and `b` on this chain (one of them GHO, the other its stablecoin), if any. */
export function gsmFor(chainId: number, a: Address, b: Address): Gsm | undefined {
  const same = (x: Address, y: Address) => x.toLowerCase() === y.toLowerCase()
  return gsmsOn(chainId).find((x) => (same(x.gho, a) && same(x.asset, b)) || (same(x.gho, b) && same(x.asset, a)))
}

/** The GHO of a chain with a GSM. */
export const ghoOn = (chainId: number): Address | undefined => gsmsOn(chainId)[0]?.gho
