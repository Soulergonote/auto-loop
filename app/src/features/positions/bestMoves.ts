/**
 * A12 « Meilleur mouvement » : the moves the app can execute on an open Aave v3 position, each with what the position
 * would earn after it, its health factor and what the move costs. Pure functions over the snapshot, the account's
 * holdings and the other venues of the network (Morpho Blue markets, Aave v4 spokes); domain/bestMove.ts ranks them.
 *
 * Every move but « Ramener à » keeps the leverage: the moves are compared at the same price risk, the health factor
 * after is shown, and only the card's own rebalance (the chosen target, or the safety one out of the green zone)
 * changes the leverage.
 */
import type { Address } from 'viem'
import { fromBase } from '../../domain/math'
import { adjustedRate, rateOf } from '../../domain/irm'
import { GAS_UNITS, GAS_UNITS_MOVE, GAS_UNITS_PT } from '../../domain/economics'
import { pairKind, reserveAsset, type PairKind } from '../../domain/slippage'
import { rebalanceFor } from '../../domain/rebalance'
import { isCorrelated } from '../../domain/pairs'
import type { Earning } from '../../domain/bestMove'
import { aaveRateCurve, type Snapshot, type SnapReserve } from '../../protocols/aave/snapshot'
import { debtTargets } from '../../protocols/aave/swapDebt'
import { swapTargets } from '../../protocols/aave/swapCollateral'
import { emodeOptions, reserveRisk } from '../../protocols/aave/emodeSwitch'
import { aaveBorrowRoomBase, aaveSupplyRoomBase } from '../../protocols/morpho/refinance'
import { morphoRateCurve, type MorphoMarket } from '../../protocols/morpho/markets'
import { v4AdjustedRates } from '../../protocols/aavev4/state'
import type { V4Reserve } from '../../protocols/aavev4/reserves'
import { daysLeft, morphoEndingApy, morphoMerkl, morphoMerklApy, type Campaign, type MorphoCampaign } from '../../services/merkl'
import { fmtHf, fmtLltv } from '../../ui/format'
import { summarizePosition, type Holding, type PositionSummary } from './positionSummary'

/** Below this health factor after the move, it is not offered. */
export const MIN_MOVE_HF = 1.01
/** Morpho markets of the pair looked at, most liquid first (as the v4 « Refinancer » tab). */
export const MORPHO_CANDIDATES = 5

export type MoveKind = 'debt' | 'collateral' | 'emode' | 'leverage' | 'morpho' | 'v4'

/** Where « Ouvrir » leads: a Boucle tab of this Aave pair, or the Refinancer tab of a Morpho market or a v4 pair. */
export type MoveOpen =
  | { venue: 'aave'; tab: 'debt' | 'swap' | 'emode' | 'close' | 'open'; target?: Address; emode?: number; leverage?: number }
  | { venue: 'morpho'; market: MorphoMarket }
  | { venue: 'v4'; chainId: number; spoke: Address; collateralId: number; debtId: number }

export type MoveCandidate = {
  key: string
  kind: MoveKind
  /** what changes, read after the kind: « USDT0 », « Stablecoins », « 91,5 % · 12 M$ à prêter » */
  label: string
  after: Earning
  healthFactor: number
  /** what the move swaps (USD, at the typical cost of that pair kind), its flash loan premium (USD) and its gas */
  swappedUsd: number
  swapKind?: PairKind
  premiumUsd: number
  gasUnits: bigint
  open: MoveOpen
}

/** A move the app knows but that cannot be done now, with why. */
export type MoveExcluded = { kind: MoveKind; label: string; reason: string }

export type MoveSet = { candidates: MoveCandidate[]; excluded: MoveExcluded[] }

export type AavePositionInput = {
  snapshot: Snapshot
  /** the account's holdings on the pool (dust removed) */
  holdings: Holding[]
  healthFactor: number
  eModeCategory: number
  campaigns?: Campaign[]
  /** the health factor target chosen on the card, if any */
  hfTarget?: number
  /** whether the card counts the pair as correlated (its health factor bands); default: from the main pair */
  correlated?: boolean
  /** false when the market's contract cannot change a collateral or a debt (a v1 executor) */
  swaps?: boolean
  nowMs?: number
}

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()
const usd = (base: bigint) => Number(base) / 1e8
const BIG = (a: Holding, b: Holding, key: 'suppliedBase' | 'borrowedBase') => (b[key] > a[key] ? 1 : b[key] < a[key] ? -1 : 0)
/** days a campaign still runs, from its end (unix seconds) */
const daysUntil = (endsAt: number | undefined, nowMs: number) => (endsAt === undefined ? Infinity : Math.max(0, (endsAt * 1000 - nowMs) / 86_400_000))

