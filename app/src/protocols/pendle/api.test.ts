import { afterEach, describe, expect, it, vi } from 'vitest'
import { getAddress } from 'viem'
import { dollarPts, fetchPendleMarkets, type PendleApiMarket } from './api'

// trimmed from /v1/1/markets on 16 Dec 2026
const NOW = Date.parse('2026-12-16T09:00:00Z') / 1000
const market = (over: Partial<PendleApiMarket> = {}): PendleApiMarket => ({
  address: '0x081e16e607d66c87066ec56aa82dc98844bcb411',
  expiry: '2027-05-20T00:00:00.000Z',
  pt: { address: '0x5fa2b8e778eefc416811cd13322fac6eb36f29e0', symbol: 'PT-reUSD-20MAY2027' },
  accountingAsset: { symbol: 'USDC-scaled18', price: { usd: 0.99979932 } },
  impliedApy: 0.0907,
  liquidity: { usd: 3_433_305 },
  ...over,
})

describe('dollarPts', () => {
  it('keeps PTs redeemed for a dollar, named after that dollar', () => {
    expect(dollarPts(1, [market()], NOW)).toEqual([
      {
        chainId: 1,
        market: getAddress('0x081e16e607d66c87066ec56aa82dc98844bcb411'),
        pt: getAddress('0x5fa2b8e778eefc416811cd13322fac6eb36f29e0'),
        symbol: 'PT-reUSD-20MAY2027',
        asset: 'USDC',
        expiry: Date.parse('2027-05-20T00:00:00Z') / 1000,
        impliedApy: 0.0907,
        liquidityUsd: 3_433_305,
      },
    ])
  })
  it('leaves out other currencies, a depegged dollar, matured or unreadable markets', () => {
    const out = dollarPts(
      1,
      [
        market({ accountingAsset: { symbol: 'stETH', price: { usd: 1381 } } }),
        // apxUSD at 0.92 $ on 16 Dec 2026
        market({ accountingAsset: { symbol: 'apxUSD', price: { usd: 0.9157 } } }),
        market({ accountingAsset: { symbol: 'EURC', price: { usd: 1.17 } } }),
        market({ expiry: '2026-12-01T00:00:00.000Z' }),
        // 17 Dec, a day away: 27 % implied that day
        market({ expiry: '2026-12-17T00:00:00.000Z', impliedApy: 0.2716 }),
        market({ impliedApy: undefined }),
        market({ impliedApy: 3 }),
        market({ address: 'nope' }),
        market({ pt: undefined }),
      ],
      NOW,
    )
    expect(out).toEqual([])
  })
})

describe('fetchPendleMarkets', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('pages until the API’s total', async () => {
    const urls: string[] = []
    vi.stubGlobal('fetch', async (url: string) => {
      urls.push(url)
      const skip = Number(new URL(url).searchParams.get('skip'))
      const results = Array.from({ length: skip === 0 ? 100 : 20 }, () => market())
      return new Response(JSON.stringify({ total: 120, results }))
    })
    expect(await fetchPendleMarkets(1)).toHaveLength(120)
    expect(urls).toHaveLength(2)
    expect(urls[1]).toContain('/v1/1/markets?is_expired=false&limit=100&skip=100')
  })
  it('fails when the first page fails, keeps what it has when a later one does', async () => {
    vi.stubGlobal('fetch', async () => new Response('{}', { status: 503 }))
    await expect(fetchPendleMarkets(1)).rejects.toThrow('API Pendle : 503')
    let calls = 0
    vi.stubGlobal('fetch', async () =>
      calls++ === 0 ? new Response(JSON.stringify({ total: 150, results: Array.from({ length: 100 }, () => market()) })) : Promise.reject(new Error('reset')),
    )
    expect(await fetchPendleMarkets(1)).toHaveLength(100)
  })
})
