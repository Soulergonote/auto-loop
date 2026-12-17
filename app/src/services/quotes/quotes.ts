import { getAddress, hexToBigInt, isAddress, isHex, slice, type Address, type Hex } from 'viem'
import {
  AGGREGATORS,
  KYBER_CHAIN_SLUGS,
  KYBER_CLIENT_ID,
  KYBER_INCLUDED_SOURCES,
  ONEINCH_API_KEY,
  QUOTE_MODE,
  TYCHO_API_KEY,
  TYCHO_API_URL,
  TYCHO_CHAIN_SLUGS,
  TYCHO_ENABLED,
  VELORA_EXCLUDE_DEXS,
  VELORA_INCLUDE_DEXS,
  VELORA_PARTNER,
  GSM_ADAPTER,
  aggregatorsFor,
  ghoOn,
  gsmsOn,
  pendleChain,
  routerOf,
  type AggregatorChoice,
  type AggregatorId,
  type Gsm,
  type Token,
} from '../../config'
import { gsmCalldata, quoteGsmBuy, quoteGsmSell } from '../../protocols/gho/gsm'
import { getPublicClient } from '@wagmi/core'
import { wagmiConfig } from '../../chain/wagmi'
import { applySlippage, oracleSwapOut, type Side } from '../../domain/math'
import { WARN_SWAP_LOSS, swapLoss } from '../../domain/economics'
import {
  PENDLE_ROUTER_ADDRESS,
  isExpired,
  mintableTokensIn,
  pendleCalldataProblem,
  quoteBuyPt,
  quoteSellPt,
  readPt,
  syDepositRoom,
  type PtInfo,
} from '../../protocols/pendle/pt'

export type QuoteRequest = {
  aggregator: AggregatorChoice
  chainId: number
  sell: Token
  buy: Token
  sellAmount: bigint
  /** the executor contract: it holds the tokens when the router is called */
  taker: Address
  slippageBps: bigint
  /** oracle prices, only used by the simulated quote */
  oracle: { sell: Side; buy: Side }
  /** aggregators 'best' must leave out (a wallet swap: those whose calldata the app cannot read back) */
  exclude?: AggregatorId[]
  /**
   * tokens a route in two steps may go through (sell → hub → buy) when the direct quote fails or loses more than
   * `HUB_TRIGGER_LOSS` (A13); only for a contract that runs several swaps in a row (not v1, not a wallet swap)
   */
  hubs?: Token[]
}

export type Quote = {
  aggregator: AggregatorId
  router: Address
  data: Hex
  sellAmount: bigint
  buyAmount: bigint
  minOut: bigint
  /** true when the quote was computed locally from oracle prices: it cannot be executed */
  simulated: boolean
  /** why the live quote was not used, when simulated */
  fallbackReason?: string
  fetchedAt: number
  /** 'best' mode: what each aggregator offered (or why it could not quote) */
  alternatives?: { aggregator: AggregatorId; buyAmount?: bigint; error?: string }[]
  /**
   * Several swaps in a row (contract v2 runs them in one transaction, each one selling what the previous one
   * delivered): set for a route through Pendle. `router`, `data` and `minOut` above are then the last leg's.
   */
  route?: RouteLeg[]
  /** the Pendle leg of the route: buy, sell or (after maturity) redeem of a PT */
  pendle?: { kind: 'buy' | 'sell' | 'redeem'; pt: Address; priceImpact: number; fixedApy?: number; expiry: number }
  /**
   * the GHO Stability Module leg of the route (GHO at 1:1 minus its fee, no price impact), and the best direct quote it
   * beat (none when no aggregator could quote)
   */
  gsm?: { label: string; fee: bigint; feeToken: Token; beat?: { aggregator: AggregatorId; buyAmount: bigint } }
  /** a route in two steps through this token (A13), and the direct quote it beat (none when it failed or was simulated) */
  hub?: { token: Token; beat?: { aggregator: AggregatorId; buyAmount: bigint } }
}

export type RouteLeg = {
  via: AggregatorId | 'pendle' | 'gsm'
  router: Address
  sell: Token
  buy: Token
  sellAmount: bigint
  buyAmount: bigint
  minOut: bigint
  data: Hex
}

/** One contract step per leg of the quote (a single step for a plain aggregator quote). */
export function quoteSteps(q: Quote, tokenOut: Address): { router: Address; tokenOut: Address; data: Hex; minOut: bigint }[] {
  if (!q.route) return [{ router: q.router, tokenOut, data: q.data, minOut: q.minOut }]
  if (q.route.at(-1)!.buy.address.toLowerCase() !== tokenOut.toLowerCase()) throw new Error('Le devis ne finit pas dans le bon token')
  return q.route.map((l) => ({ router: l.router, tokenOut: l.buy.address, data: l.data, minOut: l.minOut }))
}

