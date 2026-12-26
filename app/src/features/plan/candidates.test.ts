import { describe, expect, it } from 'vitest'
import { getAddress } from 'viem'
import { getMarket } from '../../config'
import { allocate } from '../../domain/allocation'
import type { Snapshot, SnapReserve } from '../../protocols/aave/snapshot'
import type { V4Reserve } from '../../protocols/aavev4/reserves'
import { depthKey } from '../../protocols/pendle/depth'
import type { PtInfo } from '../../protocols/pendle/pt'
import type { Campaign } from '../../services/merkl'
import { MORPHO_MARKETS } from '../../test/morphoMarkets'
import { USD, emode, reserve } from '../../test/testReserves'
import { LADDER, lendingCandidates, loopCandidates, planCandidates, ptCandidates, savingsCandidates, type PlanSources } from './candidates'

const NOW_MS = Date.UTC(2026, 11, 16)
const NOW = NOW_MS / 1000
const DAY = 86_400
const base = getMarket('base')
const opts = { amountUsd: 100_000, targetHf: 1.05, horizonDays: 180, nowMs: NOW_MS }

const irm = { optimal: 0.9, base: 0, slope1: 0.06, slope2: 0.6, reserveFactor: 0.1 }
// USDC: 10 M in the pool, 8 M borrowed; sUSDe: 8 % of its own, borrowable against in eMode 1
const usdc: SnapReserve = {
  ...reserve(0, 'USDC', { cashBase: 2_000_000n * USD, totalSupplyBase: 10_000_000n * USD, totalDebtBase: 8_000_000n * USD }),
  irm,
  // the curve's rates at 80 % utilisation, so that it is used
  borrowApy: Math.expm1(0.06 * (0.8 / 0.9)),
  supplyApy: Math.expm1(0.06 * (0.8 / 0.9) * 0.8 * 0.9),
}
const susde = reserve(1, 'sUSDe', { price: 120_000_000n, native: { apy: 0.08, source: 'pendle' }, supplyApy: 0, ltv: 7200, lt: 7500 })
const snapshot = (reserves: SnapReserve[] = [usdc, susde]): Snapshot => ({ market: base, reserves, emodes: [emode(1, [1], [0])], premiumBps: 0n })

const campaign = (o: Partial<Campaign>): Campaign => ({
  name: 'c',
  kind: 'supply',
  apr: 0.02,
  token: usdc.aToken.toLowerCase(),
  tokens: [],
  forbiddenBorrows: [],
  conditional: false,
  ...o,
})

const sources = (o: Partial<PlanSources> = {}): PlanSources => ({
  snapshotData: [snapshot()],
  chainIds: [base.chain.id],
  merklData: [[]],
  morphoNets: [],
  morphoListData: [],
  morphoPts: [],
  morphoMerklData: [],
  depths: new Map(),
  ...o,
})

const ptInfo = (token: string, expiry: number, impliedApy?: number, market = '0x00000000000000000000000000000000000000f1'): PtInfo => ({
  pt: getAddress(token),
  sy: getAddress('0x0000000000000000000000000000000000000001'),
  yt: getAddress('0x0000000000000000000000000000000000000002'),
  expiry,
  expired: false,
  tokensIn: [],
  tokensOut: [],
  market: getAddress(market),
  impliedApy,
})

