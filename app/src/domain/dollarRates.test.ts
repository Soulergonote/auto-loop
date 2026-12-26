import { describe, expect, it } from 'vitest'
import { weightedMedian, assetsByCount, curvePoints, filterRates, firstDesc, landmarks, networksOf, rateGrid, sortRates, type DollarRate } from './dollarRates'

const NOW = 1797411000
const row = (key: string, over: Partial<DollarRate> = {}): DollarRate => ({
  key,
  asset: 'USDC',
  chainId: 1,
  network: 'Ethereum',
  protocol: 'Aave',
  kind: 'variable',
  lend: 0.04,
  borrow: 0.05,
  sizeUsd: 1e6,
  ...over,
})
const ROWS = [
  row('eth-usdc'),
  row('base-usdc', { chainId: 8453, network: 'Base', lend: 0.045, borrow: 0.052 }),
  row('base-usdc-morpho', { chainId: 8453, network: 'Base', protocol: 'Morpho', lend: 0.05, borrow: 0.06, sizeUsd: 50_000 }),
  row('eth-usdt', { asset: 'USDT', lend: 0.035, borrow: 0.045 }),
  row('ssr', { asset: 'USDS', protocol: 'Sky', kind: 'savings', lend: 0.0375, borrow: undefined, sizeUsd: undefined }),
  row('pt', { protocol: 'Pendle', kind: 'fixed', maturity: NOW + 90 * 86_400, lend: 0.09, borrow: undefined }),
  row('midnight-borrow', { chainId: 8453, network: 'Base', protocol: 'Midnight', kind: 'fixed', maturity: NOW + 30 * 86_400, lend: undefined, borrow: 0.041 }),
]

describe('filterRates', () => {
  it('filters by stable, network and size, keeping rows of unknown size', () => {
    expect(filterRates(ROWS, { asset: 'all', chainId: 'all', minUsd: 100_000 }).map((r) => r.key)).not.toContain('base-usdc-morpho')
    expect(filterRates(ROWS, { asset: 'USDS', chainId: 'all', minUsd: 1e9 }).map((r) => r.key)).toEqual(['ssr'])
    expect(filterRates(ROWS, { asset: 'USDC', chainId: 8453, minUsd: 0 }).map((r) => r.key)).toEqual(['base-usdc', 'base-usdc-morpho', 'midnight-borrow'])
  })
})

describe('lists', () => {
  it('orders stables by how often they are quoted, networks A to Z', () => {
    expect(assetsByCount(ROWS)).toEqual(['USDC', 'USDS', 'USDT'])
    expect(networksOf(ROWS)).toEqual([
      { chainId: 8453, network: 'Base' },
      { chainId: 1, network: 'Ethereum' },
    ])
  })
})

describe('landmarks', () => {
  it('leads with the best floating deposit, the cheapest floating borrow and both fixed sides', () => {
    const l = landmarks(ROWS)
    expect(l.lend?.key).toBe('base-usdc-morpho')
    expect(l.borrow?.key).toBe('eth-usdt')
    expect(l.fixedLend?.key).toBe('pt')
    expect(l.fixedBorrow?.key).toBe('midnight-borrow')
    expect(landmarks([])).toEqual({ lend: undefined, borrow: undefined, fixedLend: undefined, fixedBorrow: undefined })
  })
})

describe('rateGrid', () => {
  it('puts the best floating rates of each stable on each network, and the best network per stable', () => {
    const g = rateGrid(ROWS, ['USDC', 'USDS'])
    expect(g.networks.map((n) => n.network)).toEqual(['Base', 'Ethereum'])
    // Base, USDC: Morpho's deposit, Aave's borrow; no fixed rate in the grid
    expect(g.cells[0][0].lend?.key).toBe('base-usdc-morpho')
    expect(g.cells[0][0].borrow?.key).toBe('base-usdc')
    expect(g.cells[0][1]).toEqual({ lend: undefined, borrow: undefined })
    expect(g.cells[1][1].lend?.key).toBe('ssr')
    expect(g.top[0].lend?.key).toBe('base-usdc-morpho')
    expect(g.top[0].borrow?.key).toBe('eth-usdc')
    expect(g.top[1].borrow).toBeUndefined()
  })
})

describe('curvePoints', () => {
  it('puts floating rates at day 0 and fixed ones at their maturity, one point a side', () => {
    const pts = curvePoints(ROWS, NOW)
    expect(pts.filter((p) => p.row.key === 'eth-usdc').map((p) => [p.days, p.side])).toEqual([
      [0, 'lend'],
      [0, 'borrow'],
    ])
    expect(pts.find((p) => p.row.key === 'pt')).toMatchObject({ days: 90, apy: 0.09, side: 'lend' })
    expect(pts.find((p) => p.row.key === 'midnight-borrow')).toMatchObject({ days: 30, side: 'borrow' })
    expect(pts).toHaveLength(11)
  })
})

describe('sortRates', () => {
  it('sorts by a column, rows without a value last in both directions', () => {
    expect(sortRates(ROWS, 'lend', true).map((r) => r.key)).toEqual(['pt', 'base-usdc-morpho', 'base-usdc', 'eth-usdc', 'ssr', 'eth-usdt', 'midnight-borrow'])
    expect(
      sortRates(ROWS, 'borrow', false)
        .map((r) => r.key)
        .slice(0, 2),
    ).toEqual(['midnight-borrow', 'eth-usdt'])
    expect(
      sortRates(ROWS, 'borrow', true)
        .slice(-2)
        .map((r) => r.borrow),
    ).toEqual([undefined, undefined])
    expect(sortRates(ROWS, 'size', false).slice(-1)[0].key).toBe('ssr')
    expect(sortRates(ROWS, 'asset', false)[0].asset).toBe('USDC')
    expect(sortRates(ROWS, 'maturity', true)[0].key).toBe('pt')
  })
  it('starts high for deposits and sizes, low for the rest', () => {
    expect(['lend', 'size', 'borrow', 'maturity', 'asset'].map((k) => firstDesc(k as never))).toEqual([true, true, false, false, false])
  })
})

describe('weightedMedian', () => {
  it('is the rate of the median dollar, which a tiny extreme market does not move', () => {
    // Morpho USDC on Ethereum, 16 Dec 2026: a 27 k$ market at 100 % used paid 297,995 %
    const markets = [
      { value: 0.0308, weight: 234e6 },
      { value: 0.0308, weight: 80e6 },
      { value: 0.049, weight: 39e6 },
      { value: 2979.95, weight: 27_277 },
    ]
    expect(weightedMedian(markets)).toBe(0.0308)
    expect(
      weightedMedian([
        { value: 0.02, weight: 1 },
        { value: 0.04, weight: 3 },
      ]),
    ).toBe(0.04)
    expect(
      weightedMedian([
        { value: 0.02, weight: 1 },
        { value: 0.04, weight: 1 },
      ]),
    ).toBe(0.02)
    expect(weightedMedian([{ value: 0.02, weight: 0 }])).toBeUndefined()
    expect(weightedMedian([])).toBeUndefined()
  })
})
