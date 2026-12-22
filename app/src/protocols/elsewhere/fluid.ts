/**
 * Fluid vaults from Fluid's public API (CORS open to the app's github.io origin only): the plain vaults (type 1, one
 * collateral, one debt; smart collateral and smart debt vaults are left out), with their rates, collateral factor,
 * liquidation threshold, what can still be borrowed and their Merkl bonuses.
 */
import { getJson, type ElsewherePair } from './types'

export const FLUID_API = 'https://api.fluid.instadapp.io/v2'
export const FLUID_CHAINS: Record<number, string> = { 1: 'Ethereum', 42161: 'Arbitrum', 8453: 'Base', 137: 'Polygon', 9745: 'Plasma', 56: 'BNB Chain' }

type FluidToken = { address: string; symbol: string; decimals: number; price: string }
export type FluidVault = {
  id: string
  type: string
  address: string
  supplyToken: { token0: FluidToken }
  borrowToken: { token0: FluidToken }
  collateralFactor: number
  liquidationThreshold: number
  supplyRate: { vault: { rate: number | string } }
  borrowRate: { vault: { rate: number | string } }
  /** debt token still borrowable, in its own units */
  borrowable: string
  rewards?: { rate: string | number; type: string; endTime?: number }[]
}

const bps = (x: unknown) => (Number.isFinite(Number(x)) ? Number(x) / 10_000 : 0)

/** Pairs of one chain's vault list. Pure, tested. */
export function fluidPairs(chainId: number, vaults: FluidVault[], nowMs = Date.now()): ElsewherePair[] {
  const network = FLUID_CHAINS[chainId]
  if (!network) return []
  const out: ElsewherePair[] = []
  for (const v of vaults) {
    if (v.type !== '1') continue
    const c = v.supplyToken.token0
    const d = v.borrowToken.token0
    const maxLtv = v.collateralFactor / 10_000
    const liquidationLtv = v.liquidationThreshold / 10_000
    if (!(maxLtv > 0) || !c?.symbol || !d?.symbol) continue
    const live = (v.rewards ?? []).filter((r) => !r.endTime || r.endTime > nowMs)
    const reward = (type: string) => live.filter((r) => r.type === type).reduce((s, r) => s + bps(r.rate), 0)
    const debtPrice = Number(d.price)
    out.push({
      protocol: 'Fluid',
      key: `fluid:${chainId}:${v.id}`,
      network,
      chainId,
      collateral: { symbol: c.symbol, address: c.address, priceUsd: Number(c.price) || undefined },
      debt: { symbol: d.symbol, address: d.address, priceUsd: debtPrice || undefined },
      deposit: bps(v.supplyRate.vault.rate),
      borrow: bps(v.borrowRate.vault.rate),
      supplyRewards: reward('supply'),
      borrowRewards: reward('borrow'),
      maxLtv,
      liquidationLtv: Math.max(liquidationLtv, maxLtv),
      liquidityUsd: debtPrice > 0 ? (Number(v.borrowable) / 10 ** d.decimals) * debtPrice : undefined,
      url: 'https://fluid.io/vaults',
      note: `vault n° ${v.id}`,
    })
  }
  return out
}

export const fetchFluidPairs = (chainId: number, signal?: AbortSignal) =>
  getJson<FluidVault[]>(`${FLUID_API}/${chainId}/vaults`, { signal }).then((v) => fluidPairs(chainId, v))
