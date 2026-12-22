/**
 * Daily history of a token's own yield (A4), so that the loop's history and the Scanner's mini-curves follow what the
 * token earned each day instead of holding today's figure. Sources, best first, each filling the days the previous left:
 *
 * 1. `onchain`: the token's exchange rate read at one block per day through an archive RPC (ARCHIVE_RPCS), the same
 *    measure as today's figure: a vault's share price or an Aave CAPO adapter's ratio, grown over 7 days; a published
 *    rate (DSR, SSR) as it stood that day.
 * 2. `pendle`: the underlying yield Pendle's API kept for each day, over every market on the token, expired ones too.
 * 3. `home`: the home-made daily history (D1, branch `data`): the figure the Scanner showed that day, whatever its source.
 *
 * Which source comes first follows where today's figure comes from (NativeYield.source). A Pendle PT earns a fixed
 * yield: it has no history to read.
 */
import { useQuery } from '@tanstack/react-query'
import { createPublicClient, fallback, getAddress, http, parseAbi, type Address, type PublicClient } from 'viem'
import { ARCHIVE_RPCS, DEMO, MARKETS, pendleChain } from '../../config'
import { wagmiConfig } from '../../chain/wagmi'
import { providerAbi } from '../../chain/abi'
import { DAY_MS, type RatePoint } from '../../domain/apyHistory'
import type { NativeYield } from './nativeYield'
import { capoAbi, sourceAbi } from './nativeYield'
import { growthToApy, plausible, rayRateToApy } from './tokenYield'
import { ONCHAIN_RATES, VAULTS } from './yieldTokens'

export type YieldHistorySource = 'onchain' | 'pendle' | 'home'
export type TokenYieldHistory = { points: RatePoint[]; sources: YieldHistorySource[] }

/** Days read by the loop's history (its 90-day window), and the 7 days before them that the first growth needs. */
export const YIELD_HISTORY_DAYS = 90
const WINDOW_DAYS = 7
/** Days of the home-made history read: 30 files of ~50 kB (gzip) each, shared by the Scanner and the loop. */
export const HOME_DAYS = 30
const HOME_URL = 'https://raw.githubusercontent.com/Soulergonote/auto-loop/data/history'
const PENDLE_API = 'https://api-v2.pendle.finance/core'
const MULTICALL3: Address = '0xcA11bde05977b3631167028862bE2a173976CA11'

const dayStart = (ms: number) => Math.floor(ms / DAY_MS) * DAY_MS

/**
 * One series out of several, by UTC day: the first series that has a day gives it (sources best first). Sorted from the
 * oldest day; `sources` lists the series that gave at least one day.
 */
export function mergeByDay<S extends string>(series: { source: S; points: RatePoint[] }[]): { points: RatePoint[]; sources: S[] } {
  const out = new Map<number, number>()
  const sources: S[] = []
  for (const s of series) {
    let used = false
    for (const p of s.points) {
      const d = dayStart(p.t)
      if (out.has(d) || !Number.isFinite(p.v)) continue
      out.set(d, p.v)
      used = true
    }
    if (used) sources.push(s.source)
  }
  return { points: [...out].sort((a, b) => a[0] - b[0]).map(([t, v]) => ({ t, v })), sources }
}

// ---------------------------------------------------------------------------------------------------------------------
// On-chain: one read per day at an old block
// ---------------------------------------------------------------------------------------------------------------------

/** A value read at a block and the block's timestamp (seconds). */
export type Sample = { ts: number; value: bigint }

/**
 * Daily yield from daily samples of an exchange rate: each sample's growth over the sample about 7 days older,
 * compounded to a year (the same measure as today's vault figure). Implausible values (a reset, a migration) are dropped.
 */
export function growthSeries(samples: Sample[], windowDays = WINDOW_DAYS): RatePoint[] {
  const sorted = [...samples].filter((s) => s.value > 0n).sort((a, b) => a.ts - b.ts)
  const out: RatePoint[] = []
  // an hour of slack: the daily blocks are placed from an average block time
  const min = windowDays * 86_400 - 3_600
  for (let i = 0; i < sorted.length; i++) {
    // the newest sample at least `windowDays` older
    let j = -1
    for (let k = i - 1; k >= 0; k--)
      if (sorted[i].ts - sorted[k].ts >= min) {
        j = k
        break
      }
    if (j < 0) continue
    const apy = growthToApy(sorted[j].value, sorted[i].value, sorted[i].ts - sorted[j].ts)
    if (plausible(apy)) out.push({ t: dayStart(sorted[i].ts * 1000), v: apy })
  }
  return out
}

