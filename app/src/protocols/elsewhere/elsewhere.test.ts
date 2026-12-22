import { describe, expect, it } from 'vitest'
import { eulerPairs, eulerRewards, type EulerVault } from './euler'
import { fluidPairs, type FluidVault } from './fluid'
import { siloPairs, type SiloMarket } from './silo'
import { llamaPairs } from './llama'
import { pooled } from './types'

const vault = (address: string, symbol: string, o: Partial<EulerVault> = {}): EulerVault => ({
  address,
  asset: { address: `0x${symbol}`, symbol, decimals: 6 },
  totalAssets: '1000000000000',
  totalSupplyUsd: 1_000_000,
  totalBorrowsUsd: 400_000,
  supplyApy: 3,
  borrowApy: 5,
  visibility: { explorableBorrow: true },
  ...o,
})

describe('eulerPairs', () => {
  const usdc = vault('0xB0', 'USDC')
  const susde = vault('0xC0', 'sUSDe', { borrowApy: 0, supplyApy: 0.5, visibility: { explorableBorrow: false } })
  const collaterals = new Map([['0xb0', [{ collateral: '0xC0', asset: '0xsusde', assetSymbol: 'sUSDe', borrowLTV: '9000', liquidationLTV: '9200' }]]])
  it('pairs each collateral with its borrow vault, LTVs and rates as fractions, liquidity in USD', () => {
    const [p] = eulerPairs(
      1,
      [usdc, susde],
      collaterals,
      eulerRewards([{ vault: '0xB0', campaigns: [{ campaignType: 'euler_borrow', status: 'active', apr: 2 }] }]),
    )
    expect(p).toMatchObject({ protocol: 'Euler', network: 'Ethereum', maxLtv: 0.9, liquidationLtv: 0.92, deposit: 0.005, borrow: 0.05, borrowRewards: 0.02 })
    expect(p.liquidityUsd).toBe(600_000)
    expect(p.collateral.priceUsd).toBeCloseTo(1)
    expect(p.url).toBe('https://app.euler.finance/positions/0xC0/0xB0?network=ethereum')
  })
  it('skips vaults hidden to borrowers, without a rate or a zero LTV, and unknown chains', () => {
    expect(eulerPairs(1, [{ ...usdc, visibility: { explorableBorrow: false } }, susde], collaterals)).toEqual([])
    expect(eulerPairs(1, [{ ...usdc, borrowApy: 0 }, susde], collaterals)).toEqual([])
    expect(eulerPairs(1, [usdc], new Map([['0xb0', [{ ...collaterals.get('0xb0')![0], borrowLTV: '0' }]]]))).toEqual([])
    expect(eulerPairs(12345, [usdc, susde], collaterals)).toEqual([])
  })
  it('counts only active lend and borrow campaigns', () => {
    const r = eulerRewards([
      {
        vault: '0xAA',
        campaigns: [
          { campaignType: 'euler_lend', status: 'active', apr: 1 },
          { campaignType: 'euler_lend', status: 'ended', apr: 9 },
          { campaignType: 'turtle_stream', status: 'active', apr: 9 },
        ],
      },
    ])
    expect(r.get('0xaa')).toEqual({ lend: 0.01, borrow: 0 })
  })
})

describe('fluidPairs', () => {
  const token = (symbol: string, price: string, decimals = 18) => ({ address: `0x${symbol}`, symbol, decimals, price })
  const v: FluidVault = {
    id: '7',
    type: '1',
    address: '0xV',
    supplyToken: { token0: token('wstETH', '1800') },
    borrowToken: { token0: token('USDC', '1', 6) },
    collateralFactor: 8200,
    liquidationThreshold: 8700,
    supplyRate: { vault: { rate: 3 } },
    borrowRate: { vault: { rate: 625 } },
    borrowable: '2000000000000',
    rewards: [
      { rate: 100, type: 'borrow', endTime: 2_000 },
      { rate: 900, type: 'borrow', endTime: 500 },
    ],
  }
  it('reads rates in basis points, borrowable in USD and live bonuses only', () => {
    const [p] = fluidPairs(1, [v], 1_000)
    expect(p).toMatchObject({
      protocol: 'Fluid',
      maxLtv: 0.82,
      liquidationLtv: 0.87,
      deposit: 0.0003,
      borrow: 0.0625,
      borrowRewards: 0.01,
      liquidityUsd: 2_000_000,
    })
  })
  it('leaves out smart collateral and smart debt vaults', () => {
    expect(fluidPairs(1, [{ ...v, type: '3' }])).toEqual([])
  })
})

