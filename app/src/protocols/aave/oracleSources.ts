/**
 * A20: how an Aave market prices each asset, read on chain: the oracle's source for the asset, its description, and
 * whether it is a CAPO on an exchange rate (getRatio) or a capped stable feed (getPriceCap). For an exchange-rate
 * CAPO, the description of the feed under it too (sUSDe = its rate × the USDT feed). Kind in domain/stableRisk.ts.
 */
import { readContract, readContracts } from '@wagmi/core'
import { parseAbi, type Address } from 'viem'
import { poolAbi, providerAbi } from '../../chain/abi'
import { wagmiConfig } from '../../chain/wagmi'
import { aaveOracleKind, type OracleKind } from '../../domain/stableRisk'
import { sourceAbi } from '../../services/yield/nativeYield'

export type AaveOracleSource = { source: Address; description?: string; under?: string; kind: OracleKind }

const feedAbi = parseAbi([
  'function description() view returns (string)',
  'function getRatio() view returns (int256)',
  'function getPriceCap() view returns (int256)',
  'function latestAnswer() view returns (int256)',
  'function BASE_TO_USD_AGGREGATOR() view returns (address)',
])
const FNS = ['description', 'getRatio', 'getPriceCap', 'latestAnswer', 'BASE_TO_USD_AGGREGATOR'] as const

/** Price source of each asset of the pool, by lower-cased address; an asset whose source does not answer is left out. */
export async function readAaveOracles(chainId: number, pool: Address, assets: { address: Address; symbol: string }[]): Promise<Map<string, AaveOracleSource>> {
  const out = new Map<string, AaveOracleSource>()
  if (assets.length === 0) return out
  const provider = await readContract(wagmiConfig, { chainId, address: pool, abi: poolAbi, functionName: 'ADDRESSES_PROVIDER' })
  const oracle = await readContract(wagmiConfig, { chainId, address: provider, abi: providerAbi, functionName: 'getPriceOracle' })
  const sources = await readContracts(wagmiConfig, {
    contracts: assets.map((a) => ({ chainId, address: oracle, abi: sourceAbi, functionName: 'getSourceOfAsset', args: [a.address] }) as const),
    allowFailure: true,
  })
  const found = assets.flatMap((a, i) => {
    const source = sources[i].result as Address | undefined
    return source && !/^0x0+$/.test(source) ? [{ ...a, source }] : []
  })
  const reads = await readContracts(wagmiConfig, {
    contracts: found.flatMap(({ source }) => FNS.map((functionName) => ({ chainId, address: source, abi: feedAbi, functionName }) as const)),
    allowFailure: true,
  })
  const at = (i: number, f: number) => reads[FNS.length * i + f]
  // the feed under an exchange-rate CAPO, one more round
  const unders = found.map((_, i) => (at(i, 1).status === 'success' ? (at(i, 4).result as Address | undefined) : undefined))
  const underReads = await readContracts(wagmiConfig, {
    contracts: unders.flatMap((u) => (u ? [{ chainId, address: u, abi: feedAbi, functionName: 'description' } as const] : [])),
    allowFailure: true,
  })
  let j = 0
  found.forEach((a, i) => {
    const description = at(i, 0).result as string | undefined
    const under = unders[i] ? (underReads[j++]?.result as string | undefined) : undefined
    const kind = aaveOracleKind(a.symbol, {
      description,
      ratio: at(i, 1).status === 'success',
      cap: at(i, 2).status === 'success',
      answer: at(i, 3).result as bigint | undefined,
    })
    out.set(a.address.toLowerCase(), { source: a.source, description, under, kind })
  })
  return out
}

/** Sources move with a governance vote: an hour is plenty. */
export const aaveOraclesQuery = (chainId: number, pool: Address, assets: { address: Address; symbol: string }[]) => ({
  queryKey: ['aave-oracle-sources', chainId, pool, assets.map((a) => a.address.toLowerCase()).sort()],
  queryFn: () => readAaveOracles(chainId, pool, assets),
  enabled: assets.length > 0,
  staleTime: 3_600_000,
  retry: 1,
})