/** Who quotes a leg, as shown. */
export const legLabel = (l: RouteLeg): string => (l.via === 'pendle' ? 'Pendle' : l.via === 'gsm' ? 'GSM GHO' : AGGREGATORS[l.via].label)

/** Who quotes it, as shown: the aggregator, Pendle, the GSM, or several for a route. */
export function quoteLabel(q: Quote): string {
  if (!q.route) return AGGREGATORS[q.aggregator].label
  return [...new Set(q.route.map(legLabel))].join(' + ')
}

type SingleRequest = QuoteRequest & { aggregator: AggregatorId }

export class QuoteError extends Error {}

/** Estimated cost of a simulated swap (aggregator fee + price impact), bps. */
const SIMULATED_COST_BPS = 15n

export async function getQuote(req: QuoteRequest, signal?: AbortSignal): Promise<Quote> {
  const hubs = hubsFor(req)
  if (!hubs.length) return directQuote(req, signal)
  const direct = await directQuote(req, signal).catch((e: unknown) => e as Error)
  const live = direct instanceof Error || direct.simulated ? undefined : direct
  if (live && swapLoss(req.sellAmount, req.oracle.sell, live.buyAmount, req.oracle.buy) <= HUB_TRIGGER_LOSS) return live
  if (signal?.aborted) throw direct instanceof Error ? direct : new QuoteError('devis annulé')
  const viaHub = await hubRoute(req, hubs, signal).catch((e: unknown) => e as Error)
  if (!(viaHub instanceof Error) && (!live || viaHub.buyAmount > live.buyAmount)) {
    return { ...viaHub, hub: { ...viaHub.hub!, beat: live && { aggregator: live.aggregator, buyAmount: live.buyAmount } } }
  }
  if (direct instanceof Error) throw viaHub instanceof Error ? new QuoteError(`${direct.message} ; en 2 étapes : ${viaHub.message}`) : direct
  return direct
}

/** Above this loss at oracle prices, a direct quote is compared with the routes in two steps (the app's swap warning). */
export const HUB_TRIGGER_LOSS = WARN_SWAP_LOSS
/** at most this many hubs are tried: each costs two quotes per aggregator */
const MAX_HUBS = 3

/** The hubs a request may go through: none for a PT (Pendle builds its own route), a wallet swap or the mock mode. */
function hubsFor(req: QuoteRequest): Token[] {
  if (!req.hubs?.length || req.exclude || QUOTE_MODE === 'mock' || same(req.sell.address, req.buy.address)) return []
  const seen = new Set<string>()
  return req.hubs
    .filter((h) => {
      const k = h.address.toLowerCase()
      if (seen.has(k) || same(h.address, req.sell.address) || same(h.address, req.buy.address)) return false
      seen.add(k)
      return true
    })
    .slice(0, MAX_HUBS)
}

/**
 * sell → hub → buy, each step by the best aggregator; the second step sells what the first one guarantees (the rest
 * goes back to the user with the contract's leftovers, as in a Pendle route). The hub that gives the most wins.
 */
async function hubRoute(req: QuoteRequest, hubs: Token[], signal?: AbortSignal): Promise<Quote> {
  if (pendleChain(req.chainId)) {
    const [ps, pb] = await Promise.all([readPt(req.chainId, req.sell.address), readPt(req.chainId, req.buy.address)])
    if (ps || pb) throw new QuoteError('un PT passe par Pendle')
  }
  const settled = await Promise.allSettled(hubs.map((hub) => hubRouteVia(req, hub, signal)))
  const ok = settled.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : []))
  if (ok.length) return ok.reduce((a, b) => (b.buyAmount > a.buyAmount ? b : a))
  throw new QuoteError(settled.map((r, i) => `via ${hubs[i].symbol} : ${r.status === 'rejected' ? String(r.reason?.message ?? r.reason) : ''}`).join(' ; '))
}

async function hubRouteVia(req: QuoteRequest, hub: Token, signal?: AbortSignal): Promise<Quote> {
  const first = await liveLeg({ ...req, buy: hub }, signal)
  const second = await liveLeg({ ...req, sell: hub, sellAmount: first.minOut }, signal)
  const legs: RouteLeg[] = [
    {
      via: first.aggregator,
      router: first.router,
      sell: req.sell,
      buy: hub,
      sellAmount: req.sellAmount,
      buyAmount: first.buyAmount,
      minOut: first.minOut,
      data: first.data,
    },
    {
      via: second.aggregator,
      router: second.router,
      sell: hub,
      buy: req.buy,
      sellAmount: first.minOut,
      buyAmount: second.buyAmount,
      minOut: second.minOut,
      data: second.data,
    },
  ]
  return {
    aggregator: first.aggregator,
    router: second.router,
    data: second.data,
    sellAmount: req.sellAmount,
    buyAmount: second.buyAmount,
    minOut: second.minOut,
    simulated: false,
    fetchedAt: Date.now(),
    route: legs,
    hub: { token: hub },
  }
}