/** What a position earns as a summary sees it, split for a horizon: rates and own yields, then each paying campaign. */
export function earningOf(s: Pick<PositionSummary, 'ratesApy' | 'nativeApy' | 'campaigns'>, nowMs = Date.now()): Earning {
  return {
    base: (Number.isFinite(s.ratesApy) ? s.ratesApy : 0) + (Number.isFinite(s.nativeApy) ? s.nativeApy : 0),
    rewards: s.campaigns.filter((c) => c.apy > 0).map((c) => ({ apy: c.apy, days: daysLeft(c.campaign, nowMs) })),
  }
}

/** The main collateral and debt (the biggest of each), the pair the Boucle tabs work on. */
export function mainPair(holdings: Holding[]): { collateral?: Holding; debt?: Holding } {
  const supplied = holdings.filter((h) => h.suppliedBase > 0n && h.asCollateral !== false)
  const owed = holdings.filter((h) => h.borrowedBase > 0n)
  return { collateral: [...supplied].sort((a, b) => BIG(a, b, 'suppliedBase'))[0], debt: [...owed].sort((a, b) => BIG(a, b, 'borrowedBase'))[0] }
}

/** a holding of `reserve` worth these base amounts */
const holdingOf = (reserve: SnapReserve, suppliedBase: bigint, borrowedBase: bigint, asCollateral?: boolean): Holding => ({
  reserve,
  supplied: suppliedBase > 0n ? fromBase(suppliedBase, reserve.side) : 0n,
  borrowed: borrowedBase > 0n ? fromBase(borrowedBase, reserve.side) : 0n,
  suppliedBase,
  borrowedBase,
  asCollateral,
})

/**
 * Holdings after `amounts` change, the reserves at their rates right after (irm.ts): `supply` and `borrow` per token
 * address, in base units (negative = withdrawn or repaid). A token the account did not hold is added.
 */
function holdingsAfter(holdings: Holding[], reserves: SnapReserve[], changes: { token: Address; supply?: bigint; borrow?: bigint }[]): Holding[] {
  const out = holdings.map((h) => ({ ...h }))
  for (const c of changes) {
    let i = out.findIndex((h) => same(h.reserve.token.address, c.token))
    if (i < 0) {
      const r = reserves.find((x) => same(x.token.address, c.token))
      if (!r) continue
      out.push(holdingOf(r, 0n, 0n, true))
      i = out.length - 1
    }
    const h = out[i]
    const supply = c.supply ?? 0n
    const borrow = c.borrow ?? 0n
    const r = h.reserve
    const curve = aaveRateCurve(r)
    const reserve: SnapReserve = {
      ...r,
      supplyApy: rateOf(adjustedRate(r.supplyApy, curve, { supply: usd(supply), borrow: usd(borrow) }, 'supply')),
      borrowApy: rateOf(adjustedRate(r.borrowApy, curve, { supply: usd(supply), borrow: usd(borrow) }, 'borrow')),
    }
    const max0 = (x: bigint) => (x > 0n ? x : 0n)
    out[i] = holdingOf(reserve, max0(h.suppliedBase + supply), max0(h.borrowedBase + borrow), h.asCollateral)
  }
  return out.filter((h) => h.suppliedBase > 0n || h.borrowedBase > 0n)
}

/** Health factor once the collateral weights change: today's, scaled by the weighted liquidation threshold (exact with the pool's prices). */
function hfAfter(input: AavePositionInput, after: Holding[], debtBefore: bigint, debtAfter: bigint): number {
  const category = input.snapshot.emodes.find((c) => c.id === input.eModeCategory)
  const weighted = (hs: Holding[]) =>
    hs.filter((h) => h.asCollateral !== false).reduce((s, h) => s + Number(h.suppliedBase) * reserveRisk(h.reserve, category).liquidationThresholdBps, 0)
  const before = weighted(input.holdings)
  if (!Number.isFinite(input.healthFactor) || before <= 0 || debtAfter <= 0n) return debtAfter <= 0n ? Infinity : input.healthFactor
  return (input.healthFactor * (weighted(after) / before) * Number(debtBefore)) / Number(debtAfter)
}

const ptOk = (r: SnapReserve, nowMs: number) => !r.pt || (!!r.pt.market && !r.pt.expired && r.pt.expiry * 1000 > nowMs && !!r.native)

