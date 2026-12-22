/**
 * D6: lending protocols the app reads but cannot loop on (no executor): Euler v2, Fluid, Silo v2, and through
 * DefiLlama's yields API Dolomite, HyperLend, HypurrFi and Kamino. Every reader turns its source into the same pair
 * shape, scanned like the other Scanner lines (features/scanner/elsewhereScan.ts). Rates are fractions.
 */
export const ELSEWHERE_PROTOCOLS = ['Euler', 'Fluid', 'Silo', 'Dolomite', 'HyperLend', 'HypurrFi', 'Kamino'] as const
export type ElsewhereProtocol = (typeof ELSEWHERE_PROTOCOLS)[number]

export type ElsewhereToken = {
  symbol: string
  address?: string
  /** USD price when the source gives one (stable or correlated test), else the symbol decides */
  priceUsd?: number
}

/** One collateral / debt pair of a protocol, as its source shows it. */
export type ElsewherePair = {
  protocol: ElsewhereProtocol
  /** unique among all pairs read */
  key: string
  network: string
  /** EVM chain id; none off EVM (Kamino on Solana) */
  chainId?: number
  collateral: ElsewhereToken
  debt: ElsewhereToken
  /** what the collateral earns as a deposit (lending rate, Fluid smart collateral), before bonuses */
  deposit: number
  /** the collateral token's own yield when the source gives it (Silo underlyingApy); else looked up (intrinsic.ts) */
  native?: number
  borrow: number
  /** bonuses of the source on the deposit and on the debt (Merkl campaigns, protocol rewards), unlevered */
  supplyRewards: number
  borrowRewards: number
  /** max LTV to borrow and the LTV of liquidation, fractions; DefiLlama gives only the first (used for both) */
  maxLtv: number
  liquidationLtv: number
  /** debt token still borrowable, USD; undefined when the source does not say */
  liquidityUsd?: number
  /** the source flags the pair as USD stablecoins (DefiLlama) */
  stable?: boolean
  /** the pair's page on the protocol's app */
  url?: string
  /** tells apart several pairs of the same tokens (vault, market, silo) */
  note?: string
}

/** Rate given in percent (APIs) → fraction, 0 when missing or not a number. */
export const pct = (x: unknown) => {
  const n = Number(x)
  return Number.isFinite(n) ? n / 100 : 0
}

/** At most `limit` tasks at a time, results in order; a failed task gives undefined. */
export async function pooled<T, R>(items: T[], limit: number, run: (item: T) => Promise<R>): Promise<(R | undefined)[]> {
  const out: (R | undefined)[] = new Array(items.length)
  let next = 0
  const worker = async () => {
    while (next < items.length) {
      const i = next++
      out[i] = await run(items[i]).catch(() => undefined)
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker))
  return out
}

export async function getJson<T = unknown>(url: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(url, init)
  if (!res.ok) throw new Error(`${res.status} ${url}`)
  return res.json() as Promise<T>
}
