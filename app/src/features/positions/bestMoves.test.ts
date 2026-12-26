import { describe, expect, it } from 'vitest'
import { aaveMoves, earningOf, mainPair, morphoRefinances, v4Refinances, type AavePositionInput } from './bestMoves'
import { summarizePosition, type Holding } from './positionSummary'
import { earningApy } from '../../domain/bestMove'
import { USD, addr, emode, reserve } from '../../test/testReserves'
import { toCampaign } from '../../services/merkl'
import type { Snapshot, SnapReserve } from '../../protocols/aave/snapshot'
import type { MorphoMarket } from '../../protocols/morpho/markets'
import type { V4Reserve } from '../../protocols/aavev4/reserves'
import { GAS_UNITS, GAS_UNITS_MOVE } from '../../domain/economics'
import { fmtLltv } from '../../ui/format'

const NOW = 1_800_000_000_000
const usde = reserve(0, 'USDe', { supplyApy: 0.02, ltv: 0, lt: 0, native: { apy: 0.04, source: 'rate' } as SnapReserve['native'] })
const usdc = reserve(1, 'USDC', { borrowApy: 0.05 })
const usdt = reserve(2, 'USDT', { borrowApy: 0.03 })
const susde = reserve(3, 'sUSDe', { supplyApy: 0, ltv: 0, lt: 0, price: 120_000_000n, native: { apy: 0.07, source: 'rate' } as SnapReserve['native'] })
const thin = reserve(4, 'USDS', { borrowApy: 0.01, cashBase: 100n * USD })
// eMode 1: USDe and sUSDe as collateral at 93 / 95 %, USDC USDT USDS borrowable; eMode 2: USDe only, USDC only, 90 / 92 %
const stable = emode(1, [0, 3], [1, 2, 4])
const narrow = { ...emode(2, [0], [1], 9000, 9200), label: 'étroit' }

const snapshot = (reserves: SnapReserve[] = [usde, usdc, usdt, susde, thin]): Snapshot => ({
  market: { id: 'plasma', chain: { id: 9745 } } as Snapshot['market'],
  reserves,
  emodes: [stable, narrow],
  premiumBps: 5n,
})

const hold = (r: SnapReserve, suppliedUsd: number, borrowedUsd: number): Holding => ({
  reserve: r,
  supplied: 0n,
  borrowed: 0n,
  suppliedBase: BigInt(suppliedUsd) * USD,
  borrowedBase: BigInt(borrowedUsd) * USD,
})

// a 10x USDe / USDC loop on 10 000 $ of equity in eMode 1: HF = 0.95 × 100k / 90k
const loop = [hold(usde, 100_000, 0), hold(usdc, 0, 90_000)]
const HF = (0.95 * 100_000) / 90_000
const input = (o: Partial<AavePositionInput> = {}): AavePositionInput => ({
  snapshot: snapshot(),
  holdings: loop,
  healthFactor: HF,
  eModeCategory: 1,
  nowMs: NOW,
  ...o,
})
const find = (set: ReturnType<typeof aaveMoves>, key: string) => set.candidates.find((c) => c.key === key)

describe('the position as it is', () => {
  it('splits what it earns into rates, own yield and each campaign with its end', () => {
    const campaign = toCampaign({
      type: 'AAVE_SUPPLY',
      action: 'LEND',
      name: 'x',
      identifier: usde.aToken,
      explorerAddress: usde.aToken,
      apr: 1,
      tokens: [],
      liveCampaigns: 1,
      campaigns: [{ endTimestamp: NOW / 1000 + 10 * 86_400 }],
    } as never)!
    const s = summarizePosition(loop, [campaign], HF, NOW)
    const e = earningOf(s, NOW)
    expect(e.base).toBeCloseTo(s.ratesApy + s.nativeApy)
    expect(e.rewards).toHaveLength(1)
    expect(e.rewards[0].apy).toBeCloseTo(0.01 * 10)
    expect(earningApy(e)).toBeCloseTo(s.apy)
  })
  it('works on the biggest collateral and debt', () => {
    const p = mainPair([hold(usdt, 0, 10), ...loop, hold(susde, 50, 0)])
    expect(p.collateral?.reserve.token.symbol).toBe('USDe')
    expect(p.debt?.reserve.token.symbol).toBe('USDC')
  })
})

