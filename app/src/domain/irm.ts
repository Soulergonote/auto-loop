/**
 * Rates after the user's own loop: borrowing raises the utilization of the debt asset (its borrow rate goes up),
 * supplying the collateral lowers that of the collateral (its supply rate goes down). Aave v3.2+ rate strategy
 * (piecewise linear, read from DefaultReserveInterestRateStrategyV2) and Morpho's AdaptiveCurveIRM (curve around 90 %
 * utilization; its rate at target drifts with time, which is left out: the figure is the rate right after the trade).
 */

/** Aave rate strategy of a reserve, fractions (getInterestRateDataBps / 1e4) and the reserve factor */
export type AaveIrm = { optimal: number; base: number; slope1: number; slope2: number; reserveFactor: number }

/** APR → APY, compounded every second like Aave and Morpho (≈ e^apr − 1) */
export const aprToApy = (apr: number) => Math.expm1(apr)
export const apyToApr = (apy: number) => Math.log1p(apy)

/** borrowed share once `debt` is out of `cash + debt` (both in the same unit); 0 without supply */
export const utilizationOf = (cash: number, debt: number) => (cash + debt > 0 ? Math.min(1, Math.max(0, debt / (cash + debt))) : 0)

export function aaveBorrowApr(m: AaveIrm, u: number): number {
  if (u <= m.optimal) return m.base + (m.optimal > 0 ? (m.slope1 * u) / m.optimal : 0)
  return m.base + m.slope1 + (m.slope2 * (u - m.optimal)) / (1 - m.optimal)
}

export const aaveSupplyApr = (m: AaveIrm, u: number) => aaveBorrowApr(m, u) * u * (1 - m.reserveFactor)

/** the model gives back today's on-chain rate (within 2 % of it, or 0.05 point): else it is not used */
export function aaveModelMatches(m: AaveIrm, cash: number, debt: number, borrowApyNow: number): boolean {
  const model = aprToApy(aaveBorrowApr(m, utilizationOf(cash, debt)))
  return Math.abs(model - borrowApyNow) <= Math.max(0.0005, 0.02 * borrowApyNow)
}

/**
 * Supply and borrow APY of an Aave reserve after `addCash` more is supplied and `addDebt` more is borrowed (same unit
 * as cash and debt). Borrowing more than the cash is impossible: undefined.
 */
export function aaveRatesAfter(m: AaveIrm, cash: number, debt: number, addCash: number, addDebt: number): { supplyApy: number; borrowApy: number } | undefined {
  const cash2 = cash + addCash - addDebt
  if (cash2 < 0) return undefined
  const u = utilizationOf(cash2, debt + addDebt)
  return { supplyApy: aprToApy(aaveSupplyApr(m, u)), borrowApy: aprToApy(aaveBorrowApr(m, u)) }
}

/* ---------- Morpho AdaptiveCurveIRM ---------- */

const TARGET_U = 0.9
const STEEPNESS = 4

/** the curve's factor on the rate at target, at utilization u */
export function morphoCurve(u: number): number {
  const err = u > TARGET_U ? (u - TARGET_U) / (1 - TARGET_U) : (u - TARGET_U) / TARGET_U
  return err < 0 ? (1 - 1 / STEEPNESS) * err + 1 : (STEEPNESS - 1) * err + 1
}

/**
 * Borrow APY of a Morpho market after `addDebt` more is borrowed, from today's APY and utilization: the rate at target
 * is today's rate over today's curve factor. `supplied` and `borrowed` in the same unit.
 */
export function morphoBorrowApyAfter(borrowApyNow: number, supplied: number, borrowed: number, addDebt: number): number | undefined {
  if (supplied <= 0 || borrowed + addDebt > supplied) return undefined
  const atTarget = apyToApr(borrowApyNow) / morphoCurve(borrowed / supplied)
  return aprToApy(atTarget * morphoCurve((borrowed + addDebt) / supplied))
}

/* ---------- one entry point for every screen ---------- */

/**
 * A venue's rate curve and its state now, amounts in USD: an Aave v3 or v4 reserve (piecewise linear curve, supply
 * and borrow rates), or a Morpho market (AdaptiveCurveIRM, borrow rate only: a Morpho collateral is not lent out).
 */