describe('siloPairs', () => {
  const m: SiloMarket = {
    id: '0xM',
    chainId: 43114,
    maxLtv: '920000000000000000',
    lt: '950000000000000000',
    depositRate: '0',
    underlyingApy: '6.5',
    inputToken: { symbol: 'savUSD', id: '0xs' },
    otherMarket: { borrowRate: '6', liquidityUsd: 50_000, inputToken: { symbol: 'USDC', id: '0xu' } },
    silo: { siloId: '3007' },
  }
  it('borrows the other market of the silo against the collateral one', () => {
    const [p] = siloPairs([m, { ...m, id: '0xN', maxLtv: '0', lt: '0' }])
    expect(p).toMatchObject({ protocol: 'Silo', network: 'Avalanche', maxLtv: 0.92, liquidationLtv: 0.95, native: 0.065, borrow: 0.06, liquidityUsd: 50_000 })
    expect(p.url).toBe('https://app.silo.finance/markets/avalanche/3007')
    expect(siloPairs([m])).toHaveLength(1)
  })
})

describe('llamaPairs', () => {
  const pool = (id: string, symbol: string, o = {}) => ({
    pool: id,
    chain: 'Hyperliquid L1',
    project: 'hyperlend-pooled',
    symbol,
    poolMeta: null,
    apyBase: 2,
    apyReward: null,
    stablecoin: false,
    ...o,
  })
  const side = (id: string, o = {}) => ({
    pool: id,
    apyBaseBorrow: 4,
    apyRewardBorrow: null,
    totalSupplyUsd: 5_000_000,
    totalBorrowUsd: 3_000_000,
    ltv: 0.7,
    borrowable: true,
    ...o,
  })
  it('pairs every collateral with every borrowable asset of the same market', () => {
    const out = llamaPairs(
      [pool('a', 'kHYPE'), pool('b', 'WHYPE'), pool('c', 'USDC', { project: 'aave-v3' })],
      [side('a', { borrowable: false }), side('b'), side('c')],
    )
    expect(out.map((p) => `${p.collateral.symbol}/${p.debt.symbol}`)).toEqual(['kHYPE/WHYPE'])
    expect(out[0]).toMatchObject({
      protocol: 'HyperLend',
      network: 'HyperEVM',
      chainId: 999,
      maxLtv: 0.7,
      liquidationLtv: 0.7,
      borrow: 0.04,
      liquidityUsd: 2_000_000,
    })
  })
  it('keeps Kamino markets apart', () => {
    const k = (id: string, symbol: string, meta: string) => pool(id, symbol, { project: 'kamino-lend', chain: 'Solana', poolMeta: meta })
    const out = llamaPairs([k('a', 'JITOSOL', 'Main'), k('b', 'SOL', 'Main'), k('c', 'SOL', 'Jito')], [side('a'), side('b'), side('c')])
    expect(out.map((p) => `${p.collateral.symbol}/${p.debt.symbol}`).sort()).toEqual(['JITOSOL/SOL', 'SOL/JITOSOL'])
  })
})

describe('pooled', () => {
  it('keeps the order and turns a failure into undefined', async () => {
    expect(await pooled([1, 2, 3], 2, async (x) => (x === 2 ? Promise.reject(new Error('x')) : x * 10))).toEqual([10, undefined, 30])
  })
})
