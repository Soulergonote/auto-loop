import { describe, expect, it } from 'vitest'
import { getAddress } from 'viem'
import { getMarket } from '../../config'
import type { Snapshot } from '../../protocols/aave/snapshot'
import type { V4Reserve } from '../../protocols/aavev4/reserves'
import type { MidnightRate, MidnightToken } from '../../protocols/morpho/midnight'
import { addr, reserve, USD } from '../../test/testReserves'
import { MORPHO_MARKETS } from '../../test/morphoMarkets'
import { morphoMarketUrl } from '../../services/links'
import { aaveRows, midnightRows, morphoRows, networkLabel, ptRows, savingsRows, v4Rows } from './rows'

const snapshot = (id: string, reserves = [reserve(0, 'USDC'), reserve(1, 'WETH', { price: 3_000n * USD })]): Snapshot => ({
  market: getMarket(id),
  reserves,
  emodes: [],
  premiumBps: 0n,
})

describe('networkLabel', () => {
  it('names chains as the rest of the app does', () => {
    expect(networkLabel(1)).toBe('Ethereum')
    expect(networkLabel(5042)).toBe('Arc')
    expect(networkLabel(4217)).toBe('Tempo')
    expect(networkLabel(31337)).toBe('Réseau 31337')
  })
})

describe('aaveRows', () => {
  it('keeps the dollars that can be borrowed, at the reserve’s rates and supply', () => {
    const s = snapshot('ethereum-prime', [
      reserve(0, 'USDC', { supplyApy: 0.031, borrowApy: 0.045, totalSupplyBase: 2_000_000n * USD }),
      reserve(1, 'WETH', { price: 3_000n * USD }),
      reserve(2, 'sUSDe', { price: 120_000_000n }),
      reserve(3, 'EURC', { price: 117_000_000n }),
    ])
    s.reserves[2].config.borrowingEnabled = false
    const rows = aaveRows(s)
    expect(rows).toEqual([
      {
        key: `aave-ethereum-prime-${addr(0x100)}`,
        asset: 'USDC',
        chainId: 1,
        network: 'Ethereum',
        protocol: 'Aave',
        detail: 'Prime',
        kind: 'variable',
        lend: 0.031,
        borrow: 0.045,
        sizeUsd: 2_000_000,
        href: 'https://app.aave.com/markets/?marketName=proto_lido_v3',
      },
    ])
  })
  it('leaves out frozen or paused reserves, names SparkLend by its protocol only', () => {
    const frozen = snapshot('base')
    frozen.reserves[0].config.frozen = true
    expect(aaveRows(frozen)).toEqual([])
    const [spark] = aaveRows(snapshot('spark-ethereum'))
    expect(spark).toMatchObject({ protocol: 'Spark', network: 'Ethereum', detail: undefined, href: undefined })
  })
})

describe('v4Rows', () => {
  const v4 = (over: Partial<V4Reserve>): V4Reserve => ({
    chainId: 1,
    network: 'Ethereum Mainnet',
    reserveId: 3,
    hub: 'Core',
    spoke: { name: 'Main', address: '0x00000000000000000000000000000000000000a1' },
    token: { address: '0x00000000000000000000000000000000000000c1', symbol: 'USDC', name: 'USDC', decimals: 6 },
    price: 100_000_000n,
    supplyApy: 0.03,
    underlyingApy: 0,
    borrowApy: 0.042,
    supplyRewardApy: 0,
    borrowRewardApy: 0,
    ending: { supply: { apy: 0 }, borrow: { apy: 0 } },
    collateralFactor: 0,
    collateralRisk: 0,
    canCollateral: false,
    canBorrow: true,
    borrowableUsd: 400_000,
    suppliableUsd: 0,
    ...over,
  })
  it('one line per spoke reserve in dollars that lends, sized by its hub', () => {
    const rows = v4Rows([
      v4({}),
      v4({ reserveId: 4, curve: { kind: 'aave', irm: { optimal: 0.9, base: 0, slope1: 0.04, slope2: 0.6, reserveFactor: 0.1 }, cash: 1e6, debt: 3e6 } }),
      v4({ reserveId: 5, canBorrow: false }),
      v4({ reserveId: 6, token: { address: '0x00000000000000000000000000000000000000c2', symbol: 'WETH', name: 'WETH', decimals: 18 }, price: 3_000n * USD }),
    ])
    expect(rows.map((r) => [r.key, r.sizeUsd])).toEqual([
      ['v4-1-0x00000000000000000000000000000000000000a1-3', 400_000],
      ['v4-1-0x00000000000000000000000000000000000000a1-4', 4e6],
    ])
    expect(rows[0]).toMatchObject({ network: 'Ethereum', protocol: 'Aave v4', detail: 'Main', lend: 0.03, borrow: 0.042 })
  })
})

