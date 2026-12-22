import { describe, expect, it } from 'vitest'
import { DAY_MS } from '../../domain/apyHistory'
import { growthSeries, homeKey, meanByDay, mergeByDay, parseHomeFiles, pendleSeries, rateSeries } from './yieldHistory'

const DAY = 86_400
const day = (n: number) => n * DAY_MS

describe('growthSeries', () => {
  it('gives each day the growth over the sample a week older, compounded to a year', () => {
    // 5 % a year, compounded daily, sampled every day for 10 days
    const samples = Array.from({ length: 10 }, (_, k) => ({ ts: (100 + k) * DAY, value: BigInt(Math.round(1e18 * Math.pow(1.05, k / 365))) }))
    const s = growthSeries(samples)
    expect(s.map((p) => p.t)).toEqual([107, 108, 109].map(day))
    for (const p of s) expect(p.v).toBeCloseTo(0.05, 4)
  })
  it('drops a reset or a migration (a share price that falls)', () => {
    const samples = [0, 7, 8].map((k) => ({ ts: k * DAY, value: k === 8 ? 5n : 10n ** 18n + BigInt(k) * 10n ** 15n }))
    expect(growthSeries(samples).map((p) => p.t)).toEqual([day(7)])
  })
})

describe('rateSeries', () => {
  it('reads a per-second ray rate as an APY and skips a zero rate', () => {
    const ray = 10n ** 27n + 1_547_125_957_863_212_448n // ~5 % a year
    const s = rateSeries([
      { ts: 3 * DAY + 60, value: ray },
      { ts: 4 * DAY, value: 10n ** 27n },
    ])
    expect(s).toHaveLength(1)
    expect(s[0].t).toBe(day(3))
    expect(s[0].v).toBeCloseTo(0.05, 3)
  })
})

describe('pendleSeries and meanByDay', () => {
  it('drops the first week of a market, which climbs from 0', () => {
    const results = Array.from({ length: 10 }, (_, k) => ({ timestamp: new Date(day(k)).toISOString(), underlyingApy: k < 7 ? k * 0.007 : 0.05 }))
    expect(pendleSeries(results).map((p) => p.v)).toEqual([0.05, 0.05, 0.05])
  })
  it('averages the markets of a day', () => {
    expect(
      meanByDay([
        [{ t: day(1), v: 0.04 }],
        [
          { t: day(1), v: 0.06 },
          { t: day(2), v: 0.05 },
        ],
      ]),
    ).toEqual([
      { t: day(1), v: 0.05 },
      { t: day(2), v: 0.05 },
    ])
  })
})

describe('mergeByDay', () => {
  it('takes each day from the first source that has it and names the sources used', () => {
    const m = mergeByDay([
      { source: 'onchain', points: [{ t: day(2) + 5, v: 0.04 }] },
      { source: 'pendle', points: [] },
      {
        source: 'home',
        points: [
          { t: day(1), v: 0.03 },
          { t: day(2), v: 0.09 },
        ],
      },
    ])
    expect(m.points).toEqual([
      { t: day(1), v: 0.03 },
      { t: day(2), v: 0.04 },
    ])
    expect(m.sources).toEqual(['onchain', 'home'])
  })
})

describe('parseHomeFiles', () => {
  it('keys Aave tokens by chain (from the market) and Morpho collaterals by market, skipping no yield', () => {
    const h = parseHomeFiles([
      {
        at: day(5) + 3_600_000,
        aave: [
          { market: 'plasma', token: '0xAbC', nativeApy: 0.05 },
          { market: 'plasma', token: '0xdef', nativeApy: 0 },
          { market: 'nowhere', token: '0xabc', nativeApy: 0.05 },
        ],
        morpho: [{ chainId: 1, id: '0xID', collateralApy: 0.04 }],
      },
      { at: day(4), aave: [{ market: 'plasma', token: '0xabc', nativeApy: 0.06 }] },
    ])
    expect(h.get(homeKey.aave(9745, '0xabc'))).toEqual([
      { t: day(4), v: 0.06 },
      { t: day(5), v: 0.05 },
    ])
    expect(h.has(homeKey.aave(9745, '0xdef'))).toBe(false)
    expect(h.get(homeKey.morpho(1, '0xid'))).toEqual([{ t: day(5), v: 0.04 }])
  })
})