/** The moves inside the pool: another debt, collateral or eMode, and back to the chosen health factor. */
export function aaveMoves(input: AavePositionInput): MoveSet {
  const { snapshot, holdings, healthFactor, campaigns } = input
  const nowMs = input.nowMs ?? Date.now()
  const out: MoveSet = { candidates: [], excluded: [] }
  const { collateral: C, debt: D } = mainPair(holdings)
  if (!C || !D) return out
  const category = snapshot.emodes.find((c) => c.id === input.eModeCategory)
  const debtTotal = holdings.reduce((s, h) => s + h.borrowedBase, 0n)
  const earning = (after: Holding[], hf: number) => earningOf(summarizePosition(after, campaigns, hf, nowMs), nowMs)
  const kindOf = (a: SnapReserve, b: SnapReserve) => pairKind(reserveAsset(a), reserveAsset(b), { pt: !!a.pt || !!b.pt })

  // another debt: the same value borrowed in another asset, the old one repaid (Boucle « Changer de dette »)
  const v1 = input.swaps === false
  for (const T of debtTargets(snapshot.reserves, D.reserve.token.address, C.reserve.token.address, category)) {
    const label = T.token.symbol
    if (T.price <= 0n) continue
    if (v1) {
      out.excluded.push({ kind: 'debt', label, reason: 'contrat v1 (à mettre à jour)' })
      continue
    }
    if (aaveBorrowRoomBase(T) < D.borrowedBase) {
      out.excluded.push({ kind: 'debt', label, reason: 'liquidité insuffisante' })
      continue
    }
    const after = holdingsAfter(holdings, snapshot.reserves, [
      { token: D.reserve.token.address, borrow: -D.borrowedBase },
      { token: T.token.address, borrow: D.borrowedBase },
    ])
    out.candidates.push({
      key: `debt-${T.token.address}`,
      kind: 'debt',
      label,
      after: earning(after, healthFactor),
      healthFactor,
      swappedUsd: usd(D.borrowedBase),
      swapKind: kindOf(D.reserve, T),
      premiumUsd: 0,
      gasUnits: GAS_UNITS.swapDebt,
      open: { venue: 'aave', tab: 'debt', target: T.token.address },
    })
  }

  // another collateral: the main collateral sold for another one, the debt kept (Boucle « Changer de collatéral »)
  for (const T of swapTargets(snapshot.reserves, C.reserve.token.address, D.reserve.token.address, category)) {
    const label = T.token.symbol
    if (T.price <= 0n || !ptOk(T, nowMs)) continue
    if (v1) {
      out.excluded.push({ kind: 'collateral', label, reason: 'contrat v1 (à mettre à jour)' })
      continue
    }
    const room = aaveSupplyRoomBase(T)
    if (room !== undefined && room < C.suppliedBase) {
      out.excluded.push({ kind: 'collateral', label, reason: 'plafond de dépôt atteint' })
      continue
    }
    const after = holdingsAfter(holdings, snapshot.reserves, [
      { token: C.reserve.token.address, supply: -C.suppliedBase },
      { token: T.token.address, supply: C.suppliedBase },
    ])
    const hf = hfAfter(input, after, debtTotal, debtTotal)
    if (!(hf >= MIN_MOVE_HF)) {
      out.excluded.push({ kind: 'collateral', label, reason: 'health factor trop bas' })
      continue
    }
    const pt = !!C.reserve.pt || !!T.pt
    out.candidates.push({
      key: `collateral-${T.token.address}`,
      kind: 'collateral',
      label,
      after: earning(after, hf),
      healthFactor: hf,
      swappedUsd: usd(C.suppliedBase),
      swapKind: kindOf(C.reserve, T),
      // the new collateral is flash-borrowed: Aave's premium at most (Morpho lends it for free when it holds enough)
      premiumUsd: (usd(C.suppliedBase) * Number(snapshot.premiumBps)) / 10_000,
      gasUnits: (pt ? GAS_UNITS_PT : GAS_UNITS).swapCollateral,
      open: { venue: 'aave', tab: 'swap', target: T.token.address },
    })
  }

  // another eMode: one setUserEMode, the same holdings with other risk parameters (Boucle « Changer d’eMode »)
  for (const o of emodeOptions(snapshot.emodes, snapshot.reserves, { holdings, healthFactor, eModeCategory: input.eModeCategory })) {
    if (o.current) continue
    const label = o.label
    if (o.blocks.length > 0) {
      out.excluded.push({ kind: 'emode', label, reason: 'refusé par Aave' })
      continue
    }
    if (!(o.healthFactor >= MIN_MOVE_HF)) {
      out.excluded.push({ kind: 'emode', label, reason: 'health factor trop bas' })
      continue
    }
    out.candidates.push({
      key: `emode-${o.id}`,
      kind: 'emode',
      label,
      after: earning(holdings, o.healthFactor),
      healthFactor: o.healthFactor,
      swappedUsd: 0,
      premiumUsd: 0,
      gasUnits: GAS_UNITS_MOVE.emode,
      open: { venue: 'aave', tab: 'emode', emode: o.id },
    })
  }

  // back to the health factor target chosen on the card when out of its band, else to the safety target once out of
  // the green zone: the move the card's « Ramener à » button offers
  const collateralTotal = holdings.reduce((s, h) => s + h.suppliedBase, 0n)
  const r = rebalanceFor(
    { collateralBase: collateralTotal, debtBase: debtTotal, healthFactor, correlated: input.correlated ?? isCorrelated(C.reserve, D.reserve) },
    input.hfTarget,
  )
  if (r) {
    const delta = r.direction === 'up' ? r.debtChangeBase : -r.debtChangeBase
    const after = holdingsAfter(holdings, snapshot.reserves, [
      { token: C.reserve.token.address, supply: delta },
      { token: D.reserve.token.address, borrow: delta },
    ])
    const pt = !!C.reserve.pt
    out.candidates.push({
      key: 'leverage',
      kind: 'leverage',
      label: `HF ${fmtHf(r.target)}`,
      after: earning(after, r.target),
      healthFactor: r.target,
      swappedUsd: usd(r.debtChangeBase),
      swapKind: kindOf(C.reserve, D.reserve),
      // raising borrows in « debt » mode (no premium); lowering flash-borrows the repayment (Aave's premium at most)
      premiumUsd: r.direction === 'down' ? (usd(r.debtChangeBase) * Number(snapshot.premiumBps)) / 10_000 : 0,
      gasUnits: r.direction === 'up' ? (pt ? GAS_UNITS_PT : GAS_UNITS).open : (pt ? GAS_UNITS_PT : GAS_UNITS).close,
      open: { venue: 'aave', tab: r.direction === 'up' ? 'open' : 'close', leverage: r.leverage },
    })
  }
  return out
}

