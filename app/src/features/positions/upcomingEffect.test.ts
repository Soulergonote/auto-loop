import { describe, expect, it } from 'vitest'
import { USD, reserve } from '../../test/testReserves'
import type { Reading, ReserveReading } from '../../protocols/aave/changesSimulate'
import { changeEffect, hfMove, holdingsAt } from './upcomingEffect'
import type { Holding } from './positionSummary'

const RAY = 10n ** 27n
/** a ray APR whose compounded APY is about `apr` (close enough for the tests) */
const rate = (apr: number) => (BigInt(Math.round(apr * 1e9)) * RAY) / 10n ** 9n
/** an Aave configuration bitmap: LTV, threshold, decimals 18, active, borrowing on, plus flags */
const config = (ltv: number, lt: number, o: { frozen?: boolean; paused?: boolean; borrowing?: boolean } = {}) =>
  BigInt(ltv) |
  (BigInt(lt) << 16n) |
  (10_500n << 32n) |
  (18n << 48n) |
  (1n << 56n) |
  ((o.frozen ? 1n : 0n) << 57n) |
  ((o.borrowing === false ? 0n : 1n) << 58n) |
  ((o.paused ? 1n : 0n) << 60n)

const USDE = reserve(1, 'USDe', { supplyApy: 0.04, ltv: 9000, lt: 9300 })
const GHO = reserve(2, 'GHO', { borrowApy: 0.07 })
const holdings: Holding[] = [
  { reserve: USDE, supplied: 0n, borrowed: 0n, suppliedBase: 10_000n * USD, borrowedBase: 0n, asCollateral: true },
  { reserve: GHO, supplied: 0n, borrowed: 0n, suppliedBase: 0n, borrowedBase: 9_000n * USD, asCollateral: false },
]
const side = (o: Partial<ReserveReading> = {}): ReserveReading => ({
  configuration: config(9000, 9300),
  liquidityRate: rate(0.04),
  borrowRate: 0n,
  price: USD,
  ...o,
})
const reading = (o: { hf?: number; usde?: Partial<ReserveReading>; gho?: Partial<ReserveReading>; emode?: Reading['emode'] } = {}): Reading => ({
  hf: o.hf ?? 1.051,
  reserves: {
    [USDE.token.address.toLowerCase()]: side(o.usde),
    [GHO.token.address.toLowerCase()]: side({ liquidityRate: rate(0.03), borrowRate: rate(0.07), ...o.gho }),
  },
  emode: o.emode,
})
/** the lines with plain spaces (the app puts a no-break space before units) */
const plain = (lines: string[]) => lines.map((l) => l.replace(/\u00a0/g, ' '))
const inEMode = (lt: number, ltv = lt - 200, bitmap = 0b110n) => ({ ltvBps: ltv, liquidationThresholdBps: lt, collateralBitmap: bitmap })

describe('effect of an upcoming change on a position', () => {
  it('nothing moved: no line, untouched (health factor noise from accrued interest ignored)', () => {
    const e = changeEffect(reading(), reading({ hf: 1.0510001 }), holdings)
    expect(plain(e.lines)).toEqual([])
    expect(e.touches).toBe(false)
    expect(e.hfDrops).toBe(false)
    expect(e.liquidates).toBe(false)
    expect(hfMove(e)).toBe('inchangé (1.051)')
    expect(e.apyAfter).toBeCloseTo(e.apyBefore, 10)
  })

  it('an eMode threshold cut: the line, the health factor before and after', () => {
    const e = changeEffect(reading({ emode: inEMode(9310) }), reading({ hf: 1.044, emode: inEMode(9250, 9110) }), holdings, { emodeLabel: 'USDe Stablecoins' })
    expect(plain(e.lines)).toEqual(['Seuil de liquidation de l’eMode « USDe Stablecoins » : 93.1 % → 92.5 %'])
    expect(e.touches).toBe(true)
    expect(e.hfDrops).toBe(true)
    expect(hfMove(e)).toBe('1.051 → 1.044')
  })

  it('inside the eMode, the reserve’s own threshold does not count; outside, it does', () => {
    const cut = { usde: { configuration: config(9000, 9000) } }
    expect(changeEffect(reading({ emode: inEMode(9310) }), reading({ ...cut, emode: inEMode(9310) }), holdings).lines).toEqual([])
    expect(plain(changeEffect(reading(), reading(cut), holdings).lines)).toEqual(['Seuil de liquidation de USDe : 93 % → 90 %'])
  })

  it('a collateral taken out of the eMode', () => {
    const e = changeEffect(reading({ emode: inEMode(9310) }), reading({ hf: 0.98, emode: inEMode(9310, 9110, 0b100n) }), holdings, { emodeLabel: 'Stables' })
    expect(plain(e.lines)).toEqual(['USDe ne compte plus dans l’eMode « Stables » : son seuil retombe à celui hors eMode'])
    expect(e.liquidates).toBe(true)
  })

  it('rates the position earns or pays, and the net APY after', () => {
    const e = changeEffect(reading(), reading({ usde: { liquidityRate: rate(0.039) }, gho: { borrowRate: rate(0.08), liquidityRate: rate(0.01) } }), holdings)
    expect(plain(e.lines)).toEqual(['Taux de dépôt de USDe : 4.08 % → 3.98 %', 'Taux d’emprunt de GHO : 7.25 % → 8.33 %'])
    // 10 000 $ at 3.98 %, 9 000 $ at 8.33 %, on 1 000 $ of equity: down about 10.7 points
    expect(e.apyBefore - e.apyAfter).toBeCloseTo(0.107, 2)
  })

  it('a price move, a frozen collateral, a paused reserve, borrowing switched off on the debt', () => {
    const e = changeEffect(
      reading(),
      reading({
        usde: { price: 99_500_000n, configuration: config(9000, 9300, { frozen: true }) },
        gho: { configuration: config(9000, 9300, { paused: true, borrowing: false }) },
      }),
      holdings,
    )
    expect(plain(e.lines)).toEqual([
      'USDe gelé : plus de nouveau dépôt ni d’emprunt',
      'Prix de USDe : 1.00 $ → 0.995 $ (−0.50 %)',
      'GHO en pause : ni retrait, ni remboursement, ni liquidation',
      'Emprunt de GHO coupé : la dette reste, on ne peut plus l’augmenter',
    ])
  })

  it('moves holdings to a reading’s prices and rates', () => {
    const [usde] = holdingsAt(holdings, reading({ usde: { price: 99_000_000n } }))
    expect(usde.suppliedBase).toBe(9_900n * USD)
    expect(usde.reserve.supplyApy).toBeCloseTo(0.0408, 4)
  })
})
