/**
 * Quotes through an Aave GHO Stability Module, read on chain (no API, no key): the GSM swaps its wrapper's shares and
 * GHO at a fixed price minus a fixed fee, so the quote is exact as long as the state does not change. The swap itself
 * goes through GsmSwapAdapter (contracts/src/GsmSwapAdapter.sol), whitelisted as a router by the V2 executor:
 *   sell: stablecoin -> wrapper deposit -> GSM.sellAsset -> GHO
 *   buy:  GHO -> GSM.buyAsset -> wrapper redeem -> stablecoin
 */
import { encodeFunctionData, maxUint256, parseAbi, type Address, type Hex } from 'viem'
import { getPublicClient } from '@wagmi/core'
import { wagmiConfig } from '../../chain/wagmi'
import type { Gsm } from '../../config'

export const gsmAbi = parseAbi([
  'function getGhoAmountForSellAsset(uint256 maxAssetAmount) view returns (uint256 assetAmount, uint256 ghoBought, uint256 grossAmount, uint256 fee)',
  'function getAssetAmountForBuyAsset(uint256 maxGhoAmount) view returns (uint256 assetAmount, uint256 ghoSold, uint256 grossAmount, uint256 fee)',
  'function getAvailableUnderlyingExposure() view returns (uint256)',
  'function getAvailableLiquidity() view returns (uint256)',
  'function getLimit() view returns (uint256)',
  'function getUsed() view returns (uint256)',
  'function getIsFrozen() view returns (bool)',
  'function getIsSeized() view returns (bool)',
])

const vaultAbi = parseAbi([
  'function previewDeposit(uint256 assets) view returns (uint256)',
  'function previewRedeem(uint256 shares) view returns (uint256)',
  'function maxDeposit(address receiver) view returns (uint256)',
])

export const gsmAdapterAbi = parseAbi([
  'function sellToGsm(address gsm, uint256 amountIn, uint256 minGhoOut, address receiver) returns (uint256)',
  'function buyFromGsm(address gsm, uint256 ghoIn, uint256 minAssetOut, address receiver) returns (uint256)',
])

/**
 * Margin under the exact GSM output, bps: the wrapper's share price moves between the quote and the transaction (Aave
 * interest, a few 1e-7 per minute) and the GSM rounds; nothing else moves a GSM price.
 */
export const GSM_MARGIN_BPS = 2n

/** The GSM side of a swap: what comes out, and why it cannot be done when it cannot. */
export type GsmLeg = { out: bigint; minOut: bigint; shares: bigint; fee: bigint; problem?: string }

/** What limits the GSM now: shares it can still take (sell) or give (buy), GHO the reserve can still lend. */
export type GsmRoom = { frozen: boolean; seized: boolean; sharesIn: bigint; sharesOut: bigint; ghoLeft: bigint }

/** Why a sell of `shares` for `gross` GHO, or a buy of `shares`, cannot go through, from the GSM's room. */
export function gsmProblem(room: GsmRoom, side: 'sell' | 'buy', shares: bigint, gross: bigint): string | undefined {
  if (room.seized) return 'la GSM est saisie'
  if (room.frozen) return 'la GSM est gelée (prix de l’actif hors de sa plage)'
  if (shares === 0n) return 'montant trop petit pour la GSM'
  if (side === 'sell' && shares > room.sharesIn) return 'la GSM a atteint son plafond d’exposition'
  if (side === 'sell' && gross > room.ghoLeft) return 'la GSM n’a plus assez de GHO à vendre'
  if (side === 'buy' && shares > room.sharesOut) return 'la GSM n’a plus assez de stablecoin à rendre'
  return undefined
}

const less = (x: bigint, bps: bigint) => (x * (10_000n - bps)) / 10_000n

async function client(chainId: number) {
  const c = getPublicClient(wagmiConfig, { chainId })
  if (!c) throw new Error('pas de connexion au réseau')
  return c
}

export async function readGsmRoom(chainId: number, g: Gsm): Promise<GsmRoom> {
  const c = await client(chainId)
  const r = (functionName: 'getAvailableUnderlyingExposure' | 'getAvailableLiquidity' | 'getLimit' | 'getUsed') =>
    c.readContract({ address: g.gsm, abi: gsmAbi, functionName })
  const [frozen, seized, sharesIn, sharesOut, limit, used] = await Promise.all([
    c.readContract({ address: g.gsm, abi: gsmAbi, functionName: 'getIsFrozen' }),
    c.readContract({ address: g.gsm, abi: gsmAbi, functionName: 'getIsSeized' }),
    r('getAvailableUnderlyingExposure'),
    r('getAvailableLiquidity'),
    r('getLimit'),
    r('getUsed'),
  ])
  return { frozen, seized, sharesIn, sharesOut, ghoLeft: limit > used ? limit - used : 0n }
}

/** Stablecoin -> GHO: `amount` of the wrapper's asset deposited, the shares sold to the GSM. */
export async function quoteGsmSell(chainId: number, g: Gsm, amount: bigint, adapter: Address): Promise<GsmLeg> {
  const c = await client(chainId)
  const [shares, room, maxDeposit] = await Promise.all([
    c.readContract({ address: g.vault, abi: vaultAbi, functionName: 'previewDeposit', args: [amount] }),
    readGsmRoom(chainId, g),
    c.readContract({ address: g.vault, abi: vaultAbi, functionName: 'maxDeposit', args: [adapter] }),
  ])
  const [, out, gross, fee] = await c.readContract({ address: g.gsm, abi: gsmAbi, functionName: 'getGhoAmountForSellAsset', args: [shares] })
  const problem = amount > maxDeposit ? 'le plafond de dépôt Aave de l’actif est atteint' : gsmProblem(room, 'sell', shares, gross)
  return { out, minOut: less(out, GSM_MARGIN_BPS), shares, fee, problem }
}

/** GHO -> stablecoin: the shares `ghoIn` buys from the GSM, redeemed from the wrapper. */
export async function quoteGsmBuy(chainId: number, g: Gsm, ghoIn: bigint): Promise<GsmLeg> {
  const c = await client(chainId)
  const [[shares, , , fee], room] = await Promise.all([
    c.readContract({ address: g.gsm, abi: gsmAbi, functionName: 'getAssetAmountForBuyAsset', args: [ghoIn] }),
    readGsmRoom(chainId, g),
  ])
  const out = shares > 0n ? await c.readContract({ address: g.vault, abi: vaultAbi, functionName: 'previewRedeem', args: [shares] }) : 0n
  return { out, minOut: less(out, GSM_MARGIN_BPS), shares, fee, problem: gsmProblem(room, 'buy', shares, 0n) }
}

/**
 * The adapter call of a step. `amountIn` undefined = everything the executor approved, i.e. everything the previous step
 * delivered (the executor approves a step's whole input): a leg after an aggregator does not know its exact input.
 */
export function gsmCalldata(side: 'sell' | 'buy', g: Gsm, amountIn: bigint | undefined, minOut: bigint, receiver: Address): Hex {
  return encodeFunctionData({
    abi: gsmAdapterAbi,
    functionName: side === 'sell' ? 'sellToGsm' : 'buyFromGsm',
    args: [g.gsm, amountIn ?? maxUint256, minOut, receiver],
  })
}
