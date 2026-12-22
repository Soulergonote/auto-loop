/**
 * A21 « Entrer sur une décote »: a collateral the market sells under its oracle price (a yield-bearing stable at
 * 0.997, a vault share stuck behind a redemption queue) is bought cheap by the loop. Aave values it at the oracle, and
 * once the market is back at par the position holds more than it paid for: a one-off gain on top of the carry.
 *
 * - entryDiscount: the gap today (DefiLlama market price against the oracle) and what it brings back on the capital;
 * - pastRecoveries: how long the past gaps of that depth took to close, from the pair's price ratio over 90 days.
 */
/** under this the gap is noise (DefiLlama against an oracle a few minutes apart) */
export const MIN_DISCOUNT = 0.002
/** over this the gap reads as a depeg: a risk before an opportunity */
export const DEEP_DISCOUNT = 0.02
/** a past gap counts as closed once back under this fraction of its depth */
const CLOSED_AT = 0.25

export type EntryDiscount = {
  /** how far under the oracle the market prices the collateral, fraction (0.004 = 0.4 %) */
  discount: number
  /** what one unit bought at the market is worth at par, minus one: d / (1 − d) */
  upside: number
  /** gain on the capital when the market is back at par: the loop buys `leverage` times the capital */
  gain: number
  /** the same when the capital is collateral already held: only the borrowed part is bought */
  gainHeld: number
}

/**
 * The entry discount of a pair looped at `leverage`, prices as collateral per debt unit; undefined when there is none
 * worth showing (market at or above the oracle, or within the noise).
 */
export function entryDiscount(oracleRatio: number | undefined, marketRatio: number | undefined, leverage: number): EntryDiscount | undefined {
  if (!oracleRatio || !marketRatio || oracleRatio <= 0 || marketRatio <= 0) return undefined
  const discount = 1 - marketRatio / oracleRatio
  if (!(discount >= MIN_DISCOUNT) || discount >= 1) return undefined
  const upside = discount / (1 - discount)
  return { discount, upside, gain: leverage * upside, gainHeld: Math.max(0, leverage - 1) * upside }
}

export type Recoveries = {
  /** days each past gap at least as deep took to close, oldest first */
  days: number[]
  /** the median of those (the longer middle one for an even count), the estimate shown; undefined when none closed in the window */
  median?: number
  /** days the current gap has lasted, when the series still shows it open */
  ongoing?: number
}

/**
 * Past gaps of the price ratio at least `depth` deep, measured from the running peak (a yield-bearing collateral's
 * ratio only climbs at par, so the peak stands for par), and how many days each took to close back to a quarter of
 * `depth`. `points` in seconds, oldest first, despiked beforehand.
 */
export function pastRecoveries(points: { t: number; v: number }[], depth: number): Recoveries {
  const days: number[] = []
  let peak = 0
  let start: number | undefined
  for (const p of points) {
    if (p.v > peak) peak = p.v
    const gap = peak > 0 ? 1 - p.v / peak : 0
    if (start === undefined && gap >= depth) start = p.t
    else if (start !== undefined && gap <= depth * CLOSED_AT) {
      days.push(Math.max(1, Math.round((p.t - start) / 86_400)))
      start = undefined
    }
  }
  const last = points[points.length - 1]
  const sorted = [...days].sort((a, b) => a - b)
  return {
    days,
    median: sorted.length ? sorted[Math.floor(sorted.length / 2)] : undefined,
    ongoing: start !== undefined && last ? Math.max(0, Math.round((last.t - start) / 86_400)) : undefined,
  }
}

/** The gain spread over `days`, as a yearly rate to set beside the carry; undefined without a horizon. */
export const annualised = (gain: number, days: number | undefined) => (days && days > 0 ? (gain * 365) / days : undefined)
