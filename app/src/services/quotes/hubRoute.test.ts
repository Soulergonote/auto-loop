import { beforeEach, describe, expect, it, vi } from 'vitest'
import { gnosis } from 'viem/chains'
import { AGGREGATORS, hubTokens, type Token } from '../../config'

vi.mock('@wagmi/core', () => ({
  // the taker has no code: it may call any router (a fork-test address)
  getPublicClient: () => ({ getCode: async () => '0x' }),
}))
vi.mock('../../protocols/pendle/pt', async (orig) => ({ ...(await orig<object>()), readPt: async () => undefined }))

const { getQuote, quoteLabel, quoteSteps } = await import('./quotes')

const tok = (symbol: string, n: number, decimals = 18): Token => ({ symbol, name: symbol, address: `0x${n.toString(16).padStart(40, '0')}`, decimals })
const SUSDE = tok('sUSDe', 1)
const EURE = tok('EURe', 2)
const USDC = tok('USDC', 3, 6)
const WETH = tok('WETH', 4)
const TAKER = '0x55D8604538f3f8D5BFFA966b4c151ABDB54ec0a7'
// partner=auto-loop calldata head (no fee), as in quotes.test.ts
const DATA =
  '0xe3ead59e000000000000000000000000006d0e0d006109f0020f3050000a713780b7b000000000000000000000000000833589fcd6edb6e08f4c7c32d4f71b54bda02913000000000000000000000000420000000000000000000000000000000000000600000000000000000000000000000000000000000000000000000000773594000000000000000000000000000000000000000000000000000b9e7c4a82f223050000000000000000000000000000000000000000000000000bad6ec3cf80dc72d37f0b17057f46d39c00f724e08a8d940000000000000000000000000325430a00000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000100000000000000000000000'

const usd = (decimals: number) => ({ price: 10n ** 8n, decimals })
/** what Velora gives for 1 unit of `src` in `dest`, per pair (missing = no route) */
let rates: Record<string, number>
const asked: string[] = []

beforeEach(() => {
  asked.length = 0
  rates = {}
  vi.stubGlobal('fetch', async (url: string) => {
    const u = new URL(url)
    if (!u.host.includes('paraswap')) return new Response('{}', { status: 500 })
    if (u.pathname.startsWith('/transactions')) return Response.json({ to: AGGREGATORS.velora.router, data: DATA })
    const src = u.searchParams.get('srcToken')!
    const dest = u.searchParams.get('destToken')!
    const sd = Number(u.searchParams.get('srcDecimals'))
    const dd = Number(u.searchParams.get('destDecimals'))
    const key = `${src}>${dest}`
    asked.push(key)
    const rate = rates[key]
    if (rate === undefined) return Response.json({ error: 'No routes found with enough liquidity' }, { status: 400 })
    const amount = Number(BigInt(u.searchParams.get('amount')!)) / 10 ** sd
    return Response.json({ priceRoute: { destAmount: BigInt(Math.floor(amount * rate * 10 ** dd)).toString() } })
  })
})

const req = (sell: Token, buy: Token, amount: bigint, hubs?: Token[]) => ({
  aggregator: 'best' as const,
  chainId: gnosis.id,
  sell,
  buy,
  sellAmount: amount,
  taker: TAKER as `0x${string}`,
  slippageBps: 30n,
  oracle: { sell: usd(sell.decimals), buy: usd(buy.decimals) },
  hubs,
})
const pair = (a: Token, b: Token, rate: number) => (rates[`${a.address}>${b.address}`] = rate)

describe('route in two steps (A13)', () => {
  it('keeps a direct quote that loses 0.5 % or less, without asking the hubs', async () => {
    pair(SUSDE, EURE, 0.996)
    const q = await getQuote(req(SUSDE, EURE, 10n ** 21n, [USDC]))
    expect(q.route).toBeUndefined()
    expect(asked).toEqual([`${SUSDE.address}>${EURE.address}`])
  })

  it('goes through a hub when the direct route is missing', async () => {
    pair(SUSDE, USDC, 0.999)
    pair(USDC, EURE, 0.999)
    const q = await getQuote(req(SUSDE, EURE, 1000n * 10n ** 18n, [USDC, WETH]))
    expect(q.simulated).toBe(false)
    expect(q.hub).toMatchObject({ token: USDC, beat: undefined })
    expect(q.route!.map((l) => `${l.sell.symbol}>${l.buy.symbol}`)).toEqual(['sUSDe>USDC', 'USDC>EURe'])
    // the second step sells what the first one guarantees
    expect(q.route![1].sellAmount).toBe(q.route![0].minOut)
    expect(quoteLabel(q)).toBe('Velora')
    expect(quoteSteps(q, EURE.address).map((s) => s.tokenOut)).toEqual([USDC.address, EURE.address])
  })

  it('beats a direct quote that loses too much, and says so', async () => {
    pair(SUSDE, EURE, 0.97)
    pair(SUSDE, USDC, 0.999)
    pair(USDC, EURE, 0.999)
    pair(SUSDE, WETH, 0.99)
    pair(WETH, EURE, 0.99)
    const q = await getQuote(req(SUSDE, EURE, 1000n * 10n ** 18n, [USDC, WETH]))
    expect(q.hub?.token).toEqual(USDC)
    expect(q.hub?.beat).toEqual({ aggregator: 'velora', buyAmount: 970n * 10n ** 18n })
  })

  it('keeps the costly direct quote when no hub does better', async () => {
    pair(SUSDE, EURE, 0.97)
    pair(SUSDE, USDC, 0.9)
    pair(USDC, EURE, 0.9)
    const q = await getQuote(req(SUSDE, EURE, 1000n * 10n ** 18n, [USDC]))
    expect(q.route).toBeUndefined()
    expect(q.buyAmount).toBe(970n * 10n ** 18n)
  })

  it('leaves out hubs that are one side of the pair, and a wallet swap', async () => {
    pair(SUSDE, EURE, 0.9)
    const own = await getQuote(req(SUSDE, EURE, 10n ** 21n, [SUSDE, EURE]))
    expect(own.route).toBeUndefined()
    asked.length = 0
    await getQuote({ ...req(SUSDE, EURE, 10n ** 21n, [USDC]), exclude: ['oneinch'] })
    expect(asked).toEqual([`${SUSDE.address}>${EURE.address}`])
  })

  it('without hubs, nothing changes', async () => {
    pair(SUSDE, EURE, 0.9)
    const q = await getQuote(req(SUSDE, EURE, 10n ** 21n))
    expect(q.route).toBeUndefined()
    expect(asked).toHaveLength(1)
  })
})

describe('hub tokens', () => {
  it('picks the stablecoins then WETH, in that order', () => {
    expect(hubTokens([WETH, tok('GHO', 9), USDC]).map((t) => t.symbol)).toEqual(['USDC', 'WETH'])
    expect(hubTokens(undefined)).toEqual([])
  })
})
