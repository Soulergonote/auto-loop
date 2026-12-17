/**
 * A18: every USD placement the Plan can choose from, built from what the Scanner reads (useScanSources):
 * - loops: the stable / stable lines of the Scanner (Aave v3, listed Morpho markets, executable Aave v4 spokes), their
 *   APY measured at a ladder of amounts (rates after the loop) and read in between (interpolate);
 * - PTs held to maturity: the PT collaterals with a Pendle market, at their implied APY, as much as the Pendle pool takes;
 * - savings: the yield-bearing stables seen as collateral, at their own yield, one line per symbol;
 * - plain lending: the stable reserves of Aave v3 and v4 without a yield of their own, at the supply rate after the deposit.
 * Rewards with a known end count only until it within the horizon; a PT's yield only until maturity. Pure, tested.
 */
import type { Address } from 'viem'
import { executorRouters, marketPlace, v4NetOfSpoke } from '../../config'
import { interpolate, type Candidate } from '../../domain/allocation'
import { aaveRatesAfter, ratesAfter } from '../../domain/irm'
import { isUsdStable } from '../../domain/pairs'
import { defaultSlippage } from '../../domain/slippage'
import { stableFamily } from '../../domain/stableFamily'
import type { Snapshot, SnapReserve } from '../../protocols/aave/snapshot'
import type { V4Reserve } from '../../protocols/aavev4/reserves'
import type { MorphoMarket } from '../../protocols/morpho/markets'
import { depthKey, ptCapacityUsd, type PtDepth } from '../../protocols/pendle/depth'
import { isExpired, type PtInfo } from '../../protocols/pendle/pt'
import { aaveMarketUrl, aaveV4SpokeUrl, pendleMarketUrl } from '../../services/links'
import type { Campaign, MorphoCampaign } from '../../services/merkl'
import { roomUnderCap, scanMarket } from '../scanner/aaveScan'
import { scanMorpho } from '../scanner/morphoScan'
import { scanV4 } from '../scanner/v4Scan'
import { fmtLltv } from '../../ui/format'

/** What the Plan reads, as useScanSources gives it. */
export type PlanSources = {
  snapshotData: (Snapshot | undefined)[]
  /** Merkl campaigns on Aave v3, by chain id in `chainIds` */
  chainIds: number[]
  merklData: (Campaign[] | undefined)[]
  morphoNets: { chain: { id: number }; label: string }[]
  morphoListData: (MorphoMarket[] | undefined)[]
  morphoPts: (Map<string, PtInfo> | undefined)[]
  morphoMerklData: (MorphoCampaign[] | undefined)[]
  v4Data?: V4Reserve[]
  depths: Map<string, PtDepth>
}

export type PlanOptions = {
  amountUsd: number
  targetHf: number
  horizonDays: number
  nowMs?: number
}

/** How to open a loop in the Boucle, filled with the line's leverage (the amount is the plan's). */
export type LoopOpen =
  | { protocol: 'aave'; marketId: string; collateral: Address; debt: Address; emode: number; leverage: number; price: bigint }
  | { protocol: 'morpho'; market: MorphoMarket; leverage: number }
  | { protocol: 'v4'; chainId: number; spoke: Address; collateralId: number; debtId: number; leverage: number; price: bigint }

export type PlanCandidate = Candidate & {
  /** « sUSDe / USDC », « PT-sUSDE-25SEP2025 », « sUSDS », « USDC » */
  label: string
  /** « Aave · Base », « Morpho · Ethereum », « Pendle · Ethereum » */
  place: string
  chainId: number
  /** short notes: eMode, LLTV, spoke, Merkl conditions */
  notes: string[]
  leverage?: number
  /** APY at today's rates, before the plan's own effect on them, over the horizon like apyAt */
  apyToday: number
  /** end of the dated rewards counted, unix seconds */
  rewardsEnd?: number
  /** a PT (held or as collateral): its maturity, unix seconds */
  maturity?: number
  /** where to do it when the Boucle cannot: the Pendle market, the Aave market */
  url?: string
  open?: LoopOpen
}

