import { describe, expect, it } from 'vitest'
import {
  aaveOracleKind,
  feedAsset,
  gradeOf,
  loopHaircut,
  morphoOracleKind,
  oracleMix,
  pairHaircut,
  ptBase,
  sheetOf,
  stableKey,
  worstFall,
  HAIRCUT,
} from './stableRisk'

describe('stableKey', () => {
  it('groups spellings, copies and PTs under the sheet symbol', () => {
    expect(stableKey('USD₮0')).toBe('USDT0')
    expect(stableKey('usdc')).toBe('USDC')
    expect(stableKey('PT-sUSDE-25FEB2027')).toBe('sUSDe')
    expect(stableKey('PT-siUSD-7JAN2027-(ETH)')).toBe('siUSD')
    expect(stableKey('weirdUSD')).toBe('weirdUSD')
    expect(ptBase('PT-USDG-28MAY2026')).toBe('USDG')
  })
})

describe('gradeOf', () => {
  it('sums reserve, exit and bridge', () => {
    expect(gradeOf(sheetOf('USDC')).grade).toBe('A')
    expect(gradeOf(sheetOf('USDS')).grade).toBe('A')
    expect(gradeOf(sheetOf('USDT0')).grade).toBe('B')
    expect(gradeOf(sheetOf('sUSDe')).grade).toBe('C')
    expect(gradeOf(sheetOf('syrupUSDC')).grade).toBe('C')
  })
  it('grades a stable without a sheet D', () => {
    expect(gradeOf(undefined)).toEqual({ grade: 'D', reasons: [{ label: 'fiche non renseignée', points: 4 }] })
  })
})

describe('worstFall', () => {
  it('measures a plain stable below 1 $', () => {
    expect(worstFall([1.002, 1.001, 0.97, 1, 1.003])).toBeCloseTo(0.03)
    expect(worstFall([1.001, 1.002, 1.003])).toBe(0)
  })
  it('measures a yield-bearing one from its peak', () => {
    expect(worstFall([1.2, 1.21, 1.19, 1.22])).toBeCloseTo(1 - 1.19 / 1.21)
  })
  it('needs two points', () => expect(worstFall([1])).toBeUndefined())
})

describe('haircuts', () => {
  it('nets the legs of a loop, never under the collateral', () => {
    expect(loopHaircut(8, 0.008, 0.001)).toBeCloseTo(0.057)
    expect(loopHaircut(8, 0.008, 0.008)).toBeCloseTo(0.008)
    expect(loopHaircut(5, 0.001, 0.02)).toBeCloseTo(0.001)
  })
  it('reads a Scanner pair', () => {
    expect(pairHaircut('sUSDe / USDT', 8)).toBeCloseTo(8 * HAIRCUT.C - 7 * HAIRCUT.A)
    expect(pairHaircut('PT-sUSDE / USDC', 4)).toBeCloseTo(4 * HAIRCUT.C - 3 * HAIRCUT.A)
    expect(pairHaircut('nope', 2)).toBeUndefined()
  })
})

describe('aaveOracleKind (descriptions read on Aave Ethereum, 2026-12-22)', () => {
  const k = (symbol: string, description: string | undefined, o: { ratio?: boolean; cap?: boolean; answer?: bigint } = {}) =>
    aaveOracleKind(symbol, { description, ratio: !!o.ratio, cap: !!o.cap, answer: o.answer })
  it('tells the kinds apart', () => {
    expect(k('USDC', 'Capped USDC / USD', { cap: true })).toBe('capped')
    expect(k('USDe', 'Capped USDT/USD')).toBe('proxy')
    expect(k('sUSDe', 'Capped sUSDe / USDT / USD', { ratio: true })).toBe('ratio')
    expect(k('GHO', undefined, { answer: 100_000_000n })).toBe('fixed')
    expect(k('USDtb', 'ONE USD')).toBe('fixed')
    expect(k('mUSD', 'Fixed mUSD/USD')).toBe('fixed')
    expect(k('PT-sUSDE-5FEB2026', 'PT Capped sUSDe USDT/USD linear discount 05FEB2026')).toBe('pt')
    expect(k('PT-USDG-28MAY2026', 'Capped USDG / USD', { cap: true })).toBe('capped')
    expect(k('USDT0', 'Capped USDT/USD', { cap: true })).toBe('capped')
    expect(k('USDX', undefined, { answer: 99_000_000n })).toBe('custom')
    expect(feedAsset('Capped USDT/USD')).toBe('USDT')
  })
})

describe('morphoOracleKind (oracles read on Morpho Ethereum, 2026-12-22)', () => {
  it('tells the kinds apart', () => {
    expect(morphoOracleKind('sUSDe', { shaped: true, vault: true, feeds: [] })).toBe('ratio')
    expect(morphoOracleKind('USDe', { shaped: true, vault: false, feeds: [] })).toBe('fixed')
    expect(morphoOracleKind('reUSD', { shaped: true, vault: false, feeds: ['reUSD/USD exchange rate'] })).toBe('ratio')
    expect(morphoOracleKind('sUSDS', { shaped: true, vault: true, feeds: ['USDS / USD'] })).toBe('ratio')
    expect(morphoOracleKind('USDC', { shaped: true, vault: false, feeds: ['USDC / USD'] })).toBe('market')
    expect(morphoOracleKind('USDe', { shaped: true, vault: false, feeds: ['USDT / USD'] })).toBe('proxy')
    expect(morphoOracleKind('wsrUSD', { shaped: false, vault: false, feeds: [] })).toBe('custom')
    expect(morphoOracleKind('x', undefined)).toBe('custom')
    expect(morphoOracleKind('x', { shaped: true, vault: false, feeds: [undefined] })).toBe('custom')
  })
  it('counts kinds, most frequent first', () => {
    expect(oracleMix(['market', 'ratio', 'ratio'])).toEqual([
      { kind: 'ratio', count: 2 },
      { kind: 'market', count: 1 },
    ])
  })
})
