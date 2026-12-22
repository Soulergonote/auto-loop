/**
 * Optimal leverage priced by risk (A15). For each leverage of the slider: the chance of being liquidated over the
 * holding horizon, and the gain expected once the liquidation penalty is weighted by that chance.
 *
 * The chance comes from the pair's past (collateral price in debt units, 1 to 3 years of daily prices) in two ways,
 * the higher kept:
 * - history: every window of `horizon` days in the past, started on each day; the loop opened at its start is
 *   liquidated when its health factor, moved by the price ratio and the interest of each day, falls under 1;
 * - volatility: the daily moves of the ratio as a random walk (same mean and spread), whose lowest point over the
 *   horizon has a closed form (reflection principle). It gives a chance to moves the history has not seen yet.
 *
 * The health factor only moves with the ratio and with the interest: HF(t) = HF(0) × ratio(t) / ratio(0) × carry^t,
 * so a window liquidates every leverage whose opening health factor is under 1 / its lowest relative point. The
 * windows are computed once; each leverage then reads them.
 */
import { DAY_MS, type RatePoint } from './apyHistory'
import { loopHfAtLeverage } from './math'

/** fewer windows than this and the history says nothing */
export const MIN_WINDOWS = 30
/** history read, in days (DefiLlama daily prices) */
export const HISTORY_DAYS = 3 * 365

export type RiskWindows = {
  /** lowest point of HF(t) / HF(0) in each window, sorted up */
  lows: number[]
  /** daily log moves of HF(t) / HF(0): mean (price drift and interest) and standard deviation */
  mu: number
  sigma: number
  horizon: number
  /** first and last day of the history used, ms */
  from: number
  to: number
}

const dayOf = (t: number) => Math.floor(t / DAY_MS)

/** One value per day from the first to the last day of the series: the day's last point, else the day before's. */
export function dailySeries(points: RatePoint[]): { start: number; values: number[] } | undefined {
  const byDay = new Map<number, RatePoint>()
  for (const p of points) {
    if (!(Number.isFinite(p.v) && p.v > 0)) continue
    const d = dayOf(p.t)
    const cur = byDay.get(d)
    if (!cur || p.t >= cur.t) byDay.set(d, p)
  }
  if (byDay.size < 2) return undefined
  const days = [...byDay.keys()].sort((a, b) => a - b)
  const values: number[] = []
  for (let d = days[0], last = byDay.get(days[0])!.v; d <= days[days.length - 1]; d++) {
    last = byDay.get(d)?.v ?? last
    values.push(last)
  }
  return { start: days[0], values }
}

/**
 * The windows of `horizon` days in the ratio's history. `supplyApy` and `borrowApy` are the protocol's rates on the
 * collateral and the debt (the tokens' own yields are already in the ratio). Undefined with fewer than MIN_WINDOWS.
 */
export function riskWindows(ratio: RatePoint[], horizon: number, supplyApy: number, borrowApy: number): RiskWindows | undefined {
  const series = dailySeries(ratio)
  const h = Math.max(1, Math.round(horizon))
  if (!series || series.values.length - h < MIN_WINDOWS) return undefined
  const r = series.values
  const carry = Math.log((1 + supplyApy) / (1 + borrowApy)) / 365
  const lows: number[] = []
  for (let i = 0; i + h < r.length; i++) {
    let low = Infinity
    for (let t = 1; t <= h; t++) low = Math.min(low, (r[i + t] / r[i]) * Math.exp(carry * t))
    lows.push(low)
  }
  lows.sort((a, b) => a - b)
  const moves = r.slice(1).map((v, i) => Math.log(v / r[i]))
  const mean = moves.reduce((s, x) => s + x, 0) / moves.length
  const sigma = Math.sqrt(moves.reduce((s, x) => s + (x - mean) ** 2, 0) / Math.max(1, moves.length - 1))
  return { lows, mu: mean + carry, sigma, horizon: h, from: series.start * DAY_MS, to: (series.start + r.length - 1) * DAY_MS }
}

/** Standard normal distribution function (Abramowitz & Stegun 7.1.26, error under 1.5e-7). */
export function normCdf(x: number): number {
  const z = Math.abs(x) / Math.SQRT2
  const t = 1 / (1 + 0.3275911 * z)
  const erf = 1 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-z * z)
  return x >= 0 ? (1 + erf) / 2 : (1 - erf) / 2
}

/** Share of the past windows whose loop opened at `healthFactor` was liquidated. */
export function historyLiquidation(w: RiskWindows, healthFactor: number): number {
  const line = 1 / healthFactor
  // lows are sorted: count those under the line
  let lo = 0
  let hi = w.lows.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (w.lows[mid] < line) lo = mid + 1
    else hi = mid
  }
  return lo / w.lows.length
}