/** Ladder of amounts the loops are measured at, as shares of the plan's amount (0 = today's rates). */
export const LADDER = [0, 1 / 32, 1 / 16, 1 / 8, 1 / 4, 1 / 2, 1] as const

const DAY = 86_400_000
const bps = (b: string) => Number(b) / 10_000
/** share of the horizon before `endsAt` (unix seconds), 1 without an end */
const shareBefore = (endsAt: number | undefined, nowMs: number, horizonDays: number) =>
  endsAt === undefined ? 1 : Math.min(1, Math.max(0, (endsAt * 1000 - nowMs) / DAY / horizonDays))
/** the APY over the horizon: the dated rewards (apy − apyAfter) only until they end */
const overHorizon = (apy: number, apyAfter: number, endsAt: number | undefined, nowMs: number, days: number) =>
  apyAfter + (apy - apyAfter) * shareBefore(endsAt, nowMs, days)
/** a USD PT: its symbol names no other asset, and it is priced like a dollar bought at a discount (0,5 to 1,35 $) */
const ptIsUsd = (symbol: string, usd: number) => usd >= 0.5 && usd <= 1.35 && isUsdStable({ price: 100_000_000n, token: { symbol } })

/** an Aave v3 reserve's room left to borrow (cash, borrow cap) and to supply (supply cap), USD, shared by every line on it */
const borrowRoomUsd = (r: SnapReserve) => {
  const cap = roomUnderCap(r.config.borrowCap, r.totalDebtBase, r.price)
  return Number(r.cashBase < cap ? r.cashBase : cap) / 1e8
}
const supplyRoomUsd = (r: SnapReserve) => Number(roomUnderCap(r.config.supplyCap, r.totalSupplyBase, r.price)) / 1e8
/** a PT's Pendle pool, shared by the PT held and every loop on it: `perUsd` PT bought per dollar of capital */
const pendleRoom = (chainId: number, pt: Address, depth: PtDepth | undefined, perUsd: number) =>
  depth ? [{ key: `pendle:${depthKey(chainId, pt)}`, perUsd, roomUsd: ptCapacityUsd(depth, 1) }] : []

type LoopPoint = {
  key: string
  apy: number
  base: Omit<PlanCandidate, 'apyAt' | 'apyToday'>
}