/** The pair a refinance moves whole: one collateral and one debt, nothing else on the pool. */
function simplePair(holdings: Holding[]): { collateral: Holding; debt: Holding } | undefined {
  const { collateral, debt } = mainPair(holdings)
  if (!collateral || !debt) return undefined
  return holdings.every((h) => h === collateral || h === debt) && collateral.borrowedBase === 0n && debt.suppliedBase === 0n ? { collateral, debt } : undefined
}

/** The collateral's own yield and the debt's (a yield-bearing debt grows by it), as the Aave card counts them. */
const ownYields = (C: SnapReserve, D: SnapReserve) => ({ collateral: C.native?.apy, debt: D.native?.apy ?? 0 })

/** The same pair moved to a Morpho Blue market of the network: no swap, a free Morpho flash loan. */
export function morphoRefinances(input: AavePositionInput, markets: MorphoMarket[], campaigns: MorphoCampaign[] | undefined): MoveSet {
  const out: MoveSet = { candidates: [], excluded: [] }
  const nowMs = input.nowMs ?? Date.now()
  const { collateral: C0, debt: D0 } = mainPair(input.holdings)
  if (!C0 || !D0) return out
  const chainId = input.snapshot.market.chain.id
  const fits = markets
    .filter((m) => m.chainId === chainId && same(m.collateral.address, C0.reserve.token.address) && same(m.loan.address, D0.reserve.token.address))
    .filter((m) => m.lltv > 0 && m.lltv < 1)
    .sort((a, b) => b.liquidityUsd - a.liquidityUsd)
    .slice(0, MORPHO_CANDIDATES)
  if (fits.length === 0) return out
  const pair = simplePair(input.holdings)
  const collUsd = usd(C0.suppliedBase)
  const debtUsd = usd(D0.borrowedBase)
  const equityUsd = collUsd - debtUsd
  for (const m of fits) {
    const label = `${fmtLltv(m.lltv)} de LLTV`
    if (!pair) {
      out.excluded.push({ kind: 'morpho', label, reason: 'position à plusieurs actifs' })
      continue
    }
    if (m.liquidityUsd < debtUsd) {
      out.excluded.push({ kind: 'morpho', label, reason: 'liquidité insuffisante' })
      continue
    }
    const hf = (m.lltv * collUsd) / debtUsd
    if (!(hf >= MIN_MOVE_HF)) {
      out.excluded.push({ kind: 'morpho', label, reason: 'health factor trop bas' })
      continue
    }
    const L = collUsd / equityUsd
    const own = ownYields(C0.reserve, D0.reserve)
    const borrow = rateOf(adjustedRate(m.borrowApy, morphoRateCurve(m, undefined, m.borrowApy), { borrow: debtUsd }, 'borrow'))
    const merkl = morphoMerkl(campaigns, { id: m.id, collateral: m.collateral.address, loan: m.loan.address }, nowMs)
    const ending = morphoEndingApy(merkl, L)
    out.candidates.push({
      key: `morpho-${m.id}`,
      kind: 'morpho',
      label,
      after: {
        // a Morpho collateral is not lent out: it earns only its own yield
        base: (own.collateral ?? m.collateralYield?.apy ?? 0) * L - (borrow + own.debt) * (L - 1),
        rewards: [
          { apy: morphoMerklApy(merkl, L) - ending, days: Infinity },
          { apy: ending, days: daysUntil(merkl.endsAt, nowMs) },
        ].filter((x) => x.apy !== 0),
      },
      healthFactor: hf,
      swappedUsd: 0,
      premiumUsd: 0,
      gasUnits: GAS_UNITS_MOVE.refinance,
      open: { venue: 'morpho', market: m },
    })
  }
  return out
}