/** The quote without the routes in two steps: Pendle for a PT, the GSM next to the aggregators for GHO, else the aggregators. */
async function directQuote(req: QuoteRequest, signal?: AbortSignal): Promise<Quote> {
  if (QUOTE_MODE !== 'mock' && pendleChain(req.chainId)) {
    const [ps, pb] = await Promise.all([readPt(req.chainId, req.sell.address), readPt(req.chainId, req.buy.address)])
    if (ps || pb) {
      try {
        return await pendleRoute(req, ps, pb, signal)
      } catch (e) {
        if (QUOTE_MODE === 'live' || signal?.aborted) throw e
        const first = req.aggregator === 'best' ? (aggregatorsFor(req.chainId)[0] ?? 'velora') : req.aggregator
        return simulatedQuote({ ...req, aggregator: first }, `Pendle : ${e instanceof Error ? e.message : String(e)}`)
      }
    }
  }
  if (QUOTE_MODE !== 'mock' && gsmApplies(req)) return withGsm(req, signal)
  if (req.aggregator === 'best') return bestQuote(req, signal)
  return singleQuote(req as SingleRequest, signal)
}

/**
 * GHO on one side and a GSM on the chain. Not for a swap from the wallet (`exclude` set): its calldata is decoded
 * and checked before signing (swapCalldata.ts), which knows the aggregators' formats, not the adapter's.
 */
const gsmApplies = (req: QuoteRequest) => {
  const gho = ghoOn(req.chainId)
  return !req.exclude && !!gho && (same(req.sell.address, gho) || same(req.buy.address, gho)) && !same(req.sell.address, req.buy.address)
}

/**
 * The direct quote and the route through the GSM, side by side; the one that gives more wins. The GSM is only
 * tried when the executor may call the adapter; a direct quote that failed or is simulated loses to a GSM route.
 */
async function withGsm(req: QuoteRequest, signal?: AbortSignal): Promise<Quote> {
  const direct = (req.aggregator === 'best' ? bestQuote(req, signal) : singleQuote(req as SingleRequest, signal)).catch((e: unknown) => e as Error)
  const viaGsm = (await routerAllowed(req.chainId, req.taker, GSM_ADAPTER))
    ? gsmRoute(req, signal).catch((e: unknown) => e as Error)
    : Promise.resolve(new QuoteError('le contrat n’autorise pas l’adaptateur GSM (déployé avant son ajout)'))
  const [d, g] = await Promise.all([direct, viaGsm])
  const live = d instanceof Error || d.simulated ? undefined : d
  if (!(g instanceof Error) && (!live || g.buyAmount > live.buyAmount)) {
    return { ...g, gsm: { ...g.gsm!, beat: live && { aggregator: live.aggregator, buyAmount: live.buyAmount } } }
  }
  if (d instanceof Error) throw g instanceof Error ? new QuoteError(`${d.message} ; GSM : ${g.message}`) : d
  return d
}

/**
 * GHO through the GSM: when GHO is bought, the stablecoin of a GSM (swapped from the sold token by an aggregator first
 * when it is another one) is sold to the GSM; when GHO is sold, it buys the GSM's stablecoin, swapped on by an
 * aggregator when another token is wanted. On Ethereum (USDC and USDT GSMs) the better of the two is kept.
 */
async function gsmRoute(req: QuoteRequest, signal?: AbortSignal): Promise<Quote> {
  const gsms = gsmsOn(req.chainId)
  const direct = gsms.find((g) => same(g.asset, same(req.buy.address, g.gho) ? req.sell.address : req.buy.address))
  const settled = await Promise.allSettled((direct ? [direct] : gsms).map((g) => gsmRouteVia(req, g, signal)))
  const ok = settled.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : []))
  if (ok.length) return ok.reduce((a, b) => (b.buyAmount > a.buyAmount ? b : a))
  throw new QuoteError(settled.map((r) => (r.status === 'rejected' ? String(r.reason?.message ?? r.reason) : '')).join(' ; '))
}