/** The loops at one amount: one point per Scanner line that is stable / stable and can be opened in the Boucle. */
function loopsAt(src: PlanSources, o: PlanOptions, nowMs: number, equityUsd: number): LoopPoint[] {
  const out: LoopPoint[] = []
  const E = equityUsd > 0 ? equityUsd : undefined
  const { horizonDays: days } = o
  // a loop on a PT ends at maturity: its yield counts until then
  const ptShare = (expiry?: number) => (expiry === undefined ? 1 : shareBefore(expiry, nowMs, days))
  for (const snapshot of src.snapshotData) {
    if (!snapshot || snapshot.market.fork) continue
    const chainId = snapshot.market.chain.id
    const campaigns = src.merklData[src.chainIds.indexOf(chainId)]
    for (const r of scanMarket(snapshot, campaigns, {
      targetHf: o.targetHf,
      nowMs,
      equityBase: E !== undefined ? BigInt(Math.round(E)) * 10n ** 8n : undefined,
    })) {
      if (!r.stable) continue
      const pt = r.collateral.pt
      const depth = pt ? src.depths.get(depthKey(chainId, r.collateral.token.address)) : undefined
      const capacityUsd = Math.min(Number(r.capacityBase) / 1e8, depth ? ptCapacityUsd(depth, r.leverage) : Infinity)
      const kind = pt ? 'pt' : 'stable'
      out.push({
        key: `loop:${r.marketId}-${r.collateral.token.address}-${r.debt.token.address}`,
        apy: overHorizon(r.apy, r.apyAfterRewards, r.rewardsEnd, nowMs, days) * ptShare(pt?.expiry),
        base: {
          key: `loop:${r.marketId}-${r.collateral.token.address}-${r.debt.token.address}`,
          kind: 'loop',
          family: stableFamily(r.collateral.token.symbol),
          capacityUsd,
          costShare: 2 * (r.leverage - 1) * bps(defaultSlippage(kind)),
          liquidUsd: 0,
          shares: [
            { key: `aave:${r.marketId}:${r.debt.token.address}:borrow`, perUsd: r.leverage - 1, roomUsd: borrowRoomUsd(r.debt) },
            { key: `aave:${r.marketId}:${r.collateral.token.address}:supply`, perUsd: r.leverage, roomUsd: supplyRoomUsd(r.collateral) },
            ...pendleRoom(chainId, r.collateral.token.address, depth, r.leverage),
          ],
          label: `${r.collateral.token.symbol} / ${r.debt.token.symbol}`,
          place: marketPlace(snapshot.market),
          chainId,
          notes: [...(r.emode ? [`eMode ${r.emode.label}`] : []), ...(r.flags.includes('conditional') ? ['conditions Merkl'] : [])],
          leverage: r.leverage,
          rewardsEnd: r.rewardsEnd,
          maturity: pt?.expiry,
          open: {
            protocol: 'aave',
            marketId: r.marketId,
            collateral: r.collateral.token.address,
            debt: r.debt.token.address,
            emode: r.emode?.id ?? 0,
            leverage: r.leverage,
            price: r.collateral.price,
          },
        },
      })
    }
  }
  src.morphoNets.forEach((n, i) => {
    const list = src.morphoListData[i]
    if (!list) return
    for (const r of scanMorpho(list, { targetHf: o.targetHf, pts: src.morphoPts[i], equityUsd: E, merkl: src.morphoMerklData[i], nowSec: nowMs / 1000 })) {
      if (!r.stable || r.flags.includes('unlisted')) continue
      const depth = r.pt ? src.depths.get(depthKey(n.chain.id, r.market.collateral.address)) : undefined
      out.push({
        key: `loop:morpho-${n.chain.id}-${r.market.id}`,
        apy: overHorizon(r.apy, r.apyAfterRewards, r.merkl.endsAt, nowMs, days) * ptShare(r.pt?.expiry),
        base: {
          key: `loop:morpho-${n.chain.id}-${r.market.id}`,
          kind: 'loop',
          family: stableFamily(r.market.collateral.symbol),
          capacityUsd: Math.min(r.capacityUsd, depth ? ptCapacityUsd(depth, r.leverage) : Infinity),
          costShare: 2 * (r.leverage - 1) * bps(defaultSlippage(r.pt ? 'pt' : 'stable')),
          liquidUsd: 0,
          shares: pendleRoom(n.chain.id, r.market.collateral.address, depth, r.leverage),
          label: `${r.market.collateral.symbol} / ${r.market.loan.symbol}`,
          place: `Morpho · ${n.label}`,
          chainId: n.chain.id,
          notes: [`LLTV ${fmtLltv(r.market.lltv)}`, ...(r.flags.includes('conditional') ? ['conditions Merkl'] : [])],
          leverage: r.leverage,
          rewardsEnd: r.merkl.endsAt,
          maturity: r.pt?.expiry,
          open: { protocol: 'morpho', market: r.market, leverage: r.leverage },
        },
      })
    }
  })
  for (const r of src.v4Data ? scanV4(src.v4Data, { targetHf: o.targetHf, equityUsd: E }) : []) {
    const C = r.collateral
    const D = r.debt
    // only what the Boucle can open: a spoke with known position managers, on a chain an aggregator quotes
    // a PT collateral is left out: the API gives neither its yield nor its maturity
    if (!r.stable || r.nativeUnknown || !v4NetOfSpoke(C.chainId, C.spoke.address) || executorRouters(C.chainId).length === 0) continue
    const key = `loop:v4-${C.chainId}-${C.spoke.address}-${C.reserveId}-${D.reserveId}`
    out.push({
      key,
      apy: overHorizon(r.apy, r.apyAfterRewards, r.rewardsEnd, nowMs, days),
      base: {
        key,
        kind: 'loop',
        family: stableFamily(C.token.symbol),
        capacityUsd: r.capacityUsd,
        costShare: 2 * (r.leverage - 1) * bps(defaultSlippage('stable')),
        liquidUsd: 0,
        shares: [
          { key: `v4:${C.chainId}:${C.spoke.address}:${D.reserveId}:borrow`, perUsd: r.leverage - 1, roomUsd: D.borrowableUsd },
          { key: `v4:${C.chainId}:${C.spoke.address}:${C.reserveId}:supply`, perUsd: r.leverage, roomUsd: C.suppliableUsd },
        ],
        label: `${C.token.symbol} / ${D.token.symbol}`,
        place: `Aave v4 · ${C.network}`,
        chainId: C.chainId,
        notes: [`spoke ${C.spoke.name}`],
        leverage: r.leverage,
        rewardsEnd: r.rewardsEnd,
        open: {
          protocol: 'v4',
          chainId: C.chainId,
          spoke: C.spoke.address,
          collateralId: C.reserveId,
          debtId: D.reserveId,
          leverage: r.leverage,
          price: C.price,
        },
      },
    })
  }
  return out
}

