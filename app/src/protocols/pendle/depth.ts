/**
 * M2: depth of a PT's Pendle pool, as the Scanner counts it. For each PT, Pendle's RouterStatic prices a ladder of
 * buys and sells (10 k$ to 30 M$) in one multicall per network; the size at which the price impact reaches 0.5 % is
 * read off that ladder, on each side. A loop buys leverage x capital of PT and sells as much to close, so the capital a
 * pool takes is its smaller side over the leverage.
 */
import { getAddress, parseUnits, zeroAddress, type Address } from 'viem'
import { readContracts } from '@wagmi/core'
import { wagmiConfig } from '../../chain/wagmi'
import { PENDLE_ROUTER_STATIC } from '../../config'
import { daysToMaturity, isExpired, ptPriceFromApy, staticAbi, type PtInfo } from './pt'

/** price impact the depth is measured at */
export const DEPTH_IMPACT = 0.005
/** sizes tried on each side, USD */
export const DEPTH_SIZES_USD = [1e4, 3e4, 1e5, 3e5, 1e6, 3e6, 1e7, 3e7] as const

/** a PT to measure: its infos, its USD price and decimals (from the lending market that lists it) */
export type PtProbe = { pt: PtInfo; ptUsd: number; ptDecimals: number }

/** the largest buy and sell of the PT that stay under DEPTH_IMPACT, USD */
export type PtDepth = { buyUsd: number; sellUsd: number }

export const depthKey = (chainId: number, pt: Address) => `${chainId}:${pt.toLowerCase()}`

/**
 * Size at which the impact reaches `limit`, from points sorted by size (impact Infinity where the pool refused):
 * linear between two points, from zero below the first; the last size when even it stays under the limit.
 */
export function depthAt(points: { size: number; impact: number }[], limit = DEPTH_IMPACT): number {
  let prev = { size: 0, impact: 0 }
  for (const p of points) {
    if (p.impact <= limit) {
      prev = p
      continue
    }
    if (!Number.isFinite(p.impact)) return prev.size
    return prev.size + ((p.size - prev.size) * (limit - prev.impact)) / (p.impact - prev.impact)
  }
  return prev.size
}

/** the capital a loop at `leverage` can put through the pool both ways */
export const ptCapacityUsd = (d: PtDepth, leverage: number) => Math.min(d.buyUsd, d.sellUsd) / Math.max(1, leverage)

/** a token the SY both takes and gives (its own, or its underlying), not the native coin: the router's plain path */
function plainToken(pt: PtInfo) {
  const usable = (t: { address: Address }) => t.address !== zeroAddress
  const outs = new Set(pt.tokensOut.filter(usable).map((t) => t.address.toLowerCase()))
  return pt.tokensIn.filter(usable).find((t) => outs.has(t.address.toLowerCase())) ?? pt.tokensIn.find(usable)
}

const units = (usd: number, unitUsd: number, decimals: number) => parseUnits((usd / unitUsd).toFixed(Math.min(decimals, 6)), decimals)

/** Depth of every PT of one network; a PT with no answer at all is left out (its capacity stays the market's). */
export async function readPtDepths(chainId: number, probes: PtProbe[]): Promise<Map<string, PtDepth>> {
  const out = new Map<string, PtDepth>()
  const router = PENDLE_ROUTER_STATIC[chainId]
  const now = Date.now() / 1000
  const live = probes.flatMap((p) => {
    const token = plainToken(p.pt)
    return router && p.pt.market && !isExpired(p.pt, now) && token && p.ptUsd > 0 ? [{ ...p, market: p.pt.market, token }] : []
  })
  if (live.length === 0) return out
  const n = DEPTH_SIZES_USD.length
  const calls = live.flatMap(({ pt, ptUsd, ptDecimals, market, token }) => {
    // the token in is priced like the PT's underlying: the PT over its price in it (close enough to place the ladder;
    // each point is then measured by the PT it really buys)
    const assetUsd = ptUsd / ptPriceFromApy(pt.impliedApy ?? 0, daysToMaturity(pt, now))
    return [
      ...DEPTH_SIZES_USD.map(
        (usd) =>
          ({
            chainId,
            address: router,
            abi: staticAbi,
            functionName: 'swapExactTokenForPtStatic',
            args: [market, token.address, units(usd, assetUsd, token.decimals)],
          }) as const,
      ),
      ...DEPTH_SIZES_USD.map(
        (usd) =>
          ({
            chainId,
            address: router,
            abi: staticAbi,
            functionName: 'swapExactPtForTokenStatic',
            args: [market, units(usd, ptUsd, ptDecimals), token.address],
          }) as const,
      ),
    ]
  })
  const res = await readContracts(wagmiConfig, { contracts: calls, allowFailure: true })
  live.forEach(({ pt, ptUsd, ptDecimals }, i) => {
    const at = (j: number) => res[i * 2 * n + j]
    const ptValue = (amount: bigint) => (Number(amount) / 10 ** ptDecimals) * ptUsd
    const buys = DEPTH_SIZES_USD.map((usd, j) => {
      const r = at(j).result as readonly bigint[] | undefined
      return r ? { size: ptValue(r[0]), impact: Number(r[3]) / 1e18 } : { size: usd, impact: Infinity }
    })
    const sells = DEPTH_SIZES_USD.map((usd, j) => {
      const r = at(n + j).result as readonly bigint[] | undefined
      return r ? { size: usd, impact: Number(r[3]) / 1e18 } : { size: usd, impact: Infinity }
    })
    if (![...buys, ...sells].some((p) => Number.isFinite(p.impact))) return
    out.set(depthKey(chainId, getAddress(pt.pt)), { buyUsd: depthAt(buys), sellUsd: depthAt(sells) })
  })
  return out
}

/** The react-query options of the depths of a network's PTs, kept ten minutes. */
export const ptDepthQuery = (chainId: number, probes: PtProbe[]) => ({
  queryKey: ['pendle-depth', chainId, ...probes.map((p) => `${p.pt.pt}:${p.ptUsd.toPrecision(3)}`)],
  queryFn: () => readPtDepths(chainId, probes),
  enabled: probes.length > 0,
  staleTime: 600_000,
  retry: 1,
})