async function gsmRouteVia(req: QuoteRequest, g: Gsm, signal?: AbortSignal): Promise<Quote> {
  const legs: RouteLeg[] = []
  const buying = same(req.buy.address, g.gho)
  const stable = same(req.sell.address, g.asset) ? req.sell : same(req.buy.address, g.asset) ? req.buy : stableToken(g)
  const ghoToken = buying ? req.buy : req.sell
  let token = req.sell
  let amount = req.sellAmount
  const aggregatorLeg = async (buy: Token) => {
    const q = await liveLeg({ ...req, sell: token, buy, sellAmount: amount }, signal)
    legs.push({ via: q.aggregator, router: q.router, sell: token, buy, sellAmount: amount, buyAmount: q.buyAmount, minOut: q.minOut, data: q.data })
    token = buy
    amount = q.minOut
  }
  const gsmLeg = async (side: 'sell' | 'buy', buy: Token) => {
    const first = legs.length === 0
    const leg = side === 'sell' ? await quoteGsmSell(req.chainId, g, amount, GSM_ADAPTER) : await quoteGsmBuy(req.chainId, g, amount)
    if (leg.problem) throw new QuoteError(`${g.label} : ${leg.problem}`)
    // after an aggregator, the leg takes everything it delivered: its exact amount is only known on chain
    const data = gsmCalldata(side, g, first ? amount : undefined, leg.minOut, req.taker)
    legs.push({ via: 'gsm', router: GSM_ADAPTER, sell: token, buy, sellAmount: amount, buyAmount: leg.out, minOut: leg.minOut, data })
    token = buy
    amount = leg.minOut
    return leg.fee
  }
  let fee: bigint
  if (buying) {
    if (!same(token.address, g.asset)) await aggregatorLeg(stable)
    fee = await gsmLeg('sell', req.buy)
  } else {
    fee = await gsmLeg('buy', stable)
    if (!same(token.address, req.buy.address)) await aggregatorLeg(req.buy)
  }
  const last = legs.at(-1)!
  const firstAggregator = legs.find((l) => l.via !== 'gsm')?.via as AggregatorId | undefined
  return {
    aggregator: firstAggregator ?? (req.aggregator === 'best' ? (aggregatorsFor(req.chainId)[0] ?? 'kyber') : req.aggregator),
    router: last.router,
    data: last.data,
    sellAmount: req.sellAmount,
    buyAmount: last.buyAmount,
    minOut: last.minOut,
    simulated: false,
    fetchedAt: Date.now(),
    route: legs,
    gsm: { label: g.label, fee, feeToken: ghoToken },
  }
}

/** The GSM's stablecoin as a token of the route (USDC/USDT: 6 decimals on every chain with a GSM). */
const stableToken = (g: Gsm): Token => {
  const symbol = g.label.replace('GSM ', '')
  return { symbol, name: symbol, address: g.asset, decimals: 6 }
}

const allowedCache = new Map<string, Promise<boolean>>()

/**
 * Whether the taker can call this aggregator's router. Only an optional aggregator (1inch) is checked: an executor
 * deployed before it was added does not whitelist it. A taker without code (the user's wallet, or the fork-test
 * address of a contract still to deploy, which will whitelist it) can call any router.
 */
function takerAllows(chainId: number, taker: Address, id: AggregatorId): Promise<boolean> {
  if (!AGGREGATORS[id].optional) return Promise.resolve(true)
  return routerAllowed(chainId, taker, routerOf(id, chainId))
}

/** Whether the taker whitelists `router`; a taker without code (wallet, fork-test address) can call any. */
function routerAllowed(chainId: number, taker: Address, router: Address): Promise<boolean> {
  const key = `${chainId}:${taker.toLowerCase()}:${router}`
  let p = allowedCache.get(key)
  if (!p) {
    p = (async () => {
      const client = getPublicClient(wagmiConfig, { chainId })
      if (!client) return false
      const code = await client.getCode({ address: taker })
      if (!code || code === '0x') return true
      return client.readContract({
        address: taker,
        abi: [{ type: 'function', name: 'isRouterAllowed', stateMutability: 'view', inputs: [{ type: 'address' }], outputs: [{ type: 'bool' }] }],
        functionName: 'isRouterAllowed',
        args: [router],
      })
    })().catch(() => {
      allowedCache.delete(key)
      return false
    })
    allowedCache.set(key, p)
  }
  return p
}

/** The aggregators that can quote this request: they cover the chain and the executor may call their router. */
async function usableAggregators(req: QuoteRequest): Promise<AggregatorId[]> {
  const ids = aggregatorsFor(req.chainId).filter((id) => !req.exclude?.includes(id))
  const ok = await Promise.all(ids.map((id) => takerAllows(req.chainId, req.taker, id)))
  return ids.filter((_, i) => ok[i])
}

/** A live quote between two non-PT tokens, never simulated: the leg of a route has no oracle price of its own. */
async function liveLeg(req: QuoteRequest, signal?: AbortSignal): Promise<Quote> {
  if (req.aggregator !== 'best') return liveQuote(req as SingleRequest, signal)
  const ids = await usableAggregators(req)
  const settled = await Promise.allSettled(ids.map((aggregator) => liveQuote({ ...req, aggregator }, signal)))
  const quotes = settled.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : []))
  if (quotes.length) return quotes.reduce((a, b) => (b.buyAmount > a.buyAmount ? b : a))
  throw new QuoteError(
    settled.map((r, i) => `${AGGREGATORS[ids[i]].label} : ${r.status === 'rejected' ? String(r.reason?.message ?? r.reason) : ''}`).join(' ; '),
  )
}

