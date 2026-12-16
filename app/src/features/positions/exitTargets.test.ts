import { describe, expect, it } from 'vitest'
import { MORPHO_NETWORKS, getMarket, getMorphoNet, getV4Net, type Token } from '../../config'
import { USD, addr, reserve } from '../../test/testReserves'
import type { Snapshot } from '../../protocols/aave/snapshot'
import type { V4SpokePosition } from '../../protocols/aavev4/positions'
import { MORPHO_MARKETS } from '../../test/morphoMarkets'
import { aaveExitTarget, morphoExitTarget, v4ExitTarget } from './exitTargets'
import type { Holding } from './positionSummary'

const usde = reserve(1, 'USDe')
const usdt0 = reserve(2, 'USDT0')
const gho = reserve(3, 'GHO')
const usdc = reserve(4, 'USDC')
const market = getMarket('plasma')
const snapshot = { market, reserves: [usde, usdt0, gho, usdc], emodes: [], premiumBps: 0n } as Snapshot
const hold = (r: typeof usde, suppliedBase: bigint, borrowedBase: bigint, asCollateral?: boolean): Holding => ({
  reserve: r,
  supplied: suppliedBase * 10n ** 10n,
  borrowed: borrowedBase * 10n ** 10n,
  suppliedBase,
  borrowedBase,
  asCollateral,
})

describe('exit targets (A13)', () => {
  it('Aave v3: biggest collateral against biggest debt, hubs from the market', () => {
    const t = aaveExitTarget(market, snapshot, [
      hold(usde, 3_500n * USD, 0n),
      hold(usdc, 10n * USD, 0n),
      hold(gho, 0n, 1_000n * USD),
      hold(usdt0, 0n, 2_000n * USD),
    ])!
    expect(t).toMatchObject({ protocol: 'aave', chainId: market.chain.id, place: 'plasma', collateral: usde.token, debt: usdt0.token, debtBase: 2_000n * USD })
    expect(t.sides).toEqual({ collateral: usde.side, debt: usdt0.side })
    expect(t.taker).toBe(market.quoteTaker)
    expect(t.hubs.map((h) => h.symbol)).toEqual(['USDC', 'USDT0'])
  })

  it('Aave v3: the executor this browser deployed is the taker; a supply outside collateral is not sold', () => {
    const local = { plasma: addr(0xe1) }
    const t = aaveExitTarget(market, snapshot, [hold(usdc, 9_000n * USD, 0n, false), hold(usde, 3_500n * USD, 0n), hold(usdt0, 0n, 2_000n * USD)], local)!
    expect(t.taker).toBe(getMarket('plasma', local).quoteTaker)
    expect(t.collateral).toBe(usde.token)
  })

  it('Aave v3: nothing to measure without debt, or a loop on one token', () => {
    expect(aaveExitTarget(market, snapshot, [hold(usde, 3_500n * USD, 0n)])).toBeUndefined()
    expect(aaveExitTarget(market, snapshot, [hold(usde, 3_500n * USD, 2_000n * USD)])).toBeUndefined()
  })

  it('Morpho: the market oracle prices the debt in dollars', () => {
    const m = MORPHO_MARKETS[0]
    const hubs: Token[] = [usdc.token]
    // oracle price 1e36 = one collateral unit worth one loan unit (both scaled to their decimals)
    const price = 10n ** BigInt(36 + m.loan.decimals - m.collateral.decimals)
    const t = morphoExitTarget(m, price, 1_000n * 10n ** BigInt(m.loan.decimals), hubs)!
    expect(t).toMatchObject({ protocol: 'morpho', place: m.id, collateral: m.collateral, debt: m.loan, hubs })
    expect(Number(t.debtBase) / 1e8).toBeCloseTo(1_000 * (m.loanUsd || 1), 0)
    expect(t.taker).toBe(getMorphoNet(MORPHO_NETWORKS.find((n) => n.chain.id === m.chainId)!.id).quoteTaker)
    expect(morphoExitTarget(m, price, 0n, hubs)).toBeUndefined()
  })

  it('Aave v4: per spoke, its own executor entry', () => {
    const tok = (n: number, symbol: string, decimals: number) => ({ address: addr(n), symbol, name: symbol, decimals })
    const base = { chainId: 1, network: 'Ethereum', spoke: { name: 'Bluechip', address: '0xA37e7cdC557f3C7f745FB3F337b6439979662c46' as const }, hub: 'Core' }
    const r = (id: number, token: ReturnType<typeof tok>, price: bigint) =>
      ({ ...base, reserveId: id, token, price, collateralFactor: 0.9 }) as unknown as V4SpokePosition['holdings'][number]['reserve']
    const c = r(1, tok(0xc1, 'sUSDe', 18), 12n * 10n ** 7n)
    const d = r(2, tok(0xd1, 'USDC', 6), USD)
    const p: V4SpokePosition = {
      chainId: 1,
      spoke: base.spoke,
      healthFactor: 1.1,
      riskPremium: 0,
      holdings: [
        { reserve: c, supplied: 1n, debt: 0n, collateral: true, suppliedBase: 3_000n * USD, debtBase: 0n },
        { reserve: d, supplied: 0n, debt: 1n, collateral: false, suppliedBase: 0n, debtBase: 2_000n * USD },
      ],
    }
    const t = v4ExitTarget(p, [])!
    expect(t).toMatchObject({ protocol: 'aavev4', place: base.spoke.address, debtBase: 2_000n * USD })
    expect(t.sides).toEqual({ collateral: { price: 12n * 10n ** 7n, decimals: 18 }, debt: { price: USD, decimals: 6 } })
    // a Sentora spoke: the Sentora entry's executor
    expect(t.taker).toBe(getV4Net('v4-ethereum-sentora').quoteTaker)
  })
})
