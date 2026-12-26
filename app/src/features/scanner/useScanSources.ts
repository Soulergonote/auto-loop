/**
 * What the Scanner reads, for a protocol filter and a network: the Aave v3 markets, Merkl, the Morpho lists with their
 * PTs and Merkl campaigns, Aave v4, and the Pendle pool of every PT collateral (M2). Shared by the Scanner and the
 * Plan (A18): same queries, so both read one cache. Also what the reading looks like (in progress, failed, from the
 * hourly snapshot) for the status line under each.
 */
import { useMemo } from 'react'
import { useQueries, useQuery } from '@tanstack/react-query'
import { AAVE_V4_CHAINS, getMarket, networkName, type Market } from '../../config'
import { merklQuery, morphoCampaignsQuery } from '../../services/merkl'
import { withData } from '../../services/queryData'
import { snapshotQuery } from '../../protocols/aave/snapshot'
import { morphoMarketsQuery } from '../../protocols/morpho/markets'
import { ptInfosQuery } from '../../protocols/pendle/pt'
import { ptDepthQuery, type PtProbe } from '../../protocols/pendle/depth'
import { v4ReservesQuery } from '../../protocols/aavev4/reserves'
import { scannerSnapshotAt } from '../../services/scannerSnapshot'
import { SCANNABLE, SCANNABLE_MORPHO, ptTokensOf } from './snapshotPlan'
import { networkProgress } from './sources'
import type { ScannerPrefs } from './prefs'

export function useScanSources(protocol: ScannerPrefs['protocol'], chain: number | 'all') {
  const markets: Market[] = useMemo(
    () => (protocol === 'morpho' ? [] : SCANNABLE.filter((m) => chain === 'all' || m.chain.id === chain)).map((m) => getMarket(m.id)),
    [protocol, chain],
  )
  const morphoNets = useMemo(() => (protocol === 'aave' ? [] : SCANNABLE_MORPHO.filter((n) => chain === 'all' || n.chain.id === chain)), [protocol, chain])
  // `.data` of each keeps its identity until some data really changes: what is built on them is recomputed only then
  const { queries: snapshots, data: snapshotData } = useQueries({ queries: markets.map((m) => snapshotQuery(m)), combine: withData })
  const { queries: morphoLists, data: morphoListData } = useQueries({
    queries: morphoNets.map((n) => morphoMarketsQuery(n.chain.id, false)),
    combine: withData,
  })
  // a PT's yield is its Pendle implied APY: read for the PT collaterals of each network's listed markets
  const ptTokens = morphoListData.map(ptTokensOf)
  // M7: Merkl campaigns on Morpho the API does not count (collateral; borrow too where the network is read on-chain)
  const { queries: morphoMerklQs, data: morphoMerklData } = useQueries({
    queries: morphoNets.map((n) => morphoCampaignsQuery(n.chain.id)),
    combine: withData,
  })
  const { queries: ptQueries, data: morphoPts } = useQueries({ queries: morphoNets.map((n, i) => ptInfosQuery(n.chain.id, ptTokens[i])), combine: withData })
  // Aave v4, read-only (O3): one request for every spoke of the chains the filters leave
  const v4Chains = useMemo(() => (protocol === 'morpho' ? [] : AAVE_V4_CHAINS.filter((id) => chain === 'all' || id === chain)), [protocol, chain])
  const v4 = useQuery(v4ReservesQuery(v4Chains))
  // one Merkl query per chain (Ethereum Core and Prime share it)
  const chainIds = useMemo(() => [...new Set(markets.map((m) => m.chain.id))], [markets])
  const { queries: merkl, data: merklData } = useQueries({ queries: chainIds.map((id) => merklQuery(id)), combine: withData })
  // M2: the Pendle pool of every PT collateral the rows may show, measured once per network
  const ptProbes = useMemo(() => {
    const byChain = new Map<number, Map<string, PtProbe>>()
    const add = (chainId: number, probe: PtProbe) => {
      const m = byChain.get(chainId) ?? new Map<string, PtProbe>()
      m.set(probe.pt.pt.toLowerCase(), probe)
      byChain.set(chainId, m)
    }
    for (const s of snapshotData)
      for (const r of s?.reserves ?? []) if (r.pt) add(s!.market.chain.id, { pt: r.pt, ptUsd: Number(r.price) / 1e8, ptDecimals: r.token.decimals })
    morphoNets.forEach((n, i) => {
      for (const m of morphoListData[i] ?? []) {
        const pt = morphoPts[i]?.get(m.collateral.address.toLowerCase())
        if (pt) add(n.chain.id, { pt, ptUsd: m.collateralUsd, ptDecimals: m.collateral.decimals })
      }
    })
    return [...byChain].map(([chainId, m]) => ({ chainId, probes: [...m.values()] }))
  }, [snapshotData, morphoNets, morphoListData, morphoPts])
  const { data: depthData } = useQueries({ queries: ptProbes.map((c) => ptDepthQuery(c.chainId, c.probes)), combine: withData })
  const depths = useMemo(() => new Map(depthData.flatMap((m) => (m ? [...m] : []))), [depthData])

  // how the reading goes
  const loading = snapshots.filter((q) => q.isPending).length + morphoLists.filter((q) => q.isPending).length
  const failed = [
    ...markets.filter((_, i) => snapshots[i].isError).map((m) => m.label),
    ...morphoNets.filter((_, i) => morphoLists[i].isError).map((n) => `Morpho · ${n.label}`),
  ]
  const merklFailed = [
    ...new Set([...chainIds.filter((_, i) => merkl[i].isError), ...morphoNets.filter((_, i) => morphoMerklQs[i].isError).map((n) => n.chain.id)]),
  ]
  /** a network's name, for the chain ids of `merklFailed` */
  const chainLabel = (id: number) => markets.find((m) => m.chain.id === id)?.chain.name ?? morphoNets.find((n) => n.chain.id === id)?.label
  const retry = () => [...snapshots, ...morphoLists].forEach((q) => (q.isError || q.isPending) && void q.refetch())
  const progress = networkProgress([
    ...markets.map((m, i) => ({ label: networkName(m.label), pending: snapshots[i].isPending, failed: snapshots[i].isError })),
    ...morphoNets.map((n, i) => ({ label: n.label, pending: morphoLists[i].isPending, failed: morphoLists[i].isError })),
  ])
  // D1: networks still shown from the hourly snapshot (their live read not back yet)
  const snapAt = scannerSnapshotAt()
  const fromSnapshot = new Set([
    ...markets.filter((_, i) => snapAt !== undefined && snapshots[i].dataUpdatedAt === snapAt).map((m) => networkName(m.label)),
    ...morphoNets.filter((_, i) => snapAt !== undefined && morphoLists[i].dataUpdatedAt === snapAt).map((n) => n.label),
  ])
  const reading = {
    loading,
    failed,
    merklFailed,
    chainLabel,
    retry,
    progress,
    snapshot: snapAt !== undefined ? { at: snapAt, networks: fromSnapshot.size } : undefined,
    readAt: Math.max(0, ...snapshots.map((q) => q.dataUpdatedAt), ...morphoLists.map((q) => q.dataUpdatedAt)),
    /** APIs that did not answer, for sourceStatus's `silent` */
    pendleFailed: ptQueries.some((q) => q.isError),
    v4Failed: v4.isError,
  }

  return { markets, morphoNets, chainIds, snapshotData, merklData, morphoListData, morphoPts, morphoMerklData, v4Data: v4.data, depths, reading }
}

export type ScanSources = ReturnType<typeof useScanSources>
