import { describe, expect, it } from 'vitest'
import { expectedFor, expectedShift, parseExpectedYields, type PendleMarket } from './expectedYield'

const NOW = Date.parse('2026-12-22T00:00:00Z') / 1000
const SUSDE = '0x9D39A5DE30e57443BfF2A8307A4256c8797A3497'
const SUSDE_OFT = '0x211Cc4DD073734dA055fbF44a2b4667d5E5fE5d2'
const USDE = '0x4c9edd5852cd905f086c759e8383e09bff1e68b3'
const M1 = '0x0000000000000000000000000000000000000001'
const M2 = '0x0000000000000000000000000000000000000002'
const M3 = '0x0000000000000000000000000000000000000003'
const market = (address: string, underlying: string, symbol: string, expiry: string, implied: number, interest: number, usd: number): PendleMarket => ({
  address,
  expiry,
  underlyingAsset: { address: underlying, symbol },
  impliedApy: implied,
  underlyingInterestApy: interest,
  liquidity: { usd },
})

describe('expected yield (A16)', () => {
  it('keeps one market per token: deep enough, then long enough, then the deepest', () => {
    const y = parseExpectedYields(
      1,
      [
        // deepest, but matures in 5 days
        market(M1, SUSDE, 'sUSDe', '2026-12-27T00:00:00Z', 0.03, 0.0527, 9e7),
        market(M2, SUSDE, 'sUSDe', '2027-02-25T00:00:00Z', 0.046, 0.0527, 3.8e6),
        market(M3, SUSDE, 'sUSDe', '2027-05-27T00:00:00Z', 0.05, 0.0527, 2e5),
        // expired and broken ones are skipped
        market(M1, USDE, 'USDe', '2026-12-01T00:00:00Z', 0.05, 0, 1e6),
        market(M2, USDE, 'USDe', '2027-02-28T00:00:00Z', 0, 0, 1e6),
      ],
      NOW,
    )
    expect(y.size).toBe(1)
    expect(y.get(`1:${SUSDE.toLowerCase()}`)).toMatchObject({ apy: 0.046, interest: 0.0527, chainId: 1, market: M2, symbol: 'sUSDe' })
    // a pool too small to say anything loses to a deep one, even one close to its maturity
    const thin = parseExpectedYields(
      1,
      [market(M1, SUSDE, 'sUSDe', '2026-12-27T00:00:00Z', 0.03, 0.0527, 9e7), market(M3, SUSDE, 'sUSDe', '2027-05-27T00:00:00Z', 0.05, 0.0527, 5e3)],
      NOW,
    )
    expect(thin.get(`1:${SUSDE.toLowerCase()}`)?.market).toBe(M1)
  })

  it('finds a token by address, else a bridged copy by symbol; never a PT or a token that earns nothing', () => {
    const all = new Map([
      ...parseExpectedYields(1, [market(M2, SUSDE, 'sUSDe', '2027-02-25T00:00:00Z', 0.046, 0.0527, 3.8e6)], NOW),
      ...parseExpectedYields(9745, [market(M3, SUSDE_OFT, 'sUSDe', '2027-01-28T00:00:00Z', 0.0479, 0.0532, 1e6)], NOW),
      ...parseExpectedYields(1, [market(M1, USDE, 'USDe', '2027-02-28T00:00:00Z', 0.0525, 0, 1e6)], NOW),
    ])
    expect(expectedFor(all, { chainId: 9745, address: SUSDE_OFT, symbol: 'sUSDe' }, 0.05, NOW)).toMatchObject({ chainId: 9745, apy: 0.0479 })
    // Arbitrum sUSDe: no market there, the deepest copy elsewhere
    expect(expectedFor(all, { chainId: 42161, address: SUSDE_OFT, symbol: 'sUSDe' }, 0.05, NOW)).toMatchObject({ chainId: 1, apy: 0.046 })
    // USDe earns no interest: its implied APY prices points
    expect(expectedFor(all, { chainId: 1, address: USDE, symbol: 'USDe' }, 0, NOW)).toBeUndefined()
    expect(expectedFor(all, { chainId: 1, address: M1, symbol: 'PT-sUSDE-25FEB2027' }, 0.05, NOW)).toBeUndefined()
    expect(expectedFor(all, { chainId: 1, address: M1, symbol: 'wstETH' }, 0.03, NOW)).toBeUndefined()
  })

  it('shifts the net APY by the gap between expected and current yields, at the leverage of each leg', () => {
    const e = (apy: number) => ({ apy, interest: apy, expiry: NOW + 1e7, chainId: 1, market: M1, symbol: 'x', liquidityUsd: 1e6 }) as const
    const parts = { leverage: 5, deposit: 0, native: 0.0527, borrow: 0.06, debtNative: 0, rewards: 0 }
    expect(expectedShift(parts, e(0.046))).toBeCloseTo((0.046 - 0.0527) * 5)
    // a yield-bearing debt token (Aave): its own expected yield costs at leverage − 1
    expect(expectedShift({ ...parts, debtNative: 0.034 }, e(0.046), e(0.028))).toBeCloseTo((0.046 - 0.0527) * 5 - (0.028 - 0.034) * 4)
    // a PT collateral is already fixed; a debt token with no own yield counted is left alone
    expect(expectedShift({ ...parts, nativeFixed: true }, e(0.046))).toBeUndefined()
    expect(expectedShift(parts, undefined, e(0.03))).toBeUndefined()
  })
})
