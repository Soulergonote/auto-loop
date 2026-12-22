import { describe, expect, it } from 'vitest'
import type { Address } from 'viem'
import { collectStables, otherSpellings, sortStables } from './collect'
import type { Snapshot } from '../../protocols/aave/snapshot'
import type { MorphoMarket } from '../../protocols/morpho/markets'

const addr = (n: number) => `0x${n.toString(16).padStart(40, '0')}` as Address
const reserve = (n: number, symbol: string, usd: number, o: { frozen?: boolean; lt?: number } = {}) =>
  ({
    token: { address: addr(n), symbol, name: symbol, decimals: 18 },
    price: BigInt(Math.round(usd * 1e8)),
    config: { active: true, frozen: !!o.frozen, paused: false, liquidationThresholdBps: o.lt ?? 9000 },
  }) as unknown as Snapshot['reserves'][number]
const snapshot = (id: string, chainId: number, reserves: Snapshot['reserves']) =>
  ({ market: { id, chain: { id: chainId }, pool: addr(999) }, reserves, emodes: [], premiumBps: 0n }) as unknown as Snapshot
const morpho = (id: string, c: [number, string, number], l: [number, string, number], size = 1e6, listed = true) =>
  ({
    id,
    listed,
    params: { oracle: addr(500) },
    collateral: { address: addr(c[0]), symbol: c[1] },
    loan: { address: addr(l[0]), symbol: l[1] },
    collateralUsd: c[2],
    loanUsd: l[2],
    borrowUsd: size / 2,
    liquidityUsd: size / 2,
  }) as unknown as MorphoMarket

describe('collectStables', () => {
  const list = collectStables(
    [
      {
        snapshot: snapshot('plasma', 9745, [
          reserve(1, 'USDT0', 1),
          reserve(2, 'WETH', 3000),
          reserve(3, 'GHO', 1, { frozen: true }),
          reserve(4, 'PT-sUSDE-22OCT2026', 0.99),
        ]),
        place: 'Aave · Plasma',
      },
      { snapshot: snapshot('ethereum', 1, [reserve(5, 'sUSDe', 1.2), reserve(6, 'EURC', 1.17)]), place: 'Aave · Ethereum' },
    ],
    [
      {
        chainId: 1,
        network: 'Ethereum',
        markets: [
          morpho('0xa', [5, 'sUSDe', 1.2], [7, 'USD₮0', 1]),
          morpho('0xb', [8, 'odd', 1], [9, 'USDC', 1], 1_000),
          morpho('0xc', [10, 'WBTC', 90000], [9, 'USDC', 1]),
        ],
      },
    ],
  )
  const by = (k: string) => list.find((e) => e.key === k)
  it('keeps USD stables only, listed and not frozen, and merges spellings', () => {
    expect(list.map((e) => e.key).sort()).toEqual(['USDT0', 'sUSDe'])
    expect(by('USDT0')!.symbols).toEqual(['USDT0', 'USD₮0'])
    expect(by('sUSDe')!.symbols).toEqual(['PT-sUSDE-22OCT2026', 'sUSDe'])
  })
  it('records where each is read and which token to price', () => {
    const s = by('sUSDe')!
    expect(s.aave.map((p) => p.marketId)).toEqual(['plasma', 'ethereum'])
    expect(s.morpho).toHaveLength(1)
    expect(s.morpho[0].collateral).toBe(true)
    expect(s.history).toEqual({ chainId: 1, address: addr(5) })
    expect(s.places).toBe(3)
    expect(otherSpellings(s)).toEqual(['PT ×1'])
    expect(otherSpellings(by('USDT0')!)).toEqual(['USD₮0'])
  })
  it('sorts sheets by grade', () => {
    expect(sortStables(list).map((e) => e.key)).toEqual(['USDT0', 'sUSDe'])
  })
})
