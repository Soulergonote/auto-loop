import { describe, expect, it } from 'vitest'
import { stressTest } from './stress'

const loop = { healthFactor: 1.08, leverage: 10, capitalUsd: 10_000, supplyApy: 0.08, rewardsApy: 0 }

describe('stressTest (A2)', () => {
  it('without any shock, gives the carry of the loop', () => {
    const r = stressTest(loop, { drop: 0, debtApy: 0.06, days: 365, depeg: 0 })
    expect(r.liquidated).toBe(false)
    expect(r.hfAfterShock).toBe(1.08)
    // 10 x 8 % − 9 x 6 % = 26 % of the capital
    expect(r.resultShare).toBeCloseTo(0.26, 6)
    expect(r.resultUsd).toBeCloseTo(2_600, 2)
  })

  it('lowers the health factor at once with the oracle price, and counts the loss', () => {
    const r = stressTest(loop, { drop: 0.02, debtApy: 0.06, days: 7, depeg: 0 })
    expect(r.hfAfterShock).toBeCloseTo(1.08 * 0.98)
    // the price fall alone costs 10 x 2 % of the capital
    expect(r.resultShare!).toBeLessThan(-0.19)
  })

  it('is liquidated at the shock when the fall is larger than the margin', () => {
    const r = stressTest(loop, { drop: 0.1, debtApy: 0.06, days: 7, depeg: 0 })
    expect(r.liquidated).toBe(true)
    expect(r.resultUsd).toBeUndefined()
  })

  it('counts the days a stressed rate leaves before liquidation', () => {
    const r = stressTest(loop, { drop: 0, debtApy: 0.5, days: 90, depeg: 0 })
    expect(r.daysToLiquidation).toBeCloseTo((365 * Math.log(1.08)) / Math.log(1.5 / 1.08), 6)
    expect(r.liquidated).toBe(r.daysToLiquidation <= 90)
    expect(r.hfAtEnd).toBeLessThan(1.08)
  })

  it('takes a market decoupling at exit without touching the health factor', () => {
    const a = stressTest(loop, { drop: 0, debtApy: 0.06, days: 30, depeg: 0 })
    const b = stressTest(loop, { drop: 0, debtApy: 0.06, days: 30, depeg: 0.01 })
    expect(b.hfAtEnd).toBe(a.hfAtEnd)
    // about 1 % of 10 x the capital
    expect(a.resultUsd! - b.resultUsd!).toBeCloseTo(1_000, -2)
  })
})