/**
 * Chance that a random walk of daily drift `mu` and spread `sigma` (log of HF / HF(0)) falls `ln(healthFactor)` under
 * its start within `days`: P(min ≤ −a) = Φ((−a − μT)/σ√T) + e^(−2μa/σ²) Φ((−a + μT)/σ√T).
 */
export function volatilityLiquidation(mu: number, sigma: number, healthFactor: number, days: number): number {
  const a = Math.log(healthFactor)
  if (!(a > 0)) return 1
  if (!(sigma > 1e-12)) return mu * days <= -a ? 1 : 0
  const s = sigma * Math.sqrt(days)
  const first = normCdf((-a - mu * days) / s)
  // the second term in logs: e^(−2μa/σ²) can overflow while Φ underflows
  const x = (-a + mu * days) / s
  const second = x < -37 ? 0 : Math.exp((-2 * mu * a) / sigma ** 2 + Math.log(Math.max(normCdf(x), 1e-300)))
  return Math.min(1, Math.max(0, first + (Number.isFinite(second) ? second : 1)))
}

export type LeverageRisk = {
  leverage: number
  /** health factor at opening (market price) */
  healthFactor: number
  /** chance of liquidation over the horizon, the higher of the two below */
  liquidation: number
  history: number
  volatility: number
  /** gain over the horizon when nothing happens, costs paid ($) */
  gainUsd: number
  /** penalty paid on a liquidation, and that penalty × its chance ($) */
  penaltyUsd: number
  expectedLossUsd: number
  /** gainUsd − expectedLossUsd */
  expectedUsd: number
}

export type OptimalInput = {
  windows: RiskWindows
  /** liquidation threshold (Aave), LLTV (Morpho), collateral factor (v4) */
  threshold: number
  capitalUsd: number
  /** net APY on the capital at a leverage, everything the panel counts (rates, tokens' yields, Merkl) */
  apyAt: (leverage: number) => number
  /** one-off costs at a leverage, $ (entry and exit) */
  costAt?: (leverage: number) => number
  /** liquidation bonus paid out of the collateral, fraction of the debt repaid (0.05) */
  bonus: number
  /** share of the debt a liquidation repays (Aave v3: 0.5, Morpho and v4: up to all) */
  closeFactor: number | ((debtUsd: number) => number)
  min: number
  max: number
  step?: number
}

export type OptimalResult = {
  points: LeverageRisk[]
  /** the leverage with the highest expected gain (the lowest one on a tie) */
  best: LeverageRisk
}

/** Expected gain at a leverage. */
export function leverageRisk(p: Omit<OptimalInput, 'min' | 'max' | 'step'>, leverage: number): LeverageRisk {
  const { windows: w, threshold, capitalUsd } = p
  const healthFactor = loopHfAtLeverage(threshold, leverage)
  const history = historyLiquidation(w, healthFactor)
  const volatility = volatilityLiquidation(w.mu, w.sigma, healthFactor, w.horizon)
  const liquidation = Math.max(history, volatility)
  const gainUsd = capitalUsd * p.apyAt(leverage) * (w.horizon / 365) - (p.costAt?.(leverage) ?? 0)
  const debtUsd = capitalUsd * (leverage - 1)
  const close = typeof p.closeFactor === 'function' ? p.closeFactor(debtUsd) : p.closeFactor
  const penaltyUsd = debtUsd * close * p.bonus
  const expectedLossUsd = liquidation * penaltyUsd
  return { leverage, healthFactor, liquidation, history, volatility, gainUsd, penaltyUsd, expectedLossUsd, expectedUsd: gainUsd - expectedLossUsd }
}

/** Every leverage of the slider, from `min` to `max` by `step`, and the best one. */
export function optimalLeverage(input: OptimalInput): OptimalResult | undefined {
  const step = input.step ?? 0.05
  if (!(input.max > input.min) || !(input.capitalUsd > 0)) return undefined
  const n = Math.round((input.max - input.min) / step)
  const points = Array.from({ length: n + 1 }, (_, i) => leverageRisk(input, Math.min(input.max, input.min + i * step))).filter((p) => p.leverage > 1)
  if (points.length === 0) return undefined
  const best = points.reduce((b, p) => (p.expectedUsd > b.expectedUsd + 1e-9 ? p : b), points[0])
  return { points, best }
}

/** Aave v3 (3.3+): half of the debt, all of it under 2 000 $ of debt (and under HF 0.95, not modelled). */
export const aaveCloseFactor = (debtUsd: number) => (debtUsd < 2000 ? 1 : 0.5)

/** Morpho Blue liquidation incentive: min(1.15, 1 / (0.3 × LLTV + 0.7)) − 1. */
export const morphoBonus = (lltv: number) => Math.min(1.15, 1 / (0.3 * lltv + 0.7)) - 1
