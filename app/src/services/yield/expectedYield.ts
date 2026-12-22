/**
 * A16 « Rendement attendu » : what Pendle's market expects a yield-bearing token (sUSDe, wstETH, reUSD…) to earn until
 * its maturity. A Pendle market splits the token into a PT (fixed) and a YT (floating); the PT's implied APY is the
 * yield the market prices for the token over the term, so it moves before the token's own (past) yield does: an implied
 * APY under the current yield says the market expects the token to earn less.
 *
 * Read from Pendle's API (markets of every chain Pendle covers, cached 30 min), matched to a Scanner line by the
 * token's address on its chain, else by its symbol on another chain (a bridged copy). Pure parts are tested.
 */
import { isAddress, type Address } from 'viem'
import { PENDLE_ROUTER_STATIC } from '../../config'
import type { ApyParts } from '../../domain/apyParts'

const PENDLE_API = 'https://api-v2.pendle.finance/core'
const TTL_MS = 30 * 60_000
/** A market closer to its maturity than this says little about the coming months: a longer one is preferred. */
const MIN_TERM_S = 14 * 86_400
/** Under this pool the implied rate moves with each trade: a deeper market is preferred. */
const MIN_LIQUIDITY_USD = 100_000

/** What Pendle's API says of one market (the fields read here). */
export type PendleMarket = {
  address?: string
  expiry?: string
  underlyingAsset?: { address?: string; symbol?: string }
  impliedApy?: number
  underlyingInterestApy?: number
  liquidity?: { usd?: number }
}

/** The market's view of one token. */
export type ExpectedYield = {
  /** the PT's implied APY: the yield the market expects for the token until `expiry`, fraction */
  apy: number
  /** the token's recent interest yield as Pendle measures it (0 when Pendle counts none) */
  interest: number
  /** maturity of the market, unix seconds */
  expiry: number
  chainId: number
  market: Address
  symbol: string
  liquidityUsd: number
}

/** `chainId:address` (lower case) of the underlying → the market chosen for it. */
export type ExpectedYields = Map<string, ExpectedYield>

const key = (chainId: number, address: string) => `${chainId}:${address.toLowerCase()}`
const sane = (x: number | undefined): x is number => x !== undefined && Number.isFinite(x) && x > 0 && x < 1

/** Which of two markets of a token speaks for it: deep enough, then long enough, then the deepest. */
function better(a: ExpectedYield, b: ExpectedYield, nowSec: number): boolean {
  const rank = (m: ExpectedYield) => (m.liquidityUsd >= MIN_LIQUIDITY_USD ? 2 : 0) + (m.expiry - nowSec >= MIN_TERM_S ? 1 : 0)
  return rank(a) !== rank(b) ? rank(a) > rank(b) : a.liquidityUsd > b.liquidityUsd
}

/** Live markets of one chain → one market per underlying token. */
export function parseExpectedYields(chainId: number, markets: PendleMarket[], nowSec = Date.now() / 1000): ExpectedYields {
  const out: ExpectedYields = new Map()
  for (const m of markets) {
    const a = m.underlyingAsset?.address
    const expiry = m.expiry ? Date.parse(m.expiry) / 1000 : NaN
    if (!a || !isAddress(a) || !m.address || !isAddress(m.address) || !sane(m.impliedApy) || !(expiry > nowSec)) continue
    const e: ExpectedYield = {
      apy: m.impliedApy,
      interest: sane(m.underlyingInterestApy) ? m.underlyingInterestApy : 0,
      expiry,
      chainId,
      market: m.address as Address,
      symbol: m.underlyingAsset?.symbol ?? '',
      liquidityUsd: m.liquidity?.usd ?? 0,
    }
    const k = key(chainId, a)
    const had = out.get(k)
    if (!had || better(e, had, nowSec)) out.set(k, e)
  }
  return out
}

/**
 * The market of a token: on its own chain by address, else a market on another chain whose underlying has the same
 * symbol (a bridged copy, the deepest one). None for a PT (already fixed) or a token that earns nothing by itself
 * (USDe, USDat: their implied APY prices points, not the token): Pendle must count interest, or the app a yield.
 */
export function expectedFor(
  all: ExpectedYields,
  token: { chainId: number; address: string; symbol: string },
  currentApy: number,
  nowSec = Date.now() / 1000,
): ExpectedYield | undefined {
  if (/^PT[\s-]/i.test(token.symbol)) return undefined
  const earns = (e: ExpectedYield) => e.interest > 0 || currentApy > 0
  const own = all.get(key(token.chainId, token.address))
  if (own) return earns(own) ? own : undefined
  const sym = token.symbol.toLowerCase()
  let best: ExpectedYield | undefined
  for (const e of all.values()) if (e.symbol.toLowerCase() === sym && earns(e) && (!best || better(e, best, nowSec))) best = e
  return best
}

/**
 * What the net APY of a loop becomes with the expected yields in place of the current ones: the collateral token's
 * at the leverage, a yield-bearing debt token's (Aave) at leverage − 1. Undefined when neither leg has a market.
 */
export function expectedShift(parts: ApyParts, collateral?: ExpectedYield, debt?: ExpectedYield): number | undefined {
  if (parts.nativeFixed) collateral = undefined
  if (!parts.debtNative) debt = undefined
  if (!collateral && !debt) return undefined
  const L = parts.leverage
  return (collateral ? (collateral.apy - parts.native) * L : 0) - (debt ? (debt.apy - (parts.debtNative ?? 0)) * (L - 1) : 0)
}

// ---------------------------------------------------------------------------------------------------------------------

const cache = new Map<number, { at: number; value: Promise<PendleMarket[]> }>()

/** Live markets of a chain from Pendle's API (all pages), cached; a failure is an empty list. Shared with tokenYield.ts. */
export function readPendleMarkets(chainId: number): Promise<PendleMarket[]> {
  const hit = cache.get(chainId)
  if (hit && Date.now() - hit.at < TTL_MS) return hit.value
  const value = (async () => {
    const markets: PendleMarket[] = []
    for (let skip = 0; skip < 1_000; skip += 100) {
      const res = await fetch(`${PENDLE_API}/v1/${chainId}/markets?is_expired=false&limit=100&skip=${skip}`, { signal: AbortSignal.timeout(8_000) })
      if (!res.ok) break
      const body = (await res.json()) as { total?: number; results?: PendleMarket[] }
      markets.push(...(body.results ?? []))
      if (!body.results?.length || markets.length >= (body.total ?? 0)) break
    }
    return markets
  })().catch(() => {
    // not kept: the next read tries again
    cache.delete(chainId)
    return [] as PendleMarket[]
  })
  cache.set(chainId, { at: Date.now(), value })
  return value
}

/** Every chain Pendle covers in the app, merged; throws when none answered. */
export async function readExpectedYields(): Promise<ExpectedYields> {
  const chains = Object.keys(PENDLE_ROUTER_STATIC).map(Number)
  const lists = await Promise.all(chains.map(async (c) => parseExpectedYields(c, await readPendleMarkets(c))))
  const all = new Map(lists.flatMap((m) => [...m]))
  // Pendle always lists markets on Ethereum: nothing at all is an API that did not answer, retried by the query
  if (all.size === 0) throw new Error('API Pendle muette')
  return all
}

export const expectedYieldsQuery = () => ({ queryKey: ['pendleExpected'], queryFn: readExpectedYields, staleTime: TTL_MS })
