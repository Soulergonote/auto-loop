/**
 * Silo v2 from Silo's public API (GraphQL, CORS open to the app's github.io origin only), whitelisted markets only:
 * a silo holds two markets; one used as collateral (max LTV and liquidation threshold set) borrows the other.
 */
import { getJson, pct, type ElsewherePair } from './types'

export const SILO_API = 'https://api-v3.silo.finance/'

/** Network names, and Silo's app slug when known. */
export const SILO_CHAINS: Record<number, { label: string; slug?: string }> = {
  1: { label: 'Ethereum', slug: 'ethereum' },
  146: { label: 'Sonic', slug: 'sonic' },
  42161: { label: 'Arbitrum', slug: 'arbitrum' },
  43114: { label: 'Avalanche', slug: 'avalanche' },
  50: { label: 'XDC' },
  1672: { label: 'Pharos' },
  1776: { label: 'Injective' },
}

export type SiloMarket = {
  id: string
  chainId: number
  maxLtv: string
  lt: string
  depositRate: string | null
  underlyingApy: string | null
  inputToken: { symbol: string; id: string }
  otherMarket: { borrowRate: string | null; liquidityUsd: number | null; inputToken: { symbol: string; id: string } } | null
  silo: { siloId: string } | null
}

const QUERY = `{ markets(where: { isWhitelisted: true }, limit: 1000) { items { id chainId maxLtv lt depositRate underlyingApy
  inputToken { symbol id } otherMarket { borrowRate liquidityUsd inputToken { symbol id } } silo { siloId } } } }`

/** Pairs from the whitelisted markets. Pure, tested. */
export function siloPairs(markets: SiloMarket[]): ElsewherePair[] {
  const out: ElsewherePair[] = []
  for (const m of markets) {
    const chain = SILO_CHAINS[m.chainId]
    const maxLtv = Number(m.maxLtv) / 1e18
    const liquidationLtv = Number(m.lt) / 1e18
    const d = m.otherMarket
    if (!chain || !d || !(maxLtv > 0) || !(liquidationLtv > 0)) continue
    const siloId = m.silo?.siloId
    out.push({
      protocol: 'Silo',
      key: `silo:${m.chainId}:${m.id}`.toLowerCase(),
      network: chain.label,
      chainId: m.chainId,
      collateral: { symbol: m.inputToken.symbol, address: m.inputToken.id },
      debt: { symbol: d.inputToken.symbol, address: d.inputToken.id },
      deposit: pct(m.depositRate),
      native: m.underlyingApy !== null && Number(m.underlyingApy) > 0 ? pct(m.underlyingApy) : undefined,
      borrow: pct(d.borrowRate),
      supplyRewards: 0,
      borrowRewards: 0,
      maxLtv,
      liquidationLtv,
      liquidityUsd: d.liquidityUsd ?? undefined,
      url: chain.slug && siloId ? `https://app.silo.finance/markets/${chain.slug}/${siloId}` : 'https://app.silo.finance/',
      note: siloId ? `silo n° ${siloId}` : undefined,
    })
  }
  return out
}

export async function fetchSiloPairs(signal?: AbortSignal): Promise<ElsewherePair[]> {
  const body = await getJson<{ data?: { markets?: { items: SiloMarket[] } } }>(SILO_API, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ query: QUERY }),
    signal,
  })
  return siloPairs(body.data?.markets?.items ?? [])
}