/** A published per-second ray rate per day (DSR, SSR…), as it stood at each sample. */
export const rateSeries = (samples: Sample[]): RatePoint[] =>
  samples.flatMap((s) => {
    const apy = s.value >= 10n ** 27n ? rayRateToApy(s.value) : NaN
    return plausible(apy) ? [{ t: dayStart(s.ts * 1000), v: apy }] : []
  })

const clients = new Map<number, PublicClient>()
function archiveClient(chainId: number): PublicClient | undefined {
  const urls = ARCHIVE_RPCS[chainId]
  const chain = wagmiConfig.chains.find((c) => c.id === chainId)
  if (!urls || !chain) return undefined
  if (!clients.has(chainId))
    clients.set(chainId, createPublicClient({ chain, transport: fallback(urls.map((u) => http(u, { timeout: 10_000, retryCount: 1 }))) }) as PublicClient)
  return clients.get(chainId)
}

/** Blocks about one day apart over the last `days` days, newest first: placed from the head and a block that far back. */
async function dailyBlocks(client: PublicClient, days: number): Promise<bigint[]> {
  const head = await client.getBlock()
  const earlier = await client.getBlock({ blockNumber: head.number - 1_000n })
  const guess = Number(head.timestamp - earlier.timestamp) / 1_000
  const back = BigInt(Math.min(Number(head.number) - 1, Math.round((days * 86_400) / guess)))
  // the block time drifts over months: re-place the blocks between the head and the real time of the oldest one
  const oldest = await client.getBlock({ blockNumber: head.number - back })
  const perBlock = Number(head.timestamp - oldest.timestamp) / Number(back)
  if (!(perBlock > 0)) return []
  return Array.from({ length: days + 1 }, (_, k) => head.number - BigInt(Math.min(Number(head.number), Math.round((k * 86_400) / perBlock))))
}

const tsAbi = parseAbi(['function getCurrentBlockTimestamp() view returns (uint256)'])
type Call = { address: Address; abi: readonly unknown[]; functionName: string; args?: readonly unknown[] }

/** `call` at one block per day over `days` days, with each block's timestamp; blocks that fail are left out. */
async function sampleDaily(client: PublicClient, days: number, call: Call): Promise<Sample[]> {
  const blocks = await dailyBlocks(client, days)
  const out: Sample[] = []
  for (let i = 0; i < blocks.length; i += 8)
    await Promise.all(
      blocks.slice(i, i + 8).map(async (blockNumber) => {
        try {
          const [v, ts] = (await client.multicall({
            contracts: [call, { address: MULTICALL3, abi: tsAbi, functionName: 'getCurrentBlockTimestamp' }] as never,
            multicallAddress: MULTICALL3,
            blockNumber,
            allowFailure: true,
          })) as { status: 'success' | 'failure'; result?: unknown }[]
          if (v.status === 'success' && ts.status === 'success') out.push({ ts: Number(ts.result as bigint), value: BigInt(v.result as bigint) })
        } catch {
          // a block the RPC does not keep: that day stays to the next source
        }
      }),
    )
  return out
}

const vaultAbi = parseAbi(['function convertToAssets(uint256 shares) view returns (uint256)', 'function getRate() view returns (uint256)'])
const rateAbi = parseAbi(['function dsr() view returns (uint256)', 'function ssr() view returns (uint256)', 'function str() view returns (uint256)'])
const poolProviderAbi = parseAbi(['function ADDRESSES_PROVIDER() view returns (address)'])

/** A listed vault's share price or published rate, read per day where it lives. */
async function readListedHistory(chainId: number, token: string, days: number): Promise<RatePoint[]> {
  const client = archiveClient(chainId)
  if (!client) return []
  const same = (a: string) => a.toLowerCase() === token.toLowerCase()
  const rate = ONCHAIN_RATES.find((r) => r.chainId === chainId && same(r.token))
  if (rate) return rateSeries(await sampleDaily(client, days, { address: rate.source, abi: rateAbi, functionName: rate.fn }))
  const vault = VAULTS.find((v) => v.chainId === chainId && same(v.token))
  if (!vault) return []
  const call: Call =
    vault.fn === 'getRate'
      ? { address: vault.token, abi: vaultAbi, functionName: 'getRate' }
      : { address: vault.token, abi: vaultAbi, functionName: 'convertToAssets', args: [10n ** 18n] }
  return growthSeries(await sampleDaily(client, days + WINDOW_DAYS, call))
}

/** The ratio of the token's Aave CAPO adapter (found through the pool's oracle), read per day. */
async function readCapoHistory(chainId: number, pool: Address, token: Address, days: number): Promise<RatePoint[]> {
  const client = archiveClient(chainId)
  if (!client) return []
  const provider = await client.readContract({ address: pool, abi: poolProviderAbi, functionName: 'ADDRESSES_PROVIDER' })
  const oracle = await client.readContract({ address: provider, abi: providerAbi, functionName: 'getPriceOracle' })
  const adapter = await client.readContract({ address: oracle, abi: sourceAbi, functionName: 'getSourceOfAsset', args: [token] })
  return growthSeries(await sampleDaily(client, days + WINDOW_DAYS, { address: adapter, abi: capoAbi, functionName: 'getRatio' }))
}