describe('morphoRows', () => {
  it('folds the listed markets of a dollar into one line, at the rates of the median dollar supplied and borrowed', () => {
    const [usdc, , reusd] = MORPHO_MARKETS
    const a = { ...usdc, supplyApy: 0.08, borrowApy: 0.1, borrowUsd: 80, liquidityUsd: 20 }
    const b = { ...reusd, supplyApy: 0.02, borrowApy: 0.04, borrowUsd: 20, liquidityUsd: 180 }
    const unlisted = { ...usdc, listed: false, supplyApy: 0.5, borrowApy: 0.9 }
    const rows = morphoRows(1, [a, b, unlisted, MORPHO_MARKETS[1]])
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ asset: 'USDC', network: 'Ethereum', protocol: 'Morpho', detail: '2 marchés', sizeUsd: 300 })
    // supply: 100 $ at 8 %, 200 $ at 2 % → 2 %; debt: 80 $ at 10 %, 20 $ at 4 % → 10 %
    expect(rows[0].lend).toBe(0.02)
    expect(rows[0].borrow).toBe(0.1)
    // the largest market is the link
    expect(rows[0].href).toBe(morphoMarketUrl(1, b.id))
  })
  it('has no deposit rate when no market’s was read (an older snapshot)', () => {
    expect(morphoRows(1, [{ ...MORPHO_MARKETS[0], supplyApy: undefined }])[0].lend).toBeUndefined()
  })
})

describe('savingsRows', () => {
  it('names each published rate and the dollar it pays in', () => {
    const found = new Map([
      ['1:0xa3931d71877c0e7a3148cb7eb4463524fec27fbd', { apy: 0.0375, via: 'SSR' }],
      ['1:0xe1753f2e00940cc31213dd92013cf019dfe4ca1d', { apy: 0.046, via: 'ASR' }],
    ])
    expect(savingsRows(found).map((r) => [r.asset, r.protocol, r.detail, r.lend, r.sizeUsd])).toEqual([
      ['USDS', 'Sky', 'SSR · sUSDS', 0.0375, undefined],
      ['GHO', 'Aave', 'ASR · sGHO', 0.046, undefined],
    ])
  })
})

describe('ptRows', () => {
  it('turns a PT into a fixed deposit until its maturity', () => {
    const [r] = ptRows([
      {
        chainId: 1,
        market: getAddress('0x081e16e607d66c87066ec56aa82dc98844bcb411'),
        pt: getAddress('0x5fa2b8e778eefc416811cd13322fac6eb36f29e0'),
        symbol: 'PT-reUSD-20MAY2027',
        asset: 'USDC',
        expiry: 1810771200,
        impliedApy: 0.0907,
        liquidityUsd: 3_433_305,
      },
    ])
    expect(r).toMatchObject({ asset: 'USDC', protocol: 'Pendle', detail: 'PT-reUSD', kind: 'fixed', maturity: 1810771200, lend: 0.0907 })
    expect(r.borrow).toBeUndefined()
    expect(r.href).toContain('app.pendle.finance')
  })
})

describe('midnightRows', () => {
  const USDC = getAddress('0x833589fcd6edb6e08f4c7c32d4f71b54bda02913')
  const CBBTC = getAddress('0xcbb7c0000ab88b473b1f5afd9ef808440eed33bf')
  const EXOTIC = getAddress('0x067f025c8b4a7e16ad65722222eed2da278c905d')
  const tokens = new Map<string, MidnightToken>([
    [`8453:${USDC.toLowerCase()}`, { symbol: 'USDC', decimals: 6, usd: 1 }],
    [`8453:${CBBTC.toLowerCase()}`, { symbol: 'cbBTC', decimals: 8, usd: 87_000 }],
  ])
  const rate: MidnightRate = {
    chainId: 8453,
    loanToken: USDC,
    maturity: 1801234800,
    // a tiny best ask against an unknown token, then a large one
    lend: [
      { apy: 0.25, price: 1n, assets: 3_000n * 10n ** 6n, collaterals: [EXOTIC, USDC] },
      { apy: 0.051, price: 2n, assets: 500_000n * 10n ** 6n, collaterals: [CBBTC, USDC] },
    ],
    borrow: [{ apy: 0.06, price: 3n, assets: 101n * 10n ** 6n, collaterals: [CBBTC] }],
    books: 3,
  }
  it('takes on each side the best offer of at least the size asked, naming its collaterals', () => {
    expect(midnightRows([rate], tokens, 100_000).map((r) => [r.key.split('-').pop(), r.lend, r.borrow, r.sizeUsd, r.detail])).toEqual([
      ['lend', 0.051, undefined, 500_000, 'contre cbBTC'],
    ])
    const all = midnightRows([rate], tokens, 0)
    expect(all.map((r) => [r.lend ?? r.borrow, r.detail])).toEqual([
      [0.25, `contre ${EXOTIC.slice(0, 6)}…${EXOTIC.slice(-4)}`],
      [0.06, 'contre cbBTC'],
    ])
    expect(all[0]).toMatchObject({ network: 'Base', protocol: 'Midnight', kind: 'fixed', maturity: 1801234800, asset: 'USDC' })
  })
  it('leaves out loans that are not a dollar or not priced', () => {
    expect(midnightRows([{ ...rate, loanToken: CBBTC }], tokens, 0)).toEqual([])
    expect(midnightRows([{ ...rate, loanToken: EXOTIC }], tokens, 0)).toEqual([])
  })
})
