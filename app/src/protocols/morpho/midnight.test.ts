import { afterEach, describe, expect, it, vi } from 'vitest'
import { getAddress } from 'viem'
import { bestMidnightRates, fetchMidnightRates, midnightApy, type MidnightBook } from './midnight'

const NOW = 1797411000 // 16 Dec 2026 08:50 UTC
const DEC25 = 1798210800 // the first maturity listed then, 9.26 days later
const USDC_BASE = '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913'
const level = (price: string, assets: string) => ({ price, assets })
// trimmed from /v0/midnight/books on 16 Dec 2026: two books of USDC on Base (other collaterals) sharing an offer
const book = (over: Partial<MidnightBook> = {}): MidnightBook => ({
  market_id: '0xa1',
  chain_id: 8453,
  loan_token: USDC_BASE,
  maturity: DEC25,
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
    expect(midnightApy(99n * 10n ** 16n, NOW - 1, NOW)).toBeUndefined()
  })
})

describe('bestMidnightRates', () => {
  it('merges the books of a loan token and maturity: best price, its size once', () => {
    const [r, ...rest] = bestMidnightRates(
      [
        book(),
        // the same lend offer in another book, a better borrow offer, an ask too dear
        book({
          market_id: '0xa2',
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
    expect(r.lend).toMatchObject({ price: 998934100000000000n, assets: 825391242n })
    expect(r.borrow).toMatchObject({ price: 998500000000000000n, assets: 7n })
    expect(r.lend!.apy).toBeLessThan(r.borrow!.apy)
  })
  it('keeps one-sided books apart by maturity and chain, drops empty or maturing ones', () => {
    const out = bestMidnightRates(
      [
        book({ market_id: '0xb1', maturity: DEC25 + 30 * 86_400, bids: [] }),
        book({ market_id: '0xb2', chain_id: 1, asks: [] }),
        book({ market_id: '0xb3', asks: [], bids: [] }),
        book({ market_id: '0xb4', maturity: NOW + 3_600 }),
        book({ market_id: '0xb5', loan_token: 'nope' }),
      ],
      NOW,
    )
    expect(out.map((r) => [r.chainId, r.maturity, !!r.lend, !!r.borrow])).toEqual([
      [1, DEC25, false, true],
      [8453, DEC25 + 30 * 86_400, true, false],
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
        return new Response(JSON.stringify({ coins: { [`base:${USDC_BASE}`]: { symbol: 'USDC', price: 0.9998, decimals: 6 } } }))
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
  })
})
