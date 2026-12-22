/**
 * Daily history of a loop's net APY (I3): today's leverage applied to each past day's rates, to tell a two-day spike
 * from a regime. Rates are fractions (0.05 = 5 %), one point per UTC day.
 */
export type RatePoint = { /** start of the UTC day, ms */ t: number; v: number }

export const HISTORY_WINDOWS = [30, 90] as const
export type HistoryWindow = (typeof HISTORY_WINDOWS)[number]

export const DAY_MS = 86_400_000
const day = (t: number) => Math.floor(t / DAY_MS)

/** One rate per day: the latest point of each day (an API may add today's live point beside its daily one). */
function byDay(points: RatePoint[]): Map<number, number> {
  const latest = new Map<number, RatePoint>()
  for (const p of points) {
    const k = day(p.t)
    const cur = latest.get(k)
    if (!cur || p.t > cur.t) latest.set(k, p)
  }
  return new Map([...latest].map(([k, p]) => [k, p.v]))
}

/** What the loop earns besides the lending rates, already levered: one figure for every day, or one per day (A4). */
export type DailyExtra = number | ((t: number) => number)

/**
 * Net APY of the loop on each day both legs have a rate: collateral rate × L − borrow rate × (L − 1) + `extra` (token
 * yield and Merkl of the whole loop, already levered: today's level, or each day's when `extra` is a function of the
 * day). `supply` undefined: the collateral earns no lending rate (Morpho). Sorted from the oldest day; a day missing on
 * one leg is skipped.
 */
export function loopApyHistory(borrow: RatePoint[], supply: RatePoint[] | undefined, leverage: number, extra: DailyExtra = 0): RatePoint[] {
  const supplyByDay = supply && byDay(supply)
  const extraOf = typeof extra === 'number' ? () => extra : extra
  const out: RatePoint[] = []
  for (const [d, b] of byDay(borrow)) {
    const s = supplyByDay ? supplyByDay.get(d) : 0
    if (s === undefined || !Number.isFinite(b) || !Number.isFinite(s)) continue
    out.push({ t: d * DAY_MS, v: s * leverage - b * (leverage - 1) + extraOf(d * DAY_MS) })
  }
  return out.sort((a, b) => a.t - b.t)
}

/** A token's own yield: today's figure and, when one was read, its daily history (A4). */
export type TokenYieldDays = { today: number; history?: RatePoint[] }

/**
 * Levered token yield of each day (A4): the collateral's yield × L − the debt's × (L − 1), each taken on that day when
 * its history has the day, else at today's level. `days` counts the days where at least one history was used.
 */
export function loopNativeByDay(leverage: number, collateral: TokenYieldDays, debt: TokenYieldDays = { today: 0 }) {
  const c = collateral.history?.length ? byDay(collateral.history) : undefined
  const d = debt.history?.length ? byDay(debt.history) : undefined
  const read = (m: Map<number, number> | undefined, k: number, today: number) => {
    const v = m?.get(k)
    return v !== undefined && Number.isFinite(v) ? v : today
  }
  const at = (t: number) => read(c, day(t), collateral.today) * leverage - read(d, day(t), debt.today) * (leverage - 1)
  /** whether the day uses a read history rather than today's level */
  const known = (t: number) => !!(c?.has(day(t)) || d?.has(day(t)))
  return { at, known }
}

/**
 * Extra of each day for the loop's history (A4): `todayExtra` (token yield and Merkl, levered, today) with the token
 * part replaced by each day's when its history has the day. Merkl stays at today's level: its history is not read.
 */
export const dailyExtra = (todayExtra: number, todayNative: number, native: { at: (t: number) => number }) => (t: number) =>
  todayExtra - todayNative + native.at(t)

/** The points of the last `days` days (today included). */
export const lastDays = (points: RatePoint[], days: number, now = Date.now()) => points.filter((p) => day(p.t) > day(now) - days)

export type SeriesStats = { average: number; min: RatePoint; max: RatePoint; last: RatePoint; days: number }

/** Average, extremes and last point of a series; undefined when empty. */
export function seriesStats(points: RatePoint[]): SeriesStats | undefined {
  if (!points.length) return undefined
  let min = points[0]
  let max = points[0]
  let sum = 0
  for (const p of points) {
    sum += p.v
    if (p.v < min.v) min = p
    if (p.v > max.v) max = p
  }
  return { average: sum / points.length, min, max, last: points[points.length - 1], days: points.length }
}

/**
 * A spike rather than a regime: today's APY is more than 1.5 times its average and at least 5 points above it (or
 * the other way down). Same spirit as the rate spike banner, on the loop's APY.
 */
export function apyRegime(stats: SeriesStats): 'spike' | 'dip' | 'steady' {
  const gap = stats.last.v - stats.average
  if (gap >= 0.05 && stats.last.v > stats.average * 1.5) return 'spike'
  if (gap <= -0.05 && stats.last.v < stats.average / 1.5) return 'dip'
  return 'steady'
}

/**
 * Mini-curve of a Scanner line (J3): the loop's net APY over the last `days` days at today's leverage, shifted so its
 * last point is today's APY (Merkl kept at today's level; the token yield too, unless `native` gives each day's). Empty
 * under two points.
 */
export function sparkSeries(
  borrow: RatePoint[],
  supply: RatePoint[] | undefined,
  leverage: number,
  todayApy: number,
  days = 30,
  now = Date.now(),
  /** the levered token yield of each day (A4); the shift to today's APY then keeps only the Merkl part constant */
  native?: (t: number) => number,
): RatePoint[] {
  if (!Number.isFinite(leverage) || !Number.isFinite(todayApy)) return []
  const points = lastDays(loopApyHistory(borrow, supply, leverage, native), days, now)
  if (points.length < 2) return []
  const shift = todayApy - points[points.length - 1].v
  return points.map((p) => ({ t: p.t, v: p.v + shift }))
}

/** under this many daily points a series is too short to rank by (A6) */
export const MIN_STABILITY_DAYS = 7

/**
 * Average and standard deviation of a daily APY series (A6): the Scanner ranks by the 30-day average or by the
 * stability (lowest deviation first). Undefined under MIN_STABILITY_DAYS points.
 */
export function stabilityStats(points: RatePoint[]): { average: number; deviation: number; days: number } | undefined {
  if (points.length < MIN_STABILITY_DAYS) return undefined
  const average = points.reduce((s, p) => s + p.v, 0) / points.length
  const variance = points.reduce((s, p) => s + (p.v - average) ** 2, 0) / points.length
  return { average, deviation: Math.sqrt(variance), days: points.length }
}
