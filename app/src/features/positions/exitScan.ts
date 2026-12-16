/**
 * A13, the daily reading: every position of an address with a debt, as « Sortie suivie » measures it, read the way
 * Positions reads it (Aave v3 on each market, Morpho Blue from its API plus the chains read on chain, Aave v4 per
 * spoke). Outside React: run by scripts/exit-history.ts.
 */
import type { Address } from 'viem'
import { AAVE_V4_CHAINS, MARKETS, MORPHO_NETWORKS, getMarket, type Token } from '../../config'
import { loadSnapshot, loadUserPosition, type Snapshot } from '../../protocols/aave/snapshot'
import { fetchPositionMarkets, morphoMarketsQuery, readHeldMarkets, readMorphoState, type MorphoMarket } from '../../protocols/morpho/markets'
import { fetchV4Reserves, type V4Reserve } from '../../protocols/aavev4/reserves'
import { readV4Positions } from '../../protocols/aavev4/positions'
import { loadHubs } from '../../services/quotes/useHubs'
import type { ExitTarget } from '../../services/exitDepth'
import { aaveExitTarget, morphoExitTarget, v4ExitTarget } from './exitTargets'

/** under a cent of debt: leftover interest after a close, not a position */
const DUST = 1_000_000n

/** What every address shares: the markets' snapshots, the v4 reserves, the Morpho markets of on-chain networks, the hubs. */
export type ExitScanCache = {
  snapshots: Map<string, Promise<Snapshot>>
  v4?: Promise<V4Reserve[]>
  morpho: Map<number, Promise<MorphoMarket[]>>
  hubs: Map<number, Promise<Token[]>>
}
export const newExitScanCache = (): ExitScanCache => ({ snapshots: new Map(), morpho: new Map(), hubs: new Map() })

const once = <K, V>(m: Map<K, Promise<V>>, k: K, load: () => Promise<V>) => {
  let p = m.get(k)
  if (!p) m.set(k, (p = load()))
  return p
}

/** The positions of `user` to measure; what could not be read is reported, not thrown. */
export async function exitTargetsOf(user: Address, cache: ExitScanCache, onError: (what: string, e: unknown) => void): Promise<ExitTarget[]> {
  const hubsOf = (chainId: number) => once(cache.hubs, chainId, () => loadHubs(chainId).catch(() => []))
  const tryOr = async <T>(what: string, f: () => Promise<T[]>): Promise<T[]> => {
    try {
      return await f()
    } catch (e) {
      onError(what, e)
      return []
    }
  }
  const aave = MARKETS.filter((m) => !m.soon).map((def) =>
    tryOr(`Aave ${def.label}`, async () => {
      const market = getMarket(def.id)
      const snapshot = await once(cache.snapshots, def.id, () => loadSnapshot(market))
      const { holdings } = await loadUserPosition(snapshot, user)
      const t = aaveExitTarget(market, snapshot, holdings)
      return t && t.debtBase >= DUST ? [t] : []
    }),
  )
  const morpho = tryOr('Morpho', async () => {
    const api = await fetchPositionMarkets(
      user,
      MORPHO_NETWORKS.map((n) => n.chain.id),
    )
    const onchain = await Promise.all(
      MORPHO_NETWORKS.filter((n) => n.onchain).map((n) =>
        tryOr(`Morpho ${n.label}`, async () => {
          const listed = await once(cache.morpho, n.chain.id, () => morphoMarketsQuery(n.chain.id, false).queryFn({}))
          return readHeldMarkets(n.chain.id, n.morpho, listed, user)
        }),
      ),
    )
    const markets = [...new Map([...api, ...onchain.flat()].map((m) => [`${m.chainId}:${m.id}`, m])).values()]
    const targets = await Promise.all(
      markets.map((m) =>
        tryOr(`Morpho ${m.collateral.symbol}/${m.loan.symbol}`, async () => {
          const net = MORPHO_NETWORKS.find((n) => n.chain.id === m.chainId)!
          const state = await readMorphoState(m.chainId, net.morpho, m, user)
          const t = state.user && morphoExitTarget(m, state.price, state.user.debt, await hubsOf(m.chainId))
          return t && t.debtBase >= DUST ? [t] : []
        }),
      ),
    )
    return targets.flat()
  })
  const v4 = tryOr('Aave v4', async () => {
    cache.v4 ??= fetchV4Reserves(AAVE_V4_CHAINS)
    const reserves = await cache.v4
    const per = await Promise.all(
      AAVE_V4_CHAINS.map((chainId) =>
        tryOr(`Aave v4 ${chainId}`, async () => {
          const positions = await readV4Positions(chainId, reserves, user)
          const hubs = await hubsOf(chainId)
          return positions.flatMap((p) => {
            const t = v4ExitTarget(p, hubs)
            return t && t.debtBase >= DUST ? [t] : []
          })
        }),
      ),
    )
    return per.flat()
  })
  return (await Promise.all([...aave, morpho, v4])).flat()
}
