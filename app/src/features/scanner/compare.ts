/**
 * A7: the Scanner's comparator. Two or three pairs side by side (APY, overlaid 30-day histories, risks, capacity, entry
 * cost). Pure helpers: the choice kept in this browser, the table's figures and which column is best on each row,
 * the series aligned on the same days for the overlaid chart.
 */
import type { PairKind } from '../../domain/slippage'
import { stabilityStats, type RatePoint } from '../../domain/apyHistory'
import { estimatedRoundTripUsd, gainPerYearUsd, paybackDays } from './sizing'

/** at most this many pairs side by side: a fourth column no longer fits a phone */
export const MAX_COMPARED = 3
/** entry cost and payback shown for this capital when the Scanner has no amount */
export const COMPARE_DEFAULT_USD = 10_000
/** letters that name the compared pairs, in the chart and the table */
export const COMPARE_LETTERS = ['A', 'B', 'C'] as const

/** A compared pair, as kept in this browser: the Scanner group (pair, network, protocol) and what to show while it is read. */
export type Compared = { group: string; pair: string; place: string }

const KEY = 'auto-loop.compare'

export function cleanCompared(raw: unknown): Compared[] {
  if (!Array.isArray(raw)) return []
  const out: Compared[] = []
  for (const x of raw) {
    if (!x || typeof x !== 'object') continue
    const { group, pair, place } = x as Record<string, unknown>
    if (typeof group !== 'string' || typeof pair !== 'string' || typeof place !== 'string') continue
    if (out.some((c) => c.group === group)) continue
    out.push({ group, pair, place })
    if (out.length === MAX_COMPARED) break
  }
  return out
}

export function loadCompared(): Compared[] {
  try {
    return cleanCompared(JSON.parse(localStorage.getItem(KEY) ?? 'null'))
  } catch {
    return []
  }
}

export function saveCompared(list: Compared[]) {
  try {
    localStorage.setItem(KEY, JSON.stringify(list))
  } catch {
    // private browsing: the choice lasts for the page only
  }
}

/** adds the pair, or removes it when already chosen; a fourth one is refused (the list comes back unchanged) */
export function toggleCompared(list: Compared[], item: Compared): Compared[] {
  if (list.some((c) => c.group === item.group)) return list.filter((c) => c.group !== item.group)
  return list.length >= MAX_COMPARED ? list : [...list, item]
}

/** What the comparator needs of a Scanner line. */
export type CompareInput = {
  apy: number
  apyAfterRewards: number
  rewardsEnd?: number
  rewardsApy: number
  spread: number
  leverage: number
  capacityUsd: number
  kind: PairKind
  /** 30-day net APY at the line's leverage (J3); absent without history */
  points?: RatePoint[]
  /** largest fall of the collateral / debt price ratio over 90 days; absent while read or unpriced */
  drawdown?: number
}

export type CompareFigures = {
  apy: number
  /** the APY once the dated Merkl bonuses are over; equals `apy` without a dated bonus */
  apyAfter: number
  average?: number
  deviation?: number
  minApy?: number
  rewardsApy: number
  spread: number
  leverage: number
  capacityUsd: number
  /** the capital fits under the capacity */
  fits: boolean
  gainUsd: number
  entryCostUsd: number
  paybackDays?: number
  drawdown?: number
}

export function compareFigures(l: CompareInput, equityUsd: number): CompareFigures {
  const st = l.points ? stabilityStats(l.points) : undefined
  const cost = estimatedRoundTripUsd(l.kind, l.leverage, equityUsd)
  return {
    apy: l.apy,
    apyAfter: l.rewardsEnd !== undefined ? l.apyAfterRewards : l.apy,
    average: st?.average,
    deviation: st?.deviation,
    minApy: l.points?.length ? Math.min(...l.points.map((p) => p.v)) : undefined,
    rewardsApy: l.rewardsApy,
    spread: l.spread,
    leverage: l.leverage,
    capacityUsd: l.capacityUsd,
    fits: l.capacityUsd >= equityUsd,
    gainUsd: gainPerYearUsd(l.apy, equityUsd),
    entryCostUsd: cost,
    paybackDays: paybackDays(cost, l.apy, equityUsd),
    drawdown: l.drawdown,
  }
}

/**
 * Columns holding the best value of a row (several on a tie), none when fewer than two columns have one or they all
 * tie. `high`: the larger wins (APY, capacity), else the smaller (cost, deviation, drawdown).
 */
export function bestIndexes(values: (number | undefined)[], high: boolean): number[] {
  const known = values.flatMap((v, i) => (v === undefined || !Number.isFinite(v) ? [] : [{ v, i }]))
  if (known.length < 2) return []
  const best = high ? Math.max(...known.map((k) => k.v)) : Math.min(...known.map((k) => k.v))
  const winners = known.filter((k) => Math.abs(k.v - best) < 1e-9).map((k) => k.i)
  return winners.length === known.length ? [] : winners
}

/** The overlaid chart's days: every day some series has, each series' value that day (undefined where it has none). */
export function alignSeries(series: (RatePoint[] | undefined)[]): { t: number; v: (number | undefined)[] }[] {
  const days = [...new Set(series.flatMap((s) => (s ?? []).map((p) => p.t)))].sort((a, b) => a - b)
  const maps = series.map((s) => new Map((s ?? []).map((p) => [p.t, p.v])))
  return days.map((t) => ({ t, v: maps.map((m) => m.get(t)) }))
}
