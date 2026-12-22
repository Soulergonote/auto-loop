/**
 * Current intrinsic yield of yield-bearing tokens (sUSDe, syrupUSDC, sUSDS, wstETH…), from the freshest source that
 * knows the token. Sources, best first:
 *
 * 1. `rate`: the rate the token's contract publishes (sDAI, sUSDS, stUSDS), read on-chain, see ONCHAIN_RATES.
 * 2. `vault`: growth of any ERC-4626 vault's share price over the last 7 days (and 30 for comparison), read on-chain at old
 *    blocks, found without a list (vaults.ts; weETH-style `getRate()` tokens in SHARE_PRICE_TOKENS).
 * 3. `pendle`: the underlying yield Pendle's API shows for the token when Pendle has a market on it (recent average).
 *
 * A token missing from every source is looked up again through its copies on other chains: found automatically (same
 * symbol and price, copies.ts), or listed by hand in SAME_TOKEN for tokens no price feed knows. Callers fall
 * back to their own figure when nothing is found: Aave's CAPO average for Aave reserves (nativeYield.ts).
 *
 * The sources are only read here; a token with a source of its own is a line in yieldTokens.ts, adding a source is one
 * reader below plus its place in SOURCE_ORDER.
 */
import { readContracts } from '@wagmi/core'
import { isAddress, parseAbi, type Address } from 'viem'
import { PENDLE_ROUTER_STATIC, pendleChain } from '../../config'
import { wagmiConfig } from '../../chain/wagmi'
import type { NativeYield, YieldSource } from './nativeYield'
import { ONCHAIN_RATES, SAME_TOKEN, SHARE_PRICE_TOKENS, VAULT_HOMES } from './yieldTokens'
import { foundVaults, readVaultGrowth } from './vaults'
import { findCopies, type TokenRef } from './copies'

const YEAR = 365 * 86_400
const TTL_MS = 30 * 60_000
const PENDLE_API = 'https://api-v2.pendle.finance/core'

/**
 * What a source found for one token: its yield, for a published rate the rate's name (DSR, SSR…), for a vault the window
 * the yield is taken over and the other window's figure.
 */
export type Found = { apy: number; via?: string; days?: number; otherApy?: number }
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
  ...[...VAULT_HOMES, ...SHARE_PRICE_TOKENS].map((v) => ({ chainId: v.chainId, address: v.token })),
  ...ONCHAIN_RATES.map((r) => ({ chainId: r.chainId, address: r.token })),
]

/** Best yield for a token from already-read sources: by source order, the token itself before its copies. */
export function pickTokenYield(chainId: number, address: string, sources: Sources, found: TokenRef[] = []): NativeYield | undefined {
  const copies = tokenCopies(chainId, address, found)
  for (const source of SOURCE_ORDER) {
    for (const t of copies) {
      const f = sources[source]?.get(tokenKey(t.chainId, t.address))
      if (f && plausible(f.apy))
        return {
          apy: f.apy,
          source,
          via: f.via,
          ...(f.days !== undefined && { days: f.days }),
          ...(f.otherApy !== undefined && { otherApy: f.otherApy }),
          ...(t.chainId !== chainId && { fromChain: t.chainId }),
        }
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

const rateAbi = parseAbi(['function dsr() view returns (uint256)', 'function ssr() view returns (uint256)', 'function str() view returns (uint256)'])

function readOnchainRates(): Promise<SourceData> {
  return cached('rate', async () => {
    const r = await readContracts(wagmiConfig, {
      contracts: ONCHAIN_RATES.map((x) => ({ chainId: x.chainId, address: x.source, abi: rateAbi, functionName: x.fn }) as const),
      allowFailure: true,
    })
    const out: SourceData = new Map()
    ONCHAIN_RATES.forEach((x, i) => {
      const v = r[i].result as bigint | undefined
      if (v !== undefined && v >= 10n ** 27n) out.set(tokenKey(x.chainId, x.token), { apy: rayRateToApy(v), via: x.label })
    })
    return out
  })
}

/**
 * Yield of a vault from its share price (vaults.ts): the 7-day growth, else the 30-day one when the week says nothing
 * (a vault that accrues by steps). When the two differ more than twofold, a one-off step (a dividend, a harvest) weighs
 * on one of them: the lower one is kept, as a loop must not count on a step coming back. The 30-day figure goes along.
 */
export function vaultFound(g: { apy7?: number; apy30?: number }): Found | undefined {
  const w7 = plausible(g.apy7) ? g.apy7 : undefined
  const w30 = plausible(g.apy30) ? g.apy30 : undefined
  if (w7 === undefined && w30 === undefined) return undefined
  const on30 = w7 === undefined || (w30 !== undefined && w7 > 2 * w30)
  const days = on30 ? 30 : 7
  const apy = on30 ? w30! : w7
  const otherApy = on30 ? w7 : w30
  return { apy, days, ...(otherApy !== undefined && { otherApy }) }
}

async function readVaultYields(chainId: number, tokens: string[]): Promise<SourceData> {
  const homes = [...VAULT_HOMES, ...SHARE_PRICE_TOKENS].filter((v) => v.chainId === chainId).map((v) => v.token)
  const growth = await readVaultGrowth(chainId, [...tokens, ...homes])
  const out: SourceData = new Map()
  for (const [address, g] of growth) {
    const f = vaultFound(g)
    if (f) out.set(tokenKey(chainId, address), f)
  }
  return out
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
  const found = await findCopies(chainId, addresses, [...KNOWN, ...foundVaults.values(), ...pendleKnown])
  const copiesOf = (a: string) => tokenCopies(chainId, a, found.get(tokenKey(chainId, a)))
  // every chain where the tokens or their copies live, with the tokens that live there (each may be a vault)
  const byChain = new Map<number, string[]>()
  for (const t of addresses.flatMap(copiesOf)) byChain.set(t.chainId, [...(byChain.get(t.chainId) ?? []), t.address])
  const chains = [...byChain.keys()]
  const [rate, vault, pendle] = await Promise.all([
    readOnchainRates(),
    Promise.all(chains.map((c) => readVaultYields(c, byChain.get(c)!))),
    Promise.all(chains.map(readPendleYields)),
  ])
  const merge = (maps: SourceData[]): SourceData => new Map(maps.flatMap((m) => [...m]))
  const sources: Sources = { rate, vault: merge(vault), pendle: merge(pendle) }
  for (const a of addresses) {
    const y = pickTokenYield(chainId, a, sources, found.get(tokenKey(chainId, a)))
    if (y) out.set(a.toLowerCase(), y)
  }
  return out
}
