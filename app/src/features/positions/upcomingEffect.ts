/**
 * What a replayed risk change does to one Aave v3 position (A14): the lines that tell it (thresholds, eMode, prices,
 * rates, frozen or paused reserves), the health factor and the net APY before and after. Pure, tested.
 */
import type { Campaign } from '../../services/merkl'
import { decodeReserveConfig, rayAprToApy } from '../../protocols/aave/reserveConfig'
import type { Reading, ReserveReading } from '../../protocols/aave/changesSimulate'
import { fmtBps, fmtHfFine, fmtPct, fmtPrice } from '../../ui/format'
import { summarizePosition, type Holding } from './positionSummary'

export type ChangeEffect = {
  /** what changes for the position, one short sentence each */
  lines: string[]
  hfBefore: number
  hfAfter: number
  apyBefore: number
  apyAfter: number
  /** the change moves something the position depends on */
  touches: boolean
  /** the health factor goes down by more than accrued interest would */
  hfDrops: boolean
  /** the health factor after is under 1: the position can be liquidated */
  liquidates: boolean
}

/** Health factor moves under this are interest accruing between simulated blocks, not the change. */
const HF_NOISE = 5e-4
/** Rate moves under a hundredth of a point are not worth a line. */
const RATE_NOISE = 1e-4
/** Price moves under a hundredth of a percent neither. */
const PRICE_NOISE = 1e-4

const arrow = (a: string, b: string) => `${a} → ${b}`

/**
 * The position's holdings as they would be in `reading`: rates of that reading, values moved with its prices. The
 * holdings' own prices are the snapshot's, the ones their base values were computed with.
 */
export function holdingsAt(holdings: Holding[], reading: Reading): Holding[] {
  return holdings.map((h) => {
    const r = reading.reserves[h.reserve.token.address.toLowerCase()]
    if (!r) return h
    const scale = (base: bigint) => (h.reserve.price > 0n ? (base * r.price) / h.reserve.price : base)
    return {
      ...h,
      suppliedBase: scale(h.suppliedBase),
      borrowedBase: scale(h.borrowedBase),
      reserve: { ...h.reserve, price: r.price, supplyApy: rayAprToApy(r.liquidityRate), borrowApy: rayAprToApy(r.borrowRate) },
    }
  })
}

/** The lines of one reserve: thresholds (outside eMode), state, price and the rate the position pays or earns. */
function reserveLines(h: Holding, prev: ReserveReading, next: ReserveReading, inEMode: boolean): string[] {
  const symbol = h.reserve.token.symbol
  const a = decodeReserveConfig(prev.configuration)
  const b = decodeReserveConfig(next.configuration)
  const collateral = h.suppliedBase > 0n && h.asCollateral !== false
  const out: string[] = []
  if (collateral && !inEMode) {
    if (a.liquidationThresholdBps !== b.liquidationThresholdBps)
      out.push(`Seuil de liquidation de ${symbol} : ${arrow(fmtBps(a.liquidationThresholdBps), fmtBps(b.liquidationThresholdBps))}`)
    if (a.ltvBps !== b.ltvBps) out.push(`LTV de ${symbol} : ${arrow(fmtBps(a.ltvBps), fmtBps(b.ltvBps))}`)
  }
  if (!a.frozen && b.frozen) out.push(`${symbol} gelé : plus de nouveau dépôt ni d’emprunt`)
  if (a.frozen && !b.frozen) out.push(`${symbol} dégelé`)
  if (!a.paused && b.paused) out.push(`${symbol} en pause : ni retrait, ni remboursement, ni liquidation`)
  if (a.paused && !b.paused) out.push(`${symbol} sort de pause`)
  if (h.borrowedBase > 0n && a.borrowingEnabled && !b.borrowingEnabled) out.push(`Emprunt de ${symbol} coupé : la dette reste, on ne peut plus l’augmenter`)
  if (prev.price > 0n && Math.abs(Number(next.price - prev.price) / Number(prev.price)) >= PRICE_NOISE) {
    const move = Number(next.price - prev.price) / Number(prev.price)
    out.push(`Prix de ${symbol} : ${arrow(fmtPrice(prev.price), fmtPrice(next.price))} (${move > 0 ? '+' : ''}${fmtPct(move)})`)
  }
  const supply = [rayAprToApy(prev.liquidityRate), rayAprToApy(next.liquidityRate)]
  if (h.suppliedBase > 0n && Math.abs(supply[1] - supply[0]) >= RATE_NOISE)
    out.push(`Taux de dépôt de ${symbol} : ${arrow(fmtPct(supply[0]), fmtPct(supply[1]))}`)
  const borrow = [rayAprToApy(prev.borrowRate), rayAprToApy(next.borrowRate)]
  if (h.borrowedBase > 0n && Math.abs(borrow[1] - borrow[0]) >= RATE_NOISE)
    out.push(`Taux d’emprunt de ${symbol} : ${arrow(fmtPct(borrow[0]), fmtPct(borrow[1]))}`)
  return out
}

