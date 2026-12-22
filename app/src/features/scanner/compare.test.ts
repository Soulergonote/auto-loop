import { describe, expect, it } from 'vitest'
import { alignSeries, bestIndex, cleanCompared, compareFigures, MAX_COMPARED, toggleCompared, type Compared } from './compare'

const item = (n: number): Compared => ({ group: `g${n}`, pair: `P${n} / USDC`, place: 'Aave · Base' })

describe('toggleCompared', () => {
  it('adds, removes, and refuses a fourth pair', () => {
    let list: Compared[] = []
    for (let i = 1; i <= MAX_COMPARED; i++) list = toggleCompared(list, item(i))
    expect(list.map((c) => c.group)).toEqual(['g1', 'g2', 'g3'])
    expect(toggleCompared(list, item(4))).toBe(list)
    expect(toggleCompared(list, item(2)).map((c) => c.group)).toEqual(['g1', 'g3'])
  })
})

describe('cleanCompared', () => {
  it('keeps valid, distinct entries, three at most', () => {
    const raw = [item(1), { group: 'x' }, item(1), item(2), 'junk', item(3), item(4)]
    expect(cleanCompared(raw).map((c) => c.group)).toEqual(['g1', 'g2', 'g3'])
    expect(cleanCompared(null)).toEqual([])
  })
})

describe('bestIndex', () => {
  it('picks the highest or lowest, nothing on a tie or a single value', () => {
    expect(bestIndex([0.05, 0.08, 0.07], true)).toBe(1)
    expect(bestIndex([10, 3, undefined], false)).toBe(1)
    expect(bestIndex([0.05, undefined], true)).toBeUndefined()
    expect(bestIndex([2, 2], true)).toBeUndefined()
  })
})

describe('compareFigures', () => {
  const base = { apy: 0.1, apyAfterRewards: 0.06, rewardsApy: 0.04, spread: 0.01, leverage: 5, capacityUsd: 50_000, kind: 'stable' as const }
  it('costs the two swaps of the borrowed amount and counts the payback', () => {
    const f = compareFigures(base, 10_000)
    // 2 × 4 × 10 000 $ × 5 bps
    expect(f.entryCostUsd).toBeCloseTo(40)
    expect(f.gainUsd).toBeCloseTo(1_000)
    expect(f.paybackDays).toBeCloseTo((40 / 1_000) * 365)
    expect(f.fits).toBe(true)
    // no dated bonus: the APY after it is today's
    expect(f.apyAfter).toBe(0.1)
    expect(compareFigures({ ...base, rewardsEnd: 1 }, 10_000).apyAfter).toBe(0.06)
    expect(compareFigures(base, 100_000).fits).toBe(false)
  })
  it('reads the 30-day series', () => {
    const points = Array.from({ length: 10 }, (_, i) => ({ t: i * 86_400_000, v: i % 2 ? 0.12 : 0.08 }))
    const f = compareFigures({ ...base, points }, 10_000)
    expect(f.average).toBeCloseTo(0.1)
    expect(f.deviation).toBeCloseTo(0.02)
    expect(f.minApy).toBe(0.08)
    expect(compareFigures(base, 10_000).average).toBeUndefined()
  })
})

describe('alignSeries', () => {
  it('puts every series on the union of their days', () => {
    const out = alignSeries([
      [
        { t: 1, v: 0.1 },
        { t: 2, v: 0.2 },
      ],
      undefined,
      [
        { t: 2, v: 0.3 },
        { t: 3, v: 0.4 },
      ],
    ])
    expect(out).toEqual([
      { t: 1, v: [0.1, undefined, undefined] },
      { t: 2, v: [0.2, undefined, 0.3] },
      { t: 3, v: [undefined, undefined, 0.4] },
    ])
  })
})
