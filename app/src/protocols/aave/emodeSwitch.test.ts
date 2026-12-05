import { describe, expect, it } from 'vitest'
import { emodeOptions, type EModeHolding } from './emodeSwitch'
import { emode, reserve, USD } from '../../test/testReserves'
import type { EModeCategory } from './useMarket'

// Azerty's Plasma position on 2026-12-05: ≈3 527 $ USDe as collateral, ≈3 123 $ USDT0 of debt, eMode 21, HF 1.0513.
const USDe = reserve(1, 'USDe', { ltv: 0, lt: 0 })
const USDT0 = reserve(2, 'USDT0')
const GHO = reserve(3, 'GHO')
const WETH = reserve(4, 'WETH')
const reserves = [USDe, USDT0, GHO, WETH]
const categories = [emode(21, [1], [2, 3], 9110, 9310), emode(13, [1], [2], 9100, 9300), emode(2, [1], [3], 9000, 9200)]
const holdings: EModeHolding[] = [
  { reserve: USDe, suppliedBase: 3527n * USD, borrowedBase: 0n, asCollateral: true },
  { reserve: USDT0, suppliedBase: 0n, borrowedBase: 3123n * USD, asCollateral: false },
]
const position = { holdings, healthFactor: 1.0513, eModeCategory: 21 }
const byId = (cats: EModeCategory[] = categories) => new Map(emodeOptions(cats, reserves, position).map((o) => [o.id, o]))

describe('emodeOptions', () => {
  it('scales the health factor by the change of liquidation threshold', () => {
    const o = byId().get(13)!
    expect(o.blocks).toEqual([])
    expect(o.healthFactor).toBeCloseTo((1.0513 * 9300) / 9310, 6)
    expect(o.ltvBps).toBe(9100)
    expect(o.maxLeverage).toBeCloseTo(1 / 0.09, 6)
  })
  it('refuses a category where a debt is not borrowable', () => {
    expect(byId().get(2)!.blocks).toEqual(['USDT0 non empruntable'])
  })
  it('refuses leaving eMode when the collateral has no LTV outside it, and the health factor would fall under 1', () => {
    expect(byId().get(0)!.blocks).toEqual(['USDe sans LTV (collatéral refusé)', 'health factor sous 1'])
  })
  it('refuses a category where the collateral is listed with LTV 0', () => {
    const zero = { ...emode(5, [1], [2], 9500, 9700), ltvZeroBitmap: 1n << 1n }
    expect(byId([...categories, zero]).get(5)!.blocks).toEqual(['USDe sans LTV (collatéral refusé)'])
  })
  it('refuses a switch that would take the health factor under 1', () => {
    const low = emode(7, [1], [2], 8000, 8500)
    expect(byId([...categories, low]).get(7)!.blocks).toEqual(['health factor sous 1'])
  })
  it('skips the collateral check on a pool before Aave v3.2 (SparkLend)', () => {
    const legacy = categories.map((c) => ({ ...c, legacy: true as const }))
    expect(byId(legacy).get(0)!.blocks).toEqual(['health factor sous 1'])
  })
  it('lists the tokens each category accepts, the account’s own first', () => {
    const o = byId().get(21)!
    expect(o.collaterals).toEqual([{ symbol: 'USDe', held: true }])
    expect(o.borrowables).toEqual([
      { symbol: 'USDT0', held: true },
      { symbol: 'GHO', held: false },
    ])
    // outside eMode: every reserve with an LTV, every borrowable reserve
    expect(
      byId()
        .get(0)!
        .collaterals.map((a) => a.symbol),
    ).toEqual(['GHO', 'USDT0', 'WETH'])
  })
  it('puts the current category first, then the allowed ones by health factor, then the refused ones', () => {
    expect(emodeOptions(categories, reserves, position).map((o) => o.id)).toEqual([21, 13, 2, 0])
  })
})