/** what is opened in the Boucle: the leverage and, on Aave v3, the eMode the scan chose */
const configOf = (p: LoopPoint) => `${p.base.leverage}:${p.base.open?.protocol === 'aave' ? p.base.open.emode : ''}`

/**
 * Loops measured at every step of the ladder up to their capacity (past it the rates after the trade are unknown and
 * the scans fall back to today's); a line missing at one of those steps is not kept. When a bigger amount makes the scan
 * pick another eMode for the pair, the line stops at the last step it kept its own: the Boucle opens that one.
 */
export function loopCandidates(src: PlanSources, o: PlanOptions): PlanCandidate[] {
  const nowMs = o.nowMs ?? Date.now()
  const steps = LADDER.map((share) => ({ usd: share * o.amountUsd, points: new Map(loopsAt(src, o, nowMs, share * o.amountUsd).map((p) => [p.key, p])) }))
  const out: PlanCandidate[] = []
  for (const [key, first] of steps[0].points) {
    const within = steps.filter((s) => s.usd === 0 || s.usd <= first.base.capacityUsd)
    if (within.some((s) => !s.points.has(key))) continue
    const same = within.findIndex((s) => configOf(s.points.get(key)!) !== configOf(first))
    const kept = same < 0 ? within : within.slice(0, same)
    const capacityUsd = same < 0 ? first.base.capacityUsd : Math.min(first.base.capacityUsd, kept[kept.length - 1].usd)
    if (!(capacityUsd > 0)) continue
    const curve = kept.map((s) => ({ usd: s.usd, apy: s.points.get(key)!.apy }))
    out.push({ ...first.base, capacityUsd, apyAt: interpolate(curve), apyToday: first.apy })
  }
  return out
}