describe('moves inside the pool', () => {
  const set = aaveMoves(input())

  it('moves the debt to a cheaper asset, same health factor, swapping the whole debt', () => {
    const m = find(set, `debt-${usdt.token.address}`)!
    expect(m.kind).toBe('debt')
    expect(m.healthFactor).toBeCloseTo(HF)
    // 10x: 4 % + 2 % on 100k, 3 % on 90k instead of 5 %
    const now = earningOf(summarizePosition(loop, undefined, HF, NOW))
    expect(m.after.base - now.base).toBeCloseTo((0.02 * 90_000) / 10_000)
    expect(m.swappedUsd).toBe(90_000)
    expect(m.swapKind).toBe('stable')
    expect(m.premiumUsd).toBe(0)
    expect(m.gasUnits).toBe(GAS_UNITS.swapDebt)
    expect(m.open).toEqual({ venue: 'aave', tab: 'debt', target: usdt.token.address })
  })

  it('leaves out a debt asset without the cash to lend it, and says why', () => {
    expect(find(set, `debt-${thin.token.address}`)).toBeUndefined()
    expect(set.excluded).toContainEqual({ kind: 'debt', label: 'USDS', reason: 'liquidité insuffisante' })
  })

  it('moves the collateral, with the flash loan premium and the health factor of the new threshold', () => {
    const m = find(set, `collateral-${susde.token.address}`)!
    // both collaterals at the eMode's 95 %: same health factor
    expect(m.healthFactor).toBeCloseTo(HF)
    expect(m.after.base).toBeCloseTo((0.07 * 100_000 - 0.05 * 90_000) / 10_000)
    expect(m.premiumUsd).toBeCloseTo(100_000 * 0.0005)
    expect(m.swappedUsd).toBe(100_000)
    expect(m.open).toEqual({ venue: 'aave', tab: 'swap', target: susde.token.address })
  })

  it('offers an eMode Aave accepts, same yield, its own health factor', () => {
    const m = find(set, 'emode-2')!
    expect(m.healthFactor).toBeCloseTo((0.92 * 100_000) / 90_000)
    expect(m.after.base).toBeCloseTo(earningOf(summarizePosition(loop, undefined, HF, NOW)).base)
    expect(m.swappedUsd).toBe(0)
    expect(m.gasUnits).toBe(GAS_UNITS_MOVE.emode)
    expect(m.open).toEqual({ venue: 'aave', tab: 'emode', emode: 2 })
    // outside eMode USDe has no LTV: Aave refuses
    expect(find(set, 'emode-0')).toBeUndefined()
    expect(set.excluded).toContainEqual({ kind: 'emode', label: 'Sans eMode', reason: 'refusé par Aave' })
  })

  it('does not offer a move that would leave the health factor under 1.01', () => {
    // 19x: HF 0.95 × 100k / 94.7k ≈ 1.003 in eMode 1 already, 0.97 in the narrow eMode
    const tight = aaveMoves(input({ holdings: [hold(usde, 100_000, 0), hold(usdc, 0, 94_000)], healthFactor: (0.95 * 100_000) / 94_000 }))
    expect(find(tight, 'emode-2')).toBeUndefined()
  })

  it('brings the leverage back to the chosen target out of its band, else to the safety target out of the green zone', () => {
    // HF 1.056 is under the green zone of a correlated pair (1.08): back to the safety target 1.1, as the card offers
    expect(find(set, 'leverage')?.healthFactor).toBe(1.1)
    // inside the band of the chosen target: nothing
    expect(find(aaveMoves(input({ hfTarget: 1.06 })), 'leverage')).toBeUndefined()
    // target 1.2: down from 10x to 1.2 / (1.2 − 0.95) = 4.8x, 52 000 $ repaid
    const m = find(aaveMoves(input({ hfTarget: 1.2 })), 'leverage')!
    expect(m.healthFactor).toBe(1.2)
    expect(m.open).toMatchObject({ venue: 'aave', tab: 'close' })
    expect((m.open as { leverage: number }).leverage).toBeCloseTo(4.8)
    expect(m.swappedUsd).toBeCloseTo(52_000, -1)
    expect(m.premiumUsd).toBeCloseTo(52_000 * 0.0005, -1)
    expect(m.gasUnits).toBe(GAS_UNITS.close)
  })

  it('keeps a v1 contract’s market to the moves it can do, and says why', () => {
    const v1 = aaveMoves(input({ swaps: false }))
    expect(v1.candidates.some((c) => c.kind === 'debt' || c.kind === 'collateral')).toBe(false)
    expect(v1.excluded).toContainEqual({ kind: 'debt', label: 'USDT', reason: 'contrat v1 (à mettre à jour)' })
    expect(find(v1, 'emode-2')).toBeDefined()
  })

  it('has nothing to offer a position without debt', () => {
    expect(aaveMoves(input({ holdings: [hold(usde, 1000, 0)] })).candidates).toEqual([])
  })
})

