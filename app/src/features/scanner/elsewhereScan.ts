/**
 * D6: the pairs of the protocols the app cannot loop on (Euler, Fluid, Silo, Dolomite, HyperLend, HypurrFi, Kamino),
 * looped on paper at the Scanner's target health factor and measured like its lines (spread, net APY, capacity),
 * then compared protocol by protocol with the best line the app can execute: is an executor (M1 Euler, M6 Fluid,
 * M16 Aave v3 forks) worth building? Pure, tested.
 */
import { loopLeverageAtHf } from '../../domain/math'
import { isCorrelated, isUsdStable, type PricedToken } from '../../domain/pairs'
import type { ApyParts } from '../../domain/apyParts'
import { ELSEWHERE_PROTOCOLS, type ElsewherePair, type ElsewhereProtocol, type ElsewhereToken, type Intrinsic } from '../../protocols/elsewhere'
import { MAX_SCAN_LEVERAGE, MIN_SCAN_LEVERAGE } from './aaveScan'

/** Same slider margin as the Aave lines: 95 % of the leverage the max LTV allows. */
const LTV_MARGIN = 0.95

export type PairKind = 'stable' | 'correlated' | 'other'
export type ElsewhereFlag = 'nativeUnknown' | 'lowCapacity'

export type ElsewhereRow = {
  source: ElsewherePair
  /** « sUSDe / USDC » */
  pair: string
  /** « Euler · Ethereum » */
  place: string
  leverage: number
  healthFactor: number
  /** deposit rate + the token's own yield, unlevered */
  collateralYield: number
  /** borrow rate + the debt token's own yield (a growing debt), unlevered */
  borrowCost: number
  spread: number
  /** bonuses of the whole loop, levered */
  rewardsApy: number
  apy: number
  capacityUsd?: number
  kind: PairKind
  stable: boolean
  correlated: boolean
  parts: ApyParts
  flags: ElsewhereFlag[]
}

const NOT_USD = /EUR|GBP|CHF|JPY|XAU|PAXG|GOLD|BTC|ETH|SOL|AVAX|BNB|POL|MATIC|XPL|MON|HYPE|LINK|AAVE|INJ|XDC/i
const USD_SYMBOL = /USD|DAI|GHO|FRAX|DOLA|CRVUSD|^USDT|^USDC/i
const FAMILIES = ['BTC', 'ETH', 'HYPE', 'SOL', 'EUR', 'AVAX', 'MON', 'BNB', 'INJ']
/** Symbols of yield-bearing tokens (staked, wrapped vault shares, PT): without a known yield their loop is understated. */
const YIELD_BEARING = /^(s|st|wst|lst|ws|k|be|x|syrup|sav|wsr|sr|rs|ez|we|r|os|m)[A-Z]|^PT-|^cbETH$/

const priced = (t: ElsewhereToken): PricedToken | undefined =>
  t.priceUsd && t.priceUsd > 0 ? { price: BigInt(Math.round(t.priceUsd * 1e8)), token: { symbol: t.symbol } } : undefined
const usdBySymbol = (s: string) => USD_SYMBOL.test(s) && !NOT_USD.test(s)
const familyOf = (s: string) => (usdBySymbol(s) ? 'USD' : (FAMILIES.find((f) => s.toUpperCase().includes(f)) ?? s.toUpperCase()))

/** Kind of pair: from the prices when the source gives both, else from DefiLlama's stablecoin flag or the symbols. */
export function kindOf(p: ElsewherePair): { stable: boolean; correlated: boolean; kind: PairKind } {
  const C = priced(p.collateral)
  const D = priced(p.debt)
  const stable = C && D ? isUsdStable(C) && isUsdStable(D) : (p.stable ?? (usdBySymbol(p.collateral.symbol) && usdBySymbol(p.debt.symbol)))
  const correlated = stable || (C && D ? isCorrelated(C, D) : familyOf(p.collateral.symbol) === familyOf(p.debt.symbol))
  return { stable, correlated, kind: stable ? 'stable' : correlated ? 'correlated' : 'other' }
}

/** Yield of a token from Euler's list: same chain and address first, else the same symbol on any chain. */
export function intrinsicLookup(list: Intrinsic[]) {
  const byAddress = new Map<string, number>()
  const bySymbol = new Map<string, number>()
  for (const t of list) {
    if (!(t.apy > 0 && t.apy < 1)) continue
    byAddress.set(`${t.chainId}:${t.address.toLowerCase()}`, t.apy)
    if (t.symbol && !bySymbol.has(t.symbol.toLowerCase())) bySymbol.set(t.symbol.toLowerCase(), t.apy)
  }
  return (t: ElsewhereToken, chainId?: number): number | undefined =>
    (chainId !== undefined && t.address ? byAddress.get(`${chainId}:${t.address.toLowerCase()}`) : undefined) ?? bySymbol.get(t.symbol.toLowerCase())
}

export type ElsewhereOptions = {
  targetHf: number
  /** a token's own yield, when known (intrinsicLookup) */
  native?: (t: ElsewhereToken, chainId?: number) => number | undefined
  lowCapacityUsd?: number
}