export type RateCurve = { kind: 'aave'; irm: AaveIrm; cash: number; debt: number } | { kind: 'morpho'; borrowApy: number; supplied: number; borrowed: number }

/** what the trade adds to the venue, USD: supplied and borrowed (negative = withdrawn, repaid) */
export type RateChange = { supply?: number; borrow?: number }

type RatesAfter = {
  /** Aave only: the supply APY of the reserve */
  supplyApy?: number
  borrowApy: number
}

/**
 * Rates right after a trade on that venue. Undefined when the trade borrows more than the venue holds: the screen
 * keeps today's rate, and its capacity check speaks for the amount.
 */
export function ratesAfter(curve: RateCurve, change: RateChange): RatesAfter | undefined {
  const supply = change.supply ?? 0
  const borrow = change.borrow ?? 0
  if (curve.kind === 'aave') {
    // a repayment larger than the reserve's debt (rounding, stale read) leaves it at zero, not below
    const addDebt = Math.max(borrow, -curve.debt)
    return aaveRatesAfter(curve.irm, curve.cash, curve.debt, supply, addDebt)
  }
  const addDebt = Math.max(borrow, -curve.borrowed)
  const borrowApy = morphoBorrowApyAfter(curve.borrowApy, curve.supplied, curve.borrowed, addDebt)
  return borrowApy === undefined ? undefined : { borrowApy }
}

/** A3: what can still be borrowed on a venue, by anyone, before its curve's kink (USD, ≤ 0 past it), and the rate there */
export type Kink = { room: number; borrowApy: number }

/**
 * A3: the kink of a curve (Aave's optimal utilization, Morpho's 90 % target) once the trade's own `addedBorrow` (USD)
 * is borrowed; `premium` scales its rate like the borrow's (Aave v4's risk premium). No curve, no kink.
 */
export function kinkOf(curve: RateCurve | undefined, addedBorrow = 0, premium = 0): Kink | undefined {
  if (!curve) return undefined
  const borrowed = Math.max(0, addedBorrow)
  if (curve.kind === 'aave')
    return {
      room: curve.irm.optimal * (curve.cash + curve.debt) - curve.debt - borrowed,
      borrowApy: aprToApy(aaveBorrowApr(curve.irm, curve.irm.optimal)) * (1 + premium),
    }
  const atTarget = curve.supplied > 0 ? apyToApr(curve.borrowApy) / morphoCurve(curve.borrowed / curve.supplied) : 0
  return { room: TARGET_U * curve.supplied - curve.borrowed - borrowed, borrowApy: aprToApy(atTarget) * (1 + premium) }
}

/**
 * A2: the highest borrow APY of a curve, at 100 % utilization (Aave: base + both slopes; Morpho: 4 x today's rate at
 * target). `premium` scales it like the borrow's (Aave v4).
 */
export function maxBorrowApy(curve: RateCurve | undefined, premium = 0): number | undefined {
  if (!curve) return undefined
  if (curve.kind === 'aave') return aprToApy(aaveBorrowApr(curve.irm, 1)) * (1 + premium)
  if (!(curve.supplied > 0)) return undefined
  const atTarget = apyToApr(curve.borrowApy) / morphoCurve(curve.borrowed / curve.supplied)
  return aprToApy(atTarget * morphoCurve(1)) * (1 + premium)
}

/** A rate as a screen shows it: today's, and the one right after the trade when its curve is known */
export type AdjustedRate = { now: number; after?: number }

/** the rate the screen computes with: after the trade when known, else today's */
export const rateOf = (r: AdjustedRate) => r.after ?? r.now

/**
 * Today's `now` rate on one side of a venue, and that side's rate once `change` is applied. No curve, no change or a
 * trade larger than the venue: only `now`.
 */
export function adjustedRate(now: number, curve: RateCurve | undefined, change: RateChange, side: 'supply' | 'borrow'): AdjustedRate {
  if (!curve || (!change.supply && !change.borrow)) return { now }
  const r = ratesAfter(curve, change)
  const after = side === 'borrow' ? r?.borrowApy : r?.supplyApy
  return after === undefined ? { now } : { now, after }
}