// ---------------------------------------------------------------------------------------------------------------------
// Pendle: every market on the token, expired ones too
// ---------------------------------------------------------------------------------------------------------------------

type PendleListed = { address: string; expiry: string; underlyingAsset: string }
const pendleLists = new Map<number, Promise<PendleListed[]>>()
function pendleMarkets(chainId: number): Promise<PendleListed[]> {
  if (!pendleLists.has(chainId))
    pendleLists.set(
      chainId,
      fetch(`${PENDLE_API}/v1/markets/all?chainId=${chainId}`, { signal: AbortSignal.timeout(10_000) })
        .then((r) => (r.ok ? r.json() : { markets: [] }))
        .then((b: { markets?: PendleListed[] }) => b.markets ?? [])
        .catch(() => {
          pendleLists.delete(chainId)
          return []
        }),
    )
  return pendleLists.get(chainId)!
}

/**
 * Pendle's daily underlying yield of one market, without its first week: Pendle averages over the days since the
 * market opened, so a new market's first values climb from 0 (checked 22 Dec 2026 on sUSDe Feb 2027).
 */
export function pendleSeries(results: { timestamp: string; underlyingApy?: number }[]): RatePoint[] {
  const sorted = results.map((r) => ({ t: Date.parse(r.timestamp), v: r.underlyingApy })).sort((a, b) => a.t - b.t)
  const start = sorted[0]?.t
  return sorted.flatMap((p) => (plausible(p.v) && p.t - start >= WINDOW_DAYS * DAY_MS ? [{ t: dayStart(p.t), v: p.v }] : []))
}

/** Each day's mean over the markets that have it (they show the same underlying, within rounding). */
export function meanByDay(series: RatePoint[][]): RatePoint[] {
  const sums = new Map<number, { s: number; n: number }>()
  for (const p of series.flat()) {
    const d = dayStart(p.t)
    const cur = sums.get(d) ?? { s: 0, n: 0 }
    sums.set(d, { s: cur.s + p.v, n: cur.n + 1 })
  }
  return [...sums].sort((a, b) => a[0] - b[0]).map(([t, { s, n }]) => ({ t, v: s / n }))
}

async function readPendleHistory(chainId: number, token: string, days: number, now = Date.now()): Promise<RatePoint[]> {
  if (!pendleChain(chainId)) return []
  const id = `${chainId}-${token.toLowerCase()}`
  const since = now - (days + 1) * DAY_MS
  const markets = (await pendleMarkets(chainId)).filter((m) => m.underlyingAsset?.toLowerCase() === id && Date.parse(m.expiry) > since).slice(0, 6)
  const series = await Promise.all(
    markets.map((m) =>
      fetch(`${PENDLE_API}/v1/${chainId}/markets/${m.address}/apy-history?time_frame=day`, { signal: AbortSignal.timeout(10_000) })
        .then((r) => (r.ok ? r.json() : { results: [] }))
        .then((b: { results?: { timestamp: string; underlyingApy?: number }[] }) => pendleSeries(b.results ?? []).filter((p) => p.t >= since))
        .catch(() => [] as RatePoint[]),
    ),
  )
  return meanByDay(series)
}

// ---------------------------------------------------------------------------------------------------------------------
// Home-made daily history (D1)
// ---------------------------------------------------------------------------------------------------------------------

type HomeFile = {
  at: number
  aave?: { market: string; token: string; nativeApy?: number }[]
  morpho?: { chainId: number; id: string; collateralApy?: number }[]
}

/** Key of a token in the home history: an Aave reserve's token, or a Morpho market's collateral. */
export const homeKey = {
  aave: (chainId: number, token: string) => `${chainId}:${token.toLowerCase()}`,
  morpho: (chainId: number, marketId: string) => `morpho:${chainId}:${marketId.toLowerCase()}`,
}

/** The home files' token yields by key, one point per day (a token on two markets of a chain: the first one). */
export function parseHomeFiles(files: HomeFile[]): Map<string, RatePoint[]> {
  const chainOf = new Map(MARKETS.map((m) => [m.id, m.chain.id]))
  const out = new Map<string, Map<number, number>>()
  const put = (k: string, t: number, v: number | undefined) => {
    if (!plausible(v)) return
    if (!out.has(k)) out.set(k, new Map())
    const days = out.get(k)!
    if (!days.has(t)) days.set(t, v)
  }
  for (const f of files) {
    const t = dayStart(f.at)
    for (const r of f.aave ?? []) {
      const chainId = chainOf.get(r.market)
      if (chainId !== undefined) put(homeKey.aave(chainId, r.token), t, r.nativeApy)
    }
    for (const m of f.morpho ?? []) put(homeKey.morpho(m.chainId, m.id), t, m.collateralApy)
  }
  return new Map([...out].map(([k, days]) => [k, [...days].sort((a, b) => a[0] - b[0]).map(([t, v]) => ({ t, v }))]))
}

