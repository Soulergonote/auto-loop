import { describe, expect, it } from 'vitest'
import { allocate, interpolate, minLineFor, type Candidate } from './allocation'

const flat = (key: string, apy: number, more: Partial<Candidate> = {}): Candidate => ({
  key,
  kind: 'savings',
  family: key,
  apyAt: () => apy,
  capacityUsd: Infinity,
  costShare: 0,
  liquidUsd: 0,
  ...more,
})
const base = { amountUsd: 100_000, liquidShare: 0, familyCap: 1, horizonDays: 365 }
const usdOf = (a: ReturnType<typeof allocate>, key: string) => a.lines.find((l) => l.candidate.key === key)?.usd ?? 0

describe('interpolate', () => {
  it('is linear between the points and flat past them', () => {
    const f = interpolate([
      { usd: 100, apy: 0.1 },
      { usd: 0, apy: 0.2 },
    ])
    expect(f(0)).toBe(0.2)
    expect(f(50)).toBeCloseTo(0.15)
    expect(f(1_000)).toBe(0.1)
    expect(interpolate([])(10)).toBe(0)
  })
})

describe('allocate (A18)', () => {
  it('puts everything on the best line when nothing limits it', () => {
    const a = allocate([flat('a', 0.05), flat('b', 0.08)], base)
    expect(a.lines.map((l) => [l.candidate.key, l.usd])).toEqual([['b', 100_000]])
    expect(a.apy).toBeCloseTo(0.08)
    expect(a.gainYearUsd).toBeCloseTo(8_000)
    expect(a.unplaced).toEqual([])
  })

  it('stops a line at its capacity and moves on to the next', () => {
    const a = allocate([flat('a', 0.05), flat('b', 0.08, { capacityUsd: 30_000 })], base)
    expect(usdOf(a, 'b')).toBeCloseTo(30_000)
    expect(usdOf(a, 'a')).toBeCloseTo(70_000)
    expect(a.apy).toBeCloseTo((30_000 * 0.08 + 70_000 * 0.05) / 100_000)
  })

  it('keeps each issuer under its cap, and leaves the rest unplaced when every line is capped', () => {
    const a = allocate([flat('a', 0.05, { family: 'X' }), flat('b', 0.08, { family: 'X' }), flat('c', 0.03, { family: 'Y' })], { ...base, familyCap: 0.4 })
    expect(a.exposure).toEqual([
      { family: 'X', usd: expect.closeTo(40_000), share: expect.closeTo(0.4) },
      { family: 'Y', usd: expect.closeTo(40_000), share: expect.closeTo(0.4) },
    ])
    expect(usdOf(a, 'b')).toBeCloseTo(40_000)
    expect(a.unplaced).toEqual([{ reason: 'full', usd: expect.closeTo(20_000) }])
    expect(a.placedUsd).toBeCloseTo(80_000)
  })

  it('shares the amount between lines whose rate falls as they grow', () => {
    // 10 % falling by 1 point per 10 000 $, against a flat 6 %
    const falling = flat('falling', 0, { apyAt: (x) => 0.1 - x / 1_000_000 })
    const a = allocate([falling, flat('flat', 0.06)], base)
    // marginal gain of the falling one: 0.1 − 2x / 1e6 = 0.06 at x = 20 000
    expect(usdOf(a, 'falling')).toBeCloseTo(20_000, -3)
    expect(usdOf(a, 'flat')).toBeCloseTo(80_000, -3)
  })

  it('places the liquid share first, only where it can be withdrawn', () => {
    const lending = flat('lending', 0.04, { kind: 'lending', liquidUsd: 50_000 })
    const a = allocate([flat('loop', 0.12), lending], { ...base, liquidShare: 0.2 })
    expect(a.lines.find((l) => l.candidate.key === 'lending')).toMatchObject({ usd: expect.closeTo(20_000), liquidUsd: expect.closeTo(20_000) })
    expect(usdOf(a, 'loop')).toBeCloseTo(80_000)
  })

  it('keeps a small liquid line, the only place for the liquid share', () => {
    const lending = flat('lending', 0.04, { kind: 'lending', liquidUsd: 1e6 })
    const a = allocate([flat('loop', 0.12), lending], { ...base, amountUsd: 4_000, liquidShare: 0.1 })
    expect(usdOf(a, 'lending')).toBeCloseTo(400)
    expect(a.unplaced).toEqual([])
  })

  it('keeps the liquid share in the wallet when nothing can be withdrawn at once', () => {
    const a = allocate([flat('loop', 0.12)], { ...base, liquidShare: 0.1 })
    expect(usdOf(a, 'loop')).toBeCloseTo(90_000)
    expect(a.unplaced).toEqual([{ reason: 'noLiquid', usd: expect.closeTo(10_000) }])
  })

  it('counts the one-off costs over the horizon: a short horizon prefers the line without costs', () => {
    const loop = flat('loop', 0.1, { costShare: 0.01 })
    const lending = flat('lending', 0.05)
    expect(allocate([loop, lending], { ...base, horizonDays: 365 }).lines[0].candidate.key).toBe('loop')
    // over 30 days the loop earns 0.82 % and costs 1 %; lending earns 0.41 %
    const short = allocate([loop, lending], { ...base, horizonDays: 30 })
    expect(short.lines.map((l) => l.candidate.key)).toEqual(['lending'])
    const both = allocate([loop], { ...base, horizonDays: 365 })
    expect(both.costUsd).toBeCloseTo(1_000)
    expect(both.paybackDays).toBeCloseTo(36.5)
  })

  it('leaves the amount unplaced when nothing earns', () => {
    const a = allocate([flat('a', -0.01), flat('b', 0)], base)
    expect(a.lines).toEqual([])
    expect(a.unplaced).toEqual([{ reason: 'unprofitable', usd: expect.closeTo(100_000) }])
    expect(a.apy).toBe(0)
    expect(allocate([], base).unplaced).toEqual([{ reason: 'unprofitable', usd: expect.closeTo(100_000) }])
  })

  it('places a small amount in one line', () => {
    const a = allocate([flat('a', 0.05)], { ...base, amountUsd: 200 })
    expect(a.lines.map((l) => l.usd)).toEqual([expect.closeTo(200)])
  })

  it('drops the lines under the minimum and places their capital elsewhere', () => {
    expect(minLineFor(10_000)).toBe(500)
    expect(minLineFor(100_000)).toBe(2_000)
    expect(minLineFor(200)).toBe(200)
    // the best line only takes 1 000 $: too small for a 100 000 $ plan
    const a = allocate([flat('tiny', 0.2, { capacityUsd: 1_000 }), flat('big', 0.05)], base)
    expect(a.lines.map((l) => l.candidate.key)).toEqual(['big'])
    expect(usdOf(a, 'big')).toBeCloseTo(100_000)
  })

  it('fills a room two lines share only once', () => {
    // two loops at 4x borrow from one reserve with 90 000 $ of cash: 30 000 $ of capital in all
    const room = [{ key: 'usdc', perUsd: 3, roomUsd: 90_000 }]
    const a = allocate([flat('a', 0.1, { family: 'A', shares: room }), flat('b', 0.09, { family: 'B', shares: room }), flat('c', 0.02)], base)
    expect(usdOf(a, 'a') + usdOf(a, 'b')).toBeCloseTo(30_000)
    expect(usdOf(a, 'a')).toBeCloseTo(30_000)
    expect(usdOf(a, 'c')).toBeCloseTo(70_000)
  })

  it('keeps at most the given number of lines', () => {
    const many = Array.from({ length: 12 }, (_, i) => flat(`c${i}`, 0.05 + i / 1_000, { capacityUsd: 10_000 }))
    const a = allocate(many, { ...base, maxLines: 8 })
    expect(a.lines).toHaveLength(8)
    // the eight best, each full
    expect(a.lines.map((l) => l.candidate.key).sort()).toEqual(['c10', 'c11', 'c4', 'c5', 'c6', 'c7', 'c8', 'c9'])
    expect(a.unplaced).toEqual([{ reason: 'full', usd: expect.closeTo(20_000) }])
  })
})
