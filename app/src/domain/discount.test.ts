import { describe, expect, it } from 'vitest'
import { annualised, entryDiscount, pastRecoveries } from './discount'

const DAY = 86_400

describe('entryDiscount', () => {
  it('measures the gap under the oracle and the gain at par', () => {
    const d = entryDiscount(1, 0.995, 5)!
    expect(d.discount).toBeCloseTo(0.005, 9)
    expect(d.upside).toBeCloseTo(0.005 / 0.995, 9)
    expect(d.gain).toBeCloseTo((5 * 0.005) / 0.995, 9)
    expect(d.gainHeld).toBeCloseTo((4 * 0.005) / 0.995, 9)
  })
  it('ignores a market at or above the oracle, and the noise', () => {
    expect(entryDiscount(1, 1.001, 5)).toBeUndefined()
    expect(entryDiscount(1, 0.999, 5)).toBeUndefined()
    expect(entryDiscount(undefined, 0.99, 5)).toBeUndefined()
    expect(entryDiscount(1, 0, 5)).toBeUndefined()
  })
})

describe('pastRecoveries', () => {
  const series = (vs: number[]) => vs.map((v, i) => ({ t: i * DAY, v }))
  it('times each past gap until it is back to a quarter of the depth', () => {
    // gap of 1 % on day 2, closed on day 5; then 0.6 % on day 8, closed day 9
    const r = pastRecoveries(series([1, 1, 0.99, 0.992, 0.996, 0.999, 1, 1, 0.994, 0.9995, 1]), 0.005)
    expect(r.days).toEqual([3, 1])
    expect(r.median).toBe(3)
    expect(r.ongoing).toBeUndefined()
  })
  it('measures against the running peak, so a rising ratio is not a gap', () => {
    expect(pastRecoveries(series([1, 1.001, 1.002, 1.003]), 0.002).days).toEqual([])
  })
  it('reports a gap still open', () => {
    const r = pastRecoveries(series([1, 1, 0.99, 0.99, 0.991]), 0.005)
    expect(r.days).toEqual([])
    expect(r.median).toBeUndefined()
    expect(r.ongoing).toBe(2)
  })
})

describe('annualised', () => {
  it('spreads the gain over the horizon', () => {
    expect(annualised(0.01, 73)).toBeCloseTo(0.05, 9)
    expect(annualised(0.01, undefined)).toBeUndefined()
  })
})