/**
 * The effect of one change on a position: `prev` is the reading before it (after the changes before it), `next`
 * after it. `emodeLabel` names the account's eMode category, when it has one.
 */
export function changeEffect(
  prev: Reading,
  next: Reading,
  holdings: Holding[],
  ctx: { emodeLabel?: string; campaigns?: Campaign[]; nowMs?: number } = {},
): ChangeEffect {
  const lines: string[] = []
  const e0 = prev.emode
  const e1 = next.emode
  const emode = ctx.emodeLabel ? `l’eMode « ${ctx.emodeLabel} »` : 'l’eMode'
  if (e0 && e1) {
    if (e0.liquidationThresholdBps !== e1.liquidationThresholdBps)
      lines.push(`Seuil de liquidation de ${emode} : ${arrow(fmtBps(e0.liquidationThresholdBps), fmtBps(e1.liquidationThresholdBps))}`)
    if (e0.ltvBps !== e1.ltvBps) lines.push(`LTV de ${emode} : ${arrow(fmtBps(e0.ltvBps), fmtBps(e1.ltvBps))}`)
  }
  for (const h of holdings) {
    const key = h.reserve.token.address.toLowerCase()
    const a = prev.reserves[key]
    const b = next.reserves[key]
    if (!a || !b) continue
    const bit = 1n << BigInt(h.reserve.id)
    const inEMode = !!e0 && (e0.collateralBitmap & bit) !== 0n
    if (inEMode && e1 && (e1.collateralBitmap & bit) === 0n && h.suppliedBase > 0n)
      lines.push(`${h.reserve.token.symbol} ne compte plus dans ${emode} : son seuil retombe à celui hors eMode`)
    lines.push(...reserveLines(h, a, b, inEMode))
  }
  const apy = (r: Reading) => summarizePosition(holdingsAt(holdings, r), ctx.campaigns, r.hf, ctx.nowMs).apy
  const apyBefore = apy(prev)
  const apyAfter = apy(next)
  const hfMoved = Number.isFinite(prev.hf) && Number.isFinite(next.hf) ? Math.abs(next.hf - prev.hf) >= HF_NOISE : prev.hf !== next.hf
  return {
    lines,
    hfBefore: prev.hf,
    hfAfter: next.hf,
    apyBefore,
    apyAfter,
    touches: lines.length > 0 || hfMoved,
    hfDrops: hfMoved && next.hf < prev.hf,
    liquidates: next.hf < 1,
  }
}

/** « 1.051 → 1.044 » with 3 decimals, as the health factor moves by a little; « inchangé (1.051) » when it does not. */
export const hfMove = (e: Pick<ChangeEffect, 'hfBefore' | 'hfAfter'>) =>
  fmtHfFine(e.hfBefore) === fmtHfFine(e.hfAfter) ? `inchangé (${fmtHfFine(e.hfAfter)})` : arrow(fmtHfFine(e.hfBefore), fmtHfFine(e.hfAfter))
