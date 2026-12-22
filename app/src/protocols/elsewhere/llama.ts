/**
 * Pool-based lenders (one pool per asset, any collateral borrows any borrowable asset of the same market) read
 * through DefiLlama's yields API (CORS open): /pools for the deposit side (chain, symbol, APY), /lendBorrow for the
 * borrow side (borrow APY, LTV, supplied and borrowed USD). DefiLlama gives one LTV per collateral and no eMode: it
 * is used as the liquidation LTV too, which understates the leverage a bit.
 */
import { getJson, pct, type ElsewherePair, type ElsewhereProtocol } from './types'

export const LLAMA_YIELDS = 'https://yields.llama.fi'

/** DefiLlama project → protocol shown, with its app. */
export const LLAMA_PROJECTS: Record<string, { protocol: ElsewhereProtocol; url: string }> = {
  dolomite: { protocol: 'Dolomite', url: 'https://app.dolomite.io/' },
  'hyperlend-pooled': { protocol: 'HyperLend', url: 'https://app.hyperlend.finance/' },
  'hypurrfi-pooled': { protocol: 'HypurrFi', url: 'https://app.hypurr.fi/' },
  'kamino-lend': { protocol: 'Kamino', url: 'https://app.kamino.finance/' },
}
const CHAIN_NAMES: Record<string, string> = { 'Hyperliquid L1': 'HyperEVM', BSC: 'BNB Chain' }
const CHAIN_IDS: Record<string, number> = { Ethereum: 1, Arbitrum: 42161, Base: 8453, Berachain: 80094, 'Hyperliquid L1': 999, Mantle: 5000, BSC: 56 }

export type LlamaPool = {
  pool: string
  chain: string
  project: string
  symbol: string
  poolMeta: string | null
  apyBase: number | null
  apyReward: number | null
  stablecoin?: boolean
  underlyingTokens?: string[] | null
}
export type LlamaBorrow = {
  pool: string
  apyBaseBorrow: number | null
  apyRewardBorrow: number | null
  totalSupplyUsd: number | null
  totalBorrowUsd: number | null
  ltv: number | null
  borrowable: boolean | null
}

/** Below this supplied, a collateral pool is noise. */
const MIN_SUPPLY_USD = 10_000

/** Every collateral × borrowable pair of each market (project, chain, pool meta). Pure, tested. */
export function llamaPairs(pools: LlamaPool[], borrows: LlamaBorrow[]): ElsewherePair[] {
  const side = new Map(borrows.map((b) => [b.pool, b]))
  const markets = new Map<string, { pool: LlamaPool; b: LlamaBorrow }[]>()
  for (const pool of pools) {
    const b = side.get(pool.pool)
    if (!LLAMA_PROJECTS[pool.project] || !b) continue
    const key = `${pool.project}|${pool.chain}|${pool.poolMeta ?? ''}`
    markets.set(key, [...(markets.get(key) ?? []), { pool, b }])
  }
  const out: ElsewherePair[] = []
  for (const list of markets.values()) {
    for (const c of list) {
      const ltv = c.b.ltv ?? 0
      if (!(ltv > 0 && ltv < 1) || (c.b.totalSupplyUsd ?? 0) < MIN_SUPPLY_USD) continue
      for (const d of list) {
        if (d === c || d.b.borrowable === false || !(d.b.apyBaseBorrow !== null && d.b.apyBaseBorrow > 0)) continue
        if (d.pool.symbol.toUpperCase() === c.pool.symbol.toUpperCase()) continue
        const project = LLAMA_PROJECTS[c.pool.project]
        out.push({
          protocol: project.protocol,
          key: `llama:${c.pool.pool}:${d.pool.pool}`,
          network: CHAIN_NAMES[c.pool.chain] ?? c.pool.chain,
          chainId: CHAIN_IDS[c.pool.chain],
          collateral: { symbol: c.pool.symbol, address: c.pool.underlyingTokens?.[0] },
          debt: { symbol: d.pool.symbol, address: d.pool.underlyingTokens?.[0] },
          deposit: pct(c.pool.apyBase),
          borrow: pct(d.b.apyBaseBorrow),
          supplyRewards: pct(c.pool.apyReward),
          borrowRewards: pct(d.b.apyRewardBorrow),
          maxLtv: ltv,
          liquidationLtv: ltv,
          liquidityUsd: Math.max(0, (d.b.totalSupplyUsd ?? 0) - (d.b.totalBorrowUsd ?? 0)),
          stable: !!(c.pool.stablecoin && d.pool.stablecoin),
          url: project.url,
          note: c.pool.poolMeta ?? undefined,
        })
      }
    }
  }
  return out
}

export async function fetchLlamaPairs(signal?: AbortSignal): Promise<ElsewherePair[]> {
  const [pools, borrows] = await Promise.all([
    getJson<{ data: LlamaPool[] }>(`${LLAMA_YIELDS}/pools`, { signal }).then((r) => r.data),
    getJson<LlamaBorrow[]>(`${LLAMA_YIELDS}/lendBorrow`, { signal }),
  ])
  return llamaPairs(pools, borrows)
}
