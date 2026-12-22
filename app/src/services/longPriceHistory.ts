/**
 * Daily prices of one token over years from DefiLlama (coins.llama.fi/chart, CORS open, no key), for the optimal
 * leverage (A15). DefiLlama answers at most 500 points per request: the span is read in chunks of a year, from its
 * start. A token DefiLlama does not price gives an empty list.
 */
import { LLAMA_CHAIN } from '../config'
import type { PricePoint } from '../domain/riskSignals'
import type { TokenRef } from './yield/copies'

const CHUNK_DAYS = 365

export async function fetchDailyPrices(token: TokenRef, days: number, signal?: AbortSignal, now = Date.now()): Promise<PricePoint[]> {
  const chain = LLAMA_CHAIN[token.chainId]
  if (!chain) return []
  const id = `${chain}:${token.address.toLowerCase()}`
  const first = Math.floor(now / 1000) - days * 86_400
  const starts = Array.from({ length: Math.ceil(days / CHUNK_DAYS) }, (_, i) => first + i * CHUNK_DAYS * 86_400)
  const chunks = await Promise.all(
    starts.map(async (start) => {
      const res = await fetch(`https://coins.llama.fi/chart/${id}?start=${start}&span=${CHUNK_DAYS}&period=1d`, { signal })
      if (!res.ok) throw new Error(`DefiLlama ${res.status}`)
      const body = (await res.json()) as { coins?: Record<string, { prices?: PricePoint[] }> }
      return body.coins?.[id]?.prices ?? []
    }),
  )
  // chunks touch at their ends: one point per timestamp, in order
  const byTime = new Map(chunks.flat().map((p) => [p.timestamp, p]))
  return [...byTime.values()].sort((a, b) => a.timestamp - b.timestamp)
}

export const dailyPricesQuery = (tokens: TokenRef[], days: number) => ({
  queryKey: ['daily-prices', days, tokens.map((t) => `${t.chainId}:${t.address.toLowerCase()}`)],
  queryFn: ({ signal }: { signal?: AbortSignal }) => Promise.all(tokens.map((t) => fetchDailyPrices(t, days, signal))),
  enabled: tokens.length > 0,
  staleTime: 6 * 3600_000,
  retry: 1,
})
