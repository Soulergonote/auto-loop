/**
 * D8: the yield of any ERC-4626 vault token, with no list to keep. A token is a vault when it answers `asset()` and
 * `convertToAssets()`; its yield is the growth of its share price (assets per share) over the last 7 and 30 days, read
 * on-chain at old blocks through an archive RPC (ARCHIVE_RPCS). Tokens that publish a share price another way (weETH's
 * `getRate()`) are listed in SHARE_PRICE_TOKENS and read the same way.
 *
 * A vault whose asset is itself yield-bearing (a vault of sUSDe) gets only the vault's own growth, not its asset's.
 */
import { createPublicClient, fallback, http, parseAbi, type Address, type PublicClient } from 'viem'
import { ARCHIVE_RPCS } from '../../config'
import { wagmiConfig } from '../../chain/wagmi'
import { SHARE_PRICE_TOKENS } from './yieldTokens'

const YEAR = 365 * 86_400
const DAY = 86_400
const TTL_MS = 30 * 60_000
/** Windows of the share price growth, in days: the first is the figure shown, the second its steadier average. */
export const VAULT_WINDOWS = [7, 30] as const

/** What the share price says: compounded annual growth over 7 days and over 30 days (undefined when not readable). */
export type VaultGrowth = { apy7?: number; apy30?: number }

/** Share price growth from `before` to `now` over `seconds`, compounded to a year. */
export function growthToApy(before: bigint, now: bigint, seconds: number): number {
  if (before <= 0n || seconds <= 0) return NaN
  return Math.expm1(Math.log(Number((now * 10n ** 18n) / before) / 1e18) * (YEAR / seconds))
}

const abi = parseAbi([
  'function asset() view returns (address)',
  'function decimals() view returns (uint8)',
  'function convertToAssets(uint256 shares) view returns (uint256)',
  'function getRate() view returns (uint256)',
])

/** A token is an ERC-4626 vault when `asset()` names another token and `convertToAssets` of one share answers. Pure. */
export function isVault(token: string, asset: unknown, assetsPerShare: unknown): boolean {
  return (
    typeof asset === 'string' &&
    /^0x[0-9a-f]{40}$/i.test(asset) &&
    !/^0x0{40}$/i.test(asset) &&
    asset.toLowerCase() !== token.toLowerCase() &&
    typeof assetsPerShare === 'bigint' &&
    assetsPerShare > 0n
  )
}

const clients = new Map<number, PublicClient>()
function archiveClient(chainId: number): PublicClient | undefined {
  const urls = ARCHIVE_RPCS[chainId]
  const chain = wagmiConfig.chains.find((c) => c.id === chainId)
  if (!urls || !chain) return undefined
  if (!clients.has(chainId))
    clients.set(chainId, createPublicClient({ chain, transport: fallback(urls.map((u) => http(u, { timeout: 10_000, retryCount: 1 }))) }))
  return clients.get(chainId)
}

/** A block's number and time. */
type Block = { number: bigint; timestamp: bigint }
const getBlock = async (client: PublicClient, blockNumber?: bigint): Promise<Block> => {
  const b = await (blockNumber === undefined ? client.getBlock() : client.getBlock({ blockNumber }))
  return { number: b.number ?? blockNumber ?? 0n, timestamp: b.timestamp }
}

/** Block about `seconds` before `head`: guessed from the recent block time, then corrected once from the block found. */
async function blockBefore(client: PublicClient, head: Block, recent: Block, seconds: number): Promise<Block> {
  const guess = (from: Block, perBlock: number, target: number) =>
    BigInt(Math.max(1, Math.min(Number(head.number), Math.round(Number(from.number) - (Number(from.timestamp) - target) / perBlock))))
  const target = Number(head.timestamp) - seconds
  const perRecent = Number(head.timestamp - recent.timestamp) / Number(head.number - recent.number)
  const first = await getBlock(client, guess(head, perRecent, target))
  if (first.number >= head.number) return first
  const perSpan = Number(head.timestamp - first.timestamp) / Number(head.number - first.number)
  if (!(perSpan > 0) || Math.abs(Number(first.timestamp) - target) < DAY / 4) return first
  return getBlock(client, guess(first, perSpan, target))
}

