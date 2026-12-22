/**
 * A20: the USD stables the app reads, gathered from the Aave snapshots and the Morpho market lists the Scanner
 * already loads (same queries, same cache), one entry per stable: its sheet, where it is listed, the tokens to
 * price. A PT counts for its underlying. Pure, tested.
 */
import type { Address } from 'viem'
import { isUsdStable } from '../../domain/pairs'
import { gradeOf, isPt, ptBase, sheetOf, stableKey, type Grade, type StableSheet } from '../../domain/stableRisk'
import type { Snapshot } from '../../protocols/aave/snapshot'
import type { MorphoMarket } from '../../protocols/morpho/markets'
import type { TokenRef } from '../../services/yield/copies'

/** A Morpho market under this size (supplied, USD) says nothing about a stable: tests and empty markets */
export const MORPHO_MIN_USD = 100_000

export type AavePlace = { marketId: string; place: string; chainId: number; pool: Address; asset: Address; symbol: string; collateral: boolean }
export type MorphoPlace = { chainId: number; network: string; id: string; oracle: Address; symbol: string; collateral: boolean; sizeUsd: number }

export type StableEntry = {
  key: string
  sheet?: StableSheet
  grade: Grade
  /** every spelling read (USDT0 and USD₮0, PTs) */
  symbols: string[]
  aave: AavePlace[]
  morpho: MorphoPlace[]
  /** the token to price for its history: on Ethereum when listed there, else the first read; none for a PT alone */
  history?: TokenRef
  /** where it is read, Aave and Morpho together, for the sort by presence */
  places: number
}

type Acc = { symbols: Set<string>; aave: AavePlace[]; morpho: MorphoPlace[]; tokens: TokenRef[] }

const priced = (symbol: string, usd: number) => ({ token: { symbol }, price: BigInt(Math.round(usd * 1e8)) })

export function collectStables(
  aave: { snapshot: Snapshot; place: string }[],
  morpho: { chainId: number; network: string; markets: MorphoMarket[] }[],
): StableEntry[] {
  const acc = new Map<string, Acc>()
  const get = (symbol: string) => {
    const key = stableKey(symbol)
    let a = acc.get(key)
    if (!a) acc.set(key, (a = { symbols: new Set(), aave: [], morpho: [], tokens: [] }))
    a.symbols.add(symbol)
    return a
  }
  for (const { snapshot, place } of aave) {
    const m = snapshot.market
    // a reserve that can be supplied as collateral, or borrowed: frozen and paused ones are on their way out
    for (const r of snapshot.reserves) {
      if (!r.config.active || r.config.frozen || r.config.paused || !isUsdStable(r)) continue
      const a = get(r.token.symbol)
      a.aave.push({
        marketId: m.id,
        place,
        chainId: m.chain.id,
        pool: m.pool,
        asset: r.token.address,
        symbol: r.token.symbol,
        collateral: r.config.liquidationThresholdBps > 0,
      })
      if (!isPt(r.token.symbol)) a.tokens.push({ chainId: m.chain.id, address: r.token.address })
    }
  }
  for (const { chainId, network, markets } of morpho) {
    for (const m of markets) {
      const sizeUsd = m.borrowUsd + m.liquidityUsd
      if (!m.listed || sizeUsd < MORPHO_MIN_USD) continue
      const C = priced(m.collateral.symbol, m.collateralUsd)
      const L = priced(m.loan.symbol, m.loanUsd)
      if (!isUsdStable(C) || !isUsdStable(L)) continue
      for (const [t, collateral] of [
        [m.collateral, true],
        [m.loan, false],
      ] as const) {
        const a = get(t.symbol)
        a.morpho.push({ chainId, network, id: m.id, oracle: m.params.oracle, symbol: t.symbol, collateral, sizeUsd })
        if (!isPt(t.symbol)) a.tokens.push({ chainId, address: t.address })
      }
    }
  }
  return [...acc].map(([key, a]) => {
    const sheet = sheetOf(key)
    const history = a.tokens.find((t) => t.chainId === 1) ?? a.tokens[0]
    const morphoMarkets = new Set(a.morpho.map((p) => `${p.chainId}:${p.id}`)).size
    return {
      key,
      sheet,
      grade: gradeOf(sheet).grade,
      symbols: [...a.symbols].sort(),
      aave: a.aave,
      morpho: a.morpho,
      history,
      places: a.aave.length + morphoMarkets,
    }
  })
}

const GRADE_ORDER: Record<Grade, number> = { A: 0, B: 1, C: 2, D: 3 }

/** Sheets first, by grade then presence; stables without one after, by presence. */
export const sortStables = (list: StableEntry[]) =>
  [...list].sort(
    (a, b) => Number(!a.sheet) - Number(!b.sheet) || GRADE_ORDER[a.grade] - GRADE_ORDER[b.grade] || b.places - a.places || a.key.localeCompare(b.key),
  )

/** The spellings worth showing beside the name: other symbols than the key, PTs grouped as « PT ×N ». */
export function otherSpellings(e: StableEntry): string[] {
  const pts = e.symbols.filter(isPt)
  const plain = e.symbols.filter((s) => !isPt(s) && s !== e.key && ptBase(s) !== e.key)
  return [...plain, ...(pts.length ? [`PT ×${pts.length}`] : [])]
}
