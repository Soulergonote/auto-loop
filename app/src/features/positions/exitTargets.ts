/**
 * A13: a position as « Sortie suivie » measures it (services/exitDepth.ts), for each protocol: the biggest
 * collateral sold for the biggest debt, the protocol's own oracle prices, and the contract « Fermer » would use as
 * the quote taker. Pure, shared by the Positions cards and the daily reading (scripts/exit-history.ts).
 */
import type { Address } from 'viem'
import { MORPHO_NETWORKS, getMarket, getMorphoNet, getV4Net, hubTokens, v4NetOfSpoke, type Market, type Token } from '../../config'
import type { Holding } from './positionSummary'
import type { Snapshot } from '../../protocols/aave/snapshot'
import { morphoSides, type MorphoMarket } from '../../protocols/morpho/markets'
import { summarizeV4, type V4SpokePosition } from '../../protocols/aavev4/positions'
import { toBase } from '../../domain/math'
import type { ExitTarget } from '../../services/exitDepth'

const biggest = <T>(xs: T[], by: (x: T) => bigint) => xs.reduce<T | undefined>((m, x) => (!m || by(x) > by(m) ? x : m), undefined)

/** Aave v3 (and SparkLend): the market's own assets give the hubs. */
export function aaveExitTarget(market: Market, snapshot: Snapshot, holdings: Holding[], local: Record<string, Address> = {}): ExitTarget | undefined {
  const c = biggest(
    holdings.filter((h) => h.suppliedBase > 0n && h.asCollateral !== false),
    (h) => h.suppliedBase,
  )
  const d = biggest(
    holdings.filter((h) => h.borrowedBase > 0n),
    (h) => h.borrowedBase,
  )
  if (!c || !d || c.reserve.token.address === d.reserve.token.address) return undefined
  return {
    protocol: 'aave',
    chainId: market.chain.id,
    place: market.id,
    collateral: c.reserve.token,
    debt: d.reserve.token,
    sides: {
      collateral: { price: c.reserve.price, decimals: c.reserve.config.decimals },
      debt: { price: d.reserve.price, decimals: d.reserve.config.decimals },
    },
    debtBase: d.borrowedBase,
    taker: getMarket(market.id, local).quoteTaker,
    hubs: hubTokens(snapshot.reserves.map((r) => r.token)),
  }
}

/** Morpho Blue: one collateral against one loan token, at the market's oracle price. */
export function morphoExitTarget(m: MorphoMarket, price: bigint, debt: bigint, hubs: Token[], local: Record<string, Address> = {}): ExitTarget | undefined {
  const net = MORPHO_NETWORKS.find((n) => n.chain.id === m.chainId)
  if (!net || debt <= 0n) return undefined
  const sides = morphoSides(m, price)
  return {
    protocol: 'morpho',
    chainId: m.chainId,
    place: m.id,
    collateral: m.collateral,
    debt: m.loan,
    sides: { collateral: sides.collateral, debt: sides.loan },
    debtBase: toBase(debt, sides.loan),
    taker: getMorphoNet(net.id, local).quoteTaker,
    hubs,
  }
}

/** Aave v4: per spoke, its biggest collateral against its biggest debt. */
export function v4ExitTarget(p: V4SpokePosition, hubs: Token[], local: Record<string, Address> = {}): ExitTarget | undefined {
  const s = summarizeV4(p)
  const net = v4NetOfSpoke(p.chainId, p.spoke.address)
  if (!net || !s.collateral || !s.debt || s.debtBase <= 0n || s.collateral.reserve.token.address === s.debt.reserve.token.address) return undefined
  const side = (r: V4SpokePosition['holdings'][number]['reserve']) => ({ price: r.price, decimals: r.token.decimals })
  return {
    protocol: 'aavev4',
    chainId: p.chainId,
    place: p.spoke.address,
    collateral: s.collateral.reserve.token,
    debt: s.debt.reserve.token,
    sides: { collateral: side(s.collateral.reserve), debt: side(s.debt.reserve) },
    debtBase: s.debtBase,
    taker: getV4Net(net.id, local).quoteTaker,
    hubs,
  }
}