type Blocks = { head: Block; past: Block[] }
const blockCache = new Map<number, { at: number; value: Promise<Blocks> }>()
/** The head and the blocks 7 and 30 days back of a chain, cached: every vault read of the chain uses the same ones. */
function windowBlocks(chainId: number, client: PublicClient): Promise<Blocks> {
  const hit = blockCache.get(chainId)
  if (hit && Date.now() - hit.at < TTL_MS) return hit.value
  const value = (async () => {
    const head = await getBlock(client)
    const recent = await getBlock(client, head.number - 1_000n)
    const past = await Promise.all(VAULT_WINDOWS.map((d) => blockBefore(client, head, recent, d * DAY)))
    return { head, past }
  })()
  value.catch(() => blockCache.delete(chainId))
  blockCache.set(chainId, { at: Date.now(), value })
  return value
}

/** Vaults found by any read, wherever they live: candidates for the copies of a bridged token (copies.ts). */
export const foundVaults = new Map<string, { chainId: number; address: string }>()

const readCache = new Map<string, { at: number; value: Promise<Map<string, VaultGrowth>> }>()

/**
 * Share price growth of the vault tokens among `tokens` (one chain), by lower-cased address; other tokens are left out.
 * Never throws: a chain without an archive RPC, or one that does not answer, gives an empty map.
 */
export function readVaultGrowth(chainId: number, tokens: readonly string[]): Promise<Map<string, VaultGrowth>> {
  const list = [...new Set(tokens.map((t) => t.toLowerCase()))].sort()
  const client = archiveClient(chainId)
  if (list.length === 0 || !client) return Promise.resolve(new Map())
  const key = `${chainId}:${list.join(',')}`
  const hit = readCache.get(key)
  if (hit && Date.now() - hit.at < TTL_MS) return hit.value
  const value = readGrowth(chainId, client, list as Address[]).catch(() => new Map<string, VaultGrowth>())
  readCache.set(key, { at: Date.now(), value })
  return value
}

async function readGrowth(chainId: number, client: PublicClient, tokens: Address[]): Promise<Map<string, VaultGrowth>> {
  const rated = new Set(SHARE_PRICE_TOKENS.filter((t) => t.chainId === chainId).map((t) => t.token.toLowerCase()))
  const { head, past } = await windowBlocks(chainId, client)
  // 1. which tokens are vaults, and one share's worth of each (10^decimals)
  const probe = await client.multicall({
    contracts: tokens.flatMap((t) => [
      { address: t, abi, functionName: 'asset' } as const,
      { address: t, abi, functionName: 'decimals' } as const,
      { address: t, abi, functionName: 'convertToAssets', args: [10n ** 18n] } as const,
    ]),
    blockNumber: head.number,
    allowFailure: true,
  })
  const vaults = tokens.flatMap((t, i): { token: Address; unit?: bigint }[] => {
    if (rated.has(t)) return [{ token: t }]
    const [asset, decimals, perShare] = probe.slice(3 * i, 3 * i + 3).map((r) => r.result)
    return isVault(t, asset, perShare) ? [{ token: t, unit: 10n ** BigInt(typeof decimals === 'number' ? decimals : 18) }] : []
  })
  if (vaults.length === 0) return new Map()
  // 2. the share price now, 7 days and 30 days back
  const read = (blockNumber: bigint) =>
    client.multicall({
      contracts: vaults.map((v) =>
        v.unit === undefined
          ? ({ address: v.token, abi, functionName: 'getRate' } as const)
          : ({ address: v.token, abi, functionName: 'convertToAssets', args: [v.unit] } as const),
      ),
      blockNumber,
      allowFailure: true,
    })
  const [now, ...before] = await Promise.all([read(head.number), ...past.map((b) => read(b.number))])
  const out = new Map<string, VaultGrowth>()
  vaults.forEach((v, i) => {
    const a = now[i].result as bigint | undefined
    if (a === undefined) return
    const [apy7, apy30] = past.map((b, w) => {
      const p = before[w][i].result as bigint | undefined
      // a window shorter than 3/4 of its length (vault younger, chain too young) says nothing about that window
      const seconds = Number(head.timestamp - b.timestamp)
      return p !== undefined && seconds >= VAULT_WINDOWS[w] * DAY * 0.75 ? growthToApy(p, a, seconds) : undefined
    })
    out.set(v.token, { apy7, apy30 })
    foundVaults.set(`${chainId}:${v.token}`, { chainId, address: v.token })
  })
  return out
}