/** One row per pair that loops at this health factor, best net APY first. */
export function scanElsewhere(pairs: ElsewherePair[], opts: ElsewhereOptions): ElsewhereRow[] {
  const rows: ElsewhereRow[] = []
  for (const p of pairs) {
    if (!(p.maxLtv > 0 && p.maxLtv < 1) || !(p.liquidationLtv > 0 && p.liquidationLtv < 1)) continue
    const leverage = Math.min(loopLeverageAtHf(p.liquidationLtv, opts.targetHf), (1 / (1 - p.maxLtv)) * LTV_MARGIN, MAX_SCAN_LEVERAGE)
    if (!(leverage >= MIN_SCAN_LEVERAGE)) continue
    const healthFactor = (p.liquidationLtv * leverage) / (leverage - 1)
    const looked = opts.native?.(p.collateral, p.chainId)
    const native = p.native ?? looked ?? 0
    const debtNative = opts.native?.(p.debt, p.chainId) ?? 0
    const collateralYield = p.deposit + native
    const borrowCost = p.borrow + debtNative
    const rewardsApy = p.supplyRewards * leverage + p.borrowRewards * (leverage - 1)
    const apy = collateralYield * leverage - borrowCost * (leverage - 1) + rewardsApy
    const capacityUsd = p.liquidityUsd !== undefined ? p.liquidityUsd / (leverage - 1) : undefined
    const k = kindOf(p)
    const flags: ElsewhereFlag[] = []
    if (p.native === undefined && looked === undefined && YIELD_BEARING.test(p.collateral.symbol) && k.correlated) flags.push('nativeUnknown')
    if (opts.lowCapacityUsd !== undefined && capacityUsd !== undefined && capacityUsd < opts.lowCapacityUsd) flags.push('lowCapacity')
    rows.push({
      source: p,
      pair: `${p.collateral.symbol} / ${p.debt.symbol}`,
      place: `${p.protocol} · ${p.network}`,
      leverage,
      healthFactor,
      collateralYield,
      borrowCost,
      spread: collateralYield - borrowCost,
      rewardsApy,
      apy,
      capacityUsd,
      ...k,
      parts: { leverage, deposit: p.deposit, native, borrow: p.borrow, debtNative, rewards: rewardsApy },
      flags,
    })
  }
  return rows.sort((a, b) => b.apy - a.apy)
}

/** The best line the app can execute, by kind of pair (from the Scanner's table). */
export type Here = Partial<Record<PairKind, { apy: number; pair: string; place: string }>>

/** A line beats the app when it earns this much more than the best executable line of its kind… */
export const BEAT_MARGIN = 0.01
/** …and can take at least this much capital. */
export const BEAT_CAPACITY_USD = 100_000

/** The executor each protocol would need (items of the proposals doc). */
export const EXECUTOR_ITEM: Partial<Record<ElsewhereProtocol, string>> = { Euler: 'M1', Fluid: 'M6', HyperLend: 'M16', HypurrFi: 'M16' }

export type Verdict = {
  protocol: ElsewhereProtocol
  networks: string[]
  pairs: number
  best?: ElsewhereRow
  /** best APY minus the best executable line of the same kind */
  lead?: number
  /** lines beating the app (margin and capacity above), their capital */
  beat: number
  beatCapacityUsd: number
  level: 'worth' | 'watch' | 'no' | 'unknown'
  item?: string
}

/** How much more a line earns than the app's best of its kind; undefined when the app shows none of that kind. */
export const leadOver = (r: ElsewhereRow, here: Here) => (here[r.kind] ? r.apy - here[r.kind]!.apy : undefined)

/** One verdict per protocol, in the order of ELSEWHERE_PROTOCOLS: worth it from 3 lines that beat the app, watch from 1. */
export function verdicts(rows: ElsewhereRow[], here: Here): Verdict[] {
  const anyHere = Object.values(here).some(Boolean)
  return ELSEWHERE_PROTOCOLS.map((protocol) => {
    const own = rows.filter((r) => r.source.protocol === protocol)
    // the best line that takes real capital (a tiny vault can show any rate), else the best at all
    const best = own.find((r) => (r.capacityUsd ?? 0) >= BEAT_CAPACITY_USD) ?? own[0]
    const beating = own.filter((r) => {
      const lead = leadOver(r, here)
      return lead !== undefined && lead >= BEAT_MARGIN && (r.capacityUsd ?? 0) >= BEAT_CAPACITY_USD
    })
    const level: Verdict['level'] = !anyHere || own.length === 0 ? 'unknown' : beating.length >= 3 ? 'worth' : beating.length > 0 ? 'watch' : 'no'
    return {
      protocol,
      networks: [...new Set(own.map((r) => r.source.network))],
      pairs: own.length,
      best,
      lead: best && leadOver(best, here),
      beat: beating.length,
      beatCapacityUsd: beating.reduce((s, r) => s + (r.capacityUsd ?? 0), 0),
      level,
      item: EXECUTOR_ITEM[protocol],
    }
  })
}

/** D6: the best line of each kind among the Scanner's lines that open in the Boucle and take real capital (BEAT_CAPACITY_USD). */
export function bestHere(
  lines: { apy: number; pair: string; place: string; stable: boolean; correlated: boolean; capacityUsd: number; open?: () => void }[],
): Here {
  const here: Here = {}
  for (const l of lines) {
    if (!l.open || l.capacityUsd < BEAT_CAPACITY_USD) continue
    const kind: PairKind = l.stable ? 'stable' : l.correlated ? 'correlated' : 'other'
    if (!here[kind] || l.apy > here[kind]!.apy) here[kind] = { apy: l.apy, pair: l.pair, place: l.place }
  }
  return here
}
