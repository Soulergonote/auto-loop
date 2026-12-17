import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Token } from '../config'
import type { Quote, QuoteRequest } from './quotes/quotes'

const quote = vi.hoisted(() => vi.fn<(req: QuoteRequest) => Promise<Partial<Quote>>>())
vi.mock('./quotes/quotes', () => ({
  getQuote: (req: QuoteRequest) => quote(req),
  quoteLabel: (q: Quote) => (q.route ? 'GSM GHO + KyberSwap' : 'KyberSwap'),
}))
const { exitKey, measureExit, ExitUnmeasured } = await import('./exitDepth')

const USDE: Token = { symbol: 'USDe', name: 'USDe', address: '0x5d3a1Ff2b6BAb83b63cd9AD0787074081a52ef34', decimals: 18 }
const GHO: Token = { symbol: 'GHO', name: 'GHO', address: '0xfc421aD3C883Bf9E7C4f42dE845C4e4405799e73', decimals: 18 }
const USD = 10n ** 8n
const target = {
  protocol: 'aave' as const,
  chainId: 9745,
  place: 'plasma',
  collateral: USDE,
  debt: GHO,
  sides: { collateral: { price: USD, decimals: 18 }, debt: { price: USD, decimals: 18 } },
  debtBase: 3_000n * USD,
  taker: '0x25F850e48A97d7F30133394E930Cb345870252E4' as const,
  hubs: [],
}
/** a pool that gives `rate` of what it is sold, up to `depth` tokens sold */
const pool = (rate: number, depth: bigint) =>
  quote.mockImplementation(async (req) => {
    if (req.sellAmount > depth) return { simulated: true, fallbackReason: 'KyberSwap : HTTP 400 : route not found', buyAmount: 0n }
    return { simulated: false, buyAmount: (req.sellAmount * BigInt(Math.round(rate * 1e6))) / 1_000_000n }
  })

beforeEach(() => {
  quote.mockReset()
})

describe('exit measurement (A13)', () => {
  it('names a position without its address or size', () => {
    expect(exitKey(target)).toBe(`aave:9745:plasma:${USDE.address}:${GHO.address}`.toLowerCase())
  })

  it('quotes the full exit with the hubs and the taker « Fermer » would use', async () => {
    pool(0.999, 10n ** 30n)
    const d = await measureExit(target)
    expect(d.share).toBe(1)
    expect(d.full.route).toBe('KyberSwap')
    expect(d.full.loss).toBeCloseTo(0.001)
    const req = quote.mock.calls[0][0]
    // 3 000 $ of debt + 1 %, rounded up to 2 digits: 3 100 USDe
    expect(req.sellAmount).toBe(3_100n * 10n ** 18n)
    expect(req).toMatchObject({ aggregator: 'best', taker: target.taker, hubs: [], sell: USDE, buy: GHO })
  })

  it('finds the share a thin pool takes, a missing route counting as none', async () => {
    pool(0.999, 1_000n * 10n ** 18n)
    const d = await measureExit(target)
    // 1 000 / 3 100 = 32 %: the bisection lands on 5/16
    expect(d.share).toBe(0.3125)
    expect(d.full.error).toContain('route not found')
  })

  it('drops the reading when the APIs do not answer', async () => {
    quote.mockResolvedValue({ simulated: true, fallbackReason: 'KyberSwap : API injoignable ; Velora : HTTP 429 : Too many requests', buyAmount: 0n })
    await expect(measureExit(target)).rejects.toBeInstanceOf(ExitUnmeasured)
    quote.mockRejectedValue(new Error('API injoignable'))
    await expect(measureExit(target)).rejects.toBeInstanceOf(ExitUnmeasured)
  })

  it('has nothing to measure without debt', async () => {
    await expect(measureExit({ ...target, debtBase: 0n })).resolves.toMatchObject({ share: 1 })
    expect(quote).not.toHaveBeenCalled()
  })
})
