import { describe, expect, it } from 'vitest'
import type { ElsewherePair } from '../../protocols/elsewhere'
import { bestHere, intrinsicLookup, kindOf, scanElsewhere, verdicts } from './elsewhereScan'

const pair = (o: Partial<ElsewherePair> = {}): ElsewherePair => ({
  protocol: 'Euler',
  key: 'k',
  network: 'Ethereum',
  chainId: 1,
  collateral: { symbol: 'sUSDe', address: '0xs', priceUsd: 1.2 },
  debt: { symbol: 'USDC', address: '0xu', priceUsd: 1 },
  deposit: 0,
  borrow: 0.05,
  supplyRewards: 0,
  borrowRewards: 0,
  maxLtv: 0.9,
  liquidationLtv: 0.92,
  liquidityUsd: 1_000_000,
  ...o,
})

describe('scanElsewhere', () => {
  it('loops at the target health factor, capped by the max LTV, and counts the token yield found', () => {
    const native = intrinsicLookup([{ chainId: 1, address: '0xS', symbol: 'sUSDe', apy: 0.08 }])
    const [r] = scanElsewhere([pair()], { targetHf: 1.05, native })
    // HF 1.05 at LT 0.92: 1.05 / 0.13 = 8.08x, under 95 % of 1 / (1 - 0.9) = 9.5x
    expect(r.leverage).toBeCloseTo(8.077, 2)
    expect(r.healthFactor).toBeCloseTo(1.05)
    expect(r.spread).toBeCloseTo(0.03)
    expect(r.apy).toBeCloseTo(0.08 * r.leverage - 0.05 * (r.leverage - 1))
    expect(r.capacityUsd).toBeCloseTo(1_000_000 / (r.leverage - 1))
    expect(r.kind).toBe('stable')
    expect(r.flags).toEqual([])
  })
  it('caps the leverage at 95 % of what the max LTV allows', () => {
    const [r] = scanElsewhere([pair({ maxLtv: 0.8, liquidationLtv: 0.95 })], { targetHf: 1.01 })
    expect(r.leverage).toBeCloseTo(4.75)
  })
  it('flags a yield-bearing collateral whose yield nobody gives, and finds one by symbol on another chain', () => {
    expect(scanElsewhere([pair()], { targetHf: 1.05 })[0].flags).toContain('nativeUnknown')
    const native = intrinsicLookup([{ chainId: 42161, address: '0xother', symbol: 'SUSDE', apy: 0.05 }])
    expect(scanElsewhere([pair()], { targetHf: 1.05, native })[0].parts.native).toBe(0.05)
  })
  it('levers the deposit bonus by L and the borrow bonus by L - 1', () => {
    const [r] = scanElsewhere([pair({ supplyRewards: 0.01, borrowRewards: 0.02 })], { targetHf: 1.05 })
    expect(r.rewardsApy).toBeCloseTo(0.01 * r.leverage + 0.02 * (r.leverage - 1))
  })
})

describe('kindOf', () => {
  it('uses prices when both are known, else the symbols or the source flag', () => {
    expect(kindOf(pair()).kind).toBe('stable')
    expect(kindOf(pair({ collateral: { symbol: 'wstETH', priceUsd: 2200 }, debt: { symbol: 'WETH', priceUsd: 1800 } })).kind).toBe('correlated')
    expect(kindOf(pair({ collateral: { symbol: 'WSTETH' }, debt: { symbol: 'USDC' } })).kind).toBe('other')
    expect(kindOf(pair({ collateral: { symbol: 'KHYPE' }, debt: { symbol: 'WHYPE' } })).kind).toBe('correlated')
    expect(kindOf(pair({ collateral: { symbol: 'X' }, debt: { symbol: 'Y' }, stable: true })).kind).toBe('stable')
  })
})

describe('verdicts', () => {
  const here = { stable: { apy: 0.1, pair: 'sUSDe / USDC', place: 'Aave · Ethereum' } }
  it('is worth it from three lines beating the best executable line of their kind with real capacity', () => {
    const fluid = (key: string, liquidityUsd: number) => pair({ protocol: 'Fluid', key, deposit: 0.06, borrow: 0.04, liquidityUsd })
    const rows = scanElsewhere([fluid('a', 5e6), fluid('b', 5e6), fluid('c', 5e6), pair({ key: 'd', liquidityUsd: 1e3 })], { targetHf: 1.05 })
    const v = verdicts(rows, here)
    const f = v.find((x) => x.protocol === 'Fluid')!
    expect(f).toMatchObject({ pairs: 3, beat: 3, level: 'worth', item: 'M6' })
    expect(f.lead).toBeGreaterThan(0.01)
    // Euler's only line beats on APY but takes no capital: not counted
    expect(v.find((x) => x.protocol === 'Euler')).toMatchObject({ beat: 0, level: 'no', item: 'M1' })
    expect(v.find((x) => x.protocol === 'Kamino')).toMatchObject({ pairs: 0, level: 'unknown' })
  })
  it('says nothing without an executable line to compare with', () => {
    expect(verdicts(scanElsewhere([pair()], { targetHf: 1.05 }), {})[0].level).toBe('unknown')
  })
})

describe('bestHere', () => {
  it('keeps the best line of each kind among those that open and take real capital', () => {
    const open = () => {}
    const here = bestHere([
      { apy: 0.2, pair: 'A', place: 'p', stable: true, correlated: true, capacityUsd: 1e6 },
      { apy: 0.3, pair: 'D', place: 'p', stable: true, correlated: true, capacityUsd: 5e3, open },
      { apy: 0.1, pair: 'B', place: 'p', stable: true, correlated: true, capacityUsd: 1e6, open },
      { apy: 0.05, pair: 'C', place: 'p', stable: false, correlated: true, capacityUsd: 1e6, open },
    ])
    expect(here).toEqual({ stable: { apy: 0.1, pair: 'B', place: 'p' }, correlated: { apy: 0.05, pair: 'C', place: 'p' } })
  })
})
