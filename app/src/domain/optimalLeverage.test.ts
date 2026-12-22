import { describe, expect, it } from 'vitest'
import { DAY_MS } from './apyHistory'
import {
  aaveCloseFactor,
  dailySeries,
  historyLiquidation,
  leverageRisk,
  morphoBonus,
  normCdf,
  optimalLeverage,
  riskWindows,
  volatilityLiquidation,
} from './optimalLeverage'

const series = (n: number, f: (i: number) => number) => Array.from({ length: n }, (_, i) => ({ t: (20_000 + i) * DAY_MS + 3_600_000, v: f(i) }))

describe('optimal leverage (A15)', () => {
  it('fills the days a series skips with the day before', () => {
    const s = dailySeries([
      { t: 10 * DAY_MS, v: 1 },
      { t: 10 * DAY_MS + 5, v: 2 },
      { t: 13 * DAY_MS, v: 3 },
    ])!
    expect(s.start).toBe(10)
    expect(s.values).toEqual([2, 2, 2, 3])
  })

  it('a flat pair is only moved by the interest', () => {
    const w = riskWindows(
      series(200, () => 1),
      30,
      0,
      0.1,
    )!
    expect(w.lows).toHaveLength(170)
    // 30 days of 10 % borrow on the debt: HF × (1/1.1)^(30/365)
    expect(w.lows[0]).toBeCloseTo(1.1 ** (-30 / 365), 10)
    expect(w.sigma).toBe(0)
    expect(historyLiquidation(w, 1.001)).toBe(1)
    expect(historyLiquidation(w, 1.01)).toBe(0)
    // no spread: the random walk liquidates exactly when the drift alone does
    expect(volatilityLiquidation(w.mu, w.sigma, 1.001, 30)).toBe(1)
    expect(volatilityLiquidation(w.mu, w.sigma, 1.01, 30)).toBe(0)
  })

  it('counts the windows that see a depeg', () => {
    // a 4 % depeg on days 100 to 104, flat otherwise
    const w = riskWindows(
      series(300, (i) => (i >= 100 && i < 105 ? 0.96 : 1)),
      30,
      0,
      0,
    )!
    expect(w.lows).toHaveLength(270)
    // the windows starting on days 70 to 99 cross it
    expect(historyLiquidation(w, 1.03)).toBeCloseTo(30 / 270, 10)
    expect(historyLiquidation(w, 1.05)).toBe(0)
  })

  it('needs enough windows', () => {
    expect(
      riskWindows(
        series(100, () => 1),
        90,
        0,
        0,
      ),
    ).toBeUndefined()
  })

  it('normal distribution', () => {
    expect(normCdf(0)).toBeCloseTo(0.5, 7)
    expect(normCdf(1.96)).toBeCloseTo(0.975, 3)
    expect(normCdf(-1.96)).toBeCloseTo(0.025, 3)
  })

  it('reflection principle: a driftless walk hits a line twice as often as it ends under it', () => {
    const sigma = 0.01
    const p = volatilityLiquidation(0, sigma, Math.exp(0.05), 30)
    expect(p).toBeCloseTo(2 * normCdf(-0.05 / (sigma * Math.sqrt(30))), 10)
    // a higher health factor is safer, a longer horizon riskier
    expect(volatilityLiquidation(0, sigma, 1.1, 30)).toBeLessThan(p)
    expect(volatilityLiquidation(0, sigma, Math.exp(0.05), 90)).toBeGreaterThan(p)
    // a strong upward drift never overflows
    expect(volatilityLiquidation(0.01, 1e-4, 1.05, 30)).toBe(0)
  })

  it('weighs the penalty by its chance and finds the best leverage', () => {
    // a correlated pair: 5 % spread, a 3 % depeg in the history
    const w = riskWindows(
      series(400, (i) => (i >= 200 && i < 203 ? 0.97 : 1)),
      30,
      0,
      0,
    )!
    const base = { windows: w, threshold: 0.95, capitalUsd: 10_000, apyAt: (L: number) => 0.05 * L, bonus: 0.05, closeFactor: 1 }
    const r = optimalLeverage({ ...base, min: 1.1, max: 15 })!
    // past the leverage a 3 % fall liquidates, the penalty on the whole debt outweighs the extra yield; the spread
    // that depeg gives the daily moves keeps the best one a little under it
    const line = 1 / 0.97
    expect(r.best.healthFactor).toBeGreaterThanOrEqual(line)
    expect(r.best.history).toBe(0)
    expect(r.best.leverage).toBeGreaterThan(5)
    expect(r.points.find((p) => p.healthFactor < line)!.history).toBeGreaterThan(0)
    const over = leverageRisk(base, 15)
    expect(over.liquidation).toBeGreaterThan(0)
    expect(over.expectedUsd).toBeCloseTo(over.gainUsd - over.liquidation * 14 * 10_000 * 0.05, 6)
    expect(over.expectedUsd).toBeLessThan(r.best.expectedUsd)
  })

  it('a losing loop is best at its lowest leverage', () => {
    const w = riskWindows(
      series(200, () => 1),
      30,
      0,
      0,
    )!
    const r = optimalLeverage({ windows: w, threshold: 0.9, capitalUsd: 1000, apyAt: (L) => -0.01 * L, bonus: 0.05, closeFactor: 0.5, min: 1.1, max: 5 })!
    expect(r.best.leverage).toBeCloseTo(1.1, 10)
  })

  it('protocol penalties', () => {
    expect(aaveCloseFactor(1000)).toBe(1)
    expect(aaveCloseFactor(5000)).toBe(0.5)
    // Morpho: 86 % LLTV → about 4.4 %, 94.5 % → about 1.7 %, capped at 15 %
    expect(morphoBonus(0.86)).toBeCloseTo(1 / (0.3 * 0.86 + 0.7) - 1, 10)
    expect(morphoBonus(0.945)).toBeCloseTo(0.0168, 3)
    expect(morphoBonus(0)).toBeCloseTo(0.15, 10)
  })
})
