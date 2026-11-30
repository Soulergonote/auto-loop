import { describe, expect, it } from 'vitest'
import { depthAt, ptCapacityUsd } from './depth'

describe('depthAt (M2)', () => {
  it('interpolates between the two sizes around the limit', () => {
    const points = [
      { size: 10_000, impact: 0.001 },
      { size: 100_000, impact: 0.003 },
      { size: 1_000_000, impact: 0.013 },
    ]
    // 0.5 % is a fifth of the way from 0.3 % to 1.3 %
    expect(depthAt(points)).toBeCloseTo(100_000 + 0.2 * 900_000)
  })

  it('goes down from zero when the first size already passes the limit', () => {
    expect(depthAt([{ size: 10_000, impact: 0.01 }])).toBeCloseTo(5_000)
  })

  it('stops at the last size the pool took when it refuses a larger one', () => {
    expect(
      depthAt([
        { size: 10_000, impact: 0.001 },
        { size: 30_000, impact: Infinity },
      ]),
    ).toBe(10_000)
  })

  it('keeps the largest size when every size stays under the limit', () => {
    expect(
      depthAt([
        { size: 1e6, impact: 0.001 },
        { size: 3e7, impact: 0.004 },
      ]),
    ).toBe(3e7)
  })

  it('splits the smaller side over the leverage', () => {
    expect(ptCapacityUsd({ buyUsd: 2e6, sellUsd: 1e6 }, 5)).toBe(200_000)
  })
})