const same = (a: Address, b: Address) => a.toLowerCase() === b.toLowerCase()
const has = (list: Token[], t: Address) => list.find((x) => same(x.address, t))

/**
 * A route through Pendle when either side is a PT: sell (or, after maturity, redeem) the PT for a token its SY gives
 * out, swap with an aggregator when needed, and buy the PT with a token its SY takes in. Each leg sells the previous
 * leg's guaranteed minimum; what a leg delivers above it goes back to the user with the contract's leftovers.
 */
async function pendleRoute(req: QuoteRequest, ps: PtInfo | undefined, pb: PtInfo | undefined, signal?: AbortSignal): Promise<Quote> {
  const legs: RouteLeg[] = []
  let token = req.sell
  let amount = req.sellAmount
  let pendle: Quote['pendle']
  const aggregatorLeg = async (buy: Token) => {
    const q = await liveLeg({ ...req, sell: token, buy, sellAmount: amount }, signal)
    legs.push({ via: q.aggregator, router: q.router, sell: token, buy, sellAmount: amount, buyAmount: q.buyAmount, minOut: q.minOut, data: q.data })
    token = buy
    amount = q.minOut
  }
  if (ps) {
    const out = has(ps.tokensOut, req.buy.address) ?? (pb && ps.tokensOut.find((t) => has(pb.tokensIn, t.address))) ?? ps.tokensOut[0]
    if (!out) throw new QuoteError('le SY du PT ne rend aucun token')
    const leg = await quoteSellPt(req.chainId, ps, amount, out.address, req.taker, req.slippageBps)
    const target = leg.kind === 'redeem' ? ps.yt : ps.market!
    const problem = pendleCalldataProblem(leg.data, { kind: leg.kind, receiver: req.taker, target, token: out.address, amountIn: amount, minOut: leg.minOut })
    if (problem) throw new QuoteError(problem)
    legs.push({
      via: 'pendle',
      router: PENDLE_ROUTER_ADDRESS,
      sell: token,
      buy: out,
      sellAmount: amount,
      buyAmount: leg.out,
      minOut: leg.minOut,
      data: leg.data,
    })
    pendle = { kind: leg.kind, pt: ps.pt, priceImpact: leg.priceImpact, expiry: ps.expiry }
    token = out
    amount = leg.minOut
  }
  if (pb) {
    if (isExpired(pb)) throw new QuoteError(`${req.buy.symbol} est échu : il ne s’achète plus`)
    // a token the SY deposits into a full vault (USD3 at its cap, 2026-11-09) would revert: bought as the yield token instead
    const tokensIn = mintableTokensIn(pb.tokensIn, await syDepositRoom(req.chainId, pb.sy), token.address, amount)
    const tin = has(tokensIn, token.address) ?? tokensIn[0]
    if (!tin) throw new QuoteError('le SY du PT ne prend aucun token')
    if (!same(tin.address, token.address)) await aggregatorLeg(tin)
    const leg = await quoteBuyPt(req.chainId, pb, token.address, amount, req.taker, req.slippageBps)
    const problem = pendleCalldataProblem(leg.data, {
      kind: 'buy',
      receiver: req.taker,
      target: pb.market!,
      token: token.address,
      amountIn: amount,
      minOut: leg.minOut,
    })
    if (problem) throw new QuoteError(problem)
    legs.push({
      via: 'pendle',
      router: PENDLE_ROUTER_ADDRESS,
      sell: token,
      buy: req.buy,
      sellAmount: amount,
      buyAmount: leg.out,
      minOut: leg.minOut,
      data: leg.data,
    })
    // a roll (PT to PT) shows the PT it buys
    pendle = { kind: 'buy', pt: pb.pt, priceImpact: leg.priceImpact + (pendle?.priceImpact ?? 0), fixedApy: leg.fixedApy, expiry: pb.expiry }
  } else if (!same(token.address, req.buy.address)) await aggregatorLeg(req.buy)
  if (legs.length > 4) throw new QuoteError('route trop longue')
  const last = legs.at(-1)!
  const firstAggregator = legs.find((l) => l.via !== 'pendle')?.via as AggregatorId | undefined
  return {
    aggregator: firstAggregator ?? (req.aggregator === 'best' ? (aggregatorsFor(req.chainId)[0] ?? 'velora') : req.aggregator),
    router: last.router,
    data: last.data,
    sellAmount: req.sellAmount,
    buyAmount: last.buyAmount,
    minOut: last.minOut,
    simulated: false,
    fetchedAt: Date.now(),
    route: legs,
    pendle,
  }
}

