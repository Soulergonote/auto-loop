/**
 * Current intrinsic yield of yield-bearing tokens (sUSDe, syrupUSDC, sUSDS, wstETH…), from the freshest source that
 * knows the token. Sources, best first:
 *
 * 1. `rate`: the rate the token's contract publishes (sDAI, sUSDS, stUSDS, sGHO), read on-chain, see ONCHAIN_RATES.
 * 2. `vault`: growth of an ERC-4626 vault's share price over the last 7 days, read on-chain (savUSD, wsrUSD…), see VAULTS.
 * 3. `pendle`: the underlying yield Pendle's API shows for the token when Pendle has a market on it (recent average).
 *
 * A token missing from every source is looked up again through its copies on other chains: found automatically (same
 * symbol and price, copies.ts), or listed by hand in SAME_TOKEN for tokens no price feed knows. Callers fall
 * back to their own figure when nothing is found: Aave's CAPO average for Aave reserves (nativeYield.ts).
 *
 * The sources are only read here; adding a token is a line in yieldTokens.ts, adding a source is one reader below
 * plus its place in SOURCE_ORDER.
 */
import { readContracts } from '@wagmi/core'
import { createPublicClient, fallback, http, isAddress, parseAbi, type Address } from 'viem'
import { ARCHIVE_RPCS, PENDLE_ROUTER_STATIC, pendleChain } from '../../config'
import { wagmiConfig } from '../../chain/wagmi'
import type { NativeYield, YieldSource } from './nativeYield'
import { ONCHAIN_RATES, SAME_TOKEN, VAULTS, type OnchainRate } from './yieldTokens'
import { findCopies, type TokenRef } from './copies'

const YEAR = 365 * 86_400
const TTL_MS = 30 * 60_000
const PENDLE_API = 'https://api-v2.pendle.finance/core'

/** What a source found for one token: its yield and, for a published rate, the rate's name (DSR, SSR…). */
export type Found = { apy: number; via?: string }
/** `chainId:address` (lower case) → what the source found. */
export type SourceData = Map<string, Found>
type Sources = Partial<Record<Exclude<YieldSource, 'aave' | 'pt'>, SourceData>>

export const SOURCE_ORDER = ['rate', 'vault', 'pendle'] as const

export const tokenKey = (chainId: number, address: string) => `${chainId}:${address.toLowerCase()}`

/** A yield worth showing: a token earning 0 % or over 100 % a year is a missing or broken feed, not a yield. */
export const plausible = (apy: number | undefined): apy is number => apy !== undefined && Number.isFinite(apy) && apy > 0 && apy < 1

/** The token itself first, then its copies on other chains: SAME_TOKEN's, then those found automatically (`found`). */
export function tokenCopies(chainId: number, address: string, found: TokenRef[] = []): TokenRef[] {
  const self = { chainId, address: address.toLowerCase() }
  const group = Object.values(SAME_TOKEN).find((g) => g[chainId]?.toLowerCase() === self.address)
  const listed = Object.entries(group ?? {}).map(([c, a]) => ({ chainId: Number(c), address: a.toLowerCase() }))
  const out = [self]
  for (const t of [...listed, ...found])
    if (!out.some((o) => o.chainId === t.chainId && o.address === t.address.toLowerCase())) out.push({ ...t, address: t.address.toLowerCase() })
  return out
}

/** Tokens the on-chain readers know by address, wherever they live: candidates for copies (copies.ts). */
const KNOWN: TokenRef[] = [
  ...VAULTS.map((v) => ({ chainId: v.chainId, address: v.token })),
  ...ONCHAIN_RATES.map((r) => ({ chainId: r.chainId, address: r.token })),
]

/** Best yield for a token from already-read sources: by source order, the token itself before its copies. */
export function pickTokenYield(chainId: number, address: string, sources: Sources, found: TokenRef[] = []): NativeYield | undefined {
  const copies = tokenCopies(chainId, address, found)
  for (const source of SOURCE_ORDER) {
    for (const t of copies) {
      const f = sources[source]?.get(tokenKey(t.chainId, t.address))
      if (f && plausible(f.apy)) return { apy: f.apy, source, via: f.via, ...(t.chainId !== chainId && { fromChain: t.chainId }) }
    }
  }
  return undefined
}

