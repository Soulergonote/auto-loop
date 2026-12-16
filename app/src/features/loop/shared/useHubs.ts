/**
 * The tokens a route in two steps may go through on a network (A13): its dollar stablecoins and WETH, read from the
 * network's first Aave v3 market (the snapshot the Scanner and Positions already cache). None on a network without
 * one, or for the v1 contract, which runs a single swap.
 */
import { useMemo } from 'react'
import { useQuery } from '@tanstack/react-query'
import { MARKETS, getMarket, hubTokens, type Token } from '../../../config'
import { loadSnapshot } from '../../../protocols/aave/snapshot'

const EMPTY: Token[] = []

/** The Aave v3 market whose assets give a network's hubs: the first listed on it (Ethereum: Core). */
export function hubMarket(chainId: number) {
  const def = MARKETS.find((m) => m.chain.id === chainId && !m.soon && !m.fork)
  return def && getMarket(def.id)
}

export function useHubs(chainId: number, enabled = true): Token[] {
  const market = hubMarket(chainId)
  const on = enabled && !!market
  // the key of snapshotQuery: the market's snapshot is read once for every screen
  const snapshot = useQuery({ queryKey: ['snapshot', market?.id], queryFn: () => loadSnapshot(market!), enabled: on, staleTime: 60_000, retry: 1 })
  const data = on ? snapshot.data : undefined
  return useMemo(() => (data ? hubTokens(data.reserves.map((r) => r.token)) : EMPTY), [data])
}

/** Outside React (the daily reading): the same list, read once. */
export async function loadHubs(chainId: number): Promise<Token[]> {
  const market = hubMarket(chainId)
  if (!market) return []
  return hubTokens((await loadSnapshot(market)).reserves.map((r) => r.token))
}