/** The same pair moved to an Aave v4 spoke of the network that lists both tokens: no swap, a free Morpho flash loan. */
export function v4Refinances(input: AavePositionInput, reserves: V4Reserve[], served: (chainId: number, spoke: Address) => boolean): MoveSet {
  const out: MoveSet = { candidates: [], excluded: [] }
  const nowMs = input.nowMs ?? Date.now()
  const { collateral: C0, debt: D0 } = mainPair(input.holdings)
  if (!C0 || !D0) return out
  const chainId = input.snapshot.market.chain.id
  const here = reserves.filter((r) => r.chainId === chainId && served(chainId, r.spoke.address))
  const pairs = here.flatMap((C) =>
    C.canCollateral && same(C.token.address, C0.reserve.token.address)
      ? here.filter((D) => D.canBorrow && same(D.spoke.address, C.spoke.address) && same(D.token.address, D0.reserve.token.address)).map((D) => ({ C, D }))
      : [],
  )
  if (pairs.length === 0) return out
  const pair = simplePair(input.holdings)
  const collUsd = usd(C0.suppliedBase)
  const debtUsd = usd(D0.borrowedBase)
  const L = collUsd / (collUsd - debtUsd)
  for (const { C, D } of pairs) {
    const twoHubs = pairs.filter((p) => same(p.C.spoke.address, C.spoke.address)).length > 1
    const label = `spoke ${C.spoke.name}${twoHubs ? ` (${C.hub} / ${D.hub})` : ''}`
    if (!pair) {
      out.excluded.push({ kind: 'v4', label, reason: 'position à plusieurs actifs' })
      continue
    }
    if (D.borrowableUsd < debtUsd || C.suppliableUsd < collUsd) {
      out.excluded.push({ kind: 'v4', label, reason: 'liquidité insuffisante' })
      continue
    }
    const hf = (C.collateralFactor * collUsd) / debtUsd
    if (!(hf >= MIN_MOVE_HF)) {
      out.excluded.push({ kind: 'v4', label, reason: 'health factor trop bas' })
      continue
    }
    const own = ownYields(C0.reserve, D0.reserve)
    const rates = v4AdjustedRates(C, D, C.collateralRisk, { supply: collUsd, borrow: debtUsd })
    const supplyEnding = C.ending.supply.apy * L
    const borrowEnding = D.ending.borrow.apy * (L - 1)
    out.candidates.push({
      key: `v4-${C.spoke.address}-${C.reserveId}-${D.reserveId}`,
      kind: 'v4',
      label,
      after: {
        base: (rateOf(rates.supply) + (own.collateral ?? C.underlyingApy)) * L - (rateOf(rates.borrow) + own.debt) * (L - 1),
        rewards: [
          { apy: C.supplyRewardApy * L - supplyEnding + D.borrowRewardApy * (L - 1) - borrowEnding, days: Infinity },
          { apy: supplyEnding, days: daysUntil(C.ending.supply.endsAt, nowMs) },
          { apy: borrowEnding, days: daysUntil(D.ending.borrow.endsAt, nowMs) },
        ].filter((x) => x.apy !== 0),
      },
      healthFactor: hf,
      swappedUsd: 0,
      premiumUsd: 0,
      gasUnits: GAS_UNITS_MOVE.refinance,
      open: { venue: 'v4', chainId, spoke: C.spoke.address, collateralId: C.reserveId, debtId: D.reserveId },
    })
  }
  return out
}