describe('refinancing to another protocol', () => {
  const market = (o: Partial<MorphoMarket> = {}): MorphoMarket =>
    ({
      id: '0xm1',
      chainId: 9745,
      collateral: usde.token,
      loan: usdc.token,
      collateralUsd: 1,
      loanUsd: 1,
      lltv: 0.915,
      borrowApy: 0.04,
      liquidityUsd: 1_000_000,
      borrowUsd: 4_000_000,
      listed: true,
      ...o,
    }) as MorphoMarket

  it('moves the pair to a Morpho market of the same tokens, at the rate after its borrow', () => {
    const set = morphoRefinances(input(), [market(), market({ id: '0xm2', chainId: 1 }), market({ id: '0xm3', loan: usdt.token })], [])
    expect(set.candidates).toHaveLength(1)
    const m = set.candidates[0]
    expect(m.healthFactor).toBeCloseTo((0.915 * 100_000) / 90_000)
    // the collateral earns only its own 4 %; borrowing 90k raises the rate above 4 %
    expect(m.after.base).toBeLessThan((0.04 * 100_000 - 0.04 * 90_000) / 10_000)
    expect(m.after.base).toBeGreaterThan((0.04 * 100_000 - 0.06 * 90_000) / 10_000)
    expect(m.swappedUsd).toBe(0)
    expect(m.premiumUsd).toBe(0)
    expect(m.open).toMatchObject({ venue: 'morpho' })
  })

  it('leaves out a Morpho market too small or too strict, and a position with other assets', () => {
    const small = morphoRefinances(input(), [market({ liquidityUsd: 1000 })], [])
    expect(small.excluded).toEqual([{ kind: 'morpho', label: `${fmtLltv(0.915)} de LLTV`, reason: 'liquidité insuffisante' }])
    const strict = morphoRefinances(input(), [market({ lltv: 0.86 })], [])
    expect(strict.excluded[0].reason).toBe('health factor trop bas')
    const mixed = morphoRefinances(input({ holdings: [...loop, hold(usdt, 0, 100)] }), [market()], [])
    expect(mixed.excluded[0].reason).toBe('position à plusieurs actifs')
  })

  const v4 = (o: Partial<V4Reserve>): V4Reserve =>
    ({
      chainId: 9745,
      network: 'Plasma',
      spoke: { name: 'Main', address: addr(0x5) },
      reserveId: 0,
      hub: 'Core',
      price: USD,
      supplyApy: 0.01,
      underlyingApy: 0,
      borrowApy: 0.03,
      supplyRewardApy: 0,
      borrowRewardApy: 0,
      ending: { supply: { apy: 0 }, borrow: { apy: 0 } },
      collateralFactor: 0.94,
      collateralRisk: 0.1,
      canCollateral: true,
      canBorrow: true,
      borrowableUsd: 10_000_000,
      suppliableUsd: 10_000_000,
      ...o,
    }) as V4Reserve

  it('moves the pair to an Aave v4 spoke listing both tokens', () => {
    const C = v4({
      reserveId: 3,
      token: { ...usde.token, name: 'USDe' },
      supplyRewardApy: 0.01,
      ending: { supply: { apy: 0.01, endsAt: NOW / 1000 + 20 * 86_400 }, borrow: { apy: 0 } },
    })
    const D = v4({ reserveId: 7, token: { ...usdc.token, name: 'USDC' } })
    const other = v4({ reserveId: 9, spoke: { name: 'Other', address: addr(0x6) }, token: { ...usdc.token, name: 'USDC' } })
    const set = v4Refinances(input(), [C, D, other], () => true)
    expect(set.candidates).toHaveLength(1)
    const m = set.candidates[0]
    expect(m.label).toBe('spoke Main')
    expect(m.healthFactor).toBeCloseTo((0.94 * 100_000) / 90_000)
    // borrow at 3 % × 1.1 (risk premium) before the move's own effect (no curve here)
    expect(m.after.base).toBeCloseTo(((0.01 + 0.04) * 100_000 - 0.033 * 90_000) / 10_000)
    // the 1 % supply reward on 10x ends in 20 days
    expect(m.after.rewards).toEqual([{ apy: expect.closeTo(0.1), days: expect.closeTo(20) }])
    expect(m.open).toEqual({ venue: 'v4', chainId: 9745, spoke: addr(0x5), collateralId: 3, debtId: 7 })
    expect(v4Refinances(input(), [C, D], () => false).candidates).toEqual([])
  })
})