// ---------------------------------------------------------------------------------------------------------------------
// Readers. Each one answers with what it could read; a failure is an empty map, never an error.
// ---------------------------------------------------------------------------------------------------------------------

const cache = new Map<string, { at: number; value: Promise<SourceData> }>()
function cached(key: string, read: () => Promise<SourceData>): Promise<SourceData> {
  const hit = cache.get(key)
  if (hit && Date.now() - hit.at < TTL_MS) return hit.value
  const value = read().catch(() => new Map() as SourceData)
  cache.set(key, { at: Date.now(), value })
  return value
}

/** Per-second ray rate → compounded annual yield. */
export const rayRateToApy = (perSecond: bigint) => Math.expm1(Math.log1p(Number(perSecond - 10n ** 27n) / 1e27) * YEAR)
/** Annual rate compounded daily, how a vault's daily accrual adds up. */
export const aprToApy = (apr: number) => Math.expm1(365 * Math.log1p(apr / 365))

/** A bare per-second rate in ray (sGHO), accrued at every interaction: compounded continuously. */
export const linearRayRateToApy = (perSecond: bigint) => Math.expm1((Number(perSecond) / 1e27) * YEAR)

/** APY of a published rate as its contract stores it (OnchainRate.fn); undefined when the value is not a rate. */
export function onchainRateApy(fn: OnchainRate['fn'], value: bigint | undefined): number | undefined {
  if (value === undefined) return undefined
  if (fn === 'ratePerSecond') return value >= 0n ? linearRayRateToApy(value) : undefined
  return value >= 10n ** 27n ? rayRateToApy(value) : undefined
}

const rateAbi = parseAbi([
  'function dsr() view returns (uint256)',
  'function ssr() view returns (uint256)',
  'function str() view returns (uint256)',
  'function ratePerSecond() view returns (uint96)',
])

/** Every published rate of ONCHAIN_RATES, by token (`rate` source; also the savings lines of the Taux page). */
export function readOnchainRates(): Promise<SourceData> {
  return cached('rate', async () => {
    const r = await readContracts(wagmiConfig, {
      contracts: ONCHAIN_RATES.map((x) => ({ chainId: x.chainId, address: x.source, abi: rateAbi, functionName: x.fn }) as const),
      allowFailure: true,
    })
    const out: SourceData = new Map()
    ONCHAIN_RATES.forEach((x, i) => {
      const apy = onchainRateApy(x.fn, r[i].result as bigint | undefined)
      if (apy !== undefined) out.set(tokenKey(x.chainId, x.token), { apy, via: x.label })
    })
    return out
  })
}

/** Share price growth from `before` to `now` over `seconds`, compounded to a year. */
export function growthToApy(before: bigint, now: bigint, seconds: number): number {
  if (before <= 0n || seconds <= 0) return NaN
  return Math.expm1(Math.log(Number((now * 10n ** 18n) / before) / 1e18) * (YEAR / seconds))
}

const VAULT_WINDOW = 7 * 86_400
const vaultAbi = parseAbi(['function convertToAssets(uint256 shares) view returns (uint256)', 'function getRate() view returns (uint256)'])

/** Share price of each listed vault of this chain now and about 7 days ago, through an archive RPC. */
function readVaultYields(chainId: number): Promise<SourceData> {
  const vaults = VAULTS.filter((v) => v.chainId === chainId)
  const urls = ARCHIVE_RPCS[chainId]
  const chain = wagmiConfig.chains.find((c) => c.id === chainId)
  if (vaults.length === 0 || !urls || !chain) return Promise.resolve(new Map())
  return cached(`vault:${chainId}`, async () => {
    const client = createPublicClient({ chain, transport: fallback(urls.map((u) => http(u, { timeout: 10_000, retryCount: 1 }))) })
    const head = await client.getBlock()
    // block time from the last 1,000 blocks, then the block about 7 days back and its real timestamp
    const earlier = await client.getBlock({ blockNumber: head.number - 1_000n })
    const perBlock = Number(head.timestamp - earlier.timestamp) / 1_000
    const past = await client.getBlock({ blockNumber: head.number - BigInt(Math.round(VAULT_WINDOW / perBlock)) })
    const read = (blockNumber: bigint) =>
      client.multicall({
        contracts: vaults.map((v) =>
          v.fn === 'getRate'
            ? ({ address: v.token, abi: vaultAbi, functionName: 'getRate' } as const)
            : ({ address: v.token, abi: vaultAbi, functionName: 'convertToAssets', args: [10n ** 18n] } as const),
        ),
        blockNumber,
        allowFailure: true,
      })
    const [now, before] = await Promise.all([read(head.number), read(past.number)])
    const out: SourceData = new Map()
    vaults.forEach((v, i) => {
      const a = now[i].result
      const b = before[i].result
      if (a !== undefined && b !== undefined) out.set(tokenKey(chainId, v.token), { apy: growthToApy(b, a, Number(head.timestamp - past.timestamp)) })
    })
    return out
  })
}

