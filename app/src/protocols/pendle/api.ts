/**
 * Pendle's public API (api-v2.pendle.finance, CORS open, no key): the list of a chain's active markets. Read for the
 * underlying yield of tokens (services/yield/tokenYield.ts) and for the fixed yield of PTs in dollars (Taux page, A19).
 * Anything signed goes through the on-chain reads of pt.ts, never through these figures.
 */
import { getAddress, isAddress, type Address } from 'viem'
import { isUsdStable } from '../../domain/pairs'

export const PENDLE_API = 'https://api-v2.pendle.finance/core'

type Priced = { address?: string; symbol?: string; price?: { usd?: number } }

/** The fields of a market of `/v1/{chainId}/markets` the app reads; every one may be missing. */
export type PendleApiMarket = {
  address?: string
  /** ISO date */
  expiry?: string
  pt?: Priced
  underlyingAsset?: Priced
  /** what the PT is redeemed for at maturity (USDC for PT-reUSD), priced in USD */
  accountingAsset?: Priced
  underlyingInterestApy?: number
  impliedApy?: number
  liquidity?: { usd?: number }
}

/** The caller's signal (a query left) and an 8 s timeout, both where the browser can join them. */
const withTimeout = (signal?: AbortSignal) => {
  const timeout = AbortSignal.timeout(8_000)
  if (!signal) return timeout
  return typeof AbortSignal.any === 'function' ? AbortSignal.any([signal, timeout]) : signal
}

const PAGE = 100
/** a chain lists a few dozen markets: this bounds the paging if the API's total is wrong */
const MAX_MARKETS = 1_000

/** Every non-expired market of the chain. Throws when the first page fails; a later page that fails ends the list. */
export async function fetchPendleMarkets(chainId: number, signal?: AbortSignal): Promise<PendleApiMarket[]> {
  const markets: PendleApiMarket[] = []
  for (let skip = 0; skip < MAX_MARKETS; skip += PAGE) {
    const res = await fetch(`${PENDLE_API}/v1/${chainId}/markets?is_expired=false&limit=${PAGE}&skip=${skip}`, { signal: withTimeout(signal) }).catch(
      (e: unknown) => {
        if (skip === 0) throw e
        return undefined
      },
    )
    if (!res?.ok) {
      if (skip === 0) throw new Error(`API Pendle : ${res?.status ?? 'pas de réponse'}`)
      break
    }
    const body = (await res.json()) as { total?: number; results?: PendleApiMarket[] }
    markets.push(...(body.results ?? []))
    if (!body.results?.length || markets.length >= (body.total ?? 0)) break
  }
  return markets
}

/** PTs maturing sooner are left out: their implied APY, a yearly rate over a few days, swings with every trade. */
export const MIN_DAYS_LEFT = 7

/** A PT whose maturity value is a dollar: its fixed yield is a fixed dollar rate. */
export type DollarPt = {
  chainId: number
  market: Address
  pt: Address
  /** PT-reUSD-20MAY2027 */
  symbol: string
  /** what it is redeemed for, Pendle's « -scaled18 » suffix dropped: USDC */
  asset: string
  /** unix seconds */
  expiry: number
  impliedApy: number
  liquidityUsd: number
}

const priced = (a: Priced | undefined) => ({ price: BigInt(Math.round(Math.max(a?.price?.usd ?? 0, 0) * 1e8)), token: { symbol: a?.symbol ?? '' } })

/**
 * The chain's markets whose PT is redeemed for a USD stable (isUsdStable on the accounting asset: priced 0.95 to 1.35 $,
 * not another currency), at least MIN_DAYS_LEFT from maturity at `nowSec`, with a plausible implied APY (0 to 100 %).
 */
export function dollarPts(chainId: number, markets: PendleApiMarket[], nowSec = Date.now() / 1000): DollarPt[] {
  return markets.flatMap((m) => {
    const expiry = m.expiry ? Date.parse(m.expiry) / 1000 : NaN
    const apy = m.impliedApy
    if (!m.address || !isAddress(m.address) || !m.pt?.address || !isAddress(m.pt.address) || !m.pt.symbol) return []
    if (!(expiry > nowSec + MIN_DAYS_LEFT * 86_400) || apy === undefined || !(apy >= 0 && apy < 1)) return []
    if (!m.accountingAsset?.symbol || !isUsdStable(priced(m.accountingAsset))) return []
    return [
      {
        chainId,
        market: getAddress(m.address),
        pt: getAddress(m.pt.address),
        symbol: m.pt.symbol,
        asset: m.accountingAsset.symbol.replace(/-scaled\d+$/i, ''),
        expiry,
        impliedApy: apy,
        liquidityUsd: m.liquidity?.usd ?? 0,
      },
    ]
  })
}

export const dollarPtsQuery = (chainId: number) => ({
  queryKey: ['pendle-dollar-pts', chainId],
  queryFn: async ({ signal }: { signal?: AbortSignal }) => dollarPts(chainId, await fetchPendleMarkets(chainId, signal)),
  staleTime: 300_000,
  refetchInterval: 600_000,
  retry: 1,
})
