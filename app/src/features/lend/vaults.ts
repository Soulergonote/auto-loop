/**
 * M18: Morpho vaults (MetaMorpho v1 and Vaults V2) that lend stablecoins. Morpho's REST API lists the vaults it curates
 * (address, name, asset) but gives no rate; DefiLlama's yields API gives each vault's APY (base, after the curator's
 * fee, and rewards) and its size, without its address. A vault is kept when both agree on the network, the share
 * symbol and the asset. One request each, for every network at once.
 */
import { getAddress, type Address } from 'viem'
import { morphoPages } from '../../protocols/morpho/api'

export type MorphoVault = {
  chainId: number
  address: Address
  name: string
  asset: Address
  /** fractions per year */
  apyBase: number
  apyReward: number
  tvlUsd: number
}

/** DefiLlama's chain names of the Morpho networks of the app. */
const LLAMA_CHAINS: Record<string, number> = {
  Ethereum: 1,
  Base: 8453,
  Arbitrum: 42161,
  'OP Mainnet': 10,
  Polygon: 137,
  Arc: 5042,
  Unichain: 130,
  'Hyperliquid L1': 999,
  Monad: 143,
  'Robinhood Chain': 4663,
  MegaETH: 4326,
}

export type RestVault = { chain_id: number; vault_address: string; name: string; symbol: string; asset_address: string }
export type LlamaPool = {
  chain: string
  project: string
  symbol: string
  tvlUsd: number
  apyBase?: number | null
  apyReward?: number | null
  stablecoin?: boolean
  underlyingTokens?: string[] | null
}

/** Below this a vault is a test or empty. */
export const MIN_VAULT_USD = 10_000

/** The vaults both sources know, matched on network, share symbol and asset. Pure, tested. */
export function matchVaults(rest: RestVault[], pools: LlamaPool[]): MorphoVault[] {
  const key = (chainId: number, symbol: string, asset: string) => `${chainId}:${symbol.toUpperCase()}:${asset.toLowerCase()}`
  const byKey = new Map<string, RestVault[]>()
  for (const v of rest) {
    const k = key(v.chain_id, v.symbol, v.asset_address)
    byKey.set(k, [...(byKey.get(k) ?? []), v])
  }
  const out: MorphoVault[] = []
  for (const p of pools) {
    const chainId = LLAMA_CHAINS[p.chain]
    const asset = p.underlyingTokens?.length === 1 ? p.underlyingTokens[0] : undefined
    if (p.project !== 'morpho-blue' || !p.stablecoin || !chainId || !asset || !(p.tvlUsd >= MIN_VAULT_USD)) continue
    const found = byKey.get(key(chainId, p.symbol, asset))
    // two vaults with the same symbol and asset on one network: which one DefiLlama means is not known
    if (found?.length !== 1) continue
    const v = found[0]
    out.push({
      chainId,
      address: getAddress(v.vault_address),
      name: v.name,
      asset: getAddress(v.asset_address),
      apyBase: (p.apyBase ?? 0) / 100,
      apyReward: (p.apyReward ?? 0) / 100,
      tvlUsd: p.tvlUsd,
    })
  }
  return out
}

const LLAMA_YIELDS = 'https://yields.llama.fi/pools'

export async function fetchMorphoVaults(signal?: AbortSignal): Promise<MorphoVault[]> {
  const [v1, v2, llama] = await Promise.all([
    morphoPages<RestVault>('/v0/vaults-v1', { limit: 1000 }, signal),
    morphoPages<RestVault>('/v0/vaults-v2', { limit: 1000 }, signal),
    fetch(LLAMA_YIELDS, { signal }).then(async (res) => {
      if (!res.ok) throw new Error(`DefiLlama : HTTP ${res.status}`)
      return ((await res.json()) as { data: LlamaPool[] }).data
    }),
  ])
  return matchVaults([...v1, ...v2], llama)
}

/** Every network at once; DefiLlama refreshes its rates about once an hour. */
export const morphoVaultsQuery = (enabled = true) => ({
  queryKey: ['morpho-vaults'],
  queryFn: ({ signal }: { signal?: AbortSignal }) => fetchMorphoVaults(signal),
  enabled,
  staleTime: 15 * 60_000,
  retry: 1,
})
