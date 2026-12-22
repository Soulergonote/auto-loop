/**
 * Euler v2 (EVK vaults) from Euler's public Data API v3 (CORS open): every vault of a chain, then the accepted
 * collaterals of each vault that can be borrowed from, with their borrow and liquidation LTV. A pair is a collateral
 * vault and a borrow vault; its deposit rate is the collateral vault's supply APY (0 for an escrow vault).
 */
import { getJson, pct, pooled, type ElsewherePair } from './types'

export const EULER_API = 'https://v3.euler.finance/v3'

/** Euler's chain slug (its app's ?network=) by chain id: the chains its API indexes. */
export const EULER_CHAINS: Record<number, { slug: string; label: string }> = {
  1: { slug: 'ethereum', label: 'Ethereum' },
  42161: { slug: 'arbitrum', label: 'Arbitrum' },
  8453: { slug: 'base', label: 'Base' },
  143: { slug: 'monad', label: 'Monad' },
  999: { slug: 'hyperevm', label: 'HyperEVM' },
  56: { slug: 'bsc', label: 'BNB Chain' },
  130: { slug: 'unichain', label: 'Unichain' },
  9745: { slug: 'plasma', label: 'Plasma' },
  43114: { slug: 'avalanche', label: 'Avalanche' },
  59144: { slug: 'linea', label: 'Linea' },
}

export type EulerVault = {
  address: string
  asset: { address: string; symbol: string; decimals: number }
  totalAssets: string
  totalSupplyUsd: number | null
  totalBorrowsUsd: number | null
  supplyApy: number | null
  borrowApy: number | null
  visibility?: { explorableBorrow?: boolean; explorableLend?: boolean; status?: string }
}
export type EulerCollateral = { collateral: string; asset: string; assetSymbol: string; borrowLTV: string; liquidationLTV: string }
export type EulerCampaign = { campaignType: string; status: string; apr: number }
export type EulerRewards = { vault: string; campaigns: EulerCampaign[] }

/** Below this still borrowable, a borrow vault is not worth reading. */
const MIN_LIQUIDITY_USD = 1_000

const priceOf = (v: EulerVault) => {
  const amount = Number(v.totalAssets) / 10 ** v.asset.decimals
  return v.totalSupplyUsd && amount > 0 ? v.totalSupplyUsd / amount : undefined
}
const liquidityOf = (v: EulerVault) => Math.max(0, (v.totalSupplyUsd ?? 0) - (v.totalBorrowsUsd ?? 0))

/** The vaults pairs are read for: shown to borrowers by Euler, with a rate and something left to borrow. */
export const borrowVaults = (vaults: EulerVault[]) =>
  vaults.filter((v) => v.visibility?.explorableBorrow && (v.borrowApy ?? 0) > 0 && liquidityOf(v) >= MIN_LIQUIDITY_USD)

/** Active Merkl-type campaigns of each vault, lend and borrow apart, APR as a fraction. */
export function eulerRewards(list: EulerRewards[]): Map<string, { lend: number; borrow: number }> {
  const out = new Map<string, { lend: number; borrow: number }>()
  for (const r of list) {
    const sum = { lend: 0, borrow: 0 }
    for (const c of r.campaigns ?? []) {
      if (c.status !== 'active') continue
      if (c.campaignType === 'euler_borrow') sum.borrow += pct(c.apr)
      else if (c.campaignType === 'euler_lend') sum.lend += pct(c.apr)
    }
    out.set(r.vault.toLowerCase(), sum)
  }
  return out
}

/** Pairs of one chain from its vaults and the collaterals of each borrow vault (by lower-cased address). Pure, tested. */
export function eulerPairs(
  chainId: number,
  vaults: EulerVault[],
  collaterals: Map<string, EulerCollateral[]>,
  rewards: Map<string, { lend: number; borrow: number }> = new Map(),
): ElsewherePair[] {
  const chain = EULER_CHAINS[chainId]
  if (!chain) return []
  const byAddress = new Map(vaults.map((v) => [v.address.toLowerCase(), v]))
  const out: ElsewherePair[] = []
  for (const b of borrowVaults(vaults)) {
    for (const c of collaterals.get(b.address.toLowerCase()) ?? []) {
      const maxLtv = Number(c.borrowLTV) / 10_000
      const liquidationLtv = Number(c.liquidationLTV) / 10_000
      if (!(maxLtv > 0) || !(liquidationLtv > 0)) continue
      const cv = byAddress.get(c.collateral.toLowerCase())
      out.push({
        protocol: 'Euler',
        key: `euler:${chainId}:${c.collateral}:${b.address}`.toLowerCase(),
        network: chain.label,
        chainId,
        collateral: { symbol: c.assetSymbol, address: c.asset, priceUsd: cv && priceOf(cv) },
        debt: { symbol: b.asset.symbol, address: b.asset.address, priceUsd: priceOf(b) },
        deposit: pct(cv?.supplyApy),
        borrow: pct(b.borrowApy),
        supplyRewards: rewards.get(c.collateral.toLowerCase())?.lend ?? 0,
        borrowRewards: rewards.get(b.address.toLowerCase())?.borrow ?? 0,
        maxLtv,
        liquidationLtv,
        liquidityUsd: liquidityOf(b),
        url: `https://app.euler.finance/positions/${c.collateral}/${b.address}?network=${chain.slug}`,
        note: `coffre ${b.address.slice(0, 6)}…${b.address.slice(-4)}`,
      })
    }
  }
  return out
}

type Page<T> = { data: T[]; meta?: { total?: number } }

async function allVaults(chainId: number, signal?: AbortSignal): Promise<EulerVault[]> {
  const out: EulerVault[] = []
  for (let offset = 0; offset < 2_000; offset += 100) {
    const page = await getJson<Page<EulerVault>>(`${EULER_API}/evk/vaults?chainId=${chainId}&limit=100&offset=${offset}`, { signal })
    out.push(...page.data)
    if (page.data.length < 100 || out.length >= (page.meta?.total ?? 0)) break
  }
  return out
}

/** Every Euler pair of one chain; a collateral list that does not answer drops that vault only. */
export async function fetchEulerPairs(chainId: number, signal?: AbortSignal): Promise<ElsewherePair[]> {
  const [vaults, rewards] = await Promise.all([
    allVaults(chainId, signal),
    getJson<Page<EulerRewards>>(`${EULER_API}/apys/rewards?chainId=${chainId}&limit=100`, { signal })
      .then((r) => r.data)
      .catch(() => []),
  ])
  const borrowable = borrowVaults(vaults)
  const lists = await pooled(borrowable, 6, (v) =>
    getJson<Page<EulerCollateral>>(`${EULER_API}/evk/vaults/${chainId}/${v.address}/collaterals`, { signal }).then((r) => r.data),
  )
  const collaterals = new Map(borrowable.map((v, i) => [v.address.toLowerCase(), lists[i] ?? []]))
  return eulerPairs(chainId, vaults, collaterals, eulerRewards(rewards))
}

/** Euler's intrinsic APYs (wstETH, sUSDe, sUSDai, kHYPE…) of one chain: `chainId:address` → fraction, plus the symbol. */
export async function fetchEulerIntrinsic(chainId: number, signal?: AbortSignal): Promise<{ address: string; symbol?: string; apy: number }[]> {
  const page = await getJson<Page<{ address: string; symbol?: string; apy: number }>>(`${EULER_API}/apys/intrinsic?chainId=${chainId}&limit=100`, { signal })
  return page.data.map((d) => ({ address: d.address, symbol: d.symbol, apy: pct(d.apy) }))
}
