/**
 * Morpho Midnight (fixed rate, fixed term, live since July 2026): the best fixed rates of its order books, read from
 * Morpho's REST API (`/v0/midnight/books`, CORS open, through the shared queue of api.ts). Read-only (A19, Taux page):
 * the app neither lends nor borrows on Midnight.
 *
 * A book is a market (loan token, maturity, a set of collaterals) where offers trade « units »: each unit is repaid
 * 1 loan token at maturity, so a price p (WAD) is a fixed yield of (1 / p)^(year / time left) − 1. Bids are makers who
 * lend (they buy units): the highest bid is the rate a borrower gets. Asks are makers who borrow (they sell units): the
 * lowest ask is the rate a lender gets. The same offer can sit in several books (multi-market offers), so the books of
 * one loan token and maturity are merged: best price across them, and its size counted once (the largest), not added.
 */
import { getAddress, isAddress, type Address } from 'viem'
import { morphoGet } from './api'
import { llamaQuotes, tokenKey } from '../../services/yield/copies'

const YEAR = 365 * 86_400
const WAD = 10n ** 18n
/** books maturing sooner are left out: a few hours to go turn a price tick into a meaningless yearly rate */
export const MIN_DAYS_LEFT = 1
const PAGE = 20
/** pages read per side; on 16 Dec 2026, 168 of 2,634 live books held offers (9 pages a side at most) */
const MAX_PAGES = 15

type Level = { price: string; assets: string }
/** A book as the API lists it, with its top 3 levels a side. */
export type MidnightBook = { market_id: string; chain_id: number; loan_token: string; maturity: number; asks: Level[]; bids: Level[] }

/** Fixed yield of a unit bought at `price` (WAD) and repaid 1 at `maturity`; undefined when it cannot be one. */
export function midnightApy(price: bigint, maturity: number, nowSec: number): number | undefined {
  const left = maturity - nowSec
  if (price <= 0n || price > WAD || left < MIN_DAYS_LEFT * 86_400) return undefined
  const apy = Math.expm1(Math.log(1e18 / Number(price)) * (YEAR / left))
  return Number.isFinite(apy) ? apy : undefined
}

/** One side's best level across the books of a loan token and maturity. */
export type MidnightSide = { apy: number; price: bigint; /** loan token units, smallest unit */ assets: bigint }

/** The best fixed rates of one loan token at one maturity on one chain. */
export type MidnightRate = {
  chainId: number
  loanToken: Address
  /** unix seconds */
  maturity: number
  /** a lender takes the lowest ask */
  lend?: MidnightSide
  /** a borrower takes the highest bid */
  borrow?: MidnightSide
  /** books merged, one per set of collaterals */
  books: number
}

/** Best levels of each loan token and maturity; books maturing within MIN_DAYS_LEFT and empty books are left out. */
export function bestMidnightRates(books: MidnightBook[], nowSec = Date.now() / 1000): MidnightRate[] {
  const out = new Map<string, MidnightRate>()
  const ids = new Set<string>()
  for (const b of books) {
    if (ids.has(`${b.chain_id}:${b.market_id}`) || !isAddress(b.loan_token)) continue
    ids.add(`${b.chain_id}:${b.market_id}`)
    const side = (levels: Level[], better: (a: bigint, b: bigint) => boolean): MidnightSide | undefined => {
      let best: MidnightSide | undefined
      for (const l of levels) {
        const price = BigInt(l.price)
        const apy = midnightApy(price, b.maturity, nowSec)
        if (apy === undefined) continue
        if (!best || better(price, best.price)) best = { apy, price, assets: BigInt(l.assets) }
        else if (price === best.price && BigInt(l.assets) > best.assets) best.assets = BigInt(l.assets)
      }
      return best
    }
    const lend = side(b.asks, (a, x) => a < x)
    const borrow = side(b.bids, (a, x) => a > x)
    if (!lend && !borrow) continue
    const key = `${b.chain_id}:${b.loan_token.toLowerCase()}:${b.maturity}`
    const was = out.get(key) ?? { chainId: b.chain_id, loanToken: getAddress(b.loan_token), maturity: b.maturity, books: 0 }
    out.set(key, {
      ...was,
      lend: merge(was.lend, lend, (a, x) => a < x),
      borrow: merge(was.borrow, borrow, (a, x) => a > x),
      books: was.books + 1,
    })
  }
  return [...out.values()].sort((a, b) => a.chainId - b.chainId || a.maturity - b.maturity)
}

/** the better of two levels; at the same price the larger size, not the sum (an offer shows in each of its books) */
function merge(a: MidnightSide | undefined, b: MidnightSide | undefined, better: (a: bigint, b: bigint) => boolean): MidnightSide | undefined {
  if (!a || !b) return a ?? b
  if (a.price === b.price) return a.assets >= b.assets ? a : b
  return better(a.price, b.price) ? a : b
}

/**
 * Every live book with offers on one side: the API sorts by that side's top price, empty sides last, so pages are read
 * until a book without offers on that side shows up.
 */
async function booksWith(side: 'asks' | 'bids', nowSec: number, signal?: AbortSignal): Promise<MidnightBook[]> {
  const out: MidnightBook[] = []
  let cursor: string | undefined
  for (let page = 0; page < MAX_PAGES; page++) {
    const body = await morphoGet<{ data: MidnightBook[]; cursor?: string | null }>(
      '/v0/midnight/books',
      { limit: PAGE, sort: side === 'asks' ? '-ask' : '-bid', maturity_gte: Math.floor(nowSec), cursor },
      signal,
    )
    const full = body.data.filter((b) => b[side].length > 0)
    out.push(...full)
    if (full.length < body.data.length || !body.cursor) break
    cursor = body.cursor
  }
  return out
}

/** A loan token's symbol, decimals and USD price (DefiLlama). */
export type MidnightToken = { symbol: string; decimals: number; usd: number }

/** The best fixed rates of every chain, with what DefiLlama knows of each loan token (tokens it does not know are left out). */
export async function fetchMidnightRates(signal?: AbortSignal): Promise<{ rates: MidnightRate[]; tokens: Map<string, MidnightToken> }> {
  const now = Date.now() / 1000
  const [asks, bids] = await Promise.all([booksWith('asks', now, signal), booksWith('bids', now, signal)])
  const rates = bestMidnightRates([...asks, ...bids], now)
  const quotes = await llamaQuotes(
    [...new Map(rates.map((r) => [tokenKey({ chainId: r.chainId, address: r.loanToken }), r])).values()].map((r) => ({
      chainId: r.chainId,
      address: r.loanToken,
    })),
  )
  const tokens = new Map<string, MidnightToken>()
  for (const [k, q] of quotes) if (q.decimals !== undefined) tokens.set(k, { symbol: q.symbol, decimals: q.decimals, usd: q.price })
  return { rates: rates.filter((r) => tokens.has(tokenKey({ chainId: r.chainId, address: r.loanToken }))), tokens }
}

export const midnightRatesQuery = () => ({
  queryKey: ['midnight-rates'],
  queryFn: ({ signal }: { signal?: AbortSignal }) => fetchMidnightRates(signal),
  staleTime: 120_000,
  refetchInterval: 300_000,
  retry: 1,
})

/** Morpho's app page of Midnight's fixed-rate markets. */
export const MIDNIGHT_APP_URL = 'https://markets.morpho.org/fixed'