describe('loopCandidates', () => {
  it('keeps the stable loops, measured along the ladder: the APY falls as the amount grows', () => {
    const loops = loopCandidates(sources(), opts)
    // USDC against sUSDe too (it loses money, the allocation leaves it)
    expect(loops.map((l) => l.label)).toEqual(['sUSDe / USDC', 'USDC / sUSDe'])
    const loop = loops[0]
    expect(loop).toMatchObject({ kind: 'loop', family: 'Ethena', label: 'sUSDe / USDC', place: 'Aave · Base', notes: ['eMode cat 1'] })
    expect(loop.open).toMatchObject({ protocol: 'aave', marketId: 'base', collateral: susde.token.address, debt: usdc.token.address, emode: 1 })
    expect(loop.apyAt(0)).toBeCloseTo(loop.apyToday)
    expect(loop.apyAt(100_000)).toBeLessThan(loop.apyAt(10_000))
    // two swaps of (L − 1) × the capital at 0,05 %
    expect(loop.costShare).toBeCloseTo(2 * (loop.leverage! - 1) * 0.0005)
    expect(LADDER).toHaveLength(7)
  })

  it('shares the debt reserve’s cash and the collateral’s supply cap between lines', () => {
    const [loop] = loopCandidates(sources(), opts)
    expect(loop.shares).toEqual([
      { key: `aave:base:${usdc.token.address}:borrow`, perUsd: loop.leverage! - 1, roomUsd: 2_000_000 },
      { key: `aave:base:${susde.token.address}:supply`, perUsd: loop.leverage!, roomUsd: expect.any(Number) },
    ])
    const [lend] = lendingCandidates(sources(), opts)
    expect(lend.shares).toEqual([{ key: `aave:base:${usdc.token.address}:supply`, perUsd: 1, roomUsd: expect.any(Number) }])
  })

  it('measures a loop only up to its capacity', () => {
    // 2 M of cash at about 13x: some 150 000 $ of capital, under the 1/2 and 1 steps of a 1 M plan
    const [loop] = loopCandidates(sources(), { ...opts, amountUsd: 1_000_000 })
    expect(loop.capacityUsd).toBeLessThan(250_000)
    expect(loop.apyAt(1_000_000)).toBeCloseTo(loop.apyAt(125_000))
  })

  it('leaves out loops between assets that are not both USD stablecoins', () => {
    const weth = reserve(2, 'WETH', { price: 3000n * USD, native: { apy: 0.03, source: 'aave' } })
    expect(loopCandidates(sources({ snapshotData: [snapshot([usdc, weth])] }), opts)).toEqual([])
  })

  it('counts a dated Merkl bonus only until it ends within the horizon', () => {
    // borrow-side bonus on USDC, ending in 45 days: a quarter of the 180-day horizon
    const bonus = campaign({ kind: 'borrow', token: usdc.variableDebtToken.toLowerCase(), apr: 0.04, endsAt: NOW + 45 * DAY })
    const without = loopCandidates(sources(), opts)[0]
    const withBonus = loopCandidates(sources({ merklData: [[bonus]] }), opts)[0]
    const L = without.leverage!
    expect(withBonus.apyToday - without.apyToday).toBeCloseTo(0.04 * (L - 1) * 0.25)
    expect(withBonus.rewardsEnd).toBe(NOW + 45 * DAY)
  })

  it('keeps the listed stable Morpho markets with their PT yield until maturity', () => {
    const usd3 = MORPHO_MARKETS.find((m) => m.collateral.symbol.startsWith('PT-USD3'))!
    const pts = new Map([[usd3.collateral.address.toLowerCase(), ptInfo(usd3.collateral.address, NOW + 90 * DAY, 0.1)]])
    const src = sources({
      snapshotData: [],
      morphoNets: [{ chain: { id: 1 }, label: 'Ethereum' }],
      morphoListData: [[usd3]],
      morphoPts: [pts],
      morphoMerklData: [[]],
    })
    const [loop] = loopCandidates(src, opts)
    expect(loop).toMatchObject({ label: `${usd3.collateral.symbol} / USDC`, place: 'Morpho · Ethereum', maturity: NOW + 90 * DAY })
    expect(loop.open).toMatchObject({ protocol: 'morpho', market: usd3 })
    // PT costs, and a yield counted for the 90 days to maturity only
    expect(loop.costShare).toBeCloseTo(2 * (loop.leverage! - 1) * 0.003)
    const fullYear = loopCandidates(src, { ...opts, horizonDays: 90 })[0]
    expect(loop.apyToday).toBeCloseTo(fullYear.apyToday * 0.5)
  })

  it('shares a PT’s Pendle pool between the PT held and the loops on it', () => {
    const usd3 = MORPHO_MARKETS.find((m) => m.collateral.symbol.startsWith('PT-USD3'))!
    const pts = new Map([[usd3.collateral.address.toLowerCase(), ptInfo(usd3.collateral.address, NOW + 90 * DAY, 0.1)]])
    const depths = new Map([[depthKey(1, usd3.collateral.address), { buyUsd: 800_000, sellUsd: 600_000 }]])
    const src = sources({
      snapshotData: [],
      morphoNets: [{ chain: { id: 1 }, label: 'Ethereum' }],
      morphoListData: [[usd3]],
      morphoPts: [pts],
      morphoMerklData: [[]],
      depths,
    })
    const [loop] = loopCandidates(src, opts)
    const [pt] = ptCandidates(src, opts)
    const key = `pendle:${depthKey(1, usd3.collateral.address)}`
    expect(loop.shares).toEqual([{ key, perUsd: loop.leverage, roomUsd: 600_000 }])
    expect(pt.shares).toEqual([{ key, perUsd: 1, roomUsd: 600_000 }])
  })
})