/** Asks every aggregator that quotes on the chain in parallel and keeps the one that gives the most. */
async function bestQuote(req: QuoteRequest, signal?: AbortSignal): Promise<Quote> {
  const ids = QUOTE_MODE === 'mock' ? aggregatorsFor(req.chainId) : await usableAggregators(req)
  if (ids.length === 0) throw new QuoteError('aucun agrégateur ne cote sur ce réseau')
  if (QUOTE_MODE === 'mock') return simulatedQuote({ ...req, aggregator: ids[0] })
  const settled = await Promise.allSettled(ids.map((aggregator) => liveQuote({ ...req, aggregator }, signal)))
  const alternatives = settled.map((r, i) =>
    r.status === 'fulfilled'
      ? { aggregator: ids[i], buyAmount: r.value.buyAmount }
      : { aggregator: ids[i], error: r.reason instanceof Error ? r.reason.message : String(r.reason) },
  )
  const quotes = settled.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : []))
  if (quotes.length) return { ...quotes.reduce((a, b) => (b.buyAmount > a.buyAmount ? b : a)), alternatives }
  const reason = alternatives.map((a) => labelled(a.aggregator, a.error ?? '')).join(' ; ')
  if (QUOTE_MODE === 'live' || signal?.aborted) throw new QuoteError(reason)
  return { ...simulatedQuote({ ...req, aggregator: ids[0] }, reason), alternatives }
}

async function singleQuote(req: SingleRequest, signal?: AbortSignal): Promise<Quote> {
  if (QUOTE_MODE === 'mock') return simulatedQuote(req)
  try {
    return await liveQuote(req, signal)
  } catch (e) {
    if (QUOTE_MODE === 'live' || signal?.aborted) throw e
    return simulatedQuote(req, labelled(req.aggregator, e instanceof Error ? e.message : String(e)))
  }
}

/** "Label : message", without repeating the label when the message already starts with it. */
function labelled(id: AggregatorId, message: string): string {
  const label = AGGREGATORS[id].label
  return message.startsWith(`${label} `) ? message : `${label} : ${message}`
}

export function simulatedQuote(req: SingleRequest, fallbackReason?: string): Quote {
  const buyAmount = oracleSwapOut(req.sellAmount, req.oracle.sell, req.oracle.buy, SIMULATED_COST_BPS)
  return {
    aggregator: req.aggregator,
    router: routerOf(req.aggregator, req.chainId),
    data: '0x',
    sellAmount: req.sellAmount,
    buyAmount,
    minOut: applySlippage(buyAmount, req.slippageBps),
    simulated: true,
    fallbackReason,
    fetchedAt: Date.now(),
  }
}

async function liveQuote(req: SingleRequest, signal?: AbortSignal): Promise<Quote> {
  if (!(await takerAllows(req.chainId, req.taker, req.aggregator))) {
    throw new QuoteError(`${AGGREGATORS[req.aggregator].label} n’est pas autorisé dans ce contrat (déployé avant son ajout)`)
  }
  const raw = await LIVE[req.aggregator](req, signal)
  const expected = routerOf(req.aggregator, req.chainId)
  if (!isAddress(raw.to) || getAddress(raw.to) !== expected) {
    throw new QuoteError(`${AGGREGATORS[req.aggregator].label} renvoie un routeur inattendu (${raw.to})`)
  }
  if (!isHex(raw.data) || raw.data.length < 10) throw new QuoteError('calldata vide')
  if (raw.value && BigInt(raw.value) !== 0n) throw new QuoteError('le devis demande de l’ETH natif')
  const buyAmount = BigInt(raw.buyAmount)
  // The aggregator already enforces its own min, the contract re-checks ours as a balance delta.
  return {
    aggregator: req.aggregator,
    router: expected,
    data: raw.data as Hex,
    sellAmount: req.sellAmount,
    buyAmount,
    minOut: applySlippage(buyAmount, req.slippageBps),
    simulated: false,
    fetchedAt: Date.now(),
  }
}

/** Velora's public API allows any origin (CORS *), so the browser calls it directly: no server needed. */
const VELORA_API = 'https://api.paraswap.io'
const KYBER_API = 'https://aggregator-api.kyberswap.com'
/** 1inch's API also allows any origin; it needs the key, and the free plan takes about one request per second. */
const ONEINCH_API = 'https://api.1inch.dev/swap/v6.0'
/** AggregationRouterV6 swap(executor, desc, data): the generic method, the one whose terms can be read back. */
const ONEINCH_SWAP = '0x07ed2379'

