/**
 * A2: combined stress test of a loop. Four shocks at once: the collateral's oracle price falls against the debt
 * (the health factor drops at once), the borrow rate rises for N days (the debt grows faster), and the collateral's
 * market price decouples from its oracle (a loss at exit that the health factor never sees, as on a stablecoin priced
 * at a fixed rate). Pure: the screen picks the shocks, this says what is left.
 */
import { daysToLiquidationByInterest, hfAfterDays } from './economics'

/** The choices the screen offers. */
export const STRESS_DROPS = [0, 0.02, 0.05, 0.1] as const
export const STRESS_DAYS = [7, 30, 90] as const
export const STRESS_DEPEGS = [0, 0.01, 0.03, 0.05] as const

/** The loop as it stands: collateral = L x capital, debt = (L - 1) x capital, in USD. */
export type StressPosition = {
  healthFactor: number
  leverage: number
  capitalUsd: number
  /** yearly growth of the collateral: lending rate and the token's own yield */
  supplyApy: number
  /** Merkl and other rewards, as a yield on the capital, kept as they are */
  rewardsApy: number
}

export type StressCase = {
  /** fall of the collateral's oracle price against the debt (fraction) */
  drop: number
  /** yearly growth of the debt during the test: the stressed borrow rate, plus a yield-bearing debt's own yield */
  debtApy: number
  days: number
  /** discount of the collateral's market price under its oracle when the loop is closed (fraction) */
  depeg: number
}

export type StressResult = {
  /** health factor right after the price fall */
  hfAfterShock: number
  /** health factor at the end of the test */
  hfAtEnd: number
  /** days from the shock until interest brings the health factor to 1 at the stressed rate (Infinity: never) */
  daysToLiquidation: number
  /** liquidated during the test: at the shock or before its end */
  liquidated: boolean
  /** what closing the loop at the end brings back, minus the capital, USD; undefined once liquidated */
  resultUsd?: number
  /** the same over the capital */
  resultShare?: number
}

export function stressTest(p: StressPosition, c: StressCase): StressResult {
  const hfAfterShock = p.healthFactor * (1 - c.drop)
  const hfAtEnd = hfAfterDays(hfAfterShock, p.supplyApy, c.debtApy, c.days)
  const daysToLiquidation = daysToLiquidationByInterest(hfAfterShock, p.supplyApy, c.debtApy)
  const liquidated = !(hfAfterShock > 1) || daysToLiquidation <= c.days
  if (liquidated || !(p.capitalUsd > 0)) return { hfAfterShock, hfAtEnd, daysToLiquidation, liquidated }
  const years = c.days / 365
  const collateral = p.leverage * p.capitalUsd * (1 - c.drop) * Math.pow(1 + p.supplyApy, years)
  const debt = (p.leverage - 1) * p.capitalUsd * Math.pow(1 + c.debtApy, years)
  const rewards = p.rewardsApy * p.capitalUsd * years
  const resultUsd = collateral * (1 - c.depeg) - debt + rewards - p.capitalUsd
  return { hfAfterShock, hfAtEnd, daysToLiquidation, liquidated, resultUsd, resultShare: resultUsd / p.capitalUsd }
}
