import { describe, expect, it } from 'vitest'
import { apyOver, costUsd, earningApy, evaluateMove, gasUsd, rankMoves, swapCostUsd, type Earning } from './bestMove'

const plain = (base: number): Earning => ({ base, rewards: [] })

describe('earnings over a horizon', () => {
  it('counts each campaign until its end', () => {
    const e: Earning = {
      base: 0.05,
      rewards: [
        { apy: 0.04, days: 30 },
        { apy: 0.01, days: Infinity },
      ],
    }
    expect(earningApy(e)).toBeCloseTo(0.1)
    expect(apyOver(e, 30)).toBeCloseTo(0.1)
    // 90 days: the 4 % campaign pays a third of the time
    expect(apyOver(e, 90)).toBeCloseTo(0.05 + 0.04 / 3 + 0.01)
  })
  it('ignores a campaign already over', () => {
    const e: Earning = { base: 0.02, rewards: [{ apy: 0.5, days: 0 }] }
    expect(earningApy(e)).toBeCloseTo(0.02)
    expect(apyOver(e, 90)).toBeCloseTo(0.02)
  })
})

describe('costs', () => {
  it('prices a swap at the pair kind’s typical loss', () => {
    expect(swapCostUsd('stable', 100_000)).toBeCloseTo(50)
    expect(swapCostUsd('correlated', 100_000)).toBeCloseTo(100)
    expect(swapCostUsd('other', 100_000)).toBeCloseTo(300)
    expect(swapCostUsd('stable', -5)).toBe(0)
  })
  it('prices gas only when the gas price and the native token are known', () => {
    // 1M gas at 2 gwei, ETH at 3000 $: 6 $
    expect(gasUsd(1_000_000n, 2_000_000_000n, 3000)).toBeCloseTo(6)
    expect(gasUsd(1_000_000n, undefined, 3000)).toBeUndefined()
    expect(gasUsd(1_000_000n, 1n, undefined)).toBeUndefined()
    expect(costUsd({ swapUsd: 1, premiumUsd: 2 })).toBe(3)
    expect(costUsd({ swapUsd: 1, premiumUsd: 2, gasUsd: 0.5 })).toBe(3.5)
  })
})

describe('a move', () => {
  it('nets the extra yield over the horizon against its cost', () => {
    // 10 000 $ from 5 % to 8 %, 20 $ of cost: +73.97 $ over 90 days, 53.97 $ net, paid back in 24.3 days
    const r = evaluateMove(10_000, plain(0.05), plain(0.08), { swapUsd: 15, premiumUsd: 0, gasUsd: 5 }, 90)
    expect(r.apy).toBeCloseTo(0.08)
    expect(r.deltaApy).toBeCloseTo(0.03)
    expect(r.apyOver).toBeCloseTo(0.08)
    expect(r.gainUsd).toBeCloseTo((10_000 * 0.03 * 90) / 365)
    expect(r.costUsd).toBe(20)
    expect(r.netUsd).toBeCloseTo(r.gainUsd - 20)
    expect(r.paybackDays).toBeCloseTo((20 / 10_000 / 0.03) * 365)
  })
  it('never pays back a move that earns less', () => {
    const r = evaluateMove(10_000, plain(0.08), plain(0.05), { swapUsd: 1, premiumUsd: 0 }, 30)
    expect(r.netUsd).toBeLessThan(0)
    expect(r.paybackDays).toBe(Infinity)
  })
  it('gives up the campaigns of the position it leaves', () => {
    // today 3 % + 6 % for 10 days; after 6 % flat. Over 90 days: today averages 3.67 %, after 6 %
    const now: Earning = { base: 0.03, rewards: [{ apy: 0.06, days: 10 }] }
    const r = evaluateMove(36_500, now, plain(0.06), { swapUsd: 0, premiumUsd: 0, gasUsd: 10 }, 90)
    expect(r.gainUsd).toBeCloseTo(36_500 * (0.06 - (0.03 + (0.06 * 10) / 90)) * (90 / 365))
    // 3 $ a day lost while today's campaign runs (9 % against 6 %), 3 $ a day gained after: 30 + 10 $ to win back from day 10
    expect(r.paybackDays).toBeCloseTo(10 + 40 / 3)
  })
  it('is free when it costs nothing', () => {
    expect(evaluateMove(1000, plain(0.05), plain(0.05), { swapUsd: 0, premiumUsd: 0, gasUsd: 0 }, 90).paybackDays).toBe(0)
  })
})

describe('ranking', () => {
  it('puts the highest net gain first, then the safest', () => {
    const m = (netUsd: number, healthFactor: number) => ({ result: { netUsd } as never, healthFactor, id: `${netUsd}-${healthFactor}` })
    const ranked = rankMoves([m(10, 1.1), m(50, 1.05), m(10, 1.3), m(-5, 2)])
    expect(ranked.map((x) => x.id)).toEqual(['50-1.05', '10-1.3', '10-1.1', '-5-2'])
  })
})