let oneinchSlot = Promise.resolve()
/** Spaces the 1inch calls 1.1 s apart (free plan: 1 request/s, more answers 429). */
function oneinchTurn(): Promise<void> {
  const turn = oneinchSlot
  oneinchSlot = turn.then(() => new Promise((r) => setTimeout(r, 1100)))
  return turn
}

type RawQuote = { to: string; data: string; value?: string; buyAmount: string }

// raw JSON of a third-party API, narrowed by each caller
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function fetchJson(url: string, init: RequestInit = {}): Promise<any> {
  let res: Response
  try {
    res = await fetch(url, init)
  } catch {
    throw new QuoteError('API injoignable')
  }
  const text = await res.text()
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let body: any
  try {
    body = JSON.parse(text)
  } catch {
    // an API host can answer 5xx with an empty body
    throw new QuoteError(res.status >= 500 ? `API injoignable (HTTP ${res.status})` : `réponse illisible (HTTP ${res.status})`)
  }
  if (!res.ok) {
    const msg = body?.reason ?? body?.description ?? body?.error ?? body?.message ?? text.slice(0, 120)
    throw new QuoteError(`HTTP ${res.status} : ${typeof msg === 'string' ? msg : JSON.stringify(msg)}`)
  }
  return body
}

const LIVE: Record<AggregatorId, (req: QuoteRequest, signal?: AbortSignal) => Promise<RawQuote>> = {
  // KyberSwap API v1: route, then build. No fee unless the integrator asks for one: any extraFee is refused.
  async kyber(req, signal) {
    const chain = KYBER_CHAIN_SLUGS[req.chainId]
    if (!chain) throw new QuoteError('KyberSwap ne couvre pas cette chaîne')
    const headers = { 'x-client-id': KYBER_CLIENT_ID }
    const q = new URLSearchParams({
      tokenIn: req.sell.address,
      tokenOut: req.buy.address,
      amountIn: req.sellAmount.toString(),
      gasInclude: 'true',
    })
    if (KYBER_INCLUDED_SOURCES) q.set('includedSources', KYBER_INCLUDED_SOURCES)
    const route = await fetchJson(`${KYBER_API}/${chain}/api/v1/routes?${q}`, { headers, signal })
    const summary = route?.data?.routeSummary
    if (!summary) throw new QuoteError(`KyberSwap : pas de route${route?.message ? ` (${route.message})` : ''}`)
    if (summary.extraFee?.feeAmount && Number(summary.extraFee.feeAmount) !== 0) {
      throw new QuoteError(`KyberSwap applique des frais (${summary.extraFee.feeAmount})`)
    }
    const built = await fetchJson(`${KYBER_API}/${chain}/api/v1/route/build`, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      signal,
      body: JSON.stringify({
        routeSummary: summary,
        sender: req.taker,
        recipient: req.taker,
        slippageTolerance: Number(req.slippageBps),
        deadline: Math.floor(Date.now() / 1000) + 20 * 60,
        source: KYBER_CLIENT_ID,
        // the executor holds no tokens yet when quoting
        skipSimulateTx: true,
      }),
    })
    const tx = built?.data
    if (!tx?.data) throw new QuoteError(`KyberSwap : construction refusée${built?.message ? ` (${built.message})` : ''}`)
    return { to: tx.routerAddress, data: tx.data, value: tx.transactionValue, buyAmount: tx.amountOut ?? summary.amountOut }
  },

  // 1inch Swap API v6.0, one call. No fee unless the integrator asks for one (no fee/referrer sent). disableEstimate:
  // the executor does not hold the tokens yet when quoting.
  async oneinch(req, signal) {
    if (!ONEINCH_API_KEY) throw new QuoteError('1inch : pas de clé API dans ce build')
    const q = new URLSearchParams({
      src: req.sell.address,
      dst: req.buy.address,
      amount: req.sellAmount.toString(),
      from: req.taker,
      origin: req.taker,
      slippage: (Number(req.slippageBps) / 100).toString(),
      disableEstimate: 'true',
      allowPartialFill: 'false',
    })
    await oneinchTurn()
    if (signal?.aborted) throw new QuoteError('annulé')
    const body = await fetchJson(`${ONEINCH_API}/${req.chainId}/swap?${q}`, { headers: { Authorization: `Bearer ${ONEINCH_API_KEY}` }, signal })
    if (!body?.tx?.data) throw new QuoteError('1inch : pas de route')
    if (String(body.tx.data).slice(0, 10).toLowerCase() !== ONEINCH_SWAP) throw new QuoteError('1inch : méthode de swap inattendue')
    return { to: body.tx.to, data: body.tx.data, value: body.tx.value, buyAmount: body.dstAmount }
  },

  // Tycho, through the hosted Fynd API: one call that solves and encodes for the taker. Any router or client fee is
  // refused (the docs mention a 0.1 bps router fee on executed swaps; none is accepted).
  async tycho(req, signal) {
    const chain = TYCHO_CHAIN_SLUGS[req.chainId]
    if (!chain) throw new QuoteError('Tycho ne couvre pas cette chaîne')
    if (!TYCHO_ENABLED) throw new QuoteError('Tycho : désactivé dans ce build')
    const headers: Record<string, string> = { 'Content-Type': 'application/json' }
    // the raw key, no Bearer prefix; the proxy adds it itself
    if (TYCHO_API_KEY) headers.Authorization = TYCHO_API_KEY
    const body = await fetchJson(`${TYCHO_API_URL}/v1/${chain}/quote`, {
      method: 'POST',
      headers,
      signal,
      body: JSON.stringify({
        orders: [
          { token_in: req.sell.address, token_out: req.buy.address, amount: req.sellAmount.toString(), side: 'sell', sender: req.taker, receiver: req.taker },
        ],
        options: { timeout_ms: 4000, encoding_options: { slippage: (Number(req.slippageBps) / 10_000).toString() } },
      }),
    })
    const order = body?.orders?.[0]
    if (!order || order.status !== 'success') throw new QuoteError(`Tycho : pas de route${order?.status ? ` (${order.status})` : ''}`)
    const fee = order.fee_breakdown
    if (!fee) throw new QuoteError('Tycho : frais non détaillés')
    if (BigInt(fee.router_fee ?? 0) !== 0n || BigInt(fee.client_fee ?? 0) !== 0n) {
      throw new QuoteError(`Tycho applique des frais (${fee.router_fee} + ${fee.client_fee})`)
    }
    if (!order.transaction?.data) throw new QuoteError('Tycho : pas de transaction')
    return { to: order.transaction.to, data: order.transaction.data, value: order.transaction.value, buyAmount: order.amount_out }
  },

  // Velora (ParaSwap) v6.2: price route, then transaction build with ignoreChecks (taker has no balance yet).
  async velora(req, signal) {
    const q = new URLSearchParams({
      srcToken: req.sell.address,
      destToken: req.buy.address,
      srcDecimals: String(req.sell.decimals),
      destDecimals: String(req.buy.decimals),
      amount: req.sellAmount.toString(),
      side: 'SELL',
      network: String(req.chainId),
      userAddress: req.taker,
      version: '6.2',
      partner: VELORA_PARTNER,
    })
    if (VELORA_INCLUDE_DEXS) q.set('includeDEXS', VELORA_INCLUDE_DEXS)
    if (VELORA_EXCLUDE_DEXS) q.set('excludeDEXS', VELORA_EXCLUDE_DEXS)
    const { priceRoute } = await fetchJson(`${VELORA_API}/prices?${q}`, { signal })
    if (!priceRoute) throw new QuoteError('Velora : pas de route')
    if (priceRoute.partnerFee) throw new QuoteError(`Velora applique des frais partenaire (${priceRoute.partnerFee} %)`)
    const tx = await fetchJson(`${VELORA_API}/transactions/${req.chainId}?ignoreChecks=true`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal,
      body: JSON.stringify({
        srcToken: req.sell.address,
        destToken: req.buy.address,
        srcDecimals: req.sell.decimals,
        destDecimals: req.buy.decimals,
        srcAmount: req.sellAmount.toString(),
        slippage: Number(req.slippageBps),
        priceRoute,
        userAddress: req.taker,
        partner: VELORA_PARTNER,
      }),
    })
    const fee = veloraCalldataFeeBps(tx.data)
    if (fee === null) throw new QuoteError('Velora : méthode de swap inattendue')
    if (fee !== 0n) throw new QuoteError(`Velora : le calldata contient des frais (${fee} bps)`)
    return { to: tx.to, data: tx.data, value: tx.value, buyAmount: priceRoute.destAmountAfterFee ?? priceRoute.destAmount }
  },
}

/** Augustus v6.2 swapExactAmountIn selector, the only method a SELL route uses. */
const VELORA_SWAP_EXACT_IN = '0xe3ead59e'

/**
 * Fee in bps encoded in Augustus v6.2 calldata: the partnerAndFee word follows the executor and the
 * 7-word swapData tuple, its low 14 bits are the fee. Returns null for an unknown method.
 */
export function veloraCalldataFeeBps(data: string): bigint | null {
  if (!isHex(data) || data.length < 2 + 8 + 9 * 64 || data.slice(0, 10).toLowerCase() !== VELORA_SWAP_EXACT_IN) return null
  const partnerAndFee = hexToBigInt(slice(data, 4 + 32 * 8, 4 + 32 * 9))
  return partnerAndFee & 0x3fffn
}
