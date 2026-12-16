/**
 * Morpho Midnight (fixed rate, fixed term, live since July 2026): the best fixed rates of its order books, read from
 * Morpho's REST API (`/v0/midnight/books`, CORS open, through the shared queue of api.ts). Read-only (A19, Taux page):
 * the app neither lends nor borrows on Midnight.
 *
 * A book is a market (loan token, maturity, a set of collaterals) where offers trade « units »: each unit is repaid
 * 1 loan token at maturity, so a price p (WAD) is a fixed yield of (1 / p)^(year / time left) − 1. Bids are makers who
 * lend (they buy units): the highest bid is the rate a borrower gets. Asks are makers who borrow, or lenders leaving
 * early (they sell units): the lowest ask is the rate a lender gets. Each book has its own collaterals, which carry the
 * risk, so a level keeps those of its book. The same offer can sit in several books (multi-market offers): the books of
 * one loan token and maturity are merged and such an offer kept once.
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
type Collateral = { token: string }
/** A book as the API lists it, with its top 3 levels a side. */
export type MidnightBook = {
  market_id: string
  chain_id: number
  loan_token: string
  maturity: number
  collaterals: Collateral[]
  asks: Level[]
  bids: Level[]
}

/** Fixed yield of a unit bought at `price` (WAD) and repaid 1 at `maturity`; undefined when it cannot be one. */
export function midnightApy(price: bigint, maturity: number, nowSec: number): number | undefined {
  const left = maturity - nowSec
  if (price <= 0n || price > WAD || left < MIN_DAYS_LEFT * 86_400) return undefined
  const apy = Math.expm1(Math.log(1e18 / Number(price)) * (YEAR / left))
  return Number.isFinite(apy) ? apy : undefined
}

/** An offer level: its fixed yield, size, and what borrowers post in its book (the lender's risk, the borrower's cost). */
export type MidnightLevel = {
  apy: number
  price: bigint
  /** loan token units, smallest unit */
  assets: bigint
  /** collateral tokens of the book it was read in */
  collaterals: Address[]
}

/** The offers of one loan token at one maturity on one chain, best first on each side. */
export type MidnightRate = {
  chainId: number
  loanToken: Address
  /** unix seconds */
  maturity: number
  /** asks, lowest price (highest yield) first: what a lender takes */
  lend: MidnightLevel[]
  /** bids, highest price (lowest yield) first: what a borrower takes */
  borrow: MidnightLevel[]
  /** books merged, one per set of collaterals */
  books: number
}

/**
 * The levels of each loan token and maturity, best first a side. An offer listed in several books (same price and
 * size) is kept once, with the collaterals of the first book. Books maturing within MIN_DAYS_LEFT, unreadable or
 * empty books are left out.
 */
export function midnightRates(books: MidnightBook[], nowSec = Date.now() / 1000): MidnightRate[] {
  const out = new Map<string, MidnightRate>()
  const ids = new Set<string>()
  for (const b of books) {
    if (ids.has(`${b.chain_id}:${b.market_id}`) || !isAddress(b.loan_token)) continue
    ids.add(`${b.chain_id}:${b.market_id}`)
    const collaterals = b.collaterals.flatMap((c) => (isAddress(c.token) ? [getAddress(c.token)] : []))
    const levels = (side: Level[]) =>
      side.flatMap((l) => {
        const price = BigInt(l.price)
        const apy = midnightApy(price, b.maturity, nowSec)
        return apy === undefined ? [] : [{ apy, price, assets: BigInt(l.assets), collaterals }]
      })
    const lend = levels(b.asks)
    const borrow = levels(b.bids)
    if (lend.length === 0 && borrow.length === 0) continue
    const key = `${b.chain_id}:${b.loan_token.toLowerCase()}:${b.maturity}`
    const was = out.get(key) ?? { chainId: b.chain_id, loanToken: getAddress(b.loan_token), maturity: b.maturity, lend: [], borrow: [], books: 0 }
    out.set(key, { ...was, lend: [...was.lend, ...lend], borrow: [...was.borrow, ...borrow], books: was.books + 1 })
  }
  const unique = (ls: MidnightLevel[]) => ls.filter((l, i) => ls.findIndex((x) => x.price === l.price && x.assets === l.assets) === i)
  return [...out.values()]
    .map((r) => ({
      ...r,
      lend: unique(r.lend).sort((a, b) => (a.price < b.price ? -1 : a.price > b.price ? 1 : 0)),
      borrow: unique(r.borrow).sort((a, b) => (a.price > b.price ? -1 : a.price < b.price ? 1 : 0)),
    }))
    .sort((a, b) => a.chainId - b.chainId || a.maturity - b.maturity)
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

/** A token's symbol, decimals and USD price (DefiLlama). */
export type MidnightToken = { symbol: string; decimals: number; usd: number }

/**
 * The offers of every chain, with what DefiLlama knows of their loan and collateral tokens by `chainId:address`; rates
 * of a loan token it does not price are left out (no size in dollars), unknown collaterals are shown by address.
 */
export async function fetchMidnightRates(signal?: AbortSignal): Promise<{ rates: MidnightRate[]; tokens: Map<string, MidnightToken> }> {
  const now = Date.now() / 1000
  const [asks, bids] = await Promise.all([booksWith('asks', now, signal), booksWith('bids', now, signal)])
  const rates = midnightRates([...asks, ...bids], now)
  const refs = rates.flatMap((r) =>
    [r.loanToken, ...[...r.lend, ...r.borrow].flatMap((l) => l.collaterals)].map((address) => ({ chainId: r.chainId, address })),
  )
  const quotes = await llamaQuotes([...new Map(refs.map((t) => [tokenKey(t), t])).values()])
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