/** The last `days` daily files of the `data` branch; days not written yet (404) are skipped. */
export async function readHomeHistory(days = HOME_DAYS, signal?: AbortSignal, now = Date.now()): Promise<Map<string, RatePoint[]>> {
  const names = Array.from({ length: days }, (_, k) => new Date(now - k * DAY_MS).toISOString().slice(0, 10))
  const files: HomeFile[] = []
  for (let i = 0; i < names.length; i += 6)
    for (const r of await Promise.allSettled(
      names.slice(i, i + 6).map((n) => fetch(`${HOME_URL}/${n}.json`, { signal }).then((res) => (res.ok ? (res.json() as Promise<HomeFile>) : undefined))),
    ))
      if (r.status === 'fulfilled' && r.value) files.push(r.value)
  return parseHomeFiles(files)
}

/** The home history, read once for the Scanner and every loop screen. */
export const homeHistoryQuery = () => ({
  queryKey: ['homeYieldHistory', HOME_DAYS],
  queryFn: ({ signal }: { signal?: AbortSignal }) => readHomeHistory(HOME_DAYS, signal),
  enabled: !DEMO,
  staleTime: 6 * 3_600_000,
  retry: 1,
})

// ---------------------------------------------------------------------------------------------------------------------
// One token
// ---------------------------------------------------------------------------------------------------------------------

export type YieldHistoryInput = {
  chainId: number
  token: Address
  /** today's figure: says where to read first (undefined: the token earns nothing known, nothing is read) */
  current?: NativeYield
  /** the Aave pool the token is in, for its CAPO adapter */
  pool?: Address
}

/** On-chain and Pendle history of a token, in the order its current figure's source calls for. */
export async function readTokenYieldHistory({ chainId, token, current, pool }: YieldHistoryInput, days = YIELD_HISTORY_DAYS) {
  const series: { source: YieldHistorySource; points: RatePoint[] }[] = []
  if (!current || current.source === 'pt') return series
  // a figure found on a copy (sUSDe of Plasma takes Ethereum's): its history is read there
  const home = { chainId: current.fromChain ?? chainId, token: current.fromToken ?? token }
  const safe = (p: Promise<RatePoint[]>) => p.catch(() => [] as RatePoint[])
  const listed = () => safe(readListedHistory(home.chainId, home.token, days))
  const pendle = () => safe(readPendleHistory(home.chainId, home.token, days))
  const capo = () => (pool ? safe(readCapoHistory(chainId, pool, getAddress(token), days)) : Promise.resolve([]))
  const order =
    current.source === 'pendle'
      ? [
          ['pendle', pendle],
          ['onchain', capo],
        ]
      : current.source === 'aave'
        ? [
            ['onchain', capo],
            ['pendle', pendle],
          ]
        : [
            ['onchain', listed],
            ['pendle', pendle],
          ]
  // the next source only when the previous ones leave days out (a market opened late, an RPC that forgot old blocks)
  for (const [source, read] of order as [YieldHistorySource, () => Promise<RatePoint[]>][]) {
    if (series.length && mergeByDay(series).points.length >= days - 2) break
    series.push({ source, points: await read() })
  }
  return series
}

/**
 * A token's daily yield history (A4): on-chain or Pendle first, the home history for the days they miss (`homeKeyOf`
 * names the token there). Undefined while reading or when nothing has a single day.
 */
export function useTokenYieldHistory(input: YieldHistoryInput | undefined, homeKeyOf?: string) {
  const home = useQuery({ ...homeHistoryQuery(), enabled: !DEMO && !!input?.current && input.current.source !== 'pt' })
  const q = useQuery({
    queryKey: ['tokenYieldHistory', input?.chainId, input?.token, input?.current?.source, input?.current?.fromChain, input?.pool],
    queryFn: () => readTokenYieldHistory(input!),
    enabled: !DEMO && !!input?.current && input.current.source !== 'pt',
    staleTime: 6 * 3_600_000,
    retry: 1,
  })
  const pending = (q.isPending && q.fetchStatus !== 'idle') || (home.isPending && home.fetchStatus !== 'idle')
  if (!q.data && !home.data) return { pending }
  const merged = mergeByDay([...(q.data ?? []), { source: 'home' as const, points: (homeKeyOf && home.data?.get(homeKeyOf)) || [] }])
  return { pending, history: merged.points.length ? (merged as TokenYieldHistory) : undefined }
}