type PendleMarket = { underlyingAsset?: { address?: string }; underlyingInterestApy?: number; liquidity?: { usd?: number } }

/** Pendle markets → underlying token's yield (interest only, not reward tokens); the deepest market wins for a token. */
export function parsePendleYields(chainId: number, markets: PendleMarket[]): SourceData {
  const best = new Map<string, { apy: number; depth: number }>()
  for (const m of markets) {
    const a = m.underlyingAsset?.address
    const apy = m.underlyingInterestApy
    if (!a || !isAddress(a) || !plausible(apy)) continue
    const k = tokenKey(chainId, a)
    const depth = m.liquidity?.usd ?? 0
    if (!best.has(k) || best.get(k)!.depth < depth) best.set(k, { apy, depth })
  }
  return new Map([...best].map(([k, v]) => [k, { apy: v.apy }]))
}

function readPendleYields(chainId: number): Promise<SourceData> {
  if (!pendleChain(chainId)) return Promise.resolve(new Map())
  return cached(`pendle:${chainId}`, async () => {
    const markets: PendleMarket[] = []
    for (let skip = 0; skip < 1_000; skip += 100) {
      const res = await fetch(`${PENDLE_API}/v1/${chainId}/markets?is_expired=false&limit=100&skip=${skip}`, { signal: AbortSignal.timeout(8_000) })
      if (!res.ok) break
      const body = (await res.json()) as { total?: number; results?: PendleMarket[] }
      markets.push(...(body.results ?? []))
      if (!body.results?.length || markets.length >= (body.total ?? 0)) break
    }
    return parsePendleYields(chainId, markets)
  })
}

/** Current intrinsic yields of these tokens, by lower-cased address; tokens no source knows are left out. */
export async function readTokenYields(chainId: number, addresses: readonly Address[]): Promise<Map<string, NativeYield>> {
  const out = new Map<string, NativeYield>()
  if (addresses.length === 0) return out
  // candidates for copies: the tokens a source knows, the Pendle underlyings of every chain Pendle covers among them
  const pendleAll = await Promise.all(Object.keys(PENDLE_ROUTER_STATIC).map((c) => readPendleYields(Number(c))))
  const pendleKnown = pendleAll.flatMap((m) => [...m.keys()].map((k) => ({ chainId: Number(k.split(':')[0]), address: k.split(':')[1] })))
  const found = await findCopies(chainId, addresses, [...KNOWN, ...pendleKnown])
  const copiesOf = (a: string) => tokenCopies(chainId, a, found.get(tokenKey(chainId, a)))
  // every chain where the tokens or their copies live
  const chains = [...new Set(addresses.flatMap((a) => copiesOf(a).map((t) => t.chainId)))]
  const [rate, vault, pendle] = await Promise.all([readOnchainRates(), Promise.all(chains.map(readVaultYields)), Promise.all(chains.map(readPendleYields))])
  const merge = (maps: SourceData[]): SourceData => new Map(maps.flatMap((m) => [...m]))
  const sources: Sources = { rate, vault: merge(vault), pendle: merge(pendle) }
  for (const a of addresses) {
    const y = pickTokenYield(chainId, a, sources, found.get(tokenKey(chainId, a)))
    if (y) out.set(a.toLowerCase(), y)
  }
  return out
}
