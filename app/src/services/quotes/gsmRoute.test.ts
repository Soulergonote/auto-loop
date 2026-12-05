import { beforeEach, describe, expect, it, vi } from 'vitest'
import { plasma } from 'viem/chains'
import { GSMS, GSM_ADAPTER, type Token } from '../../config'

vi.mock('@wagmi/core', () => ({
  // the taker has no code: it may call any router (a fork-test address)
  getPublicClient: () => ({ getCode: async () => '0x' }),
}))
vi.mock('../../protocols/pendle/pt', async (orig) => ({ ...(await orig<object>()), readPt: async () => undefined }))
const sell = vi.fn()
const buy = vi.fn()
vi.mock('../../protocols/gho/gsm', async (orig) => ({
  ...(await orig<object>()),
  quoteGsmSell: (...a: unknown[]) => sell(...a),
  quoteGsmBuy: (...a: unknown[]) => buy(...a),
}))

const { getQuote, quoteLabel, quoteSteps } = await import('./quotes')

const g = GSMS.find((x) => x.chainId === plasma.id)!
const USDT0: Token = { symbol: 'USDT0', name: 'USDT0', address: g.asset, decimals: 6 }
const GHO: Token = { symbol: 'GHO', name: 'GHO', address: g.gho, decimals: 18 }
const TAKER = '0x55D8604538f3f8D5BFFA966b4c151ABDB54ec0a7'
const side = { price: 10n ** 8n, decimals: 6 }
const req = (s: Token, b: Token, amount: bigint) => ({
  aggregator: 'best' as const,
  chainId: plasma.id,
  sell: s,
  buy: b,
  sellAmount: amount,
  taker: TAKER as `0x${string}`,
  slippageBps: 30n,
  oracle: { sell: side, buy: { ...side, decimals: 18 } },
})

beforeEach(() => {
  // every aggregator fails: the GSM route must stand on its own
  vi.stubGlobal('fetch', async () => new Response('{}', { status: 500 }))
  sell.mockReset()
  buy.mockReset()
})

describe('quote through the GSM', () => {
  it('sells USDT0 for GHO in one adapter step when no aggregator quotes', async () => {
    sell.mockResolvedValue({ out: 3_121_000n * 10n ** 15n, minOut: 3_120_000n * 10n ** 15n, shares: 2_990_000_000n, fee: 3n * 10n ** 18n })
    const q = await getQuote(req(USDT0, GHO, 3_125_000_000n))
    expect(q.simulated).toBe(false)
    expect(q.route).toHaveLength(1)
    expect(q.route![0]).toMatchObject({ via: 'gsm', router: GSM_ADAPTER, sellAmount: 3_125_000_000n })
    expect(q.buyAmount).toBe(3_121_000n * 10n ** 15n)
    expect(q.gsm).toMatchObject({ label: 'GSM USDT0', beat: undefined })
    expect(quoteLabel(q)).toBe('GSM GHO')
    expect(quoteSteps(q, GHO.address)).toEqual([{ router: GSM_ADAPTER, tokenOut: GHO.address, data: q.data, minOut: q.minOut }])
    expect(sell).toHaveBeenCalledWith(plasma.id, g, 3_125_000_000n, GSM_ADAPTER)
  })

  it('buys USDT0 with GHO', async () => {
    buy.mockResolvedValue({ out: 999_000_000n, minOut: 998_800_000n, shares: 950_000_000n, fee: 10n ** 18n })
    const q = await getQuote(req(GHO, USDT0, 1_000n * 10n ** 18n))
    expect(q.route!.map((l) => l.via)).toEqual(['gsm'])
    expect(q.minOut).toBe(998_800_000n)
  })

  it('says why when the GSM cannot take it either', async () => {
    sell.mockResolvedValue({ out: 0n, minOut: 0n, shares: 0n, fee: 0n, problem: 'la GSM est gelée (prix de l’actif hors de sa plage)' })
    await expect(getQuote(req(USDT0, GHO, 1_000_000n))).resolves.toMatchObject({ simulated: true })
  })

  it('leaves pairs without GHO alone', async () => {
    await getQuote(req(USDT0, { ...USDT0, symbol: 'X', address: '0x5d3a1Ff2b6BAb83b63cd9AD0787074081a52ef34' }, 1_000_000n))
    expect(sell).not.toHaveBeenCalled()
    expect(buy).not.toHaveBeenCalled()
  })
})