describe('ptCandidates', () => {
  const ptReserve = (expiry: number): SnapReserve => ({
    ...reserve(3, 'PT-sUSDE-25MAR2027', { price: 97_000_000n }),
    pt: ptInfo('0x00000000000000000000000000000000000000e3', expiry, 0.09),
  })

  it('holds a PT at its implied APY, as much as its Pendle pool takes both ways', () => {
    const r = ptReserve(NOW + 365 * DAY)
    const depths = new Map([[depthKey(base.chain.id, r.pt!.pt), { buyUsd: 2_000_000, sellUsd: 500_000 }]])
    const [pt] = ptCandidates(sources({ snapshotData: [snapshot([usdc, r])], depths }), opts)
    expect(pt).toMatchObject({ kind: 'pt', family: 'Ethena', capacityUsd: 500_000, place: 'Pendle · Base', maturity: NOW + 365 * DAY })
    expect(pt.apyAt(1e6)).toBeCloseTo(0.09)
    // sold after the horizon: entry and exit swaps
    expect(pt.costShare).toBeCloseTo(0.006)
    expect(pt.url).toContain('pendle.finance')
  })

  it('redeems at maturity within the horizon: no exit swap, no yield after it', () => {
    const r = ptReserve(NOW + 60 * DAY)
    const depths = new Map([[depthKey(base.chain.id, r.pt!.pt), { buyUsd: 1e6, sellUsd: 1e6 }]])
    const [pt] = ptCandidates(sources({ snapshotData: [snapshot([usdc, r])], depths }), opts)
    expect(pt.costShare).toBeCloseTo(0.003)
    expect(pt.apyToday).toBeCloseTo(0.09 / 3)
  })

  it('leaves out a PT priced like another asset', () => {
    const r = { ...ptReserve(NOW + 365 * DAY), token: { ...ptReserve(0).token, symbol: 'PT-kHYPE-25MAR2027' }, price: 40n * USD }
    const depths = new Map([[depthKey(base.chain.id, r.pt!.pt), { buyUsd: 1e6, sellUsd: 1e6 }]])
    expect(ptCandidates(sources({ snapshotData: [snapshot([usdc, r])], depths }), opts)).toEqual([])
  })

  it('needs a Pendle pool measured, a market and an APY, and no maturity passed', () => {
    const r = ptReserve(NOW + 365 * DAY)
    expect(ptCandidates(sources({ snapshotData: [snapshot([usdc, r])] }), opts)).toEqual([])
    const expired = ptReserve(NOW - DAY)
    const depths = new Map([[depthKey(base.chain.id, expired.pt!.pt), { buyUsd: 1e6, sellUsd: 1e6 }]])
    expect(ptCandidates(sources({ snapshotData: [snapshot([usdc, expired])], depths }), opts)).toEqual([])
  })
})

