/**
 * A12 « Meilleur mouvement » : what a move of an open position (another debt, collateral, eMode, protocol or leverage)
 * earns over a horizon once its one-off cost is paid, and how long until it pays that cost back. Pure, protocol-free:
 * each side says what it earns a year on equity, split so that every campaign stops at its own end (A5).
 */
import { defaultSlippage, type PairKind } from './slippage'
import { breakEvenDaysOf } from './economics'

/** What a position earns a year on its equity. */
export type Earning = {
  /** rates and the tokens' own yield, fractions per year */
  base: number
  /** each campaign's yield on equity and the days it still runs (Infinity: no known end) */
  rewards: { apy: number; days: number }[]
}

/** APY today: the base and every campaign still running. */
export const earningApy = (e: Earning) => e.base + e.rewards.reduce((s, r) => s + (r.days > 0 ? r.apy : 0), 0)

/** Average APY over the next `days`, each campaign counted only until its end. */
export function apyOver(e: Earning, days: number): number {
  if (!(days > 0)) return earningApy(e)
  return e.base + e.rewards.reduce((s, r) => s + (r.apy * Math.min(days, Math.max(0, r.days))) / days, 0)
}

/** One-off cost of a move, USD: the swaps' typical loss, the flash loan premium, the gas (undefined: unknown). */
export type MoveCost = { swapUsd: number; premiumUsd: number; gasUsd?: number }

export const costUsd = (c: MoveCost) => c.swapUsd + c.premiumUsd + (c.gasUsd ?? 0)

/** Typical loss of swapping `usd` between two assets of this kind (the Scanner's estimate: the pair's default slippage). */
export const swapCostUsd = (kind: PairKind, usd: number) => (Math.max(0, usd) * Number(defaultSlippage(kind))) / 10_000

/** Gas of `units` at `gasPriceWei`, the native token at `nativeUsd`; undefined when either is unknown. */
export function gasUsd(units: bigint, gasPriceWei: bigint | undefined, nativeUsd: number | undefined): number | undefined {
  if (gasPriceWei === undefined || nativeUsd === undefined || !(nativeUsd > 0)) return undefined
  return (Number(units * gasPriceWei) / 1e18) * nativeUsd
}

export type MoveResult = {
  /** APY today after the move, and its change */
  apy: number
  deltaApy: number
  /** the average APY after the move over the horizon (campaigns counted until their end) */
  apyOver: number
  /** extra earned over the horizon before costs, the cost, and what is left, USD */
  gainUsd: number
  costUsd: number
  netUsd: number
  /** days until the change of yield pays the cost back (0: free, Infinity: never) */
  paybackDays: number
}

/**
 * A move from `now` to `after` for a position worth `equityUsd` (both counted on that same equity, the move keeping
 * it), over `days`. The payback follows the campaigns: those of `after` add while they run, those of `now` are given up.
 */
export function evaluateMove(equityUsd: number, now: Earning, after: Earning, cost: MoveCost, days: number): MoveResult {
  const total = costUsd(cost)
  const gainUsd = equityUsd > 0 ? (equityUsd * (apyOver(after, days) - apyOver(now, days)) * days) / 365 : 0
  const paybackDays =
    total <= 0
      ? 0
      : equityUsd > 0
        ? breakEvenDaysOf(total / equityUsd, after.base - now.base, [...after.rewards, ...now.rewards.map((r) => ({ apy: -r.apy, days: r.days }))])
        : Infinity
  const apy = earningApy(after)
  return { apy, deltaApy: apy - earningApy(now), apyOver: apyOver(after, days), gainUsd, costUsd: total, netUsd: gainUsd - total, paybackDays }
}

/** Best first: highest net gain, then the safest health factor. */
export function rankMoves<T extends { result: MoveResult; healthFactor: number }>(moves: T[]): T[] {
  return [...moves].sort((a, b) => b.result.netUsd - a.result.netUsd || b.healthFactor - a.healthFactor)
}