/** PTs held to maturity: bought once, redeemed at maturity (sold before it only when it falls after the horizon). */
export function ptCandidates(src: PlanSources, o: PlanOptions): PlanCandidate[] {
  const nowMs = o.nowMs ?? Date.now()
  const seen = new Map<string, PlanCandidate>()
  const add = (chainId: number, network: string, pt: PtInfo, symbol: string, usd: number) => {
    const key = `pt:${depthKey(chainId, pt.pt)}`
    if (seen.has(key) || !pt.market || pt.impliedApy === undefined || isExpired(pt, nowMs / 1000) || !ptIsUsd(symbol, usd)) return
    const depth = src.depths.get(depthKey(chainId, pt.pt))
    if (!depth) return
    const slip = bps(defaultSlippage('pt'))
    const untilMaturity = shareBefore(pt.expiry, nowMs, o.horizonDays)
    const apy = pt.impliedApy * untilMaturity
    seen.set(key, {
      key,
      kind: 'pt',
      family: stableFamily(symbol),
      apyAt: () => apy,
      apyToday: apy,
      capacityUsd: ptCapacityUsd(depth, 1),
      shares: pendleRoom(chainId, pt.pt, depth, 1),
      // held to maturity within the horizon: redeemed without a swap
      costShare: untilMaturity < 1 ? slip : 2 * slip,
      liquidUsd: 0,
      label: symbol,
      place: `Pendle · ${network}`,
      chainId,
      notes: [],
      maturity: pt.expiry,
      url: pendleMarketUrl(chainId, pt.market),
    })
  }
  for (const s of src.snapshotData) {
    if (!s || s.market.fork) continue
    for (const r of s.reserves) if (r.pt) add(s.market.chain.id, s.market.chain.name, r.pt, r.token.symbol, Number(r.price) / 1e8)
  }
  src.morphoNets.forEach((n, i) => {
    for (const m of src.morphoListData[i] ?? []) {
      const pt = src.morphoPts[i]?.get(m.collateral.address.toLowerCase())
      if (pt) add(n.chain.id, n.label, pt, m.collateral.symbol, m.collateralUsd)
    }
  })
  return [...seen.values()]
}

/** Yield-bearing stables held as they are: one line per symbol, the best yield found. */
export function savingsCandidates(src: PlanSources): PlanCandidate[] {
  const best = new Map<string, PlanCandidate>()
  const add = (chainId: number, network: string, symbol: string, apy: number | undefined, price: bigint) => {
    if (!apy || apy <= 0 || /^PT[-\s]/i.test(symbol) || !isUsdStable({ price, token: { symbol } })) return
    const key = `savings:${symbol.toLowerCase()}`
    const was = best.get(key)
    if (was && was.apyToday >= apy) return
    best.set(key, {
      key,
      kind: 'savings',
      family: stableFamily(symbol),
      apyAt: () => apy,
      apyToday: apy,
      capacityUsd: Infinity,
      costShare: 2 * bps(defaultSlippage('stable')),
      liquidUsd: 0,
      label: symbol,
      place: network,
      chainId,
      notes: [],
    })
  }
  for (const s of src.snapshotData) {
    if (!s || s.market.fork) continue
    for (const r of s.reserves) if (!r.pt) add(s.market.chain.id, s.market.chain.name, r.token.symbol, r.native?.apy, r.price)
  }
  src.morphoNets.forEach((n, i) => {
    for (const m of src.morphoListData[i] ?? [])
      add(n.chain.id, n.label, m.collateral.symbol, m.collateralYield?.apy, BigInt(Math.round(m.collateralUsd * 1e8)))
  })
  for (const r of src.v4Data ?? []) add(r.chainId, r.network, r.token.symbol, r.underlyingApy, r.price)
  return [...best.values()]
}

/** Merkl campaigns a plain deposit earns on an Aave v3 reserve: supply and net lending (no borrow to net), without conditions. */
function depositCampaigns(campaigns: Campaign[] | undefined, r: SnapReserve, nowMs: number): Campaign[] {
  return (campaigns ?? []).filter(
    (c) =>
      (c.kind === 'supply' || c.kind === 'netLending') &&
      c.token === r.aToken.toLowerCase() &&
      !c.conditional &&
      c.maxHealthFactor === undefined &&
      (c.endsAt === undefined || c.endsAt * 1000 > nowMs),
  )
}

const canDeposit = (r: SnapReserve) => r.config.active && !r.config.paused && !r.config.frozen && !r.pt && !r.native