describe('savingsCandidates', () => {
  it('holds each yield-bearing stable once, at the best yield found', () => {
    const v4sUsde = { chainId: 1, network: 'Ethereum', token: { symbol: 'sUSDe' }, underlyingApy: 0.09, price: 120_000_000n } as unknown as V4Reserve
    const [s, ...rest] = savingsCandidates(sources({ v4Data: [v4sUsde] }))
    expect(rest).toEqual([])
    expect(s).toMatchObject({ key: 'savings:susde', kind: 'savings', family: 'Ethena', apyToday: 0.09, place: 'Ethereum', capacityUsd: Infinity })
    expect(s.costShare).toBeCloseTo(0.001)
  })
})

describe('lendingCandidates', () => {
  it('lends the stables without a yield of their own, at the rate after the deposit, with the plain Merkl supply bonus', () => {
    const bonus = campaign({ apr: 0.02 })
    const conditional = campaign({ apr: 0.5, conditional: true })
    const [lend, ...rest] = lendingCandidates(sources({ merklData: [[bonus, conditional]] }), opts)
    expect(rest).toEqual([])
    expect(lend).toMatchObject({ kind: 'lending', family: 'Circle', label: 'USDC', liquidUsd: 2_000_000, notes: ['bonus Merkl'] })
    expect(lend.apyToday).toBeCloseTo(usdc.supplyApy + 0.02)
    // more cash in the pool, lower utilisation: a lower rate
    expect(lend.apyAt(1_000_000)).toBeLessThan(lend.apyAt(1_000))
    expect(lend.url).toContain('app.aave.com')
  })

  it('stops at the supply cap', () => {
    const capped = { ...usdc, config: { ...usdc.config, supplyCap: 10_500_000n } }
    const [lend] = lendingCandidates(sources({ snapshotData: [snapshot([capped, susde])] }), opts)
    expect(lend.capacityUsd).toBeCloseTo(500_000)
  })

  it('lends on Aave v4 once per hub asset', () => {
    const v4 = (spoke: string, supplyRewardApy: number): V4Reserve => ({
      chainId: 1,
      network: 'Ethereum',
      reserveId: 0,
      hub: 'Core',
      spoke: { name: spoke, address: '0x00000000000000000000000000000000000000a1' },
      token: { address: '0x00000000000000000000000000000000000000c1', symbol: 'USDT', name: 'USDT', decimals: 6 },
      price: USD,
      supplyApy: 0.03,
      underlyingApy: 0,
      borrowApy: 0.04,
      supplyRewardApy,
      borrowRewardApy: 0,
      ending: { supply: { apy: 0 }, borrow: { apy: 0 } },
      collateralFactor: 0,
      collateralRisk: 0,
      canCollateral: false,
      canBorrow: true,
      borrowableUsd: 1e6,
      suppliableUsd: 1e6,
    })
    const list = lendingCandidates(sources({ snapshotData: [], v4Data: [v4('Main', 0), v4('Bluechip', 0.01)] }), opts)
    expect(list).toHaveLength(1)
    expect(list[0]).toMatchObject({ family: 'Tether', place: 'Aave v4 · Ethereum', apyToday: 0.04, notes: ['spoke Bluechip', 'bonus Merkl'] })
  })
})

describe('planCandidates', () => {
  it('feeds the allocation: the loop first, the rest on USDC lending under the issuer cap', () => {
    const plan = allocate(planCandidates(sources(), opts), { amountUsd: 100_000, liquidShare: 0.1, familyCap: 0.5, horizonDays: 180 })
    const byKind = Object.fromEntries(plan.lines.map((l) => [l.candidate.kind, l.usd]))
    // Ethena (the loop and sUSDe held) at most half; 10 % liquid on USDC lending
    expect(plan.exposure.find((e) => e.family === 'Ethena')!.share).toBeLessThanOrEqual(0.5 + 1e-9)
    expect(byKind.loop).toBeGreaterThan(0)
    expect(byKind.lending).toBeGreaterThanOrEqual(10_000)
    expect(plan.placedUsd + plan.unplaced.reduce((s, u) => s + u.usd, 0)).toBeCloseTo(100_000)
  })
})
