/**
 * A20: what a Morpho oracle reads for its collateral, from the parts of a MorphoChainlinkOracleV2 (base vault, base
 * feeds and their descriptions). An oracle of another shape answers none of them and is « sur mesure ». Kind in
 * domain/stableRisk.ts.
 */
import { readContracts } from '@wagmi/core'
import { parseAbi, zeroAddress, type Address } from 'viem'
import { wagmiConfig } from '../../chain/wagmi'

export type MorphoOracleParts = { shaped: boolean; vault: boolean; feeds: (string | undefined)[] }

const abi = parseAbi([
  'function BASE_VAULT() view returns (address)',
  'function BASE_FEED_1() view returns (address)',
  'function BASE_FEED_2() view returns (address)',
  'function description() view returns (string)',
])
const PARTS = ['BASE_VAULT', 'BASE_FEED_1', 'BASE_FEED_2'] as const

/** Parts of each oracle, by lower-cased address. */
export async function readMorphoOracles(chainId: number, oracles: Address[]): Promise<Map<string, MorphoOracleParts>> {
  const list = [...new Set(oracles.map((o) => o.toLowerCase() as Address))]
  const out = new Map<string, MorphoOracleParts>()
  if (list.length === 0) return out
  const r = await readContracts(wagmiConfig, {
    contracts: list.flatMap((address) => PARTS.map((functionName) => ({ chainId, address, abi, functionName }) as const)),
    allowFailure: true,
  })
  const parts = list.map((_, i) => r.slice(3 * i, 3 * i + 3).map((x) => (x.status === 'success' ? (x.result as Address) : undefined)))
  const feeds = parts.map(([, f1, f2]) => [f1, f2].filter((f): f is Address => !!f && f !== zeroAddress))
  const d = await readContracts(wagmiConfig, {
    contracts: feeds.flat().map((address) => ({ chainId, address, abi, functionName: 'description' }) as const),
    allowFailure: true,
  })
  let j = 0
  list.forEach((o, i) => {
    const [vault, f1, f2] = parts[i]
    const shaped = vault !== undefined && f1 !== undefined && f2 !== undefined
    out.set(o, {
      shaped,
      vault: !!vault && vault !== zeroAddress,
      feeds: feeds[i].map(() => d[j++]?.result as string | undefined),
    })
  })
  return out
}

export const morphoOraclesQuery = (chainId: number, oracles: Address[]) => ({
  queryKey: ['morpho-oracle-parts', chainId, [...new Set(oracles.map((o) => o.toLowerCase()))].sort()],
  queryFn: () => readMorphoOracles(chainId, oracles),
  enabled: oracles.length > 0,
  staleTime: Infinity,
  retry: 1,
})