/** Plain lending of stables without a yield of their own: Aave v3 reserves and Aave v4 hub assets. */
export function lendingCandidates(src: PlanSources, o: PlanOptions): PlanCandidate[] {
  const nowMs = o.nowMs ?? Date.now()
  const out: PlanCandidate[] = []
  for (const s of src.snapshotData) {
    if (!s || s.market.fork) continue
    const campaigns = src.merklData[src.chainIds.indexOf(s.market.chain.id)]
    for (const r of s.reserves) {
      if (!canDeposit(r) || !isUsdStable(r)) continue
      const bonus = depositCampaigns(campaigns, r, nowMs).reduce((sum, c) => sum + c.apr * shareBefore(c.endsAt, nowMs, o.horizonDays), 0)
      const ends = depositCampaigns(campaigns, r, nowMs).flatMap((c) => (c.endsAt !== undefined ? [c.endsAt] : []))
      const supplyAt = (usd: number) =>
        (usd > 0 && r.irm ? aaveRatesAfter(r.irm, Number(r.cashBase) / 1e8, Number(r.totalDebtBase) / 1e8, usd, 0)?.supplyApy : undefined) ?? r.supplyApy
      out.push({
        key: `lend:${s.market.id}-${r.token.address}`,
        kind: 'lending',
        family: stableFamily(r.token.symbol),
        apyAt: (usd) => supplyAt(usd) + bonus,
        apyToday: r.supplyApy + bonus,
        capacityUsd: supplyRoomUsd(r),
        costShare: 0,
        liquidUsd: Number(r.cashBase) / 1e8,
        shares: [{ key: `aave:${s.market.id}:${r.token.address}:supply`, perUsd: 1, roomUsd: supplyRoomUsd(r) }],
        label: r.token.symbol,
        place: marketPlace(s.market),
        chainId: s.market.chain.id,
        notes: bonus > 0 ? ['bonus Merkl'] : [],
        rewardsEnd: ends.length ? Math.min(...ends) : undefined,
        url: aaveMarketUrl(s.market),
      })
    }
  }
  // v4: one line per hub asset (the same reserve listed in several spokes earns the same rate), the best spoke for rewards
  const v4 = new Map<string, PlanCandidate>()
  for (const r of src.v4Data ?? []) {
    if (r.underlyingApy > 0 || /^PT[-\s]/i.test(r.token.symbol) || r.suppliableUsd <= 0 || !isUsdStable(r)) continue
    const bonus = r.supplyRewardApy - r.ending.supply.apy * (1 - shareBefore(r.ending.supply.endsAt, nowMs, o.horizonDays))
    const curve = r.curve
    const supplyAt = (usd: number) => (usd > 0 && curve ? ratesAfter(curve, { supply: usd })?.supplyApy : undefined) ?? r.supplyApy
    const key = `lend:v4-${r.chainId}-${r.hub}-${r.token.address.toLowerCase()}`
    const was = v4.get(key)
    if (was && was.apyToday >= r.supplyApy + bonus) continue
    v4.set(key, {
      key,
      kind: 'lending',
      family: stableFamily(r.token.symbol),
      apyAt: (usd) => supplyAt(usd) + bonus,
      apyToday: r.supplyApy + bonus,
      capacityUsd: r.suppliableUsd,
      costShare: 0,
      liquidUsd: curve?.cash ?? 0,
      shares: [{ key: `v4:${r.chainId}:${r.spoke.address}:${r.reserveId}:supply`, perUsd: 1, roomUsd: r.suppliableUsd }],
      label: r.token.symbol,
      place: `Aave v4 · ${r.network}`,
      chainId: r.chainId,
      notes: [`spoke ${r.spoke.name}`, ...(bonus > 0 ? ['bonus Merkl'] : [])],
      rewardsEnd: r.ending.supply.endsAt,
      url: aaveV4SpokeUrl(r.chainId, r.spoke.address),
    })
  }
  return [...out, ...v4.values()]
}

/** Every candidate of the plan. */
export const planCandidates = (src: PlanSources, o: PlanOptions): PlanCandidate[] => [
  ...loopCandidates(src, o),
  ...ptCandidates(src, o),
  ...savingsCandidates(src),
  ...lendingCandidates(src, o),
]
