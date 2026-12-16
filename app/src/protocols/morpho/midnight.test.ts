import { afterEach, describe, expect, it, vi } from 'vitest'
import { getAddress } from 'viem'
import { fetchMidnightRates, midnightApy, midnightRates, type MidnightBook } from './midnight'

const NOW = 1797411000 // 16 Dec 2026 08:50 UTC
const DEC25 = 1798210800 // the first maturity listed then, 9.26 days later
const USDC_BASE = '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913'
const CBBTC = '0xcbb7c0000ab88b473b1f5afd9ef808440eed33bf'
const WETH = '0x4200000000000000000000000000000000000006'
const level = (price: string, assets: string) => ({ price, assets })
// trimmed from /v0/midnight/books on 16 Dec 2026: two books of USDC on Base (other collaterals) sharing an offer
const book = (over: Partial<MidnightBook> = {}): MidnightBook => ({
  market_id: '0xa1',
  chain_id: 8453,
  loan_token: USDC_BASE,
  maturity: DEC25,
  collaterals: [{ token: CBBTC }],
  asks: [level('998934100000000000', '825391242')],
  bids: [level('998474200000000000', '101000000'), level('998347800000000000', '101000000')],
  ...over,
})

describe('midnightApy', () => {
  it('turns the price of a unit repaid 1 at maturity into a yearly yield', () => {
    // bid 0.9984742 nine days before maturity: 6.2 % a year to borrow
    expect(midnightApy(998474200000000000n, DEC25, NOW)).toBeCloseTo(0.0621, 3)
    expect(midnightApy(998934100000000000n, DEC25, NOW)).toBeCloseTo(0.043, 3)
    // a whole year at 0.95: 1 / 0.95 − 1
    expect(midnightApy(95n * 10n ** 16n, NOW + 365 * 86_400, NOW)).toBeCloseTo(1 / 0.95 - 1, 9)
    expect(midnightApy(10n ** 18n, DEC25, NOW)).toBe(0)
  })
  it('has no yield for a price above 1, at 0, or a book about to mature', () => {
    expect(midnightApy(10n ** 18n + 1n, DEC25, NOW)).toBeUndefined()
    expect(midnightApy(0n, DEC25, NOW)).toBeUndefined()
    expect(midnightApy(99n * 10n ** 16n, NOW + 3_600, NOW)).toBeUndefined()
    expect(midnightApy(99n * 10n ** 16n, NOW + 6 * 86_400, NOW)).toBeUndefined()
    expect(midnightApy(99n * 10n ** 16n, NOW - 1, NOW)).toBeUndefined()
  })
})

describe('midnightRates', () => {
  it('merges the books of a loan token and maturity, best first, a shared offer once', () => {
    const [r, ...rest] = midnightRates(
      [
        book(),
        // another collateral: the same lend offer, a dearer ask, a better borrow offer
        book({
          market_id: '0xa2',
          collaterals: [{ token: WETH }],
          asks: [level('998934100000000000', '825391242'), level('999000000000000000', '5')],
          bids: [level('998500000000000000', '7')],
        }),
        // listed twice (the asks and the bids pages): counted once
        book(),
      ],
      NOW,
    )
    expect(rest).toEqual([])
    expect(r).toMatchObject({ chainId: 8453, loanToken: getAddress(USDC_BASE), maturity: DEC25, books: 2 })
    expect(r.lend.map((l) => [l.price, l.assets, l.collaterals])).toEqual([
      [998934100000000000n, 825391242n, [getAddress(CBBTC)]],
      [999000000000000000n, 5n, [getAddress(WETH)]],
    ])
    expect(r.borrow.map((l) => [l.price, l.collaterals])).toEqual([
      [998500000000000000n, [getAddress(WETH)]],
      [998474200000000000n, [getAddress(CBBTC)]],
      [998347800000000000n, [getAddress(CBBTC)]],
    ])
    expect(r.lend[0].apy).toBeLessThan(r.borrow[0].apy)
  })
  it('keeps one-sided books apart by maturity and chain, drops empty, maturing or unreadable ones', () => {
    const out = midnightRates(
      [
        book({ market_id: '0xb1', maturity: DEC25 + 30 * 86_400, bids: [] }),
        book({ market_id: '0xb2', chain_id: 1, asks: [] }),
        book({ market_id: '0xb3', asks: [], bids: [] }),
        book({ market_id: '0xb4', maturity: NOW + 3_600 }),
        book({ market_id: '0xb5', loan_token: 'nope' }),
      ],
      NOW,
    )
    expect(out.map((r) => [r.chainId, r.maturity, r.lend.length, r.borrow.length])).toEqual([
      [1, DEC25, 0, 2],
      [8453, DEC25 + 30 * 86_400, 1, 0],
    ])
  })
})

describe('fetchMidnightRates', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('reads each side until its offers end, keeps the tokens DefiLlama prices', async () => {
    const urls: string[] = []
    vi.stubGlobal('fetch', async (url: string) => {
      urls.push(url)
      if (url.startsWith('https://coins.llama.fi'))
        return new Response(
          JSON.stringify({
            coins: {
              [`base:${USDC_BASE}`]: { symbol: 'USDC', price: 0.9998, decimals: 6 },
              [`base:${CBBTC}`]: { symbol: 'cbBTC', price: 87_000, decimals: 8 },
            },
          }),
        )
      const q = new URL(url).searchParams
      const now = Number(q.get('maturity_gte'))
      const m = (id: string, over: Partial<MidnightBook> = {}) => book({ market_id: id, maturity: now + 30 * 86_400, ...over })
      if (q.get('sort') === '-bid')
        return q.get('cursor')
          ? new Response(JSON.stringify({ data: [m('0x2'), m('0x3', { bids: [] })], cursor: 'c2' }))
          : new Response(JSON.stringify({ data: [m('0x1')], cursor: 'c1' }))
      // asks: one page with an unknown token, then the end of the list
      return new Response(JSON.stringify({ data: [m('0x4', { loan_token: '0x0000000000000000000000000000000000000001', bids: [] })], cursor: null }))
    })
    const { rates, tokens } = await fetchMidnightRates()
    expect(urls.filter((u) => u.includes('sort=-bid'))).toHaveLength(2)
    expect(urls.filter((u) => u.includes('sort=-ask'))).toHaveLength(1)
    expect(rates).toHaveLength(1)
    expect(rates[0]).toMatchObject({ chainId: 8453, books: 2 })
    expect(tokens.get(`8453:${USDC_BASE}`)).toEqual({ symbol: 'USDC', decimals: 6, usd: 0.9998 })
    expect(tokens.get(`8453:${CBBTC}`)?.symbol).toBe('cbBTC')
  })
})
