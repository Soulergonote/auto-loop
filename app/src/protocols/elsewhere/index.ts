/**
 * D6 queries: one per source, so that the Scanner can say which one did not answer. Read only when the Scanner's
 * own lines are in (`enabled`), refreshed every 10 minutes.
 */
import { DEMO } from '../../config/env'
import { EULER_CHAINS, fetchEulerIntrinsic, fetchEulerPairs } from './euler'
import { FLUID_CHAINS, fetchFluidPairs } from './fluid'
import { fetchLlamaPairs } from './llama'
import { fetchSiloPairs } from './silo'
import { pooled, type ElsewherePair } from './types'

export * from './types'

const settle = async (chains: number[], read: (id: number) => Promise<ElsewherePair[]>) => {
  const lists = await Promise.allSettled(chains.map(read))
  if (lists.every((l) => l.status === 'rejected')) throw new Error('aucun réseau lu')
  return lists.flatMap((l) => (l.status === 'fulfilled' ? l.value : []))
}

/** Source name (shown when it fails) → its read. */
export const ELSEWHERE_SOURCES: { name: string; read: (signal?: AbortSignal) => Promise<ElsewherePair[]> }[] = [
  { name: 'Euler', read: (signal) => settle(Object.keys(EULER_CHAINS).map(Number), (id) => fetchEulerPairs(id, signal)) },
  { name: 'Fluid', read: (signal) => settle(Object.keys(FLUID_CHAINS).map(Number), (id) => fetchFluidPairs(id, signal)) },
  { name: 'Silo', read: fetchSiloPairs },
  { name: 'DefiLlama', read: fetchLlamaPairs },
]

const TEN_MINUTES = 600_000

export const elsewhereQuery = (source: (typeof ELSEWHERE_SOURCES)[number], enabled: boolean) => ({
  queryKey: ['elsewhere-1', source.name],
  queryFn: ({ signal }: { signal?: AbortSignal }) => source.read(signal),
  enabled: enabled && !DEMO,
  staleTime: TEN_MINUTES,
  refetchInterval: TEN_MINUTES,
  retry: 1,
})

export type Intrinsic = { chainId: number; address: string; symbol?: string; apy: number }

/** Euler's list of token yields on each chain it indexes: the yield of a collateral that its source does not give. */
export const intrinsicQuery = (enabled: boolean) => ({
  queryKey: ['elsewhere-intrinsic-1'],
  queryFn: async ({ signal }: { signal?: AbortSignal }): Promise<Intrinsic[]> => {
    const ids = Object.keys(EULER_CHAINS).map(Number)
    const lists = await pooled(ids, 4, (id) => fetchEulerIntrinsic(id, signal))
    return ids.flatMap((chainId, i) => (lists[i] ?? []).map((t) => ({ ...t, chainId })))
  },
  enabled: enabled && !DEMO,
  staleTime: TEN_MINUTES,
  retry: 1,
})
